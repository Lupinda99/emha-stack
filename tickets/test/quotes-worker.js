// Hilfsprozess für den Parallelitätstest (test/quotes.test.js): legt Angebote in derselben Datenbank an.
"use strict";
const { openDb } = require("../lib/db");
const Q = require("../lib/quotes");

const [file, customerId, count] = process.argv.slice(2);
const db = openDb(file);
const numbers = [];
for (let i = 0; i < Number(count); i += 1) {
  const id = Q.createQuote(db, { customerId: Number(customerId), header: { subject: "Parallel" }, items: [], actor: "worker" });
  numbers.push(Q.getQuote(db, id).number);
}
process.stdout.write(JSON.stringify(numbers));
