# C5 Roadmap — @beatbrackerz/eventstore · As of 2026-12-15 · Commit 0989a07

## Status (2026-12-15)

| Milestone | Code | Remaining |
|---|---|---|
| M0 – Stop the bleeding | ✅ done (PR #8) | – |
| M1 – Pipeline and supply chain | ✅ done (PR #8) | ⚙ repository settings: import `compliance/evidence/ruleset-main.json` (Settings → Rules → Rulesets → Import); required reviewers for the environment `release` (Settings → Environments); enable secret scanning and push protection (Settings → Code security) |
| M2 – Operations with evidence | ✅ code done (PR #8) | operator: O-001, O-003, O-005, O-006, O-008; daily `verifyAuditTrail()` job; alerting on `onAuditFailure` |
| M3 – Customer interface | ✅ code done (PR #8) | operator: O-004 penetration test, O-009 region |
| M4 – Type 2 observation period | ⏳ starts once the settings above are made | evidence accumulates automatically: monthly archive (`evidence.yml`), SBOM and provenance per release, audit trail |

Re-assessment: 0 🔴, 50 🟡, 3 🟢 of 53 criteria (`C5-AUDIT.md`, *Re-assessment*). 🟡 now mostly means maturity 3 with evidence E1: the controls are implemented and enforced, their evidence has to accumulate over the observation period.

Basis: [C5-AUDIT.md](C5-AUDIT.md) (17 🔴, 33 🟡, 3 🟢 across 53 assessed criteria) and [C5-TODO.md](C5-TODO.md). Each milestone ends in a verifiable state. Effort in person days (PD), calculated from the individual tasks. Start date: assumed 2027-01-04 (first working day of 2027); target attestation date still open (see open questions in the audit).

## Overview

| Milestone | Period (assumed) | ToDos | Effort | Exit criterion |
|---|---|---|---|---|
| M0 — Stop the bleeding | CW 1–3 2027 | T-001, T-002, T-003, T-004 | 7.5 PD | All CRITICAL findings of the library remediated and evidenced by CI tests |
| M1 — Pipeline and supply chain | CW 3–8 2027 | T-005, T-006, T-007, T-008, T-009, T-010, T-011, T-012, T-013, T-016, T-017, T-019 | 12.0 PD | Every merge and every release automatically produces dated evidence; all 🔴 remediated |
| M2 — Operations with evidence | CW 8–12 2027 | T-014, T-015 + O-001, O-003, O-005, O-006, O-008 | 3.5 PD (code) | Logging redacted and chained, verified daily; operator processes documented |
| M3 — Customer interface | CW 12–16 2027 | T-018, T-020 + O-004, O-009 | 3.0 PD (code) | Customers can retrieve and verify audit entries and exports themselves |
| M4 — Type 2 observation period | from CW 17 2027, 6–12 months | no new measures | ongoing | Evidence complete without gaps over the entire period |
| **Total code** | | 20 ToDos | **26.0 PD** | |

The PD totals in the table are calculated as follows:
- M0 = 0.5 + 2 + 3 + 2
- M1 = 1 + 0.5 + 1 + 1.5 + 1 + 1 + 1 + 0.5 + 1 + 2 + 0.5 + 1
- M2 = 2 + 1.5
- M3 = 2 + 1

The organisational tasks (O-001…O-009) lie with the operator and are not counted in PD.

## M0 — Stop the bleeding (CW 1–3 2027)

- **Goal:** No CRITICAL finding remains open: keys only in the KMS, erasure complete, least privilege, tenant separation evidenced.
- **ToDos:**
  - T-001: Lock down LocalKeyProvider (0.5 PD)
  - T-002: Shredding on read models (2 PD)
  - T-003: Database roles (3 PD)
  - T-004: Tenant separation (2 PD)
- **Criteria:** CRY-09, CRY-10, PI-03, IAM-01, IAM-06, OPS-30, OPS-31
- **Exit criterion:** Readiness for attestation (Type 1) for the cryptography layer, erasure and access separation of the library. Negative tests (foreign role, foreign tenant, LocalKeyProvider, residual data after shred) pass green in CI.
- **Effort:** 7.5 PD
- **Roles:** Development (backend/database), security review

## M1 — Pipeline and supply chain (CW 3–8 2027)

- **Goal:** Changes and releases are controlled, traceable and produce their own evidence.
- **ToDos:**
  - T-005: Change management procedure (1 PD)
  - T-006: Approval gate (0.5 PD)
  - T-007: SAST and secret scan (1 PD)
  - T-008: Linter gate (1.5 PD)
  - T-009: SBOM (1 PD)
  - T-010: Provenance (1 PD)
  - T-011: Pinning (1 PD)
  - T-012: Evidence retention (0.5 PD)
  - T-013: Vulnerability management process (1 PD)
  - T-016: TLS enforcement (2 PD)
  - T-017: CSPRNG (0.5 PD)
  - T-019: Cryptographic change procedure and PQC plan (1 PD)
- **Order:** first T-005 (prerequisite for T-007) and T-017 (prerequisite for T-008), then T-006 → T-010.
- **Criteria:** DEV-01, DEV-03, DEV-06, DEV-07, DEV-08, DEV-10, DEV-13, DEV-14, DEV-15, OPS-18, OPS-25, OPS-29, PSS-02, PSS-03, SIM-01, AM-04, CRY-02, CRY-04, CRY-06, CRY-13, CRY-01 (AC), COS-08
- **Exit criterion:** Readiness for attestation (Type 1) for DEV and for the supply chain. This includes:
  - Ruleset export
  - Release with approval, SBOM and attestation
  - blocking CodeQL and Gitleaks checks
  - Monthly archive of test reports

  Afterwards no 🔴 finding remains open.
- **Effort:** 12.0 PD
- **Roles:** Development, DevOps, repo admin (rulesets, environments, secret scanning)

## M2 — Operations with evidence (CW 8–12 2027)

- **Goal:** Logging contains no content and is tamper-evident, is verified without gaps and embedded into processes by the operator.
- **ToDos:**
  - T-014: Logger with redaction (2 PD)
  - T-015: Audit anchor and monitoring (1.5 PD)
  - Operator: O-001 policies, O-003 restore test incl. key store, O-005 subservice organisations, O-006 BCM incl. KMS outage, O-008 incident response
- **Criteria:** OPS-10, OPS-11, OPS-14, OPS-17, OPS-08, CRY-16, SSO, BCM, SIM
- **Exit criterion:** Readiness for attestation (Type 1) for logging. Daily verification logs of the audit chain are available; a restore test with a decrypted sample is documented.
- **Effort:** 3.5 PD (code); operator effort separate
- **Roles:** Development, operations/SRE, ISO (information security officer)

## M3 — Customer interface (CW 12–16 2027)

- **Goal:** Customers see their audit entries and receive verifiable exports.
- **ToDos:**
  - T-018: Audit store with customer query (2 PD)
  - T-020: Integrity proof for exports (1 PD)
  - Operator: O-004 pentest, O-009 region
- **Criteria:** PSS-04, PI-01, OPS-22, PSS-12
- **Exit criterion:** Readiness for attestation (Type 1) for the customer-visible controls. Pentest report without open critical or high findings.
- **Effort:** 3.0 PD (code)
- **Roles:** Development, product (customer documentation), external pentester

## M4 — Type 2 observation period (from CW 17 2027, 6–12 months)

- **Goal:** Demonstrate that the controls are operating effectively over the period. No new measures are added here.
- **Activities:** Fulfil the recurring duties (table below) and collect their evidence; document deviations as incidents or exceptions (SP-03).
- **Exit criterion:** Type 2 attestation. For each duty, evidence covering the entire period is available.
- **Roles:** ISO (information security officer), operations, development, internal audit

## Recurring duties

| Duty | C5 | Frequency | Evidence |
|---|---|---|---|
| Evaluate supplier advisories (Dependabot, npm, KMS/database vendors) | PSS-03 | **daily** | Alert history, labels/tickets (T-013) |
| Verification of the audit chain (`verifyAuditChain`) | OPS-14, PSS-04 | daily | Dated verification log (T-015) |
| Integrity sample (`compliance.verifyAggregate`) | OPS-14, CRY-05 | monthly | Result log |
| Archiving of CI test reports | DEV-07 | monthly | Monthly archive (T-012) |
| SBOM per release | DEV-13 | per release | Release asset (T-009) |
| Approval per release | DEV-10 | per release | Deployment history (T-006) |
| Recertification of access rights (repo admins, release approvers, KMS key policies, database roles) | IAM-05 | annually, privileged roles semi-annually | Review record with approval |
| KEK rotation and re-wrapping (`rotateKeyEncryptionKeys`) | CRY-07 | annually or per KMS policy | Audit `key.rewrap`, KMS log |
| Cryptography review against TR-02102 and PQC state of the art | CRY-03, CRY-01 (AC) | annually | Review note on `docs/C5.md` (T-019) |
| Restore test incl. key store | OPS-08, CRY-16 | annually | Test record with RTO/RPO, decrypted sample (O-003) |
| Penetration test incl. cryptography layer | OPS-22, PSS-02 AC | annually | Report + follow-up (O-004) |
| Review of classification levels (`classification`) | AM-09 | annually | Classification overview |
| Review of network configuration/firewall (DB, KMS, Redis) | COS-03 | annually + upon significant change | Review report |
| Review of network topology documentation incl. storage locations | COS-07 | annually | Versioned documentation |
| BCM test (incl. KMS outage) | BCM-04 | annually | Exercise record (O-006) |
| Risk assessment | OIS-08 | annually + event-driven | Risk register (O-002) |
| Internal audit + management review | COM-03, COM-04 | annually | Audit report, minutes |
| Reconciliation of backup retention ↔ deletion periods (effectiveness of crypto-shredding in backups) | PI-03, OPS-09 | annually | Reconciliation record |
