const test = require("node:test");
const assert = require("node:assert/strict");
const { ATTENTION_LIMIT, buildAttentionItems, entryDeepLink } = require("../lib/attention");

test("entryDeepLink baut einen Deep-Link auf den Eintrag, Basis-URL ohne doppelten Slash", () => {
  assert.equal(entryDeepLink("https://know.example.test/", 42), "https://know.example.test/?entry=42");
  assert.equal(entryDeepLink("https://know.example.test", 42), "https://know.example.test/?entry=42");
});

test("buildAttentionItems formt eine fällige Zeile in ein AttentionItem", () => {
  const rows = [
    { id: 7, title: "3CX Trunk", customer: null, customer_central_id: null, due_since: "2026-01-01T00:00:00.000Z" },
  ];
  const items = buildAttentionItems(rows, "https://know.example.test");
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    id: "know:7",
    severity: "info",
    module: "know",
    customer: null,
    object: { type: "entry", label: "3CX Trunk", url: "https://know.example.test/?entry=7" },
    problem: "Prüfung fällig",
    since: "2026-01-01T00:00:00.000Z",
    impact: null,
    owner: null,
    ownerName: null,
    action: { label: "Prüfen", url: "https://know.example.test/?entry=7" },
    // Vertrag 2.3: Fälligkeit für „Heute" (Glocke der Shell).
    kind: "pruefung",
    dueAt: "2026-01-01T00:00:00.000Z",
  });
});

test("buildAttentionItems trägt owner UND ownerName im Schema (Vertrag 2.1, Review-Runde 1 Befund 2) -- beide null, know weist niemandem eine Prüfung zu", () => {
  const rows = [{ id: 1, title: "x", customer: null, customer_central_id: null, due_since: "2026-01-01T00:00:00.000Z" }];
  const items = buildAttentionItems(rows, "https://know.example.test");
  assert.ok("owner" in items[0]);
  assert.ok("ownerName" in items[0]);
  assert.equal(items[0].owner, null);
  assert.equal(items[0].ownerName, null);
});

test("buildAttentionItems setzt customer, wenn der Eintrag an einen Kunden gebunden ist", () => {
  const rows = [{ id: 3, title: "VPN-Ausfall", customer: "ACME GmbH", customer_central_id: "c-1", due_since: "2026-02-02T00:00:00.000Z" }];
  const items = buildAttentionItems(rows, "https://know.example.test");
  assert.deepEqual(items[0].customer, { id: "c-1", name: "ACME GmbH" });
});

test("buildAttentionItems kappt auf ATTENTION_LIMIT, auch wenn mehr Zeilen übergeben werden", () => {
  const rows = Array.from({ length: ATTENTION_LIMIT + 5 }, (_, i) => ({
    id: i,
    title: `Eintrag ${i}`,
    customer: null,
    customer_central_id: null,
    due_since: "2026-01-01T00:00:00.000Z",
  }));
  const items = buildAttentionItems(rows, "https://know.example.test");
  assert.equal(items.length, ATTENTION_LIMIT);
});

test("buildAttentionItems mit leerer/fehlender Liste liefert eine leere Liste", () => {
  assert.deepEqual(buildAttentionItems([], "https://know.example.test"), []);
  assert.deepEqual(buildAttentionItems(undefined, "https://know.example.test"), []);
});
