// Abrechnungslauf (Tiefe-Audit A3, Paket 1): Monatsende ohne Excel. Jede abrechenbare Minute und
// jedes Material wird genau einmal abgerechnet und bleibt danach unveränderlich.
//
// Ablauf
//   Entwurf        computeDraft() rechnet die Positionen eines Kunden für einen Zeitraum (über
//                  lib/pricing.js, dieselbe Regel wie Nachweis und Rechnungs-CSV) und speichert sie
//                  mit Prüfsumme. Nichts wird markiert.
//   Festschreiben  finalize() rechnet in EINER Transaktion neu; weicht die Prüfsumme vom Entwurf ab,
//                  gibt es 409 („Daten haben sich geändert"). Sonst bekommen die Quellen
//                  billing_run_id (gesperrt), der Lauf eine Laufnummer AB-JJJJ-MM-nnnn und einen
//                  unveränderlichen Snapshot (Kopf + Positionen + Vorlage) mit eigener Prüfsumme.
//   Export         aus dem Snapshot (Dateiformate: lib/billing-formats.js, PDF: lib/billing-pdf.js).
//   Storno         cancel() nur mit Grund: Quellen wieder frei, der Lauf bleibt als „storniert"
//                  sichtbar, jedes betroffene Ticket bekommt einen Verlaufseintrag.
//
// Mehrstunden-Nachberechnung: überziehen Nachzügler das Kontingent einer schon abgerechneten
// Periode weiter, kommt der Rest als „Nachberechnung Mehrstunden Periode …" in den nächsten Lauf.
//
// Nachzügler: eine offene Zeit mit Datum VOR dem Zeitraum kommt nur mit, wenn für diesen Kunden
// schon ein Lauf ab diesem Datum festgeschrieben wurde (sie gehört dann in einen schon
// abgerechneten Monat). Ältere offene Zeiten — aus der Zeit vor dem ersten Lauf — bleiben draußen;
// sonst zöge der erste Lauf eines neuen Systems die ganze Vergangenheit mit.
//
// GoBD: festgeschriebene Läufe werden nie gelöscht (auch nicht beim endgültigen Löschen des
// Kunden, siehe lib/db.js Migration 22); nur Entwürfe dürfen weg.
"use strict";
const crypto = require("crypto");
const AT = require("./activity-types");
const PRICING = require("./pricing");
const CT = require("./contracts");
const UP = require("./unit-pricing");

const LOCKED_STATES = ["festgeschrieben", "uebertragen"];
const DONE_TICKET = ["geloest", "geschlossen"];
// geraete/benutzer (Pauschalen je Gerät/Benutzer, lib/unit-pricing.js) direkt nach der Pauschale;
// die Zahlen der bisherigen Arten bleiben, damit sich die Reihenfolge alter Entwürfe nicht ändert.
const KIND_ORDER = { pauschale: 0, geraete: 0.1, benutzer: 0.2, zeit: 1, mehrstunden: 2, material: 3 };
const MIN_REASON = 5;

function label(number) {
  return `T-${number}`;
}

function sha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parse(json, fallback) {
  try {
    const v = JSON.parse(json);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function customerSnapshot(row) {
  return { id: row.id, name: row.name, number: row.number || null, centralId: row.central_id || null };
}

// Frühester Beginn eines festgeschriebenen Laufs dieses Kunden (Grenze für Nachzügler).
function billingStart(db, customerId) {
  const row = db.prepare(`SELECT MIN(period_from) AS d FROM billing_runs WHERE customer_ref = ? AND status IN ('festgeschrieben','uebertragen')`).get(customerId);
  return row && row.d ? row.d : null;
}

// Schon (nicht storniert) abgerechnete Perioden eines Vertrags für Pauschale bzw. Mehrstunden:
// [{ start, end, minutes }] (end exklusiv, null = offen).
function billedPeriods(db, contractId, kind) {
  return db.prepare(
    `SELECT i.detail_json, i.day, i.minutes FROM billing_run_items i JOIN billing_runs r ON r.id = i.run_id
      WHERE i.contract_id = ? AND i.kind = ? AND r.status IN ('festgeschrieben','uebertragen')`
  ).all(contractId, kind).map((r) => {
    const d = parse(r.detail_json, {});
    return { start: d.periodStart || r.day, end: d.periodEnd || null, minutes: r.minutes || 0 };
  });
}

function overlaps(a, b) {
  return (a.end == null || b.start < a.end) && (b.end == null || a.start < b.end);
}

// Hat der Vertrag festgeschriebene Pauschalen oder Mehrstunden? Dann sind Periode und
// Periodenbeginn gesperrt (PUT /api/contracts/:id). Geräte-/Benutzerpauschalen laufen nach
// Kalendermonaten und hängen nicht an der Periode.
function contractHasBilledPeriods(db, contractId) {
  return !!db.prepare(
    `SELECT 1 FROM billing_run_items i JOIN billing_runs r ON r.id = i.run_id
      WHERE i.contract_id = ? AND i.kind IN ('pauschale','mehrstunden') AND r.status IN ('festgeschrieben','uebertragen') LIMIT 1`
  ).get(contractId);
}

// Hängen am Vertrag abgerechnete Positionen (Zeiten, Pauschale, Mehrstunden)? Dann kein Löschen.
function contractHasBilledItems(db, contractId) {
  return !!db.prepare(
    `SELECT 1 FROM billing_run_items i JOIN billing_runs r ON r.id = i.run_id
      WHERE i.contract_id = ? AND r.status IN ('festgeschrieben','uebertragen') LIMIT 1`
  ).get(contractId) || !!db.prepare("SELECT 1 FROM time_entries WHERE contract_id = ? AND billing_run_id IS NOT NULL LIMIT 1").get(contractId);
}

function totalsOf(items) {
  const byRate = new Map();
  let net = 0;
  let minutes = 0;
  for (const it of items) {
    const amount = it.amountCents || 0;
    net += amount;
    if (it.kind === "zeit") minutes += it.minutes || 0;
    byRate.set(it.taxRateBp, (byRate.get(it.taxRateBp) || 0) + amount);
  }
  const taxes = [...byRate.entries()].sort((a, b) => b[0] - a[0]).map(([rateBp, netCents]) => ({ rateBp, netCents, taxCents: Math.round((netCents * rateBp) / 10000) }));
  const tax = taxes.reduce((s, t) => s + t.taxCents, 0);
  return { netCents: net, taxCents: tax, grossCents: net + tax, taxes, minutesBilled: minutes };
}

// Positionen eines Kunden für [from, to]. Liefert null, wenn es den Kunden nicht gibt.
// `billing` (Re-Audit R2, R-C1): Abrechnungsstamm aus customers oder null. Sein Steuerfall setzt
// bei EU-Reverse-Charge und Drittland jede Position auf 0 % — das geht in die Prüfsumme ein, ein
// zwischen Entwurf und Festschreiben geänderter Steuerfall ergibt also „Daten haben sich geändert".
// `billingUnknown`: customers war beim Rechnen nicht erreichbar (Hinweis, nicht blockierend).
function computeDraft(db, { customerId, from, to, billing = null, billingUnknown = false }) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  if (!customer) return null;
  const start = billingStart(db, customerId);
  const lower = start && start < from ? start : from;
  const types = AT.typeMap(db);
  const contracts = new Map();
  const contractOf = (id) => {
    if (id == null) return null;
    if (!contracts.has(id)) contracts.set(id, db.prepare("SELECT * FROM contracts WHERE id = ?").get(id) || null);
    return contracts.get(id);
  };
  const items = [];
  const warnings = [];
  const seen = new Set();
  const warn = (code, text, { blocking = false, ticketId = null, once = null } = {}) => {
    const key = once || `${code}:${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push({ code, text, blocking, ticketId });
  };

  // Tätigkeiten (nur abrechenbare Zeitarten; „ohne Berechnung" bleibt offen und frei).
  const times = db.prepare(
    `SELECT e.*, t.number AS ticket_number, t.title AS ticket_title, t.status AS ticket_status, u.name AS author_name
       FROM time_entries e JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL LEFT JOIN users_seen u ON u.username = e.author
      WHERE e.customer_id = ? AND e.billing_run_id IS NULL AND e.worked_on >= ? AND e.worked_on <= ?
      ORDER BY e.worked_on ASC, e.id ASC`
  ).all(customerId, lower, to);
  let lateCount = 0;
  for (const e of times) {
    const { code, label: typeLabel, billable, billed } = AT.entryBilling(e, types);
    if (!billable) continue;
    const contract = contractOf(e.contract_id);
    const m = PRICING.money(contract);
    const price = PRICING.timeAmount(contract, billed, true);
    const tl = label(e.ticket_number);
    items.push({
      kind: "zeit", sourceTable: "time_entries", sourceId: e.id, sourceKey: null,
      ticketId: e.ticket_id, ticketNumber: e.ticket_number, contractId: contract ? contract.id : null, contractName: contract ? contract.name : null,
      day: e.worked_on,
      text: `${tl} ${e.ticket_title}${e.description ? `: ${e.description}` : ""}`,
      detail: {
        ticketTitle: e.ticket_title, description: e.description || "", author: e.author, authorName: e.author_name || e.author,
        activityType: code, activityLabel: typeLabel, minutesRecorded: e.minutes, location: e.location || "remote", km: e.km != null ? e.km : null,
      },
      minutes: billed, qtyMilli: PRICING.hoursMilli(billed), unit: "Std",
      unitPriceCents: price.mode === "einzel" ? price.rateCents : price.mode === "offen" ? null : 0,
      amountCents: price.amountCents, taxRateBp: m ? m.taxRateBp : PRICING.DEFAULT_TAX_BP, articleRef: m ? m.billingArticle : null, mode: price.mode,
    });
    if (price.mode === "offen") {
      if (contract) warn("preis_offen", `Kein Stundensatz am Vertrag „${contract.name}“ (${tl})`, { blocking: true, ticketId: e.ticket_id, once: `rate:${contract.id}` });
      else warn("ohne_vertrag", `${tl}: Tätigkeit ohne Vertrag — Vertrag am Ticket setzen (Tätigkeiten mitnehmen)`, { blocking: true, ticketId: e.ticket_id, once: `nocontract:${e.ticket_id}` });
    }
    if (e.worked_on < from) lateCount += 1;
    if (!DONE_TICKET.includes(e.ticket_status)) warn("ticket_offen", `${tl} ist noch nicht gelöst`, { ticketId: e.ticket_id, once: `open:${e.ticket_id}` });
  }

  // Material.
  const mats = db.prepare(
    `SELECT m.*, t.number AS ticket_number, t.title AS ticket_title, t.status AS ticket_status, t.contract_id AS ticket_contract_id
       FROM ticket_materials m JOIN tickets t ON t.id = m.ticket_id AND t.deleted_at IS NULL
      WHERE m.customer_id = ? AND m.billing_run_id IS NULL AND m.used_on >= ? AND m.used_on <= ?
      ORDER BY m.used_on ASC, m.id ASC`
  ).all(customerId, lower, to);
  for (const mt of mats) {
    const contract = contractOf(mt.ticket_contract_id);
    const m = PRICING.money(contract);
    const qtyMilli = Math.round(Number(mt.quantity) * 1000);
    const amount = mt.unit_price_cents != null ? Math.round((qtyMilli * mt.unit_price_cents) / 1000) : null;
    const tl = label(mt.ticket_number);
    items.push({
      kind: "material", sourceTable: "ticket_materials", sourceId: mt.id, sourceKey: null,
      ticketId: mt.ticket_id, ticketNumber: mt.ticket_number, contractId: null, contractName: null,
      day: mt.used_on,
      text: `${mt.name}${mt.article_no ? ` (Art.-Nr. ${mt.article_no})` : ""} — ${tl}`,
      detail: { ticketTitle: mt.ticket_title, name: mt.name, articleNo: mt.article_no || null, serialNo: mt.serial_no || null },
      minutes: null, qtyMilli, unit: mt.unit, unitPriceCents: mt.unit_price_cents, amountCents: amount,
      taxRateBp: m ? m.taxRateBp : PRICING.DEFAULT_TAX_BP, articleRef: mt.article_no || null, mode: amount == null ? "offen" : "material",
    });
    if (amount == null) warn("preis_offen", `${tl}: Material „${mt.name}“ ohne Preis`, { blocking: true, ticketId: mt.ticket_id, once: `mat:${mt.id}` });
    if (mt.used_on < from) lateCount += 1;
    if (!DONE_TICKET.includes(mt.ticket_status)) warn("ticket_offen", `${tl} ist noch nicht gelöst`, { ticketId: mt.ticket_id, once: `open:${mt.ticket_id}` });
  }
  if (lateCount) warn("nachzuegler", `${lateCount} Nachzügler aus einem schon abgerechneten Zeitraum`);

  // Vertragspositionen: Pauschale und Mehrstunden. Doppelt ausgeschlossen wird über Vertrag +
  // PERIODE (Überlappung mit schon festgeschriebenen Perioden), nicht nur über den Schlüssel —
  // sonst ergäbe ein geänderter Periodenbeginn neue Fenster und eine zweite Pauschale (Review
  // 2026-09-26). Zusätzlich sperrt PUT /api/contracts Periode und Periodenbeginn, solange es
  // festgeschriebene Vertragspositionen gibt.
  for (const c of db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY id").all(customerId)) {
    const m = PRICING.money(c);
    const feesBilled = billedPeriods(db, c.id, "pauschale");
    for (const f of PRICING.feeLines(c, from, to)) {
      if (feesBilled.some((b) => overlaps(b, f.window))) continue;
      items.push({
        kind: "pauschale", sourceTable: "contracts", sourceId: c.id, sourceKey: f.key, ticketId: null, ticketNumber: null,
        contractId: c.id, contractName: c.name, day: f.window.start,
        text: `${c.name}: Pauschale ${periodText(f.window)}`, detail: { periodStart: f.window.start, periodEnd: f.window.end, period: c.period },
        minutes: null, qtyMilli: 1000, unit: "Pausch.", unitPriceCents: f.amountCents, amountCents: f.amountCents,
        taxRateBp: m.taxRateBp, articleRef: m.billingArticle, mode: "pauschale",
      });
    }
    // Mehrstunden der Perioden, die im Zeitraum enden — und (Nachberechnung) der schon
    // abgeschlossenen Perioden seit Abrechnungsbeginn, falls Nachzügler dort das Kontingent weiter
    // überzogen haben. Abgerechnet wird immer nur der noch nicht abgerechnete Rest je Periode.
    const overBilled = billedPeriods(db, c.id, "mehrstunden");
    // „einmalig" hat nur ein offenes Fenster: dort zählt das gesamte Übermaß bis Zeitraumende
    // abzüglich des schon Abgerechneten (sonst würde Abgerechnetes doppelt abgezogen).
    const once = c.period === "einmalig";
    const late = !once && lower < from ? PRICING.overageLines(db, c, lower, CT.addDays(from, -1)).map((o) => ({ ...o, late: true })) : [];
    const current = PRICING.overageLines(db, c, once ? c.period_start : from, to);
    for (const o of [...late, ...current]) {
      const same = overBilled.filter((b) => b.start === o.window.start);
      if (overBilled.some((b) => b.start !== o.window.start && overlaps(b, o.window))) {
        warn("periode_geaendert", `Vertrag „${c.name}“: Periode ${periodText(o.window)} überschneidet eine schon abgerechnete — Mehrstunden bitte von Hand prüfen`, { blocking: true, once: `ovl:${c.id}:${o.window.start}` });
        continue;
      }
      const over = o.overMinutes - same.reduce((sum, b) => sum + (b.minutes || 0), 0);
      if (over <= 0) continue;
      const amount = o.rateCents ? PRICING.centsFor(over, o.rateCents) : null;
      items.push({
        kind: "mehrstunden", sourceTable: "contracts", sourceId: c.id, sourceKey: o.key, ticketId: null, ticketNumber: null,
        contractId: c.id, contractName: c.name, day: o.window.start,
        text: o.late ? `${c.name}: Nachberechnung Mehrstunden Periode ${periodText(o.window)}` : `${c.name}: Mehrstunden über dem Kontingent ${periodText(o.window)}`,
        detail: { periodStart: o.window.start, periodEnd: o.window.end, period: c.period, nachberechnung: !!o.late },
        minutes: over, qtyMilli: PRICING.hoursMilli(over), unit: "Std", unitPriceCents: o.rateCents, amountCents: amount,
        taxRateBp: m.taxRateBp, articleRef: m.billingArticle, mode: amount == null ? "offen" : "mehrstunden",
      });
      if (o.late) warn("nachberechnung", `Vertrag „${c.name}“: Nachberechnung Mehrstunden für ${periodText(o.window)} (Nachzügler)`, { once: `late:${c.id}:${o.window.start}` });
      if (amount == null) warn("preis_offen", `Kein Mehrstunden- oder Stundensatz am Vertrag „${c.name}“`, { blocking: true, once: `over:${c.id}` });
    }
    // Pauschalen je Gerät/Benutzer aus der gespeicherten Zählung (Welle 3). Doppelt ausgeschlossen
    // über Vertrag + Klasse + Monat schon festgeschriebener Läufe (lib/unit-pricing.js billedUnits).
    items.push(...UP.draftItems(db, c, from, to, { money: m, warn }));
  }

  const timers = db.prepare("SELECT t.number FROM time_timers tt JOIN tickets t ON t.id = tt.ticket_id AND t.deleted_at IS NULL WHERE t.customer_id = ?").all(customerId);
  for (const t of timers) warn("timer_laeuft", `Auf ${label(t.number)} läuft noch eine Zeitmessung`, { once: `timer:${t.number}` });

  // Steuerfall des Kunden (R-C1).
  // Reverse Charge nur mit der USt-ID eines ANDEREN EU-Staats (Review R2, M1): fehlt sie, ist sie
  // deutsch oder gelöscht, rechnet der Entwurf wie Inland (keine 0-%-Rechnung) und das
  // Festschreiben ist blockiert, bis Stammdaten oder Steuerfall stimmen.
  let treatment = PRICING.vatTreatmentOf(billing);
  if (treatment === "eu_reverse_charge" && !PRICING.isEuForeignVatId(billing && billing.vatId)) {
    warn("ust_id_fehlt", "EU-Reverse-Charge ohne gültige USt-ID eines anderen EU-Staats — gerechnet wie Inland. Im Kundenstamm USt-ID oder Steuerfall korrigieren.", { blocking: true });
    treatment = "inland";
  }
  const vatRule = PRICING.VAT_TREATMENTS[treatment];
  if (vatRule.zeroRate) for (const it of items) it.taxRateBp = 0;
  if (billingUnknown) warn("steuerfall_unbekannt", "Kundenstamm nicht erreichbar — Steuerfall und Debitor werden beim Festschreiben geprüft");
  const vat = { treatment, label: vatRule.label, note: vatRule.note, vatId: (billing && billing.vatId) || null };

  items.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || (a.sourceId || 0) - (b.sourceId || 0));
  items.forEach((it, i) => { it.position = i + 1; });
  const totals = totalsOf(items);
  const hash = sha256({ customerId, from, to, items: items.map(canonicalItem) });
  return {
    customer: customerSnapshot(customer), customerActive: customer.active == null ? true : !!customer.active,
    from, to, items, warnings, totals, sha256: hash, blocking: warnings.some((w) => w.blocking), vat,
  };
}

function canonicalItem(it) {
  return [it.kind, it.sourceTable, it.sourceId, it.sourceKey, it.day, it.text, it.minutes, it.qtyMilli, it.unit, it.unitPriceCents, it.amountCents, it.taxRateBp, it.articleRef, it.contractId];
}

function periodText(window) {
  const d = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "");
  if (!window.end) return `ab ${d(window.start)}`;
  return `${d(window.start)}–${d(PRICING.lastDay(window))}`;
}

function insertItems(db, runId, items) {
  db.prepare("DELETE FROM billing_run_items WHERE run_id = ?").run(runId);
  const ins = db.prepare(
    `INSERT INTO billing_run_items (run_id, position, kind, source_table, source_id, source_key, ticket_id, ticket_number, contract_id, contract_name,
       day, text, detail_json, minutes, qty_milli, unit, unit_price_cents, amount_cents, tax_rate_bp, article_ref, mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const it of items) {
    ins.run(runId, it.position, it.kind, it.sourceTable, it.sourceId, it.sourceKey, it.ticketId, it.ticketNumber, it.contractId, it.contractName,
      it.day, it.text, JSON.stringify(it.detail || {}), it.minutes, it.qtyMilli, it.unit, it.unitPriceCents, it.amountCents, it.taxRateBp, it.articleRef, it.mode);
  }
}

// Entwurf anlegen oder (gleicher Kunde + Zeitraum) auffrischen. Liefert die Kennung des Laufs.
function saveDraft(db, draft, { actor, now }) {
  return db.transaction(() => {
    const existing = db.prepare("SELECT id FROM billing_runs WHERE customer_ref = ? AND period_from = ? AND period_to = ? AND status = 'entwurf'").get(draft.customer.id, draft.from, draft.to);
    let id;
    const fields = [JSON.stringify(draft.customer), draft.totals.netCents, draft.totals.minutesBilled, JSON.stringify(draft.totals.taxes), JSON.stringify(draft.warnings), draft.sha256, now];
    if (existing) {
      id = existing.id;
      db.prepare("UPDATE billing_runs SET customer_json = ?, net_cents = ?, minutes_billed = ?, taxes_json = ?, warnings_json = ?, content_sha256 = ?, updated_at = ? WHERE id = ?").run(...fields, id);
    } else {
      id = db.prepare(
        `INSERT INTO billing_runs (customer_ref, customer_json, period_from, period_to, status, net_cents, minutes_billed, taxes_json, warnings_json, content_sha256, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'entwurf', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(draft.customer.id, fields[0], draft.from, draft.to, fields[1], fields[2], fields[3], fields[4], fields[5], actor || null, now, now).lastInsertRowid;
    }
    insertItems(db, id, draft.items);
    return id;
  })();
}

// Nächste Laufnummer AB-JJJJ-MM-nnnn (Monat = Ende des Zeitraums), fortlaufend je Monat.
function nextRunNo(db, periodTo) {
  const prefix = `AB-${periodTo.slice(0, 7)}-`;
  const last = db.prepare("SELECT run_no FROM billing_runs WHERE run_no LIKE ? ORDER BY run_no DESC LIMIT 1").get(`${prefix}%`);
  const n = last ? Number(last.run_no.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, "0")}`;
}

function addEvent(db, ticketId, actor, kind, payload, now) {
  if (!db.prepare("SELECT 1 FROM tickets WHERE deleted_at IS NULL AND id = ?").get(ticketId)) return;
  db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)").run(ticketId, actor || null, kind, JSON.stringify(payload), now);
}

class BillingError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Festschreiben. `template` ist die Exportvorlage ohne Geheimnisse (oder null) — sie wird Teil des
// Snapshots, damit ein späterer Export dieselbe Datei ergibt, auch wenn die Vorlage geändert wurde.
// `customerBilling` (Tiefe-Runde 2026-09-26): Abrechnungsstamm aus customers zum Zeitpunkt des
// Festschreibens (Debitor, externe IDs, Zahlungsziel, Rechnungsanschrift) — oder null, dann wie
// bisher Kundennummer/Sammeldebitor. Er wird Teil des unveränderlichen Snapshots.
const BILLING_KEYS = ["debtorNumber", "datevAccount", "lexofficeId", "sevdeskId", "paymentTermsDays", "billingName", "billingStreet", "billingZip", "billingCity", "billingCountry", "billingEmail", "vatId", "vatTreatment"];
function pickBilling(b) {
  if (!b || typeof b !== "object") return null;
  const out = {};
  for (const k of BILLING_KEYS) if (b[k] != null && b[k] !== "") out[k] = b[k];
  return Object.keys(out).length ? out : null;
}

function finalize(db, runId, { sha256: clientSha = null, actor, now, template = null, customerBilling = null }) {
  return db.transaction(() => {
    const run = db.prepare("SELECT * FROM billing_runs WHERE id = ?").get(runId);
    if (!run) throw new BillingError(404, "Abrechnungslauf nicht gefunden");
    if (run.status !== "entwurf") throw new BillingError(409, "Nur ein Entwurf lässt sich festschreiben");
    const draft = computeDraft(db, { customerId: run.customer_ref, from: run.period_from, to: run.period_to, billing: customerBilling });
    if (!draft) throw new BillingError(404, "Kunde nicht gefunden");
    if (draft.sha256 !== run.content_sha256 || (clientSha && clientSha !== run.content_sha256)) {
      throw new BillingError(409, "Die Daten haben sich seit dem Entwurf geändert — bitte den Entwurf aktualisieren und erneut prüfen.", { code: "geaendert" });
    }
    if (!draft.customerActive) throw new BillingError(409, "Der Kunde liegt im Papierkorb");
    if (!draft.items.length) throw new BillingError(400, "Für diesen Zeitraum gibt es nichts abzurechnen");
    if (draft.blocking) throw new BillingError(409, "Vor dem Festschreiben offene Punkte klären", { warnings: draft.warnings.filter((w) => w.blocking) });
    const lockTime = db.prepare("UPDATE time_entries SET billing_run_id = ? WHERE id = ? AND billing_run_id IS NULL");
    const lockMat = db.prepare("UPDATE ticket_materials SET billing_run_id = ? WHERE id = ? AND billing_run_id IS NULL");
    const perTicket = new Map();
    for (const it of draft.items) {
      if (it.sourceTable === "time_entries" || it.sourceTable === "ticket_materials") {
        const changed = (it.sourceTable === "time_entries" ? lockTime : lockMat).run(run.id, it.sourceId).changes;
        if (changed !== 1) throw new BillingError(409, "Eine Position wurde inzwischen anders abgerechnet — bitte den Entwurf aktualisieren.", { code: "geaendert" });
        const t = perTicket.get(it.ticketId) || { taetigkeiten: 0, material: 0, minuten: 0 };
        if (it.kind === "zeit") { t.taetigkeiten += 1; t.minuten += it.minutes || 0; } else t.material += 1;
        perTicket.set(it.ticketId, t);
      }
    }
    // Zählungen der Geräte-/Benutzerpauschalen an den Lauf binden — ab hier unveränderlich.
    if (!UP.lockCounts(db, run.id, draft.items)) throw new BillingError(409, "Eine Gerätezählung wurde inzwischen geändert oder schon abgerechnet — bitte den Entwurf aktualisieren.", { code: "geaendert" });
    const runNo = nextRunNo(db, run.period_to);
    const billing = pickBilling(customerBilling);
    const customer = billing ? { ...draft.customer, billing } : draft.customer;
    const snapshot = {
      version: 1, runNo, customer, periodFrom: run.period_from, periodTo: run.period_to,
      items: draft.items, totals: draft.totals, warnings: draft.warnings,
      // Steuerfall und Hinweistext (R-C1) — Beleg, DATEV und Übertragung lesen ihn von hier.
      vat: draft.vat.treatment !== "inland" ? draft.vat : null,
      template: template || null, finalizedAt: now, finalizedBy: actor || null,
    };
    const contentSha = sha256(snapshot);
    insertItems(db, run.id, draft.items);
    db.prepare(
      `UPDATE billing_runs SET status = 'festgeschrieben', run_no = ?, customer_json = ?, net_cents = ?, minutes_billed = ?, taxes_json = ?, warnings_json = ?,
         snapshot_json = ?, content_sha256 = ?, template_id = ?, template_json = ?, finalized_by = ?, finalized_at = ?, updated_at = ? WHERE id = ?`
    ).run(runNo, JSON.stringify(customer), draft.totals.netCents, draft.totals.minutesBilled, JSON.stringify(draft.totals.taxes), JSON.stringify(draft.warnings),
      JSON.stringify(snapshot), contentSha, template ? String(template.id) : null, template ? JSON.stringify(template) : null, actor || null, now, now, run.id);
    for (const [ticketId, t] of perTicket) {
      addEvent(db, ticketId, actor, "abgerechnet", { lauf: runNo, taetigkeiten: t.taetigkeiten, material: t.material, minuten: t.minuten }, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticketId);
    }
    return run.id;
  })();
}

// Sperre „wird übertragen" (Re-Audit R2, Bug 8 / Paket R-T2): billing_runs.push_started_at wird VOR
// dem Aufruf an settings gesetzt. Solange sie gilt, sind Storno und ein zweites Übertragen 409 —
// sonst entstand drüben ein Rechnungsentwurf zu einem hier schon stornierten Lauf. Nach
// PUSH_LOCK_MS gilt sie als abgelaufen (settings bricht jeden eigenen Aufruf nach 10 s ab und sperrt
// dieselbe Laufnummer ebenfalls höchstens 5 Minuten).
const PUSH_LOCK_MS = 5 * 60 * 1000;
function pushPending(run, now = Date.now()) {
  return !!run && run.status === "festgeschrieben" && !!run.push_started_at && now - run.push_started_at < PUSH_LOCK_MS;
}

// Storno: nur mit Grund. Gibt die Quellen frei; der Lauf bleibt sichtbar.
function cancel(db, runId, { reason, actor, now }) {
  const why = String(reason == null ? "" : reason).replace(/\s+/g, " ").trim().slice(0, 500);
  return db.transaction(() => {
    const run = db.prepare("SELECT * FROM billing_runs WHERE id = ?").get(runId);
    if (!run) throw new BillingError(404, "Abrechnungslauf nicht gefunden");
    if (!LOCKED_STATES.includes(run.status)) throw new BillingError(409, run.status === "storniert" ? "Dieser Lauf ist bereits storniert" : "Nur festgeschriebene Läufe lassen sich stornieren; einen Entwurf einfach löschen");
    if (pushPending(run, now)) throw new BillingError(409, "Der Lauf wird gerade übertragen. Bitte warten, bis die Übertragung abgeschlossen ist (höchstens 5 Minuten), dann stornieren.", { code: "wird_uebertragen" });
    if (why.length < MIN_REASON) throw new BillingError(400, `Bitte einen Grund angeben (mindestens ${MIN_REASON} Zeichen)`);
    const tickets = new Set([
      ...db.prepare("SELECT DISTINCT ticket_id FROM time_entries WHERE billing_run_id = ?").all(run.id).map((r) => r.ticket_id),
      ...db.prepare("SELECT DISTINCT ticket_id FROM ticket_materials WHERE billing_run_id = ?").all(run.id).map((r) => r.ticket_id),
    ]);
    db.prepare("UPDATE time_entries SET billing_run_id = NULL WHERE billing_run_id = ?").run(run.id);
    db.prepare("UPDATE ticket_materials SET billing_run_id = NULL WHERE billing_run_id = ?").run(run.id);
    db.prepare("UPDATE billing_runs SET status = 'storniert', cancelled_by = ?, cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?").run(actor || null, now, why, now, run.id);
    for (const ticketId of tickets) addEvent(db, ticketId, actor, "abrechnung_storniert", { lauf: run.run_no, grund: why }, now);
    // pushAttempted: eine Übertragung wurde begonnen, ihr Ausgang ist unklar (Sperre abgelaufen) —
    // dann fragt die Route settings trotzdem, ob drüben ein Entwurf entstanden ist.
    return { wasTransferred: run.status === "uebertragen", pushAttempted: !!run.push_started_at, externalId: run.external_id || null };
  })();
}

// Kunden-Zusammenführung (Re-Audit R2, Bug 11): die Läufe des Quellkunden gehören danach dem
// Ziel — sonst fehlen sie in dessen Laufliste, und billingStart() des Ziels kennt sie nicht, womit
// Nachzügler der Quelle vor dem ersten Lauf des Ziels aus jedem Entwurf fielen. Festgeschriebene
// und stornierte Läufe ziehen mit (der Snapshot bleibt unverändert, er nennt weiter den
// Quellkunden); Entwürfe der Quelle gehen weg — der nächste Entwurf des Ziels rechnet sie neu.
// Bewusst NICHT über VIS.CUSTOMER_REFS: dort würde der Purge die Läufe mitlöschen (GoBD).
function remapCustomer(db, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return { moved: 0, draftsDropped: 0 };
  return db.transaction(() => {
    const draftsDropped = db.prepare("DELETE FROM billing_runs WHERE customer_ref = ? AND status = 'entwurf'").run(fromId).changes;
    const moved = db.prepare("UPDATE billing_runs SET customer_ref = ? WHERE customer_ref = ?").run(toId, fromId).changes;
    return { moved, draftsDropped };
  })();
}

function deleteDraft(db, runId) {
  const run = db.prepare("SELECT status FROM billing_runs WHERE id = ?").get(runId);
  if (!run) throw new BillingError(404, "Abrechnungslauf nicht gefunden");
  if (run.status !== "entwurf") throw new BillingError(409, "Festgeschriebene Läufe werden nie gelöscht — stornieren statt löschen (GoBD)");
  db.prepare("DELETE FROM billing_runs WHERE id = ?").run(runId);
}

// Beim endgültigen Löschen eines Kunden: nur seine Entwürfe gehen, festgeschriebene und stornierte
// Läufe bleiben als Snapshot (GoBD, Nutzerentscheidung 2026-09-26).
function purgeDraftsOf(db, customerId) {
  return db.prepare("DELETE FROM billing_runs WHERE customer_ref = ? AND status = 'entwurf'").run(customerId).changes;
}

function itemRow(r) {
  return {
    position: r.position, kind: r.kind, sourceTable: r.source_table, sourceId: r.source_id, sourceKey: r.source_key,
    ticketId: r.ticket_id, ticketNumber: r.ticket_number, contractId: r.contract_id, contractName: r.contract_name,
    day: r.day, text: r.text, detail: parse(r.detail_json, {}), minutes: r.minutes, qtyMilli: r.qty_milli, unit: r.unit,
    unitPriceCents: r.unit_price_cents, amountCents: r.amount_cents, taxRateBp: r.tax_rate_bp, articleRef: r.article_ref, mode: r.mode,
  };
}

function snapshotOf(run) {
  return run.snapshot_json ? parse(run.snapshot_json, null) : null;
}

// Stimmt der gespeicherte Snapshot noch mit seiner Prüfsumme überein? (Manipulationshinweis)
function intact(run) {
  const snap = snapshotOf(run);
  return snap ? sha256(snap) === run.content_sha256 : null;
}

function runRow(db, run, { withItems = false } = {}) {
  const snap = snapshotOf(run);
  const taxes = parse(run.taxes_json, []);
  const tax = taxes.reduce((s, t) => s + (t.taxCents || 0), 0);
  const local = run.customer_ref != null ? db.prepare("SELECT active FROM customers WHERE id = ?").get(run.customer_ref) : null;
  const out = {
    id: run.id, runNo: run.run_no, status: run.status,
    customer: parse(run.customer_json, {}), customerId: run.customer_ref,
    customerState: !local ? "geloescht" : local.active != null && !local.active ? "papierkorb" : "aktiv",
    periodFrom: run.period_from, periodTo: run.period_to,
    netCents: run.net_cents, taxCents: tax, grossCents: run.net_cents + tax, taxes, minutesBilled: run.minutes_billed,
    warnings: parse(run.warnings_json, []), sha256: run.content_sha256, intact: intact(run),
    template: run.template_json ? parse(run.template_json, null) : null,
    externalId: run.external_id, externalUrl: run.external_url, transferredAt: run.transferred_at, transferredBy: run.transferred_by,
    exportedAt: run.exported_at, exportedBy: run.exported_by, lastExportFormat: run.last_export_format || null,
    accountingExportedAt: run.accounting_exported_at || null, accountingExportedBy: run.accounting_exported_by || null,
    // Übertragung läuft gerade (Sperre, siehe PUSH_LOCK_MS) — die Oberfläche blendet Übertragen
    // und Storno so lange aus.
    pushPending: pushPending(run) ? { since: run.push_started_at, by: run.push_started_by || null } : null,
    // Beim Festschreiben lag kein Abrechnungsstamm vor (customers ohne Anbindung oder Kunde ohne
    // Stamm): Debitor ist dann Kundennummer bzw. Sammeldebitor — der Export warnt davor.
    billingMissing: !!snap && !(snap.customer && snap.customer.billing),
    vat: snap ? snap.vat || null : null,
    createdBy: run.created_by, createdAt: run.created_at, updatedAt: run.updated_at,
    finalizedBy: run.finalized_by, finalizedAt: run.finalized_at,
    cancelledBy: run.cancelled_by, cancelledAt: run.cancelled_at, cancelReason: run.cancel_reason,
  };
  if (withItems) {
    out.items = snap ? snap.items : db.prepare("SELECT * FROM billing_run_items WHERE run_id = ? ORDER BY position").all(run.id).map(itemRow);
  }
  return out;
}

// Demo-Kunden (Demo-Seed, seed-demo.js): die drei fiktiven Kunden UND ein Demo-Ticket mit der Demo-Beschreibung.
// Ein Sammellauf („alle mit Aktivität") nimmt sie nicht mit — sonst landeten Demo-Zeiten und -Material
// (mit Preisen) in echten Rechnungsläufen. Ein bewusst gewählter Einzellauf bleibt möglich.
const DEMO_CUSTOMER_NAMES = ["Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel", "Kanzlei Muster & Partner"];
const DEMO_TICKET_MARK = "Demo-Ticket: Beschreibung des gemeldeten Problems";
function isDemoCustomer(db, customerId) {
  const c = db.prepare("SELECT name FROM customers WHERE id = ?").get(customerId);
  if (!c || !DEMO_CUSTOMER_NAMES.includes(c.name)) return false;
  return !!db.prepare("SELECT 1 FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND instr(description, ?) > 0 LIMIT 1").get(customerId, DEMO_TICKET_MARK);
}

module.exports = {
  isDemoCustomer, DEMO_CUSTOMER_NAMES, DEMO_TICKET_MARK,
  LOCKED_STATES, PUSH_LOCK_MS, BillingError, computeDraft, saveDraft, finalize, cancel, deleteDraft, purgeDraftsOf, remapCustomer, pushPending, nextRunNo,
  runRow, snapshotOf, intact, totalsOf, sha256, periodText, billingStart, contractHasBilledPeriods, contractHasBilledItems,
};
