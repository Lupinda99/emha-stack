---
titel: Kunden
teil: apps
reihenfolge: 1
kurz: Kundenliste, Kundenakte, Ansprechpartner, Cockpit, Zusatzfelder, Import und Export im zentralen Kundenstamm.
---

[Kunden](app:customers) ist der zentrale Kundenstamm. Warum das die Mitte des ganzen Systems ist,
steht unter [So hängt alles zusammen](kapitel:zusammenhaenge).

# Kundenliste

Suche über Name, Kurzname, Nummer, Ort, E-Mail und Ansprechpartner. Filter nach Status (aktiv,
inaktiv, Interessent) und Tag. Der Status steht immer als Wort in der Liste.

# Kundenakte

| Bereich | Inhalt |
|---|---|
| Stammdaten | Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Anschrift, USt-ID, Logo |
| Ansprechpartner | Funktion, E-Mail, Telefon, Mobil, Notiz; genau ein Hauptkontakt; Portalzugang |
| Tags | aus der Vorschlagsliste mit Farbe oder frei |
| Zusatzfelder | vom Administrator festgelegte eigene Felder, etwa „Wartungsvertrag“ |
| Notizen | freier Text |
| Cockpit | je App eine Kachel mit Zahl und Link |
| Kundenportal | Schalter und Zugänge, siehe [Kundenportal einrichten](kapitel:kundenportal-einrichten) |
| Änderungsprotokoll | wer wann was geändert hat, auch aus anderen Apps heraus |

Von der Kundenakte führen Links zur **IT-Dokumentation**, zu den **Tickets** und zu
**Neues Ticket** für diesen Kunden.

# Wer darf was

Ansehen darf jeder. Anlegen, Bearbeiten, Ansprechpartner pflegen, neue Tags, Portal-Zugänge,
Import, Deaktivieren und Zusammenführen sind einzelne Rechte in den Rollen. Endgültiges Löschen,
Abgleich und die Einstellungen des Kundenstamms bleiben Administratoren vorbehalten.

# Import und Export

- **Import** (über „Import/Export“, nur mit Recht): Vorlage herunterladen, ausfüllen, erst **„Prüfen (nichts
  schreiben)“**, dann **„Importieren“**. Pflicht ist nur die Spalte `Name`. Kunden, die es schon
  gibt, werden übersprungen und gemeldet, nie überschrieben.
- **Export**: CSV mit Semikolon, direkt in Excel lesbar. Die Filter der Liste wirken mit.

# Zusammenführen

Wurde ein Kunde doppelt angelegt, führt jemand mit dem Recht dazu die beiden zusammen. Das **Ziel** behält
seine Nummer. Ansprechpartner, Tags, Notizen und leere Stammdaten wandern hinüber, und alle Apps
hängen ihre Daten auf das Ziel um. Die Vorschau zeigt vorher, was passiert. Ansprechpartner mit
Portalzugang verlieren ihn dabei (die Vorschau nennt sie). Rückgängig machen geht nicht.

# Einstellungen

Nummernkreis (Vorgabe `K-`), Papierkorb-Frist, Tag-Vorschläge mit Farbe und Zusatzfelder pflegt ein
Administrator zentral unter [Einstellungen](app:settings) → Werkzeuge → Kunden.
