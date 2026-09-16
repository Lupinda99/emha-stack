# Phase 1a — EMHA Collector

**Stand:** 2026-09-16 · **Status:** Vorschlag, noch nicht freigegeben
**Format:** Masterplan Kap. 165 (IST / SOLL / Betroffene Dateien / Migration / Risiken / Testplan / Rollback)

**Änderung am Masterplan:** Phase 1 wird geteilt. Phase 1a ist ein **Collector** — eine `.exe`, die einmal läuft, sammelt und abliefert. Kein Windows-Dienst, kein Heartbeat, keine Command-Queue, keine dauerhafte Agent-Identität. Phase 1b macht daraus den Agent aus Kap. 5–9; die Collector-Module werden dabei unverändert weiterverwendet.

---

## IST

Der heutige Weg, Kundendaten nach doku zu bekommen:

```
PowerShell-Skript kopieren
   ↓  manuell
auf dem Server ausführen
   ↓  manuell
JSON-Datei zurückholen
   ↓  manuell
in doku hochladen
   ↓
Preview → Konfliktauswahl → Commit
```

Drei benannte Probleme (Nutzer, 2026-09-16):

1. **Doppelte Geräte beim Re-Import.** Ursache verifiziert: `general_devices` besitzt keine stabile Identität. Vorhanden sind nur `name`, `ip_adresse`, `mac_adresse`. `device-match.js` matcht deshalb über MAC und normalisierten Namen — nach der Gewichtung in Masterplan Kap. 52 ein *mittleres* und ein *schwaches* Signal. Ändert ein Gerät die NIC oder wird es umbenannt, ist es für den Import ein neues Gerät.
2. **Daten unvollständig oder falsch.** Das Skript liest nur, was es ohne besondere Rechte und ohne WMI-Zugriff scrapen kann.
3. **Zu viele manuelle Schritte.** Vier Handgriffe pro Kunde und Durchlauf, bevor überhaupt etwas zu sehen ist.

Bereits vorhanden und wiederverwendbar:

- `doku/windows-import.js` (380 Z.) — nimmt bereits JSON aus einem PowerShell-Export entgegen.
- `doku/import-scan.js` (419 Z.) — Netzwerk-Scan-Import inkl. Re-Scan-Diff.
- `doku/device-match.js` (200 Z.) — datenbankfreie Matching-Engine mit `machine`/`hand`/`append`-Vertrauensstufen; schreibt nie `passwort`, `username`, `location_id`, `tags`.
- `doku/data/mac-vendors.tsv` — lokale IEEE-OUI-Datenbank, 58.000 Einträge.
- Preview→Commit-Pipeline mit Konfliktauswahl im Frontend.

## SOLL

```
EmhaCollector.exe auf dem Zielsystem starten
   ↓
sammelt mit lokalen Rechten (WMI, Registry, AD, DHCP, DNS, Hyper-V)
   ↓  HTTPS, Bearer-Token
doku: Rohdaten landen in rmm_inventory_uploads
   ↓
Preview → Konfliktauswahl → Commit   (unverändert, bewusst)
```

Aus vier manuellen Schritten wird einer. Die menschliche Freigabe bleibt — Masterplan Kap. 54 verlangt sie ausdrücklich, und sie ist der Grund, warum ein kompromittiertes Token die Dokumentation nicht beschädigen kann.

### Umsetzung in zwei Stufen

**Stufe 1 — Datei-kompatibel.** Der Collector erzeugt exakt das JSON-Format, das `windows-import.js` heute schon akzeptiert. Damit ist er am ersten Tag testbar, ohne dass am Backend eine Zeile geändert wird. Rollback = die `.exe` nicht benutzen.

**Stufe 2 — Direktupload.** Derselbe Collector lädt selbst hoch. Erst dafür werden Backend und Schema angefasst.

### Was gesammelt wird

Neu, für die Identität (Kap. 13, 52):

| Feld | Quelle |
|---|---|
| `machine_guid` | `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` |
| `smbios_uuid` | `Win32_ComputerSystemProduct.UUID` |
| `serial` | `Win32_BIOS.SerialNumber` |
| `ad_object_guid` | AD-Abfrage, nur wenn domänengebunden |

Für vorhandene doku-Felder:

| doku-Feld | Quelle | Vertrauen |
|---|---|---|
| `name` | Hostname | hand |
| `ip_adresse` | primäre IPv4 | machine |
| `mac_adresse` | primäre NIC | machine |
| `os` | Caption + Version + Build | machine |
| `geraetetyp` | abgeleitet: Server / DC / Hyper-V-Host / VM / Workstation / Notebook | hand |
| `bemerkungen` | nur statische Fakten (Hersteller, Modell, RAM, CPU) | append |

Auf einem Server bzw. DC zusätzlich, für die kundenweite Doku — das ist der Teil, der heute am meisten Handarbeit kostet:

```
AD-Benutzer und -Gruppen        → it_users
DHCP-Bereiche und Reservierungen → network_overview, general_devices
DNS-Zonen und A-Records         → general_devices (Namensauflösung)
Hyper-V-Hosts und VMs           → general_devices + device_relations
Drucker                         → general_devices
Domäne, Gateway, DNS-Server     → network_overview
```

Keine Passwörter, keine Hashes, keine Kerberos-Secrets, keine privaten Schlüssel (Kap. 11, hart).

### Matching nach der Erweiterung

```
stark   machine_guid · smbios_uuid · serial · ad_object_guid   → automatisch verknüpft
mittel  MAC-Adresse                                            → vorgeschlagen
schwach normalisierter Name                                    → vorgeschlagen
```

Bei mehrdeutigem Treffer: `[Verknüpfen] [Als neues Gerät aufnehmen] [Später entscheiden]` (Kap. 52). Nie automatisch über IP allein zusammenführen.

---

## Betroffene Dateien

**Neu:**

```
agent/Emha.Collector/
├── Emha.Collector.csproj
├── Program.cs                  Ablauf, CLI-Argumente, Ausgabe
├── Collectors/
│   ├── IdentityCollector.cs    MachineGuid, SMBIOS-UUID, Serial, AD-GUID
│   ├── SystemCollector.cs      OS, Hardware, Gerätetyp-Ableitung
│   ├── NetworkCollector.cs     Adapter, IP, MAC, Gateway, DNS
│   ├── AdCollector.cs          nur auf DC
│   ├── DhcpDnsCollector.cs     nur bei installierter Rolle
│   ├── HyperVCollector.cs      nur bei installierter Rolle
│   └── PrinterCollector.cs
├── Upload/
│   └── InventoryUploader.cs    HTTPS, Bearer, Retry mit Backoff
└── Model/InventoryPayload.cs   schemaVersion, collectorVersion
agent/build.sh                  dotnet publish im Container
doku/agent-api.js               neuer Router /api/agent/v1/*
doku/migrations/002_device_identity.sql
doku/migrations/003_enrollment_profiles.sql
tests/device-match.test.js
docs/agent-protocol.md
```

**Geändert:**

```
doku/schema.sql        → eingefroren als migrations/001_baseline.sql
doku/server.js         → Migrationsrunner statt schema.sql-Neuausführung; Router einhängen
doku/device-match.js   → starke Identitätssignale als oberste Matching-Stufe
doku/windows-import.js → nimmt zusätzlich das Collector-Format an
doku/public/app.js     → Enrollment-UI (Token erzeugen/widerrufen) je Standort
caddy/Caddyfile        → handle-Block für /api/agent/* ohne forward_auth
docker-compose.yml     → unverändert (der Collector ist kein Dienst)
```

---

## Migration

Drei Migrationen, alle additiv, keine löscht und keine ändert bestehende Spalten.

**`001_baseline.sql`** — die heutige `schema.sql` unverändert eingefroren, dazu eine `schema_migrations`-Tabelle. Beim Start wird sie auf einer bestehenden Datenbank als "bereits angewendet" markiert, ohne zu laufen. Löst CONFLICT 2 aus der Bestandsaufnahme, ohne produktive Daten anzufassen.

**`002_device_identity.sql`**

```sql
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS machine_guid    TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS smbios_uuid     TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS serial          TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS ad_object_guid  TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS last_seen_at    TIMESTAMPTZ;
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS last_source     TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_gd_machine_guid ON general_devices (customer_id, machine_guid)
  WHERE machine_guid <> '';
CREATE INDEX IF NOT EXISTS idx_gd_smbios_uuid  ON general_devices (customer_id, smbios_uuid)
  WHERE smbios_uuid <> '';
CREATE INDEX IF NOT EXISTS idx_gd_serial       ON general_devices (customer_id, serial)
  WHERE serial <> '';
```

Die 124 vorhandenen Geräte bekommen leere Werte und verhalten sich exakt wie bisher. Sobald der Collector das erste Mal über ein Gerät läuft, füllen sich die Felder und das Gerät wird ab dann sicher wiedererkannt.

**`003_enrollment_profiles.sql`** — `rmm_enrollment_profiles` nach Kap. 50 (Name bewusst schon final, damit Phase 1b nichts umbenennen muss) und `rmm_inventory_uploads` als Rohdaten-Landezone.

```sql
CREATE TABLE IF NOT EXISTS rmm_enrollment_profiles (
  id           SERIAL PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id  INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  name         TEXT NOT NULL DEFAULT '',
  token_hash   TEXT NOT NULL,              -- SHA-256, Klartext nur einmal bei Erzeugung sichtbar
  enabled      BOOLEAN NOT NULL DEFAULT true,
  expires_at   TIMESTAMPTZ,
  max_uses     INTEGER,
  use_count    INTEGER NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rmm_inventory_uploads (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id   INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  profile_id    INTEGER REFERENCES rmm_enrollment_profiles(id) ON DELETE SET NULL,
  schema_version    INTEGER NOT NULL,
  collector_version TEXT NOT NULL DEFAULT '',
  source_host   TEXT NOT NULL DEFAULT '',
  payload       JSONB NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | reviewed | discarded
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at   TIMESTAMPTZ,
  reviewed_by   TEXT NOT NULL DEFAULT ''
);
```

---

## Risiken

| Risiko | Bewertung | Gegenmaßnahme |
|---|---|---|
| **Neuer Ingress ohne SSO** (`/api/agent/*` an doku) | Der wesentliche Punkt. Bisher ist jeder Pfad Authentik-geschützt. | Der Upload schreibt **ausschließlich** nach `rmm_inventory_uploads`, nie direkt in Doku-Tabellen. Ein gestohlenes Token kann damit Daten *einreichen*, aber nichts überschreiben — die Dokumentation ändert erst ein Mensch im Review. Dazu: Token gehasht gespeichert, an Kunde+Standort gebunden, widerrufbar, mit Ablauf und Nutzungszähler; Rate Limit; harte Payload-Größengrenze; strikte Schema-Validierung vor dem Schreiben. Getrennter `handle`-Block nach Standing Rule 5, keine bare Direktive im Site-Block. |
| Endpunkt sitzt auf `doku.emha.app` statt `rmm.emha.app` | Abweichung von Kap. 7/144. | Bewusst und befristet: der Collector nimmt keine Befehle entgegen, es gibt also keine Command-Plane, die getrennt werden müsste. Umzug auf `rmm.emha.app` ist Teil von Phase 1b, wenn der Agent zum Dienst wird. Im Masterplan als Abweichung vermerkt. |
| Virenscanner / SmartScreen blockieren die `.exe` | Real, betrifft den Breitenrollout. | Für den Pilot auf Testrechnern unkritisch (manueller Start, Warnung bestätigbar). Für den Rollout ist ein Code-Signing-Zertifikat nötig — siehe Beschaffung unten. |
| Falsch abgeleiteter `geraetetyp` überschreibt gepflegte Doku | Mittel. | `geraetetyp` ist als `hand` eingestuft: bei Konflikt bleibt der Bestandswert vorausgewählt. Bestehende Regel, keine neue Mechanik. |
| Collector sammelt zu viel (Datenschutz, Kap. 163) | Mittel. | Feste Positivliste im Code. Keine Dateinamen, keine Command Lines, keine Event Logs, keine Benutzerprofile in Phase 1a. |
| Migrationsrunner bricht auf der Produktivdatenbank | Gering, aber teuer. | Vor dem ersten Lauf ein `pg_dump` ziehen; alle drei Migrationen sind additiv und idempotent; auf einer Kopie der Produktivdatenbank vorab getestet. |

### Parallel anzustoßen: Code Signing

Betrifft keinen Code, aber Wochen Vorlauf. Seit der CA/Browser-Forum-Anforderung von 2023 muss der private Schlüssel eines Code-Signing-Zertifikats auf einem Hardware-Token oder in einem Cloud-HSM liegen — man kann ihn nicht mehr einfach als Datei bekommen. Dazu kommt die Organisationsprüfung des Ausstellers. Praktischer Unterschied: ein **OV**-Zertifikat verhindert die „unbekannter Herausgeber"-Meldung, baut SmartScreen-Reputation aber erst über Zeit und Installationszahl auf; ein **EV**-Zertifikat bringt die Reputation sofort mit. Für einen Rollout auf Kundenrechnern ist EV die ruhigere Variante. Empfehlung: Beschaffung jetzt starten, damit sie nicht später Phase 3 (Agent-Auto-Update, Kap. 155.6) blockiert.

---

## Testplan

**Unit (`node:test`, keine neue Abhängigkeit):**

```
device-match.js
  · starke Identität schlägt abweichenden Namen
  · starke Identität schlägt abweichende MAC
  · gleiche MAC, anderer Name          → Vorschlag, kein Automatismus
  · gleicher Name, andere MAC          → Vorschlag, kein Automatismus
  · gleiche IP allein                  → NIE automatisch verknüpfen
  · Umlaut-Normalisierung  "Kyocera Büro" = "kyocera-buero"
  · passwort/username/location_id werden von keinem Import geschrieben
  · Re-Import identischer Daten erzeugt null Änderungen  ← der Duplikatfehler
```

**API-Integration:**

```
· Upload ohne Token                    → 401
· Upload mit widerrufenem Token        → 401
· Upload mit abgelaufenem Token        → 401
· Token von Kunde A, Payload nennt Kunde B → Kunde kommt aus dem Token, nie aus dem Body
· Payload über Größenlimit             → 413
· Schemafremde Felder                  → ignoriert, kein Absturz
· doppelter Upload derselben Daten     → ein Datensatz
```

**End-to-End, auf den Testrechnern:**

```
Workstation · Server · Domain Controller · Hyper-V-Host
  · Erstlauf   → Geräte werden neu angelegt
  · Zweitlauf  → NULL neue Geräte, nur Aktualisierungen
  · Umbenanntes Gerät  → wird wiedererkannt, nicht dupliziert
  · Getauschte NIC     → wird wiedererkannt, nicht dupliziert
  · Ohne Netzverbindung → sauberer Fehler, Datei wird lokal geschrieben
```

Der Zweitlauf-Test ist der Abnahmetest für Problem 1.

---

## Rollback

| Stufe | Rückweg |
|---|---|
| Migrationen | Additiv — die neuen Spalten stehen auf `''` und werden von keinem bestehenden Pfad gelesen. Rückbau ist ein `DROP COLUMN`, praktisch nie nötig. |
| Agent-API | `handle`-Block aus dem Caddyfile entfernen, Container neu starten. Der Endpunkt ist dann nicht mehr erreichbar; doku funktioniert unverändert weiter. |
| device-match | Git-Revert eines einzelnen Commits. Die Tests laufen dann gegen die alte Logik und müssen grün bleiben. |
| Collector | Läuft nicht auf dem Server. Nicht ausführen = vollständiger Rollback. |
| Gesamtstand | `git revert` bis zurück auf `b765ce5`. |

---

## Reihenfolge

```
1  001_baseline + schema_migrations + Migrationsrunner       (Backend, kein Verhalten ändert sich)
2  002_device_identity                                        (additiv)
3  device-match.js um starke Identität erweitern + Tests      ← behebt Problem 1
4  Collector Stufe 1: sammeln, Datei schreiben                ← behebt Problem 2
5  003_enrollment_profiles + /api/agent/v1/inventory + UI
6  Collector Stufe 2: Direktupload                            ← behebt Problem 3
7  Pilot auf den Testrechnern, Zweitlauf-Abnahme
```

Schritte 1–3 sind reine Backend-Arbeit und sofort messbar (die Tests aus dem Testplan laufen danach grün). Ab Schritt 4 wird der Collector gebaut.
