/**
 * Administration and public pages for TS 119 612 Trusted Lists.
 *
 * Same shell, cards, chips and buttons as the TS 119 602 pages. What differs is
 * only what the standard actually has: one XML artifact instead of a JSON LoTE
 * and its payload-containing Compact JAdES, a service status vocabulary, and a
 * lifecycle action whose wording depends on whether the status was granted or
 * recognised.
 */
import { familyChip, listChip } from "./colors.js";
import {
  trustedListPageHtml,
  type TrustedListDownload,
  type TrustedListReassess,
} from "./trusted-list-page.js";
import type { PickerVersion } from "./version-picker.js";
import {
  fixturePanelHtml,
  inspectorBadgeHtml,
  inspectorCountsLabel,
} from "./inspector-panel.js";
import { countChip, pageHero, pageSection, panelHead } from "./layout.js";
import { failureDetailsHtml } from "./failure-details.js";
import { getTslProfile } from "../../core/tsl612/registry.js";
import type { TslApplicationRecord } from "../../core/tsl612/authoring/application-model.js";
import type {
  ProviderCountryProblem,
  PublishPreview,
} from "../../core/tsl612/authoring/application-service.js";
import type { TrustedListManifest } from "../../core/publication/tsl-manifest.js";
import type { TslProvider } from "../../core/tsl612/model.js";
import {
  deriveInspectorAssessment,
  inspectorStatusLabel,
  type InspectorEvaluation,
  type InspectorSummary,
} from "../../core/inspector/inspector.js";

function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function row(label: string, value: string): string {
  return `<tr><th>${escape(label)}</th><td>${value}</td></tr>`;
}

const STATE_BADGE: Readonly<Record<string, string>> = Object.freeze({
  submitted: "badge-neutral",
  approved: "badge-assurance",
  rejected: "badge-danger",
  published: "badge-assurance",
  /* A superseded service is a normal end state, not a failure. */
  superseded: "badge-neutral",
});

export function tslStateBadge(state: string): string {
  const cls = STATE_BADGE[state] ?? "badge-neutral";
  return `<span class="badge ${cls}">${escape(state)}</span>`;
}

/** One row of the administration application list. */
export function tslApplicationRow(record: TslApplicationRecord): string {
  return `
    <tr>
      <td><a href="/admin/xml-applications/${escape(record.id)}"><code>${escape(record.id.slice(0, 8))}</code></a></td>
      <td>${familyChip(record.family)}</td>
      <td>${listChip(record.listKey)}</td>
      <td>${escape(record.tspName)}</td>
      <td>${tslStateBadge(record.state)}</td>
      <td>${escape(record.submittedAt)}</td>
    </tr>`;
}

/** A configured XML Trusted List whose current version needs a correction. */
export interface TslListNeedingCorrection {
  readonly listKey: string;
  readonly problems: number;
}

export function tslApplicationsHtml(
  records: readonly TslApplicationRecord[],
  needingCorrection: readonly TslListNeedingCorrection[] = [],
): string {
  const hero = pageHero({ title: "XML Trusted List applications" });
  const intro = { title: "Applications", aside: countChip(records.length) };
  /* A list the country-code rule refuses cannot publish again until corrected. */
  const corrections =
    needingCorrection.length === 0
      ? ""
      : `<div class="notice notice-warning">
  <p>These Trusted Lists publish a TSP country that is not a clause 5.1.5(a) code. No new version can be published until it is corrected.</p>
  <ul>${needingCorrection
    .map(
      (entry) =>
        `<li>${listChip(entry.listKey)} — ${entry.problems} value${entry.problems === 1 ? "" : "s"} · <a href="/admin/xml-lists/${encodeURIComponent(entry.listKey)}/country-correction">Correct country codes</a></li>`,
    )
    .join("")}</ul>
</div>`;
  if (records.length === 0)
    return `${hero}${pageSection(
      `
${corrections}
<p>No EAA or QEAA application has been submitted yet.</p>
`,
      { intro },
    )}`;
  return `${hero}${pageSection(
    `
${corrections}
<table class="catalogue-table">
  <thead><tr><th>Id</th><th>Family</th><th>Trusted List</th><th>TSP</th><th>State</th><th>Submitted</th></tr></thead>
  <tbody>${records.map(tslApplicationRow).join("")}</tbody>
</table>
`,
    { intro },
  )}`;
}

export interface ProviderCountryCorrectionPageInput {
  readonly listKey: string;
  readonly problems: readonly ProviderCountryProblem[];
  /** Codes offered in the selector: the clause 5.1.5(a) set. */
  readonly countryCodes: readonly string[];
  readonly message?: string;
  readonly warning?: string;
  readonly error?: string;
  readonly findings?: readonly string[];
  readonly inspector?: InspectorSummary;
}

/**
 * The administrator action that corrects carried-over TSP CountryName values.
 * Each value needs an explicit selection: nothing is preselected or guessed.
 */
export function providerCountryCorrectionHtml(
  input: ProviderCountryCorrectionPageInput,
): string {
  const notice = input.message
    ? `<div class="notice notice-info">${escape(input.message)}</div>`
    : "";
  const warning = input.warning
    ? `<div class="notice notice-warning">${escape(input.warning)}</div>`
    : "";
  const failure = input.error
    ? `<div class="notice notice-warning">${escape(input.error)}</div>
${failureDetailsHtml({
  ...(input.findings ? { findings: input.findings } : {}),
  ...(input.inspector ? { inspector: input.inspector } : {}),
})}`
    : "";
  const options = input.countryCodes
    .map((code) => `<option value="${escape(code)}">${escape(code)}</option>`)
    .join("");
  const action = `/admin/xml-lists/${encodeURIComponent(input.listKey)}/country-correction`;
  const body =
    input.problems.length === 0
      ? `<p>Every TSP country in the current version is a clause 5.1.5(a) code. Nothing needs correcting.</p>`
      : `<form method="post" action="${action}"
      onsubmit="return confirm('This publishes a new immutable version with the selected country codes. Continue?')">
  <p class="field-help">Clause 5.4.3.1 requires the TSP postal address CountryName to be a two-character code in accordance with clause 5.1.5(a): ISO 3166-1 alpha-2, with UK for the United Kingdom, EL for Greece and EU for Union-scoped values. Select each code yourself; the published value is never converted automatically. The previous version stays exactly as published, and every other component and status starting time is carried over unchanged.</p>
  <table class="catalogue-table">
    <thead><tr><th>TSP</th><th>Published CountryName</th><th>Problem</th><th>Corrected code</th></tr></thead>
    <tbody>${input.problems
      .map(
        (problem) => `<tr>
      <td>${escape(problem.tspName)}</td>
      <td><code>${escape(problem.countryName)}</code></td>
      <td>${escape(problem.problem)}</td>
      <td>
        <input type="hidden" name="expected[${problem.providerIndex}]" value="${escape(problem.countryName)}">
        <select name="code[${problem.providerIndex}]" aria-label="Corrected country code for ${escape(problem.tspName)}" required>
          <option value="">Code</option>${options}
        </select>
      </td>
    </tr>`,
      )
      .join("")}</tbody>
  </table>
  <div class="form-group">
    <label for="reason">Reason *</label>
    <textarea id="reason" name="reason" required></textarea>
    <p class="field-help">Recorded with each correction in the new version's manifest.</p>
  </div>
  <div class="form-actions"><button type="submit" class="btn btn-destructive btn-md">Publish corrected version</button></div>
</form>`;
  return `${pageHero({ title: "Correct TSP country codes" })}${pageSection(
    `
${notice}
${warning}
${failure}
<p><strong>Trusted List:</strong> ${listChip(input.listKey)}</p>
${body}
`,
    {
      intro: {
        title: "Carried-over TSP countries",
        aside: countChip(input.problems.length),
      },
    },
  )}`;
}

export interface TslApplicationDetailInput {
  readonly record: TslApplicationRecord;
  readonly preview?: PublishPreview;
  readonly previewError?: string;
  readonly message?: string;
  readonly warning?: string;
  readonly error?: string;
  readonly findings?: readonly string[];
  readonly inspector?: InspectorSummary;
}

/** The administration review page for one EAA or QEAA application. */
export function tslApplicationDetailHtml(
  input: TslApplicationDetailInput,
): string {
  const record = input.record;
  const profile = getTslProfile(record.family);
  const notice = input.message
    ? `<div class="notice notice-info">${escape(input.message)}</div>`
    : "";
  const failure = input.error
    ? `<div class="notice notice-warning">${escape(input.error)}</div>
${failureDetailsHtml({
  ...(input.findings ? { findings: input.findings } : {}),
  ...(input.inspector ? { inspector: input.inspector } : {}),
})}`
    : "";
  const warning = input.warning
    ? `<div class="notice notice-warning">${escape(input.warning)}</div>`
    : "";

  const previewCard = input.previewError
    ? `<div class="card">${panelHead("<h2>Cumulative publication</h2>")}
         <div class="notice notice-warning">${escape(input.previewError)}</div></div>`
    : input.preview
      ? `<div class="card">${panelHead("<h2>Cumulative publication</h2>")}
          <table class="kv-table"><tbody>
            ${row("Existing providers", String(input.preview.existingProviders))}
            ${row("Resulting providers", String(input.preview.resultingProviders))}
            ${row("Existing services", String(input.preview.existingServices))}
            ${row("Resulting services", String(input.preview.resultingServices))}
            ${row("Current sequence", input.preview.currentSequence === null ? "none published" : String(input.preview.currentSequence))}
            ${row("Proposed sequence", String(input.preview.proposedSequence))}
          </tbody></table></div>`
      : "";

  const actions: string[] = [];
  if (record.state === "submitted") {
    actions.push(
      `<form method="post" action="/admin/xml-applications/${escape(record.id)}/approve"><button type="submit" class="btn btn-primary btn-md">Approve</button></form>`,
    );
    actions.push(
      `<form class="form-row" method="post" action="/admin/xml-applications/${escape(record.id)}/reject">
         <span class="form-field form-field-grow"><input type="text" name="note" placeholder="Reason" aria-label="Rejection reason" required></span>
         <button type="submit" class="btn btn-secondary btn-md">Reject</button>
       </form>`,
    );
  }
  if (record.state === "approved") {
    actions.push(
      `<form method="post" action="/admin/xml-applications/${escape(record.id)}/publish"><button type="submit" class="btn btn-primary btn-md">Publish</button></form>`,
    );
  }
  if (record.state === "published") {
    /* Destructive and behind a confirmation: it publishes an immutable version. */
    actions.push(
      `<form method="post" action="/admin/xml-applications/${escape(record.id)}/supersede"
             onsubmit="return confirm('${escape(profile.lifecycleActionLabel)} — this publishes a new immutable version and cannot be undone. Continue?')">
         <button type="submit" class="btn btn-destructive btn-md">${escape(profile.lifecycleActionLabel)}</button>
       </form>`,
    );
  }
  if (record.state === "submitted" || record.state === "approved") {
    actions.push(
      `<form method="post" action="/admin/xml-applications/${escape(record.id)}/delete"><button type="submit" class="btn btn-secondary btn-md">Delete</button></form>`,
    );
  }

  const publicationCard = record.publication
    ? `<div class="card">${panelHead("<h2>Publication record</h2>")}
        <table class="kv-table"><tbody>
          ${row("Trusted List", listChip(record.publication.listKey))}
          ${row("Sequence", `<a href="/lists/${escape(record.publication.listKey)}/versions/${record.publication.sequenceNumber}">${record.publication.sequenceNumber}</a>`)}
          ${row("Published", escape(record.publication.publishedAt))}
          ${row("Service status", `<code>${escape(record.publication.serviceStatus)}</code>`)}
          ${row("Status starting time", escape(record.publication.statusStartingTime))}
          ${row("XML SHA-256", `<code>${escape(record.publication.trustedListXmlSha256)}</code>`)}
        </tbody></table></div>`
    : "";

  const supersessionCard = record.supersession
    ? `<div class="card">${panelHead(`<h2>${escape(profile.lifecycleActionLabel)} record</h2>`)}
        <table class="kv-table"><tbody>
          ${row("Sequence", `<a href="/lists/${escape(record.supersession.listKey)}/versions/${record.supersession.sequenceNumber}">${record.supersession.sequenceNumber}</a>`)}
          ${row("Published", escape(record.supersession.publishedAt))}
          ${row("Service status", `<code>${escape(record.supersession.serviceStatus)}</code>`)}
          ${row("Status starting time", escape(record.supersession.statusStartingTime))}
          ${row("XML SHA-256", `<code>${escape(record.supersession.trustedListXmlSha256)}</code>`)}
        </tbody></table></div>`
    : "";

  return `${pageHero({ title: escape(record.tspName) })}${pageSection(`
${notice}
${warning}
${failure}

<div class="card">
  ${panelHead("<h2>Application</h2>")}
  <table class="kv-table"><tbody>
    ${row("Application id", `<code>${escape(record.id)}</code>`)}
    ${row("State", tslStateBadge(record.state))}
    ${row("Family", familyChip(record.family))}
    ${row("Trusted List", listChip(record.listKey))}
    ${row("Submitted", escape(record.submittedAt))}
    ${row("TSP legal name", escape(record.tspName))}
    ${row("Registration identifier", `${escape(record.registrationIdentifier)} <span class="field-help">(${escape(record.registrationIdentifierKind === "vat" ? "VAT" : "national register")})</span>`)}
    ${record.tradeName ? row("Trade name", escape(record.tradeName)) : ""}
    ${row("Address", escape([record.address.streetAddress, record.address.postalCode ?? "", record.address.locality, record.address.stateOrProvince ?? "", record.address.countryName].filter(Boolean).join(", ")))}
    ${row("Email", escape(record.email))}
    ${row("Website", escape(record.website))}
    ${record.telephone ? row("Telephone", escape(record.telephone)) : ""}
    ${row("Policies and practices", escape(record.tspInformationUri))}
  </tbody></table>
</div>

<div class="card">
  ${panelHead("<h2>Service</h2>")}
  <table class="kv-table"><tbody>
    ${row("Service name", escape(record.serviceName))}
    ${row("Service type", `<code>${escape(profile.serviceTypeIdentifier)}</code>`)}
    ${row("Status on approval", `<code>${escape(profile.initialStatus)}</code>`)}
    ${record.schemeServiceDefinitionUri ? row("Scheme service definition", escape(record.schemeServiceDefinitionUri)) : ""}
    ${record.tspServiceDefinitionUri ? row("TSP service definition", escape(record.tspServiceDefinitionUri)) : ""}
    ${record.serviceSupplyPoints && record.serviceSupplyPoints.length > 0 ? row("Service supply points", record.serviceSupplyPoints.map((point) => escape(point)).join("<br>")) : ""}
  </tbody></table>
</div>

<div class="card">
  ${panelHead("<h2>Review evidence</h2>")}
  <p class="field-help">Kept for review only. This is never published in the Trusted List.</p>
  <pre>${escape(record.evidence)}</pre>
  ${record.adminNote ? `<p><strong>Administrator note:</strong> ${escape(record.adminNote)}</p>` : ""}
</div>

${previewCard}
${publicationCard}
${supersessionCard}

<div class="card">
  ${panelHead("<h2>Actions</h2>")}
  <div class="form-actions">${actions.join("")}</div>
</div>
`)}`;
}

/** The XML Trusted List page for one version, on the shared Trusted List layout. */
export function trustedListVersionHtml(
  listKey: string,
  sequenceNumber: number,
  manifest: TrustedListManifest,
  evaluation: InspectorEvaluation | null,
  isLatest: boolean,
  fixtureMetadataJson: string | null,
  providers: readonly TslProvider[],
  versions: readonly PickerVersion[],
  brokenSection: string,
  reassess?: TrustedListReassess,
): string {
  const base = `/api/v1/lists/${encodeURIComponent(listKey)}/versions/${sequenceNumber}`;
  const tsl = manifest.trustedList;
  const inspector = evaluation?.summary ?? null;
  const derived = evaluation
    ? deriveInspectorAssessment(evaluation.summary, evaluation.report)
    : null;
  const verdict = evaluation
    ? inspectorStatusLabel(evaluation.summary, evaluation.report)
    : "Unavailable";
  const inspectorCard =
    inspector && derived
      ? `<div class="card">
        <p>${inspectorBadgeHtml(derived.assessment)}</p>
        <table class="kv-table"><tbody>
          ${row("Local checks", derived.assessment.local === "fail" ? "Locally decidable failures found" : derived.assessment.local === "no_failures" ? "No locally decidable failure" : "Not evaluated")}
          ${row("Overall assessment", derived.assessment.overall === "conformant" ? "Conformant — the Inspector reports a final conformance level" : derived.assessment.overall === "incomplete" ? "Incomplete — not a conformance or trust claim" : derived.assessment.overall === "failed" ? "Failed" : "Not assessed")}
          ${row("Standard assessed", escape(inspector.standard ?? "not stated"))}
          ${row("Detected artifact", escape(inspector.detectedArtifactKind ?? "not stated"))}
          ${row("TS 119 612 applicability", escape(inspector.standardApplicability?.["ts119612"] ?? "not stated"))}
          ${row("Conformance level", escape(inspector.status === "unavailable" ? "not evaluated" : (inspector.conformanceLevel ?? "not stated")))}
          ${inspector.serviceTypes && inspector.serviceTypes.length > 0 ? row("Service types", inspector.serviceTypes.map((type) => `<code>${escape(type)}</code>`).join("<br>")) : ""}
          ${derived.counts ? row("Checks", escape(inspectorCountsLabel(derived.counts))) : ""}
          ${row("Evaluated", escape(inspector.evaluatedAt))}
          ${row("Inspector", `<code>${escape(inspector.inspectorBaseUrl)}</code>`)}
        </tbody></table>
        ${inspector.locallyDecidableFailures && inspector.locallyDecidableFailures.length > 0 ? `<ul>${inspector.locallyDecidableFailures.map((f) => `<li>${escape(f)}</li>`).join("")}</ul>` : ""}
        ${derived.assessment.overall === "incomplete" && derived.assessment.incompleteReasons.length > 0 ? `<p class="field-help">No locally decidable failure was found, but the overall assessment is incomplete: ${escape(derived.assessment.incompleteReasons.join(" "))} This is not a conformance or trust statement.</p>` : ""}
        ${inspector.status === "unavailable" && inspector.error ? `<p class="field-help">${escape(inspector.error)}</p>` : ""}
        </div>`
      : `<div class="card">
        <p><span class="badge badge-neutral inspector-status">Unavailable</span></p>
        <p>No evaluation is stored for this version. That is not a conformance claim.</p></div>`;

  const providerRows = providers
    .map(
      (provider) => `
    <tr>
      <td>${escape(provider.tspName)}</td>
      <td><ul class="service-list">${provider.services
        .map(
          (service) =>
            `<li><strong>${escape(service.serviceName)}</strong><br>ServiceType: <code>${escape(service.serviceTypeIdentifier)}</code></li>`,
        )
        .join("")}</ul></td>
    </tr>`,
    )
    .join("");
  const providerTable =
    providers.length > 0
      ? `<table class="catalogue-table">
  <thead><tr><th>Trust Service Provider Name (TSPName)</th><th>Services</th></tr></thead>
  <tbody>${providerRows}</tbody>
</table>`
      : `<p class="field-help">No trusted service providers are recorded in this version.</p>`;

  const downloads: TrustedListDownload[] = [
    { label: "XML", href: `${base}/trusted-list.xml` },
    { label: "SHA-256 digest", href: `${base}/trusted-list.sha2` },
    { label: "Inspector report", href: `${base}/inspector?view=1` },
    { label: "Publication manifest", href: `${base}/manifest` },
  ];
  const stableUrls = isLatest
    ? ` This is the latest version, also served at the stable URLs
<code>/lists/${escape(listKey)}/latest/trusted-list.xml</code> and
<code>/lists/${escape(listKey)}/latest/trusted-list.sha2</code>.`
    : "";

  return trustedListPageHtml({
    listKey,
    schemeName: tsl.schemeName || listKey,
    sequenceNumber,
    versions,
    issueDate: tsl.issueDate,
    nextUpdate: tsl.nextUpdateDate,
    broken: manifest.fixture?.fixtureMode === "intentionally-broken",
    brokenSection,
    metrics: [
      { value: String(tsl.providerCount), label: "Providers" },
      { value: String(tsl.serviceCount), label: "Services" },
      {
        value: manifest.signatureValid ? "Valid" : "Invalid",
        label: "Signature",
      },
      { value: verdict, label: "Trust Inspector" },
    ],
    primaryDownload: downloads[0]!,
    inspectorHref: `${base}/inspector`,
    inspector: `${fixturePanelHtml(fixtureMetadataJson)}${inspectorCard}`,
    ...(reassess ? { reassess } : {}),
    entityCount: tsl.providerCount,
    entities: `${providerTable}
<p class="field-help">${tsl.providerCount} trusted service provider(s), ${tsl.serviceCount} service(s). Allowed profiles: ${manifest.serviceProfiles.allowedServiceProfiles.length > 0 ? manifest.serviceProfiles.allowedServiceProfiles.map((profile) => `<code>${escape(profile)}</code>`).join(", ") : "not recorded"}</p>`,
    details: `
<h3 class="subsection-heading">List Information</h3>
<table class="kv-table"><tbody>
  ${row("Trusted List", listChip(listKey))}
  ${row("TSL sequence number", String(tsl.tslSequenceNumber))}
  ${row("TSL version identifier", String(tsl.tslVersionIdentifier))}
  ${row("TSL type", `<code>${escape(tsl.tslType)}</code>`)}
  ${row("Status determination", `<code>${escape(tsl.statusDeterminationApproach)}</code>`)}
  ${row("Scheme operator", escape(tsl.schemeOperatorName))}
  ${row("Scheme name", escape(tsl.schemeName))}
  ${row("Scheme territory", `<code>${escape(tsl.schemeTerritory)}</code>`)}
  ${row("Historical information period", String(tsl.historicalInformationPeriod))}
  ${row("Issued", escape(tsl.issueDate))}
  ${row("Next update", escape(tsl.nextUpdateDate))}
</tbody></table>
<h3 class="subsection-heading">Signature &amp; Validation</h3>
<table class="kv-table"><tbody>
  ${row("Signature valid", manifest.signatureValid ? "&#x2705; Yes" : "&#x274C; No")}
  ${row("ETSI schema valid", manifest.schemaValid ? "&#x2705; Yes" : "&#x274C; No")}
  ${row("Signer trust", `${escape(manifest.signerTrustStatus)} — this publisher builds no certification path and makes no trust decision`)}
  ${row("Signature", manifest.signatureValid ? `${escape(manifest.signatureProfile)}, verified locally` : `invalid: ${escape(manifest.signatureFindings.join("; "))}`)}
  ${row("Signature algorithm", `<code>${escape(manifest.signatureAlgorithm)}</code>`)}
  ${row("Signing time", escape(manifest.signingTime))}
  ${row("Freshness", manifest.freshnessValid ? "NextUpdate is later than the issue time and has not passed" : `<strong>stale:</strong> ${escape(manifest.freshnessFindings.join(" "))}`)}
</tbody></table>
<h3 class="subsection-heading">Signing Certificate</h3>
<table class="kv-table"><tbody>
  ${row("Subject", escape(manifest.certificateSubject))}
  ${row("Issuer", escape(manifest.certificateIssuer))}
  ${row("Valid from", escape(manifest.certificateValidFrom))}
  ${row("Valid to", escape(manifest.certificateValidTo))}
  ${row("Certificate SHA-256", `<code>${escape(manifest.signingCertificateSha256)}</code>`)}
  ${row("Certificate profile", manifest.signingCertificateFindings.length === 0 ? "meets the TS 119 612 Scheme Operator profile" : `<strong>does not meet the profile:</strong> ${escape(manifest.signingCertificateFindings.join(" "))}`)}
</tbody></table>${
      manifest.corrections && manifest.corrections.length > 0
        ? `
<h3 class="subsection-heading">Administrator Corrections</h3>
<p class="field-help">Values carried over from an earlier version and corrected in this one. The earlier version is unchanged.</p>
<table class="kv-table"><tbody>
  ${manifest.corrections
    .map((correction) =>
      row(
        correction.tspName,
        `<code>${escape(correction.previousValue)}</code> (version ${correction.correctsSequence}) → <code>${escape(correction.correctedValue)}</code><br><span class="field-help">${escape(correction.reason)}</span>`,
      ),
    )
    .join("")}
</tbody></table>`
        : ""
    }`,
    downloads,
    downloadsNote: `<p>The XML is served as <code>application/vnd.etsi.tsl+xml</code>; its
XAdES-B-B signature is inside the document. The <code>.sha2</code> file is the
SHA-256 of the exact published XML bytes.${stableUrls}</p>`,
    hashes: `<table class="kv-table"><tbody>
  ${row("XML SHA-256", `<code>${escape(manifest.trustedListXmlSha256)}</code>`)}
  ${row(".sha2 published", manifest.trustedListSha2Published === undefined || manifest.trustedListSha2Published === manifest.trustedListXmlSha256 ? `<code>${escape(manifest.trustedListXmlSha256)}</code> — matches the XML` : `<code>${escape(manifest.trustedListSha2Published)}</code> — <strong>deliberately not the digest of this XML</strong>`)}
</tbody></table>`,
  });
}
