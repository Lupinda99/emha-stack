# doku — RMM-Einstellungen neu gegliedert (Audit B, Paket W1-D, 2026-11-13)

Ziel: weniger sichtbare Einträge, eine Benennung, keine zweite Navigationsspalte, keine verlorene Funktion.
Alle Adressen bleiben gültig (jede Seite behält ihre Adresse; `#/rmm/konfiguration` ist weiter der Überblick).

## Aufbau neu

Reiterzeile unter dem Kopf (kein zweites Seitenmenü neben der App-Leiste), sechs Gruppen. Die Bereiche der gewählten
Gruppe stehen als Pillen darunter. **Erweitert** ist damit standardmäßig „eingeklappt": ihre Bereiche erscheinen erst nach
dem Öffnen der Gruppe; ein aktiver Notaus zeigt sich als „✕ n" am Reiter.

| Gruppe | Bereiche |
|---|---|
| Überblick | Überblick (Einrichtungs-Checkliste + Zustand) |
| Regeln | Richtlinien · Checks · Benachrichtigungen · Wartungsfenster |
| Software | Softwarekatalog · Windows Update |
| Automatisierung | Skriptbibliothek · Jobs · Automatik |
| Geräte | Dynamische Gruppen · Agent-Freigaben |
| Erweitert | Funktionsschalter und Notaus · Agent-Versionen · Signierschlüssel · Agent-Lebenszyklus |

## Inventar alt → neu

| Alt (Leiste, Seitentitel) | Adresse | Neu | Bemerkung |
|---|---|---|---|
| Überblick (Globale RMM-Einstellungen) | `#/rmm/konfiguration` | Überblick (RMM-Einstellungen) | Linkkarten je Bereich entfallen (die Leiste ist der Weg, Zähler stehen in den Pillen); Checkliste „So richtest du das RMM ein" und Zustandskacheln bleiben |
| Richtlinien | `#/rmm/richtlinien` | Regeln › Richtlinien | unverändert |
| Checks und Vorlagen / H1 „Checks" | `#/rmm/checks` | Regeln › Checks | Leiste = H1 |
| Benachrichtigungen | `#/rmm/benachrichtigungen` | Regeln › Benachrichtigungen | unverändert (Zentralisierung der Kanäle: nicht Teil dieses Pakets) |
| Wartungsfenster | `#/rmm/wartung` | Regeln › Wartungsfenster | Leerzustand mit Hinweis bei 0 Kunden |
| Softwarekatalog | `#/rmm/software` | Software › Softwarekatalog | unverändert |
| Windows Update | `#/rmm/updates` | Software › Windows Update | unverändert |
| Skripte und Bibliothek / H1 „Skriptbibliothek" | `#/rmm/skripte`, `#/rmm/skripte/bibliothek` | Automatisierung › Skriptbibliothek | Leiste = H1 |
| Jobs / H1 „Jobs und Massenaktionen" | `#/rmm/jobs` | Automatisierung › Jobs | H1 jetzt „Jobs"; Massenaktion bleibt als Knopf |
| Automatik | `#/rmm/automatik` | Automatisierung › Automatik | unverändert |
| Gerätegruppen / H1 „Dynamische Gruppen" | `#/rmm/gruppen` | Geräte › Dynamische Gruppen | Leerzustand mit Beispiel |
| Freigaben und Lebenszyklus (Teil Freigaben) | `#/rmm/agenten` | Geräte › Agent-Freigaben | „Wartet auf Freigabe" immer sichtbar, mit Leerzustand und nächstem Schritt |
| Freigaben und Lebenszyklus (Teil Wiederanlauf, Veraltet, Dubletten, Profile, Papierkorb) | `#/rmm/agenten?ansicht=lebenszyklus` (auch `?seit=`/`?tage=`) | Erweitert › Agent-Lebenszyklus | dieselbe Seite, zwei Ansichten; „Wiederanlauf nach Ausfall" zugeklappt, solange nichts zu tun ist |
| Funktionsschalter und Notaus | `#/rmm/flags` | Erweitert › Funktionsschalter und Notaus | Tabelle statt sieben Karten, Ausnahmen im Dialog |
| Agent-Versionen | `#/rmm/agent-versionen` | Erweitert › Agent-Versionen | Raster-Formular, Datei-Drop-Zonen auf Deutsch |
| Signierschlüssel | `#/rmm/signierschluessel` | Erweitert › Signierschlüssel | unverändert (nur Pfad im Kopf) |
| Monatsberichte | `#/rmm/monatsberichte` | RMM-Dashboard › Reiter „Berichte" | gleiche Adresse; ist keine Einstellung |
| „Abgleich" (Seitenleiste der App) | `#/rmm/abgleich` | „Agent-Zuordnung" | nur Name; Datenpflege › „Abgleich mit dem Kundenstamm" bleibt, gehört fachlich zu customers (nicht Teil dieses Pakets) |
| „Konfiguration" (Seitenleiste der App, Knopf im Dashboard) | `#/rmm/konfiguration` | „RMM-Einstellungen" | |

Bewusst nicht mehr sichtbar: die vier Kartenreihen mit Zusammenfassungstext je Bereich auf dem Überblick (Zähler bleiben in den
Pillen; Notaus-Zustand steht in den Kacheln und am Reiter „Erweitert"; Version-Stand steht auf der Seite Agent-Versionen selbst).

## Funktionsschalter

Tabelle mit Schalter · Bedeutung (ein Satz) · Zustand (Schalter-Komponente, „an"/„aus" im Wort) · Ausnahmen (Anzahl, Dialog).
Zwei Tabellen: „Notaus und Notbremse" (Befehle ausliefern, Skripte und Automatik ausliefern, Patch-Ausrollung) und
„Funktionsschalter" (Neustart-Befehl, Dienste steuern, Automatische Behebung, Hilfe-Anfrage als Ticket). Technische Schlüssel,
Kapitelnummern und Umgebungsnamen stehen nicht mehr im sichtbaren Text. Die Server-Regeln (`feature-flags.js`, `PUT /api/rmm/flags`)
sind unverändert; der Notaus fragt weiter mit Gerätezahl nach.

## Begriffe

„RMM-Einstellungen" überall (Seitenleiste, Dashboard-Knopf, Pfad im Kopf, Kundenseite, Fehlertexte). Name in der Reiterzeile =
Seitenüberschrift. „Abgleich" (Agent ↔ Gerät) → „Agent-Zuordnung". Änderer „migration NNN" erscheint als „Grundeinstellung".

## Fehler behoben

- Datenpflege › Papierkorb / Abgleich / Geräte-Vorlagen: Überschrift stand rechts neben dem Krümel (H1 direkt im Flex-Kopf);
  die Seiten haben jetzt Überschrift + Einleitung in einem Container, und die Krümel-Einfügung wickelt eine nackte H1 selbst ein.
- `#/kunden/<unbekannte id>`: die Adresse wird einmal geprüft, bevor Kopf, Zähler und Inhalt laden (eine 404 statt fünf, sauberer
  „Nicht gefunden"-Zustand). `POST /api/me/recent` lehnte unbekannte oder gelöschte Kunden schon ab (`recorded: false`, nichts gespeichert;
  Tests `user-nav-routes.test.js`, `user-nav-db.test.js`).
- Agent-Versionen: Karte „Versionsgrenzen", Raster-Formular, Hinweise unter den Feldern; Release-Upload mit Drop-Zonen statt nativer
  Dateifelder („Choose File").
- Interna im Text: „1 global Pakete" (Grammatik), „Kap. 71", „migration 022".
