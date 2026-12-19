// Einsatzprotokoll (Vorbild Altsystem Docbee, Knopf „Protokoll anlegen" in der Ticketakte).
//
// Ein Protokoll ist ein UNVERÄNDERLICHER Schnappschuss eines Einsatzes: welche Tätigkeiten (samt
// Reisezeit/km), welches Material, der Stand der Checkliste, ein Freitext „Ergebnis/Bemerkung" und
// die Unterschrift des Kunden. Der Schnappschuss liegt als JSON in `content_json` — ändert jemand
// danach eine Tätigkeit, bleibt das unterschriebene Protokoll, wie es war. Genau das ist der Sinn
// einer Unterschrift. Deshalb gibt es kein Bearbeiten; Löschen nur für Admins, mit Verlaufseintrag.
//
// Preise stehen bewusst NICHT im Schnappschuss: das Protokoll ist der Einsatznachweis für den
// Kunden vor Ort, nicht die Rechnung (die kommt aus dem Leistungsnachweis).
//
// Nummer: fortlaufend je Ticket (T-1001-1, T-1001-2 …). Eine einmal vergebene Nummer wird nach dem
// Löschen NICHT wieder vergeben — ein ausgehändigtes „T-1001-2" darf nie ein anderes Dokument
// meinen. Die höchste je vergebene Nummer steht im Verlauf (protocol_created), der beim Löschen
// eines Protokolls stehen bleibt.
const PDFDocument = require("pdfkit");
const VIS = require("./visibility");
const AT = require("./activity-types");
const { travelModeLabel } = require("./travel");
const protocolPdf = require("./protocol-pdf");

const RESULT_MAX = 5000;
const SIGNER_MAX = 200;
const PNG_MAX_BYTES = 200 * 1024;
// Obergrenze des JSON-Rumpfs dieser einen Route: 200 KB PNG werden als base64 gut 270 KB, dazu
// Ergebnistext und Kennungen. Der allgemeine Rumpf-Parser der App bleibt bei 256 KB.
const BODY_LIMIT = "400kb";
const IDS_MAX = 500;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Obergrenzen der Bildmaße: der Browser liefert höchstens 900 px Breite (public/protocol.js).
const PNG_MAX_WIDTH = 1400;
const PNG_MAX_HEIGHT = 800;
const zlib = require("zlib");

// CRC-32 (PNG/zlib-Polynom), Tabelle einmal aufgebaut — Node 20 hat noch kein zlib.crc32.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function isIsoDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ""))) return false;
  const [y, m, d] = String(v).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Kennungsliste: fehlt sie (undefined/null), gilt die Vorgabe des Arbeitsdatums; eine leere Liste
// heißt ausdrücklich „keine". Doppelte fallen still weg.
function parseIds(raw, what) {
  if (raw === undefined || raw === null) return { value: null };
  if (!Array.isArray(raw)) return { error: `${what}: Liste von Kennungen erwartet` };
  if (raw.length > IDS_MAX) return { error: `${what}: höchstens ${IDS_MAX} Einträge` };
  const ids = [];
  for (const x of raw) {
    const n = typeof x === "string" && /^\d+$/.test(x) ? Number(x) : x;
    if (!Number.isInteger(n) || n <= 0) return { error: `${what}: ungültige Kennung` };
    if (!ids.includes(n)) ids.push(n);
  }
  return { value: ids };
}

// Die Unterschrift kommt als data-URL aus canvas.toDataURL("image/png"). Geprüft wird, dass es
// wirklich ein PNG ist (Signatur, IHDR als erster Block, IEND am Ende) und nicht nur so heißt —
// das Bild landet später in einem PDF, pdfkit soll nie an Fremdformaten herumparsen.
function parseSignaturePng(raw) {
  if (raw === undefined || raw === null || raw === "") return { value: null };
  if (typeof raw !== "string") return { error: "Unterschrift: PNG als data-URL erwartet" };
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw.trim());
  if (!m) return { error: "Unterschrift: PNG als data-URL erwartet" };
  // Vor dem Dekodieren abschätzen, damit ein riesiger Text gar nicht erst in einen Puffer wandert.
  if (Math.floor((m[1].length * 3) / 4) > PNG_MAX_BYTES + 3) return { error: "Unterschrift ist zu groß (höchstens 200 KB)" };
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > PNG_MAX_BYTES) return { error: "Unterschrift ist zu groß (höchstens 200 KB)" };
  const bad = { error: "Unterschrift ist kein gültiges PNG-Bild" };
  if (buf.length < 45 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return bad;
  // Das Bild wird später von pdfkit/png-js dekodiert — und png-js wirft Dekodierfehler in einem
  // asynchronen Rückruf, den kein try/catch mehr fängt (der Prozess stürbe bei jedem PDF-Abruf).
  // Deshalb hier vollständig prüfen: jeder Block mit CRC, nur die Blöcke, die canvas.toDataURL
  // erzeugt, 8 Bit ohne Palette und Interlace, und die Bilddaten einmal probehalber
  // entpacken — Länge und Filter-Bytes müssen stimmen.
  let pos = 8;
  let ihdr = null;
  const idat = [];
  let ended = false;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) return bad;
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) return bad;
    if (!ihdr && type !== "IHDR") return bad;
    if (type === "IHDR") {
      if (ihdr || len !== 13) return bad;
      ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9], comp: data[10], filter: data[11], interlace: data[12] };
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      ended = true;
      pos += 12 + len;
      break;
    } else if (!/^[a-z]/.test(type)) {
      return bad; // unbekannter kritischer Block (PLTE, fremde Großbuchstaben-Typen …)
    }
    pos += 12 + len;
  }
  if (!ihdr || !ended || pos !== buf.length || idat.length === 0) return bad;
  const { width, height } = ihdr;
  if (width < 1 || height < 1 || width > PNG_MAX_WIDTH || height > PNG_MAX_HEIGHT) return { error: "Unterschrift: ungültige Bildgröße" };
  // 8 Bit ohne Palette und ohne Interlace: Graustufen (0), RGB (2), Graustufen+Alpha (4), RGBA (6).
  const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
  if (ihdr.depth !== 8 || !CHANNELS[ihdr.color] || ihdr.comp !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) return bad;
  const rowBytes = 1 + width * CHANNELS[ihdr.color];
  const expected = rowBytes * height;
  let pixels;
  try {
    pixels = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 });
  } catch {
    return bad;
  }
  if (pixels.length !== expected) return bad;
  for (let row = 0; row < height; row += 1) if (pixels[row * rowBytes] > 4) return bad;
  return { value: buf };
}

// Eigener, ablehnender Prüfschritt vor dem Persistieren (Muster lib/validate.js): { error } oder
// { value }. Rein, ohne Datenbank — ob die Kennungen zum Ticket gehören, prüft die Route danach.
function validateProtocol(body, { today }) {
  const b = body && typeof body === "object" ? body : {};
  const workDate = b.workDate == null || b.workDate === "" ? today : String(b.workDate);
  if (!isIsoDay(workDate)) return { error: "Arbeitsdatum ungültig (JJJJ-MM-TT)" };
  const entryIds = parseIds(b.entryIds, "Tätigkeiten");
  if (entryIds.error) return entryIds;
  const materialIds = parseIds(b.materialIds, "Materialien");
  if (materialIds.error) return materialIds;
  const result = b.result == null ? "" : String(b.result).trim();
  if (result.length > RESULT_MAX) return { error: `Ergebnis/Bemerkung: höchstens ${RESULT_MAX} Zeichen` };
  const signerName = b.signerName == null ? "" : String(b.signerName).trim();
  if (signerName.length > SIGNER_MAX) return { error: `Name des Unterzeichners: höchstens ${SIGNER_MAX} Zeichen` };
  const sig = parseSignaturePng(b.signaturePng);
  if (sig.error) return sig;
  // Eine Unterschrift ohne Namen ist im Streitfall wertlos — ohne Unterschrift darf der Name fehlen.
  if (sig.value && !signerName) return { error: "Name des Unterzeichners erforderlich" };
  return {
    value: {
      workDate, entryIds: entryIds.value, materialIds: materialIds.value,
      result: result || null, signerName: signerName || null, signaturePng: sig.value,
    },
  };
}

function protocolLabel(ticketNumber, number) {
  return `T-${ticketNumber}-${number}`;
}

// Listenzeile ohne PNG und ohne Schnappschuss — die Karte in der Akte braucht nur den Kopf.
function listRow(p, ticketNumber, names) {
  let content = {};
  try { content = JSON.parse(p.content_json || "{}"); } catch { content = {}; }
  return {
    id: p.id,
    ticketId: p.ticket_id,
    number: p.number,
    label: protocolLabel(ticketNumber, p.number),
    workDate: p.work_date,
    technician: p.technician,
    signerName: p.signer_name,
    signed: !!p.has_signature,
    signedAt: p.signed_at,
    activityCount: Array.isArray(content.activities) ? content.activities.length : 0,
    materialCount: Array.isArray(content.materials) ? content.materials.length : 0,
    createdBy: p.created_by,
    createdByName: p.created_by ? names.get(p.created_by) || p.created_by : null,
    createdAt: p.created_at,
  };
}

// Für GET /api/tickets/:id (Karte „Protokolle") und GET …/protocols.
function forTicket(db, ticketId, names) {
  const ticket = db.prepare("SELECT number FROM tickets WHERE deleted_at IS NULL AND id = ?").get(ticketId);
  if (!ticket) return [];
  return db
    .prepare(
      `SELECT id, ticket_id, number, work_date, technician, content_json, signer_name, signed_at, created_by, created_at,
              signature_png IS NOT NULL AS has_signature
       FROM ticket_protocols WHERE ticket_id = ? ORDER BY number ASC`
    )
    .all(ticketId)
    .map((p) => listRow(p, ticket.number, names));
}

// Höchste je vergebene Nummer: aus der Tabelle UND aus dem Verlauf, damit gelöschte Nummern nicht
// wiederkommen (siehe Kopfkommentar). Läuft in der Transaktion des Aufrufers.
function nextNumber(db, ticketId) {
  const inTable = db.prepare("SELECT COALESCE(MAX(number), 0) AS n FROM ticket_protocols WHERE ticket_id = ?").get(ticketId).n;
  const inLog = db
    .prepare("SELECT COALESCE(MAX(CAST(json_extract(payload, '$.number') AS INTEGER)), 0) AS n FROM ticket_events WHERE ticket_id = ? AND kind IN ('protocol_created', 'protocol_deleted')")
    .get(ticketId).n;
  return Math.max(inTable, inLog) + 1;
}

function registerProtocolRoutes(app, deps) {
  const { db, authUser, addEvent, userDisplayNames, activityRow, checklistFor, sendAsAttachment, requireAdmin, brandName, todayIso } = deps;
  const getTicket = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?");
  const getProtocol = db.prepare("SELECT * FROM ticket_protocols WHERE id = ?");

  // Schnappschuss: alles, was im Protokoll stehen soll, in lesbarer Form (Namen, Bezeichnungen der
  // Zeitart, Reiseart als Wort) — später umbenannte Zeitarten oder Kunden ändern ihn nicht mehr.
  function snapshot(ticket, v, entries, materials, u) {
    const names = userDisplayNames();
    const types = AT.typeMap(db);
    const customer = db.prepare("SELECT name, contact_name FROM customers WHERE id = ?").get(ticket.customer_id) || {};
    let device = null;
    try { device = ticket.device_ref_json ? JSON.parse(ticket.device_ref_json) : null; } catch { device = null; }
    return {
      ticket: { id: ticket.id, number: ticket.number, title: ticket.title },
      customer: { name: customer.name || "", contactName: customer.contact_name || null },
      reporterName: ticket.reporter_name || null,
      device: device && device.name ? { name: String(device.name), type: device.type ? String(device.type) : null } : null,
      workDate: v.workDate,
      technician: u.name || u.username || null,
      activities: entries.map((e) => {
        const a = activityRow(e, names, types);
        return {
          workedOn: a.workedOn, startedAt: a.startedAt, endedAt: a.endedAt, minutes: a.minutes,
          activityType: a.activityType, activityLabel: a.activityLabel, description: a.description || "",
          authorName: a.authorName, location: a.location,
          km: a.km, travelMode: a.travelMode, travelModeLabel: a.travelMode ? travelModeLabel(a.travelMode) : null,
        };
      }),
      materials: materials.map((m) => ({
        quantity: m.quantity, unit: m.unit, name: m.name, articleNo: m.article_no || null, serialNo: m.serial_no || null, usedOn: m.used_on || null,
      })),
      checklist: checklistFor(ticket.id, names).map((i) => ({ text: i.text, done: i.done })),
      result: v.result,
    };
  }

  // Liefert die Zeilen zu den gewählten Kennungen — oder { error }, wenn eine nicht zu DIESEM
  // Ticket gehört (fremde Tätigkeiten dürfen nie in ein Kundenprotokoll rutschen).
  function pick(table, dateColumn, ticketId, ids, workDate, what) {
    const all = db.prepare(`SELECT * FROM ${table} WHERE ticket_id = ? ORDER BY ${dateColumn} ASC, id ASC`).all(ticketId);
    if (ids === null) {
      // Vorgabe: alles vom Arbeitsdatum; Material ohne Datum zählt mit (es gehört zu keinem anderen Tag).
      return { value: all.filter((r) => r[dateColumn] === workDate || (table === "ticket_materials" && !r[dateColumn])) };
    }
    const byId = new Map(all.map((r) => [r.id, r]));
    const foreign = ids.filter((id) => !byId.has(id));
    if (foreign.length) return { error: `${what} gehören nicht zu diesem Ticket: ${foreign.join(", ")}` };
    const wanted = new Set(ids);
    return { value: all.filter((r) => wanted.has(r.id)) };
  }

  app.get("/api/tickets/:id/protocols", (req, res) => {
    const ticket = getTicket.get(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    res.json({ protocols: forTicket(db, ticket.id, userDisplayNames()) });
  });

  app.post("/api/tickets/:id/protocols", (req, res) => {
    const ticket = getTicket.get(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    const v = validateProtocol(req.body, { today: todayIso() });
    if (v.error) return res.status(400).json({ error: v.error });
    const entries = pick("time_entries", "worked_on", ticket.id, v.value.entryIds, v.value.workDate, "Tätigkeiten");
    if (entries.error) return res.status(400).json({ error: entries.error });
    const materials = pick("ticket_materials", "used_on", ticket.id, v.value.materialIds, v.value.workDate, "Materialien");
    if (materials.error) return res.status(400).json({ error: materials.error });
    const u = authUser(req);
    const now = Date.now();
    const content = snapshot(ticket, v.value, entries.value, materials.value, u);
    const created = db.transaction(() => {
      const number = nextNumber(db, ticket.id);
      const info = db
        .prepare(
          `INSERT INTO ticket_protocols (ticket_id, number, work_date, technician, content_json, signer_name, signature_png, signed_at, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ticket.id, number, v.value.workDate, content.technician, JSON.stringify(content), v.value.signerName,
          v.value.signaturePng, v.value.signaturePng ? now : null, u.username || null, now
        );
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticket.id);
      addEvent(ticket.id, u.username, "protocol_created", {
        number, workDate: v.value.workDate, signed: !!v.value.signaturePng, signerName: v.value.signerName || undefined,
      }, now);
      return { id: Number(info.lastInsertRowid), number };
    })();
    res.status(201).json({
      id: created.id, number: created.number, label: protocolLabel(ticket.number, created.number),
      pdfUrl: `/api/protocols/${created.id}/pdf`,
    });
  });

  // Protokoll samt Ticket laden und den Papierkorb prüfen — geteilt von PDF und Löschen.
  function load(req, res) {
    const p = getProtocol.get(req.params.id);
    if (!p) { res.status(404).json({ error: "Nicht gefunden" }); return null; }
    const ticket = getTicket.get(p.ticket_id);
    if (!ticket) { res.status(404).json({ error: "Nicht gefunden" }); return null; }
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return null;
    return { p, ticket };
  }

  app.get("/api/protocols/:id/pdf", async (req, res) => {
    const found = load(req, res);
    if (!found) return undefined;
    const { p, ticket } = found;
    let content = {};
    try { content = JSON.parse(p.content_json || "{}"); } catch { content = {}; }
    const label = protocolLabel(ticket.number, p.number);
    const centralRow = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(ticket.customer_id);
    const logos = deps.branding ? await deps.branding.load(centralRow ? centralRow.central_id : null).catch(() => null) : null;
    sendAsAttachment(res, `Einsatzprotokoll ${label}.pdf`, "application/pdf");
    const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: `Einsatzprotokoll ${label}`, Author: brandName } });
    doc.pipe(res);
    protocolPdf.render(doc, {
      label, number: p.number, workDate: p.work_date, technician: p.technician, content,
      signerName: p.signer_name, signaturePng: p.signature_png, signedAt: p.signed_at, createdAt: p.created_at,
    }, { brandName, branding: logos, drawLogos: deps.drawLogos });
    doc.end();
    return undefined;
  });

  app.delete("/api/protocols/:id", requireAdmin, (req, res) => {
    const found = load(req, res);
    if (!found) return undefined;
    const { p } = found;
    const u = authUser(req);
    const now = Date.now();
    db.transaction(() => {
      db.prepare("DELETE FROM ticket_protocols WHERE id = ?").run(p.id);
      // Kein Papierkorb: der Verlauf hält fest, welches Protokoll verschwand (und sperrt die Nummer).
      addEvent(p.ticket_id, u.username, "protocol_deleted", { number: p.number, workDate: p.work_date, signed: p.signature_png != null }, now);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, p.ticket_id);
    })();
    res.json({ ok: true });
  });

}

module.exports = {
  registerProtocolRoutes, validateProtocol, parseSignaturePng, forTicket, nextNumber, protocolLabel,
  RESULT_MAX, PNG_MAX_BYTES, BODY_LIMIT,
};
