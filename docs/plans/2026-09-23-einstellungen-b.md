# Einstellungen – Teil B: Benutzer & Rechte (2026-09-23)

Vertrag: `docs/superpowers/specs/2026-09-23-einstellungen-design.md`, Abschnitt 6 und 8.
Nur Dateien der Dateihoheit B wurden angelegt. Nichts gepusht, nichts deployt, kein Serverzugriff.

## Dateien

| Datei | Inhalt |
|---|---|
| `settings/lib/authentik/client.js` | HTTP-Client für die API v3 mit `node:http` (setzt den Host-Kopf, siehe unten), Paginierung, Fehlerarten (`nicht-eingerichtet`, `nicht-erreichbar`, `keine-berechtigung`, `abgelehnt`, `nicht-gefunden`) |
| `settings/lib/authentik/directory.js` | Nutzer/Gruppen/Mitgliedschaft/Recovery-Link, `isSuperuser(username)` (60 s gecacht), `activeAdminCount()`, `usersInGroup(name)` für notify |
| `settings/lib/authentik/rules.js` | reine Validierung und Schutzregeln, erkennt interne Konten |
| `settings/lib/authentik/modules.js` | Anzeigenamen der `tool-*`-Gruppen, Hinweis „für alle offen“ |
| `settings/lib/authentik/fake.js` | Authentik-Attrappe mit denselben Rechteprüfungen (für Tests und `node lib/authentik/fake.js 3529 dev-token` im dev-proxy) |
| `settings/lib/authentik/index.js` | Einstieg, `getDirectory()` als Singleton aus der Umgebung |
| `settings/routes/users.js` | Router nach Vertrag 8 |
| `settings/public/users.js` | `window.settingsUsers.render(container, ctx)` |
| `settings/test/users.test.js`, `settings/test/users-rules.test.js` | 30 Tests, alle grün unter Node 22.20 (Ports 3521–3528) |
| `authentik/blueprints/settings-service-account.yaml` | Rolle, Dienstkonto, Token, Wiederherstellungs-Ablauf |

## Einbindung durch A

```js
app.use("/api/users", require("./routes/users")({ db, requireAdmin, audit, mail, currentUser }));
```

- `requireAdmin`: Middleware; der Router hängt sie selbst vor jede Route.
- `currentUser(req)` → `{ username, … }` (ein String als Benutzername geht auch).
- `audit({ actor, action, target, before, after })`: Einträge `user.create`, `user.invite`,
  `user.update`, `user.access`, `user.deactivate`, `user.activate`, `user.reset-password`.
  `target` ist der Benutzername. Einladungslinks landen nie im Protokoll, dort steht nur die Zustellart.
  Falls A eine andere Form braucht, ist das eine Zeile in `logAudit()`.
- `mail.send(msg)` wie in 5.2, Nachricht `{ app: "settings", to: [email], subject, text }`.
  Optional `mail.status()` → `{ configured }`. Damit zeigt die Oberfläche vorab, ob Einladungen
  per Mail gehen. Fehlt `status`, wird `mailConfigured: null` gemeldet.
- `db` wird nicht benutzt; Authentik ist die einzige Quelle.
- A kann `require("./lib/authentik").getDirectory().isSuperuser(username)` in `requireAdmin` benutzen
  (Vertrag 1: „is_superuser, gecacht“) und `usersInGroup("tool-tickets")` für die Auflösung in notify.
  Eine Nutzer-zu-E-Mail-Auflösung liefert `findByUsername(username).email`.
- Die Oberfläche lädt `public/users.js` nach `/shared/dialog.js`. Aufruf:
  `settingsUsers.render(el, { toast })`. Der Reiter bringt seine Werkzeugleiste mit, auch den
  Knopf „Nutzer anlegen“. Das CSS, das tokens.css nicht hat (Modulraster, schmale Spalten), fügt
  users.js einmalig als `<style id="settings-users-style">` ein. Das ist nach der CSP erlaubt
  (`style-src 'unsafe-inline'`).
- Umgebung von settings: `AUTHENTIK_SETTINGS_TOKEN`, `DOMAIN` (daraus `auth.<DOMAIN>`), optional
  `AUTHENTIK_API_URL` (Vorgabe `http://authentik-server:9000`) und `BRAND_NAME` (Betreff der
  Einladung). **settings muss im selben Docker-Netz wie `authentik-server` hängen.**
- Die Tests brauchen nur `express`. Sie laufen, sobald A's `package.json` installiert ist.

## API (alle Routen nur für Admins)

| Methode | Pfad | Ergebnis |
|---|---|---|
| GET | `/api/users[?internal=1]` | `{ users, modules, me:{username, superuser}, adminGroup:{exists, superuser}, mailConfigured }` |
| POST | `/api/users` `{name, username, email, modules[], admin}` | 201 `{ user, invite }` |
| PATCH | `/api/users/:pk` `{name?, email?}` | `{ user }` |
| PUT | `/api/users/:pk/access` `{modules[], admin}` | `{ user }`, ändert nur die Differenz |
| POST | `/api/users/:pk/deactivate` bzw. `/activate` | `{ user }` |
| POST | `/api/users/:pk/reset-password` | `{ invite }` |

`invite` hat eine von drei Formen:
- `{sent:true, to}`
- `{sent:false, link, reason}`: der Link steht genau einmal in der Antwort und wird nicht gespeichert.
- `{sent:false, error}`: es gibt keinen Wiederherstellungs-Ablauf.

Einladungslinks gelten 7 Tage, Reset-Links 24 Stunden. Es gibt keine Route zum Löschen.

Fehler werden so übersetzt:
- 503 `authentik-nicht-eingerichtet`
- 502 `authentik-nicht-erreichbar`
- 502 `authentik-recht-fehlt`: dem Dienstkonto fehlt ein Recht
- 409 `benutzername-vergeben`, `selbst`, `letzter-admin`
- 403 `intern`, `superuser`
- 400 `ungueltig` mit `fields`

Die Validierung ist ein eigener, ablehnender Schritt vor jedem Aufruf von Authentik.

## Schutzregeln (`rules.checkChange`, per API getestet)

1. Interne Konten und Dienstkonten sind nur lesend. Dazu zählen `type` gleich `service_account`
   oder `internal_service_account` sowie die Namen `akadmin`, `svc-*`, `outpost-*` und `ak-outpost*`.
   Sie sind ausgeblendet und erscheinen mit dem Schalter „Interne Konten“ nur zum Lesen.
   Das ist strenger als der Vertrag: auch Superuser ändern akadmin hier nicht.
2. Superuser dürfen nur von Superusern geändert werden. Maßgeblich ist das `is_superuser` des
   Handelnden in Authentik, nicht die Kopfzeile.
3. Niemand deaktiviert sich selbst oder entzieht sich selbst `admins`.
4. **Administrator ernennen dürfen nur Superuser**, wenn `admins` Superuser-Status verleiht. Das
   ist hier der Fall (`access-control.yaml`: `is_superuser: true`). Diese Regel fehlt im Vertrag.
   Ohne sie könnte ein Admin, der kein Superuser ist, über einen Strohmann Superuser-Rechte vergeben.
5. Der letzte aktive Administrator kann weder aus `admins` entfernt noch deaktiviert werden.
   Gezählt wird mit `groups_by_name=admins&is_active=true`.
   Nachtrag nach Review P3: Alle prüfenden und ändernden Routen laufen in einer Promise-Kette
   (settings ist ein einzelner Prozess). Innerhalb der Kette werden Ziel und Admin-Zahl frisch
   gelesen, unmittelbar vor der Änderung. Ein Test mit zwei parallelen Aufrufen je Weg
   (Deaktivieren und Rechte-Entzug) schlug vorher fehl und läuft jetzt durch.

## Belege aus Authentik 2026.5.7 (Quelltext, Tag `version/2026.5.7`)

Die Belege stammen direkt aus dem Quelltext von GitHub (raw), nicht aus context7. Der Quelltext
ist genauer als die Doku.

- **Endpunkte** (`authentik/core/api/users.py`, `groups.py`):
  - `GET/POST /core/users/`, `GET/PATCH /core/users/{pk}/`. Filter: `username`, `is_active`,
    `groups_by_name`, `include_groups`, `include_roles`, `page`, `page_size`. Die Seiten stehen in
    `pagination.next`.
  - `POST /core/users/{pk}/recovery/ {token_duration}` → `{link}`. Das braucht
    `@permission_required("authentik_core.reset_user_password")`.
  - `POST /core/groups/{uuid}/add_user/` und `remove_user/` mit `{pk}`, Antwort 204. Das braucht
    `add_user_to_group` bzw. `remove_user_from_group`. Bei einer Gruppe mit `is_superuser`
    zusätzlich `enable_group_superuser`; dasselbe gilt für `groups` beim Anlegen
    (`UserSerializer.validate_groups`).
  - `PATCH is_active=false` löscht in Authentik die Sitzungen (`UserViewSet.partial_update`).
  - Listen und Details filtert `ObjectFilter` über `view_user` und `view_group`.
- **Recovery-Link** (`_create_recovery_link`):
  - Ohne `brand.flow_recovery` antwortet der Endpunkt mit 400 „No recovery flow set.“
  - Die Brand ergibt sich aus dem Host der Anfrage (`authentik/brands/utils.py`).
  - Den Link baut `request.build_absolute_uri`.
  - Deshalb schickt der Client `Host: auth.<DOMAIN>` und `X-Forwarded-Proto: https` und schreibt
    den Link zusätzlich auf `https://auth.<DOMAIN>` um.
- **Codenamen**: `blueprints/schema.json`, Enum von `authentik_rbac.role.permissions`. Dazu
  `core/models.py` Meta.permissions: Group hat `add_user_to_group`, `remove_user_from_group`,
  `enable/disable_group_superuser`; User hat `reset_user_password`.
- **Blueprint-Format**:
  - `authentik_rbac.role` nimmt im Blueprint-Kontext `permissions` an
    (`rbac/api/roles.py`, `assign_perms`). Das wirkt **nur additiv**: ein später gestrichenes Recht
    muss im Admin-Interface entfernt werden.
  - Der Nutzer bekommt die Rolle über `roles` (UserSerializer).
  - Token: `key` ist nur im Blueprint-Kontext schreibbar (`core/api/tokens.py`). Intent `api`;
    `expiring: false` hebt das erzwungene `expires` auf.
  - Einträge kennen `conditions` (`blueprints/v1/common.py`). Ohne `AUTHENTIK_SETTINGS_TOKEN`
    entfällt der Token-Eintrag, statt einen leeren Schlüssel zu speichern.
  - `!KeyOf` auf einen Flow liefert in einer `policybinding` die `pbm_uuid` (`KeyOf.resolve`).
    `!Find` liefert sie nicht; das ist die Falle aus `auth-hardening.yaml`. Deshalb steht die
    Flow-Bindung mit `!KeyOf` in `identifiers`.
  - Blueprint-Updates sind partiell (`importer.py`, `partial=True`). Der Brand-Eintrag setzt nur
    `flow_recovery`, `emha-branding.yaml` bleibt unberührt.
  - Alle `attrs` wurden per Skript gegen `schema.json` geprüft, ohne Befund.
- **Flow-Policy**: Die Policy sieht den Plan-Kontext mit `pending_user`
  (`flows/planner.py`, `engine.request.context.update(context)`).

### Rolle `settings-user-admin`
`authentik_core.view_user`, `add_user`, `change_user`, `reset_user_password`, `view_group`,
`add_user_to_group`, `remove_user_from_group`, `enable_group_superuser`.

Bewusst nicht vergeben: `delete_user`, Gruppen oder Policies ändern, `impersonate`, alles `rbac_*`.

**Tragweite:** Mit `enable_group_superuser` (nötig für den Schalter „Administrator“) und
Recovery-Links für jeden Nutzer ist das Token faktisch Superuser-gleich. Es darf deshalb nur in
`settings` und im Authentik-Worker liegen. Die Schutzregeln greifen nur in der App.

### Neu: Wiederherstellungs-Ablauf `stack-recovery`
Der Stack hatte keinen, laut Memory gibt es „Passwort vergessen“ nicht. Ohne einen solchen Ablauf
funktionieren weder Einladung noch „Passwort zurücksetzen“.

- Der Ablauf besteht aus zwei Schritten: Passwort zweimal eingeben, dann speichern. Die Policy
  verlangt mindestens 10 Zeichen und zxcvbn ≥ 3.
- Es gibt **keinen Login-Schritt**. Der Nutzer meldet sich danach normal an und durchläuft dabei
  die MFA bzw. deren Einrichtung.
- Eine Flow-Policy lässt den Ablauf nur mit einem von einem Admin erzeugten Link zu. Ein
  öffentliches „Passwort vergessen“ entsteht dadurch nicht.
- Der Ablauf wird als `flow_recovery` der Default-Brand gesetzt.

**Nicht live geprüft:**
- ob die Anmeldeseite wegen `flow_recovery` einen „Passwort vergessen“-Link zeigt. Nach meinem
  Verständnis tut sie das nicht, weil die Identification-Stage ein eigenes Feld dafür hat. Falls
  doch, lehnt die Policy ab.
- ob die Flow-Policy beim Einlösen eines Tokens erneut ausgewertet wird. Laut Planner geschieht
  das nicht; ein Test auf Staging ist Pflicht.

## Was A/Orchestrator noch tun muss

1. Router und `users.js` wie oben einbinden. Compose: settings ins Netz von `authentik-server`.
   `AUTHENTIK_SETTINGS_TOKEN` an settings und an den Authentik-Worker geben; der Server ist über
   den Anker `authentik-env` automatisch mit dabei.
2. `.env` auf Staging und Produktion: `AUTHENTIK_SETTINGS_TOKEN` erzeugen, z. B. mit
   `openssl rand -hex 32` wie bei `CONSOLE_PROXY_SECRET`.
3. Blueprint anwenden:
   `docker compose exec -T authentik-worker ak apply_blueprint /blueprints/custom/settings-service-account.yaml`.
   Danach den Status in `authentik_blueprints_blueprintinstance` prüfen. `blueprint_dateien` in
   `scripts/install/lib.sh` hängt die Datei hinten an, sie läuft also nach `emha-branding`.
4. Auf Staging prüfen:
   - Mit dem Token `GET /api/v3/core/users/?page_size=1` aufrufen; erwartet ist 200.
   - Einen Nutzer anlegen und die Einladung im **frischen Browser** einlösen: Passwort setzen, danach
     normale Anmeldung mit TOTP-Einrichtung.
   - `https://auth.<DOMAIN>/if/flow/stack-recovery/` ohne Token öffnen; erwartet ist eine Ablehnung.
   - Die Login-Seite auf einen unerwarteten „Passwort vergessen“-Link prüfen.
   - Die Authentik-Logs lesen.
5. Dass Superuser-Status und `enable_group_superuser` in einem Satz stehen, ist nur ein Hinweis
   für den Nutzer; eine Entscheidung ist nicht nötig. Soll das Token schwächer werden, fällt der
   Schalter „Administrator“ weg (Recht streichen, UI zeigt dann den Fehler `authentik-recht-fehlt`).

## Offen / bewusst nicht gemacht
- `code-simplifier` und `code-review` wurden nicht als eigene Agenten gestartet (Kosten). Das
  sollte beim Merge mit A laufen.
- Die Modul-Hinweise „für alle offen“ sind statisch nach `access-control.yaml`. Die Policies zur
  Laufzeit zu lesen bräuchte zusätzliche Rechte.
- Rechteänderungen wirken in den Apps ab der nächsten Sitzungserneuerung (Outpost-Header). Die UI
  sagt das.
