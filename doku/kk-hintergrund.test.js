// Nachzug Welle 4 (Review doku Nr. 2, Auftrag A1): Hintergrundpfade rechnen den Kundenkreis eines
// Kontos über lib/owner-scope.js. Superuser (Merkmal aus dem settings-Verzeichnis) sind dort
// unbeschränkt wie in der Oberfläche, auch wenn ihre Rolle (Standard-Rolle) beschränkt ist.
// Abgeschnittene Jobziele stehen als „übersprungen (Kundenkreis)" im Lauf. Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes } = require("./lib/owner-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const asked = [];
// Superuser „chefin": settings liefert für sie die beschränkte Standard-Rolle (kein „alle").
const permissionsFor = kit.permissionsStub(CA, { extra: { chefin: { mode: "beschraenkt", customers: [], locations: {} } } });
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: async (name, uid) => { asked.push({ name, uid }); return permissionsFor(name, uid); },
  enforce: () => mode,
  onDeny: () => {},
});
const DIR = [
  { uid: "u-chefin", username: "chefin", name: "", email: "chefin@example.test", active: true, superuser: true },
  { uid: "u-tech", username: kit.ACCOUNTS.nurA.username, name: "", email: "tech@example.test", active: true, superuser: false },
];
const owners = createOwnerScopes({ scopes, fetchUsers: async () => DIR, mode: () => mode });

test("owner-scope: Superuser laut Verzeichnis unbeschränkt, auch wenn settings für ihn beschränkt antwortet", async () => {
  mode = "on";
  const s = owners.session();
  const chef = await s.scopeOf("chefin");
  assert.equal(chef.all, true, "Superuser bleibt im Hintergrund unbeschränkt");
  const tech = await s.scopeOf(kit.ACCOUNTS.nurA.username);
  assert.equal(tech.all, false);
  assert.equal(tech.has(1), true);
  assert.equal(tech.has(2), false);
  // created_by/owner ist oft die Mail (currentUser): auch darüber gefunden.
  assert.equal((await s.scopeOf("Chefin@Example.test")).all, true);
  assert.equal((await s.scopeOf("tech@example.test")).has(2), false);
  // Uid aus dem Verzeichnis reist mit, Kreis je Konto pro Durchlauf nur einmal.
  asked.length = 0;
  await s.scopeOf(kit.ACCOUNTS.nurA.username);
  assert.equal(asked.length, 0, "Cache je Durchlauf");
  await owners.session().scopeOf(kit.ACCOUNTS.nurA.username);
  assert.deepEqual(asked, [{ name: kit.ACCOUNTS.nurA.username, uid: "u-tech" }]);
});

test("owner-scope: das Merkmal kommt nur aus dem Verzeichnis — ohne Verzeichnis kein Admin, off ohne Abruf", async () => {
  mode = "on";
  const noDir = createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode }).session();
  assert.equal((await noDir.scopeOf("chefin")).all, false, "unbekannt ⇒ strenger, nie offener");
  assert.equal(await noDir.known("chefin"), null);
  const s = owners.session();
  assert.equal(await s.known("CHEFIN"), true);
  assert.equal(await s.known("weg"), false);
  mode = "off";
  asked.length = 0;
  assert.equal(await owners.session().scopeOf("chefin"), null);
  assert.equal(asked.length, 0);
  mode = "on";
});

test("Job eines Superusers: alle Ziele; beschränkter Besitzer: abgeschnittene Ziele als „übersprungen (Kundenkreis)\"", async () => {
  const engine = require("./rmm/job-engine");
  const agents = [{ id: 11, customer_id: 1, hostname: "A-1" }, { id: 22, customer_id: 2, hostname: "B-1" }];
  engine.onOwnerScope((name) => owners.session().scopeOf(name));
  try {
    mode = "on";
    const run = async (owner) => {
      const rows = [];
      const db = { query: async (sql, p) => {
        if (/FROM rmm_agents a JOIN customers c/.test(sql)) return { rows: agents };
        if (/INSERT INTO rmm_job_runs/.test(sql)) return { rows: [{ id: 99, steps: [] }] };
        if (/INSERT INTO rmm_job_run_targets/.test(sql)) {
          rows.push({ agent: p[1], status: /'skipped'/.test(sql) ? "skipped" : p[3], detail: /'skipped'/.test(sql) ? p[3] : p[4] });
          return { rows: [] };
        }
        return { rows: [], rowCount: 0 };
      } };
      const out = await engine.startRun(db, { id: 1, name: "J", owner, customer_id: null, steps: [], target: { agentIds: [11, 22] } }, { holdId: 7 });
      return { out, rows };
    };
    const chef = await run("chefin");
    assert.equal(chef.out.targets, 2);
    assert.deepEqual(chef.rows.map((r) => r.status), ["held", "held"]);

    const tech = await run(kit.ACCOUNTS.nurA.username);
    assert.equal(tech.out.targets, 1);
    const skipped = tech.rows.find((r) => r.agent === 22);
    assert.equal(skipped && skipped.status, "skipped", "abgeschnittenes Ziel steht im Lauf");
    assert.match(skipped.detail, /übersprungen \(Kundenkreis\)/);

    mode = "log";
    const logRun = await run(kit.ACCOUNTS.nurA.username);
    assert.equal(logRun.out.targets, 2, "log schneidet nichts");
    assert.ok(!logRun.rows.some((r) => r.status === "skipped"));
  } finally {
    mode = "on";
    engine.onOwnerScope(null);
  }
});

test("Aufräumlauf: Fernsteuerungs-Rechte eines Superusers bleiben, Beschränkte verlieren Rechte außerhalb", async () => {
  const mesh = require("./lib/mesh-users");
  const live = [
    { id: 1, mesh_user: "user//chef", customer_id: 2, username: "chefin", authentik_uid: "u-chefin" },
    { id: 2, mesh_user: "user//t-a", customer_id: 1, username: kit.ACCOUNTS.nurA.username, authentik_uid: "u-tech" },
    { id: 3, mesh_user: "user//t-a", customer_id: 2, username: kit.ACCOUNTS.nurA.username, authentik_uid: "u-tech" },
  ];
  const revoked = [];
  const db = { query: async (sql, p) => {
    // Kunden aller Agenten des Knotens (Review kke-fern, Befund 2): hier je Recht genau einer.
    if (/FROM rmm_remote_grants g\s+JOIN rmm_mesh_users u/.test(sql)) return { rows: live.map((r) => ({ ...r, customers: [r.customer_id] })) };
    if (/UPDATE rmm_remote_grants SET revoked_at = now\(\), revoked_by/.test(sql)) { revoked.push(...p[0]); return { rows: [] }; }
    return { rows: [{ n: 0 }], rowCount: 0 };
  } };
  mode = "on";
  const s = owners.session({ directory: DIR });
  await mesh.revokeOutsideScope(db, {}, (u, uid) => s.scopeOf(u, { uid }));
  assert.deepEqual(revoked, [3]);
  // off: scopeOf liefert null → nichts entziehen, kein Absturz.
  mode = "off";
  revoked.length = 0;
  const off = owners.session({ directory: DIR });
  const r = await mesh.revokeOutsideScope(db, {}, (u, uid) => off.scopeOf(u, { uid }));
  assert.deepEqual(revoked, []);
  assert.deepEqual(r.errors, []);
  mode = "on";
});

test("engines verdrahtet Job-Besitzer und Aufräumlauf über owner-scope (kein forUser ohne Verzeichnis-Merkmal)", () => {
  const src = require("node:fs").readFileSync(require.resolve("./rmm/engines.js"), "utf8");
  assert.ok(!/forUser\([^)]*\[\]/.test(src), "kein forUser mit leeren Gruppen im Hintergrund");
  assert.match(src, /owner-scope/);
});
