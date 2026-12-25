// racks-model.js — Regeln der Schrank-Welt ohne DOM und ohne Datenbank (Schrank- und
// Kabelverwaltung, Stufe 1, 2026-12-19).
//
// Ein Modul für beide Seiten: rack-routes.js prüft damit vor dem Speichern (Einbauseite, Tiefe,
// Leistung, Kabelzweck, Platzkonflikte), die Oberfläche benutzt dieselben Regeln für die Vorschau
// am Zielplatz und für Legende und Stromsumme. So kann die Vorschau nie „passt" sagen, wo der
// Server später ablehnt.
//
// Datenmodell (Migration 202612191300_schrank_seiten_kabelzweck.sql):
//   racks.depth_mm             Innentiefe des Schranks in mm, optional
//   devices.mount_side         'front' | 'rear' (Vorgabe 'front' — jedes Altgerät sitzt vorn)
//   devices.depth_mm           Einbautiefe in mm, optional
//   devices.power_w            Leistung in Watt (typisch), optional
//   devices.power_port_count   Zahl der Stromanschlüsse (Port-Art 'power'), Vorgabe 0
//   connections.purpose        '' oder einer der CABLE_PURPOSES ('' heißt in der Anzeige „Daten")
//   connections.length_cm      Kabellänge in cm, optional
// Die Farbe eines Kabels folgt allein seinem Zweck; eine freie Farbe gibt es bewusst nicht.
"use strict";

(function (root) {
  const MOUNT_SIDES = ["front", "rear"];
  const SIDE_LABELS = { front: "vorn", rear: "hinten" };

  // Reihenfolge = Reihenfolge in Legende, Auswahl und Kabelliste.
  const CABLE_PURPOSES = ["daten", "management", "uplink", "ha", "storage", "strom_a", "strom_b", "sonstiges"];
  const PURPOSE_LABELS = {
    daten: "Daten",
    management: "Management",
    uplink: "Uplink",
    ha: "HA/Cluster",
    storage: "Storage",
    strom_a: "Strom A",
    strom_b: "Strom B",
    sonstiges: "Sonstiges",
  };
  // Kurzzeichen je Zweck: steht am Kabel und in der Legende, damit der Zweck nie nur an der Farbe
  // hängt (Status nie nur per Farbe). Kurz genug für einen Kabelstummel.
  const PURPOSE_MARKS = {
    daten: "D",
    management: "M",
    uplink: "U",
    ha: "HA",
    storage: "S",
    strom_a: "A",
    strom_b: "B",
    sonstiges: "X",
  };
  // Strichmuster je Zweck (SVG stroke-dasharray), zweites Unterscheidungsmerkmal neben der Farbe —
  // auch im Schwarzweißdruck lesbar.
  const PURPOSE_DASH = {
    daten: "",
    management: "2 3",
    uplink: "8 3",
    ha: "8 3 2 3",
    storage: "4 2",
    strom_a: "1 2",
    strom_b: "1 2 4 2",
    sonstiges: "6 6",
  };
  const POWER_PURPOSES = ["strom_a", "strom_b", "sonstiges"];

  // Grenzen — dieselben Zahlen stehen als CHECK in der Migration.
  const LIMITS = {
    rackDepth: [100, 2000],
    deviceDepth: [10, 2000],
    powerW: [0, 100000],
    powerPorts: [0, 96],
    lengthCm: [1, 100000],
  };

  // Optionale Ganzzahl aus einem Formular-/JSON-Wert: leer/null → null, sonst ganze Zahl in den
  // Grenzen. Rückgabe { value } oder { error }.
  function optionalInt(raw, [min, max], label) {
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return { value: null };
    const n = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
    if (!Number.isInteger(n) || n < min || n > max) return { error: `${label} muss eine ganze Zahl zwischen ${min} und ${max} sein.` };
    return { value: n };
  }

  // Kabellänge: die Oberfläche fragt in Metern (0,5 m), gespeichert wird in cm.
  function metersToCm(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === "") return null;
    const m = Number(String(raw).trim().replace(",", "."));
    if (!Number.isFinite(m)) return NaN;
    return Math.round(m * 100);
  }

  function rackDepthFrom(body, current) {
    if (!body || body.depth_mm === undefined) return { value: current === undefined ? null : current };
    return optionalInt(body.depth_mm, LIMITS.rackDepth, "Schranktiefe (mm)");
  }

  // Zusatzfelder eines Schrankgeräts aus dem Rumpf. `current` = gespeicherte Zeile beim Ändern
  // (fehlendes Feld = unverändert), beim Anlegen leer. Rückgabe { error } oder die vier Werte.
  function deviceExtrasFrom(body, current = {}) {
    const b = body || {};
    const side = b.mount_side === undefined ? current.mount_side || "front" : String(b.mount_side || "").trim();
    if (!MOUNT_SIDES.includes(side)) return { error: "Einbauseite muss vorn oder hinten sein." };
    const pick = (key, limits, label) =>
      b[key] === undefined ? { value: current[key] === undefined ? null : current[key] } : optionalInt(b[key], limits, label);
    const depth = pick("depth_mm", LIMITS.deviceDepth, "Einbautiefe (mm)");
    if (depth.error) return depth;
    const power = pick("power_w", LIMITS.powerW, "Leistung (Watt)");
    if (power.error) return power;
    let powerPorts;
    if (b.power_port_count === undefined) powerPorts = { value: current.power_port_count || 0 };
    else {
      powerPorts = optionalInt(b.power_port_count, LIMITS.powerPorts, "Zahl der Stromanschlüsse");
      if (powerPorts.error) return powerPorts;
      if (powerPorts.value === null) powerPorts.value = 0;
    }
    return { mount_side: side, depth_mm: depth.value, power_w: power.value, power_port_count: powerPorts.value };
  }

  // Zweck und Länge einer Verbindung. `kinds` = Port-Arten beider Enden (['rj45','power'] …):
  // Strom nur zwischen Stromanschlüssen, und ein Stromkabel braucht einen Stromzweck — sonst stünde
  // es in der Anzeige als „Daten" da.
  function connectionExtrasFrom(body, current = {}, kinds = []) {
    const b = body || {};
    const purpose = b.purpose === undefined ? current.purpose || "" : String(b.purpose || "").trim();
    if (purpose !== "" && !CABLE_PURPOSES.includes(purpose)) return { error: "Unbekannter Kabelzweck." };
    let length;
    if (b.length_cm === undefined) length = { value: current.length_cm === undefined ? null : current.length_cm };
    else length = optionalInt(b.length_cm, LIMITS.lengthCm, "Kabellänge (cm)");
    if (length.error) return length;
    const powerEnds = kinds.filter((k) => k === "power").length;
    if (powerEnds === 1) return { error: "Ein Stromanschluss lässt sich nur mit einem Stromanschluss verbinden." };
    if (powerEnds === 2 && !POWER_PURPOSES.includes(purpose)) return { error: "Für ein Stromkabel bitte Strom A, Strom B oder Sonstiges wählen." };
    if (powerEnds === 0 && kinds.length === 2 && (purpose === "strom_a" || purpose === "strom_b")) {
      return { error: "Strom A/B gibt es nur zwischen zwei Stromanschlüssen." };
    }
    return { purpose, length_cm: length.value };
  }

  function effectivePurpose(conn) {
    const p = conn && conn.purpose;
    return CABLE_PURPOSES.includes(p) ? p : "daten";
  }

  function sideOf(d) {
    return d && d.mount_side === "rear" ? "rear" : "front";
  }

  function overlapsU(a, b) {
    return a.position_u < b.position_u + b.height_u && b.position_u < a.position_u + a.height_u;
  }

  // Platzkonflikt eines Kandidaten mit den anderen Geräten im Schrank. Zwei Geräte dürfen sich
  // HE teilen, wenn eines vorn und eines hinten sitzt UND ihre Tiefen (soweit bekannt) zusammen in
  // den Schrank passen. Unbekannte Tiefe heißt: wir vertrauen der Doku, kein Konflikt.
  // Rückgabe null oder { device, reason: 'same-side' | 'depth' }.
  function slotConflict(cand, others, rackDepthMm) {
    for (const o of others || []) {
      if (cand.id != null && o.id === cand.id) continue;
      // Tischgeräte auf einem Fachboden belegen keine HE (racks-shelf.js).
      if (o.shelf_id != null) continue;
      if (!overlapsU(cand, o)) continue;
      if (sideOf(cand) === sideOf(o)) return { device: o, reason: "same-side" };
      if (rackDepthMm && cand.depth_mm && o.depth_mm && cand.depth_mm + o.depth_mm > rackDepthMm) {
        return { device: o, reason: "depth" };
      }
    }
    return null;
  }

  function conflictMessage(conflict, cand, rackDepthMm) {
    if (!conflict) return "";
    const name = conflict.device.name ? `„${conflict.device.name}“` : "einem anderen Gerät";
    if (conflict.reason === "depth") {
      return `Position überschneidet sich mit ${name} (${SIDE_LABELS[sideOf(conflict.device)]}): zusammen ${cand.depth_mm} + ${conflict.device.depth_mm} mm, der Schrank ist ${rackDepthMm} mm tief.`;
    }
    return `Position überschneidet sich mit ${name} (${SIDE_LABELS[sideOf(conflict.device)]}).`;
  }

  // Prüfung beim Ändern der Schranktiefe bzw. vor dem Speichern eines Geräts: ist ein Gerät
  // tiefer als der Schrank, oder passt ein Paar vorn/hinten nicht mehr hintereinander?
  function depthProblem(device, rackDepthMm) {
    if (rackDepthMm && device.depth_mm && device.depth_mm > rackDepthMm) {
      return `„${device.name || "Gerät"}“ ist mit ${device.depth_mm} mm tiefer als der Schrank (${rackDepthMm} mm).`;
    }
    return "";
  }
  function rackDepthProblem(devices, rackDepthMm) {
    if (!rackDepthMm) return "";
    const list = devices || [];
    for (const d of list) {
      const own = depthProblem(d, rackDepthMm);
      if (own) return own;
    }
    for (let i = 0; i < list.length; i++) {
      const c = slotConflict(list[i], list.slice(i + 1), rackDepthMm);
      if (c && c.reason === "depth") return conflictMessage(c, list[i], rackDepthMm);
    }
    return "";
  }

  // Wie rackDepthProblem, aber mit ALLEN Geräten, die bei dieser Schranktiefe nicht mehr passen (je Gerät bzw. Paar
  // eine Zeile). Für die Meldung beim Ändern der Schranktiefe: wer kollidiert, steht darin mit Namen.
  function rackDepthProblems(devices, rackDepthMm) {
    if (!rackDepthMm) return [];
    const list = (devices || []).filter((d) => d.shelf_id == null);
    const out = [];
    const tooDeep = new Set();
    for (const d of list) {
      const own = depthProblem(d, rackDepthMm);
      if (own) {
        out.push(own);
        tooDeep.add(d);
      }
    }
    for (let i = 0; i < list.length; i++) {
      if (tooDeep.has(list[i])) continue;
      for (let j = i + 1; j < list.length; j++) {
        if (tooDeep.has(list[j])) continue;
        const c = slotConflict(list[i], [list[j]], rackDepthMm);
        if (c && c.reason === "depth") {
          const a = list[i];
          const b = list[j];
          out.push(
            `„${a.name || "Gerät"}“ (${SIDE_LABELS[sideOf(a)]}, ${a.depth_mm} mm) und „${b.name || "Gerät"}“ (${SIDE_LABELS[sideOf(b)]}, ${b.depth_mm} mm) stehen auf derselben HE und passen zusammen nicht hintereinander in ${rackDepthMm} mm.`
          );
        }
      }
    }
    return out;
  }

  // Erster freier Platz für eine Höhe auf einer Seite (Schnell-Hinzufügen, Vorschlag im Dialog).
  function nextFreeSlot(devices, heightU, rackHeight, side = "front") {
    for (let pos = 1; pos + heightU - 1 <= rackHeight; pos++) {
      if (!slotConflict({ position_u: pos, height_u: heightU, mount_side: side }, devices, null)) return pos;
    }
    return null;
  }

  // Welche HE einer Seite sind frei? (Ziel für „freie HE anklicken").
  function freeUnits(devices, rackHeight, side = "front") {
    const out = [];
    for (let u = 1; u <= rackHeight; u++) {
      if (!slotConflict({ position_u: u, height_u: 1, mount_side: side }, devices, null)) out.push(u);
    }
    return out;
  }

  // Stromsumme eines Schranks. Gezählt werden die Geräte DIESES Schranks; ein Gerät hängt an
  // Kreis A bzw. B, wenn eine seiner Verbindungen den Zweck strom_a bzw. strom_b hat. Redundant
  // versorgte Geräte (A und B) zählen auf beiden Kreisen voll — fällt ein Kreis aus, trägt der
  // andere die ganze Last, und genau dafür muss er ausgelegt sein.
  // Geplantes braucht noch keinen Strom: plannedW nennt, was es einmal zusätzlich braucht.
  function powerSummary(allDevices, allConnections) {
    const list = (allDevices || []).filter((d) => !d.planned);
    const connections = (allConnections || []).filter((c) => !c.planned);
    const portOwner = new Map();
    for (const d of list) for (const p of d.ports || []) portOwner.set(p.id, d.id);
    const circuits = { strom_a: new Set(), strom_b: new Set() };
    for (const c of connections || []) {
      const purpose = c.purpose;
      if (purpose !== "strom_a" && purpose !== "strom_b") continue;
      for (const portId of [c.port_a_id, c.port_b_id]) {
        const owner = portOwner.get(portId);
        if (owner !== undefined) circuits[purpose].add(owner);
      }
    }
    // Ohne Angabe zählen nur Geräte, die Strom brauchen: ein Patchfeld ist passiv, und eine
    // Steckdosenleiste ohne eigene Leistung verteilt nur (erkennbar an mehr als zwei
    // Stromanschlüssen — ein Server hat ein oder zwei Netzteile).
    const powerLinks = new Map();
    for (const c of connections || []) {
      if (c.purpose !== "strom_a" && c.purpose !== "strom_b") continue;
      for (const portId of [c.port_a_id, c.port_b_id]) {
        const owner = portOwner.get(portId);
        if (owner !== undefined) powerLinks.set(owner, (powerLinks.get(owner) || 0) + 1);
      }
    }
    const hasW = (d) => Number.isInteger(d.power_w);
    // Ein redundantes Gerät hat auch zwei belegte Anschlüsse — als Verteiler gilt deshalb nur, was
    // mehr als zwei Anschlüsse hat oder als „Sonstiges" ohne Datenports mehrere versorgt.
    const dataPorts = (d) => (d.port_count || 0) + (d.sfp_port_count || 0);
    const distributes = (d) => d.power_port_count > 2 || (d.type === "other" && dataPorts(d) === 0 && powerLinks.get(d.id) > 1);
    // Passives Zubehör (Kabelführung, Fachboden, Blindblende): „Sonstiges" ohne Netz- und ohne
    // Stromanschlüsse, ohne Stromkabel — braucht keine Leistungsangabe.
    const passive = (d) => d.type === "other" && dataPorts(d) === 0 && !(d.power_port_count > 0) && !powerLinks.has(d.id);
    const needsPower = (d) => d.type !== "patchpanel" && !distributes(d) && !passive(d);
    const sum = (ids) => list.filter((d) => ids.has(d.id) && hasW(d)).reduce((s, d) => s + d.power_w, 0);
    const missingIn = (ids) => list.filter((d) => ids.has(d.id) && !hasW(d) && needsPower(d)).length;
    // Am Kreis zählen die Verbraucher, nicht die Leiste, an der sie hängen.
    const consumers = (ids) => list.filter((d) => ids.has(d.id) && needsPower(d)).length;
    return {
      totalW: list.filter(hasW).reduce((s, d) => s + d.power_w, 0),
      withPower: list.filter(hasW).length,
      withoutPower: list.filter((d) => !hasW(d) && needsPower(d)).length,
      devices: list.length,
      circuitA: { w: sum(circuits.strom_a), devices: consumers(circuits.strom_a), withoutPower: missingIn(circuits.strom_a) },
      circuitB: { w: sum(circuits.strom_b), devices: consumers(circuits.strom_b), withoutPower: missingIn(circuits.strom_b) },
      hasCircuits: circuits.strom_a.size + circuits.strom_b.size > 0,
      plannedW: (allDevices || []).filter((d) => d.planned && hasW(d)).reduce((s, d) => s + d.power_w, 0),
    };
  }

  // Belegte Höheneinheiten eines Schranks: eine HE zählt EINMAL, sobald vorn ODER hinten etwas steckt; Tischgeräte auf
  // Fachböden (shelf_id gesetzt) belegen keine eigene HE. Dieselbe Zahl in Schrankliste, Schrank- und Raumansicht.
  // Geplante Geräte zählen eigens: plannedUnits = HE, auf denen nur Geplantes steht.
  function unitsOf(devices) {
    const occ = new Set();
    for (const d of devices || []) {
      if (!d || (d.shelf_id !== null && d.shelf_id !== undefined)) continue;
      for (let i = 0; i < (d.height_u || 0); i++) occ.add(d.position_u + i);
    }
    return occ;
  }
  const usedUnits = (devices) => unitsOf((devices || []).filter((d) => d && !d.planned)).size;
  const plannedUnits = (devices) => unitsOf(devices).size - usedUnits(devices);

  // Auf welcher Seite des Schranks liegt ein Port? Datenports liegen auf der Einbauseite. Strom-
  // anschlüsse eines Geräts (Netzteile) liegen auf der Rückseite des Geräts, also gegenüber der
  // Einbauseite — außer bei einer Steckdosenleiste (Typ „Sonstiges" ohne Datenports): deren Dosen
  // zeigen dorthin, wo sie eingebaut ist. So lässt sich in der Rückansicht das Netzteil eines vorn
  // eingebauten Servers mit der hinten eingebauten Leiste verbinden.
  function portFace(device, port) {
    const side = sideOf(device);
    if (!port || port.kind !== "power") return side;
    const dataPorts = (device.port_count || 0) + (device.sfp_port_count || 0);
    if (device.type === "other" && dataPorts === 0) return side;
    return side === "front" ? "rear" : "front";
  }

  // Sonderanschlüsse der Herstellermodelle (eigene ports.kind, Nummern ab 1001, Name im Port-Label).
  const EXTRA_KIND_LABELS = {
    dsl: "DSL", fiber: "Glasfaser", tae: "Telefon", isdn: "ISDN", coax: "Kabel-TV", antenna: "Antenne", usb: "USB",
    hdmi: "HDMI", console: "Konsole", serial: "Seriell", epo: "Not-Aus", esata: "eSATA",
  };
  const EXTRA_KINDS = Object.keys(EXTRA_KIND_LABELS);

  // Bibliothek (racks-library.js) erst beim Aufruf holen: sie lädt dieses Modul selbst.
  function libraryOf() {
    if (root.dokuRackLibrary) return root.dokuRackLibrary;
    if (typeof module !== "undefined" && module.exports) {
      try {
        return require("./racks-library.js");
      } catch (_e) {
        return null;
      }
    }
    return null;
  }

  // Name, den der Anschluss am Gerät trägt („LAN 1", „WAN/LAN", „FON 1", „DSL", „Power"): aus dem Herstellermodell des
  // Geräts, je Art in Nummernreihenfolge. Leer bei Geräten ohne Modell und bei reinen Zahlen („1" … „24").
  function modelPortName(port, device) {
    if (!port || !device || !device.library_model || !Array.isArray(device.ports)) return "";
    const extra = EXTRA_KINDS.includes(port.kind);
    const kind = port.kind || "rj45";
    const same = device.ports
      .filter((p) => (extra ? EXTRA_KINDS.includes(p.kind) : (p.kind || "rj45") === kind))
      .sort((a, b) => a.port_number - b.port_number);
    const idx = same.findIndex((p) => p.id === port.id);
    return idx < 0 ? "" : templateNameAt(device.library_model, port.kind, idx);
  }

  // Name aus dem Modell für den (idx+1)-ten Anschluss einer Art. Leer ohne Modell, bei reinen Zahlen und bei Arten ohne
  // Namen in der Vorlage.
  function templateNameAt(modelId, kind, idx) {
    const L = modelId ? libraryOf() : null;
    const m = L && L.findModel(modelId);
    if (!m || !(idx >= 0)) return "";
    if (EXTRA_KINDS.includes(kind)) {
      const e = L.extraPorts(m)[idx];
      return e && e.kind === kind ? e.label : "";
    }
    const names = L.coreNames(m)[kind || "rj45"];
    return (names && names[idx]) || "";
  }

  // Gegenstelle in einem anderen Schrank: nur Art, Nummer und Nummer innerhalb der Art (`ordinal`) sind bekannt, dazu das
  // Modell des Geräts — daraus derselbe Name wie am Gerät selbst.
  function peerPortText(kind, portNumber, ordinal, modelId) {
    // Sonderanschlüsse zählt der Server je Art (2. Telefonbuchse = ordinal 2), das Modell führt sie in einer Reihe: je Art suchen.
    let n = "";
    if (Number.isInteger(ordinal) && ordinal > 0) {
      const L = EXTRA_KINDS.includes(kind) && modelId ? libraryOf() : null;
      const m = L && L.findModel(modelId);
      if (m) {
        const e = L.extraPorts(m).filter((x) => x.kind === kind)[ordinal - 1];
        n = e ? e.label : "";
      } else n = EXTRA_KINDS.includes(kind) ? "" : templateNameAt(modelId, kind, ordinal - 1);
    }
    return n || portKindText(kind, portNumber, ordinal);
  }

  // Anzeige eines Ports überall gleich (Dialog, Kabelliste, freie Ports, Übersicht, Stummel, Patchliste): bei einem
  // Herstellermodell der Name am Gerät („LAN 1", „FON 1", „DSL", „Power"), sonst RJ45 mit Nummer, SFP als „SFP n",
  // Strom als „Strom n" (je Art ab 1 gezählt).
  function portDisplay(port, device) {
    if (!port) return "";
    const named = modelPortName(port, device);
    if (named) return named;
    if (port.kind && port.kind !== "rj45") {
      const same = ((device && device.ports) || []).filter((p) => p.kind === port.kind).sort((a, b) => a.port_number - b.port_number);
      const idx = same.findIndex((p) => p.id === port.id);
      return portKindText(port.kind, port.port_number, idx >= 0 ? idx + 1 : null);
    }
    return portKindText(port.kind, port.port_number, null);
  }

  // Kurzform für Aufzählungen („frei: …"): der Name am Gerät, sonst bei RJ45 nur die Nummer.
  function portShort(port, device) {
    if (!port) return "";
    const named = modelPortName(port, device);
    if (named) return named;
    return !port.kind || port.kind === "rj45" ? String(port.port_number) : portDisplay(port, device);
  }

  // Dieselbe Benennung für Gegenstellen, deren Gerät die Oberfläche nicht kennt (anderer Schrank): der Server liefert
  // Art, Portnummer und die Nummer innerhalb der Art (`ordinal`, ab 1). Ohne Art/Nummer bleibt es bei „Port N".
  function portKindText(kind, portNumber, ordinal) {
    const n = ordinal || portNumber;
    if (kind === "sfp") return `SFP ${n}`;
    if (kind === "power") return `Strom ${n}`;
    if (EXTRA_KIND_LABELS[kind]) return `${EXTRA_KIND_LABELS[kind]} ${ordinal || ""}`.trim();
    return `Port ${portNumber}`;
  }

  // Art eines Ports als Wort („RJ45", „SFP", „Strom", „DSL" …) für Listen und Druck.
  function kindName(kind) {
    if (kind === "sfp") return "SFP";
    if (kind === "power") return "Strom";
    return EXTRA_KIND_LABELS[kind] || "RJ45";
  }

  const api = {
    MOUNT_SIDES, SIDE_LABELS, CABLE_PURPOSES, PURPOSE_LABELS, PURPOSE_MARKS, PURPOSE_DASH, POWER_PURPOSES, LIMITS,
    optionalInt, metersToCm, rackDepthFrom, deviceExtrasFrom, connectionExtrasFrom, effectivePurpose, sideOf,
    portKindText, overlapsU, slotConflict, conflictMessage, depthProblem, rackDepthProblem, rackDepthProblems, nextFreeSlot, freeUnits,
    powerSummary, usedUnits, plannedUnits, portDisplay, portShort, modelPortName, peerPortText, portFace, kindName, EXTRA_KIND_LABELS, EXTRA_KINDS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackModel = api;
})(typeof window !== "undefined" ? window : globalThis);
