const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createInternalAuthMiddleware,
  buildSummaryWhere,
  summaryUrl,
  searchEntryUrl,
} = require("../lib/customersInternal");

// `state` wird von der Middleware zur Laufzeit befüllt -- der Aufrufer liest state.status/state.ended
// erst NACH mw(req, res, next), nicht per Destructuring vorher (das würde nur den Startwert einfrieren).
function fakeReqRes(headerValue) {
  const req = { header: (n) => (n === "X-Internal-Auth" ? headerValue : undefined) };
  const state = { status: null, body: null, ended: false };
  const res = {
    status(c) {
      state.status = c;
      return this;
    },
    json(b) {
      state.body = b;
      return this;
    },
    type() {
      return this;
    },
    send(b) {
      state.body = b;
      return this;
    },
    end() {
      state.ended = true;
      return this;
    },
  };
  return { req, res, state };
}

test("createInternalAuthMiddleware antwortet mit 404, wenn kein CUSTOMERS_INTERNAL_SECRET konfiguriert ist", () => {
  const mw = createInternalAuthMiddleware("");
  const { req, res, state } = fakeReqRes("irgendwas");
  let nextCalled = false;
  mw(req, res, () => (nextCalled = true));
  assert.equal(state.status, 404);
  assert.equal(state.ended, true);
  assert.equal(nextCalled, false);
});

test("createInternalAuthMiddleware antwortet mit 403, wenn das Secret nicht passt", () => {
  const mw = createInternalAuthMiddleware("geheim");
  const { req, res, state } = fakeReqRes("falsch");
  let nextCalled = false;
  mw(req, res, () => (nextCalled = true));
  assert.equal(state.status, 403);
  assert.equal(nextCalled, false);
});

test("createInternalAuthMiddleware lässt bei passendem Secret durch (ruft next auf)", () => {
  const mw = createInternalAuthMiddleware("geheim");
  const { req, res, state } = fakeReqRes("geheim");
  let nextCalled = false;
  mw(req, res, () => (nextCalled = true));
  assert.equal(nextCalled, true);
  assert.equal(state.status, null, "bei Erfolg darf die Middleware selbst keine Antwort schicken");
});

test("createInternalAuthMiddleware vergleicht auch bei unterschiedlicher Länge sicher (kein Crash)", () => {
  const mw = createInternalAuthMiddleware("ein-laengeres-geheimnis");
  const { req, res, state } = fakeReqRes("kurz");
  mw(req, res, () => {});
  assert.equal(state.status, 403);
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
