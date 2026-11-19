// Tiefe-Runde 2026-09-26: Freigabe mit festgeschriebenem Versionsstand (E1), Änderungsprotokoll mit
// alten/neuen Werten und Ablauf-/Prüf-Erinnerungen (E2).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-releases-"));
process.env.INTERNAL_SECRET = "test";
// Attention-Route braucht das Kundenstamm-Geheimnis; der Kundenstamm selbst ist hier absichtlich
// nicht erreichbar (Verbindung sofort abgelehnt) — Kunden werden direkt in der DB angelegt.
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
require("@emha/stack-core/service-auth-testkit").off("emergency", "settings");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const releases = require("../lib/releases");
const { validityState, reviewState, reminderLines } = require("../lib/reminders");
const { computeCompleteness } = require("../lib/completeness");

const db = getDb();
let app;
let server;
let base;

before(async () => {
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
});

const HEADERS = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": "Tina Tester",
  "X-Authentik-Groups": "tool-emergency",
};
async function call(method, urlPath, body, headers = HEADERS) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : await res.arrayBuffer();
  return { status: res.status, data, type };
}

let seq = 0;
function makeCustomer(name, { validUntil = null, reviewedAt = null } = {}) {
  seq++;
  const id = Number(
    db.prepare("INSERT INTO customers (name, address, notes, created_at, central_id, active) VALUES (?, 'Hauptstr. 1', '', ?, ?, 1)").run(name, Date.now(), `central-rel-${seq}`).lastInsertRowid
  );
  db.prepare("INSERT INTO handbook_meta (customer_id, valid_until, last_reviewed_at) VALUES (?, ?, ?)").run(id, validUntil, reviewedAt);
  return { id, centralId: `central-rel-${seq}` };
}

// --- Reine Logik ----------------------------------------------------------------------------------
test("releases.contentHash: Inhalt zählt, Version/Freigegeben durch/letzte Prüfung nicht", () => {
  const base1 = {
    customer: { name: "K", address: "A" },
    contacts: [{ id: 1, role: "IT", name: "X", phone: "0731 1", is_primary: 1 }],
    systems: [],
    scenarios: [],
    meta: { version: "1.0", approved_by: "A", last_reviewed_at: 1, valid_until: "2027-01-01", storage_note: "", custom_intro: "" },
  };
  const h = releases.contentHash(base1);
  assert.equal(releases.contentHash({ ...base1, meta: { ...base1.meta, version: "2.0", approved_by: "B", last_reviewed_at: 99 } }), h);
  assert.notEqual(releases.contentHash({ ...base1, contacts: [{ ...base1.contacts[0], phone: "0731 2" }] }), h);
  assert.notEqual(releases.contentHash({ ...base1, meta: { ...base1.meta, valid_until: "2028-01-01" } }), h);
  // Leer und null gelten gleich (Formular schickt "" statt NULL).
  assert.equal(releases.contentHash({ ...base1, meta: { ...base1.meta, storage_note: null } }), h);
});

test("releases.releaseStatus: nicht freigegeben / aktuell / geändert", () => {
  assert.deepEqual(releases.releaseStatus(null), { released: false, current: false, legacy: false, latest: null, changesSince: 0 });
  const row = { id: 1, version_no: 2, version_label: "2.0", approved_by: "GF", approved_on: "2026-09-01", note: "", released_by: "T", released_at: 5, content_hash: "abc", snapshot_sha256: "f" };
  assert.equal(releases.releaseStatus(row, "abc", 3).current, true);
  assert.equal(releases.releaseStatus(row, "abc", 3).changesSince, 0);
  const changed = releases.releaseStatus(row, "xyz", 0);
  assert.equal(changed.current, false);
  assert.equal(changed.changesSince, 1, "abweichender Inhalt zählt mindestens eine Änderung");
  assert.equal(changed.latest.versionLabel, "2.0");
});

test("reminders: Gültig bis abgelaufen / bald fällig / ok, Prüfung nie / überfällig", () => {
  const now = Date.UTC(2026, 8, 26, 10);
  assert.equal(validityState("2026-09-25", now).state, "expired");
  assert.equal(validityState("2026-09-26", now).state, "expiring", "heute noch gültig");
  assert.equal(validityState("2026-09-26", now).daysLeft, 0);
  assert.equal(validityState("2026-10-20", now).state, "expiring");
  assert.equal(validityState("2026-12-31", now).state, "ok");
  assert.equal(validityState("", now).state, "missing");
  assert.equal(reviewState(null, now), "never");
  assert.equal(reviewState(now - 400 * 86400000, now), "stale");
  assert.equal(reviewState(now - 10 * 86400000, now), "ok");
  const lines = reminderLines(
    [
      { id: 1, name: "A", valid_until: "2026-09-01", last_reviewed_at: now },
      { id: 2, name: "B", valid_until: "2027-06-01", last_reviewed_at: now },
      { id: 3, name: "C", valid_until: "2027-06-01", last_reviewed_at: null },
    ],
    now
  );
  assert.deepEqual(lines.map((l) => l.text), ["A: abgelaufen seit 01.09.2026", "C: noch nie geprüft"]);
});

test("computeCompleteness: mit Freigabe-Daten zählt „Freigabe aktuell“ statt „Freigegeben durch gesetzt“", () => {
  const meta = { approved_by: "Jemand", valid_until: "2099-01-01" };
  const legacy = computeCompleteness({ meta });
  assert.ok(legacy.items.some((i) => i.key === "approved_by" && i.ok));
  const outdated = computeCompleteness({ meta, release: { released: true, current: false } });
  const item = outdated.items.find((i) => i.key === "release_current");
  assert.equal(item.ok, false);
  assert.ok(!outdated.items.some((i) => i.key === "approved_by"));
  assert.equal(computeCompleteness({ meta, release: { released: true, current: true } }).items.find((i) => i.key === "release_current").ok, true);
});

// --- API ------------------------------------------------------------------------------------------
test("E1: Freigeben schreibt Version fest, Änderung danach → „geändert seit Freigabe“, alte Fassung bleibt abrufbar", async () => {
  const { id } = makeCustomer("Freigabe GmbH", { validUntil: "2099-12-31" });
  const c1 = await call("POST", `/api/customers/${id}/contacts`, { role: "Bereitschaft", name: "Anna", phone: "0731 111" });
  assert.equal(c1.status, 201);

  const none = await call("GET", `/api/customers/${id}/releases`);
  assert.equal(none.data.status.released, false);

  const bad = await call("POST", `/api/customers/${id}/releases`, { approvedBy: "" });
  assert.equal(bad.status, 400);

  const r1 = await call("POST", `/api/customers/${id}/releases`, { approvedBy: "GF Müller", approvedOn: "2026-09-20", note: "Jahresprüfung" });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.versionLabel, "1.0");
  assert.match(r1.data.sha256, /^[0-9a-f]{64}$/);

  const detail = await call("GET", `/api/customers/${id}`);
  assert.equal(detail.data.meta.version, "1.0");
  assert.equal(detail.data.meta.approved_by, "GF Müller");
  assert.equal(detail.data.release.current, true);
  assert.ok(detail.data.completeness.items.find((i) => i.key === "release_current").ok);

  // Meta speichern ohne Version/Freigegeben durch (Oberfläche schickt sie nicht mehr) behält beides.
  const metaSave = await call("PUT", `/api/customers/${id}/handbook-meta`, { valid_until: "2099-12-31", storage_note: "Ordner rot", custom_intro: "" });
  assert.equal(metaSave.status, 200);
  const afterMeta = await call("GET", `/api/customers/${id}`);
  assert.equal(afterMeta.data.meta.version, "1.0");
  assert.equal(afterMeta.data.meta.approved_by, "GF Müller");
  assert.equal(afterMeta.data.release.current, false, "Aufbewahrungsort gehört zum Inhalt");

  const upd = await call("PUT", `/api/customers/${id}/contacts/${c1.data.id}`, { role: "Bereitschaft", name: "Anna", phone: "0731 222" });
  assert.equal(upd.status, 200);
  const changed = await call("GET", `/api/customers/${id}/releases`);
  assert.equal(changed.data.status.current, false);
  assert.ok(changed.data.status.changesSince >= 1);
  assert.equal(changed.data.status.latest.versionLabel, "1.0");

  // Die festgeschriebene Fassung zeigt den ALTEN Stand.
  const old = await call("GET", `/api/customers/${id}/releases/${r1.data.id}`);
  assert.equal(old.data.verified, true);
  assert.equal(old.data.snapshot.contacts[0].phone, "0731 111");
  const pdf = await call("GET", `/api/customers/${id}/releases/${r1.data.id}/handbook.pdf`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.type, /application\/pdf/);
  assert.equal(Buffer.from(pdf.data).subarray(0, 4).toString(), "%PDF");

  const r2 = await call("POST", `/api/customers/${id}/releases`, { approvedBy: "GF Müller" });
  assert.equal(r2.data.versionLabel, "2.0");
  const list = await call("GET", `/api/customers/${id}/releases`);
  assert.equal(list.data.releases.length, 2);
  assert.equal(list.data.status.current, true);
  assert.equal((await call("GET", `/api/customers/${id}/releases/99999`)).status, 404);
});

test("E2: Änderungsprotokoll speichert alte und neue Werte", async () => {
  const { id } = makeCustomer("Protokoll GmbH");
  const c = await call("POST", `/api/customers/${id}/contacts`, { role: "IT", name: "Bernd", phone: "0731 333" });
  await call("PUT", `/api/customers/${id}/contacts/${c.data.id}`, { role: "IT", name: "Bernd", phone: "0731 444" });
  await call("DELETE", `/api/customers/${id}/contacts/${c.data.id}`);
  const { data } = await call("GET", `/api/customers/${id}/revisions`);
  const changed = data.revisions.find((r) => r.summary.includes("geändert") && r.entity === "contact");
  assert.deepEqual(changed.before, { phone: "0731 333" });
  assert.deepEqual(changed.after, { phone: "0731 444" });
  const deleted = data.revisions.find((r) => r.summary.includes("gelöscht"));
  assert.equal(deleted.before.phone, "0731 444", "gelöschter Kontakt bleibt rekonstruierbar");
  assert.equal(deleted.after, null);
});

test("E2: Attention meldet abgelaufene (critical) und bald ablaufende (warning) Handbücher und Änderungen seit Freigabe", async () => {
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  const expired = makeCustomer("Abgelaufen GmbH", { validUntil: "2020-01-01", reviewedAt: Date.now() });
  const soon = makeCustomer("Bald GmbH", { validUntil: iso(new Date(today.getTime() + 10 * 86400000)), reviewedAt: Date.now() });
  const fine = makeCustomer("Gut GmbH", { validUntil: "2099-01-01", reviewedAt: Date.now() });
  await call("POST", `/api/customers/${fine.id}/releases`, { approvedBy: "GF" });
  await call("POST", `/api/customers/${fine.id}/scenarios`, { kind: "ransomware", title: "Ransomware", immediate_steps: "Netz trennen" });

  const res = await fetch(`${base}/api/internal/attention`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  const { items } = await res.json();
  const exp = items.find((i) => i.id === `emergency:expired-${expired.id}`);
  assert.equal(exp.severity, "critical");
  assert.match(exp.problem, /abgelaufen/);
  const warn = items.find((i) => i.id === `emergency:expiring-${soon.id}`);
  assert.equal(warn.severity, "warning");
  assert.ok(!items.some((i) => i.id === `emergency:expiring-${fine.id}` || i.id === `emergency:expired-${fine.id}`));
  const chg = items.find((i) => i.id === `emergency:changed-since-release-${fine.id}`);
  assert.equal(chg.severity, "info");
  assert.ok(!items.some((i) => i.id === `emergency:stale-${fine.id}`), "Freigabe setzt das Prüfdatum");
  // Deep-Links über PUBLIC_BASE_URL (Vorgabe https://emergency.<DOMAIN>), immer mit ?customer=.
  assert.match(exp.action.url, /\/#\/kunden\?customer=central-rel-/);
});

test("E2: Sammelmail bleibt ohne SETTINGS_INTERNAL_SECRET still", async () => {
  const r = await app.runReminders(Date.now());
  assert.deepEqual(r, { sent: false, reason: "kein-secret" });
});

test("E2: Sammelmail geht einmal je Monat an tool-emergency (Ereignis emergency.review_due)", async () => {
  const http = require("http");
  const received = [];
  const stub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url, auth: req.headers["x-service-token"], body: JSON.parse(body || "{}") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sent: 1, skipped: [] }));
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  require("@emha/stack-core/service-auth-testkit").on("emergency", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${stub.address().port}`;
  try {
    const now = Date.UTC(2031, 0, 15);
    const first = await app.runReminders(now);
    assert.equal(first.sent, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].path, "/api/internal/notify");
    assert.match(String(received[0].auth), /^v1\./);
    assert.equal(received[0].body.event, "emergency.review_due");
    assert.deepEqual(received[0].body.recipients, { groups: ["tool-emergency"] });
    assert.match(received[0].body.text, /Abgelaufen GmbH: abgelaufen seit 01\.01\.2020/);
    const second = await app.runReminders(now + 86400000);
    assert.deepEqual(second, { sent: false, reason: "schon-verschickt" });
    assert.equal(received.length, 1);
  } finally {
    require("@emha/stack-core/service-auth-testkit").off("emergency", "settings");
    delete process.env.SETTINGS_URL;
    stub.close();
  }
});

// --- Re-Audit R3 E-R1 ----------------------------------------------------------------------------
test("E-R1: Versionszählung nie rückwärts (Hauptnummer des Labels zählt mit)", () => {
  assert.equal(releases.majorOf("3.2"), 3);
  assert.equal(releases.majorOf("v4"), 4);
  assert.equal(releases.majorOf("Entwurf"), 0);
  assert.equal(releases.nextVersionNo([]), 1);
  assert.equal(releases.nextVersionNo([{ version_no: 1, version_label: "3.2" }]), 4);
  assert.equal(releases.nextVersionNo([{ version_no: 1, version_label: "3.2" }, { version_no: 4, version_label: "4.0" }]), 5);
  assert.equal(releases.nextVersionNo([{ version_no: 2, version_label: "2.0" }]), 3);
});

test("E-R1: Alt-Freigabe ist gekennzeichnet und erfüllt „Freigabe aktuell“ nicht", () => {
  const s = releases.releaseStatus({ id: 1, version_no: 1, version_label: "3.2", content_hash: "h", legacy: 1 }, "h");
  assert.equal(s.legacy, true);
  assert.equal(s.latest.legacy, true);
  const c = computeCompleteness({ release: s });
  const item = c.items.find((i) => i.key === "release_current");
  assert.equal(item.ok, false);
  assert.match(item.label, /nicht geprüft/);
  const real = releases.releaseStatus({ id: 2, version_no: 4, version_label: "4.0", content_hash: "h", legacy: 0 }, "h");
  assert.equal(computeCompleteness({ release: real }).items.find((i) => i.key === "release_current").ok, true);
});

test("E-R1: Migration 7 kennzeichnet die Übernahme-Freigaben aus Migration 5 als legacy", () => {
  const Database = require("better-sqlite3");
  const { migrate, MIGRATIONS } = require("../lib/db");
  const mem = new Database(":memory:");
  mem.pragma("foreign_keys = ON");
  for (const m of MIGRATIONS.filter((x) => x.version <= 4)) m.up(mem);
  mem.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
  for (let v = 1; v <= 4; v++) mem.prepare("INSERT INTO schema_version (version) VALUES (?)").run(v);
  const cid = mem.prepare("INSERT INTO customers (name, created_at) VALUES ('Alt GmbH', ?)").run(Date.now()).lastInsertRowid;
  mem.prepare("INSERT INTO handbook_meta (customer_id, version, approved_by) VALUES (?, '3.2', 'GF Alt')").run(cid);
  migrate(mem);
  const row = mem.prepare("SELECT * FROM handbook_releases WHERE customer_id = ?").get(cid);
  assert.equal(row.legacy, 1);
  assert.equal(row.version_label, "3.2");
  assert.equal(row.version_no, 1, "Zeile selbst bleibt unverändert");
  assert.equal(releases.nextVersionNo(mem.prepare("SELECT version_no, version_label FROM handbook_releases WHERE customer_id = ?").all(cid)), 4);
});
