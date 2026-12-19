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
//   cameraPose(view, scene, opts)           Kameraposen Iso/Vorn/Hinten/Seite/Oben
//   faceTexture(box, device, ports, face)   Beschriftung/Ports einer Fläche in Bildpunkten (Canvas-Textur)
//   deviceList / deviceSummary / ...        Texte für Geräteliste und Auswahlleiste
"use strict";

(function (root) {
  const isNode = typeof module !== "undefined" && module.exports;
  const M = isNode ? require("./racks-model.js") : root.dokuRackModel;
  const L = isNode ? require("./racks-library.js") : root.dokuRackLibrary;

  const UNIT_MM = 44.45; // 1 HE
  const FACE_W_MM = 482.6; // 19"-Blende
  const RACK_W_MM = 600; // Außenbreite des Schranks
  const FRAME_MM = 40; // Sockel unten / Deckel oben
  const SETBACK_MM = 30; // Einbauebene der Schienen hinter der Schrankkante
  const DEFAULT_RACK_DEPTH_MM = 1000; // Schranktiefe unbekannt
  const DEFAULT_DEVICE_DEPTH_MM = 350; // Gerätetiefe unbekannt
  const LEAD_MM = 18; // Kabel verlässt den Port so weit senkrecht zur Fläche
  const LANE_START_MM = 10; // erste Spur im Kabelkanal, vom Rand der 19"-Ebene aus
  const LANE_PITCH_MM = 4.5;
  const LANES_PER_ROW = 8;
  const STUB_OUT_MM = 90; // Stummel eines Kabels nach außerhalb ragt so weit über die Außenwand
  const MM_TO_SCENE = 0.001;
  const GAP_MM = 1; // Fuge zwischen zwei Geräten
  const CABLE_R_MM = 4; // halbe Kantenlänge des Kabelquerschnitts (Kabel = Balken mit quadratischem Querschnitt)
  const HIT_R_MM = 8; // unsichtbarer, dickerer Balken zum Anklicken
  const DASH_UNIT_MM = 8; // eine Einheit des Strichmusters (PURPOSE_DASH) in Millimetern

  const VIEWS = [
    { key: "iso", label: "Iso" },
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

  function deviceBox(device, frame) {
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

  // ---------------------------------------------------------------- Szene

  function buildScene(rack, devices, connections) {
    const frame = rackFrame(rack);
    const boxes = [];
    const ports = [];
    for (const d of devices || []) {
      const box = deviceBox(d, frame);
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
    const connectedPorts = new Map();
    for (const k of cables) {
      connectedPorts.set(k.portA, k.purpose);
      if (k.portB !== null) connectedPorts.set(k.portB, k.purpose);
    }
    return { frame, boxes, ports, cables, bounds: { min, max, center }, connectedPorts };
  }

  // ---------------------------------------------------------------- Kamera

  // Abstand, bei dem eine Fläche w × h (Millimeter) das Bild mit etwas Rand füllt; `depth` = Ausdehnung
  // in Blickrichtung (die Kamera steht davor, nicht darin).
  function fitDistance(w, h, depth, fovDeg, aspect) {
    const tanV = Math.tan((fovDeg * Math.PI) / 360);
    const tanH = tanV * Math.max(0.2, aspect);
    return Math.max(h / 2 / tanV, w / 2 / tanH) * 1.12 + depth / 2;
  }

  function cameraPose(view, scene, opts) {
    const o = { fov: 38, aspect: 1.5, ...(opts || {}) };
    const { min, max, center: c } = scene.bounds;
    const W = max.x - min.x, H = max.y - min.y, D = max.z - min.z;
    const up = { x: 0, y: 1, z: 0 };
    let position;
    switch (view) {
      case "front":
        position = pt(c.x, c.y, c.z + fitDistance(W, H, D, o.fov, o.aspect));
        break;
      case "rear":
        position = pt(c.x, c.y, c.z - fitDistance(W, H, D, o.fov, o.aspect));
        break;
      case "side":
        // von rechts (von vorn gesehen): vorn liegt links im Bild
        position = pt(c.x + fitDistance(D, H, W, o.fov, o.aspect), c.y, c.z);
        break;
      case "top": {
        position = pt(c.x, c.y + fitDistance(W, D, H, o.fov, o.aspect), c.z);
        return { view, position, target: c, up: { x: 0, y: 0, z: -1 } };
      }
      case "iso":
      default: {
        const R = Math.hypot(W, H, D) / 2;
        const half = (Math.min(o.fov, o.fov * o.aspect) * Math.PI) / 360;
        const dist = (R / Math.sin(Math.min(half, 1.2))) * 0.95;
        const dir = { x: 0.78, y: 0.5, z: 1 };
        const n = Math.hypot(dir.x, dir.y, dir.z);
        position = pt(c.x + (dir.x / n) * dist, c.y + (dir.y / n) * dist, c.z + (dir.z / n) * dist);
        break;
      }
    }
    return { view: view === "iso" || VIEWS.some((v) => v.key === view) ? view : "iso", position, target: c, up };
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
    const k = pxPerMm || 2;
    const width = Math.max(32, Math.round(box.widthMm * k));
    const height = Math.max(16, Math.round(box.heightMm * k));
    const list = (ports || [])
      .filter((p) => p.rackFace === face)
      .map((p) => {
        const w = Math.max(7, p.w * width);
        const h = Math.max(7, p.h * height);
        const purpose = connected && connected.has(p.portId) ? connected.get(p.portId) : null;
        return { portId: p.portId, kind: p.kind, x: r2(p.u * width - w / 2), y: r2(p.v * height - h / 2), w: r2(w), h: r2(h), purpose };
      });
    const fontPx = Math.max(12, Math.min(34, Math.round(height * 0.4)));
    const gap = list.length ? largestGap(list.map((p) => ({ x0: p.x, x1: p.x + p.w })), width, 6) : { x0: 0, x1: width };
    const minGap = Math.max(110, width * 0.16);
    let label;
    if (gap && gap.x1 - gap.x0 >= minGap) label = { x: Math.round(gap.x0 + 8), maxWidth: Math.round(gap.x1 - gap.x0 - 16), overlay: false };
    else label = { x: 8, maxWidth: Math.round(width * 0.45), overlay: true };
    label.y = Math.round(height / 2);
    label.fontPx = fontPx;
    label.text = `${box.name}${box.side === face ? "" : " (Gegenseite)"}`;
    return { width, height, ports: list, label, mounted: box.side === face };
  }

  // ---------------------------------------------------------------- Texte

  function hePart(box) {
    const top = box.positionU + box.heightU - 1;
    return box.heightU > 1 ? `HE ${box.positionU}–${top}` : `HE ${box.positionU}`;
  }

  function deviceSummary(device, box, typeLabels) {
    const sideWord = M.SIDE_LABELS[box.side];
    const parts = [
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
      .map(({ d, box }) => ({ id: d.id, name: d.name, meta: `${hePart(box)} · ${M.SIDE_LABELS[box.side]}`, summary: deviceSummary(d, box, typeLabels) }));
  }

  function cableSummary(row) {
    if (!row) return "";
    const length = row.length ? ` · ${row.length}` : "";
    return `${row.purposeLabel}: ${row.from.text} → ${row.to.text}${length}`;
  }

  const api = {
    CABLE_R_MM, HIT_R_MM, DASH_UNIT_MM, parseDash, cableBoxes, boxesToMesh,
    UNIT_MM, FACE_W_MM, RACK_W_MM, FRAME_MM, SETBACK_MM, LEAD_MM, MM_TO_SCENE, DEFAULT_RACK_DEPTH_MM, DEFAULT_DEVICE_DEPTH_MM, VIEWS,
    rackFrame, unitBottomMm, deviceBox, devicePortPoints, assignLanes, simplify, polylineLength, routeCables, buildScene,
    fitDistance, cameraPose, largestGap, faceTexture, hePart, deviceSummary, deviceList, cableSummary,
  };
  if (isNode) module.exports = api;
  else root.dokuRack3dLayout = api;
})(typeof window !== "undefined" ? window : globalThis);
