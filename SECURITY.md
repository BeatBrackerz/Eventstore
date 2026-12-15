# Security Policy

## Supported versions

Only the latest minor release receives security fixes.

## Reporting a vulnerability

Please do **not** open a public issue. Report vulnerabilities privately via
[GitHub Security Advisories](https://github.com/beatbrackerz/eventstore/security/advisories/new).
You will get an answer within a few working days.

## Hardening built into this package

- Database functions run as the caller (`SECURITY INVOKER`) with an empty `search_path`; dynamic SQL quotes every identifier.
- New installations enable row level security on all event store tables; existing installations get a warning when the anon key can reach them.
- Projection functions (`es_read_all`, `es_project`, `es_reset_projection`) are only callable by `service_role` and refuse event tables and their partitions.
- Read model filters fail closed: unknown operators or malformed values throw instead of being ignored.
- The SQL and MongoDB adapters bind every value as a parameter and accept only plain identifiers for table, column, collection and field names, so names from requests cannot inject SQL or `$` operators.
- Optional compliance mode (`compliance: { mode: 'c5' }`, see `docs/C5.md`): AES-256-GCM envelope encryption with keys in a KMS, integrity checks, crypto-shredding and a tamper-evident audit trail.
- CI installs dependencies with `--ignore-scripts`; the release job never runs dependency install scripts with its publish token.

## Known, accepted advisories (development only)

`npm audit` reports advisories for `tar`, `minimatch` and `glob` inside the `npm` CLI that
`@semantic-release/npm` bundles. They have no fixed upstream release yet, cannot be overridden
(bundled dependencies) and only run in the release job on this package's own files.
The published package has no runtime dependencies; `npm audit --omit=dev` reports no
vulnerabilities and is enforced in CI.
