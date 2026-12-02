/**
 * Local semantic and profile preflight of a signed TS 119 602 artifact.
 *
 * The administration routes build their candidate from authoring input and the
 * compiler refuses most profile violations before signing. An externally signed
 * artifact arrives without that input, so every rule whose values are present
 * in the signed document is evaluated here, on the document itself. The fact
 * that the authoring form is absent is never a reason to skip such a rule.
 *
 * `LOTE_ARTIFACT_REQUIREMENTS` is the requirement-to-check matrix: each row
 * names its source, whether it is an ETSI requirement or local Publisher
 * policy, and whether this preflight checks it, leaves it to the ETSI JSON
 * schema, or does not check it. Rows marked `not_checked` are the visible
 * coverage limit: a passing preflight is a local result, never a claim of ETSI
 * conformance and never a statement about external trust evidence.
 *
 * The preflight only reads. It never repairs or re-signs the payload.
 */
import { X509Certificate } from "node:crypto";
import type {
  LoTEDocument,
  MultiLangString,
  NonEmptyMultiLangURI,
  PostalAddress,
  ServiceDigitalIdentity,
  TrustedEntityService,
} from "../model/types.js";
import {
  getEnabledProfile,
  profileForLoTEType,
  type EnabledProfileFamily,
  type TrustedEntityProfile,
} from "../profiles/registry.js";
import { LOTE_VERSION_IDENTIFIER } from "../profiles/wallet-provider/constants.js";
import { assessServiceCertificatesRole } from "../authoring/service-certificate-role.js";
import {
  checkCertificateSetConsistency,
  checkCertificateSubjectOrganisation,
  checkRegistrarCertificateIdentity,
  checkRelyingPartyCaCertificate,
} from "../authoring/certificate-input.js";
import { EU_MEMBER_STATE_CODES, isUtcDateTime } from "../model/lexical.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import {
  countryCodeError,
  isCountryOrGroupingCode,
} from "../model/country-code.js";

export type LoteRequirementCoverage =
  /** Evaluated by `preflightLoteArtifact()`. */
  | "checked"
  /** Enforced by the pinned ETSI JSON schema (and the H/I overlays). */
  | "schema"
  /** Not decidable from the artifact, or deliberately out of scope. */
  | "not_checked";

export interface LoteArtifactRequirement {
  readonly id: string;
  readonly source: string;
  /** `etsi` for a normative requirement, `local_policy` for Publisher policy. */
  readonly basis: "etsi" | "local_policy";
  readonly requirement: string;
  /** `all` or the profile families the row applies to. */
  readonly scope: "all" | readonly EnabledProfileFamily[];
  readonly coverage: LoteRequirementCoverage;
  /** Why a row is not checked, or what the check cannot establish. */
  readonly limit?: string;
}

const ANNEX_D_TO_G_AND_I = Object.freeze([
  "pid-providers",
  "wallet-providers",
  "wrpac-providers",
  "wrprc-providers",
  "registrars",
] as const);

/**
 * The requirement-to-check matrix. TS 119 602 V1.1.1 is the pinned source;
 * every implemented profile (Annex D to I) requires explicit scheme
 * information, so Table 1's explicit column applies to all of them.
 */
export const LOTE_ARTIFACT_REQUIREMENTS: readonly LoteArtifactRequirement[] =
  Object.freeze([
    {
      id: "base.schema",
      source: "TS 119 602 Annex A.1; Annex H.3 and I overlays",
      basis: "etsi",
      requirement:
        "The document validates against the pinned ETSI JSON schema and, for Annex H and I, the local profile overlay.",
      scope: "all",
      coverage: "schema",
    },
    {
      id: "base.explicit_scheme_information",
      source: "TS 119 602 clause 6.3.0, Table 1 (explicit column)",
      basis: "etsi",
      requirement:
        "LoTEType, SchemeOperatorAddress, SchemeName, SchemeInformationURI, StatusDeterminationApproach, SchemeTypeCommunityRules, SchemeTerritory and PolicyOrLegalNotice are present.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.date_time_form",
      source: "TS 119 602 clause 6.1.3",
      basis: "etsi",
      requirement:
        "ListIssueDateTime, NextUpdate and every StatusStartingTime use YYYY-MM-DDThh:mm:ssZ.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.freshness",
      source: "TS 119 602 clauses 6.3.14 and 6.3.15",
      basis: "etsi",
      requirement:
        "NextUpdate is later than ListIssueDateTime and has not passed at publication time; a LoTE whose NextUpdate is in the past is expired. ListIssueDateTime is not later than the publication time.",
      scope: "all",
      coverage: "checked",
      limit:
        "A closed LoTE (NextUpdate null) is not an ordinary publication and is refused.",
    },
    {
      id: "base.sequence_number",
      source: "TS 119 602 clause 6.3.2",
      basis: "etsi",
      requirement:
        "LoTESequenceNumber is a positive integer and is never lower than the version already published in the target store.",
      scope: "all",
      coverage: "checked",
      limit:
        "Only the target publication store is consulted; versions published elsewhere are unknown.",
    },
    {
      id: "base.scheme_name_territory",
      source: "TS 119 602 clause 6.3.6",
      basis: "etsi",
      requirement: "Every SchemeName value starts with '<SchemeTerritory>:'.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.country_codes",
      source: "TS 119 602 clauses 6.1.5, 6.3.5.1, 6.3.10 and 6.5.3.1",
      basis: "etsi",
      requirement:
        "Postal-address Country values are two-character clause 6.1.5(a) codes; SchemeTerritory is a clause 6.1.5 code.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.operator_electronic_address",
      source: "TS 119 602 clause 6.3.5.2",
      basis: "etsi",
      requirement:
        "SchemeOperatorElectronicAddress contains a mailto: e-mail address and an http(s) web site.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.extension_criticality",
      source: "TS 119 602 clause 6.6.9",
      basis: "etsi",
      requirement: "Every service information extension states Critical.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "base.language_en",
      source: "TS 119 602 clause 6.1.4",
      basis: "etsi",
      requirement: "Multilingual values are issued at least in English ('en').",
      scope: "all",
      coverage: "not_checked",
      limit:
        "Language tags are not inspected beyond the schema; the compiler always emits 'en'.",
    },
    {
      id: "profile.lote_type",
      source: "Tables D.1, E.1, F.1, G.1, H.1, I.1 (LoTE type)",
      basis: "etsi",
      requirement: "LoTEType names an implemented profile.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.version_identifier",
      source: "Tables D.1 to I.1 (LoTE version identifier)",
      basis: "etsi",
      requirement: "LoTEVersionIdentifier is 1.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.scheme_metadata",
      source: "Tables D.1 to I.1",
      basis: "etsi",
      requirement:
        "StatusDeterminationApproach and SchemeTypeCommunityRules carry the profile URIs, and SchemeTerritory is EU.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.scheme_information_uri",
      source: "Tables D.1, E.1, F.1, G.1, I.1 (Scheme information URI)",
      basis: "etsi",
      requirement:
        "SchemeInformationURI carries the list information URI and the previous-versions URI (at least two values). Table H.1 asks only for the information URI, which Table 1 presence already covers.",
      scope: ANNEX_D_TO_G_AND_I,
      coverage: "checked",
      limit:
        "The number of values is checked; what each URI dereferences to is not.",
    },
    {
      id: "profile.historical_information_period",
      source: "Tables D.1 to I.1 (Historical information period)",
      basis: "etsi",
      requirement:
        "Annex H fixes HistoricalInformationPeriod at 65535; the other profiles omit it.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.next_update_window",
      source: "Tables D.1 to I.1 (Next update)",
      basis: "etsi",
      requirement:
        "NextUpdate is at most 6 calendar months after ListIssueDateTime: the issue instant plus six months, with the day clamped to the last day of a shorter target month (W3C XML Schema dateTime + duration).",
      scope: "all",
      coverage: "checked",
      limit:
        "The standards do not define a month; the calendar-month reading with month-end clamp is the Publisher's documented interpretation.",
    },
    {
      id: "profile.self_pointer",
      source:
        "Tables D.1, E.1, F.1, G.1, I.1 (Pointers to other LoTEs); clause 6.3.13",
      basis: "etsi",
      requirement:
        "PointersToOtherLoTE contains one complete pointer to the list itself: a single pointer and one of its qualifiers name this LoTEType, scheme operator and territory and declare application/jose, its location is one of the DistributionPoints, and one of its identities is the certificate that signed this artifact. Properties are never combined across pointers or qualifiers; further pointers are allowed once one complete witness exists.",
      scope: ANNEX_D_TO_G_AND_I,
      coverage: "checked",
      limit:
        "The MimeType 'application/jose' and the DistributionPoints location are local Publisher policy for the JAdES binding. Whether an alternate location serves the same list is not dereferenced; when DistributionPoints is absent the location is not constrained.",
    },
    {
      id: "profile.no_pointers",
      source: "Table H.1 (Pointers to other LoTEs)",
      basis: "etsi",
      requirement: "PointersToOtherLoTE is absent.",
      scope: ["pub-eaa-providers"],
      coverage: "checked",
    },
    {
      id: "profile.service_type",
      source: "Tables D.3, E.3, F.3, G.3, H.3, I.3 (Service type identifier)",
      basis: "etsi",
      requirement:
        "Every ServiceTypeIdentifier, current or historical, is one the profile allows.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.service_status_forbidden",
      source:
        "Tables D.3, E.3, F.3, G.3, I.3 (Service current status, Current status starting date and time); clause 6.4.3",
      basis: "etsi",
      requirement:
        "ServiceStatus and StatusStartingTime are not used, and without a historical information period no ServiceHistory is published.",
      scope: ANNEX_D_TO_G_AND_I,
      coverage: "checked",
    },
    {
      id: "profile.service_status_required",
      source: "Table H.3; clauses 6.4.4 and 6.7",
      basis: "etsi",
      requirement:
        "Every service publishes an Annex H status and its starting time; history instances use Annex H statuses, identify the key by X509SKI, and are in descending order no later than the current status.",
      scope: ["pub-eaa-providers"],
      coverage: "checked",
      limit: "Identifying history by X509SKI only is local Publisher policy.",
    },
    {
      id: "profile.service_unique_identifier",
      source:
        "Table E.3 (Service information extensions); local policy for Annex D",
      basis: "etsi",
      requirement:
        "Annex D/E services carry a ServiceUniqueIdentifier extension, unique within the list.",
      scope: ["pid-providers", "wallet-providers"],
      coverage: "checked",
      limit:
        "Table D.3 adds no extension requirement; requiring it for PID is local Publisher policy.",
    },
    {
      id: "profile.service_certificate",
      source:
        "Tables D.3, E.3, F.3, G.3, I.3 (Service digital identity); clause 6.6.3",
      basis: "etsi",
      requirement:
        "Every service publishes at least one parseable X.509 certificate (optional for Annex H).",
      scope: ANNEX_D_TO_G_AND_I,
      coverage: "checked",
    },
    {
      id: "profile.service_certificate_role",
      source: "Tables D.3 and E.3; RFC 5280 sections 4.2.1.3 and 4.2.1.9",
      basis: "local_policy",
      requirement:
        "Annex D/E service certificates have consistent KeyUsage and BasicConstraints and a role compatible with the profile; insufficient evidence is reported, not refused.",
      scope: ["pid-providers", "wallet-providers"],
      coverage: "checked",
      limit:
        "The KeyUsage mapping is local policy; the extension-consistency rule is RFC 5280.",
    },
    {
      id: "profile.service_identity",
      source:
        "Tables D.3, E.3, F.3, G.3, H.3, I.3 (certified identity data include the TE name)",
      basis: "local_policy",
      requirement:
        "Each service certificate subject identifies the trusted entity: O equals TEName (Annex D to H), or the subject includes the Registrar name (Annex I).",
      scope: "all",
      coverage: "checked",
      limit:
        "Exact O equality is the Publisher's onboarding rule; the registration number in TETradeName is not matched against the subject.",
    },
    {
      id: "profile.relying_party_ca",
      source: "Tables F.3 and G.3 (Service digital identity)",
      basis: "local_policy",
      requirement:
        "WRPAC/WRPRC service certificates are CA certificates: critical BasicConstraints CA=true and KeyUsage keyCertSign.",
      scope: ["wrpac-providers", "wrprc-providers"],
      coverage: "checked",
    },
    {
      id: "profile.certificate_set_consistency",
      source: "Table H.3 (Service digital identity)",
      basis: "local_policy",
      requirement:
        "All certificates published for one Annex H service share one public key and one subject.",
      scope: ["pub-eaa-providers"],
      coverage: "checked",
    },
    {
      id: "profile.service_supply_point",
      source: "Table I.3 (Service supply points)",
      basis: "etsi",
      requirement:
        "Every Register publishes a machine-processable supply point.",
      scope: ["registrars"],
      coverage: "checked",
    },
    {
      id: "profile.entity_contact",
      source:
        "Tables D.2, E.2, F.2, G.2, H.2, I.2 (TE address); clause 6.5.3.2",
      basis: "etsi",
      requirement:
        "TEElectronicAddress contains a mailto: e-mail address, an http(s) web site and a tel: telephone number.",
      scope: "all",
      coverage: "checked",
    },
    {
      id: "profile.entity_information_uri",
      source: "Tables D.2, E.2, F.2, G.2, H.2, I.2 (TE information URI)",
      basis: "etsi",
      requirement:
        "The entity publishes its policies URL and the '<role prefix>/<CC>' URI naming an EU Member State.",
      scope: "all",
      coverage: "checked",
      limit:
        "Where the role URI is published (TEInformationURI or, for Annex H, TEElectronicAddress) follows the registry; which Member State is responsible is not verifiable from the artifact.",
    },
    {
      id: "profile.legal_basis",
      source: "Table H.2 (TE trade name)",
      basis: "etsi",
      requirement:
        "Each Pub-EAA entity's TETradeName contains the formatted OJ: legal-basis URI.",
      scope: ["pub-eaa-providers"],
      coverage: "schema",
    },
    {
      id: "external.trust",
      source: "TS 119 602 clause 6.3.13 semantics; signer authorisation",
      basis: "etsi",
      requirement:
        "The signer is authorised for the list and the certificates chain to a trust anchor.",
      scope: "all",
      coverage: "not_checked",
      limit:
        "External trust evidence is not available locally. It is reported by the optional Inspector assessment as a separate outcome, never as a local pass.",
    },
  ] satisfies readonly LoteArtifactRequirement[]);

export interface LoteArtifactFinding {
  /** The `LOTE_ARTIFACT_REQUIREMENTS` row that failed. */
  readonly requirement: string;
  /** The JSON path of the offending component. */
  readonly path: string;
  readonly message: string;
}

export interface LoteArtifactPreflightOptions {
  /** The publication time freshness is measured against. */
  readonly clock: Date;
  /** The certificate the artifact's signature was verified with. */
  readonly signingCertificatePem?: string;
  /** Highest sequence already published for this list, or null for none. */
  readonly highestStoredSequence?: number | null;
}

export interface LoteArtifactPreflightResult {
  /** null when LoTEType names no implemented profile. */
  readonly family: EnabledProfileFamily | null;
  readonly findings: readonly LoteArtifactFinding[];
  /** Ids of the rows this preflight evaluated for the profile. */
  readonly checked: readonly string[];
  /** Ids of the rows that remain outside the local preflight. */
  readonly notChecked: readonly string[];
}

/** Renders a finding the way CLI and web error lists show it. */
export function formatLoteArtifactFinding(
  finding: LoteArtifactFinding,
): string {
  return `[${finding.requirement}] ${finding.path}: ${finding.message}`;
}

function parseCertificate(value: string): X509Certificate | null {
  try {
    return new X509Certificate(
      value.includes("-----BEGIN") ? value : Buffer.from(value, "base64"),
    );
  } catch {
    return null;
  }
}

const isHttpUri = (value: string): boolean => /^https?:\/\//i.test(value);

function englishValue(values: readonly MultiLangString[] | undefined): string {
  return (
    (
      values?.find((value) => value.lang === "en") ?? values?.[0]
    )?.value?.trim() ?? ""
  );
}

function identityIncludes(
  identities: readonly ServiceDigitalIdentity[],
  certificate: X509Certificate,
): boolean {
  return identities.some((identity) =>
    (identity.X509Certificates ?? []).some((value) => {
      const parsed = parseCertificate(value.val);
      return parsed !== null && Buffer.from(parsed.raw).equals(certificate.raw);
    }),
  );
}

/**
 * Evaluates every row of the matrix that is decidable from the signed document
 * (and, for the sequence rule, the target store). An empty `findings` array is
 * a local pass for the rows listed in `checked`, nothing more.
 */
export function preflightLoteArtifact(
  document: LoTEDocument,
  options: LoteArtifactPreflightOptions,
): LoteArtifactPreflightResult {
  const findings: LoteArtifactFinding[] = [];
  const add = (requirement: string, path: string, message: string): void => {
    findings.push({ requirement, path, message });
  };
  const information = document.LoTE.ListAndSchemeInformation;
  const loTEType = information.LoTEType ?? "";
  const found = profileForLoTEType(loTEType);
  if (!found || !found.enabled) {
    add(
      "profile.lote_type",
      "LoTE.ListAndSchemeInformation.LoTEType",
      `'${loTEType || "(missing)"}' does not name an implemented TS 119 602 profile.`,
    );
    return summarise(null, findings);
  }
  const profile = getEnabledProfile(found.family);
  const family: EnabledProfileFamily = profile.family;

  checkSchemeInformation(profile, document, options, add);
  checkEntities(profile, document, add);
  return summarise(family, findings);
}

function summarise(
  family: EnabledProfileFamily | null,
  findings: readonly LoteArtifactFinding[],
): LoteArtifactPreflightResult {
  const applicable = LOTE_ARTIFACT_REQUIREMENTS.filter(
    (requirement) =>
      requirement.scope === "all" ||
      (family !== null && requirement.scope.includes(family)),
  );
  return {
    family,
    findings,
    checked: applicable
      .filter((requirement) => requirement.coverage === "checked")
      .map((requirement) => requirement.id),
    notChecked: applicable
      .filter((requirement) => requirement.coverage === "not_checked")
      .map((requirement) => requirement.id),
  };
}

type AddFinding = (requirement: string, path: string, message: string) => void;

const SCHEME = "LoTE.ListAndSchemeInformation";

function checkPostalAddresses(
  addresses: readonly PostalAddress[] | undefined,
  path: string,
  add: AddFinding,
): void {
  for (const [index, address] of (addresses ?? []).entries()) {
    const error = countryCodeError("Country", address.Country);
    if (error) add("base.country_codes", `${path}[${index}].Country`, error);
  }
}

function checkDateTime(
  value: unknown,
  path: string,
  add: AddFinding,
): Date | null {
  if (typeof value !== "string" || !isUtcDateTime(value)) {
    add(
      "base.date_time_form",
      path,
      `'${String(value)}' is not a UTC date-time in the form YYYY-MM-DDThh:mm:ssZ.`,
    );
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    add("base.date_time_form", path, `'${value}' is not a valid date-time.`);
    return null;
  }
  return parsed;
}

function checkSchemeInformation(
  profile: TrustedEntityProfile,
  document: LoTEDocument,
  options: LoteArtifactPreflightOptions,
  add: AddFinding,
): void {
  const information = document.LoTE.ListAndSchemeInformation;

  /* Table 1, explicit scheme information. */
  const explicit: readonly [string, unknown][] = [
    ["LoTEType", information.LoTEType],
    ["SchemeOperatorAddress", information.SchemeOperatorAddress],
    ["SchemeName", information.SchemeName],
    ["SchemeInformationURI", information.SchemeInformationURI],
    ["StatusDeterminationApproach", information.StatusDeterminationApproach],
    ["SchemeTypeCommunityRules", information.SchemeTypeCommunityRules],
    ["SchemeTerritory", information.SchemeTerritory],
    ["PolicyOrLegalNotice", information.PolicyOrLegalNotice],
  ];
  for (const [name, value] of explicit)
    if (
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0)
    )
      add(
        "base.explicit_scheme_information",
        `${SCHEME}.${name}`,
        `${profile.label} use explicit scheme information, so ${name} shall be present (TS 119 602 Table 1).`,
      );

  /* Version, sequence and dates. */
  if (information.LoTEVersionIdentifier !== LOTE_VERSION_IDENTIFIER)
    add(
      "profile.version_identifier",
      `${SCHEME}.LoTEVersionIdentifier`,
      `expected ${LOTE_VERSION_IDENTIFIER}, found '${String(information.LoTEVersionIdentifier)}'.`,
    );
  const sequence = information.LoTESequenceNumber;
  if (!Number.isInteger(sequence) || sequence < 1)
    add(
      "base.sequence_number",
      `${SCHEME}.LoTESequenceNumber`,
      `'${String(sequence)}' is not a positive integer.`,
    );
  else if (
    options.highestStoredSequence !== undefined &&
    options.highestStoredSequence !== null &&
    sequence < options.highestStoredSequence
  )
    add(
      "base.sequence_number",
      `${SCHEME}.LoTESequenceNumber`,
      `${sequence} is lower than version ${options.highestStoredSequence} already published for this list; a sequence number is never recycled to a lower value.`,
    );

  const issued = checkDateTime(
    information.ListIssueDateTime,
    `${SCHEME}.ListIssueDateTime`,
    add,
  );
  const nextUpdate =
    information.NextUpdate === null
      ? null
      : checkDateTime(information.NextUpdate, `${SCHEME}.NextUpdate`, add);
  if (information.NextUpdate === null)
    add(
      "base.freshness",
      `${SCHEME}.NextUpdate`,
      "a null NextUpdate closes the list; a closed LoTE is not an ordinary publication.",
    );
  if (issued && issued > options.clock)
    add(
      "base.freshness",
      `${SCHEME}.ListIssueDateTime`,
      `${information.ListIssueDateTime} is later than the publication time ${options.clock.toISOString()}.`,
    );
  if (nextUpdate) {
    if (issued && nextUpdate <= issued)
      add(
        "base.freshness",
        `${SCHEME}.NextUpdate`,
        `${information.NextUpdate} is not later than ListIssueDateTime ${information.ListIssueDateTime}.`,
      );
    if (nextUpdate <= options.clock)
      add(
        "base.freshness",
        `${SCHEME}.NextUpdate`,
        `${information.NextUpdate} has passed at publication time ${options.clock.toISOString()}; the list is expired.`,
      );
    if (issued && profile.maxNextUpdateMonths !== undefined) {
      const latest = addUtcCalendarMonths(issued, profile.maxNextUpdateMonths);
      if (nextUpdate > latest)
        add(
          "profile.next_update_window",
          `${SCHEME}.NextUpdate`,
          `${profile.label} require it within ${profile.maxNextUpdateMonths} calendar months of ListIssueDateTime, i.e. no later than ${latest.toISOString()}.`,
        );
    }
  }

  /* Names, territory and addresses. */
  const territory = information.SchemeTerritory ?? "";
  if (territory && !isCountryOrGroupingCode(territory))
    add(
      "base.country_codes",
      `${SCHEME}.SchemeTerritory`,
      `'${territory}' is not a clause 6.1.5 country or grouping code.`,
    );
  for (const [index, name] of (information.SchemeName ?? []).entries())
    if (territory && !name.value.startsWith(`${territory}:`))
      add(
        "base.scheme_name_territory",
        `${SCHEME}.SchemeName[${index}]`,
        `'${name.value}' does not start with '${territory}:'.`,
      );
  const operatorAddress = information.SchemeOperatorAddress;
  checkPostalAddresses(
    operatorAddress?.SchemeOperatorPostalAddress,
    `${SCHEME}.SchemeOperatorAddress.SchemeOperatorPostalAddress`,
    add,
  );
  const operatorUris = (
    operatorAddress?.SchemeOperatorElectronicAddress ?? []
  ).map((uri) => uri.uriValue);
  if (!operatorUris.some((uri) => uri.startsWith("mailto:")))
    add(
      "base.operator_electronic_address",
      `${SCHEME}.SchemeOperatorAddress.SchemeOperatorElectronicAddress`,
      "no mailto: e-mail address is published.",
    );
  if (!operatorUris.some(isHttpUri))
    add(
      "base.operator_electronic_address",
      `${SCHEME}.SchemeOperatorAddress.SchemeOperatorElectronicAddress`,
      "no http(s) web site is published.",
    );

  /* Profile scheme metadata. */
  if (
    profile.statusDeterminationApproach &&
    information.StatusDeterminationApproach !==
      profile.statusDeterminationApproach
  )
    add(
      "profile.scheme_metadata",
      `${SCHEME}.StatusDeterminationApproach`,
      `expected '${profile.statusDeterminationApproach}', found '${information.StatusDeterminationApproach ?? "(missing)"}'.`,
    );
  if (
    profile.schemeRules &&
    information.SchemeTypeCommunityRules !== undefined &&
    !information.SchemeTypeCommunityRules.some(
      (rule) => rule.uriValue === profile.schemeRules,
    )
  )
    add(
      "profile.scheme_metadata",
      `${SCHEME}.SchemeTypeCommunityRules`,
      `does not contain '${profile.schemeRules}'.`,
    );
  if (
    profile.fixedSchemeTerritory &&
    territory !== profile.fixedSchemeTerritory
  )
    add(
      "profile.scheme_metadata",
      `${SCHEME}.SchemeTerritory`,
      `${profile.label} fix it at '${profile.fixedSchemeTerritory}', found '${territory || "(missing)"}'.`,
    );
  if (
    (ANNEX_D_TO_G_AND_I as readonly string[]).includes(profile.family) &&
    (information.SchemeInformationURI ?? []).length < 2
  )
    add(
      "profile.scheme_information_uri",
      `${SCHEME}.SchemeInformationURI`,
      `${profile.label} require at least 2 values: the list information URI and the previous-versions URI.`,
    );
  if (profile.historicalInformationPeriod !== undefined) {
    if (
      information.HistoricalInformationPeriod !==
      profile.historicalInformationPeriod
    )
      add(
        "profile.historical_information_period",
        `${SCHEME}.HistoricalInformationPeriod`,
        `${profile.label} fix it at ${profile.historicalInformationPeriod}, found '${information.HistoricalInformationPeriod ?? "(missing)"}'.`,
      );
  } else if (information.HistoricalInformationPeriod !== undefined)
    add(
      "profile.historical_information_period",
      `${SCHEME}.HistoricalInformationPeriod`,
      `${profile.label} do not publish this component.`,
    );

  checkPointers(profile, document, options, add);
}

function checkPointers(
  profile: TrustedEntityProfile,
  document: LoTEDocument,
  options: LoteArtifactPreflightOptions,
  add: AddFinding,
): void {
  const information = document.LoTE.ListAndSchemeInformation;
  const pointers = information.PointersToOtherLoTE ?? [];
  const path = `${SCHEME}.PointersToOtherLoTE`;
  if (!profile.publishesSelfPointer) {
    if (information.PointersToOtherLoTE !== undefined)
      add(
        "profile.no_pointers",
        path,
        `${profile.label} require PointersToOtherLoTE to be absent.`,
      );
    return;
  }
  const signer = options.signingCertificatePem
    ? parseCertificate(options.signingCertificatePem)
    : null;
  const distributionPoints = information.DistributionPoints ?? [];
  const operatorName = englishValue(information.SchemeOperatorName);

  /*
    One pointer and one of its qualifiers must together be the complete
    self-pointer: this list's type, territory and operator, the JAdES media
    type, a location that is one of this list's DistributionPoints and, when
    the signer is known, the signing certificate among the pointer's
    identities. Properties are never combined across pointers or qualifiers,
    so a location from one row and an identity from another cannot pass.
    Further pointers, including alternate or partial ones, are permitted once
    one complete witness exists: the profile asks for a pointer to the list
    itself, not for every pointer to be one.
  */
  const shortfalls: string[] = [];
  for (const [pointerIndex, pointer] of pointers.entries()) {
    const located =
      distributionPoints.length === 0 ||
      distributionPoints.includes(pointer.LoTELocation);
    const signed =
      signer === null ||
      identityIncludes(pointer.ServiceDigitalIdentities ?? [], signer);
    for (const [qualifierIndex, qualifier] of (
      pointer.LoTEQualifiers ?? []
    ).entries()) {
      const names =
        qualifier.LoTEType === information.LoTEType &&
        qualifier.SchemeTerritory === information.SchemeTerritory &&
        operatorName !== "" &&
        englishValue(qualifier.SchemeOperatorName) === operatorName;
      if (!names) continue;
      const missing = [
        ...(located
          ? []
          : [
              `location '${pointer.LoTELocation}' is none of the DistributionPoints (${distributionPoints.join(", ")})`,
            ]),
        ...(signed
          ? []
          : ["no identity is the certificate that signed this artifact"]),
        ...(qualifier.MimeType === "application/jose"
          ? []
          : [
              `MimeType '${qualifier.MimeType ?? "(missing)"}' is not 'application/jose'`,
            ]),
      ];
      if (missing.length === 0) return;
      shortfalls.push(
        `[${pointerIndex}].LoTEQualifiers[${qualifierIndex}]: ${missing.join("; ")}`,
      );
    }
  }
  add(
    "profile.self_pointer",
    path,
    shortfalls.length === 0
      ? `${profile.label} require a pointer to the list itself: no pointer has a qualifier naming LoTEType '${information.LoTEType ?? ""}', territory '${information.SchemeTerritory ?? ""}' and scheme operator '${operatorName}'.`
      : `${profile.label} require one complete pointer to the list itself; no single pointer and qualifier provides every property (${shortfalls.join(" | ")}).`,
  );
}

function checkEntities(
  profile: TrustedEntityProfile,
  document: LoTEDocument,
  add: AddFinding,
): void {
  const family = profile.family as EnabledProfileFamily;
  const uniqueIdentifiers = new Map<string, string>();
  for (const [entityIndex, entity] of (
    document.LoTE.TrustedEntitiesList ?? []
  ).entries()) {
    const entityPath = `LoTE.TrustedEntitiesList[${entityIndex}]`;
    const information = entity.TrustedEntityInformation;
    const teName = englishValue(information.TEName);
    const infoPath = `${entityPath}.TrustedEntityInformation`;

    checkPostalAddresses(
      information.TEAddress?.TEPostalAddress,
      `${infoPath}.TEAddress.TEPostalAddress`,
      add,
    );
    const electronic = (information.TEAddress?.TEElectronicAddress ?? []).map(
      (uri) => uri.uriValue,
    );
    for (const [scheme, test] of [
      ["mailto: e-mail address", (uri: string) => uri.startsWith("mailto:")],
      ["http(s) web site", isHttpUri],
      ["tel: telephone number", (uri: string) => uri.startsWith("tel:")],
    ] as const)
      if (!electronic.some(test))
        add(
          "profile.entity_contact",
          `${infoPath}.TEAddress.TEElectronicAddress`,
          `no ${scheme} is published for '${teName}'.`,
        );
    checkRoleUri(
      profile,
      information.TEInformationURI,
      electronic,
      infoPath,
      add,
    );

    for (const [
      serviceIndex,
      service,
    ] of entity.TrustedEntityServices.entries()) {
      const servicePath = `${entityPath}.TrustedEntityServices[${serviceIndex}]`;
      const si = service.ServiceInformation;
      const siPath = `${servicePath}.ServiceInformation`;
      const serviceType = si.ServiceTypeIdentifier ?? "";
      if (!profile.allowedServiceTypes.includes(serviceType))
        add(
          "profile.service_type",
          `${siPath}.ServiceTypeIdentifier`,
          `'${serviceType || "(missing)"}' is not allowed for ${profile.label}.`,
        );

      for (const [index, extension] of (
        si.ServiceInformationExtensions ?? []
      ).entries())
        if (typeof extension.Critical !== "boolean")
          add(
            "base.extension_criticality",
            `${siPath}.ServiceInformationExtensions[${index}].Critical`,
            "the extension does not state its criticality.",
          );
      if (profile.requiresServiceUniqueIdentifier) {
        const identifier = (si.ServiceInformationExtensions ?? [])
          .map((extension) => extension["ServiceUniqueIdentifier"])
          .find((value): value is string => typeof value === "string");
        if (!identifier)
          add(
            "profile.service_unique_identifier",
            `${siPath}.ServiceInformationExtensions`,
            `${profile.label} services carry a ServiceUniqueIdentifier extension.`,
          );
        else if (uniqueIdentifiers.has(identifier))
          add(
            "profile.service_unique_identifier",
            `${siPath}.ServiceInformationExtensions`,
            `'${identifier}' is already the identifier of ${uniqueIdentifiers.get(identifier)}.`,
          );
        else uniqueIdentifiers.set(identifier, servicePath);
      }

      if (
        profile.requiresServiceSupplyPoint &&
        (si.ServiceSupplyPoints ?? []).length === 0
      )
        add(
          "profile.service_supply_point",
          `${siPath}.ServiceSupplyPoints`,
          `${profile.label} services require a machine-processable ServiceSupplyPoint.`,
        );

      checkServiceStatus(profile, service, servicePath, add);
      checkServiceCertificates(family, profile, si.ServiceDigitalIdentity, {
        teName,
        path: `${siPath}.ServiceDigitalIdentity`,
        add,
      });
    }
  }
}

function checkRoleUri(
  profile: TrustedEntityProfile,
  informationUris: readonly NonEmptyMultiLangURI[] | undefined,
  electronic: readonly string[],
  infoPath: string,
  add: AddFinding,
): void {
  const information = (informationUris ?? []).map((uri) => uri.uriValue);
  const prefix = `${profile.roleUriPrefix ?? ""}/`;
  const location = profile.roleUriInElectronicAddress
    ? "TEAddress.TEElectronicAddress"
    : "TEInformationURI";
  const candidates = profile.roleUriInElectronicAddress
    ? electronic
    : information;
  const roleUris = candidates.filter((uri) => uri.startsWith(prefix));
  if (profile.roleUriPrefix) {
    if (roleUris.length === 0)
      add(
        "profile.entity_information_uri",
        `${infoPath}.${location}`,
        `no '${prefix}<CC>' role URI is published.`,
      );
    for (const uri of roleUris) {
      const code = uri.slice(prefix.length);
      if (!EU_MEMBER_STATE_CODES.includes(code))
        add(
          "profile.entity_information_uri",
          `${infoPath}.${location}`,
          `role URI '${uri}' does not end in the ISO 3166-1 alpha-2 code of an EU Member State.`,
        );
    }
  }
  if (!information.some((uri) => isHttpUri(uri) && !uri.startsWith(prefix)))
    add(
      "profile.entity_information_uri",
      `${infoPath}.TEInformationURI`,
      "no http(s) URL of the entity's policies and terms is published.",
    );
}

function checkServiceStatus(
  profile: TrustedEntityProfile,
  service: TrustedEntityService,
  servicePath: string,
  add: AddFinding,
): void {
  const si = service.ServiceInformation;
  const siPath = `${servicePath}.ServiceInformation`;
  for (const [index, instance] of (service.ServiceHistory ?? []).entries()) {
    const type = instance.ServiceTypeIdentifier;
    if (type !== undefined && !profile.allowedServiceTypes.includes(type))
      add(
        "profile.service_type",
        `${servicePath}.ServiceHistory[${index}].ServiceTypeIdentifier`,
        `'${type}' is not allowed for ${profile.label}.`,
      );
  }

  if (!profile.usesServiceStatus) {
    for (const name of ["ServiceStatus", "StatusStartingTime"] as const)
      if (si[name] !== undefined)
        add(
          "profile.service_status_forbidden",
          `${siPath}.${name}`,
          `${profile.label} shall not use ${name}.`,
        );
    if (service.ServiceHistory !== undefined)
      add(
        "profile.service_status_forbidden",
        `${servicePath}.ServiceHistory`,
        `${profile.label} keep no historical information, so no ServiceHistory is published.`,
      );
    return;
  }

  const statuses = Object.values(profile.serviceStatuses ?? {});
  if (!si.ServiceStatus || !statuses.includes(si.ServiceStatus))
    add(
      "profile.service_status_required",
      `${siPath}.ServiceStatus`,
      `expected one of ${statuses.join(", ")}, found '${si.ServiceStatus ?? "(missing)"}'.`,
    );
  const current =
    si.StatusStartingTime === undefined
      ? null
      : checkDateTime(
          si.StatusStartingTime,
          `${siPath}.StatusStartingTime`,
          add,
        );
  if (si.StatusStartingTime === undefined)
    add(
      "profile.service_status_required",
      `${siPath}.StatusStartingTime`,
      `${profile.label} publish the instant the current status began.`,
    );
  let previous = current;
  for (const [index, instance] of (service.ServiceHistory ?? []).entries()) {
    const path = `${servicePath}.ServiceHistory[${index}]`;
    if (!statuses.includes(instance.ServiceStatus))
      add(
        "profile.service_status_required",
        `${path}.ServiceStatus`,
        `expected one of ${statuses.join(", ")}, found '${instance.ServiceStatus}'.`,
      );
    const identity = instance.ServiceDigitalIdentity ?? {};
    if (
      (identity.X509SKIs ?? []).length === 0 ||
      (identity.X509Certificates ?? []).length > 0
    )
      add(
        "profile.service_status_required",
        `${path}.ServiceDigitalIdentity`,
        "a history instance identifies the key by X509SKI only, never by the certificate.",
      );
    const started = checkDateTime(
      instance.StatusStartingTime,
      `${path}.StatusStartingTime`,
      add,
    );
    if (started && previous && started > previous)
      add(
        "profile.service_status_required",
        `${path}.StatusStartingTime`,
        "history instances are in descending order of status change and never later than the current status.",
      );
    if (started) previous = started;
  }
}

function checkServiceCertificates(
  family: EnabledProfileFamily,
  profile: TrustedEntityProfile,
  identity: ServiceDigitalIdentity | undefined,
  context: { teName: string; path: string; add: AddFinding },
): void {
  const { teName, path, add } = context;
  const certificates = (identity?.X509Certificates ?? []).flatMap(
    (value, index) => {
      const parsed = parseCertificate(value.val);
      if (parsed) return [parsed];
      add(
        "profile.service_certificate",
        `${path}.X509Certificates[${index}]`,
        `'${value.val.slice(0, 24)}…' does not parse as an X.509 certificate.`,
      );
      return [];
    },
  );
  if (profile.requiresServiceCertificate && certificates.length === 0) {
    add(
      "profile.service_certificate",
      path,
      `${profile.label} services require an X.509 certificate.`,
    );
    return;
  }
  if (certificates.length === 0) return;

  const role = assessServiceCertificatesRole(family, certificates);
  if (role?.outcome === "incompatible" && role.error)
    add("profile.service_certificate_role", path, role.error);

  for (const certificate of certificates) {
    const mismatch = profile.requiresRegistrarCertificateIdentity
      ? checkRegistrarCertificateIdentity(certificate, teName)
      : checkCertificateSubjectOrganisation(certificate, teName);
    if (mismatch) add("profile.service_identity", path, mismatch);
    if (family === "wrpac-providers" || family === "wrprc-providers") {
      const unusable = checkRelyingPartyCaCertificate(
        certificate,
        family === "wrpac-providers" ? "WRPAC" : "WRPRC",
      );
      if (unusable) add("profile.relying_party_ca", path, unusable);
    }
  }
  if (family === "pub-eaa-providers") {
    const inconsistent = checkCertificateSetConsistency(certificates);
    if (inconsistent)
      add("profile.certificate_set_consistency", path, inconsistent);
  }
}
