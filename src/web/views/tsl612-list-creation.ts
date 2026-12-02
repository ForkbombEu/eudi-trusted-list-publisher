/**
 * The Create XML Trusted List form.
 *
 * It reuses the onboarding form shell. The fields it adds over the TS 119 602
 * form are the ones a TS 119 612 list cannot be published without: the national
 * scheme-rules URI and the pointer material for the EU LOTL — a Member State
 * list that does not point at the LOTL is not a Member State list. The stable
 * XML distribution URL may be entered explicitly or derived from the deployed
 * origin and the list's stable latest route.
 */
import { familyChip } from "./colors.js";
import { pageHero, pageSection, panelHead } from "./layout.js";
import { TSL_PROFILE_REGISTRY } from "../../core/tsl612/registry.js";
import { xmlDefects } from "../../core/tsl612/defects.js";
import { stageLabel } from "./broken-list.js";
import { deriveListKeyFromParts } from "../../core/authoring/list-creation.js";

function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface CreateTrustedListFormValues {
  [field: string]: string | string[] | undefined;
}

export interface CreateTrustedListFormOptions {
  readonly error?: string;
  readonly notice?: string;
  readonly canGenerateMaterial?: boolean;
}

function field(
  name: string,
  label: string,
  values: CreateTrustedListFormValues,
  options: {
    required?: boolean;
    help?: string;
    placeholder?: string;
    rows?: number;
    maxlength?: number;
    pattern?: string;
  } = {},
): string {
  const raw = values[name];
  const value = escape(typeof raw === "string" ? raw : "");
  const required = options.required ? " required" : "";
  const mark = options.required ? " *" : "";
  const help = options.help ? `<p class="field-help">${options.help}</p>` : "";
  const maxlength =
    options.maxlength === undefined ? "" : ` maxlength="${options.maxlength}"`;
  const pattern = options.pattern
    ? ` pattern="${escape(options.pattern)}"`
    : "";
  const control =
    options.rows && options.rows > 1
      ? `<textarea id="${name}" name="${name}" rows="${options.rows}"${required} placeholder="${escape(options.placeholder ?? "")}">${value}</textarea>`
      : `<input type="text" id="${name}" name="${name}" value="${value}"${required}${maxlength}${pattern} placeholder="${escape(options.placeholder ?? "")}">`;
  return `
    <div class="form-group">
      <label for="${name}">${escape(label)}${mark}</label>
      ${control}
      ${help}
    </div>`;
}

/**
 * One checkbox per TS 119 612 defect, read from the canonical catalogue. The
 * form never carries its own list of defects: a defect the XML engine cannot
 * perform must not be offerable.
 */
function defectOptions(selected: readonly string[]): string {
  return xmlDefects()
    .map(
      (defect) => `
      <label class="tl-broken-option">
        <input type="checkbox" name="defects" value="${escape(defect.id)}"${
          selected.includes(defect.id) ? " checked" : ""
        }>
        <span><strong>${escape(defect.label)}</strong>
        <span class="field-help">${escape(defect.description)}</span>
        <span class="field-help">Applied ${escape(stageLabel(defect.stage))}.
        ${escape(defect.normativeReference)}</span></span>
      </label>`,
    )
    .join("");
}

export function createTrustedListFormHtml(
  values?: CreateTrustedListFormValues,
  options: CreateTrustedListFormOptions = {},
): string {
  const v = values ?? {};
  const rawDefects = v["defects"];
  const selectedDefects = Array.isArray(rawDefects)
    ? rawDefects
    : typeof rawDefects === "string"
      ? [rawDefects]
      : [];
  const territory =
    typeof v["schemeTerritory"] === "string" ? v["schemeTerritory"] : "";
  const operator =
    typeof v["schemeOperatorName"] === "string" ? v["schemeOperatorName"] : "";
  const derivedKey =
    territory && operator ? deriveListKeyFromParts(territory, operator) : null;
  const selectedProfiles = Array.isArray(v["allowedServiceProfiles"])
    ? (v["allowedServiceProfiles"] as string[])
    : typeof v["allowedServiceProfiles"] === "string"
      ? [v["allowedServiceProfiles"]]
      : [];

  const profileChecks = Object.values(TSL_PROFILE_REGISTRY)
    .map(
      (profile) => `
      <div class="settings-row">
        <input type="checkbox" id="profile-${escape(profile.family)}" name="allowedServiceProfiles" value="${escape(profile.family)}"${selectedProfiles.includes(profile.family) ? " checked" : ""}>
        <div>
          <label for="profile-${escape(profile.family)}">${familyChip(profile.family)}</label>
          <p class="field-help">Service type <code>${escape(profile.serviceTypeIdentifier)}</code>; published as <code>${escape(profile.initialStatus.split("/").pop() ?? "")}</code> and ended as <code>${escape(profile.endStatus.split("/").pop() ?? "")}</code>.</p>
        </div>
      </div>`,
    )
    .join("");

  const hero = pageHero({
    title: "Create XML Trusted List",
    description: `<p>Declare a national ETSI TS 119 612 Trusted List and
publish its first, empty version. The list becomes selectable on the onboarding
forms of every service profile it accepts, and version 1 is signed as XAdES-B-B
and assessed by the Trust Inspector immediately.</p>`,
  });

  return `
${hero}
${pageSection(`
${options.error ? `<div class="notice notice-error">${escape(options.error)}</div>` : ""}
${options.notice ? `<div class="notice notice-info">${escape(options.notice)}</div>` : ""}

<form method="post" action="/admin/trusted-lists/create" class="onboarding-form">

  <div class="card">${panelHead("<h2>List</h2>")}
    <h3>Service profiles accepted</h3>
    <p class="field-help">One XML Trusted List may accept EAA, QEAA or both.
    Only the profiles chosen here appear on the onboarding forms for this list.</p>
    ${profileChecks}
    ${field("schemeName", "Trusted List Name", v, {
      required: true,
      help: "Published as <code>SchemeName</code>, prefixed with the Scheme Territory automatically.",
    })}
    ${field("schemeTerritory", "Scheme Territory", v, {
      required: true,
      placeholder: "IT",
      maxlength: 2,
      pattern: "[A-Za-z]{2}",
      help: "The responsible EU Member State, as a two-character ISO 3166-1 alpha-2 code. Use <code>EL</code> for Greece, not <code>GR</code>. Not <code>EU</code>: a Member State list states its own territory. The signing certificate's subject country (C) must equal this.",
    })}
  </div>

  <div class="card">${panelHead("<h2>Scheme operator</h2>")}
    ${field("schemeOperatorName", "Scheme operator name", v, {
      required: true,
      help: "Published as <code>SchemeOperatorName</code>. The signing certificate's subject organisation (O) must equal this exactly.",
    })}
    ${derivedKey ? `<p><strong>List key:</strong> <code>${escape(derivedKey)}</code> <span class="field-help">Derived from the territory and operator name.</span></p>` : ""}
    ${field("schemeOperatorStreet", "Street address", v, { required: true })}
    ${field("schemeOperatorLocality", "Locality", v, { required: true })}
    ${field("schemeOperatorPostalCode", "Postal code", v, {})}
    ${field("schemeOperatorCountry", "Country code", v, {
      required: true,
      placeholder: "IT",
      maxlength: 2,
      pattern: "[A-Za-z]{2}",
      help: "Two-character ISO 3166-1 alpha-2 code of the scheme operator's postal address. Use <code>UK</code> for the United Kingdom and <code>EL</code> for Greece. A country name is not a code.",
    })}
    ${field("schemeOperatorEmail", "Email", v, { required: true })}
    ${field("schemeOperatorWebsite", "Website", v, {
      required: true,
      placeholder: "https://",
    })}
    ${field("schemeOperatorTelephone", "Telephone", v, {
      help: "Optional. Published as a <code>tel:</code> URI.",
    })}
  </div>

  <div class="card">${panelHead("<h2>Scheme URIs</h2>")}
    ${field("schemeInformationUri", "Scheme information URL", v, {
      required: true,
      placeholder: "https://",
    })}
    ${field("nationalSchemeRulesUri", "National scheme rules URL", v, {
      required: true,
      placeholder: "https://",
      help: "Published beside the two ETSI rules URIs, which are added automatically: <code>.../schemerules/EUcommon</code> and <code>.../schemerules/&lt;CC&gt;</code>.",
    })}
    ${field("policyUri", "Policy or legal notice URL", v, {
      required: true,
      placeholder: "https://",
    })}
    ${field("distributionPointUri", "Stable XML distribution URL", v, {
      placeholder: "https://example.eu/lists/list-key/latest/trusted-list.xml",
      help: "Optional. Leave blank to use the deployed site URL plus <code>/lists/&lt;list-key&gt;/latest/trusted-list.xml</code>. An explicit URL is preserved. The result is stated in <code>DistributionPoints</code>.",
    })}
  </div>

  <div class="card">${panelHead("<h2>Pointer to the EU LOTL</h2>")}
    <p class="field-help">Every EU Member State Trusted List points at the EU
    List of Trusted Lists. The Trust Inspector checks that the declared scheme
    operator matches the pointer certificates, so these two fields must
    describe the same list.</p>
    ${field("lotlSchemeOperatorNames", "LOTL scheme operator names", v, {
      required: true,
      rows: 2,
      help: "One name per line, as the pointed-to list states it.",
    })}
    ${field("lotlCertificatesBase64Der", "LOTL signing certificates", v, {
      required: true,
      rows: 6,
      help: "One Base64 DER certificate per line, with no PEM armour.",
    })}
  </div>

  <div class="card">${panelHead("<h2>Signing Material</h2>")}
    <p class="field-help">Server-side paths to the list's signing key and
    certificate. The private key is read by the publisher and never uploaded
    through this form.</p>
    ${
      options.canGenerateMaterial
        ? `<p><button type="submit" class="btn btn-outline btn-md"
      formaction="/admin/trusted-lists/generate-signing-material" formmethod="post"
      formnovalidate>Generate key and certificate</button></p>
    <p class="field-help">Uses the Scheme operator name and Scheme territory
      already entered above, and fills the paths below with an EC P-256 key and a
      one-year self-signed certificate carrying the <code>tslSigning</code>
      extended key usage. No private key is shown, and existing signing material
      is never overwritten.</p>`
        : `<p class="field-help">Server-side generation is unavailable:
      <code>TLP_CERTIFICATES_DIR</code> is not configured.</p>`
    }
    ${field("keyFile", "Private Key File", v, { required: true })}
    ${field("certFile", "Certificate File", v, {
      required: true,
      help: `The certificate must meet the TS 119 612 Scheme Operator profile,
        or the Inspector reports a signer subject mismatch: subject organisation
        (<code>O</code>) exactly the Scheme operator name above, subject country
        (<code>C</code>) the Scheme territory,
        <code>basicConstraints CA:FALSE</code>, a SubjectKeyIdentifier, and a key
        usage limited to <code>digitalSignature</code> and/or
        <code>contentCommitment</code>.`,
    })}
  </div>

  <div class="card">${panelHead("<h2>Intentionally broken test fixture</h2>")}
    <p class="field-help">Leave every box clear for a healthy Trusted List.
    Select one defect to publish a list that is deliberately non-conformant in
    exactly one way, or several to combine them. The list is always compiled
    healthy first and then mutated, so a broken fixture is a stated delta from a
    known-good baseline. <strong>A failing Trust Inspector verdict on such a
    list is the expected outcome, not a publication error.</strong></p>
    <div class="tl-broken-options">${defectOptions(selectedDefects)}</div>
  </div>

  <div class="form-actions">
    <button type="submit" class="btn btn-primary btn-md">Create Trusted List</button>
  </div>
</form>
`)}`;
}
