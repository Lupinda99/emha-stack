// Wiederanlauf nach Restore (Tiefen-Audit A8, Paket P1-7, Szenario 10).
//
// Das Problem: Agenten rotieren ihr Credential alle 30 Tage (agent-api.js). Wird die Datenbank aus
// einem Backup zurückgespielt, kennt sie das Credential nicht, das ein Agent NACH dem Backup
// bekommen hat — er legt es vor, bekommt 401, und sein Enrollment-Token ist längst gelöscht. Ohne
// Hilfe braucht er eine Neuregistrierung vor Ort. Bei einem Tag altem Backup trifft das etwa
// jeden dreißigsten Agenten.
//
// Was der Server dagegen tun kann, ohne ein geleaktes Credential je wieder gültig zu machen:
//
//   1. SEHEN, wer betroffen ist. Abgewiesene Credentials werden je Hash-Präfix gezählt (Klartext
//      nie, Hash nie vollständig), mit Herkunftsadresse. Welche Kunden hinter einer Adresse
//      stehen, weiß der Server aus den Agenten, die von dort erfolgreich melden (gleicher NAT).
//      Dazu die Liste „seit dem Wiederanlauf nicht gemeldet" (rmm-routes.js).
//   2. Einen RÜCKWEG anbieten, der nicht vom Agenten abhängt: MeshCentral läuft unabhängig vom
//      Agenten-Credential. Die Aktion „Neu registrieren" stellt je Kunde ein Einmal-Profil aus
//      (max_uses = Anzahl gewählter Agenten, 4 Stunden) und liefert ein PowerShell-Skript, das
//      in MeshCentral (Terminal oder „Befehle ausführen" für mehrere Geräte) läuft. Die
//      Wiederanmeldung findet die Identität (MachineGuid/SMBIOS-UUID) und tauscht das Credential;
//      Gerät, Verlauf und Checks bleiben.
//   3. Die FREIGABE-Schleife nur dort abkürzen, wo sie nichts schützt: eine Wiederanmeldung auf
//      einen Agenten, der vor weniger als 24 h gesehen wurde, wartet sonst auf einen Menschen
//      (Befund 4, Übernahmeschutz). Nach einem Restore ist „zuletzt gesehen" aber der Stand des
//      Backups. Das Wiederanlauf-Profil ist dauerhaft als solches markiert (purpose 'recovery',
//      recovery_agent_ids, Migration 041) und gilt NUR für die gebundenen Agenten; ohne Freigabe
//      geht es nur für einen gebundenen Agenten, der sich seit dem Ausstellen nicht erfolgreich
//      gemeldet hat (agent-api.js). Einmal je Agent: nach der Anmeldung fällt er aus der Liste.
//
// Das vorige Credential beim AGENTEN aufzuheben (48 h Rückfall) ist Sache der Agent-Version 2.7
// (P1-8); dieses Modul ist der Weg für alle heute installierten Agenten.

const FAILURE_KEEP_MS = 24 * 3600000;
const FAILURE_MAX = 2000;
const SOURCE_MAX = 5000;
const LOG_EVERY_MS = 3600000;
const RECOVERY_TOKEN_MS = 4 * 3600000;

const failures = new Map();   // Hash-Präfix → { hashPrefix, sourceIp, path, count, firstAt, lastAt, loggedAt }
const sources = new Map();    // Quelladresse → Map(customerId → { customerId, locationId, at })

function evictOldest(map, max) {
  while (map.size >= max) map.delete(map.keys().next().value);
}

// Ein abgewiesenes Credential (401 in requireAgent). tokenHash = SHA-256 des vorgelegten Werts.
// Rückgabe: true, wenn diese Zeile ins Log gehört (neu oder eine Stunde nicht mehr gemeldet).
function recordAuthFailure({ tokenHash, sourceIp, path, now = Date.now() }) {
  if (!tokenHash) return false;
  const hashPrefix = String(tokenHash).slice(0, 12);
  let e = failures.get(hashPrefix);
  if (!e) {
    evictOldest(failures, FAILURE_MAX);
    e = { hashPrefix, sourceIp: "", path: "", count: 0, firstAt: now, lastAt: now, loggedAt: 0 };
    failures.set(hashPrefix, e);
  }
  e.count++;
  e.lastAt = now;
  e.sourceIp = String(sourceIp || "").slice(0, 64);
  e.path = String(path || "").slice(0, 80);
  if (now - e.loggedAt >= LOG_EVERY_MS) {
    e.loggedAt = now;
    return true;
  }
  return false;
}

// Erfolgreiche Anfrage eines Agenten: merken, welche Kunden hinter dieser Adresse stehen.
function noteSource(sourceIp, agent, now = Date.now()) {
  if (!sourceIp || !agent) return;
  let m = sources.get(sourceIp);
  if (!m) {
    evictOldest(sources, SOURCE_MAX);
    m = new Map();
    sources.set(sourceIp, m);
  }
  if (m.size > 20 && !m.has(agent.customer_id)) return;   // Sammeladresse (Rechenzentrum, VPN) — genug
  m.set(agent.customer_id, { customerId: agent.customer_id, locationId: agent.location_id || null, at: now });
}

function listFailures(now = Date.now()) {
  for (const [k, e] of failures) if (now - e.lastAt > FAILURE_KEEP_MS) failures.delete(k);
  return [...failures.values()]
    .sort((a, b) => b.lastAt - a.lastAt)
    .map((e) => ({
      hashPrefix: e.hashPrefix, sourceIp: e.sourceIp, path: e.path, count: e.count,
      firstAt: new Date(e.firstAt).toISOString(), lastAt: new Date(e.lastAt).toISOString(),
      customerIds: [...(sources.get(e.sourceIp)?.values() || [])].filter((s) => now - s.at < FAILURE_KEEP_MS).map((s) => s.customerId),
    }));
}

// PowerShell für MeshCentral (Terminal „PowerShell" oder „Befehle ausführen", läuft als SYSTEM).
// Der Token geht NICHT über die Kommandozeile (Prozessliste, Ereignis 4688, EDR-Protokolle):
// EmhaCollector.exe liest ihn bei `--enroll` ohne Argument aus HKLM\SOFTWARE\EMHA\Collector\
// EnrollmentToken — dem Weg, den auch das MSI-Paket nimmt. Das Skript legt ihn dort nur für die
// Dauer des Aufrufs ab und entfernt ihn im finally (der Agent selbst löscht ihn nach Erfolg und
// nach endgültiger Ablehnung). Erst ab Agent 2.7 kann er den Token auch aus einer Datei lesen
// (--enroll-file); das Skript bleibt beim Registry-Weg, weil es auch für 2.6 gehen muss. Der Wert ist
// die einzige Übergabe ohne Kommandozeile. Das bisherige Credential wird beiseitegelegt, nicht
// gelöscht: scheitert die Registrierung, kommt es zurück — ein versehentlich auf einem gesunden
// Gerät ausgeführtes Skript richtet so nichts an. Pfade sind die festen Installationspfade des
// Agenten (Installer/Package.wxs, Config.cs). Hinweis: mit aktivem ScriptBlock-Logging steht
// das Skript (samt Token) im PowerShell-Protokoll — der Token gilt nur für die gewählten Agenten
// und 4 Stunden (Runbook docs/betrieb/wiederanlauf.md).
function reenrollScript({ token, expiresAt, label = "" }) {
  if (!/^emha_[A-Za-z0-9_-]{20,}$/.test(String(token || ""))) throw new Error("Ungültiger Token.");
  const until = new Date(expiresAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return [
    `# Wiederanlauf${label ? ` ${label}` : ""}: Agent neu registrieren (Einmal-Token nur für die gewählten Agenten, gültig bis ${until})`,
    "# In MeshCentral als PowerShell ausführen (Terminal des Geräts oder „Befehle ausführen\" für mehrere).",
    "$ErrorActionPreference = 'Stop'",
    "$exe  = Join-Path $env:ProgramFiles 'EMHA\\Collector\\EmhaCollector.exe'",
    "$cred = Join-Path $env:ProgramData 'EMHA\\Collector\\credential.bin'",
    "$keep = \"$cred.vor-wiederanlauf\"",
    "$reg  = 'HKLM:\\SOFTWARE\\EMHA\\Collector'",
    "if (-not (Test-Path $exe)) { throw \"Agent nicht installiert: $exe\" }",
    "if (Test-Path $cred) { Move-Item $cred $keep -Force }",
    "$code = 1",
    "try {",
    `  New-ItemProperty -Path $reg -Name EnrollmentToken -Value '${token}' -PropertyType String -Force | Out-Null`,
    "  & $exe --enroll",
    "  $code = $LASTEXITCODE",
    "} finally {",
    "  Remove-ItemProperty -Path $reg -Name EnrollmentToken -ErrorAction SilentlyContinue",
    "}",
    "if ($code -ne 0) {",
    "  if ((Test-Path $keep) -and -not (Test-Path $cred)) { Move-Item $keep $cred -Force }",
    "  throw \"Registrierung fehlgeschlagen (Exitcode $code) - bisheriges Credential wiederhergestellt.\"",
    "}",
    "if (Test-Path $keep) { Remove-Item $keep -Force }",
    "'Neu registriert. Der Dienst übernimmt das neue Credential innerhalb einer Minute.'",
  ].join("\r\n");
}

function _reset() {
  failures.clear();
  sources.clear();
}

module.exports = {
  recordAuthFailure, noteSource, listFailures, reenrollScript, _reset, RECOVERY_TOKEN_MS,
};
