// Audit B5 (Rest, Nachprüfung 2026-12-02): POST /api/music-beds hatte keine Mengengrenze — beliebig
// viele Uploads bis 20 MB füllten das Volume. Jetzt: Ratenlimit je Nutzer und eine Obergrenze für
// die Zahl der Betten, beides geprüft, bevor die Datei angenommen wird.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LIB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-music-quota-"));
process.env.SPEAK_LIBRARY_DIR = LIB_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app, db } = require("../server");

let server;
let base;

async function upload(user) {
  const form = new FormData();
  form.append("name", "Test");
  form.append("file", new Blob([Buffer.from("kein audio")], { type: "text/plain" }), "x.txt");
  const res = await fetch(base + "/api/music-beds", {
    method: "POST",
    headers: { "X-Internal-Auth": "test", "X-Authentik-Username": user },
    body: form,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test("Ratenlimit: mehr als 10 Uploads je Minute und Nutzer → 429", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await upload("viel.lader")).status, 400, `Upload ${i + 1} wird geprüft (falscher Typ)`);
  assert.equal((await upload("viel.lader")).status, 429);
  assert.equal((await upload("anderer.nutzer")).status, 400, "anderer Nutzer hat sein eigenes Kontingent");
});

test("Obergrenze: bei 200 vorhandenen Betten wird kein weiteres angenommen (409)", async () => {
  const ins = db.prepare("INSERT INTO music_beds (id, customer_id, name, filename, duration_seconds, created_at, created_by) VALUES (?, NULL, ?, ?, 10, ?, 'test')");
  db.transaction(() => {
    for (let i = 0; i < 200; i++) ins.run(crypto.randomUUID(), `Bett ${i}`, `bett-${i}.mp3`, new Date().toISOString());
  })();
  const r = await upload("quota.nutzer");
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Zu viele Musikbetten/);
});
