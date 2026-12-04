import {
  deriveInspectorAssessment,
  inspectorAssessmentLabel,
  type InspectorAssessment,
  type InspectorEvaluation,
} from "../../core/inspector/inspector.js";
import { parseFixtureMetadata } from "../../core/defects/fixture-metadata.js";
import type { ProfileFamily } from "../../core/profiles/registry.js";
import { stageLabel } from "./broken-list.js";
import { panelHead } from "./layout.js";
import type { TrustedListDownload } from "./trusted-list-page.js";

/**
 * The Trust Inspector section of a Trusted List page, and the downloads of a
 * TS 119 602 version.
 *
 * The section never claims conformance the Inspector did not establish: its
 * verdict pill is derived from the stored assessment, and an unavailable
 * assessment says so and shows why. It carries no title of its own: the
 * "Trust Inspector" section around it names it.
 */

/** Reads a stored evaluation. Returns null when the file is absent or unusable. */
export function parseInspectorEvaluation(
  json: string | null,
): InspectorEvaluation | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("summary" in parsed) ||
      typeof (parsed as { summary: unknown }).summary !== "object"
    )
      return null;
    return parsed as InspectorEvaluation;
  } catch {
    return null;
  }
}

const ASSESSMENT_BADGE: Readonly<
  Record<InspectorAssessment["overall"], string>
> = Object.freeze({
  conformant: "badge-assurance",
  incomplete: "badge-warning",
  failed: "badge-danger",
  unavailable: "badge-neutral",
});

/**
 * The headline badge. A final positive result reads `Pass`; no local failure
 * with an incomplete assessment reads `No local failures` and never `Pass`, so
 * an inconclusive or not-checked report cannot be mistaken for conformance.
 */
export function inspectorBadgeHtml(assessment: InspectorAssessment): string {
  return `<span class="badge ${ASSESSMENT_BADGE[assessment.overall]} inspector-status">${inspectorAssessmentLabel(assessment)}</span>`;
}

/**
 * The verdict pill, shown beside the section title. A version with no stored
 * evaluation reads `Unavailable`, never a pass.
 */
export function inspectorVerdictHtml(
  evaluation: InspectorEvaluation | null,
): string {
  if (!evaluation)
    return `<span class="badge badge-neutral inspector-status">Unavailable</span>`;
  const { assessment } = deriveInspectorAssessment(
    evaluation.summary,
    evaluation.report,
  );
  return inspectorBadgeHtml(assessment);
}

/**
 * The section's one-line description: which Inspector assessed the version and
 * when it last did. Without a stored evaluation it says so, so the missing
 * verdict is never read as a clean one.
 */
export function inspectorDescriptionHtml(
  evaluation: InspectorEvaluation | null,
): string {
  if (!evaluation)
    return "<p>No evaluation is stored for this version. That is not a conformance claim.</p>";
  const { inspectorBaseUrl, evaluatedAt } = evaluation.summary;
  const url = escapeHtml(inspectorBaseUrl);
  const inspector = /^https?:\/\//i.test(inspectorBaseUrl)
    ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
    : `<code>${url}</code>`;
  return `<p>Assessed by ${inspector}. Last time checked: <span class="data">${escapeHtml(evaluatedAt)}</span>.</p>`;
}

/**
 * The errors and nothing else: why the Inspector gave no answer, and the
 * locally decidable failures it found. A clean evaluation renders nothing; its
 * verdict pill says it.
 */
export function inspectorPanelHtml(
  evaluation: InspectorEvaluation | null,
): string {
  if (!evaluation) return "";
  const { summary } = evaluation;
  const reason =
    summary.status === "unavailable"
      ? `<div class="notice notice-error">${escapeHtml(summary.error ?? "The Inspector did not answer.")}</div>`
      : "";
  const failures = summary.locallyDecidableFailures ?? [];
  const failureList =
    failures.length > 0
      ? `<p><strong>Failed checks:</strong></p>
<ul class="inspector-failures">${failures
          .map((failure) => `<li>${escapeHtml(failure)}</li>`)
          .join("")}</ul>`
      : "";
  return `${reason}${failureList}`;
}

/** The downloads every TS 119 602 version offers, as link cards. */
export function jsonVersionDownloads(
  listKey: string,
  sequence: number,
): TrustedListDownload[] {
  const base = `/api/v1/lists/${encodeURIComponent(listKey)}/versions/${sequence}`;
  return [
    {
      label: "Decoded JSON",
      href: `${base}/lote?download=1`,
      fileName: `${listKey}-v${sequence}-lote.json`,
    },
    {
      label: "Signed Compact JAdES",
      href: `${base}/signature?download=1`,
      fileName: `${listKey}-v${sequence}.jades`,
    },
    {
      label: "Inspector report",
      href: `${base}/inspector`,
      fileName: `inspector-${listKey}-v${sequence}.json`,
    },
    { label: "Publication manifest", href: `${base}/manifest` },
  ];
}

/**
 * What a TS 119 602 profile permits, stated separately from this publisher's
 * choice. Annexes D, E, F, G and I require the JSON binding; only Annex H also
 * permits an XML binding, signed with XAdES. A missing family means the stored
 * manifest did not name a known profile.
 */
function bindingSentence(family: ProfileFamily | undefined): string {
  if (family === "pub-eaa-providers") {
    return "The Pub-EAA profile (Annex H) also permits an XML binding signed with XAdES, but this publisher implements the JSON binding with Compact JAdES and produces no XML rendition.";
  }
  if (family !== undefined) {
    return "This profile requires the TS 119 602 JSON binding, and this publisher implements it with Compact JAdES; no XML rendition is produced.";
  }
  return "This publisher implements the TS 119 602 JSON binding with Compact JAdES for every profile and produces no XML rendition; only the Pub-EAA profile (Annex H) also permits an XML binding.";
}

/** What the TS 119 602 downloads are, so nobody mistakes decoded JSON for the
 * signed publication or expects an XML artifact from a profile that has none. */
export function jsonDownloadsNote(family: ProfileFamily | undefined): string {
  return `<p>The JSON download is the decoded, unsigned LoTE. The Compact JAdES download is the signed publication and the artifact to use for signature validation: its nonempty payload is that JSON. ${bindingSentence(family)} The XML/XAdES artifacts this publisher serves are its TS 119 612 Trusted Lists.</p>`;
}

/** The XML-rendition 404 for a TS 119 602 version, worded for its profile. */
export function xmlRenditionMissingMessage(
  family: ProfileFamily | undefined,
): string {
  return `No XML rendition is published for this version. ${bindingSentence(family)} The decoded LoTE is served at /lote and the signed Compact JAdES at /signature, which is the artifact for signature validation. TS 119 612 Trusted Lists are served as XML at /trusted-list.xml.`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Banner and evidence panel for an intentionally broken test fixture.
 *
 * A version generated with defects is labelled prominently, because the rest of
 * the page reports a failing Inspector verdict and an invalid schema, and a
 * reader has to be able to tell an expected failure from a real one. It renders
 * the same way for both standards: the evidence is format-independent by
 * design, and a reader comparing a JSON fixture with an XML one should not have
 * to learn two layouts. Nothing is rendered for an ordinary version.
 */
export function fixturePanelHtml(metadataJson: string | null): string {
  const metadata = metadataJson ? parseFixtureMetadata(metadataJson) : null;
  if (!metadata) return "";
  const defects = metadata.selectedDefects;
  const values = (list: readonly string[] | undefined): string =>
    !list || list.length === 0
      ? "<em>none</em>"
      : list.map((v) => `<code>${escapeHtml(v)}</code>`).join("<br>");
  const mutations = metadata.mutations
    .map(
      (mutation) =>
        `<tr><td><code>${escapeHtml(mutation.defectId)}</code></td><td>${escapeHtml(
          stageLabel(mutation.stage),
        )}</td><td>${
          mutation.applied ? "applied" : "<strong>not applied</strong>"
        }</td><td>${escapeHtml(mutation.detail)}</td></tr>`,
    )
    .join("");
  return `
<div class="notice notice-warning"><strong>&#9888; Intentionally broken test fixture.</strong>
This version was generated with ${defects.length} deliberate defect${
    defects.length === 1 ? "" : "s"
  }: ${defects.map((d) => `<code>${escapeHtml(d)}</code>`).join(", ")}.
A failing Trust Inspector verdict below is the expected outcome, not a
publication error.</div>
<div class="card">
  ${panelHead("<h2>Negative fixture</h2>")}
  <table class="kv-table">
    <tr><th>Fixture mode</th><td><code>${escapeHtml(metadata.fixtureMode)}</code></td></tr>
    <tr><th>Standard</th><td>${escapeHtml(metadata.standard)}</td></tr>
    <tr><th>Format</th><td>${escapeHtml(metadata.artifactFormat)}</td></tr>
    <tr><th>Mutation stages</th><td>${values([
      ...new Set(
        metadata.mutations
          .filter((mutation) => mutation.applied)
          .map((mutation) => stageLabel(mutation.stage)),
      ),
    ])}</td></tr>
    <tr><th>Expected Inspector failures</th><td>${values(metadata.expectedFailures.inspector)}</td></tr>
    <tr><th>Actual Inspector failures</th><td>${values(metadata.actualFailures.inspector)}</td></tr>
    <tr><th>Matched</th><td>${values(metadata.matchedFailures)}</td></tr>
    <tr><th>Expected but not reported</th><td>${values(metadata.missingFailures)}</td></tr>
    <tr><th>Not expected but reported</th><td>${values(metadata.additionalFailures)}</td></tr>
    ${
      metadata.knownUnrelatedFailures.length > 0
        ? `<tr><th>Known unrelated failures</th><td>${values(metadata.knownUnrelatedFailures)}</td></tr>`
        : ""
    }
    <tr><th>Expected local failures</th><td>${values(metadata.expectedFailures.local)}</td></tr>
    <tr><th>Actual local failures</th><td>${values(metadata.actualFailures.local)}</td></tr>
    <tr><th>Expected locally but not reported</th><td>${values(metadata.missingLocalFailures)}</td></tr>
  </table>
  ${
    mutations
      ? `<h3>Mutations</h3><table class="catalogue-table"><thead><tr><th>Defect</th><th>Stage</th><th>Status</th><th>Detail</th></tr></thead><tbody>${mutations}</tbody></table>`
      : ""
  }
  <p class="field-help">Cascading failures are expected: one mutation can trip
  several rules. Additional failures are listed rather than hidden so a drifting
  Inspector rule set stays visible. An Inspector result that is unavailable,
  not applicable or empty is never counted as a pass.</p>
</div>`;
}

/**
 * What a broken version's page says after the Inspector report, in prose
 * rather than a table: the checks the fixture was expected to fail that the
 * Inspector did not report, and the failed checks the Inspector reported that
 * the fixture was not expected to trip. Unexpected failures are listed rather
 * than hidden, so a drifting Inspector rule set stays visible. When neither
 * exists, one sentence says the report matches the applied defects. Nothing is
 * rendered for an ordinary version.
 */
export function fixtureExpectationsHtml(metadataJson: string | null): string {
  const metadata = metadataJson ? parseFixtureMetadata(metadataJson) : null;
  if (!metadata) return "";
  const group = (label: string, rules: readonly string[]): string =>
    rules.length === 0
      ? ""
      : `
<p><strong>${label}</strong></p>
<ul class="inspector-failures">${rules
          .map((rule) => `<li><code>${escapeHtml(rule)}</code></li>`)
          .join("")}</ul>`;
  const html =
    group(
      "Expected failed checks that have not been reported:",
      metadata.missingFailures,
    ) +
    group("Reported unexpected failed checks:", metadata.additionalFailures);
  return (
    html ||
    "<p>All the reported failures follow exactly the broken fixture applied to this list.</p>"
  );
}
