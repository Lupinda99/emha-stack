"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// server.js startet beim Laden sofort einen Listener und Timer (Sweep) — deshalb hier eine reine
// Quelltext-Prüfung der Verdrahtung, wie in lookup/test/server-wiring.test.js.
//
// Re-Audit R4 Paket convert-2 (Befund vom 23.09., am 25.09. schon behoben): ein Job war nur über
// seine UUID erreichbar — jeder, der eine fremde Job-ID kannte oder erriet, konnte deren Datei
// umwandeln und herunterladen. Jetzt gehört ein Job dem Authentik-Nutzer, der ihn angelegt hat
// (jobOwner/ownJob); ein fremder Job verhält sich wie ein unbekannter (404). Diese Prüfung soll rot
// werden, sollte diese Bindung je wieder verloren gehen.
const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("jobOwner liest den Authentik-Nutzernamen UTF-8-dekodiert (Bauregel 11)", () => {
  // headerUtf8 kommt seit M1 aus @emha/stack-core/http (eine Fassung für alle Apps).
  assert.match(src, /^const \{ headerUtf8 \} = require\("@emha\/stack-core\/http"\);$/m);
  const { headerUtf8 } = require("@emha/stack-core/http");
  assert.equal(headerUtf8({ header: () => Buffer.from("Häberle", "utf8").toString("latin1") }, "X-Authentik-Username"), "Häberle");
  assert.match(src, /function jobOwner\(req\) \{\n\s*return headerUtf8\(req, "X-Authentik-Username"\) \|\| currentUser\(req\);/);
});

test("ownJob liefert einen Job nur an seinen Besitzer zurück, sonst null (= 404)", () => {
  assert.match(src, /function ownJob\(req, id\) \{\n\s*const job = jobs\.get\(String\(id\)\);\n\s*return job && job\.owner === jobOwner\(req\) \? job : null;/);
});

test("beide Wege, einen Job anzulegen, setzen owner: jobOwner(req)", () => {
  // /api/upload (Bild/Audio/Video-Flow)
  assert.match(src, /jobs\.set\(jobId, \{\n(?:.*\n)*?\s*owner: jobOwner\(req\),/);
  // /api/upload-batch (PDF-aus-Bildern u. Ä.)
  assert.match(src, /jobs\.set\(jobId, \{ path: file\.path, ext, category, originalName: file\.originalname, owner: jobOwner\(req\), createdAt: Date\.now\(\) \}\);/);
});

test("Abruf, Download und Löschen eines Jobs laufen über ownJob(), nicht über das rohe jobs.get()", () => {
  assert.match(src, /app\.post\("\/api\/convert\/:jobId", (?:\w+, )*async \(req, res\) => \{\n\s*const job = ownJob\(req, req\.params\.jobId\);/, "Umwandeln + Download");
  assert.match(src, /app\.delete\("\/api\/jobs\/:jobId", \(req, res\) => \{\n\s*const job = ownJob\(req, req\.params\.jobId\);/, "Löschen (\"Andere Datei wählen\")");
  assert.match(src, /const batchJobs = jobIds\.map\(\(id\) => \(\{ id, job: ownJob\(req, id\) \}\)\)/, "Stapel-Download (PDF u. Ä.)");
});

// F3 (Audit-Nachprüfung 2026-12-02): ffmpeg-Routen hatten weder Mengen- noch Parallelitätsgrenze,
// ein Stapel durfte dieselbe Job-ID hundertfach enthalten, und ffmpeg lief nach einem
// Verbindungsabbruch bis zu 10 Minuten weiter.
test("F3: ffmpeg-Routen mit Gleichzeitigkeits- und Ratenlimit, Stapel ohne Doppel, Abbruch bei Verbindungsende", () => {
  assert.match(src, /const convertInFlight = rateLimit\.inFlight\(2, "convert"\);/);
  assert.match(src, /const convertLimit = rateLimit\.perUser\(\d+, "convert", rateLimitKey\);/);
  assert.match(src, /app\.post\("\/api\/convert\/:jobId", convertInFlight, convertLimit, async/);
  assert.match(src, /app\.post\("\/api\/convert-batch", convertInFlight, convertLimit, async/);
  assert.match(src, /\[\.\.\.new Set\(req\.body\.jobIds\.map\(String\)\)\]\.slice\(0, MAX_BATCH_JOBS\)/);
  assert.match(src, /execFile\("ffmpeg", args, \{[^}]*\bsignal\b[^}]*\}/, "execFile bekommt das AbortSignal");
  assert.doesNotMatch(src, /await runFfmpeg\(args\);/, "jeder ffmpeg-Aufruf reicht das Signal durch");
  assert.match(src, /runConversion\(job, target, req\.body, outPath, abortOnClose\(req, res\)\)/);
  assert.match(src, /function abortOnClose\(req, res\) \{[\s\S]*?res\.once\("close"[\s\S]*?!res\.writableFinished[\s\S]*?ctrl\.abort\(\)/);
});

// F1: xlsx-Parser-Routen ohne jedes Limit.
test("F1: Datenformat- und Kontakt-Routen mit Gleichzeitigkeits- und Ratenlimit", () => {
  for (const route of ["/api/data/parse", "/api/data/convert", "/api/contacts2/convert"]) {
    const line = src.split("\n").find((l) => l.startsWith(`app.post("${route}",`)) || "";
    assert.ok(line.includes("dataInFlight, uploadLimit, asyncRoute"), route);
  }
  assert.match(src, /if \(err && err\.userFacing\) return res\.status\(err\.status \|\| 400\)/, "413 aus der Zip-Grenze kommt durch");
});
