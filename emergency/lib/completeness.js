// Vollständigkeits-Prüfliste eines Notfallhandbuchs. Reine Funktion: nimmt die geladenen Daten
// eines Kunden und liefert die Prüfpunkte mit ok/nicht ok sowie den Prozentwert. Die Kriterien sind
// bewusst die Mindestanforderung, mit der eine Notfallkarte überhaupt brauchbar ist.
"use strict";

const { biaFindings } = require("./bia");
const { hasRecentExercise } = require("./exercises");

const REQUIRED_SCENARIOS = [
  { kind: "ransomware", label: "Szenario „Ransomware“ vorhanden" },
  { kind: "stromausfall", label: "Szenario „Stromausfall“ vorhanden" },
  { kind: "internetausfall", label: "Szenario „Internetausfall“ vorhanden" },
];

function isOnCallRole(role) {
  return /bereitschaft|notdienst|hotline/i.test(String(role || ""));
}

function hasText(value) {
  return String(value ?? "").trim().length > 0;
}

// valid_until ist ein Datum (YYYY-MM-DD) ohne Zeitzone. „In der Zukunft" heißt: der Tag ist noch
// nicht vorbei. Ausgewertet wird bewusst gegen UTC-Mitternacht des Folgetags, unabhängig von der
// Zeitzone des Servers: für Europa (UTC+1/+2) bleibt das Datum damit höchstens zwei Stunden in die
// Nacht hinein gültig, meldet aber nie zu früh „abgelaufen“ — und das Ergebnis ist überall gleich.
function validUntilInFuture(validUntil, now) {
  if (!hasText(validUntil)) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(validUntil).trim());
  if (!m) return false;
  const endOfDay = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return Number.isFinite(endOfDay) && endOfDay > now;
}

// `release` (optional, vom Server aus lib/releases.js releaseStatus()): { released, current }. Seit
// der Freigabe mit festgeschriebenem Versionsstand (E1) zählt nicht mehr, dass „Freigegeben durch“
// irgendwann eingetragen wurde, sondern dass die freigegebene Fassung dem aktuellen Stand entspricht.
// Ohne `release` (Aufrufer ohne Freigabe-Daten) gilt die alte Regel „Freigegeben durch gesetzt“.
// Tiefe-Runde emergency-tiefe (BSI 200-4): Geschäftsprozesse/BIA, Einstufung der Meldepflichten,
// Alarmierungskette und Übungen. Die Punkte erscheinen nur, wenn der Aufrufer die Daten mitgibt
// (`processes`, `profile`, `alarm`, `exercises` nicht undefined) — der Server tut das immer, ältere
// Aufrufer (Demo-Seed-Test, Migrationen) bekommen die bisherige Liste.
function computeCompleteness({ contacts = [], systems = [], scenarios = [], meta = null, release = null, processes, processLinks = [], profile, alarm, exercises } = {}, now = Date.now()) {
  const items = [];
  items.push({ key: "contacts_min", label: "Mindestens zwei Kontakte", ok: contacts.length >= 2 });
  items.push({ key: "contact_oncall", label: "Ein Kontakt mit Bereitschaft (Rolle enthält „Bereitschaft“)", ok: contacts.some((c) => isOnCallRole(c.role)) });
  items.push({
    key: "system_critical",
    label: "Mindestens ein kritisches System (hoch) mit Wiederanlaufschritten",
    ok: systems.some((s) => s.criticality === "hoch" && hasText(s.recovery_steps)),
  });
  for (const req of REQUIRED_SCENARIOS) {
    items.push({ key: `scenario_${req.kind}`, label: req.label, ok: scenarios.some((s) => s.kind === req.kind) });
  }
  items.push({ key: "valid_until", label: "Gültig bis liegt in der Zukunft", ok: validUntilInFuture(meta && meta.valid_until, now) });
  if (processes !== undefined) {
    const withMtpd = processes.filter((p) => p.mtpd_hours != null && processLinks.some((l) => l.process_id === p.id));
    items.push({ key: "bia_process", label: "Mindestens ein Geschäftsprozess mit MTPD und verknüpften Systemen", ok: withMtpd.length > 0 });
    const warnings = biaFindings({ processes, links: processLinks, systems }).filter((f) => f.severity === "warn");
    items.push({
      key: "bia_consistent",
      label: warnings.length ? `Wiederanlauf passt zu den Prozessen (${warnings.length} ${warnings.length === 1 ? "Widerspruch" : "Widersprüche"}: RTO/MTPD bzw. Sicherung/RPO)` : "Wiederanlauf passt zu den Prozessen (RTO ≤ MTPD, Sicherung ≤ RPO)",
      ok: withMtpd.length > 0 && warnings.length === 0,
    });
  }
  if (profile !== undefined) {
    items.push({ key: "duties_profile", label: "Meldepflichten eingestuft (NIS2, Datenschutz-Aufsicht, Versicherung)", ok: !!(profile && profile.nis2_class && profile.dpa_state) });
  }
  if (alarm !== undefined) {
    const notfall = (alarm || []).find((l) => l.level === "notfall");
    items.push({ key: "alarm_chain", label: "Alarmierungsstufen mit Alarmierungskette für den Notfall", ok: !!(notfall && notfall.defined && notfall.chain.length > 0) });
  }
  if (exercises !== undefined) {
    items.push({ key: "exercise_recent", label: "Übung in den letzten 12 Monaten durchgeführt", ok: hasRecentExercise(exercises, now) });
  }
  if (release) {
    // Re-Audit R3 E-R1: eine übernommene Alt-Freigabe (legacy) hat niemand geprüft — erst eine
    // echte Freigabe erfüllt den Punkt.
    items.push({
      key: "release_current",
      label: release.legacy
        ? "Handbuch einmal echt freigegeben (übernommene Fassung ist nicht geprüft)"
        : release.released ? "Freigegebene Fassung entspricht dem aktuellen Stand" : "Handbuch freigegeben",
      ok: !!(release.released && release.current && !release.legacy),
    });
  } else {
    items.push({ key: "approved_by", label: "Freigegeben durch ist gesetzt", ok: hasText(meta && meta.approved_by) });
  }

  const okCount = items.filter((i) => i.ok).length;
  const percent = Math.round((okCount / items.length) * 100);
  return { items, percent, complete: okCount === items.length };
}

module.exports = { computeCompleteness, isOnCallRole, validUntilInFuture, REQUIRED_SCENARIOS };
