// Tests für script-library-routes.js ohne echten Pool/HTTP — Muster wie device-file-routes.test.js
// und central-customers.test.js: ein Pool-Double schreibt nur die Abfragen mit (inkl. eines
// minimalen connect()/BEGIN/COMMIT für die Versions-Transaktion), die Routen werden aus einem
// Fake-`app` direkt mit Mock-req/res aufgerufen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const { register } = require("./rmm/script-library-routes");
const library = require("./rmm/script-library");

function fakePool(rowsByPattern) {
  const calls = [];
  async function run(sql, params) {
    calls.push({ sql, params });
    if (/^BEGIN$/.test(sql) || /^COMMIT$/.test(sql) || /^ROLLBACK$/.test(sql)) return { rows: [] };
    for (const [pattern, rows] of rowsByPattern) {
      if (pattern.test(sql)) return { rows: typeof rows === "function" ? rows(params) : rows };
    }
    throw new Error(`Kein Fixture für Abfrage: ${sql}`);
  }
  return {
    calls,
    query: run,
    async connect() {
      return { query: run, release() {} };
    },
  };
}

const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || require("@emha/stack-core/stack-scope").SYSTEM }), ...rest); // Kundenkreis: unbeschränkt (ohne Riegel)
function fakeApp() {
  const routes = { get: {}, post: {} };
  return {
    routes,
    get(path, handler) { routes.get[path] = withScope(handler); },
    post(path, handler) { routes.post[path] = withScope(handler); },
  };
}

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

// requirePermission/hasPermission wie in server.js: requirePermission antwortet selbst mit 403
// und liefert false, wenn das Recht fehlt — die Route muss das prüfen und sofort abbrechen.
function permFns(granted) {
  const set = new Set(granted);
  return {
    requirePermission(req, res, name) {
      if (!set.has(name)) { res.status(403).json({ error: `fehlt: ${name}` }); return false; }
      return true;
    },
    hasPermission(req, name) { return set.has(name); },
  };
}

function harness(granted) {
  const app = fakeApp();
  const auditCalls = [];
  const logAudit = async (pool, entry) => { auditCalls.push(entry); };
  const currentUser = () => "tester@emha.app";
  return { app, auditCalls, logAudit, currentUser, ...permFns(granted) };
}

const ENTRY = library.get("disk-usage-report"); // parametrisiert, nicht destruktiv — gutes Testobjekt
const OTHER = library.get("uptime-report");

// --- GET /api/rmm/script-library ------------------------------------------------------------------

test("GET script-library: rmm.view reicht, Einträge ohne Code, mit Übernahme-Status aus der DB", async () => {
  const h = harness(["rmm.view"]);
  const pool = fakePool([
    [/FROM rmm_scripts s LEFT JOIN customers/, [
      { id: 5, name: "Laufwerksbelegung Kunde X", library_id: ENTRY.id, library_version: ENTRY.version, customer_id: 3, customer_name: "Kunde X", archived_at: null },
    ]],
  ]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.get["/api/rmm/script-library"]({}, res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.items.length >= 15);
  for (const item of res.body.items) assert.ok(!("body" in item), `${item.id}: Code darf nicht in der Liste stehen`);
  const found = res.body.items.find((i) => i.id === ENTRY.id);
  assert.equal(found.adopted.length, 1);
  assert.equal(found.adopted[0].scriptId, 5);
  assert.equal(found.adopted[0].outdated, false, "gleiche Version wie übernommen -> nicht veraltet");
});

test("GET script-library: ohne rmm.view -> 403, keine Datenbankabfrage", async () => {
  const h = harness([]);
  const pool = fakePool([]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.get["/api/rmm/script-library"]({}, res);
  assert.equal(res.statusCode, 403);
  assert.equal(pool.calls.length, 0);
});

// --- GET /api/rmm/script-library/:id ---------------------------------------------------------------

test("GET script-library/:id: Code nur mit rmm.script.run oder rmm.scripts.edit sichtbar", async () => {
  const pool = fakePool([[/FROM rmm_scripts s LEFT JOIN customers/, []]]);

  const viewOnly = harness(["rmm.view"]);
  register(viewOnly.app, { pool, ...viewOnly });
  const res1 = mockRes();
  await viewOnly.app.routes.get["/api/rmm/script-library/:id"]({ params: { id: ENTRY.id } }, res1);
  assert.equal(res1.body.bodyVisible, false);
  assert.equal(res1.body.body, undefined);

  const withRun = harness(["rmm.view", "rmm.script.run"]);
  register(withRun.app, { pool, ...withRun });
  const res2 = mockRes();
  await withRun.app.routes.get["/api/rmm/script-library/:id"]({ params: { id: ENTRY.id } }, res2);
  assert.equal(res2.body.bodyVisible, true);
  assert.match(res2.body.body, /ERGEBNIS:/);
});

test("GET script-library/:id: unbekannte id -> 404", async () => {
  const h = harness(["rmm.view"]);
  const pool = fakePool([[/FROM rmm_scripts s LEFT JOIN customers/, []]]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.get["/api/rmm/script-library/:id"]({ params: { id: "gibt-es-nicht" } }, res);
  assert.equal(res.statusCode, 404);
});

// --- POST adopt: Admin-Pflicht ----------------------------------------------------------------------

test("POST adopt: ohne rmm.scripts.edit -> 403, keine Datenbankabfrage (Admin-Pflicht)", async () => {
  const h = harness(["rmm.view", "rmm.script.run"]);
  const pool = fakePool([]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"]({ params: { id: ENTRY.id }, body: {} }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(pool.calls.length, 0);
});

// --- POST adopt: neues Skript ------------------------------------------------------------------------

test("POST adopt: legt ein neues Skript an, Herkunft (library_id/library_version) wird mitgeschrieben, Audit nennt die Bibliothek", async () => {
  const h = harness(["rmm.view", "rmm.scripts.edit"]);
  const pool = fakePool([
    [/INSERT INTO rmm_scripts /, [{ id: 42, customer_id: null, name: ENTRY.name }]],
    [/INSERT INTO rmm_script_versions/, [{ id: 100, version: 1, sha256: ENTRY.sha256 }]],
  ]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"]({ params: { id: ENTRY.id }, body: {} }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.id, 42);
  assert.equal(res.body.libraryId, ENTRY.id);
  assert.equal(res.body.libraryVersion, ENTRY.version);

  const insertScripts = pool.calls.find((c) => /INSERT INTO rmm_scripts /.test(c.sql));
  assert.ok(insertScripts, "INSERT INTO rmm_scripts wurde nicht aufgerufen");
  // customer_id, name, description, language, category, created_by, library_id, library_version
  assert.equal(insertScripts.params[1], ENTRY.name);
  assert.equal(insertScripts.params[6], ENTRY.id, "library_id fehlt/falsch im INSERT");
  assert.equal(insertScripts.params[7], ENTRY.version, "library_version fehlt/falsch im INSERT");

  assert.equal(h.auditCalls.length, 1);
  assert.equal(h.auditCalls[0].action, "adopted-from-library");
  assert.match(h.auditCalls[0].detail, new RegExp(ENTRY.id));
});

test("POST adopt: eigener Name/Kunde überschreibt die Bibliotheksvorgabe, Validierung bleibt (unbekannter Kunde -> 404)", async () => {
  const h = harness(["rmm.view", "rmm.scripts.edit"]);
  const pool = fakePool([[/FROM customers WHERE id/, []]]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"](
    { params: { id: ENTRY.id }, body: { name: "Eigener Name", customerId: 999 } }, res
  );
  assert.equal(res.statusCode, 404);
  assert.match(res.body.error, /Kunde/);
});

// --- POST adopt: als neue Version eines bereits übernommenen Skripts -------------------------------

test("POST adopt mit targetScriptId: falscher Bibliothekseintrag (fremdes Skript) -> 409", async () => {
  const h = harness(["rmm.view", "rmm.scripts.edit"]);
  const pool = fakePool([
    [/SELECT \* FROM rmm_scripts WHERE id = \$1/, [{ id: 7, library_id: "irgendein-anderer-eintrag", customer_id: null, name: "Fremd" }]],
  ]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"](
    { params: { id: ENTRY.id }, body: { targetScriptId: 7 } }, res
  );
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /stammt nicht aus diesem Bibliothekseintrag/);
});

test("POST adopt mit targetScriptId: unveränderte Fassung -> 409 nichts geändert, keine neue Version geschrieben", async () => {
  const h = harness(["rmm.view", "rmm.scripts.edit"]);
  const pool = fakePool([
    [/SELECT \* FROM rmm_scripts WHERE id = \$1/, [{ id: 7, library_id: ENTRY.id, customer_id: null, name: "Schon aktuell" }]],
    [/SELECT sha256, parameters, timeout_seconds FROM rmm_script_versions/, [
      { sha256: ENTRY.sha256, parameters: ENTRY.parameters, timeout_seconds: ENTRY.timeoutSeconds },
    ]],
  ]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"](
    { params: { id: ENTRY.id }, body: { targetScriptId: 7 } }, res
  );
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /Nichts geändert/);
  assert.ok(!pool.calls.some((c) => /INSERT INTO rmm_script_versions/.test(c.sql)));
});

test("POST adopt mit targetScriptId: neue Fassung -> nächste Versionsnummer, library_version aktualisiert, Audit nennt Quelle und Zielversion", async () => {
  const h = harness(["rmm.view", "rmm.scripts.edit"]);
  const pool = fakePool([
    [/SELECT \* FROM rmm_scripts WHERE id = \$1/, [{ id: 7, library_id: OTHER.id, customer_id: 9, name: "Uptime Kunde Y" }]],
    [/SELECT sha256, parameters, timeout_seconds FROM rmm_script_versions/, [
      { sha256: "andere-alte-fassung", parameters: [], timeout_seconds: 300 },
    ]],
    [/SELECT id FROM rmm_scripts WHERE id = \$1 FOR UPDATE/, []],
    [/INSERT INTO rmm_script_versions/, [{ id: 200, version: 2, sha256: OTHER.sha256 }]],
    [/UPDATE rmm_scripts SET library_version/, []],
  ]);
  register(h.app, { pool, ...h });
  const res = mockRes();
  await h.app.routes.post["/api/rmm/script-library/:id/adopt"](
    { params: { id: OTHER.id }, body: { targetScriptId: 7 } }, res
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.id, 7);
  assert.equal(res.body.version.version, 2);

  const update = pool.calls.find((c) => /UPDATE rmm_scripts SET library_version/.test(c.sql));
  assert.ok(update, "library_version wurde nach der Übernahme nicht aktualisiert");
  assert.deepEqual(update.params, [7, OTHER.version]);

  assert.equal(h.auditCalls.length, 1);
  assert.equal(h.auditCalls[0].action, "library-version-adopted");
  assert.match(h.auditCalls[0].detail, new RegExp(OTHER.id));
});
