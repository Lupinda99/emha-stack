# profile — eigene Kontaktdaten pflegen

## Zweck

profile ist die Seite hinter „Profil bearbeiten" im Kontomenü jeder App. Jeder Nutzer pflegt dort
die Kontaktdaten, die das Anmeldesystem nicht speichert (Straße, PLZ, Ort, Telefon), und bekommt
seine Kontaktdaten als QR-Code (vCard) zum Einscannen ins Handy. Name und E-Mail kommen aus
Authentik und werden hier nur angezeigt.

## Für wen

Alle angemeldeten Nutzer — ohne eigene Gruppe. Jeder sieht und ändert ausschließlich die eigenen
Daten: der Datensatz wird immer aus dem Benutzernamen der Anmeldung gebildet, nie aus einer
Angabe des Browsers.

## Erste Schritte

1. Kontomenü (oben rechts) → „Profil bearbeiten".
2. Straße, PLZ, Ort und Telefon eintragen, speichern.
3. Den QR-Code mit der Handykamera scannen, um den eigenen Kontakt zu übernehmen.
4. Name, E-Mail und Passwort ändert man über „Passwort ändern" bzw. den Administrator.

## Funktionen

- Anzeige von Name und E-Mail aus der Anmeldung (nicht änderbar hier).
- Pflege von Straße, PLZ, Ort, Telefon mit Prüfung vor dem Speichern.
- vCard-QR-Code (vCard 3.0) mit den eigenen Kontaktdaten.

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung.

## Umgebungsvariablen

`INTERNAL_SECRET` (Caddy↔App), `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Postgres-Datenbank `profile`, eine Tabelle `user_profiles` (Schlüssel: Authentik-Benutzername).
Im stackweiten Backup. Keine Feldverschlüsselung (eigene Kontaktdaten der Mitarbeiter, keine
Zugangsdaten Dritter).

## Demo-Daten

Keine; jeder Nutzer trägt seine Daten selbst ein.

## Grenzen / nicht enthalten

- Kein Adressbuch der Kollegen — nur das eigene Profil.
- Name und E-Mail ändern sich nur in Authentik (Einstellungen → Benutzer & Rechte).
