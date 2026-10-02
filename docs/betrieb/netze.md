# Netz-Segmentierung (Docker-Netze)

Stand 2026-10-02, Paket netz, **Stufe 1: Infrastruktur trennen**. Wer in welches Netz gehört und welche
Dienste miteinander sprechen, steht maschinenlesbar in `scripts/netze/netzplan.json`; die Tabellen
unten sind daraus erzeugt. Der Wächter `scripts/test/compose-networks.test.js` (läuft in jeder CI)
und der CI-Schritt „Compose: Syntax und Netz-Segmentierung" in `scripts/ci.sh` prüfen jede Änderung an
`docker-compose.yml`, am Staging-Overlay und am Code dagegen.

## Warum

Bis 2026-10 hingen alle Dienste gemeinsam im externen Netz `web`, die Postgres-Nutzer zusätzlich in
`internal`. Ein Container-Ausbruch oder eine SSRF-Lücke in irgendeiner App erreichte damit direkt:

- **Authentik** an Caddy vorbei — mit selbst gesetztem `X-Forwarded-For` (vertrauter Proxy), also ohne
  die Reputation-Sperre,
- **MeshCentral**, das Kundengeräte fernsteuert,
- jede andere App. Geschützt war das nur über Geheimnisse (App-Sperre, Dienst-Tokens).

Stufe 1 nimmt die Infrastruktur aus dieser Reichweite. Die Apps untereinander bleiben in Stufe 1 in
einem gemeinsamen Netz; dort schützen weiter App-Sperre und Dienst-Tokens
([service-auth.md](service-auth.md)).

## Stufe 1 — was gilt

- **`edge`**: Caddy und jede App mit Host-Block. Darüber laufen auch die Kanten App → App und der
  Internet-Ausgang der Apps.
- **`db`** (`internal`): Postgres und nur die Apps mit eigener Datenbank (know, doku, go, profile).
- **`auth-db`** (`internal`): Postgres und Authentik (Server, Worker).
- **`auth`**: Caddy, authbrand und settings mit Authentik — sonst niemand.
- **`remote`**: Caddy und doku mit MeshCentral — sonst niemand.
- **`staging-link`** (extern): nur Caddy, Kante zum Staging-Stack.

Compose legt die Netze selbst an (`stack_edge`, `stack_db` …, auf Staging `staging_edge` …). Kein Netz
außer `staging-link` hat einen festen Namen — sonst teilten sich Produktiv und Staging ein Netz.

### Entscheidungen und Abweichungen von der Spec

1. **Kein eigenes `apps`-Netz.** Ein Docker-Netz ist kein Stern, sondern vollständig vermascht: alle
   Apps hängen für Caddy ohnehin in `edge` und erreichen sich darüber. Ein deckungsgleiches `apps`-Netz
   brächte keine Trennung, kostete aber je Stack einen weiteren Adressbereich. Die Kanten-Tabelle wird
   trotzdem gepflegt und geprüft — sie ist die Vorlage für Stufe 2.
2. **`auth` ist zweigeteilt.** Hinge Postgres mit in `auth`, erreichten Caddy und settings erstmals die
   Datenbank (vorher nicht). Deshalb `auth` (Caddy, authbrand, settings ↔ Authentik) und `auth-db`
   (Authentik ↔ Postgres). Nebeneffekt: die Postgres-Apps erreichen Authentik nicht mehr direkt.
3. **`internal: true` nur für `db` und `auth-db`.** `internal` regelt nur den Weg ins Internet, nicht wer
   wen erreicht — das regelt die Mitgliedschaft. Authentik hatte bisher Internet und nutzt es (u. a.
   Mailversand des Workers, Versionsprüfung); MeshCentral holt beim Start sein TLS-Zertifikat über
   `https://remote.<domain>` (`certUrl`, also über die öffentliche Adresse) und lädt bei Bedarf Module
   nach. Beides ohne Ausgang umzustellen wäre ein eigenes Risiko ohne Trenngewinn. Postgres hat kein
   Internet, wie vorher.
4. **authbrand gehört in `auth`.** Die Anmeldeoberfläche reicht `?ui=authentik` an Authentik durch
   (`authbrand/Caddyfile`) — gefunden über den Code-Abgleich des Wächters.
5. **Authentik vertraut allen privaten Bereichen** (`AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS:
   172.16.0.0/12,192.168.0.0/16,10.0.0.0/8`). Docker vergibt die Subnetze frei; sind die 172er
   aufgebraucht, kommen 192.168er. Mit dem alten Wert `172.16.0.0/12` zählte Authentik dann jeden
   Fehlversuch auf die Caddy-Adresse und sperrte nach fünf Versuchen alle Benutzer. Weil nur noch
   Caddy, authbrand, settings, der Worker und Postgres Authentik erreichen, ist das enger als vorher.
6. **Keine externen Netze mehr außer `staging-link`.** Das Staging-Overlay braucht deshalb keinen
   eigenen `networks`-Abschnitt mehr (früher `web` → `staging-web`), und `install.sh` legt nur noch
   `staging-link` an.

## Der Wächter

`scripts/test/compose-networks.test.js` (über `scripts/netze/pruefen.js`, YAML-Leser
`scripts/netze/yaml.js`, nur Node-Bordmittel) prüft Produktiv und Produktiv + Staging-Overlay:

- Netze und Eigenschaften wie im Plan (`internal`, extern, kein fester Name),
- jeder Dienst hängt ausdrücklich in Netzen; `db`, `auth-db`, `auth`, `remote`, `staging-link` haben
  genau ihre Mitglieder, Caddy hängt in `edge`,
- geschützte Dienste (Postgres, Authentik, MeshCentral) erreicht nur, wer laut Plan darf,
- wer Postgres-Zugangsdaten hat (`PGHOST`, `AUTHENTIK_POSTGRESQL__HOST`, `DATABASE_URL`), hängt in einem
  Postgres-Netz — und nur der; Postgres ohne Internet, alle anderen mit; nur Caddy veröffentlicht Ports,
- jede Kante der Tabelle hat ein gemeinsames Netz, und jede Kante, die der Code nennt
  (`http://<dienst>:<port>`, `serviceFetch("<app>")`, `*_URL`/`PGHOST` in compose, Caddyfile-Upstreams,
  die Empfänger-Allowlists der Dienst-Tokens — `serviceAuth({ app, allow: [...] })` und die `ROUTES` in
  `customers/lib/caller-auth.js` und `settings/lib/internal-callers.js`), steht in der Tabelle,
- der Stand vor der Segmentierung (`scripts/test/fixtures/compose-netze-vorher.yml`) und typische Fehler
  fallen durch.

In der CI prüft `scripts/ci.sh` zusätzlich mit Docker: `docker compose config -q` (mit .env) und das
Modell aus `docker compose config --no-interpolate --format json` gegen denselben Plan, samt Vergleich
mit dem eigenen YAML-Leser.

**Neue App oder neue Verbindung:** Netze in `docker-compose.yml` setzen, Kante(n) in
`scripts/netze/netzplan.json` eintragen, `node scripts/netze/pruefen.js --tabelle --write`, dann
`node --test scripts/test/compose-networks.test.js`. Ein neues Ziel in einem eingeschränkten Netz
(`auth`, `remote`, `db` …) braucht zusätzlich den Eintrag unter `nur` und `geschuetzt` — das ist Absicht.

## Runbook: Umstellung

`docker compose up -d` legt die neuen Netze an und erzeugt **jeden** Container einmal neu (Compose
erkennt die geänderte Netzliste). Jeder Dienst ist dabei Sekunden weg, Authentik bis etwa eine
Minute; bis alle neu sind, scheitern einzelne App-zu-App-Aufrufe kurz. Keine Daten ändern sich, keine
Migration. Die CI nimmt für die doku-Datenbanktests `stack_db`, solange es das nicht gibt
`stack_internal` — sie läuft also vor und nach der Umstellung.

### Vorher (einmal je Host)

```bash
# Platz für neue Netze: ohne eigene daemon.json reicht der Standardpool für etwa 30 Bridge-Netze.
# Staging und Produktiv brauchen je 5 neue; die alten bleiben bis zum Aufräumen stehen.
docker network ls --filter driver=bridge -q | wc -l              # vor Staging höchstens 20
docker network ls --filter driver=bridge -q | xargs docker network inspect \
  -f '{{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}' | sort -k2
```

Läge die Zahl darüber, zuerst verwaiste Netze gezielt entfernen (nicht `docker network prune`: das
nähme auch die Netze des Rückwegs mit). Fehlen trotzdem Adressen, bricht `docker compose up` mit
„could not find an available, non-overlapping IPv4 address pool" ab: Netze aufräumen und
`docker compose up -d --remove-orphans` wiederholen, sonst Rückweg (unten).

### 1. Staging

```bash
/opt/stack-staging/scripts/staging/deploy.sh        # nach dem Merge auf main; up -d --build --remove-orphans
cd /opt/stack-staging
C="docker compose -f docker-compose.yml -f docker-compose.staging.yml"
P=staging
```

### 2. Prüfen (Staging mit `C`/`P` von oben, Produktiv mit `C="docker compose"`, `P=stack`)

```bash
$C ps --format '{{.Name}} {{.Status}}' | grep -v '(healthy)'      # nach 1–2 Minuten leer
for n in edge db auth-db auth remote; do
  docker network inspect "${P}_$n" -f '{{.Name}} internal={{.Internal}} {{range .IPAM.Config}}{{.Subnet}}{{end}}: {{range .Containers}}{{.Name}} {{end}}'
done                                                               # Mitglieder wie in der Tabelle unten

# Trennung — jede Zeile muss mit "bad address" scheitern (kein gemeinsames Netz, kein Name):
$C exec -T tickets  wget -q -T 3 -O /dev/null http://postgresql:5432/
$C exec -T tickets  wget -q -T 3 -O /dev/null http://authentik-server:9000/-/health/live/
$C exec -T portal   wget -q -T 3 -O /dev/null http://remote:4430/
$C exec -T caddy    wget -q -T 3 -O /dev/null http://postgresql:5432/
$C exec -T settings wget -q -T 3 -O /dev/null http://postgresql:5432/
$C exec -T know     wget -q -T 3 -O /dev/null http://authentik-server:9000/-/health/live/

# Kanten — je Netz eine, jede Zeile muss "ok" drucken:
$C exec -T caddy    wget -q -T 3 -O /dev/null http://authentik-server:9000/-/health/live/ && echo ok   # auth
$C exec -T settings wget -q -T 3 -O /dev/null http://authentik-server:9000/-/health/live/ && echo ok   # auth (API)
$C exec -T doku     wget -q -T 3 -O /dev/null http://remote:4430/ && echo ok                           # remote
$C exec -T tickets  wget -q -T 3 -O /dev/null http://customers:3000/healthz && echo ok                 # edge, App → App
$C exec -T status   wget -q -T 3 -O /dev/null http://shared:80/tokens.css && echo ok                   # edge, Gesundheitsprüfung
$C exec -T doku     wget -q -T 3 -O - http://localhost:3000/readyz                                      # db: {"ready":true…}
$C exec -T authentik-worker ak healthcheck && echo ok                                                    # auth-db

# Internet: Postgres nein, Authentik/MeshCentral ja (Protokolle ohne Verbindungsfehler):
$C exec -T postgresql wget -q -T 3 -O /dev/null https://example.com/ ; echo "Postgres: Rückgabe $? (erwartet ≠ 0)"
$C logs --since 10m remote authentik-worker | grep -iE 'ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|unreachable' | tail   # leer
```

Durchklick (Browser, frischer Kontext; hell + dunkel ist hier nicht betroffen):

- **Login** end-to-end über `auth.<domain>`; danach unter Authentik → Ereignisse die echte Client-IP
  beim Login-Ereignis, **nicht** eine Docker-Adresse (sonst stimmen die vertrauten Proxys nicht).
- **edge**: ein Kunde im Kundenstamm, das Cockpit zeigt Tickets und Geräte (Fan-out).
- **auth**: Einstellungen → Benutzer & Rechte lädt die Benutzerliste (Authentik-API).
- **db**: doku und know zeigen Daten; **auth-db**: der Login selbst.
- **remote**: `https://remote.<domain>` öffnet nach SSO; in doku an einem Gerät „Fernsteuerung"
  starten (doku legt das Techniker-Konto über den Steuerkanal an).
- **Agent-Heartbeat** (Produktiv): in doku → RMM „zuletzt gesehen" eines Agenten springt innerhalb weniger
  Minuten weiter; MeshCentral zeigt die Agenten wieder verbunden.

### 3. Produktiv

```bash
cd /opt/stack
scripts/backup.sh               # Standard vor jedem Promote (die Umstellung ändert keine Daten)
scripts/promote.sh              # docker-compose.yml geändert → up -d --remove-orphans für alle Dienste
C="docker compose"; P=stack     # dann alle Prüfungen aus Schritt 2
```

### Rückweg

Staging: `/opt/stack-staging/scripts/staging/deploy.sh <commit-vor-der-Segmentierung>` (das alte
Overlay braucht das externe Netz `staging-web`: `docker network inspect staging-web >/dev/null 2>&1 ||
docker network create staging-web`).

Produktiv, sofort:

```bash
cd /opt/stack
docker network inspect web >/dev/null 2>&1 || docker network create web    # das alte Compose braucht es
git log --oneline -3 -- docker-compose.yml                                 # Commit vor der Segmentierung
git checkout <commit-vor-der-Segmentierung> -- docker-compose.yml docker-compose.staging.yml
docker compose up -d --remove-orphans                                      # alles zurück in web/internal
```

Danach den Arbeitsbaum wieder sauber machen: `git checkout HEAD -- docker-compose.yml
docker-compose.staging.yml` (ändert an den laufenden Containern nichts), Revert-Commit über den
normalen Weg (Branch, Push mit CI, Merge) und `scripts/promote.sh`. Die neuen, dann leeren Netze
entfernen: `docker network rm stack_edge stack_db stack_auth stack_auth-db stack_remote`.

### Aufräumen (nach einigen Tagen ohne Befund)

```bash
docker network inspect stack_internal web staging_internal staging-web \
  -f '{{.Name}}: {{range .Containers}}{{.Name}} {{end}}'      # alle ohne Container
docker network rm stack_internal staging_internal               # legt ein Rückweg bei Bedarf neu an
docker network rm web staging-web                               # Rückweg: docker network create web
```

### Kundeninstallationen

`./update.sh` erkennt die geänderte `docker-compose.yml` und gleicht alle Dienste ab (`up -d
--remove-orphans`) — die Netze entstehen dabei von selbst, mit derselben kurzen Unterbrechung. Das
alte externe Netz `web` und `stack_internal` bleiben ungenutzt stehen und lassen sich wie oben
entfernen. Neue Installationen legen `web` nicht mehr an.

## Stufe 2 (später)

Paarweise statt gemeinsam: je App ein Netz zu Caddy (`edge-<app>`) und je Empfänger ein Netz mit genau
seinen Aufrufern aus der Kanten-Tabelle (z. B. `to-settings`). Vorher nötig: ein eigener Adresspool
(`default-address-pools` mit /24-Netzen in `/etc/docker/daemon.json`, Neustart des Docker-Dienstes),
denn mit Staging wären das deutlich über 60 Netze; außerdem eine Antwort darauf, wie `status` die
Gesundheit aller Dienste prüft (eigenes Netz zu jedem oder über Caddy).

## Netzplan (erzeugt)

Nicht von Hand ändern — Quelle `scripts/netze/netzplan.json`, Mitglieder aus `docker-compose.yml`:
`node scripts/netze/pruefen.js --tabelle --write`.

<!-- netzplan:start -->
### Netze

| Netz | Internet | Mitglieder | Zweck |
|---|---|---|---|
| `edge` | ja | authbrand, caddy, convert, customers, dashboard, doku, emergency, go, know, labels, lookup, pass, portal, profile, runbooks, settings, share, shared, sites-admin, sites-gateway, speak, status, tickets | Caddy ↔ jede App mit Host-Block, zugleich der Weg der Apps untereinander (Kanten-Tabelle) und ihr Ausgang ins Internet. Stufe 1: ein gemeinsames Netz, Stufe 2 trennt paarweise. |
| `db` | nein (`internal: true`) | doku, go, know, postgresql, profile | Postgres ↔ die Apps mit eigener Datenbank. Kein Internet; SQLite-Apps gehören nicht hinein. |
| `auth-db` | nein (`internal: true`) | authentik-server, authentik-worker, postgresql | Postgres ↔ Authentik. Eigenes Netz, damit weder die DB-Apps Authentik noch Caddy/settings Postgres erreichen. |
| `auth` | ja | authbrand, authentik-server, authentik-worker, caddy, settings | Caddy (forward_auth, auth.<domain>), authbrand (Standardoberfläche) und settings (Authentik-API) ↔ Authentik. Nicht internal: Authentik hatte bisher Internet und nutzt es (u. a. Mailversand des Workers, Versionsprüfung); das bleibt so. Die Trennung macht die Mitgliederliste, nicht das Flag. |
| `remote` | ja | caddy, doku, remote | Caddy (remote.<domain>, Agenten) und doku (Steuerkanal ws://remote:4430) ↔ MeshCentral. Nicht internal: MeshCentral holt beim Start das TLS-Zertifikat über certUrl (https://remote.<domain>, also über die öffentliche Adresse) und lädt bei Bedarf fehlende Module nach. |
| `staging-link` | extern angelegt | caddy | Nur Caddy: Produktiv-Caddy ↔ staging-caddy-1 (*.staging.<domain>, caddy/extra). Bei Kunden leer, muss aber existieren (install.sh legt es an). |

### Geschützte Dienste

| Dienst | erreichbar nur von | Warum |
|---|---|---|
| `postgresql` | authentik-server, authentik-worker, doku, go, know, profile | Datenbank aller Postgres-Apps und von Authentik; sonst niemand, auch nicht Caddy oder settings. |
| `authentik-server` | authbrand, authentik-worker, caddy, postgresql, settings | Wer Authentik direkt erreicht, kann X-Forwarded-For setzen (vertrauter Proxy) und umgeht Caddy. |
| `authentik-worker` | authbrand, authentik-server, caddy, postgresql, settings | Hängt für seinen Internet-Ausgang in auth; dieselbe Nachbarschaft wie der Server. |
| `remote` | caddy, doku | MeshCentral steuert Kundengeräte; nur Caddy (Oberfläche, Agenten) und doku (Konten, Sitzungen) sprechen mit ihm. |

### Kanten-Tabelle

| Quelle | Ziel | über | Wofür |
|---|---|---|---|
| caddy | authbrand, convert, customers, dashboard, doku, emergency, go, know, labels, lookup, pass, portal, profile, runbooks, settings, share, shared, sites-admin, sites-gateway, speak, status, tickets | `edge` | Host-Blöcke (reverse_proxy, import sso_app), forward_auth für remote.<domain> an doku, on-demand-TLS /ask an sites-gateway |
| caddy | authentik-server | `auth` | forward_auth, /outpost.goauthentik.io/*, auth.<domain> |
| caddy | remote | `remote` | remote.<domain>: MeshCentral-Oberfläche und Agent-Verbindungen |
| caddy | staging-caddy-1 | `staging-link` | *.staging.<domain> an den Staging-Stack (caddy/extra, nur emha) |
| authbrand | authentik-server | `auth` | ?ui=authentik: Durchreiche zur Authentik-Standardoberfläche (authbrand/Caddyfile) |
| authentik-server | postgresql | `auth-db` | Authentik-Datenbank |
| authentik-worker | postgresql | `auth-db` | Authentik-Datenbank |
| settings | authentik-server | `auth` | Benutzer & Rechte über die Authentik-API (AUTHENTIK_API_URL) |
| settings | customers, tickets | `edge` | Kundenstamm-Einstellungen, Glocke, Ereignisse; Mail-Eingang an tickets |
| settings | customers, doku, emergency, know, lookup, portal, runbooks, status, tickets | `edge` | zentrales Protokoll: audit-export je App (settings/lib/audit-collector.js) |
| customers | portal, settings, tickets | `edge` | Portal-Verwaltung; Einladungs- und Adressmails, Zuständige, Rechte; Meine Tickets, Auskunft, Anonymisieren |
| customers | doku, emergency, go, know, labels, lookup, runbooks, settings, share, sites-gateway, speak, status, tickets | `edge` | Cockpit-Fan-out (Summary, Attention, Suche), Export-Paket, Onboarding-Prüfungen |
| doku | postgresql | `db` | eigene Datenbank |
| doku | customers, emergency, know, runbooks, settings, status, tickets | `edge` | Kundenstamm, Mail/Benachrichtigungen, Benutzer, M365; Alarm → Ticket, Geräte-Tickets, Monitore, Durchläufe, Offboarding, Vorfälle, Wissen |
| doku | remote | `remote` | MeshCentral-Steuerkanal ws://remote:4430 (Techniker-Konten, Sitzungen) |
| tickets | customers, doku, know, profile, runbooks, settings, share, status | `edge` | Kundenstamm, Geräte/RMM, Wissen, Abwesenheiten, Runbooks, Mail/Abrechnung, Freigaben, Monatsbericht |
| status | customers, doku, settings, tickets | `edge` | Kundenstamm, doku /metrics und Monatsbericht, Mail/DMARC, Alarm → Ticket |
| status | authbrand, convert, customers, dashboard, doku, emergency, go, know, labels, lookup, pass, profile, runbooks, share, shared, speak, tickets | `edge` | Gesundheitsprüfung der Dienste (status/lib/internal-checks.js) |
| portal | customers, emergency, know, runbooks, settings, share, status, tickets | `edge` | Kundenportal: Anmeldung, Tickets, Inhalte, Status, Dateien, Anmeldemail |
| runbooks | customers, doku, settings, tickets | `edge` | Kundenstamm, Geräte, Mail, Rückkanal ans Ticket |
| emergency | customers, doku, profile, runbooks, settings | `edge` | Kundenstamm, Notfall-Fakten, Bereitschaft, Übungen, Mail |
| know | postgresql | `db` | eigene Datenbank |
| know | customers, settings, tickets | `edge` | Kundenstamm, Rechte/Logo, Tickets zum Eintrag |
| go | postgresql | `db` | eigene Datenbank |
| go | customers, settings | `edge` | Kundenstamm, Mail/Rechte/Logo |
| profile | postgresql | `db` | eigene Datenbank |
| profile | settings | `edge` | Benachrichtigungen, Sicherheit, Kollegen |
| lookup | customers, settings, status, tickets | `edge` | Kundenstamm, Rechte/Logo, Monitore anlegen, Alarm → Ticket |
| labels | customers, doku, settings | `edge` | Kundenstamm, Geräte aus doku, Rechte |
| share | customers, settings | `edge` | Kundenstamm, Ereignisse, Mail/Rechte |
| pass | customers, settings | `edge` | Ereignis secret.viewed, Rechte |
| speak | customers | `edge` | Kundenstamm-Abgleich |
| sites-gateway | settings | `edge` | Kontaktformular: Versand über den Mail-Konnektor |
<!-- netzplan:end -->
