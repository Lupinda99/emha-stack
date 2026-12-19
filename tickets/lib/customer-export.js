// Kunden-Export für das Export-Paket der Kundenakte (Paket P13 on-offboarding).
// Route GET /api/internal/export?customer=<central_id> (server.js, Vertrag in
// lib/customer-export-kit.js): Tickets mit Kommentaren, Zeiten, Verträge und Angebote als JSON und
// CSV, dazu die Einsatzprotokolle als PDF — streng auf EINEN Kunden gefiltert (customers.central_id
// → lokale customers.id, jede Abfrage hängt an dieser Id).
//
// Das Paket geht an den Kunden: interne Kommentare und interne Zeitnotizen bleiben draußen, die
// IP-Adresse einer Angebotsentscheidung ebenfalls; Freitexte laufen durch scrubText()
// (Zugangsdaten-Klartexte → „[entfernt]").
"use strict";
const PDFDocument = require("pdfkit");
const KIT = require("@emha/stack-core/customer-export-kit");
const { appName } = require("@emha/stack-core/app-names");
const protocolPdf = require("./protocol-pdf");
const { STATUS_WORDS, PRIORITY_WORDS } = require("./console");
const { ticketLabel } = require("./api-dto");

const QUOTE_WORDS = { entwurf: "Entwurf", versendet: "Versendet", angenommen: "Angenommen", abgelehnt: "Abgelehnt", abgelaufen: "Abgelaufen", storniert: "Storniert" };
const MAX_PROTOCOLS = 500;

const iso = (ts) => (ts ? new Date(Number(ts)).toISOString() : null);
function parseJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

function renderProtocolPdf(row, ticketNumber, { brandName }) {
  return new Promise((resolve, reject) => {
    const label = `T-${ticketNumber}-${row.number}`;
    const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: `Einsatzprotokoll ${label}`, Author: brandName || "" } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve({ label, buffer: Buffer.concat(chunks) }));
    doc.on("error", reject);
    try {
      protocolPdf.render(doc, {
        label, number: row.number, workDate: row.work_date, technician: row.technician, content: parseJson(row.content_json, {}),
        signerName: row.signer_name, signaturePng: row.signature_png, signedAt: row.signed_at, createdAt: row.created_at,
      }, { brandName: brandName || "", branding: null });
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function buildTicketsExport(db, centralId, envelope, { brandName = "" } = {}) {
  const customer = db.prepare("SELECT id, name, central_id FROM customers WHERE central_id = ?").get(centralId);
  if (!customer) {
    envelope.notFound();
    return;
  }
  const counter = { count: 0 };
  const scrub = (v) => KIT.scrubDeep(v, counter);

  const tickets = db.prepare(
    `SELECT t.id, t.number, t.title, t.description, t.status, t.priority, t.category, t.assignee, t.reporter_name, t.reporter_email,
            t.source, t.created_at, t.updated_at, t.resolved_at, t.closed_at, t.due_at, c.name AS contract_name
       FROM tickets t LEFT JOIN contracts c ON c.id = t.contract_id
      WHERE t.customer_id = ? AND t.deleted_at IS NULL ORDER BY t.number`
  ).all(customer.id);
  const commentsOf = db.prepare("SELECT author, body, created_at FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY id");
  const ticketsOut = tickets.map((t) => scrub({
    nummer: ticketLabel(t.number),
    titel: t.title,
    beschreibung: t.description || "",
    status: STATUS_WORDS[t.status] || t.status,
    prioritaet: PRIORITY_WORDS[t.priority] || t.priority || null,
    kategorie: t.category || null,
    zustaendig: t.assignee || null,
    gemeldetVon: t.reporter_name || null,
    gemeldetVonEmail: t.reporter_email || null,
    quelle: t.source || null,
    vertrag: t.contract_name || null,
    angelegt: iso(t.created_at),
    geaendert: iso(t.updated_at),
    geloest: iso(t.resolved_at),
    geschlossen: iso(t.closed_at),
    faellig: iso(t.due_at),
    comments: commentsOf.all(t.id).map((c) => ({ author: c.author, body: c.body || "", at: iso(c.created_at) })),
  }));
  envelope.addJson("tickets.json", ticketsOut);
  envelope.addCsv("tickets.csv", ticketsOut, [
    ["nummer", "Nummer"], ["titel", "Titel"], ["status", "Status"], ["prioritaet", "Priorität"], ["kategorie", "Kategorie"],
    ["zustaendig", "Zuständig"], ["gemeldetVon", "Gemeldet von"], ["vertrag", "Vertrag"], ["angelegt", "Angelegt"],
    ["geloest", "Gelöst"], ["geschlossen", "Geschlossen"], [(r) => r.comments.length, "Kommentare"], ["beschreibung", "Beschreibung"],
  ]);

  const times = db.prepare(
    `SELECT e.worked_on, e.minutes, e.billable, e.author, e.description, e.activity_type, e.km, t.number AS ticket_number, c.name AS contract_name
       FROM time_entries e LEFT JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL LEFT JOIN contracts c ON c.id = e.contract_id
      WHERE e.customer_id = ? ORDER BY e.worked_on, e.id`
  ).all(customer.id).map((e) => scrub({
    datum: e.worked_on, minutes: e.minutes, abrechenbar: !!e.billable, techniker: e.author, taetigkeit: e.activity_type || null,
    beschreibung: e.description || "", ticket: e.ticket_number ? ticketLabel(e.ticket_number) : null, vertrag: e.contract_name || null,
    km: e.km == null ? null : e.km,
  }));
  envelope.addJson("zeiten.json", times);
  envelope.addCsv("zeiten.csv", times, [
    ["datum", "Datum"], ["minutes", "Minuten"], ["abrechenbar", "Abrechenbar"], ["techniker", "Techniker"], ["taetigkeit", "Tätigkeit"],
    ["ticket", "Ticket"], ["vertrag", "Vertrag"], ["km", "km"], ["beschreibung", "Beschreibung"],
  ]);

  const contracts = db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY id").all(customer.id).map((c) => scrub({
    name: c.name, art: c.kind, stundenEnthalten: c.hours_included, periode: c.period, periodenbeginn: c.period_start || null,
    verlaengertAm: c.renews_at || null, stundensatzCent: c.hourly_rate_cents ?? null, pauschaleCent: c.period_fee_cents ?? null,
    reaktionStunden: c.sla_response_hours ?? null, loesungStunden: c.sla_resolve_hours ?? null, aktiv: !!c.active,
    notizen: c.notes || "", angelegt: iso(c.created_at),
  }));
  envelope.addJson("vertraege.json", contracts);
  envelope.addCsv("vertraege.csv", contracts, [
    ["name", "Name"], ["art", "Art"], ["stundenEnthalten", "Stunden enthalten"], ["periode", "Periode"], ["periodenbeginn", "Periodenbeginn"],
    ["stundensatzCent", "Stundensatz (Cent)"], ["pauschaleCent", "Pauschale (Cent)"], ["reaktionStunden", "Reaktion (h)"],
    ["loesungStunden", "Lösung (h)"], ["aktiv", "Aktiv"],
  ]);

  // Angebote hängen über customer_ref an der lokalen Kunden-Id; ausgegeben wird die aktuelle Fassung.
  const quotes = db.prepare(
    `SELECT q.number, q.status, q.created_at, q.sent_at, q.decided_at, q.decided_channel, v.subject, v.intro_text, v.closing_text,
            v.valid_until, v.items_json, v.contact_name
       FROM quotes q LEFT JOIN quote_versions v ON v.quote_id = q.id AND v.version = q.current_version
      WHERE q.customer_ref = ? AND q.demo = 0 ORDER BY q.id`
  ).all(customer.id).map((q) => scrub({
    nummer: q.number, status: QUOTE_WORDS[q.status] || q.status, betreff: q.subject || "", ansprechpartner: q.contact_name || null,
    gueltigBis: q.valid_until || null, angelegt: iso(q.created_at), versendet: iso(q.sent_at), entschieden: iso(q.decided_at),
    entschiedenUeber: q.decided_channel || null, einleitung: q.intro_text || "", schluss: q.closing_text || "",
    positionen: parseJson(q.items_json, []),
  }));
  envelope.addJson("angebote.json", quotes);
  envelope.addCsv("angebote.csv", quotes, [
    ["nummer", "Nummer"], ["status", "Status"], ["betreff", "Betreff"], ["ansprechpartner", "Ansprechpartner"], ["gueltigBis", "Gültig bis"],
    ["angelegt", "Angelegt"], ["versendet", "Versendet"], ["entschieden", "Entschieden"], [(r) => r.positionen.length, "Positionen"],
  ]);

  const protocols = db.prepare(
    `SELECT p.*, t.number AS ticket_number FROM ticket_protocols p JOIN tickets t ON t.id = p.ticket_id AND t.deleted_at IS NULL
      WHERE t.customer_id = ? ORDER BY p.id LIMIT ?`
  ).all(customer.id, MAX_PROTOCOLS + 1);
  for (const p of protocols.slice(0, MAX_PROTOCOLS)) {
    const name = `protokolle/Einsatzprotokoll T-${p.ticket_number}-${p.number}.pdf`;
    try {
      const { buffer } = await renderProtocolPdf(p, p.ticket_number, { brandName });
      envelope.addBinary(name, buffer, "application/pdf");
    } catch (err) {
      envelope.skip(name, `PDF konnte nicht erzeugt werden (${String(err && err.message).slice(0, 80)})`);
    }
  }
  if (protocols.length > MAX_PROTOCOLS) envelope.note(`Nur die ersten ${MAX_PROTOCOLS} Einsatzprotokolle enthalten; weitere in ${appName("tickets")} abrufbar.`);

  envelope.note("Interne Kommentare und interne Zeitnotizen sind nicht enthalten (Kundenpaket).");
  envelope.note(`Anhänge der Tickets sind nicht enthalten; sie lassen sich in ${appName("tickets")} einzeln abrufen.`);
  if (counter.count) envelope.note(`${counter.count} Stelle(n) mit Zugangsdaten durch „[entfernt]“ ersetzt.`);
}

module.exports = { buildTicketsExport, renderProtocolPdf };
