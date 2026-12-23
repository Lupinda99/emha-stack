#!/usr/bin/env node
// build-racks-vendors.js — erzeugt public/racks-vendors.js (Herstellermodelle mit Frontplatten in mm)
// aus der Gerätedaten-Recherche (modelle.json, Schema siehe Recherche-LIESMICH).
//
//   node doku/scripts/build-racks-vendors.js <pfad/zu/modelle.json> [--check]
//
// --check: nur prüfen, ob die Datei im Repo dem Ergebnis entspricht (Ausgabe 0/1).
//
// Die Recherche liefert je Modell Anzahl, Art und Reihenfolge der Buchsen je Seite, Maße, Leistung und
// einen Beleg-Grad (`lage_beleg`: handbuch | foto | baureihe | schematisch). Daraus zeichnet dieses Skript je Seite
// eine Frontplatte in Millimetern: Buchsen an ihrer Stelle, Laufwerksschächte, Display, LEDs, Tasten,
// Lüftergitter, Rack-Ohren, Beschriftungen. Wo die Lage belegt ist (Handbuch, Datenblatt-Zeichnung, Herstellerfoto,
// Schwestermodell), steht sie je Seite in `faces.<seite>.arrange`; wo nicht, wird schlicht nach HE und Portzahl
// angeordnet — das Modell ist dann „schematisch“. Jedes Modell trägt seine Quelle. Keine Logos, keine fremden
// Grafiken: Hersteller und Modell stehen nur als Text.
"use strict";

const fs = require("fs");
const path = require("path");

const U_MM = 44.45;
const RACK_W = 482.6;
const EAR_W = 16;

const r1 = (n) => Math.round(n * 10) / 10;

// --- Art und Bauform je Buchsentyp der Recherche --------------------------------------------------
// kind = ports.kind in der App: rj45/sfp/power zählen wie bisher (Portanzahlen am Gerät); alle anderen
// sind Sonderanschlüsse (eigene Art, Nummern ab 1001, Name im Port-Label).
const TYPE_MAP = {
  rj45: { k: "rj45", s: "rj45" },
  sfp: { k: "sfp", s: "sfp" },
  "sfp+": { k: "sfp", s: "sfp" },
  dsl: { k: "dsl", s: "rj45" },
  "dsl-fiber": { k: "fiber", s: "sfp" },
  "tae-ab": { k: "tae", s: "rj11" },
  fxs: { k: "tae", s: "rj11" },
  "isdn-s0": { k: "isdn", s: "rj45" },
  "coax-f": { k: "coax", s: "coax" },
  coax: { k: "coax", s: "coax" },
  sma: { k: "antenna", s: "sma" },
  "usb-a": { k: "usb", s: "usb-a" },
  "usb-b": { k: "usb", s: "usb-b" },
  "usb-c": { k: "usb", s: "usb-c" },
  hdmi: { k: "hdmi", s: "hdmi" },
  console: { k: "console", s: "rj45" },
  serial: { k: "serial", s: "db9" },
  epo: { k: "epo", s: "epo" },
  esata: { k: "esata", s: "esata" },
  "power-dc": { k: "power", s: "dc" },
  "power-c14": { k: "power", s: "c14" },
  "power-c20": { k: "power", s: "c20" },
  "power-schuko-in": { k: "power", s: "schuko-in" },
  "c13-out": { k: "power", s: "c13" },
  "c19-out": { k: "power", s: "c19" },
  "schuko-out": { k: "power", s: "schuko" },
};
// Keine Buchsen, sondern Bauteile der Platte.
const SLOT_TYPES = new Set(["sim", "expansion-slot", "pcie-slot", "dvi"]);

// Öffnung je Bauform (Breite × Höhe in mm), Richtmaße.
const SHAPE = {
  rj45: [14.2, 12.4], sfp: [14, 9.4], rj11: [10.2, 9], tae: [17, 10], coax: [9, 9], sma: [6.5, 6.5],
  "usb-a": [13, 5.6], "usb-b": [8.4, 7.6], "usb-c": [8.8, 3.4], hdmi: [15, 5.6], db9: [19, 8.5],
  epo: [10, 7], esata: [11.4, 5], dc: [8, 8], c14: [24, 16], c20: [26, 19.5], "schuko-in": [32, 32],
  c13: [21, 15], c19: [24, 18], schuko: [36, 36],
};

function shapeOf(type, note) {
  const m = TYPE_MAP[type];
  if (!m) return null;
  if (type === "tae-ab" && /TAE/i.test(note || "")) return { ...m, s: "tae" };
  return m;
}

// --- Namen ---------------------------------------------------------------------------------------
function cleanLabel(label) {
  return String(label || "").replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
}

// „LAN 1-4" × 4 → LAN 1 … LAN 4; „1-24" × 24 → 1 … 24; „LAN" × 2 → LAN 1, LAN 2.
function expandNames(label, count) {
  const l = cleanLabel(label);
  const m = /^(.*?)(\d+)\s*[-–]\s*(\d+)$/.exec(l);
  if (m && Number(m[3]) - Number(m[2]) + 1 === count) {
    return Array.from({ length: count }, (_, i) => `${m[1]}${Number(m[2]) + i}`.trim());
  }
  if (count === 1) return [l || "Anschluss"];
  return Array.from({ length: count }, (_, i) => `${l || "Anschluss"} ${i + 1}`);
}

const SHORT_PREFIX = { LAN: "L", FON: "F", ANT: "A", USB: "U", WAN: "W", POWER: "P", NETZTEIL: "P", XGT: "X", SFP: "S", "SFP+": "S" };
function shortName(name) {
  const n = String(name || "").trim();
  if (/^\d+$/.test(n)) return n;
  const word = (n.split(/[\s/]/)[0] || "").toUpperCase();
  const digits = /(\d+)$/.exec(n);
  if (digits && SHORT_PREFIX[word]) return SHORT_PREFIX[word] + digits[1];
  if (word === "WAN" || n.toUpperCase().startsWith("WAN")) return "WAN";
  if (word === "POWER" || word === "DC" || /^12 V/.test(n)) return "DC";
  if (word === "AC-EINGANG") return "AC";
  return word.replace(/[^A-Z0-9+]/g, "").slice(0, 4) || "•";
}

// --- Platzierung ----------------------------------------------------------------------------------
// Reihen-Fluss: Bauteile von links nach rechts, Umbruch bei Platzmangel, je Reihe senkrecht mittig.
// Passt nicht alles in die Höhe, wird alles gleichmäßig verkleinert (nie unter 45 %).
// item: { w, h, gap (Abstand davor), brk (neue Reihe davor), ...Daten }. Rückgabe: Items mit x, y.
function flow(items, region, { gap = 3, rowGap = 3, align = "start" } = {}) {
  const W = region.x1 - region.x0;
  const H = region.y1 - region.y0;
  for (let scale = 1; scale >= 0.45; scale = Math.round((scale - 0.05) * 100) / 100) {
    const rows = [];
    let row = [];
    let x = 0;
    for (const it of items) {
      const w = it.w * scale;
      const g = row.length ? (it.gap ?? gap) * scale : 0;
      if (row.length && (it.brk || x + g + w > W + 1e-6)) {
        rows.push(row);
        row = [];
        x = 0;
      }
      const gg = row.length ? g : 0;
      row.push({ it, x: x + gg, w, h: it.h * scale });
      x += gg + w;
    }
    if (row.length) rows.push(row);
    const heights = rows.map((r) => Math.max(...r.map((c) => c.h)));
    const total = heights.reduce((s, h) => s + h, 0) + rowGap * scale * (rows.length - 1);
    const widest = Math.max(...rows.map((r) => r[r.length - 1].x + r[r.length - 1].w));
    if (total <= H + 1e-6 && widest <= W + 1e-6) {
      const out = [];
      let y = region.y0 + (H - total) / 2;
      rows.forEach((r, i) => {
        const rw = r[r.length - 1].x + r[r.length - 1].w;
        const dx = align === "center" ? (W - rw) / 2 : align === "end" ? W - rw : 0;
        for (const c of r) {
          const { w: _w, h: _h, gap: _g, brk: _b, kids, ...data } = c.it;
          const x0 = region.x0 + dx + c.x;
          const y0 = y + (heights[i] - c.h) / 2;
          if (kids) {
            // Block aus mehreren Bauteilen (Dosenfeld in Reihen und Spalten): alle gemeinsam mitskaliert.
            const k = c.w / c.it.w;
            for (const kd of kids) out.push({ ...kd, x: r1(x0 + kd.x * k), y: r1(y0 + kd.y * k), w: r1(kd.w * k), h: r1(kd.h * k) });
          } else out.push({ ...data, x: r1(x0), y: r1(y0), w: r1(c.w), h: r1(c.h) });
        }
        y += heights[i] + rowGap * scale;
      });
      return out;
    }
  }
  throw new Error(`Platz reicht nicht: ${items.length} Bauteile in ${W.toFixed(1)} × ${H.toFixed(1)} mm`);
}

// Ports einer Recherche-Seite → Platzierbare Items (in Nummernreihenfolge), Sonderbauteile separat.
function portItems(ports, { names = null } = {}) {
  const items = [];
  const slots = [];
  let nameIdx = 0;
  for (const p of ports || []) {
    if (!Number.isInteger(p.count) || p.count <= 0) continue;
    if (SLOT_TYPES.has(p.type)) {
      for (let i = 0; i < p.count; i++) slots.push({ t: "slot", n: cleanLabel(p.label) || "Steckplatz", w: p.type === "sim" ? 16 : 30, h: p.type === "sim" ? 3 : p.type === "dvi" ? 10 : 8 });
      continue;
    }
    if (p.type === "drive-bay") continue;
    const sh = shapeOf(p.type, p.note);
    if (!sh) throw new Error(`Unbekannter Buchsentyp ${p.type}`);
    const list = expandNames(p.label, p.count);
    for (let i = 0; i < p.count; i++) {
      const [w, h] = SHAPE[sh.s];
      const name = names ? names[nameIdx++] : list[i];
      items.push({ t: "p", k: sh.k, s: sh.s, n: name, sh: shortName(name), ...(p.poe ? { poe: 1 } : {}), ...(p.group ? { g: p.group } : {}), ...(p.pos ? { row: /unten|2/.test(p.pos) ? 2 : 1 } : {}), w, h });
    }
  }
  return { items: uniqueNames(items), slots };
}

// --- Gezielte Anordnung ------------------------------------------------------------------------------
// Wo die Recherche die Lage der Buchsen belegt, steht sie je Seite in `faces.<seite>.arrange`: eine Liste von Teilen von
// links nach rechts. Die Anschlüsse bleiben in ihrer Nummernreihenfolge (Liste `ports`, 0 beginnend, ohne Steckplätze);
// die Anordnung verweist nur auf sie — so bleiben Nummern und Namen bestehender Geräte stabil, auch wenn die Buchsen am
// Gerät anders liegen. Teile:
//   { i: "0-5", rows: 2, fill: "col"|"row" }  Anschlüsse als Block in Reihen (Dosenfeld, gestapelte Buchsen); ohne rows: einzeln
//   { slot: 0 }  Steckplatz (Liste der Steckplätze der Seite), { fan: 1 } Lüftergitter, optional w/h/round
//   gemeinsam: gap (mm Abstand davor), brk (neue Reihe davor), w/h (nur Steckplatz/Gitter)
function idxList(v) {
  const out = [];
  for (const part of String(v).split(",")) {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    if (!m) throw new Error(`Ungültige Auswahl "${v}"`);
    for (let k = Number(m[1]); k <= Number(m[2] ?? m[1]); k++) out.push(k);
  }
  return out;
}
function arrangedItems(rec, face, items, slots, { minFlatH = 0 } = {}) {
  const spec = rec.faces[face] && rec.faces[face].arrange;
  if (!spec) return null;
  const used = new Set();
  const out = [];
  for (const b of spec) {
    const common = { ...(b.gap != null ? { gap: b.gap } : {}), ...(b.brk ? { brk: 1 } : {}) };
    if (b.fan) {
      out.push({ t: "gr", w: b.w || 34, h: b.h || 30, ...(b.round ? { r: 1 } : {}), ...common });
      continue;
    }
    if (b.slot != null) {
      const sl = slots[b.slot];
      if (!sl) throw new Error(`${rec.id}: arrange (${face}) verweist auf Steckplatz ${b.slot}`);
      out.push({ ...sl, ...(b.w ? { w: b.w } : {}), ...(b.h ? { h: b.h } : {}), ...common });
      continue;
    }
    const its = idxList(b.i).map((k) => {
      if (!items[k]) throw new Error(`${rec.id}: arrange (${face}) verweist auf Anschluss ${k}`);
      if (used.has(k)) throw new Error(`${rec.id}: arrange (${face}) nennt Anschluss ${k} zweimal`);
      used.add(k);
      return { ...items[k], _i: k };
    });
    if (b.rows > 1 && its.length > 1) {
      const rows = b.rows;
      const cols = Math.ceil(its.length / rows);
      // Flache Buchsen (USB, HDMI) sind in der Oberfläche mindestens 11 px hoch: übereinander mit Luft für diese Mindesthöhe.
      // minFlatH: Tischgeräte stehen gestaucht (racks-vendors.test.js, MIN_PORT_H_DESK_MM) — dort mehr Luft.
      const cw = Math.max(...its.map((p) => p.w));
      const rh = Math.max(...its.map((p) => p.h));
      const pad = b.pad ?? Math.max(rh < 7 ? 3.4 : 1.6, minFlatH - rh);
      const kids = its.map((p, j) => {
        const c = b.fill === "row" ? j % cols : Math.floor(j / rows);
        const r = b.fill === "row" ? Math.floor(j / cols) : j % rows;
        return { ...p, x: c * (cw + pad) + (cw - p.w) / 2, y: r * (rh + pad) + (rh - p.h) / 2 };
      });
      out.push({ kids, w: cols * cw + (cols - 1) * pad, h: rows * rh + (rows - 1) * pad, ...common });
    } else its.forEach((p, j) => out.push(j === 0 ? { ...p, ...common } : p));
  }
  if (used.size !== items.length) throw new Error(`${rec.id}: arrange (${face}) deckt ${used.size} von ${items.length} Anschlüssen ab`);
  return out;
}
// Anschlüsse bleiben in Nummernreihenfolge (sie bestimmt Nummer und Name am Gerät), egal wo sie sitzen.
function numberingOrder(placed) {
  const ports = placed.filter((i) => i.t === "p").sort((a, b) => a._i - b._i).map(({ _i, ...p }) => p);
  return [...placed.filter((i) => i.t !== "p"), ...ports];
}
function placeArranged(rec, face, region, { align = "start", gap = 3, minFlatH = 0 } = {}) {
  const { items, slots } = portItems(rec.faces[face].ports);
  const list = arrangedItems(rec, face, items, slots, { minFlatH });
  if (!list) return null;
  return numberingOrder(flow(list, region, { gap, align }));
}

// --- Bausteine der Platte --------------------------------------------------------------------------
function ears(face) {
  return [
    { t: "ear", x: 0, y: 0, w: EAR_W, h: r1(face.h) },
    { t: "ear", x: r1(RACK_W - EAR_W), y: 0, w: EAR_W, h: r1(face.h) },
  ];
}
// Kleinste Schriftgröße in mm: die Oberfläche setzt eine Schrift nie unter 7 px und zeigt Texte erst ab 2,6 px/mm
// (styles.css .pn-text, racks-view-ui is-tiny) — 7 / 2,6 = 2,7 mm. Kleiner anzusetzen hieße, die Überlappungsprüfung
// mit einer Größe zu rechnen, die so nie gezeichnet wird.
const MIN_TEXT_MM = 2.7;
// pri: wichtiger zuerst (Gruppenüberschrift 2, Buchsenname 1, Gerätename 0.5, LED-Text 0). Nur Texte ab 1 dürfen
// ausweichen; alle werden bei Platzmangel gekürzt oder weggelassen (fitTexts).
// Gerätename auf dem Typenschild (Wichtigkeit 0,5) bekommt `key`: er bleibt auch bei kleiner Darstellung stehen (racks-panel.js).
function text(x, y, v, s = 2.6, a = "s", pri = 1) {
  return { t: "tx", x: r1(x), y: r1(y), s: Math.max(MIN_TEXT_MM, s), v, a, pri, ...(pri === 0.5 ? { key: 1 } : {}) };
}
// cap: die Beschriftung bleibt auch bei kleiner Zeichnung stehen (Tischgeräte-Fronten ohne Buchsen: sonst ist es nur eine weiße Fläche).
function leds(names, x, y, { size = 2.2, pitch = 6, vertical = false, labels = true, cap = false } = {}) {
  const out = [];
  names.forEach((n, i) => {
    const lx = vertical ? x : x + i * pitch;
    const ly = vertical ? y + i * pitch : y;
    out.push({ t: "led", x: r1(lx), y: r1(ly), w: size, h: size, n });
    if (labels && !vertical) out.push({ ...text(lx + size / 2, ly + size + 3, n, 1.8, "m", 0), ...(cap ? { cap: 1 } : {}) });
    if (labels && vertical) out.push(text(lx + size + 1.5, ly + size * 0.8, n, 1.8, "s", 0));
  });
  return out;
}
// Tasten und LEDs aus dem Freitext der Recherche („Power/DSL (LED), WLAN (Taste)").
function featureLights(features) {
  const txt = (features || []).join(", ");
  const after = txt.includes(":") ? txt.slice(txt.indexOf(":") + 1) : txt;
  const out = { leds: [], buttons: [] };
  for (const part of after.split(/,\s*/)) {
    const p = part.trim();
    if (!p) continue;
    const name = cleanLabel(p).replace(/\b(LEDs?|Taste|Taster)\b/gi, "").replace(/^[\s:\-–]+|[\s:\-–]+$/g, "").trim();
    if (/Taste|Taster/i.test(p) && !/LED/i.test(p.replace(/\(LED\)/i, ""))) out.buttons.push(name || "Taste");
    else if (/LED/i.test(p)) out.leds.push(name || "LED");
  }
  return out;
}

// --- Familien ---------------------------------------------------------------------------------------

// 19"-Switch (Aruba 1930/1960, HPE 1820/1810): Ports in zwei Reihen, Nummern spaltenweise (oben ungerade,
// unten gerade), Gruppen zu je 6 Spalten, Uplinks als Block rechts, LEDs und Reset ganz rechts.
// Aruba Instant On 1930/1960 (19"): gezeichnet wie die Gerätegrafik der Weboberfläche des Switches. Alle Maße sind an
// dieser Grafik abgenommen (1960 48G: 975 px für 442,5 mm Gehäuse; 1930 48G aus dem Handbuch „Switch Panel View“):
// weißes Gehäuse mit Doppelkontur, graue Portblöcke zu je 6 Spalten, Buchsen als Umriss (obere Reihe Raste oben, untere
// Raste unten), je Buchse zwei Link-LEDs neben der Raste der oberen Reihe, Uplinks als eigene Blöcke mit Lochreihen,
// rechts das Feld mit Schriftzug, Status-LEDs, LED-Mode- und Reset-Taste, Aufdrucke in Originalgröße (t: pr — sie
// werden mit der Zeichnung skaliert, anders als die Beschriftungen t: tx). Das Portfeld sitzt rechts am LED-Feld; bei
// 24 Ports bleibt die linke Gehäusehälfte frei (Herstellerfoto 1960 24G; Recherche 1930: „linker Teil der Front ohne
// Ports“). Eigene Zeichnung aus Grundformen und Text, kein Logo, keine fremde Grafik.
const ION = {
  pitch: 14.52, jackW: 12.7, jackH: 11.1, rowGap: 2.5, padL: 1.4, padR: 1.6, blockGap: 1.6,
  top: 10.4, jackTop: 10.9, blockH: 26.4, ledW: 2.5, ledH: 1.5,
  sfpW: 13.4, sfpH: 10.9, sfpBlock: 16, xgtBlock: 16.3, vent: 2.3,
};
function instantOnSwitch(rec, face, body) {
  const front = rec.faces.front;
  const lay = (front.layout || {}).rj45 || {};
  const is1930 = /1930/.test(rec.series || rec.id);
  const all = [];
  const pr = (x, y, v, s, a = "m", extra = {}) => all.push({ t: "pr", x: r1(x), y: r1(y), s, v, a, ...extra });
  let nr = 1;
  const groups = (front.ports || []).map((p) => {
    const sh = shapeOf(p.type, p.note);
    const names = Array.from({ length: p.count }, () => String(nr++));
    return { p, sh, names, uplink: p.type !== "rj45" || /XGT/i.test(p.label || "") };
  });
  const main = groups.filter((g) => !g.uplink).flatMap((g) => g.names.map((n) => ({ sh: g.sh, n, poe: g.p.poe })));
  const up = groups.filter((g) => g.uplink);
  const rows = lay.rows || (main.length > 12 ? 2 : 1);
  const cols = Math.ceil(main.length / rows);
  const colGroups = Array.isArray(lay.column_groups) && lay.column_groups.reduce((s, n) => s + n, 0) === cols ? lay.column_groups : [cols];
  // Senkrechte Lage: zwei Reihen wie gemessen; eine Reihe mittig in derselben Blockmitte.
  const oneRow = ION.jackH + 1.6;
  const yBlock = (n) => (n > 1 ? ION.top : ION.top + (ION.blockH - oneRow) / 2);
  const hBlock = (n) => (n > 1 ? ION.blockH : oneRow);
  // Ein Block mit RJ45-Spalten: Fläche, je Buchse der oberen Reihe zwei LEDs neben der Raste, Buchsen, Nummern darüber.
  const jackBlock = (x, n, colsOf, { w = null, numY = null } = {}) => {
    const bw = w || colsOf.length * ION.pitch - (ION.pitch - ION.jackW) + ION.padL + ION.padR;
    const y = yBlock(n);
    all.push({ t: "blk", x: r1(x), y: r1(y), w: r1(bw), h: r1(hBlock(n)), ...(n > 1 ? { sep: r1(y + 0.5 + ION.jackH + ION.rowGap / 2 - 0.2) } : {}) });
    colsOf.forEach((col, c) => {
      const jx = w ? x + (bw - ION.jackW) / 2 : x + ION.padL + c * ION.pitch;
      const jy = y + (ION.jackTop - ION.top);
      all.push({ t: "pl", x: r1(jx - 0.3), y: r1(jy), w: ION.ledW, h: ION.ledH }, { t: "pl", x: r1(jx + ION.jackW - ION.ledW + 0.3), y: r1(jy), w: ION.ledW, h: ION.ledH });
      col.forEach((cell, r) => {
        all.push({ t: "p", k: cell.sh.k, s: cell.sh.s, n: cell.n, sh: cell.n, ...(cell.poe ? { poe: 1 } : {}), o: r === 0 ? "u" : "d", x: r1(jx), y: r1(jy + r * (ION.jackH + ION.rowGap)), w: ION.jackW, h: ION.jackH });
      });
      const ny = numY ?? y - 1.8;
      if (col.length > 1) {
        pr(jx + 0.4, ny, `${col[0].n}▲`, 1.9, "s");
        pr(jx + ION.jackW - 0.4, ny, `▼${col[1].n}`, 1.9, "e");
      } else pr(jx + ION.jackW / 2, ny, col[0].n, 1.9, "m");
    });
    return bw;
  };
  const sfpBlock = (x, cells) => {
    all.push({ t: "blk", x: r1(x), y: ION.top - 0.2, w: ION.sfpBlock, h: ION.blockH + 0.2 });
    cells.forEach((cell, r) => {
      all.push({ t: "p", k: cell.sh.k, s: cell.sh.s, n: cell.n, sh: cell.n, o: "c", x: r1(x + (ION.sfpBlock - ION.sfpW) / 2), y: r1(ION.top + 0.7 + r * (ION.sfpH + 2.4)), w: ION.sfpW, h: ION.sfpH });
    });
    // 1930: Nummern mit Pfeil (oben/unten) wie an den RJ45-Spalten; 1960: nur die Nummern.
    pr(x + 2.6, ION.top - 2.5, cells[0].n + (is1930 && cells[1] ? "▲" : ""), 1.9, "m");
    if (cells[1]) pr(x + ION.sfpBlock - 2.6, ION.top - 2.5, (is1930 ? "▼" : "") + cells[1].n, 1.9, "m");
  };
  const ventCol = (cx) => all.push({ t: "vt", x: r1(cx - ION.vent / 2), y: ION.top + 0.2, w: ION.vent, h: ION.blockH - 0.2, n: 9 });
  // Uplink-Abschnitt (Folge von Lücken, Lochreihen und Blöcken, wie gemessen) und LED-Feld — Breiten von rechts her.
  const upBlocks = up.flatMap((g) => {
    const out = [];
    for (let k = 0; k < g.p.count; k += 2) out.push({ g, sfp: g.sh.s === "sfp", cells: g.names.slice(k, k + 2).map((n) => ({ sh: g.sh, n })) });
    return out;
  });
  const zone = is1930 ? 32.5 : 31.8;
  const seq = [];
  upBlocks.forEach((b, k) => {
    if (b.sfp) seq.push({ gap: k === 0 ? 0.5 : 0 }, { vent: k === 0 ? 4.5 : upBlocks[k - 1].sfp ? 5.5 : 6.4 }, { block: b, w: ION.sfpBlock });
    else seq.push({ gap: k === 0 ? 3.6 : 1.6 }, { block: b, w: ION.xgtBlock });
  });
  if (upBlocks.length) seq.push({ vent: 4.5 });
  const upW = seq.reduce((s, e) => s + (e.gap ?? e.vent ?? e.w), 0);
  const blockW = (n) => n * ION.pitch - (ION.pitch - ION.jackW) + ION.padL + ION.padR;
  const mainW = colGroups.reduce((s, n) => s + blockW(n), 0) + (colGroups.length - 1) * ION.blockGap;
  const zoneX = body.x + body.w - zone;
  let x = zoneX - upW - mainW;
  if (x < body.x + 4) throw new Error(`${rec.id}: Switch-Front zu breit (${(body.x + 4 - x).toFixed(1)} mm über)`);
  let i = 0;
  for (const n of colGroups) {
    const colsOf = Array.from({ length: n }, () => main.slice(i, (i += rows)));
    x += jackBlock(x, rows, colsOf) + ION.blockGap;
  }
  x -= ION.blockGap;
  for (const e of seq) {
    if (e.gap != null) x += e.gap;
    else if (e.vent != null) { ventCol(x + e.vent / 2); x += e.vent; }
    else {
      if (e.block.sfp) sfpBlock(x, e.block.cells);
      else jackBlock(x, 2, [e.block.cells], { w: e.w, numY: ION.top - 2.5 });
      // Aufdruck unter der Gruppe (zweizeilig), mittig über alle Blöcke derselben Gruppe.
      const same = upBlocks.filter((o) => o.g === e.block.g);
      if (same[0] === e.block) {
        const span = same.length * e.w + (same.length - 1) * 5.5;
        const word = /XGT/i.test(e.block.g.p.label || "") ? "10G Base-T" : e.block.g.p.type === "sfp+" ? "10GbE SFP+" : "1G SFP";
        if (is1930) pr(x + span / 2, 41.2, `${word} Ports`, 1.9, "m");
        else {
          pr(x + span / 2, 40.3, word, 1.9, "m");
          pr(x + span / 2, 43, "Ports", 1.9, "m");
        }
      }
      x += e.w;
    }
  }
  // Links unten: Baureihe (beim 1930 mit Kurzbeschreibung) und die Lasche des Auszugsschilds; links oben das PoE-Zeichen.
  const series = is1930 ? "1930" : "1960";
  pr(body.x + 10, 41.5, `${series} Switch`, 2.4, "s", { b: 1 });
  if (is1930) {
    const poe = main.some((m) => m.poe);
    const upWord = up.map((g) => `${g.p.count}p ${g.p.type === "sfp+" ? "10G SFP+" : "1G SFP"}`).join(" / ");
    pr(body.x + 31, 41.5, `${main.length}p 1G Base-T${poe ? " Class 4 PoE" : ""}${upWord ? " / " + upWord : ""}`, 1.9, "s");
  } else all.push({ t: "tab", x: r1(body.x + 40), y: 42.9, w: 32, h: 1.5 });
  // PoE-Kennzeichen oben links: beim 1930 ein dunkles Kästchen wie in der Gerätegrafik, beim 1960 nur der Aufdruck.
  if (main.some((m) => m.poe)) {
    if (is1930) all.push({ t: "led", x: r1(body.x + 1.9), y: 3.4, w: 4.4, h: 4.4, n: "PoE-Kennzeichen", off: 1, sq: 1, ic: "PoE" });
    else pr(body.x + 3.6, 7, "PoE", 1.7, "m", { b: 1 });
  }
  // Rechts: Schriftzug als Text, links die Cloud-Anzeige, LED-Mode-Taste und Reset, rechts vier Status-LEDs (die erste an).
  const lx = zoneX + zone / 2 - 1.4;
  const rx = zoneX + zone / 2 + 6.3;
  pr(zoneX + zone / 2 + 1.3, 8.9, "aruba", 5.2, "m", { b: 1, c: "brand" });
  pr(zoneX + zone / 2 + 1.3, 13.3, "Instant On", 2.9, "m");
  all.push({ t: "led", x: r1(lx - 1.8), y: is1930 ? 17 : 16.8, w: 3.6, h: 3.6, n: "Cloud", off: 1, sq: 1, ic: "cloud" });
  pr(lx, 26.6, "LED", 1.5, "m");
  pr(lx, 28.4, "Mode", 1.5, "m");
  all.push({ t: "btn", x: r1(lx - 2.25), y: 30.1, w: 4.5, h: 4.5, n: "LED Mode", ring: 1 });
  all.push({ t: "btn", x: r1(lx - 0.8), y: 37.9, w: 1.6, h: 1.6, n: "Reset" });
  pr(lx, 42.4, "Reset", 1.5, "m");
  // Status-LEDs mit dem Zeichen aus der Gerätegrafik: Blitz (Power, leuchtet), UID, Spd, beim 1960 abgesetzt Stk, beim 1930 mit PoE die PoE-Anzeige.
  const leds = is1930
    ? [["Power", 17, "bolt"], ["UID", 22, "UID"], ["Speed", 27, "Spd"], ...(main.some((m) => m.poe) ? [["PoE", 32.5, "PoE"]] : [])]
    : [["Power", 16.4, "bolt"], ["UID", 21.8, "UID"], ["Speed", 27.3, "Spd"], ["Stacking", 37.3, "Stk"]];
  leds.forEach(([n, y, ic], k) => all.push({ t: "led", x: r1(rx - 1.8), y, w: 3.6, h: 3.6, n, sq: 1, ic, ...(k ? { off: 1 } : {}) }));
  return all;
}

function rackSwitch(rec, face, body) {
  if (/^aruba-instanton-/.test(rec.id)) return instantOnSwitch(rec, face, body);
  const front = rec.faces.front;
  const all = [];
  let nr = 1;
  const groups = [];
  for (const p of front.ports || []) {
    const sh = shapeOf(p.type, p.note);
    const names = Array.from({ length: p.count }, () => String(nr++));
    groups.push({ p, sh, names, uplink: p.type !== "rj45" || /XGT/i.test(p.label || "") });
  }
  const main = groups.filter((g) => !g.uplink);
  const up = groups.filter((g) => g.uplink);
  const mainCount = main.reduce((s, g) => s + g.p.count, 0);
  const rows = mainCount > 12 ? 2 : 1;
  const cols = Math.ceil(mainCount / rows);
  const upCols = up.reduce((s, g) => s + Math.ceil(g.p.count / 2), 0);
  // Platz: links Modellname + System-LEDs, rechts LEDs/Reset.
  const left = body.x + 30;
  const right = body.x + body.w - 16;
  const groupGap = 3.2;
  const nGroups = Math.ceil(cols / 6);
  const upGap = 7;
  const avail = right - left - (nGroups - 1) * groupGap - (up.length ? upGap + up.length * 3 : 0);
  const pitch = Math.min(16.2, avail / (cols + upCols * 1.05));
  const [pw, ph] = SHAPE.rj45;
  const w = Math.min(pw, pitch - 1.2);
  const h = Math.min(ph, (face.h - 10) / rows - 1.4);
  const yTop = face.h / 2 - (rows === 2 ? h + 0.9 : h / 2) + 1;
  let i = 0;
  let x = left;
  // Hauptblock, spaltenweise nummeriert
  const mainPorts = main.flatMap((g) => g.names.map((n) => ({ g, n })));
  for (let c = 0; c < cols; c++) {
    if (c > 0 && c % 6 === 0) x += groupGap;
    for (let r = 0; r < rows && i < mainPorts.length; r++) {
      const { g, n } = mainPorts[i++];
      all.push({ t: "p", k: g.sh.k, s: g.sh.s, n, sh: n, ...(g.p.poe ? { poe: 1 } : {}), x: r1(x + (pitch - w) / 2), y: r1(yTop + r * (h + 1.8)), w: r1(w), h: r1(h) });
    }
    x += pitch;
  }
  const mainEnd = x;
  if (main.some((g) => g.p.poe)) {
    const poeCount = main.filter((g) => g.p.poe).reduce((s, g) => s + g.p.count, 0);
    all.push(text(left, yTop - 1.3, poeCount === mainCount ? "PoE+" : `PoE+ 1–${poeCount}`, 2.2, "s", 2));
  }
  // Uplinks: je Gruppe Spalten zu zwei Ports übereinander
  x += upGap;
  for (const g of up) {
    const [sw0, sh0] = SHAPE[g.sh.s];
    const uw = Math.min(sw0, pitch * 1.05 - 1);
    const uh = Math.min(sh0, (face.h - 10) / 2 - 1.4);
    const ucols = Math.ceil(g.p.count / 2);
    for (let k = 0; k < g.p.count; k++) {
      const c = Math.floor(k / 2);
      const r = k % 2;
      const n = g.names[k];
      all.push({ t: "p", k: g.sh.k, s: g.sh.s, n, sh: n, x: r1(x + c * pitch * 1.05), y: r1(face.h / 2 - uh - 0.9 + r * (uh + 1.8) + 1), w: r1(uw), h: r1(uh) });
    }
    all.push(text(x, face.h / 2 - uh - 2.4, /XGT/i.test(g.p.label || "") ? "10GBASE-T" : g.p.type === "sfp+" ? "SFP+" : "SFP", 2, "s", 2));
    x += ucols * pitch * 1.05 + 3;
  }
  if (x > right + 0.5) throw new Error(`${rec.id}: Switch-Front zu breit (${x.toFixed(1)} > ${right})`);
  // Links: System-LEDs (ohne Beschriftung — die Schrift wäre in der HE-Höhe breiter als ihr Abstand; der
  // Gerätename steht ohnehin in der Kopfzeile); rechts: LED-Spalte + Reset
  all.push(...leds(/^aruba/.test(rec.id) ? ["Power", "Cloud"] : ["Power", "Fault"], body.x + 6, face.h / 2 - 4, { vertical: true, pitch: 8, labels: false }));
  all.push(...leds(["Global", "Speed"], right + 3, 9, { vertical: true, pitch: 6, labels: false }));
  all.push({ t: "btn", x: r1(right + 3), y: r1(face.h - 12), w: 4, h: 4, n: "Reset" });
  void mainEnd;
  return all;
}

// Beschriftung je Ausgangsgruppe (USV) über der ersten Dose.
function withGroupCaptions(placed) {
  const out = [...placed];
  const seen = new Set();
  for (const p of placed) {
    if (p.t !== "p" || !p.g || seen.has(p.g)) continue;
    seen.add(p.g);
    out.push(text(p.x, Math.max(2.6, p.y - 1), p.g === "surge" ? "nur Überspannung" : "Batterie + Überspannung", 2, "s", 2));
  }
  return out;
}

// Rückseite allgemein: Lüftergitter (falls vorhanden) links, Buchsen im Fluss, Netzteil rechts.
function rearFlow(rec, face, body, { fans = 0, fanRound = false, captions = true, slots = [], align = "start" } = {}) {
  const { items } = portItems(rec.faces.rear.ports);
  const out = [];
  let x0 = body.x + 4;
  if (fans > 0) {
    const fh = Math.min(body.h - 6, fanRound ? body.w * 0.4 : 30);
    for (let i = 0; i < fans; i++) {
      out.push({ t: "gr", x: r1(x0), y: r1(body.y + (body.h - fh) / 2), w: r1(fanRound ? fh : 34), h: r1(fh), ...(fanRound ? { r: 1 } : {}) });
      x0 += (fanRound ? fh : 34) + 4;
    }
  }
  const power = items.filter((p) => p.k === "power" && !p.g);
  const outlets = items.filter((p) => p.k === "power" && p.g);
  const rest = items.filter((p) => p.k !== "power");
  const flowItems = [];
  // Ausgangsgruppen (USV) zuerst, je Gruppe Beschriftung
  let lastGroup = null;
  for (const o of outlets) {
    flowItems.push({ ...o, gap: lastGroup && lastGroup !== o.g ? 8 : 2 });
    lastGroup = o.g;
  }
  rest.forEach((p, i) => flowItems.push({ ...p, gap: i === 0 && outlets.length ? 9 : 3 }));
  for (const s of slots) flowItems.push({ ...s, gap: 5 });
  // Netzteile ans Ende (rechts)
  power.forEach((p, i) => flowItems.push({ ...p, gap: i === 0 ? 10 : 4 }));
  const region = { x0, y0: body.y + 4.5, x1: body.x + body.w - 4, y1: body.y + body.h - 2 };
  const placed = flow(flowItems, region, { gap: 3, align });
  out.push(...placed);
  if (captions) {
    // Beschriftung je Ausgangsgruppe über der ersten Dose
    const seen = new Set();
    for (const p of placed) {
      if (p.t !== "p" || !p.g || seen.has(p.g)) continue;
      seen.add(p.g);
      out.push(text(p.x, p.y - 1, p.g === "surge" ? "nur Überspannung" : "Batterie + Überspannung", 2, "s", 2));
    }
  }
  return out;
}

// --- Beschriftungen: keine Überlappung -------------------------------------------------------------
// Regel für jede Platte (Datenprüfung in racks-vendors.test.js über alle Modelle): Beschriftungen überlappen weder
// einander noch Buchsen, Schächte, Display, Tasten, LEDs, Gitter oder Ohren und liegen innerhalb der Fläche. Wo es
// eng wird, weicht ein Text (ab Wichtigkeit 1) um bis zu zwei Zeilen aus, sonst wird er gekürzt („…") oder — ab
// Platzmangel — weggelassen. Die Breite wird geschätzt (Zeichenbreiten einer Grotesk-Schrift im Schnitt 600).
function charW(c) {
  if (c === " ") return 0.3;
  if ("il.,:;|'!1".includes(c)) return 0.32;
  if ("mwMW".includes(c)) return 0.85;
  if (/[A-Z]/.test(c)) return 0.68;
  if (/[0-9]/.test(c)) return 0.6;
  if (/[a-z]/.test(c)) return 0.56;
  return 0.5;
}
function textBox(t, v = t.v, dy = 0) {
  let w = 0;
  for (const c of v) w += charW(c);
  w *= t.s * 1.2;
  const x0 = t.a === "m" ? t.x - w / 2 : t.a === "e" ? t.x - w : t.x;
  return { x0, x1: x0 + w, y0: t.y + dy - 0.85 * t.s, y1: t.y + dy + 0.2 * t.s };
}
// Wirkliche Größe in der Oberfläche (styles.css): Buchsen sind mindestens 10 x 9 px (+ Rand), das Typenschild mit dem Gerätenamen
// mindestens 8 px Schrift + Abstand ≈ 12,4 px hoch. Bei kleiner Zeichnung (Tischgeräte auf dem Fachboden, 1,5 px/mm senkrecht)
// sind das deutlich mehr Millimeter als gezeichnet — dafür rechnet die Prüfung mit dieser Bezugsgröße.
const REF_PX_PER_MM = 1.5;
const MIN_PORT_H_MM = 11 / REF_PX_PER_MM;
const MIN_PORT_W_MM = 12 / REF_PX_PER_MM;
const KEY_H_MM = 12.4 / REF_PX_PER_MM;
// Tischgeräte senkrecht (Live-Befund n7, Black Dwarf G5): die Front steht gestaucht auf dem Fachboden, in der Oberfläche
// gemessen rund 0,8 px/mm — eine Buchse ist dort mindestens 9 px + Rand hoch, also bis 12,5 mm.
const REF_DESK_V_PX_PER_MM = 0.8;
const MIN_PORT_H_DESK_MM = 10 / REF_DESK_V_PX_PER_MM;
function portBoxMin(p, { desk = false } = {}) {
  const w = Math.max(p.w, MIN_PORT_W_MM), h = Math.max(p.h, desk ? MIN_PORT_H_DESK_MM : MIN_PORT_H_MM);
  const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
  return { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
}
// Das Typenschild, wie die Oberfläche es setzt: Oberkante 85 % der Höhe über der Grundlinie, 1 mm Luft links und rechts.
function keyBoxMin(t, v = t.v, dy = 0) {
  const b = textBox(t, v, dy);
  return { x0: b.x0 - 1, x1: b.x1 + 1, y0: t.y + dy - 0.85 * KEY_H_MM, y1: t.y + dy + 0.15 * KEY_H_MM };
}
const boxesOverlap = (a, b, m = 0.05) => a.x0 < b.x1 - m && b.x0 < a.x1 - m && a.y0 < b.y1 - m && b.y0 < a.y1 - m;
const HARD_TYPES = new Set(["p", "bay", "lcd", "btn", "led", "slot", "gr", "ear"]);
const KEY_CLASH_TYPES = new Set(["p"]);

function fitTexts(face0) {
  const face = { ...face0, items: face0.items.filter((i) => i.t !== "plate") };
  const hard = face.items.filter((i) => HARD_TYPES.has(i.t)).map((i) => ({ x0: i.x, x1: i.x + i.w, y0: i.y, y1: i.y + i.h }));
  const texts = face.items.filter((i) => i.t === "tx");
  const order = [...texts].sort((a, b) => (b.pri ?? 1) - (a.pri ?? 1));
  const kept = new Map();
  const placedBoxes = [];
  // Mindestabstand: 0,8 mm zwischen Texten, 0,3 mm zu Bauteilen (die Schrift der Oberfläche streut um etwa 10 %).
  const portsMin = face.items.filter((i) => KEY_CLASH_TYPES.has(i.t)).map(portBoxMin);
  const free = (b, t, v, dy) => {
    if (!(b.x0 >= 0 && b.x1 <= face.w && b.y0 >= 0 && b.y1 <= face.h)) return false;
    if (placedBoxes.some((o) => boxesOverlap(b, o, -0.8)) || hard.some((h) => boxesOverlap(b, h, -0.3))) return false;
    // Das Typenschild darf keine Buchse verdecken, auch nicht in der Mindestgröße der Oberfläche.
    if (t.key) {
      const k = keyBoxMin(t, v, dy);
      if (k.y1 > face.h + 0.5 || portsMin.some((p) => boxesOverlap(k, p, 0))) return false;
    }
    return true;
  };
  // Innenraum für das Typenschild (zwischen den Ohren): weicht es einer Buchse aus, dann nach links oder rechts.
  const ears = face.items.filter((i) => i.t === "ear");
  const innerL = Math.max(0, ...ears.filter((e) => e.x < face.w / 2).map((e) => e.x + e.w)) + 2;
  const innerR = Math.min(face.w, ...ears.filter((e) => e.x >= face.w / 2).map((e) => e.x)) - 2;
  for (const t of order) {
    const line = t.s * 1.05;
    const shifts = (t.pri ?? 1) >= 1 ? [0, line, -line, 2 * line, -2 * line] : [0];
    const alts = t.key ? [{}, { a: "s", x: innerL }, { a: "e", x: innerR }] : [{}];
    let done = null;
    for (const alt of alts) {
      if (done) break;
      const t2 = { ...t, ...alt };
      for (const dy of shifts) {
        const b = textBox(t2, t.v, dy);
        if (free(b, t2, t.v, dy)) { done = { v: t.v, dy, b, alt }; break; }
      }
      // LED-Texte (Wichtigkeit 0) werden ganz gezeigt oder weggelassen — „Port-…“ sagt nichts.
      if (!done && (t.pri ?? 1) >= 0.5) {
        for (let n = t.v.length - 1; n >= 2 && !done; n--) {
          const v = `${t.v.slice(0, n).trimEnd()}…`;
          const b = textBox(t2, v, 0);
          if (free(b, t2, v, 0)) done = { v, dy: 0, b, alt };
        }
      }
    }
    if (done) {
      placedBoxes.push(done.b);
      kept.set(t, { ...t, ...done.alt, x: r1(done.alt.x ?? t.x), v: done.v, y: r1(t.y + done.dy) });
    }
  }
  const items = [];
  const plates = [];
  for (const i of face.items) {
    if (i.t !== "tx") items.push(i);
    else if (kept.has(i)) {
      const { pri: _p, ...rest } = kept.get(i);
      items.push(rest);
      // Typenschild: eine leicht abgesetzte Fläche hinter dem Gerätenamen, damit auch die Front ohne Buchsen als dieses Gerät lesbar ist.
      if (rest.key) {
        const b = textBox(rest, rest.v, 0);
        const x0 = Math.max(0.5, b.x0 - 1.6);
        const y0 = Math.max(0.5, b.y0 - 1.1);
        plates.push({ t: "plate", x: r1(x0), y: r1(y0), w: r1(Math.min(face.w - 0.5, b.x1 + 1.6) - x0), h: r1(Math.min(face.h - 0.5, b.y1 + 1.1) - y0) });
      }
    }
  }
  // Die Plättchen liegen unter allem anderen, direkt über Gehäuse und Ohren.
  let at = 0;
  while (at < items.length && (items[at].t === "ear" || items[at].t === "body" || items[at].t === "blank")) at++;
  items.splice(at, 0, ...plates);
  return { ...face, items };
}
const fitPanel = (p) => (p ? { front: fitTexts(p.front), rear: fitTexts(p.rear) } : p);

// Gleiche Namen auf einer Seite eindeutig machen: gleiche Bauform durchnummerieren („Power 1", „Power 2"),
// verschiedene Bauformen mit der Form unterscheiden („FON 1 (TAE)", „FON 1 (RJ11)").
const SHAPE_WORD = { tae: "TAE", rj11: "RJ11", c13: "C13", c19: "C19", c14: "C14", c20: "C20", rj45: "RJ45", sfp: "SFP" };
function uniqueNames(items) {
  const byName = new Map();
  for (const it of items) if (it.t === "p") byName.set(it.n, [...(byName.get(it.n) || []), it]);
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const shapes = new Set(list.map((p) => p.s));
    if (shapes.size > 1) {
      for (const p of list) {
        p.n = `${name} (${SHAPE_WORD[p.s] || p.s.toUpperCase()})`;
        p.sh = shortName(p.n);
      }
    } else {
      list.forEach((p, i) => {
        p.n = `${name} ${i + 1}`;
        p.sh = shortName(p.n);
      });
    }
  }
  return items;
}

// Beschriftung unter einer Buchse (Platz knapp: der Name ohne Zusatz). Netzbuchsen heißen „Power" (mit Nummer, wenn
// es mehrere gibt), seitliche Buchsen ohne den Zusatz — „seitlich" steht einmal darüber.
function captionOf(p, all) {
  if (p.s === "dc") {
    const dcs = all.filter((q) => q.t === "p" && q.s === "dc");
    return dcs.length > 1 ? `Power ${dcs.indexOf(p) + 1}` : "Power";
  }
  return p.n.replace(" (seitlich)", "");
}

// --- Modelle zusammensetzen ------------------------------------------------------------------------
const VENDOR_SHORT = (rec) => {
  if (/^AVM/.test(rec.vendor)) return "AVM";
  if (/Aruba/.test(rec.vendor)) return "Aruba";
  if (/HP/.test(rec.vendor)) return "HPE";
  return rec.vendor;
};

function modelId(rec) {
  return rec.id
    .replace(/^aruba-instanton-/, "aruba-")
    .replace(/^avm-fritzbox-/, "fritzbox-");
}

function displayName(rec) {
  const v = VENDOR_SHORT(rec);
  const model = rec.model.replace(/^(DiskStation|RackStation)\s+/, "");
  if (v === "AVM" || v === "STARFACE") return model;
  if (v === "Aruba") return `Aruba Instant On ${model}`;
  if (v === "HPE") return /^hp-/.test(rec.id) ? `HP ${model}` : `HPE OfficeConnect ${model}`;
  if (v === "Synology") return `Synology ${rec.series.startsWith("Rack") ? "RackStation" : "DiskStation"} ${model}`;
  return `${v} ${model}`;
}

function categoryOf(rec) {
  const v = VENDOR_SHORT(rec);
  if (v === "AVM") return "router";
  if (v === "Securepoint") return "firewall";
  if (v === "Aruba" || v === "HPE") return "switch";
  if (v === "CyberPower") return "usv";
  if (v === "Synology") return "nas";
  if (v === "STARFACE") return "telefonie";
  return "server";
}

function bayCount(rec) {
  const fb = (rec.faces.front.ports || []).find((p) => p.type === "drive-bay");
  if (fb && fb.count) return fb.count;
  const m = /\((\d+) Bay\)/.exec(rec.series || "");
  return m ? Number(m[1]) : 0;
}

// Serienhandbücher heißen nach einem Modell der Reihe (die Anleitung „jl681a-acc-installation-guide.pdf“ gilt für die ganze
// Instant-On-1930-Reihe JL680A–JL686A): der Dateiname steht in Klammern, das Modell der Quelle bleibt das eigene.
function sourceText(rec) {
  return (rec.lage_quelle && rec.lage_quelle.length ? rec.lage_quelle : rec.sources || [])
    .map((s) =>
      String(s)
        .replace(/^https?:\/\//, "")
        .replace(/\s+/g, " ")
        .replace(/^(\S*?)(jl681a-acc-installation-guide\.pdf)/i, "Anleitung Instant On 1930, gilt für die Serie JL680A–JL686A: $1$2")
    )
    .slice(0, 3);
}

// Zählung je Art direkt aus der Recherche (unabhängig von der Zeichnung) — die Datenprüfung vergleicht.
function researchCounts(rec) {
  const c = { rj45: 0, sfp: 0, power: 0, extra: 0, bays: bayCount(rec) };
  for (const f of ["front", "rear", "side"]) {
    for (const p of (rec.faces[f] && rec.faces[f].ports) || []) {
      if (!Number.isInteger(p.count) || p.count <= 0 || SLOT_TYPES.has(p.type) || p.type === "drive-bay") continue;
      const k = TYPE_MAP[p.type].k;
      if (k === "rj45" || k === "sfp" || k === "power") c[k] += p.count;
      else c.extra += p.count;
    }
  }
  return c;
}

// Geschätzte Maße, wo die Recherche keine nennt (STARFACE, RC100 Rev. 2) — als geschätzt markiert.
const DIMS_FALLBACK = {
  "starface-compact-v5": { w: 190, h: 45, d: 190 },
  "starface-compact-sip-v5": { w: 190, h: 45, d: 190 },
  "securepoint-rc100-g5-rev2": { w: 210, h: 44, d: 105 },
};

function build(rec) {
  const cat = categoryOf(rec);
  const v = VENDOR_SHORT(rec);
  const isRack = rec.form === "rack19";
  const deskRackable = rec.form === "desktop" && rec.rack_u === 1;
  const dimsKnown = !!rec.dims_mm;
  const dims = rec.dims_mm || DIMS_FALLBACK[rec.id] || null;
  const heightU = isRack ? Math.ceil(rec.rack_u || 1) : deskRackable ? 1 : null;
  const notes = [];
  if (isRack && rec.rack_u && !Number.isInteger(rec.rack_u)) notes.push(`Gehäuse ${String(rec.rack_u).replace(".", ",")} HE, belegt ${heightU} HE`);
  if (!dimsKnown) notes.push("Maße nicht veröffentlicht, Zeichnung mit Richtmaßen");
  const model = {
    id: modelId(rec),
    vendor: v,
    series: rec.series,
    name: displayName(rec),
    article: (rec.article_numbers || []).map((a) => String(a).replace(/\s*\(.*$/, "")).filter(Boolean),
    category: cat,
    mount: isRack ? "rack" : deskRackable ? "both" : "desk",
    height_u: heightU,
    width: "full",
    dims: dims ? { w: r1(dims.w), h: r1(dims.h), d: r1(dims.d) } : null,
    dimsEstimated: !dimsKnown,
    depth_mm: dims ? Math.round(dims.d) : null,
    power_w: cat === "usv" ? null : rec.power_typ_w != null ? Math.round(rec.power_typ_w) : rec.power_max_w != null ? Math.round(rec.power_max_w) : null,
    poe: [...(rec.faces.front.ports || []), ...(rec.faces.rear.ports || [])].some((p) => p.poe),
    ups_va: rec.ups_va || null,
    lage: rec.lage_beleg === "unbelegt" ? "schematisch" : rec.lage_beleg,
    quelle: sourceText(rec),
    hinweis: [rec.lage_hinweis, ...notes].filter(Boolean).join(" "),
    tone: v === "AVM" || v === "Aruba" || v === "STARFACE" && /compact/.test(rec.id) ? "light" : "dark",
    src: researchCounts(rec),
    panel: null,
    desk: null,
  };
  if (isRack) model.panel = fitPanel(rackPanel(rec, model, dims));
  // Maßstäblich: die Platte füllt in der 2D-Ansicht die ganze Höheneinheit (die Kopfzeile liegt darüber), statt unter der
  // Kopfzeile gestaucht zu werden — die Zeichnung ist für die volle Fronthöhe angelegt.
  if (isRack && cat === "switch" && /^aruba-instanton-/.test(rec.id)) model.full = true;
  if (!isRack) model.desk = fitPanel(deskPanel(rec, model, dims));
  if (deskRackable) model.panel = fitPanel(wrapDeskInRack(model.desk));
  return model;
}

// Platte eines 19"-Geräts: Fläche 482,6 × HE × 44,45 mm, Ohren vorn, Gehäuse mittig.
function rackPanel(rec, model, dims) {
  const h = model.height_u * U_MM;
  const bodyH = rec.rack_u && !Number.isInteger(rec.rack_u) ? rec.rack_u * U_MM : h;
  const bw = Math.min(RACK_W - 2 * EAR_W - 2, dims && dims.w ? dims.w : 440);
  const body = { x: r1((RACK_W - bw) / 2), y: 0, w: r1(bw), h: r1(bodyH) };
  const face = { w: RACK_W, h: r1(h) };
  const v = model.vendor;
  let front = [];
  let rear = [];
  // Instant On: Gehäuse mit deutlich gerundeten Ecken (wie die Gerätegrafik der Weboberfläche).
  const bodyEl = (f) => ({ t: "body", x: body.x, y: body.y, w: body.w, h: body.h, f, ...(/^aruba-instanton-/.test(rec.id) ? { r: 5.5, rim: 1.3 } : {}) });
  if (model.category === "switch") {
    front = rackSwitch(rec, face, body);
    const fanless = /lüfterlos/.test(JSON.stringify((rec.faces.front.layout || {}).fan || "")) || v === "HPE";
    // Netzanschluss: die Recherche belegt nur „auf der Rückseite", nicht wo — dann rechts hinten (Blick auf die Rückseite).
    rear = rearFlow(rec, face, { ...body, x: body.x + body.w * 0.55, w: body.w * 0.45 - 4 }, { align: "end" });
    if (!fanless) rear.push({ t: "gr", x: r1(body.x + 12), y: 6, w: 40, h: r1(h - 12), r: 1 }, { t: "gr", x: r1(body.x + 60), y: 6, w: 40, h: r1(h - 12), r: 1 });
    const inlet = rear.find((i) => i.t === "p" && i.k === "power");
    if (inlet) rear.push(text(inlet.x + inlet.w / 2, inlet.y + inlet.h + 4, "Netzanschluss", 2, "m", 1));
  } else if (model.category === "usv") {
    // Vorn: Display, Taste, LEDs, Lüftungsschlitze
    front.push({ t: "gr", x: r1(body.x + 8), y: 5, w: r1(body.w * 0.5), h: r1(h - 10) });
    front.push({ t: "lcd", x: r1(body.x + body.w * 0.62), y: r1(h / 2 - 7), w: 34, h: 14 });
    front.push({ t: "btn", x: r1(body.x + body.w * 0.62 + 40), y: r1(h / 2 - 4), w: 8, h: 8, n: "Ein/Aus" });
    front.push(...leds(["Netz", "Akku", "Fehler"], body.x + body.w * 0.62 + 54, h / 2 - 1, { pitch: 7 }));
    front.push(text(body.x + body.w - 4, h - 3.5, rec.model, 2.4, "e", 0.5));
    const { slots } = portItems(rec.faces.rear.ports);
    const arranged = placeArranged(rec, "rear", { x0: body.x + 4, y0: body.y + 4.5, x1: body.x + body.w - 4, y1: body.y + body.h - 2 });
    if (arranged) rear = withGroupCaptions(arranged);
    else rear = rearFlow(rec, face, body, { slots, fans: model.height_u >= 2 ? 1 : 0 });
  } else if (model.category === "nas") {
    const bays = bayCount(rec);
    const rows = model.height_u >= 2 ? 2 : 1;
    const perRow = Math.ceil(bays / rows);
    const bx0 = body.x + 52;
    const bwAll = body.w - 60;
    const bayW = (bwAll - (perRow - 1) * 2) / perRow;
    const bayH = (h - 6 - (rows - 1) * 2) / rows;
    for (let i = 0; i < bays; i++) {
      const r = Math.floor(i / perRow);
      const c = i % perRow;
      front.push({ t: "bay", x: r1(bx0 + c * (bayW + 2)), y: r1(3 + r * (bayH + 2)), w: r1(bayW), h: r1(bayH), n: `Schacht ${i + 1}` });
    }
    front.push(...leds(["Status", "Alert"], body.x + 5, 6, { vertical: true, pitch: 6 }));
    front.push({ t: "btn", x: r1(body.x + 5), y: r1(h - 11), w: 7, h: 7, n: "Power" });
    front.push(text(body.x + 15, h - 5, rec.model.replace(/^RackStation\s+/, ""), 2.4, "s", 0.5));
    const { slots } = portItems(rec.faces.rear.ports);
    rear = rearFlow(rec, face, body, { slots, fans: rows, fanRound: false });
  } else {
    // Telefonanlage (STARFACE) und Übriges: Display/LEDs vorn, Buchsen hinten.
    const frontArranged = rec.faces.front.arrange
      ? placeArranged(rec, "front", { x0: body.x + body.w * 0.36, y0: 4, x1: body.x + body.w * 0.72, y1: bodyH - 4 }, { align: "center" })
      : null;
    if (frontArranged) {
      // Anlage mit Anschlüssen vorn (STARFACE): Ein/Aus mit LED links, Display, Anschlussfeld in der Mitte, Einschübe rechts.
      front.push({ t: "led", x: r1(body.x + 8), y: r1(bodyH / 2 - 9), w: 2.2, h: 2.2, n: "Power" });
      front.push({ t: "btn", x: r1(body.x + 7.5), y: r1(bodyH / 2 - 3), w: 6, h: 6, n: "Ein/Aus" });
      front.push(...frontArranged);
    } else front.push(...leds(["Power", "Status", "HDD"], body.x + 8, 6, { vertical: true, pitch: 6 }));
    if ((rec.faces.front.features || []).some((f) => /LC-?Display/i.test(f))) front.push({ t: "lcd", x: r1(body.x + (frontArranged ? 20 : 40)), y: r1(bodyH / 2 - 6), w: frontArranged ? 46 : 50, h: 12 });
    if ((rec.faces.front.features || []).some((f) => /Hot-Swap-SSD/i.test(f))) {
      for (let i = 0; i < 2; i++) {
        if (frontArranged) front.push({ t: "bay", x: r1(body.x + body.w - 44 + i * 19), y: 5, w: 17, h: r1(bodyH - 10), v: 1, n: `SSD ${i + 1}` });
        else front.push({ t: "bay", x: r1(body.x + body.w - 140 + i * 62), y: 6, w: 58, h: 18, n: `SSD ${i + 1}` });
      }
    }
    if (!frontArranged) front.push({ t: "gr", x: r1(body.x + body.w * 0.3), y: r1(bodyH - 14), w: r1(body.w * 0.3), h: 9 });
    front.push(text(body.x + (frontArranged ? 8 : 30), frontArranged ? bodyH - 4 : 7, rec.model, 2.6, "s", 0.5));
    const { items: fp } = portItems(rec.faces.front.ports);
    if (fp.length && !frontArranged) front.push(...flow(fp, { x0: body.x + body.w - 60, y0: bodyH - 16, x1: body.x + body.w - 4, y1: bodyH - 3 }));
    const { slots } = portItems(rec.faces.rear.ports);
    rear = rearFlow(rec, face, body, { slots, fans: 1 });
  }
  // Gehäuse niedriger als der belegte Platz (1,5 HE in 2 HE): der Rest ist Blindblech, nicht leere Fläche.
  const blank = bodyH < h - 0.5 ? [{ t: "blank", x: r1(EAR_W), y: r1(bodyH), w: r1(RACK_W - 2 * EAR_W), h: r1(h - bodyH) }] : [];
  return {
    front: { w: face.w, h: face.h, items: [...ears(face), bodyEl("front"), ...blank, ...front] },
    rear: { w: face.w, h: face.h, items: [bodyEl("rear"), ...blank, ...rear] },
  };
}

// Platte eines Tischgeräts: Fläche = Breite × Höhe des Geräts (wie es steht). Seitliche Buchsen stehen
// auf der Rückseite rechts, abgesetzt und „seitlich" benannt.
// Tischgerät: angeordnete Buchsen mit Luft für die Mindesthöhe. Muss flow() den Block verkleinern, schrumpft die Luft mit —
// dann mit etwas mehr Luft noch einmal, bis keine zwei Buchsen sich in der Mindestgröße mehr überdecken.
function placeDeskArranged(rec, face, region, opts) {
  let placed = null;
  for (const k of [1, 1.08, 1.16, 1.25, 1.35]) {
    placed = placeArranged(rec, face, region, { ...opts, minFlatH: MIN_PORT_H_DESK_MM * k });
    if (!placed) return null;
    const ps = placed.filter((p) => p.t === "p");
    const clash = ps.some((a, i) => ps.slice(i + 1).some((b) => boxesOverlap(portBoxMin(a, { desk: true }), portBoxMin(b, { desk: true }), 0)));
    if (!clash) return placed;
  }
  return placed;
}
// Zeilenabstand der Tischgeräte-Rückseite: flache Buchsen übereinander brauchen Luft für die Mindesthöhe (MIN_PORT_H_DESK_MM).
function deskRowGap(items) {
  const flat = items.filter((p) => p.t === "p" && p.h < 8).map((p) => p.h);
  return flat.length ? Math.max(3, MIN_PORT_H_DESK_MM - Math.min(...flat)) : 3;
}
function deskPanel(rec, model, dims) {
  const d = dims || { w: 200, h: 45, d: 150 };
  const face = { w: r1(d.w), h: r1(d.h) };
  const body = { x: 0, y: 0, w: face.w, h: face.h };
  const v = model.vendor;
  const front = [{ t: "body", x: 0, y: 0, w: face.w, h: face.h, f: "front" }];
  const rear = [{ t: "body", x: 0, y: 0, w: face.w, h: face.h, f: "rear" }];
  const tall = face.h > face.w * 1.2;
  // Vorderseite
  if (model.category === "nas") {
    const bays = bayCount(rec);
    const top = 8;
    const panelX = 4;
    const bayArea = { x0: panelX + 14, x1: face.w - 4, y0: top, y1: face.h - 10 };
    const bw = (bayArea.x1 - bayArea.x0 - (bays - 1) * 2) / Math.max(1, bays);
    for (let i = 0; i < bays; i++) {
      front.push({ t: "bay", x: r1(bayArea.x0 + i * (bw + 2)), y: r1(bayArea.y0), w: r1(bw), h: r1(bayArea.y1 - bayArea.y0), v: 1, n: `Schacht ${i + 1}` });
    }
    front.push(...leds(["Status", "LAN", "Disk"], panelX + 3, top + 2, { vertical: true, pitch: 7, labels: false }));
    front.push({ t: "btn", x: r1(panelX + 2.5), y: r1(face.h - 22), w: 7, h: 7, n: "Power" });
    const { items: fp } = portItems(rec.faces.front.ports);
    const fpUsb = fp.filter((p) => p.k === "usb");
    if (fpUsb.length) front.push(...flow(fpUsb.map((p) => ({ ...p, w: p.h, h: p.w })), { x0: panelX + 1, y0: face.h - 42, x1: panelX + 12, y1: face.h - 25 }));
    front.push(text(face.w / 2, face.h - 3.5, rec.model.replace(/^DiskStation\s+/, ""), 3, "m", 0.5));
  } else if (model.category === "usv") {
    front.push({ t: "lcd", x: r1(face.w * 0.2), y: r1(face.h * 0.12), w: r1(face.w * 0.6), h: r1(Math.min(30, face.h * 0.12)) });
    front.push({ t: "btn", x: r1(face.w / 2 - 5), y: r1(face.h * 0.3), w: 10, h: 10, n: "Ein/Aus" });
    front.push({ t: "gr", x: r1(face.w * 0.15), y: r1(face.h * 0.45), w: r1(face.w * 0.7), h: r1(face.h * 0.45) });
    const { items: fp } = portItems(rec.faces.front.ports);
    if (fp.length) front.push(...flow(fp, { x0: face.w * 0.15, y0: face.h * 0.36, x1: face.w * 0.85, y1: face.h * 0.44 }, { align: "center" }));
    front.push(text(face.w / 2, face.h - 4, rec.model, 2.8, "m", 0.5));
  } else if (rec.faces.front.arrange) {
    // Anschlüsse vorn mit belegter Lage (STARFACE Compact, Black Dwarf G5): Ein/Aus links, Anschlussfeld rechts davon.
    const fl = featureLights(rec.faces.front.features);
    let by = face.h * 0.5 - 3;
    for (const b of fl.buttons) {
      front.push({ t: "btn", x: 6, y: r1(by), w: 6, h: 6, n: b });
      by += 8;
    }
    fl.leds.forEach((n, i) => front.push({ t: "led", x: 8, y: r1(face.h * 0.2 + i * 5), w: 2.2, h: 2.2, n }));
    front.push(text(5, face.h - 3.5, rec.model, Math.min(3.4, face.h / 8), "s", 0.5));
    // Unten bleibt ein Band für das Typenschild mit dem Namen (in der Oberfläche höher als gezeichnet).
    const nameBand = Math.min(14, face.h * 0.32);
    // Übereinander liegende Buchsen mit so viel Abstand, dass sie auch in der Mindesthöhe der Oberfläche frei bleiben.
    front.push(...placeDeskArranged(rec, "front", { x0: 24, y0: 3, x1: face.w - 5, y1: face.h - nameBand }, { align: "center" }));
  } else {
    const fl = featureLights(rec.faces.front.features);
    const names = fl.leds.length ? fl.leds : ["Power", "Status", "LAN"];
    const pitch = Math.min(18, (face.w * 0.6) / Math.max(1, names.length + fl.buttons.length));
    const total = (names.length + fl.buttons.length) * pitch;
    const x0 = (face.w - total) / 2;
    const y = tall ? face.h * 0.2 : face.h * 0.38;
    front.push(...leds(names, x0, y, { pitch, size: 3, labels: face.h >= 30, cap: true }));
    fl.buttons.forEach((b, i) => {
      front.push({ t: "btn", x: r1(x0 + (names.length + i) * pitch), y: r1(y - 1), w: 4.5, h: 4.5, n: b });
      if (face.h >= 30) front.push({ ...text(x0 + (names.length + i) * pitch + 2.2, y + 7.2, b, 1.8, "m", 0), cap: 1 });
    });
    front.push(text(face.w / 2, face.h - 3, rec.model, Math.min(3.4, face.h / 8), "m", 0.5));
    const { items: fp } = portItems(rec.faces.front.ports);
    if (fp.length) front.push(...flow(fp, { x0: 4, y0: face.h * 0.55, x1: face.w - 4, y1: face.h - 8 }, { align: "center" }));
  }
  // Rückseite: Buchsen (in Reihenfolge der Recherche), seitliche Buchsen rechts abgesetzt
  const { items: rp, slots } = portItems(rec.faces.rear.ports);
  const { items: sp } = portItems(rec.faces.side && rec.faces.side.ports);
  const sideItems = sp.map((p) => ({ ...p, n: `${p.n} (seitlich)`, side: 1 }));
  const hasRows = rp.some((p) => p.row);
  const flowItems = [];
  if (hasRows) {
    const r1s = rp.filter((p) => p.row !== 2);
    const r2s = rp.filter((p) => p.row === 2);
    r1s.forEach((p) => flowItems.push(p));
    r2s.forEach((p, i) => flowItems.push({ ...p, brk: i === 0 }));
  } else {
    rp.forEach((p, i) => flowItems.push(p.s === "dc" && i > 0 && rp[i - 1].s === "dc" ? { ...p, gap: 8 } : p));
  }
  if (model.category === "nas") {
    // Lüfter oben, Buchsen darunter
    const fanH = Math.min(face.w - 12, face.h * 0.45);
    const nFans = face.w > 2 * fanH + 12 ? 2 : 1;
    for (let i = 0; i < nFans; i++) rear.push({ t: "gr", x: r1(face.w / 2 - (nFans * fanH + (nFans - 1) * 6) / 2 + i * (fanH + 6)), y: 8, w: r1(fanH), h: r1(fanH), r: 1 });
    slots.forEach((s) => flowItems.push({ ...s }));
    sideItems.forEach((p, i) => flowItems.push({ ...p, gap: i === 0 ? 10 : 3 }));
    rear.push(...flow(flowItems, { x0: 6, y0: 8 + fanH + 6, x1: face.w - 6, y1: face.h - 6 }, { align: "center" }));
  } else {
    slots.forEach((s) => flowItems.push({ ...s, gap: 5 }));
    sideItems.forEach((p, i) => flowItems.push({ ...p, gap: i === 0 ? 12 : 3 }));
    const labelRoom = !tall && face.h >= 40 ? 6 : 0;
    const region = { x0: 5, y0: 3, x1: face.w - 5, y1: face.h - 3 - labelRoom };
    const placed = placeDeskArranged(rec, "rear", region, { align: "center" }) || flow(flowItems, region, { align: v === "CyberPower" ? "center" : model.category === "switch" ? "end" : "start", rowGap: deskRowGap(flowItems) });
    rear.push(...placed);
    if (labelRoom) {
      // Dosen einer Ausgangsgruppe tragen keine eigene Zeile (die Gruppe steht einmal darüber).
      for (const p of placed) if (p.t === "p" && !p.g) rear.push(text(p.x + p.w / 2, p.y + p.h + 4, captionOf(p, placed), 1.9, "m", 1));
    }
    const firstSide = placed.find((p) => p.side);
    if (firstSide) rear.push(text(firstSide.x, Math.max(2.6, firstSide.y - 1), "seitlich", 1.9, "s", 1.5));
    // USV-Ausgangsgruppen benennen
    const seen = new Set();
    for (const p of placed) {
      if (p.t !== "p" || !p.g || seen.has(p.g)) continue;
      seen.add(p.g);
      rear.push(text(p.x, Math.max(2.6, p.y - 1), p.g === "surge" ? "nur Überspannung" : "Batterie + Überspannung", 2, "s", 2));
    }
  }
  for (const it of rear) delete it.side;
  return { front: { w: face.w, h: face.h, items: front }, rear: { w: face.w, h: face.h, items: rear } };
}

// Tischgerät mit Rack-Option im 19"-Schrank: Gerät mittig, beidseitig Montagewinkel — außen das Ohr mit den Löchern
// für die Schrankschiene, dazwischen die Blechfläche des Winkels (Lochbild und Sicke zeichnet racks-panel.js) bis
// zum Gerät. Rückseite: nur das Gerät (die Winkel liegen vorn).
function wrapDeskInRack(desk) {
  const face = { w: RACK_W, h: U_MM };
  const dx = (RACK_W - desk.front.w) / 2;
  const dy = (U_MM - desk.front.h) / 2;
  const shift = (items) => items.map((it) => ({ ...it, x: r1(it.x + dx), y: r1(it.y + dy) }));
  const scaleIfNeeded = (side) => {
    if (side.h <= U_MM + 0.01) return side;
    // Zu hoch für eine HE (kommt bei den Daten nicht vor) — gestaucht statt abgeschnitten.
    const k = U_MM / side.h;
    return { ...side, h: U_MM, items: side.items.map((it) => ({ ...it, y: r1(it.y * k), h: it.h != null ? r1(it.h * k) : it.h })) };
  };
  const f = scaleIfNeeded(desk.front);
  const r = scaleIfNeeded(desk.rear);
  const ear = (x) => ({ t: "ear", x: r1(x), y: 0, w: EAR_W, h: r1(U_MM) });
  const plate = (x0, x1) => (x1 - x0 > 2 ? [{ t: "ear", x: r1(x0), y: 0, w: r1(x1 - x0), h: r1(U_MM), b: 1 }] : []);
  return {
    front: {
      w: face.w, h: r1(face.h),
      items: [ear(0), ear(RACK_W - EAR_W), ...plate(EAR_W, dx), ...plate(dx + f.w, RACK_W - EAR_W), ...shift(f.items)],
    },
    rear: { w: face.w, h: r1(face.h), items: shift(r.items) },
  };
  void dy;
}

// --- Ausgabe -----------------------------------------------------------------------------------------
function render(models) {
  const json = JSON.stringify(models);
  return `// racks-vendors.js — Herstellermodelle für die Schrank-Bibliothek, ERZEUGT von
// scripts/build-racks-vendors.js aus der Gerätedaten-Recherche (Stand 2026-12-20). Nicht von Hand ändern.
//
// Je Modell: Hersteller und Modell als Text, Maße (mm), Leistung, Montage (rack | desk | both), Beleg der
// Anschluss-Lage (lage: handbuch | foto | baureihe | schematisch) mit Quelle, und je Seite eine Frontplatte in mm
// (panel = im 19"-Schrank, desk = als Tischgerät auf dem Fachboden). Bauteile einer Platte (Ursprung oben
// links, mm): t = p (Buchse: k Art, s Bauform, n Name, sh Kurzname, poe, g Ausgangsgruppe), bay, gr (Gitter,
// r = rund), lcd, led, btn, slot, ear (b = Montagewinkel), body, tx (Text: v, s Größe, a Ausrichtung s|m|e).
// src = Portzahlen je Art laut Recherche (Datenprüfung im Test). Keine Logos, keine fremden Grafiken.
"use strict";
(function (root) {
  const VENDOR_MODELS = ${json};
  if (typeof module !== "undefined" && module.exports) module.exports = { VENDOR_MODELS };
  else root.dokuRackVendors = { VENDOR_MODELS };
})(typeof window !== "undefined" ? window : globalThis);
`;
}

function main() {
  const args = process.argv.slice(2);
  const src = args.find((a) => !a.startsWith("--"));
  if (!src) {
    console.error("Aufruf: node scripts/build-racks-vendors.js <modelle.json> [--check]");
    process.exit(2);
  }
  const recs = JSON.parse(fs.readFileSync(src, "utf8"));
  const models = recs.map(build).sort((a, b) => a.vendor.localeCompare(b.vendor, "de") || a.name.localeCompare(b.name, "de", { numeric: true }));
  const ids = new Set();
  for (const m of models) {
    if (ids.has(m.id)) throw new Error(`Doppelte Kennung ${m.id}`);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(m.id)) throw new Error(`Ungültige Kennung ${m.id}`);
    ids.add(m.id);
  }
  const out = path.join(__dirname, "..", "public", "racks-vendors.js");
  const text = render(models);
  if (args.includes("--check")) {
    const same = fs.existsSync(out) && fs.readFileSync(out, "utf8") === text;
    console.log(same ? "racks-vendors.js ist aktuell" : "racks-vendors.js weicht ab");
    process.exit(same ? 0 : 1);
  }
  fs.writeFileSync(out, text);
  console.log(`${models.length} Modelle → ${path.relative(process.cwd(), out)} (${(text.length / 1024).toFixed(0)} KB)`);
}

if (require.main === module) main();
module.exports = { build, flow, expandNames, shortName, fitTexts, textBox, keyBoxMin, portBoxMin, boxesOverlap, MIN_PORT_H_DESK_MM, charW, HARD_TYPES, MIN_TEXT_MM, uniqueNames };
