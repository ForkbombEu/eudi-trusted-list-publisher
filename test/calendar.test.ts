import { describe, expect, it } from "vitest";
import { addUtcCalendarMonths } from "../src/core/model/calendar.js";
import { compileForProfile } from "../src/core/compile/compile.js";
import { compileTrustedList } from "../src/core/tsl612/compile.js";
import type { TrustedListInput } from "../src/core/tsl612/model.js";
import {
  EU_LOTL_LOCATION,
  EU_LOTL_SCHEME_RULES,
  EU_LOTL_TSL_TYPE,
  TSL_MEDIA_TYPE,
} from "../src/core/tsl612/constants.js";
import type { AuthoringInput } from "../src/core/model/authoring.js";

const plusSix = (iso: string): string =>
  addUtcCalendarMonths(new Date(iso), 6).toISOString();

describe("six calendar months in UTC", () => {
  it.each([
    ["2026-03-15T10:20:30.000Z", "2026-09-15T10:20:30.000Z"],
    ["2026-01-31T00:00:00.000Z", "2026-07-31T00:00:00.000Z"],
    ["2026-03-31T23:59:59.000Z", "2026-09-30T23:59:59.000Z"],
    ["2026-08-30T12:00:00.000Z", "2027-02-28T12:00:00.000Z"],
    ["2026-08-31T00:00:00.000Z", "2027-02-28T00:00:00.000Z"],
    ["2027-08-30T12:00:00.000Z", "2028-02-29T12:00:00.000Z"],
    ["2027-08-31T00:00:00.000Z", "2028-02-29T00:00:00.000Z"],
    ["2028-02-29T08:00:00.000Z", "2028-08-29T08:00:00.000Z"],
    ["2027-02-28T08:00:00.000Z", "2027-08-28T08:00:00.000Z"],
    ["2026-12-31T00:00:00.000Z", "2027-06-30T00:00:00.000Z"],
    ["2026-07-30T09:00:00.123Z", "2027-01-30T09:00:00.123Z"],
  ])("%s + 6 months is %s", (issue, expected) => {
    expect(plusSix(issue)).toBe(expected);
  });

  it("never rolls a month-end into the following month", () => {
    /* setUTCMonth would give 2027-03-03 here. */
    expect(plusSix("2026-08-31T00:00:00.000Z")).not.toMatch(/^2027-03/);
  });
});

function walletInput(issue: string, nextUpdate: string): AuthoringInput {
  return {
    schemeOperator: {
      name: [{ lang: "en", value: "Test" }],
      postalAddress: [
        { lang: "en", StreetAddress: "1 Scheme Street", Country: "IT" },
      ],
      electronicAddress: [
        { lang: "en", uriValue: "mailto:scheme@example.test" },
        { lang: "en", uriValue: "https://scheme.example.test" },
      ],
    },
    scheme: {
      schemeName: [{ lang: "en", value: "Test List" }],
      schemeTerritory: "EU",
      distributionPoints: ["https://scheme.example.test/latest"],
    },
    listIssueDateTime: issue,
    nextUpdate,
    loTESequenceNumber: 1,
    entities: [],
  };
}

function tslInput(issue: string, nextUpdate: string): TrustedListInput {
  const certificate = Buffer.from("certificate-der-bytes").toString("base64");
  return {
    schemeInformation: {
      sequenceNumber: 1,
      schemeTerritory: "IT",
      schemeOperatorName: "Window Test Operator",
      schemeOperatorAddress: {
        streetAddress: "Via Roma 1",
        locality: "Roma",
        countryName: "IT",
      },
      schemeOperatorElectronicAddress: {
        email: "operator@example.it",
        website: "https://example.it",
      },
      schemeName: "IT:Window Test Operator",
      schemeInformationUri: "https://example.it/scheme",
      nationalSchemeRulesUri: "https://example.it/rules",
      policyOrLegalNoticeUri: "https://example.it/policy",
      distributionPointUri: "https://example.it/list.xml",
      listIssueDateTime: issue,
      nextUpdate,
      lotlPointer: {
        location: EU_LOTL_LOCATION,
        certificatesBase64Der: [certificate],
        schemeOperatorNames: ["European Commission"],
        schemeTypeCommunityRules: EU_LOTL_SCHEME_RULES,
        schemeTerritory: "EU",
        tslType: EU_LOTL_TSL_TYPE,
        mimeType: TSL_MEDIA_TYPE,
      },
    },
  };
}

describe("both compilers validate the same calendar window", () => {
  const issue = "2026-08-31T00:00:00Z";
  it.each([
    ["2027-02-28T00:00:00Z", true],
    ["2027-02-28T00:00:01Z", false],
    ["2027-03-01T00:00:00Z", false],
  ])("issue %s → NextUpdate %s accepted: %s", (nextUpdate, accepted) => {
    const json = () =>
      compileForProfile("wallet-providers", walletInput(issue, nextUpdate));
    const xml = () => compileTrustedList(tslInput(issue, nextUpdate));
    if (accepted) {
      expect(json).not.toThrow();
      expect(xml).not.toThrow();
    } else {
      expect(json).toThrow(/within 6 months/);
      expect(xml).toThrow(/at most 6 months/);
    }
  });
});
