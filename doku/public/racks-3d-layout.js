// racks-3d-layout.js — Rechenteil der 3D-Schrankansicht (Schrank Stufe 3, 2026-12-19), ohne three.js
// und ohne DOM: im Browser `window.dokuRack3dLayout`, in Node `require`.
//
// Alle Maße in Millimetern. Koordinaten: x nach rechts (von vorn gesehen), y nach oben (Boden = 0),
// z zur Vorderseite des Schranks (+z = vorn, -z = hinten); der Schrank steht mittig um x = 0, z = 0.
// racks-3d.js rechnet mit MM_TO_SCENE (0,001 = Meter) in Szenenkoordinaten um und zeichnet nur noch.
//
// Inhalt:
//   rackFrame(rack)                         Schrankgehäuse, HE-Skala, Schienenebenen
//   deviceBox(device, frame)                Quader eines Geräts (Höhe nach HE, Tiefe, Einbauseite)
//   devicePortPoints(device, box)           Port-Punkte an der Gerätefläche (aus portPositions der Bibliothek)
//   buildScene(rack, devices, connections)  alles zusammen + Kabelwege über die seitlichen Kabelkanäle
//   cameraPose(view, scene, opts)           Kameraposen Schräg/Vorn/Hinten/Seite/Oben
//   nameTags(devices, boxes)                Namensschilder links neben dem Schrank, wie in 2D
//   faceTexture(box, device, ports, face)   Beschriftung/Ports einer Fläche in Bildpunkten (Canvas-Textur)
//   deviceList / deviceSummary / ...        Texte für Geräteliste und Auswahlleiste
"use strict";

(function (root) {
  const isNode = typeof module !== "undefined" && module.exports;
  const M = isNode ? require("./racks-model.js") : root.dokuRackModel;
  const L = isNode ? require("./racks-library.js") : root.dokuRackLibrary;
  const SH = isNode ? require("./racks-shelf.js") : root.dokuRackShelf;
  const ST = isNode ? require("./racks-stage.js") : root.dokuRackStage;

  const UNIT_MM = 44.45; // 1 HE
  const FACE_W_MM = 482.6; // 19"-Blende
  const RACK_W_MM = 600; // Außenbreite des Schranks
  const FRAME_MM = 40; // Sockel unten / Deckel oben
  const SETBACK_MM = 30; // Einbauebene der Schienen hinter der Schrankkante
  const DEFAULT_RACK_DEPTH_MM = 1000; // Schranktiefe unbekannt
  const DEFAULT_DEVICE_DEPTH_MM = 350; // Gerätetiefe unbekannt
  const LEAD_MM = 18; // Kabel verlässt den Port so weit senkrecht zur Fläche
  const LANE_START_MM = 5.5; // erste Spur im Kabelkanal, vom Rand der 19"-Ebene aus
  const LANE_PITCH_MM = 6; // Abstand der Spuren im Kabelkanal, größer als der Röhrendurchmesser (2 · TUBE_R_MM)
  const LANES_PER_ROW = 3; // zwischen Schiene und Holm (POST_MM) passen drei nebeneinander, die übrigen liegen dahinter
  const POST_MM = 36; // Breite der Holme an den Schrankecken
  const TAG_GAP_MM = 10; // Luft zwischen Schrank und Namensschild
  const STUB_OUT_MM = 90; // Stummel eines Kabels nach außerhalb ragt so weit über die Außenwand
  const MM_TO_SCENE = 0.001;
  const GAP_MM = 1; // Fuge zwischen zwei Geräten
  const CABLE_R_MM = 4; // halbe Kantenlänge des Kabelquerschnitts (Kabel = Balken mit quadratischem Querschnitt)
  const HIT_R_MM = 8; // unsichtbarer, dickerer Balken zum Anklicken
  const DASH_UNIT_MM = 8; // eine Einheit des Strichmusters (PURPOSE_DASH) in Millimetern
const TUBE_R_MM = 2.6; // Radius der Kabelröhre (Durchmesser kleiner als der Spurabstand)
const TUBE_BEND_MM = 16; // Biegeradius an den Ecken der Kabelwege
const TUBE_RADIAL = 8; // Ecken im Röhrenquerschnitt
const BEVEL_MM = 2.2; // abgeflachte Gerätekanten
const PICK_R_MM = 7; // unsichtbare, dickere Röhre zum Anklicken und für die Auswahl-Markierung
const OUTLINE_MM = 2; // halbe Dicke der Umrisslinie einer Auswahl

  const VIEWS = [
    { key: "iso", label: "Schräg" },
    { key: "front", label: "Vorn" },
    { key: "rear", label: "Hinten" },
    { key: "side", label: "Seite" },
    { key: "top", label: "Oben" },
  ];

  const r2 = (n) => Math.round(n * 100) / 100;
  const pt = (x, y, z) => ({ x: r2(x), y: r2(y), z: r2(z) });

  // ---------------------------------------------------------------- Schrank

  function rackFrame(rack) {
    const heightU = Math.max(1, Number(rack && rack.height_u) || 1);
    const depthKnown = Number.isInteger(rack && rack.depth_mm) && rack.depth_mm > 0;
    const depthMm = depthKnown ? rack.depth_mm : DEFAULT_RACK_DEPTH_MM;
    const heightMm = heightU * UNIT_MM + 2 * FRAME_MM;
    const marks = [];
    // HE 1 ist OBEN (wie in der 2D-Ansicht und im Feld „Position, von oben gezählt"), y läuft von unten nach oben.
    for (let u = 1; u <= heightU; u++) marks.push({ u, y: r2(FRAME_MM + (heightU - u) * UNIT_MM + UNIT_MM / 2) });
    return {
      heightU,
      widthMm: RACK_W_MM,
      depthMm,
      depthKnown,
      heightMm,
      innerWidthMm: FACE_W_MM,
      frameMm: FRAME_MM,
      unitMm: UNIT_MM,
      railFrontZ: r2(depthMm / 2 - SETBACK_MM),
      railRearZ: r2(-depthMm / 2 + SETBACK_MM),
      marks,
    };
  }

  // Unterkante der HE u. Gezählt wird von OBEN (HE 1 = oberste), wie in 2D; `heightU` = Höhe des Schranks.
  function unitBottomMm(u, heightU) {
    return FRAME_MM + (heightU - u) * UNIT_MM;
  }

  // ---------------------------------------------------------------- Geräte

  // Fachboden (2026-12-20): in 3D nur die Platte unten in seinen HE, über die Nutzbreite und seine Tiefe.
  // Tischgerät: eigener Körper auf der Platte, Lage in mm von links (Blick von vorn), an der Bodenvorderkante.
  function shelfBox(device, frame) {
    const box = deviceBox({ ...device, shelf_id: null }, frame, null, true);
    const plate = SH.PLATE_MM;
    const yMin = box.yMin;
    const widthMm = SH.shelfGeometry(device).widthMm;
    return {
      ...box, shelf: true, widthMm, heightMm: plate, xMin: r2(-widthMm / 2), xMax: r2(widthMm / 2),
      yMax: r2(yMin + plate), center: pt(0, yMin + plate / 2, box.center.z), plateTop: r2(yMin + plate),
    };
  }

  function deskBox(device, frame, shelfBx) {
    const lay = L.portPositions(device);
    const dims = SH.deskDims(device);
    const widthMm = dims.w || 200;
    const heightMm = Math.min(dims.h || 40, Math.max(10, shelfBx.heightU * UNIT_MM - SH.PLATE_MM - GAP_MM));
    const depthMm = Math.min(dims.d || 150, shelfBx.depthMm);
    const xMin = -shelfBx.widthMm / 2 + (Number(device.shelf_x_mm) || 0);
    const yMin = shelfBx.plateTop;
    const side = shelfBx.side;
    // Tischgerät steht vorn an der Kante des Bodens (Einbauseite des Bodens)
    const zMax = side === "rear" ? shelfBx.zMin + depthMm : shelfBx.zMax;
    const zMin = zMax - depthMm;
    return {
      id: device.id, name: device.name, type: device.type, side, heightU: shelfBx.heightU, positionU: shelfBx.positionU,
      widthMm, heightMm, depthMm, depthKnown: !!dims.d, clamped: false, half: true, desk: true,
      xMin: r2(xMin), xMax: r2(xMin + widthMm), yMin: r2(yMin), yMax: r2(yMin + heightMm), zMin: r2(zMin), zMax: r2(zMax),
      center: pt(xMin + widthMm / 2, yMin + heightMm / 2, (zMin + zMax) / 2),
      faceZ: { front: r2(zMax), rear: r2(zMin) },
      layout: lay,
    };
  }

  function deviceBox(device, frame, _shelf = null, raw = false) {
    if (!raw && SH && SH.isShelf(device)) return shelfBox(device, frame);
    const side = M.sideOf(device);
    const lay = L.portPositions(device);
    const model = device.library_model ? L.findModel(device.library_model) : null;
    const heightU = Math.max(1, Number(device.height_u) || 1);
    const widthMm = lay.widthMm || FACE_W_MM;
    const heightMm = heightU * UNIT_MM - GAP_MM;
    let depthMm = [device.depth_mm, model && model.depth_mm].find((v) => Number.isInteger(v) && v > 0);
    const depthKnown = depthMm !== undefined;
    if (!depthKnown) depthMm = DEFAULT_DEVICE_DEPTH_MM;
    const maxDepth = frame.depthMm - SETBACK_MM - 10;
    const clamped = depthMm > maxDepth;
    if (clamped) depthMm = maxDepth;
    // Ein Gerät über mehrere HE reicht von position_u nach UNTEN; seine Unterkante ist die Unterkante der letzten HE.
    const yMin = unitBottomMm(device.position_u + heightU - 1, frame.heightU) + GAP_MM / 2;
    const yMax = yMin + heightMm;
    const zMax = side === "rear" ? frame.railRearZ + depthMm : frame.railFrontZ;
    const zMin = zMax - depthMm;
    return {
      id: device.id,
      name: device.name,
      type: device.type,
      side,
      heightU,
      positionU: device.position_u,
      widthMm,
      heightMm,
      depthMm,
      depthKnown,
      clamped,
      half: widthMm < FACE_W_MM - 1,
      xMin: r2(-widthMm / 2),
      xMax: r2(widthMm / 2),
      yMin: r2(yMin),
      yMax: r2(yMax),
      zMin: r2(zMin),
      zMax: r2(zMax),
      center: pt(0, (yMin + yMax) / 2, (zMin + zMax) / 2),
      // Die Fläche, die zur Schrankseite „front" (+z) bzw. „rear" (-z) zeigt.
      faceZ: { front: r2(zMax), rear: r2(zMin) },
      layout: lay,
    };
  }

  // Port-Punkte auf den Flächen eines Geräts. `rackFace` = Schrankseite, zu der die Fläche zeigt.
  // portPositions liefert x „so wie man die Fläche ansieht": von vorn gesehen ist links = -x, von hinten
  // gesehen links = +x. y läuft von oben (0) nach unten (1).
  function devicePortPoints(device, box) {
    const kindOf = new Map((device.ports || []).map((p) => [p.id, p]));
    return box.layout.ports.map((pl) => {
      const sign = pl.rackFace === "front" ? 1 : -1;
      const port = kindOf.get(pl.portId) || {};
      return {
        portId: pl.portId,
        portNumber: pl.portNumber,
        kind: pl.kind,
        label: port.label || "",
        // Was in der Buchse steht, wie in 2D: der Kurzname der Vorlage oder die Nummer.
        nr: pl.short ? L.chipLabel(pl.short) : pl.kind === "sfp" ? `S${pl.index + 1}` : pl.kind === "rj45" ? String(pl.portNumber) : "",
        deviceId: device.id,
        rackFace: pl.rackFace,
        normalZ: pl.rackFace === "front" ? 1 : -1,
        x: r2(box.center.x + sign * (pl.x - 0.5) * box.widthMm),
        y: r2(box.yMax - pl.y * box.heightMm),
        z: box.faceZ[pl.rackFace],
        // Lage und Größe auf der Fläche (Anteile, von außen gesehen) für die Textur
        u: pl.x,
        v: pl.y,
        w: pl.w,
        h: pl.h,
      };
    });
  }

  // ---------------------------------------------------------------- Kabelwege

  // Greedy-Spurvergabe nach Intervallen (wie racks-cables.js assignTracks): jedes Kabel bekommt eine
  // Spur, solange sich die senkrechten Strecken überschneiden.
  function assignLanes(items, minGap) {
    const ends = [];
    const sorted = [...items].sort((a, b) => a.y1 - b.y1 || a.y2 - b.y2 || a.id - b.id);
    for (const it of sorted) {
      let t = ends.findIndex((end) => end + minGap < it.y1);
      if (t < 0) {
        t = ends.length;
        ends.push(it.y2);
      } else ends[t] = it.y2;
      it.lane = t;
    }
    return ends.length;
  }

  // Doppelte und auf einer Geraden liegende Zwischenpunkte entfernen.
  function simplify(points) {
    const out = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (last && last.x === p.x && last.y === p.y && last.z === p.z) continue;
      out.push(p);
    }
    for (let i = out.length - 2; i > 0; i--) {
      const a = out[i - 1];
      const b = out[i];
      const c = out[i + 1];
      const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
      const vx = c.x - b.x, vy = c.y - b.y, vz = c.z - b.z;
      const cross = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const dot = ux * vx + uy * vy + uz * vz;
      if (Math.abs(cross[0]) < 1e-6 && Math.abs(cross[1]) < 1e-6 && Math.abs(cross[2]) < 1e-6 && dot > 0) out.splice(i, 1);
    }
    return out;
  }

  function polylineLength(points) {
    let len = 0;
    for (let i = 1; i < points.length; i++) {
      len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y, points[i].z - points[i - 1].z);
    }
    return r2(len);
  }

  // Kabel: Port → senkrecht aus der Fläche → zur Bündellinie des Geräts (knapp über der Unterkante, je
  // Kabel eine eigene Höhe) → waagerecht zum seitlichen Kabelkanal → im Kanal senkrecht auf die Höhe
  // des anderen Geräts → zurück zum Port. Kabel nach außerhalb enden als Stummel rechts bzw. links.
  function routeCables(frame, boxes, ports, connections) {
    const boxOf = new Map(boxes.map((b) => [b.id, b]));
    const portById = new Map(ports.map((p) => [p.portId, p]));
    const bundleCount = new Map();
    const bundleY = (deviceId) => {
      const box = boxOf.get(deviceId);
      const n = bundleCount.get(deviceId) || 0;
      bundleCount.set(deviceId, n + 1);
      return Math.min(box.yMax - 2, box.yMin + 4 + (n % 10) * 3.2);
    };
    const chanZ = (face) => (face === "front" ? frame.railFrontZ + 10 : frame.railRearZ - 10);
    const half = frame.innerWidthMm / 2;

    const cables = [];
    for (const c of connections || []) {
      const A = portById.get(c.port_a_id);
      const B = portById.get(c.port_b_id);
      if (!A && !B) continue;
      const a = A || B;
      const b = A ? B || null : null;
      const aY = bundleY(a.deviceId);
      const bY = b ? bundleY(b.deviceId) : null;
      const avgX = b ? (a.x + b.x) / 2 : a.x;
      const side = avgX < 0 ? "left" : "right";
      cables.push({
        id: c.id,
        purpose: M.effectivePurpose(c),
        a,
        b,
        aY,
        bY,
        side,
        y1: Math.min(aY, bY === null ? aY : bY),
        y2: Math.max(aY, bY === null ? aY : bY),
        conn: c,
      });
    }

    // Spuren je Seite; Stummel nach außen brauchen keinen Kanal.
    for (const side of ["left", "right"]) {
      assignLanes(cables.filter((k) => k.side === side && k.b), 4);
    }

    return cables.map((k) => {
      const sign = k.side === "left" ? -1 : 1;
      const lane = k.b ? k.lane : 0;
      const xc = sign * (half + LANE_START_MM + (lane % LANES_PER_ROW) * LANE_PITCH_MM);
      const zRow = Math.floor(lane / LANES_PER_ROW) * LANE_PITCH_MM;
      const leadA = pt(k.a.x, k.a.y, k.a.z + k.a.normalZ * LEAD_MM);
      const pts = [pt(k.a.x, k.a.y, k.a.z), leadA, pt(k.a.x, k.aY, leadA.z)];
      let stub = null;
      if (k.b) {
        const leadB = pt(k.b.x, k.b.y, k.b.z + k.b.normalZ * LEAD_MM);
        const zcA = chanZ(k.a.rackFace) + (k.a.rackFace === "front" ? -zRow : zRow);
        const zcB = chanZ(k.b.rackFace) + (k.b.rackFace === "front" ? -zRow : zRow);
        pts.push(pt(xc, k.aY, leadA.z), pt(xc, k.aY, zcA));
        if (zcA !== zcB || k.aY !== k.bY) {
          pts.push(pt(xc, k.bY, zcA));
          pts.push(pt(xc, k.bY, zcB));
        }
        pts.push(pt(xc, k.bY, leadB.z), pt(k.b.x, k.bY, leadB.z), leadB, pt(k.b.x, k.b.y, k.b.z));
      } else {
        const xOut = sign * (frame.widthMm / 2 + STUB_OUT_MM);
        stub = pt(xOut, k.aY, leadA.z);
        pts.push(stub);
      }
      const points = simplify(pts);
      return {
        id: k.id,
        purpose: k.purpose,
        portA: k.a.portId,
        portB: k.b ? k.b.portId : null,
        deviceA: k.a.deviceId,
        deviceB: k.b ? k.b.deviceId : null,
        external: !k.b,
        side: k.side,
        lane,
        stub,
        points,
        lengthMm: polylineLength(points),
      };
    });
  }

  // ---------------------------------------------------------------- Kabel als Balken

  // Strichmuster ("8 3 2 3") als Zahlenliste; ungerade Länge wird wiederholt (wie bei SVG).
  function parseDash(str) {
    const list = String(str || "").split(/\s+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    return list.length % 2 ? list.concat(list) : list;
  }

  // Der Kabelweg (achsparallele Strecken) als Liste von Balken { min, max } mit Kantenlänge 2·r. Mit
  // Strichmuster nur die „an"-Stücke, das Muster läuft über Ecken hinweg durch. An Ecken und Enden ragt
  // der Balken um r über den Punkt, damit die Stücke ohne Lücke aneinanderstoßen.
  function cableBoxes(points, r, dash, unit) {
    const pattern = parseDash(dash);
    const u = unit || DASH_UNIT_MM;
    const boxes = [];
    let phase = 0;
    let remaining = pattern.length ? pattern[0] * u : Infinity;
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1];
      const q = points[i];
      const len = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
      if (len < 1e-9) continue;
      const dir = { x: (q.x - p.x) / len, y: (q.y - p.y) / len, z: (q.z - p.z) / len };
      let t = 0;
      while (t < len - 1e-9) {
        const step = Math.min(remaining, len - t);
        if (!pattern.length || phase % 2 === 0) {
          const t0 = t === 0 ? -r : t;
          const t1 = t + step >= len - 1e-9 ? len + r : t + step;
          const a = { x: p.x + dir.x * t0, y: p.y + dir.y * t0, z: p.z + dir.z * t0 };
          const b = { x: p.x + dir.x * t1, y: p.y + dir.y * t1, z: p.z + dir.z * t1 };
          const grow = (axis) => (Math.abs(dir[axis]) > 0.5 ? 0 : r);
          boxes.push({
            min: { x: r2(Math.min(a.x, b.x) - grow("x")), y: r2(Math.min(a.y, b.y) - grow("y")), z: r2(Math.min(a.z, b.z) - grow("z")) },
            max: { x: r2(Math.max(a.x, b.x) + grow("x")), y: r2(Math.max(a.y, b.y) + grow("y")), z: r2(Math.max(a.z, b.z) + grow("z")) },
          });
        }
        t += step;
        if (pattern.length) {
          remaining -= step;
          if (remaining <= 1e-9) {
            phase = (phase + 1) % pattern.length;
            remaining = pattern[phase] * u;
          }
        }
      }
    }
    return boxes;
  }

  // Balken → Dreiecksnetz (je Balken 24 Ecken mit Normalen, 36 Indizes), reine Zahlenfelder.
  function boxesToMesh(boxes) {
    const positions = new Float32Array(boxes.length * 72);
    const normals = new Float32Array(boxes.length * 72);
    const indices = new Uint32Array(boxes.length * 36);
    const faces = [
      // Normale, vier Ecken (gegen den Uhrzeigersinn von außen gesehen)
      [[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]],
      [[-1, 0, 0], [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]]],
      [[0, 1, 0], [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]]],
      [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
      [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]],
      [[0, 0, -1], [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]],
    ];
    boxes.forEach((b, bi) => {
      faces.forEach(([n, corners], fi) => {
        const v0 = bi * 24 + fi * 4;
        corners.forEach((c, ci) => {
          const o = (v0 + ci) * 3;
          positions[o] = c[0] ? b.max.x : b.min.x;
          positions[o + 1] = c[1] ? b.max.y : b.min.y;
          positions[o + 2] = c[2] ? b.max.z : b.min.z;
          normals[o] = n[0];
          normals[o + 1] = n[1];
          normals[o + 2] = n[2];
        });
        const i0 = bi * 36 + fi * 6;
        indices.set([v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3], i0);
      });
    });
    return { positions, normals, indices };
  }

  // ---------------------------------------------------------------- Farben (rein, für die Gerätetöne)

  const INK_LIGHT = "#f5f7f9"; // Schrift auf dunkler Blende
  const INK_DARK = "#0b0f14"; // Schrift auf heller Fläche
  const BLACK = "#000000";

  const hexToRgb = (h) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(h || ""));
    const n = m ? parseInt(m[1], 16) : 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const rgbToHex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
  // t = Anteil von b (0 → a, 1 → b)
  function mixHex(a, b, t) {
    const x = hexToRgb(a);
    const y = hexToRgb(b);
    return rgbToHex(x.map((v, i) => v + (y[i] - v) * t));
  }
  // Relative Helligkeit 0..1 (WCAG)
  function luminance(hex) {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const [r, g, b] = hexToRgb(hex);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function contrast(a, b) {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  // Gedeckte Töne je Geräteart aus den Palettenfarben: Gehäuse (heller), Frontblende (dunkler), Schrift
  // (hell oder dunkel, je nachdem, was auf der Blende besser lesbar ist), Buchsenmulde und -rahmen.
  // `pal` = { muted, ... } aus den CSS-Variablen, `dark` = dunkles Theme.
  function deviceTones(typeHex, pal, dark) {
    const grey = mixHex(pal.muted, typeHex, 0.2);
    const chassis = dark ? mixHex(grey, BLACK, 0.18) : mixHex(grey, "#ffffff", 0.12);
    const front = dark ? mixHex(typeHex, BLACK, 0.7) : mixHex(typeHex, BLACK, 0.66);
    const ink = contrast(INK_LIGHT, front) >= contrast(INK_DARK, front) ? INK_LIGHT : INK_DARK;
    return {
      chassis,
      front,
      ink,
      hole: mixHex(front, BLACK, 0.55),
      socket: mixHex(front, ink, 0.55),
      edge: mixHex(front, ink, 0.28),
    };
  }

  // ---------------------------------------------------------------- Kabelröhren (rein)

  // Ecken des Kabelwegs abrunden: je Ecke ein Bogen (quadratische Bézierkurve) mit höchstens `radius`,
  // höchstens ein Drittel der anliegenden Strecken. Anfang und Ende bleiben unverändert.
  function roundPath(points, radius, steps) {
    const n = steps || 6;
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const v = points[i];
      if (i === 0 || i === points.length - 1) {
        out.push({ x: v.x, y: v.y, z: v.z });
        continue;
      }
      const a = points[i - 1];
      const c = points[i + 1];
      const la = Math.hypot(v.x - a.x, v.y - a.y, v.z - a.z);
      const lc = Math.hypot(c.x - v.x, c.y - v.y, c.z - v.z);
      const d = Math.min(radius, la / 3, lc / 3);
      if (d < 0.5) {
        out.push({ x: v.x, y: v.y, z: v.z });
        continue;
      }
      const p0 = { x: v.x + ((a.x - v.x) / la) * d, y: v.y + ((a.y - v.y) / la) * d, z: v.z + ((a.z - v.z) / la) * d };
      const p1 = { x: v.x + ((c.x - v.x) / lc) * d, y: v.y + ((c.y - v.y) / lc) * d, z: v.z + ((c.z - v.z) / lc) * d };
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const w0 = (1 - t) * (1 - t);
        const w1 = 2 * (1 - t) * t;
        const w2 = t * t;
        out.push({ x: p0.x * w0 + v.x * w1 + p1.x * w2, y: p0.y * w0 + v.y * w1 + p1.y * w2, z: p0.z * w0 + v.z * w1 + p1.z * w2 });
      }
    }
    return out;
  }

  // Weg in "an"-Stücke zerlegen (Strichmuster wie bei SVG: an, aus, an, …). Ohne Muster: ein Stück.
  // Rückgabe: Liste von Punktlisten (Stücke laufen über Ecken hinweg, ihre Enden sind interpoliert).
  function dashRuns(path, dash, unit) {
    const pattern = parseDash(dash);
    if (!pattern.length) return [path.map((p) => ({ ...p }))];
    const u = unit || DASH_UNIT_MM;
    const runs = [];
    let phase = 0;
    let remaining = pattern[0] * u;
    let cur = null;
    for (let i = 1; i < path.length; i++) {
      const p = path[i - 1];
      const q = path[i];
      const len = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
      if (len < 1e-9) continue;
      const at = (s) => ({ x: p.x + ((q.x - p.x) * s) / len, y: p.y + ((q.y - p.y) * s) / len, z: p.z + ((q.z - p.z) * s) / len });
      let t = 0;
      while (t < len - 1e-9) {
        const step = Math.min(remaining, len - t);
        const on = phase % 2 === 0;
        if (on) {
          if (!cur) {
            cur = [at(t)];
            runs.push(cur);
          }
          cur.push(at(t + step));
        }
        t += step;
        remaining -= step;
        if (remaining <= 1e-9) {
          if (on) cur = null;
          phase = (phase + 1) % pattern.length;
          remaining = pattern[phase] * u;
        }
      }
    }
    return runs.filter((r) => r.length > 1);
  }

  // Röhre entlang einer Punktliste (Parallel-Transport-Rahmen, runder Querschnitt, Endkappen).
  // Rückgabe wie boxesToMesh: positions, normals (Float32Array), indices (Uint32Array).
  function tubeMesh(points, radius, radial) {
    const R = Math.max(3, radial || TUBE_RADIAL);
    const pts = [];
    for (const p of points) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) > 1e-6) pts.push(p);
    }
    const n = pts.length;
    if (n < 2) return { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) };
    const norm = (v) => {
      const l = Math.hypot(v[0], v[1], v[2]) || 1;
      return [v[0] / l, v[1] / l, v[2] / l];
    };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const tangents = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      return norm([b.x - a.x, b.y - a.y, b.z - a.z]);
    });
    const positions = new Float32Array((n * R + 2 * (R + 1)) * 3);
    const normals = new Float32Array(positions.length);
    const indices = new Uint32Array((n - 1) * R * 6 + 2 * R * 3);
    let nrm = Math.abs(tangents[0][1]) < 0.9 ? norm(cross(tangents[0], [0, 1, 0])) : norm(cross(tangents[0], [1, 0, 0]));
    for (let i = 0; i < n; i++) {
      const t = tangents[i];
      nrm = norm([nrm[0] - dot(nrm, t) * t[0], nrm[1] - dot(nrm, t) * t[1], nrm[2] - dot(nrm, t) * t[2]]);
      const bin = cross(t, nrm);
      for (let k = 0; k < R; k++) {
        const ang = (k / R) * Math.PI * 2;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const nx = nrm[0] * c + bin[0] * s;
        const ny = nrm[1] * c + bin[1] * s;
        const nz = nrm[2] * c + bin[2] * s;
        const o = (i * R + k) * 3;
        positions[o] = pts[i].x + nx * radius;
        positions[o + 1] = pts[i].y + ny * radius;
        positions[o + 2] = pts[i].z + nz * radius;
        normals[o] = nx;
        normals[o + 1] = ny;
        normals[o + 2] = nz;
      }
    }
    let ii = 0;
    for (let i = 0; i < n - 1; i++) {
      for (let k = 0; k < R; k++) {
        const a = i * R + k;
        const b = i * R + ((k + 1) % R);
        const c = (i + 1) * R + k;
        const d = (i + 1) * R + ((k + 1) % R);
        indices.set([a, b, c, b, d, c], ii);
        ii += 6;
      }
    }
    // Endkappen: Mittelpunkt + eigener Ring mit Achsen-Normale
    const cap = (i, sign) => {
      const base = n * R + (sign < 0 ? 0 : R + 1);
      const t = tangents[i];
      const o = base * 3;
      positions[o] = pts[i].x;
      positions[o + 1] = pts[i].y;
      positions[o + 2] = pts[i].z;
      normals[o] = t[0] * sign;
      normals[o + 1] = t[1] * sign;
      normals[o + 2] = t[2] * sign;
      for (let k = 0; k < R; k++) {
        const src = (i * R + k) * 3;
        const dst = (base + 1 + k) * 3;
        positions[dst] = positions[src];
        positions[dst + 1] = positions[src + 1];
        positions[dst + 2] = positions[src + 2];
        normals[dst] = t[0] * sign;
        normals[dst + 1] = t[1] * sign;
        normals[dst + 2] = t[2] * sign;
        const k2 = (k + 1) % R;
        if (sign > 0) indices.set([base, base + 1 + k, base + 1 + k2], ii);
        else indices.set([base, base + 1 + k2, base + 1 + k], ii);
        ii += 3;
      }
    };
    cap(0, -1);
    cap(n - 1, 1);
    return { positions, normals, indices };
  }

  // Mehrere Netze zu einem zusammenfügen (Indizes werden verschoben).
  function mergeMeshes(list) {
    const parts = list.filter((m) => m && m.positions.length);
    const vcount = parts.reduce((s, m) => s + m.positions.length / 3, 0);
    const icount = parts.reduce((s, m) => s + m.indices.length, 0);
    const positions = new Float32Array(vcount * 3);
    const normals = new Float32Array(vcount * 3);
    const indices = new Uint32Array(icount);
    let vo = 0;
    let io = 0;
    for (const m of parts) {
      positions.set(m.positions, vo * 3);
      normals.set(m.normals, vo * 3);
      for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + vo;
      vo += m.positions.length / 3;
      io += m.indices.length;
    }
    return { positions, normals, indices };
  }

  // Ein Kabel als Röhrennetz: abgerundeter Weg, Strichmuster als getrennte Stücke. `stub` (Kabel nach
  // außerhalb) bekommt ein dickeres Ende.
  function cableTubes(points, opts) {
    const o = { radius: TUBE_R_MM, bend: TUBE_BEND_MM, dash: "", unit: DASH_UNIT_MM, stub: false, ...(opts || {}) };
    const path = roundPath(points, o.bend, 5);
    const meshes = dashRuns(path, o.dash, o.unit).map((run) => tubeMesh(run, o.radius, TUBE_RADIAL));
    if (o.stub && path.length >= 2) {
      const e = path[path.length - 1];
      const p = path[path.length - 2];
      const l = Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z) || 1;
      const d = { x: (e.x - p.x) / l, y: (e.y - p.y) / l, z: (e.z - p.z) / l };
      meshes.push(tubeMesh([{ x: e.x - d.x * 24, y: e.y - d.y * 24, z: e.z - d.z * 24 }, e], o.radius * 2.2, TUBE_RADIAL));
    }
    return mergeMeshes(meshes);
  }

  // Zwölf Kantenbalken (Dicke 2·t) um einen Quader: deutliche Umrisslinie für die Auswahl (für boxesToMesh).
  function outlineBoxes(b, t) {
    const bar = (ax, ay, az, bx, by, bz) => ({
      min: { x: Math.min(ax, bx) - t, y: Math.min(ay, by) - t, z: Math.min(az, bz) - t },
      max: { x: Math.max(ax, bx) + t, y: Math.max(ay, by) + t, z: Math.max(az, bz) + t },
    });
    const out = [];
    for (const y of [b.yMin, b.yMax]) for (const z of [b.zMin, b.zMax]) out.push(bar(b.xMin, y, z, b.xMax, y, z));
    for (const x of [b.xMin, b.xMax]) for (const z of [b.zMin, b.zMax]) out.push(bar(x, b.yMin, z, x, b.yMax, z));
    for (const x of [b.xMin, b.xMax]) for (const y of [b.yMin, b.yMax]) out.push(bar(x, y, b.zMin, x, y, b.zMax));
    return out;
  }

  // ---------------------------------------------------------------- Quader mit abgeflachten Kanten (rein)

  // Quader w × h × d (Mitte im Ursprung) mit Fase `b`. Drei Gruppen: 0 = Gehäuse (Seiten, Oben, Unten und
  // alle Fasen), 1 = Vorderfläche (+z), 2 = Rückfläche (-z); beide mit UV 0..1 (von links oben, so wie man die
  // Fläche ansieht).
  function bevelBoxMesh(w, h, d, b) {
    const half = [w / 2, h / 2, d / 2];
    const bv = Math.max(0, Math.min(b, half[0] / 2, half[1] / 2, half[2] / 2));
    const pos = [];
    const nor = [];
    const uvs = [];
    const idx = [[], [], []];
    const push = (corners, normal, group, uv) => {
      const base = pos.length / 3;
      corners.forEach((c, i) => {
        pos.push(c[0], c[1], c[2]);
        nor.push(normal[0], normal[1], normal[2]);
        uvs.push(uv ? uv[i][0] : 0, uv ? uv[i][1] : 0);
      });
      const e1 = [corners[1][0] - corners[0][0], corners[1][1] - corners[0][1], corners[1][2] - corners[0][2]];
      const e2 = [corners[2][0] - corners[0][0], corners[2][1] - corners[0][1], corners[2][2] - corners[0][2]];
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const facing = cr[0] * normal[0] + cr[1] * normal[1] + cr[2] * normal[2] >= 0;
      idx[group].push(...(facing ? [0, 1, 2] : [0, 2, 1]).map((i) => base + i));
      if (corners.length === 4) idx[group].push(...(facing ? [0, 2, 3] : [0, 3, 2]).map((i) => base + i));
    };
    const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const axisOf = (v) => (v[0] ? 0 : v[1] ? 1 : 2);
    // sechs Flächen: die beiden anderen Achsen laufen je ±(half − bv)
    for (const n of dirs) {
      const a = axisOf(n);
      const [t1, t2] = [0, 1, 2].filter((k) => k !== a);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s1, s2]) => {
        const c = [0, 0, 0];
        c[a] = n[a] * half[a];
        c[t1] = s1 * (half[t1] - bv);
        c[t2] = s2 * (half[t2] - bv);
        return c;
      });
      let group = 0;
      let uv = null;
      if (a === 2) {
        group = n[2] > 0 ? 1 : 2;
        const uOf = (x) => (n[2] > 0 ? (x + half[0]) / w : (half[0] - x) / w);
        uv = corners.map((c) => [uOf(c[0]), (c[1] + half[1]) / h]);
      }
      push(corners, n, group, uv);
    }
    if (bv > 0) {
      // zwölf Kantenstreifen
      for (let ia = 0; ia < 6; ia++) {
        for (let ib = ia + 1; ib < 6; ib++) {
          const na = dirs[ia];
          const nb = dirs[ib];
          const aa = axisOf(na);
          const ab = axisOf(nb);
          if (aa === ab) continue;
          const e = 3 - aa - ab;
          const mk = (sa, sb, se) => {
            const c = [0, 0, 0];
            c[aa] = na[aa] * (half[aa] - sa);
            c[ab] = nb[ab] * (half[ab] - sb);
            c[e] = se * (half[e] - bv);
            return c;
          };
          const nn = [na[0] + nb[0], na[1] + nb[1], na[2] + nb[2]];
          const l = Math.hypot(nn[0], nn[1], nn[2]);
          push([mk(0, bv, -1), mk(0, bv, 1), mk(bv, 0, 1), mk(bv, 0, -1)], [nn[0] / l, nn[1] / l, nn[2] / l], 0, null);
        }
      }
      // acht Eckdreiecke
      const k3 = Math.sqrt(3);
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        push(
          [
            [sx * half[0], sy * (half[1] - bv), sz * (half[2] - bv)],
            [sx * (half[0] - bv), sy * half[1], sz * (half[2] - bv)],
            [sx * (half[0] - bv), sy * (half[1] - bv), sz * half[2]],
          ],
          [sx / k3, sy / k3, sz / k3],
          0,
          null
        );
      }
    }
    const [g0, g1, g2] = idx;
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array([...g0, ...g1, ...g2]),
      groups: [
        { start: 0, count: g0.length, materialIndex: 0 },
        { start: g0.length, count: g1.length, materialIndex: 1 },
        { start: g0.length + g1.length, count: g2.length, materialIndex: 2 },
      ],
    };
  }

  // ---------------------------------------------------------------- Szene

  // Bestückter Bereich: von der obersten bis zur untersten belegten HE (je eine HE Luft), Breite und Tiefe
  // wie der ganze Schrank. `useful` = der Bereich ist deutlich kleiner als der Schrank (dann ist er die Vorgabe).
  // `effective` = der Ausschnitt unterscheidet sich überhaupt spürbar vom ganzen Schrank (Höhe oder Tiefe): dann bleiben
  // die Einpassen-Knöpfe sichtbar, auch wenn der Bereich nicht mehr die Vorgabe ist (z. B. großer, fast voller Schrank).
  function occupiedBounds(frame, boxes, bounds) {
    if (!boxes.length) return null;
    let lo = Infinity;
    let hi = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const b of boxes) {
      lo = Math.min(lo, b.yMin);
      hi = Math.max(hi, b.yMax);
      z0 = Math.min(z0, b.zMin);
      z1 = Math.max(z1, b.zMax);
    }
    lo = Math.max(0, lo - UNIT_MM * 1.5);
    hi = Math.min(frame.heightMm, hi + UNIT_MM * 1.5);
    // Tiefe nur so weit, wie die Geräte reichen (plus die Kabelspur vor den Blenden), nicht der ganze Schrank
    z0 = Math.max(bounds.min.z, z0 - 30);
    z1 = Math.min(bounds.max.z, z1 + 50);
    const min = { x: bounds.min.x, y: r2(lo), z: r2(z0) };
    const max = { x: bounds.max.x, y: r2(hi), z: r2(z1) };
    const smallerH = hi - lo < frame.heightMm * 0.97;
    const smallerD = z1 - z0 < (bounds.max.z - bounds.min.z) * 0.9;
    return {
      min,
      max,
      center: pt((min.x + max.x) / 2, (lo + hi) / 2, (z0 + z1) / 2),
      useful: hi - lo < frame.heightMm * 0.8,
      effective: smallerH || smallerD,
    };
  }

  function buildScene(rack, devices, connections) {
    const frame = rackFrame(rack);
    const boxes = [];
    const ports = [];
    // Böden vor ihren Tischgeräten (die auf der Platte stehen).
    const ordered = [...(devices || [])].sort((a, b) => (a.shelf_id != null) - (b.shelf_id != null));
    const boxById = new Map();
    for (const d of ordered) {
      const shelfBx = d.shelf_id != null ? boxById.get(d.shelf_id) : null;
      const box = shelfBx ? deskBox(d, frame, shelfBx) : deviceBox(d, frame);
      boxById.set(d.id, box);
      boxes.push(box);
      ports.push(...devicePortPoints(d, box));
    }
    const cables = routeCables(frame, boxes, ports, connections);
    const min = { x: -frame.widthMm / 2, y: 0, z: -frame.depthMm / 2 };
    const max = { x: frame.widthMm / 2, y: frame.heightMm, z: frame.depthMm / 2 };
    for (const k of cables) {
      for (const p of k.points) {
        min.x = Math.min(min.x, p.x); max.x = Math.max(max.x, p.x);
        min.y = Math.min(min.y, p.y); max.y = Math.max(max.y, p.y);
        min.z = Math.min(min.z, p.z); max.z = Math.max(max.z, p.z);
      }
    }
    const center = pt((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
    const focus = occupiedBounds(frame, boxes, { min, max });
    // In einem Anschluss mit geplantem Kabel steckt noch nichts.
    const planned = new Set((connections || []).filter((c) => c.planned).map((c) => c.id));
    const connectedPorts = new Map();
    for (const k of cables) {
      if (planned.has(k.id)) continue;
      connectedPorts.set(k.portA, k.purpose);
      if (k.portB !== null) connectedPorts.set(k.portB, k.purpose);
    }
    return { frame, boxes, ports, cables, bounds: { min, max, center }, focus, connectedPorts };
  }

  // ---------------------------------------------------------------- Kamera

  // Abstand, bei dem eine Fläche w × h (Millimeter) das Bild mit etwas Rand füllt; `depth` = Ausdehnung
  // in Blickrichtung (die Kamera steht davor, nicht darin).
  function fitDistance(w, h, depth, fovDeg, aspect) {
    const tanV = Math.tan((fovDeg * Math.PI) / 360);
    const tanH = tanV * Math.max(0.2, aspect);
    return Math.max(h / 2 / tanV, w / 2 / tanH) * 1.12 + depth / 2;
  }

  const VIEW_DIRS = {
    front: { dir: [0, 0, 1], up: [0, 1, 0] },
    rear: { dir: [0, 0, -1], up: [0, 1, 0] },
    side: { dir: [1, 0, 0], up: [0, 1, 0] }, // von rechts (von vorn gesehen): vorn liegt links im Bild
    top: { dir: [0, 1, 0], up: [0, 0, -1] }, // Draufsicht: vorn unten
    iso: { dir: [0.46, 0.2, 1], up: [0, 1, 0] }, // schräg von vorn, wie man vor dem offenen Schrank steht: die Fronten sind lesbar
  };

  // Kamera so weit weg, dass alle acht Ecken des Rahmens im Bild liegen (Perspektive genau gerechnet, nicht
  // über eine Kugel): Richtung `dir` (von der Mitte zur Kamera), Bildoben `up`.
  function fitPose(box, dir, up, fovDeg, aspect) {
    const l = Math.hypot(dir[0], dir[1], dir[2]);
    const d = dir.map((v) => v / l);
    const cr = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
    const nrm = (v) => {
      const n = Math.hypot(v[0], v[1], v[2]) || 1;
      return v.map((x) => x / n);
    };
    const right = nrm(cr(up, d)); // Kamera blickt entlang -d
    const upv = cr(d, right);
    const tanV = Math.tan((fovDeg * Math.PI) / 360);
    const tanH = tanV * Math.max(0.2, aspect);
    const c = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
    let dist = 0;
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const o = [x - c.x, y - c.y, z - c.z];
      const rx = Math.abs(o[0] * right[0] + o[1] * right[1] + o[2] * right[2]);
      const ry = Math.abs(o[0] * upv[0] + o[1] * upv[1] + o[2] * upv[2]);
      const toCam = o[0] * d[0] + o[1] * d[1] + o[2] * d[2]; // Ecke liegt so weit näher an der Kamera
      dist = Math.max(dist, Math.max(rx / tanH, ry / tanV) + toCam);
    }
    dist = dist * 1.06 + 10;
    return { position: pt(c.x + d[0] * dist, c.y + d[1] * dist, c.z + d[2] * dist), target: pt(c.x, c.y, c.z), up: { x: up[0], y: up[1], z: up[2] } };
  }

  // opts.focus: auf den bestückten Bereich (scene.focus) statt auf den ganzen Schrank einpassen.
  // opts.tags: Breite der Namensschilder in mm — sie stehen aus Sicht der Kamera links und gehören mit ins Bild.
  function cameraPose(view, scene, opts) {
    const o = { fov: 38, aspect: 1.5, focus: false, tags: 0, ...(opts || {}) };
    const key = VIEW_DIRS[view] ? view : "iso";
    let box = o.focus && scene.focus ? scene.focus : scene.bounds;
    if (o.tags && key !== "side" && key !== "top") {
      const min = { ...box.min };
      const max = { ...box.max };
      // Die Schilder stehen neben dem Rahmen, auf seiner vorderen bzw. hinteren Ebene – nicht neben den Geräten: sitzen nur flache Geräte vorn,
      // lägen sie von hinten sonst dicht vor der Kamera und damit außerhalb des Bilds.
      const edge = scene.frame.widthMm / 2 + TAG_GAP_MM + o.tags;
      const plane = scene.frame.depthMm / 2;
      if (key === "rear") {
        max.x = Math.max(max.x, edge);
        min.z = Math.min(min.z, -plane);
      } else {
        min.x = Math.min(min.x, -edge);
        max.z = Math.max(max.z, plane);
      }
      box = { min, max, center: pt((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2) };
    }
    const f = fitPose(box, VIEW_DIRS[key].dir, VIEW_DIRS[key].up, o.fov, o.aspect);
    return { view: key, position: f.position, target: f.target, up: f.up };
  }

  // ---------------------------------------------------------------- Texturen

  // Größte freie Lücke zwischen Intervallen [x0, x1] in 0..total. Rückgabe { x0, x1 } oder null.
  function largestGap(intervals, total, pad) {
    const sorted = intervals.map((i) => ({ x0: Math.max(0, i.x0 - pad), x1: Math.min(total, i.x1 + pad) })).sort((a, b) => a.x0 - b.x0);
    let best = null;
    let cursor = 0;
    for (const i of sorted) {
      if (i.x0 > cursor && (!best || i.x0 - cursor > best.x1 - best.x0)) best = { x0: cursor, x1: i.x0 };
      cursor = Math.max(cursor, i.x1);
    }
    if (total > cursor && (!best || total - cursor > best.x1 - best.x0)) best = { x0: cursor, x1: total };
    return best;
  }

  // Beschriftung und Ports einer Fläche in Bildpunkten. `face` = 'front'|'rear' (Schrankseite).
  // `connected` = Map portId → Zweck. Rückgabe: { width, height, ports[], label{x,y,maxWidth,fontPx,overlay}, ... }
  function faceTexture(box, device, ports, face, connected, pxPerMm) {
    const k = pxPerMm || 3;
    const width = Math.max(32, Math.round(box.widthMm * k));
    const height = Math.max(16, Math.round(box.heightMm * k));
    const list = (ports || [])
      .filter((p) => p.rackFace === face)
      .map((p) => {
        const w = Math.max(8, p.w * width);
        const h = Math.max(8, p.h * height);
        const purpose = connected && connected.has(p.portId) ? connected.get(p.portId) : null;
        return { portId: p.portId, kind: p.kind, nr: p.nr || "", x: r2(p.u * width - w / 2), y: r2(p.v * height - h / 2), w: r2(w), h: r2(h), purpose };
      });
    const fontPx = Math.max(14, Math.min(60, Math.round(height * 0.36)));
    const gap = list.length ? largestGap(list.map((p) => ({ x0: p.x, x1: p.x + p.w })), width, 6) : { x0: 0, x1: width };
    const minGap = Math.max(110, width * 0.16);
    let label;
    if (gap && gap.x1 - gap.x0 >= minGap) label = { x: Math.round(gap.x0 + 8), maxWidth: Math.round(gap.x1 - gap.x0 - 16), overlay: false };
    else label = { x: 8, maxWidth: Math.round(width * 0.45), overlay: true };
    label.y = Math.round(height / 2);
    label.text = `${box.name}${box.side === face ? "" : " (Gegenseite)"}`;
    // Schriftgröße nach der Fronthöhe; ist die freie Breite knapp, erst kleiner schreiben (bis `minFontPx`),
    // gekürzt wird erst danach (mit „…“, im Browser an der gemessenen Breite).
    const minFontPx = Math.max(12, Math.round(height * 0.22));
    label.minFontPx = Math.min(minFontPx, fontPx);
    label.fontPx = Math.max(label.minFontPx, Math.min(fontPx, Math.floor(label.maxWidth / Math.max(1, label.text.length * 0.6))));
    // Herstellerplatte der Fläche (Gerätevorderseite zeigt zur Einbauseite).
    const panel = box.layout && box.layout.panel ? box.layout.panel[face === box.side ? "front" : "rear"] : null;
    return { width, height, ports: list, label, mounted: box.side === face, panel, tone: box.layout ? box.layout.tone : null, generic: !!(box.layout && box.layout.generic) };
  }

  // Namensschilder neben dem Schrank: je Gerät eines auf seiner Höhe. Ein Fachboden nennt, was darauf steht (wie in 2D). front/rear: auf
  // welcher Seite es steht – teilen sich ein vorderes und ein hinteres Gerät eine Höheneinheit, trägt jede Seite nur ihres.
  function nameTags(devices, boxes) {
    const boxOf = new Map(boxes.map((b) => [b.id, b]));
    const onShelf = new Map();
    for (const d of devices) if (d.shelf_id != null) onShelf.set(d.shelf_id, [...(onShelf.get(d.shelf_id) || []), d]);
    const mounted = boxes.filter((b) => !b.desk);
    const shownOn = (b, side) => b.side === side || !mounted.some((o) => o.side === side && o.yMin < b.yMax - 1 && b.yMin < o.yMax - 1);
    const out = [];
    for (const d of devices) {
      const b = boxOf.get(d.id);
      if (!b || b.desk) continue;
      const lines = (onShelf.get(d.id) || [d]).map((x) => `${x.planned ? "geplant: " : ""}${ST.shortName(x.name)}`);
      const height = b.heightU * UNIT_MM;
      const max = Math.max(1, Math.floor(height / 21));
      out.push({
        id: d.id, type: b.type, lines: lines.length > max ? [...lines.slice(0, max - 1), `+ ${lines.length - max + 1} weitere`] : lines,
        y: r2(b.yMin + (height - GAP_MM) / 2), heightMm: r2(height - 6), front: shownOn(b, "front"), rear: shownOn(b, "rear"),
      });
    }
    return out;
  }

  // Namensschild auf der Oberseite (Ansicht „Oben“): Streifen über die Gerätebreite, höchstens 90 mm tief,
  // Schrift aufrecht zur Draufsicht (vorn unten).
  function topTexture(box, pxPerMm) {
    const k = pxPerMm || 2;
    const widthMm = box.widthMm;
    const depthMm = Math.min(box.depthMm, 90);
    const width = Math.max(32, Math.round(widthMm * k));
    const height = Math.max(16, Math.round(depthMm * k));
    return { width, height, widthMm, depthMm, text: box.name, fontPx: Math.max(14, Math.min(44, Math.round(height * 0.5))) };
  }

  // ---------------------------------------------------------------- Texte

  function hePart(box) {
    if (box.desk) return `auf Fachboden, HE ${box.positionU}`;
    const top = box.positionU + box.heightU - 1;
    return box.heightU > 1 ? `HE ${box.positionU}–${top}` : `HE ${box.positionU}`;
  }

  function deviceSummary(device, box, typeLabels) {
    const sideWord = M.SIDE_LABELS[box.side];
    const parts = [
      ...(device.planned ? ["nur geplant"] : []),
      (typeLabels && typeLabels[device.type]) || device.type,
      hePart(box),
      sideWord,
      `${box.depthMm} mm tief${box.depthKnown ? "" : " (geschätzt)"}`,
    ];
    if (Number.isInteger(device.power_w)) parts.push(`${device.power_w} W`);
    const n = (device.ports || []).length;
    if (n) parts.push(`${n} Anschlüsse`);
    return parts.join(" · ");
  }

  // Geräteliste neben der Szene: von oben nach unten (HE 1 zuerst), vorn vor hinten.
  function deviceList(devices, boxes, typeLabels) {
    const boxOf = new Map(boxes.map((b) => [b.id, b]));
    return [...(devices || [])]
      .map((d) => ({ d, box: boxOf.get(d.id) }))
      .filter((x) => x.box)
      .sort((x, y) => x.box.positionU - y.box.positionU || (x.box.side === "front" ? -1 : 1))
      .map(({ d, box }) => ({ id: d.id, name: d.name, meta: `${d.planned ? "geplant · " : ""}${hePart(box)} · ${M.SIDE_LABELS[box.side]}`, summary: deviceSummary(d, box, typeLabels) }));
  }

  function cableSummary(row) {
    if (!row) return "";
    const length = row.length ? ` · ${row.length}` : "";
    return `${row.no ? `Kabel ${row.no}, ` : ""}${row.planned ? "geplant, " : ""}${row.purposeLabel}: ${row.from.text} → ${row.to.text}${length}`;
  }

  const api = {
    CABLE_R_MM, HIT_R_MM, DASH_UNIT_MM, parseDash, cableBoxes, boxesToMesh,
    TUBE_R_MM, TUBE_BEND_MM, TUBE_RADIAL, BEVEL_MM, PICK_R_MM, OUTLINE_MM,
    INK_LIGHT, INK_DARK, BLACK, hexToRgb, rgbToHex, mixHex, luminance, contrast, deviceTones, roundPath, dashRuns, tubeMesh, mergeMeshes, cableTubes, outlineBoxes, bevelBoxMesh,
    occupiedBounds, fitPose, topTexture, nameTags,
    UNIT_MM, FACE_W_MM, RACK_W_MM, FRAME_MM, SETBACK_MM, LEAD_MM, POST_MM, TAG_GAP_MM, MM_TO_SCENE, DEFAULT_RACK_DEPTH_MM, DEFAULT_DEVICE_DEPTH_MM, VIEWS,
    rackFrame, unitBottomMm, deviceBox, devicePortPoints, assignLanes, simplify, polylineLength, routeCables, buildScene,
    fitDistance, cameraPose, largestGap, faceTexture, hePart, deviceSummary, deviceList, cableSummary,
  };
  if (isNode) module.exports = api;
  else root.dokuRack3dLayout = api;
})(typeof window !== "undefined" ? window : globalThis);
