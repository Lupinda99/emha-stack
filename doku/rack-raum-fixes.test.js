// Korrekturen zur zweiten Durchsicht der Räume (2026-12-21), ohne Datenbank: Sperrreihenfolge, 40P01/404/409 aus den
// Routen, Standort beim Wiederherstellen, 3D-Freigabe, Raum ohne Standort in der Schrankliste. Die SQL-Seite gegen das
// echte Schema steht in rack-raum-db.test.js (läuft nur in der CI).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const trash = require("./trash");
const { onDeadlock } = require("./lib/deadlock");
const registerRackRoomRoutes = require("./rack-room-routes");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");
const { moveRackTx, RoomError } = registerRackRoomRoutes;

// Kleiner Client: antwortet je nach SQL-Text aus `answers` (erste passende Regel), merkt sich die Anweisungen.
function fakeClient(answers) {
  const log = [];
  const calls = [];
  return {
    log,
    calls,
    async query(sql, params) {
      const text = String(sql).replace(/\s+/g, " ").trim();
      log.push(text);
      calls.push({ text, params });
      for (const [re, out] of answers) {
        if (re.test(text)) {
          if (out instanceof Error) throw out;
          return typeof out === "function" ? out(params) : out;
        }
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const room = (over = {}) => ({ id: 5, customer_id: 1, location_id: 7, name: "Serverraum", notes: "", row_names: ["Reihe 1"], ...over });

test("Befund 6: Schrank zwischen Lesen und Sperre verschwunden → 404 statt TypeError", async () => {
  const client = fakeClient([
    [/^SELECT id, room_id FROM racks WHERE id = \$1$/, { rows: [{ id: 3, room_id: null }] }],
    [/FROM racks WHERE id = \$1 FOR UPDATE/, { rows: [] }],
  ]);
  await assert.rejects(moveRackTx(client, 3, { room_id: null, row: null, pos: null }), (e) => e instanceof RoomError && e.status === 404);
});

test("Befund 5: requireFree wirft unter der Sperre 409, wenn der Schrank inzwischen in einem Raum steht", async () => {
  const rack = { id: 3, name: "S1", customer_id: 1, location_id: 7, room_id: 5, room_row: 1, room_pos: 1 };
  const answers = [
    [/^SELECT id, room_id FROM racks WHERE id = \$1$/, { rows: [{ id: 3, room_id: 5 }] }],
    [/FROM rack_rooms WHERE id = \$1 FOR UPDATE/, (p) => ({ rows: p[0] === 5 ? [room()] : [] })],
    [/FROM racks WHERE id = \$1 FOR UPDATE/, { rows: [rack] }],
  ];
  const client = fakeClient(answers);
  await assert.rejects(
    moveRackTx(client, 3, { room_id: 9, row: 1, pos: null }, { requireFree: true }),
    (e) => e instanceof RoomError && e.status === 409 && /S1/.test(e.message) && /Serverraum/.test(e.message)
  );
  assert.ok(!client.log.some((q) => /^UPDATE racks/.test(q)), "vor der Ablehnung wird nichts geschrieben");
  // ohne requireFree geht derselbe Schrank (Verschieben aus einem Raum) weiter bis zur Zielprüfung
  await assert.rejects(moveRackTx(fakeClient(answers), 3, { room_id: 9, row: 1, pos: null }), (e) => e.status === 404, "Zielraum fehlt");
});

// Routen mit kleinem Ersatz für Express und Pool
function routes(pool) {
  const handlers = {};
  const app = {};
  for (const m of ["get", "post", "patch", "delete"]) app[m] = (p, h) => (handlers[`${m.toUpperCase()} ${p}`] = h);
  registerRackRoomRoutes(app, { pool, logAudit: async () => {}, currentUser: () => "t", resolveLocationId: async () => null });
  return handlers;
}
// Wie in server.js: ein geworfener Fehler geht erst an onDeadlock.
function call(handler, { params = {}, body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); }, end() { resolve({ status: this.statusCode }); } };
    const req = { params, body };
    Promise.resolve(handler(req, res)).catch((err) => onDeadlock(err, req, res, reject));
  });
}

test("Befund 3: Deadlock (40P01) kommt als 409 mit verständlicher Meldung, nicht als 500", async () => {
  const dead = Object.assign(new Error("deadlock detected"), { code: "40P01" });
  const client = {
    async query(sql) {
      if (/FOR UPDATE/.test(sql)) throw dead;
      return { rows: [{ id: 3, room_id: null }] };
    },
    release() {},
  };
  const pool = {
    async query() { return { rows: [{ customer_id: 1, customer_name: "K" }] }; },
    async connect() { return client; },
  };
  const h = routes(pool);
  const out = await call(h["POST /api/racks/:id/room"], { params: { id: "3" }, body: { room_id: 5, row: 1 } });
  assert.equal(out.status, 409);
  assert.match(out.body.error, /noch einmal versuchen/);
});

test("Befund 3: Schrank in den Papierkorb sperrt erst den Raum, dann den Schrank (wie die Routen im Raum)", async () => {
  const stop = new Error("stop");
  const client = fakeClient([
    [/^SELECT room_id FROM racks WHERE id = \$1$/, { rows: [{ room_id: 5 }] }],
    [/^SELECT \* FROM racks WHERE id = \$1 FOR UPDATE/, stop],
  ]);
  await assert.rejects(trash.moveToTrash(client, { table: "racks", id: 3, customerId: 1, actor: "t" }), stop);
  const lockRoom = client.log.findIndex((q) => /FROM rack_rooms WHERE id = \$1 FOR UPDATE/.test(q));
  const lockRack = client.log.findIndex((q) => /FROM racks WHERE id = \$1 FOR UPDATE/.test(q));
  assert.ok(lockRoom >= 0 && lockRack > lockRoom, client.log.join("\n"));
  // ein Schrank ohne Raum braucht keine Raumsperre
  const free = fakeClient([
    [/^SELECT room_id FROM racks WHERE id = \$1$/, { rows: [{ room_id: null }] }],
    [/^SELECT \* FROM racks WHERE id = \$1 FOR UPDATE/, stop],
  ]);
  await assert.rejects(trash.moveToTrash(free, { table: "racks", id: 3, customerId: 1, actor: "t" }), stop);
  assert.ok(!free.log.some((q) => /rack_rooms/.test(q)));
});

test("Befund 7: PATCH Raum lehnt leeren oder ungültigen Standort ab, statt ihn zu leeren", async () => {
  const before = room({ customer_name: "K" });
  const pool = {
    async query(sql, params) {
      if (/FROM rack_rooms rr JOIN customers/.test(sql)) return { rows: [before] };
      if (/FROM locations/.test(sql)) return { rows: Number(params[0]) === 7 ? [{ id: 7 }] : [] };
      return { rows: [] };
    },
    async connect() { throw new Error("darf bei abgelehnter Eingabe nicht erreicht werden"); },
  };
  const h = routes(pool)["PATCH /api/rack-rooms/:id"];
  for (const bad of ["", "abc", null, 0, "-3", 999]) {
    const out = await call(h, { params: { id: "5" }, body: { location_id: bad } });
    assert.equal(out.status, 400, `location_id ${JSON.stringify(bad)}`);
    assert.match(out.body.error, /Standort/);
  }
});

test("Befund 7: Schrankliste zeichnet „Ohne Standort“ auch für Räume ohne Standort", () => {
  const src = read("public", "app-itdoku-tabs.js");
  assert.match(src, /unassigned\.length > 0 \|\| roomsByLocation\.has\("none"\)/);
  assert.match(src, /locations\.length === 0 && unassigned\.length === 0 && !rooms\.length/);
});

test("Befund 4: Wiederherstellen eines Schranks nimmt keinen anderen Standort in den Raum mit", async () => {
  const answers = (roomLoc) => [[/FROM rack_rooms WHERE id = \$1 FOR UPDATE/, { rows: [{ name: "Serverraum", row_names: ["Reihe 1"], location_id: roomLoc }] }], [/count\(\*\)/, { rows: [{ n: 2 }] }]];
  // gleicher Standort: ans Ende der Reihe
  const ok = { room_id: 5, room_row: 1, room_pos: 1, location_id: 7 };
  const notes = await trash._test.preflight(fakeClient(answers(7)), "racks", ok);
  assert.deepEqual(notes, []);
  assert.deepEqual([ok.room_id, ok.room_row, ok.room_pos], [5, 1, 3]);
  // Raum steht inzwischen woanders: Schrank kommt ohne Raum zurück und behält seinen Standort, der Grund wird gemeldet
  const moved = { room_id: 5, room_row: 1, room_pos: 1, location_id: 7 };
  const notes2 = await trash._test.preflight(fakeClient(answers(8)), "racks", moved);
  assert.equal(notes2.length, 1);
  assert.match(notes2[0], /Serverraum/);
  assert.deepEqual([moved.room_id, moved.room_row, moved.room_pos, moved.location_id], [null, null, null, 7]);
  // Raum ohne Standort nimmt jeden Schrank
  const any = { room_id: 5, room_row: 1, room_pos: 1, location_id: 7 };
  assert.deepEqual(await trash._test.preflight(fakeClient(answers(null)), "racks", any), []);
  assert.equal(any.room_id, 5);
});

test("Befund 4: Wiederherstellen eines Raums stellt nur Schränke vom Standort des Raums zurück", async () => {
  const racks = { 11: { name: "Passt", room_id: null, location_id: 7 }, 12: { name: "Umgezogen", room_id: null, location_id: 8 } };
  const client = fakeClient([
    [/FROM rack_rooms WHERE id = \$1$/, { rows: [{ row_names: ["Reihe 1"], location_id: 7 }] }],
    [/FROM racks WHERE id = \$1 FOR UPDATE/, (p) => ({ rows: racks[p[0]] ? [racks[p[0]]] : [] })],
  ]);
  const skipped = await trash._test.CHILDREN.rack_rooms.restore(
    client,
    { placements: [{ rack_id: 11, row: 1, pos: 1 }, { rack_id: 12, row: 1, pos: 2 }] },
    { recordId: 5 }
  );
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /Umgezogen.*anderen Standort/);
  const update = client.calls.find((c) => /^UPDATE racks r SET room_id/.test(c.text));
  assert.ok(update, "der passende Schrank wird zurückgestellt");
  assert.deepEqual(update.params[2], [11], "der umgezogene nicht");
});

test("Befund 4: Raum ohne Standort und Standort-Wiederherstellung — Quelltext nutzt locationChange aus racks-room.js", () => {
  const src = read("trash.js");
  assert.match(src, /R\.locationChange\(cur\.rows\[0\], room\)/);
  assert.match(src, /R\.locationChange\(row, room\.rows\[0\]\)/);
});

test("Befund 2: jede neue Zeichnung der Raumansicht gibt die 3D-Szene frei", () => {
  const src = read("public", "racks-room-ui.js");
  const body = /function drawRoomView\(data\) \{([\s\S]*?)\n\}/.exec(src)[1];
  assert.ok(body.includes("room3dClose()"), "drawRoomView ruft room3dClose()");
  assert.ok(body.indexOf("room3dClose()") < body.indexOf("view.innerHTML"), "vor dem Neuzeichnen, nicht danach");
});

test("Fachboden: sein Name steht in eigenem Durchgang über den Tischgeräten und im Tooltip der Geräte", () => {
  const src = read("public", "racks-room-ui.js");
  assert.match(src, /rr-shelf-name/);
  assert.ok(src.indexOf("${devs}") > 0);
  assert.match(src, /\.join\(""\) \+ shelfNames/, "Name nach allen Geräten gezeichnet");
  assert.match(src, /auf Fachboden\$\{shelfOf\.get/);
  assert.match(read("public", "styles.css"), /\.rr-shelf-name \{/);
});

test("Befund 8: Wiederherstellen meldet 23505 (Platz belegt) und 40P01 als 409, nicht als 500; nach 40P01 beginnt es bis zu dreimal von vorn", async () => {
  for (const [code, re, tries] of [["23505", /inzwischen belegt/, 1], ["40P01", /noch einmal versuchen/, 3]]) {
    const boom = Object.assign(new Error("db"), { code });
    let n = 0;
    const client = {
      async query(sql) {
        if (/^SELECT \* FROM record_trash/.test(sql)) {
          n++;
          throw boom;
        }
        return { rows: [] };
      },
      release() {},
    };
    const handlers = {};
    const app = { get() {}, put() {}, patch() {}, delete() {}, post: (p, h) => (handlers[p] = h) };
    trash.registerTrashRoutes(app, { pool: { async connect() { return client; }, async query() { return { rows: [] }; } }, logAudit: async () => {}, currentUser: () => "t" });
    const out = await call(handlers["/api/trash/:id/restore"], { params: { id: "1" } });
    assert.deepEqual([out.status, n], [409, tries], code);
    assert.match(out.body.error, re);
  }
});
