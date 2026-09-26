# profile — Mein Konto

## Zweck

profile ist die Seite hinter „Profil bearbeiten" im Kontomenü jeder App — seit Re-Audit S4 die
eine Stelle für das eigene Konto. Sie bündelt, statt zu duplizieren: die Daten bleiben, wo sie
hingehören (Benachrichtigungs-Vorlieben in settings, Passwort/MFA/Sitzungen in Authentik), profile
zeigt und schaltet sie.

- **Kontakt**: Straße, PLZ, Ort, Telefon, Mobil; zwei Einwilligungen (Standard aus), ob Telefon/
  Mobil in die Ticket-Signatur bzw. in Notfallhandbücher übernommen werden dürfen.
- **Benachrichtigungen**: E-Mail/In-App je Ereignis (dieselbe Matrix wie settings „Mein Konto").
- **Sicherheit**: letzte Anmeldung; Links zu Passwort ändern, Zwei-Faktor/Passkeys und Sitzungen
  in der Authentik-Benutzeroberfläche.
- **Abwesenheit und Vertretung**: Zeitraum + Vertreter; der Service Desk zeigt beides beim Zuweisen.
- **Visitenkarte**: vCard-QR-Code (Telefon und Mobil).

## Für wen

Alle angemeldeten Nutzer — ohne eigene Gruppe. Jeder sieht und ändert ausschließlich die eigenen
Daten: der Datensatz wird immer aus dem Benutzernamen der Anmeldung gebildet, nie aus einer
Angabe des Browsers. Auch an settings gibt profile nur diesen Benutzernamen weiter.

## Erste Schritte

1. Kontomenü (oben rechts) → „Profil bearbeiten".
2. Kontakt eintragen; die Schalter „In meiner Ticket-Signatur" / „In Notfallhandbüchern" nur
   setzen, wenn die Nummern dort erscheinen dürfen.
3. Benachrichtigungen je Ereignis ein- oder ausschalten („Zurück zur Vorgabe" hebt die eigene Wahl auf).
4. Vor dem Urlaub: Abwesenheit mit Vertretung eintragen, danach „Abwesenheit entfernen".

## Wer liest die Daten

| Wer | Pfad | Was | Bedingung |
|---|---|---|---|
| tickets | `GET /api/internal/profiles/:username` | Telefon, Mobil (Signatur-Platzhalter) | `signatur_freigabe` |
| tickets | `GET /api/internal/absences` | laufende/kommende Abwesenheiten + Vertreter | — (nur aktive Konten, siehe unten) |
| emergency | `GET /api/internal/staff-contacts` | Name, E-Mail, Telefon, Mobil | `notfall_freigabe`, eine Nummer, aktives Konto |

Alle drei nur im Docker-Netz mit `CUSTOMERS_INTERNAL_SECRET` (sonst 404), nur lesend.

**Aktivfilter (T-P1, Tiefe-Audit T2):** `staff-contacts` und `absences` prüfen jede Zeile gegen die
aktiven Authentik-Konten (über settings `GET /api/internal/users`, dasselbe Muster wie
`/api/colleagues`) — ein deaktiviertes Konto verschwindet sofort aus beiden Listen, auch bevor der
Hintergrund-Abgleich seine profile-Zeile geleert hat. Bei einer abwesenden Person mit einem
inzwischen deaktivierten Vertreter bleibt die Abwesenheit stehen, `vertreter`/`vertreterName`
werden aber `null`. Ist settings gerade nicht erreichbar, liefern beide Endpunkte eine LEERE Liste
(fail-closed) statt ungeprüfter Daten.

**Hintergrund-Abgleich (`lib/directory-sync.js`, alle 15 Minuten, auch beim Start):** führt
`anzeige_name`/`email` für aktive Konten aus Authentik nach (das lief vorher bei jedem
`GET /api/profile` mit — ein lesender Endpunkt sollte nicht schreiben) und **leert das Profil
eines in Authentik deaktivierten Kontos** (Kontakt, Freigaben, Abwesenheit, Vertreter). Ein in
Authentik unbekannter Benutzername (Tippfehler, gelöschtes Konto) wird nie angefasst. `settings`
nicht erreichbar → der Lauf ändert nichts (lieber zu spät als ein aktives Konto fälschlich leeren).

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung.

## Umgebungsvariablen

`INTERNAL_SECRET` (Caddy↔App), `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, `DOMAIN`/`BRAND_NAME`,
`SETTINGS_INTERNAL_SECRET` + `SETTINGS_URL` (Benachrichtigungen, letzte Anmeldung, Kollegenliste),
`CUSTOMERS_INTERNAL_SECRET` (interne Lesepfade oben). Alle bestehen bereits für andere Apps.

## Datenhaltung und Backup

Postgres-Datenbank `profile`, eine Tabelle `user_profiles` (Schlüssel: Authentik-Benutzername).
`schema.sql` läuft bei jedem Start und ergänzt Spalten additiv (`ADD COLUMN IF NOT EXISTS`):
`mobil`, `anzeige_name`/`email` (Kopie aus Authentik für die Notfall-Kontaktliste),
`signatur_freigabe`, `notfall_freigabe`, `abwesend_von`, `abwesend_bis`, `vertreter`.
Im stackweiten Backup. Keine Feldverschlüsselung (eigene Kontaktdaten der Mitarbeiter).

## Demo-Daten

Keine; jeder Nutzer trägt seine Daten selbst ein.

## Grenzen / nicht enthalten

- Kein Adressbuch der Kollegen — nur das eigene Profil.
- Name und E-Mail ändern sich nur in Authentik (Einstellungen → Benutzer & Rechte).
- Der MFA-Stand (welche Geräte) ist mit den Rechten des settings-Dienstkontos nicht lesbar — die
  Karte „Sicherheit" verlinkt dafür auf Authentik.
- Die Vertretung ist ein Hinweis beim Zuweisen; Tickets werden nicht automatisch umgeleitet.
