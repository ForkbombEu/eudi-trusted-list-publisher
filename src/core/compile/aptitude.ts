/**
 * Compilation of an APTITUDE PR #135 pilot LoTE.
 *
 * The pilot profile is an overlay on the shared entity model, not a second
 * authoring format: `compileEntity()` is reused, while the list-level
 * components that the pilot prohibits (PointersToOtherLoTE, DistributionPoints,
 * SchemeExtensions) are never emitted. Input that asks for one of those
 * components is refused rather than silently stripped.
 */
import type { AuthoringInput } from "../model/authoring.js";
import type {
  ListAndSchemeInformation,
  LoTE,
  LoTEDocument,
} from "../model/types.js";
import { compileEntity, type EntityCompileProfile } from "./compile.js";
import {
  getPilotProfile,
  pilotAllowsServiceType,
  type PilotProfile,
  type PilotProfileFamily,
} from "../profiles/aptitude-pr135-1941b7f.js";
import { LOTE_VERSION_IDENTIFIER } from "../profiles/wallet-provider/constants.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import {
  normalizeUtcDateTime,
  schemeNameWithTerritory,
} from "../model/lexical.js";

export interface AptitudeCompileResult {
  readonly document: LoTEDocument;
  readonly profile: PilotProfile;
}

function toMultiLang(
  values: readonly { lang: string; value: string }[],
): { lang: string; value: string }[] {
  return values.map(({ lang, value }) => ({ lang, value }));
}

function toMultiLangURI(
  values: readonly { lang: string; uriValue: string }[],
): { lang: string; uriValue: string }[] {
  return values.map(({ lang, uriValue }) => ({ lang, uriValue }));
}

function toPostalAddress(
  values: readonly {
    lang: string;
    StreetAddress: string;
    Locality?: string;
    StateOrProvince?: string;
    PostalCode?: string;
    Country: string;
  }[],
): {
  lang: string;
  StreetAddress: string;
  Locality?: string;
  StateOrProvince?: string;
  PostalCode?: string;
  Country: string;
}[] {
  return values.map(
    ({
      lang,
      StreetAddress,
      Locality,
      StateOrProvince,
      PostalCode,
      Country,
    }) => ({
      lang,
      StreetAddress,
      Locality,
      StateOrProvince,
      PostalCode,
      Country,
    }),
  );
}

/**
 * Compiles one pilot list. Every refusal happens before signing; no invalid
 * component is emitted and then removed.
 */
export function compileAptitudeLote(
  family: PilotProfileFamily,
  input: AuthoringInput,
): AptitudeCompileResult {
  const profile = getPilotProfile(family);
  const scheme = input.scheme;

  if (scheme.schemeTerritory !== "EU")
    throw new Error(`${profile.label} fix SchemeTerritory at EU.`);
  if (
    scheme.distributionPoints.length > 0 ||
    (scheme.selfPointerCertificates?.length ?? 0) > 0 ||
    scheme.selfPointerMimeType !== undefined
  )
    throw new Error(
      `${profile.label} publish no PointersToOtherLoTE or DistributionPoints; the OJA supplies the fixed endpoint.`,
    );
  if ((scheme.schemeInformationURI?.length ?? 0) !== 1)
    throw new Error(
      `${profile.label} require exactly one SchemeInformationURI: the configured OJA publication URI.`,
    );
  if (!scheme.policyUri?.trim())
    throw new Error(`${profile.label} require PolicyOrLegalNotice.`);

  const listIssue = new Date(input.listIssueDateTime);
  const nextUpdate = new Date(input.nextUpdate);
  if (Number.isNaN(listIssue.getTime()) || Number.isNaN(nextUpdate.getTime()))
    throw new Error(
      "ListIssueDateTime and NextUpdate must be valid date-times.",
    );
  if (nextUpdate <= listIssue)
    throw new Error("NextUpdate must be later than ListIssueDateTime.");
  const latest = addUtcCalendarMonths(listIssue, 6);
  if (nextUpdate > latest)
    throw new Error(
      `${profile.label} require NextUpdate within six calendar months of ListIssueDateTime.`,
    );
  if (
    !Number.isInteger(input.loTESequenceNumber) ||
    input.loTESequenceNumber < 1
  )
    throw new Error("LoTESequenceNumber must be a positive integer.");

  if (profile.historicalInformationPeriod !== undefined) {
    if (
      input.scheme.historicalInformationPeriod !== undefined &&
      input.scheme.historicalInformationPeriod !==
        profile.historicalInformationPeriod
    )
      throw new Error(
        `${profile.label} fix HistoricalInformationPeriod at ${profile.historicalInformationPeriod}.`,
      );
  } else if (input.scheme.historicalInformationPeriod !== undefined)
    throw new Error(
      `${profile.label} do not publish HistoricalInformationPeriod.`,
    );

  const entityProfile: EntityCompileProfile = {
    label: profile.label,
    usesServiceStatus: profile.usesServiceStatus,
    requiresLegalBasisReference: profile.requiresLegalBasisReference,
    allowServiceUniqueIdentifier: profile.requiresServiceUniqueIdentifier,
    requireServiceUniqueIdentifier: profile.requiresServiceUniqueIdentifier,
    allowHistoryServiceTypeIdentifier: false,
  };

  for (const entity of input.entities) {
    if (!entity.teTradeName || entity.teTradeName.length === 0)
      throw new Error(`${profile.label} require TETradeName.`);
    for (const service of entity.services) {
      if (!pilotAllowsServiceType(profile, service.serviceTypeIdentifier))
        throw new Error(
          `Service type '${service.serviceTypeIdentifier}' is not allowed for ${profile.label}.`,
        );
      if (service.serviceDigitalIdentity.x509Certificates.length === 0)
        throw new Error(
          `${profile.label} services require at least one X.509 trust-anchor certificate.`,
        );
      if (
        profile.requiresServiceSupplyPoint &&
        (!service.serviceSupplyPoints ||
          service.serviceSupplyPoints.length === 0)
      )
        throw new Error(
          `${profile.label} services require a machine-processable ServiceSupplyPoint.`,
        );
    }
  }

  const schemeInformationURI = toMultiLangURI(scheme.schemeInformationURI!);
  const schemeInfo: ListAndSchemeInformation = {
    LoTEVersionIdentifier: LOTE_VERSION_IDENTIFIER,
    LoTESequenceNumber: input.loTESequenceNumber,
    LoTEType: profile.loTEType,
    SchemeOperatorName: toMultiLang(input.schemeOperator.name),
    SchemeOperatorAddress: {
      SchemeOperatorPostalAddress: toPostalAddress(
        input.schemeOperator.postalAddress,
      ),
      SchemeOperatorElectronicAddress: toMultiLangURI(
        input.schemeOperator.electronicAddress,
      ),
    },
    SchemeName: scheme.schemeName.map(({ lang, value }) => ({
      lang,
      value: schemeNameWithTerritory(value, scheme.schemeTerritory),
    })),
    SchemeInformationURI: schemeInformationURI,
    StatusDeterminationApproach: profile.statusDeterminationApproach,
    SchemeTypeCommunityRules: [{ lang: "en", uriValue: profile.schemeRules }],
    SchemeTerritory: scheme.schemeTerritory,
    PolicyOrLegalNotice: [
      { LoTEPolicy: { lang: "en", uriValue: scheme.policyUri } },
    ],
    ListIssueDateTime: normalizeUtcDateTime(input.listIssueDateTime),
    NextUpdate: normalizeUtcDateTime(input.nextUpdate),
  };
  if (profile.historicalInformationPeriod !== undefined)
    schemeInfo.HistoricalInformationPeriod =
      profile.historicalInformationPeriod;

  const lote: LoTE = { ListAndSchemeInformation: schemeInfo };
  if (input.entities.length > 0)
    lote.TrustedEntitiesList = input.entities.map((entity) =>
      compileEntity(entity, entityProfile),
    );

  return { document: { LoTE: lote }, profile };
}
