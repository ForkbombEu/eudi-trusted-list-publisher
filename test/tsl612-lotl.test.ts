import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicationStore } from "../src/core/publication/store.js";
import { PublicationReader } from "../src/core/publication/reader.js";
import { TrustedListStore } from "../src/core/publication/tsl-store.js";
import { generateSigningMaterial } from "../src/core/authoring/signing-material.js";
import { createTrustedListList } from "../src/core/tsl612/create-list.js";
import { verifyTrustedList } from "../src/core/tsl612/sign.js";
import { verifyEnveloped } from "../src/xmlsec/index.js";
import {
  EU_LOTL_SCHEME_RULES,
  EU_LOTL_TSL_TYPE,
  SCHEME_RULES_EU_COMMON,
  STATUS_DETERMINATION_EU_LOTL,
  TSL_TYPE_EU_GENERIC,
} from "../src/core/tsl612/constants.js";
import {
  LOTL_LIST_KEY,
  LotlError,
  createListOfTrustedLists,
  latestListOfTrustedLists,
  lotlCandidates,
  lotlDrift,
  publishListOfTrustedLists,
  readListOfTrustedListsPointers,
  type LotlIdentity,
  type LotlPublishDeps,
} from "../src/core/tsl612/lotl.js";

const BASE = "https://publisher.example";

const IDENTITY: LotlIdentity = {
  schemeOperatorName: "Example TEST LOTL Operator",
  schemeName: "Example TEST List of Trusted Lists",
  schemeOperatorStreet: "Via Roma 1",
  schemeOperatorLocality: "Roma",
  schemeOperatorPostalCode: "00100",
  schemeOperatorCountry: "IT",
  schemeOperatorEmail: "lotl@publisher.example",
  schemeOperatorWebsite: "https://publisher.example",
  schemeInformationUri: "https://publisher.example/lotl",
  legalNotice: "Test list of trusted lists. It has no legal effect.",
};

let root: string;
let certificatesDir: string;
let deps: LotlPublishDeps;
const childKeys: Record<"it" | "fr" | "broken", string> = {
  it: "",
  fr: "",
  broken: "",
};

async function child(
  territory: string,
  operator: string,
  defects: string[] = [],
): Promise<string> {
  const material = generateSigningMaterial({
    certificatesDir,
    schemeOperatorName: operator,
    schemeTerritory: territory,
    profile: "trusted-list",
  });
  const der = new X509Certificate(
    readFileSync(material.certFile, "utf-8"),
  ).raw.toString("base64");
  const result = await createTrustedListList(
    {
      schemeOperatorName: operator,
      schemeTerritory: territory,
      schemeName: `${operator} list`,
      schemeOperatorStreet: "Street 1",
      schemeOperatorLocality: "City",
      schemeOperatorCountry: territory,
      schemeOperatorEmail: "op@publisher.example",
      schemeOperatorWebsite: "https://publisher.example",
      schemeInformationUri: "https://publisher.example/scheme",
      nationalSchemeRulesUri: "https://publisher.example/rules",
      policyUri: "https://publisher.example/policy",
      lotlCertificatesBase64Der: [der],
      lotlSchemeOperatorNames: ["European Commission"],
      keyFile: material.keyFile,
      certFile: material.certFile,
      allowedServiceProfiles: ["eaa-providers"],
      defects,
    },
    {
      store: deps.store,
      signingConfigPath: join(root, "signing.yaml"),
      inspectorClient: null,
      publicBaseUrl: BASE,
    },
  );
  if (!result.success) throw new Error(result.error);
  return result.listKey;
}

function childXml(listKey: string): string {
  return deps.store.loadLatest(listKey)!.artifacts.xml;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tsl612-lotl-"));
  certificatesDir = join(root, "certificates");
  const publicationDir = join(root, "publication");
  const store = new TrustedListStore({ publicationDir });
  deps = {
    store,
    reader: new PublicationReader(
      new PublicationStore({ publicationDir }),
      store,
    ),
    certificatesDir,
    publicBaseUrl: BASE,
    inspectorClient: null,
  };
  childKeys.it = await child("IT", "Italian Child Operator");
  childKeys.fr = await child("FR", "French Child Operator");
  childKeys.broken = await child("DE", "Broken Child Operator", [
    "incorrect_signing_certificate",
  ]);
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("test LOTL candidates", () => {
  it("offers healthy lists with their verified signer and excludes broken fixtures", () => {
    const candidates = lotlCandidates(deps.reader, deps.store);
    const byKey = new Map(candidates.map((entry) => [entry.listKey, entry]));
    for (const key of [childKeys.it, childKeys.fr]) {
      const entry = byKey.get(key)!;
      expect(entry.eligible, entry.reasons.join(" ")).toBe(true);
      expect(entry.pointer!.certificateBase64Der).toBe(
        verifyEnveloped(childXml(key)).certificateBase64Der,
      );
      expect(entry.notes.join(" ")).toContain(
        "https://ec.europa.eu/tools/lotl/eu-lotl.xml",
      );
    }
    const broken = byKey.get(childKeys.broken)!;
    expect(broken.eligible).toBe(false);
    expect(broken.reasons.join(" ")).toContain("intentionally broken");
  });
});

describe("test LOTL publication", () => {
  it("refuses unusable selections and identities without storing anything", async () => {
    const attempts: [string[], LotlIdentity, RegExp][] = [
      [[], IDENTITY, /at least one/],
      [["no_such_list"], IDENTITY, /not a published/],
      [[childKeys.broken], IDENTITY, /intentionally broken/],
      [[childKeys.it, childKeys.it], IDENTITY, /selected twice/],
      [
        [childKeys.it],
        { ...IDENTITY, schemeOperatorName: "Example LOTL Operator" },
        /TEST/,
      ],
      [
        [childKeys.it],
        {
          ...IDENTITY,
          distributionPointUri: "https://ec.europa.eu/tools/lotl/eu-lotl.xml",
        },
        /europa\.eu/,
      ],
    ];
    for (const [childListKeys, identity, message] of attempts)
      await expect(
        createListOfTrustedLists({ identity, childListKeys }, deps),
      ).rejects.toThrow(message);
    await expect(
      publishListOfTrustedLists({ childListKeys: [childKeys.it] }, deps),
    ).rejects.toThrow(/create it first/);
    expect(deps.store.getHighestStoredSequence(LOTL_LIST_KEY)).toBeNull();
  });

  it("creates a signed LOTL whose pointers name the children's real signers and locations", async () => {
    const result = await createListOfTrustedLists(
      { identity: IDENTITY, childListKeys: [childKeys.it, childKeys.fr] },
      deps,
    );
    expect(result.sequenceNumber).toBe(1);
    expect(verifyTrustedList(result.xml).valid).toBe(true);
    expect(result.manifest.trustedList).toMatchObject({
      tslType: EU_LOTL_TSL_TYPE,
      statusDeterminationApproach: STATUS_DETERMINATION_EU_LOTL,
      schemeTerritory: "EU",
      schemeOperatorName: IDENTITY.schemeOperatorName,
      schemeName: `EU:${IDENTITY.schemeName}`,
      providerCount: 0,
    });
    expect(result.manifest.family).toBe("lotl");

    const latest = latestListOfTrustedLists(deps.store)!;
    const signer = new X509Certificate(
      Buffer.from(latest.signerCertificateBase64Der, "base64"),
    );
    expect(signer.subject).toContain("C=EU");
    expect(signer.subject).toContain(`O=${IDENTITY.schemeOperatorName}`);
    expect(latest.identity.distributionPointUri).toBe(
      `${BASE}/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`,
    );

    const [self, ...children] = readListOfTrustedListsPointers(result.xml);
    expect(self).toMatchObject({
      location: latest.identity.distributionPointUri,
      certificatesBase64Der: [latest.signerCertificateBase64Der],
      schemeTypeCommunityRules: [EU_LOTL_SCHEME_RULES],
      tslType: EU_LOTL_TSL_TYPE,
    });
    expect(children).toHaveLength(2);
    const [italian] = children;
    const xml = childXml(childKeys.it);
    expect(italian).toEqual({
      location: `${BASE}/lists/${childKeys.it}/latest/trusted-list.xml`,
      certificatesBase64Der: [verifyEnveloped(xml).certificateBase64Der],
      schemeOperatorNames: ["Italian Child Operator"],
      schemeTypeCommunityRules: [
        SCHEME_RULES_EU_COMMON,
        "http://uri.etsi.org/TrstSvc/TrustedList/schemerules/IT",
      ],
      schemeTerritory: "IT",
      mimeType: "application/vnd.etsi.tsl+xml",
      tslType: TSL_TYPE_EU_GENERIC,
    });
    /* The location is the child's own published DistributionPoints URI. */
    expect(xml).toMatch(
      new RegExp(`<DistributionPoints>\\s*<URI>${italian!.location}</URI>`),
    );

    await expect(
      createListOfTrustedLists(
        { identity: IDENTITY, childListKeys: [childKeys.it] },
        deps,
      ),
    ).rejects.toThrow(LotlError);
  });

  it("publishes a new version with the same signer and leaves the earlier one intact", async () => {
    const first = deps.store.loadVersion(LOTL_LIST_KEY, 1).artifacts!.xml;
    const firstSigner = latestListOfTrustedLists(
      deps.store,
    )!.signerCertificateBase64Der;
    await expect(
      publishListOfTrustedLists(
        {
          childListKeys: [childKeys.it],
          identity: { ...IDENTITY, schemeOperatorName: "Other TEST Operator" },
        },
        deps,
      ),
    ).rejects.toThrow(/cannot change/);

    const result = await publishListOfTrustedLists(
      {
        childListKeys: [childKeys.fr],
        identity: { ...IDENTITY, schemeName: `EU:${IDENTITY.schemeName}` },
      },
      deps,
    );
    expect(result.sequenceNumber).toBe(2);
    expect(result.manifest.trustedList.schemeName).toBe(
      `EU:${IDENTITY.schemeName}`,
    );
    expect(deps.store.loadVersion(LOTL_LIST_KEY, 1).artifacts!.xml).toBe(first);
    const latest = latestListOfTrustedLists(deps.store)!;
    expect(latest.signerCertificateBase64Der).toBe(firstSigner);
    expect(latest.pointers.map((pointer) => pointer.location)).toEqual([
      latest.identity.distributionPointUri,
      `${BASE}/lists/${childKeys.fr}/latest/trusted-list.xml`,
    ]);
    expect(
      lotlCandidates(deps.reader, deps.store).find(
        (entry) => entry.listKey === childKeys.fr,
      )!.notes,
    ).toEqual([expect.stringContaining("not this test LOTL")]);
  });

  it("reports a pointer whose child is gone", () => {
    rmSync(join(deps.store.publicationDir, childKeys.fr), {
      recursive: true,
      force: true,
    });
    const latest = latestListOfTrustedLists(deps.store)!;
    expect(lotlDrift(latest, lotlCandidates(deps.reader, deps.store))).toEqual([
      expect.objectContaining({
        kind: "missing",
        location: `${BASE}/lists/${childKeys.fr}/latest/trusted-list.xml`,
      }),
    ]);
  });
});
