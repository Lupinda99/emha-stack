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
    assert.ok(["handbuch", "baureihe", "unbelegt"].includes(m.lage), `${m.id}: lage ${m.lage}`);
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

test("Herstellermodelle: Zeichnung als SVG und Canvas, Anordnung ungeprüft mit Wort und Zeichen", () => {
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
    if (L.lageUnchecked(m)) assert.match(text, /^! Anordnung ungeprüft/);
    else assert.equal(text, "Anordnung nach Handbuch");
  }
  assert.ok(ops.length > 1000);
});
