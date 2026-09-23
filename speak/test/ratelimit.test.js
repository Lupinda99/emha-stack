const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { limited, perUser, inFlight, inFlightCount, _reset } = require("../lib/ratelimit");

function fakeRes() {
  const res = new EventEmitter();
  res.code = null;
  res.body = null;
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test("limited lässt genau perMinute Anfragen je Schlüssel und Minute durch", () => {
  _reset();
  const now = 1_700_000_000_000;
  const results = [];
  for (let i = 0; i < 12; i++) results.push(limited("speak:moritz", 10, now));
  assert.deepEqual(results.slice(0, 10), Array(10).fill(false));
  assert.deepEqual(results.slice(10), [true, true]);
  assert.equal(limited("speak:moritz", 10, now + 60_000), false, "nächste Minute beginnt von vorn");
});

test("perUser antwortet mit 429 statt den Handler aufzurufen", () => {
  _reset();
  const mw = perUser(2, "speak", () => "moritz");
  let passed = 0;
  const res = fakeRes();
  for (let i = 0; i < 4; i++) mw({}, res, () => passed++);
  assert.equal(passed, 2);
  assert.equal(res.code, 429);
  assert.match(res.body.error, /Zu viele Anfragen/);
});

test("inFlight: max. zwei gleichzeitige Synthesen je Nutzer, dritte bekommt 429 mit Wartehinweis", () => {
  _reset();
  const mw = inFlight(2, "speak", (req) => req.user, "Bitte warten, eine Ansage wird gerade erzeugt");
  const moritz = { user: "moritz" };
  const a = fakeRes();
  const b = fakeRes();
  const c = fakeRes();
  let passed = 0;
  mw(moritz, a, () => passed++);
  mw(moritz, b, () => passed++);
  mw(moritz, c, () => passed++);
  assert.equal(passed, 2);
  assert.equal(c.code, 429);
  assert.equal(c.body.error, "Bitte warten, eine Ansage wird gerade erzeugt");
  assert.equal(inFlightCount("speak", "moritz"), 2);

  // Ein anderer Nutzer hat seinen eigenen Zähler.
  const other = fakeRes();
  let otherPassed = 0;
  mw({ user: "anna" }, other, () => otherPassed++);
  assert.equal(otherPassed, 1);

  // Sobald eine Antwort fertig ist, wird der Platz frei — auch bei doppeltem finish/close nur einmal.
  a.emit("finish");
  a.emit("close");
  assert.equal(inFlightCount("speak", "moritz"), 1);
  const d = fakeRes();
  mw(moritz, d, () => passed++);
  assert.equal(passed, 3);
  assert.equal(inFlightCount("speak", "moritz"), 2);

  // Abgebrochene Verbindung (nur close) gibt ebenfalls frei.
  b.emit("close");
  d.emit("finish");
  assert.equal(inFlightCount("speak", "moritz"), 0);
});

test("server.js: /api/speak ist mit In-Flight-Deckel und Minutenkontingent verdrahtet", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /app\.post\("\/api\/speak", \.\.\.speakLimits, async/);
  // Alle weiteren Routen, die kostenpflichtig synthetisieren, haengen am selben Deckel.
  for (const route of ["/api/library", "/api/library/:id/new-version", "/api/holiday-sets"]) {
    assert.match(src, new RegExp(`app\\.post\\("${route.replace(/\//g, "\\/")}", \\.\\.\\.speakLimits, async`), route);
  }
  assert.match(src, /rateLimit\.inFlight\(2, "speak", rateLimitKey, "Bitte warten, eine Ansage wird gerade erzeugt"\)/);
  assert.match(src, /rateLimit\.perUser\(10, "speak", rateLimitKey\)/);
  assert.match(src, /headerUtf8\(req, "X-Authentik-Username"\) \|\| currentUser\(req\)/, "Schlüssel ist der Authentik-Nutzername");
  // Das Dockerfile liegt nur im Arbeitsbaum, nicht im Image — in CI (Tests laufen im Container)
  // gibt es die Datei nicht, dann entfaellt nur diese eine Zusatzpruefung.
  const dockerfilePath = path.join(__dirname, "..", "Dockerfile");
  if (fs.existsSync(dockerfilePath)) {
    assert.match(fs.readFileSync(dockerfilePath, "utf8"), /^COPY lib \.\/lib$/m, "lib/ muss ins Image kopiert werden");
  }
});
