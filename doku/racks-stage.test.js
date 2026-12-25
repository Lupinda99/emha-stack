"use strict";
// Schrankzeichnung und Kabelübersicht (2026-12-23): Maße aus public/racks-stage.js, dazu die Oberfläche
// (racks-stage-ui.js, racks-side-ui.js, app-racks.js) in einer Browser-Attrappe. Ein Schrank und mehrere nebeneinander
// benutzen dieselbe Zeichnung.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("./public/racks-stage.js");
const L = require("./public/racks-library.js");
const { device, sample, open } = require("./test/rack-sample.js");
const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");

// --- Maße -------------------------------------------------------------------------------------------------------------

test("Zeilen: normal eine je HE; im Patch-Modus fallen freie Abschnitte ab 3 HE zu einem Streifen zusammen", () => {
  const used = S.usedSet([{ position_u: 3, height_u: 1 }, { position_u: 6, height_u: 2 }]);
  assert.deepEqual([...used], [3, 6, 7]);
  const plain = S.rowMap(12, used);
  assert.deepEqual([plain.rows, plain.at(1), plain.at(12), plain.strips.length], [12, 0, 11, 0]);
  const p = S.rowMap(12, used, { compress: true });
  // HE 1–2 und 4–5 sind zu kurz und bleiben stehen, HE 8–12 wird ein Streifen
  assert.deepEqual(p.strips, [{ from: 8, to: 12, at: 7, rows: S.STRIP_ROWS }]);
  assert.equal(p.rows, 7 + S.STRIP_ROWS);
  assert.equal(p.at(7), 6);
  assert.ok(p.folded(8) && p.folded(12) && !p.folded(7));
  // ein Streifen davor verschiebt alles Folgende
  const late = S.rowMap(10, S.usedSet([{ position_u: 9, height_u: 1 }]), { compress: true });
  assert.equal(late.at(9), S.STRIP_ROWS);
  assert.equal(late.rows, S.STRIP_ROWS + 2);
  // leerer Schrank: nichts zusammenlegen, es gäbe nichts zu sehen
  assert.equal(S.rowMap(42, new Set(), { compress: true }).rows, 42);
});

test("Namensspalte: ein Fünftel der Karte, neben einem einzelnen Schrank so viel, wie übrig bleibt", () => {
  assert.equal(S.tagWidth(420, 60), 92, "zwei Schränke am Notebook");
  const wide = S.tagWidth(734, 68);
  assert.equal(S.unitPx("auto", { rows: 12, availW: 734 - 68 - wide, availH: 900 }), S.SIZE.normal.max, "am Notebook gehört den Namen, was der Schrank nicht braucht – er bleibt so groß");
  assert.ok(wide > 220, String(wide));
  assert.equal(S.tagWidth(734, 160), 161, "mit eingezeichneten Kabeln wird es enger, der Schrank schrumpft dafür nicht");
  assert.equal(S.tagWidth(900, 68), 240);
  assert.equal(S.tagWidth(1600, 68), 280);
});

test("Größe: Normal folgt dem Fenster in lesbaren Grenzen, Einpassen zeigt alles, eine gemerkte Zahl gilt", () => {
  const big = { rows: 42, availW: 900 };
  assert.equal(S.unitPx("auto", { ...big, availH: 700 }), S.SIZE.normal.min, "Notebook: 42 HE rollen, statt zu schrumpfen");
  assert.equal(S.unitPx("auto", { ...big, availH: 2160 }), S.SIZE.normal.max);
  assert.equal(S.unitPx("auto", { rows: 6, availW: 900, availH: 900 }), S.SIZE.normal.max, "kleiner Schrank wird nicht aufgeblasen");
  // zu zweit am Notebook: die Breite entscheidet, unter MIN_U geht es nicht
  assert.equal(S.unitPx("auto", { rows: 42, availW: 28 * S.ASPECT + 1, availH: 700 }), 28);
  assert.equal(S.unitPx("auto", { rows: 42, availW: 100, availH: 700 }), S.MIN_U);
  // Patchen: größer, weil Anschlüsse getroffen werden müssen
  assert.equal(S.unitPx("auto", { rows: 11, availW: 2000, availH: 5000, patching: true }), S.SIZE.patch.max);
  assert.equal(S.unitPx("auto", { rows: 42, availW: 2000, availH: 700, patching: true }), S.SIZE.patch.min);
  // Einpassen: ganz zu sehen
  const fit = S.unitPx("fit", { ...big, availH: 700 });
  assert.ok(fit * 42 <= 700 && (fit + 1) * 42 > 700, String(fit));
  assert.equal(S.unitPx(0.5, { ...big, availH: 700 }), 38);
  assert.equal(S.faceWidth(36), Math.round((36 * 482.6) / 44.45), "Blende im echten Seitenverhältnis");
});

test("Gemerkte Größe: Unbekanntes fällt auf Normal zurück, Schritte bleiben in den Grenzen", () => {
  assert.deepEqual(["fit", "auto", null, "", "0.75", "99", "abc"].map(S.parseChoice), ["fit", "auto", "auto", "auto", 0.75, "auto", "auto"]);
  assert.equal(S.zoomStep(36, 1), 0.5);
  assert.equal(S.zoomStep(36, -1), 0.4);
  // Jeder Schritt ändert die Zeichnung, in beide Richtungen bis zur Grenze (Review 12-23: hing nach „−“ fest).
  const px = (z) => S.unitPx(z, { rows: 1, availW: 1, availH: 1 });
  for (const dir of [1, -1]) {
    let u = 36;
    for (let i = 0; i < 20; i++) {
      const next = px(S.zoomStep(u, dir));
      if (next === u) break;
      assert.ok(dir > 0 ? next > u : next < u);
      u = next;
    }
    assert.equal(u, px(dir > 0 ? S.ZOOM.max : S.ZOOM.min));
  }
});

test("Druck: ein Schrank mit 42 HE und zwei nebeneinander passen auf ein Blatt A4", () => {
  const one = S.printZoom({ units: 1, unitW: 700, height: 42 * 36 + 40 });
  assert.ok((42 * 36 + 40) * one <= 830, String(one));
  const two = S.printZoom({ units: 2, unitW: 660, gap: 16, height: 1590 });
  assert.ok((2 * 660 + 16) * two <= 720 && 1590 * two <= 830, String(two));
  assert.equal(S.printZoom({ units: 1, unitW: 500, height: 200 }), 0.7, "kleine Schränke nicht größer als nötig");
});

test("Anschlüsse: Herstellerzeichnung maßgenau, sonst höher; Strom rund; einstellige Nummern so groß wie zweistellige", () => {
  assert.deepEqual(S.portBox({ w: 0.03, h: 0.3 }, 400, 36, { drawn: true }), { w: 12, h: 10.8 });
  const plain = S.portBox({ w: 0.03, h: 0.3 }, 400, 36);
  assert.ok(plain.h > 10.8 && plain.h <= 36 * 0.66);
  const two = S.portBox({ w: 0.03, h: 0.3, multi: true }, 400, 36);
  assert.ok(2 * two.h < 36, "zwei Reihen übereinander berühren sich nicht");
  const power = S.portBox({ kind: "power", w: 0.05, h: 0.3 }, 400, 36);
  assert.equal(power.w, power.h);
  assert.equal(S.nrFont(12, 18, 1), S.nrFont(12, 18, 2));
  assert.equal(S.nrFont(5, 6, 2), 0, "unlesbar klein: keine Nummer");
  assert.equal(S.nrFont(6.7, 9, 2), 0);
  assert.equal(S.nrFont(6.7, 9, 2, 1.25), 4.8, "auf feinem Bildschirm noch scharf");
  assert.equal(S.nrFont(5, 9, 2, 3), 0, "aber nicht beliebig klein");
});

test("Kurzname: Artikelnummer und Baureihen-Beiwort fallen weg, der Rest bleibt", () => {
  assert.equal(S.shortName("Aruba Instant On 1960 12XGT 4SFP+ (JL805A)"), "Aruba 1960 12XGT 4SFP+");
  assert.equal(S.shortName("HPE OfficeConnect 1820-24G-PoE+ 185W (J9983A)"), "HPE 1820-24G-PoE+ 185W");
  assert.equal(S.shortName("Glasfaser Patchfeld (Halle)"), "Glasfaser Patchfeld (Halle)");
  assert.equal(S.shortName("Fachboden 1 HE, 600 mm tief"), "Fachboden");
  assert.equal(S.shortName("Fachboden 2 HE, 750 mm tief (hohe Last)"), "Fachboden");
  assert.equal(S.shortName("Patchfeld 24 Port, 1 HE"), "Patchfeld 24 Port");
  assert.equal(S.shortName("Server 2 HE"), "Server 2 HE", "selbst vergebene Namen bleiben");
  assert.equal(S.shortName(""), "");
});

// --- Oberfläche -------------------------------------------------------------------------------------------------------

// Ein Schrank als Markup, wie ihn die Fläche zeichnet.
function unitHtml(ui, unit, connections, { patching = false, u = 36 } = {}) {
  return ui.run("patchUi.on = __p; rackUnitHtml(rackUnitModel(__unit, __p), { u: __u, faceW: window.dokuRackStage.faceWidth(__u), tagW: 160, lane: 10, simple: false, connections: __c })", {
    __unit: unit, __p: patching, __u: u, __c: new Map(connections.flatMap((c) => [[c.port_a_id, c], [c.port_b_id, c]])),
  });
}

test("Nebeneinander sieht jeder Schrank genauso aus wie allein", () => {
  const s = sample();
  const ui = open(s);
  const alone = unitHtml(ui, s.one.units[0], s.connections);
  assert.equal(unitHtml(ui, s.pair.units[0], s.connections), alone);
  // Dieselben Funktionen bauen beide Ansichten: Leiste, Fläche, Kabelübersicht
  const pair = pub("racks-pair-ui.js");
  for (const f of ["rackBarsHtml(ws", "rackWorkHtml(ws)", "rackWorkMount(ws)"]) {
    assert.ok(pair.includes(f), `racks-pair-ui.js: ${f}`);
    assert.ok(pub("app-racks.js").includes(f), `app-racks.js: ${f}`);
  }
});

test("Kabel sind beim Öffnen nicht eingezeichnet, auch keine Uplinks – in 2D wie in 3D", () => {
  const s = sample();
  const ui = open(s);
  assert.equal(ui.run("rackShownPurposes.size"), 0);
  const legend = ui.run("rackCableLegendHtml(__c)", { __c: s.connections });
  assert.equal((legend.match(/aria-pressed="false"/g) || []).length, 2, "Daten und Uplink aus");
  assert.doesNotMatch(legend, /aria-pressed="true"/);
  assert.ok(ui.run("rackHiddenSet().has('daten') && rackHiddenSet().has('uplink')"), "die 3D-Szene blendet alles aus, was nicht eingeschaltet ist");
});

test("Kabelübersicht steht nach der Fläche im Markup und in der rechten Spalte; unter 640 px darunter, nie darüber", () => {
  const s = sample();
  const ui = open(s);
  const html = ui.run("rackWorkHtml(__ws)", { __ws: s.pair });
  assert.ok(html.indexOf("data-rack-stage") > 0 && html.indexOf("data-rack-stage") < html.indexOf('id="rack-side"'));
  const css = pub("styles.css");
  const block = css.slice(css.indexOf(".rack-work {"), css.indexOf("}", css.indexOf(".rack-work {")));
  assert.match(block, /grid-template-columns: minmax\(0, 1fr\) var\(--rack-side-w\)/);
  // Genau eine Umschaltung auf eine Spalte, und zwar am Handy.
  const single = [...css.matchAll(/\n( *)\.rack-work \{ grid-template-columns: minmax\(0, 1fr\); \}/g)];
  assert.equal(single.length, 1);
  assert.match(css.slice(css.lastIndexOf("@media", single[0].index), single[0].index), /max-width: 640px/);
  assert.doesNotMatch(css, /\.rack-side \{[^}]*[;{\s]order:/);
});

test("Kabelübersicht: nach Gerätepaaren, zwischen den Schränken zuerst; Auswahl klappt mit Aktionen auf", () => {
  const s = sample();
  const ui = open(s);
  const html = ui.run("rackSideHtml(__ws)", { __ws: s.pair });
  assert.ok(html.indexOf("Zwischen den Schränken") > 0 && html.indexOf("Zwischen den Schränken") < html.indexOf("In links"));
  assert.match(html, /Patchfeld A<\/span>.*Switch links/s);
  assert.match(html, /rack-cable-badge[^>]*>U</, "Uplink trägt sein Zeichen, nicht nur Farbe");
  assert.doesNotMatch(html, /data-link-cut/);
  const open1 = ui.run("rackSelectedCableId = 1; rackSideListHtml()");
  assert.match(open1, /data-link-edit>Bearbeiten …</);
  assert.equal((open1.match(/data-link-move=/g) || []).length, 2, "Umstecken an beiden Enden");
  assert.match(open1, /data-link-cut/);
  // Lesende sehen das Kabel, ändern aber nichts
  const reader = open(s, { canWrite: false });
  reader.run("rackSideHtml(__ws)", { __ws: s.pair });
  const ro = reader.run("rackSelectedCableId = 1; rackSideListHtml()");
  assert.match(ro, /data-link-edit>Ansehen …</);
  assert.doesNotMatch(ro, /data-link-move|data-link-cut/);
  // Suche beginnt in einem anderen Schrank wieder leer
  ui.run('rackSide.query = "A 15"; rackSideHtml(__ws)', { __ws: s.pair });
  assert.equal(ui.run("rackSide.query"), "A 15");
  ui.run("rackSideHtml(__ws)", { __ws: s.one });
  assert.equal(ui.run("rackSide.query"), "");
});

test("Patch-Modus: Streifen statt freier HE, Angaben fürs nächste Kabel oben in der Übersicht, Strom ausgeblendet", () => {
  const s = sample();
  const ui = open(s);
  const normal = unitHtml(ui, s.one.units[0], s.connections);
  assert.match(normal, /class="rack-slot no-print" data-u="1"/);
  assert.doesNotMatch(normal, /class="rack-strip"/);
  const side = ui.run("patchUi.on = false; rackSideHtml(__ws)", { __ws: s.one });
  assert.doesNotMatch(side, /rack-next/);
  const patch = unitHtml(ui, s.one.units[0], s.connections, { patching: true });
  assert.match(patch, /HE 10–42 frei/);
  assert.doesNotMatch(patch, /class="rack-slot/);
  assert.doesNotMatch(patch, /draggable/, "beim Patchen wird kein Gerät verschoben");
  const pside = ui.run("rackSideHtml(__ws)", { __ws: s.one });
  assert.ok(pside.indexOf("Nächstes Kabel") > 0 && pside.indexOf("Nächstes Kabel") < pside.indexOf("Kabelübersicht <"));
  assert.doesNotMatch(pside, /data-side-fold="strom"/);
});

test("Anschluss: Platz aus der Bibliothek, Zustand als Wort, belegt auch ohne Farbe erkennbar; ohne Modell dieselbe Darstellung", () => {
  const s = sample();
  const ui = open(s);
  const html = unitHtml(ui, s.one.units[0], s.connections);
  const sw = html.slice(html.indexOf('class="device has-panel" data-device-id="12"'));
  assert.match(html, new RegExp(`class="port is-placed is-jack-u connected" data-port-id="${s.pf.ports[0].id}" style="--px:[\\d.]+;--py:[\\d.]+;--pw:[\\d.]+px;--ph:[\\d.]+px;--nr:[\\d.]+px" data-name="Port 1" aria-label="Port 1 — verbunden`));
  assert.match(sw, /aria-label="Port 1 — frei"/);
  // Ohne Modell: dieselben Buchsen an den Plätzen des Ersatzrasters
  const plain = { ...s.sw, library_model: null };
  const old = unitHtml(ui, { ...s.one.units[0], devices: [plain] }, []);
  assert.equal((old.match(/class="port is-placed/g) || []).length, 24);
  assert.match(pub("styles.css"), /\.port\.connected[^{]*\{[^}]*font-weight/, "belegt: Schriftschnitt zusätzlich zur Farbe");
});

test("Rückansicht: vorn eingebaute Geräte angedeutet unter den vollen, nur ihre Netzteile, Schild nennt die Seite", () => {
  const s = sample();
  const ui = open(s);
  const pdu = device(14, "Leiste", "generic-pdu-8-c13", { position_u: 5, mount_side: "rear" });
  const html = unitHtml(ui, { ...s.one.units[0], devices: [...s.one.units[0].devices, pdu], side: "rear" }, []);
  assert.ok(html.indexOf("device is-ghost") > 0 && html.lastIndexOf("device is-ghost") < html.indexOf('class="device has-panel" data-device-id="14"'));
  assert.match(html, /vorn eingebaut/);
  const at = html.indexOf('data-device-id="12" style=');
  const ghost = html.slice(at, html.indexOf('data-device-id="13" style=', at));
  assert.match(ghost, /class="port is-placed power/);
  assert.doesNotMatch(ghost, /aria-label="Port 1 /, "die Datenanschlüsse des Switches stehen vorn");
  const css = pub("styles.css");
  assert.match(css, /\.device\.is-ghost \{[^}]*pointer-events: none/);
});

test("Kabellänge schätzen: gerechnet wird mit dem echten Gerät – zum Server geht das Kabel durch den Schrank nach hinten", () => {
  const s = sample();
  const ui = open(s);
  const side = (id) => ui.run("patchUi.graph = window.dokuRackPatch.buildGraph(__g); patchPortLocation(__p).side", { __g: s.graph, __p: id });
  assert.equal(side(s.sw.ports[0].id), "front");
  const srv = device(77, "SRV", "generic-server-1u", { position_u: 20, rack_id: s.sw.rack_id });
  s.graph.devices.push(srv);
  assert.equal(side(srv.ports[0].id), "rear");
  assert.equal(L.portPositions(srv).ports[0].rackFace, "front", "gezeigt wird er vorn");
});

test("Dose hinten am Patchfeld: Nummer nur im Streifen und nur, wenn sie lesbar passt", () => {
  const s = sample();
  const ui = open(s);
  const mark = (label, pw, ph, strip = true) => ui.run(`(() => {
    patchUi.graph = { outletByPort: new Map([[1, { label: __l, room: "Büro" }]]), ports: new Map(), conns: new Map() };
    let html = "";
    const el = { dataset: { portId: "1" }, classList: { add() {}, remove() {} }, querySelector: () => null, closest: () => (__s ? {} : null),
      style: { getPropertyValue: (k) => ({ "--pw": __w, "--ph": __h })[k] }, insertAdjacentHTML: (_at, h) => { html = h; }, getAttribute: () => "Port 1 — frei", setAttribute() {} };
    patchMarkRear({ querySelectorAll: () => [el] });
    return html;
  })()`, { __l: label, __w: `${pw}px`, __h: `${ph}px`, __s: strip });
  assert.match(mark("2.05", 20, 24), /is-dose is-nr" aria-hidden="true"><b style="--nr:8.1px">2\.05<\/b>/);
  assert.match(mark("12.015", 20, 24), /<i class="port-rear is-dose" aria-hidden="true"><\/i>/, "sechs Zeichen passen bei dieser Größe nicht: Zeichen statt halber Nummer");
  assert.match(mark("12.015", 31, 36), /is-nr/);
  assert.match(mark("2.05", 20, 24, false), /<i class="port-rear is-dose" aria-hidden="true"><\/i>/, "ohne Streifen das Zeichen");
});

test("Lesende: Name ohne Ziehen und ohne Klickzeichen, keine freien HE als Knöpfe", () => {
  const s = sample();
  const writer = unitHtml(open(s), s.one.units[0], []);
  assert.match(writer, /class="device-name device-handle" draggable="true" title="Patchfeld A — Klick bearbeitet, Ziehen verschiebt"/);
  const reader = unitHtml(open(s, { canWrite: false }), s.one.units[0], []);
  assert.match(reader, /class="device-name is-static" title="Patchfeld A"/);
  assert.doesNotMatch(reader, /draggable|rack-slot/);
  assert.match(pub("styles.css"), /\.device-name\.is-static[^{]*\{[^}]*cursor: default/);
});

test("Laufender Schritt: fester Platz im Patch-Modus, sonst nur mit Startpunkt und schwebend", () => {
  const s = sample();
  const ui = open(s);
  assert.equal(ui.run("patchUi.on = false; pendingPortId = null; rackStripHtml(__ws)", { __ws: s.one }), "");
  const start = ui.run("pendingPortId = __id; rackStripHtml(__ws)", { __id: s.pf.ports[2].id });
  assert.match(start, /patch-strip is-floating/);
  assert.match(start, /role="status"[^>]*>.*Patchfeld A, Port 3/s);
  assert.match(start, /data-strip-cancel/);
  assert.match(ui.run("pendingPortId = null; patchUi.on = true; patchUi.ctx = { rackIds: [1] }; rackStripHtml(__ws)"), /aria-label="Patch-Modus"/);
});

test("Hinweis am Anschluss: Gegenstelle mit Schrank, Zweck als Wort, was ein Klick tut", () => {
  const s = sample();
  const ui = open(s);
  const tip = ui.run("patchUi.on = false; rackPortTipHtml(__id)", { __id: s.sw.ports[23].id });
  assert.match(tip, /belegt/);
  assert.match(tip, /Switch rechts<\/strong> Port 24 <span class="muted">in rechts/);
  assert.match(tip, /Uplink/);
  assert.match(ui.run("rackPortTipHtml(__id)", { __id: s.sw.ports[1].id }), /frei.*Klick beginnt ein Kabel/s);
  assert.doesNotMatch(open(s, { canWrite: false }).run("rackPortTipHtml(__id)", { __id: s.sw.ports[1].id }), /Klick/);
});

test("Jede eigene Klasse im Markup der Schrank-Skripte hat eine Regel in styles.css (beim Umbau 12-23 gingen welche verloren)", () => {
  // Nur Namen ohne Aussehen: Ansatzpunkte für Skripte, Umbrüche oder Regeln eines Elternteils.
  const plain = new Set(["rack-conn-extra", "patch-m-tools", "patch-list-table", "rs-head", "rs-devices", "rs-cables", "rr-sockets", "rr-port-nrs", "rs-room-legend", "device-inv-link", "rack-empty-hint"]);
  const css = pub("styles.css");
  const files = fs.readdirSync(path.join(__dirname, "public")).filter((f) => /^(racks?-|app-racks).*\.js$/.test(f));
  const missing = [];
  for (const f of files) {
    for (const m of pub(f).matchAll(/class="([^"]*)"/g)) {
      for (const word of m[1].split(/\s+/)) {
        const c = word.split("${")[0];
        if (!/^(rack|room|patch|bulk|rr|rs|rc|pl|port|device)-[a-z-]*[a-z]$/.test(c) || plain.has(c)) continue;
        if (!new RegExp(`\\.${c}(?![\\w-])`).test(css)) missing.push(`${f}: .${c}`);
      }
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("Zeile im Patch-Modus kommt ohne den Kontext der vorigen Ansicht aus (Review 12-23: 3D → Vorn stürzte ab)", () => {
  const s = sample();
  const ui = open(s);
  const ws = { ...s.one, ctx: { rackIds: [1] } };
  const html = ui.run('patchUi.on = true; patchUi.ctx = null; patchUi.pending = null; patchUi.status = "Gesteckt: links › Patchfeld A, Port 1 → links › Switch links, Port 5 (1 m). Strg+Z nimmt es zurück."; rackStripHtml(__ws)', { __ws: ws });
  assert.match(html, /<span>Gesteckt: Patchfeld A, Port 1 → Switch links, Port 5 \(1 m\)\.<\/span>/, "ohne Schranknamen, ohne Tastenhinweis");
  ui.run('patchUi.pending = { portId: __id }', { __id: s.pf.ports[2].id });
  assert.match(ui.run("rackStripHtml(__ws)"), /<strong>Patchfeld A, Port 3<\/strong>/);
});

test("Beschriftung mit Gedankenstrich bleibt im Patch-Modus ganz (Name steht für sich, nicht aus dem Text geschnitten)", () => {
  const s = sample();
  s.pf.ports[2].label = "Halle — Tor";
  const ui = open(s);
  const html = unitHtml(ui, s.one.units[0], s.connections, { patching: true });
  assert.match(html, /data-name="Port 3 \(Halle — Tor\)" aria-label="Port 3 \(Halle — Tor\) — frei"/);
  const attrs = {};
  const el = {
    dataset: { portId: String(s.pf.ports[2].id), name: "Port 3 (Halle — Tor)" }, classList: Object.assign(new Set(), { add() {}, remove() {}, toggle() {} }),
    getAttribute: (k) => attrs[k], setAttribute: (k, v) => (attrs[k] = v), querySelector: () => null, insertAdjacentHTML() {},
  };
  ui.run("patchUi.on = true; patchUi.pending = null; patchUi.moving = null; patchDecorate(__c)", { __c: { querySelectorAll: () => [el] } });
  assert.equal(attrs["aria-label"], "Port 3 (Halle — Tor) — frei");
});

test("Filter beim Patchen gelten nur für die gezeigten Schränke", () => {
  const s = sample();
  const ui = open(s);
  ui.run("rackSideHtml(__ws); patchUi.filterFree = true; patchUi.filterPurpose = 'uplink'", { __ws: s.one });
  ui.run("rackSideHtml(__ws)", { __ws: s.one });
  assert.equal(ui.run("patchUi.filterFree"), true, "bleibt beim Neuzeichnen derselben Ansicht");
  ui.run("rackSideHtml(__ws)", { __ws: s.pair });
  assert.equal(ui.run("patchUi.filterFree || patchUi.filterPurpose"), "");
});

test("Raum: Kabelübersicht erklärt nur, was es dort gibt", () => {
  const s = sample();
  const ui = open(s);
  const room = ui.run("patchUi.on = false; rackSideHtml(__ws)", { __ws: { ...s.pair, overview: true } });
  assert.match(room, /Griff über dem Namen: Schrank umstellen/);
  assert.doesNotMatch(room, /neues Kabel beginnen/);
  assert.match(ui.run("rackSideHtml(__ws)", { __ws: s.pair }), /neues Kabel beginnen/);
});

test("Suchfeld bleibt, solange gesucht wird; VLAN-Farben stehen in der Erklärung, sobald sie an sind", () => {
  const s = sample();
  const ui = open(s);
  assert.doesNotMatch(ui.run("patchUi.on = false; rackSideHtml(__ws)", { __ws: s.one }), /data-side-search/, "zwei Kabel brauchen keine Suche");
  assert.match(ui.run('rackSide.query = "uplink"; rackSideHtml(__ws)'), /data-side-search/);
  s.connections[0].vlan = 20;
  assert.doesNotMatch(ui.run('rackSide.query = ""; vlanColorMode = false; rackSideHtml(__ws)'), /VLAN 20<\/li>/);
  assert.match(ui.run("vlanColorMode = true; rackSideHtml(__ws)"), /--vlan:hsl\([^"]+"[^>]*><\/span> VLAN 20/);
  // Der Anschluss trägt dieselbe Farbe
  assert.match(unitHtml(ui, s.one.units[0], s.connections), /;--port-fill:hsl\(/);
});

// Fachböden (gemeldet 12-24): Geräte auf einem hinteren Boden lagen in der Vorderansicht über denen, die vorn sitzen, und vom Schild
// eines Bodens, von dem nur eine HE zu sehen ist, blieb nur der Anfang.
test("Fachboden der anderen Seite: seine Geräte liegen hinter dem, was hier eingebaut ist; das Schild nennt, was nicht hineinpasst", () => {
  const s = sample();
  const ui = open(s);
  const shelf = device(31, "Boden", "generic-fachboden-1u-400", { position_u: 3, height_u: 2, mount_side: "rear" });
  const desk = (id, name) => device(id, name, "generic-switch-8", { position_u: 3, shelf_id: 31, shelf_x_mm: (id - 32) * 160, width_mm: 150, height_mm: 40, mount_side: "rear", library_model: null });
  const devices = [s.sw, shelf, desk(32, "Router Büro"), desk(33, "Modem")]; // der Switch sitzt vorn auf HE 3, vom Boden bleibt HE 4
  const unit = (side) => unitHtml(ui, { rack: s.racks[0], devices, side }, []);
  const at = (html, id) => html.search(new RegExp(`class="device(?: [^"]*)?" data-device-id="${id}"`));

  const front = unit("front");
  assert.ok(at(front, 32) < at(front, 12), "erst der Router hinten, dann der Switch vorn");
  assert.match(front, /class="device is-ghost is-desk[^"]*" data-device-id="32"/);
  assert.match(front, /<span>hinten, 2 Geräte darauf<\/span>/, "in einer HE steht der Name des Bodens und was darauf steht");
  assert.match(front, /rack-tag-row is-over" data-device-id="32"/, "die Namen zeigt das ausgeklappte Schild");

  const rear = unit("rear");
  assert.ok(at(rear, 32) > at(rear, 12), "von hinten gesehen steht er vorn");
  assert.match(rear, /class="device is-desk[^"]*" data-device-id="32"/);

  // Ein Boden mit einer HE und drei Geräten: zwei Zeilen passen, der Rest ist gezählt.
  const small = device(41, "Klein", "generic-fachboden-1u-400", { position_u: 6 });
  const three = [42, 43, 44].map((id) => ({ ...desk(id, `Gerät ${id}`), shelf_id: 41, position_u: 6, mount_side: "front" }));
  const html = unitHtml(ui, { rack: s.racks[0], devices: [small, ...three], side: "front" }, []);
  assert.match(html, /data-device-id="43">[^]*?<span class="rack-tag-rest">\+2<\/span>/);
  assert.match(html, /rack-tag-row is-over" data-device-id="44"/);
});

test("Patch-Modus: zeigt das Fenster am Anschluss die Angaben, markiert die Kabelübersicht nur die Zeile", () => {
  const s = sample();
  const ui = open(s);
  const side = (atPort) => ui.run(`rackSelectedCableId = 1; rackSelectedAtPort = ${atPort}; rackSideHtml(__ws)`, { __ws: s.one });
  const own = side(false);
  assert.match(own, /rack-link is-selected" data-conn-id="1" aria-expanded="true"/);
  assert.match(own, /rack-link-detail/);
  const atPort = side(true);
  assert.match(atPort, /rack-link is-selected" data-conn-id="1" aria-expanded="false"/);
  assert.doesNotMatch(atPort, /rack-link-detail/);
});

test("Geplantes: Gerät und Anschluss tragen das Wort, die Zeile in der Kabelübersicht auch, dazu „Ist gesteckt“", () => {
  const s = sample();
  const conn = s.one.connections.find((c) => c.id === 1);
  Object.assign(conn, { planned: true, cable_no: "107" });
  const d = s.one.devices.find((x) => x.ports.some((p) => p.id === conn.port_b_id));
  Object.assign(d, { planned: true, plan_note: "Januar" });
  const ui = open(s);
  const html = ui.run(`rackUnitHtml(rackUnitModel(__ws.units[0], false), { u: 40, faceW: 500, tagW: 200, lane: 10, simple: false, connections: new Map([[${conn.port_a_id}, __ws.connections.find((c) => c.id === 1)]]) })`, { __ws: s.one });
  assert.match(html, new RegExp(`class="device[^"]* is-planned" data-device-id="${d.id}"`));
  assert.match(html, /rack-tag-plan">geplant: Januar</);
  assert.match(html, new RegExp(`class="port[^"]*connected is-planned" data-port-id="${conn.port_a_id}"[^>]*aria-label="[^"]*geplant`));
  const side = ui.run("rackSelectedCableId = 1; rackSelectedAtPort = false; rackSideHtml(__ws)", { __ws: s.one });
  assert.match(side, /rack-plan-tag">geplant<\/span><b>Nr\.\s107<\/b>/);
  assert.match(side, /aria-label="[^"]*Kabel 107, geplant, /);
  assert.match(side, /data-link-done>Ist gesteckt</);
  // Der Weg als Bild: Stationen als Liste, das Kabel dazwischen mit seinen Angaben.
  assert.match(side, /<ol class="rack-way"/);
  assert.match(side, /rack-way-leg is-cable is-planned"[^>]*>Kabel 107 · /);
  const reader = open(s, { canWrite: false });
  assert.doesNotMatch(reader.run("rackSelectedCableId = 1; rackSelectedAtPort = false; rackSideHtml(__ws)", { __ws: s.one }), /data-link-done/);
});

test("Geplantes am Fachboden und klein gezeichnet: das Wort steht am Schild jedes Geräts, wo Platz ist, sonst klein in der Zeichnung", () => {
  const s = sample();
  const shelf = { ...device(14, "Boden", "generic-fachboden-1u-400", { position_u: 12 }) };
  const box = { ...device(15, "Router", "generic-switch-24", { position_u: 12, shelf_id: 14, shelf_x_mm: 0, width_mm: 100, height_mm: 30 }), planned: true, plan_note: "Januar" };
  s.one.units[0].devices.push(shelf, box);
  s.srv.planned = true;
  const ui = open(s);
  const html = (u, tagW) => ui.run(`rackUnitHtml(rackUnitModel(__ws.units[0], false), { u: ${u}, faceW: ${Math.round(u * 10.86)}, tagW: ${tagW}, lane: 10, simple: false, connections: new Map() })`, { __ws: s.one });
  assert.match(html(40, 200), /data-device-id="15">\s*<span class="device-name[^>]*>Router<\/span><span class="rack-tag-plan" title="Januar">geplant</);
  assert.doesNotMatch(html(20, 88), /Router<\/span><span class="rack-tag-plan"/, "neben zwei Schränken bliebe vom Namen nichts übrig");
  assert.match(html(20, 88), /<span class="rack-plan-tag[^"]*">geplant</, "in der Zeichnung steht es auch dann");
});

test("Planen in den Dialogen: Knöpfe und Rückfragen sagen, was geschieht; „Nur planen“ endet mit dem Patch-Modus", () => {
  const s = sample();
  const ui = open(s);
  const [a, b] = [s.pf.ports[5].id, s.sw.ports[5].id];
  const verb = (more = "") => ui.run(`patchVerb([{ port_a_id: ${a}, port_b_id: ${b}${more} }])`);
  assert.deepEqual([verb(), verb(", planned: true"), ui.run("patchVerb([])")], ["stecken", "planen", "stecken"]);
  // Umstecken auf ein Gerät, das noch nicht da ist, zeigt der Anschluss schon vor dem Klick; mit einem geplanten Kabel geht es.
  const state = () => ui.run(`patchUi.moving = { connId: 1, fromPortId: ${s.sw.ports[4].id}, keepPortId: ${s.pf.ports[0].id}, text: "" }; patchPortState(${b}).state`);
  assert.equal(state(), "passend");
  ui.run("patchUi.graph.devices.get(12).planned = true");
  assert.equal(state(), "unpassend");
  assert.match(ui.run(`patchPortState(${b}).word`), /^passt nicht: „Switch links“ ist noch nicht eingebaut/);
  ui.run("patchUi.graph.conns.get(1).planned = true");
  assert.equal(state(), "passend");
  assert.equal(verb(), "planen", "an einem geplanten Gerät ist jedes Kabel geplant");
  assert.deepEqual(JSON.parse(ui.run("patchUi.plan = true; patchModeSet(true); const an = patchUi.plan; patchModeSet(false); JSON.stringify([an, patchUi.plan])")), [true, false]);
});

test("Gerät bearbeiten: der Schalter sagt, was mit als geplant gilt; ein Kabel behält seine Nummer, wenn man sie nicht anfasst", () => {
  const s = sample();
  const ui = open(s);
  const field = (id) => ui.run(`rackPlanDeviceFieldsHtml("x", patchUi.graph.devices.get(${id}))`);
  assert.match(field(12), /So lange gelten auch seine 2 Kabel als geplant\. Ist es wieder eingebaut, ist alles wie vorher\./);
  assert.doesNotMatch(field(13), /So lange/, "nichts gesteckt, nichts zu sagen");
  const values = (no, conn) => JSON.parse(ui.run(`JSON.stringify(rackConnPurposeValues(new Map([["purpose", "daten"], ["length_m", ""], ["cable_no", ${JSON.stringify(no)}]]), ${JSON.stringify(conn)}))`));
  assert.equal("cable_no" in values("", { cable_no: "" }), false, "inzwischen vergeben: nicht mit Leerem überschreiben");
  assert.equal("cable_no" in values("7", { cable_no: "7" }), false);
  assert.deepEqual([values("8", { cable_no: "7" }).cable_no, values("", { cable_no: "7" }).cable_no, values("9", null).cable_no], ["8", "", "9"]);
});

test("Kopf und Schalter: freie Anschlüsse, Planung offen, „Geplant“ neben den Zwecken, nächste Nummer", () => {
  const s = sample();
  const ui = open(s);
  assert.equal(ui.run("rackPlanStatusHtml([1]) + rackPlannedChipHtml(__ws.connections)", { __ws: s.one }), "");
  s.one.connections.find((c) => c.id === 1).planned = true;
  ui.run("patchUi.graph.conns.get(1).planned = true; patchUi.data = { cable_no_next: '9', central_id: 'z 1' }; patchUi.graph.conns.get(1).cable_no = '9'");
  assert.match(ui.run("rackPlanStatusHtml([1])"), /href="#\/schrank\/1\?planung=1"[^>]*>1 Kabel</);
  assert.match(ui.run("rackPlannedChipHtml(__ws.connections)", { __ws: s.one }), /data-cable-purpose="geplant" aria-pressed="false"[\s\S]*Geplant <span class="chip-count">1</);
  assert.equal(ui.run("patchNextNo()"), "10");
  assert.match(ui.run("patchUi.on = true; patchNextCableHtml()"), /data-patch-numbers[^>]*>Nr\. 10<[\s\S]*data-patch-plan>/);
  assert.match(ui.run("patchUi.plan = true; patchStripHtml([1])"), /patch-strip is-planning"[\s\S]*Planen</);
  assert.equal(ui.run("patchConnectOp(__ws.devices[0].ports[0].id, __ws.devices[1].ports[0].id).planned", { __ws: s.one }), true);
  ui.win.stack = { url: (app) => `https://${app}.test` };
  assert.equal(ui.run("rackLabelsHref('kabel', [1, 2])"), "https://labels.test/?doku=z+1&art=kabel&schrank=1%2C2");
  assert.equal(ui.run("rackLabelsHref('kabel', [], { planned: true })"), "https://labels.test/?doku=z+1&art=kabel&schrank=&geplant=1");
  assert.equal(ui.run("patchUi.data.central_id = null; rackLabelsHref('kabel', [1])"), "");
});
