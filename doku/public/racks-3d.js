// racks-3d.js — 3D-Ansicht des Schranks (Schrank Stufe 3, 2026-12-19).
//
// ES-Modul, nur von racks-3d-ui.js per dynamischem import() geladen, wenn jemand die 3D-Ansicht öffnet.
// three.js liegt selbst ausgeliefert unter vendor/three/ (relativer Pfad, CSP `script-src 'self'`).
// Alles Rechnerische (Maße, Quader, Port-Punkte, Kabelwege, Kameraposen, Texturbeschreibung) steht in
// racks-3d-layout.js (window.dokuRack3dLayout, reine Funktionen mit Tests); diese Datei setzt daraus
// nur noch eine Szene zusammen.
//
// Regeln:
//   - Farben zur Laufzeit aus den CSS-Variablen (readPalette), bei Theme-Wechsel (Ereignis stack:theme)
//     neu aufbauen; die hex-Werte in DEFAULT_PALETTE gelten nur, wenn eine Variable fehlt.
//   - Gerendert wird nur auf Anforderung (requestRender, höchstens ein Bild je Anforderung), nie in
//     einer Dauerschleife; keine Kamerafahrten (prefers-reduced-motion braucht keine Sonderbehandlung).
//   - dispose() gibt Geometrien, Materialien, Texturen, Renderer, Steuerung, Beobachter und Zuhörer frei.
import * as THREE from "./vendor/three/three.module.min.js?v=__BUILD__";

export const THREE_VERSION = THREE.REVISION;

function layout() {
  const lay = globalThis.dokuRack3dLayout;
  if (!lay) throw new Error("racks-3d-layout.js ist nicht geladen");
  return lay;
}

// ------------------------------------------------------------------ Farben

// Rückfallwerte, falls eine CSS-Variable fehlt (Szenenfarben dürfen als Hex hier stehen).
export const DEFAULT_PALETTE = {
  card: "#fcfdfd",
  body: "#e9edf0",
  ground: "#dce2e8",
  text: "#171b20",
  muted: "#586573",
  border: "#dce2e8",
  borderStrong: "#9aa5b0",
  accent: "#1f4e79",
  types: { switch: "#2f8f5b", patchpanel: "#6b7280", firewall: "#c2410c", router: "#7c3aed", server: "#0891b2", ups: "#b45309", other: "#6b7280" },
  purposes: {
    daten: "#1f4e79",
    management: "#2f8f5b",
    uplink: "#7c3aed",
    ha: "#b45309",
    storage: "#0891b2",
    strom_a: "#b42332",
    strom_b: "#c2410c",
    sonstiges: "#6b7280",
  },
  // Herstellerplatten (racks-panel.js, Marken --pn-* in styles.css)
  pn: { bodyDark: "#3a4048", bodyLight: "#f4f5f6", ear: "#b8bec5", sock: "#6b7480", hole: "#16191d", bay: "#5b636d", lcd: "#2f5566", led: "#2f8f5b", inkDark: "#f4f5f6", inkLight: "#171b20", brand: "#bb5a0b" },
};
const PN_TOKENS = { bodyDark: "--pn-body-dark", bodyLight: "--pn-body-light", ear: "--pn-ear", sock: "--pn-sock", hole: "--pn-hole", bay: "--pn-bay", lcd: "--pn-lcd", led: "--pn-led", inkDark: "--pn-ink-dark", inkLight: "--pn-ink-light", brand: "--pn-brand" };

const TOKENS = { card: "--card", body: "--surface-subtle", ground: "--border", text: "--text", muted: "--muted", border: "--border", borderStrong: "--border-strong", accent: "--accent" };

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

// „rgb(1, 2, 3)", „rgb(1 2 3 / 50%)", „rgba(...)", „color(srgb 0.1 0.2 0.3)", „#abc", „#aabbcc" → „#rrggbb" oder null.
export function parseCssColor(value) {
  const s = String(value || "").trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return `#${[...m[1]].map((c) => c + c).join("")}`;
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m) return `#${m[1]}`;
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s);
  if (m) return `#${hex2(+m[1])}${hex2(+m[2])}${hex2(+m[3])}`;
  m = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(s);
  if (m) return `#${hex2(+m[1] * 255)}${hex2(+m[2] * 255)}${hex2(+m[3] * 255)}`;
  return null;
}

// Liest die Palette aus den CSS-Variablen des Dokuments. Der Browser löst var(), color-mix() usw. selbst
// auf: eine unsichtbare Probe bekommt eine Farbe über die Variable, gelesen wird die berechnete Farbe.
export function readPalette(host) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const root = doc.documentElement;
  const cs = win.getComputedStyle(root);
  const probe = doc.createElement("span");
  probe.hidden = true;
  host.appendChild(probe);
  let canvasCtx = null;
  const viaCanvas = (css) => {
    canvasCtx = canvasCtx || doc.createElement("canvas").getContext("2d", { willReadFrequently: true });
    canvasCtx.clearRect(0, 0, 1, 1);
    canvasCtx.fillStyle = "#010203";
    canvasCtx.fillStyle = css;
    if (canvasCtx.fillStyle === "#010203") return null;
    canvasCtx.fillRect(0, 0, 1, 1);
    const d = canvasCtx.getImageData(0, 0, 1, 1).data;
    return `#${hex2(d[0])}${hex2(d[1])}${hex2(d[2])}`;
  };
  const color = (name, fallback) => {
    if (!cs.getPropertyValue(name).trim()) return fallback;
    probe.style.color = "";
    probe.style.color = `var(${name})`;
    const computed = win.getComputedStyle(probe).color;
    return parseCssColor(computed) || viaCanvas(computed) || fallback;
  };
  try {
    const pal = { types: {}, purposes: {}, pn: {} };
    for (const [key, name] of Object.entries(PN_TOKENS)) pal.pn[key] = color(name, DEFAULT_PALETTE.pn[key]);
    for (const [key, name] of Object.entries(TOKENS)) pal[key] = color(name, DEFAULT_PALETTE[key]);
    for (const t of Object.keys(DEFAULT_PALETTE.types)) pal.types[t] = color(`--type-${t}`, DEFAULT_PALETTE.types[t]);
    for (const p of Object.keys(DEFAULT_PALETTE.purposes)) pal.purposes[p] = color(`--cable-${p.replace(/_/g, "-")}`, DEFAULT_PALETTE.purposes[p]);
    return pal;
  } finally {
    probe.remove();
  }
}

// ------------------------------------------------------------------ Texturen (nur im Browser)

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

function fitText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

// Eine Buchse: frei = Umriss mit dunkler Mulde, belegt = gefüllt in der Zweckfarbe mit Stecker und Punkt
// (der Zustand hängt nie nur an der Farbe).
function drawSocket(ctx, p, tones, palette) {
  const color = p.purpose ? palette.purposes[p.purpose] || palette.accent : null;
  const lw = Math.max(1.5, Math.min(p.w, p.h) * 0.09);
  ctx.lineWidth = lw;
  ctx.strokeStyle = tones.socket;
  ctx.fillStyle = tones.hole;
  const x = p.x;
  const y = p.y;
  if (p.kind === "power") {
    roundRectPath(ctx, x, y, p.w, p.h, Math.min(p.w, p.h) * 0.3);
    ctx.fill();
    ctx.stroke();
    if (!color) {
      // drei Kontakte: Buchse sichtbar leer
      ctx.fillStyle = tones.socket;
      for (const dx of [0.3, 0.5, 0.7]) {
        ctx.beginPath();
        ctx.arc(x + p.w * dx, y + p.h * 0.5, Math.max(1.5, p.h * 0.08), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.fillRect(x, y, p.w, p.h);
    ctx.strokeRect(x, y, p.w, p.h);
    if (!color) {
      // Raste (RJ45) bzw. Käfig (SFP): freie Buchse hohl, erkennbar am Umriss
      ctx.strokeStyle = tones.edge;
      ctx.lineWidth = Math.max(1, lw * 0.7);
      if (p.kind === "sfp") {
        ctx.strokeRect(x + p.w * 0.16, y + p.h * 0.3, p.w * 0.68, p.h * 0.4);
      } else {
        ctx.beginPath();
        ctx.moveTo(x + p.w * 0.3, y + p.h * 0.08);
        ctx.lineTo(x + p.w * 0.3, y + p.h * 0.3);
        ctx.lineTo(x + p.w * 0.7, y + p.h * 0.3);
        ctx.lineTo(x + p.w * 0.7, y + p.h * 0.08);
        ctx.stroke();
      }
    }
  }
  if (color) {
    const ix = x + p.w * 0.14;
    const iy = y + p.h * 0.14;
    const iw = p.w * 0.72;
    const ih = p.h * 0.72;
    ctx.fillStyle = color;
    if (p.kind === "power") roundRectPath(ctx, ix, iy, iw, ih, Math.min(iw, ih) * 0.3);
    else {
      ctx.beginPath();
      ctx.rect(ix, iy, iw, ih);
    }
    ctx.fill();
    ctx.strokeStyle = tones.ink;
    ctx.lineWidth = Math.max(1, lw * 0.6);
    ctx.globalAlpha = 0.85;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = tones.ink;
    ctx.beginPath();
    ctx.arc(x + p.w / 2, y + p.h / 2, Math.max(1.6, Math.min(p.w, p.h) * 0.13), 0, Math.PI * 2);
    ctx.fill();
  }
}

// Zeichnet Flächen-, Rahmen- und Markierungs-Texturen auf Canvas. Jede Textur wird von der Szene über `track` frei gegeben.
export function createCanvasTextures(doc, palette, maxAnisotropy) {
  const Lay = layout();
  const make = (width, height, draw) => {
    const canvas = doc.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    draw(ctx);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, maxAnisotropy || 1);
    return tex;
  };
  return {
    // Frontblende (oder Rückfläche) eines Geräts: dunkle Blende, Buchsen, Name.
    face(spec, tones, typeColor) {
      return make(spec.width, spec.height, (ctx) => {
        const { width: w, height: h } = spec;
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, Lay.mixHex(tones.front, "#ffffff", spec.mounted ? 0.1 : 0.04));
        grad.addColorStop(1, tones.front);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        // Herstellermodell: dieselbe Zeichnung wie in 2D (racks-panel.js), auf die Fläche gestreckt.
        const P = typeof window !== "undefined" ? window.dokuRackPanel : null;
        if (spec.panel && P) {
          const pn = palette.pn || DEFAULT_PALETTE.pn;
          const light = spec.tone === "light";
          P.drawCanvas(ctx, spec.panel, { x: 0, y: 0, w, h }, {
            body: light ? pn.bodyLight : pn.bodyDark, ear: pn.ear, socket: pn.sock, hole: pn.hole, grille: pn.sock,
            bay: pn.bay, lcd: pn.lcd, led: pn.led, ink: light ? pn.inkLight : pn.inkDark,
            // Umriss-Buchsen (Instant On): Blockfläche zwischen Gehäuse und Buchsenton, Buchse dunkel.
            blk: Lay.mixHex(light ? pn.bodyLight : pn.bodyDark, pn.sock, 0.45), cage: pn.sock, jack: pn.hole, brand: pn.brand,
          });
        }
        if (spec.mounted) {
          ctx.fillStyle = typeColor;
          ctx.fillRect(0, 0, Math.max(6, Math.round(h * 0.05)), h);
        }
        // Mit Platte sind die Buchsen schon gezeichnet; belegte bekommen trotzdem die Farbe ihres Zwecks.
        for (const p of spec.ports) if (!spec.panel || p.purpose) drawSocket(ctx, p, tones, palette);
        const lb = spec.label;
        // Helles Gehäuse (FRITZ!Box, STARFACE Compact): Schrift und Unterlage nach der Gehäuseart der Platte, nicht nach
        // der Gerätefarbe — sonst steht weiße Schrift auf weißem Gehäuse.
        const pnl = spec.panel && spec.tone === "light" ? palette.pn || DEFAULT_PALETTE.pn : null;
        const inkBase = pnl ? pnl.inkLight : tones.ink;
        const plateBase = pnl ? pnl.bodyLight : tones.front;
        let font = lb.fontPx;
        ctx.textBaseline = "middle";
        ctx.font = `600 ${font}px ${FONT}`;
        while (font > (lb.minFontPx || 12) && ctx.measureText(lb.text).width > lb.maxWidth) {
          font -= 2;
          ctx.font = `600 ${font}px ${FONT}`;
        }
        // Text nie abgeschnitten, sondern mit „…“ gekürzt
        const text = fitText(ctx, lb.text, lb.maxWidth);
        const tw = ctx.measureText(text).width;
        if (lb.overlay) {
          ctx.fillStyle = plateBase;
          ctx.globalAlpha = 0.82;
          roundRectPath(ctx, lb.x - 6, lb.y - font * 0.7, tw + 12, font * 1.4, font * 0.3);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = spec.mounted ? inkBase : Lay.mixHex(inkBase, plateBase, 0.35);
        ctx.fillText(text, lb.x, lb.y);
        ctx.lineWidth = 2;
        ctx.strokeStyle = tones.edge;
        ctx.strokeRect(1, 1, w - 2, h - 2);
      });
    },
    // Oberseite (Ansicht „Oben"): Name auf der Gehäusefarbe.
    top(spec, tones) {
      return make(spec.width, spec.height, (ctx) => {
        ctx.fillStyle = tones.chassis;
        ctx.fillRect(0, 0, spec.width, spec.height);
        const ink = Lay.contrast(Lay.INK_LIGHT, tones.chassis) >= Lay.contrast(Lay.INK_DARK, tones.chassis) ? Lay.INK_LIGHT : Lay.INK_DARK;
        let font = spec.fontPx;
        ctx.font = `600 ${font}px ${FONT}`;
        while (font > 12 && ctx.measureText(spec.text).width > spec.width - 24) {
          font -= 2;
          ctx.font = `600 ${font}px ${FONT}`;
        }
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = ink;
        ctx.fillText(fitText(ctx, spec.text, spec.width - 24), spec.width / 2, spec.height / 2);
      });
    },
    // HE-Zahlen neben der Schiene: 2 Bildpunkte je mm, HE 1 oben.
    scale(heightU) {
      const px = 89;
      const w = 72;
      return make(w, heightU * px, (ctx) => {
        ctx.fillStyle = palette.card;
        ctx.fillRect(0, 0, w, heightU * px);
        ctx.strokeStyle = palette.muted;
        ctx.fillStyle = palette.text;
        ctx.lineWidth = 2;
        ctx.font = `700 40px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let u = 1; u <= heightU; u++) {
          const y = (u - 1) * px;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
          ctx.fillText(String(u), w / 2, y + px / 2 + 2);
        }
      });
    },
    // Lochraster der Schiene: je HE drei Löcher (EIA 310: 6,35 / 22,2 / 38,1 mm von der Unterkante der HE).
    rail(heightU) {
      const px = 89;
      const w = 28;
      return make(w, heightU * px, (ctx) => {
        ctx.fillStyle = palette.borderStrong;
        ctx.fillRect(0, 0, w, heightU * px);
        ctx.fillStyle = Lay.mixHex(palette.borderStrong, Lay.BLACK, 0.7);
        for (let u = 0; u < heightU; u++) {
          const bottom = (u + 1) * px;
          for (const mm of [6.35, 22.2, 38.1]) {
            const y = bottom - mm * 2;
            roundRectPath(ctx, w / 2 - 6, y - 7, 12, 14, 3);
            ctx.fill();
          }
        }
      });
    },
    // Marke eines Kabelzwecks: Kurzzeichen auf farbigem Grund.
    marker(mark, hex) {
      return make(64, 64, (ctx) => {
        ctx.fillStyle = hex;
        roundRectPath(ctx, 2, 2, 60, 60, 12);
        ctx.fill();
        const ink = Lay.contrast(Lay.INK_LIGHT, hex) >= Lay.contrast(Lay.INK_DARK, hex) ? Lay.INK_LIGHT : Lay.INK_DARK;
        ctx.strokeStyle = ink;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = ink;
        ctx.font = `700 ${mark.length > 1 ? 30 : 38}px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(mark, 32, 34);
      });
    },
  };
}

// ------------------------------------------------------------------ Szenengraph

function geometryFromMesh(m) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(m.normals, 3));
  if (m.uvs) g.setAttribute("uv", new THREE.Float32BufferAttribute(m.uvs, 2));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  if (m.groups) m.groups.forEach((gr) => g.addGroup(gr.start, gr.count, gr.materialIndex));
  return g;
}

// model = { scene: buildScene(...), devices, connections }. `textures` = createCanvasTextures(...) oder null
// (dann einfarbige Flächen). Rückgabe siehe Ende der Funktion.
// opts.floor === false: ohne eigene Bodenplatte (die Raumansicht legt einen gemeinsamen Boden unter alle Schränke).
export function buildSceneGraph(model, palette, textures, opts = {}) {
  const Lay = layout();
  const S = Lay.MM_TO_SCENE;
  const { scene, devices } = model;
  const { frame } = scene;
  const dark = Lay.luminance(palette.body) < 0.2;
  const geometries = [];
  const materials = [];
  const textureList = [];
  const trackG = (g) => (geometries.push(g), g);
  const trackM = (m) => (materials.push(m), m);
  const trackT = (t) => (t ? (textureList.push(t), t) : t);
  const C = (hex) => new THREE.Color(hex);

  const root = new THREE.Group();
  root.scale.setScalar(S);
  const lambert = (hex, extra) => trackM(new THREE.MeshLambertMaterial({ color: C(hex), ...(extra || {}) }));
  const basic = (hex, extra) => trackM(new THREE.MeshBasicMaterial({ color: C(hex), ...(extra || {}) }));
  const add = (obj) => (root.add(obj), obj);
  const boxMesh = (w, h, d, mat, x, y, z) => {
    const m = new THREE.Mesh(trackG(new THREE.BoxGeometry(w, h, d)), mat);
    m.position.set(x, y, z);
    return add(m);
  };

  // --- Schrank: schlanke Pfosten, Schienen mit Lochraster, Boden, Sockelplatte, HE-Zahlen
  const steel = lambert(Lay.mixHex(palette.borderStrong, palette.body, dark ? 0.1 : 0.2));
  const hx = frame.widthMm / 2;
  const hz = frame.depthMm / 2;
  const mid = frame.heightMm / 2;
  const POST = 16;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) boxMesh(POST, frame.heightMm, POST, steel, sx * (hx - POST / 2), mid, sz * (hz - POST / 2));
  const innerH = frame.heightU * frame.unitMm;
  const innerY = frame.frameMm + innerH / 2;
  const RAIL_W = 14;
  const railX = frame.innerWidthMm / 2 + RAIL_W / 2;
  for (const sx of [-1, 1]) {
    boxMesh(RAIL_W, innerH, 12, steel, sx * railX, innerY, frame.railFrontZ - 6);
    boxMesh(RAIL_W, innerH, 12, steel, sx * railX, innerY, frame.railRearZ + 6);
  }
  boxMesh(frame.widthMm - 2 * POST, 28, frame.depthMm - 2 * POST, steel, 0, 14, 0); // Sockelplatte
  const edgeGeo = trackG(new THREE.EdgesGeometry(new THREE.BoxGeometry(frame.widthMm, frame.heightMm, frame.depthMm)));
  const edges = new THREE.LineSegments(edgeGeo, trackM(new THREE.LineBasicMaterial({ color: C(palette.borderStrong), transparent: true, opacity: 0.55 })));
  edges.position.set(0, mid, 0);
  add(edges);
  const floor = new THREE.Mesh(
    trackG(new THREE.PlaneGeometry(frame.widthMm * 2.2, frame.depthMm * 1.4)),
    basic(palette.ground, { transparent: true, opacity: dark ? 0.4 : 0.32, side: THREE.DoubleSide })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1;
  if (opts.floor !== false) add(floor);
  if (textures) {
    // Lochraster auf allen vier Schienen, HE-Zahlen vorn links und hinten (von hinten gesehen links)
    const railTex = trackT(textures.rail(frame.heightU));
    const railMat = basic("#ffffff", { map: railTex });
    const railGeo = trackG(new THREE.PlaneGeometry(RAIL_W, innerH));
    for (const sx of [-1, 1]) {
      const f = new THREE.Mesh(railGeo, railMat);
      f.position.set(sx * railX, innerY, frame.railFrontZ + 0.3);
      add(f);
      const r = new THREE.Mesh(railGeo, railMat);
      r.rotation.y = Math.PI;
      r.position.set(sx * railX, innerY, frame.railRearZ - 0.3);
      add(r);
    }
    const scaleTex = trackT(textures.scale(frame.heightU));
    const scaleMat = basic("#ffffff", { map: scaleTex });
    const NUM_W = 34;
    const numGeo = trackG(new THREE.PlaneGeometry(NUM_W, innerH));
    const numX = frame.innerWidthMm / 2 + RAIL_W + 1.5 + NUM_W / 2;
    const front = new THREE.Mesh(numGeo, scaleMat);
    front.position.set(-numX, innerY, frame.railFrontZ + 0.3);
    add(front);
    const rear = new THREE.Mesh(numGeo, scaleMat);
    rear.rotation.y = Math.PI;
    rear.position.set(numX, innerY, frame.railRearZ - 0.3);
    add(rear);
  }

  // --- Geräte: Gehäuse mit abgeflachten Kanten, dunklere Frontblende mit Buchsen und Name
  const deviceMeshes = new Map();
  const deviceOf = new Map(devices.map((d) => [d.id, d]));
  const toneCache = new Map();
  const tonesOf = (type) => {
    const t = palette.types[type] ? type : "other";
    if (!toneCache.has(t)) toneCache.set(t, Lay.deviceTones(palette.types[t] || palette.types.other, palette, dark));
    return toneCache.get(t);
  };
  const tops = [];
  const topInfo = new Map();
  for (const box of scene.boxes) {
    const dev = deviceOf.get(box.id);
    const typeColor = palette.types[box.type] || palette.types.other;
    const tones = tonesOf(box.type);
    const body = lambert(tones.chassis);
    const plain = lambert(tones.front);
    const faceMat = (face) => {
      if (!textures) return plain;
      const spec = Lay.faceTexture(box, dev, scene.ports.filter((p) => p.deviceId === box.id), face, scene.connectedPorts);
      return basic("#ffffff", { map: trackT(textures.face(spec, tones, typeColor)) });
    };
    const geo = trackG(geometryFromMesh(Lay.bevelBoxMesh(box.widthMm, box.heightMm, box.depthMm, Lay.BEVEL_MM)));
    const live = [body, faceMat("front"), faceMat("rear")];
    const flat = [body, plain, plain];
    const mesh = new THREE.Mesh(geo, live);
    mesh.position.set(box.center.x, box.center.y, box.center.z);
    mesh.userData = { kind: "device", id: box.id, live, flat };
    add(mesh);
    deviceMeshes.set(box.id, mesh);
  }

  // Oberseite mit Namensschild: erst beim ersten Wechsel in die Ansicht „Oben" gezeichnet.
  let topMode = false;
  function ensureTops() {
    if (tops.length || !textures) return;
    for (const box of scene.boxes) {
      const spec = Lay.topTexture(box);
      const tex = trackT(textures.top(spec, tonesOf(box.type)));
      const plane = new THREE.Mesh(trackG(new THREE.PlaneGeometry(spec.widthMm - 2 * Lay.BEVEL_MM, spec.depthMm)), basic("#ffffff", { map: tex }));
      plane.rotation.x = -Math.PI / 2;
      // Streifen an der Vorderkante (bei hinten eingebauten Geräten an der Vorderkante der Rückseite)
      plane.position.set(box.center.x, box.yMax + 0.4, box.zMax - spec.depthMm / 2);
      plane.visible = topMode;
      add(plane);
      tops.push(plane);
    }
  }

  // --- Kabel: Röhren (Strichmuster nach Zweck, Ecken gebogen), dazu Marke mit Kurzzeichen und eine unsichtbare
  // dickere Röhre zum Anklicken, die bei Auswahl als Markierung sichtbar wird
  const cableMats = new Map();
  const cableMat = (purpose) => {
    if (!cableMats.has(purpose)) cableMats.set(purpose, lambert(palette.purposes[purpose] || palette.muted));
    return cableMats.get(purpose);
  };
  const markers = new Map();
  const markerMat = (purpose, mark) => {
    if (!markers.has(purpose)) {
      const tex = textures ? trackT(textures.marker(mark, palette.purposes[purpose] || palette.muted)) : null;
      markers.set(purpose, tex ? basic("#ffffff", { map: tex, side: THREE.DoubleSide }) : basic(palette.purposes[purpose] || palette.muted, { side: THREE.DoubleSide }));
    }
    return markers.get(purpose);
  };
  const markGeo = trackG(new THREE.PlaneGeometry(11, 11));
  const highlightMat = basic(palette.accent, { transparent: true, opacity: 0.5, depthWrite: false });
  const cables = new Map();
  const PD = globalThis.dokuRackModel ? globalThis.dokuRackModel.PURPOSE_DASH : {};
  const PM = globalThis.dokuRackModel ? globalThis.dokuRackModel.PURPOSE_MARKS : {};
  const meshOfPath = (points, opts, mat) => new THREE.Mesh(trackG(geometryFromMesh(Lay.cableTubes(points, opts))), mat);
  for (const k of scene.cables) {
    const visible = meshOfPath(k.points, { dash: PD[k.purpose] || "", stub: !!k.stub }, cableMat(k.purpose));
    visible.userData = { kind: "cable", id: k.id };
    add(visible);
    const hit = meshOfPath(k.points, { radius: Lay.PICK_R_MM, bend: Lay.TUBE_BEND_MM }, highlightMat);
    hit.userData = { kind: "cable", id: k.id };
    hit.visible = false;
    add(hit);
    // Marke: Mitte der längsten senkrechten Strecke (im Kanal), sonst am Stummelende
    let best = null;
    for (let i = 1; i < k.points.length; i++) {
      const a = k.points[i - 1];
      const b = k.points[i];
      const len = Math.abs(b.y - a.y);
      if (a.x === b.x && a.z === b.z && len > 14 && (!best || len > best.len)) best = { len, x: a.x, y: (a.y + b.y) / 2, z: a.z };
    }
    if (!best && k.stub) best = { x: k.stub.x, y: k.stub.y, z: k.stub.z };
    let marker = null;
    if (best) {
      marker = new THREE.Mesh(markGeo, markerMat(k.purpose, PM[k.purpose] || "·"));
      const rear = best.z < 0;
      marker.position.set(best.x, best.y, best.z + (rear ? -Lay.TUBE_R_MM - 0.6 : Lay.TUBE_R_MM + 0.6));
      if (rear) marker.rotation.y = Math.PI;
      marker.userData = { kind: "cable", id: k.id };
      add(marker);
    }
    cables.set(k.id, { cable: k, visible, hit, marker, shown: true });
  }

  // --- Auswahl: Umrisslinie (zwölf Kantenbalken, immer sichtbar) und leichte Hülle um das Gerät, Markierung der Kabelenden
  const selBox = new THREE.Mesh(trackG(new THREE.BoxGeometry(1, 1, 1)), basic(palette.accent, { transparent: true, opacity: 0.16, depthWrite: false }));
  selBox.visible = false;
  add(selBox);
  const outlineMat = basic(palette.accent, { depthTest: false });
  let outlineGeo = trackG(new THREE.BufferGeometry());
  const outline = new THREE.Mesh(outlineGeo, outlineMat);
  outline.visible = false;
  outline.renderOrder = 9;
  add(outline);
  const endGeo = trackG(new THREE.BoxGeometry(16, 16, 10));
  const endMat = basic(palette.accent, { depthTest: false });
  const ends = [0, 1].map(() => {
    const m = new THREE.Mesh(endGeo, endMat);
    m.visible = false;
    m.renderOrder = 10;
    return add(m);
  });
  const portAt = new Map(scene.ports.map((p) => [p.portId, p]));

  let hidden = new Set();
  let selection = null;

  function refresh() {
    for (const c of cables.values()) {
      c.shown = !hidden.has(c.cable.purpose);
      c.visible.visible = c.shown;
      if (c.marker) c.marker.visible = c.shown;
      // Auswahl eines Kabels oder eines ganzen Wegs (Patchen 2026-12-21: { type: 'path', ids: [Kabel-Kennungen] }).
      c.hit.visible = c.shown && !!selection && ((selection.type === "cable" && selection.id === c.cable.id) || (selection.type === "path" && selection.ids.includes(c.cable.id)));
    }
    selBox.visible = false;
    outline.visible = false;
    ends.forEach((e) => (e.visible = false));
    if (!selection) return;
    if (selection.type === "device") {
      const box = scene.boxes.find((b) => b.id === selection.id);
      if (!box) return;
      selBox.visible = true;
      selBox.position.set(box.center.x, box.center.y, box.center.z);
      selBox.scale.set(box.widthMm + 8, box.heightMm + 8, box.depthMm + 8);
      if (outlineGeo) {
        const i = geometries.indexOf(outlineGeo);
        if (i >= 0) geometries.splice(i, 1);
        outlineGeo.dispose();
      }
      outlineGeo = trackG(geometryFromMesh(Lay.boxesToMesh(Lay.outlineBoxes(box, Lay.OUTLINE_MM + 2))));
      outline.geometry = outlineGeo;
      outline.visible = true;
    } else if (selection.type === "cable") {
      const c = cables.get(selection.id);
      if (!c || !c.shown) return;
      [c.cable.portA, c.cable.portB].forEach((pid, i) => {
        const p = pid === null ? null : portAt.get(pid);
        if (!p) return;
        ends[i].visible = true;
        ends[i].position.set(p.x, p.y, p.z + p.normalZ * 5);
      });
    }
  }

  return {
    root,
    deviceMeshes,
    cables,
    stats: () => ({ devices: deviceMeshes.size, cables: cables.size, geometries: geometries.length, materials: materials.length, textures: textureList.length }),
    setHidden(set) {
      hidden = new Set(set || []);
      refresh();
    },
    setSelection(sel) {
      selection = sel && (sel.type === "device" || sel.type === "cable") ? { type: sel.type, id: sel.id } : sel && sel.type === "path" && Array.isArray(sel.ids) ? { type: "path", ids: sel.ids.slice() } : null;
      refresh();
    },
    // Ansicht „Oben": Frontflächen ohne Schrift (sie stünden kopf), dafür Namensschilder auf den Oberseiten.
    setTopMode(on) {
      topMode = !!on;
      for (const m of deviceMeshes.values()) m.material = topMode ? m.userData.flat : m.userData.live;
      if (topMode) ensureTops();
      tops.forEach((t) => (t.visible = topMode));
    },
    // Anklickbares: alle Geräte und die (unsichtbaren) dickeren Klickröhren der sichtbaren Kabel; der Strahl prüft
    // `visible` nicht, deshalb hier nach `shown` ausgewählt. Die Marken eines Kabels zählen als Treffer auf das Kabel.
    pickables() {
      const shown = [...cables.values()].filter((c) => c.shown);
      return [...deviceMeshes.values(), ...shown.map((c) => c.hit), ...shown.filter((c) => c.marker).map((c) => c.marker)];
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textureList.forEach((t) => t.dispose());
      root.clear();
    },
  };
}

// ------------------------------------------------------------------ Öffnen / Schließen

// Ein Bild je Anforderung (keine Dauerschleife): höchstens eine offene Anforderung, das Zeichnen fordert kein weiteres
// Bild an. Die einzige Stelle, die beim Browser ein Bild bestellt — Schrank- und Raumansicht teilen sie.
function renderLoop(win, draw) {
  let frameId = 0;
  let disposed = false;
  function renderNow() {
    frameId = 0;
    if (disposed) return;
    draw();
  }
  function requestRender() {
    if (disposed || frameId) return;
    frameId = win.requestAnimationFrame(renderNow);
  }
  return {
    request: requestRender,
    stop() {
      disposed = true;
      if (frameId) win.cancelAnimationFrame(frameId);
      frameId = 0;
    },
  };
}

export function webglAvailable(doc) {
  try {
    const canvas = doc.createElement("canvas");
    return !!canvas.getContext("webgl2");
  } catch {
    return false;
  }
}

// host: Element, in das die Zeichenfläche kommt (bekommt tabindex und Tastatursteuerung von der UI).
// data: { rack, devices, connections, hidden: Set<Zweck>, selection, view }
// opts: { onSelect(sel|null), onView(key), onError(msg) }
export function open3d(host, data, opts = {}) {
  const Lay = layout();
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  if (!webglAvailable(doc)) throw new Error("WebGL 2 ist in diesem Browser nicht verfügbar.");

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.classList.add("rack-3d-canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "3D-Ansicht des Schranks. Alle Angaben stehen auch in der Geräteliste und der Kabelliste.");
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1.5, 0.02, 30);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xa4acb8, 0.95));
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(1.2, 2.4, 3);
  scene.add(sun);

  const model = { scene: Lay.buildScene(data.rack, data.devices, data.connections), devices: data.devices, connections: data.connections };
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.minDistance = 0.4;
  controls.maxDistance = 9;

  let graph = null;
  let hidden = new Set(data.hidden || []);
  let selection = data.selection || null;
  let viewKey = data.view || "iso";
  let disposed = false;
  let palette = null;

  const loop = renderLoop(win, () => renderer.render(scene, camera));
  const requestRender = loop.request;

  function build() {
    if (graph) {
      scene.remove(graph.root);
      graph.dispose();
    }
    palette = readPalette(host);
    const textures = createCanvasTextures(doc, palette, renderer.capabilities.getMaxAnisotropy());
    graph = buildSceneGraph(model, palette, textures);
    graph.setHidden(hidden);
    graph.setSelection(selection);
    graph.setTopMode(viewKey === "top");
    scene.add(graph.root);
    requestRender();
  }

  function size() {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setPixelRatio(Math.min(2, win.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }

  // fit: "focus" = auf den bestückten Bereich einpassen, "all" = ganzer Schrank; Vorgabe: Bereich, wenn er deutlich kleiner ist
  const focusUseful = !!(model.scene.focus && model.scene.focus.effective);
  let fit = data.fit === "all" || data.fit === "focus" ? data.fit : model.scene.focus && model.scene.focus.useful ? "focus" : "all";
  function setView(key) {
    const pose = Lay.cameraPose(key, model.scene, { aspect: camera.aspect, fov: camera.fov, focus: fit === "focus" });
    const S = Lay.MM_TO_SCENE;
    camera.position.set(pose.position.x * S, pose.position.y * S, pose.position.z * S);
    controls.target.set(pose.target.x * S, pose.target.y * S, pose.target.z * S);
    controls.update();
    viewKey = pose.view;
    if (graph) graph.setTopMode(viewKey === "top");
    if (opts.onView) opts.onView(viewKey);
    requestRender();
  }

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pickAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(graph.pickables(), false)[0];
    if (!hit) return null;
    return { type: hit.object.userData.kind, id: hit.object.userData.id };
  }

  // Klick = Zeigerbewegung unter 5 px zwischen Drücken und Loslassen (sonst war es Drehen/Verschieben).
  let down = null;
  const onDown = (ev) => {
    down = { x: ev.clientX, y: ev.clientY };
    // Die Bühne bekommt den Fokus, damit die Tastatursteuerung nach einem Klick in die Szene gilt.
    if (doc.activeElement !== host && typeof host.focus === "function") host.focus({ preventScroll: true });
  };
  const onUp = (ev) => {
    if (!down) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved > 5 || ev.button !== 0) return;
    const sel = pickAt(ev.clientX, ev.clientY);
    selection = sel;
    graph.setSelection(sel);
    requestRender();
    if (opts.onSelect) opts.onSelect(sel);
  };
  const onMove = (ev) => {
    if (ev.buttons) return;
    host.classList.toggle("is-pick", !!pickAt(ev.clientX, ev.clientY));
  };
  const onLeave = () => host.classList.remove("is-pick");

  // Tastatur (Fokus auf der Bühne): Pfeile drehen, + und - zoomen, 1–5 wählen die Ansicht.
  const Y = new THREE.Vector3(0, 1, 0);
  const rotate = (dAz, dPolar) => {
    const off = camera.position.clone().sub(controls.target);
    if (dAz) off.applyAxisAngle(Y, dAz);
    if (dPolar) {
      const axis = new THREE.Vector3(off.z, 0, -off.x).normalize();
      const next = off.clone().applyAxisAngle(axis, dPolar);
      const a = next.angleTo(Y);
      if (a > 0.05 && a < Math.PI - 0.05) off.copy(next);
    }
    camera.position.copy(controls.target).add(off);
    controls.update();
    requestRender();
  };
  const zoom = (f) => {
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    const len = off.length();
    if (len < controls.minDistance || len > controls.maxDistance) return;
    camera.position.copy(controls.target).add(off);
    controls.update();
    requestRender();
  };
  const onKey = (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const step = Math.PI / 14;
    const keys = {
      ArrowLeft: () => rotate(step, 0),
      ArrowRight: () => rotate(-step, 0),
      ArrowUp: () => rotate(0, step),
      ArrowDown: () => rotate(0, -step),
      "+": () => zoom(0.85),
      "=": () => zoom(0.85),
      "-": () => zoom(1.18),
      _: () => zoom(1.18),
    };
    Lay.VIEWS.forEach((v, i) => (keys[String(i + 1)] = () => setView(v.key)));
    const fn = keys[ev.key];
    if (!fn) return;
    ev.preventDefault();
    fn();
  };

  const onTheme = () => build();
  const onLost = (ev) => {
    ev.preventDefault();
    if (opts.onError) opts.onError("Die Grafikverbindung wurde vom Browser getrennt. Lade die Seite neu, um die 3D-Ansicht wieder zu sehen.");
  };
  const onRestored = () => build();
  const onControls = () => requestRender();

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  host.addEventListener("keydown", onKey);
  doc.addEventListener("stack:theme", onTheme);
  controls.addEventListener("change", onControls);
  let observer = null;
  if (typeof win.ResizeObserver === "function") {
    observer = new win.ResizeObserver(() => size());
    observer.observe(host);
  } else win.addEventListener("resize", size);

  size();
  build();
  setView(viewKey);

  return {
    setView,
    setHidden(set) {
      hidden = new Set(set || []);
      graph.setHidden(hidden);
      requestRender();
    },
    select(sel) {
      selection = sel || null;
      graph.setSelection(selection);
      requestRender();
    },
    get view() {
      return viewKey;
    },
    get fit() {
      return fit;
    },
    focusUseful,
    // Einpassen auf den bestückten Bereich oder den ganzen Schrank; zeigt die gerade gewählte Ansicht neu.
    setFit(next) {
      fit = next === "focus" && focusUseful ? "focus" : "all";
      setView(viewKey);
    },
    stats: () => graph.stats(),
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.stop();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      host.removeEventListener("keydown", onKey);
      doc.removeEventListener("stack:theme", onTheme);
      controls.removeEventListener("change", onControls);
      if (observer) observer.disconnect();
      else win.removeEventListener("resize", size);
      controls.dispose();
      if (graph) graph.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

// ------------------------------------------------------------------ Raum (2026-12-20)

// Texturen, die in jedem Schrank gleich aussehen (Lochraster, HE-Zahlen je Höhe, Kabelmarken), nur einmal zeichnen.
function sharedTextures(base) {
  const cache = new Map();
  const memo = (key, make) => {
    if (!cache.has(key)) cache.set(key, make());
    return cache.get(key);
  };
  return {
    face: base.face,
    top: base.top,
    rail: (h) => memo(`rail:${h}`, () => base.rail(h)),
    scale: (h) => memo(`scale:${h}`, () => base.scale(h)),
    marker: (mark, hex) => memo(`mark:${mark}:${hex}`, () => base.marker(mark, hex)),
    get size() {
      return cache.size;
    },
  };
}

// Namensschild eines Schranks (über der Tür, vorn und hinten lesbar). Seit 2026-12-21 größer und zweizeilig: ein langer
// Name bricht an einem Leerzeichen um, statt nach 15 Zeichen abgeschnitten zu werden.
const PLATE_W = 512;
const PLATE_H = 176;
function plateLines(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return [text];
  const words = String(text).split(/\s+/);
  let first = "";
  let i = 0;
  while (i < words.length && ctx.measureText(`${first} ${words[i]}`.trim()).width <= maxWidth) first = `${first} ${words[i++]}`.trim();
  if (!first) return [fitText(ctx, text, maxWidth)];
  return [first, fitText(ctx, words.slice(i).join(" "), maxWidth)];
}
function plateTexture(doc, text, palette) {
  const canvas = doc.createElement("canvas");
  canvas.width = PLATE_W;
  canvas.height = PLATE_H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = palette.card;
  ctx.fillRect(0, 0, PLATE_W, PLATE_H);
  ctx.strokeStyle = palette.borderStrong;
  ctx.lineWidth = 5;
  ctx.strokeRect(3, 3, PLATE_W - 6, PLATE_H - 6);
  ctx.fillStyle = palette.text;
  ctx.font = `600 50px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = plateLines(ctx, text, PLATE_W - 36);
  if (lines.length === 1) ctx.fillText(lines[0], PLATE_W / 2, PLATE_H / 2 + 2);
  else lines.forEach((l, i) => ctx.fillText(l, PLATE_W / 2, PLATE_H / 2 + (i === 0 ? -30 : 32)));
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Mehrere Schränke eines Raums in einer Szene: Reihen mit Gang, gemeinsamer Boden, Kabel zwischen Schränken über eine
// Trasse oberhalb der Schränke. Jeder Schrank ist derselbe Baustein wie in der Schrankansicht (buildSceneGraph); Texturen
// für Schienen, Zahlen und Marken teilen sich alle Schränke. Detailstufe nach Abstand: weit entfernte Schränke zeigen ihre
// Geräte ohne Frontzeichnung (dieselbe Umschaltung wie die Ansicht „Oben"), umgeschaltet wird nur bei einem Wechsel.
// data: { room, racks (mit devices/ports), connections, view: "raum" | "vorn" | "rack:<id>" }
// opts: { onSelect(sel|null), onView(key), onError(msg) } — sel: { type: "device"|"cable"|"rack", id }
export function open3dRoom(host, data, opts = {}) {
  const Lay = layout();
  const R = globalThis.dokuRackRoom;
  const S = Lay.MM_TO_SCENE;
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  if (!webglAvailable(doc)) throw new Error("WebGL 2 ist in diesem Browser nicht verfügbar.");

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.classList.add("rack-3d-canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "3D-Ansicht des Raums. Alle Angaben stehen auch in der Reihenansicht und der Kabelliste.");
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1.5, 0.05, 80);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xa4acb8, 0.95));
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(1.2, 2.4, 3);
  scene.add(sun);
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  controls.minDistance = 0.4;
  controls.maxDistance = 40;

  // --- Aufstellung und Modelle (einmal; ändern sich die Daten, baut die Oberfläche die Ansicht neu)
  const rows = R.rowsOf(data.room, data.racks);
  const frames = new Map(data.racks.map((r) => [r.id, Lay.rackFrame(r)]));
  const place = R.roomPlacement(rows, { depthOf: (r) => frames.get(r.id).depthMm, heightOf: (r) => frames.get(r.id).heightMm });
  const placeOf = new Map(place.racks.map((p) => [p.id, p]));
  const cls = R.classify(data.racks, data.connections);
  const betweenIds = new Set(cls.between.map((b) => b.conn.id));
  const parts = data.racks.filter((r) => placeOf.has(r.id)).map((r) => {
    const portIds = new Set(r.devices.flatMap((d) => d.ports.map((p) => p.id)));
    const conns = data.connections.filter((c) => !betweenIds.has(c.id) && (portIds.has(c.port_a_id) || portIds.has(c.port_b_id)));
    return { rack: r, place: placeOf.get(r.id), model: { scene: Lay.buildScene(r, r.devices, conns), devices: r.devices, connections: conns }, graph: null, far: false };
  });
  const portPoint = new Map();
  for (const p of parts) for (const pp of p.model.scene.ports) portPoint.set(pp.portId, { x: pp.x + p.place.x, y: pp.y, z: pp.z + p.place.z, normalZ: pp.normalZ });
  const topY = Math.max(0, ...place.racks.map((p) => p.heightMm));
  const crossing = cls.between
    .map(({ conn }, i) => {
      const a = portPoint.get(conn.port_a_id);
      const b = portPoint.get(conn.port_b_id);
      if (!a || !b) return null;
      return { id: conn.id, purpose: globalThis.dokuRackModel.effectivePurpose(conn), points: R.roomCablePoints(a, b, { trayY: topY + 70 + (i % 10) * 18 }), portA: conn.port_a_id, portB: conn.port_b_id };
    })
    .filter(Boolean);

  let roomRoot = null;
  let roomTrash = [];
  // Alles, was der Raum selbst anlegt (Boden, Schilder, Kabel zwischen Schränken), wird beim Neubau freigegeben.
  const trackG = (x) => (roomTrash.push(x), x);
  const trackM = trackG;
  const trackT = trackG;
  let palette = null;
  let selection = null;
  let viewKey = data.view || "raum";
  let disposed = false;
  const crossMeshes = new Map();
  const plates = [];

  const loop = renderLoop(win, () => renderer.render(scene, camera));
  const requestRender = loop.request;

  function clear() {
    for (const p of parts) {
      if (p.graph) p.graph.dispose();
      p.graph = null;
      p.far = false;
    }
    roomTrash.forEach((x) => x.dispose());
    roomTrash = [];
    crossMeshes.clear();
    plates.length = 0;
    if (roomRoot) scene.remove(roomRoot);
    roomRoot = null;
  }

  function build() {
    clear();
    palette = readPalette(host);
    const textures = sharedTextures(createCanvasTextures(doc, palette, renderer.capabilities.getMaxAnisotropy()));
    roomRoot = new THREE.Group();
    for (const p of parts) {
      p.graph = buildSceneGraph(p.model, palette, textures, { floor: false });
      p.graph.root.position.set(p.place.x * S, 0, p.place.z * S);
      roomRoot.add(p.graph.root);
      // Namensschild über der Tür, vorn und hinten
      const tex = trackT(plateTexture(doc, p.rack.name, palette));
      // Nur die Vorderfläche: das hintere Schild schien sonst spiegelverkehrt durch das vordere.
      const mat = trackM(new THREE.MeshBasicMaterial({ map: tex, side: THREE.FrontSide }));
      const geo = trackG(new THREE.PlaneGeometry(620 * S, 213 * S));
      for (const sz of [1, -1]) {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(p.place.x * S, (p.place.heightMm + 130) * S, (p.place.z + sz * p.place.depthMm / 2) * S);
        if (sz < 0) m.rotation.y = Math.PI;
        m.userData = { kind: "rack", id: p.rack.id };
        roomRoot.add(m);
        plates.push(m);
      }
    }
    // Gemeinsamer Boden mit etwas Rand
    const b = place.bounds;
    const floor = new THREE.Mesh(
      trackG(new THREE.PlaneGeometry((b.max.x - b.min.x + 1200) * S, (b.max.z - b.min.z + 1600) * S)),
      trackM(new THREE.MeshBasicMaterial({ color: new THREE.Color(palette.ground), transparent: true, opacity: Lay.luminance(palette.body) < 0.2 ? 0.4 : 0.32, side: THREE.DoubleSide }))
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(((b.min.x + b.max.x) / 2) * S, -0.001, ((b.min.z + b.max.z) / 2 + 200) * S);
    roomRoot.add(floor);
    // Kabel zwischen Schränken
    const PD = globalThis.dokuRackModel.PURPOSE_DASH;
    const mats = new Map();
    const matOf = (purpose) => {
      if (!mats.has(purpose)) mats.set(purpose, trackM(new THREE.MeshLambertMaterial({ color: new THREE.Color(palette.purposes[purpose] || palette.muted) })));
      return mats.get(purpose);
    };
    const hiMat = trackM(new THREE.MeshBasicMaterial({ color: new THREE.Color(palette.accent), transparent: true, opacity: 0.5, depthWrite: false }));
    for (const k of crossing) {
      const geo = trackG(geometryFromMesh(Lay.cableTubes(k.points, { dash: PD[k.purpose] || "" })));
      const visible = new THREE.Mesh(geo, matOf(k.purpose));
      visible.scale.setScalar(S);
      visible.userData = { kind: "cable", id: k.id };
      const hitGeo = trackG(geometryFromMesh(Lay.cableTubes(k.points, { radius: Lay.PICK_R_MM, bend: Lay.TUBE_BEND_MM })));
      const hit = new THREE.Mesh(hitGeo, hiMat);
      hit.scale.setScalar(S);
      hit.visible = false;
      hit.userData = { kind: "cable", id: k.id };
      roomRoot.add(visible, hit);
      crossMeshes.set(k.id, { visible, hit });
    }
    scene.add(roomRoot);
    applySelection();
    updateLod();
    requestRender();
  }

  function applySelection() {
    for (const p of parts) {
      const own = selection && selection.type === "device" && p.rack.devices.some((d) => d.id === selection.id);
      const ownCable = selection && selection.type === "cable" && p.graph && p.graph.cables.has(selection.id);
      const path = selection && selection.type === "path";
      if (p.graph) p.graph.setSelection(own || ownCable || path ? selection : null);
    }
    for (const [id, m] of crossMeshes) m.hit.visible = !!selection && ((selection.type === "cable" && selection.id === id) || (selection.type === "path" && selection.ids.includes(id)));
  }

  // Detailstufe: Schränke weiter als LOD_M Meter von der Kamera zeigen keine Frontzeichnung.
  const LOD_M = 4.5;
  function updateLod() {
    const cam = camera.position;
    for (const p of parts) {
      if (!p.graph) continue;
      const dx = cam.x - p.place.x * S;
      const dy = cam.y - (p.place.heightMm / 2) * S;
      const dz = cam.z - p.place.z * S;
      const far = Math.hypot(dx, dy, dz) > LOD_M;
      if (far === p.far) continue;
      p.far = far;
      for (const m of p.graph.deviceMeshes.values()) m.material = far ? m.userData.flat : m.userData.live;
    }
  }

  function size() {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setPixelRatio(Math.min(2, win.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }

  // Ansichten: „raum" (schräg von vorn auf alles), „vorn" (gerade auf die vorderste Reihe), „rack:<id>" (hinein: gerade vor den Schrank).
  function setView(key) {
    let box = place.bounds;
    let dir = [0.7, 0.55, 1];
    let k = key;
    const m = /^rack:(\d+)$/.exec(String(key));
    const target = m ? placeOf.get(Number(m[1])) : null;
    if (target) {
      box = { min: { x: target.x - 330, y: 0, z: target.z - target.depthMm / 2 }, max: { x: target.x + 330, y: target.heightMm + 140, z: target.z + target.depthMm / 2 } };
      dir = [0.12, 0.1, 1];
    } else if (key === "vorn") {
      dir = [0, 0.12, 1];
    } else {
      k = "raum";
    }
    const f = Lay.fitPose(box, dir, [0, 1, 0], camera.fov, camera.aspect);
    camera.position.set(f.position.x * S, f.position.y * S, f.position.z * S);
    controls.target.set(f.target.x * S, f.target.y * S, f.target.z * S);
    controls.update();
    viewKey = target ? key : k;
    updateLod();
    if (opts.onView) opts.onView(viewKey);
    requestRender();
  }

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pickables() {
    const out = [...plates];
    for (const p of parts) if (p.graph) out.push(...p.graph.pickables());
    for (const m of crossMeshes.values()) out.push(m.visible);
    return out;
  }
  function pickAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(pickables(), false)[0];
    return hit ? { type: hit.object.userData.kind, id: hit.object.userData.id } : null;
  }

  let down = null;
  const onDown = (ev) => {
    down = { x: ev.clientX, y: ev.clientY };
    if (doc.activeElement !== host && typeof host.focus === "function") host.focus({ preventScroll: true });
  };
  const onUp = (ev) => {
    if (!down) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved > 5 || ev.button !== 0) return;
    selection = pickAt(ev.clientX, ev.clientY);
    applySelection();
    requestRender();
    if (opts.onSelect) opts.onSelect(selection);
  };
  const onMove = (ev) => {
    if (ev.buttons) return;
    host.classList.toggle("is-pick", !!pickAt(ev.clientX, ev.clientY));
  };
  const onLeave = () => host.classList.remove("is-pick");
  const Y = new THREE.Vector3(0, 1, 0);
  const rotate = (dAz) => {
    const off = camera.position.clone().sub(controls.target).applyAxisAngle(Y, dAz);
    camera.position.copy(controls.target).add(off);
    controls.update();
  };
  const zoom = (f) => {
    const off = camera.position.clone().sub(controls.target).multiplyScalar(f);
    if (off.length() < controls.minDistance || off.length() > controls.maxDistance) return;
    camera.position.copy(controls.target).add(off);
    controls.update();
  };
  const onKey = (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const keys = { ArrowLeft: () => rotate(Math.PI / 14), ArrowRight: () => rotate(-Math.PI / 14), "+": () => zoom(0.85), "=": () => zoom(0.85), "-": () => zoom(1.18), _: () => zoom(1.18), 1: () => setView("raum"), 2: () => setView("vorn") };
    const fn = keys[ev.key];
    if (!fn) return;
    ev.preventDefault();
    fn();
  };
  const onTheme = () => build();
  const onLost = (ev) => {
    ev.preventDefault();
    if (opts.onError) opts.onError("Die Grafikverbindung wurde vom Browser getrennt. Lade die Seite neu, um die 3D-Ansicht wieder zu sehen.");
  };
  const onControls = () => {
    updateLod();
    requestRender();
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", build);
  host.addEventListener("keydown", onKey);
  doc.addEventListener("stack:theme", onTheme);
  controls.addEventListener("change", onControls);
  let observer = null;
  if (typeof win.ResizeObserver === "function") {
    observer = new win.ResizeObserver(() => size());
    observer.observe(host);
  } else win.addEventListener("resize", size);

  size();
  build();
  setView(viewKey);

  return {
    setView,
    select(sel) {
      selection = sel || null;
      applySelection();
      requestRender();
    },
    get view() {
      return viewKey;
    },
    stats: () => {
      const sum = { racks: parts.length, devices: 0, cables: crossMeshes.size, far: parts.filter((p) => p.far).length, textures: 0 };
      for (const p of parts) if (p.graph) {
        const s = p.graph.stats();
        sum.devices += s.devices;
        sum.cables += s.cables;
        sum.textures += s.textures;
      }
      return sum;
    },
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.stop();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", build);
      host.removeEventListener("keydown", onKey);
      doc.removeEventListener("stack:theme", onTheme);
      controls.removeEventListener("change", onControls);
      if (observer) observer.disconnect();
      else win.removeEventListener("resize", size);
      controls.dispose();
      clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
