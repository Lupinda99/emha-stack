// Vollständigkeits-Prüfliste eines Notfallhandbuchs. Reine Funktion: nimmt die geladenen Daten
// eines Kunden und liefert die Prüfpunkte mit ok/nicht ok sowie den Prozentwert. Die Kriterien sind
// bewusst die Mindestanforderung, mit der eine Notfallkarte überhaupt brauchbar ist.
"use strict";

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
function computeCompleteness({ contacts = [], systems = [], scenarios = [], meta = null, release = null } = {}, now = Date.now()) {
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
