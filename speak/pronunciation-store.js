// CRUD für das Aussprache-Wörterbuch (Tabelle pronunciation_dictionary, siehe db.js) — je Eintrag
// entweder global (customer_id NULL) oder für genau einen Kunden. Die eigentliche Textersetzung
// steht in lib/pronunciation.js (reine Funktion, ohne DB); dieses Modul liefert ihr nur die
// passenden Einträge.
const crypto = require("crypto");

function parseRow(row) {
  if (!row) return row;
  return { ...row, caseSensitive: !!row.case_sensitive };
}

function listGlobal(db) {
  return db
    .prepare("SELECT * FROM pronunciation_dictionary WHERE customer_id IS NULL ORDER BY word COLLATE NOCASE")
    .all()
    .map(parseRow);
}

function listForCustomer(db, customerId) {
  if (!customerId) return [];
  return db
    .prepare("SELECT * FROM pronunciation_dictionary WHERE customer_id = ? ORDER BY word COLLATE NOCASE")
    .all(customerId)
    .map(parseRow);
}

// Für die Synthese: Kunden-Eintrag ersetzt einen globalen mit demselben Wort (case-insensitiv
// verglichen), sonst gilt der globale Eintrag weiter. Ergebnis ist die flache Liste, die
// lib/pronunciation.js#applyDictionary direkt entgegennimmt.
function effectiveEntries(db, { customerId } = {}) {
  const global = listGlobal(db);
  if (!customerId) return global;
  const customer = listForCustomer(db, customerId);
  const overriddenWords = new Set(customer.map((e) => e.word.toLowerCase()));
  return [...global.filter((e) => !overriddenWords.has(e.word.toLowerCase())), ...customer];
}

// Eindeutigkeit je Geltungsbereich (global bzw. ein Kunde) wird hier geprüft statt über einen
// DB-Unique-Index: SQLite behandelt NULL in einem Unique-Index als "nie gleich zu einem anderen
// NULL" — zwei globale Einträge mit demselben Wort (beide customer_id IS NULL) würden also NICHT
// kollidieren, obwohl sie es fachlich sollten.
function findDuplicate(db, { customerId, word }) {
  const scoped = customerId
    ? db.prepare("SELECT id FROM pronunciation_dictionary WHERE customer_id = ? AND word = ? COLLATE NOCASE")
    : db.prepare("SELECT id FROM pronunciation_dictionary WHERE customer_id IS NULL AND word = ? COLLATE NOCASE");
  return customerId ? scoped.get(customerId, word) : scoped.get(word);
}

function createEntry(db, { customerId, word, replacement, caseSensitive, createdBy }) {
  const w = String(word || "").trim();
  const r = String(replacement || "").trim();
  if (!w) throw Object.assign(new Error("Wort fehlt"), { code: "BAD_INPUT" });
  if (w.length > 100) throw Object.assign(new Error("Wort zu lang (max. 100 Zeichen)"), { code: "BAD_INPUT" });
  if (!r) throw Object.assign(new Error("Sprechweise fehlt"), { code: "BAD_INPUT" });
  if (r.length > 200) throw Object.assign(new Error("Sprechweise zu lang (max. 200 Zeichen)"), { code: "BAD_INPUT" });
  if (/[[\]]/.test(w)) throw Object.assign(new Error("Wort darf keine eckigen Klammern enthalten"), { code: "BAD_INPUT" });
  if (customerId && !db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) {
    throw Object.assign(new Error("Kunde nicht gefunden"), { code: "NOT_FOUND" });
  }
  if (findDuplicate(db, { customerId, word: w })) {
    throw Object.assign(new Error("Dieses Wort ist in diesem Bereich bereits hinterlegt"), { code: "DUPLICATE" });
  }
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO pronunciation_dictionary (id, customer_id, word, replacement, case_sensitive, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, customerId || null, w, r, caseSensitive ? 1 : 0, new Date().toISOString(), createdBy || null);
  return parseRow(db.prepare("SELECT * FROM pronunciation_dictionary WHERE id = ?").get(id));
}

function deleteEntry(db, id) {
  const info = db.prepare("DELETE FROM pronunciation_dictionary WHERE id = ?").run(id);
  return info.changes > 0;
}

module.exports = { listGlobal, listForCustomer, effectiveEntries, createEntry, deleteEntry };
