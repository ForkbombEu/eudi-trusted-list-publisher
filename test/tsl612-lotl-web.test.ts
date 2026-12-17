import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createWebServer } from "../src/web/server.js";
import { generateSigningMaterial } from "../src/core/authoring/signing-material.js";
import { deriveListKeyFromParts } from "../src/core/authoring/list-creation.js";
import { verifyTrustedList } from "../src/core/tsl612/sign.js";
import { readTrustedList } from "../src/core/tsl612/read.js";
import {
  LOTL_LIST_KEY,
  readListOfTrustedListsPointers,
} from "../src/core/tsl612/lotl.js";
import {
  EU_LOTL_SCHEME_TERRITORY,
  EU_LOTL_TSL_TYPE,
  TSL_MEDIA_TYPE,
} from "../src/core/tsl612/constants.js";

const TOKEN = "lotl-web-test-token";
const LOTL_OPERATOR = "Credimi TEST LOTL Operator";

let root: string;
let baseUrl: string;
let stop: () => Promise<void>;
/** Child list key → the Base64 DER of the certificate that signed it. */
const children = new Map<string, string>();
let brokenKey: string;

function derOf(certFile: string): string {
  return Buffer.from(
    readFileSync(certFile, "utf-8")
      .replace(/-----[^-]+-----/g, "")
      .replace(/\s+/g, ""),
    "base64",
  ).toString("base64");
}

function request(
  path: string,
  init: RequestInit & { auth?: boolean } = {},
): Promise<Response> {
  const { auth = true, ...rest } = init;
  return fetch(`${baseUrl}${path}`, {
    redirect: "manual",
    ...rest,
    headers: {
      ...(auth ? { Cookie: `tlp_admin_token=${TOKEN}` } : {}),
      ...(rest.body
        ? { "Content-Type": "application/x-www-form-urlencoded" }
        : {}),
    },
  });
}

function form(fields: Record<string, string | string[]>): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    for (const v of Array.isArray(value) ? value : [value]) body.append(key, v);
  return body.toString();
}

function lotlIdentity(childKeys: string[]): Record<string, string | string[]> {
  return {
    schemeOperatorName: LOTL_OPERATOR,
    schemeName: "Credimi TEST List of Trusted Lists",
    schemeOperatorStreet: "Via Roma 1",
    schemeOperatorLocality: "Roma",
    schemeOperatorCountry: "IT",
    schemeOperatorEmail: "lotl@example.it",
    schemeOperatorWebsite: "https://example.it",
    schemeInformationUri: "https://example.it/test-lotl",
    legalNotice: "Test-only list. Not the European Commission's LOTL.",
    children: childKeys,
  };
}

/** Publishes one XML Trusted List through the real admin form. */
async function createChild(
  operator: string,
  materialDir: string,
  defects: string[] = [],
): Promise<string> {
  const material = generateSigningMaterial({
    certificatesDir: materialDir,
    schemeOperatorName: operator,
    schemeTerritory: "IT",
    profile: "trusted-list",
  });
  const response = await request("/admin/trusted-lists/create", {
    method: "POST",
    body: form({
      schemeOperatorName: operator,
      schemeTerritory: "IT",
      schemeName: `${operator} Trusted List`,
      schemeOperatorStreet: "Via Roma 1",
      schemeOperatorLocality: "Roma",
      schemeOperatorCountry: "IT",
      schemeOperatorEmail: "op@example.it",
      schemeOperatorWebsite: "https://example.it",
      schemeInformationUri: "https://example.it/scheme",
      nationalSchemeRulesUri: "https://example.it/rules",
      policyUri: "https://example.it/policy",
      lotlSchemeOperatorNames: operator,
      lotlCertificatesBase64Der: derOf(material.certFile),
      keyFile: material.keyFile,
      certFile: material.certFile,
      allowedServiceProfiles: ["eaa-providers"],
      defects,
    }),
  });
  expect(response.status).toBe(defects.length > 0 ? 200 : 303);
  children.set(material.listKey, derOf(material.certFile));
  return material.listKey;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tsl612-lotl-web-"));
  const materialDir = join(root, "material");
  mkdirSync(materialDir);
  writeFileSync(
    join(root, "signing-config.json"),
    JSON.stringify({ lists: [] }),
  );
  const server = createWebServer({
    publicationDir: join(root, "publications"),
    authoringDir: join(root, "authoring"),
    signingConfigPath: join(root, "signing-config.json"),
    certificatesDir: join(root, "certificates"),
    dataCollectionGui: true,
    adminToken: TOKEN,
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));

  await createChild("Alpha Scheme Operator", materialDir);
  await createChild("Beta Scheme Operator", materialDir);
  brokenKey = await createChild("Broken Scheme Operator", materialDir, [
    "expired_next_update",
  ]);
  children.delete(brokenKey);
}, 60000);

afterAll(async () => {
  if (stop) await stop();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("test LOTL administration", () => {
  it("refuses the page and every action without administrator auth", async () => {
    expect((await request("/admin/lotl", { auth: false })).status).toBe(403);
    for (const action of [
      "/admin/lotl/create",
      "/admin/lotl/publish",
      "/admin/lotl/delete",
    ]) {
      const response = await request(action, {
        auth: false,
        method: "POST",
        body: form(lotlIdentity([...children.keys()])),
      });
      expect(response.status).toBe(403);
    }
    expect(
      (await request(`/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`)).status,
    ).toBe(404);
  });

  it("offers healthy lists and disables the broken fixture", async () => {
    const response = await request("/admin/lotl");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('action="/admin/lotl/create"');
    for (const key of children.keys())
      expect(html).toMatch(
        new RegExp(`name="children" value="${key}"(?![^>]*disabled)`),
      );
    expect(html).toMatch(
      new RegExp(`name="children" value="${brokenKey}"[^>]*disabled`),
    );
  });

  it("refuses an empty selection and a broken fixture, keeping the form", async () => {
    for (const selection of [[], [brokenKey]]) {
      const response = await request("/admin/lotl/create", {
        method: "POST",
        body: form(lotlIdentity(selection)),
      });
      expect(response.status).toBe(400);
      const html = await response.text();
      expect(html).toContain('class="error-msg"');
      expect(html).toContain(`value="${LOTL_OPERATOR}"`);
    }
    expect(
      (await request(`/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`)).status,
    ).toBe(404);
  });

  it("creates a signed LOTL pointing at the selected lists' verified signers", async () => {
    const response = await request("/admin/lotl/create", {
      method: "POST",
      body: form(lotlIdentity([...children.keys()])),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `/lists/${LOTL_LIST_KEY}/versions/1`,
    );

    const xmlResponse = await request(
      `/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`,
    );
    expect(xmlResponse.headers.get("content-type")).toContain(TSL_MEDIA_TYPE);
    const xml = await xmlResponse.text();
    expect(verifyTrustedList(xml).valid).toBe(true);

    const [self, ...pointers] = readListOfTrustedListsPointers(xml);
    expect(self!.tslType).toBe(EU_LOTL_TSL_TYPE);
    expect(pointers).toHaveLength(children.size);
    for (const [key, signerDer] of children) {
      const childXml = await (
        await request(`/lists/${key}/latest/trusted-list.xml`)
      ).text();
      const location =
        readTrustedList(childXml).schemeInformation.distributionPointUri;
      const pointer = pointers.find((p) => p.location === location);
      expect(pointer?.certificatesBase64Der).toEqual([signerDer]);
      expect(pointer?.schemeTerritory).toBe("IT");
    }

    const page = await (
      await request(`/lists/${LOTL_LIST_KEY}/versions/1`)
    ).text();
    for (const pointer of pointers) expect(page).toContain(pointer.location);
  });

  it("refuses a second create and publishes a new version without touching the first", async () => {
    const first = await (
      await request(
        `/api/v1/lists/${LOTL_LIST_KEY}/versions/1/trusted-list.xml`,
      )
    ).text();
    const again = await request("/admin/lotl/create", {
      method: "POST",
      body: form(lotlIdentity([...children.keys()])),
    });
    expect(again.status).toBe(400);

    const [kept] = [...children.keys()];
    const response = await request("/admin/lotl/publish", {
      method: "POST",
      body: form(lotlIdentity([kept!])),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `/lists/${LOTL_LIST_KEY}/versions/2`,
    );
    const latest = await (
      await request(`/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`)
    ).text();
    expect(readListOfTrustedListsPointers(latest)).toHaveLength(2);
    expect(
      await (
        await request(
          `/api/v1/lists/${LOTL_LIST_KEY}/versions/1/trusted-list.xml`,
        )
      ).text(),
    ).toBe(first);

    const html = await (await request("/admin/lotl")).text();
    expect(html).toContain('action="/admin/lotl/publish"');
    expect(html).toContain(`/lists/${LOTL_LIST_KEY}/versions/2`);
  });

  it("deletes the LOTL and its derived signer only, keeping the lists it pointed at", async () => {
    const certificatesDir = join(root, "certificates");
    const signerDir = join(
      certificatesDir,
      deriveListKeyFromParts(EU_LOTL_SCHEME_TERRITORY, LOTL_OPERATOR),
    );
    const unrelated = join(certificatesDir, "operator-supplied", "key.pem");
    mkdirSync(join(certificatesDir, "operator-supplied"));
    writeFileSync(unrelated, "operator material");
    expect(existsSync(join(signerDir, "signing-key.pem"))).toBe(true);
    expect(await (await request("/admin/lotl")).text()).toContain(
      'action="/admin/lotl/delete"',
    );

    const response = await request("/admin/lotl/delete", { method: "POST" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/lotl");

    expect(
      (await request(`/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`)).status,
    ).toBe(404);
    expect(existsSync(signerDir)).toBe(false);
    expect(readFileSync(unrelated, "utf-8")).toBe("operator material");
    for (const key of children.keys())
      expect(
        (await request(`/lists/${key}/latest/trusted-list.xml`)).status,
      ).toBe(200);

    const html = await (await request("/admin/lotl")).text();
    for (const key of [...children.keys(), brokenKey]) {
      expect(html).toContain(`name="children" value="${key}"`);
      expect(existsSync(join(root, "material", key, "signing-key.pem"))).toBe(
        true,
      );
    }
    expect(html).toContain('action="/admin/lotl/create"');
    expect(html).not.toContain('action="/admin/lotl/delete"');
    const again = await request("/admin/lotl/delete", { method: "POST" });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain('class="error-msg"');
  });

  it("keeps signer material that did not sign the LOTL being deleted", async () => {
    const created = await request("/admin/lotl/create", {
      method: "POST",
      body: form(lotlIdentity([...children.keys()])),
    });
    expect(created.status).toBe(303);
    const signerDir = join(
      root,
      "certificates",
      deriveListKeyFromParts(EU_LOTL_SCHEME_TERRITORY, LOTL_OPERATOR),
    );
    const [childKey] = [...children.keys()];
    copyFileSync(
      join(root, "material", childKey!, "signing-cert.pem"),
      join(signerDir, "signing-cert.pem"),
    );

    const response = await request("/admin/lotl/delete", { method: "POST" });
    expect(response.status).toBe(303);
    expect(
      (await request(`/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`)).status,
    ).toBe(404);
    expect(existsSync(join(signerDir, "signing-key.pem"))).toBe(true);
  });
});
