// racks-cables.js — Kabel im Schrank, reiner Rechenteil ohne DOM (Schrank Stufe 1, 2026-12-19).
//
// layoutCables: Kabelwege in 2D. Jedes Kabel läuft vom Port senkrecht auf die Bündellinie seines
// Geräts (knapp über der Unterkante der Blende), waagerecht zum seitlichen Kabelweg (links oder
// rechts neben dem Schrank), dort senkrecht zur Höhe des anderen Geräts und wieder hinein zum Port.
// Im Kabelweg bekommt jedes Kabel eine eigene Spur, solange sich die senkrechten Strecken
// überschneiden (Intervall-Färbung). Kabel nach außerhalb (anderer Schrank, andere Seite) enden
// als Stummel rechts mit Zielangabe; je Gerät stehen die Angaben untereinander, was nicht mehr in
// die Höhe des Geräts passt, wird zu „+n weitere" zusammengefasst.
//
// Koordinaten: x/y relativ zur linken oberen Ecke des Schrankkörpers (.rack-body), x < 0 ist der
// linke Kabelweg, x > bodyWidth der rechte. Die Oberfläche misst die Ports aus und zeichnet das
// Ergebnis als SVG (racks-cables-ui.js); Stufe 3 (3D) kann dieselben Spuren benutzen.
//
// cableRows: die Kabelliste (von–nach, Port, Zweck, Typ, Länge) für Seitenleiste und Druck.
"use strict";

(function (root) {
  const M = typeof module !== "undefined" && module.exports ? require("./racks-model.js") : root.dokuRackModel;

  const DEFAULTS = { gap: 5, pad: 8, minGap: 3, lineH: 12, labelPad: 3, labelWidth: 190, labelChars: 33 };
  // Zielangabe auf die Textspalte kürzen (volle Fassung bleibt als Tooltip am Kabel), sonst ragt sie aus dem Schrankkasten.
  const fitLabel = (text, max) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const r1 = (n) => Math.round(n * 2) / 2;

  // Greedy-Spurvergabe: Intervalle nach Beginn sortiert, erste Spur, deren letztes Ende weit genug
  // zurückliegt. Rückgabe: Anzahl der Spuren; setzt item.track.
  function assignTracks(items, minGap) {
    const ends = [];
    const sorted = [...items].sort((a, b) => a.y1 - b.y1 || a.y2 - b.y2 || String(a.id).localeCompare(String(b.id)));
    for (const it of sorted) {
      let t = ends.findIndex((end) => end + minGap < it.y1);
      if (t < 0) {
        t = ends.length;
        ends.push(it.y2);
      } else ends[t] = it.y2;
      it.track = t;
    }
    return ends.length;
  }

  // cables: [{ id, purpose, a: {x, y, yRoute}, b: {x, y, yRoute} | null,
  //            target: { text, group, top, bottom } | null }]   (target nur bei b = null)
  // opts:   { bodyWidth, gap, pad, minGap, lineH, labelPad, labelWidth }
  function layoutCables(cables, opts) {
    const o = { ...DEFAULTS, ...(opts || {}) };
    const W = o.bodyWidth || 0;
    const items = [];

    // Zielangaben der Stummel je Gerät stapeln.
    const groups = new Map();
    for (const c of cables || []) {
      if (c.b || !c.target) continue;
      const key = String(c.target.group);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    const stubInfo = new Map();
    for (const list of groups.values()) {
      list.sort((x, y) => x.a.x - y.a.x || String(x.id).localeCompare(String(y.id)));
      const { top, bottom } = list[0].target;
      const slots = Math.max(1, Math.floor((bottom - top - 2 * o.labelPad) / o.lineH));
      list.forEach((c, i) => {
        const overflow = list.length > slots && i >= slots - 1;
        const slot = overflow ? slots - 1 : i;
        const y = r1(top + o.labelPad + o.lineH * (slot + 0.5));
        let text = c.target.text;
        if (overflow) text = i === slots - 1 ? `+${list.length - slots + 1} weitere` : null;
        stubInfo.set(c.id, { y, text });
      });
    }

    for (const c of cables || []) {
      if (!c.a) continue;
      if (c.b) {
        const lane = (c.a.x + c.b.x) / 2 < W / 2 ? "left" : "right";
        items.push({ c, id: c.id, lane, y1: Math.min(c.a.yRoute, c.b.yRoute), y2: Math.max(c.a.yRoute, c.b.yRoute) });
      } else if (stubInfo.has(c.id)) {
        const ly = stubInfo.get(c.id).y;
        items.push({ c, id: c.id, lane: "right", y1: Math.min(c.a.yRoute, ly), y2: Math.max(c.a.yRoute, ly), stub: true });
      }
    }
    const left = items.filter((i) => i.lane === "left");
    const right = items.filter((i) => i.lane === "right");
    const leftTracks = assignTracks(left, o.minGap);
    const rightTracks = assignTracks(right, o.minGap);
    const laneWidth = (n) => (n > 0 ? o.pad * 2 + (n - 1) * o.gap : 0);
    const leftWidth = laneWidth(leftTracks);
    const rightWidth = laneWidth(rightTracks);
    const hasStubs = items.some((i) => i.stub);
    const labelX = W + Math.max(rightWidth, o.pad) + 4;

    const out = items.map((it) => {
      const { c } = it;
      const lx = r1(it.lane === "left" ? -(o.pad + it.track * o.gap) : W + o.pad + it.track * o.gap);
      const ax = r1(c.a.x);
      const ay = r1(c.a.y);
      const aR = r1(c.a.yRoute);
      if (it.stub) {
        const info = stubInfo.get(c.id);
        return {
          id: c.id, purpose: c.purpose, lane: it.lane, track: it.track, laneX: lx,
          d: `M${ax} ${ay}V${aR}H${lx}V${info.y}H${r1(labelX - 3)}`,
          hit: `M${lx} ${aR}V${info.y}H${r1(labelX - 3)}`,
          ends: [{ x: ax, y: ay }],
          mark: { x: lx, y: r1((aR + info.y) / 2) },
          label: info.text ? { x: r1(labelX), y: info.y, text: fitLabel(info.text, o.labelChars), full: info.text } : null,
          external: true,
        };
      }
      const bx = r1(c.b.x);
      const by = r1(c.b.y);
      const bR = r1(c.b.yRoute);
      return {
        id: c.id, purpose: c.purpose, lane: it.lane, track: it.track, laneX: lx,
        d: `M${ax} ${ay}V${aR}H${lx}V${bR}H${bx}V${by}`,
        hit: `M${lx} ${aR}V${bR}`,
        ends: [{ x: ax, y: ay }, { x: bx, y: by }],
        mark: { x: lx, y: r1((aR + bR) / 2) },
        label: null,
        external: false,
      };
    });
    return { cables: out, leftWidth, rightWidth, labelWidth: hasStubs ? o.labelWidth : 0 };
  }

  function lengthText(cm) {
    if (!Number.isInteger(cm)) return "";
    if (cm < 100) return `${cm} cm`;
    return `${String(cm / 100).replace(".", ",")} m`;
  }

  function vlanText(c) {
    if (c.trunk) return `Trunk · nativ ${c.vlan || "—"}${c.tagged_vlans ? " · getaggt " + c.tagged_vlans : ""}`;
    return c.vlan ? `VLAN ${c.vlan}` : "";
  }

  // Kabelliste eines Schranks. `peerFor(localPortId)` liefert die Gegenstelle in einem anderen
  // Schrank ({ rack, device, port }) — in der Oberfläche rackPeerFor aus rack-tools.js.
  // Sortiert nach Gerät (HE, vorn vor hinten) und Portnummer des Endes in diesem Schrank.
  function cableRows(devices, connections, peerFor) {
    const byPort = new Map();
    for (const d of devices || []) for (const p of d.ports || []) byPort.set(p.id, { d, p });
    const end = (e) => ({
      text: `${e.d.name}, ${M.portDisplay(e.p, e.d)}`,
      device: e.d.name,
      port: M.portDisplay(e.p, e.d),
      side: M.sideOf(e.d),
      inRack: true,
      pos: e.d.position_u,
      nr: e.p.port_number,
    });
    const rows = [];
    for (const c of connections || []) {
      let a = byPort.get(c.port_a_id);
      let b = byPort.get(c.port_b_id);
      let localId = c.port_a_id;
      if (!a && b) {
        a = b;
        b = null;
        localId = c.port_b_id;
      }
      if (!a) continue;
      // Das Ende weiter oben im Schrank steht vorn.
      if (b && (b.d.position_u < a.d.position_u || (b.d.position_u === a.d.position_u && b.p.port_number < a.p.port_number))) {
        [a, b] = [b, a];
      }
      let to;
      if (b) to = end(b);
      else {
        const peer = peerFor ? peerFor(localId) : null;
        const peerPort = peer ? peer.portText || `Port ${peer.port}` : "";
        const text = peer ? `${peer.rack} / ${peer.device}, ${peerPort}` : "anderer Schrank";
        to = { text, device: peer ? `${peer.rack} / ${peer.device}` : "anderer Schrank", port: peerPort, side: null, inRack: false };
      }
      const purpose = M.effectivePurpose(c);
      rows.push({
        id: c.id,
        purpose,
        purposeLabel: M.PURPOSE_LABELS[purpose],
        mark: M.PURPOSE_MARKS[purpose],
        from: end(a),
        to,
        external: !b,
        cableType: c.cable_type || "",
        speed: c.speed || "",
        length: lengthText(c.length_cm),
        vlan: vlanText(c),
        note: c.note || "",
      });
    }
    const sideRank = (s) => (s === "rear" ? 1 : 0);
    return rows.sort((x, y) => x.from.pos - y.from.pos || sideRank(x.from.side) - sideRank(y.from.side) || x.from.nr - y.from.nr || x.id - y.id);
  }

  // Zahl der Kabel je Zweck (Legende). Reihenfolge wie CABLE_PURPOSES, nur vorhandene Zwecke.
  function purposeCounts(connections) {
    const counts = new Map();
    for (const c of connections || []) {
      const p = M.effectivePurpose(c);
      counts.set(p, (counts.get(p) || 0) + 1);
    }
    return M.CABLE_PURPOSES.filter((p) => counts.has(p)).map((p) => ({ purpose: p, count: counts.get(p) }));
  }

  // CSS-Klasse je Zweck (Bindestrich statt Unterstrich): cable-strom-a …
  function purposeClass(purpose) {
    return `cable-${String(purpose).replace(/_/g, "-")}`;
  }

  const api = { layoutCables, assignTracks, cableRows, purposeCounts, purposeClass, lengthText, vlanText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackCables = api;
})(typeof window !== "undefined" ? window : globalThis);
