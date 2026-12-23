"use strict";
// Schrank Stufe 3, 3D: die Szene (public/racks-3d.js) ohne Browser. Zwei Teile:
//  1. Quelltext-Prüfung: nur relative Importe, kein eval/new Function, kein Netz, Aufräumen beim Schließen,
//     kein Dauer-requestAnimationFrame, keine Inline-Ereignisse.
//  2. Der Szenengraph mit dem echten, ausgelieferten three.js in Node (ohne WebGL): Objektzahlen, Treffer
//     beim Anklicken (Raycaster), Ein-/Ausblenden je Zweck, Auswahl, Freigabe der Ressourcen, Farben lesen.
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const PUB = path.join(__dirname, "public");
const read = (f) => fs.readFileSync(path.join(PUB, f), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// ---------------------------------------------------------------- 1. Quelltext

test("racks-3d.js: nur relative Importe (kein CDN, keine Import-Map, kein Paketname)", () => {
  const src = stripComments(read("racks-3d.js"));
  const staticImports = [...src.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  const bare = [...src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(staticImports.length >= 1);
  for (const spec of [...staticImports, ...bare]) assert.match(spec, /^\.\.?\//, `relativ: ${spec}`);
  assert.ok(staticImports.some((s) => s.startsWith("./vendor/three/three.module.min.js")), "three über den ausgelieferten Pfad");
  assert.doesNotMatch(src, /\bimport\s*\(/, "keine weiteren dynamischen Importe");
  assert.doesNotMatch(src, /https?:\/\//, "keine Adressen im Code");
  assert.doesNotMatch(src, /importmap/i);
});

test("racks-3d.js: kein eval, kein new Function, kein Netz, keine Worker, keine Inline-Handler", () => {
  const src = stripComments(read("racks-3d.js"));
  assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\b|\bFunction\s*\(|setTimeout\s*\(\s*["'`]|setInterval\s*\(\s*["'`]/);
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|new\s+Worker|importScripts|createObjectURL|localStorage|sessionStorage/);
  assert.doesNotMatch(src, /\bonclick\b|\.innerHTML\b|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(src, /\balert\s*\(|\bconfirm\s*\(|\bprompt\s*\(/);
  assert.doesNotMatch(src, /\bwindow\.__/);
});

test("racks-3d.js: räumt beim Schließen auf (dispose, Zuhörer, Beobachter, Renderer, Bild-Anforderung)", () => {
  const src = stripComments(read("racks-3d.js"));
  const add = [...src.matchAll(/(\w+)\.addEventListener\(\s*["']([\w:]+)["']/g)].map((m) => `${m[1]}:${m[2]}`);
  const remove = [...src.matchAll(/(\w+)\.removeEventListener\(\s*["']([\w:]+)["']/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.ok(add.length >= 8, "mehrere Zuhörer");
  for (const a of add) assert.ok(remove.includes(a), `Zuhörer ${a} wird wieder entfernt`);
  // Die Fenster-Größenänderung als Rückfall ohne ResizeObserver ebenso
  assert.match(src, /win\.addEventListener\("resize", size\)/);
  assert.match(src, /win\.removeEventListener\("resize", size\)/);
  for (const needle of ["observer.disconnect()", "controls.dispose()", "renderer.dispose()", "renderer.forceContextLoss()", "graph.dispose()", "canvas.remove()", "cancelAnimationFrame(frameId)"]) {
    assert.ok(src.includes(needle), `dispose ruft ${needle}`);
  }
  // Szenengraph gibt alles frei, was er anlegt
  assert.match(src, /geometries\.forEach\(\(g\) => g\.dispose\(\)\)/);
  assert.match(src, /materials\.forEach\(\(m\) => m\.dispose\(\)\)/);
  assert.match(src, /textureList\.forEach\(\(t\) => t\.dispose\(\)\)/);
  // Netze aus dem Rechenteil werden immer über trackG verfolgt
  for (const m of src.matchAll(/geometryFromMesh\(/g)) {
    const line = src.slice(src.lastIndexOf("\n", m.index) + 1, src.indexOf("\n", m.index));
    assert.match(line, /function geometryFromMesh|trackG\(/, `verfolgt: ${line.trim().slice(0, 90)}`);
  }
  // jedes new THREE.<Geometry|Material|Texture> läuft über die Verfolgung (trackG/trackM/trackT) oder ist ein Renderer
  const created = [...src.matchAll(/new THREE\.(\w+(?:Geometry|Material|Texture))\(/g)].map((m) => m.index);
  for (const idx of created) {
    const line = src.slice(src.lastIndexOf("\n", idx) + 1, src.indexOf("\n", idx));
    assert.match(line, /track[GMT]\(|lambert\(|basic\(|const tex = |const tex=|Texture\(canvas\)|const g = new THREE\.BufferGeometry/, `verfolgt: ${line.trim().slice(0, 90)}`);
  }
});

test("racks-3d.js: kein Dauer-requestAnimationFrame — ein Bild je Anforderung", () => {
  const src = stripComments(read("racks-3d.js"));
  const calls = [...src.matchAll(/requestAnimationFrame\(/g)];
  assert.equal(calls.length, 1, "genau eine Stelle fordert ein Bild an");
  const fn = /function requestRender\(\) \{([\s\S]*?)\n  \}/.exec(src);
  assert.ok(fn && fn[1].includes("requestAnimationFrame"), "…und zwar requestRender");
  assert.match(fn[1], /if \(disposed \|\| frameId\) return;/, "höchstens eine offene Anforderung");
  const render = /function renderNow\(\) \{([\s\S]*?)\n  \}/.exec(src);
  assert.ok(render && !render[1].includes("requestAnimationFrame") && !render[1].includes("requestRender"), "das Zeichnen fordert kein weiteres Bild an");
  assert.match(src, /enableDamping = false/, "keine Nachlaufbewegung der Steuerung (würde ein Dauer-Rendern brauchen)");
  assert.doesNotMatch(src, /setAnimationLoop|\.clock|Clock\(|setInterval/);
});

test("racks-3d.js: Farben nur aus CSS-Variablen; Hex-Werte nur als Rückfall in DEFAULT_PALETTE", () => {
  const src = stripComments(read("racks-3d.js"));
  const outside = src.replace(/export const DEFAULT_PALETTE = \{[\s\S]*?\n\};/, "");
  const hexes = [...outside.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
  // erlaubt: reine Platzhalter für Texturen ohne Färbung (#ffffff) und die Prüffarbe der Auflösung
  for (const h of hexes) assert.ok(["#ffffff", "#010203"].includes(h.toLowerCase()), `unerwartete Farbe ${h}`);
  for (const v of ["--card", "--surface-subtle", "--text", "--muted", "--border-strong", "--accent", "--type-", "--cable-"]) assert.ok(src.includes(v), v);
  assert.match(src, /stack:theme/, "färbt bei Theme-Wechsel neu");
});

test("racks-3d.js: Bedienung — Pfeile, Plus/Minus, Zifferntasten; Klick unterscheidet sich vom Ziehen", () => {
  const src = stripComments(read("racks-3d.js"));
  for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "\"+\"", "\"-\""]) assert.ok(src.includes(k), k);
  assert.match(src, /VIEWS\.forEach\(\(v, i\) => \(keys\[String\(i \+ 1\)\]/);
  assert.match(src, /moved > 5/);
  assert.match(src, /webglcontextlost/);
  assert.match(src, /ev\.preventDefault\(\)/);
});

test("vendor/three: Lizenz, README mit Version, Datei ohne eval/Function/Worker/Netz", () => {
  const dir = path.join(PUB, "vendor", "three");
  assert.ok(fs.existsSync(path.join(dir, "LICENSE")));
  assert.match(fs.readFileSync(path.join(dir, "LICENSE"), "utf8"), /MIT|Permission is hereby granted/);
  const readme = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  assert.match(readme, /three@(\d+\.\d+\.\d+)/);
  const js = fs.readFileSync(path.join(dir, "three.module.min.js"), "utf8");
  const ver = /REVISION|^var \w+="(\d+)"/.test(js) && /var \w+="(\d+)"/.exec(js)[1];
  assert.equal(ver, /three@\d+\.(\d+)\./.exec(readme)[1], "README und Datei nennen dieselbe Revision");
  assert.doesNotMatch(js, /new Function|\beval\(|\bFunction\(|new Worker|importScripts|createObjectURL|\bfetch\(|XMLHttpRequest|sendBeacon/);
  assert.doesNotMatch(js, /^\s*import\s/m, "gebündelt: keine weiteren Importe");
  assert.doesNotMatch(js, /https?:\/\/(?!www\.w3\.org)/, "keine Adressen außer Namensräumen");
  assert.ok(fs.statSync(path.join(dir, "three.module.min.js")).size < 700 * 1024, "unter 700 KB");
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"), /three/i, "nicht in package.json");
});

test("index.html bindet nur den Rechenteil und die Oberfläche ein; racks-3d.js und three nur per dynamischem Import", () => {
  const html = read("index.html");
  assert.ok(html.includes('/racks-3d-layout.js?v=__BUILD__'));
  assert.ok(html.includes('/racks-3d-ui.js?v=__BUILD__'));
  assert.doesNotMatch(html, /racks-3d\.js|vendor\/three|importmap|type="module"/);
  const ui = stripComments(read("racks-3d-ui.js"));
  assert.match(ui, /import\("\/racks-3d\.js\?v=__BUILD__"\)/);
  // Reihenfolge: Rechenteil vor der Oberfläche, beide nach der Bibliothek
  const at = (f) => html.indexOf(`/${f}?v=__BUILD__`);
  assert.ok(at("racks-library.js") < at("racks-3d-layout.js") && at("racks-3d-layout.js") < at("racks-3d-ui.js") && at("racks-3d-ui.js") < at("app-racks.js"));
});

// ---------------------------------------------------------------- 2. Szenengraph mit echtem three.js

let T; // die Szene (ES-Modul, aus einer Kopie in einem Ordner mit "type": "module" geladen)
let THREE;
let Lay;
let fixture;
const cleanup = [];

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "racks3d-"));
  cleanup.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  fs.mkdirSync(path.join(dir, "vendor", "three"), { recursive: true });
  fs.copyFileSync(path.join(PUB, "racks-3d.js"), path.join(dir, "racks-3d.js"));
  fs.copyFileSync(path.join(PUB, "vendor", "three", "three.module.min.js"), path.join(dir, "vendor", "three", "three.module.min.js"));
  Lay = require("./public/racks-3d-layout.js");
  globalThis.dokuRack3dLayout = Lay;
  globalThis.dokuRackModel = require("./public/racks-model.js");
  T = await import(pathToFileURL(path.join(dir, "racks-3d.js")).href);
  THREE = await import(pathToFileURL(path.join(dir, "vendor", "three", "three.module.min.js")).href);
  fixture = makeFixture();
});

process.on("exit", () => {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
});

function makeFixture() {
  let id = 1;
  const dev = (over) => {
    const d = { id: id++, name: "G", type: "switch", position_u: 1, height_u: 1, port_count: 8, sfp_port_count: 0, power_port_count: 0, mount_side: "front", depth_mm: 300, library_model: null, ports: [], ...over };
    for (let i = 1; i <= d.port_count; i++) d.ports.push({ id: d.id * 100 + i, port_number: i, kind: "rj45", label: "" });
    return d;
  };
  const sw = dev({ name: "SW", position_u: 10, library_model: "generic-switch-24", port_count: 24 });
  const srv = dev({ name: "SRV", type: "server", position_u: 3, library_model: "generic-server-1u", port_count: 4 });
  const leer = dev({ name: "LEER", position_u: 7, port_count: 0 });
  const nas = dev({ name: "NAS", type: "server", position_u: 5, mount_side: "rear", port_count: 4 });
  const devices = [sw, srv, leer, nas];
  const port = (d, n) => d.ports.find((p) => p.port_number === n).id;
  const connections = [
    { id: 1, port_a_id: port(sw, 1), port_b_id: port(srv, 1), purpose: "daten" },
    { id: 2, port_a_id: port(sw, 2), port_b_id: port(srv, 2), purpose: "storage" },
    { id: 3, port_a_id: port(sw, 24), port_b_id: port(nas, 1), purpose: "uplink" },
    { id: 4, port_a_id: port(sw, 23), port_b_id: 424242, purpose: "management" },
  ];
  const rack = { id: 1, name: "R", height_u: 12, depth_mm: 1000 };
  const scene = Lay.buildScene(rack, devices, connections);
  return { rack, devices, connections, scene, model: { scene, devices, connections } };
}

const fakeTextures = () => {
  const made = [];
  const mk = () => {
    const t = new THREE.CanvasTexture({ width: 2, height: 2 });
    made.push(t);
    return t;
  };
  return { made, face: () => mk(), scale: () => mk(), rail: () => mk(), top: () => mk(), marker: () => mk(), tag: () => mk(), shadow: () => mk() };
};

function camera(view) {
  const cam = new THREE.PerspectiveCamera(38, 1.5, 0.02, 30);
  const pose = Lay.cameraPose(view, fixture.scene, { aspect: 1.5, fov: 38 });
  const S = Lay.MM_TO_SCENE;
  cam.position.set(pose.position.x * S, pose.position.y * S, pose.position.z * S);
  cam.lookAt(pose.target.x * S, pose.target.y * S, pose.target.z * S);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}
function pick(graph, cam, mm) {
  graph.root.updateMatrixWorld(true);
  const v = new THREE.Vector3(mm.x, mm.y, mm.z).multiplyScalar(Lay.MM_TO_SCENE).project(cam);
  const rc = new THREE.Raycaster();
  rc.setFromCamera({ x: v.x, y: v.y }, cam);
  const hit = rc.intersectObjects(graph.pickables(), false)[0];
  return hit ? { type: hit.object.userData.kind, id: hit.object.userData.id } : null;
}

test("parseCssColor: rgb, rgba, color(srgb), Hex", () => {
  assert.equal(T.parseCssColor("rgb(31, 78, 121)"), "#1f4e79");
  assert.equal(T.parseCssColor("rgb(31 78 121 / 50%)"), "#1f4e79");
  assert.equal(T.parseCssColor("rgba(255, 0, 0, 0.5)"), "#ff0000");
  assert.equal(T.parseCssColor("color(srgb 1 0.5 0)"), "#ff8000");
  assert.equal(T.parseCssColor("#abc"), "#aabbcc");
  assert.equal(T.parseCssColor("#AABBCC"), "#aabbcc");
  assert.equal(T.parseCssColor("oklch(0.5 0.1 200)"), null);
  assert.equal(T.parseCssColor(""), null);
  assert.equal(T.parseCssColor(undefined), null);
});

test("readPalette: löst jede Variable über die berechnete Farbe auf, fehlende Variable → Rückfall", () => {
  const values = { "--card": "rgb(10, 20, 30)", "--text": "color(srgb 1 1 1)", "--cable-daten": "rgb(1, 2, 3)", "--type-switch": "rgb(4, 5, 6)" };
  const probes = [];
  const doc = {
    defaultView: {
      getComputedStyle: (el) => {
        if (el === doc.documentElement) return { getPropertyValue: (n) => (n in values ? "x" : "") };
        const m = /var\((--[\w-]+)\)/.exec(el.style.color || "");
        return { color: m ? values[m[1]] : "" };
      },
    },
    documentElement: {},
    createElement: () => {
      const el = { hidden: false, style: { color: "" }, remove() { this.removed = true; } };
      probes.push(el);
      return el;
    },
  };
  const host = { ownerDocument: doc, appendChild() {} };
  const pal = T.readPalette(host);
  assert.equal(pal.card, "#0a141e");
  assert.equal(pal.text, "#ffffff");
  assert.equal(pal.purposes.daten, "#010203");
  assert.equal(pal.types.switch, "#040506");
  assert.equal(pal.muted, T.DEFAULT_PALETTE.muted, "fehlende Variable: Rückfallwert");
  assert.equal(pal.purposes.strom_a, T.DEFAULT_PALETTE.purposes.strom_a);
  assert.equal(probes[0].removed, true, "Probe wird wieder entfernt");
});

test("buildSceneGraph: Objektzahlen, Rahmen, Kabel je Verbindung, Geräte je Gerät", () => {
  const tex = fakeTextures();
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, tex);
  const st = g.stats();
  assert.equal(st.devices, 4);
  assert.equal(st.cables, 4);
  assert.equal(tex.made.length, 4 * 2 + 2 + 4 + 1, "zwei Flächen je Gerät + HE-Zahlen + Lochraster + eine Marke je Kabelzweck + Schatten");
  assert.equal(st.textures, tex.made.length);
  assert.ok(st.geometries > 10 && st.materials > 10);
  assert.equal(g.root.scale.x, Lay.MM_TO_SCENE);
  assert.ok(g.pickables().length >= 8, "4 Geräte + 4 Klickröhren (+ Marken)");
  assert.equal(g.pickables().filter((o) => o.userData.kind === "device").length, 4);
  for (const [id, mesh] of g.deviceMeshes) {
    const box = fixture.scene.boxes.find((b) => b.id === id);
    assert.equal(mesh.userData.kind, "device");
    assert.ok(Math.abs(mesh.position.y - box.center.y) < 0.01);
    assert.ok(Array.isArray(mesh.material) && mesh.material.length === 3, "Gehäuse, Vorderfläche, Rückfläche");
    mesh.geometry.computeBoundingBox();
    const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    assert.ok(Math.abs(size.x - box.widthMm) < 0.01 && Math.abs(size.z - box.depthMm) < 0.01);
  }
  // Namensschilder: je eingebautem Gerät eines, von vorn und von hinten lesbar (nur im einzelnen Schrank, nicht im Raum)
  const tagged = fakeTextures();
  const t = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, tagged, { tags: 300 });
  assert.equal(tagged.made.length, tex.made.length + 4);
  t.dispose();
  const room = fakeTextures();
  T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, room, { floor: false }).dispose();
  assert.equal(room.made.length, tex.made.length - 1, "der Raum hat seinen eigenen Boden");
  // ohne Texturen: Flächen einfarbig, keine Texturen
  const plain = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, null);
  assert.equal(plain.stats().textures, 0);
  plain.dispose();
  g.dispose();
});

test("Klick: Gerät und Kabel werden getroffen, leerer Raum nicht", () => {
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, fakeTextures());
  const cam = camera("front");
  const leer = fixture.scene.boxes.find((b) => b.name === "LEER");
  assert.deepEqual(pick(g, cam, { x: 0, y: leer.center.y, z: leer.faceZ.front }), { type: "device", id: leer.id });
  // Kabel 1 (SW → SRV, beide vorn): senkrechte Strecke im Kanal
  const k = fixture.scene.cables.find((c) => c.id === 1);
  let best = null;
  for (let i = 1; i < k.points.length; i++) {
    const a = k.points[i - 1], b = k.points[i];
    const len = Math.abs(b.y - a.y);
    if (a.x === b.x && a.z === b.z && len > 20 && (!best || len > best.len)) best = { len, mid: { x: a.x, y: (a.y + b.y) / 2, z: a.z } };
  }
  assert.ok(best, "Kanalstrecke gefunden");
  assert.deepEqual(pick(g, cam, best.mid), { type: "cable", id: 1 });
  assert.equal(pick(g, cam, { x: -900, y: 1200, z: 900 }), null);
  // ausgeblendeter Zweck ist nicht mehr anklickbar
  g.setHidden(new Set(["daten"]));
  assert.notDeepEqual(pick(g, cam, best.mid), { type: "cable", id: 1 });
  assert.equal(g.pickables().filter((o) => o.userData.kind === "cable" && o.userData.id === 1).length, 0, "ausgeblendetes Kabel nicht mehr anklickbar");
  assert.equal(g.cables.get(1).visible.visible, false);
  assert.equal(g.cables.get(2).visible.visible, true);
  g.setHidden(new Set());
  assert.equal(g.cables.get(1).visible.visible, true);
  g.dispose();
});

test("Auswahl: Gerät → Hülle um das Gerät, Kabel → Klickbalken und Markierung beider Enden; Abwählen räumt auf", () => {
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, null);
  const overlay = () => g.root.children.filter((o) => o.isMesh && o.geometry.type === "BoxGeometry" && o.material.transparent && !o.userData.kind);
  const [selBox] = overlay();
  assert.ok(selBox, "Hülle vorhanden");
  assert.equal(selBox.visible, false);
  const srv = fixture.scene.boxes.find((b) => b.name === "SRV");
  g.setSelection({ type: "device", id: srv.id });
  assert.equal(selBox.visible, true);
  assert.ok(Math.abs(selBox.position.y - srv.center.y) < 0.01);
  assert.ok(selBox.scale.x > srv.widthMm && selBox.scale.z > srv.depthMm);
  g.setSelection({ type: "cable", id: 1 });
  assert.equal(selBox.visible, false);
  assert.equal(g.cables.get(1).hit.visible, true);
  const ends = g.root.children.filter((o) => o.isMesh && o.renderOrder === 10);
  assert.equal(ends.length, 2);
  assert.ok(ends.every((e) => e.visible), "beide Enden markiert");
  // Kabel nach außerhalb: nur ein Ende
  g.setSelection({ type: "cable", id: 4 });
  assert.equal(ends.filter((e) => e.visible).length, 1);
  // Ein gewähltes Kabel ist zu sehen, auch wenn sein Zweck ausgeblendet ist – ab Werk sind es alle.
  g.setHidden(new Set(["management", "daten"]));
  assert.equal(ends.filter((e) => e.visible).length, 1);
  assert.equal(g.cables.get(4).visible.visible, true);
  assert.equal(g.cables.get(1).visible.visible, false);
  g.setHidden(new Set());
  g.setSelection(null);
  assert.equal(g.cables.get(4).hit.visible, false);
  assert.equal(ends.filter((e) => e.visible).length, 0);
  g.setSelection({ type: "unsinn", id: 1 });
  assert.equal(selBox.visible, false);
  g.dispose();
});

test("dispose: alle Geometrien, Materialien und Texturen werden freigegeben, der Graph ist leer", () => {
  const tex = fakeTextures();
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, tex);
  const seen = { geometry: new Set(), material: new Set(), texture: new Set() };
  let nGeo = 0, nMat = 0;
  g.root.traverse((o) => {
    if (o.geometry && !seen.geometry.has(o.geometry)) {
      seen.geometry.add(o.geometry);
      o.geometry.addEventListener("dispose", () => nGeo++);
    }
    for (const m of [].concat(o.material || [])) {
      if (seen.material.has(m)) continue;
      seen.material.add(m);
      m.addEventListener("dispose", () => nMat++);
    }
  });
  let nTex = 0;
  tex.made.forEach((t) => t.addEventListener("dispose", () => nTex++));
  g.dispose();
  assert.equal(nGeo, seen.geometry.size, "jede Geometrie");
  assert.equal(nMat, seen.material.size, "jedes Material");
  assert.equal(nTex, tex.made.length, "jede Textur");
  assert.equal(g.root.children.length, 0);
});

test("Neuaufbau (Theme-Wechsel): zweiter Graph aus anderer Palette, der erste bleibt unberührt freigebbar", () => {
  const dark = { ...T.DEFAULT_PALETTE, card: "#1d242d", body: "#14191f", text: "#eef0ea", rk: { ...T.DEFAULT_PALETTE.rk, plate: "#333a41" } };
  const a = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, null);
  const b = T.buildSceneGraph(fixture.model, dark, null);
  const colorOf = (g, id) => g.deviceMeshes.get(id).material[0].color.getHexString();
  const id = fixture.devices[0].id;
  assert.notEqual(colorOf(a, id), colorOf(b, id));
  a.dispose();
  b.dispose();
});

test("Szene ohne Geräte und ohne Kabel baut sich", () => {
  const scene = Lay.buildScene({ height_u: 4 }, [], []);
  const g = T.buildSceneGraph({ scene, devices: [], connections: [] }, T.DEFAULT_PALETTE, null);
  assert.equal(g.stats().devices, 0);
  assert.equal(g.pickables().length, 0);
  g.dispose();
});

test("Kabel sind Röhren: Strichmuster zerlegt den Weg, Marke mit Kurzzeichen je Kabel, Klickröhre dicker als die sichtbare", () => {
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, null);
  const PD = globalThis.dokuRackModel.PURPOSE_DASH;
  for (const id of [1, 2, 3, 4]) {
    const k = fixture.scene.cables.find((c) => c.id === id);
    const expect = Lay.cableTubes(k.points, { dash: PD[k.purpose] || "", stub: !!k.stub });
    assert.equal(g.cables.get(id).visible.geometry.index.count, expect.indices.length, "Röhrennetz aus cableTubes");
    g.cables.get(id).hit.geometry.computeBoundingBox();
    g.cables.get(id).visible.geometry.computeBoundingBox();
    const vis = g.cables.get(id).visible.geometry.boundingBox.getSize(new THREE.Vector3());
    const hit = g.cables.get(id).hit.geometry.boundingBox.getSize(new THREE.Vector3());
    assert.ok(hit.x >= vis.x && hit.y >= vis.y && hit.z >= vis.z, "Klickröhre ist mindestens so groß");
    assert.ok(g.cables.get(id).marker, "Marke vorhanden");
  }
  assert.ok(g.cables.get(2).visible.geometry.index.count > g.cables.get(1).visible.geometry.index.count / 4, "gestrichelt: mehr Stücke");
  g.setHidden(new Set(["storage"]));
  assert.equal(g.cables.get(2).marker.visible, false, "Marke folgt der Legende");
  g.dispose();
});

test("Ansicht Oben: Flächen ohne Schrift, Namensschilder auf den Oberseiten; zurück stellt alles wieder her", () => {
  const tex = fakeTextures();
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, tex);
  const before = tex.made.length;
  const m = g.deviceMeshes.get(fixture.devices[0].id);
  const live = m.material;
  g.setTopMode(true);
  assert.notEqual(m.material, live);
  assert.equal(m.material[1], m.material[2], "Vorder- und Rückfläche ohne Textur");
  assert.equal(tex.made.length, before + fixture.devices.length, "ein Namensschild je Gerät, erst jetzt gezeichnet");
  const tops = g.root.children.filter((o) => o.isMesh && o.rotation.x === -Math.PI / 2 && o.geometry.type === "PlaneGeometry" && o.position.y > 0);
  assert.equal(tops.length, fixture.devices.length);
  assert.ok(tops.every((t) => t.visible));
  g.setTopMode(false);
  assert.equal(m.material, live);
  assert.ok(tops.every((t) => !t.visible));
  g.setTopMode(true);
  assert.equal(tex.made.length, before + fixture.devices.length, "zweiter Wechsel zeichnet nichts neu");
  g.dispose();
});

test("Auswahl eines Geräts: Umrisslinie (zwölf Kantenbalken) folgt dem Gerät, die alte Geometrie wird frei gegeben", () => {
  const g = T.buildSceneGraph(fixture.model, T.DEFAULT_PALETTE, null);
  const outline = g.root.children.find((o) => o.isMesh && o.renderOrder === 9);
  assert.ok(outline && outline.visible === false);
  const [a, b] = fixture.scene.boxes;
  g.setSelection({ type: "device", id: a.id });
  assert.equal(outline.visible, true);
  assert.equal(outline.geometry.index.count, 12 * 36, "zwölf Balken");
  const first = outline.geometry;
  let freed = 0;
  first.addEventListener("dispose", () => freed++);
  g.setSelection({ type: "device", id: b.id });
  assert.notEqual(outline.geometry, first);
  assert.equal(freed, 1, "alte Umrissgeometrie frei gegeben");
  g.setSelection(null);
  assert.equal(outline.visible, false);
  g.dispose();
});

test("open3d: Einpassen auf den bestückten Bereich (nur wenn nützlich), Ansichtswechsel setzt den Oben-Modus", () => {
  const src = fs.readFileSync(path.join(PUB, "racks-3d.js"), "utf8");
  assert.match(src, /setFit\(next\)/);
  assert.match(src, /focus: fit === "focus"/);
  assert.match(src, /graph\.setTopMode\(viewKey === "top"\)/);
});
