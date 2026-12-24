// Korrekturen nach der Live-Prüfung Stufe 1 (2026-12-20, fix2): Namen der Anschlüsse, Rückansicht mit Platte,
// Schrankblatt, Typenschild/Blindblech in den Daten. Ohne Datenbank; die Abläufe gegen das echte Schema stehen in den
// *-db.test.js (laufen nur in der CI).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const M = require("./public/racks-model.js");
const L = require("./public/racks-library.js");
const { VENDOR_MODELS } = require("./public/racks-vendors.js");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

// FRITZ!Box 7690 wie nach dem Einbau: 4 RJ45 (WAN/LAN, LAN 1-3), 1 Strom, DSL, 2 × FON, USB.
function fritz() {
  const m = L.findModel("fritzbox-7690");
  const counts = L.modelCounts(m);
  const ports = [];
  let id = 1;
  for (let i = 1; i <= counts.port_count; i++) ports.push({ id: id++, kind: "rj45", port_number: i });
  for (let i = 0; i < counts.power_port_count; i++) ports.push({ id: id++, kind: "power", port_number: counts.port_count + 1 + i });
  L.extraPorts(m).forEach((e, i) => ports.push({ id: id++, kind: e.kind, port_number: L.EXTRA_BASE + i, label: e.label }));
  return { id: 1, library_model: "fritzbox-7690", ports };
}

test("Punkt 2: ein Anschluss heißt überall wie am Gerät (LAN 1, FON 1, DSL), nie mit der rohen Nummer", () => {
  const d = fritz();
  const names = d.ports.map((p) => M.portDisplay(p, d));
  assert.deepEqual(names.slice(0, 4), ["WAN/LAN", "LAN 1", "LAN 2", "LAN 3"]);
  assert.ok(names.includes("DSL") && names.includes("FON 1") && names.includes("FON 2"), names.join(" | "));
  assert.ok(!names.some((n) => /^(Port \d|Telefon)/.test(n)), `rohe Nummer: ${names.join(" | ")}`);
  // Kurzform für „frei: …“ (LAN 1 belegt ⇒ nicht in der Liste, die übrigen mit Namen)
  const free = d.ports.filter((p) => p.kind === "rj45" && p.id !== 2).map((p) => M.portShort(p, d));
  assert.deepEqual(free, ["WAN/LAN", "LAN 2", "LAN 3"]);
});

test("Punkt 2: ohne Modell und bei reinen Zahlen bleibt es bei Nummer bzw. „Strom n“", () => {
  const plain = { ports: [{ id: 1, kind: "rj45", port_number: 1 }, { id: 2, kind: "power", port_number: 2 }] };
  assert.equal(M.portDisplay(plain.ports[0], plain), "Port 1");
  assert.equal(M.portDisplay(plain.ports[1], plain), "Strom 1");
  const sw = { library_model: "aruba-1930-24g-jl682a", ports: [{ id: 1, kind: "rj45", port_number: 1 }, { id: 2, kind: "rj45", port_number: 2 }] };
  assert.equal(M.portDisplay(sw.ports[0], sw), "Port 1");
  assert.equal(M.portShort(sw.ports[1], sw), "2");
});

test("Punkt 2: eine Gegenstelle in einem anderen Schrank trägt denselben Namen (Art, Nummer in der Art, Modell des Geräts)", () => {
  assert.equal(M.peerPortText("rj45", 2, 2, "fritzbox-7690"), "LAN 1");
  assert.equal(M.peerPortText("tae", 1002, 2, "fritzbox-7690"), "FON 2");
  assert.equal(M.peerPortText("rj45", 5, 5, null), "Port 5");
  assert.equal(M.peerPortText("tae", 1002, 2, null), "Telefon 2");
});

test("Punkt 2: Freie Ports, Kabeldialog, Verdeckte Anschlüsse und Patchliste benutzen denselben Helfer", () => {
  const racks = read("public/app-racks.js");
  assert.match(racks, /RMf\.portShort\(p, entry\.device\)/);
  assert.match(racks, /RM\.portDisplay\(found\.port, found\.device\)/);
  const tools = read("public/rack-tools.js");
  assert.match(tools, /peerPortText\(c\.port_b_kind, c\.port_b_number, c\.port_b_ordinal, c\.device_b_model\)/);
  assert.match(tools, /library_model: d\.library_model/);
  const routes = read("rack-routes.js");
  assert.match(routes, /d\.library_model AS device_model/);
  assert.match(routes, /da\.library_model AS device_a_model/);
});

test("Punkt 5: Modellwechsel mit Kabel: verständlicher Satz mit Anschluss und Gegenstelle", () => {
  const src = read("rack-routes.js");
  assert.match(src, /Modell kann nicht gewechselt werden/);
  assert.match(src, /hängt noch ein Kabel zu/);
  assert.match(src, /Kabel erst trennen\./);
  assert.ok(!/haben Verbindungen/.test(src), "alte knappe Meldung steht noch da");
});

test("Punkt 1: die Rückansicht zeichnet auch die Platte eines Geräts der anderen Seite; Chip-Texte werden nicht auf drei Zeichen gekürzt", () => {
  const stage = read("public/racks-stage-ui.js");
  assert.match(stage, /layout\.panel\[m\.side === M\.sideOf\(d\) \? "front" : "rear"\]/);
  assert.ok(!/\.slice\(0, 3\)/.test(stage), "racks-stage-ui.js kürzt noch auf drei Zeichen");
  assert.ok(!/\.slice\(0, 3\)/.test(read("public/racks-library-ui.js")), "racks-library-ui.js kürzt noch auf drei Zeichen");
  assert.match(stage, /data-name="\$\{escapeHtml\(name\)\}" aria-label=/, "voller Name für Vorleser, auch wo die Nummer nicht hineinpasst");
  assert.match(stage, /nr \? "" : "is-bare"/);
  assert.match(read("public/styles.css"), /\.port\.is-bare \.port-nr \{ visibility: hidden; \}/);
});

function sheet() {
  const window = { dokuRackModel: M, dokuRackCables: require("./public/racks-cables.js"), dokuRackShelf: require("./public/racks-shelf.js"), dokuRackLibrary: L, dokuRackPanel: require("./public/racks-panel.js") };
  const ctx = {
    window, document: {}, history: {},
    TYPE_LABELS: { switch: "Switch", other: "Sonstiges" },
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    rackPeerFor: () => null,
    rackCheckedText: () => "",
  };
  vm.createContext(ctx);
  vm.runInContext(read("public/racks-view-ui.js"), ctx);
  vm.runInContext(read("public/racks-print-ui.js"), ctx);
  return ctx;
}

test("Punkt 3: Schrankblatt: voller Name in der Geräteliste, die Zeile im Raster kürzt per CSS mit „…“", () => {
  const ctx = sheet();
  const name = "Aruba Instant On 1960 48G Class4/6 PoE 2XGT 2SFP+ 600W (JL809A)";
  const rack = { id: 1, name: "R", customer_name: "K", height_u: 4, depth_mm: 800 };
  const html = ctx.rackSheetHtml(rack, [{ id: 1, name, type: "switch", position_u: 2, height_u: 1, mount_side: "front", port_count: 0, power_w: 40, ports: [] }], []);
  assert.match(html, /<span class="rs-name"><strong>Aruba Instant On 1960 48G/);
  assert.match(html, /<h2>Geräte<\/h2>/);
  assert.match(html, new RegExp(`<td>${name.replace(/[+()/]/g, "\\$&")}</td>`));
  const css = read("public/styles.css");
  assert.match(css, /\.rs-name \{[^}]*text-overflow: ellipsis[^}]*white-space: nowrap/);
  assert.match(css, /\.rs-facts \{ flex: 0 100 auto;/);
});

test("Punkt 4: 3D: die Beschriftung auf hellem Gehäuse nimmt die dunkle Schrift der Platte", () => {
  const src = read("public/racks-3d.js");
  assert.match(src, /spec\.panel && spec\.tone === "light"/);
  assert.match(src, /const inkBase = pnl \? pnl\.inkLight : tones\.ink;/);
});

test("Punkt 6: keine doppelte Kennung rn-power; die Quelle des JL682A nennt die Serie, nicht allein das JL681A", () => {
  const racks = read("public/app-racks.js");
  assert.equal((racks.match(/id="rn-power"/g) || []).length, 0);
  assert.match(racks, /id="rn-power-source"/);
  const m = VENDOR_MODELS.find((x) => x.id === "aruba-1930-24g-jl682a");
  assert.match(m.quelle.join(" "), /Serie JL680A–JL686A/);
});

test("Punkt 7: 1,5 HE im 2-HE-Platz: der Rest ist Blindblech; Typenschild hinter dem Gerätenamen der Fronten", () => {
  const sf = VENDOR_MODELS.find((m) => m.id === "starface-advanced-v8");
  for (const side of ["front", "rear"]) {
    const f = sf.panel[side];
    const body = f.items.find((i) => i.t === "body");
    const blank = f.items.find((i) => i.t === "blank");
    assert.ok(blank, `${side}: Blindblech fehlt`);
    assert.ok(Math.abs(body.y + body.h - blank.y) < 0.2 && Math.abs(blank.y + blank.h - f.h) < 0.2, `${side}: Blech schließt nicht an`);
  }
  const rc = VENDOR_MODELS.find((m) => /rc100/.test(m.id) && m.panel);
  const front = rc.panel.front.items;
  assert.ok(front.some((i) => i.t === "led"), "RC100: Status-LED fehlt");
  const key = front.find((i) => i.t === "tx" && i.key);
  assert.ok(key, "RC100: Typenschild-Text fehlt");
  assert.ok(front.some((i) => i.t === "plate"), "RC100: Typenschild-Fläche fehlt");
  assert.ok(!front.some((i) => i.t === "led" && /:/.test(i.n || "")), "LED-Name mit Doppelpunkt");
});

test("Punkt 8: Fronten ohne Anschlüsse: Typenschild mit Namen, LED mit Beschriftung, kräftiger Rand und der Name bleibt bei kleiner Zeichnung", () => {
  const fb = VENDOR_MODELS.find((m) => m.id === "fritzbox-7690");
  const front = fb.desk.front.items;
  assert.ok(front.some((i) => i.t === "plate"));
  assert.ok(front.some((i) => i.t === "tx" && i.key && /7690/.test(i.v)));
  assert.ok(front.filter((i) => i.t === "led").every((i) => i.w >= 3));
  const css = read("public/styles.css");
  assert.match(css, /\.rk-panel\.tone-light \.pn-body \{ stroke: var\(--muted\)/);
  assert.match(css, /is-tiny \.pn-text:where\(\.is-key, \.is-cap\) \{ display: block; \}/);
  const P = require("./public/racks-panel.js");
  assert.ok(!/pn-plate/.test(P.svg(fb.desk.front)), "2D: das Typenschild kommt aus dem Text, nicht aus der Zeichnung");
  assert.match(P.textsHtml(fb.desk.front), /pn-text is-middle is-key/);
  assert.match(P.textsHtml(fb.desk.front), /pn-text is-middle is-cap/, "LED-Beschriftung bleibt bei kleiner Zeichnung");
  const calls = [];
  P.drawCanvas({ fillRect: (...a) => calls.push(a), set fillStyle(v) {}, set globalAlpha(v) {}, set font(v) {}, set textAlign(v) {}, set textBaseline(v) {}, fillText() {} }, fb.desk.front, { x: 0, y: 0, w: 508, h: 126 }, { body: "#fff", ear: "#ccc", hole: "#000", socket: "#555", grille: "#555", lcd: "#233", led: "#0a0", ink: "#111" });
  assert.ok(calls.length > 5);
});
