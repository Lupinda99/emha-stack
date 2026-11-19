"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Paket secret-hygiene (2026-10-01): Einstellungen → System zeigt je Geheimnis die letzte Rotation aus
// dem Rotationsprotokoll (nur Namen und Daten, gemountet read-only; nie die .env), markiert Fällige
// mit Wort und meldet sie als einen Eintrag in der Aufmerksamkeit der Console (nur für Superuser).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const H = require("./helper");

H.setup("settings-secret-rotation-");
require("@emha/stack-core/service-auth-testkit").on("settings", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
const R = require("../lib/secret-rotation");
const { createApp } = require("../server");

const DAY = 86400000;
const NOW = Date.parse("2026-10-01T12:00:00Z");
const M = {
  geheimnisse: {
    A_SECRET: { zweck: "Zweck A", dienste: ["a"], intervallTage: 365 },
    B_SECRET: { zweck: "Zweck B", dienste: ["b"], intervallTage: 180 },
    C_KEY: { zweck: "Zweck C", dienste: ["c"], intervallTage: null },
    D_PASS: { zweck: "Zweck D", dienste: ["d"], intervallTage: 365 },
  },
  konfiguration: { DOMAIN: "Basisdomain" },
};

test("parseLog: neuestes Datum je Name gewinnt, „erfasst“ bleibt erkennbar, Unbekanntes und Kaputtes fällt weg", () => {
  const log = [
    "2026-01-10 A_SECRET",
    "2025-12-01 A_SECRET",
    "2026-03-01 B_SECRET erfasst",
    "2026-02-30 C_KEY",
    "Kaputt",
    "2026-04-01 DOMAIN",
    "2026-04-01 GIBT_ES_NICHT",
    "2026-05-01 C_KEY erfasst",
    "2026-06-01 C_KEY",
  ].join("\n");
  const e = R.parseLog(log, M);
  assert.deepEqual(e.get("A_SECRET"), { date: "2026-01-10", kind: "rotiert" });
  assert.deepEqual(e.get("B_SECRET"), { date: "2026-03-01", kind: "erfasst" });
  assert.deepEqual(e.get("C_KEY"), { date: "2026-06-01", kind: "rotiert" });
  assert.equal(e.has("DOMAIN"), false, "Konfiguration ist kein Geheimnis");
  assert.equal(e.has("GIBT_ES_NICHT"), false);
  assert.equal(e.size, 3);
});

test("rotationStatus: fällig nach Intervall, ohne Intervall nie fällig, ohne Eintrag „offen“; Fällige zuerst", () => {
  const entries = R.parseLog(["2025-09-01 A_SECRET", "2026-09-01 B_SECRET erfasst", "2020-01-01 C_KEY"].join("\n"), M);
  const s = R.rotationStatus({ manifest: M, entries, now: NOW });
  assert.deepEqual(s.rows.map((r) => [r.name, r.state]), [["A_SECRET", "faellig"], ["B_SECRET", "ok"], ["C_KEY", "ohne-intervall"], ["D_PASS", "offen"]]);
  const a = s.rows[0];
  assert.equal(a.ageDays, 395);
  assert.equal(a.dueAt, "2026-09-01");
  assert.equal(s.rows[1].kind, "erfasst");
  assert.equal(s.rows[1].ageDays, 30);
  assert.equal(s.rows[3].last, null);
  assert.deepEqual(s.summary, { total: 4, faellig: 1, ok: 1, ohneIntervall: 1, offen: 1 });
  assert.ok(!JSON.stringify(s).match(/dienste/), "keine Dienstliste an die Oberfläche nötig");
});

test("attentionItems: ein Eintrag für alle Fälligen, mit Link auf den Reiter System; sonst nichts", () => {
  const due = R.rotationStatus({ manifest: M, entries: R.parseLog("2025-09-01 A_SECRET\n2025-01-01 B_SECRET\n", M), now: NOW });
  const items = R.attentionItems(due, { base: "https://settings.example.test" });
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.severity, "warning");
  assert.equal(it.kind, "frist");
  assert.equal(it.problem, "2 Schlüssel zur Rotation fällig");
  assert.equal(it.object.url, "https://settings.example.test/#/system");
  assert.equal(it.action.url, "https://settings.example.test/#/system");
  assert.equal(it.dueAt, "2025-06-30T00:00:00.000Z", "frühestes Fälligkeitsdatum (2025-01-01 + 180 Tage)");
  assert.match(it.impact, /B_SECRET, A_SECRET/);
  assert.match(it.id, /^settings:secret-rotation:/);
  const none = R.rotationStatus({ manifest: M, entries: R.parseLog("2026-09-01 A_SECRET\n", M), now: NOW });
  assert.deepEqual(R.attentionItems(none, { base: "https://x.test" }), []);
});

test("readLog: fehlende Datei = leer, große Datei nur das Ende, Verzeichnis = Fehler ohne Pfad im Text", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rot-log-"));
  try {
    assert.deepEqual(R.readLog(path.join(dir, "fehlt.log")), { ok: true, missing: true, text: "" });
    const big = path.join(dir, "gross.log");
    fs.writeFileSync(big, `${"2026-01-01 A_SECRET\n".repeat(60000)}2026-09-30 B_SECRET\n`);
    const r = R.readLog(big, { maxBytes: 4096 });
    assert.equal(r.ok, true);
    assert.ok(r.text.length <= 4096);
    assert.match(r.text, /2026-09-30 B_SECRET\n$/);
    assert.doesNotMatch(r.text.split("\n")[0], /^0[1-9]-/, "abgeschnittene erste Zeile verworfen");
    const asDir = R.readLog(dir);
    assert.equal(asDir.ok, false);
    assert.doesNotMatch(asDir.error, new RegExp(dir.replace(/\\/g, "\\\\")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("echtes Manifest: jedes Geheimnis hat Zweck und ein gültiges Intervall", () => {
  const m = R.manifest();
  assert.ok(Object.keys(m.geheimnisse).length >= 55); // seit vf-w3b-auth ohne die alten Dienst-Geheimnisse
  for (const [name, e] of Object.entries(m.geheimnisse)) {
    assert.ok(e.zweck, name);
    assert.ok(e.intervallTage === null || e.intervallTage > 0, name);
  }
});

// --- Routen -----------------------------------------------------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-rot-"));
const logFile = path.join(dir, "rotation.log");
fs.writeFileSync(logFile, ["2020-01-01 SHARE_INTERNAL_SECRET", `${new Date().toISOString().slice(0, 10)} CONVERT_INTERNAL_SECRET`, "2020-01-01 DOKU_ENCRYPTION_KEY erfasst"].join("\n") + "\n");
const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", isActive: true },
  },
});
let server;
let off;
let base;
let baseOff;
const call = H.caller(() => base);
const callOff = H.caller(() => baseOff);
const deps = { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() };

before(async () => {
  server = await H.listen(createApp({ directory, deps, secretRotationLog: logFile, publicBase: "https://settings.example.test" }));
  off = await H.listen(createApp({ directory, deps, secretRotationLog: "" }));
  base = `http://127.0.0.1:${server.address().port}`;
  baseOff = `http://127.0.0.1:${off.address().port}`;
});
after(() => {
  server.close();
  off.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("GET /api/system/secret-rotation: Administratoren sehen die Tabelle, andere 403", async () => {
  const r = await call("GET", "/api/system/secret-rotation");
  assert.equal(r.status, 200);
  assert.equal(r.data.enabled, true);
  const byName = Object.fromEntries(r.data.rows.map((x) => [x.name, x]));
  assert.equal(byName.SHARE_INTERNAL_SECRET.state, "faellig");
  assert.equal(byName.CONVERT_INTERNAL_SECRET.state, "ok");
  assert.equal(byName.DOKU_ENCRYPTION_KEY.state, "ohne-intervall");
  assert.equal(byName.DOKU_ENCRYPTION_KEY.kind, "erfasst");
  assert.equal(byName.PG_PASS.state, "offen");
  assert.ok(r.data.summary.faellig >= 1);
  assert.doesNotMatch(r.text, new RegExp(dir.replace(/\\/g, "\\\\")), "kein Dateipfad an den Browser");
  const u = await call("GET", "/api/system/secret-rotation", { headers: H.USER });
  assert.equal(u.status, 403);
});

test("ohne SECRETS_ROTATION_LOG: Abschnitt aus (enabled false), /api/me meldet es", async () => {
  const r = await callOff("GET", "/api/system/secret-rotation");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { enabled: false });
  assert.equal((await callOff("GET", "/api/me")).data.secretRotation, false);
  assert.equal((await call("GET", "/api/me")).data.secretRotation, true);
});

const CONSOLE = (actor) => require("@emha/stack-core/service-auth-testkit").headers("customers", "settings", { "X-Console-Actor": actor, "X-Console-Groups": "admins" });
test("GET /api/internal/attention: Fällige nur für Superuser, nur vom Kundenstamm", async () => {
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE("a.schmidt") });
  assert.equal(r.status, 200);
  assert.equal(r.data.items.length, 1);
  assert.match(r.data.items[0].problem, /zur Rotation fällig/);
  assert.equal(r.data.items[0].action.url, "https://settings.example.test/#/system");
  // Gruppen-Kopfzeile allein reicht nicht: entscheidend ist die frische Superuser-Auskunft.
  const nonAdmin = await call("GET", "/api/internal/attention", { headers: CONSOLE("b.keller") });
  assert.deepEqual(nonAdmin.data, { items: [] });
  const noActor = await call("GET", "/api/internal/attention", { headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "settings") });
  assert.deepEqual(noActor.data, { items: [] });
  // Das breite SETTINGS_INTERNAL_SECRET der App-Backends öffnet diesen Pfad nicht.
  const other = await call("GET", "/api/internal/attention", { headers: { ...H.INTERNAL, "X-Console-Actor": "a.schmidt" } });
  assert.equal(other.status, 403);
  const offR = await callOff("GET", "/api/internal/attention", { headers: CONSOLE("a.schmidt") });
  assert.deepEqual(offR.data, { items: [] });
});

test("internal-callers: attention nur für customers", () => {
  const { matchInternal } = require("../lib/internal-callers");
  assert.deepEqual(matchInternal("GET", "/attention").apps, ["customers"]);
  assert.equal(matchInternal("POST", "/attention"), null);
});
