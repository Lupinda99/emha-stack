// Wartungsnachweis fürs Kundenportal (Tiefe-Runde portal-inhalte, Audit A5 R10). Reine Aufbereitung
// ohne Datenbankzugriff: aus Durchlauf + Schritten wird GENAU das, was der Kunde sehen darf --
// Titel, Gerät, Abschlussdatum, je Schritt Titel/Status/Datum. NIE interne Notizen, Nachweis-Links,
// Übersprung-Begründungen, Zuständige oder wer einen Schritt abgehakt hat.
"use strict";
const PDFDocument = require("pdfkit");

const STEP_STATUS = { erledigt: "erledigt", uebersprungen: "übersprungen", offen: "offen" };

function stepStatus(s) {
  if (s.done) return "erledigt";
  if (s.skipped) return "uebersprungen";
  return "offen";
}

// run: Zeile aus runs (+ template_name, customer_name), steps: Zeilen aus run_steps.
function nachweisOut(run, steps) {
  return {
    ref: run.portal_ref,
    title: run.title,
    subject: run.subject || "",
    templateName: run.template_name || "",
    deviceName: run.device_name || "",
    completedAt: run.completed_at,
    steps: steps.map((s) => ({
      position: s.position,
      title: s.title,
      status: stepStatus(s),
      statusWord: STEP_STATUS[stepStatus(s)],
      doneAt: s.done ? s.done_at || null : null,
    })),
  };
}

// Re-Audit R3 R-R1: Kundensicht aus dem FESTGESCHRIEBENEN Abschlussstand (run_completed-Snapshot
// { sha256, snapshot }, server.js completionSnapshot) statt aus dem Live-Stand. Wird beim Freigeben
// in runs.portal_snapshot gespeichert; das Portal liest nur diese Kopie. Gleiche Feld-Whitelist wie
// nachweisOut, dazu die Prüfsumme des Abschlussstands.
function portalFromCompletion(completion) {
  const snap = (completion && completion.snapshot) || {};
  const run = snap.run || {};
  // Entfallene Schritte (Bedingung nicht erfüllt, R8) gehören nicht in die Kundensicht; Formular-
  // werte (R4) bleiben wie Notizen intern.
  const steps = Array.isArray(snap.steps) ? snap.steps.filter((s) => !s.hidden) : [];
  return {
    title: String(run.title || ""),
    subject: String(run.subject || ""),
    templateName: String(run.template || ""),
    deviceName: String(run.device || ""),
    completedAt: run.completedAt ?? null,
    sha256: (completion && completion.sha256) || null,
    steps: steps.map((s) => {
      const status = stepStatus(s);
      return { position: s.position, title: String(s.title || ""), status, statusWord: STEP_STATUS[status], doneAt: s.done ? s.doneAt || null : null };
    }),
  };
}

// Gespeicherte Freigabe (runs.portal_snapshot) + opake Kennung → Antwort fürs Portal. null = keine
// gültige Freigabe (Portal zeigt dann nichts).
function portalView(run) {
  if (!run || !run.portal_snapshot) return null;
  let s;
  try {
    s = JSON.parse(run.portal_snapshot);
  } catch {
    return null;
  }
  if (!s || typeof s !== "object") return null;
  return { ref: run.portal_ref, ...s, releasedAt: run.portal_released_at ?? null };
}

function fmtDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : "—";
}

// PDF mit den eingebauten Schriften (Helvetica, WinAnsi: deckt deutsche Umlaute ab). Liefert einen
// Buffer. `brandName` ist der Name des IT-Dienstleisters (BRAND_NAME), `customerName` der Kunde.
function nachweisPdf(n, { brandName = "", customerName = "" } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `Wartungsnachweis ${n.title}`, Author: brandName } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const width = doc.page.width - 100;

    doc.font("Helvetica-Bold").fontSize(18).fillColor("#111").text("Wartungsnachweis", { width });
    doc.moveDown(0.2);
    doc.font("Helvetica").fontSize(10).fillColor("#555").text([brandName, customerName].filter(Boolean).join(" · "), { width });
    doc.moveDown(0.8);

    const facts = [
      ["Wartung", n.title],
      n.subject ? ["Gegenstand", n.subject] : null,
      n.deviceName ? ["Gerät", n.deviceName] : null,
      n.templateName ? ["Ablauf", n.templateName] : null,
      ["Abgeschlossen am", fmtDay(n.completedAt)],
      n.releasedAt ? ["Freigegeben am", fmtDay(n.releasedAt)] : null,
    ].filter(Boolean);
    for (const [label, value] of facts) {
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#555").text(label, { width });
      doc.font("Helvetica").fontSize(11).fillColor("#111").text(value || "—", { width });
      doc.moveDown(0.3);
    }

    doc.moveDown(0.6);
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#111").text("Arbeitsschritte", { width });
    doc.moveDown(0.3);
    const col = { nr: 50, title: 80, status: 380, date: 470 };
    const header = () => {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#555");
      doc.text("NR.", col.nr, y, { width: 28 });
      doc.text("SCHRITT", col.title, y, { width: 290 });
      doc.text("STATUS", col.status, y, { width: 85 });
      doc.text("DATUM", col.date, y, { width: 75 });
      doc.moveDown(0.4);
    };
    header();
    for (const s of n.steps) {
      if (doc.y > doc.page.height - 90) {
        doc.addPage();
        header();
      }
      const y = doc.y;
      doc.font("Helvetica").fontSize(10).fillColor("#111");
      doc.text(String(s.position), col.nr, y, { width: 28 });
      doc.text(s.title, col.title, y, { width: 290 });
      const afterTitle = doc.y;
      doc.text(s.statusWord, col.status, y, { width: 85 });
      doc.text(s.doneAt ? fmtDay(s.doneAt) : "—", col.date, y, { width: 75 });
      doc.y = Math.max(afterTitle, doc.y) + 4;
      doc.x = 50;
    }
    if (!n.steps.length) doc.font("Helvetica").fontSize(10).fillColor("#555").text("Keine Schritte.", 50, doc.y, { width });

    doc.moveDown(1.2);
    doc.font("Helvetica").fontSize(8).fillColor("#777").text(`Erstellt am ${fmtDay(Date.now())} aus dem festgeschriebenen Abschlussstand.`, 50, doc.y, { width });
    if (n.sha256) {
      doc.moveDown(0.3);
      doc.font("Helvetica").fontSize(7.5).fillColor("#777").text(`Prüfsumme des Abschlussstands (SHA-256): ${n.sha256}`, 50, doc.y, { width });
    }
    doc.end();
  });
}

module.exports = { nachweisOut, nachweisPdf, stepStatus, portalFromCompletion, portalView };
