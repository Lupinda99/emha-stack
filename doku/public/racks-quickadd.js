// racks-quickadd.js — Schnell-Hinzufügen im Schrank, reiner Teil ohne DOM (Stufe 1, 2026-12-19).
//
// Ablauf in der Oberfläche (racks-quickadd-ui.js): freie HE anklicken oder mit Enter wählen →
// Suchfeld über Gerätevorlagen und noch nicht eingebaute Inventargeräte des Kunden → Auswahl zeigt
// am Zielplatz, ob das Gerät passt → hinzufügen. Hier steht, was sich ohne Browser prüfen lässt:
// Suche und Reihenfolge, Typ-Vorschlag aus dem Freitext des Inventars, Vorschau und Anfragerumpf.
"use strict";

(function (root) {
  const M = typeof module !== "undefined" && module.exports ? require("./racks-model.js") : root.dokuRackModel;
  const LIB = typeof module !== "undefined" && module.exports ? require("./racks-library.js") : root.dokuRackLibrary;
  const SH = typeof module !== "undefined" && module.exports ? require("./racks-shelf.js") : root.dokuRackShelf;

  // Gerätetyp im Schrank (server.js DEVICE_TYPES) aus dem Freitext „Gerätetyp" bzw. dem Namen eines
  // Inventargeräts. Nur ein Vorschlag — im Dialog änderbar.
  function guessType(text) {
    const t = String(text || "").toLowerCase();
    if (/patch/.test(t)) return "patchpanel";
    if (/switch/.test(t)) return "switch";
    if (/firewall|utm|fortigate|sophos|opnsense|pfsense|watchguard/.test(t)) return "firewall";
    if (/router|fritz|gateway|lancom/.test(t)) return "router";
    if (/\busv\b|\bups\b/.test(t)) return "ups";
    if (/server|\bnas\b|host|esx|hyper-?v|storage|\bsan\b|synology|qnap/.test(t)) return "server";
    return "other";
  }

  const TYPE_WORDS = {
    switch: "Switch", patchpanel: "Patchfeld", firewall: "Firewall", router: "Router", server: "Server", ups: "USV", other: "Sonstiges",
  };

  function heOf(n) {
    return `${n} HE`;
  }

  // Art (Filter) eines Gerätetyps der App — für Inventar und Vorlagen ohne Bibliotheksmodell.
  const CATEGORY_OF_TYPE = { switch: "switch", firewall: "firewall", router: "router", server: "server", ups: "usv", patchpanel: "patchpanel" };
  // Für die App ist ein NAS ein Server, im Filter aber eine eigene Art – ohne Bibliotheksmodell verrät es der Name.
  const categoryOf = (type, text) => (type === "server" && /\bnas(?![a-z])|synology|diskstation|qnap/i.test(text || "") ? "nas" : CATEGORY_OF_TYPE[type] || "");
  const OWN_VENDOR = "eigene";
  const KIND_RANK = { inventory: 0, mounted: 1, template: 2, library: 3, manual: 4 };
  // Der Modellkatalog kennt keine Maße. Für einen Platz auf dem Fachboden braucht es welche: übliche Größe eines kleinen Switches, als
  // Schätzung gekennzeichnet (racks-quickadd-ui.js) und im Dialog änderbar. Dieselbe Vorgabe wie racks-3d-layout.js deskBox.
  const DESK_GUESS = { w: 200, h: 40, guess: true };

  // Einträge für die Trefferliste. Inventargeräte zuerst (das sind die echten Geräte des Kunden),
  // dann Vorlagen, dann — wenn `sources.library` übergeben wird — die Modelle der Bibliothek (nur die,
  // zu denen es noch keine Vorlage gibt), zuletzt `sources.catalog` (Treffer des Modellkatalogs,
  // racks-catalog-ui.js) in der Reihenfolge des Servers; innerhalb: Name beginnt mit dem Suchwort vor „enthält", dann
  // alphabetisch. `filter`: { category, vendor } (Art und Hersteller; Hersteller „eigene" = alles,
  // was nicht aus der Bibliothek kommt).
  function candidates(sources, query, limit = 30, filter = {}) {
    const src = sources || {};
    const items = [];
    for (const g of src.inventory || []) {
      const type = guessType(`${g.geraetetyp || ""} ${g.name || ""}`);
      items.push({
        kind: "inventory",
        key: `g${g.id}`,
        id: g.id,
        name: g.name || `Inventargerät ${g.id}`,
        type,
        height_u: type === "server" || type === "ups" ? 2 : 1,
        depth_mm: null,
        power_w: null,
        power_port_count: 0,
        port_count: 0,
        sfp_port_count: 0,
        poe: false,
        library_model: null,
        category: categoryOf(type, `${g.geraetetyp || ""} ${g.name || ""}`),
        vendor: "",
        sub: ["Inventar", g.geraetetyp, g.ip_adresse].filter(Boolean).join(" · "),
      });
    }
    // Gerät tauschen (racks-swap-ui.js): Geräte, die schon im selben Schrank stecken und das alte ersetzen können.
    for (const d of src.mounted || []) {
      const lib = LIB && LIB.findModel(d.library_model);
      items.push({
        kind: "mounted", key: `m${d.id}`, id: d.id, name: d.name, type: d.type, position_u: d.position_u, library_model: d.library_model || null,
        category: lib ? lib.category : categoryOf(d.type, d.name), vendor: "",
        sub: [d.planned ? "In diesem Schrank geplant" : "Steckt schon in diesem Schrank", TYPE_WORDS[d.type] || d.type, `HE ${d.position_u}`, d.free === 1 ? "1 freier Anschluss" : `${d.free} freie Anschlüsse`].join(" · "),
      });
    }
    const adopted = new Set();
    for (const t of src.templates || []) {
      const lib = LIB && t.library_model ? LIB.findModel(t.library_model) : null;
      if (lib) adopted.add(lib.id);
      items.push({
        kind: "template",
        key: `t${t.id}`,
        id: t.id,
        name: t.name,
        type: t.type,
        height_u: t.height_u || 1,
        depth_mm: t.depth_mm ?? null,
        power_w: t.power_w ?? null,
        power_port_count: t.power_port_count || 0,
        port_count: t.port_count || 0,
        sfp_port_count: t.sfp_port_count || 0,
        poe: !!t.poe,
        library_model: lib ? lib.id : null,
        mount: lib ? lib.mount || "rack" : "rack",
        dims: lib ? lib.dims || null : null,
        category: lib ? lib.category : categoryOf(t.type, t.name),
        vendor: lib ? lib.vendor : "",
        sub: ["Vorlage", TYPE_WORDS[t.type] || t.type, heOf(t.height_u || 1), t.power_w != null ? `${t.power_w} W` : ""].filter(Boolean).join(" · "),
      });
    }
    for (const m of LIB ? [...(src.library || []), ...(src.catalog || [])] : []) {
      if (adopted.has(m.id)) continue;
      const counts = LIB.modelCounts(m);
      items.push({
        kind: "library",
        key: `l${m.id}`,
        id: m.id,
        name: m.name,
        type: m.type,
        height_u: m.height_u,
        depth_mm: m.depth_mm,
        power_w: m.power_w,
        power_port_count: counts.power_port_count,
        port_count: counts.port_count,
        sfp_port_count: counts.sfp_port_count,
        poe: m.poe,
        library_model: m.id,
        category: m.category,
        vendor: m.vendor,
        mount: m.mount || "rack",
        dims: m.dims || (m.catalog && m.mount !== "rack" ? DESK_GUESS : null),
        catalog: m.catalog ? m : null,
        lage: m.lage || "",
        // Suche auch nach Artikelnummer und Baureihe („JL682A", „DS224+", „CP1500").
        search: LIB.searchText(m),
        // Beim Katalog steht der Hersteller schon im Namen; dafür zeigt die Zeile die Artikelnummer, nach der gesucht wurde.
        sub: [...(m.catalog ? ["Katalog", ...m.article] : ["Bibliothek", m.vendor]), LIB.categoryLabel(m.category), LIB.sizeText(m), m.power_w != null ? `${m.power_w} W` : "", m.depth_mm ? `${m.depth_mm} mm tief` : "",
          LIB.lageText(m)].filter(Boolean).join(" · "),
      });
    }
    const tokens = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const rank = (it) => {
      const name = it.name.toLowerCase();
      if (!tokens.length) return 0;
      if (name.startsWith(tokens[0])) return 0;
      if (name.includes(tokens[0])) return 1;
      return 2;
    };
    const wantCategory = (filter && filter.category) || "";
    const wantVendor = (filter && filter.vendor) || "";
    return items
      .filter((it) => !wantCategory || it.category === wantCategory)
      .filter((it) => !wantVendor || (wantVendor === OWN_VENDOR ? it.vendor === "" : it.vendor === wantVendor))
      .filter((it) => {
        if (it.catalog) return LIB.catalogMatches(it.catalog, query);
        if (!tokens.length) return true;
        const hay = `${it.name} ${it.sub} ${TYPE_WORDS[it.type] || ""} ${it.search || ""}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      })
      .map((it) => ({ it, r: rank(it) }))
      .sort((a, b) => !!a.it.catalog - !!b.it.catalog
        || (a.it.catalog ? 0 : a.r - b.r || KIND_RANK[a.it.kind] - KIND_RANK[b.it.kind] || a.it.name.localeCompare(b.it.name, "de")))
      .slice(0, limit)
      .map((x) => x.it);
  }

  // „Neues Gerät mit diesem Namen" — für alles, was weder Vorlage noch Inventar ist.
  function manualCandidate(query) {
    const name = String(query || "").trim();
    const type = guessType(name);
    return {
      kind: "manual", key: "neu", id: null, name, type,
      height_u: type === "server" || type === "ups" ? 2 : 1,
      depth_mm: null, power_w: null, power_port_count: 0,
      port_count: type === "switch" || type === "patchpanel" ? 24 : 0, sfp_port_count: 0, poe: false,
      sub: "Neues Gerät",
    };
  }

  // Passt die Auswahl an den Zielplatz? Dieselben Regeln wie der Server (racks-model.js), damit die
  // Vorschau nie „passt" sagt, wo das Speichern scheitert.
  function previewAt(cand, ctx) {
    const { devices = [], rackHeight, rackDepth = null, side = "front", positionU } = ctx || {};
    const h = Number.isInteger(ctx && ctx.heightU) && ctx.heightU > 0 ? ctx.heightU : cand.height_u || 1;
    if (!Number.isInteger(positionU) || positionU < 1) return { fits: false, message: "Bitte eine Höheneinheit wählen." };
    const bottom = positionU + h - 1;
    const range = h > 1 ? `HE ${positionU}–${bottom}` : `HE ${positionU}`;
    if (bottom > rackHeight) {
      return { fits: false, topU: positionU, bottomU: bottom, message: `Passt nicht: ${h} HE ab HE ${positionU} ragen über HE ${rackHeight} hinaus.` };
    }
    const tooDeep = M.depthProblem({ name: cand.name, depth_mm: cand.depth_mm }, rackDepth);
    if (tooDeep) return { fits: false, topU: positionU, bottomU: bottom, message: `Passt nicht: ${tooDeep}` };
    const conflict = M.slotConflict({ position_u: positionU, height_u: h, mount_side: side, depth_mm: cand.depth_mm }, devices, rackDepth);
    if (conflict) {
      return {
        fits: false, topU: positionU, bottomU: bottom, conflictId: conflict.device.id,
        message: `Passt nicht: ${M.conflictMessage(conflict, { depth_mm: cand.depth_mm }, rackDepth)}`,
      };
    }
    return { fits: true, topU: positionU, bottomU: bottom, message: `Passt: ${range}, ${M.SIDE_LABELS[side]}.` };
  }

  // Ausschnitt des Schranks rund um den Zielplatz für die Vorschau im Dialog: je HE, was auf
  // dieser Seite und was auf der anderen Seite steckt, und ob der Kandidat dort läge.
  function previewRows(devices, { side = "front", positionU, heightU = 1, rackHeight, margin = 2 }) {
    if (!Number.isInteger(positionU) || positionU < 1) return [];
    const bottom = positionU + heightU - 1;
    const from = Math.max(1, positionU - margin);
    const to = Math.min(rackHeight, Math.max(bottom, positionU) + margin);
    const rows = [];
    for (let u = from; u <= to; u++) {
      const at = (d) => d.position_u <= u && u < d.position_u + d.height_u;
      const here = (devices || []).find((d) => at(d) && M.sideOf(d) === side);
      const other = (devices || []).find((d) => at(d) && M.sideOf(d) !== side);
      const target = u >= positionU && u <= bottom;
      rows.push({ u, here: here ? here.name : "", other: other ? other.name : "", target, clash: target && !!here });
    }
    return rows;
  }

  // Tischgerät oder Schrankgerät? Herstellermodelle sagen es (mount), alles andere ist ein Schrankgerät.
  function standsOnShelf(cand) {
    return !!cand && cand.mount === "desk";
  }
  function canStand(cand) {
    return !!cand && (cand.mount === "desk" || cand.mount === "both");
  }

  // Vorschau für ein Tischgerät auf einem vorhandenen Boden (`shelf`) bzw. einem neuen Boden ab `positionU`.
  // `x` leer = erster freier Platz. Rückgabe { fits, message, x, shelfU } — dieselben Regeln wie der Server.
  function deskPreviewAt(cand, ctx) {
    const { devices = [], rackHeight, rackDepth = null, side = "front", shelf = null, positionU, x = null } = ctx || {};
    const d = { name: cand.name, width_mm: cand.width_mm ?? (cand.dims ? Math.round(cand.dims.w) : null), height_mm: cand.height_mm ?? (cand.dims ? Math.round(cand.dims.h) : null), depth_mm: cand.depth_mm, library_model: cand.library_model };
    if (!d.width_mm || !d.height_mm) return { fits: false, message: "Für ein Tischgerät braucht es Breite und Höhe in mm." };
    let theShelf = shelf;
    let shelfU = null;
    if (!theShelf) {
      shelfU = SH.shelfUnitsFor(d.height_mm);
      const room = previewAt({ name: "Fachboden", depth_mm: null, height_u: shelfU }, { devices, rackHeight, rackDepth, side, positionU, heightU: shelfU });
      if (!room.fits) return { fits: false, message: `Neuer Fachboden (${shelfU} HE): ${room.message}` };
      theShelf = { id: -1, name: "neuer Fachboden", library_model: SHELF_MODEL, height_u: shelfU, position_u: positionU, mount_side: side };
    }
    const others = devices.filter((o) => o.shelf_id === theShelf.id);
    const pos = x === null || x === "" || x === undefined ? SH.nextFreeX(theShelf, others, d.width_mm, { rackDepthMm: rackDepth }) : Number(x);
    if (pos === null) return { fits: false, message: `Auf „${theShelf.name}“ ist kein Platz mehr für ${d.width_mm} mm Breite.` };
    const problem = SH.placementProblem({ ...d, shelf_x_mm: pos }, theShelf, others, rackDepth);
    if (problem) return { fits: false, message: `Passt nicht: ${problem}` };
    return {
      fits: true, x: pos, shelfU,
      message: shelf
        ? `Passt: auf „${shelf.name}“, ${pos} mm von links (${d.width_mm} × ${d.height_mm} mm).`
        : `Passt: neuer Fachboden mit ${shelfU} HE ab HE ${positionU}, ${M.SIDE_LABELS[side]}; Gerät ${pos} mm von links.`,
    };
  }
  const SHELF_MODEL = "generic-fachboden-1u-600";

  // Rumpf für einen neuen Fachboden (Schnell-Hinzufügen „Boden gleich mit anlegen").
  function shelfRequestBody({ positionU, heightU, side }) {
    return { name: "Fachboden", type: "other", position_u: positionU, height_u: heightU, mount_side: side || "front", port_count: 0, sfp_port_count: 0, poe: false, power_port_count: 0, library_model: SHELF_MODEL };
  }

  // Angaben zum neuen Boden, die der Server in derselben Transaktion wie das Gerät anlegt (`new_shelf`).
  function newShelfBody({ positionU, heightU, side }) {
    return { name: "Fachboden", position_u: positionU, height_u: heightU, mount_side: side || "front", library_model: SHELF_MODEL };
  }

  // Rumpf für POST /api/racks/:id/devices.
  function requestBody(cand, { name, type, positionU, heightU, side, shelfId = null, shelfX = null, newShelf = null }) {
    const body = {
      name: String(name || cand.name || "").trim(),
      type: type || cand.type,
      position_u: positionU,
      height_u: heightU || cand.height_u || 1,
      mount_side: side || "front",
      port_count: cand.port_count || 0,
      sfp_port_count: cand.sfp_port_count || 0,
      poe: !!cand.poe,
      power_port_count: cand.power_port_count || 0,
    };
    if (cand.depth_mm != null) body.depth_mm = cand.depth_mm;
    if (cand.power_w != null) body.power_w = cand.power_w;
    if (cand.kind === "inventory") body.general_device_id = cand.id;
    if (cand.library_model) body.library_model = cand.library_model;
    if (shelfId || newShelf) {
      if (shelfId) body.shelf_id = shelfId;
      else body.new_shelf = newShelf;
      if (shelfX !== null && shelfX !== "" && shelfX !== undefined) body.shelf_x_mm = Number(shelfX);
      if (cand.width_mm) body.width_mm = cand.width_mm;
      if (cand.height_mm) body.height_mm = cand.height_mm;
    }
    return body;
  }

  const api = { guessType, categoryOf, candidates, manualCandidate, previewAt, previewRows, requestBody, standsOnShelf, canStand, deskPreviewAt, shelfRequestBody, newShelfBody, SHELF_MODEL, TYPE_WORDS, OWN_VENDOR };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackQuickAdd = api;
})(typeof window !== "undefined" ? window : globalThis);
