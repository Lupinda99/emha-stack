// Leistungsnachweis: alle Tätigkeiten (Zeiteinträge) eines Kunden im Zeitraum — je Ticket und je
// Zeitart summiert, mit erfasster und abgerechneter Dauer (Takt + Faktor der Zeitart) und dem
// Kontingentstand je Vertrag. CSV mit BOM und Semikolon, damit Excel in deutscher Einstellung die
// Datei direkt richtig öffnet.
//
// Gerundet wird NUR hier (und im PDF/Rechnungsexport, die diesen Bericht lesen): gespeichert ist
// immer die echte Dauer. Nicht abrechenbare Zeitarten stehen mit „ohne Berechnung" im Nachweis und
// zählen nicht in die abgerechnete Summe.
const { contractUsage, renewalState, isIsoDay, todayIso } = require("./contracts");
const AT = require("./activity-types");
const PRICING = require("./pricing");

// Unterkategorie der Tätigkeit (Spalte location) als Wort — eine Quelle: lib/activity-types.js.
const LOCATION_WORDS = Object.fromEntries(AT.SUBCATEGORIES.map((c) => [c.value, c.label]));
// Reihenfolge ab Werk, wenn ein Bericht ohne Zeitarten-Tabelle gruppiert wird (Tests, Altdaten).
const DEFAULT_SORT = new Map(AT.DEFAULT_TYPES.map((t) => [t.code, t.sort]));

function parseSubject(raw) {
  try {
    const v = JSON.parse(raw || "null");
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// Kundenkreis (Review Welle 1 Nr. 2): Einträge des Kunden, deren Ticket inzwischen bei einem Kunden
// außerhalb des Kreises liegt, bleiben im Nachweis (es sind Leistungen DIESES Kunden), aber ohne
// Nummer (0 = „T-0“), Titel, Status und Kategorie des fremden Tickets. Ohne scope bzw. für
// Unbeschränkte unverändert.
const FOREIGN_TICKET_TITLE = "Ticket eines anderen Kunden";
function leistungsnachweis(db, { customerId, from, to, ticketId = null, today = todayIso(), scope = null }) {
  const foreign = (cid) => !!(scope && !scope.all && !scope.has(cid));
  // Auch die interne Ticket-ID fällt weg (Review Welle 4): sonst ließen sich Zahl und IDs fremder Tickets
  // ablesen. Alle fremden Einträge landen so in EINER Gruppe ohne Ticket.
  const mask = (r) => (foreign(r.ticket_customer_id) ? { ...r, ticket_id: null, number: 0, title: FOREIGN_TICKET_TITLE, status: null, category: null } : r);
  const customer = db.prepare("SELECT id, name, contact_name, contact_email FROM customers WHERE id = ?").get(customerId);
  if (!customer) return null;
  const params = [customerId, from, to];
  let ticketSql = "";
  if (ticketId) {
    ticketSql = " AND e.ticket_id = ?";
    params.push(ticketId);
  }
  const rows = db
    .prepare(
      `SELECT e.id, e.ticket_id, e.contract_id, e.author, e.minutes, e.billable, e.description, e.worked_on,
              e.activity_type, e.started_at, e.ended_at, e.location, e.subject_kind, e.subject_ref_json, e.km,
              t.number, t.title, t.status, t.category, t.customer_id AS ticket_customer_id, u.name AS author_name
       FROM time_entries e
       JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL
       LEFT JOIN users_seen u ON u.username = e.author
       WHERE e.customer_id = ? AND e.worked_on >= ? AND e.worked_on <= ?${ticketSql}
       ORDER BY e.worked_on ASC, e.id ASC`
    )
    .all(...params)
    .map(mask);

  const types = AT.typeMap(db);
  const byTicket = new Map();
  const totals = { minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, billedMinutes: 0, entries: rows.length, km: 0 };
  const allEntries = [];
  for (const e of rows) {
    // Abrechenbar entscheidet die Zeitart; die Spalte `billable` ist nur ihr Abbild. Dieselbe
    // Funktion rechnet die Berichte (lib/reports.js) — beide zeigen also dieselben Zahlen.
    const { code, type, billable, billed } = AT.entryBilling(e, types);
    const subject = parseSubject(e.subject_ref_json);
    const entry = {
      id: e.id, workedOn: e.worked_on, author: e.author, authorName: e.author_name || e.author,
      minutes: e.minutes, billable, billedMinutes: billed, description: e.description, contractId: e.contract_id,
      activityType: code, activityLabel: type ? type.label : code,
      startedAt: e.started_at || null, endedAt: e.ended_at || null,
      location: e.location || "remote",
      subjectKind: e.subject_kind || null, subjectName: subject && subject.name ? subject.name : null,
      km: e.km != null ? e.km : null,
      ticketId: e.ticket_id, ticketNumber: e.number, ticketTitle: e.title,
    };
    allEntries.push(entry);

    let t = byTicket.get(e.ticket_id);
    if (!t) {
      t = { ticketId: e.ticket_id, number: e.number, title: e.title, status: e.status, category: e.category, minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, billedMinutes: 0, entries: [] };
      byTicket.set(e.ticket_id, t);
    }
    t.minutes += e.minutes;
    t.billedMinutes += billed;
    totals.minutes += e.minutes;
    totals.billedMinutes += billed;
    if (billable) {
      t.billableMinutes += e.minutes;
      totals.billableMinutes += e.minutes;
    } else {
      t.nonBillableMinutes += e.minutes;
      totals.nonBillableMinutes += e.minutes;
    }
    totals.km = addKm(totals.km, entry.km);
    t.entries.push(entry);
  }

  // Materialien: eigener Abschnitt (kein Vermischen mit den Tätigkeits-Summen oben), gefiltert auf
  // denselben Kunden und Zeitraum (used_on), optional auf ein Ticket eingeschränkt.
  const matParams = [customerId, from, to];
  let matTicketSql = "";
  if (ticketId) {
    matTicketSql = " AND m.ticket_id = ?";
    matParams.push(ticketId);
  }
  const materialRows = db
    .prepare(
      `SELECT m.id, m.ticket_id, m.name, m.article_no, m.quantity, m.unit, m.unit_price_cents, m.serial_no, m.used_on, m.created_by,
              t.number, t.title, t.customer_id AS ticket_customer_id, u.name AS created_by_name
       FROM ticket_materials m
       JOIN tickets t ON t.id = m.ticket_id AND t.deleted_at IS NULL
       LEFT JOIN users_seen u ON u.username = m.created_by
       WHERE m.customer_id = ? AND m.used_on >= ? AND m.used_on <= ?${matTicketSql}
       ORDER BY m.used_on ASC, m.id ASC`
    )
    .all(...matParams)
    .map(mask);
  const materials = materialRows.map((m) => ({
    id: m.id, ticketId: m.ticket_id, ticketNumber: m.number, ticketTitle: m.title,
    name: m.name, articleNo: m.article_no, quantity: m.quantity, unit: m.unit,
    unitPriceCents: m.unit_price_cents,
    totalCents: m.unit_price_cents != null ? materialCents(m.quantity, m.unit_price_cents) : null,
    serialNo: m.serial_no, usedOn: m.used_on,
    createdBy: m.created_by, createdByName: m.created_by_name || m.created_by,
  }));
  const materialsTotalCents = materials.reduce((s, m) => s + (m.totalCents || 0), 0);

  const contractRows = db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY active DESC, id ASC").all(customerId);
  const contracts = contractRows.map((c) => {
    const mine = allEntries.filter((x) => x.contractId === c.id);
    const billableMinutesInRange = mine.filter((x) => x.billable).reduce((s, x) => s + x.minutes, 0);
    const billedMinutesInRange = mine.reduce((s, x) => s + x.billedMinutes, 0);
    const usage = contractUsage(db, c, today);
    const m = PRICING.money(c);
    const amountInRangeCents = c.kind === "einzelabrechnung" && m.hourlyRateCents ? PRICING.centsFor(billedMinutesInRange, m.hourlyRateCents) : null;
    return {
      id: c.id, name: c.name, kind: c.kind, period: c.period, active: !!c.active,
      hoursIncluded: c.hours_included, hourlyRate: PRICING.euro(m.hourlyRateCents), renewsAt: c.renews_at, renewalState: renewalState(c, today),
      hourlyRateCents: m.hourlyRateCents, periodFeeCents: m.periodFeeCents, overageRateCents: m.overageRateCents, taxRateBp: m.taxRateBp,
      defaultActivityType: c.default_activity_type || null,
      billableMinutesInRange,
      billedMinutesInRange,
      currentPeriod: usage,
      amountInRangeCents,
      amountInRange: PRICING.euro(amountInRangeCents),
    };
  });
  // Pauschalen und Mehrstunden gehören zum Kunden, nicht zu einem Ticket — im Nachweis eines
  // einzelnen Tickets stehen sie deshalb nicht.
  const fees = ticketId ? [] : contractRows.flatMap((c) => PRICING.feeLines(c, from, to).map((f) => ({ ...f, contractName: c.name, period: c.period })));
  const overage = ticketId ? [] : contractRows.flatMap((c) => PRICING.overageLines(db, c, from, to).map((o) => ({ ...o, contractName: c.name, period: c.period })));

  return {
    customer: { id: customer.id, name: customer.name, contactName: customer.contact_name, contactEmail: customer.contact_email },
    from, to, ticketId: ticketId || null, generatedAt: Date.now(),
    tickets: [...byTicket.values()].sort((a, b) => a.number - b.number),
    activityTypes: groupByActivity({ tickets: [...byTicket.values()] }, types),
    totals,
    contracts,
    materials,
    materialsTotalCents,
    fees,
    overage,
  };
}

// Menge deutsch formatiert, ohne unnötige Nachkommastellen (max. 3, wie bei der Erfassung).
function qtyText(q) {
  return Number(q).toLocaleString("de-DE", { maximumFractionDigits: 3 });
}

// Tätigkeiten nach Zeitart gruppiert, in der Reihenfolge der Zeitarten. Arbeitet auch auf einem
// Bericht ohne die neuen Felder (Altbestand, Testdaten): fehlt die Zeitart, gilt abrechenbar = AZ0,
// sonst AZOB; fehlt die abgerechnete Dauer, ist sie bei abrechenbaren Einträgen die erfasste.
function groupByActivity(report, types = new Map()) {
  const groups = new Map();
  for (const t of report.tickets || []) {
    for (const e of t.entries || []) {
      const code = e.activityType || (e.billable ? AT.FALLBACK_CODE : AT.NON_BILLABLE_CODE);
      const type = types.get(code);
      if (!groups.has(code)) {
        groups.set(code, {
          code,
          label: e.activityLabel || (type ? type.label : code),
          billable: type ? type.billable : !!e.billable,
          sort: type ? type.sort : DEFAULT_SORT.has(code) ? DEFAULT_SORT.get(code) : 9999,
          minutes: 0,
          billedMinutes: 0,
          km: 0,
          entries: [],
        });
      }
      const g = groups.get(code);
      const billed = e.billedMinutes != null ? e.billedMinutes : e.billable ? e.minutes : 0;
      g.minutes += e.minutes;
      g.billedMinutes += billed;
      g.km = addKm(g.km, e.km);
      g.entries.push({ ...e, billedMinutes: billed, ticketNumber: e.ticketNumber != null ? e.ticketNumber : t.number, ticketTitle: e.ticketTitle || t.title });
    }
  }
  const list = [...groups.values()].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code));
  for (const g of list) g.entries.sort((a, b) => (a.workedOn < b.workedOn ? -1 : a.workedOn > b.workedOn ? 1 : a.ticketNumber - b.ticketNumber));
  return list;
}

// Eine CSV-Zelle. Text, der mit = + - @ Tab oder CR beginnt, bekommt ein vorangestelltes ' —
// sonst läse Excel eine Tätigkeitsbeschreibung wie „=HYPERLINK(…)" als Formel (CSV-Injection).
// Zahlen (auch negative, deutsch formatiert) bleiben unverändert, damit gerechnet werden kann.
function csvCell(v) {
  let s = v == null ? "" : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(?:[.,]\d+)?$/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// „Kilometer" und „Typ" stehen am Ende (nicht zwischen den bestehenden Spalten), damit ein
// vorhandener CSV-Import beim Kunden nicht plötzlich in der falschen Spalte landet. „Typ"
// unterscheidet Tätigkeits- von Materialzeilen (taetigkeit/material).
const CSV_HEADER = ["Zeitart", "Zeitart-Bezeichnung", "Ticket", "Titel", "Datum", "Mitarbeiter", "Betrifft", "Ort", "Beschreibung", "Minuten erfasst", "Minuten abgerechnet", "Abrechnung", "Kilometer", "Typ"];

// Cent → „1.234,50 EUR" für die Materialzeilen im CSV.
function euroText(cents) {
  return `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}

function billingWord(billable) {
  return billable ? "abrechenbar" : "ohne Berechnung";
}

// Leere Zelle statt „0", wenn keine Kilometer erfasst sind — eine 0 läse sich wie „keine
// Reisezeit", dabei ist die Spalte für alle anderen Zeitarten einfach ohne Bedeutung.
function kmCell(km) {
  return km ? km.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "";
}

// Kilometer-Summen auf eine Nachkommastelle runden — sonst stünde nach ein paar Zeilen ein
// Gleitkomma-Rest (40.000000001) in CSV und PDF. Fehlende km (null) lassen die Summe stehen.
function addKm(sum, km) {
  return km ? Math.round((sum + km) * 10) / 10 : sum;
}

function toCsv(report) {
  const lines = [CSV_HEADER.join(";")];
  const add = (values) => lines.push(values.map(csvCell).join(";"));
  const groups = report.activityTypes || groupByActivity(report);
  for (const g of groups) {
    for (const e of g.entries) {
      add([
        g.code, g.label, `T-${e.ticketNumber}`, e.ticketTitle, e.workedOn, e.authorName, e.subjectName || "",
        LOCATION_WORDS[e.location] || e.location || "", e.description || "", e.minutes, g.billable ? e.billedMinutes : "", billingWord(g.billable),
        kmCell(e.km), "taetigkeit",
      ]);
    }
    add([g.code, `Summe ${g.label}`, "", "", "", "", "", "", "", g.minutes, g.billable ? g.billedMinutes : "", billingWord(g.billable), kmCell(g.km), "taetigkeit"]);
  }
  const billed = report.totals.billedMinutes != null ? report.totals.billedMinutes : report.totals.billableMinutes;
  add(["Summe", "", "", "", "", "", "", "", "", report.totals.minutes, billed, "", kmCell(report.totals.km), "taetigkeit"]);
  add(["Summe abrechenbar", "", "", "", "", "", "", "", "", report.totals.billableMinutes, billed, "abrechenbar", "", "taetigkeit"]);
  add(["Summe ohne Berechnung", "", "", "", "", "", "", "", "", report.totals.nonBillableMinutes, "", "ohne Berechnung", "", "taetigkeit"]);

  // Materialien: eigene Zeilen statt Vermischen mit den Zeitarten oben. Menge/Einheit/Artikel-Nr.
  // stehen in der Beschreibung, der Preis (je Einheit) in der Abrechnungs-Spalte — so kommt keine
  // weitere Spalte dazu (am wenigsten brechende Form gegenüber dem bestehenden Export).
  const materials = report.materials || [];
  for (const m of materials) {
    const priceWord = m.unitPriceCents != null ? `${euroText(m.unitPriceCents)}/${m.unit}` : "Preis offen";
    const desc = `${qtyText(m.quantity)} ${m.unit} ${m.name}${m.articleNo ? ` (Art.-Nr. ${m.articleNo})` : ""}${m.serialNo ? `, Seriennr. ${m.serialNo}` : ""}`;
    add(["", "Material", `T-${m.ticketNumber}`, m.ticketTitle, m.usedOn, m.createdByName || "", "", "", desc, "", "", priceWord, "", "material"]);
  }
  if (materials.length) {
    add(["", "Summe Material", "", "", "", "", "", "", "", "", "", euroText(report.materialsTotalCents || 0), "", "material"]);
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function validateRange(from, to) {
  if (!isIsoDay(from) || !isIsoDay(to)) return "Zeitraum from/to als JJJJ-MM-TT angeben";
  if (to < from) return "Ende liegt vor dem Anfang";
  return null;
}

// Zeilensumme in Cent ganzzahlig: Menge hat höchstens 3 Nachkommastellen, also erst in Tausendstel
// umrechnen — Gleitkomma rundete sonst halbe Cent falsch (1,005 × 100 ergäbe 100 statt 101).
function materialCents(quantity, unitPriceCents) {
  return Math.round((Math.round(Number(quantity) * 1000) * unitPriceCents) / 1000);
}

module.exports = { materialCents, leistungsnachweis, toCsv, CSV_HEADER, validateRange, groupByActivity, csvCell, kmCell, addKm, LOCATION_WORDS, qtyText };
