// health-score.js — Gesundheitsscore je Gerät und Kunde (Paket D1, 2026-10-01), wie NinjaOne
// „Device Health": ein Wert 0–100 je Gerät mit Begründung („−20 Patches offen > 30 Tage"), daraus der
// Kundendurchschnitt, Stufe als Wort und Zeichen, Trend und Unterschreitung der Schwelle 60.
//
// REIN: keine Datenbank, keine Uhr außer dem übergebenen `now`, keine node_modules — die Eingaben
// sammelt lib/health-score-store.js (Abfragen, Tagesjob), getestet in health-score.test.js.
//
// Eingabe je Gerät (alles optional; was fehlt, zählt nicht):
//   lastSeenAt        ISO-Zeit des letzten Lebenszeichens (null = nie gemeldet)
//   inMaintenance     Gerät steht im Wartungsfenster → Erreichbarkeit zählt nicht
//   offlineShare7d    Anteil 0–1 der letzten 7 Tage ohne Messwerte (null = keine Aussage)
//   patches           { highOver30, highOver7, failed } — Anzahl kritischer/wichtiger Updates, die
//                     länger als 30 bzw. 7 Tage ausstehen (highOver7 schließt highOver30 ein), und
//                     fehlgeschlagene Updates
//   av                { status, threatsOpen, sigAgeDays } — status wie av.evaluate (ok, none, rtp_off,
//                     outdated, unknown, off)
//   backup            { jobs, failed, staleDays } — überwachte Sicherungsaufträge, davon zuletzt
//                     fehlgeschlagen, längste Zeit ohne Erfolg in Tagen
//   systemDisk        { drive, freePercent }
//   alerts            { high, medium } — offene Alarme (kritisch/Fehler bzw. Warnung)
//   pendingRebootDays seit wann ein Neustart aussteht (Tage)
//   warrantyExpired   Garantie abgelaufen (nur Hinweis, kein Abzug)
//   grundschutz       { forbidden: [Namen], requiredMissing: [Muster], encryptionMissing } — Abweichungen
//                     der Soll-Vorgaben (Paket G2, lib/compliance.js scoreInput; null = keine)
"use strict";

const WEIGHTS = Object.freeze({
  offline: 30, // offline länger als 24 Stunden
  offlineShare: 10, // in den letzten 7 Tagen mehr als 20 % offline
  patchesOld: 20, // kritische/wichtige Updates länger als 30 Tage ausstehend
  patchesAging: 10, // … länger als 7 Tage
  patchesFailed: 10, // fehlgeschlagene Updates
  avMissing: 20, // kein wirksamer Virenschutz oder Echtzeitschutz aus
  avThreat: 25, // offener Fund
  avSignatures: 10, // Signaturen älter als 7 Tage
  backupFailed: 20, // letzter Lauf fehlgeschlagen
  backupStale: 15, // länger als 3 Tage kein Erfolg
  diskCritical: 15, // Systemlaufwerk unter 10 % frei
  diskLow: 5, // … unter 20 % frei
  alertHigh: 15, // je offener Alarm Schwere hoch (kritisch, Fehler)
  alertMedium: 5, // je offener Alarm Schwere mittel (Warnung)
  alertsMax: 25, // Alarme zusammen höchstens
  rebootPending: 5, // Neustart länger als 14 Tage ausstehend
  // Grundschutz (Paket G2): je Gerät einmal, nicht je Programm.
  forbiddenSoftware: 15, // verbotene Software installiert
  requiredSoftware: 10, // Pflicht-Software fehlt
  diskEncryption: 10, // Systemlaufwerk nicht verschlüsselt
});

const LIMITS = Object.freeze({
  offlineHours: 24, offlineShare: 0.2, patchOldDays: 30, patchAgingDays: 7, signatureDays: 7,
  backupStaleDays: 3, diskCriticalPercent: 10, diskLowPercent: 20, rebootDays: 14,
});

// Schwelle für „kritisch" — Ereignis device.health_dropped und der Attention-Eintrag des Kunden.
const THRESHOLD = 60;

// Stufen als Wort UND Zeichen (Status nie nur als Farbe); st/badge sind die zentralen Klassen.
const LEVELS = Object.freeze([
  Object.freeze({ key: "gut", min: 85, word: "gut", sign: "✓", st: "st-ok", badge: "badge-ok" }),
  Object.freeze({ key: "beobachten", min: THRESHOLD, word: "beobachten", sign: "!", st: "st-warn", badge: "badge-warn" }),
  Object.freeze({ key: "kritisch", min: 0, word: "kritisch", sign: "✕", st: "st-crit", badge: "badge-danger" }),
]);

function levelOf(score) {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) return null;
  const n = Number(score);
  return LEVELS.find((l) => n >= l.min) || LEVELS[LEVELS.length - 1];
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const count = (v) => Math.max(0, Math.floor(num(v) || 0));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function ageText(hours) {
  if (hours < 48) return `${Math.round(hours)} Stunden`;
  return `${Math.floor(hours / 24)} Tagen`;
}

function computeScore(input = {}, { now = Date.now() } = {}) {
  const x = input || {};
  const reasons = [];
  const hints = [];
  const take = (key, pts, text) => reasons.push({ key, points: pts, text });

  // Erreichbarkeit — im Wartungsfenster ist „aus" gewollt.
  if (!x.inMaintenance) {
    const seen = x.lastSeenAt ? Date.parse(x.lastSeenAt) : NaN;
    const hours = Number.isFinite(seen) ? (now - seen) / 3600000 : Infinity;
    if (hours > LIMITS.offlineHours) {
      take("offline", WEIGHTS.offline, Number.isFinite(hours) ? `Offline seit ${ageText(hours)}` : "Hat sich noch nie gemeldet");
    }
    const share = num(x.offlineShare7d);
    if (share !== null && share > LIMITS.offlineShare) {
      take("offlineShare", WEIGHTS.offlineShare, `In den letzten 7 Tagen zu ${Math.round(share * 100)} % offline`);
    }
  }

  // Windows-Updates
  const p = x.patches || {};
  const old = count(p.highOver30);
  const aging = Math.max(old, count(p.highOver7));
  if (old > 0) take("patchesOld", WEIGHTS.patchesOld, `${plural(old, "Patch", "Patches")} offen > ${LIMITS.patchOldDays} Tage (kritisch/wichtig)`);
  else if (aging > 0) take("patchesAging", WEIGHTS.patchesAging, `${plural(aging, "Patch", "Patches")} offen > ${LIMITS.patchAgingDays} Tage (kritisch/wichtig)`);
  const failed = count(p.failed);
  if (failed > 0) take("patchesFailed", WEIGHTS.patchesFailed, `${plural(failed, "Patch", "Patches")} fehlgeschlagen`);

  // Virenschutz — „aus" (Überwachung abgeschaltet) und „noch kein Ergebnis" sind keine Aussage.
  const av = x.av || null;
  if (av) {
    if (av.status === "none") take("avMissing", WEIGHTS.avMissing, "Kein wirksamer Virenschutz");
    else if (av.status === "rtp_off") take("avMissing", WEIGHTS.avMissing, "Echtzeitschutz des Virenschutzes aus");
    const threats = count(av.threatsOpen);
    if (threats > 0) take("avThreat", WEIGHTS.avThreat, `${plural(threats, "Fund", "Funde")} des Virenschutzes offen`);
    const sig = num(av.sigAgeDays);
    if (sig !== null ? sig > LIMITS.signatureDays : av.status === "outdated") {
      take("avSignatures", WEIGHTS.avSignatures, sig !== null ? `Virenschutz-Signaturen ${Math.floor(sig)} Tage alt` : "Virenschutz-Signaturen veraltet");
    }
  }

  // Datensicherung — nur, wenn es einen überwachten Auftrag gibt.
  const b = x.backup || {};
  if (count(b.jobs) > 0) {
    const bf = count(b.failed);
    if (bf > 0) take("backupFailed", WEIGHTS.backupFailed, bf === 1 ? "Letzte Datensicherung fehlgeschlagen" : `Letzte Datensicherung bei ${bf} Aufträgen fehlgeschlagen`);
    const stale = num(b.staleDays);
    if (stale !== null && stale > LIMITS.backupStaleDays) {
      take("backupStale", WEIGHTS.backupStale, `Seit ${Math.floor(stale)} Tagen keine erfolgreiche Datensicherung`);
    }
  }

  // Speicher
  const disk = x.systemDisk || null;
  const free = disk ? num(disk.freePercent) : null;
  if (free !== null && free < LIMITS.diskLowPercent) {
    const text = `Systemlaufwerk ${disk.drive || ""} nur noch ${Math.floor(free)} % frei`.replace(/\s+/g, " ");
    if (free < LIMITS.diskCriticalPercent) take("diskCritical", WEIGHTS.diskCritical, text);
    else take("diskLow", WEIGHTS.diskLow, text);
  }

  // Alarme — je Alarm, zusammen gedeckelt.
  const al = x.alerts || {};
  const high = count(al.high);
  const medium = count(al.medium);
  if (high + medium > 0) {
    const pts = Math.min(WEIGHTS.alertsMax, high * WEIGHTS.alertHigh + medium * WEIGHTS.alertMedium);
    const parts = [high ? `${high} hoch` : "", medium ? `${medium} mittel` : ""].filter(Boolean).join(", ");
    take("alerts", pts, `${plural(high + medium, "offener Alarm", "offene Alarme")} (${parts})`);
  }

  // Grundschutz (Paket G2): nur die Abweichungen, die direkt Angriffsfläche sind — einmal je Gerät.
  const g = x.grundschutz || null;
  if (g) {
    const names = (list) => {
      const l = (Array.isArray(list) ? list : []).map((v) => String(v).slice(0, 80)).filter(Boolean);
      const rest = l.length - 3;
      return `${l.slice(0, 3).join(", ")}${rest > 0 ? ` und ${rest} ${rest === 1 ? "weiteres" : "weitere"}` : ""}`;
    };
    if (Array.isArray(g.forbidden) && g.forbidden.length) take("forbiddenSoftware", WEIGHTS.forbiddenSoftware, `Verbotene Software: ${names(g.forbidden)}`);
    if (Array.isArray(g.requiredMissing) && g.requiredMissing.length) take("requiredSoftware", WEIGHTS.requiredSoftware, `Pflicht-Software fehlt: ${names(g.requiredMissing)}`);
    if (g.encryptionMissing === true) take("diskEncryption", WEIGHTS.diskEncryption, "Systemlaufwerk nicht verschlüsselt (BitLocker)");
  }

  // Neustart
  const reboot = num(x.pendingRebootDays);
  if (reboot !== null && reboot > LIMITS.rebootDays) take("rebootPending", WEIGHTS.rebootPending, `Neustart seit ${Math.floor(reboot)} Tagen ausstehend`);

  if (x.warrantyExpired) hints.push({ key: "warranty", text: "Garantie abgelaufen (kein Abzug)" });

  reasons.sort((a, b2) => b2.points - a.points);
  const total = reasons.reduce((n, r) => n + r.points, 0);
  const score = Math.max(0, 100 - total);
  const level = levelOf(score);
  return { score, level: level.key, word: level.word, sign: level.sign, reasons, hints };
}

function mainReason(reasons) {
  const list = Array.isArray(reasons) ? reasons.filter((r) => r && r.points > 0) : [];
  if (!list.length) return null;
  return list.reduce((best, r) => (r.points > best.points ? r : best), list[0]);
}

// Kundenwert: Mittel der übergebenen Gerätewerte (aktive, nicht ausgenommene Geräte — die Auswahl
// trifft der Aufrufer). Ohne Gerät kein Wert.
function customerScore(scores) {
  const list = (Array.isArray(scores) ? scores : []).map(num).filter((n) => n !== null);
  if (!list.length) return null;
  const score = Math.round(list.reduce((a, b) => a + b, 0) / list.length);
  const counts = { gut: 0, beobachten: 0, kritisch: 0 };
  for (const s of list) counts[levelOf(s).key] += 1;
  return { score, devices: list.length, counts, level: levelOf(score).key };
}

// Trend gegenüber einem früheren Wert, als Zeichen UND Wort.
function trendOf(current, previous) {
  const c = num(current);
  const p = num(previous);
  if (c === null || p === null) return null;
  const delta = Math.round(c - p);
  if (delta >= 1) return { dir: "up", delta, sign: "▲", word: "besser" };
  if (delta <= -1) return { dir: "down", delta, sign: "▼", word: "schlechter" };
  return { dir: "flat", delta: 0, sign: "–", word: "unverändert" };
}

// Ein Gerät fällt unter die Schwelle — einmal je Unterschreitung. Ohne Vortageswert kein Ereignis
// (erster Lauf, neues Gerät: kein Ereignisschwall).
function droppedBelow(previous, current) {
  const p = num(previous);
  const c = num(current);
  return p !== null && c !== null && p >= THRESHOLD && c < THRESHOLD;
}

// Systemlaufwerk aus den Messwerten [{ drive, freeGb, totalGb }]: C:, sonst /, sonst das erste gültige.
function systemDisk(disks) {
  const valid = (Array.isArray(disks) ? disks : [])
    .filter((d) => d && Number(d.totalGb) > 0 && Number.isFinite(Number(d.freeGb)))
    .map((d) => ({ drive: String(d.drive || ""), freePercent: Math.round((Number(d.freeGb) / Number(d.totalGb)) * 1000) / 10 }));
  if (!valid.length) return null;
  return valid.find((d) => /^c:?\\?$/i.test(d.drive)) || valid.find((d) => d.drive === "/") || valid[0];
}

// --- Tage in deutscher Ortszeit -------------------------------------------------------------------
const BERLIN = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function berlinParts(now) {
  const parts = Object.fromEntries(BERLIN.formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return parts;
}
function berlinDay(now = Date.now()) {
  const p = berlinParts(now);
  return `${p.year}-${p.month}-${p.day}`;
}
function berlinMinutes(now = Date.now()) {
  const p = berlinParts(now);
  return Number(p.hour) * 60 + Number(p.minute);
}
// "YYYY-MM-DD" ± n Tage (Kalenderrechnung, unabhängig von der Uhrzeit).
function addDays(day, n) {
  const d = new Date(`${String(day).slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Verlauf für die Mini-Linie: genau `days` Tage bis einschließlich `today`, fehlende Tage als null.
function historySeries(rows, { today, days = 30 } = {}) {
  const by = new Map((Array.isArray(rows) ? rows : []).map((r) => [String(r.day).slice(0, 10), num(r.score)]));
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = addDays(today, -i);
    out.push({ day, score: by.has(day) ? by.get(day) : null });
  }
  return out;
}

module.exports = {
  WEIGHTS, LIMITS, LEVELS, THRESHOLD,
  computeScore, levelOf, mainReason, customerScore, trendOf, droppedBelow, systemDisk,
  berlinDay, berlinMinutes, addDays, historySeries,
};
