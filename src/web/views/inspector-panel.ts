import {
  deriveInspectorAssessment,
  inspectorAssessmentLabel,
  type InspectorAssessment,
  type InspectorCheckCounts,
  type InspectorEvaluation,
} from "../../core/inspector/inspector.js";
import { parseFixtureMetadata } from "../../core/defects/fixture-metadata.js";
import type { ProfileFamily } from "../../core/profiles/registry.js";
import { stageLabel } from "./broken-list.js";
import { panelHead } from "./layout.js";
import type { TrustedListDownload } from "./trusted-list-page.js";

/**
 * The Trust Inspector card on a Trusted List page, and the downloads of a
 * TS 119 602 version.
 *
 * The card never claims conformance the Inspector did not establish: when the
 * assessment is unavailable it says so and shows why, and it reports the
 * Inspector's own conformance level rather than deriving one. It carries no
 * title of its own: the "Trust Inspector" section around it names it.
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
 * Every check is accounted for. The line names each status, including the
 * unresolved ones and any status this publisher does not recognise, so no
 * hidden remainder disappears from the page.
 */
export function inspectorCountsLabel(counts: InspectorCheckCounts): string {
  const parts = [
    `${counts.pass} passed`,
    `${counts.fail} failed`,
    `${counts.warn} warned`,
    `${counts.notApplicable} not applicable`,
    `${counts.notChecked} not checked`,
    `${counts.unsupported} unsupported`,
    `${counts.inconclusive} inconclusive`,
    `${counts.unavailable} unavailable`,
    `${counts.unknown} unrecognised`,
  ];
  return `${counts.total} checks: ${parts.join(", ")}`;
}

const LOCAL_LABEL: Readonly<Record<InspectorAssessment["local"], string>> =
  Object.freeze({
    fail: "Locally decidable failures found",
    no_failures: "No locally decidable failure",
    unavailable: "Not evaluated",
  });

const OVERALL_LABEL: Readonly<Record<InspectorAssessment["overall"], string>> =
  Object.freeze({
    conformant: "Conformant",
    incomplete: "Incomplete",
    failed: "Failed",
    unavailable: "Not assessed",
  });

function incompleteNote(assessment: InspectorAssessment): string {
  if (
    assessment.overall !== "incomplete" ||
    assessment.incompleteReasons.length === 0
  )
    return "";
  return `<p class="field-help">No locally decidable failure was found, but the
  overall assessment is incomplete: ${escapeHtml(
    assessment.incompleteReasons.join(" "),
  )} This is not a conformance or trust statement.</p>`;
}

/**
 * `wallet_providers` reads better as `Wallet Providers`. Acronyms are kept
 * upper-case rather than title-cased into `Pid`.
 */
const PROFILE_ACRONYMS = new Set(["pid", "eaa", "qeaa", "wrpac", "wrprc"]);

function profileLabel(profile: string | undefined): string {
  if (!profile || profile === "unknown") return "not detected";
  return profile
    .split("_")
    .map((part) =>
      PROFILE_ACRONYMS.has(part)
        ? part.toUpperCase()
        : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(" ");
}

function levelLabel(level: string | undefined): string {
  if (!level) return "not reported";
  return level.replace(/_/g, " ");
}

export function inspectorPanelHtml(
  evaluation: InspectorEvaluation | null,
  listKey: string,
  sequence: number,
): string {
  const reportHref = `/api/v1/lists/${encodeURIComponent(listKey)}/versions/${sequence}/inspector`;
  const buttons = `
<p class="inspector-actions">
  <a class="btn btn-outline btn-md" href="${reportHref}?view=1">View Inspector report</a>
  <a class="btn btn-outline btn-md" href="${reportHref}" download="inspector-${escapeHtml(listKey)}-v${sequence}.json">Download Inspector JSON</a>
</p>`;

  if (!evaluation) {
    return `
<div class="card">
  <table class="kv-table">
    <tr><th>Inspector verdict</th><td><span class="badge badge-neutral inspector-status">Unavailable</span></td></tr>
    <tr><th>Reason</th><td>No evaluation is stored for this version. It was
    published before external assessment was recorded, or the assessment could
    not be stored.</td></tr>
  </table>
  <p class="field-help">No conformance is claimed for this version: the
  Inspector result is unknown, not clean.</p>
</div>`;
  }

  const summary = evaluation.summary;
  const { assessment, counts } = deriveInspectorAssessment(
    summary,
    evaluation.report,
  );
  const failures = summary.locallyDecidableFailures ?? [];
  const standardLabel = summary.standard ?? "TS 119 602";
  const overallText =
    assessment.overall === "conformant"
      ? "Conformant — the Inspector reports a final conformance level."
      : assessment.overall === "incomplete"
        ? "Incomplete — not a conformance or trust claim."
        : OVERALL_LABEL[assessment.overall];
  const rows = [
    `<tr><th>Inspector verdict</th><td>${inspectorBadgeHtml(assessment)}</td></tr>`,
    summary.status === "unavailable"
      ? `<tr><th>Reason</th><td>${escapeHtml(summary.error ?? "The Inspector did not answer.")}</td></tr>`
      : "",
    `<tr><th>Local checks</th><td>${LOCAL_LABEL[assessment.local]}</td></tr>`,
    `<tr><th>Overall assessment</th><td>${overallText}</td></tr>`,
    `<tr><th>Detected family / profile</th><td>${escapeHtml(profileLabel(summary.profile))}${
      summary.detectedArtifactKind
        ? ` <span class="field-help">(${escapeHtml(summary.detectedArtifactKind)}, ${escapeHtml(summary.detectedFormat ?? "unknown")})</span>`
        : ""
    }</td></tr>`,
    `<tr><th>${escapeHtml(standardLabel)} conformance level</th><td>${
      summary.status === "unavailable"
        ? "not evaluated"
        : escapeHtml(levelLabel(summary.conformanceLevel))
    }</td></tr>`,
    counts
      ? `<tr><th>Checks</th><td>${inspectorCountsLabel(counts)}</td></tr>`
      : "",
    `<tr><th>Evaluated</th><td>${escapeHtml(summary.evaluatedAt)}</td></tr>`,
    `<tr><th>Inspector</th><td><code>${escapeHtml(summary.inspectorBaseUrl)}</code></td></tr>`,
  ]
    .filter(Boolean)
    .join("\n");

  let failureList = "";
  if (failures.length > 0) {
    failureList = `<h3>Locally decidable failures</h3><ul class="inspector-failures">${failures
      .map((failure) => `<li>${escapeHtml(failure)}</li>`)
      .join("")}</ul>`;
  } else if (assessment.overall === "incomplete") {
    failureList = incompleteNote(assessment);
  } else if (assessment.overall === "conformant") {
    failureList = `<p class="field-help">No locally decidable failure, and the
    Inspector reports the conformance level <code>conformant</code>. This is the
    Inspector's verdict, not a trust decision by this publisher.</p>`;
  }

  return `
<div class="card">
  <table class="kv-table">
${rows}
  </table>
  ${failureList}
  ${buttons}
</div>`;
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
    <tr><th>Additional failures</th><td>${values(metadata.additionalFailures)}</td></tr>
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
