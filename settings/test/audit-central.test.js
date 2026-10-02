// Zentrales Protokoll (P12): Hash-Kette, Dedupe, Prüfung, Tagesanker, Aufbewahrung, Filter, CSV.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { openDb } = require("../lib/db");
const C = require("../lib/audit-central");

const DAY = 86400000;
const T0 = Date.parse("2026-09-01T08:00:00Z");

function fresh() {
  return openDb(":memory:");
}
function entry(app, n, extra = {}) {
  return {
    sourceId: `t:${n}`, ts: T0 + n * 1000, app, actorRaw: "anna@example.test", customerCentralId: n % 2 ? "kunde-a" : "kunde-b",
    entityType: "ticket", entityId: String(n), action: n % 3 ? "status" : "merge", detail: { text: `Eintrag ${n} Drucker` }, ...extra,
  };
}
const resolve = (raw) => (raw === "anna@example.test" ? "a.schmidt" : raw === "b.keller" ? "b.keller" : null);

test("append: Kette beginnt mit 64 Nullen, jede Zeile verweist auf die vorige", () => {
  const db = fresh();
  const r = C.append(db, "tickets", [entry("tickets", 1), entry("tickets", 2)], { resolveActor: resolve, now: T0 });
  assert.deepEqual(r, { inserted: 2, skipped: 0 });
  const rows = db.prepare("SELECT * FROM audit_central ORDER BY id").all();
  assert.equal(rows[0].prev_hash, "0".repeat(64));
  assert.equal(rows[1].prev_hash, rows[0].hash);
  const expect = crypto.createHash("sha256").update(rows[0].prev_hash + "\n" + C.canonicalJson(C.coreOf(rows[0]))).digest("hex");
  assert.equal(rows[0].hash, expect);
  assert.equal(rows[0].detail_sha256, crypto.createHash("sha256").update(rows[0].detail).digest("hex"));
});

test("append: Dedupe über (app, sourceId), Akteur auf Username normalisiert, unbekannt bleibt roh", () => {
  const db = fresh();
  C.append(db, "tickets", [entry("tickets", 1)], { resolveActor: resolve, now: T0 });
  const again = C.append(db, "tickets", [entry("tickets", 1), entry("tickets", 2, { actorRaw: "fremd@example.test" })], { resolveActor: resolve, now: T0 });
  assert.deepEqual(again, { inserted: 1, skipped: 1 });
  C.append(db, "doku", [entry("doku", 1)], { resolveActor: resolve, now: T0 });
  const rows = db.prepare("SELECT app, source_id, actor_username, actor_raw FROM audit_central ORDER BY id").all();
  assert.deepEqual(rows.map((r) => [r.app, r.source_id, r.actor_username]), [["tickets", "t:1", "a.schmidt"], ["tickets", "t:2", null], ["doku", "t:1", "a.schmidt"]]);
  assert.equal(rows[1].actor_raw, "fremd@example.test");
});

test("verify: unveränderte Kette ist in Ordnung", async () => {
  const db = fresh();
  C.append(db, "tickets", Array.from({ length: 25 }, (_, i) => entry("tickets", i + 1)), { resolveActor: resolve, now: T0 });
  const v = await C.verify(db, { blockSize: 7 });
  assert.equal(v.ok, true);
  assert.equal(v.rows, 25);
  assert.equal(v.firstBrokenId, null);
});

test("verify: Manipulation an Detail, Akteur oder Reihenfolge wird erkannt", async () => {
  for (const tamper of [
    (db) => db.prepare("UPDATE audit_central SET detail = ? WHERE id = 5").run('{"text":"anders"}'),
    (db) => db.prepare("UPDATE audit_central SET actor_username = 'b.keller' WHERE id = 5").run(),
    (db) => db.prepare("DELETE FROM audit_central WHERE id = 4").run(),
  ]) {
    const db = fresh();
    C.append(db, "tickets", Array.from({ length: 8 }, (_, i) => entry("tickets", i + 1)), { resolveActor: resolve, now: T0 });
    tamper(db);
    const v = await C.verify(db, { blockSize: 3 });
    assert.equal(v.ok, false);
    assert.equal(v.firstBrokenId, 5);
  }
});

test("redact: Detail geschwärzt (DSGVO), Kette bleibt prüfbar", async () => {
  const db = fresh();
  C.append(db, "emergency", [entry("emergency", 1), entry("emergency", 2)], { resolveActor: resolve, now: T0 });
  assert.equal(C.redact(db, { customerCentralId: "kunde-a", now: T0 }), 1);
  const v = await C.verify(db);
  assert.equal(v.ok, true);
  assert.equal(v.redacted, 1);
  assert.equal(db.prepare("SELECT detail FROM audit_central WHERE customer_central_id = 'kunde-a'").get().detail, null);
});

test("Tagesanker: einmal je Tag; neu durchgerechnete Kette fällt am Anker auf", async () => {
  const db = fresh();
  C.append(db, "tickets", [entry("tickets", 1), entry("tickets", 2)], { resolveActor: resolve, now: T0 });
  const a = C.writeDailyAnchor(db, { now: T0 });
  assert.equal(a.last_id, 2);
  assert.equal(C.writeDailyAnchor(db, { now: T0 + 1000 }), null);
  // Angreifer ändert Zeile 1 und rechnet die ganze Kette neu — nur der Anker hält dagegen.
  db.prepare("UPDATE audit_central SET detail = ?, detail_sha256 = ? WHERE id = 1").run('{"x":1}', crypto.createHash("sha256").update('{"x":1}').digest("hex"));
  let prev = "0".repeat(64);
  for (const r of db.prepare("SELECT * FROM audit_central ORDER BY id").all()) {
    const row = { ...r, prev_hash: prev };
    const h = C.rowHash(prev, C.coreOf(row));
    db.prepare("UPDATE audit_central SET prev_hash = ?, hash = ? WHERE id = ?").run(prev, h, r.id);
    prev = h;
  }
  const v = await C.verify(db);
  assert.equal(v.ok, false);
  assert.equal(v.anchors.broken, 1);
});

test("Aufbewahrung: zählt immer, löscht nur mit Schalter UND Anker, Kette bleibt danach gültig", async () => {
  const db = fresh();
  const old = Array.from({ length: 4 }, (_, i) => entry("tickets", i + 1, { ts: T0 - 800 * DAY + i }));
  C.append(db, "tickets", [...old, entry("tickets", 9)], { resolveActor: resolve, now: T0 });
  // Paket H1: Vorgabe an (nicht gesetzt = Vorgabe); gelöscht wird trotzdem nur mit Tagesanker.
  assert.deepEqual(C.retentionSettings(db), { days: 730, deleteEnabled: true });

  const counted = C.runRetention(db, { now: T0, days: 730, deleteEnabled: false });
  assert.equal(counted.eligible, 4);
  assert.equal(counted.deleted, 0);
  const noAnchor = C.runRetention(db, { now: T0, days: 730, deleteEnabled: true });
  assert.equal(noAnchor.deleted, 0);
  assert.equal(noAnchor.reason, "kein-anker");

  C.writeDailyAnchor(db, { now: T0 });
  const del = C.runRetention(db, { now: T0, days: 730, deleteEnabled: true });
  assert.equal(del.deleted, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 1);
  const log = db.prepare("SELECT * FROM audit_central_archive_log ORDER BY id").all();
  assert.deepEqual(log.map((l) => l.mode), ["gezaehlt", "kein-anker", "geloescht"]);
  assert.equal(log[2].through_id, 4);
  C.append(db, "tickets", [entry("tickets", 10)], { resolveActor: resolve, now: T0 });
  const v = await C.verify(db);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.rows, 2);
});

test("parseFilters: ablehnender Prüfschritt", () => {
  assert.deepEqual(C.parseFilters({ app: "doku", from: "2026-09-01", to: "2026-09-30", q: "Drucker" }).filters.app, "doku");
  assert.ok(C.parseFilters({ app: "Böse App" }).error);
  assert.ok(C.parseFilters({ from: "gestern" }).error);
  assert.ok(C.parseFilters({ q: "x".repeat(300) }).error);
  assert.ok(C.parseFilters({ before: "abc" }).error);
});

test("list: Filter App, Kunde, Akteur, Aktion, Zeitraum, Volltext (FTS und LIKE)", () => {
  const db = fresh();
  C.append(db, "tickets", Array.from({ length: 6 }, (_, i) => entry("tickets", i + 1)), { resolveActor: resolve, now: T0 });
  C.append(db, "doku", [entry("doku", 7, { actorRaw: "b.keller", detail: { text: "Router getauscht" } })], { resolveActor: resolve, now: T0 });
  const f = (q) => C.parseFilters(q).filters;
  assert.equal(C.list(db, f({ app: "doku" })).entries.length, 1);
  assert.equal(C.list(db, f({ customer: "kunde-a" })).entries.length, 4);
  assert.equal(C.list(db, f({ actor: "b.keller" })).entries.length, 1);
  assert.equal(C.list(db, f({ actor: "anna@example.test" })).entries.length, 6);
  assert.equal(C.list(db, f({ action: "merge" })).entries.length, 2);
  assert.equal(C.list(db, f({ to: "2026-08-31" })).entries.length, 0);
  assert.equal(C.hasFts(db), true);
  assert.equal(C.list(db, f({ q: "route" })).entries.length, 1);
  assert.equal(C.list(db, f({ q: "route" }), { fts: false }).entries.length, 1);
  const page = C.list(db, f({ limit: "3" }));
  assert.equal(page.entries.length, 3);
  assert.equal(page.total, 7);
  const rest = C.list(db, f({ limit: "10", before: page.next }));
  assert.equal(rest.entries.length, 4);
  assert.ok(page.entries[0].ts >= page.entries[1].ts);
});

test("exportCsv: Kopf, Zeilen, Formelschutz, Kettenende und Anker, Obergrenze", () => {
  const db = fresh();
  C.append(db, "tickets", [entry("tickets", 1, { entityId: "=SUMME(A1)" }), entry("tickets", 2)], { resolveActor: resolve, now: T0 });
  C.writeDailyAnchor(db, { now: T0 });
  const out = C.exportCsv(db, C.parseFilters({}).filters);
  assert.ok(out.csv.startsWith("﻿"));
  const lines = out.csv.trim().split("\r\n");
  assert.match(lines[0], /^id;Zeitpunkt;App;Akteur/);
  assert.equal(out.rows, 2);
  assert.ok(out.csv.includes("'=SUMME"));
  const head = db.prepare("SELECT id, hash FROM audit_central ORDER BY id DESC LIMIT 1").get();
  assert.ok(lines.some((l) => l.includes("Kettenende") && l.includes(head.hash)));
  assert.ok(lines.some((l) => l.includes("Tagesanker")));
  // Nachrechnen allein aus dem CSV (docs/betrieb/protokoll.md): die Rohspalten reichen.
  const cells = (line) => {
    const out = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q && ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = !q; else if (ch === ";" && !q) { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const head2 = cells(lines[0].replace(/^﻿/, ""));
  const col = (row, name) => row[head2.indexOf(name)];
  const row2 = cells(lines[2]);
  const nul = (v) => (v === "" ? null : v);
  const core = {
    id: Number(col(row2, "id")), app: col(row2, "App"), source_id: col(row2, "source_id"), ts: Number(col(row2, "ts")),
    actor_username: nul(col(row2, "Akteur")), actor_raw: nul(col(row2, "Akteur (roh)")), customer_central_id: nul(col(row2, "Kunde")),
    entity_type: nul(col(row2, "Objektart")), entity_id: nul(col(row2, "Objekt")), action: col(row2, "Aktion"),
    detail_sha256: col(row2, "detail_sha256"), prev_hash: col(row2, "prev_hash"), imported_at: Number(col(row2, "imported_at")),
  };
  assert.equal(C.rowHash(core.prev_hash, core), col(row2, "hash"));
  assert.equal(crypto.createHash("sha256").update(col(row2, "Detail")).digest("hex"), core.detail_sha256);
  const capped = C.exportCsv(db, C.parseFilters({}).filters, { max: 1 });
  assert.equal(capped.rows, 1);
  assert.equal(capped.truncated, true);
  assert.equal(C.EXPORT_MAX, 50000);
});
