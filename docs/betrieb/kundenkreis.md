# Kundenkreis („Rechte je Kunde") — Betrieb

Stand 2026-12-08. Ein Konto kann auf ausgewählte Kunden beschränkt werden (Einstellungen → Benutzer
bzw. Rollen → „Kundenkreis"). Gepflegt wird er in settings; jede App bekommt ihn mit der
Rechte-Auskunft (`@emha/stack-core/stack-perms`) und setzt ihn mit `@emha/stack-core/stack-scope`
durch. Superuser sehen immer alle Kunden.

## Schalter `SCOPE_ENFORCE`

Je App als Umgebungsvariable (auch für settings selbst, dort steuert er den Benachrichtigungsfilter).
Gesetzt wird er in `.env`: `SCOPE_ENFORCE=<wert>` gilt für alle Apps, `SCOPE_ENFORCE_<APP>=<wert>`
(z. B. `SCOPE_ENFORCE_DOKU=log`) übersteuert ihn für eine einzelne App. Danach die betroffenen
Container neu erstellen (`docker compose up -d`, ein `restart` liest `.env` nicht neu). Welche
Dienste den Schalter bekommen, prüft `scripts/test/scope-enforce-env.test.js`.

**settings nie lockerer als eine App.** Den Empfängerfilter für Gruppenmeldungen rechnet settings mit seinem
eigenen Schalter. Steht eine App auf `on`, settings aber auf `off` oder `log`, gehen ihre Gruppenmeldungen
ungefiltert an alle Mitglieder. Die Notbremse je App (`SCOPE_ENFORCE_<APP>`) deshalb nie für settings allein
lockern, solange andere Apps auf `on` stehen; umgekehrt (settings strenger als die App) ist unschädlich, dann
bekommen Beschränkte eher zu wenig als zu viel.

| Wert | Wirkung |
|---|---|
| `off` (Vorgabe, auch leer/`0`/`false`/`no`) | nichts ändert sich: kein Abruf, alle sehen alle Kunden, kein Empfängerfilter |
| `log` | Kreis wird gerechnet, Ablehnungen nur gemeldet (`stack-scope[<app>]: würde verweigern …` im Log), nie verweigert und nie gefiltert — auch Listen (`log-sql`) und der Empfängerfilter in settings (`log-notify`) melden nur |
| `on` (auch `1`/`true`/`yes`) | durchgesetzt: fremde Kunden antworten wie unbekannte (404), Apps ohne Filter sperren beschränkte Konten (403 mit Hinweis; in know bleibt das Handbuch lesbar, `readable` am Sperrriegel) |
| alles andere | gilt als `on`, mit lauter Meldung im Log (ein Tippfehler darf den Schutz nicht abschalten) |

## Reihenfolge beim Ausrollen

1. **settings zuerst** — erst eine settings-Version mit `scope` in `/api/internal/permissions`. Läuft
   eine App mit `log`/`on` gegen ein altes settings, fehlt das Feld → jedes Konto ohne Superuser gilt
   als „beschränkt, leer".
2. Apps mit Riegel ausrollen, Schalter zunächst `log`. Einige Tage die Meldungen `würde verweigern`
   lesen; jede Meldung für ein unbeschränktes Konto ist ein Fehler in der scope-map der App.
3. Erst dann je App `on`. Kundenkreise an Benutzern/Rollen erst danach vergeben (vorher wirken sie
   nur in Apps, die schon `on` sind).

## Wann wirkt ein Entzug?

- Kunde aus dem Kreis eines Benutzers oder einer Rolle entfernt: **bis 60 s** (Cache der App).
- Kunde aus einer **Kundengruppe** entfernt: **bis 120 s** (60 s Spiegel der Kundengruppen in
  settings + 60 s Cache der App).
- Offene Langläufer (Fernsitzung, Konsole, WebSocket/SSE) werten den Kreis beim Verbindungsaufbau
  aus; ein Entzug wirkt dort erst bei der nächsten Verbindung.
- Konto in Authentik **umbenannt**: die eigene Einstellung folgt über die Authentik-Uid (Anzeige
  „Konto umbenannt"). **Rollen hängen am Namen** — nach einer Umbenennung die Rollen unter dem neuen
  Namen vergeben, sonst gelten Rechte und Kreis der Standard-Rolle.

## Verhalten bei Ausfällen

| Lage | Folge (bei `log`/`on`; bei `off` ändert sich nichts) |
|---|---|
| Kundenstamm nicht erreichbar | Kundengruppen nach dem letzten Abgleich (auch über einen Neustart). Die Rechte-Auskunft wartet nie auf den Kundenstamm. |
| Kundenstamm länger als **24 h** weg | Kundengruppen zählen nicht mehr (nie „alle"): betroffene Konten sehen nur ihre einzeln zugewiesenen Kunden. Warnung im settings-Log und in der Oberfläche. |
| settings nicht erreichbar | jede App nutzt ihre letzte Antwort je Konto: den **Kundenkreis höchstens 1 h**, die Rechte bis 8 h. Danach bzw. ohne frühere Antwort (App neu gestartet): Kreis „beschränkt, leer", Rechte gesperrt. |
| settings-Datenbankfehler bei der Auskunft | settings antwortet 503; die App nimmt sofort ihre letzte Antwort bzw. den gesperrten Zustand. |
| settings nicht erreichbar, doku im Hintergrund (Alarm-/Automatik-Regeln, Jobs) | doku hält die Benutzerliste samt Superuser-Merkmal prozessweit (höchstens 60 s alt) und nutzt bei einem Ausfall die letzte gute Antwort: ein Superuser bleibt unbeschränkt, ein Entzug (Merkmal, Konto deaktiviert) wirkt dafür erst, wenn settings wieder antwortet. Ist der Kreis eines Regel-Verantwortlichen nicht ermittelbar, wird eine Alarm-Benachrichtigung **zurückgestellt** (Warnzeile, nächster Takt prüft neu, nichts geht verloren); ein Automatik-Lauf steht als **fehlgeschlagen** mit Grund im Verlauf. |

Folge bei `on`: Fällt settings länger aus und werden Apps neu gestartet, sehen alle Konten außer
Superusern **keine Kunden** (Apps mit Sperrriegel: 403). Superuser arbeiten weiter. Das ist gewollt
(fail-closed) und wird so sichtbar:

- **status** überwacht settings als festen Dienst („settings (Rechte, Kundenkreis)") und alarmiert
  wie bei jedem anderen Stack-Dienst.
- **Log der Apps**: jeder Zustandswechsel einmal laut (`stack-perms: KUNDENKREIS VERALTET …`,
  `RECHTE GESPERRT …`, `KEIN Dienst-Schlüssel … SCOPE_ENFORCE=on …`) und „wieder erreichbar".
- **`/healthz`** von customers, status und go (andere Apps können `healthLine()` aus
  `@emha/stack-core/stack-perms` genauso einbinden) antwortet weiter **200**, aber mit
  `ok (kundenkreis: veraltet, seit 63 min; SCOPE_ENFORCE=on: …)` statt `ok`. Das steht im Health-Log von
  Docker (`docker inspect --format '{{json .State.Health}}' <container>`). Bewusst kein 503: ein
  Neustart würde die letzten Antworten verwerfen und nichts bessern.

| Zustand (`scopeHealth().state`) | Bedeutung |
|---|---|
| `ok` | settings antwortet |
| `gestoert` | settings antwortet nicht, letzte Kreise gelten noch (< 1 h) |
| `veraltet` | ≥ 1 h ohne Antwort: Kreis aller Nicht-Superuser leer |
| `gesperrt` | seit dem Start der App nie eine Antwort: Rechte gesperrt, Kreis leer |
| `kein-secret` | kein Dienstschlüssel für settings: Kreis leer, sobald `log`/`on` (auch außerhalb der Produktion — `on` wirkt nie still nicht) |

## Notbremse

Sperrt der Kundenkreis fälschlich (falsche scope-map, settings-Ausfall, kaputte Zuweisung):

1. Betroffene App auf `SCOPE_ENFORCE=log` (nicht `off` — so bleibt sichtbar, was verweigert würde)
   und den Container neu erstellen (`docker compose up -d <app>`); wirkt sofort.
2. Bei einem settings-Ausfall: settings wieder starten; die Apps holen innerhalb von 60 s neue
   Antworten.
3. Notfalls als Superuser arbeiten (immer unbeschränkt).

Danach Ursache klären und den Schalter zurück auf `on`.

## Benachrichtigungen an Gruppen

`POST /api/internal/notify` in settings filtert Empfänger, die über eine **Gruppe** kommen (einzeln
genannte Benutzer hat die App selbst gewählt und bleiben), sobald der Schalter von settings auf `on` steht
(bei `log` wird gerechnet und je Empfänger `stack-scope[settings]: würde verweigern (log-notify) …` gemeldet,
aber niemand herausgefiltert):

- mit `customerId` (zentrale Kennung des Kundenstamms): nur Mitglieder mit diesem Kunden im Kreis,
  Unbeschränkte und Superuser;
- ohne `customerId`: nur Unbeschränkte und Superuser — eine Sammelmeldung (Fristen-Übersicht,
  Monatsbericht, Alarm) kann Kunden nennen, ohne einen zu tragen;
- ohne `customerId` mit `noCustomer: true`: alle Mitglieder. Die App versichert damit, dass Betreff und
  Text keinen Kunden nennen (mit `customerName` gilt das nie).

Im Protokoll der Antwort stehen Herausgefilterte unter `skipped` mit `reason: "kundenkreis"`. status
schickt bei Alarmen eines Kunden-Monitors die zentrale Kennung mit.

**Glocke (Posteingang):** settings reicht die `customerId` der Meldung (sonst ausdrücklich `null`) an den
Posteingang im Kundenstamm weiter (Spalten `customer_id` und `scoped` in `inbox_items`). Beim Lesen sehen
beschränkte Konten bei `on` nur Meldungen ohne Kunden oder zu Kunden im Kreis. Das gilt auch, wenn der
Kreis erst später kleiner wird. Meldungen aus der Zeit vor diesem Vertrag (`scoped = 0`) sind für sie
unsichtbar und verfallen nach 90 Tagen. „Als gelesen markieren“ trifft nur sichtbare Meldungen; unsichtbare
bleiben ungelesen und erscheinen nach einer Erweiterung des Kreises als neu. Bei `log` wird nicht gefiltert, sondern
`stack-scope[customers]: würde verweigern (log-sql) GET /api/console/inbox …` gemeldet. customers und
settings gehören in dasselbe Ausrollen: ein neuer Kundenstamm mit altem settings blendet beschränkten
Konten bei `on` alle neuen Meldungen aus.

## Sperrseite der Apps ohne Kundenfilter

emergency, go, know, labels, lookup, runbooks, share und speak haben keinen Kundenfilter. Für beschränkte
Konten antwortet dort bei `on` jede `/api`-Abfrage mit 403 (`scopeLock` in `packages/stack-core/stack-scope.js`).
Damit die App nicht aussieht wie kaputt, greifen drei Teile ineinander:

1. Der Riegel setzt an jede Antwort an ein gesperrtes Konto den Kopf `X-Scope-Locked` (auch an lesbar
   gebliebene Pfade wie das Handbuch): `1` = das Konto ist auf Kunden beschränkt, `unknown` = die Rechte
   waren gerade nicht prüfbar (Auskunft gescheitert, veraltet oder ohne gültigen Kreis; dann ist die App für
   alle außer Administratoren zu, und der 403 trägt `scopeUnknown: true` mit eigenem Text). Die 403-Antwort
   auf `GET /api/me` nennt zusätzlich Name und Adresse des Kontos selbst, damit das Kontomenü nicht
   „Unbekannt“ zeigt.
2. `shared/account-menu.js` liest den Kopf an seiner Abfrage von `/api/me`, setzt `data-scope-locked` am
   `<html>` (leer bzw. `unknown`) und meldet `stack:scope-locked`. Die Abfrage läuft mit
   `cache: "no-store"`: know beantwortet `/api/me` mit 200 und ETag, und aus dem HTTP-Cache käme nach einem
   304 der alte Kopf zurück, sodass ein entsperrtes Konto weiter die Sperrseite sähe.
3. `shared/app-shell.js` versteckt das `<main>` der App und zeigt an seiner Stelle die Sperrseite
   (`#scope-lock`: Überschrift mit dem Namen der App, Erklärung, „Zur Übersicht“, „Handbuch öffnen“; bei
   `unknown` ein eigener Text mit „Erneut versuchen“). Kopfzeile, Navigation und Kontomenü bleiben.

Eine Seite, die trotz Sperre lesbar bleibt, schaltet die Sperrseite mit `<html data-scope-lock="off">` ab
(bisher nur `know/public/handbuch.html`). Bei `off` und `log` gibt es weder Kopf noch Sperrseite. Den
Vertrag prüft `scripts/test/scope-lock-page.test.js`.

## Kalender-Abo (tickets)

Konten mit Kundenkreis dürfen ihren eigenen Abo-Link für Outlook anlegen, erneuern und widerrufen
(`/api/ical/feed` ist in `tickets/lib/scope-map.js` „persönlich“: kein Parameter nennt ein anderes Konto).
Der Feed (`/api/public/ical/…`) enthält nur Termine, die dem Besitzer zugewiesen sind und zu Kunden in seinem
Kreis gehören; der Kreis wird bei jedem Abruf bestimmt (über den Zwischenspeicher der App, also höchstens
60 s alt). Bei `SCOPE_ENFORCE=on` gilt zusätzlich:

| Lage | Antwort des Feeds |
|---|---|
| Konto gelöscht oder deaktiviert | 404 |
| Der Benutzername wurde neu vergeben (Kennung des Links weicht von der heutigen ab, „ersetzt“) | 404 wie bei einem unbekannten Link; der tote Link wird aus `ical_feeds` entfernt |
| Konto nicht prüfbar, Rechteauskunft fehlt oder ist ungültig (`scopeFallback`), Kennung des Kontos nicht prüfbar | 200 mit leerem Kalender (nie voll) |
| Altlink ohne Kennung (vor Migration `202612081300_ical_feed_owner_uid` angelegt) | 200 mit **einem** Hinweis-Termin „Kalender-Abo bitte neu erzeugen“, sonst leer — für jedes Konto, auch unbeschränkte |
| Kreis wird kleiner oder das Konto nachträglich beschränkt | der nächste Abruf folgt dem neuen Kreis |

Bei `log` bleibt der Feed ungefiltert und das Log meldet `stack-scope[tickets]: würde verweigern …`; bei `off` ändert
sich nichts (auch ein deaktiviertes Konto behält seinen Feed, Altlinks liefern wie bisher).

**Bindung an die Authentik-Kennung** (Migration `202612081300_ical_feed_owner_uid`, `ical_feeds.owner_uid`, nullable):
Anlegen und Erneuern speichern die Kennung aus `X-Authentik-Uid`. Bekommt eine neue Person einen alten Benutzernamen,
ist der alte Link ungültig (404), und `GET /api/ical/feed` zeigt der neuen Person ihn nicht als „vorhanden“.
**Beim Einschalten von `on` müssen alle bestehenden Abonnenten den Link einmal neu erzeugen** (auch Unbeschränkte)
und den Kalender neu abonnieren: Altlinks ohne Kennung liefern bei `on` nur den Hinweis-Termin; gebunden wird
ausschließlich durch „Neuen Link erzeugen“ des Besitzers in dessen Sitzung (ein Binden beim ersten Abruf würde den Fall
nicht lösen, in dem der Name schon vor dem ersten Abruf neu vergeben wurde). Der Dialog warnt dann mit „!“. Vor dem
Einschalten die Abonnenten kurz ankündigen. Bei `off` und `log` ändert sich nichts außer einer Meldung
(`würde verweigern (konto-replaced)` bzw. `link-ohne-kennung`). Termine, die das Konto nur angelegt hat (zugewiesen an
jemand anderen), standen nie im Feed.

## Bereitschaftspläne (doku)

Bereitschaft gilt für alle Kunden, deshalb nimmt ein Plan keine Konten mit beschränktem Kundenkreis auf
(`doku/lib/oncall-scope.js`, nur bei `on`):

- **Speichern** lehnt ab (400, nennt die Personen), bevor etwas geschrieben wird. Ein Eintrag gilt nur bei
  **eindeutiger Zuordnung** als beschränkt: Anmeldename oder exakt gleiche Mail, und genau ein Konto im
  settings-Verzeichnis passt. Gleicht nur der Anzeigename (frei wählbar) oder eine Mail, die mehrere Konten tragen,
  einem beschränkten Konto, wird der Eintrag weder abgelehnt noch übersprungen; der Plan zeigt „? Zuordnung
  unsicher“ (Plan-Warnung `uncertain`, Zeilenhinweis im Editor). **Bekannte Grenze:** Einträge nur mit privater
  Mail, Spitznamen oder Rufnummer lassen sich keinem Konto zuordnen und werden nicht erkannt; im Plan gehört der
  Anmeldename oder die Firmenmail hinein. Ist settings nicht erreichbar, werden neue Personen mit Name oder Mail
  abgelehnt (503; Bestandspersonen bleiben änderbar; reine Rufnummern sind nie „nicht prüfbar“).
- **Randfall: ein Konto wird erst nach dem Speichern beschränkt.** Der Eintrag bleibt im Plan, die Eskalation
  überspringt ihn (die Stufe gilt als unbesetzt, der Rückfall-Empfänger greift wie sonst; das Protokoll der Stufe
  trägt den Zusatz „übersprungen (beschränktes Konto)“), Editor und Planansicht markieren ihn mit „! beschränkt,
  wird nicht alarmiert“. Der stündliche Takt und die Eskalation melden das mit dem Ereignis
  `doku.oncall_restricted` an die Gruppen `admins` und `tool-doku` (settings nimmt nur Unbeschränkte), je Plan und
  Konto höchstens einmal am Berliner Tag (Tabelle `rmm_oncall_restricted_notices`, Migration
  `202612081203_oncall_restricted_notices`). **Ist der Kundenkreis wegen eines settings-Ausfalls nicht ermittelbar**,
  stellt die Eskalation die Stufe höchstens 5 Minuten nach ihrer Fälligkeit zurück (`HOLD_MAX_MS`, nicht ab dem Start von
  doku; der nächste Takt prüft neu). Danach bekommt nur der Rückfall-Empfänger die Meldung (ohne Rückfall gilt die
  Stufe als unbesetzt und die nächste folgt), ohne dessen Kreis zu prüfen; Protokoll und Audit vermerken „Kundenkreis
  nicht prüfbar“. Ein Alarm bleibt so nie stumm.
- Bei `off` und `log` wird nichts abgelehnt, markiert oder übersprungen.

## Ausscheiden: Regeln übergeben, verwaiste Regeln (doku)

Alarm- und Automatik-Regeln laufen im Namen ihres Verantwortlichen (siehe „Verhalten bei Ausfällen“). Beim
Ausscheiden eines Kontos (`#/verwaltung/ausscheiden`, nur Administratoren):

- `GET /api/offboarding/person` liefert zusätzlich `responsible` (Regeln in Verantwortung), `responsible_check`
  (`ok`, `unknown-account` oder `unavailable`) und `completed`. Eine Regel zählt, wenn ihre Uid **oder** ihr
  gespeicherter Name bzw. ihre Mail (auch bei gesetzter Uid), bei Altregeln der Anleger auf das Konto zeigt. Verantwortlicher
  bei einer Übergabe ist der Anmeldename, nicht die Mail. „zuletzt abgeschlossen“ wird über den Vermerk
  `[konto:<anmeldename>]` im Protokolltext gefunden, nicht über den Anzeigenamen; ältere Abschlüsse ohne Vermerk
  (noch nie live) erscheinen nicht.
- `POST /api/offboarding/responsible` übergibt (`transfer`) oder löscht (`delete`), einzeln oder alle. Das Ziel
  muss aktiv und eindeutig im Verzeichnis stehen (sonst 400; settings aus: 503). Ist das Ziel beschränkt, geht eine
  Regel für einen Kunden nur, wenn der Kunde im Kreis des Ziels liegt, eine Regel für alle Kunden nur an
  Unbeschränkte; trifft das auf eine ausgewählte Regel nicht zu, wird nichts geschrieben (400 mit Liste). Löschen
  bricht eine wartende Bedenkzeit der Automatik ab. Eine **eingeschaltete Automatik-Regel wird bei der Übergabe
  ausgeschaltet** (Antwort `disabled`); die Aktionsrechte des Übernehmenden prüft der bestehende Weg beim Einschalten
  durch ihn. Alarmregeln bleiben an. Übergabe und Löschen laufen in einer Transaktion unter einer Sperre je Person
  (`pg_advisory_xact_lock`); hat sich eine Regel zwischenzeitlich geändert (anderer Kunde oder Verantwortlicher),
  antwortet 409 und nichts wird geschrieben. Je Regel steht `responsible-transferred` bzw. `responsible-deleted` im
  Änderungsverlauf.
- `POST /api/offboarding/complete` antwortet 409 mit der Liste, solange eine Regel offen ist, und **503 „nicht
  prüfbar“**, wenn die Person nicht (mehr) im Verzeichnis steht oder settings nicht erreichbar ist (kein Protokolleintrag);
  sonst steht `offboarding-complete` im Verlauf (Prüfung und Eintrag unter derselben Sperre). Das ist die einzige
  Stelle, an der „erst übergeben“ erzwungen wird. **Reihenfolge:** erst übergeben und abschließen, dann das Konto
  in settings deaktivieren (ein deaktiviertes Konto steht noch im Verzeichnis) und erst zuletzt löschen. Die Oberfläche
  zeigt „nicht prüfbar“ statt „keine Regel mehr“; der Hinweis in Einstellungen → Benutzer nennt die Reihenfolge.
- **Verwaiste Regeln** (Verantwortlicher gibt es nicht mehr oder ist nicht eindeutig) laufen bei `on` nicht mehr
  und stehen in den Listen mit „! verwaist, läuft nicht“. Firmenregeln ohne Verantwortlichen sind nie verwaist.
  `POST /api/rmm/notification-rules/:id/adopt` und `POST /api/rmm/automation/rules/:id/adopt` („Übernehmen“) machen
  den Aufrufer zum Verantwortlichen: nur Unbeschränkte (`can_adopt`), 409 wenn die Regel nicht verwaist ist,
  503 wenn das Verzeichnis nicht prüfbar ist; bei Automatik-Regeln gelten dieselben Rechte wie beim Anlegen
  bzw. Einschalten. Verlauf: `responsible-adopted` bzw. `automation-rule-adopted`.

## Namens-Orakel und Zusammenführen

- **Kunden umbenennen oder anlegen (doku).** Ein Treffer „der Name gehört schon einem Kunden“ verriet Beschränkten
  Kunden außerhalb ihres Kreises. Konten mit Kundenkreis bekommen deshalb bei einem Namenskonflikt nur
  „Der Name ist nicht verfügbar.“ (409, ohne `existing`). Dazu sind Umbenennungen und Anlagen je Konto auf **10 je
  Stunde** begrenzt (429; Notizänderungen zählen nicht; Zähler im Arbeitsspeicher des Prozesses, ein Neustart setzt ihn
  zurück). Unbeschränkte und Superuser sind unverändert. Ganz geschlossen ist die Auskunft nicht (Erfolg gegen
  „nicht verfügbar“); das ginge nur, wenn Beschränkte weder umbenennen noch anlegen dürften, eine Rechtsfrage.
- **Verlauf nach dem Zusammenführen (customers).** Wurde ein Kunde außerhalb des Kreises eines Kontos in einen Kunden
  in seinem Kreis zusammengeführt, ersetzt `hideForeignSources` (`customers/lib/merge.js`) in der Antwort Name und
  Nummer der Quelle durch „ein anderer Kunde“: im Protokoll („Ein anderer Kunde hierher zusammengeführt“), in der
  Vorgeschichte der Quelle und im Notizkopf („Aus einem zusammengeführten Kunden:“); die Abweichungen der Abrechnung
  der Quelle entfallen, die Protokollsuche findet die Quelle nicht über ihren Namen. Gespeichert bleibt alles
  unverändert; Quellen im Kreis, Unbeschränkte, Superuser, `off` und `log` sehen den Klartext.
  **Vorgeschichte der Quelle (seit 2026-12-08, Migration `202612081500_changes_origin`):** beim Zusammenführen merkt
  sich jeder mitgewanderte Protokolleintrag, in wessen Akte er entstand (`changes.origin_customer_id`, bei einer Kette
  die erste Herkunft). Einträge aus der Akte einer Quelle außerhalb des Kreises entfallen für beschränkte Konten ganz,
  in der Akte, im Protokoll der Akte und im Gesamtprotokoll (`GET /api/changes`). Grund: ersetzt wurde nur der letzte
  Name der Quelle, frühere Namen standen weiter in „Kunde angelegt: …“ und in den Umbenennungen. Quellen zählen über
  die ganze Kette (H in I, I ins Ziel). Zusammenführungen vor dieser Migration tragen keine Herkunft; für sie bleibt
  es beim Ersetzen des letzten Namens. Die Notizinhalte der Quelle bleiben sichtbar, weil sie nach der
  Zusammenführung zum Ziel gehören.

## Notbremse je App: `SCOPE_ENFORCE_STATUS`

status schickt die Kundenkennung (`customerId`) einer Meldung nur mit, wenn sein eigener Schalter nicht `off` ist.
Steht nur status auf `off` und settings auf `on`, kommen Monitor-Meldungen ohne Kundenkennung an und erreichen
beschränkte Mitglieder von `tool-status` auch für ihre eigenen Kunden nicht. `SCOPE_ENFORCE_STATUS` deshalb nur
zusammen mit dem globalen Schalter ziehen (und besser auf `log` als auf `off`).

## Fernsteuerung für beschränkte Konten (`SCOPE_REMOTE`)

Nur doku liest den Schalter `SCOPE_REMOTE` (`off`/`on`, Vorgabe und leer: `off`; in `.env` und `docker-compose.yml`).

**Stand 2026-12-08: der Schalter bleibt `off`.** Bei `off` ist die Fernsteuerung für Konten mit Kundenkreis gesperrt wie
bisher: der Knopf am Gerät ist grau und nennt den Grund, die Adresse der Fernsteuerung antwortet mit 403. Für
unbeschränkte Konten ändert der Schalter nichts.

### Was `on` bewirkt

Ein beschränktes Konto bekommt keine Sitzung in MeshCentral, sondern eine **Gerätefreigabe**: genau ein Gerät, genau ein
Modus (Bildschirm, Konsole oder Dateien), gültig bis zum Ende des Rechts (`REMOTE_GRANT_MINUTES`, Vorgabe 120 Minuten).
Danach startet die Person die Fernsteuerung am Gerät neu.

- doku legt je Person einen gesperrten Freigabe-Benutzer `s-…` in MeshCentral an, neben dem Technikerbenutzer `t-…`. Er
  bekommt Links nur auf Geräte im Kundenkreis und wird wie `t-…` beim Ausscheiden und nach 30 Tagen ohne Nutzung gelöscht.
- Die Schranke (`GET /api/remote/gate`) lässt für beschränkte Konten nur die Freigabeseite mit der eigenen, gültigen
  Freigabe und die Dateien dieser Seite durch. Die Oberfläche von MeshCentral und die Anmeldung dort bleiben zu (403).
- Ein Gerät außerhalb des Kundenkreises antwortet wie ein unbekanntes (404).
- Entzug: nach einer Kundenzusammenführung sofort; nach einer Änderung des Kundenkreises in settings oder wenn ein Gerät
  den Kunden wechselt binnen etwa zwei Minuten; mit dem Ablauf des Rechts trennt MeshCentral selbst. Wird `SCOPE_REMOTE`
  wieder `off`, enden alle Freigaben binnen einer Minute.
- Sitzungen beschränkter Konten enden hart mit dem Recht; bei unbeschränkten bleibt es wie bisher.

### Bevor der Schalter auf `on` darf

Die Befunde der drei Reviews vom 2026-12-08 sind behoben und nachgeprüft. Es fehlt die **Probe mit einem echten
Windows-Gerät** auf dem Dev-Server. Sie muss zeigen:

1. Nur der erteilte Modus geht (Bildschirm, Konsole oder Dateien); ein zweites Konto kann die Freigabe nicht öffnen.
2. Die Oberfläche von MeshCentral und die Anmeldung dort antworten einem beschränkten Konto mit 403.
3. Eine Abfrage an `meshrelay.ashx` mit Tunnel-Parametern (`tcpport`, `udpport`) bekommt 403.
4. Der Datei-Abruf `devicefile.ashx` ohne Anmeldung endet an der Anmeldeseite.
5. Nach Verengen des Kundenkreises, nach Umbuchen des Geräts und nach `off` ist die Verbindung in der genannten Frist
   getrennt.
6. Im Zugriffsprotokoll des Hosts der Fernsteuerung steht keine Freigabe-Kennung im Klartext.

### Was seit dem 2026-12-08 für alle Konten gilt (auch bei `SCOPE_REMOTE=off`)

- **Tunnel gesperrt:** Abfragen an `meshrelay.ashx` mit `tcpport` oder `udpport` in der Adresse beantwortet Caddy mit
  403. MeshCentral Router mit Portweiterleitung in der Adresse funktioniert deshalb nicht mehr.
- **Datei-Abruf hinter der Anmeldung:** `devicefile.ashx` ist ohne Anmeldung nur noch für den WebSocket-Aufbau des Agenten
  erreichbar. Der Download im Browser braucht die SSO-Anmeldung und das Recht zur Fernsteuerung.
- **Adresse des Aufrufers:** Caddy entfernt am Host der Fernsteuerung jeden vom Client gesendeten Kopf, aus dem MeshCentral
  die Adresse lesen würde. Das Zugriffsprotokoll dieses Hosts schwärzt Kennungen in der Adresse.
- **Login-Token** sind in MeshCentral abgeschaltet (`passwordRequirements.loginTokens` in `remote/emha-init.sh`). Die
  Anmeldung aus doku heraus ist davon nicht berührt. Nach einer Änderung an dieser Datei den Container `remote` neu
  erstellen.

### Technikerbenutzer beschränkter Konten (`SCOPE_ENFORCE=on`, unabhängig von `SCOPE_REMOTE`)

Wird ein Konto auf Kunden beschränkt, löscht doku seinen MeshCentral-Technikerbenutzer `t-…` und trennt dabei **einmal**
die Geräte, auf denen dieses Konto in den letzten 48 Stunden gearbeitet hat. Das trifft dort auch Sitzungen anderer
Techniker. Frist: etwa drei Minuten. Der Benutzer entsteht neu, sobald das Konto wieder unbeschränkt eine Sitzung startet.

- Gelöscht wird nur, wenn settings das Konto zweimal hintereinander vollständig und frisch als beschränkt meldet. Bei
  einer Störung von settings, bei einer Teilantwort und im ersten Lauf nach dem Start von doku wird nichts gelöscht.
- Scheitert das Löschen in MeshCentral, steht nach fünf Versuchen „nicht abgleichbar“ im Verlauf; dann den Benutzer in
  MeshCentral von Hand löschen.
- Meldet ein Gerät das Trennen nicht als ausgeführt, wiederholt doku es höchstens dreimal im Abstand von einer Stunde.
  Danach steht „Sitzung nicht trennbar“ mit dem Gerät im Verlauf; die Fernsteuerung dort von Hand beenden.
- Superuser sollten in der Gruppe `admins` sein. Sonst ordnet doku sie im Hintergrund nach der letzten Entscheidung der
  Schranke ein; hat ein solches Konto die Oberfläche von MeshCentral schon offen, wird es nicht neu geprüft.

### Störung und Rückfall

- Ist der Kundenkreis länger als fünf Minuten nicht prüfbar (settings nicht erreichbar), löscht doku die Freigaben
  beschränkter Konten und trennt sie. Im Verlauf steht „Kundenkreis nicht prüfbar“.
- Scheitert das Löschen einer Freigabe, wiederholt doku es jede Minute; beim fünften Fehlversuch steht „nicht
  abgleichbar“ im Verlauf.
- Rückfall: vor dem Zurückrollen auf einen Stand vor dem 2026-12-08 zuerst `SCOPE_REMOTE=off` setzen und eine Minute
  warten, damit doku alle Freigaben löscht. Der ältere Stand kennt sie nicht und räumt sie nicht ab.
