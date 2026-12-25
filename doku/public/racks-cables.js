// racks-cables.js — Kabel im Schrank, reiner Rechenteil ohne DOM (Schrank Stufe 1, 2026-12-19).
//
// layoutCables: Kabelwege in 2D. Jedes Kabel läuft vom Port senkrecht auf die Bündellinie seines
// Geräts (knapp über der Unterkante der Blende), waagerecht zum seitlichen Kabelweg (links oder
// rechts neben dem Schrank), dort senkrecht zur Höhe des anderen Geräts und wieder hinein zum Port.
// Im Kabelweg bekommt jedes Kabel eine eigene Spur, solange sich die senkrechten Strecken
// überschneiden (Intervall-Färbung). Kabel nach außerhalb (anderer Schrank, andere Seite) enden
// als Stummel rechts mit Zielangabe; je Gerät stehen die Angaben untereinander, was nicht mehr in
// die Höhe des Geräts passt, wird zu „+n weitere" zusammengefasst. Ist neben dem Schrank kein Platz für Worte (labelRoom), bleiben „→“ und
// „+n“ stehen; das Ziel nennt dann die Kabelübersicht.
//
// Koordinaten: x/y relativ zur linken oberen Ecke des Schrankkörpers (.rack-body), x < 0 ist der
// linke Kabelweg, x > bodyWidth der rechte. Die Oberfläche misst die Ports aus und zeichnet das
// Ergebnis als SVG (racks-stage-ui.js); Stufe 3 (3D) kann dieselben Spuren benutzen.
//
// cableRows: die Kabelliste (von–nach, Port, Zweck, Typ, Länge) für 3D und Druck.
// cableGroups: die Kabelübersicht neben der Zeichnung (racks-side-ui.js) — nach Gerätepaaren gruppiert, für einen
// Schrank oder mehrere nebeneinander.
"use strict";

(function (root) {
  const M = typeof module !== "undefined" && module.exports ? require("./racks-model.js") : root.dokuRackModel;

  // laneMax: höchste Breite eines Kabelwegs; bei vielen Kabeln rücken die Spuren enger zusammen.
  const DEFAULTS = { gap: 5, pad: 8, minGap: 3, lineH: 12, labelPad: 3, labelRoom: Infinity, laneMax: Infinity };
  // Zielangabe eines Stummels: Breite eines Zeichens in px, ab wie vielen Zeichen sich Worte lohnen, und wie viele es höchstens sind. Das ganze
  // Ziel nennt der Hinweis am Kabel (racks-stage-ui.js).
  const LABEL = { px: 6.2, min: 9, max: 37 };
  const fitLabel = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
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

  // Kurzzeichen (D, U …) sitzen mitten auf dem senkrechten Stück. Bei vielen Kabeln liegen die Spuren dichter als ein Zeichen
  // breit ist: dann bleibt eines stehen — gewählte Kabel (keep) und seltene Zwecke zuerst. Den Zweck der übrigen nennt ihr
  // Strichmuster.
  function thinMarks(cables, keep = () => false) {
    const count = new Map();
    for (const k of cables) count.set(k.purpose, (count.get(k.purpose) || 0) + 1);
    const placed = [];
    [...cables]
      .sort((a, b) => Number(keep(b.id)) - Number(keep(a.id)) || count.get(a.purpose) - count.get(b.purpose))
      .forEach((k) => {
        if (placed.some((m) => Math.abs(m.x - k.mark.x) < 8 && Math.abs(m.y - k.mark.y) < 11)) k.mark = null;
        else placed.push(k.mark);
      });
  }

  // cables: [{ id, purpose, a: {x, y, yRoute}, b: {x, y, yRoute} | null,
  //            target: { text, group, top, bottom } | null }]   (target nur bei b = null)
  // opts:   { bodyWidth, gap, pad, minGap, lineH, labelPad, labelRoom, laneMax, keep(id) } – labelRoom = Platz rechts vom Schrankkörper in px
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
        stubInfo.set(c.id, { y, text: overflow ? "" : c.target.text, more: overflow && i === slots - 1 ? list.length - slots + 1 : 0 });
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
    const gapFor = (n) => (n > 1 ? Math.min(o.gap, Math.max(1.5, (o.laneMax - o.pad * 2) / (n - 1))) : o.gap);
    const gaps = { left: gapFor(leftTracks), right: gapFor(rightTracks) };
    const laneWidth = (n) => (n > 0 ? o.pad * 2 + (n - 1) * gapFor(n) : 0);
    const leftWidth = laneWidth(leftTracks);
    const rightWidth = laneWidth(rightTracks);
    const labelX = W + Math.max(rightWidth, o.pad) + 4;
    const chars = Math.min(LABEL.max, Math.floor((o.labelRoom - (labelX - W)) / LABEL.px));
    const words = chars >= LABEL.min;
    const labelText = ({ text, more }) => (more ? `+${more}${words ? " weitere" : ""}` : text && (words ? fitLabel(text, chars) : "→"));

    const out = items.map((it) => {
      const { c } = it;
      const lx = r1(it.lane === "left" ? -(o.pad + it.track * gaps.left) : W + o.pad + it.track * gaps.right);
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
          label: labelText(info) ? { x: r1(labelX), y: info.y, text: labelText(info) } : null,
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
    thinMarks(out, o.keep);
    return { cables: out, leftWidth, rightWidth };
  }

  // Kabelnummern sortieren wie Zahlen (9 vor 10). Eine Liste nach Nummer, die ohne am Ende; nummeriert niemand, bleibt die Reihenfolge.
  const byCableNo = (a, b) => String(a || "").localeCompare(String(b || ""), "de", { numeric: true });
  const inNumberOrder = (list, no = (c) => c.cable_no) => (list.some(no) ? [...list].sort((a, b) => !no(a) - !no(b) || byCableNo(no(a), no(b))) : list);

  function lengthText(cm) {
    if (!Number.isInteger(cm)) return "";
    if (cm < 100) return `${cm} cm`;
    return `${String(cm / 100).replace(".", ",")} m`;
  }

  function vlanText(c) {
    if (c.trunk) return `Trunk · nativ ${c.vlan || "—"}${c.tagged_vlans ? " · getaggt " + c.tagged_vlans : ""}`;
    return c.vlan ? `VLAN ${c.vlan}` : "";
  }

  // Kabel zu einem Gerät, das in keinem Schrank hängt (racks-patch.js „Gerät außerhalb des Schranks“): „PC Empfang (Büro 2)“.
  const outsideName = (peer) => `${peer.device}${peer.room ? ` (${peer.room})` : ""}`;

  // Kabelliste eines Schranks. `peerFor(localPortId)` liefert die Gegenstelle in einem anderen
  // Schrank ({ rack, device, port }) oder außerhalb ({ outside, device, room }) — in der Oberfläche rackPeerFor aus rack-tools.js.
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
        const peerPort = peer && !peer.outside ? peer.portText || `Port ${peer.port}` : "";
        const device = !peer ? "anderer Schrank" : peer.outside ? outsideName(peer) : `${peer.rack} / ${peer.device}`;
        to = { text: [device, peerPort].filter(Boolean).join(", "), device, port: peerPort, side: null, inRack: false };
      }
      const purpose = M.effectivePurpose(c);
      rows.push({
        id: c.id,
        no: c.cable_no || "",
        planned: c.planned === true,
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

  // Kabelübersicht: Kabel nach Gerätepaaren. units = gezeigte Schränke von links nach rechts [{ rack: { id, name }, devices }],
  // peerFor(localPortId) = Gegenstelle in einem nicht gezeigten Schrank ({ rack, device, port, portText, label }).
  // Leserichtung je Paar: Patchfeld zuerst (von dort wird gesteckt), sonst das weiter links/oben eingebaute Gerät.
  // Rückgabe: Abschnitte { key: 'between' | 'rack:<id>' | 'outside' | 'out:<Zielschrank>', title, count, groups }, leere fehlen; nach
  // außen je Zielschrank einer. Eine Gruppe trägt kind 'between' | 'rack' | 'outside' | 'out'. 'outside' = Kabel zu Geräten, die in
  // keinem Schrank hängen: je Schrankgerät eine Gruppe, das Gerät außerhalb steht in der Zeile (to.short, sein Raum in to.label).
  function cableGroups(units, connections, peerFor) {
    const list = units || [];
    const byPort = new Map();
    list.forEach((unit, i) => (unit.devices || []).forEach((d) => (d.ports || []).forEach((p) => byPort.set(p.id, { unit: i, d, p }))));
    const place = (e) => [e.unit, e.d.position_u || 0, M.sideOf(e.d) === "rear" ? 1 : 0, e.d.id];
    const rank = (e) => [e.d.type === "patchpanel" ? 0 : 1, ...place(e)];
    const cmp = (x, y) => {
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
      return 0;
    };
    const groups = new Map();
    const seen = new Set();
    for (const c of connections || []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      let a = byPort.get(c.port_a_id);
      let b = byPort.get(c.port_b_id);
      if (!a && !b) continue;
      if (!a || (b && cmp(rank(b), rank(a)) < 0)) [a, b] = [b, a];
      const peer = !b && peerFor ? peerFor(a.p.id) : null;
      const outside = !!peer && !!peer.outside;
      const kind = outside ? "outside" : !b ? "out" : a.unit === b.unit ? "rack" : "between";
      const section = kind === "rack" ? `rack:${list[a.unit].rack.id}` : kind === "out" ? `out:${peer ? peer.rack : ""}` : kind;
      const key = `${section}|${a.d.id}|${b ? b.d.id : outside ? "" : peer ? `${peer.rack}/${peer.device}` : "?"}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key, section, kind, order: [place(a), b ? place(b) : [Infinity]],
          a: { deviceId: a.d.id, name: a.d.name, rack: list[a.unit].rack.name },
          b: b ? { deviceId: b.d.id, name: b.d.name, rack: list[b.unit].rack.name }
            : outside ? { deviceId: null, name: "außerhalb", rack: "" }
              : { deviceId: null, name: peer ? peer.device : "anderer Schrank", rack: peer ? peer.rack : "" },
          cables: [],
        });
      }
      const purpose = M.effectivePurpose(c);
      const peerText = peer && !outside ? peer.portText || `Port ${peer.port}` : "";
      groups.get(key).cables.push({
        id: c.id, no: c.cable_no || "", planned: c.planned === true, purpose, purposeLabel: M.PURPOSE_LABELS[purpose], mark: M.PURPOSE_MARKS[purpose], nr: a.p.port_number,
        from: { portId: a.p.id, short: M.portShort(a.p, a.d), label: a.p.label || "" },
        to: b
          ? { portId: b.p.id, short: M.portShort(b.p, b.d), label: b.p.label || "" }
          : outside ? { portId: c.port_b_id, short: peer.device, label: peer.room || "" }
          : { portId: peer?.id || null, short: peerText.replace(/^Port (?=\d+$)/, "") || "?", label: peer?.label || "" },
        cableType: c.cable_type || "", color: c.cable_color || "", length: lengthText(c.length_cm), vlan: vlanText(c), speed: c.speed || "", note: c.note || "",
      });
    }
    const all = [...groups.values()].sort((x, y) => cmp(x.order[0], y.order[0]) || cmp(x.order[1], y.order[1]) || x.b.name.localeCompare(y.b.name, "de", { numeric: true }));
    for (const g of all) g.cables.sort((x, y) => x.nr - y.nr || x.id - y.id);
    const single = list.length === 1;
    const outside = [...new Set(all.filter((g) => g.kind === "out").map((g) => g.b.rack))].sort((x, y) => !x - !y || x.localeCompare(y, "de", { numeric: true }));
    const sections = [
      { key: "between", title: "Zwischen den Schränken" },
      ...list.map((u) => ({ key: `rack:${u.rack.id}`, title: single ? "In diesem Schrank" : `In ${u.rack.name}` })),
      { key: "outside", title: "Geräte außerhalb" },
      ...outside.map((rack) => ({ key: `out:${rack}`, title: rack ? `Nach ${rack}` : "Zu einem anderen Schrank" })),
    ];
    return sections
      .map((s) => {
        const own = all.filter((g) => g.section === s.key);
        return { ...s, groups: own, count: own.reduce((n, g) => n + g.cables.length, 0) };
      })
      .filter((s) => s.count > 0);
  }

  // Suche in der Kabelübersicht: jedes Wort muss vorkommen (Gerät, Schrank, Anschluss, Kabelnummer – auch „Nr. 107“ und „Kabel 107“ –,
  // Beschriftung, Zweck, VLAN, Kabel, Notiz, „geplant“). „a 15“ findet Patchfeld A, Anschluss 15: Zahlen und Wörter bis zwei Zeichen zählen
  // nur als ganzes Wort, sonst träfe „a“ jeden Namen und „19“ jeden „1930“. Ein passender Gerätename zeigt alle Kabel des Paars.
  const wordsOf = (text) => String(text || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const hit = (parts, w) => parts.some((p) => (/^\d+$/.test(w) || w.length <= 2 ? wordsOf(p).includes(w) : String(p || "").toLowerCase().includes(w)));
  function filterCableGroups(sections, query) {
    const words = wordsOf(query);
    if (!words.length) return sections;
    const found = (g) => {
      const rest = words.filter((w) => !hit([g.a.name, g.a.rack, g.b.name, g.b.rack], w));
      return g.cables.filter((k) => rest.every((w) => hit([k.from.short, k.to.short, k.no ? `Kabel Nr. ${k.no}` : "", k.planned ? "geplant" : "", k.from.label, k.to.label, k.purposeLabel, k.vlan, k.speed, k.cableType, k.length, k.note], w)));
    };
    return sections
      .map((s) => {
        const groups = s.groups.map((g) => ({ ...g, cables: found(g) })).filter((g) => g.cables.length);
        return { ...s, groups, count: groups.reduce((n, g) => n + g.cables.length, 0) };
      })
      .filter((s) => s.count > 0);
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

  const api = { layoutCables, assignTracks, cableRows, cableGroups, filterCableGroups, purposeCounts, purposeClass, lengthText, vlanText, byCableNo, inNumberOrder };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackCables = api;
})(typeof window !== "undefined" ? window : globalThis);
