import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  sign,
  publish,
  PublicationStore,
  TrustedListStore,
  resetValidators,
  type AuthoringInput,
} from "../src/core/index.js";
import { InspectorClient } from "../src/core/inspector/inspector.js";
import { reassessPublishedVersion } from "../src/core/publication/inspector-reassessment.js";
import { publishTrustedList } from "../src/core/tsl612/publish.js";
import type { FixtureMetadata } from "../src/core/defects/fixture-metadata.js";
import type { TrustedListInput } from "../src/core/tsl612/model.js";
import {
  EU_LOTL_LOCATION,
  EU_LOTL_SCHEME_RULES,
  EU_LOTL_SCHEME_TERRITORY,
  EU_LOTL_TSL_TYPE,
  SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
  SVCTYPE_EAA,
  TSL_MEDIA_TYPE,
} from "../src/core/tsl612/constants.js";
import { createWebServer } from "../src/web/server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOKEN = "reassess-test-token";
const XML_KEY = "it_reassess_operator";
const XML_OPERATOR = "Reassess Operator";

/*
  A loopback stand-in for the Trust Inspector. It answers with the checks the
  test sets, or with HTTP 503 when it is "down", and records every request so
  the submitted artifact can be asserted.
*/
interface FakeInspector {
  url: string;
  down: boolean;
  failing: string[];
  requests: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

async function startFakeInspector(): Promise<FakeInspector> {
  const state = {
    down: false,
    failing: [] as string[],
    requests: [] as Array<Record<string, unknown>>,
  };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf-8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => {
      const request = JSON.parse(body) as Record<string, unknown>;
      state.requests.push(request);
      if (state.down) {
        res.writeHead(503, "Service Unavailable");
        res.end();
        return;
      }
      const section =
        request.contentType === TSL_MEDIA_TYPE ? "ts119612" : "ts119602";
      const checks = [
        {
          id: `${section}.scheme.operator_name`,
          category: "profile",
          status: "pass",
          severity: "error",
          message: "ok",
        },
        ...state.failing.map((id) => ({
          id,
          category: "profile",
          status: "fail",
          severity: "error",
          message: `${id} failed`,
        })),
      ];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          result: {
            detected: { format: "test", artifactKind: `${section}_artifact` },
            standardApplicability: { [section]: "applicable" },
            [section]: {
              applicable: true,
              conformanceLevel:
                state.failing.length > 0 ? "non_conformant" : "conformant",
              score: null,
              mandatoryFailures: [],
              checks,
            },
          },
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  });
}

const AUTHORING: AuthoringInput = {
  schemeOperator: {
    name: [{ lang: "en", value: "Reassess Authority" }],
    postalAddress: [{ lang: "en", StreetAddress: "1 Test St", Country: "EU" }],
    electronicAddress: [{ lang: "en", uriValue: "mailto:test@test.org" }],
  },
  scheme: {
    schemeName: [{ lang: "en", value: "Reassess Wallet Providers" }],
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

/* What publication stored: a verdict the old Inspector reached. */
const STALE_EVALUATION = JSON.stringify(
  {
    schemaVersion: 1,
    summary: {
      status: "fail",
      evaluatedAt: "2026-01-01T00:00:00.000Z",
      inspectorBaseUrl: "https://old-inspector.test",
      standard: "TS 119 602",
      conformanceLevel: "non_conformant",
      locallyDecidableFailures: ["ts119602.stale.rule: no longer true"],
    },
    report: { result: {} },
  },
  null,
  2,
);

let root: string;
let publicationDir: string;
let jsonKey: string;
let inspector: FakeInspector;

function xmlInput(certificateDer: string): TrustedListInput {
  return {
    schemeInformation: {
      sequenceNumber: 1,
      schemeTerritory: "IT",
      schemeOperatorName: XML_OPERATOR,
      schemeOperatorAddress: {
        streetAddress: "Via Roma 1",
        locality: "Roma",
        countryName: "IT",
      },
      schemeOperatorElectronicAddress: {
        email: "op@example.it",
        website: "https://example.it",
      },
      schemeName: `IT:${XML_OPERATOR}`,
      schemeInformationUri: "https://example.it/scheme",
      nationalSchemeRulesUri: "https://example.it/rules",
      policyOrLegalNoticeUri: "https://example.it/policy",
      distributionPointUri: "https://example.it/trusted-list.xml",
      listIssueDateTime: "2026-08-03T10:00:00Z",
      nextUpdate: "2026-12-03T10:00:00Z",
      lotlPointer: {
        location: EU_LOTL_LOCATION,
        certificatesBase64Der: [certificateDer],
        schemeOperatorNames: [XML_OPERATOR],
        schemeTypeCommunityRules: EU_LOTL_SCHEME_RULES,
        schemeTerritory: EU_LOTL_SCHEME_TERRITORY,
        tslType: EU_LOTL_TSL_TYPE,
        mimeType: TSL_MEDIA_TYPE,
      },
    },
    providers: [
      {
        tspName: XML_OPERATOR,
        tspTradeNames: ["VATIT-12345678901"],
        tspAddress: {
          streetAddress: "Via Milano 2",
          locality: "Milano",
          countryName: "IT",
        },
        tspElectronicAddress: {
          email: "info@example.it",
          website: "https://provider.example.it",
        },
        tspInformationUri: "https://provider.example.it/practices",
        services: [
          {
            serviceTypeIdentifier: SVCTYPE_EAA,
            serviceName: "Reassess EAA Issuance",
            digitalIdentity: { x509CertificateBase64Der: certificateDer },
            serviceStatus: SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
            statusStartingTime: "2026-08-03T10:00:00Z",
          },
        ],
      },
    ],
  };
}

function inspectorJsonPath(listKey: string, sequence = 1): string {
  return join(
    publicationDir,
    listKey,
    "versions",
    String(sequence),
    "inspector.json",
  );
}

function fixtureJsonPath(listKey: string, sequence = 1): string {
  return join(
    publicationDir,
    listKey,
    "versions",
    String(sequence),
    "fixture.json",
  );
}

function stores() {
  return {
    publicationStore: new PublicationStore({ publicationDir }),
    trustedListStore: new TrustedListStore({ publicationDir }),
  };
}

beforeAll(async () => {
  resetValidators();
  inspector = await startFakeInspector();
  root = mkdtempSync(join(tmpdir(), "inspector-reassess-"));
  publicationDir = join(root, "publications");

  /* A TS 119 602 version, published with the repository's test signer. */
  const certificatePem = readFileSync(
    resolve(__dirname, "fixtures", "test-cert.pem"),
    "utf-8",
  );
  const jwk = crypto
    .createPrivateKey(
      readFileSync(resolve(__dirname, "fixtures", "test-key.pem"), "utf-8"),
    )
    .export({ format: "jwk" });
  const key = (await crypto.subtle.importKey(
    "jwk",
    jwk as crypto.webcrypto.JsonWebKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  )) as globalThis.CryptoKey;
  const signed = await sign({
    document: compile(AUTHORING).document,
    key,
    certificatePem,
  });
  const result = await publish({ compactJws: signed.compact, certificatePem });
  await new PublicationStore({ publicationDir }).store(
    result,
    signed.compact,
    result.loteJson,
    JSON.stringify(result.manifest, null, 2),
  );
  jsonKey = result.listKey;

  /* A TS 119 612 version, signed by a freshly minted Scheme Operator key. */
  const material = join(root, "material");
  execFileSync("mkdir", ["-p", material]);
  writeFileSync(
    join(material, "c.cnf"),
    `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nC=IT\nO=${XML_OPERATOR}\nCN=signer\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nsubjectKeyIdentifier=hash\n`,
  );
  execFileSync("openssl", [
    "genpkey",
    "-out",
    join(material, "k.pem"),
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
    join(material, "k.pem"),
    "-out",
    join(material, "c.pem"),
    "-days",
    "365",
    "-config",
    join(material, "c.cnf"),
    "-extensions",
    "ext",
  ]);
  const xmlCertificate = readFileSync(join(material, "c.pem"), "utf-8");
  publishTrustedList({
    store: new TrustedListStore({ publicationDir }),
    listKey: XML_KEY,
    family: "eaa-providers",
    input: xmlInput(
      Buffer.from(
        xmlCertificate.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""),
        "base64",
      ).toString("base64"),
    ),
    privateKeyPem: readFileSync(join(material, "k.pem"), "utf-8"),
    certificatePem: xmlCertificate,
    publishedAt: new Date("2026-08-03T11:00:00Z"),
    signingTime: new Date("2026-08-03T11:00:00Z"),
  });
}, 60000);

afterAll(async () => {
  await inspector.close();
  rmSync(root, { recursive: true, force: true });
});

function resetInspector(failing: string[] = [], down = false): void {
  inspector.failing = failing;
  inspector.down = down;
  inspector.requests.length = 0;
}

describe("reassessPublishedVersion", () => {
  it("replaces a TS 119 602 evaluation and refreshes the fixture comparison", async () => {
    writeFileSync(inspectorJsonPath(jsonKey), STALE_EVALUATION);
    const fixture: FixtureMetadata = {
      schemaVersion: 2,
      fixtureMode: "intentionally-broken",
      standard: "TS 119 602",
      artifactFormat: "JSON / JAdES",
      selectedDefects: ["expired_next_update"],
      mutations: [],
      expectedFailures: {
        local: ["local.freshness"],
        inspector: [
          "ts119602.scheme.next_update",
          "ts119602.scheme.issue_date",
        ],
      },
      actualFailures: {
        local: ["local.freshness"],
        inspector: ["ts119602.stale.rule: no longer true"],
      },
      matchedFailures: [],
      missingFailures: [
        "ts119602.scheme.issue_date",
        "ts119602.scheme.next_update",
      ],
      additionalFailures: ["ts119602.stale.rule"],
      matchedLocalFailures: ["local.freshness"],
      missingLocalFailures: [],
      additionalLocalFailures: [],
      knownUnrelatedFailures: [],
      generatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeFileSync(fixtureJsonPath(jsonKey), JSON.stringify(fixture, null, 2));
    const artifactsBefore = ["lote.json", "lote.jades", "manifest.json"].map(
      (file) =>
        readFileSync(join(publicationDir, jsonKey, "versions", "1", file)),
    );
    resetInspector(["ts119602.scheme.next_update", "ts119602.pointer.self"]);

    const result = await reassessPublishedVersion({
      ...stores(),
      inspectorClient: new InspectorClient({ baseUrl: inspector.url }),
      listKey: jsonKey,
      sequenceNumber: 1,
    });

    expect(result.success).toBe(true);
    expect(inspector.requests).toHaveLength(1);
    expect(inspector.requests[0]!.contentType).toBe("application/jose");
    expect(inspector.requests[0]!.content).toBe(
      readFileSync(
        join(publicationDir, jsonKey, "versions", "1", "lote.jades"),
        "utf-8",
      ),
    );
    const stored = JSON.parse(
      readFileSync(inspectorJsonPath(jsonKey), "utf-8"),
    );
    expect(stored.summary.inspectorBaseUrl).toBe(inspector.url);
    expect(stored.summary.locallyDecidableFailures).toEqual([
      "ts119602.scheme.next_update: ts119602.scheme.next_update failed",
      "ts119602.pointer.self: ts119602.pointer.self failed",
    ]);
    const refreshed = JSON.parse(
      readFileSync(fixtureJsonPath(jsonKey), "utf-8"),
    ) as FixtureMetadata;
    expect(refreshed.matchedFailures).toEqual(["ts119602.scheme.next_update"]);
    expect(refreshed.missingFailures).toEqual(["ts119602.scheme.issue_date"]);
    expect(refreshed.additionalFailures).toEqual(["ts119602.pointer.self"]);
    /* The local axis describes the bytes, which did not change. */
    expect(refreshed.actualFailures.local).toEqual(["local.freshness"]);
    expect(refreshed.matchedLocalFailures).toEqual(["local.freshness"]);
    /* The published version itself is untouched. */
    expect(
      ["lote.json", "lote.jades", "manifest.json"].map((file) =>
        readFileSync(join(publicationDir, jsonKey, "versions", "1", file)),
      ),
    ).toEqual(artifactsBefore);
    rmSync(fixtureJsonPath(jsonKey));
  });

  it("keeps the previous evaluation when the Inspector does not answer", async () => {
    writeFileSync(inspectorJsonPath(jsonKey), STALE_EVALUATION);
    resetInspector([], true);

    const result = await reassessPublishedVersion({
      ...stores(),
      inspectorClient: new InspectorClient({ baseUrl: inspector.url }),
      listKey: jsonKey,
      sequenceNumber: 1,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe("INSPECTOR_UNREACHABLE");
    expect(result.error).toContain("HTTP 503");
    expect(readFileSync(inspectorJsonPath(jsonKey), "utf-8")).toBe(
      STALE_EVALUATION,
    );
  });

  it("refuses without an Inspector and for a version that is not published", async () => {
    writeFileSync(inspectorJsonPath(jsonKey), STALE_EVALUATION);
    resetInspector();

    const disabled = await reassessPublishedVersion({
      ...stores(),
      inspectorClient: null,
      listKey: jsonKey,
      sequenceNumber: 1,
    });
    expect(disabled).toMatchObject({
      success: false,
      code: "INSPECTOR_NOT_CONFIGURED",
    });

    for (const [listKey, sequenceNumber] of [
      [jsonKey, 2],
      [jsonKey, 0],
      ["no_such_list", 1],
    ] as const) {
      const missing = await reassessPublishedVersion({
        ...stores(),
        inspectorClient: new InspectorClient({ baseUrl: inspector.url }),
        listKey,
        sequenceNumber,
      });
      expect(missing).toMatchObject({
        success: false,
        code: "VERSION_NOT_FOUND",
      });
    }
    expect(inspector.requests).toHaveLength(0);
    expect(readFileSync(inspectorJsonPath(jsonKey), "utf-8")).toBe(
      STALE_EVALUATION,
    );
  });

  it("re-assesses a TS 119 612 version from its stored XML", async () => {
    resetInspector(["ts119612.scheme.historical_period"]);

    const result = await reassessPublishedVersion({
      ...stores(),
      inspectorClient: new InspectorClient({ baseUrl: inspector.url }),
      listKey: XML_KEY,
      sequenceNumber: 1,
    });

    expect(result).toMatchObject({ success: true, format: "xml" });
    expect(inspector.requests[0]!.contentType).toBe(TSL_MEDIA_TYPE);
    expect(inspector.requests[0]!.content).toBe(
      readFileSync(
        join(publicationDir, XML_KEY, "versions", "1", "trusted-list.xml"),
        "utf-8",
      ),
    );
    const stored = JSON.parse(
      readFileSync(inspectorJsonPath(XML_KEY), "utf-8"),
    );
    expect(stored.summary.standard).toBe("TS 119 612");
    expect(stored.summary.locallyDecidableFailures).toEqual([
      "ts119612.scheme.historical_period: ts119612.scheme.historical_period failed",
    ]);
  });
});

describe("version page Re-assess control", () => {
  let baseUrl: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const server = createWebServer({
      publicationDir,
      dataCollectionGui: true,
      adminToken: TOKEN,
      inspectorBaseUrl: inspector.url,
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise<void>((done) => server.close(() => done()));
  });

  afterAll(async () => {
    await close();
  });

  const action = (listKey: string) =>
    `/admin/lists/${listKey}/versions/1/reassess`;
  const admin = { Cookie: `tlp_admin_token=${TOKEN}` };

  it("is offered to an administrator only, on both standards", async () => {
    for (const listKey of [jsonKey, XML_KEY]) {
      const asAdmin = await (
        await fetch(`${baseUrl}/lists/${listKey}/versions/1`, {
          headers: admin,
        })
      ).text();
      expect(asAdmin).toContain(`action="${action(listKey)}"`);
      const anonymous = await (
        await fetch(`${baseUrl}/lists/${listKey}/versions/1`)
      ).text();
      expect(anonymous).not.toContain("/reassess");
    }
  });

  it("is not offered when no Inspector is configured", async () => {
    const server = createWebServer({
      publicationDir,
      dataCollectionGui: true,
      adminToken: TOKEN,
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    try {
      const page = await (
        await fetch(`http://127.0.0.1:${port}/lists/${jsonKey}/versions/1`, {
          headers: admin,
        })
      ).text();
      expect(page).not.toContain("/reassess");
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("replaces the evaluation and returns to the version page", async () => {
    writeFileSync(inspectorJsonPath(jsonKey), STALE_EVALUATION);
    resetInspector(["ts119602.pointer.web_fresh"]);

    const response = await fetch(`${baseUrl}${action(jsonKey)}`, {
      method: "POST",
      headers: admin,
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `/lists/${jsonKey}/versions/1`,
    );
    const page = await (
      await fetch(`${baseUrl}/lists/${jsonKey}/versions/1`)
    ).text();
    expect(page).toContain("ts119602.pointer.web_fresh");
    expect(page).not.toContain("ts119602.stale.rule");
  });

  it("refuses an anonymous request without asking the Inspector", async () => {
    resetInspector();
    const response = await fetch(`${baseUrl}${action(jsonKey)}`, {
      method: "POST",
      redirect: "manual",
    });
    expect(response.status).toBe(403);
    expect(inspector.requests).toHaveLength(0);
  });

  it("explains an unreachable Inspector and keeps the previous evaluation", async () => {
    writeFileSync(inspectorJsonPath(XML_KEY), `${STALE_EVALUATION}\n`);
    resetInspector([], true);

    const response = await fetch(`${baseUrl}${action(XML_KEY)}`, {
      method: "POST",
      headers: admin,
      redirect: "manual",
    });
    expect(response.status).toBe(502);
    const page = await response.text();
    expect(page).toContain('class="notice notice-error"');
    expect(page).toContain("The stored evaluation is unchanged.");
    expect(readFileSync(inspectorJsonPath(XML_KEY), "utf-8")).toBe(
      `${STALE_EVALUATION}\n`,
    );
  });
});

describe("reassess CLI command", () => {
  /* Asynchronous: the fake Inspector answers from this process's event loop. */
  function runCli(args: string[]): Promise<{ status: number; stdout: string }> {
    const {
      promise,
      resolve: done,
      reject,
    } = Promise.withResolvers<{
      status: number;
      stdout: string;
    }>();
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve(__dirname, "..", "src", "cli", "main.ts"),
        ...args,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let stdout = "";
    child.stdout.setEncoding("utf-8").on("data", (c: string) => (stdout += c));
    child.on("error", reject);
    child.on("close", (status) => done({ status: status ?? 1, stdout }));
    return promise;
  }

  it("re-assesses every version of a list and reports each", async () => {
    writeFileSync(inspectorJsonPath(XML_KEY), `${STALE_EVALUATION}\n`);
    resetInspector(["ts119612.scheme.cli_fresh"]);

    const result = await runCli([
      "reassess",
      "--list-key",
      XML_KEY,
      "--all",
      "--publication-dir",
      publicationDir,
      "--inspector-url",
      inspector.url,
    ]);

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      status: "ok",
      listKey: XML_KEY,
      results: [
        { sequenceNumber: 1, status: "reassessed", inspectorStatus: "fail" },
      ],
    });
    expect(readFileSync(inspectorJsonPath(XML_KEY), "utf-8")).toContain(
      "ts119612.scheme.cli_fresh",
    );
  }, 30000);

  it("exits 7 and leaves the evaluation alone when the Inspector is down", async () => {
    writeFileSync(inspectorJsonPath(jsonKey), STALE_EVALUATION);
    resetInspector([], true);

    const result = await runCli([
      "reassess",
      "--list-key",
      jsonKey,
      "--publication-dir",
      publicationDir,
      "--inspector-url",
      inspector.url,
    ]);

    expect(result.status).toBe(7);
    expect(JSON.parse(result.stdout).results[0]).toMatchObject({
      sequenceNumber: 1,
      status: "not_reassessed",
      code: "INSPECTOR_UNREACHABLE",
    });
    expect(readFileSync(inspectorJsonPath(jsonKey), "utf-8")).toBe(
      STALE_EVALUATION,
    );
  }, 30000);
});
