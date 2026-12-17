import type { LoTEDocument } from "../model/types.js";

export interface JsonListEditData {
  sequenceNumber: number;
  document: LoTEDocument;
}

export interface JsonEditField {
  name: string;
  label: string;
  value: string;
}

/** Only metadata with no role in list, entity or service identity is editable. */
export function jsonListEditFields(document: LoTEDocument): JsonEditField[] {
  const fields: JsonEditField[] = [];
  const visit = (value: unknown, path: (string | number)[], label: string): void => {
    if (typeof value === "string") {
      fields.push({ name: `field.${path.join(".")}`, label, value });
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, index], `${label} ${index + 1}`));
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        visit(item, [...path, key], `${label} / ${key}`);
      }
    }
  };
  const info = document.LoTE.ListAndSchemeInformation;
  for (const key of ["SchemeName", "SchemeOperatorAddress", "SchemeInformationURI", "PolicyOrLegalNotice"] as const) {
    if (info[key] !== undefined) visit(info[key], ["LoTE", "ListAndSchemeInformation", key], `Scheme / ${key}`);
  }
  for (const [entityIndex, entity] of (document.LoTE.TrustedEntitiesList ?? []).entries()) {
    const entityPath = ["LoTE", "TrustedEntitiesList", entityIndex];
    for (const key of ["TEAddress", "TEInformationURI"] as const) {
      visit(entity.TrustedEntityInformation[key], [...entityPath, "TrustedEntityInformation", key], `Entity ${entityIndex + 1} / ${key}`);
    }
    for (const [serviceIndex, service] of entity.TrustedEntityServices.entries()) {
      for (const key of ["ServiceName", "ServiceSupplyPoints"] as const) {
        const value = service.ServiceInformation[key];
        if (value !== undefined) visit(value, [...entityPath, "TrustedEntityServices", serviceIndex, "ServiceInformation", key], `Entity ${entityIndex + 1} / service ${serviceIndex + 1} / ${key}`);
      }
    }
  }
  return fields;
}

export function applyJsonListEdit(document: LoTEDocument, values: Record<string, string>): LoTEDocument {
  const updated = structuredClone(document);
  const fields = jsonListEditFields(updated);
  const allowed = new Set(fields.map((field) => field.name));
  for (const key of Object.keys(values)) {
    if (key.startsWith("field.") && !allowed.has(key))
      throw new Error("The requested field is not editable.");
  }
  for (const field of fields) {
    const value = values[field.name];
    if (value === undefined) continue;
    const path = field.name.slice("field.".length).split(".");
    let target: unknown = updated;
    for (const part of path.slice(0, -1)) {
      if (!target || typeof target !== "object") throw new Error("Invalid edit path.");
      target = (target as Record<string, unknown>)[part];
    }
    if (!target || typeof target !== "object") throw new Error("Invalid edit path.");
    (target as Record<string, unknown>)[path[path.length - 1]!] = value;
  }
  return updated;
}
