"use strict";
// Geräteseite ohne rmm.view (Nachbesserung Welle H, Hinweis 8): Messwerte (Prozessor, Speicher, Laufwerke),
// Defender/Firewall/BitLocker, offene Alarme und Befehls-Aktivitäten gibt es nur mit dem Recht. Der Server
// liefert sie sonst nicht (lib/device-detail-routes.js); die Seite blendet die Abschnitte aus – und zeigt nie
// ein „✓ Keine offenen Alarme“ oder „Noch keine Messwerte“, das nur das fehlende Recht verdeckt.
// device-page-ui.js ist ein klassisches Browser-Skript: hier läuft es in einem eigenen Kontext mit
// Attrappen für die Globalen aus app.js, die Abschnitte werden als HTML gerendert und geprüft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const P = require("../public/device-page-ui.js");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "device-page-ui.js"), "utf8");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Browser-Kontext: allowed = Rechte der Person, calls = Aufrufe von api() (Adresse), responses = Antworten je Adresse.
function page({ allowed = [], responses = {} } = {}) {
  const calls = [];
  const win = {
    stackFormat: { dateTime: (d) => `Stand ${d}`, dateTimeSeconds: (d) => `Stand ${d}`, number: (v) => String(v).replace(".", ",") },
  };
  const ctx = vm.createContext({
    window: win, console, escapeHtml: esc,
    can: (p) => allowed.includes(p),
    agentContact: () => ({ dot: "is-stale", label: "Offline seit 6 Tagen" }),
    deviceStatus: (d) => (d.last_seen_at ? { dot: "is-stale", label: "Zuletzt vor 3 Stunden" } : { dot: "is-never", label: "Noch nie gemeldet" }),
    uptimeText: (s) => `${Math.round(s / 3600)} h`,
    alertRowHtml: (a) => `<li class="alert-row">${esc(a.title)}</li>`,
    loadingTextHtml: (t) => `<span class="loading">${esc(t)}</span>`,
    // Der Feed der Aktivitäten (rmm-overview-ui.js) gehört zu rmm.view; hier nur als Platzhalter-Funktion da.
    renderDeviceActivityCard: () => {},
    api: async (url) => {
      calls.push(url);
      for (const [pattern, value] of Object.entries(responses)) if (new RegExp(pattern).test(url)) return value;
      return null;
    },
  });
  vm.runInContext(SOURCE, ctx, { filename: "device-page-ui.js" });
  const fns = vm.runInContext("({ dpCaps, dpPerfColHtml, dpInfoCardHtml, dpAlarmsCardHtml, dpActivityCardHtml, dpLoadDevice, dpFeedHtml, dpHealth, dpRenderDetail })", ctx);
  return { ...fns, calls, win };
}

const DEVICE = { id: 12, customer_id: 7, name: "PC-12", geraetetyp: "PC", os: "Windows 11 Pro", ip_adresse: "10.0.0.12", mac_adresse: "8C:16:45:0A:00:66", location_name: "Zentrale", bemerkungen: "Hinter dem Tresen" };
const AGENT = { id: 5, hostname: "PC-12", agent_version: "2.7.0", status: "active", service_mode: true, general_device_id: 12 };
const METRICS = {
  collected_at: "2026-09-26T17:37:00Z", cpu_percent: 7, mem_percent: 56, mem_total_gb: 16, uptime_seconds: 3600 * 24 * 6, logged_on_user: "DEMO\\pc-vogel",
  disks: [{ drive: "C:", totalGb: 476, freeGb: 201 }], defender_ok: true, firewall_ok: true, bitlocker: "On", pending_reboot: true,
};
const ALERTS = [{ id: 1, title: "Neustart ausstehend", severity: "warning", status: "open" }];
const DOKU_ROW = { action: "updated", detail: "Standort gesetzt: Zentrale", actor: "tech", created_at: "2026-10-02T08:00:00Z", entity_type: "general_device" };
const CMD_ROW = { action: "command-created", detail: "RUN_POWERSHELL Get-Service", actor: "tech", created_at: "2026-10-02T09:00:00Z", entity_type: "rmm_commands" };

const INVENTORY = { received_at: "2026-10-01T10:00:00Z", collector_version: "2.7.0", server: { manufacturer: "Lenovo", model: "ThinkCentre M70q", ipAddresses: ["10.0.0.99"], domain: "corp.example" }, n_vms: 0 };
const SUGGESTION = { id: 3, general_device_id: 12, agent_id: 5, field: "os", old_value: "Windows 10", new_value: "Windows 11 Pro", status: "pending" };

// So antwortet der Server: mit rmm.view alles, ohne nur die Dokumentation und die Vorschläge zur Datenpflege
// (lib/device-detail-routes.js; seit dem Review Welle I auch ohne Agent im Kopf und ohne Live-Inventar).
const serverData = (rmm) => ({
  device: DEVICE, relations: [], tags: [], suggestions: [SUGGESTION], documents: [], liveInventory: rmm ? INVENTORY : null, canViewSecrets: false,
  agent: rmm ? AGENT : null, metrics: rmm ? METRICS : null, alerts: rmm ? ALERTS : [], audit: rmm ? [CMD_ROW, DOKU_ROW] : [DOKU_ROW],
});
const ctxOf = (rmm) => ({ kind: "device", customerId: "7", dev: "12", customer: { name: "Musterbau GmbH" }, device: DEVICE, agent: rmm ? AGENT : null, agents: rmm ? [AGENT] : [], fleet: null, rmm, data: serverData(rmm) });

test("Reiter ohne rmm.view: kein Reiter Alarme, keine Laufwerke unter Details; mit dem Recht alles wie bisher", () => {
  const keys = (list) => list.map((x) => x.key);
  const no = { device: true, agent: true, rmm: false, software: false, hyperv: false, tools: [], alerts: 0 };
  assert.deepEqual(keys(P.tabsFor(no)), ["ueberblick", "details", "aktivitaeten", "doku", "einstellungen"]);
  assert.deepEqual(keys(P.tabsFor(no).find((t) => t.key === "details").subs), ["netzwerk", "hardware"]);
  const yes = { ...no, rmm: true, alerts: 2 };
  assert.deepEqual(keys(P.tabsFor(yes)), ["ueberblick", "details", "patching", "alarme", "aktivitaeten", "doku", "einstellungen"]);
  assert.equal(P.tabsFor(yes).find((t) => t.key === "alarme").count, 2);
  assert.ok(keys(P.tabsFor(yes).find((t) => t.key === "details").subs).includes("laufwerke"));
  // Ein Lesezeichen auf den Reiter Alarme oder die Laufwerke landet ohne Recht im Überblick bzw. im ersten Unterpunkt.
  assert.equal(P.resolve("alarme", "", no).tab, "ueberblick");
  assert.equal(P.resolve("alarme", "", no).valid, false);
  assert.equal(P.resolve("details", "laufwerke", no).sub, "netzwerk");
  // Agent ohne Doku-Gerät kennt nur, wer RMM sehen darf – dort bleiben die Laufwerke.
  assert.ok(keys(P.tabsFor({ device: false, agent: true, rmm: true, software: true, hyperv: false, tools: [], alerts: 0 }).find((t) => t.key === "details").subs).includes("laufwerke"));
});

test("ohne rmm.view: die linke Spalte zeigt keine Messwerte – nur das Netzwerk aus der Dokumentation, kein „Noch keine Messwerte“", () => {
  const { dpPerfColHtml } = page({ allowed: [] });
  const html = dpPerfColHtml(ctxOf(false));
  assert.match(html, /<h2>Netzwerk<\/h2>/);
  assert.match(html, /10\.0\.0\.12/);
  // Seit dem Review Welle I kommt ohne Recht auch kein Agent: trotzdem nie die Karte „Kein Agent – nur dokumentiert“.
  for (const word of ["Prozessor", "Arbeitsspeicher", "Laufwerke", "SMART", "Noch keine Messwerte", "Verlauf mit Zeitraum", "Kein Agent", "nur dokumentiert", "Agent installieren"]) {
    assert.ok(!html.includes(word), `ohne Recht sichtbar: ${word}`);
  }
});

test("mit rmm.view: Prozessor, Arbeitsspeicher, Laufwerke und Netzwerk wie bisher", () => {
  const { dpPerfColHtml } = page({ allowed: ["rmm.view"] });
  const html = dpPerfColHtml(ctxOf(true));
  for (const word of ["<h2>Prozessor</h2>", "<h2>Arbeitsspeicher</h2>", "<h2>Laufwerke</h2>", "<h2>Netzwerk</h2>", "Verlauf mit Zeitraum"]) {
    assert.ok(html.includes(word), `mit Recht fehlt: ${word}`);
  }
  assert.match(html, /<b>7 %<\/b>/);
  assert.match(html, /<b>56 %<\/b>/);
});

test("ohne rmm.view: in den Informationen kein Defender, keine Firewall, kein BitLocker, kein angemeldeter Benutzer – die Dokumentation bleibt", () => {
  const { dpInfoCardHtml } = page({ allowed: [] });
  const html = dpInfoCardHtml(ctxOf(false));
  for (const word of ["Sicherheit und Patching", "Virenschutz", "Defender", "Firewall", "BitLocker", "Neustart erforderlich", "Angemeldet", "pc-vogel", "Laufzeit", "Windows-Updates offen"]) {
    assert.ok(!html.includes(word), `ohne Recht sichtbar: ${word}`);
  }
  for (const word of ["Informationen zum Gerät", "Windows 11 Pro", "10.0.0.12", "8C:16:45:0A:00:66", "Aus der Dokumentation", "Hinter dem Tresen"]) {
    assert.ok(html.includes(word), `Dokumentation fehlt: ${word}`);
  }
});

test("mit rmm.view: Sicherheit und Patching mit Defender, Firewall, BitLocker und Neustart wie bisher", () => {
  const { dpInfoCardHtml } = page({ allowed: ["rmm.view"] });
  const html = dpInfoCardHtml(ctxOf(true));
  for (const word of ["Sicherheit und Patching", "Defender aktiv", "Firewall", "BitLocker", "Neustart erforderlich", "Angemeldet", "DEMO\\pc-vogel", "Laufzeit"]) {
    assert.ok(html.includes(word), `mit Recht fehlt: ${word}`);
  }
});

test("ohne rmm.view: keine Karte „Offene Alarme“ – auch kein grünes „Keine offenen Alarme“, das nur das Recht verdeckt", () => {
  const { dpAlarmsCardHtml } = page({ allowed: [] });
  assert.equal(dpAlarmsCardHtml(ctxOf(false)), "");
  // Selbst wenn ein Server die Alarme noch mitschickte: ohne Recht keine Karte.
  assert.equal(dpAlarmsCardHtml({ ...ctxOf(false), data: serverData(true) }), "");
});

test("mit rmm.view: Karte „Offene Alarme“ mit der Zahl, ohne Alarme das grüne „Keine offenen Alarme“", () => {
  const { dpAlarmsCardHtml } = page({ allowed: ["rmm.view"] });
  const html = dpAlarmsCardHtml(ctxOf(true));
  assert.match(html, /<h2>Offene Alarme<\/h2>/);
  assert.match(html, /Neustart ausstehend/);
  assert.match(html, /1 · <a href="#\/kunden\/7\/geraete\/12\/alarme">alle<\/a>/);
  const none = dpAlarmsCardHtml({ ...ctxOf(true), data: { ...serverData(true), alerts: [] } });
  assert.match(none, /✓<\/span> Keine offenen Alarme/);
});

test("Aktivitäten: ohne rmm.view der Verlauf der Dokumentation (ohne Befehle), mit dem Recht der Feed des RMM", () => {
  const no = page({ allowed: [] }).dpActivityCardHtml(ctxOf(false));
  assert.match(no, /Standort gesetzt: Zentrale/);
  assert.ok(!/Befehl|Get-Service|command-created/.test(no), "ohne Recht ein Befehl im Verlauf");
  assert.ok(!no.includes('id="dp-activity-card"'));
  const yes = page({ allowed: ["rmm.view"] }).dpActivityCardHtml(ctxOf(true));
  assert.ok(yes.includes('id="dp-activity-card"'), "Feed des RMM speist die Karte");
});

test("Laden ohne rmm.view: keine RMM-Abrufe, und Messwerte/Alarme/Agent/Inventar aus einer Antwort werden nicht übernommen", async () => {
  // Ein Server, der noch alles mitschickt (älterer Stand): die Seite übernimmt Messwerte, Alarme, den Agenten im Kopf und
  // das Live-Inventar ohne Recht nie (Review Welle I für Agent und Inventar); die Vorschläge zur Datenpflege bleiben.
  const responses = { "/api/general-devices/12/detail": serverData(true), "/api/customers/7$": { customer: { name: "Musterbau GmbH" } } };
  const p = page({ allowed: [], responses });
  const ctx = await p.dpLoadDevice("7", "12", 0);
  assert.equal(ctx.rmm, false);
  assert.equal(ctx.data.metrics, null);
  assert.equal(ctx.data.alerts.length, 0);
  assert.equal(p.dpCaps(ctx).alerts, 0, "keine Zahl am Reiter");
  assert.deepEqual(p.calls.filter((u) => /agents|fleet|quick-actions|incident|maintenance/.test(u)), [], "RMM-Abrufe ohne Recht");
  assert.equal(ctx.device.name, "PC-12", "Doku-Felder bleiben");
  assert.equal(ctx.agent, null, "kein Agent im Kopf ohne Recht");
  assert.equal(ctx.data.agent, null);
  assert.equal(ctx.data.liveInventory, null, "kein Live-Inventar ohne Recht");
  assert.equal(ctx.data.suggestions.length, 1, "Vorschläge zur Datenpflege bleiben");
  assert.equal(p.dpCaps(ctx).agent, false);
  assert.equal(p.dpCaps(ctx).hyperv, false);
  // Mit dem Recht bleibt alles wie geliefert.
  const q = page({ allowed: ["rmm.view"], responses });
  const full = await q.dpLoadDevice("7", "12", 0);
  assert.equal(full.rmm, true);
  assert.equal(full.data.metrics.cpu_percent, 7);
  assert.equal(full.data.alerts.length, 1);
  assert.equal(q.dpCaps(full).alerts, 1);
  assert.equal(full.agent.agent_version, "2.7.0");
  assert.equal(full.data.liveInventory.collector_version, "2.7.0");
});

// Review Welle I (Entscheidung der Hauptsitzung): Agent im Gerätekopf und Live-Inventar nur mit rmm.view.
test("Kopf ohne rmm.view: kein „ohne Agent“, kein Zustand des Agenten – neutral mit Grund; mit dem Recht wie bisher", () => {
  const no = page({ allowed: [] }).dpHealth(ctxOf(false));
  assert.equal(no.st, "st-none");
  assert.equal(no.sign, "–", "Zeichen statt nur Farbe");
  assert.equal(no.word, "Zustand nur mit RMM-Recht");
  assert.notEqual(no.word, "ohne Agent", "das fehlende Recht ist kein fehlender Agent");
  // Selbst wenn eine Seite den Agenten noch hätte: ohne Recht kein Zustand aus ihm.
  assert.equal(page({ allowed: [] }).dpHealth({ ...ctxOf(false), agent: AGENT }).word, "Zustand nur mit RMM-Recht");
  const yes = page({ allowed: ["rmm.view"] }).dpHealth(ctxOf(true));
  assert.equal(yes.word, "Alarm offen", "mit Recht: Zustand aus Alarmen und Kontakt des Agenten");
  assert.equal(page({ allowed: ["rmm.view"] }).dpHealth({ ...ctxOf(true), data: { ...serverData(true), alerts: [] } }).word, "Kontakt unregelmäßig");
  // Mit Recht und ohne Agent bleibt die ehrliche Aussage „ohne Agent“.
  assert.equal(page({ allowed: ["rmm.view"] }).dpHealth({ ...ctxOf(true), agent: null }).word, "ohne Agent");
});

test("Details › Hardware ohne rmm.view: kein Live-Inventar und kein Platzhalter „dieses Gerät hat keinen“; mit dem Recht das Inventar", () => {
  const el = { innerHTML: "", querySelector: () => null };
  page({ allowed: [] }).dpRenderDetail(ctxOf(false), "hardware", el);
  assert.match(el.innerHTML, /Identität/, "die Identität aus der Dokumentation bleibt");
  for (const word of ["Live-Inventar", "Kommt vom Agenten", "hat keinen", "Vollinventar", "Lenovo", "ThinkCentre"]) {
    assert.ok(!el.innerHTML.includes(word), `ohne Recht sichtbar: ${word}`);
  }
  const yes = { innerHTML: "", querySelector: () => null };
  page({ allowed: ["rmm.view"] }).dpRenderDetail({ ...ctxOf(true), data: { ...serverData(true), liveInventory: null } }, "hardware", yes);
  assert.match(yes.innerHTML, /Live-Inventar/, "mit Recht: Platzhalter, solange der Agent kein Vollinventar geschickt hat");
  assert.match(yes.innerHTML, /noch kein Vollinventar/);
});

test("Informationen ohne rmm.view: keine Agent-Zeile (Version, Kontakt); die begründete Ausnahme aus der Dokumentation bleibt", () => {
  const html = page({ allowed: [] }).dpInfoCardHtml(ctxOf(false));
  for (const word of ["2.7.0", "als Dienst", "geplante Aufgabe", "Offline seit 6 Tagen"]) {
    assert.ok(!html.includes(word), `ohne Recht sichtbar: ${word}`);
  }
  const exempt = page({ allowed: [] }).dpInfoCardHtml({ ...ctxOf(false), device: { ...DEVICE, rmm_exempt: true, rmm_exempt_reason: "Kassensystem" } });
  assert.match(exempt, /bewusst ohne Agent — Kassensystem/, "Dokumentation: Gerät ist begründet ohne Agent");
  const yes = page({ allowed: ["rmm.view"] }).dpInfoCardHtml(ctxOf(true));
  assert.match(yes, /2\.7\.0 · als Dienst · Offline seit 6 Tagen/);
});
