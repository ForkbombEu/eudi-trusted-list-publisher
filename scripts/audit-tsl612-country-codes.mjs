#!/usr/bin/env node
/**
 * Read-only country-code audit for TS 119 612 Trusted Lists.
 *
 * Inputs are local XML files, HTTP(S) URLs, or a publication store directory.
 * Nothing here writes to a publication store, and nothing is published live.
 *
 *   node scripts/audit-tsl612-country-codes.mjs list.xml https://example/tl.xml
 *   node scripts/audit-tsl612-country-codes.mjs --store "$TLP_PUBLICATION_DIR"
 *   node scripts/audit-tsl612-country-codes.mjs --write-candidates list.xml
 *
 * Artifact locations come from the environment, per directives/BARIO.md:
 *   TLP_TSL_COUNTRY_AUDIT_DIR  where successor candidates are written
 *                              (default ./.local-signing/tsl612-country-audit,
 *                              which is gitignored)
 *
 * A candidate is signed with disposable test material minted for this run. Its
 * private key is never written. No production key or publication is touched.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  auditTrustedListCountryCodes,
  buildSuccessorInput,
} from "../dist/src/core/tsl612/country-audit.js";
import { readTrustedList } from "../dist/src/core/tsl612/read.js";
import {
  prepareTrustedListPublication,
  preflightTrustedListCountryCodes,
} from "../dist/src/core/tsl612/publish.js";
import { verifyTrustedList } from "../dist/src/core/tsl612/sign.js";
import { TrustedListStore } from "../dist/src/core/publication/tsl-store.js";
import { PublicationStore } from "../dist/src/core/publication/store.js";
import { mintCertificate } from "../dist/src/core/authoring/defects.js";
import {
  SVCTYPE_EAA,
  SVCTYPE_QEAA,
} from "../dist/src/core/tsl612/constants.js";

const candidateRoot = resolve(
  process.env.TLP_TSL_COUNTRY_AUDIT_DIR ??
    "./.local-signing/tsl612-country-audit",
);

function usage() {
  console.error(
    "usage: audit-tsl612-country-codes.mjs [--store <publicationDir>] [--write-candidates] <file-or-url>...",
  );
  process.exit(2);
}

const inputs = [];
let storeDir = null;
let writeCandidates = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--store") {
    storeDir = args[index + 1] ?? usage();
    index += 1;
  } else if (arg === "--write-candidates") {
    writeCandidates = true;
  } else if (arg.startsWith("--")) {
    console.error(`Unknown option: ${arg}`);
    usage();
  } else {
    inputs.push(arg);
  }
}
if (inputs.length === 0 && storeDir === null) usage();

async function readInput(source) {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, {
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return { source, xml: await response.text() };
  }
  const path = resolve(source);
  return { source: path, xml: readFileSync(path, "utf-8") };
}

function familyOf(input) {
  const services = (input.providers ?? []).flatMap(
    (provider) => provider.services,
  );
  const types = new Set(
    services.map((service) => service.serviceTypeIdentifier),
  );
  if (types.has(SVCTYPE_QEAA) && !types.has(SVCTYPE_EAA))
    return "qeaa-providers";
  return "eaa-providers";
}

function writeCandidate(report, loaded) {
  if (report.findings.length === 0) return null;
  if (report.successor === null || !report.successor.repairable)
    return {
      written: false,
      reason:
        "At least one finding has no unambiguous replacement, so no candidate was built.",
    };

  const now = new Date();
  const input = readTrustedList(loaded.xml);
  const successor = buildSuccessorInput(input, report.findings, { now });
  if (successor === null)
    return { written: false, reason: "No unambiguous successor input." };

  const scheme = successor.input.schemeInformation;
  const material = mintCertificate({
    commonName: "TSL country-code successor candidate (test)",
    organisation: scheme.schemeOperatorName,
    country: scheme.schemeTerritory,
    trustedListProfile: true,
  });
  if (material === null)
    return {
      written: false,
      reason:
        "openssl is not available, so disposable test signing material could not be minted.",
    };

  const family = familyOf(successor.input);
  const listKey = report.listKey ?? "audited-list";
  const candidateDir = join(
    candidateRoot,
    listKey,
    `sequence-${successor.sequenceNumber}`,
  );
  /* `prepareTrustedListPublication` never writes; the store is only a required
     option. The candidate store is never committed. */
  const unusedStore = new TrustedListStore({
    publicationDir: join(candidateDir, ".unused-publication-store"),
  });

  let prepared;
  const preflight = { passed: false, message: "" };
  try {
    preflightTrustedListCountryCodes(successor.input);
    preflight.passed = true;
    prepared = prepareTrustedListPublication({
      store: unusedStore,
      listKey,
      family,
      input: successor.input,
      privateKeyPem: material.privateKeyPem,
      certificatePem: material.certificatePem,
      publishedAt: now,
      signingTime: now,
      allowedServiceProfiles: [family],
    });
  } catch (error) {
    return {
      written: false,
      reason: error instanceof Error ? error.message : String(error),
      preflight,
    };
  }

  const verification = verifyTrustedList(prepared.xml);
  mkdirSync(candidateDir, { recursive: true });
  writeFileSync(join(candidateDir, "trusted-list.xml"), prepared.xml, "utf-8");
  writeFileSync(
    join(candidateDir, "trusted-list.sha2"),
    `${prepared.manifest.trustedListXmlSha256}\n`,
    "utf-8",
  );
  writeFileSync(
    join(candidateDir, "manifest.json"),
    `${JSON.stringify(prepared.manifest, null, 2)}\n`,
    "utf-8",
  );
  writeFileSync(
    join(candidateDir, "signing-certificate.pem"),
    material.certificatePem,
    "utf-8",
  );
  const plan = {
    note: "Inspectable successor candidate only. It is signed with disposable test material and must never be published as a production version.",
    source: report.source,
    originalSha256: report.sha256,
    listKey,
    currentSequence: report.successor.currentSequence,
    proposedSequence: successor.sequenceNumber,
    classification: report.classification,
    replacements: successor.replacements,
    preserved: [
      "list key",
      "application identity",
      "all StatusStartingTime values",
      "all Scheme Operator and TSP postal addresses other than the replaced CountryName values",
    ],
    candidate: {
      directory: candidateDir,
      xml: join(candidateDir, "trusted-list.xml"),
      sha256: prepared.manifest.trustedListXmlSha256,
      containsCountryNameIT: prepared.xml.includes(
        "<CountryName>IT</CountryName>",
      ),
      preflightPassed: preflight.passed,
      schemaValid: verification.schema.valid,
      signatureValid: verification.signature.valid,
      signingMaterial: "disposable test key/certificate minted in memory",
    },
    successorSteps: report.successor.steps,
  };
  writeFileSync(
    join(candidateDir, "successor-plan.json"),
    `${JSON.stringify(plan, null, 2)}\n`,
    "utf-8",
  );
  return plan.candidate;
}

async function main() {
  const reports = [];
  for (const source of inputs) {
    try {
      const loaded = await readInput(source);
      const report = auditTrustedListCountryCodes({
        source: loaded.source,
        xml: loaded.xml,
        classification: "ordinary",
        classificationBasis:
          "No fixture metadata accompanies this file or URL; it is audited as an ordinary publication.",
      });
      reports.push({
        ...report,
        ...(writeCandidates
          ? { candidate: writeCandidate(report, loaded) }
          : {}),
      });
    } catch (error) {
      reports.push({
        source,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (storeDir !== null) {
    const root = resolve(storeDir);
    const json = new PublicationStore({ publicationDir: root });
    const xml = new TrustedListStore({ publicationDir: root });
    for (const listKey of json.listKeys()) {
      if (!xml.isTrustedList(listKey)) continue;
      const latest = xml.loadLatest(listKey);
      if (latest === null) {
        reports.push({
          source: `${root}#${listKey}`,
          listKey,
          error: "The store has no readable latest version.",
        });
        continue;
      }
      const fixture = latest.artifacts.manifest.fixture;
      const classification =
        fixture === undefined
          ? "ordinary"
          : fixture.fixtureMode === "healthy"
            ? "healthy-fixture"
            : "intentionally-broken";
      const report = auditTrustedListCountryCodes({
        source: `${root}#${listKey}@${latest.sequenceNumber}`,
        xml: latest.artifacts.xml,
        listKey,
        sequenceNumber: latest.sequenceNumber,
        sha256: latest.artifacts.manifest.trustedListXmlSha256,
        classification,
        classificationBasis:
          fixture === undefined
            ? "The store manifest records no fixture metadata."
            : `The store manifest records fixtureMode '${fixture.fixtureMode}'.`,
      });
      reports.push({
        ...report,
        ...(writeCandidates
          ? {
              candidate: writeCandidate(report, {
                xml: latest.artifacts.xml,
              }),
            }
          : {}),
      });
    }
  }

  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
}

await main();
