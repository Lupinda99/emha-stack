# Kundenportal (`portal`) — Konzept und Sicherheitsentwurf (2026-09-24)

## Entscheidungen des Betreibers (2026-09-24)

Antworten auf die offenen Fragen in §9, vor dem Start von Schritt 1:

1. **Adresse**: `portal.<DOMAIN>` — das Wildcard-DNS deckt das bereits ab, keine eigene Domain.
2. **Vorgabe beim Freischalten**: Portal ist je Kunde standardmäßig **aus**. Beim Einschalten
   bekommt der Hauptansprechpartner (`is_primary`) automatisch „alle Tickets", alle anderen
   Kontakte bleiben bei „kein Zugang" — ein Techniker schaltet weitere gezielt frei.
3. **Browserbindung**: v1 **ohne** Bindung des Links an den anfordernden Browser (Empfehlung aus
   §9 übernommen) — Bestätigungsseite, 15 Minuten, einmalig, Audit genügen fürs Erste. Passkey als
   zweiter Faktor bleibt spätere Ausbaustufe.
4. **Virenscan**: v1 **ohne** ClamAV, stattdessen strenge Typliste wie in tickets (kein SVG,
   Endung **und** Inhaltstyp geprüft). Nachziehen, sobald RAM da ist oder ein Kunde es verlangt.
5. **Sitzungsdauer**: 3 Tage Inaktivität / 14 Tage absolut bleiben wie vorgeschlagen.

Status: **Schritt 1+2 umgesetzt** (Datenbasis in customers/tickets, App `portal` mit Anmeldung und
nur lesender Ticketliste/-detail — siehe `docs/module/portal.md`). Schritt 3 (Schreiben) und
Schritt 4 (Verwaltung/DSGVO/Verzahnung) sind noch offen. Welle 5, Paket S des Ausbau-Playbooks.
Grundlage:
`docs/module/tickets.md` (Meldeformular `/f/`, Statuslink `/t/`, „Öffentliche Pfade“),
`tickets/server.js` + `tickets/lib/db.js`, `caddy/Caddyfile`, Specs Kundenstamm (2026-09-21),
Ops-Console (2026-09-22), Einstellungen (2026-09-23), `docs/ui-playbook.md`.

Ziel: Ansprechpartner der betreuten Firmen sehen **ihre** Tickets, eröffnen neue und antworten —
angemeldet per Magic-Link je Kontakt aus dem zentralen Kundenstamm. Alles andere ist „später“.

---

## 0. Ausgangslage (geprüft)

| Baustein | Stand heute | Bedeutung fürs Portal |
|---|---|---|
| tickets `/f/<token>` | 1 Token je Kunde (192 Bit), legt Ticket an, Honeypot, 10/min je IP | bleibt; kein Konto nötig |
| tickets `/t/<token>` | 1 Token je Ticket (192 Bit) in Eingangs-/Lösungsmail; zeigt nur öffentliche Kommentare, keine Anhänge | bleibt; Portal ist die „angemeldete“ Fassung |
| tickets-Schema | `tickets.id`/`number` fortlaufend (INTEGER), `ticket_comments.internal` 0/1, `attachments.comment_id`, **kein** Kontaktbezug (nur `reporter_name/_email`) | braucht additive Spalten (§3, §8) |
| tickets `/api/internal/*` | geprüft ausschließlich gegen `CUSTOMERS_INTERNAL_SECRET` (immer 404) | Portal-Endpunkte bekommen ein **eigenes** Secret |
| customers | `contacts(id, customer_id, name, role, email, is_primary, deleted_at, version)`, `customers(status aktiv/inaktiv/interessent, deleted_at, merged_into)`, `GET /api/internal/lookup?email=` | Quelle der Identität; braucht Portal-Felder |
| settings | `POST /api/internal/mail/send`, `/notify`, `/company/logo` (`SETTINGS_INTERNAL_SECRET`) | Mailversand, IT-Logo |
| Caddy | `app_csp` (mit `form-action auth.<domain>`), `security_headers` (X-Frame-Options **SAMEORIGIN**), öffentliche `handle @public`-Zweige bei share/tickets/status/pass | Portal braucht eigenen, strengeren Block (§6) |
| Accesslog | filtert Cookies/Authorization, **nicht** Tokens im Pfad | Login-Token nie in Pfad oder Query (§2) |

---

## 1. Architektur — Entscheidung: eigene App `portal`

**Eigener Container `portal` (Node/Express, SQLite-Volume `portal_data`), eigener Host
`portal.<DOMAIN>`, ohne Authentik.** Kein Teil von tickets.

| Kriterium | Teil von tickets | **eigene App `portal`** |
|---|---|---|
| Angriffsfläche | Kundensitzungen im selben Prozess wie die komplette Mitarbeiter-API und die tickets-DB — ein Autorisierungsfehler legt alles offen | Portal kann nur, was die engen internen Endpunkte hergeben; Kompromittierung ≠ Vollzugriff |
| Zweiter Nutzerkreis | Mischt SSO-Mitarbeiter und Kunden in einem `authUser()` | Getrennt: Portal kennt nur Kontakte, tickets nur Mitarbeiter |
| Ausbau (Freigaben, Statusseite, Doku-Auszüge) | würde tickets zur Portal-App aufblähen | natürlicher Einstieg über alle Module |
| Aufwand | kleiner | ein Container mehr, zwei Secrets mehr |

**Warum nicht Authentik für Kunden?** Kunden-Identitäten im Mitarbeiter-IdP heißen: jede
Gruppen-/Policy-Panne (Superuser-Bypass, Blueprint-Fehler) kann Kunden an Werkzeuge lassen;
Kontakte leben im Kundenstamm, nicht in Authentik (Doppelpflege). Magic-Link ist klein genug für
eine eigene, gut testbare Umsetzung.

**Datenzugriff nur über interne, eng geschnittene Endpunkte, nie über fremde Datenbanken.**
Portal hält nur eigene Daten: Login-Tokens, Sitzungen, Portal-Audit, Zähler für Rate-Limits.

### 1.1 Geheimnisse (neu, im Bericht an den Orchestrator — nicht eigenmächtig in `.env`)

| Variable | wer hält sie | Zweck |
|---|---|---|
| `PORTAL_INTERNAL_SECRET` | Caddy, portal | übliches App-Gate (Bauregel 13: Anfrage kam über Caddy) |
| `PORTAL_API_SECRET` | portal, tickets, customers | **nur** für `/api/internal/portal/*` in tickets/customers und für Aufrufe customers → portal. Bewusst **nicht** `CUSTOMERS_INTERNAL_SECRET`: damit könnte ein kompromittiertes Portal den ganzen Kundenstamm lesen und schreiben |
| `SETTINGS_INTERNAL_SECRET` | portal (vorhanden) | Mailversand, IT-Logo |

Portal bekommt **nicht**: `CUSTOMERS_INTERNAL_SECRET`, `TICKETS_INTERNAL_SECRET`, Datenbank-Zugang,
`ANTHROPIC_API_KEY`. Weitere Umgebung: `DOMAIN`, `BRAND_NAME`, `PORTAL_URL` (intern, Vorgabe
`http://portal:3000`, für customers). Öffentliche Adresse wird aus `DOMAIN` gebaut.

### 1.2 Interne Endpunkte (Felder-Whitelist — alles nicht Genannte wird nie ausgeliefert)

**customers** (`X-Internal-Auth: PORTAL_API_SECRET`, eigene Prüfung vor der bestehenden `/api/internal`-Sperre, immer 404 bei Fehler):

| Endpunkt | Antwort (vollständig) |
|---|---|
| `POST /api/internal/portal/login-candidates` `{email}` | `{candidates:[{contactId, customerId, customerName}]}` — nur Kontakte mit `deleted_at IS NULL`, `portal_access <> 'none'`, Kunde `status='aktiv'`, nicht gelöscht, nicht zusammengeführt, `portal_enabled=1`. Leere Liste statt 404 |
| `GET /api/internal/portal/contacts/:id` | `{contactId, customerId, name, emailHash, access:'own'|'all', customer:{id, name, number, portalEnabled, status, deleted, mergedInto}}` — pro Portal-Anfrage aufgerufen (§2.4) |
| `GET /api/internal/portal/customers/:id/logo` | Logo des Kunden (wie `/customers/:id/logo`), nur wenn Portal für den Kunden aktiv |

**tickets** (`X-Internal-Auth: PORTAL_API_SECRET`; Identität als Header `X-Portal-Customer`
(zentrale Kundenkennung), `X-Portal-Contact`, `X-Portal-Scope: own|all`, `X-Portal-Name`).
tickets filtert **selbst** in SQL auf den Kunden (über `customers.central_id` +
`VIS.activeCustomerSql`) und bei `own` zusätzlich auf `contact_central_id`:

| Endpunkt | Ausgelieferte Felder |
|---|---|
| `GET /api/internal/portal/meta` | `{categories:[…], priorities:['normal','hoch'], maxFiles, maxBytes, types}` |
| `GET /api/internal/portal/tickets?state=offen|erledigt&number=&page=` | je Ticket: `ref, label (T-1234), title, status, statusWord, priorityWord, category, createdAt, updatedAt, reporterName, mine` — max. 50 je Seite |
| `GET /api/internal/portal/tickets/:ref` | obiges + `description`, `messages:[{von, body, createdAt, attachments:[{ref, filename, size}]}]` — **nur** `ticket_comments.internal = 0` |
| `POST /api/internal/portal/tickets` | legt an (`source='portal'`), antwortet `{ref, label}` |
| `POST /api/internal/portal/tickets/:ref/replies` (multipart) | öffentlicher Kommentar + Anhänge; öffnet Gelöstes wieder (wie `/t/`) |
| `GET /api/internal/portal/attachments/:ref` | Datei-Stream, nur wenn `attachments.public = 1` und Ticket im Scope |

**Nie** ausgeliefert: `id`, `customer_id`, `contract_id`, `assignee`, `team_id`, `created_by`,
SLA-Felder, `source`, `device_ref_json`, `know_entry_*`, `public_token`, `reporter_email`,
Tags, Checklisten, Verlauf (`ticket_events`), Zeiteinträge, Timer, Tätigkeiten, Material,
Termine, interne Kommentare, nicht-öffentliche Anhänge, Benutzernamen von Mitarbeitern.
Absender wie bei `/t/`: Mitarbeiter erscheinen als `BRAND_NAME`, der Kontakt selbst als „Sie“,
Kollegen derselben Firma mit ihrem Kontaktnamen, fremde Mail-Absender als „Weitere Person“.
Ein Test hält die Whitelist fest (Schlüsselmenge der Antwort == erwartete Menge).

**portal** (für customers, `X-Internal-Auth: PORTAL_API_SECRET`):
`POST /api/internal/contacts/:id/revoke` (alle Sitzungen + offenen Tokens löschen),
`GET /api/internal/contacts/:id/activity` (Portal-Audit, §6.3), `POST /api/internal/contacts/:id/invite`
(Einladungsmail = normaler Magic-Link mit anderem Text).

---

## 2. Identität und Anmeldung

### 2.1 Ablauf

1. `portal.<DOMAIN>/` → Adresse eingeben → `POST /api/login {email}`.
2. Antwort **immer** `202 {ok:true}` mit demselben Text („Wenn die Adresse bei uns hinterlegt ist,
   kommt in wenigen Minuten eine E-Mail.“) — egal ob bekannt, gesperrt, gedrosselt oder
   Mailversand kaputt. Die eigentliche Arbeit (Kandidaten holen, Token, Mail) läuft **nach** der
   Antwort in einer Warteschlange → keine Laufzeit-Unterschiede.
3. Je Kandidat (Kontakt × Kunde) ein eigener Token; eine Mail mit einem Link je Firma, falls
   dieselbe Adresse bei mehreren Kunden hinterlegt ist. Token ist an **Kontakt + Kunde + Adresse**
   gebunden.
4. Link: `https://portal.<DOMAIN>/anmelden#t=<token>` — Token im **Fragment**: erreicht weder
   Server-Logs noch Accesslog noch `Referer`.
5. Die Seite zeigt „Anmelden als <Name> für <Firma>“ und einen Knopf; erst der `POST /api/session
   {token}` verbraucht den Token. **Grund:** Mail-Scanner (Defender Safe Links u. ä.) rufen Links
   per GET vorab ab — ein GET darf nie einen Einmal-Token verbrauchen oder anmelden.

### 2.2 Token

| Eigenschaft | Festlegung |
|---|---|
| Entropie | 32 Byte aus `crypto.randomBytes` (256 Bit), base64url |
| Speicherung | nur `SHA-256(token)`; Klartext nur in der Mail |
| Gültigkeit | 15 Minuten |
| Einmalig | `UPDATE login_tokens SET used_at=? WHERE hash=? AND used_at IS NULL AND expires_at>?` — genau eine Zeile oder Ablehnung |
| Ungültig auch, wenn | ein neuerer Token für denselben Kontakt ausgestellt wurde (nur der jüngste gilt), der Kontakt/Kunde bei der Einlösung nicht mehr berechtigt ist, die Adresse sich geändert hat |
| Fehlerbild | ein einziger Text „Der Link ist abgelaufen oder wurde schon benutzt.“ + Knopf „Neuen Link anfordern“ |

### 2.3 Rate-Limits (Zähler in der Portal-DB, nicht nur im Speicher — ein Neustart darf sie nicht zurücksetzen)

| Was | Grenze | bei Überschreitung |
|---|---|---|
| Login-Anfragen je IP | 10 / 15 min | weiterhin `202`, aber nichts passiert |
| Login-Mails je Adresse | 3 / 15 min, 10 / Tag | weiterhin `202`, keine Mail |
| Login-Mails gesamt (Schutzschalter) | 200 / Stunde | keine Mails, Hinweis an `admins` über `/api/internal/notify` |
| Token-Einlösungen je IP | 20 / 15 min | `429` |
| Neue Tickets je Kontakt | 10 / Stunde, 30 / Tag | `429` mit Klartext |
| Antworten je Kontakt | 30 / Stunde | `429` |
| Uploads je Kunde | 50 MB / Tag | `413` |

IP ist die von Caddy gesetzte Client-Adresse (`trust proxy` nur für das Docker-Netz).

### 2.4 Sitzungen

| Eigenschaft | Festlegung |
|---|---|
| Kennung | 32 Byte zufällig, gespeichert als SHA-256 |
| Cookie | `__Host-portal_sid`; `Secure; HttpOnly; SameSite=Lax; Path=/`, **ohne** `Domain` (nur dieser Host — die Mitarbeiter-Hosts sehen ihn nie) |
| Laufzeit | 3 Tage ohne Aktivität, 14 Tage absolut |
| Rotation | neue Kennung bei jeder Anmeldung; alte Sitzungen desselben Browsers werden gelöscht |
| Bindung | `(contactId, customerId, emailHash)` |
| Prüfung je Anfrage | Sitzung gültig **und** `GET /portal/contacts/:id` bei customers bestätigt: Kontakt nicht gelöscht, `access ≠ none`, `customerId` unverändert, `emailHash` unverändert, Kunde `aktiv`, nicht gelöscht, nicht zusammengeführt, Portal für Kunde an. Kein Cache → **Sperre wirkt sofort**. customers nicht erreichbar → `503`, nie „durchwinken“ |
| Abmelden | „Abmelden“ (diese Sitzung), „Auf allen Geräten abmelden“ (alle Sitzungen des Kontakts); Mitarbeiter können dasselbe in der Kundenakte |
| CSRF-Schutz | `SameSite=Lax` + `Origin`-Prüfung (muss exakt `https://portal.<DOMAIN>` sein) + Synchronizer-Token je Sitzung im Header `X-Portal-CSRF` für jede schreibende Anfrage; nur `application/json` bzw. `multipart/form-data` |

Zweiter Faktor (Passkey oder TOTP je Kontakt, pro Kunde erzwingbar) ist **später** (Schritt nach
v1); das Sitzungsmodell sieht dafür bereits ein Feld `aal` vor.

### 2.5 Lebenszyklus-Fälle

| Fall | Wirkung |
|---|---|
| Kunde **inaktiv** (`status='inaktiv'`) | nächste Anfrage `401`, Sitzung gelöscht; keine neuen Login-Mails |
| Kunde im **Papierkorb** (`deleted_at`) | wie inaktiv; tickets antwortet ohnehin 404 (`VIS.guardCustomer`) |
| Kunde **endgültig gelöscht** | customers-Pull in tickets purgt Tickets; portal löscht beim nächsten Aufräumlauf Sitzungen/Tokens und pseudonymisiert Audit der Kontakte dieses Kunden (customers ruft `revoke` beim Purge) |
| Kunde **zusammengeführt** (`merged_into`) | alte Sitzungen ungültig (Kunde nicht mehr „live“); Anmeldung neu über den Zielkunden, sofern die Kontakte dorthin übernommen wurden. Tickets hängen nach dem Remap in tickets am Zielkunden |
| Kontakt **gelöscht** | sofort `401`, `revoke` räumt Sitzungen und Tokens |
| Kontakt-Adresse **geändert** | `emailHash` passt nicht → Sitzungen ungültig; neuer Login über die neue Adresse |
| Kontakt **wechselt Firma** (anderer `customer_id`) | Bindung passt nicht → `401`; alte Tickets bleiben beim alten Kunden und sind für ihn nicht mehr sichtbar |
| Portal für Kunde **abgeschaltet** / Zugang des Kontakts auf „kein“ | sofort `401` |

---

## 3. Autorisierung

- **Mandantengrenze:** jede Ticket-Abfrage in tickets enthält `customer_id = <lokale Id zu X-Portal-Customer>`
  **und** `VIS.activeCustomerSql`. Ein Ticket außerhalb des Scopes ergibt `404`, nie `403`.
- **Sichtweite je Kontakt** (neu im Kundenstamm, `contacts.portal_access`):

  | Wert | Bedeutung |
  |---|---|
  | `none` (Vorgabe) | kein Zugang |
  | `own` | nur Tickets mit `contact_central_id = ich` |
  | `all` | alle Tickets des Kunden (typisch: Hauptansprechpartner, Geschäftsführung) |

  Zusätzlich je Kunde `customers.portal_enabled` (Vorgabe aus). Beides pflegt der Techniker in der
  Kundenakte — dort, wo Kontakte ohnehin gepflegt werden.
- **„Eigene“ Tickets** = `tickets.contact_central_id` (neu). Gesetzt bei: Anlage im Portal; E-Mail-
  Eingang, wenn `lookup?email=` einen Kontakt liefert; manuell im Ticket („Ansprechpartner“).
  **Nicht** automatisch aus dem offenen Formular `/f/` — dort ist die Adresse unbestätigt, sonst
  könnte jeder mit dem Formularlink einem Kontakt Tickets „unterschieben“.
- **Nie sichtbar:** interne Notizen, Zeitbuchungen, Tätigkeiten, Material, Reisezeit, Verlauf,
  Zuständige, Teams, SLA-Fristen, Verträge, Geräte-/Wissensverknüpfungen, Tags.
- **Anhänge:** neue Spalte `attachments.public` (Vorgabe 0). Öffentlich sind: Uploads des Kunden
  (Portal/Mail) und Anhänge an öffentlichen Kommentaren („An Melder senden“). Anhänge am Ticket
  selbst bleiben intern, bis ein Techniker sie freigibt.
- **Keine fortlaufenden IDs nach außen:** neue Spalte `tickets.portal_ref` (UUIDv4, bei Bedarf
  nachgetragen) und `attachments.portal_ref`. **Nicht** `public_token` wiederverwenden — der ist
  selbst eine Berechtigung (`/t/`) und gehört nicht in Portal-Adressen und Browserverläufe. Die
  Ticketnummer `T-1234` wird angezeigt (sie steht ohnehin in jeder Mail), ist aber nie Schlüssel
  einer Abfrage außer als Filter innerhalb des Scopes.

---

## 4. Funktionen

### v1 (klein)

| Funktion | Details |
|---|---|
| Anmelden / Abmelden | §2 |
| Ticketliste | Reiter „Offen“ / „Erledigt“, Suche nur nach Ticketnummer, Status **als Wort**, Seiten à 50 |
| Ticketdetail | Titel, Beschreibung, Nachrichtenverlauf (öffentlich), öffentliche Anhänge zum Herunterladen |
| Neues Ticket | Betreff (≤ 200), Beschreibung (≤ 10 000), Kategorie aus einer in tickets freigegebenen Liste (Vorgabe: „Störung“, „Anfrage“), Priorität nur `normal`/`hoch` (nie „kritisch“), bis 5 Anhänge |
| Antworten | Text + bis 5 Anhänge; öffnet ein gelöstes Ticket wieder (wie `/t/` und Mail) |
| Anhänge | Grenzen und Typliste **identisch zu tickets** (5 Dateien je Vorgang, 10 MB je Datei, Bilder/PDF/Office/txt/log/csv/zip, kein SVG, Endung **und** Inhaltstyp geprüft); Download immer `Content-Disposition: attachment` + `nosniff`. Virenscan: **offen** (Frage 4) |
| Benachrichtigungen | Mail an den Kontakt bei öffentlicher Antwort und bei „gelöst“ — **ohne** Inhalt, nur „Neue Antwort zu T-1234 · <Titel>“ + Portal-Link (enthält kein Token). Mitarbeiter wie bisher über `N.notifyTicket` / `tickets.customer_reply` |
| Sprache | Deutsch; alle Texte für Kunden, kein Fachjargon |
| Aussehen | `tokens.css`, `dialog.js`, `.view-header`, Logos IT-Betrieb + Kunde, hell/dunkel |

### Später (bewusst nicht v1)

Gerät aus der Geräteakte beim Anlegen (braucht eigene Whitelist in doku — verschlüsselte Daten),
Volltextsuche, Freigaben aus `share` („Ihre Dateien“), Statusseite aus `status`, Rechnungen/
Leistungsnachweise als PDF, Wartungsfenster, Zufriedenheitsabfrage, zweiter Faktor, Englisch,
eigene Kundendomain für das Portal.

---

## 5. Bedrohungsmodell (knapp)

| Bedrohung | Szenario | Gegenmaßnahme |
|---|---|---|
| **S** Phishing mit echten Magic-Links | Angreifer fordert für Opfer einen Link an und verleitet es, ihn weiterzugeben, oder schiebt dem Opfer einen Link auf *sein* Konto unter (Login-CSRF) | Mailtext „Link nie weitergeben, wir fragen nie danach“; Bestätigungsseite zeigt **Name + Firma** vor dem Anmelden; 15 min, einmalig; Kopfzeile zeigt dauerhaft „Angemeldet als …“ |
| **S** Weitergeleitete Mail | Kontakt leitet Login-Mail weiter | einmalig + 15 min; Benachrichtigungsmails enthalten nie ein Token; Audit „neue Anmeldung“ in der Kundenakte; Browserbindung als Option (Frage 3) |
| **S** Mail-Konto des Kunden kompromittiert | Angreifer loggt sich als Kontakt ein | inhärent bei Magic-Link; begrenzt durch kurze Sitzungen, sofortige Sperre in der Kundenakte („Auf allen Geräten abmelden“, Zugang „kein“), Audit; später zweiter Faktor |
| **S** Mail-Scanner verbraucht Link | Safe Links ruft GET vorab ab | GET verbraucht nie, erst POST nach Knopfdruck |
| **T** CSRF | fremde Seite löst Antwort/Ticket aus | `SameSite=Lax`, `Origin`-Prüfung, Synchronizer-Token, nur JSON/multipart |
| **T/I** XSS über Ticketinhalt | Mitarbeiter oder Mail-Absender schreibt `<script>` in Titel/Kommentar | Darstellung **nur als Text** (`textContent`, `white-space: pre-wrap`), kein HTML, kein Markdown in v1, keine automatische Verlinkung; CSP `script-src 'self'`, `style-src 'self'` (ohne `unsafe-inline` — neue App); Test „kein `innerHTML` in `portal/public`“ |
| **T** Clickjacking | Portal im fremden Frame | `frame-ancestors 'none'` + `X-Frame-Options: DENY` (in Express gesetzt, **nicht** den Caddy-Block `security_headers` mit `SAMEORIGIN` importieren — Bauregel 10) |
| **I** Konto-Aufzählung | Angreifer testet Adressen | immer `202` mit gleichem Text, Arbeit asynchron (gleiche Laufzeit), gleiche Grenzen für bekannte/unbekannte Adressen, Token-Fehler ohne Unterscheidung |
| **I** IDOR | fremde Ticket-/Anhangskennung raten | opake `portal_ref` + Mandantenfilter in SQL in tickets; 404 statt 403 |
| **I** Datenabfluss über Suche | Suche liefert fremde/interne Treffer | v1 nur Nummernfilter im Scope; spätere Textsuche nur Titel + öffentliche Kommentare im Scope, `LIKE`-Sonderzeichen maskiert, max. 50 |
| **I** Logs | Tokens, Adressen, Inhalte in Logs | Token nur im Fragment/Body; Portal loggt keine Adressen/Inhalte (§6.2); Caddy filtert Cookies bereits |
| **E** Brute Force | Tokens/Sitzungen raten | 256 Bit, Hash-Vergleich, Einlöse-Limit je IP |
| **E** Portal kompromittiert | Angreifer übernimmt Container | eigenes `PORTAL_API_SECRET`, kein Kundenstamm-/DB-Zugriff, tickets erzwingt Mandantengrenze selbst; Rest-Risiko: Portal kann Kunden-Identität behaupten → wie ein Kontakt mit Zugang „alle“ bei **beliebigem** Kunden. Deshalb Endpunkte schmal, schreibend nur „Ticket/Antwort anlegen“, keine Lösch-/Änderungspfade |
| **D** Spam-Relay | neue Tickets/Logins erzeugen Mails an Dritte | Mails gehen **nur** an hinterlegte Kontaktadressen und an Mitarbeiter; keine freien Empfänger-, CC- oder „Kopie an“-Felder; kein Nutzertext in Kundenmails; Limits §2.3 + Schutzschalter |
| **D** Speicher füllen | Uploads | Tages-Kontingent je Kunde, Grenzen je Datei/Vorgang |
| **R** Abstreitbarkeit | „das war ich nicht“ | Audit je Anmeldung/Aktion (§6.3), Verlaufseintrag im Ticket mit Kontaktnamen |

Hinweis: Portal und Mitarbeiter-Apps liegen auf derselben registrierbaren Domain („same-site“).
`SameSite` schützt die Mitarbeiter-Apps deshalb **nicht** vor Anfragen aus dem Portal — die
vorhandenen CSRF-Sperren der Apps sind hier die Absicherung, und ein XSS im Portal ist darum
doppelt teuer (strenge CSP ist Pflicht). Eine eigene Domain fürs Portal wäre die stärkere
Trennung (Frage 1).

---

## 6. Betrieb

### 6.1 Caddy

```
portal.{$DOMAIN} {
	import accesslog
	import security_headers_hsts_only   # Rest setzt Express (Bauregel 10), KEIN SAMEORIGIN
	import hardening
	import strip_client_identity         # X-Authentik-*, X-Internal-Auth, X-Actor von außen weg
	import perf
	import shared_assets                 # tokens.css, dialog.js, Branding
	# kein console_api, kein forward_auth, kein app_csp (dessen form-action auth.<domain> braucht das Portal nicht)

	@internal path /api/internal/*
	handle @internal {
		respond 404
	}
	handle {
		reverse_proxy portal:3000 {
			header_up X-Internal-Auth {env.PORTAL_INTERNAL_SECRET}
		}
	}
}
```

Header aus Express: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src
'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self';
frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: no-store` für alle `/api/*`.
tickets und customers bekommen **keine** neuen öffentlichen Pfade.

Ausnahmen von den Bauregeln (bewusst): kein Assistant-Widget, kein Mitarbeiter-Kontomenü,
keine `data-link`-Verweise auf Mitarbeiter-Apps. `scripts/test/ui-conventions.test.js` braucht dafür
eine Ausnahme wie bei `know` — nur für diese beiden Punkte, alle anderen Regeln gelten.

### 6.2 Logging

Portal protokolliert: Zeit, Route, Status, Dauer, Kontakt-**Kennung** (keine Adresse, kein Name,
keine Inhalte, keine Tokens, keine Dateinamen). Login-Anfragen: nur „angefordert“ und ob eine Mail
rausging, ohne Adresse. Caddy-Accesslog unverändert (Token steht nie im Pfad).

### 6.3 Audit

| Wo | Was |
|---|---|
| Portal-DB `audit` | Anmeldung, Abmeldung, „überall abmelden“, Ticket angelegt, Antwort, Download — mit Kontakt-Kennung, Kunde, Zeit, IP gekürzt auf /24 bzw. /48 |
| Kundenakte (customers, über `portal /api/internal/contacts/:id/activity`) | „Portal-Aktivität“ je Kontakt: letzte Anmeldungen und Aktionen |
| Ticketakte (tickets, Verlauf) | `portal_created`, `portal_reply`, `portal_download` mit Kontaktname — sichtbar für Mitarbeiter, nie für Kunden |

### 6.4 DSGVO

- Portalkonto = Kontakt im Kundenstamm; es gibt keine eigenen Stammdaten im Portal.
- **Löschung:** Kontakt löschen → `revoke` (Sitzungen, Tokens sofort), Audit-Einträge werden
  pseudonymisiert (Kontakt-Kennung → „gelöschter Kontakt“). Endgültiges Löschen eines Kunden
  räumt alles seines Mandanten.
- **Aufbewahrung:** Tokens 1 Tag nach Ablauf, Sitzungen bei Ablauf, Audit 180 Tage, Rate-Limit-
  Zähler 2 Tage. Aufräumlauf stündlich.
- **Auskunft:** Kundenakte bietet „Portal-Aktivität exportieren“ (CSV) je Kontakt; Ticketinhalte
  kommen wie bisher aus tickets.
- Datenschutzhinweis-Link im Portal-Fuß (Text liefert der Betreiber, konfigurierbar in settings →
  Unternehmen).

### 6.5 Whitelabel und Branding

`DOMAIN`, `BRAND_NAME` aus der Umgebung, kein Hostname im Code. IT-Logo über
`lib/stack-branding.js` (byteidentische Kopie, Eintrag in `settings/test/client-copies.test.js`),
Kundenlogo über `customers /api/internal/portal/customers/:id/logo`; das Portal liefert beide unter
eigenen, sitzungsgebundenen Pfaden aus (`/logo/it`, `/logo/kunde`). Theme-Cookie wie überall
(`theme.js`, Basisdomain).

### 6.6 Backup, Installer

Neues Volume `portal_data` in den Backup-Umfang (die CI prüft den Umfang), Dienst in
`install.sh`/`update.sh`, Handbuch `docs/module/portal.md` mit Tabelle „Öffentliche Pfade und was
sie preisgeben“ wie bei tickets.

---

## 7. Abgrenzung zu `/f/` und `/t/` — Entscheidung: behalten und verzahnen

| | `/f/<token>` Meldeformular | `/t/<token>` Statuslink | Portal |
|---|---|---|---|
| Zielgruppe | jeder Mitarbeiter des Kunden, ohne Konto | der Melder eines Tickets | freigeschaltete Kontakte |
| Berechtigung | Besitz des Formularlinks | Besitz des Ticketlinks | Magic-Link + Sitzung |
| Sieht | nichts | ein Ticket | eigene oder alle Tickets des Kunden |

Ersetzen wäre falsch: `/t/`-Links stehen in verschickten Mails und müssen gültig bleiben, `/f/`
ist die Hürde-null-Meldung für Leute ohne Portalzugang.

Migrationspfad:
1. v1: beide unverändert. Tickets aus dem Portal bekommen weiterhin ein `public_token`, die Mails
   verlinken aber aufs Portal, wenn Ticket einen Kontakt hat und der Kunde das Portal nutzt.
2. `/t/`-Seite zeigt bei Kunden mit aktivem Portal den Hinweis „Alle Ihre Vorgänge im Kundenportal“
   (Link ohne Token).
3. Später je Kunde wählbar „Meldeformular durch Portal ersetzen“: `/f/` leitet dann auf die
   Portal-Anmeldung um (die Abschaltung je Kunde gibt es heute schon).

---

## 8. Umsetzungsplan (einzeln deploybar, jeder Schritt ohne sichtbare Wirkung für Kunden, bis Schritt 2 ein Kunde freigeschaltet wird)

### Schritt 1 — Datenbasis in customers und tickets
- customers (additive Migration): `customers.portal_enabled INTEGER DEFAULT 0`,
  `contacts.portal_access TEXT DEFAULT 'none'`; Kundenakte: Schalter „Kundenportal“ je Kunde,
  Auswahl „Portalzugang: kein / eigene / alle Tickets“ je Kontakt; Endpunkte aus §1.2 (customers).
- tickets (additive Migration): `tickets.portal_ref`, `tickets.contact_central_id`,
  `attachments.public`, `attachments.portal_ref`, Quelle `portal`; Nachtrag `portal_ref` für
  Bestand; `contact_central_id` im Mail-Eingang setzen; Feld „Ansprechpartner“ in der Ticketakte;
  Schalter „für Kunden sichtbar“ an Anhängen; Endpunkte aus §1.2 (tickets) mit `PORTAL_API_SECRET`.
- Tests: Whitelist-Schlüsselmengen, Mandantenfilter, `own`/`all`, interne Kommentare/Anhänge nie
  enthalten, falsches/fehlendes Secret → 404, `CUSTOMERS_INTERNAL_SECRET` öffnet die Portal-
  Endpunkte **nicht** (und umgekehrt), Kunde inaktiv/Papierkorb → 404, Migration auf Wegwerf-Kopie.

### Schritt 2 — App `portal`: Anmeldung und Lesen
- Container, Volume, Caddy-Block (§6.1), Header, Magic-Link, Sitzungen, Rate-Limits, Audit,
  Ticketliste + Detail + Download, Logos, hell/dunkel.
- Tests: gleiche Antwort und Laufzeit für bekannte/unbekannte Adresse; Token einmalig, abgelaufen,
  „nur jüngster gilt“; GET auf `/anmelden` verbraucht nichts; Token von Kontakt A nie für Kunde B;
  Cookie-Attribute; Sperre sofort bei inaktiv/Papierkorb/zusammengeführt/Kontakt gelöscht/Adresse
  geändert/Firmenwechsel/Zugang „kein“; customers down → 503; IDOR mit fremder `portal_ref` → 404;
  `/api/internal/*` über Caddy → 404; gefälschte `X-Authentik-*`-Header wirkungslos; CSP/
  X-Frame-Options/`no-store` geprüft; Logs enthalten weder Adresse noch Token (Log-Capture-Test);
  kein `innerHTML` im Portal-Frontend; ui-conventions grün; Pilot mit einem Demo-Kunden.

### Schritt 3 — Schreiben: neues Ticket, Antworten, Anhänge, Mails
- Anlage, Antwort, Upload (Grenzen wie tickets), Benachrichtigungsmails ohne Inhalt,
  Verlaufseinträge in der Ticketakte, Limits §2.3.
- Tests: CSRF (fehlendes Token, fremder `Origin`) → 403; XSS-Nutzlast in Titel/Text wird als Text
  angezeigt (Playwright: kein Skript läuft); Priorität „kritisch“/unbekannte Kategorie → 400;
  SVG/EXE/falscher Inhaltstyp → 400; Download `attachment` + `nosniff`; Limits greifen; Mails nur an
  hinterlegte Adresse, ohne Nutzertext; gelöstes Ticket wird durch Antwort wieder offen.

### Schritt 4 — Verwaltung, DSGVO, Verzahnung
- Kundenakte: „Einladung senden“, „Auf allen Geräten abmelden“, „Portal-Aktivität“ + CSV;
  Aufräumlauf/Aufbewahrung; Pseudonymisierung bei Kontaktlöschung; `/t/`-Hinweis aufs Portal;
  Mail-Links aufs Portal; `seed-demo.js` (Portal-Zugänge für Demo-Kontakte); Handbuch
  `docs/module/portal.md`; Backup-Umfang; Installer.
- Tests: `revoke` löscht Sitzungen sofort; Aufbewahrung löscht nach Frist; Export enthält nur
  diesen Kontakt; Purge eines Kunden räumt Portal-Daten; Backup-Umfang-Test grün.

Danach: externer Sicherheitsblick (Opus-Review + ZAP-Baseline gegen Staging) vor Freischaltung
echter Kunden — Portal ist nach share die zweite öffentliche App mit Schreibrechten.

---

## 9. Offene Fragen an den Betreiber (mit Empfehlung)

1. **Adresse des Portals:** `portal.<DOMAIN>` oder eine eigene Domain (z. B. `support.<firma>.de`)?
   → **Empfehlung:** v1 `portal.<DOMAIN>`; eigene Domain später als Option (stärkere Trennung von
   den Mitarbeiter-Apps, siehe Hinweis in §5).
2. **Vorgabe beim Freischalten eines Kontakts:** → **Empfehlung:** Portal je Kunde standardmäßig
   aus; beim Einschalten bekommt der Hauptansprechpartner (`is_primary`) „alle Tickets“, alle
   anderen „kein“ — Techniker schaltet weitere gezielt auf „eigene“ oder „alle“.
3. **Link an den anfordernden Browser binden?** (Schutz gegen weitergeleitete/abgefangene Links,
   kostet Komfort: am PC angefordert, am Handy geklickt geht dann nicht) → **Empfehlung:** v1 ohne
   Bindung, dafür Bestätigungsseite, 15 min, einmalig, Audit; zweiter Faktor (Passkey) als nächste
   Stufe, pro Kunde erzwingbar.
4. **Virenscan für Kunden-Uploads?** (ClamAV-Container ≈ 1–1,5 GB RAM bei 8 GB Server) →
   **Empfehlung:** v1 ohne Scan, aber mit Typ-Whitelist wie tickets, kein SVG, Download nur als
   Datei; ClamAV nachziehen, sobald RAM da ist oder der erste echte Kunde es verlangt.
5. **Sitzungsdauer** 3 Tage Leerlauf / 14 Tage absolut — passt das zu euren Kunden? →
   **Empfehlung:** so lassen; bei Kunden mit sensiblen Daten später per Kundeneinstellung kürzen.

---

## 10. Review 2026-09-24 und Umsetzung

Ein Opus-Sicherheitsreview des Baustands aus Schritt 1+2 (Commit `8e0f2fb`) fand 13 nummerierte
Befunde plus einen Blocker (B0) und eine Funktionslücke aus dem Bau (keine Oberfläche in customers,
um das Portal überhaupt einzuschalten). Alle wurden auf `feat/portal` behoben, jeweils mit einem
Test, der den Befund vorher rot und nachher grün zeigt. Entscheidungen und Umsetzung im Einzelnen:

- **B0 — Anmeldemail führte ins Leere:** `express.static` bekam `extensions:["html"]`
  (`portal/server.js`) — `GET /anmelden` löste vorher nicht auf `.html` auf.
- **1 — Sichtbarkeit rückwirkend, Entscheidung „Stichtag":** `customers.portal_enabled_at`
  (additive Migration 9), gesetzt beim ERSTEN Einschalten, bleibt bei erneutem Aus-/Einschalten
  stehen. `tickets.portal_visible` (additive Migration 15, Vorgabe 0) erlaubt die gezielte
  Einzelfreigabe eines älteren Tickets. Der Stichtag reist im signierten Kontext (siehe Befund 2)
  zu tickets, das im Portal nur Tickets mit `created_at >= portalEnabledAt OR portal_visible = 1`
  zeigt (`tickets/lib/portal-internal.js`, `VISIBLE_SQL`, gilt für Liste, Detail UND Anhang-
  Download — ein Anhang eines noch nicht sichtbaren Tickets ist auch über eine erratene/geleakte
  `portal_ref` nicht herunterladbar) — fehlt der Stichtag im Kontext (sollte bei einem berechtigten
  Kontakt nicht vorkommen), bleiben nur einzeln freigegebene Tickets sichtbar, nie alle (fail
  closed). Ticketakte: Schalter „Im Kundenportal sichtbar" (nur wenn der
  Kunde das Portal hat, Live-Abfrage `tickets/lib/customer-portal-status.js`, fail soft), Hinweis
  „für den Kunden im Portal sichtbar" an nicht-internen Kommentaren, wenn das Ticket sichtbar ist.
- **2 — Vertrauensmodell, signierter Kontext statt Klartext-Header:** neues Geheimnis
  `PORTAL_CONTEXT_SECRET`, das NUR customers und tickets kennen (nicht portal). customers signiert
  beim Live-Check (`GET /api/internal/portal/contacts/:id`) `{contactCentralId, customerCentralId,
  scope, portalEnabledAt, exp}` (höchstens 60 s gültig, `customers/lib/portal-context.js`, Kopie
  unter `tickets/lib/portal-context.js`, Konsistenz durch
  `customers/test/portal-context-copy.test.js`). Portal reicht den Token nur unverändert als
  `X-Portal-Context` durch (`portal/lib/tickets-client.js`); tickets verifiziert ihn zeitkonstant
  (`tickets/lib/portal-internal.js`, `portalCtx()`) und nutzt ausschließlich die verifizierten
  Werte — ohne/mit ungültigem Kontext immer 404. `PORTAL_API_SECRET` bleibt zusätzlich als
  Transportgeheimnis (prüft, dass der Aufrufer wirklich das Portal ist).
- **3 — Portal hielt SETTINGS_INTERNAL_SECRET:** entfernt. settings bekam einen neuen, engen
  Endpunkt `POST /api/internal/portal/login-mail` (Auth: `PORTAL_API_SECRET`, NUR dieser eine Pfad
  akzeptiert es, plus — read-only — `GET /api/internal/company/logo`, damit das Firmenlogo in
  Portal-PDFs/-Druckansichten weiter funktioniert, ohne dass Portal SETTINGS_INTERNAL_SECRET
  bekommt). Rumpf nur `{to, link}`; settings baut Betreff/Text selbst aus festem Text
  (`settings/lib/portal-login-mail.js`, verschoben aus `portal/lib/mail-content.js`) und prüft
  `link` streng (`^https://portal\.<DOMAIN>/anmelden#t=[A-Za-z0-9_-]{43}$` — der reale
  Token ist base64url aus 32 Byte Zufall, 43 Zeichen, kein „hex64"; an die tatsächliche Kodierung
  angepasst). Eigene Mengenbremse (300/h gesamt, 5/h je Empfänger,
  `settings/lib/ratelimit.js`). **Entscheidung Admin-Benachrichtigung beim Schutzschalter:** fällt
  weg zugunsten eines reinen Protokolleintrags ohne Personenbezug (`portal/server.js`,
  `notifyMailLimit()`) — ein zusätzlicher enger Endpunkt nur für diesen seltenen Fall hätte die
  Angriffsfläche vergrößert, ohne einen echten Zugewinn gegenüber einem Logeintrag zu bringen.
  Ein Kontakt mit Zugang zu mehreren Kunden bekommt seither mehrere separate Anmeldemails (eine je
  Link) statt einer Mail mit mehreren Links — Folge der engen `{to, link}`-Signatur.
  docker-compose.yml: `portal` verliert `SETTINGS_INTERNAL_SECRET`/behält `SETTINGS_URL`,
  `settings` bekommt `PORTAL_API_SECRET`.
- **4 — Anmeldung lahmlegbar:** die globale Mengenbremse (200/h) zählt jetzt nur tatsächlich
  versendete Mails (`RL.peek()` vor der Arbeit, `RL.allow()` erst nach erfolgreichem Versand,
  `portal/lib/login-flow.js`) statt jeden Versuch. IPv6-Adressen werden für alle IP-gebundenen
  Mengenbremsen auf /64 zusammengefasst (`portal/lib/net.js`, `bucketIp()`).
- **5 — Anhang-Download schloss interne Kommentare nicht sicher aus:** `LEFT JOIN
  ticket_comments … AND (a.comment_id IS NULL OR c.internal = 0)` in
  `tickets/lib/portal-internal.js` — die Detailansicht filterte interne Kommentare zwar schon
  vorher heraus, der Download-Pfad selbst prüfte das vor dem Fix nie.
- **6 — Token wurde vor dem Live-Check verbraucht:** `portal/lib/redeem.js` `consume()` setzt
  `used_at` weiterhin atomar in einer UPDATE-Zeile, macht das bei „unavailable" (Kundenstamm nicht
  erreichbar) aber gezielt rückgängig (`UPDATE … WHERE hash = ? AND used_at = ?`, bleibt exklusiv
  auf den eigenen Aufruf begrenzt) — ein Ausfall darf einen an sich gültigen Link nicht verbrennen.
- **7 — „Nur der jüngste gilt":** bewusst beibehalten, hier dokumentiert (Spec §2.1).
- **8 — `/shared/*` am Portal-Host zu offen:** Caddy lässt am `portal.<DOMAIN>`-Host nur noch die
  sechs tatsächlich eingebundenen Dateien (`tokens.css`, `branding/brand.css`,
  `branding/favicon.svg`, `brand.js`, `theme.js`, `dialog.js`) plus `fonts/*` (von `tokens.css`
  per `@font-face` nachgeladen) durch; alles andere unter `/shared/*` (u. a. `design.html`,
  `Caddyfile`) → 404. Dieser Zweig setzt dieselbe CSP/XFO/Referrer-Policy/COOP/CORP/nosniff wie
  `portal/server.js` selbst, weil die Antworten vom Static-Container `shared` kommen, nicht von
  portal (das sieht diese Anfragen nie). `caddy validate` gegen `caddy:2-alpine` grün.
- **9 — Dateiname-Fallback in Content-Disposition:** der ASCII-Rückfall (`filename="…"`) ersetzt
  jetzt zusätzlich `[^\x20-\x7e]` durch `_` (`tickets/lib/portal-internal.js`,
  `contentDisposition()`); `filename*=` bleibt die vollständige UTF-8-Fassung.
- **10 — IPv6-Kürzung im Audit:** `portal/lib/audit.js` schreibt die Adresse jetzt über
  `portal/lib/net.js` (`expandIPv6`/`ipv6Prefix`) erst auf 8 Gruppen aus, bevor sie das /48-Präfix
  bildet — vorher landete bei „::"-verkürzten Adressen die falsche Gruppe im Präfix.
- **11 — SMTP-Fehlertexte in Logs:** der neue Login-Mail-Client (`portal/lib/login-mail-client.js`)
  bildet jede Fehlerantwort auf eine grobe Klasse ab (`ungueltig`/`zu-viele-anfragen`/
  `dienst-fehler`/`http-<code>`/`zeitueberschreitung`/`nicht-erreichbar`) und loggt nur diese, nie
  den Antworttext der Gegenstelle; `settings/server.js` gibt bei einem Versandfehler nur
  `"Versand fehlgeschlagen."` zurück, ohne den rohen Connector-Fehler in ein Protokoll zu schreiben.
- **12 — `seed-demo.js` ohne `portal_ref`:** `tickets/seed-demo.js` setzt jetzt `crypto.randomUUID()`
  für jedes neu angelegte Demo-Ticket (Anhänge legt `seed-demo.js` nicht an, daher dort kein
  Nachtrag nötig).
- **13 — nackte Direktive neben `handle`-Blöcken:** `strip_client_identity` steht am
  `portal.<DOMAIN>`-Host jetzt in jedem `handle`-Zweig einzeln, nicht mehr als bare Direktive
  daneben (Bauregel 8).
- **Zusätzlich — Kundenportal in der Kundenakte:** neue Karte „Kundenportal" in
  `customers/public/app.js`/`renderCustomerDetail()`: Schalter „Portal für diesen Kunden"
  (`stackDialog.confirm` mit Hinweis auf den Stichtag), je Ansprechpartner eine Auswahl
  „kein Zugang / eigene Tickets / alle Tickets", Anzeige „freigeschaltet seit …". Beides ist
  Administratorensache — serverseitig durchgesetzt (`rejectPortalChange()`/
  `rejectPortalAccessChange()` in `customers/server.js`, nicht nur in der Oberfläche versteckt),
  derselbe Aufbau wie die bestehende Tag-Katalog-Sperre (`rejectUnknownTags()`).

Neue Umgebungsvariable: `PORTAL_CONTEXT_SECRET` (nur customers + tickets, 64 Hex wie die übrigen
Geheimnisse) — in `scripts/install/lib.sh` (`ENV_PFLICHT`, `ENV_SECRET_HEX`) und `.env.example`
ergänzt.

## 11. Umsetzung Schritt 3+4 (2026-09-24)

Schritt 3 (Schreiben) und Schritt 4 (Verwaltung/DSGVO/Verzahnung) sind gebaut, auf
`feat/portal-schreiben`. Details siehe `docs/module/portal.md`, `docs/module/tickets.md`,
`docs/module/customers.md`, `docs/module/settings.md` und `CHANGELOG.md`. Kurzfassung:

- **Schreiben** (tickets, `lib/portal-internal.js`): `GET /meta`, `POST /tickets`,
  `POST /tickets/:ref/replies` — Kunde/Kontakt ausschließlich aus dem signierten Kontext, nie aus
  dem Rumpf. Kategorie nur aus `categories.portal_visible` (Migration 16). Kommentar-
  Herkunftsmarker `ticket_comments.origin` (Migration 17), damit `senderLabel()` eine Portal-
  Antwort nie als Mitarbeiterantwort ausgibt — der Kontaktname reist dafür im signierten Kontext
  mit (`portal-context.js` bekam ein Feld `name`, byte-identische Kopie in customers/tickets
  angepasst und wieder synchron gehalten).
- **Mengenbremsen** (portal, `lib/ratelimit.js`): `rate_events` bekam eine `value`-Spalte
  (Migration 2, gewichtete Zählung) für die Byte-Grenze der Uploads (50 MB/Tag je Kunde), zusätzlich
  zu den bestehenden Ereignis-Zählern (10/Std. + 30/Tag neue Tickets, 30/Std. Antworten je
  Kontakt).
- **Benachrichtigung ohne Inhalt**: neuer, enger Pfad in settings
  (`POST /api/internal/portal/reply-notify`, Auth `PORTAL_API_SECRET`, ausgelöst von tickets),
  fester Text, `link` streng auf `https://portal.<domain>/ticket.html?ref=<uuid>` geprüft.
- **Verwaltung** (portal, neuer interner Router `/api/internal/contacts/*`, vor dem allgemeinen
  App-Gate registriert wie die bestehenden Portal-Router in customers/tickets):
  `invite-link` (mintet einen Magic-Link-Token, denselben Mechanismus wie die Selbstanmeldung),
  `revoke` (Sitzungen/Token sofort löschen), `activity` (Anzeige + CSV-Grundlage), `purge`
  (DSGVO — pseudonymisiert statt zu löschen: Kontakt-Kennung im Prüfprotokoll → `geloescht`).
  customers ruft diese vier auf (`lib/portal-admin-client.js`) und verschickt die Einladungsmail
  selbst über einen neuen, engen Pfad in settings (`lib/settings-mail-client.js`,
  Auth `CUSTOMERS_INTERNAL_SECRET`, dasselbe Geheimnis wie fürs Firmenlogo dort).
- **Verzahnung**: `/t/<token>` zeigt einen Hinweis aufs Portal, wenn der KUNDE eines hat
  (`portalAvailable`, nie kontaktbezogen); Vorlagenmails (angelegt/gelöst) verlinken für einen
  Ticket-Ansprechpartner mit Portalzugang aufs Portal statt auf `/t/` (`contactLinkFor()`).
- **Keine neuen Geheimnisse.** `docker-compose.yml`: `customers` bekommt `SETTINGS_URL` und
  `PORTAL_URL` (Docker-interne Adressen), `settings`/`portal` bekommen je einen weiteren
  akzeptierten Pfad unter ihrem jeweils schon vorhandenen Geheimnis.
- **Neue npm-Abhängigkeit**: `multer` in `portal/package.json` (Uploads), `package-lock.json`
  aktualisiert.
- **Offen vor der Freischaltung echter Kunden**: externer Sicherheitsblick (Opus-Review + ZAP-
  Baseline gegen Staging, wie in §8 Schritt 4 vorgesehen). `seed-demo.js` für Portal-Zugänge bei
  Demo-Kontakten wurde in dieser Runde nicht nachgezogen. Die Fehlermeldung bei überschrittener
  Upload-Tagesgrenze (`413`) hat noch keinen eigenen, nutzerfreundlichen Text im Portal-Frontend
  über den generischen Fehlerkanal hinaus.

## §12 Review Schritt 3+4 und Umsetzung (2026-09-24)

Ein Opus-Sicherheitsreview des Baustands aus Schritt 3+4 (Branch `feat/portal-schreiben`, Commits
`da02ee4` + `28eceb7`) fand 13 nummerierte Befunde. Alle wurden auf demselben Branch behoben,
jeweils mit einem Test, der den Befund vorher rot und nachher grün zeigt. Details je Befund:

1. **Speicher-DoS über Uploads**: multer-Grenzen (`portal/server.js`, `tickets/lib/portal-internal.js`)
   um `fields: 10, fieldSize: 64 kB, parts: 15` ergänzt (zusätzlich zu `fileSize`/`files`). Neues
   `checkUploadBudget()` im Portal prüft `Content-Length` VOR dem Parsen (fehlt/über
   `5 × 10 MB + 512 kB` → `413`, ohne ein Byte zu lesen). Neues `limitConcurrentUploads()`
   (Semaphor im Prozessspeicher, Schlüssel `contact_id`) lässt höchstens zwei gleichzeitige Uploads
   je Sitzung zu, ein dritter bekommt `429`. Caddy: `request_body { max_size 55MB }` im
   `portal.{$DOMAIN}`-`handle`-Block (Bauregel 8). `docker-compose.yml`: `mem_limit: 384m` für
   `portal` (Ist-Verbrauch im Leerlauf gemessen: ~26 MiB, `docker stats --no-stream stack-portal-1`
   auf dem Produktions-VPS) — für `tickets` NICHT gesetzt (zu viele weitere Aufgaben dort für eine
   verlässliche Abschätzung des Spitzenverbrauchs, siehe Bericht des Agenten).
2. **`/t/`-`senderLabel` verwechselte Portal-Antworten mit Mitarbeiterantworten**: neue Spalte
   `ticket_comments.origin_contact_id` (Migration 18), gesetzt bei jeder Portal-Antwort
   (`tickets/lib/portal-internal.js`). `senderLabel()` in `tickets/server.js` behandelt
   `origin === 'portal'` jetzt VOR der alten Heuristik: „Sie", wenn `origin_contact_id` dem
   Ansprechpartner des Tickets entspricht, sonst „Weitere Person" — nie mehr `BRAND_NAME`.
3. **Mail-Eingang/Spoofing**: `tickets/lib/mail-inbound.js` bekommt `mxAuthenticated(mail, from)` —
   `contact_central_id` wird beim Mail-Eingang nur noch gesetzt, wenn `Authentication-Results`
   `dmarc=pass` oder domain-passendes `dkim=pass` bestätigt (Header jetzt in
   `settings/lib/inbound.js` `PASS_HEADERS` weitergereicht). Fall 1 (Ticketnummer im Betreff) hängt
   eine Antwort nur noch an, wenn der Absender `reporter_email` ist, ein Kontakt des Ticket-Kunden,
   oder dieselbe Domain wie ein Kontakt hat (`hooks.senderBelongsToTicket`); sonst entsteht ein
   neues, nicht zugeordnetes Ticket mit Verlaufseintrag `mail_in_mismatch`.
4. **Ticket-Anhänge im Portal**: `GET /api/internal/portal/tickets/:ref` liefert zusätzlich
   `attachments` (`comment_id IS NULL AND public = 1`, dieselbe Whitelist/Stichtag-Regel wie
   Kommentar-Anhänge); Portal-Oberfläche (`ticket.html`/`ticket.js`) zeigt sie an.
5. **Dateiname-Kodierung**: `defParamCharset: "utf8"` an beiden multer-Instanzen (Portal UND
   tickets' Portal-Router) — busboy dekodierte Datei-/Feldnamen sonst als Latin-1, ein per UTF-8
   gesendeter Name wie „Übersicht ä.txt" kam doppelt falsch kodiert an.
6. **Getrennte Geheimnisse**: `PORTAL_ADMIN_SECRET` (customers → portal-Verwaltungsrouter, ersetzt
   `PORTAL_API_SECRET` dort), `PORTAL_NOTIFY_SECRET` (tickets → settings `reply-notify`, ersetzt
   `PORTAL_API_SECRET`), `PORTAL_INVITE_SECRET` (customers → settings `invite-mail`, ersetzt
   `CUSTOMERS_INTERNAL_SECRET`). `PORTAL_API_SECRET` bleibt nur für Portal ↔ customers/tickets-
   Lesen/Schreiben und Portal → settings `login-mail`. Verdrahtet in `docker-compose.yml`,
   `scripts/install/lib.sh`, `.env.example`.
7. **Links/Hinweise nur bei Zugang und Sichtbarkeit**: `tickets/server.js` `contactLinkFor()`/
   `notifyPortalContactOfReply()` nutzen jetzt `lib/portal-link.js` (separat testbare
   Entscheidungslogik) — Portal-Link/Hinweismail nur, wenn der Ansprechpartner Zugang hat,
   `reporter_email` zu genau diesem Kontakt gehört, UND das Ticket im Portal sichtbar ist
   (derselbe Stichtag-/`portal_visible`-Filter wie `VISIBLE_SQL`); sonst bleibt der Statuslink `/t/`.
8. Deckt sich mit Befund 2 (`origin_contact_id`); zusätzlich zeigt die Mitarbeiter-Oberfläche einen
   Portal-Kommentar jetzt mit dem Wort „über Kundenportal" (nicht nur Farbe).
9. **DSGVO-Purge**: neue Tabelle `pending_portal_purges` (customers, Migration 10) plus
   `customers/lib/portal-purge-queue.js` — ein fehlgeschlagener Portal-Purge-Versuch (Portal nicht
   erreichbar) wird vorgemerkt und vom bestehenden täglichen Aufräumlauf
   (`lib/trash.js schedulePurge`) erneut versucht. `purgeCustomerRow()` trägt beim endgültigen
   Löschen eines Kunden JEDEN seiner Kontakte in die Warteschlange ein (vorher: gar keinen Aufruf
   fürs Portal). Portal-Purge (`portal/server.js`) löscht jetzt zusätzlich `login_tokens`-Zeilen
   vollständig (statt nur `used_at` zu setzen) und die Mengenbremsen-Zähler des Kontakts
   (`rate_events` mit `bucket IN ('portal-ticket:<id>', 'portal-reply:<id>')`).
10. **Uploads Inhaltsprüfung**: `tickets/lib/attachments.js` bekommt `checkMagicBytes(buffer, ext)`
    (Signaturprüfung für PDF/PNG/JPEG/GIF/WebP, ZIP-Container für docx/xlsx/pptx/odt/ods/zip,
    OLE2-Container für doc/xls/ppt, „ohne Binärbytes" für txt/log/csv; unbekannte Endung immer
    `false`). Portal-Router (`lib/portal-internal.js`) prüft ALLE Dateien einer Anfrage, bevor
    irgendetwas in die Datenbank geschrieben wird (GANZE Anfrage ablehnen, nicht nur die einzelne
    Datei). `attachmentRow()` in `tickets/server.js` liefert `customerUploaded`/`warnBeforeOpen`;
    die Ticketakte zeigt bei `.doc/.xls/.ppt/.docm/.xlsm/.zip` von Kunden „! vom Kunden
    hochgeladen — vor dem Öffnen prüfen".
11. **Kontingente**: `portal/lib/ratelimit.js` bekommt `peekAll()` (prüft mehrere Fenster, ohne zu
    verbrauchen). Die Kontingente „neue Vorgänge"/„Antworten" werden jetzt erst gebucht (`RL.allow`),
    NACHDEM tickets die Anfrage erfolgreich angenommen hat — eine von tickets abgelehnte Eingabe
    (400) verbraucht dadurch nichts mehr, kein Zurückbuchen nötig. Der Upload-Byte-Anteil
    (`portal-upload:<Kunde>`) bleibt beim Empfang gebucht (der Speicher-/Bandbreitenverbrauch ist
    schon entstanden, unabhängig vom späteren Validierungsergebnis).
12. **`PATCH /api/attachments/:id`**: dieselbe Rechteprüfung wie beim Löschen (nur Ersteller oder
    Administrator), vorher gab es hier GAR keine Prüfung. Erfolgreiche Änderungen bekommen einen
    Verlaufseintrag (`attachment_visibility`).
13. **Regex-Steuerzeichen**: `tickets/lib/validate.js` (`line()`) und `tickets/lib/attachments.js`
    (`safeFilename()`) enthielten wörtliche Steuerzeichen (Bytes `\x00`, `\x1f`, `\x7f`) direkt im
    Quelltext statt als Escape-Sequenzen — unsichtbar in den meisten Editoren, ein Risiko für
    Encoding-/Zeilenende-Konvertierung. Jetzt `[\x00-\x1f\x7f]`, identische Semantik.

**CI**: `customers/test/portal-context-copy.test.js` läuft jetzt zusätzlich im
„Modulübergreifende Tests"-Schritt von `scripts/ci.sh` (`CI=1` gesetzt) — dort ist `tickets/`
sichtbar, ein Skip ist dort nicht mehr erlaubt (schlägt fehl statt zu überspringen, wenn die Kopie
fehlt).

Neue Umgebungsvariablen: `PORTAL_ADMIN_SECRET`, `PORTAL_NOTIFY_SECRET`, `PORTAL_INVITE_SECRET`
(je 64 Hex wie die übrigen Geheimnisse) — in `scripts/install/lib.sh` und `.env.example` ergänzt,
noch nicht in `.env` eingetragen (Orchestrator-Aufgabe).

**Offen**: externer Sicherheitsblick (Opus-Review + ZAP-Baseline) vor Freischaltung echter Kunden
bleibt bestehen. Magic-Bytes-Prüfung (Befund 10) deckt bisher nur den Portal-Upload-Pfad ab, nicht
den Mitarbeiter-Upload (`POST /api/tickets/:id/attachments`, `multer.diskStorage`) und nicht
Mail-Anhänge (`tickets/lib/mail-inbound.js`) — beide sind authentifizierte bzw. bereits gefilterte
Pfade, aber eine spätere Runde sollte sie nachziehen.
