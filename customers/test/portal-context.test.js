// Review 2026-09-24, Befund 2: der signierte Portal-Kontext muss echte Fälschungen, abgelaufene
// und manipulierte Token sowie ein falsches Geheimnis zuverlässig ablehnen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sign, verify } = require("../lib/portal-context");

const SECRET = "test-geheimnis-eins";
const OTHER_SECRET = "test-geheimnis-zwei";

const BASE = { contactCentralId: "contact-1", customerCentralId: "customer-1", scope: "own", portalEnabledAt: 1000 };

test("gültiger Kontext lässt sich verifizieren und liefert die Nutzlast zurück", () => {
  const now = 1_000_000;
  const token = sign(BASE, SECRET, { now });
  const out = verify(token, SECRET, { now: now + 1000 });
  // Kundenportal Schritt 3: verify() liefert seither immer auch `name` zurück (null, wenn beim
  // Signieren keiner mitgegeben wurde) -- tickets braucht ihn als Autor einer Portal-Antwort.
  // Bugfix 2026-09-24, Befund 4: dieselbe Regel fuer `email` (Melder/Melder-E-Mail eines im
  // Portal angelegten Tickets).
  assert.deepEqual(out, { ...BASE, name: null, email: null });
});

test("der Kontaktname reist mit, wenn er beim Signieren mitgegeben wird, und wird auf 200 Zeichen gekappt", () => {
  const now = 1_000_000;
  const token = sign({ ...BASE, name: "Petra Ostermann" }, SECRET, { now });
  const out = verify(token, SECRET, { now });
  assert.equal(out.name, "Petra Ostermann");

  const long = "Ä".repeat(300);
  const tokenLong = sign({ ...BASE, name: long }, SECRET, { now });
  const outLong = verify(tokenLong, SECRET, { now });
  assert.equal(outLong.name.length, 200);
});

test("die Kontakt-E-Mail reist mit, wenn sie beim Signieren mitgegeben wird, und wird auf 254 Zeichen gekappt", () => {
  const now = 1_000_000;
  const token = sign({ ...BASE, email: "petra@ostermann.example" }, SECRET, { now });
  const out = verify(token, SECRET, { now });
  assert.equal(out.email, "petra@ostermann.example");

  const long = "a".repeat(300) + "@example.com";
  const tokenLong = sign({ ...BASE, email: long }, SECRET, { now });
  const outLong = verify(tokenLong, SECRET, { now });
  assert.equal(outLong.email.length, 254);
});

test("ein Kontext mit falschem Geheimnis wird abgelehnt", () => {
  const now = 1_000_000;
  const token = sign(BASE, SECRET, { now });
  assert.equal(verify(token, OTHER_SECRET, { now }), null);
});

test("ein abgelaufener Kontext wird abgelehnt", () => {
  const now = 1_000_000;
  const token = sign(BASE, SECRET, { now, ttlMs: 1000 });
  assert.equal(verify(token, SECRET, { now: now + 1001 }), null);
});

test("ein manipulierter Kontext (anderer Kunde) wird abgelehnt", () => {
  const now = 1_000_000;
  const token = sign(BASE, SECRET, { now });
  const [payloadB64] = token.split(".");
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  payload.customerCentralId = "customer-attacker";
  const tampered = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${token.split(".")[1]}`;
  assert.equal(verify(tampered, SECRET, { now }), null);
});

test("ein Kontext für einen anderen Kunden bleibt vom richtigen für den eigenen unterscheidbar", () => {
  const now = 1_000_000;
  const tokenA = sign({ ...BASE, customerCentralId: "customer-a" }, SECRET, { now });
  const tokenB = sign({ ...BASE, customerCentralId: "customer-b" }, SECRET, { now });
  const outA = verify(tokenA, SECRET, { now });
  const outB = verify(tokenB, SECRET, { now });
  assert.equal(outA.customerCentralId, "customer-a");
  assert.equal(outB.customerCentralId, "customer-b");
});

test("fehlender Kontext (leer, kaputt, ohne Punkt) wird abgelehnt", () => {
  assert.equal(verify("", SECRET), null);
  assert.equal(verify(null, SECRET), null);
  assert.equal(verify("ohne-punkt-drin", SECRET), null);
  assert.equal(verify("a.b.c", SECRET), null);
});

test("ohne Geheimnis wird nichts signiert oder verifiziert", () => {
  assert.equal(sign(BASE, ""), null);
  const token = sign(BASE, SECRET, { now: 1000 });
  assert.equal(verify(token, "", { now: 1000 }), null);
});

test("die Lebensdauer ist auf höchstens 60 Sekunden gedeckelt, auch wenn mehr verlangt wird", () => {
  const now = 1_000_000;
  const token = sign(BASE, SECRET, { now, ttlMs: 10 * 60 * 1000 });
  // Bei now + 61s (über der gedeckelten Grenze von 60s) muss der Token schon abgelaufen sein.
  assert.equal(verify(token, SECRET, { now: now + 61 * 1000 }), null);
  assert.ok(verify(token, SECRET, { now: now + 59 * 1000 }));
});

test("ein ungültiger scope wird abgelehnt", () => {
  const now = 1_000_000;
  const token = sign({ ...BASE, scope: "admin" }, SECRET, { now });
  assert.equal(verify(token, SECRET, { now }), null);
});
