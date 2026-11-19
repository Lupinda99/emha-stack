// Export-Paket der Kundenakte (Paket P13 on-offboarding): know liefert die Einträge EINES Kunden
// als Markdown + JSON und ihre Anhänge. Gefälschter Pool: die SQL-Abfrage muss den Kunden als
// Parameter tragen (kein String-Bau), und Zugangsdaten-Klartexte werden entfernt.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const KIT = require("@emha/stack-core/customer-export-kit");
const { buildKnowExport, entryMarkdown } = require("../lib/customerExport");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const OLD_A = "aaaaaaaa-0000-4000-8000-000000000000";

const ENTRIES = [
  { id: 1, title: "VPN einrichten", category: "Netzwerk", tags: ["vpn"], context: "Zugang: Passwort: Geheim2026!", solution_steps: ["Client installieren", "pw=abc123def"], template: "anleitung", visibility: "kunde", customer_central_id: A, created_by: "t.lang", created_at: new Date("2026-09-01T10:00:00Z"), updated_at: new Date("2026-09-02T10:00:00Z"), ticket_number: "4711" },
  { id: 2, title: "Altlast", category: "Sonstiges", tags: [], context: "", solution_steps: [], template: "stoerung_loesung", visibility: "intern", customer_central_id: OLD_A, created_at: new Date("2026-08-01T10:00:00Z"), updated_at: new Date("2026-08-01T10:00:00Z") },
  { id: 3, title: "Geheim B", category: "Sonstiges", tags: [], context: "nur B", solution_steps: [], template: "stoerung_loesung", visibility: "intern", customer_central_id: B, created_at: new Date(), updated_at: new Date() },
];
const ATTACHMENTS = [
  { id: 10, entry_id: 1, filename: "a1.png", original_name: "Bild 1.png", mime_type: "image/png", size_bytes: 4 },
  { id: 11, entry_id: 3, filename: "b1.png", original_name: "B.png", mime_type: "image/png", size_bytes: 4 },
];

function fakePool(calls) {
  return {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM entries/.test(sql)) {
        assert.ok(!sql.includes(A) && !sql.includes(B), "Kundenkennung im SQL-Text statt als Parameter");
        const ids = params[0];
        return { rows: ENTRIES.filter((e) => ids.includes(e.customer_central_id)) };
      }
      if (/FROM attachments/.test(sql)) {
        const ids = params[0];
        return { rows: ATTACHMENTS.filter((a) => ids.includes(a.entry_id)) };
      }
      throw new Error(`unerwartete Abfrage: ${sql}`);
    },
  };
}

test("nur Einträge des Kunden (inkl. zusammengeführter Kennung), Markdown + JSON + Anhänge, Kennwort entfernt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "know-export-"));
  fs.writeFileSync(path.join(dir, "a1.png"), "PNGA");
  fs.writeFileSync(path.join(dir, "b1.png"), "PNGB");
  const calls = [];
  const env = KIT.createEnvelope({ app: "know", version: "1", customer: A });
  await buildKnowExport({ pool: fakePool(calls), scopeIds: [A, OLD_A], uploadDir: dir }, env);
  const body = JSON.parse(JSON.stringify(env.toJSON()));
  const parsed = KIT.parseEnvelope(body, { app: "know", customer: A });
  assert.equal(parsed.error, undefined);
  const files = new Map(parsed.value.files.map((f) => [f.path, f.buffer]));
  const md = [...files.keys()].filter((p) => p.endsWith(".md"));
  assert.equal(md.length, 2);
  const vpn = files.get(md.find((p) => p.includes("VPN"))).toString("utf8");
  assert.match(vpn, /^# VPN einrichten/);
  assert.match(vpn, /Client installieren/);
  assert.ok(!vpn.includes("Geheim2026!") && !vpn.includes("abc123def"), "Kennwort im Markdown");
  const att = [...files.keys()].find((p) => p.endsWith("Bild 1.png"));
  assert.ok(att, "Anhang fehlt");
  assert.equal(files.get(att).toString(), "PNGA");
  const all = [...files.values()].map((b) => b.toString("utf8")).join("\n");
  assert.ok(!all.includes("Geheim B") && !all.includes("PNGB") && !all.includes("nur B"));
  assert.ok(files.has("eintraege.json"));
  assert.ok(body.notes.some((n) => /entfernt/.test(n)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Kunde ohne Einträge: found=false", async () => {
  const env = KIT.createEnvelope({ app: "know", version: "1", customer: "cccccccc-3333-4333-8333-cccccccccccc" });
  await buildKnowExport({ pool: fakePool([]), scopeIds: ["cccccccc-3333-4333-8333-cccccccccccc"], uploadDir: os.tmpdir() }, env);
  assert.equal(env.toJSON().found, false);
});

test("fehlende Anhangsdatei wird übersprungen, nicht abgebrochen", async () => {
  const env = KIT.createEnvelope({ app: "know", version: "1", customer: A });
  await buildKnowExport({ pool: fakePool([]), scopeIds: [A], uploadDir: path.join(os.tmpdir(), "gibt-es-nicht-know") }, env);
  const body = env.toJSON();
  assert.ok(body.skipped.some((s) => s.path.endsWith("Bild 1.png")));
});

test("entryMarkdown: Vorlagen-Überschriften und Kopfdaten", () => {
  const md = entryMarkdown({ title: "T", category: "C", tags: ["x"], context: "K", solution_steps: ["S1"], template: "stoerung_loesung", visibility: "intern", created_at: new Date("2026-01-01T00:00:00Z"), updated_at: new Date("2026-01-01T00:00:00Z") }, []);
  assert.match(md, /^# T\n/);
  assert.match(md, /Kategorie: C/);
  assert.match(md, /1\. S1/);
});
