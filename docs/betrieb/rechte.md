# Rechte in doku.emha.app

> **Seit 2026-09-25: Rollen.** Rechte werden jetzt in den Einstellungen unter „Rollen“ per
> Kippschalter gepflegt (Katalog `packages/stack-core/stack-perms.js`, von allen Apps geladen)
> und Nutzern unter „Benutzer & Rechte“ zugewiesen. Hat ein Nutzer mindestens eine Rolle, gelten
> für doku, RMM, Tickets und Kundenstamm nur noch die Rechte seiner Rollen; die Gruppen unten
> (`doku-readonly`, `doku-no-secrets`, `rmm-*`) wirken dann nicht mehr. Ohne Rolle gilt weiter
> alles unten Beschriebene. Neu in doku: `doku.secrets-edit` (Passwörter ändern), `doku.delete`
> (Papierkorb), `doku.export` (Alles exportieren) — im Gruppenmodell hängen sie am Schreibrecht.
>
> **Seit 2026-09-26 (Gutachten-Befund 2): `doku.secrets`, `doku.secrets-edit` und `doku.export`
> sind im Rollen-Katalog keine Standardrechte mehr** (`packages/stack-core/stack-perms.js`, geladen von
> tickets/customers/…). Die Tabelle unten zeigt für diese drei weiterhin ✔ in der Spalte
> „ohne Gruppe“ — das ist ausschließlich das alte Gruppenmodell (gilt nur, solange ein Nutzer
> wirklich keine Rolle hat *und* die Rollenverwaltung noch nicht läuft). Sobald Rollen aktiv
> sind, trägt die „Standard – alle ohne Rolle“-Rolle diese drei Rechte nicht mehr automatisch:
> wer ohne eigene Rolle in doku landet, sieht keine Zugangsdaten und kann nicht exportieren. Die
> Vorlagen **Techniker** und **Techniker mit RMM-Vollzugriff** bekommen alle drei ausdrücklich
> zurück, **Werkstatt** nur `doku.secrets`/`doku.secrets-edit` (nicht `doku.export`); siehe
> `TECH_EXTRA`/`DOKU_SECRETS` in `settings/lib/roles.js`.
>
> **Seit 2026-10-02 (Paket H1, agent-sicherheit.md §9.3 Nr. 3): `rmm.view` ist kein Standardrecht
> mehr.** Neue Installationen legen die Standard-Rolle ohne `rmm.view` an, neue Rollen starten ohne;
> alle Vorlagen (auch Werkstatt, jetzt ausdrücklich) behalten es. Bestehende Rollen speichern ihre
> Rechte ausdrücklich (`roles.permissions_json`) — auf einer bestehenden Installation ändert sich für
> niemanden etwas, ein Datenumbau ist nicht nötig. Ausnahme: fehlt einer bestehenden Installation die
> Standard-Rolle noch, wird sie mit den Rechten von damals angelegt (`FORMER_STANDARD_KEYS`). In doku
> gilt ohne Rolle: Gruppenlogik, die Standard-Rolle nimmt `rmm.view` weg, wenn sie es nicht hat —
> außer bei `rmm-operator`/`rmm-admin`, die es ausdrücklich gewähren (`permissions.resolvePermissions`,
> Tests `doku/rmm-view-standard.test.js`, `settings/test/rmm-view-standard.test.js`). Wer RMM nicht
> mehr jedem Angemeldeten zeigen will, schaltet `rmm.view` in der Standard-Rolle aus.

Stand 2026-09-16 (D2 aus dem Rundumschlag-Plan). Quelle der Wahrheit: `doku/permissions.js`,
Tests in `doku/permissions.test.js`. Die Auswertung passiert **nur serverseitig** (Masterplan
Kap. 124); das Frontend blendet damit lediglich Knöpfe aus.

## Gruppen (Authentik)

| Gruppe | Bedeutung |
|---|---|
| `admins` | Superuser — alles, immer, ohne weiteren Gruppenschritt (Standing Rule). |
| `doku-readonly` | nimmt **jedes** Schreibrecht, auch alle `rmm.*`-Aktionen. Ansehen bleibt. |
| `doku-no-secrets` | nimmt das Recht, Passwörter zu sehen (`doku.secrets`). |
| `rmm-operator` | Agenten zuordnen; Inventar, Messwerte, Dienst-Neustart anstoßen. |
| `rmm-admin` | zusätzlich Neustart, Sperren, Quarantäne, Enrollment-Token, Versionsmatrix, Feature Flags, Checks, Alerts. |
| `tool-*` | Zugang zur jeweiligen App (Authentik-Policy), kein Recht innerhalb von doku. |

Gruppen sind frei kombinierbar; `doku-readonly` gewinnt gegen alles außer `admins`.

## Rechte

| Recht | ohne Gruppe | rmm-operator | rmm-admin | Wirkung |
|---|:-:|:-:|:-:|---|
| `doku.write` | ✔ | ✔ | ✔ | Schreiben in der Dokumentation (globale Sperre für POST/PUT/PATCH/DELETE) |
| `doku.secrets` | ✔ | ✔ | ✔ | Passwörter im Klartext sehen |
| `rmm.view` | ✔ | ✔ | ✔ | Agenten, Messwerte, Live-Inventar ansehen |
| `rmm.agent.link` | – | ✔ | ✔ | Agent einem Gerät zuordnen |
| `rmm.command.inventory` | – | ✔ | ✔ | `RUN_INVENTORY`, `RUN_METRICS` |
| `rmm.command.service` | – | ✔ | ✔ | `RESTART_SERVICE` |
| `rmm.command.reboot` | – | – | ✔ | `REBOOT` (zusätzlich Feature Flag `reboot_command`, D4) |
| `rmm.agent.revoke` | – | – | ✔ | Credential sperren |
| `rmm.agent.quarantine` | – | – | ✔ | Quarantäne setzen/aufheben |
| `rmm.enrollment.manage` | – | – | ✔ | Enrollment-Token erzeugen/widerrufen |
| `rmm.versions.edit` | – | – | ✔ | Agent-Versionsmatrix (C6) |
| `rmm.flags.edit` | – | – | ✔ | Feature Flags (D4) |
| `rmm.checks.edit` | – | – | ✔ | Checks und Gruppen (F) |
| `rmm.alerts.ack` | – | – | ✔ | Alerts bestätigen/auflösen (F) |

Zusätzlich außerhalb dieser Tabelle: Dokumentvorlagen (`document_templates`) und Asset-Typen
(`asset_types`, `#/verwaltung/asset-typen`) anlegen, ändern und löschen dürfen ausschließlich
`admins` — ansehen und benutzen darf jeder mit `doku.write`.

## Wie eine Route prüft

```js
app.post("/api/agents/:id/revoke", async (req, res) => {
  if (!requirePermission(req, res, "rmm.agent.revoke")) return;
  …
});
```

`requirePermission` antwortet bei Ablehnung selbst mit 403 **und** schreibt die Ablehnung mit
`result = 'denied'`, Anfragekennung und Herkunft in den Verlauf (Kap. 155.15). Die Ablehnung ist
im Verlauf unter „abgelehnt" sichtbar und über `#/verlauf?request=<id>` auffindbar.

## Neues Recht hinzufügen

1. In `permissions.js` bei der passenden Gruppe eintragen.
2. Test in `permissions.test.js` ergänzen (positiv und negativ).
3. Route mit `requirePermission` absichern.
4. Diese Tabelle nachziehen.

Kein Recht wird je aus dem Request-Body oder aus Query-Parametern abgeleitet.

## Rechte zwischen Diensten (Server zu Server)

Diese Seite beschreibt Nutzerrechte. Welche **Dienste** welche internen Endpunkte des
Kundenstamms aufrufen dürfen (eigenes Geheimnis `CUSTOMERS_SECRET_<APP>` je Dienst, Allowlist je
Route, seit 2026-09-26), steht in [docs/module/customers.md](../module/customers.md#interne-api-aufrufer-und-allowlist);
Einrichtung und Nachrüsten in [installation.md](installation.md).
