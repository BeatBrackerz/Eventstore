# Secure coding standard

Binding for every change to this repository (C5 DEV-01). Enforced where possible: oxlint (`npm run lint`, `.oxlintrc.json`), `test/unit/secure-coding.test.ts`, `test/unit/architecture.test.ts`, CodeQL and Gitleaks in CI, and review (`CODEOWNERS`, pull request template).

| Rule | Why | Enforced by |
|---|---|---|
| Bind every value as a parameter (`?` in SQL, driver parameters, Mongo `$eq`); never build queries from values | Injection | Review, CodeQL; contract tests |
| Table, column, collection and field names only through `quoteIdentifier` / `mongoName` (plain identifiers) | Injection through names from requests | `test/backends/sqlite.test.ts` ("rejects identifiers") |
| Validate filters fail-closed (`filterConditions`): unknown operators and malformed values throw | A dropped filter (e.g. tenant) returns foreign rows | `test/unit/ReadModelStores.test.ts` |
| Randomness only from the CSPRNG (`crypto.getRandomValues`, `crypto.randomUUID`, `node:crypto` in adapters) – never `Math.random` | Predictable identifiers or keys | `secure-coding.test.ts` |
| No `eval`, `new Function`, `child_process`, `vm`, `worker_threads` | Code execution | oxlint, `secure-coding.test.ts` |
| Report handled errors only through `ILogger`; in the compliance mode with error names and codes only; never put payloads, metadata, snapshot state or values from databases into log messages or audit entries | Personal data in logs (OPS-11) | oxlint `no-console`, `secure-coding.test.ts`, `test/unit/Compliance.test.ts` (log redaction) |
| Cryptography only in `src/app/compliance/` (Web Crypto, BSI TR-02102-1) and the KMS/audit adapters; no own algorithms, no custom modes | Weak or misused cryptography | `secure-coding.test.ts`, review |
| Fail closed: missing configuration, failed integrity checks, missing tenant, failed audit writes stop the operation | Silent loss of protection | `test/unit/Compliance.test.ts` |
| The application core imports no adapters, packages or `node:*` modules; drivers only as types (`*Like`) | Layering, supply chain | `architecture.test.ts` |
| No secrets in the repository, tests use generated keys | Leaked credentials | Gitleaks |
| Dependencies: lockfile, `npm ci --ignore-scripts`, pinned actions and images, no runtime dependencies | Supply chain (DEV-14) | CI, Dependabot |
| Every security function has positive and negative tests (DEV-07) | Regressions | Review checklist in the PR template |
