// Datenprüfung der Herstellermodelle (Schrank: Herstellervorlagen + Böden, 2026-12-20).
// public/racks-vendors.js wird von scripts/build-racks-vendors.js aus der Recherche erzeugt und committet;
// hier steht, was für jedes Modell gelten muss — Buchsen in der Fläche, nichts überlappt, die Portzahl
// stimmt mit der Recherche, Bibliothek und Route verstehen jedes Modell.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { VENDOR_MODELS } = require("./public/racks-vendors.js");
const L = require("./public/racks-library.js");
const P = require("./public/racks-panel.js");
const M = require("./public/racks-model.js");

const CORE = ["rj45", "sfp", "power"];
const EPS = 0.05;

test("Herstellermodelle: Umfang, Hersteller, eindeutige sprechende Kennungen, Quelle", () => {
  assert.equal(VENDOR_MODELS.length, 93);
  const ids = new Set();
  for (const m of VENDOR_MODELS) {
    assert.match(m.id, L.ID_PATTERN, m.id);
    assert.ok(!ids.has(m.id), `doppelt: ${m.id}`);
    ids.add(m.id);
    assert.ok(["AVM", "Aruba", "HPE", "CyberPower", "Synology", "Securepoint", "STARFACE"].includes(m.vendor), `${m.id}: ${m.vendor}`);
    assert.ok(m.quelle && !/https?:\/\//.test(m.quelle), `${m.id}: Quelle als Text, ohne Adresse`);
    assert.ok(["handbuch", "foto", "baureihe", "schematisch"].includes(m.lage), `${m.id}: lage ${m.lage}`);
    assert.ok(["rack", "desk", "both"].includes(m.mount), `${m.id}: mount`);
    assert.ok(m.mount === "rack" ? !!m.panel : !!m.desk, `${m.id}: Platte für die Bauform fehlt`);
    assert.doesNotMatch(m.name, /[®™©]/, `${m.id}: keine Markenzeichen`);
  }
  // Die gewünschten Reihen sind da.
  for (const id of ["fritzbox-7690", "fritzbox-7490", "aruba-1930-24g-jl682a", "synology-ds224p"]) assert.ok(ids.has(id), id);
  for (const re of [/^aruba-1960/, /^hp/, /^cyberpower-/, /^securepoint-/, /^starface-/]) assert.ok([...ids].some((id) => re.test(id)), String(re));
});

test("Herstellermodelle: Buchsen in der Fläche, keine Überlappung, Portzahl wie in der Recherche", () => {
  const problems = [];
  for (const m of VENDOR_MODELS) {
    for (const which of ["panel", "desk"]) {
      const plate = m[which];
      if (!plate) continue;
      const cnt = { rj45: 0, sfp: 0, power: 0, extra: 0 };
      for (const f of ["front", "rear"]) {
        const face = plate[f];
        assert.ok(face && face.w > 0 && face.h > 0, `${m.id} ${which} ${f}: Fläche`);
        for (const p of face.items.filter((i) => i.t === "p")) {
          if (p.x < -0.01 || p.y < -0.01 || p.x + p.w > face.w + EPS || p.y + p.h > face.h + EPS) problems.push(`${m.id} ${which} ${f}: ${p.n} außerhalb`);
          cnt[CORE.includes(p.k) ? p.k : "extra"] += 1;
        }
        const els = face.items.filter((i) => ["p", "bay", "lcd", "btn", "slot", "gr", "led"].includes(i.t));
        for (let i = 0; i < els.length; i++) {
          for (let j = i + 1; j < els.length; j++) {
            const a = els[i];
            const b = els[j];
            if (a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS) {
              problems.push(`${m.id} ${which} ${f}: ${a.t} ${a.n || ""} überlappt ${b.t} ${b.n || ""}`);
            }
          }
        }
      }
      for (const k of Object.keys(cnt)) if (cnt[k] !== m.src[k]) problems.push(`${m.id} ${which}: ${k} ${cnt[k]} statt ${m.src[k]}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("Herstellermodelle: Bibliothek zählt aus der Platte, Route versteht die Zahlen, jede Buchse hat einen Platz", () => {
  for (const m of VENDOR_MODELS) {
    const lib = L.findModel(m.id);
    assert.ok(lib, m.id);
    const c = L.modelCounts(lib);
    assert.equal(c.port_count, m.src.rj45, `${m.id} rj45`);
    assert.equal(c.sfp_port_count, m.src.sfp, `${m.id} sfp`);
    assert.equal(c.power_port_count, m.src.power, `${m.id} power`);
    assert.equal(L.extraPorts(lib).length, m.src.extra, `${m.id} Sonderanschlüsse`);
    assert.ok(c.port_count <= 96 && c.sfp_port_count <= 64 && c.power_port_count <= M.LIMITS.powerPorts[1], `${m.id}: Grenzen der Route`);
    // Jede Sonderart hat ein Wort in der Anzeige.
    for (const e of L.extraPorts(lib)) assert.ok(M.EXTRA_KINDS.includes(e.kind), `${m.id}: Art ${e.kind} ohne Anzeige`);
    // Gerät nach Modell: jeder Port (auch die Sonderanschlüsse) bekommt einen Platz.
    const ports = [];
    let id = 1;
    for (let n = 1; n <= c.port_count; n++) ports.push({ id: id++, port_number: n, kind: "rj45" });
    for (let n = 1; n <= c.sfp_port_count; n++) ports.push({ id: id++, port_number: c.port_count + n, kind: "sfp" });
    for (let n = 1; n <= c.power_port_count; n++) ports.push({ id: id++, port_number: c.port_count + c.sfp_port_count + n, kind: "power" });
    L.extraPorts(lib).forEach((e, i) => ports.push({ id: id++, port_number: L.EXTRA_BASE + i, kind: e.kind, label: e.label }));
    for (const shelf of lib.mount === "rack" ? [null] : lib.mount === "desk" ? [7] : [null, 7]) {
      const dev = { id: 1, library_model: lib.id, height_u: lib.height_u, mount_side: "front", port_count: c.port_count, sfp_port_count: c.sfp_port_count, power_port_count: c.power_port_count, ports, shelf_id: shelf };
      const lay = L.portPositions(dev);
      assert.equal(lay.source, "library", `${m.id} (${shelf ? "Tisch" : "Schrank"})`);
      assert.equal(lay.ports.length, ports.length, `${m.id}: Plätze`);
      assert.ok(lay.panel, `${m.id}: Platte`);
    }
  }
});

test("Herstellermodelle: Zeichnung als SVG und Canvas; jedes Modell ist belegt (mit Quelle) oder schematisch, mit Wort", () => {
  const ops = [];
  const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : typeof k === "string" && /^(fill|stroke|begin|move|line|close|arc|rect)/.test(k) ? (...a) => ops.push(k) : undefined), set: () => true });
  for (const m of VENDOR_MODELS) {
    const plate = m.panel || m.desk;
    for (const f of ["front", "rear"]) {
      const svg = P.svg(plate[f], { tone: m.tone });
      assert.match(svg, /^<svg class="rk-panel tone-(dark|light)"/);
      assert.doesNotMatch(svg, /<script|on\w+=/i);
      assert.ok(P.svg(plate[f], { detail: "simple" }).length <= svg.length, `${m.id}: einfache Stufe ist kleiner`);
      P.drawCanvas(ctx, plate[f], { x: 0, y: 0, w: 400, h: 60 }, { body: "#000", ear: "#111", hole: "#222", socket: "#333", grille: "#444", lcd: "#555", led: "#666", ink: "#fff" });
    }
    const text = L.lageText(m);
    if (L.lageSchematic(m)) assert.equal(text, "schematisch", `${m.id}: leises Kennzeichen als Wort`);
    else {
      assert.match(text, /^Anordnung nach (Handbuch|Herstellerfoto|Schwestermodell)/, `${m.id}: ${text}`);
      assert.ok(String(m.quelle).length > 10, `${m.id}: belegte Anordnung braucht eine Quelle`);
    }
    assert.doesNotMatch(text, /ungeprüft|^!/, `${m.id}: kein Warnvermerk mehr`);
  }
  assert.ok(ops.length > 1000);
});

// --- Beschriftungen (Korrekturen 2026-12-20) -------------------------------------------------------------------
// Dieselbe Breitenschätzung wie im Erzeuger (scripts/build-racks-vendors.js, Zeichenbreiten × 1,2 für die Streuung der
// Oberflächen-Schrift) — im Browser bei 2,6 und 3,5 px/mm gegengemessen: 0 Überlappungen, 0 Texte außerhalb.
const G = require("./scripts/build-racks-vendors.js");

const allFaces = () => {
  const out = [];
  for (const m of VENDOR_MODELS) for (const w of ["panel", "desk"]) if (m[w]) for (const f of ["front", "rear"]) out.push({ m, w, f, face: m[w][f] });
  return out;
};

test("Beschriftungen: keine Überlappung mit Texten oder Bauteilen, innerhalb der Fläche, in allen 93 Modellen", () => {
  let texts = 0;
  for (const { m, w, f, face } of allFaces()) {
    const tx = face.items.filter((i) => i.t === "tx");
    const boxes = tx.map((t) => G.textBox(t));
    const hard = face.items.filter((i) => G.HARD_TYPES.has(i.t)).map((i) => ({ x0: i.x, x1: i.x + i.w, y0: i.y, y1: i.y + i.h }));
    tx.forEach((t, i) => {
      texts++;
      const where = `${m.id}/${w}/${f} „${t.v}“`;
      assert.ok(t.s >= G.MIN_TEXT_MM - 1e-9, `${where}: Schrift unter der kleinsten gezeichneten Größe`);
      assert.ok(boxes[i].x0 >= 0 && boxes[i].x1 <= face.w && boxes[i].y0 >= 0 && boxes[i].y1 <= face.h, `${where}: außerhalb der Fläche`);
      for (let j = i + 1; j < tx.length; j++) assert.ok(!G.boxesOverlap(boxes[i], boxes[j], 0), `${where} überlappt „${tx[j].v}“`);
      for (const h of hard) assert.ok(!G.boxesOverlap(boxes[i], h, 0), `${where} überlappt ein Bauteil`);
    });
  }
  assert.ok(texts > 400, `es gibt Beschriftungen (${texts})`);
});

test("Beschriftungen: der Erzeuger räumt auf — ein Überlappungsfall wird verschoben, gekürzt oder weggelassen", () => {
  const face = {
    w: 100, h: 40,
    items: [
      { t: "tx", x: 10, y: 20, s: 2.7, v: "Netzanschluss", a: "s", pri: 1 },
      { t: "tx", x: 14, y: 20, s: 2.7, v: "Akku", a: "s", pri: 0 },
      { t: "tx", x: 95, y: 20, s: 2.7, v: "Viel zu lang für den Rest", a: "s", pri: 0 },
      { t: "p", k: "rj45", s: "rj45", n: "1", x: 40, y: 10, w: 14, h: 12 },
    ],
  };
  const out = G.fitTexts(face).items.filter((i) => i.t === "tx");
  assert.ok(out.some((t) => t.v === "Netzanschluss"), "die wichtigere Beschriftung bleibt");
  assert.ok(!out.some((t) => t.v === "Akku"), "die unwichtige wird weggelassen, wo sie nicht ausweichen darf");
  const longOne = out.find((t) => /^Viel/.test(t.v));
  assert.ok(!longOne || longOne.v.endsWith("…"), "zu langer Text wird gekürzt");
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) assert.ok(!G.boxesOverlap(G.textBox(out[i]), G.textBox(out[j]), 0));
});

test("Namen: gleichartige Buchsen auf einer Seite heißen unterschiedlich (RC100: Power 1 / Power 2, Beschriftung je Buchse)", () => {
  for (const { m, w, f, face } of allFaces()) {
    const names = face.items.filter((i) => i.t === "p").map((p) => p.n);
    assert.equal(new Set(names).size, names.length, `${m.id}/${w}/${f}: doppelte Namen ${names.join(", ")}`);
  }
  const rc = VENDOR_MODELS.find((m) => m.id === "securepoint-rc100-g5-rev2");
  const caps = rc.desk.rear.items.filter((i) => i.t === "tx").map((t) => t.v);
  assert.ok(caps.includes("Power 1") && caps.includes("Power 2"), `Beschriftungen ${caps.join(", ")}`);
  assert.ok(!caps.includes("Power"), "kein doppeltes „Power“");
});

test("Rückseite eines Switches: Netzanschluss rechts hinten, wo die Recherche keine Lage nennt (und Text unter der Buchse)", () => {
  let n = 0;
  for (const m of VENDOR_MODELS) {
    if (m.category !== "switch") continue;
    const rear = (m.panel || m.desk).rear;
    const inlet = rear.items.find((i) => i.t === "p" && i.k === "power");
    if (!inlet) continue;
    n++;
    assert.ok(inlet.x + inlet.w / 2 > rear.w * 0.7, `${m.id}: Netzanschluss bei ${Math.round(inlet.x)} mm von ${rear.w}`);
  }
  assert.ok(n >= 20, `Switch-Rückseiten geprüft (${n})`);
});

test("Halbbreite 19\"-Geräte (RC100, Aruba/HPE 8 Port): Gerät mittig, beidseitig Montagewinkel mit Ohr und Blechfläche, in 2D und Canvas gleich", () => {
  const both = VENDOR_MODELS.filter((m) => m.mount === "both");
  assert.ok(both.length >= 3, "Modelle mit Rack-Option");
  for (const m of both) {
    const f = m.panel.front;
    const ears = f.items.filter((i) => i.t === "ear" && !i.b);
    const plates = f.items.filter((i) => i.t === "ear" && i.b);
    assert.equal(ears.length, 2, `${m.id}: zwei Ohren`);
    assert.equal(plates.length, 2, `${m.id}: zwei Winkelflächen`);
    const body = f.items.find((i) => i.t === "body");
    const left = plates.find((p) => p.x < f.w / 2);
    const right = plates.find((p) => p.x > f.w / 2);
    assert.ok(Math.abs(left.x + left.w - body.x) < 0.2 && Math.abs(right.x - (body.x + body.w)) < 0.2, `${m.id}: die Winkel reichen bis ans Gerät`);
    assert.ok(Math.abs(body.x - (f.w - body.x - body.w)) < 0.3, `${m.id}: Gerät mittig`);
    const svg = P.svg(f, { tone: "dark" });
    assert.ok((svg.match(/is-bracket/g) || []).length === 2 && /pn-slit/.test(svg), `${m.id}: Blechfläche mit Sicke im SVG`);
    assert.ok((svg.match(/class="pn-hole"/g) || []).length >= 8, `${m.id}: Lochbild im SVG`);
    const calls = [];
    const ctx = new Proxy({ fillRect: (...a) => calls.push(a) }, { set: () => true, get: (t, k) => (k in t ? t[k] : () => {}) });
    P.drawCanvas(ctx, f, { x: 0, y: 0, w: f.w * 3, h: f.h * 3 }, { body: "#111", ear: "#222", hole: "#000", socket: "#333", grille: "#444", lcd: "#555", led: "#666", ink: "#fff", edge: "#000" });
    assert.ok(calls.length >= 12, `${m.id}: Canvas zeichnet Winkel mit Lochbild (${calls.length} Rechtecke)`);
  }
});

test("Platte: Beschriftungsanteile mit vier Stellen (zwei Stellen verschöben Texte um bis zu 2 mm)", () => {
  const face = { w: 482.6, h: 44.45, items: [{ t: "tx", x: 123.456, y: 20.123, s: 2.7, v: "x", a: "s" }] };
  const [t] = P.texts(face);
  assert.equal(t.x, Math.round((123.456 / 482.6) * 10000) / 10000);
  assert.equal(t.y, Math.round((20.123 / 44.45) * 10000) / 10000);
});

// --- Live-Befunde 2026-12-21 (Typenschild, Mindestgrößen, Namen) ------------------------------------------------
test("Typenschild und Buchsen: bei kleiner Zeichnung (Mindestgrößen der Oberfläche) verdeckt nichts etwas — alle Modelle, beide Seiten", () => {
  let keys = 0;
  let pairs = 0;
  for (const { m, w, f, face } of allFaces()) {
    const ports = face.items.filter((i) => i.t === "p");
    const where = `${m.id}/${w}/${f}`;
    // Das Typenschild mit dem Gerätenamen ist in der Oberfläche mindestens 8 px Schrift + Rand hoch (G.keyBoxMin).
    for (const t of face.items.filter((i) => i.t === "tx" && i.key)) {
      keys++;
      const k = G.keyBoxMin(t);
      for (const p of ports) assert.ok(!G.boxesOverlap(k, G.portBoxMin(p), 0), `${where}: Typenschild „${t.v}“ verdeckt „${p.n}“`);
    }
    // Die gezeichnete Namensfläche (Plakette) liegt nie auf einer Buchse.
    for (const pl of face.items.filter((i) => i.t === "plate")) {
      const b = { x0: pl.x, x1: pl.x + pl.w, y0: pl.y, y1: pl.y + pl.h };
      for (const p of ports) assert.ok(!G.boxesOverlap(b, { x0: p.x, x1: p.x + p.w, y0: p.y, y1: p.y + p.h }, 0), `${where}: Namensfläche überdeckt „${p.n}“`);
    }
    // Flache Buchsen (USB, HDMI) sind mindestens 11 x 12 px groß: untereinander und nebeneinander mit Luft dafür.
    for (let i = 0; i < ports.length; i++) {
      for (let j = i + 1; j < ports.length; j++) {
        pairs++;
        // Tischgeräte stehen gestaucht: senkrecht mit der dort gemessenen Mindesthöhe (Live-Befund n7, Black Dwarf G5).
        const desk = { desk: w === "desk" };
        assert.ok(!G.boxesOverlap(G.portBoxMin(ports[i], desk), G.portBoxMin(ports[j], desk), 0), `${where}: „${ports[i].n}“ und „${ports[j].n}“ liegen zu dicht`);
      }
    }
  }
  assert.ok(keys > 60 && pairs > 5000, `geprüft: ${keys} Typenschilder, ${pairs} Buchsenpaare`);
});

test("Namen: keine doppelte Nummer im Anschlussnamen („Netzteil 1/2 1“), kein doppelter Text im Tooltip", () => {
  const bad = [];
  for (const { m, w, f, face } of allFaces()) {
    for (const p of face.items.filter((i) => i.t === "p")) {
      const where = `${m.id}/${w}/${f} „${p.n}“`;
      if (/\b\d+\s*\/\s*\d+\s+\d+$/.test(p.n)) bad.push(`${where}: Nummernbereich plus Zähler`);
      // Tooltip = Name + Gruppenzusatz (racks-library-ui.js → app-racks.js): der Zusatz darf im Namen nicht schon stehen.
      const group = p.g === "surge" ? "nur Überspannung" : p.g ? "Batterie + Überspannung" : "";
      const note = L.groupNote(p.n, group);
      const tip = `${p.n}${note ? ` (${note})` : ""}`;
      if (note && p.n.toLowerCase().includes(note.toLowerCase())) bad.push(`${where}: Gruppenzusatz doppelt`);
      if (/(.{4,}) \(\1\)/.test(tip)) bad.push(`${where}: Tooltip nennt „${tip}“ doppelt`);
    }
  }
  assert.deepEqual(bad, []);
  assert.equal(L.groupNote("Batterie + Überspannung 1", "Batterie + Überspannung"), "", "Name trägt die Gruppe schon");
  assert.equal(L.groupNote("Critical Load 1", "Batterie + Überspannung"), "Batterie + Überspannung");
  const ent = VENDOR_MODELS.find((m) => m.id === "starface-enterprise-v7");
  const psu = ent.panel.rear.items.filter((i) => i.t === "p" && i.k === "power").map((p) => p.n);
  assert.deepEqual(psu, ["Netzteil 1", "Netzteil 2"]);
});

test("Kurzzeichen: Securepoint zeigt A0 bis A3 auch als Schrift an der Buchse (nicht nur im Tooltip)", () => {
  for (const id of ["securepoint-black-dwarf-pro-g5", "securepoint-rc100-g5-rev2"]) {
    const m = VENDOR_MODELS.find((x) => x.id === id);
    const lan = (m.desk || m.panel).rear.items.filter((i) => i.t === "p" && i.k === "rj45");
    assert.deepEqual(lan.map((p) => L.chipLabel(p.sh)), ["A0", "A1", "A2", "A3"], id);
  }
});

test("Anordnungshinweis: überall derselbe Wortlaut (Schnellauswahl, Aus Bibliothek, Gerät bearbeiten)", () => {
  const read = (f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "public", f), "utf8");
  // Schnellauswahl: Zusatzzeile mit L.lageText; „Aus Bibliothek“ und „Gerät bearbeiten“ teilen sich rackLibraryModelNoteHtml.
  assert.match(read("racks-quickadd.js"), /LIB\.lageText\(m\)/);
  const ui = read("racks-library-ui.js");
  assert.match(ui, /function rackLibraryModelNoteHtml[\s\S]*?L\.lageText\(m\)/);
  assert.ok((ui.match(/rackLibraryModelNoteHtml\(/g) || []).length >= 4, "Aus Bibliothek, Modellwahl und Hinweis nutzen dieselbe Funktion");
  assert.match(read("device-file-ui.js"), /rackLibraryModelNoteHtml\(m\)/);
  for (const m of VENDOR_MODELS) assert.ok(L.lageText(L.findModel(m.id)), `${m.id}: Wortlaut vorhanden`);
});

test("Tischgeräte: übereinander liegende flache Buchsen haben Luft für die Mindesthöhe (Black Dwarf G5, Live-Befund n7)", () => {
  const m = VENDOR_MODELS.find((x) => x.id === "securepoint-black-dwarf-g5");
  const [u1, u2] = m.desk.front.items.filter((i) => i.t === "p");
  assert.ok(u2.y + u2.h / 2 - (u1.y + u1.h / 2) >= G.MIN_PORT_H_DESK_MM - 1e-9, "Mittenabstand USB 1/2");
  // Die alte Lage (Mitten 9 mm auseinander) hätte die Prüfung gefunden:
  const old1 = { ...u1, y: 5.1 }, old2 = { ...u2, y: 14.1 };
  assert.ok(G.boxesOverlap(G.portBoxMin(old1, { desk: true }), G.portBoxMin(old2, { desk: true }), 0));
});

test("Instant On 1930/1960 (19 Zoll): gezeichnet wie die Gerätegrafik der Weboberfläche — helles Gehäuse, Portblöcke, Buchsen als Umriss", () => {
  const ion = VENDOR_MODELS.filter((m) => /^aruba-19[36]0-/.test(m.id) && m.mount === "rack");
  assert.equal(ion.length, 10);
  for (const m of ion) {
    const items = m.panel.front.items;
    const ports = items.filter((i) => i.t === "p");
    assert.equal(m.tone, "light", m.id);
    assert.ok(items.some((i) => i.t === "body" && i.r > 1), `${m.id}: gerundetes Gehäuse`);
    assert.ok(ports.every((p) => ["u", "d", "c"].includes(p.o)), `${m.id}: jede Buchse als Umriss`);
    assert.ok(ports.filter((p) => p.s === "sfp").every((p) => p.o === "c"), `${m.id}: SFP als Käfig`);
    // Jede Buchse liegt ganz in einem Portblock, die Blöcke im Gehäuse.
    const body = items.find((i) => i.t === "body");
    const blocks = items.filter((i) => i.t === "blk");
    for (const b of blocks) assert.ok(b.x >= body.x && b.x + b.w <= body.x + body.w && b.y >= 0 && b.y + b.h <= m.panel.front.h, `${m.id}: Block im Gehäuse`);
    for (const p of ports) assert.ok(blocks.some((b) => p.x >= b.x && p.x + p.w <= b.x + b.w && p.y >= b.y && p.y + p.h <= b.y + b.h), `${m.id}: Port ${p.n} im Block`);
    // Zwei Reihen: oben ungerade mit Raste oben, unten gerade mit Raste unten.
    const two = ports.filter((p) => p.s === "rj45" && ports.some((q) => q !== p && q.x === p.x));
    for (const p of two) assert.equal(p.o, Number(p.n) % 2 ? "u" : "d", `${m.id}: Port ${p.n}`);
    const svg = P.svg(m.panel.front, { tone: m.tone });
    assert.match(svg, /class="pn-blk"/);
    assert.match(svg, /class="pn-jack"/);
    assert.doesNotMatch(P.svg(m.panel.front, { detail: "simple" }), /pn-pled|pn-vent|pn-tab|pn-print|pn-rim/);
    // Maßstäblich über die ganze Höheneinheit; Aufdrucke in Originalgröße, alle innerhalb des Gehäuses; Nummer je Buchse.
    assert.equal(m.full, true, m.id);
    assert.equal(L.findModel(m.id).full, true, m.id);
    const prints = items.filter((i) => i.t === "pr");
    for (const p of prints) assert.ok(p.x > body.x && p.x < body.x + body.w && p.y > 2 && p.y <= m.panel.front.h - 0.5 && p.s >= 1.5, `${m.id}: Aufdruck ${p.v}`);
    for (const p of ports) assert.ok(prints.some((t) => t.v.replace(/[▲▼]/g, "") === p.n), `${m.id}: Nummer ${p.n} aufgedruckt`);
    assert.match(svg, /<text class="pn-print/);
  }
  // 24 Ports: das Portfeld sitzt rechts, die linke Gehäusehälfte bleibt frei.
  const m24 = ion.find((m) => /1960-24g-2xgt/.test(m.id));
  assert.ok(Math.min(...m24.panel.front.items.filter((i) => i.t === "p").map((p) => p.x)) > 482.6 / 2 - 40);
  assert.deepEqual(P.jackPoints({ x: 0, y: 0, w: 10, h: 10, o: "d" })[0], [0, 0]);
});
