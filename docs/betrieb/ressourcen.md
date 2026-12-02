# Ressourcengrenzen der Container

Stand 2026-11-18 (Paket vf-w2-h, Architektur-Review S6, Sicherheits-Grundcheck Nr. 6). Ziel: ein
ausufernder Dienst (Leck, Lastspitze, Upload-Flut) wird allein von Docker beendet und neu gestartet
(`restart: unless-stopped`), statt Postgres oder Authentik per OOM-Killer des Hosts mitzureißen.
Die Grenzen sind **bewusst großzügig** (mindestens das 1,5-Fache der gemessenen Spitze, meist
deutlich mehr). Sie sind Obergrenzen, keine Reservierung: der Host (7,7 GB RAM, 4 GB Swap) muss
die Summe nicht gleichzeitig bereitstellen können.

## Messung

Gemessen am 2026-11-18 auf dem Prod-VPS (lesend):

- **Jetzt:** `docker stats --no-stream` (RSS + Cache im Leerlauf).
- **Spitze:** `memory.peak` der cgroup (`/sys/fs/cgroup/system.slice/docker-<id>.scope/memory.peak`)
  seit dem letzten Start des Containers (5 Tage bis 6 Wochen Laufzeit). Enthält auch den
  Seitencache; der wird unter einer Grenze zuerst zurückgegeben und führt nicht zum OOM.
- **anon + swap:** für die großen Dienste aus `memory.stat`/`memory.swap.current` (der Teil, der
  wirklich gehalten werden muss).

| Dienst | jetzt | Spitze | anon + swap | `mem_limit` | `pids_limit` | Härtung |
|---|---|---|---|---|---|---|
| authentik-server | 732 MiB | 943 MiB | 575 + 101 MiB | 1536m | – | nnp |
| authentik-worker | 289 MiB | 397 MiB | – | 1g | – | nnp |
| postgresql | 262 MiB | 870 MiB | 67 + 12 MiB (Rest Cache) | 1536m | – | nnp |
| caddy | 48 MiB | 166 MiB | 33 + 1 MiB | 512m | – | nnp |
| remote (MeshCentral) | 152 MiB | 693 MiB | 107 + 0 MiB (410 Cache) | 1536m | – | nnp |
| dashboard / authbrand | 12 MiB | 18–20 MiB | – | 128m | – | nnp |
| shared | 33 MiB | 80 MiB | – | 256m | – | nnp |
| convert | 87 MiB | 202 MiB | 45 + 6 MiB | 1g | 512 | node-app |
| speak | 69 MiB | 91 MiB | – | 1g | 512 | node-app |
| go | 238 MiB | 692 MiB | 221 + 155 MiB | 1g | 256 | node-app |
| lookup | 123 MiB | 350 MiB | 114 + 80 MiB | 768m | 256 | node-app |
| doku | 97 MiB | 153 MiB | – | 768m | 256 | node-app |
| tickets | 57 MiB | 81 MiB | – | 768m | 256 | node-app |
| share | 71 MiB | 166 MiB | 37 + 0 MiB | 512m | 256 | node-app |
| know | 65 MiB | 118 MiB | – | 512m | 256 | node-app |
| status | 68 MiB | 136 MiB | – | 512m | 256 | node-app |
| customers | 44 MiB | 68 MiB | – | 512m | 256 | node-app |
| portal | 34 MiB | 53 MiB | – | 384m (seit 09-24) | 256 | node-app |
| settings, profile, pass, labels, runbooks, emergency | 32–45 MiB | 51–70 MiB | – | 384m | 256 | node-app |
| sites-gateway / sites-admin | 29 / 25 MiB | 41 / 31 MiB | – | 384m | 256 | node-app |

Prozesse/Threads gemessen: Node-Apps 11, Postgres 28, remote 23, authentik 19–22. `pids_limit`
zählt Threads mit; convert (LibreOffice/ffmpeg) und speak (ffmpeg) bekommen deshalb 512.

Begründungen der Ausreißer:

- **tickets/doku 768m:** Monatsberichte, PDF-Erzeugung und Exporte puffern im Speicher; die Spitze
  ist im Messzeitraum nicht unbedingt aufgetreten.
- **go 1g:** hält dauerhaft gut 370 MiB (anon + swap), Spitze knapp 700 MiB.
- **Node-Heap:** Node 24 richtet die Heap-Obergrenze nach der cgroup-Grenze aus. Unter 384m wird
  der Heap so klein, dass große Exporte scheitern könnten — daher keine Node-App unter 384m.

## Härtung

- **nnp** = `no-new-privileges:true` (Anker `service-hardening`). Seit 2026-11-18 auch für caddy,
  dashboard, authbrand, shared, postgresql, authentik-server/-worker. Diese Images starten als root
  bzw. Nutzer 1000 und geben Rechte nur ab (postgres per `su-exec`) — das bleibt unter nnp erlaubt.
- **Fremd-Images seit 2026-12-02** ebenfalls `cap_drop: [ALL]` und `pids_limit`. Zurück bekommt
  jeder nur, was sein Start braucht — erprobt auf Wegwerf-Containern mit denselben Images:
  - caddy, dashboard, authbrand, shared: `NET_BIND_SERVICE` (root im Container bindet Port 80/443);
    Daten-, Konfigurations- und Protokoll-Volume gehören root und bleiben ohne `DAC_OVERRIDE` schreibbar.
  - postgresql: `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`. Nur mit `SETGID`/`SETUID`
    scheitert der Entrypoint an `chmod` auf dem Datenverzeichnis (geprüft).
  - authentik-server/-worker (uid 1000) und remote (MeshCentral, root, Port 4430): keine.
  - `pids_limit`: caddy 1024, statische Caddys 256, postgresql 512 (ein Prozess je Verbindung),
    authentik 1024, remote 512. Gemessen im Betrieb: jeweils 12–23 Prozesse/Threads.
  `scripts/test/compose-haertung.test.js` prüft das für jeden Dienst; ein neues `cap_add` braucht
  dort einen Eintrag und hier eine Begründung.
- **node-app** = nnp + `cap_drop: [ALL]` + `pids_limit: 256`. Alle Node-Apps laufen als `node`
  (`USER node` im Dockerfile) und brauchen keine Fähigkeit.
- **status** war bisher ohne nnp, weil der Ping-Monitor das setuid-`ping` von Alpine nutzte. Docker
  setzt im Container `net.ipv4.ping_group_range=0 2147483647` (geprüft), `ping` nutzt dann
  ICMP-Datagram-Sockets ohne Sonderrechte — lookup pingt unter nnp schon so (geprüft: erfolgreich).

## Nach dem Ausrollen prüfen

```sh
docker compose up -d   # erzeugt alle Dienste mit Grenzen neu
docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}\t{{.PIDs}}'
docker exec stack-status-1 ping -c1 -W2 1.1.1.1   # Ping-Monitor ohne setuid
docker inspect -f '{{.Name}} {{.State.OOMKilled}} {{.RestartCount}}' $(docker ps -q)
```

Ein Container mit `OOMKilled=true` oder steigendem `RestartCount` braucht eine höhere Grenze
(Messung wiederholen, Tabelle nachziehen). Nach Monaten erneut `memory.peak` lesen und die Tabelle
aktualisieren.
