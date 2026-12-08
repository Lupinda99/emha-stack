// Bereitschaftsplan und Eskalationsstufen für RMM-Alarme (RMM-Abgleich Nr. 24) — der reine Teil.
//
// Ein Plan hat Schichten (Person, Wochentage, Uhrzeit von–bis in Europe/Berlin; Ende ≤ Beginn heißt
// „über Mitternacht“, gleich heißt „24 Stunden ab Beginn“) und datierte Ausnahmen (Vertretung
// von–bis). Eine Ausnahme mit „vertritt“ ersetzt genau diese Person, solange sie laut Schicht Dienst
// hätte; ohne „vertritt“ hat während des Zeitraums nur die Vertretung Dienst. Hat niemand Dienst,
// gilt der feste Rückfall-Empfänger des Plans; fehlt auch der, ist der Plan unbesetzt.
//
// Alles hier ist ohne Datenbank und mit eingespeister Uhr (Parameter `at`/`now`) testbar
// (oncall.test.js). Gerechnet wird in Ortszeit: die Sommer-/Winterzeit-Umstellung verschiebt die
// UTC-Zeit einer Schicht, nicht ihre Uhrzeit an der Wand.
"use strict";
const sms = require("./sms");

const TZ = "Europe/Berlin";
const MAX_STAGES = 5;
const MAX_SHIFTS = 50;
const MAX_OVERRIDES = 100;
const STAGE_CHANNELS = ["email", "sms"];
const WEEKDAY_LABEL = { 1: "Mo", 2: "Di", 3: "Mi", 4: "Do", 5: "Fr", 6: "Sa", 7: "So" };
const EMAIL_RE = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[A-Za-z]{2,}$/;
const GROUP_RE = /^[A-Za-z0-9_.-]{1,80}$/;
const MIN = 60000;

// --- Zeit ---------------------------------------------------------------------------------------

const FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const WD = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// Ortszeit in Berlin: { weekday 1 (Mo) … 7 (So), minutes seit Mitternacht, y, mo, d, h, mi }.
function berlinParts(at) {
  const p = {};
  for (const x of FMT.formatToParts(new Date(at))) p[x.type] = x.value;
  const h = Number(p.hour) % 24, mi = Number(p.minute);
  return { weekday: WD[p.weekday], minutes: h * 60 + mi, y: Number(p.year), mo: Number(p.month), d: Number(p.day), h, mi };
}

// "HH:MM" → Minuten seit Mitternacht, sonst null.
function parseTime(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v == null ? "" : v).trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function formatTime(minutes) {
  const m = Number(minutes) || 0;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// Berliner Ortszeit "YYYY-MM-DDTHH:MM" (datetime-local) → Date. In der Lücke der Frühjahrs-
// umstellung (02:00–03:00 gibt es nicht) landet die Zeit eine Stunde später; in der doppelten Stunde
// im Herbst gilt die erste (Sommerzeit). null bei ungültiger Eingabe.
function berlinLocalToDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(v == null ? "" : v).trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(wall);
  if (check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) return null;
  const offsetAt = (t) => {
    const p = berlinParts(t);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - t;
  };
  // Zwei Kandidaten (Sommer- und Winterzeit); der frühere, der genau diese Wanduhrzeit ergibt.
  const cands = [wall - 2 * 3600000, wall - 3600000].filter((t) => offsetAt(t) + t === wall);
  // Keiner passt: Frühjahrslücke — mit der Winterzeit-Verschiebung gerechnet ergibt das 03:xx Sommerzeit.
  return new Date(cands.length ? cands[0] : wall - 3600000);
}

// Date → "YYYY-MM-DDTHH:MM" in Berliner Ortszeit (für <input type="datetime-local">).
function dateToBerlinLocal(at) {
  const p = berlinParts(at);
  const two = (n) => String(n).padStart(2, "0");
  return `${p.y}-${two(p.mo)}-${two(p.d)}T${two(p.h)}:${two(p.mi)}`;
}

// --- Wer hat Dienst? ----------------------------------------------------------------------------

function shiftActive(s, weekday, minutes) {
  const days = (s.weekdays || []).map(Number);
  const start = Number(s.start_minute), end = Number(s.end_minute);
  const prev = weekday === 1 ? 7 : weekday - 1;
  if (end > start) return days.includes(weekday) && minutes >= start && minutes < end;
  // Über Mitternacht (oder 24 Stunden bei end = start): Beginn am Schichttag, Ende am Folgetag.
  return (days.includes(weekday) && minutes >= start) || (days.includes(prev) && minutes < end);
}

const norm = (s) => String(s || "").trim().toLowerCase();
// Schlüssel einer Person im Plan (wie die Entdopplung unten): Name, Mail, Rufnummer.
const personKey = (p) => `${norm(p.person_name || p.name)}|${norm(p.email)}|${(p && p.phone) || ""}`;
const personOf = (x, source) => ({ name: x.person_name || x.name || "", email: x.email || "", phone: x.phone || "", source });

function fallbackOf(plan) {
  if (!plan || (!plan.fallback_email && !plan.fallback_phone)) return null;
  return { name: plan.fallback_name || "Rückfall-Empfänger", email: plan.fallback_email || "", phone: plan.fallback_phone || "", source: "fallback" };
}

// plan: { shifts: [...], overrides: [...], fallback_* }. Rückgabe:
//   { people: [{ name, email, phone, source: 'shift'|'override'|'fallback' }], fallback: bool, nobody: bool }
// nobody = niemand im Dienst UND kein Rückfall-Empfänger.
//
// exclude(person) → true: die Person zählt als nicht verfügbar (beschränktes Konto, Auftrag A3). Sie fällt aus
// der Besetzung, bleibt aber in `skipped` (Protokoll, Meldung); bleibt niemand, gilt der Rückfall-Empfänger
// (sofern er selbst nicht ausgeschlossen ist), sonst „niemand“ — derselbe Weg wie bei leerer Schicht.
function onDutyAt(plan, at, parts = null, { exclude = null } = {}) {
  const t = new Date(at);
  const { weekday, minutes } = parts || berlinParts(t);
  let people = (plan.shifts || []).filter((s) => shiftActive(s, weekday, minutes)).map((s) => personOf(s, "shift"));
  const ovs = (plan.overrides || []).filter((o) => new Date(o.starts_at) <= t && t < new Date(o.ends_at));
  if (ovs.length) {
    const whole = ovs.filter((o) => !norm(o.replaces_name));
    if (whole.length) {
      people = whole.map((o) => personOf(o, "override"));
    } else {
      const out = [];
      for (const p of people) {
        const subs = ovs.filter((o) => norm(o.replaces_name) === norm(p.name));
        if (subs.length) out.push(...subs.map((o) => personOf(o, "override")));
        else out.push(p);
      }
      people = out;
    }
  }
  const seen = new Set();
  people = people.filter((p) => {
    const k = personKey(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const skipped = [];
  if (exclude) {
    const kept = [];
    for (const p of people) (exclude(p) ? skipped : kept).push(p);
    people = kept;
  }
  if (people.length) return { people, fallback: false, nobody: false, skipped };
  const fb = fallbackOf(plan);
  if (fb && exclude && exclude(fb)) { skipped.push(fb); return { people: [], fallback: false, nobody: true, skipped }; }
  return fb ? { people: [fb], fallback: true, nobody: false, skipped } : { people: [], fallback: false, nobody: true, skipped };
}

// Empfänger einer Stufe „wer gerade Dienst hat“ für einen Kanal. Wer im Dienst keine Adresse bzw.
// Nummer für den Kanal hat, fällt weg; bleibt niemand, gilt der Rückfall-Empfänger (sofern er eine
// passende Angabe hat). Rückgabe: { recipients: [..], label, fallback, nobody, skipped: [Person…] }
// (skipped: wegen exclude übersprungene Personen, siehe onDutyAt).
function recipientsFor(plan, channel, at, { exclude = null } = {}) {
  const key = channel === "sms" ? "phone" : "email";
  const duty = onDutyAt(plan, at, null, { exclude });
  const skipped = duty.skipped || [];
  let people = duty.people.filter((p) => p[key]);
  let fallback = duty.fallback;
  if (!people.length && !duty.fallback) {
    const fb = fallbackOf(plan);
    if (fb && fb[key] && !(exclude && exclude(fb))) { people = [fb]; fallback = true; }
  }
  if (!people.length) return { recipients: [], label: "", fallback: false, nobody: true, skipped };
  return {
    recipients: [...new Set(people.map((p) => p[key]))],
    label: people.map((p) => p.name || (key === "phone" ? sms.maskPhone(p.phone) : p.email)).join(", "),
    fallback, nobody: false, skipped,
  };
}

// Vorschau: Abschnitte gleicher Besetzung ab `from` für `days` Tage, minutengenau.
// [{ from, to, names: [...], fallback, nobody }]
function preview(plan, from, days = 7) {
  const start = Math.floor(new Date(from).getTime() / MIN) * MIN;
  const end = start + days * 24 * 60 * MIN;
  const out = [];
  let cur = null;
  // Der Abstand Berlin–UTC ändert sich nur zur vollen Stunde: einmal je Stunde ermitteln statt je Minute.
  let hourKey = null, offset = 0;
  for (let t = start; t < end; t += MIN) {
    const hk = Math.floor(t / 3600000);
    if (hk !== hourKey) {
      hourKey = hk;
      const p = berlinParts(t);
      offset = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(t / MIN) * MIN;
    }
    const local = new Date(t + offset);
    const d = onDutyAt(plan, t, { weekday: local.getUTCDay() === 0 ? 7 : local.getUTCDay(), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() });
    const names = d.people.map((p) => p.name);
    const key = `${d.fallback}|${d.nobody}|${names.join("\u0001")}`;
    if (cur && cur.key === key) { cur.to = t + MIN; continue; }
    cur = { key, from: t, to: t + MIN, names, fallback: d.fallback, nobody: d.nobody };
    out.push(cur);
  }
  return out.map((s) => ({ from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString(), names: s.names, fallback: s.fallback, nobody: s.nobody }));
}

// --- Validierung (Bauregel 16: eigener, ablehnender Schritt vor dem Speichern) -----------------

function cleanContact(b, what) {
  const name = String(b.name || "").trim().slice(0, 120);
  const email = String(b.email || "").trim();
  const phoneRaw = String(b.phone || "").trim();
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) return { error: `${what}: E-Mail-Adresse ungültig.` };
  let phone = "";
  if (phoneRaw) {
    phone = sms.normalizePhone(phoneRaw);
    if (!phone) return { error: `${what}: Rufnummer im internationalen Format, z. B. +491701234567.` };
  }
  return { value: { name, email, phone } };
}

function cleanPlan(body, { now = new Date() } = {}) {
  const b = body || {};
  const name = String(b.name || "").trim().slice(0, 120);
  if (!name) return { error: "Name des Plans fehlt." };
  const fb = cleanContact({ name: b.fallbackName, email: b.fallbackEmail, phone: b.fallbackPhone }, "Rückfall-Empfänger");
  if (fb.error) return fb;
  const shiftsIn = Array.isArray(b.shifts) ? b.shifts : [];
  const overridesIn = Array.isArray(b.overrides) ? b.overrides : [];
  if (shiftsIn.length > MAX_SHIFTS) return { error: `Höchstens ${MAX_SHIFTS} Schichten.` };
  if (overridesIn.length > MAX_OVERRIDES) return { error: `Höchstens ${MAX_OVERRIDES} Ausnahmen.` };
  const shifts = [];
  for (const [i, s] of shiftsIn.entries()) {
    const what = `Schicht ${i + 1}`;
    const c = cleanContact(s || {}, what);
    if (c.error) return c;
    if (!c.value.name) return { error: `${what}: Name fehlt.` };
    if (!c.value.email && !c.value.phone) return { error: `${what}: E-Mail-Adresse oder Rufnummer fehlt.` };
    const days = [...new Set((Array.isArray(s.weekdays) ? s.weekdays : []).map(Number))].sort((x, y) => x - y);
    if (!days.length) return { error: `${what}: mindestens ein Wochentag.` };
    if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return { error: `${what}: Wochentag ungültig.` };
    const start = parseTime(s.start), end = parseTime(s.end);
    if (start === null || end === null) return { error: `${what}: Uhrzeit von–bis im Format HH:MM.` };
    shifts.push({ person_name: c.value.name, email: c.value.email, phone: c.value.phone, weekdays: days, start_minute: start, end_minute: end });
  }
  const overrides = [];
  for (const [i, o] of overridesIn.entries()) {
    const what = `Ausnahme ${i + 1}`;
    const c = cleanContact(o || {}, what);
    if (c.error) return c;
    if (!c.value.name) return { error: `${what}: Name der Vertretung fehlt.` };
    if (!c.value.email && !c.value.phone) return { error: `${what}: E-Mail-Adresse oder Rufnummer fehlt.` };
    const from = berlinLocalToDate(o.from), to = berlinLocalToDate(o.to);
    if (!from || !to) return { error: `${what}: Zeitraum von–bis fehlt oder ist ungültig.` };
    if (to <= from) return { error: `${what}: Ende muss nach dem Beginn liegen.` };
    if (to - from > 366 * 24 * 60 * MIN) return { error: `${what}: höchstens ein Jahr.` };
    if (to < new Date(now.getTime() - 366 * 24 * 60 * MIN)) return { error: `${what}: liegt mehr als ein Jahr zurück.` };
    overrides.push({
      person_name: c.value.name, email: c.value.email, phone: c.value.phone,
      replaces_name: String(o.replacesName || "").trim().slice(0, 120), starts_at: from, ends_at: to,
      note: String(o.note || "").trim().slice(0, 300),
    });
  }
  if (!shifts.length && !overrides.length && !fb.value.email && !fb.value.phone) {
    return { error: "Der Plan braucht mindestens eine Schicht, eine Ausnahme oder einen Rückfall-Empfänger." };
  }
  return {
    value: {
      name, fallback_name: fb.value.name, fallback_email: fb.value.email, fallback_phone: fb.value.phone, shifts, overrides,
    },
  };
}

// Stufen einer Regel. Stufe 1 geht sofort; jede weitere X Minuten (1–1440) nach der vorherigen,
// solange niemand bestätigt. Rückgabe { value: [...] } oder { error }. planIds: vorhandene Pläne
// (wird nicht übergeben, prüft die Route die Existenz selbst).
function cleanStages(list, { planIds = null } = {}) {
  if (list === undefined || list === null) return { value: null };
  if (!Array.isArray(list)) return { error: "Eskalationsstufen: Liste erwartet." };
  if (list.length > MAX_STAGES) return { error: `Höchstens ${MAX_STAGES} Eskalationsstufen.` };
  const out = [];
  for (const [i, raw] of list.entries()) {
    const s = raw || {};
    const no = i + 1;
    const what = `Stufe ${no}`;
    let delay = 0;
    if (no > 1) {
      delay = Number(s.delayMinutes);
      if (!Number.isInteger(delay) || delay < 1 || delay > 1440) return { error: `${what}: Wartezeit 1 bis 1440 Minuten.` };
    }
    if (!STAGE_CHANNELS.includes(s.channel)) return { error: `${what}: Kanal E-Mail oder SMS wählen.` };
    if (s.target === "oncall") {
      const planId = Number(s.planId);
      if (!Number.isInteger(planId) || planId < 1) return { error: `${what}: Bereitschaftsplan wählen.` };
      if (planIds && !planIds.includes(planId)) return { error: `${what}: Bereitschaftsplan nicht gefunden.` };
      out.push({ stage_no: no, delay_minutes: delay, channel: s.channel, target: "oncall", recipients: "", plan_id: planId });
    } else if (s.target === "fixed") {
      let recipients;
      if (s.channel === "sms") {
        const parsed = sms.parsePhones(s.recipients);
        if (parsed.error) return { error: `${what}: ${parsed.error}` };
        recipients = parsed.numbers.join(", ");
      } else {
        const tokens = String(s.recipients || "").split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
        if (!tokens.length) return { error: `${what}: Empfänger fehlen.` };
        if (tokens.length > 20) return { error: `${what}: höchstens 20 Empfänger.` };
        for (const t of tokens) {
          if (t.includes("@") ? !EMAIL_RE.test(t) : !GROUP_RE.test(t)) return { error: `${what}: ungültiger Empfänger ${t.slice(0, 60)}.` };
        }
        recipients = tokens.join(", ");
      }
      out.push({ stage_no: no, delay_minutes: delay, channel: s.channel, target: "fixed", recipients, plan_id: null });
    } else {
      return { error: `${what}: Empfänger fehlen (feste Empfänger oder Bereitschaftsplan).` };
    }
  }
  return { value: out };
}

// --- Kette: welche Stufe ist jetzt fällig? -------------------------------------------------------

const MAX_STAGE_ATTEMPTS = 3;

// Planmäßiger Zeitpunkt jeder Stufe ab dem Öffnen des Alarms (Wartezeiten aufsummiert) — für die Vorschau.
// Die Kette selbst rechnet in nextDueStage ab dem tatsächlichen Versand der vorigen Stufe.
function stageTimes(stages, openedAt) {
  let t = new Date(openedAt).getTime();
  return [...stages].sort((a, b) => a.stage_no - b.stage_no).map((s) => {
    t += (s.stage_no === 1 ? 0 : Number(s.delay_minutes)) * MIN;
    return { stage: s, dueAt: t };
  });
}

// Nächste fällige Stufe für (Regel, Alarm) oder null. fires: bisherige Auslösungen (kind 'stage')
// dieser Kombination mit { stage_no, status, attempts }. Höchstens EINE Stufe je Aufruf und immer
// der Reihe nach: nach einer Pause (Wartung, Notaus) kommen überfällige Stufen eine je Takt.
// Rückgabe { stage, retry } — retry = fehlgeschlagene Zustellung erneut versuchen.
function nextDueStage(stages, alert, fires, now = new Date()) {
  if (!stages || !stages.length) return null;
  const byNo = new Map((fires || []).map((f) => [Number(f.stage_no), f]));
  // Wartezeit ab dem TATSÄCHLICHEN Abschluss der vorigen Stufe, nicht ab dem Öffnen: nach einer Pause
  // (Wartung, Notaus, Ausfall) oder wenn Stufen an eine Regel mit alten offenen Alarmen gehängt werden,
  // liefen sonst alle Stufen im Minutentakt durch. Ohne Zeitstempel an der Auslösung gilt der Plan.
  let prev = new Date(alert.opened_at).getTime();
  for (const stage of [...stages].sort((a, b) => a.stage_no - b.stage_no)) {
    const dueAt = prev + (stage.stage_no === 1 ? 0 : Number(stage.delay_minutes)) * MIN;
    const f = byNo.get(stage.stage_no);
    if (f) {
      if (f.status === "failed" && Number(f.attempts) < MAX_STAGE_ATTEMPTS) return now.getTime() >= dueAt ? { stage, retry: true, fireId: f.id, dueAt } : null;
      const at = f.updated_at ? new Date(f.updated_at).getTime() : NaN;
      prev = Number.isFinite(at) ? Math.max(at, dueAt) : dueAt;
      continue;
    }
    return now.getTime() >= dueAt ? { stage, retry: false, dueAt } : null;
  }
  return null;
}

module.exports = {
  TZ, MAX_STAGES, MAX_STAGE_ATTEMPTS, STAGE_CHANNELS, WEEKDAY_LABEL,
  berlinParts, parseTime, formatTime, berlinLocalToDate, dateToBerlinLocal,
  shiftActive, personKey, onDutyAt, recipientsFor, preview, fallbackOf,
  cleanPlan, cleanStages, stageTimes, nextDueStage,
};
