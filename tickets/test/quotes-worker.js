// Hilfsprozess für den Parallelitätstest (test/quotes.test.js): legt Angebote in derselben Datenbank
// an und schreibt sie fest (Versand ohne Mail) — erst dabei entsteht die Nummer.
"use strict";
const { openDb } = require("../lib/db");
const Q = require("../lib/quotes");

const [file, customerId, count] = process.argv.slice(2);
const db = openDb(file);
const numbers = [];
const items = Q.validateItems([{ name: "Parallel", quantity: 1, unitPriceCents: 100 }]).value;
for (let i = 0; i < Number(count); i += 1) {
  const id = Q.createQuote(db, { customerId: Number(customerId), header: { subject: "Parallel", validUntil: Q.addDays(Q.dayIso(), 10) }, items, actor: "worker" });
  const r = Q.lockAndMarkSent(db, id, { actor: "worker", to: "x@example.test" });
  if (!r.ok) throw new Error(JSON.stringify(r));
  numbers.push(r.number);
}
process.stdout.write(JSON.stringify(numbers));
