---
titel: Kunden dokumentieren
teil: ablaeufe
reihenfolge: 3
kurz: IT-Dokumentation mit sechs Reitern, verschlüsselten Zugängen, Geräteakte, Schränken, Netzwerkplan, Fristen und Export.
---

Die [Dokumentation](app:doku) ist das Gedächtnis zu jedem Kunden: was steht wo, wie ist es
verbunden, wie kommt man drauf. Die Kundenliste ist eine Tabelle: je Kunde Kundennummer,
Doku-Stand, Geräte (wie viele offline), offene Alarme und letzte Änderung; bald ablaufende
Lizenzen und offene Vorschläge stehen klein unter dem Namen. Standardmäßig stehen die dringenden
Kunden oben (Alarme und nicht erreichbare Agenten zuerst); ein Klick auf einen Spaltenkopf oder
die Auswahl „Sortierung" ordnet anders. Die ganze Zeile öffnet den Kunden.

# Die sechs Reiter

Die Kundenseite hat die Reiter Überblick, **Geräte**, **IT-Doku**, Tickets, Alarme und
RMM-Einstellungen. Die IT-Doku ist unterteilt:

| Bereich | Inhalt |
|---|---|
| Netzwerk | Internetanschluss, IP-Plan, VLANs, Netzwerkplan, Verbindungen |
| Standorte & Schränke | Standorte anlegen und bearbeiten, Schränke |
| Benutzer | Mitarbeiter des Kunden, mit Off-/Onboarding-Checkliste |
| Microsoft 365 | synchronisierte Benutzer und Lizenzen |
| Zugänge | Zugangsdaten und Provider in einer Liste, Kategorie Provider/Anwendung/Portal/Sonstiges |
| Lizenzen & Verträge | Lizenzen mit Ablaufdatum |
| Assets | Verträge, Dienste und andere frei definierbare Datensätze |
| Dokumente | Fließtext wie Netzwerkübersicht, Backup-Konzept, Notizen |

Die Geräte (Server, Clients, Netzwerkgeräte, Drucker …) stehen im eigenen Reiter **Geräte**.

Für alle Datensätze gilt dasselbe: Tags, Datei-Anhänge, Verknüpfungen mit anderen Datensätzen,
Änderungsverlauf und Papierkorb. Ein gelöschter Datensatz liegt 30 Tage im Papierkorb, bevor er
endgültig verschwindet. Das gilt auch für Standorte (mit Netzwerkdaten und WLANs samt
Passwörtern), einzelne WLANs, Schränke, Schrankgeräte und getrennte Verbindungen. Zurückholen:
Werkzeuge → **Papierkorb**. Ein WLAN, dessen Standort selbst im Papierkorb liegt, kommt erst nach
dem Standort zurück; der Papierkorb sagt dann, was zuerst dran ist.

**Doppelte Geräte zusammenführen** (Geräte → Importieren → Doppel-Einträge finden): der behaltene Eintrag übernimmt
fehlende Felder, Verknüpfungen, Dokumente, Anhänge, Tags und einen RMM-Agenten der anderen. Die
anderen Einträge liegen danach im Papierkorb. Alte Links auf ihre Geräteakte (etwa aus einem
Ticket) führen automatisch zum behaltenen Gerät. Haben zwei Geräte je einen eigenen Agenten, lässt
sich die Gruppe erst nach dem Trennen eines Agenten zusammenführen.

# Passwörter und Zugänge

Passwörter in den Zugängen werden **verschlüsselt** gespeichert. Angezeigt werden sie maskiert, das
Auge deckt sie auf, der Knopf daneben kopiert.

- Wer Passwörter sehen und ändern darf, legt die Rolle fest. Ohne das Recht bleibt das Feld
  verdeckt.
- Das Passwort wird erst beim Klick auf das Auge oder auf Kopieren geladen, jedes Mal einzeln.
  Im Änderungsverlauf steht dann, wer welches Passwort wann aufgedeckt oder kopiert hat. Das gilt
  für Zugänge, Geräte, Benutzer, Lizenzen, WLANs und das Domänen-Admin-Passwort.
- Beim **Bearbeiten** bleibt das Passwortfeld leer. Lässt du es leer, bleibt das gespeicherte
  Passwort. Mit dem Auge lädst du es ins Feld, wenn du es ändern willst.
- **Frühere Passwörter**: Wird ein Passwort geändert, bleibt die alte Fassung verschlüsselt
  erhalten (die letzten 10). Du findest sie im Bearbeiten-Dialog unter „Frühere Passwörter“.
  Auch das Aufdecken einer alten Fassung steht im Verlauf.
- Der Ausdruck der IT-Dokumentation zeigt Passwörter nur als „hinterlegt“. Eine Fassung mit
  Passwörtern gibt es über „Alles exportieren“ oder das Notfallblatt mit Passwörtern. Dafür brauchst
  du das Exportrecht, und der Verlauf vermerkt „Export mit Passwörtern“.
- In **Dokumente** gehören keine Passwörter. Dafür sind die Zugänge da.

Beim Speichern prüft die Doku einige Felder: IP-Adressen (IPv4 oder IPv6, mehrere mit Komma,
oder „DHCP“), MAC-Adressen (jede übliche Schreibweise, gespeichert als `AA:BB:CC:DD:EE:FF`),
Netze in CIDR-Schreibweise (`192.168.10.0/24`), VLAN-IDs (1 bis 4094, je Kunde nur einmal) und
Datumsangaben. Ein alter Eintrag, der die Prüfung nicht besteht, bleibt lesbar und blockiert das
Speichern der übrigen Felder nicht — erst wenn du ihn änderst, muss er stimmen.

> [!gefahr] Passwörter nie per Mail oder Chat weitergeben. Für die Übergabe an Kunden gibt es
> Einmal-Links, siehe [Dateien und Passwörter übergeben](kapitel:dateien-und-passwoerter-uebergeben).

# Geräte und Geräteakte

Jedes Gerät hat eine **Geräteakte**: links die Liste aller Geräte des Kunden, rechts das gewählte
Gerät. Der Reiter **Überblick** zeigt Zustand, Auslastung mit Leistungsverlauf, Sicherheit, Fakten
und Aktivität; **Werkzeuge** (nur mit Agent) die Fernwartung; **Dokumentation** Zugänge, Schrank,
Tickets, Runbooks, Notfallplan, Überwachung und passendes Wissen (siehe [So hängt alles
zusammen](kapitel:zusammenhaenge#das-geraet-verbindet-die-technik)). Oben legst du ein Ticket an;
unter **Mehr** druckst du ein Etikett, lässt das Gerät überwachen oder zeigst es im Netzwerkplan.

Die Geräte eines Kunden stehen beim Kunden im Reiter **Geräte**: eine Liste, in der jede Maschine
genau einmal steht — dokumentierte Geräte, Agenten ohne Gerät („nur Agent“) und Schrankgeräte ohne
eigenen Eintrag („nur Schrank“). Filter Alle, Mit Agent, Ohne Agent, Probleme, Typ und Tag; Suche
(auch über die Adresse, `?q=`); je Zeile
Überwachung und offene Tickets. Darüber stehen Hinweise: Schrankgeräte, die zu einem Gerät passen
könnten, Agenten, die auf **Freigabe** warten, Neuanmeldungen und eingegangenes Inventar zum Prüfen.
Die Aktionen eines Agenten (Inventar/Messwerte jetzt, Dienst neu starten, Quarantäne,
Sperren, Deinstallieren, Befehle) stehen am Gerät im Block **Agent**; einen Neustart (sofort oder mit
Rückfrage an den Benutzer) startest du im Werkzeug **Benutzer › Neustart**, Aufwecken über den Knopf oben. Oben über der Liste: **Gerät
erfassen** und **Importieren** (Netzwerk-Scan, Excel-Import; Werkzeuge Doppel-Einträge finden,
Gerätetypen aus MAC nachtragen). Geräte ankreuzen öffnet die Sammelaktionen: Etiketten drucken,
Standort zuweisen (Entfernen der Zuordnung nur ausdrücklich), Tags vergeben, in den Papierkorb. Am Gerät selbst: **Bearbeiten** und **Standort
zuweisen**. Den kombinierten Geräte-Import (Windows/Scan/RMM) startest du im Kundenkopf
unter **Mehr → Daten importieren**.

**Excel-Mappe (alle Blätter)** (unter Importieren, in jeder IT-Doku-Liste und im Dialog **Daten
importieren**) liest eine ganze Excel-Dokumentation auf einmal: Geräte, Benutzer, Provider,
Zugangsdaten, Lizenzen und die Netzwerkangaben oben im Geräteblatt (Gateway, DNS, Domäne, Backup …).
Jedes Blatt wird nach Name oder Spalten zugeordnet, die Überschriftenzeile gesucht; vorbereitete
Vorlagezeilen ohne echten Eintrag (nur laufende Nummer, „-“, „xxx“) fallen heraus. In der Vorschau
ist alles editierbar und abwählbar, vorhandene Netzwerkangaben werden nur mit Haken überschrieben.
Die Datei wird nur auf dem eigenen Server gelesen, nichts geht an externe Dienste. Der Einzel-Import
**Excel-Import** einer Liste sucht sich ebenso das passende Blatt. Portal-Adressen bei den Zugängen
sind in der Liste klickbar.

Über alle Kunden zeigt **RMM → Lagebild → Alle Geräte** jedes Gerät mit Zustand (Offline, Kritisch,
Warnung, In Ordnung, mit Befunden), offenen Tickets, offenen Patches, Überwachung und Garantie. Diese
Liste kommt seitenweise
(100 je Seite); Suche (Name, IP, Seriennummer, Kunde) und Filter (Zustand: Alle, Mit Befund, Offline,
Kritisch, Warnung, In Ordnung; Typ, Standort, mit/ohne Agent bzw. Agent online, offener Alarm,
Neustart ausstehend) gelten für den ganzen Bestand und
stehen in der Adresse, sodass du eine gefilterte Liste als Lesezeichen ablegen kannst. Die Kachel
„Neustart ausstehend“ im RMM-Lagebild führt direkt dorthin.


# Schränke und Netzwerkplan

- **Schränke**: Höheneinheiten, Ports mit Beschriftung, Verbindungen auch zwischen Schränken,
  Patchliste, Fotos und QR-Codes. Ein Gerät im Schrank lässt sich mit dem Eintrag in der
  Geräteliste verknüpfen, dann gibt es nur eine Akte.
- **Netzwerkplan**: wird aus Geräten und Verbindungen gezeichnet und lässt sich als SVG oder PDF
  exportieren.
- **IP-Plan**: je Standort, aus den erfassten Geräten abgeleitet, zeigt belegte und freie
  Adressen.

# Fristen im Blick

Lizenzen, Verträge, Garantien und fällige Passwortwechsel haben Ablaufdaten. Die **Fristen-Leiste**
über den Reitern zeigt, was in den nächsten 90 Tagen fällig ist. Über alle Kunden zeigt es
**Mehr → Datenpflege → Fristen und Abläufe**; darunter stellen Admins die Vorlaufstufen der
Fristen-Erinnerungen ein. Erinnerungen kommen gestaffelt vorher als Sammelmail.

Ablaufdatum und Garantie nehmen `2026-12-31` oder `31.12.2026` an und speichern immer das erste
Format. Ein Datum, das es nicht gibt (etwa der 30. Februar), wird beim Speichern abgelehnt.

# Werkzeuge aus dem Bestand

- **Doku-Reifegrad**: eine Kennzahl, wie vollständig die Dokumentation eines Kunden ist.
- **Notfallblatt**: druckbare Übersicht mit oder ohne Passwörter. Wer es mit Passwörtern druckt,
  steht im Verlauf. Das ausführliche Notfallhandbuch liegt in einer eigenen App (siehe
  [IT-Notfall](kapitel:it-notfall)).
- **Off-/Onboarding-Checkliste** je Benutzer: erzeugt aus den Verknüpfungen eines Mitarbeiters
  (Konten, Geräte, Lizenzen) eine Aufgabenliste, nie mit Passwörtern.
- **Alles exportieren**: der ganze Kunde als ZIP oder PDF.

Notfallblatt, Netzwerkplan als SVG/PDF, Asset-CSV, Dokumente als PDF/Markdown und „Alles
exportieren“ brauchen das Recht **Exportieren**. Ohne das Recht fehlen diese Menüeinträge.

# Der Agent (Pilotbetrieb)

Auf Windows-Geräten der Kunden kann ein **Agent** laufen, der Inventar, Messwerte und
Prüfergebnisse an die Dokumentation meldet. Die Geräteakte zeigt dann Auslastung, installierte
Software und Patches, und das Monitoring kann darauf alarmieren. Der Agent ist im
**Pilotbetrieb** und noch nicht für die breite Verteilung an Kunden freigegeben. Befehle wie
Dienst- oder Geräteneustart sind eigene Rechte.

# Microsoft 365 abgleichen

Ist der Kunde in den [Einstellungen](app:settings) mit Microsoft 365 verbunden, stehen im Reiter
**Benutzer** unter der eigenen Liste die Konten aus seinem Tenant. Du siehst, ob ein Konto aktiv
ist, ob MFA eingerichtet ist (**✓ MFA**, **! ohne MFA**, **? unbekannt**), welche Lizenzen es hat,
welche Administratorrollen und wann es sich zuletzt angemeldet hat. Die Filter zeigen zum
Beispiel „Ohne MFA“ oder „Deaktiviert, aber lizenziert“. „Unbekannt“ heißt: Der Tenant hat kein
Entra ID P1, Microsoft liefert den MFA-Stand dann nicht.

Unter **Lizenzen & Verträge** stehen die gekauften Abonnements mit Menge und Verlängerungsdatum.
Die Übersicht des Kunden zeigt die Kachel **MFA x/y**, und Verlängerungen erscheinen unter
**Datenpflege → Fristen und Abläufe** und in den Fristen-Erinnerungen.

Der Abgleich läuft jede Nacht und auf Knopfdruck (**Jetzt abgleichen**). Er ändert deine
Dokumentation nie von selbst. Was abweicht, steht als **Vorschlag** da:

- **Neuer Benutzer**: Ein aktives, lizenziertes Konto ist noch nicht dokumentiert.
- **Verknüpfen**: Ein dokumentierter Benutzer hat dieselbe Adresse wie ein Konto.
- **Offboarding prüfen**: Ein verknüpftes Konto wurde im Tenant deaktiviert oder gelöscht.
  „Checkliste öffnen“ springt zum Benutzer mit seiner Offboarding-Checkliste.
- **Neue Lizenz** oder **Lizenz aktualisieren**: gekaufte Menge oder Verlängerung weicht ab.

**Übernehmen** legt an bzw. ändert genau das Beschriebene, **Ignorieren** blendet den Befund aus,
bis sich die Werte ändern. Mehrere neue Benutzer oder Lizenzen lassen sich auf einmal übernehmen.
Wie jeder Lauf ausging, steht im aufklappbaren **Abgleich-Protokoll**.

# Wer darf was

Lesen darf jeder mit Zugang zur Dokumentation. Schreiben, Passwörter sehen, Passwörter ändern,
Löschen, Exportieren und Microsoft 365 abgleichen sind einzelne Rechte in den Rollen. Näheres
unter [Benutzer und Rechte](kapitel:benutzer-und-rechte).
