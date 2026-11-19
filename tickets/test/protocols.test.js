// Einsatzprotokoll (Vorbild Altsystem Docbee, „Protokoll anlegen"): Anlage mit und ohne
// Unterschrift, PNG-Prüfung (Format, Größe), Vorauswahl nach Arbeitsdatum, fremde Kennungen,
// fortlaufende Nummer je Ticket (ohne Wiederverwendung nach dem Löschen), unveränderlicher
// Schnappschuss, PDF-Download, Löschen nur für Admins und Papierkorb.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-protocols-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { validateProtocol, parseSignaturePng } = require("../lib/protocols");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
const USER = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b@example.test", "X-Authentik-Groups": "tool-tickets" };

// --- ein echtes, kleines PNG (ohne Zusatzpaket) ------------------------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// Graustufen+Alpha, width×height, eine diagonale „Unterschrift".
function makePng(width = 40, height = 12, extraBytes = 0) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bittiefe
  ihdr[9] = 4; // Graustufen + Alpha
  const raw = Buffer.alloc(height * (1 + width * 2));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 2);
    for (let x = 0; x < width; x += 1) if (Math.abs(x - y * 3) < 2) raw[row + 1 + x * 2 + 1] = 255;
  }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw))];
  // Ein Zusatzblock, um gezielt über die Größengrenze zu kommen (tEXt wird von Lesern ignoriert).
  if (extraBytes) parts.push(chunk("tEXt", Buffer.concat([Buffer.from("Comment\0"), Buffer.alloc(extraBytes, 0x41)])));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}
const dataUrl = (buf, mime = "image/png") => `data:${mime};base64,${buf.toString("base64")}`;
const PNG = dataUrl(makePng());

let server;
let base;
let db;
let customerId;
let ticketId;
let ticketNumber;
let otherTicketId;
let entryToday;
let entryYesterday;
let travelToday;
let materialToday;
let materialNoDate;
let materialOld;
let foreignEntry;
let foreignMaterial;
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text, headers: res.headers };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  const created = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker im Empfang tauschen", reporterName: "Petra Muster" } })).data;
  ticketId = created.id;
  ticketNumber = created.number;
  otherTicketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Anderes Ticket" } })).data.id;

  entryToday = (await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 90, description: "Drucker getauscht und eingerichtet", workedOn: TODAY, startedAt: "09:00", endedAt: "10:30" } })).data.id;
  travelToday = (await call("POST", `/api/tickets/${ticketId}/time`, { body: { activityType: "RZ", minutes: 30, km: "42,5", travelMode: "pkw", description: "Anfahrt", workedOn: TODAY } })).data.id;
  entryYesterday = (await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 15, description: "Telefonische Vorklärung", workedOn: YESTERDAY } })).data.id;
  materialToday = (await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Laserdrucker M404", quantity: 1, unit: "Stk", unitPriceCents: 29900, serialNo: "SN-4711", usedOn: TODAY } })).data.id;
  materialOld = (await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Tonerkartusche", quantity: 2, unit: "Stk", usedOn: YESTERDAY } })).data.id;
  // Material ohne Datum gibt es nur aus Altbestand/Direktzugriff — die API setzt sonst „heute".
  materialNoDate = (await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Patchkabel", quantity: 1, unit: "Stk" } })).data.id;
  db.prepare("UPDATE ticket_materials SET used_on = NULL WHERE id = ?").run(materialNoDate);

  await call("POST", `/api/tickets/${ticketId}/checklist`, { body: { text: "Altgerät mitnehmen" } });

  foreignEntry = (await call("POST", `/api/tickets/${otherTicketId}/time`, { body: { minutes: 10, description: "Fremd", workedOn: TODAY } })).data.id;
  foreignMaterial = (await call("POST", `/api/tickets/${otherTicketId}/materials`, { body: { name: "Fremdteil", quantity: 1, unit: "Stk", usedOn: TODAY } })).data.id;
});
after(() => server.close());

function contentOf(id) {
  return JSON.parse(db.prepare("SELECT content_json FROM ticket_protocols WHERE id = ?").get(id).content_json);
}

// --- Validierung (rein) ---------------------------------------------------------------------------

test("validateProtocol: Arbeitsdatum, Kennungslisten, Textlänge, Unterschrift braucht Namen", () => {
  assert.equal(validateProtocol({}, { today: TODAY }).value.workDate, TODAY);
  assert.equal(validateProtocol({ workDate: "2026-02-30" }, { today: TODAY }).error, "Arbeitsdatum ungültig (JJJJ-MM-TT)");
  assert.ok(validateProtocol({ entryIds: "1,2" }, { today: TODAY }).error);
  assert.ok(validateProtocol({ entryIds: [0] }, { today: TODAY }).error);
  assert.deepEqual(validateProtocol({ entryIds: [3, "3", 4] }, { today: TODAY }).value.entryIds, [3, 4]);
  assert.equal(validateProtocol({}, { today: TODAY }).value.entryIds, null); // null = Vorgabe des Tages
  assert.ok(validateProtocol({ result: "x".repeat(5001) }, { today: TODAY }).error);
  assert.equal(validateProtocol({ signaturePng: PNG }, { today: TODAY }).error, "Name des Unterzeichners erforderlich");
  assert.ok(validateProtocol({ signaturePng: PNG, signerName: "Petra Muster" }, { today: TODAY }).value.signaturePng instanceof Buffer);
});

test("parseSignaturePng: nur echte PNGs, höchstens 200 KB", () => {
  assert.equal(parseSignaturePng(null).value, null);
  assert.ok(parseSignaturePng(PNG).value);
  assert.ok(parseSignaturePng(dataUrl(makePng(), "image/jpeg")).error);
  assert.ok(parseSignaturePng(dataUrl(Buffer.from("GIF89a" + "x".repeat(60)))).error);
  assert.ok(parseSignaturePng("data:image/png;base64,@@@").error);
  assert.match(parseSignaturePng(dataUrl(makePng(40, 12, 210 * 1024))).error, /zu groß/);
});

// --- Anlage -------------------------------------------------------------------------------------

let signedId;
test("POST …/protocols mit Unterschrift: Vorauswahl nach Arbeitsdatum, Schnappschuss ohne Preise", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/protocols`, {
    body: { result: "Drucker läuft, Testseite gedruckt.", signerName: "Petra Muster", signaturePng: PNG },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.number, 1);
  assert.equal(r.data.label, `T-${ticketNumber}-1`);
  assert.equal(r.data.pdfUrl, `/api/protocols/${r.data.id}/pdf`);
  signedId = r.data.id;

  const c = contentOf(signedId);
  // Heute: Tätigkeit + Reisezeit; gestern bleibt draußen.
  assert.deepEqual(c.activities.map((a) => a.description).sort(), ["Anfahrt", "Drucker getauscht und eingerichtet"]);
  const travel = c.activities.find((a) => a.activityType === "RZ");
  assert.equal(travel.km, 42.5);
  assert.equal(travel.travelModeLabel, "PKW");
  // Material von heute und ohne Datum, nicht das von gestern.
  assert.deepEqual(c.materials.map((m) => m.name).sort(), ["Laserdrucker M404", "Patchkabel"]);
  assert.equal(c.materials.find((m) => m.name === "Laserdrucker M404").serialNo, "SN-4711");
  assert.ok(!JSON.stringify(c).includes("29900"), "keine Preise im Protokoll");
  assert.ok(!("unitPriceCents" in c.materials[0]));
  assert.equal(c.customer.name, "Musterbau GmbH");
  assert.equal(c.checklist.length, 1);
  assert.equal(c.checklist[0].done, false);
  assert.equal(c.result, "Drucker läuft, Testseite gedruckt.");
  assert.equal(c.technician, "Anna Schmidt");

  const row = db.prepare("SELECT signer_name, signed_at, signature_png FROM ticket_protocols WHERE id = ?").get(signedId);
  assert.equal(row.signer_name, "Petra Muster");
  assert.ok(row.signed_at > 0);
  assert.ok(Buffer.isBuffer(row.signature_png));
});

let unsignedId;
test("POST ohne Unterschrift mit ausdrücklicher Auswahl — Nummer 2", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/protocols`, {
    body: { workDate: YESTERDAY, entryIds: [entryYesterday], materialIds: [], signaturePng: null },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.number, 2);
  unsignedId = r.data.id;
  const c = contentOf(unsignedId);
  assert.deepEqual(c.activities.map((a) => a.description), ["Telefonische Vorklärung"]);
  assert.deepEqual(c.materials, []);
  const row = db.prepare("SELECT signature_png, signed_at FROM ticket_protocols WHERE id = ?").get(unsignedId);
  assert.equal(row.signature_png, null);
  assert.equal(row.signed_at, null);
});

test("Ungültiges PNG und zu große Unterschrift werden abgelehnt, nichts wird gespeichert", async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM ticket_protocols").get().n;
  const gif = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { signerName: "X", signaturePng: dataUrl(Buffer.from("GIF89a" + "x".repeat(60))) } });
  assert.equal(gif.status, 400);
  assert.match(gif.data.error, /kein gültiges PNG/);
  const jpeg = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { signerName: "X", signaturePng: "data:image/jpeg;base64,/9j/4AAQ" } });
  assert.equal(jpeg.status, 400);
  const big = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { signerName: "X", signaturePng: dataUrl(makePng(40, 12, 210 * 1024)) } });
  assert.equal(big.status, 400, big.text);
  assert.match(big.data.error, /zu groß/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_protocols").get().n, before);
});

test("Fremde Tätigkeits- und Material-Kennungen werden abgelehnt", async () => {
  const e = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { entryIds: [entryToday, foreignEntry] } });
  assert.equal(e.status, 400);
  assert.match(e.data.error, /Tätigkeiten gehören nicht zu diesem Ticket/);
  const m = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { materialIds: [foreignMaterial] } });
  assert.equal(m.status, 400);
  assert.match(m.data.error, /Materialien gehören nicht zu diesem Ticket/);
  const bogus = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: { entryIds: [999999] } });
  assert.equal(bogus.status, 400);
});

test("Liste: ohne PNG, mit unterschrieben ja/nein; die Akte trägt sie mit", async () => {
  const r = await call("GET", `/api/tickets/${ticketId}/protocols`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.protocols.map((p) => [p.number, p.signed]), [[1, true], [2, false]]);
  assert.ok(!r.text.includes("signature"), "kein Bild in der Liste");
  assert.equal(r.data.protocols[0].activityCount, 2);
  assert.equal(r.data.protocols[0].materialCount, 2);
  assert.equal(r.data.protocols[0].createdByName, "Anna Schmidt");
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.protocols.length, 2);
  assert.ok(t.events.some((e) => e.kind === "protocol_created" && e.payload.number === 1 && e.payload.signed === true));
});

test("Schnappschuss bleibt, wenn die Tätigkeit danach geändert oder gelöscht wird", async () => {
  const del = await call("DELETE", `/api/time-entries/${travelToday}`);
  assert.equal(del.status, 200, del.text);
  const c = contentOf(signedId);
  assert.ok(c.activities.some((a) => a.description === "Anfahrt"));
  const list = (await call("GET", `/api/tickets/${ticketId}/protocols`)).data.protocols;
  assert.equal(list[0].activityCount, 2);
});

// --- PDF ----------------------------------------------------------------------------------------

test("GET /api/protocols/:id/pdf liefert ein PDF mit Dateinamen „Einsatzprotokoll T-…-1.pdf“", async () => {
  for (const id of [signedId, unsignedId]) {
    const res = await fetch(`${base}/api/protocols/${id}/pdf`, { headers: USER });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 4).toString("latin1"), "%PDF");
    assert.ok(buf.length > 1000);
    // Ein kurzes Protokoll ist eine Seite — die Fußzeile darf keine leere Folgeseite erzeugen.
    assert.equal((buf.toString("latin1").match(/\/Type \/Page\b/g) || []).length, 1);
    if (id === signedId) {
      const cd = res.headers.get("content-disposition");
      const star = /filename\*=UTF-8''([^;]+)/.exec(cd)[1];
      assert.equal(decodeURIComponent(star), `Einsatzprotokoll T-${ticketNumber}-1.pdf`);
      assert.ok(buf.includes(Buffer.from("/Subtype /Image")), "Unterschrift als Bild eingebettet");
    }
  }
  assert.equal((await call("GET", "/api/protocols/999999/pdf")).status, 404);
});

// --- Löschen ------------------------------------------------------------------------------------

test("DELETE nur für Admins, mit Verlaufseintrag — die Nummer wird nicht neu vergeben", async () => {
  const denied = await call("DELETE", `/api/protocols/${unsignedId}`, { headers: USER });
  assert.equal(denied.status, 403);
  const ok = await call("DELETE", `/api/protocols/${unsignedId}`);
  assert.equal(ok.status, 200);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.deepEqual(t.protocols.map((p) => p.number), [1]);
  assert.ok(t.events.some((e) => e.kind === "protocol_deleted" && e.payload.number === 2));
  assert.equal((await call("GET", `/api/protocols/${unsignedId}/pdf`)).status, 404);

  const next = await call("POST", `/api/tickets/${ticketId}/protocols`, { body: {}, headers: USER });
  assert.equal(next.status, 201, next.text);
  assert.equal(next.data.number, 3);
  // Nummern zählen je Ticket.
  const other = await call("POST", `/api/tickets/${otherTicketId}/protocols`, { body: {} });
  assert.equal(other.data.number, 1);
});

test("Ticket löschen nimmt seine Protokolle mit (ON DELETE CASCADE)", async () => {
  const tId = (await call("POST", "/api/tickets", { body: { customerId, title: "Kurzlebig" } })).data.id;
  const p = (await call("POST", `/api/tickets/${tId}/protocols`, { body: {} })).data.id;
  db.prepare("DELETE FROM tickets WHERE id = ?").run(tId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_protocols WHERE id = ?").get(p).n, 0);
});

// --- Papierkorb ---------------------------------------------------------------------------------

test("Kunde im Papierkorb: Liste, Anlage, PDF und Löschen antworten mit 404", async () => {
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(customerId);
  try {
    const list = await call("GET", `/api/tickets/${ticketId}/protocols`);
    assert.equal(list.status, 404);
    assert.equal(list.data.error, "Kunde im Papierkorb");
    assert.equal((await call("POST", `/api/tickets/${ticketId}/protocols`, { body: {} })).status, 404);
    assert.equal((await call("GET", `/api/protocols/${signedId}/pdf`)).status, 404);
    assert.equal((await call("DELETE", `/api/protocols/${signedId}`)).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_protocols WHERE id = ?").get(signedId).n, 1);
  } finally {
    db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(customerId);
  }
});

test("Unbekanntes Ticket: 404", async () => {
  assert.equal((await call("GET", "/api/tickets/999999/protocols")).status, 404);
  assert.equal((await call("POST", "/api/tickets/999999/protocols", { body: {} })).status, 404);
});

test("Unterschrift: kaputte Bilddaten, falscher CRC und fremde kritische Blöcke werden abgelehnt (kein Absturz im PDF)", () => {
  const good = makePng();
  // IDAT-Inhalt durch Müll ersetzen (CRC passend neu berechnet) — früher angenommen, dann stürzte
  // pdfkit/png-js beim PDF-Abruf asynchron ab.
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(10, 0); ihdr.writeUInt32BE(10, 4); ihdr[8] = 8; ihdr[9] = 6;
  const garbage = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", Buffer.from("garbage-not-zlib")), chunk("IEND", Buffer.alloc(0))]);
  assert.ok(parseSignaturePng(dataUrl(garbage)).error);
  // Falsches Filter-Byte in einer Zeile
  const raw = Buffer.alloc(10 * (1 + 10 * 4)); raw[0] = 9;
  const badFilter = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  assert.ok(parseSignaturePng(dataUrl(badFilter)).error);
  // CRC kaputt
  const flipped = Buffer.from(good); flipped[33 - 1] ^= 0xff;
  assert.ok(parseSignaturePng(dataUrl(flipped)).error);
  // Zu breit
  assert.match(parseSignaturePng(dataUrl(makePng(2000, 10))).error, /Bildgröße/);
  // Gültiges bleibt gültig
  assert.ok(!parseSignaturePng(dataUrl(good)).error);
});
