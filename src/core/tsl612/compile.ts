/**
 * Compiles the authoring model into a namespace-correct TS 119 612
 * `TrustServiceStatusList`.
 *
 * The output is deterministic: the same input always produces the same bytes,
 * because the signature is computed over those bytes and a publication that
 * cannot be reproduced cannot be checked. Element order follows the schema
 * sequence exactly — the schema is a sequence, not a set, so a reordered list
 * is an invalid list.
 */
import {
  DEFAULT_LANGUAGE,
  EU_LOTL_SCHEME_RULES,
  EU_LOTL_SCHEME_TERRITORY,
  EU_LOTL_TSL_TYPE,
  HISTORICAL_INFORMATION_PERIOD,
  MAX_NEXT_UPDATE_MONTHS,
  NS_TSL,
  NS_TSLX,
  SCHEME_RULES_EU_COMMON,
  STATUS_DETERMINATION_EU_APPROPRIATE,
  STATUS_DETERMINATION_EU_LOTL,
  TSL_MEDIA_TYPE,
  TSL_TAG,
  TSL_TYPE_EU_GENERIC,
  TSL_VERSION_IDENTIFIER,
  schemeRulesForTerritory,
} from "./constants.js";
import type {
  ListOfTrustedListsInput,
  TrustedListInput,
  TslDigitalIdentity,
  TslElectronicAddress,
  TslOtherTslPointer,
  TslPostalAddress,
  TslProvider,
  TslService,
  TslServiceHistoryInstance,
} from "./model.js";
import {
  isStrictBase64,
  isUtcDateTime,
  mailtoUri,
  schemeNameWithTerritory,
  telUri,
} from "../model/lexical.js";
import { tslCountryCodeProblems } from "./country-code.js";
import { addUtcCalendarMonths } from "../model/calendar.js";

export class TslCompileError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "TslCompileError";
  }
}

function fail(path: string, message: string): never {
  throw new TslCompileError(message, path);
}

const INDENT = "  ";

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

/**
 * A minimal XML writer. It emits one element per line with two-space indents,
 * which keeps a published list readable and diffable; the signature is
 * computed over the canonical form, so the layout is a presentation choice and
 * not a security-relevant one.
 */
class XmlWriter {
  private readonly lines: string[] = [];
  private depth = 0;

  open(name: string, attributes: Record<string, string> = {}): this {
    const rendered = Object.entries(attributes)
      .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
      .join("");
    this.lines.push(`${INDENT.repeat(this.depth)}<${name}${rendered}>`);
    this.depth += 1;
    return this;
  }

  close(name: string): this {
    this.depth -= 1;
    this.lines.push(`${INDENT.repeat(this.depth)}</${name}>`);
    return this;
  }

  leaf(
    name: string,
    text: string,
    attributes: Record<string, string> = {},
  ): this {
    const rendered = Object.entries(attributes)
      .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
      .join("");
    this.lines.push(
      `${INDENT.repeat(this.depth)}<${name}${rendered}>${escapeText(
        text,
      )}</${name}>`,
    );
    return this;
  }

  /** A name or URI carrying the mandatory `xml:lang` of clause 5.1.4. */
  localized(name: string, text: string): this {
    return this.leaf(name, text, { "xml:lang": DEFAULT_LANGUAGE });
  }

  toString(): string {
    return this.lines.join("\n");
  }
}

function requireText(value: string | undefined, path: string): string {
  if (typeof value !== "string" || value.trim() === "")
    fail(path, `${path} is required and must not be empty.`);
  return value;
}

function requireUtc(value: string, path: string): string {
  if (!isUtcDateTime(value))
    fail(
      path,
      `${path} must be a UTC instant of the form YYYY-MM-DDThh:mm:ssZ, got '${value}'.`,
    );
  return value;
}

/**
 * Clause 5.3.15 caps the update period at six months. The comparison is
 * calendar-based, matching how the interval is written down, rather than a
 * fixed number of days.
 */
function checkNextUpdate(issue: string, nextUpdate: string): void {
  const issued = new Date(issue);
  const next = new Date(nextUpdate);
  if (next.getTime() <= issued.getTime())
    fail(
      "schemeInformation.nextUpdate",
      "NextUpdate must be later than ListIssueDateTime.",
    );
  const limit = addUtcCalendarMonths(issued, MAX_NEXT_UPDATE_MONTHS);
  if (next.getTime() > limit.getTime())
    fail(
      "schemeInformation.nextUpdate",
      `NextUpdate must be at most ${MAX_NEXT_UPDATE_MONTHS} months after ListIssueDateTime.`,
    );
}

function writePostalAddress(
  writer: XmlWriter,
  address: TslPostalAddress,
  path: string,
): void {
  writer.open("PostalAddresses");
  writer.open("PostalAddress", { "xml:lang": DEFAULT_LANGUAGE });
  writer.leaf(
    "StreetAddress",
    requireText(address.streetAddress, `${path}.streetAddress`),
  );
  writer.leaf("Locality", requireText(address.locality, `${path}.locality`));
  if (address.stateOrProvince)
    writer.leaf("StateOrProvince", address.stateOrProvince);
  if (address.postalCode) writer.leaf("PostalCode", address.postalCode);
  writer.leaf(
    "CountryName",
    requireText(address.countryName, `${path}.countryName`),
  );
  writer.close("PostalAddress");
  writer.close("PostalAddresses");
}

function writeElectronicAddress(
  writer: XmlWriter,
  address: TslElectronicAddress,
  path: string,
): void {
  writer.open("ElectronicAddress");
  writer.localized(
    "URI",
    mailtoUri(requireText(address.email, `${path}.email`)),
  );
  writer.localized("URI", requireText(address.website, `${path}.website`));
  if (address.telephone) writer.localized("URI", telUri(address.telephone));
  writer.close("ElectronicAddress");
}

function writeDigitalIdentity(
  writer: XmlWriter,
  identity: TslDigitalIdentity,
  path: string,
): void {
  const hasCertificate = typeof identity.x509CertificateBase64Der === "string";
  const hasSki = typeof identity.x509SkiBase64 === "string";
  if (!hasCertificate && !hasSki)
    fail(path, `${path} must carry an X509Certificate or an X509SKI.`);
  writer.open("ServiceDigitalIdentity");
  if (hasCertificate) {
    const value = identity.x509CertificateBase64Der!;
    if (!isStrictBase64(value))
      fail(
        `${path}.x509CertificateBase64Der`,
        "The service certificate must be strict Base64 DER, with no PEM armour and no whitespace.",
      );
    writer.open("DigitalId");
    writer.leaf("X509Certificate", value);
    writer.close("DigitalId");
  }
  if (hasSki) {
    const value = identity.x509SkiBase64!;
    if (!isStrictBase64(value))
      fail(
        `${path}.x509SkiBase64`,
        "The subject key identifier must be strict Base64.",
      );
    writer.open("DigitalId");
    writer.leaf("X509SKI", value);
    writer.close("DigitalId");
  }
  writer.close("ServiceDigitalIdentity");
}

/**
 * Clause 5.6.3, as this publisher applies it: a history instance identifies
 * the superseded service by key identifier alone. Republishing the certificate
 * would restate a current identity for a state that is no longer current.
 */
function writeHistoryInstance(
  writer: XmlWriter,
  instance: TslServiceHistoryInstance,
  path: string,
): void {
  if (instance.digitalIdentity.x509CertificateBase64Der !== undefined)
    fail(
      `${path}.digitalIdentity`,
      "A ServiceHistoryInstance must not carry an X509Certificate; it identifies the superseded service by X509SKI.",
    );
  if (instance.digitalIdentity.x509SkiBase64 === undefined)
    fail(
      `${path}.digitalIdentity`,
      "A ServiceHistoryInstance must carry at least one X509SKI.",
    );
  writer.open("ServiceHistoryInstance");
  writer.leaf(
    "ServiceTypeIdentifier",
    requireText(
      instance.serviceTypeIdentifier,
      `${path}.serviceTypeIdentifier`,
    ),
  );
  writer.open("ServiceName");
  writer.localized(
    "Name",
    requireText(instance.serviceName, `${path}.serviceName`),
  );
  writer.close("ServiceName");
  writeDigitalIdentity(
    writer,
    instance.digitalIdentity,
    `${path}.digitalIdentity`,
  );
  writer.leaf(
    "ServiceStatus",
    requireText(instance.serviceStatus, `${path}.serviceStatus`),
  );
  writer.leaf(
    "StatusStartingTime",
    requireUtc(instance.statusStartingTime, `${path}.statusStartingTime`),
  );
  writer.close("ServiceHistoryInstance");
}

function writeService(
  writer: XmlWriter,
  service: TslService,
  path: string,
): void {
  writer.open("TSPService");
  writer.open("ServiceInformation");
  writer.leaf(
    "ServiceTypeIdentifier",
    requireText(service.serviceTypeIdentifier, `${path}.serviceTypeIdentifier`),
  );
  writer.open("ServiceName");
  writer.localized(
    "Name",
    requireText(service.serviceName, `${path}.serviceName`),
  );
  writer.close("ServiceName");
  writeDigitalIdentity(
    writer,
    service.digitalIdentity,
    `${path}.digitalIdentity`,
  );
  writer.leaf(
    "ServiceStatus",
    requireText(service.serviceStatus, `${path}.serviceStatus`),
  );
  writer.leaf(
    "StatusStartingTime",
    requireUtc(service.statusStartingTime, `${path}.statusStartingTime`),
  );
  if (service.schemeServiceDefinitionUri) {
    writer.open("SchemeServiceDefinitionURI");
    writer.localized("URI", service.schemeServiceDefinitionUri);
    writer.close("SchemeServiceDefinitionURI");
  }
  if (service.serviceSupplyPoints && service.serviceSupplyPoints.length > 0) {
    writer.open("ServiceSupplyPoints");
    for (const point of service.serviceSupplyPoints)
      writer.leaf("ServiceSupplyPoint", point);
    writer.close("ServiceSupplyPoints");
  }
  if (service.tspServiceDefinitionUri) {
    writer.open("TSPServiceDefinitionURI");
    writer.localized("URI", service.tspServiceDefinitionUri);
    writer.close("TSPServiceDefinitionURI");
  }
  writer.close("ServiceInformation");
  if (service.serviceHistory && service.serviceHistory.length > 0) {
    writer.open("ServiceHistory");
    service.serviceHistory.forEach((instance, index) =>
      writeHistoryInstance(
        writer,
        instance,
        `${path}.serviceHistory[${index}]`,
      ),
    );
    writer.close("ServiceHistory");
  }
  writer.close("TSPService");
}

function writeProvider(
  writer: XmlWriter,
  provider: TslProvider,
  path: string,
): void {
  if (provider.services.length === 0)
    fail(`${path}.services`, "A Trust Service Provider must list a service.");
  writer.open("TrustServiceProvider");
  writer.open("TSPInformation");
  writer.open("TSPName");
  writer.localized("Name", requireText(provider.tspName, `${path}.tspName`));
  writer.close("TSPName");
  if (provider.tspTradeNames.length > 0) {
    writer.open("TSPTradeName");
    for (const tradeName of provider.tspTradeNames)
      writer.localized("Name", tradeName);
    writer.close("TSPTradeName");
  }
  writer.open("TSPAddress");
  writePostalAddress(writer, provider.tspAddress, `${path}.tspAddress`);
  writeElectronicAddress(
    writer,
    provider.tspElectronicAddress,
    `${path}.tspElectronicAddress`,
  );
  writer.close("TSPAddress");
  writer.open("TSPInformationURI");
  writer.localized(
    "URI",
    requireText(provider.tspInformationUri, `${path}.tspInformationUri`),
  );
  writer.close("TSPInformationURI");
  writer.close("TSPInformation");
  writer.open("TSPServices");
  provider.services.forEach((service, index) =>
    writeService(writer, service, `${path}.services[${index}]`),
  );
  writer.close("TSPServices");
  writer.close("TrustServiceProvider");
}

function writeOtherTslPointer(
  writer: XmlWriter,
  pointer: TslOtherTslPointer,
  path: string,
): void {
  writer.open("OtherTSLPointer");
  writer.open("ServiceDigitalIdentities");
  for (const certificate of pointer.certificatesBase64Der) {
    writer.open("ServiceDigitalIdentity");
    writer.open("DigitalId");
    writer.leaf("X509Certificate", certificate);
    writer.close("DigitalId");
    writer.close("ServiceDigitalIdentity");
  }
  writer.close("ServiceDigitalIdentities");
  writer.leaf("TSLLocation", requireText(pointer.location, `${path}.location`));
  /*
    Clause 5.3.13 item c). The qualifiers are the globally declared `tsl:`
    elements, which the schema validates laxly inside OtherInformation, so each
    one has to use its declared type: SchemeOperatorName and
    SchemeTypeCommunityRules are lists with language-tagged children, while
    SchemeTerritory and TSLType are plain text. `MimeType` is the one qualifier
    that lives in the additionaltypes namespace.
  */
  writer.open("AdditionalInformation");
  writer.open("OtherInformation");
  writer.open("SchemeOperatorName");
  for (const name of pointer.schemeOperatorNames)
    writer.localized("Name", name);
  writer.close("SchemeOperatorName");
  writer.close("OtherInformation");
  writer.open("OtherInformation");
  writer.open("SchemeTypeCommunityRules");
  for (const uri of pointer.schemeTypeCommunityRules)
    writer.localized("URI", uri);
  writer.close("SchemeTypeCommunityRules");
  writer.close("OtherInformation");
  writer.open("OtherInformation");
  writer.leaf("SchemeTerritory", pointer.schemeTerritory);
  writer.close("OtherInformation");
  writer.open("OtherInformation");
  writer.leaf("tslx:MimeType", pointer.mimeType);
  writer.close("OtherInformation");
  writer.open("OtherInformation");
  writer.leaf("TSLType", pointer.tslType);
  writer.close("OtherInformation");
  writer.close("AdditionalInformation");
  writer.close("OtherTSLPointer");
}

/**
 * Compiles a Trusted List to XML. The result is unsigned: `ds:Signature` is
 * the last child of `TrustServiceStatusList` and is added by the signer.
 */
export function compileTrustedList(input: TrustedListInput): string {
  const scheme = input.schemeInformation;
  /* Every country-code field — SchemeTerritory, both postal addresses — is
     checked as given. A list that carries "Italy", lowercase, or an unknown
     code is refused rather than silently rewritten before signing. */
  const countryProblems = tslCountryCodeProblems(input);
  if (countryProblems.length > 0)
    fail(countryProblems[0]!.path, countryProblems[0]!.message);
  const territory = requireText(
    scheme.schemeTerritory,
    "schemeInformation.schemeTerritory",
  );
  if (!Number.isInteger(scheme.sequenceNumber) || scheme.sequenceNumber < 1)
    fail(
      "schemeInformation.sequenceNumber",
      "TSLSequenceNumber must be a positive integer, starting at 1.",
    );
  const issue = requireUtc(
    scheme.listIssueDateTime,
    "schemeInformation.listIssueDateTime",
  );
  const nextUpdate = requireUtc(
    scheme.nextUpdate,
    "schemeInformation.nextUpdate",
  );
  checkNextUpdate(issue, nextUpdate);

  const pointer = scheme.lotlPointer;
  if (pointer.certificatesBase64Der.length === 0)
    fail(
      "schemeInformation.lotlPointer.certificatesBase64Der",
      "The pointer to the EU LOTL must carry at least one digital identity.",
    );
  for (const [index, certificate] of pointer.certificatesBase64Der.entries()) {
    if (!isStrictBase64(certificate))
      fail(
        `schemeInformation.lotlPointer.certificatesBase64Der[${index}]`,
        "A LOTL pointer certificate must be strict Base64 DER.",
      );
  }

  const writer = new XmlWriter();
  writer.open("TrustServiceStatusList", {
    xmlns: NS_TSL,
    "xmlns:tslx": NS_TSLX,
    TSLTag: TSL_TAG,
    Id: "TrustServiceStatusList",
  });

  writer.open("SchemeInformation");
  writer.leaf("TSLVersionIdentifier", String(TSL_VERSION_IDENTIFIER));
  writer.leaf("TSLSequenceNumber", String(scheme.sequenceNumber));
  writer.leaf("TSLType", TSL_TYPE_EU_GENERIC);
  writer.open("SchemeOperatorName");
  writer.localized(
    "Name",
    requireText(
      scheme.schemeOperatorName,
      "schemeInformation.schemeOperatorName",
    ),
  );
  writer.close("SchemeOperatorName");
  writer.open("SchemeOperatorAddress");
  writePostalAddress(
    writer,
    scheme.schemeOperatorAddress,
    "schemeInformation.schemeOperatorAddress",
  );
  writeElectronicAddress(
    writer,
    scheme.schemeOperatorElectronicAddress,
    "schemeInformation.schemeOperatorElectronicAddress",
  );
  writer.close("SchemeOperatorAddress");
  writer.open("SchemeName");
  writer.localized(
    "Name",
    requireText(scheme.schemeName, "schemeInformation.schemeName"),
  );
  writer.close("SchemeName");
  writer.open("SchemeInformationURI");
  writer.localized(
    "URI",
    requireText(
      scheme.schemeInformationUri,
      "schemeInformation.schemeInformationUri",
    ),
  );
  writer.close("SchemeInformationURI");
  writer.leaf(
    "StatusDeterminationApproach",
    STATUS_DETERMINATION_EU_APPROPRIATE,
  );
  writer.open("SchemeTypeCommunityRules");
  writer.localized("URI", SCHEME_RULES_EU_COMMON);
  writer.localized("URI", schemeRulesForTerritory(territory));
  writer.localized(
    "URI",
    requireText(
      scheme.nationalSchemeRulesUri,
      "schemeInformation.nationalSchemeRulesUri",
    ),
  );
  writer.close("SchemeTypeCommunityRules");
  writer.leaf("SchemeTerritory", territory);
  writer.open("PolicyOrLegalNotice");
  writer.localized(
    "TSLPolicy",
    requireText(
      scheme.policyOrLegalNoticeUri,
      "schemeInformation.policyOrLegalNoticeUri",
    ),
  );
  writer.close("PolicyOrLegalNotice");
  writer.leaf(
    "HistoricalInformationPeriod",
    String(HISTORICAL_INFORMATION_PERIOD),
  );

  writer.open("PointersToOtherTSL");
  writeOtherTslPointer(
    writer,
    {
      ...pointer,
      schemeTypeCommunityRules: [pointer.schemeTypeCommunityRules],
    },
    "schemeInformation.lotlPointer",
  );
  writer.close("PointersToOtherTSL");

  writer.leaf("ListIssueDateTime", issue);
  writer.open("NextUpdate");
  writer.leaf("dateTime", nextUpdate);
  writer.close("NextUpdate");
  writer.open("DistributionPoints");
  writer.leaf(
    "URI",
    requireText(
      scheme.distributionPointUri,
      "schemeInformation.distributionPointUri",
    ),
  );
  writer.close("DistributionPoints");
  // Clause 5.3.17: an EU Member State list publishes no Scheme Extensions.
  writer.close("SchemeInformation");

  const providers = input.providers ?? [];
  if (providers.length > 0) {
    writer.open("TrustServiceProviderList");
    providers.forEach((provider, index) =>
      writeProvider(writer, provider, `providers[${index}]`),
    );
    writer.close("TrustServiceProviderList");
  }

  writer.close("TrustServiceStatusList");
  return `<?xml version="1.0" encoding="UTF-8"?>\n${writer.toString()}\n`;
}

/**
 * Compiles a list of the lists (clause 5.3.3 `EUlistofthelists`). Like
 * `compileTrustedList` the result is unsigned. The first pointer is the list's
 * pointer to itself, carrying its own signer certificates; the rest point at
 * the selected lists. There is no TrustServiceProviderList.
 */
export function compileListOfTrustedLists(
  input: ListOfTrustedListsInput,
): string {
  if (!Number.isInteger(input.sequenceNumber) || input.sequenceNumber < 1)
    fail(
      "sequenceNumber",
      "TSLSequenceNumber must be a positive integer, starting at 1.",
    );
  const issue = requireUtc(input.listIssueDateTime, "listIssueDateTime");
  const nextUpdate = requireUtc(input.nextUpdate, "nextUpdate");
  checkNextUpdate(issue, nextUpdate);
  const operatorName = requireText(
    input.schemeOperatorName,
    "schemeOperatorName",
  );
  const location = requireText(
    input.distributionPointUri,
    "distributionPointUri",
  );
  if (input.pointers.length === 0)
    fail("pointers", "A list of the lists must point at least at one list.");

  const self: TslOtherTslPointer = {
    location,
    certificatesBase64Der: input.signerCertificatesBase64Der,
    schemeOperatorNames: [operatorName],
    schemeTypeCommunityRules: [EU_LOTL_SCHEME_RULES],
    schemeTerritory: EU_LOTL_SCHEME_TERRITORY,
    mimeType: TSL_MEDIA_TYPE,
    tslType: EU_LOTL_TSL_TYPE,
  };
  const pointers = [self, ...input.pointers];
  const locations = new Set<string>();
  for (const [index, pointer] of pointers.entries()) {
    const path = index === 0 ? "selfPointer" : `pointers[${index - 1}]`;
    if (pointer.certificatesBase64Der.length === 0)
      fail(
        `${path}.certificatesBase64Der`,
        "A pointer must carry at least one digital identity.",
      );
    for (const [at, certificate] of pointer.certificatesBase64Der.entries()) {
      if (!isStrictBase64(certificate))
        fail(
          `${path}.certificatesBase64Der[${at}]`,
          "A pointer certificate must be strict Base64 DER.",
        );
    }
    if (pointer.schemeOperatorNames.length === 0)
      fail(
        `${path}.schemeOperatorNames`,
        "A pointer must name the operator of the list it points at.",
      );
    if (locations.has(pointer.location))
      fail(
        `${path}.location`,
        `Two pointers name the same location '${pointer.location}'.`,
      );
    locations.add(pointer.location);
  }

  const writer = new XmlWriter();
  writer.open("TrustServiceStatusList", {
    xmlns: NS_TSL,
    "xmlns:tslx": NS_TSLX,
    TSLTag: TSL_TAG,
    Id: "TrustServiceStatusList",
  });
  writer.open("SchemeInformation");
  writer.leaf("TSLVersionIdentifier", String(TSL_VERSION_IDENTIFIER));
  writer.leaf("TSLSequenceNumber", String(input.sequenceNumber));
  writer.leaf("TSLType", EU_LOTL_TSL_TYPE);
  writer.open("SchemeOperatorName");
  writer.localized("Name", operatorName);
  writer.close("SchemeOperatorName");
  writer.open("SchemeOperatorAddress");
  writePostalAddress(
    writer,
    input.schemeOperatorAddress,
    "schemeOperatorAddress",
  );
  writeElectronicAddress(
    writer,
    input.schemeOperatorElectronicAddress,
    "schemeOperatorElectronicAddress",
  );
  writer.close("SchemeOperatorAddress");
  writer.open("SchemeName");
  writer.localized(
    "Name",
    schemeNameWithTerritory(
      requireText(input.schemeName, "schemeName"),
      EU_LOTL_SCHEME_TERRITORY,
    ),
  );
  writer.close("SchemeName");
  writer.open("SchemeInformationURI");
  writer.localized(
    "URI",
    requireText(input.schemeInformationUri, "schemeInformationUri"),
  );
  writer.close("SchemeInformationURI");
  writer.leaf("StatusDeterminationApproach", STATUS_DETERMINATION_EU_LOTL);
  writer.open("SchemeTypeCommunityRules");
  writer.localized("URI", EU_LOTL_SCHEME_RULES);
  writer.close("SchemeTypeCommunityRules");
  writer.leaf("SchemeTerritory", EU_LOTL_SCHEME_TERRITORY);
  writer.open("PolicyOrLegalNotice");
  writer.localized(
    "TSLLegalNotice",
    requireText(input.legalNotice, "legalNotice"),
  );
  writer.close("PolicyOrLegalNotice");
  writer.leaf(
    "HistoricalInformationPeriod",
    String(HISTORICAL_INFORMATION_PERIOD),
  );
  writer.open("PointersToOtherTSL");
  pointers.forEach((pointer, index) =>
    writeOtherTslPointer(
      writer,
      pointer,
      index === 0 ? "selfPointer" : `pointers[${index - 1}]`,
    ),
  );
  writer.close("PointersToOtherTSL");
  writer.leaf("ListIssueDateTime", issue);
  writer.open("NextUpdate");
  writer.leaf("dateTime", nextUpdate);
  writer.close("NextUpdate");
  writer.open("DistributionPoints");
  writer.leaf("URI", location);
  writer.close("DistributionPoints");
  writer.close("SchemeInformation");
  writer.close("TrustServiceStatusList");
  return `<?xml version="1.0" encoding="UTF-8"?>\n${writer.toString()}\n`;
}

/** The default LOTL pointer qualifiers, for the list-creation form's defaults. */
export const DEFAULT_LOTL_SCHEME_RULES = EU_LOTL_SCHEME_RULES;
