# Einstellungen-Portal, E-Mail-Konnektor, Benachrichtigungen, Benutzer & Rechte — Vertrag (2026-09-23)

Nutzerauftrag (Moritz): „Benachrichtigungen per Mail und einen E-Mail-Konnektor einbauen, sodass
man seinen Mailserver per SMTP oder OAuth M365 anbinden kann; am besten ein eigenes Portal bzw.
eine Einstellungsseite für Unternehmenseinstellungen, in der man auch Benutzer mit ihren Rechten
verwalten kann — das läuft bisher über Authentik."

Authentik bleibt der Identitätsanbieter (Login, MFA, Sitzungen). Das Portal ist die bequeme
Oberfläche davor und spricht Authentik über dessen API an. Branch: `feat/einstellungen` von
`main` (= `5b9a516`, live). Zusätzlich gelten `C:\Users\User\.claude\CLAUDE.md` (Bauregeln 1–21)
und der Standardaufbau aus `docs/superpowers/specs/2026-09-22-uebersicht-design.md` Abschnitt 1.

---

## 1. Neuer Dienst `settings`

- Host `settings.<DOMAIN>` (Wildcard-DNS besteht), Anzeige „Einstellungen", `<html data-app="settings">`.
- Node/Express + better-sqlite3, Volume `settings_data` (→ `scripts/backup-scope.sh`, Backup,
  Restore-Test-Liste, CI-Backup-Umfang), Dockerfile mit `npm ci --omit=dev`, `seed-demo.js`
  (idempotent, `--dry-run`, `--help`; legt KEINE Geheimnisse an, nur Firmendaten-Demo).
- Bauregeln wie jede App: Internal-Auth-Middleware zuerst, `trust proxy`, `headerUtf8()`,
  CSP `script-src 'self'`, keine Inline-Skripte, Assistant-Widget, `/shared/*` relativ,
  `data-link`/`data-brand`, hell+dunkel, `shared/more-menu.js`.
- Zugriff: Authentik-Policy wie customers (`return True` — alle Mitarbeiter dürfen ihre eigenen
  Benachrichtigungen einstellen). Admin-Bereiche prüft der Server selbst: `X-Authentik-Groups`
  enthält `admins` **oder** der Nutzer ist Superuser (Authentik-API `is_superuser`, gecacht).
  Jede Admin-Route 403 sonst; die Oberfläche blendet die Reiter aus.
- Aufnahme in die Shell: Kontomenü aller Apps bekommt „Einstellungen" (`data-link="app:settings"`),
  im Shell-Toolbox-Menü ein Eintrag „Einstellungen". Console-Nav-Modulliste (`customers/lib/console/modules.js`)
  nur falls nötig für Rechte-Test.
- Caddy: eigener Host-Block wie customers (sso_app, shared_assets, console_api),
  `/api/internal/*` von außen `respond 404`.
- Authentik: Provider/Application/Policy im Blueprint `access-control.yaml` (Bauregeln 2, 6, 7:
  JEDES Feld aus einer vorhandenen Vorlage diffen, `redirect_uris` explizit).

### Reiter (Standardaufbau, Reiter oben)
`Mein Konto` (alle) · `Unternehmen` · `E-Mail` · `Benutzer & Rechte` · `Protokoll` (Admin).
Mein Konto = persönliche Benachrichtigungen (Tabelle Ereignis × „per E-Mail" an/aus, Hinweis wohin:
eigene Adresse aus Authentik) + Link „Profil bearbeiten".

## 2. Unternehmen (Admin)
Firmenname, Anschrift (Straße, PLZ, Ort, Land), Telefon, E-Mail, Website, USt-ID,
Geschäftszeiten (je Wochentag von–bis oder geschlossen, Zeitzone Europe/Berlin), Absendername
für Mails, E-Mail-Signatur (Text). Marke/Domain bleiben `.env` (Whitelabel) und werden nur
angezeigt. `GET /api/internal/company` liefert diese Daten (ohne Geheimnisse) an andere Dienste.

## 3. E-Mail-Konnektor (Admin)
Ein zentrales Postfach für den ganzen Stack. Zwei Arten, umschaltbar:

**SMTP/IMAP:** Ausgang SMTP (Host, Port, Sicherheit `starttls|tls|none`, `none` nur mit
ausdrücklichem Häkchen „internes Relay ohne Verschlüsselung", Benutzer, Passwort, Absender).
Eingang optional IMAP (Host, Port, TLS, Benutzer, Passwort, Ordner).

**Microsoft 365 (OAuth, Client-Credentials, Microsoft Graph):** Tenant-ID, Client-ID,
Client-Secret, Postfach (UPN oder freigegebenes Postfach). Senden: `POST /users/{mailbox}/sendMail`.
Eingang optional: ungelesene Nachrichten des Posteingangs (`/users/{mailbox}/mailFolders/inbox/messages`,
MIME über `/$value`, danach `isRead=true`). Token-Cache bis Ablauf. In der UI eine kurze
Einrichtungsanleitung (App-Registrierung in Entra ID, Anwendungsberechtigungen `Mail.Send` und
für Eingang `Mail.ReadWrite`, Administratorzustimmung, Empfehlung ApplicationAccessPolicy bzw.
RBAC for Applications, um die App auf dieses eine Postfach zu begrenzen). Kein Nutzer-OAuth-Flow
nötig (keine Redirect-URI).

Für beide: Knopf „Verbindung testen" (Anmeldung/Token prüfen) und „Testmail an mich" (an die
Adresse des angemeldeten Admins). Status sichtbar: zuletzt erfolgreich gesendet/abgeholt, letzter
Fehler (Klartext ohne Geheimnisse).

**Geheimnisse:** AES-256-GCM mit `SETTINGS_ENCRYPTION_KEY` (64 Hex), AAD = Feldname, zufälliges
IV je Wert. Nie an den Browser zurück (nur `{set: true}`); Formularfelder „leer lassen = unverändert".
Validierung als eigener, ablehnender Schritt vor dem Speichern.

**Eingang für den Service Desk:** Schalter „Eingehende Mails als Tickets übernehmen". Dann holt
`settings` alle 60 s ab und schickt jede Nachricht geparst an tickets (Vertrag 5.3); erst nach
2xx wird sie als gelesen markiert. Ist `TICKETS_IMAP_*` in der Umgebung gesetzt, bleibt tickets'
eigener Abruf aktiv und der zentrale Eingang wird in der UI als „durch Umgebung belegt" gesperrt
(kein doppelter Abruf).

## 4. Benachrichtigungen
Ereigniskatalog (Datei `settings/lib/events.js`, eine Quelle, UI und API lesen sie):

| event | Wer bekommt es | Vorgabe Mail |
|---|---|---|
| `tickets.assigned` | der neue Zuständige | an |
| `tickets.new_unassigned` | Mitglieder von `tool-tickets` | aus |
| `tickets.customer_reply` | Zuständiger + Beobachter | an |
| `tickets.watch_update` | Beobachter (Status/Kommentar) | aus |
| `tickets.sla_at_risk` | Zuständiger, sonst `tool-tickets` | an |
| `tickets.sla_breached` | Zuständiger + `admins` | an |
| `status.outage` / `status.recovered` | Mitglieder von `tool-status` | an / aus |
| `doku.deadlines_weekly` | Mitglieder von `tool-doku` | aus |
| `share.activity` | Ersteller der Freigabe | an |

Nutzer schalten je Ereignis Mail an/aus (Tabelle `notification_prefs(username, event, mail)`),
Admins setzen die Vorgaben. Der Absender einer Aktion bekommt keine Mail über die eigene Aktion
(`actor` im Aufruf). Die In-App-Glocke der Apps bleibt unverändert.

## 5. Interne API von `settings` (nur Docker-Netz, `X-Internal-Auth` = `SETTINGS_INTERNAL_SECRET`)
1. `GET /api/internal/mail/status` → `{configured, kind: "smtp"|"m365"|null, from, inbound: bool}`.
2. `POST /api/internal/mail/send` `{app, to:[addr], cc?, subject, text, html?, replyTo?,
   inReplyTo?, references?, attachments?:[{filename, contentType, contentBase64}] (≤10 MB gesamt)}`
   → `200 {ok:true, messageId}` | `503 {error:"kein-konnektor"}` | `502 {error}`.
   Zeitgrenze 30 s. Absendername aus Unternehmen, Signatur nur auf Wunsch (`signature:true`).
3. `POST /api/internal/notify` `{app, event, actor?, recipients:{users?:[username], groups?:[name]},
   subject, text, url?, dedupeKey?}` → `{sent, skipped:[{username, reason}]}`. `settings` löst
   Gruppen → Nutzer und Nutzer → E-Mail über Authentik auf (Cache 5 min), prüft Prefs/Vorgaben,
   dedupliziert `dedupeKey` 1 h, versendet einzeln. Antwortet sofort (202) und arbeitet im
   Hintergrund weiter, wenn mehr als 5 Empfänger.
4. `GET /api/internal/company` → Firmendaten aus 2.
5. Richtung tickets: `POST http://tickets:3000/api/internal/mail/inbound`, Header
   `X-Internal-Auth: SETTINGS_INTERNAL_SECRET`, Body `{messageId, from:{name,address}, to:[…],
   cc:[…], subject, date, text, html, inReplyTo, references:[…], attachments:[{filename,
   contentType, size, contentBase64}]}` (Grenzen wie `tickets/lib/mail-inbound.js`) → tickets
   ruft seine vorhandene `handleMail()` auf. Antwort 2xx = verarbeitet (auch „verworfen" zählt),
   4xx = dauerhaft kaputt (als gelesen markieren, im Protokoll), 5xx = später erneut.

Client-Bibliothek für die Apps: `settings/client/stack-mail.js` (keine npm-Abhängigkeiten,
`fetch`), byteidentische Kopien in `tickets/lib/`, `status/lib/`, `share/lib/`, Drift-Test in
`settings/test/client-copies.test.js` (in die CI-Stufe „Modulübergreifende Tests" aufnehmen).
Funktionen: `mailStatus()`, `sendMail(msg)`, `notify(payload)`. Ohne Secret/Erreichbarkeit:
`{ok:false, reason}` statt Fehler; nie werfen.

Reihenfolge in den Apps: eigener Umgebungs-SMTP (falls gesetzt) → zentraler Konnektor → kein
Versand. So ändert sich für bestehende Installationen nichts, bis der Admin den Konnektor einrichtet.

## 6. Benutzer & Rechte (Admin)
Über die Authentik-API mit eigenem Service-Account:
- Blueprint `authentik/blueprints/settings-service-account.yaml`: Nutzer `svc-settings`
  (type service_account), Rolle `settings-user-admin` mit den **minimal nötigen** Rechten
  (Nutzer ansehen/anlegen/ändern, Gruppen ansehen, Gruppenmitgliedschaft ändern, Wiederherstellungslink
  erzeugen), Token `settings-api` intent `api`, `key: !Env AUTHENTIK_SETTINGS_TOKEN`,
  `expiring: false`. Exakte Permission-Codenamen für Authentik 2026.5 prüfen (context7 / Quelltext).
  Kein Superuser-Token.
- Ansicht: Tabelle Name · Benutzername · E-Mail · aktiv (Zeichen+Wort) · letzter Login ·
  Module (Chips). Filter: Suche, aktiv/inaktiv, Modul. Service-Accounts und interne Nutzer
  (akadmin, svc-*, outpost-*) ausgeblendet bzw. nur lesend.
- Rechte-Matrix im Nutzer-Dialog: je Modul ein Schalter (Gruppen `tool-<slug>` — Liste aus
  `authentik/blueprints/access-control.yaml`, zur Laufzeit aus Authentik gelesen: Gruppen mit
  Präfix `tool-`, Anzeigename aus einer Zuordnungstabelle), plus „Administrator" (`admins`).
- Aktionen: Nutzer anlegen (Name, Benutzername, E-Mail, Module) → Authentik-Nutzer + Recovery-Link
  → per zentralem Konnektor als Einladungsmail senden (ohne Konnektor: Link einmalig anzeigen
  mit Kopieren-Knopf); Bearbeiten (Name, E-Mail); Module ändern; Deaktivieren/Aktivieren;
  „Passwort zurücksetzen" = neuer Recovery-Link per Mail. **Kein Löschen.**
- Schutz: niemand entzieht sich selbst `admins` oder deaktiviert sich selbst; Superuser/akadmin
  nur von Superusern änderbar; letzter Admin kann nicht entfernt werden.
- Jede Änderung ins Protokoll (Tabelle `audit`: wann, wer, was, Ziel, vorher/nachher ohne
  Geheimnisse) — Reiter „Protokoll" zeigt es, auch Konnektor-/Unternehmensänderungen.

## 7. Neue Umgebungsvariablen
`SETTINGS_ENCRYPTION_KEY`, `SETTINGS_INTERNAL_SECRET`, `AUTHENTIK_SETTINGS_TOKEN` —
in `.env.example`, `scripts/install/lib.sh` (Generierung wie `CONSOLE_PROXY_SECRET`), Compose:
settings bekommt alle drei, tickets/status/share nur `SETTINGS_INTERNAL_SECRET`, Authentik-Worker
(Blueprint-!Env) `AUTHENTIK_SETTINGS_TOKEN`. Die Werte auf dem Server trägt der Orchestrator ein.

## 8. Dateihoheit
- **A (settings-Kern + Infrastruktur):** `settings/**` außer den Dateien von B; `docker-compose*.yml`,
  `caddy/Caddyfile`, `authentik/blueprints/access-control.yaml`, `.env.example`,
  `scripts/install/lib.sh`, `scripts/backup*.sh`, `scripts/staging/*`, `scripts/ci.sh`,
  `shared/app-shell.js` (nur Toolbox-Eintrag), Kontomenü-Zeile in den `index.html` der Apps
  tickets/doku/customers/know (nur diese eine Zeile).
  Router-Vertrag für B: `server.js` bindet `require("./routes/users")({ db, requireAdmin, audit,
  mail, currentUser })` unter `/api/users` ein, wenn die Datei existiert; `mail.send(msg)` wie 5.2.
  Oberfläche: `public/app.js` lädt `public/users.js`, das `window.settingsUsers.render(container, ctx)`
  bereitstellt.
- **B (Benutzer & Rechte):** `settings/lib/authentik/**`, `settings/routes/users.js`,
  `settings/public/users.js`, `settings/test/users*.test.js`,
  `authentik/blueprints/settings-service-account.yaml`.
- **C (Anbindung der Apps):** `tickets/**`, `status/**`, `share/**`, `doku/**` (nur wöchentlicher
  Fristen-Digest: Hintergrundjob, der `notify` mit `doku.deadlines_weekly` aufruft; keine
  Schemaänderung). Nutzt die Client-Bibliothek aus 5 (Kopie aus A's `settings/client/stack-mail.js`;
  bis A fertig ist, gegen den Vertrag hier schreiben und die Kopie am Ende angleichen).

## 9. Fertig heißt
Tests grün (Node 22 für better-sqlite3), Tests für: Verschlüsselung (Rundlauf, falscher Schlüssel,
AAD), Validierung, Notify-Auflösung + Prefs + Selbstausschluss + Dedupe, Graph/SMTP-Adapter gegen
Attrappen, Authentik-Client gegen Attrappe (Schutzregeln!), Inbound-Weitergabe (2xx/4xx/5xx).
Oberfläche lokal (dev-proxy) hell/dunkel, 1280 + 390 px. Bericht `docs/plans/2026-09-23-einstellungen-<a|b|c>.md`.
Nichts pushen/deployen — das macht der Orchestrator.
