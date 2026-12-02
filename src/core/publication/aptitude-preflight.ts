/**
 * Local profile preflight for an APTITUDE PR #135 pilot LoTE.
 *
 * This is a separate requirement matrix from `LOTE_ARTIFACT_REQUIREMENTS`: the
 * pilot deliberately departs from the strict TS 119 602 Annex D-I archive and
 * self-pointer arrangements, so applying the strict matrix as the blocking
 * rule would misjudge a valid pilot artifact. A pilot artifact is reported on
 * both axes: the pilot rules below are blocking, and the strict ETSI findings
 * are informational deviations, labelled as such. Neither axis is a claim of
 * external trust or of OJA authentication.
 *
 * The preflight only reads. It never repairs or re-signs the payload.
 */
import { X509Certificate } from "node:crypto";
import type {
  LoTEDocument,
  ServiceHistoryInstance,
  ServiceInformation,
  TrustedEntity,
  TrustedEntityService,
} from "../model/types.js";
import {
  pilotAllowsServiceType,
  pilotProfileForLoTEType,
  type PilotProfile,
  type PilotProfileFamily,
} from "../profiles/aptitude-pr135-1941b7f.js";
import { preflightLoteArtifact } from "./lote-artifact-preflight.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import {
  EU_MEMBER_STATE_CODES,
  isLegalBasisReference,
  isUtcDateTime,
} from "../model/lexical.js";
import { countryCodeError } from "../model/country-code.js";

export type AptitudeRequirementCoverage = "checked" | "not_checked";

export interface AptitudeRequirement {
  readonly id: string;
  readonly source: string;
  readonly requirement: string;
  readonly coverage: AptitudeRequirementCoverage;
  readonly limit?: string;
}

export const APTITUDE_LOTE_REQUIREMENTS: readonly AptitudeRequirement[] =
  Object.freeze([
    {
      id: "aptitude.profile_identity",
      source: "APTITUDE PR #135 list profile (explicit profile selection)",
      requirement:
        "The publication states the versioned pilot profile; it is never inferred from the hostname, filename or a missing self-pointer.",
      coverage: "checked",
    },
    {
      id: "aptitude.lote_type",
      source: "APTITUDE PR #135 additional requirements table (LoTEType)",
      requirement: "LoTEType is the URI of the selected pilot type.",
      coverage: "checked",
    },
    {
      id: "aptitude.explicit_scheme_information",
      source: "TS 119 602 clause 6.3.0 Table 1 (explicit column)",
      requirement:
        "LoTEType, SchemeOperatorAddress, SchemeName, SchemeInformationURI, StatusDeterminationApproach, SchemeTypeCommunityRules, SchemeTerritory and PolicyOrLegalNotice are present.",
      coverage: "checked",
    },
    {
      id: "aptitude.scheme_information_uri",
      source:
        "APTITUDE PR #135 additional requirements table (SchemeInformationURI)",
      requirement:
        "SchemeInformationURI contains exactly one URI: the configured OJA publication URI for this type.",
      coverage: "checked",
      limit:
        "The URI is compared with the configured value when one is supplied; dereferencing it is not checked.",
    },
    {
      id: "aptitude.scheme_metadata",
      source:
        "APTITUDE PR #135 additional requirements table (status and scheme rules)",
      requirement:
        "StatusDeterminationApproach and SchemeTypeCommunityRules carry the pilot type URIs and SchemeTerritory is EU.",
      coverage: "checked",
    },
    {
      id: "aptitude.freshness",
      source:
        "APTITUDE PR #135 additional requirements table (ListIssueDateTime, NextUpdate)",
      requirement:
        "NextUpdate is non-null, later than ListIssueDateTime, not expired at the publication time, and at most six calendar months after ListIssueDateTime.",
      coverage: "checked",
    },
    {
      id: "aptitude.sequence_number",
      source:
        "APTITUDE PR #135 additional requirements table (LoTESequenceNumber)",
      requirement:
        "The sequence number is a positive integer and is not lower than the target store's published version.",
      coverage: "checked",
      limit: "Only the target publication store is consulted.",
    },
    {
      id: "aptitude.no_pointers",
      source:
        "APTITUDE PR #135 additional requirements table (PointersToOtherLoTE)",
      requirement: "PointersToOtherLoTE is absent.",
      coverage: "checked",
    },
    {
      id: "aptitude.no_distribution_points",
      source:
        "APTITUDE PR #135 additional requirements table (DistributionPoints)",
      requirement:
        "DistributionPoints is absent; the OJA supplies the fixed endpoint.",
      coverage: "checked",
    },
    {
      id: "aptitude.no_scheme_extensions",
      source:
        "APTITUDE PR #135 additional requirements table (SchemeExtensions)",
      requirement: "SchemeExtensions is absent.",
      coverage: "checked",
    },
    {
      id: "aptitude.historical_information_period",
      source:
        "APTITUDE PR #135 additional requirements table (HistoricalInformationPeriod)",
      requirement:
        "PuB-EAA fixes HistoricalInformationPeriod at 65535; every other pilot type omits it.",
      coverage: "checked",
    },
    {
      id: "aptitude.entity_list_presence",
      source:
        "APTITUDE PR #135 additional requirements table (TrustedEntitiesList)",
      requirement:
        "TrustedEntitiesList is absent when no entity is approved and, when present, is a non-empty array.",
      coverage: "checked",
    },
    {
      id: "aptitude.entity_information",
      source:
        "APTITUDE PR #135 additional requirements table (TrustedEntityInformation)",
      requirement:
        "TEName, TETradeName, TEAddress with postal/electronic contact data and TEInformationURI with the role URI are present.",
      coverage: "checked",
      limit:
        "The responsible Member State in the role URI is checked as an EU code; the underlying mandate is not verifiable from the artifact.",
    },
    {
      id: "aptitude.entity_extensions_absent",
      source:
        "APTITUDE PR #135 additional requirements table (TEInformationExtensions)",
      requirement: "TEInformationExtensions is absent.",
      coverage: "checked",
    },
    {
      id: "aptitude.service_type",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceTypeIdentifier)",
      requirement:
        "Services use the pilot type's Issuance/Revocation identifiers, or the APTITUDE EAA pattern.",
      coverage: "checked",
    },
    {
      id: "aptitude.service_status",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceStatus, StatusStartingTime)",
      requirement:
        "PuB-EAA publishes notified/withdrawn statuses and their starting times; the other types publish neither.",
      coverage: "checked",
    },
    {
      id: "aptitude.history_identity",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceHistoryInstance)",
      requirement:
        "Only PuB-EAA has ServiceHistory; an instance identifies the key by X509SKI only, carries no ServiceTypeIdentifier or ServiceInformationExtensions, and is ordered no later than the current status.",
      coverage: "checked",
      limit:
        "Whether a status time was needlessly reset on republication is not decidable without the previous version; the check only rejects a first status earlier than ListIssueDateTime.",
    },
    {
      id: "aptitude.service_extensions",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceInformationExtensions)",
      requirement:
        "Wallet Providers publish a ServiceUniqueIdentifier extension with stated criticality; every other pilot type omits the component.",
      coverage: "checked",
    },
    {
      id: "aptitude.service_supply_point",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceSupplyPoints)",
      requirement:
        "Registrars publish a machine-processable Register supply point.",
      coverage: "checked",
    },
    {
      id: "aptitude.service_certificate",
      source:
        "APTITUDE PR #135 additional requirements table (ServiceDigitalIdentity)",
      requirement:
        "Every current service publishes at least one parseable X.509 trust-anchor certificate.",
      coverage: "checked",
    },
    {
      id: "aptitude.trust_anchor_coherence",
      source: "APTITUDE PR #135 implementation choices (StatusCoherenceOnSti)",
      requirement:
        "An entity's Issuance and Revocation services for one attestation type share the same trust anchors.",
      coverage: "checked",
    },
    {
      id: "aptitude.sdi_matching",
      source: "APTITUDE PR #135 pilot constraints (SdiMatching)",
      requirement:
        "At least one certificate organisationName in a service digital identity equals at least one TEName value.",
      coverage: "checked",
    },
    {
      id: "aptitude.schema",
      source: "TS 119 602 Annex A.1 JSON schema; pilot payload shape",
      requirement:
        "The LoTE claim validates against the pinned ETSI JSON schema.",
      coverage: "not_checked",
      limit:
        "The publication path runs `validateEtsiStruct` before this preflight; this matrix is semantic only.",
    },
    {
      id: "aptitude.external_trust",
      source: "APTITUDE PR #135 OJA bootstrap assumption",
      requirement:
        "The OJA is accepted as unsigned discovery data; the signer set is supplied, not independently authenticated.",
      coverage: "not_checked",
      limit:
        "No OJA publication endpoint or independent OJA authentication is available locally.",
    },
  ]);

export interface AptitudePreflightFinding {
  readonly requirement: string;
  readonly path: string;
  readonly message: string;
}

export interface AptitudePreflightOptions {
  readonly clock: Date;
  readonly highestStoredSequence?: number | null;
  /** The configured OJA publication URI for this type, when known. */
  readonly ojaPublicationUri?: string;
  /** The signing certificate PEM, for the strict deviation report. */
  readonly signingCertificatePem?: string;
}

export interface AptitudePreflightResult {
  readonly family: PilotProfileFamily | null;
  readonly findings: readonly AptitudePreflightFinding[];
  /** Informational strict ETSI findings; never a pass for the pilot profile. */
  readonly strictDeviations: readonly string[];
  readonly checked: readonly string[];
  readonly notChecked: readonly string[];
}

export function formatAptitudeFinding(
  finding: AptitudePreflightFinding,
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

function organisationOf(certificate: X509Certificate): string | null {
  for (const line of certificate.subject.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("O=")) return trimmed.slice(2).trim();
  }
  return null;
}

function checkDateTime(
  value: unknown,
  path: string,
  add: (requirement: string, path: string, message: string) => void,
): Date | null {
  if (typeof value !== "string" || !isUtcDateTime(value)) {
    add(
      "aptitude.explicit_scheme_information",
      path,
      `'${String(value)}' is not a UTC date-time in the form YYYY-MM-DDThh:mm:ssZ.`,
    );
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    add(
      "aptitude.explicit_scheme_information",
      path,
      `'${value}' is not a valid date-time.`,
    );
    return null;
  }
  return parsed;
}

function checkExplicitSchemeInformation(
  document: LoTEDocument,
  add: (requirement: string, path: string, message: string) => void,
): void {
  const information = document.LoTE.ListAndSchemeInformation;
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
        "aptitude.explicit_scheme_information",
        `LoTE.ListAndSchemeInformation.${name}`,
        `${name} is required explicit scheme information.`,
      );
}

function checkSchemeInformation(
  profile: PilotProfile,
  document: LoTEDocument,
  options: AptitudePreflightOptions,
  add: (requirement: string, path: string, message: string) => void,
): void {
  const information = document.LoTE.ListAndSchemeInformation;
  const scheme = "LoTE.ListAndSchemeInformation";

  if (information.LoTEType !== profile.loTEType)
    add(
      "aptitude.lote_type",
      `${scheme}.LoTEType`,
      `expected '${profile.loTEType}', found '${information.LoTEType ?? "(missing)"}'.`,
    );
  if (information.LoTEVersionIdentifier !== 1)
    add(
      "aptitude.explicit_scheme_information",
      `${scheme}.LoTEVersionIdentifier`,
      `expected 1, found '${String(information.LoTEVersionIdentifier)}'.`,
    );
  const sequence = information.LoTESequenceNumber;
  if (!Number.isInteger(sequence) || sequence < 1)
    add(
      "aptitude.sequence_number",
      `${scheme}.LoTESequenceNumber`,
      `'${String(sequence)}' is not a positive integer.`,
    );
  else if (
    options.highestStoredSequence !== undefined &&
    options.highestStoredSequence !== null &&
    sequence < options.highestStoredSequence
  )
    add(
      "aptitude.sequence_number",
      `${scheme}.LoTESequenceNumber`,
      `${sequence} is lower than version ${options.highestStoredSequence} already published for this list.`,
    );

  const issued = checkDateTime(
    information.ListIssueDateTime,
    `${scheme}.ListIssueDateTime`,
    add,
  );
  const nextUpdate =
    information.NextUpdate === null
      ? null
      : checkDateTime(information.NextUpdate, `${scheme}.NextUpdate`, add);
  if (information.NextUpdate === null)
    add(
      "aptitude.freshness",
      `${scheme}.NextUpdate`,
      "the pilot does not publish a closed list; NextUpdate is required.",
    );
  if (issued && issued > options.clock)
    add(
      "aptitude.freshness",
      `${scheme}.ListIssueDateTime`,
      `${information.ListIssueDateTime} is later than the publication time ${options.clock.toISOString()}.`,
    );
  if (nextUpdate) {
    if (issued && nextUpdate <= issued)
      add(
        "aptitude.freshness",
        `${scheme}.NextUpdate`,
        `${information.NextUpdate} is not later than ListIssueDateTime ${information.ListIssueDateTime}.`,
      );
    if (nextUpdate <= options.clock)
      add(
        "aptitude.freshness",
        `${scheme}.NextUpdate`,
        `${information.NextUpdate} has passed at publication time ${options.clock.toISOString()}; the list is expired.`,
      );
    if (issued) {
      const latest = addUtcCalendarMonths(issued, 6);
      if (nextUpdate > latest)
        add(
          "aptitude.freshness",
          `${scheme}.NextUpdate`,
          `NextUpdate is later than six calendar months after ListIssueDateTime, i.e. later than ${latest.toISOString()}.`,
        );
    }
  }

  if (information.SchemeTerritory !== "EU")
    add(
      "aptitude.scheme_metadata",
      `${scheme}.SchemeTerritory`,
      `expected 'EU', found '${information.SchemeTerritory ?? "(missing)"}'.`,
    );
  for (const [index, name] of (information.SchemeName ?? []).entries())
    if (!name.value.startsWith(`${information.SchemeTerritory ?? ""}:`))
      add(
        "aptitude.explicit_scheme_information",
        `${scheme}.SchemeName[${index}]`,
        `'${name.value}' does not start with '${information.SchemeTerritory ?? ""}:'.`,
      );
  const operatorAddress = information.SchemeOperatorAddress;
  for (const [index, address] of (
    operatorAddress?.SchemeOperatorPostalAddress ?? []
  ).entries()) {
    const error = countryCodeError("Country", address.Country);
    if (error)
      add(
        "aptitude.explicit_scheme_information",
        `${scheme}.SchemeOperatorAddress.SchemeOperatorPostalAddress[${index}].Country`,
        error,
      );
  }
  const operatorUris = (
    operatorAddress?.SchemeOperatorElectronicAddress ?? []
  ).map((uri) => uri.uriValue);
  if (!operatorUris.some((uri) => uri.startsWith("mailto:")))
    add(
      "aptitude.explicit_scheme_information",
      `${scheme}.SchemeOperatorAddress.SchemeOperatorElectronicAddress`,
      "no mailto: e-mail address is published.",
    );
  if (!operatorUris.some((uri) => /^https?:\/\//i.test(uri)))
    add(
      "aptitude.explicit_scheme_information",
      `${scheme}.SchemeOperatorAddress.SchemeOperatorElectronicAddress`,
      "no http(s) web site is published.",
    );

  const schemeInformationUri = information.SchemeInformationURI ?? [];
  if (schemeInformationUri.length !== 1)
    add(
      "aptitude.scheme_information_uri",
      `${scheme}.SchemeInformationURI`,
      `the pilot requires exactly one OJA publication URI, found ${schemeInformationUri.length}.`,
    );
  if (
    options.ojaPublicationUri !== undefined &&
    schemeInformationUri.length === 1 &&
    schemeInformationUri[0]!.uriValue !== options.ojaPublicationUri
  )
    add(
      "aptitude.scheme_information_uri",
      `${scheme}.SchemeInformationURI[0]`,
      `'${schemeInformationUri[0]!.uriValue}' is not the configured OJA publication URI '${options.ojaPublicationUri}'.`,
    );

  if (
    information.StatusDeterminationApproach !==
    profile.statusDeterminationApproach
  )
    add(
      "aptitude.scheme_metadata",
      `${scheme}.StatusDeterminationApproach`,
      `expected '${profile.statusDeterminationApproach}', found '${information.StatusDeterminationApproach ?? "(missing)"}'.`,
    );
  if (
    !(information.SchemeTypeCommunityRules ?? []).some(
      (rule) => rule.uriValue === profile.schemeRules,
    )
  )
    add(
      "aptitude.scheme_metadata",
      `${scheme}.SchemeTypeCommunityRules`,
      `does not contain '${profile.schemeRules}'.`,
    );

  if (information.PointersToOtherLoTE !== undefined)
    add(
      "aptitude.no_pointers",
      `${scheme}.PointersToOtherLoTE`,
      "the pilot requires PointersToOtherLoTE to be absent.",
    );
  if (information.DistributionPoints !== undefined)
    add(
      "aptitude.no_distribution_points",
      `${scheme}.DistributionPoints`,
      "the pilot requires DistributionPoints to be absent; the OJA supplies the fixed endpoint.",
    );
  if (information.SchemeExtensions !== undefined)
    add(
      "aptitude.no_scheme_extensions",
      `${scheme}.SchemeExtensions`,
      "APTITUDE does not use scheme extensions.",
    );

  if (profile.historicalInformationPeriod !== undefined) {
    if (
      information.HistoricalInformationPeriod !==
      profile.historicalInformationPeriod
    )
      add(
        "aptitude.historical_information_period",
        `${scheme}.HistoricalInformationPeriod`,
        `${profile.label} fixes it at ${profile.historicalInformationPeriod}, found '${information.HistoricalInformationPeriod ?? "(missing)"}'.`,
      );
  } else if (information.HistoricalInformationPeriod !== undefined)
    add(
      "aptitude.historical_information_period",
      `${scheme}.HistoricalInformationPeriod`,
      `${profile.label} do not publish HistoricalInformationPeriod.`,
    );
}

function checkEntityInformation(
  profile: PilotProfile,
  entityIndex: number,
  entity: TrustedEntity,
  add: (requirement: string, path: string, message: string) => void,
): string[] {
  const entityPath = `LoTE.TrustedEntitiesList[${entityIndex}]`;
  const information = entity.TrustedEntityInformation;
  const infoPath = `${entityPath}.TrustedEntityInformation`;
  const teNames = (information.TEName ?? []).map((name) => name.value.trim());
  if (teNames.length === 0)
    add(
      "aptitude.entity_information",
      `${infoPath}.TEName`,
      "TEName is required.",
    );
  if (!information.TETradeName || information.TETradeName.length === 0)
    add(
      "aptitude.entity_information",
      `${infoPath}.TETradeName`,
      "TETradeName is required by the pilot type table.",
    );
  else if (
    profile.requiresLegalBasisReference &&
    !information.TETradeName.some((name) => isLegalBasisReference(name.value))
  )
    add(
      "aptitude.entity_information",
      `${infoPath}.TETradeName`,
      `${profile.label} require the formatted OJ: legal-basis URI in TETradeName.`,
    );

  for (const [index, address] of (
    information.TEAddress?.TEPostalAddress ?? []
  ).entries()) {
    const error = countryCodeError("Country", address.Country);
    if (error)
      add(
        "aptitude.entity_information",
        `${infoPath}.TEAddress.TEPostalAddress[${index}].Country`,
        error,
      );
  }
  const electronic = (information.TEAddress?.TEElectronicAddress ?? []).map(
    (uri) => uri.uriValue,
  );
  for (const [scheme, test] of [
    ["mailto: e-mail address", (uri: string) => uri.startsWith("mailto:")],
    ["http(s) web site", (uri: string) => /^https?:\/\//i.test(uri)],
    ["tel: telephone number", (uri: string) => uri.startsWith("tel:")],
  ] as const)
    if (!electronic.some(test))
      add(
        "aptitude.entity_information",
        `${infoPath}.TEAddress.TEElectronicAddress`,
        `no ${scheme} is published.`,
      );

  const informationUris = (information.TEInformationURI ?? []).map(
    (uri) => uri.uriValue,
  );
  const prefix = `${profile.roleUriPrefix}/`;
  const roleUris = informationUris.filter((uri) => uri.startsWith(prefix));
  if (roleUris.length === 0)
    add(
      "aptitude.entity_information",
      `${infoPath}.TEInformationURI`,
      `no '${prefix}<CC>' role URI is published.`,
    );
  for (const uri of roleUris) {
    const code = uri.slice(prefix.length);
    if (!EU_MEMBER_STATE_CODES.includes(code))
      add(
        "aptitude.entity_information",
        `${infoPath}.TEInformationURI`,
        `role URI '${uri}' does not end in the ISO 3166-1 alpha-2 code of an EU Member State.`,
      );
  }
  if (
    !informationUris.some(
      (uri) => /^https?:\/\//i.test(uri) && !uri.startsWith(prefix),
    )
  )
    add(
      "aptitude.entity_information",
      `${infoPath}.TEInformationURI`,
      "no http(s) URL of the entity's policies and terms is published.",
    );

  if ("TEInformationExtensions" in information)
    add(
      "aptitude.entity_extensions_absent",
      `${infoPath}.TEInformationExtensions`,
      "APTITUDE does not use trusted entity information extensions.",
    );

  return teNames;
}

function currentCertificates(
  service: ServiceInformation,
  identityPath: string,
  add: (requirement: string, path: string, message: string) => void,
): X509Certificate[] {
  return (service.ServiceDigitalIdentity?.X509Certificates ?? []).flatMap(
    (value, index) => {
      const parsed = parseCertificate(value.val);
      if (!parsed) {
        add(
          "aptitude.service_certificate",
          `${identityPath}.X509Certificates[${index}]`,
          `'${value.val.slice(0, 24)}…' does not parse as an X.509 certificate.`,
        );
        return [];
      }
      return [parsed];
    },
  );
}

function checkService(
  profile: PilotProfile,
  service: TrustedEntityService,
  servicePath: string,
  listIssue: Date | null,
  add: (requirement: string, path: string, message: string) => void,
): { serviceType: string; certificates: X509Certificate[] } | null {
  const si = service.ServiceInformation;
  const siPath = `${servicePath}.ServiceInformation`;
  const serviceType = si.ServiceTypeIdentifier ?? "";
  if (!pilotAllowsServiceType(profile, serviceType))
    add(
      "aptitude.service_type",
      `${siPath}.ServiceTypeIdentifier`,
      `'${serviceType || "(missing)"}' is not allowed for ${profile.label}.`,
    );
  if (!si.ServiceName || si.ServiceName.length === 0)
    add(
      "aptitude.entity_information",
      `${siPath}.ServiceName`,
      "ServiceName is required.",
    );

  const certificates = currentCertificates(
    si,
    `${siPath}.ServiceDigitalIdentity`,
    add,
  );
  if (certificates.length === 0)
    add(
      "aptitude.service_certificate",
      `${siPath}.ServiceDigitalIdentity`,
      "a current service requires at least one X.509 trust-anchor certificate.",
    );

  const extensions = si.ServiceInformationExtensions;
  if (profile.requiresServiceUniqueIdentifier) {
    if (!extensions || extensions.length === 0)
      add(
        "aptitude.service_extensions",
        `${siPath}.ServiceInformationExtensions`,
        `${profile.label} services carry a ServiceUniqueIdentifier extension.`,
      );
    else {
      for (const [index, extension] of extensions.entries())
        if (typeof extension.Critical !== "boolean")
          add(
            "aptitude.service_extensions",
            `${siPath}.ServiceInformationExtensions[${index}].Critical`,
            "the extension does not state its criticality.",
          );
      if (
        !extensions.some(
          (extension) =>
            typeof extension["ServiceUniqueIdentifier"] === "string",
        )
      )
        add(
          "aptitude.service_extensions",
          `${siPath}.ServiceInformationExtensions`,
          "no ServiceUniqueIdentifier extension is present.",
        );
    }
  } else if (extensions !== undefined)
    add(
      "aptitude.service_extensions",
      `${siPath}.ServiceInformationExtensions`,
      `${profile.label} services do not publish ServiceInformationExtensions.`,
    );

  if (
    profile.requiresServiceSupplyPoint &&
    (si.ServiceSupplyPoints ?? []).length === 0
  )
    add(
      "aptitude.service_supply_point",
      `${siPath}.ServiceSupplyPoints`,
      `${profile.label} services require a machine-processable ServiceSupplyPoint.`,
    );

  if (profile.usesServiceStatus) {
    const statuses = Object.values(profile.serviceStatuses ?? {});
    if (!si.ServiceStatus || !statuses.includes(si.ServiceStatus))
      add(
        "aptitude.service_status",
        `${siPath}.ServiceStatus`,
        `expected one of ${statuses.join(", ")}, found '${si.ServiceStatus ?? "(missing)"}'.`,
      );
    if (si.StatusStartingTime === undefined)
      add(
        "aptitude.service_status",
        `${siPath}.StatusStartingTime`,
        `${profile.label} publish the instant the current status began.`,
      );
    else {
      const started = checkDateTime(
        si.StatusStartingTime,
        `${siPath}.StatusStartingTime`,
        add,
      );
      const history = service.ServiceHistory ?? [];
      if (started && listIssue && history.length === 0 && started < listIssue)
        add(
          "aptitude.service_status",
          `${siPath}.StatusStartingTime`,
          "a status introduced by this list cannot start before ListIssueDateTime.",
        );
    }
    checkHistory(profile, service, servicePath, si, add);
  } else {
    for (const name of ["ServiceStatus", "StatusStartingTime"] as const)
      if (si[name] !== undefined)
        add(
          "aptitude.service_status",
          `${siPath}.${name}`,
          `${profile.label} services do not publish ${name}.`,
        );
    if (service.ServiceHistory !== undefined)
      add(
        "aptitude.history_identity",
        `${servicePath}.ServiceHistory`,
        `${profile.label} services do not publish ServiceHistory.`,
      );
  }

  return { serviceType, certificates };
}

function checkHistory(
  profile: PilotProfile,
  service: TrustedEntityService,
  servicePath: string,
  current: ServiceInformation,
  add: (requirement: string, path: string, message: string) => void,
): void {
  const statuses = Object.values(profile.serviceStatuses ?? {});
  const currentStart =
    current.StatusStartingTime === undefined
      ? null
      : new Date(current.StatusStartingTime);
  let previous = currentStart;
  for (const [index, instance] of (service.ServiceHistory ?? []).entries()) {
    const path = `${servicePath}.ServiceHistory[${index}]`;
    checkHistoryInstance(instance, path, statuses, add);
    const started = new Date(instance.StatusStartingTime);
    if (previous && !Number.isNaN(started.getTime()) && started > previous)
      add(
        "aptitude.history_identity",
        `${path}.StatusStartingTime`,
        "history instances are in descending order of status change and never later than the current status.",
      );
    if (!Number.isNaN(started.getTime())) previous = started;
  }
}

function checkHistoryInstance(
  instance: ServiceHistoryInstance,
  path: string,
  statuses: readonly string[],
  add: (requirement: string, path: string, message: string) => void,
): void {
  if (!instance.ServiceName || instance.ServiceName.length === 0)
    add(
      "aptitude.history_identity",
      `${path}.ServiceName`,
      "a history instance states its ServiceName.",
    );
  const identity = instance.ServiceDigitalIdentity ?? {};
  if (
    (identity.X509SKIs ?? []).length === 0 ||
    (identity.X509Certificates ?? []).length > 0
  )
    add(
      "aptitude.history_identity",
      `${path}.ServiceDigitalIdentity`,
      "a history instance identifies the key by X509SKI only, never by the certificate.",
    );
  if (!statuses.includes(instance.ServiceStatus))
    add(
      "aptitude.service_status",
      `${path}.ServiceStatus`,
      `expected one of ${statuses.join(", ")}, found '${instance.ServiceStatus}'.`,
    );
  checkDateTime(instance.StatusStartingTime, `${path}.StatusStartingTime`, add);
  if ("ServiceTypeIdentifier" in instance)
    add(
      "aptitude.history_identity",
      `${path}.ServiceTypeIdentifier`,
      "a history instance omits the optional ServiceTypeIdentifier.",
    );
  if ("ServiceInformationExtensions" in instance)
    add(
      "aptitude.history_identity",
      `${path}.ServiceInformationExtensions`,
      "a history instance omits the optional ServiceInformationExtensions.",
    );
}

function checkEntities(
  profile: PilotProfile,
  document: LoTEDocument,
  add: (requirement: string, path: string, message: string) => void,
): void {
  const entities = document.LoTE.TrustedEntitiesList;
  if (entities === undefined) return;
  if (!Array.isArray(entities) || entities.length === 0) {
    add(
      "aptitude.entity_list_presence",
      "LoTE.TrustedEntitiesList",
      "when present, TrustedEntitiesList is a non-empty array; omit the component when no entity is listed.",
    );
    return;
  }

  const listIssue = new Date(
    document.LoTE.ListAndSchemeInformation.ListIssueDateTime,
  );
  for (const [entityIndex, entity] of entities.entries()) {
    const teNames = checkEntityInformation(profile, entityIndex, entity, add);
    const entityPath = `LoTE.TrustedEntitiesList[${entityIndex}]`;
    const services = entity.TrustedEntityServices ?? [];
    const anchorsByPair = new Map<
      string,
      { issuance?: string[]; revocation?: string[] }
    >();
    for (const [serviceIndex, service] of services.entries()) {
      const servicePath = `${entityPath}.TrustedEntityServices[${serviceIndex}]`;
      const checked = checkService(
        profile,
        service,
        servicePath,
        Number.isNaN(listIssue.getTime()) ? null : listIssue,
        add,
      );
      if (!checked || !checked.serviceType) continue;
      const serviceCertificates = checked.certificates;
      if (
        teNames.length > 0 &&
        serviceCertificates.length > 0 &&
        !serviceCertificates.some((certificate) => {
          const organisation = organisationOf(certificate);
          return organisation !== null && teNames.includes(organisation);
        })
      )
        add(
          "aptitude.sdi_matching",
          `${servicePath}.ServiceInformation.ServiceDigitalIdentity`,
          `no certificate organisationName equals one of the TEName values (${teNames.join(", ")}).`,
        );

      /*
        One issuance/revocation pair per attestation family must agree on its
        trust anchors (StatusCoherenceOnSti). The pairing key keeps separate
        EAA attestation types apart.
      */
      const pairKey = checked.serviceType.replace(
        /\/(?:Issuance|Revocation)$/,
        "",
      );
      const direction = checked.serviceType.endsWith("/Issuance")
        ? "issuance"
        : "revocation";
      const anchors = serviceCertificates
        .map((certificate) => certificate.raw.toString("base64"))
        .sort();
      const pair = anchorsByPair.get(pairKey) ?? {};
      pair[direction] = anchors;
      anchorsByPair.set(pairKey, pair);
      if (
        pair.issuance &&
        pair.revocation &&
        JSON.stringify(pair.issuance) !== JSON.stringify(pair.revocation)
      )
        add(
          "aptitude.trust_anchor_coherence",
          `${servicePath}.ServiceInformation.ServiceDigitalIdentity`,
          "the Issuance and Revocation services of one attestation type do not share the same trust anchors.",
        );
    }
  }
}

/**
 * Runs the pilot matrix. The strict ETSI findings are attached as deviations
 * for information only: a pilot-valid artifact is never reported as a strict
 * Annex pass, and a strict finding is never the reason a pilot artifact is
 * refused here.
 */
export function preflightAptitudeLote(
  document: LoTEDocument,
  options: AptitudePreflightOptions,
): AptitudePreflightResult {
  const information = document.LoTE.ListAndSchemeInformation;
  const loTEType = information.LoTEType ?? "";
  const profile = pilotProfileForLoTEType(loTEType);
  const findings: AptitudePreflightFinding[] = [];
  const add = (requirement: string, path: string, message: string): void => {
    findings.push({ requirement, path, message });
  };

  if (!profile)
    add(
      "aptitude.lote_type",
      "LoTE.ListAndSchemeInformation.LoTEType",
      `'${loTEType || "(missing)"}' is not one of the seven APTITUDE pilot LoTE types.`,
    );
  else {
    checkExplicitSchemeInformation(document, add);
    checkSchemeInformation(profile, document, options, add);
    checkEntities(profile, document, add);
  }

  const strictDeviations: string[] = [];
  if (profile === undefined) {
    strictDeviations.push(
      "strict Annex deviation: the artifact names no TS 119 602 Annex D-I profile, so there is no strict comparison.",
    );
  } else if (profile.strictFamily === null) {
    strictDeviations.push(
      `strict Annex deviation: the pilot-only LoTEType '${profile.loTEType}' has no TS 119 602 Annex D-I counterpart; no strict ETSI profile comparison applies.`,
    );
  } else {
    const strict = preflightLoteArtifact(document, {
      clock: options.clock,
      ...(options.signingCertificatePem !== undefined
        ? { signingCertificatePem: options.signingCertificatePem }
        : {}),
      ...(options.highestStoredSequence !== undefined
        ? { highestStoredSequence: options.highestStoredSequence }
        : {}),
    });
    for (const finding of strict.findings)
      strictDeviations.push(
        `strict Annex deviation: [${finding.requirement}] ${finding.path}: ${finding.message}`,
      );
  }

  const family = profile?.family ?? null;
  return {
    family,
    findings,
    strictDeviations,
    checked: APTITUDE_LOTE_REQUIREMENTS.filter(
      (requirement) => requirement.coverage === "checked",
    ).map((requirement) => requirement.id),
    notChecked: APTITUDE_LOTE_REQUIREMENTS.filter(
      (requirement) => requirement.coverage === "not_checked",
    ).map((requirement) => requirement.id),
  };
}

/** Resolves the pilot profile of a document, for callers that already parsed it. */
export function pilotFamilyOfDocument(
  document: LoTEDocument,
): PilotProfileFamily | null {
  const loTEType = document.LoTE.ListAndSchemeInformation.LoTEType ?? "";
  return pilotProfileForLoTEType(loTEType)?.family ?? null;
}

/** Re-exported so callers can list the requirements without the registry. */
export type { PilotProfile, PilotProfileFamily };
