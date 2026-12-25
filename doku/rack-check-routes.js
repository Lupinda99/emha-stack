// Schrank vor Ort prüfen (2026-12-24): Anschluss für Anschluss mit der Doku vergleichen – stimmt oder weicht ab, mit Notiz.
// Registriert von rack-routes.js; Zählung und Texte in public/racks-check.js.
//
//   GET    /api/racks/:id/check          laufende Prüfung und die letzte abgeschlossene, je mit allen Ergebnissen
//   POST   /api/racks/:id/check          Prüfung beginnen (läuft schon eine, kommt diese zurück)
//   PATCH  /api/rack-checks/:id          { results: [{ port_id, r: 'ok' | 'abw' | null, note, seen }], open_only } – jedes Antippen
//                                        wird sofort gespeichert, zurück kommen alle Antworten, auch die der anderen. seen = Zeitpunkt
//                                        der Antwort, die der Aufrufer dort sieht ('' = keine): hat inzwischen jemand anders
//                                        geantwortet, bleibt dessen Antwort, und kept nennt den Anschluss. open_only („Rest stimmt“)
//                                        lässt stehen, was schon beantwortet ist. An einer abgeschlossenen nur: Abweichung erledigt
//   POST   /api/rack-checks/:id/finish   abschließen; am Schrank steht danach, wann und von wem geprüft wurde. Offene Abweichungen der
//                                        vorigen Prüfung, die diesmal niemand angesehen hat, bleiben offen. Optional { check_months }:
//                                        „Nächste Prüfung“ in Monaten (leer = keine Erinnerung, fehlt = Wert des Schranks bleibt),
//                                        gespeichert im selben Zug; zurück kommt die neue Fälligkeit (lib/rack-check-due.js)
//   DELETE /api/rack-checks/:id          laufende Prüfung verwerfen
//
// Höchstens eine laufende Prüfung je Schrank (Index uq_rack_checks_open): wer dazukommt, prüft an derselben weiter. Die Zeile
// ist beim Schreiben gesperrt, zwei Handys überschreiben sich nicht.
"use strict";

const cableLog = require("./lib/cable-log");
const C = require("./public/racks-check");
const checkDue = require("./lib/rack-check-due");
const assets = require("./assets");
const { isDeadlock, DEADLOCK_TEXT } = require("./lib/deadlock");

const KEEP = 5; // abgeschlossene Prüfungen je Schrank, die aufgehoben werden
const intOf = (v) => {
  const n = typeof v === "number" ? v : /^\d{1,9}$/.test(String(v ?? "").trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

class CheckError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = function registerRackCheckRoutes(app, { pool, logAudit, currentUser, rackCustomerContext }) {
  const inTx = async (res, work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await work(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (isDeadlock(err)) res.status(409).json({ error: DEADLOCK_TEXT });
      else if (err instanceof CheckError) res.status(err.status).json({ error: err.message });
      else throw err;
      return null;
    } finally {
      client.release();
    }
  };
  const log = (rackCtx, detail, action, actor) => logAudit(pool, {
    customerId: rackCtx.customer_id, customerName: rackCtx.customer_name, entityType: "rack", entityName: rackCtx.rack_name, action, detail, actor,
  });
  // Geprüft wird, was dasteht: Anschlüsse geplanter Geräte zählen nicht mit.
  const portIdsOf = async (db, rackId) => (await db.query(`SELECT p.id FROM ports p JOIN devices d ON d.id = p.device_id WHERE d.rack_id = $1 AND NOT d.planned`, [rackId])).rows.map((r) => r.id);

  // Laufende und letzte abgeschlossene Prüfung eines Schranks, mit Ergebnissen.
  async function checksOf(rackId) {
    const { rows } = await pool.query(
      `(SELECT * FROM rack_checks WHERE rack_id = $1 AND finished_at IS NULL) UNION ALL
       (SELECT * FROM rack_checks WHERE rack_id = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1)`,
      [rackId]
    );
    return { open: rows.find((r) => !r.finished_at) || null, last: rows.find((r) => r.finished_at) || null };
  }

  app.get("/api/racks/:id/check", async (req, res) => {
    const rackCtx = intOf(req.params.id) && (await rackCustomerContext(intOf(req.params.id)));
    if (!rackCtx) return res.status(404).json({ error: "Schrank nicht gefunden" });
    res.json(await checksOf(intOf(req.params.id)));
  });

  app.post("/api/racks/:id/check", async (req, res) => {
    const rackId = intOf(req.params.id);
    const rackCtx = rackId && (await rackCustomerContext(rackId));
    if (!rackCtx) return res.status(404).json({ error: "Schrank nicht gefunden" });
    const { rows } = await pool.query(
      `INSERT INTO rack_checks (customer_id, rack_id, started_by) VALUES ($1, $2, $3) ON CONFLICT (rack_id) WHERE finished_at IS NULL DO NOTHING RETURNING *`,
      [rackCtx.customer_id, rackId, currentUser(req)]
    );
    res.status(rows.length ? 201 : 200).json({ check: rows[0] || (await checksOf(rackId)).open });
  });

  app.patch("/api/rack-checks/:id", async (req, res) => {
    const list = Array.isArray(req.body?.results) ? req.body.results : [];
    if (!list.length || list.length > 5000) return res.status(400).json({ error: "Kein Ergebnis angegeben." });
    const changes = [];
    for (const x of list) {
      const portId = intOf(x && x.port_id);
      const r = x && x.r === null ? null : String((x && x.r) || "");
      const note = r === "abw" ? String(x.note || "").trim() : "";
      if (!portId || (r !== null && r !== "ok" && r !== "abw")) return res.status(400).json({ error: "Ungültiges Ergebnis." });
      if (note.length > C.MAX_NOTE) return res.status(400).json({ error: `Die Notiz darf höchstens ${C.MAX_NOTE} Zeichen haben.` });
      changes.push({ portId, r, note, seen: x.seen === undefined ? null : String(x.seen || "") });
    }
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const { rows } = await client.query(`SELECT * FROM rack_checks WHERE id = $1 FOR UPDATE`, [intOf(req.params.id)]);
      if (!rows.length) throw new CheckError(404, "Diese Prüfung gibt es nicht (mehr). Bitte neu laden.");
      const check = rows[0];
      const own = new Set(await portIdsOf(client, check.rack_id));
      // Eine Abweichung merkt sich, wo sie war: wird das Gerät getauscht, gibt es den Anschluss nicht mehr.
      const places = await cableLog.describePorts(client, changes.filter((c) => c.r === "abw").map((c) => c.portId));
      const at = new Date().toISOString();
      const fixed = [];
      const kept = [];
      for (const { portId, r, note, seen } of changes) {
        const before = check.results[portId];
        if (check.finished_at) {
          // Abgeschlossen: nur noch eine offene Abweichung erledigen, auch wenn es den Anschluss inzwischen nicht mehr gibt.
          if (before && before.fixed && r === "ok") continue; // war schon jemand anders
          if (!before || before.r !== "abw" || r !== "ok") throw new CheckError(409, "Diese Prüfung ist abgeschlossen. Bitte eine neue beginnen.");
          fixed.push({ portId, note: before.note, name: before.name });
          check.results[portId] = { r: "ok", by: actor, at, fixed: before.note || "erledigt" };
          continue;
        }
        if (!own.has(portId)) throw new CheckError(404, "Anschluss nicht gefunden (Gerät inzwischen getauscht oder gelöscht?). Bitte neu laden.");
        if (req.body.open_only === true && before) continue;
        if (seen !== null && seen !== ((before && before.at) || "")) {
          kept.push(portId);
          continue;
        }
        if (r === null) delete check.results[portId];
        else check.results[portId] = { r, by: actor, at, ...(note ? { note } : {}), ...(r === "abw" ? { name: cableLog.endText(places.get(portId)) } : {}) };
      }
      await client.query(`UPDATE rack_checks SET results = $2 WHERE id = $1`, [check.id, JSON.stringify(check.results)]);
      const ends = fixed.length ? await cableLog.describePorts(client, fixed.map((x) => x.portId)) : new Map();
      return { check, kept, fixed: fixed.map((x) => [cableLog.endText(ends.get(x.portId)) || x.name, x.note].filter(Boolean).join(" – ")) };
    });
    if (!out) return;
    if (out.fixed.length) {
      const rackCtx = await rackCustomerContext(out.check.rack_id);
      if (rackCtx) await log(rackCtx, `Abweichung erledigt: ${out.fixed.slice(0, 4).join("; ") || "Anschluss gelöscht"}${out.fixed.length > 4 ? ` … (${out.fixed.length})` : ""}`, "updated", actor);
    }
    res.json({ results: out.check.results, kept: out.kept });
  });

  app.post("/api/rack-checks/:id/finish", async (req, res) => {
    const actor = currentUser(req);
    // Der Abstand wird geprüft, bevor etwas gespeichert wird (nie halb abgeschlossen und dann abgelehnt).
    let months;
    if (req.body && req.body.check_months !== undefined) {
      months = checkDue.parseMonths(req.body.check_months);
      if (months.error) return res.status(400).json({ error: months.error });
    }
    let intervalChanged = false;
    const out = await inTx(res, async (client) => {
      // Erst der Schrank, dann seine Prüfung: dieselbe Reihenfolge wie beim Löschen des Schranks, sonst warten beide aufeinander.
      const { rows: racks } = await client.query(`SELECT check_months FROM racks WHERE id = (SELECT rack_id FROM rack_checks WHERE id = $1) FOR UPDATE`, [intOf(req.params.id)]);
      const { rows } = await client.query(`SELECT * FROM rack_checks WHERE id = $1 FOR UPDATE`, [intOf(req.params.id)]);
      if (!rows.length || rows[0].finished_at) throw new CheckError(409, "Diese Prüfung ist schon abgeschlossen oder verworfen. Bitte neu laden.");
      const count = C.countResults(rows[0].results, await portIdsOf(client, rows[0].rack_id));
      // Ein Schrank ohne eingetragene Anschlüsse lässt sich trotzdem prüfen (Geräte da, Platz richtig), sonst bliebe seine Frist für immer offen.
      if (!count.done && count.total) throw new CheckError(400, "Noch ist kein Anschluss geprüft.");
      const { rows: before } = await client.query(`SELECT results FROM rack_checks WHERE rack_id = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1`, [rows[0].rack_id]);
      const still = Object.entries(before.length ? before[0].results : {}).filter(([portId, x]) => x.r === "abw" && !rows[0].results[portId]);
      const results = JSON.stringify({ ...Object.fromEntries(still), ...rows[0].results });
      const { rows: done } = await client.query(`UPDATE rack_checks SET results = $3, finished_by = $2, finished_at = now() WHERE id = $1 RETURNING *`, [rows[0].id, actor, results]);
      await client.query(
        `DELETE FROM rack_checks WHERE rack_id = $1 AND finished_at IS NOT NULL
            AND id NOT IN (SELECT id FROM rack_checks WHERE rack_id = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT ${KEEP})`,
        [rows[0].rack_id]
      );
      if (months && racks.length && racks[0].check_months !== months.value) {
        await client.query(`UPDATE racks SET check_months = $2 WHERE id = $1`, [rows[0].rack_id, months.value]);
        intervalChanged = true;
      }
      return { check: done[0], count, carried: still.length };
    });
    if (!out) return;
    const rackCtx = await rackCustomerContext(out.check.rack_id);
    if (rackCtx) {
      await log(rackCtx, `Vor Ort geprüft: ${C.countText(out.count, out.carried)}`, "reviewed", actor);
      if (intervalChanged) await log(rackCtx, `Prüfung vor Ort: ${C.intervalText(months.value)}`, "updated", actor);
    }
    res.json({ check: out.check, count: out.count, carried: out.carried, due: await dueOf(out.check.rack_id) });
  });

  app.delete("/api/rack-checks/:id", async (req, res) => {
    const { rows } = await pool.query(`DELETE FROM rack_checks WHERE id = $1 AND finished_at IS NULL RETURNING rack_id, results`, [intOf(req.params.id)]);
    const rackCtx = rows.length && (await rackCustomerContext(rows[0].rack_id));
    if (rackCtx) await log(rackCtx, `Prüfung vor Ort verworfen: ${C.countText(C.countResults(rows[0].results, await portIdsOf(pool, rows[0].rack_id)))}`, "updated", currentUser(req));
    res.status(204).end();
  });

  // Wann ist die nächste Prüfung fällig? null ohne Abstand (lib/rack-check-due.js). days_left nach Berliner Kalendertag, damit die
  // Oberfläche nicht mit der Uhr des Geräts rechnet.
  async function dueOf(rackId, last) {
    const { rows } = await pool.query(`SELECT check_months, created_at FROM racks WHERE id = $1`, [rackId]);
    if (!rows.length) return null;
    const lastCheck = last === undefined ? (await checksOf(rackId)).last : last;
    const due = checkDue.dueDay({ months: rows[0].check_months, lastFinishedAt: lastCheck && lastCheck.finished_at, createdAt: rows[0].created_at });
    return due && { ...due, days_left: assets.daysUntil(due.due) };
  }

  // Für die Schrankansicht: läuft gerade eine Prüfung, wann war die letzte, wann ist die nächste fällig? Auch ohne jede Prüfung,
  // wenn ein Abstand gesetzt ist: dann steht dort, seit wann der Schrank fällig ist.
  async function checkSummary(rackId) {
    const { open, last } = await checksOf(rackId);
    const due = await dueOf(rackId, last);
    if (!open && !last && !due) return null;
    const ids = await portIdsOf(pool, rackId);
    return {
      due,
      open: open && { id: open.id, started_by: open.started_by, started_at: open.started_at, ...C.countResults(open.results, ids) },
      last: last && { id: last.id, finished_by: last.finished_by, finished_at: last.finished_at, issues: Object.values(last.results).filter((x) => x.r === "abw").length },
    };
  }

  return { checkSummary };
};
