const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ATTACHMENT_MAX_BYTES, formatFileSize, addToQueue, queueStatusLabel, queueStatusTone, uploadableItems,
} = require("../public/attachmentQueue.js");

const f = (name, size) => ({ name, size });

test("addToQueue nimmt mehrere Dateien auf einmal und überspringt Doppelte (Name + Größe)", () => {
  let q = addToQueue([], [f("a.pdf", 10), f("b.png", 20)]);
  q = addToQueue(q, [f("a.pdf", 10), f("a.pdf", 11)]);
  assert.deepEqual(q.map((i) => `${i.file.name}:${i.file.size}`), ["a.pdf:10", "b.png:20", "a.pdf:11"]);
  assert.ok(q.every((i) => i.status === "wartet"));
});

test("addToQueue markiert Dateien über der Servergrenze, lädt sie aber nie hoch", () => {
  const q = addToQueue([], [f("gross.iso", ATTACHMENT_MAX_BYTES + 1), f("genau.zip", ATTACHMENT_MAX_BYTES)]);
  assert.equal(q[0].status, "zu-gross");
  assert.equal(q[1].status, "wartet");
  assert.deepEqual(uploadableItems(q).map((i) => i.file.name), ["genau.zip"]);
});

test("addToQueue verändert die übergebene Liste nicht", () => {
  const start = [];
  addToQueue(start, [f("a", 1)]);
  assert.equal(start.length, 0);
});

test("fehlgeschlagene Uploads lassen sich erneut senden, fertige nicht", () => {
  const q = addToQueue([], [f("a", 1), f("b", 1), f("c", 1)]);
  q[0].status = "fertig";
  q[1].status = "fehler";
  assert.deepEqual(uploadableItems(q).map((i) => i.file.name), ["b", "c"]);
});

test("Status immer mit Zeichen und Wort, nie nur Farbe", () => {
  for (const status of ["wartet", "laeuft", "fertig", "fehler", "zu-gross"]) {
    const label = queueStatusLabel({ status, error: "Speicherplatz für Anhänge ist erschöpft." });
    assert.match(label, /^[–…✓✕] \S/, `${status}: ${label}`);
  }
  assert.equal(queueStatusTone({ status: "fertig" }), "badge-ok");
  assert.equal(queueStatusTone({ status: "fehler" }), "badge-danger");
  assert.match(queueStatusLabel({ status: "zu-gross" }), /25 MB/);
});

test("formatFileSize nach de-DE", () => {
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1536), "1,5 KB");
  assert.equal(formatFileSize(25 * 1024 * 1024), "25 MB");
});
