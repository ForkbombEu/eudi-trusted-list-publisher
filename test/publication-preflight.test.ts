/**
 * Preflight and commit-boundary tests for ordinary publications.
 *
 * Every test is offline: the Inspector is either absent or a stub `fetch`, and
 * each publication writes into a temporary directory. The tests assert store
 * state rather than message wording wherever the store can answer the question.
 */
import { describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPrivateKey, X509Certificate } from "node:crypto";
import {
  ApplicationService,
  AuthoringStore,
  createTrustedList,
  deriveListKeyFromParts,
  type PubEAAProviderApplicantData,
  type SigningConfig,
  type WalletProviderApplicantData,
} from "../src/core/authoring/index.js";
import { PublicationStore } from "../src/core/publication/store.js";
import { InspectorClient } from "../src/core/inspector/inspector.js";
import type { InspectorGatePolicy } from "../src/core/inspector/publication-gate.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import { TslApplicationStore } from "../src/core/tsl612/authoring/application-store.js";
import { TslApplicationService } from "../src/core/tsl612/authoring/application-service.js";
import { parseTslSubmission } from "../src/core/tsl612/authoring/submission-parser.js";
import {
  defaultLotlPointer,
  type TrustedListConfigEntry,
} from "../src/core/tsl612/list-config.js";
import { mintCertificate } from "../src/core/authoring/defects.js";
import {
  createTrustedListList,
  type CreateTrustedListRequest,
} from "../src/core/tsl612/create-list.js";
import { publishSignedLote } from "../src/core/publication/external-publication.js";
import { compileForProfile } from "../src/core/compile/compile.js";
import { sign } from "../src/core/signing/signing.js";
import { certificateDerBase64 } from "../src/core/model/lexical.js";
import type { AuthoringInput } from "../src/core/model/authoring.js";
import { createWebServer } from "../src/web/server.js";
import type { AddressInfo } from "node:net";

const fixture = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf-8");

const TEST_CERT = fixture("test-cert.pem");
const WRONG_USAGE_CERT = fixture("test-service-wrong-usage.pem");
/* keyCertSign + digitalSignature with BasicConstraints CA=false. */
const CONTRADICTORY_CERT = fixture(
  "test-service-direct-keycertsign-not-ca.pem",
);
const TEST_CERT_PATH = resolve(
  import.meta.dirname,
  "fixtures",
  "test-cert.pem",
);
const TEST_KEY_PATH = resolve(import.meta.dirname, "fixtures", "test-key.pem");
const LIST_KEY = "eu_test";

const GATE: InspectorGatePolicy = {
  mode: "block-on-fail",
  onUnavailable: "allow",
  onIncomplete: "allow",
};

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanup(...dirs: string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

function signingConfig(
  overrides: Partial<SigningConfig["lists"][number]> = {},
): SigningConfig {
  return {
    lists: [
      {
        listKey: LIST_KEY,
        family: "wallet-providers",
        schemeOperatorName: "Test",
        schemeOperatorStreet: "1 Scheme Street",
        schemeOperatorCountry: "IT",
        schemeName: "Test Wallet Providers List",
        schemeTerritory: "EU",
        schemeOperatorContactUri: "https://scheme.example",
        distributionPointUri: "https://scheme.example/latest",
        keyFile: TEST_KEY_PATH,
        certFile: TEST_CERT_PATH,
        schemeOperatorEmail: "trustedlists@scheme.example",
        schemeOperatorWebsite: "https://scheme.example",
        schemeInformationUris: [
          "https://scheme.example/scheme",
          "https://scheme.example/practice-statement",
        ],
        policyUri: "https://scheme.example/policy",
        ...overrides,
      },
    ],
  };
}

function applicant(
  certificatePem: string,
  suffix: string,
): WalletProviderApplicantData {
  return {
    entityName: "Test",
    entityStreetAddress: "1 Entity Street",
    entityCountry: "IT",
    entityInformationURI: "https://entity.example/info",
    entityEmail: "trust@entity.example",
    entityTelephone: "+39 02 1234567",
    services: [
      {
        serviceType: "issuance",
        serviceName: `Issuance ${suffix}`,
        certificatePem,
        serviceUniqueIdentifier: `https://entity.example/svc/${suffix}`,
      },
    ],
  };
}

type InspectorKind = "conformant" | "failed" | "incomplete";

function inspectorResult(kind: InspectorKind, xml: boolean): unknown {
  const section = xml ? "ts119612" : "ts119602";
  const checks =
    kind === "failed"
      ? [
          {
            id: `${section}.scheme.name`,
            category: "structure",
            status: "fail",
            severity: "error",
            message: "failed",
          },
        ]
      : kind === "incomplete"
        ? [
            {
              id: `${section}.scheme.name`,
              category: "structure",
              status: "pass",
              severity: "info",
              message: "ok",
            },
            {
              id: `${section}.scheme.trust`,
              category: "trust",
              status: "not_checked",
              severity: "info",
              message: "external",
            },
          ]
        : [
            {
              id: `${section}.scheme.name`,
              category: "structure",
              status: "pass",
              severity: "info",
              message: "ok",
            },
          ];
  return {
    result: {
      detected: {
        format: xml ? "xml" : "jws",
        artifactKind: xml ? "ts119612_xml_tsl" : "json_lote",
      },
      standardApplicability: { [section]: "applicable" },
      ...(xml
        ? {}
        : { ts119602Classification: { profile: "wallet_providers" } }),
      [section]: {
        applicable: true,
        conformanceLevel:
          kind === "failed"
            ? "non_conformant"
            : kind === "incomplete"
              ? "inconclusive"
              : "conformant",
        score: null,
        mandatoryFailures: [],
        checks,
      },
    },
  };
}

function stubInspector(
  kind: InspectorKind,
  options: { xml?: boolean; submitted?: unknown[] } = {},
): InspectorClient {
  return new InspectorClient({
    baseUrl: "https://inspector.test",
    fetchImpl: ((_input: unknown, init: RequestInit | undefined) => {
      if (options.submitted)
        options.submitted.push(JSON.parse(String(init?.body)) as unknown);
      return Promise.resolve(
        new Response(
          JSON.stringify(inspectorResult(kind, options.xml === true)),
          {
            status: 200,
          },
        ),
      );
    }) as unknown as typeof fetch,
  });
}

function unavailableInspector(): InspectorClient {
  return new InspectorClient({
    baseUrl: "https://inspector.test",
    fetchImpl: (() =>
      Promise.reject(
        new Error("connect ECONNREFUSED 127.0.0.1"),
      )) as unknown as typeof fetch,
  });
}

interface PublisherHarness {
  readonly authoringDir: string;
  readonly publicationDir: string;
  readonly store: PublicationStore;
  readonly service: ApplicationService;
}

function publisher(
  options: {
    config?: SigningConfig;
    inspector?: InspectorClient | null;
    gate?: InspectorGatePolicy;
  } = {},
): PublisherHarness {
  const authoringDir = tmp("tlp-preflight-authoring-");
  const publicationDir = tmp("tlp-preflight-publications-");
  const store = new PublicationStore({ publicationDir });
  const service = new ApplicationService(
    new AuthoringStore({ authoringDir }),
    store,
    options.config ?? signingConfig(),
    null,
    options.inspector ?? stubInspector("conformant"),
    options.gate,
  );
  return { authoringDir, publicationDir, store, service };
}

function submitAndApprove(
  service: ApplicationService,
  data: WalletProviderApplicantData,
  family: "wallet-providers" = "wallet-providers",
): string {
  const app = service.createApp(LIST_KEY, data, family);
  expect(service.approve(app.id).success).toBe(true);
  return app.id;
}

async function publishValid(
  service: ApplicationService,
  suffix: string,
): Promise<void> {
  const result = await service.publishApplication(
    submitAndApprove(service, applicant(TEST_CERT, suffix)),
  );
  expect(result.success, result.success ? "" : result.error).toBe(true);
}

describe("TS 119 602 preflight and commit boundary", () => {
  it("rejects an invalid ordinary candidate without writing or consuming a sequence", async () => {
    const submitted: unknown[] = [];
    const h = publisher({
      inspector: stubInspector("conformant", { submitted }),
    });
    try {
      await publishValid(h.service, "one");
      expect(submitted).toHaveLength(1);

      const invalid = submitAndApprove(
        h.service,
        applicant(WRONG_USAGE_CERT, "invalid"),
      );
      const rejected = await h.service.publishApplication(invalid);

      expect(rejected.success).toBe(false);
      if (rejected.success || "publication" in rejected) return;
      expect(rejected.errorCode).toBe("PROFILE_VALIDATION_FAILED");
      expect(rejected.error).toContain("certificate");

      /* Nothing reached the store, and no sequence was consumed. */
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
      expect(
        await h.store.loadVersionBytes(LIST_KEY, 2, "manifest"),
      ).toBeNull();
      expect(h.store.readFixtureMetadata(LIST_KEY, 2)).toBeNull();
      expect(h.store.readInspectorEvaluation(LIST_KEY, 2)).toBeNull();
      expect(h.service.getApplication(invalid)?.state).toBe("approved");
      /* A local rejection never becomes a broken fixture or an Inspector call. */
      expect(submitted).toHaveLength(1);

      /* The next valid update gets sequence 2, so nothing was reserved. */
      await publishValid(h.service, "next");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(2);
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("refuses a keyCertSign/CA contradiction at preview and publication", async () => {
    const submitted: unknown[] = [];
    const h = publisher({
      inspector: stubInspector("conformant", { submitted }),
    });
    try {
      await publishValid(h.service, "one");
      /* createApp stores the record without the onboarding parser. */
      const id = submitAndApprove(
        h.service,
        applicant(CONTRADICTORY_CERT, "contradiction"),
      );
      const app = h.service.getApplication(id)!;

      const preview = await h.service.preview(app);
      expect(preview.proposedSequence).toBeNull();
      expect(preview.error).toContain("RFC 5280 section 4.2.1.9");

      const rejected = await h.service.publishApplication(id);
      expect(rejected.success).toBe(false);
      if (rejected.success || "publication" in rejected) return;
      expect(rejected.errorCode).toBe("PROFILE_VALIDATION_FAILED");
      expect(rejected.error).toContain("RFC 5280 section 4.2.1.9");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
      expect(
        await h.store.loadVersionBytes(LIST_KEY, 2, "manifest"),
      ).toBeNull();
      expect(h.service.getApplication(id)?.state).toBe("approved");
      expect(submitted).toHaveLength(1);
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("blocks a confirmed Inspector failure before the commit", async () => {
    const h = publisher({
      inspector: stubInspector("failed"),
      gate: GATE,
    });
    try {
      const id = submitAndApprove(h.service, applicant(TEST_CERT, "gate-fail"));
      const result = await h.service.publishApplication(id);

      expect(result.success).toBe(false);
      if (result.success || "publication" in result) return;
      expect(result.errorCode).toBe("INSPECTOR_GATE_REJECTED");
      expect(result.inspector?.summary.assessment?.overall).toBe("failed");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBeNull();
      expect(h.store.readInspectorEvaluation(LIST_KEY, 1)).toBeNull();
      expect(h.service.getApplication(id)?.state).toBe("approved");
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("assesses the exact candidate once and reuses the result as evidence", async () => {
    const submitted: unknown[] = [];
    const h = publisher({
      inspector: stubInspector("conformant", { submitted }),
      gate: GATE,
    });
    try {
      const id = submitAndApprove(h.service, applicant(TEST_CERT, "gate-pass"));
      const result = await h.service.publishApplication(id);

      expect(result.success, result.success ? "" : result.error).toBe(true);
      if (!result.success) return;
      expect(result.data.publication?.sequenceNumber).toBe(1);
      expect(submitted).toHaveLength(1);

      const signed = await h.store.loadVersionBytes(LIST_KEY, 1, "signature");
      const request = submitted[0] as { content: string };
      expect(request.content).toBe(signed);
      expect(
        JSON.parse(h.store.readInspectorEvaluation(LIST_KEY, 1) ?? "{}").summary
          .status,
      ).toBe("pass");
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("follows the configured unavailable policy", async () => {
    for (const [policy, shouldPublish] of [
      ["allow", true],
      ["block", false],
    ] as const) {
      const h = publisher({
        inspector: unavailableInspector(),
        gate: { ...GATE, onUnavailable: policy },
      });
      try {
        const id = submitAndApprove(
          h.service,
          applicant(TEST_CERT, `unavailable-${policy}`),
        );
        const result = await h.service.publishApplication(id);

        expect(result.success).toBe(shouldPublish);
        if (shouldPublish) {
          expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
          const stored = JSON.parse(
            h.store.readInspectorEvaluation(LIST_KEY, 1) ?? "{}",
          );
          expect(stored.summary.status).toBe("unavailable");
          expect(stored.summary.assessment.overall).toBe("unavailable");
        } else {
          if (result.success || "publication" in result) return;
          expect(result.errorCode).toBe("INSPECTOR_GATE_REJECTED");
          expect(result.error).toContain("INSPECTOR_GATE_UNAVAILABLE");
          expect(h.store.getHighestStoredSequence(LIST_KEY)).toBeNull();
        }
      } finally {
        cleanup(h.authoringDir, h.publicationDir);
      }
    }
  });

  it("never treats an incomplete assessment as conformance", async () => {
    for (const [policy, shouldPublish] of [
      ["allow", true],
      ["block", false],
    ] as const) {
      const h = publisher({
        inspector: stubInspector("incomplete"),
        gate: { ...GATE, onIncomplete: policy },
      });
      try {
        const id = submitAndApprove(
          h.service,
          applicant(TEST_CERT, `incomplete-${policy}`),
        );
        const result = await h.service.publishApplication(id);

        expect(result.success).toBe(shouldPublish);
        if (shouldPublish) {
          const stored = JSON.parse(
            h.store.readInspectorEvaluation(LIST_KEY, 1) ?? "{}",
          );
          expect(stored.summary.assessment.overall).toBe("incomplete");
          expect(stored.summary.status).toBe("pass");
        } else {
          if (result.success || "publication" in result) return;
          expect(result.error).toContain("INSPECTOR_GATE_INCOMPLETE");
          expect(h.store.getHighestStoredSequence(LIST_KEY)).toBeNull();
        }
      } finally {
        cleanup(h.authoringDir, h.publicationDir);
      }
    }
  });

  it("keeps an explicit broken fixture publishable under the gate", async () => {
    const h = publisher({
      config: signingConfig({ defects: ["missing_operator_email"] }),
      inspector: stubInspector("failed"),
      gate: GATE,
    });
    try {
      const id = submitAndApprove(h.service, applicant(TEST_CERT, "broken"));
      const result = await h.service.publishApplication(id);

      expect(result.success, result.success ? "" : result.error).toBe(true);
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
      const fixture = JSON.parse(
        h.store.readFixtureMetadata(LIST_KEY, 1) ?? "{}",
      );
      expect(fixture.fixtureMode).toBe("intentionally-broken");
      expect(fixture.selectedDefects).toContain("missing_operator_email");
      expect(
        fixture.mutations.some(
          (mutation: { applied: boolean }) => mutation.applied,
        ),
      ).toBe(true);
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("reports a post-commit evidence failure without fabricating a pass", async () => {
    const h = publisher({ inspector: stubInspector("conformant") });
    try {
      vi.spyOn(h.store, "writeInspectorEvaluation").mockImplementation(() => {
        throw new Error("disk full");
      });
      const id = submitAndApprove(h.service, applicant(TEST_CERT, "evidence"));
      const result = await h.service.publishApplication(id);

      expect(result.success, result.success ? "" : result.error).toBe(true);
      if (!result.success) return;
      expect(result.warning).toContain("could not be stored");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
      expect(h.store.readInspectorEvaluation(LIST_KEY, 1)).toBeNull();
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("serializes competing updates so no two commit the same sequence", async () => {
    const h = publisher({ inspector: stubInspector("conformant") });
    try {
      const first = submitAndApprove(h.service, applicant(TEST_CERT, "a"));
      const second = submitAndApprove(h.service, applicant(TEST_CERT, "b"));

      const [a, b] = await Promise.all([
        h.service.publishApplication(first),
        h.service.publishApplication(second),
      ]);
      expect(a.success, a.success ? "" : a.error).toBe(true);
      expect(b.success, b.success ? "" : b.error).toBe(true);
      if (!a.success || !b.success) return;

      const sequences = [
        a.data.publication?.sequenceNumber,
        b.data.publication?.sequenceNumber,
      ].sort((left, right) => (left ?? 0) - (right ?? 0));
      expect(sequences).toEqual([1, 2]);
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(2);
      const firstXml = await h.store.loadVersionBytes(LIST_KEY, 1, "signature");
      const secondXml = await h.store.loadVersionBytes(
        LIST_KEY,
        2,
        "signature",
      );
      expect(firstXml).not.toBe(secondXml);
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });
});

/* ------------------------------------------------------------------ */
/* TS 119 612                                                          */
/* ------------------------------------------------------------------ */

const TSL_KEY = "it_preflight_operator";
const TSL_OPERATOR = "Preflight Test Operator";

interface TslHarness {
  readonly root: string;
  readonly store: TrustedListStore;
  readonly service: TslApplicationService;
  readonly configs: Map<string, TrustedListConfigEntry>;
}

function tslHarness(
  options: {
    inspector?: InspectorClient | null;
    gate?: InspectorGatePolicy;
    operatorName?: string;
  } = {},
): TslHarness {
  const root = tmp("tlp-preflight-tsl-");
  const signer = mintCertificate({
    commonName: "signer",
    organisation: TSL_OPERATOR,
    country: "IT",
    trustedListProfile: true,
  });
  const provider = mintCertificate({
    commonName: "provider",
    organisation: "Example Provider SpA",
    country: "IT",
  });
  if (!signer || !provider)
    throw new Error("openssl is required for this test");
  const keyFile = join(root, "signing.key");
  const certFile = join(root, "signing.crt");
  writeFileSync(keyFile, signer.privateKeyPem);
  writeFileSync(certFile, signer.certificatePem);
  const certificateDer = Buffer.from(
    new X509Certificate(signer.certificatePem).raw,
  ).toString("base64");
  const config: TrustedListConfigEntry = {
    standard: "TS 119 612",
    listKey: TSL_KEY,
    schemeOperatorName: options.operatorName ?? TSL_OPERATOR,
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "op@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: `IT:${options.operatorName ?? TSL_OPERATOR}`,
    schemeTerritory: "IT",
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri: `https://example.it/${TSL_KEY}/trusted-list.xml`,
    lotlPointer: defaultLotlPointer([certificateDer], [TSL_OPERATOR]),
    keyFile,
    certFile,
    allowedServiceProfiles: ["eaa-providers"],
  };
  const configs = new Map([[TSL_KEY, config]]);
  const store = new TrustedListStore({
    publicationDir: join(root, "publications"),
  });
  const service = new TslApplicationService({
    applications: new TslApplicationStore({
      applicationsDir: join(root, "applications"),
    }),
    store,
    trustedListConfig: (listKey) => configs.get(listKey),
    inspector: options.inspector ?? null,
    inspectorGate: options.gate,
  });
  return { root, store, service, configs };
}

function submitTsl(h: TslHarness, providerPem: string) {
  const parsed = parseTslSubmission(
    {
      listKey: TSL_KEY,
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
      certificatePem: providerPem,
      evidence: "Decree 123/2026 recognises this provider.",
    },
    {
      family: "eaa-providers",
      trustedLists: [...h.configs.values()],
      submittedAt: "2026-08-03T10:00:00Z",
    },
  );
  if (!parsed.ok) throw new Error("submission rejected in test");
  const record = h.service.submit(parsed.value);
  expect(h.service.approve(record.id).ok).toBe(true);
  return record.id;
}

describe("TS 119 612 preflight and commit boundary", () => {
  it("blocks a failed XML candidate before the store", async () => {
    const h = tslHarness({
      inspector: stubInspector("failed", { xml: true }),
      gate: GATE,
    });
    try {
      const provider = mintCertificate({
        commonName: "provider",
        organisation: "Example Provider SpA",
        country: "IT",
      });
      if (!provider) throw new Error("openssl is required for this test");
      const id = submitTsl(h, provider.certificatePem);
      const result = await h.service.publish(id);

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(
        "inspector" in result
          ? result.inspector?.summary.assessment?.overall
          : undefined,
      ).toBe("failed");
      expect(h.store.getHighestStoredSequence(TSL_KEY)).toBeNull();
      expect(h.service.get(id)?.state).toBe("approved");
    } finally {
      cleanup(h.root);
    }
  });

  it("publishes under the gate when unavailability is allowed, and records it", async () => {
    const h = tslHarness({
      inspector: unavailableInspector(),
      gate: GATE,
    });
    try {
      const provider = mintCertificate({
        commonName: "provider",
        organisation: "Example Provider SpA",
        country: "IT",
      });
      if (!provider) throw new Error("openssl is required for this test");
      const id = submitTsl(h, provider.certificatePem);
      const result = await h.service.publish(id);

      expect(result.ok, result.error).toBe(true);
      expect(h.store.getHighestStoredSequence(TSL_KEY)).toBe(1);
      const evaluation = h.store.readInspectorEvaluation(TSL_KEY, 1);
      expect(evaluation).not.toBeNull();
      const summary = JSON.parse(evaluation ?? "{}").summary;
      expect(summary.status).toBe("unavailable");
      expect(summary.assessment.overall).toBe("unavailable");
    } finally {
      cleanup(h.root);
    }
  });

  it("rejects a locally invalid XML candidate before the store", async () => {
    const h = tslHarness({
      inspector: null,
      operatorName: "Different Operator",
    });
    try {
      const provider = mintCertificate({
        commonName: "provider",
        organisation: "Example Provider SpA",
        country: "IT",
      });
      if (!provider) throw new Error("openssl is required for this test");
      const id = submitTsl(h, provider.certificatePem);
      const result = await h.service.publish(id);

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("LOCAL_PREFLIGHT_FAILED");
      expect(
        "findings" in result ? result.findings?.length : 0,
      ).toBeGreaterThan(0);
      expect(h.store.getHighestStoredSequence(TSL_KEY)).toBeNull();
      expect(h.service.get(id)?.state).toBe("approved");
    } finally {
      cleanup(h.root);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Creation, CLI publish and web error surfaces                        */
/* ------------------------------------------------------------------ */

function walletAuthoringInput(serviceCertPem: string): AuthoringInput {
  return {
    schemeOperator: {
      name: [{ lang: "en", value: "Test" }],
      postalAddress: [
        { lang: "en", StreetAddress: "1 Scheme Street", Country: "IT" },
      ],
      electronicAddress: [
        { lang: "en", uriValue: "mailto:trustedlists@scheme.example" },
        { lang: "en", uriValue: "https://scheme.example" },
      ],
    },
    scheme: {
      schemeName: [{ lang: "en", value: "Test Wallet Providers List" }],
      schemeTerritory: "EU",
      distributionPoints: ["https://scheme.example/latest"],
      schemeInformationURI: [
        { lang: "en", uriValue: "https://scheme.example/scheme" },
        { lang: "en", uriValue: "https://scheme.example/practice-statement" },
      ],
      policyUri: "https://scheme.example/policy",
    },
    listIssueDateTime: "2026-01-01T00:00:00Z",
    nextUpdate: "2026-07-01T00:00:00Z",
    loTESequenceNumber: 1,
    entities: [
      {
        teName: [{ lang: "en", value: "Test Provider" }],
        tePostalAddress: [
          { lang: "en", StreetAddress: "2 Provider Street", Country: "IT" },
        ],
        teElectronicAddress: [
          { lang: "en", uriValue: "mailto:trust@provider.example" },
        ],
        teInformationURI: [
          {
            lang: "en",
            uriValue:
              "http://uri.etsi.org/19602/ListOfTrustedEntities/WalletProvider/IT",
          },
        ],
        services: [
          {
            serviceTypeIdentifier:
              "http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance",
            serviceName: [{ lang: "en", value: "Wallet Issuance" }],
            serviceDigitalIdentity: {
              x509Certificates: [certificateDerBase64(serviceCertPem)],
            },
            serviceUniqueIdentifier: "https://provider.example/service/1",
          },
        ],
      },
    ],
  };
}

async function testSigningKey(): Promise<globalThis.CryptoKey> {
  const privateKey = createPrivateKey(readFileSync(TEST_KEY_PATH, "utf-8"));
  return globalThis.crypto.subtle.importKey(
    "jwk",
    privateKey.export({ format: "jwk" }) as JsonWebKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/**
 * The healthy document is compiled with the test signing certificate, then the
 * service certificate is swapped before signing. That is the only way to reach
 * the signed-artifact route with a profile violation: the administrative
 * compiler would otherwise refuse it before the CLI is involved.
 */
async function signedWalletLote(
  serviceCertPem: string = TEST_CERT,
): Promise<string> {
  const { document } = compileForProfile(
    "wallet-providers",
    walletAuthoringInput(TEST_CERT),
  );
  if (serviceCertPem !== TEST_CERT) {
    const service =
      document.LoTE.TrustedEntitiesList![0]!.TrustedEntityServices[0]!
        .ServiceInformation;
    service.ServiceDigitalIdentity.X509Certificates = [
      { val: certificateDerBase64(serviceCertPem) },
    ];
  }
  const signed = await sign({
    document,
    key: await testSigningKey(),
    certificatePem: TEST_CERT,
    signingTime: new Date("2026-01-01T00:00:00Z"),
  });
  return signed.compact;
}

/**
 * Annex H is the TS 119 602 profile that publishes a service status, so it is
 * the one a withdrawal can act on.
 */
function pubEaaApplicant(suffix: string): PubEAAProviderApplicantData {
  return {
    entityName: "Test",
    entityStreetAddress: "1 Entity Street",
    entityLocality: "Rome",
    entityPostalCode: "00100",
    entityCountry: "IT",
    entityInformationURI: "https://entity.example/policies",
    entityEmail: "trust@entity.example",
    entityTelephone: "+39 02 1234567",
    responsibleMemberState: "IT",
    registrationIdentifier: "NTRIT-0000123456",
    legalBasisReference: "OJ:EU32024R1183",
    services: [
      {
        serviceType: "issuance",
        serviceName: `Issuance ${suffix}`,
        certificatePem: TEST_CERT,
      },
    ],
  };
}

function listCreationRequest(): Parameters<typeof createTrustedList>[0] {
  return {
    family: "wallet-providers",
    schemeName: "Test Wallet Providers List",
    schemeOperatorName: "Test",
    schemeTerritory: "EU",
    schemeOperatorStreet: "1 Scheme Street",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "trustedlists@scheme.example",
    baseUrl: "https://scheme.example",
    keyFile: TEST_KEY_PATH,
    certFile: TEST_CERT_PATH,
    defects: [],
  };
}

function xmlCreationRequest(
  keyFile: string,
  certFile: string,
  certificateDer: string,
): CreateTrustedListRequest {
  return {
    schemeOperatorName: TSL_OPERATOR,
    schemeTerritory: "IT",
    schemeName: "Preflight Test Trusted List",
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorPostalCode: "00100",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "op@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeInformationUri: "https://example.it/scheme",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri: "https://example.it/list/trusted-list.xml",
    lotlCertificatesBase64Der: [certificateDer],
    lotlSchemeOperatorNames: [TSL_OPERATOR],
    keyFile,
    certFile,
    allowedServiceProfiles: ["eaa-providers"],
    defects: [],
  };
}

describe("creation routes and CLI publish preflight", () => {
  it("refuses a TS 119 602 list creation under a failed gate without writing", async () => {
    const h = publisher({ inspector: stubInspector("conformant") });
    const signingConfigPath = join(h.authoringDir, "signing.json");
    try {
      const result = await createTrustedList(listCreationRequest(), {
        publicationStore: h.store,
        signingConfigPath,
        inspectorClient: stubInspector("failed"),
        inspectorGate: GATE,
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(result.inspector?.summary.assessment?.overall).toBe("failed");
      expect(h.store.getHighestStoredSequence("eu_test")).toBeNull();
      expect(existsSync(signingConfigPath)).toBe(false);
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("refuses a TS 119 612 list creation under a failed gate without writing", async () => {
    const h = tslHarness();
    try {
      const certificatePem = readFileSync(join(h.root, "signing.crt"), "utf-8");
      const certificateDer = Buffer.from(
        new X509Certificate(certificatePem).raw,
      ).toString("base64");
      const signingConfigPath = join(h.root, "signing.yaml");
      const result = await createTrustedListList(
        xmlCreationRequest(
          join(h.root, "signing.key"),
          join(h.root, "signing.crt"),
          certificateDer,
        ),
        {
          store: h.store,
          signingConfigPath,
          inspectorClient: stubInspector("failed", { xml: true }),
          inspectorGate: GATE,
        },
      );

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(
        "inspector" in result
          ? result.inspector?.summary.assessment?.overall
          : undefined,
      ).toBe("failed");
      expect(
        h.store.getHighestStoredSequence(
          deriveListKeyFromParts("IT", TSL_OPERATOR),
        ),
      ).toBeNull();
      expect(existsSync(signingConfigPath)).toBe(false);
    } finally {
      cleanup(h.root);
    }
  });

  it("refuses a withdrawal under a failed gate without a new version", async () => {
    const h = publisher({
      config: signingConfig({ family: "pub-eaa-providers" }),
      inspector: stubInspector("conformant"),
    });
    try {
      const app = h.service.createApp(
        LIST_KEY,
        pubEaaApplicant("withdraw"),
        "pub-eaa-providers",
      );
      expect(h.service.approve(app.id).success).toBe(true);
      const id = app.id;
      const published = await h.service.publishApplication(id);
      expect(published.success, published.success ? "" : published.error).toBe(
        true,
      );

      const gated = new ApplicationService(
        new AuthoringStore({ authoringDir: h.authoringDir }),
        h.store,
        signingConfig({ family: "pub-eaa-providers" }),
        null,
        stubInspector("failed"),
        GATE,
      );
      const result = await gated.withdrawApplication(id);

      expect(result.success).toBe(false);
      if (result.success || "publication" in result) return;
      expect(result.errorCode).toBe("INSPECTOR_GATE_REJECTED");
      expect(result.inspector?.summary.assessment?.overall).toBe("failed");
      expect(h.store.getHighestStoredSequence(LIST_KEY)).toBe(1);
      expect(
        await h.store.loadVersionBytes(LIST_KEY, 2, "manifest"),
      ).toBeNull();
      expect(gated.getApplication(id)?.state).toBe("published");
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("refuses a supersession under a failed gate without a new version", async () => {
    const h = tslHarness({
      inspector: stubInspector("conformant", { xml: true }),
    });
    try {
      const provider = mintCertificate({
        commonName: "provider",
        organisation: "Example Provider SpA",
        country: "IT",
      });
      if (!provider) throw new Error("openssl is required for this test");
      const id = submitTsl(h, provider.certificatePem);
      const published = await h.service.publish(id);
      expect(published.ok, published.error).toBe(true);

      const gated = new TslApplicationService({
        applications: new TslApplicationStore({
          applicationsDir: join(h.root, "applications"),
        }),
        store: h.store,
        trustedListConfig: (listKey) => h.configs.get(listKey),
        inspector: stubInspector("failed", { xml: true }),
        inspectorGate: GATE,
      });
      const result = await gated.supersede(id);

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(
        "inspector" in result
          ? result.inspector?.summary.assessment?.overall
          : undefined,
      ).toBe("failed");
      expect(h.store.getHighestStoredSequence(TSL_KEY)).toBe(1);
      expect(gated.get(id)?.state).toBe("published");
    } finally {
      cleanup(h.root);
    }
  });

  it("refuses an externally signed profile violation without writing", async () => {
    const dir = tmp("tlp-cli-preflight-");
    const store = new PublicationStore({ publicationDir: dir });
    try {
      const result = await publishSignedLote({
        compactJws: await signedWalletLote(WRONG_USAGE_CERT),
        certificatePem: TEST_CERT,
        publicationStore: store,
        inspectorClient: stubInspector("conformant"),
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.code).toBe("PROFILE_VALIDATION_FAILED");
      expect(result.findings?.length).toBeGreaterThan(0);
      expect(store.getHighestStoredSequence("eu_test")).toBeNull();
      expect(store.readInspectorEvaluation("eu_test", 1)).toBeNull();
    } finally {
      cleanup(dir);
    }
  });

  it("gates the externally signed artifact before the store commit", async () => {
    const dir = tmp("tlp-cli-gate-");
    const store = new PublicationStore({ publicationDir: dir });
    try {
      const result = await publishSignedLote({
        compactJws: await signedWalletLote(),
        certificatePem: TEST_CERT,
        publicationStore: store,
        inspectorClient: stubInspector("failed"),
        inspectorGate: GATE,
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(result.inspector?.summary.assessment?.overall).toBe("failed");
      expect(store.getHighestStoredSequence("eu_test")).toBeNull();
      expect(store.readInspectorEvaluation("eu_test", 1)).toBeNull();
    } finally {
      cleanup(dir);
    }
  });

  it("records Inspector evidence for a successful signed publication", async () => {
    const dir = tmp("tlp-cli-evidence-");
    const store = new PublicationStore({ publicationDir: dir });
    try {
      const result = await publishSignedLote({
        compactJws: await signedWalletLote(),
        certificatePem: TEST_CERT,
        publicationStore: store,
        inspectorClient: stubInspector("conformant"),
      });

      expect(result.success, result.success ? "" : result.error).toBe(true);
      if (!result.success) return;
      expect(result.publication.sequenceNumber).toBe(1);
      expect(
        JSON.parse(store.readInspectorEvaluation("eu_test", 1) ?? "{}").summary
          .status,
      ).toBe("pass");
    } finally {
      cleanup(dir);
    }
  });

  it("reports a failed Inspector-evidence write on list creation", async () => {
    const h = publisher({ inspector: stubInspector("conformant") });
    try {
      vi.spyOn(h.store, "writeInspectorEvaluation").mockImplementation(() => {
        throw new Error("disk full");
      });
      const result = await createTrustedList(listCreationRequest(), {
        publicationStore: h.store,
        signingConfigPath: join(h.authoringDir, "signing.json"),
        inspectorClient: stubInspector("conformant"),
      });

      expect(result.success, result.success ? "" : result.error).toBe(true);
      if (!result.success) return;
      expect(result.warning).toContain("could not be stored");
      expect(h.store.getHighestStoredSequence("eu_test")).toBe(1);
      expect(h.store.readInspectorEvaluation("eu_test", 1)).toBeNull();
    } finally {
      cleanup(h.authoringDir, h.publicationDir);
    }
  });

  it("carries structured refusal details on a JSON create route", async () => {
    const root = tmp("tlp-web-structured-");
    const server = createWebServer({
      publicationDir: join(root, "publications"),
      host: "127.0.0.1",
      dataCollectionGui: true,
      authoringDir: join(root, "authoring"),
      adminToken: "test-token",
      signingConfigPath: join(root, "signing.json"),
      certificatesDir: join(root, "certificates"),
      /* Unreachable by construction, so the gate sees an unavailable verdict. */
      inspectorBaseUrl: "http://127.0.0.1:1",
      inspectorGate: {
        mode: "block-on-fail",
        onUnavailable: "block",
        onIncomplete: "block",
      },
    });
    try {
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as AddressInfo;
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/admin/lists`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer test-token",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            family: "wallet-providers",
            schemeName: "Test Wallet Providers List",
            schemeOperatorName: "Test",
            schemeTerritory: "EU",
            schemeOperatorStreet: "1 Scheme Street",
            schemeOperatorCountry: "IT",
            schemeOperatorEmail: "trustedlists@scheme.example",
            baseUrl: "https://scheme.example",
            keyFile: TEST_KEY_PATH,
            certFile: TEST_CERT_PATH,
          }),
        },
      );

      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: string;
        message: string;
        code?: string;
        inspector?: { summary?: { assessment?: { overall?: string } } };
      };
      expect(body.error).toBe("bad_request");
      expect(body.message).toContain("INSPECTOR_GATE_UNAVAILABLE");
      expect(body.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(body.inspector?.summary?.assessment?.overall).toBe("unavailable");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup(root);
    }
  });
});
