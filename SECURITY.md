# Security Policy

## Supported versions

Only the latest minor release receives security fixes.

| Component | Supported | End of support of the oldest supported version |
|---|---|---|
| `@beatbrackerz/eventstore` | latest minor (`1.x`) | when the next minor is released |
| Node.js | 22, 24, 26 (tested in CI) | Node.js 22: 2027-04-30; dropped in the next minor after its end of life |
| PostgreSQL / Supabase | 15 or newer | follows PostgreSQL's versioning policy |
| MySQL / MariaDB, SQL Server, MongoDB, CouchDB, Redis | versions tested in CI (`.github/workflows/ci.yml`) and their supported successors | follows the vendors' lifecycles |
| Drivers and SDKs | the versions the type checks run against (`package.json` devDependencies) and newer compatible ones | – |

## Reporting a vulnerability

Please do **not** open a public issue. Report vulnerabilities privately via
[GitHub Security Advisories](https://github.com/beatbrackerz/eventstore/security/advisories/new).
We acknowledge reports within 2 working days.

## Handling vulnerabilities (C5 OPS-18, PSS-03, SIM-01)

1. **Triage** within 2 working days: reproduce, rate with **CVSS 4.0** (and EPSS for third-party CVEs), decide whether this package is affected.
2. **Fix** within these deadlines from the triage:

   | Severity (CVSS 4.0) | Deadline |
   |---|---|
   | Critical (9.0–10.0) | 7 days |
   | High (7.0–8.9) | 30 days |
   | Medium (4.0–6.9) | 90 days |
   | Low (0.1–3.9) | next release |

3. **Publish** a GitHub Security Advisory with a CVE, the affected and fixed versions, the CVSS vector and a workaround if there is one; the release notes link it. Users watching the repository or depending on the package (Dependabot alerts) are notified by GitHub.
4. **Post-mortem** for Critical and High: cause, why tests and reviews did not catch it, what changes – recorded in the advisory or a linked issue.

Third-party advisories are evaluated **daily**: Dependabot checks npm dependencies daily and GitHub Actions weekly, and alerts on new advisories; every alert is triaged with the deadlines above (the history of alerts and their pull requests is the evidence). `npm audit --omit=dev` fails CI for any known vulnerability of a runtime dependency.

## Security incidents

An incident is a vulnerability being exploited, a leaked secret of this repository or its release pipeline, or a compromised release. The maintainer: (1) contains it – revoke tokens, deprecate affected package versions (`npm deprecate`), disable the release workflow; (2) informs users through a Security Advisory within 24 hours of confirmation; (3) fixes and releases; (4) writes the post-mortem. Incidents in services that use this package are handled by their operators (see `docs/C5.md`, shared responsibility).

## Hardening built into this package

- Database functions run as the caller (`SECURITY INVOKER`) with an empty `search_path`; dynamic SQL quotes every identifier.
- New installations enable row level security on all event store tables; existing installations get a warning when the anon key can reach them.
- Projection functions (`es_read_all`, `es_project`, `es_reset_projection`) are only callable by `service_role` and refuse event tables and their partitions.
- Read model filters fail closed: unknown operators or malformed values throw instead of being ignored.
- The SQL and MongoDB adapters bind every value as a parameter and accept only plain identifiers for table, column, collection and field names, so names from requests cannot inject SQL or `$` operators.
- Optional compliance mode (`compliance: { mode: 'c5' }`, see `docs/C5.md`): AES-256-GCM envelope encryption with keys in a KMS, integrity checks, crypto-shredding and erasure with proof, tenant separation, TLS enforcement, redacted logging and a tamper-evident, append-only audit trail.
- Least-privilege database roles (`sql/roles.sql`, `sqlRoles()`); the audit table `es_audit` is append-only for every role.
- Adapters use only the platform CSPRNG (`node:crypto`), never `Math.random`.
- GitHub Actions are pinned to commit SHAs and container images to digests; downloads in CI are checked against SHA-256 hashes.
- CI installs dependencies with `--ignore-scripts`; the release job never runs dependency install scripts with its publish token.
- Every release carries an SBOM (CycloneDX, `sbom/sbom.cdx.json` in the package and on the GitHub release) and build provenance: `gh attestation verify <tarball> --repo beatbrackerz/eventstore`.
- Static analysis (CodeQL, `security-extended`), secret scanning (Gitleaks), linting (oxlint) and the secure coding rules (`docs/SECURE-CODING.md`) run on every pull request.

## Known, accepted advisories (development only)

`npm audit` reports advisories for `tar`, `minimatch` and `glob` inside the `npm` CLI that
`@semantic-release/npm` bundles. They have no fixed upstream release yet, cannot be overridden
(bundled dependencies) and only run in the release job on this package's own files.
The published package has no runtime dependencies; `npm audit --omit=dev` reports no
vulnerabilities and is enforced in CI.
