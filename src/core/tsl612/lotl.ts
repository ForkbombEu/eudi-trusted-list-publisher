/**
 * A test-only list of the lists (TS 119 612 clause 5.3.3, `EUlistofthelists`)
 * that points at Trusted Lists this publisher has already published.
 *
 * It is not the European Commission's LOTL and must never read as one: the
 * operator identity is supplied by the administrator and has to say TEST, no
 * Commission location is accepted, and its signing key is its own. Every child
 * pointer is taken from the child's stored, integrity-checked bytes: the
 * certificate is the one that actually signed the child, the location is the
 * child's own DistributionPoints. Nothing an administrator types can make the
 * LOTL vouch for a key that did not sign the list it points at.
 *
 * The children keep their own pointer to the real EU LOTL. Pointing at a list
 * from here does not make that list point back, and candidates say so.
 */
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyEnveloped } from "../../xmlsec/index.js";
import { deriveListKeyFromParts } from "../authoring/list-creation.js";
import { generateSigningMaterial } from "../authoring/signing-material.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import { countryCodeError } from "../model/country-code.js";
import { toUtcDateTime } from "../model/lexical.js";
import type {
  InspectorClient,
  InspectorEvaluation,
} from "../inspector/inspector.js";
import type { PublicationReader } from "../publication/reader.js";
import {
  buildTrustedListManifest,
  type TrustedListManifest,
} from "../publication/tsl-manifest.js";
import type { TrustedListStore } from "../publication/tsl-store.js";
import { compileListOfTrustedLists } from "./compile.js";
import {
  EU_LOTL_SCHEME_TERRITORY,
  EU_LOTL_TSL_TYPE,
  MAX_NEXT_UPDATE_MONTHS,
  SCHEME_RULES_EU_COMMON,
  TSL_MEDIA_TYPE,
  TSL_TYPE_EU_GENERIC,
  schemeRulesForTerritory,
} from "./constants.js";
import type { TslOtherTslPointer } from "./model.js";
import {
  commitTrustedListPublication,
  evaluatePublishedTrustedList,
  type PublishedTrustedList,
} from "./publish.js";
import {
  readListOfTrustedListsPointers,
  readListOfTrustedListsScheme,
  readTrustedList,
  readTrustedListMetadata,
} from "./read.js";
import { validateTslXml } from "./schema.js";
import { signTrustedList, TslSigningError } from "./sign.js";

export { readListOfTrustedListsPointers };

/** The one list key a deployment publishes its test LOTL under. */
export const LOTL_LIST_KEY = "eu-test-lotl";
/** The manifest family of the test LOTL. */
export const LOTL_FAMILY = "lotl";

export type LotlPointer = TslOtherTslPointer;

export class LotlError extends Error {
  constructor(
    message: string,
    readonly findings: readonly string[] = [],
  ) {
    super(message);
    this.name = "LotlError";
  }
}

/** The administrator-supplied identity of the test LOTL's scheme operator. */
export interface LotlIdentity {
  /** Must contain the word TEST. Also the signer certificate's subject O. */
  readonly schemeOperatorName: string;
  /** Must contain the word TEST. */
  readonly schemeName: string;
  readonly schemeOperatorStreet: string;
  readonly schemeOperatorLocality: string;
  readonly schemeOperatorPostalCode?: string;
  /** Two-letter country code of the postal address. */
  readonly schemeOperatorCountry: string;
  readonly schemeOperatorEmail: string;
  readonly schemeOperatorWebsite: string;
  readonly schemeOperatorTelephone?: string;
  readonly schemeInformationUri: string;
  /** Written as TSLLegalNotice. */
  readonly legalNotice: string;
  /**
   * Where the LOTL is published. On creation it defaults to this publisher's
   * stable latest route; afterwards it is fixed by the published self pointer.
   */
  readonly distributionPointUri?: string;
}

export interface LatestLotl {
  readonly sequenceNumber: number;
  readonly xml: string;
  readonly manifest: TrustedListManifest;
  readonly identity: LotlIdentity & { readonly distributionPointUri: string };
  /** Every pointer in document order; the first is the LOTL's own. */
  readonly pointers: readonly LotlPointer[];
  /** The certificate that signed the stored bytes, strict Base64 DER. */
  readonly signerCertificateBase64Der: string;
}

/** What the LOTL would publish about one child, from its verified bytes. */
export interface LotlChildPointer {
  readonly listKey: string;
  readonly sequenceNumber: number;
  /** The child's own DistributionPoints URI. */
  readonly location: string;
  /** The certificate that signed the child's stored bytes. */
  readonly certificateBase64Der: string;
  readonly certificateSha256: string;
  readonly schemeOperatorNames: readonly string[];
  readonly schemeTerritory: string;
  readonly tslType: string;
}

export interface LotlCandidate {
  readonly listKey: string;
  readonly sequenceNumber: number | null;
  /** True only when `pointer` is present and `reasons` is empty. */
  readonly eligible: boolean;
  /** Why the list cannot be pointed at. */
  readonly reasons: readonly string[];
  /** Facts that do not block selection, such as where the list points back. */
  readonly notes: readonly string[];
  /** Present whenever the signer and location could be read and verified. */
  readonly pointer: LotlChildPointer | null;
}

export interface LotlDriftItem {
  readonly location: string;
  readonly listKey: string | null;
  readonly kind:
    "missing" | "certificate-changed" | "location-changed" | "ineligible";
  readonly detail: string;
}

export interface LotlPublishDeps {
  readonly store: TrustedListStore;
  readonly reader: PublicationReader;
  /** `TLP_CERTIFICATES_DIR`; the LOTL key lives beneath it. */
  readonly certificatesDir: string | undefined;
  readonly publicBaseUrl: string;
  readonly inspectorClient?: InspectorClient | null;
  readonly now?: () => Date;
}

export interface LotlPublishResult {
  readonly listKey: string;
  readonly sequenceNumber: number;
  readonly xml: string;
  readonly manifest: TrustedListManifest;
  readonly pointers: readonly LotlChildPointer[];
  readonly inspector?: InspectorEvaluation;
  /** The version is published but its Inspector evidence was not filed. */
  readonly warning?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The latest published test LOTL, read and signature-checked from its stored
 * bytes, or null when none has been published.
 */
export function latestListOfTrustedLists(
  store: TrustedListStore,
): LatestLotl | null {
  const highest = store.getHighestStoredSequence(LOTL_LIST_KEY);
  if (highest === null) return null;
  const loaded = store.loadVersion(LOTL_LIST_KEY, highest);
  if (!loaded.artifacts)
    throw new LotlError(
      `Version ${highest} of '${LOTL_LIST_KEY}' is unreadable: ${loaded.diagnostic}.`,
    );
  const { xml, manifest } = loaded.artifacts;
  if (manifest.trustedList.tslType !== EU_LOTL_TSL_TYPE)
    throw new LotlError(
      `'${LOTL_LIST_KEY}' holds a list of type '${manifest.trustedList.tslType}', not a list of the lists.`,
    );
  const signature = verifyEnveloped(xml);
  if (!signature.valid || !signature.certificateBase64Der)
    throw new LotlError(
      `Version ${highest} of '${LOTL_LIST_KEY}' does not verify.`,
      signature.findings,
    );
  let scheme;
  let pointers;
  try {
    scheme = readListOfTrustedListsScheme(xml);
    pointers = readListOfTrustedListsPointers(xml);
  } catch (error) {
    throw new LotlError(
      `Version ${highest} of '${LOTL_LIST_KEY}' cannot be read: ${errorText(error)}`,
    );
  }
  const address = scheme.schemeOperatorAddress;
  const electronic = scheme.schemeOperatorElectronicAddress;
  return {
    sequenceNumber: highest,
    xml,
    manifest,
    identity: {
      schemeOperatorName: scheme.schemeOperatorName,
      schemeName: scheme.schemeName,
      schemeOperatorStreet: address.streetAddress,
      schemeOperatorLocality: address.locality,
      ...(address.postalCode
        ? { schemeOperatorPostalCode: address.postalCode }
        : {}),
      schemeOperatorCountry: address.countryName,
      schemeOperatorEmail: electronic.email,
      schemeOperatorWebsite: electronic.website,
      ...(electronic.telephone
        ? { schemeOperatorTelephone: electronic.telephone }
        : {}),
      schemeInformationUri: scheme.schemeInformationUri,
      legalNotice: scheme.legalNotice,
      distributionPointUri: scheme.distributionPointUri,
    },
    pointers,
    signerCertificateBase64Der: signature.certificateBase64Der,
  };
}

/** One XML list, judged from its latest stored version. */
function candidate(
  reader: PublicationReader,
  listKey: string,
  now: Date,
  latest: LatestLotl | null,
): LotlCandidate {
  const reasons: string[] = [];
  const notes: string[] = [];
  const sequenceNumber = reader.latestXmlSequence(listKey);
  const artifacts =
    sequenceNumber === null ? null : reader.xmlVersion(listKey, sequenceNumber);
  if (sequenceNumber === null || !artifacts)
    return {
      listKey,
      sequenceNumber,
      eligible: false,
      reasons: [
        "The latest stored version is unreadable or fails its integrity check.",
      ],
      notes,
      pointer: null,
    };
  const { xml, manifest } = artifacts;

  if (manifest.trustedList.tslType !== TSL_TYPE_EU_GENERIC)
    reasons.push(
      `It is not a generic EU Trusted List: TSLType is '${manifest.trustedList.tslType}'.`,
    );
  if (manifest.fixture?.fixtureMode === "intentionally-broken")
    reasons.push(
      `It is an intentionally broken fixture (${manifest.fixture.selectedDefects.join(", ")}).`,
    );
  if (manifest.signingCertificateFindings.length > 0)
    reasons.push(
      `Its signing certificate does not meet the Scheme Operator profile: ${manifest.signingCertificateFindings.join(" ")}`,
    );
  /* The stored manifest is a record, not a proof: the bytes are checked again. */
  const schema = validateTslXml(xml);
  if (!schema.valid)
    reasons.push("It does not validate against the pinned TS 119 612 schemas.");
  const signature = verifyEnveloped(xml);
  let pointer: LotlChildPointer | null = null;
  if (!signature.valid || !signature.certificateBase64Der) {
    reasons.push(
      `Its signature does not verify: ${signature.findings.join(" ")}`,
    );
  } else if (
    signature.certificateFingerprint !== manifest.signingCertificateSha256
  ) {
    reasons.push(
      "The certificate that signed it is not the one its manifest records.",
    );
  } else {
    try {
      const scheme = readTrustedList(xml).schemeInformation;
      pointer = {
        listKey,
        sequenceNumber,
        location: scheme.distributionPointUri,
        certificateBase64Der: signature.certificateBase64Der,
        certificateSha256: signature.certificateFingerprint,
        schemeOperatorNames: [scheme.schemeOperatorName],
        schemeTerritory: scheme.schemeTerritory,
        tslType: TSL_TYPE_EU_GENERIC,
      };
      if (Date.parse(scheme.nextUpdate) <= now.getTime())
        reasons.push(`Its NextUpdate ${scheme.nextUpdate} has passed.`);
      const back = scheme.lotlPointer;
      if (!latest || back.location !== latest.identity.distributionPointUri)
        notes.push(
          `Its own LOTL pointer names ${back.location}, not this test LOTL; a validator following that pointer does not reach this test LOTL.`,
        );
      else if (
        !back.certificatesBase64Der.includes(latest.signerCertificateBase64Der)
      )
        notes.push(
          "Its own LOTL pointer names this test LOTL's location but not its signing certificate.",
        );
    } catch (error) {
      reasons.push(`It cannot be read as a Trusted List: ${errorText(error)}`);
    }
  }
  return {
    listKey,
    sequenceNumber,
    eligible: pointer !== null && reasons.length === 0,
    reasons,
    notes,
    pointer,
  };
}

/**
 * Every published TS 119 612 list other than the test LOTL, each judged from
 * its latest version's stored bytes. TS 119 602 lists are not candidates.
 */
export function lotlCandidates(
  reader: PublicationReader,
  store: TrustedListStore,
  now: Date = new Date(),
): LotlCandidate[] {
  let latest: LatestLotl | null = null;
  try {
    latest = latestListOfTrustedLists(store);
  } catch {
    /* An unreadable LOTL only changes the back-pointer notes. */
  }
  const candidates: LotlCandidate[] = [];
  for (const listKey of reader.listKeys()) {
    if (listKey === LOTL_LIST_KEY) continue;
    let format;
    try {
      format = reader.formatOf(listKey);
    } catch (error) {
      candidates.push({
        listKey,
        sequenceNumber: null,
        eligible: false,
        reasons: [errorText(error)],
        notes: [],
        pointer: null,
      });
      continue;
    }
    if (format !== "xml") continue;
    candidates.push(candidate(reader, listKey, now, latest));
  }
  return candidates;
}

/**
 * How the latest LOTL's child pointers differ from what the children are now.
 * Pointers are matched by location, then by certificate.
 */
export function lotlDrift(
  latest: LatestLotl,
  candidates: readonly LotlCandidate[],
): LotlDriftItem[] {
  const drift: LotlDriftItem[] = [];
  for (const pointer of latest.pointers) {
    if (pointer.tslType === EU_LOTL_TSL_TYPE) continue;
    const atLocation = candidates.find(
      (entry) => entry.pointer?.location === pointer.location,
    );
    if (!atLocation) {
      const moved = candidates.find(
        (entry) =>
          entry.pointer !== null &&
          pointer.certificatesBase64Der.includes(
            entry.pointer.certificateBase64Der,
          ),
      );
      drift.push(
        moved
          ? {
              location: pointer.location,
              listKey: moved.listKey,
              kind: "location-changed",
              detail: `'${moved.listKey}' is now published at ${moved.pointer!.location}.`,
            }
          : {
              location: pointer.location,
              listKey: null,
              kind: "missing",
              detail:
                "No published list with a verifiable signature is at this location any more.",
            },
      );
      continue;
    }
    if (
      !pointer.certificatesBase64Der.includes(
        atLocation.pointer!.certificateBase64Der,
      )
    )
      drift.push({
        location: pointer.location,
        listKey: atLocation.listKey,
        kind: "certificate-changed",
        detail: `'${atLocation.listKey}' is now signed by a certificate this pointer does not carry.`,
      });
    else if (!atLocation.eligible)
      drift.push({
        location: pointer.location,
        listKey: atLocation.listKey,
        kind: "ineligible",
        detail: atLocation.reasons.join(" "),
      });
  }
  return drift;
}

const TEST_MARKER = /\bTEST\b/;

function httpUrlProblem(field: string, value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${field} must be an HTTP(S) URL.`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return `${field} must be an HTTP(S) URL.`;
  const host = url.hostname.toLowerCase();
  if (host === "europa.eu" || host.endsWith(".europa.eu"))
    return `${field} must not name a europa.eu address: this LOTL is not the European Commission's.`;
  return null;
}

function identityProblem(
  identity: LotlIdentity & { distributionPointUri: string },
): string | null {
  const required: ReadonlyArray<readonly [string, string | undefined]> = [
    ["schemeOperatorName", identity.schemeOperatorName],
    ["schemeName", identity.schemeName],
    ["schemeOperatorStreet", identity.schemeOperatorStreet],
    ["schemeOperatorLocality", identity.schemeOperatorLocality],
    ["schemeOperatorCountry", identity.schemeOperatorCountry],
    ["schemeOperatorEmail", identity.schemeOperatorEmail],
    ["schemeOperatorWebsite", identity.schemeOperatorWebsite],
    ["schemeInformationUri", identity.schemeInformationUri],
    ["legalNotice", identity.legalNotice],
    ["distributionPointUri", identity.distributionPointUri],
  ];
  for (const [field, value] of required)
    if (typeof value !== "string" || value.trim() === "")
      return `${field} is required.`;
  if (!TEST_MARKER.test(identity.schemeOperatorName))
    return "schemeOperatorName must contain the word TEST, so the list cannot be mistaken for the EU LOTL.";
  if (!TEST_MARKER.test(identity.schemeName))
    return "schemeName must contain the word TEST, so the list cannot be mistaken for the EU LOTL.";
  if (identity.schemeOperatorName.length > 64)
    return "schemeOperatorName must be at most 64 characters, the limit of the signer certificate's subject O.";
  const country = countryCodeError(
    "schemeOperatorCountry",
    identity.schemeOperatorCountry,
  );
  if (country) return country;
  if (
    !/^[^@\s]+@[^@\s]+$/.test(
      identity.schemeOperatorEmail.replace(/^mailto:/, ""),
    )
  )
    return "schemeOperatorEmail must be an email address.";
  for (const [field, value] of [
    ["schemeOperatorWebsite", identity.schemeOperatorWebsite],
    ["schemeInformationUri", identity.schemeInformationUri],
    ["distributionPointUri", identity.distributionPointUri],
  ] as const) {
    const problem = httpUrlProblem(field, value);
    if (problem) return problem;
  }
  return null;
}

/** The selected children, in selection order, or the reason they cannot be. */
function selectedPointers(
  candidates: readonly LotlCandidate[],
  childListKeys: readonly string[],
  ownLocation: string,
): LotlChildPointer[] {
  if (childListKeys.length === 0)
    throw new LotlError("Select at least one published Trusted List.");
  const seen = new Set<string>();
  const locations = new Set<string>([ownLocation]);
  const pointers: LotlChildPointer[] = [];
  for (const listKey of childListKeys) {
    if (seen.has(listKey))
      throw new LotlError(`'${listKey}' is selected twice.`);
    seen.add(listKey);
    const entry = candidates.find((item) => item.listKey === listKey);
    if (!entry)
      throw new LotlError(
        `'${listKey}' is not a published TS 119 612 Trusted List.`,
      );
    if (!entry.eligible || !entry.pointer)
      throw new LotlError(
        `'${listKey}' cannot be pointed at: ${entry.reasons.join(" ")}`,
        entry.reasons,
      );
    if (locations.has(entry.pointer.location))
      throw new LotlError(
        `'${listKey}' is published at ${entry.pointer.location}, which another selected list or this LOTL already uses.`,
      );
    locations.add(entry.pointer.location);
    pointers.push(entry.pointer);
  }
  return pointers;
}

interface SigningMaterial {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
}

function materialPaths(
  certificatesDir: string,
  schemeOperatorName: string,
): { keyFile: string; certFile: string } {
  const directory = join(
    resolve(certificatesDir),
    deriveListKeyFromParts(EU_LOTL_SCHEME_TERRITORY, schemeOperatorName),
  );
  return {
    keyFile: join(directory, "signing-key.pem"),
    certFile: join(directory, "signing-cert.pem"),
  };
}

/**
 * The LOTL's own signing material. It is generated once under the configured
 * certificates root and reused afterwards; a later version never silently
 * rotates to a new key.
 */
function signingMaterial(
  certificatesDir: string | undefined,
  schemeOperatorName: string,
  generate: boolean,
): SigningMaterial {
  if (!certificatesDir?.trim())
    throw new LotlError(
      "TLP_CERTIFICATES_DIR is not configured, so the LOTL has no signing material.",
    );
  const paths = materialPaths(certificatesDir, schemeOperatorName);
  if (!existsSync(paths.certFile) || !existsSync(paths.keyFile)) {
    if (!generate)
      throw new LotlError(
        `The LOTL's signing material is missing at ${paths.certFile}; it is not regenerated, because that would change the key the published LOTL is signed with.`,
      );
    try {
      generateSigningMaterial({
        certificatesDir,
        schemeOperatorName,
        schemeTerritory: EU_LOTL_SCHEME_TERRITORY,
        profile: "trusted-list",
      });
    } catch (error) {
      throw new LotlError(
        `The LOTL's signing material could not be generated: ${errorText(error)}`,
      );
    }
  }
  return {
    privateKeyPem: readFileSync(paths.keyFile, "utf-8"),
    certificatePem: readFileSync(paths.certFile, "utf-8"),
  };
}

async function publishVersion(
  sequenceNumber: number,
  identity: LotlIdentity & { distributionPointUri: string },
  childListKeys: readonly string[],
  deps: LotlPublishDeps,
  generateMaterial: boolean,
): Promise<LotlPublishResult> {
  const invalid = identityProblem(identity);
  if (invalid) throw new LotlError(invalid);
  const now = deps.now ? deps.now() : new Date();
  const pointers = selectedPointers(
    lotlCandidates(deps.reader, deps.store, now),
    childListKeys,
    identity.distributionPointUri,
  );
  const material = signingMaterial(
    deps.certificatesDir,
    identity.schemeOperatorName,
    generateMaterial,
  );
  const signerDer = new X509Certificate(material.certificatePem).raw.toString(
    "base64",
  );

  let xml: string;
  let signed;
  try {
    const unsigned = compileListOfTrustedLists({
      sequenceNumber,
      schemeOperatorName: identity.schemeOperatorName,
      schemeOperatorAddress: {
        streetAddress: identity.schemeOperatorStreet,
        locality: identity.schemeOperatorLocality,
        ...(identity.schemeOperatorPostalCode
          ? { postalCode: identity.schemeOperatorPostalCode }
          : {}),
        countryName: identity.schemeOperatorCountry,
      },
      schemeOperatorElectronicAddress: {
        email: identity.schemeOperatorEmail,
        website: identity.schemeOperatorWebsite,
        ...(identity.schemeOperatorTelephone
          ? { telephone: identity.schemeOperatorTelephone }
          : {}),
      },
      schemeName: identity.schemeName,
      schemeInformationUri: identity.schemeInformationUri,
      legalNotice: identity.legalNotice,
      distributionPointUri: identity.distributionPointUri,
      signerCertificatesBase64Der: [signerDer],
      pointers: pointers.map((pointer) => ({
        location: pointer.location,
        certificatesBase64Der: [pointer.certificateBase64Der],
        schemeOperatorNames: pointer.schemeOperatorNames,
        schemeTypeCommunityRules: [
          SCHEME_RULES_EU_COMMON,
          schemeRulesForTerritory(pointer.schemeTerritory),
        ],
        schemeTerritory: pointer.schemeTerritory,
        mimeType: TSL_MEDIA_TYPE,
        tslType: pointer.tslType,
      })),
      listIssueDateTime: toUtcDateTime(now),
      nextUpdate: toUtcDateTime(
        addUtcCalendarMonths(now, MAX_NEXT_UPDATE_MONTHS),
      ),
    });
    /* Signing refuses a certificate off profile, an invalid schema result
       and a signature that does not verify; nothing below runs otherwise. */
    signed = signTrustedList(unsigned, {
      privateKeyPem: material.privateKeyPem,
      certificatePem: material.certificatePem,
      expectation: {
        schemeTerritory: EU_LOTL_SCHEME_TERRITORY,
        schemeOperatorName: identity.schemeOperatorName,
      },
      signingTime: now,
    });
    xml = signed.xml;
  } catch (error) {
    throw new LotlError(
      `The LOTL could not be built: ${errorText(error)}`,
      error instanceof TslSigningError ? error.findings : [],
    );
  }

  const manifest = buildTrustedListManifest({
    listKey: LOTL_LIST_KEY,
    family: LOTL_FAMILY,
    xml,
    metadata: readTrustedListMetadata(xml),
    schema: signed.schema,
    signature: signed.signature,
    signer: {
      subject: signed.signingCertificate.subject.replace(/\n/g, ", "),
      issuer: signed.signingCertificate.issuer.replace(/\n/g, ", "),
      validFrom: signed.signingCertificate.validFrom,
      validTo: signed.signingCertificate.validTo,
      fingerprint: signed.signingCertificate.fingerprintSha256,
    },
    publishedAt: now,
    allowedServiceProfiles: [],
    signingCertificateFindings: signed.certificateProfileFindings,
  });
  const prepared: PublishedTrustedList = {
    listKey: LOTL_LIST_KEY,
    sequenceNumber: manifest.sequenceNumber,
    xml,
    manifest,
  };
  let published: PublishedTrustedList;
  try {
    /* Immutable: a concurrent publish of the same version loses here. */
    published = commitTrustedListPublication(deps.store, prepared);
  } catch (error) {
    throw new LotlError(`The LOTL could not be stored: ${errorText(error)}`);
  }

  const result = {
    listKey: LOTL_LIST_KEY,
    sequenceNumber: published.sequenceNumber,
    xml,
    manifest,
    pointers,
  };
  if (!deps.inspectorClient) return result;
  const stored = await evaluatePublishedTrustedList(
    deps.store,
    deps.inspectorClient,
    published,
    `${deps.publicBaseUrl}/lists/${LOTL_LIST_KEY}/versions/${published.sequenceNumber}`,
  );
  return {
    ...result,
    inspector: stored.evaluation,
    ...(stored.warning ? { warning: stored.warning } : {}),
  };
}

/** Creates the test LOTL: version 1, with fresh signing material. */
export async function createListOfTrustedLists(
  request: {
    readonly identity: LotlIdentity;
    readonly childListKeys: readonly string[];
  },
  deps: LotlPublishDeps,
): Promise<LotlPublishResult> {
  let format;
  try {
    format = deps.reader.formatOf(LOTL_LIST_KEY);
  } catch (error) {
    throw new LotlError(errorText(error));
  }
  if (
    format !== null ||
    deps.store.getHighestStoredSequence(LOTL_LIST_KEY) !== null
  )
    throw new LotlError(
      `'${LOTL_LIST_KEY}' already exists; publish a new version of it instead.`,
    );
  let distributionPointUri =
    request.identity.distributionPointUri?.trim() ?? "";
  if (!distributionPointUri) {
    try {
      distributionPointUri = new URL(
        `/lists/${LOTL_LIST_KEY}/latest/trusted-list.xml`,
        deps.publicBaseUrl,
      ).toString();
    } catch {
      throw new LotlError(
        "distributionPointUri could not be derived because publicBaseUrl is not a valid URL.",
      );
    }
  }
  return publishVersion(
    1,
    { ...request.identity, distributionPointUri },
    request.childListKeys,
    deps,
    true,
  );
}

/**
 * Publishes the next version of the existing test LOTL. The identity defaults
 * to the latest version's; its operator name and location cannot change,
 * because the signer certificate and every consumer are bound to them.
 */
export async function publishListOfTrustedLists(
  request: {
    readonly childListKeys: readonly string[];
    readonly identity?: LotlIdentity;
  },
  deps: LotlPublishDeps,
): Promise<LotlPublishResult> {
  const latest = latestListOfTrustedLists(deps.store);
  if (!latest)
    throw new LotlError(
      `'${LOTL_LIST_KEY}' does not exist yet; create it first.`,
    );
  const identity = { ...(request.identity ?? latest.identity) };
  if (identity.schemeOperatorName !== latest.identity.schemeOperatorName)
    throw new LotlError(
      "The scheme operator name of an existing LOTL cannot change: its signing certificate names it.",
    );
  const requested = identity.distributionPointUri?.trim();
  if (requested && requested !== latest.identity.distributionPointUri)
    throw new LotlError(
      "The location of an existing LOTL cannot change: its published pointers name it.",
    );
  return publishVersion(
    latest.sequenceNumber + 1,
    { ...identity, distributionPointUri: latest.identity.distributionPointUri },
    request.childListKeys,
    deps,
    false,
  );
}
