// Kundenkreis-Entscheidungen, Paket A3: Bereitschaftspläne nehmen keine beschränkten Konten auf.
// Bereitschaft gilt über alle Kunden — ein Konto mit beschränktem Kundenkreis gehört nicht in einen Plan.
//   Server:  Anlegen/Ändern lehnt jedes beschränkte Konto ab (vor dem Speichern); settings aus = Speichern
//            mit NEUEN Personen abgelehnt, Bestandspersonen bleiben änderbar.
//   Editor:  GET /restricted-accounts nennt die Konten (nur Unbeschränkte), Plan/Vorschau markieren Einträge.
//   Laufzeit: ein Eintrag, der erst später beschränkt wurde, zählt als nicht verfügbar (nächste Person,
//            Rückfall, sonst „niemand“), steht im Protokoll und löst höchstens eine Meldung je Plan, Konto
//            und Tag aus. SCOPE_ENFORCE=off: alles wie bisher.
// Ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope, SYSTEM } = require("@emha/stack-core/stack-scope");
const { createOwnerScopes } = require("./lib/owner-scope");
const oncall = require("./lib/oncall");
const oncallRoutes = require("./rmm/oncall-routes");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LOCAL = { [CA]: 1 };
let mode = "on";
const LEER = { mode: "beschraenkt", customers: [], locations: {} };
const stub = kit.permissionsStub(CA, { extra: { chefin: { mode: "alle", customers: [], locations: {} }, "weg-leer": LEER, angreifer: LEER } });
const scopes = createScope({
  app: "doku", isAdmin: () => false, username: () => "",
  localCustomers: async (cs) => cs.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: stub, enforce: () => mode, onDeny: () => {},
});
const TECH = kit.ACCOUNTS.nurA.username; // beschränkt auf Kunde A
const ALLE = kit.ACCOUNTS.unbeschraenkt.username;
const DIR = [
  { uid: "u-chefin", username: "chefin", name: "Chefin Oben", email: "chefin@firma.test", active: true, superuser: true },
  { uid: "u-tech", username: TECH, name: "Tina Technik", email: "tech@firma.test", active: true, superuser: false },
  { uid: "u-alle", username: ALLE, name: "Alex Alle", email: "alex@firma.test", active: true, superuser: false },
  // Zwei Konten mit derselben Mail, eines beschränkt: strenger, also beschränkt.
  { uid: "u-d1", username: "dup-frei", name: "", email: "dup@firma.test", active: true, superuser: false },
  { uid: "u-d2", username: "weg-leer", name: "", email: "Dup@firma.test", active: true, superuser: false },
  // Beschränktes Konto, das seinen Anzeigenamen auf den einer anderen Person gesetzt hat (Review Nr. 4).
  { uid: "u-ang", username: "angreifer", name: "Anna Anders", email: "ang@firma.test", active: true, superuser: false },
];
const quiet = { warn() {}, error() {}, log() {} };
const ownerSession = (dir = DIR) => createOwnerScopes({ scopes, fetchUsers: async () => dir, mode: () => mode, log: quiet }).session();

// --- Konto erkennen -----------------------------------------------------------------------------------
test("restrictionOf: Anmeldename oder exakt gleiche Mail treffen ein beschränktes Konto; Unbeschränkte und Fremde nicht", async () => {
  mode = "on";
  const s = ownerSession();
  assert.deepEqual(await s.restrictionOf({ name: "Egal", email: "tech@firma.test" }), { state: "restricted", accounts: [TECH], uncertain: [] });
  assert.deepEqual(await s.restrictionOf({ name: "Egal", email: "TECH@FIRMA.TEST " }), { state: "restricted", accounts: [TECH], uncertain: [] }, "Groß/klein, Leerraum");
  assert.deepEqual(await s.restrictionOf({ name: TECH, email: "" }), { state: "restricted", accounts: [TECH], uncertain: [] }, "Anmeldename als Name");
  assert.equal((await s.restrictionOf({ name: "Alex", email: "alex@firma.test" })).state, "ok", "unbeschränkt");
  assert.equal((await s.restrictionOf({ name: "Chefin", email: "chefin@firma.test" })).state, "ok", "Superuser");
  assert.equal((await s.restrictionOf({ name: "Fremder", email: "extern@partner.test" })).state, "ok", "kein Konto");
  assert.equal((await s.restrictionOf({ name: "", email: "", phone: "+4917" })).state, "ok", "nur Rufnummer: kein Konto erkennbar");
});

test("Zuordnung nur eindeutig (Review Nr. 4): Anzeigename oder mehrfach vergebene Mail schalten niemanden ab, erscheinen als \"unsicher\"", async () => {
  mode = "on";
  const s = ownerSession();
  // Nur der Anzeigename gleicht dem beschränkten Konto.
  assert.deepEqual(await s.restrictionOf({ name: "Tina Technik", phone: "+49170" }), { state: "ok", accounts: [], uncertain: [TECH] });
  // Der Angriff: ein beschränktes Konto nimmt den Anzeigenamen des Diensthabenden an — der Eintrag bleibt in Ordnung.
  assert.deepEqual(await s.restrictionOf({ name: "Anna Anders", email: "anna@firma.test" }), { state: "ok", accounts: [], uncertain: ["angreifer"] });
  // Zwei Konten tragen dieselbe Mail, eines ist beschränkt: nicht eindeutig, also nicht beschränkt, aber sichtbar unsicher.
  const dup = await s.restrictionOf({ name: "x", email: "dup@firma.test" });
  assert.equal(dup.state, "ok");
  assert.deepEqual(dup.uncertain, ["weg-leer"]);
  // Eindeutig über die Kennung bleibt eindeutig, auch wenn der Anzeigename eines anderen Kontos ebenso heißt.
  assert.equal((await s.restrictionOf({ name: "Tina Technik", email: "tech@firma.test" })).state, "restricted");
});

test("Plan speichern/Ansicht: ein Treffer nur über den Anzeigenamen blockiert nichts, die Ansicht zeigt \"Zuordnung unsicher\"", async () => {
  mode = "on";
  const { h, p } = setup();
  const r = res();
  await h["POST /api/rmm/oncall-plans"]({ body: BODY({ shifts: [{ name: "Anna Anders", email: "anna@firma.test", weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }] }) }, r);
  assert.equal(r.code, 201, JSON.stringify(r.body));
  assert.ok(writes(p.calls).length > 0, "gespeichert");
  const plain = setup({ handler: (sql) => (/FROM rmm_oncall_shifts/.test(sql) ? { rows: [{ plan_id: 3, person_name: "Anna Anders", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5, 6, 7], start_minute: 0, end_minute: 0 }] } : PLAN_ROWS(sql)) });
  const list = res();
  await plain.h["GET /api/rmm/oncall-plans"]({}, list);
  const plan = list.body.items[0];
  assert.equal(plan.shifts[0].restricted, false);
  assert.equal(plan.shifts[0].uncertain, true);
  assert.ok(plan.warnings.some((w) => w.kind === "uncertain"));
  assert.ok(!plan.warnings.some((w) => w.kind === "restricted"));
});

test("restrictionOf: settings ohne Verzeichnis ⇒ unknown (on), log und off nie; off ruft das Verzeichnis nicht ab", async () => {
  mode = "on";
  const noDir = createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session();
  assert.equal((await noDir.restrictionOf({ name: "x", email: "tech@firma.test" })).state, "unknown");
  mode = "log";
  assert.equal((await ownerSession().restrictionOf({ name: "x", email: "tech@firma.test" })).state, "ok", "log sperrt nie");
  mode = "off";
  let fetched = 0;
  const off = createOwnerScopes({ scopes, fetchUsers: async () => { fetched++; return DIR; }, mode: () => mode, log: quiet }).session();
  assert.equal((await off.restrictionOf({ name: "x", email: "tech@firma.test" })).state, "ok");
  assert.equal(fetched, 0);
  mode = "on";
});

test("restrictedAccounts: alle beschränkten Konten des Verzeichnisses (für den Editor)", async () => {
  mode = "on";
  const list = await ownerSession().restrictedAccounts();
  assert.deepEqual(list.map((a) => a.username).sort(), [TECH, "weg-leer", "angreifer"].sort());
  assert.ok(list.every((a) => Object.keys(a).sort().join() === "email,name,username"), "nur Name, Anmeldename, Mail");
  mode = "off";
  assert.deepEqual(await ownerSession().restrictedAccounts(), []);
  mode = "on";
});

// --- Routen -------------------------------------------------------------------------------------------
const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || SYSTEM }), ...rest);
function fakeApp() {
  const handlers = {};
  return { handlers, app: new Proxy({}, { get: (_t, m) => (path, h) => { handlers[`${String(m).toUpperCase()} ${path}`] = withScope(h); } }) };
}
function res() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const pool = (handler = () => null) => {
  const calls = [];
  const query = async (sql, p) => { calls.push({ sql, p }); return (await handler(sql, p)) || { rows: [] }; };
  return { calls, query, connect: async () => ({ query, release() {} }) };
};
const writes = (calls) => calls.filter((c) => /^\s*(INSERT|UPDATE|DELETE)/.test(c.sql));
const NOW = new Date("2026-12-07T10:00:00Z"); // Montag 11:00 Berlin

function setup({ session = () => ownerSession(), handler } = {}) {
  const { app, handlers } = fakeApp();
  const p = pool((sql, args) => {
    if (handler) { const r = handler(sql, args); if (r) return r; }
    if (/INSERT INTO rmm_oncall_plans/.test(sql)) return { rows: [{ id: 9 }] };
    return null;
  });
  oncallRoutes.register(app, {
    pool: p, requirePermission: () => true, hasPermission: () => true,
    logAudit: async () => {}, currentUser: () => "tester", clock: () => NOW, ownerSession: session,
  });
  return { h: handlers, p };
}
const BODY = (over = {}) => ({
  name: "Technik", fallbackName: "Zentrale", fallbackEmail: "zentrale@firma.test",
  shifts: [{ name: "Anna", email: "anna@firma.test", weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }],
  overrides: [], ...over,
});

test("Anlegen: beschränktes Konto in Schicht, Ausnahme oder Rückfall wird abgelehnt, bevor etwas geschrieben wird; Meldung nennt das Konto", async () => {
  mode = "on";
  const cases = [
    [BODY({ shifts: [{ name: "Tina", email: "tech@firma.test", weekdays: [1], start: "08:00", end: "17:00" }] }), /Schicht 1/],
    [BODY({ overrides: [{ name: "Vertretung", email: "tech@firma.test", from: "2026-12-24T08:00", to: "2026-12-27T08:00" }] }), /Ausnahme 1/],
    [BODY({ fallbackEmail: "tech@firma.test" }), /Rückfall-Empfänger/],
  ];
  for (const [body, where] of cases) {
    const { h, p } = setup();
    const r = res();
    await h["POST /api/rmm/oncall-plans"]({ body }, r);
    assert.equal(r.code, 400);
    assert.match(r.body.error, where);
    assert.match(r.body.error, new RegExp(TECH), "nennt das Konto");
    assert.match(r.body.error, /beschränkt/);
    assert.equal(r.body.code, "restricted-account");
    assert.equal(p.calls.length, 0, "nichts geschrieben, nicht einmal BEGIN");
  }
  const { h } = setup();
  const ok = res();
  await h["POST /api/rmm/oncall-plans"]({ body: BODY() }, ok);
  assert.equal(ok.code, 201, "unbeschränkte und fremde Personen gehen");
});

test("Ändern: ein beschränktes Konto, das schon im Plan steht, wird beim Speichern abgelehnt (Hinweis: Eintrag ersetzen)", async () => {
  mode = "on";
  const { h, p } = setup({ handler: (sql) => (/SELECT \* FROM rmm_oncall_plans WHERE id/.test(sql) ? { rows: [{ id: 3, name: "Technik" }] } : null) });
  const r = res();
  await h["PUT /api/rmm/oncall-plans/:id"]({ params: { id: "3" }, body: BODY({ shifts: [{ name: "Tina", email: "tech@firma.test", weekdays: [1], start: "08:00", end: "17:00" }] }) }, r);
  assert.equal(r.code, 400);
  assert.equal(writes(p.calls).length, 0);
});

test("settings nicht erreichbar: Speichern mit neuen Personen abgelehnt (503), ohne neue Personen weiter möglich", async () => {
  mode = "on";
  const noDir = () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session();
  // Anlegen: alle Personen sind neu.
  {
    const { h, p } = setup({ session: noDir });
    const r = res();
    await h["POST /api/rmm/oncall-plans"]({ body: BODY() }, r);
    assert.equal(r.code, 503);
    assert.match(r.body.error, /nicht prüfbar/);
    assert.equal(p.calls.length, 0);
  }
  // Ändern: Anna und der Rückfall stehen schon im Plan, Berta ist neu.
  const existing = (sql, args) => {
    if (/SELECT \* FROM rmm_oncall_plans WHERE id = \$1/.test(sql)) return { rows: [{ id: 3, name: "Technik", fallback_name: "Zentrale", fallback_email: "zentrale@firma.test", fallback_phone: "" }] };
    if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: [{ id: 3, name: "Technik", fallback_name: "Zentrale", fallback_email: "zentrale@firma.test", fallback_phone: "" }] };
    if (/FROM rmm_oncall_shifts/.test(sql)) return { rows: [{ plan_id: 3, person_name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start_minute: 480, end_minute: 1020 }] };
    if (/FROM rmm_oncall_overrides/.test(sql)) return { rows: [] };
    return null;
  };
  {
    const { h } = setup({ session: noDir, handler: existing });
    const r = res();
    await h["PUT /api/rmm/oncall-plans/:id"]({ params: { id: "3" }, body: BODY({ name: "Technik neu" }) }, r);
    assert.equal(r.code, 200, "nur Bestandspersonen: Umbenennen geht auch ohne settings");
  }
  {
    const { h, p } = setup({ session: noDir, handler: existing });
    const r = res();
    const shifts = [...BODY().shifts, { name: "Berta", email: "berta@firma.test", weekdays: [6], start: "08:00", end: "17:00" }];
    await h["PUT /api/rmm/oncall-plans/:id"]({ params: { id: "3" }, body: BODY({ shifts }) }, r);
    assert.equal(r.code, 503);
    assert.match(r.body.error, /Berta/);
    assert.equal(writes(p.calls).length, 0);
  }
});

test("Schalter off und log: keine Prüfung, kein Verzeichnisabruf; ohne Sitzung (nicht verdrahtet) wie bisher", async () => {
  const body = BODY({ shifts: [{ name: "Tina", email: "tech@firma.test", weekdays: [1], start: "08:00", end: "17:00" }] });
  for (const m of ["off", "log"]) {
    mode = m;
    const { h } = setup();
    const r = res();
    await h["POST /api/rmm/oncall-plans"]({ body }, r);
    assert.equal(r.code, 201, `SCOPE_ENFORCE=${m}`);
  }
  mode = "on";
  const { h } = setup({ session: () => null });
  const r = res();
  await h["POST /api/rmm/oncall-plans"]({ body }, r);
  assert.equal(r.code, 201);
});

// --- Editor-Daten und Markierung ----------------------------------------------------------------------
const PLAN_ROWS = (sql) => {
  if (/SELECT id FROM rmm_oncall_plans/.test(sql)) return { rows: [{ id: 3 }] };
  if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: [{ id: 3, name: "Technik", fallback_name: "", fallback_email: "", fallback_phone: "", created_by: "x", updated_at: NOW }] };
  if (/FROM rmm_oncall_shifts/.test(sql)) {
    return { rows: [
      { plan_id: 3, person_name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start_minute: 0, end_minute: 0 },
      { plan_id: 3, person_name: "Tina", email: "tech@firma.test", phone: "", weekdays: [1, 2, 3, 4, 5], start_minute: 0, end_minute: 0 },
    ] };
  }
  if (/FROM rmm_oncall_overrides/.test(sql)) return { rows: [] };
  if (/FROM rmm_notification_stages/.test(sql)) return { rows: [] };
  return null;
};

test("restricted-accounts: nennt die beschränkten Konten; ohne Sitzung/off leer", async () => {
  mode = "on";
  const { h } = setup();
  const r = res();
  await h["GET /api/rmm/oncall-plans/restricted-accounts"]({}, r);
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.accounts.map((a) => a.username).sort(), [TECH, "weg-leer", "angreifer"].sort());
  assert.equal(r.body.check, "ok");
  const noDir = setup({ session: () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session() });
  const r2 = res();
  await noDir.h["GET /api/rmm/oncall-plans/restricted-accounts"]({}, r2);
  assert.equal(r2.body.check, "unavailable");
  assert.deepEqual(r2.body.accounts, []);
  mode = "off";
  const r3 = res();
  await setup().h["GET /api/rmm/oncall-plans/restricted-accounts"]({}, r3);
  assert.equal(r3.body.check, "off");
  mode = "on";
});

test("Planansicht und Vorschau markieren den beschränkten Eintrag (Wort), die anderen nicht; settings aus: keine Aussage", async () => {
  mode = "on";
  const { h } = setup({ handler: PLAN_ROWS });
  const list = res();
  await h["GET /api/rmm/oncall-plans"]({}, list);
  assert.equal(list.body.scope_check, "ok");
  const plan = list.body.items[0];
  assert.deepEqual(plan.shifts.map((s) => [s.name, s.restricted]), [["Anna", false], ["Tina", true]]);
  assert.deepEqual(plan.on_duty_now.restricted_names, ["Tina"]);
  assert.ok(plan.warnings.some((w) => w.kind === "restricted" && /Tina/.test(w.names.join())), "Warnung am Plan");
  const prev = res();
  await h["GET /api/rmm/oncall-plans/:id/preview"]({ params: { id: "3" } }, prev);
  assert.ok(prev.body.segments.every((s) => Array.isArray(s.restricted_names) && !s.restricted_names.includes("Anna") && (!s.names.includes("Tina") || s.restricted_names.includes("Tina"))));
  assert.ok(prev.body.segments.some((s) => s.restricted_names.includes("Tina")), "an Werktagen im Dienst und markiert");
  assert.deepEqual(prev.body.on_duty_now.restricted_names, ["Tina"]);

  const unavailable = setup({ handler: PLAN_ROWS, session: () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session() });
  const l2 = res();
  await unavailable.h["GET /api/rmm/oncall-plans"]({}, l2);
  assert.equal(l2.body.scope_check, "unavailable");
  assert.ok(l2.body.items[0].shifts.every((s) => s.restricted === false), "nichts als beschränkt markiert");

  mode = "off";
  const off = setup({ handler: PLAN_ROWS });
  const l3 = res();
  await off.h["GET /api/rmm/oncall-plans"]({}, l3);
  assert.equal(l3.body.scope_check, "off");
  assert.ok(l3.body.items[0].shifts.every((s) => s.restricted === false));
  mode = "on";
});

// --- Laufzeit: reine Planlogik ------------------------------------------------------------------------
const MON_11 = new Date("2026-12-07T10:00:00Z");
const planOf = (shifts, extra = {}) => ({ shifts, overrides: [], fallback_name: "", fallback_email: "", fallback_phone: "", ...extra });
const shift = (name, email) => ({ person_name: name, email, phone: "", weekdays: [1, 2, 3, 4, 5, 6, 7], start_minute: 0, end_minute: 0 });
const keyOf = oncall.personKey;

test("onDutyAt/recipientsFor: ausgeschlossene Person zählt als nicht verfügbar — nächste Person, sonst Rückfall, sonst niemand", () => {
  const anna = shift("Anna", "anna@firma.test");
  const tina = shift("Tina", "tech@firma.test");
  const exclude = (p) => keyOf(p) === keyOf({ name: "Tina", email: "tech@firma.test", phone: "" });
  const both = oncall.recipientsFor(planOf([anna, tina]), "email", MON_11, { exclude });
  assert.deepEqual(both.recipients, ["anna@firma.test"]);
  assert.deepEqual(both.skipped.map((x) => x.name), ["Tina"]);
  assert.equal(both.fallback, false);

  const onlyTina = planOf([tina], { fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" });
  const fb = oncall.recipientsFor(onlyTina, "email", MON_11, { exclude });
  assert.deepEqual(fb.recipients, ["zentrale@firma.test"]);
  assert.equal(fb.fallback, true);
  assert.deepEqual(fb.skipped.map((x) => x.name), ["Tina"]);

  const none = oncall.recipientsFor(planOf([tina]), "email", MON_11, { exclude });
  assert.equal(none.nobody, true);
  assert.deepEqual(none.skipped.map((x) => x.name), ["Tina"]);

  const fbRestricted = oncall.recipientsFor(planOf([tina], { fallback_name: "Tina", fallback_email: "tech@firma.test" }), "email", MON_11, { exclude });
  assert.equal(fbRestricted.nobody, true, "auch ein beschränkter Rückfall-Empfänger zählt nicht");

  // Ohne exclude: unverändert (Rückwärtsverträglichkeit, off).
  const plain = oncall.recipientsFor(planOf([anna, tina]), "email", MON_11);
  assert.deepEqual(plain.recipients, ["anna@firma.test", "tech@firma.test"]);
  assert.deepEqual(plain.skipped, []);
});

// --- Laufzeit: Eskalation, Protokoll, Meldung einmal am Tag ---------------------------------------------
const escalation = require("./lib/escalation");
const notifier = require("./lib/alert-notifier");
const oncallScope = require("./lib/oncall-scope");
const T0 = Date.parse("2026-12-07T10:00:00Z");

function fakeDb({ stages, plan, shifts }) {
  const fires = [];
  const log = [];
  const notices = new Map();
  let nextId = 1;
  return {
    fires, log, notices,
    async query(sql, p = []) {
      if (/FROM rmm_notification_stages/.test(sql)) return { rows: stages };
      if (/FROM rmm_oncall_plans WHERE id = ANY/.test(sql)) return { rows: [plan] };
      if (/FROM rmm_oncall_shifts/.test(sql)) return { rows: shifts };
      if (/FROM rmm_oncall_overrides/.test(sql)) return { rows: [] };
      if (/^\s*SELECT id, alert_id, rule_id, stage_no/.test(sql)) return { rows: fires.map((f) => ({ ...f })) };
      if (/INSERT INTO rmm_escalation_fires/.test(sql)) {
        const row = { id: nextId++, alert_id: p[0], rule_id: p[1], stage_no: p[2], kind: p[3], status: "sending", attempts: 1 };
        fires.push(row);
        return { rows: [{ id: row.id, attempts: 1 }] };
      }
      if (/UPDATE rmm_escalation_fires SET status = \$2/.test(sql)) { Object.assign(fires.find((x) => x.id === p[0]), { status: p[1], channel: p[2], recipients: p[3], target_label: p[4], detail: p[5], updated_at: new Date(T0) }); return { rows: [] }; }
      if (/UPDATE rmm_oncall_plans SET last_unstaffed_at/.test(sql)) return { rows: [] };
      if (/INSERT INTO rmm_notification_log/.test(sql)) { log.push({ kind: p[2], detail: p[4] }); return { rows: [] }; }
      if (/count\(\*\)::int AS n FROM rmm_notification_log/.test(sql)) return { rows: [{ n: 0 }] };
      if (/INSERT INTO rmm_oncall_restricted_notices/.test(sql)) {
        const k = `${p[0]}|${p[1]}`;
        if (notices.has(k) && notices.get(k) >= p[2]) return { rows: [], rowCount: 0 };
        notices.set(k, p[2]);
        return { rows: [{ ok: 1 }], rowCount: 1 };
      }
      if (/DELETE FROM rmm_oncall_restricted_notices/.test(sql)) { notices.delete(`${p[0]}|${p[1]}`); return { rows: [], rowCount: 1 }; }
      throw new Error(`unerwartete Abfrage: ${sql.slice(0, 90)}`);
    },
  };
}
const ruleRow = { id: 1, name: "Kritisch", enabled: true, customer_id: null, min_severity: "error", channel: "email", notify_resolved: true, created_at: "2026-12-01T00:00:00Z" };
const alertRow = { id: 7, customer_id: 33, customer_name: "Muster GmbH", device_name: "SRV-01", general_device_id: 5, title: "Dienst steht", severity: "critical", status: "open", opened_at: new Date(T0).toISOString(), kind: "" };
const STAGE2 = [{ rule_id: 1, stage_no: 1, delay_minutes: 0, channel: "email", target: "oncall", recipients: "", plan_id: 3 }];
const PLAN = { id: 3, name: "Technik", fallback_name: "", fallback_email: "", fallback_phone: "" };
const SH = (name, email) => ({ plan_id: 3, person_name: name, email, phone: "", weekdays: [1, 2, 3, 4, 5, 6, 7], start_minute: 0, end_minute: 0 });

function chainDeps(session, extra = {}) {
  const mails = [], audits = [], notices = [];
  return {
    mails, audits, notices,
    d: {
      notifier, now: new Date(T0), baseUrl: "https://doku.example.test", env: {}, owners: session,
      stackMail: { sendMail: async (m) => { mails.push(m); return { ok: true }; }, notify: async (n) => { notices.push(n); return { ok: true, sent: 1 }; } },
      haltState: async () => ({ all: false, scripts: false }),
      logAudit: async (_db, a) => { audits.push(a); },
      ...extra,
    },
  };
}

test("Eskalation: beschränkte Person im Dienst wird übersprungen, die andere alarmiert; Protokoll nennt es; Meldung an Unbeschränkte", async () => {
  mode = "on";
  const db = fakeDb({ stages: STAGE2, plan: PLAN, shifts: [SH("Anna", "anna@firma.test"), SH("Tina", "tech@firma.test")] });
  const x = chainDeps(ownerSession());
  await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.deepEqual(x.mails.map((m) => m.to), [["anna@firma.test"]], "Tina bekommt nichts");
  assert.match(x.audits[0].detail, /übersprungen \(beschränktes Konto\): Tina/);
  assert.match(db.fires[0].detail, /beschränktes Konto/);
  assert.equal(x.notices.length, 1);
  assert.equal(x.notices[0].event, "doku.oncall_restricted");
  assert.equal(x.notices[0].customerId, undefined, "ohne Kundenkennung: settings nimmt nur Unbeschränkte");
  assert.match(x.notices[0].text, /Technik/);
  assert.match(x.notices[0].text, new RegExp(TECH));
});

test("Eskalation: nur beschränkte Person im Dienst ⇒ wie leere Schicht (unzugestellt, Plan-Warnung, Protokoll), nächste Stufe läuft weiter", async () => {
  mode = "on";
  const stages = [...STAGE2, { rule_id: 1, stage_no: 2, delay_minutes: 15, channel: "email", target: "fixed", recipients: "chef@firma.test", plan_id: null }];
  const db = fakeDb({ stages, plan: PLAN, shifts: [SH("Tina", "tech@firma.test")] });
  const x = chainDeps(ownerSession());
  await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.equal(x.mails.length, 0);
  assert.equal(db.fires[0].status, "unstaffed");
  assert.match(db.fires[0].detail, /beschränktes Konto/);
  assert.ok(db.log.some((l) => l.kind === "stage" && /beschränktes Konto/.test(l.detail)), "im Zustellprotokoll");
  assert.equal(x.audits[0].result, "error");
  // Stufe 2 (feste Empfänger) kommt wie bei leerer Schicht nach ihrer Wartezeit.
  const later = chainDeps(ownerSession(), { now: new Date(T0 + 16 * 60000) });
  await escalation.runChain(db, [ruleRow], [alertRow], later.d);
  assert.deepEqual(later.mails.map((m) => m.to), [["chef@firma.test"]]);
});

test("Eskalation: Rückfall-Empfänger übernimmt, wenn die einzige Person im Dienst beschränkt ist", async () => {
  mode = "on";
  const db = fakeDb({ stages: STAGE2, plan: { ...PLAN, fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" }, shifts: [SH("Tina", "tech@firma.test")] });
  const x = chainDeps(ownerSession());
  await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.deepEqual(x.mails.map((m) => m.to), [["zentrale@firma.test"]]);
  assert.match(db.fires[0].target_label, /Rückfall-Empfänger/);
});

test("Eskalation: settings ohne Verzeichnis ⇒ Stufe wird zurückgestellt (nichts beansprucht, nächster Takt prüft neu)", async () => {
  mode = "on";
  const db = fakeDb({ stages: STAGE2, plan: PLAN, shifts: [SH("Anna", "anna@firma.test")] });
  const noDir = createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session();
  const x = chainDeps(noDir);
  const r = await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.equal(x.mails.length, 0);
  assert.equal(db.fires.length, 0, "keine Stufe beansprucht");
  assert.equal(r.held, 1);
  // Nächster Takt, settings wieder da: die Stufe geht raus.
  const x2 = chainDeps(ownerSession());
  await escalation.runChain(db, [ruleRow], [alertRow], x2.d);
  assert.deepEqual(x2.mails.map((m) => m.to), [["anna@firma.test"]]);
});

// Review Nr. 3: Stille darf es nie geben. Ohne Kundenkreis wird eine Stufe nur kurz zurückgestellt (HOLD_MAX_MS ab
// Fälligkeit), danach geht sie an den Rückfall-Empfänger, sonst gilt „unbesetzt“ (die nächste Stufe folgt).
const noDirSession = () => createOwnerScopes({ scopes, fetchUsers: async () => null, mode: () => mode, log: quiet }).session();
const LATE = () => new Date(T0 + oncallScope.HOLD_MAX_MS + 60000);

test("Eskalation ohne Kundenkreis: innerhalb der Frist zurückgestellt, danach Rückfall-Empfänger mit Vermerk (nie Stille)", async () => {
  mode = "on";
  const plan = { ...PLAN, fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" };
  const db = fakeDb({ stages: STAGE2, plan, shifts: [SH("Anna", "anna@firma.test")] });
  const early = chainDeps(noDirSession(), { now: new Date(T0 + oncallScope.HOLD_MAX_MS - 1000) });
  assert.equal((await escalation.runChain(db, [ruleRow], [alertRow], early.d)).held, 1, "kurz nach Fälligkeit: noch zurückgestellt");
  assert.equal(db.fires.length, 0);
  const late = chainDeps(noDirSession(), { now: LATE() });
  const r = await escalation.runChain(db, [ruleRow], [alertRow], late.d);
  assert.equal(r.held, 0);
  assert.deepEqual(late.mails.map((m) => m.to), [["zentrale@firma.test"]], "nur der Rückfall-Empfänger, nicht der Plan");
  assert.match(db.fires[0].detail, /Kundenkreis nicht prüfbar/);
  assert.match(db.fires[0].target_label, /Rückfall-Empfänger/);
  assert.match(late.audits[0].detail, /Kundenkreis nicht prüfbar/);
});

test("Eskalation ohne Kundenkreis und ohne Rückfall: nach der Frist \"unbesetzt\" mit Vermerk, nächste Stufe läuft weiter", async () => {
  mode = "on";
  const stages = [...STAGE2, { rule_id: 1, stage_no: 2, delay_minutes: 15, channel: "email", target: "fixed", recipients: "chef@firma.test", plan_id: null }];
  const db = fakeDb({ stages, plan: PLAN, shifts: [SH("Anna", "anna@firma.test")] });
  const x = chainDeps(noDirSession(), { now: LATE() });
  await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.equal(x.mails.length, 0);
  assert.equal(db.fires[0].status, "unstaffed");
  assert.match(db.fires[0].detail, /Kundenkreis nicht prüfbar/);
  assert.equal(x.audits[0].result, "error");
  const later = chainDeps(noDirSession(), { now: new Date(LATE().getTime() + 16 * 60000) });
  await escalation.runChain(db, [ruleRow], [alertRow], later.d);
  assert.deepEqual(later.mails.map((m) => m.to), [["chef@firma.test"]]);
});

test("Eskalation: Einträge nur mit Rufnummer sind nie \"nicht prüfbar\" — auch ohne settings werden sie sofort alarmiert", async () => {
  mode = "on";
  const db = fakeDb({ stages: [{ ...STAGE2[0], channel: "sms" }], plan: PLAN, shifts: [{ ...SH("", ""), phone: "+491701234567" }] });
  const x = chainDeps(noDirSession());
  const r = await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.equal(r.held, 0, "nicht zurückgestellt");
  assert.equal(db.fires.length, 1);
});

test("Eskalation ohne Kundenkreis: der Wechsel wird je Stufe nach ihrer Fälligkeit gerechnet, nicht ab dem Start von doku", async () => {
  mode = "on";
  const db = fakeDb({ stages: STAGE2, plan: { ...PLAN, fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" }, shifts: [SH("Anna", "anna@firma.test")] });
  // Alarm seit einer Stunde offen, doku startet jetzt ohne settings: die Frist ist längst um, kein weiteres Zurückstellen.
  const old = { ...alertRow, opened_at: new Date(T0 - 3600000).toISOString() };
  const x = chainDeps(noDirSession(), { now: new Date(T0) });
  await escalation.runChain(db, [ruleRow], [old], x.d);
  assert.deepEqual(x.mails.map((m) => m.to), [["zentrale@firma.test"]]);
});

test("Eskalation: off wie bisher (beide bekommen die Stufe, keine Meldung, kein Verzeichnisabruf); ohne Sitzung auch", async () => {
  mode = "off";
  const db = fakeDb({ stages: STAGE2, plan: PLAN, shifts: [SH("Anna", "anna@firma.test"), SH("Tina", "tech@firma.test")] });
  const x = chainDeps(ownerSession());
  await escalation.runChain(db, [ruleRow], [alertRow], x.d);
  assert.deepEqual(x.mails.map((m) => m.to), [["anna@firma.test", "tech@firma.test"]]);
  assert.equal(x.notices.length, 0);
  mode = "on";
  const db2 = fakeDb({ stages: STAGE2, plan: PLAN, shifts: [SH("Tina", "tech@firma.test")] });
  const x2 = chainDeps(null);
  await escalation.runChain(db2, [ruleRow], [alertRow], x2.d);
  assert.deepEqual(x2.mails.map((m) => m.to), [["tech@firma.test"]], "nicht verdrahtet = wie bisher");
});

test("Meldung: je Plan und Konto höchstens einmal am Tag (zweiter Alarm am selben Tag still, am nächsten Tag wieder); Fehlschlag gibt den Tag frei", async () => {
  mode = "on";
  const db = fakeDb({ stages: STAGE2, plan: PLAN, shifts: [SH("Anna", "anna@firma.test"), SH("Tina", "tech@firma.test")] });
  const x = chainDeps(ownerSession());
  const plan = { id: 3, name: "Technik", shifts: [SH("Tina", "tech@firma.test")], overrides: [], fallback_name: "", fallback_email: "", fallback_phone: "" };
  const entries = [{ name: "Tina", accounts: [TECH] }];
  const send = (now, stackMail) => oncallScope.noticeRestricted(db, plan, entries, { stackMail: stackMail || x.d.stackMail, now, baseUrl: "https://doku.example.test", log: quiet });
  assert.equal((await send(new Date(T0))).sent, 1);
  assert.equal((await send(new Date(T0 + 3600000))).sent, 0, "am selben Berliner Tag nicht noch einmal");
  assert.equal(x.notices.length, 1);
  assert.equal((await send(new Date(T0 + 24 * 3600000))).sent, 1, "nächster Tag");
  const failing = { notify: async () => ({ ok: false, reason: "settings aus" }) };
  assert.equal((await send(new Date(T0 + 48 * 3600000), failing)).sent, 0);
  assert.equal((await send(new Date(T0 + 48 * 3600000 + 60000))).sent, 1, "nach Fehlschlag am selben Tag erneut versucht");
});

test("scanPlans: findet später beschränkte Einträge in allen Plänen und meldet je Plan und Konto einmal", async () => {
  mode = "on";
  const db = fakeDb({ stages: [], plan: PLAN, shifts: [SH("Anna", "anna@firma.test"), SH("Tina", "tech@firma.test")] });
  db.query = ((orig) => async (sql, p) => (/SELECT id FROM rmm_oncall_plans/.test(sql) ? { rows: [{ id: 3 }] } : orig(sql, p)))(db.query.bind(db));
  const x = chainDeps(ownerSession());
  const a = await oncallScope.scanPlans(db, { owners: ownerSession(), stackMail: x.d.stackMail, now: new Date(T0), baseUrl: "https://doku.example.test", log: quiet });
  assert.deepEqual([a.plans, a.restricted, a.sent], [1, 1, 1]);
  const b = await oncallScope.scanPlans(db, { owners: ownerSession(), stackMail: x.d.stackMail, now: new Date(T0 + 600000), baseUrl: "https://doku.example.test", log: quiet });
  assert.equal(b.sent, 0);
  mode = "off";
  const c = await oncallScope.scanPlans(db, { owners: ownerSession(), stackMail: x.d.stackMail, now: new Date(T0 + 48 * 3600000), baseUrl: "https://doku.example.test", log: quiet });
  assert.equal(c.sent, 0);
  mode = "on";
});

// --- Verdrahtung --------------------------------------------------------------------------------------
test("Verdrahtung: Takt reicht die Sitzung an die Kette, engines hängt Sitzung und Tagesprüfung an; Migration, Editor, Ereigniskatalog", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  assert.match(read("lib/alert-notifier.js"), /owners: owners/);
  const engines = read("rmm/engines.js");
  assert.match(engines, /oncall-routes"\)\.register\(app, \{[^}]*ownerSession/);
  assert.match(engines, /oncall-scope"\)\.scanPlans/);
  const mig = fs.readdirSync(path.join(__dirname, "migrations")).filter((f) => /^2026120812\d\d_.*oncall.*\.sql$/.test(f));
  assert.equal(mig.length, 1);
  assert.match(read(`migrations/${mig[0]}`), /CREATE TABLE IF NOT EXISTS rmm_oncall_restricted_notices[\s\S]*PRIMARY KEY \(plan_id, account\)/);
  const ui = read("public/rmm-oncall-ui.js");
  assert.match(ui, /beschränkt, wird nicht alarmiert/);
  assert.match(ui, /restricted-accounts/);
  assert.match(read("lib/oncall-scope.js"), /EVENT = "doku\.oncall_restricted"/); // Katalog: scripts/test/notify-catalog.test.js
});
