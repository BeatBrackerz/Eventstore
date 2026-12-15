# C5 Audit — @beatbrackerz/eventstore · As of 2026-12-15 · Commit 0989a07

> **Baseline** (sections *Overview* and *Findings by domain*): state of v1.6.0, commit `2a582f3`; its evidence references point to that commit. The measures of the roadmap (M0–M3) were implemented afterwards – see **[Re-assessment](#re-assessment-after-implementing-m0m3)**, whose references point to the current code.

Gap analysis against BSI C5:2025. Every statement "implemented" is backed by a reference `path:line`. Anything that cannot be evidenced in the repo is considered *not evidenced*. Criteria are referenced only by ID and title, not quoted. Measures: [C5-TODO.md](C5-TODO.md), milestones: [C5-ROADMAP.md](C5-ROADMAP.md), technical description of the compliance mode: [../docs/C5.md](../docs/C5.md).

## Scoping

| Field | Value |
|---|---|
| Cloud service | None in the repo. The library `@beatbrackerz/eventstore` is audited as a **component** of cloud services that use it to store and process cloud customer data. |
| Service model | Assumption: **SaaS** of the operator (the library runs in the backend of the service) |
| Audited repos | `beatbrackerz/eventstore` (branch `feat/serene-heisenberg-jih3iw`, PR #6) |
| Target level | Basic criteria in full, additional criteria (AS/AC) as an extension stage |
| Operating model | Not defined in the repo: Supabase or own databases (PostgreSQL, MySQL, SQLite, SQL Server, MongoDB, DynamoDB, Firestore, Redis, CouchDB); KMS at AWS/Azure/Google/Vault → subservice organisations of the operator |
| Intended attestation | Assumption: Type 1, then Type 2 (observation period 6–12 months); date open |
| Assumptions | (1) The repo is a source of evidence for the component, not for the service. (2) Organisational domains (OIS, HR, BCM, PS, COM, SSO, INQ, GC) lie with the operator. (3) The assessment applies to the enabled compliance mode `compliance: { mode: 'c5' }`; without it, cloud customer data is stored in plaintext. (4) Branch protection could not be read (HTTP 403) and is considered not evidenced. |

## Overview

| Domain | Criteria in scope | 🟢 | 🟡 | 🔴 | n/a | Type 2 ready |
|---|---|---|---|---|---|---|
| DEV | 12 | 3 | 3 | 6 | 2 | 3 |
| OPS | 11 | 0 | 8 | 3 | 13 | 0 |
| IAM | 3 | 0 | 2 | 1 | 6 | 0 |
| CRY | 16 | 0 | 13 | 3 | 3 | 0 |
| COS | 2 | 0 | 1 | 1 | 6 | 0 |
| PSS | 4 | 0 | 3 | 1 | 7 | 0 |
| PI | 2 | 0 | 2 | 0 | 1 | 0 |
| AM | 2 | 0 | 1 | 1 | – | 0 |
| SIM | 1 | 0 | 0 | 1 | – | 0 |
| **Total** | **53** | **3** | **33** | **17** | **38** | **3** |

Counting is per criterion: combined findings such as CRY-09/10 or OPS-30/31 count twice, CRY-01 (AC) counts as a criterion of its own. Traffic light: 🟢 maturity 3 and E2 · 🟡 maturity 2 or E ≤ 1 · 🔴 maturity ≤ 1. The high number of 🟡 is mostly due to **E1**: the controls are implemented and tested, but their evidence arises at the operator or is not retained for ≥ 12 months.

**Top 5 risks**
1. **PI-03 (CRITICAL):** Crypto-shredding does not reach read models. Projections write decrypted cloud customer data that persists after `shred()`.
2. **IAM-06 (CRITICAL):** The documentation recommends the Supabase `service_role` key, which bypasses RLS. Database roles with least privilege are missing.
3. **OPS-30/31 (CRITICAL):** No tenant concept and no negative tests for tenant separation. Separation via `keyScope` is possible, but neither enforced nor evidenced.
4. **CRY-09/10 (CRITICAL):** `LocalKeyProvider` (KEK in process memory) can be used in production in C5 mode without anything warning or blocking.
5. **DEV-03/10/13:** Change and approval gates are not evidenced (no PR template, branch protection not verifiable, release without approval), and there is no SBOM.

## Re-assessment after implementing M0–M3

State after the implementation of all code measures T-001 … T-020 (pull request #8). Baseline ratings are kept above for traceability. The maturity of most controls is now 3 (implemented and enforced); the evidence rating stays **E1** until the automated evidence has accumulated over the observation period (monthly evidence archive, release SBOMs and attestations, audit trail) – that is milestone M4. Some controls also need repository settings that only an administrator can make (marked ⚙).

| Domain | Criteria in scope | 🟢 | 🟡 | 🔴 | n/a | Type-2-capable |
|---|---|---|---|---|---|---|
| DEV | 12 | 3 | 9 | 0 | 2 | 3 |
| OPS | 11 | 0 | 11 | 0 | 13 | 0 |
| IAM | 3 | 0 | 3 | 0 | 6 | 0 |
| CRY | 16 | 0 | 16 | 0 | 3 | 0 |
| COS | 2 | 0 | 2 | 0 | 6 | 0 |
| PSS | 4 | 0 | 4 | 0 | 7 | 0 |
| PI | 2 | 0 | 2 | 0 | 1 | 0 |
| AM | 2 | 0 | 2 | 0 | – | 0 |
| SIM | 1 | 0 | 1 | 0 | – | 0 |
| **Total** | **53** | **3** | **50** | **0** | **38** | **3** |

| Criterion | Baseline | Now | Evidence (current code) | Open |
|---|---|---|---|---|
| DEV-01 | 🔴 1/E1 | 🟡 3/E1 | `docs/SECURE-CODING.md`; lint gate `.github/workflows/ci.yml:40`, `.oxlintrc.json`; `test/unit/secure-coding.test.ts:20`; `test/unit/architecture.test.ts:51` | E2 via evidence archive |
| DEV-03 | 🔴 1/E0 | 🟡 2/E1 | `.github/pull_request_template.md`, `.github/CODEOWNERS`, `compliance/evidence/ruleset-main.json`, `CONTRIBUTING.md:45` | ⚙ import the ruleset |
| DEV-06 | 🔴 0/E0 | 🟡 2/E1 | Risk assessment and rollback in `.github/pull_request_template.md` | enforced by review only |
| DEV-07 | 🟡 2/E1 | 🟡 3/E1 | CodeQL `.github/workflows/codeql.yml:32`; test reports `.github/workflows/ci.yml:53`; archive `.github/workflows/evidence.yml:8` | ⚙ required checks (ruleset); E2 from the archive |
| DEV-08 | 🟡 2/E1 | 🟡 2/E1 | Build provenance `.github/workflows/publish.yml:63` | ⚙ signed commits (ruleset) |
| DEV-10 | 🔴 1/E1 | 🟡 2/E1 | `environment: release` `.github/workflows/publish.yml:18`; approval criteria `CONTRIBUTING.md:45` | ⚙ required reviewers of the environment |
| DEV-13 | 🔴 0/E0 | 🟡 3/E1 | SBOM per release `package.json:136` (`@semantic-release/exec`), release asset; toolchain SBOM `.github/workflows/ci.yml:241` | E2 from the first release |
| DEV-14 | 🟡 2/E1 | 🟡 3/E1 | Actions pinned to SHAs, images to digests (all workflows); PostgREST checksum `scripts/integration-env.sh:52` | image digests updated by hand (Dependabot covers actions) |
| DEV-15 | 🔴 0/E0 | 🟡 2/E1 | Emergency change procedure `CONTRIBUTING.md:45` | evidence when used |
| OPS-10/11 | 🟡 2/E1 | 🟡 3/E1 | `ILogger` port, redaction `src/app/logging.ts:13`; ES errors without values `src/adapters/elasticsearch/ElasticsearchReadModelStore.ts:71`; test `test/unit/Compliance.test.ts:391` | – |
| OPS-14 | 🟡 2/E1 | 🟡 3/E1 | Chain continues across restarts `src/app/compliance/HashChainedAuditSink.ts:21`; `verifyAuditTrail` `src/app/compliance/ComplianceService.ts:126`; append-only table `sql/eventstore.sql:187`; tests `test/unit/Compliance.test.ts:433`, `test/integration/roles.test.ts:73` | operator: daily verification job |
| OPS-17 | 🟡 2/E1 | 🟡 3/E1 | `onAuditFailure`, fail-closed `src/app/compliance/ComplianceRuntime.ts:199`; test `test/unit/Compliance.test.ts:454` | operator: alerting |
| OPS-18, PSS-03, SIM-01 | 🔴 1/E1 | 🟡 2/E1 | `SECURITY.md:21` (CVSS 4.0 deadlines, advisories), `SECURITY.md:38` (incidents); Dependabot daily | evidence when used; CSAF (additional) |
| OPS-25, PSS-02 | 🟡 2/E1 | 🟡 3/E1 | CodeQL, Gitleaks `.github/workflows/ci.yml:225`, `npm audit` gate | ⚙ GitHub secret scanning + push protection |
| OPS-29 | 🟡 2/E1 | 🟡 3/E1 | Support matrix with end-of-life dates in `SECURITY.md` | – |
| OPS-30/31 | 🔴 1/E0 | 🟡 3/E1 | Tenant separation `src/app/compliance/ComplianceRuntime.ts:176`, read models `src/app/ReadModels.ts:58`, `sql/tenant-rls.sql:15`; negative tests `test/unit/Compliance.test.ts:344`, `test/integration/roles.test.ts:97` | operator: tenant context, RLS on read models |
| IAM-01/06 | 🔴 1/E1 | 🟡 3/E1 | `sql/roles.sql:39`, `sqlRoles` `src/adapters/sql/schema.ts:134`; negative tests `test/integration/roles.test.ts:59` | operator: use the roles instead of `service_role` |
| IAM-07, PSS-04 | 🟡 2/E1 | 🟡 3/E1 | Audit store `src/adapters/sql/SqlAuditSink.ts:10`, `src/adapters/supabase/SupabaseAuditSink.ts:9`; customer query `src/app/compliance/ComplianceService.ts:118`; test `test/unit/Compliance.test.ts:467` | operator: approval process for provider access |
| CRY-01 (AC), CRY-02, CRY-13 | 🔴 1/E0 | 🟡 2/E1 | Crypto inventory, PQC note and algorithm change procedure in `docs/C5.md`; `rotateDataKey` `src/app/compliance/ComplianceService.ts:68`, `src/app/compliance/KeyManager.ts:105`; test `test/unit/Compliance.test.ts:418` | annual review |
| CRY-04, COS-08 | 🔴 1/E1 | 🟡 3/E1 | TLS enforcement `src/app/compliance/ComplianceRuntime.ts:140`, driver detection `src/adapters/shared/transport.ts:11`; test `test/unit/transport.test.ts:61` | – |
| CRY-06 | 🟡 3/E1 | 🟡 3/E1 | No `Math.random` anywhere, enforced by `test/unit/secure-coding.test.ts:20` | – |
| CRY-09/10 | 🟡 2/E1 | 🟡 3/E1 | LocalKeyProvider refused `src/app/compliance/ComplianceRuntime.ts:106`; test `test/unit/Compliance.test.ts:64` | – |
| PI-01 | 🟡 3/E1 | 🟡 3/E1 | Export with HMAC `src/app/compliance/ComplianceService.ts:101`, `verifyExport` `src/app/compliance/ComplianceService.ts:110`; test `test/unit/Compliance.test.ts:488` | – |
| PI-03 | 🟡 2/E1 | 🟡 3/E1 | `erase` with proof `src/app/compliance/ComplianceService.ts:51`, read models `src/app/ProjectionEngine.ts:238`, no resurrection on rebuild `src/app/ProjectionEngine.ts:326`; test `test/unit/Compliance.test.ts:74` | operator: backup retention vs. deletion deadlines |
| AM-04 | 🔴 1/E1 | 🟡 3/E1 | SBOMs (see DEV-13) | – |

All other criteria keep their baseline rating. The remaining path to 🟢 is evidence over time (M4) and the organisational measures O-001 … O-009, plus the three repository settings marked ⚙ (see `C5-ROADMAP.md`, *Status*).

## Findings by domain (baseline)

### DEV — Development

#### DEV-01 · Policies for development/procurement — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** There is a security policy with a reporting channel (`SECURITY.md:7`) and contribution rules (`CONTRIBUTING.md`). TypeScript runs in strict mode (`tsconfig.base.json`, `"strict": true`). No linter or secure coding standard runs in CI (`.github/workflows/ci.yml:40-47`: typecheck, build, tests).
- **Target (C5):** Documented development policy with secure coding standards, technically enforced.
- **Gap:** There is no secure coding standard and no linter gate.
- **Measure:** → [T-008](C5-TODO.md#t-008)

#### DEV-03 · Policies for changes — 🔴 Maturity 1 / E0 · HIGH
- **Current state:** Changes go through pull requests (merge commits, e.g. PR #5). There is no PR template and no `CODEOWNERS`. Branch protection and rulesets could not be read (API: HTTP 403).
- **Gap:** A documented change procedure (categories, mandatory testing, approval, emergency) is missing. Whether a direct push to `main` is prevented is not evidenced.
- **Measure:** → [T-005](C5-TODO.md#t-005)

#### DEV-05 · Design documentation of security functions — 🟢 Maturity 3 / E2 · HIGH
- **Current state:** Encryption, integrity binding, key lifecycle, crypto-shredding, audit and fail-closed behaviour are described with inputs/outputs and error cases (`docs/C5.md`, section "Technical implementation"). The SQL privilege grants are commented in the code (`sql/eventstore.sql:489`). Everything is versioned in git.

#### DEV-06 · Risk assessment of changes — 🔴 Maturity 0 / E0 · HIGH
- **Current state:** There is no risk or impact section for changes and no rollback plan in the PR process.
- **Measure:** → [T-005](C5-TODO.md#t-005)

#### DEV-07 · Testing of changes — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** CI runs on every PR (`.github/workflows/ci.yml:3-7`) with unit tests on Node 22/24/26 (`ci.yml:19`), integration tests (`ci.yml:49`) and database tests against 8 real databases (`ci.yml:105`). The security functions have their own tests including error cases: fail-closed (`test/unit/Compliance.test.ts:54`), tampering with and relocation of ciphertext (`:91`), crypto-shredding (`:109`), KEK rotation (`:143`), injection defence (`test/backends/sqlite.test.ts:42`), fail-closed filters (`test/unit/ReadModelStores.test.ts`). C5 mode runs against every database (`test/support/contract.ts:184`).
- **Gap:** There is no SAST. Whether the checks are configured as required status checks is not evidenced. Actions logs are retained for only 90 days by default; Type 2 requires ≥ 12 months.
- **Measure:** → [T-007](C5-TODO.md#t-007), [T-012](C5-TODO.md#t-012)

#### DEV-08 · Logging of changes — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** The git history and the `CHANGELOG.md` generated automatically by semantic-release (`package.json:63`, configuration `package.json:108-140`) make releases traceable to commits.
- **Gap:** Commits are mostly unsigned (`git log --format=%G?`: 4 of 5 `N`). There is no build provenance for the published package.
- **Measure:** → [T-005](C5-TODO.md#t-005), [T-010](C5-TODO.md#t-010)

#### DEV-09 · Version control — 🟢 Maturity 3 / E2 · HIGH
- **Current state:** Code, SQL schema (`sql/eventstore.sql`), CI configuration (`.github/workflows/`) and dependencies (`package-lock.json`) are versioned. Releases are versioned and tagged via semantic-release (`package.json:112`, `tagFormat`).

#### DEV-10 · Approvals for production — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** Every push to `main` automatically publishes a package (`.github/workflows/publish.yml:3-6`). The job has minimal permissions (`publish.yml:8`, `publish.yml:18`), but no `environment` with required reviewers.
- **Gap:** There is no approval gate before publication.
- **Measure:** → [T-006](C5-TODO.md#t-006)

#### DEV-12 · Separation of environments — 🟢 Maturity 3 / E2 · HIGH
- **Current state:** CI uses only ephemeral test databases with test credentials (`ci.yml:109-161`). The release job uses only the short-lived `GITHUB_TOKEN` (`publish.yml:41-55`). There are no production secrets in the repo (`.npmrc` contains only the registry).

#### DEV-13 · Transparency of software components (SBOM) — 🔴 Maturity 0 / E0 · HIGH
- **Current state:** No SBOM is generated or archived. The only inventory is `package-lock.json`.
- **Measure:** → [T-009](C5-TODO.md#t-009)

#### DEV-14 · Third-party hardware/software — 🟡 Maturity 2 / E1 · HIGH
- **Current state:**
  - There is a lockfile, and `npm ci --ignore-scripts` prevents install scripts of dependencies (`ci.yml:35`, `publish.yml:41`).
  - Dependabot is set up for npm and Actions (`.github/dependabot.yml:3`, `:17`).
  - The drivers are not dependencies of the library but are integrated via `*Like` interfaces.
- **Gap:**
  - Actions are pinned to tags instead of SHAs (`ci.yml:23`).
  - The CI containers run on tags without digest (`ci.yml:55`, `ci.yml:111-147`).
  - The PostgREST download is not verified by checksum (`scripts/integration-env.sh:49`).
- **Measure:** → [T-011](C5-TODO.md#t-011)

#### DEV-15 · Exceptions in change management — 🔴 Maturity 0 / E0 · HIGH
- **Current state:** There is no documented hotfix or emergency procedure with retrospective approval.
- **Measure:** → [T-005](C5-TODO.md#t-005)

### OPS — Operations

#### OPS-10 · Policies for logging — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** An audit concept with fixed actions is defined (`src/ports/outbound/IAuditSink.ts`). The fail-closed behaviour when logging is in `src/app/compliance/ComplianceRuntime.ts:118`.
- **Gap:** The library writes errors directly with `console.error`, including `src/adapters/redis/RedisCacheService.ts:42` and `src/app/ProjectionEngine.ts:76`. There is no configurable logger and no redaction.
- **Measure:** → [T-014](C5-TODO.md#t-014)

#### OPS-11 · Derived data / account data — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** Audit entries contain no content; the scope appears only as a SHA-256 hash (`src/app/compliance/KeyManager.ts:18`). A test ensures that no plaintext data ends up in the audit (`test/unit/Compliance.test.ts`, "stores payload and metadata only encrypted").
- **Gap:** Error messages can carry values of cloud customer data into logs. For example, `src/adapters/elasticsearch/ElasticsearchReadModelStore.ts:69` passes on the Elasticsearch error as JSON, which can quote field values. Projection errors are also logged unfiltered (`ProjectionEngine.ts:76`).
- **Measure:** → [T-014](C5-TODO.md#t-014)

#### OPS-13 · SIEM — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** `JsonLinesAuditSink` outputs JSON Lines for log shippers and SIEM (`src/adapters/audit/JsonLinesAuditSink.ts:7`). Correlation and alerting lie with the operator.

#### OPS-14 · Retention/protection of logging data — 🟡 Maturity 2 / E1 · HIGH
- **Current state:**
  - `HashChainedAuditSink` chains the entries via SHA-256 (`HashChainedAuditSink.ts:9`), `verifyAuditChain` verifies the chain (`HashChainedAuditSink.ts:44`). A test evidences detection of modification, removal and reordering (`test/unit/Compliance.test.ts`, "HashChainedAuditSink").
  - Events are immutable in the database, provided the operator calls `es_protect_events()` (`sql/eventstore.sql:1061`).
  - `es_enable_audit()` sets up pgaudit (`sql/eventstore.sql:1103`).
- **Gap:** The last hash of the chain is not persisted; after a restart a new chain begins. There is no template for a scheduled verification of the chain.
- **Measure:** → [T-015](C5-TODO.md#t-015)

#### OPS-15 · Accountability — 🟡 Maturity 3 / E1 · HIGH
- **Current state:**
  - Every audit entry carries the `actor`, which is configurable (`src/app/compliance/ComplianceRuntime.ts:117`, option `actor`).
  - Every event carries `created_by` in plaintext (`src/domain/event.ts:28`). It is bound to the ciphertext (associated data, `support.ts:3`).
  - The evidence arises at the operator, namely in their audit sink.

#### OPS-17 · Availability of monitoring software — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** If the audit sink fails, the operation fails (fail-closed, `ComplianceRuntime.ts:118`). There are therefore no unlogged actions. There is no heartbeat or metric for the outage.
- **Measure:** → [T-015](C5-TODO.md#t-015)

#### OPS-18 · Handling of vulnerabilities — 🔴 Maturity 1 / E1 · HIGH
- **Current state:**
  - A reporting channel via GitHub Security Advisories is described (`SECURITY.md:7`).
  - Support of versions is defined (`SECURITY.md:3`).
  - Accepted advisories are documented (`SECURITY.md:23`).
- **Gap:** There are no CVSS-based severity levels with remediation deadlines and no tracking.
- **Measure:** → [T-013](C5-TODO.md#t-013)

#### OPS-25 · Vulnerability scans — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** `npm audit --omit=dev --audit-level=moderate` runs as a blocking CI step (`ci.yml:38`). Dependabot checks dependencies (`.github/dependabot.yml`).
- **Gap:** There is no SAST and no secret scan in the repo. Whether GitHub Secret Scanning is active is not evidenced.
- **Measure:** → [T-007](C5-TODO.md#t-007)

#### OPS-29 · Externally sourced components — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** The Node.js minimum is in `package.json` (`engines.node >= 22`). CI tests all three supported major versions (`ci.yml:19`). Dependabot updates the dependencies.
- **Gap:** EOL tracking for the supported database and driver versions is not documented. → [T-013](C5-TODO.md#t-013)

#### OPS-30/31 · Separation of datasets — 🔴 Maturity 1 / E0 · CRITICAL
- **Current state:**
  - The library has no notion of tenants.
  - Cryptographic separation is possible via `keyScope` (`ComplianceRuntime.ts`, option `keyScope`). Enforcement at database level is the responsibility of the operator (RLS warning: `sql/eventstore.sql:1525`; RLS on new installation: `sql/eventstore.sql:83`).
- **Gap:** There is no multi-tenant preset and no negative tests checking cross-tenant access.
- **Measure:** → [T-004](C5-TODO.md#t-004)

### IAM — Identity and access management

#### IAM-01 · Policy for access authorisations — 🟡 Maturity 2 / E1 · HIGH
- **Current state:**
  - All functions run as `SECURITY INVOKER` (`sql/eventstore.sql:489`).
  - The projection functions may only be called by `service_role` (`sql/eventstore.sql:1480`).
  - The key table has RLS and is accessible only to `service_role` (`sql/eventstore.sql:157`).
- **Gap:** There is no role model for the non-Supabase backends. → [T-003](C5-TODO.md#t-003)

#### IAM-06 · Privileged access rights — 🔴 Maturity 1 / E1 · CRITICAL
- **Current state:** The documentation recommends the `service_role` key on the server (README, section "Create the event store"). This key bypasses RLS completely.
- **Gap:** There are no least-privilege roles for writing, projecting and administering, and no negative tests for them.
- **Measure:** → [T-003](C5-TODO.md#t-003)

#### IAM-07 · Access to cloud customer data — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** Read accesses and exports are logged: `event.read` and `snapshot.read` (`ComplianceRuntime.ts`, `auditReads`), `data.export` (`ComplianceService.ts:65`). Approval and notification of customers lie with the operator.

### CRY — Cryptography

#### CRY-01 · Policy for cryptography — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** The algorithms follow BSI TR-02102-1: AES-256-GCM (`src/app/compliance/crypto.ts:59`), 96-bit random IV (`crypto.ts:60`), 128-bit tag. They are described in `docs/C5.md`. The cryptography policy of the service must be created by the operator.

#### CRY-01 (AC) · Post-quantum strategy — 🔴 Maturity 1 / E0 · LOW
- **Current state:** The symmetric algorithms (AES-256) are considered robust. The envelope format is versioned (`es_enc: 1`) and thus crypto-agile. Azure Key Vault, however, wraps via RSA-OAEP (`src/adapters/kms/KeyProviders.ts`, `AzureKeyVaultKeyProvider`). A crypto inventory and a PQC plan are missing.
- **Measure:** → [T-019](C5-TODO.md#t-019)

#### CRY-02 · Cryptographic change management — 🔴 Maturity 1 / E0 · HIGH
- **Current state:** The versioned envelope format (`es_enc`) enables migration. A procedure for algorithm changes, for instance for re-encrypting existing data, is missing.
- **Measure:** → [T-019](C5-TODO.md#t-019)

#### CRY-03 · Review of procedures — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** The procedure description is in `docs/C5.md`. The annual review is listed as a recurring obligation, but lies with the operator.

#### CRY-04 · Protection in transit — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** Only the Vault adapter enforces HTTPS (`src/adapters/kms/VaultTransitKeyProvider.ts:23`). For databases, Redis and Elasticsearch the library does not check TLS, not even in C5 mode.
- **Measure:** → [T-016](C5-TODO.md#t-016)

#### CRY-05 · Encryption of data at rest — 🟡 Maturity 3 / E1 · CRITICAL
- **Current state:**
  - In C5 mode, payload and metadata are encrypted as one envelope (`ComplianceRuntime.ts`, `encryptEvent`).
  - Snapshots are encrypted (`encryptSnapshot`), as are shared cache entries (`EncryptingCacheService.ts:10`).
  - Tests evidence that no plaintext is stored in the database: `test/unit/Compliance.test.ts` and the contract test against all databases (`test/support/contract.ts:184`).
- **Gap (E):** Ongoing evidence only arises if the CI runs are retained (→ T-012). Without compliance mode there is no application-level encryption (opt-in).

#### CRY-06 · Secure key generation — 🟡 Maturity 3 / E1 · CRITICAL
- **Current state:** DEKs (`KeyManager.ts:110`) and IVs (`crypto.ts:60`) come from the platform CSPRNG via the Web Crypto API (`crypto.getRandomValues`), key IDs from `crypto.randomUUID`; event IDs from `node:crypto` `randomBytes` (`src/adapters/shared/records.ts:10`).
- **Gap:** `Math.random` is used for identifiers without a security function:
  - Realtime topic (`src/adapters/supabase/SupabaseEventPublisher.ts:20`)
  - Index generation (`src/adapters/elasticsearch/ElasticsearchReadModelStore.ts:82`)
  - Backoff jitter (`src/adapters/dynamodb/DynamoDbEventRepository.ts:139`)

  This is not key material. To avoid follow-up questions, the CSPRNG should nevertheless be used throughout. → [T-017](C5-TODO.md#t-017)

#### CRY-07 · Key rotation — 🟡 Maturity 3 / E1 · HIGH
- **Current state:** DEKs rotate automatically after `dataKeyRotationDays`, 90 days by default (`KeyManager.ts:45`). Re-wrapping with the current KEK is done by `rewrapAll` (`KeyManager.ts:82`), logged as `key.rewrap`. A test evidences rotation and the decommissioning of the old KEK (`test/unit/Compliance.test.ts:143`). The KEK rotation itself is triggered by the operator.

#### CRY-09/10 · Key provisioning and storage — 🟡 Maturity 2 / E1 · CRITICAL
- **Current state:**
  - With AWS, Azure, GCP and Vault, the KEK does not leave the KMS (`src/adapters/kms/`).
  - DEKs are stored only wrapped; unwrapped DEKs remain in memory for at most `dataKeyCacheMs` (`KeyManager.ts:46`).
  - Without a key provider, the event store does not start (`ComplianceRuntime.ts:81-83`).
- **Gap:** `LocalKeyProvider` (`LocalKeyProvider.ts:10`) is not blocked in C5 mode. A KEK in process memory does not satisfy CRY-10.
- **Measure:** → [T-001](C5-TODO.md#t-001)

#### CRY-12/14 · Status changes, secure deactivation — 🟡 Maturity 3 / E1 · CRITICAL
- **Current state:** `shred()` destroys the keys of a scope (`KeyManager.ts:73`) and logs `key.shred`. A test evidences this (`test/unit/Compliance.test.ts:109`).

#### CRY-13 · Compromised keys — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** A KEK change followed by `rotateKeyEncryptionKeys()` is possible. For a compromised DEK, however, a procedure for re-encrypting affected data is missing. → [T-019](C5-TODO.md#t-019)

#### CRY-17 · Lifecycle — 🟡 Maturity 3 / E1 · HIGH
- **Current state:** The lifecycle is logged without gaps: `key.create`, `key.rewrap`, `key.shred` with key ID and scope hash (`KeyManager.ts`).

#### CRY-18/19 · External KMS, customer-managed keys — 🟡 Maturity 3 / E1 · HIGH
- **Current state:** There are adapters for AWS KMS (with EncryptionContext, `AwsKmsKeyProvider.ts:23`), Azure Key Vault/Managed HSM, Google Cloud KMS (with AAD) and Vault Transit. BYOK is possible via the KMS. Logging of KMS usage takes place in the operator's KMS.

### COS — Communication security

#### COS-01 · Technical safeguards (input validation) — 🟡 Maturity 3 / E1 · HIGH
- **Current state:**
  - SQL identifiers are permitted only as simple names (`src/adapters/sql/SqlClient.ts:21`), as are Mongo field names (`src/adapters/mongodb/MongoClient.ts:92`). All values are passed as parameters.
  - Filters fail closed (`src/domain/readModel.ts:120`).
  - `es_project` blocks event tables including partitions (`sql/eventstore.sql:881`).
  - Tests: `test/backends/sqlite.test.ts:42`, `test/unit/ReadModelStores.test.ts`.

#### COS-08 · Policies for data transmission — 🔴 Maturity 1 / E1 · HIGH
- **Current state / Gap:** as for CRY-04. → [T-016](C5-TODO.md#t-016)

### PSS — Product safety and security for cloud customers

#### PSS-02 · Identification of vulnerabilities — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** Tests, the audit gate (`ci.yml:38`) and Dependabot are in place. SAST and an external penetration test are missing. → [T-007](C5-TODO.md#t-007)

#### PSS-03 · Information on known vulnerabilities — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** Accepted advisories are documented in `SECURITY.md:23`. Advisories with CVE, CVSS and EPSS, a customer information process and CSAF are missing.
- **Measure:** → [T-013](C5-TODO.md#t-013)

#### PSS-04 · Error handling and logging — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** Audit entries record who accessed which aggregates and when; they are tamper-evident and contain no content. There is no interface through which customers can query their own audit entries.
- **Measure:** → [T-018](C5-TODO.md#t-018)

#### PSS-09 · Authorisation mechanisms — 🟡 Maturity 2 / E1 · HIGH
- **Current state:** The functions run as `SECURITY INVOKER`, so RLS applies (`sql/eventstore.sql:489`). New installations get RLS (`sql/eventstore.sql:83`). The privileges of the projection functions are restricted (`sql/eventstore.sql:1480`). The policies are written by the operator.

### PI — Portability and deletion

#### PI-01 · Input/output interfaces — 🟡 Maturity 3 / E1 · HIGH
- **Current state:** `exportAggregate()` returns the events decrypted as JSON and logs `data.export` (`ComplianceService.ts:65`). Integrity validation for the export (hash or signature) is missing. → [T-020](C5-TODO.md#t-020)

#### PI-03 · Secure deletion of data — 🟡 Maturity 2 / E1 · CRITICAL
- **Current state:** `shred()` renders events unreadable, deletes snapshots and clears the caches (`ComplianceService.ts`, `shred`). The effect on backups depends on their retention or on the destruction of the KEK (`docs/C5.md`).
- **Gap:** **Read models** (projections) persist. There is also no proof of deletion for the customer across all stores.
- **Measure:** → [T-002](C5-TODO.md#t-002)

### AM — Asset management

#### AM-04 · Software inventory — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** `package-lock.json` serves as the inventory. There is no SBOM per release. → [T-009](C5-TODO.md#t-009)

#### AM-09 · Classification and labelling — 🟡 Maturity 3 / E1 · HIGH
- **Current state:** Event types are classified (`ComplianceRuntime.ts:112`); the level is labelled in `metadata.es_classification`. A test evidences this (`test/unit/Compliance.test.ts:84`). The annual review of the levels lies with the operator.

### SIM — Security incident management

#### SIM-01 · Policy for security incidents — 🔴 Maturity 1 / E1 · HIGH
- **Current state:** There is only the reporting channel in `SECURITY.md:7`. The process for incidents in the library (assessment, fix, notification of users) is missing. → [T-013](C5-TODO.md#t-013)

## Not applicable

| Criterion | Justification |
|---|---|
| DEV-02 | No outsourced development identifiable. Confirmation: see open questions. |
| DEV-11 | The library does not operate development or test environments; the CI databases are ephemeral containers. |
| OPS-01…05 | Capacity and malware protection concern the operator's runtime environment. |
| OPS-06…09 | Data backup lies with the operator. Important for them: back up the key store as well and test the restore including the key store (`docs/C5.md`). |
| OPS-12 | Retention and deletion of logs in the operator's SIEM |
| OPS-26, OPS-34/35 | No images or containers are delivered. |
| IAM-02…05, IAM-08/09 | The library does not manage identities or passwords. |
| CRY-08, CRY-15 | No certificates and no pre-shared keys are managed. |
| CRY-16 | Continuity of key management: backup of key store and KMS lies with the operator. |
| COS-02…07 | Network and topology of the operator |
| PSS-05…08, PSS-10/11 | Authentication, session and passwords lie in the application or with Supabase Auth; no SDN, no images |
| PSS-12 | The region of database, KMS and backups is chosen by the operator. |
| PI-02 | Contractual arrangements of the operator |

## Open questions for the cloud service provider

1. Which cloud service uses the library? With which service model and operating model (Supabase, hyperscaler, own infrastructure), and with which target attestation date?
2. Which branch protection or rulesets apply to `main`? Are there required reviews, required status checks, a ban on force pushes and a requirement for signed commits? This could not be read via the integration (HTTP 403).
3. Are GitHub Secret Scanning, Push Protection and Dependabot Security Alerts active? How long are Actions logs retained?
4. Which KMS and which region are intended, and who manages the KEK (provider or customer, BYOK)?
5. Into which SIEM does the audit log flow, with which retention and which access protection?
6. How long are database backups (including key store) retained? The effectiveness of crypto-shredding in backups depends on this.
7. Is the service multi-tenant, and how are tenants separated (database, schema, RLS, keys)?
8. Who publishes the package and who uses it? Are there external contributors (DEV-02)?
