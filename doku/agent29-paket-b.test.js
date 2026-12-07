// Agent 2.9, Paket B (Abgleich Nr. 37, 28, 30, 33): Ausführen als Benutzer, Programm starten,
// Registry suchen/exportieren, Aufgabenplanung — Katalog, Versionsschranke, Signaturpflicht, Routen,
// Oberfläche. Ohne Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const cs = require("./rmm/command-state");
const commandQueue = require("./rmm/command-queue");
const filesRoutes = require("./files-routes");

const NEW_TYPES = ["PROCESS_START", "REG_SEARCH", "REG_EXPORT", "TASK_LIST", "TASK_RUN", "TASK_ENABLE", "TASK_DELETE", "TASK_CREATE"];
const ok = (type, params) => assert.equal(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)}`);
const bad = (type, params) => assert.notEqual(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)} müsste abgelehnt werden`);

test("Neue Typen: erst ab Agent 2.9, ältere Agenten kennen sie nicht", () => {
  for (const t of NEW_TYPES) {
    assert.equal(cs.commandDef(t).minAgent, "2.9.0", t);
    assert.equal(cs.agentKnows("2.8.9", t), false, t);
    assert.equal(cs.agentKnows("2.9.0", t), true, t);
    assert.equal(cs.agentKnows("2.10.0", t), true, `${t}: numerisch`);
  }
});

test("Signaturpflicht: Programm starten und alle Aufgaben-Änderungen ja, Lesen nein", () => {
  assert.equal(cs.commandDef("PROCESS_START").signed, true);
  assert.equal(cs.commandDef("TASK_CREATE").signed, true);
  for (const t of ["REG_SEARCH", "REG_EXPORT", "TASK_LIST"]) assert.equal(cs.commandDef(t).signed, false, t);
  // Review Nr. 3: Aufgaben ausführen/schalten/löschen nur signiert (im Agenten fest, SignaturePolicy.Always).
  for (const t of ["TASK_RUN", "TASK_ENABLE", "TASK_DELETE"]) assert.equal(cs.commandDef(t).signed, true, t);
  assert.ok(cs.SIGNED_ALWAYS.includes("PROCESS_START") && cs.SIGNED_ALWAYS.includes("TASK_CREATE"));
});

test("Rechte und Richtlinie: Code ausführen hängt am Skriptrecht, Werkzeuge an den vorhandenen Rechten", () => {
  const d = (t) => cs.commandDef(t);
  assert.deepEqual([d("PROCESS_START").permission, d("PROCESS_START").capability], ["rmm.script.run", "scriptsEnabled"]);
  assert.deepEqual([d("TASK_CREATE").permission, d("TASK_CREATE").capability], ["rmm.script.run", "scriptsEnabled"]);
  assert.deepEqual([d("TASK_LIST").permission, d("TASK_LIST").capability, d("TASK_LIST").audit], ["rmm.service.read", "toolsEnabled", "read"]);
  for (const t of ["TASK_RUN", "TASK_ENABLE", "TASK_DELETE"]) assert.deepEqual([d(t).permission, d(t).capability], ["rmm.service.control", "toolsEnabled"], t);
  assert.deepEqual([d("REG_SEARCH").permission, d("REG_SEARCH").capability, d("REG_SEARCH").audit], ["rmm.registry.read", "registryAccess", "read"]);
  assert.deepEqual([d("REG_EXPORT").permission, d("REG_EXPORT").capability, d("REG_EXPORT").dedicatedRoute], ["rmm.registry.read", "registryAccess", true]);
  // Keine neuen Rechte: alle Schlüssel gibt es schon im Rechte-Katalog.
  const catalog = fs.readFileSync(require.resolve("@emha/stack-core/stack-perms"), "utf8");
  for (const t of NEW_TYPES) assert.ok(catalog.includes(`key: "${d(t).permission}"`), `${t}: ${d(t).permission}`);
});

test("runAs: system|user an RUN_POWERSHELL/RUN_CMD/RUN_SCRIPT, sonst nichts", () => {
  ok("RUN_POWERSHELL", { command: "whoami", runAs: "user" });
  ok("RUN_CMD", { command: "whoami", runAs: "system" });
  ok("RUN_POWERSHELL", { command: "whoami" });
  ok("RUN_SCRIPT", { versionId: 1, sha256: "a".repeat(64), runAs: "user" });
  bad("RUN_POWERSHELL", { command: "whoami", runAs: "admin" });
  bad("RUN_POWERSHELL", { command: "whoami", runAs: true });
  bad("REG_LIST", { hive: "HKLM", runAs: "user" });
});

test("paramsMinAgent: runAs user verlangt 2.9 — ein 2.8-Agent liefe sonst still als SYSTEM", async () => {
  assert.equal(cs.paramsMinAgent("RUN_POWERSHELL", { runAs: "user" }), "2.9.0");
  assert.equal(cs.paramsMinAgent("RUN_SCRIPT", { runAs: "user" }), "2.9.0");
  assert.equal(cs.paramsMinAgent("RUN_POWERSHELL", { runAs: "system" }), null);
  assert.equal(cs.paramsMinAgent("RUN_POWERSHELL", {}), null);
  // Die Ablehnung kommt vor jedem Datenbankzugriff (db = null).
  const old = { id: 1, status: "active", service_mode: true, agent_version: "2.8.3", customer_id: 1 };
  const why = await commandQueue.refusal(null, old, "RUN_POWERSHELL", { params: { command: "whoami", runAs: "user" } });
  assert.match(why, /2\.8\.3.*angemeldeter Benutzer.*2\.9\.0/);
});

test("runsAsUser und Audit-Kontext", () => {
  assert.equal(cs.runsAsUser("PROCESS_START", { asUser: true }), true);
  assert.equal(cs.runsAsUser("PROCESS_START", {}), false);
  assert.equal(cs.runsAsUser("RUN_CMD", { runAs: "user" }), true);
  assert.equal(cs.runsAsUser("TASK_CREATE", { runAs: "user" }), true);
  assert.equal(cs.runsAsUser("REG_LIST", { runAs: "user" }), false);
  assert.equal(cs.runContextText("RUN_POWERSHELL", { runAs: "user" }), " [als angemeldeter Benutzer]");
  assert.equal(cs.runContextText("RUN_POWERSHELL", {}), " [als SYSTEM]");
  assert.equal(cs.runContextText("SERVICE_LIST", {}), "");
  // Geheimnis-Sperre und Kontext stehen in enqueue (command-queue.js) — Quelltext statt Datenbank.
  const src = fs.readFileSync(path.join(__dirname, "rmm", "command-queue.js"), "utf8");
  assert.match(src, /runsAsUser\(type, params\) && secrets/);
  assert.match(src, /runContextText\(type, params\)/);
});

test("PROCESS_START: nur eine .exe mit Laufwerkspfad", () => {
  ok("PROCESS_START", { path: "C:\\Windows\\System32\\notepad.exe" });
  ok("PROCESS_START", { path: "C:\\Program Files\\App\\app.EXE", args: "--x \"y z\"", asUser: true });
  bad("PROCESS_START", { path: "C:\\Windows\\System32\\cmd.bat" });
  bad("PROCESS_START", { path: "\\\\server\\share\\x.exe" });
  bad("PROCESS_START", { path: "notepad.exe" });
  bad("PROCESS_START", { path: "C:\\x.exe", args: "a\nb" });
  bad("PROCESS_START", { path: "C:\\x.exe", args: "x".repeat(2001) });
  bad("PROCESS_START", { path: "C:\\x.exe", asUser: "ja" });
});

test("REG_SEARCH / REG_EXPORT: Parameter", () => {
  ok("REG_SEARCH", { hive: "HKLM", path: "SOFTWARE\\Mozilla", pattern: "Mozilla" });
  // Review Nr. 10 (Rest, Auftrag w4 agent-b2): in HKLM/HKU erst ab zwei Ebenen.
  for (const path of [undefined, "SOFTWARE", "SOFTWARE\\", " \\SOFTWARE"]) bad("REG_SEARCH", { hive: "HKLM", ...(path === undefined ? {} : { path }), pattern: "x" });
  bad("REG_SEARCH", { hive: "HKU", path: "S-1-5-18", pattern: "x" });
  ok("REG_SEARCH", { hive: "HKCU", pattern: "x" });
  ok("REG_SEARCH", { hive: "HKCR", path: "CLSID", pattern: "x" });
  bad("REG_EXPORT", { transferId: "00000000-0000-4000-8000-000000000000", hive: "HKU", path: "S-1-5-18" });
  assert.match(cs.registryDepthError("HKLM", "SOFTWARE"), /zwei Ebenen/);
  assert.equal(cs.registryDepthError("HKLM", "SOFTWARE\\Firma"), null);
  assert.equal(cs.registryDepthError("HKCC", ""), null);
  ok("REG_SEARCH", { hive: "HKU", path: "S-1-5-18\\Software", pattern: "x", in: ["keys", "data"], max: 500, timeoutSeconds: 120 });
  bad("REG_SEARCH", { hive: "HKLM" });
  bad("REG_SEARCH", { hive: "HKLM", pattern: "x", in: ["files"] });
  bad("REG_SEARCH", { hive: "HKLM", pattern: "x", max: 501 });
  bad("REG_SEARCH", { hive: "HKXX", pattern: "x" });
  ok("REG_EXPORT", { transferId: "00000000-0000-4000-8000-000000000000", hive: "HKLM", path: "SOFTWARE\\Firma" });
  bad("REG_EXPORT", { transferId: "kein-uuid", hive: "HKLM", path: "SOFTWARE" });
  bad("REG_EXPORT", { transferId: "00000000-0000-4000-8000-000000000000", hive: "HKLM" });
});

test("TASK_*: Pfade, Schalter und Zusammenhänge beim Anlegen", () => {
  ok("TASK_LIST", {});
  ok("TASK_LIST", { includeMicrosoft: true });
  ok("TASK_RUN", { path: "\\Kunde\\Backup" });
  ok("TASK_RUN", { path: "\\Backup" });
  bad("TASK_RUN", { path: "Kunde\\Backup" });
  bad("TASK_RUN", { path: "\\Kunde\\" });
  bad("TASK_RUN", { path: "\\Kunde\\Ba*" });
  ok("TASK_ENABLE", { path: "\\A", enabled: false });
  bad("TASK_ENABLE", { path: "\\A" });
  const base = { name: "Neustart nachts", command: "C:\\Windows\\System32\\shutdown.exe", args: "/r /t 60", runAs: "system" };
  ok("TASK_CREATE", { ...base, trigger: "daily", time: "03:00" });
  ok("TASK_CREATE", { ...base, trigger: "weekly", time: "03:00", day: "SUN", folder: "Wartung" });
  ok("TASK_CREATE", { ...base, trigger: "once", time: "23:59", date: "2026-12-24" });
  ok("TASK_CREATE", { ...base, trigger: "startup" });
  ok("TASK_CREATE", { ...base, trigger: "logon", runAs: "user", highest: true });
  bad("TASK_CREATE", { ...base, trigger: "daily" });
  bad("TASK_CREATE", { ...base, trigger: "daily", time: "24:00" });
  bad("TASK_CREATE", { ...base, trigger: "weekly", time: "03:00" });
  bad("TASK_CREATE", { ...base, trigger: "once", time: "03:00" });
  bad("TASK_CREATE", { ...base, trigger: "startup", runAs: "user" });
  bad("TASK_CREATE", { ...base, trigger: "hourly" });
  bad("TASK_CREATE", { ...base, trigger: "daily", time: "03:00", name: "..\\Microsoft" });
  bad("TASK_CREATE", { ...base, trigger: "daily", time: "03:00", folder: "a\\b" });
  bad("TASK_CREATE", { ...base, trigger: "daily", time: "03:00", runAs: undefined });
});

test("Registry-Export läuft über den Übertragungskanal, mit eigenem Recht und 4 MB", () => {
  assert.equal(filesRoutes.REGISTRY_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(filesRoutes.isRegistryTransfer({ path: "registry:HKLM\\SOFTWARE\\X" }), true);
  assert.equal(filesRoutes.isRegistryTransfer({ path: "C:\\registry:x" }), false);
  const src = fs.readFileSync(path.join(__dirname, "files-routes.js"), "utf8");
  assert.match(src, /app\.post\("\/api\/agents\/:id\/registry\/export"/);
  assert.match(src, /requirePermission\(req, res, isRegistryTransfer\(t\) \? "rmm\.registry\.read" : "rmm\.files\.read"\)/);
});

// Die Route mit Platzhaltern: Recht zuerst, dann Prüfung der Eingabe — beides ohne Datenbank-Schreibzugriff.
test("POST /api/agents/:id/registry/export: ohne Recht 403, ohne Schlüssel 400, nichts angelegt", async () => {
  const routes = {};
  const app = { get() {}, put() {}, post(p, ...h) { routes[p] = h[h.length - 1]; } };
  const writes = [];
  const pool = { query: async (sql) => { if (/INSERT|UPDATE/.test(sql)) writes.push(sql); return { rows: /FROM rmm_agents/.test(sql) ? [{ id: 7, customer_id: 1 }] : [] }; } };
  const os = require("os");
  let allowed = false;
  filesRoutes.register(app, {
    pool, express: { raw: () => (q, s, n) => n(), json: () => (q, s, n) => n() }, logAudit: async () => {}, currentUser: () => "t@x",
    requirePermission: (req, res, perm) => { if (allowed && perm === "rmm.registry.read") return true; res.status(403).json({}); return false; },
    hasPermission: () => false, requireAgent: () => () => {}, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), "regexp-")),
  });
  const handler = routes["/api/agents/:id/registry/export"];
  const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  let r = res();
  await handler({ params: { id: "7" }, body: { hive: "HKLM", path: "SOFTWARE\\X" } }, r);
  assert.equal(r.code, 403);
  allowed = true;
  r = res();
  await handler({ params: { id: "7" }, body: { hive: "HKLM", path: "" } }, r);
  assert.equal(r.code, 400);
  r = res();
  await handler({ params: { id: "7" }, body: { hive: "HKXX", path: "SOFTWARE" } }, r);
  assert.equal(r.code, 400);
  assert.deepEqual(writes, []);
});

// --- Oberfläche (statisch) --------------------------------------------------------------------------
const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");

test("Oberfläche: Werkzeug „Geplante Aufgaben“ eingebunden, Menüeintrag, Skript im Kopf", () => {
  const tasks = pub("rmm-tasks-ui.js");
  assert.match(tasks, /RMM_TOOLS\.push\(\{ key: "aufgaben", label: "Geplante Aufgaben", group: "System", perm: "rmm\.service\.read"/);
  for (const t of ["TASK_LIST", "TASK_RUN", "TASK_ENABLE", "TASK_DELETE", "TASK_CREATE"]) assert.ok(tasks.includes(`"${t}"`), t);
  assert.match(tasks, /Ab Agent 2\.9/);
  assert.match(tasks, /stackDialog\.confirm/);
  assert.doesNotMatch(tasks, /(?<!\.)\b(?:alert|confirm|prompt)\(|onclick=/);
  const page = pub("device-page-ui.js");
  assert.match(page, /\{ key: "aufgaben", label: "Geplante Aufgaben", group: "System" \}/);
  const html = pub("index.html");
  assert.match(html, /<script src="\/rmm-tasks-ui\.js\?v=__BUILD__"><\/script>/);
  assert.ok(html.indexOf("/rmm-tools-ui.js") < html.indexOf("/rmm-tasks-ui.js"), "nach rmm-tools-ui.js");
});

test("Oberfläche: Ausführen als Benutzer, Programm starten, Registry suchen/exportieren", () => {
  const tools = pub("rmm-tools-ui.js");
  assert.match(tools, /function rmmAgentAtLeast/);
  assert.match(tools, /Angemeldeter Benutzer/);
  assert.match(tools, /"PROCESS_START"/);
  const auto = pub("rmm-automation-ui.js");
  assert.match(auto, /rmmRunAsFieldHtml\("cmd-runas"/);
  assert.match(auto, /rmmRunAsFieldHtml\("run-runas"/);
  assert.match(auto, /als angemeldeter Benutzer/);
  const access = pub("rmm-access-ui.js");
  assert.match(access, /"REG_SEARCH"/);
  assert.match(access, /\/registry\/export/);
  assert.match(access, /Exportieren \(\.reg\)/);
});

test("rmmAgentAtLeast vergleicht numerisch", () => {
  const src = pub("rmm-tools-ui.js");
  const fn = new Function(`${/function rmmAgentAtLeast[\s\S]*?\n\}/.exec(src)[0]}; return rmmAgentAtLeast;`)();
  assert.equal(fn({ agent_version: "2.9.0" }, "2.9.0"), true);
  assert.equal(fn({ agent_version: "2.10.1" }, "2.9.0"), true);
  assert.equal(fn({ agent_version: "2.8.12" }, "2.9.0"), false);
  assert.equal(fn({}, "2.9.0"), false);
});

// --- Nacharbeit Review (2026-12-08) ---------------------------------------------------------------
// Dieselben Fälle stehen in agent/Emha.Collector.Tests/ToolRulesTests.cs (RegistryAccess) — gleich halten.
test("Review Nr. 1: Sperrliste Registry — SAM, SECURITY, LSA-Geheimnisse, Agent, fremde Benutzer-Hives", () => {
  const cases = [
    ["HKLM", "SAM", "blocked"], ["HKLM", "sam\\SAM\\Domains", "blocked"], ["HKLM", "SECURITY\\Policy\\Secrets", "blocked"],
    ["HKLM", "\\SAM\\", "blocked"], ["HKLM", " SAM ", "blocked"],
    ["HKLM", "SYSTEM\\CurrentControlSet\\Control\\Lsa\\JD", "blocked"], ["HKLM", "SYSTEM\\ControlSet001\\Control\\Lsa\\Skew1", "blocked"],
    ["HKLM", "SYSTEM\\CurrentControlSet\\Control\\Lsa\\GBG", "blocked"], ["HKLM", "SYSTEM\\CurrentControlSet\\Control\\Lsa\\Data", "blocked"],
    ["HKLM", "SYSTEM\\CurrentControlSet\\Control\\Lsa\\Kerberos", "allowed"],
    ["HKLM", "SYSTEM\\CurrentControlSet\\Control\\Lsa", "ancestor"], ["HKLM", "SYSTEM", "ancestor"], ["HKLM", "", "ancestor"],
    ["HKLM", "SOFTWARE", "ancestor"], ["HKLM", "SOFTWARE\\EMHA\\Collector", "blocked"], ["HKLM", "SOFTWARE\\Mozilla", "allowed"],
    ["HKLM", "SYSTEM\\CurrentControlSet\\Services", "allowed"], ["HKLM", "SYSTEM\\Setup", "allowed"],
    ["HKU", "", "ancestor"], ["HKU", "S-1-5-21-1-2-3-1001\\Software\\SimonTatham", "blocked"], ["HKU", "S-1-12-1-5-6", "blocked"],
    ["HKU", "S-1-5-21-1-2-3-1001_Classes", "blocked"], ["HKU", ".DEFAULT\\Software", "allowed"], ["HKU", "S-1-5-18", "allowed"],
    ["HKCU", "Software", "allowed"], ["HKCR", "", "allowed"],
  ];
  for (const [hive, p, want] of cases) assert.equal(cs.registryAccess(hive, p), want, `${hive}\\${p}`);
  const T = "00000000-0000-4000-8000-000000000000";
  bad("REG_EXPORT", { transferId: T, hive: "HKLM", path: "SAM" });
  bad("REG_EXPORT", { transferId: T, hive: "HKLM", path: "SYSTEM" });            // enthält Lsa\JD …
  bad("REG_EXPORT", { transferId: T, hive: "HKU", path: "S-1-5-21-1-2-3-1001\\Software" });
  ok("REG_EXPORT", { transferId: T, hive: "HKLM", path: "SOFTWARE\\Mozilla" });
  bad("REG_SEARCH", { hive: "HKLM", path: "SECURITY", pattern: "x" });
  bad("REG_SEARCH", { hive: "HKU", pattern: "x" });                               // alle Benutzer-Hives
  ok("REG_SEARCH", { hive: "HKLM", path: "SYSTEM\\CurrentControlSet", pattern: "x" }); // Agent überspringt gesperrte Teile
  bad("REG_LIST", { hive: "HKLM", path: "SAM\\SAM" });
  ok("REG_LIST", { hive: "HKLM", path: "SYSTEM" });
  ok("REG_LIST", { hive: "HKU", path: "S-1-5-21-1-2-3-1001\\Software" });       // Ansehen bleibt (Bestand)
});

test("Review Nr. 3/4: Aufgabenpfade — relative Bestandteile, Agent-Ordner, Schutz-Aufgaben von Windows", () => {
  bad("TASK_RUN", { path: "\\EMHA\\Aufgaben\\..\\Collector Messwerte" });
  bad("TASK_RUN", { path: "\\EMHA\\Aufgaben\\.\\X" });
  bad("TASK_RUN", { path: "\\Kunde\\Backup." });
  bad("TASK_RUN", { path: "\\Kunde \\Backup" });
  bad("TASK_DELETE", { path: "\\EMHA\\Collector Inventar" });
  bad("TASK_ENABLE", { path: "\\EMHA\\Irgendwas Neues", enabled: false });       // ganz \EMHA\ geschützt
  bad("TASK_RUN", { path: "\\EmhaAgentUninstall" });
  ok("TASK_DELETE", { path: "\\EMHA\\Aufgaben\\Wartung\\Neustart" });
  bad("TASK_ENABLE", { path: "\\Microsoft\\Windows\\Windows Defender\\Windows Defender Scheduled Scan", enabled: false });
  ok("TASK_ENABLE", { path: "\\Microsoft\\Windows\\Windows Defender\\Windows Defender Scheduled Scan", enabled: true });
  ok("TASK_RUN", { path: "\\Microsoft\\Windows\\Windows Defender\\Windows Defender Scheduled Scan" });
  bad("TASK_ENABLE", { path: "\\Microsoft\\Windows\\UpdateOrchestrator\\Schedule Scan", enabled: false });
  ok("TASK_ENABLE", { path: "\\Microsoft\\Windows\\Application Experience\\ProgramDataUpdater", enabled: false });
  bad("TASK_DELETE", { path: "\\Microsoft\\Windows\\Application Experience\\ProgramDataUpdater" });
});

test("Review Nr. 13: Liste der Aufgaben zeigt „Programm inzwischen beschreibbar“", () => {
  const ui = fs.readFileSync(path.join(__dirname, "public", "rmm-tasks-ui.js"), "utf8");
  assert.match(ui, /t\.writable \? `<div class="text-xs">\$\{rmmStatusBadge\("warn", "Programm inzwischen beschreibbar"\)\} <span class="muted">\$\{escapeHtml\(t\.writable\)\}/);
  const access = fs.readFileSync(path.join(__dirname, "public", "rmm-access-ui.js"), "utf8");
  assert.match(access, /const regDeep = !\["HKLM", "HKU"\]\.includes\(hive\) \|\| parts\.filter\(\(x\) => x\.trim\(\)\)\.length >= 2;/);
});
