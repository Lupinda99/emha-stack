// Kundenkreis Welle 2, Review W1 Nr. 8: Im Probebetrieb (SCOPE_ENFORCE=log) ist scope.all immer wahr.
// Jede Entscheidung im Handler über „alle Kunden?" (requireUnrestricted, allows(null), Filter über
// scope.all) muss trotzdem melden, was `on` verweigern bzw. ausblenden würde — und darf nichts sperren.
// Ohne Datenbank; echter stack-scope mit Konten aus dem scope-testkit.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope, ScopeDeniedError } = require("@emha/stack-core/stack-scope");
const { unrestricted, requireUnrestricted, allows, requireCustomerOrGlobal } = require("./lib/rmm-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "log";
const reports = [];
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA),
  enforce: () => mode,
  // Wie doku (server.js scopeDenied): jede Meldung geht hierher; enforced=false heißt „würde verweigern".
  onDeny: (req, info) => reports.push(info),
});
const forUser = (account) => scopes.forUser(account.username, [], undefined);
const reasons = () => reports.map((r) => `${r.reason}${r.enforced ? "!" : ""}`);

test("log: requireUnrestricted, allows(null), unrestricted melden und sperren nicht", async () => {
  mode = "log";
  reports.length = 0;
  const sc = await forUser(kit.ACCOUNTS.nurA);
  assert.equal(sc.all, true, "Probebetrieb: Kreis offen");
  assert.equal(requireUnrestricted(sc), true);
  assert.equal(allows(sc, null), true);
  assert.equal(allows(sc, 2), true, "fremder Kunde: durchgelassen …");
  assert.equal(requireCustomerOrGlobal(sc, ""), true);
  assert.equal(unrestricted(sc, "verlauf-ohne-kunde"), true);
  assert.deepEqual(reasons(), ["log-requireUnrestricted", "log-global-aendern", "log-has", "log-global-aendern", "log-verlauf-ohne-kunde"]);
  assert.ok(reports.every((r) => r.enforced === false && r.user === kit.ACCOUNTS.nurA.username));
});

test("log: unbeschränktes Konto meldet nichts; on sperrt mit derselben Stelle", async () => {
  mode = "log";
  reports.length = 0;
  const alle = await forUser(kit.ACCOUNTS.unbeschraenkt);
  assert.equal(requireUnrestricted(alle), true);
  assert.equal(allows(alle, null), true);
  assert.equal(unrestricted(alle, "x"), true);
  assert.deepEqual(reports, [], "kein Fehlalarm für Unbeschränkte");

  mode = "on";
  const sc = await forUser(kit.ACCOUNTS.nurA);
  assert.throws(() => requireUnrestricted(sc), ScopeDeniedError);
  assert.equal(allows(sc, null), false);
  assert.equal(unrestricted(sc, "x"), false);
  assert.equal(allows(sc, 1), true);
  mode = "log";
});

test("Handler: GET /api/rmm/flags blendet bei log nichts aus, meldet aber; bei on nur global + eigener Kunde", async () => {
  const handlers = {};
  const app = { get: (p, fn) => { handlers[`GET ${p}`] = fn; }, put() {}, delete() {}, post() {} };
  const rows = [
    { id: 1, flag: "x", scope: "global", scope_id: null, owner_customer_id: null },
    { id: 2, flag: "x", scope: "customer", scope_id: 1, owner_customer_id: 1 },
    { id: 3, flag: "x", scope: "customer", scope_id: 2, owner_customer_id: 2 },
  ];
  require("./flag-routes").register(app, {
    pool: { query: async () => ({ rows }) }, requirePermission: () => true, hasPermission: () => true,
    logAudit: async () => {}, currentUser: () => "t", revokeRemoteForLock: async () => {},
  });
  const get = async () => {
    const req = { scope: await forUser(kit.ACCOUNTS.nurA), query: {} };
    let body;
    await handlers["GET /api/rmm/flags"](req, { json: (b) => { body = b; }, status() { return this; } });
    return body.items.map((r) => r.id);
  };
  mode = "log";
  reports.length = 0;
  assert.deepEqual(await get(), [1, 2, 3], "log sperrt nichts");
  assert.ok(reports.some((r) => r.reason === "log-flags-alle" && r.enforced === false), "… meldet aber die Stelle");
  mode = "on";
  assert.deepEqual(await get(), [1, 2]);
  mode = "log";
});

// Statisch: Entscheidungen „alle Kunden?" laufen über rmm-scope.unrestricted() (meldet im Probebetrieb),
// nicht über scope.all direkt. Ausnahmen mit eigener log-Behandlung stehen hier mit Grund.
test("statisch: kein scope.all als Entscheidung außerhalb der erlaubten Stellen", () => {
  const ALLOWED = new Map([
    ["lib/rmm-scope.js", "die Funktion selbst"],
    ["lib/rmm-health.js", "scopeHealth meldet im log-Modus über filterRows"],
    ["lib/owner-scope.js", "restrictionOf/restrictedAccounts (A3): Beschränktheit eines fremden Kontos, nicht der Anfrage; log meldet über strict und sperrt nie"],
    ["rmm/software-routes.js", "sc.all && sc.strict === sc: Abkürzung nur ohne Probebetrieb"],
  ]);
  const root = __dirname;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "public" || e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (ALLOWED.has(rel)) continue;
        fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => {
          if (/^\s*\/\//.test(line)) return;
          if (/\b(?:sc|scope|kk|req\.scope|scopeOf\(req\))\.all\b/.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  walk(root);
  assert.deepEqual(hits, [], "scope.all direkt entscheidet ohne Meldung im Probebetrieb — rmm-scope.unrestricted() benutzen");
});
