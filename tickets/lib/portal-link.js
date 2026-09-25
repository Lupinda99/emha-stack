// Kundenportal Schritt 3+4, Review 2026-09-24 Befund 7: EIN Ort für die Entscheidung "darf eine
// Mail an den Melder auf das Kundenportal statt auf /t/ verlinken bzw. eine Hinweismail auf eine
// Techniker-Antwort bekommen?" -- bewusst von der HTTP-/DB-Verdrahtung in server.js
// (contactLinkFor()/notifyPortalContactOfReply()) getrennt, damit sich die Entscheidung selbst ohne
// Fake-HTTP-Server testen lässt.
//
// Alle drei Bedingungen müssen gelten, sonst bleibt es beim öffentlichen Statuslink /t/ bzw. es
// geht keine Hinweismail raus:
//   1. der verknüpfte Ansprechpartner (tickets.contact_central_id) hat Portalzugang
//      (contacts.portalAccess != 'none', nicht gelöscht).
//   2. tickets.reporter_email gehört zu GENAU diesem Kontakt -- sonst könnte ein Ticket mit einem
//      falsch zugeordneten Ansprechpartner (z. B. eine allgemeine Poststelle als "Ansprechpartner"
//      gesetzt, obwohl jemand anderes gemeldet hat) den Portal-Link an die falsche Person schicken.
//   3. das Ticket ist im Portal überhaupt sichtbar -- derselbe Stichtag-/Freigabe-Filter wie
//      VISIBLE_SQL in lib/portal-internal.js (NOT portal_hidden AND (t.created_at >=
//      portalEnabledAt OR t.portal_visible = 1)), sonst zeigt der Link/die Mail auf einen Vorgang,
//      den der Kontakt im Portal (noch) gar nicht sehen kann.
"use strict";

function ticketVisibleInPortal(ticket, portalEnabledAt) {
  // Tiefe-Audit A4 (portal, Befund 1): "verborgen" schlägt Stichtag und Einzelfreigabe.
  if (ticket && ticket.portal_hidden) return false;
  if (ticket && ticket.portal_visible) return true;
  if (!portalEnabledAt) return false;
  const createdAt = Number(ticket && ticket.created_at);
  return Number.isFinite(createdAt) && createdAt >= Number(portalEnabledAt);
}

function findPortalContact(ticket, contacts) {
  if (!ticket || !ticket.contact_central_id) return null;
  const reporter = String(ticket.reporter_email || "").trim().toLowerCase();
  if (!reporter) return null;
  const contact = (contacts || []).find((c) => c && !c.deletedAt && String(c.id) === String(ticket.contact_central_id));
  if (!contact || !contact.portalAccess || contact.portalAccess === "none") return null;
  if (String(contact.email || "").trim().toLowerCase() !== reporter) return null;
  return contact;
}

// { contacts, portalEnabled, portalEnabledAt } -- portalEnabled/-EnabledAt kommen aus
// lib/customer-portal-status.js customerPortalInfo(), contacts aus lib/customers-sync.js
// listContacts(). Liefert den Kontakt (für die Zieladresse der Hinweismail) oder null.
function portalContactForTicket(ticket, { contacts, portalEnabled, portalEnabledAt } = {}) {
  if (!portalEnabled) return null;
  if (!ticketVisibleInPortal(ticket, portalEnabledAt)) return null;
  return findPortalContact(ticket, contacts);
}

// Ticketakte (Bugfix 2026-09-24, Befund 5): der Zustand fuer die Anzeige des Schalters "Im
// Kundenportal sichtbar" -- vier Zustaende statt nur des rohen Merkers `portal_visible`, weil
// ein Ticket NACH dem Stichtag automatisch sichtbar ist (VISIBLE_SQL in lib/portal-internal.js)
// und der Schalter dafuer gar nichts mehr bewirkt. Reihenfolge wichtig: der Stichtag geht vor
// dem Merker -- ein neues Ticket zeigt "stichtag" (Schalter deaktiviert), auch wenn
// portal_visible zufaellig 0 ist; erst VOR dem Stichtag entscheidet der Merker zwischen
// "freigegeben" und "nicht_sichtbar".
function portalVisibilityState(ticket, { portalEnabled, portalEnabledAt } = {}) {
  if (!portalEnabled) return "kein_portal";
  if (ticket && ticket.portal_hidden) return "verborgen";
  const createdAt = Number(ticket && ticket.created_at);
  if (portalEnabledAt != null && Number.isFinite(createdAt) && createdAt >= Number(portalEnabledAt)) return "stichtag";
  if (ticket && ticket.portal_visible) return "freigegeben";
  return "nicht_sichtbar";
}

module.exports = { ticketVisibleInPortal, findPortalContact, portalContactForTicket, portalVisibilityState };
