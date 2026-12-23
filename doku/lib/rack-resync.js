// Abgleich vorhandener Schrankgeräte mit der Modellbibliothek (2026-12-21, scripts/racks-resync.js).
//
// Ändert sich ein Modell der Bibliothek (Portzahl, Anschlussarten, Namen, Tiefe, Leistung), behalten die schon
// eingebauten Geräte ihren alten Stand. Dieses Modul vergleicht ein Gerät mit seinem Modell und plant die Angleichung
// – nach denselben Regeln wie der Modellwechsel in der App (rack-routes.js PATCH /api/devices/:id):
//   - Beschriftungen: nur leere oder solche, die noch den Vorlagennamen des alten Modells tragen, werden ersetzt
//     (`isTemplateLabel`, wie relabelCorePorts/relabelExtraPorts der Route);
//   - ein Anschluss mit Kabel (connections) oder Rückseite/Strecke (patch_outlets) wird nie gelöscht
//     (`referencedPortIds`), er bleibt stehen und wird als Handarbeit gemeldet (strenger als die Route, die beim
//     Verringern nur Kabel prüft);
//   - Nummern: RJ45 ab 1, SFP dahinter, Strom dahinter, Sonderanschlüsse ab EXTRA_BASE (wie createPorts).
// „Alter Modellwert“ = Wert des Modells in der Bibliothek, mit der das Gerät angelegt wurde (Grundstand-Datei
// scripts/racks-resync-baseline.json, erzeugt mit `--write-baseline`). Weicht ein Gerät davon UND vom aktuellen
// Modell ab, hat es jemand von Hand gesetzt: der Wert bleibt, der Bericht nennt ihn.
// Nie automatisch: Höhe (HE), Name, Position, Seite, Fachboden-Lage; Kabel und Dosen bleiben unberührt.
"use strict";

const rackLibrary = require("../public/racks-library");
const rackModel = require("../public/racks-model");
const rackShelf = require("../public/racks-shelf");

const EXTRA_BASE = rackLibrary.EXTRA_BASE;
const CORE = ["rj45", "sfp", "power"];
const COUNT_FIELD = { rj45: "port_count", sfp: "sfp_port_count", power: "power_port_count" };
const KIND_TEXT = { rj45: "Netzwerkports", sfp: "SFP-Ports", power: "Stromanschlüsse", extra: "Sonderanschlüsse" };
const ACTOR = "Abgleich Modellbibliothek";

// Eine Beschriftung gilt als Vorlage (darf ersetzt werden), wenn sie leer ist oder noch einem Vorlagennamen
// des alten Modells entspricht. Eigene Texte bleiben.
function isTemplateLabel(label, oldNames) {
  const l = label || "";
  if (l === "") return true;
  if (oldNames == null) return false;
  return Array.isArray(oldNames) || oldNames instanceof Set ? new Set(oldNames).has(l) : l === oldNames;
}

// Soll-Stand eines Modells (aktuell oder aus dem Grundstand) – nur, was ein Gerät daraus übernimmt.
function modelSpec(m, lib = rackLibrary) {
  if (!m) return null;
  const counts = lib.modelCounts(m);
  return {
    id: m.id, type: m.type, height_u: m.height_u, name: m.name, category: m.category, mount: m.mount || "rack",
    port_count: counts.port_count, sfp_port_count: counts.sfp_port_count, power_port_count: counts.power_port_count,
    depth_mm: m.depth_mm ?? null, power_w: m.power_w ?? null, poe: !!m.poe,
    core: lib.coreNames(m), extras: lib.extraPorts(m),
  };
}

// Grundstand einer ganzen Bibliothek (für racks-resync-baseline.json).
function baselineFromLibrary(lib = rackLibrary, source = "") {
  const models = {};
  for (const m of lib.MODELS) models[m.id] = modelSpec(m, lib);
  return { source, models };
}

function kindGroup(p) {
  if (p.port_number >= EXTRA_BASE) return "extra";
  if (p.kind === "rj45") return "rj45";
  if (p.kind === "power") return "power";
  return "sfp";
}

function portText(p) {
  const kind = kindGroup(p);
  const base = kind === "extra" ? (p.kind || "Sonderanschluss").toUpperCase() : kind === "rj45" ? `Port ${p.port_number}` : kind === "sfp" ? `SFP ${p.port_number}` : `Strom ${p.port_number}`;
  return p.label && p.label !== base ? `${base} „${p.label}“` : base;
}

// Plan für EIN Gerät. Eingaben:
//   device      Zeile aus devices
//   ports       [{ id, port_number, kind, label }]
//   referenced  Set der Port-Kennungen mit Kabel/Rückseite (nie löschen, Art nie ändern)
//   target      modelSpec des aktuellen Modells
//   old         modelSpec aus dem Grundstand (null = unbekannt/neu zugeordnet)
//   assign      true = Modell wird gerade zugeordnet (Portzahlen folgen dem Modell)
//   rack        { depth_mm }, rackDevices = alle Geräte des Schranks (für Tiefen-/Bodenprüfung)
// Rückgabe: { fields, deletes, creates, updates, manual, notes, summary, changeCount }
function planDevice({ device, ports, referenced = new Set(), target, old = null, assign = false, rack = {}, rackDevices = [] }) {
  const manual = [];
  const notes = [];
  const fields = {};
  const deletes = [];
  const creates = [];
  const finalList = []; // in Nummernreihenfolge: { port | null, kind, label, number }

  const groups = { rj45: [], sfp: [], power: [], extra: [] };
  for (const p of [...ports].sort((a, b) => a.port_number - b.port_number)) groups[kindGroup(p)].push(p);

  // --- zählende Anschlüsse (RJ45, SFP, Strom) ---------------------------------------------------
  const counts = {};
  let offset = 0;
  for (const k of CORE) {
    const dev = device[COUNT_FIELD[k]] || 0;
    const mv = target[COUNT_FIELD[k]];
    const oldv = old ? old[COUNT_FIELD[k]] : null;
    const have = groups[k];
    // Stehengebliebene (belegte) Anschlüsse eines früheren Abgleichs erklären einen Überhang: weiter als Handarbeit melden.
    const stuck = dev > mv && have.length === dev && have.slice(mv).every((p) => referenced.has(p.id));
    const follow = dev === mv || assign || stuck || (old != null && dev === oldv) || (k === "power" && dev === 0);
    const want = follow ? mv : dev;
    if (!follow) notes.push(`${KIND_TEXT[k]}: ${dev} eingetragen, Modell hat ${mv} – eigener Wert bleibt`);
    const keep = have.slice(0, want);
    const kept = [];
    for (const p of have.slice(want)) {
      if (referenced.has(p.id)) {
        kept.push(p);
        manual.push(`${portText(p)}: hat Kabel oder Dose, das Modell hat nur ${want} ${KIND_TEXT[k]} – Anschluss bleibt, bitte von Hand umstecken`);
      } else {
        deletes.push(p);
      }
    }
    const names = target.core[k] || [];
    const oldNames = old ? old.core[k] || [] : [];
    for (let i = 0; i < want; i++) {
      const tn = names[i] || "";
      const p = keep[i];
      if (p) {
        const label = (p.label || "") !== tn && isTemplateLabel(p.label, oldNames[i] || "") ? tn : p.label || "";
        finalList.push({ port: p, kind: p.kind, label });
      } else {
        finalList.push({ port: null, kind: k, label: tn });
      }
    }
    for (const p of kept) finalList.push({ port: p, kind: p.kind, label: p.label || "" });
    counts[k] = want + kept.length;
    for (let i = offset; i < finalList.length; i++) finalList[i].number = i + 1;
    offset = finalList.length;
  }

  // --- Sonderanschlüsse (DSL, TAE, USB …) ---------------------------------------------------------
  const wantX = target.extras || [];
  const oldX = new Set((old ? old.extras : []).map((e) => e.label));
  const haveX = groups.extra;
  const match = new Array(wantX.length).fill(null);
  const used = new Set();
  const pick = (j, test) => {
    const p = haveX.find((x) => !used.has(x.id) && test(x));
    if (p) { match[j] = p; used.add(p.id); }
  };
  wantX.forEach((w, j) => pick(j, (x) => x.kind === w.kind && (x.label || "") === w.label));
  wantX.forEach((w, j) => { if (!match[j]) pick(j, (x) => x.kind === w.kind); });
  // Art berichtigen: ein freier Anschluss mit falscher Art übernimmt einen fehlenden Platz.
  wantX.forEach((w, j) => { if (!match[j]) pick(j, (x) => !referenced.has(x.id)); });
  const extraList = wantX.map((w, j) => {
    const p = match[j];
    if (!p) return { port: null, kind: w.kind, label: w.label };
    const label = (p.label || "") !== w.label && isTemplateLabel(p.label, oldX) ? w.label : p.label || "";
    return { port: p, kind: w.kind, label };
  });
  for (const p of haveX) {
    if (used.has(p.id)) continue;
    if (referenced.has(p.id)) {
      manual.push(`${portText(p)}: hat Kabel oder Dose, gehört aber nicht mehr zum Modell – Anschluss bleibt, bitte von Hand umstecken`);
      extraList.push({ port: p, kind: p.kind, label: p.label || "" });
    } else {
      deletes.push(p);
    }
  }
  extraList.forEach((x, i) => { x.number = EXTRA_BASE + i; });
  finalList.push(...extraList);

  // --- Anschlüsse: Unterschiede ------------------------------------------------------------------
  const updates = [];
  for (const x of finalList) {
    if (!x.port) {
      creates.push({ number: x.number, kind: x.kind, label: x.label });
      continue;
    }
    const u = { id: x.port.id };
    if (x.port.port_number !== x.number) u.number = x.number;
    if (x.port.kind !== x.kind) u.kind = x.kind;
    if ((x.port.label || "") !== x.label) u.label = x.label;
    if (Object.keys(u).length > 1) updates.push({ ...u, from: x.port });
  }

  // --- Gerätefelder ------------------------------------------------------------------------------
  for (const k of CORE) if (counts[k] !== (device[COUNT_FIELD[k]] || 0)) fields[COUNT_FIELD[k]] = counts[k];
  if (assign && device.library_model !== target.id) fields.library_model = target.id;

  const follows = (field, tableDefault = null) => {
    const v = device[field] ?? null;
    if (v === target[field]) return false;
    if (v === tableDefault || (old && v === old[field])) return true;
    notes.push(`${FIELD_TEXT[field]}: ${fmt(field, v)} eingetragen, Modell ${fmt(field, target[field])} – eigener Wert bleibt`);
    return false;
  };
  if (target.depth_mm != null && follows("depth_mm")) {
    const problem = depthChangeProblem(device, target.depth_mm, rack, rackDevices);
    if (problem) manual.push(`Tiefe ${target.depth_mm} mm laut Modell nicht übernommen: ${problem}`);
    else fields.depth_mm = target.depth_mm;
  }
  if (target.power_w != null && follows("power_w")) fields.power_w = target.power_w;
  if (old && device.poe !== target.poe && device.poe === old.poe) fields.poe = target.poe;
  // Ein Fachboden ist kein Gerät mit fester Bauhöhe: seine Höhe ist der reservierte Platz im Schrank (Freiraum für die Tischgeräte).
  if (device.shelf_id == null && target.category !== "fachboden" && device.height_u !== target.height_u) {
    manual.push(`Höhe: ${device.height_u} HE eingetragen, Modell hat ${target.height_u} HE – nicht automatisch geändert (Platz im Schrank prüfen)`);
  }

  const summary = {
    created: creates.length,
    deleted: deletes.length,
    renumbered: updates.filter((u) => u.number != null).length,
    rekinded: updates.filter((u) => u.kind != null).length,
    relabeled: updates.filter((u) => u.label != null).length,
    fields: Object.keys(fields).length,
  };
  const changeCount = summary.created + summary.deleted + updates.length + summary.fields;
  return { fields, deletes, creates, updates, manual, notes, summary, changeCount };
}

const FIELD_TEXT = { depth_mm: "Tiefe", power_w: "Leistung" };
function fmt(field, v) {
  if (v == null) return "leer";
  return field === "depth_mm" ? `${v} mm` : `${v} W`;
}

// Passt das Gerät mit der neuen Tiefe noch? (Schranktiefe, Gegenüber auf derselben HE, Fachboden darunter/darauf)
function depthChangeProblem(device, depthMm, rack, rackDevices) {
  const cand = { ...device, depth_mm: depthMm };
  const rackDepth = rack.depth_mm || null;
  if (device.shelf_id != null) {
    const shelf = rackDevices.find((d) => d.id === device.shelf_id);
    if (!shelf) return "Fachboden nicht gefunden.";
    const others = rackDevices.filter((d) => d.shelf_id === shelf.id && d.id !== device.id);
    return rackShelf.placementProblem(cand, shelf, others, rackDepth);
  }
  const tooDeep = rackModel.depthProblem(cand, rackDepth);
  if (tooDeep) return tooDeep;
  const conflict = rackModel.slotConflict(cand, rackDevices.filter((d) => d.id !== device.id), rackDepth);
  if (conflict) return rackModel.conflictMessage(conflict, cand, rackDepth);
  const onShelf = rackDevices.filter((d) => d.shelf_id === device.id);
  for (const d of onShelf) {
    const problem = rackShelf.placementProblem(d, cand, onShelf, rackDepth);
    if (problem) return `Gerät auf dem Fachboden passt nicht mehr: ${problem}`;
  }
  return "";
}

// --- Zuordnung ohne Modell ------------------------------------------------------------------------

// Vorschläge und automatische Treffer nur aus Modellen, die noch zur Auswahl stehen.
const GENERIC = () => rackLibrary.OFFERED.filter((m) => m.vendor === rackLibrary.VENDOR);

// Automatisch zugeordnet werden nur Bauteile ohne eigene Technik (Review 4, W2): Patchfelder und Fachböden. Ein
// Switch/Firewall/Router/Server/USV ohne Modell ist fast immer ein Herstellergerät – dort nur Vorschlag, Zuordnung
// ausschließlich per --assign.
const AUTO_CATEGORIES = new Set(["patchpanel", "fachboden"]);

// Zuordnung zu einem generischen Modell: gleicher Typ, gleiche HE, gleiche Port- und SFP-Zahl; bei eingetragenen
// Stromanschlüssen auch deren Zahl; bei mehreren Treffern entscheidet PoE. Rückgabe { model } (eindeutig UND
// automatisch erlaubt) oder { candidates } (keiner, mehrere oder nur als Vorschlag).
function matchGeneric(row, opts = {}) {
  const hit = genericCandidates(row, opts);
  if (hit.length === 1 && AUTO_CATEGORIES.has(hit[0].category)) return { model: hit[0] };
  return { candidates: hit };
}

function genericCandidates(row, { onShelf = false, isShelfWithDevices = false, models = GENERIC() } = {}) {
  let c = models.filter((m) => {
    const n = rackLibrary.modelCounts(m);
    return m.type === row.type && m.height_u === row.height_u
      && n.port_count === (row.port_count || 0) && n.sfp_port_count === (row.sfp_port_count || 0);
  });
  c = c.filter((m) => (onShelf ? rackLibrary.canStandOnShelf(m) : rackLibrary.canMountInRack(m)));
  if (isShelfWithDevices) c = c.filter((m) => rackLibrary.isShelfModel(m));
  if ((row.power_port_count || 0) > 0) c = c.filter((m) => rackLibrary.modelCounts(m).power_port_count === row.power_port_count);
  if (c.length > 1) {
    const byPoe = c.filter((m) => !!m.poe === !!row.poe);
    if (byPoe.length) c = byPoe;
  }
  return c;
}

// Namens-Vorschläge für Herstellermodelle (nie automatisch): Artikelnummer im Namen, oder gleiche Zahl im Namen
// (100 ↔ RC100, 7590 ↔ FRITZ!Box 7590) plus ein gemeinsames Wort.
const STOP = new Set(["port", "ports", "he", "poe", "gbit", "x", "und", "mit", "für", "switch", "router", "firewall", "server", "nas", "usv", "rack", "g", "the"]);
function words(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9äöüß]+/g, " ").trim().split(/\s+/).filter((w) => w && !STOP.has(w));
}
function digitRuns(s) {
  return String(s || "").match(/\d{2,}/g) || [];
}
function suggestModels(name, { type = null, models = rackLibrary.MODELS, limit = 3 } = {}) {
  const compact = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const devWords = new Set(words(name));
  const devDigits = new Set(digitRuns(name));
  if (!compact) return [];
  const scored = [];
  for (const m of models) {
    if (m.vendor === rackLibrary.VENDOR) continue;
    if (type && m.type !== type) continue;
    let score = 0;
    if ((m.article || []).some((a) => a && compact.includes(String(a).toLowerCase().replace(/[^a-z0-9]/g, "")))) score += 10;
    const mWords = new Set([...words(m.vendor), ...words(m.series), ...words(m.name)]);
    const common = [...mWords].filter((w) => !/\d/.test(w) && devWords.has(w)).length;
    const digits = digitRuns(`${m.name} ${m.series || ""}`).filter((d) => devDigits.has(d)).length;
    if (digits && common) score += digits * 3 + common;
    else if (!devDigits.size && common >= 1) score += common;
    if (score > 0) scored.push({ m, score });
  }
  scored.sort((a, b) => b.score - a.score || a.m.name.localeCompare(b.m.name, "de"));
  return scored.slice(0, limit).map((x) => x.m);
}

// --- Datenbank ------------------------------------------------------------------------------------

// Ports mit Kabel (connections) oder Rückseite/Strecke (patch_outlets, beide Enden).
async function referencedPortIds(db, ids) {
  if (!ids.length) return new Set();
  const { rows } = await db.query(
    `SELECT p.id FROM ports p
      WHERE p.id = ANY($1::int[])
        AND (EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = p.id OR c.port_b_id = p.id)
          OR EXISTS (SELECT 1 FROM patch_outlets o WHERE o.port_id = p.id OR o.peer_port_id = p.id))`,
    [ids]
  );
  return new Set(rows.map((r) => r.id));
}

// Dosen/Strecken (patch_outlets) an diesen Ports, je eigenem Port einmal: { id, label, room, peer_device, peer_number }.
// Eine Strecke steht in zwei Zeilen (A→B, B→A); beide Richtungen werden auf den eigenen Port abgebildet.
async function outletsOnPorts(db, ids) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT CASE WHEN o.port_id = ANY($1::int[]) THEN o.port_id ELSE o.peer_port_id END AS id, o.label, o.room,
            pd.name AS peer_device, pp.port_number AS peer_number
       FROM patch_outlets o
       LEFT JOIN ports pp ON pp.id = CASE WHEN o.port_id = ANY($1::int[]) THEN o.peer_port_id ELSE o.port_id END
       LEFT JOIN devices pd ON pd.id = pp.device_id
      WHERE o.port_id = ANY($1::int[]) OR o.peer_port_id = ANY($1::int[])
      ORDER BY o.id`,
    [ids]
  );
  const seen = new Set();
  return rows.filter((r) => (seen.has(r.id) ? false : seen.add(r.id)));
}

// „die Dose „2.05“ (Büro)“ bzw. „die Strecke zu „PF2“ (Port 3)“
function outletText(o) {
  if (o.peer_device) return `die Strecke zu „${o.peer_device}“ (Port ${o.peer_number})`;
  return `die Dose „${o.label}“${o.room ? ` (${o.room})` : ""}`;
}

// Stand eines Geräts laden; mit `lock` unter Sperre (Schrank, Gerät, Ports) in einer offenen Transaktion.
async function loadDeviceState(db, deviceId, { lock = false } = {}) {
  const forUpdate = lock ? " FOR UPDATE" : "";
  const { rows: dev } = await db.query(`SELECT rack_id FROM devices WHERE id = $1`, [deviceId]);
  if (!dev.length) return null;
  const { rows: rk } = await db.query(`SELECT id, depth_mm FROM racks WHERE id = $1${forUpdate}`, [dev[0].rack_id]);
  const { rows: d } = await db.query(`SELECT * FROM devices WHERE id = $1${forUpdate}`, [deviceId]);
  if (!d.length || !rk.length) return null;
  const { rows: ports } = await db.query(
    `SELECT id, port_number, kind, label FROM ports WHERE device_id = $1 ORDER BY port_number${forUpdate}`, [deviceId]
  );
  const { rows: rackDevices } = await db.query(
    `SELECT id, name, position_u, height_u, mount_side, depth_mm, shelf_id, shelf_x_mm, width_mm, height_mm, library_model
       FROM devices WHERE rack_id = $1`, [rk[0].id]
  );
  const referenced = await referencedPortIds(db, ports.map((p) => p.id));
  return { device: d[0], rack: rk[0], ports, rackDevices, referenced };
}

// Plan in der offenen Transaktion ausführen. Gelöscht wird nur, was nachweislich frei ist; weicht die Zahl ab,
// rollt der Aufrufer zurück (Fehler mit .portConflict).
async function applyDevicePlan(client, deviceId, plan) {
  if (plan.deletes.length) {
    const ids = plan.deletes.map((p) => p.id);
    const del = await client.query(
      `DELETE FROM ports WHERE id = ANY($1::int[]) AND device_id = $2
         AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = ports.id OR c.port_b_id = ports.id)
         AND NOT EXISTS (SELECT 1 FROM patch_outlets o WHERE o.port_id = ports.id OR o.peer_port_id = ports.id)`,
      [ids, deviceId]
    );
    if (del.rowCount !== ids.length) {
      const err = new Error("Ein wegfallender Anschluss wurde zwischenzeitlich belegt.");
      err.portConflict = true;
      throw err;
    }
  }
  const moved = plan.updates.filter((u) => u.number != null);
  if (moved.length) {
    // Zwischenschritt ins Negative (UNIQUE(device_id, port_number) prüft zeilenweise), wie im Modellwechsel.
    await client.query(`UPDATE ports SET port_number = -id WHERE device_id = $1 AND id = ANY($2::int[])`, [deviceId, moved.map((u) => u.id)]);
    await client.query(
      `UPDATE ports p SET port_number = v.n FROM unnest($2::int[], $3::int[]) AS v(id, n) WHERE p.device_id = $1 AND p.id = v.id`,
      [deviceId, moved.map((u) => u.id), moved.map((u) => u.number)]
    );
  }
  const kinds = plan.updates.filter((u) => u.kind != null);
  if (kinds.length) {
    await client.query(
      `UPDATE ports p SET kind = v.k FROM unnest($2::int[], $3::text[]) AS v(id, k) WHERE p.device_id = $1 AND p.id = v.id`,
      [deviceId, kinds.map((u) => u.id), kinds.map((u) => u.kind)]
    );
  }
  const labels = plan.updates.filter((u) => u.label != null);
  if (labels.length) {
    await client.query(
      `UPDATE ports p SET label = v.l FROM unnest($2::int[], $3::text[]) AS v(id, l) WHERE p.device_id = $1 AND p.id = v.id`,
      [deviceId, labels.map((u) => u.id), labels.map((u) => u.label)]
    );
  }
  if (plan.creates.length) {
    await client.query(
      `INSERT INTO ports (device_id, port_number, kind, label)
       SELECT $1, v.n, v.k, v.l FROM unnest($2::int[], $3::text[], $4::text[]) AS v(n, k, l)`,
      [deviceId, plan.creates.map((c) => c.number), plan.creates.map((c) => c.kind), plan.creates.map((c) => c.label)]
    );
  }
  const cols = Object.keys(plan.fields);
  if (cols.length) {
    const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(", ");
    await client.query(`UPDATE devices SET ${sets} WHERE id = $1`, [deviceId, ...cols.map((c) => plan.fields[c])]);
  }
}

// Kurzer Text für Bericht und Protokoll.
function planText(plan) {
  const s = plan.summary;
  const parts = [];
  if (plan.fields.library_model) parts.push(`Modell zugeordnet: ${plan.fields.library_model}`);
  if (s.created) parts.push(`${s.created} Anschl. neu`);
  if (s.deleted) parts.push(`${s.deleted} Anschl. entfernt (frei)`);
  if (s.rekinded) parts.push(`${s.rekinded} Art berichtigt`);
  if (s.relabeled) parts.push(`${s.relabeled} Beschriftung`);
  if (s.renumbered) parts.push(`${s.renumbered} umnummeriert`);
  for (const f of Object.keys(plan.fields)) {
    if (f === "library_model") continue;
    parts.push(`${FIELD_NAMES[f] || f} → ${plan.fields[f]}`);
  }
  return parts.join(", ");
}
const FIELD_NAMES = {
  port_count: "Ports", sfp_port_count: "SFP", power_port_count: "Strom", depth_mm: "Tiefe (mm)", power_w: "Leistung (W)", poe: "PoE",
  height_u: "Höhe (HE)",
};

// Vorlage (device_templates): nur Felder, keine Ports. Höhe folgt hier mit (keine Kollision möglich).
function planTemplate({ tpl, target, old = null, assign = false }) {
  const fields = {};
  const notes = [];
  // Bei Zuordnung folgen Portzahlen und Höhe dem Modell (Bauplan); Tiefe/Leistung wie bei Geräten nur, wenn sie leer
  // sind oder noch dem alten Modellwert entsprechen (Review 4, K1).
  const follow = (field, tableDefault, onAssign) => {
    const v = tpl[field] ?? null;
    if (v === target[field]) return;
    if ((assign && onAssign) || v === tableDefault || (old && v === old[field])) fields[field] = target[field];
    else notes.push(`${FIELD_NAMES[field]}: ${v ?? "leer"} eingetragen, Modell ${target[field] ?? "leer"} – eigener Wert bleibt`);
  };
  follow("port_count", undefined, true);
  follow("sfp_port_count", undefined, true);
  follow("power_port_count", 0, true);
  follow("height_u", undefined, true);
  if (target.depth_mm != null) follow("depth_mm", null, false);
  if (target.power_w != null) follow("power_w", null, false);
  if (old && tpl.poe !== target.poe && tpl.poe === old.poe) fields.poe = target.poe;
  if (assign && tpl.library_model !== target.id) fields.library_model = target.id;
  return { fields, notes, changeCount: Object.keys(fields).length };
}

module.exports = {
  ACTOR, EXTRA_BASE, CORE, COUNT_FIELD, KIND_TEXT, FIELD_NAMES,
  isTemplateLabel, modelSpec, baselineFromLibrary, kindGroup, portText, planDevice, planTemplate, planText,
  depthChangeProblem, matchGeneric, suggestModels, referencedPortIds, outletsOnPorts, outletText, loadDeviceState, applyDevicePlan,
};
