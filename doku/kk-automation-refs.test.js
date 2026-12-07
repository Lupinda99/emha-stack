// Nachzug Welle 4 (Review doku Nr. 6, Auftrag A4): run_job.jobId und notify.ruleId einer
// Automatik-Regel werden im Kreis des Aufrufers geladen. Fremd = unbekannt (gleiche 404, gleicher
// Text), und zwar VOR der Rechteprüfung, die sonst Schritte/Rechte eines fremden Jobs nennen würde.
// Gilt für Anlegen und Ändern. Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA), enforce: () => "on", onDeny: () => {},
});

// Jobs: 5 = Kunde 1, 6 = Kunde 2 (PowerShell-Schritt), 7 = global. Benachrichtigungsregeln: 8 = Kunde 2, 9 = Kunde 1.
const JOBS = { 5: { id: 5, customer_id: 1, steps: [] }, 6: { id: 6, customer_id: 2, steps: [{ type: "RUN_POWERSHELL" }] }, 7: { id: 7, customer_id: null, steps: [] } };
const NRULES = { 8: { id: 8, customer_id: 2 }, 9: { id: 9, customer_id: 1 } };
const SCRIPT_VERSIONS = {
  11: { id: 11, customer_id: 2, script_customer_id: 2, language: "powershell", sha256: "a".repeat(64), params: [{ name: "geheim", secret: true, required: true }] },
  12: { id: 12, customer_id: null, script_customer_id: null, language: "powershell", sha256: "b".repeat(64), params: [] },
};
function scoped(table, sql, id) {
  const row = table[id];
  if (!row) return [];
  // Ohne Kreis-Baustein (alte Abfrage): jede Zeile. Mit sqlOrGlobal: global oder im Kreis.
  const m = /customer_id IN \(([^)]*)\)/.exec(sql);
  const orNull = /customer_id IS NULL/.test(sql);
  if (!m && !orNull) return [row];
  const ids = m ? m[1].split(",").map(Number) : [];
  return (orNull && row.customer_id == null) || ids.includes(row.customer_id) ? [row] : [];
}
const pool = {
  query: async (sql, p) => {
    if (/FROM rmm_jobs/.test(sql)) { const rows = scoped(JOBS, sql, p[0]); return { rows, rowCount: rows.length }; }
    if (/FROM rmm_notification_rules/.test(sql)) { const rows = scoped(NRULES, sql, p[0]); return { rows, rowCount: rows.length }; }
    // Skriptversionen (Nachzug 2, N4): 11 = Skript von Kunde 2, 12 = globales Skript (Kreis über s.customer_id).
    if (/FROM rmm_script_versions/.test(sql)) { const rows = scoped(SCRIPT_VERSIONS, sql, p[0]); return { rows, rowCount: rows.length }; }
    if (/FROM customers WHERE id/.test(sql)) return { rows: [{ "?column?": 1 }], rowCount: 1 };
    if (/INSERT INTO rmm_automation_rules|UPDATE rmm_automation_rules/.test(sql)) return { rows: [{ id: 3, customer_id: 1, name: "R" }], rowCount: 1 };
    if (/FROM rmm_automation_rules/.test(sql)) return { rows: [{ id: 3, customer_id: 1, actions: [], secret_args: "", enabled: false }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  },
};
const handlers = {};
const app = {
  get() {}, delete() {},
  post: (p, fn) => { handlers[`POST ${p}`] = fn; },
  put: (p, fn) => { handlers[`PUT ${p}`] = fn; },
};
// Recht rmm.script.run fehlt: die Rechteprüfung würde den Schritt des fremden Jobs nennen.
require("./rmm/automation-routes").register(app, {
  pool, requirePermission: () => true, hasPermission: (req, perm) => perm !== "rmm.script.run", logAudit: async () => {}, currentUser: () => "tech",
});

async function call(key, body, params = {}) {
  const req = { body, params, scope: await scopes.forUser(kit.ACCOUNTS.nurA.username, [], undefined), header: () => "" };
  let status = 200, out;
  await handlers[key](req, { status(s) { status = s; return this; }, json(b) { out = b; return this; } });
  return { status, body: out };
}
const rule = (action) => ({ name: "R", customerId: 1, enabled: false, trigger: { event: "alarm.raised" }, conditions: [], actions: [action] });

for (const key of ["POST /api/rmm/automation/rules", "PUT /api/rmm/automation/rules/:id"]) {
  test(`${key}: fremder Job/fremde Benachrichtigungsregel = unbekannt, vor der Rechteprüfung`, async () => {
    const params = { id: "3" };
    const unknownJob = await call(key, rule({ kind: "run_job", params: { jobId: 999 } }), params);
    const foreignJob = await call(key, rule({ kind: "run_job", params: { jobId: 6 } }), params);
    assert.equal(unknownJob.status, 404);
    assert.deepEqual(foreignJob, unknownJob, "fremd byte-gleich zu unbekannt");
    assert.doesNotMatch(JSON.stringify(foreignJob.body), /PowerShell|rmm\.script/);

    const unknownRule = await call(key, rule({ kind: "notify", params: { ruleId: 999 } }), params);
    const foreignRule = await call(key, rule({ kind: "notify", params: { ruleId: 8 } }), params);
    assert.equal(unknownRule.status, 404);
    assert.deepEqual(foreignRule, unknownRule);

    // Eigene bzw. globale Ziele: kein 404 (globaler Job geht in eine Kundenregel).
    assert.notEqual((await call(key, rule({ kind: "run_job", params: { jobId: 5 } }), params)).status, 404);
    assert.notEqual((await call(key, rule({ kind: "run_job", params: { jobId: 7 } }), params)).status, 404);
    assert.notEqual((await call(key, rule({ kind: "notify", params: { ruleId: 9 } }), params)).status, 404);
  });
}

// Nachzug 2 (Review Nr. 5, N4): run_script.scriptVersionId ebenso — fremde Skriptversion wie unbekannte,
// VOR prepareSteps (das sonst Parameter oder „kundeneigenes Skript" eines fremden Kunden verriete).
for (const key of ["POST /api/rmm/automation/rules", "PUT /api/rmm/automation/rules/:id"]) {
  test(`${key}: fremde Skriptversion = unbekannte (gleiche 404, gleicher Text)`, async () => {
    const params = { id: "3" };
    const unknown = await call(key, rule({ kind: "run_script", params: { scriptVersionId: 999, args: {} } }), params);
    const foreign = await call(key, rule({ kind: "run_script", params: { scriptVersionId: 11, args: {} } }), params);
    assert.equal(unknown.status, 404);
    assert.deepEqual(foreign, unknown, "fremd byte-gleich zu unbekannt");
    assert.equal(unknown.body.error, "Aktion 1: Skriptversion nicht gefunden.");
    assert.doesNotMatch(JSON.stringify(foreign.body), /geheim|kundeneigen/);
    assert.notEqual((await call(key, rule({ kind: "run_script", params: { scriptVersionId: 12, args: {} } }), params)).status, 404, "globales Skript bleibt zulässig");
  });
}
