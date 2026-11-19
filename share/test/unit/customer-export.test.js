// Export-Paket der Kundenakte (Paket P13 on-offboarding): share liefert die Liste der aktiven
// Freigaben EINES Kunden — ohne Dateiinhalte, ohne Token, ohne Passwort-Hash.
const test = require("node:test");
const assert = require("node:assert/strict");
const KIT = require("@emha/stack-core/customer-export-kit");
const { buildShareExport } = require("../../lib/customer-export");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const NOW = Date.parse("2026-10-01T10:00:00Z");

const entries = [
  { id: "1", kind: "download", title: "Angebot A", customerCentralId: A, token: "tok-a-geheim", passwordHash: "hash-a", passwordSalt: "salz", createdAt: NOW - 1000, expiresAt: NOW + 86400000, createdBy: "Tina Lang", downloadCount: 2, maxDownloads: 5, files: [{ id: "f1", filename: "angebot.pdf", size: 1200, mime: "application/pdf", storedName: "x1" }] },
  { id: "2", kind: "upload", title: "Abgelaufen A", customerCentralId: A, token: "tok-a2", createdAt: NOW - 5000, expiresAt: NOW - 1, files: [] },
  { id: "3", kind: "download", title: "Gelöscht A", customerCentralId: A, token: "tok-a3", createdAt: NOW, expiresAt: NOW + 1, deletedAt: NOW, files: [] },
  { id: "4", kind: "download", title: "Freigabe B", customerCentralId: B, token: "tok-b", createdAt: NOW, expiresAt: NOW + 86400000, files: [] },
];

function run(customer) {
  const env = KIT.createEnvelope({ app: "share", version: "1", customer });
  buildShareExport(entries, customer, env, { now: NOW });
  const body = JSON.parse(JSON.stringify(env.toJSON()));
  const parsed = KIT.parseEnvelope(body, { app: "share", customer });
  assert.equal(parsed.error, undefined);
  return { body, files: new Map(parsed.value.files.map((f) => [f.path, f.buffer.toString("utf8")])) };
}

test("nur aktive Freigaben von A, mit Dateinamen, ohne Token/Hash/Inhalt", () => {
  const { body, files } = run(A);
  assert.equal(body.found, true);
  const list = JSON.parse(files.get("freigaben.json"));
  assert.deepEqual(list.map((s) => s.titel), ["Angebot A"]);
  assert.equal(list[0].passwortgeschuetzt, true);
  assert.deepEqual(list[0].dateien, [{ name: "angebot.pdf", bytes: 1200 }]);
  assert.ok(files.has("freigaben.csv"));
  const all = [...files.values()].join("\n");
  for (const bad of ["tok-a-geheim", "hash-a", "salz", "x1", "Freigabe B", "Gelöscht A"]) assert.ok(!all.includes(bad), `${bad} im Export`);
  assert.ok(body.notes.some((n) => /1 weitere/.test(n)), "Hinweis auf nicht aktive Freigaben");
});

test("Kunde ohne Freigaben: found=false", () => {
  const { body } = run("cccccccc-3333-4333-8333-cccccccccccc");
  assert.equal(body.found, false);
  assert.equal(body.files.length, 0);
});
