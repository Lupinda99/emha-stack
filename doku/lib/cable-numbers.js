"use strict";
// Kabelnummern (2026-12-25): die Nummer auf dem Etikett am Kabel (connections.cable_no), je Kunde einmalig ohne Rücksicht auf Groß- und
// Kleinschreibung. Format und „die nächste“ in public/racks-patch.js.
//
// customers.cable_no_next ist der Zähler: gesetzt = neue Kabel bekommen die nächste Nummer von selbst, leer = der Kunde nummeriert nicht.
// Übersprungen werden auch Nummern im Papierkorb – kommt das Kabel zurück, hat es seine noch. Eingetippt werden dürfen sie: dann kommt
// das Kabel aus dem Papierkorb ohne Nummer zurück (settling).
//
// Vergeben wird unter Sperre der Kundenzeile, und die immer zuletzt: Schrank, Gerät, Anschlüsse, Kunde. FOR NO KEY UPDATE, damit
// gleichzeitige Einträge mit Verweis auf den Kunden (Papierkorb, Verlauf) nicht warten.
const P = require("../public/racks-patch");
const cableLog = require("./cable-log");

const CABLES = `connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id`;

const lockCounter = async (client, customerId) =>
  ((await client.query(`SELECT cable_no_next FROM customers WHERE id = $1 FOR NO KEY UPDATE`, [customerId])).rows[0] || {}).cable_no_next || null;

// Nummern an Kabeln des Kunden: Map Schlüssel → Kennung des Kabels.
async function inUse(db, customerId) {
  const { rows } = await db.query(`SELECT c.id, c.cable_no FROM ${CABLES} WHERE r.customer_id = $1 AND c.cable_no <> ''`, [customerId]);
  return new Map(rows.map((c) => [P.cableNoKey(c.cable_no), c.id]));
}
// Nummern von Kabeln im Papierkorb, auch von denen, die mit einem Gerät oder Schrank darin liegen.
async function inTrash(db, customerId) {
  const { rows } = await db.query(
    `SELECT DISTINCT no #>> '{}' AS no FROM record_trash t, jsonb_path_query(t.payload, 'lax $.**.cable_no') no
      WHERE t.customer_id = $1 AND t.table_name IN ('connections', 'devices', 'racks')`,
    [customerId]
  );
  return new Set(rows.map((r) => P.cableNoKey(r.no)).filter(Boolean));
}

async function takenText(db, no, connId) {
  const { rows } = await db.query(`SELECT * FROM connections WHERE id = $1`, [connId]);
  const name = rows.length ? cableLog.cableName(...(await cableLog.describeCable(db, rows[0]))) : "";
  return `Die Kabelnummer ${no} hat schon ein anderes Kabel${name ? `: ${name}` : ""}.`;
}

// Der Nummerierer einer Transaktion: sperrt und liest erst, wenn wirklich eine Nummer gebraucht wird.
//   take(wunsch, { soft })  Nummer für ein neues Kabel. Ohne Wunsch die nächste ('' wenn der Kunde nicht nummeriert); ein vergebener
//                           Wunsch wirft den Fehler von `fail(text)`, mit soft kommt '' zurück
//   giveBack(nr)            das eben nummerierte Kabel wird zurückgenommen: war es das letzte, zählt der Zähler zurück → true
//   save()                  Zähler schreiben, am Ende der Transaktion
function numbering(client, customerId, fail) {
  let s = null;
  let off = null; // der Kunde nummeriert nicht: ohne Wunsch gibt es nichts zu sperren
  const load = async () => {
    if (!s) {
      const next = await lockCounter(client, customerId);
      s = { before: next, next, live: await inUse(client, customerId), trashed: null };
    }
    return s;
  };
  const taken = async (key) => {
    if (s.live.has(key)) return true;
    if (!s.trashed) s.trashed = await inTrash(client, customerId);
    return s.trashed.has(key);
  };
  return {
    async take(wish, { soft = false } = {}) {
      const no = String(wish || "").trim();
      if (!no) {
        if (off === null) off = !(await client.query(`SELECT 1 FROM customers WHERE id = $1 AND cable_no_next IS NOT NULL`, [customerId])).rows.length;
        if (off) return "";
        await load();
        while (s.next && (await taken(P.cableNoKey(s.next)))) s.next = P.nextCableNo(s.next) || null;
        if (!s.next) return "";
        const given = s.next;
        s.next = P.nextCableNo(given) || null;
        s.live.set(P.cableNoKey(given), 0);
        return given;
      }
      await load();
      const key = P.cableNoKey(no);
      if (s.live.has(key)) {
        if (soft) return "";
        throw fail(s.live.get(key) ? await takenText(client, no, s.live.get(key)) : `Die Kabelnummer ${no} kommt mehrfach vor.`);
      }
      s.live.set(key, 0);
      return no;
    },
    async giveBack(no) {
      if (!no) return false;
      await load();
      if (!s.next || P.cableNoKey(P.nextCableNo(no)) !== P.cableNoKey(s.next)) return false;
      s.next = no;
      s.live.delete(P.cableNoKey(no));
      return true;
    },
    async save() {
      if (s && s.next !== s.before) await client.query(`UPDATE customers SET cable_no_next = $2 WHERE id = $1`, [customerId, s.next]);
    },
  };
}

// Nummer eines vorhandenen Kabels ändern: Rückgabe Fehlertext oder "". In der Transaktion nach der Sperre der Anschlüsse.
async function changeProblem(client, customerId, connId, no) {
  if (!no) return "";
  await lockCounter(client, customerId);
  const holder = (await inUse(client, customerId)).get(P.cableNoKey(no));
  return holder && holder !== connId ? takenText(client, no, holder) : "";
}

// Kabel kommen aus dem Papierkorb zurück: trägt inzwischen ein anderes die Nummer, kommt eines ohne. Rückgabe die Funktion dafür, je
// Kabel aufzurufen (row wird geändert), Antwort Hinweis oder "". Gesperrt und gelesen wird einmal für alle.
function settling(client, customerId) {
  let used = null;
  return async (row) => {
    if (!row.cable_no) return "";
    if (!used) {
      await lockCounter(client, customerId);
      used = await inUse(client, customerId);
    }
    const key = P.cableNoKey(row.cable_no);
    if (!used.has(key)) {
      used.set(key, row.id);
      return "";
    }
    const text = `Kabelnummer ${row.cable_no} (hat inzwischen ein anderes Kabel)`;
    row.cable_no = "";
    return text;
  };
}

// Kabel ohne Nummer nummerieren und den Zähler stellen. `order` = Kennungen in der Reihenfolge, in der gezählt wird
// (racks-patch.js numberingOrder). Rückgabe { numbered: [{ id, no }], next }.
async function numberAll(client, customerId, { start, order, auto }) {
  await lockCounter(client, customerId);
  const used = new Set([...(await inUse(client, customerId)).keys(), ...(await inTrash(client, customerId))]);
  const { rows } = await client.query(`SELECT c.id FROM ${CABLES} WHERE r.customer_id = $1 AND c.cable_no = '' AND c.id = ANY($2::int[]) FOR UPDATE OF c`, [customerId, order]);
  const open = new Set(rows.map((r) => r.id));
  const numbered = [];
  let next = start;
  const skip = () => {
    while (next && used.has(P.cableNoKey(next))) next = P.nextCableNo(next);
  };
  for (const id of order) {
    if (!open.has(id)) continue;
    skip();
    if (!next) break;
    numbered.push({ id, no: next });
    next = P.nextCableNo(next);
  }
  skip();
  if (numbered.length) {
    await client.query(
      `UPDATE connections c SET cable_no = x.no FROM unnest($1::int[], $2::text[]) AS x(id, no) WHERE c.id = x.id`, [numbered.map((n) => n.id), numbered.map((n) => n.no)]
    );
  }
  const counter = auto ? next || null : null;
  await client.query(`UPDATE customers SET cable_no_next = $2 WHERE id = $1`, [customerId, counter]);
  return { numbered, next: counter };
}

module.exports = { numbering, changeProblem, settling, numberAll, inUse, inTrash };
