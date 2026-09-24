# Geräteakte — eine zentrale Ansicht je Gerät (Paket T, 2026-09-24)

Nutzerwunsch (2026-09-24): „Ich will alles miteinander verknüpft und am besten eine zentrale Ansicht,
in der man alles sieht — für die Geräte.“ Die Geräteakte ist für ein Gerät das, was die Kundenakte
(customers) für einen Kunden ist: eine Seite, auf der alles zu diesem Gerät zusammenläuft, aus
allen Apps, mit Sprüngen in die jeweilige App.

## Heimat und Adresse

- Die Geräteakte lebt in **doku** (dort liegen Geräte, Schränke, Zugänge, RMM).
- Geräteschlüssel: `g<id>` für `general_devices`, `r<id>` für Schrankgeräte (`devices`). Die heutige
  API liefert nur `id` + `source` — `id` ist über beide Tabellen NICHT eindeutig (Schrankgerät 50 und
  Gerät 50 können beide existieren). Deshalb überall zusätzlich `key` ausgeben und bevorzugt nutzen.
- Hash-Route in doku: `#/kunden/<id>/geraet/<key>`; Deep-Link von außen:
  `https://doku.<domain>/?customer=<centralId>&device=<key>#/geraet` (die vorhandene Route `/geraet`
  in `doku/public/deep-link.js` erweitern; nackte Zahl bleibt als `g<id>` rückwärtskompatibel).
- Alle bisherigen Stellen, die heute auf die Geräteliste oder den Datensatz-Dialog springen
  (buildDevices-`url`, labels-QR-Code, Suche, RMM-Agentenliste, Schrankansicht), zeigen künftig auf
  die Geräteakte.

## Ein Gerät, eine Akte: Schrankgerät ↔ Gerät verknüpfen

- Additive Migration: `devices.general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL`
  (+ Index). Ist ein Schrankgerät verknüpft, zeigt die Akte beide Datensätze zusammen (Schrank/HE/Ports
  aus `devices`, alles andere aus `general_devices`), und `r<id>` leitet auf `g<id>` um.
- In der Akte eines Schrankgeräts: „Mit Gerät aus der Geräteliste verknüpfen“ (Auswahl per
  Combobox, Vorschlag nach gleichem Namen); lösen möglich. Keine automatische Verknüpfung ohne Klick.

## Inhalt der Akte (Karten, einklappbar mit fold.js, Reihenfolge)

1. **Kopf** (`.view-header`): Brotkrume Kunde › Geräte › Name; H1 Name; Zeile mit Typ, Standort,
   IP, Status-Zeichen (✓ online / ✕ offline / — kein Agent, nie nur Farbe). Hauptaktion
   „Ticket anlegen“ (in tickets, Kunde + Gerät vorbelegt), Mehr-Menü: Etikett drucken (labels,
   vorhandener `?doku=…&devices=` Weg), In lookup prüfen (IP/Host), In status überwachen
   (Ping-Monitor auf die IP — neuer interner status-Endpunkt analog `from-lookup`, nie doppelt),
   Fernzugriff (falls RMM + Remote-Desktop vorhanden, vorhandenen Knopf wiederverwenden),
   Bearbeiten, Löschen (vorhandene Löschregeln/Papierkorb).
2. **Stammdaten**: alle Felder aus `general_devices` bzw. `devices` (Hersteller/Modell/Serien-Nr.,
   MAC, Betriebssystem, Garantie/Ablauf, Notizen, Zusatzangaben), Schrank + HE + Ports/Verbindungen
   bei Schrankgeräten (vorhandene Darstellung wiederverwenden, keine Kopie).
3. **Zugänge**: Zugänge, die diesem Gerät zugeordnet sind (vorhandene Zugangs-Komponente, maskiert,
   Auge + Kopieren — keine neue Entschlüsselungslogik, nur vorhandene Pfade und Berechtigungen).
4. **RMM** (nur wenn ein `rmm_agents`-Eintrag mit `general_device_id` existiert): Online/zuletzt
   gesehen, Betriebssystem, CPU/RAM/Laufwerke (letzte Metrik), offene Patches, Sicherheit
   (BitLocker/Defender/Firewall), aktive Alarme, Softwareanzahl mit Link auf die vorhandene
   Softwareansicht. Nur lesen; Detailansichten bleiben, wo sie sind (verlinken).
5. **Überwachung (status)**: Monitore, deren Ziel die IP oder der Hostname des Geräts ist, mit
   Zustand (Zeichen + Wort) und Link. Neuer interner status-Endpunkt
   `GET /api/internal/monitors/by-target?targets=<komma-getrennt>` (CUSTOMERS_INTERNAL_SECRET, wie die
   übrigen `/api/internal`-Routen in status; max. 10 Ziele; nur id/name/kind/target/state/url).
6. **Tickets**: offene und die letzten 10 erledigten Tickets mit diesem Gerät (`device_ref_json`).
   Neuer interner tickets-Endpunkt `GET /api/internal/devices/tickets?customer=<centralId>&device=<key>`
   (CUSTOMERS_INTERNAL_SECRET). tickets speichert künftig `key` in `deviceRef` (sanitizeRef um
   `key`/`source` erweitern, alte Einträge ohne `key` gelten als `g<deviceId>`).
7. **Wissen**: `know_url` des Schrankgeräts plus bis zu 5 Treffer aus know zur Modell-/Gerätebezeichnung
   (vorhandene interne know-Suche wie in tickets `lib/know-search.js`; Sichtbarkeitsregeln von know gelten).
8. **Dokumente & Anhänge**: dem Gerät zugeordnete Dokumente/Anhänge (vorhandene Verknüpfungen in doku).
9. **Verlauf**: Audit-Einträge zu diesem Gerät (vorhandenes Audit), neueste zuerst, 20 Stück + „mehr“.

Jede Karte, deren Quelle nicht erreichbar ist (App aus, Secret fehlt, Zeitüberschreitung), zeigt
„nicht verfügbar“ statt die Seite zu blockieren. Fremd-Apps parallel abfragen, je 3 s Zeitlimit.

## Zentrale Geräteliste

- Neue Ansicht **Geräte** je Kunde (`#/kunden/<id>/geraete-alle` oder die vorhandene Geräteansicht
  erweitern — entscheide nach dem, was es heute gibt, keine zweite konkurrierende Liste): Schrank- und
  sonstige Geräte in EINER Tabelle (`.data-table`), verknüpfte Paare nur einmal. Spalten: Name, Typ,
  Standort, IP, Online (RMM), Patches offen, Überwachung (Zustand), offene Tickets, Garantie bis.
  Filter: Typ, Standort, „nur mit Problemen“. Klick → Geräteakte.
- Dieselbe Liste kundenübergreifend (Startseite doku, Mehr-Menü „Alle Geräte“), mit Kundenspalte,
  Kunden im Papierkorb ausgeblendet, inaktive nur mit Schalter (Regel wie überall).
- Performance: die Zusatzspalten aus status/tickets je Liste mit EINEM Sammelaufruf je App holen
  (Endpunkte oben nehmen mehrere Ziele/Geräte), nicht je Zeile.

## Verknüpfungen nach außen

- Kundenakte (customers, „Alle Werkzeuge“/Kacheln): Gerätezahl + „Probleme“ mit Link auf die Liste
  (vorhandener `/api/internal/customers/:centralId/summary` in doku liefert die Kachel — ergänzen).
- tickets: Geräteanzeige in der Ticketakte verlinkt auf die Geräteakte statt auf die Liste.
- status: Monitor-Detail zeigt „Gerät: <Name>“ mit Link, wenn doku ein Gerät zur IP kennt — NUR
  wenn billig (ein interner doku-Endpunkt `GET /api/internal/devices/by-ip?ips=`); sonst im Bericht
  als offen nennen.
- labels: QR-Code zeigt auf die Geräteakte.

## Regeln

UI nur aus shared-Komponenten (docs/ui-playbook.md, /shared/design.html), hell + dunkel tauglich,
Status nie nur Farbe, kein natives Popup, keine Inline-Skripte. Migrationen additiv
(doku/migrations/031_…, tickets nur wenn nötig). Keine Änderung an Verschlüsselung. Tests für
Schlüssel-Parsing/Rückwärtskompatibilität, Verknüpfung r↔g, interne Endpunkte (Secret, Grenzen),
Sammelabfragen. Handbuch `docs/module/doku.md` (+ tickets/status) ergänzen.
