/**
 * The country-code policy shared by TS 119 602 and TS 119 612.
 *
 * Both standards define a country-code field ("CC") the same way in their
 * clause 6.1.5 and 5.1.5 respectively:
 *
 *   a) ISO 3166-1 Alpha 2 codes, with three defined substitutions:
 *      1) the United Kingdom is "UK", not "GB";
 *      2) Greece is "EL", not "GR";
 *      3) an EU/European Commission scoped field uses "EU";
 *   b) commonly used regional extensions (for example "AP" for Asia Pacific);
 *   c) another recognised multi-state grouping identifier (for example "GCC").
 *
 * The postal-address fields are narrower than the full clause: TS 119 612
 * clause 5.3.5.1 (and 5.4.3.1 by reference) and TS 119 602 clause 6.3.5.1 (and
 * 6.5.3.1 by reference) require "a two-character code in accordance with clause
 * 5.1.5 (a)" / "6.1.5 (a)". The (b) and (c) identifiers are longer grouping
 * names for other scopes, so the default set here is the (a) set only and the
 * grouping allowance is a separate, explicit opt-in.
 *
 * Values are compared exactly as published. Callers that accept a value from a
 * human may call `canonicalizeCountryCode` first — trimming and upper-casing
 * only. That is an explicit input normalisation, applied at the input boundary.
 * It never maps a country name such as "Italy" to a code; guessing from free
 * text before signing is forbidden. Validators that see signed or configured
 * bytes call `countryCodeError` without normalising.
 */

/**
 * ISO 3166-1 alpha-2 codes. GB and GR are present because they are assigned ISO
 * codes; both standards require UK and EL instead, so they are removed from the
 * accepted set rather than from ISO itself.
 */
export const ISO_3166_ALPHA2: readonly string[] = Object.freeze([
  "AD",
  "AE",
  "AF",
  "AG",
  "AI",
  "AL",
  "AM",
  "AO",
  "AQ",
  "AR",
  "AS",
  "AT",
  "AU",
  "AW",
  "AX",
  "AZ",
  "BA",
  "BB",
  "BD",
  "BE",
  "BF",
  "BG",
  "BH",
  "BI",
  "BJ",
  "BL",
  "BM",
  "BN",
  "BO",
  "BQ",
  "BR",
  "BS",
  "BT",
  "BV",
  "BW",
  "BY",
  "BZ",
  "CA",
  "CC",
  "CD",
  "CF",
  "CG",
  "CH",
  "CI",
  "CK",
  "CL",
  "CM",
  "CN",
  "CO",
  "CR",
  "CU",
  "CV",
  "CW",
  "CX",
  "CY",
  "CZ",
  "DE",
  "DJ",
  "DK",
  "DM",
  "DO",
  "DZ",
  "EC",
  "EE",
  "EG",
  "EH",
  "ER",
  "ES",
  "ET",
  "FI",
  "FJ",
  "FK",
  "FM",
  "FO",
  "FR",
  "GA",
  "GB",
  "GD",
  "GE",
  "GF",
  "GG",
  "GH",
  "GI",
  "GL",
  "GM",
  "GN",
  "GP",
  "GQ",
  "GR",
  "GS",
  "GT",
  "GU",
  "GW",
  "GY",
  "HK",
  "HM",
  "HN",
  "HR",
  "HT",
  "HU",
  "ID",
  "IE",
  "IL",
  "IM",
  "IN",
  "IO",
  "IQ",
  "IR",
  "IS",
  "IT",
  "JE",
  "JM",
  "JO",
  "JP",
  "KE",
  "KG",
  "KH",
  "KI",
  "KM",
  "KN",
  "KP",
  "KR",
  "KW",
  "KY",
  "KZ",
  "LA",
  "LB",
  "LC",
  "LI",
  "LK",
  "LR",
  "LS",
  "LT",
  "LU",
  "LV",
  "LY",
  "MA",
  "MC",
  "MD",
  "ME",
  "MF",
  "MG",
  "MH",
  "MK",
  "ML",
  "MM",
  "MN",
  "MO",
  "MP",
  "MQ",
  "MR",
  "MS",
  "MT",
  "MU",
  "MV",
  "MW",
  "MX",
  "MY",
  "MZ",
  "NA",
  "NC",
  "NE",
  "NF",
  "NG",
  "NI",
  "NL",
  "NO",
  "NP",
  "NR",
  "NU",
  "NZ",
  "OM",
  "PA",
  "PE",
  "PF",
  "PG",
  "PH",
  "PK",
  "PL",
  "PM",
  "PN",
  "PR",
  "PS",
  "PT",
  "PW",
  "PY",
  "QA",
  "RE",
  "RO",
  "RS",
  "RU",
  "RW",
  "SA",
  "SB",
  "SC",
  "SD",
  "SE",
  "SG",
  "SH",
  "SI",
  "SJ",
  "SK",
  "SL",
  "SM",
  "SN",
  "SO",
  "SR",
  "SS",
  "ST",
  "SV",
  "SX",
  "SY",
  "SZ",
  "TC",
  "TD",
  "TF",
  "TG",
  "TH",
  "TJ",
  "TK",
  "TL",
  "TM",
  "TN",
  "TO",
  "TR",
  "TT",
  "TV",
  "TW",
  "TZ",
  "UA",
  "UG",
  "UM",
  "US",
  "UY",
  "UZ",
  "VA",
  "VC",
  "VE",
  "VG",
  "VI",
  "VN",
  "VU",
  "WF",
  "WS",
  "YE",
  "YT",
  "ZA",
  "ZM",
  "ZW",
]);

/**
 * The codes accepted by a clause 5.1.5(a) / 6.1.5(a) country-code field:
 * ISO 3166-1 alpha-2 with the UK/EL substitutions, plus EU.
 */
export const COUNTRY_CODES: readonly string[] = Object.freeze(
  [
    ...ISO_3166_ALPHA2.filter((code) => code !== "GB" && code !== "GR"),
    "UK",
    "EL",
    "EU",
  ].sort(),
);

const COUNTRY_CODE_SET = new Set(COUNTRY_CODES);

/** Trims and upper-cases a value a human selected. It never maps names to codes. */
export function canonicalizeCountryCode(value: string): string {
  return value.trim().toUpperCase();
}

/** True when the value is exactly an accepted country code (uppercase, no spaces). */
export function isCountryCode(value: string): boolean {
  return COUNTRY_CODE_SET.has(value);
}

/**
 * Clause 6.1.5(b)/(c) / 5.1.5(b)/(c): a regional extension or a recognised
 * multi-state grouping identifier, such as AP, ASIA, GCC or ASEAN. This is an
 * explicit opt-in for fields whose scope is a group of states; postal-address
 * fields must not use it.
 */
export function isCountryGroupingCode(value: string): boolean {
  return /^[A-Z]{2,8}$/.test(value) && !COUNTRY_CODE_SET.has(value);
}

/** True when the value is a country code or an explicit grouping identifier. */
export function isCountryOrGroupingCode(value: string): boolean {
  return isCountryCode(value) || isCountryGroupingCode(value);
}

/**
 * Why `value` is not acceptable in a postal-address country-code field, or null.
 *
 * `field` is both the caller's field name and the message's subject, so a
 * refusal names what it refused. The value is checked as given: callers that
 * accept human input canonicalize first only when they mean to.
 */
export function countryCodeError(
  field: string,
  value: string | undefined,
): string | null {
  if (value === undefined || value === "") return `${field} is required.`;
  if (value !== value.trim())
    return `${field} must not carry leading or trailing whitespace.`;
  if (
    value.length > 2 &&
    /^[A-Za-z][A-Za-z .'’-]*$/.test(value) &&
    !COUNTRY_CODE_SET.has(value)
  )
    return `${field} '${value}' is a country name, not a two-character country code (ISO 3166-1 alpha-2, with 'UK' for the United Kingdom, 'EL' for Greece and 'EU' for Union-scoped values).`;
  if (value !== value.toUpperCase())
    return `${field} must be uppercase; '${value}' is not.`;
  if (value === "GB")
    return `${field} must use 'UK' for the United Kingdom, not 'GB' (TS 119 612 clause 5.1.5(a)(1); TS 119 602 clause 6.1.5(a)(1)).`;
  if (value === "GR")
    return `${field} must use 'EL' for Greece, not 'GR' (TS 119 612 clause 5.1.5(a)(2); TS 119 602 clause 6.1.5(a)(2)).`;
  if (!/^[A-Z]{2}$/.test(value))
    return `${field} must be a two-character country code as the postal-address clause requires; '${value}' is not one.`;
  if (!COUNTRY_CODE_SET.has(value))
    return `${field} '${value}' is not an ISO 3166-1 alpha-2 code allowed by TS 119 612 clause 5.1.5(a) / TS 119 602 clause 6.1.5(a).`;
  return null;
}
