import { describe, expect, it } from "vitest";
import {
  countInspectorChecks,
  deriveInspectorAssessment,
  inspectorStatusLabel,
  InspectorClient,
  type InspectorCheck,
  type InspectorCheckCounts,
  type InspectorEvaluation,
  type InspectorSummary,
} from "../src/core/inspector/inspector.js";
import {
  inspectorCountsLabel,
  inspectorPanelHtml,
} from "../src/web/views/inspector-panel.js";
import { trustedListVersionHtml } from "../src/web/views/tsl612-admin.js";
import type { TrustedListManifest } from "../src/core/publication/tsl-manifest.js";

/**
 * Synthetic stored evaluations, modelled on the reports named in issue #3:
 * PubEAA v1 was `status=pass` with `conformanceLevel=inconclusive`, WRPAC and
 * WRPRC were `status=pass` with `conformanceLevel=not_checked`. Nothing here
 * fetches the live Inspector.
 */

function check(id: string, status: string): InspectorCheck {
  return {
    id,
    category: "profile",
    status: status as InspectorCheck["status"],
    severity: "info",
    message: `${id} reported ${status}`,
  };
}

function reportFor(
  section: "ts119602" | "ts119612",
  checks: InspectorCheck[],
  conformanceLevel: string,
): unknown {
  return {
    result: {
      detected: {
        format: section === "ts119612" ? "xml" : "jws",
        artifactKind: section === "ts119612" ? "ts119612_xml_tsl" : "json_lote",
      },
      standardApplicability: { [section]: "applicable" },
      [section]: {
        applicable: true,
        conformanceLevel,
        score: null,
        mandatoryFailures: [],
        checks,
      },
    },
  };
}

function resultOf(report: unknown): unknown {
  return typeof report === "object" && report !== null && "result" in report
    ? report.result
    : undefined;
}

const evaluatedAt = "2026-11-30T00:00:00Z";
const inspectorBaseUrl = "https://inspector.test";

const pubeaa: InspectorEvaluation = {
  schemaVersion: 1,
  summary: {
    status: "pass",
    evaluatedAt,
    inspectorBaseUrl,
    standard: "TS 119 602",
    profile: "pub-eaa-providers",
    conformanceLevel: "inconclusive",
    locallyDecidableFailures: [],
  },
  report: reportFor(
    "ts119602",
    [
      check("ts119602.scheme.1", "pass"),
      check("ts119602.language.annex_b", "not_checked"),
      check("ts119602.status.1", "inconclusive"),
    ],
    "inconclusive",
  ),
};

const wrpac: InspectorEvaluation = {
  schemaVersion: 1,
  summary: {
    status: "pass",
    evaluatedAt,
    inspectorBaseUrl,
    standard: "TS 119 602",
    profile: "wrpac-providers",
    conformanceLevel: "not_checked",
    locallyDecidableFailures: [],
  },
  report: reportFor(
    "ts119602",
    [
      check("ts119602.scheme.1", "pass"),
      check("ts119602.scheme.2", "pass"),
      check("json_lote.signature.jades_signer_trust", "not_checked"),
      check("ts119602.service.extensions", "not_checked"),
    ],
    "not_checked",
  ),
};

const failed: InspectorEvaluation = {
  schemaVersion: 1,
  summary: {
    status: "fail",
    evaluatedAt,
    inspectorBaseUrl,
    standard: "TS 119 602",
    conformanceLevel: "non_conformant",
    locallyDecidableFailures: ["ts119602.scheme.1: broken"],
  },
  report: reportFor(
    "ts119602",
    [check("ts119602.scheme.1", "fail"), check("ts119602.scheme.2", "pass")],
    "non_conformant",
  ),
};

/* The shape a stored report written before the explicit buckets existed. */
const legacyTslCounts = {
  pass: 121,
  fail: 0,
  warn: 2,
  notApplicable: 11,
  notChecked: 7,
  other: 2,
} as unknown as InspectorCheckCounts;

const legacyTsl: InspectorEvaluation = {
  schemaVersion: 1,
  summary: {
    status: "pass",
    evaluatedAt,
    inspectorBaseUrl,
    standard: "TS 119 612",
    conformanceLevel: "not_checked",
    counts: legacyTslCounts,
    locallyDecidableFailures: [],
  },
  report: reportFor(
    "ts119612",
    [
      check("ts119612.scheme.1", "pass"),
      check("ts119612.pointer.1.signing_certificates", "warn"),
      check("ts119612.service.1.1", "not_checked"),
      check("ts119612.service.1.2", "unsupported"),
    ],
    "not_checked",
  ),
};

const manifest: TrustedListManifest = {
  manifestVersion: 1,
  standard: "TS 119 612",
  artifactFormat: "XML / XAdES-B-B",
  family: "eaa-providers",
  listKey: "eu_test",
  sequenceNumber: 1,
  publicationTimestamp: evaluatedAt,
  trustedListXmlSha256: "a".repeat(64),
  trustedList: {
    tslTag: "http://uri.etsi.org/19612/TSLTag",
    tslVersionIdentifier: 6,
    tslSequenceNumber: 1,
    tslType: "http://uri.etsi.org/TrstSvc/TrustedList/TSLType/EUgeneric",
    statusDeterminationApproach:
      "http://uri.etsi.org/TrstSvc/TrustedList/StatusDetn/EUappropriate",
    schemeOperatorName: "Test Operator",
    schemeName: "IT:Test List",
    schemeTerritory: "IT",
    historicalInformationPeriod: 65535,
    issueDate: "2026-11-01T00:00:00Z",
    nextUpdateDate: "2027-05-01T00:00:00Z",
    serviceTypes: [],
    providerCount: 0,
    serviceCount: 0,
  },
  trustedListMetadataSource: "published-bytes",
  schemaValid: true,
  schemaFindings: [],
  signatureValid: true,
  signatureFindings: [],
  serviceProfiles: {
    serviceProfilesPresent: [],
    allowedServiceProfiles: ["eaa"],
  },
  signingCertificateFindings: [],
  freshnessValid: true,
  freshnessFindings: [],
  signatureProfile: "XAdES-B-B",
  signatureAlgorithm: "ES256",
  signingTime: evaluatedAt,
  signingCertificateSha256: "b".repeat(64),
  certificateSubject: "CN=Test",
  certificateIssuer: "CN=Issuer",
  certificateValidFrom: "2026-01-01T00:00:00Z",
  certificateValidTo: "2027-01-01T00:00:00Z",
  signerTrustStatus: "not_evaluated",
};

describe("Inspector assessment derivation", () => {
  it("counts every check status explicitly, including an unknown future one", () => {
    const counts = countInspectorChecks([
      check("a", "pass"),
      check("b", "fail"),
      check("c", "warn"),
      check("d", "not_applicable"),
      check("e", "not_checked"),
      check("f", "unsupported"),
      check("g", "inconclusive"),
      check("h", "unavailable"),
      check("i", "a_future_status"),
    ]);
    expect(counts).toEqual({
      pass: 1,
      fail: 1,
      warn: 1,
      notApplicable: 1,
      notChecked: 1,
      unsupported: 1,
      inconclusive: 1,
      unavailable: 1,
      unknown: 1,
      other: 4,
      total: 9,
    });
    expect(inspectorCountsLabel(counts)).toContain("1 unrecognised");
  });

  it("never turns the PubEAA inconclusive report into an unqualified Pass", () => {
    const { assessment, counts } = deriveInspectorAssessment(
      pubeaa.summary,
      pubeaa.report,
    );
    expect(assessment.local).toBe("no_failures");
    expect(assessment.overall).toBe("incomplete");
    expect(assessment.incompleteReasons.join(" ")).toContain("inconclusive");
    expect(counts).toMatchObject({ inconclusive: 1, notChecked: 1, total: 3 });
    expect(inspectorStatusLabel(pubeaa.summary, pubeaa.report)).toBe(
      "No local failures",
    );
    const html = inspectorPanelHtml(pubeaa, "eu_test", 1);
    expect(html).toContain("No local failures");
    expect(html).not.toContain(
      '<span class="badge badge-assurance inspector-status">Pass</span>',
    );
  });

  it("shows zero local failures and the incomplete WRPAC/WRPRC result", () => {
    const { assessment, counts } = deriveInspectorAssessment(
      wrpac.summary,
      wrpac.report,
    );
    expect(assessment.local).toBe("no_failures");
    expect(assessment.overall).toBe("incomplete");
    expect(counts).toMatchObject({ fail: 0, notChecked: 2, total: 4 });
    const html = inspectorPanelHtml(wrpac, "eu_test", 3);
    expect(html).toContain("No local failures");
    expect(html).toContain("2 not checked");
    expect(html).toContain("No locally decidable failure was found");
  });

  it("keeps a real failure a Fail", () => {
    const { assessment } = deriveInspectorAssessment(
      failed.summary,
      failed.report,
    );
    expect(assessment).toMatchObject({ local: "fail", overall: "failed" });
    expect(inspectorStatusLabel(failed.summary, failed.report)).toBe("Fail");
    const html = inspectorPanelHtml(failed, "eu_test", 1);
    expect(html).toContain(
      '<span class="badge badge-danger inspector-status">Fail</span>',
    );
  });

  it("requires a final conformance level and final checks for Pass", () => {
    const conformant = {
      ...pubeaa,
      summary: { ...pubeaa.summary, conformanceLevel: "conformant" as const },
      report: reportFor(
        "ts119602",
        [check("a", "pass"), check("b", "warn")],
        "conformant",
      ),
    };
    expect(
      deriveInspectorAssessment(conformant.summary, conformant.report)
        .assessment.overall,
    ).toBe("conformant");

    const hiddenNonFinal = {
      ...conformant,
      summary: {
        ...conformant.summary,
        counts: { ...countInspectorChecks([]), unknown: 1, total: 1 },
      },
      report: reportFor(
        "ts119602",
        [check("a", "pass"), check("b", "a_future_status")],
        "conformant",
      ),
    };
    const derived = deriveInspectorAssessment(
      hiddenNonFinal.summary,
      hiddenNonFinal.report,
    );
    expect(derived.assessment.overall).toBe("incomplete");
    expect(derived.counts?.unknown).toBe(1);
    expect(inspectorCountsLabel(derived.counts!)).toContain("1 unrecognised");
  });

  it("keeps the fail-closed paths unavailable", () => {
    const summary: InspectorSummary = {
      status: "unavailable",
      error: "Trust Inspector returned no ts119602 section.",
      evaluatedAt,
      inspectorBaseUrl,
    };
    const { assessment } = deriveInspectorAssessment(summary);
    expect(assessment).toMatchObject({
      local: "unavailable",
      overall: "unavailable",
    });
    expect(inspectorStatusLabel(summary)).toBe("Unavailable");

    const zeroChecks = deriveInspectorAssessment({
      status: "pass",
      conformanceLevel: "conformant",
      counts: countInspectorChecks([]),
      evaluatedAt,
      inspectorBaseUrl,
    });
    expect(zeroChecks.assessment.overall).toBe("unavailable");
    expect(
      inspectorStatusLabel({
        status: "pass",
        conformanceLevel: "conformant",
        counts: countInspectorChecks([]),
        evaluatedAt,
        inspectorBaseUrl,
      }),
    ).toBe("Unavailable");
  });

  it("reads a legacy report's hidden status from its stored checks", () => {
    const derived = deriveInspectorAssessment(
      legacyTsl.summary,
      legacyTsl.report,
    );
    expect(derived.assessment).toMatchObject({
      local: "no_failures",
      overall: "incomplete",
    });
    /* The stored `other` is not trusted when the checks themselves are present. */
    expect(derived.counts).toMatchObject({
      notChecked: 1,
      unsupported: 1,
      unknown: 0,
      total: 4,
    });
  });

  it("prefers the assessed section when a legacy report lacks its standard", () => {
    const summary: InspectorSummary = {
      status: "pass",
      evaluatedAt,
      inspectorBaseUrl,
      conformanceLevel: "not_checked",
      counts: legacyTslCounts,
    };
    const derived = deriveInspectorAssessment(summary, {
      result: {
        ts119602: { checks: [] },
        ts119612: {
          checks: [check("a", "pass"), check("b", "not_checked")],
        },
      },
    });
    expect(derived.counts).toMatchObject({ pass: 1, notChecked: 1, total: 2 });
    expect(derived.assessment.overall).toBe("incomplete");
  });

  it("keeps a legacy `other` visible when no report was stored", () => {
    const summary: InspectorSummary = {
      status: "pass",
      evaluatedAt,
      inspectorBaseUrl,
      standard: "TS 119 602",
      conformanceLevel: "conformant",
      counts: {
        pass: 2,
        fail: 0,
        warn: 0,
        notApplicable: 0,
        notChecked: 0,
        unsupported: 0,
        inconclusive: 0,
        unavailable: 0,
        unknown: 0,
        other: 0,
        total: 0,
      },
    };
    /* A pre-split summary: the counts type allowed `other`, which is not a
       status and cannot be re-split without the checks. */
    const legacyCounts = {
      pass: 2,
      fail: 0,
      warn: 0,
      notApplicable: 0,
      notChecked: 0,
      other: 1,
    } as unknown as InspectorSummary["counts"];
    const legacySummary = { ...summary, counts: legacyCounts };
    const derived = deriveInspectorAssessment(legacySummary);
    expect(derived.counts).toMatchObject({ unknown: 1, other: 1, total: 3 });
    expect(derived.assessment.overall).toBe("incomplete");
    const html = inspectorPanelHtml(
      { schemaVersion: 1, summary: legacySummary },
      "eu_test",
      1,
    );
    expect(html).toContain("No local failures");
    expect(html).toContain("1 unrecognised");
  });
});

describe("Inspector client assessment", () => {
  function clientFor(result: unknown): InspectorClient {
    return new InspectorClient({
      baseUrl: inspectorBaseUrl,
      now: () => new Date(evaluatedAt),
      fetchImpl: (() =>
        Promise.resolve(
          new Response(JSON.stringify({ result }), { status: 200 }),
        )) as unknown as typeof fetch,
    });
  }

  it("stores the assessment for a not_checked report", async () => {
    const evaluation = await clientFor(resultOf(wrpac.report)).assess({
      compactJades: "a.b.c",
      source: "test",
    });
    expect(evaluation.summary.status).toBe("pass");
    expect(evaluation.summary.assessment).toMatchObject({
      local: "no_failures",
      overall: "incomplete",
    });
    expect(evaluation.summary.counts).toMatchObject({
      notChecked: 2,
      total: 4,
    });
  });

  it("writes `other` for compatibility without double counting it", async () => {
    const evaluation = await clientFor(
      resultOf(
        reportFor(
          "ts119602",
          [
            check("a", "pass"),
            check("b", "unsupported"),
            check("c", "inconclusive"),
            check("d", "unavailable"),
            check("e", "a_future_status"),
          ],
          "inconclusive",
        ),
      ),
    ).assess({ compactJades: "a.b.c", source: "test" });
    const counts = evaluation.summary.counts!;
    expect(counts).toMatchObject({
      pass: 1,
      unsupported: 1,
      inconclusive: 1,
      unavailable: 1,
      unknown: 1,
      other: 4,
      total: 5,
    });
    /* A consumer still summing the pre-split buckets still reaches `total`. */
    expect(
      counts.pass +
        counts.fail +
        counts.warn +
        counts.notApplicable +
        counts.notChecked +
        counts.other,
    ).toBe(counts.total);

    /*
      The stored summary carries both shapes. Re-deriving from it must take the
      explicit buckets as authoritative, even if `other` is inconsistent, so
      the same checks are never counted a second time.
    */
    const derived = deriveInspectorAssessment({
      ...evaluation.summary,
      counts: { ...counts, other: 99 },
    });
    expect(derived.counts).toMatchObject({
      unsupported: 1,
      inconclusive: 1,
      unavailable: 1,
      unknown: 1,
      other: 4,
      total: 5,
    });
    const html = inspectorPanelHtml(
      { schemaVersion: 1, summary: evaluation.summary },
      "eu_test",
      1,
    );
    expect(html).toContain("5 checks");
    expect(html).not.toContain("9 checks");
  });

  it("keeps zero checks, a missing section and not_applicable unavailable", async () => {
    for (const result of [
      {},
      {
        ts119602: {
          applicable: true,
          conformanceLevel: "not_checked",
          checks: [],
        },
      },
      {
        ts119602: {
          applicable: false,
          conformanceLevel: "not_applicable",
          checks: [check("a", "pass")],
        },
      },
      {
        standardApplicability: { ts119602: "unknown" },
        ts119602: {
          applicable: true,
          conformanceLevel: "not_checked",
          checks: [check("a", "pass")],
        },
      },
    ]) {
      const evaluation = await clientFor(result).assess({
        compactJades: "a.b.c",
        source: "test",
      });
      expect(evaluation.summary.status).toBe("unavailable");
      expect(evaluation.summary.assessment?.overall).toBe("unavailable");
    }
  });

  it("aborts a slow request and reports unavailable", async () => {
    let calls = 0;
    const client = new InspectorClient({
      baseUrl: inspectorBaseUrl,
      timeoutMs: 20,
      now: () => new Date(evaluatedAt),
      fetchImpl: ((_input: unknown, init: RequestInit | undefined) => {
        calls += 1;
        const { promise, reject } = Promise.withResolvers<Response>();
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("the client did not supply an abort signal"));
          return promise;
        }
        signal.addEventListener(
          "abort",
          () => reject(new Error("request aborted by timeout")),
          { once: true },
        );
        return promise;
      }) as unknown as typeof fetch,
    });
    const evaluation = await client.assess({
      compactJades: "a.b.c",
      source: "test",
    });
    expect(calls).toBe(1);
    expect(evaluation.summary.status).toBe("unavailable");
    expect(evaluation.summary.error).toContain("request aborted by timeout");
    expect(evaluation.report).toBeUndefined();
  });
});

describe("TS 119 612 stored reports", () => {
  it("renders a legacy TS 119 612 report honestly", () => {
    const html = trustedListVersionHtml(
      "eu_test",
      1,
      manifest,
      legacyTsl,
      true,
      null,
      [],
      [{ sequenceNumber: 1, issueDate: "2026-11-01T00:00:00Z" }],
      "",
    );
    expect(html).toContain("No local failures");
    expect(html).toContain("No locally decidable failure");
    expect(html).toContain("Incomplete");
    expect(html).toContain("not checked");
    expect(html).not.toContain(
      '<span class="badge badge-assurance inspector-status">Pass</span>',
    );
    expect(html).not.toContain(">Pass</strong>");
  });

  it("renders no evaluation as Unavailable, not as a pass", () => {
    const html = trustedListVersionHtml(
      "eu_test",
      1,
      manifest,
      null,
      true,
      null,
      [],
      [{ sequenceNumber: 1, issueDate: "2026-11-01T00:00:00Z" }],
      "",
    );
    expect(html).toContain("Unavailable");
    expect(html).not.toContain("No local failures");
  });
});
