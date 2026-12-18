# settings — Einstellungen für den ganzen Stack

## Zweck

settings ist die zentrale Stelle für alles, was ein Administrator einmal einrichtet und alle Apps
gemeinsam nutzen: Firmendaten, den **E-Mail-Konnektor** (Versand und Empfang für den ganzen Stack),
Mail-Benachrichtigungen, Benutzer und Rechte (über Authentik) und die Einstellungen der einzelnen
Werkzeuge. Jeder Nutzer findet hier außerdem seine eigenen Benachrichtigungen.

## Für wen

- **Alle Nutzer**: Reiter „Mein Konto" (eigene Benachrichtigungen je Ereignis und Kanal: E-Mail
  und „In der App" = Posteingang der Glocke).
- **Administratoren** (Superuser in Authentik — frisch über die Authentik-API geprüft, nicht über
  den Gruppen-Header): Unternehmen, E-Mail, Benutzer & Rechte, Werkzeuge, Protokoll.

## Erste Schritte

1. **Unternehmen**: Firmenname, Anschrift, Kontakt, Öffnungszeiten — Absendername und Fußzeilen
   der Mails kommen von hier. Dazu das **Logo des IT-Betriebs** (PNG/JPEG, ≤ 1 MB): es steht in
   allen PDFs und Druckansichten der Apps oben links, das Kundenlogo aus der Kundenakte rechts.
2. **E-Mail**: Konnektor-Art wählen.
   - *SMTP/IMAP (eigener Mailserver)*: Ausgang mit Server, Port, Verschlüsselung
     (SSL/TLS 465, STARTTLS 587 oder keine — nur mit ausdrücklichem Häkchen für ein internes
     Relay), Benutzer, Passwort, Absenderadresse. Eingang optional per IMAP (SSL/TLS 993,
     STARTTLS 143 oder keine mit Häkchen), Ordner, optional „Ordner für DMARC-Berichte".
     Vor jeder Verbindung löst settings den Servernamen auf und lehnt ihn ab, wenn **eine** der
     Adressen auf Loopback, Link-Local, einen Container dieses Stacks oder ein eigenes Docker-Netz
     (auch das Gateway) zeigt — IPv4-gemappte IPv6-Adressen eingeschlossen. Verbunden wird dann mit
     genau der geprüften Adresse (Schutz gegen DNS-Rebinding), das Zertifikat wird weiter gegen den
     eingetragenen Namen geprüft (`lib/smtp.js`, Härtung 2026-09-26). Ein nicht auflösbarer Name
     wird abgelehnt; gesperrt sind auch die öffentliche Adresse der Basisdomain (der Server
     selbst) und das Docker-Gateway 172.17.0.1. Relays im übrigen LAN bleiben erlaubt.
   - *Microsoft 365*: Verzeichnis-ID, Anwendungs-ID, geheimer Clientschlüssel und Postfach einer
     App-Registrierung mit `Mail.Send` (für den Eingang zusätzlich `Mail.ReadWrite`), optional
     „Ordner für DMARC-Berichte" (per Anzeigename gesucht, braucht ebenfalls `Mail.ReadWrite` —
     auch wenn „Posteingang lesen" für den Service Desk aus bleibt). Fehlt die Berechtigung, sagt
     „Verbindung testen" es klar (`Mail.ReadWrite`), nicht nur „fehlgeschlagen".
   „Verbindung testen" und „Testmail an mich" prüfen die Einrichtung.
   Der DMARC-Ordner steht bei beiden Konnektor-Arten zur Verfügung: settings wertet die
   Sammelberichte darin aus (per IMAP oder über Microsoft Graph, je nach gewählter Art) und stellt
   sie status bereit (siehe status.md, Abschnitt DMARC-Berichte). Bei M365 darf der Ordner nicht
   „Inbox" heißen — dort liest bereits der Service-Desk-Eingang.
3. **Service Desk**: „Eingehende Mails als Tickets übernehmen" leitet das Postfach an tickets.
4. **Benutzer & Rechte**: Nutzer einladen (Link zum Passwortsetzen per Mail, ohne Konnektor
   einmalig angezeigt), Gruppen/Werkzeuge zuweisen, Passwort zurücksetzen, deaktivieren.
5. **Mein Konto**: gewünschte Benachrichtigungen je Ereignis an- oder abschalten, getrennt für
   E-Mail und „In der App".

## Funktionen

- Geheimnisse (Passwörter, Clientschlüssel) verschlüsselt gespeichert (AES-256-GCM, Format
  `v2:<kid>:…` mit Key-ID; das Altformat `v1:` ohne Key-ID bleibt lesbar), nie wieder
  angezeigt. Gemeinsame Schnittstelle für jedes Modul mit Geheimnissen: `lib/secrets.js`
  (`seal`/`open`, `registerStore` + `kvSecretStore` für Inventur und Umschlüsselung).
  Schlüsselrotation ohne Neueingabe: [../betrieb/schluesselrotation.md](../betrieb/schluesselrotation.md).
  Selbsttest beim Start (Log `Selbsttest Verschlüsselung …` bzw. `VERSCHLUESSELUNG: …`), Zustand
  und „Jetzt umschlüsseln“ unter E-Mail → „Verschlüsselung der Geheimnisse“. Passt kein
  gespeicherter Wert zum Schlüssel, ist das Speichern neuer Geheimnisse gesperrt (409
  `key-mismatch`), bis der Schlüssel stimmt oder der Admin das Verwerfen ausdrücklich bestätigt. Ändert sich Server, Port, Benutzer oder Verschlüsselung, wird das gespeicherte
  Passwort verworfen und muss neu eingegeben werden — so lässt es sich nicht per Serverwechsel an
  einen fremden Server schicken. Stack-interne Dienstnamen, localhost und Link-Local sind als
  Server gesperrt.
- Versand für andere Apps über `/api/internal/mail/send` und `/api/internal/notify`; Apps mit
  eigenem SMTP in ihrer Umgebung nutzen weiter ihren Versand.
- **`GET /api/internal/users`** (seit Paket rmm-p1-offboarding, `SETTINGS_INTERNAL_SECRET`): wer in
  Authentik existiert und aktiv ist — nur `uid`, Anmeldename, Name, Mail, aktiv; keine Gruppen,
  keine Dienstkonten. doku löscht damit die MeshCentral-Konten deaktivierter Techniker und zeigt
  den Kontostand im Offboarding. Am Benutzer (Benutzer & Rechte → Konto) führt „Ausscheiden in
  doku vorbereiten“ in die Offboarding-Ansicht von doku.
- **Kanal „In der App"** (seit 2026-09-26): jedes Ereignis im Katalog (`lib/events.js`) hat neben
  `mail` eine Werksvorgabe `inapp` (an für Zuweisung, Kundenantwort, SLA droht/gerissen, Monitor
  ausgefallen, RMM-Alarm, Freigabe-Aktivität, automatisch gestarteter Durchlauf). Vorgaben und
  eigene Wahl liegen in eigenen Tabellen `notification_inapp_defaults`/`notification_inapp_prefs`;
  in `PUT /api/me/notifications` und `PUT /api/notifications/defaults` heißt der Schlüssel
  `inapp:<ereignis>` (ohne Präfix wie bisher = Mail). `/api/internal/notify` reicht die Empfänger
  mit In-App an (aktiv, nicht der Auslöser; keine Adresse nötig, auch ohne Konnektor) im
  Hintergrund an den Kundenstamm (`POST /api/internal/inbox`, `CUSTOMERS_INTERNAL_SECRET`); die
  Antwort von notify bleibt unverändert, ein nicht erreichbarer Kundenstamm kostet nur den Eintrag. Der
  `dedupeKey` eines notify-Aufrufs gilt dort 90 Tage (Mail-Dedupe hier: 1 h) — er muss also je
  Ereignis für genau eine Meldung stehen, sonst fehlen spätere Einträge im Posteingang.
- **Kanal „Chat"** (P14 chat-kanaele, seit 2026-10-01): Teams, Slack, Mattermost oder ein generischer
  JSON-Empfänger als dritter Weg neben Mail und Glocke. Reiter „Chat-Kanäle" (nur Admins,
  `public/chat.js`, Routen `/api/chat/*` in `routes/chat.js`), Modell `lib/chat.js`, Formate
  `lib/chat-format.js`, Versand `lib/chat-send.js` (+ `lib/ssrf-guard.js`, Kopie aus tickets). Tabellen
  `chat_channels` (Adresse AES-256-GCM, AAD `chat_channels.url:<id>`, in Inventur und Umschlüsselung
  von `lib/secrets.js` registriert) und `notification_chat_defaults` (Vorauswahl für neue Kanäle).
  `/api/internal/notify` stößt nach Mail und Glocke `chat.dispatch()` an, im Hintergrund und auch bei
  `channels: ["inapp"]`: aktive Kanäle mit gewähltem Ereignis; Kundenfilter nach der optionalen
  `customerId` des Aufrufs (fail-closed: ohne Kundenbezug bleibt ein gefilterter Kanal stumm);
  `dedupeKey` gilt je Kanal (1 h). Dazu optional `customerName` und `severity` (`info|warning|critical`).
  Nur https, DNS-Pinning, keine Weiterleitungen, 5 s, Antwort ≤ 64 KB; Wiederholung 30 s/2 min/10 min
  (im Speicher, ein Neustart verwirft offene), dauerhafte Fehler (4xx, gesperrtes Ziel) ohne Wiederholung;
  3 endgültig gescheiterte Zustellungen in Folge → `active = 0`, Ereignis `settings.chat_channel_disabled`
  (Mail + Glocke an die Gruppe `admins`, auch in andere Chat-Kanäle). `settings.chat_channel_test` ist
  `chatOnly` (nur der Knopf „Testnachricht", nie in „Mein Konto"). Die Adresse steht nie in einer Antwort,
  einem Protokolleintrag oder Log — nur der Host.
- Eingang (IMAP oder Microsoft 365): settings holt ungelesene Mails ab und übergibt sie an
  tickets; Mails, die dreimal scheitern, werden als „giftig" übersprungen. Gelöscht wird im
  Postfach nichts. Übersprungene Mails listet E-Mail → „Übersprungene Eingangsmails“ (Schlüssel
  im Postfach, Versuche, letzter Fehler) mit „Erneut versuchen“ (`POST
  /api/mail/inbound-skipped/retry`, protokolliert). Absender/Betreff und „verwerfen“ kommen mit
  der Quarantäne (Audit A4, Paket 4).
- Benutzerverwaltung über ein eigenes Authentik-Dienstkonto; kein Löschen, nur Deaktivieren; der
  letzte Administrator ist geschützt.
- **Werkzeuge**: Kundenstamm-Einstellungen (Etiketten, Pflichtfelder) direkt hier, für die übrigen
  Apps ein Sprung in deren eigene Einstellungen.
- **Protokoll** aller Änderungen an Einstellungen, Konnektor und Benutzern.
- **Abrechnung** (Exportvorlagen, Tiefe-Audit A3 Paket 2 / A4 Paket 1, nur Admins): Tabellen
  `billing_templates` und `billing_pushes` (additiv, `CREATE TABLE IF NOT EXISTS`). Arten
  `datev_csv`, `csv`, `pdf`, `lexoffice`, `sevdesk`; `config_json` nie geheim, geprüft mit
  `packages/stack-core/billing-formats.js` (`normalizeConfig`; tickets lädt dieselbe Datei,
  `@emha/stack-core`). API-Schlüssel über `lib/secrets.js` (AAD
  `billing_templates.secret:<id>`, Ablage „billing“ für Inventur und Umschlüsselung), nie
  ausgeliefert, beim Wechsel der Art verworfen; ohne Schlüssel bzw. mit unlesbaren Altwerten kein
  neues Geheimnis (503/409 wie beim Konnektor). Beispieldatei je DATEV-/CSV-Vorlage, jede Änderung
  im Protokoll. tickets liest die aktiven Vorlagen über `GET /api/internal/billing/templates`
  (bestehendes `SETTINGS_INTERNAL_SECRET`).
- **Übertragung als Rechnungsentwurf** (P2, `lib/billing-push.js`): `POST
  /api/internal/billing/push {runNo, templateId, document}` legt in lexoffice (`POST /v1/invoices`,
  ohne `finalize`) bzw. sevDesk (`saveInvoice`, Status 100) einen Entwurf an. Feste Hosts, Kontakt
  über die Kundennummer (kein eindeutiger Treffer → 422, nie stilles Anlegen), Sperre gegen
  doppelte Übertragung über `billing_pushes.run_no`. Ohne API-Schlüssel **Demo-Modus** (simuliert,
  kein Netzaufruf). `POST /api/internal/billing/cancel {runNo}` löscht einen sevDesk-Entwurf, bei
  lexoffice kommt ein Hinweis. „Verbindung testen“ im Reiter. Mit echten Zugangsdaten noch nicht
  live geprüft; AV-Vertrag mit dem Anbieter ist Sache des Betreibers (Positionen gehen an einen
  externen Dienst).
- **Microsoft 365** (seit 26.09.2026): die eine mandantenfähige App-Registrierung (Client-ID,
  Clientschlüssel oder Zertifikat über `lib/secrets.js`, Ablage „m365“), je zentralem Kunden
  der Tenant nach Admin-Consent (`GET /m365/callback`, `state` = Einmalwert, 72 h, nur als
  SHA-256 gespeichert; Zustimmung gilt erst, wenn ein Token im Kunden-Tenant kommt), Tenant-ID
  von Hand, Verbindung prüfen/trennen, Demo-Modus (`lib/m365/fake.js`, Schalter oder
  `M365_DEMO=1`). Token je Tenant per Client-Credentials (`lib/graph.js` `createTenantGraph`,
  Zertifikat als Client-Assertion, Paging, 429-Retry-After). Interne API für doku
  `/api/internal/m365/*` NUR mit `M365_SYNC_SECRET`. Anleitung:
  [../betrieb/m365.md](../betrieb/m365.md).

### Rechte aus Rollen: fail-closed

`packages/stack-core/stack-perms.js` (geladen von tickets, customers, doku, know, runbooks, emergency,
status, lookup, go, share, pass, labels; Anbindung prüft
`packages/stack-core/test/core.test.js`) fragt die Rechte eines Nutzers hier ab (frisch 60 s). Ist settings
nicht erreichbar, gilt die **zuletzt bekannte Antwort** dieses Nutzers noch höchstens **8 Stunden**
(`CACHE_MAX_AGE_MS`), danach oder ohne jede Antwort der **gesperrte Zustand** (`source: "gesperrt"`,
keine Rechte) — nie die Standardrechte (Tiefe-Audit A4, settings Befund 1). Begründung: eine
einschränkende Rolle darf sich durch einen Ausfall nicht öffnen; die zuletzt bekannte Rolle ist
genau das, was der Nutzer vor dem Ausfall durfte, und eine Rücknahme wirkt spätestens nach der
begrenzten Lebensdauer. Wirkung gesperrt: customers und tickets antworten auf ändernde Anfragen mit
**503** und Klartext, doku zeigt nur lesend ohne Passwörter und RMM, know-Portalbereiche nur für den
Ersteller. Ohne Benutzernamen ebenfalls gesperrt. Ohne konfiguriertes Geheimnis gelten die
Standardrechte nur noch in Entwicklung und Tests; in Produktion (`STACK_ENV=production` — der
Compose-Anker `branding-env` setzt es für jede App —, `NODE_ENV=production` oder
`STACK_PERMS_STRICT=1`) ist auch das gesperrt (`reason: kein-secret`), mit Fehlerlog beim Start
(Re-Audit R2, R-S2). `scripts/test/stack-perms-env.test.js` prüft in der CI, dass jede App mit
stack-perms in Compose `SETTINGS_INTERNAL_SECRET` oder `SETTINGS_PERMS_SECRET` hat.
Administratoren prüfen die Apps vorher selbst.

### Buchhaltungsweg (Re-Audit R2, R-S1)
`POST /api/internal/billing/push|cancel` nehmen nur `BILLING_PUSH_SECRET` (timing-safe, auch
`/push/` und Großschreibung am selben Gate) — nicht mehr `SETTINGS_INTERNAL_SECRET`; leer = 403.
Beleg-Prüfung vor jedem Netzaufruf: Laufnummer, Positionen, Nettosumme = Summe der Positionen.
Kontaktsuche: hinterlegte Kontakt-Id, sonst Debitorennummer, dann Kundennummer (mehrere Treffer =
Abbruch). Storno einer unklaren oder laufenden Übertragung markiert die Laufnummer als storniert
(kein späteres Übertragen) und gibt den Hinweis, drüben nach der Laufnummer zu suchen. Steuerfall
(R-C1): lexoffice `taxType` `externalService13b` (EU-Reverse-Charge) bzw.
`thirdPartyCountryService` (Drittland), sevDesk `eu`/`noteu` — mit echten Sandbox-Zugängen noch
zu prüfen. DATEV-Vorlage: Erlöskonten zusätzlich je Steuerfall (`revenueAccounts.eu_reverse_charge`,
`.drittland`, Vorgabe SKR03 8336/8338).

### Katalog-Erweiterungen einordnen (seit 2026-09-26)

Kommt ein neuer Schlüssel in den Katalog, trägt `syncCatalog` (lib/roles.js, bei jedem Start,
idempotent) ihn einmalig in die bestehenden Rollen ein und merkt sich das in `catalog_keys`:
die Standard-Rolle bekommt ihn, wenn er `standard: true` ist; Rollen mit dem Namen einer Vorlage
bekommen, was die Vorlage vorsieht; eigene Rollen nur, wenn er `standard: true` UND `read: true`
(lesend) ist. Jede Ergänzung steht im Protokoll (`rolle.katalog-ergaenzt`, Akteur `system`). Ohne diesen Schritt hätte ein Update die neuen
Rechte in keiner Rolle. Die Apps hängen den Baustein `createGuard` (in `stack-perms.js`) mit einer
Regeltabelle je App vor ihre Routen (`<app>/lib/permissions.js`); die Oberfläche nutzt
`shared/perms-ui.js` (docs/ui-playbook.md, 7c). `PERMS_READ_SECRET` öffnet nur
`GET /api/internal/permissions` (für pass, das weder das interne noch das Kundenstamm-Geheimnis hat).

Nahtstellen R3: `POST /api/internal/notify` nimmt optional `channels` (`["mail"]`, `["inapp"]` oder
beide; Vorgabe beide). `["inapp"]` füllt nur den Posteingang und verschickt keine Mail — für Apps
mit eigenem Mailweg (tickets mit `TICKETS_SMTP_HOST`). `POST /api/internal/portal/login-mail`
nimmt optional `code` (genau 6 Ziffern, sonst 400) und schreibt ihn als „anderes Gerät“-Absatz in
die Anmeldemail.

## Öffentliche Pfade und was sie preisgeben

Keine. `/api/internal/*` nur mit `SETTINGS_INTERNAL_SECRET` (Mailversand, Benachrichtigung,
Firmendaten, Konnektor-Status, DMARC-Berichte) — erreichbar nur im internen Netz.

Mehrere Pfade darin sind seit dem Kundenportal zusätzlich mit einem engeren Geheimnis erreichbar,
nie mit dem breiten `SETTINGS_INTERNAL_SECRET` (Sicherheitsreview 2026-09-24, Spec
`docs/superpowers/specs/2026-09-24-kundenportal-design.md` §10, Befund 3):

- Mit `PORTAL_API_SECRET` (das Portal bekommt `SETTINGS_INTERNAL_SECRET` bewusst NICHT — das
  öffnete den ganzen Mailversand und die ganze Benachrichtigung): `GET /api/internal/company/logo`
  (nur lesend, fürs Firmenlogo in Portal-PDFs/-Druckansichten) und `POST /api/internal/portal/
  login-mail` (Anmeldemail, ausgelöst vom Portal selbst).
- Für den Fuß des Kundenportals (Audit TK-02) und den Ausweg der Abrufseiten „Link nicht mehr gültig“
  (Design-Welle 4, TX-10, `@emha/stack-core/customer-exit`), nur mit Dienst-Token von **portal**,
  **share** oder **pass**: `GET /api/internal/company/portal-public` liefert AUSSCHLIESSLICH `{name,
  phone, email, imprintUrl, privacyUrl}` (leere Firmendaten: `null`; `email` ist die E-Mail der Firma
  aus „Unternehmen“, die ohnehin im Impressum und auf jedem Angebot steht — sie erscheint auf
  anonymen Seiten), der ältere `GET /api/internal/company/privacy-url` nur `{url}` (nur portal). Der
  Rest der Firmendaten bleibt diesen Aufrufern verschlossen. Ausrollreihenfolge egal: ein
  älterer settings-Stand lehnt `portal-public` im Gate mit 403 ab, das Portal fällt dann auf
  `privacy-url` zurück. Datenschutz-/Impressum-Adressen über 300 Zeichen lehnt settings ab, das
  Portal verwirft zu lange Werte (Telefon über 60 Zeichen) statt sie zu kürzen.
- Mit EIGENEM Geheimnis `PORTAL_NOTIFY_SECRET` (seit dem Sicherheitsreview 2026-09-24 §12
  Befund 6 NICHT mehr `PORTAL_API_SECRET` — das kennt auch das Portal selbst für `login-mail` und
  dürfte diesen Pfad sonst ebenfalls erreichen): `POST /api/internal/portal/reply-notify`
  (Benachrichtigung ohne Inhalt bei einer Techniker-Antwort, ausgelöst von **tickets**, nicht vom
  Portal). Nimmt nur `{to, link}` entgegen, `link` wird streng geprüft, Betreff/Text kommen fest
  aus `lib/portal-reply-mail.js`, eigene Mengenbremse.
- Mit EIGENEM Geheimnis `PORTAL_INVITE_SECRET` (seit §12 Befund 6 NICHT mehr
  `CUSTOMERS_INTERNAL_SECRET`, das mehrere Apps fürs Firmenlogo kennen): `POST /api/internal/
  portal/invite-mail` (Einladungsmail, ausgelöst von **customers**, `link` streng geprüft wie bei
  der Anmeldemail, Text fest aus `lib/portal-invite-mail.js`, eigene Mengenbremse). Das Portal
  selbst kann diesen Pfad nicht erreichen — es kennt weder das Geheimnis noch die Klartext-Adresse
  eines Kontakts.

Implementierung: `lib/portal-login-mail.js`, `lib/portal-reply-mail.js`, `lib/portal-invite-mail.js`.

## Umgebungsvariablen

`SETTINGS_ENCRYPTION_KEY` (Verschlüsselung der Geheimnisse, aktiver Schlüssel),
`SETTINGS_ENCRYPTION_KEYS_RETIRED` (optional, frühere Schlüssel nur zum Lesen, kommagetrennt
`<hex>` oder `<etikett>:<hex>`), `SETTINGS_INTERNAL_SECRET` (für
andere Apps), `SETTINGS_PROXY_SECRET` (Caddy↔settings), `PORTAL_API_SECRET` (Kundenportal-Pfade
`login-mail`/Firmenlogo oben, siehe `docs/module/portal.md`), `PORTAL_NOTIFY_SECRET` (nur
`reply-notify`, ausgelöst von tickets), `PORTAL_INVITE_SECRET` (nur `invite-mail`, ausgelöst von
customers), `TICKETS_INBOUND_SECRET`/`TICKETS_URL`
(Mail-Eingang an tickets), `AUTHENTIK_SETTINGS_TOKEN`/`AUTHENTIK_API_URL` (Benutzerverwaltung),
`M365_SYNC_SECRET` (nur `/api/internal/m365/*`, nur doku), `PERMS_READ_SECRET` (nur `GET /api/internal/permissions`, nur pass), `BILLING_PUSH_SECRET` (nur `POST /api/internal/billing/push|cancel`, nur tickets; leer = zu), `M365_DEMO` (1 = Microsoft-365-Demo-Daten), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`, `PUBLIC_BASE_URL`, `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Volume `settings_data` (SQLite). Im stackweiten Backup. Die In-App-Tabellen entstehen beim
Start (`CREATE TABLE IF NOT EXISTS`, rein additiv). Ohne `SETTINGS_ENCRYPTION_KEY` sind die
gespeicherten Geheimnisse im Backup nicht lesbar — der Schlüssel gehört gesondert gesichert.
Vor jeder Umschlüsselung und vor dem Verwerfen unlesbarer Geheimnisse legt settings eine Kopie
`settings.vor-<anlass>-<zeitstempel>.sqlite` im selben Volume an; die letzten drei bleiben.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt nur fiktive Firmendaten an, keine Geheimnisse und
keinen Konnektor.
Mit `--m365` zusätzlich den Microsoft-365-Demo-Modus und Demo-Tenants für bis zu drei Kunden
(braucht den Kundenstamm).

## Grenzen / nicht enthalten

- Microsoft-365-Versand über Graph ist auf etwa 3 MB je Mail begrenzt.
- Ein „Passwort vergessen" auf der Anmeldeseite gibt es nicht; Zurücksetzen läuft über den
  Administrator (Link per Mail).
- Kein Löschen von Benutzern aus der Oberfläche.
