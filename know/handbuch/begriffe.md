---
titel: Begriffe
teil: einstieg
reihenfolge: 4
kurz: Kurze Erklärungen der Wörter, die in den Apps und in diesem Handbuch immer wieder vorkommen.
---

| Begriff | Bedeutung |
|---|---|
| Kundenstamm | Die zentrale Kundenliste in der App Kunden. Alle anderen Apps holen ihre Kunden von dort. |
| Kundenakte | Die Seite eines Kunden im Kundenstamm: Stammdaten, Ansprechpartner, Cockpit, Änderungsprotokoll. |
| Cockpit | Kacheln in der Kundenakte, je App eine, mit Zahlen und Link („Offene Tickets 3“). |
| Hauptkontakt | Der eine Ansprechpartner je Kunde, der in Listen erscheint und beim Kundenportal automatisch Zugang bekommt. |
| Kunde wählen | Die bewusste Auswahl eines Kunden oben in der Kopfzeile. Danach zeigen alle Apps nur diesen Kunden. |
| Geräteseite | Die eigene Seite eines Geräts in der Dokumentation (früher Geräteakte). Sie hat einen Kopf mit Symbolen und dem Menü Aktionen und die Reiter Überblick, Details, Patching, Software, Werkzeuge, Alarme, Aktivitäten, Dokumentation und Einstellungen; in der Dokumentation laufen Tickets, Überwachung, Runbooks, Notfallplan und Wissen zu diesem Gerät zusammen. |
| Seitenleiste | Die Navigation links in der Dokumentation (RMM-Lagebild, Geräte, Alarme, Agent-Zuordnung, Kunden, Fristen, RMM-Einstellungen (alle Kunden), Favoriten, Zuletzt besucht, Änderungsverlauf, Dokumentations-Einstellungen) und im Service Desk (Mir zugewiesen, Meine Gruppen, Alle Tickets, Nicht zugewiesen, SLA gerissen, Projekte, Angebote, Serviceverträge, Auswertung, Ansichten, Favoriten, Zuletzt besucht, Einstellungen). Die Zahlen daran sind die Zahlen der Listen dahinter. |
| Favorit | Ein Kunde, Gerät, Schrank oder Raum (Dokumentation) bzw. ein Ticket (Service Desk), das du mit dem Stern neben dem Namen markiert hast. Favoriten stehen in der Seitenleiste und gehören dir. |
| Zuletzt besucht | Die zehn Kunden, Geräte, Schränke und Räume, die du zuletzt in der Dokumentation geöffnet hast, bzw. die zehn Tickets, die du zuletzt im Service Desk geöffnet hast (Seitenleiste). |
| RMM-Lagebild | Die Startseite des RMM (früher Dashboard): Zustand aller Geräte aller Kunden mit Geräte-Betriebszustand, Gerätegesundheit, Ausgeführten Aktionen, Bedenkzeit und Neu gemeldet. Jede Zahl führt in die passende Liste. |
| Geräte-Betriebszustand | Der Anteil der Geräte mit Agent, die gesund sind, in vier Stufen: ✓ Gesund, ! Aufmerksamkeit, ✕ Kritisch, ○ Offline. |
| Gerätegesundheit | Die Zeilen im RMM-Lagebild, die zählen, was zu tun ist (Fehlerhaft, Erfordert Aufmerksamkeit, Routine, Bestand). Jede Zahl ist ein Link auf die Liste dahinter. |
| Bedenkzeit | Eine Wartezeit von 10 Minuten, bevor riskante Aktionen bei einem Kunden laufen; bis dahin lassen sie sich im RMM-Lagebild abbrechen. |
| Signierte Befehle | Skripte, PowerShell/CMD, Terminal, Dateien, Registry und Neustarts von Servern tragen die Unterschrift eines Technikers (Windows Hello oder Sicherheitsschlüssel); der Agent ab 2.8 prüft sie selbst. Modus je Richtlinie: aus, warnen, erzwingen — mindestens der Mindestmodus der Vertrauensliste. |
| Signierschlüssel | Der eigene Schlüssel eines Technikers zum Unterschreiben (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel). Immer zwei: Arbeitsplatz und Ersatz. |
| Vertrauensliste | Die Liste der Signierschlüssel, denen die Agenten glauben, samt Mindestmodus für signierte Befehle. Nur offline mit dem Release-Schlüssel signierbar; ein Admin lädt sie in doku hoch. |
| Gerätetabelle | Die Liste der Geräte eines Kunden (Reiter Geräte) oder aller Kunden (Seitenleiste Geräte) mit Filtern, Suche, Spaltenwahl, CSV-Export, Auswahlleiste und Zeilenmenü. |
| Passwort | Ein Feld, kein Objekt: das Passwort steht in einem Zugang, an einem Gerät (LAPS) oder in einem WLAN. Es heißt überall „Passwort“, nicht Kennwort. |
| Agent-Schlüssel | Der Anmeldeschlüssel, mit dem sich ein Agent beim Server ausweist (früher Credential). |
| Zugänge | Reiter der Kundenseite mit den Zugangsdaten und Providern eines Kunden. Ein Zugang ist das Objekt, das Passwort ein Feld darin; Passwörter sind verschlüsselt gespeichert und nur mit Recht sichtbar. |
| Ticket | Eine Störung oder Anfrage im Service Desk, Nummer `T-1001` und folgende. |
| Ticketakte | Die Seite eines Tickets: drei Spalten (Eigenschaften, Arbeit, Planung und Hilfen), im Kopf Stern, der nächste Statusschritt und das Menü Aktionen. |
| Ansicht | Ein gespeicherter Filter der Ticketliste, eingebaut (zum Beispiel „SLA in Gefahr“) oder von dir angelegt. Ansichten stehen in der Seitenleiste des Service Desks. |
| SLA | Die vereinbarte Reaktions- und Lösungsfrist. Sie kommt aus dem Vertrag oder aus dem Standard. Reaktion gilt mit dem ersten öffentlichen Kommentar. Der Vertrag rechnet in Geschäftszeit (ohne Wochenenden, Feiertage, freie Tage) oder rund um die Uhr (24/7). |
| Öffentlicher Kommentar / interne Notiz | Öffentlich sieht der Melder (Statuslink, Portal, Mail), intern nur das Team. |
| Kontingent | Stundenpaket eines Vertrags. Erfasste abrechenbare Zeit läuft dagegen. |
| Leistungsnachweis | Aufstellung der Arbeitszeit je Kunde und Zeitraum als Tabelle, CSV, PDF oder Rechnungsexport. |
| Meldeformular | Öffentlicher Link je Kunde, über den Mitarbeiter des Kunden ohne Anmeldung ein Ticket melden. |
| Statuslink | Öffentlicher Link je Ticket. Der Melder sieht darüber den Stand und kann antworten. |
| Kundenportal | Bereich, in dem freigeschaltete Ansprechpartner eines Kunden ihre Tickets sehen, neue melden und antworten. Anmeldung per E-Mail-Link. |
| Stichtag | Ab wann Tickets im Kundenportal sichtbar sind: ab dem ersten Einschalten des Portals für diesen Kunden. |
| Runbook / Durchlauf | Vorlage einer wiederkehrenden Checkliste bzw. deren einzelne Ausführung mit Nachweis. |
| Monitor | Eine dauerhafte Prüfung im Monitoring, zum Beispiel „Webseite antwortet“ oder „Zertifikat läuft nicht ab“. |
| Heartbeat | Ein Monitor andersherum: ein Backup-Job oder Skript meldet sich regelmäßig. Bleibt die Meldung aus, gibt es Alarm. |
| Quittieren | Einen Alarm als gesehen markieren. Er wird leiser, verschwindet aber nicht, bis das Problem behoben ist. |
| Wartungsfenster | Zeitraum geplanter Arbeiten, in dem das Monitoring keine Alarme auslöst; einmalig oder als wöchentliche Serie, auf Wunsch mit „Patches bevorzugt“. |
| Statusseite | Öffentliche Seite je Kunde mit dem Zustand seiner überwachten Dienste. |
| Notfallkarte | Einseitiger Aushang für den Kunden mit Verhaltensregeln und Anrufliste. |
| Freigabe / Datei-Anfrage | Link im Dateiversand zum Herunterladen bzw. zum Hochladen durch den Kunden. |
| Einmal-Link | Link aus Passwörter, der ein Geheimnis genau so oft zeigt wie eingestellt und es danach löscht. |
| Papierkorb | Gelöschte Kunden und Datensätze liegen dort 30 Tage, bevor sie endgültig verschwinden. |
| Rolle | Bündel von Rechten („Techniker“, „Buchhaltung“ …), das ein Administrator Benutzern zuweist. |
| Agent | Kleines Programm auf Windows-Geräten der Kunden, das Inventar und Messwerte an die Dokumentation meldet. Derzeit im Pilotbetrieb. |
| RMM-Einstellungen | Alles, was im RMM für alle Kunden gilt (Richtlinien, Checks, Benachrichtigungen, Skripte …), gegliedert in Überblick, Regeln, Software, Automatisierung, Geräte und Erweitert. Dokumentation → Seitenleiste → RMM-Einstellungen. |
| Globale Einstellungen | Die Grund-Richtlinie für alle Geräte: was der Agent darf und wie Windows-Updates laufen. |
| Richtlinie | Ändert einzelne Werte der Globalen Einstellungen für eine Geräterolle (z. B. alle Server), einen Kunden, einen Standort oder ein Gerät. |
| geerbt | Ein Wert ist an dieser Stelle nicht eigens eingestellt und kommt von weiter oben. „geerbt von: …“ nennt die Stelle, ein Klick führt hin. |
| Werkseinstellung | Der eingebaute Wert, solange weder die Globalen Einstellungen noch eine Richtlinie etwas sagen. |
| Check | Eine regelmäßige Prüfung auf Geräten mit Agent (Plattenplatz, Dienst läuft …). Schlägt sie mehrmals hintereinander fehl, gibt es einen Alarm. |
