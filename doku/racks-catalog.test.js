// Modellkatalog (2026-12-25): die erzeugte Datei selbst, Suche und Mitliefern (lib/rack-catalog.js), Suchroute, Zeichnung im Schrank,
// Treffer im Dialog und die Suche im Browser (public/racks-catalog-ui.js) in einer Attrappe.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const C = require("./lib/rack-catalog");
const L = require("./public/racks-library");
const M = require("./public/racks-model");
const Q = require("./public/racks-quickadd");
const routes = require("./rack-catalog-routes");

const file = JSON.parse(fs.readFileSync(C.FILE, "utf8"));
const rows = file.modelle;
const DATA = ["rj45", "sfp"];
let id = 1;
// Gerät, wie es beim Einbau entsteht: Anschlüsse in der Zählung der Datenbank (rack-routes.js createPorts, insertExtraPorts).
function deviceOf(m, over = {}) {
  const c = L.modelCounts(m);
  const names = L.coreNames(m);
  const ports = [];
  for (const [kind, n] of [["rj45", c.port_count], ["sfp", c.sfp_port_count], ["power", c.power_port_count]]) {
    for (let i = 0; i < n; i++) ports.push({ id: id++, port_number: ports.length + 1, kind, label: names[kind][i] || "" });
  }
  L.extraPorts(m).forEach((x, i) => ports.push({ id: id++, port_number: L.EXTRA_BASE + i, kind: x.kind, label: x.label }));
  return { id: id++, name: m.name, type: m.type, height_u: m.height_u, library_model: m.id, mount_side: "front", ports, ...c, ...over };
}

test("Datei: Quelle, Lizenz und Stand stehen darin, sie bleibt klein", () => {
  assert.deepEqual([file.lizenz, file.felder.length], ["CC0 1.0", 12]);
  assert.match(file.adresse, /^https:\/\/github\.com\/netbox-community\/devicetype-library$/);
  assert.match(file.stand, /^[0-9a-f]{40} \d{4}-\d{2}-\d{2}$/);
  assert.ok(fs.statSync(C.FILE).size < 1024 * 1024, "unter 1 MB");
  assert.ok(rows.length > 3000, `nur ${rows.length} Modelle`);
});

test("Jede Kennung passt in die Datenbank, ist eindeutig und keinem eingebauten Modell im Weg", () => {
  const own = new Set(L.MODELS.map((m) => m.id));
  const seen = new Set();
  for (const [key] of rows) {
    assert.match(key, /^nb-[a-z0-9]/);
    assert.ok(L.ID_PATTERN.test(key), key);
    assert.ok(!seen.has(key) && !own.has(key), `${key} doppelt`);
    seen.add(key);
  }
});

test("Jedes Modell: bekannte Art, erlaubte Zahlen, Namen kurz, sauber und nur einmal je Art", () => {
  const known = new Set(L.CATEGORIES.map((c) => c.id));
  for (const r of rows) {
    const m = C.modelOf(r);
    const c = L.modelCounts(m);
    assert.ok(known.has(m.category) && m.type, m.id);
    assert.ok(Number.isInteger(m.height_u) && m.height_u >= 1 && m.height_u <= 10, `${m.id}: ${m.height_u} HE`);
    assert.ok(c.port_count <= 96 && c.sfp_port_count <= 64 && c.power_port_count <= 96, `${m.id}: zu viele Anschlüsse`);
    assert.ok(c.port_count + c.sfp_port_count + c.power_port_count > 0, `${m.id}: ohne Anschlüsse`);
    assert.ok(!M.deviceExtrasFrom({ ...L.toTemplateFields(m), mount_side: "front" }).error, m.id);
    const d = deviceOf(m);
    const shown = d.ports.map((p) => M.portDisplay(p, d));
    assert.equal(new Set(shown.map((n, i) => `${d.ports[i].kind}|${n}`)).size, shown.length, `${m.id}: ${shown.filter((n, i) => shown.indexOf(n) !== i)}`);
    for (const text of [m.name, m.vendor, ...m.article, ...shown]) {
      assert.ok(text && text.length <= 100 && text === text.trim(), `${m.id}: ${JSON.stringify(text)}`);
      assert.doesNotMatch(text, /[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/, m.id);
    }
  }
});

function noOverlap(m, lay) {
  for (const p of lay.ports) assert.ok(p.x - p.w / 2 > -0.001 && p.x + p.w / 2 < 1.001 && p.y - p.h / 2 > -0.001 && p.y + p.h / 2 < 1.001, `${m.id}: ${p.name || p.portNumber} ragt über die Platte`);
  for (const face of ["front", "rear"]) {
    const list = lay.ports.filter((p) => p.face === face);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      const over = Math.abs(a.x - b.x) * lay.widthMm < ((a.w + b.w) / 2) * lay.widthMm - 0.05 && Math.abs(a.y - b.y) * lay.heightMm < ((a.h + b.h) / 2) * lay.heightMm - 0.05;
      assert.ok(!over, `${m.id} (${face}): ${a.portNumber} und ${b.portNumber} überlappen`);
    }
  }
}

test("Jede Zeichnung: Netzwerk vorn, alle Buchsen auf der Platte, keine Überlappung", () => {
  for (const r of rows) {
    const m = C.modelOf(r);
    const lay = L.portPositions(deviceOf(m, m.mount === "desk" ? { shelf_id: 1, width_mm: 200, height_mm: 40 } : {}));
    assert.equal(lay.source, "library", m.id);
    for (const p of lay.ports) if (DATA.includes(p.kind)) assert.equal(p.face, "front", `${m.id}: ${p.portNumber} hinten`);
    noOverlap(m, lay);
  }
});

test("Auf dem Fachboden richtet sich die Zeichnung nach den Maßen am Gerät", () => {
  for (const q of ["GS108E", "Vigor2860", "FG-60F", "DS118"]) {
    const m = C.search(q).models[0];
    for (const [w, h] of [[150, 30], [240, 45], [100, 170], [440, 44]]) {
      const lay = L.portPositions(deviceOf(m, { shelf_id: 1, width_mm: w, height_mm: h }));
      assert.deepEqual([lay.source, lay.widthMm, lay.heightMm], ["library", w, h], m.id);
      noOverlap(m, lay);
    }
  }
});

// Bekannte Geräte: Artikel- oder Modellnummer, RJ45 samt Verwaltung, SFP, HE (0 = Tischgerät). Nach Kenntnis der Datenblätter eingetragen, nicht
// aus der Sammlung abgeschrieben.
const KNOWN = [
  ["USW-Pro-48-POE", 48, 4, 1], ["USW-Pro-24-POE", 24, 2, 1], ["USW-Pro-48", 48, 4, 1], ["FG-40F", 5, 0, 1], ["FG-60F", 10, 0, 1],
  ["C9200L-24P-4G", 25, 4, 1], ["C9200L-48P-4X", 49, 4, 1], ["C9300-48P", 49, 0, 1], ["CBS350-24P-4G", 24, 4, 1], ["CBS220-48T-4G", 48, 4, 1],
  ["J9773A", 24, 4, 1], ["J9772A", 48, 4, 1], ["JL255A", 24, 4, 1], ["GS108E", 8, 0, 1], ["GS724T", 24, 2, 1], ["GS728TPPv3", 24, 4, 1], ["TL-SG108E", 8, 0, 0],
  ["TL-SG3428X", 24, 4, 1], ["DGS-1210-28P", 24, 4, 1], ["CRS326-24G-2S+RM", 24, 2, 1], ["CRS354-48G-4S+2Q+RM", 49, 6, 1], ["EX2300-24T", 24, 4, 1], ["EX3400-48P", 49, 6, 1],
  ["MS120-8", 8, 2, 1], ["MS225-48LP", 49, 4, 1], ["MX68", 12, 0, 1], ["PowerEdge R640", 5, 0, 1], ["PowerEdge R440", 3, 0, 1], ["PowerEdge T350", 3, 0, 5],
  ["DS118", 1, 0, 0], ["TS-453D", 2, 0, 0], ["GS-3652X", 48, 4, 1], ["1790VAW", 4, 0, 0], ["XGS 136", 12, 2, 1], ["TZ370", 8, 0, 1], ["TZ470", 8, 2, 1],
  ["US-24", 24, 2, 1], ["USW-24", 24, 2, 1], ["USW-48-POE", 48, 4, 1], ["USW-16-POE", 16, 2, 1], ["USW-Aggregation", 0, 8, 1], ["UDM-Pro", 9, 2, 1], ["UDM-SE", 9, 2, 1],
  ["US-8-60W", 8, 0, 0], ["CBS250-24T-4G", 24, 4, 1], ["C1300-24T-4G", 24, 4, 1], ["C1200-48T-4G", 48, 4, 1], ["FS-124F", 24, 4, 1], ["FS-148F-POE", 48, 4, 1], ["FG-70F", 10, 0, 1],
  ["GS-3152X", 48, 4, 1], ["GS-4554XP", 49, 6, 1], ["XGS1930-28", 24, 4, 1], ["TL-SG3428", 24, 4, 1], ["TL-SG2428P", 24, 4, 1], ["TL-SG105E", 5, 0, 0], ["TL-SG116E", 16, 0, 0],
  ["EX3400-24T", 25, 6, 1], ["PowerEdge R650", 3, 0, 1], ["PowerEdge R750", 3, 0, 2], ["J9775A", 48, 4, 1], ["J9776A", 24, 4, 1], ["JL253A", 24, 4, 1], ["JL254A", 48, 4, 1],
  ["JL354A", 24, 4, 1], ["JL355A", 48, 4, 1], ["XGS 107", 8, 1, 1], ["XGS 116", 8, 1, 1], ["XGS 126", 12, 2, 1], ["TZ270", 8, 0, 1], ["TZ570", 8, 2, 1], ["TZ670", 8, 2, 1],
  ["NSa 2700", 17, 3, 1], ["RB5009UG+S+IN", 8, 1, 0], ["CRS328-24P-4S+RM", 24, 4, 1], ["CRS309-1G-8S+IN", 1, 8, 1], ["CCR2004-16G-2S+", 16, 2, 1], ["MS210-48LP", 49, 4, 1],
  ["GS308E", 8, 0, 0], ["GS348", 48, 0, 1], ["GS728TP", 24, 4, 1], ["DGS-1100-24", 24, 0, 1], ["DGS-1210-10P", 8, 2, 1], ["DS120j", 1, 0, 0], ["TS-464", 2, 0, 0], ["RS1619xs+", 4, 0, 1],
];
test("Stichprobe bekannter Geräte: Anschlüsse und Höhe stimmen mit dem Datenblatt überein", () => {
  const wrong = [];
  for (const [q, rj45, sfp, he] of KNOWN) {
    const want = q.toLowerCase();
    const m = C.search(q).models.find((x) => x.article.some((a) => a.toLowerCase() === want) || x.name.toLowerCase().endsWith(` ${want}`));
    if (!m) {
      wrong.push(`${q}: fehlt`);
      continue;
    }
    const c = L.modelCounts(m);
    const got = [c.port_count, c.sfp_port_count, m.mount === "desk" ? 0 : m.height_u];
    if (got.join() !== [rj45, sfp, he].join()) wrong.push(`${q} (${m.name}): ${got} statt ${[rj45, sfp, he]}`);
  }
  assert.deepEqual(wrong, []);
});

test("Suche: genaue Nummer zuerst, auch ohne Striche und mit Hersteller, Filter, Grenze und Gesamtzahl", () => {
  const names = (q, f) => C.search(q, f).models.map((m) => m.name);
  assert.equal(names("USW-Pro-48")[0], "Ubiquiti UniFi Switch 48 Pro");
  assert.equal(names("uswpro48")[0], "Ubiquiti UniFi Switch 48 Pro");
  assert.match(names("C9200L-24P")[0], /^Cisco Catalyst 9200L-24P/);
  assert.match(names("cisco c9200l24p")[0], /^Cisco Catalyst 9200L-24P/);
  assert.equal(names("J9773A")[0], "Aruba 2530-24G-PoE+");
  assert.deepEqual(names("gibt-es-nicht-4711"), []);
  const all = C.search("switch", { limit: 5 });
  assert.equal(all.models.length, 5);
  assert.ok(all.total > 1000);
  assert.ok(C.search("", { vendor: "LANCOM", limit: 100 }).models.every((m) => m.vendor === "LANCOM"));
  assert.ok(C.search("24", { category: "patchpanel" }).models.every((m) => m.category === "patchpanel"));
  assert.equal(C.search("switch", { limit: 0 }).models.length, 0);
});

test("Umfang für die Filter: Hersteller und Arten zählen, was die Suche findet", () => {
  const meta = C.meta();
  assert.equal(meta.vendors.reduce((s, v) => s + v.count, 0), meta.count);
  assert.equal(meta.categories.reduce((s, v) => s + v.count, 0), meta.count);
  // Die Auswahl „Art“ im Dialog kommt von den eingebauten Modellen und muss für den Katalog reichen.
  const offered = new Set(L.categoriesUsed().map((c) => c.id));
  assert.ok(meta.categories.every((c) => offered.has(c.id)));
});

test("Nicht mehr geführte Modelle: nicht mehr angeboten, für eingebaute Geräte weiter bekannt", () => {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "katalog-"));
  const small = path.join(dir, "k.json");
  const old = [...rows[0]];
  old[10] = `${old[10]}x`;
  fs.writeFileSync(small, JSON.stringify({ stand: "", modelle: [old, rows[1]] }));
  const cat = C.createCatalog(small);
  assert.equal(cat.meta().count, 1);
  assert.equal(cat.search(old[2]).models.some((m) => m.id === old[0]), false);
  assert.equal(cat.find(old[0]).id, old[0]);
  fs.rmSync(dir, { recursive: true });
});

test("Server mit gesteckten Netzwerkkarten: der Hinweis sagt, dass Anschlüsse fehlen", () => {
  assert.match(C.search("PowerEdge R740", { category: "server" }).models.find((m) => m.name.endsWith("R740")).hinweis, /Netzwerkkarten sind .* Einschübe/);
  assert.doesNotMatch(C.search("PowerEdge R640").models[0].hinweis, /Einschübe/);
  // PoE-Switch: die Angabe der Sammlung ist oft der Höchstwert.
  assert.match(C.search("USW-Pro-24-PoE").models[0].hinweis, /Höchstwert samt PoE/);
  assert.doesNotMatch(C.search("CRS326-24G-2S+RM").models[0].hinweis, /PoE/);
});

test("Mitliefern: jede Antwort trägt die Modelle, die darin vorkommen – einmal, auch verschachtelt und in Listen", () => {
  const [a, b] = [rows[0][0], rows[1][0]];
  const out = C.attachModels({ devices: [{ library_model: a }, { library_model: a }, { library_model: "aruba-1930-24g-jl682a" }], connections: [{ device_b_model: b }], leer: null, am: new Date() });
  assert.deepEqual(out.rack_models.map((m) => m.id), [a, b]);
  const list = C.attachModels([{ rack: 1 }, { devices: [{ library_model: b }] }]);
  assert.ok(Array.isArray(list));
  assert.deepEqual([list[0].rack_models.map((m) => m.id), list[1].rack_models], [[b], undefined]);
  const plain = { devices: [{ library_model: null }, { library_model: "nb-gibt-es-nicht" }], note: a };
  assert.equal(C.attachModels(plain), plain, "nichts dabei: Antwort bleibt, wie sie ist");
  // Patchliste: die Gegenstelle nennt ihr Modell als `model`.
  assert.equal(C.attachModels({ ports: [{ peer: { model: a } }] }).rack_models[0].id, a);
  const sent = [];
  const res = { statusCode: 200, json: (body) => sent.push(body) };
  C.withModels({}, res, () => {});
  res.json({ library_model: a });
  res.statusCode = 409;
  res.json({ library_model: a, error: "Nein." });
  assert.deepEqual(sent.map((x) => !!x.rack_models), [true, false], "Fehler bleiben unberührt");
});

test("Suchroute: Angaben werden vor der Suche geprüft", () => {
  const S = routes.searchFrom;
  assert.deepEqual(S({}), { q: "", category: "", vendor: "", limit: 40 });
  assert.deepEqual(S({ q: " c9200l ", art: "switch", hersteller: "Cisco", limit: "5" }), { q: "c9200l", category: "switch", vendor: "Cisco", limit: 5 });
  for (const bad of [{ q: ["a", "b"] }, { q: { x: "1" } }, { q: "x".repeat(101) }, { hersteller: "x".repeat(101) }, { art: "kaffee" }, { limit: "0" }, { limit: "101" }, { limit: "-1" }, { limit: "5; DROP" }]) {
    assert.ok(S(bad).error, JSON.stringify(bad));
  }
});

test("Suchroute über HTTP: Umfang, Treffer, Hinweis auf Treffer außerhalb des Filters", async () => {
  const app = require("express")();
  routes(app);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const get = async (query) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/rack-models${query}`);
    return { status: r.status, body: await r.json() };
  };
  try {
    const meta = (await get("")).body;
    assert.deepEqual([meta.count, meta.rack_models.length], [C.meta().count, 0]);
    assert.ok(meta.vendors.some((v) => v.name === "Cisco") && meta.categories.length > 5);
    const hit = (await get("?q=FG-60F&limit=3")).body;
    assert.equal(hit.rack_models[0].name, "Fortinet FortiGate 60F");
    assert.ok(hit.total >= 1 && hit.rack_models.length <= 3 && hit.elsewhere === 0);
    const other = (await get("?q=FG-60F&hersteller=Cisco")).body;
    assert.deepEqual([other.total, other.elsewhere > 0], [0, true]);
    assert.equal((await get("?art=kaffee")).status, 400);
    assert.equal((await get("?q=a&q=b")).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("Schnell-Hinzufügen: Katalogtreffer stehen hinter allem Eigenen und in der Reihenfolge des Servers", () => {
  const found = C.search("C9200L-24P").models;
  const src = {
    inventory: [{ id: 1, name: "Zentral-Switch c9200l-24p", geraetetyp: "Switch", ip_adresse: "" }],
    templates: [{ id: 2, name: "C9200L-24P Vorlage", type: "switch", height_u: 1 }, { id: 3, name: "Aus dem Katalog", type: "switch", height_u: 1, library_model: found[1].id }],
    library: L.OFFERED, catalog: found,
  };
  const hits = Q.candidates(src, "C9200L-24P", 60);
  assert.deepEqual(hits.slice(0, 2).map((h) => h.kind), ["template", "inventory"]);
  assert.deepEqual(hits.slice(2).map((h) => h.id), found.filter((m) => m !== found[1]).map((m) => m.id), "ohne das Modell, zu dem es schon eine Vorlage gibt");
  assert.deepEqual([hits[2].kind, hits[2].library_model, hits[2].port_count, hits[2].sfp_port_count], ["library", found[0].id, 25, 4]);
  assert.equal(hits[2].sub, `Katalog · ${found[0].article[0]} · Switch · 1 HE · schematisch`);
  // Weitergetippt, die neue Antwort steht noch aus: was nicht mehr passt, verschwindet sofort.
  assert.deepEqual(Q.candidates({ catalog: found }, "C9200L-24PXG", 60).map((h) => h.name).every((n) => /24PXG/.test(n)), true);
  assert.equal(Q.candidates({ catalog: found }, "C9200L-24P", 60, { vendor: "Fortinet" }).length, 0);
  assert.equal(Q.candidates({ catalog: found }, "c9200l24p", 60).length, found.length, "ohne Striche wie auf dem Server");
});

test("Tischgerät aus dem Katalog: geschätzte Maße, damit es auf dem Fachboden Platz findet", () => {
  const [hit] = Q.candidates({ catalog: C.search("Vigor2860").models }, "Vigor2860");
  assert.deepEqual([hit.mount, hit.dims], ["desk", { w: 200, h: 40, guess: true }]);
  assert.equal(Q.deskPreviewAt(hit, { devices: [], rackHeight: 12, side: "front", positionU: 3 }).fits, true);
  const [rack] = Q.candidates({ catalog: C.search("C9300-48P").models }, "C9300-48P");
  assert.equal(rack.dims, null, "ein Schrankgerät braucht keine");
});

test("Anmelden im Browser: nur Katalogmodelle, kein eingebautes wird ersetzt, die Auswahl bleibt, wie sie ist", () => {
  const win = {};
  const ctx = vm.createContext({ window: win });
  for (const f of ["racks-model.js", "racks-vendors.js", "racks-fronts.js", "racks-library.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "public", f), "utf8").replace('typeof window !== "undefined" ? window : globalThis', "window"), ctx, { filename: f });
  }
  const B = win.dokuRackLibrary;
  const m = JSON.parse(JSON.stringify(C.search("FG-60F").models[0]));
  assert.equal(B.findModel(m.id), null, "ohne Antwort vom Server unbekannt");
  B.addModels([m, { ...m, id: "aruba-1930-24g-jl682a", name: "Fälschung" }, { id: "nb-kaputt" }, null, { ...m, id: "nb-<b>" }]);
  assert.equal(B.findModel(m.id).name, "Fortinet FortiGate 60F");
  assert.notEqual(B.findModel("aruba-1930-24g-jl682a").name, "Fälschung");
  assert.equal(B.findModel("nb-kaputt"), null);
  assert.equal(B.OFFERED.length, L.OFFERED.length);
  B.addModels(undefined);
  // Gezeichnet und benannt wie auf dem Server.
  const d = deviceOf(L.findModel(m.id));
  assert.deepEqual(JSON.parse(JSON.stringify(B.portPositions(d))), JSON.parse(JSON.stringify(L.portPositions(d))));
});

// --- Suche im Browser -----------------------------------------------------------------------------------------------------------

function browser(answer) {
  const calls = [];
  const win = { stackFormat: { number: (n) => n.toLocaleString("de-DE") }, dokuRackLibrary: L, dokuRackQuickAdd: Q };
  const ctx = vm.createContext({
    window: win, URLSearchParams, setTimeout, clearTimeout,
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    api: (url) => {
      calls.push(url);
      return answer(url);
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "racks-catalog-ui.js"), "utf8"), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  return { calls, run, search: (onChange, delay = 5) => Object.assign(ctx, { __on: onChange, __delay: delay }) && run("createRackCatalogSearch(__on, { delay: __delay })"), note: (found, f) => run("rackCatalogNoteHtml")(found, f) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const answerFor = (url) => ({ rack_models: [{ id: `nb-${new URLSearchParams(url.split("?")[1]).get("q")}` }], total: 1, elsewhere: 0 });

test("Suche im Browser: erst nach einer Pause, eine Anfrage je Suchwort, Bekanntes ohne neue Anfrage", async () => {
  const b = browser(async (url) => answerFor(url));
  let changes = 0;
  const s = b.search(() => changes++);
  assert.equal(s.ask({ q: "c" }).state, "idle", "ein Zeichen fragt noch nicht");
  for (const q of ["c9", "c92", "c920"]) assert.equal(s.ask({ q }).state, "loading");
  await wait(25);
  assert.deepEqual([b.calls.length, changes], [1, 1]);
  assert.match(b.calls[0], /q=c920/);
  const found = s.ask({ q: "c920" });
  assert.deepEqual([found.state, found.models[0].id], ["done", "nb-c920"]);
  s.ask({ q: "c9200" });
  await wait(25);
  assert.equal(s.ask({ q: "c920" }).state, "done", "aus dem Speicher");
  assert.equal(b.calls.length, 2);
  assert.equal(s.ask({ q: "" }).models.length, 0);
});

test("Suche im Browser: eine überholte Antwort zählt nicht, die alten Treffer bleiben bis zur neuen stehen", async () => {
  const open = {};
  const b = browser((url) => new Promise((resolve) => { open[new URLSearchParams(url.split("?")[1]).get("q")] = () => resolve(answerFor(url)); }));
  let changes = 0;
  const s = b.search(() => changes++, 0);
  s.ask({ q: "alt" });
  await wait(10);
  s.ask({ q: "neu" });
  await wait(10);
  open.alt();
  await wait(5);
  assert.deepEqual([changes, s.ask({ q: "neu" }).state], [0, "loading"], "die langsame alte Antwort ändert nichts");
  open.neu();
  await wait(5);
  assert.deepEqual([changes, s.ask({ q: "neu" }).models[0].id], [1, "nb-neu"]);
  const next = s.ask({ q: "neuer" });
  assert.deepEqual([next.state, next.models[0].id], ["loading", "nb-neu"], "bis zur nächsten Antwort");
});

test("Suche im Browser: Fehler steht da und lässt sich wiederholen", async () => {
  let broken = true;
  const b = browser(async (url) => {
    if (broken) throw new Error("weg");
    return answerFor(url);
  });
  const s = b.search(() => {});
  s.ask({ q: "c9200" });
  await wait(25);
  const found = s.ask({ q: "c9200" });
  assert.equal(found.state, "error");
  assert.match(b.note(found), /^✕ Der Modellkatalog antwortet gerade nicht\. <button type="button"[^>]*data-catalog-retry/);
  broken = false;
  s.retry();
  assert.equal(s.ask({ q: "c9200" }).state, "loading");
  await wait(10);
  assert.equal(s.ask({ q: "c9200" }).state, "done");
});

test("Zeile unter den Treffern: ohne Suchwort der Umfang, danach was fehlt", async () => {
  const info = { count: 3478, vendors: [{ name: "Cisco", count: 2 }], categories: [{ id: "switch", count: 2166 }] };
  const b = browser(async (url) => (url === "/api/rack-models" ? info : { rack_models: [{ id: "nb-a" }], total: 90, elsewhere: 0 }));
  const idle = { state: "idle", models: [], total: 0 };
  assert.equal(b.note(idle), "", "Umfang noch unbekannt");
  await b.run("loadRackCatalogInfo()");
  await b.run("loadRackCatalogInfo()");
  assert.equal(b.calls.length, 1, "einmal je Seite");
  assert.equal(b.note(idle), "Die Suche kennt 3.478 weitere Modelle: Modell oder Artikelnummer eintippen.");
  assert.equal(b.note(idle, { category: "switch" }), "Die Suche kennt 2.166 weitere Modelle dieser Art: Modell oder Artikelnummer eintippen.");
  assert.equal(b.note(idle, { category: "fachboden" }), "");
  assert.equal(b.note(idle, { vendor: "Generisch" }), "");
  assert.equal(b.note({ state: "loading" }), "Suche im Modellkatalog …");
  assert.match(b.note({ state: "done", models: [1, 2], total: 90 }), /^Die ersten 2 von 90 Modellen/);
  // Ein Hersteller, den nur der Katalog führt, zeigt seine Modelle auch ohne Suchwort.
  const s = b.search(() => {});
  assert.equal(s.ask({ vendor: "Cisco" }).state, "loading");
  assert.equal(s.ask({ vendor: "Generisch" }).state, "idle");
  await wait(20);
});

test("Verdrahtung: ein Ort zum Anmelden, Suche in allen Dialogen, das Modell am Gerät bleibt in der Auswahl", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  assert.match(read("public/app.js"), /if \(rackModels && window\.dokuRackLibrary\) window\.dokuRackLibrary\.addModels\(rackModels\);\s+return data;/);
  const html = read("public/index.html");
  assert.ok(html.indexOf("/racks-library-ui.js") < html.indexOf('/racks-catalog-ui.js?v=__BUILD__"'));
  for (const f of ["public/racks-quickadd-ui.js", "public/racks-library-ui.js"]) assert.match(read(f), /createRackCatalogSearch\(/, f);
  assert.match(read("public/racks-quickadd-ui.js"), /wireRackCatalogPick\("qa", document\.getElementById\("qa-model"\)\)/);
  const app = read("public/app-racks.js");
  assert.match(app, /\$\{rackCatalogPickHtml\("d"\)\}/);
  assert.match(app, /wireRackCatalogPick\("d", document\.getElementById\("d-template"\), "lib:"\)/);
  // Eine USV hat einen Netzwerkanschluss, den das Formular nicht zeigt: Speichern darf ihn nicht auf 0 setzen.
  assert.match(app, /const portless = PORTLESS_TYPES\.includes\(fd\.get\("type"\)\) && fd\.get\("type"\) !== device\.type;/);
  assert.match(app, /const portless = PORTLESS_TYPES\.includes\(typeSelect\.value\) && !libraryModel;/);
  const ctx = vm.createContext({ window: { dokuRackLibrary: L, dokuRackQuickAdd: Q }, escapeHtml: (s) => String(s ?? "") });
  for (const f of ["public/racks-library-ui.js", "public/racks-catalog-ui.js"]) vm.runInContext(read(f), ctx);
  const field = vm.runInContext("rackLibraryModelFieldHtml", ctx)("rn", { type: "firewall", library_model: "nb-fortinet-fg-60f" });
  assert.match(field, /<optgroup label="Aus dem Modellkatalog"><option value="nb-fortinet-fg-60f" selected>Fortinet FortiGate 60F<\/option>/);
  assert.match(field, /id="rn-catalog-q" type="search"/);
  assert.doesNotMatch(field, /name="[^"]*catalog/, "das Suchfeld wird nicht mitgespeichert");
  assert.match(field, /Quelle: NetBox-Sammlung \(CC0\)/);
});
