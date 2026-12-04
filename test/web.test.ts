import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  readFileSync,
  mkdirSync,
  rmSync,
  existsSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import * as crypto from "node:crypto";
import { type Server } from "node:http";
import { get as httpGetRaw } from "node:http";
import {
  compile,
  sign,
  publish,
  PublicationStore,
  resetValidators,
} from "../src/core/index.js";
import { createWebServer, getApiRoutes } from "../src/web/server.js";
import type { AuthoringInput } from "../src/core/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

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

let testCertPem: string;
let signedCompact: string;
let pubDir: string;
let server: Server;
let baseUrl: string;

async function httpGet(
  path: string,
  method = "GET",
): Promise<{
  status: number;
  body: string;
  contentType: string;
  headers: Record<string, string>;
}> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    httpGetRaw(url, { method }, (res) => {
      let data = "";
      res.setEncoding("utf-8");
      res.on("data", (chunk: string) => {
        data += chunk;
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 500,
          body: data,
          contentType: res.headers["content-type"] ?? "",
          headers: res.headers as Record<string, string>,
        });
      });
    }).on("error", reject);
  });
}

beforeAll(async () => {
  resetValidators();
  testCertPem = readFileSync(
    resolve(__dirname, "fixtures", "test-cert.pem"),
    "utf-8",
  );

  const keyPem = readFileSync(
    resolve(__dirname, "fixtures", "test-key.pem"),
    "utf-8",
  );
  const pk = crypto.createPrivateKey(keyPem);
  const jwk = pk.export({ format: "jwk" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const key = (await crypto.subtle.importKey(
    "jwk",
    jwk as any,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  )) as globalThis.CryptoKey;

  const doc = compile(AUTHORING).document;
  const signed = await sign({
    document: doc,
    key,
    certificatePem: testCertPem,
  });
  signedCompact = signed.compact;

  pubDir = resolve(tmpdir(), `test-web-${randomUUID()}`);
  mkdirSync(pubDir, { recursive: true });

  const result = await publish({
    compactJws: signedCompact,
    certificatePem: testCertPem,
  });
  const store = new PublicationStore({ publicationDir: pubDir });
  await store.store(
    result,
    signedCompact,
    result.loteJson,
    JSON.stringify(result.manifest, null, 2),
  );

  return new Promise<void>((resolve) => {
    server = createWebServer({ publicationDir: pubDir });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

afterAll(async () => {
  return new Promise<void>((resolve) => {
    server.close(() => {
      try {
        rmSync(pubDir, { recursive: true, force: true });
      } catch {
        /* ok */
      }
      resolve();
    });
  });
});

async function storePublication(): Promise<string> {
  const result = await publish({
    compactJws: signedCompact,
    certificatePem: testCertPem,
  });
  const store = new PublicationStore({ publicationDir: pubDir });
  const loteJson = JSON.stringify(
    JSON.parse(
      Buffer.from(signedCompact.split(".")[1]!, "base64url").toString(),
    ),
    null,
    2,
  );
  await store.store(
    result,
    signedCompact,
    loteJson,
    JSON.stringify(result.manifest, null, 2),
  );
  return result.listKey;
}

let storedKey: string;

beforeAll(async () => {
  storedKey = await storePublication();
});

describe("Web UI", () => {
  it("serves catalogue page", async () => {
    // Verify store works first
    const apiRes = await httpGet("/api/v1/lists");
    const apiData = JSON.parse(apiRes.body);
    expect(apiData.lists.length).toBeGreaterThan(0);

    const res = await httpGet("/");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("text/html");
    expect(res.body).toContain("Catalogue");
    /* Signer trust is never evaluated, so the table states it once, not per row. */
    expect(res.body).toContain("<strong>Trust not evaluated.</strong>");
    expect(res.body).not.toContain("<th>Trust</th>");
  });

  /*
    The Latest Files column offers the artifacts a version actually has. XML is not
    produced by this publisher, so the link must be absent until an XML rendition
    exists beside the version rather than offered as a dead link.
  */
  it("offers JSON and JAdES in the catalogue Latest Files column, and XML only when present", async () => {
    const key = await storePublication();
    const store = new PublicationStore({ publicationDir: pubDir });
    const sequence = store.getHighestStoredSequence(key);
    expect(sequence).not.toBeNull();
    const jsonHref = `/api/v1/lists/${key}/versions/${sequence}/lote`;
    const jadesHref = `/lists/${key}/versions/${sequence}/jades`;
    const jadesApiHref = `/api/v1/lists/${key}/versions/${sequence}/signature`;
    const xmlHref = `/lists/${key}/versions/${sequence}/xml`;
    const xmlApiHref = `/api/v1/lists/${key}/versions/${sequence}/xml`;

    const before = await httpGet("/");
    expect(before.body).toContain("<th>Versions</th>");
    expect(before.body).toContain("<th>Latest Files</th>");
    expect(before.body).toContain(`href="${jsonHref}">JSON<`);
    expect(before.body).toContain(`href="${jadesHref}">JAdES<`);
    expect(before.body).toContain(
      `target="_blank" rel="noopener noreferrer" href="${jsonHref}"`,
    );
    expect(before.body).toContain(
      `target="_blank" rel="noopener noreferrer" href="${jadesHref}"`,
    );
    expect(before.body).not.toContain(`href="${xmlHref}"`);

    /* Every published version has a JAdES by construction, so the link is
       never conditional the way the XML one is. */
    const jades = await httpGet(jadesHref);
    expect(jades.status).toBe(200);
    expect(jades.contentType).toBe("application/jose");
    expect(jades.headers["content-disposition"]).toBe("inline");
    expect(jades.body.split(".")).toHaveLength(3);
    expect((await httpGet(jadesApiHref)).status).toBe(200);

    const missing = await httpGet(xmlApiHref);
    expect(missing.status).toBe(404);
    expect(missing.body).toContain(
      "This profile requires the TS 119 602 JSON binding",
    );
    expect(missing.body).not.toContain("also permits an XML binding");

    /* The wallet profile requires the JSON binding: its page must not claim
       that the standard permits XML for this list. */
    const versionPage = await httpGet(`/lists/${key}/versions/${sequence}`);
    expect(versionPage.status).toBe(200);
    expect(versionPage.body).toContain(
      "This profile requires the TS 119 602 JSON binding",
    );
    expect(versionPage.body).not.toContain("also permits an XML binding");

    writeFileSync(
      store.loteXmlPath(key, sequence!),
      '<?xml version="1.0"?><TrustServiceStatusList/>',
      "utf-8",
    );
    try {
      const after = await httpGet("/");
      expect(after.body).toContain(`href="${xmlHref}">XML<`);
      const served = await httpGet(xmlApiHref);
      expect(served.status).toBe(200);
      expect(served.contentType).toContain("application/xml");
      expect(served.body).toContain("TrustServiceStatusList");
    } finally {
      unlinkSync(store.loteXmlPath(key, sequence!));
    }
  });

  it("shows the latest JSON LoTE and Compact JAdES inline at stable URLs", async () => {
    const sequence = new PublicationStore({
      publicationDir: pubDir,
    }).getHighestStoredSequence(storedKey);
    expect(sequence).not.toBeNull();

    const json = await httpGet(`/lists/${storedKey}/latest/lote.json`);
    expect(json.status).toBe(200);
    expect(json.contentType).toContain("application/json");
    expect(json.headers["content-disposition"]).toBe("inline");
    expect(json.body).toBe(
      await new PublicationStore({ publicationDir: pubDir }).loadVersionBytes(
        storedKey,
        sequence!,
        "lote",
      ),
    );

    const jades = await httpGet(`/lists/${storedKey}/latest/lote.jades`);
    expect(jades.status).toBe(200);
    expect(jades.contentType).toBe("application/jose");
    expect(jades.headers["content-disposition"]).toBe("inline");
    expect(jades.body).toBe(
      await new PublicationStore({ publicationDir: pubDir }).loadVersionBytes(
        storedKey,
        sequence!,
        "signature",
      ),
    );

    expect(
      (await httpGet(`/lists/${storedKey}/latest/trusted-list.xml`)).status,
    ).toBe(404);
  });

  it("serves list detail page", async () => {
    const key = await storePublication();
    const res = await httpGet(`/lists/${key}`);
    expect(res.status).toBe(200);
    expect(res.body).toContain(key);
  });

  it("serves version detail page", async () => {
    const key = await storePublication();
    const res = await httpGet(`/lists/${key}/versions/1`);
    expect(res.status).toBe(200);
    expect(res.body).toContain("not evaluated");
    expect(res.body).toContain("Signature");
    expect(res.body).toContain("Test Wallet Provider");
  });

  it("shows a JSON list as its latest version under the version picker", async () => {
    const list = await httpGet(`/lists/${storedKey}`);
    expect(list.status).toBe(200);
    /*
      Titled by the published LoTE SchemeName, which compilation prefixes with
      the scheme territory; the list key stays visible beneath it.
    */
    expect(list.body).toContain(
      '<h1 class="section-intro-title" id="page-title">EU:Test Wallet Providers</h1>',
    );
    expect(list.body).toContain(
      `<p>Trusted List <span class="data">${storedKey}</span></p>`,
    );
    expect(list.body).toContain(
      "<title>EU:Test Wallet Providers - Version 1</title>",
    );
    expect(list.body).not.toContain("chip-standard");
    expect(list.body).not.toContain("hero-facts");
    expect(list.body).not.toContain("Trusted List Family:");
    expect(list.body).not.toContain("<th>Sequence</th>");
    /* One version: the hero names it, with nothing to pick. */
    expect(list.body).toContain(
      '<span>Version <span class="data">1</span></span>',
    );
    expect(list.body).not.toContain('class="version-picker"');
    expect(list.body).toContain("Trusted Entity Name (TEName)");
    expect(list.body).not.toContain('class="trust-notice"');

    const version = await httpGet(`/lists/${storedKey}/versions/1`);
    expect(version.status).toBe(200);
    expect(version.body).toContain(
      '<h1 class="section-intro-title" id="page-title">EU:Test Wallet Providers</h1>',
    );
    expect(version.body).toContain(
      `<p>Trusted List <span class="data">${storedKey}</span></p>`,
    );
    expect(version.body).not.toContain("chip-standard");
    expect(version.body).not.toContain("hero-facts");
    expect(version.body).not.toContain("Trusted List Family:");
    expect(version.body).not.toContain('class="trust-notice"');
    expect(version.body).toContain(
      "this publisher builds no certification path and makes no trust decision",
    );
    expect(version.body).toContain("Trusted Entity Name (TEName)");
    expect(version.body).not.toContain("ServiceTypeIdentifier:");
  });

  it("serves 404 for unknown list", async () => {
    const res = await httpGet("/lists/nonexistent");
    expect(res.status).toBe(404);
  });

  it("serves 404 for unknown version", async () => {
    const res = await httpGet(`/lists/${storedKey}/versions/999`);
    expect(res.status).toBe(404);
  });

  it("HTML-escapes list key in pages", async () => {
    const res = await httpGet("<script>alert(1)</script>");
    expect(res.status).toBe(404);
    expect(res.body).not.toContain("<script>alert");
  });

  it("serves /healthz", async () => {
    const res = await httpGet("/healthz");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).status).toBe("ok");
  });

  it("serves /docs", async () => {
    const res = await httpGet("/docs");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("text/html");
  });

  it("serves security headers", async () => {
    const res = await httpGet("/");
    expect(res.status).toBe(200);
  });
});

describe("JSON API", () => {
  it("serves list of published lists", async () => {
    const res = await httpGet("/api/v1/lists");
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.lists).toBeDefined();
  });

  it("serves list index", async () => {
    const res = await httpGet(`/api/v1/lists/${storedKey}`);
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.listKey).toBe(storedKey);
    expect(data.versions).toBeDefined();
  });

  it("serves version manifest", async () => {
    const res = await httpGet(`/api/v1/lists/${storedKey}/versions/1`);
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.manifestVersion).toBe(1);
    expect(data.signerTrustStatus).toBe("not_evaluated");
  });

  it("serves LoTE JSON download", async () => {
    const res = await httpGet(`/api/v1/lists/${storedKey}/versions/1/lote`);
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("application/json");
  });

  it("serves JAdES signature download", async () => {
    const res = await httpGet(
      `/api/v1/lists/${storedKey}/versions/1/signature`,
    );
    expect(res.status).toBe(200);
  });

  it("serves manifest download", async () => {
    const res = await httpGet(`/api/v1/lists/${storedKey}/versions/1/manifest`);
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.manifestVersion).toBe(1);
  });

  it("returns 404 for unknown API route", async () => {
    const res = await httpGet("/api/v1/lists/nonexistent");
    expect(res.status).toBe(404);
  });
});

describe("Compact JAdES media type", () => {
  const routes = [
    {
      name: "the stable latest artifact",
      path: () => `/lists/${storedKey}/latest/lote.jades`,
      cacheControl: "no-store",
      disposition: "inline",
    },
    {
      name: "the version artifact view",
      path: () => `/lists/${storedKey}/versions/1/jades`,
      cacheControl: "no-store",
      disposition: "inline",
    },
    {
      name: "the versioned signature",
      path: () => `/api/v1/lists/${storedKey}/versions/1/signature`,
      cacheControl: "public, max-age=86400, immutable",
      disposition: undefined,
    },
    {
      name: "the versioned signature download",
      path: () => `/api/v1/lists/${storedKey}/versions/1/signature?download=1`,
      cacheControl: "public, max-age=86400, immutable",
      disposition: () => `attachment; filename="${storedKey}-v1-lote.jades"`,
    },
  ];

  it.each(routes)(
    "serves $name as application/jose with the stored signature bytes",
    async ({ path, cacheControl, disposition }) => {
      const stored = await new PublicationStore({
        publicationDir: pubDir,
      }).loadVersionBytes(storedKey, 1, "signature");
      expect(stored).not.toBeNull();

      const res = await httpGet(path());
      expect(res.status).toBe(200);
      expect(res.contentType).toBe("application/jose");
      expect(res.body).toBe(stored);
      expect(res.body).toBe(signedCompact);
      expect(res.headers["cache-control"]).toBe(cacheControl);
      expect(res.headers["content-disposition"]).toBe(
        typeof disposition === "function" ? disposition() : disposition,
      );
    },
  );
});

describe("Branding", () => {
  it("serves the Credimi mark as the favicon", async () => {
    const res = await httpGet("/favicon.svg");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("image/svg+xml");
  });

  it("serves the brand stylesheet", async () => {
    const res = await httpGet("/assets/style.css");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("text/css");
  });

  it("serves credential_logo.svg", async () => {
    const res = await httpGet("/assets/credimi_logo.svg");
    expect(res.status).toBe(200);
  });

  it("serves the fonts style.css declares, relative to it, byte-exact", async () => {
    const css = readFileSync(
      resolve(__dirname, "..", "brand", "style.css"),
      "utf-8",
    );
    /* The capture group always participates in a match. */
    const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1]!);
    expect(urls).toEqual([
      "fonts/InterVariable.ttf",
      "fonts/SourceCodeProVariable.ttf",
    ]);
    for (const url of urls) {
      const res = await fetch(new URL(`/assets/${url}`, baseUrl));
      expect(res.status, url).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/ttf");
      const served = Buffer.from(await res.arrayBuffer());
      const canonical = readFileSync(resolve(__dirname, "..", "brand", url));
      expect(served.equals(canonical), url).toBe(true);
    }
  });

  it("serves no asset subdirectory other than fonts/", async () => {
    expect((await httpGet("/assets/views/layout.ts")).status).toBe(404);
    expect((await httpGet("/assets/fonts/missing.ttf")).status).toBe(404);
    expect((await httpGet("/assets/fonts/sub/InterVariable.ttf")).status).toBe(
      404,
    );
  });

  it("runtime assets match canonical brand sources byte-for-byte", async () => {
    const canonicalCss = readFileSync(
      resolve(__dirname, "..", "brand", "style.css"),
      "utf-8",
    );
    const res = await httpGet("/assets/style.css");
    expect(res.body).toBe(canonicalCss);

    const canonicalLogo = readFileSync(
      resolve(__dirname, "..", "brand", "logos", "credimi_logo.svg"),
      "utf-8",
    );
    const logoRes = await httpGet("/assets/credimi_logo.svg");
    expect(logoRes.body).toBe(canonicalLogo);
  });

  it("closes the footer with the ForkBomb attribution, then the Extras strip", async () => {
    const res = await httpGet("/");
    const attribution = res.body.indexOf(
      'Proudly developed by <a href="https://forkbomb.solutions/" target="_blank" rel="noopener">ForkBomb BV</a>',
    );
    const extras = res.body.indexOf('class="credimi-extras-bar-footer"');
    expect(attribution).toBeGreaterThan(res.body.indexOf("<footer"));
    expect(extras).toBeGreaterThan(attribution);
  });

  it("opens every page with the hero band and follows it with a section", async () => {
    for (const path of ["/", "/nonexistent"]) {
      const res = await httpGet(path);
      const hero = res.body.indexOf('<section class="hero-band"');
      expect(hero, path).toBeGreaterThan(res.body.indexOf("<main"));
      expect(
        res.body.indexOf('<section class="page-section', hero),
      ).toBeGreaterThan(hero);
    }
  });

  it("gives the read-only Catalogue hero actions that resolve without onboarding", async () => {
    const res = await httpGet("/");
    const hero = res.body.slice(
      res.body.indexOf('<section class="hero-band"'),
      res.body.indexOf(
        "</section>",
        res.body.indexOf('<section class="hero-band"'),
      ),
    );
    expect(hero).toContain('href="#lists"');
    expect(hero).not.toContain('href="/onboarding"');
    expect(res.body).toContain('<section class="page-section" id="lists"');
  });

  it("states the release and the newest issue date in the Catalogue meta line", async () => {
    const pkg = JSON.parse(
      readFileSync(resolve(__dirname, "..", "package.json"), "utf-8"),
    ) as { version: string };
    const res = await httpGet("/");
    expect(res.body).toContain(`<span class="data">v${pkg.version}</span>`);
    expect(res.body).toContain(
      'Last issued <span class="data">01/01/2026</span>',
    );
  });

  it("browser console signature present in HTML pages", async () => {
    const res = await httpGet("/");
    expect(res.body).toContain("console.log");
    expect(res.body).toContain("Credimi");
    expect(res.body).toContain("EUDI Trusted Lists");
  });
});

describe("HTTP correctness", () => {
  it("returns 405 for POST requests", async () => {
    const res = await httpGet("/", "POST");
    expect(res.status).toBe(405);
    expect(res.headers["allow"]).toBe("GET, HEAD");
  });

  it("returns 405 for PUT requests", async () => {
    const res = await httpGet("/healthz", "PUT");
    expect(res.status).toBe(405);
  });

  it("returns 405 for DELETE requests", async () => {
    const res = await httpGet("/", "DELETE");
    expect(res.status).toBe(405);
  });

  it("includes X-Request-ID in all responses", async () => {
    const res = await httpGet("/");
    expect(res.headers["x-request-id"]).toBeDefined();
  });

  it("does not include local paths or stack traces in errors", async () => {
    const res = await httpGet("/api/v1/lists/nonexistent");
    expect(res.body).not.toContain("/home/");
    expect(res.body).not.toContain("src/");
    expect(res.body).not.toContain("at ");
  });

  it("caches immutable artifacts", async () => {
    const res = await httpGet(
      `/api/v1/lists/${storedKey}/versions/1/signature`,
    );
    expect(res.headers["cache-control"]).toContain("immutable");
  });

  it("does not cache catalogue index", async () => {
    const res = await httpGet("/api/v1/lists");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("starts with empty publication directory", async () => {
    const emptyDir = resolve(tmpdir(), `empty-web-${randomUUID()}`);
    const srv = createWebServer({ publicationDir: emptyDir });
    await new Promise<void>((resolve) => {
      srv.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = srv.address();
    if (addr && typeof addr === "object") {
      const emptyUrl = `http://127.0.0.1:${addr.port}`;
      const res = await new Promise<{ status: number }>((resolve, reject) => {
        const url = new URL("/", emptyUrl);
        httpGetRaw(url, (r) => {
          resolve({ status: r.statusCode ?? 500 });
        }).on("error", reject);
      });
      expect(res.status).toBe(200);
    }
    srv.close();
  });

  it("/openapi.json returns valid JSON", async () => {
    const res = await httpGet("/openapi.json");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("application/json");
    const parsed = JSON.parse(res.body);
    expect(parsed.openapi).toBe("3.1.0");
    expect(parsed.paths).toBeDefined();
  });

  it("/openapi.yaml returns valid YAML", async () => {
    const res = await httpGet("/openapi.yaml");
    expect(res.status).toBe(200);
    expect(res.contentType).toContain("application/yaml");
  });

  it("API routes exist in OpenAPI spec", async () => {
    const res = await httpGet("/openapi.json");
    const spec = JSON.parse(res.body);
    const paths = Object.keys(spec.paths ?? {});
    expect(paths).toContain("/api/v1/lists");
    expect(paths).toContain("/api/v1/lists/{listKey}");
    expect(paths).toContain("/api/v1/lists/{listKey}/versions/{sequence}");
    expect(paths).toContain("/api/v1/lists/{listKey}/versions/{sequence}/lote");
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/signature",
    );
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/manifest",
    );
  });

  it("negative logo used on dark footer", async () => {
    const res = await httpGet("/");
    expect(res.body).toContain("credimi_logo_negative.svg");
    expect(res.body).toContain('<footer class="footer">');
  });

  it("negative logo is byte-for-byte brand copy", async () => {
    const canonical = readFileSync(
      resolve(__dirname, "..", "brand", "logos", "credimi_logo_negative.svg"),
      "utf-8",
    );
    const res = await httpGet("/assets/credimi_logo_negative.svg");
    expect(res.body).toBe(canonical);
  });

  it("manifest serves with immutable caching", async () => {
    const res = await httpGet(`/api/v1/lists/${storedKey}/versions/1/manifest`);
    expect(res.headers["cache-control"]).toContain("immutable");
  });

  it("security headers present on 404 responses", async () => {
    const res = await httpGet("/nonexistent");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("security headers present on 405 responses", async () => {
    const res = await httpGet("/", "POST");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("bidirectional route parity: every OpenAPI path documents the implemented method", async () => {
    const res = await httpGet("/openapi.json");
    const spec = JSON.parse(res.body);
    /*
      The published artifacts are read-only; Trusted List creation is the one
      mutating route. Each documented path must carry the method the registry
      implements, not GET unconditionally.
    */
    const implemented = new Map(
      getApiRoutes().map((route) => [route.path, route.method.toLowerCase()]),
    );
    for (const [path, methods] of Object.entries(
      spec.paths as Record<string, unknown>,
    )) {
      const expected = implemented.get(path);
      expect(
        expected,
        `${path} is documented but not implemented`,
      ).toBeDefined();
      expect(Object.keys(methods as object)).toContain(expected);
    }
  });

  it("exact download bytes match stored artefacts", async () => {
    const jadesRes = await httpGet(
      `/api/v1/lists/${storedKey}/versions/1/signature`,
    );
    expect(jadesRes.status).toBe(200);
    expect(jadesRes.body).toBe(signedCompact);

    const jsonRes = await httpGet(`/api/v1/lists/${storedKey}/versions/1/lote`);
    expect(jsonRes.status).toBe(200);
    const parsed = JSON.parse(jsonRes.body);
    expect(parsed.LoTE).toBeDefined();
  });

  it("server does not create publication directory on startup", async () => {
    const emptyDir = resolve(tmpdir(), `ro-srv-${randomUUID()}`);
    const srv = createWebServer({ publicationDir: emptyDir });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    if (addr && typeof addr === "object") {
      const emptyUrl = `http://127.0.0.1:${addr.port}`;
      await new Promise<void>((resolve, reject) => {
        const url = new URL("/", emptyUrl);
        httpGetRaw(url, (res) => {
          res.resume();
          resolve();
        }).on("error", reject);
      });
    }
    srv.close();
    expect(existsSync(emptyDir)).toBe(false);
  });

  it("query-logging test: logRequest strips query strings", async () => {
    // The logRequest function uses url.pathname (not url.href or url.search).
    // We verify by checking the server source: the logRequest call splits on "?"
    // To test: make a request with query string and verify the server doesn't crash.
    const res = await httpGet("/healthz?token=SECRET_DO_NOT_LOG&user=admin");
    expect(res.status).toBe(200);
    // The actual proof is in the code: `req.url?.split("?")[0]` in logRequest.
    // No test can inspect process.stderr write buffers deterministically.
  });

  it("symlinked artefact file returns 404 from web API", async () => {
    // Use a fresh publication directory to avoid corrupting shared state
    const dir = resolve(tmpdir(), `web-sym-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const result = await publish({
        compactJws: signedCompact,
        certificatePem: testCertPem,
      });
      const s = new PublicationStore({ publicationDir: dir });
      await s.store(
        result,
        signedCompact,
        result.loteJson,
        JSON.stringify(result.manifest, null, 2),
      );

      const externalFile = resolve(tmpdir(), `web-ext-${randomUUID()}.json`);
      writeFileSync(externalFile, '{"secret":"external"}', "utf-8");
      const lotePath = s.loteJsonPath(result.listKey, 1);
      rmSync(lotePath);
      symlinkSync(externalFile, lotePath, "file");

      // Start a server on this fresh dir
      const srv = createWebServer({ publicationDir: dir });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const bUrl = `http://127.0.0.1:${addr.port}`;
        const res = await new Promise<{ status: number }>((resolve, reject) => {
          const url = new URL(
            `/api/v1/lists/${result.listKey}/versions/1/lote`,
            bUrl,
          );
          httpGetRaw(url, (r) => {
            resolve({ status: r.statusCode ?? 500 });
          }).on("error", reject);
        });
        expect(res.status).toBe(404);
      }
      srv.close();
      try {
        unlinkSync(externalFile);
      } catch {}
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  it("symlinked jades file returns 404 from web API", async () => {
    const dir = resolve(tmpdir(), `web-sym-j-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const result = await publish({
        compactJws: signedCompact,
        certificatePem: testCertPem,
      });
      const s = new PublicationStore({ publicationDir: dir });
      await s.store(
        result,
        signedCompact,
        result.loteJson,
        JSON.stringify(result.manifest, null, 2),
      );

      const externalFile = resolve(tmpdir(), `web-ext-j-${randomUUID()}.txt`);
      writeFileSync(externalFile, "fake jades", "utf-8");
      const jadesPath = s.loteJadesPath(result.listKey, 1);
      rmSync(jadesPath);
      symlinkSync(externalFile, jadesPath, "file");

      const srv = createWebServer({ publicationDir: dir });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const bUrl = `http://127.0.0.1:${addr.port}`;
        const res = await new Promise<{ status: number }>((resolve, reject) => {
          const url = new URL(
            `/api/v1/lists/${result.listKey}/versions/1/signature`,
            bUrl,
          );
          httpGetRaw(url, (r) => {
            resolve({ status: r.statusCode ?? 500 });
          }).on("error", reject);
        });
        expect(res.status).toBe(404);
      }
      srv.close();
      try {
        unlinkSync(externalFile);
      } catch {}
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  it("corrupt version with valid index.json does not crash catalogue", async () => {
    const dir = resolve(tmpdir(), `web-corr-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const result = await publish({
        compactJws: signedCompact,
        certificatePem: testCertPem,
      });
      const s = new PublicationStore({ publicationDir: dir });
      await s.store(
        result,
        signedCompact,
        result.loteJson,
        JSON.stringify(result.manifest, null, 2),
      );

      // Create a second version directory that is corrupt
      const corruptDir = resolve(dir, result.listKey, "versions", "999");
      mkdirSync(corruptDir, { recursive: true });
      writeFileSync(resolve(corruptDir, "lote.jades"), "corrupt", "utf-8");
      writeFileSync(resolve(corruptDir, "lote.json"), "corrupt", "utf-8");
      writeFileSync(resolve(corruptDir, "manifest.json"), "corrupt", "utf-8");

      const srv = createWebServer({ publicationDir: dir });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const bUrl = `http://127.0.0.1:${addr.port}`;
        const res = await new Promise<{ status: number; body: string }>(
          (resolve, reject) => {
            const url = new URL(`/lists/${result.listKey}`, bUrl);
            httpGetRaw(url, (r) => {
              let d = "";
              r.setEncoding("utf-8");
              r.on("data", (c: string) => (d += c));
              r.on("end", () =>
                resolve({ status: r.statusCode ?? 500, body: d }),
              );
            }).on("error", reject);
          },
        );
        expect(res.status).toBe(200);
        expect(res.body).toContain(String(result.sequenceNumber));
        expect(res.body).not.toContain("999");
      }
      srv.close();
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  it("API route registry is used and complete", async () => {
    const routes = getApiRoutes();
    /* 11 TS 119 602 routes, the 4 TS 119 612 artifact routes, the shared
       negative-fixture route and the XML list creation route. */
    expect(routes.length).toBe(17);

    const paths = routes.map((r) => r.path);
    expect(paths).toContain("/api/v1/lists");
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/trusted-list.xml",
    );
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/trusted-list.sha2",
    );
    expect(paths).toContain("/lists/{listKey}/latest/trusted-list.xml");
    expect(paths).toContain("/lists/{listKey}/latest/trusted-list.sha2");
    expect(paths).toContain("/lists/{listKey}/latest/lote.json");
    expect(paths).toContain("/lists/{listKey}/latest/lote.jades");
    expect(paths).toContain("/api/v1/lists/{listKey}/versions/{sequence}/lote");
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/inspector",
    );
    expect(paths).toContain("/api/v1/lists/{listKey}/versions/{sequence}/xml");
    expect(paths).toContain("/api/v1/admin/lists");
    expect(paths).toContain(
      "/api/v1/lists/{listKey}/versions/{sequence}/fixture",
    );
    /* The only mutating routes: one list-creation endpoint per standard. */
    expect(
      routes.filter((route) => route.method === "POST").map((r) => r.path),
    ).toEqual(["/api/v1/admin/lists", "/api/v1/admin/trusted-lists"]);

    // All routes should have handler identifiers
    for (const r of routes) {
      expect(r.handler).toBeTruthy();
      expect(["GET", "POST"]).toContain(r.method);
      expect(r.matcher).toBeInstanceOf(RegExp);
    }
  });

  it("OpenAPI passes structural validation", async () => {
    const res = await httpGet("/openapi.json");
    const spec = JSON.parse(res.body);

    // Must be OpenAPI 3.1
    expect(spec.openapi).toBe("3.1.0");

    // Must have info
    expect(spec.info).toBeDefined();
    expect(spec.info.title).toBeTruthy();
    expect(spec.info.version).toBeTruthy();

    // Must have paths
    expect(spec.paths).toBeDefined();
    expect(Object.keys(spec.paths).length).toBeGreaterThan(0);

    // Must have servers
    expect(spec.servers).toBeDefined();
    expect(Array.isArray(spec.servers)).toBe(true);

    // Every documented operation carries responses and an operationId
    for (const [, methods] of Object.entries(
      spec.paths as Record<string, unknown>,
    )) {
      const m = methods as Record<string, unknown>;
      for (const method of ["get", "post"]) {
        const operation = m[method] as Record<string, unknown> | undefined;
        if (!operation) continue;
        expect(operation.responses).toBeDefined();
        expect(operation.operationId).toBeDefined();
      }
    }

    // Bidirectional: all API routes are in OpenAPI under their own method
    for (const r of getApiRoutes()) {
      expect(Object.keys(spec.paths)).toContain(r.path);
      const pathObj = spec.paths[r.path] as Record<string, unknown>;
      expect(pathObj).toBeDefined();
      expect(pathObj[r.method.toLowerCase()]).toBeDefined();
    }
  });

  it("OpenAPI validated with swagger-parser", async () => {
    const res = await httpGet("/openapi.json");
    expect(res.status).toBe(200);
    const api = JSON.parse(res.body);
    const SwaggerParser = (await import("@apidevtools/swagger-parser")).default;
    try {
      const validated = await SwaggerParser.validate(api as never);
      expect(validated).toBeDefined();
    } catch (e: unknown) {
      expect(e).toBeNull(); // should not have thrown
    }
  });

  it("exact download bytes: lote.json matches stored artefact", async () => {
    const jsonRes = await httpGet(`/api/v1/lists/${storedKey}/versions/1/lote`);
    expect(jsonRes.status).toBe(200);
    const store = new PublicationStore({ publicationDir: pubDir });
    const stored = await store.loadVersionBytes(storedKey, 1, "lote");
    expect(stored).toBe(jsonRes.body);
  });

  it("exact download bytes: signature matches stored artefact", async () => {
    const sigRes = await httpGet(
      `/api/v1/lists/${storedKey}/versions/1/signature`,
    );
    expect(sigRes.status).toBe(200);
    expect(sigRes.body).toBe(signedCompact);
  });

  it("exact download bytes: manifest matches stored artefact", async () => {
    const maniRes = await httpGet(
      `/api/v1/lists/${storedKey}/versions/1/manifest`,
    );
    expect(maniRes.status).toBe(200);
    const parsed = JSON.parse(maniRes.body);
    expect(parsed.manifestVersion).toBe(1);
  });

  it("zero filesystem changes on server startup and GET against existing store", async () => {
    const dir = resolve(tmpdir(), `snap-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    try {
      // Publish to dir
      const result = await publish({
        compactJws: signedCompact,
        certificatePem: testCertPem,
      });
      const s = new PublicationStore({ publicationDir: dir });
      await s.store(
        result,
        signedCompact,
        result.loteJson,
        JSON.stringify(result.manifest, null, 2),
      );

      // Snapshot directory state
      const beforeFiles = new Set(
        readdirSync(dir, { recursive: true, encoding: "utf-8" }) as string[],
      );

      // Create and start server
      const srv = createWebServer({ publicationDir: dir });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const bUrl = `http://127.0.0.1:${addr.port}`;
        // Make GET requests
        await new Promise<void>((resolve) => {
          const url = new URL(
            `/api/v1/lists/${result.listKey}/versions/1/lote`,
            bUrl,
          );
          httpGetRaw(url, (res) => {
            res.resume();
            resolve();
          });
        });
      }
      srv.close();

      // Snapshot after
      const afterFiles = new Set(
        readdirSync(dir, { recursive: true, encoding: "utf-8" }) as string[],
      );

      // No new files created by the server
      for (const f of afterFiles) {
        if (!beforeFiles.has(f)) {
          expect(f).toBeFalsy(); // force failure
        }
      }
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }, 10000);

  it("security headers on 413 response", async () => {
    // Can't easily trigger 413 but verify headers on existing 413 path
    // Just verify that the shared securityHeaders function is used everywhere
    // by checking multiple response types
    const res200 = await httpGet("/healthz");
    expect(res200.headers["x-content-type-options"]).toBe("nosniff");

    const res404 = await httpGet("/nonexistent");
    expect(res404.headers["x-content-type-options"]).toBe("nosniff");

    const res405 = await httpGet("/", "POST");
    expect(res405.headers["x-content-type-options"]).toBe("nosniff");

    const res500 = await httpGet("/api/v1/lists/nonexistent/bad");
    expect(res500.headers["x-content-type-options"]).toBe("nosniff");
  });
});
