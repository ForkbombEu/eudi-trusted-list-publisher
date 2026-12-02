import type { LoTEDocument } from "../model/types.js";
import * as jose from "jose";
import { createHash, X509Certificate } from "node:crypto";
import {
  APTITUDE_PILOT_PROFILE,
  DEFAULT_PUBLICATION_PROFILE,
  type PublicationProfileId,
} from "../profiles/aptitude-pr135-1941b7f.js";

export interface SignInput {
  document: LoTEDocument;
  key: globalThis.CryptoKey;
  certificatePem: string;
  /** Claimed signing time; defaults to now. */
  signingTime?: Date;
  /**
   * Publication profile that decides the protected-header binding. Absent
   * means the strict ETSI TS 119 602 x5c binding every existing caller uses.
   */
  profile?: PublicationProfileId;
}

export interface SignedLoTE {
  compact: string;
  document: LoTEDocument;
  /**
   * DER base64 certificates for the strict x5c binding. Empty for the pilot,
   * which binds the certificate by `x5t#S256` and must not carry x5c.
   */
  certificateChain: string[];
  profile: PublicationProfileId;
}

function certificateDer(certPem: string): Buffer {
  const cert = new X509Certificate(certPem);
  if (!cert.publicKey) {
    throw new Error("Certificate has no extractable public key");
  }

  // Convert PEM to DER, then base64 encode (RFC 7515 §4.1.11)
  const derPem = certPem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
  return Buffer.from(derPem, "base64");
}

function validateX5cParams(certPem: string): {
  certB64: string;
  certChain: string[];
} {
  const certB64 = certificateDer(certPem).toString("base64");
  return { certB64, certChain: [certB64] };
}

/** `x5t#S256` is the base64url SHA-256 of the DER signing certificate. */
export function certificateSha256Thumbprint(certPem: string): string {
  return createHash("sha256")
    .update(certificateDer(certPem))
    .digest("base64url");
}

export async function sign(input: SignInput): Promise<SignedLoTE> {
  const payload = new TextEncoder().encode(JSON.stringify(input.document));
  const profile = input.profile ?? DEFAULT_PUBLICATION_PROFILE;

  /*
    JAdES Baseline B requires the claimed signing time in the protected header
    as an integer NumericDate (TS 119 182-1 clause 5.2.1). Without `iat` the
    signature does not satisfy the profile, whatever else is present.
  */
  const iat = Math.floor((input.signingTime ?? new Date()).getTime() / 1000);

  if (profile === APTITUDE_PILOT_PROFILE) {
    /*
      APTITUDE PR #135: the protected header is exactly alg, integer iat and
      x5t#S256. x5c, kid, x5u, typ and crit are not part of this pilot profile,
      so the certificate is selected from the OJA signer set by thumbprint.
    */
    const jws = await new jose.CompactSign(payload)
      .setProtectedHeader({
        alg: "ES256",
        iat,
        "x5t#S256": certificateSha256Thumbprint(input.certificatePem),
      })
      .sign(input.key);

    return {
      compact: jws,
      document: input.document,
      certificateChain: [],
      profile,
    };
  }

  const { certChain } = validateX5cParams(input.certificatePem);
  const jws = await new jose.CompactSign(payload)
    .setProtectedHeader({
      alg: "ES256",
      x5c: certChain,
      typ: "JAdES",
      iat,
    })
    .sign(input.key);

  return {
    compact: jws,
    document: input.document,
    certificateChain: certChain,
    profile,
  };
}

export async function serializeSignedLoTE(signed: SignedLoTE): Promise<string> {
  const parts = signed.compact.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid JWS compact serialization");
  }
  return JSON.stringify(
    {
      LoTE: signed.document.LoTE,
      signature: {
        protected: parts[0],
        signature: parts[2],
      },
    },
    null,
    2,
  );
}

export function serializeCompactJAdES(signed: SignedLoTE): string {
  return signed.compact;
}

export function certificateFingerprint(certPem: string): string {
  return createHash("sha256").update(Buffer.from(certPem)).digest("hex");
}
