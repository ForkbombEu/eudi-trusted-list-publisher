/**
 * The administration page of the test ETSI TS 119 612 List of Trusted Lists.
 *
 * The administrator states the LOTL's scheme operator identity and picks which
 * published XML Trusted Lists it points to. Every pointer value — location,
 * signer certificate, territory, operator name — comes from the verified,
 * stored XML of the child list, so none of it is typed in here.
 */
import { listChip } from "./colors.js";
import { countChip, pageHero, pageSection, panelHead } from "./layout.js";
import { displayDateTime } from "./version-picker.js";
import type {
  LatestLotl,
  LotlCandidate,
  LotlDriftItem,
  LotlPointer,
} from "../../core/tsl612/lotl.js";

function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The identity fields of the form, as submitted or as last published. */
export type LotlFormValues = Readonly<Record<string, string | undefined>>;

export interface LotlAdminPageInput {
  readonly listKey: string;
  readonly latest: LatestLotl | null;
  /** True when a LOTL is stored, even one too broken to read as `latest`. */
  readonly published: boolean;
  readonly candidates: readonly LotlCandidate[];
  readonly drift: readonly LotlDriftItem[];
  /** False when TLP_CERTIFICATES_DIR is not configured. */
  readonly canPublish: boolean;
  /** Identity values to show; the latest LOTL's identity when omitted. */
  readonly values?: LotlFormValues;
  /** Child list keys to keep checked after a refused submission. */
  readonly selected?: readonly string[];
  readonly error?: string;
  readonly now: Date;
}

const DRIFT_LABEL: Readonly<Record<LotlDriftItem["kind"], string>> =
  Object.freeze({
    missing: "list no longer published",
    "certificate-changed": "signer certificate changed",
    "location-changed": "distribution point changed",
    ineligible: "no longer eligible",
  });

function field(
  name: string,
  label: string,
  values: LotlFormValues,
  options: {
    required?: boolean;
    readonly?: boolean;
    help?: string;
    placeholder?: string;
    rows?: number;
  } = {},
): string {
  const value = escape(values[name] ?? "");
  const attrs = `${options.required ? " required" : ""}${options.readonly ? " readonly" : ""} placeholder="${escape(options.placeholder ?? "")}"`;
  const control =
    options.rows && options.rows > 1
      ? `<textarea id="${name}" name="${name}" rows="${options.rows}"${attrs}>${value}</textarea>`
      : `<input type="text" id="${name}" name="${name}" value="${value}"${attrs}>`;
  return `
    <div class="form-group">
      <label for="${name}">${escape(label)}${options.required ? " *" : ""}</label>
      ${control}
      ${options.help ? `<p class="field-help">${options.help}</p>` : ""}
    </div>`;
}

function candidateRow(
  candidate: LotlCandidate,
  checked: boolean,
  canPublish: boolean,
): string {
  const id = `lotl-child-${escape(candidate.listKey)}`;
  const pointer = candidate.pointer;
  const facts = pointer
    ? `<p class="field-help">Version ${pointer.sequenceNumber} · territory <code>${escape(pointer.schemeTerritory)}</code> · ${escape(pointer.schemeOperatorNames.join(" / "))} · <code>${escape(pointer.location)}</code></p>`
    : "";
  const remarks = [...candidate.reasons, ...candidate.notes];
  return `
      <div class="settings-row">
        <input type="checkbox" id="${id}" name="children" value="${escape(candidate.listKey)}"${checked && candidate.eligible ? " checked" : ""}${!candidate.eligible || !canPublish ? " disabled" : ""}>
        <div>
          <label for="${id}">${listChip(candidate.listKey)}${candidate.eligible ? "" : ` <span class="badge badge-danger">not eligible</span>`}</label>
          ${facts}${remarks.length > 0 ? `<ul class="field-help">${remarks.map((remark) => `<li>${escape(remark)}</li>`).join("")}</ul>` : ""}
        </div>
      </div>`;
}

function latestSection(
  listKey: string,
  latest: LatestLotl,
  drift: readonly LotlDriftItem[],
  now: Date,
): string {
  const tsl = latest.manifest.trustedList;
  const next = Date.parse(tsl.nextUpdateDate);
  const stale = Number.isNaN(next) || next <= now.getTime();
  const driftHtml =
    drift.length === 0
      ? `<p class="field-help">Every pointer still matches the list it points to.</p>`
      : `<div class="notice notice-warning">
  <p>The published LOTL no longer matches these lists. Publish a new version to correct it.</p>
  <ul>${drift
    .map(
      (item) =>
        `<li>${item.listKey ? listChip(item.listKey) : `<code>${escape(item.location)}</code>`} — ${escape(DRIFT_LABEL[item.kind])}: ${escape(item.detail)}</li>`,
    )
    .join("")}</ul>
</div>`;
  return `<div class="card">${panelHead("<h3>Latest version</h3>")}
<p><a href="/lists/${escape(listKey)}/versions/${latest.sequenceNumber}">Version ${latest.sequenceNumber}</a>
issued ${escape(displayDateTime(tsl.issueDate))}; NextUpdate ${escape(displayDateTime(tsl.nextUpdateDate))}${
    stale ? ` <span class="badge badge-danger">stale</span>` : ""
  }. Stable URL: <a href="/lists/${escape(listKey)}/latest/trusted-list.xml"><code>/lists/${escape(listKey)}/latest/trusted-list.xml</code></a></p>
${driftHtml}
${lotlPointersHtml(latest.pointers)}
</div>
<div class="card">${panelHead("<h3>LOTL signer</h3>")}
<table class="kv-table"><tbody>
  <tr><th>Scheme operator name</th><td>${escape(latest.identity.schemeOperatorName)}</td></tr>
  <tr><th>Certificate (Base64 DER)</th><td><textarea readonly rows="6">${escape(latest.signerCertificateBase64Der)}</textarea></td></tr>
</tbody></table>
<p class="field-help">Read from the signature of the published XML. Paste these into the LOTL pointer fields of a new XML Trusted List so it names this test LOTL's signer.</p>
</div>`;
}

export function lotlAdminHtml(input: LotlAdminPageInput): string {
  const latest = input.latest;
  const values: LotlFormValues =
    input.values ?? (latest ? { ...latest.identity } : {});
  const selected = new Set(
    input.selected ??
      input.candidates
        .filter(
          (candidate) =>
            candidate.pointer !== null &&
            latest?.pointers.some(
              (pointer) => pointer.location === candidate.pointer!.location,
            ),
        )
        .map((candidate) => candidate.listKey),
  );
  const eligibleCount = input.candidates.filter((c) => c.eligible).length;
  const enabled = input.canPublish && eligibleCount > 0;

  const hero = pageHero({
    title: "Test List of Trusted Lists",
    description: `<p>A <strong>test-only</strong> ETSI TS 119 612 List of
Trusted Lists that points to XML Trusted Lists published here, signed as
XAdES-B-B with a key this publisher generates. It is not the European
Commission's LOTL: no validator trusts it unless configured with its signer
certificate.</p>`,
  });
  const failure = input.error
    ? `<div class="error-msg">${escape(input.error)}</div>`
    : "";
  const notConfigured = input.canPublish
    ? ""
    : `<div class="notice notice-warning"><p>TLP_CERTIFICATES_DIR is not configured, so the LOTL signing key cannot be generated or loaded.</p></div>`;

  const children =
    input.candidates.length === 0
      ? `<p>No XML Trusted List has been published yet.</p>`
      : input.candidates
          .map((candidate) =>
            candidateRow(
              candidate,
              selected.has(candidate.listKey),
              input.canPublish,
            ),
          )
          .join("");

  const form = `<form method="post" action="${latest ? "/admin/lotl/publish" : "/admin/lotl/create"}" class="onboarding-form">
  <div class="card">${panelHead("<h2>Trusted Lists</h2>", countChip(input.candidates.length))}
    <p class="field-help">Only a list whose latest version is a valid, signed, schema-valid EUgeneric Trusted List with a conforming signer certificate can be selected. Intentionally broken fixtures are excluded.</p>
    ${children}
  </div>
  <div class="card">${panelHead("<h2>Scheme operator</h2>")}
    ${field("schemeOperatorName", "Scheme operator name", values, {
      required: true,
      readonly: latest !== null,
      help: `Must contain the word <code>TEST</code>.${latest ? " Fixed once the LOTL exists: it is the signing certificate's organisation." : ""}`,
    })}
    ${field("schemeName", "Scheme name", values, {
      required: true,
      help: "Must contain the word <code>TEST</code>.",
    })}
    ${field("schemeOperatorStreet", "Street address", values, { required: true })}
    ${field("schemeOperatorLocality", "Locality", values, { required: true })}
    ${field("schemeOperatorPostalCode", "Postal code", values)}
    ${field("schemeOperatorCountry", "Country code", values, {
      required: true,
      placeholder: "IT",
    })}
    ${field("schemeOperatorEmail", "Email", values, { required: true })}
    ${field("schemeOperatorWebsite", "Website", values, {
      required: true,
      placeholder: "https://",
    })}
    ${field("schemeOperatorTelephone", "Telephone", values)}
  </div>
  <div class="card">${panelHead("<h2>Scheme</h2>")}
    ${field("schemeInformationUri", "Scheme information URL", values, {
      required: true,
      placeholder: "https://",
    })}
    ${field("legalNotice", "Legal notice", values, {
      required: true,
      rows: 3,
      help: "Published as <code>TSLLegalNotice</code>.",
    })}
    ${field("distributionPointUri", "Stable XML distribution URL", values, {
      readonly: latest !== null,
      placeholder: `https://example.eu/lists/${input.listKey}/latest/trusted-list.xml`,
      help: "Optional. Leave blank to use the deployed site URL plus the LOTL's stable latest route.",
    })}
  </div>
  <div class="form-actions">
    <button type="submit" class="btn btn-primary btn-md"${enabled ? "" : " disabled"}>${latest ? "Publish new LOTL version" : "Create test LOTL"}</button>
  </div>
</form>`;

  return `${hero}${pageSection(`${failure}${notConfigured}${form}`, {
    intro: {
      title: latest ? "Publish a new version" : "Create the test LOTL",
    },
  })}${
    input.published
      ? pageSection(
          `${latest ? latestSection(input.listKey, latest, input.drift, input.now) : ""}${deleteSection(input.listKey)}`,
          { white: true, intro: { title: "Published LOTL" } },
        )
      : ""
  }`;
}

/** The destructive action, behind the same confirmation as Manage Lists. */
function deleteSection(listKey: string): string {
  const key = escape(listKey);
  return `<div class="card">${panelHead("<h3>Delete the test LOTL</h3>")}
<p class="field-help">Removes every published version and the signing key generated for it. The Trusted Lists it points to are not changed; lists that name its signer certificate keep naming it, and a new test LOTL gets a new key.</p>
<button type="button" class="btn btn-destructive btn-sm" onclick="document.getElementById('delete-lotl').showModal()">Delete test LOTL</button>
</div>
<dialog id="delete-lotl" class="delete-list-dialog" aria-labelledby="delete-lotl-title">
  <div class="delete-list-dialog__content">
    <h2 id="delete-lotl-title">Delete test LOTL?</h2>
    <p>This permanently removes <code>${key}</code>, its published versions and the signing material generated for it. The Trusted Lists it points to are kept. This cannot be undone.</p>
    <div class="delete-list-dialog__actions">
      <form method="dialog"><button type="submit" class="btn btn-outline">Cancel</button></form>
      <form method="post" action="/admin/lotl/delete"><button type="submit" class="btn btn-destructive">Delete test LOTL permanently</button></form>
    </div>
  </div>
</dialog>`;
}

/** The pointer table of a LOTL version, its own pointer first. */
export function lotlPointersHtml(pointers: readonly LotlPointer[]): string {
  if (pointers.length === 0)
    return `<p class="field-help">This version carries no Trusted List pointers.</p>`;
  return `<table class="catalogue-table">
  <thead><tr><th>Territory</th><th>Scheme operator</th><th>TSL type</th><th>TSL location</th></tr></thead>
  <tbody>${pointers
    .map(
      (pointer) =>
        `<tr><td><code>${escape(pointer.schemeTerritory)}</code></td><td>${escape(pointer.schemeOperatorNames.join(" / "))}</td><td><code>${escape(pointer.tslType.split("/").pop() ?? pointer.tslType)}</code></td><td><code>${escape(pointer.location)}</code></td></tr>`,
    )
    .join("")}</tbody>
</table>`;
}
