/**
 * PUBLIC-CERTIFICATE-ONLY Official Journal of APTITUDE (OJA) test fixture.
 *
 * The pinned APTITUDE draft says the OJA publishes, per LoTE type, a fixed
 * location and a fixed authorized signing certificate set. It is not signed and
 * is not independently authenticated: a consumer accepts it as discovery data.
 * The actual partner OJA URL and certificate sets were not supplied, so this
 * generator produces an explicitly illustrative template, not a production
 * endpoint claim. It never accepts or emits a private key.
 *
 * Fixed sets must not be rotated or shared across types. The generator refuses
 * two types with the same signer set unless the caller states an explicit new
 * profile/configuration decision.
 */
import { X509Certificate, createHash } from "node:crypto";
import {
  APTITUDE_LOTE_MEDIA_TYPE,
  APTITUDE_PILOT_PROFILE,
  APTITUDE_PILOT_PROFILE_LABEL,
  APTITUDE_PILOT_SOURCE_REVISION,
  PILOT_PROFILE_FAMILIES,
  PILOT_PROFILE_REGISTRY,
  type PilotProfileFamily,
} from "../profiles/aptitude-pr135-1941b7f.js";

export interface OjaTemplateOptions {
  /** One public certificate set per pilot LoTE type. */
  readonly signerCertificatesByType: Readonly<
    Partial<Record<PilotProfileFamily, readonly string[]>>
  >;
  /** Explicitly accept one signer set for more than one type. */
  readonly allowSharedSignerSet?: boolean;
  /** Fixed publication locations; defaults to each profile's illustrative URI. */
  readonly locations?: Readonly<Partial<Record<PilotProfileFamily, string>>>;
}

export interface OjaTemplateEntry {
  readonly family: PilotProfileFamily;
  readonly loTEType: string;
  readonly location: string;
  readonly mimeType: string;
  readonly statusDeterminationApproach: string;
  readonly schemeRules: string;
  readonly signerCertificates: readonly {
    readonly sha256: string;
    readonly pem: string;
  }[];
  readonly illustrativeOpenApiPath: string;
}

export interface OjaTemplate {
  readonly profile: string;
  readonly profileLabel: string;
  readonly sourceRevision: string;
  readonly standardStatus: "OPEN DRAFT";
  readonly unsigned: true;
  readonly independentlyAuthenticated: false;
  readonly note: string;
  readonly bootstrapAssumption: string;
  readonly illustrativeOnly: string;
  readonly types: readonly OjaTemplateEntry[];
}

function certificateOf(
  pem: string,
  family: PilotProfileFamily,
): {
  sha256: string;
  pem: string;
} {
  if (pem.includes("PRIVATE KEY"))
    throw new Error(
      `The OJA template for '${family}' may not contain a private key.`,
    );
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    throw new Error(
      `The OJA template signer set for '${family}' contains an unparseable certificate.`,
    );
  }
  return {
    sha256: createHash("sha256").update(certificate.raw).digest("hex"),
    pem: certificate.toString(),
  };
}

/**
 * Builds the illustrative OJA fixture for all seven types. Every type needs its
 * own public certificate set; the same LoTE type URI is never reused.
 */
export function buildAptitudeOjaTemplate(
  options: OjaTemplateOptions,
): OjaTemplate {
  const seenSets = new Map<string, PilotProfileFamily>();
  const types = PILOT_PROFILE_FAMILIES.map((family) => {
    const profile = PILOT_PROFILE_REGISTRY[family];
    const supplied = options.signerCertificatesByType[family];
    if (!supplied || supplied.length === 0)
      throw new Error(
        `The OJA template requires at least one public signer certificate for '${family}'.`,
      );
    const signerCertificates = supplied.map((pem) =>
      certificateOf(pem, family),
    );
    const setKey = signerCertificates
      .map((certificate) => certificate.sha256)
      .sort()
      .join(",");
    const previous = seenSets.get(setKey);
    if (previous !== undefined && options.allowSharedSignerSet !== true)
      throw new Error(
        `The OJA signer set for '${family}' is shared with '${previous}'. The pilot fixes one distinct set per type; a shared set needs an explicit new profile/configuration decision.`,
      );
    seenSets.set(setKey, family);
    return {
      family,
      loTEType: profile.loTEType,
      location: options.locations?.[family] ?? profile.illustrativeOjaLocation,
      mimeType: APTITUDE_LOTE_MEDIA_TYPE,
      statusDeterminationApproach: profile.statusDeterminationApproach,
      schemeRules: profile.schemeRules,
      signerCertificates,
      illustrativeOpenApiPath: profile.illustrativeOpenApiPath,
    } satisfies OjaTemplateEntry;
  });

  return {
    profile: APTITUDE_PILOT_PROFILE,
    profileLabel: APTITUDE_PILOT_PROFILE_LABEL,
    sourceRevision: APTITUDE_PILOT_SOURCE_REVISION,
    standardStatus: "OPEN DRAFT",
    unsigned: true,
    independentlyAuthenticated: false,
    note: "Illustrative APTITUDE OJA test fixture. It is unsigned and not independently authenticated. The fixed locations and certificate sets are local test values, not a partner OJA publication.",
    bootstrapAssumption:
      "A LoTE consumer accepts these type-specific locations and signing certificate sets as APTITUDE discovery data. Matching a certificate here does not authenticate the OJA itself.",
    illustrativeOnly:
      "The listed OpenAPI paths are illustrative. The actual fixed endpoint and authorized signing certificates are published by the OJA.",
    types,
  };
}
