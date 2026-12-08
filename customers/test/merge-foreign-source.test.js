// Review rest L4 (2026-12-07): Name und Nummer eines zusammengeführten Kunden außerhalb des Kreises
// standen trotz gefiltertem mergedFrom im Protokoll („Kunde … hierher zusammengeführt“, `changes`) und im
// Notizkopf des Ziels („Aus zusammengeführtem Kunden …“). Für Beschränkte jetzt neutral; Quellen im Kreis,
// Unbeschränkte, Superuser, `off` und `log` unverändert.
require("@emha/stack-core/service-auth-testkit").install("customers");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { setup, listen } = require("./helper");

setup("customers-merge-foreign-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");

const MODS = ["tool-tickets", "tool-doku", "tool-status", "tool-customers"];
const ACC = {
  nurA: { username: kit.ACCOUNTS.nurA.username, groups: MODS },
  alle: { username: kit.ACCOUNTS.unbeschraenkt.username, groups: MODS },
  root: { username: kit.ACCOUNTS.superuser.username, groups: ["admins", ...MODS] },
};
const markB = kit.marker("B");
const markAlt = kit.marker("ALT"); // früherer Name einer fremden Quelle (Durchklick 2026-12-08, F1)
let server, base, stub;
const C = {};

async function http(method, url, account, body) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "X-Internal-Auth": "test",
      "X-Console-Auth": "console-geheim",
      ...kit.headersFor(ACC[account]),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cap = await kit.capture(res);
  let json = null;
  try { json = JSON.parse(cap.body.toString("utf8")); } catch { /* kein JSON */ }
  return { ...cap, json };
}
const asRoot = async (method, url, body) => {
  const r = await http(method, url, "root", body);
  assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${r.body.toString().slice(0, 200)}`);
  return r.json;
};

before(async () => {
  stub = kit.settingsStub({ app: "customers", centralA: "00000000-0000-4000-8000-000000000000" });
  server = await listen(createApp({ fetch: async () => new Response("{}"), consoleTimeoutMs: 2000 }));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, name, notes] of [
    ["A", "Alpha GmbH", ""],
    ["D", `Delta ${markB} GmbH`, "Notiz der Quelle"],
    ["E", "Echo im Kreis GmbH", "Notiz im Kreis"],
  ]) C[k] = (await asRoot("POST", "/api/customers", { name, notes })).customer;
  // D (fremd) und E (im Kreis) werden in A (im Kreis) zusammengeführt.
  await asRoot("POST", `/api/customers/${C.D.id}/merge`, { targetId: C.A.id });
  await asRoot("POST", `/api/customers/${C.E.id}/merge`, { targetId: C.A.id });
  // F (fremd) hieß früher anders. Seine Vorgeschichte (Anlage, Umbenennung) wandert mit ins Protokoll von A; der
  // frühere Name steht dort in Zusammenfassung und Diff. G (im Kreis) genauso, als Gegenprobe.
  for (const [k, alt, neu] of [["F", `Früher ${markAlt} KG`, "Foxtrot Neu GmbH"], ["G", "Golf Alt im Kreis KG", "Golf Neu im Kreis GmbH"]]) {
    C[k] = (await asRoot("POST", "/api/customers", { name: alt })).customer;
    await asRoot("PUT", `/api/customers/${C[k].id}`, { name: neu });
  }
  await asRoot("POST", `/api/customers/${C.F.id}/merge`, { targetId: C.A.id });
  await asRoot("POST", `/api/customers/${C.G.id}/merge`, { targetId: C.A.id });
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [C.A.id, C.E.id, C.G.id], locations: {} });
});
after(() => {
  stub.restore();
  server.close();
  delete process.env.SCOPE_ENFORCE;
});

const summaries = (json) => json.changes.map((c) => c.summary);

test("on, beschränkt: Protokoll und Notizen des Ziels nennen die fremde Quelle nicht", async () => {
  process.env.SCOPE_ENFORCE = "on";
  for (const [label, url, pick] of [
    ["Akte", `/api/customers/${C.A.id}`, (j) => ({ changes: j.changes, notes: j.customer.notes })],
    ["Protokoll", `/api/customers/${C.A.id}/changes`, (j) => ({ changes: j.changes, notes: "" })],
  ]) {
    const r = await http("GET", url, "nurA");
    assert.equal(r.status, 200, label);
    const got = pick(r.json);
    kit.assertNoMarker(got, [markB]);
    assert.ok(!r.body.toString().includes(C.D.number), `${label}: Nummer der Quelle fehlt`);
    assert.ok(summaries({ changes: got.changes }).some((s) => /^Ein anderer Kunde hierher zusammengeführt: /.test(s)), `${label}: neutraler Eintrag`);
  }
  const akte = await http("GET", `/api/customers/${C.A.id}`, "nurA");
  assert.match(akte.json.customer.notes, /Aus einem zusammengeführten Kunden:\nNotiz der Quelle/);
  // Die Vorgeschichte der Quelle wandert bei der Zusammenführung ins Protokoll des Ziels; für dieses Konto entfällt sie.
  assert.ok(!summaries(akte.json).some((s) => /^Kunde angelegt: (ein anderer Kunde|Delta)/.test(s)), summaries(akte.json).join(" | "));
});

// Zusammenführungen vor der Migration 202612081500_changes_origin tragen keine Herkunft. Für sie bleibt es beim
// Ersetzen des letzten Namens der Quelle (Review rest L4).
test("on, beschränkt: Einträge ohne Herkunft (alte Zusammenführung) nennen den letzten Namen der Quelle nicht", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const db = require("../lib/db").getDb();
  const rows = db.prepare("SELECT id FROM changes WHERE origin_customer_id = ?").all(C.D.id);
  assert.ok(rows.length >= 1, "die Quelle hat Vorgeschichte mit Herkunft");
  db.prepare("UPDATE changes SET origin_customer_id = NULL WHERE origin_customer_id = ?").run(C.D.id);
  try {
    const akte = await http("GET", `/api/customers/${C.A.id}`, "nurA");
    kit.assertNoMarker(akte, [markB]);
    assert.ok(summaries(akte.json).includes("Kunde angelegt: ein anderer Kunde"), summaries(akte.json).join(" | "));
  } finally {
    const put = db.prepare("UPDATE changes SET origin_customer_id = ? WHERE id = ?");
    for (const r of rows) put.run(C.D.id, r.id);
  }
});

test("on, beschränkt: die Protokollsuche findet die fremde Quelle nicht über ihren verborgenen Namen", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const probe = await http("GET", `/api/customers/${C.A.id}/changes?q=${encodeURIComponent(markB)}`, "nurA");
  assert.equal(probe.status, 200);
  assert.deepEqual(probe.json.changes, [], "Suche nach dem Namen der Quelle: kein Treffer");
  const word = await http("GET", `/api/customers/${C.A.id}/changes?q=zusammengef`, "nurA");
  assert.ok(summaries(word.json).some((s) => s.startsWith("Ein anderer Kunde hierher zusammengeführt")), "Suche nach dem sichtbaren Text findet den neutralen Eintrag");
  const open = await http("GET", `/api/customers/${C.A.id}/changes?q=${encodeURIComponent(markB)}`, "alle");
  assert.ok(open.json.changes.length >= 1, "Unbeschränkte finden ihn weiterhin");
});

test("on, beschränkt: Quelle im Kreis bleibt mit Namen und Nummer sichtbar", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const r = await http("GET", `/api/customers/${C.A.id}`, "nurA");
  assert.ok(summaries(r.json).some((s) => s.startsWith(`Kunde „${C.E.name}“ (${C.E.number}) hierher zusammengeführt`)));
  assert.match(r.json.customer.notes, new RegExp(`Aus zusammengeführtem Kunden „${C.E.name}“`));
});

test("unbeschränkt, Superuser, off und log: Protokoll und Notizen unverändert", async () => {
  for (const [mode, account] of [["on", "alle"], ["on", "root"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    const r = await http("GET", `/api/customers/${C.A.id}`, account);
    assert.ok(summaries(r.json).some((s) => s.startsWith(`Kunde „${C.D.name}“ (${C.D.number}) hierher zusammengeführt`)), `${mode}/${account}`);
    assert.ok(r.json.customer.notes.includes(`Aus zusammengeführtem Kunden „${C.D.name}“ (${C.D.number}):`), `${mode}/${account}`);
  }
});

// Durchklick 2026-12-08, F1: ersetzt wurde nur der AKTUELLE Name der Quelle. Frühere Namen standen weiter in der
// mitgewanderten Vorgeschichte („Kunde angelegt: …“, Umbenennungen mit altem Wert). Seit der Migration
// 202612081500_changes_origin trägt jeder mitgewanderte Eintrag seine Herkunft, und Einträge einer Quelle außerhalb
// des Kreises entfallen für beschränkte Konten ganz.
test("on, beschränkt: die Vorgeschichte einer fremden Quelle (frühere Namen) steht in keinem Protokoll", async () => {
  process.env.SCOPE_ENFORCE = "on";
  for (const url of [`/api/customers/${C.A.id}`, `/api/customers/${C.A.id}/changes`, "/api/changes?limit=500", `/api/changes?customerId=${C.A.id}&limit=500`]) {
    const r = await http("GET", url, "nurA");
    assert.equal(r.status, 200, url);
    kit.assertNoMarker(r, [markAlt], url);
    assert.ok(!r.body.toString().includes("Foxtrot"), `${url}: auch der letzte Name der Quelle fehlt`);
    assert.ok(!r.body.toString().includes(C.F.id), `${url}: keine Kennung der Quelle`);
    assert.ok(r.body.toString().includes("Golf Alt im Kreis KG"), `${url}: Vorgeschichte einer Quelle im Kreis bleibt`);
  }
  const probe = await http("GET", `/api/customers/${C.A.id}/changes?q=${encodeURIComponent(markAlt)}`, "nurA");
  assert.deepEqual(probe.json.changes, [], "Suche nach dem früheren Namen: kein Treffer");
});

test("on, beschränkt: das Gesamtprotokoll nennt die fremde Quelle auch im Zusammenführungs-Eintrag nicht", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const r = await http("GET", "/api/changes?limit=500", "nurA");
  kit.assertNoMarker(r, [markB]);
  assert.ok(!r.body.toString().includes(C.D.number), "Nummer der Quelle fehlt");
  assert.ok(summaries(r.json).some((s) => s.startsWith("Ein anderer Kunde hierher zusammengeführt")), "neutraler Eintrag");
});

test("unbeschränkt, off und log: die Vorgeschichte der Quelle bleibt vollständig", async () => {
  for (const [mode, account] of [["on", "alle"], ["on", "root"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    for (const url of [`/api/customers/${C.A.id}/changes`, "/api/changes?limit=500"]) {
      const r = await http("GET", url, account);
      assert.ok(r.body.toString().includes(markAlt), `${mode}/${account} ${url}`);
    }
  }
});

test("eine Kette von Zusammenführungen behält die erste Herkunft", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const markKette = kit.marker("KETTE");
  const h = (await asRoot("POST", "/api/customers", { name: `Hotel ${markKette} KG` })).customer; // fremd
  const i = (await asRoot("POST", "/api/customers", { name: "India im Kreis GmbH" })).customer; // im Kreis
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [C.A.id, C.E.id, C.G.id, i.id], locations: {} });
  await asRoot("POST", `/api/customers/${h.id}/merge`, { targetId: i.id });
  await asRoot("PUT", `/api/customers/${i.id}`, { name: "India Neu im Kreis GmbH" });
  await asRoot("POST", `/api/customers/${i.id}/merge`, { targetId: C.A.id });
  const r = await http("GET", `/api/customers/${C.A.id}/changes?limit=500`, "nurA");
  kit.assertNoMarker(r, [markKette], "Vorgeschichte von H (fremd) bleibt auch über I verborgen");
  assert.ok(r.body.toString().includes("India im Kreis GmbH"), "Vorgeschichte von I (im Kreis) bleibt");
});
