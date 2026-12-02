/**
 * Read-only audit of country codes in a published TS 119 612 Trusted List.
 *
 * This module never writes to a store. It answers four questions about bytes it
 * is given: which list and sequence they are, whether they are an ordinary
 * publication or a deliberate fixture, which clause-5.1.5(a) field is wrong,
 * and — only when the evidence is unambiguous — what the field should be.
 *
 * A proposed replacement needs two independent facts:
 *
 *   1. the offending text resolves uniquely to one code (an explicit
 *      upper-casing of an already-two-letter code, or an English country name
 *      mapped through `Intl.DisplayNames`); and
 *   2. that code is the list's SchemeTerritory or the scheme operator's own
 *      postal-address country, so the replacement is supported by the list's
 *      own evidence rather than by a guess.
 *
 * Anything else is reported without a proposal, for a human to decide.
 */
import { createHash } from "node:crypto";
import { XmlDocument, type XmlElement } from "libxml2-wasm";
import {
  canonicalizeCountryCode,
  countryCodeError,
  isCountryCode,
  COUNTRY_CODES,
} from "../model/country-code.js";
import { toUtcDateTime } from "../model/lexical.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import { MAX_NEXT_UPDATE_MONTHS, NS_TSL } from "./constants.js";
import {
  isTslEuMemberStateCode,
  tslSchemeTerritoryProblem,
} from "./country-code.js";
import type { TrustedListInput } from "./model.js";

const NS = { tsl: NS_TSL } as const;

export type CountryAuditClassification =
  "ordinary" | "healthy-fixture" | "intentionally-broken" | "unknown";

export type CountryAuditLocation =
  | "schemeTerritory"
  | "lotlPointerTerritory"
  | "schemeOperatorAddress"
  | "tspAddress";

export interface CountryCodeProposal {
  readonly code: string;
  /** Why this code, in terms of the value and the list's own evidence. */
  readonly basis: string;
}

export interface CountryCodeFinding {
  readonly location: CountryAuditLocation;
  /** Zero-based provider index, for a `tspAddress` finding. */
  readonly providerIndex?: number;
  /** XPath-like path to the CountryName/SchemeTerritory element. */
  readonly field: string;
  readonly value: string;
  readonly problem: string;
  /** Present only when the evidence is unambiguous. */
  readonly proposedReplacement: CountryCodeProposal | null;
}

export interface SuccessorReplacement {
  readonly field: string;
  readonly from: string;
  readonly to: string;
  readonly basis: string;
}

export interface SuccessorPlan {
  readonly required: boolean;
  readonly repairable: boolean;
  readonly currentSequence: number | null;
  readonly proposedSequence: number | null;
  readonly replacements: readonly SuccessorReplacement[];
  readonly steps: readonly string[];
}

export interface CountryCodeAuditReport {
  readonly source: string;
  readonly sha256: string;
  readonly listKey: string | null;
  readonly sequenceNumber: number | null;
  readonly classification: CountryAuditClassification;
  readonly classificationBasis: string;
  readonly schemeTerritory: string | null;
  readonly schemeOperatorCountry: string | null;
  readonly findings: readonly CountryCodeFinding[];
  readonly successor: SuccessorPlan | null;
  /** Set when the bytes could not be read; findings are then empty. */
  readonly error?: string;
}

export interface AuditTrustedListOptions {
  readonly source: string;
  readonly xml: string;
  readonly sha256?: string;
  readonly listKey?: string | null;
  readonly sequenceNumber?: number | null;
  readonly classification?: CountryAuditClassification;
  readonly classificationBasis?: string;
}

function element(node: unknown): XmlElement | null {
  return typeof node === "object" && node !== null && "attrs" in node
    ? (node as XmlElement)
    : null;
}

function textOf(scope: XmlElement, xpath: string): string | null {
  const node = scope.get(xpath, NS);
  return node ? node.content.trim() : null;
}

/**
 * EL and UK are not ISO codes, so `Intl.DisplayNames` has nothing for them;
 * their ISO identities are GR and GB.
 */
function displayCode(code: string): string {
  if (code === "EL") return "GR";
  if (code === "UK") return "GB";
  return code;
}

/** Every TS 119 612 code whose English display name is exactly `name`. */
function codesForEnglishName(name: string): string[] {
  const target = name.trim().toLowerCase();
  if (target === "") return [];
  const display = new Intl.DisplayNames(["en"], { type: "region" });
  const matches = new Set<string>();
  for (const code of COUNTRY_CODES) {
    let label: string | undefined;
    try {
      label = display.of(displayCode(code));
    } catch {
      continue;
    }
    if (typeof label === "string" && label.toLowerCase() === target)
      matches.add(code);
  }
  return [...matches];
}

function proposalFor(
  value: string,
  evidence: ReadonlyMap<string, string>,
  euMemberTerritory: boolean,
): CountryCodeProposal | null {
  const canonical = canonicalizeCountryCode(value);
  if (
    canonical !== value &&
    isCountryCode(canonical) &&
    (!euMemberTerritory || isTslEuMemberStateCode(canonical))
  ) {
    const basis = `'${value}' is the code '${canonical}' with different case or surrounding whitespace; the explicit input canonicalisation is trim + upper-case.`;
    if (evidence.size === 0 || evidence.has(canonical))
      return { code: canonical, basis };
    return null;
  }
  const codes = codesForEnglishName(value);
  if (codes.length !== 1) return null;
  const code = codes[0]!;
  if (euMemberTerritory && !isTslEuMemberStateCode(code)) return null;
  const supporting = [...evidence.entries()].filter(
    ([known]) => known === code,
  );
  if (supporting.length === 0) return null;
  const basis = `'${value}' is the English country name for ${code} (Intl.DisplayNames), and the same code is the list's ${supporting
    .map(([, label]) => label)
    .join(" and ")}.`;
  return { code, basis };
}

interface InspectionContext {
  readonly evidence: ReadonlyMap<string, string>;
}

function inspectValue(
  context: InspectionContext,
  location: CountryAuditLocation,
  field: string,
  value: string | null,
  options: { providerIndex?: number; euMemberTerritory?: boolean } = {},
): CountryCodeFinding | null {
  const actual = value ?? "";
  const problem =
    options.euMemberTerritory === true
      ? tslSchemeTerritoryProblem(actual, field)
      : countryCodeError(field, actual);
  if (problem === null) return null;
  const proposal = proposalFor(
    actual,
    context.evidence,
    options.euMemberTerritory === true,
  );
  return {
    location,
    ...(options.providerIndex === undefined
      ? {}
      : { providerIndex: options.providerIndex }),
    field,
    value: actual,
    problem,
    proposedReplacement: proposal,
  };
}

function successorPlan(
  sequenceNumber: number | null,
  findings: readonly CountryCodeFinding[],
): SuccessorPlan | null {
  if (findings.length === 0) return null;
  const replacements = findings
    .filter((finding) => finding.proposedReplacement !== null)
    .map((finding) => ({
      field: finding.field,
      from: finding.value,
      to: finding.proposedReplacement!.code,
      basis: finding.proposedReplacement!.basis,
    }));
  const repairable = findings.every(
    (finding) => finding.proposedReplacement !== null,
  );
  const proposedSequence = sequenceNumber === null ? null : sequenceNumber + 1;
  const steps = [
    "Correct the listed field(s) in the successor's authoring input; never edit or re-sign the published sequence.",
    `Publish a new immutable sequence${
      proposedSequence === null ? "" : ` ${proposedSequence}`
    } through the normal authorized publication workflow.`,
    "Keep the list key, the application identity and every StatusStartingTime unchanged.",
    "Sign with valid scheme-operator production credentials; the audit candidate uses disposable test material only.",
  ];
  if (!repairable)
    steps.unshift(
      "At least one finding has no unambiguous replacement; a human must decide that value before any successor is built.",
    );
  return {
    required: true,
    repairable,
    currentSequence: sequenceNumber,
    proposedSequence,
    replacements,
    steps,
  };
}

/** Reads country-code fields and reports them without touching any store. */
export function auditTrustedListCountryCodes(
  options: AuditTrustedListOptions,
): CountryCodeAuditReport {
  const base = {
    source: options.source,
    sha256:
      options.sha256 ??
      createHash("sha256")
        .update(Buffer.from(options.xml, "utf-8"))
        .digest("hex"),
    listKey: options.listKey ?? null,
    sequenceNumber: options.sequenceNumber ?? null,
    classification: options.classification ?? ("ordinary" as const),
    classificationBasis:
      options.classificationBasis ??
      "No fixture metadata was supplied; these bytes are audited as an ordinary publication.",
  };
  let document: XmlDocument;
  try {
    document = XmlDocument.fromString(options.xml);
  } catch (error) {
    return {
      ...base,
      schemeTerritory: null,
      schemeOperatorCountry: null,
      findings: [],
      successor: null,
      error: `The Trusted List is not well-formed XML: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  using parsed = document;
  const root = parsed.root;
  const scheme = element(root.get("tsl:SchemeInformation", NS));
  if (!scheme) {
    return {
      ...base,
      schemeTerritory: null,
      schemeOperatorCountry: null,
      findings: [],
      successor: null,
      error: "The Trusted List has no SchemeInformation.",
    };
  }

  const schemeTerritory = textOf(scheme, "tsl:SchemeTerritory");
  const schemeOperatorCountry = textOf(
    scheme,
    "tsl:SchemeOperatorAddress/tsl:PostalAddresses/tsl:PostalAddress/tsl:CountryName",
  );
  const sequenceText = textOf(scheme, "tsl:TSLSequenceNumber");
  const sequenceNumber = sequenceText === null ? null : Number(sequenceText);
  const distributionPoint = textOf(scheme, "tsl:DistributionPoints/tsl:URI");
  const listKey =
    options.listKey ??
    /\/lists\/([^/]+)\//.exec(distributionPoint ?? "")?.[1] ??
    null;

  const evidence = new Map<string, string>();
  if (schemeTerritory !== null && isCountryCode(schemeTerritory))
    evidence.set(schemeTerritory, "SchemeTerritory");
  if (schemeOperatorCountry !== null && isCountryCode(schemeOperatorCountry)) {
    const previous = evidence.get(schemeOperatorCountry);
    evidence.set(
      schemeOperatorCountry,
      previous === undefined
        ? "scheme operator country"
        : `${previous} and scheme operator country`,
    );
  }
  const context: InspectionContext = { evidence };

  const findings: CountryCodeFinding[] = [];
  const territory = inspectValue(
    context,
    "schemeTerritory",
    "/TrustServiceStatusList/SchemeInformation/SchemeTerritory",
    schemeTerritory,
    { euMemberTerritory: true },
  );
  if (territory) findings.push(territory);

  const pointerTerritory = inspectValue(
    context,
    "lotlPointerTerritory",
    "/TrustServiceStatusList/SchemeInformation/PointersToOtherTSL/OtherTSLPointer/AdditionalInformation/OtherInformation/SchemeTerritory",
    textOf(
      scheme,
      "tsl:PointersToOtherTSL/tsl:OtherTSLPointer/tsl:AdditionalInformation/tsl:OtherInformation/tsl:SchemeTerritory",
    ),
  );
  if (pointerTerritory) findings.push(pointerTerritory);

  const operator = inspectValue(
    context,
    "schemeOperatorAddress",
    "/TrustServiceStatusList/SchemeInformation/SchemeOperatorAddress/PostalAddresses/PostalAddress/CountryName",
    schemeOperatorCountry,
  );
  if (operator) findings.push(operator);

  root
    .find("tsl:TrustServiceProviderList/tsl:TrustServiceProvider", NS)
    .forEach((node, index) => {
      const provider = element(node);
      if (!provider) return;
      const value = textOf(
        provider,
        "tsl:TSPInformation/tsl:TSPAddress/tsl:PostalAddresses/tsl:PostalAddress/tsl:CountryName",
      );
      const finding = inspectValue(
        context,
        "tspAddress",
        `/TrustServiceStatusList/TrustServiceProviderList/TrustServiceProvider[${
          index + 1
        }]/TSPInformation/TSPAddress/PostalAddresses/PostalAddress/CountryName`,
        value,
        { providerIndex: index },
      );
      if (finding) findings.push(finding);
    });

  return {
    ...base,
    listKey,
    sequenceNumber: Number.isFinite(sequenceNumber) ? sequenceNumber : null,
    schemeTerritory,
    schemeOperatorCountry,
    findings,
    successor: successorPlan(
      Number.isFinite(sequenceNumber) ? sequenceNumber : null,
      findings,
    ),
  };
}

export interface RepairResult {
  readonly input: TrustedListInput;
  readonly replacements: readonly SuccessorReplacement[];
}

/**
 * Applies every proposed replacement to an authoring model. Returns null when
 * any finding has no unambiguous proposal: a successor is never built by
 * guessing. StatusStartingTime values, provider identity and service history
 * are left exactly as they were.
 */
export function repairTrustedListCountryCodes(
  input: TrustedListInput,
  findings: readonly CountryCodeFinding[],
): RepairResult | null {
  if (
    findings.length === 0 ||
    findings.some((finding) => finding.proposedReplacement === null)
  )
    return null;
  const replacements: SuccessorReplacement[] = [];
  let schemeInformation = { ...input.schemeInformation };
  let providers = input.providers ? [...input.providers] : undefined;

  for (const finding of findings) {
    const code = finding.proposedReplacement!.code;
    if (finding.location === "schemeTerritory") {
      schemeInformation = { ...schemeInformation, schemeTerritory: code };
    } else if (finding.location === "lotlPointerTerritory") {
      schemeInformation = {
        ...schemeInformation,
        lotlPointer: {
          ...schemeInformation.lotlPointer,
          schemeTerritory: code,
        },
      };
    } else if (finding.location === "schemeOperatorAddress") {
      schemeInformation = {
        ...schemeInformation,
        schemeOperatorAddress: {
          ...schemeInformation.schemeOperatorAddress,
          countryName: code,
        },
      };
    } else {
      const index = finding.providerIndex;
      if (index === undefined || providers === undefined || !providers[index])
        return null;
      const provider = providers[index]!;
      providers = [...providers];
      providers[index] = {
        ...provider,
        tspAddress: { ...provider.tspAddress, countryName: code },
      };
    }
    replacements.push({
      field: finding.field,
      from: finding.value,
      to: code,
      basis: finding.proposedReplacement!.basis,
    });
  }

  return {
    input: {
      ...input,
      schemeInformation,
      ...(providers === undefined ? {} : { providers }),
    },
    replacements,
  };
}

export interface SuccessorInputResult extends RepairResult {
  readonly sequenceNumber: number;
  readonly listIssueDateTime: string;
  readonly nextUpdate: string;
}

/**
 * Builds the successor's authoring input: repairs the country codes, moves to
 * the next immutable sequence, and gives the new version a fresh issue time.
 * Status effective times are not touched.
 */
export function buildSuccessorInput(
  input: TrustedListInput,
  findings: readonly CountryCodeFinding[],
  options: { readonly now?: Date } = {},
): SuccessorInputResult | null {
  const repaired = repairTrustedListCountryCodes(input, findings);
  if (repaired === null) return null;
  const now = options.now ?? new Date();
  const nextUpdate = addUtcCalendarMonths(now, MAX_NEXT_UPDATE_MONTHS);
  const sequenceNumber = input.schemeInformation.sequenceNumber + 1;
  const listIssueDateTime = toUtcDateTime(now);
  const nextUpdateInstant = toUtcDateTime(nextUpdate);
  return {
    ...repaired,
    sequenceNumber,
    listIssueDateTime,
    nextUpdate: nextUpdateInstant,
    input: {
      ...repaired.input,
      schemeInformation: {
        ...repaired.input.schemeInformation,
        sequenceNumber,
        listIssueDateTime,
        nextUpdate: nextUpdateInstant,
      },
    },
  };
}
