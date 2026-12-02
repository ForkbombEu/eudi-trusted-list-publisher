/*
  The administrator action that corrects a carried-over TSP CountryName.

  Lists published before the country-code rule existed carry values such as
  "Italy". The repaired preflight refuses any new version that still carries
  them, and a new version carries every published provider over unchanged, so
  those lists could not publish again. These tests cover the explicit
  correction: what it accepts, what it refuses, that it writes nothing on
  refusal, and that the corrected version is an ordinary immutable successor.

  A pre-rule version cannot be produced by today's pipeline, which refuses it.
  `seedLegacyVersion()` therefore stores one directly: the previous version's
  XML with its TSP CountryName set to "Italy" and a manifest whose hashes match
  those bytes. Its enveloped signature no longer verifies, which is irrelevant
  here: the correction reads the version's content and signs a new one.
*/
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { mintCertificate } from "../src/core/authoring/defects.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import {
  sha256Hex,
  type TrustedListManifest,
} from "../src/core/publication/tsl-manifest.js";
import { TslApplicationService } from "../src/core/tsl612/authoring/application-service.js";
import { TslApplicationStore } from "../src/core/tsl612/authoring/application-store.js";
import { parseTslSubmission } from "../src/core/tsl612/authoring/submission-parser.js";
import {
  defaultLotlPointer,
  type TrustedListConfigEntry,
} from "../src/core/tsl612/list-config.js";
import { readTrustedList } from "../src/core/tsl612/read.js";
import { verifyTrustedList } from "../src/core/tsl612/sign.js";
import { createWebServer } from "../src/web/server.js";

const LIST_KEY = "it_correction_operator";
const OPERATOR = "Correction Test Operator";

let signer: { certificatePem: string; privateKeyPem: string };
let provider: { certificatePem: string; privateKeyPem: string };

beforeAll(() => {
  const signerMaterial = mintCertificate({
    commonName: "signer",
    organisation: OPERATOR,
    country: "IT",
    trustedListProfile: true,
  });
  const providerMaterial = mintCertificate({
    commonName: "provider",
    organisation: "Example Provider SpA",
    country: "IT",
  });
  if (!signerMaterial || !providerMaterial)
    throw new Error("openssl is required for this test");
  signer = signerMaterial;
  provider = providerMaterial;
});

interface Harness {
  readonly root: string;
  readonly store: TrustedListStore;
  readonly service: TslApplicationService;
  readonly config: TrustedListConfigEntry;
}

function harness(): Harness {
  const root = mkdtempSync(join(tmpdir(), "tsl612-correction-"));
  const keyFile = join(root, "signing.key");
  const certFile = join(root, "signing.crt");
  writeFileSync(keyFile, signer.privateKeyPem);
  writeFileSync(certFile, signer.certificatePem);
  const certificateDer = Buffer.from(
    new X509Certificate(signer.certificatePem).raw,
  ).toString("base64");
  const config: TrustedListConfigEntry = {
    standard: "TS 119 612",
    listKey: LIST_KEY,
    schemeOperatorName: OPERATOR,
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "op@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: `IT:${OPERATOR}`,
    schemeTerritory: "IT",
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri: `https://example.it/${LIST_KEY}/trusted-list.xml`,
    lotlPointer: defaultLotlPointer([certificateDer], [OPERATOR]),
    keyFile,
    certFile,
    allowedServiceProfiles: ["eaa-providers"],
  };
  const store = new TrustedListStore({
    publicationDir: join(root, "publications"),
  });
  const service = new TslApplicationService({
    applications: new TslApplicationStore({
      applicationsDir: join(root, "applications"),
    }),
    store,
    trustedListConfig: (listKey) => (listKey === LIST_KEY ? config : undefined),
    inspector: null,
  });
  return { root, store, service, config };
}

function submitAndApprove(h: Harness, serviceName: string): string {
  const parsed = parseTslSubmission(
    {
      listKey: LIST_KEY,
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
      serviceName,
      certificatePem:
        serviceName === "Example EAA Issuance"
          ? provider.certificatePem
          : mintCertificate({
              commonName: serviceName,
              organisation: "Example Provider SpA",
              country: "IT",
            })!.certificatePem,
      evidence: "Decree 123/2026 recognises this provider.",
    },
    {
      family: "eaa-providers",
      trustedLists: [h.config],
      submittedAt: "2026-08-03T10:00:00Z",
    },
  );
  if (!parsed.ok) throw new Error("submission rejected in test");
  const record = h.service.submit(parsed.value);
  expect(h.service.approve(record.id).ok).toBe(true);
  return record.id;
}

/** Stores sequence + 1 as a pre-rule version whose TSP country is "Italy". */
function seedLegacyVersion(store: TrustedListStore, listKey: string): number {
  const sequence = store.getHighestStoredSequence(listKey)!;
  const current = store.loadVersion(listKey, sequence).artifacts!;
  const next = sequence + 1;
  const xml = current.xml
    .replace(
      /(<TSPAddress>[\s\S]*?<CountryName>)IT(<\/CountryName>)/,
      "$1Italy$2",
    )
    .replace(
      `<TSLSequenceNumber>${sequence}</TSLSequenceNumber>`,
      `<TSLSequenceNumber>${next}</TSLSequenceNumber>`,
    );
  expect(xml).toContain("<CountryName>Italy</CountryName>");
  const digest = sha256Hex(Buffer.from(xml, "utf-8"));
  const manifest: TrustedListManifest = {
    ...current.manifest,
    sequenceNumber: next,
    trustedListXmlSha256: digest,
    trustedListSha2Published: digest,
    trustedList: { ...current.manifest.trustedList, tslSequenceNumber: next },
  };
  store.store(xml, manifest);
  return next;
}

async function legacyHarness(): Promise<Harness & { legacy: number }> {
  const h = harness();
  const published = await h.service.publish(
    submitAndApprove(h, "Example EAA Issuance"),
  );
  expect(published.ok, published.ok ? "" : published.error).toBe(true);
  return { ...h, legacy: seedLegacyVersion(h.store, LIST_KEY) };
}

const ITALY_FIELD =
  "/TrustServiceStatusList/TrustServiceProviderList/TrustServiceProvider[1]/TSPInformation/TSPAddress/PostalAddresses/PostalAddress/CountryName";

describe("TSP country correction", () => {
  it("lists the refused CountryName and blocks every other publication", async () => {
    const h = await legacyHarness();
    try {
      const problems = h.service.providerCountryProblems(LIST_KEY);
      expect(problems.ok).toBe(true);
      expect(problems.value).toEqual([
        expect.objectContaining({
          providerIndex: 0,
          tspName: "Example Provider SpA",
          countryName: "Italy",
          field: ITALY_FIELD,
        }),
      ]);
      expect(problems.value![0]!.problem).toContain("is a country name");

      const blocked = await h.service.publish(
        submitAndApprove(h, "Second Issuance"),
      );
      expect(blocked.ok).toBe(false);
      expect(blocked.code).toBe("LOCAL_PREFLIGHT_FAILED");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(h.legacy);
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  it("refuses incomplete, stale, unnecessary and invalid corrections without writing", async () => {
    const h = await legacyHarness();
    const valid = {
      providerIndex: 0,
      expectedCountryName: "Italy",
      countryCode: "IT",
    };
    try {
      const refusals = [
        [[valid], "  ", "REASON_REQUIRED"],
        [[], "Correct the country.", "NOTHING_TO_CORRECT"],
        [
          [{ ...valid, expectedCountryName: "Italia" }],
          "Correct the country.",
          "INVALID_CORRECTION",
        ],
        [[{ ...valid, countryCode: "Italy" }], "Fix.", "INVALID_CORRECTION"],
        [[{ ...valid, countryCode: "GR" }], "Fix.", "INVALID_CORRECTION"],
        [[{ ...valid, providerIndex: 4 }], "Fix.", "INVALID_CORRECTION"],
        [[valid, valid], "Fix.", "INVALID_CORRECTION"],
      ] as const;
      for (const [corrections, reason, code] of refusals) {
        const result = await h.service.correctProviderCountries(
          LIST_KEY,
          corrections,
          reason,
        );
        expect(result.ok, JSON.stringify(corrections)).toBe(false);
        expect(result.code).toBe(code);
      }
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(h.legacy);

      /* A valid published code is not something this action rewrites. */
      const fixed = await h.service.correctProviderCountries(
        LIST_KEY,
        [valid],
        "Clause 5.4.3.1 requires a code.",
      );
      expect(fixed.ok).toBe(true);
      const again = await h.service.correctProviderCountries(
        LIST_KEY,
        [{ ...valid, expectedCountryName: "IT", countryCode: "DE" }],
        "Not a repair.",
      );
      expect(again.ok).toBe(false);
      expect(again.findings?.[0]).toContain("already a valid country code");
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  it("publishes an immutable successor that changes only the selected value", async () => {
    const h = await legacyHarness();
    try {
      const before = h.store.loadVersion(LIST_KEY, h.legacy).artifacts!;
      const legacyProvider = readTrustedList(before.xml).providers![0]!;

      const result = await h.service.correctProviderCountries(
        LIST_KEY,
        [
          {
            providerIndex: 0,
            expectedCountryName: "Italy",
            countryCode: " it ",
          },
        ],
        "Clause 5.4.3.1 requires a clause 5.1.5(a) code; Italy is IT.",
      );
      expect(result.ok, result.error).toBe(true);
      expect(result.value?.sequenceNumber).toBe(h.legacy + 1);

      const corrected = h.store.loadVersion(LIST_KEY, h.legacy + 1).artifacts!;
      expect(verifyTrustedList(corrected.xml).valid).toBe(true);
      expect(corrected.xml).not.toContain("<CountryName>Italy</CountryName>");
      const correctedProvider = readTrustedList(corrected.xml).providers![0]!;
      expect(correctedProvider).toEqual({
        ...legacyProvider,
        tspAddress: { ...legacyProvider.tspAddress, countryName: "IT" },
      });
      expect(corrected.manifest.corrections).toEqual([
        {
          field: ITALY_FIELD,
          tspName: "Example Provider SpA",
          previousValue: "Italy",
          correctedValue: "IT",
          correctsSequence: h.legacy,
          reason:
            "Clause 5.4.3.1 requires a clause 5.1.5(a) code; Italy is IT.",
        },
      ]);

      /* The legacy version is byte-for-byte what it was. */
      expect(h.store.loadVersion(LIST_KEY, h.legacy).artifacts!.xml).toBe(
        before.xml,
      );
      expect(h.service.providerCountryProblems(LIST_KEY).value).toEqual([]);

      /* Ordinary publication works again. */
      const next = await h.service.publish(
        submitAndApprove(h, "Second Issuance"),
      );
      expect(next.ok, next.ok ? "" : next.error).toBe(true);
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(h.legacy + 2);
      expect(
        h.store.loadVersion(LIST_KEY, h.legacy + 2).artifacts!.manifest
          .corrections,
      ).toBeUndefined();
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });
});

describe("TSP country correction in the administration GUI", () => {
  const TOKEN = "country-correction-token";
  let root: string;
  let baseUrl: string;
  let stop: () => Promise<void>;
  let store: TrustedListStore;

  const request = (path: string, body?: URLSearchParams): Promise<Response> =>
    fetch(`${baseUrl}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Cookie: `tlp_admin_token=${TOKEN}`,
        ...(body
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      ...(body ? { body: body.toString() } : {}),
      redirect: "manual",
    });

  beforeAll(async () => {
    const h = harness();
    root = h.root;
    store = h.store;
    writeFileSync(
      join(root, "signing-config.json"),
      JSON.stringify({ lists: [h.config] }),
    );
    const published = await h.service.publish(
      submitAndApprove(h, "Example EAA Issuance"),
    );
    expect(published.ok).toBe(true);
    seedLegacyVersion(store, LIST_KEY);

    const server = createWebServer({
      publicationDir: join(root, "publications"),
      authoringDir: join(root, "authoring"),
      signingConfigPath: join(root, "signing-config.json"),
      dataCollectionGui: true,
      adminToken: TOKEN,
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    stop = () => new Promise<void>((done) => server.close(() => done()));
  }, 60000);

  afterAll(async () => {
    if (stop) await stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("points the administrator at the list and offers an explicit selector", async () => {
    const applications = await (
      await request("/admin/xml-applications")
    ).text();
    expect(applications).toContain(
      `/admin/xml-lists/${LIST_KEY}/country-correction`,
    );

    const page = await request(
      `/admin/xml-lists/${LIST_KEY}/country-correction`,
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<code>Italy</code>");
    expect(html).toContain('name="code[0]"');
    expect(html).toContain('<option value="">Code</option>');
    expect(html).not.toMatch(/<option value="IT" selected/);
    expect(html).toContain('name="expected[0]" value="Italy"');

    expect(
      (await request("/admin/xml-lists/unknown_list/country-correction"))
        .status,
    ).toBe(404);
  });

  it("refuses a correction without a reason and publishes one with it", async () => {
    const highest = store.getHighestStoredSequence(LIST_KEY)!;
    const refused = await request(
      `/admin/xml-lists/${LIST_KEY}/country-correction`,
      new URLSearchParams({
        "code[0]": "IT",
        "expected[0]": "Italy",
        reason: "",
      }),
    );
    expect(refused.status).toBe(200);
    expect(await refused.text()).toContain("State the reason");
    expect(store.getHighestStoredSequence(LIST_KEY)).toBe(highest);

    const accepted = await request(
      `/admin/xml-lists/${LIST_KEY}/country-correction`,
      new URLSearchParams({
        "code[0]": "IT",
        "expected[0]": "Italy",
        reason: "Clause 5.4.3.1 requires a code.",
      }),
    );
    expect(accepted.status).toBe(200);
    const html = await accepted.text();
    expect(html).toContain(`Published version ${highest + 1}`);
    expect(html).toContain("Nothing needs correcting");

    const versionPage = await (
      await request(`/lists/${LIST_KEY}/versions/${highest + 1}`)
    ).text();
    expect(versionPage).toContain("Administrator Corrections");
    expect(versionPage).toContain("Clause 5.4.3.1 requires a code.");
    expect(
      await (await request("/admin/xml-applications")).text(),
    ).not.toContain("country-correction");
  });
});
