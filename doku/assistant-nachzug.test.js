// Nachzug W4 C1–C4 (doku-Assistent): Suche wird wirklich bedient, Lesende bekommen keine
// Schreibaktionen (auch nicht, wenn das Modell trotzdem eine liefert), der Kopf-Kunde reist als
// zentrale Kennung mit und wird im Kreis des Aufrufers aufgelöst. Keine LLM-Aufrufe: das Modell ist
// eine Attrappe mit fester Antwort, festgehalten wird nur der Prompt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { headerUtf8 } = require("@emha/stack-core/http");
const serviceAuth = require("@emha/stack-core/service-auth");
const handoff = require("@emha/stack-core/assistant-handoff");
const { CHECK_TYPES } = require("./rmm/checks");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const CB = "bbbbbbbb-0000-4000-8000-00000000000b";
const LOCAL = { [CA]: 1, [CB]: 2 };
const { nurA, unbeschraenkt } = kit.ACCOUNTS;

const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (centrals) => centrals.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA),
  enforce: () => "on",
  onDeny: () => {},
});

const quiet = async (fn) => {
  const w = console.warn; const e = console.error; const i = console.info;
  console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try { return await fn(); } finally { console.warn = w; console.error = e; console.info = i; }
};

// Baut die Assistent-Routen mit Attrappen. reply = feste Modellantwort (Objekt → JSON).
function setup({ canWrite = false, reboot = false, reply = { understood: false, message: "ok" }, searchHits = [] } = {}) {
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "test-nur-attrappe";
  const seen = { system: "", searches: [] };
  const pool = { query: async (sql, p) => {
    if (/SELECT id FROM customers WHERE central_id = \$1/.test(sql)) return { rows: LOCAL[p[0]] ? [{ id: LOCAL[p[0]] }] : [] };
    if (/SELECT id, name FROM customers WHERE deleted_at IS NULL/.test(sql)) {
      const all = [{ id: 1, name: "Kunde A" }, { id: 2, name: "Kunde B" }];
      if (/AND FALSE/.test(sql)) return { rows: [] };
      const m = /id IN \(([\d,]+)\)/.exec(sql);
      return { rows: m ? all.filter((c) => m[1].split(",").map(Number).includes(c.id)) : all };
    }
    return { rows: [] };
  } };
  const handlers = {};
  const fakeApp = { get: (p, ...fns) => { handlers[`GET ${p}`] = fns.at(-1); }, post: (p, ...fns) => { handlers[`POST ${p}`] = fns.at(-1); } };
  const set = new Set(reboot ? ["rmm.command.reboot"] : []);
  require("./routes/assistant")(fakeApp, {
    ASSISTANT_HANDOFF: { ...handoff, createCatalogClient: () => ({ forUser: async () => [] }) },
    SERVICE_READY: false, DEVICE_TYPES: ["switch", "server"], DOMAIN: "example.test", currentUser: () => "t",
    anthropic: { messages: { create: async (args) => { seen.system = args.system; return { content: [{ text: JSON.stringify(reply) }] }; } } },
    getPermissions: () => ({ set, canWrite }), headerUtf8, pool, serviceAuth,
    hasPermission: () => false,
    globalSearch: async (q, opts) => { seen.searches.push({ q, opts }); return searchHits; },
  });
  const call = async (key, account, body = {}) => {
    const h = Object.fromEntries(Object.entries(kit.headersFor(account)).map(([k, v]) => [k.toLowerCase(), v]));
    const req = { method: key.split(" ")[0], path: key.split(" ")[1], ip: "10.0.0.7", query: {}, body, headers: h,
      get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()] };
    req.scope = await scopes.forUser(account.username, account.groups);
    const res = { statusCode: 200, body: undefined };
    res.status = (c) => { res.statusCode = c; return res; };
    res.set = () => res;
    res.json = (b) => { res.body = b; return res; };
    await quiet(() => handlers[key](req, res));
    return res;
  };
  const interpret = (account, body) => call("POST /api/assistant/interpret", account, { message: "Bitte", ...body });
  const profile = (account) => call("GET /api/assistant/profile", account);
  return { seen, interpret, profile };
}

test("C1: Suche ist eine Aktion im Prompt und wird mit Treffern (Link) beantwortet, im Kreis des Aufrufers", async () => {
  const hits = [
    { type: "Rack-Gerät", label: "sw-core-01", customerName: "Kunde A", link: "/kunden/1#geraet-4" },
    { type: "Kunde", label: "böse", link: "//fremd.example/x" },
    { type: "Kunde", label: "böse2", link: "javascript:void(0)" },
  ];
  const s = setup({ reply: { understood: true, action: "search", params: { query: "sw-core-01" } }, searchHits: hits });
  const res = await s.interpret(nurA, {});
  assert.match(s.seen.system, /- search: query/);
  assert.equal(res.body.understood, true);
  assert.equal(res.body.source, "search");
  assert.deepEqual(res.body.results.map((r) => r.link), ["/kunden/1#geraet-4"], "nur Links innerhalb der App");
  assert.equal(s.seen.searches.length, 1);
  assert.equal(s.seen.searches[0].q, "sw-core-01");
  const sc = s.seen.searches[0].opts.scope;
  assert.equal(sc.has(1), true);
  assert.equal(sc.has(2), false, "Suche läuft im Kreis des Aufrufers");
  // Kein Suchbegriff → Rückfrage, keine Suche.
  const s2 = setup({ reply: { understood: true, action: "search", params: { query: " " } } });
  const r2 = await s2.interpret(nurA, {});
  assert.equal(r2.body.understood, false);
  assert.equal(s2.seen.searches.length, 0);
  // Profil bietet die Suche an — und der Prompt kennt sie (kein Angebot ohne Bedienung).
  const prof = await s.profile(nurA);
  assert.ok(prof.body.capabilities.some((c) => c.key === "search"));
});

test("C2: Lesende sehen keine Schreibaktionen; eine trotzdem gelieferte wird abgelehnt", async () => {
  const s = setup({ canWrite: false, reply: { understood: true, action: "rename_device", description: "x", params: { device_id: 4, name: "neu" } } });
  const res = await s.interpret(unbeschraenkt, {});
  for (const k of ["create_connection", "delete_connection", "rename_device", "add_device", "prepare_reboot"]) {
    assert.ok(!s.seen.system.includes(`- ${k}:`), `${k} nicht im Prompt`);
  }
  assert.match(s.seen.system, /Du darfst hier nur lesen\./);
  assert.deepEqual(res.body, { understood: false, message: "Du darfst hier nur lesen." });
  assert.equal(res.body.api, undefined, "kein Vorschlag mit API-Aufruf");

  // Neustart ohne Recht: ebenso abgelehnt, auch mit Schreibrecht.
  const r = setup({ canWrite: true, reply: { understood: true, action: "prepare_reboot", params: { agent_id: 3, type: "REBOOT" } } });
  const rr = await r.interpret(unbeschraenkt, {});
  assert.ok(!r.seen.system.includes("- prepare_reboot:"));
  assert.equal(rr.body.understood, false);

  // Mit Schreibrecht: Aktion im Prompt und Vorschlag wie bisher.
  const w = setup({ canWrite: true, reply: { understood: true, action: "rename_device", description: "x", params: { device_id: 4, name: "neu" } } });
  const wr = await w.interpret(unbeschraenkt, {});
  assert.match(w.seen.system, /- rename_device:/);
  assert.ok(!w.seen.system.includes("Du darfst hier nur lesen."));
  assert.equal(wr.body.understood, true);
  assert.equal(wr.body.api.path, "/api/devices/4");

  // Profil: Lesende ohne Schreib-Fähigkeiten und ohne Neustart-Beispiel.
  const prof = (await s.profile(unbeschraenkt)).body;
  assert.ok(!prof.capabilities.some((c) => c.risk !== "read"));
  assert.ok(!prof.examples.some((e) => /Neustart/.test(e)));
  assert.ok(!/Änderungen/.test(prof.intro));
});

test("C3: Kopf-Kunde (zentrale Kennung) grenzt ein, fremder zählt wie keiner; Prompt verbietet Aktionsnamen", async () => {
  const s = setup();
  await s.interpret(nurA, { context: { customer: CA } });
  assert.doesNotMatch(s.seen.system, /KEIN KUNDE GEÖFFNET/, "eigener Kopf-Kunde zählt als Kunde im Blick");
  assert.match(s.seen.system, /NIE interne Aktionsnamen/);
  await s.interpret(nurA, { context: { customer: CB } });
  assert.match(s.seen.system, /KEIN KUNDE GEÖFFNET/, "fremder Kopf-Kunde zählt wie keiner");
  assert.doesNotMatch(s.seen.system, /Kunde B/);
  await s.interpret(nurA, { context: { customer: "kein-uuid" } });
  assert.match(s.seen.system, /KEIN KUNDE GEÖFFNET/);
  // Widget-Seite (nur die zentrale Kennung reist mit): shared/assistant-widget.test.js.
});

test("C4: kurze Texte (Profil-Einleitung, Laufwerks-Check)", async () => {
  const s = setup({ canWrite: true });
  const prof = (await s.profile(unbeschraenkt)).body;
  assert.ok(prof.intro.length <= 110, `Einleitung kurz (${prof.intro.length})`);
  assert.ok(CHECK_TYPES.disk_free_percent.label.length <= 32, CHECK_TYPES.disk_free_percent.label);
  assert.match(CHECK_TYPES.disk_free_percent.label, /%/);
  assert.match(CHECK_TYPES.disk_free_percent.label, /GB/);
});
