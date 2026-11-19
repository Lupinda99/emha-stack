// Zweisprachige Sets (Paket O) auf Routen-Ebene: Validierung ohne Synthese (schnell, läuft überall)
// plus ein echter Durchlauf mit Piper (Deutsch, lokal im Image) + gestubbtem fetch für die
// englische Spur (ElevenLabs) — keine echten ElevenLabs-Aufrufe, wie gefordert. Der Stub liefert
// echte, mit ffmpeg (lavfi) erzeugte Audiobytes zurück, damit die ganze Pipeline (Concat, ZIP,
// Formatdurchsetzung) wirklich läuft statt nur die HTTP-Fassade.
//
// Piper existiert nur im App-Image (/opt/piper/piper, siehe Dockerfile) — außerhalb überspringen
// sich die Synthese-Tests selbst, die reinen Validierungstests laufen trotzdem.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, execFile } = require("child_process");

const LIB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-bilingual-http-"));
process.env.SPEAK_LIBRARY_DIR = LIB_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;
delete process.env.ANTHROPIC_API_KEY;
// Nur damit synth.js' eigene "kein Key hinterlegt"-Prüfung nicht schon vor dem (gestubbten) fetch
// abbricht — der Stub unten fängt jeden echten Netzwerkaufruf an elevenlabs.io ab, dieser Wert
// geht nie wirklich raus.
process.env.ELEVENLABS_API_KEY = "test-key-nie-verwendet";

function piperAvailable() {
  return fs.existsSync("/opt/piper/piper");
}

// Kleine, echte WAV-Datei (lavfi-Sinuston) als Stand-in für das, was ElevenLabs/Azure sonst als
// MP3/WAV-Bytes zurückgäben — der gestubbte fetch liefert diese Bytes für jeden Aufruf, egal
// welche URL/Stimme angefragt wurde. arrayBuffer() statt json()/text(), wie synth.js es erwartet.
function makeToneBuffer() {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-tone-")), "tone.wav");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2", tmp]);
  return fs.readFileSync(tmp);
}

const { app, db } = require("../server");
const libraryDb = require("../library");

let server;
let base;
let originalFetch;

// Der Stub ersetzt global.fetch komplett — er MUSS also selbst unterscheiden, welcher Aufruf
// wirklich an ElevenLabs/Azure ginge (die gestubbt werden) und welcher an den eigenen Test-Server
// geht (call()/upload() unten, über denselben globalen fetch — die müssen echt durchgehen, sonst
// bekäme jeder HTTP-Test hier nur die Stub-Antwort statt der echten Server-Antwort).
function installFetchStub(toneBuffer) {
  originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    const isExternal = typeof url === "string" && (url.includes("elevenlabs.io") || url.includes("cognitiveservices"));
    if (!isExternal) return originalFetch(url, opts);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => toneBuffer.buffer.slice(toneBuffer.byteOffset, toneBuffer.byteOffset + toneBuffer.byteLength),
      json: async () => ({}),
      text: async () => "",
    };
  };
}

// Ein einziger before()-Hook: Server starten, DANN (nur wenn Piper vorhanden ist, siehe
// piperAvailable()) den fetch-Stub installieren — als zwei unabhängige before()-Aufrufe ließ sich
// die Reihenfolge nicht verlässlich genug garantieren.
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  if (piperAvailable()) installFetchStub(makeToneBuffer());
});
after(() => {
  if (originalFetch) global.fetch = originalFetch;
  server.close();
});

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
  return { status: res.status, data, headers: res.headers };
}

test("POST /api/bilingual-sets: Name fehlt -> 400", async () => {
  const r = await call("POST", "/api/bilingual-sets", { textDe: "Hallo" });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Name/);
});

test("POST /api/bilingual-sets: Piper für Englisch wird abgelehnt", async () => {
  const r = await call("POST", "/api/bilingual-sets", {
    name: "Öffnungszeiten",
    textDe: "Wir haben geöffnet.",
    textEn: "We are open.",
    engineDe: "piper",
    voiceDe: "de_DE-thorsten-high",
    engineEn: "piper",
    voiceEn: "x",
  });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Piper bietet nur Deutsch/);
});

test("POST /api/bilingual-sets: fehlender Englisch-Text ohne Übersetzung -> 400", async () => {
  const r = await call("POST", "/api/bilingual-sets", {
    name: "Öffnungszeiten",
    textDe: "Wir haben geöffnet.",
    engineDe: "piper",
    voiceDe: "de_DE-thorsten-high",
    engineEn: "elevenlabs",
    voiceEn: "some-voice",
  });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Englischer Text fehlt/);
});

test("POST /api/bilingual-sets: unbekannter Kunde -> 400", async () => {
  const r = await call("POST", "/api/bilingual-sets", {
    name: "X",
    textDe: "Hallo",
    textEn: "Hello",
    engineDe: "piper",
    voiceDe: "de_DE-thorsten-high",
    engineEn: "elevenlabs",
    voiceEn: "v",
    customerId: "does-not-exist",
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, "Kunde nicht gefunden");
});

test("POST /api/bilingual-sets Modus 'separate': zwei Dateien, gemeinsame setId, ZIP-Download funktioniert", { skip: !piperAvailable() }, async () => {
  const r = await call("POST", "/api/bilingual-sets", {
    name: "Öffnungszeiten",
    textDe: "Wir haben Montag bis Freitag geöffnet.",
    textEn: "We are open Monday to Friday.",
    engineDe: "piper",
    voiceDe: "de_DE-thorsten-high",
    engineEn: "elevenlabs",
    voiceEn: "stub-voice-id",
    preset: "generic",
    mode: "separate",
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.items.length, 2);
  assert.ok(r.data.setId);
  const languages = r.data.items.map((i) => i.language).sort();
  assert.deepEqual(languages, ["de", "en"]);
  for (const item of r.data.items) {
    assert.equal(item.set_id, r.data.setId);
    assert.ok(fs.existsSync(path.join(LIB_DIR, `${item.id}.wav`)), "Datei muss im Bibliotheks-Volume liegen");
  }

  const zip = await call("GET", `/api/library/sets/${r.data.setId}/zip`);
  assert.equal(zip.status, 200);
  assert.match(zip.headers.get("content-type") || "", /zip/);
  // ZIP-Magic-Bytes ("PK..") statt vollem Unzip — reicht, um einen echten Zip-Aufbau statt einer
  // leeren/kaputten Antwort zu belegen.
  assert.equal(typeof zip.data, "string");
  assert.equal(zip.data.slice(0, 2), "PK");
});

test("POST /api/bilingual-sets Modus 'combined': eine Datei, Länge > jede Einzelsprache (Pause dazwischen)", { skip: !piperAvailable() }, async () => {
  const r = await call("POST", "/api/bilingual-sets", {
    name: "Kombiniert",
    textDe: "Willkommen.",
    textEn: "Welcome.",
    engineDe: "piper",
    voiceDe: "de_DE-thorsten-high",
    engineEn: "elevenlabs",
    voiceEn: "stub-voice-id",
    preset: "generic",
    mode: "combined",
    pauseBetween: 1,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.items.length, 1);
  assert.equal(r.data.items[0].language, "de+en");
  assert.equal(r.data.setId, null);
  const filePath = path.join(LIB_DIR, `${r.data.items[0].id}.wav`);
  assert.ok(fs.existsSync(filePath));

  const info = await new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
      (err, stdout) => (err ? reject(err) : resolve(parseFloat(stdout)))
    );
  });
  // 1.2s (DE-Ton) + 1s Pause + 1.2s (EN-Ton, gestubbt) >= 3s als grober unterer Rahmen.
  assert.ok(info > 2.5, `Dauer der kombinierten Datei war nur ${info}s`);
});
