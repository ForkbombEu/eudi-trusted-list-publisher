/**
 * Verification of an APTITUDE PR #135 Compact JAdES Baseline B LoTE.
 *
 * The pilot does not carry x5c: the protected header binds the signing
 * certificate by `x5t#S256` (base64url SHA-256 of its DER encoding), and the
 * verifier selects exactly one certificate from the type-specific OJA signer
 * set supplied by the caller. This module implements the procedure in
 * trust-anchor-validation.md ("JSON LoTE Signature Verification") without
 * claiming that the OJA itself is authenticated: the signer set is a supplied
 * bootstrap assumption.
 *
 * Separate from `verification.ts`, which verifies the strict ETSI x5c binding.
 */
import * as jose from "jose";
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import type { LoTEDocument } from "../model/types.js";

export interface PilotVerificationFinding {
  readonly code: string;
  readonly message: string;
}

export interface PilotVerificationInput {
  readonly compactJws: string;
  /**
   * The type-specific OJA public certificate set. The signing certificate is
   * selected from exactly this set by thumbprint.
   */
  readonly signerCertificatesPem: readonly string[];
  /** Verification time for the signer's validity period; defaults to now. */
  readonly clock?: Date;
  /** The LoTEType the caller requested, when it already knows one. */
  readonly expectedLoTEType?: string;
}

export interface PilotVerificationResult {
  readonly valid: boolean;
  readonly findings: readonly PilotVerificationFinding[];
  readonly payload?: LoTEDocument;
  readonly protectedHeader?: Readonly<Record<string, unknown>>;
  readonly signerCertificatePem?: string;
  readonly signerCertificateSha256Hex?: string;
}

const HEADER_MEMBERS = new Set(["alg", "iat", "x5t#S256"]);

function add(
  findings: PilotVerificationFinding[],
  code: string,
  message: string,
): void {
  findings.push({ code, message });
}

/**
 * Returns the member names that occur more than once in any object of `text`.
 *
 * `JSON.parse` silently keeps the last duplicate, which is exactly what the
 * pilot procedure forbids a validator to do. This small scanner is a JSON
 * tokenizer, not a second parser: it only recognises strings and structural
 * characters and reports duplicated object member names. A malformed document
 * is left to `JSON.parse`, which reports it.
 */
export function duplicateJsonMemberNames(text: string): string[] {
  const duplicates = new Set<string>();
  interface Frame {
    kind: "object" | "array";
    keys: Set<string>;
  }
  const stack: Frame[] = [];
  let expectingKey = false;
  let i = 0;

  const parseString = (): string | null => {
    const start = i;
    i++; // opening quote
    while (i < text.length) {
      const char = text[i];
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === '"') {
        i++;
        try {
          return JSON.parse(text.slice(start, i)) as string;
        } catch {
          return null;
        }
      }
      i++;
    }
    return null;
  };

  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === "{") {
      stack.push({ kind: "object", keys: new Set<string>() });
      expectingKey = true;
      i++;
      continue;
    }
    if (char === "}") {
      stack.pop();
      expectingKey = false;
      i++;
      continue;
    }
    if (char === "[") {
      stack.push({ kind: "array", keys: new Set<string>() });
      expectingKey = false;
      i++;
      continue;
    }
    if (char === "]") {
      stack.pop();
      expectingKey = false;
      i++;
      continue;
    }
    if (char === ":") {
      expectingKey = false;
      i++;
      continue;
    }
    if (char === ",") {
      const frame = stack[stack.length - 1];
      expectingKey = frame?.kind === "object";
      i++;
      continue;
    }
    if (char === '"') {
      const value = parseString();
      if (value === null) return [...duplicates];
      const frame = stack[stack.length - 1];
      if (frame?.kind === "object" && expectingKey) {
        if (frame.keys.has(value)) duplicates.add(value);
        else frame.keys.add(value);
        expectingKey = false;
      }
      continue;
    }
    /* A number, true, false or null: consume the scalar token. */
    while (i < text.length && !/[\s,{}[\]:]/.test(text[i]!)) i++;
  }
  return [...duplicates];
}

function isStrictBase64Url(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value) && !value.includes("=");
}

function thumbprintOf(certificate: X509Certificate): string {
  return createHash("sha256").update(certificate.raw).digest("base64url");
}

function organisationOf(subject: string): string | null {
  for (const line of subject.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("O=")) return trimmed.slice(2).trim();
  }
  return null;
}

function countryOf(subject: string): string | null {
  for (const line of subject.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("C=")) return trimmed.slice(2).trim();
  }
  return null;
}

function parseCertificate(pem: string): X509Certificate | null {
  try {
    return new X509Certificate(pem.trim());
  } catch {
    return null;
  }
}

/**
 * Steps 1-4 of the pilot JSON LoTE signature verification procedure. Step 5
 * (type equality) is performed when the caller supplies `expectedLoTEType`.
 */
export async function verifyPilotLote(
  input: PilotVerificationInput,
): Promise<PilotVerificationResult> {
  const findings: PilotVerificationFinding[] = [];
  const compact = input.compactJws.trim();
  const parts = compact.split(".");
  if (parts.length !== 3 || parts.some((part) => part === "")) {
    add(
      findings,
      "INVALID_FORMAT",
      "The artifact is not a three-part compact JWS serialization.",
    );
    return { valid: false, findings };
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [
    string,
    string,
    string,
  ];
  if (
    !isStrictBase64Url(encodedHeader) ||
    !isStrictBase64Url(encodedPayload) ||
    !isStrictBase64Url(encodedSignature)
  ) {
    add(
      findings,
      "INVALID_FORMAT",
      "A compact JWS part is not strict unpadded base64url.",
    );
    return { valid: false, findings };
  }

  let headerText: string;
  try {
    headerText = Buffer.from(encodedHeader, "base64url").toString("utf-8");
  } catch {
    add(findings, "INVALID_HEADER", "The protected header is not valid UTF-8.");
    return { valid: false, findings };
  }
  const duplicates = duplicateJsonMemberNames(headerText);
  if (duplicates.length > 0) {
    add(
      findings,
      "DUPLICATE_HEADER_MEMBER",
      `The protected header repeats member name(s): ${duplicates.join(", ")}.`,
    );
    return { valid: false, findings };
  }

  let header: Record<string, unknown>;
  try {
    const parsed = JSON.parse(headerText) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    header = parsed as Record<string, unknown>;
  } catch {
    add(
      findings,
      "INVALID_HEADER",
      "The protected header is not a JSON object.",
    );
    return { valid: false, findings };
  }

  /* The pilot header is exactly alg, integer iat and x5t#S256. */
  for (const name of Object.keys(header))
    if (!HEADER_MEMBERS.has(name))
      add(
        findings,
        "PROHIBITED_HEADER_PARAMETER",
        `The protected header member '${name}' is not part of the APTITUDE pilot profile.`,
      );
  if (header["alg"] !== "ES256")
    add(
      findings,
      "INVALID_HEADER",
      `The protected header alg is '${String(header["alg"])}', not 'ES256'.`,
    );
  const iat = header["iat"];
  if (typeof iat !== "number" || !Number.isInteger(iat))
    add(
      findings,
      "INVALID_HEADER",
      "The protected header iat is not an integer NumericDate.",
    );
  const thumbprint = header["x5t#S256"];
  if (typeof thumbprint !== "string" || !isStrictBase64Url(thumbprint))
    add(
      findings,
      "INVALID_HEADER",
      "The protected header x5t#S256 is missing or not strict base64url.",
    );
  else {
    let decoded: Buffer;
    try {
      decoded = Buffer.from(thumbprint, "base64url");
    } catch {
      decoded = Buffer.alloc(0);
    }
    if (decoded.length !== 32)
      add(
        findings,
        "INVALID_HEADER",
        "The protected header x5t#S256 does not decode to a SHA-256 digest.",
      );
  }

  if (findings.length > 0)
    return { valid: false, findings, protectedHeader: header };

  let signer: X509Certificate | null = null;
  let signerPem: string | undefined;
  const matches: Array<{ certificate: X509Certificate; pem: string }> = [];
  for (const candidate of input.signerCertificatesPem) {
    const certificate = parseCertificate(candidate);
    if (certificate && thumbprintOf(certificate) === thumbprint)
      matches.push({ certificate, pem: candidate.trim() });
  }
  if (matches.length !== 1) {
    add(
      findings,
      "SIGNER_NOT_AUTHENTICATED",
      matches.length === 0
        ? "No certificate in the supplied OJA signer set has the x5t#S256 thumbprint of the artifact."
        : "More than one certificate in the supplied OJA signer set has the x5t#S256 thumbprint of the artifact.",
    );
    return { valid: false, findings, protectedHeader: header };
  }
  signer = matches[0]!.certificate;
  signerPem = matches[0]!.pem;

  try {
    const publicKey = createPublicKey(signerPem);
    await jose.compactVerify(compact, publicKey);
  } catch (error) {
    add(
      findings,
      "SIGNATURE_INVALID",
      `The ES256 signature does not verify under the selected signer certificate: ${
        error instanceof Error ? error.message : "unknown error"
      }.`,
    );
    return {
      valid: false,
      findings,
      protectedHeader: header,
      signerCertificatePem: signerPem,
    };
  }

  const clock = input.clock ?? new Date();
  if (clock < signer.validFromDate)
    add(
      findings,
      "SIGNER_CERT_NOT_VALID",
      `The signing certificate is not yet valid at ${clock.toISOString()} (valid from ${signer.validFrom}).`,
    );
  if (clock > signer.validToDate)
    add(
      findings,
      "SIGNER_CERT_NOT_VALID",
      `The signing certificate has expired at ${clock.toISOString()} (valid to ${signer.validTo}).`,
    );

  let payload: LoTEDocument;
  try {
    const decoded = Buffer.from(encodedPayload, "base64url").toString("utf-8");
    const parsed = JSON.parse(decoded) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    payload = parsed as LoTEDocument;
  } catch {
    add(
      findings,
      "INVALID_PAYLOAD",
      "The signed payload is not a JSON object.",
    );
    return {
      valid: false,
      findings,
      protectedHeader: header,
      signerCertificatePem: signerPem,
    };
  }

  const information: unknown = payload.LoTE?.ListAndSchemeInformation;
  if (
    typeof information !== "object" ||
    information === null ||
    Array.isArray(information)
  ) {
    add(
      findings,
      "LOTE_CLAIM_MISSING",
      "The JWT Claims Set does not contain a LoTE claim with a ListAndSchemeInformation object.",
    );
  } else {
    const loTEType =
      "LoTEType" in information ? information.LoTEType : undefined;
    if (
      input.expectedLoTEType !== undefined &&
      loTEType !== input.expectedLoTEType
    )
      add(
        findings,
        "TYPE_MISMATCH",
        `The signed LoTEType is '${String(loTEType ?? "(missing)")}', not the requested '${input.expectedLoTEType}'.`,
      );

    /* Pilot clause 6.8.0: signing certificate C=EU, O in SchemeOperatorName. */
    const country = countryOf(signer.subject);
    if (country !== "EU")
      add(
        findings,
        "SIGNER_COUNTRY_MISMATCH",
        `The signing certificate subject country is '${country ?? "(missing)"}', not 'EU'.`,
      );
    const organisation = organisationOf(signer.subject);
    const names =
      "SchemeOperatorName" in information
        ? information.SchemeOperatorName
        : undefined;
    const operatorNames = Array.isArray(names)
      ? names.flatMap((name) => {
          if (
            typeof name !== "object" ||
            name === null ||
            Array.isArray(name) ||
            !("value" in name) ||
            typeof name.value !== "string"
          )
            return [];
          return [name.value];
        })
      : [];
    if (organisation === null || !operatorNames.includes(organisation))
      add(
        findings,
        "SIGNER_OPERATOR_MISMATCH",
        `The signing certificate organisation '${organisation ?? "(missing)"}' is not one of the SchemeOperatorName values (${operatorNames.join(", ") || "none"}).`,
      );
  }

  return {
    valid: findings.length === 0,
    findings,
    payload,
    protectedHeader: header,
    signerCertificatePem: signerPem,
    signerCertificateSha256Hex: signer
      ? createHash("sha256").update(signer.raw).digest("hex")
      : undefined,
  };
}
