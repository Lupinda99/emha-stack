// Schrank vor Ort prüfen gegen eine Wegwerf-Datenbank (2026-12-24, rack-check-routes.js): beginnen, antippen, zu zweit,
// abschließen, Abweichung erledigen, verwerfen; Prüfung und vorbereiteter Tausch überstehen den Papierkorb des Schranks.
// Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Schrank vor Ort prüfen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  let k;
  const f = {};
  const start = (rack, headers) => k.json("POST", `/api/racks/${rack}/check`, {}, headers);
  const set = (id, results, headers, more = {}) => k.json("PATCH", `/api/rack-checks/${id}`, { results, ...more }, headers);
  const get = async (rack) => (await k.json("GET", `/api/racks/${rack}/check`)).body;
  const head = async (rack) => (await k.json("GET", `/api/racks/${rack}`)).body.check;

  before(async () => {
    k = await rackDb();
    f.rack = await k.addRack(k.kunde, "Verteiler");
    f.pf = await k.addDevice(f.rack, { name: "PF1", type: "patchpanel", position_u: 1, height_u: 1, port_count: 4 });
    f.sw = await k.addDevice(f.rack, { name: "SW1", type: "switch", position_u: 2, height_u: 1, port_count: 4 });
    f.other = await k.addRack(k.kunde, "Etage");
    f.sw2 = await k.addDevice(f.other, { name: "SW2", type: "switch", position_u: 1, height_u: 1, port_count: 4 });
    f.ports = async (d) => Promise.all([1, 2, 3, 4].map((n) => k.port(d, n)));
  });
  after(() => k && k.close());

  test("Beginnen, antippen, zurücknehmen; wer dazukommt, prüft an derselben weiter; am Schrank steht der Stand", async () => {
    assert.equal(await head(f.rack), null, "nie geprüft: nichts zu sagen");
    const first = await start(f.rack, { "x-user": "anna" });
    assert.equal(first.status, 201);
    const id = first.body.check.id;
    const second = await start(f.rack, { "x-user": "ben" });
    assert.deepEqual([second.status, second.body.check.id, second.body.check.started_by], [200, id, "anna"]);
    const [p1, p2, p3] = await f.ports(f.sw);
    const r = await set(id, [{ port_id: p1, r: "ok" }, { port_id: p2, r: "abw", note: "  Kabel fehlt " }], { "x-user": "ben" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.results[p1].r, r.body.results[p1].by, r.body.results[p2].note], ["ok", "ben", "Kabel fehlt"]);
    // Zwei Handys zugleich: beide Antworten bleiben.
    await Promise.all([set(id, [{ port_id: p3, r: "ok" }]), set(id, [{ port_id: (await f.ports(f.pf))[0], r: "ok" }])]);
    assert.equal(Object.keys((await get(f.rack)).open.results).length, 4);
    const back = await set(id, [{ port_id: p3, r: null }]);
    assert.deepEqual([Object.keys(back.body.results).length, back.body.results[p3]], [3, undefined], "zurück kommen alle Antworten, auch die der anderen");
    const h = await head(f.rack);
    assert.deepEqual([h.open.total, h.open.done, h.open.ok, h.open.issues, h.open.started_by, h.last], [8, 3, 2, 1, "anna", null]);
  });

  test("Prüfungen: fremder Anschluss, unbekannte Antwort, zu lange Notiz, leerer Rumpf, unbekannte Prüfung", async () => {
    const { id } = (await get(f.rack)).open;
    const [p] = await f.ports(f.sw2);
    const [own] = await f.ports(f.sw);
    assert.equal((await set(id, [{ port_id: p, r: "ok" }])).status, 404, "Anschluss aus einem anderen Schrank");
    assert.equal((await set(id, [{ port_id: own, r: "vielleicht" }])).status, 400);
    assert.equal((await set(id, [{ port_id: own, r: "abw", note: "x".repeat(301) }])).status, 400);
    assert.equal((await set(id, [])).status, 400);
    assert.equal((await set(999999, [{ port_id: own, r: "ok" }])).status, 404);
    assert.equal((await k.json("GET", "/api/racks/999999/check")).status, 404);
  });

  test("Abschließen: am Schrank stehen Tag, Person und offene Abweichungen; erledigen geht, anderes nicht mehr", async () => {
    const { id } = (await get(f.rack)).open;
    const fin = await k.json("POST", `/api/rack-checks/${id}/finish`, {}, { "x-user": "anna" });
    assert.equal(fin.status, 200, JSON.stringify(fin.body));
    assert.deepEqual(fin.body.count, { total: 8, ok: 2, issues: 1, done: 3 });
    assert.deepEqual([k.audits.at(-1).entityType, k.audits.at(-1).entityName, k.audits.at(-1).action, k.audits.at(-1).detail], ["rack", "Verteiler", "reviewed", "Vor Ort geprüft: 2 Anschlüsse stimmen, 1 Abweichung, 5 nicht geprüft"]);
    const h = await head(f.rack);
    assert.deepEqual([h.open, h.last.finished_by, h.last.issues], [null, "anna", 1]);
    assert.equal((await k.json("POST", `/api/rack-checks/${id}/finish`)).status, 409);
    const [p1, p2] = await f.ports(f.sw);
    assert.equal((await set(id, [{ port_id: p1, r: "abw" }])).status, 409);
    const done = await set(id, [{ port_id: p2, r: "ok" }], { "x-user": "ben" });
    assert.deepEqual([done.body.results[p2].r, done.body.results[p2].fixed], ["ok", "Kabel fehlt"]);
    assert.equal(k.audits.at(-1).detail, "Abweichung erledigt: SW1 Port 2 – Kabel fehlt");
    assert.equal((await head(f.rack)).last.issues, 0);
  });

  test("Ohne eine einzige Antwort lässt sich nichts abschließen; verwerfen räumt weg; aufgehoben werden die letzten fünf", async () => {
    const id = (await start(f.rack)).body.check.id;
    assert.equal((await k.json("POST", `/api/rack-checks/${id}/finish`)).status, 400);
    assert.equal((await k.json("DELETE", `/api/rack-checks/${id}`)).status, 204);
    assert.equal((await get(f.rack)).open, null);
    const [p] = await f.ports(f.sw);
    for (let i = 0; i < 7; i++) {
      const c = (await start(f.rack)).body.check.id;
      await set(c, [{ port_id: p, r: "ok" }]);
      await k.json("POST", `/api/rack-checks/${c}/finish`);
    }
    assert.equal((await k.one(`SELECT count(*)::int AS n FROM rack_checks WHERE rack_id = $1`, [f.rack])).n, 5);
    assert.ok((await get(f.rack)).last, "die neueste ist dabei");
  });

  test("Ein Schrank ohne eingetragene Anschlüsse lässt sich abschließen, sonst bliebe seine Frist für immer offen", async () => {
    const rack = await k.addRack(k.kunde, "Nur Blenden");
    const id = (await start(rack)).body.check.id;
    const done = await k.json("POST", `/api/rack-checks/${id}/finish`, { check_months: 12 });
    assert.deepEqual([done.status, done.body.due.months], [200, 12]);
    assert.equal(k.audits.at(-2).detail, "Vor Ort geprüft: keine Anschlüsse eingetragen");
  });

  test("Zu zweit: „Rest stimmt“ mit altem Stand lässt stehen, was der Kollege gerade beantwortet hat, und liefert es mit", async () => {
    const id = (await start(f.rack)).body.check.id;
    const ports = await f.ports(f.sw);
    await set(id, [{ port_id: ports[1], r: "abw", note: "falsche Farbe" }], { "x-user": "ben" });
    const rest = await set(id, ports.map((p) => ({ port_id: p, r: "ok" })), { "x-user": "anna" }, { open_only: true });
    assert.deepEqual(ports.map((p) => [rest.body.results[p].r, rest.body.results[p].by]), [["ok", "anna"], ["abw", "ben"], ["ok", "anna"], ["ok", "anna"]]);
    assert.equal((await get(f.rack)).open.results[ports[1]].note, "falsche Farbe");
    // Einzeln angetippt gilt die neue Antwort.
    await set(id, [{ port_id: ports[1], r: "ok" }], { "x-user": "anna" });
    assert.equal((await get(f.rack)).open.results[ports[1]].r, "ok");
    assert.equal((await k.json("DELETE", `/api/rack-checks/${id}`)).status, 204);
    assert.deepEqual([k.audits.at(-1).action, k.audits.at(-1).detail], ["updated", "Prüfung vor Ort verworfen: 4 Anschlüsse stimmen, keine Abweichung, 4 nicht geprüft"]);
  });

  test("Jemand anders war schneller: seine Antwort bleibt, bis man sie gesehen hat; „erledigt“ von zweien ist kein Fehler", async () => {
    const id = (await start(f.rack)).body.check.id;
    const [p1, p2] = await f.ports(f.sw);
    const ben = await set(id, [{ port_id: p1, r: "abw", note: "Port tot" }], { "x-user": "ben" });
    const mine = await set(id, [{ port_id: p1, r: "ok", seen: "" }, { port_id: p2, r: "ok", seen: "" }], { "x-user": "anna" });
    assert.deepEqual([mine.body.kept, mine.body.results[p1].note, mine.body.results[p2].r], [[p1], "Port tot", "ok"]);
    const again = await set(id, [{ port_id: p1, r: "abw", note: "Port tot, Licht aus", seen: ben.body.results[p1].at }], { "x-user": "anna" });
    assert.deepEqual([again.body.kept, again.body.results[p1].by], [[], "anna"]);
    await k.json("POST", `/api/rack-checks/${id}/finish`);
    const both = await Promise.all([set(id, [{ port_id: p1, r: "ok" }]), set(id, [{ port_id: p1, r: "ok" }])]);
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
  });

  test("Gerät getauscht: seine offene Abweichung nennt weiter, wo sie war, und lässt sich abhaken", async () => {
    const site = await k.site("Umzug");
    const port = await k.port(site.sw, 5);
    const id = (await start(site.rack)).body.check.id;
    await set(id, [{ port_id: port, r: "abw", note: "Buchse lose" }]);
    await k.json("POST", `/api/rack-checks/${id}/finish`);
    assert.equal((await k.json("POST", `/api/devices/${site.sw}/swap`, { target: site.target, moves: await site.all() })).status, 201);
    assert.equal((await get(site.rack)).last.results[port].name, "SW Umzug Port 5");
    assert.equal((await set(id, [{ port_id: port, r: "ok" }])).status, 200);
    assert.equal(k.audits.at(-1).detail, "Abweichung erledigt: SW Umzug Port 5 – Buchse lose");
  });

  test("Teilprüfung: Abweichungen von vorher, die diesmal niemand angesehen hat, bleiben am Schrank offen", async () => {
    const [p1, p2, p3] = await f.ports(f.sw);
    const first = (await start(f.rack)).body.check.id;
    await set(first, [{ port_id: p1, r: "abw", note: "Etikett fehlt" }, { port_id: p2, r: "abw", note: "Buchse lose" }], { "x-user": "anna" });
    await k.json("POST", `/api/rack-checks/${first}/finish`);
    const second = (await start(f.rack)).body.check.id;
    await set(second, [{ port_id: p3, r: "ok" }, { port_id: p2, r: "ok" }]);
    const fin = await k.json("POST", `/api/rack-checks/${second}/finish`);
    assert.deepEqual([fin.body.count.done, fin.body.count.issues, fin.body.carried], [2, 0, 1], "gezählt wird nur, was diesmal geprüft wurde");
    assert.equal(k.audits.at(-1).detail, "Vor Ort geprüft: 2 Anschlüsse stimmen, keine neue Abweichung, 1 von früher noch offen, 6 nicht geprüft");
    const last = (await get(f.rack)).last;
    assert.deepEqual([last.id, last.results[p1].note, last.results[p1].by, last.results[p2].r], [second, "Etikett fehlt", "anna", "ok"]);
    assert.equal((await head(f.rack)).last.issues, 1);
    assert.equal((await set(second, [{ port_id: p1, r: "ok" }])).status, 200, "und lässt sich dort abhaken");
    assert.equal((await head(f.rack)).last.issues, 0);
  });

  test("Schrank gelöscht und wiederhergestellt: laufende Prüfung und vorbereiteter Tausch sind wieder da", async () => {
    const [p] = await f.ports(f.sw2);
    const c = (await start(f.other)).body.check.id;
    await set(c, [{ port_id: p, r: "abw", note: "Beschriftung fehlt" }]);
    await k.connect(p, (await f.ports(f.pf))[3]);
    const plan = await k.json("POST", `/api/devices/${f.sw2}/swap`, { plan: true, target: { name: "SW2 neu", type: "switch", position_u: 1, height_u: 1, port_count: 8 }, moves: [{ port_id: p, to: 1 }] });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    assert.equal((await k.json("DELETE", `/api/racks/${f.other}`)).status, 204);
    const { id } = await k.one(`SELECT id FROM record_trash WHERE table_name = 'racks' AND record_id = $1`, [f.other]);
    const client = await k.pool.connect();
    try {
      await client.query("BEGIN");
      const back = await k.trash.restoreFromTrash(client, id);
      assert.deepEqual(back.skipped, []);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const open = (await get(f.other)).open;
    assert.deepEqual([open.id, open.results[p].note], [c, "Beschriftung fehlt"]);
    const swap = (await k.json("GET", `/api/device-swaps/${plan.body.swap_id}`)).body.swap;
    assert.deepEqual([swap.status, swap.device_id, swap.moves.length], ["geplant", f.sw2, 1]);
    assert.equal((await k.json("POST", `/api/device-swaps/${swap.id}/finish`)).status, 200);
  });
}
