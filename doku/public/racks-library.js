// racks-library.js — Modellbibliothek und Port-Layout für Geräte im Schrank (Schrank- und
// Kabelverwaltung, Stufe 2, 2026-12-19).
//
// Ein Modul für Browser UND Node (Tests, Server-Prüfung der Modellkennung). Ohne DOM, ohne
// Datenbank. Drei Dinge stehen hier:
//
//   1. MODELS — eine kleine, eigene Liste gängiger Geräte (Switch, Firewall, Router, Server, NAS,
//      USV, Steckdosenleiste, Patchfeld, Kabelführung, Fachboden, Blindblende). Bewusst GENERISCH:
//      „Switch 24 Port, 1 HE" statt geratener Herstellerdaten. Maße und Leistung sind Richtwerte,
//      nur Text, keine Logos. Jedes Modell trägt Höhe, Breite (19" voll oder halb), Tiefe, typische
//      Leistung und seine Ports als Raster (Reihen/Spalten) auf Vorder- bzw. Rückseite des GERÄTS.
//   2. portPositions(device, model?) — für ein eingebautes Gerät die Lage jedes Ports auf seiner
//      Gerätefront bzw. -rückseite, relativ 0..1 („wie man die Fläche ansieht": x von links, y von
//      oben). Hat das Gerät kein Modell (oder passen die Ports nicht ins Modell), entsteht ein
//      Ersatzraster aus der Portanzahl. 2D (Stufe 2) und 3D (Stufe 3) benutzen dieselbe Funktion.
//   3. Anbindung: toTemplateFields (Vorlage/Gerät aus einem Modell), candidates-Suche, Prüfung der
//      Modellkennung für den Server (modelIdFrom).
//   4. Modellkatalog (2026-12-25): einige Tausend weitere Geräte liegen nur auf dem Server (lib/rack-catalog.js). Sie sehen aus wie die
//      allgemeinen Modelle, ihre Gruppen tragen aber Namen (names) und Aufdruck (marks). Der Browser kennt die, die in einer Antwort
//      vorkamen (addModels, angemeldet in app.js api()); in Node holt findModel sie selbst.
//
// Datenmodell (Migration 202612191400_schrank_bibliothek.sql): devices.library_model und
// device_templates.library_model = Kennung eines Modells (TEXT, optional). Die Spalten des Geräts
// (Höhe, Tiefe, Portanzahlen …) bleiben maßgeblich; das Modell liefert nur das Raster der Ports.
//
// Geometrie: Fläche = Gerätefront bzw. -rückseite, Breite 482,6 mm (halb 241,3 mm) × Höhe
// 44,45 mm je HE. Ein Port ist ein Rechteck (Mittelpunkt x,y; Breite w, Höhe h, alles als Anteil der
// Fläche); w/h folgen der echten Bauform (SHAPE_MM), werden aber nie größer als ihr Rasterfeld —
// zwei Ports überlappen sich damit nie.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const M = NODE ? require("./racks-model.js") : root.dokuRackModel;
  // Herstellermodelle (erzeugt aus der Recherche, scripts/build-racks-vendors.js). Fehlt die Datei im
  // Browser (nicht geladen), bleibt es bei den generischen Modellen.
  const F = NODE ? require("./racks-fronts.js") : root.dokuRackFronts;
  const VENDOR_DATA = NODE ? require("./racks-vendors.js") : root.dokuRackVendors || { VENDOR_MODELS: [] };

  const VENDOR = "Generisch";
  const RACK_WIDTH_MM = 482.6;
  const HALF_WIDTH_MM = 241.3;
  const U_MM = 44.45;
  const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
  const CATALOG_ID = /^nb-/;

  // Art (Filter im Schnell-Hinzufügen) und der zugehörige Gerätetyp der App (server.js DEVICE_TYPES).
  const CATEGORIES = [
    { id: "switch", label: "Switch", type: "switch" },
    { id: "firewall", label: "Firewall", type: "firewall" },
    { id: "router", label: "Router", type: "router" },
    { id: "server", label: "Server", type: "server" },
    { id: "nas", label: "NAS", type: "server" },
    { id: "usv", label: "USV", type: "ups" },
    { id: "pdu", label: "Steckdosenleiste", type: "other" },
    { id: "patchpanel", label: "Patchfeld", type: "patchpanel" },
    { id: "kabelfuehrung", label: "Kabelführung", type: "other" },
    { id: "fachboden", label: "Fachboden", type: "other" },
    { id: "blindblende", label: "Blindblende", type: "other" },
    { id: "telefonie", label: "Telefonanlage", type: "server" },
  ];
  const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

  // Bauform je Port (Breite × Höhe in mm der Öffnung) — daraus folgt die Größe im Raster.
  const SHAPE_MM = {
    rj45: [15, 13],
    sfp: [14, 10],
    c14: [22, 16], // Netzteil-Eingang (Kaltgerät)
    c13: [20, 15], // Dose einer IEC-Leiste
    schuko: [38, 38],
    c19: [24, 18],
    c20: [26, 19],
    dc: [9, 9],
    "usb-a": [13, 6], "usb-b": [9, 8], "usb-c": [9, 5], db9: [19, 9], rj11: [11, 10], coax: [9, 9],
  };
  const KIND_SHAPE = { rj45: "rj45", sfp: "sfp", power: "c14" };
  // Zählende Arten (Portanzahlen am Gerät) und „extra" = Sonderanschlüsse der Herstellermodelle (DSL, TAE,
  // USB …, eigene ports.kind, Nummern ab EXTRA_BASE).
  const KINDS = ["rj45", "sfp", "power", "extra"];
  const CORE_KINDS = ["rj45", "sfp", "power"];
  const EXTRA_BASE = 1001;

  // --- Gruppen-Bausteine (Raster eines Ports-Blocks) ----------------------------------------
  // x0 = linke Kante des Blocks, yc = Mitte (beides Anteil der Fläche), px = Rasterbreite,
  // rows = Reihen (Spalten ergeben sich), order 'column' = Nummern laufen je Spalte von oben nach
  // unten (Switch: oben ungerade, unten gerade), 'row' = je Reihe von links nach rechts (Patchfeld).
  function group(kind, face, count, o = {}) {
    const rows = o.rows || 1;
    return {
      kind, face, count, rows,
      x0: o.x0 ?? 0.05,
      yc: o.yc ?? 0.5,
      px: o.px ?? 0.03,
      py: o.py, // fehlt es, ergibt es sich aus der Höhe (siehe cellsOf)
      order: o.order || "column",
      shape: o.shape || KIND_SHAPE[kind],
      label: o.label || "",
    };
  }
  // RJ45 vorn: bis 12 Ports eine Reihe, darüber zwei (wie ein echter 1-HE-Switch).
  const rj = (n, o = {}) => group("rj45", o.face || "front", n, { rows: n > 12 ? 2 : 1, ...o });
  const sfp = (n, o = {}) => group("sfp", o.face || "front", n, { rows: n > 2 ? 2 : 1, px: 0.04, ...o });
  const pw = (n, o = {}) => group("power", o.face || "rear", n, { px: 0.11, ...o });

  // --- Die Modelle ---------------------------------------------------------------------------
  function model(id, category, name, o) {
    const cat = CATEGORY_BY_ID.get(category);
    return {
      id, vendor: VENDOR, category, name, type: cat.type,
      height_u: o.h, width: o.width || "full", depth_mm: o.depth,
      power_w: o.w ?? null, poe: !!o.poe, ports: o.ports || [], note: o.note || "",
      mount: "rack", lage: "", quelle: [], hinweis: "", article: [], panel: null, desk: null,
      // Nicht mehr zur Auswahl (2026-12-23: allgemeine Switches, es gibt Herstellermodelle). Das Modell bleibt bekannt,
      // damit Geräte und Vorlagen, die es schon tragen, weiter gezeichnet und abgeglichen werden.
      ...(o.retired ? { retired: true } : {}),
    };
  }

  // Server: Vorderseite ohne Ports, hinten LAN (2 × n), Management, optional SFP+, Netzteile.
  const serverRear = (lan, sfpN, psu) => [
    rj(lan, { face: "rear", rows: 2, x0: 0.34, px: 0.035, label: "LAN" }),
    rj(1, { face: "rear", x0: 0.34 + 0.035 * Math.ceil(lan / 2) + 0.02, px: 0.05, label: "Management" }),
    ...(sfpN ? [sfp(sfpN, { face: "rear", x0: 0.34 + 0.035 * Math.ceil(lan / 2) + 0.1, px: 0.045, rows: sfpN > 2 ? 2 : 1, label: "SFP+" })] : []),
    pw(psu, { face: "rear", x0: 0.7, px: 0.13, label: "Netzteil" }),
  ];

  const MODELS = [
    // Switches
    model("generic-switch-8", "switch", "Switch 8 Port, 1 HE", { retired: true, h: 1, depth: 200, w: 15, ports: [rj(8, { x0: 0.08, px: 0.035 }), pw(1, { x0: 0.85 })] }),
    model("generic-switch-8-half", "switch", "Switch 8 Port, halbe Breite, 1 HE", { retired: true, h: 1, width: "half", depth: 150, w: 10, ports: [rj(8, { x0: 0.06, px: 0.075, rows: 1 })] }),
    model("generic-switch-16", "switch", "Switch 16 Port, 1 HE", { retired: true, h: 1, depth: 250, w: 25, ports: [rj(16, { x0: 0.06 }), pw(1, { x0: 0.85 })] }),
    model("generic-switch-24", "switch", "Switch 24 Port, 1 HE", { retired: true, h: 1, depth: 250, w: 30, ports: [rj(24, { x0: 0.06 }), pw(1, { x0: 0.85 })] }),
    model("generic-switch-24-2sfp", "switch", "Switch 24 Port + 2 SFP, 1 HE", { retired: true, h: 1, depth: 280, w: 35, ports: [rj(24, { x0: 0.06 }), sfp(2, { x0: 0.5, rows: 1 }), pw(1, { x0: 0.85 })] }),
    model("generic-switch-24-poe", "switch", "Switch 24 Port PoE+ + 4 SFP, 1 HE", { retired: true, h: 1, depth: 330, w: 320, poe: true, note: "Leistung inklusive PoE-Last, Richtwert", ports: [rj(24, { x0: 0.06 }), sfp(4, { x0: 0.5 }), pw(1, { x0: 0.85 })] }),
    model("generic-switch-48", "switch", "Switch 48 Port + 4 SFP+, 1 HE", { retired: true, h: 1, depth: 300, w: 80, ports: [rj(48, { x0: 0.04 }), sfp(4, { x0: 0.8 }), pw(1, { face: "rear", x0: 0.8 })] }),
    model("generic-switch-48-poe", "switch", "Switch 48 Port PoE+ + 4 SFP+, 1 HE", { retired: true, h: 1, depth: 400, w: 500, poe: true, note: "Leistung inklusive PoE-Last, Richtwert", ports: [rj(48, { x0: 0.04 }), sfp(4, { x0: 0.8 }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),
    model("generic-switch-sfp-12", "switch", "Switch 12 Port SFP+ (Aggregation), 1 HE", { retired: true, h: 1, depth: 350, w: 90, ports: [sfp(12, { x0: 0.05, px: 0.05, rows: 2 }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),
    model("generic-switch-sfp-24", "switch", "Switch 24 Port SFP + 4 SFP+, 1 HE", { retired: true, h: 1, depth: 350, w: 100, ports: [sfp(24, { x0: 0.05, px: 0.04, rows: 2 }), sfp(4, { x0: 0.6, px: 0.05, rows: 2, label: "SFP+" }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),

    // Firewalls
    model("generic-firewall-6", "firewall", "Firewall 6 Port, 1 HE", { h: 1, depth: 250, w: 30, ports: [rj(6, { x0: 0.08, px: 0.04 }), pw(1, { face: "rear", x0: 0.8, px: 0.15 })] }),
    model("generic-firewall-8-2sfp", "firewall", "Firewall 8 Port + 2 SFP+, 1 HE", { h: 1, depth: 350, w: 60, ports: [rj(8, { x0: 0.08, px: 0.035 }), sfp(2, { x0: 0.45, px: 0.05, rows: 1 }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),
    model("generic-firewall-12-4sfp", "firewall", "Firewall 12 Port + 4 SFP+, 1 HE", { h: 1, depth: 400, w: 120, ports: [rj(12, { x0: 0.06, px: 0.032 }), sfp(4, { x0: 0.5, px: 0.05 }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),
    model("generic-firewall-compact-half", "firewall", "Firewall kompakt, halbe Breite, 1 HE", { h: 1, width: "half", depth: 150, w: 15, ports: [rj(5, { x0: 0.08, px: 0.16 }), pw(1, { face: "rear", x0: 0.4, px: 0.2 })] }),

    // Router
    model("generic-router-5", "router", "Router 5 Port, 1 HE", { h: 1, depth: 250, w: 25, ports: [rj(5, { x0: 0.08, px: 0.04 }), pw(1, { face: "rear", x0: 0.8, px: 0.15 })] }),
    model("generic-router-8-2sfp", "router", "Router 8 Port + 2 SFP+, 1 HE", { h: 1, depth: 350, w: 50, ports: [rj(8, { x0: 0.08, px: 0.035 }), sfp(2, { x0: 0.45, px: 0.05, rows: 1 }), pw(2, { face: "rear", x0: 0.7, px: 0.13 })] }),
    model("generic-router-lte-half", "router", "Router mit Mobilfunk, halbe Breite, 1 HE", { h: 1, width: "half", depth: 150, w: 12, ports: [rj(4, { x0: 0.1, px: 0.15 }), pw(1, { face: "rear", x0: 0.4, px: 0.2 })] }),

    // Server
    model("generic-server-1u", "server", "Server 1 HE (4 LAN + Management)", { h: 1, depth: 700, w: 250, ports: serverRear(4, 0, 2) }),
    model("generic-server-1u-sfp", "server", "Server 1 HE (4 LAN + Management + 2 SFP+)", { h: 1, depth: 700, w: 300, ports: serverRear(4, 2, 2) }),
    model("generic-server-1u-short", "server", "Server 1 HE kurz (Edge, 4 LAN + Management)", { h: 1, depth: 400, w: 150, ports: serverRear(4, 0, 1) }),
    model("generic-server-2u", "server", "Server 2 HE (4 LAN + Management + 2 SFP+)", { h: 2, depth: 700, w: 450, ports: serverRear(4, 2, 2) }),
    model("generic-server-4u", "server", "Server 4 HE (4 LAN + Management + 4 SFP+)", { h: 4, depth: 750, w: 800, ports: serverRear(4, 4, 2) }),

    // NAS
    model("generic-nas-1u-4bay", "nas", "NAS 1 HE, 4 Einschübe", { h: 1, depth: 450, w: 60, ports: [rj(2, { face: "rear", x0: 0.4, px: 0.04, rows: 1 }), pw(1, { face: "rear", x0: 0.8, px: 0.15 })] }),
    model("generic-nas-2u-12bay", "nas", "NAS 2 HE, 12 Einschübe", { h: 2, depth: 600, w: 180, ports: [rj(4, { face: "rear", x0: 0.34, px: 0.035, rows: 2, label: "LAN" }), sfp(2, { face: "rear", x0: 0.5, px: 0.045, rows: 1, label: "SFP+" }), pw(2, { face: "rear", x0: 0.7, px: 0.13, label: "Netzteil" })] }),
    model("generic-nas-4u-24bay", "nas", "NAS 4 HE, 24 Einschübe", { h: 4, depth: 650, w: 350, ports: [rj(4, { face: "rear", x0: 0.34, px: 0.035, rows: 2, label: "LAN" }), sfp(2, { face: "rear", x0: 0.5, px: 0.045, rows: 1, label: "SFP+" }), pw(2, { face: "rear", x0: 0.7, px: 0.13, label: "Netzteil" })] }),

    // USV (Ausgänge hinten; die Eigenaufnahme ist klein, deshalb keine Leistung eingetragen)
    model("generic-usv-1u-1000", "usv", "USV 1 HE, 1000 VA, 4 Ausgänge", { h: 1, depth: 450, ports: [pw(4, { face: "rear", x0: 0.55, px: 0.1, shape: "c13" })], note: "Leistung = Eigenaufnahme gering, nicht eingetragen" }),
    model("generic-usv-2u-1500", "usv", "USV 2 HE, 1500 VA, 6 Ausgänge", { h: 2, depth: 450, ports: [pw(6, { face: "rear", x0: 0.5, px: 0.1, rows: 2, shape: "c13" })], note: "Leistung = Eigenaufnahme gering, nicht eingetragen" }),
    model("generic-usv-2u-3000", "usv", "USV 2 HE, 3000 VA, 8 Ausgänge", { h: 2, depth: 600, ports: [pw(8, { face: "rear", x0: 0.5, px: 0.1, rows: 2, shape: "c13" })], note: "Leistung = Eigenaufnahme gering, nicht eingetragen" }),
    model("generic-usv-3u-3000", "usv", "USV 3 HE, 3000 VA, 8 Ausgänge", { h: 3, depth: 600, ports: [pw(8, { face: "rear", x0: 0.5, px: 0.1, rows: 2, shape: "c13" })], note: "Leistung = Eigenaufnahme gering, nicht eingetragen" }),

    // Steckdosenleisten (Dosen auf der Einbauseite)
    model("generic-pdu-6-schuko", "pdu", "Steckdosenleiste 6-fach Schuko, 1 HE", { h: 1, depth: 60, ports: [pw(6, { face: "front", x0: 0.08, px: 0.13, shape: "schuko" })] }),
    model("generic-pdu-8-schuko", "pdu", "Steckdosenleiste 8-fach Schuko, 1 HE", { h: 1, depth: 60, ports: [pw(8, { face: "front", x0: 0.06, px: 0.105, shape: "schuko" })] }),
    model("generic-pdu-8-c13", "pdu", "Steckdosenleiste 8-fach C13, 1 HE", { h: 1, depth: 60, ports: [pw(8, { face: "front", x0: 0.08, px: 0.1, shape: "c13" })] }),
    model("generic-pdu-16-c13", "pdu", "Steckdosenleiste 16-fach C13, 2 HE", { h: 2, depth: 60, ports: [pw(16, { face: "front", x0: 0.08, px: 0.1, rows: 2, order: "row", shape: "c13" })] }),

    // Patchfelder
    model("generic-patch-12", "patchpanel", "Patchfeld 12 Port, 1 HE", { h: 1, depth: 60, ports: [rj(12, { x0: 0.12, px: 0.06, rows: 1 })] }),
    model("generic-patch-24", "patchpanel", "Patchfeld 24 Port, 1 HE", { h: 1, depth: 60, ports: [rj(24, { x0: 0.055, px: 0.037, rows: 1 })] }),
    model("generic-patch-48-2u", "patchpanel", "Patchfeld 48 Port, 2 HE", { h: 2, depth: 60, ports: [rj(48, { x0: 0.055, px: 0.037, rows: 2, order: "row" })] }),

    // Kabelführung, Fachböden, Blenden (keine Ports)
    model("generic-kabelfuehrung-1u", "kabelfuehrung", "Kabelführung 1 HE (Rangierbügel)", { h: 1, depth: 60 }),
    model("generic-kabelfuehrung-2u", "kabelfuehrung", "Kabelführung 2 HE (Bürstenleiste)", { h: 2, depth: 80 }),
    model("generic-fachboden-1u-400", "fachboden", "Fachboden 1 HE, 400 mm tief", { h: 1, depth: 400 }),
    model("generic-fachboden-1u-600", "fachboden", "Fachboden 1 HE, 600 mm tief", { h: 1, depth: 600 }),
    model("generic-fachboden-2u-750", "fachboden", "Fachboden 2 HE, 750 mm tief (hohe Last)", { h: 2, depth: 750 }),
    model("generic-blind-1u", "blindblende", "Blindblende 1 HE", { h: 1, depth: 10 }),
    model("generic-blind-2u", "blindblende", "Blindblende 2 HE", { h: 2, depth: 10 }),
  ];
  // Herstellermodelle in dieselbe Gestalt bringen (Ports stehen dort in der Frontplatte, nicht als Raster).
  for (const v of VENDOR_DATA.VENDOR_MODELS || []) {
    const cat = CATEGORY_BY_ID.get(v.category) || CATEGORY_BY_ID.get("server");
    MODELS.push({
      id: v.id, vendor: v.vendor, category: cat.id, name: v.name, type: cat.type,
      height_u: v.height_u || 1, width: v.width || "full", depth_mm: v.depth_mm, power_w: v.power_w ?? null, poe: !!v.poe,
      ports: [], note: v.hinweis || "", series: v.series || "", article: v.article || [], mount: v.mount,
      dims: v.dims, dimsEstimated: !!v.dimsEstimated, lage: v.lage, quelle: v.quelle || [], hinweis: v.hinweis || "",
      tone: v.tone, src: v.src, panel: v.panel, desk: v.desk, ups_va: v.ups_va || null, full: !!v.full,
    });
  }
  const BY_ID = new Map(MODELS.map((m) => [m.id, m]));
  // Was Auswahl, Suche und Filter anbieten: alles außer den zurückgezogenen Modellen.
  const OFFERED = MODELS.filter((m) => !m.retired);

  // Woher stammt die Lage der Anschlüsse? Immer ein Wort (nie nur Farbe). Belegt: Handbuch, Datenblatt-Zeichnung,
  // Herstellerfoto oder Schwestermodell, jeweils mit Quelle am Modell. Sonst „schematisch“: schlicht nach HE und
  // Portzahl gezeichnet, ohne Anspruch auf die Anordnung am echten Gerät.
  const LAGE_TEXT = {
    handbuch: "Anordnung nach Handbuch",
    foto: "Anordnung nach Herstellerfoto",
    baureihe: "Anordnung nach Schwestermodell der Baureihe",
    schematisch: "schematisch",
  };
  function lageText(m) {
    return m && LAGE_TEXT[m.lage] ? LAGE_TEXT[m.lage] : "";
  }
  function lageSchematic(m) {
    return !!m && m.lage === "schematisch";
  }
  // Steht das Modell auf einem Fachboden (Tischgerät), passt es in den Schrank, oder beides?
  function canStandOnShelf(m) {
    return !!m && (m.mount === "desk" || m.mount === "both");
  }
  function canMountInRack(m) {
    return !m || m.mount !== "desk";
  }
  function isShelfModel(m) {
    return !!m && m.category === "fachboden";
  }
  // Die Platte, die ein eingebautes Gerät zeigt: auf dem Fachboden die Tischplatte, sonst die 19"-Platte. Netzwerkanschlüsse
  // stehen dabei immer vorn, auch wenn sie am Gerät hinten sitzen (racks-fronts.js); asBuilt: die Platte, wie das Gerät gebaut ist.
  function panelFor(m, device, asBuilt = false) {
    if (!m || (!m.panel && !m.desk)) return null;
    const panel = device && device.shelf_id && m.desk ? m.desk : m.panel || m.desk;
    return asBuilt ? panel : F.portsInFront(m, panel);
  }
  // Ports der Platte je Art in Nummernreihenfolge (vorn vor hinten, innerhalb der Platte in Listenfolge).
  function panelPorts(panel) {
    const out = [];
    for (const face of ["front", "rear"]) {
      for (const it of panel[face].items) if (it.t === "p") out.push({ face, it });
    }
    // Eine umgezeichnete Platte (racks-fronts.js) trägt an jedem Anschluss seine Stelle in der Vorlage: nach ihr sind die Ports in der
    // Datenbank nummeriert und benannt, nicht nach der Seite, auf der sie jetzt stehen.
    return out.sort((a, b) => (a.it.ix || 0) - (b.it.ix || 0));
  }
  // Gruppen eines Katalogmodells mit Namen je Buchse. Allgemeine Modelle haben keine.
  const namedGroups = (m, kind) => ((m && m.ports) || []).filter((g) => g.kind === kind && g.names);
  // Sonderanschlüsse eines Modells (werden beim Einbau als Ports mit eigener Art und Namen angelegt).
  function extraPorts(m) {
    const panel = m && (m.panel || m.desk);
    if (!panel) return namedGroups(m, "extra").flatMap((g) => g.names.map((label) => ({ kind: g.extraKind, label })));
    return panelPorts(panel).filter((x) => !CORE_KINDS.includes(x.it.k)).map((x) => ({ kind: x.it.k, label: x.it.n }));
  }
  // Namen der zählenden Ports eines Modells (je Art in Nummernreihenfolge) — „LAN 1", „WAN" … Reine
  // Zahlen („1" … „24") gelten nicht als Name.
  function coreNames(m) {
    const panel = m && (m.panel || m.desk);
    const out = { rj45: [], sfp: [], power: [] };
    if (!panel) {
      for (const kind of CORE_KINDS) out[kind] = namedGroups(m, kind).flatMap((g) => g.names);
      return out;
    }
    for (const x of panelPorts(panel)) if (CORE_KINDS.includes(x.it.k)) out[x.it.k].push(/^\d+$/.test(x.it.n) ? "" : x.it.n);
    return out;
  }

  // --- Zugriff und Suche ---------------------------------------------------------------------
  function findModel(id) {
    if (!id) return null;
    const key = String(id);
    // Erst beim Aufruf holen: der Katalog lädt dieses Modul selbst.
    return BY_ID.get(key) || (NODE && CATALOG_ID.test(key) ? require("../lib/rack-catalog.js").find(key) : null);
  }

  // Katalogmodelle anmelden, die der Server mitgeschickt hat. In Auswahl und Filtern der eingebauten Modelle erscheinen sie nicht.
  function addModels(models) {
    for (const m of Array.isArray(models) ? models : []) {
      if (m && CATALOG_ID.test(m.id) && ID_PATTERN.test(m.id) && Array.isArray(m.ports) && !BY_ID.has(m.id)) BY_ID.set(m.id, m);
    }
  }

  function categoryLabel(id) {
    const c = CATEGORY_BY_ID.get(id);
    return c ? c.label : String(id || "");
  }

  // Portanzahlen je Art, wie sie in devices/device_templates stehen.
  function modelCounts(m) {
    const panel = m.panel || m.desk;
    if (panel) {
      const n = (k) => panelPorts(panel).filter((x) => x.it.k === k).length;
      return { port_count: n("rj45"), sfp_port_count: n("sfp"), power_port_count: n("power") };
    }
    const sum = (kind) => m.ports.filter((g) => g.kind === kind).reduce((s, g) => s + g.count, 0);
    return { port_count: sum("rj45"), sfp_port_count: sum("sfp"), power_port_count: sum("power") };
  }

  // Alle Felder, die ein Gerät bzw. eine Vorlage aus einem Modell bekommt (Rumpf für POST).
  function toTemplateFields(m) {
    return { name: m.name, type: m.type, height_u: m.height_u, ...modelCounts(m), poe: m.poe, depth_mm: m.depth_mm, power_w: m.power_w, library_model: m.id };
  }

  function sizeText(m) {
    const dims = m.dims ? `${Math.round(m.dims.w)} × ${Math.round(m.dims.h)} × ${Math.round(m.dims.d)} mm` : "";
    if (m.mount === "desk") return `Tischgerät${dims ? ", " + dims : ""}`;
    const he = `${m.height_u} HE${m.width === "half" ? ", halbe Breite" : ""}`;
    return m.mount === "both" ? `${he} oder Tischgerät` : he;
  }

  // Suchtext eines Modells (Name, Hersteller, Art, Maße, Besonderheiten).
  function searchText(m) {
    const counts = modelCounts(m);
    return [m.vendor, m.name, m.series || "", (m.article || []).join(" "), categoryLabel(m.category), sizeText(m), m.poe ? "PoE" : "", m.power_w != null ? `${m.power_w} W` : "",
      m.depth_mm ? `${m.depth_mm} mm` : "", counts.sfp_port_count ? "SFP" : "", m.ups_va ? `${m.ups_va} VA` : ""].join(" ").toLowerCase();
  }

  // Treffer: jedes Wort der Suche muss vorkommen; Filter nach Art (category) und Hersteller (vendor).
  // Reihenfolge: Name beginnt mit dem ersten Wort, dann alphabetisch nach Art-Reihenfolge und Größe.
  function searchModels(query, { category = "", vendor = "", models = OFFERED } = {}) {
    const tokens = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const catOrder = new Map(CATEGORIES.map((c, i) => [c.id, i]));
    return models
      .filter((m) => (!category || m.category === category) && (!vendor || m.vendor === vendor))
      .filter((m) => {
        const hay = searchText(m);
        return tokens.every((t) => hay.includes(t));
      })
      .map((m) => ({ m, r: tokens.length && m.name.toLowerCase().startsWith(tokens[0]) ? 0 : 1 }))
      .sort((a, b) => a.r - b.r || (catOrder.get(a.m.category) ?? 99) - (catOrder.get(b.m.category) ?? 99) || a.m.height_u - b.m.height_u || a.m.name.localeCompare(b.m.name, "de"))
      .map((x) => x.m);
  }

  // Passt ein Katalogmodell zu Suchwort und Filter? Dieselbe Regel wie auf dem Server (lib/rack-catalog.js search): jedes Wort kommt vor,
  // Modell- und Artikelnummer auch ohne Striche. So bleiben beim Weitertippen nur Treffer stehen, die noch stimmen.
  const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "");
  function catalogMatches(m, query, { category = "", vendor = "" } = {}) {
    if ((category && m.category !== category) || (vendor && m.vendor !== vendor)) return false;
    const hay = searchText(m);
    const tight = flat(`${m.name} ${(m.article || []).join(" ")}`);
    return String(query || "").toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t) || (flat(t).length > 2 && tight.includes(flat(t))));
  }

  function vendors(models = OFFERED) {
    return [...new Set(models.map((m) => m.vendor))].sort((a, b) => (b === VENDOR) - (a === VENDOR) || a.localeCompare(b, "de")); // „Generisch“ zuerst
  }

  // Nur die Arten, zu denen es Modelle gibt, in der festen Reihenfolge von CATEGORIES.
  function categoriesUsed(models = OFFERED) {
    const used = new Set(models.map((m) => m.category));
    return CATEGORIES.filter((c) => used.has(c.id));
  }

  // Kennung eines Modells aus dem Rumpf einer Anfrage (Server und Oberfläche): fehlend = unverändert
  // (`current`), leer = ohne Modell, sonst muss es das Modell geben. Rückgabe { value } oder { error }.
  function modelIdFrom(body, current) {
    if (!body || body.library_model === undefined) return { value: current === undefined || current === "" ? null : current };
    const raw = body.library_model;
    if (raw === null || (typeof raw === "string" && raw.trim() === "")) return { value: null };
    const id = String(raw).trim();
    if (!ID_PATTERN.test(id) || !findModel(id)) return { error: "Unbekanntes Bibliotheksmodell." };
    return { value: id };
  }

  // --- Geometrie ----------------------------------------------------------------------------
  function faceDims(heightU, width) {
    return { widthMm: width === "half" ? HALF_WIDTH_MM : RACK_WIDTH_MM, heightMm: Math.max(1, heightU || 1) * U_MM };
  }

  const round = (n) => Math.round(n * 10000) / 10000;

  // Felder eines Blocks → Port-Rechtecke. Rückgabe je Port { x, y, w, h, row, col }.
  function cellsOf(g, dims) {
    const rows = Math.max(1, g.rows || 1);
    const cols = Math.ceil(g.count / rows);
    // Zwei Reihen auf 1 HE: Zeilenabstand 16 mm (Anteil 0,36), damit zwischen den Kästchen Luft bleibt, in der Nummer, Kabelende
    // und Hervorhebungsring Platz haben (Live-Prüfung 2026-12-21: bei 14 mm und fast vollem Feld berührten sich die Reihen).
    const py = rows > 1 ? g.py ?? Math.min(0.36, 16 / dims.heightMm) : 0;
    const [mmW, mmH] = SHAPE_MM[g.shape] || SHAPE_MM.rj45;
    const w = Math.min(mmW / dims.widthMm, g.px * 0.92);
    const h = Math.min(mmH / dims.heightMm, rows > 1 ? py * 0.8 : 0.9);
    const out = [];
    for (let i = 0; i < g.count; i++) {
      const row = g.order === "row" ? Math.floor(i / cols) : i % rows;
      const col = g.order === "row" ? i % cols : Math.floor(i / rows);
      out.push({
        x: round(g.x0 + g.px * (col + 0.5)),
        y: round(g.yc + py * (row - (rows - 1) / 2)),
        w: round(w), h: round(h), row, col, rows,
      });
    }
    return out;
  }

  // Plätze eines Modells je Port-Art, in Nummernreihenfolge (Gruppen in der Reihenfolge der Liste).
  const slotCache = new Map();
  const round3 = (n) => Math.round(n * 10000) / 10000;
  function panelSlots(panel) {
    const slots = { rj45: [], sfp: [], power: [], extra: [] };
    for (const { face, it } of panelPorts(panel)) {
      const F = panel[face];
      const kind = CORE_KINDS.includes(it.k) ? it.k : "extra";
      slots[kind].push({
        x: round3((it.x + it.w / 2) / F.w), y: round3((it.y + it.h / 2) / F.h), w: round3(it.w / F.w), h: round3(it.h / F.h),
        row: 0, col: 0, face, shape: it.s, group: 0, groupLabel: it.g === "surge" ? "nur Überspannung" : it.g ? "Batterie + Überspannung" : "",
        name: it.n, short: it.sh, poe: !!it.poe, orient: it.o || "", extraKind: kind === "extra" ? it.k : null,
      });
    }
    return slots;
  }
  // Katalogmodell auf einem Fachboden: Maße kennt nur das Gerät, das Raster richtet sich danach. Vorgabe wie in racks-3d-layout.js deskBox.
  function deskFace(m, device) {
    return m && m.catalog && device && device.shelf_id ? { widthMm: device.width_mm || 200, heightMm: device.height_mm || 40 } : null;
  }
  function modelSlots(m, device, asBuilt) {
    const panel = panelFor(m, device, asBuilt);
    if (panel) {
      const key = `${m.id}:${device && device.shelf_id && m.desk ? "desk" : "rack"}${asBuilt ? ":gebaut" : ""}`;
      if (!slotCache.has(key)) slotCache.set(key, panelSlots(panel));
      return slotCache.get(key);
    }
    const desk = deskFace(m, device);
    const key = desk ? `${m.id}:${desk.widthMm}x${desk.heightMm}` : m.id;
    if (slotCache.has(key)) return slotCache.get(key);
    const dims = desk || faceDims(m.height_u, m.width);
    const groups = desk ? F.grid(m.ports, { category: m.category, w: desk.widthMm, h: desk.heightMm, shapes: SHAPE_MM, desk: true }).groups : m.ports;
    const slots = { rj45: [], sfp: [], power: [], extra: [] };
    groups.forEach((g, gi) => {
      cellsOf(g, dims).forEach((c, i) => slots[g.kind].push({
        ...c, face: g.face, shape: g.shape, group: gi, groupLabel: g.label,
        ...(g.names ? { name: g.names[i], short: g.marks[i], extraKind: g.extraKind } : {}),
      }));
    });
    slotCache.set(key, slots);
    return slots;
  }

  // Ersatzraster für ein Gerät ohne (passendes) Modell: aus der Portanzahl je Art und der Höhe.
  // Datenports auf der Front, Netzteile hinten, bei einer Steckdosenleiste (Typ „Sonstiges" ohne
  // Datenports) die Dosen vorn — dieselbe Zuordnung wie racks-model.js portFace.
  function fallbackSlots(counts, { heightU, pdu }) {
    const dims = faceDims(heightU, "full");
    const maxRows = Math.max(1, Math.floor(dims.heightMm / 16));
    const rowsFor = (n, per) => Math.max(1, Math.min(maxRows, Math.ceil(n / per)));
    const slots = { rj45: [], sfp: [], power: [], extra: [] };
    const hasSfp = counts.sfp > 0;
    if (counts.rj45 > 0) {
      const rows = rowsFor(counts.rj45, 24);
      const cols = Math.ceil(counts.rj45 / rows);
      const avail = hasSfp ? 0.72 : 0.9;
      const g = group("rj45", "front", counts.rj45, { rows, x0: 0.05, px: Math.min(0.03, avail / cols) });
      slots.rj45 = cellsOf(g, dims).map((c) => ({ ...c, face: "front", shape: g.shape, group: 0, groupLabel: "" }));
    }
    if (counts.sfp > 0) {
      const rows = rowsFor(counts.sfp, 2);
      const cols = Math.ceil(counts.sfp / rows);
      const x0 = counts.rj45 > 0 ? 0.8 : 0.05;
      const avail = counts.rj45 > 0 ? 0.16 : 0.9;
      const g = group("sfp", "front", counts.sfp, { rows, x0, px: Math.min(0.05, avail / cols) });
      slots.sfp = cellsOf(g, dims).map((c) => ({ ...c, face: "front", shape: g.shape, group: 1, groupLabel: "" }));
    }
    if (counts.power > 0) {
      const face = pdu ? "front" : "rear";
      const rows = rowsFor(counts.power, pdu ? 8 : 4);
      const cols = Math.ceil(counts.power / rows);
      const x0 = pdu ? 0.06 : 0.52;
      const avail = pdu ? 0.88 : 0.45;
      const g = group("power", face, counts.power, { rows, x0, px: Math.min(pdu ? 0.11 : 0.1, avail / cols) });
      slots.power = cellsOf(g, dims).map((c) => ({ ...c, face, shape: g.shape, group: 2, groupLabel: "" }));
    }
    if (counts.extra > 0) {
      // Sonderanschlüsse ohne Modell (Modell gelöst): eine Reihe links auf der Rückseite.
      const rows = rowsFor(counts.extra, 12);
      const cols = Math.ceil(counts.extra / rows);
      const g = group("rj45", "rear", counts.extra, { rows, x0: 0.04, px: Math.min(0.035, 0.44 / cols) });
      slots.extra = cellsOf(g, dims).map((c) => ({ ...c, face: "rear", shape: "rj45", group: 3, groupLabel: "" }));
    }
    return { slots, dims };
  }

  function kindOf(port) {
    if (!port || !port.kind || port.kind === "rj45") return "rj45";
    if (port.kind === "sfp" || port.kind === "power") return port.kind;
    return "extra";
  }

  function oppositeSide(side) {
    return side === "front" ? "rear" : "front";
  }

  // Lage aller Ports eines Geräts. `device`: { ports: [{id, port_number, kind}], height_u, type,
  // port_count, sfp_port_count, mount_side, library_model }. `modelArg`: ein Modell, null (erzwingt das
  // Ersatzraster) oder weggelassen (dann das Modell aus device.library_model).
  //
  // Rückgabe { source: 'library' | 'fallback', modelId, widthMm, heightMm, ports: [Platz] } mit
  //   Platz = { portId, portNumber, kind, index (je Art ab 0), face ('front' | 'rear' der GERÄTE-
  //             Fläche), rackFace (welche Schrankseite diese Fläche ansieht: ein hinten eingebautes Gerät
  //             zeigt seine Front nach hinten), x, y (Mittelpunkt, 0..1, x von links, y von oben, wie
  //             man die Fläche ansieht), w, h (Größe als Anteil), row, col, group, groupLabel, shape }
  // Ports, für die das Modell keinen Platz hat (mehr Ports als im Modell), führen zum Ersatzraster
  // für das ganze Gerät — nie zu überlappenden Ports.
  // asBuilt: so, wie das Gerät gebaut ist – Netzwerkanschlüsse dort, wo sie wirklich sitzen, keine eigenen Fronten (builtPositions).
  function portPositions(device, modelArg, { asBuilt = false } = {}) {
    const m = modelArg === undefined ? findModel(device && device.library_model) : modelArg;
    const ports = [...((device && device.ports) || [])].sort((a, b) => a.port_number - b.port_number);
    const byKind = { rj45: [], sfp: [], power: [], extra: [] };
    for (const p of ports) byKind[kindOf(p)].push(p);
    const side = M.sideOf(device);

    let slots = null;
    let dims;
    let panel = null;
    let tone = null;
    let look = "";
    let source = "library";
    if (m) {
      const ms = modelSlots(m, device, asBuilt);
      if (KINDS.every((k) => byKind[k].length <= ms[k].length)) {
        slots = ms;
        panel = panelFor(m, device, asBuilt);
        dims = panel ? { widthMm: panel.front.w, heightMm: panel.front.h } : deskFace(m, device) || faceDims(m.height_u, m.width);
      }
    }
    if (!slots) {
      source = "fallback";
      const dataPorts = (device.port_count ?? byKind.rj45.length) + (device.sfp_port_count ?? byKind.sfp.length);
      const fb = fallbackSlots(
        { rj45: byKind.rj45.length, sfp: byKind.sfp.length, power: byKind.power.length, extra: byKind.extra.length },
        { heightU: device.height_u || (m && m.height_u) || 1, pdu: device.type === "other" && dataPorts === 0 }
      );
      slots = fb.slots;
      dims = fb.dims;
    }

    // Ohne Herstellerzeichnung: eigene Front nach der Art des Geräts, die Ports auf ihren Plätzen darauf.
    const generic = !asBuilt && !panel && (!(device && device.shelf_id) || (source === "library" && !!deskFace(m, device)));
    if (panel) tone = m.tone || "dark";
    else if (generic) {
      // Nur so viele Buchsen, wie das Gerät hat: ein 12er-Feld mit sechs belegten Plätzen zeigt sechs.
      const used = Object.fromEntries(KINDS.map((k) => [k, slots[k].slice(0, byKind[k].length)]));
      const own = ownFront(device, source === "library" ? m : null, used, dims, source === "library" && !!deskFace(m, device));
      if (own) ({ panel, slots, tone, look } = own);
    }

    const out = [];
    for (const kind of KINDS) {
      byKind[kind].forEach((p, index) => {
        const s = slots[kind][index];
        out.push({
          portId: p.id, portNumber: p.port_number, kind, index,
          face: s.face, rackFace: s.face === "front" ? side : oppositeSide(side),
          x: s.x, y: s.y, w: s.w, h: s.h, row: s.row, col: s.col, multi: (s.rows || 1) > 1,
          group: s.group, groupLabel: s.groupLabel, shape: s.shape,
          name: s.name || "", short: s.short || "", poe: !!s.poe, orient: s.orient || "",
        });
      });
    }
    out.sort((a, b) => a.portNumber - b.portNumber);
    return {
      source, modelId: m ? m.id : null, widthMm: dims.widthMm, heightMm: dims.heightMm, ports: out,
      panel, tone, look, generic: generic && !!panel, lage: m ? m.lage || "" : "", full: !!(panel && m && m.full && panel === m.panel),
    };
  }
  // Lage der Anschlüsse am echten Gerät: für die geschätzte Kabellänge (racks-patch-ui.js), den Raum (racks-room.js) und das Schrankblatt
  // (racks-print-ui.js). Die Schrankansicht selbst zeigt portPositions.
  const builtPositions = (device) => portPositions(device, undefined, { asBuilt: true });

  // Eigene Fronten je Aussehen, Größe und Belegung: die Ansicht fragt bei jedem Zeichnen, gebaut wird einmal.
  const ownFronts = new Map();
  function ownFront(device, m, slots, dims, desk) {
    const pdu = !m && device.type === "other" && !slots.rj45.length && !slots.sfp.length && slots.power.length > 0;
    const look = pdu ? "pdu" : F.lookFor(m, device.type);
    if (!look) return null;
    const heightU = Math.max(1, Math.round(dims.heightMm / U_MM));
    const key = [m ? m.id : "", look, desk ? `${dims.heightMm} mm` : heightU, dims.widthMm, ...KINDS.map((k) => slots[k].length)].join("|");
    if (!ownFronts.has(key)) ownFronts.set(key, { ...F.build({ look, heightU, widthMm: dims.widthMm, slots, deskHeightMm: desk ? dims.heightMm : null }), look, tone: ["pdu", "blank"].includes(look) ? "light" : "dark" });
    return ownFronts.get(key);
  }

  // Die Ports, die auf einer Schrankseite zu sehen sind (Vorder-/Rückansicht).
  function portsOnRackFace(layout, rackFace) {
    return layout.ports.filter((p) => p.rackFace === rackFace);
  }

  // Auf welcher Schrankseite liegt ein Port? Mit Modell nach dem Modell, sonst wie racks-model.js
  // portFace — für ein Gerät ohne Modell ändert sich gegenüber Stufe 1 nichts.
  function portRackFace(device, port) {
    if (device && findModel(device.library_model)) {
      const hit = portPositions(device).ports.find((p) => p.portId === port.id);
      if (hit) return hit.rackFace;
    }
    return M.portFace(device, port);
  }

  // Kurzzeichen im Port-Kästchen (2D) aus dem Kurznamen einer Herstellervorlage. Nur, was man ohne Handbuch versteht:
  // ein Buchstabe für LAN/USB/SFP/Power mit Nummer („L1“, „U2“, „S9“, „P1“) oder ein gängiges Wort („WAN“, „DSL“, „USB“).
  // Alles andere („RS23“, „F1“, „RJ11“, „NETZ“, „CRIT“ …) bleibt leer: das Kästchen zeigt dann nur die Buchse, der volle Name
  // steht im Tooltip und in der Kabelliste (Befund 2026-12-20; Datenprüfung in racks-chip-labels.test.js).
  const CHIP_WORDS = new Set(["USB", "DC", "AC", "WAN", "DSL", "LAN", "HDMI", "SFP", "LTE", "TAE", "ISDN", "SAT", "MGMT", "DMZ", "HA", "ILO", "IDRAC", "IPMI", "BMC"]);
  // Reine Portnummern („1“ … „52“, Switches und Patchfelder) gehören dazu: ohne sie zeigt ein Switch nur Buchsen ohne Nummer.
  // „X0“, „A“ und „WAN1“ stehen so auf Firewalls (Modellkatalog).
  const CHIP_PATTERN = /^(?:[ALUSPX]\d{1,2}|[A-Z]|(?:WAN|ETH|DMZ|HA)\d{1,2}|\d{1,3})$/;
  function chipLabel(short) {
    const s = String(short || "").trim();
    const up = s.toUpperCase();
    return CHIP_PATTERN.test(up) || CHIP_WORDS.has(up) ? s : "";
  }

  // Zusatz hinter dem Anschlussnamen im Tooltip („Critical Load 1 (Batterie + Überspannung)“): die Gruppe nur, wenn der Name sie
  // nicht schon selbst trägt („Batterie + Überspannung 1“ + „(Batterie + Überspannung)“ stünde doppelt da).
  function groupNote(name, groupLabel) {
    const g = String(groupLabel || "").trim();
    const n = String(name || "");
    return g && !n.toLowerCase().includes(g.toLowerCase()) ? g : "";
  }

  const api = {
    chipLabel, CHIP_WORDS, groupNote,
    MODELS, OFFERED, CATEGORIES, SHAPE_MM, VENDOR, ID_PATTERN, RACK_WIDTH_MM, HALF_WIDTH_MM, U_MM, KINDS, CORE_KINDS, EXTRA_BASE, LAGE_TEXT,
    findModel, addModels, categoryLabel, modelCounts, toTemplateFields, sizeText, searchText, searchModels, catalogMatches, vendors, categoriesUsed,
    modelIdFrom, faceDims, portPositions, builtPositions, portsOnRackFace, portRackFace,
    lageText, lageSchematic, canStandOnShelf, canMountInRack, isShelfModel, panelFor, extraPorts, coreNames,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackLibrary = api;
})(typeof window !== "undefined" ? window : globalThis);
