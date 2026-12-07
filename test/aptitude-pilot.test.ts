/**
 * APTITUDE PR #135 pilot profile tests.
 *
 * All fixtures are local: signatures use test/fixtures material, publications
 * write into a temporary directory, and the Inspector integration is disabled.
 * The pilot JWS is additionally verified with `jose` independently of this
 * Publisher's verifier, so two new implementations agreeing is not the only
 * evidence.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPrivateKey, createPublicKey } from "node:crypto";
import * as jose from "jose";
import type { Server } from "node:http";
import { compileForProfile } from "../src/core/compile/compile.js";
import { compileAptitudeLote } from "../src/core/compile/aptitude.js";
import {
  sign,
  certificateSha256Thumbprint,
} from "../src/core/signing/signing.js";
import { verifyPilotLote } from "../src/core/verification/pilot-verification.js";
import {
  APTITUDE_EAA_LOTE_TYPE,
  APTITUDE_PILOT_PROFILE,
  APTITUDE_PILOT_SOURCE_REVISION,
  APTITUDE_WRPRC_STATUS_DETN,
  DEFAULT_PUBLICATION_PROFILE,
  PILOT_PROFILE_FAMILIES,
  PILOT_PROFILE_REGISTRY,
  getPilotProfile,
  pilotProfileForLoTEType,
  type PilotProfileFamily,
} from "../src/core/profiles/aptitude-pr135-1941b7f.js";
import {
  APTITUDE_LOTE_REQUIREMENTS,
  preflightAptitudeLote,
} from "../src/core/publication/aptitude-preflight.js";
import { publishSignedLote } from "../src/core/publication/external-publication.js";
import { PublicationStore } from "../src/core/publication/store.js";
import { addUtcCalendarMonths } from "../src/core/model/calendar.js";
import {
  certificateDerBase64,
  toUtcDateTime,
} from "../src/core/model/lexical.js";
import { subjectKeyIdentifierBase64 } from "../src/core/model/x509-ski.js";
import type {
  AuthoringInput,
  AuthoringService,
  AuthoringServiceHistoryInstance,
} from "../src/core/model/authoring.js";
import type { LoTEDocument } from "../src/core/model/types.js";
import { buildAptitudeOjaTemplate } from "../src/core/pilot/oja-template.js";
import { createWebServer } from "../src/web/server.js";

const FIXTURES = resolve(import.meta.dirname, "fixtures");
const TEST_CERT = readFileSync(join(FIXTURES, "test-cert.pem"), "utf-8");
const TEST_KEY = readFileSync(join(FIXTURES, "test-key.pem"), "utf-8");
const TEST_CERT2 = readFileSync(join(FIXTURES, "test-cert2.pem"), "utf-8");
const SERVICE_CERT = readFileSync(
  join(FIXTURES, "test-service-direct.pem"),
  "utf-8",
);
const SERVICE_CERT2 = readFileSync(
  join(FIXTURES, "test-service-issuing-ca.pem"),
  "utf-8",
);
/** A fixed clock inside every fixture certificate's validity window. */
const CLOCK = new Date("2026-12-02T12:00:00Z");
const OJA_URI = "https://oja.aptitude.example/publications/test";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf-8");
}

async function signingKey(): Promise<globalThis.CryptoKey> {
  const key = createPrivateKey(TEST_KEY);
  return crypto.subtle.importKey(
    "jwk",
    key.export({ format: "jwk" }),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  ) as Promise<globalThis.CryptoKey>;
}

function pilotServiceTypes(family: PilotProfileFamily): string[] {
  const profile = getPilotProfile(family);
  if (profile.allowedServiceTypes) return [...profile.allowedServiceTypes];
  return [
    "http://aptitude-consortium.github.io/SvcType/mDL/Issuance",
    "http://aptitude-consortium.github.io/SvcType/mDL/Revocation",
  ];
}

function serviceCertificate(family: PilotProfileFamily): string {
  return family === "wrpac-providers" ? SERVICE_CERT2 : SERVICE_CERT;
}

function buildInput(
  family: PilotProfileFamily,
  sequenceNumber = 1,
  options: {
    differentRevocationCertificate?: boolean;
    schemeInformationUris?: string[];
  } = {},
): AuthoringInput {
  const profile = getPilotProfile(family);
  const issuanceCertificate = certificateDerBase64(serviceCertificate(family));
  const revocationCertificate = certificateDerBase64(
    options.differentRevocationCertificate
      ? SERVICE_CERT2
      : serviceCertificate(family),
  );
  const history: AuthoringServiceHistoryInstance[] = [
    {
      serviceName: [{ lang: "en", value: "Withdrawn service" }],
      x509Skis: [subjectKeyIdentifierBase64(issuanceCertificate)],
      serviceStatus: profile.serviceStatuses?.withdrawn ?? "",
      statusStartingTime: toUtcDateTime(
        new Date(CLOCK.getTime() - 30 * 24 * 60 * 60 * 1000),
      ),
    },
  ];
  const services: AuthoringService[] = pilotServiceTypes(family).map(
    (serviceTypeIdentifier, index) => ({
      serviceTypeIdentifier,
      serviceName: [{ lang: "en", value: `Service ${index}` }],
      serviceDigitalIdentity: {
        x509Certificates: [
          index === 1 ? revocationCertificate : issuanceCertificate,
        ],
      },
      ...(profile.requiresServiceUniqueIdentifier
        ? { serviceUniqueIdentifier: "https://pilot.example/wallet/one" }
        : {}),
      ...(profile.requiresServiceSupplyPoint
        ? {
            serviceSupplyPoints: [
              { uriValue: "https://pilot.example/register" },
            ],
          }
        : {}),
      ...(profile.family === "pub-eaa-providers"
        ? {
            serviceStatus: profile.serviceStatuses?.notified,
            statusStartingTime: toUtcDateTime(CLOCK),
            serviceHistory: history,
          }
        : {}),
    }),
  );

  return {
    schemeOperator: {
      name: [{ lang: "en", value: "Test" }],
      postalAddress: [
        { lang: "en", StreetAddress: "1 Scheme Street", Country: "BE" },
      ],
      electronicAddress: [
        { lang: "en", uriValue: "mailto:test@example.eu" },
        { lang: "en", uriValue: "https://scheme.example.eu" },
      ],
    },
    scheme: {
      schemeName: [{ lang: "en", value: "Test Aptitude List" }],
      schemeTerritory: "EU",
      schemeInformationURI: (options.schemeInformationUris ?? [OJA_URI]).map(
        (uriValue) => ({ lang: "en", uriValue }),
      ),
      distributionPoints: [],
      policyUri: "https://pilot.example/policy",
    },
    listIssueDateTime: toUtcDateTime(CLOCK),
    nextUpdate: toUtcDateTime(addUtcCalendarMonths(CLOCK, 5)),
    loTESequenceNumber: sequenceNumber,
    entities: [
      {
        teName: [{ lang: "en", value: "Test" }],
        teTradeName: [
          { lang: "en", value: "EU:TEST-PILOT-001" },
          ...(profile.requiresLegalBasisReference
            ? [{ lang: "en", value: "OJ:EU:32024R1183" }]
            : []),
        ],
        tePostalAddress: [
          { lang: "en", StreetAddress: "10 Entity Street", Country: "IT" },
        ],
        teElectronicAddress: [
          { lang: "en", uriValue: "mailto:entity@example.eu" },
          { lang: "en", uriValue: "https://entity.example.eu" },
          { lang: "en", uriValue: "tel:+390212345678" },
        ],
        teInformationURI: [
          { lang: "en", uriValue: "https://entity.example.eu/policies" },
          { lang: "en", uriValue: `${profile.roleUriPrefix}/IT` },
        ],
        services,
      },
    ],
  };
}

function headerOf(compact: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(compact.split(".")[0]!, "base64url").toString("utf-8"),
  ) as Record<string, unknown>;
}

async function signedPilot(
  family: PilotProfileFamily,
  sequenceNumber = 1,
  input = buildInput(family, sequenceNumber),
): Promise<{ document: LoTEDocument; compact: string }> {
  const compiled = compileAptitudeLote(family, input);
  const signed = await sign({
    document: compiled.document,
    key: await signingKey(),
    certificatePem: TEST_CERT,
    signingTime: CLOCK,
    profile: APTITUDE_PILOT_PROFILE,
  });
  return { document: compiled.document, compact: signed.compact };
}

function pilotStore(): PublicationStore {
  return new PublicationStore({ publicationDir: tmp("tlp-aptitude-store-") });
}

async function publishPilot(
  store: PublicationStore,
  family: PilotProfileFamily,
  sequenceNumber = 1,
  options: {
    compact?: string;
    certificatePem?: string;
    signerCertificates?: readonly string[];
    pilotFamily?: PilotProfileFamily;
    ojaPublicationUri?: string;
    clock?: Date;
  } = {},
) {
  const signed =
    options.compact !== undefined
      ? { compact: options.compact }
      : await signedPilot(family, sequenceNumber);
  return publishSignedLote({
    compactJws: signed.compact,
    certificatePem: options.certificatePem ?? TEST_CERT,
    publicationProfile: APTITUDE_PILOT_PROFILE,
    pilotFamily: options.pilotFamily ?? family,
    pilotSignerCertificates: options.signerCertificates ?? [TEST_CERT],
    ojaPublicationUri: options.ojaPublicationUri ?? OJA_URI,
    publicationStore: store,
    inspectorClient: null,
    clock: options.clock ?? CLOCK,
  });
}

async function expectNoStoreMutation(
  store: PublicationStore,
  listKey: string,
): Promise<void> {
  expect(store.getHighestStoredSequence(listKey)).toBeNull();
  expect(await store.loadVersionBytes(listKey, 1, "manifest")).toBeNull();
}

function startServer(dir: string): Promise<{ server: Server; base: string }> {
  const server = createWebServer({ publicationDir: dir });
  const {
    promise,
    resolve: resolveServer,
    reject,
  } = Promise.withResolvers<{
    server: Server;
    base: string;
  }>();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address === null || typeof address === "string") {
      reject(new Error("no server address"));
      return;
    }
    resolveServer({ server, base: `http://127.0.0.1:${address.port}` });
  });
  return promise;
}

function closeServer(server: Server): Promise<void> {
  const { promise, resolve: resolveClose } = Promise.withResolvers<void>();
  server.close(() => resolveClose());
  return promise;
}

describe("Aptitude pilot profile registry", () => {
  it("versions seven JSON types and leaves the strict ETSI default intact", () => {
    expect(PILOT_PROFILE_FAMILIES).toHaveLength(7);
    expect(
      new Set(
        PILOT_PROFILE_FAMILIES.map(
          (family) => PILOT_PROFILE_REGISTRY[family].loTEType,
        ),
      ).size,
    ).toBe(7);
    expect(APTITUDE_EAA_LOTE_TYPE).toBe(
      "http://aptitude-consortium.github.io/LoTEType/EAAProvidersList",
    );
    expect(APTITUDE_WRPRC_STATUS_DETN).toBe(
      "http://uri.etsi.org/19602/WRPRCProvidersList/StatusDetn/EU",
    );
    expect(
      pilotProfileForLoTEType(
        "http://uri.etsi.org/19602/LoTEType/EUQEAAProvidersList",
      ),
    ).toBeUndefined();
    expect(DEFAULT_PUBLICATION_PROFILE).toBe("etsi-ts119602-v1.1.1");
    expect(APTITUDE_PILOT_SOURCE_REVISION).toBe(
      "1941b7f7bae424ca99fb7365ab771ef8eff367f7",
    );
  });

  it("never infers pilot mode from a family or type alone", () => {
    const pid = getPilotProfile("pid-providers");
    expect(pid.profileId).toBe(APTITUDE_PILOT_PROFILE);
    expect(pid.strictFamily).toBe("pid-providers");
    expect(getPilotProfile("aptitude-eaa-providers").strictFamily).toBeNull();
  });
});

describe("Aptitude pilot compile and signing", () => {
  it.each(PILOT_PROFILE_FAMILIES)(
    "signs and independently verifies the %s type",
    async (family) => {
      const { document, compact } = await signedPilot(family);
      const header = headerOf(compact);
      expect(Object.keys(header).sort()).toEqual(["alg", "iat", "x5t#S256"]);
      expect(header["alg"]).toBe("ES256");
      expect(Number.isInteger(header["iat"])).toBe(true);
      expect(header["x5c"]).toBeUndefined();
      expect(header["kid"]).toBeUndefined();
      expect(header["x5u"]).toBeUndefined();
      expect(header["x5t#S256"]).toBe(certificateSha256Thumbprint(TEST_CERT));

      const verified = await verifyPilotLote({
        compactJws: compact,
        signerCertificatesPem: [TEST_CERT],
        clock: CLOCK,
        expectedLoTEType: getPilotProfile(family).loTEType,
      });
      expect(verified.findings.map((finding) => finding.message)).toEqual([]);
      expect(verified.valid).toBe(true);

      /* Independent verification: jose, public certificate, no Publisher code. */
      const publicKey = createPublicKey(TEST_CERT);
      const independent = await jose.compactVerify(compact, publicKey);
      const payload = JSON.parse(
        Buffer.from(independent.payload).toString("utf-8"),
      ) as LoTEDocument;
      expect(payload.LoTE.ListAndSchemeInformation.LoTEType).toBe(
        getPilotProfile(family).loTEType,
      );
      expect(payload).toEqual(document);

      const preflight = preflightAptitudeLote(document, {
        clock: CLOCK,
        highestStoredSequence: null,
        ojaPublicationUri: OJA_URI,
      });
      expect(
        preflight.findings.map(
          (finding) => `${finding.requirement}: ${finding.message}`,
        ),
      ).toEqual([]);
      expect(preflight.checked).toEqual(
        APTITUDE_LOTE_REQUIREMENTS.filter(
          (requirement) => requirement.coverage === "checked",
        ).map((requirement) => requirement.id),
      );
      /*
        A pilot pass never claims a strict Annex pass: the deliberate omission
        of the self-pointer (and related archive arrangements) is reported.
      */
      if (getPilotProfile(family).strictFamily === null) {
        expect(preflight.strictDeviations[0]).toContain(
          "no TS 119 602 Annex D-I counterpart",
        );
      } else {
        expect(preflight.strictDeviations.length).toBeGreaterThan(0);
        expect(preflight.strictDeviations[0]).toContain(
          "strict Annex deviation:",
        );
      }
    },
  );

  it("emits no prohibited list-level components", () => {
    for (const family of PILOT_PROFILE_FAMILIES) {
      const { document } = compileAptitudeLote(family, buildInput(family));
      const information = document.LoTE.ListAndSchemeInformation;
      expect(information.PointersToOtherLoTE).toBeUndefined();
      expect(information.DistributionPoints).toBeUndefined();
      expect(information.SchemeExtensions).toBeUndefined();
    }
  });

  it("allows the ServiceUniqueIdentifier extension only for Wallet Providers", () => {
    for (const family of PILOT_PROFILE_FAMILIES) {
      const { document } = compileAptitudeLote(family, buildInput(family));
      const services =
        document.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityServices ?? [];
      for (const service of services) {
        if (family === "wallet-providers")
          expect(
            service.ServiceInformation.ServiceInformationExtensions,
          ).toBeDefined();
        else
          expect(
            service.ServiceInformation.ServiceInformationExtensions,
          ).toBeUndefined();
      }
    }
  });

  it("keeps PuB-EAA status and history inside the current list", () => {
    const { document } = compileAptitudeLote(
      "pub-eaa-providers",
      buildInput("pub-eaa-providers"),
    );
    const information = document.LoTE.ListAndSchemeInformation;
    expect(information.HistoricalInformationPeriod).toBe(65535);
    const services =
      document.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityServices ?? [];
    expect(services.length).toBeGreaterThan(0);
    for (const service of services) {
      expect(service.ServiceInformation.ServiceStatus).toBe(
        "http://uri.etsi.org/19602/PubEAAProvidersList/SvcStatus/notified",
      );
      expect(service.ServiceHistory?.length).toBe(1);
      expect(
        service.ServiceHistory?.[0]?.ServiceDigitalIdentity.X509Certificates,
      ).toBeUndefined();
      expect(
        service.ServiceHistory?.[0]?.ServiceDigitalIdentity.X509SKIs?.length,
      ).toBe(1);
      expect(
        service.ServiceHistory?.[0]?.ServiceTypeIdentifier,
      ).toBeUndefined();
    }
  });

  it("omits TrustedEntitiesList when no entity is listed", () => {
    const input = buildInput("pid-providers");
    input.entities = [];
    const { document } = compileAptitudeLote("pid-providers", input);
    expect(document.LoTE.TrustedEntitiesList).toBeUndefined();
    const preflight = preflightAptitudeLote(document, { clock: CLOCK });
    expect(preflight.findings).toEqual([]);
  });
});

describe("Aptitude pilot publication and serving", () => {
  it("publishes a pilot version before any store mutation and serves it as application/jwt", async () => {
    const store = pilotStore();
    const first = await publishPilot(store, "pid-providers", 1);
    expect(first.success, first.success ? "" : first.error).toBe(true);
    if (!first.success) return;
    expect(first.publicationProfile).toBe(APTITUDE_PILOT_PROFILE);
    expect(first.publication.manifest.publicationProfile).toBe(
      APTITUDE_PILOT_PROFILE,
    );
    expect(first.publication.manifest.mediaType).toBe("application/jwt");
    expect(first.strictDeviations.length).toBeGreaterThan(0);

    const listKey = first.publication.listKey;
    expect(
      existsSync(
        join(
          store.publicationDir,
          listKey,
          "versions",
          "1",
          "signer-certificate.pem",
        ),
      ),
    ).toBe(true);
    expect(
      await store.loadVersionBytes(listKey, 1, "signature"),
    ).not.toBeNull();
    expect((await store.loadManifest(listKey, 1))?.publicationProfile).toBe(
      APTITUDE_PILOT_PROFILE,
    );

    const second = await publishPilot(store, "pid-providers", 2);
    expect(second.success, second.success ? "" : second.error).toBe(true);
    if (!second.success) return;
    const secondBytes = await store.loadVersionBytes(listKey, 2, "signature");

    const { server, base } = await startServer(store.publicationDir);
    try {
      const latest = await fetch(`${base}/lists/${listKey}/latest/lote.jades`);
      expect(latest.status).toBe(200);
      expect(latest.headers.get("content-type")).toBe("application/jwt");
      expect(await latest.text()).toBe(secondBytes);

      const signature = await fetch(
        `${base}/api/v1/lists/${listKey}/versions/2/signature`,
      );
      expect(signature.status).toBe(200);
      expect(signature.headers.get("content-type")).toBe("application/jwt");

      const oldVersion = await fetch(
        `${base}/api/v1/lists/${listKey}/versions/1/lote`,
      );
      expect(oldVersion.status).toBe(404);
      expect(await oldVersion.text()).toContain("current version");

      const oldPage = await fetch(`${base}/lists/${listKey}/versions/1`);
      expect(oldPage.status).toBe(404);
      expect(await oldPage.text()).toContain("current version");

      const currentPage = await fetch(`${base}/lists/${listKey}/versions/2`);
      expect(currentPage.status).toBe(200);

      const catalogue = await fetch(`${base}/`);
      expect(catalogue.status).toBe(200);
      const catalogueHtml = await catalogue.text();
      expect(catalogueHtml).toContain("Aptitude pilot");
      expect(catalogueHtml).toContain("APTITUDE PR #135");

      const listApi = await fetch(`${base}/api/v1/lists`);
      const listJson = (await listApi.json()) as {
        lists: Array<{
          listKey: string;
          versionCount: number;
          latestSequenceNumber: number;
          latestIssueDate: string;
          latestNextUpdate: string;
          format: string;
          standard: string;
          publicationProfile?: string;
          mediaType?: string;
        }>;
      };
      const entry = listJson.lists.find(
        (candidate) => candidate.listKey === listKey,
      );
      expect(entry?.versionCount).toBe(1);
      expect(entry?.publicationProfile).toBe(APTITUDE_PILOT_PROFILE);
      expect(entry?.mediaType).toBe("application/jwt");
      expect(entry?.format).toBe("json");
      expect(entry?.standard).toBe("TS 119 602");

      const detail = await fetch(`${base}/api/v1/lists/${listKey}`);
      const detailJson = (await detail.json()) as {
        publicationProfile?: string;
        versions: Array<{
          sequenceNumber: number;
          issueDate: string;
          nextUpdateDate: string;
        }>;
      };
      expect(detailJson.publicationProfile).toBe(APTITUDE_PILOT_PROFILE);
      expect(
        detailJson.versions.map((version) => version.sequenceNumber),
      ).toEqual([2]);
      expect(entry?.latestSequenceNumber).toBe(2);
      expect(entry?.latestIssueDate).toBe(detailJson.versions[0]?.issueDate);
      expect(entry?.latestNextUpdate).toBe(
        detailJson.versions[0]?.nextUpdateDate,
      );
    } finally {
      await closeServer(server);
    }
  });

  it("keeps an ordinary ETSI list on application/jose and keeps its archive", async () => {
    const store = pilotStore();
    const input = buildInput("wallet-providers");
    input.scheme.schemeInformationURI = [
      { lang: "en", uriValue: "https://scheme.example.eu/scheme" },
      { lang: "en", uriValue: "https://scheme.example.eu/practice" },
    ];
    input.scheme.distributionPoints = ["https://scheme.example.eu/latest"];
    input.scheme.selfPointerCertificates = [certificateDerBase64(TEST_CERT)];
    for (const [index, service] of input.entities[0]!.services.entries()) {
      service.serviceUniqueIdentifier = `https://pilot.example/wallet/${index}`;
      service.serviceDigitalIdentity.x509Certificates = [
        certificateDerBase64(TEST_CERT),
      ];
    }
    const compiled = compileForProfile("wallet-providers", input);
    const signed = await sign({
      document: compiled.document,
      key: await signingKey(),
      certificatePem: TEST_CERT,
      signingTime: CLOCK,
    });
    const result = await publishSignedLote({
      compactJws: signed.compact,
      certificatePem: TEST_CERT,
      publicationStore: store,
      inspectorClient: null,
      clock: CLOCK,
    });
    expect(result.success, result.success ? "" : result.error).toBe(true);
    if (!result.success) return;
    expect(result.publication.manifest.publicationProfile).toBeUndefined();
    expect(result.publication.manifest.mediaType).toBeUndefined();
    expect(headerOf(signed.compact)["x5c"]).toBeDefined();

    const listKey = result.publication.listKey;
    const { server, base } = await startServer(store.publicationDir);
    try {
      const latest = await fetch(`${base}/lists/${listKey}/latest/lote.jades`);
      expect(latest.status).toBe(200);
      expect(latest.headers.get("content-type")).toBe("application/jose");
      /* ETSI archives remain reachable at their immutable version URL. */
      const version = await fetch(
        `${base}/api/v1/lists/${listKey}/versions/1/signature`,
      );
      expect(version.status).toBe(200);
      expect(version.headers.get("content-type")).toBe("application/jose");
    } finally {
      await closeServer(server);
    }
  });
});

describe("Aptitude pilot refusal before mutation", () => {
  it("rejects a wrong DER thumbprint and an expired signer without writing", async () => {
    const store = pilotStore();
    const { compact } = await signedPilot("pid-providers");
    const header = headerOf(compact);
    const wrongHeader = Buffer.from(
      JSON.stringify({
        ...header,
        "x5t#S256": certificateSha256Thumbprint(TEST_CERT2),
      }),
    ).toString("base64url");
    const wrongThumbprint = `${wrongHeader}.${compact.split(".")[1]}.${compact.split(".")[2]}`;
    const wrongResult = await publishPilot(store, "pid-providers", 1, {
      compact: wrongThumbprint,
    });
    expect(wrongResult.success).toBe(false);
    if (!wrongResult.success)
      expect(wrongResult.code).toBe("SIGNER_NOT_AUTHENTICATED");
    await expectNoStoreMutation(store, "eu_test");

    const expiredStore = pilotStore();
    const expired = await publishPilot(expiredStore, "pid-providers", 1, {
      clock: new Date("2030-01-01T00:00:00Z"),
    });
    expect(expired.success).toBe(false);
    await expectNoStoreMutation(expiredStore, "eu_test");
  });

  it("rejects prohibited header parameters", async () => {
    const store = pilotStore();
    const { document } = compileAptitudeLote(
      "pid-providers",
      buildInput("pid-providers"),
    );
    const key = await signingKey();
    const iat = Math.floor(CLOCK.getTime() / 1000);
    const thumbprint = certificateSha256Thumbprint(TEST_CERT);
    const payload = new TextEncoder().encode(JSON.stringify(document));
    for (const extra of [{ x5c: ["AA"] }, { kid: "k" }, { x5u: "https://x" }]) {
      const compact = await new jose.CompactSign(payload)
        .setProtectedHeader({
          alg: "ES256",
          iat,
          "x5t#S256": thumbprint,
          ...extra,
        })
        .sign(key);
      const result = await publishPilot(store, "pid-providers", 1, { compact });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.findings?.[0]).toContain("PROHIBITED_HEADER_PARAMETER");
    }
    await expectNoStoreMutation(store, "eu_test");
  });

  it("rejects a wrong requested type", async () => {
    const store = pilotStore();
    const result = await publishPilot(store, "pid-providers", 1, {
      pilotFamily: "wallet-providers",
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe("TYPE_MISMATCH");
    await expectNoStoreMutation(store, "eu_test");
  });

  it("rejects a prohibited field even with a genuine signature", async () => {
    const store = pilotStore();
    const { document } = compileAptitudeLote(
      "pid-providers",
      buildInput("pid-providers"),
    );
    const mutated = JSON.parse(JSON.stringify(document)) as LoTEDocument;
    mutated.LoTE.ListAndSchemeInformation.DistributionPoints = [
      "https://pilot.example/latest",
    ];
    const signed = await sign({
      document: mutated,
      key: await signingKey(),
      certificatePem: TEST_CERT,
      signingTime: CLOCK,
      profile: APTITUDE_PILOT_PROFILE,
    });
    const result = await publishPilot(store, "pid-providers", 1, {
      compact: signed.compact,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.findings?.join(" ")).toContain(
        "aptitude.no_distribution_points",
      );
    await expectNoStoreMutation(store, "eu_test");
  });

  it("rejects history on a non-PuB-EAA type", async () => {
    const { document } = compileAptitudeLote(
      "pid-providers",
      buildInput("pid-providers"),
    );
    const mutated = JSON.parse(JSON.stringify(document)) as LoTEDocument;
    const service =
      mutated.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityServices[0];
    if (!service) throw new Error("fixture has no service");
    service.ServiceHistory = [
      {
        ServiceName: [{ lang: "en", value: "Old" }],
        ServiceDigitalIdentity: { X509SKIs: ["AQIDBAUGBwg="] },
        ServiceStatus:
          "http://uri.etsi.org/19602/PubEAAProvidersList/SvcStatus/withdrawn",
        StatusStartingTime: toUtcDateTime(CLOCK),
      },
    ];
    const preflight = preflightAptitudeLote(mutated, { clock: CLOCK });
    expect(preflight.findings.map((finding) => finding.requirement)).toContain(
      "aptitude.history_identity",
    );
  });

  it("rejects inconsistent Issuance/Revocation trust anchors", async () => {
    const store = pilotStore();
    const input = buildInput("pid-providers", 1, {
      differentRevocationCertificate: true,
    });
    const { document } = compileAptitudeLote("pid-providers", input);
    const preflight = preflightAptitudeLote(document, { clock: CLOCK });
    expect(preflight.findings.map((finding) => finding.requirement)).toContain(
      "aptitude.trust_anchor_coherence",
    );

    const signed = await sign({
      document,
      key: await signingKey(),
      certificatePem: TEST_CERT,
      signingTime: CLOCK,
      profile: APTITUDE_PILOT_PROFILE,
    });
    const result = await publishPilot(store, "pid-providers", 1, {
      compact: signed.compact,
    });
    expect(result.success).toBe(false);
    await expectNoStoreMutation(store, "eu_test");
  });

  it("distinguishes an absent entity list from a present empty array", () => {
    const input = buildInput("pid-providers");
    input.entities = [];
    const { document } = compileAptitudeLote("pid-providers", input);
    expect(preflightAptitudeLote(document, { clock: CLOCK }).findings).toEqual(
      [],
    );

    const empty = JSON.parse(JSON.stringify(document)) as LoTEDocument;
    empty.LoTE.TrustedEntitiesList = [];
    expect(
      preflightAptitudeLote(empty, { clock: CLOCK }).findings.map(
        (finding) => finding.requirement,
      ),
    ).toContain("aptitude.entity_list_presence");
  });

  it("rejects missing mandatory scheme information and a missing policy", async () => {
    const { document } = compileAptitudeLote(
      "pid-providers",
      buildInput("pid-providers"),
    );
    const noUri = JSON.parse(JSON.stringify(document)) as LoTEDocument;
    delete noUri.LoTE.ListAndSchemeInformation.SchemeInformationURI;
    expect(
      preflightAptitudeLote(noUri, { clock: CLOCK }).findings.map(
        (finding) => finding.requirement,
      ),
    ).toContain("aptitude.explicit_scheme_information");

    const noPolicy = JSON.parse(JSON.stringify(document)) as LoTEDocument;
    delete noPolicy.LoTE.ListAndSchemeInformation.PolicyOrLegalNotice;
    expect(
      preflightAptitudeLote(noPolicy, { clock: CLOCK }).findings.map(
        (finding) => finding.requirement,
      ),
    ).toContain("aptitude.explicit_scheme_information");

    const store = pilotStore();
    const signed = await sign({
      document: noPolicy,
      key: await signingKey(),
      certificatePem: TEST_CERT,
      signingTime: CLOCK,
      profile: APTITUDE_PILOT_PROFILE,
    });
    const result = await publishPilot(store, "pid-providers", 1, {
      compact: signed.compact,
    });
    expect(result.success).toBe(false);
    await expectNoStoreMutation(store, "eu_test");
  });

  it("rejects an empty OJA publication URI list", () => {
    const input = buildInput("pid-providers", 1, { schemeInformationUris: [] });
    expect(() => compileAptitudeLote("pid-providers", input)).toThrow(
      /exactly one SchemeInformationURI/,
    );
  });
});

describe("OJA public-certificate-only template", () => {
  const distinctCertificates = [
    "test-cert.pem",
    "test-cert2.pem",
    "test-cert-no-organisation.pem",
    "test-service-direct.pem",
    "test-service-issuing-ca.pem",
    "test-service-ca-wrong-usage.pem",
    "test-service-direct-keycertsign-ca.pem",
  ].map((name) => fixture(name));

  it("lists all seven types with public certificates and no private key", () => {
    const template = buildAptitudeOjaTemplate({
      signerCertificatesByType: Object.fromEntries(
        PILOT_PROFILE_FAMILIES.map((family, index) => [
          family,
          [distinctCertificates[index]!],
        ]),
      ),
    });
    expect(template.types).toHaveLength(7);
    expect(template.profile).toBe(APTITUDE_PILOT_PROFILE);
    expect(template.sourceRevision).toBe(APTITUDE_PILOT_SOURCE_REVISION);
    expect(template.unsigned).toBe(true);
    expect(template.independentlyAuthenticated).toBe(false);
    expect(JSON.stringify(template)).not.toContain("PRIVATE KEY");
    for (const type of template.types) {
      expect(type.mimeType).toBe("application/jwt");
      expect(type.location).toMatch(/^https:\/\/oja\.aptitude\.example\//);
      expect(type.signerCertificates[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("refuses to share one fixed signer set across types", () => {
    expect(() =>
      buildAptitudeOjaTemplate({
        signerCertificatesByType: Object.fromEntries(
          PILOT_PROFILE_FAMILIES.map((family) => [family, [TEST_CERT]]),
        ),
      }),
    ).toThrow(/shared/);
  });

  it("refuses a private key in the OJA fixture", () => {
    expect(() =>
      buildAptitudeOjaTemplate({
        signerCertificatesByType: {
          "pid-providers": [TEST_KEY],
        } as unknown as Record<PilotProfileFamily, readonly string[]>,
      }),
    ).toThrow(/private key/);
  });

  it("uses supplied fixed locations without rotating certificates", () => {
    const locations = Object.fromEntries(
      PILOT_PROFILE_FAMILIES.map((family) => [
        family,
        `https://oja.example/${family}`,
      ]),
    ) as Record<PilotProfileFamily, string>;
    const template = buildAptitudeOjaTemplate({
      signerCertificatesByType: Object.fromEntries(
        PILOT_PROFILE_FAMILIES.map((family, index) => [
          family,
          [distinctCertificates[index]!],
        ]),
      ),
      locations,
    });
    expect(template.types.map((type) => type.location)).toEqual(
      PILOT_PROFILE_FAMILIES.map((family) => locations[family]),
    );
  });
});
