// Wochenserien für den Wartungsmodus (Paket G1 „Wartung-Delta“, Migration 066).
//
// Der Wartungsmodus bleibt EINER (lib/maintenance.js, Tabelle rmm_maintenance): ob ein Gerät in Wartung
// steht, entscheiden weiter ACTIVE_SQL und DEVICE_IN_MAINTENANCE_SQL über konkrete Zeilen mit
// starts_at/ends_at. Eine Serie ist nur eine zusätzliche Zeile mit `recurrence` (selbst kein Fenster) und
// die Quelle, aus der dieser Minutenjob die konkreten Zeilen der nächsten sieben Tage anlegt.
//
// Oben der reine Teil (Eingabe prüfen, Termine ausrechnen, Klartext — ohne Datenbank und ohne Uhr außer dem
// übergebenen `now`), darunter die Datenbankseite (Serie anlegen, Zeilen materialisieren, beenden, löschen,
// ändern, Minutentakt mit Ereignissen). Getestet in maintenance-series.test.js und
// maintenance-series-db.test.js.
//
// Zeit: Wochentage und Uhrzeiten gelten in Europe/Berlin (wie die Job-Zeitpläne, job-schedule.js — dieselben
// Berliner Helfer, dieselbe Umstellungs-Regel). Wochentage zählen ISO: 1 = Montag … 7 = Sonntag.
//   - Sommerzeit-Beginn: eine Startzeit, die es an diesem Tag nicht gibt (02:xx), rückt hinter die
//     Umstellung (02:00 wird 03:00 MESZ). Die Dauer bleibt: 3 Stunden sind 3 Stunden, das Ende folgt.
//   - Sommerzeit-Ende: die doppelte Stunde gilt beim zweiten Durchgang (02:00 MEZ). Je Kalendertag entsteht
//     höchstens ein Termin.
"use strict";

const crypto = require("crypto");
const schedule = require("../rmm/job-schedule");
const maintenance = require("./maintenance");

const TZ = "Europe/Berlin";
const HORIZON_DAYS = 7;
const MIN_DURATION_MIN = 5;
const MAX_DURATION_MIN = 24 * 60;
const DAY_MS = 86400000;
// Obergrenze der Tage, die nextOccurrences durchläuft (Schutz vor absurden Zeiträumen).
const MAX_SCAN_DAYS = 4000;
const WEEKDAY_SHORT = ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

// Heutiger Kalendertag in Berlin als "JJJJ-MM-TT".
function berlinToday(now = new Date()) {
  const p = schedule.partsIn(now, TZ);
  return dayKey(p.year, p.month, p.day);
}

function isRealDate(text) {
  const m = DATE_RE.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d, 12));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

// ISO-Wochentag (1 Montag … 7 Sonntag) eines Kalendertags — unabhängig von Uhrzeit und Zeitzone.
function isoWeekday(y, m, d) {
  const js = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay(); // 0 = Sonntag
  return js === 0 ? 7 : js;
}

// --- Eingabe prüfen -------------------------------------------------------------------------------

// input: { weekdays, startTime, durationMin, tz?, until? } — die Schreibweise der Oberfläche; die
// gespeicherte Form (start_time, duration_min) wird ebenfalls angenommen, damit der Minutenjob eine
// gespeicherte Serie vor dem Rechnen noch einmal prüfen kann.
// Rückgabe { error } oder { value: { weekdays, start_time, duration_min, tz, until } } (die gespeicherte Form).
function validateRecurrence(input, { now = new Date() } = {}) {
  const b = input && typeof input === "object" && !Array.isArray(input) ? input : null;
  if (!b) return { error: "Wiederholung fehlt." };

  if (!Array.isArray(b.weekdays) || !b.weekdays.length) return { error: "Mindestens ein Wochentag (1 = Montag bis 7 = Sonntag)." };
  const days = [];
  for (const d of b.weekdays) {
    const n = typeof d === "number" ? d : typeof d === "string" && /^[1-7]$/.test(d) ? Number(d) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 7) return { error: "Wochentage: 1 (Montag) bis 7 (Sonntag)." };
    if (!days.includes(n)) days.push(n);
  }
  days.sort((x, y) => x - y);

  const startTime = String(b.startTime ?? b.start_time ?? "");
  if (!TIME_RE.test(startTime)) return { error: "Startzeit als HH:MM (z. B. 02:00)." };

  const rawDuration = b.durationMin ?? b.duration_min;
  const durationMin = typeof rawDuration === "number" ? rawDuration : typeof rawDuration === "string" && /^\d+$/.test(rawDuration) ? Number(rawDuration) : NaN;
  if (!Number.isInteger(durationMin) || durationMin < MIN_DURATION_MIN || durationMin > MAX_DURATION_MIN) {
    return { error: `Dauer je Fenster: ${MIN_DURATION_MIN} Minuten bis 24 Stunden.` };
  }
  // Eine Serie, die jeden Tag rund um die Uhr läuft, ist keine Wartung, sondern abgeschaltete Überwachung.
  if (days.length * durationMin >= 7 * MAX_DURATION_MIN) {
    return { error: "Die Serie deckt die ganze Woche ab — das wäre Dauerwartung. Bitte die Dauer oder die Tage verkleinern." };
  }

  const tz = b.tz == null || b.tz === "" ? TZ : String(b.tz);
  if (tz !== TZ) return { error: `Zeitzone: nur ${TZ}.` };

  let until = null;
  if (b.until != null && b.until !== "") {
    if (typeof b.until !== "string" || !isRealDate(b.until)) return { error: "Enddatum als JJJJ-MM-TT." };
    if (b.until < berlinToday(now)) return { error: "Das Enddatum liegt in der Vergangenheit." };
    until = b.until;
  }
  return { value: { weekdays: days, start_time: startTime, duration_min: durationMin, tz, until } };
}

// --- Termine ausrechnen ---------------------------------------------------------------------------

// Konkrete Termine einer Serie, die sich mit dem Zeitraum [from, to) überlappen: begonnen vor `to`, nicht
// vor `from` zu Ende. Ein Termin, der gerade läuft, gehört dazu. Aufsteigend, je Kalendertag höchstens einer.
// recurrence: gespeicherte Form (siehe validateRecurrence). opts.notBefore: nichts, was vorher begann.
// Rückgabe [{ startsAt: Date, endsAt: Date, day: "JJJJ-MM-TT" }] (day = Kalendertag des Beginns in Berlin).
function nextOccurrences(recurrence, from, to, { notBefore = null } = {}) {
  const r = recurrence && typeof recurrence === "object" ? recurrence : null;
  if (!r || !Array.isArray(r.weekdays) || !r.weekdays.length || !TIME_RE.test(String(r.start_time || ""))) return [];
  const duration = Number(r.duration_min);
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const tz = r.tz || TZ;
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];
  const notBeforeMs = notBefore ? new Date(notBefore).getTime() : -Infinity;
  const [hh, mm] = r.start_time.split(":").map(Number);

  // Kalendertage in Ortszeit, vom Tag vor `from` (ein Fenster, das gestern begann, kann noch laufen) bis
  // zum Tag von `to`. Gezählt wird über UTC-Mittag, damit keine Zeitumstellung dazwischenfunkt.
  const first = schedule.partsIn(new Date(fromMs), tz);
  const last = schedule.partsIn(new Date(toMs), tz);
  const lastKey = dayKey(last.year, last.month, last.day);
  const out = [];
  for (let add = -1; add < MAX_SCAN_DAYS; add++) {
    const noon = new Date(Date.UTC(first.year, first.month - 1, first.day + add, 12));
    const y = noon.getUTCFullYear(), m = noon.getUTCMonth() + 1, d = noon.getUTCDate();
    const key = dayKey(y, m, d);
    if (key > lastKey) break;
    if (r.until && key > r.until) break;
    if (!r.weekdays.includes(isoWeekday(y, m, d))) continue;
    const startsAt = schedule.zonedToUtc(y, m, d, hh, mm, tz);
    const endsAt = new Date(startsAt.getTime() + duration * 60000);
    if (endsAt.getTime() <= fromMs || startsAt.getTime() >= toMs) continue;
    if (startsAt.getTime() < notBeforeMs) continue;
    out.push({ startsAt, endsAt, day: key });
  }
  return out;
}

// --- Klartext -------------------------------------------------------------------------------------

function weekdaysText(days) {
  const list = [...new Set(days)].sort((a, b) => a - b);
  if (list.length === 7) return "";
  const parts = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    if (j - i >= 2) parts.push(`${WEEKDAY_SHORT[list[i]]}–${WEEKDAY_SHORT[list[j]]}`);
    else for (let k = i; k <= j; k++) parts.push(WEEKDAY_SHORT[list[k]]);
    i = j + 1;
  }
  return parts.join(", ");
}

function durationText(min) {
  const h = Math.floor(min / 60), r = min % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}

const deDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

// "wöchentlich So 02:00–05:00 (3 h), bis 31.12.2026"
function describeRecurrence(recurrence) {
  const r = recurrence && typeof recurrence === "object" ? recurrence : null;
  if (!r || !Array.isArray(r.weekdays) || !TIME_RE.test(String(r.start_time || ""))) return "";
  const duration = Number(r.duration_min) || 0;
  const [hh, mm] = r.start_time.split(":").map(Number);
  const total = hh * 60 + mm + duration;
  const end = `${pad(Math.floor((total % 1440) / 60))}:${pad(total % 60)}`;
  const nextDay = total >= 1440;
  const days = weekdaysText(r.weekdays);
  const head = days ? `wöchentlich ${days}` : "täglich";
  const tail = r.until && DATE_RE.test(r.until) ? `, bis ${deDate(r.until)}` : "";
  return `${head} ${r.start_time}–${end} (${durationText(duration)}${nextDay ? ", bis Folgetag" : ""})${tail}`;
}

// ================================================================================================
// Datenbankseite
// ================================================================================================

// Advisory-Lock des Minutentakts (eigener Schlüssel; zwei Prozesse legen nie gleichzeitig Termine an).
const LOCK = 7774;

// Neue Serie prüfen (rein, vor jedem Speichern). body: { scope, customerId, locationId, deviceId, recurrence:
// { weekdays, startTime, durationMin, tz?, until? }, reason?, startsAt?, preferPatching? }.
// Rückgabe { error } oder { value: { scope, customerId, locationId, deviceId, recurrence, startsAt, reason, preferPatching } }.
function validateSeries(body, now = new Date()) {
  const b = body || {};
  const target = maintenance.validateTarget(b);
  if (target.error) return target;
  const prefer = maintenance.validatePrefer(b);
  if (prefer.error) return prefer;
  let startsAt = now;
  if (b.startsAt) {
    startsAt = new Date(b.startsAt);
    if (Number.isNaN(startsAt.getTime())) return { error: "Ungültiger Beginn." };
    if (startsAt.getTime() < now.getTime() - 5 * 60000) return { error: "Der Beginn liegt in der Vergangenheit." };
  }
  const rec = validateRecurrence(b.recurrence, { now });
  if (rec.error) return rec;
  if (rec.value.until && rec.value.until < berlinToday(startsAt)) return { error: "Das Enddatum liegt vor dem Beginn der Serie." };
  return { value: { ...target.value, recurrence: rec.value, startsAt, reason: maintenance.cleanReason(b.reason), preferPatching: prefer.value } };
}

// Änderung einer Serie prüfen (rein). body: { until?, preferPatching?, reason? } — mindestens eins.
// series: die Serienzeile (recurrence, starts_at). until: null löscht das Enddatum.
const PATCH_FIELDS = ["until", "preferPatching", "reason"];
function validateSeriesPatch(body, series, { now = new Date() } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const unknown = Object.keys(b).find((k) => !PATCH_FIELDS.includes(k));
  if (unknown) return { error: "Nur Enddatum, Patches bevorzugt und Grund lassen sich ändern. Für einen anderen Rhythmus eine neue Serie anlegen." };
  const out = {};
  if ("until" in b) {
    const rec = validateRecurrence({ ...(series.recurrence || {}), until: b.until }, { now });
    if (rec.error) return rec;
    if (rec.value.until && rec.value.until < berlinToday(new Date(series.starts_at))) return { error: "Das Enddatum liegt vor dem Beginn der Serie." };
    out.until = rec.value.until;
  }
  if ("preferPatching" in b) {
    if (typeof b.preferPatching !== "boolean") return { error: "Patches bevorzugt: ja oder nein." };
    out.preferPatching = b.preferPatching;
  }
  if ("reason" in b) out.reason = maintenance.cleanReason(b.reason);
  if (!Object.keys(out).length) return { error: "Nichts zu ändern (Enddatum, Patches bevorzugt oder Grund)." };
  return { value: out };
}

const DAY = 86400000;

// Legt die Termine einer Serie an, solange ihre Serienzeile besteht und nicht beendet ist. Die Sperre FOR SHARE
// auf der Serienzeile hält ein gleichzeitiges Beenden/Löschen (endSeries, deleteSeries, updateSeries) an, bis die
// Zeilen stehen — danach räumt dessen DELETE sie mit weg. Ohne das könnte ein Takt, der die Serie noch als laufend
// gelesen hat, nach dem Beenden verwaiste künftige Termine hinterlassen. Rückgabe: Zahl der neuen Zeilen.
async function insertTerms(db, m, list) {
  if (!list.length) return 0;
  const res = await db.query(
    `INSERT INTO rmm_maintenance (scope, customer_id, location_id, general_device_id, starts_at, ends_at, reason, created_by, prefer_patching, series_id)
     SELECT $1::text, $2::int, $3::int, $4::int, t.s, t.e, $5::text, $6::text, $7::boolean, $8::uuid
       FROM unnest($9::timestamptz[], $10::timestamptz[]) AS t(s, e)
      WHERE EXISTS (SELECT 1 FROM rmm_maintenance mm WHERE mm.series_id = $8::uuid AND mm.recurrence IS NOT NULL AND mm.ended_at IS NULL FOR SHARE)
     ON CONFLICT DO NOTHING`,
    [m.scope, m.customer_id, m.location_id, m.general_device_id, m.reason, m.created_by, m.prefer_patching, m.series_id,
     list.map((o) => o.startsAt), list.map((o) => o.endsAt)]);
  return res.rowCount;
}

// Konkrete Zeilen einer Serie für [now, now + 7 Tage]: legt an, was noch fehlt — mehrfach ausführbar
// (UNIQUE (series_id, starts_at)). Eine Serie beginnt nie rückwirkend (starts_at der Serienzeile).
// Beendete Serien und Kunden im Papierkorb bleiben still. opts.seriesId beschränkt auf eine Serie.
// Rückgabe { series, created }.
async function materialize(db, { now = new Date(), seriesId = null, horizonDays = HORIZON_DAYS } = {}) {
  const masters = (await db.query(
    `SELECT m.* FROM rmm_maintenance m JOIN customers c ON c.id = m.customer_id AND c.deleted_at IS NULL
      WHERE m.recurrence IS NOT NULL AND m.ended_at IS NULL AND ($1::uuid IS NULL OR m.series_id = $1::uuid)
      ORDER BY m.id`, [seriesId])).rows;
  let created = 0;
  for (const m of masters) {
    // Gespeicherte Serie vor dem Rechnen noch einmal prüfen: eine kaputte Zeile (von Hand geändert) legt nichts an.
    const checked = validateRecurrence(m.recurrence, { now: new Date(m.starts_at) });
    if (checked.error) {
      console.error(`Wartungsserie ${m.id}: ${checked.error}`);
      continue;
    }
    const list = nextOccurrences(checked.value, now, new Date(now.getTime() + horizonDays * DAY), { notBefore: m.starts_at });
    created += await insertTerms(db, m, list);
  }
  return { series: masters.length, created };
}

// Serie anlegen: Serienzeile (Buchführung: Beginn der Gültigkeit, ends_at = Beginn + Dauer) und gleich die
// Termine der nächsten sieben Tage. v: Ergebnis von validateSeries().value, ergänzt um customerId aus der
// Datenbank (die Route löst Gerät/Standort auf). Rückgabe { id, seriesId, created }.
async function createSeries(db, v, { actor = "", now = new Date() } = {}) {
  const seriesId = crypto.randomUUID();
  const endsAt = new Date(v.startsAt.getTime() + v.recurrence.duration_min * 60000);
  const row = (await db.query(
    `INSERT INTO rmm_maintenance (scope, customer_id, location_id, general_device_id, starts_at, ends_at, reason, created_by, prefer_patching, recurrence, series_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::uuid) RETURNING id`,
    [v.scope, v.customerId, v.scope === "location" ? v.locationId : null, v.scope === "device" ? v.deviceId : null,
     v.startsAt, endsAt, v.reason, actor, v.preferPatching, JSON.stringify(v.recurrence), seriesId])).rows[0];
  const { created } = await materialize(db, { now, seriesId });
  return { id: row.id, seriesId, created };
}

// Noch nicht begonnene, nicht beendete Termine einer Serie (Beginn nach `now`).
const FUTURE_INSTANCES_SQL = "series_id = $1::uuid AND recurrence IS NULL AND ended_at IS NULL AND starts_at > $2::timestamptz";

// Serie beenden: keine neuen Termine mehr, die noch nicht begonnenen verschwinden, der laufende bleibt bis zu
// seinem Ende. Rückgabe { series, removed } oder { error, code } (404 unbekannt, 409 schon beendet).
async function endSeries(db, id, { actor = "", now = new Date() } = {}) {
  const found = (await db.query("SELECT * FROM rmm_maintenance WHERE id = $1 AND recurrence IS NOT NULL", [id])).rows[0];
  if (!found) return { error: "Serie nicht gefunden.", code: 404 };
  const upd = await db.query(
    "UPDATE rmm_maintenance SET ended_at = $2::timestamptz, ended_by = $3 WHERE id = $1 AND ended_at IS NULL RETURNING *", [id, now, actor]);
  if (!upd.rows[0]) return { error: "Diese Serie ist schon beendet.", code: 409 };
  const del = await db.query(`DELETE FROM rmm_maintenance WHERE ${FUTURE_INSTANCES_SQL}`, [found.series_id, now]);
  return { series: upd.rows[0], removed: del.rowCount };
}

// Serie löschen: die Serienzeile und alle noch nicht begonnenen Termine gehen, laufende und vergangene Termine
// bleiben als Verlauf. Rückgabe { series, removed } oder { error, code: 404 }.
async function deleteSeries(db, id, { now = new Date() } = {}) {
  // Erst die Serienzeile (danach legt kein Takt mehr Termine an), dann die noch nicht begonnenen Termine.
  const found = (await db.query("DELETE FROM rmm_maintenance WHERE id = $1 AND recurrence IS NOT NULL RETURNING *", [id])).rows[0];
  if (!found) return { error: "Serie nicht gefunden.", code: 404 };
  const del = await db.query(`DELETE FROM rmm_maintenance WHERE ${FUTURE_INSTANCES_SQL}`, [found.series_id, now]);
  return { series: found, removed: del.rowCount };
}

// Serie ändern (patch aus validateSeriesPatch().value). Ein neues Enddatum nimmt die Termine danach weg, ein
// geleertes lässt der nächste Takt wieder anlegen; „Patches bevorzugt" und Grund gelten auch für die schon
// angelegten, nicht beendeten Termine. Rückgabe { series, removed } oder { error, code }.
async function updateSeries(db, id, patch, { now = new Date() } = {}) {
  const found = (await db.query("SELECT * FROM rmm_maintenance WHERE id = $1 AND recurrence IS NOT NULL", [id])).rows[0];
  if (!found) return { error: "Serie nicht gefunden.", code: 404 };
  if (found.ended_at) return { error: "Diese Serie ist schon beendet.", code: 409 };
  let removed = 0;
  const rec = { ...found.recurrence };
  if ("until" in patch) rec.until = patch.until;
  const prefer = "preferPatching" in patch ? patch.preferPatching : found.prefer_patching;
  const reason = "reason" in patch ? patch.reason : found.reason;
  const upd = (await db.query(
    "UPDATE rmm_maintenance SET recurrence = $2::jsonb, prefer_patching = $3, reason = $4 WHERE id = $1 RETURNING *",
    [id, JSON.stringify(rec), prefer, reason])).rows[0];
  // Termine mit Beginn nach dem Enddatum (Berliner Kalendertag) fallen weg, solange sie noch nicht begonnen haben.
  if ("until" in patch && patch.until) {
    removed = (await db.query(
      `DELETE FROM rmm_maintenance WHERE ${FUTURE_INSTANCES_SQL} AND (starts_at AT TIME ZONE 'Europe/Berlin')::date > $3::date`,
      [found.series_id, now, patch.until])).rowCount;
  }
  if ("preferPatching" in patch || "reason" in patch) {
    await db.query(
      `UPDATE rmm_maintenance SET prefer_patching = $2, reason = $3
        WHERE series_id = $1::uuid AND recurrence IS NULL AND ended_at IS NULL AND ends_at > $4::timestamptz`,
      [found.series_id, prefer, reason, now]);
  }
  return { series: upd, removed };
}

// --- Wechsel: Beginn und Ende als Ereignis ---------------------------------------------------------

// Fenster, die seit dem letzten Takt begonnen haben bzw. zu Ende gingen, als maintenance.started/-ended — je
// Wechsel genau einmal: Marke und Ereignis in EINER Transaktion (die Outbox schreibt über denselben Client),
// die Marke wird atomar beansprucht. Ohne Ereignis-Emitter (events.emitter() leer) bleibt alles stehen, die
// Marken werden dann auch nicht gesetzt. Demo-Kunden melden nie (Marke gesetzt, kein Ereignis).
async function emitTransitions(pool, { now = new Date(), events = null, demoAmong = null } = {}) {
  const ev = events || require("./doku-events");
  if (typeof ev.emitter !== "function" || !ev.emitter()) return { started: 0, ended: 0 };
  const names = `SELECT m.*, c.name AS customer_name, gd.name AS device_name, l.name AS location_name
                   FROM rmm_maintenance m JOIN customers c ON c.id = m.customer_id AND c.deleted_at IS NULL
                   LEFT JOIN general_devices gd ON gd.id = m.general_device_id
                   LEFT JOIN locations l ON l.id = m.location_id`;
  const begun = (await pool.query(
    `${names} WHERE m.recurrence IS NULL AND m.started_event_at IS NULL AND m.ended_at IS NULL AND m.starts_at <= $1::timestamptz AND m.ends_at > $1::timestamptz
      ORDER BY m.starts_at, m.id LIMIT 200`, [now])).rows;
  const over = (await pool.query(
    `${names} WHERE m.recurrence IS NULL AND m.started_event_at IS NOT NULL AND m.ended_event_at IS NULL
        AND (m.ended_at IS NOT NULL OR m.ends_at <= $1::timestamptz)
      ORDER BY m.ends_at, m.id LIMIT 200`, [now])).rows;
  if (!begun.length && !over.length) return { started: 0, ended: 0 };
  const demo = demoAmong
    ? await demoAmong(pool, [...begun, ...over].map((r) => r.customer_id))
    : await require("./demo-customers").among(pool, [...begun, ...over].map((r) => r.customer_id));
  let started = 0, ended = 0;
  const run = async (row, column, emit) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const claim = await client.query(`UPDATE rmm_maintenance SET ${column} = $2::timestamptz WHERE id = $1 AND ${column} IS NULL RETURNING id`, [row.id, now]);
      let sent = false;
      if (claim.rowCount && !demo.has(row.customer_id)) sent = Boolean(await emit(client, row, { client }));
      const done = await client.query("COMMIT");
      // Scheitert die Outbox, meldet COMMIT „ROLLBACK": Marke und Ereignis fehlen beide, der nächste Takt versucht es erneut.
      return claim.rowCount && done.command === "COMMIT" && sent;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error(`Wartung ${row.id}: Ereignis nicht abgelegt:`, err.message);
      return false;
    } finally {
      client.release();
    }
  };
  for (const row of begun) if (await run(row, "started_event_at", ev.maintenanceStarted)) started++;
  for (const row of over) if (await run(row, "ended_event_at", ev.maintenanceEnded)) ended++;
  return { started, ended };
}

// --- Minutentakt -------------------------------------------------------------------------------------

// Alle 60 Sekunden (server.js): Termine der nächsten sieben Tage anlegen, danach Beginn/Ende melden.
// Gesperrt gegen einen zweiten Prozess; Fehler im Melden kippen das Anlegen nicht.
async function tick(pool, { now = new Date(), events = null, demoAmong = null } = {}) {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK])).rows[0].ok;
    if (!locked) return { skipped: true };
    const mat = await materialize(client, { now });
    let moved = { started: 0, ended: 0 };
    try {
      moved = await emitTransitions(pool, { now, events, demoAmong });
    } catch (err) {
      console.error("Wartung: Ereignisse:", err.message);
    }
    return { series: mat.series, created: mat.created, ...moved };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock($1)", [LOCK]).catch(() => {});
    client.release();
  }
}

module.exports = {
  TZ, HORIZON_DAYS, MIN_DURATION_MIN, MAX_DURATION_MIN, WEEKDAY_SHORT,
  berlinToday, validateRecurrence, nextOccurrences, describeRecurrence,
  validateSeries, validateSeriesPatch, insertTerms, materialize, createSeries, endSeries, deleteSeries, updateSeries, emitTransitions, tick,
};
