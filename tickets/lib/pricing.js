// Geld am Vertrag — EINE Stelle für Leistungsnachweis, Rechnungs-CSV, Monatsbericht und den
// Abrechnungslauf (Tiefe-Audit A3, Paket 3). Beträge sind ganze Cent (Integer), nie Euro-Gleitkomma.
//
// Vertragsarten:
//   einzelabrechnung  jede abgerechnete Minute zum Stundensatz; optional eine Pauschale je Periode
//   stundenpaket      Zeit im Kontingent ist mit der Pauschale bezahlt (Betrag 0, „im Vertrag
//                     enthalten"); was über das Kontingent der Periode (+ Übertrag) hinausgeht, sind
//                     Mehrstunden zum Mehrstundensatz (sonst zum Stundensatz)
//   flatrate          Zeit ist enthalten (Betrag 0), abgerechnet wird nur die Pauschale
// Ein Vertrag ohne Art (Altdaten, Testberichte) gilt als Einzelabrechnung.
//
// Pauschale: je Periodenfenster, dessen BEGINN im Abrechnungszeitraum liegt (Monatsvertrag jeden
// Monat, Quartal im ersten Monat, einmalig genau einmal am Periodenbeginn) — nur solange der Vertrag
// aktiv und nicht abgelaufen ist.
// Mehrstunden: je Periodenfenster, dessen LETZTER Tag im Abrechnungszeitraum liegt (die Periode ist
// dann vollständig); bei „einmalig" das im Zeitraum neu aufgelaufene Übermaß.
"use strict";
const CT = require("./contracts");

const DEFAULT_TAX_BP = 1900;

// Steuerfall je Kunde (Re-Audit R2, Paket R-C1; Abrechnungsstamm in customers, billing.vatTreatment).
//   inland             Steuersatz aus dem Vertrag (19 % bzw. 7 %) — wie bisher, auch ohne Angabe
//   eu_reverse_charge  Unternehmer im EU-Ausland mit USt-ID: 0 %, die Steuer schuldet der Empfänger
//   drittland          Empfänger außerhalb der EU: im Inland nicht steuerbar, 0 %
// Die Hinweistexte stehen auf dem Beleg; DATEV bucht auf das Erlöskonto des Steuerfalls
// (billing-formats), lexoffice/sevDesk bekommen die passende Steuerart (settings billing-push).
const VAT_TREATMENTS = {
  inland: { zeroRate: false, label: "Inland", note: null },
  eu_reverse_charge: { zeroRate: true, label: "EU-Ausland, Reverse Charge", note: "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge, Art. 196 MwStSystRL / § 13b UStG)." },
  drittland: { zeroRate: true, label: "Drittland", note: "Im Inland nicht steuerbare Leistung (§ 3a Abs. 2 UStG)." },
};
// EU-Mitgliedstaaten nach USt-ID-Präfix, ohne DE (gleiche Liste wie customers/lib/validate.js).
const EU_VAT_PREFIXES = ["AT", "BE", "BG", "CY", "CZ", "DK", "EE", "EL", "ES", "FI", "FR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"];
function isEuForeignVatId(vatId) {
  const v = String(vatId || "").replace(/[\s.-]/g, "").toUpperCase();
  return v.length >= 4 && EU_VAT_PREFIXES.includes(v.slice(0, 2));
}
function vatTreatmentOf(billing) {
  const t = billing && billing.vatTreatment;
  return VAT_TREATMENTS[t] ? t : "inland";
}

// Vertrag aus der Datenbank (snake_case) oder aus einem Bericht (camelCase) in eine Form.
function money(contract) {
  if (!contract) return null;
  const pick = (a, b) => (contract[a] !== undefined ? contract[a] : contract[b]);
  const legacyEuro = pick("hourly_rate", "hourlyRate");
  let hourly = pick("hourly_rate_cents", "hourlyRateCents");
  if (hourly == null && legacyEuro != null && legacyEuro !== "") hourly = Math.round(Number(legacyEuro) * 100);
  const num = (v) => (v == null || v === "" ? null : Number(v));
  return {
    id: contract.id,
    name: contract.name,
    kind: contract.kind || null,
    hourlyRateCents: num(hourly),
    periodFeeCents: num(pick("period_fee_cents", "periodFeeCents")),
    overageRateCents: num(pick("overage_rate_cents", "overageRateCents")),
    taxRateBp: num(pick("tax_rate_bp", "taxRateBp")) ?? DEFAULT_TAX_BP,
    billingArticle: pick("billing_article", "billingArticle") || null,
  };
}

function pricesTime(m) {
  return !!m && (m.kind == null || m.kind === "einzelabrechnung");
}

// Betrag für Minuten zu einem Stundensatz, auf ganze Cent gerundet (je Position).
function centsFor(minutes, rateCents) {
  return Math.round((minutes * rateCents) / 60);
}

// Menge in Tausendstel Stunden (für die Positionen eines Laufs: „1,500 Std").
function hoursMilli(minutes) {
  return Math.round((minutes * 1000) / 60);
}

// Preis einer Tätigkeit. mode: "ohne" (nicht abrechenbar, 0), "enthalten" (Vertrag bezahlt sie, 0),
// "einzel" (Stundensatz), "offen" (abrechenbar, aber kein Satz → der Rechnungssteller entscheidet).
function timeAmount(contract, billedMinutes, billable) {
  if (!billable) return { mode: "ohne", amountCents: 0, rateCents: null };
  const m = money(contract);
  if (m && !pricesTime(m)) return { mode: "enthalten", amountCents: 0, rateCents: null };
  if (!m || !m.hourlyRateCents) return { mode: "offen", amountCents: null, rateCents: null };
  return { mode: "einzel", amountCents: centsFor(billedMinutes, m.hourlyRateCents), rateCents: m.hourlyRateCents };
}

function lastDay(window) {
  return window.end ? CT.addDays(window.end, -1) : null;
}

// Alle Periodenfenster eines Vertrags, die [from, to] berühren (aufsteigend).
function windowsTouching(contract, from, to) {
  const out = [];
  if (!CT.isIsoDay(contract.period_start)) return out;
  if (contract.period === "einmalig") {
    if (contract.period_start <= to) out.push({ start: contract.period_start, end: null });
    return out;
  }
  let w = CT.periodWindow(contract, from < contract.period_start ? contract.period_start : from);
  let guard = 0;
  while (w && w.start <= to && guard < 400) {
    if (!w.end || w.end > from) out.push(w);
    if (!w.end) break;
    w = CT.periodWindow(contract, w.end);
    guard += 1;
  }
  return out;
}

function expiredBefore(contract, day) {
  return CT.isIsoDay(contract.renews_at) && contract.renews_at < day;
}

// Pauschalen im Zeitraum: [{ key, contractId, window, amountCents }].
function feeLines(contract, from, to) {
  const m = money(contract);
  if (!m || !m.periodFeeCents || !contract.active) return [];
  return windowsTouching(contract, from, to)
    .filter((w) => w.start >= from && w.start <= to && w.start >= contract.period_start && !expiredBefore(contract, w.start))
    .map((w) => ({ key: `pauschale:${contract.id}:${w.start}`, contractId: contract.id, window: w, amountCents: m.periodFeeCents }));
}

// Mehrstunden im Zeitraum: [{ key, contractId, window, overMinutes, rateCents, amountCents }].
// amountCents/rateCents null = kein Satz hinterlegt (Preis offen).
function overageLines(db, contract, from, to) {
  if (contract.kind !== "stundenpaket") return [];
  const included = Math.round(Number(contract.hours_included || 0) * 60);
  if (!(included > 0)) return [];
  const m = money(contract);
  const rate = m.overageRateCents || m.hourlyRateCents || null;
  const out = [];
  for (const w of windowsTouching(contract, from, to)) {
    let over;
    if (w.end) {
      const last = lastDay(w);
      if (last < from || last > to) continue;
      const used = CT.minutesInWindow(db, contract.id, w);
      over = used - included - CT.carryoverMinutes(db, contract, w);
    } else {
      // einmalig: im Zeitraum neu aufgelaufenes Übermaß (bis `to` minus bis zum Vortag von `from`).
      const upTo = (day) => CT.minutesInWindow(db, contract.id, { start: w.start, end: CT.addDays(day, 1) });
      const overTo = Math.max(0, upTo(to) - included);
      const overBefore = from > w.start ? Math.max(0, upTo(CT.addDays(from, -1)) - included) : 0;
      over = overTo - overBefore;
    }
    if (over > 0) {
      out.push({
        key: `mehrstunden:${contract.id}:${w.start}`, contractId: contract.id, window: w, overMinutes: over,
        rateCents: rate, amountCents: rate ? centsFor(over, rate) : null,
      });
    }
  }
  return out;
}

// Euro-Zahl (Anzeige, Altfelder) aus Cent.
function euro(cents) {
  return cents == null ? null : cents / 100;
}

module.exports = { DEFAULT_TAX_BP, VAT_TREATMENTS, vatTreatmentOf, isEuForeignVatId, money, pricesTime, centsFor, hoursMilli, timeAmount, windowsTouching, feeLines, overageLines, lastDay, euro };
