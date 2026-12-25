"use strict";
// Modellkatalog für Schränke (2026-12-25): einige Tausend Geräte aus der freien Sammlung der NetBox-Gemeinschaft, erzeugt von
// scripts/build-racks-catalog.js. Anders als die eingebauten Modelle (public/racks-library.js) lädt ihn kein Browser: Er bleibt hier,
// die Oberfläche sucht über GET /api/rack-models und bekommt zu jeder Antwort mit Geräten oder Vorlagen die benutzten Modelle
// mitgeliefert (attachModels → `rack_models`; public/app.js api() meldet sie an).
//
//   find(id)            Modell in der Gestalt der Bibliothek oder null – darüber kennt rackLibrary.findModel den Katalog auf dem Server
//   search(q, filter)   { models, total } – jedes Wort muss vorkommen, Modell- und Artikelnummer auch ohne Striche
//   meta()              Umfang, Hersteller und Arten für die Filter
//
// Eine Zeile der Datei: [id, Hersteller, Modell, Artikelnummer, Art, HE (0 = Tischgerät), RJ45, SFP, Strom, Sonderanschlüsse, Zeichen, Watt].
// Namenslisten sind gekürzt („1~24;WAN“), hinter „|“ steht bei RJ45 die Verwaltung. Zeichen: p = PoE, t = steht auch auf einem Fachboden,
// x = in der Sammlung nicht mehr vorhanden, nur noch für eingebaute Geräte bekannt.
const fs = require("fs");
const path = require("path");
const rackLibrary = require("../public/racks-library");
const rackFronts = require("../public/racks-fronts");

const FILE = path.join(__dirname, "racks-catalog.json");
const SOURCE = "NetBox-Sammlung (CC0)";
const HINT = "von Freiwilligen zusammengetragen, bitte am Gerät gegenprüfen";
const POE_WATTS = "die Leistung kann der Höchstwert samt PoE sein"; // sonst wundert sich, wer die Stromsumme des Schranks liest
const NO_NIC = "Netzwerkkarten sind bei diesem Gerät Einschübe und fehlen hier: Anzahl der Anschlüsse am Gerät ergänzen";

// --- Zeile → Modell ---------------------------------------------------------------------------------------------------------

// „1~24;WAN“ → ["1", …, "24", "WAN"]
function expandNames(packed) {
  if (!packed) return [];
  return packed.split(";").flatMap((part) => {
    const m = /^(.*?)(\d+)~(\d+)$/.exec(part);
    return m ? Array.from({ length: Number(m[3]) - Number(m[2]) + 1 }, (_, i) => `${m[1]}${Number(m[2]) + i}`) : [part];
  });
}

// Eine Nummer am Gerät ist nur dann ein eigener Name, wenn doku den Anschluss sonst anders zählen würde: Der erste Anschluss eines Juniper heißt
// „0“, das erste SFP eines 24er-Switches „25“.
const NUMBER_WORD = { rj45: "Port", sfp: "SFP", power: "Strom" };
function shownName(kind, raw, nr) {
  if (!/^\d+$/.test(raw)) return raw;
  return Number(raw) === nr ? "" : `${NUMBER_WORD[kind]} ${raw}`;
}
// Zeichen auf der Buchse: was dort aufgedruckt ist. Zu lange Wörter blendet die Oberfläche aus (racks-library.js chipLabel).
function markOf(kind, raw, nr) {
  if (/^\d+$/.test(raw)) return kind === "rj45" || Number(raw) !== nr ? raw : "";
  if (/^LAN \d+$/.test(raw)) return raw.replace("LAN ", "L");
  const second = /^(?:Q?SFP\S*|Fa|Gi|Te|Twe?|Fi|Fo|Hu|Fif) ?(?:\d+\/)*(\d+)$/.exec(raw);
  if (second) return second[1];
  return raw.replace(/^(USB|MGMT) (\d+)$/, (_, w, n) => (w === "USB" ? `U${n}` : w)).replace(/\s+/g, "").toUpperCase();
}

const EXTRA_SHAPE = { console: "rj45", usb: "usb-a", serial: "db9", isdn: "rj45", tae: "rj11", dsl: "rj45", coax: "coax", fiber: "sfp" };
const TYPE_OF = new Map(rackLibrary.CATEGORIES.map((c) => [c.id, c.type]));

// Gruppen gleicher Buchsen in der Reihenfolge, in der doku Anschlüsse zählt: RJ45, SFP, Strom, Sonderanschlüsse.
function groupsOf([, , , , , , rj45, sfp, power, extra]) {
  const groups = [];
  const counted = { rj45: 0, sfp: 0, power: 0 };
  const add = (kind, shape, raws, more = {}) => {
    if (!raws.length) return;
    const from = counted[kind] ?? 0;
    if (kind in counted) counted[kind] += raws.length;
    groups.push({
      kind, shape, count: raws.length, label: "",
      names: raws.map((r, i) => (kind === "extra" ? r : shownName(kind, r, from + i + 1))), marks: raws.map((r, i) => markOf(kind, r, from + i + 1)), ...more,
    });
  };
  const [main, mgmt] = rj45.split("|");
  add("rj45", "rj45", expandNames(main));
  add("rj45", "rj45", expandNames(mgmt));
  add("sfp", "sfp", expandNames(sfp));
  const parts = (text) => (text ? text.split("|") : []).map((p) => [p.slice(0, p.indexOf("=")), expandNames(p.slice(p.indexOf("=") + 1))]);
  for (const [shape, names] of parts(power)) add("power", shape, names);
  for (const [key, names] of parts(extra)) {
    const [extraKind, shape] = key.split("/");
    add("extra", shape || EXTRA_SHAPE[extraKind], names, { extraKind });
  }
  return groups;
}

function layoutOf(row) {
  const heightU = row[5] || 1;
  return rackFronts.grid(groupsOf(row), { category: row[4], w: rackLibrary.RACK_WIDTH_MM, h: heightU * rackLibrary.U_MM, shapes: rackLibrary.SHAPE_MM });
}

function modelOf(row) {
  const [id, vendor, name, article, category, heightU, rj45, sfp, , , signs = "", watts = null] = row;
  // „|iDRAC“ ohne etwas davor: nur die Fernwartung ist fest eingebaut.
  const bare = category === "server" && rj45.startsWith("|") && !sfp;
  const poe = signs.includes("p");
  return {
    id, vendor, category, name: `${vendor} ${name}`, type: TYPE_OF.get(category), height_u: heightU || 1, width: "full", depth_mm: null, power_w: watts, poe,
    ports: layoutOf(row).groups, note: "", mount: !heightU ? "desk" : signs.includes("t") ? "both" : "rack", lage: "schematisch", quelle: SOURCE, hinweis: [bare ? NO_NIC : HINT, poe && watts >= 100 ? POE_WATTS : ""].filter(Boolean).join("; "),
    article: article ? [article] : [], panel: null, desk: null, catalog: true,
  };
}
// Für den Umwandler: Finden alle Buchsen auf der Front Platz, ohne zu Strichen zu schrumpfen?
const fits = (row) => layoutOf(row).scale >= 0.6;

// --- Laden und suchen ----------------------------------------------------------------------------------------------------------

const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "");

function createCatalog(file = FILE) {
  let data = null;
  const models = new Map(); // gebaute Modelle; die Schrankansicht fragt je Anschluss danach
  function load() {
    if (data) return data;
    const { modelle, stand } = JSON.parse(fs.readFileSync(file, "utf8"));
    const labels = new Map(rackLibrary.CATEGORIES.map((c) => [c.id, c.label]));
    const offered = modelle.filter((r) => !String(r[10]).includes("x"));
    // Suchtext je Modell einmal vorweg; die zweite Fassung ohne Striche findet „C9200L24P“ und „usw pro 48“.
    const entries = offered.map((row) => {
      const text = [row[1], row[2], row[3], labels.get(row[4]), row[5] ? `${row[5]} HE` : "Tischgerät", row[7] ? "SFP" : "", String(row[10]).includes("p") ? "PoE" : ""].join(" ").toLowerCase();
      return { row, text, tight: flat(`${row[2]} ${row[3]}`) };
    });
    const count = (at) => [...offered.reduce((m, r) => m.set(r[at], (m.get(r[at]) || 0) + 1), new Map())];
    data = {
      byId: new Map(modelle.map((r) => [r[0], r])), entries, stand,
      vendors: count(1).map(([name, n]) => ({ name, count: n })), categories: count(4).map(([id, n]) => ({ id, count: n })),
    };
    return data;
  }

  function find(id) {
    if (models.has(id)) return models.get(id);
    const row = load().byId.get(id);
    if (!row) return null;
    if (models.size >= 500) models.clear();
    models.set(id, modelOf(row));
    return models.get(id);
  }

  // Reihenfolge: Modell- oder Artikelnummer genau (0), dann ihr Anfang (1), dann ein Wortanfang im Namen (2), dann irgendwo (3) – sonst wie in
  // der Datei (Hersteller, Modell in natürlicher Folge).
  function rankOf(row, tokens) {
    const names = [flat(row[2]), flat(row[3])].filter(Boolean);
    // Der Hersteller im Suchwort („Cisco C9200L-24P“) sagt nichts über die Reihenfolge.
    const whole = flat(tokens.filter((t) => !row[1].toLowerCase().includes(t)).join(""));
    if (!whole || names.includes(whole)) return 0;
    if (names.some((n) => n.startsWith(whole))) return 1;
    return tokens.some((t) => ` ${row[2]} ${row[3]}`.toLowerCase().includes(` ${t}`)) ? 2 : 3;
  }

  function search(query, { category = "", vendor = "", limit = 40 } = {}) {
    const tokens = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const hits = [];
    for (const { row, text, tight } of load().entries) {
      if ((category && row[4] !== category) || (vendor && row[1] !== vendor)) continue;
      if (!tokens.every((t) => text.includes(t) || (flat(t).length > 2 && tight.includes(flat(t))))) continue;
      hits.push({ row, rank: rankOf(row, tokens) });
    }
    hits.sort((a, b) => a.rank - b.rank);
    return { models: hits.slice(0, limit).map((h) => find(h.row[0])), total: hits.length };
  }

  function meta() {
    const { entries, vendors, categories, stand } = load();
    return { count: entries.length, vendors, categories, stand };
  }
  return { find, search, meta, load };
}

const catalog = createCatalog();

// --- Antworten mit den benutzten Modellen ergänzen -------------------------------------------------------------------------------

const ID = /^nb-[a-z0-9-]{1,61}$/;
const KEYS = new Set(["library_model", "device_a_model", "device_b_model", "model"]);
function usedIds(node, ids = new Set()) {
  if (Array.isArray(node)) for (const x of node) usedIds(x, ids);
  else if (node && typeof node === "object" && !(node instanceof Date)) {
    // for…in statt Object.entries: große Kunden bringen Zehntausende Anschlüsse mit.
    for (const key in node) {
      const value = node[key];
      if (typeof value === "string") {
        if (KEYS.has(key) && ID.test(value)) ids.add(value);
      } else if (value && typeof value === "object") usedIds(value, ids);
    }
  }
  return ids;
}

// Antwort + `rack_models` (nur, wenn ein Katalogmodell vorkommt). Eine Liste trägt sie an ihrem ersten Eintrag, damit sie eine Liste bleibt.
function attachModels(body) {
  const models = [...usedIds(body)].map((id) => catalog.find(id)).filter(Boolean);
  if (!models.length) return body;
  if (Array.isArray(body)) return body.map((x, i) => (i ? x : { ...x, rack_models: models }));
  return { ...body, rack_models: models };
}

// Middleware für alle Routen der Schrankwelt: So fehlt die Zeichnung auch in einer Antwort nicht, an die niemand gedacht hat.
function withModels(_req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => json(res.statusCode < 400 ? attachModels(body) : body);
  next();
}

module.exports = { find: catalog.find, search: catalog.search, meta: catalog.meta, attachModels, withModels, createCatalog, modelOf, groupsOf, expandNames, fits, FILE };
