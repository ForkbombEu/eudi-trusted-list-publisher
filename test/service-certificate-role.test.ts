import { describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID, X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AuthoringStore,
  auditCertificateRoles,
  assessServiceCertificatesRole,
  createApplicationRecord,
  parseAndValidateSubmission,
  readCertificateBasicConstraints,
  readCertificateKeyUsage,
  renderCertificateRoleAudit,
  type SubmissionFields,
  type SubmissionParseResult,
} from "../src/core/authoring/index.js";
import { compileForProfile } from "../src/core/compile/compile.js";
import type { AuthoringInput } from "../src/core/model/authoring.js";
import { certificateDerBase64 } from "../src/core/model/lexical.js";
import { PID_SERVICE_TYPE_ISSUANCE } from "../src/core/profiles/pid-provider/constants.js";
import { SERVICE_TYPE_ISSUANCE } from "../src/core/profiles/wallet-provider/constants.js";
import {
  pidProviderFormHtml,
  walletProviderFormHtml,
} from "../src/web/views/onboarding.js";
import { certificateGuideHtml } from "../src/web/views/certificate-guide.js";

const fixture = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf-8");

const DIRECT = fixture("test-service-direct.pem");
const NON_REPUDIATION = fixture("test-service-nonrepudiation.pem");
const ISSUING_CA = fixture("test-service-issuing-ca.pem");
const WRONG_USAGE = fixture("test-service-wrong-usage.pem");
const KEYCERTSIGN_NOT_CA = fixture("test-service-keycertsign-not-ca.pem");
const NO_KEY_USAGE = fixture("test-service-no-keyusage.pem");
const CA_WRONG_USAGE = fixture("test-service-ca-wrong-usage.pem");
const PRIVATE_KEY = fixture("test-key.pem");
/*
  Extension-consistency fixtures. Self-signed with test-key.pem by
  `openssl req -new -x509` from a config with no default extensions, adding
  exactly the extensions their names state; the two malformed ones carry a
  NULL (`DER:0500`) KeyUsage and an OCTET STRING (`DER:0400`) BasicConstraints.
  The same public certificates are the parity fixtures for the Inspector's
  certificate-purpose check, which must reach the same per-certificate
  outcomes.
*/
const DIRECT_KEYCERTSIGN_NOT_CA = fixture(
  "test-service-direct-keycertsign-not-ca.pem",
);
const NON_REPUDIATION_KEYCERTSIGN_NOT_CA = fixture(
  "test-service-nonrepudiation-keycertsign-not-ca.pem",
);
const DIRECT_KEYCERTSIGN_NO_BC = fixture(
  "test-service-direct-keycertsign-no-bc.pem",
);
const NON_REPUDIATION_KEYCERTSIGN_NO_BC = fixture(
  "test-service-nonrepudiation-keycertsign-no-bc.pem",
);
const DIRECT_KEYCERTSIGN_CA = fixture("test-service-direct-keycertsign-ca.pem");
const MALFORMED_KEY_USAGE = fixture("test-service-malformed-keyusage.pem");
const MALFORMED_BASIC_CONSTRAINTS = fixture(
  "test-service-malformed-basicconstraints.pem",
);
const CONTRADICTORY = [
  ["CA=false, digitalSignature", DIRECT_KEYCERTSIGN_NOT_CA, true],
  ["CA=false, nonRepudiation", NON_REPUDIATION_KEYCERTSIGN_NOT_CA, true],
  ["no BasicConstraints, digitalSignature", DIRECT_KEYCERTSIGN_NO_BC, false],
  [
    "no BasicConstraints, nonRepudiation",
    NON_REPUDIATION_KEYCERTSIGN_NO_BC,
    false,
  ],
] as const;

const certificate = (pem: string): X509Certificate => new X509Certificate(pem);

const fingerprint = (pem: string): string =>
  certificate(pem).fingerprint256.replace(/:/g, "").toLowerCase();

function walletFields(certificatePem: string): SubmissionFields {
  return {
    targetListKey: "eu_test",
    entityName: "Test",
    entityStreetAddress: "1 Test Street",
    entityCountry: "IT",
    entityInformationURI: "https://provider.example/info",
    entityEmail: "trust@entity.example",
    entityTelephone: "+39 02 1234567",
    "service[0].serviceType": "issuance",
    "service[0].serviceName": "Issuance",
    "service[0].certificatePem": certificatePem,
    "service[0].serviceUniqueIdentifier": "https://provider.example/svc/1",
  };
}

function pidFields(certificatePem: string): SubmissionFields {
  return {
    ...walletFields(certificatePem),
    responsibleMemberState: "DK",
  };
}

function compileInput(
  family: "pid-providers" | "wallet-providers",
  certificatePem: string,
  selfPointerCertificates: string[] = [],
): AuthoringInput {
  return {
    schemeOperator: {
      name: [{ lang: "en", value: "Test Scheme" }],
      postalAddress: [
        { lang: "en", StreetAddress: "1 Scheme Street", Country: "IT" },
      ],
      electronicAddress: [
        { lang: "en", uriValue: "mailto:scheme@example.test" },
        { lang: "en", uriValue: "https://scheme.example.test" },
      ],
    },
    scheme: {
      schemeName: [{ lang: "en", value: "Test List" }],
      schemeTerritory: "EU",
      distributionPoints: ["https://scheme.example.test/latest"],
      selfPointerCertificates,
    },
    listIssueDateTime: "2026-01-01T00:00:00Z",
    nextUpdate: "2026-06-30T00:00:00Z",
    loTESequenceNumber: 1,
    entities: [
      {
        teName: [{ lang: "en", value: "Test" }],
        tePostalAddress: [
          {
            lang: "en",
            StreetAddress: "1 Test Street",
            Country: "IT",
          },
        ],
        teElectronicAddress: [
          { lang: "en", uriValue: "mailto:trust@entity.example" },
          { lang: "en", uriValue: "tel:+39021234567" },
        ],
        teInformationURI: [
          { lang: "en", uriValue: "https://provider.example/info" },
        ],
        services: [
          {
            serviceTypeIdentifier:
              family === "pid-providers"
                ? PID_SERVICE_TYPE_ISSUANCE
                : SERVICE_TYPE_ISSUANCE,
            serviceName: [{ lang: "en", value: "Issuance" }],
            serviceDigitalIdentity: {
              x509Certificates: [certificateDerBase64(certificatePem)],
            },
            serviceUniqueIdentifier: "https://provider.example/svc/1",
          },
        ],
      },
    ],
  };
}

function formResult(
  family: "pid-providers" | "wallet-providers",
  certificatePem: string,
) {
  return parseAndValidateSubmission(
    family === "pid-providers"
      ? pidFields(certificatePem)
      : walletFields(certificatePem),
    "eu_test",
    family,
  );
}

function fieldError(
  result: SubmissionParseResult,
  field = "service[0].certificatePem",
): string | undefined {
  return result.valid
    ? undefined
    : result.errors.find((error) => error.field === field)?.message;
}

// ============================================================
// 1. DER extension reading
// ============================================================
describe("service certificate KeyUsage reading", () => {
  it("decodes the usages the role decision relies on", () => {
    expect(readCertificateKeyUsage(certificate(DIRECT))).toMatchObject({
      present: true,
      malformed: false,
      usages: ["digitalSignature"],
    });
    expect(readCertificateKeyUsage(certificate(ISSUING_CA)).usages).toEqual([
      "keyCertSign",
      "cRLSign",
    ]);
    expect(readCertificateKeyUsage(certificate(NO_KEY_USAGE))).toEqual({
      present: false,
      malformed: false,
      usages: [],
    });
  });
});

// ============================================================
// 2. The decided PID and Wallet role table
// ============================================================
describe("PID and Wallet service certificate roles", () => {
  it("accepts direct PID signing and non-repudiation certificates", () => {
    for (const pem of [DIRECT, NON_REPUDIATION]) {
      const assessment = assessServiceCertificatesRole("pid-providers", [
        certificate(pem),
      ]);
      expect(assessment).toMatchObject({
        outcome: "compatible",
        error: null,
        warning: null,
        observations: [
          expect.objectContaining({
            role: "direct_signing",
            outcome: "compatible",
            ca: false,
          }),
        ],
      });
    }
  });

  it("does not fail a PID issuing CA, but records inconclusive path evidence", () => {
    const assessment = assessServiceCertificatesRole("pid-providers", [
      certificate(ISSUING_CA),
    ]);
    expect(assessment).toMatchObject({
      outcome: "insufficient_evidence",
      error: null,
      observations: [
        expect.objectContaining({
          role: "issuing_ca",
          ca: true,
          keyUsage: expect.arrayContaining(["keyCertSign", "cRLSign"]),
        }),
      ],
    });
    expect(assessment?.warning).toContain("possible certification path");
    expect(assessment?.warning).toContain("inconclusive, not a failure");
  });

  it("rejects PID and Wallet certificates whose KeyUsage fits no role", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      const assessment = assessServiceCertificatesRole(family, [
        certificate(WRONG_USAGE),
      ]);
      expect(assessment).toMatchObject({
        outcome: "incompatible",
        warning: null,
        observations: [
          expect.objectContaining({
            role: "other",
            keyUsage: ["keyEncipherment"],
          }),
        ],
      });
      expect(assessment?.error).toContain("keyEncipherment");
      expect(assessment?.error).toContain("digitalSignature");
      expect(assessment?.error).toContain("local Publisher policy");
    }
  });

  it("rejects keyCertSign when the certificate is not a CA", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      const assessment = assessServiceCertificatesRole(family, [
        certificate(KEYCERTSIGN_NOT_CA),
      ]);
      expect(assessment).toMatchObject({
        outcome: "incompatible",
        warning: null,
        observations: [expect.objectContaining({ ca: false })],
      });
      expect(assessment?.error).toContain("keyCertSign");
      expect(assessment?.error).toContain("BasicConstraints");
      expect(assessment?.error).toContain("CA=true");
    }
  });

  it("accepts a Wallet issuing CA, unlike PID", () => {
    const assessment = assessServiceCertificatesRole("wallet-providers", [
      certificate(ISSUING_CA),
    ]);
    expect(assessment).toMatchObject({
      outcome: "compatible",
      error: null,
      warning: null,
      observations: [
        expect.objectContaining({
          role: "issuing_ca",
          outcome: "compatible",
          ca: true,
        }),
      ],
    });
  });

  it("rejects a CA-flagged certificate whose KeyUsage fits no role", () => {
    const assessment = assessServiceCertificatesRole("wallet-providers", [
      certificate(CA_WRONG_USAGE),
    ]);
    expect(assessment?.outcome).toBe("incompatible");
    expect(assessment?.error).toContain("keyEncipherment");
  });

  it("treats absent KeyUsage as insufficient evidence, not a failure", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      const assessment = assessServiceCertificatesRole(family, [
        certificate(NO_KEY_USAGE),
      ]);
      expect(assessment).toMatchObject({
        outcome: "insufficient_evidence",
        error: null,
        observations: [
          expect.objectContaining({
            role: "not_established",
            keyUsagePresent: false,
          }),
        ],
      });
      expect(assessment?.warning).toContain("no KeyUsage extension");
      expect(assessment?.warning).toContain("inconclusive, not a failure");
    }
  });

  it("leaves Annex F, G, H and I to their existing certificate rules", () => {
    for (const family of [
      "wrpac-providers",
      "wrprc-providers",
      "pub-eaa-providers",
      "registrars",
    ] as const)
      expect(
        assessServiceCertificatesRole(family, [certificate(ISSUING_CA)]),
      ).toBeNull();
  });
});

// ============================================================
// 2b. Intrinsic extension consistency precedes the role
// ============================================================
describe("certificate extension consistency before the role", () => {
  it("reads BasicConstraints as absent, CA=false, CA=true or malformed", () => {
    expect(
      readCertificateBasicConstraints(certificate(DIRECT_KEYCERTSIGN_NO_BC)),
    ).toEqual({ present: false, ca: false, malformed: false });
    expect(
      readCertificateBasicConstraints(certificate(DIRECT_KEYCERTSIGN_NOT_CA)),
    ).toEqual({ present: true, ca: false, malformed: false });
    expect(readCertificateBasicConstraints(certificate(ISSUING_CA))).toEqual({
      present: true,
      ca: true,
      malformed: false,
    });
    expect(
      readCertificateBasicConstraints(certificate(MALFORMED_BASIC_CONSTRAINTS)),
    ).toEqual({ present: true, ca: false, malformed: true });
  });

  for (const [label, pem, bcPresent] of CONTRADICTORY)
    it(`rejects keyCertSign with ${label} for PID and Wallet`, () => {
      for (const family of ["pid-providers", "wallet-providers"] as const) {
        const assessment = assessServiceCertificatesRole(family, [
          certificate(pem),
        ]);
        expect(assessment).toMatchObject({
          outcome: "incompatible",
          warning: null,
          observations: [
            expect.objectContaining({
              role: "inconsistent_extensions",
              outcome: "incompatible",
              ca: false,
              basicConstraintsPresent: bcPresent,
              basicConstraintsMalformed: false,
              keyUsage: expect.arrayContaining(["keyCertSign"]),
              violatedRule: expect.stringContaining("RFC 5280 section 4.2.1.9"),
            }),
          ],
        });
        expect(assessment?.error).toContain(
          bcPresent
            ? "BasicConstraints asserts CA=false"
            : "BasicConstraints is absent",
        );
        expect(assessment?.error).toContain("MUST NOT be asserted");
        expect(assessment?.error).toContain(
          "does not make the certificate usable",
        );
      }
    });

  it("evaluates CA=true with direct and keyCertSign usages under the role policy", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      const assessment = assessServiceCertificatesRole(family, [
        certificate(DIRECT_KEYCERTSIGN_CA),
      ]);
      expect(assessment).toMatchObject({
        outcome: "compatible",
        error: null,
        warning: null,
        observations: [
          expect.objectContaining({
            role: "direct_signing_and_issuing_ca",
            ca: true,
            violatedRule: null,
          }),
        ],
      });
    }
  });

  it("keeps a malformed KeyUsage distinct from an absent one", () => {
    expect(readCertificateKeyUsage(certificate(MALFORMED_KEY_USAGE))).toEqual({
      present: true,
      malformed: true,
      usages: [],
    });
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      const malformed = assessServiceCertificatesRole(family, [
        certificate(MALFORMED_KEY_USAGE),
      ]);
      expect(malformed).toMatchObject({
        outcome: "incompatible",
        warning: null,
        observations: [
          expect.objectContaining({
            keyUsagePresent: true,
            keyUsageMalformed: true,
            role: "other",
          }),
        ],
      });
      expect(malformed?.error).toContain("KeyUsage extension is malformed");
      expect(malformed?.error).not.toContain("no KeyUsage extension");
    }
  });

  it("rejects a malformed BasicConstraints even beside a direct usage", () => {
    const assessment = assessServiceCertificatesRole("wallet-providers", [
      certificate(MALFORMED_BASIC_CONSTRAINTS),
    ]);
    expect(assessment?.outcome).toBe("incompatible");
    expect(assessment?.observations[0]).toMatchObject({
      basicConstraintsPresent: true,
      basicConstraintsMalformed: true,
    });
    expect(assessment?.error).toContain(
      "BasicConstraints extension is present but malformed",
    );
  });

  it("names the invalid member among several certificates", () => {
    for (const [family, valid] of [
      ["pid-providers", DIRECT],
      ["pid-providers", ISSUING_CA],
      ["wallet-providers", DIRECT],
      ["wallet-providers", ISSUING_CA],
    ] as const) {
      const assessment = assessServiceCertificatesRole(family, [
        certificate(valid),
        certificate(DIRECT_KEYCERTSIGN_NOT_CA),
      ]);
      expect(assessment?.outcome).toBe("incompatible");
      expect(assessment?.error).toContain("Certificate 2 of 2");
      expect(assessment?.error).toContain(
        fingerprint(DIRECT_KEYCERTSIGN_NOT_CA),
      );
      expect(assessment?.error).not.toContain(fingerprint(valid));
    }
  });

  it("refuses the contradiction at onboarding, alone or in a bundle", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const) {
      for (const pem of [
        DIRECT_KEYCERTSIGN_NOT_CA,
        NON_REPUDIATION_KEYCERTSIGN_NO_BC,
        `${DIRECT}\n${DIRECT_KEYCERTSIGN_NOT_CA}`,
      ]) {
        const result = formResult(family, pem);
        expect(result.valid).toBe(false);
        expect(fieldError(result)).toContain("RFC 5280 section 4.2.1.9");
      }
    }
  });

  it("refuses the contradiction on the direct compile route", () => {
    for (const family of ["pid-providers", "wallet-providers"] as const)
      for (const [, pem] of CONTRADICTORY)
        expect(() =>
          compileForProfile(family, compileInput(family, pem)),
        ).toThrow(/RFC 5280 section 4\.2\.1\.9/);
  });
});

// ============================================================
// 3. Profile-specific onboarding help
// ============================================================
describe("PID and Wallet certificate-role help", () => {
  it("states a separate role for each onboarding profile", () => {
    const wallet = walletProviderFormHtml();
    const pid = pidProviderFormHtml();
    expect(wallet).toContain("issuing CA");
    expect(wallet).toContain("Table E.3");
    expect(wallet).toContain("digitalSignature or nonRepudiation");
    expect(wallet).not.toContain("possible certification path");
    expect(pid).toContain("possible certification path");
    expect(pid).toContain("Table D.3");
    expect(pid).toContain("not as a direct signing certificate");
  });

  it("distinguishes the service certificate from the list signing certificate", () => {
    for (const html of [walletProviderFormHtml(), pidProviderFormHtml()])
      expect(html).toContain(
        "This field is the service certificate, published as the service",
      );
  });

  it("explains both roles in the certificate guide as local policy", () => {
    const html = certificateGuideHtml();
    expect(html).toContain("PID and Wallet certificate roles");
    expect(html).toContain("Table D.3");
    expect(html).toContain("Table E.3");
    expect(html).toContain("local policy");
    expect(html).toContain("53c973a");
  });
});

// ============================================================
// 4. Form submission and direct compilation agree
// ============================================================
describe("role decision at onboarding and compilation", () => {
  it("accepts a direct certificate through the form without warnings", () => {
    const result = formResult("wallet-providers", DIRECT);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.warnings).toEqual([]);
  });

  it("accepts a PID issuing CA with a distinct warning rather than an error", () => {
    const result = formResult("pid-providers", ISSUING_CA);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      field: "service[0].certificatePem",
    });
    expect(result.warnings[0]?.message).toContain(
      "possible certification path",
    );
  });

  it("accepts a Wallet issuing CA through the form", () => {
    const result = formResult("wallet-providers", ISSUING_CA);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.warnings).toEqual([]);
  });

  it("rejects wrong usage with a different message from insufficient evidence", () => {
    const wrongUsage = formResult("wallet-providers", WRONG_USAGE);
    const insufficient = formResult("wallet-providers", NO_KEY_USAGE);
    expect(wrongUsage.valid).toBe(false);
    expect(insufficient.valid).toBe(true);
    const error = fieldError(wrongUsage);
    expect(error).toContain("keyEncipherment");
    expect(error).not.toContain("no KeyUsage extension");
    if (!insufficient.valid) return;
    expect(insufficient.warnings[0]?.message).toContain(
      "no KeyUsage extension",
    );
    expect(insufficient.warnings[0]?.message).not.toContain("keyEncipherment");
  });

  it("keeps wrong certificate kind distinct from a wrong role", () => {
    const result = formResult("pid-providers", PRIVATE_KEY);
    expect(result.valid).toBe(false);
    expect(fieldError(result)).toContain("This is a private key");
  });

  it("applies the PID role decision on the direct compile route", () => {
    const compatible = compileForProfile(
      "pid-providers",
      compileInput("pid-providers", DIRECT),
    );
    expect(
      compatible.document.LoTE.TrustedEntitiesList?.[0]
        ?.TrustedEntityServices[0]?.ServiceInformation.ServiceDigitalIdentity
        .X509Certificates?.[0]?.val,
    ).toBe(certificateDerBase64(DIRECT));

    expect(() =>
      compileForProfile(
        "pid-providers",
        compileInput("pid-providers", ISSUING_CA),
      ),
    ).not.toThrow();
    expect(() =>
      compileForProfile(
        "pid-providers",
        compileInput("pid-providers", KEYCERTSIGN_NOT_CA),
      ),
    ).toThrow(/keyCertSign.*BasicConstraints/);
    expect(() =>
      compileForProfile(
        "pid-providers",
        compileInput("pid-providers", WRONG_USAGE),
      ),
    ).toThrow(/keyEncipherment/);
  });

  it("applies the Wallet role decision on the direct compile route", () => {
    expect(() =>
      compileForProfile(
        "wallet-providers",
        compileInput("wallet-providers", ISSUING_CA),
      ),
    ).not.toThrow();
    expect(() =>
      compileForProfile(
        "wallet-providers",
        compileInput("wallet-providers", NO_KEY_USAGE),
      ),
    ).not.toThrow();
    expect(() =>
      compileForProfile(
        "wallet-providers",
        compileInput("wallet-providers", WRONG_USAGE),
      ),
    ).toThrow(/keyEncipherment/);
  });

  it("does not turn a parsed service certificate into the list signer", () => {
    const compiled = compileForProfile(
      "pid-providers",
      compileInput("pid-providers", DIRECT),
    );
    expect(
      compiled.document.LoTE.ListAndSchemeInformation.PointersToOtherLoTE,
    ).toBeUndefined();
  });
});

// ============================================================
// 4. Read-only audit and dry-run remediation
// ============================================================
function affectedRecord(
  family: "pid-providers" | "wallet-providers",
  certificatePem: string,
  targetListKey: string,
) {
  return createApplicationRecord(
    randomUUID(),
    targetListKey,
    {
      entityName: "Test",
      entityStreetAddress: "1 Test Street",
      entityCountry: "IT",
      entityInformationURI: "https://provider.example/info",
      entityEmail: "trust@entity.example",
      entityTelephone: "+39 02 1234567",
      ...(family === "pid-providers" ? { responsibleMemberState: "DK" } : {}),
      services: [
        {
          serviceType: "issuance",
          serviceName: "Issuance",
          certificatePem,
          serviceUniqueIdentifier: "https://provider.example/svc/1",
        },
      ],
    },
    family,
  );
}

describe("read-only certificate role audit", () => {
  it("lists affected PID and Wallet records with fingerprints and a dry-run plan", () => {
    const authoringDir = mkdtempSync(join(tmpdir(), "tlp-role-audit-"));
    const publicationDir = mkdtempSync(join(tmpdir(), "tlp-role-pubs-"));
    try {
      const targetListKey = "eu_test";
      const store = new AuthoringStore({ authoringDir });
      const pid = affectedRecord("pid-providers", ISSUING_CA, targetListKey);
      const wallet = affectedRecord(
        "wallet-providers",
        WRONG_USAGE,
        targetListKey,
      );
      const direct = affectedRecord("wallet-providers", DIRECT, targetListKey);
      store.save(pid);
      store.save(wallet);
      store.save(direct);
      mkdirSync(join(publicationDir, targetListKey, "versions", "3"), {
        recursive: true,
      });
      const before = new Map(
        readdirSync(authoringDir).map((name) => [
          name,
          readFileSync(join(authoringDir, name), "utf-8"),
        ]),
      );

      const report = auditCertificateRoles({ authoringDir, publicationDir });

      expect(report).toMatchObject({
        scannedApplications: 3,
        affectedApplications: 2,
        skippedFiles: 0,
      });
      const pidFinding = report.findings.find(
        (finding) => finding.applicationId === pid.id,
      );
      expect(pidFinding).toMatchObject({
        family: "pid-providers",
        servicePath: "services[0]",
        outcome: "insufficient_evidence",
        certificateFingerprintSha256: fingerprint(ISSUING_CA),
        basicConstraintsCa: true,
        keyUsage: expect.arrayContaining(["keyCertSign"]),
      });
      expect(pidFinding?.message).toContain("possible certification path");
      const walletFinding = report.findings.find(
        (finding) => finding.applicationId === wallet.id,
      );
      expect(walletFinding).toMatchObject({
        outcome: "incompatible",
        certificateFingerprintSha256: fingerprint(WRONG_USAGE),
      });
      expect(
        report.findings.some((finding) => finding.applicationId === direct.id),
      ).toBe(false);
      expect(report.remediation).toHaveLength(2);
      for (const plan of report.remediation) {
        expect(plan).toMatchObject({
          targetListKey,
          currentSequence: 3,
          proposedSequence: 4,
        });
        expect(plan.steps.join(" ")).toContain("fresh Compact JAdES signature");
        expect(plan.steps.join(" ")).toContain("immutable");
      }

      const rendered = renderCertificateRoleAudit(report);
      expect(rendered).toContain(fingerprint(ISSUING_CA));
      expect(rendered).toContain("services[0]");
      expect(rendered).toContain("Read-only");

      const after = new Map(
        readdirSync(authoringDir).map((name) => [
          name,
          readFileSync(join(authoringDir, name), "utf-8"),
        ]),
      );
      expect(after).toEqual(before);
      expect(readdirSync(publicationDir)).toEqual([targetListKey]);
    } finally {
      rmSync(authoringDir, { recursive: true, force: true });
      rmSync(publicationDir, { recursive: true, force: true });
    }
  });

  it("does not propose approve-and-publish for a closed record state", () => {
    const authoringDir = mkdtempSync(join(tmpdir(), "tlp-role-states-"));
    const publicationDir = mkdtempSync(join(tmpdir(), "tlp-role-states-pubs-"));
    try {
      const targetListKey = "eu_test";
      const store = new AuthoringStore({ authoringDir });
      mkdirSync(join(publicationDir, targetListKey, "versions", "3"), {
        recursive: true,
      });
      const pending = affectedRecord(
        "pid-providers",
        ISSUING_CA,
        targetListKey,
      );
      const rejected = {
        ...affectedRecord("wallet-providers", WRONG_USAGE, targetListKey),
        state: "rejected" as const,
        rejectedAt: "2026-01-02T00:00:00Z",
        adminNote: "Certificate role does not fit.",
      };
      store.save(pending);
      store.save(rejected);
      /*
        The authoring model forbids withdrawing or removing a PID/Wallet
        application, but the audit reads raw records and must still not invent
        an approval transition for those states.
      */
      for (const state of ["withdrawn", "removed"] as const) {
        const record = {
          ...affectedRecord("wallet-providers", WRONG_USAGE, targetListKey),
          state,
        };
        writeFileSync(
          join(authoringDir, `${record.id}.json`),
          JSON.stringify(record),
        );
      }

      const report = auditCertificateRoles({ authoringDir, publicationDir });
      const pendingPlan = report.remediation.find(
        (plan) => plan.applicationId === pending.id,
      );
      expect(pendingPlan).toMatchObject({
        state: "submitted",
        currentSequence: 3,
        proposedSequence: 4,
      });
      expect(pendingPlan?.steps.join(" ")).toContain(
        "Approve the corrected application",
      );
      expect(pendingPlan?.steps.join(" ")).toContain("fresh Compact JAdES");

      const rejectedPlan = report.remediation.find(
        (plan) => plan.applicationId === rejected.id,
      );
      expect(rejectedPlan).toMatchObject({
        state: "rejected",
        proposedSequence: null,
      });
      expect(rejectedPlan?.steps.join(" ")).toContain(
        "No action: the record is rejected",
      );
      expect(rejectedPlan?.steps.join(" ")).not.toContain(
        "Approve the corrected application",
      );
      for (const state of ["withdrawn", "removed"] as const) {
        const plan = report.remediation.find(
          (candidate) => candidate.state === state,
        );
        expect(plan).toBeDefined();
        expect(plan?.steps.join(" ")).toContain(
          `No action: the record is ${state}`,
        );
        expect(plan?.steps.join(" ")).not.toContain(
          "Approve the corrected application",
        );
      }
      expect(renderCertificateRoleAudit(report)).toContain(
        "no new publication planned",
      );
    } finally {
      rmSync(authoringDir, { recursive: true, force: true });
      rmSync(publicationDir, { recursive: true, force: true });
    }
  });

  it("reports nothing when the authoring store does not exist", () => {
    const root = mkdtempSync(join(tmpdir(), "tlp-role-empty-"));
    try {
      const report = auditCertificateRoles({
        authoringDir: join(root, "missing"),
        publicationDir: join(root, "publications"),
      });
      expect(report).toMatchObject({
        scannedApplications: 0,
        affectedApplications: 0,
        findings: [],
        remediation: [],
      });
      expect(renderCertificateRoleAudit(report)).toContain(
        "No stored PID or Wallet service certificate requires attention.",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
