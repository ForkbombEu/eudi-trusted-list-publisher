/**
 * Optional Trust Inspector gate in front of an ordinary publication.
 *
 * The Inspector is evidence by default: a version is committed, then assessed,
 * and an unavailable assessment is recorded as such. An operator who wants a
 * failed external assessment to stop the commit can opt in explicitly with
 * `block-on-fail`, and state separately what an unavailable or incomplete
 * assessment means. `incomplete` is never treated as conformance, and
 * `unavailable` is never recorded as a pass — the policies only choose whether
 * they block.
 *
 * The gate is deliberately not applied to intentionally broken fixtures: their
 * purpose is to publish a known defect, so a gate would refuse every one.
 */
import {
  deriveInspectorAssessment,
  type InspectorAssessment,
  type InspectorEvaluation,
} from "./inspector.js";

/** What an assessment outcome means for a publication that opted in. */
export type InspectorGateMode = "off" | "block-on-fail";

/** Whether an assessment that produced no final verdict blocks the commit. */
export type InspectorGatePolicyValue = "allow" | "block";

export interface InspectorGatePolicy {
  /**
   * `off` keeps the default: assess after the commit, never block it.
   * `block-on-fail` assesses the exact candidate before the commit.
   */
  readonly mode: InspectorGateMode;
  /** What `assessment.overall === "unavailable"` means when the gate is on. */
  readonly onUnavailable: InspectorGatePolicyValue;
  /** What `assessment.overall === "incomplete"` means when the gate is on. */
  readonly onIncomplete: InspectorGatePolicyValue;
}

export const DEFAULT_INSPECTOR_GATE_POLICY: InspectorGatePolicy = Object.freeze(
  {
    mode: "off",
    onUnavailable: "allow",
    onIncomplete: "allow",
  },
);

export interface InspectorGateDecision {
  readonly allowed: boolean;
  readonly assessment: InspectorAssessment;
  /** Stable reason an operator can act on. */
  readonly reason?: string;
}

export function isInspectorGateEnabled(
  policy: InspectorGatePolicy | null | undefined,
): policy is InspectorGatePolicy {
  return policy?.mode === "block-on-fail";
}

/**
 * Validates the three configuration values as one policy. Named modes make the
 * failure handling explicit instead of relying on an implicit default.
 */
export function parseInspectorGatePolicy(
  mode: string,
  onUnavailable: string,
  onIncomplete: string,
): InspectorGatePolicy {
  if (mode !== "off" && mode !== "block-on-fail")
    throw new Error(
      `Unknown Inspector gate mode '${mode}'. Use 'off' or 'block-on-fail'.`,
    );
  const availability = (
    value: string,
    field: string,
  ): InspectorGatePolicyValue => {
    if (value !== "allow" && value !== "block")
      throw new Error(
        `Unknown ${field} policy '${value}'. Use 'allow' or 'block'.`,
      );
    return value;
  };
  return {
    mode,
    onUnavailable: availability(onUnavailable, "unavailable"),
    onIncomplete: availability(onIncomplete, "incomplete"),
  };
}

/**
 * Applies a configured policy to one completed assessment.
 *
 * A confirmed local failure always blocks under `block-on-fail`, regardless of
 * the availability policies. `incomplete` and `unavailable` are not failures;
 * they block only when the operator said they should.
 */
export function decideInspectorGate(
  policy: InspectorGatePolicy,
  evaluation: InspectorEvaluation,
): InspectorGateDecision {
  const assessment =
    evaluation.summary.assessment ??
    deriveInspectorAssessment(evaluation.summary, evaluation.report).assessment;

  switch (assessment.overall) {
    case "failed":
      return {
        allowed: false,
        assessment,
        reason:
          "INSPECTOR_GATE_FAILED: the Inspector found a locally decidable failure in the candidate.",
      };
    case "unavailable":
      return policy.onUnavailable === "block"
        ? {
            allowed: false,
            assessment,
            reason:
              "INSPECTOR_GATE_UNAVAILABLE: the Inspector could not produce a verdict for the candidate and the configured policy blocks that.",
          }
        : { allowed: true, assessment };
    case "incomplete":
      return policy.onIncomplete === "block"
        ? {
            allowed: false,
            assessment,
            reason:
              "INSPECTOR_GATE_INCOMPLETE: the Inspector's assessment is not final and the configured policy blocks that.",
          }
        : { allowed: true, assessment };
    case "conformant":
      return { allowed: true, assessment };
  }
}
