"use strict";
// Reiter „Microsoft 365“ (public/m365-ui.js): ein Abruf, ein Kopf, zwei Abschnitte; ohne Tenant eine Erklärung statt einer leeren Seite.
// Browser-Skript ohne Exporte: läuft in einem vm-Kontext mit Attrappen für die Helfer aus app.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "public", "m365-ui.js"), "utf8");
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const element = () => ({ innerHTML: "", childElementCount: 0, querySelector: () => null, querySelectorAll: () => [] });
async function draw(answer, { right = true } = {}) {
  const calls = [];
  const applied = [];
  const ctx = vm.createContext({
    escapeHtml: esc, can: () => right, loadingTextHtml: (t) => `<p>${t}</p>`, relativeTimeDe: () => "vor 2 Stunden",
    api: async (url) => { calls.push(url); if (answer instanceof Error) throw answer; return answer; },
    window: { stackFormat: { date: String, dateTime: String }, stack: { apply: (el) => applied.push(el) } },
  });
  vm.runInContext(SRC, ctx, { filename: "m365-ui.js" });
  const el = element();
  await ctx.window.dokuM365.mount(el, 7);
  return { html: el.innerHTML, calls, applied, el };
}
const data = {
  tenants: [{ display_name: "Muster", primary_domain: "muster.example", connected: true, last_status: "ok", last_sync_at: "2026-12-23T02:00:00Z", mfa_source: "ok" }],
  runs: [], canManage: true, configured: true, summary: { members: 2, mfaRegistered: 1, mfaMissing: 1 },
  users: [{ display_name: "Anna", upn: "anna@muster.example", account_enabled: true, licenses: ["Business Premium"], mfa_state: "registered" }],
  subscriptions: [{ friendly_name: "Business Premium", sku_part_number: "SPB", enabled_units: 5, consumed_units: 4, capability_status: "Enabled" }],
  suggestions: [{ id: 1, kind: "benutzer_neu", title: "Neuer Benutzer: Lea", detail: "" }, { id: 2, kind: "lizenz_neu", title: "Neue Lizenz: X", detail: "" }],
};

test("ein Abruf und ein Kopf für Benutzer und Lizenzen, Vorschläge in ihrem Abschnitt", async () => {
  const r = await draw(data);
  assert.deepEqual(r.calls, ["/api/customers/7/m365"]);
  assert.equal((r.html.match(/data-m365-sync/g) || []).length, 1, "„Jetzt abgleichen“ steht einmal da");
  const [users, licenses] = r.html.split('id="m365-lic-h"');
  assert.match(users, /id="m365-users-h">Benutzer</);
  assert.ok(users.includes("Neuer Benutzer: Lea") && !users.includes("Neue Lizenz: X"));
  assert.ok(licenses.includes("Neue Lizenz: X") && licenses.includes("Business Premium"));
});

test("ohne Tenant: was hier stünde; der Knopf in die Einstellungen nur mit Recht", async () => {
  const mit = await draw({ tenants: [] });
  assert.match(text(mit.html), /Microsoft 365 ist nicht verbunden .* In den Einstellungen verbinden/);
  assert.equal(mit.applied.length, 1, "data-link wird aufgelöst");
  const ohne = await draw({ tenants: [] }, { right: false });
  assert.doesNotMatch(ohne.html, /data-link/);
  assert.match(text(ohne.html), /Verbinden kann es ein Administrator/);
});

test("Fehler beim Laden steht im Reiter; Aktionen zeichnen den Reiter neu, nicht die Seite", async () => {
  assert.match(text((await draw(new Error("Zeitüberschreitung"))).html), /konnte nicht geladen werden Zeitüberschreitung/);
  // renderItDoku ohne Abschnitt zeigte nach „Übernehmen“ den Reiter Netzwerk (2026-12-23).
  assert.doesNotMatch(SRC, /renderItDoku\(/);
});
