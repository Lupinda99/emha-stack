// Review 2026-09-24, Befund 7: portalContactForTicket() darf den Kundenportal-Link/die
// Hinweismail nur ausliefern, wenn der Ansprechpartner Zugang hat, reporter_email zu genau diesem
// Kontakt gehört UND das Ticket im Portal sichtbar ist (Stichtag/portal_visible). Vor diesem
// Befund prüfte contactLinkFor()/notifyPortalContactOfReply() in tickets/server.js nur "hat der
// KUNDE ein Portal" -- jede der drei Regeln unten wäre also durchgefallen (rot).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ticketVisibleInPortal, findPortalContact, portalContactForTicket, portalVisibilityState } = require("../lib/portal-link");

const baseTicket = { contact_central_id: "c-1", reporter_email: "max@kunde.example", created_at: 2000, portal_visible: 0 };
const contact = { id: "c-1", email: "max@kunde.example", portalAccess: "own", deletedAt: null };

test("ticketVisibleInPortal: vor dem Stichtag unsichtbar, ab dem Stichtag sichtbar, portal_visible überstimmt", () => {
  assert.equal(ticketVisibleInPortal({ created_at: 500, portal_visible: 0 }, 1000), false);
  assert.equal(ticketVisibleInPortal({ created_at: 1500, portal_visible: 0 }, 1000), true);
  assert.equal(ticketVisibleInPortal({ created_at: 500, portal_visible: 1 }, 1000), true);
  assert.equal(ticketVisibleInPortal({ created_at: 500, portal_visible: 0 }, null), false);
});

test("findPortalContact: kein Zugang -> null", () => {
  assert.equal(findPortalContact(baseTicket, [{ ...contact, portalAccess: "none" }]), null);
  assert.equal(findPortalContact(baseTicket, [{ ...contact, portalAccess: null }]), null);
});

test("findPortalContact: gelöschter Kontakt -> null", () => {
  assert.equal(findPortalContact(baseTicket, [{ ...contact, deletedAt: 123 }]), null);
});

test("findPortalContact: reporter_email gehört NICHT zu diesem Kontakt -> null (falsch zugeordneter Ansprechpartner)", () => {
  const other = { ...contact, email: "jemand-anderes@kunde.example" };
  assert.equal(findPortalContact(baseTicket, [other]), null);
});

test("findPortalContact: kein reporter_email (z. B. Portal-Ticket) -> null", () => {
  assert.equal(findPortalContact({ ...baseTicket, reporter_email: null }, [contact]), null);
});

test("findPortalContact: alles passt -> liefert den Kontakt", () => {
  assert.deepEqual(findPortalContact(baseTicket, [contact]), contact);
});

test("portalContactForTicket: Kunde ohne Portal -> null, selbst mit gültigem Kontakt", () => {
  assert.equal(portalContactForTicket(baseTicket, { contacts: [contact], portalEnabled: false, portalEnabledAt: 1000 }), null);
});

test("portalContactForTicket: Ticket vor dem Stichtag und nicht einzeln freigegeben -> null", () => {
  assert.equal(portalContactForTicket({ ...baseTicket, created_at: 500 }, { contacts: [contact], portalEnabled: true, portalEnabledAt: 1000 }), null);
});

test("portalContactForTicket: sichtbar, Portal an, richtiger Kontakt mit Zugang -> liefert den Kontakt", () => {
  const result = portalContactForTicket({ ...baseTicket, created_at: 1500 }, { contacts: [contact], portalEnabled: true, portalEnabledAt: 1000 });
  assert.deepEqual(result, contact);
});

// Bugfix 2026-09-24, Befund 5: der Anzeigezustand des Schalters "Im Kundenportal sichtbar" in
// der Ticketakte -- vorher zeigte sie IMMER nur den rohen Merker portal_visible, auch bei
// einem Ticket, das laengst automatisch (Stichtag) sichtbar war.
test("portalVisibilityState: Portal aus -> kein_portal, unabhaengig von allem anderen", () => {
  assert.equal(portalVisibilityState({ created_at: 500, portal_visible: 1 }, { portalEnabled: false, portalEnabledAt: 100 }), "kein_portal");
});

test("portalVisibilityState: NACH dem Stichtag entstanden -> stichtag, auch wenn portal_visible=0", () => {
  assert.equal(portalVisibilityState({ created_at: 1500, portal_visible: 0 }, { portalEnabled: true, portalEnabledAt: 1000 }), "stichtag");
});

test("portalVisibilityState: VOR dem Stichtag -> freigegeben nur mit gesetztem Merker, sonst nicht_sichtbar", () => {
  assert.equal(portalVisibilityState({ created_at: 500, portal_visible: 1 }, { portalEnabled: true, portalEnabledAt: 1000 }), "freigegeben");
  assert.equal(portalVisibilityState({ created_at: 500, portal_visible: 0 }, { portalEnabled: true, portalEnabledAt: 1000 }), "nicht_sichtbar");
});

test("portalVisibilityState: ohne Stichtag im Kontext -> nur der Merker zaehlt (fail closed)", () => {
  assert.equal(portalVisibilityState({ created_at: 500, portal_visible: 0 }, { portalEnabled: true, portalEnabledAt: null }), "nicht_sichtbar");
  assert.equal(portalVisibilityState({ created_at: 500, portal_visible: 1 }, { portalEnabled: true, portalEnabledAt: null }), "freigegeben");
});
