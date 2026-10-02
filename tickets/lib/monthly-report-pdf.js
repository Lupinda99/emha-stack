// Monatsbericht als PDF — der eine Kundenbericht (Paket Q, Ausbau-Runde 2026-09-24; erweitert in P10
// monatsbericht um Verfügbarkeit, Geräte und Sicherheit, Fristen und Zufriedenheit). Zeichnet mit
// denselben Bausteinen wie der Leistungsnachweis (lib/nachweis-pdf.js: headerBand mit Logos,
// tableHead/tableRow/ensureSpace, winAnsi, Farben) statt sie ein zweites Mal zu bauen — siehe dort
// für die Begründung von Schrift und Kodierung (Helvetica-Kernschriften, WinAnsi). Aus demselben
// Grund: keine ✓/✕-Zeichen im PDF (außerhalb WinAnsi, würde als "?" gesetzt) — Zustände stehen als Wort.
//
// Reihenfolge: Zusammenfassung, Tickets und SLA, Zeiten, Verfügbarkeit, Geräte und Sicherheit,
// Fristen, Zufriedenheit, Hinweise. Abschnitte, deren Quelle ausgefallen ist, stehen mit „Keine Daten
// verfügbar“ da (der Bericht entsteht trotzdem); die Zufriedenheit entfällt ganz, wenn es die
// Auswertung (noch) nicht gibt. Zahlen mit Einheit, Daten de-DE, Zeiten in Europe/Berlin.
"use strict";
const NP = require("./nachweis-pdf");
const CR = require("./customer-report");
const { headerBand, tableHead, tableRow, ensureSpace, winAnsi, fmtDay, MARGIN, FONT, FONT_BOLD, TEXT, MUTED } = NP;

const KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const RENEWAL_WORDS = { ok: "gültig", laeuft_ab: "läuft bald ab", abgelaufen: "abgelaufen" };
const PRIORITY_LABELS = { niedrig: "niedrig", normal: "normal", hoch: "hoch", kritisch: "kritisch" };
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const MONITOR_KIND_LABELS = { http: "Website (HTTP)", tcp: "TCP-Port", ping: "Ping", dns: "DNS", smtp: "Mailserver (SMTP)" };
const DEADLINE_KIND_LABELS = { contract: "Vertrag", license: "Lizenz", credential: "Zugangsdaten", warranty: "Garantie", domain: "Domain", certificate: "Zertifikat", tls: "Zertifikat", asset: "Asset" };
const SEVERITY_WORDS = { critical: "kritisch", warning: "Warnung", error: "Fehler", info: "Hinweis" };
const NO_DATA = "Keine Daten verfügbar";
const TZ = "Europe/Berlin";

const de = (v, digits) => v.toLocaleString("de-DE", { maximumFractionDigits: digits });
function fmtEuro(amount) {
  return amount == null ? "" : `${amount.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}
function fmtPercent(v, digits = 1) {
  return v == null ? "keine Daten" : `${de(v, digits)} %`;
}
function fmtHoursOrNone(v) {
  return v == null ? "keine Daten" : `${de(v, 1)} h`;
}
function fmtHoursFromMinutes(min) {
  return `${de(min / 60, 1)} h`;
}
function billingWord(billable) {
  return billable ? "abrechenbar" : "ohne Berechnung";
}
function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
function restWord(daysLeft) {
  if (daysLeft < 0) return `überfällig seit ${plural(-daysLeft, "Tag", "Tagen")}`;
  if (daysLeft === 0) return "heute fällig";
  if (daysLeft === 1) return "morgen fällig";
  return `in ${daysLeft} Tagen`;
}
function deadlineKind(kind) {
  const base = String(kind || "").split(":")[0];
  return DEADLINE_KIND_LABELS[base] || (base ? base.charAt(0).toUpperCase() + base.slice(1) : "Frist");
}

// Spaltenraster je Tabelle — alle Breiten summieren auf die nutzbare Breite bei A4 hoch und
// MARGIN=45 (505 pt), wie in lib/nachweis-pdf.js.
const TICKET_COLUMNS = [
  { key: "number", label: "Ticket", width: 44 },
  // Titel 143 statt 150: „Abgerechnet“ (fett 8,5 pt: 52 pt) braucht 58 pt Textbreite (Spalte minus 6 pt Rand) und brach vorher
  // mitten im Wort („Abgerechn/et“). Test: kein Wort einer Spaltenüberschrift ist breiter als seine Spalte.
  { key: "title", label: "Titel", width: 143 },
  { key: "category", label: "Kategorie", width: 75 },
  { key: "priority", label: "Priorität", width: 55 },
  { key: "status", label: "Status", width: 75 },
  { key: "minutes", label: "Erfasst (Min.)", width: 53, align: "right" },
  { key: "billable", label: "Abgerechnet (Min.)", width: 60, align: "right" },
];

const ACTIVITY_COLUMNS = [
  { key: "who", label: "Mitarbeiter", width: 130 },
  { key: "code", label: "Zeitart", width: 45 },
  { key: "label", label: "Bezeichnung", width: 140 },
  { key: "billing", label: "Abrechnung", width: 90 },
  { key: "minutes", label: "Erfasst (Min.)", width: 50, align: "right" },
  { key: "billed", label: "Abger. (Min.)", width: 50, align: "right" },
];

const CONTRACT_COLUMNS = [
  { key: "name", label: "Vertrag", width: 115 },
  { key: "kind", label: "Art", width: 90 },
  { key: "usage", label: "Kontingent im Monat", width: 145 },
  { key: "amount", label: "Betrag", width: 75 },
  { key: "renewal", label: "Ablauf", width: 80 },
];

const AVAILABILITY_COLUMNS = [
  { key: "name", label: "Dienst", width: 190 },
  { key: "kind", label: "Art", width: 85 },
  { key: "percent", label: "Verfügbarkeit", width: 80, align: "right" },
  { key: "incidents", label: "Störungen", width: 50, align: "right" },
  { key: "down", label: "Ausfall (Min.)", width: 50, align: "right" },
  { key: "longest", label: "Längste (Min.)", width: 50, align: "right" },
];

const DEADLINE_COLUMNS = [
  { key: "kind", label: "Art", width: 80 },
  { key: "title", label: "Frist", width: 245 },
  { key: "due", label: "Fällig am", width: 70 },
  { key: "rest", label: "Rest", width: 110 },
];

// Sicherheits-Grundschutz (doku Paket G2): je Vorgabe die Zahl der Geräte.
const GRUNDSCHUTZ_COLUMNS = [
  { key: "label", label: "Vorgabe", width: 235 },
  { key: "ok", label: "Erfüllt", width: 90, align: "right" },
  { key: "deviation", label: "Abweichend", width: 90, align: "right" },
  { key: "unknown", label: "Unbekannt", width: 90, align: "right" },
];

// Neue Seite mit Kopf, wenn der Platz nicht reicht — für Überschriften und Textzeilen ohne Tabelle.
// ensureSpace() aus nachweis-pdf zeichnete dort (ohne Spaltenraster) den Kopf der Leistungstabelle
// nach; Tabellenzeilen nehmen weiter ensureSpace() mit ihrem Raster.
function needSpace(doc, needed, ctx) {
  if (doc.y + needed < doc.page.height - MARGIN - 26) return;
  doc.addPage();
  headerBand(doc, { ...ctx, continued: true });
}

// Platz, den eine Tabelle mindestens braucht, bevor sie anfängt: Kopfzeile und eine erste Zeile. Reicht er nicht, beginnt die Seite
// VOR dem Titel — sonst stünden „Fristen“ und der Tabellenkopf allein am Seitenende und die Zeilen auf der nächsten Seite.
const TABLE_KEEP = 46;

// `keep`: so viel Platz soll hinter dem Titel noch frei sein (Tabelle bzw. erste Zeile folgt direkt).
function sectionTitle(doc, text, ctx, keep = 0) {
  needSpace(doc, 48 + keep, ctx);
  doc.y += 8;
  doc.font(FONT_BOLD).fontSize(11).fillColor(TEXT).text(winAnsi(text), MARGIN, doc.y);
  doc.y += 6;
}

function subTitle(doc, text, ctx, keep = 0) {
  needSpace(doc, 36 + keep, ctx);
  doc.y += 4;
  doc.font(FONT_BOLD).fontSize(9.5).fillColor(TEXT).text(winAnsi(text), MARGIN, doc.y);
  doc.y += 4;
}

// Tabellenkopf nur, wenn mit ihm mindestens eine Zeile auf die Seite passt (siehe TABLE_KEEP).
function startTable(doc, columns, ctx) {
  needSpace(doc, TABLE_KEEP, { ...ctx, columns });
  tableHead(doc, columns);
}

function mutedLine(doc, text, ctx) {
  needSpace(doc, 24, ctx);
  doc.font(FONT).fontSize(9).fillColor(MUTED).text(winAnsi(text), MARGIN, doc.y, { width: 505 });
  doc.fillColor(TEXT);
  doc.y += 6;
}

function textLine(doc, text, ctx, { bold = false, size = 9 } = {}) {
  needSpace(doc, 20, ctx);
  doc.font(bold ? FONT_BOLD : FONT).fontSize(size).fillColor(TEXT).text(winAnsi(text), MARGIN, doc.y, { width: 505 });
  doc.y += 3;
}

function factRow(doc, label, value, ctx, widths = [150, 355]) {
  needSpace(doc, 24, ctx);
  const y = doc.y;
  doc.font(FONT_BOLD).fontSize(9).fillColor(TEXT).text(winAnsi(label), MARGIN, y, { width: widths[0] - 6 });
  const labelEnd = doc.y;
  doc.font(FONT).fontSize(9).fillColor(TEXT).text(winAnsi(value), MARGIN + widths[0], y, { width: widths[1] });
  doc.y = Math.max(doc.y, labelEnd, y + 12) + 2;
}

function quotaText(usage) {
  if (usage.includedMinutes == null) return `${fmtHoursFromMinutes(usage.minutesUsed)} verbraucht (kein Kontingent)`;
  const word = usage.exceeded ? "überschritten" : usage.percent >= 80 ? "fast aufgebraucht" : "verfügbar";
  return `${fmtHoursFromMinutes(usage.minutesUsed)} von ${fmtHoursFromMinutes(usage.includedMinutes)} (${fmtPercent(usage.percent)}, ${word})`;
}

function slaWord(s) {
  return s.percent == null ? "keine entschiedene Frist im Monat" : s.percent >= 100 ? "erfüllt" : "teilweise verletzt";
}

// --- Zusammenfassung ----------------------------------------------------------------------------------
function summarySection(doc, report, ctx) {
  sectionTitle(doc, "Zusammenfassung", ctx);
  const t = report.tickets;
  const totals = report.activities.totals;
  factRow(doc, "Tickets im Monat", `${t.new} neu, ${t.closed} gelöst, ${t.openNow} zurzeit offen`, ctx);
  factRow(doc, "SLA-Einhaltung", `Reaktion ${fmtPercent(report.sla.response.percent)} (${slaWord(report.sla.response)}), Lösung ${fmtPercent(report.sla.resolve.percent)} (${slaWord(report.sla.resolve)})`, ctx);
  factRow(doc, "Erfasste Zeit", `${fmtHoursFromMinutes(totals.minutes)}, davon abrechenbar ${fmtHoursFromMinutes(totals.billableMinutes)}`, ctx);

  if (report.availability) {
    const a = report.availability;
    const v = !a.available ? NO_DATA
      : !a.monitors.length ? "keine überwachten Dienste"
        : `${fmtPercent(a.total.availabilityPercent, 2)} (${plural(a.total.incidents, "Störung", "Störungen")}, ${a.total.downMinutes} Min. Ausfall)`;
    factRow(doc, "Verfügbarkeit im Monat", v, ctx);
  }
  if (report.security) {
    const s = report.security;
    if (!s.available) {
      factRow(doc, "Patch-Stand", NO_DATA, ctx);
      factRow(doc, "Datensicherung", NO_DATA, ctx);
      factRow(doc, "Virenschutz", NO_DATA, ctx);
    } else {
      factRow(doc, "Patch-Stand", s.patching.devicesTotal ? `${fmtPercent(s.patching.complianceRate, 0)} der Geräte ohne ausstehende Updates` : "keine Geräte mit Agent", ctx);
      factRow(doc, "Datensicherung", s.backups && s.backups.jobs ? `${s.backups.ok} von ${s.backups.runs} Läufen erfolgreich, ${s.backups.failed} fehlgeschlagen` : "keine überwachten Sicherungsjobs", ctx);
      factRow(doc, "Virenschutz", s.antivirus ? `${plural(s.antivirus.threatsMonth, "Fund", "Funde")} im Monat` : "keine überwachten Geräte", ctx);
    }
  }
  if (report.deadlines) {
    const d = report.deadlines;
    const over = d.items.filter((i) => i.daysLeft < 0).length;
    factRow(doc, `Fristen (${d.days} Tage)`, !d.available ? NO_DATA : d.items.length ? `${d.items.length}${over ? `, davon ${over} überfällig` : ""}` : "keine", ctx);
  }
  if (report.csat && report.csat.available) {
    const c = report.csat;
    factRow(doc, "Zufriedenheit (Durchschnitt)", c.average != null ? `${de(c.average, 1)} (${plural(c.answered, "Bewertung", "Bewertungen")})` : "noch keine Bewertung im Monat", ctx);
  }
}

// --- Tickets und SLA ------------------------------------------------------------------------------------
function ticketsSection(doc, report, ctx) {
  sectionTitle(doc, "Tickets und SLA", ctx);
  const t = report.tickets;
  doc.font(FONT).fontSize(9).fillColor(TEXT);
  const lines = [
    `Tickets: ${t.new} neu, ${t.closed} gelöst, ${t.openNow} zurzeit offen (Stand: Berichtserstellung, kein Monatswert)`,
    `Reaktionszeit (bis zur ersten Antwort): Median ${fmtHoursOrNone(report.responseTime.medianHours)}, 90.-Perzentil ${fmtHoursOrNone(report.responseTime.p90Hours)} (${report.responseTime.count} im Monat gelöste Tickets mit Reaktion)`,
    `Lösungszeit: Median ${fmtHoursOrNone(report.resolutionTime.medianHours)}, 90.-Perzentil ${fmtHoursOrNone(report.resolutionTime.p90Hours)} (${report.resolutionTime.count} im Monat gelöste Tickets)`,
  ];
  for (const line of lines) textLine(doc, line, ctx);
  doc.y += 2;

  // SLA-Einhaltung je Frist — Wort statt Farbe (kein ✓/✕ im PDF, siehe Kopfkommentar).
  for (const [label, s] of [["Reaktion", report.sla.response], ["Lösung", report.sla.resolve]]) {
    needSpace(doc, 34, ctx);
    doc.font(FONT_BOLD).fontSize(9).fillColor(TEXT).text(winAnsi(`SLA ${label}: ${fmtPercent(s.percent)} (${slaWord(s)})`), MARGIN, doc.y, { width: 505 });
    doc.font(FONT).fontSize(8.5).fillColor(MUTED).text(
      winAnsi(`${s.met} erfüllt, ${s.missed} verletzt von ${s.decided} entschiedenen Fristen (noch laufende Fristen zaehlen nicht mit)`),
      MARGIN, doc.y, { width: 505 }
    );
    doc.fillColor(TEXT).y += 2;
  }

  subTitle(doc, "Tickets im Monat", ctx, TABLE_KEEP);
  const withheld = report.tickets.withheld;
  if (!report.tickets.list.length && !(withheld && withheld.count)) {
    mutedLine(doc, "Keine Tickets im Monat.", ctx);
  } else {
    const ticketCtx = { ...ctx, columns: TICKET_COLUMNS };
    startTable(doc, TICKET_COLUMNS, ctx);
    for (const tk of report.tickets.list) {
      ensureSpace(doc, 24, ticketCtx);
      tableRow(doc, {
        number: `T-${tk.number}`, title: tk.title, category: tk.category || "-",
        priority: PRIORITY_LABELS[tk.priority] || tk.priority, status: STATUS_LABELS[tk.status] || tk.status,
        minutes: String(tk.minutes), billable: String(tk.billableMinutes),
      }, { columns: TICKET_COLUMNS });
    }
  }
  // Portal-Fassung: nicht einzeln aufgeführte Vorgänge als eine Sammelzeile (lib/monthly-report.js
  // portalVersion) -- die Minuten sind in den Summen oben enthalten.
  if (withheld && withheld.count) {
    needSpace(doc, 24, ctx);
    doc.font(FONT).fontSize(9).fillColor(MUTED).text(
      winAnsi(`${withheld.count} vertrauliche/interne ${withheld.count === 1 ? "Vorgang" : "Vorgänge"}, ${withheld.minutes} Min. (davon abrechenbar ${withheld.billableMinutes} Min.) -- nicht einzeln aufgeführt.`),
      MARGIN, doc.y + 4, { width: 505 }
    );
    doc.y += 12;
  }
}

// --- Zeiten ---------------------------------------------------------------------------------------------
function timesSection(doc, report, ctx) {
  sectionTitle(doc, "Zeiten", ctx);

  if (report.contracts.length) {
    subTitle(doc, "Verträge und Kontingent", ctx, TABLE_KEEP);
    const cCtx = { ...ctx, columns: CONTRACT_COLUMNS };
    startTable(doc, CONTRACT_COLUMNS, ctx);
    for (const c of report.contracts) {
      ensureSpace(doc, 24, cCtx);
      tableRow(doc, {
        name: `${c.name}${c.active ? "" : " (inaktiv)"}`,
        kind: KIND_LABELS[c.kind] || c.kind,
        usage: quotaText(c.usageInMonth),
        amount: c.amountInMonth != null ? fmtEuro(c.amountInMonth) : "-",
        renewal: c.renewsAt ? `${fmtDay(c.renewsAt)} (${RENEWAL_WORDS[c.renewalState] || ""})` : "-",
      }, { columns: CONTRACT_COLUMNS });
    }
    doc.y += 4;
  }

  subTitle(doc, "Tätigkeiten je Zeitart", ctx, TABLE_KEEP);
  if (!report.activities.types.length) {
    mutedLine(doc, "Keine Tätigkeiten im Monat.", ctx);
  } else {
    const typeCtx = { ...ctx, columns: ACTIVITY_COLUMNS };
    startTable(doc, ACTIVITY_COLUMNS, ctx);
    for (const g of report.activities.types) {
      ensureSpace(doc, 20, typeCtx);
      tableRow(doc, { who: "", code: g.code, label: g.label, billing: billingWord(g.billable), minutes: String(g.minutes), billed: g.billable ? String(g.billedMinutes) : "-" }, { columns: ACTIVITY_COLUMNS });
    }
    ensureSpace(doc, 20, typeCtx);
    tableRow(doc, {
      who: "", code: "", label: "Summe", billing: "",
      minutes: String(report.activities.totals.minutes), billed: String(report.activities.totals.billedMinutes),
    }, { bold: true, color: MUTED, columns: ACTIVITY_COLUMNS });
    doc.y += 4;
    doc.font(FONT).fontSize(8.5).fillColor(MUTED).text(
      winAnsi(`davon abrechenbar: ${fmtHoursFromMinutes(report.activities.totals.billableMinutes)}, ohne Berechnung: ${fmtHoursFromMinutes(report.activities.totals.nonBillableMinutes)}`),
      MARGIN, doc.y, { width: 505 }
    );
    doc.y += 12;
  }

  subTitle(doc, "Tätigkeiten je Mitarbeiter und Zeitart", ctx, TABLE_KEEP);
  if (!report.activities.byUser.length) {
    mutedLine(doc, "Keine Tätigkeiten im Monat.", ctx);
  } else {
    const empCtx = { ...ctx, columns: ACTIVITY_COLUMNS };
    startTable(doc, ACTIVITY_COLUMNS, ctx);
    const typeLabel = new Map(report.activities.types.map((g) => [g.code, g]));
    for (const u of report.activities.byUser) {
      ensureSpace(doc, 20, empCtx);
      tableRow(doc, { who: u.authorName, code: "", label: "", billing: "", minutes: String(u.minutes), billed: String(u.billedMinutes) }, { bold: true, columns: ACTIVITY_COLUMNS });
      for (const code of Object.keys(u.types)) {
        const cell = u.types[code];
        const g = typeLabel.get(code);
        ensureSpace(doc, 18, empCtx);
        tableRow(doc, {
          who: "", code, label: g ? g.label : code, billing: g ? billingWord(g.billable) : "",
          minutes: String(cell.minutes), billed: g && g.billable ? String(cell.billedMinutes) : "-",
        }, { color: MUTED, columns: ACTIVITY_COLUMNS });
      }
    }
    doc.y += 4;
  }
}

// --- Verfügbarkeit (status) -------------------------------------------------------------------------------
function availabilitySection(doc, report, ctx) {
  const a = report.availability;
  if (!a) return;
  sectionTitle(doc, "Verfügbarkeit", ctx, TABLE_KEEP + 20);
  if (!a.available) return mutedLine(doc, `${NO_DATA}: ${CR.reasonText(a.reason)}.`, ctx);
  if (!a.monitors.length) return mutedLine(doc, "Für diesen Kunden sind keine überwachten Dienste eingerichtet.", ctx);
  textLine(doc, `Gesamtverfügbarkeit: ${fmtPercent(a.total.availabilityPercent, 2)}, ${plural(a.total.incidents, "Störung", "Störungen")}, ${a.total.downMinutes} Min. Ausfall (${a.total.monitors} überwachte ${a.total.monitors === 1 ? "Dienst" : "Dienste"})`, ctx, { bold: true });
  const aCtx = { ...ctx, columns: AVAILABILITY_COLUMNS };
  startTable(doc, AVAILABILITY_COLUMNS, ctx);
  for (const m of a.monitors) {
    ensureSpace(doc, 22, aCtx);
    tableRow(doc, {
      name: m.name, kind: MONITOR_KIND_LABELS[m.kind] || m.kind, percent: fmtPercent(m.availabilityPercent, 2),
      incidents: String(m.incidents), down: String(m.downMinutes), longest: String(m.longestMinutes),
    }, { columns: AVAILABILITY_COLUMNS });
  }
  doc.y += 4;
  return undefined;
}

// --- Geräte und Sicherheit (doku) ---------------------------------------------------------------------------
function securitySection(doc, report, ctx) {
  const s = report.security;
  if (!s) return;
  sectionTitle(doc, "Geräte und Sicherheit", ctx);
  if (!s.available) return mutedLine(doc, `${NO_DATA}: ${CR.reasonText(s.reason)}.`, ctx);
  const d = s.devices;
  const p = s.patching;
  const parts = (...xs) => xs.filter(Boolean).join(", ");
  factRow(doc, "Geräte", d.total != null
    ? `${d.total} gesamt, ${d.withAgent} mit Agent${d.agents ? ` (${d.online} online, ${d.offline} offline${d.unknown ? `, ${d.unknown} ohne Meldung` : ""})` : ""}${d.orphaned ? `; ${d.orphaned} ohne Agent` : ""}`
    : `${d.agents} mit Agent (${d.online} online, ${d.offline} offline)`, ctx);
  factRow(doc, "Patch-Stand", p.devicesTotal
    ? `${fmtPercent(p.complianceRate, 0)} der Geräte ohne ausstehende Updates (${p.devicesCompliant} von ${p.devicesTotal}); ${parts(`${p.installedMonth} Updates im Monat installiert`, `${p.open} ausstehend${p.critical ? ` (${p.critical} kritisch)` : ""}`, `${p.failed} fehlgeschlagen`)}`
    : "keine Geräte mit Agent", ctx);
  const b = s.backups;
  factRow(doc, "Datensicherung", b && b.jobs
    ? `${plural(b.runs, "Lauf", "Läufe")} im Monat: ${b.ok} erfolgreich, ${b.warning} mit Warnung, ${b.failed} fehlgeschlagen${b.rate != null ? ` (${b.rate} % erfolgreich)` : ""}; ${b.problems ? `${plural(b.problems, "Job", "Jobs")} mit Problemen` : "alle Jobs in Ordnung"} (Stand heute)`
    : "keine überwachten Sicherungsjobs", ctx);
  const av = s.antivirus;
  factRow(doc, "Virenschutz", av
    ? `${av.protected} von ${av.devices} ${av.devices === 1 ? "Gerät" : "Geräten"} wirksam geschützt, ${av.noEffective} ohne wirksamen Schutz${av.outdated ? `, ${av.outdated} mit veralteten Signaturen` : ""}; ${plural(av.threatsMonth, "Fund", "Funde")} im Monat${av.threatsMonth ? (av.threatsOpen ? ` (${av.threatsOpen} nicht beseitigt)` : " (alle beseitigt)") : ""}`
    : "keine überwachten Geräte", ctx);
  const sev = Object.entries(s.alerts.bySeverityOpen).map(([k, n]) => `${n} ${SEVERITY_WORDS[k] || k}`).join(", ");
  factRow(doc, "Offene Alarme am Monatsende", s.alerts.openAtMonthEnd == null ? "keine Daten" : `${s.alerts.openAtMonthEnd}${sev ? ` (${sev})` : ""}; im Monat geöffnet: ${s.alerts.openedInMonth}`, ctx);
  grundschutzBlock(doc, s.grundschutz, ctx);
  return undefined;
}

// Sicherheits-Grundschutz (doku Paket G2): Prozentwert und je Vorgabe die Geräteanzahl erfüllt/abweichend/
// unbekannt — der Stand des letzten Abgleichs, nicht des Monats. Ohne Vorgaben beim Kunden kein Block.
function grundschutzBlock(doc, g, ctx) {
  if (!g) return;
  subTitle(doc, "Sicherheits-Grundschutz", ctx, TABLE_KEEP + 20);
  const stand = g.checkedDay ? `; Stand ${fmtDay(g.checkedDay)}` : "";
  textLine(doc, g.percent == null
    ? `Noch kein Befund (${g.unknown} Prüfungen unbekannt)${stand}`
    : `${g.percent} % der geprüften Vorgaben erfüllt (${g.ok} erfüllt, ${g.deviation} abweichend, ${g.unknown} unbekannt)${g.high ? `, davon ${plural(g.high, "Abweichung", "Abweichungen")} mit Schwere hoch` : ""}${stand}`, ctx);
  if (g.rules.length) {
    const gCtx = { ...ctx, columns: GRUNDSCHUTZ_COLUMNS };
    startTable(doc, GRUNDSCHUTZ_COLUMNS, ctx);
    for (const r of g.rules) {
      ensureSpace(doc, 20, gCtx);
      tableRow(doc, { label: r.label, ok: String(r.ok), deviation: String(r.deviation), unknown: String(r.unknown) }, { columns: GRUNDSCHUTZ_COLUMNS });
    }
    doc.y += 2;
  }
  mutedLine(doc, "Zahlen je Vorgabe: Geräte. „Unbekannt“ heißt: der Agent liefert das Feld noch nicht (ab Agent-Version 2.8) oder es gibt keinen aktuellen Messwert; unbekannt zählt nicht in den Prozentwert.", ctx);
}

// --- Fristen (doku + Verträge) ------------------------------------------------------------------------------
function deadlinesSection(doc, report, ctx) {
  const d = report.deadlines;
  if (!d) return;
  sectionTitle(doc, "Fristen", ctx, TABLE_KEEP);
  if (!d.available) return mutedLine(doc, `${NO_DATA}: ${CR.reasonText(d.sources && d.sources.doku ? d.sources.doku.reason : "fehler")}.`, ctx);
  if (!d.items.length) mutedLine(doc, `Keine Fristen in den nächsten ${d.days} Tagen.`, ctx);
  else {
    const dCtx = { ...ctx, columns: DEADLINE_COLUMNS };
    startTable(doc, DEADLINE_COLUMNS, ctx);
    for (const it of d.items) {
      ensureSpace(doc, 22, dCtx);
      tableRow(doc, { kind: deadlineKind(it.kind), title: it.title, due: fmtDay(it.due), rest: restWord(it.daysLeft) }, { columns: DEADLINE_COLUMNS });
    }
    doc.y += 4;
  }
  if (d.sources && d.sources.doku && !d.sources.doku.available) mutedLine(doc, `Fristen aus der Dokumentation: ${NO_DATA}.`, ctx);
  return undefined;
}

// --- Zufriedenheit (CSAT, nur wenn es die Auswertung gibt) ----------------------------------------------------
function csatSection(doc, report, ctx) {
  const c = report.csat;
  if (!c) return;
  sectionTitle(doc, "Zufriedenheit", ctx);
  if (!c.available) return mutedLine(doc, `${NO_DATA}: ${CR.reasonText(c.reason)}.`, ctx);
  if (c.average == null) return mutedLine(doc, `Im Monat liegt noch keine Bewertung vor${c.requested ? ` (${plural(c.requested, "Anfrage", "Anfragen")} verschickt)` : ""}.`, ctx);
  textLine(doc, `Durchschnitt: ${de(c.average, 1)} aus ${plural(c.answered, "Bewertung", "Bewertungen")}${c.responseRate != null ? `, Antwortquote ${fmtPercent(c.responseRate, 0)}` : ""}`, ctx, { bold: true });
  const dist = Object.entries(c.distribution).sort((x, y) => Number(y[0]) - Number(x[0])).map(([k, n]) => `${k} Punkte: ${n}`);
  if (dist.length) mutedLine(doc, `Verteilung: ${dist.join(", ")}`, ctx);
  return undefined;
}

function notesSection(doc, report, ctx) {
  if (!report.notes || !report.notes.length) return;
  sectionTitle(doc, "Hinweise", ctx);
  for (const n of report.notes) {
    needSpace(doc, 24, ctx);
    doc.font(FONT).fontSize(8.5).fillColor(MUTED).text(winAnsi(`- ${n}`), MARGIN, doc.y, { width: 505 });
    doc.fillColor(TEXT).y += 3;
  }
}

function render(doc, report, { brandName = "", branding = null, drawLogos = null } = {}) {
  const ctx = { title: "Monatsbericht", brandName, subtitle: report.customer.name, metaLine: report.monthLabel, branding, drawLogos };
  headerBand(doc, ctx);

  // Deckblatt: Kunde, Zeitraum, Ansprechpartner, Erstellungszeitpunkt.
  factRow(doc, "Kunde", report.customer.name, ctx, [100, 405]);
  factRow(doc, "Ansprechpartner", report.customer.contactName || "-", ctx, [100, 405]);
  factRow(doc, "Zeitraum", `${fmtDay(report.from)} - ${fmtDay(report.to)} (${report.monthLabel})`, ctx, [100, 405]);
  factRow(doc, "Erstellt am", new Date(report.generatedAt).toLocaleString("de-DE", { timeZone: TZ }), ctx, [100, 405]);

  summarySection(doc, report, ctx);
  ticketsSection(doc, report, ctx);
  timesSection(doc, report, ctx);
  availabilitySection(doc, report, ctx);
  securitySection(doc, report, ctx);
  deadlinesSection(doc, report, ctx);
  csatSection(doc, report, ctx);
  notesSection(doc, report, ctx);

  // Seitenzahlen über alle gepufferten Seiten (siehe lib/nachweis-pdf.js für die Begründung:
  // bufferPages muss beim Anlegen des Dokuments gesetzt sein).
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(FONT).fontSize(8).fillColor(MUTED).text(
      winAnsi(`Seite ${i + 1} von ${range.count}`),
      MARGIN, doc.page.height - MARGIN + 6,
      { width: doc.page.width - 2 * MARGIN, align: "right", lineBreak: false }
    );
    doc.page.margins.bottom = bottom;
  }
  doc.flushPages();
  return range.count;
}

module.exports = {
  render, restWord, deadlineKind, TABLE_KEEP,
  // Für die Umbruchprüfung (test/customer-report.test.js): jeder Abschnitt einzeln, an beliebiger Stelle der Seite begonnen.
  sections: { summarySection, ticketsSection, timesSection, availabilitySection, securitySection, deadlinesSection, csatSection, notesSection },
  COLUMN_SETS: { tickets: TICKET_COLUMNS, activity: ACTIVITY_COLUMNS, contract: CONTRACT_COLUMNS, availability: AVAILABILITY_COLUMNS, deadline: DEADLINE_COLUMNS, grundschutz: GRUNDSCHUTZ_COLUMNS },
};
