"use strict";
// Gerätekopf ohne rmm.view (Nachbesserung Welle J, Befund 3): neben „– Zustand nur mit RMM-Recht“ stand „Kein Kontakt (nur
// Dokumentation)“ (bzw. „Zuletzt vor 7 Stunden“ aus dem Feld der Dokumentation) – irreführend, denn ohne das Recht kennt die Seite
// den Agenten gar nicht (lib/device-detail-routes.js), das Gerät kann einen haben. Ohne Recht nennt die Statuszeile nur den Grund;
// mit Recht bleibt sie, wie sie war. device-page-ui.js ist ein klassisches Browser-Skript: hier läuft es in einem eigenen Kontext
// (Muster device-sections-rmm.test.js), dpHeadHtml wird als HTML gerendert und geprüft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "device-page-ui.js"), "utf8");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function page({ allowed = [] } = {}) {
  const win = {
    stackFormat: { dateTime: (d) => String(d), dateTimeSeconds: (d) => String(d), number: (v) => String(v) },
    stack: { appName: (slug) => slug },
  };
  const ctx = vm.createContext({ stackIcon: require("./stack-icon-stub.js"),
    window: win, console, escapeHtml: esc, pageHeadHtml: require("../public/page-head.js").pageHeadHtml,
    can: (p) => allowed.includes(p),
    meState: { canWrite: true },
    // Wie app.js: die Kontaktangabe eines Agenten bzw. eines Doku-Geräts ohne Agent.
    agentContact: () => ({ dot: "st-ok", label: "Online" }),
    deviceStatus: (d) => (d.last_seen_at ? { dot: "is-stale", label: "Zuletzt vor 7 Stunden" } : { dot: "is-never", label: "Noch nie gemeldet" }),
    moduleUrlDF: () => "#/tickets",
    setHeaderPath: () => {},
    setShellCustomer: () => {},
  });
  vm.runInContext(SOURCE, ctx, { filename: "device-page-ui.js" });
  return vm.runInContext("({ dpHeadHtml, dpHealth })", ctx);
}

const DEVICE = { id: 12, customer_id: 7, name: "PC-12", geraetetyp: "PC", os: "Windows 11 Pro", ip_adresse: "10.0.0.12", location_name: "Zentrale" };
const AGENT = { id: 5, hostname: "PC-12", agent_version: "2.7.0", status: "active", service_mode: true, general_device_id: 12 };
const TAB = { key: "ueberblick", label: "Überblick", subs: [] };
const base = { kind: "device", customerId: "7", dev: "12", key: "g12", customer: { name: "Musterbau GmbH" }, device: DEVICE, agents: [], fleet: null, maint: [], data: { alerts: [] } };
// So sieht die Seite die Person: ohne rmm.view kein Agent und kein Alarm (Server), rmm: false.
const ctxOhne = (device = DEVICE) => ({ ...base, device, agent: null, rmm: false });
const ctxMit = (device = DEVICE, agent = AGENT) => ({ ...base, device, agent, rmm: true });

const statusOf = (html) => {
  const m = html.match(/<p class="page-status">([\s\S]*?)<\/p>/);
  assert.ok(m, "Statuszeile fehlt");
  return m[1];
};
const textOf = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("ohne rmm.view: die Statuszeile nennt nur „Zustand nur mit RMM-Recht“ – kein „Kein Kontakt (nur Dokumentation)“", () => {
  const { dpHeadHtml } = page();
  const status = statusOf(dpHeadHtml(ctxOhne(), TAB, null));
  assert.match(status, /Zustand nur mit RMM-Recht/);
  assert.ok(!/Kein Kontakt|nur Dokumentation/.test(status), textOf(status));
  assert.ok(!/dp-contact/.test(status), "kein Verbindungsabschnitt");
});

test("ohne rmm.view: auch kein Kontakt aus dem Feld der Dokumentation („Zuletzt vor 7 Stunden“), kein ‚Noch nie gemeldet‘", () => {
  const { dpHeadHtml } = page();
  for (const device of [{ ...DEVICE, last_seen_at: "2026-10-02T09:00:00Z" }, { ...DEVICE, last_source: "Windows-Import" }, DEVICE]) {
    const status = statusOf(dpHeadHtml(ctxOhne(device), TAB, null));
    assert.ok(!/Zuletzt|Noch nie|Kontakt|dp-contact/.test(status), textOf(status));
  }
});

test("ohne rmm.view: Typ, Standort und IP bleiben in der Statuszeile (die Dokumentation)", () => {
  const { dpHeadHtml } = page();
  const status = textOf(statusOf(dpHeadHtml(ctxOhne(), TAB, null)));
  assert.match(status, /PC · Zentrale · 10\.0\.0\.12/);
  assert.ok(!/Agent/.test(status), "kein Agent ohne Recht");
});

test("mit rmm.view: Verbindung und Agent in der Statuszeile wie bisher", () => {
  const { dpHeadHtml } = page({ allowed: ["rmm.view"] });
  const status = statusOf(dpHeadHtml(ctxMit(), TAB, null));
  assert.ok(/dp-contact/.test(status), "Verbindungsabschnitt fehlt");
  assert.match(textOf(status), /Agent 2\.7\.0 als Dienst/);
  assert.ok(!/Zustand nur mit RMM-Recht/.test(status));
});

test("mit rmm.view und ohne Agent: „Kein Kontakt (nur Dokumentation)“ bleibt – dort stimmt es", () => {
  const { dpHeadHtml } = page({ allowed: ["rmm.view"] });
  const status = statusOf(dpHeadHtml(ctxMit(DEVICE, null), TAB, null));
  assert.match(textOf(status), /Kein Kontakt \(nur Dokumentation\)/);
});

test("mit rmm.view und ohne Agent, aber mit Kontakt aus der Dokumentation: dessen Angabe bleibt", () => {
  const { dpHeadHtml } = page({ allowed: ["rmm.view"] });
  const status = statusOf(dpHeadHtml(ctxMit({ ...DEVICE, last_seen_at: "2026-10-02T09:00:00Z" }, null), TAB, null));
  assert.match(textOf(status), /Zuletzt vor 7 Stunden/);
});
