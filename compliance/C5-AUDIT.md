# C5-Audit — @beatbrackerz/eventstore · Stand 2026-12-15 · Commit 0989a07

Gap-Analyse gegen BSI C5:2020. Jede Aussage „umgesetzt“ ist mit einer Fundstelle `pfad:zeile` belegt. Was sich im Repo nicht belegen lässt, gilt als *nicht nachgewiesen*. Kriterien werden nur mit ID und Titel referenziert, nicht zitiert. Maßnahmen: [C5-TODO.md](C5-TODO.md), Meilensteine: [C5-ROADMAP.md](C5-ROADMAP.md), technische Beschreibung des Compliance-Modus: [../docs/C5.md](../docs/C5.md).

## Scoping

| Feld | Wert |
|---|---|
| Cloud-Dienst | Keiner im Repo. Geprüft wird die Bibliothek `@beatbrackerz/eventstore` als **Komponente** von Cloud-Diensten, die mit ihr Cloud-Kundendaten speichern und verarbeiten. |
| Servicemodell | Annahme: **SaaS** des Betreibers (die Bibliothek läuft im Backend des Dienstes) |
| Geprüfte Repos | `beatbrackerz/eventstore` (Branch `feat/serene-heisenberg-jih3iw`, PR #6) |
| Zielniveau | Basiskriterien vollständig, Zusatzkriterien (AS/AC) als Ausbaustufe |
| Betriebsmodell | Nicht im Repo festgelegt: Supabase oder eigene Datenbanken (PostgreSQL, MySQL, SQLite, SQL Server, MongoDB, DynamoDB, Firestore, Redis, CouchDB); KMS bei AWS/Azure/Google/Vault → Subservice-Organisationen des Betreibers |
| Angestrebte Testierung | Annahme: Typ 1, danach Typ 2 (Beobachtungszeitraum 6–12 Monate); Termin offen |
| Annahmen | (1) Das Repo ist Evidenzquelle für die Komponente, nicht für den Dienst. (2) Organisatorische Domänen (OIS, HR, BCM, PS, COM, SSO, INQ, GC) liegen beim Betreiber. (3) Die Bewertung gilt für den aktivierten Compliance-Modus `compliance: { mode: 'c5' }`; ohne ihn werden Cloud-Kundendaten im Klartext gespeichert. (4) Branch-Protection konnte nicht ausgelesen werden (HTTP 403) und gilt als nicht nachgewiesen. |

## Gesamtbild

| Domäne | Kriterien im Scope | 🟢 | 🟡 | 🔴 | n/a | Typ-2-fähig |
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
| **Summe** | **53** | **3** | **33** | **17** | **38** | **3** |

Gezählt wird je Kriterium: Zusammengefasste Befunde wie CRY-09/10 oder OPS-30/31 zählen doppelt, CRY-01 (AC) zählt als eigenes Kriterium. Ampel: 🟢 Reifegrad 3 und E2 · 🟡 Reifegrad 2 oder E ≤ 1 · 🔴 Reifegrad ≤ 1. Die hohe Zahl 🟡 rührt überwiegend von **E1**: Die Kontrollen sind umgesetzt und getestet, aber ihre Nachweise fallen beim Betreiber an oder werden nicht ≥ 12 Monate aufbewahrt.

**Top-5-Risiken**
1. **PI-03 (KRITISCH):** Crypto-Shredding erreicht keine Read Models. Projektionen schreiben entschlüsselte Cloud-Kundendaten, die nach `shred()` bestehen bleiben.
2. **IAM-06 (KRITISCH):** Die Dokumentation empfiehlt den Supabase-`service_role`-Key, der RLS umgeht. Es fehlen Datenbankrollen mit minimalen Rechten.
3. **OPS-30/31 (KRITISCH):** Kein Mandantenkonzept und keine Negativtests für Mandantentrennung. Die Trennung über `keyScope` ist möglich, aber weder erzwungen noch nachgewiesen.
4. **CRY-09/10 (KRITISCH):** `LocalKeyProvider` (KEK im Prozessspeicher) lässt sich im C5-Modus produktiv einsetzen, ohne dass etwas warnt oder blockiert.
5. **DEV-03/10/13:** Änderungs- und Freigabegates sind nicht nachgewiesen (kein PR-Template, Branch-Protection nicht belegbar, Release ohne Freigabe), und es gibt keine SBOM.

## Befunde je Domäne

### DEV — Entwicklung

#### DEV-01 · Richtlinien Entwicklung/Beschaffung — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Es gibt eine Sicherheitsrichtlinie mit Meldeweg (`SECURITY.md:7`) und Beitragsregeln (`CONTRIBUTING.md`). TypeScript läuft im strikten Modus (`tsconfig.base.json`, `"strict": true`). Ein Linter oder Secure-Coding-Standard läuft nicht in der CI (`.github/workflows/ci.yml:40-47`: Typecheck, Build, Tests).
- **Soll (C5):** Dokumentierte Entwicklungsrichtlinie mit Secure-Coding-Standards, technisch durchgesetzt.
- **Lücke:** Es gibt keinen Secure-Coding-Standard und kein Linter-Gate.
- **Maßnahme:** → [T-008](C5-TODO.md#t-008)

#### DEV-03 · Richtlinien Änderungen — 🔴 Reifegrad 1 / E0 · HOCH
- **Ist:** Änderungen laufen über Pull Requests (Merge-Commits, z. B. PR #5). Es gibt kein PR-Template und keine `CODEOWNERS`. Branch-Protection und Rulesets waren nicht auslesbar (API: HTTP 403).
- **Lücke:** Ein dokumentiertes Änderungsverfahren (Kategorien, Testpflicht, Freigabe, Notfall) fehlt. Ob ein Direkt-Push auf `main` verhindert wird, ist nicht nachgewiesen.
- **Maßnahme:** → [T-005](C5-TODO.md#t-005)

#### DEV-05 · Designdokumentation Sicherheitsfunktionen — 🟢 Reifegrad 3 / E2 · HOCH
- **Ist:** Die Verschlüsselung, Integritätsbindung, Schlüssel-Lebenszyklus, Crypto-Shredding, Audit und das Fail-closed-Verhalten sind mit Ein-/Ausgaben und Fehlerfällen beschrieben (`docs/C5.md`, Abschnitt „Technische Umsetzung“). Die SQL-Rechtevergabe ist im Code kommentiert (`sql/eventstore.sql:489`). Alles ist versioniert in git.

#### DEV-06 · Risikobeurteilung Änderungen — 🔴 Reifegrad 0 / E0 · HOCH
- **Ist:** Es gibt keinen Risiko- oder Impact-Abschnitt für Änderungen und keinen Rollback-Plan im PR-Prozess.
- **Maßnahme:** → [T-005](C5-TODO.md#t-005)

#### DEV-07 · Testen von Änderungen — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Die CI läuft bei jedem PR (`.github/workflows/ci.yml:3-7`) mit Unit-Tests auf Node 22/24/26 (`ci.yml:19`), Integrationstests (`ci.yml:49`) und Datenbanktests gegen 8 echte Datenbanken (`ci.yml:105`). Die Sicherheitsfunktionen haben eigene Tests inklusive Fehlerfällen: Fail-closed (`test/unit/Compliance.test.ts:54`), Manipulation und Verschiebung von Chiffretext (`:91`), Crypto-Shredding (`:109`), KEK-Rotation (`:143`), Injection-Abwehr (`test/backends/sqlite.test.ts:42`), Fail-closed-Filter (`test/unit/ReadModelStores.test.ts`). Der C5-Modus läuft gegen jede Datenbank (`test/support/contract.ts:184`).
- **Lücke:** Es gibt kein SAST. Ob die Checks als Required Status Checks konfiguriert sind, ist nicht nachgewiesen. Die Logs der Actions werden standardmäßig nur 90 Tage aufbewahrt, für Typ 2 sind ≥ 12 Monate nötig.
- **Maßnahme:** → [T-007](C5-TODO.md#t-007), [T-012](C5-TODO.md#t-012)

#### DEV-08 · Protokollierung Änderungen — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Die git-Historie und der automatisch erzeugte `CHANGELOG.md` per semantic-release (`package.json:63`, Konfiguration `package.json:108-140`) machen Releases auf Commits zurückführbar.
- **Lücke:** Commits sind überwiegend unsigniert (`git log --format=%G?`: 4 von 5 `N`). Es gibt keine Build-Provenienz für das veröffentlichte Paket.
- **Maßnahme:** → [T-005](C5-TODO.md#t-005), [T-010](C5-TODO.md#t-010)

#### DEV-09 · Versionskontrolle — 🟢 Reifegrad 3 / E2 · HOCH
- **Ist:** Code, SQL-Schema (`sql/eventstore.sql`), CI-Konfiguration (`.github/workflows/`) und Abhängigkeiten (`package-lock.json`) sind versioniert. Releases werden per semantic-release versioniert und getaggt (`package.json:112`, `tagFormat`).

#### DEV-10 · Freigaben Produktion — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Jeder Push auf `main` veröffentlicht automatisch ein Paket (`.github/workflows/publish.yml:3-6`). Der Job hat minimale Rechte (`publish.yml:8`, `publish.yml:18`), aber kein `environment` mit erforderlichen Reviewern.
- **Lücke:** Vor der Veröffentlichung gibt es kein Freigabegate.
- **Maßnahme:** → [T-006](C5-TODO.md#t-006)

#### DEV-12 · Trennung der Umgebungen — 🟢 Reifegrad 3 / E2 · HOCH
- **Ist:** Die CI nutzt nur flüchtige Testdatenbanken mit Test-Zugangsdaten (`ci.yml:109-161`). Der Release-Job nutzt nur den kurzlebigen `GITHUB_TOKEN` (`publish.yml:41-55`). Im Repo liegen keine Produktions-Secrets (`.npmrc` enthält nur die Registry).

#### DEV-13 · Transparenz Softwarekomponenten (SBOM) — 🔴 Reifegrad 0 / E0 · HOCH
- **Ist:** Es wird keine SBOM erzeugt oder archiviert. Als Inventar dient einzig `package-lock.json`.
- **Maßnahme:** → [T-009](C5-TODO.md#t-009)

#### DEV-14 · Hardware/Software Dritter — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:**
  - Es gibt ein Lockfile, und `npm ci --ignore-scripts` verhindert Install-Skripte von Abhängigkeiten (`ci.yml:35`, `publish.yml:41`).
  - Dependabot ist für npm und Actions eingerichtet (`.github/dependabot.yml:3`, `:17`).
  - Die Treiber sind keine Abhängigkeiten der Bibliothek, sondern werden über `*Like`-Interfaces eingebunden.
- **Lücke:**
  - Actions sind auf Tags gepinnt statt auf SHAs (`ci.yml:23`).
  - Die CI-Container laufen auf Tags ohne Digest (`ci.yml:55`, `ci.yml:111-147`).
  - Der PostgREST-Download wird nicht per Prüfsumme verifiziert (`scripts/integration-env.sh:49`).
- **Maßnahme:** → [T-011](C5-TODO.md#t-011)

#### DEV-15 · Ausnahmen Änderungsmanagement — 🔴 Reifegrad 0 / E0 · HOCH
- **Ist:** Es gibt kein dokumentiertes Hotfix- oder Notfallverfahren mit Nachgenehmigung.
- **Maßnahme:** → [T-005](C5-TODO.md#t-005)

### OPS — Betrieb

#### OPS-10 · Richtlinien Protokollierung — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Ein Audit-Konzept mit festen Aktionen ist definiert (`src/ports/IAuditSink.ts`). Das Fail-closed-Verhalten beim Protokollieren steht in `src/app/compliance/Compliance.ts:123`.
- **Lücke:** Die Bibliothek schreibt Fehler direkt mit `console.error`, darunter `src/adapters/RedisCacheService.ts:42` und `src/app/ProjectionEngine.ts:134`. Es gibt keinen konfigurierbaren Logger und keine Redaktion.
- **Maßnahme:** → [T-014](C5-TODO.md#t-014)

#### OPS-11 · Abgeleitete Daten / Kontodaten — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Audit-Einträge enthalten keine Inhalte, der Scope steht nur als SHA-256-Hash darin (`src/app/compliance/KeyManager.ts:56`). Ein Test stellt sicher, dass keine Klartextdaten im Audit landen (`test/unit/Compliance.test.ts`, „stores payload and metadata only encrypted“).
- **Lücke:** Fehlermeldungen können Werte von Cloud-Kundendaten in Logs tragen. So reicht `src/adapters/ElasticsearchReadModelStore.ts:154` den Elasticsearch-Fehler als JSON weiter, und der kann Feldwerte zitieren. Auch Projektionsfehler werden ungefiltert geloggt (`ProjectionEngine.ts:134`).
- **Maßnahme:** → [T-014](C5-TODO.md#t-014)

#### OPS-13 · SIEM — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** `JsonLinesAuditSink` gibt JSON Lines für Log-Shipper und SIEM aus (`src/adapters/audit/AuditSinks.ts:8`). Korrelation und Alarmierung liegen beim Betreiber.

#### OPS-14 · Aufbewahrung/Schutz der Protokolldaten — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:**
  - `HashChainedAuditSink` verkettet die Einträge per SHA-256 (`AuditSinks.ts:32`), `verifyAuditChain` prüft die Kette (`AuditSinks.ts:67`). Ein Test belegt die Erkennung von Änderung, Entfernung und Umsortierung (`test/unit/Compliance.test.ts`, „HashChainedAuditSink“).
  - Events sind in der Datenbank unveränderlich, sofern der Betreiber `es_protect_events()` aufruft (`sql/eventstore.sql:1061`).
  - `es_enable_audit()` richtet pgaudit ein (`sql/eventstore.sql:1103`).
- **Lücke:** Der letzte Hash der Kette wird nicht persistiert, nach einem Neustart beginnt eine neue Kette. Es gibt keine Vorlage für eine geplante Prüfung der Kette.
- **Maßnahme:** → [T-015](C5-TODO.md#t-015)

#### OPS-15 · Zurechenbarkeit — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:**
  - Jeder Audit-Eintrag trägt den `actor`, der konfigurierbar ist (`src/app/compliance/Compliance.ts:122`, Option `actor`).
  - Jedes Event trägt `created_by` im Klartext (`src/domain/event.ts:28`). Es ist an den Chiffretext gebunden (Associated Data, `Compliance.ts:461`).
  - Der Nachweis fällt beim Betreiber an, nämlich in seiner Audit-Senke.

#### OPS-17 · Verfügbarkeit Überwachungssoftware — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Fällt die Audit-Senke aus, schlägt die Operation fehl (Fail-closed, `Compliance.ts:123`). Es gibt also keine unprotokollierten Aktionen. Ein Heartbeat oder eine Metrik zum Ausfall gibt es nicht.
- **Maßnahme:** → [T-015](C5-TODO.md#t-015)

#### OPS-18 · Umgang mit Schwachstellen — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:**
  - Ein Meldeweg über GitHub Security Advisories ist beschrieben (`SECURITY.md:7`).
  - Die Unterstützung der Versionen ist geregelt (`SECURITY.md:3`).
  - Akzeptierte Advisories sind dokumentiert (`SECURITY.md:23`).
- **Lücke:** Es gibt keine Schweregrade nach CVSS mit Behebungsfristen und keine Nachverfolgung.
- **Maßnahme:** → [T-013](C5-TODO.md#t-013)

#### OPS-25 · Schwachstellenscans — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** `npm audit --omit=dev --audit-level=moderate` läuft als blockierender CI-Schritt (`ci.yml:38`). Dependabot prüft Abhängigkeiten (`.github/dependabot.yml`).
- **Lücke:** Es gibt kein SAST und keinen Secret-Scan im Repo. Ob GitHub Secret Scanning aktiv ist, ist nicht nachgewiesen.
- **Maßnahme:** → [T-007](C5-TODO.md#t-007)

#### OPS-29 · Extern bezogene Komponenten — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Das Node.js-Minimum steht in `package.json` (`engines.node >= 22`). Die CI testet alle drei unterstützten Major-Versionen (`ci.yml:19`). Dependabot aktualisiert die Abhängigkeiten.
- **Lücke:** Ein EOL-Tracking für die unterstützten Datenbank- und Treiberversionen ist nicht dokumentiert. → [T-013](C5-TODO.md#t-013)

#### OPS-30/31 · Trennung von Datensätzen — 🔴 Reifegrad 1 / E0 · KRITISCH
- **Ist:**
  - Die Bibliothek kennt keine Mandanten.
  - Kryptographische Trennung ist über `keyScope` möglich (`Compliance.ts`, Option `keyScope`). Die Durchsetzung auf Datenbankebene obliegt dem Betreiber (RLS-Warnung: `sql/eventstore.sql:1525`; RLS bei Neuinstallation: `sql/eventstore.sql:83`).
- **Lücke:** Es gibt kein mandantenfähiges Preset und keine Negativtests, die einen mandantenübergreifenden Zugriff prüfen.
- **Maßnahme:** → [T-004](C5-TODO.md#t-004)

### IAM — Identitäten und Zugriff

#### IAM-01 · Richtlinie Zugriffsberechtigungen — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:**
  - Alle Funktionen laufen als `SECURITY INVOKER` (`sql/eventstore.sql:489`).
  - Die Projektionsfunktionen dürfen nur `service_role` aufrufen (`sql/eventstore.sql:1480`).
  - Die Schlüsseltabelle hat RLS und ist nur für `service_role` zugänglich (`sql/eventstore.sql:157`).
- **Lücke:** Für die Nicht-Supabase-Backends gibt es kein Rollenmodell. → [T-003](C5-TODO.md#t-003)

#### IAM-06 · Privilegierte Zugriffsberechtigungen — 🔴 Reifegrad 1 / E1 · KRITISCH
- **Ist:** Die Dokumentation empfiehlt auf dem Server den `service_role`-Key (README, Abschnitt „Create the event store“). Dieser Key umgeht RLS vollständig.
- **Lücke:** Es gibt keine Rollen mit minimalen Rechten für Schreiben, Projizieren und Administrieren, und keine Negativtests dazu.
- **Maßnahme:** → [T-003](C5-TODO.md#t-003)

#### IAM-07 · Zugriff auf Cloud-Kundendaten — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Lesezugriffe und Exporte werden protokolliert: `event.read` und `snapshot.read` (`Compliance.ts`, `auditReads`), `data.export` (`Compliance.ts:243`). Genehmigung und Information der Kunden liegen beim Betreiber.

### CRY — Kryptographie

#### CRY-01 · Richtlinie Kryptographie — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Die Verfahren richten sich nach BSI TR-02102-1: AES-256-GCM (`src/app/compliance/KeyManager.ts:9`), 96-Bit-Zufalls-IV (`KeyManager.ts:26`), 128-Bit-Tag. Sie sind in `docs/C5.md` beschrieben. Die Kryptorichtlinie des Dienstes muss der Betreiber erstellen.

#### CRY-01 (AC) · Post-Quanten-Strategie — 🔴 Reifegrad 1 / E0 · NIEDRIG
- **Ist:** Die symmetrischen Verfahren (AES-256) gelten als robust. Das Umschlagformat ist versioniert (`es_enc: 1`) und damit kryptoagil. Azure Key Vault wrappt jedoch per RSA-OAEP (`src/adapters/kms/KeyProviders.ts`, `AzureKeyVaultKeyProvider`). Ein Krypto-Inventar und ein PQC-Plan fehlen.
- **Maßnahme:** → [T-019](C5-TODO.md#t-019)

#### CRY-02 · Krypto-Änderungsmanagement — 🔴 Reifegrad 1 / E0 · HOCH
- **Ist:** Das versionierte Umschlagformat (`es_enc`) ermöglicht eine Migration. Ein Verfahren für Algorithmuswechsel, etwa zum Umverschlüsseln vorhandener Daten, fehlt.
- **Maßnahme:** → [T-019](C5-TODO.md#t-019)

#### CRY-03 · Überprüfung Verfahren — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Die Verfahrensbeschreibung steht in `docs/C5.md`. Die jährliche Prüfung ist als wiederkehrende Pflicht aufgeführt, liegt aber beim Betreiber.

#### CRY-04 · Schutz bei Übertragung — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Nur der Vault-Adapter erzwingt HTTPS (`src/adapters/kms/KeyProviders.ts:167`). Für Datenbanken, Redis und Elasticsearch prüft die Bibliothek TLS nicht, auch nicht im C5-Modus.
- **Maßnahme:** → [T-016](C5-TODO.md#t-016)

#### CRY-05 · Verschlüsselung bei Speicherung — 🟡 Reifegrad 3 / E1 · KRITISCH
- **Ist:**
  - Im C5-Modus werden Payload und Metadaten als ein Umschlag verschlüsselt (`Compliance.ts`, `encryptEvent`).
  - Snapshots werden verschlüsselt (`encryptSnapshot`), ebenso geteilte Cache-Einträge (`Compliance.ts:404`).
  - Tests belegen, dass kein Klartext in der Datenbank steht: `test/unit/Compliance.test.ts` sowie der Contract-Test gegen alle Datenbanken (`test/support/contract.ts:184`).
- **Lücke (E):** Es entsteht nur dann ein laufender Nachweis, wenn die CI-Läufe aufbewahrt werden (→ T-012). Ohne Compliance-Modus gibt es keine Verschlüsselung auf Anwendungsebene (Opt-in).

#### CRY-06 · Sichere Schlüsselerzeugung — 🟡 Reifegrad 3 / E1 · KRITISCH
- **Ist:** DEKs (`KeyManager.ts:148`) und IVs (`KeyManager.ts:26`) stammen aus `node:crypto.randomBytes`, IDs aus `randomBytes` und `randomUUID` (`src/adapters/shared/records.ts:10`).
- **Lücke:** `Math.random` wird für Bezeichner ohne Sicherheitsfunktion verwendet:
  - Realtime-Topic (`src/adapters/SupabaseEventPublisher.ts:20`)
  - Index-Generation (`src/adapters/ElasticsearchReadModelStore.ts:167`)
  - Backoff-Jitter (`src/adapters/dynamodb/DynamoDbEventRepository.ts:176`)

  Das ist kein Schlüsselmaterial. Zur Vermeidung von Rückfragen sollte trotzdem durchgängig der CSPRNG verwendet werden. → [T-017](C5-TODO.md#t-017)

#### CRY-07 · Schlüsselrotation — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:** DEKs rotieren automatisch nach `dataKeyRotationDays`, standardmäßig 90 Tage (`KeyManager.ts:83`). Die Neuumhüllung mit dem aktuellen KEK übernimmt `rewrapAll` (`KeyManager.ts:120`), protokolliert als `key.rewrap`. Ein Test belegt die Rotation und das Abschalten des alten KEK (`test/unit/Compliance.test.ts:143`). Die KEK-Rotation selbst stößt der Betreiber an.

#### CRY-09/10 · Schlüsselbereitstellung und -speicherung — 🟡 Reifegrad 2 / E1 · KRITISCH
- **Ist:**
  - Der KEK verlässt bei AWS, Azure, GCP und Vault das KMS nicht (`src/adapters/kms/KeyProviders.ts`).
  - DEKs werden nur umhüllt gespeichert, entpackte DEKs bleiben höchstens `dataKeyCacheMs` im Speicher (`KeyManager.ts:84`).
  - Ohne Schlüsselanbieter startet der Event Store nicht (`Compliance.ts:86-88`).
- **Lücke:** `LocalKeyProvider` (`KeyProviders.ts:13`) ist im C5-Modus nicht gesperrt. Ein KEK im Prozessspeicher genügt CRY-10 nicht.
- **Maßnahme:** → [T-001](C5-TODO.md#t-001)

#### CRY-12/14 · Statusänderungen, sichere Deaktivierung — 🟡 Reifegrad 3 / E1 · KRITISCH
- **Ist:** `shred()` vernichtet die Schlüssel eines Scopes (`KeyManager.ts:111`) und protokolliert `key.shred`. Ein Test belegt das (`test/unit/Compliance.test.ts:109`).

#### CRY-13 · Kompromittierte Schlüssel — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Ein KEK-Wechsel mit anschließendem `rotateKeyEncryptionKeys()` ist möglich. Bei einem kompromittierten DEK fehlt dagegen ein Verfahren zum Umverschlüsseln betroffener Daten. → [T-019](C5-TODO.md#t-019)

#### CRY-17 · Lebenszyklus — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:** Der Lebenszyklus wird lückenlos protokolliert: `key.create`, `key.rewrap`, `key.shred` mit Schlüssel-ID und Scope-Hash (`KeyManager.ts`).

#### CRY-18/19 · Externe KMS, kundenverwaltete Schlüssel — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:** Es gibt Adapter für AWS KMS (mit EncryptionContext, `KeyProviders.ts:66`), Azure Key Vault/Managed HSM, Google Cloud KMS (mit AAD) und Vault Transit. BYOK ist über das KMS möglich. Die Protokollierung der KMS-Nutzung erfolgt im KMS des Betreibers.

### COS — Kommunikationssicherheit

#### COS-01 · Technische Schutzmaßnahmen (Input-Validierung) — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:**
  - SQL-Bezeichner sind nur als einfache Namen zugelassen (`src/adapters/sql/SqlClient.ts:21`), ebenso Mongo-Feldnamen (`src/adapters/mongodb/MongoClient.ts:92`). Alle Werte werden parametrisiert übergeben.
  - Filter schlagen geschlossen fehl (`src/domain/readModel.ts:120`).
  - `es_project` sperrt Event-Tabellen samt Partitionen (`sql/eventstore.sql:881`).
  - Tests: `test/backends/sqlite.test.ts:42`, `test/unit/ReadModelStores.test.ts`.

#### COS-08 · Richtlinien Datenübertragung — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist / Lücke:** wie bei CRY-04. → [T-016](C5-TODO.md#t-016)

### PSS — Sicherheit für Cloud-Kunden

#### PSS-02 · Identifikation Schwachstellen — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Tests, der Audit-Gate (`ci.yml:38`) und Dependabot sind vorhanden. SAST und externer Pentest fehlen. → [T-007](C5-TODO.md#t-007)

#### PSS-03 · Information über bekannte Schwachstellen — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Akzeptierte Advisories sind in `SECURITY.md:23` dokumentiert. Advisories mit CVE, CVSS und EPSS, ein Kundeninformationsprozess und CSAF fehlen.
- **Maßnahme:** → [T-013](C5-TODO.md#t-013)

#### PSS-04 · Fehlerbehandlung und Protokollierung — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Audit-Einträge halten fest, wer wann auf welche Aggregate zugegriffen hat, sie sind manipulationserkennbar und enthalten keine Inhalte. Eine Schnittstelle, über die Kunden ihre eigenen Audit-Einträge abfragen, gibt es nicht.
- **Maßnahme:** → [T-018](C5-TODO.md#t-018)

#### PSS-09 · Autorisierungsmechanismen — 🟡 Reifegrad 2 / E1 · HOCH
- **Ist:** Die Funktionen laufen als `SECURITY INVOKER`, sodass RLS greift (`sql/eventstore.sql:489`). Neue Installationen erhalten RLS (`sql/eventstore.sql:83`). Die Rechte der Projektionsfunktionen sind eingeschränkt (`sql/eventstore.sql:1480`). Die Policies schreibt der Betreiber.

### PI — Portabilität und Löschung

#### PI-01 · Ein-/Ausgabeschnittstellen — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:** `exportAggregate()` liefert die Events entschlüsselt als JSON und protokolliert `data.export` (`Compliance.ts:243`). Eine Integritätsvalidierung für den Export (Hash oder Signatur) fehlt. → [T-020](C5-TODO.md#t-020)

#### PI-03 · Sichere Datenlöschung — 🟡 Reifegrad 2 / E1 · KRITISCH
- **Ist:** `shred()` macht Events unlesbar, löscht Snapshots und leert die Caches (`Compliance.ts`, `ComplianceService.shred`). Die Wirkung auf Backups hängt von deren Aufbewahrung bzw. von der Vernichtung des KEK ab (`docs/C5.md`).
- **Lücke:** **Read Models** (Projektionen) bleiben bestehen. Es gibt auch keinen Löschnachweis für den Kunden über alle Speicher.
- **Maßnahme:** → [T-002](C5-TODO.md#t-002)

### AM — Asset Management

#### AM-04 · Software-Inventar — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Als Inventar dient `package-lock.json`. Es gibt keine SBOM je Release. → [T-009](C5-TODO.md#t-009)

#### AM-09 · Klassifizierung und Kennzeichnung — 🟡 Reifegrad 3 / E1 · HOCH
- **Ist:** Event-Typen sind klassifiziert (`Compliance.ts:117`), die Stufe wird in `metadata.es_classification` gekennzeichnet. Ein Test belegt das (`test/unit/Compliance.test.ts:84`). Die jährliche Prüfung der Stufen liegt beim Betreiber.

### SIM — Sicherheitsvorfälle

#### SIM-01 · Richtlinie Sicherheitsvorfälle — 🔴 Reifegrad 1 / E1 · HOCH
- **Ist:** Es gibt nur den Meldeweg in `SECURITY.md:7`. Der Prozess für Vorfälle in der Bibliothek fehlt (Bewertung, Fix, Information der Nutzer). → [T-013](C5-TODO.md#t-013)

## Nicht anwendbar

| Kriterium | Begründung |
|---|---|
| DEV-02 | Keine ausgelagerte Entwicklung erkennbar. Bestätigung: siehe offene Fragen. |
| DEV-11 | Die Bibliothek betreibt keine Entwicklungs- oder Testumgebungen; die CI-Datenbanken sind flüchtige Container. |
| OPS-01…05 | Kapazität und Malware-Schutz betreffen die Laufzeitumgebung des Betreibers. |
| OPS-06…09 | Datensicherung liegt beim Betreiber. Wichtig für ihn: Key Store mitsichern und den Restore inklusive Key Store testen (`docs/C5.md`). |
| OPS-12 | Aufbewahrung und Löschung der Protokolle im SIEM des Betreibers |
| OPS-26, OPS-34/35 | Es werden keine Images oder Container ausgeliefert. |
| IAM-02…05, IAM-08/09 | Die Bibliothek verwaltet keine Identitäten oder Passwörter. |
| CRY-08, CRY-15 | Es werden keine Zertifikate und keine Pre-Shared Keys verwaltet. |
| CRY-16 | Kontinuität des Schlüsselmanagements: Backup von Key Store und KMS liegt beim Betreiber. |
| COS-02…07 | Netzwerk und Topologie des Betreibers |
| PSS-05…08, PSS-10/11 | Authentisierung, Session und Passwörter liegen in der Anwendung bzw. bei Supabase Auth; kein SDN, keine Images |
| PSS-12 | Die Region von Datenbank, KMS und Backups wählt der Betreiber. |
| PI-02 | Vertragliche Regelungen des Betreibers |

## Offene Fragen an den Cloud-Anbieter

1. Welcher Cloud-Dienst setzt die Bibliothek ein? Mit welchem Servicemodell und Betriebsmodell (Supabase, Hyperscaler, eigene Infrastruktur), und mit welchem Ziel-Testierungstermin?
2. Welche Branch-Protection bzw. welche Rulesets gelten für `main`? Gibt es Required Reviews, Required Status Checks, ein Verbot von Force-Pushes und eine Pflicht zu signierten Commits? Über die Integration war das nicht lesbar (HTTP 403).
3. Sind GitHub Secret Scanning, Push Protection und Dependabot Security Alerts aktiv? Wie lange werden die Logs der Actions aufbewahrt?
4. Welches KMS und welche Region sind vorgesehen, und wer verwaltet den KEK (Anbieter oder Kunde, BYOK)?
5. In welches SIEM fließt das Audit-Log, mit welcher Aufbewahrung und welchem Zugriffsschutz?
6. Wie lange werden Datenbank-Backups (inklusive Key Store) aufbewahrt? Davon hängt die Wirksamkeit des Crypto-Shreddings in Backups ab.
7. Ist der Dienst mandantenfähig, und wie werden Mandanten getrennt (Datenbank, Schema, RLS, Schlüssel)?
8. Wer veröffentlicht das Paket und wer nutzt es? Gibt es externe Beitragende (DEV-02)?
