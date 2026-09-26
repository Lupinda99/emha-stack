// Freigabe mit festgeschriebenem Versionsstand (Tiefe-Runde 2026-09-26, Paket E1). Reine Logik,
// kein I/O: was zum Inhalt eines Notfallhandbuchs gehört (und damit eine Freigabe „veralten“
// lässt), die Prüfsumme darüber und der Freigabestatus.
//
// Zum Inhalt zählt alles, was auf Karte und Handbuch steht — Kontakte, Systeme, Szenarien,
// Kundenanschrift, „Gültig bis“, Aufbewahrungsort und Einleitung. NICHT dazu zählen die Felder,
// die die Freigabe selbst beschreibt (Version, Freigegeben durch) und das Datum der letzten Prüfung:
// eine Prüfung ohne Änderung macht eine Freigabe nicht ungültig.
"use strict";

const crypto = require("crypto");
const { alarmContent } = require("./alarm");
const { processContent } = require("./bia");

// released_by der Alt-Freigaben aus Migration 5.
const LEGACY_RELEASED_BY = "Übernahme";

const CONTACT_FIELDS = ["role", "name", "phone", "phone_alt", "email", "availability", "is_primary"];
const SYSTEM_FIELDS = ["name", "kind", "criticality", "location", "depends_on", "recovery_steps", "rto_hours", "rpo_hours", "backup_location", "notes"];
const SCENARIO_FIELDS = ["kind", "title", "immediate_steps", "dont_do", "escalation"];
const META_FIELDS = ["valid_until", "storage_note", "custom_intro"];

function pick(row, fields) {
  const out = {};
  for (const f of fields) {
    let v = row ? row[f] : null;
    if (f === "is_primary") v = v ? 1 : 0;
    out[f] = v === undefined || v === "" ? null : v;
  }
  return out;
}

// Tiefe-Runde emergency-tiefe (Meldepflichten, Alarmierung, BIA): neue Inhalte zählen nur, WENN sie
// erfasst sind. Ein Handbuch ohne diese Angaben behält damit exakt seine bisherige Prüfsumme — sonst
// wären mit dem Deploy alle Freigaben auf einen Schlag „geändert seit Freigabe“.
const PROFILE_FIELDS = ["nis2_class", "kritis", "dpa_state", "dpa_contact", "insurer", "insurance_policy", "insurance_hotline", "insurance_deadline_hours", "notes"];
const DUTY_FIELDS = ["key", "label", "recipient", "legal_basis", "deadline_hours", "deadline_rule", "trigger_kind", "channel", "notes", "active"];

// Reihenfolge zählt (Anrufliste, Wiederanlauf-Reihenfolge), deshalb in der geladenen Sortierung.
function contentOf({ customer, contacts = [], systems = [], scenarios = [], meta = {}, profile = null, duties = [], alarm = null, processes = [], processLinks = [] }) {
  const out = {
    customer: { name: customer ? customer.name : null, address: customer && customer.address ? customer.address : null },
    contacts: contacts.map((c) => pick(c, CONTACT_FIELDS)),
    systems: systems.map((s) => {
      const o = pick(s, SYSTEM_FIELDS);
      if (s.backup_interval_hours != null) o.backup_interval_hours = s.backup_interval_hours;
      return o;
    }),
    scenarios: scenarios.map((s) => pick(s, SCENARIO_FIELDS)),
    meta: pick(meta, META_FIELDS),
  };
  if (profile) out.profile = pick(profile, PROFILE_FIELDS);
  if (duties && duties.length) out.duties = duties.map((d) => pick(d, DUTY_FIELDS));
  const alarmPart = alarm ? alarmContent(alarm) : [];
  if (alarmPart.length) out.alarm = alarmPart;
  if (processes && processes.length) out.processes = processContent(processes, processLinks);
  return out;
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function contentHash(data) {
  return sha256(JSON.stringify(contentOf(data)));
}

// latest: jüngste Freigabe-Zeile (oder null); currentHash: contentHash() des aktuellen Stands;
// changesSince: Zahl der Protokolleinträge seit der Freigabe, die den Inhalt betreffen.
// Re-Audit R3 E-R1: `legacy` = jüngste Freigabe ist eine aus Migration 5 übernommene Alt-Freigabe
// (Stand zum Zeitpunkt der Umstellung, nie von jemandem geprüft). Sie zählt nicht als Freigabe fürs
// Portal und nicht als „Freigabe aktuell“ — ein Admin muss einmal echt freigeben.
function releaseStatus(latest, currentHash, changesSince = 0) {
  if (!latest) return { released: false, current: false, legacy: false, latest: null, changesSince: 0 };
  const current = latest.content_hash === currentHash;
  return {
    released: true,
    current,
    legacy: !!latest.legacy,
    // Stimmt der Inhalt wieder mit der Freigabe überein (Änderung zurückgenommen), zählt nichts.
    changesSince: current ? 0 : Math.max(1, changesSince),
    latest: releaseRow(latest),
  };
}

function releaseRow(r) {
  return {
    id: r.id,
    versionNo: r.version_no,
    versionLabel: r.version_label,
    approvedBy: r.approved_by,
    approvedOn: r.approved_on,
    note: r.note,
    releasedBy: r.released_by,
    releasedAt: r.released_at,
    sha256: r.snapshot_sha256,
    legacy: !!r.legacy,
  };
}

function nextVersionLabel(versionNo) {
  return `${versionNo}.0`;
}

// Hauptnummer eines Versions-Labels („3.2“ → 3, „v4“ → 4); unlesbare Labels zählen nicht.
function majorOf(label) {
  const m = /^\s*v?(\d{1,4})(?:[.-]\d+)*\s*$/i.exec(String(label == null ? "" : label));
  return m ? Number(m[1]) : 0;
}

// Re-Audit R3 E-R1: Die nächste Freigabe ist nie kleiner als eine vorhandene — weder als laufende
// Nummer noch als Hauptnummer des Labels (Alt-Freigabe „3.2“ mit version_no 1 → nächste „4.0“).
function nextVersionNo(rows = []) {
  let max = 0;
  for (const r of rows) max = Math.max(max, Number(r.version_no) || 0, majorOf(r.version_label));
  return max + 1;
}

module.exports = { contentOf, contentHash, releaseStatus, releaseRow, nextVersionLabel, nextVersionNo, majorOf, LEGACY_RELEASED_BY, sha256, CONTACT_FIELDS, SYSTEM_FIELDS, SCENARIO_FIELDS, META_FIELDS, PROFILE_FIELDS, DUTY_FIELDS };
