import { beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TslCompileError,
  compileTrustedList,
} from "../src/core/tsl612/compile.js";
import {
  prepareTrustedListPublication,
  preflightTrustedListCountryCodes,
  publishTrustedList,
} from "../src/core/tsl612/publish.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import { parseTslSubmission } from "../src/core/tsl612/authoring/submission-parser.js";
import {
  defaultLotlPointer,
  parseTrustedListConfigEntry,
  type TrustedListConfigEntry,
} from "../src/core/tsl612/list-config.js";
import { readTrustedList } from "../src/core/tsl612/read.js";
import {
  auditTrustedListCountryCodes,
  buildSuccessorInput,
} from "../src/core/tsl612/country-audit.js";
import { verifyTrustedList } from "../src/core/tsl612/sign.js";
import { mintCertificate } from "../src/core/authoring/defects.js";
import {
  canonicalizeCountryCode,
  countryCodeError,
  isCountryCode,
  isCountryGroupingCode,
} from "../src/core/model/country-code.js";
import {
  EU_LOTL_LOCATION,
  EU_LOTL_SCHEME_RULES,
  EU_LOTL_TSL_TYPE,
  SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
  SVCTYPE_EAA,
  TSL_MEDIA_TYPE,
} from "../src/core/tsl612/constants.js";
import type { TrustedListInput } from "../src/core/tsl612/model.js";

const CERT = Buffer.from("certificate-der-bytes").toString("base64");
const TEST_NOW = new Date("2026-12-02T12:00:00Z");

let signer: { certificatePem: string; privateKeyPem: string };
let provider: { certificatePem: string; privateKeyPem: string };

beforeAll(() => {
  const signerMaterial = mintCertificate({
    commonName: "Country Code Test Signer",
    organisation: "Country Code Test Operator",
    country: "IT",
    trustedListProfile: true,
  });
  const providerMaterial = mintCertificate({
    commonName: "Country Code Test Provider",
    organisation: "Example Provider SpA",
    country: "IT",
  });
  if (signerMaterial === null || providerMaterial === null)
    throw new Error("openssl is required for these tests");
  signer = signerMaterial;
  provider = providerMaterial;
});

function inputWith(
  options: {
    schemeCountry?: string;
    tspCountry?: string;
    sequenceNumber?: number;
    providerStatusTime?: string;
  } = {},
): TrustedListInput {
  return {
    schemeInformation: {
      sequenceNumber: options.sequenceNumber ?? 2,
      schemeTerritory: "IT",
      schemeOperatorName: "Country Code Test Operator",
      schemeOperatorAddress: {
        streetAddress: "Via Roma 1",
        locality: "Roma",
        postalCode: "00100",
        countryName: options.schemeCountry ?? "IT",
      },
      schemeOperatorElectronicAddress: {
        email: "operator@example.it",
        website: "https://example.it",
      },
      schemeName: "IT:Country Code Test Operator",
      schemeInformationUri: "https://example.it/scheme",
      nationalSchemeRulesUri: "https://example.it/rules",
      policyOrLegalNoticeUri: "https://example.it/policy",
      distributionPointUri:
        "https://example.it/lists/it_country_code/latest/trusted-list.xml",
      listIssueDateTime: "2026-09-18T14:03:25Z",
      nextUpdate: "2027-03-18T14:03:25Z",
      lotlPointer: {
        location: EU_LOTL_LOCATION,
        certificatesBase64Der: [CERT],
        schemeOperatorNames: ["European Commission"],
        schemeTypeCommunityRules: EU_LOTL_SCHEME_RULES,
        schemeTerritory: "EU",
        tslType: EU_LOTL_TSL_TYPE,
        mimeType: TSL_MEDIA_TYPE,
      },
    },
    providers: [
      {
        tspName: "Example Provider SpA",
        tspTradeNames: ["VATIT-12345678901"],
        tspAddress: {
          streetAddress: "Via Milano 2",
          locality: "Milano",
          postalCode: "20121",
          countryName: options.tspCountry ?? "IT",
        },
        tspElectronicAddress: {
          email: "info@example.it",
          website: "https://provider.example.it",
        },
        tspInformationUri: "https://provider.example.it/practices",
        services: [
          {
            serviceTypeIdentifier: SVCTYPE_EAA,
            serviceName: "Example EAA Issuance",
            digitalIdentity: { x509CertificateBase64Der: CERT },
            serviceStatus: SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
            statusStartingTime:
              options.providerStatusTime ?? "2026-09-18T14:03:25Z",
          },
        ],
      },
    ],
  };
}

function listConfig(
  overrides: Partial<TrustedListConfigEntry> = {},
): TrustedListConfigEntry {
  return {
    standard: "TS 119 612",
    listKey: "it_country_code",
    schemeOperatorName: "Country Code Test Operator",
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "operator@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: "IT:Country Code Test Operator",
    schemeTerritory: "IT",
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri:
      "https://example.it/lists/it_country_code/latest/trusted-list.xml",
    lotlPointer: defaultLotlPointer([CERT], ["European Commission"]),
    keyFile: "/nonexistent/key.pem",
    certFile: "/nonexistent/cert.pem",
    allowedServiceProfiles: ["eaa-providers"],
    ...overrides,
  };
}

function rawConfig(overrides: Record<string, unknown> = {}) {
  return {
    standard: "TS 119 612",
    listKey: "it_country_code",
    schemeOperatorName: "Country Code Test Operator",
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "operator@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: "IT:Country Code Test Operator",
    schemeTerritory: "IT",
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri:
      "https://example.it/lists/it_country_code/latest/trusted-list.xml",
    lotlPointer: {
      location: EU_LOTL_LOCATION,
      certificatesBase64Der: [CERT],
      schemeOperatorNames: ["European Commission"],
      schemeTypeCommunityRules: EU_LOTL_SCHEME_RULES,
      schemeTerritory: "EU",
      tslType: EU_LOTL_TSL_TYPE,
      mimeType: TSL_MEDIA_TYPE,
    },
    keyFile: "/nonexistent/key.pem",
    certFile: "/nonexistent/cert.pem",
    allowedServiceProfiles: ["eaa-providers"],
    ...overrides,
  };
}

function submission(overrides: Record<string, string> = {}) {
  return {
    listKey: "it_country_code",
    tspName: "Example Provider SpA",
    registrationIdentifier: "12345678901",
    registrationIdentifierKind: "vat",
    streetAddress: "Via Milano 2",
    locality: "Milano",
    postalCode: "20121",
    countryName: "IT",
    email: "info@example.it",
    website: "https://provider.example.it",
    tspInformationUri: "https://provider.example.it/practices",
    serviceName: "Example EAA Issuance",
    certificatePem: provider.certificatePem,
    evidence: "Decree 123/2026 recognises this provider at national level.",
    ...overrides,
  };
}

function parse(overrides: Record<string, string> = {}) {
  return parseTslSubmission(submission(overrides), {
    family: "eaa-providers",
    trustedLists: [listConfig()],
    submittedAt: "2026-08-03T10:00:00Z",
  });
}

function tempStore(): { root: string; store: TrustedListStore } {
  const root = mkdtempSync(join(tmpdir(), "tsl612-country-"));
  return { root, store: new TrustedListStore({ publicationDir: root }) };
}

function publishOptions(
  store: TrustedListStore,
  input: TrustedListInput,
): Parameters<typeof publishTrustedList>[0] {
  return {
    store,
    listKey: "it_country_code",
    family: "eaa-providers",
    input,
    privateKeyPem: signer.privateKeyPem,
    certificatePem: signer.certificatePem,
    publishedAt: TEST_NOW,
    signingTime: TEST_NOW,
  };
}

describe("country-code policy", () => {
  it("accepts the supported codes, including the standard's special cases", () => {
    for (const code of ["IT", "DE", "UK", "EL", "EU"])
      expect(isCountryCode(code)).toBe(true);
  });

  it("rejects empty, lowercase, country-name and unknown values", () => {
    for (const value of ["", "it", "Italy", "XX", "ZZ", "GB", "GR"])
      expect(isCountryCode(value)).toBe(false);
    expect(isCountryCode("EU")).toBe(true);
  });

  it("keeps regional grouping identifiers out of the postal-address set", () => {
    expect(isCountryGroupingCode("AP")).toBe(true);
    expect(isCountryGroupingCode("ASIA")).toBe(true);
    expect(isCountryCode("AP")).toBe(false);
  });

  it("canonicalizes only trimming and case, never names", () => {
    expect(canonicalizeCountryCode(" it ")).toBe("IT");
    expect(canonicalizeCountryCode("Italy")).toBe("ITALY");
  });

  it("gives field-specific messages", () => {
    expect(countryCodeError("country", "Italy")).toMatch(
      /country 'Italy' is a country name/,
    );
    expect(countryCodeError("country", "")).toBe("country is required.");
    expect(countryCodeError("country", "it")).toMatch(/must be uppercase/);
    expect(countryCodeError("country", "XX")).toMatch(/not an ISO 3166-1/);
    expect(countryCodeError("country", "GB")).toMatch(/must use 'UK'/);
    expect(countryCodeError("country", "GR")).toMatch(/must use 'EL'/);
  });
});

describe("applicant submission parser", () => {
  it("accepts a supported code and canonicalizes a selected lowercase code", () => {
    const result = parse({ countryName: "it" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.address.countryName).toBe("IT");
  });

  it("rejects a country name with a countryName field error", () => {
    const result = parse({ countryName: "Italy" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const error = result.errors.find(
        (entry) => entry.field === "countryName",
      );
      expect(error?.message).toMatch(/country name/);
    }
  });

  it("rejects empty and unknown codes", () => {
    for (const value of ["", "XX"]) {
      const result = parse({ countryName: value });
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(
          result.errors.some((entry) => entry.field === "countryName"),
        ).toBe(true);
    }
  });
});

describe("list configuration", () => {
  it("accepts supported codes and canonicalizes selected lowercase values", () => {
    const parsed = parseTrustedListConfigEntry(
      rawConfig({ schemeOperatorCountry: "it", schemeTerritory: "it" }),
    );
    expect(parsed.schemeOperatorCountry).toBe("IT");
    expect(parsed.schemeTerritory).toBe("IT");
  });

  it("names the operator country field when it is a country name", () => {
    expect(() =>
      parseTrustedListConfigEntry(
        rawConfig({ schemeOperatorCountry: "Italy" }),
      ),
    ).toThrow(/schemeOperatorCountry.*country name/);
  });

  it("rejects GB/GR and unknown operator codes", () => {
    expect(() =>
      parseTrustedListConfigEntry(rawConfig({ schemeOperatorCountry: "GB" })),
    ).toThrow(/schemeOperatorCountry.*'UK'/);
    expect(() =>
      parseTrustedListConfigEntry(rawConfig({ schemeOperatorCountry: "XX" })),
    ).toThrow(/schemeOperatorCountry/);
  });

  it("requires an EU Member State territory and spells Greece EL", () => {
    expect(() =>
      parseTrustedListConfigEntry(rawConfig({ schemeTerritory: "GR" })),
    ).toThrow(/schemeTerritory.*'EL'/);
    expect(() =>
      parseTrustedListConfigEntry(rawConfig({ schemeTerritory: "EU" })),
    ).toThrow(/not 'EU'/);
    expect(() =>
      parseTrustedListConfigEntry(rawConfig({ schemeTerritory: "US" })),
    ).toThrow(/EU Member State/);
  });
});

describe("compiler", () => {
  it("refuses a TSP postal country of Italy with the model path", () => {
    try {
      compileTrustedList(inputWith({ tspCountry: "Italy" }));
      throw new Error("expected the compiler to refuse");
    } catch (error) {
      expect(error).toBeInstanceOf(TslCompileError);
      expect((error as TslCompileError).path).toBe(
        "providers[0].tspAddress.countryName",
      );
      expect((error as Error).message).toMatch(/country name/);
    }
  });

  it("refuses a scheme operator postal country of Italy", () => {
    try {
      compileTrustedList(inputWith({ schemeCountry: "Italy" }));
      throw new Error("expected the compiler to refuse");
    } catch (error) {
      expect(error).toBeInstanceOf(TslCompileError);
      expect((error as TslCompileError).path).toBe(
        "schemeInformation.schemeOperatorAddress.countryName",
      );
    }
  });

  it("refuses a lowercase code at compile time instead of rewriting it", () => {
    expect(() => compileTrustedList(inputWith({ tspCountry: "it" }))).toThrow(
      /uppercase/,
    );
  });

  it("accepts IT, UK, EL and EU and publishes the value as supplied", () => {
    for (const code of ["IT", "UK", "EL", "EU"]) {
      const xml = compileTrustedList(inputWith({ tspCountry: code }));
      expect(xml).toContain(`<CountryName>${code}</CountryName>`);
    }
  });
});

describe("final publication preflight", () => {
  it("refuses Italy with no version directory, manifest or sequence change", () => {
    const { root, store } = tempStore();
    try {
      expect(() =>
        publishTrustedList(
          publishOptions(store, inputWith({ tspCountry: "Italy" })),
        ),
      ).toThrow(/country name/);
      expect(store.getHighestStoredSequence("it_country_code")).toBeNull();
      expect(store.sequences("it_country_code")).toEqual([]);
      expect(existsSync(store.versionDir("it_country_code", 1))).toBe(false);
      expect(existsSync(store.manifestPath("it_country_code", 1))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exposes the same preflight without signing", () => {
    expect(() =>
      preflightTrustedListCountryCodes(inputWith({ tspCountry: "Italy" })),
    ).toThrow(/country name/);
    expect(() =>
      preflightTrustedListCountryCodes(inputWith({ tspCountry: "IT" })),
    ).not.toThrow();
  });

  it("publishes a valid IT control", () => {
    const { root, store } = tempStore();
    try {
      const published = publishTrustedList(
        publishOptions(store, inputWith({ sequenceNumber: 1 })),
      );
      expect(published.manifest.trustedListXmlSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(store.getHighestStoredSequence("it_country_code")).toBe(1);
      expect(published.xml).toContain("<CountryName>IT</CountryName>");
      expect(published.xml).not.toContain("<CountryName>Italy</CountryName>");
      expect(verifyTrustedList(published.xml).valid).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("still applies a deliberate defect in fixture mode", () => {
    const { root, store } = tempStore();
    try {
      const prepared = prepareTrustedListPublication({
        ...publishOptions(store, inputWith()),
        fixture: {
          defectIds: ["scheme_name_without_territory"],
          context: {
            families: ["eaa-providers"],
            schemeTerritory: "IT",
            schemeOperatorName: "Country Code Test Operator",
          },
        },
      });
      expect(
        prepared.fixture?.mutations.some(
          (mutation) =>
            mutation.applied &&
            mutation.defectId === "scheme_name_without_territory",
        ),
      ).toBe(true);
      expect(prepared.xml).not.toContain("IT:Country Code Test Operator");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("read-only country audit", () => {
  it("finds Italy, proposes IT from scheme territory, and plans a successor", () => {
    const xml = compileTrustedList(inputWith()).replaceAll(
      "<CountryName>IT</CountryName>",
      "<CountryName>Italy</CountryName>",
    );
    const report = auditTrustedListCountryCodes({
      source: "fixture.xml",
      xml,
      classification: "ordinary",
    });
    expect(report.sha256).toBe(
      createHash("sha256").update(Buffer.from(xml, "utf-8")).digest("hex"),
    );
    expect(report.sequenceNumber).toBe(2);
    expect(report.listKey).toBe("it_country_code");
    expect(report.findings).toHaveLength(2);
    for (const finding of report.findings) {
      expect(finding.value).toBe("Italy");
      expect(finding.proposedReplacement?.code).toBe("IT");
    }
    expect(report.successor?.proposedSequence).toBe(3);
    expect(report.successor?.repairable).toBe(true);

    const input = readTrustedList(xml);
    const successor = buildSuccessorInput(input, report.findings, {
      now: TEST_NOW,
    });
    expect(successor).not.toBeNull();
    if (successor === null) return;
    expect(successor.sequenceNumber).toBe(3);
    expect(successor.listIssueDateTime).toBe("2026-12-02T12:00:00Z");
    expect(
      successor.input.providers?.[0]?.services[0]?.statusStartingTime,
    ).toBe("2026-09-18T14:03:25Z");
    const repaired = compileTrustedList(successor.input);
    expect(repaired).toContain("<CountryName>IT</CountryName>");
    expect(repaired).not.toContain("<CountryName>Italy</CountryName>");
  });

  it("reports a non-member SchemeTerritory with no automatic proposal", () => {
    const xml = compileTrustedList(inputWith()).replace(
      "<SchemeTerritory>IT</SchemeTerritory>",
      "<SchemeTerritory>EU</SchemeTerritory>",
    );
    const report = auditTrustedListCountryCodes({
      source: "fixture.xml",
      xml,
    });
    const finding = report.findings.find(
      (entry) => entry.location === "schemeTerritory",
    );
    expect(finding?.problem).toMatch(/EU Member State/);
    expect(finding?.proposedReplacement).toBeNull();
  });

  it("does not propose a replacement without unambiguous evidence", () => {
    const xml = compileTrustedList(inputWith()).replaceAll(
      "<CountryName>IT</CountryName>",
      "<CountryName>XX</CountryName>",
    );
    const report = auditTrustedListCountryCodes({
      source: "fixture.xml",
      xml,
    });
    expect(report.findings.length).toBeGreaterThan(0);
    expect(
      report.findings.every((finding) => finding.proposedReplacement === null),
    ).toBe(true);
    expect(report.successor?.repairable).toBe(false);
    expect(
      buildSuccessorInput(readTrustedList(xml), report.findings, {
        now: TEST_NOW,
      }),
    ).toBeNull();
  });
});
