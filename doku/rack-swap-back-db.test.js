// Gerät tauschen, wenn zwischendurch etwas passiert (2026-12-24, rack-swap-routes.js, trash.js): Vorbereitungen auf veraltetem Stand,
// Zurücknehmen nach Änderungen am neuen Gerät, Ziel mit eigenen Reservierungen und Verknüpfungen, Papierkorb in ungewöhnlicher
// Reihenfolge, gleichzeitige Arbeit. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Tausch unter Änderungen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  let k;
  const swap = (id, body) => k.json("POST", `/api/devices/${id}/swap`, body);
  const finish = (id) => k.json("POST", `/api/device-swaps/${id}/finish`);
  const undo = (id) => k.json("POST", `/api/device-swaps/${id}/undo`);
  const ok = (r, status = 200) => (assert.equal(r.status, status, JSON.stringify(r.body)), r.body);
  const conn = (id) => k.one(`SELECT port_a_id, port_b_id FROM connections WHERE id = $1`, [id]);
  const portRow = (id) => k.one(`SELECT label, mark, mark_note FROM ports WHERE id = $1`, [id]);
  const device = (id) => k.one(`SELECT * FROM devices WHERE id = $1`, [id]);
  const mark = async (dev, nr, kind, note = "") => ok(await k.json("PUT", `/api/devices/${dev}/port-marks`, { port_ids: [await k.port(dev, nr)], mark: kind, note }));
  const label = async (dev, nr, text) => ok(await k.json("PATCH", `/api/ports/${await k.port(dev, nr)}`, { label: text }));
  // Zuordnung samt Kennung dessen, was dort steckt – wie die Oberfläche sie schickt.
  const withSig = async (dev, moves) => {
    const S = require("./public/racks-swap");
    const g = require("./public/racks-patch").buildGraph(ok(await k.json("GET", `/api/customers/${k.kunde}/patch`)));
    const sig = new Map(S.itemsOf(g, g.devices.get(dev)).map((it) => [it.portId, it.sig]));
    return moves.map((m) => ({ ...m, sig: sig.get(m.port_id) || "" }));
  };

  before(async () => { k = await rackDb(); });
  after(() => k && k.close());

  test("Vorbereitet: Reservierung und Beschriftung ohne Kabel ziehen beim Abschluss genauso mit um wie beim Soforttausch", async () => {
    const f = await k.site("A");
    await mark(f.sw, 9, "reserviert", "Kamera");
    await label(f.sw, 10, "Gastnetz");
    const [p9, p10] = [await k.port(f.sw, 9), await k.port(f.sw, 10)];
    const { swap_id: id } = ok(await swap(f.sw, { target: f.target, moves: [...(await f.all()), { port_id: p9, to: 9 }, { port_id: p10, to: 12 }], plan: true }), 201);
    const list = ok(await k.json("GET", `/api/device-swaps/${id}`)).swap;
    assert.deepEqual(list.texts, [{ port_id: p9, to: 9 }, { port_id: p10, to: 12 }]);
    assert.equal(list.moves.length, 3, "umzustecken ist nur, wo etwas steckt");
    const neu = ok(await finish(id)).device_id;
    assert.deepEqual(await portRow(await k.port(neu, 9)), { label: "", mark: "reserviert", mark_note: "Kamera" });
    assert.equal((await portRow(await k.port(neu, 12))).label, "Gastnetz");
  });

  test("Veralteter Plan: ein anderes Kabel an „nicht übernehmen“ und ein neues an einem beschrifteten Anschluss halten den Abschluss auf", async () => {
    const f = await k.site("B");
    await label(f.sw, 10, "Gastnetz");
    const p7 = await k.port(f.sw, 7);
    const moves = [...(await f.all({ 7: null })), { port_id: await k.port(f.sw, 10), to: 10 }];
    const { swap_id: id } = ok(await swap(f.sw, { target: f.target, moves, plan: true }), 201);
    // Port 7: das alte Kabel raus, ein anderes hinein. Port 1: ebenso, aber der bekommt ja einen Platz.
    ok(await k.json("DELETE", `/api/connections/${f.c7}`), 204);
    const other = await k.connect(p7, await k.port(f.pf, 8));
    const no = await finish(id);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /geändert: Port 7 braucht einen Platz/);
    assert.equal(no.body.outdated, true);
    assert.ok(await conn(other), "nichts ist im Papierkorb gelandet");
    ok(await k.json("DELETE", `/api/connections/${other}`), 204);
    await k.connect(await k.port(f.sw, 10), await k.port(f.pf, 10));
    assert.match((await finish(id)).body.error, /Port 10 braucht einen Platz/);
    // Beim Soforttausch nennt die Oberfläche, was sie gesehen hat; hat sich das geändert, gilt dasselbe.
    const seen = (await withSig(f.sw, [...(await f.all({ 7: undefined })), { port_id: await k.port(f.sw, 10), to: null }])).map((m) => (m.to === null ? { ...m, sig: "k1" } : m));
    assert.match((await swap(f.sw, { target: f.target, moves: seen })).body.error, /Port 10 braucht einen Platz/);
    ok(await swap(f.sw, { target: f.target, moves: await withSig(f.sw, [...(await f.all({ 7: undefined })), { port_id: await k.port(f.sw, 10), to: null }]) }), 201);
  });

  test("Haken gelten dem Kabel: steckt an dem Anschluss inzwischen ein anderes, ist der Schritt wieder offen", async () => {
    const f = await k.site("C");
    const p7 = await k.port(f.sw, 7);
    const { swap_id: id } = ok(await swap(f.sw, { target: f.target, moves: await f.all(), plan: true }), 201);
    ok(await k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [p7, await k.port(f.sw, 1)], done: true }));
    ok(await k.json("DELETE", `/api/connections/${f.c7}`), 204);
    await k.connect(p7, await k.port(f.pf, 8));
    ok(await finish(id));
    const { moves } = ok(await k.json("GET", `/api/device-swaps/${id}`)).swap;
    assert.deepEqual(moves.map((m) => [m.from, !!m.done_at]), [["Port 1", true], ["Port 7", false], ["SFP 1", false]]);
  });

  test("Stromquelle und Anleitung gelten, wie sie beim Abschluss am alten Gerät stehen", async () => {
    const f = await k.site("D");
    const { swap_id: id } = ok(await swap(f.sw, { target: f.target, moves: await f.all(), plan: true }), 201);
    await k.pool.query(`UPDATE devices SET power_source = 'USV 2', know_url = 'https://know.test/neu' WHERE id = $1`, [f.sw]);
    const neu = await device(ok(await finish(id)).device_id);
    assert.deepEqual([neu.power_source, neu.know_url], ["USV 2", "https://know.test/neu"]);
  });

  test("Tischgerät auf demselben Boden: eine eigens gewählte Stelle bleibt, die alte Stelle folgt dem alten Gerät", async () => {
    const f = await k.site("E");
    const shelf = await k.addDevice(f.rack, { name: "Boden", type: "other", position_u: 10, height_u: 1, library_model: "generic-fachboden-1u-400" });
    const box = await k.addDevice(f.rack, { name: "Box alt", type: "router", shelf_id: shelf, shelf_x_mm: 0, width_mm: 100, height_mm: 30, port_count: 5 });
    const body = { name: "Box neu", type: "router", shelf_id: shelf, width_mm: 150, height_mm: 30, port_count: 5 };
    let { swap_id: id } = ok(await swap(box, { target: { ...body, shelf_x_mm: 250 }, moves: [], plan: true }), 201);
    const done = ok(await finish(id));
    assert.equal((await device(done.device_id)).shelf_x_mm, 250);
    ok(await undo(id));
    id = ok(await swap(box, { target: { ...body, shelf_x_mm: 0 }, moves: [], plan: true }), 201).swap_id;
    ok(await k.json("PATCH", `/api/devices/${box}`, { name: "Box alt", type: "router", shelf_id: shelf, shelf_x_mm: 200, width_mm: 100, height_mm: 30, port_count: 5 }));
    assert.equal((await device(ok(await finish(id)).device_id)).shelf_x_mm, 200);
  });

  test("Zurücknehmen nach Umstecken am neuen Gerät: das Kabel kommt an seinen alten Anschluss; eine neue Dose dort hält auf", async () => {
    const f = await k.site("F");
    const r = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    const [n7, n8] = [await k.port(r.device_id, 7), await k.port(r.device_id, 8)];
    ok(await k.json("POST", `/api/customers/${k.kunde}/patch`, { ops: [{ op: "move", id: f.c7, from_port_id: n7, to_port_id: n8 }], confirm: true }));
    const back = ok(await undo(r.swap_id));
    assert.deepEqual(back.notes, []);
    assert.equal((await conn(f.c7)).port_a_id, await k.port(f.sw, 7));
    // Patchfeld: auf den Anschluss, an den nur ein Kabel gewandert ist, kommt hinten eine Dose.
    const t = ok(await swap(f.pf, { target: { name: "PF neu", type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 }, moves: [{ port_id: await k.port(f.pf, 1), to: 1 }, { port_id: await k.port(f.pf, 7), to: 7 }] }), 201);
    const outlet = (items) => k.json("PUT", `/api/customers/${k.kunde}/outlets`, { items });
    ok(await outlet([{ port_id: await k.port(t.device_id, 1), label: "9.01" }]));
    const no = await undo(t.swap_id);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /etwas dazugekommen: Port 1\. Bitte erst dort trennen/);
    assert.equal((await k.one(`SELECT port_id FROM patch_outlets WHERE label = '9.01'`)).port_id, await k.port(t.device_id, 1));
  });

  test("Zurücknehmen, wenn sich Kabel und Reservierungen weiterbewegt haben: was woanders steckt, bleibt dort, mit Hinweis", async () => {
    const f = await k.site("G");
    const r = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    ok(await k.json("POST", `/api/customers/${k.kunde}/patch`, { ops: [{ op: "move", id: f.c7, from_port_id: await k.port(r.device_id, 7), to_port_id: await k.port(f.core, 3) }], confirm: true }));
    await mark(r.device_id, 12, "reserviert", "Türsprechstelle");
    const { notes } = ok(await undo(r.swap_id));
    assert.deepEqual(notes, ["Die Reservierung am neuen Gerät (Port 12) gilt am alten nicht", "Ein Kabel wurde inzwischen getrennt oder an ein anderes Gerät gesteckt und bleibt, wo es ist"]);
    assert.equal((await conn(f.c7)).port_a_id, await k.port(f.core, 3));
    assert.equal((await conn(f.c1)).port_b_id, await k.port(f.sw, 1));
  });

  test("Zurücknehmen mit Gerät auf der Rückseite derselben HE und mit neuem Fachboden am alten Platz; ein echter Blockierer wird genannt", async () => {
    const f = await k.site("H");
    await k.addDevice(f.rack, { name: "PDU hinten", type: "other", position_u: 2, height_u: 1, mount_side: "rear", power_port_count: 4 });
    const a = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    ok(await undo(a.swap_id));
    assert.equal((await device(f.sw)).position_u, 2);
    // Das neue Gerät steht auf einem Boden, der mit ihm entstand.
    const desk = { name: "Kiste", type: "switch", width_mm: 200, height_mm: 30, port_count: 24, sfp_port_count: 2, power_port_count: 1, new_shelf: { name: "Neuer Boden", position_u: 2, height_u: 1 } };
    const b = ok(await swap(f.sw, { target: desk, moves: await f.all() }), 201);
    ok(await undo(b.swap_id));
    assert.deepEqual((await k.all(`SELECT name FROM devices WHERE rack_id = $1 AND name IN ('Kiste', 'Neuer Boden')`, [f.rack])).length, 0, "Gerät und Boden sind beide weg");
    // Das neue Gerät zieht um, den alten Platz nimmt ein drittes: das steht in der Meldung, nicht der Weg, den man gerade geht.
    const c = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    ok(await k.json("PATCH", `/api/devices/${c.device_id}`, { name: "Neu H", position_u: 9 }));
    await k.addDevice(f.rack, { name: "Drittes", type: "other", position_u: 2, height_u: 1 });
    const no = await undo(c.swap_id);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /inzwischen belegt\. .*„Drittes“/);
    assert.doesNotMatch(no.body.error, /Tausch zurücknehmen/);
  });

  test("Ziel hatte dieselben Verknüpfungen und Dokumente schon: Zurücknehmen stellt beide Geräte wieder her, auch die Verknüpfung zwischen ihnen", async () => {
    const f = await k.site("I");
    const neu = await k.addDevice(f.rack, { name: "Parallel I", type: "switch", position_u: 8, height_u: 1, port_count: 24, sfp_port_count: 2 });
    const doc = (await k.one(`INSERT INTO documents (customer_id, title) VALUES ($1, 'Konfiguration I') RETURNING id`, [k.kunde])).id;
    const inv = (await k.one(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Inventar I') RETURNING id`, [k.kunde])).id;
    for (const id of [f.sw, neu]) {
      await k.pool.query(`INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, 'device', $2)`, [doc, id]);
      await k.pool.query(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label) VALUES ($1, 'device', $2, 'general_device', $3, 'gehört zu')`, [k.kunde, id, inv]);
    }
    await k.pool.query(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label) VALUES ($1, 'device', $2, 'device', $3, 'Ersatz für')`, [k.kunde, Math.min(f.sw, neu), Math.max(f.sw, neu)]);
    const state = async () => [
      (await k.all(`SELECT entity_id FROM document_links WHERE document_id = $1 ORDER BY 1`, [doc])).map((r) => r.entity_id),
      (await k.all(`SELECT a_id, b_id, label FROM relations WHERE a_id = ANY($1::int[]) AND a_type = 'device' ORDER BY label, a_id`, [[f.sw, neu]])).map((r) => [r.a_id, r.b_id, r.label]),
    ];
    const first = await state();
    const r = ok(await swap(f.sw, { target: { device_id: neu }, moves: await f.all() }), 201);
    assert.deepEqual(await state(), [[neu], [[neu, inv, "gehört zu"]]]);
    ok(await undo(r.swap_id));
    assert.deepEqual(await state(), first);
  });

  test("Reservierter Anschluss am schon eingebauten Ziel: das Kabel löst ihn ein, Zurücknehmen stellt ihn her; „defekt“ von danach bleibt", async () => {
    const f = await k.site("J");
    const neu = await k.addDevice(f.rack, { name: "Parallel J", type: "switch", position_u: 8, height_u: 1, port_count: 24, sfp_port_count: 2 });
    await mark(neu, 7, "reserviert", "Kamera Hof");
    await mark(f.sw, 9, "reserviert", "Alt");
    const clash = await swap(f.sw, { target: { device_id: neu }, moves: [...(await f.all({ 7: 8 })), { port_id: await k.port(f.sw, 9), to: 7 }] });
    assert.match(clash.body.error, /schon für etwas anderes reserviert/);
    const r = ok(await swap(f.sw, { target: { device_id: neu }, moves: [...(await f.all()), { port_id: await k.port(f.sw, 9), to: 9 }] }), 201);
    assert.deepEqual(await portRow(await k.port(neu, 7)), { label: "", mark: "", mark_note: "" });
    assert.equal((await portRow(await k.port(neu, 9))).mark_note, "Alt");
    await mark(neu, 9, "defekt", "wackelt");
    ok(await undo(r.swap_id));
    assert.deepEqual(await portRow(await k.port(neu, 7)), { label: "", mark: "reserviert", mark_note: "Kamera Hof" });
    assert.deepEqual(await portRow(await k.port(neu, 9)), { label: "", mark: "defekt", mark_note: "wackelt" }, "inzwischen defekt bleibt defekt");
    assert.equal((await portRow(await k.port(f.sw, 9))).mark_note, "Alt");
  });

  test("Der Weg zurück überlebt: neues Gerät gelöscht und wiederhergestellt, oder selbst getauscht und zurückgenommen", async () => {
    const f = await k.site("K");
    const one = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    ok(await k.json("DELETE", `/api/devices/${one.device_id}`), 204);
    await assert.doesNotReject(k.restore("devices", one.device_id));
    const two = ok(await swap(one.device_id, { target: { ...f.target, name: "Drittes K" }, moves: await Promise.all([1, 7, 25].map(async (n) => ({ port_id: await k.port(one.device_id, n), to: n }))) }), 201);
    ok(await undo(two.swap_id));
    ok(await undo(one.swap_id));
    assert.equal((await conn(f.c7)).port_a_id, await k.port(f.sw, 7));
    assert.equal((await device(f.sw)).name, "SW K");
  });

  test("Altes Gerät einzeln aus dem Papierkorb holen geht auch dann nicht, wenn sein Platz frei ist; Kabel nicht auf markierte Anschlüsse", async () => {
    const f = await k.site("L");
    const r = ok(await swap(f.sw, { target: { ...f.target, position_u: 9 }, moves: await f.all() }), 201);
    await assert.rejects(k.restore("devices", f.sw), /wurde gegen „Neu L“ getauscht/);
    ok(await undo(r.swap_id));
    ok(await k.json("DELETE", `/api/connections/${f.c7}`), 204);
    await mark(f.sw, 7, "reserviert", "Drucker");
    await assert.rejects(k.restore("connections", f.c7), /inzwischen reserviert: Drucker/);
    await mark(f.sw, 7, "");
    await assert.doesNotReject(k.restore("connections", f.c7));
  });

  test("Wiederherstellen kennt Vorder- und Rückseite einer HE", async () => {
    const f = await k.site("M");
    const lamp = await k.addDevice(f.rack, { name: "Leiste vorn", type: "other", position_u: 11, height_u: 1, mount_side: "front" });
    ok(await k.json("DELETE", `/api/devices/${lamp}`), 204);
    await k.addDevice(f.rack, { name: "Leiste hinten", type: "other", position_u: 11, height_u: 1, mount_side: "rear" });
    await assert.doesNotReject(k.restore("devices", lamp));
    ok(await k.json("DELETE", `/api/devices/${lamp}`), 204);
    await k.addDevice(f.rack, { name: "Neue Leiste", type: "other", position_u: 11, height_u: 1, mount_side: "front" });
    await assert.rejects(k.restore("devices", lamp), /inzwischen belegt\. .*„Neue Leiste“ \(vorn\)/);
  });

  test("Verknüpfung am alten Gerät übersteht Löschen und Wiederherstellen des neuen und zwei Tausche hintereinander", async () => {
    const inv = (await k.one(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Zugang R') RETURNING id`, [k.kunde])).id;
    const at = async () => (await k.one(`SELECT a_id FROM relations WHERE a_type = 'device' AND b_type = 'general_device' AND b_id = $1`, [inv]))?.a_id;
    const f = await k.site("R");
    await k.pool.query(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label) VALUES ($1, 'device', $2, 'general_device', $3, 'gehört zu')`, [k.kunde, f.sw, inv]);
    const one = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    ok(await k.json("DELETE", `/api/devices/${one.device_id}`), 204);
    // Solange das neue Gerät im Papierkorb liegt, führt der Weg über dieses.
    await assert.rejects(k.restore("devices", f.sw), /wurde gegen „Neu R“ getauscht, das selbst im Papierkorb liegt\. Bitte erst „Neu R“ zurückholen/);
    await k.restore("devices", one.device_id);
    assert.equal(await at(), one.device_id);
    const moves = await Promise.all([1, 7, 25].map(async (n) => ({ port_id: await k.port(one.device_id, n), to: n })));
    const two = ok(await swap(one.device_id, { target: { ...f.target, name: "Drittes R", position_u: 9 }, moves }), 201);
    assert.equal(await at(), two.device_id);
    await assert.rejects(k.restore("devices", f.sw), /getauscht/);
    ok(await undo(two.swap_id));
    ok(await undo(one.swap_id));
    assert.equal(await at(), f.sw);
  });

  test("Nach dem Vorbereiten reserviert oder beschriftet: der Abschluss fragt nach einem Platz, statt es zu verlieren", async () => {
    const f = await k.site("S");
    const { swap_id: id } = ok(await swap(f.sw, { target: f.target, moves: await f.all(), plan: true }), 201);
    await mark(f.sw, 12, "reserviert", "Kamera");
    const no = await finish(id);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /Port 12 braucht einen Platz/);
    ok(await swap(f.sw, { target: f.target, moves: [...(await f.all()), { port_id: await k.port(f.sw, 12), to: 12 }], plan: true }));
    const neu = ok(await finish(id)).device_id;
    assert.equal((await portRow(await k.port(neu, 12))).mark_note, "Kamera");
  });

  test("Anschluss am eingebauten Ziel erst nach dem Vorbereiten reserviert: der Abschluss fragt nach", async () => {
    const f = await k.site("T");
    const neu = await k.addDevice(f.rack, { name: "Parallel T", type: "switch", position_u: 8, height_u: 1, port_count: 24, sfp_port_count: 2 });
    const { swap_id: id } = ok(await swap(f.sw, { target: { device_id: neu }, moves: await f.all(), plan: true }), 201);
    await mark(neu, 7, "reserviert", "Türklingel");
    const ask = await finish(id);
    assert.deepEqual([ask.status, ask.body.needs_confirm], [409, true]);
    assert.equal(ask.body.error, "Am neuen Gerät erst nach der Vorbereitung reserviert: Port 7 (Türklingel). Mit dem Tausch ist die Reservierung eingelöst.");
    ok(await k.json("POST", `/api/device-swaps/${id}/finish`, { confirm: true }));
    assert.equal((await portRow(await k.port(neu, 7))).mark, "");
  });

  test("Kabel, das beim Wiederherstellen keine Gegenstelle mehr findet, bleibt als eigener Eintrag im Papierkorb", async () => {
    const f = await k.site("U");
    ok(await k.json("DELETE", `/api/devices/${f.sw}`), 204);
    const t = ok(await swap(f.pf, { target: { name: "PF neu U", type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 }, moves: [] }), 201);
    const back = await k.restore("devices", f.sw);
    assert.equal(back.skipped.filter((x) => /Gegenstelle fehlt.* \(ein Anschluss fehlt, bleibt im Papierkorb\)/.test(x)).length, 2, JSON.stringify(back.skipped));
    await assert.rejects(k.restore("connections", f.c7), /Bitte zuerst das Gerät wiederherstellen/);
    ok(await undo(t.swap_id));
    await k.restore("connections", f.c7);
    assert.deepEqual(await conn(f.c7), { port_a_id: await k.port(f.sw, 7), port_b_id: await k.port(f.pf, 7) });
    // Gegenstelle inzwischen reserviert: ebenso.
    ok(await k.json("DELETE", `/api/devices/${f.sw}`), 204);
    await mark(f.pf, 7, "reserviert", "Drucker");
    assert.match((await k.restore("devices", f.sw)).skipped.join(), /Port 7.*\(Port inzwischen reserviert, bleibt im Papierkorb\)/);
    // Ein Kabel an einem defekten Anschluss gab es dagegen schon vorher: es kommt mit.
    await k.restore("connections", f.c1);
    await mark(f.pf, 1, "defekt", "wackelt");
    ok(await k.json("DELETE", `/api/devices/${f.sw}`), 204);
    assert.deepEqual((await k.restore("devices", f.sw)).skipped, []);
    assert.ok(await conn(f.c1));
  });

  test("Zwei Geräte gegen dasselbe neue getauscht: erst den späteren Tausch zurücknehmen", async () => {
    const f = await k.site("V");
    const one = ok(await swap(f.sw, { target: f.target, moves: await f.all() }), 201);
    const inv = (await k.one(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, 'Core V (Inventar)', $2) RETURNING id`, [k.kunde, String(f.core)])).id;
    const two = ok(await swap(f.core, { target: { device_id: one.device_id }, moves: [{ port_id: await k.port(f.core, 9), to: null }] }), 201);
    const no = await undo(one.swap_id);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /Danach wurde auch „Core V“ gegen dieses Gerät getauscht/);
    ok(await undo(two.swap_id));
    ok(await undo(one.swap_id));
    assert.equal((await k.one(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [inv])).linked_device_id, String(f.core));
    assert.ok(await conn(f.up), "der Uplink zwischen beiden ist wieder da");
  });

  test("Wiederherstellen in einen kleiner gewordenen Schrank wird abgelehnt", async () => {
    const f = await k.site("W");
    const low = await k.addDevice(f.rack, { name: "Unten", type: "other", position_u: 12, height_u: 1 });
    ok(await k.json("DELETE", `/api/devices/${low}`), 204);
    await k.pool.query(`UPDATE racks SET height_u = 8 WHERE id = $1`, [f.rack]);
    await assert.rejects(k.restore("devices", low), /nur noch 8 HE hoch, dieses Gerät saß auf HE 12/);
  });

  test("Fachboden als neues Gerät und wegfallende reservierte Anschlüsse werden abgelehnt", async () => {
    const f = await k.site("N");
    assert.match((await swap(f.sw, { target: { name: "Boden", type: "other", position_u: 2, height_u: 1, library_model: "generic-fachboden-1u-400" }, moves: await f.all({ 1: null, 7: null, 25: null }) })).body.error, /Fachboden/);
    await mark(f.sw, 24, "reserviert", "Kamera");
    const less = await k.json("PATCH", `/api/devices/${f.sw}`, { name: "SW N", port_count: 20, sfp_port_count: 2, power_port_count: 1 });
    assert.equal(less.status, 409);
    assert.equal(less.body.error, "Port 24 (Kamera) ist reserviert und fiele weg. Bitte erst die Reservierung aufheben.");
  });

  test("Kundenübernahme: Prüfungen und Tausche im Papierkorb gehören danach zum neuen Kunden", async () => {
    const f = await k.site("O");
    ok(await swap(f.sw, { target: f.target, moves: await f.all(), plan: true }), 201);
    const c = ok(await k.json("POST", `/api/racks/${f.rack}/check`, {}), 201).check.id;
    ok(await k.json("DELETE", `/api/racks/${f.rack}`), 204);
    const { id, payload } = await k.one(`SELECT id, payload FROM record_trash WHERE table_name = 'racks' AND record_id = $1`, [f.rack]);
    const holders = k.trash.customerIdHolders(payload);
    assert.ok(payload.children.checks.concat(payload.children.swaps).every((x) => holders.includes(x)));
    // Selbst wenn der Eintrag im Rumpf noch den alten Kunden nennt, zählt der des Papierkorb-Eintrags.
    payload.row.customer_id = k.fremd;
    payload.row.location_id = null;
    await k.pool.query(`UPDATE record_trash SET customer_id = $2, payload = $3 WHERE id = $1`, [id, k.fremd, JSON.stringify(payload)]);
    await k.restore("racks", f.rack);
    assert.equal((await k.one(`SELECT customer_id FROM rack_checks WHERE id = $1`, [c])).customer_id, k.fremd);
    assert.equal((await k.one(`SELECT customer_id FROM device_swaps WHERE rack_id = $1`, [f.rack])).customer_id, k.fremd);
  });

  test("Gleichzeitig: vorbereiten gegen tauschen, abhaken gegen vorbereiten, abschließen gegen löschen – keine 500, keine verlorenen Haken", async () => {
    const f = await k.site("P");
    const moves = await f.all();
    const body = { target: f.target, moves };
    const { swap_id: id } = ok(await swap(f.sw, { ...body, plan: true }), 201);
    for (const m of moves) {
      const [tick, plan] = await Promise.all([k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [m.port_id], done: true }), swap(f.sw, { ...body, plan: true })]);
      assert.deepEqual([tick.status, plan.status], [200, 200]);
    }
    assert.ok(ok(await k.json("GET", `/api/device-swaps/${id}`)).swap.moves.every((m) => m.done_at), "jeder Haken blieb");
    for (let i = 0; i < 6; i++) {
      const g = await k.site(`P${i}`);
      const b = { target: g.target, moves: await g.all() };
      const pid = ok(await swap(g.sw, { ...b, plan: true }), 201).swap_id;
      const answers = await Promise.all([
        i % 2 ? swap(g.sw, { ...b, plan: true }) : k.json("DELETE", `/api/devices/${g.sw}`), finish(pid), swap(g.sw, b),
      ]);
      assert.ok(answers.every((r) => r.status < 500), JSON.stringify(answers.map((r) => [r.status, r.body])));
    }
  });
}
