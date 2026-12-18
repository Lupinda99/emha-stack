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
2. Website veröffentlichen: entweder den gebauten `dist/`-Ordner als **ZIP direkt in sites-admin
   hochladen** (Zeile öffnen → Reiter „Veröffentlichen“) oder wie bisher per `scp` in
   `/opt/client-sites/<kürzel>/` kopieren.
3. Sofort erreichbar unter `https://<kürzel>.sites.<domain>`. Das Zertifikat entsteht beim ersten
   Aufruf.
4. Passwort später setzen, ändern oder entfernen; Einträge löschen (mit Bestätigung).
5. Optional: eine eigene Kundendomain hinterlegen und per DNS-Knopf verifizieren, ein
   Kontaktformular aktivieren, frühere Versionen zurückrollen — alles im Seitenpanel des Kunden (Klick auf die Zeile, je Bereich ein Reiter).

Ohne Oberfläche geht das Anlegen weiterhin per Skript auf dem Server:
`scripts/create-client-site.sh <kürzel> <bezeichnung> [--password <pw>] [--staging]`.

## Funktionen

- Wildcard-Zertifikate „auf Abruf": Caddy fragt `sites-gateway` (`/ask`), ob das Kürzel existiert.
  Unbekannte Subdomains lösen keine Zertifikatsanfrage aus.
- Optionaler Passwortschutz je Website (HTTP-Anmeldung, Passwort mit scrypt gespeichert,
  Fehlversuche begrenzt). Geschützte Seiten werden nicht zwischengespeichert.
- Liste mit kopierbarem Link je Website.
- **Eigene Kundendomain** (z. B. `www.kunde.de`): in sites-admin eintragbar, mit Anleitung
  (CNAME auf `<kürzel>.sites.<domain>`, bei einer Apex-Domain ohne CNAME-Unterstützung ein
  A-Eintrag auf die aktuelle Server-IP) und einem DNS-Prüfknopf. Erst nach erfolgreicher Prüfung
  gilt die Domain als „aktiv" und wird ausgeliefert bzw. bekommt ein Zertifikat — bis dahin bleibt
  sie unsichtbar (fail-closed, wie beim Kürzel). Optional eine zweite, ebenfalls zu verifizierende
  Gegenstück-Adresse (apex↔www), die per 301 auf die Hauptadresse weiterleitet. Details und die
  Caddy-Begründung: [Design-Spezifikation](../superpowers/specs/2026-09-17-client-sites-hosting-design.md).
- **Kontaktformular**: je Website ein-/ausschaltbar (sites-admin), sendet über den zentralen
  Mail-Konnektor (`settings`) an eine hinterlegte Adresse. `POST /__form/contact` auf der Website
  selbst, `GET /__form/token` liefert einen signierten Zeitstempel-Token für die Mindest-
  Ausfüllzeit. Spam-Schutz ohne Fremddienst: Honeypot-Feld, Mindest-Ausfüllzeit, Mengenbremse je
  IP+Website, Längengrenzen, keine Zeilenumbrüche in Kopf-Feldern (Header-Injection). Formular-
  Baustein für neue Websites: siehe „Formular-Baustein" unten.
- **Website als ZIP veröffentlichen**: in sites-admin statt per `scp`. Größen-/Dateianzahl-/
  Dateityp-Grenzen, Zip-Slip- und Symlink-Schutz, atomischer Wechsel über einen `current`-Symlink,
  die letzten 3 Versionen bleiben erhalten und lassen sich als „aktuell" zurückholen. Ältere, per
  `scp` direkt befüllte Websites laufen unverändert weiter (kein Migrationsschritt nötig).

## Öffentliche Pfade und was sie preisgeben

Alles unter `*.sites.<domain>` (und jede aktive eigene Kundendomain) ist öffentlich — genau die
Dateien im Ordner des Kunden, plus `/__form/token` und `/__form/contact`, wenn das
Kontaktformular an ist. `/ask` beantwortet nur „Kürzel bzw. Domain vorhanden UND verifiziert
ja/nein" für Caddy. sites-admin ist nicht öffentlich.

## Umgebungsvariablen

sites-gateway: `SITE_DOMAIN_SUFFIX` (z. B. `.sites.<domain>`), optional `STAGING_DELEGATE_SUFFIX`/
`STAGING_DATA_DIR` (zweiter, schreibgeschützter Datenordner unter eigenem Suffix — seit dem Abbau
des Staging-Stacks 2026-10-02 in `docker-compose.yml` nicht mehr gesetzt, Code bleibt inert),
`SETTINGS_INTERNAL_SECRET`/`SETTINGS_URL` (Kontaktformular-Versand über
`settings`, bereits vorhandene Werte, dieselben wie bei tickets/status/share/doku/go/runbooks),
`CUSTOMERS_INTERNAL_SECRET` (Attention Queue, `GET /api/internal/attention`, T-S2 — kein neues
Geheimnis, dieselbe Variable wie bei tickets/status/runbooks/…; die Route liegt im Gateway, nicht
in sites-admin, weil der Kundenstamm das Modul „sites“ über den Docker-Dienstnamen
`sites-gateway` anspricht, siehe `containerName` in `customers/lib/console/modules.js`).
sites-admin: `INTERNAL_SECRET` (`SITES_ADMIN_INTERNAL_SECRET`), `SITE_DOMAIN_SUFFIX`,
`DOMAIN`/`BRAND_NAME`. Die eigene Kundendomain braucht keine neue Variable: die Referenz-IP für die
A-Eintrag-Prüfung wird zur Laufzeit aus dem A-Eintrag der eigenen Basisdomain (`DOMAIN`) aufgelöst,
nicht hart codiert.

## Formular-Baustein (Kontaktformular)

`sites/_starter` (der Astro-Starter für neue Kunden-Websites) existiert in diesem Checkout nicht
(rein emha-interne Bau-Pipeline, siehe `docs/betrieb/produkt-vs-emha.md`) — deshalb hier das
HTML-Grundgerüst für ein neues Formular, unabhängig vom jeweiligen Starter einzusetzen:

```html
<form method="post" action="/__form/contact" id="kontakt-formular">
  <div>
    <label for="kf-name">Name</label>
    <input id="kf-name" name="name" autocomplete="name" maxlength="150">
  </div>
  <div>
    <label for="kf-email">E-Mail</label>
    <input id="kf-email" name="email" type="email" autocomplete="email" maxlength="254">
  </div>
  <div>
    <label for="kf-nachricht">Nachricht</label>
    <textarea id="kf-nachricht" name="message" required maxlength="5000"></textarea>
  </div>
  <!-- Honeypot: fuer Menschen unsichtbar, echte Besucher fuellen es nie aus. -->
  <div style="position:absolute; left:-9999px; opacity:0" aria-hidden="true">
    <label for="kf-website">Bitte freilassen</label>
    <input id="kf-website" name="_hp" tabindex="-1" autocomplete="off">
  </div>
  <!-- Signierter Zeitstempel-Token: vor dem Absenden per JS geholt (Mindest-Ausfuellzeit). -->
  <input type="hidden" name="_ft" id="kf-token">
  <button type="submit">Senden</button>
</form>
<script>
  fetch("/__form/token").then((r) => r.text()).then((t) => {
    document.getElementById("kf-token").value = t;
  });
</script>
```

Ohne JavaScript bleibt das Formular nutzbar, nur die Mindest-Ausfüllzeit-Prüfung schlägt dann immer
fehl (kein Token) — für eine reine Präsentations-Site mit aktiviertem Kontaktformular ist JS am
Seitenanfang deshalb vorauszusetzen. Erfolgreiches Absenden leitet auf `redirectTo` (in sites-admin
hinterlegt, z. B. `/danke.html`) bzw. bei `Accept: application/json` (eigenes `fetch`) auf eine
JSON-Antwort um.

## Datenhaltung und Backup

Websites und `registry.json` liegen außerhalb des Repos unter `/opt/client-sites` (schreibgeschützt
eingebunden; Entwürfe seit 2026-10-02 auf dem Dev-Server emha01 statt in einem Staging-Ordner).
`/opt/client-sites` ist im Backup (`BACKUP_HOST_PATHS`). Eine per ZIP veröffentlichte
Website liegt unter `<kürzel>/versions/<n>/`, `<kürzel>/current` zeigt per Symlink auf die aktive
Version — beides Teil desselben, bereits gesicherten Ordners.

## Demo-Daten

Keine; die Demo-Landingpage läuft als eigene Website.

## Grenzen / nicht enthalten

- Nur statische Dateien: kein PHP, keine eigene Datenbank je Website (das Kontaktformular geht
  ausschließlich über den zentralen Mail-Konnektor, es gibt keinen Datenspeicher für Einsendungen).
- Genau eine eigene Kundendomain je Website (plus optionaler apex/www-Gegenstück); keine
  Weiterleitungstabelle für weitere, unabhängige Domains.
- Öffentliche Kundenseiten laufen auf demselben Server wie der Stack; ab vielen Websites einen
  eigenen Server einplanen.

## Papierkorb, Protokoll, 404-Seite und Postfach (Re-Audit S4)

- **Löschen = Papierkorb.** Der Site-Ordner wandert nach `/opt/client-sites/.trash/<slug>-<ms>/site`,
  daneben `meta.json` mit dem vollständigen Registry-Eintrag. Die Website ist sofort offline, eine
  eigene Domain wird frei. **Wiederherstellen** bringt Ordner und Eintrag 1:1 zurück — nur, wenn
  Adresse und Domain noch frei sind (sonst 409). Nach **30 Tagen** räumt ein stündlicher Lauf
  endgültig ab (samt Postfach). Der Server verlangt beim Löschen die Adresse als Bestätigung.
- **Protokoll** (`/opt/client-sites/audit.jsonl`): anlegen, Passwort, Domain, Kontaktformular,
  veröffentlichen, zurückrollen, Papierkorb, wiederherstellen, endgültig löschen — mit Person.
- **404-Seite:** liefert eine Website eine `404.html` (die Starter bauen eine), bekommt der
  Besucher sie mit Status 404; sonst weiter „Not found".
- **Kontaktformular-Postfach:** jede gültige Einsendung wird vor dem Mailversand als JSON-Datei
  unter `/opt/client-sites/.inbox/<siteId>/` abgelegt (einziger beschreibbarer Mount des Gateways,
  `INBOX_DIR=/data/inbox`). Scheitert der Mail-Konnektor, bekommt der Besucher trotzdem eine
  Bestätigung und die Nachricht steht als „nicht gemailt" im Postfach der Website (sites-admin →
  Zeile öffnen → Reiter Kontaktformular). Aufbewahrung 90 Tage.
- **Postfach an der Website, nicht am Slug (T-S1, Tiefe-Audit T2):** der Ordnername ist die
  dauerhafte `siteId` jeder Website (UUID, einmal bei der Anlage vergeben, siehe
  `registry.js ensureSiteIds`), nicht ihr Slug — der Slug kann innerhalb der Papierkorb-Frist neu
  vergeben werden, die siteId nie. Vorher löschte der stündliche Aufräumlauf sonst das Postfach
  einer inzwischen neu vergebenen Adresse; bestehende, nach Slug benannte Postfach-Ordner werden
  beim Start einmalig auf die passende siteId umgezogen (additiv, kein Datenverlust). Versandstatus
  (`<id>.mail.json`, vom Gateway) und Gelesen-Markierung (`<id>.read.json`, von sites-admin) stehen
  seither in getrennten Dateien — vorher konnten beide Prozesse dieselbe Datei gegenseitig
  überschreiben (Lost Update).
- **„Heute“ (Attention Queue, T-S2):** ein gescheiterter Kontaktformular-Versand erscheint als
  Karte im Kundenstamm-Dashboard (`GET /api/internal/attention`, `CUSTOMERS_INTERNAL_SECRET`),
  nicht mehr nur als Badge an der Zeile der Website in der Liste.
- Betrieb: `/opt/client-sites/.inbox` muss dem Container-Benutzer (uid 1000) gehören, sonst kann der
  Gateway nicht ablegen (der Installer legt es so an; bestehende Server einmal von Hand).
