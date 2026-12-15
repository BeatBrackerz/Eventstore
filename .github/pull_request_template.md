## Change

<!-- What changes and why. Link the issue or C5 measure (T-xxx) if there is one. -->

## Category

- [ ] Standard change
- [ ] Security-relevant change (cryptography, compliance mode, access control, SQL/queries, logging, CI/release) – needs a CODEOWNERS review
- [ ] Emergency change (hotfix) – see CONTRIBUTING.md, "Emergency changes"; follow-up review within 2 working days

## Risk assessment (C5 DEV-06)

<!-- Impact on stored data, compatibility of the public API and stored formats, security impact. "Low: …" is fine for small changes. -->

## Tests (C5 DEV-07)

- [ ] Tests added or changed for the new behaviour
- [ ] Security functions: positive **and** negative cases (wrong key, other tenant, tampered data, missing configuration)
- [ ] `npm run lint`, `npm run typecheck`, `npm test` pass locally

## Rollback

<!-- How to undo it: revert the PR; data migrations or stored-format changes need a note here. -->
