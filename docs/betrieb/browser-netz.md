# Browser-Netz: die Kernwege nach jedem promote

Stand 2026-12-24. Eine kleine Playwright-Suite (`scripts/e2e/`) meldet sich wie ein Mensch bei der
laufenden Installation an und geht 19 Abläufe durch. Sie **meldet, sie blockiert nie**: `promote.sh`
ruft sie als letzten Schritt auf und behält seinen eigenen Exitcode. Sie ersetzt weder `scripts/ci.sh`
noch den Browser-Smoke (`scripts/smoke`, läuft vor dem Push gegen den Klon), sondern fängt, was erst
nach dem Umschalten auf Produktion auffällt: kaputte Anmeldung, eine App, die nicht mehr antwortet,
ein Anlegen-Dialog, der nichts mehr speichert.

## Einrichten (einmal je Rechner)

```bash
cd scripts/e2e
npm ci                                  # Playwright ist die einzige Abhängigkeit
npx playwright install chromium         # auf einem frischen Server: --with-deps (als root)
```

Zugangsdatei `~/.config/stack-e2e.env` (`chmod 600`, nie ins Repo, nie in `.env` des Stacks):

```bash
E2E_BASE_DOMAIN=example.org      # Basisdomain der Installation
E2E_USER=...                     # Konto mit Zugriff auf alle Apps (Administrator)
E2E_PASSWORD=...
E2E_TOTP_SECRET=...              # Base32-Geheimnis des TOTP-Geräts (Authentik verlangt MFA)
E2E_READONLY_USER=...            # lesendes Konto für Ablauf 15 (optional)
E2E_READONLY_PASSWORD=...
E2E_READONLY_TOTP_SECRET=...
E2E_CUSTOMER=Testkunde GmbH      # Name des Testkunden für die schreibenden Abläufe (optional)
```

Werte aus der Umgebung haben Vorrang vor der Datei; eine andere Datei nennt `E2E_ENV_FILE`. Weitere
Schalter: `E2E_ONLY=1,3,14` (nur diese Abläufe; Ablauf 1 liefert die Sitzung und wird für jeden
anderen Ablauf gebraucht), `E2E_INSECURE_TLS=1` (nur für einen Klon mit eigenem Zertifikat),
`E2E_DEBUG=1` (Stack eines Fehlers ausgeben).

Fehlen `E2E_BASE_DOMAIN`, `E2E_USER` oder `E2E_PASSWORD`, schreibt die Suite „Browser-Netz übersprungen“
und endet mit Exit 0. `promote.sh` startet sie nur, wenn Node, `scripts/e2e/node_modules/playwright` und
die Zugangsdatei da sind; sonst steht dort ein Hinweis auf diese Seite.

**Testkunde und Testkonten.** Die schreibenden Abläufe (5, 6, 7, 15, 17, 18, 19) arbeiten ausschließlich beim
Kunden aus `E2E_CUSTOMER`; fehlt die Variable oder gibt es den Kunden nicht, sind sie
ÜBERSPRUNGEN (nicht rot). Die Konten dürfen keine echten Personen sein und brauchen keine Rechte über
ihre Aufgabe hinaus (das lesende Konto: nur Lesen in der IT-Dokumentation).

## Lauf von Hand

```bash
cd scripts/e2e && node run.mjs
```

Ausgabe je Ablauf eine Zeile `OK|ROT|ÜBERSPRUNGEN <Nr> <Name> (<Dauer>)`, am Ende die Summe. Ein Lauf
dauert rund drei Minuten (Anmeldung mit TOTP kostet je rund 20 Sekunden, es gibt zwei). Bei ROT liegt
ein Screenshot in `scripts/e2e/out/` (gitignored). Exit 1 bei mindestens einem ROT.

## Die Abläufe

| Nr | Ablauf | Schreibt? |
|---|---|---|
| 1 | Anmeldung über Authentik (Passwort, TOTP), Dashboard lädt; die Sitzung dient allen anderen Abläufen | nein |
| 2 | Abmelden (eigene Anmeldung, läuft zuletzt), danach führt jeder Aufruf wieder zur Anmeldung | nein |
| 3 | Jede App-Startseite (Liste aus `shared/links.js`) antwortet ohne Konsolenfehler, ohne 5xx, mit Überschrift | nein |
| 4 | Testkunde in der IT-Dokumentation öffnen | nein |
| 5 | Gerät anlegen, bearbeiten, in den Papierkorb legen, im Papierkorb des Kunden sehen (Mehr › Papierkorb) | ja |
| 6 | Zugang anlegen, Passwort maskiert, aufdecken, Kopieren-Knopf vorhanden, löschen | ja |
| 7 | Ticket anlegen, interne Notiz, lösen, schließen | ja |
| 8 | RMM-Lagebild und Alarmliste laden | nein |
| 9 | Alarmregel anlegen (aus, Adresse `example.invalid`) und löschen | ja |
| 10 | Monitoring: Monitorliste (oder Leerzustand) lädt | nein |
| 11 | know: Suche mit einem Wort aus dem ersten Eintrag liefert Treffer | nein |
| 12 | pass (Einmal-Link) und share (Datei-Anfrage): Seite und Anlegen-Formular öffnen, nichts wird abgeschickt | nein |
| 13 | Einstellungen: Benutzer und Rollen laden (nur lesen) | nein |
| 14 | Theme hell/dunkel bleibt über Dashboard, doku, tickets und status erhalten | nein |
| 15 | Lesendes Konto: Schreibknöpfe fehlen, ein Schreibversuch am Server wird mit 403 abgelehnt | nein (nur ein abgelehnter Versuch) |
| 16 | Portal-Anmeldeseite lädt (ohne Anmeldelink anzufordern) | nein |
| 17 | VLAN im Reiter Netzwerk anlegen, ändern, in den Papierkorb legen (über die alte Adresse der VLAN-Seite) | ja |
| 18 | Schrank mit Patchfeld und Switch: Switch über „⋯“ tauschen, das Kabel steckt am neuen Gerät; zurücknehmen, es steckt wieder am alten | ja |
| 19 | Schrank mit Patchfeld und Switch: im Patch-Modus „Nur planen“, Kabel per zwei Klicks vormerken, in der Planliste abhaken; danach gilt es als gesteckt | ja |

Testdaten tragen den Präfix `e2e-netz-` und eine Zufallskennung. Jeder Ablauf räumt hinter sich auf,
auch nach einem Fehler; scheitert das Aufräumen, ist der Ablauf ROT und nennt, was liegen blieb.
Geräte, Zugänge, Schrank und Standort landen dabei im Papierkorb des Kunden (30 Tage, danach endgültig weg), Tickets
bleiben als geschlossene Tickets stehen (Tickets lassen sich nicht löschen). Es gehen nie Mails oder
SMS raus: Tickets ohne Melder-Adresse, Kommentar nur intern, Alarmregel ausgeschaltet.

## Was ROT bedeutet

- **01 rot:** Anmeldung kaputt (Authentik, Outpost, Passwort oder TOTP des Testkontos geändert, Uhrzeit
  des Servers). Alle anderen Abläufe werden dann übersprungen („keine angemeldete Sitzung“). Zuerst
  `docker compose logs authentik_server` und die Authentik-Ereignisse ansehen.
- **03 rot:** eine App antwortet mit 5xx, wirft einen Konsolenfehler oder fällt auf die Anmeldung zurück;
  die Zeile nennt App und Befund. `docker compose ps` und die Logs der App.
- **04 bis 13 rot:** der Weg ist gebrochen oder das Markup hat sich geändert (Beschriftung, Kennung).
  Screenshot ansehen: Ist die App kaputt, ist es ein Fehler. Ist sie in Ordnung und nur ein Knopf hieß
  anders, ist es die Suite — Selektor in `scripts/e2e/flows/` nachziehen.
- **14 rot:** Theme-Cookie der Basisdomain wird nicht übernommen (`shared/theme.js`, Caddy-Header).
- **15 rot:** das lesende Konto sieht einen Schreibknopf oder der Server nimmt ein Schreiben an — das
  ist ein Rechteproblem, vorrangig behandeln.
- **16 rot:** Kundenportal nicht erreichbar.
- **„Aufräumen fehlgeschlagen“:** Testdaten mit Präfix `e2e-netz-` prüfen und von Hand entfernen.

Selektoren folgen dem echten Markup der Apps (Beschriftungen und Rollen vor Klassen, keine festen
Wartezeiten). Ändert jemand eine Beschriftung, die hier vorkommt, ist ein ROT der Hinweis, die Suite
mitzuziehen.
