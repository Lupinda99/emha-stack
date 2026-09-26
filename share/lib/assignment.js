"use strict";
// Zuordnung einer Freigabe zu Kunde/Ticket (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag
// Punkt 3): reine Bereinigung, kein I/O -- server.js reicht den Anfragekörper (POST /api/shares
// bzw. PATCH .../:id, jeweils die Felder `customer`/`ticket`) unverändert durch.
//
// `customer.name` reicht allein (Freitext, wie der Kundencomposer in anderen Apps -- z. B. know's
// public/app.js); `centralId` kommt nur dazu, wenn der Name im Vorschlagsfeld exakt getroffen
// wurde (client-seitig geprüft, siehe share/public/app.js currentAssignmentOptions -- ein halb
// getippter Name bindet nie versehentlich den falschen Kunden). `ticket.number` ist Pflicht für
// eine Ticket-Zuordnung, `ticket.url` optional (nur für den Link zurück).
//
// Ablehnender Schritt VOR dem Persistieren (Bauregel 16), aber ohne Fehler: unbrauchbare Werte
// werden einfach nicht übernommen -- die Zuordnung ist optional und darf das Anlegen/Ändern der
// Freigabe nie verhindern.
const NAME_MAX = 200;
const CENTRAL_ID_MAX = 100;
const TICKET_NUMBER_MAX = 20;
const TICKET_URL_MAX = 500;

function sanitizeAssignment(body) {
  const out = { customerCentralId: null, customerName: null, ticketNumber: null, ticketUrl: null };
  const customer = body && body.customer;
  if (customer && typeof customer === "object") {
    const name = typeof customer.name === "string" ? customer.name.trim().slice(0, NAME_MAX) : "";
    const centralId = typeof customer.centralId === "string" ? customer.centralId.trim().slice(0, CENTRAL_ID_MAX) : "";
    if (name) {
      out.customerCentralId = centralId || null;
      out.customerName = name;
    }
  }
  const ticket = body && body.ticket;
  if (ticket && typeof ticket === "object") {
    const number = ticket.number != null ? String(ticket.number).trim().slice(0, TICKET_NUMBER_MAX) : "";
    // Nur http(s): die URL landet als href in der Mitarbeiter-Liste und kommt u. a. aus dem
    // Query-Parameter ?prefillTicketUrl= — ein "javascript:"-Link wäre sonst ein gespeicherter
    // Klick-Angriff (CSP fängt ihn heute ab, verlassen sollte sich darauf niemand).
    const rawUrl = typeof ticket.url === "string" ? ticket.url.trim().slice(0, TICKET_URL_MAX) : "";
    const url = /^https?:\/\/[^\s]+$/i.test(rawUrl) ? rawUrl : "";
    if (number) {
      out.ticketNumber = number;
      out.ticketUrl = url || null;
    }
  }
  return out;
}

module.exports = { sanitizeAssignment, NAME_MAX, CENTRAL_ID_MAX, TICKET_NUMBER_MAX, TICKET_URL_MAX };
