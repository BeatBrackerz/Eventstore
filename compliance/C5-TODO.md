# C5 Measures — @beatbrackerz/eventstore · As of 2026-12-15 · Commit 0989a07

Basis: [C5-AUDIT.md](C5-AUDIT.md). Each task produces an **evidence artefact**, the deliverable for the attestation. Effort in person days (PD): S ≤ 1 · M 1–3 · L 3–10 · XL > 10. The IDs remain stable across subsequent runs.

| ID | Title | C5 | Crit. | Effort | Milestone | Status |
|---|---|---|---|---|---|---|
| T-001 | Block LocalKeyProvider in C5 production operation | CRY-09, CRY-10 | CRITICAL | S (0.5 PD) | M0 | done (PR #8) |
| T-002 | Extend crypto-shredding to read models + proof of erasure | PI-03 | CRITICAL | M (2 PD) | M0 | done (PR #8) |
| T-003 | Least-privilege database roles instead of `service_role` | IAM-01, IAM-06 | CRITICAL | M (3 PD) | M0 | done (PR #8) |
| T-004 | Tenant separation: preset + negative tests | OPS-30, OPS-31 | CRITICAL | M (2 PD) | M0 | done (PR #8) |
| T-005 | Change management: ruleset, PR template, CODEOWNERS, hotfix procedure | DEV-03, DEV-06, DEV-08, DEV-15 | HIGH | S (1 PD) | M1 | done in code (PR #8) – ⚙ import the ruleset |
| T-006 | Approval gate for releases | DEV-10 | HIGH | S (0.5 PD) | M1 | done in code (PR #8) – ⚙ set required reviewers of the `release` environment |
| T-007 | SAST and secret scan as required checks | DEV-07, OPS-25, PSS-02 | HIGH | S (1 PD) | M1 | done (PR #8) – ⚙ enable GitHub secret scanning and push protection |
| T-008 | Secure coding standard and linter gate | DEV-01 | HIGH | M (1.5 PD) | M1 | done (PR #8) – linter: oxlint (TypeScript 7 has no JS API for ESLint) |
| T-009 | Generate and archive an SBOM per release | DEV-13, AM-04 | HIGH | S (1 PD) | M1 | done (PR #8) |
| T-010 | Build provenance for published packages | DEV-08, DEV-14 | HIGH | S (1 PD) | M1 | done (PR #8) |
| T-011 | Pin and verify actions, images and downloads | DEV-14 | HIGH | S (1 PD) | M1 | done (PR #8) |
| T-012 | Retain CI evidence for ≥ 12 months | DEV-07, CRY-05 (E2) | HIGH | S (0.5 PD) | M1 | done (PR #8) |
| T-013 | Vulnerability and incident process for the library | OPS-18, OPS-29, PSS-03, SIM-01 | HIGH | S (1 PD) | M1 | done (PR #8) |
| T-016 | TLS enforcement in C5 mode | CRY-04, COS-08 | HIGH | M (2 PD) | M1 | done (PR #8) |
| T-019 | Crypto change procedure, crypto inventory, PQC plan | CRY-02, CRY-13, CRY-01 (AC) | HIGH | S (1 PD) | M1 | done (PR #8) – re-encryption in place is not possible (events are immutable): rotate, then erase and re-write if needed |
| T-014 | Configurable logger with redaction | OPS-10, OPS-11 | HIGH | M (2 PD) | M2 | done (PR #8) |
| T-015 | Persistently anchor the audit chain + monitoring | OPS-14, OPS-17 | HIGH | M (1.5 PD) | M2 | done (PR #8) |
| T-017 | CSPRNG for all generated identifiers | CRY-06 | HIGH | S (0.5 PD) | M1 | done (PR #8) |
| T-018 | Audit store with customer query | PSS-04 | HIGH | M (2 PD) | M3 | done (PR #8) |
| T-020 | Integrity proof for data exports | PI-01 | HIGH | S (1 PD) | M3 | done (PR #8) – HMAC with a data key; KMS signatures not needed |
| O-001…O-009 | Organisational (outside the code) | see below | – | – | M2–M4 | open (operator) |

## Immediate measures (CRITICAL)

### T-001
**Block LocalKeyProvider in C5 production operation**
- **C5:** CRY-09, CRY-10 · **Criticality:** CRITICAL · **Effort:** S (0.5 PD)
- **Current state:** `LocalKeyProvider` holds the KEK in process memory (`src/adapters/kms/LocalKeyProvider.ts:10`). It is not blocked in C5 mode (`src/app/compliance/ComplianceRuntime.ts:81`).
- **Implementation:**
  1. Extend `IKeyProvider` with `readonly kind: 'kms' | 'local'`. All KMS adapters return `'kms'`, `LocalKeyProvider` returns `'local'`.
  2. In mode `c5`, `ComplianceRuntime` rejects providers with `'local'`. The exception is `compliance.allowLocalKeys: true`, intended for tests and development; this exception is logged at startup as audit entry `config.warning`.
  3. Extend the unit test "fails closed" with this case.
- **Acceptance criterion (auditable):** An event store with `mode: 'c5'` and `LocalKeyProvider` without the exception does not start. The CI test proves this.
- **Evidence artefact:** Test case in `test/unit/Compliance.test.ts`, CI run, note in `docs/C5.md`
- **Status:** done (PR #8)

### T-002
**Extend crypto-shredding to read models + proof of erasure**
- **C5:** PI-03 · **Criticality:** CRITICAL · **Effort:** M (2 PD)
- **Current state:** `shred()` makes events unreadable and deletes snapshots and caches. Afterwards, however, read models still contain decrypted cloud customer data (`docs/C5.md`, shared responsibility item 4).
- **Implementation:**
  1. Projection definitions get the optional handler `onShred(target, ctx)`. It deletes or anonymises the rows of the aggregate or scope, with default behaviour `ctx.delete` per collection and aggregate key.
  2. `shred()` calls the handlers and persists their changes with the respective store.
  3. `shred()` returns a **proof of erasure**: scope hash, timestamp, number of destroyed keys, deleted snapshots, affected read-model collections. In addition, the audit entry `data.erasure` is written.
  4. Contract test: after `shred()`, no read model contains data of the aggregate any more.
- **Acceptance criterion:** After `shred()`, a full-text search for the test datum (e.g. a name) finds no hit in events, snapshots, caches or read models. The proof of erasure is returned and logged.
- **Evidence artefact:** Contract test for all backends, audit entry `data.erasure`, documentation of the proof of erasure
- **Status:** done (PR #8)

### T-003
**Least-privilege database roles instead of `service_role`**
- **C5:** IAM-01, IAM-06 · **Criticality:** CRITICAL · **Effort:** M (3 PD)
- **Current state:** The documentation recommends the `service_role` key, which bypasses RLS (README, "Create the event store"). There is no role model for SQL and NoSQL backends.
- **Implementation:**
  1. `sql/roles.sql` (PostgreSQL/Supabase) with three roles:
     - `es_writer`: `es_append_events`, `es_load_stream`, `es_aggregate_stats`, `select` on own streams, read and create `es_keys`
     - `es_projector`: `es_read_all`, `es_project`, `es_reset_projection`, read-model tables
     - `es_admin`: administrative functions, delete and update `es_keys`
  2. `sqlRoles(dialect)` for MySQL and SQL Server with the same three roles.
  3. Document minimum privileges for MongoDB, DynamoDB (IAM policy JSON), Firestore (security rules) and Redis (ACL).
  4. Integration test with negative cases: `es_writer` can neither `es_read_all` nor `shred`; `es_projector` cannot append events.
- **Acceptance criterion:** With the role `es_writer`, calls to `es_read_all` and deletion in `es_keys` demonstrably fail with a permission error (CI test). The README recommends the roles instead of `service_role`.
- **Evidence artefact:** `sql/roles.sql`, integration test, updated README and `docs/C5.md`
- **Dependency:** –
- **Status:** done (PR #8)

### T-004
**Tenant separation: preset + negative tests**
- **C5:** OPS-30, OPS-31 · **Criticality:** CRITICAL · **Effort:** M (2 PD)
- **Current state:** The library has no notion of tenants. `keyScope` allows separation, but neither enforces nor proves it.
- **Implementation:**
  1. Preset `keyScope: byTenant('tenant_id')`: the scope is derived from `metadata.tenant_id`. If the tenant is missing, the append fails (fail-closed).
  2. Option `compliance.requireTenant: true`: read APIs require a tenant context (`tenant: () => string`) and filter or check it. Decryption happens only if the key scope belongs to the current tenant.
  3. Template for RLS policies on `tenant_id` (Supabase/PostgreSQL) with negative test.
  4. Negative tests: tenant A can neither read nor decrypt events of tenant B. A key of B is rejected in the context of A.
- **Acceptance criterion:** A cross-tenant read and decryption attempt demonstrably fails with an error in CI and is logged as `access.denied`.
- **Evidence artefact:** Test cases, RLS template, documentation of tenant separation
- **Status:** done (PR #8)

## Basic criteria

### DEV — Development

### T-005
**Change management: ruleset, PR template, CODEOWNERS, hotfix procedure**
- **C5:** DEV-03, DEV-06, DEV-08, DEV-15 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** There is no PR template and no CODEOWNERS. Branch protection is not evidenced (API: HTTP 403). Commits are mostly unsigned.
- **Implementation:**
  1. Ruleset for `main` with:
     - mandatory PR and 1 review (2 for security-relevant paths)
     - all CI jobs as required status checks
     - prohibition of force push and deletion
     - mandatory signed commits
  2. `.github/pull_request_template.md` with change category (standard/security/emergency), risk assessment, test evidence and rollback plan.
  3. `CODEOWNERS`: `src/app/compliance/`, `src/adapters/kms/`, `sql/` and `.github/` require owner review.
  4. Extend `CONTRIBUTING.md` with the hotfix procedure: emergency PR with retrospective review within 2 working days, ticket as evidence.
  5. Export the ruleset as JSON and version it (`compliance/evidence/ruleset-main.json`).
- **Acceptance criterion:** A direct push to `main` is rejected. A PR without review or with red CI cannot be merged. The exported ruleset is available with a date.
- **Evidence artefact:** Ruleset export, PR template, CODEOWNERS, merge history
- **Status:** done in code (PR #8) – ⚙ import the ruleset

### T-006
**Approval gate for releases**
- **C5:** DEV-10 · **Criticality:** HIGH · **Effort:** S (0.5 PD)
- **Current state:** Every push to `main` publishes automatically (`.github/workflows/publish.yml:3-6`).
- **Implementation:**
  1. GitHub environment `release` with a required reviewer (not the PR author).
  2. Add `environment: release` to the release job.
  3. Record the approval criteria in `CONTRIBUTING.md`.
- **Acceptance criterion:** A release run visibly waits for approval. The deployment history shows the approver and the timestamp.
- **Evidence artefact:** Environment configuration, deployment history
- **Status:** done in code (PR #8) – ⚙ set required reviewers of the `release` environment

### T-007
**SAST and secret scan as required checks**
- **C5:** DEV-07, OPS-25, PSS-02 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** There is no SAST. The only vulnerability gate is `npm audit` (`.github/workflows/ci.yml:38`).
- **Implementation:**
  1. CodeQL workflow (`javascript-typescript`, query suite `security-extended`), triggered on PRs and weekly.
  2. Gitleaks job with `--exit-code 1`.
  3. Enable GitHub secret scanning with push protection.
  4. Register both jobs as required checks (T-005).
- **Acceptance criterion:** A test PR with an embedded secret or an SQL injection is demonstrably blocked.
- **Evidence artefact:** CodeQL and Gitleaks runs, code scanning alerts with handling history
- **Dependency:** T-005
- **Status:** done (PR #8) – ⚙ enable GitHub secret scanning and push protection

### T-008
**Secure coding standard and linter gate**
- **C5:** DEV-01 · **Criticality:** HIGH · **Effort:** M (1.5 PD)
- **Current state:** TypeScript runs in strict mode, but without a linter and without a documented standard.
- **Implementation:**
  1. `docs/SECURE-CODING.md` with these rules:
     - pass values only as parameters
     - identifiers only via `quoteIdentifier`/`mongoName`
     - no content in logs or error messages
     - CSPRNG only
     - fail-closed validation
     - cryptography only via `src/app/compliance/`
  2. ESLint with `typescript-eslint` (strict) and `eslint-plugin-security`, plus `no-restricted-syntax` against `Math.random` and `console.*` in `src/`.
  3. Register the lint job as a required check.
- **Acceptance criterion:** A violation, such as `console.log` with payload or `Math.random`, breaks the build.
- **Evidence artefact:** Standard document, lint configuration, CI runs
- **Dependency:** T-017 (fix existing findings)
- **Status:** done (PR #8) – linter: oxlint (TypeScript 7 has no JS API for ESLint)

### T-009
**Generate and archive an SBOM per release**
- **C5:** DEV-13, AM-04 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** There is no SBOM; `package-lock.json` is the only inventory.
- **Implementation:**
  1. Generate an SBOM in the release job: `npx @cyclonedx/cyclonedx-npm --omit dev --output-format JSON` (CycloneDX 1.6, cf. BSI TR-03183-2).
  2. Attach the SBOM as an asset to the GitHub release and ship it in the package under `sbom/`.
  3. Additionally generate an SBOM including dev dependencies as a CI artefact, for the supply chain of the build process.
- **Acceptance criterion:** Every release from the cut-off date onwards has an SBOM file whose component list matches `package-lock.json`.
- **Evidence artefact:** Release assets, package contents
- **Status:** done (PR #8)

### T-010
**Build provenance for published packages**
- **C5:** DEV-08, DEV-14 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** There is no provenance and no signature for the package.
- **Implementation:**
  1. `actions/attest-build-provenance` for the packed tarball, plus the permissions `id-token: write` and `attestations: write` in the release job.
  2. Document in `SECURITY.md` how the provenance can be verified (`gh attestation verify`).
- **Acceptance criterion:** `gh attestation verify <tarball> --repo beatbrackerz/eventstore` succeeds for every release.
- **Evidence artefact:** Attestation per release
- **Dependency:** T-006
- **Status:** done (PR #8)

### T-011
**Pin and verify actions, images and downloads**
- **C5:** DEV-14 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:**
  - Actions are pinned to tags (`.github/workflows/ci.yml:23`).
  - The CI images run without a digest (`ci.yml:55`, `ci.yml:111-147`).
  - The PostgREST download is executed without a checksum (`scripts/integration-env.sh:49`).
- **Implementation:**
  1. Switch all `uses:` to commit SHAs with a version comment; Dependabot updates them (`.github/dependabot.yml:17`).
  2. Specify images as `image@sha256:…`.
  3. Verify the PostgREST download via `sha256sum -c`; the checksum is versioned in the script.
- **Acceptance criterion:** `grep -E 'uses: .*@v[0-9]'` returns no hits. A tampered archive makes the script abort.
- **Evidence artefact:** Workflows, script, Dependabot PRs
- **Status:** done (PR #8)

### T-012
**Retain CI evidence for ≥ 12 months**
- **C5:** DEV-07, CRY-05 (evidence E2) · **Criticality:** HIGH · **Effort:** S (0.5 PD)
- **Current state:** Logs and artefacts of the Actions are retained for 90 days by default. That is not sufficient for Type 2.
- **Implementation:**
  1. Upload the Vitest JUnit report (`--reporter=junit`) per job as an artefact.
  2. Create a monthly workflow that archives the month's reports as a release asset or in WORM storage. Alternatively, set artefact retention to the maximum and additionally export.
- **Acceptance criterion:** For every month of the observation period there is a test report that shows the C5 tests (encryption, shredding, integrity).
- **Evidence artefact:** Monthly archives of the test reports
- **Status:** done (PR #8)

### OPS / PSS / SIM — Vulnerabilities and incidents

### T-013
**Vulnerability and incident process for the library**
- **C5:** OPS-18, OPS-29, PSS-03, SIM-01 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** There is a reporting channel (`SECURITY.md:7`), but no deadlines, no severity levels and no process for informing customers.
- **Implementation:**
  1. Extend `SECURITY.md` with the following items:
     - rating according to CVSS 4.0
     - remediation deadlines: critical 7 days, high 30, medium 90, low next release
     - publication as a GitHub Security Advisory with CVE
     - informing users via release notes and advisory
  2. Evaluate Dependabot alerts daily (PSS-03); evidence is the alert history and the labels.
  3. Add a support matrix with EOL dates for Node.js, databases and drivers (OPS-29).
  4. Describe the incident workflow for the library: triage, fix, advisory, post-mortem.
- **Acceptance criterion:** For every vulnerability, the report date, severity, deadline and remediation date are traceable via advisories or issues.
- **Evidence artefact:** `SECURITY.md`, advisory and alert history
- **Status:** done (PR #8)

### CRY / COS — Transmission and cryptographic procedures

### T-016
**TLS enforcement in C5 mode**
- **C5:** CRY-04, COS-08 · **Criticality:** HIGH · **Effort:** M (2 PD)
- **Current state:** Only Vault enforces HTTPS (`src/adapters/kms/VaultTransitKeyProvider.ts:23`). For databases, Redis and Elasticsearch the library does not check TLS.
- **Implementation:**
  1. The executors and client factories get a `requireTls` option. It is the default in C5 mode.
  2. Check per driver:
     - `pg`: `ssl` set and `rejectUnauthorized !== false`
     - `mysql2`: `ssl` set
     - `mssql`: `options.encrypt` set and `trustServerCertificate` not set
     - `ioredis`: `tls` set
     - MongoDB: `tls=true` or Atlas URI
     - Elasticsearch, Supabase: `https:`
  3. Exceptions only for `localhost` and with explicit `allowInsecureTransport`, logged in the audit.
  4. Document TLS minimum version 1.2 (1.3 recommended, according to TR-02102-2).
- **Acceptance criterion:** A C5 event store with an unencrypted database connection to a non-localhost host does not start (test).
- **Evidence artefact:** Tests, documentation
- **Status:** done (PR #8)

### T-019
**Crypto change procedure, crypto inventory, PQC plan**
- **C5:** CRY-02, CRY-13, CRY-01 (AC) · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** The envelope format is versioned (`es_enc: 1`), but a procedure for algorithm changes or DEK compromise is missing, as is a PQC plan.
- **Implementation:**
  1. `compliance.reencryptScope(scope)`: re-encrypt the events and snapshots of a scope with a new DEK. For immutable events this is done by copying into a new format. Beforehand: check feasibility under immutability and, if necessary, document it as shred plus re-import.
  2. Crypto inventory in `docs/C5.md`: algorithms, key lengths, places of use, quantum resistance. AES-256 is considered robust; RSA-OAEP on Azure (KEK wrap) is not quantum-resistant, so prefer Managed HSM with `A256KW`.
  3. Describe the workflow of an algorithm change: new `es_enc` version, reading both versions, migration.
- **Acceptance criterion:** A documented, tested workflow for DEK compromise exists, as does a dated crypto inventory.
- **Evidence artefact:** Documentation, test
- **Status:** done (PR #8) – re-encryption in place is not possible (events are immutable): rotate, then erase and re-write if needed

### OPS — Logging

### T-014
**Configurable logger with redaction**
- **C5:** OPS-10, OPS-11 · **Criticality:** HIGH · **Effort:** M (2 PD)
- **Current state:**
  - The library writes via `console.error` (among others `src/adapters/redis/RedisCacheService.ts:42`, `src/app/AggregateCache.ts:301`, `src/app/ProjectionEngine.ts:76`).
  - The Elasticsearch error is passed on as JSON and may contain field values (`src/adapters/elasticsearch/ElasticsearchReadModelStore.ts:69`).
- **Implementation:**
  1. Option `logger` (interface `{ warn, error }`), default `console`. In C5 mode only the error class and code are logged, no messages from third-party systems.
  2. Reduce Elasticsearch errors to `type` and `reason` without value previews.
  3. Projection errors: log event ID and type, but no payload.
  4. Test: produce error paths with a personal test datum and check the log for its absence.
- **Acceptance criterion:** No test datum (name, IBAN) appears in the log in any error path. CI proves this.
- **Evidence artefact:** Test, documentation
- **Status:** done (PR #8)

### T-015
**Persistently anchor the audit chain + monitoring**
- **C5:** OPS-14, OPS-17 · **Criticality:** HIGH · **Effort:** M (1.5 PD)
- **Current state:** `HashChainedAuditSink` starts a new chain after every restart (`src/adapters/audit/HashChainedAuditSink.ts:9`). Verification of the chain is not planned, and there is no metric for failure of the sink.
- **Implementation:**
  1. Optional `anchorStore` (e.g. a table `es_audit_anchor`) for the last hash. On startup, the chain continues from there.
  2. An example job (cron/pg_cron/Lambda) that runs `verifyAuditChain` daily over the SIEM export and alerts on a break.
  3. Hook `onAuditFailure` for metrics and alerting.
- **Acceptance criterion:** A chain spanning a restart can be verified without gaps (test). The daily verification produces a dated result.
- **Evidence artefact:** Daily verification logs, test
- **Dependency:** – (the anchor store is independent of the audit store from T-018)
- **Status:** done (PR #8)

### T-017
**CSPRNG for all generated identifiers**
- **C5:** CRY-06 · **Criticality:** HIGH · **Effort:** S (0.5 PD)
- **Current state:** `Math.random` is used in `src/adapters/supabase/SupabaseEventPublisher.ts:20`, `src/adapters/elasticsearch/ElasticsearchReadModelStore.ts:82` and `src/adapters/dynamodb/DynamoDbEventRepository.ts:139`. These are identifiers and jitter, not key material.
- **Implementation:** Switch to `randomUUID()` or `randomInt()` from `node:crypto`. The lint rule from T-008 prevents regressions.
- **Acceptance criterion:** `grep -rn "Math.random" src` returns no hits.
- **Evidence artefact:** Commit, lint rule
- **Status:** done (PR #8)

### PSS / PI — Customer interface

### T-018
**Audit store with customer query**
- **C5:** PSS-04 · **Criticality:** HIGH · **Effort:** M (2 PD)
- **Current state:** Audit entries only go to a sink. Customers cannot query their entries.
- **Implementation:**
  1. `SqlAuditSink`/`SupabaseAuditSink`: append-only table `es_audit` with a trigger against `UPDATE` and `DELETE`, RLS per tenant.
  2. Query `compliance.queryAudit({ aggregate?, from?, to?, tenant })`, filtered to the caller's tenant.
  3. Export as JSON Lines for customers' SIEMs.
- **Acceptance criterion:** A customer only sees entries relating to their data (negative test). Entries cannot be modified, not even via SQL without the admin role.
- **Evidence artefact:** Table, tests, API documentation
- **Dependency:** T-003, T-004
- **Status:** done (PR #8)

### T-020
**Integrity proof for data exports**
- **C5:** PI-01 · **Criticality:** HIGH · **Effort:** S (1 PD)
- **Current state:** `exportAggregate()` returns JSON without an integrity proof (`src/app/compliance/ComplianceService.ts:65`).
- **Implementation:**
  1. The export contains a SHA-256 over the canonical content and optionally a signature via KMS (`IKeyProvider.sign?`).
  2. Function `verifyExport()` for verification.
  3. Format description (JSON Schema) in `docs/`.
- **Acceptance criterion:** A modified export file is rejected by `verifyExport()` (test).
- **Evidence artefact:** Test, JSON Schema
- **Status:** done (PR #8) – HMAC with a data key; KMS signatures not needed

## Additional criteria (extension)

Covered in T-019 (CRY-01 AC, PQC). Further additional criteria:
- PSS-02 AC: annual external penetration test of the crypto layer
- PSS-03 AC: CSAF 2.0 / BSI TR-03191

Both are the responsibility of the operator (O-004, O-008).

## Organisational (outside the code)

These items cannot be evidenced in the repo and must be provided outside it. They do not count against the technical maturity level.

| ID | Topic | C5 | Evidence outside the repo |
|---|---|---|---|
| O-001 | ISMS, information security and cryptography policy | OIS-01, OIS-02, SP-01, CRY-01 | Policy documents with approval |
| O-002 | Risk assessment incl. this library as a component | OIS-07, OIS-08, OIS-09 | Risk register |
| O-003 | Restore test incl. key store and KMS access | OPS-08, CRY-16 | Test record with RTO/RPO and decrypted sample |
| O-004 | Penetration test (application incl. crypto layer) | OPS-22, PSS-02 AC | Report + follow-up |
| O-005 | Management of subservice organisations (KMS, database, hosting) | SSO, OIS-03 | Service provider register, their C5/ISO 27001 evidence |
| O-006 | BCM incl. KMS outage | BCM-01…04 | BIA, contingency plan, exercise record |
| O-007 | Training on secure coding and cryptography | HR-03, DEV-04 | Training records |
| O-008 | Incident response for the service (incl. key compromise) | SIM-01…06, CRY-13 | Process, incident records, post-mortems |
| O-009 | Region and jurisdiction of database, KMS and backups | PSS-12, GC-01 | Contract, configuration evidence |
