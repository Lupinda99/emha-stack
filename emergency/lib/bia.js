// Business-Impact-Analyse „light“ (BSI-Standard 200-4, Kapitel BIA vereinfacht; Tiefe-Runde
// emergency, Audit S3 E5). Reine Logik, kein I/O.
//
// Geschäftsprozesse je Kunde mit Kritikalität, maximal tolerierbarer Ausfallzeit (MTPD) und
// Wiederanlauf-Zielen (RTO/RPO), verknüpft mit den Systemen aus dem Notfallhandbuch. Geprüft wird,
// ob die Systeme die Ziele der Prozesse überhaupt einhalten können:
//   - RTO des Systems > MTPD eines Prozesses, der darauf läuft          → Warnung (hart)
//   - RTO des Systems > RTO-Ziel des Prozesses                          → Warnung
//   - Sicherungsintervall des Systems > RPO-Ziel des Prozesses bzw. RPO → Warnung
//   - RTO-Ziel des Prozesses > seine MTPD                               → Warnung (in sich unstimmig)
//   - Prozess mit MTPD, verknüpftes System ohne RTO                     → Hinweis
// Dazu ein Vorschlag für die Wiederanlauf-Reihenfolge: Systeme der Prozesse mit der kürzesten MTPD
// zuerst, dann nach Kritikalität, sonst bisherige Reihenfolge.
"use strict";

const PROCESS_CRITICALITIES = ["hoch", "mittel", "niedrig"];
const IMPACT_KEYS = ["impact_finance", "impact_legal", "impact_reputation", "impact_operations"];
const IMPACT_LABELS = { impact_finance: "Finanzen", impact_legal: "Recht/Vertrag", impact_reputation: "Ansehen", impact_operations: "Betrieb" };
const IMPACT_LEVELS = { 1: "gering", 2: "mittel", 3: "hoch", 4: "sehr hoch" };

const CRIT_RANK = { hoch: 0, mittel: 1, niedrig: 2 };

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function fmtH(v) {
  return `${String(v).replace(".", ",")} h`;
}

// processes: [{ id, name, mtpd_hours, rto_target_hours, rpo_target_hours, … }]
// links: [{ process_id, system_id }]; systems: [{ id, name, rto_hours, rpo_hours, backup_interval_hours }]
function biaFindings({ processes = [], links = [], systems = [] } = {}) {
  const findings = [];
  const sysById = new Map(systems.map((s) => [s.id, s]));
  for (const p of processes) {
    const mtpd = num(p.mtpd_hours);
    const rtoTarget = num(p.rto_target_hours);
    const rpoTarget = num(p.rpo_target_hours);
    if (mtpd != null && rtoTarget != null && rtoTarget > mtpd) {
      findings.push({ severity: "warn", code: "process_rto_over_mtpd", processId: p.id, systemId: null, text: `Prozess „${p.name}“: RTO-Ziel ${fmtH(rtoTarget)} liegt über der MTPD von ${fmtH(mtpd)}.` });
    }
    for (const l of links.filter((x) => x.process_id === p.id)) {
      const s = sysById.get(l.system_id);
      if (!s) continue;
      const rto = num(s.rto_hours);
      const rpo = num(s.rpo_hours);
      const interval = num(s.backup_interval_hours);
      if (rto != null && mtpd != null && rto > mtpd) {
        findings.push({ severity: "warn", code: "rto_over_mtpd", processId: p.id, systemId: s.id, text: `System „${s.name}“: RTO ${fmtH(rto)} ist länger als die MTPD ${fmtH(mtpd)} von „${p.name}“ — der Prozess steht länger still, als er darf.` });
      } else if (rto != null && rtoTarget != null && rto > rtoTarget) {
        findings.push({ severity: "warn", code: "rto_over_target", processId: p.id, systemId: s.id, text: `System „${s.name}“: RTO ${fmtH(rto)} verfehlt das RTO-Ziel ${fmtH(rtoTarget)} von „${p.name}“.` });
      }
      if (rto == null && (mtpd != null || rtoTarget != null)) {
        findings.push({ severity: "info", code: "rto_missing", processId: p.id, systemId: s.id, text: `System „${s.name}“ hat keine RTO, „${p.name}“ braucht es aber innerhalb von ${fmtH(rtoTarget ?? mtpd)}.` });
      }
      const rpoLimit = [rpoTarget, rpo].filter((v) => v != null);
      if (interval != null && rpoLimit.length > 0) {
        const limit = Math.min(...rpoLimit);
        if (interval > limit) {
          const source = rpoTarget != null && rpoTarget === limit ? `RPO-Ziel von „${p.name}“` : "eigene RPO";
          findings.push({ severity: "warn", code: "backup_over_rpo", processId: p.id, systemId: s.id, text: `System „${s.name}“: Sicherung alle ${fmtH(interval)}, erlaubt sind höchstens ${fmtH(limit)} Datenverlust (${source}).` });
        }
      }
    }
  }
  // Systeme ohne Prozess: Sicherungsintervall gegen die eigene RPO trotzdem prüfen.
  const linked = new Set(links.map((l) => l.system_id));
  for (const s of systems) {
    if (linked.has(s.id)) continue;
    const interval = num(s.backup_interval_hours);
    const rpo = num(s.rpo_hours);
    if (interval != null && rpo != null && interval > rpo) {
      findings.push({ severity: "warn", code: "backup_over_rpo", processId: null, systemId: s.id, text: `System „${s.name}“: Sicherung alle ${fmtH(interval)}, erlaubt sind höchstens ${fmtH(rpo)} Datenverlust (eigene RPO).` });
    }
  }
  // Dieselbe Aussage nicht doppelt (ein System in zwei Prozessen mit derselben RPO-Grenze).
  const seen = new Set();
  return findings.filter((f) => (seen.has(f.text) ? false : seen.add(f.text)));
}

// Kleinste MTPD je System (über alle verknüpften Prozesse), null wenn keine.
function minMtpdBySystem({ processes = [], links = [] } = {}) {
  const pById = new Map(processes.map((p) => [p.id, p]));
  const out = new Map();
  for (const l of links) {
    const m = num(pById.get(l.process_id)?.mtpd_hours);
    if (m == null) continue;
    out.set(l.system_id, out.has(l.system_id) ? Math.min(out.get(l.system_id), m) : m);
  }
  return out;
}

// Vorschlag Wiederanlauf-Reihenfolge → { ids: [...], differs: bool, reasons: Map(id → Text) }
function suggestRestartOrder({ processes = [], links = [], systems = [] } = {}) {
  const mtpd = minMtpdBySystem({ processes, links });
  const current = systems.map((s) => s.id);
  const sorted = [...systems].sort((a, b) => {
    const ma = mtpd.has(a.id) ? mtpd.get(a.id) : Infinity;
    const mb = mtpd.has(b.id) ? mtpd.get(b.id) : Infinity;
    if (ma !== mb) return ma - mb;
    const ca = CRIT_RANK[a.criticality] ?? 3;
    const cb = CRIT_RANK[b.criticality] ?? 3;
    if (ca !== cb) return ca - cb;
    return current.indexOf(a.id) - current.indexOf(b.id);
  });
  const ids = sorted.map((s) => s.id);
  return {
    ids,
    differs: ids.some((id, i) => id !== current[i]),
    mtpd: Object.fromEntries([...mtpd.entries()]),
  };
}

// Inhalt für Prüfsumme/Snapshot (fest sortiert; System-Verknüpfungen als sortierte Liste).
const PROCESS_FIELDS = ["name", "owner_contact_id", "criticality", "mtpd_hours", "rto_target_hours", "rpo_target_hours", "emergency_operation", ...IMPACT_KEYS, "notes"];
function processContent(processes = [], links = []) {
  return processes.map((p) => {
    const out = {};
    for (const f of PROCESS_FIELDS) out[f] = p[f] === undefined || p[f] === "" ? null : p[f];
    out.systemIds = links.filter((l) => l.process_id === p.id).map((l) => l.system_id).sort((a, b) => a - b);
    return out;
  });
}

module.exports = {
  PROCESS_CRITICALITIES,
  IMPACT_KEYS,
  IMPACT_LABELS,
  IMPACT_LEVELS,
  PROCESS_FIELDS,
  biaFindings,
  minMtpdBySystem,
  suggestRestartOrder,
  processContent,
};
