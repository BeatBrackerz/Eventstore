# C5-Roadmap — @beatbrackerz/eventstore · Stand 2026-12-15 · Commit 0989a07

Grundlage: [C5-AUDIT.md](C5-AUDIT.md) (17 🔴, 33 🟡, 3 🟢 bei 53 bewerteten Kriterien) und [C5-TODO.md](C5-TODO.md). Jeder Meilenstein endet in einem prüfbaren Zustand. Aufwände in Personentagen (PT), gerechnet aus den Einzelaufgaben. Startdatum: Annahme 2027-01-04 (erster Arbeitstag 2027), Ziel-Testierungstermin noch offen (siehe offene Fragen im Audit).

## Übersicht

| Meilenstein | Zeitraum (Annahme) | ToDos | Aufwand | Exit-Kriterium |
|---|---|---|---|---|
| M0 — Blutungen stoppen | KW 1–3 2027 | T-001, T-002, T-003, T-004 | 7,5 PT | Alle KRITISCH-Befunde der Bibliothek behoben und durch CI-Tests belegt |
| M1 — Pipeline und Supply Chain | KW 3–8 2027 | T-005, T-006, T-007, T-008, T-009, T-010, T-011, T-012, T-013, T-016, T-017, T-019 | 12,0 PT | Jeder Merge und jedes Release erzeugt automatisch datierte Nachweise; alle 🔴 behoben |
| M2 — Betrieb nachweisbar | KW 8–12 2027 | T-014, T-015 + O-001, O-003, O-005, O-006, O-008 | 3,5 PT (Code) | Protokollierung redigiert und verkettet, täglich geprüft; Betreiberprozesse dokumentiert |
| M3 — Kundenschnittstelle | KW 12–16 2027 | T-018, T-020 + O-004, O-009 | 3,0 PT (Code) | Kunden können Audit-Einträge und Exporte selbst abrufen und prüfen |
| M4 — Typ-2-Beobachtungszeitraum | ab KW 17 2027, 6–12 Monate | keine neuen Maßnahmen | laufend | Nachweise über den gesamten Zeitraum lückenlos |
| **Summe Code** | | 20 ToDos | **26,0 PT** | |

Die PT-Summen in der Tabelle sind gerechnet:
- M0 = 0,5 + 2 + 3 + 2
- M1 = 1 + 0,5 + 1 + 1,5 + 1 + 1 + 1 + 0,5 + 1 + 2 + 0,5 + 1
- M2 = 2 + 1,5
- M3 = 2 + 1

Die organisatorischen Aufgaben (O-001…O-009) liegen beim Betreiber und sind nicht in PT erfasst.

## M0 — Blutungen stoppen (KW 1–3 2027)

- **Ziel:** Kein KRITISCH-Befund bleibt offen: Schlüssel nur im KMS, Löschung vollständig, minimale Rechte, Mandantentrennung nachgewiesen.
- **ToDos:**
  - T-001: LocalKeyProvider sperren (0,5 PT)
  - T-002: Shredding auf Read Models (2 PT)
  - T-003: Datenbankrollen (3 PT)
  - T-004: Mandantentrennung (2 PT)
- **Kriterien:** CRY-09, CRY-10, PI-03, IAM-01, IAM-06, OPS-30, OPS-31
- **Exit-Kriterium:** Testierungsreife (Typ 1) für die Kryptoschicht, die Löschung und die Zugriffstrennung der Bibliothek. Negativtests (fremde Rolle, fremder Mandant, LocalKeyProvider, Restdaten nach Shred) laufen grün in der CI.
- **Aufwand:** 7,5 PT
- **Rollen:** Entwicklung (Backend/Datenbank), Security-Review

## M1 — Pipeline und Supply Chain (KW 3–8 2027)

- **Ziel:** Änderungen und Releases sind gesteuert, nachvollziehbar und erzeugen ihre Nachweise selbst.
- **ToDos:**
  - T-005: Änderungsverfahren (1 PT)
  - T-006: Freigabegate (0,5 PT)
  - T-007: SAST und Secret-Scan (1 PT)
  - T-008: Linter-Gate (1,5 PT)
  - T-009: SBOM (1 PT)
  - T-010: Provenienz (1 PT)
  - T-011: Pinning (1 PT)
  - T-012: Nachweisaufbewahrung (0,5 PT)
  - T-013: Schwachstellenprozess (1 PT)
  - T-016: TLS-Durchsetzung (2 PT)
  - T-017: CSPRNG (0,5 PT)
  - T-019: Krypto-Änderungsverfahren und PQC-Plan (1 PT)
- **Reihenfolge:** zuerst T-005 (Voraussetzung für T-007) und T-017 (Voraussetzung für T-008), danach T-006 → T-010.
- **Kriterien:** DEV-01, DEV-03, DEV-06, DEV-07, DEV-08, DEV-10, DEV-13, DEV-14, DEV-15, OPS-18, OPS-25, OPS-29, PSS-02, PSS-03, SIM-01, AM-04, CRY-02, CRY-04, CRY-06, CRY-13, CRY-01 (AC), COS-08
- **Exit-Kriterium:** Testierungsreife (Typ 1) für DEV und für die Lieferkette. Dazu gehören:
  - Ruleset-Export
  - Release mit Freigabe, SBOM und Attestation
  - blockierende CodeQL- und Gitleaks-Checks
  - Monatsarchiv der Testreports

  Danach ist kein 🔴-Befund mehr offen.
- **Aufwand:** 12,0 PT
- **Rollen:** Entwicklung, DevOps, Repo-Admin (Rulesets, Environments, Secret Scanning)

## M2 — Betrieb nachweisbar (KW 8–12 2027)

- **Ziel:** Die Protokollierung enthält keine Inhalte und ist manipulationserkennbar, wird lückenlos geprüft und vom Betreiber in Prozesse eingebettet.
- **ToDos:**
  - T-014: Logger mit Redaktion (2 PT)
  - T-015: Audit-Anker und Überwachung (1,5 PT)
  - Betreiber: O-001 Richtlinien, O-003 Restore-Test inkl. Key Store, O-005 Subdienstleister, O-006 BCM inkl. KMS-Ausfall, O-008 Incident-Response
- **Kriterien:** OPS-10, OPS-11, OPS-14, OPS-17, OPS-08, CRY-16, SSO, BCM, SIM
- **Exit-Kriterium:** Testierungsreife (Typ 1) für die Protokollierung. Tägliche Prüfprotokolle der Audit-Kette liegen vor, ein Restore-Test mit entschlüsselter Stichprobe ist dokumentiert.
- **Aufwand:** 3,5 PT (Code); Betreiberaufwand gesondert
- **Rollen:** Entwicklung, Betrieb/SRE, ISB

## M3 — Kundenschnittstelle (KW 12–16 2027)

- **Ziel:** Kunden sehen ihre Audit-Einträge und erhalten prüfbare Exporte.
- **ToDos:**
  - T-018: Audit-Store mit Kundenabfrage (2 PT)
  - T-020: Integritätsnachweis für Exporte (1 PT)
  - Betreiber: O-004 Pentest, O-009 Region
- **Kriterien:** PSS-04, PI-01, OPS-22, PSS-12
- **Exit-Kriterium:** Testierungsreife (Typ 1) für die kundensichtbaren Kontrollen. Pentest-Bericht ohne offene kritische oder hohe Findings.
- **Aufwand:** 3,0 PT (Code)
- **Rollen:** Entwicklung, Produkt (Kundendoku), externer Pentester

## M4 — Typ-2-Beobachtungszeitraum (ab KW 17 2027, 6–12 Monate)

- **Ziel:** Nachweisen, dass die Kontrollen über den Zeitraum wirksam sind. Neue Maßnahmen kommen hier nicht hinzu.
- **Tätigkeiten:** Die wiederkehrenden Pflichten (Tabelle unten) einhalten und ihre Nachweise sammeln, Abweichungen als Vorfälle bzw. Ausnahmen dokumentieren (SP-03).
- **Exit-Kriterium:** Testierung Typ 2. Für jede Pflicht liegen die Nachweise des gesamten Zeitraums vor.
- **Rollen:** ISB, Betrieb, Entwicklung, interne Revision

## Wiederkehrende Pflichten

| Pflicht | C5 | Frequenz | Nachweis |
|---|---|---|---|
| Lieferanten-Advisories auswerten (Dependabot, npm, KMS/Datenbank-Hersteller) | PSS-03 | **täglich** | Alert-Historie, Labels/Tickets (T-013) |
| Prüfung der Audit-Kette (`verifyAuditChain`) | OPS-14, PSS-04 | täglich | Prüfprotokoll mit Datum (T-015) |
| Integritätsstichprobe (`compliance.verifyAggregate`) | OPS-14, CRY-05 | monatlich | Ergebnisprotokoll |
| Archivierung der CI-Testreports | DEV-07 | monatlich | Monatsarchiv (T-012) |
| SBOM je Release | DEV-13 | je Release | Release-Asset (T-009) |
| Freigabe je Release | DEV-10 | je Release | Deployment-Historie (T-006) |
| Rezertifizierung der Berechtigungen (Repo-Admins, Release-Freigeber, KMS-Key-Policies, Datenbankrollen) | IAM-05 | jährlich, privilegierte Rollen halbjährlich | Review-Protokoll mit Freigabe |
| KEK-Rotation und Neuumhüllung (`rotateKeyEncryptionKeys`) | CRY-07 | jährlich bzw. nach KMS-Richtlinie | Audit `key.rewrap`, KMS-Log |
| Krypto-Review gegen TR-02102 und PQC-Stand | CRY-03, CRY-01 (AC) | jährlich | Review-Notiz zu `docs/C5.md` (T-019) |
| Restore-Test inkl. Key Store | OPS-08, CRY-16 | jährlich | Testprotokoll mit RTO/RPO, entschlüsselte Stichprobe (O-003) |
| Penetrationstest inkl. Kryptoschicht | OPS-22, PSS-02 AC | jährlich | Bericht + Nachverfolgung (O-004) |
| Review der Klassifizierungsstufen (`classification`) | AM-09 | jährlich | Klassifikationsübersicht |
| Review Netzkonfiguration/Firewall (DB, KMS, Redis) | COS-03 | jährlich + bei wesentlicher Änderung | Review-Bericht |
| Review Netztopologie-Doku inkl. Speicherorten | COS-07 | jährlich | versionierte Doku |
| BCM-Test (u. a. KMS-Ausfall) | BCM-04 | jährlich | Übungsprotokoll (O-006) |
| Risikobeurteilung | OIS-08 | jährlich + anlassbezogen | Risikoregister (O-002) |
| Internes Audit + Managementbewertung | COM-03, COM-04 | jährlich | Auditbericht, Protokoll |
| Abgleich Backup-Aufbewahrung ↔ Löschfristen (Wirksamkeit Crypto-Shredding in Backups) | PI-03, OPS-09 | jährlich | Abgleichsprotokoll |
