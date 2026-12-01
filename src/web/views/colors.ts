import {
  LIST_FAMILIES,
  type FamilyKey,
} from "../../core/authoring/list-family-catalogue.js";
import type { HeroFact } from "./layout.js";

/**
 * Colour coding for Trusted List Families and for individual Trusted Lists.
 *
 * A family always renders in the same colour because the families of both
 * standards are a closed set. Individual list keys come from the deployment's signing
 * configuration, so their colour is derived deterministically from the key:
 * the same list key always maps to the same swatch on every page.
 *
 * The colours themselves live in `app.css`; this module only decides which
 * class name a family or list key gets.
 */

/** Number of list swatches defined in app.css as `.chip-list--0 … --7`. */
export const LIST_SWATCH_COUNT = 8;

const FAMILY_SLUGS: Readonly<Record<FamilyKey, string>> = Object.freeze({
  "pid-providers": "pid",
  "wallet-providers": "wallet",
  "wrpac-providers": "wrpac",
  "wrprc-providers": "wrprc",
  "pub-eaa-providers": "pubeaa",
  "eaa-providers": "eaa",
  "qeaa-providers": "qeaa",
  registrars: "registrar",
});

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Stable, non-cryptographic hash. Only used to pick a swatch. */
function listSwatchIndex(listKey: string): number {
  let hash = 0;
  for (let i = 0; i < listKey.length; i++) {
    hash = (hash * 31 + listKey.charCodeAt(i)) >>> 0;
  }
  return hash % LIST_SWATCH_COUNT;
}

export function familyColorClass(family: string): string {
  const slug = FAMILY_SLUGS[family as FamilyKey];
  return slug ? `chip-family--${slug}` : "chip-family--unknown";
}

export function listColorClass(listKey: string): string {
  return `chip-list--${listSwatchIndex(listKey)}`;
}

export function familyLabel(family: string): string {
  return (
    LIST_FAMILIES.find((candidate) => candidate.key === family)?.label ?? family
  );
}

/** Colour-coded chip naming a Trusted List Family. */
export function familyChip(family: string, label?: string): string {
  return `<span class="chip chip-family ${familyColorClass(family)}">${escape(
    label ?? familyLabel(family),
  )}</span>`;
}

/** Family slug used by the plain list-name colour, or `unknown` when absent. */
export function listNameColorClass(
  family: string | readonly string[] | undefined,
): string {
  /*
    An XML list can accept more than one profile. Its first family gives the
    plain name its colour; the row keeps showing every family chip.
  */
  const first = typeof family === "string" ? family : family?.[0];
  const slug = first ? FAMILY_SLUGS[first as FamilyKey] : undefined;
  return slug ? `list-name--${slug}` : "list-name--unknown";
}

/**
 * A single Trusted List named as plain text in its family's colour. A list key
 * is an identifier, not code, so it is set in Inter with the data features.
 *
 * The Catalogue already shows the family as a filled chip on the same row, so
 * a second filled chip for the list key would read as a badge inside a badge.
 */
export function listPlainName(
  listKey: string,
  family?: string | readonly string[],
): string {
  return `<span class="list-name ${listNameColorClass(family)}">${escape(
    listKey,
  )}</span>`;
}

/** Colour-coded chip naming a single Trusted List, shown by its list key. */
export function listChip(listKey: string): string {
  return `<span class="chip chip-list ${listColorClass(listKey)}">${escape(
    listKey,
  )}</span>`;
}

/** The two standards this publisher produces, by their ETSI number. */
export type ListStandard = "TS 119 602" | "TS 119 612";

const ARTIFACT_FORMATS: Readonly<Record<ListStandard, string>> = Object.freeze({
  "TS 119 602": "JSON / JAdES-B-B",
  "TS 119 612": "XML / XAdES-B-B",
});

function standardChip(standard: ListStandard): string {
  return `<span class="chip chip-standard">ETSI ${standard}</span>`;
}

function formatChip(standard: ListStandard): string {
  return `<span class="chip chip-format">${ARTIFACT_FORMATS[standard]}</span>`;
}

/** The standard and its artifact format as one chip group, for a single fact. */
export function standardChips(standard: ListStandard): string {
  return `<span class="chip-group">${standardChip(standard)}${formatChip(standard)}</span>`;
}

/**
 * The hero fact strip of a list, version or form page: its families, its
 * standard and its artifact format. The caller states the standard, so no page
 * infers a format from a family name.
 */
export function listFacts(
  standard: ListStandard,
  families: readonly string[] = [],
): HeroFact[] {
  const facts: HeroFact[] = [];
  if (families.length > 0) {
    facts.push({
      term: families.length > 1 ? "Families" : "Family",
      detail: `<span class="chip-group">${families
        .map((family) => familyChip(family))
        .join("")}</span>`,
    });
  }
  facts.push(
    { term: "Standard", detail: standardChip(standard) },
    { term: "Format", detail: formatChip(standard) },
  );
  return facts;
}
