# Audit 2026-09-23 abends — Code- und Sicherheitsprüfung mit sofortiger Behebung

Nutzerauftrag: „Audit-Check, Code auf Fehler prüfen, Sicherheitschecks, gleich alles beheben, was gefunden
wird — gilt für alles." Jeder Agent prüft SEINEN Bereich vollständig und behebt, was er findet.

## Vorgehen je Bereich
1. Basis prüfen: `git log --oneline -1` muss `b70260b` oder Nachfahre sein, sonst `git merge --ff-only b70260b`.
2. Lesen: `CLAUDE.md`-Regeln stehen unten; dazu `docs/ui-playbook.md`, `docs/plans/2026-09-23-ui-runde-auftrag.md`.
3. Prüfen (Server UND Frontend jeder App deines Bereichs):
   - **Sicherheit:** AuthN/AuthZ jeder Route (Admin-/Besitzer-Prüfung serverseitig, IDOR), Internal-Auth-Middleware
     als erste Middleware, Vertrauen in Header (`X-Authentik-*` nur via Caddy; `X-Actor`/`X-Origin-App` nur intern),
     SQL-Injection (nur Parameter), XSS (jedes `innerHTML`/Template mit Daten → escapeHtml; `href`/`src` aus Daten
     nur http(s)/mailto/tel — `javascript:` blocken), Pfad-Traversal bei Dateien/Uploads, SSRF (Server-seitige
     fetches auf Nutzer-URLs), offene Weiterleitungen, CSRF (zustandsändernde Routen: Same-Origin-/Content-Type-
     Prüfung wie im Bestand), Rate-Limits an teuren/öffentlichen Endpunkten, Geheimnisse in Logs/Antworten,
     Fehlermeldungen ohne Stacktrace/Interna, Security-Header am Ursprung (Express), CSP `script-src 'self'`
     (keine Inline-Skripte, keine `on*=`), Uploadgrößen/-typen, `JSON.parse` von Fremd-/LLM-Daten in try/catch.
   - **Korrektheit:** unbehandelte Promise-Ablehnungen (Express 4!), Laufzeitfehler, tote Verweise auf entfernte
     IDs/Funktionen, Rennbedingungen, Validierung als eigener ablehnender Schritt VOR dem Speichern, jsonb
     `JSON.stringify` vor dem Zurückschreiben, Zeitzonen/Datumsfehler, Ressourcenlecks (Timer, Listener).
   - **Abhängigkeiten:** `npm audit --omit=dev` je App. Patch-/Minor-Updates mit bekanntem Fix einspielen
     (`package-lock.json` mitcommitten, `npm ci --omit=dev` muss gehen). Major-Updates nur melden.
   - **UI-Regeln:** Status nie nur Farbe, keine Emojis als Icons, hell/dunkel über Tokens.
4. **Beheben** — sofort, mit Test, wo die App Tests hat. Kleinster sicherer Fix, kein Umbau.
   **NICHT selbst beheben, nur melden** (echtes Risiko, Nutzer entscheidet): Änderungen am Verschlüsselungsformat
   oder Schlüsselumgang (doku), Datenmigrationen, die bestehende Zeilen umschreiben, Authentik-Blueprints/Policies,
   Caddyfile-Änderungen, die Hosts/Auth umstellen, Änderungen an internen API-Verträgen zwischen Apps,
   Major-Upgrades. Neue Migration nur, wenn unvermeidbar — dann nächste freie Nummer der App, im Bericht nennen.
5. Tests: lokal läuft Node 24, better-sqlite3 lädt dort nicht. Wenn nötig portables Node 20 in dein
   Scratchpad laden (wie in der Vorrunde) oder nur `node --check`; die volle CI läuft danach auf dem VPS.
6. Commits je App (Deutsch, sachlich, endet mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`),
   NICHT pushen. Nichts auf dem Server ausführen, keine Produktivdaten anfassen.

## Bericht (knapp)
Tabelle je Befund: Schwere (hoch/mittel/niedrig) · Datei:Zeile · Problem · Behoben ja/nein (+ Commit) · Test.
Dann: „nur gemeldet" mit Begründung, npm-audit-Stand, was live zu prüfen ist.

## Regeln (Kurzform CLAUDE.md)
Keine Inline-Skripte/`onclick`; Header am Ursprung setzen; `trust proxy` bei absoluten URLs; Internal-Auth als erste
Middleware; `package-lock.json` committen; Validierung vor Persistenz; `:where()` statt `:is()` in Basisregeln;
Tokens statt Farben; Status mit Zeichen/Wort.
