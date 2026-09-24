# lookup — Netzwerk-Diagnose

## Zweck

lookup bündelt die Prüfungen, die im Support täglich anfallen, in einer Oberfläche — ähnlich
MXToolbox, aber im eigenen Stack: DNS, Mail-Sicherheit, Zertifikate, Ports, Blacklists, Whois und
mehr. Der „Gesamt-Check" fasst alles für einen Host zusammen und liefert eine Liste mit Befunden
nach Schwere. Dauerhafte Überwachung mit Alarm gehört in **status**; lookup prüft auf Zuruf.

## Für wen

Alle Mitglieder der Authentik-Gruppe `tool-lookup` (Superuser immer). Keine feinere Rechtestufe.
Ziele sind frei wählbar (jede Domain, jede IP) — deshalb steht das Werkzeug nur angemeldeten
Mitarbeitern zur Verfügung.

## Erste Schritte

1. Host, Domain oder IP eingeben, Reiter wählen, „Prüfen".
2. **Gesamt-Check** (erster Reiter): DNS, SPF/DMARC, 14 Ports, TLS, HTTP-Sicherheitsheader, Whois
   und acht Blacklists parallel; oben die Befunde (kritisch/Warnung/Hinweis, immer mit Wort).
3. Ergebnis als Text oder PDF-Bericht herunterladen und dem Kunden weitergeben.
4. **SSL-Watchlist**: Domains mit Kunde hinterlegen; lookup prüft stündlich Zertifikat bzw.
   Domain-Ablauf, „Bericht für Gruppe" erzeugt den Wochenbericht je Kunde.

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
  aktuelle Kundenname.
- **Dauerhaft überwachen** (nur Administratoren): legt aus einem Watchlist-Eintrag in status einen
  Zertifikats- bzw. Domain-Ablauf-Monitor an (mit Kunde, falls aus dem Kundenstamm gewählt). Danach
  zeigt die Zeile „In status überwacht" mit Link auf den Monitor; Warnungen laufen dann über die
  Alarmkanäle von status. Gibt es den Monitor schon, wird nur verknüpft.

Alle Prüfungen laufen einzeln und mit harter Zeitgrenze; keine Bereichs- oder Massen-Scans.
DNS-Abfragen laufen über Node-Bordmittel, nie über eine Shell.

## Öffentliche Pfade und was sie preisgeben

Keine. Alles liegt hinter der Anmeldung (Caddy `forward_auth` + `INTERNAL_SECRET`).

## Umgebungsvariablen

`INTERNAL_SECRET` (`LOOKUP_INTERNAL_SECRET`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL`
(Kundenstamm-Auswahl und Papierkorb), `DOMAIN`/`BRAND_NAME` (Whitelabel).

## Datenhaltung und Backup

Volume `lookup_data`: Watchlist (`watchlist.json`) und Verlauf. Im stackweiten Backup. Die
zuletzt geprüften Hosts merkt sich nur der Browser (nie an den Server gesendet).

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt Watchlist-Einträge für die drei Demo-Kunden an.

## Grenzen / nicht enthalten

- Keine dauerhafte Überwachung mit Alarm (→ status), kein Wake-on-LAN.
- Spamhaus beantwortet Abfragen über große öffentliche Resolver nicht; lookup meldet das als
  „Nicht geprüft", nicht als Listung.
- Whois für TLDs ohne Port-43-Dienst (z. B. `.app`) zeigt nur den IANA-Eintrag.
