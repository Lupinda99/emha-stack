// Schrank-Welt: Schränke, Gerätevorlagen, Geräte, Ports, Verbindungen (Kunde → Schrank → Gerät →
// Port → Verbindung, HE 1 = oben).
//
// Eigenes Modul seit Runde 3 (Spec 2026-09-22 §5): server.js ruft am Dateiende initDb() und
// app.listen() auf und lässt sich deshalb in keinem Test laden — die Schrank-Routen waren damit
// der größte ungetestete Block der App. Hier registriert, sind sie in rack-db.test.js gegen eine
// Wegwerf-Datenbank prüfbar. Die gemeinsamen Helfer (Audit, Benutzer, Rechte, Standortauflösung,
// Anhang-Aufräumen) kommen unverändert aus server.js herein; es gibt weiterhin genau ein Audit und
// genau eine Rechteprüfung.
//
// Bewusste Änderung am Verlauf (Review Runde 1): PATCH /api/devices/:id schrieb bisher nur bei
// Name, Anleitung oder Stromquelle einen Eintrag — ein Gerät im Schrank zu VERSCHIEBEN hinterließ
// keine Spur. Jetzt wird jede tatsächliche Änderung protokolliert, Umzüge also als
// „Geändert: Position". Das ist mehr Verlauf als vorher, und genau so gewollt.
"use strict";

const QRCode = require("qrcode");
// Direkt importiert statt über deps durchgereicht — genau wie server.js selbst es hält
// (`const documentsRoutes = require("./documents-routes")`), documents-routes.js braucht nur den
// Pool, den jede Route hier ohnehin über das Modul-Closure hat.
const documentsRoutes = require("./documents-routes");
// Papierkorb für Schrank, Rack-Gerät und Verbindung (Tiefen-Audit A1, Befund 5): vorher endgültig,
// samt Anhang-DATEIEN. Jetzt wandern Zeile und Kinder nach record_trash (siehe trash.js CHILDREN).
const trash = require("./trash");
const cableLog = require("./lib/cable-log");
const overviewText = require("./lib/rmm-overview-text");
// Einbauseite, Tiefe, Leistung, Kabelzweck (Schrank- und Kabelverwaltung, Stufe 1): dieselben Regeln
// prüft die Oberfläche für ihre Vorschau — ein Modul für beide Seiten.
const rackModel = require("./public/racks-model");
// Modellbibliothek (Stufe 2): die Kennung eines Modells wird gegen die Liste geprüft, bevor sie
// gespeichert wird; Vorlagen aus der Bibliothek bekommen ihre Felder von dort.
const rackLibrary = require("./public/racks-library");
const roomRules = require("./public/racks-room");
const registerRackRoomRoutes = require("./rack-room-routes");
// Patchen und Gebäudeverkabelung (2026-12-21) → rack-patch-routes.js
const registerRackPatchRoutes = require("./rack-patch-routes");
// Gerät tauschen (2026-12-24) → rack-swap-routes.js
const registerRackSwapRoutes = require("./rack-swap-routes");
// Schrank vor Ort prüfen (2026-12-24) → rack-check-routes.js
const registerRackCheckRoutes = require("./rack-check-routes");
// Kabelnummern und Planung (2026-12-25) → rack-plan-routes.js
const registerRackPlanRoutes = require("./rack-plan-routes");
const cableNumbers = require("./lib/cable-numbers");
const rackPlan = require("./lib/rack-plan");
const { isDeadlock, busy, retrying } = require("./lib/deadlock");
// Abstand der nächsten Prüfung (2026-12-25): Prüfung des Werts und Text für den Verlauf.
const rackCheckDue = require("./lib/rack-check-due");
const checkText = require("./public/racks-check");
// Modellkatalog (2026-12-25) → rack-catalog-routes.js
const registerRackCatalogRoutes = require("./rack-catalog-routes");
// Fachböden und Tischgeräte (2026-12-20): Platz auf dem Boden (Breite, Höhe, Tiefe, keine Überlappung) —
// dieselben Regeln prüft die Oberfläche für Vorschau und Ziehen.
const rackShelf = require("./public/racks-shelf");
const rackPatch = require("./public/racks-patch");
const DEFAULT_SHELF_MODEL = "generic-fachboden-1u-600"; // dasselbe wie racks-quickadd.js SHELF_MODEL
const EXTRA_BASE = rackLibrary.EXTRA_BASE;
// Belegte Ports (Kabel ODER Dose/Strecke) – dieselbe Prüfung wie der Abgleich mit der Modellbibliothek.
const rackResync = require("./lib/rack-resync");

// Befund 9: port_count kam ungeprueft aus dem Body und wurde in einer Schleife mit EINEM INSERT
// je Port in einer offenen Transaktion umgesetzt. Ein Request mit port_count: 50000000 haette
// damit eine der zehn Poolverbindungen stundenlang belegt und Millionen Zeilen erzeugt.
// Die Zahlen sind dieselben, die der Assistenten-Validator fuer dasselbe Feld laengst benutzt —
// 512 Ports sind mehr als jeder reale Patchpanel-/Switch-Stapel in einem Schrank-Geraet hat.
const MAX_PORT_COUNT = 512;
const MAX_SFP_PORT_COUNT = 64;
function portCountError(portCount, sfpPortCount) {
  if (!Number.isInteger(portCount) || !Number.isInteger(sfpPortCount)) return "Ungültige Portanzahl.";
  if (portCount < 0 || portCount > MAX_PORT_COUNT) return `Portanzahl muss zwischen 0 und ${MAX_PORT_COUNT} liegen.`;
  if (sfpPortCount < 0 || sfpPortCount > MAX_SFP_PORT_COUNT) return `SFP-Portanzahl muss zwischen 0 und ${MAX_SFP_PORT_COUNT} liegen.`;
  return "";
}

// Die Felder, deren Änderung im Verlauf namentlich genannt wird (Spec §5.1: „Audit-Detail nennt
// geänderte Felder"). Deutsch, weil der Verlauf gelesen und nicht ausgewertet wird.
const DEVICE_FIELD_LABELS = {
  name: "Name",
  type: "Typ",
  position_u: "Position",
  height_u: "Höhe",
  port_count: "Ports",
  sfp_port_count: "SFP-Ports",
  poe: "PoE",
  know_url: "Anleitung",
  power_source: "Stromquelle",
  mount_side: "Einbauseite",
  depth_mm: "Einbautiefe",
  power_w: "Leistung",
  power_port_count: "Stromanschlüsse",
  library_model: "Bibliotheksmodell",
  shelf_id: "Fachboden",
  shelf_x_mm: "Lage auf dem Fachboden",
  width_mm: "Breite",
  height_mm: "Gerätehöhe",
  plan_note: "Geplant für",
};

const CONNECTION_FIELD_LABELS = {
  cable_no: "Nummer",
  purpose: "Zweck",
  length_cm: "Länge",
  vlan: "VLAN",
  trunk: "Trunk",
  tagged_vlans: "Getaggte VLANs",
  speed: "Geschwindigkeit",
  cable_type: "Kabeltyp",
  note: "Notiz",
  cable_color: "Kabelfarbe",
  end_name: "Gerät",
  end_room: "Raum/Ort",
};

// Gemeinsame Prüfung für VLAN-Angaben (Anlegen und Ändern einer Verbindung).
// Nur ganze Zahlen – „12abc“ ist kein VLAN 12 (Review 3, K1; gilt auch für den Patch-Modus).
function vlanFrom(raw) {
  const s = raw === "" || raw == null ? null : String(raw).trim();
  const vlan = s === null ? null : /^\d{1,4}$/.test(s) ? Number(s) : NaN;
  if (vlan !== null && (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094)) return { error: "VLAN muss eine Zahl zwischen 1 und 4094 sein" };
  return { value: vlan };
}

// Wofür oder für wann ein Gerät geplant ist („Januar“, „Umbau Lager“). Fehlt die Angabe, bleibt sie, wie sie war.
const MAX_PLAN_NOTE = 80;
function planNoteFrom(raw, before = "") {
  const value = raw === undefined ? before : rackPatch.oneLine(raw);
  return value.length > MAX_PLAN_NOTE ? { error: `„Geplant für“ darf höchstens ${MAX_PLAN_NOTE} Zeichen haben.` } : { value };
}

const planOf = ({ planned, plan_done_at, plan_done_by }) => ({ planned, plan_done_at, plan_done_by });

// Ablehnung beim Einbauen eines Geräts: HTTP-Status und deutsche Meldung.
class DeviceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = function registerRackRoutes(app, deps) {
  const {
    pool, logAudit, currentUser, isAdminReq, viaAssistant, safeUrl, parseVlanList,
    publicBaseUrl, deleteAttachmentsFor, resolveLocationId, DEVICE_TYPES,
  } = deps;

  // Zuerst: ergänzt jede Antwort der folgenden Routen um die Katalogmodelle, die darin vorkommen.
  registerRackCatalogRoutes(app);

  // Räume mit mehreren Schränken (2026-12-20) → rack-room-routes.js
  const roomRoutes = registerRackRoomRoutes(app, { pool, logAudit, currentUser, resolveLocationId });
  const patchRoutes = registerRackPatchRoutes(app, {
    pool, logAudit, currentUser, vlanFrom, parseVlanList, hasPermission: deps.hasPermission, requirePermission: deps.requirePermission,
  });
  const swapRoutes = registerRackSwapRoutes(app, {
    pool, logAudit, currentUser, requirePermission: deps.requirePermission, prepareDevice, insertDevice, DeviceError, rackCustomerContext, patchData: patchRoutes.patchData,
  });

  const checkRoutes = registerRackCheckRoutes(app, { pool, logAudit, currentUser, rackCustomerContext });
  registerRackPlanRoutes(app, { pool, logAudit, currentUser, patchData: patchRoutes.patchData });

  // --- Ports anlegen ------------------------------------------------------------------------------
  //
  // EINE Stelle für die Nummerierung, benutzt beim Anlegen eines Geräts und beim Erhöhen der
  // Portanzahl (Spec §5.1: „gleiche Logik wie beim Anlegen"): RJ45 zählt ab 1, SFP zählt hinter
  // den RJ45-Ports weiter. Ein INSERT statt einem je Port: bei 48 Ports war die Schleife 48
  // Roundtrips in einer offenen Transaktion, und genau diese Schleife machte eine grosse Zahl so
  // teuer. Leere Bereiche (bis < von) tun nichts.
  // Stromanschlüsse (kind 'power', Stufe 1) zählen hinter RJ45 und SFP weiter.
  async function createPorts(client, deviceId, { rj45From = 1, rj45To = 0, sfpFrom = 1, sfpTo = 0, powerFrom = 1, powerTo = 0 } = {}) {
    if (powerTo >= powerFrom) {
      await client.query(
        `INSERT INTO ports (device_id, port_number, kind)
         SELECT $1, n, 'power' FROM generate_series($2::int, $3::int) AS n`,
        [deviceId, powerFrom, powerTo]
      );
    }
    if (rj45To >= rj45From) {
      await client.query(
        `INSERT INTO ports (device_id, port_number, kind)
         SELECT $1, n, 'rj45' FROM generate_series($2::int, $3::int) AS n`,
        [deviceId, rj45From, rj45To]
      );
    }
    if (sfpTo >= sfpFrom) {
      await client.query(
        `INSERT INTO ports (device_id, port_number, kind)
         SELECT $1, n, 'sfp' FROM generate_series($2::int, $3::int) AS n`,
        [deviceId, sfpFrom, sfpTo]
      );
    }
  }

  // Herstellermodelle (2026-12-20): Sonderanschlüsse (DSL, TAE, USB …) als eigene Ports ab EXTRA_BASE, mit
  // dem Namen aus der Vorlage im Label. Ihre Nummern liegen über allen zählenden Ports (höchstens 512 + 64 +
  // 96), das Umnummerieren von RJ45/SFP/Strom berührt sie deshalb nie.
  async function insertExtraPorts(client, deviceId, extras) {
    if (!extras.length) return;
    await client.query(
      `INSERT INTO ports (device_id, port_number, kind, label)
       SELECT $1, $2::int + (u.o - 1)::int, u.k, u.l FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS u(k, l, o)`,
      [deviceId, EXTRA_BASE, extras.map((e) => e.kind), extras.map((e) => e.label)]
    );
  }

  // Namen der zählenden Ports („LAN 1", „WAN", „Batterie + Überspannung 3" …) ins Label: nur dort, wo das
  // Label leer ist oder noch den Namen des alten Modells trägt — eine eigene Beschriftung bleibt.
  async function relabelCorePorts(client, deviceId, oldModel, newModel, counts) {
    const oldNames = rackLibrary.coreNames(oldModel);
    const newNames = rackLibrary.coreNames(newModel);
    const nrs = [];
    const from = [];
    const to = [];
    const offsets = { rj45: 0, sfp: counts.rj45, power: counts.rj45 + counts.sfp };
    for (const kind of ["rj45", "sfp", "power"]) {
      const n = kind === "rj45" ? counts.rj45 : kind === "sfp" ? counts.sfp : counts.power;
      for (let i = 0; i < n; i++) {
        const a = oldNames[kind][i] || "";
        const b = newNames[kind][i] || "";
        if (a === b) continue;
        nrs.push(offsets[kind] + i + 1);
        from.push(a);
        to.push(b);
      }
    }
    if (!nrs.length) return;
    await client.query(
      `UPDATE ports p SET label = v.b FROM unnest($2::int[], $3::text[], $4::text[]) AS v(nr, a, b)
        WHERE p.device_id = $1 AND p.port_number = v.nr AND COALESCE(p.label, '') = v.a`,
      [deviceId, nrs, from, to]
    );
  }

  // Gleiche Sonderanschlüsse = gleiche Arten in gleicher Reihenfolge. Das Label zählt nicht: eine eigene Beschriftung
  // darf einen Modellwechsel überleben (nur Vorlagennamen des alten Modells werden umgeschrieben, siehe relabelExtraPorts).
  const sameExtras = (have, want) =>
    have.length === want.length && have.every((p, i) => p.kind === want[i].kind);

  // Bei gleichen Arten: Vorlagen-Namen des alten Modells durch die des neuen ersetzen, eigene Beschriftungen bleiben.
  async function relabelExtraPorts(client, extraPorts, oldWant, newWant) {
    const ids = [];
    const labels = [];
    extraPorts.forEach((p, i) => {
      const oldName = oldWant[i] ? oldWant[i].label : "";
      if ((p.label || "") === oldName && oldName !== newWant[i].label) {
        ids.push(p.id);
        labels.push(newWant[i].label);
      }
    });
    if (!ids.length) return;
    await client.query(
      `UPDATE ports p SET label = v.l FROM unnest($1::int[], $2::text[]) AS v(id, l) WHERE p.id = v.id`, [ids, labels]
    );
  }

  // Platz eines Tischgeräts unter der Schranksperre prüfen (frischer Schnappschuss von Boden und Nachbarn).
  // Rückgabe { problem } oder { shelf, x } mit der endgültigen Lage (fehlt sie, erster freier Platz).
  async function lockedDeskPlacement(client, rackId, cand) {
    const { rows: rk } = await client.query(`SELECT depth_mm FROM racks WHERE id = $1 FOR UPDATE`, [rackId]);
    if (rk.length === 0) return { problem: "Schrank nicht gefunden" };
    const { rows: sh } = await client.query(`SELECT * FROM devices WHERE id = $1 AND rack_id = $2`, [cand.shelf_id, rackId]);
    if (sh.length === 0) return { problem: "Fachboden nicht gefunden" };
    const { rows: others } = await client.query(
      `SELECT id, name, shelf_x_mm, width_mm, height_mm, depth_mm, library_model FROM devices WHERE shelf_id = $1 AND id <> COALESCE($2::int, 0)`,
      [cand.shelf_id, cand.id || null]
    );
    let x = cand.shelf_x_mm;
    // Ohne Maße gibt es keinen freien Platz zu suchen — die Prüfung nennt, was fehlt.
    if ((x === null || x === undefined) && !rackShelf.deskDims(cand).w) x = 0;
    if (x === null || x === undefined) {
      x = rackShelf.nextFreeX(sh[0], others, rackShelf.deskDims(cand).w, { rackDepthMm: rk[0].depth_mm });
      if (x === null) return { problem: `Auf dem Fachboden „${sh[0].name}“ ist kein Platz mehr für „${cand.name}“.` };
    }
    const problem = rackShelf.placementProblem({ ...cand, shelf_x_mm: x }, sh[0], others, rk[0].depth_mm);
    return problem ? { problem } : { shelf: sh[0], x };
  }

  // Die EINE Gestalt, in der ein verknüpftes Inventargerät die Schrank-Welt verlässt — von
  // GET /api/racks/:id und von PATCH /api/devices/:id/inventory. Bewusst eine feste Feldliste
  // statt {...row}: `general_devices` trägt unter anderem `passwort`, und ein neues Feld dort darf
  // hier nie von selbst mit herausfallen.
  function inventoryShape(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      ip_adresse: row.ip_adresse,
      mac_adresse: row.mac_adresse,
      os: row.os,
      location_name: row.location_name,
    };
  }

  // Platzkonflikt im Schrank nach den Regeln aus racks-model.js (Stufe 1): dieselbe HE ist nur
  // erlaubt, wenn ein Gerät vorn und eines hinten sitzt und beide (soweit bekannt) hintereinander
  // in die Schranktiefe passen. Rückgabe: Meldung oder "".
  // `db`: ein Client in einer offenen Transaktion sieht auch dort eben angelegte Geräte (Kunden-Starter).
  async function slotConflictMessage(rackId, rackDepthMm, cand, db = pool) {
    const { rows } = await db.query(
      `SELECT id, name, position_u, height_u, mount_side, depth_mm FROM devices
        WHERE rack_id = $1::int AND id <> COALESCE($2::int, 0) AND shelf_id IS NULL
          AND position_u < ($3::int + $4::int) AND $3::int < position_u + height_u`,
      [rackId, cand.id || null, cand.position_u, cand.height_u]
    );
    const conflict = rackModel.slotConflict(cand, rows, rackDepthMm);
    return conflict ? rackModel.conflictMessage(conflict, cand, rackDepthMm) : "";
  }

  // Wettlauf zweier Einbauten auf dieselbe HE (Review 2026-12-19): die Prüfung oben läuft vor der
  // Transaktion. In der Transaktion wird deshalb der Schrank gesperrt (FOR UPDATE, eigene Anweisung)
  // und danach — mit frischem Schnappschuss — noch einmal geprüft. Ein zweiter Einbau wartet auf die
  // Sperre und sieht dann das eben eingebaute Gerät. Rückgabe: Meldung oder "".
  async function lockedSlotConflict(client, rackId, cand) {
    const { rows } = await client.query(`SELECT depth_mm FROM racks WHERE id = $1 FOR UPDATE`, [rackId]);
    if (rows.length === 0) return "Schrank nicht gefunden";
    const tooDeep = rackModel.depthProblem(cand, rows[0].depth_mm);
    if (tooDeep) return tooDeep;
    return slotConflictMessage(rackId, rows[0].depth_mm, cand, client);
  }

  // Ablehnender Schritt vor dem Speichern einer neuen Schranktiefe: nennt ALLE eingebauten Geräte, die bei dieser Tiefe
  // zu tief wären oder mit ihrem Gegenüber (vorn/hinten auf derselben HE) nicht mehr hintereinander passen.
  // Rückgabe: deutsche Meldung oder "".
  async function depthChangeProblem(db, rackId, depthMm) {
    const { rows } = await db.query(
      `SELECT id, name, position_u, height_u, mount_side, depth_mm FROM devices WHERE rack_id = $1 AND shelf_id IS NULL ORDER BY position_u, id`,
      [rackId]
    );
    const problems = rackModel.rackDepthProblems(rows, depthMm);
    if (!problems.length) return "";
    return `Die Tiefe ${depthMm} mm passt nicht zu den eingebauten Geräten: ${problems.join(" ")} Bitte zuerst die Geräte anpassen oder eine größere Tiefe wählen.`;
  }

  // Für den Kunden-Starter (lib/starter-commit.js): legt nur Geräte vorn an, ohne Tiefe.
  async function overlaps(rackId, positionU, heightU, excludeDeviceId, db = pool) {
    return !!(await slotConflictMessage(rackId, null, { id: excludeDeviceId, position_u: positionU, height_u: heightU, mount_side: "front" }, db));
  }

  async function rackCustomerContext(rackId) {
    const { rows } = await pool.query(
      `SELECT r.height_u, r.depth_mm, r.customer_id, r.name AS rack_name, c.name AS customer_name FROM racks r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`,
      [rackId]
    );
    return rows[0] || null;
  }

  // Schrankliste eines Kunden — von GET /api/customers/:id benutzt. `used_u` (Spec §5.4) zählt belegte
  // Höheneinheiten, nicht Geräte: ein 4-HE-Server belegt vier. Eine HE zählt einmal, auch wenn vorn UND hinten
  // etwas steckt — dieselbe Funktion (racks-model.js usedUnits) wie Schrank- und Raumansicht (Live-Prüfung 12-21:
  // die Liste zeigte 13/42 statt 11/42, weil sie die Höhen summierte).
  async function racksForCustomer(customerId) {
    const { rows } = await pool.query(
      `SELECT r.id, r.name, r.height_u, r.depth_mm, r.created_at, r.location_id, r.room_id, r.room_row, r.room_pos,
              count(d.id) FILTER (WHERE NOT d.planned)::int AS device_count, count(d.id) FILTER (WHERE d.planned)::int AS planned_count,
              COALESCE(json_agg(json_build_object('position_u', d.position_u, 'height_u', d.height_u, 'type', d.type, 'side', d.mount_side, 'planned', d.planned))
                FILTER (WHERE d.shelf_id IS NULL), '[]'::json) AS spans
         FROM racks r LEFT JOIN devices d ON d.rack_id = r.id
        WHERE r.customer_id = $1 GROUP BY r.id ORDER BY r.name`,
      [customerId]
    );
    // slots: Lage, Höhe, Typ und Seite je Einbau – das kleine Bild des Schranks in der Liste (public/app-itdoku-tabs.js rackMiniHtml).
    return rows.map(({ spans, ...r }) => ({
      ...r, used_u: rackModel.usedUnits(spans || []),
      slots: (spans || []).map((s) => ({ u: s.position_u, h: s.height_u, type: s.type, side: s.side, ...(s.planned ? { planned: true } : {}) })),
    }));
  }

  // --- Racks --------------------------------------------------------------------------------------

  app.post("/api/customers/:id/racks", retrying(async (req, res) => {
    const name = (req.body.name || "").trim();
    const heightU = parseInt(req.body.height_u, 10);
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    if (!Number.isInteger(heightU) || heightU <= 0) return res.status(400).json({ error: "Ungültige HE-Höhe" });
    const depth = rackModel.rackDepthFrom(req.body, null);
    if (depth.error) return res.status(400).json({ error: depth.error });
    const customerRes = await pool.query(`SELECT name FROM customers WHERE id = $1`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

    // A rack always belongs to exactly one Standort. If the caller didn't pick one: auto-use it when
    // there's only one (the common single-site case shouldn't force a dialog), auto-create a
    // "Hauptstandort" when the customer has none yet, otherwise make the frontend ask.
    // Raum (2026-12-20): „Neuer Schrank in diesem Raum“ — Ziel vorab prüfen (ablehnend), der Schrank übernimmt den
    // Standort des Raums und kommt ans Ende der gewählten Reihe.
    let target = null;
    if (req.body.room_id !== undefined && req.body.room_id !== null && req.body.room_id !== "") {
      const placed = roomRules.placementFrom({ room_id: req.body.room_id, row: req.body.room_row, pos: req.body.room_pos });
      if (placed.error) return res.status(400).json({ error: placed.error });
      const roomRes = await pool.query(`SELECT location_id, row_names FROM rack_rooms WHERE id = $1 AND customer_id = $2`, [placed.value.room_id, req.params.id]);
      if (!roomRes.rows.length) return res.status(404).json({ error: "Raum nicht gefunden" });
      if (placed.value.row > roomRes.rows[0].row_names.length) return res.status(400).json({ error: "Ungültige Reihe." });
      target = { ...placed.value, location_id: roomRes.rows[0].location_id };
    }
    const locationId = target && target.location_id ? target.location_id : await resolveLocationId(req.params.id, req.body.location_id);
    if (!locationId) return res.status(400).json({ error: "Bitte einen Standort auswählen." });

    let rack;
    let placement = null;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO racks (customer_id, name, height_u, location_id, depth_mm) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, height_u, depth_mm, created_at, location_id`,
        [req.params.id, name, heightU, locationId, depth.value]
      );
      rack = rows[0];
      if (target) placement = await roomRoutes.moveRackTx(client, rack.id, target);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof roomRoutes.RoomError) return res.status(err.status).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }
    if (placement) Object.assign(rack, { room_id: placement.after.room.id, room_row: placement.after.row, room_pos: placement.after.pos });
    await logAudit(pool, {
      customerId: req.params.id,
      customerName: customerRes.rows[0].name,
      entityType: "rack",
      entityName: rack.name,
      action: "created",
      detail: placement ? `Aufstellung: ${roomRoutes.placeText(placement.after)}` : "",
      actor: currentUser(req),
    });
    res.status(201).json({ rack });
  }));

  // Shared by the rack-detail route and the "Alles exportieren" PDF bundle in server.js — same
  // rack+devices+ports+connections shape either way, only the caller differs in what it does with it.
  async function getRackFullData(rackId) {
    const rackRes = await pool.query(
      `SELECT r.id, r.name, r.height_u, r.depth_mm, r.customer_id, r.location_id, r.room_id, r.room_row, r.room_pos, r.check_months,
              c.name AS customer_name
       FROM racks r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`,
      [rackId]
    );
    if (rackRes.rows.length === 0) return null;

    const devicesRes = await pool.query(
      `SELECT id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source,
              mount_side, depth_mm, power_w, power_port_count, library_model, shelf_id, shelf_x_mm, width_mm, height_mm,
              planned, plan_note, plan_done_at, plan_done_by
         FROM devices WHERE rack_id = $1 ORDER BY position_u, mount_side, shelf_x_mm NULLS FIRST`,
      [rackId]
    );
    const deviceIds = devicesRes.rows.map((d) => d.id);
    let ports = [];
    let inventory = [];
    if (deviceIds.length > 0) {
      const portsRes = await pool.query(
        `SELECT id, device_id, port_number, kind, label, mark, mark_note FROM ports WHERE device_id = ANY($1) ORDER BY device_id, kind, port_number`,
        [deviceIds]
      );
      ports = portsRes.rows;
      // Spec §5.5: das Inventar kennt die Verknüpfung (general_devices.linked_device_id, TEXT),
      // der Schrank bisher nicht — hier wird sie in die Gegenrichtung sichtbar. Bewusst OHNE die
      // Passwortspalte: diese Antwort geht an jeden, der den Schrank sehen darf.
      //
      // ORDER BY g.id: die Spalte ist ein Textfeld ohne Eindeutigkeitsbedingung, Altbestand kann
      // also zwei Inventargeräte auf dasselbe Schrank-Gerät zeigen lassen. Dann gewinnt hier
      // immer dasselbe (das ältere) statt eines zufälligen — PATCH /api/devices/:id/inventory
      // hält die Verknüpfung für alles, was ab jetzt darüber läuft, ohnehin eindeutig.
      const invRes = await pool.query(
        `SELECT g.id, g.name, g.ip_adresse, g.mac_adresse, g.os, COALESCE(l.name, '') AS location_name,
                g.linked_device_id
           FROM general_devices g LEFT JOIN locations l ON l.id = g.location_id
          WHERE g.customer_id = $1 AND g.linked_device_id <> '' AND g.linked_device_id = ANY($2::text[])
          ORDER BY g.id`,
        [rackRes.rows[0].customer_id, deviceIds.map(String)]
      );
      inventory = invRes.rows;
    }
    const devices = devicesRes.rows.map((d) => {
      const inv = inventory.find((g) => g.linked_device_id === String(d.id));
      return {
        ...d,
        ports: ports.filter((p) => p.device_id === d.id),
        inventory: inventoryShape(inv),
      };
    });

    const connectionsRes = await pool.query(
      `SELECT conn.id, conn.port_a_id, conn.port_b_id, conn.vlan, conn.cable_type, conn.speed, conn.note, conn.created_by, conn.created_at,
              conn.trunk, conn.tagged_vlans, conn.purpose, conn.length_cm, conn.cable_color, conn.cable_no, conn.planned, conn.plan_done_at, conn.plan_done_by,
              ${cableLog.END_COLUMNS("conn")}
       FROM connections conn ${cableLog.END_JOIN("conn")}
       WHERE conn.port_a_id IN (SELECT id FROM ports WHERE device_id = ANY($1))
          OR conn.port_b_id IN (SELECT id FROM ports WHERE device_id = ANY($1))`,
      [deviceIds.length > 0 ? deviceIds : [0]]
    );

    // Wann zuletzt vor Ort geprüft (rack-check-routes.js) – steht auch auf dem PDF des Schranks.
    const checked = await pool.query(
      `SELECT finished_at, finished_by FROM rack_checks WHERE rack_id = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1`, [rackId]
    );
    return { rack: rackRes.rows[0], devices, connections: connectionsRes.rows, checkedAt: checked.rows[0] ? checked.rows[0].finished_at : null };
  }

  app.get("/api/racks/:id", async (req, res) => {
    const data = await getRackFullData(req.params.id);
    if (!data) return res.status(404).json({ error: "Schrank nicht gefunden" });
    // Raum (2026-12-20): Brotkrumen Kunde › Raum › Schrank und Nachbarschränke links/rechts.
    data.room = data.rack.room_id != null ? await roomRoutes.rackRoomContext(req.params.id) : null;
    // Vorbereitete und kürzlich ausgeführte Tausche (Umsteckliste, zurücknehmen).
    data.swaps = await swapRoutes.swapsForRack(data.rack.id);
    // Laufende und letzte Prüfung vor Ort.
    data.check = await checkRoutes.checkSummary(data.rack.id);
    res.json(data);
  });

  app.patch("/api/racks/:id", async (req, res) => {
    const name = (req.body.name || "").trim();
    const heightU = parseInt(req.body.height_u, 10);
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    if (!Number.isInteger(heightU) || heightU <= 0) return res.status(400).json({ error: "Ungültige HE-Höhe" });
    const before = await pool.query(
      `SELECT r.name, r.customer_id, r.location_id, r.depth_mm, r.check_months, c.name AS customer_name,
              (SELECT max(position_u + height_u - 1) FROM devices WHERE rack_id = r.id) AS max_bottom
       FROM racks r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`,
      [req.params.id]
    );
    if (before.rows.length === 0) return res.status(404).json({ error: "Schrank nicht gefunden" });
    if (before.rows[0].max_bottom && heightU < before.rows[0].max_bottom) {
      return res.status(400).json({ error: "Neue Höhe ist kleiner als die Position des untersten Geräts" });
    }
    // Tiefe (Stufe 1): fehlt sie im Rumpf, bleibt sie. Wird sie kleiner, darf kein Gerät tiefer als
    // der Schrank werden und kein Paar vorn/hinten mehr ineinanderragen. Die Prüfung ist ein eigener,
    // ablehnender Schritt (siehe depthChangeProblem) und läuft unten unter der Schranksperre.
    const depth = rackModel.rackDepthFrom(req.body, before.rows[0].depth_mm);
    if (depth.error) return res.status(400).json({ error: depth.error });
    // Abstand der Prüfung vor Ort (Migration 202612251800): fehlt das Feld im Rumpf, bleibt der Wert; leer = keine Erinnerung.
    let checkMonths = before.rows[0].check_months;
    if (req.body.check_months !== undefined) {
      const months = rackCheckDue.parseMonths(req.body.check_months);
      if (months.error) return res.status(400).json({ error: months.error });
      checkMonths = months.value;
    }
    let locationId = before.rows[0].location_id;
    if (req.body.location_id !== undefined) {
      const wanted = parseInt(req.body.location_id, 10) || null;
      if (wanted) {
        const check = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [wanted, before.rows[0].customer_id]);
        if (check.rows.length === 0) return res.status(400).json({ error: "Ungültiger Standort." });
      }
      locationId = wanted;
    }
    // Schrank sperren (wie beim Einbau eines Geräts), Tiefe gegen die eingebauten Geräte prüfen, dann speichern:
    // ein gleichzeitiger Einbau sieht entweder die alte Tiefe vor dem Speichern oder die neue danach.
    let rack;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query(`SELECT depth_mm FROM racks WHERE id = $1 FOR UPDATE`, [req.params.id]);
      if (locked.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Schrank nicht gefunden" });
      }
      // Ein Schrank im Raum steht am Standort des Raums: einen anderen Standort lehnt der Server ab.
      if (locationId !== before.rows[0].location_id) {
        const inRoom = await client.query(
          `SELECT rr.name, rr.location_id FROM racks r JOIN rack_rooms rr ON rr.id = r.room_id WHERE r.id = $1`, [req.params.id]
        );
        if (inRoom.rows.length && inRoom.rows[0].location_id != null && inRoom.rows[0].location_id !== locationId) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: `Der Schrank steht im Raum „${inRoom.rows[0].name}“ und damit an dessen Standort. Erst aus dem Raum nehmen oder den Standort des Raums ändern.` });
        }
      }
      if (depth.value && depth.value !== locked.rows[0].depth_mm) {
        const problem = await depthChangeProblem(client, req.params.id, depth.value);
        if (problem) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: problem });
        }
      }
      const { rows } = await client.query(
        `UPDATE racks SET name = $1, height_u = $2, location_id = $3, depth_mm = $4, check_months = $6 WHERE id = $5
         RETURNING id, name, height_u, depth_mm, customer_id, location_id, check_months`,
        [name, heightU, locationId, depth.value, req.params.id, checkMonths]
      );
      await client.query("COMMIT");
      rack = rows[0];
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("rack update error", err);
      return res.status(500).json({ error: "Schrank konnte nicht gespeichert werden" });
    } finally {
      client.release();
    }
    const detailParts = [];
    if (before.rows[0].name !== name) detailParts.push(`Umbenannt von "${before.rows[0].name}"`);
    if ((before.rows[0].depth_mm || null) !== (depth.value || null)) detailParts.push(`Tiefe: ${depth.value ? depth.value + " mm" : "ohne Angabe"}`);
    if ((before.rows[0].check_months || null) !== (checkMonths || null)) detailParts.push(`Prüfung vor Ort: ${checkText.intervalText(checkMonths)}`);
    await logAudit(pool, {
      customerId: rack.customer_id,
      customerName: before.rows[0].customer_name,
      entityType: "rack",
      entityName: rack.name,
      action: "updated",
      detail: detailParts.join(" · "),
      actor: currentUser(req),
    });
    res.json({ rack });
  });

  // Admin-only: a rack delete cascades to every device/port/connection in it at the DB level and
  // physically deletes their attachments from disk — just as irreversible and just as catastrophic
  // as the customer-level delete, so it gets the same restriction (device delete stays open to
  // any staff member — losing one device is easy to redo by hand, losing a whole documented cabinet
  // is not).
  app.delete("/api/racks/:id", retrying(async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins können einen Schrank löschen." });
    const existing = await pool.query(
      `SELECT r.name, r.customer_id, c.name AS customer_name FROM racks r JOIN customers c ON c.id = r.customer_id WHERE r.id = $1`,
      [req.params.id]
    );
    if (existing.rows.length === 0) return res.status(204).end();
    // Geräte, Ports und Verbindungen gehen per CASCADE mit, ihre Anhang-Zeilen, Kanten und
    // Dokument-Links (kein Fremdschlüssel) räumt trash.moveToTrash ab — alles landet im Payload,
    // die Anhang-DATEIEN bleiben bis zum Ablauf der 30 Tage liegen.
    const payload = await trash.moveToTrashTx(pool, {
      table: "racks", id: req.params.id, customerId: existing.rows[0].customer_id, actor: currentUser(req),
    });
    const counts = trash.childCounts("racks", payload && payload.children);
    await logAudit(pool, {
      customerId: existing.rows[0].customer_id,
      customerName: existing.rows[0].customer_name,
      entityType: "rack",
      entityName: existing.rows[0].name,
      action: "deleted",
      detail: `In den Papierkorb verschoben (${counts.devices || 0} Geräte, ${counts.connections || 0} Verbindungen)`,
      actor: currentUser(req),
    });
    res.status(204).end();
  }));

  app.get("/api/racks/:id/qrcode.svg", async (req, res) => {
    const rackRes = await pool.query(`SELECT id FROM racks WHERE id = $1`, [req.params.id]);
    if (rackRes.rows.length === 0) return res.status(404).end();
    const url = `${publicBaseUrl(req)}/#/schrank/${req.params.id}`;
    const svg = await QRCode.toString(url, { type: "svg", margin: 1, width: 176, color: { dark: "#171b20", light: "#ffffff" } });
    res.type("image/svg+xml").send(svg);
  });

  // Device asset labels: the QR links to the device's rack view (there's no standalone per-device
  // page — devices are shown inside their rack's elevation) so scanning a printed label on the
  // physical hardware lands you where you'd actually look it up.
  app.get("/api/devices/:id/label", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.name, d.type, r.id AS rack_id, r.name AS rack_name, c.name AS customer_name
       FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id
       WHERE d.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const d = rows[0];
    const url = `${publicBaseUrl(req)}/#/schrank/${d.rack_id}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 160 });
    res.json({ title: d.name, subtitle: `${d.customer_name} · ${d.rack_name}`, qr });
  });

  // --- Device templates ---------------------------------------------------------------------------

  app.get("/api/device-templates", async (req, res) => {
    const { rows } = await pool.query(`SELECT * FROM device_templates ORDER BY name`);
    res.json({ templates: rows });
  });

  app.post("/api/device-templates", async (req, res) => {
    // Vorlage aus der Bibliothek (Stufe 2): `library_model` füllt alles aus, was der Rumpf nicht selbst
    // nennt (Name, Typ, Höhe, Portanzahlen, PoE, Tiefe, Leistung). Ein ausdrücklich gesendeter Wert gewinnt.
    const libraryModel = rackLibrary.modelIdFrom(req.body);
    if (libraryModel.error) return res.status(400).json({ error: libraryModel.error });
    const fromLibrary = libraryModel.value ? rackLibrary.toTemplateFields(rackLibrary.findModel(libraryModel.value)) : {};
    const body = { ...fromLibrary, ...Object.fromEntries(Object.entries(req.body || {}).filter(([, v]) => v !== undefined && v !== null && v !== "")) };
    const name = (body.name || "").trim();
    const type = body.type;
    const heightU = parseInt(body.height_u, 10) || 1;
    const portCount = parseInt(body.port_count, 10) || 0;
    const sfpPortCount = parseInt(body.sfp_port_count, 10) || 0;
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    if (!DEVICE_TYPES.includes(type)) return res.status(400).json({ error: "Ungültiger Typ" });
    // Eine Vorlage ist der Bauplan fuer spaetere Geraete — dieselbe Grenze wie dort, sonst waere
    // sie ueber den Umweg Vorlage umgehbar.
    const tplPortError = portCountError(portCount, sfpPortCount);
    if (tplPortError) return res.status(400).json({ error: tplPortError });
    // Tiefe, Leistung, Stromanschlüsse (Stufe 1) — die Einbauseite gehört zum Einbau, nicht zur Vorlage.
    const extras = rackModel.deviceExtrasFrom({ ...body, mount_side: "front" });
    if (extras.error) return res.status(400).json({ error: extras.error });
    const { rows } = await pool.query(
      `INSERT INTO device_templates (name, type, height_u, port_count, sfp_port_count, poe, depth_mm, power_w, power_port_count, library_model)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [name, type, heightU, portCount, sfpPortCount, !!body.poe, extras.depth_mm, extras.power_w, extras.power_port_count, libraryModel.value]
    );
    res.status(201).json({ template: rows[0] });
  });

  app.delete("/api/device-templates/:id", async (req, res) => {
    await pool.query(`DELETE FROM device_templates WHERE id = $1`, [req.params.id]);
    res.status(204).end();
  });

  // Quellen für das Schnell-Hinzufügen (Stufe 1): alle Gerätevorlagen und die Inventargeräte des
  // Kunden, die noch in keinem Schrank stecken. Bewusst schlank (kein Passwort, keine Zugangsdaten)
  // und an den Schrank gebunden, damit der Kundenkreis-Riegel den Kunden aus dem Pfad kennt.
  app.get("/api/racks/:id/quick-add", async (req, res) => {
    const rackRes = await pool.query(`SELECT customer_id FROM racks WHERE id = $1`, [req.params.id]);
    if (rackRes.rows.length === 0) return res.status(404).json({ error: "Schrank nicht gefunden" });
    const customerId = rackRes.rows[0].customer_id;
    const [templates, inventory] = await Promise.all([
      pool.query(
        `SELECT id, name, type, height_u, port_count, sfp_port_count, poe, depth_mm, power_w, power_port_count, library_model
           FROM device_templates ORDER BY name`
      ),
      pool.query(
        `SELECT g.id, g.name, g.geraetetyp, g.ip_adresse
           FROM general_devices g
          WHERE g.customer_id = $1
            AND NOT EXISTS (SELECT 1 FROM devices d WHERE g.linked_device_id <> '' AND d.id::text = g.linked_device_id)
          ORDER BY lower(g.name), g.id
          LIMIT 1000`,
        [customerId]
      ),
    ]);
    res.json({ templates: templates.rows, inventory: inventory.rows });
  });

  // --- Devices ------------------------------------------------------------------------------------

  // Ein Gerät einbauen in zwei Schritten, die auch „Gerät tauschen“ (rack-swap-routes.js) benutzt: prepareDevice prüft die Angaben
  // ablehnend, bevor etwas geschrieben wird; insertDevice prüft den Platz unter der Schranksperre noch einmal und legt an.
  // `replaceId`: dieses Gerät macht gerade Platz und zählt beim Prüfen nicht mit. Beide werfen DeviceError.
  async function prepareDevice(body, rackId, rackCtx, { replaceId = null } = {}) {
    const reject = (status, message) => {
      throw new DeviceError(status, message);
    };
    const rackHeight = rackCtx.height_u;
    const name = (body.name || "").trim();
    const type = body.type;
    let positionU = parseInt(body.position_u, 10);
    let heightU = parseInt(body.height_u, 10) || 1;
    const portCount = parseInt(body.port_count, 10) || 0;
    const sfpPortCount = parseInt(body.sfp_port_count, 10) || 0;

    if (!name) reject(400, "Name fehlt");
    if (!DEVICE_TYPES.includes(type)) reject(400, "Ungültiger Typ");
    const portError = portCountError(portCount, sfpPortCount);
    if (portError) reject(400, portError);
    const extras = rackModel.deviceExtrasFrom(body);
    if (extras.error) reject(400, extras.error);
    const planNote = planNoteFrom(body.plan_note);
    if (planNote.error) reject(400, planNote.error);
    const libraryModel = rackLibrary.modelIdFrom(body);
    if (libraryModel.error) reject(400, libraryModel.error);
    const model = rackLibrary.findModel(libraryModel.value);
    // Tischgerät auf einem Fachboden (2026-12-20): Lage und Maße statt HE. Der Boden muss im selben Schrank
    // stehen und ein Fachboden sein; HE und Einbauseite übernimmt das Gerät vom Boden.
    // „Neuer Boden + Gerät“ in EINER Transaktion: `new_shelf` { name, position_u, height_u, mount_side } legt den Boden
    // erst unter der Schranksperre an, unmittelbar vor dem Gerät. Scheitert das Gerät, gibt es keinen leeren Boden.
    const wantsNewShelf = !!body.new_shelf && typeof body.new_shelf === "object" && !body.shelf_id;
    const desk = rackShelf.deskFieldsFrom(wantsNewShelf ? { ...body, shelf_id: 1 } : body);
    if (desk.error) reject(400, desk.error);
    let newShelf = null;
    if (wantsNewShelf) {
      desk.shelf_id = null;
      const nsb = body.new_shelf;
      const nsExtras = rackModel.deviceExtrasFrom({ mount_side: nsb.mount_side });
      if (nsExtras.error) reject(400, nsExtras.error);
      const nsModel = rackLibrary.modelIdFrom({ library_model: nsb.library_model || DEFAULT_SHELF_MODEL });
      if (nsModel.error) reject(400, nsModel.error);
      if (!rackLibrary.isShelfModel(rackLibrary.findModel(nsModel.value))) reject(400, "Der neue Boden braucht ein Fachboden-Modell.");
      newShelf = {
        name: String(nsb.name || "Fachboden").trim() || "Fachboden", type: "other",
        position_u: parseInt(nsb.position_u, 10), height_u: parseInt(nsb.height_u, 10) || 1,
        mount_side: nsExtras.mount_side, depth_mm: nsExtras.depth_mm, power_w: nsExtras.power_w, library_model: nsModel.value,
      };
      if (!Number.isInteger(newShelf.position_u) || newShelf.position_u <= 0 || newShelf.height_u <= 0) reject(400, "Ungültige Position oder Höhe des neuen Fachbodens");
      if (newShelf.position_u + newShelf.height_u - 1 > rackHeight) reject(400, "Der neue Fachboden passt nicht mehr in den Schrank");
    }
    let shelfRow = null;
    if (desk.shelf_id || newShelf) {
      if (rackLibrary.isShelfModel(model)) reject(400, "Ein Fachboden steht nicht auf einem Fachboden.");
      if (model && !rackLibrary.canStandOnShelf(model)) {
        reject(400, `„${model.name}“ ist ein 19-Zoll-Gerät und wird in den Schrank eingebaut, nicht auf einen Fachboden gestellt.`);
      }
      if (newShelf) {
        shelfRow = { id: null, rack_id: Number(rackId), ...newShelf };
      } else {
        const { rows: sh } = await pool.query(`SELECT * FROM devices WHERE id = $1 AND rack_id = $2`, [desk.shelf_id, rackId]);
        if (sh.length === 0) reject(404, "Fachboden nicht gefunden");
        if (!rackShelf.isShelf(sh[0])) reject(400, "Das gewählte Gerät ist kein Fachboden.");
        shelfRow = sh[0];
      }
      positionU = shelfRow.position_u;
      heightU = 1;
      extras.mount_side = shelfRow.mount_side;
    } else if (model && !rackLibrary.canMountInRack(model)) {
      reject(400, `„${model.name}“ ist ein Tischgerät – bitte auf einen Fachboden stellen.`);
    }
    if (!Number.isInteger(positionU) || positionU <= 0) reject(400, "Ungültige Position");
    // Audit 2026-09-23: "|| 1" fängt nur 0/NaN ab — eine negative Höhe lief bis ins INSERT durch.
    if (!Number.isInteger(heightU) || heightU <= 0) reject(400, "Ungültige Höhe");
    if (positionU + heightU - 1 > rackHeight) reject(400, "Gerät passt nicht mehr in den Schrank");
    const cand = { id: replaceId, name, position_u: positionU, height_u: heightU, mount_side: extras.mount_side, depth_mm: extras.depth_mm };
    const deskCand = shelfRow
      ? { id: replaceId, name, shelf_id: shelfRow.id, shelf_x_mm: desk.shelf_x_mm, width_mm: desk.width_mm, height_mm: desk.height_mm, depth_mm: extras.depth_mm, library_model: libraryModel.value }
      : null;
    if (newShelf) {
      // Vorprüfung ohne Schreiben: Platz des neuen Bodens im Schrank und das Gerät auf einem leeren Boden dieser Höhe.
      const conflict = await slotConflictMessage(rackId, rackCtx.depth_mm, { id: replaceId, name: newShelf.name, position_u: newShelf.position_u, height_u: newShelf.height_u, mount_side: newShelf.mount_side, depth_mm: newShelf.depth_mm });
      if (conflict) reject(409, conflict);
      const problem = rackShelf.placementProblem({ ...deskCand, shelf_x_mm: desk.shelf_x_mm === null ? 0 : desk.shelf_x_mm }, shelfRow, [], rackCtx.depth_mm);
      if (problem) reject(409, problem);
    } else if (!shelfRow) {
      const tooDeep = rackModel.depthProblem({ name, depth_mm: extras.depth_mm }, rackCtx.depth_mm);
      if (tooDeep) reject(400, tooDeep);
      const conflict = await slotConflictMessage(rackId, rackCtx.depth_mm, cand);
      if (conflict) reject(409, conflict);
    } else if (desk.shelf_x_mm !== null) {
      const { rows: others } = await pool.query(
        `SELECT id, name, shelf_x_mm, width_mm, height_mm, depth_mm, library_model FROM devices WHERE shelf_id = $1 AND id <> COALESCE($2::int, 0)`, [shelfRow.id, replaceId]
      );
      const problem = rackShelf.placementProblem(deskCand, shelfRow, others, rackCtx.depth_mm);
      if (problem) reject(409, problem);
    }

    // Schnell-Hinzufügen aus dem Inventar (Stufe 1): das neue Schrankgerät wird in derselben
    // Transaktion mit dem Inventargerät verknüpft. Nur ein noch nicht eingebautes Gerät desselben
    // Kunden — ein fremdes oder unbekanntes ist schlicht „nicht gefunden".
    let inventoryId = null;
    if (body.general_device_id !== undefined && body.general_device_id !== null && body.general_device_id !== "") {
      inventoryId = parseInt(body.general_device_id, 10);
      if (!Number.isInteger(inventoryId) || inventoryId <= 0) reject(400, "Ungültiges Inventargerät");
      const { rows: inv } = await pool.query(
        `SELECT g.id, g.linked_device_id,
                EXISTS (SELECT 1 FROM devices d WHERE g.linked_device_id <> '' AND d.id::text = g.linked_device_id) AS mounted
           FROM general_devices g WHERE g.id = $1 AND g.customer_id = $2`,
        [inventoryId, rackCtx.customer_id]
      );
      if (inv.length === 0) reject(404, "Inventargerät nicht gefunden");
      if (inv[0].mounted) reject(409, "Dieses Inventargerät ist schon in einem Schrank eingebaut.");
    }
    return {
      rackId, rackCtx, name, type, positionU, heightU, portCount, sfpPortCount, extras, desk, libraryModel, model, newShelf, shelfRow, cand, deskCand, inventoryId,
      planned: body.planned === true, planNote: planNote.value,
      poe: !!body.poe, knowUrl: safeUrl(body.know_url), powerSource: (body.power_source || "").trim(),
    };
  }

  // In der Transaktion von `client`. Rückgabe { device, shelf } – shelf nur, wenn ein neuer Fachboden dazukam.
  async function insertDevice(client, prep) {
    const { rackId, rackCtx, name, type, heightU, portCount, sfpPortCount, extras, desk, libraryModel, model, newShelf, cand, deskCand, inventoryId } = prep;
    let { positionU, planned } = prep;
    let shelf = null;
    if (newShelf) {
      // Der neue Boden entsteht erst hier, unter der Schranksperre und in derselben Transaktion wie das Gerät.
      const lateShelf = await lockedSlotConflict(client, rackId, { ...newShelf, id: cand.id });
      if (lateShelf) throw new DeviceError(409, lateShelf);
      const shelfRes = await client.query(
        `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source,
                              mount_side, depth_mm, power_w, power_port_count, library_model, planned, plan_note)
         VALUES ($1, $2, 'other', $3, $4, 0, 0, false, '', '', $5, $6, $7, 0, $8, $9, $10) RETURNING *`,
        [rackId, newShelf.name, newShelf.position_u, newShelf.height_u, newShelf.mount_side, newShelf.depth_mm, newShelf.power_w, newShelf.library_model, planned, planned ? prep.planNote : ""]
      );
      shelf = shelfRes.rows[0];
      deskCand.shelf_id = shelf.id;
    }
    if (deskCand) {
      // Unter der Schranksperre: Boden und Nachbarn frisch lesen, Platz prüfen (fehlt die Lage: erster freier).
      const placed = await lockedDeskPlacement(client, rackId, deskCand);
      if (placed.problem) throw new DeviceError(409, placed.problem);
      deskCand.shelf_x_mm = placed.x;
      // HE und Seite vom frisch gelesenen Boden (er kann seit der Vorprüfung verschoben worden sein).
      positionU = placed.shelf.position_u;
      extras.mount_side = placed.shelf.mount_side;
      planned = planned || placed.shelf.planned === true; // was auf einem geplanten Boden stehen soll, ist selbst nur geplant
    } else {
      const lateConflict = await lockedSlotConflict(client, rackId, cand);
      if (lateConflict) throw new DeviceError(409, lateConflict);
    }
    if (inventoryId) {
      // Dasselbe für das Inventargerät: Zeile sperren, dann mit frischem Schnappschuss prüfen,
      // ob es inzwischen ein anderer Einbau verknüpft hat.
      await client.query(`SELECT id FROM general_devices WHERE id = $1 FOR UPDATE`, [inventoryId]);
      const { rows: lateInv } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM devices d WHERE g.linked_device_id <> '' AND d.id::text = g.linked_device_id) AS mounted
           FROM general_devices g WHERE g.id = $1 AND g.customer_id = $2`,
        [inventoryId, rackCtx.customer_id]
      );
      if (lateInv.length === 0 || lateInv[0].mounted) throw new DeviceError(409, "Dieses Inventargerät ist schon in einem Schrank eingebaut.");
    }
    const deviceRes = await client.query(
      `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source,
                            mount_side, depth_mm, power_w, power_port_count, library_model, shelf_id, shelf_x_mm, width_mm, height_mm, planned, plan_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING *`,
      [rackId, name, type, positionU, heightU, portCount, sfpPortCount, prep.poe, prep.knowUrl, prep.powerSource,
        extras.mount_side, extras.depth_mm, extras.power_w, extras.power_port_count, libraryModel.value,
        deskCand ? deskCand.shelf_id : null, deskCand ? deskCand.shelf_x_mm : null, desk.width_mm, desk.height_mm, planned, planned ? prep.planNote : ""]
    );
    const device = deviceRes.rows[0];
    await createPorts(client, device.id, {
      rj45From: 1, rj45To: portCount,
      sfpFrom: portCount + 1, sfpTo: portCount + sfpPortCount,
      powerFrom: portCount + sfpPortCount + 1, powerTo: portCount + sfpPortCount + extras.power_port_count,
    });
    // Herstellermodell: Sonderanschlüsse anlegen, Namen der Ports übernehmen.
    if (model) {
      await insertExtraPorts(client, device.id, rackLibrary.extraPorts(model));
      await relabelCorePorts(client, device.id, null, model, { rj45: portCount, sfp: sfpPortCount, power: extras.power_port_count });
    }
    if (inventoryId) {
      await client.query(`UPDATE general_devices SET linked_device_id = $1 WHERE id = $2`, [String(device.id), inventoryId]);
    }
    return { device, shelf };
  }
  const devicePlaceText = (device, shelfRow) => (shelfRow ? rackShelf.placeText(device, shelfRow) : `${rackModel.SIDE_LABELS[device.mount_side]}, HE ${device.position_u}`);

  app.post("/api/racks/:id/devices", retrying(async (req, res) => {
    const rackCtx = await rackCustomerContext(req.params.id);
    if (!rackCtx) return res.status(404).json({ error: "Schrank nicht gefunden" });
    let prep;
    try {
      prep = await prepareDevice(req.body, req.params.id, rackCtx);
    } catch (err) {
      if (err instanceof DeviceError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    let created;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      created = await insertDevice(client, prep);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof DeviceError) return res.status(err.status).json({ error: err.message });
      if (isDeadlock(err)) throw err;
      console.error("device create error", err);
      return res.status(500).json({ error: "Gerät konnte nicht angelegt werden" });
    } finally {
      client.release();
    }
    const { device, shelf } = created;
    const log = (entityName, detail) => logAudit(pool, {
      customerId: rackCtx.customer_id, customerName: rackCtx.customer_name, entityType: "device", entityName, action: device.planned ? "planned" : "created",
      detail: viaAssistant(req, detail), actor: currentUser(req),
    });
    if (shelf) await log(shelf.name, cableLog.inRack(rackCtx.rack_name, `${rackModel.SIDE_LABELS[shelf.mount_side]}, HE ${shelf.position_u} · Fachboden mit dem ersten Gerät angelegt`));
    await log(device.name, [devicePlaceText(device, prep.shelfRow), device.plan_note, prep.inventoryId ? "aus dem Inventar" : "", cableLog.inRack(rackCtx.rack_name)].filter(Boolean).join(" · "));
    res.status(201).json(shelf ? { device, shelf } : { device });
  }));

  // Spec §5.1: bis Runde 3 waren nur Name, Position, Anleitung und Stromquelle änderbar — Typ,
  // Höhe und Portanzahl bedeuteten „Gerät löschen und neu anlegen", und damit waren Beschriftungen
  // und Verbindungen weg. Jetzt änderbar, aber jede Prüfung ist ein eigener, ablehnender Schritt
  // VOR dem ersten Schreibvorgang: erst Typ/Höhe/Position/Portgrenzen, dann die Überlappung, dann
  // die wegfallenden Ports — geschrieben wird erst, wenn nichts mehr dagegen spricht.
  app.patch("/api/devices/:id", retrying(async (req, res) => {
    const deviceRes = await pool.query(`SELECT *, xmin::text AS row_version FROM devices WHERE id = $1`, [req.params.id]);
    if (deviceRes.rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
    const device = deviceRes.rows[0];

    const name = req.body.name !== undefined ? String(req.body.name).trim() : device.name;
    const type = req.body.type !== undefined ? req.body.type : device.type;
    let positionU = req.body.position_u !== undefined ? parseInt(req.body.position_u, 10) : device.position_u;
    let heightU = req.body.height_u !== undefined ? parseInt(req.body.height_u, 10) : device.height_u;
    let portCount = req.body.port_count !== undefined ? parseInt(req.body.port_count, 10) : device.port_count;
    let sfpPortCount = req.body.sfp_port_count !== undefined ? parseInt(req.body.sfp_port_count, 10) : device.sfp_port_count;
    const poe = req.body.poe !== undefined ? !!req.body.poe : device.poe;
    const knowUrl = req.body.know_url !== undefined ? safeUrl(req.body.know_url) : device.know_url;
    const powerSource = req.body.power_source !== undefined ? String(req.body.power_source).trim() : device.power_source;

    if (!name) return res.status(400).json({ error: "Name fehlt" });
    if (!DEVICE_TYPES.includes(type)) return res.status(400).json({ error: "Ungültiger Typ" });
    if (!Number.isInteger(heightU) || heightU <= 0) return res.status(400).json({ error: "Ungültige Höhe" });
    const portError = portCountError(portCount, sfpPortCount);
    if (portError) return res.status(400).json({ error: portError });

    const extras = rackModel.deviceExtrasFrom(req.body, device);
    if (extras.error) return res.status(400).json({ error: extras.error });
    // Nur geplant (lib/rack-plan.js): fehlt das Feld, bleibt es; „eingebaut“ und „wieder geplant“ ziehen Kabel und Fachboden mit.
    const plan = { planned: typeof req.body.planned === "boolean" ? req.body.planned : device.planned, ...planNoteFrom(req.body.plan_note, device.plan_note) };
    if (plan.error) return res.status(400).json({ error: plan.error });
    let powerPortCount = extras.power_port_count;
    // Fehlt das Feld, bleibt das Modell; leer löst es (dann Ersatzraster).
    const libraryModel = rackLibrary.modelIdFrom(req.body, device.library_model);
    if (libraryModel.error) return res.status(400).json({ error: libraryModel.error });
    const oldModel = rackLibrary.findModel(device.library_model);
    const newModel = rackLibrary.findModel(libraryModel.value);
    // Modellwechsel auf ein Modell mit weniger Anschlüssen (Patchfeld 24 → „Patchfeld 12“): bleibt die Portzahl wie sie war
    // (der Dialog schickt sie unverändert mit), passt das Gerät zum Modell — die überzähligen Anschlüsse fallen weg. Sind sie
    // belegt (Kabel, Dose, Strecke), lehnt die Prüfung unten mit 409 ab und nennt sie. Wer die Zahl selbst ändert, behält sie.
    if (newModel && libraryModel.value !== device.library_model) {
      const mc = rackLibrary.modelCounts(newModel);
      if (portCount === device.port_count && mc.port_count < portCount) portCount = mc.port_count;
      if (sfpPortCount === device.sfp_port_count && mc.sfp_port_count < sfpPortCount) sfpPortCount = mc.sfp_port_count;
      // Strom nur, wo das Modell Stromanschlüsse zeichnet — ein Modell ohne Angabe lässt die Zahl am Gerät stehen.
      if (powerPortCount === (device.power_port_count || 0) && mc.power_port_count > 0 && mc.power_port_count < powerPortCount) powerPortCount = mc.power_port_count;
      const reduced = portCountError(portCount, sfpPortCount);
      if (reduced) return res.status(400).json({ error: reduced });
    }
    // Modell eines anderen Gerätetyps (Switch → Patchfeld): nur mit ausdrücklicher Bestätigung (Rückfrage im Dialog),
    // sonst zeichnet die Ansicht still ein Patchfeld, wo ein Switch eingetragen ist (Nachzug 2026-12-20).
    if (newModel && libraryModel.value !== device.library_model && newModel.type !== type && req.body.confirm_type_mismatch !== true) {
      return res.status(409).json({
        error: `Das Modell „${newModel.name}“ gehört zu einem anderen Gerätetyp als „${name}“. Bitte bestätigen oder ein passendes Modell wählen.`,
        code: "type_mismatch",
      });
    }

    // Fachboden/Tischgerät (2026-12-20): ein Tischgerät zieht mit HE und Seite seines Bodens; ein Boden, auf
    // dem Geräte stehen, bleibt ein Boden und darf nicht selbst auf einen Boden.
    const desk = rackShelf.deskFieldsFrom(req.body, device);
    if (desk.error) return res.status(400).json({ error: desk.error });
    const { rows: onShelf } = await pool.query(`SELECT id, name, height_mm, library_model FROM devices WHERE shelf_id = $1`, [device.id]);
    let shelfRow = null;
    if (desk.shelf_id) {
      if (desk.shelf_id === device.id) return res.status(400).json({ error: "Ein Gerät kann nicht auf sich selbst stehen." });
      if (onShelf.length || rackLibrary.isShelfModel(newModel)) return res.status(400).json({ error: "Ein Fachboden steht nicht auf einem Fachboden." });
      if (newModel && !rackLibrary.canStandOnShelf(newModel)) {
        return res.status(400).json({ error: `„${newModel.name}“ ist ein 19-Zoll-Gerät und wird in den Schrank eingebaut, nicht auf einen Fachboden gestellt.` });
      }
      const { rows: sh } = await pool.query(`SELECT * FROM devices WHERE id = $1 AND rack_id = $2`, [desk.shelf_id, device.rack_id]);
      if (sh.length === 0) return res.status(404).json({ error: "Fachboden nicht gefunden" });
      if (!rackShelf.isShelf(sh[0])) return res.status(400).json({ error: "Das gewählte Gerät ist kein Fachboden." });
      shelfRow = sh[0];
      positionU = shelfRow.position_u;
      heightU = 1;
      extras.mount_side = shelfRow.mount_side;
      // Neuer Boden ohne Lage: erster freier Platz (unter der Sperre unten)
      if (desk.shelf_id !== device.shelf_id && req.body.shelf_x_mm === undefined) desk.shelf_x_mm = null;
    } else {
      if (newModel && !rackLibrary.canMountInRack(newModel)) {
        return res.status(400).json({ error: `„${newModel.name}“ ist ein Tischgerät – bitte auf einen Fachboden stellen.` });
      }
      if (onShelf.length && !rackLibrary.isShelfModel(newModel)) {
        return res.status(409).json({ error: `Auf „${device.name}“ stehen ${onShelf.length} Geräte – erst umstellen, dann ist es kein Fachboden mehr.` });
      }
      // Kam das Gerät vom Boden in den Schrank zurück, braucht es eine echte HE.
      if (device.shelf_id && req.body.position_u === undefined) return res.status(400).json({ error: "Bitte die Höheneinheit für den Einbau angeben." });
    }

    const rackCtx = await rackCustomerContext(device.rack_id);
    if (!Number.isInteger(positionU) || positionU <= 0) return res.status(400).json({ error: "Ungültige Position" });
    if (!Number.isInteger(heightU) || heightU <= 0) return res.status(400).json({ error: "Ungültige Höhe" });
    if (positionU + heightU - 1 > rackCtx.height_u) {
      return res.status(400).json({ error: "Gerät passt nicht mehr in den Schrank" });
    }
    if (!shelfRow) {
      const tooDeep = rackModel.depthProblem({ name, depth_mm: extras.depth_mm }, rackCtx.depth_mm);
      if (tooDeep) return res.status(400).json({ error: tooDeep });
      const conflict = await slotConflictMessage(device.rack_id, rackCtx.depth_mm, {
        id: device.id, name, position_u: positionU, height_u: heightU, mount_side: extras.mount_side, depth_mm: extras.depth_mm,
      });
      if (conflict) return res.status(409).json({ error: conflict });
    }

    // Wegfallende Ports: die obersten Nummern je Art. Ist einer davon verkabelt, wird nichts
    // geändert — die Verbindung ist die Dokumentation, die hier auf dem Spiel steht, und ein
    // stilles Löschen wäre genau der Datenverlust, den diese Route verhindern soll.
    // Arten: 'rj45', 'power' (Stromanschluss, Stufe 1), alles andere zählt wie bisher als SFP.
    const existingPorts = (await pool.query(
      `SELECT id, port_number, kind, label, mark, mark_note FROM ports WHERE device_id = $1 ORDER BY port_number`, [device.id]
    )).rows;
    // Sonderanschlüsse (Nummern ab EXTRA_BASE) gehören zum Modell, nicht zu den Portanzahlen.
    const counted = existingPorts.filter((p) => p.port_number < EXTRA_BASE);
    const extraPorts = existingPorts.filter((p) => p.port_number >= EXTRA_BASE);
    const rj45 = counted.filter((p) => p.kind === "rj45");
    const power = counted.filter((p) => p.kind === "power");
    const sfp = counted.filter((p) => p.kind !== "rj45" && p.kind !== "power");
    // Wechselt das Modell, wechseln seine Sonderanschlüsse mit — verkabelte werden nie still entfernt.
    const wantExtras = libraryModel.value !== device.library_model ? rackLibrary.extraPorts(newModel) : null;
    const extrasChange = wantExtras && !sameExtras(extraPorts, wantExtras);
    const dropped = [...rj45.slice(portCount), ...sfp.slice(sfpPortCount), ...power.slice(powerPortCount), ...(extrasChange ? extraPorts : [])];
    if (dropped.length > 0) {
      // Belegt = Kabel (connections) oder hinten aufgelegte Dose/Strecke (patch_outlets, beide Enden). Ohne die
      // Dosen-Prüfung nahm ON DELETE CASCADE die Dose beim Verringern still und endgültig mit (Befund 2026-12-21).
      const busy = await rackResync.referencedPortIds(pool, dropped.map((p) => p.id));
      const belegt = dropped.filter((p) => busy.has(p.id)).sort((a, b) => a.port_number - b.port_number);
      if (belegt.length > 0) {
        const nrs = belegt.map((r) => r.port_number);
        // Mit Gegenstelle: „An FON 1 hängt noch ein Kabel zu „RC100“ (LAN 1)“ — Namen wie am Gerät (Modell), nicht Nummern.
        const { rows: ends } = await pool.query(
          `SELECT p.id, ${cableLog.END_COLUMNS("c")}, pd.name AS peer_device, pp.port_number AS peer_number, pp.kind AS peer_kind, pd.library_model AS peer_model, pp.label AS peer_label,
                  (SELECT COUNT(*)::int FROM ports px WHERE px.device_id = pp.device_id AND px.kind = pp.kind AND px.port_number <= pp.port_number) AS peer_ordinal
             FROM ports p
             JOIN connections c ON c.port_a_id = p.id OR c.port_b_id = p.id ${cableLog.END_JOIN("c")}
             LEFT JOIN ports pp ON pp.id = CASE WHEN c.port_a_id = p.id THEN c.port_b_id ELSE c.port_a_id END
             LEFT JOIN devices pd ON pd.id = pp.device_id
            WHERE p.id = ANY($1)
            ORDER BY p.port_number`,
          [dropped.map((p) => p.id)]
        );
        const self = { library_model: device.library_model, ports: existingPorts };
        // Wie überall: Anschlussname (portDisplay), dazu die Beschriftung, wenn sie etwas anderes sagt („Port 2 „NAS““).
        const withLabel = (text, label) => (label && label !== text ? `${text} „${label}“` : text);
        const parts = ends.map((e) => {
          const own = existingPorts.find((x) => x.id === e.id);
          const name = withLabel(rackModel.portDisplay(own, self), own && own.label);
          if (!e.peer_device) return { own: name, peer: `„${rackPatch.outsideText(e)}“` };
          const peer = rackModel.peerPortText(e.peer_kind, e.peer_number, e.peer_ordinal, e.peer_model);
          return { own: name, peer: `„${e.peer_device}“ (${withLabel(peer, e.peer_label)})` };
        });
        const modelChange = libraryModel.value !== device.library_model;
        const head = modelChange ? "Modell kann nicht gewechselt werden" : "Anschlüsse lassen sich nicht verringern";
        const sentences = [];
        if (parts.length) {
          sentences.push(parts.length === 1
            ? `An ${parts[0].own} hängt noch ein Kabel zu ${parts[0].peer}. Kabel erst trennen.`
            : `An ${parts.map((x) => `${x.own} (zu ${x.peer})`).join(", ")} hängen noch Kabel. Kabel erst trennen.`);
        }
        for (const o of await rackResync.outletsOnPorts(pool, belegt.map((p) => p.id))) {
          const own = existingPorts.find((x) => x.id === o.id);
          sentences.push(`An ${withLabel(rackModel.portDisplay(own, self), own && own.label)} von „${device.name}“ ist ${rackResync.outletText(o)} aufgelegt – erst abnehmen.`);
        }
        return res.status(409).json({ error: `${head}: ${sentences.join(" ")}`, ports: nrs });
      }
      // Reserviert heißt: für etwas gedacht, das noch kommt. Auch das fällt nicht still weg.
      const held = dropped.filter((p) => p.mark === "reserviert");
      if (held.length) {
        const self = { library_model: device.library_model, ports: existingPorts };
        const names = held.slice(0, 4).map((p) => `${rackModel.portDisplay(p, self)}${p.mark_note ? ` (${p.mark_note})` : ""}`);
        return res.status(409).json({ error: `${names.join(", ")}${held.length > 4 ? ` … (${held.length})` : ""} ${held.length === 1 ? "ist" : "sind"} reserviert und ${held.length === 1 ? "fiele" : "fielen"} weg. Bitte erst die Reservierung aufheben.`, ports: held.map((p) => p.port_number) });
      }
    }

    const keptRj45 = Math.min(rj45.length, portCount);
    const keptSfp = Math.min(sfp.length, sfpPortCount);
    const keptPower = Math.min(power.length, powerPortCount);

    const client = await pool.connect();
    let updated;
    let planLog = [];
    try {
      await client.query("BEGIN");
      if (shelfRow) {
        const placed = await lockedDeskPlacement(client, device.rack_id, {
          id: device.id, name, shelf_id: shelfRow.id, shelf_x_mm: desk.shelf_x_mm, width_mm: desk.width_mm, height_mm: desk.height_mm,
          depth_mm: extras.depth_mm, library_model: libraryModel.value,
        });
        if (placed.problem) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: placed.problem });
        }
        desk.shelf_x_mm = placed.x;
        positionU = placed.shelf.position_u;
        extras.mount_side = placed.shelf.mount_side;
      } else {
        const lateConflict = await lockedSlotConflict(client, device.rack_id, {
          id: device.id, name, position_u: positionU, height_u: heightU, mount_side: extras.mount_side, depth_mm: extras.depth_mm,
        });
        if (lateConflict) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: lateConflict });
        }
        // Ein Boden mit Geräten wird geändert (Höhe, Tiefe, Modell): passen die Geräte darauf weiterhin? Jede Änderung
        // wird hier abgelehnt, sonst wäre das Gerät später nicht mehr bearbeitbar (die Platzprüfung läuft bei jedem PATCH).
        if (onShelf.length || rackLibrary.isShelfModel(oldModel)) {
          const { rows: still } = await client.query(`SELECT * FROM devices WHERE shelf_id = $1`, [device.id]);
          const newShelf = { ...device, height_u: heightU, depth_mm: extras.depth_mm, library_model: libraryModel.value };
          if (heightU < device.height_u) {
            const clear = rackShelf.shelfGeometry(newShelf).clearMm;
            const tooHigh = still.filter((d) => (rackShelf.deskDims(d).h || 0) > clear);
            if (tooHigh.length) {
              await client.query("ROLLBACK");
              return res.status(409).json({ error: `Bei ${heightU} HE bleiben ${clear} mm Freiraum – zu wenig für ${tooHigh.map((d) => `„${d.name}“`).join(", ")}.` });
            }
          }
          for (const d of still) {
            const problem = rackShelf.placementProblem(d, newShelf, still, rackCtx.depth_mm);
            if (problem) {
              await client.query("ROLLBACK");
              return res.status(409).json({ error: `Die Änderung am Fachboden passt nicht zu den Geräten darauf: ${problem}` });
            }
          }
        }
      }
      await rackPlan.lock(client, { deviceIds: [device.id, shelfRow && shelfRow.id].filter(Boolean) });
      // Was nicht im Rumpf steht, kommt aus der Zeile von oben. Hat sie inzwischen jemand geändert (umbenannt, umgestellt, abgehakt), gälte
      // sonst wieder der alte Stand: von vorn.
      const { rows: now } = await client.query(`SELECT xmin::text AS row_version FROM devices WHERE id = $1`, [device.id]);
      if (now.length && now[0].row_version !== device.row_version) throw busy();
      const { rows } = await client.query(
        `UPDATE devices SET name = $1, type = $2, position_u = $3, height_u = $4, port_count = $5,
                            sfp_port_count = $6, poe = $7, know_url = $8, power_source = $9,
                            mount_side = $10, depth_mm = $11, power_w = $12, power_port_count = $13,
                            library_model = $14, shelf_id = $15, shelf_x_mm = $16, width_mm = $17, height_mm = $18, plan_note = $20
          WHERE id = $19 RETURNING *`,
        [name, type, positionU, heightU, portCount, sfpPortCount, poe, knowUrl, powerSource,
          extras.mount_side, extras.depth_mm, extras.power_w, powerPortCount, libraryModel.value,
          shelfRow ? shelfRow.id : null, shelfRow ? desk.shelf_x_mm : null, desk.width_mm, desk.height_mm, device.id, plan.value]
      );
      updated = rows[0];
      if (!updated) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Gerät nicht gefunden" });
      }
      // Ein Boden zieht seine Tischgeräte mit (HE und Seite).
      if (onShelf.length && (updated.position_u !== device.position_u || updated.mount_side !== device.mount_side)) {
        await client.query(`UPDATE devices SET position_u = $1, mount_side = $2 WHERE shelf_id = $3`, [updated.position_u, updated.mount_side, device.id]);
      }

      if (dropped.length > 0) {
        // Die Prüfung oben lief vor der Transaktion. Entstünde in der Zwischenzeit eine Verbindung
        // an einem der wegfallenden Ports, nähme ON DELETE CASCADE sie stillschweigend mit — hier
        // löscht deshalb nur, was nachweislich unverkabelt ist, und eine abweichende Zeilenzahl
        // rollt die ganze Änderung zurück statt Dokumentation zu verlieren.
        const del = await client.query(
          `DELETE FROM ports WHERE id = ANY($1)
             AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = ports.id OR c.port_b_id = ports.id)
             AND NOT EXISTS (SELECT 1 FROM patch_outlets o WHERE o.port_id = ports.id OR o.peer_port_id = ports.id)`,
          [dropped.map((p) => p.id)]
        );
        if (del.rowCount !== dropped.length) {
          const conflict = new Error("Ein wegfallender Port wurde zwischenzeitlich verkabelt oder mit einer Dose belegt.");
          conflict.portConflict = true;
          throw conflict;
        }
      }
      // Umnummeriert wird nur, wenn sich eine der beiden Portanzahlen wirklich geändert hat. Jeder
      // andere PATCH (Umbenennen, Position, PoE, Know-Link …) schrieb bisher jede SFP-Zeile des
      // Geräts zweimal um und vergab am Ende exakt dieselben Nummern — Schreiblast auf genau den
      // Zeilen, an denen Verbindungen und Beschriftungen hängen, ohne jede Wirkung.
      const portCountsChanged = portCount !== device.port_count || sfpPortCount !== device.sfp_port_count
        || powerPortCount !== (device.power_port_count || 0);
      if (portCountsChanged && sfp.length + power.length > 0) {
        // SFP zählt hinter RJ45 weiter — ändert sich die RJ45-Anzahl, müssen die bleibenden
        // SFP-Ports umnummeriert werden. Zwischenschritt ins Negative, weil UNIQUE(device_id,
        // port_number) sofort und zeilenweise prüft: ohne ihn kollidierte 25 → 49 mit einem noch
        // nicht verschobenen Nachbarn. Verbindungen und Beschriftungen hängen an der Port-Kennung
        // und überleben das Umnummerieren unverändert.
        await client.query(`UPDATE ports SET port_number = -port_number WHERE device_id = $1 AND kind <> 'rj45' AND port_number < $2`, [device.id, EXTRA_BASE]);
        if (keptSfp > 0) {
          // Muss zum Negativ-Schritt gehören: ohne ihn stünden die Nummern negativ in der Tabelle.
          await client.query(
            `UPDATE ports p SET port_number = $2::int + o.rn
               FROM (SELECT id, row_number() OVER (ORDER BY port_number DESC) AS rn
                       FROM ports WHERE device_id = $1 AND kind <> 'rj45' AND kind <> 'power' AND port_number < 0) o
              WHERE p.id = o.id`,
            [device.id, portCount]
          );
        }
        // Stromanschlüsse zählen hinter RJ45 und SFP weiter — derselbe Schritt eine Stufe dahinter.
        if (keptPower > 0) {
          await client.query(
            `UPDATE ports p SET port_number = $2::int + o.rn
               FROM (SELECT id, row_number() OVER (ORDER BY port_number DESC) AS rn
                       FROM ports WHERE device_id = $1 AND kind = 'power' AND port_number < 0) o
              WHERE p.id = o.id`,
            [device.id, portCount + sfpPortCount]
          );
        }
      }
      // Die createPorts-Aufrufe bleiben ungeschützt: bei unveränderten Anzahlen ist
      // generate_series() leer (von > bis), sie kosten also nichts — füllen aber eine Lücke auf,
      // falls einem Gerät einmal Port-Zeilen fehlen.
      await createPorts(client, device.id, { rj45From: keptRj45 + 1, rj45To: portCount });
      await createPorts(client, device.id, {
        sfpFrom: portCount + keptSfp + 1, sfpTo: portCount + sfpPortCount,
      });
      await createPorts(client, device.id, {
        powerFrom: portCount + sfpPortCount + keptPower + 1, powerTo: portCount + sfpPortCount + powerPortCount,
      });
      if (extrasChange) await insertExtraPorts(client, device.id, wantExtras);
      else if (wantExtras) await relabelExtraPorts(client, extraPorts, rackLibrary.extraPorts(oldModel), wantExtras);
      if (libraryModel.value !== device.library_model) {
        await relabelCorePorts(client, device.id, oldModel, newModel, { rj45: portCount, sfp: sfpPortCount, power: powerPortCount });
      }
      if (plan.planned !== device.planned) {
        const changed = plan.planned ? await rackPlan.markPlanned(client, { deviceIds: [device.id] }) : await rackPlan.markDone(client, { deviceIds: [device.id], actor: currentUser(req) });
        planLog = await rackPlan.logEntries(client, changed, !plan.planned);
        Object.assign(updated, planOf(changed.devices.find((d) => d.id === device.id) || updated));
      }
      // Auf einen geplanten Boden gestellt (oder von ihm herunter): das Gerät richtet sich danach.
      if ((updated.shelf_id || null) !== (device.shelf_id || null)) {
        const [moved] = await rackPlan.followShelf(client, [device.id], { moved: true });
        if (moved && moved.planned !== updated.planned) planLog.push(...(await rackPlan.logEntries(client, { devices: [moved], cables: [] }, !moved.planned)));
        if (moved) Object.assign(updated, planOf(moved));
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.portConflict) return res.status(409).json({ error: err.message, ports: [] });
      if (isDeadlock(err)) throw err;
      console.error("device update error", err);
      return res.status(500).json({ error: "Gerät konnte nicht geändert werden" });
    } finally {
      client.release();
    }

    const changed = Object.keys(DEVICE_FIELD_LABELS).filter((f) => String(device[f]) !== String(updated[f]));
    if (changed.length > 0) {
      const parts = [];
      if (device.name !== name) parts.push(`Umbenannt von "${device.name}"`);
      parts.push(`Geändert: ${changed.map((f) => DEVICE_FIELD_LABELS[f]).join(", ")}`);
      await logAudit(pool, {
        customerId: rackCtx.customer_id,
        customerName: rackCtx.customer_name,
        entityType: "device",
        entityName: name,
        action: "updated",
        detail: viaAssistant(req, cableLog.inRack(rackCtx.rack_name, parts.join(" · "))),
        actor: currentUser(req),
      });
    }
    for (const entry of planLog) await logAudit(pool, { customerId: rackCtx.customer_id, customerName: rackCtx.customer_name, actor: currentUser(req), ...entry });
    res.json({ device: updated });
  }));

  app.delete("/api/devices/:id", retrying(async (req, res) => {
    const deviceRes = await pool.query(`SELECT * FROM devices WHERE id = $1`, [req.params.id]);
    if (deviceRes.rows.length === 0) return res.status(204).end();
    const device = deviceRes.rows[0];
    const rackCtx = await rackCustomerContext(device.rack_id);
    if (!rackCtx) return res.status(404).json({ error: "Schrank nicht gefunden" });
    const rackName = await pool.query(`SELECT name FROM racks WHERE id = $1`, [device.rack_id]).then((r) => (r.rows[0] ? r.rows[0].name : ""));
    // Fachboden mit Geräten darauf (2026-12-20): nur nach Rückfrage (?samt_geraeten=1). Dann wandert jedes
    // Tischgerät einzeln in den Papierkorb (dort einzeln wiederherstellbar, nach dem Boden), danach der Boden.
    // Alles oder nichts in EINER Transaktion; die Geräte auf dem Boden werden erst unter der Schranksperre gelesen,
    // damit kein zwischenzeitlich abgestelltes Gerät das Löschen am Fremdschlüssel scheitern lässt.
    const displayOf = (d) => (rackName ? `${d.name} (${rackName})` : d.name);
    let onShelf = [];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM racks WHERE id = $1 FOR UPDATE`, [device.rack_id]);
      onShelf = (await client.query(`SELECT id, name FROM devices WHERE shelf_id = $1 ORDER BY shelf_x_mm, id`, [device.id])).rows;
      if (onShelf.length && req.query.samt_geraeten !== "1") {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: `Auf dem Fachboden „${device.name}“ stehen ${onShelf.length} Geräte (${onShelf.map((d) => d.name).join(", ")}). Erst umstellen oder samt Geräten in den Papierkorb legen.`,
          devices: onShelf.length,
        });
      }
      await rackPlan.lock(client, { deviceIds: [device.id] }); // alle auf einmal, sonst Gerät für Gerät und damit quer zu anderen
      for (const d of onShelf) {
        await trash.moveToTrash(client, {
          table: "devices", id: d.id, customerId: rackCtx.customer_id, actor: currentUser(req),
          displayName: `${d.name} (auf Fachboden ${device.name}${rackName ? ", " + rackName : ""})`,
        });
      }
      // Papierkorb statt endgültig (Tiefen-Audit A1, Befund 5): Ports, Verbindungen, Anhänge, Kanten
      // und Dokument-Links des Geräts wandern mit, Anhang-Dateien bleiben bis zum Ablauf liegen.
      await trash.moveToTrash(client, {
        table: "devices", id: device.id, customerId: rackCtx.customer_id, actor: currentUser(req), displayName: displayOf(device),
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    for (const d of onShelf) {
      await logAudit(pool, {
        customerId: rackCtx.customer_id,
        customerName: rackCtx.customer_name,
        entityType: "device",
        entityName: d.name,
        action: "deleted",
        detail: cableLog.inRack(rackCtx.rack_name, `Mit dem Fachboden „${device.name}“`),
        actor: currentUser(req),
      });
    }
    await logAudit(pool, {
      customerId: rackCtx.customer_id,
      customerName: rackCtx.customer_name,
      entityType: "device",
      entityName: device.name,
      action: "deleted",
      detail: cableLog.inRack(rackCtx.rack_name),
      actor: currentUser(req),
    });
    res.status(204).end();
  }));

  // Ein Schrankgerät mit allem, was die Geräteakte zeigt (Paket T, 2026-09-24). Analog zu
  // GET /api/general-devices/:id/detail, aber schlanker: Schrankgeräte haben kein Passwortfeld
  // und keine RMM-Anbindung, deshalb keine Rechteprüfung wie dort. Die Inventar-Verknüpfung
  // (general_devices.linked_device_id, siehe PATCH …/inventory unten) wird hier in Gegenrichtung
  // mitgeliefert — die Geräteakte des Schrankgeräts zeigt darüber automatisch den general_devices-
  // Datensatz und leitet client-seitig auf dessen Akte (`g<id>`) um, wenn eine Verknüpfung besteht.
  app.get("/api/devices/:id/detail", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.*, r.id AS rack_id, r.name AS rack_name, r.height_u AS rack_height_u,
              r.customer_id, c.name AS customer_name
         FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id
        WHERE d.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
    const device = rows[0];
    const [portsRes, invRes, auditRes, documents] = await Promise.all([
      pool.query(`SELECT id, port_number, kind, label FROM ports WHERE device_id = $1 ORDER BY kind, port_number`, [device.id]),
      // ORDER BY g.id: siehe getRackFullData oben — dieselbe Begründung (Textspalte ohne
      // Eindeutigkeitsbedingung, immer derselbe Treffer bei Altbestand mit Dubletten).
      pool.query(
        `SELECT g.id, g.name, g.ip_adresse, g.mac_adresse, g.os, COALESCE(l.name, '') AS location_name
           FROM general_devices g LEFT JOIN locations l ON l.id = g.location_id
          WHERE g.customer_id = $1 AND g.linked_device_id = $2 ORDER BY g.id LIMIT 1`,
        [device.customer_id, String(device.id)]
      ),
      // Verlauf des Geräts und seiner Kabel („<Gerät> Port 7 ↔ …“, lib/cable-log.js). Kabel nur mit dem Schrank dieses Geräts: Patchfelder
      // heißen gern in jedem Schrank gleich.
      pool.query(
        `SELECT id, entity_type, entity_name, action, detail, result, actor, created_at FROM audit_log
          WHERE customer_id = $1 AND ((entity_type = 'device' AND entity_name = $2)
             OR (entity_type = 'connection' AND strpos(detail, $3) > 0 AND (strpos(entity_name, $2 || ' ') = 1 OR strpos(entity_name, '↔ ' || $2 || ' ') > 0)))
          ORDER BY created_at DESC LIMIT 60`,
        [device.customer_id, device.name, device.rack_name]
      ),
      documentsRoutes.documentsFor(pool, "device", device.id),
    ]);
    res.json({
      device,
      ports: portsRes.rows,
      linkedGeneralDevice: inventoryShape(invRes.rows[0]),
      audit: auditRes.rows.map((r) => { const a = overviewText.auditActivity(r); return { ...r, title: a.title, text_detail: a.detail, sub: a.sub }; }),
      documents,
    });
  });

  // Inventar-Verknüpfung vom Schrank aus setzen (Spec §5.5, Review Runde 1).
  //
  // Bis hierher ging das nur über PATCH /api/general-devices/:id — und die generische
  // Datensatz-Route ist ein VOLL-Ersatz: ein PATCH, der nur `linked_device_id` mitschickt, leert
  // jedes andere Feld des Inventardatensatzes. Diese Route fasst deshalb ausschließlich
  // `general_devices.linked_device_id` an, nie `passwort` und nie irgendeine andere Spalte.
  //
  // Die Verknüpfung ist 1:1 gedacht, hat aber keine Eindeutigkeitsbedingung in der Datenbank
  // (TEXT-Spalte, kein Fremdschlüssel). Deshalb wird in derselben Transaktion zuerst jede andere
  // Verknüpfung auf dieses Schrank-Gerät gelöst und danach die gewünschte gesetzt — sonst zeigten
  // nach einem Umhängen zwei Inventargeräte auf dasselbe Gerät.
  //
  // `linked_device_id` ist NOT NULL DEFAULT '' (Migration 001): „nicht verknüpft" ist der leere
  // Text, nicht NULL — ein NULL würde die Spaltenbedingung verletzen.
  app.patch("/api/devices/:id/inventory", async (req, res) => {
    const raw = req.body.general_device_id;
    const wanted = raw === null || raw === undefined || raw === "" ? null : parseInt(raw, 10);
    if (wanted !== null && (!Number.isInteger(wanted) || wanted <= 0)) {
      return res.status(400).json({ error: "Ungültiges Inventargerät" });
    }

    const devRes = await pool.query(
      `SELECT d.id, d.name, r.name AS rack_name, r.customer_id, c.name AS customer_name
         FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id
        WHERE d.id = $1`,
      [req.params.id]
    );
    if (devRes.rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
    const device = devRes.rows[0];

    // Ein Inventargerät eines ANDEREN Kunden ist aus dieser Sicht schlicht nicht vorhanden —
    // dieselbe Antwort wie für eine unbekannte Kennung, damit die Route nicht verrät, welche IDs
    // es anderswo gibt.
    let target = null;
    if (wanted !== null) {
      const { rows } = await pool.query(
        `SELECT g.id, g.name, g.ip_adresse, g.mac_adresse, g.os, COALESCE(l.name, '') AS location_name
           FROM general_devices g LEFT JOIN locations l ON l.id = g.location_id
          WHERE g.id = $1 AND g.customer_id = $2`,
        [wanted, device.customer_id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Inventargerät nicht gefunden" });
      target = rows[0];
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE general_devices SET linked_device_id = ''
          WHERE customer_id = $1 AND linked_device_id = $2 AND id <> COALESCE($3::int, 0)`,
        [device.customer_id, String(device.id), wanted]
      );
      if (wanted !== null) {
        await client.query(`UPDATE general_devices SET linked_device_id = $1 WHERE id = $2`, [String(device.id), wanted]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("device inventory link error", err);
      return res.status(500).json({ error: "Verknüpfung konnte nicht gespeichert werden" });
    } finally {
      client.release();
    }

    await logAudit(pool, {
      customerId: device.customer_id,
      customerName: device.customer_name,
      entityType: "device",
      entityName: device.name,
      action: "updated",
      detail: viaAssistant(req, cableLog.inRack(device.rack_name, target ? `Inventargerät verknüpft: ${target.name}` : "Inventar-Verknüpfung entfernt")),
      actor: currentUser(req),
    });
    res.json({ inventory: inventoryShape(target) });
  });

  // Patchliste (Spec §5.2): ein Druckblatt je Gerät — jeder Port mit Beschriftung und Gegenstelle,
  // die Gegenstelle mit Schrank, damit ein Uplink in einen anderen Schrank auf dem Papier
  // auffindbar bleibt.
  app.get("/api/devices/:id/patchlist", async (req, res) => {
    const headRes = await pool.query(
      `SELECT d.id, d.name, d.type, r.id AS rack_id, r.name AS rack_name, c.id AS customer_id, c.name AS customer_name
         FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id
        WHERE d.id = $1`,
      [req.params.id]
    );
    if (headRes.rows.length === 0) return res.status(404).json({ error: "Gerät nicht gefunden" });
    const head = headRes.rows[0];

    const { rows } = await pool.query(
      `SELECT p.id, p.port_number AS nr, p.kind, p.label, p.mark, p.mark_note,
              conn.vlan, conn.speed, conn.cable_type, conn.purpose, conn.length_cm, conn.cable_color, conn.cable_no, conn.planned, ${cableLog.END_COLUMNS("conn")},
              pp.port_number AS peer_port, pp.label AS peer_label, pp.kind AS peer_kind, pd.library_model AS peer_model,
              (SELECT COUNT(*)::int FROM ports px WHERE px.device_id = pp.device_id AND px.kind = pp.kind AND px.port_number <= pp.port_number) AS peer_ordinal,
              pd.name AS peer_device, pr.name AS peer_rack
         FROM ports p
         LEFT JOIN connections conn ON conn.port_a_id = p.id OR conn.port_b_id = p.id ${cableLog.END_JOIN("conn")}
         LEFT JOIN ports pp ON pp.id = CASE WHEN conn.port_a_id = p.id THEN conn.port_b_id ELSE conn.port_a_id END
         LEFT JOIN devices pd ON pd.id = pp.device_id
         LEFT JOIN racks pr ON pr.id = pd.rack_id
        WHERE p.device_id = $1
        ORDER BY p.port_number`,
      [req.params.id]
    );

    res.json({
      device: { id: head.id, name: head.name, type: head.type },
      rack: { id: head.rack_id, name: head.rack_name },
      customer: { id: head.customer_id, name: head.customer_name },
      ports: rows.map((p) => ({
        id: p.id,
        nr: p.nr,
        kind: p.kind,
        label: p.label,
        mark: p.mark,
        mark_note: p.mark_note,
        peer: p.end_name
          ? { outside: true, device: p.end_name, room: p.end_room }
          : p.peer_port === null || p.peer_port === undefined
          ? null
          : { rack: p.peer_rack, device: p.peer_device, port: p.peer_port, kind: p.peer_kind, ordinal: p.peer_ordinal, label: p.peer_label, model: p.peer_model },
        vlan: p.vlan === undefined ? null : p.vlan,
        speed: p.speed || "",
        cable_type: p.cable_type || "",
        purpose: !p.end_name && (p.peer_port === null || p.peer_port === undefined) ? "" : rackModel.effectivePurpose(p),
        length_cm: p.length_cm === undefined ? null : p.length_cm,
        cable_color: p.cable_color || "",
        cable_no: p.cable_no || "",
        planned: p.planned === true,
      })),
    });
  });

  // --- Ports --------------------------------------------------------------------------------------

  // Eine Port-Beschriftung IST Dokumentation: sie sagt, was an dem Port hängt. Bis Runde 3 war sie
  // die einzige Schreibroute der Schrank-Ansicht ohne Verlaufseintrag — eine geänderte oder
  // gelöschte Beschriftung ließ sich hinterher niemandem zuordnen. Der Kunde kommt wie überall
  // sonst hier über Port → Gerät → Schrank (die Port-Zeile selbst kennt keinen Kunden), und der
  // Eintrag hängt am GERÄT, weil ein Port für sich in keiner Ansicht auftaucht.
  app.patch("/api/ports/:id", async (req, res) => {
    const label = (req.body.label || "").trim();
    const vorher = await pool.query(
      `SELECT p.label, p.port_number, d.name AS device_name, r.name AS rack_name, r.customer_id, c.name AS customer_name
         FROM ports p JOIN devices d ON d.id = p.device_id
         JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id
        WHERE p.id = $1`,
      [req.params.id]
    );
    const { rows } = await pool.query(`UPDATE ports SET label = $1 WHERE id = $2 RETURNING *`, [
      label,
      req.params.id,
    ]);
    if (rows.length === 0) return res.status(404).json({ error: "Port nicht gefunden" });
    // Nur bei echter Änderung, und nur wenn der Kunde auflösbar war (ein verwaister Port ohne
    // Gerät/Schrank soll die Beschriftung trotzdem speichern können, statt hier zu scheitern).
    const ctx = vorher.rows[0];
    if (ctx && ctx.label !== label) {
      await logAudit(pool, {
        customerId: ctx.customer_id,
        customerName: ctx.customer_name,
        entityType: "device",
        entityName: ctx.device_name,
        action: "updated",
        detail: viaAssistant(req, cableLog.inRack(ctx.rack_name, `Port ${ctx.port_number} beschriftet`)),
        actor: currentUser(req),
      });
    }
    res.json({ port: rows[0] });
  });

  // Alle Schränke eines Kunden mit Geräten und Ports (Spec §5.3) — die Datenquelle für die
  // Kaskade „Gegenstelle in anderem Schrank" im Verbindungsdialog. Bewusst schlank und ohne jedes
  // Zugangsdaten-Feld: hier geht es nur um Schrank → Gerät → freier Port.
  app.get("/api/customers/:id/racks-ports", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id AS rack_id, r.name AS rack_name, COALESCE(l.name, '') AS location_name,
              d.id AS device_id, d.name AS device_name, d.type AS device_type, d.position_u, d.library_model AS device_model, d.planned AS device_planned,
              p.id AS port_id, p.port_number, p.kind, p.label, p.mark, p.mark_note,
              EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = p.id OR c.port_b_id = p.id) AS connected
         FROM racks r
         LEFT JOIN locations l ON l.id = r.location_id
         LEFT JOIN devices d ON d.rack_id = r.id
         LEFT JOIN ports p ON p.device_id = d.id
        WHERE r.customer_id = $1
        ORDER BY r.name, d.position_u, p.port_number`,
      [req.params.id]
    );

    const racks = [];
    const byRack = new Map();
    const byDevice = new Map();
    for (const row of rows) {
      let rack = byRack.get(row.rack_id);
      if (!rack) {
        rack = { rack: { id: row.rack_id, name: row.rack_name, location_name: row.location_name }, devices: [] };
        byRack.set(row.rack_id, rack);
        racks.push(rack);
      }
      if (row.device_id === null) continue;
      let device = byDevice.get(row.device_id);
      if (!device) {
        device = { id: row.device_id, name: row.device_name, type: row.device_type, position_u: row.position_u, library_model: row.device_model, planned: row.device_planned, ports: [] };
        byDevice.set(row.device_id, device);
        rack.devices.push(device);
      }
      if (row.port_id === null) continue;
      device.ports.push({ id: row.port_id, nr: row.port_number, kind: row.kind, label: row.label, connected: row.connected, mark: row.mark, mark_note: row.mark_note });
    }
    res.json(racks);
  });

  // --- Connections --------------------------------------------------------------------------------
  //
  // Zwei Ports müssen zum selben KUNDEN gehören, nicht zum selben Schrank: ein Uplink vom
  // Serverraum in den Etagenverteiler ist der Normalfall, nicht die Ausnahme (Spec §5.3).

  app.post("/api/connections", retrying(async (req, res) => {
    const portAId = parseInt(req.body.port_a_id, 10);
    const portBId = parseInt(req.body.port_b_id, 10);
    if (!Number.isInteger(portAId) || !Number.isInteger(portBId) || portAId === portBId) {
      return res.status(400).json({ error: "Ungültige Ports" });
    }

    const portsRes = await pool.query(
      `SELECT p.id, p.kind, d.rack_id, r.customer_id
       FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
       WHERE p.id = ANY($1)`,
      [[portAId, portBId]]
    );
    if (portsRes.rows.length !== 2) return res.status(404).json({ error: "Port nicht gefunden" });
    if (portsRes.rows[0].customer_id !== portsRes.rows[1].customer_id) {
      return res.status(400).json({ error: "Ports gehören zu unterschiedlichen Kunden" });
    }
    // Zweck und Länge (Stufe 1); Strom nur zwischen Stromanschlüssen.
    const extras = rackModel.connectionExtrasFrom(req.body, {}, portsRes.rows.map((p) => p.kind));
    if (extras.error) return res.status(400).json({ error: extras.error });
    // Mantelfarbe (Patchen, 2026-12-21): Wort aus racks-patch.js COLORS.
    const colorRes = rackPatch.cableDefaultsFrom({ cable_color: req.body.cable_color });
    if (colorRes.error) return res.status(400).json({ error: colorRes.error });
    const wantedNo = rackPatch.cableNoFrom(req.body.cable_no);
    if (wantedNo.error) return res.status(400).json({ error: wantedNo.error });

    const trunk = !!req.body.trunk;
    // Audit 2026-09-23: ein nicht numerisches VLAN wurde NaN und endete als 500 aus Postgres.
    const vlanRes = vlanFrom(req.body.vlan);
    if (vlanRes.error) return res.status(400).json({ error: vlanRes.error });
    const vlan = vlanRes.value;
    const taggedVlans = trunk ? parseVlanList(req.body.tagged_vlans) : "";
    // Belegt-Prüfung unter Sperre beider Ports (wie der Patch-Modus, rack-patch-routes.js): zwei gleichzeitige Stecker
    // auf denselben Port laufen nacheinander, der zweite sieht den ersten und bekommt 409.
    let rows;
    let redeemed = [];
    const ends = await cableLog.describePorts(pool, [portAId, portBId]);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: locked } = await client.query(`SELECT id, mark, mark_note FROM ports WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [[portAId, portBId]]);
      if (locked.length !== 2) throw new DeviceError(404, "Einen der Anschlüsse gibt es nicht mehr (Gerät gerade gelöscht). Bitte neu laden.");
      const existing = await client.query(
        `SELECT id FROM connections WHERE port_a_id = ANY($1) OR port_b_id = ANY($1)`,
        [[portAId, portBId]]
      );
      if (existing.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Mindestens ein Port ist bereits belegt" });
      }
      // Markierte Anschlüsse (rack-patch-routes.js): defekt lehnt ab, reserviert fragt nach und gilt danach als eingelöst.
      const marked = locked.filter((p) => p.mark).map((p) => ({ ...p, text: `${cableLog.endText(ends.get(p.id))} ist ${p.mark}${p.mark_note ? ` (${p.mark_note})` : ""}.` }));
      const broken = marked.filter((p) => p.mark === "defekt");
      redeemed = marked.filter((p) => p.mark === "reserviert");
      if (broken.length || (redeemed.length && !req.body.confirm)) {
        await client.query("ROLLBACK");
        const list = broken.length ? broken : redeemed;
        return res.status(409).json({ error: list.map((p) => p.text).join(" "), ...(broken.length ? {} : { needs_confirm: true, warnings: list.map((p) => p.text) }) });
      }
      if (redeemed.length) await client.query(`UPDATE ports SET mark = '', mark_note = '' WHERE id = ANY($1::int[])`, [redeemed.map((p) => p.id)]);
      const numbers = cableNumbers.numbering(client, portsRes.rows[0].customer_id, (text) => new DeviceError(409, text));
      ({ rows } = await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, vlan, cable_type, speed, note, created_by, trunk, tagged_vlans, purpose, length_cm, cable_color, cable_no, planned)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14 OR ${rackPlan.AT_PLANNED("$1", "$2")}) RETURNING *`,
        [
          portAId,
          portBId,
          vlan,
          req.body.cable_type || "",
          req.body.speed || "",
          req.body.note || "",
          currentUser(req),
          trunk,
          taggedVlans,
          extras.purpose,
          extras.length_cm,
          colorRes.cable_color,
          await numbers.take(wantedNo.value),
          req.body.planned === true,
        ]
      ));
      await numbers.save();
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof DeviceError) return res.status(err.status).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }

    const ctxRes = await pool.query(
      `SELECT r.customer_id, c.name AS customer_name
       FROM ports pa JOIN devices da ON da.id = pa.device_id JOIN racks r ON r.id = da.rack_id JOIN customers c ON c.id = r.customer_id
       WHERE pa.id = $1`,
      [portAId]
    );
    if (ctxRes.rows.length > 0) {
      const ctx = ctxRes.rows[0];
      const [a, b] = [ends.get(portAId), ends.get(portBId)];
      const notes = redeemed.map((p) => p.mark_note).filter(Boolean);
      await logAudit(pool, {
        customerId: ctx.customer_id,
        customerName: ctx.customer_name,
        entityType: "connection",
        entityName: cableLog.cableName(a, b),
        action: rows[0].planned ? "planned" : "created",
        detail: viaAssistant(req, cableLog.cableDetail(a, b, [cableLog.numberText(rows[0]), redeemed.length ? `Reservierung eingelöst${notes.length ? ` (${notes.join(", ")})` : ""}` : ""].filter(Boolean).join(" · "))),
        actor: currentUser(req),
      });
    }
    res.status(201).json({ connection: rows[0] });
  }));

  // Eine Verbindung ändern (Stufe 1): bis hierher ließ sich eine Verbindung nur anlegen und trennen
  // — wer Zweck, Länge, VLAN oder Notiz nachtragen wollte, musste trennen und neu verbinden und
  // verlor dabei den Verlauf. Die Enden (Ports) sind bewusst NICHT änderbar: ein anderes Ende ist
  // eine andere Verbindung. Fehlende Felder bleiben, wie sie sind; geprüft wird vollständig, bevor
  // geschrieben wird.
  app.patch("/api/connections/:id", retrying(async (req, res) => {
    const { rows: found } = await pool.query(
      `SELECT conn.*, conn.xmin::text AS row_version, pa.kind AS kind_a, pb.kind AS kind_b, r.customer_id, c.name AS customer_name
         FROM connections conn
         JOIN ports pa ON pa.id = conn.port_a_id JOIN devices da ON da.id = pa.device_id
         JOIN racks r ON r.id = da.rack_id JOIN customers c ON c.id = r.customer_id
         LEFT JOIN ports pb ON pb.id = conn.port_b_id
        WHERE conn.id = $1`,
      [req.params.id]
    );
    if (found.length === 0) return res.status(404).json({ error: "Verbindung nicht gefunden" });
    const before = found[0];
    const b = req.body || {};

    const extras = rackModel.connectionExtrasFrom(b, before, [before.kind_a, before.kind_b || before.kind_a]);
    if (extras.error) return res.status(400).json({ error: extras.error });
    const colorRes = rackPatch.cableDefaultsFrom({ cable_color: b.cable_color === undefined ? before.cable_color : b.cable_color });
    if (colorRes.error) return res.status(400).json({ error: colorRes.error });
    let vlan = before.vlan;
    if (b.vlan !== undefined) {
      const v = vlanFrom(b.vlan);
      if (v.error) return res.status(400).json({ error: v.error });
      vlan = v.value;
    }
    const trunk = b.trunk === undefined ? before.trunk : !!b.trunk;
    let taggedVlans = b.tagged_vlans === undefined ? before.tagged_vlans : parseVlanList(b.tagged_vlans);
    if (!trunk) taggedVlans = "";
    // Gerät außerhalb des Schranks (racks-patch.js): wohin das Kabel geht, ist hier nur Text und Verweis und lässt sich ändern.
    let end = before;
    if (b.end !== undefined && before.port_b_id === null) {
      end = rackPatch.outsideEndFrom(b.end);
      if (end.error) return res.status(400).json({ error: end.error });
      try {
        end = await patchRoutes.resolveOutsideEnd(pool, before.customer_id, end);
      } catch (err) {
        if (!err.status) throw err;
        return res.status(err.status).json({ error: err.message });
      }
    }
    const wantedNo = b.cable_no === undefined ? { value: before.cable_no } : rackPatch.cableNoFrom(b.cable_no);
    if (wantedNo.error) return res.status(400).json({ error: wantedNo.error });
    const text = (key, max) => (b[key] === undefined ? before[key] : String(b[key] || "").trim().slice(0, max));
    const next = {
      purpose: extras.purpose,
      length_cm: extras.length_cm,
      vlan,
      trunk,
      tagged_vlans: taggedVlans,
      speed: text("speed", 100),
      cable_type: text("cable_type", 100),
      note: text("note", 2000),
      cable_color: colorRes.cable_color,
      end_name: end.end_name,
      end_room: end.end_room,
      cable_no: wantedNo.value,
    };

    // Nummer und „nur geplant“ hängen an anderen Zeilen (Zähler des Kunden, Geräte an den Enden): alles in einer Transaktion, gesperrt in
    // der üblichen Reihenfolge – Schränke und Geräte (nur wenn sich „geplant“ ändert), Anschlüsse, Kunde.
    let row;
    let planLog = [];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (typeof b.planned === "boolean") await rackPlan.lock(client, { cableIds: [before.id] });
      await client.query(`SELECT id FROM ports WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [[before.port_a_id, before.port_b_id]]);
      const { rows: now } = await client.query(`SELECT xmin::text AS row_version FROM connections WHERE id = $1 FOR UPDATE`, [before.id]);
      if (!now.length) throw new DeviceError(404, "Verbindung nicht gefunden");
      // Was nicht im Rumpf steht, kommt aus der Zeile von oben. Hat sie gerade jemand geändert (nummeriert, umgesteckt, abgehakt): von vorn.
      if (now[0].row_version !== before.row_version) throw busy();
      if (next.cable_no !== before.cable_no) {
        const problem = await cableNumbers.changeProblem(client, before.customer_id, before.id, next.cable_no);
        if (problem) throw new DeviceError(409, problem);
      }
      row = (await client.query(
        `UPDATE connections SET purpose = $1, length_cm = $2, vlan = $3, trunk = $4, tagged_vlans = $5,
                                speed = $6, cable_type = $7, note = $8, cable_color = $9, end_device_id = $11, end_name = $12, end_room = $13, cable_no = $14
          WHERE id = $10 RETURNING *`,
        [next.purpose, next.length_cm, next.vlan, next.trunk, next.tagged_vlans, next.speed, next.cable_type, next.note, next.cable_color, before.id, end.end_device_id, next.end_name, next.end_room, next.cable_no]
      )).rows[0];
      if (!row) throw new DeviceError(404, "Verbindung nicht gefunden");
      if (typeof b.planned === "boolean" && b.planned !== row.planned) {
        const change = b.planned ? await rackPlan.markPlanned(client, { cableIds: [row.id] }) : await rackPlan.markDone(client, { cableIds: [row.id], actor: currentUser(req) });
        planLog = await rackPlan.logEntries(client, change, !b.planned);
        row = change.cables.find((c) => c.id === row.id) || row;
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof DeviceError) return res.status(err.status).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }
    const changed = Object.keys(CONNECTION_FIELD_LABELS).filter((f) => String(before[f] ?? "") !== String(next[f] ?? ""));
    if (changed.length > 0) {
      const [endA, endB] = await cableLog.describeCable(pool, row);
      await logAudit(pool, {
        customerId: before.customer_id,
        customerName: before.customer_name,
        entityType: "connection",
        entityName: cableLog.cableName(endA, endB),
        action: "updated",
        detail: viaAssistant(req, cableLog.cableDetail(endA, endB, [cableLog.numberText(row), `Geändert: ${changed.map((f) => CONNECTION_FIELD_LABELS[f]).join(", ")}`].filter(Boolean).join(" · "))),
        actor: currentUser(req),
      });
    }
    for (const entry of planLog) await logAudit(pool, { customerId: before.customer_id, customerName: before.customer_name, actor: currentUser(req), ...entry });
    res.json({ connection: row });
  }));

  app.delete("/api/connections/:id", retrying(async (req, res) => {
    const ctxRes = await pool.query(
      `SELECT conn.id, conn.port_a_id, conn.port_b_id, conn.end_device_id, conn.end_name, conn.end_room, conn.cable_no, conn.planned, r.customer_id, c.name AS customer_name
       FROM connections conn
       JOIN ports pa ON pa.id = conn.port_a_id JOIN devices da ON da.id = pa.device_id JOIN racks r ON r.id = da.rack_id JOIN customers c ON c.id = r.customer_id
       WHERE conn.id = $1`,
      [req.params.id]
    );
    // Papierkorb statt endgültig (Tiefen-Audit A1): eine versehentlich getrennte Verbindung samt
    // VLAN, Kabeltyp und Notiz lässt sich 30 Tage lang zurückholen. Ohne Kontext (Verbindung gibt
    // es nicht) 404 statt eines stillen Erfolgs.
    if (ctxRes.rows.length === 0) return res.status(404).json({ error: "Verbindung nicht gefunden" });
    {
      const ctx = ctxRes.rows[0];
      const [a, b] = await cableLog.describeCable(pool, ctx);
      const bin = await trash.moveToTrashTx(pool, {
        table: "connections", id: req.params.id, customerId: ctx.customer_id, actor: currentUser(req),
        displayName: cableLog.cableName(a, b),
      });
      if (!bin) return res.status(404).json({ error: "Verbindung nicht gefunden" });
      await logAudit(pool, {
        customerId: ctx.customer_id,
        customerName: ctx.customer_name,
        entityType: "connection",
        entityName: cableLog.cableName(a, b),
        action: "deleted",
        detail: viaAssistant(req, cableLog.cableDetail(a, b, [cableLog.numberText(ctx), ctx.planned ? "war nur geplant" : ""].filter(Boolean).join(" · "))),
        actor: currentUser(req),
      });
    }
    res.status(204).end();
  }));

  // Alle Kabel eines Kunden mit beiden Enden (Kabelliste, „Alles exportieren“).
  async function connectionsForCustomer(customerId) {
    const { rows } = await pool.query(
      `SELECT conn.id, conn.vlan, conn.cable_type, conn.speed, conn.note, conn.created_by, conn.created_at,
              conn.trunk, conn.tagged_vlans, conn.purpose, conn.length_cm, conn.cable_color, conn.cable_no, conn.planned,
              pa.id AS port_a_id, pa.port_number AS port_a_number, pa.label AS port_a_label, pa.kind AS port_a_kind,
              (SELECT COUNT(*)::int FROM ports px WHERE px.device_id = pa.device_id AND px.kind = pa.kind AND px.port_number <= pa.port_number) AS port_a_ordinal,
              da.id AS device_a_id, da.name AS device_a_name, da.library_model AS device_a_model, ra.id AS rack_a_id, ra.name AS rack_a_name,
              pb.id AS port_b_id, pb.port_number AS port_b_number, pb.label AS port_b_label, pb.kind AS port_b_kind,
              (SELECT COUNT(*)::int FROM ports px WHERE px.device_id = pb.device_id AND px.kind = pb.kind AND px.port_number <= pb.port_number) AS port_b_ordinal,
              db.id AS device_b_id, db.name AS device_b_name, db.library_model AS device_b_model, rb.id AS rack_b_id, rb.name AS rack_b_name,
              ${cableLog.END_COLUMNS("conn")}
       FROM connections conn ${cableLog.END_JOIN("conn")}
       JOIN ports pa ON pa.id = conn.port_a_id JOIN devices da ON da.id = pa.device_id JOIN racks ra ON ra.id = da.rack_id
       LEFT JOIN ports pb ON pb.id = conn.port_b_id LEFT JOIN devices db ON db.id = pb.device_id LEFT JOIN racks rb ON rb.id = db.rack_id
       WHERE ra.customer_id = $1
       ORDER BY conn.created_at DESC`,
      [customerId]
    );
    return rows;
  }
  app.get("/api/customers/:id/connections", async (req, res) => {
    res.json({ connections: await connectionsForCustomer(req.params.id) });
  });

  // Nur, was server.js wirklich braucht: getRackFullData und connectionsForCustomer für den Export,
  // racksForCustomer für GET /api/customers/:id; overlaps und createPorts für den Kunden-Starter
  // (lib/starter-commit.js legt Schrank-Geräte in seiner eigenen Transaktion an).
  return { getRackFullData, racksForCustomer, connectionsForCustomer, overlaps, createPorts, roomsForCustomer: roomRoutes.roomsForCustomer, patchData: patchRoutes.patchData };
};
