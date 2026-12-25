// racks-patch-mobile.js — Patchen am Handy, Rechenteil ohne DOM (2026-12-22).
//
// Unter 640 px zeigt der Patch-Modus der Schrankansicht keine Zeichnung, sondern Listen: erst die Geräte des Schranks
// (von oben nach unten), dann die Anschlüsse eines Geräts als Zeilen mit Nummer, Zustand, Beschriftung und Weg. Hier
// entstehen nur die Zeilen aus dem Patch-Graphen (racks-patch.js buildGraph); gezeichnet und gesteckt wird in
// racks-patch-mobile-ui.js über dieselben Wege wie am Rechner (racks-patch-ui.js patchClick).
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  const FILTERS = ["alle", "frei", "belegt"];

  const sortedPorts = (dev) => [...((dev && dev.ports) || [])].sort((a, b) => a.port_number - b.port_number);

  // Lage eines Geräts im Schrank. Ein Tischgerät steht auf einem Fachboden und hat keine eigene HE: es zählt zur HE
  // seines Bodens und steht in der Liste direkt darunter.
  function placeOf(g, dev) {
    const shelf = dev.shelf_id != null ? g.devices.get(dev.shelf_id) : null;
    const base = shelf || dev;
    const u = Number.isInteger(base.position_u) ? base.position_u : null;
    const h = Math.max(1, Number(base.height_u) || 1);
    const text = u === null ? "" : shelf ? `HE ${u}, auf Fachboden` : h > 1 ? `HE ${u}–${u + h - 1}` : `HE ${u}`;
    return { u, onShelf: !!shelf, text };
  }

  // Geräte eines Schranks, die Anschlüsse haben: oben (HE 1) zuerst, Tischgeräte nach ihrem Boden.
  function deviceRows(g, rackId) {
    if (!g) return [];
    const rows = [];
    for (const dev of g.devices.values()) {
      if (dev.rack_id !== rackId || !(dev.ports || []).length) continue;
      const place = placeOf(g, dev);
      const busy = dev.ports.filter((p) => g.connByPort.has(p.id)).length;
      rows.push({
        id: dev.id, name: dev.name, type: dev.type, planned: P.isPlanned(dev), u: place.u, onShelf: place.onShelf, place: place.text,
        rear: M.sideOf(dev) === "rear", total: dev.ports.length, busy, free: dev.ports.length - busy,
      });
    }
    return rows.sort(
      (a, b) => (a.u === null) - (b.u === null) || (a.u || 0) - (b.u || 0) || a.onShelf - b.onShelf || String(a.name).localeCompare(String(b.name), "de") || a.id - b.id
    );
  }

  // Die übrigen Schränke des Kunden mit ihren Geräten (Ziel eines Kabels in einem anderen Schrank).
  function otherRacks(g, rackId) {
    if (!g) return [];
    const out = [];
    for (const rack of g.racks.values()) {
      if (rack.id === rackId) continue;
      const devices = deviceRows(g, rack.id);
      if (devices.length) out.push({ id: rack.id, name: rack.name, devices });
    }
    return out.sort((a, b) => String(a.name).localeCompare(String(b.name), "de") || a.id - b.id);
  }

  // Anschlüsse eines Geräts als Zeilen. Rückgabe { data, power, counts }: Strom steht in einer eigenen Gruppe (wie in
  // der Auswahl der Raumansicht), counts zählt ungefiltert.
  function portRows(g, deviceId, filter = "alle") {
    const dev = g && g.devices.get(deviceId);
    const empty = { data: [], power: [], counts: { alle: 0, frei: 0, belegt: 0 } };
    if (!dev) return empty;
    const want = FILTERS.includes(filter) ? filter : "alle";
    const out = { data: [], power: [], counts: { alle: 0, frei: 0, belegt: 0 } };
    for (const p of sortedPorts(dev)) {
      const conn = g.connByPort.get(p.id) || null;
      const busy = !!conn;
      // „Frei“ zeigt, wo man stecken kann: reservierte und defekte stehen nur unter „Alle“.
      const open = P.isOpen(g, p.id);
      out.counts.alle++;
      if (busy) out.counts.belegt++;
      else if (open) out.counts.frei++;
      if ((want === "frei" && !open) || (want === "belegt" && !busy)) continue;
      const rear = P.rearOf(g, p.id);
      // Der Weg lohnt nur, wenn er über diesen Anschluss hinausführt (Kabel vorn oder Dose/Strecke hinten).
      const path = busy || rear ? P.pathText(g, P.tracePath(g, p.id)) : "";
      const row = {
        id: p.id, name: M.portShort(p, dev), display: M.portDisplay(p, dev), kind: p.kind || "rj45", label: String(p.label || "").trim(),
        busy, planned: P.isPlanned(conn), no: conn ? conn.cable_no || "" : "", connId: conn ? conn.id : null,
        peer: busy ? P.hopPortText(g, conn.port_a_id === p.id ? conn.port_b_id : conn.port_a_id) : "",
        rear: rear ? rear.text : "", path, mark: P.markOf(p), markText: P.markText(p),
      };
      (p.kind === "power" ? out.power : out.data).push(row);
    }
    return out;
  }

  // Kennung des gerade begonnenen Schritts (Startpunkt gewählt oder Umstecken): wechselt sie, springt die Ansicht zur
  // Geräteliste, damit das Ziel gewählt werden kann.
  function startKey(ui) {
    if (ui && ui.moving) return `m${ui.moving.connId}`;
    if (ui && ui.pending) return `p${ui.pending.portId}`;
    return "";
  }

  // Meldungen des Patch-Modus nennen Tasten, die es am Handy nicht gibt.
  function statusForTouch(text) {
    return String(text || "")
      .replace(/\s*Strg\+Z[^.]*\./g, "")
      .replace(/\s*Esc bricht ab\./g, "")
      .trim();
  }

  // „Schrank › Gerät, Port“ ohne den Namen des gezeigten Schranks (racks-patch-ui.js patchPortText setzt ihn davor).
  function withoutRack(text, rackName) {
    const name = String(rackName || "");
    return name ? String(text || "").split(`${name} › `).join("") : String(text || "");
  }

  const api = { FILTERS, placeOf, deviceRows, otherRacks, portRows, startKey, statusForTouch, withoutRack };
  if (NODE) module.exports = api;
  else root.dokuRackPatchMobile = api;
})(typeof window !== "undefined" ? window : globalThis);
