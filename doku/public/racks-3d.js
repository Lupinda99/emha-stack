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
};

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
    const pal = { types: {}, purposes: {} };
    for (const [key, name] of Object.entries(TOKENS)) pal[key] = color(name, DEFAULT_PALETTE[key]);
    for (const t of Object.keys(DEFAULT_PALETTE.types)) pal.types[t] = color(`--type-${t}`, DEFAULT_PALETTE.types[t]);
    for (const p of Object.keys(DEFAULT_PALETTE.purposes)) pal.purposes[p] = color(`--cable-${p.replace(/_/g, "-")}`, DEFAULT_PALETTE.purposes[p]);
    return pal;
  } finally {
    probe.remove();
  }
}

// ------------------------------------------------------------------ Texturen (nur im Browser)

function fitText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
  return `${t}…`;
}

// Zeichnet Flächen- und Skalen-Texturen auf Canvas. `track` sammelt alles, was dispose() braucht.
export function createCanvasTextures(doc, palette, maxAnisotropy) {
  const make = (width, height, draw) => {
    const canvas = doc.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    draw(ctx);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy || 1;
    return tex;
  };
  return {
    face(spec, typeColor) {
      return make(spec.width, spec.height, (ctx) => {
        const { width: w, height: h } = spec;
        ctx.fillStyle = spec.mounted ? palette.card : palette.body;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = spec.mounted ? typeColor : palette.muted;
        ctx.fillRect(0, 0, 8, h);
        for (const p of spec.ports) {
          const cx = p.x + p.w / 2;
          const cy = p.y + p.h / 2;
          const color = p.purpose ? palette.purposes[p.purpose] || palette.accent : null;
          ctx.lineWidth = 2;
          ctx.strokeStyle = palette.muted;
          if (p.kind === "power") {
            ctx.beginPath();
            ctx.arc(cx, cy, Math.min(p.w, p.h) / 2, 0, Math.PI * 2);
            if (color) {
              ctx.fillStyle = color;
              ctx.fill();
            }
            ctx.stroke();
          } else {
            if (color) {
              ctx.fillStyle = color;
              ctx.fillRect(p.x, p.y, p.w, p.h);
            } else if (p.kind === "sfp") {
              ctx.fillStyle = palette.border;
              ctx.fillRect(p.x, p.y, p.w, p.h);
            }
            ctx.strokeRect(p.x, p.y, p.w, p.h);
          }
          if (color) {
            // belegt: Punkt wie in 2D, damit der Zustand nicht nur an der Farbe hängt
            ctx.fillStyle = palette.card;
            ctx.beginPath();
            ctx.arc(cx, cy, Math.max(2, Math.min(p.w, p.h) * 0.18), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        const lb = spec.label;
        ctx.font = `600 ${lb.fontPx}px sans-serif`;
        ctx.textBaseline = "middle";
        const text = fitText(ctx, lb.text, lb.maxWidth);
        if (lb.overlay) {
          ctx.fillStyle = palette.card;
          ctx.globalAlpha = 0.88;
          ctx.fillRect(lb.x - 4, lb.y - lb.fontPx * 0.65, ctx.measureText(text).width + 8, lb.fontPx * 1.3);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = palette.text;
        ctx.fillText(text, lb.x, lb.y);
        ctx.lineWidth = 2;
        ctx.strokeStyle = palette.borderStrong;
        ctx.strokeRect(1, 1, w - 2, h - 2);
      });
    },
    scale(heightU) {
      const px = 36;
      return make(72, heightU * px, (ctx) => {
        ctx.fillStyle = palette.body;
        ctx.fillRect(0, 0, 72, heightU * px);
        ctx.strokeStyle = palette.muted;
        ctx.fillStyle = palette.text;
        ctx.lineWidth = 2;
        ctx.font = "600 20px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let u = 1; u <= heightU; u++) {
          const y = (u - 1) * px; // HE 1 oben, wie in 2D
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(72, y);
          ctx.stroke();
          ctx.fillText(String(u), 36, y + px / 2);
        }
      });
    },
  };
}

// ------------------------------------------------------------------ Szenengraph

// model = { scene: buildScene(...), devices, connections }. `textures` = createCanvasTextures(...) oder null
// (dann einfarbige Flächen). Rückgabe siehe Ende der Funktion.
export function buildSceneGraph(model, palette, textures) {
  const Lay = layout();
  const S = Lay.MM_TO_SCENE;
  const { scene, devices } = model;
  const { frame } = scene;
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

  // --- Schrank: Pfosten, Schienen, Kanten, Boden, HE-Skala
  const steel = lambert(palette.borderStrong);
  const hx = frame.widthMm / 2;
  const hz = frame.depthMm / 2;
  const mid = frame.heightMm / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) boxMesh(26, frame.heightMm, 26, steel, sx * (hx - 13), mid, sz * (hz - 13));
  const innerH = frame.heightU * frame.unitMm;
  const innerY = frame.frameMm + innerH / 2;
  for (const sx of [-1, 1]) {
    boxMesh(14, innerH, 12, steel, sx * (frame.innerWidthMm / 2 + 7), innerY, frame.railFrontZ - 6);
    boxMesh(14, innerH, 12, steel, sx * (frame.innerWidthMm / 2 + 7), innerY, frame.railRearZ + 6);
  }
  const edgeGeo = trackG(new THREE.EdgesGeometry(new THREE.BoxGeometry(frame.widthMm, frame.heightMm, frame.depthMm)));
  const edges = new THREE.LineSegments(edgeGeo, trackM(new THREE.LineBasicMaterial({ color: C(palette.borderStrong) })));
  edges.position.set(0, mid, 0);
  add(edges);
  const floor = new THREE.Mesh(
    trackG(new THREE.PlaneGeometry(frame.widthMm * 2.4, frame.depthMm * 1.5)),
    basic(palette.ground, { transparent: true, opacity: 0.55, side: THREE.DoubleSide })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1;
  add(floor);
  if (textures) {
    const tex = trackT(textures.scale(frame.heightU));
    const mat = basic("#ffffff", { map: tex });
    const front = new THREE.Mesh(trackG(new THREE.PlaneGeometry(36, innerH)), mat);
    front.position.set(-(frame.innerWidthMm / 2 + 22), innerY, frame.railFrontZ + 0.5);
    add(front);
    const rear = new THREE.Mesh(front.geometry, mat);
    rear.rotation.y = Math.PI;
    rear.position.set(frame.innerWidthMm / 2 + 22, innerY, frame.railRearZ - 0.5);
    add(rear);
  }

  // --- Geräte
  const deviceMeshes = new Map();
  const deviceOf = new Map(devices.map((d) => [d.id, d]));
  for (const box of scene.boxes) {
    const dev = deviceOf.get(box.id);
    const typeColor = palette.types[box.type] || palette.types.other;
    const body = lambert(palette.body);
    const faceMat = (face) => {
      if (!textures) return lambert(palette.card);
      const spec = Lay.faceTexture(box, dev, scene.ports.filter((p) => p.deviceId === box.id), face, scene.connectedPorts, 2);
      return basic("#ffffff", { map: trackT(textures.face(spec, typeColor)) });
    };
    const mesh = new THREE.Mesh(trackG(new THREE.BoxGeometry(box.widthMm, box.heightMm, box.depthMm)), [body, body, body, body, faceMat("front"), faceMat("rear")]);
    mesh.position.set(box.center.x, box.center.y, box.center.z);
    mesh.userData = { kind: "device", id: box.id };
    const outline = new THREE.LineSegments(trackG(new THREE.EdgesGeometry(mesh.geometry)), trackM(new THREE.LineBasicMaterial({ color: C(palette.borderStrong) })));
    mesh.add(outline);
    add(mesh);
    deviceMeshes.set(box.id, mesh);
  }

  // --- Kabel: Balken (Strichmuster nach Zweck), dazu ein dickerer, unsichtbarer Balken zum Anklicken
  const cableMats = new Map();
  const cableMat = (purpose) => {
    if (!cableMats.has(purpose)) cableMats.set(purpose, lambert(palette.purposes[purpose] || palette.muted));
    return cableMats.get(purpose);
  };
  const meshFromBoxes = (boxes, mat) => {
    const m = Lay.boxesToMesh(boxes);
    const g = trackG(new THREE.BufferGeometry());
    g.setAttribute("position", new THREE.Float32BufferAttribute(m.positions, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(m.normals, 3));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    return new THREE.Mesh(g, mat);
  };
  const highlightMat = basic(palette.accent, { transparent: true, opacity: 0.55, depthWrite: false });
  const cables = new Map();
  const PD = globalThis.dokuRackModel ? globalThis.dokuRackModel.PURPOSE_DASH : {};
  for (const k of scene.cables) {
    const boxes = Lay.cableBoxes(k.points, Lay.CABLE_R_MM, PD[k.purpose] || "", Lay.DASH_UNIT_MM);
    if (k.stub) {
      const r = Lay.CABLE_R_MM * 2.4;
      boxes.push({ min: { x: k.stub.x - r, y: k.stub.y - r, z: k.stub.z - r }, max: { x: k.stub.x + r, y: k.stub.y + r, z: k.stub.z + r } });
    }
    const visible = meshFromBoxes(boxes, cableMat(k.purpose));
    visible.userData = { kind: "cable", id: k.id };
    add(visible);
    const hit = meshFromBoxes(Lay.cableBoxes(k.points, Lay.HIT_R_MM, ""), highlightMat);
    hit.userData = { kind: "cable", id: k.id };
    hit.visible = false;
    add(hit);
    cables.set(k.id, { cable: k, visible, hit, shown: true });
  }

  // --- Auswahl: Hülle um das Gerät, Markierung der Kabelenden
  const selBox = new THREE.Mesh(trackG(new THREE.BoxGeometry(1, 1, 1)), highlightMat);
  selBox.visible = false;
  add(selBox);
  const selEdges = new THREE.LineSegments(trackG(new THREE.EdgesGeometry(selBox.geometry)), trackM(new THREE.LineBasicMaterial({ color: C(palette.accent) })));
  selBox.add(selEdges);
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
      c.hit.visible = c.shown && !!selection && selection.type === "cable" && selection.id === c.cable.id;
    }
    selBox.visible = false;
    ends.forEach((e) => (e.visible = false));
    if (!selection) return;
    if (selection.type === "device") {
      const box = scene.boxes.find((b) => b.id === selection.id);
      if (!box) return;
      selBox.visible = true;
      selBox.position.set(box.center.x, box.center.y, box.center.z);
      selBox.scale.set(box.widthMm + 10, box.heightMm + 10, box.depthMm + 10);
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
      selection = sel && (sel.type === "device" || sel.type === "cable") ? { type: sel.type, id: sel.id } : null;
      refresh();
    },
    // Anklickbares: alle Geräte und die Klickbalken der sichtbaren Kabel (die Klickbalken sind unsichtbar,
    // Raycaster prüft `visible` nicht — deshalb hier ausgewählt statt über die Sichtbarkeit).
    pickables() {
      return [...deviceMeshes.values(), ...[...cables.values()].filter((c) => c.shown).map((c) => c.visible)];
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
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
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
  let frameId = 0;
  let disposed = false;
  let palette = null;

  function requestRender() {
    if (disposed || frameId) return;
    frameId = win.requestAnimationFrame(renderNow);
  }
  function renderNow() {
    frameId = 0;
    if (disposed) return;
    renderer.render(scene, camera);
  }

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

  function setView(key) {
    const pose = Lay.cameraPose(key, model.scene, { aspect: camera.aspect, fov: camera.fov });
    const S = Lay.MM_TO_SCENE;
    camera.position.set(pose.position.x * S, pose.position.y * S, pose.position.z * S);
    controls.target.set(pose.target.x * S, pose.target.y * S, pose.target.z * S);
    controls.update();
    viewKey = pose.view;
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
    stats: () => graph.stats(),
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frameId) win.cancelAnimationFrame(frameId);
      frameId = 0;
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
