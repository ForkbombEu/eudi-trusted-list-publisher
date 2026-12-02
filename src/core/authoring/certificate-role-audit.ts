import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { X509Certificate } from "node:crypto";
import { PublicationStore } from "../publication/store.js";
import { splitPemCertificates } from "./certificate-input.js";
import {
  SERVICE_CERTIFICATE_ROLE_POLICIES,
  assessServiceCertificatesRole,
  type ServiceCertificateFamily,
  type ServiceCertificateRoleAssessment,
  type ServiceCertificateRoleObservation,
} from "./service-certificate-role.js";

/**
 * A read-only audit of the PID and Wallet applications saved in the authoring
 * store.
 *
 * It exists because the ordinary published PID v2 and Wallet v3 lists were
 * observed with CA certificates in ServiceDigitalIdentity. The audit answers
 * which saved applications are affected and what a repair would look like. It
 * never edits a record, a publication, a sequence number or a signature, and it
 * never publishes anything. Publication stays an explicit administrative
 * action.
 */

type RecordValue = Record<string, unknown>;

export interface CertificateRoleAuditFinding {
  readonly applicationId: string;
  readonly family: ServiceCertificateFamily;
  readonly state: string;
  readonly targetListKey: string;
  readonly entityName: string;
  /** Index of the service in the stored applicant data, e.g. `services[0]`. */
  readonly servicePath: string;
  readonly serviceName: string | null;
  readonly certificateFingerprintSha256: string | null;
  readonly certificateSubject: string | null;
  readonly basicConstraintsCa: boolean | null;
  readonly keyUsage: readonly string[];
  readonly role: ServiceCertificateRoleObservation["role"] | null;
  readonly outcome: ServiceCertificateRoleAssessment["outcome"];
  readonly message: string;
}

export interface CertificateRoleRemediationPlan {
  readonly applicationId: string;
  readonly family: ServiceCertificateFamily;
  /** The stored application state the plan depends on. */
  readonly state: string;
  readonly targetListKey: string;
  readonly currentSequence: number | null;
  readonly proposedSequence: number | null;
  readonly steps: readonly string[];
}

export interface CertificateRoleAuditReport {
  readonly authoringDir: string;
  readonly publicationDir: string;
  /** PID and Wallet application records that could be read. */
  readonly scannedApplications: number;
  /** Files in the authoring directory that were not readable records. */
  readonly skippedFiles: number;
  readonly affectedApplications: number;
  readonly findings: readonly CertificateRoleAuditFinding[];
  readonly remediation: readonly CertificateRoleRemediationPlan[];
}

function currentSequenceFor(
  store: PublicationStore,
  record: RecordValue,
  targetListKey: string,
): number | null {
  let stored: number | null = null;
  try {
    stored = store.getHighestStoredSequence(targetListKey);
  } catch {
    /* A malformed stored key has no publication sequence to report. */
  }
  if (stored !== null) return stored;
  const publication = record["publication"];
  if (typeof publication !== "object" || publication === null) return null;
  const sequence = (publication as RecordValue)["sequenceNumber"];
  return typeof sequence === "number" &&
    Number.isInteger(sequence) &&
    sequence > 0
    ? sequence
    : null;
}

function parseCertificates(certificatePem: string): {
  certificates: X509Certificate[];
  unparseable: number;
} {
  const blocks = splitPemCertificates(certificatePem);
  const supplied = blocks.length > 0 ? blocks : [certificatePem];
  const certificates: X509Certificate[] = [];
  let unparseable = 0;
  for (const block of supplied) {
    try {
      certificates.push(new X509Certificate(block.trim()));
    } catch {
      unparseable += 1;
    }
  }
  return { certificates, unparseable };
}

/**
 * Reads the authoring directory and reports stored PID and Wallet applications
 * whose service-certificate evidence is not compatible with the documented
 * Annex D/E role decision. Every other family is left to its own rules.
 */
export function auditCertificateRoles(input: {
  authoringDir: string;
  publicationDir: string;
}): CertificateRoleAuditReport {
  const authoringDir = resolve(input.authoringDir);
  const publicationDir = resolve(input.publicationDir);
  const store = new PublicationStore({ publicationDir });
  const findings: CertificateRoleAuditFinding[] = [];
  const affected = new Map<
    string,
    {
      readonly record: RecordValue;
      readonly family: ServiceCertificateFamily;
      readonly state: string;
      readonly targetListKey: string;
      readonly servicePaths: Set<string>;
    }
  >();
  let scannedApplications = 0;
  let skippedFiles = 0;

  if (!existsSync(authoringDir)) {
    return {
      authoringDir,
      publicationDir,
      scannedApplications: 0,
      skippedFiles: 0,
      affectedApplications: 0,
      findings: [],
      remediation: [],
    };
  }

  for (const entry of readdirSync(authoringDir, { withFileTypes: true })) {
    const recordPath = resolve(authoringDir, entry.name);
    if (
      !entry.isFile() ||
      !entry.name.endsWith(".json") ||
      lstatSync(recordPath).isSymbolicLink()
    )
      continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(recordPath, "utf-8"));
    } catch {
      skippedFiles += 1;
      continue;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      skippedFiles += 1;
      continue;
    }
    const record = parsed as RecordValue;
    const family = record["family"];
    if (family !== "pid-providers" && family !== "wallet-providers") continue;
    const applicantData = record["applicantData"];
    if (
      typeof applicantData !== "object" ||
      applicantData === null ||
      Array.isArray(applicantData)
    ) {
      skippedFiles += 1;
      continue;
    }
    const services = (applicantData as RecordValue)["services"];
    if (!Array.isArray(services)) {
      skippedFiles += 1;
      continue;
    }
    const applicationId =
      typeof record["id"] === "string" ? record["id"] : entry.name.slice(0, -5);
    const targetListKey =
      typeof record["targetListKey"] === "string"
        ? record["targetListKey"]
        : "";
    const entityName =
      typeof (applicantData as RecordValue)["entityName"] === "string"
        ? ((applicantData as RecordValue)["entityName"] as string)
        : "";
    const state = typeof record["state"] === "string" ? record["state"] : "";
    scannedApplications += 1;

    for (const [index, service] of services.entries()) {
      if (
        typeof service !== "object" ||
        service === null ||
        Array.isArray(service)
      )
        continue;
      const serviceRecord = service as RecordValue;
      const certificatePem = serviceRecord["certificatePem"];
      if (typeof certificatePem !== "string" || !certificatePem.trim())
        continue;
      const { certificates, unparseable } = parseCertificates(certificatePem);
      const assessment = assessServiceCertificatesRole(family, certificates);
      if (!assessment) continue;
      const serviceName =
        typeof serviceRecord["serviceName"] === "string"
          ? serviceRecord["serviceName"]
          : null;
      const servicePath = `services[${index}]`;
      let serviceAffected = false;
      if (unparseable > 0) {
        serviceAffected = true;
        findings.push({
          applicationId,
          family,
          state,
          targetListKey,
          entityName,
          servicePath,
          serviceName,
          certificateFingerprintSha256: null,
          certificateSubject: null,
          basicConstraintsCa: null,
          keyUsage: [],
          role: null,
          outcome: "incompatible",
          message:
            "The stored service certificate could not be parsed as an X.509 certificate.",
        });
      }
      for (const observation of assessment.observations) {
        if (observation.outcome === "compatible") continue;
        serviceAffected = true;
        findings.push({
          applicationId,
          family,
          state,
          targetListKey,
          entityName,
          servicePath,
          serviceName,
          certificateFingerprintSha256: observation.fingerprintSha256,
          certificateSubject: observation.subject,
          basicConstraintsCa: observation.ca,
          keyUsage: observation.keyUsage,
          role: observation.role,
          outcome: observation.outcome,
          message: observation.reason,
        });
      }
      if (!serviceAffected) continue;
      const existing = affected.get(applicationId);
      if (existing) existing.servicePaths.add(servicePath);
      else
        affected.set(applicationId, {
          record,
          family,
          state,
          targetListKey,
          servicePaths: new Set([servicePath]),
        });
    }
  }

  findings.sort(
    (left, right) =>
      left.applicationId.localeCompare(right.applicationId) ||
      left.servicePath.localeCompare(right.servicePath) ||
      (left.certificateFingerprintSha256 ?? "").localeCompare(
        right.certificateFingerprintSha256 ?? "",
      ),
  );
  const remediation = [...affected.entries()]
    .map(([applicationId, plan]): CertificateRoleRemediationPlan => {
      const currentSequence = currentSequenceFor(
        store,
        plan.record,
        plan.targetListKey,
      );
      const paths = [...plan.servicePaths].sort().join(", ");
      /*
        A rejected, withdrawn or removed record has left the administrative
        flow. Reporting a certificate replacement as if it could still be
        approved and published would invent a transition the model forbids.
      */
      if (
        plan.state === "rejected" ||
        plan.state === "withdrawn" ||
        plan.state === "removed"
      )
        return {
          applicationId,
          family: plan.family,
          state: plan.state,
          targetListKey: plan.targetListKey,
          currentSequence,
          proposedSequence: null,
          steps: [
            `No action: the record is ${plan.state}; it cannot be approved or published.`,
            `Its ${paths} certificate remains historical evidence. Create a new application if the provider must be onboarded again.`,
          ],
        };
      return {
        applicationId,
        family: plan.family,
        state: plan.state,
        targetListKey: plan.targetListKey,
        currentSequence,
        proposedSequence: currentSequence === null ? null : currentSequence + 1,
        steps: [
          `Replace the service certificate(s) at ${paths} with one that satisfies the ${SERVICE_CERTIFICATE_ROLE_POLICIES[plan.family].purpose.replaceAll("_", " ")} role.`,
          "Approve the corrected application and publish it through the normal administrative flow.",
          currentSequence === null
            ? "Publication assigns the first sequence number and a fresh Compact JAdES signature."
            : `Publication assigns the next monotonically increasing sequence number (${currentSequence + 1}) and a fresh Compact JAdES signature.`,
          "Earlier signed versions, their sequence numbers and their signatures are immutable and are not rewritten.",
          "Re-run the Trust Inspector evaluation on the new artifact; this audit does not publish or assess it.",
        ],
      };
    })
    .sort((left, right) =>
      left.applicationId.localeCompare(right.applicationId),
    );

  return {
    authoringDir,
    publicationDir,
    scannedApplications,
    skippedFiles,
    affectedApplications: remediation.length,
    findings,
    remediation,
  };
}

/** Stable plain-text rendering for the CLI; no colour and no terminal width. */
export function renderCertificateRoleAudit(
  report: CertificateRoleAuditReport,
): string {
  const lines: string[] = [];
  lines.push(
    `Read-only audit of ${report.scannedApplications} stored PID/Wallet application(s).`,
  );
  if (report.findings.length === 0) {
    lines.push(
      "No stored PID or Wallet service certificate requires attention.",
    );
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    `${report.affectedApplications} application(s) affected; ${report.findings.length} finding(s).`,
  );
  for (const finding of report.findings) {
    lines.push(
      `- ${finding.applicationId} [${finding.family}] ${finding.entityName} ${finding.servicePath}`,
    );
    lines.push(
      `  outcome: ${finding.outcome}; role: ${finding.role ?? "unknown"}`,
    );
    lines.push(
      `  certificate: ${finding.certificateFingerprintSha256 ?? "unparseable"}; CA=${finding.basicConstraintsCa === null ? "unknown" : finding.basicConstraintsCa}; KeyUsage=${finding.keyUsage.join(",") || "absent"}`,
    );
    lines.push(`  ${finding.message}`);
  }
  for (const plan of report.remediation) {
    lines.push(
      `Remediation for ${plan.applicationId} (${plan.targetListKey}, state ${plan.state}): current sequence ${plan.currentSequence ?? "none"}, ${plan.proposedSequence === null ? "no new publication planned" : `proposed sequence ${plan.proposedSequence}`}.`,
    );
    for (const step of plan.steps) lines.push(`  - ${step}`);
  }
  lines.push(
    "Read-only: no application, publication, sequence number or signature was changed.",
  );
  return `${lines.join("\n")}\n`;
}
