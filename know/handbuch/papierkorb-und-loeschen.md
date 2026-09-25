---
titel: Papierkorb und Löschen
teil: verwaltung
reihenfolge: 4
zielgruppe: admin
kurz: Was beim Deaktivieren, Wiederherstellen, Zusammenführen und endgültigen Löschen eines Kunden in allen Apps passiert.
---

Weil alle Apps am Kundenstamm hängen, wirkt Löschen **überall**. Deshalb gibt es zwei Stufen.

# Stufe 1: Papierkorb

In der Kundenakte **„Deaktivieren“** (eigenes Recht) legt den Kunden in den Papierkorb.

- Er verschwindet aus allen Listen, Auswahlfeldern, Kennzahlen, Alarmen und öffentlichen Seiten.
- **Alle Daten bleiben erhalten**: Tickets, Dokumentation, Verträge, Messwerte, Notfallhandbuch.
- Unter „Inaktive anzeigen“ tauchen solche Kunden in den Apps mit dem Wort „im Papierkorb“ auf.
- **Wiederherstellen** geht im Reiter **Papierkorb** von [Kunden](app:customers). Danach ist in allen
  Apps wieder alles da.

# Stufe 2: Endgültig löschen

Nach Ablauf der **Papierkorb-Frist** (Vorgabe 30 Tage, in den Einstellungen 7 bis 365 Tage)
löscht der Kundenstamm den Kunden endgültig. Ein Administrator kann das im Papierkorb auch sofort
auslösen: **„Jetzt endgültig löschen“**.

> [!gefahr] Endgültig heißt: **Jede App entfernt alle Daten dieses Kunden** — Tickets,
> Zeiteinträge, Verträge, Dokumentation mit Zugängen, Geräte, Messwerte, Notfallhandbuch,
> Durchläufe, Statusseiten. Das lässt sich nicht rückgängig machen. Nur das Backup hilft dann noch.

Im Kundenstamm bleiben nur Name und Kundennummer als Merker stehen, etwa weil die Nummer auf alten
Rechnungen steht. Ansprechpartner werden gelöscht, der Name ist danach wieder frei.

**Vor dem endgültigen Löschen prüfen:** Brauchen wir Leistungsnachweise oder die Dokumentation noch
(Aufbewahrungsfristen, Übergabe an einen Nachfolger)? Dann vorher exportieren: Leistungsnachweis
als PDF und CSV, die Dokumentation über „Alles exportieren“.

# Zusammenführen

Dubletten werden zusammengeführt statt gelöscht. Das Ziel behält seine Nummer, alles andere wandert
hinüber, und jede App hängt ihre Daten auf das Ziel um. Der zusammengeführte Kunde bleibt als
Verweis stehen und wird nie endgültig gelöscht. Auch das lässt sich nicht rückgängig machen.

# Einzelne Datensätze

| Wo | Was beim Löschen passiert |
|---|---|
| Dokumentation | Jeder Datensatz (Gerät, Zugang, Lizenz, Dokument …) liegt 30 Tage im Papierkorb der Dokumentation. Auch Standorte mit Netzwerkdaten und WLANs, Schränke mit ihren Geräten und Verbindungen sowie beim Zusammenführen doppelter Geräte die entfernten Einträge. Wer löschen oder zusammenführen darf, regelt das Recht „Einträge in den Papierkorb legen“. |
| Service Desk | Tickets werden nicht gelöscht, nur geschlossen. Zeitbuchungen löscht nur, wer sie angelegt hat, oder ein Administrator, mit Eintrag im Verlauf. |
| Wissen | Einträge löscht nur, wer sie angelegt hat, oder ein Administrator. Das ist endgültig. |
| Runbooks | Durchläufe löschen nur Administratoren, weil der Nachweis mitgeht. |
| Dateiversand | Gelöschte Freigaben liegen im Papierkorb der App, abgelaufene werden regelmäßig entfernt. |
