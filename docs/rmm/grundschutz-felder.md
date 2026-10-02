# Grundschutz: Feldnamen des Inventar-Blocks `security` (verbindlich für Agent 2.8)

Stand 2026-10-02, Paket G2 „Grundschutz“. Der Server (doku) nimmt den Block seit Migration 067 an und
speichert ihn; Agent 2.8 (Welle H, Paket `agent-28`) liefert ihn. **Diese Datei ist der Vertrag** — die
Namen werden nie umbenannt; neue Felder kommen nur mit Änderung hier, in `doku/lib/compliance.js`
(`normalizeSecurity`) und einem Test dazu.

## Wo der Block steht

`POST /api/agent/v1/inventory` (Agent-API, Bearer-Credential des Agenten), oberste Ebene des Bodys,
Schlüssel `security` — neben `scriptVersion`, `collector`, `server` …:

```json
{
  "scriptVersion": 3,
  "collector": { "version": "2.8.0" },
  "server": { "hostname": "PC-VOGEL", "os": "Windows 11 Pro" },
  "security": {
    "local_admins": ["PC-VOGEL\\Administrator", "PC-VOGEL\\emha-admin", "MUSTERBAU\\Domänen-Admins"],
    "rdp_enabled": true,
    "rdp_nla": true,
    "smb1_enabled": false,
    "defender_tamper_protection": true,
    "firewall_profiles": { "domain": true, "private": true, "public": true },
    "screen_lock_minutes": 10,
    "collected_at": "2026-10-02T03:00:12Z"
  }
}
```

Mit jedem Inventar senden (täglich zur Stunde `inventoryHour` der Richtlinie und bei „Inventar jetzt“).
Ältere Agenten lassen den Block weg — das ist erlaubt und heißt „unbekannt“, nicht „aus“.
**Nie** Kennwörter, Schlüssel, Hashes oder Inhalte in den Block; nur die unten genannten Zustände.

## Felder

| Feld | Typ | Bedeutung und Erhebung (Windows) | `null` / fehlt | Regelart |
|---|---|---|---|---|
| `local_admins` | `string[]`, höchstens 100 Einträge, je ≤ 256 Zeichen | Mitglieder der lokalen Gruppe mit der SID `S-1-5-32-544` (sprachunabhängig, nicht über den Gruppennamen). Agent 2.8 (NetLocalGroupGetMembers): lokale Konten **ohne** Rechnernamen (`Administrator`), Domänen- und Azure-AD-Konten/-Gruppen als `DOMÄNE\Name`, nicht auflösbare Mitglieder als SID-Text (`S-1-5-21-…`); sortiert, ohne Doppelte. Verschachtelte Domänengruppen nicht auflösen — die Gruppe selbst steht drin. Der Server nimmt `RECHNER\Name` ebenso (ohne `\` im erlaubten Muster zählt nur der Kontoname). | Gruppe nicht lesbar | `local_admins_allowlist` |
| `rdp_enabled` | `bool` | Remotedesktop erlaubt: `HKLM\SYSTEM\CurrentControlSet\Control\Terminal Server` → `fDenyTSConnections` = 0 → `true`; eine Gruppenrichtlinie unter `HKLM\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services` → `fDenyTSConnections` geht vor. | nicht ermittelbar | `rdp_disabled_or_nla` |
| `rdp_nla` | `bool` | Anmeldung vor der Sitzung (Netzwerkebenen-Authentifizierung): `HKLM\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp` → `UserAuthentication` = 1 → `true`; Richtlinie unter `…\Policies\Microsoft\Windows NT\Terminal Services` → `UserAuthentication` geht vor. Auch senden, wenn RDP aus ist. | nicht ermittelbar | `rdp_disabled_or_nla` |
| `smb1_enabled` | `bool` | SMBv1-Server an: `(Get-SmbServerConfiguration).EnableSMB1Protocol`. Ist das optionale Windows-Feature `SMB1Protocol` nicht installiert, ist es `false`. | nicht ermittelbar | `smb1_disabled` |
| `defender_tamper_protection` | `bool` oder `null` | Manipulationsschutz von Microsoft Defender: `(Get-MpComputerStatus).IsTamperProtected`. | `null`, wenn Defender nicht der aktive Virenschutz ist (passiv, fehlt) oder der Wert nicht lesbar ist | `defender_tamper_protection` |
| `firewall_profiles` | `{ "domain": bool, "private": bool, "public": bool }` | Windows-Firewall je Profil an: `Get-NetFirewallProfile` → `Enabled` für `Domain`, `Private`, `Public` (Schlüssel klein geschrieben). | ein fehlendes Profil gilt als unbekannt | `firewall_all_profiles` |
| `screen_lock_minutes` | `int ≥ 1` oder `null` | Minuten ohne Eingabe bis zur Sperre — der kleinste wirksame Wert aus Maschinenrichtlinie `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System` → `InactivityTimeoutSecs` und dem Bildschirmschoner des angemeldeten Benutzers mit Kennwort (`ScreenSaveActive` = 1, `ScreenSaverIsSecure` = 1, `ScreenSaveTimeOut` in Sekunden; die Richtlinie unter `HKCU\Software\Policies\Microsoft\Windows\Control Panel\Desktop` geht vor). Sekunden aufrunden; über mehrere angemeldete Benutzer zählt der schlechteste. | **`null` = keine Sperre vorgegeben** (oder ein angemeldeter Benutzer ohne Sperre) — so liefert es Agent 2.8 (`SecurityParse.ScreenLockMinutes`); `0` nimmt der Server ebenso als „keine Sperre“ | `screen_lock_max_minutes` |
| `collected_at` | ISO-8601-Zeit (UTC) | Zeitpunkt der Erhebung. | fehlt, unlesbar oder mehr als eine Stunde in der Zukunft → der Server nimmt die Empfangszeit | – |

## Was der Server damit macht

- `doku/lib/compliance.js` `normalizeSecurity`: Feld für Feld geprüft — falscher Typ (etwa `"true"` statt
  `true`, `10.5` statt `10`) → dieses Feld `null` (= unbekannt), die übrigen bleiben. Mehr als 100
  Administratoren → `local_admins` unbekannt. Unbekannte Schlüssel fallen weg (vorwärtsverträglich).
  Ein kaputter Block (kein Objekt) kostet nie das übrige Inventar.
- Gespeichert je Agent der zuletzt gemeldete Stand in `rmm_device_security` (`data`, `collected_at`,
  `received_at`). Ein Inventar **ohne** Block lässt den früheren Stand stehen.
- Danach gleicht `doku/lib/compliance-store.js` dieses Gerät gegen seine Soll-Vorgaben ab (gebündelt nach
  jedem Inventar, sonst täglich 05:45 Berlin). Ein Stand älter als 30 Tage zählt als „unbekannt“.
- Ohne Block stehen die Regelarten `local_admins_allowlist`, `rdp_disabled_or_nla`, `smb1_disabled`,
  `screen_lock_max_minutes` auf „unbekannt“ mit dem Hinweis „Liefert der Agent ab Version 2.8.“
  (`detail.hint = "agent28"`); unbekannt zählt nicht in den Prozentwert.
- **Mit Block, Feld `null`** (Paket H4, Abgleich mit dem gebauten Agenten, `agent/README.md` §2.8 Spalte
  „null heißt“): `screen_lock_minutes` → **Abweichung** „Keine Bildschirmsperre vorgegeben“; die übrigen →
  „unbekannt“ mit dem Grund (Gruppe nicht lesbar, RDP nirgends eingestellt, SMBv1 nicht ermittelbar, kein
  aktiver Defender) und ohne den Hinweis „ab Agent 2.8“. Konnte der Agent die Bildschirmsperre nicht lesen,
  steht das nur in `collector.modules` (Modul „Grundschutz“) — der Server sieht dann ebenfalls `null`; diese
  seltene Fehlmeldung ist in Kauf genommen.
- Ersatzquellen bis dahin: `defender_tamper_protection` aus der Virenschutz-Überwachung (`rmm_av_agents.defender.tamper`,
  nur wenn Defender aktiv und nicht passiv), `firewall_all_profiles` aus der Virenschutz-Überwachung
  (`rmm_av_agents.firewall.profiles`) oder den Messwerten des Agenten (`firewallOk`). Der Block geht immer vor.

## Bewertung je Regelart

| Regelart | erfüllt | Abweichung | unbekannt |
|---|---|---|---|
| `local_admins_allowlist` (Liste `allowed`) | jedes Mitglied passt auf ein erlaubtes Muster (ohne `\` zählt nur der Kontoname, `*` als Platzhalter, Groß-/Kleinschreibung egal) | mindestens ein Mitglied passt auf keins (Befund nennt bis zu zehn) | Feld fehlt/`null` |
| `rdp_disabled_or_nla` | `rdp_enabled = false`, oder `true` mit `rdp_nla = true` | `rdp_enabled = true` und `rdp_nla = false` | `rdp_enabled` fehlt, oder an und `rdp_nla` fehlt |
| `smb1_disabled` | `smb1_enabled = false` | `true` | fehlt |
| `defender_tamper_protection` | `true` | `false` | `null`/fehlt und keine Ersatzquelle |
| `firewall_all_profiles` | alle drei `true` | mindestens eins `false` (Befund nennt die Profile) | Profile unvollständig und keine Ersatzquelle |
| `screen_lock_max_minutes` (Zahl `minutes`) | `1 … minutes` | `null` bei gemeldetem Block bzw. `0` (keine Sperre) oder mehr als `minutes` | kein Block oder Block älter als 30 Tage |

## Für Agent 2.8 und Grundschutz-2 (Welle H)

- Agent: genau diese Namen und Typen; Wahrheitswerte als JSON-`true`/`false`, nie als Text. Im Zweifel
  `null` statt eines geratenen Werts.
- Prüfen: Inventar mit Block senden → `SELECT data, collected_at FROM rmm_device_security WHERE agent_id = …`;
  Geräteseite › Überblick › Karte „Grundschutz“ zeigt die Regeln nicht mehr als „unbekannt – ab Agent 2.8“.
- Test-Vorlage serverseitig: `doku/grundschutz-routes-db.test.js` („Inventar mit Sicherheitsblock …“ und
  „Agent 2.8: Beispiel-Upload nach der Feldtabelle des Agenten …“ — das Vollinventar in der Form, die der
  Agent schickt) und `doku/lib/compliance.test.js` („Sicherheitsblock: nur bekannte Felder …“, „Agent 2.8 mit
  Block, Feld null …“).
- Abgleich mit dem gebauten Agenten (Paket H4, 2026-10-02): Feldnamen, Typen und Zeitformat
  (`yyyy-MM-ddTHH:mm:ss.fffZ`) stimmen; Unterschied war nur `screen_lock_minutes` (Agent: `null` statt `0`
  für „keine Sperre“) — der Server folgt dem Agenten.
