// Schrank: wann ist die nächste Prüfung vor Ort fällig (2026-12-25)? Die einzige Stelle für diese Rechnung, in zwei Formen mit
// demselben Ergebnis: die reine Funktion `dueDay` für einen Schrank, den die Route schon geladen hat, und `DUE_SQL` für die
// Sammelabfrage der Fristen (expiringRackChecks). Ein Test hält beide gegeneinander.
//
// Fällig am = Tag der letzten ABGESCHLOSSENEN Prüfung (Berliner Kalendertag) + racks.check_months Monate. Ohne abgeschlossene
// Prüfung zählt der Tag, an dem der Schrank angelegt wurde. Eine laufende Prüfung ändert nichts daran: erst „Abschließen“ setzt
// den Termin neu. Monatsende wie in Postgres: 31.08. + 6 Monate = 28.02. (nicht der 03.03.).
//
// Als Fristart 'rackcheck' läuft der Termin durch dieselbe Zusammenstellung wie Garantie und Lizenzen (assets-routes.js
// collectAblaufItems): Ablauf-Ansicht, Erinnerungen, Wochen-Digest, Kundenakte. Anders als die Garantie hat er KEINE Untergrenze:
// überfällig bleibt er stehen, bis jemand geprüft hat.
"use strict";

const assets = require("../assets");

const KIND = "rackcheck";
const FIELD_KEY = "rack_check";
const MIN_MONTHS = 1;
const MAX_MONTHS = 60;
// Was die Oberfläche anbietet; der Server nimmt jede ganze Zahl von MIN_MONTHS bis MAX_MONTHS.
const CHOICES = [3, 6, 12, 24];

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });

// Berliner Kalendertag eines Zeitpunkts als „JJJJ-MM-TT“; null bei etwas, das keine Zeit ist.
function berlinDay(when) {
  const d = when instanceof Date ? when : new Date(when);
  return Number.isNaN(d.getTime()) ? null : DAY.format(d);
}

// Abstand aus einer Eingabe: null/„“ = keine Erinnerung, sonst eine ganze Zahl von 1 bis 60. `undefined` gehört dem Aufrufer
// („Feld fehlt, Wert bleibt“). { value } oder { error }.
function parseMonths(raw) {
  if (raw === null || raw === "") return { value: null };
  const n = typeof raw === "number" ? raw : /^\d{1,3}$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
  if (!Number.isInteger(n) || n < MIN_MONTHS || n > MAX_MONTHS) {
    return { error: `Der Abstand der Prüfung ist eine ganze Zahl von ${MIN_MONTHS} bis ${MAX_MONTHS} Monaten, oder leer für keine Erinnerung.` };
  }
  return { value: n };
}

// „JJJJ-MM-TT“ plus Monate, Monatsende bleibt Monatsende.
function addMonths(iso, months) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m || !Number.isInteger(months)) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const total = y * 12 + (mo - 1) + months;
  const [ny, nm] = [Math.floor(total / 12), total % 12];
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

// Fälligkeit eines Schranks. `lastFinishedAt`: Ende der letzten abgeschlossenen Prüfung (oder null), `createdAt`: Anlegen des
// Schranks. null ohne Abstand. { months, due: „JJJJ-MM-TT“, since: „JJJJ-MM-TT“, never: ohne Prüfung seit dem Anlegen gerechnet }.
function dueDay({ months, lastFinishedAt, createdAt }) {
  if (!Number.isInteger(months)) return null;
  const last = lastFinishedAt ? berlinDay(lastFinishedAt) : null;
  const since = last || (createdAt ? berlinDay(createdAt) : null);
  const due = since && addMonths(since, months);
  return due ? { months, due, since, never: !last } : null;
}

// Dieselbe Rechnung in SQL für `racks r` (Spalten check_months, created_at, id).
const DUE_SQL = `to_char((COALESCE(
    (SELECT (k.finished_at AT TIME ZONE 'Europe/Berlin')::date FROM rack_checks k
      WHERE k.rack_id = r.id AND k.finished_at IS NOT NULL ORDER BY k.finished_at DESC, k.id DESC LIMIT 1),
    (r.created_at AT TIME ZONE 'Europe/Berlin')::date) + make_interval(months => r.check_months::int))::date, 'YYYY-MM-DD')`;

// Schränke mit Abstand, deren Termin in höchstens `days` Tagen ist oder schon verstrichen. `customerId` (lokale Kunden-ID) und
// `activeOnly` wie bei lib/warranty.js; Kunden im Papierkorb fallen immer weg (ein Schrank im Papierkorb ist keine Zeile mehr).
async function expiringRackChecks(pool, { days = 90, customerId, activeOnly } = {}) {
  const params = [days];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND r.customer_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT r.id, r.name, r.customer_id, c.name AS customer_name, ${DUE_SQL} AS due
         FROM racks r JOIN customers c ON c.id = r.customer_id
        WHERE r.check_months IS NOT NULL AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
     ) t
      WHERE due::date <= (now() AT TIME ZONE 'Europe/Berlin')::date + $1::int
      ORDER BY due ASC, name ASC`,
    params
  );
  return rows;
}

function dueWord(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "";
  if (daysLeft < 0) return daysLeft === -1 ? "überfällig seit 1 Tag" : `überfällig seit ${-daysLeft} Tagen`;
  if (daysLeft === 0) return "fällig heute";
  if (daysLeft === 1) return "fällig morgen";
  return `fällig in ${daysLeft} Tagen`;
}

// Dieselbe Zeilenform wie die übrigen Quellen in collectAblaufItems.
function toAblaufItem(row, today) {
  const daysLeft = assets.daysUntil(row.due, today);
  return {
    kind: KIND,
    id: row.id,
    fieldKey: FIELD_KEY,
    typeId: null,
    customerId: row.customer_id,
    customer: row.customer_name,
    typeName: "Schrankprüfung",
    icon: "server",
    title: row.name || "(ohne Name)",
    field: "Prüfung vor Ort",
    date: row.due,
    daysLeft,
    word: dueWord(daysLeft),
    level: assets.expiryLevel(daysLeft),
    url: `/schrank/${row.id}`,
  };
}

module.exports = { KIND, FIELD_KEY, MIN_MONTHS, MAX_MONTHS, CHOICES, DUE_SQL, berlinDay, parseMonths, addMonths, dueDay, dueWord, expiringRackChecks, toAblaufItem };
