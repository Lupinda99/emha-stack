// share in der Operations Console (Re-Audit R4/S4): attention (Vertrag 2.3) und search (Vertrag 2.1).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildAttention, buildSearch, EINGANG_DUE_MS } = require("../../lib/console");

const NOW = Date.parse("2026-09-26T10:00:00Z");
const H = 3600e3;
const BASE = "https://share.example.test";

function entry(over = {}) {
  return {
    id: "id-" + Math.random().toString(36).slice(2, 8),
    kind: "request",
    title: "Belege Q3",
    createdAt: NOW - 48 * H,
    expiresAt: NOW + 72 * H,
    disabled: false,
    deletedAt: null,
    createdByUsername: "anna",
    createdByName: "Anna Admin",
    customerCentralId: null,
    customerName: null,
    ticketNumber: null,
    files: [],
    ...over,
  };
}
const file = (over = {}) => ({ id: "f", filename: "rechnung.pdf", uploadedAt: NOW - 2 * H, uploaderName: "Kunde Meier", seenAt: null, ...over });

test("ungesehener Kunden-Upload wird kind eingang mit dueAt = erster Upload + 4 h, Kunde und Besitzer", () => {
  const e = entry({ customerCentralId: "c-1", customerName: "Meier GmbH", files: [file({ uploadedAt: NOW - 3 * H }), file({ id: "g", uploadedAt: NOW - 1 * H })] });
  const { items } = buildAttention([e], { now: NOW, baseUrl: BASE });
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.kind, "eingang");
  assert.equal(it.id, `share:eingang-${e.id}`);
  assert.equal(it.dueAt, new Date(NOW - 3 * H + EINGANG_DUE_MS).toISOString());
  assert.equal(it.since, new Date(NOW - 3 * H).toISOString());
  assert.deepEqual(it.customer, { id: "c-1", name: "Meier GmbH" });
  assert.equal(it.owner, "anna");
  assert.match(it.problem, /2 neue Dateien von Kunde Meier/);
  assert.equal(it.action.url, `${BASE}/?share=${e.id}`);
});

test("gesehene Uploads, eigene Uploads (ohne uploaderName), Freigaben (send) und Papierkorb erzeugen keinen Eingang", () => {
  const items = buildAttention(
    [
      entry({ files: [file({ seenAt: NOW - H })] }),
      entry({ files: [file({ uploaderName: null })] }),
      entry({ kind: "send", files: [file()] }),
      entry({ deletedAt: NOW - H, files: [file()] }),
    ],
    { now: NOW, baseUrl: BASE }
  ).items;
  assert.deepEqual(items, []);
});

test("leere Anfrage, die binnen 24 h abläuft, wird kind frist mit dueAt = Ablauf; weiter entfernte nicht", () => {
  const soon = entry({ expiresAt: NOW + 5 * H });
  const later = entry({ expiresAt: NOW + 48 * H });
  const expired = entry({ expiresAt: NOW - H });
  const { items } = buildAttention([soon, later, expired], { now: NOW, baseUrl: BASE });
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "frist");
  assert.equal(items[0].dueAt, new Date(NOW + 5 * H).toISOString());
});

test("visible() filtert attention und search (nur eigene ohne share.alle-sehen)", () => {
  const mine = entry({ files: [file()] });
  const foreign = entry({ createdByUsername: "ben", files: [file()] });
  const visible = (e) => e.createdByUsername === "anna";
  assert.equal(buildAttention([mine, foreign], { now: NOW, baseUrl: BASE, visible }).items.length, 1);
  assert.equal(buildSearch([mine, foreign], "belege", { now: NOW, baseUrl: BASE, visible }).results.length, 1);
});

test("search findet Titel, Dateinamen, Kunde und Ticketnummer; kurze Anfragen und Papierkorb liefern nichts", () => {
  const a = entry({ title: "Belege Q3" });
  const b = entry({ title: "Logo", kind: "send", files: [file({ filename: "belege-scan.pdf" })] });
  const c = entry({ title: "Vertrag", customerName: "Belegfabrik AG" });
  const d = entry({ title: "Übergabe", ticketNumber: "4711" });
  const gone = entry({ title: "Belege alt", deletedAt: NOW - H });
  const r = buildSearch([a, b, c, d, gone], "beleg", { now: NOW, baseUrl: BASE }).results;
  assert.deepEqual(r.map((x) => x.label), ["Belege Q3", "Logo", "Vertrag"]);
  assert.equal(r[0].type, "freigabe");
  assert.match(r[0].sub, /Datei-Anfrage · aktiv · 0 Dateien/);
  assert.equal(r[0].url, `${BASE}/?share=${a.id}`);
  assert.deepEqual(buildSearch([d], "4711", { now: NOW, baseUrl: BASE }).results.map((x) => x.label), ["Übergabe"]);
  assert.deepEqual(buildSearch([a], "b", { now: NOW, baseUrl: BASE }).results, []);
});
