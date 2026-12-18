// Zentrales Protokoll in Klartext (Design-Welle 3, Schlussreview): jede Art, die customers und tickets wirklich
// ins zentrale Protokoll geben, hat in settings ein eigenes Wort. Liest die Quelltexte der Nachbar-Apps und läuft
// deshalb hier im Repo-Lauf, nicht in settings/test (dort gibt es im Image nur die eigene App).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const P = require(path.join(root, "settings", "public", "protokoll.js"));
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

test("customers: jede Art aus lib/changes.js heißt nach ihrem Bereich", () => {
  const kinds = JSON.parse(/const KINDS = (\[[^\]]*\]);/.exec(read("customers", "lib", "changes.js"))[1]);
  assert.ok(kinds.length >= 7);
  for (const k of kinds) assert.match(P.actionLabel(k, "customers"), /^(Kundenakte|Ansprechpartner)/, `customers-kind ohne Bereich: ${k}`);
});

test("tickets: jede Art aus lib/audit-source.js hat ein eigenes Wort", () => {
  const block = /const KIND_ALLOW = \{([\s\S]*?)\n\};/.exec(read("tickets", "lib", "audit-source.js"))[1];
  const kinds = [...block.matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]);
  assert.ok(kinds.length > 10);
  for (const k of kinds) {
    const t = P.actionLabel(k, "tickets");
    assert.ok(!/[_]/.test(t) && !/visible|merge\b|mode\b|deleted/.test(t), `${k} → ${t}`);
  }
});

// Nachlauf Welle 3 (Live-Prüfung): doku liefert Objekt-Typen und Handlungen ins zentrale Protokoll. Was doku selbst deutsch
// benennt (AUDIT_ENTITY / AUDIT_ACTION), muss settings auch benennen – sonst steht dort „RMM intake“ oder „Intake restart“.
test("doku: jeder Objekt-Typ und jede Handlung aus rmm-overview-text.js hat in settings ein deutsches Wort", () => {
  const text = require(path.join(root, "doku", "lib", "rmm-overview-text.js"));
  const missingEntity = Object.keys(text.AUDIT_ENTITY).filter((k) => !P.ENTITY_FULL[k]);
  assert.deepEqual(missingEntity, [], "ENTITY_FULL in settings/public/protokoll.js ergänzen");
  const missingAction = Object.keys(text.AUDIT_ACTION).filter((k) => !P.DOKU_ACTION[k]);
  assert.deepEqual(missingAction, [], "DOKU_ACTION in settings/public/protokoll.js ergänzen");
});
