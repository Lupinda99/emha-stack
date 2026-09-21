// Leistungsnachweis: alle Zeiteinträge eines Kunden im Zeitraum, je Ticket summiert, dazu
// abrechenbar/nicht abrechenbar und der Kontingentstand je Vertrag. CSV mit BOM und Semikolon,
// damit Excel in deutscher Einstellung die Datei direkt richtig öffnet.
const { contractUsage, renewalState, isIsoDay, todayIso } = require("./contracts");

function leistungsnachweis(db, { customerId, from, to, today = todayIso() }) {
  const customer = db.prepare("SELECT id, name, contact_name, contact_email FROM customers WHERE id = ?").get(customerId);
  if (!customer) return null;
  const entries = db
    .prepare(
      `SELECT e.id, e.ticket_id, e.contract_id, e.author, e.minutes, e.billable, e.description, e.worked_on,
              t.number, t.title, t.status, t.category, u.name AS author_name
       FROM time_entries e
       JOIN tickets t ON t.id = e.ticket_id
       LEFT JOIN users_seen u ON u.username = e.author
       WHERE e.customer_id = ? AND e.worked_on >= ? AND e.worked_on <= ?
       ORDER BY e.worked_on ASC, e.id ASC`
    )
    .all(customerId, from, to);

  const byTicket = new Map();
  const totals = { minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, entries: entries.length };
  for (const e of entries) {
    let t = byTicket.get(e.ticket_id);
    if (!t) {
      t = { ticketId: e.ticket_id, number: e.number, title: e.title, status: e.status, category: e.category, minutes: 0, billableMinutes: 0, nonBillableMinutes: 0, entries: [] };
      byTicket.set(e.ticket_id, t);
    }
    t.minutes += e.minutes;
    totals.minutes += e.minutes;
    if (e.billable) {
      t.billableMinutes += e.minutes;
      totals.billableMinutes += e.minutes;
    } else {
      t.nonBillableMinutes += e.minutes;
      totals.nonBillableMinutes += e.minutes;
    }
    t.entries.push({
      id: e.id, workedOn: e.worked_on, author: e.author, authorName: e.author_name || e.author,
      minutes: e.minutes, billable: !!e.billable, description: e.description, contractId: e.contract_id,
    });
  }

  const contracts = db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY active DESC, id ASC").all(customerId).map((c) => {
    const inRange = db
      .prepare("SELECT COALESCE(SUM(minutes), 0) AS m FROM time_entries WHERE contract_id = ? AND billable = 1 AND worked_on >= ? AND worked_on <= ?")
      .get(c.id, from, to).m;
    const usage = contractUsage(db, c, today);
    return {
      id: c.id, name: c.name, kind: c.kind, period: c.period, active: !!c.active,
      hoursIncluded: c.hours_included, hourlyRate: c.hourly_rate, renewsAt: c.renews_at, renewalState: renewalState(c, today),
      billableMinutesInRange: inRange,
      currentPeriod: usage,
      amountInRange: c.kind === "einzelabrechnung" && c.hourly_rate ? Math.round((inRange / 60) * c.hourly_rate * 100) / 100 : null,
    };
  });

  return {
    customer: { id: customer.id, name: customer.name, contactName: customer.contact_name, contactEmail: customer.contact_email },
    from, to, generatedAt: Date.now(),
    tickets: [...byTicket.values()].sort((a, b) => a.number - b.number),
    totals,
    contracts,
  };
}

function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_HEADER = ["Ticket", "Titel", "Datum", "Mitarbeiter", "Beschreibung", "Minuten", "Abrechenbar"];

function toCsv(report) {
  const lines = [CSV_HEADER.join(";")];
  for (const t of report.tickets) {
    for (const e of t.entries) {
      lines.push([`T-${t.number}`, t.title, e.workedOn, e.authorName, e.description || "", e.minutes, e.billable ? "ja" : "nein"].map(csvCell).join(";"));
    }
  }
  lines.push(["Summe", "", "", "", "", report.totals.minutes, ""].map(csvCell).join(";"));
  lines.push(["Summe abrechenbar", "", "", "", "", report.totals.billableMinutes, "ja"].map(csvCell).join(";"));
  lines.push(["Summe nicht abrechenbar", "", "", "", "", report.totals.nonBillableMinutes, "nein"].map(csvCell).join(";"));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function validateRange(from, to) {
  if (!isIsoDay(from) || !isIsoDay(to)) return "Zeitraum from/to als JJJJ-MM-TT angeben";
  if (to < from) return "Ende liegt vor dem Anfang";
  return null;
}

module.exports = { leistungsnachweis, toCsv, CSV_HEADER, validateRange };
