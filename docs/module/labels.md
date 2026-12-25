# labels — Etiketten mit QR- und Barcode

## Zweck

labels erzeugt druckfertige Etiketten für die Asset-Beschriftung beim Kunden: Geräteaufkleber mit
QR-Code oder Barcode, WLAN-Zugangsetiketten, Kabel- und Patchfeld-Beschriftung. Ausgabe als PDF für
Bogenetiketten (Zweckform, Herma, Avery) oder als Datei für Etikettendrucker (Brother, Dymo, Zebra).
labels speichert keine Etikettendaten selbst — jede Anfrage wird erzeugt und ausgeliefert, fertig.
Eine Ausnahme: das Druckprotokoll merkt sich WER WANN WAS (Typ + Anzahl + ein kurzer Beispielwert)
gedruckt hat, nie den vollen Etiketteninhalt (siehe Funktionen).

## Für wen

Mitglieder der Authentik-Gruppe `tool-labels` (Superuser immer), typischerweise Technik vor einem
Vor-Ort-Einsatz. Rechte aus den Rollen (Einstellungen → Rollen, seit Re-Audit R4 Paket labels-1;
Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren
Einstellungen): `labels.drucken` (Etiketten erzeugen/drucken, CSV einlesen) und `labels.vorlagen`
(Vorlagen anlegen, ändern, löschen, importieren/exportieren, Druckprotokoll einsehen) — beide ohne
Rolle an, wie vor der Rollenverwaltung.

## Erste Schritte

1. Art wählen: Asset (Gerät mit Inventarnummer), Seriennummer, Text, Link, WLAN, Kontakt (vCard),
   Kabel oder Patchfeld-Streifen; bei den meisten Arten zusätzlich den Code (QR, Barcode …).
2. Format wählen: Bogen (z. B. Zweckform 3652, 3490, 4780; Avery L7160/L7163; Herma) oder Rolle/Band
   (Brother DK/TZe, Dymo). „Freies Blatt" zum Ausschneiden geht immer.
3. Einträge eingeben, als Serie erzeugen (Start, Ende, Schrittweite, führende Nullen) oder als
   CSV importieren (unvollständige Zeilen werden übersprungen).
4. Optional Logo und Kunde setzen.
5. PDF herunterladen und in Originalgröße drucken. Beim ersten Mal das **Kalibrier-PDF** drucken,
   die Lage prüfen und bei Bedarf den Versatz (X/Y in mm) nachstellen.

## Funktionen

- Codes: QR, Code 128, Code 39, EAN-13, DataMatrix; QR-Inhalte auch als WLAN-Zugang
  (`WIFI:`-Format, das Handy-Kameras direkt verstehen) oder Link.
- Patchfeld-Streifen: ein durchgehendes Band mit fortlaufender Portnummerierung (bis 96 Ports) oder mit eigenen Aufdrucken je Port
  (eine Zeile je Port, höchstens 20 Zeichen). Bei eigenen Aufdrucken gilt eine Schriftgröße für den ganzen Streifen, nie unter 6 pt:
  passt der längste Text nicht in den Portabstand, druckt labels nicht, sondern nennt den nötigen Abstand (`POST /api/labels/patch-pdf`, `labels: []`).
- **Kabel-Etikett mit Nummer**: Feld „Nr.“ (höchstens 20 Zeichen), groß über (ab 15 mm Band) bzw. vor „von -> nach“. „Stück je Kabel“ 1 oder 2
  (zwei = beide Enden, das zweite Etikett nennt die andere Richtung), „Nur die Nummer drucken“ gilt für den ganzen Druck (Zeilen ohne Nummer
  drucken weiter ihren Text). Anfrage: `entries[].nr`, `cableCopies`, `cableOnlyNumber`. CSV kennt die Spalte „Nummer“/„Kabelnummer“/„Nr.“.
  Das Druckprotokoll nennt bei Kabeln mit Nummer nur „Nr. <Nummer>“. Kabel-Etiketten gibt es nur auf Endlosband, ZPL nur auf Einzeletiketten:
  beides zusammen lehnt der Server ab.
- **Text-Etiketten auf schmalem Band** (Dose, Gerätename, Lagerplatz): die Zeilen werden so klein, dass sie zusammen auf die Bandbreite passen; unter 5 pt
  stehen sie hintereinander in einer Zeile (`renderTextCell`). Jedes Etikett bleibt auf seiner einen Seite.
- **Zeilenobergrenze**: Kabel und Netzwerkdosen bis 1000 Zeilen je Durchgang (zwei Stück je Kabel ergeben bis 2000 Etiketten), alle anderen Arten 200.
  Gemessen (lokal, Endlosband 12 mm): 1000 Kabel mit zwei Stück erzeugen als PDF in unter einer Sekunde (1,7 MB), die Auswahl- und Zeilenliste im Browser
  mit 1000 Zeilen baut sich in rund einer Sekunde auf. PNG (jedes Etikett einzeln über Ghostscript, Zeitlimit 60 s) geht bis 400 Etiketten
  auf einmal (`MAX_PNG_LABELS`), darüber nennt der Server PDF als Weg.
- Export für Etikettendrucker: PNG (Brother/Dymo-Software, mehrere als ZIP) und ZPL für
  Zebra-Drucker (feste Formate, 203 dpi).
- **Vorlagen**: Typ, Format, Layout, Logo und Kunde speichern („Als Vorlage speichern“), laden, duplizieren, als Datei
  exportieren/importieren. Laden, Duplizieren, Exportieren, Importieren und Löschen liegen im Menü „⋯“ neben der Vorlagenauswahl
  (Löschen als letzter, roter Eintrag); gesperrte Einträge sind gedämpft. Kunden kommen aus dem Kundenstamm (Freitext bleibt möglich); Vorlagen
  von Kunden mit Status „inaktiv" oder im Papierkorb erscheinen nicht in der Auswahl, der
  Kundenname ist der aktuelle.
- **Kabel, Dosen und Patchfelder aus der Dokumentation**: dieselbe Fläche („Mehr › Aus Dokumentation übernehmen“) kann für Kabel-Etikett,
  Netzwerkdose und Patchfeld-Streifen die Verkabelung eines Kunden holen (`GET /api/doku/cabling?customerId=`, gleiche Rechteprüfung wie die Geräte:
  nur `admins`/`tool-doku`, Antworten `noAccess`/`available`/`notFound`; Dienstpfad `GET /api/internal/customers/:centralId/cabling` in doku, nur für labels).
  `lib/doku-proxy.js cabling()` bringt jede Zeile auf eine feste Form (einzeilig, gekürzt) und begrenzt auf 5000 Kabel, 5000 Dosen, 500 Patchfelder à 96 Anschlüsse;
  was darüber liegt, wird gekürzt und in der Antwort als `truncated` gemeldet. In der Fläche: Kunde, Schrank („Alle Schränke“ oder einer), Suche, Alle/Keine
  (gelten für die sichtbaren Zeilen), bei Kabeln die Schalter „Nur mit Nummer“ (an, sobald es nummerierte gibt) und „Nur geplante“; beim Patchfeld genau eines.
  Kabel übernehmen Nummer, von, nach und stellen „Stück je Kabel“ auf 2. Die Adresse von doku nennt das gleich mit:
  `?doku=<zentrale Kunden-ID>&art=kabel|dosen|patchfeld&schrank=3,7` (`schrank` leer = alle, bei Kabeln `geplant=1` = nur geplante). Art, Kunde und Schränke sind dann gewählt, die Liste ist geladen und
  schon übernommen (Kabel mit Nummer, sonst alle; Dosen alle; Patchfeld das erste des Schranks); erzeugt wird erst mit dem Klick. Unbekannte Art, ungültige oder
  unbekannte Schrank-Kennungen sind ein Hinweis, nichts bricht. Danach nimmt labels `doku`, `devices`, `art`, `schrank` und `geplant` aus der Adresse (`replaceState`), damit Neuladen
  nichts überschreibt. Alte Verweise `?doku=…&devices=…` laufen weiter.
- **„Aus Dokumentation übernehmen"** (Eintrag im Mehr-Menü der Eingabe): Geräte eines Kunden aus der IT-Dokumentation als Asset-Tag,
  Seriennummer-, Geräte- oder URL-Etikett übernehmen (`GET /api/doku/devices?customerId=`). Von
  doku aus vorbelegt (`?doku=<zentrale Kunden-ID>&devices=<Geräteakte-Schlüssel, kommagetrennt>`,
  z. B. `devices=g12,r44` — seit der Geräteakte 24.09.2026; eine alte nackte Zahl gilt weiter als
  `g<Zahl>`, Rückwärtskompatibilität für Lesezeichen von vor der Geräteakte). Der QR-Code eines
  Asset-/Seriennummer-/URL-Etiketts zeigt auf die Geräteakte des jeweiligen Geräts, nicht auf den
  alten Datensatz-Dialog.
- **Druckprotokoll** (Tiefe-Audit A7/S4 „Druckprotokoll je Kunde", Paket labels-2, hier nur der
  Protokoll-Teil): jede erzeugte PDF-/PNG-/ZPL-Ausgabe über `/api/labels/pdf` und
  `/api/labels/export` trägt sich mit Zeit, Techniker, Kunde (falls gesetzt), Art, Anzahl und einem
  kurzen Beispielwert (erster/letzter Eintrag) in `lib/printLog.js` ein — Ringpuffer mit 1000
  Einträgen, nie der volle Etiketteninhalt (kein WLAN-Passwort, kein vollständiger vCard-Inhalt).
  `customerCentralId`/`customerName`/Beispielwert werden vor dem Speichern geprüft und bei
  ungültigem Format bzw. Überlänge abgelehnt (nicht der Druckauftrag selbst, nur der Protokoll-
  Eintrag), eine kaputte Protokolldatei wird beiseitegelegt (`print-log.json.corrupt-<Zeitstempel>`)
  statt das Protokoll dauerhaft lahmzulegen. Einsehbar im aufklappbaren „Druckprotokoll" am
  Seitenende (`GET /api/labels/print-log`, Recht `labels.vorlagen` — dieselbe Verwaltungssicht wie
  bei den Vorlagen, kein eigener dritter Katalogeintrag); Einträge von Kunden im zentralen
  Papierkorb werden herausgefiltert, genau wie bei den Vorlagen. Patch-Streifen und das
  Kalibrier-PDF werden bewusst nicht protokolliert (kein Kundenbezug bzw. kein echter Druckauftrag).

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung (Caddy `forward_auth` + `INTERNAL_SECRET`).

## Umgebungsvariablen

`INTERNAL_SECRET` (`LABELS_INTERNAL_SECRET`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`
(Kundenstamm), `DOMAIN`/`BRAND_NAME` (Whitelabel), `SETTINGS_URL`/`SETTINGS_PERMS_SECRET`
(Rollen/Rechte, `SETTINGS_PERMS_SECRET` = `CUSTOMERS_INTERNAL_SECRET`, kein neues Geheimnis).

## Datenhaltung und Backup

Volume `labels_data`: die gespeicherten Vorlagen (inkl. Logo, `templates.json`) und das
Druckprotokoll (`print-log.json`, Ringpuffer 1000 Einträge). Etikettendaten selbst werden nicht
gespeichert. Im stackweiten Backup.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt Vorlagen für die drei Demo-Kunden an.

## Grenzen / nicht enthalten

- Kein Direktdruck aus dem Browser an einen Etikettendrucker — PDF bzw. PNG/ZPL herunterladen und
  mit der Druckersoftware drucken.
- ZPL nur für feste (gestanzte) Formate.
- Keine Nummernkreise: das Druckprotokoll zeigt, was schon gedruckt wurde, verhindert aber keine
  doppelt vergebenen Inventar-/Seriennummern und schlägt keine nächste freie Nummer vor.
