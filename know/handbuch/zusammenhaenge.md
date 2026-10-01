---
titel: So hängt alles zusammen
teil: einstieg
reihenfolge: 3
kurz: Der Kundenstamm als Mitte, die Geräteseite als Knoten der Technik und alle Querverbindungen zwischen den Apps.
---

Die Apps sind keine Inseln. Zwei Dinge halten sie zusammen: der **Kunde** und das **Gerät**.

<figure class="hb-diagram">
<svg viewBox="0 0 770 432" role="img" aria-labelledby="dz-t dz-d">
<title id="dz-t">Der Kundenstamm in der Mitte der Apps</title>
<desc id="dz-d">Der Kundenstamm ist mit Service Desk, Dokumentation, Monitoring, Wissen, Notfallhandbuch, Runbooks, Dateiversand und Kundenportal verbunden. Das Kundenportal ist gestrichelt, weil Kunden es von außen erreichen.</desc>
<line class="e strong" x1="385" y1="215" x2="145" y2="56"/>
<line class="e strong" x1="385" y1="215" x2="385" y2="56"/>
<line class="e strong" x1="385" y1="215" x2="625" y2="56"/>
<line class="e strong" x1="385" y1="215" x2="145" y2="216"/>
<line class="e strong" x1="385" y1="215" x2="625" y2="216"/>
<line class="e strong" x1="385" y1="215" x2="145" y2="376"/>
<line class="e strong" x1="385" y1="215" x2="385" y2="376"/>
<line class="e strong" x1="385" y1="215" x2="625" y2="376"/>
<line class="e" x1="230" y1="56" x2="300" y2="56"/>
<line class="e" x1="470" y1="56" x2="540" y2="56"/>
<g class="n"><rect x="60" y="30" width="170" height="52" rx="8"/><text x="145" y="52" text-anchor="middle">Service Desk</text><text class="sub" x="145" y="70" text-anchor="middle">Tickets, Zeit, Verträge</text></g>
<g class="n"><rect x="300" y="30" width="170" height="52" rx="8"/><text x="385" y="52" text-anchor="middle">Dokumentation</text><text class="sub" x="385" y="70" text-anchor="middle">Geräte, Zugänge, Netze</text></g>
<g class="n"><rect x="540" y="30" width="170" height="52" rx="8"/><text x="625" y="52" text-anchor="middle">Monitoring</text><text class="sub" x="625" y="70" text-anchor="middle">Alarme, Statusseiten</text></g>
<g class="n"><rect x="60" y="190" width="170" height="52" rx="8"/><text x="145" y="212" text-anchor="middle">Wissen</text><text class="sub" x="145" y="230" text-anchor="middle">Problem und Lösung</text></g>
<g class="n hub"><rect x="290" y="178" width="190" height="74" rx="10"/><text x="385" y="208" text-anchor="middle" font-weight="600">Kunden</text><text class="sub" x="385" y="228" text-anchor="middle">Kundenstamm: Name, Nummer,</text><text class="sub" x="385" y="242" text-anchor="middle">Ansprechpartner, Logo</text></g>
<g class="n"><rect x="540" y="190" width="170" height="52" rx="8"/><text x="625" y="212" text-anchor="middle">Notfallhandbuch</text><text class="sub" x="625" y="230" text-anchor="middle">Notfallkarte, Wiederanlauf</text></g>
<g class="n"><rect x="60" y="350" width="170" height="52" rx="8"/><text x="145" y="372" text-anchor="middle">Runbooks</text><text class="sub" x="145" y="390" text-anchor="middle">Checklisten mit Nachweis</text></g>
<g class="n"><rect x="300" y="350" width="170" height="52" rx="8"/><text x="385" y="372" text-anchor="middle">Dateiversand</text><text class="sub" x="385" y="390" text-anchor="middle">Freigaben je Kunde/Ticket</text></g>
<g class="n pub"><rect x="540" y="350" width="170" height="52" rx="8"/><text x="625" y="372" text-anchor="middle">Kundenportal</text><text class="sub" x="625" y="390" text-anchor="middle">von außen, für Kunden</text></g>
</svg>
<figcaption>Jede App holt sich den Kunden aus dem Kundenstamm. Gestrichelt: von außen für Kunden erreichbar.</figcaption>
</figure>

# Der Kundenstamm ist die Mitte

Jeder Kunde existiert **genau einmal**, in [Kunden](app:customers). Dort stehen Name,
Kundennummer (`K-1001`, `K-1002` …), Anschrift, Ansprechpartner mit genau einem Hauptkontakt, Tags,
Notizen und das Kundenlogo.

- Alle anderen Apps halten nur eine **Kopie** der Kundenliste und gleichen sie etwa jede Minute
  ab. Benennst du einen Kunden in Kunden um, heißt er kurz danach überall so.
- Legst du in einer anderen App einen Kunden an (etwa im Service Desk), landet er ebenfalls im
  Kundenstamm. Es entsteht kein zweiter Kunde.
- Ist der Kundenstamm einmal nicht erreichbar, arbeiten die anderen Apps mit ihrer Kopie weiter.
- Die **Kundenakte** zeigt im **Cockpit** je App eine Kachel: offene Tickets, Geräte, Alarme,
  aktive Freigaben und so weiter, jeweils mit Link dorthin. Antwortet eine App nicht, steht
  „nicht erreichbar“ in der Kachel, der Rest der Seite funktioniert.
- Das **Kundenlogo** aus der Kundenakte steht rechts oben in allen PDFs und Druckansichten
  (Leistungsnachweis, IT-Dokumentation, Notfallhandbuch, Wissenseintrag …), links unser eigenes
  Logo aus den Einstellungen.

Von jeder Kundenseite aus kommst du mit einem Klick zu **Kundenakte**, **IT-Dokumentation**,
**Tickets** und **Neues Ticket** desselben Kunden.

# Das Gerät verbindet die Technik

Für ein Gerät gibt es in der [Dokumentation](app:doku) die **Geräteseite** (früher Geräteakte). Sie ist
für ein Gerät, was die Kundenakte für einen Kunden ist: eine Seite, auf der alles zusammenläuft. Du
erreichst sie mit einem Klick auf die Zeile in der Gerätetabelle, aus den Favoriten oder aus „Zuletzt
besucht“.

- Stammdaten, Standort, IP-Adresse, Garantie
- Zugangsdaten des Geräts (maskiert, mit Aufdecken und Kopieren)
- Messwerte, Inventar und Werkzeuge (Fernsteuerung, Terminal, Skripte …), wenn ein Agent darauf läuft
- **Tickets** zu diesem Gerät aus dem Service Desk
- **Überwachung** aus dem Monitoring
- **Runbooks**, die für dieses Gerät gelaufen sind
- **Notfallplan**: ob und an welcher Stelle das Gerät im Notfallhandbuch steht
- **Wissen**: passende Einträge aus der Wissensdatenbank
- Dokumente, Anhänge und der Änderungsverlauf

Diese Zusammenhänge stehen im Reiter **Dokumentation** der Geräteseite; der **Überblick** zeigt
daneben Zustand, Leistung, Alarme und Aktivitäten. Von der Geräteseite aus legst du ein **Ticket
an** (Gerät ist schon ausgewählt, Knopf oben rechts) und findest im Menü **Aktionen** „Etikett
drucken“, „in der Netzwerkanalyse prüfen“ und „im Monitoring überwachen“. Die Geräte eines Kunden
stehen beim Kunden im Reiter „Geräte“; alle Geräte aller Kunden zeigt die Seitenleiste unter „Geräte“
(über „Spalten wählen“ lassen sich etwa Überwachung und Garantie bis zuschalten). Wie Tabelle und
Seite aufgebaut sind, steht unter
[Geräte und Geräteseite](kapitel:kunden-dokumentieren#geraete-und-geraeteseite).

Ein Gerät im Serverschrank und derselbe Eintrag in der Gerätetabelle lassen sich **verknüpfen**.
Danach gibt es nur noch eine Geräteseite dafür.

# Querverbindungen im Überblick

| Von | Nach | Was passiert |
|---|---|---|
| Service Desk | Dokumentation | Im Ticket „Gerät zuordnen“: das betroffene Gerät wird verlinkt, nicht kopiert. |
| Service Desk | Wissen | Die Ticketakte zeigt in der Karte „Hilfen“ „Passendes Wissen“. Über das Menü „Aktionen“ → „Als Wissensartikel übernehmen …“ entsteht aus einem gelösten Ticket ein KI-Entwurf, „Aus Ticket dokumentieren“ öffnet einen leeren Eintrag mit Titel und Kunde. Bei ausführlicher Lösung bietet die Karte „Wissen sichern?“ das von selbst an, Passwörter und Schlüssel werden vorher entfernt. Der Entwurf ist intern und steht sofort unter „Prüfung fällig“. Der Eintrag zeigt danach „Entstanden aus Ticket T-…“. |
| Service Desk | Runbooks | „Runbook empfehlen“ bzw. „Runbook starten“ in der Karte „Hilfen“, wenn eine Regel zur Ticket-Kategorie passt. Gestartet wird nur auf Klick. |
| Service Desk | Dateiversand | „Datei sicher teilen“ öffnet eine Freigabe mit Kunde und Ticket vorbelegt. Die Ticketakte listet die Freigaben zum Ticket. |
| Service Desk | Kundenportal | Tickets von Kunden mit Portal erscheinen dort. Ältere Tickets gibt der Schalter „Im Kundenportal sichtbar“ einzeln frei. |
| Dokumentation | Notfallhandbuch | Im Notfallhandbuch holt „Aus doku übernehmen“ Ansprechpartner, kritische Systeme, Internet, Backup und Dienstleister, nie Passwörter. |
| Dokumentation | Etiketten | „Etikett drucken“ in den Aktionen der Geräteseite übernimmt das Gerät. Der QR-Code auf dem Etikett führt nach der Anmeldung auf die Scan-Seite des Geräts (Zustand, Alarme, Ticket anlegen, Fernzugriff, Zur Geräteakte). |
| Netzwerkanalyse | Monitoring | Eine einmalige Prüfung lässt sich als dauerhafter Monitor übernehmen. |
| Monitoring | Service Desk | „Ticket anlegen“ auf einer Alarmkarte öffnet ein vorbelegtes Ticket (Kunde, Titel, Quelle Monitoring). |
| Kunden | alle | Umbenennen, Zusammenführen und Papierkorb wirken in allen Apps. |
| Einstellungen | alle | Firmendaten, Logo und E-Mail-Versand gelten für alle Apps. |

# Was Kunden von außen sehen

Kunden haben kein Konto bei uns. Sie erreichen nur die Teile, die wir ihnen gezielt als Link geben:

- das **Kundenportal** mit ihren Tickets (Anmeldung per E-Mail-Link),
- das **Meldeformular** und den **Statuslink** eines Tickets aus dem Service Desk,
- die **Statusseite** ihrer überwachten Dienste aus dem Monitoring,
- **Freigaben** und **Datei-Anfragen** aus dem Dateiversand,
- **Einmal-Links** für Passwörter,
- einzelne **Freigabelinks** auf Wissenseinträge.

Alles andere ist nur mit Anmeldung erreichbar. Was Kunden davon wissen müssen, steht im Teil
[Für Kunden](kapitel:kunden-stoerung-melden).

# Löschen wirkt überall

Ein Kunde wird nie sofort gelöscht, sondern in den **Papierkorb** gelegt. Er verschwindet dann aus
allen Listen, seine Tickets, Dokumente und Messwerte bleiben aber erhalten. Nach 30 Tagen (in den
Einstellungen änderbar) löscht der Kundenstamm ihn endgültig, und **jede App entfernt dann alle
ihre Daten zu diesem Kunden**. Das lässt sich nicht rückgängig machen. Einzelheiten stehen unter
[Papierkorb und Löschen](kapitel:papierkorb-und-loeschen).
