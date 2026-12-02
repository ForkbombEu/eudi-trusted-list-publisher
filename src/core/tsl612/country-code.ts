/**
 * TS 119 612-specific country-code policy.
 *
 * The general country-code set and its messages live in the profile-neutral
 * `src/core/model/country-code.ts`; this module adds the two rules TS 119 612
 * needs on top of it:
 *
 * - `SchemeTerritory` must be an EU Member State, and clause 5.1.5(a)(2) spells
 *   Greece "EL" while the TS 119 602-facing `EU_MEMBER_STATE_CODES` uses ISO's
 *   "GR";
 * - the compiler and the final preflight need the list's country-code problems
 *   as `{path, message}` pairs, so a refusal names the field it refused.
 */
import { countryCodeError } from "../model/country-code.js";
import { EU_MEMBER_STATE_CODES } from "../model/lexical.js";
import type { TslPostalAddress, TrustedListInput } from "./model.js";

/** The EU Member States as TS 119 612 clause 5.1.5(a)(2) spells them. */
export const TSL_EU_MEMBER_STATE_CODES: readonly string[] = Object.freeze(
  EU_MEMBER_STATE_CODES.map((code) => (code === "GR" ? "EL" : code)),
);

const TSL_EU_MEMBER_STATE_SET = new Set(TSL_EU_MEMBER_STATE_CODES);

/** True when the value is an EU Member State in TS 119 612 spelling. */
export function isTslEuMemberStateCode(value: string): boolean {
  return TSL_EU_MEMBER_STATE_SET.has(value);
}

export interface TslCountryCodeProblem {
  /** The authoring-model path, as the compiler reports it. */
  readonly path: string;
  readonly message: string;
}

/**
 * The scheme-territory rule, shared by creation forms, signing configuration
 * and the authoring preflight. `field` is the refusal's subject.
 */
export function tslSchemeTerritoryProblem(
  value: string,
  field = "schemeTerritory",
): string | null {
  const problem = countryCodeError(field, value);
  if (problem) return problem;
  if (!isTslEuMemberStateCode(value))
    return `SchemeTerritory must be the responsible EU Member State, not '${value}'. An EU Member State list is not published for the Union as a whole.`;
  return null;
}

function postalAddressProblem(
  address: TslPostalAddress,
  path: string,
): TslCountryCodeProblem | null {
  const field = `${path}.countryName`;
  const message = countryCodeError(field, address.countryName);
  return message === null ? null : { path: field, message };
}

/**
 * Every country-code problem in a TS 119 612 authoring input, in the order the
 * compiler meets the fields. Both postal addresses are covered: the scheme
 * operator's and every provider's.
 */
export function tslCountryCodeProblems(
  input: TrustedListInput,
): readonly TslCountryCodeProblem[] {
  const problems: TslCountryCodeProblem[] = [];
  const scheme = input.schemeInformation;

  const territoryPath = "schemeInformation.schemeTerritory";
  const territory = tslSchemeTerritoryProblem(
    scheme.schemeTerritory,
    territoryPath,
  );
  if (territory) problems.push({ path: territoryPath, message: territory });

  const pointerPath = "schemeInformation.lotlPointer.schemeTerritory";
  const pointer = countryCodeError(
    pointerPath,
    scheme.lotlPointer.schemeTerritory,
  );
  if (pointer) problems.push({ path: pointerPath, message: pointer });

  const operator = postalAddressProblem(
    scheme.schemeOperatorAddress,
    "schemeInformation.schemeOperatorAddress",
  );
  if (operator) problems.push(operator);

  (input.providers ?? []).forEach((provider, index) => {
    const address = postalAddressProblem(
      provider.tspAddress,
      `providers[${index}].tspAddress`,
    );
    if (address) problems.push(address);
  });
  return problems;
}
