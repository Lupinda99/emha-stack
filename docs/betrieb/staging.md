# Staging-Umgebung (Masterplan Kap. 157)

Seit 2026-09-16 läuft ein zweiter, vollständiger Stack auf demselben VPS:

| | Produktiv | Staging |
|---|---|---|
| Verzeichnis | `/opt/stack` | `/opt/stack-staging` (eigener Checkout von `origin/main`) |
| Compose-Projekt | `stack` | `staging` (`docker-compose.yml` + `docker-compose.staging.yml`) |
| Hosts | `*.emha.app` | `*.staging.emha.app` (z. B. `doku.staging.emha.app`) |
| TLS | eigener Caddy, Port 80/443 | **Produktiv-Caddy** terminiert und reicht per HTTP über das Netz `staging-link` an `staging-caddy-1` weiter |
| Docker-Netze | `stack_edge`, `stack_db`, … | `staging_edge`, `staging_db`, … — eigene, von compose angelegt ([netze.md](netze.md)) |
| Datenbank | `stack-postgresql-1` | `staging-postgresql-1`, eigene Rollen/Passwörter, **keine Kundendaten** |
| Secrets | `/opt/stack/.env` | `/opt/stack-staging/.env` — alle neu erzeugt, keine API-Keys (Anthropic/ElevenLabs/Azure leer) |
| SSO | authentik | eigenes authentik mit **Kopie der Konfiguration** (Provider, Gruppen, Benutzer, TOTP) — Hosts umgeschrieben, Sitzungen/Tokens/Ereignisse gelöscht |
| Agenten | echte Geräte | eigene Enrollment-Token; ein Staging-Token wird von Produktiv mit 401 abgewiesen (geprüft) |

Anmeldung: dieselben Benutzer und TOTP-Geräte wie produktiv (Stand der Kopie). Kosmetik: die
Login-Seite und einige Links zeigen auf `emha.app`, weil die Hostnamen im Frontend fest stehen —
für Tests unerheblich, für ein „echtes" zweites Produkt wäre das der nächste Schritt.

## Ablauf ab jetzt (Kap. 157: erst Staging, dann Produktion)

```bash
# 1. Änderung committen und pushen (pre-push-Hook = CI)
# 2. Staging auf den Stand bringen
/opt/stack-staging/scripts/staging/deploy.sh          # origin/main, oder: deploy.sh <ref>
# 3. auf *.staging.emha.app prüfen
# 4. Produktiv nachziehen — baut nur die geänderten Dienste
/opt/stack/scripts/promote.sh
```

`deploy.sh` erzeugt `caddy/Caddyfile.staging` jedes Mal neu aus `caddy/Caddyfile`
(`scripts/staging/make-caddyfile.sh`) — die Datei wird nie von Hand gepflegt.

## Einmalige Einrichtung (bereits erledigt, für einen neuen Host)

```bash
docker network create staging-link     # einziges externes Netz; die übrigen legt compose an (staging_edge …, docs/betrieb/netze.md)
git clone git@github-emha:Lupinda99/emha-stack.git /opt/stack-staging
# .env nach .env.example anlegen, alle Werte neu (openssl rand -hex 24), DOMAIN=staging.emha.app
cd /opt/stack-staging && scripts/staging/make-caddyfile.sh
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d postgresql
scripts/staging/init-db.sh        # Rollen, DBs, Erweiterungen, authentik-Kopie mit Host-Umschreibung
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --build
# Produktiv: Caddy hängt an staging-link (docker-compose.yml) und hat den Staging-Block im Caddyfile
```

DNS: `*.staging.emha.app → A 217.154.168.105`.

## Grenzen

- Staging teilt Kernel, Docker und Platte mit Produktiv (Entscheidung 2026-09-16: reicht für die
  Testphase; eigener VPS, sobald RMM produktiv Geräte steuert).
- Kein Backup von Staging — es ist jederzeit aus `init-db.sh` neu aufsetzbar.
- Speicher: Staging belegt rund 1,3 GB RAM (authentik ist der Löwenanteil). `docker stats` zeigt es.
- Wenn ein Agent gegen Staging getestet werden soll: MSI aus `doku.staging.emha.app` laden — die
  trägt `SERVER_URL=https://doku.staging.emha.app` und einen Staging-Token.
