import { X509Certificate } from "node:crypto";
import {
  readCertificateExtension,
  readDerElement,
} from "../model/x509-extensions.js";
import type { EnabledProfileFamily } from "../profiles/registry.js";

/**
 * The role a PID (Annex D) or Wallet (Annex E) service certificate plays in
 * the published ServiceDigitalIdentity.
 *
 * ETSI TS 119 602 Table D.3 and Table E.3 state what the certificate is used
 * for, but prescribe no KeyUsage bits. The mapping below is the Publisher's
 * local policy, aligned with the decision recorded by the Trust Inspector in
 * commit 53c973a (Inspector issue #2 was still open upstream when this was
 * written). A KeyUsage mapping must be stated as local policy, never cited as
 * an ETSI requirement.
 */
export type ServiceCertificateFamily = "pid-providers" | "wallet-providers";

export type ServiceCertificateRoleOutcome =
  "compatible" | "incompatible" | "insufficient_evidence";

export type ServiceCertificateRoleName =
  | "direct_signing"
  | "direct_signing_and_issuing_ca"
  | "issuing_ca"
  | "other"
  | "not_established";

export interface ServiceCertificateRolePolicy {
  readonly family: ServiceCertificateFamily;
  readonly purpose:
    | "pid_signature_or_seal_verification"
    | "wallet_unit_component_authentication_and_validation";
  readonly interpretationId:
    | "ts119602-v1.1.1-pid-service-certificate-role"
    | "ts119602-v1.1.1-wallet-service-certificate-role";
  readonly sourceClause: string;
  readonly normativeRequirement: string;
  readonly localPolicy: string;
  readonly directUsages: readonly string[];
  readonly issuingCaUsages: readonly string[];
  readonly acceptsIssuingCa: boolean;
}

const CERTIFICATE_ROLE_LIMITS = Object.freeze({
  listSigningCertificate: "separate_signature_check",
  certificateValidity: "separate_certificate_validity_check",
  certificateAuthority: "not_checked_without_authority_evidence",
  pkixPathValidation: "not_checked_without_external_chain_or_anchor_evidence",
  signatureVerification: "separate_signature_check",
  signerAuthorisation: "not_checked_without_authorisation_evidence",
  schemeApproval: "not_checked_scheme_status_is_separate",
  privateKeyPossession: "not_checked",
});

/**
 * The two profile policies, kept side by side so the differences the standards
 * review established cannot drift apart in code.
 */
export const SERVICE_CERTIFICATE_ROLE_POLICIES: Readonly<
  Record<ServiceCertificateFamily, ServiceCertificateRolePolicy>
> = Object.freeze({
  "pid-providers": Object.freeze({
    family: "pid-providers",
    purpose: "pid_signature_or_seal_verification",
    interpretationId: "ts119602-v1.1.1-pid-service-certificate-role",
    sourceClause:
      "ETSI TS 119 602 V1.1.1 Table D.3, Service digital identity (clause 6.6.3)",
    normativeRequirement:
      "one or more X.509 certificates that can be used to verify the signature or seal created by the provider of person identification data on the person identification data it provides",
    localPolicy:
      "Direct PID signature/seal verification requires KeyUsage digitalSignature or nonRepudiation. A keyCertSign-only issuing CA is a possible certification path but is inconclusive, not a pass or a failure, while the signing certificate and signature evidence are absent from the ServiceDigitalIdentity. Absent KeyUsage is also inconclusive.",
    directUsages: Object.freeze(["digitalSignature", "nonRepudiation"]),
    issuingCaUsages: Object.freeze(["keyCertSign"]),
    acceptsIssuingCa: false,
  }),
  "wallet-providers": Object.freeze({
    family: "wallet-providers",
    purpose: "wallet_unit_component_authentication_and_validation",
    interpretationId: "ts119602-v1.1.1-wallet-service-certificate-role",
    sourceClause:
      "ETSI TS 119 602 V1.1.1 Table E.3, Service digital identity (clause 6.6.3)",
    normativeRequirement:
      "one or more X.509 certificates that can be used to authenticate and validate the components of the wallet unit the wallet provider provides under the wallet solution identified through the ServiceName component",
    localPolicy:
      "Accept KeyUsage digitalSignature or nonRepudiation for direct component authentication, or keyCertSign with BasicConstraints CA=true for an issuing CA that validates component certificates. The Annex E.3 role is authentication and validation, not only direct signing. Absent KeyUsage is inconclusive.",
    directUsages: Object.freeze(["digitalSignature", "nonRepudiation"]),
    issuingCaUsages: Object.freeze(["keyCertSign"]),
    acceptsIssuingCa: true,
  }),
});

const KEY_USAGE_NAMES: readonly string[] = Object.freeze([
  "digitalSignature",
  "nonRepudiation",
  "keyEncipherment",
  "dataEncipherment",
  "keyAgreement",
  "keyCertSign",
  "cRLSign",
  "encipherOnly",
  "decipherOnly",
]);

/** id-ce-keyUsage, 2.5.29.15. */
const OID_KEY_USAGE = Buffer.from([0x55, 0x1d, 0x0f]);
const TAG_BIT_STRING = 0x03;

export interface CertificateKeyUsageObservation {
  /** True when the certificate carries a KeyUsage extension. */
  present: boolean;
  /** Asserted usages in RFC 5280 bit order; empty when absent or malformed. */
  usages: readonly string[];
  /** True when the extension exists but cannot be decoded. */
  malformed: boolean;
}

/**
 * Reads KeyUsage with the repository's existing DER extension reader. Node's
 * X509Certificate does not expose this extension portably, so the certificate
 * bytes are walked instead of adding a second certificate library.
 */
export function readCertificateKeyUsage(
  certificate: X509Certificate,
): CertificateKeyUsageObservation {
  const extension = readCertificateExtension(certificate, OID_KEY_USAGE);
  if (!extension) return { present: false, usages: [], malformed: false };
  const bits = readDerElement(extension.value, 0);
  if (!bits || bits.tag !== TAG_BIT_STRING || bits.contents.length < 1)
    return { present: true, usages: [], malformed: true };
  const unusedBits = bits.contents[0]!;
  if (unusedBits > 7) return { present: true, usages: [], malformed: true };
  const octets = bits.contents.subarray(1);
  const significantBits = octets.length * 8 - unusedBits;
  const usages = KEY_USAGE_NAMES.filter((_name, index) => {
    if (index >= significantBits) return false;
    const octet = octets[Math.floor(index / 8)];
    return octet !== undefined && (octet & (0x80 >> (index % 8))) !== 0;
  });
  return { present: true, usages, malformed: false };
}

export interface ServiceCertificateRoleObservation {
  readonly fingerprintSha256: string;
  readonly subject: string;
  readonly commonName: string | null;
  readonly issuer: string;
  readonly serialNumber: string;
  readonly ca: boolean;
  readonly keyUsagePresent: boolean;
  readonly keyUsage: readonly string[];
  readonly keyUsageMalformed: boolean;
  readonly role: ServiceCertificateRoleName;
  readonly outcome: ServiceCertificateRoleOutcome;
  readonly reason: string;
}

export interface ServiceCertificateRoleAssessment {
  readonly policy: ServiceCertificateRolePolicy;
  readonly outcome: ServiceCertificateRoleOutcome;
  readonly observations: readonly ServiceCertificateRoleObservation[];
  /** A blocking message, present only when the outcome is incompatible. */
  readonly error: string | null;
  /** An explanatory warning, present only when evidence is insufficient. */
  readonly warning: string | null;
  readonly limits: typeof CERTIFICATE_ROLE_LIMITS;
}

function roleExpectation(policy: ServiceCertificateRolePolicy): string {
  return policy.acceptsIssuingCa
    ? "A Wallet Provider service certificate must authenticate wallet-unit components: its KeyUsage must assert digitalSignature or nonRepudiation, or it must be an issuing CA asserting keyCertSign with BasicConstraints CA=true."
    : "A PID Provider service certificate must be a direct PID signature/seal certificate: its KeyUsage must assert digitalSignature or nonRepudiation. An issuing CA asserting keyCertSign with BasicConstraints CA=true is only evidence of a possible certification path and is not a direct signing certificate.";
}

function localPolicyNote(policy: ServiceCertificateRolePolicy): string {
  return `The KeyUsage mapping is local Publisher policy for ${policy.sourceClause}; the cited ETSI table states the certificate role but prescribes no KeyUsage bits.`;
}

function observationError(
  policy: ServiceCertificateRolePolicy,
  observation: ServiceCertificateRoleObservation,
): string {
  if (observation.keyUsageMalformed)
    return `The certificate KeyUsage extension is malformed. ${roleExpectation(policy)} ${localPolicyNote(policy)}`;
  if (observation.role === "issuing_ca" && observation.ca !== true)
    return `The certificate KeyUsage asserts keyCertSign but BasicConstraints does not assert CA=true. ${roleExpectation(policy)} ${localPolicyNote(policy)}`;
  return `The certificate KeyUsage (${observation.keyUsage.join(", ")}) contains none of ${[...policy.directUsages, ...policy.issuingCaUsages].join(", ")}. ${roleExpectation(policy)} ${localPolicyNote(policy)}`;
}

function insufficientEvidenceWarning(
  policy: ServiceCertificateRolePolicy,
  observation: ServiceCertificateRoleObservation,
): string {
  if (!observation.keyUsagePresent)
    return `The certificate has no KeyUsage extension, so the Publisher cannot establish a ${policy.purpose === "pid_signature_or_seal_verification" ? "direct PID signing or issuing-CA" : "wallet-unit direct or issuing-CA"} role. This is insufficient evidence and is reported as inconclusive, not a failure; RFC 5280 does not restrict an absent KeyUsage.`;
  return `The certificate KeyUsage asserts keyCertSign and BasicConstraints CA is true. That is a possible certification path for PID signing certificates, but the ServiceDigitalIdentity lists no direct signing certificate or signature evidence, so the role is inconclusive, not a failure. Supply the direct PID signing certificate when it exists.`;
}

function observeCertificate(
  certificate: X509Certificate,
  policy: ServiceCertificateRolePolicy,
): ServiceCertificateRoleObservation {
  const keyUsage = readCertificateKeyUsage(certificate);
  const commonName = certificate.toLegacyObject().subject.CN;
  const base = {
    fingerprintSha256: certificate.fingerprint256
      .replace(/:/g, "")
      .toLowerCase(),
    subject: certificate.subject,
    commonName: Array.isArray(commonName)
      ? (commonName[0] ?? null)
      : (commonName ?? null),
    issuer: certificate.issuer,
    serialNumber: certificate.serialNumber,
    ca: certificate.ca,
    keyUsagePresent: keyUsage.present,
    keyUsage: keyUsage.usages,
    keyUsageMalformed: keyUsage.malformed,
  };

  if (!keyUsage.present) {
    const observation: ServiceCertificateRoleObservation = {
      ...base,
      role: "not_established",
      outcome: "insufficient_evidence",
      reason: "No KeyUsage extension is present.",
    };
    return {
      ...observation,
      reason: insufficientEvidenceWarning(policy, observation),
    };
  }
  if (keyUsage.malformed) {
    const observation: ServiceCertificateRoleObservation = {
      ...base,
      role: "other",
      outcome: "incompatible",
      reason: "The KeyUsage extension is malformed.",
    };
    return {
      ...observation,
      reason: observationError(policy, observation),
    };
  }

  const direct = policy.directUsages.some((usage) =>
    keyUsage.usages.includes(usage),
  );
  const issuingCa = policy.issuingCaUsages.some((usage) =>
    keyUsage.usages.includes(usage),
  );

  if (direct) {
    const asserted = policy.directUsages.filter((usage) =>
      keyUsage.usages.includes(usage),
    );
    return {
      ...base,
      role: issuingCa ? "direct_signing_and_issuing_ca" : "direct_signing",
      outcome: "compatible",
      reason: `KeyUsage asserts ${asserted.join("/")} and the certificate can perform the ${policy.purpose === "pid_signature_or_seal_verification" ? "direct PID signing or seal" : "wallet-unit component authentication"} role.`,
    };
  }

  if (issuingCa) {
    const observation: ServiceCertificateRoleObservation = {
      ...base,
      role: "issuing_ca",
      outcome: certificate.ca ? "compatible" : "incompatible",
      reason: "",
    };
    if (!certificate.ca)
      return {
        ...observation,
        reason: observationError(policy, observation),
      };
    if (policy.acceptsIssuingCa)
      return {
        ...observation,
        reason:
          "KeyUsage asserts keyCertSign and BasicConstraints CA is true; the issuing CA can validate wallet-unit component certificates.",
      };
    const insufficient: ServiceCertificateRoleObservation = {
      ...observation,
      outcome: "insufficient_evidence",
    };
    return {
      ...insufficient,
      reason: insufficientEvidenceWarning(policy, insufficient),
    };
  }

  const observation: ServiceCertificateRoleObservation = {
    ...base,
    role: "other",
    outcome: "incompatible",
    reason: "",
  };
  return {
    ...observation,
    reason: observationError(policy, observation),
  };
}

/**
 * Assesses one or more certificates for a PID or Wallet service. Returns null
 * for every other family: Annex F/G/H/I keep their existing certificate rules.
 *
 * The per-certificate outcomes and the combined outcome mirror the Inspector's
 * documented decision. Only locally decidable incompatibilities are blocking;
 * a possible certification path or absent KeyUsage is insufficient evidence,
 * which is reported as a warning and is never turned into a local failure just
 * to agree with an Inspector verdict.
 */
export function assessServiceCertificatesRole(
  family: EnabledProfileFamily,
  certificates: readonly X509Certificate[],
): ServiceCertificateRoleAssessment | null {
  if (family !== "pid-providers" && family !== "wallet-providers") return null;
  const policy = SERVICE_CERTIFICATE_ROLE_POLICIES[family];
  const observations = certificates.map((certificate) =>
    observeCertificate(certificate, policy),
  );
  const incompatible = observations.filter(
    (observation) => observation.outcome === "incompatible",
  );
  const insufficient = observations.filter(
    (observation) => observation.outcome === "insufficient_evidence",
  );
  const directCompatible = observations.some(
    (observation) =>
      observation.outcome === "compatible" &&
      observation.role.startsWith("direct_signing"),
  );
  const outcome: ServiceCertificateRoleOutcome =
    observations.length === 0 || incompatible.length > 0
      ? "incompatible"
      : policy.acceptsIssuingCa
        ? insufficient.length > 0
          ? "insufficient_evidence"
          : "compatible"
        : directCompatible
          ? "compatible"
          : insufficient.length > 0
            ? "insufficient_evidence"
            : "incompatible";
  const error =
    outcome === "incompatible"
      ? observations.length === 0
        ? `No service certificate is present in the ServiceDigitalIdentity. ${roleExpectation(policy)} ${localPolicyNote(policy)}`
        : incompatible.map((observation) => observation.reason).join(" ")
      : null;
  const warning =
    outcome === "insufficient_evidence"
      ? insufficient.map((observation) => observation.reason).join(" ")
      : null;
  return {
    policy,
    outcome,
    observations,
    error,
    warning,
    limits: CERTIFICATE_ROLE_LIMITS,
  };
}
