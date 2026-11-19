// Aussprache-Wörterbuch + Musikbett-Bibliothek auf Routen-Ebene (Paket O). Eigene Datei, eigene
// Bibliotheks-/Musik-Verzeichnisse, damit die Tests unabhängig von den anderen HTTP-Tests laufen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const LIB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-pronmusic-http-"));
process.env.SPEAK_LIBRARY_DIR = LIB_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app } = require("../server");

let server;
let base;
let customerId;

async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Internal-Auth": "test" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function upload(fields, fileBuffer, filename, mimeType) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (fileBuffer) form.append("file", new Blob([fileBuffer], { type: mimeType }), filename);
  const res = await fetch(base + "/api/music-beds", { method: "POST", headers: { "X-Internal-Auth": "test" }, body: form });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

// Ein einziger before()-Hook für alles: Server starten, dann Fixtur-Kunde anlegen — hintereinander
// in einer Funktion statt als zwei separate before()-Aufrufe, deren Reihenfolge sich sonst nicht
// verlässlich genug abbilden ließ (Server-Start muss VOR dem ersten fetch() abgeschlossen sein).
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const created = await call("POST", "/api/customers", { name: "Wörterbuch GmbH" });
  customerId = created.data.item.id;
});
after(() => server.close());

test("POST /api/pronunciation legt einen globalen Eintrag an, GET listet ihn", async () => {
  const created = await call("POST", "/api/pronunciation", { word: "emha", replacement: "Emm-Ha" });
  assert.equal(created.status, 201);
  const list = await call("GET", "/api/pronunciation");
  assert.ok(list.data.global.some((e) => e.id === created.data.item.id));
});

test("POST /api/pronunciation: Duplikat im selben Bereich -> 409", async () => {
  await call("POST", "/api/pronunciation", { word: "GmbH", replacement: "G m b H" });
  const dup = await call("POST", "/api/pronunciation", { word: "gmbh", replacement: "anders" });
  assert.equal(dup.status, 409);
});

test("POST /api/pronunciation mit customerId: taucht nur unter diesem Kunden auf, nicht global", async () => {
  const created = await call("POST", "/api/pronunciation", { customerId, word: "Sonderwort", replacement: "X" });
  assert.equal(created.status, 201);
  const list = await call("GET", `/api/pronunciation?customerId=${customerId}`);
  assert.ok(list.data.customer.some((e) => e.word === "Sonderwort"));
  assert.ok(!list.data.global.some((e) => e.word === "Sonderwort"));
});

test("DELETE /api/pronunciation/:id entfernt den Eintrag", async () => {
  const created = await call("POST", "/api/pronunciation", { word: "einmalig", replacement: "X" });
  const del = await call("DELETE", `/api/pronunciation/${created.data.item.id}`);
  assert.equal(del.status, 204);
  const list = await call("GET", "/api/pronunciation");
  assert.ok(!list.data.global.some((e) => e.id === created.data.item.id));
});

test("GET /api/music-beds: leer ohne hochgeladenes Bett", async () => {
  const list = await call("GET", "/api/music-beds");
  assert.deepEqual(list.data.items, []);
});

test("POST /api/music-beds lehnt falschen Dateityp ab", async () => {
  const r = await upload({ name: "Test" }, Buffer.from("nicht wirklich audio"), "datei.txt", "text/plain");
  assert.equal(r.status, 400);
  assert.match(r.data.error, /MP3 oder WAV/);
});

const ffmpegAvailable = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("POST /api/music-beds lehnt eine Datei ab, die zwar audio/mpeg heißt, aber keine gültige Audiodatei ist", async () => {
  const r = await upload({ name: "Kaputt" }, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]), "kaputt.mp3", "audio/mpeg");
  assert.equal(r.status, 400);
  assert.match(r.data.error, /gültige Audiodatei/);
});

test(
  "POST /api/music-beds mit echter WAV-Datei: wird gespeichert, ist per Vorhören abrufbar, taucht global in der Liste auf",
  { skip: !ffmpegAvailable },
  async () => {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-bed-src-")), "bed.wav");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", tmp]);
    const bytes = fs.readFileSync(tmp);

    const created = await upload({ name: "Klassik leise" }, bytes, "bed.wav", "audio/wav");
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.item.name, "Klassik leise");
    assert.ok(created.data.item.duration_seconds > 1.5 && created.data.item.duration_seconds < 2.5);

    const list = await call("GET", "/api/music-beds");
    assert.ok(list.data.items.some((b) => b.id === created.data.item.id));

    const audio = await fetch(`${base}/api/music-beds/${created.data.item.id}/audio`, { headers: { "X-Internal-Auth": "test" } });
    assert.equal(audio.status, 200);
    const buf = Buffer.from(await audio.arrayBuffer());
    assert.ok(buf.length > 100);

    const del = await call("DELETE", `/api/music-beds/${created.data.item.id}`);
    assert.equal(del.status, 204);
    const afterList = await call("GET", "/api/music-beds");
    assert.ok(!afterList.data.items.some((b) => b.id === created.data.item.id));
  }
);
