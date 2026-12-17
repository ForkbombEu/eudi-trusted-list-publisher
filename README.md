# EUDI Trusted List Publisher

## Introduction

This is a tool for **testing and debugging how EUDI components behave against
Trusted Lists** — healthy ones and intentionally broken ones.

It publishes controlled fixtures for interoperability, integration and negative
testing. You point a wallet, an issuer, a verifier or a relying-party runtime at
a list this publisher serves, and you find out what that runtime does: with a
conformant list, and with a list that violates one specific clause and nothing
else.

It supports the Trusted List families and artifact formats the repository
actually implements, across two ETSI standards:

| Family                   | Standard                 | Artifact         | Signature                 |
| ------------------------ | ------------------------ | ---------------- | ------------------------- |
| PID Providers            | ETSI TS 119 602, Annex D | JSON LoTE        | JAdES Baseline B, Compact |
| Wallet Providers         | ETSI TS 119 602, Annex E | JSON LoTE        | JAdES Baseline B, Compact |
| WRPAC Providers          | ETSI TS 119 602, Annex F | JSON LoTE        | JAdES Baseline B, Compact |
| WRPRC Providers          | ETSI TS 119 602, Annex G | JSON LoTE        | JAdES Baseline B, Compact |
| Pub-EAA Providers        | ETSI TS 119 602, Annex H | JSON LoTE        | JAdES Baseline B, Compact |
| Registrars and Registers | ETSI TS 119 602, Annex I | JSON LoTE        | JAdES Baseline B, Compact |
| EAA Providers            | ETSI TS 119 612          | XML Trusted List | XAdES-B-B, enveloped      |
| QEAA Providers           | ETSI TS 119 612          | XML Trusted List | XAdES-B-B, enveloped      |

Every family in that table has a working onboarding form, publication path and
artifact download. Nothing else is listed.

**JAdES signs the TS 119 602 JSON publications. XAdES signs the TS 119 612 XML
Trusted Lists.** The two are not interchangeable, and the tool never mixes them.

For a TS 119 602 list the signed publication is the **Compact JAdES** artifact:
three base64url segments, `protected.payload.signature`, whose nonempty payload
is the UTF-8 JSON LoTE. It is served as `application/jose` at
`/lists/<key>/latest/lote.jades` and at the immutable version's `/signature`
endpoint. The `lote.json` download is the decoded LoTE JSON: it is the document
the signature covers, but it is unsigned on its own, so signature validation
must use the Compact JAdES artifact.

TS 119 602 defines JSON and XML bindings in its general data model, but its
profile annexes constrain them. Annexes D, E, F, G and I require the
scheme-explicit JSON binding and a Compact JAdES Baseline B signature. Annex H
(Pub-EAA) permits either that JSON binding or an XML binding signed with an
enveloped XAdES Baseline B signature. **This publisher publishes every
TS 119 602 profile as JSON with Compact JAdES, Annex H included**, and produces
no XML rendition for any of them. The XML/XAdES artifacts it publishes are the
separate TS 119 612 Trusted Lists.

EAA and QEAA are TS 119 612 _service profiles_, not lists of their own: one XML
Trusted List may accept EAA services, QEAA services, or both. Pub-EAA (Annex H)
is a different thing again — a TS 119 602 JSON list of _publicly issued_
attestation providers.

### Registrars and Registers (Annex I)

A **Registrar** is the trusted entity mandated by a responsible Member State;
it is published with its official name, address, contacts, policy URL and
mandatory Registrar role URI. A **Register** is a service operated by that
Registrar, published with its external `ServiceSupplyPoint` and data-signing
certificate. They are not WRPAC or WRPRC providers: WRPAC and WRPRC publish
relying-party attestations and certificates, while an Annex I Register exposes
an external registration-data service.

Create **Registrars and Registers** in the catalogue with scheme territory
`EU`; the publisher derives the list information and previous-versions URIs.
Submit a Registrar at `/onboarding/registrar`, add one or more Registers, then
approve and publish it in Administration. When its mandate ends, choose
**Remove Registrar** to publish a cumulative successor without it; prior
versions remain immutable. Retrieve the decoded JSON LoTE, the signed Compact
JAdES artifact and publication metadata through the existing list/version API.

The publisher does not implement Registrar or Register services, Wallet Relying
Party registrations, WRPAC/WRPRC issuance, registration databases, Register
APIs, or IAM Proxy Italia integration.

### What this is not

- **Not a production-ready trust infrastructure.**
- **Not an accredited or legally authoritative Trusted List publisher.** Nothing
  it publishes has legal effect.
- **Not a production-grade certification authority.** Its certificate generator
  produces self-signed test material.
- **Not a replacement** for a Member State supervisory body, a conformity
  assessment body, or qualified trust-service infrastructure.
- Generated Trusted Lists, certificates and signatures are **testing material**
  unless independently configured and governed otherwise.

It does not implement the EC TS02 notification API. It verifies signatures
cryptographically but **evaluates no signer trust**:
`signerTrustStatus` is always `not_evaluated`, and no PKIX path is built.

## Main functionalities

- **Onboard and register components** into healthy and intentionally broken
  Trusted Lists, through one onboarding form per implemented family.
- **Catalogue and inspect** every published list, its current version and its
  immutable earlier versions. `GET /api/v1/lists` returns the same catalogue as
  JSON for both standards, each row naming its `format` and `standard`.
- **View and download artifacts**: decoded JSON LoTE and signed Compact JAdES
  for TS 119 602 lists, signed XML and its `.sha2` digest for TS 119 612 lists.
- **Inspect manifests, hashes and Trust Inspector evaluations** per version.
- **Use documented OpenAPI endpoints**, browsable at `/docs`.
- **Create healthy and intentionally broken lists** from the administration
  interface, for either standard.
- **Review, approve or reject** onboarding applications.
- **Configure automatic acceptance and publication**, globally or per list.
- **Perform lifecycle actions**: EAA deprecation of national recognition, QEAA
  withdrawal of qualified status, and TS 119 602 withdrawal of a notification.
- **Generate deterministic negative fixtures** and compare, per version, what
  the defect catalogue expected to fail against what actually failed — both
  locally and at the Trust Inspector.

### Quick GUI guide

Open `/` for the public catalogue, `/onboarding` to submit a provider to a
compatible list, and `/admin` for authenticated review, publication, settings
and list creation. The Catalogue's header says what the publisher does — its
inputs, signatures and outputs, the standards, formats and interfaces — and
offers **Start an application** (with the GUI enabled) and **Read the API
docs**. In the Catalogue's **Trusted List Family** column, an XML list accepting
both EAA and QEAA displays both family chips with a small gap. The **Trusted
List** column names each list by the same title its page carries — its
published SchemeName, else its list key — as plain text in its family's
colour, so only the family column carries a filled chip.
Each Trusted List has one page, `/lists/<key>`, titled by its published
SchemeName (for example `EU:Wallet Providers`) with the list key beneath it.
Under the download button, one line names the version shown — with a version
picker when there is more than one, the latest by default — and its issue and
next-update times. Trust Inspector comes first, then Entities & Services,
Details and Downloads. The Trust Inspector section separates the local-check outcome from the
completeness of the assessment in its verdict pill: **Pass** requires a final
`conformant` verdict, a list with no local failure but an inconclusive or
not-checked assessment reads **No local failures**, and **Unavailable** means no
verdict was reached. Beside the pill, one line links the Inspector that assessed
the version and says when it was last checked; only failures and errors are
listed below it. An
administrator signed in to
`/admin` also sees a **Re-assess** button beside the Trust Inspector title when an
Inspector is configured: it submits that version's published artifact to the
Inspector again and replaces the stored evaluation, so a verdict reached by an
older Inspector can be refreshed. The published version itself never changes,
and an Inspector that cannot be reached leaves the previous evaluation in place
with the reason shown above it. Every
version keeps its permanent URL `/lists/<key>/versions/<n>`. The family chips
appear on the Catalogue row. The **Certificate creation** guide (footer,
Resources) has a contents bar linking each topic.

The PID and Wallet onboarding forms state the **service-certificate role**
separately, because Annex D and Annex E expect different things. A PID service
certificate must be a direct PID signature/seal certificate (`digitalSignature`
or `nonRepudiation`). A Wallet service certificate may authenticate wallet-unit
components directly (`digitalSignature`/`nonRepudiation`) or be an issuing CA
(`keyCertSign` with `BasicConstraints CA:TRUE`). A certificate asserting
`keyCertSign` without `CA:TRUE` (or without BasicConstraints) breaks RFC 5280
section 4.2.1.9 and is rejected before any role is chosen, even if it also
asserts `digitalSignature`. KeyUsage that fits neither role
is rejected with a field error; a PID issuing-CA certificate and a missing
KeyUsage are reported as inconclusive warnings, not failures, because the Trust
Inspector reports them the same way. The warning is stored on the submitted
application and shown on the post-submit page and the administrator review
page. The KeyUsage mapping is the Publisher's
local policy for the ETSI tables, which state the role but not the bit
assignment. The certificate field is the service certificate, never the list's
signing certificate.

To inspect existing records without changing them:

```bash
node dist/src/cli/main.js audit-certificate-roles \
  --authoring-dir ./authoring --publication-dir ./publications
```

It lists affected PID/Wallet service paths with certificate SHA-256
fingerprints, CA flag and KeyUsage, and prints a dry-run remediation plan that
depends on the stored state: submitted, approved and published records get the
replacement, approval and new-sequence plan, while rejected, withdrawn and
removed records report that no action is possible. It never edits records,
publications, sequence numbers or signatures, and never publishes.

For a TS 119 612 XML list, choose **Create XML Trusted List** in administration.
The first **List** panel selects EAA, QEAA or both and asks for the Trusted List
Name and Scheme Territory. Enter the name without the country prefix; the
publisher writes `SchemeName` as `<SchemeTerritory>:<Trusted List Name>`. The
**Stable XML distribution URL** in the Scheme URIs panel is optional. Leaving it
blank publishes the deployed site's stable
`/lists/<list-key>/latest/trusted-list.xml` URL; enter a URL only when the XML is
distributed from a different public address.

### Test List of Trusted Lists

With `TLP_CERTIFICATES_DIR` configured, open **Administration → Test List of
Trusted Lists** to create a signed test LOTL from existing published XML Trusted
Lists. Enter the test scheme operator details, select the child lists, and
create the LOTL. Both the operator and scheme names must contain `TEST`. The
page explains why a list cannot be selected and shows the LOTL signing
certificate for configuring a test wallet.

The LOTL uses `/lists/eu-test-lotl/latest/trusted-list.xml`. Publishing a new
selection creates a new immutable version, with `EU:` prefixed to its scheme
name when needed. Pointers use each child's published distribution URL and the
certificate that actually signed it. They do not change the child list's own
pointer to the EU LOTL. Configure the wallet to trust the test LOTL signer
separately; this list has no official standing. Administrators can permanently
delete the test LOTL from its administration page; its child lists remain.

### Intentionally broken fixtures

A broken list is a deliverable, not a failure mode. Each fixture is compiled
healthy, cloned, and mutated by exactly the defects that were selected:

```text
healthy typed model
  → healthy artifact
  → pre-signing mutations
  → signing (JAdES or XAdES)
  → post-signing mutations
  → final bytes
  → digest, or an intentionally wrong digest
  → immutable storage
  → local validation, recorded
  → Trust Inspector, recorded
```

A selected defect is never silently repaired: if any selected mutation cannot
be applied, creation fails before immutable storage. Administrators may select
any subset from one defect through the complete catalogue; selections are
conjunctive, so the artifact contains every selected defect and there are no
implicit bundles. **A failing Trust Inspector verdict on a successfully created
broken list is the expected outcome, not a publication error**, and every page
that shows one says so.

JSON fixtures seed the selected PID, Wallet, WRPAC, WRPRC or Pub-EAA family,
never a hard-coded family. XML fixtures seed one provider per accepted profile,
including both EAA and QEAA in a dual-profile list. Signer-subject mismatch and
incorrect-certificate-profile selections are synthesized into one certificate,
so selecting both produces wrong subject C/O together with the incorrect
certificate metadata.

The deterministic TS 119 612 suites are published at stable keys —
`eaa-healthy`, `eaa-broken-<defect-id>`, `eaa-broken-combined`, and the QEAA
equivalents — one healthy baseline, one list per defect, and one list carrying
exactly two compatible defects.
These deterministic suite names do not limit interactive creation: the GUI and
administration APIs accept any one-through-all selection.

### Demonstration lists

Six ready-made TS 119 612 lists can be published into the local publication
store, so the Catalogue shows the EAA and QEAA families the way it already shows
the TS 119 602 ones:

```bash
npm run build
node scripts/generate-tsl612-demo-lists.mjs --dry-run   # list what it will do
node scripts/generate-tsl612-demo-lists.mjs             # publish
```

| List key                                     | Family         | State                                               |
| -------------------------------------------- | -------------- | --------------------------------------------------- |
| `it_eaa-demo-healthy`                        | EAA Providers  | conformant                                          |
| `it_eaa-demo-broken-expired-next-update`     | EAA Providers  | stale on the day it was issued                      |
| `it_eaa-demo-broken-broken-xades-signature`  | EAA Providers  | edited after signing; the signature does not verify |
| `it_qeaa-demo-healthy`                       | QEAA Providers | conformant                                          |
| `it_qeaa-demo-broken-expired-next-update`    | QEAA Providers | stale on the day it was issued                      |
| `it_qeaa-demo-broken-broken-xades-signature` | QEAA Providers | edited after signing; the signature does not verify |

The two defects fail in visibly different ways on purpose: one breaks the dates
and is caught by the Trust Inspector, the other breaks the cryptography and is
caught before it gets there. Re-running regenerates all six, so the script is
idempotent. It contacts the Trust Inspector only when `TLP_INSPECTOR_URL` is
set, because publishing a list to it uploads that list to a third party.

The equivalent generator for the TS 119 602 Pub-EAA family is
`scripts/generate-pub-eaa-fixtures.mjs`.

## Installation

### Requirements

From `mise.toml` and `package.json`:

- **Node.js 24** (`"engines": { "node": ">=24.0.0" }`)
- **npm 11.19.0**
- **Task 3.52.0** — optional; a thin wrapper over the npm scripts
- **OpenSSL 3.x** on `PATH` — used to generate signing material and fixture
  certificates. Without it those features report that they are unavailable
  rather than failing silently.

With [mise](https://mise.jdx.dev):

```bash
mise install
```

### Install and build

```bash
npm install
npm run build
node dist/src/cli/main.js --help
```

### Configuration

```bash
cp .env.example .env
```

**Required when the administration GUI is enabled**

| Variable              | Meaning                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `DATA_COLLECTION_GUI` | `true` enables onboarding and the administration backoffice. Default `false`.                                         |
| `TLP_ADMIN_TOKEN`     | Administrator token. Must not be empty when the GUI is on; the server refuses to start otherwise. **Secret.**         |
| `TLP_SIGNING_CONFIG`  | Path to the signing configuration, JSON or YAML. Maps list keys to key/certificate paths and scheme operator details. |

**Optional**

| Variable                       | Meaning                                                                                                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_USER`, `ADMIN_PASSWORD` | When **both** are set, `/admin` asks for a username and password instead of a token. **Secrets.**                                                                                      |
| `TLP_CERTIFICATES_DIR`         | Root for key/certificate pairs generated from the administration UI. Without it, server-side generation is disabled and the form says so.                                              |
| `TLP_INSPECTOR_URL`            | Trust Inspector base URL. `serve` and `publish` default to `https://trust-inspector.credimi.io`. Set it to an empty string to disable the integration, so no published artifact leaves the process. |
| `TLP_INSPECTOR_GATE`           | `off` (default) assesses after the commit and never blocks it. `block-on-fail` assesses the exact signed candidate before the commit. Broken fixtures are never gated. |
| `TLP_INSPECTOR_GATE_UNAVAILABLE` | When the gate is on: `allow` (default) or `block` an assessment that produced no verdict. |
| `TLP_INSPECTOR_GATE_INCOMPLETE`  | When the gate is on: `allow` (default) or `block` an assessment that is not final. |
| `TLP_PUBLICATION_DIR`          | Publication root. Default `./publications`.                                                                                                                                            |
| `AUTHORING_DIR`                | Mutable application records. Default `./authoring`.                                                                                                                                    |
| `TLP_HOST`, `TLP_PORT`         | Bind address and port. Defaults `127.0.0.1` and `8080`.                                                                                                                                |

**Development and fixture generation only**

| Variable                                    | Meaning                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| `TLP_FIXTURE_KEY_DIR`, `TLP_FIXTURE_REPORT` | Signing material and report for `scripts/generate-pub-eaa-fixtures.mjs`. |
| `TLP_TSL_FIXTURE_DIR`                       | Where the TS 119 612 EAA and QEAA fixture suites are written.            |
| `TLP_TSL_COUNTRY_AUDIT_DIR`                 | Where `scripts/audit-tsl612-country-codes.mjs` writes test-signed successor candidates. |
| `TLP_DEMO_KEY_DIR`                          | Signing material for the demonstration EAA/QEAA lists.                   |

**Secrets that must never be committed**: `.env`, `TLP_ADMIN_TOKEN`,
`ADMIN_PASSWORD`, and every private key and certificate. The root `.gitignore`
excludes `.env`, `*.pem`, `*.key`, `*.crt`, `*.p12`, `*.pfx` and the whole
`.local-signing/` tree.

### Directories

| Path              | Access                            | Contents                                                                                    |
| ----------------- | --------------------------------- | ------------------------------------------------------------------------------------------- |
| `.local-signing/` | read-write, **private**           | Signing keys, certificates and the signing configuration that points at them. Never served. |
| `publications/`   | read-write, immutable per version | Published artifacts. A stored version is never rewritten.                                   |
| `authoring/`      | read-write                        | Onboarding applications and administrator settings. Mutable by design.                      |
| `schemas/`        | **read-only**                     | Pinned ETSI schemas, vendored byte-exact.                                                   |

The key and certificate files are **read-only inputs**: the publisher reads them
and never writes to them.

### Run

Development, with reload:

```bash
npm run dev:serve
```

Production:

```bash
npm run build
npm run serve
```

Both read `.env` when it exists. `serve` accepts the same settings as flags —
`--host`, `--port`, `--publication-dir`, `--data-collection-gui`,
`--inspector-url` — and a flag wins over the environment.

### Initial administrator access

There is no bootstrap user and no first-run wizard: access is whatever `.env`
declares.

- With `TLP_ADMIN_TOKEN` only — open `/admin?token=<TLP_ADMIN_TOKEN>` once; the
  token is then held in a cookie.
- With `ADMIN_USER` **and** `ADMIN_PASSWORD` also set — open `/admin` and sign
  in.

### Health check

```bash
curl -fsS http://127.0.0.1:8080/healthz
```

It returns `200` with a JSON body and touches no publication.

### Deployment

`Dockerfile` and `docker-compose.yml` support Coolify's Git-based Docker Compose
build strategy. Configure Coolify to expose the `publisher` service on internal
port `8080`; the Compose volume preserves publication, authoring, and generated
signing-material directories across redeployments. See
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#coolify-docker-compose) for the
configuration, storage, and backup requirements.

The runtime image contains Node.js but not npm or npx. Dependency installation
and compilation happen in the build stage.

### Backups

In order of importance:

1. **`.local-signing/`** — the private keys and the signing configuration.
   Without them no existing list can ever publish another version.
2. **`publications/`** — the immutable published versions. They are the record;
   a lost version cannot be regenerated byte-for-byte.
3. **`authoring/`** and `.env` — applications, settings and configuration.

## Development

### Components

| Component                                             | Responsibility                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------- |
| `src/web/server.ts`                                   | HTTP server, routing, catalogue, administration, API             |
| `src/web/views/`                                      | Server-rendered HTML                                             |
| `src/core/authoring/list-family-catalogue.ts`         | The one catalogue of user-facing families                        |
| `src/core/profiles/`                                  | TS 119 602 profile registry, one directory per annex             |
| `src/core/compile/`, `src/core/model/`                | TS 119 602 authoring model and compiler                          |
| `src/core/signing/`, `src/core/verification/`         | JAdES signing and verification                                   |
| `src/core/validate/`                                  | JSON Schema and ETSI structural validation                       |
| `src/core/tsl612/registry.ts`                         | TS 119 612 service profiles: EAA and QEAA                        |
| `src/core/tsl612/compile.ts`, `read.ts`               | XML `TrustServiceStatusList` writer and reader                   |
| `src/xmlsec/`                                         | Self-contained enveloped XAdES-B-B signer and verifier           |
| `src/core/tsl612/schema.ts`, `schemas/etsi/`          | Offline validation against the pinned ETSI schemas               |
| `src/core/tsl612/signing-certificate.ts`              | The TLSO signing-certificate profile                             |
| `src/core/authoring/signing-config.ts`                | Signing configuration for both standards                         |
| `src/core/authoring/application-service.ts`           | TS 119 602 onboarding, review and publication                    |
| `src/core/tsl612/authoring/application-service.ts`    | TS 119 612 onboarding, review and publication                    |
| `src/core/authoring/settings-store.ts`                | Auto-approval settings                                           |
| `src/core/publication/store.ts`, `tsl-store.ts`       | The immutable publication stores                                 |
| `src/core/publication/reader.ts`                      | One reader across both formats                                   |
| `src/core/publication/manifest.ts`, `tsl-manifest.ts` | Per-version manifests                                            |
| `src/core/inspector/inspector.ts`                     | Trust Inspector client and result normalization                  |
| `src/core/defects/`                                   | The canonical defect catalogue and the fixture evidence document |
| `src/core/authoring/defects.ts`                       | JSON mutation engine                                             |
| `src/core/tsl612/defects.ts`                          | XML mutation engine                                              |
| `src/core/tsl612/fixture-suite.ts`                    | The deterministic EAA and QEAA fixture suites                    |
| `src/web/assets/openapi.yaml`                         | The published API description                                    |
| `src/web/views/failure-details.ts`                    | Local findings and the Inspector gate verdict on a refusal       |
| `test/`                                               | Acceptance and regression suites                                 |

### Custom components

#### Custom JAdES for the TS 119 602 JSON artifacts

`src/core/signing/`, `src/core/verification/`. `jose` produces and verifies the
JWS; the JAdES Baseline B profile on top of it is this repository's. The
available JAdES libraries target the full ETSI TS 119 182-1 profile set, and
these annexes need a narrow one: `x5c` carrying the signer certificate, `typ:
"JAdES"`, and `iat` as the claimed signing time. **Implements** TS 119 182-1
Baseline B for the payload-containing Compact JAdES serialization
(`protected.payload.signature`), not a detached signature. **Limitations**:
Baseline B only — no timestamps, no revocation values, no long-term validation.
Tests: `test/signing.test.ts`.

#### Custom XAdES-B-B and XMLDSig for TS 119 612 XML

`src/xmlsec/`, a self-contained package that knows nothing about Trusted Lists.
Written rather than adopted because the available Node XMLDSig libraries do not
produce an EN 319 132-1 Baseline B structure — `SignedProperties`,
`SigningCertificateV2`, `DataObjectFormat` — and adopting a large signature
framework to reach a profile this specific was the greater risk. **Implements**
XMLDSig with the enveloped-signature transform and exclusive canonicalisation,
and XAdES-B-B per TS 119 612 Annex B and EN 319 132-1. **Limitations**: one
signature per document, ECDSA and RSA with SHA-256, no counter-signatures, no
timestamps. Tests: `test/xmlsec-xades.test.ts`.

#### XML canonicalisation and reference handling

The enveloped transform is computed over the document that _already contains the
signature_: the transform removes `ds:Signature` and nothing else, so digesting
the document beforehand omits the whitespace the insertion adds and yields a
signature that verifies nowhere. The signature is therefore assembled three
times — to digest the document, to digest the signed properties in place, and to
sign — with each pass re-serializing and re-parsing, so every digest is one a
verifier can recompute from the published bytes alone.

#### Offline-pinned ETSI schemas

`schemas/etsi/`, with source URLs, retrieval dates and SHA-256 hashes recorded in
`STANDARDS.md`. Validation has to work with no network, and a schema fetched at
validation time is a schema that can change underneath you. A libxml2 input
provider answers the schemas' own absolute `schemaLocation` URLs from disk, so
the vendored bytes are never rewritten and their hashes stay checkable. Tests:
`test/tsl612-schema.test.ts`.

#### Signing-certificate profile checks

`src/core/tsl612/signing-certificate.ts` applies TS 119 612 clause 5.7 and
Annex B: subject `C` equal to the Scheme Territory, subject `O` equal to the
Scheme Operator Name, `basicConstraints CA:FALSE`, a SubjectKeyIdentifier, a key
usage limited to `digitalSignature` and/or `contentCommitment`, and an extended
key usage that permits TSL signing when one is present. **Limitation, and the
point of the module**: it asks whether a certificate is _shaped_ like a Trusted
List signing certificate, not whether anyone trusts it. No path is built and no
revocation is checked. Tests: `test/tsl612-signing.test.ts`.

#### Immutable publication and manifest model

`src/core/publication/`. A version is staged, read back, re-hashed and only then
renamed into place, so a version that exists is one that was verified after it
was written. Re-storing byte-identical content succeeds; storing different
content for an existing sequence is refused. `manifest.json` describes the
published bytes. `inspector.json` and `fixture.json` sit deliberately _outside_
the integrity-checked set: they are evidence about a version and can be re-run,
while the published files never change. Tests: `test/publication.test.ts`,
`test/tsl612-publication.test.ts`.

#### Deterministic defect mutation pipeline

`src/core/defects/registry.ts` holds one catalogue for both standards. Each
defect states its intent once and binds it to a concrete mutation per standard,
with the stage it applies at, the clause it violates, what a conformant list does
instead, and what it is expected to fail — locally and at the Inspector. The UI,
the API, the stored metadata and the tests all read that one catalogue.
Selections are normalized to catalogue order and accumulated across mutation
stages. Publication is gated on evidence that every selected defect was applied,
before any immutable artifact is stored.
**Limitation**: the expected Inspector rule IDs are _expectations_, calibrated
against a live run and always recorded against actuals, never asserted. Tests:
`test/tsl612-defects.test.ts`, `test/broken-generation.test.ts`.

#### Trust Inspector normalization and fail-closed behaviour

`src/core/inspector/inspector.ts` submits the _signed_ artifact — never a decoded
one, because half the requirements are signature requirements — and reduces the
response to a summary while storing the complete report. `summary.status` is
the **local-check outcome** and is kept for API compatibility: it reports `pass`
only when the Inspector actually applied the submitted standard **and** every
check it could decide locally held. That is not a conformance claim: a clean
PubEAA list reports `pass` while its Inspector conformance level is
`inconclusive`, and WRPAC/WRPRC lists report `pass` with `not_checked`. The
summary therefore also carries `assessment.local` (`fail`, `no_failures`,
`unavailable`) and `assessment.overall` (`conformant`, `incomplete`, `failed`,
`unavailable`), derived from the conformance level and every check status,
never from the score. **Pass** is shown only for `conformant`; no local failure
with an incomplete assessment reads **No local failures**. A missing section, a
standard reported `not_applicable`, an unknown applicability and an empty check
list are all `unavailable`: no verdict was reached, and a standard that was not
applied cannot have been passed. Counts name every check status explicitly; new
summaries also keep the deprecated `other` remainder equal to the unresolved
buckets so clients that summed the pre-split counts still account for every
check. Reports written before the explicit buckets existed carry only `other`,
read as `unknown`. Pages re-derive the assessment from the stored summary and
report without rewriting it, so historical reports without the new field,
including TS 119 612 reports, remain honest; only an explicit re-assessment
replaces a stored evaluation. The Inspector JSON
endpoint serves those stored bytes unchanged, so an older API response may lack
`assessment`; derive it from `status`, `conformanceLevel`, `counts` and `report`.

### Other information for developers

#### Technology stack

TypeScript 5.8 on Node.js 24, ESM throughout. The web server is `node:http` with
no framework, and the HTML comes from plain template functions rather than a view
library. Runtime dependencies are deliberately few: `jose` (JOSE/JWS),
`libxml2-wasm` (offline XSD validation and Exclusive XML Canonicalisation), `ajv`
and `ajv-formats` (JSON Schema), `commander` (CLI) and `yaml`. Stoplight Elements
7.15.0 is vendored into `src/web/assets/` and served same-origin, so `/docs`
renders with no CDN.

#### Why two publication engines

TS 119 602 and TS 119 612 describe different documents. A LoTE is a JSON object
whose signed publication is a Compact JAdES carrying that JSON as its payload; a
Trust Service Status List is an XML document whose XAdES signature is _inside_
it. Their element vocabularies,
presence rules, status vocabularies and integrity artifacts all differ. Merging
the engines would produce a compiler that constantly asks which standard it is
serving.

implementation began as TS 119 602 JSON/JAdES support for the six LoTE annexes;
TS 119 612 XML/XAdES national Trusted Lists were added afterwards for EAA and
QEAA. That is why the shared abstractions are where they are:

- `src/core/authoring/list-family-catalogue.ts` — every user-facing family with
  its standard, artifact format, statuses, onboarding route and lifecycle
  actions. Views read this instead of testing family names.
- `src/core/publication/reader.ts` — one reader in front of both stores, which
  decides a list's format from what is actually on disk.
- `src/core/defects/` — one defect catalogue and one evidence document for both
  formats.

#### Repository layout

```text
src/cli/          command-line entry point
src/core/         the engines: authoring, compiling, signing, publication
src/core/defects/ the canonical defect catalogue and fixture evidence
src/core/tsl612/  everything specific to TS 119 612 XML
src/web/          HTTP server, views, assets, OpenAPI
brand/            Credimi brand stylesheet, fonts and logos (runtime copies in src/web/assets/)
src/xmlsec/       standalone XAdES-B-B signer and verifier
schemas/etsi/     pinned ETSI schemas
scripts/          generators and explicit live verification runs
test/             offline test suites
examples/         example configuration and submissions
```

#### Configuration model

One signing-configuration file holds a single `lists:` array for both standards,
discriminated by `standard`. An entry with no `standard` field reads as
TS 119 602, so every configuration written before XML support loads unchanged.
Artifact locations are read from the environment with documented defaults and are
never hardcoded — see `directives/BARIO.md`.

#### Artifact lifecycle

A list is declared, its first version is published, and every later publication
appends an immutable version. A status change publishes sequence + 1 and moves
the previous state into history. For TS 119 612 that history is permanent,
ordinary republication preserves `StatusStartingTime`, and a superseded status is
always strictly earlier than the status that replaced it. Every XML version's
manifest also preserves the list's complete allowed-service-profile selection.
A TS 119 612 version that carries a TSP country published before the
country-code rule (for example `Italy`) blocks further publication until an
administrator uses **Correct country codes**, linked from the XML applications
page: select the code for each refused value, state a reason, and the action
publishes sequence + 1 with only those values changed and the corrections
recorded in its manifest.

Each TS 119 602 version publishes:

```text
lote.json           decoded LoTE JSON — the payload the signature covers
lote.jades          Compact JAdES — protected.payload.signature over lote.json
manifest.json       format-aware manifest
inspector.json      Trust Inspector evidence, re-runnable
fixture.json        negative-fixture evidence, broken versions only
```

`lote.jades` is the signed publication and the artifact to use for signature
validation; `lote.json` is the decoded document and is not signed evidence on
its own. The version API serves them at `/lote` and `/signature`, with stable
latest URLs ending in `lote.json` and `lote.jades`.

Each TS 119 612 version publishes:

```text
trusted-list.xml    the signed XML — the artifact
trusted-list.sha2   SHA-256 of the exact XML bytes, bare lowercase hex
manifest.json       format-aware manifest
inspector.json      Trust Inspector evidence, re-runnable
fixture.json        negative-fixture evidence, broken versions only
```

The first three are integrity-checked. XML is served as
`application/vnd.etsi.tsl+xml`, at immutable version URLs and at stable latest
URLs ending exactly in `trusted-list.xml` and `trusted-list.sha2`.

#### Commands

```bash
npm run format          # Prettier, writes
npm run format:check    # Prettier, checks
npm run lint            # tsc --noEmit, then the DESIGN.md linter
npm run build           # tsc, then copy the pinned XML schemas into dist/
npm test                # local suite; non-loopback network is refused by the guard
npm run fixtures:generate   # generate both TS 119 612 fixture suites, offline
npm run fixtures:verify     # generate them and validate them live
node dist/src/cli/main.js audit-certificate-roles  # read-only PID/Wallet role audit
node dist/src/cli/main.js reassess --list-key <key> [--sequence <n> | --all]  # re-run the Trust Inspector
```

`task build`, `task test`, `task lint`, `task format` and `task run` wrap the
same scripts. The test suite executes the TypeScript CLI source directly, so a
clean checkout does not need a prior build. The optional WE BUILD Inspector
evaluation checks run when `HITL/WP4-LoTE_evaluation.json` is available locally.

#### Adding a new TS 119 602 family

1. Add a directory under `src/core/profiles/` with the annex's constants.
2. Register it in `src/core/profiles/registry.ts`.
3. Add it to `LIST_FAMILIES` in `list-family-catalogue.ts` with an onboarding
   route.
4. Extend the submission parser, the application model and the list assembler.
5. Add an acceptance test modelled on `test/annexh-pub-eaa.test.ts`.

#### Adding a new TS 119 612 service profile

1. Add the service type and status URIs to `src/core/tsl612/constants.ts`.
2. Add the profile to `TSL_PROFILE_REGISTRY` in `src/core/tsl612/registry.ts` —
   service type, initial and end status, lifecycle wording.
3. Add it to `LIST_FAMILIES` with an onboarding route.
4. Nothing in the compiler, signer, store or Inspector should need to change: a
   profile is data, not a code path.

#### Adding a new deterministic defect

1. Add it to `DEFECT_CATALOGUE` in `src/core/defects/registry.ts`, with one
   binding per standard that can express it. State the stage, the mutation, the
   clause, the conformant behaviour, and the expected local and Inspector
   failures.
2. Implement the mutation in `src/core/authoring/defects.ts` (JSON) and/or
   `src/core/tsl612/defects.ts` (XML), recording whether it applied.
3. Nothing else: the form, the API, the stored metadata, the fixture suite and
   the tests all read the catalogue.
4. Run `npm run fixtures:verify` and calibrate the expected Inspector rules
   against what actually fires. Leave the honest gaps in place.

#### Testing rules

- **Ordinary tests must not contact an external service, and the suite enforces
  it.** `test/setup/network-guard.ts` is registered as a Vitest setup file: any
  `fetch` or `node:http`/`node:https` request to a non-loopback host fails the
  test, even when production code catches the transport error. Loopback
  (`localhost`, `127.0.0.0/8`, `::1`) stays real, so tests that start their own
  server keep exercising the HTTP path.
- Unit and local integration tests inject `null` (no Inspector) or a controlled
  `InspectorClient` with an injected `fetchImpl`; they never rely on the default
  external client. A server created without `inspectorBaseUrl` has no Inspector
  client.
- Explicit live smoke tests are opt-in and are not part of `npm test`. They
  require both `TLP_ALLOW_LIVE_NETWORK=1` and the external host named in
  `TLP_ALLOWED_NETWORK_HOSTS` (comma separated). The guard fails closed: the
  flag alone allows nothing. `npm run fixtures:verify` and
  `node scripts/verify-tsl612-acceptance.mjs` are such explicit runs; they are
  outside Vitest and are not affected by the guard.
- Certificate fixtures are generated with the OpenSSL on `PATH` from an
  explicit configuration section. A negative fixture that must lack an
  extension says so (`subjectKeyIdentifier=none`) instead of relying on the
  issuer's defaults, and asserts the extension is absent before checking the
  validator.
- A test that publishes uses a temporary directory.
- Assert the recorded evidence rather than the wording of a message, wherever
  the evidence exists.

#### Trust Inspector integration

The publisher submits the signed artifact inline to the Inspector's
`POST /api/audit/artifact`, as JSON, with the artifact in `content` and its media
type in `contentType` — `application/jose` for a Compact JAdES, and
`application/vnd.etsi.tsl+xml` for a signed XML Trusted List. Nothing is
uploaded by URL and nothing is multipart-encoded.

Calls are **automatic** at exactly one point: publishing a version, when
`TLP_INSPECTOR_URL` is configured. The complete response is stored as
`inspector.json` beside the version and the derived summary drives the version
page. There is no background re-evaluation.

A stored evaluation is the verdict of the Inspector as it was at publication.
After the Inspector changes, re-run it explicitly — from the version page's
**Re-assess** button (administrators) or from the CLI:

```bash
node dist/src/cli/main.js reassess --list-key eu_wallet_providers           # latest version
node dist/src/cli/main.js reassess --list-key eu_wallet_providers --sequence 2
node dist/src/cli/main.js reassess --list-key eu_wallet_providers --all     # every version
```

Both work for TS 119 602 and TS 119 612 lists. The stored, integrity-checked
artifact is submitted again and `inspector.json` is replaced; for an
intentionally broken version the Inspector comparison in `fixture.json` is
recomputed against the same expectations. Nothing else in the version changes.
An Inspector that cannot be reached, or `TLP_INSPECTOR_URL` set to empty, leaves
the stored evaluation untouched; the CLI then exits `7` and names the reason.

An **explicit** live validation of the fixture suites is:

```bash
npm run build
npm run fixtures:verify                      # both TS 119 612 fixture suites
node scripts/verify-tsl612-acceptance.mjs    # the healthy TS 119 612 flow
```

Both fail closed. An Inspector that cannot be reached, or that returns a result
it did not actually assess, is an unsuccessful run.

Three Inspector answers are represented as `status: "unavailable"` with the
reason in `error`: the Inspector could not be reached; it reported the submitted
standard as `not_applicable` or of unknown applicability; or it ran no check at
all. **None of them may ever be presented as a pass** — a standard that was not
applied cannot have been passed, and an artifact that was never assessed has not
been found conformant. Their `assessment.overall` is `unavailable` too, so the
version page shows the neutral **Unavailable** badge with the reason. A fixture
whose mutation prevents classification (the invalid-namespace one does) therefore
records `unavailable`, not `pass`, and its `standardApplicability` and
`artifactKind` are kept so a reader can see why.

#### Optional pre-commit Inspector gate

By default the Inspector runs after the immutable commit and cannot fail a
publication. `TLP_INSPECTOR_GATE=block-on-fail` moves the assessment in front of
the store commit for ordinary publications, using the exact signed candidate
that would be written. A rejection returns the evaluation and writes nothing:
no version directory, manifest, latest pointer or sequence is consumed. The
assessment is reused as the version's evidence when the commit is allowed.

`TLP_INSPECTOR_GATE_UNAVAILABLE` and `TLP_INSPECTOR_GATE_INCOMPLETE` name what
those outcomes mean under the gate (`allow` or `block`). `incomplete` is never
treated as conformance, and `unavailable` is never recorded as a pass — the
policies change only whether the commit proceeds. Intentionally broken fixtures
skip the gate: their purpose is to publish a known defect, so gating them would
refuse every one. Local schema, profile and signature preflight always runs
first and never depends on a network service.

`trusted-list-publisher publish` applies the same order to an externally signed
Compact JAdES artifact: signature verification, the pinned ETSI schema (and the
pinned Annex H/I profile schemas), then the artifact preflight, which checks
every TS 119 602 base and Annex rule whose values are in the signed document —
explicit scheme information including `PolicyOrLegalNotice`, freshness against
the current time (an expired `NextUpdate` is refused), the store's current
sequence, country codes, entity contacts, the self pointer, forbidden or
required service status and history, service identifiers and the service
certificate identity and Annex D/E roles. A locally invalid artifact is refused
whatever the Inspector gate setting. The command accepts the same
`--inspector-url`, `--inspector-gate`, `--inspector-gate-unavailable` and
`--inspector-gate-incomplete` options as `serve`. A refusal writes nothing and
reports `code`, `findings` (`[<rule>] <path>: <message>`) and the gate
`inspector` evaluation; a success prints `localPreflight` with the rules it
checked and those it did not (`external.trust` among them). A local pass is not
an ETSI conformance claim. The `compile` input may now carry `scheme.policyUri`
and `scheme.selfPointerCertificates`, which a publishable Annex D–G list needs.

When a publication or creation succeeds but its `inspector.json` cannot be
written, the result carries a `warning` saying the version will read as
unavailable. The warning is not a validation pass: the missing evidence is
reported on the API response, the confirmation page and the review page.

#### Data migration and backward compatibility

- Signing-configuration entries with no `standard` field read as TS 119 602.
- Fixture metadata is at schema version 2; version 1 files are still read and
  are treated as TS 119 602 JSON with no local-failure axis.
- Manifests written before XML fixtures have no `trustedListSha2Published`; it
  is read as equal to `trustedListXmlSha256`.
- Published versions are never rewritten by any of the above.

#### Security considerations

- Private keys are read from local files and are **never** uploaded, echoed or
  rendered. The administration UI shows paths and fingerprints only.
- The admin token is compared in constant time, and enabling the GUI without one
  is refused at startup.
- Publication paths are validated against a strict key pattern, symlinks in a
  publication path are rejected, and reads are size-bounded.
- Publishing to the Trust Inspector **uploads the artifact to a third party**.
  That is why the integration is opt-in and off unless configured.
- Generated certificates are self-signed test material. Treat every artifact
  this tool produces as untrusted input.

#### Known limitations

- No PKIX path building, no revocation checking, no trust establishment.
- No LoTL aggregation; only the mandatory pointer to the EU LOTL.
- No EC TS02 notification API.
- One signature per XML document; no timestamps, no long-term validation.
- One locally decidable Annex H sub-rule (`pubEaaLawReferencePresent`) is not
  satisfied — `STANDARDS.md` records what was probed and why it is reported
  rather than hidden.
- Expected Inspector rule IDs drift as the Inspector changes. That is recorded
  per version as missing or additional failures rather than hidden.
- Two Inspector observations on healthy XML lists are understood and expected:
  `parse.schema_location` warns, and `ts119612.pointer.rollover` wants two key
  pairs with shifted validity — an operational property of key management, not
  something a generator produces.

#### Contribution and handoff

`directives/BARIO.md` governs how work is done here: Conventional Commits
carrying a `reason` and a `prompt`, formatting and linting before every commit,
no pushing, no secrets, no artifacts in the repository root, and a rolling
handoff under `./handoffs/` for every task. `CONTRIBUTING.md` and `AGENTS.md`
point at it. `DESIGN.md`, `STANDARDS.md` and `SPECS.md` carry the design
decisions, the standards provenance and the detailed specifications. The web
GUI follows the Credimi Extras brand of
[credimi-extra-template](https://github.com/forkbombeu/credimi-extra-template):
`brand/` holds the stylesheet, the self-hosted Inter and Source Code Pro fonts
and the logos, and `DESIGN.md` §20 records how this application applies them.

## Disclaimer

This project is **non-normative** and currently **Beta**.

No guarantee is given of standards conformance, legal validity, availability or
fitness for production use.

The Trusted Lists, certificates and signatures it generates are **test
fixtures**, unless explicitly replaced with properly governed production
material.

Trust Inspector results are **technical evidence — not accreditation and not
legal qualification**. A passing evaluation is one tool's opinion of one artifact
at one moment.

Users remain responsible for independent standards, security and legal review of
anything they do with this software.

## OPTIONAL: Aptitude pilot publication profile (OPEN DRAFT PR #135)

This Publisher can additionally produce local, inspectable APTITUDE pilot
candidates for the seven JSON LoTE types in the pinned OPEN DRAFT PR #135
(`1941b7f7bae424ca99fb7365ab771ef8eff367f7`, reviewed 2026-12-02). It is
opt-in: existing ETSI TS 119 602 publications, their x5c Compact JAdES bytes,
`application/jose` media type, self-pointers and version archive are unchanged.
Pilot mode is never inferred from a hostname, filename or a missing
self-pointer.

Selected profile: `aptitude-pr135-1941b7f`. Signing uses protected ES256,
integer `iat` and `x5t#S256` of the signing certificate's DER encoding; x5c,
kid, x5u and crit are prohibited. The artifact is served as `application/jwt`.
The OJA is an unsigned bootstrap source of fixed locations and signer sets, so
matching a certificate does not authenticate the OJA or the institution.

Pilot lists publish only their current version publicly. Earlier versions stay
in the internal immutable audit store but the public historical version routes
answer 404. The pilot intentionally departs from the strict Annex D-I archive
and self-pointer arrangements; the preflight reports those as informational
"strict Annex deviation" findings and never as a strict Annex pass. There is no
eighth QEAA JSON LoTE: QEAA remains the TS 119 612 XML TL/LOTL route.

Generate local candidates (no deployment, no live Aptitude endpoint):

```sh
npx tsc -p tsconfig.json
node scripts/generate-aptitude-pilot-artifacts.mjs
```

Locations come from `TLP_APTITUDE_PILOT_DIR`, `TLP_APTITUDE_OJA_PATH` and
`TLP_APTITUDE_PILOT_REPORT` (defaults under `.local-signing/`). The generated
OJA template is public-certificate-only and is not independently authenticated.
Inspector prompt 10 (external signer resolution) is not implemented; a
cross-tool check must verify the JWS with the supplied signer set and state the
OJA bootstrap assumption explicitly.
