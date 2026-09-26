# lookup — Netzwerk-Diagnose

## Zweck

lookup bündelt die Prüfungen, die im Support täglich anfallen, in einer Oberfläche — ähnlich
MXToolbox, aber im eigenen Stack: DNS, Mail-Sicherheit, Zertifikate, Ports, Blacklists, Whois und
mehr. Der „Gesamt-Check" fasst alles für einen Host zusammen und liefert eine Liste mit Befunden
nach Schwere. Dauerhafte Überwachung mit Alarm gehört in **status**; lookup prüft auf Zuruf.

## Für wen

Alle Mitglieder der Authentik-Gruppe `tool-lookup` (Superuser immer). Die Prüfwerkzeuge sind für
alle offen. Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `lookup.watchlist` (aufnehmen, entfernen, neu prüfen, Bericht; ohne Rolle
erlaubt) und `lookup.nach-status` („Dauerhaft überwachen“, vorher nur `admins`; ohne Rolle aus).
Ziele sind frei wählbar (jede Domain, jede IP) — deshalb steht das Werkzeug nur angemeldeten
Mitarbeitern zur Verfügung.

## Erste Schritte

1. Host, Domain oder IP eingeben, Reiter wählen, „Prüfen".
2. **Gesamt-Check** (erster Reiter): DNS, SPF/DMARC, 14 Ports, TLS, HTTP-Sicherheitsheader, Whois
   und acht Blacklists parallel; oben die Befunde (kritisch/Warnung/Hinweis, immer mit Wort).
3. Ergebnis als Text oder PDF-Bericht herunterladen und dem Kunden weitergeben.
4. **SSL-Watchlist**: Domains mit Kunde hinterlegen; lookup prüft stündlich Zertifikat bzw.
   Domain-Ablauf (erster Lauf 5 min nach dem Start), „Bericht für Gruppe" erzeugt den Bericht je
   Kunde sofort. Der automatische Wochenbericht aller Einträge merkt sich seinen letzten Lauf in
   `digest-state.json` und holt einen fälligen Lauf auch nach einem Neustart nach.

## Funktionen

- **DNS** (A/AAAA/MX/TXT/NS/CNAME/SOA), **DNS-Propagation** über mehrere öffentliche Resolver,
  **Reverse-DNS**.
- **E-Mail-Sicherheit**: SPF, DKIM (gängige Selektoren), DMARC, MTA-STS — je mit Empfehlung.
- **SSL/TLS**: Zertifikat mit Restlaufzeit, **TLS-Tiefenprüfung** (Protokolle, Kette).
- **HTTP-Sicherheit** mit Punktzahl, **Port-Check**, **Pfad-Diagnose**.
- **Blacklist**: Spamhaus ZEN, Barracuda, SORBS, SpamCop, CBL, PSBL, UCEPROTECT L1, Lashback.
  Je Liste „Gelistet", „Sauber", „Nicht geprüft" (die Liste lehnt die Abfrage ab, z. B. Spamhaus
  über öffentliche Resolver — Antwort 127.255.255.252–255) oder „Fehler" (Zeitüberschreitung).
- **Whois** (direkt über Port 43, zweistufig über IANA), **GeoIP** (lokale Datenbank),
  **MAC-Hersteller** (lokale IEEE-Liste), **Subnetzrechner**.
- **Stapelprüfung** mehrerer Hosts, **Verlauf** mit Vergleich zweier Läufe.
- **SSL-Watchlist**: gruppiert nach Kunde; Kunden aus dem Kundenstamm per Auswahlfeld (Freitext
  bleibt möglich). Einträge von Kunden mit Status „inaktiv" sind ausgeblendet, bis „Inaktive
  Kunden zeigen" gesetzt ist; Kunden im Papierkorb erscheinen nicht. Der Gruppenname ist der
  aktuelle Kundenname. Ein aus dem Kundenstamm gewählter Kunde wird beim Hinzufügen geprüft
  (unbekannt oder im Papierkorb → abgelehnt). Entfernen nur nach Rückfrage; ein daraus angelegter
  status-Monitor bleibt bestehen.
- **Dauerhaft überwachen** (nur Administratoren): legt aus einem Watchlist-Eintrag in status einen
  Zertifikats- bzw. Domain-Ablauf-Monitor an (mit Kunde, falls aus dem Kundenstamm gewählt). Danach
  zeigt die Zeile „In status überwacht" mit Link auf den Monitor; Warnungen laufen dann über die
  Alarmkanäle von status. Gibt es den Monitor für denselben Kunden schon, wird nur verknüpft. Der
  Knopf startet nur die Übernahme, keinen Bericht.

Alle Prüfungen laufen einzeln und mit harter Zeitgrenze; keine Bereichs- oder Massen-Scans.
DNS-Abfragen laufen über Node-Bordmittel, nie über eine Shell.

### Watchlist-Befund → Ticket (seit 26.09.2026, Paket alarm-ticket)
Je Eintrag „Ticket bei Befund“ (Vorgabe aus, `PUT /api/watchlist/:id/ticket-rule`,
`lib/watch-tickets.js`). Nach jeder Prüfung (Stundenlauf, „Erneut prüfen“, Bericht) wird nur ein
**Wechsel** an den Alarm-Eingang von tickets gemeldet (`TICKETS_ALERTS_SECRET`):
- **Ablauf** (`watch:<id>:expiry`): Zertifikat in ≤ 14 Tagen (≤ 3 kritisch), Domain in ≤ 30 Tagen
  (≤ 7 kritisch). **Blacklist** (`watch:<id>:blacklist`): seit Re-Audit R3 L-R1 aus einer eigenen
  DNSBL-Prüfung im **Stundenlauf** (`entry.blacklist`, nur Einträge mit „Ticket bei Befund“); der
  jüngere Befund aus Stundenlauf und Wochen-Digest zählt. Verschwindet der Befund, geht `resolved`
  hinterher.
- Eine fehlgeschlagene Prüfung ändert nichts (keine „Erholung“ bei Netzaussetzern; alle
  DNSBL-Abfragen abgelehnt = `unknown`). Ein fehlgeschlagener Aufruf landet in der **Outbox**
  `/data/ticket-outbox.json` (Reihenfolge je externer ID, alle 5 min nachgeholt, Backoff 1 min …
  1 h, 20 Versuche), der gemerkte Zustand rückt vor (`pending`, UI „Meldung an tickets wartet“);
  nach der Zustellung wird die Ticketnummer am Eintrag vermerkt.
- **Löschen** eines Eintrags meldet feuernde Befunde als `resolved` („Eintrag wurde von der
  Watchlist gelöscht.“).
- Alle Schreiber von `ticketAlerts` (Stundenlauf, Digest, Einzelprüfung, Schalter, Löschen) laufen
  unter **einem Schloss** (`watchlistMerge.createLock`/`commitChecked`): Wechsel werden aus dem dann
  aktuellen Zustand berechnet, Stunden- und Wochenlauf überschreiben sich nicht mehr.
- Wochen-Digest: erster Lauf 10 min nach dem allerersten Start (`firstRunDelayMs`), danach
  wöchentlich; bestehende Installationen behalten ihren gespeicherten Rhythmus.
- Beim Einschalten wird ein schon bestehender Befund sofort gemeldet. Der gemerkte Zustand
  `ticketAlerts` wird wie die Prüffelder je ID gemergt; die Liste zeigt das Ticket als Link.
- Ausschalten meldet noch offene Befunde als erledigt; steigt die Schwere (Warnung → kritisch),
  geht ein erneutes firing hinaus (tickets vermerkt „Schwere erhöht“).
- Der Deep-Link im Ticket ist `…/#watchlist` und öffnet die Watchlist direkt.

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung (Caddy `forward_auth` + `INTERNAL_SECRET`).

## Umgebungsvariablen

`INTERNAL_SECRET` (`LOOKUP_INTERNAL_SECRET`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`
(Kundenstamm-Auswahl und Papierkorb), `DOMAIN`/`BRAND_NAME` (Whitelabel),
`TICKETS_ALERTS_SECRET`/`TICKETS_URL`/`PUBLIC_BASE_URL` (Watchlist-Befund → Ticket; leer = aus).

## Datenhaltung und Backup

Volume `lookup_data`: Watchlist (`watchlist.json`), Verlauf (`history.json`, die neuesten 500
Prüfungen) und der Zeitpunkt des letzten Wochenberichts (`digest-state.json`). Im stackweiten
Backup. Der Verlauf wird im Speicher gehalten und gebündelt asynchron geschrieben (höchstens ca.
2 s Verzug, beim Herunterfahren sofort) — ein harter Absturz kann die letzten Sekunden verlieren.
Ein Umbau auf SQLite ist offen. Die zuletzt geprüften Hosts merkt sich nur der Browser (nie an
den Server gesendet).

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt Watchlist-Einträge für die drei Demo-Kunden an.

## Grenzen / nicht enthalten

- Keine dauerhafte Überwachung mit Alarm (→ status), kein Wake-on-LAN.
- Spamhaus beantwortet Abfragen über große öffentliche Resolver nicht; lookup meldet das als
  „Nicht geprüft", nicht als Listung.
- Whois für TLDs ohne Port-43-Dienst (z. B. `.app`) zeigt nur den IANA-Eintrag.
