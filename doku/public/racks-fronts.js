// racks-fronts.js — eigene Gerätefronten für alles ohne Herstellerzeichnung, und Anschlüsse immer vorn (2026-12-23).
//
// Ein Modul für Browser UND Node, ohne DOM. Bis hierher waren allgemeine Geräte leere graue Blenden oder Reihen weißer
// Kästchen, während daneben ein fein gezeichneter Switch saß. Jetzt entsteht für jedes 19"-Gerät eine Platte in Millimetern,
// im selben Format wie bei den Herstellermodellen (racks-vendors.js) — 2D, 3D und Raum zeichnen sie mit racks-panel.js.
//
//   build({ look, heightU, widthMm, slots })  Platte und Portplätze eines Geräts ohne Herstellerzeichnung
//   portsInFront(m, panel)                    Platte eines Herstellermodells, dessen Netzwerkanschlüsse hinten sitzen: dieselbe
//                                             Zeichnung mit den Anschlüssen auf der Vorderseite
//
// Zweck ist die Verwaltung, nicht das Foto: Wo steckt was, und welche Nummer hat der Anschluss. Deshalb steht die Nummer groß in
// der Buchse, und niemand muss für den Netzwerkstecker einer Firewall auf die Rückseite wechseln. Strom bleibt hinten.
"use strict";

(function (root) {
  const U_MM = 44.45;
  const EAR = 16; // Montagewinkel links und rechts
  const EDGE = 24; // erste nutzbare Stelle neben dem Winkel
  const JACK = { w: 15, h: 17.5 };
  const CAGE = { w: 15.5, h: 12.5 };
  const STEP = 16.6; // Abstand der Anschlüsse in einer eigenen Reihe
  const ROW_GAP = 3.6; // Luft zwischen zwei Reihen: Platz für Hervorhebung und Kabelende
  const DATA = ["rj45", "sfp"];

  const r2 = (n) => Math.round(n * 100) / 100;
  const r4 = (n) => Math.round(n * 10000) / 10000;

  // Aussehen je Art eines Bibliotheksmodells bzw. je Gerätetyp. Fachböden haben keine Front.
  const LOOK_OF_CATEGORY = {
    switch: "switch", firewall: "appliance", router: "appliance", telefonie: "appliance", server: "server", nas: "nas", usv: "usv",
    pdu: "pdu", patchpanel: "patch", kabelfuehrung: "guide", blindblende: "blank",
  };
  const LOOK_OF_TYPE = { switch: "switch", firewall: "appliance", router: "appliance", server: "server", ups: "usv", patchpanel: "patch", other: "other" };
  function lookFor(m, type) {
    return m ? LOOK_OF_CATEGORY[m.category] || null : LOOK_OF_TYPE[type] || "other";
  }

  // --- Bausteine ---------------------------------------------------------------------------------------------------------

  // Grundplatte: Blech über die ganze Breite, Winkel mit Schrauben, darunter die Kante zum Gehäuse.
  function plate(w, h) {
    const items = [{ t: "body", x: 0, y: 0.3, w, h: r2(h - 0.6), r: 1.5, own: 1 }];
    for (const x of [EAR, w - EAR]) items.push({ t: "ln", x: r2(x - 0.3), y: 1, w: 0.6, h: r2(h - 2) });
    for (const x of [EAR / 2, w - EAR / 2]) for (const y of [8, h - 8]) items.push({ t: "scr", x: r2(x), y: r2(y), r: 3 });
    return items;
  }

  function socket(s, x, y, w, h) {
    const rj = s.kind === "rj45";
    return {
      t: "p", k: s.kind, s: s.shape, n: s.name || "", sh: s.short || "", x: r2(x - w / 2), y: r2(y - h / 2), w, h,
      ...(DATA.includes(s.kind) ? { o: rj ? "u" : "c", fr: 1 } : {}),
    };
  }

  // Einschübe in einem Rechteck: rows × cols, senkrechte Griffe bei hohen, waagerechte bei flachen Schächten.
  function bays(x0, x1, y0, y1, rows, cols) {
    const out = [];
    const w = (x1 - x0) / cols;
    const h = (y1 - y0) / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) out.push({ t: "bay", own: 1, x: r2(x0 + c * w), y: r2(y0 + r * h), w: r2(w - 2.4), h: r2(h - 2.4), ...(h > w ? { v: 1 } : {}) });
    }
    return out;
  }

  // Lüftungsschlitze, senkrecht.
  const slits = (x0, x1, y0, y1) => (x1 - x0 < 20 ? [] : [{ t: "sl", x: r2(x0), y: r2(y0), w: r2(x1 - x0), h: r2(y1 - y0) }]);

  // Datenanschlüsse in einer eigenen Reihe am rechten Rand (Server, NAS, USV): die Einschübe bleiben links. Mehr als acht
  // brauchen zwei Reihen; sehr viele rücken zusammen, damit links Platz bleibt. Rückgabe: Plätze und die linke Kante des Blocks.
  const ROW_MAX = 0.72; // höchstens dieser Anteil der Breite gehört den Anschlüssen
  function portRow(slots, w, h) {
    const rows = slots.length > 8 ? 2 : 1;
    const cols = Math.ceil(slots.length / rows);
    const step = Math.min(STEP, (w * ROW_MAX) / Math.max(1, cols));
    const pw = Math.min(JACK.w, step - 1.2);
    const x0 = w - EAR - 7 - cols * step;
    const ph = rows > 1 ? 14.5 : JACK.h;
    const yc = h > U_MM * 1.5 ? h - 8 - (rows * (ph + ROW_GAP)) / 2 : h / 2;
    const spots = slots.map((s, i) => ({
      s, x: x0 + step * (Math.floor(i / rows) + 0.5), y: yc + (rows > 1 ? (i % rows ? 0.5 : -0.5) * (ph + ROW_GAP) : 0),
      w: s.kind === "sfp" ? Math.min(CAGE.w, step - 1) : pw, h: s.kind === "sfp" ? CAGE.h : ph,
    }));
    return { spots, x0: slots.length ? x0 : w - EAR - 8 };
  }

  // --- Aussehen je Art -----------------------------------------------------------------------------------------------------
  // Jede Funktion bekommt { w, h, u, data, items } und legt ihre Teile in items; Rückgabe: Plätze der Datenanschlüsse, wenn die
  // Art sie selbst setzt (sonst bleiben sie, wo das Raster sie hat).
  const LOOKS = {
    server({ w, h, u, data, items }) {
      const row = portRow(data, w, h);
      const x1 = row.x0 - 8;
      if (u === 1) items.push(...bays(EDGE, x1, 9, h - 7, 1, 4));
      else items.push(...bays(EDGE, x1, 9, h - 7, Math.max(1, Math.round(u / 2)), 8));
      return row.spots;
    },
    nas({ w, h, u, data, items }) {
      const row = portRow(data, w, h);
      items.push(...bays(EDGE, row.x0 - 8, 9, h - 7, u === 1 ? 1 : Math.round(u * 1.5), 4));
      return row.spots;
    },
    usv({ w, h, data, items }) {
      const row = portRow(data, w, h);
      const lh = Math.min(38, h - 18);
      items.push(...slits(EDGE + 4, 178, 10, h - 10));
      items.push({ t: "lcd", own: 1, x: 200, y: r2((h - lh) / 2), w: 96, h: r2(lh) }, { t: "btn", x: 314, y: r2(h / 2 - 5), w: 10, h: 10 });
      return row.spots;
    },
    pdu({ w, h, items }) {
      items.push({ t: "rk", x: r2(w - EAR - 21), y: r2(h / 2 - 10), w: 13, h: 20 });
    },
    guide({ w, h, u, items }) {
      if (u > 1) return void items.push({ t: "brush", x: EDGE, y: r2(h * 0.24), w: r2(w - 2 * EDGE), h: r2(h * 0.52) });
      for (let i = 0; i < 5; i++) items.push({ t: "ring", x: r2(52 + i * 88), y: 8, w: 27, h: r2(h - 16) });
    },
    appliance({ w, h, data, items }) {
      const right = Math.max(EDGE, ...data.map((s) => s.x * w + 14));
      items.push(...slits(Math.max(right + 24, w * 0.7), w - EAR - 10, 11, h - 11));
    },
    other(o) {
      LOOKS.appliance(o);
    },
    // Beschriftungsstreifen unter jeder Buchse. Nur bei einer Reihe je HE ist dafür Platz.
    patch({ w, h, data, items }) {
      const oneRow = new Set(data.map((s) => s.y)).size === 1;
      if (!oneRow || h > U_MM * 1.5) return undefined;
      const spots = data.map((s) => ({ s, x: s.x * w, y: 19.5, w: Math.min(JACK.w, s.w * w), h: JACK.h }));
      for (const p of spots) items.push({ t: "lab", x: r2(p.x - p.w / 2), y: 32, w: p.w, h: 6.6 });
      return spots;
    },
  };

  // Platte eines Geräts ohne Herstellerzeichnung. slots: Plätze je Art aus der Bibliothek (Anteile der Fläche, face front/rear).
  // Rückgabe { panel: { front, rear }, slots } — slots mit den endgültigen Plätzen, in unveränderter Reihenfolge.
  function build({ look, heightU, widthMm, slots }) {
    const w = widthMm;
    const u = Math.max(1, heightU || 1);
    const h = r2(u * U_MM);
    const all = Object.entries(slots).flatMap(([key, list]) => list.map((s) => ({ ...s, kind: DATA.includes(key) || key === "power" ? key : s.extraKind || "extra", slot: s })));
    const data = all.filter((s) => DATA.includes(s.kind));
    const front = plate(w, h);
    const rear = plate(w, h);
    const own = LOOKS[look] ? LOOKS[look]({ w, h, u, data, items: front }) : undefined;
    const spotOf = new Map((own || []).map((p) => [p.s, p]));
    const moved = new Map();
    for (const s of all) {
      const isData = DATA.includes(s.kind);
      const p = spotOf.get(s) || {
        x: s.x * w, y: s.y * h, w: s.w * w,
        // Ohne eigenen Platz: Buchse so hoch, wie es die Reihen darunter und darüber zulassen.
        h: isData && (s.rows || 1) === 1 ? Math.min(JACK.h, h - 10) : s.h * h,
      };
      const face = isData ? "front" : s.face;
      (face === "front" ? front : rear).push(socket(s, p.x, p.y, r2(p.w), r2(p.h)));
      moved.set(s.slot, { ...s.slot, face, x: r4(p.x / w), y: r4(p.y / h), w: r4(p.w / w), h: r4(p.h / h), orient: s.kind === "rj45" ? "u" : s.kind === "sfp" ? "c" : "" });
    }
    const out = {};
    for (const [key, list] of Object.entries(slots)) out[key] = list.map((s) => moved.get(s));
    return { panel: { front: { w, h, items: front }, rear: { w, h, items: rear } }, slots: out };
  }

  // --- Herstellermodelle: Anschlüsse nach vorn -------------------------------------------------------------------------------

  const isData = (it) => it.t === "p" && DATA.includes(it.k);

  // Jeder Anschluss merkt sich seine Stelle in der Vorlage (vorn vor hinten, in Listenfolge): danach sind die Ports der Geräte nummeriert und
  // benannt (racks-library.js panelPorts). Ohne sie hieße beim Tauschen der Seiten die HDMI-Buchse „USB 1“.
  function numbered(panel) {
    let ix = 0;
    const mark = (f) => ({ ...panel[f], items: panel[f].items.map((it) => (it.t === "p" ? { ...it, ix: ++ix } : it)) });
    return { front: mark("front"), rear: mark("rear") };
  }

  // Firewall und Router haben vorn nur Lämpchen: dort zeigt der Schrank die Anschlussseite, die Vorderseite wandert nach hinten.
  // Winkel und Bleche gehören zum Schrank und bleiben vorn.
  function turned(panel) {
    const mount = panel.front.items.filter((it) => it.t === "ear" || it.t === "blank");
    return {
      front: { ...panel.front, items: [...mount, ...panel.rear.items] },
      rear: { ...panel.rear, items: panel.front.items.filter((it) => !mount.includes(it)) },
    };
  }

  // Alle anderen (NAS, USV) behalten ihre Front: sie rückt ein Stück zusammen und macht Platz für einen schmalen Anschlussblock,
  // bei breiten Geräten rechts, bei schmalen Tischgeräten unten. Hinten verschwinden die Buchsen samt Aufschrift.
  function withPortStrip(panel) {
    const F = panel.front;
    const moving = panel.rear.items.filter(isData);
    const names = new Set(moving.map((it) => it.n));
    const wide = F.w > 1.6 * F.h;
    const ears = F.items.filter((it) => it.t === "ear");
    const x0 = ears.length ? Math.max(...ears.filter((e) => e.x < F.w / 2).map((e) => e.x + e.w)) : 0;
    const x1 = ears.length ? Math.min(...ears.filter((e) => e.x > F.w / 2).map((e) => e.x)) : F.w;
    const step = Math.min(STEP, (x1 - x0 - 4) / moving.length);
    const block = wide ? moving.length * step + 6 : JACK.h + 6;
    // Maßstab der zusammengerückten Front; Schrift und Lämpchen behalten ihre Größe.
    const k = wide ? (x1 - x0 - block) / (x1 - x0) : (F.h - block) / F.h;
    const squeeze = (it) => {
      if (ears.includes(it)) return it;
      if (wide) return { ...it, x: r2(x0 + (it.x - x0) * k), ...(it.w !== undefined && !["led", "btn"].includes(it.t) ? { w: r2(it.w * k) } : {}) };
      return { ...it, y: r2(it.y * k), ...(it.h !== undefined && !["led", "btn"].includes(it.t) ? { h: r2(it.h * k) } : {}) };
    };
    // Der Block schließt an das Gehäuse an, auch wenn es nicht bis an die Winkel reicht.
    const items = F.items.map(squeeze);
    const bodyEnd = Math.max(0, ...items.filter((it) => it.t === "body").map((it) => (wide ? it.x + it.w : it.y + it.h)));
    const start = Math.min((wide ? x1 : F.h) - block, bodyEnd || Infinity);
    const box = wide ? { x: start, y: 0.3, w: x1 - start, h: F.h - 0.6 } : { x: 0, y: start, w: F.w, h: F.h - start };
    const at = (i) => ({
      x: box.x + box.w / 2 + step * (i - (moving.length - 1) / 2),
      y: wide ? (F.h > U_MM * 1.5 ? F.h - 8 - JACK.h / 2 : F.h / 2) : box.y + box.h / 2,
    });
    const ports = moving.map((it, i) => {
      const { x, y } = at(i);
      const w = Math.min(it.k === "sfp" ? CAGE.w : JACK.w, step - 1);
      const h = it.k === "sfp" ? CAGE.h : JACK.h;
      return { ...it, x: r2(x - w / 2), y: r2(y - h / 2), w: r2(w), h, o: it.k === "sfp" ? "c" : "u", fr: 1 };
    });
    return {
      front: { ...F, items: [...items, { t: "blk", own: 1, x: r2(box.x), y: r2(box.y), w: r2(box.w), h: r2(box.h) }, ...ports] },
      rear: { ...panel.rear, items: panel.rear.items.filter((it) => !isData(it) && !(it.t === "tx" && names.has(it.v))) },
    };
  }

  const cache = new WeakMap();
  // Platte eines Herstellermodells für die Anzeige. Sitzen die Netzwerkanschlüsse schon vorn (oder gibt es keine), bleibt sie,
  // wie sie ist. Der Speicher hält das Ergebnis je Platte: die Ansicht fragt bei jedem Zeichnen danach.
  function portsInFront(m, panel) {
    if (!panel || !panel.rear.items.some(isData) || panel.front.items.some(isData)) return panel;
    if (!cache.has(panel)) cache.set(panel, (["firewall", "router"].includes(m.category) ? turned : withPortStrip)(numbered(panel)));
    return cache.get(panel);
  }

  const api = { lookFor, build, portsInFront, LOOK_OF_CATEGORY, LOOK_OF_TYPE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackFronts = api;
})(typeof window !== "undefined" ? window : globalThis);
