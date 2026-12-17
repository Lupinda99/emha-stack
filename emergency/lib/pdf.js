// Offline-PDF des Notfallhandbuchs (Paket K, 2026-09-24, docs/module/emergency.md „Offline-PDF") —
// für den Ordner im Serverraum, falls im Ernstfall kein Rechner mehr läuft. Baut auf demselben
// Muster wie doku/server.js (pdfNewDoc/pdfHeaderBand/pdfFooter/pdfSectionHeading/pdfTable): DejaVu
// Sans (echtes Unicode-TTF, siehe Dockerfile) statt pdfkits eingebauter "Helvetica", Kopfband mit
// Logos über lib/stack-branding.js' drawLogos(). Hochformat, nicht Querformat wie doku: hier ist es
// Fließtext (Sofortmaßnahmen, Eskalation), keine breiten Datensatztabellen.
//
// pdfkit-Falle (siehe Auftrag): nach `pdfTable()` steht doc.x auf der letzten Spalte — jede
// Überschrift danach setzt doc.x deshalb selbst zurück auf den Rand, bevor sie schreibt.
"use strict";

const PDFDocument = require("pdfkit");
const { drawLogos } = require("@emha/stack-core/stack-branding");
const { appName } = require("@emha/stack-core/app-names");

const PDF_ACCENT = "#7a1220"; // Rot wie die Notfallkarte ("Sofort anrufen") — bewusst nur im Kopf/als Akzent, nicht als generische Markenfarbe.
const PDF_ACCENT_LIGHT = "#eccdd1";
const PDF_TEXT = "#171b20";
const PDF_MUTED = "#586573";
const PDF_BORDER = "#dce2e8";
const PDF_MARGIN = 40;
const PDF_FONT_DIR = "/usr/share/fonts/dejavu";

function pdfNewDoc() {
  const doc = new PDFDocument({ size: "A4", layout: "portrait", margin: PDF_MARGIN, bufferPages: true });
  doc.registerFont("Body", `${PDF_FONT_DIR}/DejaVuSans.ttf`);
  doc.registerFont("Body-Bold", `${PDF_FONT_DIR}/DejaVuSans-Bold.ttf`);
  return doc;
}

function pdfHeaderBand(doc, title, subtitle) {
  const pageWidth = doc.page.width;
  doc.rect(0, 0, pageWidth, 76).fill(PDF_ACCENT);
  const logos = drawLogos(doc, doc.stackBranding, { x: PDF_MARGIN, y: 12, width: pageWidth - PDF_MARGIN * 2, height: 52 });
  const textX = PDF_MARGIN + logos.leftWidth;
  const textW = pageWidth - PDF_MARGIN * 2 - logos.leftWidth - logos.rightWidth;
  doc.fillColor("white").font("Body-Bold").fontSize(11).text((doc.stackBranding && doc.stackBranding.companyName) || "", textX, 22, { lineBreak: false, width: textW, ellipsis: true });
  doc.font("Body").fontSize(9).fillColor(PDF_ACCENT_LIGHT).text(subtitle, textX, 38, { lineBreak: false, width: textW, ellipsis: true });
  doc.fillColor(PDF_TEXT).font("Body-Bold").fontSize(16).text(title, PDF_MARGIN, 100, { width: pageWidth - PDF_MARGIN * 2 });
  doc.moveDown(0.5);
  doc.moveTo(PDF_MARGIN, doc.y).lineTo(pageWidth - PDF_MARGIN, doc.y).strokeColor(PDF_BORDER).lineWidth(1).stroke();
  doc.moveDown(0.5);
  doc.x = PDF_MARGIN;
}

function pdfFooter(doc) {
  const pageWidth = doc.page.width;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const footerY = doc.page.height - 34;
    doc.moveTo(PDF_MARGIN, footerY).lineTo(pageWidth - PDF_MARGIN, footerY).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
    doc.font("Body").fontSize(8).fillColor(PDF_MUTED);
    doc.text(`Generiert am ${new Date().toLocaleDateString("de-DE")}`, PDF_MARGIN, footerY + 7, { lineBreak: false });
    const pageLabel = `Seite ${i - range.start + 1} / ${range.count}`;
    doc.text(pageLabel, pageWidth - PDF_MARGIN - doc.widthOfString(pageLabel), footerY + 7, { lineBreak: false });
  }
}

function pdfSectionHeading(doc, label) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - 60) doc.addPage();
  doc.moveDown(0.8);
  doc.x = PDF_MARGIN; // siehe Dateikopf: nach einer Tabelle steht doc.x sonst noch in der letzten Spalte.
  doc.font("Body-Bold").fontSize(12).fillColor(PDF_ACCENT).text(label);
  doc.moveDown(0.15);
  doc.moveTo(PDF_MARGIN, doc.y).lineTo(doc.page.width - PDF_MARGIN, doc.y).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
  doc.moveDown(0.35);
  doc.x = PDF_MARGIN;
}

function pdfSubHeading(doc, label) {
  if (doc.y > doc.page.height - doc.page.margins.bottom - 40) doc.addPage();
  doc.x = PDF_MARGIN;
  doc.moveDown(0.3);
  doc.font("Body-Bold").fontSize(10).fillColor(PDF_TEXT).text(label);
  doc.moveDown(0.15);
  doc.x = PDF_MARGIN;
}

// Minimal manuell paginierte Tabelle, wie doku/server.js' pdfTable — pdfkit hat keine eigene.
function pdfTable(doc, { columns, rows, emptyText = "Keine Einträge." }) {
  const width = doc.page.width - PDF_MARGIN * 2;
  const x = PDF_MARGIN;
  const totalWeight = columns.reduce((s, c) => s + c.weight, 0);
  const colWidths = columns.map((c) => (c.weight / totalWeight) * width);
  const cellPad = 6;

  function drawHeaderRow() {
    doc.x = x;
    doc.font("Body-Bold").fontSize(8).fillColor(PDF_ACCENT);
    const top = doc.y;
    let cx = x;
    let tallest = 0;
    columns.forEach((c, i) => {
      doc.text(c.label.toUpperCase(), cx, top, { width: colWidths[i] - cellPad });
      tallest = Math.max(tallest, doc.heightOfString(c.label.toUpperCase(), { width: colWidths[i] - cellPad }));
      cx += colWidths[i];
    });
    doc.x = x;
    doc.y = top + tallest;
    doc.moveDown(0.4);
    doc.moveTo(x, doc.y).lineTo(x + width, doc.y).strokeColor(PDF_BORDER).lineWidth(0.75).stroke();
    doc.moveDown(0.25);
  }

  if (rows.length === 0) {
    doc.x = x;
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(emptyText);
    doc.moveDown(0.5);
    doc.x = x;
    return;
  }

  drawHeaderRow();
  for (const row of rows) {
    const cellTexts = row.map((v) => (v === null || v === undefined || v === "" ? "—" : String(v)));
    doc.font("Body").fontSize(8.5);
    const cellHeights = cellTexts.map((t, i) => doc.heightOfString(t, { width: colWidths[i] - cellPad }));
    const rowHeight = Math.max(...cellHeights, 11);
    if (doc.y + rowHeight + 8 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      drawHeaderRow();
    }
    const rowTop = doc.y;
    let cx = x;
    doc.font("Body").fontSize(8.5).fillColor(PDF_TEXT);
    cellTexts.forEach((t, i) => {
      doc.text(t, cx, rowTop, { width: colWidths[i] - cellPad });
      cx += colWidths[i];
    });
    doc.y = rowTop + rowHeight + 6;
    doc.moveTo(x, doc.y - 3).lineTo(x + width, doc.y - 3).strokeColor(PDF_BORDER).lineWidth(0.4).stroke();
  }
  doc.x = x;
  doc.moveDown(0.4);
}

function pdfToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

// Mehrzeilige Felder (eine Zeile je Schritt, wie im Formular): als nummerierte Liste.
function numberedLines(doc, text, { fontSize = 9, gap = 2 } = {}) {
  const items = String(text || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (items.length === 0) {
    doc.font("Body").fontSize(fontSize).fillColor(PDF_MUTED).text("—");
    return;
  }
  const width = doc.page.width - PDF_MARGIN * 2;
  items.forEach((line, i) => {
    if (doc.y > doc.page.height - doc.page.margins.bottom - 30) doc.addPage();
    doc.x = PDF_MARGIN;
    doc.font("Body").fontSize(fontSize).fillColor(PDF_TEXT).text(`${i + 1}. ${line}`, PDF_MARGIN, doc.y, { width });
    doc.moveDown(gap / 10);
  });
}

// --- Handbuch-PDF --------------------------------------------------------------------------------
// `branding`: { company, customer, companyName } — wie lib/stack-branding.js' load() liefert, plus
// dem Firmennamen aus der Umgebung (emergency hat keine eigene Kopie von lib/stack-mail.js). Fehlt
// beides (kein settings/customers erreichbar), bleibt das Kopfband trotzdem lesbar — nur ohne Logo.
// `releaseNote` (E1): Freigabestatus auf dem Deckblatt — „Freigegebene Fassung v3 …“ oder
// „Entwurf — geändert seit Freigabe …“. `standDate`: bei einer festgeschriebenen Fassung deren
// Freigabezeitpunkt statt „heute“.
// `withRevisions: false` lässt den Anhang „Änderungsprotokoll“ ganz weg -- für die Fassung im
// Kundenportal (Tiefe-Runde portal-inhalte), die keine Mitarbeiternamen aus dem Protokoll zeigt.
// emergency-tiefe (BSI 200-4/NIS2): `alarm`, `profile`/`dutyMatrix`/`disclaimer`, `processes`/
// `biaFindings`, `exercises`/`exerciseStatus` (aus server.js pdfPartsOf). Fehlen sie (Fassung von
// vor dieser Runde), bleiben die Kapitel weg.
async function buildHandbookPdf({ customer, contacts, systems, scenarios, meta, revisions, scenarioKindLabel, branding, releaseNote = "", standDate = null, withRevisions = true, alarm, profile, dutyMatrix, disclaimer = "", processes, biaFindings = [], exercises, exerciseStatus = null }) {
  const doc = pdfNewDoc();
  doc.stackBranding = branding || null;
  const bufferPromise = pdfToBuffer(doc);
  const today = (standDate || new Date()).toLocaleDateString("de-DE");

  // --- Deckblatt ---
  pdfHeaderBand(doc, "IT-Notfallhandbuch", customer.name);
  doc.moveDown(1);
  doc.font("Body-Bold").fontSize(11).fillColor(PDF_TEXT).text(`Stand: ${today}`);
  if (releaseNote) {
    doc.x = PDF_MARGIN;
    doc.font("Body").fontSize(9.5).fillColor(PDF_MUTED).text(releaseNote, { width: doc.page.width - PDF_MARGIN * 2 });
  }
  doc.moveDown(0.6);
  const coverRows = [
    ["Version", meta.version || "—"],
    ["Gültig bis", meta.valid_until ? new Date(meta.valid_until + "T00:00:00").toLocaleDateString("de-DE") : "—"],
    ["Freigegeben durch", meta.approved_by || "—"],
    ["Letzte Prüfung", meta.last_reviewed_at ? new Date(meta.last_reviewed_at).toLocaleDateString("de-DE") : "—"],
    ["Aufbewahrungsort (gedruckte Fassung)", meta.storage_note || "—"],
  ];
  doc.font("Body").fontSize(10);
  for (const [label, value] of coverRows) {
    doc.x = PDF_MARGIN;
    doc.font("Body-Bold").fontSize(9.5).fillColor(PDF_MUTED).text(label, { continued: false });
    doc.font("Body").fontSize(10.5).fillColor(PDF_TEXT).text(value);
    doc.moveDown(0.3);
  }
  if (meta.custom_intro && meta.custom_intro.trim()) {
    doc.moveDown(0.4);
    doc.x = PDF_MARGIN;
    doc.font("Body").fontSize(9.5).fillColor(PDF_TEXT).text(meta.custom_intro.trim(), { width: doc.page.width - PDF_MARGIN * 2 });
  }

  // --- Kontakte: Anrufliste, Telefonnummern groß und gut lesbar (Auftrag Punkt 3) ---
  pdfSectionHeading(doc, "Kontakte");
  if (contacts.length === 0) {
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text("Keine Kontakte erfasst.");
  }
  contacts.forEach((c, i) => {
    if (doc.y > doc.page.height - doc.page.margins.bottom - 60) doc.addPage();
    doc.x = PDF_MARGIN;
    const width = doc.page.width - PDF_MARGIN * 2;
    doc.font("Body-Bold").fontSize(10).fillColor(PDF_TEXT).text(`${i + 1}. ${c.name}${c.is_primary ? " (Hauptkontakt)" : ""}`, { width, continued: false });
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(c.role + (c.availability ? ` · ${c.availability}` : ""), { width });
    doc.moveDown(0.15);
    doc.font("Body-Bold").fontSize(16).fillColor(PDF_ACCENT).text(c.phone || "—", { width });
    if (c.phone_alt) doc.font("Body").fontSize(10).fillColor(PDF_TEXT).text(`Alternativ: ${c.phone_alt}`, { width });
    if (c.email) doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(c.email, { width });
    doc.moveDown(0.5);
    doc.x = PDF_MARGIN;
    doc.moveTo(PDF_MARGIN, doc.y).lineTo(doc.page.width - PDF_MARGIN, doc.y).strokeColor(PDF_BORDER).lineWidth(0.4).stroke();
    doc.moveDown(0.4);
  });

  const fullWidth = () => doc.page.width - PDF_MARGIN * 2;
  const para = (text, { color = PDF_TEXT, size = 9, bold = false } = {}) => {
    doc.x = PDF_MARGIN;
    doc.font(bold ? "Body-Bold" : "Body").fontSize(size).fillColor(color).text(text, { width: fullWidth() });
  };
  const label = (text, color = PDF_MUTED) => {
    doc.x = PDF_MARGIN;
    doc.font("Body-Bold").fontSize(8.5).fillColor(color).text(text);
  };
  const hours = (v) => (v == null ? "—" : `${String(v).replace(".", ",")} h`);

  // --- Alarmierung und Eskalation (BSI 200-4: Störung → Notfall → Krise) ---
  if (alarm !== undefined) {
    pdfSectionHeading(doc, "Alarmierung und Eskalation");
    const defined = (alarm || []).filter((l) => l.defined || (l.chain || []).length > 0);
    if (defined.length === 0) para("Noch keine Alarmierungsstufen festgelegt.", { color: PDF_MUTED });
    for (const l of defined) {
      pdfSubHeading(doc, `Stufe: ${l.label || l.level}`);
      if (l.criteria) {
        label("Woran erkennbar");
        numberedLines(doc, l.criteria);
      }
      if (l.decidedBy) para(`Wer ruft aus: ${l.decidedBy}`, { color: PDF_MUTED });
      if (l.actions) {
        label("Was dann passiert");
        numberedLines(doc, l.actions);
      }
      if ((l.chain || []).length) {
        label("Alarmierungskette (in dieser Reihenfolge)", PDF_ACCENT);
        pdfTable(doc, {
          columns: [
            { label: "Nr.", weight: 0.6 },
            { label: "Rolle / Name", weight: 3 },
            { label: "Telefon", weight: 2.2 },
            { label: "Erreichbar", weight: 2.4 },
          ],
          rows: l.chain.map((c, i) => [
            i + 1,
            `${c.role ? `${c.role}: ` : ""}${c.name}`,
            c.phone + (c.phoneAlt ? ` / ${c.phoneAlt}` : ""),
            [c.reachMinutes != null ? `binnen ${c.reachMinutes} min` : "", c.availability, c.note].filter(Boolean).join(" · "),
          ]),
        });
      }
    }
  }

  // --- Meldepflichten (DSGVO, NIS2, Versicherung) ---
  if (dutyMatrix !== undefined) {
    pdfSectionHeading(doc, "Meldepflichten und Fristen");
    if (disclaimer) para(disclaimer, { color: PDF_MUTED, size: 8 });
    doc.moveDown(0.3);
    const p = profile || {};
    const facts = [
      ["NIS2-Einstufung", `${p.nis2Label || "noch nicht eingestuft"}${p.kritis ? " · KRITIS-Betreiber" : ""}`],
      ["Datenschutz-Aufsicht", p.dpaName ? `${p.dpaName}${p.dpaUrl ? ` (${p.dpaUrl})` : ""}` : "nicht hinterlegt"],
      ["Cyberversicherung", p.insurer ? `${p.insurer}${p.insurancePolicy ? `, Police ${p.insurancePolicy}` : ""}${p.insuranceHotline ? `, Hotline ${p.insuranceHotline}` : ""}${p.insuranceDeadlineHours != null ? `, Meldefrist ${hours(p.insuranceDeadlineHours)}` : ""}` : "keine hinterlegt"],
    ];
    if (p.dpaContact) facts.splice(2, 0, ["Hinweis Aufsicht", p.dpaContact]);
    for (const [k, v] of facts) {
      doc.x = PDF_MARGIN;
      doc.font("Body-Bold").fontSize(8.5).fillColor(PDF_MUTED).text(k);
      doc.font("Body").fontSize(9.5).fillColor(PDF_TEXT).text(v, { width: fullWidth() });
      doc.moveDown(0.2);
    }
    para("Die Fristen laufen ab Kenntnis des Vorfalls. Kenntnisnahme sofort mit Uhrzeit notieren.", { bold: true, size: 9 });
    doc.moveDown(0.3);
    pdfTable(doc, {
      columns: [
        { label: "Meldung", weight: 3 },
        { label: "An", weight: 2.4 },
        { label: "Frist", weight: 1.6 },
        { label: "Wann", weight: 2 },
        { label: "Grundlage", weight: 1.6 },
      ],
      rows: (dutyMatrix || []).map((d) => [
        d.label + (d.applies ? (d.check ? " (Einstufung prüfen)" : "") : " — entfällt"),
        [d.recipient, d.channel].filter(Boolean).join(" · "),
        d.deadlineText,
        d.applies ? d.triggerLabel : d.reason,
        d.legalBasis,
      ]),
      emptyText: "Keine Meldepflichten hinterlegt.",
    });
  }

  // --- Geschäftsprozesse (BIA light), vor den Systemen ---
  if (processes !== undefined) {
    pdfSectionHeading(doc, "Geschäftsprozesse und tolerierbare Ausfallzeiten");
    para("MTPD = maximal tolerierbare Ausfallzeit des Prozesses; RTO-/RPO-Ziel = bis wann die Systeme wieder laufen müssen bzw. wie viel Datenverlust höchstens hinnehmbar ist.", { color: PDF_MUTED, size: 8.5 });
    doc.moveDown(0.3);
    pdfTable(doc, {
      columns: [
        { label: "Prozess", weight: 3 },
        { label: "Krit.", weight: 1 },
        { label: "MTPD", weight: 1 },
        { label: "RTO-/RPO-Ziel", weight: 1.7 },
        { label: "Systeme", weight: 3 },
      ],
      rows: (processes || []).map((pr) => [
        pr.name + (pr.ownerName ? `\nverantwortlich: ${pr.ownerName}` : ""),
        pr.criticality,
        hours(pr.mtpd_hours),
        `${hours(pr.rto_target_hours)} / ${hours(pr.rpo_target_hours)}`,
        (pr.systemNames || []).join(", "),
      ]),
      emptyText: "Keine Geschäftsprozesse erfasst.",
    });
    for (const pr of processes || []) {
      if (!pr.emergency_operation) continue;
      pdfSubHeading(doc, `Notbetrieb: ${pr.name}`);
      numberedLines(doc, pr.emergency_operation);
    }
    if (biaFindings.length) {
      label("Prüfung Wiederanlauf gegen Prozesse", PDF_ACCENT);
      for (const f of biaFindings) para(`${f.severity === "warn" ? "! " : "i "}${f.text}`, { size: 8.5 });
    }
  }

  // --- Kritische Systeme mit Wiederanlaufplan ---
  // Kopfzeilen bewusst kurz (Live-Test-Befund, Zusatz zu K2): "Reihenfolge" und "Kritikalität" sind
  // je einzelnes Wort breiter als ihre Spalte (fontSize 8, GROSSBUCHSTABEN aus pdfTable) und pdfkit
  // bricht ein zu breites Wort mitten im Wort statt es zu kürzen ("REIHENF/OLGE", "KRITIKALITÄ/T").
  // Kürzere Beschriftung statt noch mehr Gewicht: die volle Bezeichnung steht ohnehin in der
  // Vorschau/Tabellenüberschrift "Kritische Systeme — Wiederanlaufplan" direkt darüber.
  pdfSectionHeading(doc, "Kritische Systeme — Wiederanlaufplan");
  pdfTable(doc, {
    columns: [
      { label: "Nr.", weight: 0.7 },
      { label: "System", weight: 3 },
      { label: "Art", weight: 1.4 },
      { label: "Krit.", weight: 1 },
      { label: "Standort", weight: 2 },
      { label: "RTO / RPO", weight: 1.9 },
    ],
    rows: systems.map((s, i) => [i + 1, s.name, s.kind, s.criticality, s.location, `${s.rto_hours != null ? s.rto_hours + " h" : "—"} / ${s.rpo_hours != null ? s.rpo_hours + " h" : "—"}`]),
    emptyText: "Keine Systeme erfasst.",
  });
  for (const s of systems) {
    if (!s.recovery_steps && !s.depends_on && !s.backup_location && !s.notes) continue;
    pdfSubHeading(doc, s.name);
    if (s.depends_on) { doc.x = PDF_MARGIN; doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(`Abhängig von: ${s.depends_on}`, { width: doc.page.width - PDF_MARGIN * 2 }); }
    if (s.backup_location) { doc.x = PDF_MARGIN; doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(`Sicherungsort: ${s.backup_location}`, { width: doc.page.width - PDF_MARGIN * 2 }); }
    if (s.backup_interval_hours != null) { doc.x = PDF_MARGIN; doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text(`Sicherungsintervall: ${String(s.backup_interval_hours).replace(".", ",")} h`, { width: doc.page.width - PDF_MARGIN * 2 }); }
    if (s.recovery_steps) numberedLines(doc, s.recovery_steps);
    if (s.notes) { doc.x = PDF_MARGIN; doc.font("Body").fontSize(9).fillColor(PDF_TEXT).text(s.notes, { width: doc.page.width - PDF_MARGIN * 2 }); }
  }

  // --- Szenarien ---
  pdfSectionHeading(doc, "Szenarien");
  if (scenarios.length === 0) {
    doc.font("Body").fontSize(9).fillColor(PDF_MUTED).text("Keine Szenarien erfasst.");
  }
  for (const s of scenarios) {
    pdfSubHeading(doc, `${s.title} (${scenarioKindLabel ? scenarioKindLabel(s.kind) : s.kind})`);
    doc.x = PDF_MARGIN;
    doc.font("Body-Bold").fontSize(8.5).fillColor(PDF_MUTED).text("Sofortmaßnahmen");
    numberedLines(doc, s.immediate_steps);
    if (s.dont_do) {
      doc.x = PDF_MARGIN;
      doc.font("Body-Bold").fontSize(8.5).fillColor(PDF_ACCENT).text("Auf keinen Fall");
      numberedLines(doc, s.dont_do);
    }
    if (s.escalation) {
      doc.x = PDF_MARGIN;
      doc.font("Body-Bold").fontSize(8.5).fillColor(PDF_MUTED).text("Eskalation");
      doc.font("Body").fontSize(9).fillColor(PDF_TEXT).text(s.escalation, { width: doc.page.width - PDF_MARGIN * 2 });
    }
    doc.moveDown(0.3);
  }

  // --- Übungen mit Nachweis ---
  if (exercises !== undefined) {
    pdfSectionHeading(doc, "Übungen und Tests (Nachweis)");
    const st = exerciseStatus;
    if (st) {
      const fmt = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("de-DE") : "—");
      para(
        st.lastPerformed
          ? `Letzte Übung: ${fmt(st.lastPerformed)} · nächste fällig: ${fmt(st.nextDue)}${st.state === "due" ? " (überfällig)" : ""}`
          : `Noch keine Übung durchgeführt${st.planned ? ` · geplant: ${fmt(st.planned)}` : ""}`,
        { bold: true, size: 9.5 }
      );
      doc.moveDown(0.3);
    }
    pdfTable(doc, {
      columns: [
        { label: "Datum", weight: 1.4 },
        { label: "Übung", weight: 3.2 },
        { label: "Teilnehmende", weight: 2.2 },
        { label: "Ergebnis", weight: 1.4 },
        { label: "Maßnahmen", weight: 3 },
      ],
      rows: (exercises || []).map((e) => [
        e.performed_on ? new Date(`${e.performed_on}T00:00:00`).toLocaleDateString("de-DE") : `geplant ${e.planned_on ? new Date(`${e.planned_on}T00:00:00`).toLocaleDateString("de-DE") : ""}`,
        `${e.kindLabel || e.kind}: ${e.title}${e.scenarioTitle ? ` (${e.scenarioTitle})` : ""}${e.run_url ? `\nDurchlauf in ${appName("runbooks")}` : ""}`,
        e.participants,
        e.resultLabel,
        [e.measures, e.measures_due ? `bis ${new Date(`${e.measures_due}T00:00:00`).toLocaleDateString("de-DE")}${Number(e.measures_done) ? " (erledigt)" : ""}` : ""].filter(Boolean).join("\n"),
      ]),
      emptyText: "Keine Übungen erfasst.",
    });
  }

  // --- Anhang: Änderungsprotokoll (letzte 50, wie im Handbuch-Reiter) ---
  if (withRevisions) {
    pdfSectionHeading(doc, "Anhang: Änderungsprotokoll");
    pdfTable(doc, {
      columns: [
        { label: "Datum", weight: 1.6 },
        { label: "Person", weight: 1.6 },
        { label: "Änderung", weight: 4 },
      ],
      rows: (revisions || []).slice(0, 50).map((r) => [new Date(r.created_at).toLocaleString("de-DE"), r.actor, r.summary]),
      emptyText: "Keine Einträge.",
    });
  }

  pdfFooter(doc);
  doc.end();
  return bufferPromise;
}

module.exports = { buildHandbookPdf, pdfNewDoc, pdfHeaderBand, pdfFooter, pdfSectionHeading, pdfSubHeading, pdfTable, pdfToBuffer };
