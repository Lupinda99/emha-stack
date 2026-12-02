const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createInternalAuthMiddleware,
  buildSummaryWhere,
  summaryUrl,
  searchEntryUrl,
} = require("../lib/customersInternal");

const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("know");

// `state` wird von der Middleware zur Laufzeit befüllt -- der Aufrufer liest state.status/state.ended
// erst NACH mw(req, res, next), nicht per Destructuring vorher (das würde nur den Startwert einfrieren).
function fakeReqRes(headers) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method: "GET", path: "/api/internal/x", header: (n) => lower[String(n).toLowerCase()] };
  const state = { status: null, body: null, ended: false };
  const res = {
    status(c) { state.status = c; return this; },
    json(b) { state.body = b; return this; },
    type() { return this; },
    send(b) { state.body = b; return this; },
    end() { state.ended = true; return this; },
  };
  return { req, res, state };
}

// Seit vf-w3b-auth nur noch Dienst-Tokens: ohne eigenen Schlüssel 404, sonst 403 ohne gültiges Token.
test("createInternalAuthMiddleware antwortet mit 404, wenn know keinen Dienst-Schlüssel hat", () => {
  kit.uninstall("know");
  try {
    const mw = createInternalAuthMiddleware();
    const { req, res, state } = fakeReqRes(kit.headers("tickets", "know"));
    let nextCalled = false;
    mw(req, res, () => (nextCalled = true));
    assert.equal(state.status, 404);
    assert.equal(state.ended, true);
    assert.equal(nextCalled, false);
  } finally {
    kit.install("know");
  }
});

test("createInternalAuthMiddleware: das alte Geheimnis allein öffnet nichts mehr (403)", () => {
  const mw = createInternalAuthMiddleware();
  const { req, res, state } = fakeReqRes({ "X-Internal-Auth": "geheim", "X-Stack-Caller": "tickets" });
  let nextCalled = false;
  mw(req, res, () => (nextCalled = true));
  assert.equal(state.status, 403);
  assert.equal(nextCalled, false);
});

test("createInternalAuthMiddleware lässt ein gültiges Token durch (ruft next auf)", () => {
  const mw = createInternalAuthMiddleware(() => ["tickets"]);
  const { req, res, state } = fakeReqRes(kit.headers("tickets", "know"));
  let nextCalled = false;
  mw(req, res, () => (nextCalled = true));
  assert.equal(nextCalled, true);
  assert.equal(state.status, null, "bei Erfolg darf die Middleware selbst keine Antwort schicken");
});

test("createInternalAuthMiddleware: Pfad ohne Eintrag in der Absender-Tabelle → 403, auch mit gültigem Token", () => {
  const { req, res, state } = fakeReqRes(kit.headers("tickets", "know"));
  let nextCalled = false;
  createInternalAuthMiddleware()(req, res, () => (nextCalled = true));
  assert.equal(nextCalled, false);
  assert.equal(state.status, 403);
});

test("createInternalAuthMiddleware: Token für eine andere App oder von einem nicht erlaubten Absender → 403", () => {
  const wrongAud = fakeReqRes(kit.headers("tickets", "doku"));
  createInternalAuthMiddleware()(wrongAud.req, wrongAud.res, () => {});
  assert.equal(wrongAud.state.status, 403);
  const notAllowed = fakeReqRes(kit.headers("go", "know"));
  createInternalAuthMiddleware(() => ["tickets"])(notAllowed.req, notAllowed.res, () => {});
  assert.equal(notAllowed.state.status, 403);
});

test("buildSummaryWhere ohne Namen filtert nur auf customer_central_id", () => {
  const where = buildSummaryWhere("c-1", undefined);
  assert.equal(where.sql, "customer_central_id = $1");
  assert.deepEqual(where.params, ["c-1"]);
});

test("buildSummaryWhere mit Namen matcht zusätzlich per normalisiertem Freitextnamen", () => {
  const where = buildSummaryWhere("c-1", "  ACME GmbH  ");
  assert.equal(where.sql, "(customer_central_id = $1 OR lower(trim(customer)) = lower(trim($2)))");
  assert.deepEqual(where.params, ["c-1", "ACME GmbH"]);
});

test("buildSummaryWhere behandelt einen reinen Leerzeichen-Namen wie 'kein Name'", () => {
  const where = buildSummaryWhere("c-1", "   ");
  assert.equal(where.sql, "customer_central_id = $1");
  assert.deepEqual(where.params, ["c-1"]);
});

test("summaryUrl bevorzugt den Namen als Query-Parameter, wenn vorhanden", () => {
  const url = summaryUrl("https://know.example.test", "c-1", "ACME GmbH");
  assert.equal(url, "https://know.example.test/?customer=ACME%20GmbH");
});

test("summaryUrl fällt ohne Namen auf ?customer=<centralId> zurück (einheitliche Deep-Link-Konvention)", () => {
  const url = summaryUrl("https://know.example.test/", "c-1", undefined);
  assert.equal(url, "https://know.example.test/?customer=c-1");
});

test("searchEntryUrl verlinkt auf den Eintrag per Query-Parameter", () => {
  const url = searchEntryUrl("https://know.example.test", 42);
  assert.equal(url, "https://know.example.test/?entry=42");
});
