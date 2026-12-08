// Befehlskatalog, Zustandsautomat und Versionsvergleich (Masterplan Kap. 19, 103, 128, 153).
//
// Rein und datenbankfrei. Der Katalog ist bewusst kurz: was nicht hier steht, kann kein Techniker
// anlegen und kein Agent ausführen — auch dann nicht, wenn jemand die Datenbank direkt beschreibt,
// denn der Agent kennt dieselbe Liste (CommandRunner.cs) und lehnt Unbekanntes ab.
//
// Seit dem Agent-Ausbau (2026-09-23, Masterplan Kap. 79–85) sind hier auch die Hintergrund-
// Werkzeuge: Dienste, Prozesse, Ereignisanzeige. Jeder Eintrag sagt zusätzlich:
//
//   lane        "interactive" — kurze Abfrage, die ein Techniker in der Geräteansicht auslöst und
//               auf deren Antwort er wartet; der Agent führt davon mehrere parallel aus.
//               "job" — alles, was dauern oder den Rechner verändern kann; der Agent arbeitet
//               diese Spur strikt nacheinander ab.
//   capability  Name einer Richtlinien-Einstellung (policies.js), die für das Zielgerät wahr bzw.
//               nicht "none" sein muss. Geprüft beim Anlegen (server.js) UND auf dem Agenten
//               (CommandRunner.cs) — Kap. 109: Nutzerrecht und Geräterichtlinie sind zwei
//               unabhängige Ebenen.
//   audit       "write" (Standard) — jedes Ergebnis landet im Audit.
//               "read" — nur das Anlegen und Fehlschläge; eine Prozessliste, die ein Techniker
//               fünfmal hintereinander aktualisiert, soll das Protokoll nicht fluten.
//   result      true — der Agent liefert strukturierte Daten (Listen) statt nur Text zurück.
//
// Parameter: "string" (Pflicht-Text) oder ein Objekt {kind, optional, max, min, values, re}.
const SERVICE_NAME_SPEC = { kind: "service" };
// Windows-Pfad: absolut (Laufwerk oder UNC), ohne Steuerzeichen und ohne Jokerzeichen. Was genau
// dahinter liegt, prüft der Agent — hier nur die Form, damit nichts Unsinniges eingereiht wird.
const WIN_PATH_SPEC = { kind: "text", max: 1024, re: /^(?:[A-Za-z]:\\|\\\\[^\\/:*?"<>|]+\\)[^*?"<>|]*$/ };
const UUID_SPEC = { kind: "text", max: 36, re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/ };
const REG_HIVE_SPEC = { kind: "enum", values: ["HKLM", "HKCU", "HKCR", "HKU", "HKCC"] };
const REG_PATH_SPEC = { kind: "text", max: 1024, re: /^[^\u0000-\u001f]*$/ };
// WinGet-Paket-ID (Publisher.Name[.Variante]) — dieselbe Form, die SoftwareTools.cs annimmt.
const WINGET_ID_SPEC = { kind: "text", max: 122, re: /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/ };
// Agent 2.9 (Paket B): Kontext eines Laufs. "user" = in der aktiven Sitzung des angemeldeten
// Benutzers (CreateProcessAsUser), sonst SYSTEM. Ältere Agenten kennen den Parameter nicht und
// liefen still als SYSTEM — deshalb verlangt "user" mindestens 2.9.0 (paramsMinAgent unten).
const RUN_AS_SPEC = { kind: "enum", values: ["system", "user"], optional: true };
// Aufgabenplanung: vollständiger Pfad einer Aufgabe (\Ordner\Name), ohne Steuer- und Jokerzeichen.
const TASK_PATH_SPEC = { kind: "text", max: 400, re: /^\\(?:[^\\\u0000-\u001f*?"<>|:]+\\)*[^\\\u0000-\u001f*?"<>|:]+$/ };
const TASK_NAME_RE = /^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ._-]{0,99}$/;
// Programme starten (PROCESS_START, Aufgaben): nur eine .exe mit absolutem Pfad. Wo genau sie liegen
// darf (Programme/Windows), prüft der Agent gegen seine eigenen Umgebungsordner (Core/ToolRules.cs).
const EXE_PATH_SPEC = { ...WIN_PATH_SPEC, re: /^[A-Za-z]:\\[^*?"<>|]*\.exe$/i };
const ARGS_SPEC = { kind: "text", max: 2000, optional: true };

// Sperrliste für Registry-Suche und -Export (Review Paket B, Nr. 1) — dieselbe Regel wie im Agenten
// (Core/ToolRules.RegistryAccess), Testfälle in agent29-paket-b.test.js und ToolRulesTests.cs gleich
// halten. "blocked": im gesperrten Bereich (HKLM\SAM, HKLM\SECURITY, Lsa\JD/Skew1/GBG/Data, die
// Schlüssel des Agenten HKLM\SOFTWARE\EMHA, unter HKU alles außer .DEFAULT und den Dienstkonten);
// "ancestor": enthält einen gesperrten Bereich (Export abgelehnt, Suche überspringt ihn); sonst "allowed".
const LSA_SECRET_KEYS = ["jd", "skew1", "gbg", "data"];
const SYSTEM_USER_HIVES = [".default", "s-1-5-18", "s-1-5-19", "s-1-5-20"];
function registryAccess(hive, path) {
  const s = String(path || "").split("\\").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (hive === "HKU") {
    if (s.length === 0) return "ancestor";
    return SYSTEM_USER_HIVES.includes(s[0]) ? "allowed" : "blocked";
  }
  if (hive !== "HKLM") return "allowed";
  if (s.length === 0) return "ancestor";
  if (s[0] === "sam" || s[0] === "security") return "blocked";
  if (s[0] === "software" && s[1] === "emha") return "blocked";
  if (s[0] === "software" && s.length === 1) return "ancestor";
  if (s[0] !== "system") return "allowed";
  if (s.length === 1) return "ancestor";
  if (!/^(?:currentcontrolset|controlset\d{3})$/.test(s[1])) return "allowed";
  if (s.length === 2) return "ancestor";
  if (s[2] !== "control") return "allowed";
  if (s.length === 3) return "ancestor";
  if (s[3] !== "lsa") return "allowed";
  if (s.length === 4) return "ancestor";
  return LSA_SECRET_KEYS.includes(s[4]) ? "blocked" : "allowed";
}
const REGISTRY_BLOCKED_TEXT = "Dieser Schlüssel ist gesperrt (Kontendatenbank, LSA-Geheimnisse, Agent, Benutzer-Hives unter HKU).";
// Review Paket B Nr. 10 (Rest): Suche und Export in HKLM/HKU erst ab zwei Ebenen (HKLM\SOFTWARE\Hersteller) —
// sonst hält eine Suche über ganz HKLM\SOFTWARE die interaktive Spur minutenlang fest. Gilt nur hier im Server
// (ältere Agenten sind davon nicht betroffen); der Agent begrenzt zusätzlich Warteschlange und Exportgröße.
const REGISTRY_DEPTH_TEXT = "In HKLM und HKU bitte mindestens zwei Ebenen tief suchen oder exportieren (z. B. HKLM\\SOFTWARE\\Hersteller).";
function registryDepthError(hive, path) {
  if (hive !== "HKLM" && hive !== "HKU") return null;
  return String(path || "").split("\\").map((x) => x.trim()).filter(Boolean).length >= 2 ? null : REGISTRY_DEPTH_TEXT;
}

// Aufgabenpfade (Review Nr. 4/3, wie Core/ToolRules.TaskPathError/IsAgentTask/TaskChangeAllowed):
// keine leeren, „."/„.."-Bestandteile und keine mit Punkt oder Leerzeichen am Rand; die Aufgaben des
// Agenten (\EMHA\… außer \EMHA\Aufgaben\…, \EmhaAgent…) und Schutz-Aufgaben von Windows (Virenschutz,
// Updates, Sicherung) nicht aus-/abschalten. Der Agent prüft dasselbe noch einmal.
const TASK_CREATE_ROOT = "\\EMHA\\Aufgaben\\";
const PROTECTED_WINDOWS_TASK_FOLDERS = ["Windows Defender", "WindowsUpdate", "UpdateOrchestrator", "WaaSMedic", "Backup", "FileHistory", "SystemRestore", "ExploitGuard"]
  .map((f) => `\\microsoft\\windows\\${f.toLowerCase()}\\`);
function taskChangeError(path, action) {
  const p = String(path || "");
  if (p.slice(1).split("\\").some((s) => s.length === 0 || s.trim() !== s || s.endsWith("."))) return "Aufgabenpfad enthält leere oder relative Bestandteile.";
  const l = p.toLowerCase();
  if (l.startsWith("\\emhaagent") || (l.startsWith("\\emha\\") && !l.startsWith(TASK_CREATE_ROOT.toLowerCase()))) return "Aufgaben des Agenten selbst lassen sich hier nicht ändern.";
  if ((action === "disable" || action === "delete") && PROTECTED_WINDOWS_TASK_FOLDERS.some((f) => l.startsWith(f))) return "Schutz-Aufgaben von Windows (Virenschutz, Updates, Sicherung) werden nicht aus- oder abgeschaltet.";
  if (action === "delete" && l.startsWith("\\microsoft\\")) return "Aufgaben von Windows (\\Microsoft\\…) werden nicht gelöscht — höchstens ausgeschaltet.";
  return null;
}

// Lokale Benutzer (Agent 2.9, Abgleich Nr. 32). Benutzer und Gruppen werden über ihre SID angesprochen
// (sprachunabhängig — „Administratoren“/„Administrators“ —, eindeutig, ohne Sonderzeichen); nur der Name
// eines NEUEN Kontos ist Text. Dieselben Regeln prüft der Agent (Core/LocalUserRules.cs, Testfälle gleich
// halten in agent29-localusers.test.js und LocalUserRulesTests.cs). Ob eine SID wirklich ein LOKALES Konto
// ist und ob das letzte aktive Administratorkonto betroffen wäre, weiß nur das Gerät.
// Zertifikatsspeicher, die der Agent lesen darf (CERT_LIST, Probe local_cert_expiry; gleich mit CertTools.cs).
// CurrentUser\My der angemeldeten Sitzung fehlt bewusst: der Agent läuft als SYSTEM und sähe dort seinen eigenen.
const CERT_STORES = ["LocalMachine\\My", "LocalMachine\\Root", "LocalMachine\\CA", "LocalMachine\\WebHosting"];

// DNS-Abfrage/Traceroute (Abgleich Nr. 17; gleich mit agent Core/DnsWire.cs, Tools/ProbeTools.cs HostRe).
const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "PTR", "SRV", "TXT"];
const DNS_NAME_RE = /^(?=.{1,253}$)[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})(?:\.[A-Za-z0-9_][A-Za-z0-9_-]{0,62})*\.?$/;
const DNS_SERVER_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const NET_HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
// PTR darf auch eine IP-Adresse nachschlagen (IPv4 oder IPv6), alle anderen Typen nur Namen.
function nslookupError(p) {
  const ip = DNS_SERVER_RE.test(p.name) || (/^[0-9A-Fa-f:.]{2,45}$/.test(p.name) && p.name.includes(":"));
  if (!DNS_NAME_RE.test(p.name) && !((p.type || "A") === "PTR" && ip)) return "Ungültiger Name.";
  return null;
}

const LOCAL_USER_SID_RE = /^S-1-5-21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10}$/;
const LOCAL_GROUP_SID_RE = /^S-1-5-(?:32-\d{3}|21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10})$/;
// Windows erlaubt bis 20 Zeichen ohne " / \ [ ] : ; | = , + * ? < > @; wir nehmen die engere Form ohne
// Leerzeichen und ohne Punkt am Ende.
const LOCAL_USER_NAME_RE = /^[A-Za-z0-9ÄÖÜäöüß](?:[A-Za-z0-9ÄÖÜäöüß._-]{0,18}[A-Za-z0-9ÄÖÜäöüß_-])?$/;
// Eingebaute Konten nach RID (letzter Teil der SID): nie ändern, egal wie sie umbenannt wurden.
// 502 = krbtgt (Kerberos; Review Agent-Paket B Nr. 1, gleich mit LocalUserRules.BuiltinReason im Agenten).
const PROTECTED_LOCAL_RIDS = { 500: "eingebautes Administratorkonto", 501: "Gastkonto", 502: "krbtgt-Konto (Kerberos)", 503: "DefaultAccount", 504: "WDAGUtilityAccount" };
const ADMINS_GROUP_SID = "S-1-5-32-544";
function localUserProtection(sid) {
  const m = /-(\d+)$/.exec(String(sid || ""));
  const what = m ? PROTECTED_LOCAL_RIDS[Number(m[1])] : null;
  return what ? `Das ${what} wird hier nicht geändert.` : null;
}
// Kennwort eines lokalen Kontos: nur die Form. Die Kennwortrichtlinie des Geräts prüft Windows selbst. Die
// Meldung nennt den Wert nie.
const LOCAL_PASSWORD_MIN = 8;
const LOCAL_PASSWORD_MAX = 127;
function localPasswordError(pw) {
  if (typeof pw !== "string" || pw.length < LOCAL_PASSWORD_MIN || pw.length > LOCAL_PASSWORD_MAX || /[\u0000-\u001f\u007f]/.test(pw)) {
    return `Kennwort: ${LOCAL_PASSWORD_MIN} bis ${LOCAL_PASSWORD_MAX} Zeichen, keine Steuerzeichen.`;
  }
  return null;
}
const LOCAL_USER_SID_SPEC = { kind: "text", max: 80, re: LOCAL_USER_SID_RE };
const protectedSidCheck = (p) => localUserProtection(p.sid);

const COMMAND_TYPES = {
  RUN_INVENTORY:  { label: "Inventar jetzt",      expiresMinutes: 60 * 24, params: {},                    permission: "rmm.command.inventory", lane: "job" },
  RUN_METRICS:     { label: "Messwerte jetzt",     expiresMinutes: 30,      params: {},                    permission: "rmm.command.inventory", lane: "job" },
  RESTART_SERVICE: { label: "Dienst neu starten",  expiresMinutes: 30,      params: { service: "string" }, permission: "rmm.command.service", lane: "interactive", flag: "service_restart_command" },
  REBOOT:          { label: "Neustart",            expiresMinutes: 10,      params: {},                    permission: "rmm.command.reboot", lane: "job", flag: "reboot_command" },
  SHUTDOWN:        { label: "Herunterfahren",      expiresMinutes: 10,      params: {},                    permission: "rmm.command.reboot", lane: "job", flag: "reboot_command" },
  COLLECT_LOGS:    { label: "Agent-Protokoll holen", expiresMinutes: 30,    params: {},                    permission: "rmm.command.inventory", lane: "interactive", audit: "read" },

  // Dienste (Kap. 84). Steuern hängt am selben Feature Flag wie der bisherige Dienst-Neustart
  // (service_restart_command, Review 2026-09-23): Anhalten darf nicht offen sein, wenn Neustarten
  // gesperrt ist.
  SERVICE_LIST:    { label: "Dienste anzeigen",    expiresMinutes: 5,  params: {}, permission: "rmm.service.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true },
  SERVICE_START:   { label: "Dienst starten",      expiresMinutes: 30, params: { service: SERVICE_NAME_SPEC }, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled", flag: "service_restart_command" },
  SERVICE_STOP:    { label: "Dienst anhalten",     expiresMinutes: 30, params: { service: SERVICE_NAME_SPEC }, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled", flag: "service_restart_command" },
  SERVICE_SET_STARTUP: {
    label: "Starttyp ändern", expiresMinutes: 30, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled", flag: "service_restart_command",
    params: { service: SERVICE_NAME_SPEC, startup: { kind: "enum", values: ["auto", "delayed", "manual", "disabled"] } },
  },

  // Prozesse (Kap. 83)
  PROCESS_LIST:    { label: "Prozesse anzeigen",   expiresMinutes: 5,  params: {}, permission: "rmm.process.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true },
  PROCESS_KILL: {
    label: "Prozess beenden", expiresMinutes: 10, permission: "rmm.process.kill", lane: "interactive", capability: "toolsEnabled",
    params: { pid: { kind: "int", min: 1, max: 2147483647 }, tree: { kind: "bool", optional: true } },
  },

  // Ereignisanzeige (Kap. 85): nur auf Abruf, nie als Dauerstrom in die Datenbank.
  EVENTLOG_QUERY: {
    label: "Ereignisse abfragen", expiresMinutes: 5, permission: "rmm.eventlog.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true,
    params: {
      log: { kind: "text", max: 120, re: /^[A-Za-z0-9 _./\-]{1,120}$/ },
      level: { kind: "enum", values: ["all", "critical", "error", "warning", "info"], optional: true },
      eventId: { kind: "int", min: 0, max: 65535, optional: true },
      source: { kind: "text", max: 120, optional: true },
      text: { kind: "text", max: 200, optional: true },
      sinceHours: { kind: "int", min: 1, max: 24 * 30, optional: true },
      max: { kind: "int", min: 1, max: 500, optional: true },
    },
  },
  EVENTLOG_LOGS:   { label: "Protokolle auflisten", expiresMinutes: 5, params: {}, permission: "rmm.eventlog.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true },

  // Skripte und Befehle (Kap. 20, 86 Job Mode, 87). Führen Code als SYSTEM aus — deshalb eigene
  // Rechte je Shell und die Richtlinie scriptsEnabled (seit 2026-09-28 in der Vorgabe-Stufe an).
  //
  // RUN_SCRIPT läuft NICHT über die allgemeine Befehlsroute (dedicatedRoute): Version, Hash und
  // geheime Parameter prüft scripts-routes.js; die allgemeine Route würde geheime Werte in params
  // schreiben, wo sie jeder mit rmm.view sieht.
  RUN_SCRIPT: {
    label: "Skript ausführen", expiresMinutes: 60, permission: "rmm.script.run", lane: "job", capability: "scriptsEnabled", dedicatedRoute: true,
    params: {
      versionId: { kind: "int", min: 1, max: 2147483647 },
      sha256: { kind: "text", max: 64, re: /^[0-9a-f]{64}$/ },
      args: { kind: "args", optional: true },
      runAs: RUN_AS_SPEC,
    },
  },
  RUN_POWERSHELL: {
    label: "PowerShell-Befehl", expiresMinutes: 30, permission: "rmm.terminal.powershell", lane: "job", capability: "scriptsEnabled", maxParamsBytes: 20000,
    params: { command: { kind: "text", max: 16000, multiline: true }, timeoutSeconds: { kind: "int", min: 10, max: 3600, optional: true }, runAs: RUN_AS_SPEC },
  },
  RUN_CMD: {
    label: "CMD-Befehl", expiresMinutes: 30, permission: "rmm.terminal.cmd", lane: "job", capability: "scriptsEnabled", maxParamsBytes: 20000,
    params: { command: { kind: "text", max: 16000, multiline: true }, timeoutSeconds: { kind: "int", min: 10, max: 3600, optional: true }, runAs: RUN_AS_SPEC },
  },

  // Agent 2.9 (Paket B, Abgleich Nr. 28): ein Programm starten. Startet Code — deshalb dasselbe
  // Recht und dieselbe Richtlinie wie Skripte und signaturpflichtig. Nur .exe unter Programme bzw.
  // Windows (prüft der Agent); asUser = in der aktiven Benutzersitzung, sonst SYSTEM ohne Fenster.
  PROCESS_START: {
    label: "Programm starten", expiresMinutes: 10, permission: "rmm.script.run", lane: "interactive", capability: "scriptsEnabled", result: true,
    minAgent: "2.9.0",
    params: { path: EXE_PATH_SPEC, args: ARGS_SPEC, asUser: { kind: "bool", optional: true } },
  },

  // Aufgabenplanung (Abgleich Nr. 33). Ansehen/Ausführen/Ein-Aus/Löschen sind Werkzeuge wie Dienste;
  // Anlegen hinterlegt Code, der später als SYSTEM läuft — Skriptrecht, Skript-Richtlinie, Signatur.
  // Angelegt wird nur unter \EMHA\ (der Agent setzt den Ordner selbst davor), gelöscht nie unter
  // \Microsoft\ und nie die eigenen Aufgaben des Agenten.
  TASK_LIST:   { label: "Geplante Aufgaben anzeigen", expiresMinutes: 5, permission: "rmm.service.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true,
                 minAgent: "2.9.0", params: { includeMicrosoft: { kind: "bool", optional: true } } },
  TASK_RUN:    { label: "Geplante Aufgabe ausführen", expiresMinutes: 10, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled",
                 minAgent: "2.9.0", params: { path: TASK_PATH_SPEC }, check: (p) => taskChangeError(p.path, "run") },
  TASK_ENABLE: { label: "Geplante Aufgabe ein-/ausschalten", expiresMinutes: 10, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled",
                 minAgent: "2.9.0", params: { path: TASK_PATH_SPEC, enabled: { kind: "bool" } },
                 check: (p) => taskChangeError(p.path, p.enabled ? "enable" : "disable") },
  TASK_DELETE: { label: "Geplante Aufgabe löschen", expiresMinutes: 10, permission: "rmm.service.control", lane: "interactive", capability: "toolsEnabled",
                 minAgent: "2.9.0", params: { path: TASK_PATH_SPEC }, check: (p) => taskChangeError(p.path, "delete") },
  TASK_CREATE: {
    label: "Geplante Aufgabe anlegen", expiresMinutes: 30, permission: "rmm.script.run", lane: "interactive", capability: "scriptsEnabled", minAgent: "2.9.0",
    params: {
      name: { kind: "text", max: 100, re: TASK_NAME_RE },
      folder: { kind: "text", max: 60, re: TASK_NAME_RE, optional: true },
      trigger: { kind: "enum", values: ["daily", "weekly", "logon", "startup", "once"] },
      time: { kind: "text", max: 5, re: /^(?:[01]\d|2[0-3]):[0-5]\d$/, optional: true },
      date: { kind: "text", max: 10, re: /^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/, optional: true },
      day: { kind: "enum", values: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"], optional: true },
      command: EXE_PATH_SPEC,
      args: ARGS_SPEC,
      runAs: { kind: "enum", values: ["system", "user"] },
      highest: { kind: "bool", optional: true },
    },
    // Felder, die nur zusammen Sinn ergeben (der Agent prüft dasselbe in Core/TaskXml.cs).
    check(p) {
      if (["daily", "weekly", "once"].includes(p.trigger) && !p.time) return "Für diesen Auslöser fehlt die Uhrzeit.";
      if (p.trigger === "weekly" && !p.day) return "Für „wöchentlich“ fehlt der Wochentag.";
      if (p.trigger === "once" && !p.date) return "Für „einmal“ fehlt das Datum.";
      if (p.runAs === "user" && p.trigger === "startup") return "Beim Systemstart ist niemand angemeldet — als SYSTEM anlegen.";
      return null;
    },
  },

  // Lokale Benutzer (Agent 2.9, Abgleich Nr. 32). Eigenes Recht rmm.localusers.manage (Vorgabe: nur
  // Admins), alle nur über die eigene Route POST /api/agents/:id/localusers (localusers-routes.js) —
  // dort und nur dort kommt das Kennwort als Geheimnis dazu (secretsOnce: verschlüsselt in secret_params,
  // nach der Zustellung verworfen, nie in params, Audit, Ausgabe oder Fehlermeldung). Ändern heißt ein
  // Konto mit Rechten ausstatten → Skript-Richtlinie und Signaturpflicht wie PROCESS_START. Löschen gibt es
  // bewusst nicht (Auftrag nennt es nicht; Sperren reicht und ist umkehrbar).
  LOCALUSER_LIST:     { label: "Lokale Benutzer anzeigen", expiresMinutes: 5, permission: "rmm.localusers.manage", lane: "interactive", capability: "toolsEnabled",
                        audit: "read", result: true, dedicatedRoute: true, minAgent: "2.9.0", params: {} },
  LOCALUSER_CREATE:   { label: "Lokalen Benutzer anlegen", expiresMinutes: 15, permission: "rmm.localusers.manage", lane: "interactive", capability: "scriptsEnabled",
                        dedicatedRoute: true, signedAlways: true, minAgent: "2.9.0", secretsOnce: ["password"],
                        params: {
                          name: { kind: "text", max: 20, re: LOCAL_USER_NAME_RE },
                          // Kein " \ `, keine typografischen Anführungszeichen (U+2018–U+201F), keine Steuerzeichen
                          // (Review Agent-Paket B Nr. 2; gleich mit LocalUserRules.FullNameValid im Agenten).
                          fullName: { kind: "text", max: 100, re: /^[^"\\`\u2018-\u201f\u0000-\u001f\u007f]*$/, optional: true },
                          groups: { kind: "list", maxItems: 10, item: { kind: "text", max: 80, re: LOCAL_GROUP_SID_RE }, optional: true },
                          mustChange: { kind: "bool", optional: true },
                        } },
  LOCALUSER_PASSWORD: { label: "Kennwort eines lokalen Benutzers setzen", expiresMinutes: 15, permission: "rmm.localusers.manage", lane: "interactive", capability: "scriptsEnabled",
                        dedicatedRoute: true, signedAlways: true, minAgent: "2.9.0", secretsOnce: ["password"],
                        params: { sid: LOCAL_USER_SID_SPEC, mustChange: { kind: "bool", optional: true } }, check: protectedSidCheck },
  LOCALUSER_ENABLE:   { label: "Lokalen Benutzer sperren/entsperren", expiresMinutes: 15, permission: "rmm.localusers.manage", lane: "interactive", capability: "scriptsEnabled",
                        dedicatedRoute: true, signedAlways: true, minAgent: "2.9.0",
                        params: { sid: LOCAL_USER_SID_SPEC, enabled: { kind: "bool" } }, check: protectedSidCheck },
  LOCALUSER_GROUP:    { label: "Gruppenmitgliedschaft ändern", expiresMinutes: 15, permission: "rmm.localusers.manage", lane: "interactive", capability: "scriptsEnabled",
                        dedicatedRoute: true, signedAlways: true, minAgent: "2.9.0",
                        params: { sid: LOCAL_USER_SID_SPEC, group: { kind: "text", max: 80, re: LOCAL_GROUP_SID_RE }, member: { kind: "bool" } }, check: protectedSidCheck },

  // Windows Update (Kap. 90–94). Suchen ist harmlos und läuft mit patchMode "scan"; Installieren von
  // Hand ebenso (ein Techniker entscheidet ausdrücklich), automatisch nur mit approve/auto
  // (patch-engine.js). runLimitSeconds: darf über das Startfenster hinaus fertig werden (Migration 024).
  PATCH_SCAN: {
    label: "Nach Updates suchen", expiresMinutes: 120, permission: "rmm.patch.scan", lane: "job", capability: "patchMode",
    audit: "read", result: true, runLimitSeconds: 35 * 60, params: {},
  },
  PATCH_INSTALL: {
    label: "Updates installieren", expiresMinutes: 240, permission: "rmm.patch.install", lane: "job", capability: "patchMode", flag: "patch_rollout",
    result: true, runLimitSeconds: 3 * 3600 + 600,
    params: {
      updateIds: { kind: "list", maxItems: 200, item: { kind: "text", max: 36, re: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/ } },
      reboot: { kind: "enum", values: ["never", "window", "notify", "force_after_deadline"] },
      deadlineHours: { kind: "int", min: 1, max: 720, optional: true },
    },
  },

  // Dateien (Kap. 80, 81). Lesen mit filesAccess "read", Ändern/Löschen/Hochladen nur mit "full".
  // Übertragungen (FILE_PULL/FILE_PUSH) haben ihre eigene Route (files-routes.js), die den
  // Übertragungseintrag anlegt — daher dedicatedRoute.
  FILE_LIST:   { label: "Ordner anzeigen", expiresMinutes: 5, permission: "rmm.files.read", lane: "interactive", capability: "filesAccess", audit: "read", result: true,
                 params: { path: { ...WIN_PATH_SPEC, optional: true } } },
  FILE_HASH:   { label: "Prüfsumme berechnen", expiresMinutes: 10, permission: "rmm.files.read", lane: "interactive", capability: "filesAccess", audit: "read", result: true,
                 params: { path: WIN_PATH_SPEC } },
  FILE_MKDIR:  { label: "Ordner anlegen", expiresMinutes: 10, permission: "rmm.files.write", lane: "interactive", capability: "filesAccess", capabilityLevel: "full",
                 params: { path: WIN_PATH_SPEC } },
  FILE_RENAME: { label: "Umbenennen", expiresMinutes: 10, permission: "rmm.files.write", lane: "interactive", capability: "filesAccess", capabilityLevel: "full",
                 params: { path: WIN_PATH_SPEC, newName: { kind: "text", max: 255, re: /^[^\\/:*?"<>|]{1,255}$/ } } },
  FILE_COPY:   { label: "Kopieren", expiresMinutes: 30, permission: "rmm.files.write", lane: "job", capability: "filesAccess", capabilityLevel: "full",
                 params: { path: WIN_PATH_SPEC, target: WIN_PATH_SPEC } },
  FILE_MOVE:   { label: "Verschieben", expiresMinutes: 30, permission: "rmm.files.write", lane: "job", capability: "filesAccess", capabilityLevel: "full",
                 params: { path: WIN_PATH_SPEC, target: WIN_PATH_SPEC } },
  FILE_DELETE: { label: "Löschen", expiresMinutes: 10, permission: "rmm.files.delete", lane: "interactive", capability: "filesAccess", capabilityLevel: "full",
                 params: { path: WIN_PATH_SPEC, recursive: { kind: "bool", optional: true } } },
  FILE_PULL:   { label: "Datei herunterladen", expiresMinutes: 30, permission: "rmm.files.read", lane: "job", capability: "filesAccess", dedicatedRoute: true,
                 runLimitSeconds: 3600, params: { transferId: UUID_SPEC, path: WIN_PATH_SPEC } },
  FILE_PUSH:   { label: "Datei hochladen", expiresMinutes: 30, permission: "rmm.files.write", lane: "job", capability: "filesAccess", capabilityLevel: "full", dedicatedRoute: true,
                 runLimitSeconds: 3600,
                 params: { transferId: UUID_SPEC, path: WIN_PATH_SPEC, sha256: { kind: "text", max: 64, re: /^[0-9a-f]{64}$/ }, overwrite: { kind: "bool", optional: true } } },

  // Registry (Kap. 82): lokale Registry-API des Agenten, kein Remote-Registry-Dienst.
  REG_LIST:         { label: "Registry anzeigen", expiresMinutes: 5, permission: "rmm.registry.read", lane: "interactive", capability: "registryAccess", audit: "read", result: true,
                      params: { hive: REG_HIVE_SPEC, path: { ...REG_PATH_SPEC, optional: true } },
                      // HKU bleibt hier lesbar (Einstellungen angemeldeter Benutzer); gesperrt nur SAM/SECURITY/LSA/Agent.
                      check: (p) => (p.hive !== "HKU" && registryAccess(p.hive, p.path) === "blocked" ? REGISTRY_BLOCKED_TEXT : null) },
  REG_SET_VALUE:    { label: "Registry-Wert setzen", expiresMinutes: 10, permission: "rmm.registry.write", lane: "interactive", capability: "registryAccess", capabilityLevel: "full",
                      params: { hive: REG_HIVE_SPEC, path: REG_PATH_SPEC, name: { kind: "text", max: 255, optional: true },
                                type: { kind: "enum", values: ["REG_SZ", "REG_EXPAND_SZ", "REG_DWORD", "REG_QWORD", "REG_MULTI_SZ", "REG_BINARY"] },
                                data: { kind: "text", max: 8000, multiline: true, optional: true } } },
  REG_DELETE_VALUE: { label: "Registry-Wert löschen", expiresMinutes: 10, permission: "rmm.registry.write", lane: "interactive", capability: "registryAccess", capabilityLevel: "full",
                      params: { hive: REG_HIVE_SPEC, path: REG_PATH_SPEC, name: { kind: "text", max: 255, optional: true } } },
  REG_CREATE_KEY:   { label: "Registry-Schlüssel anlegen", expiresMinutes: 10, permission: "rmm.registry.write", lane: "interactive", capability: "registryAccess", capabilityLevel: "full",
                      params: { hive: REG_HIVE_SPEC, path: REG_PATH_SPEC } },
  REG_DELETE_KEY:   { label: "Registry-Schlüssel löschen", expiresMinutes: 10, permission: "rmm.registry.write", lane: "interactive", capability: "registryAccess", capabilityLevel: "full",
                      params: { hive: REG_HIVE_SPEC, path: REG_PATH_SPEC } },
  // Agent 2.9 (Abgleich Nr. 30): suchen (Text, kein Muster — keine Regex-Fallen auf dem Gerät) und als
  // .reg exportieren. Der Export geht als Datei über den Übertragungskanal von FILE_PULL (files-routes.js,
  // höchstens 4 MB) — daher dedicatedRoute; er legt die Übertragung an.
  REG_SEARCH:       { label: "Registry durchsuchen", expiresMinutes: 5, permission: "rmm.registry.read", lane: "interactive", capability: "registryAccess", audit: "read", result: true,
                      minAgent: "2.9.0",
                      params: { hive: REG_HIVE_SPEC, path: { ...REG_PATH_SPEC, optional: true }, pattern: { kind: "text", max: 200 },
                                in: { kind: "list", maxItems: 3, item: { kind: "enum", values: ["keys", "values", "data"] }, optional: true },
                                max: { kind: "int", min: 1, max: 500, optional: true }, timeoutSeconds: { kind: "int", min: 5, max: 120, optional: true } },
                      // Gesperrte Teilbäume überspringt der Agent; HKU ohne Pfad hieße „alle Benutzer-Hives".
                      check: (p) => (registryAccess(p.hive, p.path) === "blocked" || (p.hive === "HKU" && !String(p.path || "").trim())
                        ? REGISTRY_BLOCKED_TEXT : registryDepthError(p.hive, p.path)) },
  REG_EXPORT:       { label: "Registry exportieren", expiresMinutes: 30, permission: "rmm.registry.read", lane: "interactive", capability: "registryAccess", dedicatedRoute: true,
                      minAgent: "2.9.0", params: { transferId: UUID_SPEC, hive: REG_HIVE_SPEC, path: REG_PATH_SPEC },
                      check: (p) => (registryAccess(p.hive, p.path) !== "allowed"
                        ? `${REGISTRY_BLOCKED_TEXT} Ein Schlüssel, der einen gesperrten enthält, wird nicht exportiert.` : registryDepthError(p.hive, p.path)) },

  // Live-Terminal (Kap. 86, Interactive Mode). Der Befehl startet nur die Sitzung; Ein- und Ausgabe
  // laufen über den Terminal-Kanal (lib/terminal-hub.js). Recht je Shell prüft terminal-routes.js.
  // Fernsteuerung (Kap. 26, 76): den MeshCentral-Agenten installieren bzw. entfernen. Die Sitzung
  // selbst läuft NICHT über die Warteschlange (Kap. 75), sondern direkt zwischen Browser und
  // MeshCentral; remote-routes.js legt die Befehle an.
  REMOTE_INSTALL:   { label: "Fernsteuerung einrichten", expiresMinutes: 60, permission: "rmm.remote.desktop", lane: "job", dedicatedRoute: true, result: true,
                      runLimitSeconds: 900, minAgent: "2.4.0",
                      params: { url: { kind: "text", max: 500, re: /^https:\/\/[A-Za-z0-9.-]+\/meshagents\?id=4&meshid=[A-Za-z0-9@$%_-]+&installflags=0$/ }, group: { kind: "enum", values: ["consent", "unattended"] } } },
  REMOTE_UNINSTALL: { label: "Fernsteuerung entfernen", expiresMinutes: 60, permission: "rmm.remote.desktop", lane: "job", minAgent: "2.4.0", params: {} },

  TERMINAL_OPEN: { label: "Live-Terminal öffnen", expiresMinutes: 2, permission: "rmm.terminal.powershell", lane: "interactive", capability: "terminalEnabled", dedicatedRoute: true,
                   params: { sessionId: UUID_SPEC, shell: { kind: "enum", values: ["powershell", "cmd"] } } },

  // Software (Kap. 21, 95). Ansehen ist ein Werkzeug wie Dienste; Installieren/Aktualisieren/
  // Entfernen über WinGet braucht die Richtlinie softwareEnabled. Installieren geht nur aus dem
  // Softwarekatalog (software-routes.js) — daher dedicatedRoute.
  SOFTWARE_LIST:     { label: "Programme anzeigen", expiresMinutes: 5, permission: "rmm.software.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true,
                       minAgent: "2.5.0", params: {} },
  SOFTWARE_UPGRADES: { label: "Verfügbare Aktualisierungen", expiresMinutes: 10, permission: "rmm.software.read", lane: "interactive", capability: "toolsEnabled", audit: "read", result: true,
                       minAgent: "2.5.0", params: {} },
  WINGET_INSTALL:    { label: "Software installieren", expiresMinutes: 240, permission: "rmm.software.install", lane: "job", capability: "softwareEnabled", dedicatedRoute: true,
                       runLimitSeconds: 35 * 60, minAgent: "2.5.0", params: { packageId: WINGET_ID_SPEC, version: { kind: "text", max: 60, re: /^[A-Za-z0-9][A-Za-z0-9._+-]*$/, optional: true } } },
  // Seit Welle 1 (2026-09-30) hängt das Aktualisieren an der Patch-Notbremse wie PATCH_INSTALL:
  // die Richtlinie „Software-Updates" (swupdate-engine.js) reiht es automatisch ein.
  WINGET_UPGRADE:    { label: "Software aktualisieren", expiresMinutes: 240, permission: "rmm.software.install", lane: "job", capability: "softwareEnabled", flag: "patch_rollout",
                       runLimitSeconds: 35 * 60, minAgent: "2.5.0", params: { packageId: { ...WINGET_ID_SPEC, re: /^(?:--all|[A-Za-z0-9][A-Za-z0-9.+_-]{1,120})$/ } } },
  WINGET_UNINSTALL:  { label: "Software entfernen", expiresMinutes: 240, permission: "rmm.software.install", lane: "job", capability: "softwareEnabled",
                       runLimitSeconds: 35 * 60, minAgent: "2.5.0", params: { packageId: WINGET_ID_SPEC } },

  // Agent 2.9 (Abgleich Nr. 15): Zertifikate eines Speichers ansehen — nur lesend. Der Agent liefert Betreff,
  // Aussteller, Laufzeit, Daumenabdruck, Zweck und OB ein privater Schlüssel da ist; den Schlüssel selbst
  // fasst er nie an (kein Export, kein Öffnen). Speicher wie die Probe local_cert_expiry (checks.js).
  CERT_LIST: { label: "Zertifikate anzeigen", expiresMinutes: 5, permission: "rmm.service.read", lane: "interactive", capability: "toolsEnabled",
               audit: "read", result: true, minAgent: "2.9.0", params: { store: { kind: "enum", values: CERT_STORES } } },

  // Agent 2.9 (Abgleich Nr. 17): Namensauflösung und Weg zum Ziel vom Gerät aus — wie die Netzwerk-Proben
  // Recht rmm.network.scan. Der Agent ruft weder nslookup.exe noch tracert.exe auf (keine Befehlszeile).
  NET_NSLOOKUP:   { label: "DNS abfragen", expiresMinutes: 5, permission: "rmm.network.scan", lane: "interactive", capability: "toolsEnabled",
                    result: true, minAgent: "2.9.0", check: nslookupError,
                    params: { name: { kind: "text", max: 253 }, type: { kind: "enum", values: DNS_TYPES, optional: true },
                              server: { kind: "text", max: 15, re: DNS_SERVER_RE, optional: true } } },
  NET_TRACEROUTE: { label: "Traceroute", expiresMinutes: 5, permission: "rmm.network.scan", lane: "interactive", capability: "toolsEnabled",
                    result: true, minAgent: "2.9.0",
                    params: { host: { kind: "text", max: 253, re: NET_HOST_RE }, maxHops: { kind: "int", min: 1, max: 30, optional: true } } },

  // Netzwerk-Knoten (Kap. 106–108): ein Agent am Standort weckt ein anderes Gerät bzw. sucht das
  // lokale Netz ab. WAKE_ON_LAN legt network-routes.js an (Ziel ist ein ANDERES Gerät).
  WAKE_ON_LAN:  { label: "Gerät aufwecken (Wake-on-LAN)", expiresMinutes: 10, permission: "rmm.power.wake", lane: "interactive", capability: "toolsEnabled", dedicatedRoute: true,
                  minAgent: "2.5.0", params: { mac: { kind: "text", max: 17, re: /^([0-9A-Fa-f]{2}[:-]?){5}[0-9A-Fa-f]{2}$/ } } },
  // Die SNMP-Community ist ein Geheimnis: sie geht als secret_params mit (network-routes.js), nie
  // in params.
  NETWORK_SCAN: { label: "Netzwerk absuchen", expiresMinutes: 30, permission: "rmm.network.scan", lane: "job", capability: "toolsEnabled", result: true,
                  dedicatedRoute: true, runLimitSeconds: 20 * 60, minAgent: "2.5.0",
                  params: { cidr: { kind: "text", max: 18, re: /^(?:\d{1,3}\.){3}\d{1,3}\/(?:2[2-9]|30)$/, optional: true } } },

  // Seit Agent 2.6 (Kap. 99, 100). REBOOT_PROMPT legt nur die Neustart-Steuerung an
  // (reboot-requests.js) — deshalb dedicatedRoute.
  USER_MESSAGE:     { label: "Nachricht an den Benutzer", expiresMinutes: 30, permission: "rmm.user.message", lane: "interactive", capability: "toolsEnabled",
                      minAgent: "2.6.0",
                      params: { title: { kind: "text", max: 80, optional: true }, text: { kind: "text", max: 1000, multiline: true }, warning: { kind: "bool", optional: true } } },
  REBOOT_PROMPT:    { label: "Neustart mit Rückfrage", expiresMinutes: 30, permission: "rmm.command.reboot", lane: "interactive", dedicatedRoute: true, result: true,
                      runLimitSeconds: 12 * 60, minAgent: "2.6.0",
                      params: { text: { kind: "text", max: 1000, multiline: true }, timeoutSeconds: { kind: "int", min: 30, max: 600, optional: true } } },
  BITLOCKER_BACKUP: { label: "BitLocker-Schlüssel sichern", expiresMinutes: 30, permission: "rmm.secrets.backup", lane: "interactive", capability: "bitlockerBackup",
                      minAgent: "2.6.0", params: {} },
  LAPS_ROTATE:      { label: "Admin-Kennwort neu setzen (LAPS)", expiresMinutes: 60, permission: "rmm.secrets.backup", lane: "job", capability: "lapsEnabled",
                      minAgent: "2.6.0", params: {} },

  // Seit Agent 2.7 „Betriebsfestigkeit" (Tiefen-Audit A8, P1-8). Beide nur über eigene Routen
  // (agent-lifecycle.js): CANCEL_COMMAND legt POST /api/commands/:id/cancel für einen zugestellten
  // oder laufenden Befehl an (Recht des Zielbefehls), UNINSTALL_AGENT POST /api/agents/:id/uninstall
  // (eigenes Recht rmm.agent.uninstall, Bestätigung mit dem Rechnernamen). Ältere Agenten bekommen
  // beide nie (minAgent) — die Routen lehnen vorher mit einer verständlichen Meldung ab.
  // CANCEL_COMMAND wird auch bei Notaus zugestellt (KILL_SWITCH_EXEMPT unten).
  CANCEL_COMMAND:   { label: "Befehl abbrechen", expiresMinutes: 30, permission: "rmm.command.inventory", lane: "interactive", dedicatedRoute: true,
                      minAgent: "2.7.0", result: true,
                      params: { commandId: UUID_SPEC, requestedBy: { kind: "text", max: 120, optional: true } } },
  UNINSTALL_AGENT:  { label: "Agent deinstallieren", expiresMinutes: 3 * 24 * 60, permission: "rmm.agent.uninstall", lane: "job", dedicatedRoute: true,
                      minAgent: "2.7.0", runLimitSeconds: 30 * 60,
                      params: { hostname: { kind: "text", max: 255, re: /^[A-Za-z0-9._-]{1,255}$/ } } },

  // Seit Agent 2.7.4 (Nutzerentscheidung 2026-10-01): offene Fernsteuerungs-Sitzungen trennen, indem
  // der Agent den Mesh-Agent-Dienst neu startet. MeshCentral selbst trennt ohne seinen
  // Desktop-Multiplexer nichts, und der schließt WebRTC aus. Angelegt nur von doku selbst
  // (remote-routes.js resetSessions, beim Entziehen von Rechten) — dedicatedRoute, kein Knopf.
  // emergency: auch an Agenten in Quarantäne und bei Notaus (lib/command-guard.js EMERGENCY_TYPES).
  REMOTE_RESET:     { label: "Fernsteuerung trennen", expiresMinutes: 15, permission: "rmm.remote.desktop", lane: "interactive", dedicatedRoute: true,
                      emergency: true, minAgent: "2.7.4", params: {} },
};

// Notaus (agent_commands AUS): was trotzdem zugestellt wird, entscheidet lib/command-guard.js
// (ALWAYS_DELIVER: PROCESS_LIST, PROCESS_KILL, CANCEL_COMMAND, REMOTE_RESET). Dieselbe Liste steht
// im Agenten (Core/AgentCommands.cs); hier nur als Spiegel für Tests und Anzeige.
const KILL_SWITCH_EXEMPT = new Set(["PROCESS_LIST", "PROCESS_KILL", "CANCEL_COMMAND", "REMOTE_RESET"]);

// Ab welcher Agent-Version ein Typ bekannt ist. Die ersten vier kann jeder Agent seit 2.0; alles
// andere kam mit dem Ausbau. Der Server lehnt einen Befehl an einen zu alten Agenten mit einer
// verständlichen Meldung ab, statt ihn als "Unbekannter Befehlstyp" scheitern zu lassen.
const LEGACY_TYPES = new Set(["RUN_INVENTORY", "RUN_METRICS", "RESTART_SERVICE", "REBOOT"]);
// Dateien, Registry und Live-Terminal kamen mit 2.2.
const V22_PREFIXES = ["FILE_", "REG_", "TERMINAL_"];
for (const [type, def] of Object.entries(COMMAND_TYPES)) {
  if (!def.minAgent) {
    def.minAgent = LEGACY_TYPES.has(type) ? "2.0.0" : V22_PREFIXES.some((p) => type.startsWith(p)) ? "2.2.0" : "2.1.0";
  }
}

// Signaturpflicht (Paket H2, Signaturformat v1 §5 und Festlegung §7.7, docs/rmm/signatur-format.md).
// Jeder Typ bekommt `signed`: true (immer), "server" (nur auf Servern und Domänencontrollern) oder
// false. Dieselbe Liste steht FEST im Agenten 2.8 (Core/SignaturePolicy.cs, README §2.8) — weicht sie
// ab, scheitern in enforce Befehle, die der Server unsigniert schickt. Code ausführen, Dateien
// schreiben/übertragen (alle filesAccess-„full"-Typen), Registry schreiben, REMOTE_INSTALL (startet eine
// EXE als SYSTEM) und das Terminal (nur die Sitzungsöffnung ist signierbar). RUN_SCRIPT trägt die
// Signatur an der Skriptversion (signatureKind "script"), alle anderen am einzelnen Befehl.
// Nicht pflichtig: Katalog-Installation (WINGET_INSTALL), LAPS/BitLocker (kein Code), Deinstallation.
const SIGNED_ALWAYS = [
  "RUN_POWERSHELL", "RUN_CMD", "RUN_SCRIPT", "TERMINAL_OPEN",
  "FILE_PUSH", "FILE_MKDIR", "FILE_RENAME", "FILE_COPY", "FILE_MOVE", "FILE_DELETE",
  "REG_SET_VALUE", "REG_DELETE_VALUE", "REG_CREATE_KEY", "REG_DELETE_KEY",
  "REMOTE_INSTALL",
  // Agent 2.9 (Paket B): ein Programm starten und eine Aufgabe hinterlegen, die später Code ausführt.
  "PROCESS_START", "TASK_CREATE",
  // Review Paket B Nr. 3: bestehende Aufgaben ausführen, schalten, löschen — sonst baut ein manipulierter
  // Kanal ohne Signatur Schutz ab (Backup-/Virenschutz-Aufgaben) oder startet vorhandene SYSTEM-Aufgaben.
  "TASK_RUN", "TASK_ENABLE", "TASK_DELETE",
  // Abgleich Nr. 32: lokale Konten anlegen, Kennwort setzen, sperren/entsperren, Gruppen ändern — ein
  // manipulierter Kanal könnte sonst ein Administratorkonto mit bekanntem Kennwort anlegen. Die Signatur
  // bindet auch das Kennwort (secrets_sha256 über {password, salt}).
  "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP",
];
// Neustart, Herunterfahren und die Neustart-Rückfrage (startet ohne angemeldeten Benutzer sofort neu).
const SIGNED_ON_SERVERS = ["REBOOT", "SHUTDOWN", "REBOOT_PROMPT"];
for (const [type, def] of Object.entries(COMMAND_TYPES)) {
  def.signed = SIGNED_ALWAYS.includes(type) ? true : SIGNED_ON_SERVERS.includes(type) ? "server" : false;
}
// Ab dieser Version prüft der Agent Signaturen. Ältere bekommen in enforce keine signaturpflichtigen
// Typen (Versionsmatrix, Format §5) — sie würden sie ungeprüft ausführen.
const SIGNED_MIN_AGENT = "2.8.0";

// serverClass: Einordnung des Zielgeräts (lib/signing.js serverClass — im Zweifel Server, wie der Agent).
function signatureRequired(type, serverClass) {
  const def = commandDef(type);
  if (!def) return false;
  return def.signed === true || (def.signed === "server" && Boolean(serverClass));
}

// Wo die Signatur hängt: an der Skriptversion (RUN_SCRIPT, Stufe 1) oder am Befehl.
function signatureKind(type) {
  return type === "RUN_SCRIPT" ? "script" : "command";
}

// Kap. 103. Abgeschlossene Zustände sind final — ein "success" wird nie wieder "running".
// "warning" (Agent-Ausbau, vorbereitet für die nächste signierte Version): ein Skript, das mit
// Exitcode 1 endet, ist laut Skriptbibliothekskonvention (docs/module/doku.md) eine Warnung, kein
// Fehlschlag — eigener finaler Zustand statt "failed".
//
// "cancelled" aus delivered/running (seit Agent 2.7): nur der AGENT meldet das — nach
// CANCEL_COMMAND hat er den Prozessbaum beendet. Serverseitig bricht ein Techniker weiterhin nur
// wartende Befehle direkt ab (queued → cancelled); für alles andere fragt er den Agenten.
//
// "held" (Bedenkzeit, Migration 051, lib/rmm-hold.js): steht in keiner Zustellabfrage. Nach Ablauf
// setzt nur releaseDue() ihn auf "queued", ein Abbruch in der Wartezeit auf "cancelled".
//
// "awaiting_signature" (Paket H2): ein Techniker hat einen signaturpflichtigen Befehl angelegt, die
// WebAuthn-Signatur steht noch aus. Steht in keiner Zustellabfrage; erst die geprüfte Signatur
// (lib/signing.js acceptCommandSignature) gibt ihn frei — als "queued" oder, mit Bedenkzeit, "held".
// Ohne Signatur nach 5 Minuten "expired", ein Abbruch "cancelled".
const TRANSITIONS = {
  awaiting_signature: ["queued", "held", "cancelled", "expired"],
  held:      ["queued", "cancelled"],
  queued:    ["delivered", "expired", "cancelled"],
  delivered: ["running", "success", "failed", "warning", "expired", "cancelled"],
  running:   ["success", "failed", "warning", "expired", "cancelled"],
  success: [], failed: [], warning: [], expired: [], cancelled: [],
};
function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

// Was ein Agent als Ergebnis melden darf. "cancelled" und "expired" seit 2.7 (abgebrochen nach
// CANCEL_COMMAND; vor der Ausführung abgelaufen, mit Grund in output).
const AGENT_RESULT_STATUSES = ["running", "success", "failed", "warning", "cancelled", "expired"];
// Endzustände. Beim Wechsel hierher leert der Datenbank-Trigger rmm_commands_clear_secret
// (Migration 202612071900) secret_params sofort — für jeden Abbruchweg; Liste dort gleich halten.
const FINAL_STATUSES = ["success", "failed", "warning", "expired", "cancelled"];

// Rückwärtskompatibilität (Kap. 103/153): ein Agent vor der Warnung-Version kennt nur
// success/failed und meldet ein Skript, das mit Exitcode 1 endet, als "failed" — nach der
// Skriptbibliothekskonvention (docs/module/doku.md: Exit 0/1/2 = ok/Warnung/Fehler) ist das eine
// Warnung, kein echter Fehlschlag. Ein neuerer Agent meldet das schon direkt als "warning"; dann
// passiert hier nichts mehr (Bedingung greift nur bei status "failed").
//
// Bewusst NUR für RUN_SCRIPT: die Konvention gilt für Bausteine aus der Skriptbibliothek bzw.
// daraus übernommene/eigene Skripte (RUN_SCRIPT), nicht für von Hand eingegebene PowerShell-/
// CMD-Befehle (RUN_POWERSHELL/RUN_CMD) oder Werkzeuge — dort bleibt Exitcode 1 ein echter
// Fehlschlag, wie bisher.
function normalizeResultStatus(type, status, exitCode) {
  if (status === "failed" && type === "RUN_SCRIPT" && exitCode === 1) return "warning";
  return status;
}

// Windows-Dienstnamen: Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich. Kein Leerzeichen,
// kein Shell-Zeichen — der Name landet auf der Gegenseite in einem Prozessaufruf.
const SERVICE_NAME = /^[A-Za-z0-9_.\-]{1,80}$/;
const MAX_PARAMS_BYTES = 4096;

function commandDef(type) {
  return Object.prototype.hasOwnProperty.call(COMMAND_TYPES, type) ? COMMAND_TYPES[type] : null;
}

// Ein Parameter gegen seine Beschreibung. Fehlertext oder null.
function checkParam(name, spec, value) {
  const s = typeof spec === "string" ? { kind: spec === "string" && name === "service" ? "service" : "text" } : spec;
  if (value === undefined || value === null || value === "") {
    return s.optional ? null : `Parameter ${name} fehlt.`;
  }
  switch (s.kind) {
    case "service":
      return typeof value === "string" && SERVICE_NAME.test(value) ? null : "Ungültiger Dienstname.";
    case "text":
      if (typeof value !== "string") return `Parameter ${name} muss Text sein.`;
      if (value.length > (s.max || 1000)) return `Parameter ${name} ist zu lang.`;
      if (s.re && !s.re.test(value)) return `Parameter ${name} enthält unzulässige Zeichen.`;
      // Steuerzeichen haben in keinem Parameter etwas verloren (Zeilenumbruch nur, wo ausdrücklich
      // erlaubt — Skripte kommen nicht über diesen Weg).
      if (!s.multiline && /[\u0000-\u001f]/.test(value)) return `Parameter ${name} enthält Steuerzeichen.`;
      if (s.multiline && /\u0000/.test(value)) return `Parameter ${name} enthält ein Nullzeichen.`;
      return null;
    case "int": {
      if (typeof value !== "number" || !Number.isInteger(value)) return `Parameter ${name} muss eine ganze Zahl sein.`;
      if (s.min !== undefined && value < s.min) return `Parameter ${name} ist zu klein.`;
      if (s.max !== undefined && value > s.max) return `Parameter ${name} ist zu groß.`;
      return null;
    }
    case "bool":
      return typeof value === "boolean" ? null : `Parameter ${name} muss wahr oder falsch sein.`;
    case "enum":
      return s.values.includes(value) ? null : `Parameter ${name} hat einen unzulässigen Wert.`;
    case "args": {
      // Nicht-geheime Skriptparameter: flaches Objekt aus Text/Zahl/Wahrheitswert. Die genaue
      // Prüfung gegen die Parameter der Version macht scripts.js; hier nur die Form.
      if (typeof value !== "object" || Array.isArray(value)) return `Parameter ${name} muss ein Objekt sein.`;
      const entries = Object.entries(value);
      if (entries.length > 20) return `Parameter ${name} hat zu viele Einträge.`;
      for (const [k, v] of entries) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k)) return `Parameter ${name}: ungültiger Name.`;
        if (!["string", "number", "boolean"].includes(typeof v)) return `Parameter ${name}.${k}: ungültiger Wert.`;
        if (typeof v === "string" && v.length > 4000) return `Parameter ${name}.${k} ist zu lang.`;
      }
      return null;
    }
    case "list": {
      if (!Array.isArray(value)) return `Parameter ${name} muss eine Liste sein.`;
      if (value.length > (s.maxItems || 100)) return `Parameter ${name} hat zu viele Einträge.`;
      for (const item of value) {
        const err = checkParam(name, s.item, item);
        if (err) return err;
      }
      return null;
    }
    default:
      return `Parameter ${name}: unbekannte Art.`;
  }
}

// Liefert einen deutschen Fehlertext oder null, wenn die Parameter zum Typ passen.
function validateParams(type, params) {
  const def = commandDef(type);
  if (!def) return `Unbekannter Befehlstyp: ${String(type).slice(0, 40)}`;
  const p = params && typeof params === "object" && !Array.isArray(params) ? params : {};
  for (const [name, spec] of Object.entries(def.params)) {
    const err = checkParam(name, spec, p[name]);
    if (err) return err;
  }
  for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(def.params, k)) return `Unbekannter Parameter: ${k}`;
  if (JSON.stringify(p).length > (def.maxParamsBytes || MAX_PARAMS_BYTES)) return "Parameter zu groß.";
  if (typeof def.check === "function") return def.check(p);
  return null;
}

// Agent 2.9 (Paket B): Parameter, die ein älterer Agent nicht kennt und still übergehen würde. Ein
// RUN_POWERSHELL mit runAs "user" liefe auf 2.8 als SYSTEM — das darf nie zugestellt werden. Liefert
// die nötige Mindestversion oder null. Geprüft in command-queue.js (jeder Weg zum Befehl).
function paramsMinAgent(type, params) {
  const p = params && typeof params === "object" ? params : {};
  if (["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD"].includes(type) && p.runAs === "user") return "2.9.0";
  return null;
}

// Typen, deren Geheimnisse (Kennwort eines lokalen Kontos) nur EINMAL zugestellt werden: agent-api.js
// leert secret_params gleich nach der Zustellung. Geht die Antwort verloren, scheitert die zweite
// Zustellung auf dem Gerät („Kennwort fehlt“, Signatur passt nicht) — lieber das als ein Kennwort, das
// bis zum Ergebnis in der Datenbank liegt.
function secretsDiscardedOnDelivery(type) {
  const def = commandDef(type);
  return Boolean(def && Array.isArray(def.secretsOnce) && def.secretsOnce.length);
}

// Läuft der Befehl in der Sitzung des angemeldeten Benutzers? (Audit, Geheimnis-Sperre)
function runsAsUser(type, params) {
  const p = params && typeof params === "object" ? params : {};
  if (type === "PROCESS_START") return p.asUser === true;
  if (["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD", "TASK_CREATE"].includes(type)) return p.runAs === "user";
  return false;
}

// Kontext für das Audit („Audit nennt Kontext“, Spec agent-29 B4). Leer für Typen ohne Kontext.
function runContextText(type, params) {
  if (!["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD", "PROCESS_START", "TASK_CREATE"].includes(type)) return "";
  return runsAsUser(type, params) ? " [als angemeldeter Benutzer]" : " [als SYSTEM]";
}

// Was im Katalog an den Browser geht: ohne RegExp-Objekte (die JSON nicht kennt) und ohne
// interne Felder, die dort nichts zu suchen haben.
function publicCatalog() {
  const out = {};
  for (const [type, def] of Object.entries(COMMAND_TYPES)) {
    out[type] = {
      label: def.label, permission: def.permission, lane: def.lane || "job",
      capability: def.capability || null, result: def.result === true, expiresMinutes: def.expiresMinutes,
      dedicatedRoute: def.dedicatedRoute === true, minAgent: def.minAgent, signed: def.signed || false,
    };
  }
  return out;
}

// Was ein Agent dieser Version kann (Anzeige in der Agentenliste, Knöpfe der Oberfläche). Die
// Fähigkeiten hängen an der Version, die der Agent mit jedem Heartbeat meldet; minAgent im Katalog
// ist dieselbe Quelle, mit der die Routen zu alte Agenten abweisen.
const FEATURES = [
  { key: "cancel",     label: "Laufende Befehle abbrechen",      minAgent: "2.7.0" },
  { key: "uninstall",  label: "Deinstallation per Befehl",       minAgent: "2.7.0" },
  { key: "outbox",     label: "Postausgang mit Retry-After",     minAgent: "2.7.0" },
  { key: "fallback",   label: "Rückfall auf vorheriges Credential", minAgent: "2.7.0" },
  { key: "serverTime", label: "Ablaufzeiten nach Serverzeit",    minAgent: "2.7.0" },
  { key: "reenroll",   label: "Registrierung nachholen",         minAgent: "2.7.0" },
  { key: "remoteReset", label: "Offene Fernsteuerung trennen",    minAgent: "2.7.4" },
  // Agent 2.9, Abgleich Nr. 16: eigene OIDs aus einem OID-Profil (rmm/snmp-oids.js MIN_AGENT, gleiche Grenze).
  { key: "snmpOids",   label: "Eigene SNMP-OIDs (OID-Profile)",  minAgent: "2.9.0" },
];
function agentFeatures(version) {
  const v = String(version || "");
  const known = v ? Object.values(COMMAND_TYPES).filter((d) => compareVersions(v, d.minAgent || "0.0.0") >= 0).length : 0;
  const out = { version: v || null, knownTypes: known, totalTypes: Object.keys(COMMAND_TYPES).length, list: [] };
  for (const f of FEATURES) {
    const has = !!v && compareVersions(v, f.minAgent) >= 0;
    out[f.key] = has;
    if (has) out.list.push(f.label);
  }
  return out;
}
function agentKnows(version, type) {
  const def = commandDef(type);
  return !!def && !!version && compareVersions(version, def.minAgent || "0.0.0") >= 0;
}

// Strukturierte Ergebnisse (Listen aus dem Agenten) durch dieselbe Redaktion schicken wie den
// Text — eine Prozess-Befehlszeile mit "-p Geheim" ist in einer Liste genauso heikel wie in einer
// Textausgabe. Tiefe und Größe sind begrenzt, damit ein böswilliger Agent den Server nicht mit
// einem verschachtelten Monstrum beschäftigt.
const MAX_RESULT_BYTES = 1024 * 1024;
function redactData(value, depth = 0) {
  if (depth > 8) return null;
  if (typeof value === "string") return redactOutput(value).slice(0, 8000);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 5000).map((v) => redactData(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    let n = 0;
    for (const [k, v] of Object.entries(value)) {
      if (++n > 200) break;
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[String(k).replace(/\u0000/g, "").slice(0, 80)] = redactData(v, depth + 1);
    }
    return out;
  }
  return null;
}

// Karenz für den running-Zombie (Sicherheitsbericht 1.11/1.13, AP-4).
//
// Ein Befehl in 'running', dessen Agent stirbt, blieb für immer 'running': die Ablauf-Anweisung
// erfasste nur 'queued' und 'delivered'. Nebenwirkung war schlimmer als der Eintrag selbst — die
// Massenbremse in server.js zählt ('queued','delivered','running') gegen die 20 offenen Reboots je
// Kunde, also konnte man nach 20 abgestürzten Neustarts für diesen Kunden nie wieder einen
// anlegen.
//
// Warum Karenz und nicht einfach expires_at: ein REBOOT läuft genau dann in sein expires_at (10
// min), wenn er funktioniert hat — der Rechner startet neu und meldet sein Ergebnis danach. Ohne
// Puffer würde ein erfolgreicher Neustart regelmäßig als 'expired' eingetragen, kurz bevor das
// echte Ergebnis eintrifft. 15 Minuten sind länger als jeder Windows-Neustart, den wir gesehen
// haben, und kurz genug, dass die Reboot-Bremse sich am selben Vormittag wieder löst.
const RUNNING_GRACE_MINUTES = 15;

// Redaktion der Befehlsausgabe (Sicherheitsbericht 1.17, AP-10).
//
// Die vier Typen des heutigen Katalogs erzeugen keine Geheimnisse in der Ausgabe. Genau deshalb
// entsteht die Funktion JETZT: der Katalog ist ausdrücklich erweiterbar, und eine Redaktion, die
// erst zusammen mit dem ersten Befehl kommt, der Geheimnisse ausspuckt, ist ein Umbau unter Druck.
// Solange sie nichts zu tun hat, kostet sie nichts.
//
// Sie ist eine Netzsicherung, kein Filter, auf den man sich verlässt: ein Befehlstyp, dessen
// Ausgabe planmäßig Geheimnisse enthält, gehört nicht in den Katalog.
const REDACTED = "[entfernt]";
const REDACTION_RULES = [
  // 1. Unsere eigenen Token und Credentials. Am eindeutigsten, deshalb zuerst.
  { re: /emha_[A-Za-z0-9_-]{16,}/g, to: REDACTED },
  // 2. schlüssel = wert in allen üblichen Schreibweisen, auch in Verbindungszeichenfolgen
  //    ("Server=…;User Id=…;Password=…"). Der Schlüssel bleibt stehen — man soll sehen, DASS hier
  //    etwas entfernt wurde, sonst sucht jemand den Fehler an der falschen Stelle.
  { re: /((?:pass(?:word|wort|wd)?|pwd|kennwort|token|secret|geheim|api[-_ ]?key|credential|connectionstring)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;,"']+)/gi, to: `$1${REDACTED}` },
  // 3. Kommandozeilenschalter: -p Wert, --password Wert, /P:Wert. Der Schalter -p allein ist
  //    mehrdeutig (auch "Port", "Pfad"), aber im Ergebnis eines Fernwartungsbefehls ist ein
  //    zu viel entferntes Wort harmloser als ein durchgereichtes Kennwort.
  { re: /((?:^|\s)[-/]{1,2}(?:p|pw|pass|passwd|password|passwort)\b[\s:=]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi, to: `$1${REDACTED}` },
  // 4. Lange base64-artige Zeichenketten (Schlüssel, Zertifikate, Blobs). Bewusst eng gefasst:
  //    Groß- UND Kleinbuchstaben UND Ziffern müssen vorkommen, sonst fiele jeder Hex-Hash und
  //    jeder lange Pfadbestandteil mit darunter.
  { re: /\b(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[0-9])[A-Za-z0-9+/]{40,}={0,2}/g, to: REDACTED },
];

function redactOutput(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  // NUL-Zeichen nimmt Postgres weder in TEXT noch in JSONB an — und Windows liefert sie gern mit
  // (Registry-Werte, die mit einem Nullzeichen enden). Ohne das scheiterte das Speichern des ganzen Ergebnisses.
  let out = text.replace(/\u0000/g, "");
  for (const rule of REDACTION_RULES) out = out.replace(rule.re, rule.to);
  return out;
}

// "1.10.0" > "1.9.2" — numerisch je Stelle, nicht als Zeichenkette.
function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// Kap. 153: current | update_available | outdated | unsupported
function versionStatus(agentVersion, matrix) {
  const m = matrix || {};
  if (!agentVersion || compareVersions(agentVersion, m.minimum_version || "0.0.0") < 0) return "unsupported";
  if (m.current_version && compareVersions(agentVersion, m.current_version) >= 0) return "current";
  if (!m.current_version) return "current";
  if (m.recommended_version && compareVersions(agentVersion, m.recommended_version) >= 0) return "update_available";
  return "outdated";
}

module.exports = {
  COMMAND_TYPES, commandDef, canTransition, normalizeResultStatus, validateParams, compareVersions, versionStatus,
  MAX_PARAMS_BYTES, MAX_RESULT_BYTES, RUNNING_GRACE_MINUTES, redactOutput, redactData, publicCatalog,
  KILL_SWITCH_EXEMPT, AGENT_RESULT_STATUSES, FINAL_STATUSES, agentFeatures, agentKnows,
  SIGNED_ALWAYS, SIGNED_ON_SERVERS, SIGNED_MIN_AGENT, signatureRequired, signatureKind,
  paramsMinAgent, runsAsUser, runContextText, registryAccess, registryDepthError, taskChangeError,
  localUserProtection, localPasswordError, LOCAL_USER_NAME_RE, LOCAL_USER_SID_RE, LOCAL_GROUP_SID_RE, ADMINS_GROUP_SID,
  LOCAL_PASSWORD_MIN, LOCAL_PASSWORD_MAX, secretsDiscardedOnDelivery, CERT_STORES, DNS_TYPES, DNS_NAME_RE, DNS_SERVER_RE,
};
