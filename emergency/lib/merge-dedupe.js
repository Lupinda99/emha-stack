// Kundenzusammenführung ohne Dubletten (Feinschliff A, Tiefe-Audit T1 E12).
// Der Kundenstamm-Abgleich (lib/customers-sync.js, Kopie der gemeinsamen Bibliothek — dort nichts
// ändern) hängt beim Zusammenführen jede Zeile der `refs`-Tabellen vom Quell- auf den Zielkunden um.
// Für Tabellen, die je Kunde nur einmal (bzw. einmal je Stufe/Pflicht) gelten sollen, entstünden
// so Dubletten: zwei Einstufungen (welche gilt, wäre Zufall der Abfrage), doppelte
// Alarmierungsstufen und doppelte Meldepflichten. handbook_meta hat customer_id als
// Primärschlüssel — dort scheiterte das Umhängen bisher sogar an der Eindeutigkeit.
//
// Regel: der ZIELKUNDE gewinnt. Vor dem Umhängen werden die Zeilen der Quelle entfernt, die das
// Ziel schon hat; alles andere wandert unverändert mit.
//   - notification_profile: hat das Ziel eine Einstufung, fällt die der Quelle weg; sonst bleibt
//     nur deren jüngste.
//   - handbook_meta: hat das Ziel eine, fällt die der Quelle weg.
//   - alarm_levels: je Stufe (level) die des Ziels; alarm_chain der Quelle für diese Stufe nur,
//     wenn das Ziel dort keine Kette hat.
//   - notification_duties: je Pflicht (key) die des Ziels; neue Pflichten der Quelle kommen hinten
//     an die Matrix des Ziels.
//   - revoked_numbers: Fingerabdrücke, die das Ziel schon kennt, fallen weg (eindeutiger Index).
// Läuft in derselben Transaktion wie das Umhängen (server.js, adapter.remapRefs).
"use strict";

function dedupeBeforeMerge(db, fromId, toId) {
  const out = { profile: 0, meta: 0, levels: 0, chain: 0, duties: 0, revoked: 0 };
  if (!fromId || !toId || fromId === toId) return out;
  const del = (sql, ...params) => Number(db.prepare(sql).run(...params).changes || 0);

  const targetProfile = db.prepare("SELECT id FROM notification_profile WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(toId);
  if (targetProfile) {
    out.profile = del("DELETE FROM notification_profile WHERE customer_id = ?", fromId);
  } else {
    const newest = db.prepare("SELECT id FROM notification_profile WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(fromId);
    if (newest) out.profile = del("DELETE FROM notification_profile WHERE customer_id = ? AND id <> ?", fromId, newest.id);
  }

  if (db.prepare("SELECT 1 FROM handbook_meta WHERE customer_id = ?").get(toId)) {
    out.meta = del("DELETE FROM handbook_meta WHERE customer_id = ?", fromId);
  }

  const targetLevels = new Set(db.prepare("SELECT DISTINCT level FROM alarm_levels WHERE customer_id = ?").all(toId).map((r) => r.level));
  for (const level of targetLevels) out.levels += del("DELETE FROM alarm_levels WHERE customer_id = ? AND level = ?", fromId, level);
  const targetChains = new Set(db.prepare("SELECT DISTINCT level FROM alarm_chain WHERE customer_id = ?").all(toId).map((r) => r.level));
  for (const level of targetChains) out.chain += del("DELETE FROM alarm_chain WHERE customer_id = ? AND level = ?", fromId, level);

  const targetDuties = db.prepare("SELECT key, order_index FROM notification_duties WHERE customer_id = ?").all(toId);
  if (targetDuties.length) {
    const keys = new Set(targetDuties.map((d) => d.key));
    for (const key of keys) out.duties += del("DELETE FROM notification_duties WHERE customer_id = ? AND key = ?", fromId, key);
    const offset = Math.max(...targetDuties.map((d) => Number(d.order_index) || 0)) + 1;
    db.prepare("UPDATE notification_duties SET order_index = order_index + ? WHERE customer_id = ?").run(offset, fromId);
  }

  out.revoked = del(
    "DELETE FROM revoked_numbers WHERE customer_id = ? AND phone_hash IN (SELECT phone_hash FROM revoked_numbers WHERE customer_id = ?)",
    fromId,
    toId
  );
  return out;
}

// Adapter des Kundenstamm-Abgleichs mit Dubletten-Schutz: remapRefs räumt erst auf und hängt dann
// um — beides in einer Transaktion.
function withMergeDedupe(db, adapter, log = console) {
  return {
    ...adapter,
    remapRefs(fromLocalId, toLocalId) {
      db.transaction(() => {
        const removed = dedupeBeforeMerge(db, fromLocalId, toLocalId);
        const n = Object.values(removed).reduce((a, b) => a + b, 0);
        if (n && log) log.log(`[customers-sync emergency] Zusammenführung ${fromLocalId} → ${toLocalId}: ${n} doppelte Zeilen des Quellkunden verworfen`, removed);
        adapter.remapRefs(fromLocalId, toLocalId);
      })();
    },
  };
}

module.exports = { dedupeBeforeMerge, withMergeDedupe };
