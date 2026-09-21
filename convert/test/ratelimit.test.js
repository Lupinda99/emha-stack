const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { limited, perUser, _reset } = require("../lib/ratelimit");

function fakeRes() {
  return {
    code: null,
    body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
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
