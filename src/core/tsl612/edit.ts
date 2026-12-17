import { X509Certificate } from "node:crypto";
import { parseXml, canonicalizeWithoutSignature } from "../../xmlsec/xml.js";
import { compileTrustedList } from "./compile.js";
import { isStrictBase64 } from "../model/lexical.js";
import type {
  TrustedListInput,
  TslPostalAddress,
  TslElectronicAddress,
  TslLotlPointer,
} from "./model.js";

export interface TslEditDocument {
  schemeInformation: {
    schemeOperatorName: string;
    schemeOperatorAddress: Required<TslPostalAddress>;
    schemeOperatorElectronicAddress: Required<TslElectronicAddress>;
    schemeName: string;
    schemeInformationUri: string;
    nationalSchemeRulesUri: string;
    policyOrLegalNoticeUri: string;
    distributionPointUri: string;
    lotlPointer: TslLotlPointer;
  };
  providers: {
    tspName: string;
    tspTradeNames: string[];
    tspAddress: Required<TslPostalAddress>;
    tspElectronicAddress: Required<TslElectronicAddress>;
    tspInformationUri: string;
    services: {
      serviceName: string;
      schemeServiceDefinitionUri: string;
      tspServiceDefinitionUri: string;
      serviceSupplyPoints: string[];
    }[];
  }[];
}

/** Refuse an edit when the authoring model cannot reproduce the published XML. */
export function assertTslEditRoundTrip(
  xml: string,
  input: TrustedListInput,
): void {
  using published = parseXml(xml);
  using reproduced = parseXml(compileTrustedList(input));
  const normalize = (document: typeof published) =>
    canonicalizeWithoutSignature(document)
      .toString("utf8")
      .replace(/>\s+</g, "><");
  if (normalize(published) !== normalize(reproduced))
    throw new Error(
      "This XML contains data the editor cannot preserve. Editing is refused.",
    );
}

/** Only these values may be edited; service identities, status and history are not inputs. */
export function tslEditDocument(input: TrustedListInput): TslEditDocument {
  const s = input.schemeInformation;
  const postal = (a: typeof s.schemeOperatorAddress) => ({
    streetAddress: a.streetAddress,
    locality: a.locality,
    stateOrProvince: a.stateOrProvince ?? "",
    postalCode: a.postalCode ?? "",
    countryName: a.countryName,
  });
  const electronic = (a: typeof s.schemeOperatorElectronicAddress) => ({
    email: a.email,
    website: a.website,
    telephone: a.telephone ?? "",
  });
  return {
    schemeInformation: {
      schemeOperatorName: s.schemeOperatorName,
      schemeOperatorAddress: postal(s.schemeOperatorAddress),
      schemeOperatorElectronicAddress: electronic(
        s.schemeOperatorElectronicAddress,
      ),
      schemeName: s.schemeName,
      schemeInformationUri: s.schemeInformationUri,
      nationalSchemeRulesUri: s.nationalSchemeRulesUri,
      policyOrLegalNoticeUri: s.policyOrLegalNoticeUri,
      distributionPointUri: s.distributionPointUri,
      lotlPointer: {
        ...s.lotlPointer,
        certificatesBase64Der: [...s.lotlPointer.certificatesBase64Der],
        schemeOperatorNames: [...s.lotlPointer.schemeOperatorNames],
      },
    },
    providers: (input.providers ?? []).map((p) => ({
      tspName: p.tspName,
      tspTradeNames: [...p.tspTradeNames],
      tspAddress: postal(p.tspAddress),
      tspElectronicAddress: electronic(p.tspElectronicAddress),
      tspInformationUri: p.tspInformationUri,
      services: p.services.map((service) => ({
        serviceName: service.serviceName,
        schemeServiceDefinitionUri: service.schemeServiceDefinitionUri ?? "",
        tspServiceDefinitionUri: service.tspServiceDefinitionUri ?? "",
        serviceSupplyPoints: [...(service.serviceSupplyPoints ?? [])],
      })),
    })),
  };
}

export interface TslEditField {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly multiline: boolean;
}

/** Flat HTML field names are generated from the same whitelist used by the service. */
export function tslEditFields(edit: TslEditDocument): TslEditField[] {
  const result: TslEditField[] = [];
  // Empty providers/services arrays are containers, not editable string lists.
  const walk = (value: unknown, path: string[], labels: string[]): void => {
    if (
      Array.isArray(value) &&
      (path.at(-1) === "providers" || path.at(-1) === "services")
    ) {
      value.forEach((v, i) =>
        walk(
          v,
          [...path, String(i)],
          [
            ...labels,
            `${path.at(-1) === "providers" ? "Provider" : "Service"} ${i + 1}`,
          ],
        ),
      );
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value))
        walk(
          child,
          [...path, key],
          [
            ...labels,
            key
              .replace(/([a-z])([A-Z])/g, "$1 $2")
              .replace(/^./, (c) => c.toUpperCase()),
          ],
        );
    } else if (
      typeof value === "string" ||
      (Array.isArray(value) && value.every((v) => typeof v === "string"))
    ) {
      result.push({
        name: `edit.${path.join(".")}`,
        label: labels.join(" / "),
        value: Array.isArray(value) ? value.join("\n") : value,
        multiline: Array.isArray(value),
      });
    }
  };
  walk(edit, [], []);
  return result;
}

/** Apply only supplied, whitelisted controls to a copy of the authenticated version. */
export function applyTslEdit(
  input: TrustedListInput,
  fields: Record<string, string>,
): TrustedListInput {
  const allowed = new Map(
    tslEditFields(tslEditDocument(input)).map((field) => [field.name, field]),
  );
  const result = structuredClone(input);
  for (const [name, value] of Object.entries(fields)) {
    if (!name.startsWith("edit.")) continue;
    const field = allowed.get(name);
    if (!field || typeof value !== "string")
      throw new Error(`Unknown or invalid edit field: ${name}.`);
    const parts = name.slice(5).split(".");
    let target: unknown = result;
    for (const part of parts.slice(0, -1)) {
      if (!target || typeof target !== "object")
        throw new Error(`Invalid edit path: ${name}.`);
      target = (target as Record<string, unknown>)[part];
    }
    if (!target || typeof target !== "object")
      throw new Error(`Invalid edit path: ${name}.`);
    (target as Record<string, unknown>)[parts.at(-1)!] = field.multiline
      ? value
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : value;
  }
  return result;
}

/** Keep the same certificate-to-provider relationship required during onboarding. */
export function validateTslEdit(input: TrustedListInput): void {
  const pointer = input.schemeInformation.lotlPointer;
  let location: URL;
  try {
    location = new URL(pointer.location);
  } catch {
    throw new Error("The LOTL pointer location must be an HTTP(S) URL.");
  }
  if (location.protocol !== "http:" && location.protocol !== "https:")
    throw new Error("The LOTL pointer location must be an HTTP(S) URL.");
  if (pointer.certificatesBase64Der.length === 0)
    throw new Error(
      "The LOTL pointer must contain at least one signing certificate.",
    );
  for (const certificate of pointer.certificatesBase64Der) {
    if (!isStrictBase64(certificate))
      throw new Error(
        "Each LOTL pointer certificate must be Base64 DER on one line.",
      );
    try {
      new X509Certificate(Buffer.from(certificate, "base64"));
    } catch {
      throw new Error(
        "Each LOTL pointer certificate must be a valid X.509 certificate.",
      );
    }
  }
  if (pointer.schemeOperatorNames.length === 0)
    throw new Error("The LOTL pointer must name its scheme operator.");
  for (const provider of input.providers ?? []) {
    for (const service of provider.services) {
      const encoded = service.digitalIdentity.x509CertificateBase64Der;
      if (!encoded) continue;
      const subject = new X509Certificate(Buffer.from(encoded, "base64"))
        .subject;
      const organisation = subject
        .split("\n")
        .find((line) => line.startsWith("O="))
        ?.slice(2)
        .trim();
      if (
        organisation &&
        organisation !== provider.tspName &&
        (!provider.tspTradeNames.includes(organisation) ||
          !service.schemeServiceDefinitionUri)
      )
        throw new Error(
          `The certificate organisation '${organisation}' differs from provider '${provider.tspName}'; include it as a trade name and provide the scheme service definition URI.`,
        );
    }
  }
}
