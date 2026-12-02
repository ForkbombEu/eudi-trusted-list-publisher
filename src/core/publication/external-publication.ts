/**
 * Publishing an externally signed TS 119 602 artifact.
 *
 * The services build their candidate from authoring input, so the compiler
 * refuses most profile violations before signing. This route starts from the
 * signed bytes, where that input is no longer available. It therefore runs the
 * signature and ETSI schema checks and then `preflightLoteArtifact()`, which
 * evaluates every base and profile rule whose values are present in the signed
 * document, including freshness against the publication time and the target
 * store's current sequence. The optional Inspector gate is a separate,
 * independent external check applied to the exact signed candidate before the
 * store commit; a locally invalid candidate fails whether the gate is on, off
 * or unavailable.
 *
 * Nothing is written until the candidate has passed every local check and the
 * configured gate. A refusal leaves no version directory, manifest or sequence
 * behind, and the signed bytes are never altered or re-signed.
 */
import {
  publish,
  PublicationError,
  type PublicationResult,
} from "./manifest.js";
import type { PublicationStore } from "./store.js";
import type { LoTEDocument } from "../model/types.js";
import {
  formatLoteArtifactFinding,
  preflightLoteArtifact,
} from "./lote-artifact-preflight.js";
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

/**
 * What the local preflight established for a committed artifact: the rows it
 * evaluated and the rows that stay outside it. A pass is local and limited to
 * `checked`; it is not ETSI conformance and says nothing about external trust.
 */
export interface SignedLotePreflightCoverage {
  readonly checked: readonly string[];
  readonly notChecked: readonly string[];
}

export type PublishSignedLoteResult =
  | {
      readonly success: true;
      readonly publication: PublicationResult;
      readonly inspector: InspectorEvaluation;
      readonly preflight: SignedLotePreflightCoverage;
      /** A committed version whose Inspector evidence could not be filed. */
      readonly warning?: string;
      readonly indexWarning?: string;
    }
  | SignedLotePreflightFailure;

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
  const clock = options.clock ?? new Date();
  let publication: PublicationResult;
  try {
    publication = await publish({
      compactJws,
      certificatePem: options.certificatePem,
      clock,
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

  /*
    The parsed payload is read only: a candidate that fails is refused as
    signed, never repaired and re-signed to pass.
  */
  const document = JSON.parse(publication.loteJson) as LoTEDocument;
  const preflight = preflightLoteArtifact(document, {
    clock,
    signingCertificatePem: options.certificatePem,
    highestStoredSequence: options.publicationStore.getHighestStoredSequence(
      publication.listKey,
    ),
  });
  if (preflight.findings.length > 0) {
    const findings = preflight.findings.map(formatLoteArtifactFinding);
    return {
      success: false,
      code: "PROFILE_VALIDATION_FAILED",
      error: `Local artifact preflight failed: ${findings.join("; ")}`,
      findings,
    };
  }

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
    preflight: { checked: preflight.checked, notChecked: preflight.notChecked },
    ...(warning ? { warning } : {}),
    ...(storeResult.indexWarning
      ? { indexWarning: storeResult.indexWarning }
      : {}),
  };
}
