---
titel: Der Assistent und die Übergabe
teil: einstieg
reihenfolge: 5
kurz: Wie der Assistent Aktionen anderer Apps vorbereitet — Wissenseintrag aus einem Ticket, Etikett für ein Gerät, Runbook starten, Freigabe erstellen — und warum du am Ende immer selbst speicherst.
---

In den meisten Apps sitzt oben in der Kopfleiste, neben der Suche, der **Assistent** (Sprechblasen-Symbol). Er kennt die Aktionen
seiner eigenen App und, seit der Übergabe, auch die der anderen. Du musst nicht wissen, in
welcher App etwas liegt: du schreibst, was du erreichen willst, der Assistent sagt, wo es geht.

# Zwei Arten von Vorschlägen

**In der eigenen App.** Er zeigt eine Karte mit dem, was passieren würde („Ticket für Musterbau
anlegen“), und nach deinem Klick auf *Ausführen* passiert es. Das ist der bekannte Weg.

**In einer anderen App: die Übergabe.** Gehört die Aktion in eine andere App, führt der Assistent
nichts aus, auch nicht im Hintergrund. Er zeigt eine Karte mit dem Hinweis **„Öffnet Wissen“**
(oder „Öffnet Etiketten“ …) und dem Knopf **„Weiter in Wissen“**. Ein Klick öffnet die andere
App im selben Tab, mit **vorbefüllten Feldern** und der Zeile *Vorbefüllt aus …*. Du prüfst, ergänzt
und speicherst dort selbst — mit deiner eigenen Anmeldung und deinen eigenen Rechten. Der
Assistent hat nie mehr Rechte als du.

Die Karte nennt genau die Felder, die wirklich mitgehen, z. B. **„Vorbefüllt: Titel, Kunde, Gerät“**.
Steht dort keine *Beschreibung*, bleibt sie im Formular leer. Konnte der Assistent ein Gerät oder
einen Kunden nicht eindeutig zuordnen, sagt es eine Zeile darunter („Gerät „Toaster“ habe ich nicht
zugeordnet – bitte im Formular wählen“); bei mehreren Treffern fragt er nach. Sehr lange Texte kürzt
er auf die Länge, die das Formular aufnimmt.

> [!tipp] Die Karte kannst du mit *Verwerfen* wegklicken, nichts ist dann passiert. Unter
> *Ziel* auf der Karte steht die genaue Adresse samt Feldern, falls du nachsehen möchtest.

# Beispiel: aus einem Ticket einen Wissenseintrag machen

1. Du hast Ticket T-1035 „Drucker druckt nicht“ gelöst und öffnest im Service Desk den Assistenten.
2. Du schreibst: *„Lege zu T-1035 einen Wissenseintrag an: Spooler neu starten und Treiber neu
   installieren.“*
3. Der Assistent zeigt die Karte **Öffnet Wissen** mit dem Titel *Wissenseintrag anlegen*.
4. Du klickst **Weiter in Wissen**. {{MARKE}} öffnet das [Wissen](app:know) im selben Tab, der Editor ist
   offen, Titel, Text, Kunde und der Bezug *Aus Ticket #1035* stehen schon drin, darüber die Zeile
   *Vorbefüllt aus Service Desk · T-1035*.
5. Du klickst wie gewohnt auf *Strukturieren lassen*, prüfst die Vorschau und speicherst. Erst jetzt
   gibt es den Eintrag.

Der aktive **Kunde** bleibt dabei erhalten. Mit dem Zurück-Knopf des Browsers kommst du ins Ticket
zurück.

> [!tipp] **Anlegen oder Entwurf?** Sagst du *„anlegen“*, *„erstellen“* oder *„lege … an“*, öffnet der
> Assistent den Editor im Wissen (Übergabe) — den Text dafür entwirft er aus dem Ticket. Sagst du
> *„entwirf“*, *„formuliere“* oder *„bereite … vor“*, schreibt er den Entwurf nur in den Chat. Steht
> ein Ticket offen, reicht *„Lege dazu einen Wissenseintrag an“*; die Beispiele im Assistenten nennen
> dann dieses Ticket.

Auf der **Geräteseite** der Dokumentation genügt entsprechend *„Lege ein Ticket zu diesem Gerät an“*:
Gerät und Kunde gehen mit, das Ticketformular im Service Desk öffnet sich vorbefüllt. Nennst du kein
Problem, bleiben Titel und Beschreibung leer (die Karte sagt dann *„Vorbefüllt: Kunde, Gerät“*), der
Cursor steht im Titelfeld und du tippst den Betreff selbst. Nur wenn Gerät oder Kunde unklar sind, fragt
der Assistent nach.

# Was der Assistent übergeben kann

Du siehst nur Aktionen, für die du das nötige Recht hast. Fehlt es, schlägt der Assistent die
Aktion gar nicht erst vor.

| Aktion | Öffnet | Was vorbefüllt wird | Nötiges Recht |
|---|---|---|---|
| Wissenseintrag anlegen | [Wissen](app:know) | Titel, Text, Kunde, Ticketbezug | Einträge anlegen und bearbeiten |
| Ticket anlegen | [Service Desk](app:tickets) | Kunde, Gerät; Titel und Beschreibung, wenn du ein Problem nennst | Tickets anlegen |
| Tickets eines Kunden öffnen | [Service Desk](app:tickets) | Kundenfilter | — |
| Etikett drucken | [Etiketten](app:labels) | Gerät des Kunden aus der Dokumentation, oder Aufdruck und Zusatzzeile | Etiketten erzeugen und drucken |
| Runbook starten | [Runbooks](app:runbooks) | Betreff, Kunde, Gerät | Durchläufe starten und abarbeiten |
| Datei freigeben | [Dateiversand](app:share) | Titel, Kunde, Ticketnummer (die Datei wählst du selbst) | Freigaben und Upload-Links anlegen |
| Monitoring eines Kunden öffnen | [Monitoring](app:status) | Kundenfilter | — |
| Gerät oder Dokumentation eines Kunden öffnen | [Dokumentation](app:doku) | Kunde, Gerät | — |
| Kundenakte öffnen, Kunden anlegen | [Kunden](app:customers) | Kunde (nur öffnen) | Kunden anlegen (nur für „Kunden anlegen“) |

> [!hinweis] Der Assistent der Wissensdatenbank (Sprechblase) beantwortet Fragen aus den
> gespeicherten Einträgen und macht keine Übergabe. Und: **Passwörter gehören nie in den
> Assistenten.** Für eine sichere Übergabe nutzt du {{MARKE}} unter
> [Dateien und Passwörter übergeben](kapitel:dateien-und-passwoerter-uebergeben).

# Wenn etwas fehlt oder nicht klappt

- **Keine Karte, nur Text.** Der Assistent hat die Anfrage nicht eindeutig verstanden oder die
  Aktion gibt es nicht. Formuliere konkreter, am besten mit Ticketnummer oder Kundenname.
- **Aktion fehlt in der Liste.** Dir fehlt das nötige Recht (siehe Tabelle). Rechte vergibt die
  Administration in den Einstellungen unter *Rollen*.
- **Ein Feld ist leer.** Es stand nicht in der Zeile *Vorbefüllt: …* der Karte — der Assistent hatte
  dafür keine Angabe oder konnte sie nicht zuordnen (dann steht ein Hinweis auf der Karte). Trag es
  von Hand ein; fehlt im Formular die Zeile *Vorbefüllt aus …* ganz, kam die Übergabe nicht an.
- **„Abgelehnt“ im Chat.** Die Karte hätte auf ein Ziel außerhalb dieser Installation gezeigt. Es
  wurde nichts geöffnet; melde es der Administration.
