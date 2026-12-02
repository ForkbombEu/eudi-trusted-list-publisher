/**
 * Generates local, inspectable APTITUDE pilot candidate artifacts: one signed
 * LoTE for each of the seven types, plus the public-certificate-only OJA
 * template. Nothing is deployed and no live Aptitude endpoint is contacted.
 *
 * Every artifact is produced by the real compiler, signer and publication
 * preflight. A failed publication aborts the run; a partially written candidate
 * is never reported as generated.
 */
import { createPrivateKey, createHash, X509Certificate } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AuthoringInput,
  AuthoringService,
  AuthoringServiceHistoryInstance,
} from "../model/authoring.js";
import { compileAptitudeLote } from "../compile/aptitude.js";
import { sign } from "../signing/signing.js";
import {
  APTITUDE_PILOT_PROFILE,
  APTITUDE_PILOT_SOURCE_REVISION,
  PILOT_PROFILE_FAMILIES,
  PILOT_PROFILE_REGISTRY,
  type PilotProfile,
  type PilotProfileFamily,
} from "../profiles/aptitude-pr135-1941b7f.js";
import { addUtcCalendarMonths } from "../model/calendar.js";
import { certificateDerBase64, toUtcDateTime } from "../model/lexical.js";
import { subjectKeyIdentifierBase64 } from "../model/x509-ski.js";
import { publishSignedLote } from "../publication/external-publication.js";
import { PublicationStore } from "../publication/store.js";
import { buildAptitudeOjaTemplate, type OjaTemplate } from "./oja-template.js";

export interface PilotSigningMaterial {
  /** PEM PKCS#8 private key for the LoTE signer. */
  readonly keyPem: string;
  /** PEM public signing certificate; its O is the SchemeOperatorName. */
  readonly certPem: string;
  /** PEM trust-anchor certificate for the listed entity. */
  readonly serviceCertificatePem: string;
}

export interface GenerateAptitudePilotOptions {
  /** Root for candidate artifacts. Keep it outside the repository or ignored. */
  readonly outputDir: string;
  /** One material set per type; signer sets are never shared. */
  readonly material: Readonly<Record<PilotProfileFamily, PilotSigningMaterial>>;
  /** Fixed OJA locations, when they differ from the illustrative defaults. */
  readonly ojaLocations?: Readonly<Partial<Record<PilotProfileFamily, string>>>;
  readonly reportPath?: string;
  readonly ojaPath?: string;
  readonly clock?: Date;
}

export interface PilotArtifactReport {
  readonly profile: string;
  readonly sourceRevision: string;
  readonly standardStatus: "OPEN DRAFT";
  readonly generatedAt: string;
  readonly publicationDir: string;
  readonly ojaPath: string;
  readonly reportPath: string;
  readonly lists: readonly {
    readonly family: PilotProfileFamily;
    readonly listKey: string;
    readonly loTEType: string;
    readonly sequenceNumber: number;
    readonly latestPath: string;
    readonly compactJadesSha256: string;
    readonly loteJsonSha256: string;
    readonly signerCertificateSha256: string;
    readonly mediaType: string;
  }[];
  readonly oja: OjaTemplate;
  readonly limitations: readonly string[];
}

function organisationOf(certificate: X509Certificate): string | null {
  for (const line of certificate.subject.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("O=")) return trimmed.slice(2).trim();
  }
  return null;
}

function serviceTypes(profile: PilotProfile): string[] {
  if (profile.allowedServiceTypes) return [...profile.allowedServiceTypes];
  return [
    "http://aptitude-consortium.github.io/SvcType/mDL/Issuance",
    "http://aptitude-consortium.github.io/SvcType/mDL/Revocation",
  ];
}

function buildAuthoringInput(
  family: PilotProfileFamily,
  profile: PilotProfile,
  material: PilotSigningMaterial,
  listIssue: Date,
  nextUpdate: Date,
  ojaLocation: string,
): AuthoringInput {
  const signer = new X509Certificate(material.certPem);
  const schemeOperatorName =
    organisationOf(signer) ?? "APTITUDE Pilot Operator";
  const serviceCertificate = new X509Certificate(
    material.serviceCertificatePem,
  );
  const teName = organisationOf(serviceCertificate) ?? "APTITUDE Pilot Entity";
  const serviceCertificateDer = certificateDerBase64(
    material.serviceCertificatePem,
  );
  const listIssueText = toUtcDateTime(listIssue);
  const historyStart = toUtcDateTime(
    new Date(listIssue.getTime() - 30 * 24 * 60 * 60 * 1000),
  );
  const serviceStatuses = profile.serviceStatuses;
  if (profile.family === "pub-eaa-providers" && serviceStatuses === undefined)
    throw new Error("The Pub-EAA pilot profile has no service statuses.");

  const displayName = PILOT_PROFILE_REGISTRY[family].label;
  const services: AuthoringService[] = serviceTypes(profile).map(
    (serviceTypeIdentifier, index) => {
      const serviceName = [
        {
          lang: "en",
          value: `${teName} ${index === 0 ? "Issuance" : "Revocation"}`,
        },
      ];
      if (profile.family === "pub-eaa-providers") {
        if (!serviceStatuses)
          throw new Error("The Pub-EAA pilot profile has no service statuses.");
        const history: AuthoringServiceHistoryInstance[] = [
          {
            serviceName: [{ lang: "en", value: `${teName} withdrawn` }],
            x509Skis: [subjectKeyIdentifierBase64(serviceCertificateDer)],
            serviceStatus: serviceStatuses.withdrawn,
            statusStartingTime: historyStart,
          },
        ];
        return {
          serviceTypeIdentifier,
          serviceName,
          serviceDigitalIdentity: { x509Certificates: [serviceCertificateDer] },
          serviceStatus: serviceStatuses.notified,
          statusStartingTime: listIssueText,
          serviceHistory: history,
        };
      }
      return {
        serviceTypeIdentifier,
        serviceName,
        serviceDigitalIdentity: { x509Certificates: [serviceCertificateDer] },
        ...(profile.requiresServiceUniqueIdentifier
          ? {
              serviceUniqueIdentifier: `https://pilot.aptitude.example/${family}/wallet-solution`,
            }
          : {}),
        ...(profile.requiresServiceSupplyPoint
          ? {
              serviceSupplyPoints: [
                {
                  uriValue: `https://pilot.aptitude.example/${family}/register`,
                },
              ],
            }
          : {}),
      };
    },
  );

  return {
    schemeOperator: {
      name: [{ lang: "en", value: schemeOperatorName }],
      postalAddress: [
        {
          lang: "en",
          StreetAddress: "1 Pilot Avenue",
          Locality: "Brussels",
          PostalCode: "1000",
          Country: "BE",
        },
      ],
      electronicAddress: [
        { lang: "en", uriValue: "mailto:pilot@aptitude.example" },
        { lang: "en", uriValue: "https://pilot.aptitude.example" },
      ],
    },
    scheme: {
      schemeName: [{ lang: "en", value: `APTITUDE ${displayName}` }],
      schemeTerritory: "EU",
      schemeInformationURI: [{ lang: "en", uriValue: ojaLocation }],
      distributionPoints: [],
      policyUri: `https://pilot.aptitude.example/${family}/policy`,
    },
    listIssueDateTime: listIssueText,
    nextUpdate: toUtcDateTime(nextUpdate),
    loTESequenceNumber: 1,
    entities: [
      {
        teName: [{ lang: "en", value: teName }],
        teTradeName: [
          { lang: "en", value: `EU:APTITUDE-${family.toUpperCase()}` },
          ...(profile.requiresLegalBasisReference
            ? [{ lang: "en", value: "OJ:EU:32024R1183" }]
            : []),
        ],
        tePostalAddress: [
          {
            lang: "en",
            StreetAddress: "10 Pilot Street",
            Locality: "Brussels",
            PostalCode: "1000",
            Country: "BE",
          },
        ],
        teElectronicAddress: [
          { lang: "en", uriValue: "mailto:entity@aptitude.example" },
          { lang: "en", uriValue: "https://entity.aptitude.example" },
          { lang: "en", uriValue: "tel:+3225550100" },
        ],
        teInformationURI: [
          {
            lang: "en",
            uriValue: `https://entity.aptitude.example/${family}/policies`,
          },
          { lang: "en", uriValue: `${profile.roleUriPrefix}/IT` },
        ],
        services,
      },
    ],
  };
}

async function importSigningKey(keyPem: string): Promise<globalThis.CryptoKey> {
  const privateKey = createPrivateKey(keyPem);
  const jwk = privateKey.export({ format: "jwk" });
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  ) as Promise<globalThis.CryptoKey>;
}

/**
 * Generates all seven signed candidates, the OJA template and a machine-readable
 * report. The report never contains private key material.
 */
export async function generateAptitudePilotArtifacts(
  options: GenerateAptitudePilotOptions,
): Promise<PilotArtifactReport> {
  const clock = options.clock ?? new Date();
  const listIssue = new Date(clock);
  const nextUpdate = addUtcCalendarMonths(listIssue, 5);
  const publicationDir = join(options.outputDir, "publications");
  const ojaPath =
    options.ojaPath ?? join(options.outputDir, "oja-template.json");
  const reportPath =
    options.reportPath ?? join(options.outputDir, "pilot-report.json");
  mkdirSync(publicationDir, { recursive: true });

  const store = new PublicationStore({ publicationDir });
  const lists: PilotArtifactReport["lists"][number][] = [];

  for (const family of PILOT_PROFILE_FAMILIES) {
    const profile = PILOT_PROFILE_REGISTRY[family];
    const material = options.material[family];
    if (!material)
      throw new Error(
        `No signing material supplied for pilot type '${family}'.`,
      );
    const ojaLocation =
      options.ojaLocations?.[family] ?? profile.illustrativeOjaLocation;
    const input = buildAuthoringInput(
      family,
      profile,
      material,
      listIssue,
      nextUpdate,
      ojaLocation,
    );
    const { document } = compileAptitudeLote(family, input);
    const signingKey = await importSigningKey(material.keyPem);
    const signed = await sign({
      document,
      key: signingKey,
      certificatePem: material.certPem,
      signingTime: clock,
      profile: APTITUDE_PILOT_PROFILE,
    });
    const result = await publishSignedLote({
      compactJws: signed.compact,
      certificatePem: material.certPem,
      publicationProfile: APTITUDE_PILOT_PROFILE,
      pilotFamily: family,
      pilotSignerCertificates: [material.certPem],
      ojaPublicationUri: ojaLocation,
      publicationStore: store,
      inspectorClient: null,
      clock,
    });
    if (!result.success)
      throw new Error(
        `Pilot artifact generation failed for '${family}': ${result.error}`,
      );
    const manifest = result.publication.manifest;
    const signer = new X509Certificate(material.certPem);
    lists.push({
      family,
      listKey: result.publication.listKey,
      loTEType: profile.loTEType,
      sequenceNumber: result.publication.sequenceNumber,
      latestPath: `/lists/${result.publication.listKey}/latest/lote.jades`,
      compactJadesSha256: manifest.compactJadesSha256,
      loteJsonSha256: manifest.loteJsonSha256,
      signerCertificateSha256: createHash("sha256")
        .update(signer.raw)
        .digest("hex"),
      mediaType: manifest.mediaType ?? "",
    });
  }

  const signerCertificatesByType = Object.fromEntries(
    PILOT_PROFILE_FAMILIES.map((family) => [
      family,
      [options.material[family].certPem],
    ]),
  ) as unknown as Record<PilotProfileFamily, readonly string[]>;
  const oja = buildAptitudeOjaTemplate({
    signerCertificatesByType,
    ...(options.ojaLocations !== undefined
      ? { locations: options.ojaLocations }
      : {}),
  });
  writeFileSync(ojaPath, `${JSON.stringify(oja, null, 2)}\n`, "utf-8");

  const report: PilotArtifactReport = {
    profile: APTITUDE_PILOT_PROFILE,
    sourceRevision: APTITUDE_PILOT_SOURCE_REVISION,
    standardStatus: "OPEN DRAFT",
    generatedAt: clock.toISOString(),
    publicationDir,
    ojaPath,
    reportPath,
    lists,
    oja,
    limitations: [
      "No live Aptitude endpoint was contacted; these are local candidate artifacts.",
      "The OJA template is unsigned and not independently authenticated.",
      "The Trust Inspector external-signer resolution (Inspector prompt 10) is not implemented.",
      "Strict ETSI Annex self-pointer and scheme-information-URI arrangements do not apply to this pilot profile.",
    ],
  };
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
  return report;
}
