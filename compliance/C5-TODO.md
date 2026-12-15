# C5-Maßnahmen — @beatbrackerz/eventstore · Stand 2026-12-15 · Commit 0989a07

Grundlage: [C5-AUDIT.md](C5-AUDIT.md). Jede Aufgabe erzeugt ein **Nachweisartefakt**, das Lieferobjekt für die Testierung. Aufwand in Personentagen (PT): S ≤ 1 · M 1–3 · L 3–10 · XL > 10. Die IDs bleiben über Folgeläufe stabil.

| ID | Titel | C5 | Krit. | Aufwand | Meilenstein | Status |
|---|---|---|---|---|---|---|
| T-001 | LocalKeyProvider im C5-Produktivbetrieb sperren | CRY-09, CRY-10 | KRITISCH | S (0,5 PT) | M0 | offen |
| T-002 | Crypto-Shredding auf Read Models ausdehnen + Löschnachweis | PI-03 | KRITISCH | M (2 PT) | M0 | offen |
| T-003 | Datenbankrollen mit minimalen Rechten statt `service_role` | IAM-01, IAM-06 | KRITISCH | M (3 PT) | M0 | offen |
| T-004 | Mandantentrennung: Preset + Negativtests | OPS-30, OPS-31 | KRITISCH | M (2 PT) | M0 | offen |
| T-005 | Änderungsverfahren: Ruleset, PR-Template, CODEOWNERS, Hotfix-Verfahren | DEV-03, DEV-06, DEV-08, DEV-15 | HOCH | S (1 PT) | M1 | offen |
| T-006 | Freigabegate für Releases | DEV-10 | HOCH | S (0,5 PT) | M1 | offen |
| T-007 | SAST und Secret-Scan als Required Checks | DEV-07, OPS-25, PSS-02 | HOCH | S (1 PT) | M1 | offen |
| T-008 | Secure-Coding-Standard und Linter-Gate | DEV-01 | HOCH | M (1,5 PT) | M1 | offen |
| T-009 | SBOM je Release erzeugen und archivieren | DEV-13, AM-04 | HOCH | S (1 PT) | M1 | offen |
| T-010 | Build-Provenienz für veröffentlichte Pakete | DEV-08, DEV-14 | HOCH | S (1 PT) | M1 | offen |
| T-011 | Actions, Images und Downloads pinnen und verifizieren | DEV-14 | HOCH | S (1 PT) | M1 | offen |
| T-012 | CI-Nachweise ≥ 12 Monate aufbewahren | DEV-07, CRY-05 (E2) | HOCH | S (0,5 PT) | M1 | offen |
| T-013 | Schwachstellen- und Vorfallprozess der Bibliothek | OPS-18, OPS-29, PSS-03, SIM-01 | HOCH | S (1 PT) | M1 | offen |
| T-016 | TLS-Durchsetzung im C5-Modus | CRY-04, COS-08 | HOCH | M (2 PT) | M1 | offen |
| T-019 | Krypto-Änderungsverfahren, Krypto-Inventar, PQC-Plan | CRY-02, CRY-13, CRY-01 (AC) | HOCH | S (1 PT) | M1 | offen |
| T-014 | Konfigurierbarer Logger mit Redaktion | OPS-10, OPS-11 | HOCH | M (2 PT) | M2 | offen |
| T-015 | Audit-Kette persistent verankern + Überwachung | OPS-14, OPS-17 | HOCH | M (1,5 PT) | M2 | offen |
| T-017 | CSPRNG für alle generierten Bezeichner | CRY-06 | HOCH | S (0,5 PT) | M1 | offen |
| T-018 | Audit-Store mit Kundenabfrage | PSS-04 | HOCH | M (2 PT) | M3 | offen |
| T-020 | Integritätsnachweis für Datenexporte | PI-01 | HOCH | S (1 PT) | M3 | offen |
| O-001…O-009 | Organisatorisch (außerhalb Code) | siehe unten | – | – | M2–M4 | offen |

## Sofortmaßnahmen (KRITISCH)

### T-001
**LocalKeyProvider im C5-Produktivbetrieb sperren**
- **C5:** CRY-09, CRY-10 · **Kritikalität:** KRITISCH · **Aufwand:** S (0,5 PT)
- **Ist:** `LocalKeyProvider` hält den KEK im Prozessspeicher (`src/adapters/kms/KeyProviders.ts:13`). Im C5-Modus ist er nicht gesperrt (`src/app/compliance/Compliance.ts:86`).
- **Umsetzung:**
  1. `IKeyProvider` um `readonly kind: 'kms' | 'local'` erweitern. Alle KMS-Adapter liefern `'kms'`, `LocalKeyProvider` liefert `'local'`.
  2. `ComplianceRuntime` lehnt im Modus `c5` Provider mit `'local'` ab. Ausnahme ist `compliance.allowLocalKeys: true`, gedacht für Tests und Entwicklung; diese Ausnahme wird beim Start als Audit-Eintrag `config.warning` protokolliert.
  3. Den Unit-Test „fails closed“ um diesen Fall erweitern.
- **Akzeptanzkriterium (prüferfest):** Ein Event Store mit `mode: 'c5'` und `LocalKeyProvider` ohne Ausnahme startet nicht. Der CI-Test belegt das.
- **Nachweisartefakt:** Testfall in `test/unit/Compliance.test.ts`, CI-Lauf, Hinweis in `docs/C5.md`
- **Status:** offen

### T-002
**Crypto-Shredding auf Read Models ausdehnen + Löschnachweis**
- **C5:** PI-03 · **Kritikalität:** KRITISCH · **Aufwand:** M (2 PT)
- **Ist:** `shred()` macht Events unlesbar und löscht Snapshots und Caches. Read Models enthalten danach aber weiter entschlüsselte Cloud-Kundendaten (`docs/C5.md`, Verantwortungsteilung Punkt 4).
- **Umsetzung:**
  1. Projektionsdefinitionen erhalten den optionalen Handler `onShred(target, ctx)`. Er löscht oder anonymisiert die Zeilen des Aggregats bzw. Scopes, mit Standardverhalten `ctx.delete` je Collection und Aggregat-Key.
  2. `shred()` ruft die Handler auf und schreibt ihre Änderungen mit dem jeweiligen Store weg.
  3. `shred()` liefert einen **Löschnachweis**: Scope-Hash, Zeitpunkt, Anzahl vernichteter Schlüssel, gelöschte Snapshots, betroffene Read-Model-Collections. Zusätzlich wird der Audit-Eintrag `data.erasure` geschrieben.
  4. Contract-Test: Nach `shred()` enthält kein Read Model mehr Daten des Aggregats.
- **Akzeptanzkriterium:** Nach `shred()` findet eine Volltextsuche nach dem Testdatum (z. B. Name) weder in Events, Snapshots, Caches noch in Read Models einen Treffer. Der Löschnachweis wird zurückgegeben und protokolliert.
- **Nachweisartefakt:** Contract-Test für alle Backends, Audit-Eintrag `data.erasure`, Doku des Löschnachweises
- **Status:** offen

### T-003
**Datenbankrollen mit minimalen Rechten statt `service_role`**
- **C5:** IAM-01, IAM-06 · **Kritikalität:** KRITISCH · **Aufwand:** M (3 PT)
- **Ist:** Die Dokumentation empfiehlt den `service_role`-Key, der RLS umgeht (README, „Create the event store“). Für SQL- und NoSQL-Backends gibt es kein Rollenmodell.
- **Umsetzung:**
  1. `sql/roles.sql` (PostgreSQL/Supabase) mit drei Rollen:
     - `es_writer`: `es_append_events`, `es_load_stream`, `es_aggregate_stats`, `select` auf eigene Streams, `es_keys` lesen und anlegen
     - `es_projector`: `es_read_all`, `es_project`, `es_reset_projection`, Read-Model-Tabellen
     - `es_admin`: Administrationsfunktionen, `es_keys` löschen und aktualisieren
  2. `sqlRoles(dialect)` für MySQL und SQL Server mit denselben drei Rollen.
  3. Mindestrechte für MongoDB, DynamoDB (IAM-Policy-JSON), Firestore (Security Rules) und Redis (ACL) dokumentieren.
  4. Integrationstest mit Negativfällen: `es_writer` kann weder `es_read_all` noch `shred`; `es_projector` kann keine Events anhängen.
- **Akzeptanzkriterium:** Mit der Rolle `es_writer` scheitern Aufrufe von `es_read_all` und das Löschen in `es_keys` nachweislich mit einem Rechtefehler (CI-Test). Die README empfiehlt die Rollen statt `service_role`.
- **Nachweisartefakt:** `sql/roles.sql`, Integrationstest, aktualisierte README und `docs/C5.md`
- **Abhängigkeit:** –
- **Status:** offen

### T-004
**Mandantentrennung: Preset + Negativtests**
- **C5:** OPS-30, OPS-31 · **Kritikalität:** KRITISCH · **Aufwand:** M (2 PT)
- **Ist:** Die Bibliothek kennt keine Mandanten. `keyScope` erlaubt eine Trennung, erzwingt sie aber nicht und weist sie nicht nach.
- **Umsetzung:**
  1. Preset `keyScope: byTenant('tenant_id')`: Der Scope wird aus `metadata.tenant_id` gebildet. Fehlt der Mandant, scheitert das Append (Fail-closed).
  2. Option `compliance.requireTenant: true`: Lese-APIs verlangen einen Mandantenkontext (`tenant: () => string`) und filtern bzw. prüfen ihn. Entschlüsselt wird nur, wenn der Schlüssel-Scope zum aktuellen Mandanten gehört.
  3. Vorlage für RLS-Policies auf `tenant_id` (Supabase/PostgreSQL) mit Negativtest.
  4. Negativtests: Mandant A kann Events von Mandant B weder lesen noch entschlüsseln. Ein Schlüssel von B wird im Kontext von A abgelehnt.
- **Akzeptanzkriterium:** Ein mandantenübergreifender Lese- und Entschlüsselungsversuch scheitert in der CI nachweislich mit einem Fehler und wird als `access.denied` protokolliert.
- **Nachweisartefakt:** Testfälle, RLS-Vorlage, Doku der Mandantentrennung
- **Status:** offen

## Basiskriterien

### DEV — Entwicklung

### T-005
**Änderungsverfahren: Ruleset, PR-Template, CODEOWNERS, Hotfix-Verfahren**
- **C5:** DEV-03, DEV-06, DEV-08, DEV-15 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Es gibt kein PR-Template und keine CODEOWNERS. Branch-Protection ist nicht nachgewiesen (API: HTTP 403). Commits sind überwiegend unsigniert.
- **Umsetzung:**
  1. Ruleset für `main` mit:
     - PR-Pflicht und 1 Review (bei sicherheitsrelevanten Pfaden 2)
     - allen CI-Jobs als Required Status Checks
     - Verbot von Force-Push und Löschen
     - Pflicht zu signierten Commits
  2. `.github/pull_request_template.md` mit Änderungskategorie (Standard/Sicherheit/Notfall), Risikobeurteilung, Testnachweis und Rollback-Plan.
  3. `CODEOWNERS`: `src/app/compliance/`, `src/adapters/kms/`, `sql/` und `.github/` brauchen den Owner-Review.
  4. `CONTRIBUTING.md` um das Hotfix-Verfahren erweitern: Notfall-PR mit nachträglichem Review innerhalb von 2 Werktagen, Ticket als Nachweis.
  5. Das Ruleset als JSON exportieren und versionieren (`compliance/evidence/ruleset-main.json`).
- **Akzeptanzkriterium:** Ein Direkt-Push auf `main` wird abgewiesen. Ein PR ohne Review oder mit roter CI lässt sich nicht mergen. Der exportierte Ruleset liegt mit Datum vor.
- **Nachweisartefakt:** Ruleset-Export, PR-Template, CODEOWNERS, Merge-Historie
- **Status:** offen

### T-006
**Freigabegate für Releases**
- **C5:** DEV-10 · **Kritikalität:** HOCH · **Aufwand:** S (0,5 PT)
- **Ist:** Jeder Push auf `main` veröffentlicht automatisch (`.github/workflows/publish.yml:3-6`).
- **Umsetzung:**
  1. GitHub Environment `release` mit Required Reviewer (nicht der PR-Autor).
  2. `environment: release` im Release-Job eintragen.
  3. Freigabekriterien in `CONTRIBUTING.md` festhalten.
- **Akzeptanzkriterium:** Ein Release-Lauf wartet sichtbar auf die Freigabe. Die Deployment-Historie zeigt Freigebenden und Zeitpunkt.
- **Nachweisartefakt:** Environment-Konfiguration, Deployment-Historie
- **Status:** offen

### T-007
**SAST und Secret-Scan als Required Checks**
- **C5:** DEV-07, OPS-25, PSS-02 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Es gibt kein SAST. Als einziger Schwachstellen-Gate läuft `npm audit` (`.github/workflows/ci.yml:38`).
- **Umsetzung:**
  1. CodeQL-Workflow (`javascript-typescript`, Query-Suite `security-extended`), auslösend bei PRs und wöchentlich.
  2. Gitleaks-Job mit `--exit-code 1`.
  3. GitHub Secret Scanning mit Push Protection aktivieren.
  4. Beide Jobs als Required Checks eintragen (T-005).
- **Akzeptanzkriterium:** Ein Test-PR mit einem eingebauten Geheimnis bzw. einer SQL-Injection wird nachweislich blockiert.
- **Nachweisartefakt:** CodeQL- und Gitleaks-Läufe, Code-Scanning-Alerts mit Bearbeitungshistorie
- **Abhängigkeit:** T-005
- **Status:** offen

### T-008
**Secure-Coding-Standard und Linter-Gate**
- **C5:** DEV-01 · **Kritikalität:** HOCH · **Aufwand:** M (1,5 PT)
- **Ist:** TypeScript läuft strikt, aber ohne Linter und ohne dokumentierten Standard.
- **Umsetzung:**
  1. `docs/SECURE-CODING.md` mit diesen Regeln:
     - Werte nur parametrisiert übergeben
     - Bezeichner nur über `quoteIdentifier`/`mongoName`
     - keine Inhalte in Logs oder Fehlermeldungen
     - nur CSPRNG
     - Fail-closed-Validierung
     - Kryptographie nur über `src/app/compliance/`
  2. ESLint mit `typescript-eslint` (strict) und `eslint-plugin-security`, dazu `no-restricted-syntax` gegen `Math.random` und `console.*` in `src/`.
  3. Den Lint-Job als Required Check eintragen.
- **Akzeptanzkriterium:** Ein Verstoß, etwa `console.log` mit Payload oder `Math.random`, bricht den Build ab.
- **Nachweisartefakt:** Standard-Dokument, Lint-Konfiguration, CI-Läufe
- **Abhängigkeit:** T-017 (bestehende Funde beheben)
- **Status:** offen

### T-009
**SBOM je Release erzeugen und archivieren**
- **C5:** DEV-13, AM-04 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Es gibt keine SBOM, als Inventar dient einzig `package-lock.json`.
- **Umsetzung:**
  1. Im Release-Job eine SBOM erzeugen: `npx @cyclonedx/cyclonedx-npm --omit dev --output-format JSON` (CycloneDX 1.6, vgl. BSI TR-03183-2).
  2. Die SBOM als Asset an das GitHub Release hängen und im Paket unter `sbom/` mitliefern.
  3. Zusätzlich eine SBOM inklusive Dev-Abhängigkeiten als CI-Artefakt erzeugen, für die Lieferkette des Build-Prozesses.
- **Akzeptanzkriterium:** Jedes Release ab Stichtag hat eine SBOM-Datei, deren Komponentenliste zu `package-lock.json` passt.
- **Nachweisartefakt:** Release-Assets, Paketinhalt
- **Status:** offen

### T-010
**Build-Provenienz für veröffentlichte Pakete**
- **C5:** DEV-08, DEV-14 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Es gibt keine Provenienz und keine Signatur für das Paket.
- **Umsetzung:**
  1. `actions/attest-build-provenance` für das gepackte Tarball, dazu die Rechte `id-token: write` und `attestations: write` im Release-Job.
  2. In `SECURITY.md` dokumentieren, wie sich die Provenienz prüfen lässt (`gh attestation verify`).
- **Akzeptanzkriterium:** `gh attestation verify <tarball> --repo beatbrackerz/eventstore` ist für jedes Release erfolgreich.
- **Nachweisartefakt:** Attestation je Release
- **Abhängigkeit:** T-006
- **Status:** offen

### T-011
**Actions, Images und Downloads pinnen und verifizieren**
- **C5:** DEV-14 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:**
  - Actions sind auf Tags gepinnt (`.github/workflows/ci.yml:23`).
  - Die CI-Images laufen ohne Digest (`ci.yml:55`, `ci.yml:111-147`).
  - Der PostgREST-Download wird ohne Prüfsumme ausgeführt (`scripts/integration-env.sh:49`).
- **Umsetzung:**
  1. Alle `uses:` auf Commit-SHAs mit Versionskommentar umstellen; Dependabot aktualisiert sie (`.github/dependabot.yml:17`).
  2. Images als `image@sha256:…` angeben.
  3. Den PostgREST-Download per `sha256sum -c` prüfen, die Prüfsumme liegt versioniert im Skript.
- **Akzeptanzkriterium:** `grep -E 'uses: .*@v[0-9]'` liefert keine Treffer. Ein manipuliertes Archiv lässt das Skript abbrechen.
- **Nachweisartefakt:** Workflows, Skript, Dependabot-PRs
- **Status:** offen

### T-012
**CI-Nachweise ≥ 12 Monate aufbewahren**
- **C5:** DEV-07, CRY-05 (Evidenz E2) · **Kritikalität:** HOCH · **Aufwand:** S (0,5 PT)
- **Ist:** Logs und Artefakte der Actions werden standardmäßig 90 Tage aufbewahrt. Für Typ 2 reicht das nicht.
- **Umsetzung:**
  1. Vitest-JUnit-Report (`--reporter=junit`) je Job als Artefakt hochladen.
  2. Einen monatlichen Workflow anlegen, der die Reports des Monats als Release-Asset bzw. in einen WORM-Speicher archiviert. Alternativ die Artefakt-Aufbewahrung auf das Maximum setzen und zusätzlich exportieren.
- **Akzeptanzkriterium:** Für jeden Monat des Beobachtungszeitraums liegt ein Testreport vor, der die C5-Tests ausweist (Encryption, Shredding, Integrity).
- **Nachweisartefakt:** Monatsarchive der Testreports
- **Status:** offen

### OPS / PSS / SIM — Schwachstellen und Vorfälle

### T-013
**Schwachstellen- und Vorfallprozess der Bibliothek**
- **C5:** OPS-18, OPS-29, PSS-03, SIM-01 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Es gibt einen Meldeweg (`SECURITY.md:7`), aber keine Fristen, keine Schweregrade und keinen Prozess zur Kundeninformation.
- **Umsetzung:**
  1. `SECURITY.md` um folgende Punkte erweitern:
     - Bewertung nach CVSS 4.0
     - Behebungsfristen: kritisch 7 Tage, hoch 30, mittel 90, niedrig nächstes Release
     - Veröffentlichung als GitHub Security Advisory mit CVE
     - Information der Nutzer über Release Notes und Advisory
  2. Täglich Dependabot-Alerts auswerten (PSS-03); Nachweis sind die Alert-Historie und die Labels.
  3. Unterstützungsmatrix mit EOL-Daten für Node.js, Datenbanken und Treiber ergänzen (OPS-29).
  4. Vorfallablauf für die Bibliothek beschreiben: Triage, Fix, Advisory, Post-Mortem.
- **Akzeptanzkriterium:** Für jede Schwachstelle sind Meldedatum, Schweregrad, Frist und Behebungsdatum nachvollziehbar, über Advisories bzw. Issues.
- **Nachweisartefakt:** `SECURITY.md`, Advisory- und Alert-Historie
- **Status:** offen

### CRY / COS — Übertragung und Kryptoverfahren

### T-016
**TLS-Durchsetzung im C5-Modus**
- **C5:** CRY-04, COS-08 · **Kritikalität:** HOCH · **Aufwand:** M (2 PT)
- **Ist:** Nur Vault erzwingt HTTPS (`src/adapters/kms/KeyProviders.ts:167`). Für Datenbanken, Redis und Elasticsearch prüft die Bibliothek TLS nicht.
- **Umsetzung:**
  1. Die Executoren und Client-Factories erhalten eine Option `requireTls`. Im C5-Modus ist sie Standard.
  2. Prüfung je Treiber:
     - `pg`: `ssl` gesetzt und `rejectUnauthorized !== false`
     - `mysql2`: `ssl` gesetzt
     - `mssql`: `options.encrypt` gesetzt und `trustServerCertificate` nicht gesetzt
     - `ioredis`: `tls` gesetzt
     - MongoDB: `tls=true` bzw. Atlas-URI
     - Elasticsearch, Supabase: `https:`
  3. Ausnahmen nur für `localhost` und mit explizitem `allowInsecureTransport`, protokolliert im Audit.
  4. TLS-Mindestversion 1.2 dokumentieren (empfohlen 1.3, nach TR-02102-2).
- **Akzeptanzkriterium:** Ein C5-Event-Store mit unverschlüsselter Datenbankverbindung zu einem Nicht-localhost-Host startet nicht (Test).
- **Nachweisartefakt:** Tests, Doku
- **Status:** offen

### T-019
**Krypto-Änderungsverfahren, Krypto-Inventar, PQC-Plan**
- **C5:** CRY-02, CRY-13, CRY-01 (AC) · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** Das Umschlagformat ist versioniert (`es_enc: 1`), aber ein Verfahren für Algorithmuswechsel oder DEK-Kompromittierung fehlt, ebenso ein PQC-Plan.
- **Umsetzung:**
  1. `compliance.reencryptScope(scope)`: Events und Snapshots eines Scopes mit einem neuen DEK neu verschlüsseln. Bei unveränderlichen Events geschieht das per Kopie in ein neues Format. Hier gilt vorher: Machbarkeit unter Immutability prüfen und, falls nötig, als Shred plus Re-Import dokumentieren.
  2. Krypto-Inventar in `docs/C5.md`: Verfahren, Schlüssellängen, Einsatzorte, Quantenresistenz. AES-256 gilt als robust; RSA-OAEP bei Azure (KEK-Wrap) ist nicht quantenresistent, daher Managed HSM mit `A256KW` bevorzugen.
  3. Den Ablauf eines Algorithmuswechsels beschreiben: neue `es_enc`-Version, Lesen beider Versionen, Migration.
- **Akzeptanzkriterium:** Ein dokumentierter, getesteter Ablauf bei DEK-Kompromittierung liegt vor, ebenso ein Krypto-Inventar mit Datum.
- **Nachweisartefakt:** Doku, Test
- **Status:** offen

### OPS — Protokollierung

### T-014
**Konfigurierbarer Logger mit Redaktion**
- **C5:** OPS-10, OPS-11 · **Kritikalität:** HOCH · **Aufwand:** M (2 PT)
- **Ist:**
  - Die Bibliothek schreibt per `console.error` (u. a. `src/adapters/RedisCacheService.ts:42`, `src/app/AggregateCache.ts:276`, `src/app/ProjectionEngine.ts:134`).
  - Der Elasticsearch-Fehler wird als JSON weitergereicht und kann Feldwerte enthalten (`src/adapters/ElasticsearchReadModelStore.ts:154`).
- **Umsetzung:**
  1. Option `logger` (Interface `{ warn, error }`), Standard `console`. Im C5-Modus werden nur Fehlerklasse und Code geloggt, keine Messages von Fremdsystemen.
  2. Elasticsearch-Fehler auf `type` und `reason` ohne Wert-Previews reduzieren.
  3. Projektionsfehler: Event-ID und Typ loggen, aber keine Payload.
  4. Test: Fehlerpfade mit personenbezogenem Testdatum erzeugen und das Log auf Abwesenheit prüfen.
- **Akzeptanzkriterium:** In keinem Fehlerpfad erscheint ein Testdatum (Name, IBAN) im Log. Die CI belegt das.
- **Nachweisartefakt:** Test, Doku
- **Status:** offen

### T-015
**Audit-Kette persistent verankern + Überwachung**
- **C5:** OPS-14, OPS-17 · **Kritikalität:** HOCH · **Aufwand:** M (1,5 PT)
- **Ist:** `HashChainedAuditSink` startet nach jedem Neustart eine neue Kette (`src/adapters/audit/AuditSinks.ts:32`). Eine Prüfung der Kette ist nicht eingeplant, und es gibt keine Metrik für den Ausfall der Senke.
- **Umsetzung:**
  1. Optionaler `anchorStore` (z. B. eine Tabelle `es_audit_anchor`) für den letzten Hash. Beim Start wird von dort fortgesetzt.
  2. Ein Beispiel-Job (Cron/pg_cron/Lambda), der täglich `verifyAuditChain` über das SIEM-Export ausführt und bei einem Bruch alarmiert.
  3. Hook `onAuditFailure` für Metriken und Alarmierung.
- **Akzeptanzkriterium:** Eine Kette über einen Neustart hinweg ist lückenlos prüfbar (Test). Die tägliche Prüfung erzeugt ein datiertes Ergebnis.
- **Nachweisartefakt:** Prüfprotokolle je Tag, Test
- **Abhängigkeit:** – (der Anker-Speicher ist unabhängig vom Audit-Store aus T-018)
- **Status:** offen

### T-017
**CSPRNG für alle generierten Bezeichner**
- **C5:** CRY-06 · **Kritikalität:** HOCH · **Aufwand:** S (0,5 PT)
- **Ist:** `Math.random` wird verwendet in `src/adapters/SupabaseEventPublisher.ts:20`, `src/adapters/ElasticsearchReadModelStore.ts:167` und `src/adapters/dynamodb/DynamoDbEventRepository.ts:176`. Das sind Bezeichner und Jitter, kein Schlüsselmaterial.
- **Umsetzung:** Auf `randomUUID()` bzw. `randomInt()` aus `node:crypto` umstellen. Die Lint-Regel aus T-008 verhindert Rückfälle.
- **Akzeptanzkriterium:** `grep -rn "Math.random" src` liefert keine Treffer.
- **Nachweisartefakt:** Commit, Lint-Regel
- **Status:** offen

### PSS / PI — Kundenschnittstelle

### T-018
**Audit-Store mit Kundenabfrage**
- **C5:** PSS-04 · **Kritikalität:** HOCH · **Aufwand:** M (2 PT)
- **Ist:** Audit-Einträge gehen nur an eine Senke. Kunden können ihre Einträge nicht abfragen.
- **Umsetzung:**
  1. `SqlAuditSink`/`SupabaseAuditSink`: append-only-Tabelle `es_audit` mit Trigger gegen `UPDATE` und `DELETE`, RLS je Mandant.
  2. Abfrage `compliance.queryAudit({ aggregate?, from?, to?, tenant })`, gefiltert auf den Mandanten des Aufrufers.
  3. Export als JSON Lines für SIEMs der Kunden.
- **Akzeptanzkriterium:** Ein Kunde sieht nur Einträge zu seinen Daten (Negativtest). Einträge lassen sich nicht ändern, auch nicht per SQL ohne Admin-Rolle.
- **Nachweisartefakt:** Tabelle, Tests, API-Doku
- **Abhängigkeit:** T-003, T-004
- **Status:** offen

### T-020
**Integritätsnachweis für Datenexporte**
- **C5:** PI-01 · **Kritikalität:** HOCH · **Aufwand:** S (1 PT)
- **Ist:** `exportAggregate()` liefert JSON ohne Integritätsnachweis (`src/app/compliance/Compliance.ts:243`).
- **Umsetzung:**
  1. Der Export enthält einen SHA-256 über den kanonischen Inhalt sowie optional eine Signatur per KMS (`IKeyProvider.sign?`).
  2. Funktion `verifyExport()` zum Prüfen.
  3. Formatbeschreibung (JSON Schema) in `docs/`.
- **Akzeptanzkriterium:** Eine veränderte Exportdatei wird von `verifyExport()` abgewiesen (Test).
- **Nachweisartefakt:** Test, JSON Schema
- **Status:** offen

## Zusatzkriterien (Ausbaustufe)

Enthalten in T-019 (CRY-01 AC, PQC). Weitere Zusatzkriterien:
- PSS-02 AC: jährlicher externer Pentest der Kryptoschicht
- PSS-03 AC: CSAF 2.0 / BSI TR-03191

Beides verantwortet der Betreiber (O-004, O-008).

## Organisatorisch (außerhalb Code)

Diese Punkte sind im Repo nicht nachweisbar und müssen außerhalb erbracht werden. Sie zählen nicht gegen den technischen Reifegrad.

| ID | Thema | C5 | Nachweis außerhalb des Repos |
|---|---|---|---|
| O-001 | ISMS, Informationssicherheits- und Kryptorichtlinie | OIS-01, OIS-02, SP-01, CRY-01 | Richtliniendokumente mit Freigabe |
| O-002 | Risikobeurteilung inkl. dieser Bibliothek als Komponente | OIS-07, OIS-08, OIS-09 | Risikoregister |
| O-003 | Restore-Test inkl. Key Store und KMS-Zugriff | OPS-08, CRY-16 | Testprotokoll mit RTO/RPO und entschlüsselter Stichprobe |
| O-004 | Penetrationstest (Anwendung inkl. Kryptoschicht) | OPS-22, PSS-02 AC | Bericht + Nachverfolgung |
| O-005 | Steuerung der Subdienstleister (KMS, Datenbank, Hosting) | SSO, OIS-03 | Dienstleisterverzeichnis, deren C5/ISO-27001-Nachweise |
| O-006 | BCM inkl. Ausfall des KMS | BCM-01…04 | BIA, Notfallplan, Übungsprotokoll |
| O-007 | Schulung zu Secure Coding und Kryptographie | HR-03, DEV-04 | Schulungsnachweise |
| O-008 | Incident-Response für den Dienst (inkl. Schlüsselkompromittierung) | SIM-01…06, CRY-13 | Prozess, Vorfallprotokolle, Post-Mortems |
| O-009 | Region und Gerichtsbarkeit von Datenbank, KMS und Backups | PSS-12, GC-01 | Vertrag, Konfigurationsnachweis |
