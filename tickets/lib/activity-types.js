// Zeitarten (Abrechnungsarten) einer Tätigkeit. Eine Tätigkeit ist technisch ein Zeiteintrag
// (time_entries); die Zeitart sagt, wie er abgerechnet wird: ob er auf die Rechnung kommt, ob er
// das Vertragskontingent verbraucht, mit welchem Faktor und in welchem Takt gerundet wird.
//
// Gespeichert wird immer die ECHTE Dauer. Takt und Faktor wirken nur dort, wo abgerechnet wird
// (Leistungsnachweis, Rechnungs-CSV, Berichte) — so bleibt eine spätere Änderung der Zeitart
// rückwirkend nachvollziehbar und niemand verliert Minuten durch doppeltes Runden.
//
// Spezifikation: docs/superpowers/specs/2026-09-22-uebersicht-design.md, Abschnitt 2.2.

// Ab Werk. `billable`/`countsQuota` als 0/1, weil sie so in SQLite stehen. Takt ab Werk überall 0:
// der Altbestand wird zu AZ0, und ein vorgegebener Takt würde schon abgerechnete Monate im
// Nachweis rückwirkend anders runden. Einen Takt stellt der Admin unter „Zeitarten" selbst ein.
const DEFAULT_TYPES = [
  { code: "AZ0", label: "AZ0 – Normale Arbeit", billable: 1, countsQuota: 1, factor: 1, roundMinutes: 0, sort: 10 },
  { code: "AZG", label: "AZ Garantie", billable: 0, countsQuota: 0, factor: 1, roundMinutes: 0, sort: 20 },
  { code: "MSP1", label: "MSP Level 1", billable: 0, countsQuota: 1, factor: 1, roundMinutes: 0, sort: 30 },
  { code: "MSP2", label: "MSP Level 2", billable: 0, countsQuota: 1, factor: 1, roundMinutes: 0, sort: 40 },
  { code: "MSP3", label: "MSP Level 3", billable: 0, countsQuota: 1, factor: 1, roundMinutes: 0, sort: 50 },
  { code: "AZOB", label: "AZ ohne Berechnung (Kulanz/intern)", billable: 0, countsQuota: 0, factor: 1, roundMinutes: 0, sort: 60 },
  { code: "AZN", label: "AZ Notdienst / außerhalb Geschäftszeit", billable: 1, countsQuota: 1, factor: 1.5, roundMinutes: 0, sort: 70 },
  { code: "ANF", label: "Anfahrt", billable: 1, countsQuota: 0, factor: 1, roundMinutes: 0, sort: 80 },
  // 2026-09-23 (Reisezeit-Runde): Reisezeit ist eine Tätigkeit mit dieser Zeitart — abrechenbar,
  // zählt aber nicht aufs Vertragskontingent (wie ANF). km und Reiseart hängen als eigene Spalten
  // an der Zeile, siehe lib/travel.js.
  { code: "RZ", label: "RZ – Reisezeit", billable: 1, countsQuota: 0, factor: 1, roundMinutes: 0, sort: 85 },
];

// 2026-09-29: fest hinterlegte Abrechnungsarten (Nutzerwunsch). Migration 32 (lib/db.js) bringt
// jede Datenbank auf diesen Stand: bestehende Kürzel behalten ihren Schlüssel (daran hängen alle
// Tätigkeiten und abgerechneten Läufe) und bekommen nur Bezeichnung und Reihenfolge; neue kommen
// dazu; was nicht mehr in der Liste steht, wird deaktiviert — nie gelöscht, alte Tätigkeiten
// behalten ihre Zeitart. Abrechnen/Kontingent sind bei bestehenden Kürzeln unverändert (sonst
// änderten sich offene Nachweise rückwirkend), bei neuen eine Vorgabe, die der Admin unter
// „Zeitarten" anpasst. Das Kürzel bleibt kurz (CODE_RE), der volle Name steht in der Bezeichnung.
// RZ (Reisezeit) bleibt aktiv: der Reisezeit-Dialog braucht sie (lib/travel.js).
const BILLING_TYPES_2026_09 = [
  { code: "AZ0", label: "AZ0 – normale Arbeiten", billable: 1, countsQuota: 1, sort: 10 },
  { code: "AZB", label: "AZBeratung – Beratungen", billable: 1, countsQuota: 1, sort: 20 },
  { code: "AZG", label: "AZGarantie – Garantiefälle", billable: 0, countsQuota: 0, sort: 30 },
  { code: "AZOB", label: "AZOhneBerechnung – ohne Berechnung", billable: 0, countsQuota: 0, sort: 40 },
  { code: "AZT", label: "AZTag – ganzer Tag auf einmal", billable: 1, countsQuota: 1, sort: 50 },
  { code: "AZW", label: "AZWartungsvertrag – Wartungsverträge", billable: 0, countsQuota: 1, sort: 60 },
  { code: "INT", label: "intern", billable: 0, countsQuota: 0, sort: 70 },
  { code: "MSPI", label: "MSPintern", billable: 0, countsQuota: 0, sort: 80 },
  { code: "MSP1", label: "MSP Level 1", billable: 0, countsQuota: 1, sort: 90 },
  { code: "MSP2", label: "MSP Level 2", billable: 0, countsQuota: 1, sort: 100 },
  { code: "MSP3", label: "MSP Level 3", billable: 0, countsQuota: 1, sort: 110 },
];
// Bleiben aktiv, stehen aber nicht in der Auswahl einer normalen Tätigkeit (eigener Dialog).
const KEEP_ACTIVE_CODES = ["RZ"];

// Unterkategorie einer Tätigkeit — für jede Abrechnungsart dieselben vier. Gespeichert in
// time_entries.location (Altbestand „remote"/„vor_ort" bleibt gültig und heißt jetzt Fernwartung
// bzw. Vor-Ort-Service).
const SUBCATEGORIES = [
  { value: "remote", label: "Fernwartung" },
  { value: "vor_ort", label: "Vor-Ort-Service" },
  { value: "vor_ort_ohne_fahrzeit", label: "Vor-Ort-Service ohne Fahrzeit" },
  { value: "werkstatt", label: "Werkstatt-Service" },
];
const SUBCATEGORY_VALUES = SUBCATEGORIES.map((c) => c.value);
function subcategoryLabel(value) {
  const c = SUBCATEGORIES.find((x) => x.value === value);
  return c ? c.label : value || "";
}

// Migration 32: siehe BILLING_TYPES_2026_09. Idempotent.
function applyBillingTypes2026(db) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO activity_types (code, label, billable, counts_quota, factor, round_minutes, color, sort, active) VALUES (?, ?, ?, ?, 1, 0, NULL, ?, 1)"
  );
  const relabel = db.prepare("UPDATE activity_types SET label = ?, sort = ?, active = 1 WHERE code = ?");
  for (const t of BILLING_TYPES_2026_09) {
    insert.run(t.code, t.label, t.billable, t.countsQuota, t.sort);
    relabel.run(t.label, t.sort, t.code);
  }
  const keep = [...BILLING_TYPES_2026_09.map((t) => t.code), ...KEEP_ACTIVE_CODES];
  // Deaktivierte ans Ende der Stammdatenliste (Reihenfolge ab 1000), damit oben die gültigen stehen.
  db.prepare(`UPDATE activity_types SET active = 0, sort = CASE WHEN sort < 1000 THEN sort + 1000 ELSE sort END WHERE code NOT IN (${keep.map(() => "?").join(", ")})`).run(...keep);
  db.prepare("UPDATE activity_types SET sort = 200 WHERE code = 'RZ'").run();
}

// Zeitart, wenn nichts anderes bestimmt ist (Vertragsvorgabe, zuletzt benutzte).
const FALLBACK_CODE = "AZ0";
// Altbestand ohne Zeitart: billable = 1 → AZ0, billable = 0 → AZOB (Migration 5).
const NON_BILLABLE_CODE = "AZOB";

const CODE_RE = /^[A-Z0-9]{2,8}$/;
// Palette wie bei den Tags: nur Namen, die auf Zustandstoken zeigen. Die Farbe ist Deko — das
// Kürzel steht immer als Text daneben.
const COLORS = ["grau", "blau", "gruen", "gelb", "rot"];

function fromRow(row) {
  if (!row) return null;
  return {
    code: row.code,
    label: row.label,
    billable: !!row.billable,
    countsQuota: !!row.counts_quota,
    factor: Number(row.factor),
    roundMinutes: Number(row.round_minutes) || 0,
    color: row.color || null,
    sort: row.sort,
    active: !!row.active,
  };
}

function list(db, { activeOnly = false } = {}) {
  return db
    .prepare(`SELECT * FROM activity_types ${activeOnly ? "WHERE active = 1" : ""} ORDER BY sort ASC, code ASC`)
    .all()
    .map(fromRow);
}

function get(db, code) {
  return fromRow(db.prepare("SELECT * FROM activity_types WHERE code = ?").get(String(code || "")));
}

// Abgerechnete Minuten einer Tätigkeit: erst auf den Takt nach oben runden, dann den Faktor
// anwenden, auf ganze Minuten. Nicht abrechenbare Zeitarten ergeben 0 — sie stehen im Nachweis mit
// „ohne Berechnung", zählen aber nicht in die Rechnungssumme.
function billedMinutes(minutes, type) {
  const m = Number(minutes) || 0;
  if (!type || !type.billable || m <= 0) return 0;
  return roundedMinutes(m, type, { applyFactor: true });
}

// Abrechnung EINER gespeicherten Tätigkeit (Zeile aus time_entries) — die eine Stelle, die
// Leistungsnachweis und Berichte gemeinsam benutzen, damit beide immer dieselben Zahlen zeigen.
// Ohne (bekannte) Zeitart gilt der Altbestand: abrechenbar → AZ0, sonst AZOB, ohne Takt/Faktor.
function entryBilling(row, types) {
  const code = row.activity_type || (row.billable ? FALLBACK_CODE : NON_BILLABLE_CODE);
  const type = types.get(code) || null;
  const billable = type ? type.billable : !!row.billable;
  const billed = billedMinutes(row.minutes, type || { billable, roundMinutes: 0, factor: 1 });
  return { code, type, label: type ? type.label : code, billable, billed };
}

// Dieselbe Rundung ohne die Frage „abrechenbar?" — für die Anzeige „so viel wäre es gewesen".
function roundedMinutes(minutes, type, { applyFactor = true } = {}) {
  const m = Number(minutes) || 0;
  if (m <= 0) return 0;
  const step = type && type.roundMinutes > 0 ? type.roundMinutes : 0;
  const rounded = step ? Math.ceil(m / step) * step : m;
  const factor = applyFactor && type && Number.isFinite(type.factor) && type.factor > 0 ? type.factor : 1;
  return Math.round(rounded * factor);
}

// Vorbelegung im Formular: Vertragsvorgabe → zuletzt vom Nutzer benutzte → AZ0. Nur aktive
// Zeitarten kommen in Frage; eine inzwischen deaktivierte Vorgabe fällt still auf die nächste Stufe.
function defaultFor(db, { contract, username } = {}) {
  const active = (code) => {
    if (!code) return null;
    const t = get(db, code);
    return t && t.active ? t.code : null;
  };
  const fromContract = contract ? active(contract.default_activity_type) : null;
  if (fromContract) return { code: fromContract, source: "vertrag" };
  if (username) {
    const last = db
      // Reisezeit (RZ) zählt nicht als „zuletzt benutzt" — sonst wäre nach jeder Anfahrt die
      // nächste normale Tätigkeit ebenfalls Reisezeit.
      .prepare("SELECT activity_type AS code FROM time_entries WHERE author = ? AND activity_type IS NOT NULL AND activity_type <> 'RZ' ORDER BY created_at DESC, id DESC LIMIT 1")
      .get(username);
    const fromLast = last ? active(last.code) : null;
    if (fromLast) return { code: fromLast, source: "zuletzt" };
  }
  const fallback = active(FALLBACK_CODE);
  if (fallback) return { code: fallback, source: "standard" };
  // Jemand hat AZ0 deaktiviert: dann die erste aktive Zeitart überhaupt.
  const first = list(db, { activeOnly: true })[0];
  return { code: first ? first.code : FALLBACK_CODE, source: "standard" };
}

// Summenzeile je Zeitart für eine Liste von Tätigkeiten (Ticketdetail, Nachweis).
// Liefert [{ code, label, minutes, billedMinutes, billable }] in der Sortierung der Zeitarten.
function summarize(entries, typesByCode) {
  const map = new Map();
  for (const e of entries) {
    const code = e.activityType || FALLBACK_CODE;
    const type = typesByCode.get(code) || null;
    if (!map.has(code)) {
      map.set(code, {
        code,
        label: type ? type.label : code,
        billable: type ? type.billable : !!e.billable,
        sort: type ? type.sort : 9999,
        minutes: 0,
        billedMinutes: 0,
        entries: 0,
      });
    }
    const s = map.get(code);
    s.minutes += e.minutes;
    s.billedMinutes += billedMinutes(e.minutes, type || { billable: !!e.billable, roundMinutes: 0, factor: 1 });
    s.entries += 1;
  }
  return [...map.values()].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code));
}

function typeMap(db) {
  return new Map(list(db).map((t) => [t.code, t]));
}

// --- Validierung (eigener, ablehnender Schritt vor dem Schreiben) ---------------------------------
function validate(body, { existing = null } = {}) {
  const b = body || {};
  const out = {};
  if (!existing) {
    const code = String(b.code == null ? "" : b.code).trim().toUpperCase();
    if (!CODE_RE.test(code)) return { error: "Kürzel: 2 bis 8 Zeichen, nur A–Z und 0–9" };
    out.code = code;
  } else if (b.code !== undefined && String(b.code).trim().toUpperCase() !== existing.code) {
    // Das Kürzel ist der Schlüssel, an dem alle Tätigkeiten hängen — umbenennen hieße, den
    // Leistungsnachweis rückwirkend zu verändern.
    return { error: "Das Kürzel einer Zeitart lässt sich nicht ändern" };
  }
  const pick = (key, fallback) => (b[key] !== undefined ? b[key] : existing ? fallback : undefined);

  const label = pick("label", existing && existing.label);
  const labelText = String(label == null ? "" : label).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!labelText) return { error: "Bezeichnung erforderlich" };
  if (labelText.length > 80) return { error: "Bezeichnung darf höchstens 80 Zeichen haben" };
  out.label = labelText;

  const flag = (v, fallback) => {
    if (v === undefined) return fallback;
    return v === true || v === 1 || v === "1" || v === "true" ? 1 : 0;
  };
  out.billable = flag(b.billable, existing ? (existing.billable ? 1 : 0) : 1);
  out.countsQuota = flag(b.countsQuota, existing ? (existing.countsQuota ? 1 : 0) : 1);
  out.active = flag(b.active, existing ? (existing.active ? 1 : 0) : 1);

  const factorRaw = pick("factor", existing && existing.factor);
  const factor = factorRaw == null || factorRaw === "" ? 1 : Number(String(factorRaw).replace(",", "."));
  if (!Number.isFinite(factor) || factor <= 0 || factor > 10) return { error: "Faktor muss eine Zahl größer 0 und höchstens 10 sein" };
  out.factor = Math.round(factor * 100) / 100;

  const roundRaw = pick("roundMinutes", existing && existing.roundMinutes);
  const roundMinutes = roundRaw == null || roundRaw === "" ? 0 : Number(roundRaw);
  if (!Number.isInteger(roundMinutes) || roundMinutes < 0 || roundMinutes > 240) return { error: "Takt: ganze Minuten von 0 (kein Takt) bis 240" };
  out.roundMinutes = roundMinutes;

  const color = pick("color", existing && existing.color);
  if (color != null && color !== "" && !COLORS.includes(color)) return { error: `Farbe muss eine aus ${COLORS.join(", ")} sein` };
  out.color = color || null;

  const sortRaw = pick("sort", existing && existing.sort);
  const sort = sortRaw == null || sortRaw === "" ? 100 : Number(sortRaw);
  if (!Number.isInteger(sort) || sort < 0 || sort > 100000) return { error: "Reihenfolge muss eine ganze Zahl ab 0 sein" };
  out.sort = sort;
  return { value: out };
}

// Beim Anlegen einer frischen Datenbank und in Migration 5: die Zeitarten ab Werk. INSERT OR
// IGNORE — eine vom Admin geänderte Bezeichnung überlebt jeden Neustart.
// `only`: nur diese Codes anlegen (spätere Migrationen tragen einzelne neue Standardarten nach).
function seedDefaults(db, { only = null } = {}) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO activity_types (code, label, billable, counts_quota, factor, round_minutes, color, sort, active) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1)"
  );
  for (const t of DEFAULT_TYPES) {
    if (only && !only.includes(t.code)) continue;
    insert.run(t.code, t.label, t.billable, t.countsQuota, t.factor, t.roundMinutes, t.sort);
  }
}

module.exports = {
  DEFAULT_TYPES, FALLBACK_CODE, NON_BILLABLE_CODE, CODE_RE, COLORS,
  BILLING_TYPES_2026_09, KEEP_ACTIVE_CODES, SUBCATEGORIES, SUBCATEGORY_VALUES, subcategoryLabel, applyBillingTypes2026,
  fromRow, list, get, typeMap, billedMinutes, roundedMinutes, entryBilling, defaultFor, summarize, validate, seedDefaults,
};
