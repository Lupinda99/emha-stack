# sites — Kunden-Websites hosten

## Zweck

sites stellt fertige, statische Kunden-Websites unter `https://<kürzel>.sites.<domain>` bereit —
ohne Caddy-Änderung oder Neustart je Kunde. Zwei Dienste gehören dazu:

- **sites-gateway** (öffentlich, `*.sites.<domain>`): liefert die Dateien aus, optional hinter
  einem Passwort (z. B. für die Kundenabnahme vor dem Start).
- **sites-admin** (`sites.<domain>`, mit Anmeldung): Verwaltungsoberfläche für die Einträge.

## Für wen

- **sites-admin**: Mitglieder der Authentik-Gruppe `tool-sites` (Superuser immer).
- **Websites**: öffentlich für jeden bzw. für alle mit dem Seitenpasswort.

## Erste Schritte

1. In **sites-admin** „Kunde anlegen": Bezeichnung eingeben, das Kürzel wird vorgeschlagen
   (Kleinbuchstaben, Ziffern, Bindestrich), optional ein Passwort setzen.
2. Die gebaute Website (z. B. der `dist/`-Ordner eines Astro-Projekts) in den angezeigten Ordner auf
   dem Server kopieren (`/opt/client-sites/<kürzel>/`).
3. Sofort erreichbar unter `https://<kürzel>.sites.<domain>`. Das Zertifikat entsteht beim ersten
   Aufruf.
4. Passwort später setzen, ändern oder entfernen; Einträge löschen (mit Bestätigung).

Ohne Oberfläche geht dasselbe per Skript auf dem Server:
`scripts/create-client-site.sh <kürzel> <bezeichnung> [--password <pw>] [--staging]`.

## Funktionen

- Wildcard-Zertifikate „auf Abruf": Caddy fragt `sites-gateway` (`/ask`), ob das Kürzel existiert.
  Unbekannte Subdomains lösen keine Zertifikatsanfrage aus.
- Optionaler Passwortschutz je Website (HTTP-Anmeldung, Passwort mit scrypt gespeichert,
  Fehlversuche begrenzt). Geschützte Seiten werden nicht zwischengespeichert.
- Liste mit kopierbarem Link je Website.

## Öffentliche Pfade und was sie preisgeben

Alles unter `*.sites.<domain>` ist öffentlich — genau die Dateien im Ordner des Kunden. `/ask`
beantwortet nur „Kürzel vorhanden ja/nein" für Caddy. sites-admin ist nicht öffentlich.

## Umgebungsvariablen

sites-gateway: `SITE_DOMAIN_SUFFIX` (z. B. `.sites.<domain>`), `STAGING_DELEGATE_SUFFIX`,
`STAGING_DATA_DIR`. sites-admin: `INTERNAL_SECRET` (`SITES_ADMIN_INTERNAL_SECRET`),
`SITE_DOMAIN_SUFFIX`, `DOMAIN`/`BRAND_NAME`.

## Datenhaltung und Backup

Websites und `registry.json` liegen außerhalb des Repos unter `/opt/client-sites` (Produktion,
schreibgeschützt eingebunden) bzw. `/opt/client-sites-staging`. `/opt/client-sites` ist im
Backup (`BACKUP_HOST_PATHS`), der Staging-Ordner bewusst nicht.

## Demo-Daten

Keine; die Demo-Landingpage läuft als eigene Website.

## Grenzen / nicht enthalten

- Nur statische Dateien: kein PHP, keine Datenbank, kein Kontaktformular-Backend.
- Keine eigene Kundendomain (nur `<kürzel>.sites.<domain>`); keine Weiterleitungstabelle.
- Hochladen der Dateien über die Oberfläche fehlt — kopiert wird per `scp`.
- Öffentliche Kundenseiten laufen auf demselben Server wie der Stack; ab vielen Websites einen
  eigenen Server einplanen.
