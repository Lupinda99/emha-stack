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
  assert.match(src, /app\.post\("\/api\/convert\/:jobId", async \(req, res\) => \{\n\s*const job = ownJob\(req, req\.params\.jobId\);/, "Umwandeln + Download");
  assert.match(src, /app\.delete\("\/api\/jobs\/:jobId", \(req, res\) => \{\n\s*const job = ownJob\(req, req\.params\.jobId\);/, "Löschen (\"Andere Datei wählen\")");
  assert.match(src, /const batchJobs = jobIds\.map\(\(id\) => \(\{ id, job: ownJob\(req, id\) \}\)\)/, "Stapel-Download (PDF u. Ä.)");
});
