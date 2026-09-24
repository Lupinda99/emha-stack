# share — Dateien sicher senden und empfangen

## Zweck

share ersetzt große E-Mail-Anhänge in beide Richtungen: Mitarbeiter legen Dateien ab und schicken
dem Kunden einen Link (**Freigabe**), oder sie schicken einen Link, über den der Kunde Dateien
hochlädt (**Datei-Anfrage**). Beide Links funktionieren ohne Konto beim Empfänger, laufen
automatisch ab und lassen sich jederzeit sperren.

## Für wen

Mitglieder der Authentik-Gruppe `tool-share` (Superuser immer) legen Freigaben und Anfragen an und
verwalten sie. Empfänger brauchen kein Konto.

## Erste Schritte

1. **Neue Freigabe**: Dateien hineinziehen (auch sehr große; das Hochladen läuft in Teilstücken und
   setzt nach Abbruch fort), Titel, Gültigkeit (1 Stunde, 24 Stunden, 7 oder 30 Tage), optional
   Passwort, Download-Obergrenze oder „nach dem ersten Download löschen".
2. Link kopieren oder QR-Code zeigen und an den Kunden schicken.
3. **Neue Datei-Anfrage**: Titel und Hinweistext für den Kunden, Gültigkeit, optional Passwort.
   Der Kunde lädt über den Link hoch; share meldet eingegangene Dateien per E-Mail an den Ersteller.
4. In der Liste: Status, Downloads, eingegangene Dateien; verlängern, sperren, löschen oder
   endgültig entfernen.

## Funktionen

- Freigabe mit Vorschau für gängige Bild- und PDF-Dateien, Einzeldownload oder alles als ZIP.
- Passwortschutz mit Sperre nach zu vielen Fehlversuchen (der Link gilt danach als ungültig).
- Download-Obergrenze, Einmal-Links, Sperren ohne Löschen, Verlängern.
- Eigenes Branding je Freigabe (Logo) auf der Empfängerseite.
- Datei-Anfragen mit Fortschrittsanzeige beim Kunden; auch eine einfache Variante ohne JavaScript.
- Benachrichtigung des Erstellers über den zentralen Mail-Konnektor (Einstellungen) oder ein
  eigenes SMTP (`SHARE_SMTP_*`).
- Abgelaufene Freigaben werden regelmäßig entfernt; nach 30 Tagen auch ihr Listeneintrag.

## Öffentliche Pfade und was sie preisgeben

- `/d/<token>` (+ `/files/…`, `/preview/…`, `/zip`, `/logo`, `/qr.png`, `/unlock`): genau die eine
  Freigabe, nur lesend. Keine Liste, kein Aufzählen anderer Freigaben.
- `/u/<token>` (+ Hochlade-Pfade): genau die eine Anfrage, nur Hinzufügen von Dateien — kein
  Lesen, Auflisten oder Löschen.

Tokens sind 192 Bit zufällig. Öffentliche Aufrufe sind je IP begrenzt (außer den
Teilstück-Uploads, damit große Dateien nicht abbrechen).

## Umgebungsvariablen

`INTERNAL_SECRET` (`SHARE_INTERNAL_SECRET`), `PUBLIC_BASE_URL`, `SETTINGS_INTERNAL_SECRET`/
`SETTINGS_URL` (zentraler Mail-Konnektor), optional `SHARE_SMTP_HOST`/`_PORT`/`_SECURE`/`_USER`/
`_PASS`/`_FROM` (eigener Versand, hat Vorrang), `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Volume `share_files` (Dateien und Index). Im stackweiten Backup. Dateien abgelaufener oder
gelöschter Freigaben werden physisch entfernt, nicht nur markiert.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt je Demo-Kunde eine Freigabe und eine
Datei-Anfrage mit Platzhalterdateien an; idempotent über den Titel.

## Grenzen / nicht enthalten

- Keine Virenprüfung hochgeladener Dateien — eingegangene Dateien vor dem Öffnen prüfen.
- Keine Ende-zu-Ende-Verschlüsselung: der Server kann Dateien lesen (für Passwörter und Geheimnisse
  → pass).
- Keine Zuordnung zu Kunden im Kundenstamm.
