# Kundenkreis („Rechte je Kunde") — Betrieb

Stand 2026-12-07. Ein Konto kann auf ausgewählte Kunden beschränkt werden (Einstellungen → Benutzer
bzw. Rollen → „Kundenkreis"). Gepflegt wird er in settings; jede App bekommt ihn mit der
Rechte-Auskunft (`@emha/stack-core/stack-perms`) und setzt ihn mit `@emha/stack-core/stack-scope`
durch. Superuser sehen immer alle Kunden.

## Schalter `SCOPE_ENFORCE`

Je App als Umgebungsvariable (auch für settings selbst, dort steuert er den Benachrichtigungsfilter).
Gesetzt wird er in `.env`: `SCOPE_ENFORCE=<wert>` gilt für alle Apps, `SCOPE_ENFORCE_<APP>=<wert>`
(z. B. `SCOPE_ENFORCE_DOKU=log`) übersteuert ihn für eine einzelne App. Danach die betroffenen
Container neu erstellen (`docker compose up -d`, ein `restart` liest `.env` nicht neu). Welche
Dienste den Schalter bekommen, prüft `scripts/test/scope-enforce-env.test.js`.

| Wert | Wirkung |
|---|---|
| `off` (Vorgabe, auch leer/`0`/`false`/`no`) | nichts ändert sich: kein Abruf, alle sehen alle Kunden, kein Empfängerfilter |
| `log` | Kreis wird gerechnet, Ablehnungen nur gemeldet (`stack-scope[<app>]: würde verweigern …` im Log), nie verweigert |
| `on` (auch `1`/`true`/`yes`) | durchgesetzt: fremde Kunden antworten wie unbekannte (404), Apps ohne Filter sperren beschränkte Konten (403 mit Hinweis) |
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

Folge bei `on`: Fällt settings länger aus und werden Apps neu gestartet, sehen alle Konten außer
Superusern **keine Kunden** (Apps mit Sperrriegel: 403). Superuser arbeiten weiter.

## Notbremse

Sperrt der Kundenkreis fälschlich (falsche scope-map, settings-Ausfall, kaputte Zuweisung):

1. Betroffene App auf `SCOPE_ENFORCE=log` (nicht `off` — so bleibt sichtbar, was verweigert würde)
   und den Container neu erstellen (`docker compose up -d <app>`); wirkt sofort.
2. Bei einem settings-Ausfall: settings wieder starten; die Apps holen innerhalb von 60 s neue
   Antworten.
3. Notfalls als Superuser arbeiten (immer unbeschränkt).

Danach Ursache klären und den Schalter zurück auf `on`.
