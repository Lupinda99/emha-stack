// Gerät tauschen (2026-12-24): ein Schrankgerät durch ein anderes ersetzen, ohne die Verkabelung neu einzutragen. Kabel, Dosen,
// eigene Beschriftungen und Reservierungen wandern nach einer Zuordnung auf das neue Gerät, das alte kommt in den Papierkorb.
// Registriert von rack-routes.js; welcher Anschluss wohin passt, steht in public/racks-swap.js – dieselben Regeln zeigt die
// Oberfläche vorher als Vorschlag.
//
//   POST   /api/devices/:id/swap              { target, moves: [{ port_id, to, sig }], keep_inventory, plan }
//                                             plan: true → nur vorbereiten (Umsteckliste, die Doku bleibt, wie sie ist), sonst jetzt
//   GET    /api/device-swaps/:id              Umsteckliste samt Stand
//   PATCH  /api/device-swaps/:id/steps        { port_ids, done } → abhaken bzw. zurücknehmen
//   POST   /api/device-swaps/:id/finish       vorbereiteten Tausch ausführen
//   POST   /api/device-swaps/:id/undo         Tausch zurücknehmen (altes Gerät aus dem Papierkorb, alles wieder an seinen Platz)
//   DELETE /api/device-swaps/:id              Vorbereitung verwerfen
//
// target: Rumpf wie beim Einbauen (POST /api/racks/:id/devices) oder { device_id } für ein Gerät, das schon im selben Schrank
// steckt. to: Portnummer am neuen Gerät (je Gerät eindeutig, das Gerät gibt es ja noch nicht) oder null = nicht übernehmen,
// das Kabel kommt mit dem alten Gerät in den Papierkorb.
//
// Tauschen und Zurücknehmen legen ein Gerät in den Papierkorb und brauchen deshalb `doku.delete` (lib/permission-gates.js);
// vorbereiten und abhaken darf, wer schreiben darf. Alles in EINER Transaktion: erst sperren (lockOld), dann mit frischem Stand
// prüfen, dann schreiben. Ein Kabel am alten Gerät, das in der Zuordnung fehlt oder seither ein anderes ist (sig), lehnt den Tausch
// ab – es ginge sonst still verloren.
"use strict";

const trash = require("./trash");
const cableLog = require("./lib/cable-log");
const rackPlan = require("./lib/rack-plan");
const { fingerprint } = require("./lib/undo-token");
const assetModel = require("./assets");
const M = require("./public/racks-model");
const P = require("./public/racks-patch");
const S = require("./public/racks-swap");
const rackShelf = require("./public/racks-shelf");

const MAX_ID = 2147483647;
const intOf = (v) => {
  const n = typeof v === "number" ? v : /^\d{1,10}$/.test(String(v ?? "").trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n > 0 && n <= MAX_ID ? n : null;
};
const listText = (names) => (names.length > 6 ? `${names.slice(0, 5).join(", ")} … (${names.length})` : names.join(", "));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Felder des neuen Geräts, die aus dem Rumpf übernommen (und bei einer Vorbereitung gespeichert) werden.
const TARGET_FIELDS = [
  "name", "type", "position_u", "height_u", "mount_side", "port_count", "sfp_port_count", "power_port_count", "poe", "depth_mm", "power_w",
  "library_model", "general_device_id", "shelf_id", "shelf_x_mm", "width_mm", "height_mm", "new_shelf", "know_url", "power_source",
];

module.exports = function registerRackSwapRoutes(app, deps) {
  const { pool, logAudit, currentUser, prepareDevice, insertDevice, DeviceError, rackCustomerContext, patchData } = deps;
  // Zusätzlich zu lib/permission-gates.js; fehlt der Helfer (Tests ohne server.js), gilt „kein Löschrecht“.
  const mayDelete = (req, res) => {
    if (typeof deps.requirePermission === "function") return deps.requirePermission(req, res, "doku.delete");
    res.status(403).json({ error: "Dafür fehlt das Recht.", permission: "doku.delete" });
    return false;
  };

  const reject = (status, message, extra) => {
    const err = new DeviceError(status, message);
    err.extra = extra;
    throw err;
  };
  // Eine Route in einer Transaktion: DeviceError und Papierkorb-Konflikte werden zur Antwort, alles andere geht an Express.
  const inTx = async (res, work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await work(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof DeviceError) res.status(err.status).json({ error: err.message, ...err.extra });
      else if (err instanceof trash.TrashConflictError) res.status(409).json({ error: err.message });
      else if (err && ["40P01", "23503", "23505"].includes(err.code)) res.status(409).json({ error: "Gerade hat jemand anderes an diesem Gerät gearbeitet. Bitte noch einmal versuchen." });
      else throw err;
      return null;
    } finally {
      client.release();
    }
  };

  function targetFrom(raw) {
    const t = raw && typeof raw === "object" ? raw : {};
    if (t.device_id !== undefined) {
      const id = intOf(t.device_id);
      if (!id) reject(400, "Ungültiges Gerät.");
      return { device_id: id };
    }
    return Object.fromEntries(TARGET_FIELDS.filter((f) => t[f] !== undefined).map((f) => [f, t[f]]));
  }

  // Kommt das neue Gerät genau an den Platz des alten? Dann gilt das auch noch, wenn das alte bis zum Abschluss umzieht.
  const samePlace = (target, old) => {
    if (target.device_id || target.new_shelf) return false;
    if (old.shelf_id) return Number(target.shelf_id) === old.shelf_id && String(target.shelf_x_mm ?? "") === String(old.shelf_x_mm);
    return !target.shelf_id && Number(target.position_u) === old.position_u && (target.mount_side || "front") === old.mount_side;
  };
  // Anleitung und Stromquelle gehören zum Platz im Schrank: sie bleiben, wenn nichts anderes angegeben ist.
  const withPlaceFacts = (target, old) => ({ know_url: old.know_url, power_source: old.power_source, ...target });
  const placeOf = (old) => (old.shelf_id ? { shelf_id: old.shelf_id, shelf_x_mm: old.shelf_x_mm } : { position_u: old.position_u, mount_side: old.mount_side });

  // Zuordnung aus dem Rumpf: map alter Anschluss → Nummer | DROP, sigs alter Anschluss → was dort beim Zuordnen steckte (null, wenn
  // der Aufrufer es nicht nennt).
  function movesFrom(raw) {
    if (!Array.isArray(raw) || raw.length > 1000) reject(400, "Die Zuordnung der Anschlüsse fehlt.");
    const map = new Map();
    const sigs = raw.some((m) => m && m.sig !== undefined) ? new Map(raw.map((m) => [intOf(m && m.port_id), String((m && m.sig) || "")])) : null;
    for (const m of raw) {
      const from = intOf(m && m.port_id);
      const to = m && m.to === null ? S.DROP : intOf(m && m.to);
      if (!from || !to || map.has(from)) reject(400, "Ungültige Zuordnung der Anschlüsse.");
      map.set(from, to);
    }
    return { map, sigs };
  }
  // Dasselbe aus einer Vorbereitung.
  const planMoves = (plan) => ({
    map: new Map([...plan.moves, ...plan.texts].map((m) => [m.port_id, m.to === null ? S.DROP : m.to])),
    sigs: new Map([...plan.moves.map((m) => [m.port_id, m.sig || ""]), ...plan.texts.map((m) => [m.port_id, ""])]),
  });
  const planKey = (p) => JSON.stringify([p.target, p.texts, p.moves.map((m) => [m.port_id, m.to, m.sig])]);

  const DEVICE_SQL = `SELECT d.*, r.name AS rack_name, r.customer_id FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1`;
  async function loadOld(id) {
    const { rows } = intOf(id) ? await pool.query(DEVICE_SQL, [intOf(id)]) : { rows: [] };
    if (!rows.length) reject(404, "Gerät nicht gefunden");
    if (rackShelf.isShelf(rows[0])) reject(400, "Ein Fachboden hat keine Anschlüsse. Bitte ein neues Gerät einbauen und das alte löschen.");
    onlyInstalled(rows[0]);
    return rows[0];
  }
  const onlyInstalled = (old) => {
    if (old.planned) reject(400, `„${old.name}“ ist nur geplant und lässt sich nicht tauschen. Bitte bearbeiten oder löschen.`);
  };

  // Überall dieselbe Reihenfolge – Schrank, Geräte, Anschlüsse –, wie beim Löschen eines Geräts: sonst warten zwei Leute aufeinander.
  // `target`: das neue Gerät, wenn es schon im Schrank steckt, und der Boden, auf den es kommt (Geplantes wird mit dem Tausch eingebaut).
  // Rückgabe: die Vorbereitung zu diesem Gerät oder null.
  async function lockOld(client, old, target = {}) {
    await client.query(`SELECT id FROM racks WHERE id = $1 FOR UPDATE`, [old.rack_id]);
    await rackPlan.lock(client, { deviceIds: [old.id, intOf(target.device_id), intOf(target.shelf_id)].filter(Boolean) });
    const { rows } = await client.query(`SELECT rack_id, name, planned FROM devices WHERE id = $1 FOR UPDATE`, [old.id]);
    if (!rows.length || rows[0].rack_id !== old.rack_id) reject(409, "Das alte Gerät wurde inzwischen gelöscht oder umgezogen. Bitte neu laden.");
    onlyInstalled(rows[0]);
    return (await client.query(`SELECT * FROM device_swaps WHERE device_id = $1 AND status = 'geplant' FOR UPDATE`, [old.id])).rows[0] || null;
  }

  // Zuordnung gegen den Stand der Datenbank prüfen, unter der Sperre. done = Schritte einer Vorbereitung, ihre Haken bleiben.
  async function evaluate(client, { old, target, map, sigs, done }) {
    const g = P.buildGraph(await patchData(client, old.customer_id));
    const oldDev = g.devices.get(old.id);
    const neu = target.device_id ? g.devices.get(target.device_id) : S.plannedDevice(target);
    if (!oldDev) reject(404, "Gerät nicht gefunden");
    if (target.device_id && (!neu || neu.id === old.id || neu.rack_id !== old.rack_id)) reject(400, "Das neue Gerät steckt nicht (mehr) in diesem Schrank.");
    if (rackShelf.isShelf(neu)) reject(400, "Ein Fachboden hat keine Anschlüsse und ersetzt kein Gerät.");
    const items = S.itemsOf(g, oldDev);
    const missing = S.unplaced(items, map, sigs);
    if (missing.length) {
      const names = missing.map((it) => M.portDisplay(it.port, oldDev));
      reject(409, `Am alten Gerät hat sich etwas geändert: ${listText(names)} ${names.length === 1 ? "braucht" : "brauchen"} einen Platz. Bitte die Zuordnung ergänzen.`, { outdated: true });
    }
    const checked = S.check(g, oldDev, neu, items, map);
    const bad = checked.filter((x) => x.state === "fehler");
    if (bad.length) reject(409, bad.slice(0, 3).map((x) => `${M.portDisplay(x.item.port, oldDev)}: ${x.text}`).join(" ") + (bad.length > 3 ? " …" : ""));
    return { g, neu, checked, steps: S.stepsOf(g, oldDev, neu, checked, done) };
  }

  // Verknüpfungen (relations) und Dokumente vom einen Schrankgerät auf das andere umhängen. Rückgabe: was für den Rückweg nötig ist,
  // auch was dabei wegfällt (das neue Gerät hatte dieselbe Verknüpfung schon, oder sie bestand zwischen beiden).
  async function moveLinks(client, customerId, fromId, toId) {
    const { rows: rels } = await client.query(
      `SELECT * FROM relations WHERE (a_type = 'device' AND a_id = $1) OR (b_type = 'device' AND b_id = $1) ORDER BY id`, [fromId]
    );
    const relations = [];
    const lostRelations = [];
    for (const r of rels) {
      if (await repoint(client, r, fromId, toId)) relations.push(r.id);
      else {
        await client.query(`DELETE FROM relations WHERE id = $1`, [r.id]);
        lostRelations.push(r);
      }
    }
    const { rows: docs } = await client.query(
      `INSERT INTO document_links (document_id, entity_type, entity_id, created_at)
       SELECT document_id, 'device', $2, created_at FROM document_links WHERE entity_type = 'device' AND entity_id = $1
       ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING RETURNING document_id`,
      [fromId, toId]
    );
    const moved = new Set(docs.map((d) => d.document_id));
    const { rows: gone } = await client.query(`DELETE FROM document_links WHERE entity_type = 'device' AND entity_id = $1 RETURNING document_id, created_at`, [fromId]);
    return { relations, documents: [...moved], lost_relations: lostRelations, lost_documents: gone.filter((d) => !moved.has(d.document_id)) };
  }
  // Eine Verknüpfung von einem Gerät auf ein anderes umhängen; sie behält ihre Kennung, daran findet das Zurücknehmen sie wieder.
  // false: sie bestand zwischen beiden, oder es gibt sie dort schon.
  async function repoint(client, r, fromId, toId) {
    const swap = (type, id) => (type === "device" && id === fromId ? toId : id);
    const n = assetModel.normalizePair(r.a_type, swap(r.a_type, r.a_id), r.b_type, swap(r.b_type, r.b_id));
    if (n.a_type === n.b_type && n.a_id === n.b_id) return false;
    const { rowCount } = await client.query(
      `UPDATE relations SET a_type = $2, a_id = $3, b_type = $4, b_id = $5
        WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM relations x WHERE x.a_type = $2 AND x.a_id = $3 AND x.b_type = $4 AND x.b_id = $5 AND x.id <> $1)`,
      [r.id, n.a_type, n.a_id, n.b_type, n.b_id]
    );
    return rowCount > 0;
  }

  // Der Tausch selbst, in der Transaktion von `client` nach lockOld. `prep` = geprüfte Angaben (prepareDevice) oder null, wenn das neue
  // Gerät schon eingebaut ist; `planned` = Vorbereitung, die damit erledigt ist. Rückgabe { swapId, deviceId, summary }.
  // `ask`: beim Abschließen nachfragen, wenn ein Anschluss am Ziel erst nach dem Vorbereiten reserviert wurde.
  async function swapTx(client, { old, planned, target, prep, map, sigs, keepInventory, actor, ask = false }) {
    const ev = await evaluate(client, { old, target, map, sigs, done: planned ? planned.moves : [] });
    const seen = new Set((planned ? planned.moves : []).filter((m) => m.held).map((m) => m.port_id));
    const news = ask ? ev.checked.filter((x) => x.held && !seen.has(x.item.portId)) : [];
    if (news.length) {
      const names = news.map((x) => `${M.portDisplay(x.to, ev.neu)}${x.to.mark_note ? ` (${x.to.mark_note})` : ""}`);
      reject(409, `Am neuen Gerät erst nach der Vorbereitung reserviert: ${listText(names)}. Mit dem Tausch ${names.length === 1 ? "ist die Reservierung" : "sind die Reservierungen"} eingelöst.`, { needs_confirm: true });
    }

    const created = prep ? await insertDevice(client, prep) : null;
    const newId = created ? created.device.id : target.device_id;
    const { rows: portRows } = await client.query(`SELECT id, port_number, label, mark, mark_note FROM ports WHERE device_id = $1`, [newId]);
    const byNr = new Map(portRows.map((p) => [p.port_number, p]));
    const undo = { created: !!created, shelf_id: created && created.shelf ? created.shelf.id : null, moves: [], ports: [], inventory_id: null, relations: [], documents: [] };
    // Ein bis eben nur geplantes Gerät ist mit dem Tausch eingebaut, ebenso der geplante Boden, auf den das neue kommt; Zurücknehmen
    // stellt den Stand davor wieder her. Was der Tausch selbst anlegt, geht dann ohnehin.
    const { before } = await rackPlan.markDone(client, { deviceIds: [newId], actor });
    undo.plan = { ...before, devices: before.devices.filter((d) => !created || (d.id !== newId && d.id !== undo.shelf_id)) };
    const { cables } = await rackPlan.stateNow(client, { cableIds: ev.checked.filter((x) => x.item.conn).map((x) => x.item.conn.id) });
    const held = new Map(cables.filter((c) => c.plan_hold).map((c) => [c.id, rackPlan.stateOf(c)])); // gelten nur wegen ihres anderen Endes als geplant

    for (const { item, to } of ev.checked) {
      if (!to) continue;
      const port = byNr.get(to.port_number);
      if (!port) reject(409, "Das neue Gerät hat andere Anschlüsse als erwartet. Bitte neu laden.");
      if (item.conn) {
        const col = item.conn.port_a_id === item.portId ? "port_a_id" : "port_b_id";
        await client.query(`UPDATE connections SET ${col} = $1 WHERE id = $2`, [port.id, item.conn.id]);
        await rackPlan.cableMoved(client, item.conn.id);
      }
      if (item.rear) {
        await client.query(`UPDATE patch_outlets SET port_id = $1 WHERE port_id = $2`, [port.id, item.portId]);
        await client.query(`UPDATE patch_outlets SET peer_port_id = $1 WHERE peer_port_id = $2`, [port.id, item.portId]);
      }
      if (item.busy) {
        const connId = item.conn ? item.conn.id : null;
        undo.moves.push({ from: item.portId, to: port.id, conn_id: connId, outlet_id: item.rear ? ev.g.outletByPort.get(item.portId).id : null, was: held.get(connId) });
      }
      // Eigene Beschriftung und Reservierung ziehen mit um; ein Kabel auf einem reservierten Anschluss löst dessen Reservierung ein.
      const reserve = item.reserved && !item.conn;
      const mark = reserve ? ["reserviert", item.port.mark_note || ""] : item.conn && port.mark === "reserviert" ? ["", ""] : [port.mark, port.mark_note];
      const set = { label: item.label || port.label, mark: mark[0], mark_note: mark[1] };
      if (set.label !== port.label || set.mark !== port.mark || set.mark_note !== port.mark_note) {
        undo.ports.push({ id: port.id, label: port.label, mark: port.mark, mark_note: port.mark_note, set });
        await client.query(`UPDATE ports SET label = $2, mark = $3, mark_note = $4 WHERE id = $1`, [port.id, set.label, set.mark, set.mark_note]);
      }
    }

    // Inventareintrag: auf Wunsch gehört er jetzt zum neuen Gerät – nie, wenn das schon einen eigenen hat.
    if (keepInventory) {
      const { rows } = await client.query(
        `UPDATE general_devices SET linked_device_id = $1
          WHERE id = (SELECT id FROM general_devices WHERE customer_id = $3 AND linked_device_id = $2 ORDER BY id LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM general_devices WHERE customer_id = $3 AND linked_device_id = $1) RETURNING id`,
        [String(newId), String(old.id), old.customer_id]
      );
      if (rows.length) undo.inventory_id = rows[0].id;
    }
    Object.assign(undo, await moveLinks(client, old.customer_id, old.id, newId));

    // Eintrag für Umsteckliste und Rückweg; eine Vorbereitung für dieses Gerät wird dazu. Vor dem Löschen, er hängt danach am neuen.
    const newName = S.titleOf(ev.neu, old);
    const values = [newId, newName, JSON.stringify(target), JSON.stringify(ev.steps), actor];
    const swapId = planned
      ? (await client.query(
        `UPDATE device_swaps SET status = 'fertig', device_id = $1, new_name = $2, target = $3, moves = $4, texts = '[]', done_by = $5, done_at = now() WHERE id = $6 RETURNING id`,
        [...values, planned.id]
      )).rows[0].id
      : (await client.query(
        `INSERT INTO device_swaps (customer_id, rack_id, device_id, status, old_device_id, old_name, new_name, target, moves, created_by, done_by, done_at)
         VALUES ($6, $7, $1, 'fertig', $8, $9, $2, $3, $4, $5, $5, now()) RETURNING id`,
        [...values, old.customer_id, old.rack_id, old.id, old.name]
      )).rows[0].id;

    const bin = await trash.moveToTrash(client, {
      table: "devices", id: old.id, customerId: old.customer_id, actor, displayName: `${old.name} (${old.rack_name}, getauscht gegen ${newName})`,
    });
    undo.trash_id = bin.trashId;
    undo.plan.h = fingerprint(await rackPlan.stateNow(client, rackPlan.whereOf(undo.plan)));
    await client.query(`UPDATE device_swaps SET undo = $2 WHERE id = $1`, [swapId, JSON.stringify(undo)]);
    return { swapId, deviceId: newId, newName, deviceName: created ? created.device.name : ev.neu.name, created: !!created, summary: S.summary(ev.checked) };
  }

  async function logSwap(rackCtx, old, done, actor) {
    const { moved, dropped } = done.summary;
    const base = { customerId: rackCtx.customer_id, customerName: rackCtx.customer_name, entityType: "device", actor };
    const facts = [`gegen „${done.newName}“`, `${plural(moved, "Anschluss", "Anschlüsse")} übernommen`, dropped ? `${plural(dropped, "Kabel oder Dose", "Kabel und Dosen")} im Papierkorb` : ""].filter(Boolean).join(" · ");
    await logAudit(pool, { ...base, entityName: old.name, action: "swapped", detail: cableLog.inRack(rackCtx.rack_name, facts) });
    // Unter seinem eigenen Namen fände man den Anfang des neuen Geräts sonst nicht.
    if (done.created && done.deviceName !== old.name) await logAudit(pool, { ...base, entityName: done.deviceName, action: "created", detail: cableLog.inRack(rackCtx.rack_name, `Im Tausch gegen „${old.name}“`) });
  }

  const answer = (err, res) => {
    if (!(err instanceof DeviceError)) throw err;
    res.status(err.status).json({ error: err.message, ...err.extra });
  };

  app.post("/api/devices/:id/swap", async (req, res) => {
    const body = req.body || {};
    if (body.plan !== true && !mayDelete(req, res)) return;
    const actor = currentUser(req);
    let old, target, moves, prep, rackCtx, keepInventory;
    try {
      old = await loadOld(req.params.id);
      rackCtx = await rackCustomerContext(old.rack_id);
      target = targetFrom(body.target);
      moves = movesFrom(body.moves);
      // Kommt mit, solange niemand widerspricht – auch, wenn das alte Gerät erst nach der Vorbereitung verknüpft wurde.
      keepInventory = body.keep_inventory !== false && !target.general_device_id;
      if (!target.device_id) prep = await prepareDevice(withPlaceFacts(target, old), old.rack_id, rackCtx, { replaceId: old.id });
    } catch (err) {
      return answer(err, res);
    }

    if (body.plan === true) {
      const saved = await inTx(res, async (client) => {
        const before = await lockOld(client, old, target);
        const ev = await evaluate(client, { old, target, ...moves, done: before ? before.moves : [] });
        const texts = JSON.stringify(ev.checked.filter((x) => !x.item.busy).map((x) => ({ port_id: x.item.portId, to: x.to ? x.to.port_number : null })));
        const spec = JSON.stringify({ ...target, keep_inventory: keepInventory, same_place: samePlace(target, old) });
        const name = S.titleOf(ev.neu, old);
        const { rows } = before
          ? await client.query(`UPDATE device_swaps SET target = $2, moves = $3, new_name = $4, old_name = $5, texts = $6 WHERE id = $1 RETURNING id`, [before.id, spec, JSON.stringify(ev.steps), name, old.name, texts])
          : await client.query(
            `INSERT INTO device_swaps (customer_id, rack_id, device_id, old_device_id, old_name, new_name, target, moves, created_by, texts)
             VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
            [old.customer_id, old.rack_id, old.id, old.name, name, spec, JSON.stringify(ev.steps), actor, texts]
          );
        return { id: rows[0].id, name, isNew: !before, steps: ev.steps.length };
      });
      if (!saved) return;
      await logAudit(pool, {
        customerId: rackCtx.customer_id, customerName: rackCtx.customer_name, entityType: "device", entityName: old.name, action: "updated", actor,
        detail: cableLog.inRack(rackCtx.rack_name, `Tausch gegen „${saved.name}“ ${saved.isNew ? "vorbereitet" : "neu geplant"} (${plural(saved.steps, "Schritt", "Schritte")})`),
      });
      return res.status(saved.isNew ? 201 : 200).json({ swap_id: saved.id });
    }

    const done = await inTx(res, async (client) => {
      const planned = await lockOld(client, old, target);
      return swapTx(client, { old, planned, target, prep, ...moves, keepInventory, actor });
    });
    if (!done) return;
    await logSwap(rackCtx, old, done, actor);
    res.status(201).json({ swap_id: done.swapId, device_id: done.deviceId, ...done.summary });
  });

  // --- Umsteckliste ------------------------------------------------------------------------------------------------------

  // Zurücknehmen geht, solange das alte Gerät noch im Papierkorb liegt.
  const CAN_UNDO = `(s.status = 'fertig' AND EXISTS (SELECT 1 FROM record_trash t WHERE t.id = (s.undo ->> 'trash_id')::int AND t.table_name = 'devices'))`;

  app.get("/api/device-swaps/:id", async (req, res) => {
    const { rows } = intOf(req.params.id)
      ? await pool.query(
        `SELECT s.id, s.status, s.rack_id, s.customer_id, s.device_id, s.old_device_id, s.old_name, s.new_name, s.target, s.moves, s.texts, s.created_by, s.created_at,
                s.done_by, s.done_at, ${CAN_UNDO} AS can_undo, r.name AS rack_name, c.name AS customer_name
           FROM device_swaps s JOIN racks r ON r.id = s.rack_id JOIN customers c ON c.id = s.customer_id WHERE s.id = $1`,
        [intOf(req.params.id)]
      )
      : { rows: [] };
    if (!rows.length) return res.status(404).json({ error: "Diese Umsteckliste gibt es nicht (mehr)." });
    res.json({ swap: rows[0] });
  });

  // Haken setzen und zurücknehmen; mehrere Leute können zugleich abhaken (die Zeile ist dabei gesperrt).
  app.patch("/api/device-swaps/:id/steps", async (req, res) => {
    const ids = new Set((Array.isArray(req.body?.port_ids) ? req.body.port_ids : []).map(intOf));
    if (!ids.size || ids.has(null) || typeof req.body.done !== "boolean") return res.status(400).json({ error: "Ungültiger Schritt." });
    const actor = currentUser(req);
    const moves = await inTx(res, async (client) => {
      const { rows } = await client.query(`SELECT moves FROM device_swaps WHERE id = $1 FOR UPDATE`, [intOf(req.params.id)]);
      if (!rows.length) reject(404, "Diese Umsteckliste gibt es nicht (mehr).");
      const list = rows[0].moves.map((m) => {
        if (!ids.has(m.port_id) || !!m.done_at === req.body.done) return m;
        const { done_by: _by, done_at: _at, ...rest } = m;
        return req.body.done ? { ...rest, done_by: actor, done_at: new Date().toISOString() } : rest;
      });
      await client.query(`UPDATE device_swaps SET moves = $2 WHERE id = $1`, [intOf(req.params.id), JSON.stringify(list)]);
      return list;
    });
    if (moves) res.json({ moves });
  });

  app.post("/api/device-swaps/:id/finish", async (req, res) => {
    if (!mayDelete(req, res)) return;
    const actor = currentUser(req);
    let plan, old, prep, rackCtx, target;
    try {
      const { rows } = await pool.query(`SELECT * FROM device_swaps WHERE id = $1 AND status = 'geplant'`, [intOf(req.params.id)]);
      if (!rows.length) reject(404, "Dieser Tausch ist nicht (mehr) vorbereitet. Bitte neu laden.");
      plan = rows[0];
      old = await loadOld(plan.device_id);
      rackCtx = await rackCustomerContext(old.rack_id);
      target = targetFrom(plan.target);
      if (plan.target.same_place) Object.assign(target, placeOf(old));
      if (!target.device_id) prep = await prepareDevice(withPlaceFacts(target, old), old.rack_id, rackCtx, { replaceId: old.id });
    } catch (err) {
      return answer(err, res);
    }
    const done = await inTx(res, async (client) => {
      const planned = await lockOld(client, old, target);
      if (!planned || planned.id !== plan.id) reject(409, "Dieser Tausch wurde gerade von jemand anderem abgeschlossen oder verworfen. Bitte neu laden.");
      if (planKey(planned) !== planKey(plan)) reject(409, "Die Zuordnung wurde gerade geändert. Bitte neu laden.");
      return swapTx(client, { old, planned, target, prep, ...planMoves(planned), keepInventory: plan.target.keep_inventory !== false, actor, ask: !(req.body && req.body.confirm) });
    });
    if (!done) return;
    await logSwap(rackCtx, old, done, actor);
    res.json({ swap_id: done.swapId, device_id: done.deviceId, ...done.summary });
  });

  app.delete("/api/device-swaps/:id", async (req, res) => {
    const { rows } = await pool.query(`DELETE FROM device_swaps WHERE id = $1 AND status = 'geplant' RETURNING customer_id, rack_id, old_name, new_name`, [intOf(req.params.id)]);
    if (rows.length) {
      const rackCtx = await rackCustomerContext(rows[0].rack_id);
      await logAudit(pool, {
        customerId: rows[0].customer_id, customerName: rackCtx && rackCtx.customer_name, entityType: "device", entityName: rows[0].old_name, action: "updated", actor: currentUser(req),
        detail: cableLog.inRack(rackCtx && rackCtx.rack_name, `Vorbereiteter Tausch gegen „${rows[0].new_name}“ verworfen`),
      });
    }
    res.status(204).end();
  });

  // --- Zurücknehmen ------------------------------------------------------------------------------------------------------

  // Was gerade an einem Gerät steckt und aufliegt.
  async function attachedTo(client, deviceId) {
    const { rows: ports } = await client.query(`SELECT id, mark FROM ports WHERE device_id = $1 ORDER BY port_number`, [deviceId]);
    const ids = ports.map((p) => p.id);
    const { rows: conns } = await client.query(`SELECT id, port_a_id, port_b_id FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[])`, [ids]);
    const { rows: outlets } = await client.query(`SELECT id, port_id FROM patch_outlets WHERE port_id = ANY($1::int[])`, [ids]);
    return { ports, ids: new Set(ids), conns, outlets };
  }
  const namesOf = async (client, portIds) => {
    const ends = await cableLog.describePorts(client, portIds);
    return listText(portIds.map((id) => (ends.get(id) || { port: "?" }).port));
  };

  app.post("/api/device-swaps/:id/undo", async (req, res) => {
    if (!mayDelete(req, res)) return;
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const { rows: found } = await client.query(`SELECT * FROM device_swaps WHERE id = $1 AND status = 'fertig'`, [intOf(req.params.id)]);
      if (!found.length) reject(404, "Dieser Tausch lässt sich nicht mehr zurücknehmen. Bitte neu laden.");
      await client.query(`SELECT id FROM racks WHERE id = $1 FOR UPDATE`, [found[0].rack_id]);
      const { rows: locked } = await client.query(`SELECT * FROM device_swaps WHERE id = $1 FOR UPDATE`, [found[0].id]);
      if (!locked.length) reject(409, "Der Tausch wurde gerade schon zurückgenommen. Bitte neu laden.");
      const swap = locked[0];
      const undo = swap.undo || {};
      const { rows: neu } = await client.query(DEVICE_SQL, [swap.device_id]);
      const { rows: bin } = await client.query(`SELECT id FROM record_trash WHERE id = $1 AND table_name = 'devices' AND record_id = $2`, [undo.trash_id || 0, swap.old_device_id]);
      if (!bin.length) reject(409, "Das alte Gerät liegt nicht mehr im Papierkorb. Der Tausch lässt sich nicht mehr zurücknehmen.");
      const plan = undo.plan || { devices: [], cables: [] };
      await rackPlan.lock(client, { deviceIds: [swap.device_id, ...plan.devices.map((d) => d.id)] });
      const planKept = plan.h === fingerprint(await rackPlan.stateNow(client, rackPlan.whereOf(plan)));
      const now = await attachedTo(client, swap.device_id);
      const notes = [];

      // Was seit dem Tausch am neuen Gerät dazukam, ginge mit ihm verloren – das muss vorher jemand umstecken oder trennen. Ein
      // mitgenommenes Kabel, das dort nur auf einen anderen Anschluss gewandert ist, kommt unten trotzdem zurück.
      if (undo.created) {
        const { rows: later } = await client.query(`SELECT old_name, new_name FROM device_swaps WHERE device_id = $1 AND id <> $2 AND status = 'fertig' ORDER BY id DESC LIMIT 1`, [swap.device_id, swap.id]);
        if (later.length) reject(409, `Danach wurde auch „${later[0].old_name}“ gegen dieses Gerät getauscht. Bitte zuerst diesen Tausch zurücknehmen.`);
        const conns = new Set(undo.moves.map((m) => m.conn_id));
        const outlets = new Set(undo.moves.map((m) => m.outlet_id));
        const extra = new Set([
          ...now.conns.filter((c) => !conns.has(c.id)).map((c) => (now.ids.has(c.port_a_id) ? c.port_a_id : c.port_b_id)),
          ...now.outlets.filter((o) => !outlets.has(o.id)).map((o) => o.port_id),
        ]);
        if (extra.size) reject(409, `Am neuen Gerät ist seit dem Tausch etwas dazugekommen: ${await namesOf(client, now.ports.map((p) => p.id).filter((id) => extra.has(id)))}. Bitte erst dort trennen oder umstecken.`);
        const written = new Map(undo.ports.map((p) => [p.id, p.set.mark]));
        const held = now.ports.filter((p) => p.mark === "reserviert" && written.get(p.id) !== "reserviert").map((p) => p.id);
        if (held.length) notes.push(`Die Reservierung am neuen Gerät (${await namesOf(client, held)}) gilt am alten nicht`);
      }

      // Der Fachboden, der nur für das neue Gerät dazukam, macht mit ihm Platz – außer es steht inzwischen etwas anderes darauf.
      const { rows: ownShelf } = undo.shelf_id
        ? await client.query(`SELECT id, name FROM devices d WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM devices x WHERE x.shelf_id = d.id AND x.id <> $2)`, [undo.shelf_id, swap.device_id])
        : { rows: [] };
      const back = await trash.restoreFromTrash(client, undo.trash_id, {
        swapBack: true, ignoreDevices: undo.created ? [swap.device_id, ...ownShelf.map((d) => d.id)] : [],
      });
      notes.push(...back.skipped);
      const home = (id) => (back.portMap && back.portMap.get(id)) || id;
      const homeAgain = [];
      for (const m of undo.moves) {
        const c = m.conn_id && now.conns.find((x) => x.id === m.conn_id);
        if (c) {
          const end = c.port_a_id === m.to ? "port_a_id" : c.port_b_id === m.to ? "port_b_id" : now.ids.has(c.port_a_id) ? "port_a_id" : "port_b_id";
          await client.query(`UPDATE connections SET ${end} = $2 WHERE id = $1`, [c.id, home(m.from)]);
          homeAgain.push({ id: c.id, was: m.was });
        } else if (m.conn_id) notes.push("Ein Kabel wurde inzwischen getrennt oder an ein anderes Gerät gesteckt und bleibt, wo es ist");
        const o = m.outlet_id && now.outlets.find((x) => x.id === m.outlet_id);
        if (o) {
          await client.query(`UPDATE patch_outlets SET port_id = $2 WHERE id = $1`, [o.id, home(m.from)]);
          await client.query(`UPDATE patch_outlets SET peer_port_id = $2 WHERE peer_port_id = $1`, [o.port_id, home(m.from)]);
        } else if (m.outlet_id) notes.push("Eine Dose oder Strecke wurde inzwischen abgenommen und kommt nicht zurück");
      }
      // Am schon eingebauten Gerät nur zurückstellen, was seither niemand geändert hat (ein inzwischen defekter Anschluss bleibt defekt).
      for (const p of undo.created ? [] : undo.ports) {
        await client.query(`UPDATE ports SET label = $2 WHERE id = $1 AND label IS NOT DISTINCT FROM $3`, [p.id, p.label, p.set.label]);
        await client.query(`UPDATE ports SET mark = $2, mark_note = $3 WHERE id = $1 AND mark = $4 AND mark_note = $5`, [p.id, p.mark, p.mark_note, p.set.mark, p.set.mark_note]);
      }
      await rackPlan.cablesHome(client, homeAgain);
      // Was vor dem Tausch nur geplant war, ist es wieder – außer daran hat seither jemand etwas geändert.
      if (planKept) await rackPlan.restore(client, plan);
      else {
        const { rows: built } = await client.query(`SELECT name FROM devices WHERE id = ANY($1::int[]) AND NOT planned ORDER BY name`, [plan.devices.map((d) => d.id)]);
        if (built.length) notes.push(`${built.map((d) => `„${d.name}“`).join(", ")} ${built.length === 1 ? "bleibt" : "bleiben"} als eingebaut eingetragen, weil sich daran seit dem Tausch etwas geändert hat`);
      }
      if (undo.inventory_id) {
        await client.query(`UPDATE general_devices SET linked_device_id = $2 WHERE id = $1 AND linked_device_id = $3`, [undo.inventory_id, String(swap.old_device_id), String(swap.device_id)]);
      }
      await linksBack(client, swap, undo);
      await client.query(`DELETE FROM device_swaps WHERE id = $1`, [swap.id]);
      if (undo.created && neu.length) {
        for (const d of [{ id: swap.device_id, name: neu[0].name }, ...ownShelf]) {
          await trash.moveToTrash(client, { table: "devices", id: d.id, customerId: swap.customer_id, actor, displayName: `${d.name} (${neu[0].rack_name}, Tausch zurückgenommen)` });
        }
      }
      return { swap, notes };
    });
    if (!out) return;
    const rackCtx = await rackCustomerContext(out.swap.rack_id);
    await logAudit(pool, {
      customerId: out.swap.customer_id, customerName: rackCtx && rackCtx.customer_name, entityType: "device", entityName: out.swap.old_name, action: "restored", actor,
      detail: cableLog.inRack(rackCtx && rackCtx.rack_name, `Tausch gegen „${out.swap.new_name}“ zurückgenommen`),
    });
    res.json({ device_id: out.swap.old_device_id, notes: out.notes });
  });

  // Verknüpfungen und Dokumente, die der Tausch mitgenommen hat, zurück zum alten Gerät (was seither dazukam, bleibt am neuen).
  async function linksBack(client, swap, undo) {
    const { rows: rels } = await client.query(`SELECT * FROM relations WHERE id = ANY($1::int[])`, [undo.relations || []]);
    for (const r of rels) await repoint(client, r, swap.device_id, swap.old_device_id);
    await client.query(`UPDATE document_links SET entity_id = $2 WHERE entity_type = 'device' AND entity_id = $1 AND document_id = ANY($3::int[])`, [swap.device_id, swap.old_device_id, undo.documents || []]);
    // Was beim Tausch wegfiel, weil das neue Gerät es schon hatte.
    for (const r of undo.lost_relations || []) {
      await client.query(
        `INSERT INTO relations (id, customer_id, a_type, a_id, b_type, b_id, label, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
        [r.id, swap.customer_id, r.a_type, r.a_id, r.b_type, r.b_id, r.label, r.created_by, r.created_at]
      );
    }
    for (const d of undo.lost_documents || []) {
      await client.query(
        `INSERT INTO document_links (document_id, entity_type, entity_id, created_at) SELECT id, 'device', $2, $3 FROM documents WHERE id = $1 ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING`,
        [d.document_id, swap.old_device_id, d.created_at]
      );
    }
  }

  // Für die Schrankansicht: vorbereitete Tausche und die der letzten 30 Tage (solange sie sich zurücknehmen lassen).
  async function swapsForRack(rackId) {
    const { rows } = await pool.query(
      `SELECT s.id, s.customer_id, s.status, s.device_id, s.old_device_id, s.old_name, s.new_name, s.created_by, s.created_at, s.done_by, s.done_at, s.moves, ${CAN_UNDO} AS can_undo
         FROM device_swaps s WHERE s.rack_id = $1 AND (s.status = 'geplant' OR s.done_at > now() - interval '30 days') ORDER BY s.created_at, s.id`,
      [rackId]
    );
    // Gezählt wie in der Umsteckliste: vor dem Abschluss mit dem, was heute dort steckt.
    const g = rows.some((s) => s.status === "geplant") ? P.buildGraph(await patchData(pool, rows[0].customer_id)) : null;
    return rows.map(({ moves, ...s }) => {
      const steps = S.realSteps(s.status === "geplant" && g.devices.has(s.device_id) ? S.freshSteps(g, g.devices.get(s.device_id), moves) : moves);
      return { ...s, steps: steps.length, steps_done: steps.filter((m) => m.done_at).length };
    });
  }

  return { swapsForRack };
};
