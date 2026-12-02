/**
 * Publishing an externally signed TS 119 602 artifact.
 *
 * The services build their candidate from authoring input, so they can run the
 * full compile-time profile preflight before signing. This route starts from
 * the signed bytes, where that input is no longer available. It therefore runs
 * the checks that are decidable from the artifact itself — signature, ETSI
 * schema and the profile's Annex rules — and documents the one step it cannot
 * reproduce: the compile-time input validation that the administration routes
 * perform. The optional Inspector gate remains the deeper external check and is
 * applied to the exact signed candidate before the store commit.
 *
 * Nothing is written until the candidate has passed every local check and the
 * configured gate. A refusal leaves no version directory, manifest or sequence
 * behind.
 */
import { X509Certificate } from "node:crypto";
import {
  publish,
  PublicationError,
  type PublicationResult,
} from "./manifest.js";
import type { PublicationStore } from "./store.js";
import type { LoTEDocument } from "../model/types.js";
import {
  getEnabledProfile,
  profileForLoTEType,
  type EnabledProfileFamily,
  type TrustedEntityProfile,
} from "../profiles/registry.js";
import { assessServiceCertificatesRole } from "../authoring/service-certificate-role.js";
import {
  InspectorClient,
  unavailableInspectorEvaluation,
  type InspectorClient as InspectorClientContract,
  type InspectorEvaluation,
  type InspectorRequest,
} from "../inspector/inspector.js";
import {
  DEFAULT_INSPECTOR_GATE_POLICY,
  decideInspectorGate,
  isInspectorGateEnabled,
  type InspectorGatePolicy,
} from "../inspector/publication-gate.js";

export interface PublishSignedLoteOptions {
  /** Compact JAdES serialization of the signed LoTE. */
  readonly compactJws: string;
  /** The certificate expected to have signed it. */
  readonly certificatePem: string;
  readonly publicationStore: PublicationStore;
  /** `undefined` keeps the historical default client; `null` disables it. */
  readonly inspectorClient?: InspectorClientContract | null;
  /** Optional pre-commit Inspector gate; `off` by default. */
  readonly inspectorGate?: InspectorGatePolicy | null;
  readonly clock?: Date;
}

export interface SignedLotePreflightFailure {
  readonly success: false;
  readonly code: string;
  readonly error: string;
  readonly findings?: readonly string[];
  /** The Inspector evidence behind a gate refusal, when it exists. */
  readonly inspector?: InspectorEvaluation;
}

export type PublishSignedLoteResult =
  | {
      readonly success: true;
      readonly publication: PublicationResult;
      readonly inspector: InspectorEvaluation;
      /** A committed version whose Inspector evidence could not be filed. */
      readonly warning?: string;
      readonly indexWarning?: string;
    }
  | SignedLotePreflightFailure;

function profileFailure(
  code: string,
  error: string,
  findings: readonly string[],
): SignedLotePreflightFailure {
  return { success: false, code, error, findings };
}

function parseCertificate(value: string): X509Certificate | null {
  try {
    return new X509Certificate(
      value.includes("-----BEGIN") ? value : Buffer.from(value, "base64"),
    );
  } catch {
    return null;
  }
}

/**
 * Applies the profile registry to a signed LoTE document.
 *
 * This is intentionally the same metadata the compiler uses — LoTEType,
 * fixed territory, status determination approach, allowed service types,
 * certificate roles and freshness — read from the artifact because the
 * authoring input is not available on this route. The two administrative
 * Annex schemas (H and I) remain the structural authority for those families.
 */
export function assessSignedLoteProfile(
  document: LoTEDocument,
): SignedLotePreflightFailure | null {
  const information = document.LoTE.ListAndSchemeInformation;
  const loTEType = information.LoTEType ?? "";
  const found = profileForLoTEType(loTEType);
  if (!found || !found.enabled)
    return profileFailure(
      "PROFILE_NOT_RECOGNISED",
      `LoTEType '${loTEType}' does not name an implemented TS 119 602 profile.`,
      [`LoTEType: ${loTEType || "(missing)"}`],
    );

  const profile = getEnabledProfile(found.family);
  const family: EnabledProfileFamily = profile.family;
  const findings: string[] = [];
  checkProfileMetadata(profile, information, findings);

  const entities = document.LoTE.TrustedEntitiesList ?? [];
  for (const [entityIndex, entity] of entities.entries()) {
    for (const [
      serviceIndex,
      service,
    ] of entity.TrustedEntityServices.entries()) {
      const serviceInformation = service.ServiceInformation;
      const path = `TrustedEntitiesList[${entityIndex}].TrustedEntityServices[${serviceIndex}]`;
      const serviceType = serviceInformation.ServiceTypeIdentifier ?? "";
      if (!profile.allowedServiceTypes.includes(serviceType))
        findings.push(
          `${path}.ServiceTypeIdentifier: '${serviceType}' is not allowed for ${profile.label}.`,
        );
      if (
        profile.requiresServiceSupplyPoint &&
        (serviceInformation.ServiceSupplyPoints ?? []).length === 0
      )
        findings.push(
          `${path}.ServiceSupplyPoints: ${profile.label} services require a machine-processable ServiceSupplyPoint.`,
        );

      const certificates = (
        serviceInformation.ServiceDigitalIdentity.X509Certificates ?? []
      ).flatMap((certificate) => {
        const parsed = parseCertificate(certificate.val);
        if (parsed) return [parsed];
        findings.push(
          `${path}.ServiceDigitalIdentity: certificate '${certificate.val.slice(0, 24)}…' does not parse as X.509.`,
        );
        return [];
      });
      if (profile.requiresServiceCertificate && certificates.length === 0)
        findings.push(
          `${path}.ServiceDigitalIdentity: ${profile.label} services require an X.509 certificate.`,
        );
      const role = assessServiceCertificatesRole(family, certificates);
      if (role?.outcome === "incompatible")
        findings.push(`${path}.ServiceDigitalIdentity: ${role.error}`);
    }
  }

  if (findings.length > 0)
    return profileFailure(
      "PROFILE_VALIDATION_FAILED",
      `Annex profile validation failed: ${findings.join("; ")}`,
      findings,
    );
  return null;
}

function checkProfileMetadata(
  profile: TrustedEntityProfile,
  information: LoTEDocument["LoTE"]["ListAndSchemeInformation"],
  findings: string[],
): void {
  if (
    profile.statusDeterminationApproach &&
    information.StatusDeterminationApproach !==
      profile.statusDeterminationApproach
  )
    findings.push(
      `StatusDeterminationApproach: expected '${profile.statusDeterminationApproach}', found '${information.StatusDeterminationApproach ?? "(missing)"}'.`,
    );
  if (
    profile.fixedSchemeTerritory &&
    information.SchemeTerritory !== profile.fixedSchemeTerritory
  )
    findings.push(
      `SchemeTerritory: ${profile.label} fixes it at '${profile.fixedSchemeTerritory}', found '${information.SchemeTerritory ?? "(missing)"}'.`,
    );
  if (profile.maxNextUpdateMonths !== undefined) {
    const issue = new Date(information.ListIssueDateTime);
    const next = new Date(information.NextUpdate);
    if (Number.isFinite(issue.getTime()) && Number.isFinite(next.getTime())) {
      const latest = new Date(issue);
      latest.setUTCMonth(latest.getUTCMonth() + profile.maxNextUpdateMonths);
      if (next > latest)
        findings.push(
          `NextUpdate: ${profile.label} requires it within ${profile.maxNextUpdateMonths} months of ListIssueDateTime.`,
        );
    }
  }
  if (profile.historicalInformationPeriod !== undefined) {
    if (
      information.HistoricalInformationPeriod !==
      profile.historicalInformationPeriod
    )
      findings.push(
        `HistoricalInformationPeriod: ${profile.label} fixes it at ${profile.historicalInformationPeriod}, found '${information.HistoricalInformationPeriod ?? "(missing)"}'.`,
      );
  } else if (information.HistoricalInformationPeriod !== undefined) {
    findings.push(
      `HistoricalInformationPeriod: ${profile.label} does not publish this component.`,
    );
  }
  if (
    profile.minimumSchemeInformationUris !== undefined &&
    (information.SchemeInformationURI ?? []).length <
      profile.minimumSchemeInformationUris
  )
    findings.push(
      `SchemeInformationURI: ${profile.label} requires at least ${profile.minimumSchemeInformationUris} values.`,
    );
}

function inspectorRequest(
  compactJws: string,
  publication: PublicationResult,
  document: LoTEDocument,
): InspectorRequest {
  const information = document.LoTE.ListAndSchemeInformation;
  return {
    compactJades: compactJws,
    source: `${publication.listKey}/versions/${publication.sequenceNumber}/lote.jades`,
    declared: {
      mimeType: "application/jose",
      loteType: information.LoTEType ?? "",
      schemeOperatorName: information.SchemeOperatorName[0]?.value ?? "",
      schemeTerritory: information.SchemeTerritory ?? "",
    },
  };
}

/**
 * Runs the local preflight, the optional gate and the commit in order. This is
 * the CLI's `publish` operation and the testable seam for it.
 */
export async function publishSignedLote(
  options: PublishSignedLoteOptions,
): Promise<PublishSignedLoteResult> {
  const compactJws = options.compactJws.trim();
  let publication: PublicationResult;
  try {
    publication = await publish({
      compactJws,
      certificatePem: options.certificatePem,
      ...(options.clock ? { clock: options.clock } : {}),
    });
  } catch (error) {
    if (error instanceof PublicationError)
      return {
        success: false,
        code: error.code,
        error: error.message,
        ...(error.findings.length > 0 ? { findings: error.findings } : {}),
      };
    return {
      success: false,
      code: "PUBLICATION_FAILED",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const document = JSON.parse(publication.loteJson) as LoTEDocument;
  const profileFindings = assessSignedLoteProfile(document);
  if (profileFindings) return profileFindings;

  const client =
    options.inspectorClient === undefined
      ? new InspectorClient()
      : options.inspectorClient;
  const evaluate = async (): Promise<InspectorEvaluation> => {
    if (client === null)
      return unavailableInspectorEvaluation(
        "No Trust Inspector client is configured, so the candidate was not assessed.",
        "not-configured",
      );
    return client.assess(inspectorRequest(compactJws, publication, document));
  };

  let inspector: InspectorEvaluation | undefined;
  const gate = options.inspectorGate ?? DEFAULT_INSPECTOR_GATE_POLICY;
  if (isInspectorGateEnabled(gate)) {
    inspector = await evaluate();
    const decision = decideInspectorGate(gate, inspector);
    if (!decision.allowed)
      return {
        success: false,
        code: "INSPECTOR_GATE_REJECTED",
        error: decision.assessment.incompleteReasons.length
          ? `${decision.reason} ${decision.assessment.incompleteReasons.join(" ")}`
          : (decision.reason ?? "The Inspector gate refused the candidate."),
        inspector,
      };
  }

  const storeResult = await options.publicationStore.store(
    publication,
    compactJws,
    publication.loteJson,
    JSON.stringify(publication.manifest, null, 2),
  );

  if (!inspector) inspector = await evaluate();
  let warning: string | undefined;
  try {
    options.publicationStore.writeInspectorEvaluation(
      publication.listKey,
      publication.sequenceNumber,
      JSON.stringify(inspector, null, 2),
    );
  } catch {
    warning = `Version ${publication.sequenceNumber} of '${publication.listKey}' was published, but its Inspector evaluation could not be stored. It will read as unavailable.`;
  }

  return {
    success: true,
    publication,
    inspector,
    ...(warning ? { warning } : {}),
    ...(storeResult.indexWarning
      ? { indexWarning: storeResult.indexWarning }
      : {}),
  };
}
