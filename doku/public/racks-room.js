// racks-room.js — Räume mit mehreren Schränken, Regeln und Zeichnung ohne DOM und ohne Datenbank (2026-12-20).
//
// Ein Modul für Server (rack-room-routes.js prüft damit VOR dem Speichern, unter der Raumsperre) und Oberfläche
// (Reihenansicht, Kennzahlen, Vorschlag „Schränke in einen Raum legen“, 3D-Aufstellung).
//
// Datenmodell (Migration 202612201500_schrank_raum.sql):
//   rack_rooms: customer_id, location_id (wie ein Schrank), name, notes, row_names (Reihe 1 = erster Name)
//   racks.room_id/room_row/room_pos: Raum, Reihe (1 …), Platz in der Reihe (1 = ganz links, Blick von vorn).
//   Plätze sind lückenlos 1 … n; die Route rückt Nachbarn beim Einsortieren und Herausnehmen nach.
//
// Zeichnung der Reihe (rowDrawing): alle Schränke einer Reihe im selben Maßstab, HE-bündig am Boden. Kabel zwischen
// Schränken laufen vom Port auf die Bündellinie des Geräts, zur Seite in den Kabelweg zwischen den Schränken, hoch in
// die Kabeltrasse über der Reihe, hinüber und beim anderen Schrank wieder hinunter. Von hinten gesehen ist die
// Reihenfolge gespiegelt. Kabel zu Schränken außerhalb der Reihe (andere Reihe, anderer Raum) enden als Stummel über
// der Trasse; was auf der gezeigten Seite nicht zu sehen ist, zählt die Oberfläche als „auf der anderen Seite“.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const LIB = NODE ? require("./racks-library.js") : root.dokuRackLibrary;
  const SH = NODE ? require("./racks-shelf.js") : root.dokuRackShelf;

  // Grenzen — dieselben Zahlen stehen als CHECK in der Migration.
  const LIMITS = { name: 120, notes: 4000, rows: [1, 12], rowName: 60, pos: [1, 200] };
  const U_MM = 44.45;
  const FACE_W_MM = 482.6; // 19"-Blende
  const RACK_W_MM = 600; // Außenbreite eines Schranks (die Daten kennen keine eigene Breite)

  const str = (v) => (v === null || v === undefined ? "" : String(v));
  const int = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : Number(String(v).trim());
    return Number.isInteger(n) ? n : NaN;
  };

  // ------------------------------------------------------------------ Prüfen

  function defaultRowNames(n) {
    return Array.from({ length: n }, (_, i) => `Reihe ${i + 1}`);
  }

  // Reihen aus `row_names` (Liste) oder `row_count` (Zahl, vorhandene Namen bleiben). Rückgabe { value } | { error }.
  function rowNamesFrom(body, current) {
    const have = Array.isArray(current) && current.length ? current : ["Reihe 1"];
    if (Array.isArray(body.row_names)) {
      const names = body.row_names.map((n) => str(n).trim());
      if (names.length < LIMITS.rows[0] || names.length > LIMITS.rows[1]) return { error: `Ein Raum hat 1 bis ${LIMITS.rows[1]} Reihen.` };
      const bad = names.findIndex((n) => !n || n.length > LIMITS.rowName);
      if (bad >= 0) return { error: `Reihe ${bad + 1}: Name fehlt oder ist länger als ${LIMITS.rowName} Zeichen.` };
      return { value: names };
    }
    if (body.row_count !== undefined && body.row_count !== null && body.row_count !== "") {
      const n = int(body.row_count);
      if (!Number.isInteger(n) || n < LIMITS.rows[0] || n > LIMITS.rows[1]) return { error: `Ein Raum hat 1 bis ${LIMITS.rows[1]} Reihen.` };
      return { value: Array.from({ length: n }, (_, i) => have[i] || `Reihe ${i + 1}`) };
    }
    return { value: [...have] };
  }

  // Felder eines Raums (Anlegen: current = null). Rückgabe { value: { name, notes, row_names } } | { error }.
  function roomFieldsFrom(body, current = null) {
    const b = body || {};
    const name = b.name === undefined && current ? current.name : str(b.name).trim();
    if (!name) return { error: "Name fehlt." };
    if (name.length > LIMITS.name) return { error: `Der Name ist länger als ${LIMITS.name} Zeichen.` };
    const notes = b.notes === undefined && current ? current.notes || "" : str(b.notes).trim();
    if (notes.length > LIMITS.notes) return { error: `Die Notiz ist länger als ${LIMITS.notes} Zeichen.` };
    const rows = rowNamesFrom(b, current ? current.row_names : null);
    if (rows.error) return rows;
    return { value: { name, notes, row_names: rows.value } };
  }

  // Ziel eines Schranks: { room_id: null } = „ohne Raum“, sonst Raum, Reihe und Platz (Platz leer = ans Ende).
  function placementFrom(body) {
    const b = body || {};
    if (b.room_id === null || b.room_id === "" || b.room_id === undefined) return { value: { room_id: null, row: null, pos: null } };
    const roomId = int(b.room_id);
    if (!Number.isInteger(roomId) || roomId < 1) return { error: "Ungültiger Raum." };
    const row = b.row === undefined || b.row === null || b.row === "" ? 1 : int(b.row);
    if (!Number.isInteger(row) || row < LIMITS.rows[0] || row > LIMITS.rows[1]) return { error: "Ungültige Reihe." };
    const pos = int(b.pos);
    if (pos !== null && (!Number.isInteger(pos) || pos < LIMITS.pos[0] || pos > LIMITS.pos[1])) return { error: "Ungültiger Platz." };
    return { value: { room_id: roomId, row, pos } };
  }

  // Neue Reihenfolge einer Reihe: `ids` = Schränke der Reihe in ihrer Reihenfolge (ohne den, der kommt),
  // `rackId` kommt an Platz `pos` (1-basiert, null/zu groß = ans Ende). Rückgabe: Liste der ids, Platz = Index + 1.
  function insertOrder(ids, rackId, pos) {
    const list = (ids || []).filter((id) => id !== rackId);
    const at = Number.isInteger(pos) ? Math.max(1, Math.min(pos, list.length + 1)) : list.length + 1;
    list.splice(at - 1, 0, rackId);
    return list;
  }

  // Ein Schrank verlässt einen Raum oder ändert seinen Platz: ein Raum mit anderem Standort als der Schrank nimmt
  // ihn nur auf, wenn der Schrank dabei den Standort des Raums übernimmt (die Route sagt es im Verlauf).
  function locationChange(rack, room) {
    if (!room || room.location_id == null) return null;
    return rack.location_id === room.location_id ? null : room.location_id;
  }

  // ------------------------------------------------------------------ Ordnen

  // Schränke einer Reihe in Platzreihenfolge; von hinten gesehen gespiegelt.
  function viewOrder(racks, side = "front") {
    const list = [...(racks || [])].sort((a, b) => (a.room_pos || 0) - (b.room_pos || 0) || a.id - b.id);
    return side === "rear" ? list.reverse() : list;
  }

  // Reihen eines Raums mit ihren Schränken.
  function rowsOf(room, racks) {
    const names = (room && room.row_names && room.row_names.length ? room.row_names : ["Reihe 1"]);
    return names.map((name, i) => ({
      row: i + 1,
      name,
      racks: viewOrder((racks || []).filter((r) => r.room_id === room.id && r.room_row === i + 1)),
    }));
  }

  // Nachbarn eines Schranks in seiner Reihe (Blick von vorn): { left, right } oder null.
  function neighbours(rack, rowRacks) {
    if (!rack || rack.room_id == null) return { left: null, right: null };
    const list = viewOrder((rowRacks || []).filter((r) => r.room_id === rack.room_id && r.room_row === rack.room_row));
    const i = list.findIndex((r) => r.id === rack.id);
    return { left: i > 0 ? list[i - 1] : null, right: i >= 0 && i < list.length - 1 ? list[i + 1] : null };
  }

  // Vorschlag „Schränke in einen Raum legen“: Schränke ohne Raum, je Standort; nur Standorte mit mindestens zwei.
  function suggestGroups(racks, locations) {
    const byLoc = new Map();
    for (const r of racks || []) {
      if (r.room_id != null) continue;
      const key = r.location_id == null ? "none" : String(r.location_id);
      if (!byLoc.has(key)) byLoc.set(key, []);
      byLoc.get(key).push(r);
    }
    const locName = (id) => {
      const l = (locations || []).find((x) => String(x.id) === id);
      return l ? l.name : "";
    };
    return [...byLoc.entries()]
      .filter(([, list]) => list.length >= 2)
      .map(([key, list]) => ({
        locationId: key === "none" ? null : Number(key),
        locationName: key === "none" ? "" : locName(key),
        racks: [...list].sort((a, b) => String(a.name).localeCompare(String(b.name), "de")),
      }))
      .sort((a, b) => b.racks.length - a.racks.length || a.locationName.localeCompare(b.locationName, "de"));
  }

  function defaultRoomName(locationName) {
    return locationName ? `Serverraum ${locationName}` : "Serverraum";
  }

  // ------------------------------------------------------------------ Kennzahlen

  // Wem gehört ein Port? Map portId → { rack, device, port }.
  function portIndex(racks) {
    const out = new Map();
    for (const r of racks || []) for (const d of r.devices || []) for (const p of d.ports || []) out.set(p.id, { rack: r, device: d, port: p });
    return out;
  }

  // Verbindungen nach Lage: innerhalb eines Schranks, zwischen zwei Schränken des Raums, nach draußen.
  function classify(racks, connections) {
    const idx = portIndex(racks);
    const out = { inside: [], between: [], outside: [] };
    for (const c of connections || []) {
      const a = idx.get(c.port_a_id) || null;
      const b = idx.get(c.port_b_id) || null;
      if (!a && !b) continue;
      if (a && b) (a.rack.id === b.rack.id ? out.inside : out.between).push({ conn: c, a, b });
      else out.outside.push({ conn: c, a: a || b, b: null, localId: a ? c.port_a_id : c.port_b_id });
    }
    return out;
  }

  // Eine gemeinsame Zählung für Schrankliste, Schrank- und Raumansicht (racks-model.js).
  const usedUnits = (devices) => M.usedUnits(devices);

  // Kennzahlen je Schrank und gesamt: belegte/freie HE, Strom (wie die Schrankansicht), Kabel zwischen Schränken.
  function metrics(racks, connections) {
    const per = (racks || []).map((r) => {
      const portIds = new Set((r.devices || []).flatMap((d) => (d.ports || []).map((p) => p.id)));
      const own = (connections || []).filter((c) => portIds.has(c.port_a_id) || portIds.has(c.port_b_id));
      const power = M.powerSummary(r.devices || [], own);
      const used = usedUnits(r.devices);
      const planned = M.plannedUnits(r.devices); // vergeben, aber noch nicht belegt
      return { id: r.id, name: r.name, heightU: r.height_u, usedU: used, plannedU: planned, freeU: Math.max(0, r.height_u - used - planned), devices: (r.devices || []).filter((d) => !d.planned).length, powerW: power.totalW, withoutPower: power.withoutPower };
    });
    const sum = (k) => per.reduce((n, x) => n + x[k], 0);
    const cls = classify(racks, connections);
    return {
      racks: per,
      total: {
        racks: per.length, heightU: sum("heightU"), usedU: sum("usedU"), plannedU: sum("plannedU"), freeU: sum("freeU"), devices: sum("devices"),
        powerW: sum("powerW"), withoutPower: sum("withoutPower"), cablesBetween: cls.between.length, cablesOut: cls.outside.length,
      },
    };
  }

  // Liste der Verbindungen zwischen Schränken des Raums (Seitenleiste, Raumblatt). Reihenfolge: Reihe, Platz, HE.
  function betweenRows(racks, connections) {
    const cls = classify(racks, connections);
    const end = (e) => ({
      rackId: e.rack.id, rack: e.rack.name, row: e.rack.room_row, pos: e.rack.room_pos,
      device: e.device.name, deviceId: e.device.id, port: M.portDisplay(e.port, e.device), side: M.sideOf(e.device), u: e.device.position_u,
    });
    const rank = (e) => [e.row || 0, e.pos || 0, e.u || 0];
    const before = (x, y) => {
      const a = rank(x);
      const b = rank(y);
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
      return false;
    };
    return cls.between
      .map(({ conn, a, b }) => {
        let from = end(a);
        let to = end(b);
        if (before(to, from)) [from, to] = [to, from];
        const purpose = M.effectivePurpose(conn);
        return {
          id: conn.id, no: conn.cable_no || "", planned: conn.planned === true, purpose, purposeLabel: M.PURPOSE_LABELS[purpose], mark: M.PURPOSE_MARKS[purpose], from, to,
          length: Number.isInteger(conn.length_cm) ? (conn.length_cm < 100 ? `${conn.length_cm} cm` : `${String(conn.length_cm / 100).replace(".", ",")} m`) : "",
          cableType: conn.cable_type || "", note: conn.note || "",
        };
      })
      .sort((x, y) => (before(x.from, y.from) ? -1 : before(y.from, x.from) ? 1 : x.id - y.id));
  }

  // ------------------------------------------------------------------ Reihe zeichnen (2D)

  const DEFAULTS = { unitPx: 14, side: "front", nameH: 20, frameMm: 40, pad: 6, laneStep: 4, minGap: 10, trayStep: 4, trayPad: 10, stubH: 18, margin: 10 };
  const r1 = (n) => Math.round(n * 2) / 2;

  // Geräte eines Schranks als Kästen (Koordinaten ab der linken oberen Ecke der Blendenfläche) und Ports der Seite.
  function rackBoxes(rack, side, u, k) {
    const faceW = FACE_W_MM * k;
    const devices = rack.devices || [];
    const byId = new Map(devices.map((d) => [d.id, d]));
    const boxes = [];
    const ports = [];
    for (const d of devices) {
      let box;
      if (SH.isDesk(d)) {
        const shelf = byId.get(d.shelf_id);
        if (!shelf) continue;
        const g = SH.shelfGeometry(shelf);
        const fb = SH.deskBox(d, shelf, side);
        const shelfTop = (shelf.position_u - 1) * u;
        const shelfH = shelf.height_u * u;
        const plate = Math.max(2, (4 / U_MM) * u);
        const dims = SH.deskDims(d);
        const share = g.clearMm > 0 ? Math.min(1, (dims.h || g.clearMm * 0.6) / g.clearMm) : 1;
        const h = Math.max(4, (shelfH - plate) * share);
        box = { x: fb.left * faceW, y: shelfTop + shelfH - plate - h, w: Math.max(4, fb.width * faceW), h, desk: true };
      } else {
        box = { x: 0, y: (d.position_u - 1) * u, w: faceW, h: d.height_u * u - 1, desk: false };
      }
      boxes.push({ id: d.id, device: d, ...box, own: M.sideOf(d) === side, shelf: SH.isShelf(d) });
      const lay = LIB.builtPositions(d);
      for (const pl of lay.ports) {
        if (pl.rackFace !== side) continue;
        ports.push({ portId: pl.portId, deviceId: d.id, x: box.x + pl.x * box.w, y: box.y + pl.y * box.h, w: (pl.w || 0) * box.w, h: (pl.h || 0) * box.h, kind: pl.kind, nr: pl.kind === "rj45" ? pl.portNumber : null, routeY: box.y + box.h - 2 });
      }
    }
    // Gezeichnet wird in dieser Reihenfolge: was auf der anderen Seite sitzt (auch auf einem Fachboden dort), liegt dahinter.
    boxes.sort((a, b) => a.own - b.own || a.desk - b.desk);
    return { boxes, ports };
  }

  // Greedy-Spurvergabe nach Intervallen [a, b]; setzt item.track, gibt die Spurenzahl zurück.
  function tracks(items, minGap = 2) {
    const ends = [];
    for (const it of [...items].sort((x, y) => x.a - y.a || x.b - y.b || x.id - y.id)) {
      let t = ends.findIndex((e) => e + minGap < it.a);
      if (t < 0) {
        t = ends.length;
        ends.push(it.b);
      } else ends[t] = it.b;
      it.track = t;
    }
    return ends.length;
  }

  // rowRacks: Schränke der Reihe (mit devices/ports), connections: alle Verbindungen, die einen dieser Ports
  // berühren. `peerText(portId)` (optional) benennt die Gegenstelle eines Stummels. Rückgabe: Maße, Schränke mit
  // Geräten, Kabel mit fertigen Pfaden (d), Stummel und die Zahl der Kabel, deren Ende auf der anderen Seite liegt.
  function rowDrawing(rowRacks, connections, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const u = o.unitPx;
    const k = u / U_MM;
    const side = o.side === "rear" ? "rear" : "front";
    const order = viewOrder(rowRacks, side);
    const outerW = r1(RACK_W_MM * k);
    const faceW = FACE_W_MM * k;
    const frame = Math.max(3, r1(o.frameMm * k));
    const maxU = Math.max(1, ...order.map((r) => r.height_u || 1));

    const racks = order.map((r, i) => {
      const { boxes, ports } = rackBoxes(r, side, u, k);
      return { rack: r, index: i, boxes, ports, heightPx: (r.height_u || 1) * u };
    });
    // Port → (Schrank in der Reihe, Punkt). Ports der anderen Seite stehen nicht drin.
    const portAt = new Map();
    racks.forEach((R) => R.ports.forEach((p) => portAt.set(p.portId, { R, p })));
    const allPorts = new Map();
    order.forEach((r) => (r.devices || []).forEach((d) => (d.ports || []).forEach((p) => allPorts.set(p.id, r.id))));

    const cables = [];
    let hiddenOtherSide = 0;
    const seen = new Set();
    for (const c of connections || []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      const A = portAt.get(c.port_a_id);
      const B = portAt.get(c.port_b_id);
      const aIn = allPorts.get(c.port_a_id);
      const bIn = allPorts.get(c.port_b_id);
      if (aIn !== undefined && bIn !== undefined && aIn === bIn) continue; // im selben Schrank: Sache der Schrankansicht
      const purpose = M.effectivePurpose(c);
      if (A && B) {
        cables.push({ id: c.id, purpose, a: A, b: B, conn: c });
      } else if (A || B) {
        const local = A || B;
        const otherId = A ? c.port_b_id : c.port_a_id;
        // Gegenstelle in dieser Reihe, aber auf der anderen Seite: zählt, wird nicht als Stummel gezeichnet.
        if (allPorts.has(otherId)) {
          hiddenOtherSide++;
          continue;
        }
        cables.push({ id: c.id, purpose, a: local, b: null, conn: c, localId: A ? c.port_a_id : c.port_b_id, text: o.peerText ? o.peerText(A ? c.port_a_id : c.port_b_id) : "" });
      } else if (aIn !== undefined || bIn !== undefined) {
        hiddenOtherSide++;
      }
    }
    // Links → rechts ordnen: a ist das Ende im linken Schrank.
    for (const k2 of cables) if (k2.b && k2.b.R.index < k2.a.R.index) [k2.a, k2.b] = [k2.b, k2.a];

    // Kabelwege: rechts neben Schrank i (Kabel, die nach rechts gehen, und Stummel), links neben Schrank j.
    const laneR = racks.map(() => []);
    const laneL = racks.map(() => []);
    for (const c of cables) {
      laneR[c.a.R.index].push(c);
      if (c.b) laneL[c.b.R.index].push(c);
    }
    // Innerhalb eines Kabelwegs: das tiefer sitzende Ende außen (kreuzt nicht die anderen).
    const laneWidth = (n) => (n ? o.pad + (n - 1) * o.laneStep + o.pad : 0);
    laneR.forEach((list, i) => list.sort((x, y) => x.a.p.y - y.a.p.y || x.id - y.id).forEach((c, t) => (c.trackR = t)));
    laneL.forEach((list, i) => list.sort((x, y) => x.b.p.y - y.b.p.y || x.id - y.id).forEach((c, t) => (c.trackL = t)));
    const gaps = racks.map((_, i) => (i < racks.length - 1 ? Math.max(o.minGap, laneWidth(laneR[i].length) + laneWidth(laneL[i + 1].length)) : 0));
    const leftMargin = o.margin + laneWidth(laneL[0] ? laneL[0].length : 0);
    let x = leftMargin;
    racks.forEach((R, i) => {
      R.x = r1(x);
      x += outerW + gaps[i];
    });
    const last = racks[racks.length - 1];
    const rightMargin = o.margin + (last ? laneWidth(laneR[last.index].length) : 0);
    const contentW = racks.length ? last.x + outerW + rightMargin : 2 * o.margin;

    // Trasse über der Reihe: waagerechte Strecken bekommen eigene Spuren.
    const laneXR = (c) => c.a.R.x + outerW + o.pad + c.trackR * o.laneStep;
    const laneXL = (c) => c.b.R.x - o.pad - c.trackL * o.laneStep;
    const spans = cables.filter((c) => c.b).map((c) => ({ id: c.id, c, a: laneXR(c), b: laneXL(c) }));
    const trayTracks = tracks(spans, 3);
    const stubs = cables.filter((c) => !c.b);
    const stubTop = stubs.length ? o.stubH : 0;
    const trayH = trayTracks ? o.trayPad + (trayTracks - 1) * o.trayStep + o.trayPad : 0;
    const rackTop = o.margin + stubTop + trayH + o.nameH; // Oberkante des höchsten Schranks (Rahmen)
    const bodyTop = (R) => rackTop + frame + (maxU - (R.rack.height_u || 1)) * u;
    const height = rackTop + 2 * frame + maxU * u + o.margin;
    const trayY = (t) => o.margin + stubTop + o.trayPad + t * o.trayStep;

    const faceX = (R) => R.x + (outerW - faceW) / 2;
    const abs = (R, p) => ({ x: r1(faceX(R) + p.x), y: r1(bodyTop(R) + p.y), routeY: r1(bodyTop(R) + p.routeY) });

    const outCables = [];
    for (const s of spans) {
      const c = s.c;
      const A = abs(c.a.R, c.a.p);
      const B = abs(c.b.R, c.b.p);
      const ty = r1(trayY(s.track));
      const xa = r1(s.a);
      const xb = r1(s.b);
      outCables.push({
        id: c.id, purpose: c.purpose, stub: false,
        rackA: c.a.R.rack.id, rackB: c.b.R.rack.id,
        d: `M${A.x} ${A.y}V${A.routeY}H${xa}V${ty}H${xb}V${B.routeY}H${B.x}V${B.y}`,
        hit: `M${xa} ${A.routeY}V${ty}H${xb}V${B.routeY}`,
        ends: [{ x: A.x, y: A.y }, { x: B.x, y: B.y }],
        mark: { x: r1((xa + xb) / 2), y: ty },
      });
    }
    for (const c of stubs) {
      const A = abs(c.a.R, c.a.p);
      const xa = r1(laneXR(c));
      const top = r1(o.margin + 4);
      outCables.push({
        id: c.id, purpose: c.purpose, stub: true, rackA: c.a.R.rack.id, rackB: null, text: c.text || "",
        d: `M${A.x} ${A.y}V${A.routeY}H${xa}V${top}`,
        hit: `M${xa} ${A.routeY}V${top}`,
        ends: [{ x: A.x, y: A.y }],
        mark: { x: xa, y: r1(top + 6) },
        tip: { x: xa, y: top },
      });
    }

    return {
      side, unitPx: u, pxPerMm: k, width: r1(contentW), height: r1(height), rackTop, frame, outerW, faceW: r1(faceW), maxU,
      trayTracks, hiddenOtherSide,
      racks: racks.map((R) => ({
        id: R.rack.id, rack: R.rack, x: R.x, y: r1(bodyTop(R) - frame), w: outerW, h: r1(R.heightPx + 2 * frame),
        faceX: r1(faceX(R)), bodyTop: r1(bodyTop(R)),
        boxes: R.boxes.map((b) => ({ ...b, x: r1(faceX(R) + b.x), y: r1(bodyTop(R) + b.y), w: r1(b.w), h: r1(b.h) })),
        // Anschlüsse der gezeigten Seite (Mitte, Größe) — für direktes Patchen in Raum und „nebeneinander“ (2026-12-21).
        ports: R.ports.map((p) => ({ portId: p.portId, deviceId: p.deviceId, kind: p.kind, nr: p.nr ?? null, x: r1(faceX(R) + p.x), y: r1(bodyTop(R) + p.y), w: Math.round(p.w * 10) / 10, h: Math.round(p.h * 10) / 10 })),
      })),
      cables: outCables,
    };
  }

  // Ablageplatz beim Ziehen: Platz (1 …, Blick von vorn) aus der x-Lage in der Zeichnung.
  function dropPosition(drawing, xPx, movingId = null) {
    const list = drawing.racks.filter((r) => r.id !== movingId);
    let idx = list.findIndex((r) => xPx < r.x + r.w / 2);
    if (idx < 0) idx = list.length;
    // idx = Index in der gezeigten Reihenfolge; von hinten gesehen ist sie gespiegelt.
    return drawing.side === "rear" ? list.length - idx + 1 : idx + 1;
  }

  // ------------------------------------------------------------------ 3D-Aufstellung

  // Schränke der Reihen nebeneinander (Blick von vorn: Platz 1 links), Reihen hintereinander mit Gang dazwischen,
  // alle mit der Vorderseite nach +z. Rückgabe { racks: [{ id, x, z, depthMm, heightMm }], bounds }.
  function roomPlacement(rows, { rackWidthMm = RACK_W_MM, aisleMm = 1200, depthOf, heightOf } = {}) {
    const out = [];
    let zFront = 0;
    let maxX = 0;
    let maxH = 0;
    for (const row of rows || []) {
      const list = viewOrder(row.racks, "front");
      if (!list.length) continue;
      const depths = list.map((r) => depthOf(r));
      const rowDepth = Math.max(...depths);
      const totalW = list.length * rackWidthMm;
      list.forEach((r, i) => {
        const h = heightOf(r);
        maxH = Math.max(maxH, h);
        // Schränke einer Reihe bündig an der Vorderkante.
        out.push({ id: r.id, row: row.row, x: -totalW / 2 + rackWidthMm * (i + 0.5), z: zFront - depthOf(r) / 2, depthMm: depthOf(r), heightMm: h });
      });
      maxX = Math.max(maxX, totalW / 2);
      zFront -= rowDepth + aisleMm;
    }
    const zMin = out.length ? Math.min(...out.map((r) => r.z - r.depthMm / 2)) : -1;
    return { racks: out, bounds: { min: { x: -maxX - 100, y: 0, z: zMin - 100 }, max: { x: maxX + 100, y: maxH + 300, z: 100 } } };
  }

  // Kabel zwischen zwei Schränken in 3D: aus dem Port nach vorn/hinten heraus, senkrecht hoch über die Schränke in die
  // Trasse (je Kabel eigene Höhe), hinüber und beim anderen Schrank hinunter. a/b: { x, y, z, normalZ } in Raum-mm.
  function roomCablePoints(a, b, { trayY, lead = 18 }) {
    const pa = { x: a.x, y: a.y, z: a.z + a.normalZ * lead };
    const pb = { x: b.x, y: b.y, z: b.z + b.normalZ * lead };
    const pts = [
      { x: a.x, y: a.y, z: a.z }, pa, { x: pa.x, y: trayY, z: pa.z },
      { x: pb.x, y: trayY, z: pa.z }, { x: pb.x, y: trayY, z: pb.z }, pb, { x: b.x, y: b.y, z: b.z },
    ];
    const outPts = [];
    for (const p of pts) {
      const l = outPts[outPts.length - 1];
      if (l && Math.abs(l.x - p.x) < 1e-6 && Math.abs(l.y - p.y) < 1e-6 && Math.abs(l.z - p.z) < 1e-6) continue;
      outPts.push({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, z: Math.round(p.z * 100) / 100 });
    }
    return outPts;
  }

  const api = {
    LIMITS, RACK_W_MM, FACE_W_MM, defaultRowNames, rowNamesFrom, roomFieldsFrom, placementFrom, insertOrder, locationChange,
    viewOrder, rowsOf, neighbours, suggestGroups, defaultRoomName, portIndex, classify, metrics, betweenRows, usedUnits,
    rowDrawing, dropPosition, tracks, roomPlacement, roomCablePoints,
  };
  if (NODE) module.exports = api;
  else root.dokuRackRoom = api;
})(typeof window !== "undefined" ? window : globalThis);
