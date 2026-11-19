const test = require("node:test");
const assert = require("node:assert/strict");
const { wrapRouteMethods, errorHandler } = require("@emha/stack-core/route-safety");

// Minimaler App-Ersatz: merkt sich die registrierten Handler, statt einen Server zu starten.
function fakeApp() {
  const registered = {};
  const app = {};
  for (const m of ["get", "post", "put", "patch", "delete"]) {
    app[m] = (routePath, ...handlers) => {
      if (handlers.length === 0) return `setting:${routePath}`; // app.get("name") liest eine Einstellung
      registered[`${m} ${routePath}`] = handlers;
      return app;
    };
  }
  return { app, registered };
}

function fakeRes() {
  return {
    code: null,
    body: null,
    contentType: null,
    headersSent: false,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    type(t) { this.contentType = t; return this; },
    send(b) { this.body = b; return this; },
  };
}

function fakeReq({ path = "/s/abc/reveal", accept = "", contentType = "" } = {}) {
  return { path, get: (h) => (h.toLowerCase() === "accept" ? accept : h.toLowerCase() === "content-type" ? contentType : "") };
}

test("ein synchroner Handler bleibt synchron — kein await, keine Mikrotask-Grenze", () => {
  const { app, registered } = fakeApp();
  wrapRouteMethods(app);
  const steps = [];
  app.post("/s/:id/reveal", (req, res) => {
    // steht stellvertretend fuer den Lese-und-Loesch-Block in secrets.reveal()
    steps.push("lesen");
    steps.push("loeschen");
  });
  registered["post /s/:id/reveal"][0]({}, fakeRes(), () => {});
  // Direkt nach der Rueckkehr, noch vor jeder Mikrotask: der Handler ist komplett durchgelaufen.
  assert.deepEqual(steps, ["lesen", "loeschen"]);
});

test("zwei gleichzeitige synchrone Aufrufe koennen sich nicht ueberholen", () => {
  const { app, registered } = fakeApp();
  wrapRouteMethods(app);
  const order = [];
  let counter = 0;
  app.post("/s/:id/reveal", () => {
    const seen = counter; // lesen
    order.push(`lesen:${seen}`);
    counter = seen + 1; // schreiben
    order.push(`schreiben:${counter}`);
  });
  const h = registered["post /s/:id/reveal"][0];
  h({}, fakeRes(), () => {});
  h({}, fakeRes(), () => {});
  assert.deepEqual(order, ["lesen:0", "schreiben:1", "lesen:1", "schreiben:2"]);
  assert.equal(counter, 2);
});

test("ein synchroner Wurf fliegt weiterhin synchron heraus (Express faengt ihn selbst)", () => {
  const { app, registered } = fakeApp();
  wrapRouteMethods(app);
  app.get("/kaputt", () => {
    throw new Error("intern");
  });
  assert.throws(() => registered["get /kaputt"][0]({}, fakeRes(), () => {}), /intern/);
});

test("eine abgelehnte Zusage aus einem async-Handler landet bei next(err)", async () => {
  const { app, registered } = fakeApp();
  wrapRouteMethods(app);
  app.get("/async", async () => {
    throw new Error("abgelehnt");
  });
  const passed = await new Promise((resolve) => {
    registered["get /async"][0]({}, fakeRes(), resolve);
  });
  assert.match(passed.message, /abgelehnt/);
});

test("Handler mit vier Parametern und Aufrufe ohne Handler bleiben unveraendert", () => {
  const { app, registered } = fakeApp();
  const errMw = (err, req, res, next) => next(err);
  wrapRouteMethods(app);
  app.get("/mit-fehler-mw", errMw);
  assert.equal(registered["get /mit-fehler-mw"][0], errMw);
  assert.equal(app.get("trust proxy"), "setting:trust proxy");
});

test("errorHandler gibt niemals etwas aus dem Fehlerobjekt heraus", () => {
  const res = fakeRes();
  // Ein Fehler, der alles enthaelt, was auf keinen Fall nach aussen darf.
  const err = new Error("SQLITE: SELECT ciphertext FROM secrets WHERE id = 'gEhEiM' — wrong_passphrase, attempt 7/10");
  err.stack = "at /app/lib/secrets.js:58";
  // So schickt reveal.js die Anfrage: JSON-Rumpf, also auch JSON-Antwort.
  errorHandler(err, fakeReq({ contentType: "application/json" }), res, () => {});
  assert.equal(res.code, 500);
  const out = JSON.stringify(res.body);
  for (const leak of ["SQLITE", "ciphertext", "secrets", "gEhEiM", "wrong_passphrase", "7/10", "/app/lib"]) {
    assert.ok(!out.includes(leak), `${leak} darf nicht in der Antwort stehen`);
  }
  assert.deepEqual(res.body, { error: "Ein interner Fehler ist aufgetreten." });
});

test("errorHandler behaelt ein echtes 4xx aus err.status, ohne dessen Meldung zu uebernehmen", () => {
  const res = fakeRes();
  const err = Object.assign(new SyntaxError("Unexpected token k in JSON at position 1"), { status: 400 });
  errorHandler(err, fakeReq({ contentType: "application/json" }), res, () => {});
  assert.equal(res.code, 400);
  assert.deepEqual(res.body, { error: "Ungültige Anfrage." });
});

test("errorHandler antwortet fuer dieselbe Ursache immer gleich — unabhaengig vom Fehler", () => {
  const antworten = [new Error("Geheimnis existiert nicht"), new Error("falsche Passphrase"), new TypeError("x")].map((e) => {
    const res = fakeRes();
    errorHandler(e, fakeReq(), res, () => {});
    return `${res.code}|${res.body}`;
  });
  assert.equal(new Set(antworten).size, 1, "unterschiedliche Fehler duerfen von aussen nicht unterscheidbar sein");
});

test("errorHandler waehlt JSON fuer /api und JSON-Anfragen, sonst Klartext", () => {
  const jsonRes = fakeRes();
  errorHandler(new Error("x"), fakeReq({ path: "/api/secrets" }), jsonRes, () => {});
  assert.deepEqual(jsonRes.body, { error: "Ein interner Fehler ist aufgetreten." });

  const textRes = fakeRes();
  errorHandler(new Error("x"), fakeReq({ path: "/s/abc" }), textRes, () => {});
  assert.equal(textRes.contentType, "text/plain");
  assert.equal(textRes.body, "Ein interner Fehler ist aufgetreten.");
});

test("errorHandler reicht weiter, wenn die Kopfzeilen schon raus sind", () => {
  const res = fakeRes();
  res.headersSent = true;
  let weitergereicht = null;
  errorHandler(new Error("zu spaet"), fakeReq(), res, (e) => (weitergereicht = e));
  assert.ok(weitergereicht, "eine halb gesendete Antwort darf nicht ueberschrieben werden");
  assert.equal(res.code, null);
});
