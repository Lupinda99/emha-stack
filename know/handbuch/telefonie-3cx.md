---
titel: Telefonie (3CX) einrichten
teil: verwaltung
reihenfolge: 6
zielgruppe: admin
kurz: 3CX V20 mit dem Service Desk verbinden: Anrufer erkennen, Anrufe im Ticket protokollieren, Popup beim Klingeln, Kontakte anlegen und Click-to-Call.
---

Mit der 3CX-Anbindung erkennt der [Service Desk](app:tickets) Anrufer an ihrer Rufnummer, zeigt beim
Klingeln Kontakt, Kunde und offene Tickets und protokolliert jedes Gespräch am passenden Ticket.
Grundlage sind die **Rufnummern der Ansprechpartner im [Kundenstamm](app:customers)**: Wer dort keine
Nummer hat, wird nie erkannt. Deutsche Schreibweisen sind egal (0731 1234561, +49 731 1234561,
0049 731 1234561, mit Durchwahl).

# Was du bekommst

- **Anrufer erkennen:** 3CX fragt beim Klingeln nach der Rufnummer und zeigt den Namen des Kontakts
  samt Firma an.
- **Nach einem Neustart:** der Service Desk holt zuerst alle Ansprechpartner aus dem Kundenstamm, bevor er Anrufer sucht; bekannte Anrufer werden also auch direkt nach einem Update erkannt.
- **Anruf-Popup:** eine Seite im Service Desk mit Kontakt, Kundenakte, offenen Tickets und dem Knopf
  **„Neues Ticket für diesen Anrufer“**.
- **Anruf-Journal:** endet ein Gespräch, landet ein Eintrag am letzten offenen Ticket des Kontakts
  oder ein neues Ticket (einstellbar). Richtung, Dauer, Nebenstelle und Nummer stehen dabei.
- **Tätigkeitsvorschlag:** aus der Dauer wird ein Vorschlag „Als Tätigkeit buchen (6 min)“ in der Karte
  **Telefonate** der Ticketakte. **Abgerechnet wird nichts von allein**: erst dein Klick erfasst die
  Tätigkeit (mit der Vorgabe-Zeitart des Vertrags, änderbar wie jede Tätigkeit).
- **Kontakt anlegen (optional):** ein im 3CX-Client neu angelegter Kontakt entsteht im Kundenstamm.
- **Click-to-Call:** Rufnummern in Ticketakte, Kundenakte und Popup sind `tel:`-Links.

# Einrichten

Die Seite dafür heißt **Telefonie (3CX)**: im Service Desk **Einstellungen → Allgemein → Telefonie (3CX)**
(nur für Administratoren).

1. **3CX-Anlage anlegen.** Name (z. B. „3CX Hauptstelle“), Anruf-Journal, Umgang mit unbekannten
   Anrufern, Kontaktanlage ja/nein. Den **API-Schlüssel** kopierst du sofort: Er wird **nur einmal**
   angezeigt (maskiert, mit Auge und Kopieren-Knopf). Danach gibt es ihn nur noch als Hash; ein
   verlorener Schlüssel wird durch **Neuen Schlüssel erzeugen** ersetzt (der alte gilt sofort nicht mehr).
2. **Vorlage herunterladen:** Knopf „CRM-Vorlage (XML) herunterladen“ auf derselben Seite. Die Adresse
   deines Service Desk steht schon in der Datei.
3. In der **3CX-Admin-Konsole** unter *Integrationen → CRM → Hinzufügen* die XML-Datei als Vorlage
   importieren.
4. Im Feld **API-Schlüssel** den Schlüssel aus Schritt 1 eintragen. **„Anrufe im Service Desk
   protokollieren“** nach Wunsch ein- oder ausschalten und speichern.
5. Mit dem **Test**-Knopf eine Rufnummer eines Ansprechpartners prüfen. Trifft es, erscheint Name und
   Firma. Sonst fehlt die Nummer im Kundenstamm, oder der Schlüssel stimmt nicht.
6. **Popup beim Klingeln:** im 3CX-Client bzw. in der Client-Vorgabe die Adresse aus der Seite
   **Popup-Adresse für den 3CX-Client** eintragen (endet auf `?number=%CallerNumber%`; 3CX setzt die
   Nummer selbst ein). Wer den Popup öffnet, muss im Service Desk angemeldet sein.
7. **Click-to-Call:** den 3CX-Client (oder die 3CX-Erweiterung im Browser) als Standard-App für
   `tel:`-Links festlegen.

# Was mit einem Anruf passiert

Einstellung **Anruf-Journal** je Anlage:

| Einstellung | Wirkung |
|---|---|
| Am letzten offenen Ticket vermerken, sonst neues Ticket | Vorgabe. Interner Kommentar am jüngsten offenen Ticket **dieses Ansprechpartners**, gibt es keins, entsteht ein Ticket mit Quelle „Telefon (3CX)“. |
| Nur am letzten offenen Ticket vermerken | Nie ein neues Ticket; ohne offenes Ticket steht der Anruf nur im Anrufprotokoll. |
| Immer ein neues Ticket anlegen | Jeder Anruf ein eigenes Ticket. |
| Nicht protokollieren | 3CX-Berichte werden angenommen und verworfen. |

Dazu gelten:

- **Verpasste und nicht angenommene Anrufe** kannst du getrennt ein- oder ausschalten.
- **Unbekannte Anrufer:** entweder nur ins Anrufprotokoll (Vorgabe, gegen Werbeanrufe) oder als Ticket
  beim Kunden „Unzugeordnet“.
- Passt eine Nummer zu Ansprechpartnern **verschiedener Kunden**, wird sie **keinem** zugeordnet.
- Das Ticket bekommt den Mitarbeiter als Zuständigen, dessen E-Mail-Adresse zur Nebenstelle in 3CX
  passt (der Mitarbeiter muss den Service Desk einmal geöffnet haben).
- Meldet 3CX denselben Anruf zweimal, entsteht nichts doppelt.
- Der Ticketverlauf zeigt jeden Anruf („Anruf von +49 … (eingehend, 05:12 min, Nebenstelle 105)
  protokolliert“) und später die daraus erfasste Tätigkeit.

Die letzten 25 Anrufe stehen auf der Seite **Telefonie (3CX)** unter „Letzte Anrufe“.

# Sicherheit und Datenschutz

- 3CX ruft den Service Desk **serverseitig** auf, ohne Anmeldung. Deshalb ist genau dieser Pfad
  (`/api/public/3cx/…`) offen und durch den **API-Schlüssel je Anlage** geschützt. Alles andere bleibt
  hinter der Anmeldung. Falsche Schlüssel werden je Adresse gedrosselt.
- Schalte eine Anlage auf **inaktiv** oder lösche sie, sperrt das 3CX sofort aus.
- Rufnummern und Namen im Anrufprotokoll sind personenbezogen. Wird ein Ansprechpartner im Kundenstamm
  anonymisiert oder ein Kunde endgültig gelöscht, verschwinden sie auch hier (Name und Nummer werden
  ersetzt; Zeit, Richtung und Dauer bleiben).

# Wenn etwas nicht klappt

- **Kein Treffer beim Test:** Nummer im Kundenstamm unter Telefon oder Mobil eintragen; mit Durchwahl
  gilt sie zusammengezogen (0731 1234-561 = 07311234561).
- **„Zuletzt gesehen: noch nie“:** 3CX erreicht den Service Desk nicht oder nutzt einen anderen
  Schlüssel. Schlüssel neu erzeugen und in 3CX eintragen.
- **Anrufe erscheinen nicht am Ticket:** Journal in der Anlage auf „Nicht protokollieren“?
  In 3CX „Anrufe im Service Desk protokollieren“ eingeschaltet?
- **Änderung an der Vorlage in 3CX wirkt nicht:** 3CX lädt Vorlagen beim Start des Dienstes; nach einem
  erneuten Import den 3CX-Dienst neu starten.
