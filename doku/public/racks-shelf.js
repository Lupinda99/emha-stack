// racks-shelf.js — Fachböden und Tischgeräte im Schrank, Regeln ohne DOM und ohne Datenbank
// (Schrank: Herstellervorlagen + Böden, 2026-12-20). Ein Modul für Server (rack-routes.js prüft damit
// VOR dem Speichern, unter der Schranksperre) und Oberfläche (Vorschau, Ziehen, Dialog).
//
// Datenmodell (Migration 202612201000_schrank_boden.sql):
//   Ein Fachboden ist ein Schrankgerät, dessen Bibliotheksmodell die Art „fachboden" hat. Er belegt seine
//   HE wie jedes Gerät: unten die Bodenplatte (PLATE_MM), darüber der Freiraum für Tischgeräte.
//   Ein Tischgerät ist ein Gerät mit devices.shelf_id (der Boden), devices.shelf_x_mm (Abstand der linken
//   Gerätekante von der linken Kante der Nutzbreite, Blick von vorn) und eigenen Maßen width_mm/height_mm
//   (+ depth_mm). position_u/mount_side übernimmt es vom Boden, damit alte Abfragen es am richtigen Platz
//   finden; es belegt selbst keine HE und zählt in keiner HE-Prüfung (überall `shelf_id IS NULL`).
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const LIB = NODE ? require("./racks-library.js") : root.dokuRackLibrary;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;

  const PLATE_MM = 4; // Bodenplatte
  const SHELF_WIDTH_MM = 450; // Nutzbreite zwischen den 19"-Schienen
  const HALF_SHELF_WIDTH_MM = 220;
  const LIMITS = { x: [0, 2000], width: [10, 2000], height: [5, 2000] };

  function modelOf(device) {
    return device ? LIB.findModel(device.library_model) : null;
  }
  function isShelf(device) {
    return !!device && LIB.isShelfModel(modelOf(device));
  }
  function isDesk(device) {
    return !!device && device.shelf_id != null;
  }

  // Maße eines Bodens: Nutzbreite, Freiraum über der Platte, nutzbare Tiefe (Boden, sonst Modell, sonst Schrank).
  function shelfGeometry(shelf, rackDepthMm = null) {
    const m = modelOf(shelf);
    const widthMm = m && m.width === "half" ? HALF_SHELF_WIDTH_MM : SHELF_WIDTH_MM;
    const clearMm = Math.max(0, Math.round((shelf.height_u || 1) * LIB.U_MM - PLATE_MM));
    const depthMm = shelf.depth_mm || (m && m.depth_mm) || rackDepthMm || null;
    return { widthMm, clearMm, depthMm };
  }

  // Maße eines Tischgeräts: eigene Werte, sonst die des Modells.
  function deskDims(device) {
    const m = modelOf(device);
    const dims = m && m.dims ? m.dims : null;
    const pick = (own, fromModel) => (Number.isFinite(own) && own > 0 ? own : fromModel ? Math.round(fromModel) : null);
    return { w: pick(device.width_mm, dims && dims.w), h: pick(device.height_mm, dims && dims.h), d: pick(device.depth_mm, dims && dims.d) };
  }

  // Wie viele HE braucht ein Boden für ein Gerät dieser Höhe?
  function shelfUnitsFor(heightMm) {
    return Math.max(1, Math.ceil(((heightMm || 0) + PLATE_MM) / LIB.U_MM));
  }

  function rangeText(x, w) {
    return `${Math.round(x)}–${Math.round(x + w)} mm`;
  }

  // Ablehnende Prüfung eines Platzes auf dem Boden. cand = { id, name, shelf_x_mm, width_mm, height_mm,
  // depth_mm, library_model }, others = übrige Geräte auf demselben Boden. Rückgabe: Meldung oder "".
  function placementProblem(cand, shelf, others, rackDepthMm = null) {
    const name = cand.name ? `„${cand.name}“` : "Das Gerät";
    if (!isShelf(shelf)) return "Das gewählte Gerät ist kein Fachboden.";
    const g = shelfGeometry(shelf, rackDepthMm);
    const d = deskDims(cand);
    if (!d.w || !d.h) return `Für ${name} fehlen Breite und Höhe (mm) – bitte im Gerät angeben.`;
    const x = Number(cand.shelf_x_mm);
    if (!Number.isInteger(x) || x < 0) return "Die Lage auf dem Fachboden muss eine ganze Zahl ab 0 mm sein.";
    if (x + d.w > g.widthMm) {
      return x === 0 || d.w > g.widthMm
        ? `${name} ist mit ${d.w} mm breiter als der Fachboden (${g.widthMm} mm).`
        : `${name} ragt über den Fachboden hinaus (${rangeText(x, d.w)}, Nutzbreite ${g.widthMm} mm).`;
    }
    if (d.h > g.clearMm) return `${name} ist mit ${d.h} mm zu hoch für den Fachboden (${g.clearMm} mm Freiraum über der Platte; Boden höher machen oder anderen Boden wählen).`;
    if (d.d && g.depthMm && d.d > g.depthMm) return `${name} ist mit ${d.d} mm zu tief für den Fachboden (${g.depthMm} mm).`;
    for (const o of others || []) {
      if (cand.id != null && o.id === cand.id) continue;
      const od = deskDims(o);
      const ox = Number(o.shelf_x_mm) || 0;
      const ow = od.w || 0;
      if (x < ox + ow && ox < x + d.w) return `${name} überschneidet sich mit „${o.name}“ (${rangeText(ox, ow)}).`;
    }
    return "";
  }

  // Erster freier Platz von links, an dem ein Gerät der Breite `w` steht (oder null).
  function nextFreeX(shelf, others, w, { exceptId = null, rackDepthMm = null } = {}) {
    const g = shelfGeometry(shelf, rackDepthMm);
    if (!w || w > g.widthMm) return null;
    const taken = (others || [])
      .filter((o) => o.id !== exceptId)
      .map((o) => ({ x: Number(o.shelf_x_mm) || 0, w: deskDims(o).w || 0 }))
      .sort((a, b) => a.x - b.x);
    let x = 0;
    for (const t of taken) {
      if (x + w <= t.x) return x;
      x = Math.max(x, t.x + t.w);
    }
    return x + w <= g.widthMm ? Math.round(x) : null;
  }

  // Felder eines Tischgeräts aus dem Rumpf. `current` = gespeicherte Zeile beim Ändern. Fehlt ein Feld,
  // bleibt der alte Wert; shelf_id leer/null = nicht (mehr) auf einem Boden.
  function deskFieldsFrom(body, current = {}) {
    const b = body || {};
    let shelfId = current.shelf_id ?? null;
    if (b.shelf_id !== undefined) {
      if (b.shelf_id === null || b.shelf_id === "") shelfId = null;
      else {
        shelfId = Number(b.shelf_id);
        if (!Number.isInteger(shelfId) || shelfId <= 0) return { error: "Ungültiger Fachboden." };
      }
    }
    const pick = (key, limits, label) =>
      b[key] === undefined ? { value: current[key] ?? null } : M.optionalInt(b[key], limits, label);
    const x = pick("shelf_x_mm", LIMITS.x, "Lage auf dem Fachboden (mm)");
    if (x.error) return x;
    const w = pick("width_mm", LIMITS.width, "Breite (mm)");
    if (w.error) return w;
    const h = pick("height_mm", LIMITS.height, "Höhe (mm)");
    if (h.error) return h;
    return { shelf_id: shelfId, shelf_x_mm: shelfId ? x.value : null, width_mm: w.value, height_mm: h.value };
  }

  // Tischgeräte je Boden (für Zeichnung und Listen): Map shelfId → Geräte nach Lage sortiert.
  function devicesByShelf(devices) {
    const map = new Map();
    for (const d of devices || []) {
      if (!isDesk(d)) continue;
      if (!map.has(d.shelf_id)) map.set(d.shelf_id, []);
      map.get(d.shelf_id).push(d);
    }
    for (const list of map.values()) list.sort((a, b) => (a.shelf_x_mm || 0) - (b.shelf_x_mm || 0));
    return map;
  }

  // Lage eines Tischgeräts in der Ansicht einer Schrankseite, als Anteil der Bodenbreite (von hinten
  // gesehen gespiegelt) und der Bodenhöhe (von unten). Rückgabe { left, width, bottom, height } (0..1).
  function deskBox(desk, shelf, face = "front") {
    const g = shelfGeometry(shelf);
    const d = deskDims(desk);
    const w = d.w || 100;
    const x = Number(desk.shelf_x_mm) || 0;
    const left = face === "rear" ? g.widthMm - x - w : x;
    const total = (shelf.height_u || 1) * LIB.U_MM;
    return {
      left: Math.max(0, left / g.widthMm), width: Math.min(1, w / g.widthMm),
      bottom: PLATE_MM / total, height: Math.min(1, (d.h || 40) / total),
    };
  }

  // Fachboden unter einer Höhe y (px ab Oberkante des Schranks) beim Ziehen eines Tischgeräts. Der Boden gilt auf seiner
  // ganzen Höhe (Platte + Freiraum) und noch eine halbe HE darüber und darunter (`tolU`): wer das Gerät knapp daneben
  // loslässt, trifft trotzdem den nächsten Boden. Mehrere Treffer: gezeigte Seite zuerst, dann der nähere Boden.
  // `side`: gezeigte Schrankseite; sideOf(boden) kommt aus racks-model.
  function shelfForDrop(devices, yPx, unitPx, side, tolU = 0.5) {
    const hits = [];
    for (const d of devices || []) {
      if (!isShelf(d)) continue;
      const top = (d.position_u - 1) * unitPx;
      const bottom = top + (d.height_u || 1) * unitPx;
      const dist = yPx < top ? top - yPx : yPx > bottom ? yPx - bottom : 0;
      if (dist <= tolU * unitPx) hits.push({ d, dist, sameSide: M.sideOf(d) === side });
    }
    hits.sort((a, b) => (b.sameSide - a.sameSide) || (a.dist - b.dist));
    return hits[0] ? hits[0].d : null;
  }

  // Kurztext „auf Fachboden „X“, 120 mm von links" für Listen, Suche und Protokoll.
  function placeText(desk, shelf) {
    if (!isDesk(desk)) return "";
    const where = shelf ? `auf Fachboden „${shelf.name}“` : "auf einem Fachboden";
    return `${where}, ${Math.round(desk.shelf_x_mm || 0)} mm von links`;
  }

  const api = {
    PLATE_MM, SHELF_WIDTH_MM, HALF_SHELF_WIDTH_MM, LIMITS,
    isShelf, isDesk, shelfGeometry, deskDims, shelfUnitsFor, placementProblem, nextFreeX, deskFieldsFrom, devicesByShelf, deskBox, placeText, shelfForDrop,
  };
  if (NODE) module.exports = api;
  else root.dokuRackShelf = api;
})(typeof window !== "undefined" ? window : globalThis);
