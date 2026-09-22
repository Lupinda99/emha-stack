// schema.sql muss idempotent bleiben (jede DDL IF NOT EXISTS / ADD COLUMN IF NOT EXISTS) und den
// zentralen Kundenstamm additiv anbinden (customer_central_id, alte customer_id-Spalten bleiben
// unverändert stehen). Reiner Text-Check, keine Datenbank nötig.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const schema = fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8");
const CENTRAL_TABLES = ["campaigns", "links", "mailings", "pixels", "images", "files", "sites"];

test("jede CREATE TABLE / ALTER TABLE ... ADD COLUMN / CREATE INDEX ist idempotent formuliert", () => {
  const lines = schema.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/^CREATE TABLE\b/i.test(line)) assert.match(line, /^CREATE TABLE IF NOT EXISTS\b/i, line);
    if (/^ALTER TABLE\b.*\bADD COLUMN\b/i.test(line)) assert.match(line, /ADD COLUMN IF NOT EXISTS/i, line);
    if (/^CREATE INDEX\b/i.test(line)) assert.match(line, /^CREATE INDEX IF NOT EXISTS\b/i, line);
  }
});

test("customer_central_id (TEXT, additiv) existiert für jede Tabelle mit der alten customer_id-Spalte", () => {
  for (const table of CENTRAL_TABLES) {
    const re = new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS customer_central_id TEXT`, "i");
    assert.match(schema, re, `${table} bekommt keine customer_central_id-Spalte`);
    // Die alte Integer-Spalte bleibt unverändert stehen (Altdaten, kam bisher aus doku).
    assert.match(schema, new RegExp(`(ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS customer_id INTEGER|customer_id INTEGER,)`, "i"), `${table} verliert die alte customer_id-Spalte`);
  }
});

test("jede der 7 Tabellen mit customer_central_id hat einen Index darauf (Auftrag 2026-09-22: mailings/pixels/images/files/sites nachgezogen)", () => {
  for (const table of CENTRAL_TABLES) {
    const re = new RegExp(`CREATE INDEX IF NOT EXISTS idx_${table}_customer_central ON ${table}\\(customer_central_id\\)`, "i");
    assert.match(schema, re, `${table} bekommt keinen Index auf customer_central_id`);
  }
});
