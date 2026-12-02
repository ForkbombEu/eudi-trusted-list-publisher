import {
  deriveInspectorAssessment,
  type InspectorSummary,
} from "../../core/inspector/inspector.js";
import { inspectorBadgeHtml } from "./inspector-panel.js";

/**
 * The structured details behind a refused publication, rendered under the
 * error notice on a review page. Local findings and the Inspector gate's
 * verdict stay separate: the gate can refuse because the assessment was
 * incomplete or unavailable without any local failure existing.
 */
export interface FailureDetails {
  readonly findings?: readonly string[];
  readonly inspector?: InspectorSummary;
}

function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function failureDetailsHtml(details: FailureDetails): string {
  const parts: string[] = [];
  const findings = details.findings ?? [];
  if (findings.length > 0)
    parts.push(`<div class="warn-msg"><strong>Local preflight findings</strong>
<ul>${findings.map((finding) => `<li>${escape(finding)}</li>`).join("")}</ul></div>`);

  const inspector = details.inspector;
  if (inspector) {
    const assessment =
      inspector.assessment ?? deriveInspectorAssessment(inspector).assessment;
    const reasons = assessment.incompleteReasons;
    parts.push(
      `<div class="warn-msg"><strong>Inspector gate:</strong> ${inspectorBadgeHtml(assessment)}${
        reasons.length > 0
          ? `<ul>${reasons.map((reason) => `<li>${escape(reason)}</li>`).join("")}</ul>`
          : ""
      }</div>`,
    );
  }
  return parts.join("\n");
}
