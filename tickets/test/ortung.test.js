// Ortung: Gerät einrichten (Token nur als Hash, OwnTracks-Link), Orte aus dem Kundenstamm + Geokodierung,
// OwnTracks-Meldungen (Bereiche, Ankunft/Abfahrt, Vorbeifahrt, Rückfall über inrids, Pause), Besuche buchen
// (vorhandenes und neues Ticket, Reisezeiten), Sichtbarkeit und Löschen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-ortung-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.BRAND_NAME = "Beispiel IT";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET"]) delete process.env[k];

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const O = require("../lib/ortung");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins" };
const OTHER = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.berg", "X-Authentik-Name": "Ben Berg", "X-Authentik-Groups": "admins" };
const CADDY = { "X-Internal-Auth": "test" };

// Büro in Ulm, Kunde A ~6 km entfernt, Kunde B ~25 km.
const OFFICE = { lat: 48.3984, lon: 9.9916 };
const CENTRAL = [
  { id: "c-a", name: "Musterbau GmbH", street: "Hauptstraße 1", zip: "89073", city: "Ulm", country: "DE" },
  { id: "c-b", name: "Praxis Beispiel", street: "Marktplatz 2", zip: "89231", city: "Neu-Ulm" },
  { id: "c-ohne", name: "Ohne Adresse GmbH" },
];
const GEO = { "Hauptstraße 1, 89073 Ulm": { lat: 48.4400, lon: 10.0500 }, "Marktplatz 2, 89231 Neu-Ulm": { lat: 48.2000, lon: 10.2000 } };
const geocodeCalls = [];
async function fakeFetch(url, opts) {
  const u = new URL(url);
  geocodeCalls.push({ q: u.searchParams.get("q"), agent: opts && opts.headers && opts.headers["User-Agent"] });
  const hit = GEO[u.searchParams.get("q")];
  return { ok: true, status: 200, json: async () => (hit ? [{ lat: String(hit.lat), lon: String(hit.lon) }] : []) };
}

let app, server, base, db;
let custA, custB, ticketA;
let token;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const h = { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) };
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const basic = (user, pass) => ({ ...CADDY, Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` });
const ot = (msg, user = "a.schmidt", pass = token) => call("POST", "/api/public/ortung/owntracks", { body: msg, headers: basic(user, pass) });
const sec = (ms) => Math.floor(ms / 1000);
let placeA, placeB, office;
// Vor 6 h, sicher innerhalb der 7-Tage-Grenze. Die Besuche des Tests reichen bis etwa T0 + 4 h und müssen
// in Berlin am selben Kalendertag liegen (Von–Bis gibt es nur ohne Tageswechsel) — läuft die Suite in der
// Nacht, rückt T0 deshalb weitere 6 h zurück.
const berlinHour = (ms) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));
const T0 = (() => {
  const t = Date.now() - 6 * 3600000;
  return berlinHour(t) >= 19 ? t - 6 * 3600000 : t;
})();
const min = (n) => T0 + n * 60000;
const trans = (event, place, atMs, extra = {}) => ot({ _type: "transition", event, rid: O.ridOf(place.id), desc: place.label, tst: sec(atMs), lat: place.lat, lon: place.lon, acc: 20, tid: "AS", t: "c", ...extra });

before(async () => {
  app = createApp({ ortungTimers: false, ortungFetch: fakeFetch, ortungCustomersFetch: async () => CENTRAL });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: OTHER });
  custA = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  custB = (await call("POST", "/api/customers", { body: { name: "Praxis Beispiel" } })).data.id;
  db.prepare("UPDATE customers SET central_id = 'c-a' WHERE id = ?").run(custA);
  db.prepare("UPDATE customers SET central_id = 'c-b' WHERE id = ?").run(custB);
  ticketA = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Drucker im Empfang", priority: "normal" } })).data.id;
  assert.ok(ticketA, "Testticket");
});
after(() => server && server.close());

test("Hilfen: Entfernung, Schätzung, Vorschlag, Bereichskennung", () => {
  const d = O.distanceKm(OFFICE.lat, OFFICE.lon, 48.44, 10.05);
  assert.ok(d > 5 && d < 7, `~6 km, war ${d}`);
  assert.equal(O.roadKm(10), 13);
  assert.equal(O.estimateMinutes(50), 65);
  assert.deepEqual(O.suggestTravel(20, 10).source, "gemessen");
  assert.equal(O.suggestTravel(120, 10).source, "schaetzung", "deutlich länger als die Strecke → Schätzung");
  assert.equal(O.placeIdOfRid("emha-12"), 12);
  assert.equal(O.placeIdOfRid("fremd-12"), null);
  assert.equal(O.addressOf({ street: "X 1" }), null, "ohne PLZ/Ort keine Adresse");
});

test("Büro: ohne eigene Adresse gilt die Firmenanschrift aus settings › Unternehmen", async () => {
  const settings = require("../lib/settings");
  GEO["Firmenweg 3, 89073 Ulm"] = { lat: 48.401, lon: 9.99 };
  settings.setCompanySnapshot(db, { at: Date.now(), calendar: null, signature: "", address: { street: "Firmenweg 3", zip: "89073", city: "Ulm", country: "Deutschland" } });
  const got = await call("GET", "/api/settings/ortung");
  assert.equal(got.status, 200, JSON.stringify(got.data));
  assert.equal(got.data.companyAddress, "Firmenweg 3, 89073 Ulm");
  assert.equal(got.data.settings.officeAddress, "");
  assert.equal(got.data.office.address, "Firmenweg 3, 89073 Ulm");
  assert.equal(got.data.office.status, "ok");
  // Eigene Adresse weicht ab (die Koordinaten-Variante folgt im nächsten Test)
  const own = await call("PUT", "/api/settings/ortung", { body: { officeAddress: "Bürostraße 1, 89073 Ulm" } });
  assert.equal(own.data.office.address, "Bürostraße 1, 89073 Ulm");
  // Wieder leer → zurück zur Firmenanschrift
  const back = await call("PUT", "/api/settings/ortung", { body: { officeAddress: "" } });
  assert.equal(back.data.office.address, "Firmenweg 3, 89073 Ulm");
});

test("Verwaltung: Büro von Hand, Orte aus dem Kundenstamm, Geokodierung", async () => {
  const bad = await call("PUT", "/api/settings/ortung", { body: { radiusM: 5 } });
  assert.equal(bad.status, 400);
  const put = await call("PUT", "/api/settings/ortung", { body: { officeAddress: "Bürostraße 1, 89073 Ulm", officeLat: OFFICE.lat, officeLon: OFFICE.lon, minStayMin: 5 } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.office.status, "ok");
  assert.equal(put.data.office.source, "manual");

  const sync = await call("POST", "/api/settings/ortung/sync");
  assert.equal(sync.status, 200, JSON.stringify(sync.data));
  assert.equal(sync.data.added, 3);
  assert.equal(sync.data.geocoded.ok, 2);
  assert.ok(geocodeCalls.every((c) => c.agent && !/@/.test(c.agent)), "kein Kontakt im User-Agent");

  const list = await call("GET", "/api/settings/ortung");
  const byLabel = Object.fromEntries(list.data.places.map((p) => [p.label, p]));
  assert.equal(byLabel["Musterbau GmbH"].status, "ok");
  assert.equal(byLabel["Ohne Adresse GmbH"].status, "no_address");
  placeA = db.prepare("SELECT * FROM ortung_places WHERE central_id = 'c-a'").get();
  placeB = db.prepare("SELECT * FROM ortung_places WHERE central_id = 'c-b'").get();
  office = db.prepare("SELECT * FROM ortung_places WHERE kind = 'office'").get();

  // Von Hand korrigieren und zurücksetzen
  const fix = await call("PATCH", `/api/settings/ortung/places/${placeB.id}`, { body: { lat: 48.2001, lon: 10.2001, radiusM: 200 } });
  assert.equal(fix.data.place.source, "manual");
  assert.equal(fix.data.place.radiusM, 200);
  placeB = db.prepare("SELECT * FROM ortung_places WHERE id = ?").get(placeB.id);
  // Ein erneuter Abgleich mit gleicher Adresse lässt die Hand-Koordinaten stehen.
  await call("POST", "/api/settings/ortung/sync");
  assert.equal(db.prepare("SELECT lat FROM ortung_places WHERE id = ?").get(placeB.id).lat, 48.2001);

  // Ohne Recht keine Verwaltung
  const nope = await call("GET", "/api/settings/ortung", { headers: { ...OTHER, "X-Authentik-Groups": "" } });
  assert.equal(nope.status, 403);
});

test("Gerät einrichten: Token einmal im Klartext, gespeichert nur als Hash, Link für OwnTracks", async () => {
  const r = await call("POST", "/api/ortung/me/device");
  assert.equal(r.status, 201, JSON.stringify(r.data));
  token = r.data.token;
  assert.match(token, /^ot_/);
  assert.equal(r.data.endpoint, "https://tickets.example.test/api/public/ortung/owntracks");
  assert.match(r.data.link, /^owntracks:\/\/\/config\?inline=/);
  const cfg = JSON.parse(Buffer.from(decodeURIComponent(r.data.link.split("inline=")[1]), "base64").toString("utf8"));
  assert.equal(cfg._type, "configuration");
  assert.equal(cfg.mode, 3);
  assert.equal(cfg.password, token);
  assert.equal(cfg.cmd, true);
  assert.equal(cfg.tid, "AS");
  assert.ok(cfg.waypoints.some((w) => w.desc === "Büro"));
  const row = db.prepare("SELECT * FROM ortung_devices WHERE username = 'a.schmidt'").get();
  assert.equal(row.token_hash, O.hashToken(token));
  assert.ok(!JSON.stringify(row).includes(token), "Token nie im Klartext gespeichert");
  const me = await call("GET", "/api/ortung/me");
  assert.ok(me.data.device);
  assert.equal(me.data.device.paused, false);
  assert.equal(me.data.officeReady, true);
});

test("OwnTracks: ohne/falsche Anmeldung 401, Standort liefert die Bereiche (nächste zuerst, Büro immer)", async () => {
  assert.equal((await call("POST", "/api/public/ortung/owntracks", { body: { _type: "location" }, headers: CADDY })).status, 401);
  assert.equal((await ot({ _type: "location" }, "a.schmidt", "ot_falsch")).status, 401);
  assert.equal((await ot({ _type: "location" }, "b.berg", token)).status, 401, "Token passt nur zum eigenen Namen");
  const r = await ot({ _type: "location", lat: OFFICE.lat, lon: OFFICE.lon, tst: sec(min(-5)), acc: 10, tid: "AS" });
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].action, "setWaypoints");
  const wps = r.data[0].waypoints.waypoints;
  assert.equal(wps[0].desc, "Büro");
  assert.deepEqual(wps.slice(1).map((w) => w.desc), ["Musterbau GmbH", "Praxis Beispiel"]);
  assert.equal(wps.find((w) => w.desc === "Praxis Beispiel").rad, 200);
  assert.equal(new Set(wps.map((w) => w.tst)).size, wps.length, "tst je Bereich eindeutig (OwnTracks erkennt Bereiche daran)");
  // Unverändert → keine erneute Liste, auch nicht bei mehreren Meldungen auf einmal
  const again = await ot([{ _type: "location", lat: OFFICE.lat, lon: OFFICE.lon, tst: sec(min(-4)), acc: 10 }, { _type: "location", lat: OFFICE.lat, lon: OFFICE.lon, tst: sec(min(-3)), acc: 10 }]);
  assert.deepEqual(again.data, []);
  // Keine Spur: nur die letzte Position steht am Gerät.
  const cols = db.prepare("PRAGMA table_info(ortung_devices)").all().map((c) => c.name);
  assert.ok(cols.includes("last_lat") && !db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'ortung_positions%'").get());
});

test("Fahrt Büro → Kunde → Büro ergibt einen offenen Besuch mit Anfahrt und Rückfahrt", async () => {
  await trans("leave", office, min(0));
  await trans("enter", placeA, min(20));
  let v = db.prepare("SELECT * FROM ortung_visits WHERE username = 'a.schmidt' ORDER BY id DESC").get();
  assert.equal(v.status, "onsite");
  assert.equal(v.travel_from_label, "Büro");
  assert.equal(v.travel_start_at, sec(min(0)) * 1000);
  // doppelte Ankunft ändert nichts
  await trans("enter", placeA, min(21));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits").get().n, 1);
  await trans("leave", placeA, min(95));
  await trans("enter", office, min(118));
  v = db.prepare("SELECT * FROM ortung_visits WHERE id = ?").get(v.id);
  assert.equal(v.status, "open");
  assert.equal(v.return_to_label, "Büro");

  const list = await call("GET", "/api/ortung/visits");
  const out = list.data.visits.find((x) => x.id === v.id);
  assert.equal(out.customerName, "Musterbau GmbH");
  assert.equal(out.stayMinutes, 75);
  assert.equal(out.travel.measured, 20);
  assert.equal(out.travel.source, "gemessen");
  assert.ok(out.travel.km > 6 && out.travel.km < 10);
  assert.equal(out.returnTravel.measured, 23);
  // Fremde sehen den Besuch nicht
  const other = await call("GET", "/api/ortung/visits", { headers: OTHER });
  assert.equal(other.data.visits.length, 0);
  assert.equal((await call("GET", `/api/ortung/visits/${v.id}/tickets`, { headers: OTHER })).status, 404);
});

test("Vorbeifahrt (kürzer als Mindestaufenthalt) ist kein Besuch, die Fahrt läuft weiter", async () => {
  await trans("leave", office, min(130));
  await trans("enter", placeA, min(140));
  await trans("leave", placeA, min(142));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits WHERE status IN ('onsite','open') AND arrived_at >= ?").get(min(130)).n, 0);
  await trans("enter", placeB, min(165));
  const v = db.prepare("SELECT * FROM ortung_visits WHERE place_id = ? ORDER BY id DESC").get(placeB.id);
  assert.equal(v.travel_from_label, "Büro", "die Fahrt begann im Büro, nicht beim kurz gestreiften Kunden");
  assert.equal(v.travel_start_at, sec(min(130)) * 1000);
});

test("Rückfall über inrids: Abfahrt ohne Bereichsereignis wird aus dem Standort erkannt", async () => {
  // Handy steht bei Kunde B (onsite seit min 165); ein Standort außerhalb aller Bereiche beendet den Besuch.
  await ot({ _type: "location", lat: 48.30, lon: 10.10, tst: sec(min(200)), acc: 30, inrids: [] });
  const v = db.prepare("SELECT * FROM ortung_visits WHERE place_id = ? ORDER BY id DESC").get(placeB.id);
  assert.equal(v.status, "open");
  assert.equal(v.left_at, sec(min(200)) * 1000);
  // OwnTracks lässt inrids weg, wenn das Handy in keinem Bereich ist: fehlend = leer (das Gerät schickte inrids schon).
  await ot({ _type: "location", lat: placeA.lat, lon: placeA.lon, tst: sec(min(202)), acc: 20, inrids: [O.ridOf(placeA.id)] });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits WHERE status = 'onsite' AND place_id = ?").get(placeA.id).n, 1);
  await ot({ _type: "location", lat: 48.30, lon: 10.10, tst: sec(min(209)), acc: 20 });
  const a2 = db.prepare("SELECT * FROM ortung_visits WHERE place_id = ? AND arrived_at = ?").get(placeA.id, sec(min(202)) * 1000);
  assert.equal(a2.status, "open");
  db.prepare("DELETE FROM ortung_visits WHERE id = ?").run(a2.id);
  // Ungenaue Positionen zählen nicht
  await ot({ _type: "location", lat: placeA.lat, lon: placeA.lon, tst: sec(min(210)), acc: 2000, inrids: [O.ridOf(placeA.id)] });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits WHERE status = 'onsite'").get().n, 0);
});

test("Buchen auf ein vorhandenes Ticket: Vor-Ort-Tätigkeit + Anfahrt + Rückfahrt (RZ), danach erledigt", async () => {
  const v = (await call("GET", "/api/ortung/visits")).data.visits.find((x) => x.customerId === custA);
  const tickets = await call("GET", `/api/ortung/visits/${v.id}/tickets`);
  assert.deepEqual(tickets.data.tickets.map((t) => t.id), [ticketA]);
  const bad = await call("POST", `/api/ortung/visits/${v.id}/book`, { body: { ticketId: ticketA, minutes: 75 } });
  assert.equal(bad.status, 400, "Beschreibung ist Pflicht");
  const wrong = await call("POST", `/api/ortung/visits/${v.id}/book`, { body: { ticketId: 999999, minutes: 75, description: "x" } });
  assert.equal(wrong.status, 400);
  const r = await call("POST", `/api/ortung/visits/${v.id}/book`, {
    body: { ticketId: ticketA, minutes: 75, description: "Drucker getauscht", travel: { minutes: 20, km: 8.1, travelMode: "pkw" }, returnTravel: { minutes: 23, km: 8.1, travelMode: "pkw" } },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const entries = db.prepare("SELECT * FROM time_entries WHERE ticket_id = ? ORDER BY id").all(ticketA);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].location, "vor_ort");
  assert.equal(entries[0].minutes, 75);
  assert.ok(entries[0].started_at && entries[0].ended_at, "Von–Bis aus Ankunft und Abfahrt");
  assert.equal(entries[1].activity_type, "RZ");
  assert.equal(entries[1].km, 8.1);
  assert.match(entries[1].description, /Anfahrt von Büro/);
  assert.match(entries[2].description, /Rückfahrt/);
  assert.equal(db.prepare("SELECT status FROM ortung_visits WHERE id = ?").get(v.id).status, "booked");
  assert.equal((await call("POST", `/api/ortung/visits/${v.id}/book`, { body: { ticketId: ticketA, minutes: 75, description: "x" } })).status, 409);
  const done = await call("GET", "/api/ortung/visits?status=erledigt");
  assert.equal(done.data.visits[0].ticketId, ticketA);
});

test("Buchen mit neuem Ticket; Verwerfen", async () => {
  const v = (await call("GET", "/api/ortung/visits")).data.visits.find((x) => x.customerId === custB);
  const r = await call("POST", `/api/ortung/visits/${v.id}/book`, { body: { newTicketTitle: "Server-Wartung vor Ort", minutes: 30, description: "Updates eingespielt" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.created, true);
  const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(r.data.ticketId);
  assert.equal(t.customer_id, custB);
  assert.equal(t.assignee, "a.schmidt");
  const e = db.prepare("SELECT * FROM time_entries WHERE ticket_id = ?").all(t.id);
  assert.equal(e.length, 1);
  assert.equal(e[0].started_at, null, "Minuten weichen vom Aufenthalt ab → kein Von–Bis");

  // Ein weiterer Besuch, verworfen
  await trans("enter", placeA, min(240));
  await trans("leave", placeA, min(260));
  const w = (await call("GET", "/api/ortung/visits")).data.visits[0];
  assert.equal((await call("POST", `/api/ortung/visits/${w.id}/dismiss`)).status, 200);
  assert.equal(db.prepare("SELECT status FROM ortung_visits WHERE id = ?").get(w.id).status, "dismissed");
  assert.equal((await call("GET", "/api/ortung/visits")).data.visits.length, 0);
});

test("Pause verwirft Meldungen, neues Token sperrt das alte, Löschen nimmt Gerät und offene Besuche", async () => {
  assert.equal((await call("PUT", "/api/ortung/me/pause", { body: { paused: "ja" } })).status, 400);
  assert.equal((await call("PUT", "/api/ortung/me/pause", { body: { paused: true } })).data.device.paused, true);
  const before = db.prepare("SELECT COUNT(*) AS n FROM ortung_visits").get().n;
  await trans("enter", placeA, min(300));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits").get().n, before, "in der Pause entsteht nichts");
  await call("PUT", "/api/ortung/me/pause", { body: { paused: false } });

  const old = token;
  token = (await call("POST", "/api/ortung/me/device")).data.token;
  assert.equal((await ot({ _type: "location" }, "a.schmidt", old)).status, 401);
  assert.equal((await ot({ _type: "location", tst: sec(min(310)) })).status, 200);

  await trans("enter", placeA, min(320));
  const del = await call("DELETE", "/api/ortung/me/device");
  assert.equal(del.data.devices, 1);
  assert.ok(del.data.visits >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits WHERE status IN ('onsite','open','dismissed')").get().n, 0);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM ortung_visits WHERE status = 'booked'").get().n >= 2, "gebuchte Besuche bleiben (Beleg der Zeiten)");
  assert.equal((await ot({ _type: "location" })).status, 401);
});

test("Fehlversuche je IP werden gebremst", async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await ot({ _type: "location" }, "x", "ot_nix");
  assert.equal(last.status, 429);
});
