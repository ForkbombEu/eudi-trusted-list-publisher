/**
 * Trust Inspector client.
 *
 * The Inspector (WE BUILD Trusted List Audit API) assesses a Trusted List
 * artifact and reports which requirements it satisfies.
 *
 * What gets submitted is always the *signed* artifact, never a decoded one:
 * half the requirements are signature requirements, and a decoded document
 * carries no signature evidence at all. For TS 119 602 that is the Compact
 * JAdES serialization; for TS 119 612 it is the signed XML Trusted List, whose
 * XAdES signature is inside the file.
 *
 * The Inspector answers under `ts119602` or `ts119612` depending on which
 * standard it decided applies, so the summary records which section it read.
 */

export const DEFAULT_INSPECTOR_BASE_URL = "https://trust-inspector.credimi.io";
const ARTIFACT_PATH = "/api/audit/artifact";
/** The media type a TS 119 612 Trusted List is submitted and served under. */
const TSL_XML_CONTENT_TYPE = "application/vnd.etsi.tsl+xml";
export const INSPECTOR_EVALUATION_SCHEMA_VERSION = 1;

/**
 * Statuses a single Inspector check can carry. `unavailable` is included
 * because the Inspector reports checks it could not perform with that status;
 * a status this union does not name is still counted, in `unknown`, rather than
 * dropped.
 */
export type InspectorCheckStatus =
  | "pass"
  | "fail"
  | "warn"
  | "not_applicable"
  | "not_checked"
  | "unsupported"
  | "inconclusive"
  | "unavailable";

/** One bucket per check status, plus the checks whose status is unrecognised. */
export interface InspectorCheckCounts {
  pass: number;
  fail: number;
  warn: number;
  notApplicable: number;
  notChecked: number;
  unsupported: number;
  inconclusive: number;
  unavailable: number;
  /** Checks whose status this publisher does not recognise, kept visible. */
  unknown: number;
  /**
   * The legacy remainder, retained so existing clients that sum the pre-split
   * buckets keep accounting for every check. It equals `unsupported` +
   * `inconclusive` + `unavailable` + `unknown` and is never added to `total`
   * separately. Deprecated: read the explicit buckets instead.
   */
  other: number;
  /** Every check represented by the explicit buckets above. */
  total: number;
}

/** The local-check outcome alone. This is what the legacy `status` records. */
export type InspectorLocalOutcome = "fail" | "no_failures" | "unavailable";

/**
 * How complete the Inspector's own assessment is. It is never derived from the
 * number of passes or from the score: `conformant` requires the Inspector's
 * conformance level to be final and every check to be final too.
 */
export type InspectorOverallAssessment =
  "conformant" | "incomplete" | "failed" | "unavailable";

export interface InspectorAssessment {
  /** Whether any locally decidable check failed. */
  local: InspectorLocalOutcome;
  /**
   * Whether the Inspector reached a final verdict. `incomplete` means no local
   * failure was found, but evidence remains unresolved: the conformance level
   * is not `conformant`, or checks are `not_checked`, `inconclusive`,
   * `unsupported`, `unavailable` or unrecognised.
   */
  overall: InspectorOverallAssessment;
  /** The Inspector evidence that keeps the assessment from being final. */
  incompleteReasons: string[];
}

export type InspectorConformanceLevel =
  | "conformant"
  | "partially_conformant"
  | "non_conformant"
  | "not_applicable"
  | "not_checked"
  | "unsupported"
  | "inconclusive"
  | "fetch_failed"
  | "parse_failed";

export interface InspectorCheck {
  id: string;
  category: string;
  status: InspectorCheckStatus;
  severity: string;
  message: string;
  evidence?: unknown;
}

/**
 * What the version page shows. It is derived once, when the evaluation is
 * stored, so the page never has to re-interpret the raw report.
 */
export type InspectorStandard = "TS 119 602" | "TS 119 612";

export interface InspectorSummary {
  /**
   * The local-check outcome only, retained for API compatibility. `pass` means
   * no locally decidable check failed; it is not a claim that the artifact
   * conforms. Read `assessment.overall` for the completeness of the Inspector's
   * assessment.
   *
   * `pass` and `fail` are Inspector verdicts. `unavailable` means no verdict
   * was obtained — the Inspector could not be reached, or it answered without
   * assessing the artifact against the standard that was submitted.
   *
   * There is deliberately no fourth value. A `not_applicable` standard, an
   * unclassified artifact and a section with no checks in it are all "no
   * verdict", and reporting any of them as `pass` would let a fixture that the
   * Inspector never looked at be presented as conformant.
   */
  status: "pass" | "fail" | "unavailable";
  /** Reason the assessment is unavailable. */
  error?: string;
  /**
   * The Inspector's `standardApplicability` block, recorded verbatim. It is
   * what says whether the artifact was assessed against TS 119 612 at all.
   */
  standardApplicability?: Record<string, string>;
  /** How the Inspector classified the artifact, e.g. `ts119612_xml_tsl`. */
  artifactKind?: string;
  evaluatedAt: string;
  inspectorBaseUrl: string;
  /** Which standard's check section the verdict was read from. */
  standard?: InspectorStandard;
  /**
   * The service type identifiers the submitted artifact publishes.
   *
   * The Inspector's `extracted` block does not return them, so they are read
   * from the artifact by this publisher and recorded here. They are stated as
   * what was submitted, not as something the Inspector detected on its own.
   */
  serviceTypes?: string[];
  /** Detected family/profile, e.g. `wallet_providers`. */
  profile?: string;
  profileStatus?: string;
  detectedFormat?: string;
  detectedArtifactKind?: string;
  conformanceLevel?: InspectorConformanceLevel;
  score?: number | null;
  /** Every check the Inspector reported, by status. */
  counts?: InspectorCheckCounts;
  /**
   * Derived at write time so an API reader does not have to re-interpret the
   * raw report. Historical evaluations lack it; `deriveInspectorAssessment()`
   * recomputes it from the stored evidence, and views render that derivation
   * rather than this frozen copy.
   */
  assessment?: InspectorAssessment;
  /**
   * Failures the Inspector could decide from the artifact alone. External trust
   * decisions stay out of this list, so a clean list can be recognised without
   * a network trust evaluation.
   */
  locallyDecidableFailures?: string[];
  mandatoryFailures?: string[];
}

/** The stored artifact: the complete Inspector response plus the summary. */
export interface InspectorEvaluation {
  schemaVersion: typeof INSPECTOR_EVALUATION_SCHEMA_VERSION;
  summary: InspectorSummary;
  /** Complete, unmodified Inspector response body. Absent when unavailable. */
  report?: unknown;
}

export interface InspectorRequest {
  /** Compact JAdES serialization — the TS 119 602 artifact. */
  compactJades?: string;
  /** Signed XML Trusted List — the TS 119 612 artifact. */
  trustedListXml?: string;
  /** Free-text origin recorded in the report, e.g. the version URL. */
  source: string;
  /** Declared metadata that helps the Inspector classify the artifact. */
  declared?: {
    mimeType?: string;
    loteType?: string;
    schemeOperatorName?: string;
    schemeTerritory?: string;
  };
  /** Service types read from the artifact, recorded in the summary. */
  serviceTypes?: readonly string[];
}

export interface InspectorClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

interface RawSection {
  applicable?: boolean;
  conformanceLevel?: InspectorConformanceLevel;
  score?: number | null;
  checks?: InspectorCheck[];
  mandatoryFailures?: string[];
}

interface RawResult {
  detected?: { format?: string; artifactKind?: string };
  ts119602Classification?: { profile?: string; profileStatus?: string };
  ts119602?: RawSection;
  ts119612?: RawSection;
  standardApplicability?: Record<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A check the Inspector decided from the artifact itself. Everything the
 * Inspector could only decide by dereferencing or by evaluating external trust
 * reports a non-`fail` status, so a `fail` here is always locally decidable —
 * but the category is recorded so the distinction stays visible.
 */
function locallyDecidable(check: InspectorCheck): boolean {
  return check.status === "fail" && check.category !== "fetch";
}

/**
 * Counts every check explicitly. A status this publisher does not recognise is
 * counted in `unknown` instead of disappearing into an `other` total, so a
 * reader can tell that evidence exists which the UI does not know how to name.
 */
export function countInspectorChecks(
  checks: readonly InspectorCheck[],
): InspectorCheckCounts {
  const counts: InspectorCheckCounts = {
    pass: 0,
    fail: 0,
    warn: 0,
    notApplicable: 0,
    notChecked: 0,
    unsupported: 0,
    inconclusive: 0,
    unavailable: 0,
    unknown: 0,
    other: 0,
    total: 0,
  };
  for (const check of checks) {
    counts.total += 1;
    switch (String(check?.status ?? "")) {
      case "pass":
        counts.pass += 1;
        break;
      case "fail":
        counts.fail += 1;
        break;
      case "warn":
        counts.warn += 1;
        break;
      case "not_applicable":
        counts.notApplicable += 1;
        break;
      case "not_checked":
        counts.notChecked += 1;
        break;
      case "unsupported":
        counts.unsupported += 1;
        break;
      case "inconclusive":
        counts.inconclusive += 1;
        break;
      case "unavailable":
        counts.unavailable += 1;
        break;
      default:
        counts.unknown += 1;
        break;
    }
  }
  /*
    Keep the pre-split remainder populated for clients that still sum it. It is
    the same evidence, named twice; `total` never counts it again.
  */
  counts.other =
    counts.unsupported +
    counts.inconclusive +
    counts.unavailable +
    counts.unknown;
  return counts;
}

/**
 * The checks of the section the evaluation was read from.
 *
 * A historical report is the evidence of record and is never rewritten, so the
 * counts are taken from it at read time. A legacy summary that grouped statuses
 * into `other` cannot be re-split without the report, and that is exactly why
 * `other` is preserved as `unknown` rather than silently discarded.
 */
function reportChecks(
  report: unknown,
  standard: InspectorStandard | undefined,
): InspectorCheck[] | null {
  if (!isRecord(report) || !isRecord(report.result)) return null;
  const result = report.result;
  const sections: readonly string[] =
    standard === "TS 119 612"
      ? ["ts119612"]
      : standard === "TS 119 602"
        ? ["ts119602"]
        : ["ts119602", "ts119612"];
  let empty: InspectorCheck[] | null = null;
  for (const sectionName of sections) {
    const section = result[sectionName];
    if (!isRecord(section) || !Array.isArray(section.checks)) continue;
    const checks = section.checks as InspectorCheck[];
    /* Without a stored standard, prefer the section that actually assessed. */
    if (checks.length > 0) return checks;
    empty ??= checks;
  }
  return empty;
}

function nonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

const NONFINAL_COUNT_KEYS = [
  "unsupported",
  "inconclusive",
  "unavailable",
  "unknown",
] as const;

/**
 * Reads the counts of a stored summary. Evaluations written before the explicit
 * buckets existed carry only `other`; it becomes the `unknown` bucket, because
 * the evidence to split it is not in the summary itself. New summaries carry
 * both, and then the explicit buckets win so the same checks are not counted
 * twice.
 */
function storedCounts(
  raw: InspectorSummary["counts"] | undefined,
): InspectorCheckCounts | null {
  if (!isRecord(raw)) return null;
  const legacyOther = nonNegativeInteger(raw["other"]);
  const hasExplicitBuckets = NONFINAL_COUNT_KEYS.some((key) => key in raw);
  const unsupported = nonNegativeInteger(raw["unsupported"]);
  const inconclusive = nonNegativeInteger(raw["inconclusive"]);
  const unavailable = nonNegativeInteger(raw["unavailable"]);
  const explicitUnknown = nonNegativeInteger(raw["unknown"]);
  const counts: InspectorCheckCounts = {
    pass: nonNegativeInteger(raw["pass"]),
    fail: nonNegativeInteger(raw["fail"]),
    warn: nonNegativeInteger(raw["warn"]),
    notApplicable: nonNegativeInteger(raw["notApplicable"]),
    notChecked: nonNegativeInteger(raw["notChecked"]),
    unsupported,
    inconclusive,
    unavailable,
    unknown: hasExplicitBuckets ? explicitUnknown : legacyOther,
    other: hasExplicitBuckets
      ? unsupported + inconclusive + unavailable + explicitUnknown
      : legacyOther,
    total: 0,
  };
  counts.total =
    counts.pass +
    counts.fail +
    counts.warn +
    counts.notApplicable +
    counts.notChecked +
    counts.unsupported +
    counts.inconclusive +
    counts.unavailable +
    counts.unknown;
  return counts;
}

export interface DerivedInspectorAssessment {
  assessment: InspectorAssessment;
  /** Counts from the stored report when there is one, else from the summary. */
  counts: InspectorCheckCounts | null;
}

const NONFINAL_CHECK_LABELS: ReadonlyArray<{
  key: keyof Pick<
    InspectorCheckCounts,
    "notChecked" | "inconclusive" | "unsupported" | "unavailable" | "unknown"
  >;
  label: string;
}> = [
  { key: "notChecked", label: "not checked" },
  { key: "inconclusive", label: "inconclusive" },
  { key: "unsupported", label: "unsupported" },
  { key: "unavailable", label: "unavailable" },
  { key: "unknown", label: "with an unrecognised status" },
];

/**
 * Separates the local-check outcome from the completeness of the Inspector's
 * assessment, from the stored evidence alone.
 *
 * The overall state is deliberately not derived from the score or from the
 * number of passes. A final positive result requires the Inspector's own
 * conformance level to be `conformant` *and* every check to be final: a
 * `not_checked` trust item is not a certificate-authority approval, and an
 * empty list with unresolved approval history is not a completed assessment.
 *
 * Callers pass the stored `report` when they have it. That is how a historical
 * evaluation without `assessment`, and a TS 119 612 evaluation written before
 * this split existed, are read accurately without modifying the stored bytes.
 */
export function deriveInspectorAssessment(
  summary: InspectorSummary,
  report?: unknown,
): DerivedInspectorAssessment {
  const checks = reportChecks(report, summary.standard);
  const counts = checks
    ? countInspectorChecks(checks)
    : storedCounts(summary.counts);

  if (summary.status === "unavailable")
    return {
      assessment: {
        local: "unavailable",
        overall: "unavailable",
        incompleteReasons: summary.error ? [summary.error] : [],
      },
      counts,
    };

  const localFailures =
    summary.status === "fail" ||
    (summary.locallyDecidableFailures?.length ?? 0) > 0 ||
    (counts?.fail ?? 0) > 0;
  const local: InspectorLocalOutcome = localFailures ? "fail" : "no_failures";

  if (localFailures || summary.conformanceLevel === "non_conformant")
    return {
      assessment: { local, overall: "failed", incompleteReasons: [] },
      counts,
    };

  /*
    The zero-checks protection, restated at read time. A summary that claims a
    local pass but carries no check at all did not assess anything, so it cannot
    even be "incomplete about an assessment": there was none.
  */
  if (counts !== null && counts.total === 0)
    return {
      assessment: {
        local,
        overall: "unavailable",
        incompleteReasons: [
          "The Inspector recorded no checks, so no assessment was made.",
        ],
      },
      counts,
    };

  const reasons: string[] = [];
  const level = summary.conformanceLevel;
  if (level === undefined)
    reasons.push("The Inspector did not record a conformance level.");
  else if (level !== "conformant")
    reasons.push(`The Inspector's conformance level is '${level}'.`);

  if (counts === null)
    reasons.push(
      "No Inspector checks are stored, so the assessment cannot be confirmed.",
    );
  const unresolved = NONFINAL_CHECK_LABELS.filter(
    ({ key }) => counts !== null && counts[key] > 0,
  );
  if (unresolved.length > 0)
    reasons.push(
      `Not final: ${unresolved
        .map(({ key, label }) => `${counts![key]} ${label}`)
        .join(", ")}.`,
    );

  if (reasons.length > 0)
    return {
      assessment: {
        local,
        overall: "incomplete",
        incompleteReasons: reasons,
      },
      counts,
    };

  return {
    assessment: { local, overall: "conformant", incompleteReasons: [] },
    counts,
  };
}

/**
 * An evaluation that records the absence of a verdict.
 *
 * Used when no Inspector client exists at all and when a client cannot be
 * reached. In both cases the result is `unavailable`, never a pass: a
 * publication assessment has to distinguish "nobody looked" from "nothing was
 * wrong".
 */
export function unavailableInspectorEvaluation(
  error: string,
  inspectorBaseUrl: string,
  evaluatedAt: string = new Date().toISOString(),
): InspectorEvaluation {
  return {
    schemaVersion: INSPECTOR_EVALUATION_SCHEMA_VERSION,
    summary: {
      status: "unavailable",
      error,
      evaluatedAt,
      inspectorBaseUrl,
      assessment: {
        local: "unavailable",
        overall: "unavailable",
        incompleteReasons: [error],
      },
    },
  };
}

export class InspectorClient {
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(options: InspectorClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_INSPECTOR_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Submits the artifact and returns the evaluation. It never throws: an
   * Inspector that cannot be reached is a fact about the evaluation, not a
   * reason to fail a publication that is otherwise complete.
   */
  async assess(request: InspectorRequest): Promise<InspectorEvaluation> {
    const evaluatedAt = this.now().toISOString();
    const unavailable = (error: string): InspectorEvaluation =>
      unavailableInspectorEvaluation(error, this.baseUrl, evaluatedAt);

    const isXml = typeof request.trustedListXml === "string";
    const content = isXml ? request.trustedListXml! : request.compactJades;
    if (typeof content !== "string" || content === "")
      return unavailable(
        "No artifact was supplied to assess: pass either compactJades or trustedListXml.",
      );
    if (isXml && typeof request.compactJades === "string")
      return unavailable(
        "Both a Compact JAdES and an XML Trusted List were supplied; exactly one artifact is assessed at a time.",
      );
    const contentType = isXml ? TSL_XML_CONTENT_TYPE : "application/jose";

    let body: unknown;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const response = await this.fetchImpl(
          `${this.baseUrl}${ARTIFACT_PATH}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              content,
              source: request.source,
              contentType,
              ...(request.declared
                ? {
                    declared: {
                      ...request.declared,
                      pointerCertificateFingerprintsSha256: [],
                    },
                  }
                : {}),
              options: { timeoutMs: this.timeoutMs },
            }),
            signal: controller.signal,
          },
        );
        if (!response.ok)
          return unavailable(
            `Trust Inspector returned HTTP ${response.status} ${response.statusText}.`,
          );
        body = (await response.json()) as unknown;
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      return unavailable(
        `Trust Inspector could not be reached: ${
          error instanceof Error ? error.message : "unknown error"
        }.`,
      );
    }

    if (!isRecord(body) || !isRecord(body.result))
      return unavailable("Trust Inspector response contained no result.");

    const result = body.result as RawResult;
    /*
      The verdict comes from the section for the standard that was submitted.
      Reading the TS 119 602 section for an XML Trusted List would report zero
      checks and call that a pass.
    */
    const section: RawSection | undefined = isXml
      ? result.ts119612
      : result.ts119602;
    const checks = Array.isArray(section?.checks) ? section.checks : [];
    const failures = checks.filter(locallyDecidable);
    const applicabilityKey = isXml ? "ts119612" : "ts119602";
    const applicability = result.standardApplicability?.[applicabilityKey];

    /*
      Everything that means "the Inspector produced no verdict about this
      artifact". Each of these would otherwise reach the zero-failures branch
      below and be reported as a pass, which is the one thing an assessment of
      an unassessed artifact must never say.
    */
    const noVerdict =
      section === undefined
        ? `Trust Inspector returned no ${applicabilityKey} section, so the artifact was not assessed against the standard it was submitted under.`
        : section.applicable === false || applicability === "not_applicable"
          ? `Trust Inspector reported ${applicabilityKey} as not applicable to this artifact${
              result.detected?.artifactKind
                ? `, which it classified as '${result.detected.artifactKind}'`
                : ""
            }. A standard that was not applied cannot have been passed.`
          : applicability === "unknown"
            ? `Trust Inspector could not decide whether ${applicabilityKey} applies to this artifact.`
            : checks.length === 0
              ? `Trust Inspector ran no ${applicabilityKey} check against this artifact.`
              : null;

    if (noVerdict) {
      const summary: InspectorSummary = {
        status: "unavailable",
        error: noVerdict,
        evaluatedAt,
        inspectorBaseUrl: this.baseUrl,
        standard: isXml ? "TS 119 612" : "TS 119 602",
        ...(request.serviceTypes
          ? { serviceTypes: [...request.serviceTypes] }
          : {}),
        ...(result.standardApplicability
          ? { standardApplicability: result.standardApplicability }
          : {}),
        ...(result.detected?.artifactKind
          ? { artifactKind: result.detected.artifactKind }
          : {}),
        detectedFormat: result.detected?.format,
        detectedArtifactKind: result.detected?.artifactKind,
        conformanceLevel: section?.conformanceLevel,
        counts: countInspectorChecks(checks),
        locallyDecidableFailures: failures.map(
          (check) => `${check.id}: ${check.message}`,
        ),
      };
      summary.assessment = deriveInspectorAssessment(summary, body).assessment;
      return {
        schemaVersion: INSPECTOR_EVALUATION_SCHEMA_VERSION,
        summary,
        report: body,
      };
    }

    const summary: InspectorSummary = {
      status: failures.length === 0 ? "pass" : "fail",
      evaluatedAt,
      inspectorBaseUrl: this.baseUrl,
      standard: isXml ? "TS 119 612" : "TS 119 602",
      ...(result.standardApplicability
        ? { standardApplicability: result.standardApplicability }
        : {}),
      ...(result.detected?.artifactKind
        ? { artifactKind: result.detected.artifactKind }
        : {}),
      ...(request.serviceTypes
        ? { serviceTypes: [...request.serviceTypes] }
        : {}),
      profile: result.ts119602Classification?.profile,
      profileStatus: result.ts119602Classification?.profileStatus,
      detectedFormat: result.detected?.format,
      detectedArtifactKind: result.detected?.artifactKind,
      conformanceLevel: section?.conformanceLevel,
      score: section?.score ?? null,
      counts: countInspectorChecks(checks),
      locallyDecidableFailures: failures.map(
        (check) => `${check.id}: ${check.message}`,
      ),
      mandatoryFailures: section?.mandatoryFailures ?? [],
    };
    summary.assessment = deriveInspectorAssessment(summary, body).assessment;
    return {
      schemaVersion: INSPECTOR_EVALUATION_SCHEMA_VERSION,
      summary,
      report: body,
    };
  }
}

/** The headline label for an assessment, used by the page and metric cards. */
export function inspectorAssessmentLabel(
  assessment: InspectorAssessment,
): string {
  switch (assessment.overall) {
    case "conformant":
      return "Pass";
    case "failed":
      return "Fail";
    case "incomplete":
      return "No local failures";
    case "unavailable":
      return "Unavailable";
  }
}

/**
 * Human-readable label for the version page. When the report is supplied the
 * assessment is re-derived from it, so a historical evaluation written before
 * `assessment` existed is labelled by its evidence rather than by `status`.
 */
export function inspectorStatusLabel(
  summary: InspectorSummary,
  report?: unknown,
): string {
  return inspectorAssessmentLabel(
    deriveInspectorAssessment(summary, report).assessment,
  );
}
