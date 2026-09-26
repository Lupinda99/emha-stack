// Kundenzusammenführung ohne Dubletten (Feinschliff A, Tiefe-Audit T1 E12).
// Der Kundenstamm-Abgleich (lib/customers-sync.js, Kopie der gemeinsamen Bibliothek — dort nichts
// ändern) hängt beim Zusammenführen jede Zeile der `refs`-Tabellen vom Quell- auf den Zielkunden um.
// Für Tabellen, die je Kunde nur einmal (bzw. einmal je Stufe/Pflicht) gelten sollen, entstünden
// so Dubletten: zwei Einstufungen (welche gilt, wäre Zufall der Abfrage), doppelte
// Alarmierungsstufen und doppelte Meldepflichten. handbook_meta hat customer_id als
// Primärschlüssel — dort scheiterte das Umhängen bisher sogar an der Eindeutigkeit.
//
// Regeln (Review):
//   - notification_profile: EINE Einstufung bleibt (die des Ziels bzw. die jüngste der Quelle); die
//     STRENGERE Einstufung gewinnt: NIS2 besonders wichtig > wichtig > nicht betroffen > leer,
//     KRITIS ja > nein, kürzere Meldefrist der Versicherung; leere Felder des Ziels füllt die Quelle.
//   - handbook_meta: hat das Ziel eine, fällt die der Quelle weg.
//   - alarm_levels: je Stufe (level) die des Ziels; Stufen der Quelle, die im Ziel fehlen, wandern mit.
//     alarm_chain: nichts wird verworfen — Kettenglieder der Quelle kommen hinten an die Kette des Ziels.
//   - notification_duties: je Pflicht (key) die des Ziels; Pflichten der Quelle, die im Ziel fehlen,
//     kommen hinten an die Matrix des Ziels.
// Das Ergebnis (alt → neu) geht über `onMerged` ins Änderungsprotokoll des Zielkunden.
// Läuft in derselben Transaktion wie das Umhängen (server.js, adapter.remapRefs).
"use strict";

const NIS2_RANK = { "": 0, nicht_betroffen: 1, wichtig: 2, besonders_wichtig: 3 };
const PROFILE_TEXT_FIELDS = ["dpa_state", "dpa_contact", "insurer", "insurance_policy", "insurance_hotline", "notes"];

function stricterProfile(target, source) {
  const out = { ...target };
  if ((NIS2_RANK[source.nis2_class] || 0) > (NIS2_RANK[target.nis2_class] || 0)) out.nis2_class = source.nis2_class;
  out.kritis = target.kritis || source.kritis ? 1 : 0;
  const a = target.insurance_deadline_hours;
  const b = source.insurance_deadline_hours;
  out.insurance_deadline_hours = a == null ? b ?? null : b == null ? a : Math.min(a, b);
  for (const f of PROFILE_TEXT_FIELDS) if (!String(target[f] || "").trim() && String(source[f] || "").trim()) out[f] = source[f];
  return out;
}
const PROFILE_FIELDS = ["nis2_class", "kritis", "insurance_deadline_hours", ...PROFILE_TEXT_FIELDS];

function dedupeBeforeMerge(db, fromId, toId) {
  const out = { removed: { profile: 0, meta: 0, levels: 0, duties: 0 }, moved: { chain: 0, levels: 0, duties: 0 }, profile: null };
  if (!fromId || !toId || fromId === toId) return out;
  const del = (sql, ...params) => Number(db.prepare(sql).run(...params).changes || 0);

  // Einstufung: strengere gewinnt, eine Zeile bleibt.
  const newest = (cid) => db.prepare("SELECT * FROM notification_profile WHERE customer_id = ? ORDER BY id DESC LIMIT 1").get(cid);
  const tp = newest(toId);
  const sp = newest(fromId);
  if (tp && sp) {
    const merged = stricterProfile(tp, sp);
    const changed = PROFILE_FIELDS.filter((f) => String(merged[f] ?? "") !== String(tp[f] ?? ""));
    if (changed.length) {
      db.prepare(`UPDATE notification_profile SET ${changed.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`).run(...changed.map((f) => merged[f]), tp.id);
      out.profile = { before: Object.fromEntries(changed.map((f) => [f, tp[f] ?? null])), after: Object.fromEntries(changed.map((f) => [f, merged[f] ?? null])) };
    }
    out.removed.profile = del("DELETE FROM notification_profile WHERE customer_id = ?", fromId);
  } else if (sp) {
    out.removed.profile = del("DELETE FROM notification_profile WHERE customer_id = ? AND id <> ?", fromId, sp.id);
  }

  if (db.prepare("SELECT 1 FROM handbook_meta WHERE customer_id = ?").get(toId)) {
    out.removed.meta = del("DELETE FROM handbook_meta WHERE customer_id = ?", fromId);
  }

  // Stufen: doppelte der Quelle weg, fehlende wandern mit (remapRefs).
  const targetLevels = new Set(db.prepare("SELECT DISTINCT level FROM alarm_levels WHERE customer_id = ?").all(toId).map((r) => r.level));
  for (const level of targetLevels) out.removed.levels += del("DELETE FROM alarm_levels WHERE customer_id = ? AND level = ?", fromId, level);
  out.moved.levels = db.prepare("SELECT COUNT(*) AS n FROM alarm_levels WHERE customer_id = ?").get(fromId).n;
  // Ketten: Glieder der Quelle hinten anhängen (nichts verwerfen).
  for (const r of db.prepare("SELECT level, MAX(order_index) AS m FROM alarm_chain WHERE customer_id = ? GROUP BY level").all(toId)) {
    db.prepare("UPDATE alarm_chain SET order_index = order_index + ? WHERE customer_id = ? AND level = ?").run((Number(r.m) || 0) + 1, fromId, r.level);
  }
  out.moved.chain = db.prepare("SELECT COUNT(*) AS n FROM alarm_chain WHERE customer_id = ?").get(fromId).n;

  // Pflichten: je key die des Ziels, fehlende hinten anhängen.
  const targetDuties = db.prepare("SELECT key, order_index FROM notification_duties WHERE customer_id = ?").all(toId);
  if (targetDuties.length) {
    for (const key of new Set(targetDuties.map((d) => d.key))) out.removed.duties += del("DELETE FROM notification_duties WHERE customer_id = ? AND key = ?", fromId, key);
    const offset = Math.max(...targetDuties.map((d) => Number(d.order_index) || 0)) + 1;
    db.prepare("UPDATE notification_duties SET order_index = order_index + ? WHERE customer_id = ?").run(offset, fromId);
  }
  out.moved.duties = db.prepare("SELECT COUNT(*) AS n FROM notification_duties WHERE customer_id = ?").get(fromId).n;
  return out;
}

function summaryOf(r) {
  const parts = [];
  if (r.profile) parts.push(`Einstufung: strengere übernommen (${Object.keys(r.profile.after).join(", ")})`);
  if (r.moved.levels) parts.push(`${r.moved.levels} Alarmierungsstufe(n) übernommen`);
  if (r.moved.chain) parts.push(`${r.moved.chain} Kettenglied(er) angehängt`);
  if (r.moved.duties) parts.push(`${r.moved.duties} Meldepflicht(en) übernommen`);
  const dup = r.removed.levels + r.removed.duties + r.removed.profile + r.removed.meta;
  if (dup) parts.push(`${dup} doppelte Zeile(n) des Quellkunden verworfen (Ziel gilt)`);
  return parts.length ? `Kundenzusammenführung: ${parts.join("; ")}` : "";
}

// Adapter des Kundenstamm-Abgleichs mit Dubletten-Schutz: remapRefs räumt erst auf und hängt dann
// um — beides in einer Transaktion. onMerged(toId, summary, { before, after }) schreibt das Protokoll.
function withMergeDedupe(db, adapter, { log = console, onMerged = null } = {}) {
  return {
    ...adapter,
    remapRefs(fromLocalId, toLocalId) {
      db.transaction(() => {
        const r = dedupeBeforeMerge(db, fromLocalId, toLocalId);
        adapter.remapRefs(fromLocalId, toLocalId);
        const summary = summaryOf(r);
        if (summary) {
          if (log) log.log(`[customers-sync emergency] ${fromLocalId} → ${toLocalId}: ${summary}`);
          if (onMerged) onMerged(toLocalId, summary, r.profile ? { before: r.profile.before, after: r.profile.after } : {});
        }
      })();
    },
  };
}

module.exports = { dedupeBeforeMerge, withMergeDedupe, stricterProfile, NIS2_RANK };
