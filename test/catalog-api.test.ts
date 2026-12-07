/**
 * GET /api/v1/lists over real HTTP, against one publication store that holds
 * both a TS 119 612 XML Trusted List and a TS 119 602 JSON LoTE, plus keys that
 * have nothing publicly readable. Every catalogue row must agree with what the
 * list's own detail endpoint reports.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import {
  compile,
  publish,
  PublicationStore,
  resetValidators,
  sign,
  type AuthoringInput,
} from "../src/core/index.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import { TslApplicationStore } from "../src/core/tsl612/authoring/application-store.js";
import { TslApplicationService } from "../src/core/tsl612/authoring/application-service.js";
import { parseTslSubmission } from "../src/core/tsl612/authoring/submission-parser.js";
import {
  defaultLotlPointer,
  type TrustedListConfigEntry,
} from "../src/core/tsl612/list-config.js";
import { createWebServer } from "../src/web/server.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");
const TERRITORY = "IT";
const OPERATOR = "Catalogue Test Operator";
const XML_LIST = "it_catalogue_test_operator";

const AUTHORING: AuthoringInput = {
  schemeOperator: {
    name: [{ lang: "en", value: "Test Authority" }],
    postalAddress: [{ lang: "en", StreetAddress: "1 Test St", Country: "EU" }],
    electronicAddress: [{ lang: "en", uriValue: "mailto:test@test.org" }],
  },
  scheme: {
    schemeName: [{ lang: "en", value: "Test Wallet Providers" }],
    schemeTerritory: "EU",
    distributionPoints: ["https://test.org/lote.json"],
  },
  listIssueDateTime: "2026-01-01T00:00:00Z",
  nextUpdate: "2026-07-01T00:00:00Z",
  loTESequenceNumber: 1,
  entities: [
    {
      teName: [{ lang: "en", value: "Test Wallet Provider" }],
      tePostalAddress: [
        { lang: "en", StreetAddress: "2 Wallet St", Country: "NL" },
      ],
      teElectronicAddress: [{ lang: "en", uriValue: "mailto:wallet@test.nl" }],
      teInformationURI: [
        {
          lang: "en",
          uriValue:
            "http://uri.etsi.org/19602/ListOfTrustedEntities/WalletProvider/NL",
        },
      ],
      services: [
        {
          serviceTypeIdentifier:
            "http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance",
          serviceName: [{ lang: "en", value: "Wallet Issuance Service" }],
          serviceDigitalIdentity: { x509Certificates: ["MIIDfakecertvalue=="] },
          serviceUniqueIdentifier: "http://test.nl/service/unique-id-001",
        },
      ],
    },
  ],
};

interface CatalogueRow {
  listKey: string;
  versionCount: number;
  latestSequenceNumber: number;
  latestIssueDate: string;
  latestNextUpdate: string;
  format: string;
  standard: string;
  publicationProfile?: string;
}

interface DetailVersion {
  sequenceNumber: number;
  issueDate: string;
  nextUpdateDate: string;
}

let root: string;
let publications: string;
let jsonList: string;
let server: Server;
let baseUrl: string;

/** An EC P-256 certificate whose subject O is `organisation`. */
function generate(
  dir: string,
  name: string,
  organisation: string,
): { keyFile: string; certFile: string; pem: string } {
  const keyFile = join(dir, `${name}.key`);
  const certFile = join(dir, `${name}.crt`);
  const configPath = join(dir, `${name}.cnf`);
  writeFileSync(
    configPath,
    `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nC=${TERRITORY}\nO=${organisation}\nCN=${name}\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nsubjectKeyIdentifier=hash\n`,
  );
  execFileSync("openssl", [
    "genpkey",
    "-out",
    keyFile,
    "-algorithm",
    "EC",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
  ]);
  execFileSync("openssl", [
    "req",
    "-new",
    "-x509",
    "-key",
    keyFile,
    "-out",
    certFile,
    "-days",
    "365",
    "-config",
    configPath,
    "-extensions",
    "ext",
  ]);
  return { keyFile, certFile, pem: readFileSync(certFile, "utf-8") };
}

/** Publishes the XML list twice: the provider at sequence 1, its deprecation at 2. */
async function publishXmlList(): Promise<void> {
  const material = join(root, "material");
  mkdirSync(material);
  const signer = generate(material, "signer", OPERATOR);
  const provider = generate(material, "provider", "Example Provider SpA");
  const config: TrustedListConfigEntry = {
    standard: "TS 119 612",
    listKey: XML_LIST,
    schemeOperatorName: OPERATOR,
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorPostalCode: "00100",
    schemeOperatorCountry: TERRITORY,
    schemeOperatorEmail: "op@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: `${TERRITORY}:${OPERATOR}`,
    schemeTerritory: TERRITORY,
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri: `https://example.it/${XML_LIST}/trusted-list.xml`,
    lotlPointer: defaultLotlPointer(
      [
        Buffer.from(
          signer.pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
          "base64",
        ).toString("base64"),
      ],
      [OPERATOR],
    ),
    keyFile: signer.keyFile,
    certFile: signer.certFile,
    allowedServiceProfiles: ["eaa-providers"],
  };
  const service = new TslApplicationService({
    applications: new TslApplicationStore({
      applicationsDir: join(root, "applications"),
    }),
    store: new TrustedListStore({ publicationDir: publications }),
    trustedListConfig: (listKey) => (listKey === XML_LIST ? config : undefined),
    inspector: null,
  });
  const parsed = parseTslSubmission(
    {
      listKey: XML_LIST,
      tspName: "Example Provider SpA",
      registrationIdentifier: "12345678901",
      registrationIdentifierKind: "vat",
      streetAddress: "Via Milano 2",
      locality: "Milano",
      postalCode: "20121",
      countryName: TERRITORY,
      email: "info@example.it",
      website: "https://provider.example.it",
      tspInformationUri: "https://provider.example.it/practices",
      serviceName: "Example EAA Issuance",
      certificatePem: provider.pem,
      evidence: "Decree 123/2026 recognises this provider at national level.",
    },
    {
      family: "eaa-providers",
      trustedLists: [config],
      submittedAt: "2026-08-03T10:00:00Z",
    },
  );
  if (!parsed.ok) throw new Error("XML submission rejected");
  const record = service.submit(parsed.value);
  expect(service.approve(record.id).ok).toBe(true);
  expect((await service.publish(record.id)).ok).toBe(true);
  expect((await service.supersede(record.id)).ok).toBe(true);
}

async function publishJsonList(): Promise<string> {
  const certificatePem = readFileSync(join(FIXTURES, "test-cert.pem"), "utf-8");
  const key = await crypto.subtle.importKey(
    "jwk",
    createPrivateKey(
      readFileSync(join(FIXTURES, "test-key.pem"), "utf-8"),
    ).export({ format: "jwk" }),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const { compact } = await sign({
    document: compile(AUTHORING).document,
    key,
    certificatePem,
  });
  const result = await publish({ compactJws: compact, certificatePem });
  await new PublicationStore({ publicationDir: publications }).store(
    result,
    compact,
    result.loteJson,
    JSON.stringify(result.manifest, null, 2),
  );
  return result.listKey;
}

/** Writes files under `<publications>/<listKey>/versions/<sequence>/`. */
function writeVersion(
  listKey: string,
  sequence: number,
  files: Record<string, string>,
): void {
  const dir = join(publications, listKey, "versions", String(sequence));
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content);
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

async function catalogue(): Promise<CatalogueRow[]> {
  return (await getJson<{ lists: CatalogueRow[] }>("/api/v1/lists")).lists;
}

beforeAll(async () => {
  resetValidators();
  root = mkdtempSync(join(tmpdir(), "catalog-api-"));
  publications = join(root, "publications");
  await publishXmlList();
  jsonList = await publishJsonList();

  /* Keys with nothing publicly readable. */
  writeVersion("unreadable_xml", 1, {
    "trusted-list.xml": "<not-a-trusted-list/>",
    "trusted-list.sha2": "0".repeat(64),
    "manifest.json": "{}",
  });
  writeVersion("unreadable_json", 1, { "lote.json": "{}" });
  mkdirSync(join(publications, "no_versions", "versions"), { recursive: true });
  writeVersion("collision", 1, {
    "trusted-list.xml": "<not-a-trusted-list/>",
    "lote.json": "{}",
  });

  server = createWebServer({ publicationDir: publications });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60000);

afterAll(async () => {
  if (server) {
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    await closed.promise;
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("GET /api/v1/lists over a mixed XML and JSON store", () => {
  it("lists exactly the published lists, in key order, with their formats", async () => {
    const rows = await catalogue();
    expect(rows.map((row) => row.listKey)).toEqual([XML_LIST, jsonList].sort());
    const xml = rows.find((row) => row.listKey === XML_LIST);
    const json = rows.find((row) => row.listKey === jsonList);
    expect(xml).toMatchObject({
      format: "xml",
      standard: "TS 119 612",
      versionCount: 2,
      latestSequenceNumber: 2,
    });
    expect(json).toMatchObject({
      format: "json",
      standard: "TS 119 602",
      versionCount: 1,
      latestSequenceNumber: 1,
      latestIssueDate: AUTHORING.listIssueDateTime,
      latestNextUpdate: AUTHORING.nextUpdate,
    });
    expect(json?.publicationProfile).toBeUndefined();
  });

  it("matches each row to the latest version its detail endpoint reports", async () => {
    for (const row of await catalogue()) {
      const detail = await getJson<{ versions: DetailVersion[] }>(
        `/api/v1/lists/${row.listKey}`,
      );
      const latest = detail.versions.at(-1)!;
      expect(row.versionCount).toBe(detail.versions.length);
      expect(row.latestSequenceNumber).toBe(latest.sequenceNumber);
      expect(row.latestIssueDate).toBe(latest.issueDate);
      expect(row.latestNextUpdate).toBe(latest.nextUpdateDate);
      expect(typeof row.latestIssueDate).toBe("string");
      expect(typeof row.latestNextUpdate).toBe("string");
    }
  });

  it("drops an XML list whose current version becomes unreadable, keeping the rest", async () => {
    writeVersion(XML_LIST, 3, {
      "trusted-list.xml": "<not-a-trusted-list/>",
      "trusted-list.sha2": "0".repeat(64),
      "manifest.json": "{}",
    });
    try {
      const rows = await catalogue();
      expect(rows.map((row) => row.listKey)).toEqual([jsonList]);
      expect(
        (await fetch(`${baseUrl}/lists/${XML_LIST}/latest/trusted-list.xml`))
          .status,
      ).toBe(404);
    } finally {
      rmSync(join(publications, XML_LIST, "versions", "3"), {
        recursive: true,
        force: true,
      });
    }
    expect((await catalogue()).map((row) => row.listKey)).toContain(XML_LIST);
  });
});
