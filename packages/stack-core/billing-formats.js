// billing-formats — Exportvorlagen der Abrechnung: Arten, Konfiguration, Beleg und Dateiformate.
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/billing-formats") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
//
// settings pflegt die Vorlagen (Validierung mit normalizeConfig, Beispieldatei mit renderFile);
// tickets rendert daraus die Dateien eines festgeschriebenen Abrechnungslaufs (Snapshot → document
// → renderFile). Keine npm-Abhängigkeiten, nie werfen außer bei Programmierfehlern.
//
// Arten:
//   datev_csv  DATEV-Buchungsstapel (EXTF, Version 700, Kategorie 21), CP1252, Semikolon; eine
//              Buchung je Steuersatz (Erlöskonto) mit Belegfeld 1 = Laufnummer, Konto = Debitor
//   csv        generisches CSV, Spalten frei wählbar und sortierbar, Trennzeichen/Dezimal/Datum
//   pdf        Abrechnungsbeleg (gerendert in tickets, lib/billing-pdf.js) mit Kopf-/Fußtext
//   lexoffice  Rechnungsentwurf per API (Übertragung in settings)
//   sevdesk    Rechnungsentwurf per API (Übertragung in settings)
"use strict";

const KINDS = {
  datev_csv: { label: "DATEV-Buchungsstapel (CSV)", file: "datev", push: false },
  csv: { label: "CSV (frei konfigurierbar)", file: "csv", push: false },
  pdf: { label: "PDF-Beleg", file: "pdf", push: false },
  lexoffice: { label: "lexoffice (Rechnungsentwurf)", file: null, push: true },
  sevdesk: { label: "sevDesk (Rechnungsentwurf)", file: null, push: true },
};

// Spalten des generischen CSV (Schlüssel → Kopfzeile).
const CSV_COLUMNS = {
  laufnummer: "Laufnummer",
  kunde: "Kunde",
  kundennummer: "Kundennummer",
  debitor: "Debitorennummer",
  zeitraum_von: "Leistung von",
  zeitraum_bis: "Leistung bis",
  position: "Pos",
  art: "Art",
  datum: "Datum",
  ticket: "Ticket",
  text: "Text",
  menge: "Menge",
  einheit: "Einheit",
  einzelpreis: "Einzelpreis netto",
  betrag: "Betrag netto",
  steuersatz: "Steuersatz",
  artikel: "Artikel",
  vertrag: "Vertrag",
};
const DEFAULT_CSV_COLUMNS = ["laufnummer", "kunde", "kundennummer", "position", "datum", "ticket", "text", "menge", "einheit", "einzelpreis", "betrag", "steuersatz"];
const KIND_WORDS = { zeit: "Tätigkeit", material: "Material", pauschale: "Pauschale", mehrstunden: "Mehrstunden", geraete: "Geräte-Pauschale", benutzer: "Benutzer-Pauschale" };
const PLACEHOLDERS = ["text", "ticket", "titel", "datum", "mitarbeiter", "zeitart", "beschreibung", "vertrag"];
// Steuerfälle mit eigenem Erlöskonto (Schlüssel in revenueAccounts neben den Basispunkten).
const SPECIAL_ACCOUNTS = ["eu_reverse_charge", "drittland"];

const DEFAULTS = {
  common: { positionText: "{text}", privacy: false, paymentTermDays: 14 },
  // Erlöskonten je Steuersatz (Basispunkte) und — Re-Audit R2, R-C1 — je Steuerfall mit 0 %:
  // eu_reverse_charge (SKR03 8336: sonstige Leistungen EU, Steuerschuld Empfänger), drittland
  // (SKR03 8338: im Drittland steuerbare Leistungen). SKR04: 4336 bzw. 4338.
  datev_csv: { consultantNo: "", clientNo: "", fiscalYearStart: "01-01", accountLength: 4, chart: "SKR03", revenueAccounts: { 1900: "8400", 700: "8300", 0: "8120", eu_reverse_charge: "8336", drittland: "8338" }, defaultDebtor: "" },
  csv: { delimiter: ";", decimal: ",", dateFormat: "DD.MM.YYYY", bom: true, header: true, columns: DEFAULT_CSV_COLUMNS },
  pdf: { headerText: "", footerText: "" },
  lexoffice: {},
  sevdesk: {},
};

function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}
function line(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}
function digits(v) {
  return /^\d+$/.test(String(v == null ? "" : v).trim());
}

// Konfiguration prüfen und auf bekannte Felder bringen. Liefert { value } oder { errors: {feld: text} }.
function normalizeConfig(kind, raw) {
  if (!KINDS[kind]) return { errors: { kind: "Unbekannte Art" } };
  const r = isObj(raw) ? raw : {};
  const errors = {};
  const out = {};
  const text = r.positionText == null || r.positionText === "" ? DEFAULTS.common.positionText : line(r.positionText, 300);
  const unknown = (text.match(/\{([a-z]+)\}/g) || []).map((p) => p.slice(1, -1)).filter((p) => !PLACEHOLDERS.includes(p));
  if (unknown.length) errors.positionText = `Unbekannter Platzhalter: {${unknown[0]}}`;
  out.positionText = text;
  out.privacy = r.privacy === true;
  const term = r.paymentTermDays == null || r.paymentTermDays === "" ? DEFAULTS.common.paymentTermDays : Number(r.paymentTermDays);
  if (!Number.isInteger(term) || term < 0 || term > 365) errors.paymentTermDays = "Zahlungsziel: 0 bis 365 Tage";
  out.paymentTermDays = term;

  if (kind === "datev_csv") {
    const d = DEFAULTS.datev_csv;
    out.consultantNo = line(r.consultantNo, 7);
    out.clientNo = line(r.clientNo, 5);
    if (!digits(out.consultantNo) || Number(out.consultantNo) < 1001) errors.consultantNo = "Beraternummer: Ziffern, ab 1001";
    if (!digits(out.clientNo) || Number(out.clientNo) < 1) errors.clientNo = "Mandantennummer: Ziffern";
    out.fiscalYearStart = r.fiscalYearStart ? line(r.fiscalYearStart, 5) : d.fiscalYearStart;
    if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(out.fiscalYearStart)) errors.fiscalYearStart = "Wirtschaftsjahr-Beginn als MM-TT";
    out.accountLength = r.accountLength == null || r.accountLength === "" ? d.accountLength : Number(r.accountLength);
    if (!Number.isInteger(out.accountLength) || out.accountLength < 4 || out.accountLength > 8) errors.accountLength = "Sachkontenlänge 4 bis 8";
    out.chart = r.chart === "SKR04" ? "SKR04" : "SKR03";
    out.revenueAccounts = {};
    const accounts = isObj(r.revenueAccounts) ? r.revenueAccounts : d.revenueAccounts;
    for (const [bp, acc] of Object.entries(accounts)) {
      const v = line(acc, 8);
      if (!v) continue;
      if (!digits(bp) && !SPECIAL_ACCOUNTS.includes(bp)) { errors.revenueAccounts = "Steuersatz in Basispunkten (1900 = 19 %)"; continue; }
      if (!digits(v) || v.length !== out.accountLength) errors.revenueAccounts = `Erlöskonto ${v}: ${out.accountLength} Ziffern`;
      out.revenueAccounts[bp] = v;
    }
    if (!Object.keys(out.revenueAccounts).some((k) => digits(k))) errors.revenueAccounts = "Mindestens ein Erlöskonto";
    out.defaultDebtor = line(r.defaultDebtor, 9);
    if (out.defaultDebtor && (!digits(out.defaultDebtor) || out.defaultDebtor.length !== out.accountLength + 1)) {
      errors.defaultDebtor = `Sammeldebitor: ${out.accountLength + 1} Ziffern`;
    }
  } else if (kind === "csv") {
    const d = DEFAULTS.csv;
    out.delimiter = [";", ",", "\t"].includes(r.delimiter) ? r.delimiter : d.delimiter;
    out.decimal = r.decimal === "." ? "." : ",";
    if (out.delimiter === "," && out.decimal === ",") errors.decimal = "Komma als Trennzeichen und als Dezimalzeichen geht nicht";
    out.dateFormat = r.dateFormat === "YYYY-MM-DD" ? "YYYY-MM-DD" : "DD.MM.YYYY";
    out.bom = r.bom !== false;
    out.header = r.header !== false;
    const cols = Array.isArray(r.columns) ? r.columns.filter((c) => Object.prototype.hasOwnProperty.call(CSV_COLUMNS, c)) : d.columns;
    out.columns = [...new Set(cols)];
    if (!out.columns.length) errors.columns = "Mindestens eine Spalte";
  } else if (kind === "pdf") {
    out.headerText = line(r.headerText, 300);
    out.footerText = line(r.footerText, 500);
  }
  return Object.keys(errors).length ? { errors } : { value: out };
}

function isoToDe(iso) {
  return iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "";
}

// Positionstext aus der Vorlage. DSGVO-Schalter „privacy": nur Art/Zeitart und Datum, keine
// Beschreibung, kein Mitarbeitername.
function positionText(item, config) {
  const d = item.detail || {};
  if (config.privacy) {
    const what = item.kind === "zeit" ? d.activityLabel || "Tätigkeit" : KIND_WORDS[item.kind] || item.kind;
    return `${what} ${isoToDe(item.day)}${item.ticketNumber ? ` (T-${item.ticketNumber})` : ""}`;
  }
  const values = {
    text: item.text,
    ticket: item.ticketNumber ? `T-${item.ticketNumber}` : "",
    titel: d.ticketTitle || "",
    datum: isoToDe(item.day),
    mitarbeiter: d.authorName || "",
    zeitart: d.activityLabel || KIND_WORDS[item.kind] || "",
    beschreibung: d.description || d.name || "",
    vertrag: item.contractName || "",
  };
  const out = String(config.positionText || "{text}").replace(/\{([a-z]+)\}/g, (_, k) => (k in values ? values[k] : ""));
  return out.replace(/\s+/g, " ").trim().slice(0, 500) || item.text;
}

// Normalisierter Beleg aus dem Snapshot eines festgeschriebenen Laufs (lib/billing.js in tickets).
function document(snapshot, config) {
  const cfg = config || DEFAULTS.common;
  return {
    runNo: snapshot.runNo,
    customer: snapshot.customer,
    periodFrom: snapshot.periodFrom,
    periodTo: snapshot.periodTo,
    lines: snapshot.items.map((it) => ({
      position: it.position, kind: it.kind, day: it.day, ticketNumber: it.ticketNumber || null, contractName: it.contractName || null,
      text: positionText(it, cfg), qtyMilli: it.qtyMilli, unit: it.unit, unitPriceCents: it.unitPriceCents, amountCents: it.amountCents || 0,
      taxRateBp: it.taxRateBp, articleRef: it.articleRef || null,
    })),
    totals: snapshot.totals,
    // Steuerfall (R-C1) oder null = Inland.
    vat: snapshot.vat || null,
    // Zahlungsziel des Kunden (Abrechnungsstamm) vor dem der Vorlage.
    paymentTermDays: snapshot.customer && snapshot.customer.billing && Number.isInteger(snapshot.customer.billing.paymentTermsDays)
      ? snapshot.customer.billing.paymentTermsDays
      : cfg.paymentTermDays,
  };
}

// Zahl als Text ohne Tausendertrennung.
function decimal(cents, sep) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const s = `${Math.floor(abs / 100)}${sep}${String(abs % 100).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}
function qtyText(milli, sep) {
  const s = (milli / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return sep === "." ? s : s.replace(".", sep);
}
// CSV-Zelle mit Schutz gegen Formelinjektion (wie csvCell in tickets/lib/report.js).
function cell(v, delimiter) {
  let s = v == null ? "" : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(?:[.,]\d+)?$/.test(s)) s = `'${s}`;
  return s.includes(delimiter) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Windows-1252 für DATEV: € und die typografischen Zeichen aus 0x80–0x9F, alles andere außerhalb
// von Latin-1 wird „?".
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
function toCp1252(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else if (CP1252[c]) out.push(CP1252[c]);
    else out.push(0x3f);
  }
  return Buffer.from(out);
}

function ymd(iso) {
  return iso.replace(/-/g, "");
}
function stamp(ms) {
  const d = new Date(ms);
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}`;
}
function q(s) {
  return `"${String(s == null ? "" : s).replace(/"/g, '""')}"`;
}

// Wirtschaftsjahr-Beginn, in dem `iso` liegt (JJJJMMTT).
function fiscalStart(iso, mmdd) {
  const year = Number(iso.slice(0, 4));
  const start = `${year}-${mmdd}`;
  return ymd(iso >= start ? start : `${year - 1}-${mmdd}`);
}

// Debitorenkonto für DATEV. Abrechnungsstamm aus customers (Tiefe-Runde 2026-09-26, im Snapshot
// unter customer.billing): Ist dort ein DATEV-Debitorenkonto oder eine Debitorennummer
// AUSDRÜCKLICH gesetzt, muss sie die Kontenlänge der Vorlage haben — sonst Fehler statt stillem
// Ausweichen auf Kundennummer oder Sammeldebitor (Review 2026-09-26). Ohne Angabe wie bisher:
// Kundennummer, wenn sie passt, sonst der Sammeldebitor.
// Erlöskonto für den Steuerfall eines Laufs vorhanden? Vorlagen von vor R-C1 kennen in
// revenueAccounts weder eu_reverse_charge noch drittland — renderDatev scheiterte dann erst beim
// Export, der Lauf wäre aber schon mit dieser Vorlage festgeschrieben (Nahtstellen R3, S2-Audit
// Bug 2). null = passt, sonst der Text für die 409 beim Festschreiben.
const SPECIAL_HINTS = {
  eu_reverse_charge: { word: "EU-Reverse-Charge", skr03: "8336", skr04: "4336" },
  drittland: { word: "Drittland", skr03: "8338", skr04: "4338" },
};
function datevAccountProblem(c, treatment) {
  if (!SPECIAL_ACCOUNTS.includes(treatment)) return null;
  if (c && c.revenueAccounts && c.revenueAccounts[treatment]) return null;
  const h = SPECIAL_HINTS[treatment];
  return `Die DATEV-Vorlage hat kein Erlöskonto für ${h.word} — der Buchungsstapel ließe sich später nicht erzeugen. `
    + `Bitte die Vorlage in den Einstellungen (Abrechnung → Exportvorlagen) um das Erlöskonto für ${h.word} ergänzen `
    + `(SKR03 ${h.skr03}, SKR04 ${h.skr04}) oder ohne Vorlage festschreiben.`;
}

function datevDebtor(customer, c) {
  const billing = (customer && customer.billing) || {};
  const len = c.accountLength + 1;
  const fits = (v) => !!v && digits(String(v)) && String(v).length === len;
  if (billing.datevAccount || billing.debtorNumber) {
    const [label, value] = billing.datevAccount ? ["DATEV-Debitorenkonto", billing.datevAccount] : ["Debitorennummer", billing.debtorNumber];
    if (fits(value)) return { debtor: String(value) };
    return { error: `${label} „${value}“ aus dem Kundenstamm passt nicht zur DATEV-Vorlage (${len} Ziffern). Im Kundenstamm (Karte „Abrechnung“) ein passendes DATEV-Debitorenkonto eintragen.` };
  }
  const number = customer && customer.number ? String(customer.number) : "";
  const debtor = fits(number) ? number : c.defaultDebtor;
  if (!debtor) {
    return { error: `Keine passende Debitorennummer: die Kundennummer „${number || "—"}“ hat nicht ${len} Ziffern. Im Kundenstamm (Karte „Abrechnung“) das DATEV-Debitorenkonto eintragen oder in der Vorlage einen Sammeldebitor.` };
  }
  return { debtor };
}

// DATEV-Buchungsstapel. Eine Buchung je Steuersatz: Umsatz brutto an Erlöskonto (Automatikkonto
// rechnet die Umsatzsteuer heraus). Storno: gleiche Buchungen mit getauschtem Soll/Haben.
function renderDatev(doc, config, { storno = false, now = Date.now() } = {}) {
  const c = config;
  // Ein Buchungsstapel gehört zu genau einem Wirtschaftsjahr (Kopf: WJ-Beginn, Datum von/bis).
  // Überschreitet der Leistungszeitraum die WJ-Grenze der Vorlage, wird abgelehnt statt eine Datei
  // zu erzeugen, die DATEV nicht annimmt (Review 2026-09-26). Läufe sind in der Regel Monate; ein
  // WJ-Beginn mitten im Monat verlangt je Wirtschaftsjahr einen eigenen Lauf.
  if (fiscalStart(doc.periodFrom, c.fiscalYearStart) !== fiscalStart(doc.periodTo, c.fiscalYearStart)) {
    const [mm, dd] = c.fiscalYearStart.split("-");
    return { error: `Der Lauf überschreitet die Grenze des Wirtschaftsjahres (Beginn ${dd}.${mm}.). Für DATEV je Wirtschaftsjahr einen eigenen Lauf festschreiben.` };
  }
  const d = datevDebtor(doc.customer, c);
  if (d.error) return { error: d.error };
  const debtor = d.debtor;
  const bookings = [];
  // Steuerfall des Laufs (R-C1): Reverse Charge bzw. Drittland bucht auf sein eigenes Erlöskonto.
  const special = doc.vat && SPECIAL_ACCOUNTS.includes(doc.vat.treatment) ? doc.vat.treatment : null;
  const SPECIAL_WORDS = { eu_reverse_charge: "EU-Reverse-Charge", drittland: "Drittland" };
  for (const t of doc.totals.taxes) {
    const account = special ? c.revenueAccounts[special] : c.revenueAccounts[String(t.rateBp)];
    if (!account) return { error: special ? `Kein Erlöskonto für ${SPECIAL_WORDS[special]} in der DATEV-Vorlage` : `Kein Erlöskonto für ${t.rateBp / 100} % in der DATEV-Vorlage` };
    if (!t.netCents) continue;
    bookings.push({ gross: t.netCents + t.taxCents, account });
  }
  const header = [
    q("EXTF"), 700, 21, q("Buchungsstapel"), 13, stamp(now), "", q("RE"), q(""), q(""),
    c.consultantNo, c.clientNo, fiscalStart(doc.periodTo, c.fiscalYearStart), c.accountLength, ymd(doc.periodFrom), ymd(doc.periodTo),
    q(`${storno ? "Storno " : ""}${doc.runNo}`.slice(0, 30)), q(""), 1, 0, 0, q("EUR"), "", q(""), "", "", q(c.chart === "SKR04" ? "04" : "03"), "", "", q(""), q(""),
  ].join(";");
  // Reverse Charge (Review R2, N2): Feld 40 „EU-Land u. UStID (Bestimmung)" trägt die USt-ID des
  // Empfängers (für ZM/UStVA). Nur dann die längere Spaltenliste — Inlandsdateien bleiben wie bisher.
  const euVatId = special === "eu_reverse_charge" && doc.vat && doc.vat.vatId ? String(doc.vat.vatId).replace(/[\s.-]/g, "").toUpperCase() : null;
  const baseColumns = ["Umsatz (ohne Soll/Haben-Kz)", "Soll/Haben-Kennzeichen", "WKZ Umsatz", "Kurs", "Basis-Umsatz", "WKZ Basis-Umsatz", "Konto", "Gegenkonto (ohne BU-Schlüssel)", "BU-Schlüssel", "Belegdatum", "Belegfeld 1", "Belegfeld 2", "Skonto", "Buchungstext"];
  const euColumns = ["Postensperre", "Diverse Adressnummer", "Geschäftspartnerbank", "Sachverhalt", "Zinssperre", "Beleglink",
    ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [`Beleginfo - Art ${n}`, `Beleginfo - Inhalt ${n}`]), "KOST1 - Kostenstelle", "KOST2 - Kostenstelle", "Kost-Menge", "EU-Land u. UStID (Bestimmung)"];
  const columns = (euVatId ? [...baseColumns, ...euColumns] : baseColumns).join(";");
  const belegdatum = `${doc.periodTo.slice(8, 10)}${doc.periodTo.slice(5, 7)}`;
  const text = `${doc.customer.name} ${isoToDe(doc.periodFrom)}-${isoToDe(doc.periodTo)}`.slice(0, 60);
  const rows = bookings.map((b) => [
    decimal(b.gross, ","), q(storno ? "H" : "S"), q("EUR"), "", "", q(""), debtor, b.account, q(""), belegdatum, q(doc.runNo.slice(0, 36)), q(""), "", q(text),
    ...(euVatId ? [...new Array(25).fill(""), q(euVatId)] : []),
  ].join(";"));
  const body = toCp1252([header, columns, ...rows].join("\r\n") + "\r\n");
  return { name: `EXTF_Buchungsstapel_${storno ? "Storno_" : ""}${doc.runNo}.csv`, type: "text/csv; charset=windows-1252", body };
}

function renderCsv(doc, config, { storno = false } = {}) {
  const c = config;
  const sign = storno ? -1 : 1;
  const date = (iso) => (c.dateFormat === "YYYY-MM-DD" ? iso || "" : isoToDe(iso));
  const valueOf = {
    laufnummer: () => doc.runNo, kunde: () => doc.customer.name, kundennummer: () => doc.customer.number || "",
    debitor: () => (doc.customer.billing && doc.customer.billing.debtorNumber) || "",
    zeitraum_von: () => date(doc.periodFrom), zeitraum_bis: () => date(doc.periodTo),
    position: (l) => l.position, art: (l) => KIND_WORDS[l.kind] || l.kind, datum: (l) => date(l.day), ticket: (l) => (l.ticketNumber ? `T-${l.ticketNumber}` : ""),
    text: (l) => l.text, menge: (l) => qtyText(sign * l.qtyMilli, c.decimal), einheit: (l) => l.unit,
    einzelpreis: (l) => (l.unitPriceCents == null ? "" : decimal(l.unitPriceCents, c.decimal)), betrag: (l) => decimal(sign * l.amountCents, c.decimal),
    steuersatz: (l) => `${(l.taxRateBp / 100).toString().replace(".", c.decimal)}`, artikel: (l) => l.articleRef || "", vertrag: (l) => l.contractName || "",
  };
  const lines = [];
  if (c.header) lines.push(c.columns.map((k) => cell(CSV_COLUMNS[k], c.delimiter)).join(c.delimiter));
  for (const l of doc.lines) lines.push(c.columns.map((k) => cell(valueOf[k](l), c.delimiter)).join(c.delimiter));
  const text = lines.join("\r\n") + "\r\n";
  return { name: `Abrechnung_${storno ? "Storno_" : ""}${doc.runNo}.csv`, type: "text/csv; charset=utf-8", body: Buffer.from((c.bom ? "﻿" : "") + text, "utf8") };
}

// Datei zu einer Vorlage (datev_csv, csv). PDF rendert tickets selbst; API-Arten haben keine Datei.
function renderFile(kind, doc, config, opts = {}) {
  if (kind === "datev_csv") return renderDatev(doc, config, opts);
  if (kind === "csv") return renderCsv(doc, config, opts);
  return { error: `Die Art „${(KINDS[kind] || {}).label || kind}“ erzeugt keine CSV-Datei` };
}

// Beispielbeleg für die Vorschau in settings (fiktive Daten).
function sampleSnapshot() {
  return {
    runNo: "AB-2026-01-0001",
    customer: { name: "Beispiel GmbH", number: "10001", centralId: null },
    periodFrom: "2026-01-01", periodTo: "2026-01-31",
    items: [
      { position: 1, kind: "pauschale", day: "2026-01-01", text: "Wartung 10 h: Pauschale 01.01.2026–31.01.2026", contractName: "Wartung 10 h", qtyMilli: 1000, unit: "Pausch.", unitPriceCents: 85000, amountCents: 85000, taxRateBp: 1900, detail: {} },
      { position: 2, kind: "zeit", day: "2026-01-12", ticketNumber: 1001, contractName: "Wartung 10 h", text: "T-1001 Drucker: Treiber aktualisiert", qtyMilli: 1500, unit: "Std", unitPriceCents: 0, amountCents: 0, taxRateBp: 1900, mode: "enthalten", detail: { ticketTitle: "Drucker", description: "Treiber aktualisiert", authorName: "Anna Schmidt", activityLabel: "AZ0 – Normale Arbeit" } },
      { position: 3, kind: "mehrstunden", day: "2026-01-01", contractName: "Wartung 10 h", text: "Wartung 10 h: Mehrstunden über dem Kontingent", qtyMilli: 2000, unit: "Std", unitPriceCents: 11000, amountCents: 22000, taxRateBp: 1900, detail: {} },
      { position: 4, kind: "material", day: "2026-01-12", ticketNumber: 1001, text: "Toner schwarz — T-1001", qtyMilli: 2000, unit: "Stk", unitPriceCents: 4990, amountCents: 9980, taxRateBp: 1900, detail: { name: "Toner schwarz" } },
    ],
    totals: { netCents: 116980, taxCents: 22226, grossCents: 139206, taxes: [{ rateBp: 1900, netCents: 116980, taxCents: 22226 }], minutesBilled: 90 },
  };
}

module.exports = { SPECIAL_ACCOUNTS, KINDS, CSV_COLUMNS, DEFAULT_CSV_COLUMNS, DEFAULTS, PLACEHOLDERS, normalizeConfig, positionText, document, renderFile, renderDatev, renderCsv, toCp1252, sampleSnapshot, datevDebtor, datevAccountProblem };
