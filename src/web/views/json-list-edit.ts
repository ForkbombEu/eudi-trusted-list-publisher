import { jsonListEditFields, type JsonListEditData } from "../../core/authoring/json-list-edit.js";
import { pageHero, pageSection, panelHead } from "./layout.js";

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function jsonListEditHtml(
  listKey: string,
  data: JsonListEditData,
  error?: string,
  values: Record<string, string> = {},
): string {
  const fields = jsonListEditFields(data.document);
  return `${pageHero({ title: "Edit Trusted List", description: "<p>Edit published metadata and publish a new immutable version. Entity identities, service identities, status and history are not changed here.</p>" })}
${pageSection(`${error ? `<div class="notice notice-error">${escape(error)}</div>` : ""}
<form method="post" action="/admin/lists/${encodeURIComponent(listKey)}/edit" class="onboarding-form">
<input type="hidden" name="expectedSequence" value="${data.sequenceNumber}">
<div class="card">${panelHead("<h2>Published metadata</h2>")}
${fields.map((field, index) => `<div class="form-group"><label for="edit-${index}">${escape(field.label)}</label><input type="text" id="edit-${index}" name="${escape(field.name)}" value="${escape(values[field.name] ?? field.value)}"></div>`).join("")}
</div><button type="submit" class="btn btn-primary">Publish edited version</button>
<a href="/admin/lists">Cancel</a></form>`)}`;
}
