// Wissensportal: Prüfung, Rechte und Reihenfolge ohne Datenbank (lib/portal.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../lib/portal");

test("Bereich: Name Pflicht, Umfang global oder persönlich", () => {
  assert.ok(P.validateSection({ title: "Telefonie", scope: "personal" }).value);
  assert.ok(P.validateSection({ title: "  ", scope: "personal" }).error);
  assert.ok(P.validateSection({ title: "x".repeat(81), scope: "global" }).error);
  assert.ok(P.validateSection({ title: "X", scope: "alle" }).error);
  assert.deepEqual(P.validateSection({ title: " Neu " }, { partial: true }).value, { title: "Neu" });
});

test("Inhalt: Link nur mit http(s), Notiz und Suche nicht leer, Eintrag mit ID", () => {
  assert.equal(P.validateItem({ kind: "link", label: "Hersteller", url: "https://example.com/doku" }).value.url, "https://example.com/doku");
  assert.ok(P.validateItem({ kind: "link", label: "Böse", url: "javascript:alert(1)" }).error);
  assert.ok(P.validateItem({ kind: "link", label: "", url: "https://example.com" }).error);
  assert.ok(P.validateItem({ kind: "note", body: "" }).error);
  assert.equal(P.validateItem({ kind: "note", body: "**Merke:** Port 5060" }).value.body, "**Merke:** Port 5060");
  assert.ok(P.validateItem({ kind: "search", label: "Drucker", body: "" }).error);
  assert.equal(P.validateItem({ kind: "entry", entryId: "12" }).value.entryId, 12);
  assert.ok(P.validateItem({ kind: "entry" }).error);
  assert.ok(P.validateItem({ kind: "quatsch" }).error);
  // Beim Bearbeiten gilt die gespeicherte Art, nicht was mitgeschickt wird.
  assert.ok(P.validateItem({ url: "ftp://x" }, { partial: true, kind: "link" }).error);
  assert.deepEqual(P.validateItem({ label: "Neu" }, { partial: true, kind: "link" }).value, { label: "Neu" });
});

test("Rechte: persönlich nur der Besitzer, geteilt der Ersteller oder mit Recht; sehen geteilt alle", () => {
  const mine = { scope: "personal", owner: "anna", createdBy: "anna" };
  const glob = { scope: "global", owner: null, createdBy: "carla" };
  assert.equal(P.canModify(mine, "anna", false), true);
  assert.equal(P.canModify(mine, "ben", true), false, "auch mit Globalrecht nicht fremde persönliche Bereiche");
  assert.equal(P.canModify(glob, "ben", false), false);
  assert.equal(P.canModify(glob, "ben", true), true);
  assert.equal(P.canModify(glob, "carla", false), true, "wer teilt, pflegt seinen Bereich weiter");
  assert.equal(P.canModify({ scope: "global", owner: null, createdBy: null }, "", false), false);
  assert.equal(P.canSee(mine, "ben"), false);
  assert.equal(P.canSee(glob, "ben"), true);
});

test("Reihenfolge der geteilten Bereiche ordnet nur, wer das Recht hat", () => {
  const mine = { scope: "personal", owner: "anna", createdBy: "anna" };
  const glob = { scope: "global", owner: null, createdBy: "carla" };
  assert.equal(P.canReorder(mine, "anna", false), true);
  assert.equal(P.canReorder(glob, "carla", false), false, "Ersteller ändert Inhalt, nicht die gemeinsame Reihenfolge");
  assert.equal(P.canReorder(glob, "ben", true), true);
  assert.equal(P.canReorder(glob, "ben", false), false);
});

test("Reihenfolge: nach oben/unten tauscht mit dem Nachbarn, Ränder bleiben stehen", () => {
  const rows = [{ id: 1, position: 0 }, { id: 2, position: 1 }, { id: 3, position: 2 }];
  assert.deepEqual(P.moveInOrder(rows, 2, "up").map((r) => r.id), [2, 1, 3]);
  assert.deepEqual(P.moveInOrder(rows, 2, "down").map((r) => r.id), [1, 3, 2]);
  assert.deepEqual(P.moveInOrder(rows, 1, "up").map((r) => r.id), [1, 2, 3]);
  assert.equal(P.moveInOrder(rows, 9, "up"), null);
});

// Tiefe-Runde 2026-09-26: Einträge von Kunden im Papierkorb erscheinen im Wissensportal nicht mehr
// (vorher blieb der Titel über den LEFT JOIN sichtbar).
test("portal.load: blendet Einträge von Kunden im Papierkorb aus", async () => {
  const { createPortalStore } = require("../lib/portal");
  const pool = {
    async query(sql) {
      if (/FROM portal_sections s/.test(sql)) return { rows: [{ id: 1, scope: "global", title: "A", owner: null, created_by: "x", position: 0, hidden: false }] };
      if (/FROM portal_items i/.test(sql)) {
        return {
          rows: [
            { id: 10, section_id: 1, kind: "entry", entry_id: 5, entry_title: "Sichtbar", entry_customer_central_id: null, position: 0 },
            { id: 11, section_id: 1, kind: "entry", entry_id: 6, entry_title: "Geheim", entry_customer_central_id: "trash-1", position: 1 },
            { id: 12, section_id: 1, kind: "link", entry_id: null, label: "L", url: "https://x", position: 2 },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const store = createPortalStore(pool);
  const [section] = await store.load("u", { trashed: new Set(["trash-1"]) });
  assert.deepEqual(section.items.map((i) => i.id), [10, 12]);
  const [all] = await store.load("u");
  assert.equal(all.items.length, 3, "ohne Papierkorb-Menge unverändert");
});
