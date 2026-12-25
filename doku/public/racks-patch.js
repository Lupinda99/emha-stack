// racks-patch.js — Patchen und Gebäudeverkabelung, Regeln ohne DOM und ohne Datenbank (2026-12-21).
//
// Ein Modul für Server (rack-patch-routes.js prüft damit VOR dem Speichern, unter Sperre der Ports) und Oberfläche
// (Patch-Modus in Schrank- und Raumansicht, „Reihe patchen", Weg verfolgen, Patchliste, Dosenliste, Beschriftung).
//
// Datenmodell (Migration 202612211000_schrank_dosen.sql):
//   connections            ein Kabel zwischen zwei Ports (vorn gesteckt) – wie bisher, dazu cable_color (Mantelfarbe)
//   patch_outlets          was HINTEN an einem Patchfeld-Port aufgelegt ist: Dose (label, room, location_id, note) oder
//                          Strecke zu einem Port eines anderen Patchfelds (peer_port_id, je Ende eine Zeile)
//   ports.mark, mark_note  reserviert oder defekt, mit Grund (Migration 202612240900_schrank_tausch_pruefung.sql)
//   connections.end_…      Kabel direkt zu einem Gerät, das in keinem Schrank hängt: kein zweiter Anschluss, sondern Gerät und Raum
//                          (Migration 202612241500_kabel_geraet_ausserhalb.sql, unten „Gerät außerhalb des Schranks“)
//   connections.cable_no   Nummer auf dem Etikett; planned (auch devices.planned) = eingetragen, aber noch nicht gesteckt bzw. eingebaut
//                          (Migration 202612251930_schrank_kabelnummern_planung.sql)
// Ein Patchfeld-Port gilt als durchgehend: wer vorn ankommt, geht hinten weiter (und umgekehrt). Daraus ergibt sich der
// Weg „Dose 2.14 → PF1/14 → SW1/14" über beliebig viele Patchfelder.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const C = NODE ? require("./racks-cables.js") : root.dokuRackCables;

  // Mantelfarben (Wort, nie nur Farbe). Dieselbe Liste steht als CHECK in der Migration.
  const COLORS = [
    { id: "blau", label: "Blau", css: "#2f6fd6" },
    { id: "gelb", label: "Gelb", css: "#e3c21b" },
    { id: "gruen", label: "Grün", css: "#2e9d4a" },
    { id: "rot", label: "Rot", css: "#d33b3b" },
    { id: "grau", label: "Grau", css: "#8a8f98" },
    { id: "schwarz", label: "Schwarz", css: "#1d1f23" },
    { id: "weiss", label: "Weiß", css: "#f4f4f4" },
    { id: "orange", label: "Orange", css: "#eb7d1e" },
    { id: "violett", label: "Violett", css: "#8a4fd0" },
    { id: "rosa", label: "Rosa", css: "#e58bb5" },
    { id: "braun", label: "Braun", css: "#8a5a35" },
    { id: "tuerkis", label: "Türkis", css: "#1fb3b3" },
  ];
  const COLOR_IDS = COLORS.map((c) => c.id);
  const colorLabel = (id) => (COLORS.find((c) => c.id === id) || { label: "" }).label;

  const LIMITS = { outletLabel: 40, outletRoom: 120, outletNote: 500, ops: 200, rowCount: 96, markNote: 200, markPorts: 1000, endName: 200, endRoom: 120, cableNo: 20 };

  const str = (v) => (v === null || v === undefined ? "" : String(v));
  // Einzeilig: Steuerzeichen (ein Nullzeichen lehnt Postgres ab) und mehrfache Leerzeichen werden zu einem Leerzeichen.
  // eslint-disable-next-line no-control-regex
  const oneLine = (v) => str(v).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();

  // Handelsübliche Patchkabel-Längen in cm: die Schätzung rundet auf die nächste auf.
  const STANDARD_LENGTHS_CM = [25, 50, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000];
  const U_CM = 4.445;
  const FACE_CM = 48.26;
  const RACK_W_CM = 60;

  // ------------------------------------------------------------------ Markierung eines Anschlusses

  // Reserviert (für etwas, das noch kommt): stecken nur nach Rückfrage, danach gilt die Reservierung als eingelöst.
  // Defekt: nimmt kein Kabel mehr an. Vorschläge („nächster freier“, Reihe, Auffüllen) überspringen beide.
  const MARKS = ["reserviert", "defekt"];
  const MARK_LABELS = { reserviert: "Reserviert", defekt: "Defekt" };
  const markOf = (port) => (port && MARKS.includes(port.mark) ? port.mark : "");
  // „reserviert: Kamera Halle 2“, ohne Grund „defekt“; leer ohne Markierung.
  const markText = (port) => {
    const m = markOf(port);
    return m ? `${m}${port.mark_note ? `: ${port.mark_note}` : ""}` : "";
  };

  // Markierung aus dem Rumpf prüfen ('' hebt sie auf). Rückgabe { error } oder { mark, note }.
  function markFieldsFrom(body) {
    const mark = str(body && body.mark).trim();
    if (mark && !MARKS.includes(mark)) return { error: "Unbekannte Markierung." };
    const note = mark ? str(body.note).trim() : "";
    if (note.length > LIMITS.markNote) return { error: `Der Grund darf höchstens ${LIMITS.markNote} Zeichen haben.` };
    return { mark, note };
  }

  // Frei und ohne Markierung – nur solche Anschlüsse schlägt doku vor.
  function isOpen(g, portId) {
    const hit = g.ports.get(portId);
    return !!hit && !g.connByPort.has(portId) && !markOf(hit.port);
  }

  // ------------------------------------------------------------------ Verträglichkeit

  const COPPER = ["rj45", "dsl", "tae", "isdn", "console", "serial"];
  const kindOf = (k) => (!k ? "rj45" : k);

  // Verträgliche Paare. 'ok' = passt; 'warn' = ungewöhnlich, mit „trotzdem" erlaubt; 'error' = abgelehnt.
  // Nicht genannte Paare gelten als 'warn' (im Zweifel Warnung statt Verbot).
  const PAIRS = [
    ["rj45", "sfp", "warn", "RJ45 an SFP geht nur mit einem RJ45-SFP-Modul (Kupfer)."],
    ["sfp", "fiber", "ok", ""],
    ["dsl", "tae", "ok", ""],
    ["rj45", "dsl", "warn", "Netzwerkport an DSL-Anschluss: bitte prüfen (DSL läuft meist über TAE oder ein Patchfeld)."],
    ["rj45", "tae", "warn", "Netzwerkport an Telefonanschluss: bitte prüfen."],
    ["rj45", "isdn", "warn", "Netzwerkport an ISDN-Anschluss: bitte prüfen."],
    ["rj45", "console", "warn", "Konsolenanschluss an einem Netzwerkport: nur mit Konsolenkabel bzw. Konsolenserver."],
    ["rj45", "fiber", "warn", "Kupfer an Glasfaser geht nur mit Medienkonverter."],
  ];

  // `a`/`b`: { kind, patch } – patch = Port gehört zu einem Patchfeld.
  function compat(a, b) {
    const ka = kindOf(a && a.kind);
    const kb = kindOf(b && b.kind);
    if ((ka === "power") !== (kb === "power")) return { level: "error", text: "Strom lässt sich nur mit Strom verbinden." };
    if (ka === kb) return { level: "ok", text: "" };
    // Ein Patchfeld leitet Kupfer nur durch: DSL, Telefon, Konsole … über das Patchfeld ist der Normalfall.
    const patchEnd = (a && a.patch && ka === "rj45") || (b && b.patch && kb === "rj45");
    if (patchEnd && COPPER.includes(ka) && COPPER.includes(kb)) return { level: "ok", text: "" };
    const hit = PAIRS.find(([x, y]) => (x === ka && y === kb) || (x === kb && y === ka));
    if (hit) return { level: hit[2], text: hit[3] };
    return { level: "warn", text: `Ungewöhnliche Kombination: ${M.kindName(ka)} an ${M.kindName(kb)}.` };
  }

  // Ablehnende Prüfung eines neuen Kabels. `a`/`b`: { portId, deviceId, kind, patch, customerId, busy (Text oder ""),
  // text (Name für Meldungen), mark, markNote }.
  // Rückgabe { errors: [Text], warnings: [Text] }.
  function checkConnect(a, b) {
    const errors = [];
    const warnings = [];
    if (!a || !b) return { errors: ["Port nicht gefunden."], warnings };
    if (a.portId === b.portId) errors.push("Ein Port lässt sich nicht mit sich selbst verbinden.");
    else if (a.deviceId === b.deviceId) errors.push("Beide Ports gehören zum selben Gerät.");
    if (a.customerId !== undefined && b.customerId !== undefined && a.customerId !== b.customerId) errors.push("Die Ports gehören zu unterschiedlichen Kunden.");
    if (a.busy) errors.push(a.busy);
    if (b.busy && b.portId !== a.portId) errors.push(b.busy);
    for (const e of a.portId === b.portId ? [a] : [a, b]) {
      const why = e.markNote ? ` (${e.markNote})` : "";
      if (e.mark === "defekt") errors.push(`${e.text || "Der Anschluss"} ist defekt${why}.`);
      else if (e.mark === "reserviert") warnings.push(`${e.text || "Der Anschluss"} ist reserviert${why}.`);
    }
    const c = compat(a, b);
    if (c.level === "error") errors.push(c.text);
    else if (c.level === "warn") warnings.push(c.text);
    return { errors, warnings };
  }

  // Vorgaben aus „Nächstes Kabel“ bzw. dem Rumpf: Zweck, Farbe, Länge (cm), Kabelart. Rückgabe { error } oder Werte.
  function cableDefaultsFrom(body) {
    const b = body || {};
    const color = String(b.cable_color || "").trim();
    if (color && !COLOR_IDS.includes(color)) return { error: "Unbekannte Kabelfarbe." };
    const type = String(b.cable_type || "").trim().slice(0, 100);
    return { cable_color: color, cable_type: type };
  }

  // ------------------------------------------------------------------ Kabelnummern

  // Was auf dem Etikett am Kabel steht: „107“ oder „K-012“, je Kunde einmalig (lib/cable-numbers.js). Rückgabe { error } oder { value }.
  function cableNoFrom(raw) {
    const value = oneLine(raw);
    if (value.length > LIMITS.cableNo) return { error: `Die Kabelnummer darf höchstens ${LIMITS.cableNo} Zeichen haben.` };
    return { value };
  }
  const cableNoKey = (no) => str(no).trim().toLowerCase();
  // Die nächste: die letzte Zahl im Text zählt hoch, führende Nullen bleiben („101“ → „102“, „K-009“ → „K-010“). Leer, wenn es nicht weitergeht
  // (keine Zahl oder zu lang).
  function nextCableNo(no) {
    if (!/\d/.test(str(no))) return "";
    const next = outletSeries(no, 2)[1];
    return next.length > LIMITS.cableNo ? "" : next;
  }
  const { byCableNo, inNumberOrder } = C;
  // „101 bis 124“; Lücken und einzelne Nummern für sich: „101 bis 110, 9001“. Höchstens drei Gruppen.
  function cableNoRanges(nos) {
    const runs = [];
    for (const no of nos.filter(Boolean).sort(byCableNo)) {
      const last = runs[runs.length - 1];
      if (last && cableNoKey(nextCableNo(last.to)) === cableNoKey(no)) last.to = no;
      else runs.push({ from: no, to: no });
    }
    return runs.slice(0, 3).map((r) => (r.from === r.to ? r.from : `${r.from} bis ${r.to}`)).join(", ") + (runs.length > 3 ? " …" : "");
  }
  // In welcher Reihenfolge alle Kabel ohne Nummer ihre bekommen: Schrank nach Name, darin von oben nach unten, je Gerät der Reihe nach.
  // Ein Kabel zählt beim ersten Anschluss, an dem man es antrifft.
  function numberingOrder(g) {
    const rackOrder = new Map([...g.racks.values()].sort((a, b) => byCableNo(a.name, b.name) || a.id - b.id).map((r, i) => [r.id, i]));
    const devices = [...g.devices.values()].filter((d) => !d.outside).sort((a, b) =>
      rackOrder.get(a.rack_id) - rackOrder.get(b.rack_id) || (a.position_u || 0) - (b.position_u || 0) || (M.sideOf(a) === "rear") - (M.sideOf(b) === "rear") || a.id - b.id);
    const order = new Set();
    for (const d of devices) {
      for (const p of [...(d.ports || [])].sort((a, b) => a.port_number - b.port_number)) {
        const c = g.connByPort.get(p.id);
        if (c && !c.cable_no) order.add(c.id);
      }
    }
    return [...order];
  }

  // ------------------------------------------------------------------ Geplant

  const isPlanned = (x) => !!x && x.planned === true;
  // Der Graph ohne Geplantes: so, wie der Schrank heute dasteht. Für alles, was sagt, was läuft oder ausfällt.
  function installed(g) {
    const some = [g.devices, g.conns].some((map) => [...map.values()].some(isPlanned));
    if (!some) return g;
    const now = (list) => (list || []).filter((x) => !isPlanned(x));
    const devices = now(g.data.devices);
    const ports = new Set(devices.flatMap((d) => (d.ports || []).map((p) => p.id)));
    return buildGraph({
      ...g.data, devices, connections: now(g.data.connections),
      outlets: (g.data.outlets || []).filter((o) => ports.has(o.port_id) && (!o.peer_port_id || ports.has(o.peer_port_id))),
    });
  }

  // ------------------------------------------------------------------ Länge schätzen

  function roundUpLength(cm) {
    if (!(cm > 0)) return null;
    const hit = STANDARD_LENGTHS_CM.find((l) => l >= cm);
    return hit || Math.ceil(cm / 500) * 500;
  }

  // Lage eines Anschlusses für die Schätzung: { rackId, u (HE von oben, 0 = Oberkante, Bruchteile erlaubt), x (0..1 über
  // die 19"-Breite), side ('front'|'rear'), rackHeightU, rackDepthMm, room: { id, row, pos } | null }.
  // Gleicher Schrank: senkrecht + waagerecht + Zugabe (über die Seite zur Gegenseite + Schranktiefe). Verschiedene Schränke
  // im selben Raum: hoch in die Trasse, hinüber, hinunter. Sonst unbekannt (null).
  function estimateLengthCm(a, b) {
    if (!a || !b) return null;
    if (a.rackId === b.rackId) {
      let cm = Math.abs(a.u - b.u) * U_CM + Math.abs((a.x || 0.5) - (b.x || 0.5)) * FACE_CM + 30;
      if (a.side !== b.side) cm += (a.rackDepthMm ? a.rackDepthMm / 10 : 80) + 20;
      return roundUpLength(cm);
    }
    if (!a.room || !b.room || a.room.id !== b.room.id) return null;
    const up = (e) => e.u * U_CM + 30;
    let horizontal = Math.abs((a.room.pos || 1) - (b.room.pos || 1)) * RACK_W_CM;
    if (a.room.row !== b.room.row) horizontal += Math.abs((a.room.row || 1) - (b.room.row || 1)) * 220;
    return roundUpLength(up(a) + up(b) + horizontal + 50);
  }

  // ------------------------------------------------------------------ Reihe patchen

  // Ports in der Reihenfolge, in der man sie steckt: nach Nummer, nur eine Art (rj45 zählt mit Sonderarten nicht).
  // `start` = Port-ID des ersten Ports, `step` = 1 (jeder) oder 2 (jeder zweite, z. B. „nur ungerade").
  function pickSeries(ports, startId, count, step) {
    const list = [...(ports || [])].sort((x, y) => x.port_number - y.port_number);
    const i0 = list.findIndex((p) => p.id === startId);
    if (i0 < 0) return [];
    const out = [];
    for (let i = i0; i < list.length && out.length < count; i += Math.max(1, step || 1)) out.push(list[i]);
    return out;
  }

  // Plan für „Reihe patchen": Paare (a[i] ↔ b[i]) mit Prüfung je Paar. `busyText(portId)` liefert "" oder den Grund,
  // `info(port)` → { kind, patch, deviceId }. Rückgabe { pairs: [{ index, a, b, errors, warnings }], short: Text|"" }.
  function rowPlan({ fromPorts, toPorts, fromStart, toStart, count, fromStep = 1, toStep = 1 }, { busyText, info }) {
    const n = Math.max(0, Math.min(LIMITS.rowCount, Number(count) || 0));
    const as = pickSeries(fromPorts, fromStart, n, fromStep);
    const bs = pickSeries(toPorts, toStart, n, toStep);
    const pairs = [];
    const used = new Set();
    for (let i = 0; i < Math.min(as.length, bs.length); i++) {
      const pa = as[i];
      const pb = bs[i];
      const ia = { ...info(pa), portId: pa.id, busy: busyText(pa.id) };
      const ib = { ...info(pb), portId: pb.id, busy: busyText(pb.id) };
      const res = checkConnect(ia, ib);
      for (const p of [pa, pb]) {
        if (used.has(p.id)) res.errors.push("Port kommt in der Reihe doppelt vor.");
        used.add(p.id);
      }
      pairs.push({ index: i + 1, a: pa, b: pb, errors: res.errors, warnings: res.warnings });
    }
    const short = as.length < n || bs.length < n ? `Nur ${Math.min(as.length, bs.length)} von ${n} Paaren möglich: ${as.length < n ? "am ersten Gerät" : "am zweiten Gerät"} gehen die Ports aus.` : "";
    return { pairs, short };
  }

  // ------------------------------------------------------------------ Dosen

  const MAX_ID = 2147483647;

  // Felder einer Dose aus dem Rumpf prüfen. Rückgabe { error } oder { label, room, location_id, note }.
  function outletFieldsFrom(b) {
    const label = str(b && b.label).trim();
    const room = str(b && b.room).trim();
    const note = str(b && b.note).trim();
    if (!label) return { error: "Bitte eine Bezeichnung für die Dose angeben (z. B. 2.14)." };
    if (label.length > LIMITS.outletLabel) return { error: `Die Bezeichnung der Dose darf höchstens ${LIMITS.outletLabel} Zeichen haben.` };
    if (room.length > LIMITS.outletRoom) return { error: `Raum/Ort darf höchstens ${LIMITS.outletRoom} Zeichen haben.` };
    if (note.length > LIMITS.outletNote) return { error: `Die Notiz darf höchstens ${LIMITS.outletNote} Zeichen haben.` };
    let loc = null;
    if (b && b.location_id !== undefined && b.location_id !== null && b.location_id !== "") {
      loc = Number(b.location_id);
      // Obergrenze wie die INTEGER-Spalte (Review 3, K4: sonst 500 statt 400).
      if (!Number.isInteger(loc) || loc < 1 || loc > MAX_ID) return { error: "Ungültiger Standort." };
    }
    return { label, room, location_id: loc, note };
  }

  // Fortlaufende Bezeichnungen ab einer ersten („2.01" → 2.01, 2.02 …; „A-9" → A-9, A-10): die letzte Zahl zählt hoch,
  // führende Nullen bleiben in ihrer Breite. Ohne Zahl wird „-1", „-2" … angehängt.
  function outletSeries(first, count) {
    const s = str(first).trim();
    const n = Math.max(0, Math.min(LIMITS.rowCount, Number(count) || 0));
    const m = /^(.*?)(\d+)(\D*)$/.exec(s);
    const out = [];
    for (let i = 0; i < n; i++) {
      if (!m) out.push(`${s}-${i + 1}`);
      else {
        const num = String(BigInt(m[2]) + BigInt(i));
        out.push(`${m[1]}${num.padStart(m[2].length, "0")}${m[3]}`);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ Gerät außerhalb des Schranks

  // Ein Kabel zu PC, Drucker oder Kamera hat nur einen Anschluss. Damit Weg, Prüfung, Tausch und „Was hängt daran?“ damit rechnen wie
  // mit jedem anderen, steht am anderen Ende ein gedachter Anschluss an einem gedachten Gerät (buildGraph). Seine Kennung ist negativ,
  // also nie eine echte, und liegt weit unter denen eines geplanten Geräts (racks-swap.js plannedDevice).
  const OUTSIDE_PORT = 1e9;
  const OUTSIDE_INVENTORY = 1e10;
  const isOutside = (conn) => !!conn && (conn.port_b_id === null || conn.port_b_id < 0);
  const withOutsideEnds = (connections) => (connections || []).map((c) => (c.port_b_id === null ? { ...c, port_b_id: -OUTSIDE_PORT - c.id } : c));
  // „PC Empfang (Büro 2)“
  const outsideText = (conn) => `${conn.end_name}${conn.end_room ? ` (${conn.end_room})` : ""}`;

  // Angaben zum Gerät außerhalb aus dem Rumpf prüfen: { device_id (Inventar) oder name, room }. Rückgabe { error } oder die Felder.
  function outsideEndFrom(raw) {
    const e = raw && typeof raw === "object" ? raw : {};
    const name = str(e.name).trim();
    const room = str(e.room).trim();
    const id = str(e.device_id).trim() === "" ? null : Number(e.device_id);
    if (id !== null && (!Number.isInteger(id) || id < 1 || id > MAX_ID)) return { error: "Ungültiges Gerät." };
    if (id === null && !name) return { error: "Bitte ein Gerät wählen oder einen Namen eintragen." };
    if (name.length > LIMITS.endName) return { error: `Der Name darf höchstens ${LIMITS.endName} Zeichen haben.` };
    if (room.length > LIMITS.endRoom) return { error: `Raum/Ort darf höchstens ${LIMITS.endRoom} Zeichen haben.` };
    return { end_device_id: id, end_name: name, end_room: room };
  }

  // ------------------------------------------------------------------ Weg verfolgen

  // Graph aus den Kundendaten (GET /api/customers/:id/patch): racks [{id,name,…}], devices [{id,name,type,rack_id,
  // library_model,ports:[{id,port_number,kind,label}]}], connections, outlets [{port_id,label,room,location_name,
  // peer_port_id,…}].
  function buildGraph(data) {
    const d = data || {};
    const racks = new Map((d.racks || []).map((r) => [r.id, r]));
    const devices = new Map();
    const ports = new Map();
    for (const dev of d.devices || []) {
      devices.set(dev.id, dev);
      for (const p of dev.ports || []) ports.set(p.id, { port: p, device: dev });
    }
    const connByPort = new Map();
    const conns = new Map();
    for (const c of withOutsideEnds(d.connections)) {
      if (isOutside(c)) {
        // Hängt ein Inventargerät an mehreren Kabeln, ist es trotzdem nur ein Gerät.
        const id = c.end_device_id ? -OUTSIDE_INVENTORY - c.end_device_id : c.port_b_id;
        if (!devices.has(id)) devices.set(id, { id, name: c.end_name, type: "outside", outside: true, rack_id: null, inventory_id: c.end_device_id || null, ports: [] });
        const dev = devices.get(id);
        const here = ports.get(c.port_a_id);
        const port = { id: c.port_b_id, port_number: dev.ports.length + 1, kind: here ? here.port.kind : "rj45", label: "", room: c.end_room || "" };
        dev.ports.push(port);
        ports.set(port.id, { port, device: dev });
      }
      conns.set(c.id, c);
      connByPort.set(c.port_a_id, c);
      connByPort.set(c.port_b_id, c);
    }
    const outletByPort = new Map((d.outlets || []).map((o) => [o.port_id, o]));
    return { racks, devices, ports, conns, connByPort, outletByPort, data: d };
  }

  const isPatch = (g, portId) => {
    const hit = g.ports.get(portId);
    return !!hit && hit.device.type === "patchpanel";
  };

  // Weiter von `portId` aus, angekommen über `via` ('front' = Patchkabel, 'rear' = Rückseite). Sammelt Schritte.
  function walk(g, portId, via, seen, hops, connIds) {
    let cur = portId;
    let arrived = via;
    for (let guard = 0; guard < 64; guard++) {
      if (arrived === "front") {
        // Über das Patchkabel angekommen: nur ein Patchfeld leitet nach hinten weiter.
        if (!isPatch(g, cur)) return;
        const o = g.outletByPort.get(cur);
        if (!o) return;
        if (o.peer_port_id) {
          if (seen.has(o.peer_port_id) || !g.ports.has(o.peer_port_id)) return;
          seen.add(o.peer_port_id);
          hops.push({ type: "port", portId: o.peer_port_id, link: "rear" });
          cur = o.peer_port_id;
          arrived = "rear";
          continue;
        }
        hops.push({ type: "outlet", outlet: o, portId: cur });
        return;
      }
      const c = g.connByPort.get(cur);
      if (!c) return;
      const next = c.port_a_id === cur ? c.port_b_id : c.port_a_id;
      if (seen.has(next)) return;
      seen.add(next);
      connIds.push(c.id);
      hops.push({ type: "port", portId: next, link: "front", connId: c.id });
      cur = next;
      arrived = "front";
    }
  }

  // Der ganze Weg durch einen Port: Schritte von einem Ende zum anderen, Dose bzw. Gerät außerhalb des Schranks zuerst.
  // Rückgabe { hops: [{ type: 'port', portId } | { type: 'outlet', outlet }], connIds, outletPortIds, crossesPatch }.
  function tracePath(g, startPortId) {
    if (!g.ports.has(startPortId)) return { hops: [], connIds: [], outletPortIds: [], crossesPatch: false };
    const seen = new Set([startPortId]);
    const fwd = [];
    const back = [];
    const connF = [];
    const connB = [];
    walk(g, startPortId, "rear", seen, fwd, connF); // über das Patchkabel hinaus
    if (isPatch(g, startPortId)) walk(g, startPortId, "front", seen, back, connB); // über die Rückseite hinaus
    let hops = [...back.reverse(), { type: "port", portId: startPortId }, ...fwd];
    const connIds = [...connB.reverse(), ...connF];
    // Dose oder Gerät außerhalb an den Anfang; sonst ein Patchfeld-freies Ende (das aktive Gerät) ans Ende.
    const afar = (h) => h.type === "outlet" || !!g.ports.get(h.portId)?.device.outside;
    if (afar(hops[hops.length - 1]) && !afar(hops[0])) hops = hops.reverse();
    else if (!afar(hops[0]) && hops.length > 1 && !isPatch(g, hops[0].portId) && isPatch(g, hops[1].portId) && isPatch(g, hops[hops.length - 1].portId)) hops = hops.reverse();
    const outletPortIds = hops.filter((h) => h.type === "outlet").map((h) => h.portId);
    const crossesPatch = hops.some((h) => h.type === "port" && isPatch(g, h.portId));
    return { hops, connIds, outletPortIds, crossesPatch };
  }

  // Kurzname eines Ports im Weg: „Gerät/Port" (Port wie am Gerät: Nummer oder Name), außerhalb des Schranks „Gerät (Raum)“.
  const outsideHop = (hit) => outsideText({ end_name: hit.device.name, end_room: hit.port.room });
  function hopPortText(g, portId) {
    const hit = g.ports.get(portId);
    if (!hit) return "?";
    return hit.device.outside ? outsideHop(hit) : `${hit.device.name}/${M.portShort(hit.port, hit.device)}`;
  }
  // Ausgeschrieben: „SW1, Port 7“.
  function portText(g, portId) {
    const hit = g.ports.get(portId);
    if (!hit) return "?";
    return hit.device.outside ? outsideHop(hit) : `${hit.device.name}, ${M.portDisplay(hit.port, hit.device)}`;
  }

  function outletText(o) {
    if (!o) return "";
    const where = [o.room, o.location_name].filter(Boolean).join(", ");
    return `Dose ${o.label}${where ? ` (${where})` : ""}`;
  }

  // Der Weg als Folge von Stationen und dem, was dazwischen liegt – für das Bild (racks-way-ui.js):
  //   { type: "station", kind: "dose" | "panel" | "device" | "outside", portId, device, port, outlet }
  //   { type: "leg", conn }   conn = das Kabel dazwischen, null = fest verlegt (Dose oder Strecke hinter dem Patchfeld)
  function wayOf(g, path) {
    const out = [];
    let before = null;
    for (const h of path.hops || []) {
      const hit = h.type === "port" ? g.ports.get(h.portId) : null;
      if (h.type === "port" && !hit) continue;
      if (before) {
        const c = h.type === "port" && before.type === "port" ? g.connByPort.get(h.portId) : null;
        out.push({ type: "leg", conn: c && c === g.connByPort.get(before.portId) ? c : null });
      }
      out.push(hit
        ? { type: "station", kind: hit.device.outside ? "outside" : hit.device.type === "patchpanel" ? "panel" : "device", portId: h.portId, device: hit.device, port: hit.port, outlet: null }
        : { type: "station", kind: "dose", portId: null, device: null, port: null, outlet: h.outlet });
      before = h;
    }
    return out;
  }

  // Textzeile des Wegs: „Dose 2.14 (Büro 2) → PF1/14 → SW1/14"; ein Schrankwechsel steht in eckigen Klammern davor. Ist alles daran geplant,
  // endet er mit „(geplant)“, sonst steht es an dem Kabel, das noch fehlt: „PF1/14 – geplant → SW1/14“.
  function pathText(g, path) {
    const conns = (path.connIds || []).map((id) => g.conns.get(id));
    const all = conns.length > 0 && conns.every(isPlanned);
    const open = (h, before) => {
      const c = !all && h.type === "port" && before?.type === "port" ? g.connByPort.get(h.portId) : null;
      return isPlanned(c) && c === g.connByPort.get(before.portId);
    };
    const parts = [];
    let lastRack = null;
    for (const h of path.hops || []) {
      if (h.type === "outlet") {
        parts.push(outletText(h.outlet));
        continue;
      }
      const hit = g.ports.get(h.portId);
      const rackId = hit ? hit.device.rack_id : null;
      const rack = rackId !== null ? g.racks.get(rackId) : null;
      const prefix = lastRack !== null && rackId !== lastRack && rack ? `[${rack.name}] ` : "";
      lastRack = rackId;
      parts.push(prefix + hopPortText(g, h.portId));
    }
    return parts.map((t, i) => (i ? `${open(path.hops[i], path.hops[i - 1]) ? " – geplant → " : " → "}${t}` : t)).join("") + (all ? " (geplant)" : "");
  }

  // ------------------------------------------------------------------ Freie Anschlüsse eines Schranks

  // Wie viele Anschlüsse noch frei sind (Kopf der Schrankansicht): am Patchfeld, am Switch und dessen SFP-Plätze. Reserviertes, Defektes und
  // Geplantes ist nicht frei. null = gibt es dort nicht.
  function openCounts(g, rackIds) {
    const wanted = new Set(rackIds);
    const n = { panel: null, switch: null, sfp: null };
    for (const d of g.devices.values()) {
      if (!wanted.has(d.rack_id) || isPlanned(d) || !["patchpanel", "switch"].includes(d.type)) continue;
      for (const p of d.ports || []) {
        const kind = kindOf(p.kind);
        const key = d.type === "patchpanel" ? (kind === "power" ? "" : "panel") : kind === "rj45" ? "switch" : ["sfp", "fiber"].includes(kind) ? "sfp" : "";
        if (key) n[key] = (n[key] || 0) + (isOpen(g, p.id) ? 1 : 0);
      }
    }
    return n;
  }
  // „15 am Patchfeld, 11 am Switch, 2 SFP“; leer ohne Patchfeld und Switch, SFP nur, wenn noch einer frei ist.
  function openCountsText(n) {
    return [n.panel === null ? "" : `${n.panel} am Patchfeld`, n.switch === null ? "" : `${n.switch} am Switch`, n.sfp ? `${n.sfp} SFP` : ""].filter(Boolean).join(", ");
  }

  // ------------------------------------------------------------------ Patchliste und Beschriftung (Paket D)

  // Zeilen der Patchliste für die Ports der gegebenen Schränke: eine Zeile je Weg (nicht je Kabel), mit Dose,
  // Patchfeld-Port (erster auf dem Weg), aktivem Ende (letzter Nicht-Patchfeld-Port) und dem ganzen Weg als Text.
  // sort: 'patchfeld' | 'switch'.
  function patchRows(g, rackIds, sort = "patchfeld") {
    const wanted = new Set(rackIds || []);
    const done = new Set();
    const rows = [];
    for (const [portId, hit] of g.ports) {
      if (!wanted.has(hit.device.rack_id)) continue;
      if (!g.connByPort.has(portId) && !g.outletByPort.has(portId)) continue;
      const path = tracePath(g, portId);
      const portHops = path.hops.filter((h) => h.type === "port");
      const key = portHops.map((h) => h.portId).sort((x, y) => x - y).join("-") + (path.outletPortIds.length ? "+o" : "");
      if (done.has(key)) continue;
      done.add(key);
      const panelHop = portHops.find((h) => isPatch(g, h.portId)) || null;
      const actives = portHops.filter((h) => !isPatch(g, h.portId));
      const active = actives.length ? actives[actives.length - 1] : null;
      const other = actives.length > 1 ? actives[0] : null;
      const outlet = (path.hops.find((h) => h.type === "outlet") || {}).outlet || null;
      const ref = (h) => (h ? { portId: h.portId, text: hopPortText(g, h.portId), device: g.ports.get(h.portId).device.name, nr: g.ports.get(h.portId).port.port_number } : null);
      const firstConn = path.connIds.length ? g.conns.get(path.connIds[0]) : null;
      rows.push({
        key, outlet: outlet ? outletText(outlet) : "", outletLabel: outlet ? outlet.label : "",
        panel: ref(panelHop), active: ref(active), other: ref(other),
        // Beide Enden eines Wegs mit Strecke stehen in der Liste: alle Patchfeld-Anschlüsse und alle aktiven Enden in Wegrichtung.
        panels: portHops.filter((h) => isPatch(g, h.portId)).map(ref), actives: actives.map(ref),
        path: pathText(g, path), connIds: path.connIds,
        purpose: firstConn ? M.effectivePurpose(firstConn) : "",
        numbers: path.connIds.map((id) => g.conns.get(id).cable_no).filter(Boolean), planned: path.connIds.some((id) => isPlanned(g.conns.get(id))),
      });
    }
    const cmpRef = (x, y) => {
      if (!x && !y) return 0;
      if (!x) return 1;
      if (!y) return -1;
      return x.device.localeCompare(y.device, "de", { numeric: true }) || x.nr - y.nr;
    };
    rows.sort((x, y) => (sort === "switch" ? cmpRef(x.active, y.active) || cmpRef(x.panel, y.panel) : cmpRef(x.panel, y.panel) || cmpRef(x.active, y.active)) || x.key.localeCompare(y.key));
    return rows;
  }

  // Reihenfolge der Vorschau „Reihe patchen“: Konflikte zuerst, dann Zeilen mit Hinweis, dann die sauberen; innerhalb jeder
  // Gruppe bleibt die Reihenfolge der Reihe (die laufende Nummer `index` bleibt die der Reihe).
  function conflictsFirst(pairs) {
    const rank = (x) => (x.errors && x.errors.length ? 0 : x.warnings && x.warnings.length ? 1 : 2);
    return (pairs || []).map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map((e) => e.x);
  }

  // Was hinten an einem Anschluss aufliegt (Gebäudeverkabelung): { kind: 'dose' | 'strecke', text } oder null. Der Text steht im
  // Tooltip/aria-label des Anschlusses und in der 3D-Info: „Dose 2.05, Büro 2" bzw. „Strecke → PF extern/3".
  function rearOf(g, portId) {
    const o = g && g.outletByPort && g.outletByPort.get(portId);
    if (!o) return null;
    if (o.peer_port_id) return { kind: "strecke", text: `Strecke → ${hopPortText(g, o.peer_port_id)}` };
    const where = [o.room, o.location_name].filter(Boolean).join(", ");
    return { kind: "dose", label: o.label, text: `Dose ${o.label}${where ? `, ${where}` : ""}` };
  }

  // Beschriftung je Kabel (beide Enden): am Ende A steht „→ B", am Ende B „→ A". Kurz für Etiketten.
  function labelRows(g, connIds) {
    const out = [];
    for (const id of connIds || []) {
      const c = g.conns.get(id);
      if (!c) continue;
      const a = hopPortText(g, c.port_a_id);
      const b = hopPortText(g, c.port_b_id);
      const extra = [c.cable_color ? colorLabel(c.cable_color) : "", C.lengthText(c.length_cm)].filter(Boolean).join(" · ");
      out.push({ id: c.id, no: c.cable_no || "", endA: { here: a, there: b }, endB: { here: b, there: a }, extra, purpose: M.effectivePurpose(c) });
    }
    return inNumberOrder(out, (r) => r.no);
  }

  // CSV mit Semikolon (Excel, deutsch); Felder in Anführungszeichen, Formel-Anfänge entschärft.
  function csvCell(v) {
    let s = str(v);
    // Auch führendes Tab/Zeilenende (OWASP CSV-Injection; Review 3, K2).
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }
  const csvText = (rows) => `\ufeff${rows.map((cells) => cells.map(csvCell).join(";")).join("\r\n")}\r\n`; // BOM: sonst liest Excel Umlaute falsch

  // Kabelliste des Kunden: Zeilen aus GET /api/customers/:id/connections, mit Schrank, Gerät und Anschluss beider Enden.
  const listPort = (c, side) => M.peerPortText(c[`port_${side}_kind`], c[`port_${side}_number`], c[`port_${side}_ordinal`], c[`device_${side}_model`]);
  // Schrank, Gerät, Anschluss, Beschriftung des fernen Endes; bei einem Gerät außerhalb steht statt der Beschriftung sein Raum.
  const listFar = (c) => (isOutside(c) ? ["außerhalb", c.end_name, "", c.end_room || ""] : [c.rack_b_name, c.device_b_name, listPort(c, "b"), c.port_b_label || ""]);
  function cableListCsv(connections) {
    const head = ["Nummer", "Schrank A", "Gerät A", "Port A", "Beschriftung A", "Schrank B", "Gerät B", "Port B", "Beschriftung B", "Zweck", "VLAN", "Geschwindigkeit", "Kabeltyp", "Farbe", "Länge", "Stand", "Notiz"];
    return csvText([head, ...inNumberOrder(connections).map((c) => [
      c.cable_no, c.rack_a_name, c.device_a_name, listPort(c, "a"), c.port_a_label, ...listFar(c), M.PURPOSE_LABELS[M.effectivePurpose(c)],
      c.trunk ? `Trunk, native ${c.vlan || "—"}${c.tagged_vlans ? `, getaggt ${c.tagged_vlans}` : ""}` : c.vlan,
      c.speed, c.cable_type, c.cable_color ? colorLabel(c.cable_color) : "", C.lengthText(c.length_cm), isPlanned(c) ? "geplant" : "gesteckt", c.note,
    ])]);
  }

  const api = {
    COLORS, COLOR_IDS, LIMITS, MARKS, MARK_LABELS, markOf, markText, markFieldsFrom, isOpen, STANDARD_LENGTHS_CM, colorLabel, compat, checkConnect, conflictsFirst, rearOf, cableDefaultsFrom, roundUpLength,
    estimateLengthCm, pickSeries, rowPlan, outletFieldsFrom, outletSeries, buildGraph, tracePath, pathText, hopPortText,
    outletText, patchRows, labelRows, csvCell, csvText, cableListCsv, listPort, listFar, isPatch, isOutside, withOutsideEnds, outsideText, outsideEndFrom, portText,
    oneLine, cableNoFrom, cableNoKey, nextCableNo, cableNoRanges, byCableNo, inNumberOrder, numberingOrder, isPlanned, installed, wayOf, openCounts, openCountsText,
  };
  if (NODE) module.exports = api;
  else root.dokuRackPatch = api;
})(typeof window !== "undefined" ? window : globalThis);
