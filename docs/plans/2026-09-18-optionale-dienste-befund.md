# Verhalten ohne optionale Schlüssel (Befund, 2026-09-18)

Untersuchung im Rahmen der Installer-Runde (`docs/superpowers/specs/2026-09-18-installer-design.md`,
Abschnitt 5): startet der Stack sauber, und was sieht der Nutzer beim ersten Aufruf einer
KI-/Sprach-/Mail-Funktion, wenn `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`,
`AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION`, `STATUS_SMTP_*`, `SHARE_SMTP_*` beim frischen `install.sh`
absichtlich leer bleiben (Installer-Design Abschnitt 1, Schritt 2).

## Kernbefund zum SDK-Konstruktor

`new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })` mit leerem/fehlendem Key **wirft nicht**
beim Start — geprüft anhand des tatsächlichen SDK-Quelltexts (`@anthropic-ai/sdk@0.32.1`, wie in
`know/package.json`/`doku/package.json` gepinnt): Der Konstruktor selbst enthält keine Prüfung auf
einen fehlenden Key. Erst der erste tatsächliche Aufruf (`anthropic.messages.create(...)`) wirft
über `validateHeaders()` synchron `Error("Could not resolve authentication method. Expected either
apiKey or authToken to be set. …")` — ein technischer, nicht ins Deutsche übersetzter Fehlertext ohne
jeden Bezug zur eigentlichen Ursache. know und doku starten also **beide ohne Crash**; das
Original-Risiko aus der Aufgabenstellung („wirft der SDK-Konstruktor ohne Key?“) bestätigt sich nicht
für diese SDK-Version — das eigentliche Problem lag ausschließlich in der Fehlermeldung beim ersten
Funktionsaufruf.

## Tabelle: Zustand je App

| App | Schlüssel | Prozessstart | Vorher: erster Aufruf | Jetzt (nach Fix) |
|---|---|---|---|---|
| know | `ANTHROPIC_API_KEY` | startet, kein Crash (SDK-Konstruktor wirft nicht) | 500 „KI-Strukturierung fehlgeschlagen“ / „Assistent fehlgeschlagen“ / „Import fehlgeschlagen“ — nicht von einem echten Bug zu unterscheiden | **503** „Funktion nicht konfiguriert (ANTHROPIC_API_KEY fehlt)“, noch bevor die Anthropic-API überhaupt angefragt wird |
| doku | `ANTHROPIC_API_KEY` | startet, kein Crash | 500 „Der Assistent konnte die Anfrage gerade nicht verarbeiten.“ | **503** „Funktion nicht konfiguriert (ANTHROPIC_API_KEY fehlt)“ |
| speak | `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION` | startet, kein Crash (Key wird erst in `synthesizeAzure()` gelesen) | bereits korrekt: `synth.js:36-40` wirft `Error("Azure Speech ist auf diesem Server nicht konfiguriert (Key/Region fehlen).")` mit `err.code = "NO_API_KEY"`; `server.js:240-248` mappt das auf **400** + Klartextmeldung | unverändert — bereits sauber, kein Fix nötig |
| speak | `ELEVENLABS_API_KEY` | startet, kein Crash | bereits korrekt: `synth.js:75-80` wirft `Error("ElevenLabs ist auf diesem Server nicht konfiguriert (kein API-Key hinterlegt).")`, `err.code = "NO_API_KEY"` → **400** | unverändert — bereits sauber, kein Fix nötig |
| status | `STATUS_SMTP_*` | startet, kein Crash (`smtpConfig()` gibt `null` zurück statt zu werfen) | bereits korrekt: `/api/alerts/email-available` meldet `false`, UI kann den Kanal „E-Mail“ ausblenden; ein Versuch, ihn trotzdem anzulegen, scheitert an `server.js:346` mit **400** „E-Mail-Versand ist nicht eingerichtet“ | unverändert — bereits sauber, kein Fix nötig |
| share | `SHARE_SMTP_*` | startet, kein Crash (`createNotifier()` liefert `{ enabled: false, notify: async () => {} }`) | bereits korrekt: no-op, UI blendet die Checkbox laut Kommentar in `notify.js:1-3` aus, wenn `SHARE_SMTP_HOST` fehlt | unverändert — bereits sauber, kein Fix nötig |
| lookup | — | n/a | `SMTP` in `lookup/server.js`/`lookup/lib/email-security.js` bezieht sich auf die **eigene STARTTLS-Sonde gegen fremde Mailserver** (Netzwerkdiagnose, Port 25/587-Check), keinen eigenen Mailversand — keiner der fünf Schlüssel wird hier verwendet | nicht betroffen |
| go | — | n/a | `go/routes/mailings.js` hat Spalten für einen künftigen SMTP-Versand vorbereitet, aber laut eigenem Kommentar „stay inert“ — Funktion existiert noch nicht, kann also auch nicht ohne Schlüssel falsch reagieren | nicht betroffen, kein Fix nötig (Feature ist offen, siehe Memory `emha_app_go.md`) |

## Was konkret geändert wurde

Nur know und doku hatten eine Lücke (500 statt 503, technische statt verständliche Meldung). Fix:
neuer, reiner Guard pro App, vor jedem `anthropic.messages.create(...)`-Aufruf, damit die Anfrage bei
fehlendem Key gar nicht erst an Anthropic geschickt wird.

- `know/lib/anthropicGuard.js` (neu): `isConfigured(env)`, `requireConfigured(req, res, env)` —
  schreibt bei fehlendem Key `503 { error: "Funktion nicht konfiguriert (ANTHROPIC_API_KEY fehlt)" }`
  und meldet `false`.
- `know/server.js`: Guard eingebaut in
  - `POST /api/structure` (KI-Strukturierung einzelner Einträge),
  - `POST /api/assistant` (Such-Assistent),
  - `POST /api/import` (nur im KI-Zweig, direkt vor `bulkStructureEntries(text)` — der reine
    CSV-Import bleibt ohne Schlüssel weiterhin nutzbar, weil er keine KI braucht).
- `doku/lib/anthropic-guard.js` (neu — `doku/lib/` gab es noch nicht, angelegt statt wie die übrigen
  Module dieser App flach im Wurzelverzeichnis (`crypto-fields.js`, `rate-limit.js` …), um innerhalb
  des für diese Untersuchung erlaubten Dateibereichs `<app>/lib/*` zu bleiben): gleiche zwei
  Funktionen wie oben.
- `doku/server.js`: Guard eingebaut in `POST /api/assistant/interpret` (Aktions-Assistent; das ist
  der einzige `anthropic.messages.create`-Aufruf in dieser Datei).
- Tests (node:test, kein Docker/DB nötig, weil die Guard-Funktion rein ist):
  - `know/test/anthropicGuard.test.js`
  - `doku/test/anthropic-guard.test.js` (aus demselben Grund unter `test/` statt neben dem Modul im
    Wurzelverzeichnis wie sonst in `doku` üblich; wird von `node --test` ohne Argument mitgefunden,
    siehe `scripts/ci.sh:28`)

## Geprüft, wie

Docker war in dieser Sandbox nicht verfügbar (kein `docker`-Daemon), daher lokal statt im
`node:20-alpine`-Image von `scripts/ci.sh`:

```
node --check know/server.js            # OK
node --check know/lib/anthropicGuard.js  # OK
node --check doku/server.js            # OK
node --check doku/anthropic-guard.js   # OK
```

Zusätzlich, weil auf dieser Maschine Node 24 lokal vorhanden ist (über das reine Syntax-Prüfen
hinaus):

```
cd know && node --test "test/*.test.js"    # 79 Tests, 79 bestanden, 0 fehlgeschlagen
cd doku && node --test                     # 110 Tests, 109 bestanden, 1 übersprungen (TEST_DB=1,
                                            #   erwartetes Verhalten ohne Postgres), 0 fehlgeschlagen
```

Beide vollständigen Suiten liefen unverändert grün mit den vier neuen Guard-Tests je App enthalten —
keine Regression durch die beiden neuen `require`-Zeilen und die vier eingefügten
Guard-Aufrufe. Ein echter End-to-End-Test (Container ohne `ANTHROPIC_API_KEY` hochfahren, `/api/structure`
bzw. `/api/assistant/interpret` aufrufen, 503 mit der deutschen Meldung sehen) steht noch aus und
sollte auf Staging nachgezogen werden, sobald ein Deploy ohne den Schlüssel möglich ist — das prüft
zusätzlich zur Unit-Ebene, dass `express.json()`/die Fehler-Middleware den 503 unverändert
durchreichen.

## Offen für den Hauptagenten

- Live-Verifikation auf Staging: `know`/`doku` einmal ohne `ANTHROPIC_API_KEY` starten (z. B. Variable
  temporär aus `/opt/stack-staging/.env` entfernen — **nicht** dauerhaft, siehe
  Umgangsregeln zu `.env`), `POST /api/structure` und `POST /api/assistant/interpret` aufrufen,
  503 + Meldung im Browser/`curl` bestätigen, Variable danach wiederherstellen.
- In `docs/betrieb/installation.md` (wird laut Rahmen von einem anderen Agenten geschrieben) sollte
  stehen, dass fehlende optionale Schlüssel jetzt zu einer klaren 503-Meldung führen statt zu einem
  undurchsichtigen 500 — das ist Teil der „was der Stack optional nutzt“-Erklärung aus
  Abschnitt 4 des Installer-Rahmens.
- speak/status/share brauchten keinen Fix; falls die Installer-Zusammenfassung (Abschnitt 1, Schritt 10
  im Design) ohnehin auflistet, welche Funktionen ohne welchen Schlüssel fehlen, gehören
  Azure/ElevenLabs/SMTP dort mit rein, obwohl der Code selbst schon sauber ist.
