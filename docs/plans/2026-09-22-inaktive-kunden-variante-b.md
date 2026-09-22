# Kunden im zentralen Papierkorb in den Variante-B-Apps (know, go, lookup, labels) — 2026-09-22

Offener Punkt aus der Kundenstamm-Runde (`docs/superpowers/specs/2026-09-21-kundenstamm-design.md`):
Die Variante-B-Apps blendeten Datensätze gelöschter Kunden nur im Auswahlfeld aus. Jetzt gilt dieselbe
Regel wie in den Variante-A-Apps tickets/status (`tickets/lib/visibility.js`).

Branch `feat/uebersicht-customers-know` (nach `git merge fix/offene-punkte`).

## Regel
- **Papierkorb** = `deletedAt` im Kundenstamm gesetzt (auch nach dem endgültigen Löschen), **und
  nicht zusammengeführt**. Eine Zusammenführung setzt bei der Quelle `mergedInto` UND `deletedAt`
  (`customers/lib/merge.js`). Deshalb wird jede Kennung über `mergedInto` bis zum Endkunden
  aufgelöst (`trashedIdsOf()`, in allen vier Proxys gleich):
  - Die Quelle eines aktiven Ziels wird nie ausgeblendet.
  - Liegt das Ziel im Papierkorb, verschwindet auch die Quelle.
- **Betroffen** sind nur Datensätze mit `customer_central_id`/`customerCentralId`. Freitext-Kunden
  ohne Kennung bleiben sichtbar, weil ein Name allein keine sichere Zuordnung ist.
- **Listen, Kennzahlen, Suchen, Hintergrundjobs:** Die Datensätze fehlen. Sie bleiben gespeichert
  und kommen zurück, sobald der Kunde wiederhergestellt ist.
- **Direktaufruf per Kennung:** 404 `{ error: "Kunde im Papierkorb" }`, also ein Hinweis statt Daten.
- **Öffentliche Pfade:** 404 mit Hinweis; go erfasst dabei keinen Treffer.
- **Quelle der Kennungen** ist der bestehende Server-Proxy `GET /api/internal/customers?since=0`.
  - `trashedIds()` teilt den Abruf und den 60-s-Cache mit `list()`; gleichzeitige Aufrufe teilen
    einen laufenden Abruf.
  - Nach Ablauf des Caches kommt sofort der letzte bekannte Stand, die Erneuerung läuft im
    Hintergrund.
  - Scheitert ein Abruf, **bleibt der letzte bekannte Stand**. Eine leere Menge (nichts
    ausblenden) gibt es nur, wenn noch nie erfolgreich geladen wurde.
  - Nach einem Fehlschlag wird 60 s nicht erneut gefragt.
  - `AbortSignal.timeout` begrenzt die ganze Antwort einschließlich Body.

## know (`129938a`, `c98c1ec`)
- Neue Datei `lib/customerTrash.js` mit `trashFilterClause()` (SQL `customer_central_id IS NULL OR
  NOT (… = ANY($n::text[]))`), `isTrashedRow()` und `withoutTrashed()`.
- **Gefiltert:** `/api/entries` (Liste und Suche), `/api/tags` (Zähler der Tag-Wolke),
  `/api/entries/lookup`, Ähnliche Einträge, Verknüpfungen im Detail, Assistent (Kandidaten,
  Fallback und verlinkter Kontext), Prüfung fällig, Kritisches Feedback, `/api/export.csv`,
  `/api/internal/search`, `/api/internal/console-search` und `/api/internal/attention`.
- **404 „Kunde im Papierkorb":** `/api/entries/:id`, `/similar`, `/pdf`, Anhang-Download und der
  öffentliche Freigabe-Link `/share/:token` (HTML-Seite mit Hinweis, Anhänge ebenfalls).
- **Oberfläche:** Das Detail-Overlay zeigt jetzt bei jeder Fehlerantwort einen Hinweis statt einer
  leeren Karte („Kunde im Papierkorb … wird er wiederhergestellt, ist der Eintrag wieder sichtbar").
- **Tests:** `test/customerTrash.test.js` (7). know gesamt 140 grün, 2 übersprungen wie vorher.

## go (`bdae109`)
- Neue Datei `lib/customer-trash.js` mit `trashClause()`, `hitsTrashClause()` (Treffer über
  `carrier_type/carrier_id` gegen alle fünf Trägertabellen), `guardRow()` und `withoutTrashed()`.
- **Eine gemeinsame Proxy-Instanz** `sharedCustomersProxy()` ersetzt die zwei getrennten Instanzen
  in `routes/admin.js` und `routes/internal.js`.
- **Öffentliche Pfade** (Kurzlink, Pixel, Bild, Datei, Beacon) liegen auf dem heißen Weg. Deshalb
  liefert `trashedIds()` nach Ablauf des Caches sofort den alten Stand und erneuert im Hintergrund.
  Nur der allererste Abruf wartet.
- **Gefiltert:**
  - Listen: Kampagnen, Links, Pixel, Bilder, Dateien, Websites, Mailings.
  - Träger in der Kampagnen-Detailansicht.
  - Statistik: `buildHitWhere({ trashed })` für Übersicht, Top-Träger, `/api/hits`, Treffer-CSV,
    Live-Ansicht, Besucher-Treffer.
  - Console-Suche und Attention.
- **404 „Kunde im Papierkorb":**
  - Detail aller Träger und Kampagnen, Mailing-Detail, Vorschau und ZIP-Export,
    Trägerstatistik und Treffer-Detail.
  - Öffentlich: Kurzlink und Datei liefern die Seite „Nicht verfügbar – Kunde im Papierkorb".
    Pixel und Bild liefern 404 mit leerem PNG, damit das Mailprogramm kein kaputtes Bild zeigt.
    Der Website-Beacon liefert 404 JSON. In keinem Fall wird ein Treffer geschrieben.
- **Tests:** `test/unit/customer-trash.test.js` (6). go-Unit gesamt 58 grün.

## lookup (`051fc46`, `c98c1ec`)
- `GET /api/watchlist` filtert die Einträge.
- „Prüfen" und „Digest" per Kennung antworten mit 404.
- Die stündliche SSL/Domain-Prüfung und der Wochen-Digest überspringen die Einträge
  (`runRefreshPass({ skip })`); sie bleiben unverändert in `watchlist.json`.
- **Tests:** `test/customer-trash.test.js` (4) und die Verdrahtung in `server-wiring.test.js`
  (angepasst und erweitert). lookup 107 grün.
- **Nicht von mir:** `domain-expiry.test.js` „parses legacy DD-Mon-YYYY format" schlägt lokal nur
  unter Europe/Berlin fehl. Unter `TZ=UTC` (Container und CI) ist es grün; der Fehler bestand schon
  vorher.

## labels (`b511e92`, `c98c1ec`)
- Die Vorlagenliste filtert.
- Laden, Duplizieren und Exportieren einer Vorlage antworten mit 404.
- **Tests:** `tests/customer-trash.test.js` (2). labels 106 grün.

## Review-Nachbesserung (nach dem Merge von fix/offene-punkte)
- **P1:** Zusammengeführte Kunden galten als Papierkorb. Behoben mit `trashedIdsOf()` (siehe
  Regel), Tests mit `{ id: "A", deletedAt, mergedInto: "B" }` in allen vier Apps.
- **P2a/P2b:** Der letzte bekannte Stand bleibt bei Fehlschlag erhalten. know, lookup und labels
  haben jetzt wie go Stale-while-revalidate, ein gemeinsames `pending` und einen Timeout, der auch
  den Body abdeckt.
- **P3:**
  - go: Empfängerliste, Empfängerdetail und Empfänger-Import eines Mailings prüfen den Papierkorb.
  - labels: Beim Erzeugen (PDF/Export) mit einer Vorlage im Papierkorb kommt 404
    „Kunde im Papierkorb" statt einer Ausgabe mit deren Logo.

## Nicht umgesetzt / Hinweise
- Der angezeigte Kundenname einer zusammengeführten Quelle bleibt der Namensschnappschuss des
  Datensatzes. Er wird nicht auf den Zielkunden umgeschrieben; der Filter per central_id bleibt die
  alte Kennung.
- Datensätze mit **Freitext-Kunde ohne central_id** werden nicht ausgeblendet (siehe Regel).
- **go:** Folgeaufrufe auf einen schon erfassten Treffer (`/api/hits/:token/client|gps`,
  Engagement, Conversions) prüfen den Papierkorb nicht. Sie setzen einen Treffer voraus, und den
  gibt es für Träger im Papierkorb nicht mehr.
- **Löschen und Archivieren** bleiben auch für Papierkorb-Datensätze erlaubt; der Aufrufer
  bekommt sie ohnehin nicht mehr zu sehen.
- **Frist bis zum Ausblenden:** Nach dem Löschen im Kundenstamm dauert es bis zu 60 s (Cache).
- Keine Browserprüfung: Für know und go fehlt lokal Postgres. Die Oberflächenänderung
  beschränkt sich auf den Hinweis im know-Detail.
- Nichts gepusht, nichts deployt.
