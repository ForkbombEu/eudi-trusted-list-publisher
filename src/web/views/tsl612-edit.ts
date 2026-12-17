import { tslEditFields, type TslEditDocument } from "../../core/tsl612/edit.js";
import { pageHero, pageSection } from "./layout.js";
import { failureDetailsHtml } from "./failure-details.js";
import type { InspectorSummary } from "../../core/inspector/inspector.js";

function escape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface TslEditPageInput {
  readonly listKey: string;
  readonly sequenceNumber: number;
  readonly edit: TslEditDocument;
  readonly fields?: Record<string, string>;
  readonly error?: string;
  readonly findings?: readonly string[];
  readonly inspector?: InspectorSummary;
}

export function tslEditHtml(input: TslEditPageInput): string {
  const failure = input.error
    ? `<div class="notice notice-warning">${escape(input.error)}</div>${failureDetailsHtml({ ...(input.findings ? { findings: input.findings } : {}), ...(input.inspector ? { inspector: input.inspector } : {}) })}`
    : "";
  const controls = tslEditFields(input.edit)
    .map((field, index) => {
      const value = input.fields?.[field.name] ?? field.value;
      const id = `xml-edit-${index}`;
      const control = field.multiline
        ? `<textarea id="${id}" name="${escape(field.name)}" rows="3">${escape(value)}</textarea><p class="field-help">${field.name.endsWith(".certificatesBase64Der") ? "One Base64 DER X.509 certificate per line, without PEM headers." : "One value per line."}</p>`
        : `<input type="text" id="${id}" name="${escape(field.name)}" value="${escape(value)}">`;
      return `<div class="form-group"><label for="${id}">${escape(field.label)}</label>${control}</div>`;
    })
    .join("\n");
  return `${pageHero({ title: `Edit ${input.listKey}` })}${pageSection(`${failure}<p>Editing version ${input.sequenceNumber}. Saving publishes a new immutable version. The LOTL pointer identifies the list and signing certificates that wallets will use to authenticate it. Service identities, certificates, status and history can only be changed through their lifecycle actions.</p><form class="onboarding-form" method="post" action="/admin/lists/${encodeURIComponent(input.listKey)}/edit"><input type="hidden" name="expectedSequence" value="${input.sequenceNumber}">${controls}<button class="btn btn-primary" type="submit">Publish changes</button> <a href="/admin/lists">Cancel</a></form>`, { intro: { title: "Trusted List details" } })}`;
}
