# settings: Seitennavigation statt elf Reiter (2026-11-13, Paket W1-S)

Grundlage: UX-Audit A (Rahmen und Einstellungen). Eine Datenquelle für Navigation, Verzeichnis und Befehlspalette:
`shared/settings-index.js`. Neue Einstellungsseite = dort eintragen, sonst fehlt sie in Verzeichnis und Suche.

## Aufbau

| Gruppe | Bereich (Adresse) | Inhalt |
|---|---|---|
| Firma | Unternehmen (`#/unternehmen`) | Firmendaten, Logo, Geschäftszeiten, Absender und Signatur |
| Firma | Abrechnung (`#/abrechnung`) | Exportvorlagen |
| Kommunikation | E-Mail (`#/email`) | Konnektor (SMTP/IMAP, Microsoft 365 OAuth), Status, übersprungene Eingangsmails |
| Kommunikation | Chat-Kanäle (`#/chat`) | Teams, Slack, Mattermost, Webhook |
| Kommunikation | Benachrichtigungen (`#/benachrichtigungen`) | Admin-Vorgaben je Ereignis (E-Mail und In der App) |
| Zugänge | Benutzer (`#/benutzer`) | Konten, App-Zugang, Rollenzuweisung, Passwort, Deaktivieren |
| Zugänge | Rollen (`#/benutzer/rollen`, Unterpunkt) | Rechte je Rolle |
| Zugänge | Meine Rechte (`#/konto`) | eigene Rechte aus den Rollen (für alle sichtbar) |
| Integrationen | Microsoft 365 (`#/m365`) | App-Registrierung und Kunden-Tenants (nicht der Mail-Konnektor) |
| Apps | Kundenstamm (`#/kundenstamm`) | Nummernkreis, Papierkorb-Frist, Tags, Zusatzfelder |
| Apps | Alle Apps (`#/apps`) | Verzeichnis aller App-Einstellungen, aus der Datenquelle erzeugt |
| System | Schlüsselrotation (`#/system`) | Verschlüsselung der Geheimnisse, Rotationsstand (nur mit Rotationsprotokoll) |
| System | Protokoll (`#/protokoll`, `#/protokoll/alle`) | Änderungsprotokoll, zentrales Protokoll mit Hash-Kette |
| System | Ereigniszustellung (`#/ereignisse`) | Zustellung der Ereignisse je App, erneut zustellen |

Nicht-Administratoren sehen nur „Meine Rechte“ (keine Navigation). Auf Bildschirmen unter 900 px ersetzt eine
Auswahlliste mit Gruppen die Leiste, damit jeder Bereich ohne Seitwärtswischen erreichbar ist.

## Inventar alt → neu (nichts geht verloren)

| Alt (Reiter) | Funktion | Neu |
|---|---|---|
| Mein Konto | Tabelle Benachrichtigungen (E-Mail/App je Ereignis, „Zurück zur Vorgabe“) | **Profil → Benachrichtigungen** (war dort schon identisch vorhanden); settings verweist per Knopf „Profil bearbeiten“ |
| Mein Konto | Meine Rechte (aus Rollen) | Zugänge → **Meine Rechte** (`#/konto`, alte Adresse gilt weiter) |
| Unternehmen | Firma, Logo, Geschäftszeiten, Absender, Signatur, Marke/Domain (nur Anzeige) | Firma → **Unternehmen**, unverändert; Speichern jetzt über die schwebende Leiste statt Knopf am Seitenende (Logo-Upload bleibt sofort) |
| E-Mail | Konnektor-Formular, Status, Verbindung testen, Testmail, übersprungene Eingangsmails | Kommunikation → **E-Mail**; Speichern über die Leiste |
| E-Mail | aufklappbare Karte „Vorgaben für Benachrichtigungen“ | Kommunikation → **Benachrichtigungen** (eigener Bereich, gilt für E-Mail und App) |
| E-Mail | aufklappbare Karte „Verschlüsselung der Geheimnisse“ (inkl. „Jetzt umschlüsseln“) | System → **Schlüsselrotation** (oben); die Statuszeile „Verschlüsselung“ und die Fehlerleiste bleiben in E-Mail |
| Chat-Kanäle | Kanäle, Ereignisse je Kanal, Test | Kommunikation → **Chat-Kanäle**, unverändert |
| Benutzer & Rechte | Liste, Panel, Anlegen, App-Zugang (früher „Rechte → Module“), Rollenzuweisung, Konto | Zugänge → **Benutzer**; Begriffe: Spalte „Apps“, Abschnitt „App-Zugang“ |
| Rollen | Rollenliste, Rechte-Editor | Zugänge → Benutzer › **Rollen** (`#/rollen` leitet weiter); App-Blöcke eingeklappt mit Zähler „n von m“, Suche klappt Treffer auf |
| Werkzeuge | Kundenstamm (Nummernkreis, Papierkorb, Tags, Zusatzfelder) | Apps → **Kundenstamm** (`#/kundenstamm`) |
| Werkzeuge | „Weitere Werkzeuge“ (Linkliste, von Hand, teils veraltet) | Apps → **Alle Apps** (`#/apps`, `#/werkzeuge` leitet weiter): aus der Datenquelle erzeugt, ergänzt um Monitoring und die Apps ohne eigene Einstellungen |
| Abrechnung | Exportvorlagen | Firma → **Abrechnung**, unverändert |
| Microsoft 365 | App-Registrierung, Kunden-Tenants, Demo-Modus (inkl. Rücksprungadressen `#/m365/…`) | Integrationen → **Microsoft 365**, unverändert; Platzhalter-GUID entfernt, Umleitungs-URI volle Breite |
| System | Rotationsstand der Geheimnisse | System → **Schlüsselrotation**; Vorgabefilter „Braucht Aufmerksamkeit“ |
| Protokoll › Einstellungen | Änderungsprotokoll der Einstellungen | System → **Protokoll**; Prüfläufe der Hash-Kette standardmäßig ausgeblendet (Schalter) |
| Protokoll › Einstellungen | Karte „Ereignisse“ (Zustellung, erneut zustellen, Abweisungen) | System → **Ereigniszustellung** (`#/ereignisse`) |
| Protokoll › Alle Apps | zentrales Protokoll, Hash-Kette, Stand je App, Export | System → Protokoll › Alle Apps (`#/protokoll/alle`); „Stand je App“ eingeklappt; Klartext statt UUID/Rohschlüssel |

## Alte Adressen

`#/rollen` → `#/benutzer/rollen`, `#/werkzeuge` → `#/apps`. Alle übrigen Adressen sind unverändert (`#/konto`, `#/unternehmen`,
`#/email`, `#/chat`, `#/benutzer`, `#/abrechnung`, `#/m365[/…]`, `#/system`, `#/protokoll[/alle]`). Unbekannte oder nicht erlaubte Adressen
fallen auf den ersten sichtbaren Bereich zurück. Die Adresse wird per `replaceState` ersetzt, der Verlauf füllt sich nicht.

## Bewusst nicht in diesem Paket

- Geschäftszeiten und Signatur mit tickets zusammenlegen (eigener Auftrag).
- Rollen-Editor nutzt weiter seine eigene klebende Leiste (gleiches Aussehen), nicht die gemeinsame Komponente.
- Chat-Kanäle und Abrechnungs-Exportvorlagen speichern weiter im Dialog (Dialogform wie in tickets).
- Eingangsschalter „Eingehende Mails als Tickets übernehmen“ bleibt in E-Mail (Verschiebung nach tickets wäre app-übergreifend).

## Speichermuster

Formulare: schwebende Leiste „Ungespeicherte Änderungen · Verwerfen · Speichern“ (`shared/save-bar.js`, Katalog `shared/design.html`).
Schalter und Listen, die sofort wirken (Benachrichtigungs-Vorgaben, Tags, Zusatzfelder, Logo): Autosave mit Hinweis.
Beim Bereichswechsel mit ungespeicherten Änderungen fragt settings nach.

## Nachzug Integration (2026-11-13)

- Benutzer-Panel: Stammdaten, App-Zugang und Rollen sind ein Formular mit der gemeinsamen Speichern-Leiste; gespeichert
  wird nur der geänderte Teil (je Teil weiter eigener Endpunkt). Schließen mit ungespeicherten Änderungen fragt nach.
- Microsoft 365 › App-Registrierung: Speichern über die Leiste; „Anmeldung testen“ bleibt ein eigener Knopf.
- System › Schlüsselrotation ist für jeden Administrator sichtbar; die Karte „Verschlüsselung der Geheimnisse“
  (Jetzt umschlüsseln) hängt nicht mehr am Rotationsprotokoll, nur der Rotationsstand.
- Alle Apps: Adressen von tickets und doku auf die neue Gliederung umgestellt (Ortung ergänzt);
  `scripts/test/settings-index-routes.test.js` prüft jede Adresse gegen die Routen-Tabellen.
- Dashboard: Filter heißt wieder „Werkzeuge“ und zeigt dieselben Apps wie das Menü „Werkzeuge“ (Quelle TOOLBOX in
  `shared/app-shell.js`, zur Laufzeit `stackShell.toolboxSlugs()`).
