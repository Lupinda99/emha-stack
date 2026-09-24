# speak — Ansagen-Studio für Telefonanlagen

## Zweck

speak erzeugt Telefonansagen (Begrüßung, außerhalb der Geschäftszeiten, Feiertage, Warteschleife)
als fertige Audiodateien im richtigen Format für die jeweilige Telefonanlage. Texte kommen aus
Vorlagen mit Platzhaltern, die Stimme aus ElevenLabs, Azure oder dem lokalen Piper. Jede Datei wird
nach dem Erzeugen technisch geprüft — eine Datei mit falschem Format wird nie ausgeliefert.

## Für wen

Mitglieder der Authentik-Gruppe `tool-speak` (Superuser immer), typischerweise Technik bei der
Einrichtung oder Änderung einer Telefonanlage. Keine feinere Rechtestufe.

## Erste Schritte

1. **Vorlage** wählen (zehn deutsche Standardtexte in acht Kategorien, dazu eigene Vorlagen) und
   Platzhalter wie `{Firma}` oder `{Öffnungszeiten}` ausfüllen — oder freien Text schreiben.
2. **Anlage** wählen: Generisch, 3CX, Asterisk/FreePBX, Starface, Auerswald, Microsoft Teams Auto
   Attendant, Fritz!Box, Yealink oder Snom. Die Voreinstellung setzt Codec, Abtastrate und Kanäle
   passend (z. B. A-law 8 Bit für Auerswald, 16 kHz für Teams, sonst 8 kHz mono).
3. **Stimme** wählen: ElevenLabs (wenn eingerichtet), Azure (wenn eingerichtet) oder Piper (lokal,
   kostenlos). Die geschätzten Kosten stehen beim Tippen daneben.
4. „Erzeugen", anhören, herunterladen oder in der **Bibliothek** beim Kunden ablegen.

## Funktionen

- Einheitliches Ausgabeformat: ein ffmpeg-Durchlauf mit Lautheitsnormalisierung, danach Prüfung
  mit ffprobe gegen die Vorgabe der Anlage.
- **Bibliothek** mit Kunden-Ordnern (aus dem zentralen Kundenstamm), Tags, Volltextsuche,
  Versionen beim Ändern des Textes (alte Fassungen bleiben herunterladbar) und ZIP je Kunde.
- **Feiertags-Sets**: alle gesetzlichen Feiertage eines Bundeslands für ein Jahr in einem Rutsch
  (lokal berechnet, keine externe Abfrage).
- ElevenLabs: nur Stimmen aus dem eigenen Katalog des Anbieters (im kostenlosen Tarif sind
  Bibliotheksstimmen per API gesperrt); Kontingentanzeige.

## Öffentliche Pfade und was sie preisgeben

Keine. `/api/internal/*` (nur mit `CUSTOMERS_INTERNAL_SECRET`) liefert dem Kundenstamm Zähler je
Kunde.

## Umgebungsvariablen

`INTERNAL_SECRET` (`SPEAK_INTERNAL_SECRET`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`,
optional `ELEVENLABS_API_KEY`, `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION`, `DOMAIN`/`BRAND_NAME`.
Ohne Schlüssel läuft speak nur mit Piper.

## Datenhaltung und Backup

Volume `speak_library` (SQLite-Datenbank und Audiodateien der Bibliothek). Im stackweiten Backup.
Nicht gespeicherte Ansagen verschwinden nach dem Herunterladen.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt je Demo-Kunde einen Ordner mit zwei Ansagen an,
gesprochen mit Piper — ohne externe Dienste; idempotent über Kunde und Titel.

## Grenzen / nicht enthalten

- Nur Deutsch als Zielsprache (Piper-Stimmen Thorsten und Kerstin).
- Feiertags-Sets werden nacheinander erzeugt; mit Cloud-Stimmen dauert ein Set spürbar.
- Keine Mischung mit Wartemusik, keine SSML-Pausen oder Ausspracheregeln.
