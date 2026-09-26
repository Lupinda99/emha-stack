# convert — Dateien umwandeln, auf dem eigenen Server

## Zweck

convert wandelt Dateien um, die im Support-Alltag anfallen — Bilder, Audio, Video, Office-Dokumente,
PDF, Zertifikate, Kontakte, Datenformate — ohne sie einem fremden Online-Dienst zu geben. Alles läuft
auf dem eigenen Server; Dateien werden nach dem Herunterladen gelöscht.

## Für wen

Mitglieder der Authentik-Gruppe `tool-convert` (Superuser immer). Keine feinere Rechtestufe.

## Erste Schritte

1. Werkzeug wählen (Reiter), Datei hineinziehen oder auswählen.
2. Zielformat und Optionen setzen, „Umwandeln", Ergebnis herunterladen.
3. Für viele Dateien derselben Art: Mehrfachauswahl, das Ergebnis kommt als ZIP.

## Funktionen

- **Bilder**: JPEG, PNG, WebP, AVIF, TIFF, HEIC als Eingabe; Größe (Prozent-Schnellauswahl,
  Seitenverhältnis), Qualität, Voreinstellungen (E-Mail, Web, Doku), Wasserzeichen, Favicon-Set,
  Metadaten entfernen.
- **Audio**: MP3, WAV, OGG, FLAC, AAC mit Abtastrate, Kanälen, Bittiefe; Voreinstellung
  „3CX-Ansage" (WAV, 8 kHz, mono).
- **Video**: MP4, WebM, MOV, AVI, zuschneiden (Start/Dauer), verkleinern (Auflösung bis 360p, Qualität, Bildrate, Ton entfernen).
- **Dokumente ↔ PDF** (LibreOffice); **PDF-Werkzeuge**: zusammenfügen (sortierbar, auch per
  Touch), teilen, Seiten entfernen, drehen, komprimieren, in Bilder und aus Bildern, Metadaten
  ansehen/ändern/entfernen, Passwort setzen/entfernen.
- **Texterkennung (OCR)**: Bild oder PDF → durchsuchbares PDF oder Text (Deutsch/Englisch, bis
  50 Seiten).
- **Zertifikate**: Infos, PEM ↔ DER, PFX bauen und zerlegen (Passwörter nie in der Kommandozeile).
- **Outlook `.msg`** → `.eml`, PDF und Anhänge als ZIP.
- **Zeichensatz und Zeilenenden** (CP1252/ISO-8859-1 ↔ UTF-8, BOM, CRLF/LF) mit Erkennung.
- **Datenformate** CSV, JSON, XLSX, XML, YAML untereinander.
- **Kontakte**: allgemeiner Konverter (vCard 3/4, Google-/Outlook-CSV, XLSX, LDIF, Dubletten,
  E.164) und eigener **3CX-Konverter** (festes 14-Spalten-CSV, Amtsholung und Vorwahlen korrekt).
- **Schnellwerkzeuge** (Base64, URL-Kodierung, Hash, Zeitstempel) — nur im Browser.

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung (Caddy `forward_auth` + `INTERNAL_SECRET`).

## Umgebungsvariablen

`INTERNAL_SECRET` (`CONVERT_INTERNAL_SECRET`), `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Keine. convert ist zustandslos: Aufträge liegen im Arbeitsspeicher und unter `/tmp` im Container,
werden nach dem Herunterladen und spätestens nach 30 Minuten gelöscht. Nichts davon ist im Backup.

## Demo-Daten

Keine — ohne Datenbestand nicht nötig.

## Grenzen / nicht enthalten

- Große Image (Debian mit LibreOffice, Poppler, Ghostscript, qpdf, Tesseract, ffmpeg, libheif).
- Video wird nur verkleinert, nie vergrößert; kein Schnitt mehrerer Stellen.
- Keine Sprachausgabe (→ speak), keine Etiketten (→ labels), keine Dateifreigabe (→ share).

## Download und Aufbewahrung (Re-Audit S4)

Bild, Audio und Video: die hochgeladene Datei bleibt nach dem Download bis zu 30 Minuten nach dem
Hochladen liegen. Ein abgebrochener Download oder ein zweites Zielformat braucht so kein neues
Hochladen; „Andere Datei wählen" löscht sie sofort (`DELETE /api/jobs/:id`). Das Ergebnis selbst
wird nach dem Download gelöscht.
