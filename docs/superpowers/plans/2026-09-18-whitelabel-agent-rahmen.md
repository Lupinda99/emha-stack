# Rahmen für die App-Agenten (Whitelabel-Runde 2026-09-18)

Lies zuerst `docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md` vollständig.
Du bearbeitest **ausschließlich** die dir zugewiesenen App-Verzeichnisse im lokalen Klon
`C:\Users\User\emha-stack` (Branch `feat/vendor`). Alles andere (`shared/`, `caddy/`, `docker-compose*`,
`scripts/`, `branding/`, `dashboard/`, `authbrand/`, `authentik/`, andere Apps) macht der Hauptagent
parallel — nicht anfassen, nicht darauf warten.

## Regeln

1. **Keine Git-Befehle** (kein add/commit/checkout/stash). Der Hauptagent committet.
2. **Nie** `/opt/stack`, `/opt/stack-staging`, `/opt/work/*` oder eine `.env` auf dem Server anfassen
   oder lesen. Server-Zugriff nur für den Test-Rezeptur unten in `/tmp/vendor-test/<app>`.
3. Bauregeln aus `~/.claude/CLAUDE.md` gelten (kein Inline-Script, kein `onclick=`, keine Emojis
   als Icons, Credential-Felder maskiert, `headerUtf8`, `trust proxy`, jsonb `JSON.stringify`).
4. Kommentare dürfen `emha.app` weiterhin erwähnen (Historie), Tests dürfen `emha.app` als
   Testdatum nutzen. **Code und Markup** dürfen weder `emha.app` noch `emha` als Markenname enthalten.
5. Deutsch in UI-Texten, Englisch in Bezeichnern, wie im Repo.
6. Nichts „vereinfachen“, was nicht Teil des Auftrags ist. Kleine, gezielte Änderungen.

## Aufgabe je App (in dieser Reihenfolge)

### A. Markup (`<app>/public/index.html`, weitere gerenderte HTML-Seiten)

- `<html lang="de" data-app="<app>">`
- Head-Block exakt wie in Spec §3 (Reihenfolge: tokens.css, branding/brand.css, favicon,
  brand.js, theme.js, links.js — alle unter `/shared/…`, relativ). Vorhandene weitere
  `https://auth.emha.app/shared/<x>.js`-Einbindungen (`account-menu.js`, `tablist.js`,
  `assistant-widget.js`) werden zu `/shared/<x>.js`.
- Kopfzeile und Kontomenü exakt wie das Vorlagen-Markup in Spec §3 (`data-link`, `data-brand`).
- `<title>` bleibt als statischer Fallback (`doku`), `links.js` setzt ihn zur Laufzeit.
- Serverseitig gerenderte HTML-Seiten (z. B. share `render.js`, pass `/s/*`, know `/share/*`,
  status `public.html`) laden `/shared/tokens.css` relativ und zeigen `BRAND_NAME` statt „emha.app“.

### B. Serverseitiger Code

Am Anfang von `server.js` (und in `lib/`-Modulen, die es brauchen, per Parameter oder eigenem Read):

```js
const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
```

Jeden literalen Host/Markennamen im Code damit ersetzen (siehe Spec §5 und die Trefferliste unten
für deine App). Neue Env-Variablen, die du brauchst, **im Abschlussbericht nennen** (Name, Default,
Zweck) — der Hauptagent trägt sie in `docker-compose.yml` ein. Jede neue Variable muss einen
sinnvollen Default haben, damit die App auch ohne sie startet.

### C. Demo-Seed (`<app>/seed-demo.js`)

- Läuft im Container (`node seed-demo.js`), nutzt die vorhandenen DB-/Storage-Module der App,
  keine neuen Abhängigkeiten.
- **Idempotent**: erkennt vorhandene Demo-Daten (Name/Titel/Slug) und legt nichts doppelt an;
  zweiter Lauf gibt „bereits vorhanden“ aus.
- `--dry-run` gibt aus, was angelegt würde, ohne zu schreiben. `--help` erklärt Aufruf.
- Nutzt die drei fiktiven Kunden aus Spec §6 (Namen, Domains, Netze, Personen konsistent).
- Realistisch und vorzeigbar (Demo für Kaufinteressenten), aber überschaubar; keine Bezüge zu echten
  emha-Kunden. Geheimnisse/Passwörter über die normalen Pfade der App (z. B. Verschlüsselung).
- Unit-Test für den Seed, wo die App SQLite/temp-DB nutzt: Seed zweimal ausführen, Bestand prüfen.
  Bei Postgres-Apps: mindestens `--dry-run` im Test aufrufen und die Ausgabe prüfen.
- `package.json`: Script `"seed:demo": "node seed-demo.js"`.

### D. Tests auf dem Server ausführen (Rezept)

Lokal gibt es keine `node_modules`. Tests laufen im App-Image auf dem VPS:

```bash
scp -i ~/.ssh/emha_ed25519 -r /c/Users/User/emha-stack/<app> root@217.154.168.105:/tmp/vendor-test/
ssh -i ~/.ssh/emha_ed25519 root@217.154.168.105 "cd /tmp/vendor-test/<app> && find . -type f \( -name '*.js' -o -name '*.sh' -o -name '*.json' \) -exec sed -i 's/\r\$//' {} + && docker build -q -t vendor-<app> . >/dev/null && docker run --rm vendor-<app> node --test <testpfad>"
```

`<testpfad>` = wie in `package.json` `test` bzw. `scripts/ci.sh` (z. B. `test/`, `test/unit/`,
`tests/`; doku: `node --test` im Verzeichnis, ohne DB-Tests). Vor dem Abschluss müssen alle Tests der
App grün sein. Aufräumen: `rm -rf /tmp/vendor-test/<app>` und `docker rmi vendor-<app>`.

### E. Abschlussbericht (kurz, als letzte Nachricht)

- Geänderte Dateien (Liste).
- Neue Env-Variablen mit Default.
- Was der Seed anlegt (Zahlen je Tabelle/Typ).
- Testlauf-Ergebnis (Zahl bestanden/fehlgeschlagen).
- Offene Punkte / Unsicherheiten.
