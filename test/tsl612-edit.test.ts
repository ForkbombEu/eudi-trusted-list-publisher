import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createWebServer } from "../src/web/server.js";
import { X509Certificate } from "node:crypto";
import { mintCertificate } from "../src/core/authoring/defects.js";
import { subjectKeyIdentifierBase64 } from "../src/core/model/x509-ski.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import { sha256Hex } from "../src/core/publication/tsl-manifest.js";
import { TslApplicationStore } from "../src/core/tsl612/authoring/application-store.js";
import { TslApplicationService } from "../src/core/tsl612/authoring/application-service.js";
import { parseTslSubmission } from "../src/core/tsl612/authoring/submission-parser.js";
import {
  defaultLotlPointer,
  type TrustedListConfigEntry,
} from "../src/core/tsl612/list-config.js";
import { publishTrustedList } from "../src/core/tsl612/publish.js";
import { readTrustedList } from "../src/core/tsl612/read.js";
import {
  SVCTYPE_EAA,
  SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
} from "../src/core/tsl612/constants.js";
import { tslEditHtml } from "../src/web/views/tsl612-edit.js";

const key = "it_edit";
const operator = "Edit Operator";

function setup(block = false) {
  const root = mkdtempSync(join(tmpdir(), "tsl-edit-"));
  const signer = mintCertificate({
    commonName: "signer",
    organisation: operator,
    country: "IT",
    trustedListProfile: true,
  })!;
  const der = new X509Certificate(signer.certificatePem).raw.toString("base64");
  const keyFile = join(root, "key.pem"),
    certFile = join(root, "cert.pem");
  writeFileSync(keyFile, signer.privateKeyPem);
  writeFileSync(certFile, signer.certificatePem);
  let config: TrustedListConfigEntry = {
    standard: "TS 119 612",
    listKey: key,
    keyFile,
    certFile,
    schemeOperatorName: operator,
    schemeOperatorStreet: "Street 1",
    schemeOperatorLocality: "Rome",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "op@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeName: `IT:${operator}`,
    schemeTerritory: "IT",
    schemeInformationUri: "https://example.it/info",
    nationalSchemeRulesUri: "https://example.it/rules",
    policyUri: "https://example.it/policy",
    distributionPointUri: "https://example.it/list.xml",
    lotlPointer: defaultLotlPointer([der], [operator]),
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
    trustedListConfig: () => config,
    clock: () => new Date("2026-09-01T10:00:00Z"),
    inspector: null,
    ...(block
      ? {
          inspectorGate: {
            mode: "block-on-fail" as const,
            onUnavailable: "block" as const,
            onIncomplete: "block" as const,
          },
        }
      : {}),
  });
  publishTrustedList({
    store,
    listKey: key,
    family: "eaa-providers",
    privateKeyPem: signer.privateKeyPem,
    certificatePem: signer.certificatePem,
    input: {
      schemeInformation: {
        sequenceNumber: 1,
        schemeTerritory: "IT",
        schemeOperatorName: operator,
        schemeOperatorAddress: {
          streetAddress: "Street 1",
          locality: "Rome",
          countryName: "IT",
        },
        schemeOperatorElectronicAddress: {
          email: "op@example.it",
          website: "https://example.it",
        },
        schemeName: `IT:${operator}`,
        schemeInformationUri: "https://example.it/info",
        nationalSchemeRulesUri: "https://example.it/rules",
        policyOrLegalNoticeUri: "https://example.it/policy",
        distributionPointUri: "https://example.it/list.xml",
        listIssueDateTime: "2026-08-01T10:00:00Z",
        nextUpdate: "2026-12-01T10:00:00Z",
        lotlPointer: config.lotlPointer,
      },
      providers: [
        {
          tspName: operator,
          tspTradeNames: ["VATIT-123"],
          tspAddress: {
            streetAddress: "Street 2",
            locality: "Rome",
            countryName: "IT",
          },
          tspElectronicAddress: {
            email: "tsp@example.it",
            website: "https://example.it",
          },
          tspInformationUri: "https://example.it/tsp",
          services: [
            {
              serviceTypeIdentifier: SVCTYPE_EAA,
              serviceName: "Old service",
              digitalIdentity: { x509CertificateBase64Der: der },
              serviceStatus: SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
              statusStartingTime: "2026-08-01T10:00:00Z",
              serviceHistory: [
                {
                  serviceTypeIdentifier: SVCTYPE_EAA,
                  serviceName: "Previous service",
                  digitalIdentity: {
                    x509SkiBase64: subjectKeyIdentifierBase64(der),
                  },
                  serviceStatus: SVCSTATUS_RECOGNISED_AT_NATIONAL_LEVEL,
                  statusStartingTime: "2026-07-01T10:00:00Z",
                },
              ],
            },
          ],
        },
      ],
    },
    signingTime: new Date("2026-08-01T10:00:00Z"),
  });
  return {
    root,
    store,
    service,
    signer,
    get config() {
      return config;
    },
    setConfig: (c: TrustedListConfigEntry) => {
      config = c;
    },
  };
}

describe("XML administrator editing", () => {
  it("publishes edited fields without changing identities or earlier versions; rejects stale and unsafe edits", async () => {
    const h = setup();
    try {
      const original = h.store.loadVersion(key, 1).artifacts!.xml;
      const old = readTrustedList(original);
      const result = await h.service.edit(key, 1, {
        "edit.schemeInformation.schemeInformationUri": "https://example.it/new",
        "edit.providers.0.tspInformationUri": "https://example.it/new-tsp",
        "edit.providers.0.services.0.serviceName": "New service",
      });
      expect(result.ok, result.error).toBe(true);
      const next = readTrustedList(h.store.loadVersion(key, 2).artifacts!.xml);
      expect(next.schemeInformation.schemeInformationUri).toBe(
        "https://example.it/new",
      );
      expect(next.providers![0]!.tspInformationUri).toBe(
        "https://example.it/new-tsp",
      );
      expect(next.providers![0]!.services[0]).toEqual({
        ...old.providers![0]!.services[0],
        serviceName: "New service",
      });
      expect(h.store.loadVersion(key, 1).artifacts!.xml).toBe(original);
      expect((await h.service.edit(key, 1, {})).code).toBe("STALE");
      expect(
        (
          await h.service.edit(key, 2, {
            "edit.providers.0.services.0.serviceStatus": "forged",
          })
        ).code,
      ).toBe("INVALID_EDIT");
      expect(h.store.getHighestStoredSequence(key)).toBe(2);
      const page = h.service.getEdit(key).value!;
      expect(
        tslEditHtml({
          listKey: key,
          ...page,
          fields: { "edit.providers.0.services.0.serviceName": "<retry>" },
          error: "Try again",
        }),
      ).toContain("&lt;retry&gt;");
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  it("refuses XML carrying data the editor cannot reproduce", async () => {
    const h = setup();
    try {
      const current = h.store.loadVersion(key, 1).artifacts!;
      const xml = current.xml
        .replace(
          "<TSLSequenceNumber>1</TSLSequenceNumber>",
          "<TSLSequenceNumber>2</TSLSequenceNumber>",
        )
        .replace(
          "</TSPInformation>",
          '<Unmodelled xmlns="urn:test">important</Unmodelled></TSPInformation>',
        );
      const digest = sha256Hex(Buffer.from(xml));
      h.store.store(xml, {
        ...current.manifest,
        sequenceNumber: 2,
        trustedListXmlSha256: digest,
        trustedListSha2Published: digest,
        trustedList: { ...current.manifest.trustedList, tslSequenceNumber: 2 },
      });
      expect(h.service.getEdit(key).code).toBe("UNSUPPORTED_XML");
      expect((await h.service.edit(key, 2, {})).code).toBe("UNSUPPORTED_XML");
      expect(h.store.getHighestStoredSequence(key)).toBe(2);
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  it("enforces the Inspector gate before writing", async () => {
    const h = setup(true);
    try {
      const result = await h.service.edit(key, 1, {
        "edit.schemeInformation.schemeInformationUri": "https://example.it/new",
      });
      expect(result.code).toBe("INSPECTOR_GATE_REJECTED");
      expect(h.store.getHighestStoredSequence(key)).toBe(1);
    } finally {
      rmSync(h.root, { recursive: true, force: true });
    }
  });

  it("edits through the admin form and retains edits on later publication while respecting subsequent config changes", async () => {
    const h = setup();
    const configPath = join(h.root, "signing-config.json");
    writeFileSync(configPath, JSON.stringify({ lists: [h.config] }));
    const server = createWebServer({
      publicationDir: join(h.root, "publications"),
      authoringDir: join(h.root, "web-authoring"),
      signingConfigPath: configPath,
      dataCollectionGui: true,
      adminToken: "test-token",
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const path = `/admin/lists/${key}/edit`;
    const headers = { Cookie: "tlp_admin_token=test-token" };
    try {
      const original = h.store.loadVersion(key, 1).artifacts!.xml;
      const page = await fetch(base + path, { headers });
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain(
        'name="edit.schemeInformation.schemeInformationUri"',
      );
      expect(html).toContain(
        'name="edit.schemeInformation.lotlPointer.location"',
      );
      expect(html).toContain(
        'name="edit.schemeInformation.lotlPointer.certificatesBase64Der"',
      );
      const pointerSigner = mintCertificate({
        commonName: "LOTL signer",
        organisation: "LOTL Operator",
        country: "IT",
      })!;
      const pointerDer = new X509Certificate(
        pointerSigner.certificatePem,
      ).raw.toString("base64");
      const pointerFields = {
        "edit.schemeInformation.lotlPointer.location":
          "https://lotl.example.it/list.xml",
        "edit.schemeInformation.lotlPointer.certificatesBase64Der": pointerDer,
        "edit.schemeInformation.lotlPointer.schemeOperatorNames":
          "LOTL Operator",
      };
      for (const invalid of [
        {
          ...pointerFields,
          "edit.schemeInformation.lotlPointer.location": "not-a-url",
        },
        {
          ...pointerFields,
          "edit.schemeInformation.lotlPointer.certificatesBase64Der": "",
        },
        {
          ...pointerFields,
          "edit.schemeInformation.lotlPointer.certificatesBase64Der": "YWJj",
        },
      ]) {
        const rejected = await fetch(base + path, {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ expectedSequence: "1", ...invalid }),
        });
        expect(rejected.status).toBe(400);
        expect(h.store.getHighestStoredSequence(key)).toBe(1);
      }
      const body = new URLSearchParams({
        expectedSequence: "1",
        "edit.schemeInformation.schemeInformationUri":
          "https://example.it/edited",
        "edit.schemeInformation.schemeName": "IT:Edited scheme",
        ...pointerFields,
      });
      const response = await fetch(base + path, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(h.store.loadVersion(key, 1).artifacts!.xml).toBe(original);
      const edited = readTrustedList(
        h.store.loadVersion(key, 2).artifacts!.xml,
      ).schemeInformation;
      expect(edited.schemeInformationUri).toBe("https://example.it/edited");
      expect(edited.lotlPointer.location).toBe(
        pointerFields["edit.schemeInformation.lotlPointer.location"],
      );
      expect(edited.lotlPointer.certificatesBase64Der).toEqual([pointerDer]);
      expect(edited.lotlPointer.schemeOperatorNames).toEqual(["LOTL Operator"]);
      const stale = await fetch(base + path, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      expect(stale.status).toBe(400);
      expect(h.store.getHighestStoredSequence(key)).toBe(2);
      h.setConfig({ ...h.config, policyUri: "https://example.it/new-policy" });
      const material = mintCertificate({
        commonName: "new",
        organisation: operator,
        country: "IT",
      })!;
      const parsed = parseTslSubmission(
        {
          listKey: key,
          tspName: operator,
          registrationIdentifier: "12345678901",
          registrationIdentifierKind: "vat",
          streetAddress: "Street 3",
          locality: "Rome",
          countryName: "IT",
          email: "p@example.it",
          website: "https://example.it",
          tspInformationUri: "https://example.it/tsp",
          serviceName: "Another service",
          certificatePem: material.certificatePem,
          evidence: "Recognised",
        },
        {
          family: "eaa-providers",
          trustedLists: [h.config],
          submittedAt: "2026-08-01T10:00:00Z",
        },
      );
      if (!parsed.ok) throw new Error("Test submission refused");
      const record = h.service.submit(parsed.value);
      h.service.approve(record.id);
      const result = await h.service.publish(record.id);
      expect(result.ok, result.ok ? "" : result.error).toBe(true);
      const latest = readTrustedList(
        h.store.loadVersion(key, 3).artifacts!.xml,
      );
      expect(latest.schemeInformation.schemeInformationUri).toBe(
        "https://example.it/edited",
      );
      expect(latest.schemeInformation.schemeName).toBe("IT:Edited scheme");
      expect(latest.schemeInformation.policyOrLegalNoticeUri).toBe(
        "https://example.it/new-policy",
      );
      expect(latest.schemeInformation.lotlPointer).toEqual(edited.lotlPointer);
    } finally {
      const closed = Promise.withResolvers<void>();
      server.close((error) =>
        error ? closed.reject(error) : closed.resolve(),
      );
      await closed.promise;
      rmSync(h.root, { recursive: true, force: true });
    }
  });
});
