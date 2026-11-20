# Kunden-Starter — Design

Stand 2026-11-20 · Mockup: `C:\Users\User\emha-plans\mockups\kunden-starter.html` (lokal, nicht im Repo)

## Absicht

Die Ersteinrichtung eines neuen Kunden ist heute über drei Apps verteilt (Kundenstamm, doku, tickets/status)
und viele Einzelseiten. Der Techniker sammelt vorab Infos (Begehung, Mails, Doku des Vorgängers) und will sie
dann **einmal gesammelt** eintragen. Der Starter ist ein einziges Formular, das die gängigsten Angaben abfragt
und mit „Alles anlegen“ alles an die richtigen Stellen schreibt.

## Ziele

- Ein Formular, eine Seite, links Sprungmarken mit Stand je Abschnitt (✓ fertig / teilweise / leer).
- Nur der Firmenname ist Pflicht; leere Abschnitte werden übersprungen.
- Entwurf speichert automatisch und lässt sich über Tage fortsetzen.
- Vor dem Anlegen eine Prüfseite: was entsteht, welche Fehler — nichts wird gespeichert, solange Fehler bestehen.
- Felder als **Feldliste** (Konfiguration) im Code, damit neue Felder eine Zeile sind.

## Nicht-Ziele

- Kein Ersatz für die Pflege-Ansichten. Alles, was über die Erstabfrage hinausgeht (Drucker, Telefonanlage,
  Backup, Lizenzen, Mitarbeiterkonten, weitere Geräte), wird wie bisher manuell in den Apps ergänzt.
- PCs/Laptops werden nicht abgefragt — die meldet der RMM-Agent.
- Kein allgemeines Bearbeiten bestehender Kunden über den Starter. Ausnahme „Übernehmen“ (siehe unten):
  ein vorhandener Kunde gleichen Namens (typisch: Interessent) wird ergänzt, nie überschrieben.

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Ein halb angelegter Kunde nach einem Abbruch (doku-Teil muss ganz oder gar nicht entstehen).
- Passwörter im Klartext in einem Entwurf, Log oder Event.
- Ein Knopf, der ins Leere führt, oder eine zweite Adresse für denselben Zweck (Regel „Navigation vollständig“).

## Abschnitte (Inhalt laut Mockup, vom Nutzer abgenommen)

1. **Kunde** — Firmenname*, Kurzname, Branche, Status (aktiv/Interessent), Telefon, E-Mail, Website,
   Debitorennummer, Notizen → Kundenstamm.
2. **Ansprechpartner** (Tabelle) — Name, Rolle (Entscheider/Technik/Buchhaltung/Notfall), E-Mail, Telefon,
   Portal-Zugang (alles/eigene/kein); Schalter „Portal-Einladungen nach dem Anlegen verschicken“ → Kundenstamm.
3. **Standorte** (wiederholbar) — Bezeichnung, Straße, PLZ, Ort, Zugang/Schlüssel, Arbeitsplätze ca. → doku.
4. **Netzwerk je Standort** — Internet (Provider, Anschluss, Bandbreite, öffentliche IP, Kundennr. Provider),
   LAN (Netz, Gateway, DNS, DHCP-Bereich, Domäne), VLANs (ID, Name, Netz, Zweck), WLANs (SSID, VLAN, Passwort)
   → doku (Netzwerk-Übersicht / WLANs des Standorts).
5. **Zugangsdaten** (Tabelle, vorgeschlagen: Router/Firewall, Domänen-Admin, Microsoft 365 Admin) — Wofür,
   Adresse/Host, Benutzer, Passwort (maskiert, Auge, Kopieren) → doku `access-credentials`, verschlüsselt.
6. **Schränke** — Name, Standort, Höheneinheiten, Raum → doku Racks.
7. **Geräte** — Name, Typ, Hersteller/Modell, IP, Schrank (oder keiner), HE (einzeln oder Bereich) → doku
   (Rack-Geräte bzw. allgemeine Geräte ohne Schrank). „Zeilen aus Excel einfügen“ = Einfügen aus der
   Zwischenablage (Tab-getrennt) in die Tabelle.
8. **Vertrag & Dienste** — Vertrag (oder „später“), SLA, Kundengruppe; Ankreuzfelder: RMM-Installationspaket
   erzeugen, Website + Mail-Domain in status überwachen. (Gestrichen nach Builder-Check: „Notfallhandbuch-
   Grundgerüst“ — emergency hat keine Anlage-Route, bleibt Link in der Einrichtungs-Karte; „Mails der Domain
   zuordnen“ — tickets ordnet bereits über die Kontakt-E-Mails zu.)
9. **Prüfen & anlegen** — Zählübersicht, Fehler/Hinweise (z. B. HE-Überschneidung, doppelte IP, VLAN-Netz
   nicht im Format), Knopf „Alles anlegen“.

Oben zusätzlich „Aus Excel-Mappe vorbefüllen“: nutzt den vorhandenen Mappen-Parser (`doku/bulk-import.js`
`parseWorkbook`) und füllt Geräte, Zugangsdaten und Netzkopf in den Entwurf, statt direkt zu importieren.

## Ansätze

| | Ansatz | Abwägung |
|---|---|---|
| **A (gewählt)** | Starter wohnt in **doku**. doku legt zuerst den Kunden zentral an (wie heute „Anbinden“), schreibt alles Eigene in **einer DB-Transaktion**, ruft danach Kundenstamm/status/tickets über `serviceFetch` auf. | Meiste Daten + Verschlüsselung liegen schon in doku; Entwurf mit Passwörtern kann mit vorhandener Krypto verschlüsselt werden; Rest-Dienste fehlertolerant nachholbar. |
| B | Starter im Kundenstamm | Name passt, aber Kundenstamm müsste Passwörter zwischenspeichern (neue Krypto) und fast alles an doku weiterreichen. |
| C | Nur Browser, nacheinander vorhandene APIs | Kein Rückrollen bei Abbruch (halber Kunde), Cross-Subdomain-Auth/CSRF-Probleme. |

Nutzer hat am 2026-11-20 **A** gewählt.

## Entscheidungen nach dem Builder-Check (2026-11-20, Nutzer: „du darfst selbständig entscheiden“)

1. **Bestehender Kunde gleichen Namens:** Abschnitt 1 prüft den Namen live gegen den Kundenstamm. Bei Treffer
   Hinweis mit Wahl „Bestehenden Kunden übernehmen“ (oder Namen ändern). Übernehmen = Stammdaten nur in leere
   Felder schreiben, Status `interessent` → `aktiv`, alles Übrige wird hinzugefügt. Ist der Kunde schon in doku
   angebunden und hat dort Standorte, werden neue Standorte zusätzlich angelegt (keine Zusammenführung).
   Serverseitig: Kundenstamm meldet beim Anlegen `existing`; doku nutzt diese ID nur, wenn der Entwurf
   ausdrücklich `uebernehmen: <id>` trägt.
2. **Portal-Einladungen:** Die Sperre `rejectInternalPortalChange` im Kundenstamm bleibt. Kontakte werden über
   eine neue interne Route (serviceAuth-Allowlist nur für doku, nur Anlegen, Portal-Zugang immer `none`)
   angelegt. Der gewünschte Portal-Zugang wird im Entwurf gemerkt; die Ergebnisseite zeigt
   „Portal-Einladungen verschicken (n)“ — das läuft im Kundenstamm unter dem Konto des Technikers über die
   bestehende Einladungsfunktion (Deep-Link mit vorausgewählten Kontakten).
3. **Fehlschläge der Nebendienste:** Kein Umbau der Einrichtungs-Karte. Der Entwurf bleibt bestehen (Status
   „angelegt, Nacharbeit offen“), bis alle Nebendienst-Punkte ✓ sind oder einzeln bewusst verworfen wurden;
   die Ergebnisseite zeigt je Punkt ✓/✕ mit „Erneut versuchen“. Die Einstiegsliste zeigt solche Entwürfe mit
   Hinweis „Nacharbeit offen“. Die neun Schritte der Einrichtungs-Karte ergeben sich wie heute aus ihren
   Prüfungen (Stammdaten, Kontakte, Doku …) und werden dadurch automatisch grün.
4. **Rechte:** doku prüft vor dem Anlegen über die vorhandene Rechte-Abfrage (Rechte-Katalog), ob der Nutzer
   im Kundenstamm Kunden anlegen darf, und gibt die Nutzerkennung beim Dienstaufruf mit (Audit im Kundenstamm
   „doku im Auftrag von <user>“). Fehlt ein Recht, ist der betroffene Abschnitt gesperrt mit Hinweis; fehlt
   „Kunde anlegen“, ist der Starter nicht startbar (Hinweis statt Knopf).
5. **Firmenadresse:** Standort 1 trägt den Haken „ist Firmenadresse“ (vorausgewählt); dessen Adresse geht
   zusätzlich in die Stammdaten des Kundenstamms. Abschnitt 1 hat keine eigenen Adressfelder.

## Abbildung auf vorhandene Datenmodelle (nach Code-Recon, 2026-11-20)

- **Standort:** `locations` hat nur `name, notes` → additive Migration: `street, zip, city, access_notes,
  workplaces` (alle nullable).
- **Internet:** öffentliche IP → `network_overview.oeffentliche_ip`. Provider, Anschluss, Bandbreite,
  Kundennr. → ein `access_credentials`-Record `kategorie='provider'`, `anwendung=<Provider>`,
  `kundennummer=<Kundennr.>`, `bemerkung="<Anschluss>, <Bandbreite>"`. Keine neuen Spalten.
- **LAN:** Netz → `ip_adressbereich`, Gateway → `gateway`, DNS → `dns`, DHCP → `dhcp_bereich`, Domäne →
  `domaene` (vorhandene Validierung `field-validate.js`).
- **VLANs:** kundenweiter Record-Typ `vlans` (`vlan_id` 1–4094 eindeutig je Kunde, `name`, `bemerkung`);
  Netz und Zweck landen in `bemerkung` („192.168.20.0/24 – Telefone“). Im Formular bleiben sie unter dem
  Standort, gespeichert wird kundenweit.
- **WLAN:** Tabelle `wlans` je Standort, Passwort verschlüsselt wie heute.
- **Zugangsdaten:** `access_credentials` (anwendung=Wofür, portal=Adresse, benutzer, passwort).
- **Schränke:** `racks (name, height_u, location_id)`. Das Feld „Raum“ entfällt (kein Datenfeld, YAGNI).
- **Geräte mit Schrank:** Rack-Gerät in `devices` (type aus `DEVICE_TYPES`: switch, patchpanel, firewall,
  router, server, ups, other; HE „10–14“ → `position_u=10, height_u=5`) **plus** `general_devices`-Eintrag mit
  IP und Hersteller/Modell in `bemerkungen`, verknüpft über `linked_device_id`. Ohne Schrank: nur
  `general_devices`. Typ-Auswahl im Formular = `DEVICE_TYPES` + NAS/Drucker/Sonstiges (→ `other` im Rack).
- **Entwurfs-Passwörter:** alle Geheimnisse eines Entwurfs als ein verschlüsselter Blob `secrets_enc`, AAD
  `starter_drafts:secrets_enc:<draftId>`; nicht in `ENCRYPTED_SPECIAL_COLUMNS`. Beim Anlegen werden die Werte
  mit der normalen Kunden-AAD neu verschlüsselt; der Entwurf wird danach gelöscht.
- **Autosave:** eigener kleiner Mechanismus (Speichern 1,5 s nach letzter Änderung + beim Verlassen),
  `shared/save-bar.js` ist dafür nicht geeignet.
- **Neue interne Routen:** customers `POST /api/internal/customers/:id/contacts` (Portal immer `none`),
  `PUT /api/internal/customers/:id/groups`; tickets `POST /api/internal/contracts`; status: doku in die
  Allowlist von `POST /api/internal/monitors/from-lookup`. Kennt eine Ziel-App die neue `central_id` noch
  nicht (Sync alle 60 s), zieht sie einmal sofort (`sync.pull()`) und antwortet sonst 409 → Punkt bleibt
  „Nacharbeit“; status legt nie still einen Monitor ohne Kunden an.
- **Zentral anlegen:** `sync.create` schickt nur `{name}` → doku ruft `POST /api/internal/customers` direkt mit
  allen Stammdaten (`X-Actor` = Nutzer), danach lokaler Cache-Eintrag nach dem Muster `reactivateCentral`.
  Übernehmen: interne `PUT /api/internal/customers/:id` nur mit leeren Feldern + `status: aktiv`.
- **Sammel-Einladung:** customers bekommt den Deep-Link `#/kunden/<uuid>?einladen=<kontaktIds>`, der den
  Portal-Abschnitt öffnet und „Einladungen verschicken (n)“ anbietet (nutzt die vorhandene Einzel-Einladung,
  Recht `customers.portal`, schaltet bei Bedarf `portalEnabled` nach Rückfrage ein).
- **Handbuch:** vorhandenes Kapitel `know/handbuch/neuer-kunde.md` („Einen neuen Kunden aufnehmen“) wird auf
  den Starter umgeschrieben statt ein zweites Kapitel anzulegen.

## Doku für den Nutzer

- Neues Handbuch-Kapitel (`know/handbuch/`, siehe Memory „Handbuch“): „Neuen Kunden einrichten (Starter)“ —
  wann nutzen, Abschnitte, Entwurf, Übernehmen eines Interessenten, was nach „Alles anlegen“ passiert,
  Nacharbeit/Erneut versuchen, Portal-Einladungen, was der Starter bewusst nicht abfragt.
- Kapitel zu Kundenstamm/doku dort anpassen, wo „Kunde anlegen“ bzw. „Anbinden“ beschrieben ist.
- `docs/current-state.md` nachziehen.

## Ablauf von „Alles anlegen“ (Ansatz A)

1. **Validieren** (eigener, ablehnender Schritt, Bauregel 16): ganzer Entwurf serverseitig geprüft; bei
   Fehlern 422 mit Feldpfaden, nichts wird geschrieben.
2. **Kunde zentral anlegen**: Kundenstamm `POST /api/internal/customers` (serviceAuth), danach den Kunden in
   doku anbinden (gleicher Weg wie `POST /api/customers/anbinden`). Idempotenz: Entwurf merkt sich die
   erhaltene Kunden-ID; ein Wiederholen nach Abbruch legt keinen zweiten Kunden an.
3. **doku-Teil in einer Transaktion**: Standorte → Netzwerk/VLANs/WLANs → Zugangsdaten (verschlüsselt mit
   AAD Tabelle/Feld/Kunde wie überall) → Racks → Geräte. Schlägt etwas fehl: Rollback, Entwurf bleibt,
   Fehlermeldung zeigt den Abschnitt.
4. **Nebendienste** (je einzeln, Fehler brechen nichts ab): Kontakte (+ Einladungen) im Kundenstamm,
   Kundengruppe, Vertrag/SLA in tickets, Monitore in status, Mail-Zuordnung in tickets, Notfallhandbuch,
   RMM-Enrollment-Profil in doku. Jeder fehlgeschlagene Punkt wird in der vorhandenen Einrichtungs-Karte
   (`customers/lib/onboarding.js`) als offen/„nachholen“ sichtbar; erfolgreiche Punkte werden dort als erledigt
   markiert.
5. **Ergebnisseite**: Liste ✓/✕ je Punkt mit Link zum angelegten Objekt; Entwurf wird gelöscht, sobald der
   doku-Teil erfolgreich war (Nebendienst-Fehler hängen dann an der Einrichtungs-Karte, nicht am Entwurf).

Reihenfolge-Begründung: Kontakte gehören in den Kundenstamm, aber ihr Fehlschlag darf den doku-Teil nicht
verhindern — daher nach der Transaktion.

## Entwurf

- Tabelle in doku (neue Migration nach `docs/betrieb/migrationen.md`), ein Entwurf pro Techniker und Kunde-in-Arbeit,
  JSON-Inhalt; **alle Passwortfelder verschlüsselt** (gleiche Krypto wie Zugangsdaten), Rest als jsonb
  (`JSON.stringify` vor dem Schreiben).
- Autosave über das vorhandene `shared/save-bar.js`-Muster; „Entwurf verwerfen“ mit `stackDialog.confirm`.
- Entwürfe älter als 30 Tage werden automatisch gelöscht (Hinweis in der Liste).
- Liste offener Entwürfe als Einstieg („Weitermachen: Testkunde GmbH, zuletzt 14:32“).

## Einstieg / Navigation

- Kundenstamm: Knopf „Kunde anlegen“ führt in den Starter (doku). Das bisherige Kurzformular bleibt als
  Link „nur Stammdaten anlegen“ im Starter-Kopf erreichbar — keine Funktion geht verloren.
- doku: „Kunde anbinden“-Dialog bekommt den Starter als Hauptweg; der vorhandene Schrank-Assistent
  (`openNewCustomerSetupWizard`) geht im Starter auf (Abschnitt Schränke) und entfällt als eigener Weg.
- Eine Adresse: `doku …/#/kunde-einrichten` (bzw. `/#/kunde-einrichten/<entwurf-id>`).

## Rechte

- Starter braucht die Rechte, die die Einzelschritte brauchen (Kunde anlegen, doku bearbeiten, doku.secrets
  für Zugangsdaten). Fehlt ein Recht, ist der Abschnitt sichtbar, aber gesperrt mit Hinweis — nie still
  übergangen.

## Feldliste

- Eine Datei (z. B. `doku/public/starter-fields.js` + gespiegelt serverseitig für die Validierung, oder eine
  gemeinsame Definition, die Server und Client laden) beschreibt Abschnitte, Felder, Typ, Ziel, Vorschläge.
  Neues Feld = ein Eintrag + ggf. Zuordnung im Schreibschritt.

## Oberfläche

- Gemeinsame Bausteine: `.view-header`, `.card`, `.form-grid`, `.data-table`, `label.check`, `btn`, `badge`,
  `stackDialog`, Passwort-Muster (maskiert/Auge/Kopieren). Kein app-eigener Stepper-Stil außerhalb einer
  kleinen Seitenleiste; Status nie nur per Farbe (✓/Wort).
- Hell und dunkel prüfen; Handy-Breite: Sprungmarken werden zur waagrechten Leiste.

## Tests

- Server: Validierung (Pflicht, Formate, HE-Überschneidung, doppelte IP), Transaktions-Rollback bei Fehler in
  Schritt 3, Idempotenz bei Wiederholung nach Schritt 2, Nebendienst-Fehler → Einrichtungs-Karte offen,
  Passwörter nie im Klartext im Entwurf/Log.
- E2E-Durchlauf im Browser mit Testkunde, danach Löschen über den normalen Weg (Generalprobe).

## Dem Bauenden überlassen

- Genaue doku-Tabellen/Funktionen für Netzwerk, WLAN, Racks, Geräte (vorhandene Routen:
  `doku/routes/locations.js`, `network.js`, `rack-routes.js`, `routes/records.js`) — die Schreiblogik dort
  wiederverwenden statt duplizieren.
- Ob Vertrag/SLA/Monitore/Mail-Zuordnung bereits interne Endpunkte haben oder neue `/api/internal/*`-Routen
  mit serviceAuth-Allowlist brauchen.
- Genaue Prüfregeln auf der Prüfseite über die oben genannten hinaus.
