// Anschlüsse markieren gegen eine Wegwerf-Datenbank (2026-12-24, Migration 202612240900_schrank_tausch_pruefung.sql):
// reservieren, defekt melden, aufheben; was das beim Stecken bewirkt (Patch-Schritte und „Verbindung anlegen“), Rückgängig,
// Papierkorb. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Anschlüsse markieren (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  let k;
  const f = {};
  const mark = (deviceId, ids, m, note = "", headers) => k.json("PUT", `/api/devices/${deviceId}/port-marks`, { port_ids: ids, mark: m, note }, headers);
  const patch = (ops, more = {}, headers) => k.json("POST", `/api/customers/${k.kunde}/patch`, { ops, ...more }, headers);
  const markOf = (id) => k.one(`SELECT mark, mark_note FROM ports WHERE id = $1`, [id]);
  const last = () => k.audits[k.audits.length - 1];

  before(async () => {
    k = await rackDb();
    f.rack = await k.addRack(k.kunde, "Verteiler");
    f.pf = await k.addDevice(f.rack, { name: "PF1", type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    f.sw = await k.addDevice(f.rack, { name: "SW1", type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 1 });
    f.fremdRack = await k.addRack(k.fremd, "Fremd");
    f.fsw = await k.addDevice(f.fremdRack, { name: "FSW", type: "switch", position_u: 1, height_u: 1, port_count: 8 });
  });
  after(() => k && k.close());

  test("mehrere Anschlüsse in einem Schritt, ein Eintrag im Verlauf, sichtbar in Schrank, Patchdaten und Auswahl", async () => {
    const ids = await Promise.all([10, 11, 12].map((n) => k.port(f.sw, n)));
    const r = await mark(f.sw, ids, "reserviert", "Kameras Halle");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.changed, 3);
    assert.deepEqual(last(), {
      customerId: k.kunde, customerName: "Schrank-Kunde", entityType: "device", entityName: "SW1", action: "updated",
      detail: "Port 10, Port 11, Port 12 reserviert: Kameras Halle · Schrank Verteiler", actor: "tester",
    });
    // Noch einmal dasselbe ändert nichts und schreibt nichts.
    const n = k.audits.length;
    assert.equal((await mark(f.sw, ids, "reserviert", "Kameras Halle")).body.changed, 0);
    assert.equal(k.audits.length, n);
    const rack = (await k.json("GET", `/api/racks/${f.rack}`)).body.devices.find((d) => d.id === f.sw).ports.find((p) => p.id === ids[0]);
    assert.deepEqual([rack.mark, rack.mark_note], ["reserviert", "Kameras Halle"]);
    const graph = (await k.json("GET", `/api/customers/${k.kunde}/patch`)).body.devices.find((d) => d.id === f.sw).ports;
    assert.deepEqual(graph.find((p) => p.id === ids[1]).mark, "reserviert");
    assert.equal("mark" in graph.find((p) => p.port_number === 1), false, "ohne Markierung bleibt die Antwort so klein wie bisher");
    const pick = (await k.json("GET", `/api/customers/${k.kunde}/racks-ports`)).body.find((x) => x.rack.id === f.rack).devices.find((d) => d.id === f.sw).ports;
    assert.equal(pick.find((p) => p.id === ids[2]).mark_note, "Kameras Halle");
    const sheet = (await k.json("GET", `/api/devices/${f.sw}/patchlist`)).body.ports.find((p) => p.nr === 10);
    assert.deepEqual([sheet.mark, sheet.mark_note], ["reserviert", "Kameras Halle"]);
  });

  test("Prüfungen: unbekannte Art, zu langer Grund, leere Auswahl, fremde und falsche Anschlüsse, belegte nicht reservierbar", async () => {
    const [p1, p2] = [await k.port(f.sw, 1), await k.port(f.pf, 1)];
    assert.equal((await mark(f.sw, [p1], "kaputt")).status, 400);
    assert.equal((await mark(f.sw, [p1], "defekt", "x".repeat(201))).status, 400);
    assert.equal((await mark(f.sw, [], "defekt")).status, 400);
    assert.equal((await mark(f.sw, ["abc"], "defekt")).status, 400);
    assert.equal((await mark(f.sw, [p2], "defekt")).status, 404, "Anschluss eines anderen Geräts");
    assert.equal((await mark(f.sw, [await k.port(f.fsw, 1)], "defekt")).status, 404, "Anschluss eines fremden Kunden");
    assert.equal((await mark(999999, [p1], "defekt")).status, 404);
    await k.connect(p1, p2);
    const busy = await mark(f.sw, [p1, await k.port(f.sw, 2)], "reserviert");
    assert.equal(busy.status, 409);
    assert.match(busy.body.error, /nur ein freier Anschluss\. Belegt: Port 1\./);
    assert.equal((await markOf(await k.port(f.sw, 2))).mark, "", "alles oder nichts");
    // Defekt darf auch einer sein, in dem noch ein Kabel steckt.
    assert.equal((await mark(f.sw, [p1], "defekt", "Kontakt lose")).status, 200);
  });

  test("Stecken: defekt lehnt ab, reserviert fragt nach und ist danach eingelöst; Rückgängig stellt die Reservierung wieder her", async () => {
    const [bad, res] = [await k.port(f.sw, 5), await k.port(f.sw, 10)];
    const [a, b] = [await k.port(f.pf, 5), await k.port(f.pf, 10)];
    await mark(f.sw, [bad], "defekt", "Buchse locker");
    const no = await patch([{ op: "connect", port_a_id: a, port_b_id: bad }], { confirm: true });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /„SW1“, Port 5 ist defekt \(Buchse locker\)\./);
    const ask = await patch([{ op: "connect", port_a_id: b, port_b_id: res }]);
    assert.equal(ask.status, 409);
    assert.equal(ask.body.needs_confirm, true);
    assert.deepEqual(ask.body.warnings, ["„SW1“, Port 10 ist reserviert (Kameras Halle)."]);
    const session = "sitzung-marken-1";
    const ok = await patch([{ op: "connect", port_a_id: b, port_b_id: res }], { confirm: true, session });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(await markOf(res), { mark: "", mark_note: "" });
    assert.match(last().detail, /^Reservierung eingelöst \(Kameras Halle\) · Schrank Verteiler$/);
    const undo = await patch(ok.body.undo, { session });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.deepEqual(await markOf(res), { mark: "reserviert", mark_note: "Kameras Halle" });
  });

  test("Stecken am reservierten Anschluss, den die Oberfläche schon genannt hat (reserved): keine zweite Rückfrage – die des anderen Endes bleibt", async () => {
    const [res, target] = [await k.port(f.sw, 11), await k.port(f.pf, 11)];
    await mark(f.pf, [target], "reserviert", "Drucker");
    const ask = await patch([{ op: "connect", port_a_id: res, port_b_id: target, reserved: [res] }]);
    assert.equal(ask.status, 409);
    assert.deepEqual(ask.body.warnings, ["„PF1“, Port 11 ist reserviert (Drucker)."]);
    await mark(f.pf, [target], "");
    assert.equal((await patch([{ op: "connect", port_a_id: res, port_b_id: target, reserved: [res] }])).status, 200);
    assert.equal((await markOf(res)).mark, "");
  });

  test("Umstecken auf einen reservierten Anschluss: fragt nach, löst ein, Rückgängig stellt her", async () => {
    const [x, from, to] = [await k.port(f.pf, 20), await k.port(f.sw, 20), await k.port(f.sw, 12)];
    const id = await k.connect(x, from);
    const op = { op: "move", id, from_port_id: from, to_port_id: to };
    assert.equal((await patch([op])).body.needs_confirm, true);
    const session = "sitzung-marken-2";
    const ok = await patch([op], { confirm: true, session });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await markOf(to)).mark, "");
    assert.match(last().detail, /^Umgesteckt: SW1 Port 20 → SW1 Port 12 · Reservierung eingelöst \(Kameras Halle\)/);
    assert.equal((await patch(ok.body.undo, { session })).status, 200);
    assert.deepEqual(await markOf(to), { mark: "reserviert", mark_note: "Kameras Halle" });
  });

  test("„Verbindung anlegen“ (POST /api/connections) hält sich an dieselben Regeln", async () => {
    const [bad, res] = [await k.port(f.sw, 5), await k.port(f.sw, 12)];
    const [a, b] = [await k.port(f.pf, 6), await k.port(f.pf, 7)];
    const no = await k.json("POST", "/api/connections", { port_a_id: a, port_b_id: bad, confirm: true });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /SW1 Port 5 ist defekt \(Buchse locker\)\./);
    const ask = await k.json("POST", "/api/connections", { port_a_id: b, port_b_id: res });
    assert.equal(ask.status, 409);
    assert.equal(ask.body.needs_confirm, true);
    assert.equal((await k.json("POST", "/api/connections", { port_a_id: b, port_b_id: res, confirm: true })).status, 201);
    assert.equal((await markOf(res)).mark, "");
    assert.match(last().detail, /^Reservierung eingelöst \(Kameras Halle\)/);
  });

  test("Gerät aus dem Papierkorb zurück: Markierungen kommen mit", async () => {
    const id = await k.addDevice(f.rack, { name: "SW-Weg", type: "switch", position_u: 6, height_u: 1, port_count: 8 });
    const p = await k.port(id, 3);
    await mark(id, [p], "defekt", "Blitzschlag");
    assert.equal((await k.json("DELETE", `/api/devices/${id}`)).status, 204);
    const { id: trashId } = await k.one(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [id]);
    const client = await k.pool.connect();
    try {
      await client.query("BEGIN");
      await k.trash.restoreFromTrash(client, trashId);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    assert.deepEqual(await markOf(await k.port(id, 3)), { mark: "defekt", mark_note: "Blitzschlag" });
  });
}
