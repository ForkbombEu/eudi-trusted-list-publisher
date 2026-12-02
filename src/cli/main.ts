#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import * as crypto from "node:crypto";
/*
  The CLI imports the modules it uses, not the `core/index.js` barrel.

  The barrel also exports the TS 119 612 engine, which pulls in libxml2-wasm
  and costs about a second of WebAssembly initialisation. The CLI publishes
  JSON LoTE artifacts and never touches XML, so paying that on every
  invocation — including `--help` — would be a startup cost for nothing.
*/
import { compile } from "../core/compile/compile.js";
import {
  validateAuthoring,
  validateEtsiStruct,
} from "../core/validate/validate.js";
import {
  sign,
  serializeCompactJAdES,
  serializeSignedLoTE,
} from "../core/signing/signing.js";
import { verify } from "../core/verification/verification.js";
import { PublicationStore } from "../core/publication/store.js";
import { TrustedListStore } from "../core/publication/tsl-store.js";
import { PublicationReader } from "../core/publication/reader.js";
import { publishSignedLote } from "../core/publication/external-publication.js";
import type { AuthoringInput } from "../core/model/authoring.js";
import type { LoTEDocument } from "../core/model/types.js";
import {
  DEFAULT_INSPECTOR_BASE_URL,
  InspectorClient,
} from "../core/inspector/inspector.js";
import {
  DEFAULT_PUBLICATION_PROFILE,
  getPilotProfile,
  parsePublicationProfileId,
  type PilotProfileFamily,
} from "../core/profiles/aptitude-pr135-1941b7f.js";
import { parseInspectorGatePolicy } from "../core/inspector/publication-gate.js";
import {
  auditCertificateRoles,
  renderCertificateRoleAudit,
} from "../core/authoring/certificate-role-audit.js";
import { PUBLISHER_VERSION } from "../core/version.js";

const ASCII_ART = `
╔══════════════════════════════════════════╗
║     EUDI Trusted List Publisher          ║
║     TS 119 602 JSON  ·  TS 119 612 XML   ║
╚══════════════════════════════════════════╝
`;

const program = new Command();

program
  .name("trusted-list-publisher")
  .description(
    "Trusted List publisher for ETSI TS 119 602 (JSON LoTE, Compact JAdES) and ETSI TS 119 612 (XML Trusted List, XAdES-B-B). The CLI covers the TS 119 602 pipeline and the web server; TS 119 612 lists are authored through the administration GUI or the API.",
  )
  .version(PUBLISHER_VERSION)
  .addHelpText("before", ASCII_ART);

function readJsonFile(path: string): unknown {
  const content = readFileSync(path, "utf-8");
  return JSON.parse(content);
}

function writeOutput(
  data: string,
  outputPath: string | undefined,
  stdout: NodeJS.WriteStream,
): void {
  if (outputPath) {
    const absPath = resolve(outputPath);
    // Ensure parent directory exists
    const parent = dirname(absPath);
    if (!existsSync(parent)) {
      process.stderr.write(
        JSON.stringify({
          status: "error",
          message: `Output directory does not exist: ${parent}`,
        }) + "\n",
      );
      process.exit(1);
    }
    writeFileSync(absPath, data, "utf-8");
  } else {
    stdout.write(data);
    if (!data.endsWith("\n")) stdout.write("\n");
  }
}

function collectOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function exitWithDiagnostic(
  code: number,
  diagnostic: Record<string, unknown>,
): never {
  process.stderr.write(JSON.stringify(diagnostic) + "\n");
  process.exit(code);
}

async function importSigningKey(keyPem: string): Promise<globalThis.CryptoKey> {
  if (keyPem.includes("-----BEGIN")) {
    const privateKey = crypto.createPrivateKey(keyPem);
    const jwk = privateKey.export({ format: "jwk" });
    return crypto.subtle.importKey(
      "jwk",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      jwk as any,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    ) as Promise<globalThis.CryptoKey>;
  }
  const jwk = JSON.parse(keyPem);
  return crypto.subtle.importKey(
    "jwk",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    jwk as any,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  ) as Promise<globalThis.CryptoKey>;
}

program
  .command("compile")
  .description("Compile authoring input into an unsigned deterministic LoTE")
  .requiredOption("-i, --input <path>", "Authoring input JSON file")
  .option("-o, --output <path>", "Output file (default: stdout)")
  .action(async (options) => {
    try {
      const input = readJsonFile(options.input) as AuthoringInput;
      const authoringResult = await validateAuthoring(input);
      if (!authoringResult.valid) {
        exitWithDiagnostic(2, {
          status: "error",
          phase: "authoring-validation",
          findings: authoringResult.findings,
        });
      }

      const result = compile(input);
      const etsiResult = await validateEtsiStruct(result.document);
      if (!etsiResult.valid) {
        exitWithDiagnostic(3, {
          status: "error",
          phase: "etsi-validation",
          findings: etsiResult.findings,
        });
      }

      const output = JSON.stringify(result.document, null, 2);
      writeOutput(output, options.output, process.stdout);
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("validate")
  .description("Validate authoring input or ETSI LoTE structure")
  .requiredOption("-i, --input <path>", "Input JSON file to validate")
  .option("--authoring", "Validate as authoring input (default)")
  .option("--etsi", "Validate as ETSI LoTE structure")
  .action(async (options) => {
    try {
      const data = readJsonFile(options.input);

      if (options.etsi) {
        const result = await validateEtsiStruct(data);
        const diag = {
          status: result.valid ? "ok" : "error",
          phase: "etsi-validation",
          findings: result.findings,
        };
        process.stderr.write(JSON.stringify(diag) + "\n");
        if (!result.valid) process.exit(3);
        process.stdout.write(JSON.stringify({ valid: true }) + "\n");
      } else {
        const result = await validateAuthoring(data);
        const diag = {
          status: result.valid ? "ok" : "error",
          phase: "authoring-validation",
          findings: result.findings,
        };
        process.stderr.write(JSON.stringify(diag) + "\n");
        if (!result.valid) process.exit(2);
        process.stdout.write(JSON.stringify({ valid: true }) + "\n");
      }
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("sign")
  .description("Sign a compiled LoTE with JAdES Compact Baseline B")
  .requiredOption("-i, --input <path>", "Compiled LoTE JSON file")
  .option("-k, --key-file <path>", "Private key file (PEM JWK or PKCS#8)")
  .option("-c, --cert-file <path>", "Signing certificate PEM file")
  .option("-o, --output <path>", "Output file (default: stdout)")
  .option(
    "--format <format>",
    "Output format: compact (default) or detached",
    "compact",
  )
  .option(
    "--publication-profile <id>",
    "Publication profile: etsi-ts119602-v1.1.1 (default) or aptitude-pr135-1941b7f",
    process.env["TLP_PUBLICATION_PROFILE"] ?? DEFAULT_PUBLICATION_PROFILE,
  )
  .action(async (options) => {
    try {
      const publicationProfile = parsePublicationProfileId(
        String(options.publicationProfile),
      );
      if (publicationProfile === undefined)
        exitWithDiagnostic(1, {
          status: "error",
          message: "Unknown publication profile.",
        });
      const document = readJsonFile(options.input) as LoTEDocument;

      let keyPem: string;
      if (options.keyFile) {
        keyPem = readFileSync(options.keyFile, "utf-8");
      } else if (process.env["TLP_SIGNING_KEY"]) {
        keyPem = process.env["TLP_SIGNING_KEY"];
      } else {
        exitWithDiagnostic(4, {
          status: "error",
          message:
            "No signing key provided. Use --key-file or TLP_SIGNING_KEY env var.",
        });
      }

      let certPem: string;
      if (options.certFile) {
        certPem = readFileSync(options.certFile, "utf-8");
      } else if (process.env["TLP_SIGNING_CERT"]) {
        certPem = process.env["TLP_SIGNING_CERT"];
      } else {
        exitWithDiagnostic(4, {
          status: "error",
          message:
            "No certificate provided. Use --cert-file or TLP_SIGNING_CERT env var.",
        });
      }

      const key = await importSigningKey(keyPem);
      const signed = await sign({
        document,
        key,
        certificatePem: certPem,
        profile: publicationProfile,
      });

      let output: string;
      if (options.format === "detached") {
        output = await serializeSignedLoTE(signed);
      } else {
        output = serializeCompactJAdES(signed);
      }

      writeOutput(output, options.output, process.stdout);
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("verify")
  .description("Verify a signed LoTE")
  .requiredOption(
    "-i, --input <path>",
    "Signed LoTE file (compact JWS or detached format)",
  )
  .option("-c, --cert-file <path>", "Trusted certificate PEM file")
  .action(async (options) => {
    try {
      const content = readFileSync(options.input, "utf-8").trim();
      let compactJws: string;

      if (content.startsWith("{")) {
        const obj = JSON.parse(content);
        if (obj.signature?.protected && obj.signature?.signature) {
          const payloadB64 = Buffer.from(
            JSON.stringify({ LoTE: obj.LoTE }),
          ).toString("base64url");
          compactJws = `${obj.signature.protected}.${payloadB64}.${obj.signature.signature}`;
        } else {
          exitWithDiagnostic(1, {
            status: "error",
            message: "Unrecognized JSON format for signed LoTE",
          });
        }
      } else {
        compactJws = content;
      }

      let certPem: string | undefined;
      if (options.certFile) {
        certPem = readFileSync(options.certFile, "utf-8");
      } else if (process.env["TLP_SIGNING_CERT"]) {
        certPem = process.env["TLP_SIGNING_CERT"];
      }

      const result = await verify({ compactJws, certificatePem: certPem });

      process.stderr.write(
        JSON.stringify({
          status: result.valid ? "ok" : "error",
          findings: result.findings,
        }) + "\n",
      );

      const output = {
        valid: result.valid,
        findings: result.findings,
      };
      process.stdout.write(JSON.stringify(output, null, 2) + "\n");

      if (!result.valid) process.exit(5);
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("publish")
  .description(
    "Publish a signed LoTE to the immutable publication store. Runs the local signature, ETSI schema and artifact preflight first: every TS 119 602 base and Annex profile rule whose values are in the signed document, freshness against the current time, and the store's current sequence. A locally invalid artifact is refused whatever the Inspector gate setting. The output lists the preflight rows checked and those left unchecked; a local pass is not ETSI conformance or external trust.",
  )
  .requiredOption("-i, --input <path>", "Compact JAdES signed LoTE file")
  .requiredOption("-c, --cert-file <path>", "Expected signer certificate PEM")
  .option(
    "--publication-dir <path>",
    "Publication root directory",
    process.env["TLP_PUBLICATION_DIR"] ?? "./publications",
  )
  .option(
    "--inspector-url <url>",
    "Trust Inspector base URL. Empty disables the integration: no published artifact leaves this process.",
    process.env["TLP_INSPECTOR_URL"] ?? DEFAULT_INSPECTOR_BASE_URL,
  )
  .option(
    "--inspector-gate <mode>",
    "Pre-commit Inspector gate for ordinary publications: off | block-on-fail",
    process.env["TLP_INSPECTOR_GATE"] ?? "off",
  )
  .option(
    "--inspector-gate-unavailable <policy>",
    "When the gate is on, whether an unavailable Inspector blocks: allow | block",
    process.env["TLP_INSPECTOR_GATE_UNAVAILABLE"] ?? "allow",
  )
  .option(
    "--inspector-gate-incomplete <policy>",
    "When the gate is on, whether an incomplete assessment blocks: allow | block",
    process.env["TLP_INSPECTOR_GATE_INCOMPLETE"] ?? "allow",
  )
  .option(
    "--publication-profile <id>",
    "Publication profile: etsi-ts119602-v1.1.1 (default) or aptitude-pr135-1941b7f",
    process.env["TLP_PUBLICATION_PROFILE"] ?? DEFAULT_PUBLICATION_PROFILE,
  )
  .option(
    "--pilot-family <family>",
    "APTITUDE pilot LoTE type: pid-providers | wallet-providers | wrpac-providers | wrprc-providers | pub-eaa-providers | registrars | aptitude-eaa-providers",
  )
  .option(
    "--pilot-signer-cert <path>",
    "A public certificate in the type-specific OJA signer set (repeatable)",
    collectOption,
    [] as string[],
  )
  .option(
    "--oja-publication-uri <uri>",
    "Configured OJA publication URI for this pilot type",
  )
  .action(async (options) => {
    let inspectorGate;
    try {
      inspectorGate = parseInspectorGatePolicy(
        String(options.inspectorGate),
        String(options.inspectorGateUnavailable),
        String(options.inspectorGateIncomplete),
      );
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message:
          e instanceof Error ? e.message : "Invalid Inspector gate policy",
      });
    }

    try {
      const content = readFileSync(options.input, "utf-8").trim();
      const certPem = readFileSync(options.certFile, "utf-8");
      const inspectorUrl = String(options.inspectorUrl ?? "").trim();
      const publicationProfile = parsePublicationProfileId(
        String(options.publicationProfile),
      );
      if (publicationProfile === undefined)
        exitWithDiagnostic(1, {
          status: "error",
          message: "Unknown publication profile.",
        });
      let pilotFamily: PilotProfileFamily | undefined;
      const pilotFamilyOption = String(options.pilotFamily ?? "").trim();
      if (pilotFamilyOption !== "") {
        getPilotProfile(pilotFamilyOption);
        pilotFamily = pilotFamilyOption as PilotProfileFamily;
      }
      const pilotSignerCertificates: string[] = (
        options.pilotSignerCert as string[]
      ).map((path) => readFileSync(path, "utf-8"));
      if (
        publicationProfile !== DEFAULT_PUBLICATION_PROFILE &&
        pilotSignerCertificates.length === 0
      )
        exitWithDiagnostic(1, {
          status: "error",
          message:
            "An Aptitude pilot publication requires at least one --pilot-signer-cert from the type-specific OJA set.",
        });

      const result = await publishSignedLote({
        compactJws: content,
        certificatePem: certPem,
        ...(publicationProfile !== DEFAULT_PUBLICATION_PROFILE
          ? { publicationProfile }
          : {}),
        ...(pilotFamily !== undefined ? { pilotFamily } : {}),
        ...(pilotSignerCertificates.length > 0
          ? { pilotSignerCertificates }
          : {}),
        ...(options.ojaPublicationUri
          ? { ojaPublicationUri: String(options.ojaPublicationUri) }
          : {}),
        publicationStore: new PublicationStore({
          publicationDir: options.publicationDir,
        }),
        inspectorClient: inspectorUrl
          ? new InspectorClient({ baseUrl: inspectorUrl })
          : null,
        inspectorGate,
      });

      if (!result.success) {
        exitWithDiagnostic(6, {
          status: "error",
          code: result.code,
          message: result.error,
          ...(result.findings ? { findings: result.findings } : {}),
          ...(result.inspector ? { inspector: result.inspector } : {}),
        });
      }

      const published = result.publication;
      const diagnostic = {
        status: "published",
        listKey: published.listKey,
        sequenceNumber: published.sequenceNumber,
        signatureValid: published.manifest.signatureValid,
        etsiSchemaValid: published.manifest.etsiSchemaValid,
        signerTrustStatus: published.manifest.signerTrustStatus,
        compactJadesSha256: published.manifest.compactJadesSha256,
        signingCertificateSha256: published.manifest.signingCertificateSha256,
        inspectorStatus: result.inspector.summary.status,
        publicationProfile: result.publicationProfile,
        localPreflight: result.preflight,
        strictDeviations: result.strictDeviations,
        ...(result.indexWarning ? { indexWarning: result.indexWarning } : {}),
        ...(result.warning ? { warning: result.warning } : {}),
      };
      process.stderr.write(JSON.stringify(diagnostic) + "\n");
      process.stdout.write(
        JSON.stringify(
          {
            status: "ok",
            listKey: published.listKey,
            sequenceNumber: published.sequenceNumber,
            signatureValid: published.manifest.signatureValid,
            etsiSchemaValid: published.manifest.etsiSchemaValid,
            signerTrustStatus: published.manifest.signerTrustStatus,
            inspectorStatus: result.inspector.summary.status,
            localPreflight: {
              status: "passed",
              checked: result.preflight.checked,
              notChecked: result.preflight.notChecked,
            },
            ...(result.warning ? { warning: result.warning } : {}),
          },
          null,
          2,
        ) + "\n",
      );
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("audit-certificate-roles")
  .description(
    "Read-only audit of stored PID and Wallet service-certificate roles, with a dry-run remediation plan. Never edits records, publications, sequence numbers or signatures.",
  )
  .option(
    "--authoring-dir <path>",
    "Authoring store directory",
    process.env["AUTHORING_DIR"] ?? "./authoring",
  )
  .option(
    "--publication-dir <path>",
    "Publication root directory, read only to find the current sequence",
    process.env["TLP_PUBLICATION_DIR"] ?? "./publications",
  )
  .option("--json", "Print the audit report as JSON")
  .action((options) => {
    try {
      const report = auditCertificateRoles({
        authoringDir: String(options.authoringDir),
        publicationDir: String(options.publicationDir),
      });
      process.stdout.write(
        options.json
          ? `${JSON.stringify(report, null, 2)}\n`
          : renderCertificateRoleAudit(report),
      );
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("reassess")
  .description(
    "Submit a published version's stored, integrity-checked artifact to the Trust Inspector again and replace its inspector.json (and the Inspector comparison of a broken fixture's fixture.json). Works for TS 119 602 and TS 119 612 lists. The published artifacts, manifest and sequence never change. An Inspector that cannot be reached leaves the previous evaluation in place. Exit code 7 when any requested version was not re-assessed.",
  )
  .requiredOption("-l, --list-key <key>", "List key of the published list")
  .option("-s, --sequence <n>", "Version to re-assess (default: the latest)")
  .option("--all", "Re-assess every published version of the list")
  .option(
    "--publication-dir <path>",
    "Publication root directory",
    process.env["TLP_PUBLICATION_DIR"] ?? "./publications",
  )
  .option(
    "--inspector-url <url>",
    "Trust Inspector base URL. Empty disables the integration, so nothing is re-assessed.",
    process.env["TLP_INSPECTOR_URL"] ?? DEFAULT_INSPECTOR_BASE_URL,
  )
  .action(async (options) => {
    const listKey = String(options.listKey);
    if (options.sequence !== undefined && options.all)
      exitWithDiagnostic(1, {
        status: "error",
        message: "--sequence and --all are mutually exclusive.",
      });
    if (
      options.sequence !== undefined &&
      !/^[1-9][0-9]*$/.test(String(options.sequence))
    )
      exitWithDiagnostic(1, {
        status: "error",
        message: "--sequence must be a positive integer.",
      });

    try {
      /*
        Loaded here rather than at the top: re-assessing an XML version goes
        through the TS 119 612 engine, whose WebAssembly start-up every other
        command would otherwise pay.
      */
      const { reassessPublishedVersion } =
        await import("../core/publication/inspector-reassessment.js");
      const publicationDir = String(options.publicationDir);
      const publicationStore = new PublicationStore({ publicationDir });
      const trustedListStore = new TrustedListStore({ publicationDir });
      const inspectorUrl = String(options.inspectorUrl ?? "").trim();
      const inspectorClient = inspectorUrl
        ? new InspectorClient({ baseUrl: inspectorUrl })
        : null;

      let sequences: number[];
      if (options.sequence !== undefined) {
        sequences = [parseInt(String(options.sequence), 10)];
      } else {
        const versions = await new PublicationReader(
          publicationStore,
          trustedListStore,
        ).versions(listKey);
        if (versions.length === 0)
          exitWithDiagnostic(7, {
            status: "error",
            code: "VERSION_NOT_FOUND",
            message: `No published version of '${listKey}' was found.`,
          });
        sequences = options.all
          ? versions.map((version) => version.sequenceNumber)
          : [versions[versions.length - 1]!.sequenceNumber];
      }

      const results: Record<string, unknown>[] = [];
      let failed = false;
      for (const sequenceNumber of sequences) {
        const result = await reassessPublishedVersion({
          publicationStore,
          trustedListStore,
          inspectorClient,
          listKey,
          sequenceNumber,
        });
        if (result.success) {
          const summary = result.evaluation.summary;
          results.push({
            sequenceNumber,
            status: "reassessed",
            inspectorStatus: summary.status,
            assessment: summary.assessment?.overall,
            evaluatedAt: summary.evaluatedAt,
            ...(result.warning ? { warning: result.warning } : {}),
          });
        } else {
          failed = true;
          results.push({
            sequenceNumber,
            status: "not_reassessed",
            code: result.code,
            message: result.error,
          });
          process.stderr.write(
            JSON.stringify({
              status: "error",
              listKey,
              sequenceNumber,
              code: result.code,
              message: result.error,
            }) + "\n",
          );
        }
      }
      process.stdout.write(
        JSON.stringify(
          { status: failed ? "error" : "ok", listKey, results },
          null,
          2,
        ) + "\n",
      );
      if (failed) process.exit(7);
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message: e instanceof Error ? e.message : "Unknown error",
      });
    }
  });

program
  .command("serve")
  .description("Start the read-only publication web server")
  .option(
    "--publication-dir <path>",
    "Publication root directory",
    process.env["TLP_PUBLICATION_DIR"] ?? "./publications",
  )
  .option(
    "--host <host>",
    "Bind address",
    process.env["TLP_HOST"] ?? "127.0.0.1",
  )
  .option("--port <port>", "Bind port", process.env["TLP_PORT"] ?? "8080")
  .option(
    "--inspector-url <url>",
    "Trust Inspector base URL. Empty disables the integration: no published artifact leaves this process.",
    process.env["TLP_INSPECTOR_URL"] ?? DEFAULT_INSPECTOR_BASE_URL,
  )
  .option(
    "--inspector-gate <mode>",
    "Pre-commit Inspector gate for ordinary publications: off | block-on-fail",
    process.env["TLP_INSPECTOR_GATE"] ?? "off",
  )
  .option(
    "--inspector-gate-unavailable <policy>",
    "When the gate is on, whether an unavailable Inspector blocks: allow | block",
    process.env["TLP_INSPECTOR_GATE_UNAVAILABLE"] ?? "allow",
  )
  .option(
    "--inspector-gate-incomplete <policy>",
    "When the gate is on, whether an incomplete assessment blocks: allow | block",
    process.env["TLP_INSPECTOR_GATE_INCOMPLETE"] ?? "allow",
  )
  .option(
    "--data-collection-gui",
    "Enable the data-collection/administration GUI",
    process.env["DATA_COLLECTION_GUI"] === "true",
  )
  .option(
    "--authoring-dir <path>",
    "Authoring store directory",
    process.env["AUTHORING_DIR"] ?? "./authoring",
  )
  .option(
    "--admin-token <token>",
    "Administrator access token",
    process.env["TLP_ADMIN_TOKEN"] ?? "",
  )
  .option(
    "--admin-user <user>",
    "Administrator sign-in username (enables the /admin login form)",
    process.env["ADMIN_USER"] ?? "",
  )
  .option(
    "--admin-password <password>",
    "Administrator sign-in password (enables the /admin login form)",
    process.env["ADMIN_PASSWORD"] ?? "",
  )
  .option(
    "--signing-config <path>",
    "Signing configuration file",
    process.env["TLP_SIGNING_CONFIG"] ?? "",
  )
  .option(
    "--certificates-dir <path>",
    "Directory for signing material generated by the administration UI",
    process.env["TLP_CERTIFICATES_DIR"] ?? "",
  )
  .action(async (options) => {
    const { createWebServer } = await import("../web/server.js");

    const host = String(options.host);
    const port = parseInt(String(options.port), 10);

    if (host.includes("://") || host.includes("/")) {
      exitWithDiagnostic(1, {
        status: "error",
        message: `Invalid host: "${host}". Must be an IP or hostname without protocol/path.`,
      });
    }
    if (isNaN(port) || port < 1 || port > 65535) {
      exitWithDiagnostic(1, {
        status: "error",
        message: `Invalid port: "${options.port}". Must be a number between 1 and 65535.`,
      });
    }

    let inspectorGate;
    try {
      inspectorGate = parseInspectorGatePolicy(
        String(options.inspectorGate),
        String(options.inspectorGateUnavailable),
        String(options.inspectorGateIncomplete),
      );
    } catch (e) {
      exitWithDiagnostic(1, {
        status: "error",
        message:
          e instanceof Error ? e.message : "Invalid Inspector gate policy",
      });
    }

    const guiEnabled = options.dataCollectionGui === true;

    const server = createWebServer({
      publicationDir: options.publicationDir,
      host,
      port,
      dataCollectionGui: guiEnabled,
      authoringDir: guiEnabled ? options.authoringDir : undefined,
      adminToken: guiEnabled ? options.adminToken : undefined,
      adminUser: guiEnabled ? options.adminUser : undefined,
      adminPassword: guiEnabled ? options.adminPassword : undefined,
      signingConfigPath: guiEnabled ? options.signingConfig : undefined,
      certificatesDir: guiEnabled ? options.certificatesDir : undefined,
      inspectorBaseUrl: String(options.inspectorUrl ?? ""),
      inspectorGate,
    });

    server.listen(port, host, () => {
      const addr = server.address();
      const bindAddr =
        typeof addr === "object" && addr
          ? `${addr.address}:${addr.port}`
          : `${host}:${port}`;
      process.stderr.write(
        JSON.stringify({ status: "listening", address: bindAddr }) + "\n",
      );
    });

    const shutdown = () => {
      process.stderr.write(JSON.stringify({ status: "shutting_down" }) + "\n");
      server.close(() => {
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program.parse();
