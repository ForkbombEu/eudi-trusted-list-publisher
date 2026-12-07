/**
 * One reader over both publication formats.
 *
 * The Catalogue, the list pages, the version pages and the API all need the
 * same three questions answered — which lists exist, which versions each has,
 * and what one version is — without caring whether the answer comes from a
 * TS 119 602 JSON publication or a TS 119 612 XML Trusted List. This façade
 * detects the format from what is actually on disk and dispatches.
 *
 * Detection is by artifact, not by configuration: a directory holding
 * `trusted-list.xml` is an XML Trusted List even if no configuration mentions
 * it, because the published bytes are the authority. A directory that somehow
 * holds both is refused rather than resolved by preference — a list key names
 * one list, and a collision means something is wrong that a guess would hide.
 */
import { existsSync } from "node:fs";
import { PublicationStore } from "./store.js";
import type { Manifest } from "./manifest.js";
import {
  TrustedListStore,
  type TrustedListVersionArtifacts,
} from "./tsl-store.js";
import type { TrustedListManifest } from "./tsl-manifest.js";
import type { ListStandard } from "../authoring/list-family-catalogue.js";
import type { PublicationProfileId } from "../profiles/aptitude-pr135-1941b7f.js";

export type PublicationFormat = "json" | "xml";

export interface VersionSummary {
  readonly sequenceNumber: number;
  readonly format: PublicationFormat;
  readonly standard: ListStandard;
  readonly issueDate: string;
  readonly nextUpdateDate: string;
  readonly publicationTimestamp: string;
  readonly signatureValid: boolean;
  readonly schemaValid: boolean;
  readonly signerTrustStatus: "not_evaluated";
  /** The explicit publication profile; absent means strict ETSI. */
  readonly publicationProfile?: PublicationProfileId;
  readonly mediaType?: string;
}

export interface ListSummary {
  readonly listKey: string;
  readonly format: PublicationFormat;
  readonly standard: ListStandard;
  /** The newest publicly readable version, as `versions()` reports it. */
  readonly latestSequence: number;
  readonly latestIssueDate: string;
  readonly latestNextUpdateDate: string;
  /** How many versions `versions()` reports; a pilot list exposes only one. */
  readonly versionCount: number;
  /** Family from the manifest, where the format records one. */
  readonly family?: string;
  /** XML service profiles accepted by the list, where recorded. */
  readonly allowedServiceProfiles?: readonly string[];
  /** XML: the latest version's published SchemeName, which titles its page. */
  readonly schemeName?: string;
  readonly schemeOperatorName?: string;
  readonly territory?: string;
  readonly publicationProfile?: PublicationProfileId;
  readonly mediaType?: string;
}

export interface XmlVersionDetail {
  readonly format: "xml";
  readonly standard: "TS 119 612";
  readonly sequenceNumber: number;
  readonly manifest: TrustedListManifest;
  readonly manifestBytes: string;
  readonly xml: string;
  readonly sha2: string;
}

export interface JsonVersionDetail {
  readonly format: "json";
  readonly standard: "TS 119 602";
  readonly sequenceNumber: number;
  readonly manifest: Manifest;
}

export type VersionDetail = XmlVersionDetail | JsonVersionDetail;

export class ListKeyCollisionError extends Error {
  constructor(listKey: string) {
    super(
      `List key '${listKey}' holds both a TS 119 602 publication and a TS 119 612 Trusted List. A list key names one list; resolve the collision before serving it.`,
    );
    this.name = "ListKeyCollisionError";
  }
}

export class PublicationReader {
  constructor(
    private readonly json: PublicationStore,
    private readonly xml: TrustedListStore,
  ) {}

  /** Every list key under the publication root, sorted. */
  listKeys(): string[] {
    return this.json.listKeys();
  }

  /**
   * Which format a list is published in, or null when it has no readable
   * version. Throws on a collision rather than picking one.
   */
  formatOf(listKey: string): PublicationFormat | null {
    let highest: number | null;
    try {
      highest = this.xml.getHighestStoredSequence(listKey);
    } catch {
      return null;
    }
    if (highest === null) return null;
    const hasXml = this.xml.isTrustedListVersion(listKey, highest);
    const hasJson = existsSync(this.json.loteJsonPath(listKey, highest));
    if (hasXml && hasJson) throw new ListKeyCollisionError(listKey);
    if (hasXml) return "xml";
    return hasJson ? "json" : null;
  }

  /** One summary per list with a publicly readable version, sorted by key. */
  async listSummaries(): Promise<ListSummary[]> {
    const summaries: ListSummary[] = [];
    for (const listKey of this.listKeys()) {
      const summary = await this.listSummary(listKey);
      if (summary) summaries.push(summary);
    }
    return summaries;
  }

  /**
   * A list's catalogue entry, derived from the same public versions that
   * `versions()` reports, or null when the list has no current publication.
   */
  async listSummary(listKey: string): Promise<ListSummary | null> {
    let format: PublicationFormat | null;
    try {
      format = this.formatOf(listKey);
    } catch {
      /* A collision must not take the Catalogue down; the list is omitted and
         the version page reports the collision when it is opened. */
      return null;
    }
    if (format === null) return null;

    if (format === "xml") {
      const readable = this.readableXmlVersions(listKey);
      const latest = readable.at(-1);
      /* The stable latest URLs serve the highest stored sequence. When that
         version is unreadable the list has no current publication, and it is
         not catalogued as if it had one. */
      if (
        latest === undefined ||
        latest.sequenceNumber !== this.xml.getHighestStoredSequence(listKey)
      )
        return null;
      const manifest = latest.manifest;
      const allowedServiceProfiles = readable.findLast(
        (version) =>
          version.manifest.serviceProfiles.allowedServiceProfiles.length > 0,
      )?.manifest.serviceProfiles.allowedServiceProfiles;
      return {
        listKey,
        format: "xml",
        standard: "TS 119 612",
        latestSequence: latest.sequenceNumber,
        latestIssueDate: manifest.trustedList.issueDate,
        latestNextUpdateDate: manifest.trustedList.nextUpdateDate,
        versionCount: readable.length,
        family: manifest.family,
        allowedServiceProfiles: allowedServiceProfiles
          ? [...new Set(allowedServiceProfiles)]
          : [manifest.family],
        schemeOperatorName: manifest.trustedList.schemeOperatorName,
        territory: manifest.trustedList.schemeTerritory,
        schemeName: manifest.trustedList.schemeName,
      };
    }

    const { versions, latestManifest } = await this.jsonPublicVersions(listKey);
    const latest = versions.at(-1);
    if (latest === undefined) return null;
    return {
      listKey,
      format: "json",
      standard: "TS 119 602",
      latestSequence: latest.sequenceNumber,
      latestIssueDate: latest.issueDate,
      latestNextUpdateDate: latest.nextUpdateDate,
      versionCount: versions.length,
      ...(latestManifest
        ? {
            schemeOperatorName: latestManifest.schemeOperatorName,
            territory: latestManifest.territory,
            ...(latestManifest.publicationProfile !== undefined
              ? {
                  publicationProfile: latestManifest.publicationProfile,
                  mediaType: latestManifest.mediaType,
                }
              : {}),
          }
        : {}),
    };
  }

  /** Every readable version of a list, ascending. */
  async versions(listKey: string): Promise<VersionSummary[]> {
    const format = this.formatOf(listKey);
    if (format === null) return [];
    if (format === "xml") {
      return this.readableXmlVersions(listKey).map(
        ({ sequenceNumber, manifest }) => ({
          sequenceNumber,
          format: "xml" as const,
          standard: "TS 119 612" as const,
          issueDate: manifest.trustedList.issueDate,
          nextUpdateDate: manifest.trustedList.nextUpdateDate,
          publicationTimestamp: manifest.publicationTimestamp,
          signatureValid: manifest.signatureValid,
          schemaValid: manifest.schemaValid,
          signerTrustStatus: manifest.signerTrustStatus,
        }),
      );
    }
    return (await this.jsonPublicVersions(listKey)).versions;
  }

  /** The integrity-checked versions of an XML list, ascending. */
  private readableXmlVersions(
    listKey: string,
  ): { sequenceNumber: number; manifest: TrustedListManifest }[] {
    const readable: {
      sequenceNumber: number;
      manifest: TrustedListManifest;
    }[] = [];
    for (const sequenceNumber of this.xml.sequences(listKey)) {
      const artifacts = this.xml.loadVersion(listKey, sequenceNumber).artifacts;
      if (artifacts)
        readable.push({ sequenceNumber, manifest: artifacts.manifest });
    }
    return readable;
  }

  /**
   * The public versions of a JSON list, with its latest manifest. A pilot
   * list publishes only its current version.
   */
  private async jsonPublicVersions(listKey: string): Promise<{
    versions: VersionSummary[];
    latestManifest: Manifest | null;
  }> {
    const index = await this.json.loadIndex(listKey);
    const latest = index?.versions.at(-1);
    if (!index || latest === undefined)
      return { versions: [], latestManifest: null };
    const latestManifest = await this.json.loadManifest(
      listKey,
      latest.sequenceNumber,
    );
    const pilot = latestManifest?.publicationProfile !== undefined;
    const publicVersions = pilot ? [latest] : index.versions;
    return {
      latestManifest,
      versions: publicVersions.map((version) => ({
        sequenceNumber: version.sequenceNumber,
        format: "json" as const,
        standard: "TS 119 602" as const,
        issueDate: version.issueDate,
        nextUpdateDate: version.nextUpdateDate,
        publicationTimestamp: version.publicationTimestamp,
        signatureValid: version.signatureValid,
        schemaValid: version.etsiSchemaValid,
        /* The index records it as a string; the store only ever writes the one
           value, and a manifest stating anything else is rejected on load. */
        signerTrustStatus: "not_evaluated" as const,
        ...(pilot
          ? {
              publicationProfile: latestManifest.publicationProfile,
              mediaType: latestManifest.mediaType,
            }
          : {}),
      })),
    };
  }

  async version(
    listKey: string,
    sequenceNumber: number,
  ): Promise<VersionDetail | null> {
    const format = this.formatOf(listKey);
    if (format === "xml") {
      const outcome = this.xml.loadVersion(listKey, sequenceNumber);
      if (!outcome.artifacts) return null;
      return {
        format: "xml",
        standard: "TS 119 612",
        sequenceNumber,
        manifest: outcome.artifacts.manifest,
        manifestBytes: outcome.artifacts.manifestBytes,
        xml: outcome.artifacts.xml,
        sha2: outcome.artifacts.sha2,
      };
    }
    const manifest = await this.json.loadManifest(listKey, sequenceNumber);
    if (!manifest) return null;
    return {
      format: "json",
      standard: "TS 119 602",
      sequenceNumber,
      manifest,
    };
  }

  /** The XML artifacts of one version, or null when it is not an XML list. */
  xmlVersion(
    listKey: string,
    sequenceNumber: number,
  ): TrustedListVersionArtifacts | null {
    if (!this.xml.isTrustedListVersion(listKey, sequenceNumber)) return null;
    return this.xml.loadVersion(listKey, sequenceNumber).artifacts;
  }

  /** The latest sequence of an XML list, for the stable `latest` routes. */
  latestXmlSequence(listKey: string): number | null {
    const latest = this.xml.loadLatest(listKey);
    return latest ? latest.sequenceNumber : null;
  }

  inspectorEvaluation(
    listKey: string,
    sequenceNumber: number,
    format: PublicationFormat,
  ): string | null {
    return format === "xml"
      ? this.xml.readInspectorEvaluation(listKey, sequenceNumber)
      : this.json.readInspectorEvaluation(listKey, sequenceNumber);
  }
}
