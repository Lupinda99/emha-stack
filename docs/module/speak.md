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
  „Löschen" legt einen Eintrag für 30 Tage in einen Papierkorb (Knopf „Papierkorb (Ansagen)"),
  statt Datenbankzeile und Audiodatei sofort zu entfernen — Wiederherstellen oder endgültiges
  Löschen jederzeit möglich, bis die Frist abläuft.
- **Feiertags-Sets**: alle gesetzlichen Feiertage eines Bundeslands für ein Jahr in einem Rutsch
  (lokal berechnet, keine externe Abfrage). Das Bundesland ist aus settings › Unternehmen vorbelegt
  (`GET /api/internal/company` per Dienst-Token, `SETTINGS_URL`, speak steht in der Allowlist; letzter
  Stand als `company-snapshot.json` im Bibliotheks-Volume, ohne Stand Vorgabe BW).
- ElevenLabs: nur Stimmen aus dem eigenen Katalog des Anbieters (im kostenlosen Tarif sind
  Bibliotheksstimmen per API gesperrt); Kontingentanzeige.
- **Musikbett**: eigene Bibliothek hochgeladener MP3/WAV-Dateien (global oder je Kunde, bis 20 MB
  bzw. 10 Minuten, per ffprobe als echte Audiodatei geprüft), optional unter eine Ansage gemischt —
  Lautstärke der Musik in dB (Ducking, Standard −18 dB), Vor-/Nachlauf und weiches Ein-/Ausblenden
  in Sekunden, ein kurzes Bett wird beim Mischen automatisch wiederholt. Ausgabe bleibt exakt im
  gewählten Telefonanlagen-Format (dieselbe ffmpeg-/ffprobe-Prüfung wie ohne Musik). Formular und
  Musikbett-Verwaltung weisen auf das Urheberrecht hin: nur eigene oder lizenzfreie Musik.
- **Pausen im Text**: `[pause 1s]` (auch `1,5s`/`500ms`), über die Schaltfläche „Pause einfügen“
  an der Cursorposition eingefügt. Bei allen drei Engines (Azure/ElevenLabs/Piper) gleich gelöst —
  Text wird an den Markern in Stücke geteilt, jedes Stück einzeln synthetisiert, dazwischen echte
  Stille per ffmpeg eingefügt und alles zu einer Datei zusammengeführt, statt sich auf
  engine-spezifisches (und bei ElevenLabs' Multilingual-/Flash-Modellen nicht zuverlässig
  unterstütztes) SSML `<break>` zu verlassen.
- **Aussprache-Wörterbuch**: Wort → Sprechweise (z. B. „emha“ → „Emm-Ha“, „GmbH“ → „G m b H“),
  global oder je Kunde (ein Kunden-Eintrag überschreibt einen gleichnamigen globalen nur für
  diesen Kunden), wortgrenzensicher auch bei Umlauten/ß, wahlweise mit oder ohne
  Groß-/Kleinschreibung. Wird vor jeder Synthese angewandt; eine Vorschau „Wird gesprochen als“
  zeigt das Ergebnis (samt Pausen-Zeichen) direkt unter dem Textfeld — die Live-Vorschau kennt
  dabei nur das globale Wörterbuch (noch kein Kunde gewählt), die tatsächliche Synthese wendet
  zusätzlich die Regeln des am Ende gewählten Kunden an.
- **Zweisprachige Sets**: ein Ansagen-Set in Deutsch + Englisch in einem Rutsch (Reiter
  „Zweisprachig“) — eigene Engine/Stimme je Sprache (Piper kann nur Deutsch, für Englisch bleiben
  Azure/ElevenLabs), englischer Text wahlweise von Hand oder automatisch übersetzt (Anthropic
  Claude, nur wenn `ANTHROPIC_API_KEY` gesetzt ist — sonst bleibt die Option aus und der Text wird
  von Hand eingegeben). Ausgabe entweder als zwei Dateien (`<set>_de.wav`, `<set>_en.wav`, als ZIP
  herunterladbar) oder als eine Datei „Deutsch, dann Englisch“ mit einstellbarer Pause dazwischen.

## Öffentliche Pfade und was sie preisgeben

Keine. `/api/internal/*` (nur mit `CUSTOMERS_INTERNAL_SECRET`) liefert dem Kundenstamm Zähler je
Kunde.

## Umgebungsvariablen

`INTERNAL_SECRET` (`SPEAK_INTERNAL_SECRET`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`,
optional `ELEVENLABS_API_KEY`, `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION`, `DOMAIN`/`BRAND_NAME`,
optional `ANTHROPIC_API_KEY` (automatische Übersetzung bei zweisprachigen Sets; ohne Key bleibt
die Option in der Oberfläche einfach aus). Ohne Schlüssel läuft speak nur mit Piper.

## Datenhaltung und Backup

Volume `speak_library` (SQLite-Datenbank, Audiodateien der Bibliothek, Unterordner `music/` für
hochgeladene Musikbetten). Im stackweiten Backup. Nicht gespeicherte Ansagen verschwinden nach dem
Herunterladen.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt je Demo-Kunde einen Ordner mit zwei Ansagen an,
gesprochen mit Piper — ohne externe Dienste; idempotent über Kunde und Titel.

## Grenzen / nicht enthalten

- Piper bleibt Deutsch-only (Stimmen Thorsten und Kerstin) — für die englische Spur eines
  zweisprachigen Sets braucht es daher Azure oder ElevenLabs.
- Feiertags-Sets werden nacheinander erzeugt; mit Cloud-Stimmen dauert ein Set spürbar.
- Musikbett-Ducking läuft über die gleiche Lautheitsnormalisierung wie jede Ansage (siehe oben) —
  das kann die wahrgenommene Absenkung der Musik minimal glätten, verglichen mit einem separaten,
  nicht normalisierten Mischschritt.
- Pausenmarker innerhalb der einzelnen Texte eines zweisprachigen Sets werden pro Sprache erkannt;
  nur die Pause *zwischen* Deutsch und Englisch im „eine Datei“-Modus ist ein eigenes Feld.
- Kein Modellwahl (Qualität/günstig) je Sprache bei zweisprachigen Sets — beide Sprachen nutzen das
  Standardmodell der jeweiligen Engine.

## Fehlertexte der Online-Stimmen (Re-Audit S4)

Antwortet Azure Speech mit einem Fehler, zeigt die Oberfläche einen festen Text je Statusklasse
(Schlüssel abgelehnt, Anfrage abgelehnt, Anfragelimit, Störung); die Antwort von Azure steht nur
gekürzt im Container-Log.
