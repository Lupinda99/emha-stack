"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeAssignment } = require("../../lib/assignment");

test("sanitizeAssignment: ohne Body/Felder bleibt alles null", () => {
  assert.deepEqual(sanitizeAssignment(), { customerCentralId: null, customerName: null, ticketNumber: null, ticketUrl: null });
  assert.deepEqual(sanitizeAssignment({}), { customerCentralId: null, customerName: null, ticketNumber: null, ticketUrl: null });
});

test("sanitizeAssignment: Kundenname allein reicht (Freitext), centralId ist optional", () => {
  const r = sanitizeAssignment({ customer: { name: "  Musterbau GmbH  " } });
  assert.equal(r.customerName, "Musterbau GmbH");
  assert.equal(r.customerCentralId, null);
});

test("sanitizeAssignment: Kundenname mit centralId übernimmt beides", () => {
  const r = sanitizeAssignment({ customer: { name: "Musterbau GmbH", centralId: "c-1" } });
  assert.equal(r.customerName, "Musterbau GmbH");
  assert.equal(r.customerCentralId, "c-1");
});

test("sanitizeAssignment: centralId ohne Namen wird verworfen (kein Kunde ohne Namen)", () => {
  const r = sanitizeAssignment({ customer: { centralId: "c-1" } });
  assert.equal(r.customerName, null);
  assert.equal(r.customerCentralId, null);
});

test("sanitizeAssignment: leerer/nur-Leerzeichen-Name zählt als kein Kunde", () => {
  assert.equal(sanitizeAssignment({ customer: { name: "   " } }).customerName, null);
  assert.equal(sanitizeAssignment({ customer: "Musterbau GmbH" }).customerName, null, "customer muss ein Objekt sein");
});

test("sanitizeAssignment: Name/centralId werden auf die Maximallänge gekappt", () => {
  const r = sanitizeAssignment({ customer: { name: "x".repeat(300), centralId: "y".repeat(300) } });
  assert.equal(r.customerName.length, 200);
  assert.equal(r.customerCentralId.length, 100);
});

test("sanitizeAssignment: Ticketnummer allein reicht, URL ist optional", () => {
  const r = sanitizeAssignment({ ticket: { number: "1023" } });
  assert.equal(r.ticketNumber, "1023");
  assert.equal(r.ticketUrl, null);
});

test("sanitizeAssignment: Ticketnummer + URL werden beide übernommen und gekappt", () => {
  const r = sanitizeAssignment({ ticket: { number: " 1023 ", url: "https://tickets.example/#/tickets/42" } });
  assert.equal(r.ticketNumber, "1023");
  assert.equal(r.ticketUrl, "https://tickets.example/#/tickets/42");
  const long = sanitizeAssignment({ ticket: { number: "1", url: "https://t.example/" + "x".repeat(600) } });
  assert.equal(long.ticketUrl.length, 500);
});

test("sanitizeAssignment: URL ohne Ticketnummer wird verworfen (kein Ticket ohne Nummer)", () => {
  const r = sanitizeAssignment({ ticket: { url: "https://tickets.example/#/tickets/42" } });
  assert.equal(r.ticketNumber, null);
  assert.equal(r.ticketUrl, null);
});

test("sanitizeAssignment: Kunde und Ticket zusammen -- beides unabhängig voneinander", () => {
  const r = sanitizeAssignment({ customer: { name: "Musterbau GmbH", centralId: "c-1" }, ticket: { number: "1023", url: "https://tickets.example/#/tickets/42" } });
  assert.deepEqual(r, { customerCentralId: "c-1", customerName: "Musterbau GmbH", ticketNumber: "1023", ticketUrl: "https://tickets.example/#/tickets/42" });
});

// Härtung Welle 2: die Ticket-URL wird als href gerendert und kann aus ?prefillTicketUrl= kommen.
test("sanitizeAssignment: nur http(s)-Ticket-URLs, javascript:/data: werden verworfen", () => {
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<b>x</b>", "//evil.example/x", "tickets.example/42"]) {
    const r = sanitizeAssignment({ ticket: { number: "1", url: bad } });
    assert.equal(r.ticketNumber, "1");
    assert.equal(r.ticketUrl, null, bad);
  }
  assert.equal(sanitizeAssignment({ ticket: { number: "1", url: "http://tickets.local/#/t/1" } }).ticketUrl, "http://tickets.local/#/t/1");
});
