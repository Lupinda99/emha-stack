// Lädt den ganzen Inhalt eines Notfallhandbuchs aus SQLite — an EINER Stelle, weil Anzeige,
// Prüfsumme (lib/releases.js contentOf), Freigabe-Snapshot, PDF und Demo-Seed dieselben Zeilen in
// derselben Sortierung brauchen. Weicht die Sortierung ab, wird eine unveränderte Freigabe
// fälschlich „geändert seit Freigabe“.
"use strict";

const { alarmView } = require("./alarm");

const DEFAULT_META = { version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: null, storage_note: "", custom_intro: "" };

function dutyRow(r) {
  return { ...r, trigger: r.trigger_kind };
}

function createContentLoader(db) {
  const q = {
    contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    systems: db.prepare("SELECT * FROM systems WHERE customer_id = ? ORDER BY restart_order ASC, id ASC"),
    scenarios: db.prepare("SELECT * FROM scenarios WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?"),
    profile: db.prepare("SELECT * FROM notification_profile WHERE customer_id = ? ORDER BY id DESC LIMIT 1"),
    duties: db.prepare("SELECT * FROM notification_duties WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    alarmLevels: db.prepare("SELECT * FROM alarm_levels WHERE customer_id = ? ORDER BY id DESC"),
    alarmChain: db.prepare("SELECT * FROM alarm_chain WHERE customer_id = ? ORDER BY level, order_index ASC, id ASC"),
    processes: db.prepare("SELECT * FROM processes WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    processLinks: db.prepare(
      "SELECT ps.process_id, ps.system_id FROM process_systems ps JOIN processes p ON p.id = ps.process_id WHERE p.customer_id = ? ORDER BY ps.process_id, ps.system_id"
    ),
    exercises: db.prepare("SELECT * FROM exercises WHERE customer_id = ? ORDER BY COALESCE(performed_on, planned_on, '') DESC, id DESC"),
  };

  function meta(customerId) {
    return q.meta.get(customerId) || { customer_id: customerId, ...DEFAULT_META };
  }

  // Alles, was auf Karte und Handbuch steht (Prüfsumme/Snapshot), plus Übungen (nur Snapshot/PDF).
  function load(customerId) {
    const contacts = q.contacts.all(customerId).map((r) => ({ ...r, is_primary: !!r.is_primary }));
    // Doppelte Stufen-Zeilen (nach einer Kundenzusammenführung) — die jüngste gilt.
    const levels = [];
    for (const l of q.alarmLevels.all(customerId)) if (!levels.some((x) => x.level === l.level)) levels.push(l);
    const alarmChain = q.alarmChain.all(customerId);
    return {
      contacts,
      systems: q.systems.all(customerId),
      scenarios: q.scenarios.all(customerId),
      meta: meta(customerId),
      profile: q.profile.get(customerId) || null,
      duties: q.duties.all(customerId).map(dutyRow),
      alarmLevels: levels,
      alarmChain,
      alarm: alarmView({ levels, chain: alarmChain, contacts }),
      processes: q.processes.all(customerId),
      processLinks: q.processLinks.all(customerId),
      exercises: q.exercises.all(customerId),
    };
  }

  return { load, meta, dutyRow };
}

module.exports = { createContentLoader, dutyRow, DEFAULT_META };
