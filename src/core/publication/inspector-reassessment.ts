/**
 * Re-assessing a published version with the Trust Inspector.
 *
 * Publication assesses a version once and stores the response as
 * `inspector.json`. That file is evidence *about* the version and sits outside
 * the integrity-checked set precisely so it can be produced again: once the
 * Inspector changes, the stored verdict of an existing version is still the
 * old Inspector's. This operation submits the version's stored,
 * integrity-checked artifact again and replaces that evidence. The published
 * artifacts, the manifest and the sequence are never touched.
 *
 * A new assessment replaces the stored one only when the Inspector actually
 * answered. An Inspector that cannot be reached leaves the previous evidence
 * in place and is reported as a failure: re-running an assessment must not be
 * able to erase a verdict and put "the Inspector was down" in its place.
 */
import { SAFE_SEQ_RE, type PublicationStore } from "./store.js";
import type { TrustedListStore } from "./tsl-store.js";
import {
  ListKeyCollisionError,
  PublicationReader,
  type PublicationFormat,
} from "./reader.js";
import type {
  InspectorClient,
  InspectorEvaluation,
} from "../inspector/inspector.js";
import { assessTrustedListCandidate } from "../tsl612/publish.js";
import {
  parseFixtureMetadata,
  withInspectorFailures,
} from "../defects/fixture-metadata.js";

export interface ReassessVersionOptions {
  readonly publicationStore: PublicationStore;
  readonly trustedListStore: TrustedListStore;
  /** Null when the integration is disabled: nothing is then re-assessed. */
  readonly inspectorClient: InspectorClient | null;
  readonly listKey: string;
  readonly sequenceNumber: number;
}

export type ReassessVersionFailureCode =
  | "INSPECTOR_NOT_CONFIGURED"
  | "VERSION_NOT_FOUND"
  | "LIST_KEY_COLLISION"
  | "INSPECTOR_UNREACHABLE"
  | "EVIDENCE_NOT_STORED";

export type ReassessVersionResult =
  | {
      readonly success: true;
      readonly format: PublicationFormat;
      /** The evaluation now stored beside the version. */
      readonly evaluation: InspectorEvaluation;
      /** Set when the negative-fixture evidence could not be refreshed. */
      readonly warning?: string;
    }
  | {
      readonly success: false;
      readonly code: ReassessVersionFailureCode;
      readonly error: string;
      /** The assessment that was not stored, when the Inspector was asked. */
      readonly evaluation?: InspectorEvaluation;
    };

/**
 * Submits one published version to the Inspector again and stores the answer
 * in place of its previous evaluation. For an intentionally broken fixture the
 * Inspector axis of `fixture.json` is recomputed from the same answer, so the
 * evidence panel and the verdict never describe two different assessments.
 */
export async function reassessPublishedVersion(
  options: ReassessVersionOptions,
): Promise<ReassessVersionResult> {
  const { listKey, sequenceNumber, inspectorClient } = options;
  if (!inspectorClient)
    return {
      success: false,
      code: "INSPECTOR_NOT_CONFIGURED",
      error:
        "No Trust Inspector is configured (TLP_INSPECTOR_URL is empty), so nothing was re-assessed. The stored evaluation is unchanged.",
    };

  const notFound = (detail?: string): ReassessVersionResult => ({
    success: false,
    code: "VERSION_NOT_FOUND",
    error: `Version ${sequenceNumber} of '${listKey}' is not published, or its stored artifacts failed their integrity check${detail ? `: ${detail}` : ""}.`,
  });
  if (!SAFE_SEQ_RE.test(String(sequenceNumber))) return notFound();

  let format: PublicationFormat | null;
  try {
    format = new PublicationReader(
      options.publicationStore,
      options.trustedListStore,
    ).formatOf(listKey);
  } catch (error) {
    if (error instanceof ListKeyCollisionError)
      return {
        success: false,
        code: "LIST_KEY_COLLISION",
        error: error.message,
      };
    throw error;
  }
  if (format === null) return notFound();

  let evaluation: InspectorEvaluation;
  if (format === "xml") {
    const outcome = options.trustedListStore.loadVersion(
      listKey,
      sequenceNumber,
    );
    if (!outcome.artifacts) return notFound(outcome.diagnostic);
    evaluation = await assessTrustedListCandidate(
      inspectorClient,
      {
        listKey,
        sequenceNumber,
        xml: outcome.artifacts.xml,
        manifest: outcome.artifacts.manifest,
      },
      `${listKey}/versions/${sequenceNumber}/trusted-list.xml`,
    );
  } else {
    const outcome = await options.publicationStore.loadVersion(
      listKey,
      sequenceNumber,
    );
    if (!outcome.artifacts) return notFound(outcome.diagnostic);
    /*
      The declared metadata comes from the manifest, which recorded it from the
      signed document at publication. An intentionally broken document may not
      carry it in a readable place any more; the manifest still does.
    */
    const manifest = outcome.artifacts.manifest;
    evaluation = await inspectorClient.assess({
      compactJades: outcome.artifacts.jadesBytes,
      source: `${listKey}/versions/${sequenceNumber}/lote.jades`,
      declared: {
        mimeType: manifest.mediaType ?? "application/jose",
        loteType: manifest.loteType,
        schemeOperatorName: manifest.schemeOperatorName,
        schemeTerritory: manifest.territory,
      },
    });
  }

  /* No response body means no answer: the previous evidence stays. */
  if (evaluation.report === undefined)
    return {
      success: false,
      code: "INSPECTOR_UNREACHABLE",
      error: `${evaluation.summary.error ?? "The Trust Inspector did not answer."} The stored evaluation is unchanged.`,
      evaluation,
    };

  /* The two stores keep their own file formatting; each is preserved. */
  const json = JSON.stringify(evaluation, null, 2);
  const store =
    format === "xml" ? options.trustedListStore : options.publicationStore;
  try {
    store.writeInspectorEvaluation(
      listKey,
      sequenceNumber,
      format === "xml" ? `${json}\n` : json,
    );
  } catch (error) {
    return {
      success: false,
      code: "EVIDENCE_NOT_STORED",
      error: `The Trust Inspector answered, but its evaluation could not be stored: ${
        error instanceof Error ? error.message : String(error)
      }. The stored evaluation is unchanged.`,
      evaluation,
    };
  }

  const fixtureJson = store.readFixtureMetadata(listKey, sequenceNumber);
  const fixture = fixtureJson ? parseFixtureMetadata(fixtureJson) : null;
  if (!fixture) return { success: true, format, evaluation };
  const refreshed = JSON.stringify(
    withInspectorFailures(
      fixture,
      evaluation.summary.locallyDecidableFailures ?? [],
    ),
    null,
    2,
  );
  try {
    store.writeFixtureMetadata(
      listKey,
      sequenceNumber,
      format === "xml" ? `${refreshed}\n` : refreshed,
    );
  } catch {
    return {
      success: true,
      format,
      evaluation,
      warning: `The new evaluation is stored, but the negative-fixture evidence of version ${sequenceNumber} could not be refreshed; its Inspector comparison still describes the previous assessment.`,
    };
  }
  return { success: true, format, evaluation };
}
