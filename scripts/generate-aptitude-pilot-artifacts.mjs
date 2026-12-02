/**
 * Generates local APTITUDE PR #135 pilot candidates: one signed LoTE per type
 * plus the PUBLIC-CERTIFICATE-ONLY OJA template. No live endpoint is contacted
 * and nothing is deployed.
 *
 * Build first, then run:
 *   node scripts/generate-aptitude-pilot-artifacts.mjs [--dry-run]
 *
 * Artifact locations come from the environment (see directives/BARIO.md and
 * .env.example); the literals here are the documented defaults.
 */

import { resolve } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { generateAptitudePilotArtifacts } from "../dist/src/core/pilot/generate.js";
import { mintCertificate } from "../dist/src/core/authoring/defects.js";
import { PILOT_PROFILE_REGISTRY } from "../dist/src/core/profiles/aptitude-pr135-1941b7f.js";

const ROOT = resolve(import.meta.dirname, "..");
const fromEnv = (name, fallback) =>
  resolve(ROOT, process.env[name] ?? fallback);

const OUTPUT_DIR = fromEnv(
  "TLP_APTITUDE_PILOT_DIR",
  "./.local-signing/aptitude-pilot",
);
const OJA_PATH = fromEnv(
  "TLP_APTITUDE_OJA_PATH",
  "./.local-signing/aptitude-pilot/oja-template.json",
);
const REPORT_PATH = fromEnv(
  "TLP_APTITUDE_PILOT_REPORT",
  "./.local-signing/aptitude-pilot/pilot-report.json",
);

const families = Object.keys(PILOT_PROFILE_REGISTRY);
const dryRun = process.argv.includes("--dry-run");

if (dryRun) {
  for (const family of families)
    console.log(
      `${family}\t${PILOT_PROFILE_REGISTRY[family].loTEType}\t${PILOT_PROFILE_REGISTRY[family].illustrativeOjaLocation}`,
    );
  process.exit(0);
}

/* A run replaces its own candidate directory; it never merges stale versions. */
rmSync(OUTPUT_DIR, { recursive: true, force: true });
mkdirSync(OUTPUT_DIR, { recursive: true });

const material = {};
for (const family of families) {
  const profile = PILOT_PROFILE_REGISTRY[family];
  const signerOrganisation = `APTITUDE Pilot ${family}`;
  const entityOrganisation = `APTITUDE Entity ${family}`;
  const signer = mintCertificate({
    commonName: `APTITUDE pilot signer (${family})`,
    organisation: signerOrganisation,
    country: "EU",
  });
  const service = mintCertificate({
    commonName: `APTITUDE pilot service (${family})`,
    organisation: entityOrganisation,
    country: "IT",
  });
  if (!signer || !service)
    throw new Error(
      "openssl is required to mint the pilot signing and service certificates.",
    );
  material[family] = {
    keyPem: signer.privateKeyPem,
    certPem: signer.certificatePem,
    serviceCertificatePem: service.certificatePem,
  };
  console.log(`${family}\t${profile.loTEType}`);
}

const clock = process.env.TLP_APTITUDE_PILOT_CLOCK
  ? new Date(process.env.TLP_APTITUDE_PILOT_CLOCK)
  : new Date();
if (Number.isNaN(clock.getTime()))
  throw new Error("TLP_APTITUDE_PILOT_CLOCK is not a valid date-time.");

const report = await generateAptitudePilotArtifacts({
  outputDir: OUTPUT_DIR,
  material,
  reportPath: REPORT_PATH,
  ojaPath: OJA_PATH,
  clock,
});

writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
console.log(
  JSON.stringify(
    {
      status: "ok",
      profile: report.profile,
      sourceRevision: report.sourceRevision,
      publicationDir: report.publicationDir,
      ojaPath: report.ojaPath,
      reportPath: report.reportPath,
      lists: report.lists,
    },
    null,
    2,
  ),
);
