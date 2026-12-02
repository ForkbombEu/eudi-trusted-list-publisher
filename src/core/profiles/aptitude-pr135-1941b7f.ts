/**
 * APTITUDE PR #135 pilot profile, pinned at head
 * 1941b7f7bae424ca99fb7365ab771ef8eff367f7 (OPEN DRAFT, reviewed 2026-12-02).
 *
 * This module is the versioned identity of the pilot and its seven JSON LoTE
 * types. It is deliberately separate from `registry.ts`: the strict ETSI
 * registry keeps describing TS 119 602 Annexes D-I, and the same EU LoTEType
 * URI can therefore appear under either profile without one silently becoming
 * the other. Nothing here is selected by hostname, filename or a missing
 * self-pointer; a publication states its profile explicitly.
 *
 * Sources: docs/topics/trusted-list-and-list-of-trusted-lists.md (list profile
 * and the additional requirements tables), docs/topics/trust-anchor-validation.md
 * (pilot LoTE profile constraints and JSON signature verification),
 * docs/includes/lote-oas3.yaml (API 1.2.0).
 */
import {
  PID_PROVIDER_LOTE_TYPE,
  PID_PROVIDER_ROLE_URI_PREFIX,
  PID_PROVIDER_SCHEME_RULES,
  PID_PROVIDER_STATUS_DETN,
  PID_SERVICE_TYPE_ISSUANCE,
  PID_SERVICE_TYPE_REVOCATION,
} from "./pid-provider/constants.js";
import {
  SERVICE_TYPE_ISSUANCE,
  SERVICE_TYPE_REVOCATION,
  WALLET_PROVIDER_LOTE_TYPE,
  WALLET_PROVIDER_ROLE_URI_PREFIX,
  WALLET_PROVIDER_SCHEME_RULES,
  WALLET_PROVIDER_STATUS_DETN,
} from "./wallet-provider/constants.js";
import {
  WRPAC_PROVIDER_LOTE_TYPE,
  WRPAC_PROVIDER_ROLE_URI_PREFIX,
  WRPAC_PROVIDER_SCHEME_RULES,
  WRPAC_PROVIDER_STATUS_DETN,
  WRPAC_SERVICE_TYPE_ISSUANCE,
  WRPAC_SERVICE_TYPE_REVOCATION,
} from "./wrpac-provider/constants.js";
import {
  WRPRC_PROVIDER_LOTE_TYPE,
  WRPRC_PROVIDER_ROLE_URI_PREFIX,
  WRPRC_PROVIDER_SCHEME_RULES,
  WRPRC_SERVICE_TYPE_ISSUANCE,
  WRPRC_SERVICE_TYPE_REVOCATION,
} from "./wrprc-provider/constants.js";
import {
  PUB_EAA_HISTORICAL_INFORMATION_PERIOD,
  PUB_EAA_PROVIDER_LOTE_TYPE,
  PUB_EAA_PROVIDER_ROLE_URI_PREFIX,
  PUB_EAA_PROVIDER_SCHEME_RULES,
  PUB_EAA_PROVIDER_STATUS_DETN,
  PUB_EAA_SERVICE_TYPE_ISSUANCE,
  PUB_EAA_SERVICE_TYPE_REVOCATION,
  PUB_EAA_SVC_STATUS_NOTIFIED,
  PUB_EAA_SVC_STATUS_WITHDRAWN,
} from "./pub-eaa-provider/constants.js";
import {
  REGISTER_SERVICE_TYPE,
  REGISTRAR_ROLE_URI_PREFIX,
  REGISTRARS_LOTE_TYPE,
  REGISTRARS_SCHEME_RULES,
  REGISTRARS_STATUS_DETN,
} from "./registrars/constants.js";
import type { ProfileFamily } from "./registry.js";

/** The only two publication profiles this Publisher understands. */
export const PUBLICATION_PROFILE_IDS = Object.freeze([
  "etsi-ts119602-v1.1.1",
  "aptitude-pr135-1941b7f",
] as const);

export type PublicationProfileId = (typeof PUBLICATION_PROFILE_IDS)[number];

export const DEFAULT_PUBLICATION_PROFILE: PublicationProfileId =
  "etsi-ts119602-v1.1.1";

export const APTITUDE_PILOT_PROFILE: PublicationProfileId =
  "aptitude-pr135-1941b7f";

export const APTITUDE_PILOT_SOURCE_REVISION =
  "1941b7f7bae424ca99fb7365ab771ef8eff367f7";

export const APTITUDE_PILOT_PROFILE_LABEL =
  "Aptitude pilot (PR #135 at 1941b7f, OPEN DRAFT)";

/** Media type of a strict ETSI TS 119 602 JAdES publication. */
export const ETSI_LOTE_MEDIA_TYPE = "application/jose";
/** The pilot publishes a JWT carrying the signed LoTE. */
export const APTITUDE_LOTE_MEDIA_TYPE = "application/jwt";

export interface PublicationProfileDescriptor {
  readonly id: PublicationProfileId;
  readonly label: string;
  readonly mediaType: string;
  /** The protected-header certificate binding the profile requires. */
  readonly certificateBinding: "x5c" | "x5t#S256";
  /** Whether the profile publishes only the current version publicly. */
  readonly currentOnlyPublic: boolean;
}

export const PUBLICATION_PROFILES: Readonly<
  Record<PublicationProfileId, PublicationProfileDescriptor>
> = Object.freeze({
  "etsi-ts119602-v1.1.1": Object.freeze({
    id: "etsi-ts119602-v1.1.1",
    label: "ETSI TS 119 602 V1.1.1 (strict Annex profiles)",
    mediaType: ETSI_LOTE_MEDIA_TYPE,
    certificateBinding: "x5c",
    currentOnlyPublic: false,
  }),
  "aptitude-pr135-1941b7f": Object.freeze({
    id: "aptitude-pr135-1941b7f",
    label: APTITUDE_PILOT_PROFILE_LABEL,
    mediaType: APTITUDE_LOTE_MEDIA_TYPE,
    certificateBinding: "x5t#S256",
    currentOnlyPublic: true,
  }),
});

export function parsePublicationProfileId(
  value: unknown,
): PublicationProfileId | undefined {
  return typeof value === "string" &&
    (PUBLICATION_PROFILE_IDS as readonly string[]).includes(value)
    ? (value as PublicationProfileId)
    : undefined;
}

export function getPublicationProfile(
  id: PublicationProfileId,
): PublicationProfileDescriptor {
  return PUBLICATION_PROFILES[id];
}

/** The seven retained JSON LoTE types. There is no eighth QEAA JSON type. */
export type PilotProfileFamily =
  | "pid-providers"
  | "wallet-providers"
  | "wrpac-providers"
  | "wrprc-providers"
  | "pub-eaa-providers"
  | "registrars"
  | "aptitude-eaa-providers";

export interface PilotServiceStatuses {
  readonly notified: string;
  readonly withdrawn: string;
}

export interface PilotProfile {
  readonly profileId: PublicationProfileId;
  readonly family: PilotProfileFamily;
  readonly label: string;
  readonly loTEType: string;
  readonly statusDeterminationApproach: string;
  readonly schemeRules: string;
  /**
   * The exact service identifiers when the profile closes the set, or null
   * where the EAA pattern admits one pair per attestation type.
   */
  readonly allowedServiceTypes: readonly string[] | null;
  /** EAA only: the type-specific Issuance/Revocation URI pattern. */
  readonly serviceTypePattern?: RegExp;
  readonly roleUriPrefix: string;
  readonly usesServiceStatus: boolean;
  readonly serviceStatuses?: PilotServiceStatuses;
  readonly historicalInformationPeriod?: number;
  readonly requiresServiceUniqueIdentifier: boolean;
  readonly requiresServiceSupplyPoint: boolean;
  readonly requiresRegistrarCertificateIdentity: boolean;
  readonly requiresLegalBasisReference: boolean;
  readonly requiresServiceCertificate: boolean;
  /**
   * The strict ETSI family whose deviation report applies, or null where the
   * type has no Annex D-I counterpart (the pilot-only EAA list).
   */
  readonly strictFamily: ProfileFamily | null;
  /** Illustrative OJA publication URI; not a production endpoint. */
  readonly illustrativeOjaLocation: string;
  /** Illustrative OpenAPI retrieval path; explicitly not authoritative. */
  readonly illustrativeOpenApiPath: string;
}

/**
 * The custom APTITUDE EAA URI values. They are pilot-specific: the EAA list has
 * no counterpart in TS 119 602 Annexes D-I.
 */
export const APTITUDE_EAA_LOTE_TYPE =
  "http://aptitude-consortium.github.io/LoTEType/EAAProvidersList";
export const APTITUDE_EAA_STATUS_DETN =
  "http://aptitude-consortium.github.io/SvcType/EAAProviderList/StatusDetn";
export const APTITUDE_EAA_SCHEME_RULES =
  "http://aptitude-consortium.github.io/SvcType/EAAProvider/schemerules/EU";
export const APTITUDE_EAA_ROLE_URI_PREFIX =
  "http://uri.etsi.org/19602/ListOfTrustedEntities/EAAProvider";
export const APTITUDE_EAA_SERVICE_TYPE_PATTERN =
  /^http:\/\/aptitude-consortium\.github\.io\/SvcType\/[^/]+\/(?:Issuance|Revocation)$/;

/**
 * The pilot corrects the printed ETSI WRPRC status-determination URI. The
 * strict registry keeps the standard's literal `WRPRCrovidersList`; this value
 * belongs to the pilot only.
 */
export const APTITUDE_WRPRC_STATUS_DETN =
  "http://uri.etsi.org/19602/WRPRCProvidersList/StatusDetn/EU";

const OJA_ILLUSTRATIVE_BASE = "https://oja.aptitude.example";

export const PILOT_PROFILE_REGISTRY: Readonly<
  Record<PilotProfileFamily, PilotProfile>
> = Object.freeze({
  "pid-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "pid-providers",
    label: "PID Providers (Aptitude pilot)",
    loTEType: PID_PROVIDER_LOTE_TYPE,
    statusDeterminationApproach: PID_PROVIDER_STATUS_DETN,
    schemeRules: PID_PROVIDER_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([
      PID_SERVICE_TYPE_ISSUANCE,
      PID_SERVICE_TYPE_REVOCATION,
    ]),
    roleUriPrefix: PID_PROVIDER_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: "pid-providers",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/pid-providers`,
    illustrativeOpenApiPath: "/lote/pid-providers",
  }),
  "wallet-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "wallet-providers",
    label: "Wallet Providers (Aptitude pilot)",
    loTEType: WALLET_PROVIDER_LOTE_TYPE,
    statusDeterminationApproach: WALLET_PROVIDER_STATUS_DETN,
    schemeRules: WALLET_PROVIDER_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([
      SERVICE_TYPE_ISSUANCE,
      SERVICE_TYPE_REVOCATION,
    ]),
    roleUriPrefix: WALLET_PROVIDER_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: true,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: "wallet-providers",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/wallet-providers`,
    illustrativeOpenApiPath: "/lote/wallet-providers",
  }),
  "wrpac-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "wrpac-providers",
    label: "WRPAC Providers (Aptitude pilot)",
    loTEType: WRPAC_PROVIDER_LOTE_TYPE,
    statusDeterminationApproach: WRPAC_PROVIDER_STATUS_DETN,
    schemeRules: WRPAC_PROVIDER_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([
      WRPAC_SERVICE_TYPE_ISSUANCE,
      WRPAC_SERVICE_TYPE_REVOCATION,
    ]),
    roleUriPrefix: WRPAC_PROVIDER_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: "wrpac-providers",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/wrpac-providers`,
    illustrativeOpenApiPath: "/lote/wrpac-providers",
  }),
  "wrprc-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "wrprc-providers",
    label: "WRPRC Providers (Aptitude pilot)",
    loTEType: WRPRC_PROVIDER_LOTE_TYPE,
    statusDeterminationApproach: APTITUDE_WRPRC_STATUS_DETN,
    schemeRules: WRPRC_PROVIDER_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([
      WRPRC_SERVICE_TYPE_ISSUANCE,
      WRPRC_SERVICE_TYPE_REVOCATION,
    ]),
    roleUriPrefix: WRPRC_PROVIDER_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: "wrprc-providers",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/wrprc-providers`,
    illustrativeOpenApiPath: "/lote/wrprc-providers",
  }),
  "pub-eaa-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "pub-eaa-providers",
    label: "Pub-EAA Providers (Aptitude pilot)",
    loTEType: PUB_EAA_PROVIDER_LOTE_TYPE,
    statusDeterminationApproach: PUB_EAA_PROVIDER_STATUS_DETN,
    schemeRules: PUB_EAA_PROVIDER_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([
      PUB_EAA_SERVICE_TYPE_ISSUANCE,
      PUB_EAA_SERVICE_TYPE_REVOCATION,
    ]),
    roleUriPrefix: PUB_EAA_PROVIDER_ROLE_URI_PREFIX,
    usesServiceStatus: true,
    serviceStatuses: Object.freeze({
      notified: PUB_EAA_SVC_STATUS_NOTIFIED,
      withdrawn: PUB_EAA_SVC_STATUS_WITHDRAWN,
    }),
    historicalInformationPeriod: PUB_EAA_HISTORICAL_INFORMATION_PERIOD,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: true,
    requiresServiceCertificate: false,
    strictFamily: "pub-eaa-providers",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/pub-eaa-providers`,
    illustrativeOpenApiPath: "/lote/pub-eaa-providers",
  }),
  registrars: Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "registrars",
    label: "Registrars and Registers (Aptitude pilot)",
    loTEType: REGISTRARS_LOTE_TYPE,
    statusDeterminationApproach: REGISTRARS_STATUS_DETN,
    schemeRules: REGISTRARS_SCHEME_RULES,
    allowedServiceTypes: Object.freeze([REGISTER_SERVICE_TYPE]),
    roleUriPrefix: REGISTRAR_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: true,
    requiresRegistrarCertificateIdentity: true,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: "registrars",
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/registrars-and-registers`,
    illustrativeOpenApiPath: "/lote/registrars-and-registers",
  }),
  "aptitude-eaa-providers": Object.freeze({
    profileId: APTITUDE_PILOT_PROFILE,
    family: "aptitude-eaa-providers",
    label: "EAA Providers (Aptitude pilot)",
    loTEType: APTITUDE_EAA_LOTE_TYPE,
    statusDeterminationApproach: APTITUDE_EAA_STATUS_DETN,
    schemeRules: APTITUDE_EAA_SCHEME_RULES,
    allowedServiceTypes: null,
    serviceTypePattern: APTITUDE_EAA_SERVICE_TYPE_PATTERN,
    roleUriPrefix: APTITUDE_EAA_ROLE_URI_PREFIX,
    usesServiceStatus: false,
    requiresServiceUniqueIdentifier: false,
    requiresServiceSupplyPoint: false,
    requiresRegistrarCertificateIdentity: false,
    requiresLegalBasisReference: false,
    requiresServiceCertificate: true,
    strictFamily: null,
    illustrativeOjaLocation: `${OJA_ILLUSTRATIVE_BASE}/publications/eaa-providers`,
    illustrativeOpenApiPath: "/lote/eaa-providers",
  }),
});

export const PILOT_PROFILE_FAMILIES = Object.freeze(
  Object.keys(PILOT_PROFILE_REGISTRY) as PilotProfileFamily[],
);

export function isPilotProfileFamily(
  value: string,
): value is PilotProfileFamily {
  return Object.prototype.hasOwnProperty.call(PILOT_PROFILE_REGISTRY, value);
}

export function getPilotProfile(family: string): PilotProfile {
  if (!isPilotProfileFamily(family))
    throw new Error(`Unknown Aptitude pilot family: ${family}`);
  return PILOT_PROFILE_REGISTRY[family];
}

export function pilotProfileForLoTEType(
  loTEType: string,
): PilotProfile | undefined {
  return Object.values(PILOT_PROFILE_REGISTRY).find(
    (profile) => profile.loTEType === loTEType,
  );
}

/** Whether a service type identifier is allowed by the pilot profile. */
export function pilotAllowsServiceType(
  profile: PilotProfile,
  serviceTypeIdentifier: string,
): boolean {
  if (profile.allowedServiceTypes)
    return profile.allowedServiceTypes.includes(serviceTypeIdentifier);
  return profile.serviceTypePattern?.test(serviceTypeIdentifier) ?? false;
}
