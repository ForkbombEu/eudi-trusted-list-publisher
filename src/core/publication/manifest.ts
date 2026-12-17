import { createHash, X509Certificate } from "node:crypto";
import { verify as verifyJades } from "../verification/verification.js";
import { verifyPilotLote } from "../verification/pilot-verification.js";
import { validateEtsiStruct } from "../validate/validate.js";
import type { LoTEDocument } from "../model/types.js";
import {
  APTITUDE_LOTE_MEDIA_TYPE,
  APTITUDE_PILOT_PROFILE,
  DEFAULT_PUBLICATION_PROFILE,
  type PublicationProfileId,
} from "../profiles/aptitude-pr135-1941b7f.js";

export interface PublicationInput {
  compactJws: string;
  certificatePem: string;
  /**
   * Publication profile. Absent means the strict ETSI TS 119 602 profile; a
   * pilot publication states its profile explicitly.
   */
  publicationProfile?: PublicationProfileId;
  /**
   * The type-specific OJA public signer set for a pilot publication. The
   * signing certificate is selected from exactly this set by x5t#S256.
   */
  pilotSignerCertificates?: readonly string[];
  /** The pilot LoTEType requested for this publication, when known. */
  expectedLoTEType?: string;
  clock?: Date;
  /**
   * Publishes an artifact whose structure does not validate, recording the
   * findings instead of refusing.
   *
   * This exists for intentionally broken test fixtures, where a schema
   * violation is the point of the artifact. It relaxes *structural* validation
   * only: the signature must still verify and the certificate must still be
   * current, so a broken fixture is never also an unauthenticated one.
   */
  allowInvalidStructure?: boolean;
}

export interface SignerInfo {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  fingerprint: string;
}

export interface Manifest {
  manifestVersion: number;
  listKey: string;
  loteIdentifier: string;
  sequenceNumber: number;
  issueDate: string;
  nextUpdateDate: string;
  loteType: string;
  schemeOperatorName: string;
  territory: string;
  publicationTimestamp: string;
  compactJadesSha256: string;
  loteJsonSha256: string;
  signingCertificateSha256: string;
  certificateSubject: string;
  certificateIssuer: string;
  certificateValidFrom: string;
  certificateValidTo: string;
  signatureValid: boolean;
  etsiSchemaValid: boolean;
  signerTrustStatus: "not_evaluated";
  /** Public scheme configuration at the time this version was published. */
  jsonEditConfig?: Record<string, unknown>;
  /**
   * Written only for a pilot publication, so every existing ETSI manifest
   * stays byte-identical. A reader treats their absence as ETSI/application/jose.
   */
  publicationProfile?: PublicationProfileId;
  mediaType?: string;
}

export interface PublicationResult {
  listKey: string;
  sequenceNumber: number;
  manifest: Manifest;
  loteJson: string;
  /** The selected signer certificate PEM; pilot publications only. */
  signerCertificatePem?: string;
  /**
   * Structural findings that were recorded rather than fatal. Only populated
   * under `allowInvalidStructure`; empty for an ordinary publication, which
   * cannot reach this point with an invalid structure at all.
   */
  structuralFindings: string[];
}

function deriveListKey(document: LoTEDocument): string {
  const info = document.LoTE.ListAndSchemeInformation;
  const territory = info.SchemeTerritory ?? "XX";
  const opName =
    info.SchemeOperatorName[0]?.value?.replace(/[^a-zA-Z0-9_-]/g, "_") ??
    "unknown";
  const safeOpName = opName.slice(0, 40);
  return `${territory}_${safeOpName}`.toLowerCase();
}

function getSignerInfo(certPem: string): SignerInfo {
  const cert = new X509Certificate(certPem);
  return {
    subject: cert.subject.replace(/\n/g, ", "),
    issuer: cert.issuer.replace(/\n/g, ", "),
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    fingerprint: cert.fingerprint256.replace(/:/g, "").toLowerCase(),
  };
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export class PublicationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    /** The individual findings behind the refusal, when there are any. */
    public readonly findings: readonly string[] = [],
  ) {
    super(message);
    this.name = "PublicationError";
  }
}

export async function publish(
  input: PublicationInput,
): Promise<PublicationResult> {
  const now = input.clock ?? new Date();

  // Reject WE BUILD detached format
  const trimmed = input.compactJws.trim();
  if (trimmed.startsWith("{")) {
    throw new PublicationError(
      "WE BUILD detached format is not supported. Use Compact JAdES serialization.",
      "DETACHED_FORMAT",
    );
  }

  // Must be compact JWS (exactly 3 base64url segments separated by dots)
  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    throw new PublicationError(
      "Input is not a valid Compact JAdES serialization",
      "INVALID_FORMAT",
    );
  }

  const compactJadesSha256 = sha256(trimmed);
  const profile = input.publicationProfile ?? DEFAULT_PUBLICATION_PROFILE;
  let document: LoTEDocument;
  let signerCertificatePem = input.certificatePem;
  let pilotSignerCertificatePem: string | undefined;

  if (profile === APTITUDE_PILOT_PROFILE) {
    const pilot = await verifyPilotLote({
      compactJws: trimmed,
      signerCertificatesPem: input.pilotSignerCertificates ?? [
        input.certificatePem,
      ],
      ...(input.clock !== undefined ? { clock: input.clock } : {}),
      ...(input.expectedLoTEType !== undefined
        ? { expectedLoTEType: input.expectedLoTEType }
        : {}),
    });
    if (!pilot.valid || !pilot.payload) {
      const findings = pilot.findings.map(
        (finding) => `${finding.code}: ${finding.message}`,
      );
      throw new PublicationError(
        `APTITUDE pilot verification failed: ${findings.join("; ")}`,
        pilot.findings[0]?.code ?? "PILOT_VERIFICATION_FAILED",
        findings,
      );
    }
    document = pilot.payload;
    pilotSignerCertificatePem = pilot.signerCertificatePem;
    signerCertificatePem = pilot.signerCertificatePem ?? signerCertificatePem;
  } else {
    const verifyResult = await verifyJades({
      compactJws: trimmed,
      certificatePem: input.certificatePem,
      clock: input.clock,
    });

    if (!verifyResult.payload) {
      throw new PublicationError(
        "Failed to parse signed payload as valid JSON",
        "INVALID_PAYLOAD",
      );
    }

    if (!verifyResult.valid) {
      const findings = verifyResult.findings.map(
        (f) => `${f.code}: ${f.message}`,
      );
      throw new PublicationError(
        `Signature verification failed: ${findings.join("; ")}`,
        "SIGNATURE_INVALID",
        findings,
      );
    }
    document = verifyResult.payload;
  }

  const signer = getSignerInfo(signerCertificatePem);

  const certValidFrom = new Date(signer.validFrom);
  const certValidTo = new Date(signer.validTo);

  if (now < certValidFrom) {
    throw new PublicationError(
      `Certificate is not yet valid (valid from ${signer.validFrom})`,
      "CERT_NOT_YET_VALID",
    );
  }

  if (now > certValidTo) {
    throw new PublicationError(
      `Certificate has expired (valid to ${signer.validTo})`,
      "CERT_EXPIRED",
    );
  }

  const loteJson = JSON.stringify(document);
  const loteJsonSha256 = sha256(loteJson);

  const etsiResult =
    profile === APTITUDE_PILOT_PROFILE
      ? await validateEtsiStruct(document, { strictProfileOverlays: false })
      : await validateEtsiStruct(document);
  const structuralFindings = etsiResult.valid
    ? []
    : etsiResult.findings.map((f) => `${f.path}: ${f.message}`);

  if (!etsiResult.valid && !input.allowInvalidStructure) {
    throw new PublicationError(
      `ETSI schema validation failed: ${structuralFindings.join("; ")}`,
      "ETSI_SCHEMA_INVALID",
      structuralFindings,
    );
  }

  const info = document.LoTE.ListAndSchemeInformation;
  const listKey = deriveListKey(document);

  const schemeOpName = info.SchemeOperatorName.map(
    (n) => `${n.lang}:${n.value}`,
  ).join("; ");

  const manifest: Manifest = {
    manifestVersion: 1,
    listKey,
    loteIdentifier: info.LoTEType ?? "unknown",
    sequenceNumber: info.LoTESequenceNumber,
    issueDate: info.ListIssueDateTime,
    nextUpdateDate: info.NextUpdate,
    loteType: info.LoTEType ?? "unknown",
    schemeOperatorName: schemeOpName,
    territory: info.SchemeTerritory ?? "unknown",
    publicationTimestamp: now.toISOString(),
    compactJadesSha256,
    loteJsonSha256,
    signingCertificateSha256: signer.fingerprint,
    certificateSubject: signer.subject,
    certificateIssuer: signer.issuer,
    certificateValidFrom: signer.validFrom,
    certificateValidTo: signer.validTo,
    signatureValid: true,
    etsiSchemaValid: etsiResult.valid,
    signerTrustStatus: "not_evaluated",
    ...(profile === APTITUDE_PILOT_PROFILE
      ? {
          publicationProfile: profile,
          mediaType: APTITUDE_LOTE_MEDIA_TYPE,
        }
      : {}),
  };

  return {
    listKey,
    sequenceNumber: info.LoTESequenceNumber,
    manifest,
    loteJson,
    structuralFindings,
    ...(pilotSignerCertificatePem !== undefined
      ? { signerCertificatePem: pilotSignerCertificatePem }
      : {}),
  };
}
