// Automatik-Regeln (Paket P5), Oberfläche ohne Browser: Liste mit Wörtern statt nur Farbe,
// Notaus-Hinweis, Verlauf je Lauf mit Grund und Befehlslink, Bedingungs- und Aktionszeilen
// (▲▼, Geheimes maskiert mit Auge und Kopieren), Rumpf an den Server ohne Geheimnis in params.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "public", "rmm-automation-rules-ui.js"), "utf8");
const R = require("./lib/automation-rules");
const { withPageHead, loadAdminHead } = require("./test/head-env");

function sandbox({ responses = {} } = {}) {
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const view = { innerHTML: "", querySelectorAll: () => [], querySelector: () => null };
  const ctx = {
    escapeHtml, console, URLSearchParams,
    rmmStatusBadge: (kind, text) => `<span class="badge ${kind}">${{ ok: "✓", warn: "!", danger: "✕", info: "–" }[kind]} ${escapeHtml(text)}</span>`,
    loadingHtml: () => "lädt",
    can: (p) => p !== "rmm.mass.unlimited",
    fmtTime: (t) => `T(${t})`,
    setHeaderPath: () => {},
    scriptArgsFieldsHtml: (params, prefix) => params.map((p) => `<input id="${prefix}-${p.name}" data-arg="${p.name}"${p.type === "secret" ? ' type="password"' : ""}>`).join(""),
    collectArgs: () => ({}),
    EYE_ICON: "<svg data-eye></svg>", COPY_ICON: "<svg data-copy></svg>", stackIcon: require("./test/stack-icon-stub.js"),
    document: { getElementById: (id) => (id === "view" ? view : null) },
    window: {},
    api: async (url) => {
      for (const [k, v] of Object.entries(responses)) if (url.startsWith(k)) return v;
      return { items: [], customers: [] };
    },
  };
  withPageHead(ctx);
  vm.createContext(ctx);
  loadAdminHead(ctx);
  vm.runInContext(SRC, ctx);
  ctx.view = view;
  return ctx;
}

const meta = () => ({ ...R.publicMeta(), templates: [], flagHint: "" });

test("Liste: Auslöser und Aktionen als Wörter, Stand mit Zeichen und Wort, Läufe/Fehler 24 h, Notaus-Hinweis", async () => {
  const items = [
    { id: 1, name: "Druckdienst", customer_id: 3, customer_name: "Musterbau", enabled: true, conditions: [{}], triggerLabel: "Alarm ausgelöst",
      actionsText: "Dienst starten → Ticket anlegen (bei Fehler)", last_id: 9, last_status: "failed", last_started_at: "x", runs_24h: 4, failed_24h: 1, skipped_24h: 2 },
    { id: 2, name: "Aus", customer_id: null, customer_name: null, enabled: false, conditions: [], triggerLabel: "Gerät offline", actionsText: "Ticket anlegen",
      last_id: null, runs_24h: 0, failed_24h: 0, skipped_24h: 0 },
  ];
  const ui = sandbox({ responses: { "/api/rmm/automation/rules": { items, flagHint: "Die Notaus-Stufe „Skripte und Automatik“ ist aktiv" }, "/api/rmm/automation/meta": meta() } });
  await ui.renderRmmAutomation();
  const html = ui.view.innerHTML;
  assert.match(html, /<h1[^>]*>Automatik<\/h1>/);
  assert.match(html, /class="view-header page-head"/);
  assert.match(html, /<nav class="page-crumbs"[^>]*><a href="#\/rmm">RMM<\/a>[^]*<a href="#\/rmm\/konfiguration">RMM-Einstellungen<\/a>[^]*<span aria-current="page">Automatik<\/span>/);
  assert.match(html, /Alarm ausgelöst/);
  assert.match(html, /Dienst starten → Ticket anlegen \(bei Fehler\)/);
  assert.match(html, /✓ aktiv/);
  assert.match(html, /– aus/);
  assert.match(html, /✕ fehlgeschlagen/);
  assert.match(html, /Läufe 24 h/);
  assert.match(html, /Fehler 24 h/);
  assert.match(html, /2 übersprungen/);
  assert.match(html, /alle Kunden/);
  assert.match(html, /aria-hidden="true">!<\/span> Die Notaus-Stufe/);
  assert.match(html, /href="#\/rmm\/automatik\/1"/);
  assert.match(html, /class="row-link"/);
  assert.match(html, /Aus Vorlage/);
});

test("Liste leer: Leerzustand mit Vorlagen-Knopf", async () => {
  const ui = sandbox({ responses: { "/api/rmm/automation/rules": { items: [], flagHint: "" }, "/api/rmm/automation/meta": meta() } });
  await ui.renderRmmAutomation();
  assert.match(ui.view.innerHTML, /class="empty-state"/);
  assert.match(ui.view.innerHTML, /Noch keine Regel/);
});

test("Verlauf: Schritte mit Zeichen und Wort, Grund, Link zum Befehl und Joblauf", () => {
  const ui = sandbox();
  const html = ui.amStepsHtml({ customer_id: 3, general_device_id: 41, steps: [
    { label: "Dienst starten (Spooler)", status: "failed", commandId: 77, error: "Befehl fehlgeschlagen" },
    { label: "Job starten", status: "running", jobRunId: 5 },
    { label: "Ticket anlegen", status: "success", ticket: "T-1042" },
    { label: "Webhook aufrufen", status: "skipped", error: "Demo-Kunde: nichts nach außen." },
  ] });
  assert.match(html, /✕ fehlgeschlagen/);
  assert.match(html, /href="#\/kunden\/3\/geraete\/41\/aktivitaeten">Befehl in den Aktivitäten/);
  assert.match(html, /href="#\/rmm\/jobs\/lauf\/5"/);
  assert.match(html, /Ticket T-1042/);
  assert.match(html, /! übersprungen/);
  assert.match(html, /Demo-Kunde/);
});

test("Bedingungszeilen: Felder je Auslöser, Operatoren je Feldart, Gruppe als Auswahl", () => {
  const ui = sandbox();
  const m = meta();
  const html = ui.amConditionsHtml({ meta: m, event: "device.health_dropped", customerId: "3", groups: [{ id: 11, name: "Server", customer_id: null }, { id: 12, name: "Fremd", customer_id: 9 }],
    conditions: [{ field: "health.score", op: "less_than", value: "40" }, { field: "device.group", op: "equals", value: "11" }] });
  assert.match(html, /Gesundheitsscore/);
  assert.ok(!html.includes("Check-Art"), "Felder fremder Auslöser fehlen");
  assert.match(html, /<option value="less_than" selected>kleiner als/);
  assert.match(html, /<option value="11" selected>Server/);
  assert.ok(!html.includes("Fremd"), "Gruppen anderer Kunden fehlen");
  assert.match(ui.amConditionsHtml({ meta: m, event: "device.offline", conditions: [], groups: [] }), /Keine Bedingung/);
});

test("Aktionszeilen: ▲▼ in Reihenfolge, erste ohne „Wann“, Geheimes maskiert mit Auge und Kopieren", () => {
  const ui = sandbox();
  ui.amState = { scripts: [], jobs: [], notify: [{ id: 4, name: "Bereitschaft", channel: "email", customer_id: null }], groups: [] };
  vm.runInContext("amState = this.amState;", ui);
  const html = ui.amActionsHtml({ meta: meta(), customerId: null, actions: [
    { kind: "restart_service", params: { service: "", mode: "start" } },
    { kind: "webhook", params: { host: "hooks.example.org" }, storedSecrets: ["url"] },
    { kind: "notify", params: { channel: "teams" }, onlyIf: "previous_failed" },
  ] });
  assert.match(html, /data-am-up="0" disabled aria-label="Aktion 1 nach oben"/);
  assert.match(html, /data-am-down="2" disabled aria-label="Aktion 3 nach unten"/);
  assert.match(html, /▲/);
  assert.match(html, /▼/);
  assert.match(html, /id="am-a0-if" data-am-if disabled/);
  assert.match(html, /type="password"[^>]*data-secret="url"/);
  assert.match(html, /pw-reveal-btn/);
  assert.match(html, /pw-copy-btn/);
  assert.match(html, /gespeichert, leer lassen zum Behalten/);
  assert.match(html, /placeholder="z\. B\. Spooler"[^>]*aria-describedby="[^"]*svc-hint"/);
  assert.match(html, /Leer lassen bei einem Alarm „Dienst läuft“/);
  assert.match(html, /<option value="ch:teams" selected>Microsoft Teams/);
  assert.match(html, /Bereitschaft \(E-Mail\)/);
});

test("Skript-Aktion: nur Bibliotheksversionen des Kunden oder globale", () => {
  const ui = sandbox();
  ui.amState = { scripts: [
    { version_id: 5, name: "Temp aufräumen", version: 2, customer_id: null, parameters: [] },
    { version_id: 6, name: "Kundeneigen", version: 1, customer_id: 9, customer_name: "Fremd", parameters: [] },
  ], jobs: [], notify: [], groups: [] };
  vm.runInContext("amState = this.amState;", ui);
  const html = ui.amActionParamsHtml({ kind: "run_script", params: { scriptVersionId: 5 } }, 0, "3");
  assert.match(html, /<option value="5" selected>Temp aufräumen v2/);
  assert.ok(!html.includes("Kundeneigen"));
  assert.match(html, /kein Freitext/);
});

test("Rumpf an den Server: Schlüssel, Reihenfolge, Grenzen; Geheimes nur in secrets", () => {
  const ui = sandbox();
  const body = ui.amBody({
    name: "R", description: "", customerId: "3", enabled: true, event: "alarm.raised",
    conditions: [{ field: "alarm.check_type", op: "equals", value: "service_running" }],
    actions: [{ key: "abcdef123456", kind: "webhook", onlyIf: "always", params: {}, secrets: { url: "https://x.example/geheim" } }],
    cooldownMinutes: 30, maxPerHour: 10, runInMaintenance: true, stopOnError: false,
  });
  assert.equal(JSON.stringify(body.trigger), JSON.stringify({ event: "alarm.raised" }));
  assert.equal(body.actions[0].key, "abcdef123456");
  assert.equal(body.actions[0].secrets.url, "https://x.example/geheim");
  assert.ok(!JSON.stringify(body.actions[0].params).includes("geheim"));
  assert.equal(body.cooldownMinutes, 30);
  assert.equal(body.runInMaintenance, true);
  // Der Server akzeptiert genau diese Form.
  const v = R.validateRule(JSON.parse(JSON.stringify(body)), { newKey: () => "zzzzzz000000" });
  assert.ok(v.value, v.error);
});

// Paket rp-automatik: Bedenkzeit als eigener Stand, Schritt „wird ausgeführt“, Hinweis 202, Schleifenschutz im Dialog.
test("Stand: Regel in der Bedenkzeit mit Zeichen und Wort (läuft noch nicht), Schritt „sending“ als Wort, Notaus-Text", async () => {
  const items = [
    { id: 4, name: "Neustart-Skript", customer_id: 3, customer_name: "Musterbau", enabled: true, hold_id: 12, hold_until: "2026-10-05T10:42:00Z",
      conditions: [], triggerLabel: "Alarm ausgelöst", actionsText: "Skript ausführen", last_id: null, runs_24h: 0, failed_24h: 0, skipped_24h: 0 },
  ];
  const ui = sandbox({ responses: { "/api/rmm/automation/rules": { items, flagHint: "" }, "/api/rmm/automation/meta": meta() } });
  await ui.renderRmmAutomation();
  const html = ui.view.innerHTML;
  assert.match(html, /! Bedenkzeit bis T\(2026-10-05T10:42:00Z\)/);
  assert.doesNotMatch(html, /✓ aktiv/, "gehaltene Regel ist nicht „aktiv“");
  assert.match(html, /beim Notaus nur\s+noch Regeln ohne Geräte-Aktion/);
  assert.match(ui.amStepsHtml({ steps: [{ status: "sending", label: "Skript ausführen" }] }), /! wird ausgeführt/);
  const notices = [];
  ui.rmmHoldNotice = (r) => notices.push(r.message);
  ui.amHeld({ held: true, message: "Bedenkzeit: wird um 10:42 Uhr ausgeführt" });
  ui.amHeld({ ok: true });
  assert.deepEqual(notices, ["Bedenkzeit: wird um 10:42 Uhr ausgeführt"]);
});

test("Schleifenschutz im Dialog wie der Server: Neustart/offline/online mit Skript oder Job", () => {
  const ui = sandbox();
  const m = R.publicMeta();
  assert.equal(m.loop.cooldownMin, 1440);
  assert.equal(ui.amLoopRisk(m, "device.rebooted", [{ kind: "run_script" }]), true);
  assert.equal(ui.amLoopRisk(m, "device.online", [{ kind: "create_ticket" }, { kind: "run_job" }]), true);
  assert.equal(ui.amLoopRisk(m, "device.rebooted", [{ kind: "restart_service" }]), false, "Dienst neu starten startet das Gerät nicht neu");
  assert.equal(ui.amLoopRisk(m, "alarm.raised", [{ kind: "run_script" }]), false);
  for (const [event, actions] of [["device.rebooted", [{ kind: "run_script" }]], ["device.offline", [{ kind: "run_job" }]], ["alarm.raised", [{ kind: "run_script" }]], ["device.rebooted", [{ kind: "create_ticket" }]]]) {
    assert.equal(ui.amLoopRisk(m, event, actions), R.loopRisk({ trigger: { event }, actions }), `${event} gleich wie der Server`);
  }
});
