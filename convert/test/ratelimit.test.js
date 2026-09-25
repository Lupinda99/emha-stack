const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { limited, perUser, inFlight, _reset } = require("../lib/ratelimit");

function fakeRes() {
  return {
    code: null,
    body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

// inFlight braucht res.once("finish"/"close", ...), um sein Budget wieder freizugeben, sobald die
// Antwort raus ist — ein EventEmitter mit denselben zwei Methoden reicht als Test-Double.
function fakeResWithEvents() {
  return Object.assign(new EventEmitter(), fakeRes());
}

test("limited lässt genau perMinute Anfragen je Schlüssel und Minute durch", () => {
  _reset();
  const now = 1_700_000_000_000;
  const results = [];
  for (let i = 0; i < 5; i++) results.push(limited("upload:moritz", 3, now));
  assert.deepEqual(results, [false, false, false, true, true]);
  assert.equal(limited("upload:moritz", 3, now + 60_000), false, "nächste Minute beginnt von vorn");
  assert.equal(limited("upload:anna", 3, now), false, "anderer Nutzer hat eigenes Kontingent");
});

test("perUser: getrennte Töpfe je Route, 429 nach Überschreiten", () => {
  _reset();
  const key = () => "moritz";
  const uploadLimit = perUser(30, "upload", key);
  const ocrLimit = perUser(10, "ocr", key);
  let uploads = 0;
  let ocrs = 0;
  const res = fakeRes();
  for (let i = 0; i < 31; i++) uploadLimit({}, res, () => uploads++);
  assert.equal(uploads, 30);
  assert.equal(res.code, 429);
  assert.match(res.body.error, /Zu viele Anfragen/);
  const res2 = fakeRes();
  for (let i = 0; i < 11; i++) ocrLimit({}, res2, () => ocrs++);
  assert.equal(ocrs, 10, "OCR-Topf ist vom Upload-Topf unabhängig");
  assert.equal(res2.code, 429);
});

// A7-Audit (Ressourcen absichern): inFlight bremst nach gleichzeitigen statt nach zaehlbaren
// Anfragen je Minute — zwei parallele Merges reichen, RAM/CPU des Containers zu belasten, lange
// bevor perUser je Minute greifen wuerde.
test("inFlight lässt höchstens max gleichzeitige Anfragen durch, danach 429, und gibt das Budget bei finish frei", () => {
  _reset();
  const limiter = inFlight(2, "pdf-images-test");
  const held = [];
  const start = () => {
    const res = fakeResWithEvents();
    let entered = false;
    limiter({}, res, () => { entered = true; });
    held.push(res);
    return { res, entered };
  };
  const a = start();
  const b = start();
  assert.equal(a.entered, true);
  assert.equal(b.entered, true);
  const c = start();
  assert.equal(c.entered, false, "die dritte gleichzeitige Anfrage wird abgelehnt");
  assert.equal(c.res.code, 429);
  assert.match(c.res.body.error, /ausgelastet/);

  // Eine der ersten beiden ist fertig ("finish") -> Budget wird frei, die naechste kommt durch.
  a.res.emit("finish");
  const d = start();
  assert.equal(d.entered, true);
});

test("inFlight: verschiedene Namen haben getrennte Budgets", () => {
  _reset();
  const pdfLimiter = inFlight(1, "pdf-a");
  const imgLimiter = inFlight(1, "img-a");
  const res1 = fakeResWithEvents();
  let entered1 = false;
  pdfLimiter({}, res1, () => (entered1 = true));
  assert.equal(entered1, true);
  const res2 = fakeResWithEvents();
  let entered2 = false;
  imgLimiter({}, res2, () => (entered2 = true));
  assert.equal(entered2, true, "eigener Name hat eigenes Budget, unabhängig vom anderen");
});

test("inFlight: 'close' gibt das Budget genauso frei wie 'finish', aber nicht doppelt", () => {
  _reset();
  const limiter = inFlight(1, "pdf-images-close");
  const res1 = fakeResWithEvents();
  limiter({}, res1, () => {});
  res1.emit("finish");
  res1.emit("close"); // darf das Budget nicht ein zweites Mal freigeben (kein Unterlauf)
  const res2 = fakeResWithEvents();
  let entered2 = false;
  limiter({}, res2, () => (entered2 = true));
  assert.equal(entered2, true);
});

test("server.js: Upload-, OCR- und Dokument-Routen sind vor multer gedrosselt", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /app\.post\("\/api\/upload", uploadLimit, requireDiskSpace, upload\.single/);
  assert.match(src, /app\.post\("\/api\/upload-batch", uploadLimit, requireDiskSpace, uploadBatch\.array/);
  assert.match(src, /app\.post\("\/api\/ocr", ocrLimit, requireDiskSpace, uploadMem\.single/);
  assert.match(src, /app\.post\("\/api\/documents\/convert", documentLimit, requireDiskSpace, uploadMem\.single/);
  assert.match(src, /rateLimit\.perUser\(30, "upload", rateLimitKey\)/);
  assert.match(src, /rateLimit\.perUser\(10, "ocr", rateLimitKey\)/);
  assert.match(src, /rateLimit\.perUser\(10, "documents", rateLimitKey\)/);
  assert.match(src, /headerUtf8\(req, "X-Authentik-Username"\) \|\| currentUser\(req\)/, "Schlüssel ist der Authentik-Nutzername");
  // Das Dockerfile liegt nur im Arbeitsbaum, nicht im Image — in CI (Tests laufen im Container)
  // gibt es die Datei nicht, dann entfaellt nur diese eine Zusatzpruefung.
  const dockerfilePath = path.join(__dirname, "..", "Dockerfile");
  if (fs.existsSync(dockerfilePath)) {
    assert.match(fs.readFileSync(dockerfilePath, "utf8"), /^COPY lib \.\/lib$/m, "lib/ muss ins Image kopiert werden");
  }
});
