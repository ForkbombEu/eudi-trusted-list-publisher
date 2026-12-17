import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ApplicationService } from "../src/core/authoring/application-service.js";
import { AuthoringStore } from "../src/core/authoring/authoring-store.js";
import type { SigningConfig } from "../src/core/authoring/signing-config.js";
import { PublicationStore } from "../src/core/publication/store.js";
import type { LoTEDocument } from "../src/core/model/types.js";
import { createWebServer } from "../src/web/server.js";
import type { AddressInfo } from "node:net";

describe("JSON scheme publication", () => {
  it("carries the published scheme forward instead of reverting to configuration", async () => {
    const root = mkdtempSync(join(tmpdir(), "tlp-scheme-preservation-"));
    const fixtureDir = resolve(import.meta.dirname, "fixtures");
    const certFile = join(fixtureDir, "test-cert.pem");
    const config: SigningConfig = {
      lists: [{
        listKey: "eu_test",
        family: "wallet-providers",
        schemeOperatorName: "Test",
        schemeOperatorStreet: "1 Scheme Street",
        schemeOperatorCountry: "IT",
        schemeName: "Published scheme",
        schemeTerritory: "EU",
        schemeOperatorContactUri: "https://scheme.example",
        distributionPointUri: "https://scheme.example/latest",
        keyFile: join(fixtureDir, "test-key.pem"),
        certFile,
        schemeOperatorEmail: "trustedlists@scheme.example",
        schemeOperatorWebsite: "https://scheme.example",
        schemeInformationUris: ["https://scheme.example/scheme", "https://scheme.example/practice"],
        policyUri: "https://scheme.example/policy",
      }],
    };
    try {
      const service = new ApplicationService(
        new AuthoringStore({ authoringDir: join(root, "authoring") }),
        new PublicationStore({ publicationDir: join(root, "publications") }),
        config,
        null,
        null,
      );
      const certificatePem = readFileSync(certFile, "utf-8");
      const publish = async (suffix: string) => {
        const app = service.createApp("eu_test", {
          entityName: "Test",
          entityStreetAddress: "1 Entity Street",
          entityCountry: "IT",
          entityInformationURI: "https://entity.example/info",
          entityEmail: "trust@entity.example",
          entityTelephone: "+39 02 1234567",
          services: [{
            serviceType: "issuance",
            serviceName: `Issuance ${suffix}`,
            certificatePem,
            serviceUniqueIdentifier: `https://entity.example/service/${suffix}`,
          }],
        }, "wallet-providers");
        expect(service.approve(app.id).success).toBe(true);
        const result = await service.publishApplication(app.id);
        expect(result.success, result.success ? "" : result.error).toBe(true);
      };
      await publish("one");
      const firstPath = join(root, "publications", "eu_test", "versions", "1", "lote.json");
      const firstBytes = readFileSync(firstPath, "utf-8");
      const first = JSON.parse(firstBytes) as LoTEDocument;
      const gated = new ApplicationService(
        new AuthoringStore({ authoringDir: join(root, "gated-authoring") }),
        new PublicationStore({ publicationDir: join(root, "publications") }),
        config,
        null,
        null,
        { mode: "block-on-fail", onUnavailable: "block", onIncomplete: "block" },
      );
      const rejected = await gated.editList("eu_test", {
        expectedSequence: "1",
        "field.LoTE.ListAndSchemeInformation.SchemeName.0.value": "EU:Blocked",
      });
      expect(rejected.success).toBe(false);
      expect(readFileSync(firstPath, "utf-8")).toBe(firstBytes);
      const configPath = join(root, "signing.json");
      writeFileSync(configPath, JSON.stringify(config));
      const server = createWebServer({
        publicationDir: join(root, "publications"),
        authoringDir: join(root, "web-authoring"),
        signingConfigPath: configPath,
        dataCollectionGui: true,
        adminToken: "test-token",
        inspectorBaseUrl: "",
      });
      const listening = Promise.withResolvers<void>();
      server.listen(0, "127.0.0.1", listening.resolve);
      await listening.promise;
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/lists/eu_test/edit`;
      const headers = { Cookie: "tlp_admin_token=test-token" };
      try {
        const page = await fetch(base, { headers });
        expect(page.status).toBe(200);
        expect(await page.text()).toContain('name="field.LoTE.ListAndSchemeInformation.SchemeName.0.value"');
        const post = (body: URLSearchParams) => fetch(base, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
          body,
        });
        const invalid = await post(new URLSearchParams({
          expectedSequence: "1",
          "field.LoTE.TrustedEntitiesList.0.TrustedEntityInformation.TEInformationURI.0.uriValue": "not a URI",
        }));
        expect(invalid.status).toBe(400);
        expect(await invalid.text()).toContain("not a URI");
        const forged = await post(new URLSearchParams({
          expectedSequence: "1",
          "field.LoTE.TrustedEntitiesList.0.TrustedEntityInformation.TEName.0.value": "Forged identity",
        }));
        expect(forged.status).toBe(400);
        const body = new URLSearchParams({
          expectedSequence: "1",
          "field.LoTE.ListAndSchemeInformation.SchemeName.0.value": "EU:Edited scheme",
          "field.LoTE.TrustedEntitiesList.0.TrustedEntityInformation.TEAddress.TEPostalAddress.0.StreetAddress": "2 New Street",
          "field.LoTE.TrustedEntitiesList.0.TrustedEntityServices.0.ServiceInformation.ServiceName.0.value": "Edited service",
        });
        const edited = await post(body);
        expect(edited.status).toBe(200);
        const stale = await post(body);
        expect(stale.status).toBe(400);
      } finally {
        const closed = Promise.withResolvers<void>();
        server.close((error) => error ? closed.reject(error) : closed.resolve());
        await closed.promise;
      }
      await publish("two");
      const third = JSON.parse(readFileSync(join(root, "publications", "eu_test", "versions", "3", "lote.json"), "utf-8")) as LoTEDocument;
      expect(third.LoTE.ListAndSchemeInformation.SchemeName?.[0]?.value).toBe("EU:Edited scheme");
      expect(third.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityInformation.TEAddress.TEPostalAddress[0]?.StreetAddress).toBe("2 New Street");
      expect(third.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityInformation.TEName).toEqual(first.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityInformation.TEName);
      expect(third.LoTE.TrustedEntitiesList?.[0]?.TrustedEntityServices[0]?.ServiceInformation.ServiceName[0]?.value).toBe("Edited service");
      expect(third.LoTE.TrustedEntitiesList).toHaveLength(2);
      config.lists[0]!.schemeName = "Updated config";
      await publish("three");
      const fourth = JSON.parse(readFileSync(join(root, "publications", "eu_test", "versions", "4", "lote.json"), "utf-8")) as LoTEDocument;
      expect(fourth.LoTE.ListAndSchemeInformation.SchemeName?.[0]?.value).toBe("EU:Updated config");
      expect(readFileSync(firstPath, "utf-8")).toBe(firstBytes);
      expect(first.LoTE.ListAndSchemeInformation.SchemeName?.[0]?.value).not.toBe("EU:Edited scheme");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
