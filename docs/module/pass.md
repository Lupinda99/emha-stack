# pass — Passwörter erzeugen, prüfen und sicher übergeben

## Zweck

pass erzeugt sichere Passwörter und Passphrasen, prüft vorhandene Passwörter und übergibt
Zugangsdaten per **Einmal-Link** statt per E-Mail oder Chat. Erzeugen und Prüfen laufen
vollständig im Browser; der Server sieht Passwörter nie im Klartext.

## Für wen

Mitglieder der Authentik-Gruppe `tool-pass` (Superuser immer). Empfänger eines Einmal-Links
brauchen kein Konto. Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `pass.anlegen`, `pass.loeschen` (eigene widerrufen) — ohne Rolle
erlaubt —, `pass.alle-sehen` und `pass.fremde-verwalten` (vorher nur `admins`; ohne Rolle aus).
Generator und Passwort-Prüfer brauchen kein Recht. pass fragt settings mit dem eigenen, engen
`PERMS_READ_SECRET` (Umgebung `SETTINGS_PERMS_SECRET`); leer = Standardrechte.

## Erste Schritte

1. **Erzeugen**: Modus wählen — Zufall (Länge 8–64, Zeichengruppen, ohne verwechselbare Zeichen),
   Passphrase (3–8 Wörter aus deutscher oder englischer Wortliste, Trennzeichen, Großschreibung,
   Zahl) oder aussprechbar (Silben). Auf Wunsch bis zu 50 auf einmal.
2. **Übergabe-Zettel**: Druckansicht mit Zugangsdaten für den Kunden, ohne dass etwas gespeichert
   wird.
3. **Prüfen**: Stärke eines vorhandenen Passworts bewerten, optional gegen bekannte Datenlecks
   (Have I Been Pwned).
4. **Einmal-Link**: Bezeichnung (Pflicht, ≤120 Zeichen, z.B. „WLAN-Passwort Musterbau GmbH" — steht
   nicht im Link, nur in „Meine Links"), Geheimnis, Gültigkeit (1 Stunde, 1 Tag, 7 Tage), Anzahl der
   Abrufe (1–20) und optional eine Passphrase wählen, Link an den Empfänger schicken. „Meine Links"
   zeigt Bezeichnung und Statuswort (aktiv/abgerufen/abgelaufen/widerrufen/zerstört, mit Filter) und
   erlaubt das vorzeitige Widerrufen aktiver Links.

## Funktionen

- Zufall ausschließlich über `crypto.getRandomValues` mit gleichverteilter Auswahl, Anzeige der
  Entropie. Erzeugte Werte werden nirgends gespeichert (kein Verlauf).
- HIBP-Abgleich per k-Anonymität: der Browser rechnet SHA-1 und schickt nur die ersten fünf
  Zeichen des Hashes an den eigenen Server, der sie an HIBP weiterreicht. Weder Passwort noch
  vollständiger Hash verlassen den Browser. Anfragen je Nutzer begrenzt.
- Einmal-Link: verschlüsselt im Browser (AES-GCM); der Schlüssel steht nur im Teil des Links nach
  `#` und wird nie an den Server gesendet. Der Server speichert nur den verschlüsselten Text.
  Link-Vorschauen (Teams, Outlook, Slack) verbrauchen keinen Abruf — erst „Anzeigen" zählt. Nach
  dem letzten Abruf, zehn falschen Passphrasen oder einem Widerruf ist das Geheimnis unwiderruflich
  weg (nur das Chiffrat wird gelöscht, nie die Zeile selbst per `DELETE`) — die Zeile bleibt in
  „Meine Links" als Nachweis stehen (Zeitpunkt, bei Widerruf zusätzlich wer) bis 30 Tage nach dem
  spätesten von Ablauf/Abruf/Widerruf, nicht nur bis zum bloßen Ablauf. „Alle Links sehen/
  widerrufen" ist über die Rechte `pass.alle-sehen` und `pass.fremde-verwalten` delegierbar, nicht
  nur über `admins`; Eigentümer wird zusätzlich über die stabile Authentik-UID erkannt, damit eine
  spätere E-Mail-Änderung eigene Links nicht verwaist.

## Öffentliche Pfade und was sie preisgeben

`/s/<id>` (Seite mit „Anzeigen") samt ihren Skripten und `POST /s/<id>/reveal` (liefert den
verschlüsselten Text). Die Kennung ist 192 Bit zufällig und nicht aufzählbar; ohne den Schlüssel
aus dem Link ist der Inhalt nicht lesbar — auch nicht für den Server.

## Umgebungsvariablen

`INTERNAL_SECRET` (Caddy↔App), `DOMAIN`/`BRAND_NAME` (Whitelabel).

## Datenhaltung und Backup

Volume `pass_data` (SQLite): nur verschlüsselte Einmal-Geheimnisse mit Ablauf, Abrufzähler,
Bezeichnung und Ersteller (E-Mail + Authentik-UID). Zeilen verschwinden erst 30 Tage nach dem
spätesten von Ablauf/Abruf/Widerruf (`sweepExpired`, alle 10 Minuten) — nicht sofort nach Ablauf,
damit der Abruf-/Widerruf-Nachweis die volle Frist über belegbar bleibt. Im stackweiten Backup —
ohne Schlüssel sind die Inhalte auch dort nicht lesbar.

## Demo-Daten

Keine; pass hat keinen dauerhaften Datenbestand, den man zeigen müsste.

## Grenzen / nicht enthalten

- Kein Passwort-Tresor: Zugangsdaten der Kunden gehören in doku (verschlüsselt, maskiert).
- Ein verlorener Link lässt sich nicht wiederherstellen — neuen Link erzeugen.
- Wer den vollständigen Link (mit `#…`) abfängt, kann das Geheimnis lesen; für Sensibles zusätzlich
  eine Passphrase auf anderem Weg übermitteln.

## Nachweis und Widerruf (Re-Audit S4)

- Widerrufen geht nur bei einem **aktiven** Link; ein abgerufener, abgelaufener, zerstörter oder
  schon widerrufener Link antwortet mit 409 — der Nachweis bleibt unverfälscht.
- Beim Ablauf wird das Chiffrat sofort geleert; die Nachweis-Metadaten (erstellt, abgerufen,
  widerrufen, von wem) bleiben 30 Tage stehen.
