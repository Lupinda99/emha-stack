// Disposition: Konfliktlogik (Überschneidung, Abwesenheit/Vertretung, Geschäftszeit), Ticketliste
// „zu planende Tickets", Verschieben-API mit Rechten und genau einer Benachrichtigung, und der
// ICS-Abo-Link (Format nach RFC 5545 mit VTIMEZONE Europe/Berlin, Escaping, Schlüsselprüfung,
// Widerruf, Rate-Limit). Ohne Netz; die Abwesenheiten kommen über einen untergeschobenen profile-Client.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-dispatch-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.TICKETS_TZ = "Europe/Berlin";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.ICAL_FAIL_MAX = "5";
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const APPT = require("../lib/appointments");
const DISPATCH = require("../lib/dispatch");
const ICAL = require("../lib/ical");
const BC = require("@emha/stack-core/business-calendar");
const CORE = require("../public/dispatch-core");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const BERND = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Bernd Keller", "X-Authentik-Email": "b@example", "X-Authentik-Groups": "tool-tickets" };
const CARLA = { "X-Internal-Auth": "test", "X-Authentik-Username": "c.wolf", "X-Authentik-Name": "Carla Wolf", "X-Authentik-Email": "c@example", "X-Authentik-Groups": "tool-tickets" };
const PUBLIC = { "X-Internal-Auth": "test" }; // so kommt eine Anfrage ohne SSO über Caddy (@public) an

const H = 3600 * 1000;
const MON = APPT.zonedDayStart("2026-09-28"); // Sommerzeit, UTC+2
let server;
let base;
let db;
let customerId;

async function call(method, url, body, headers = ADMIN) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers, text };
}
async function newTicket(extra = {}) {
  const r = await call("POST", "/api/tickets", { customerId, title: extra.title || "Test", priority: "normal", ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
async function newAppt(ticketId, extra = {}, headers = ADMIN) {
  const r = await call("POST", `/api/tickets/${ticketId}/appointments`, { username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 11 * H, location: "vor_ort", ...extra }, headers);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.appointment;
}

before(async () => {
  const profileClient = {
    absences: async () => new Map([["c.wolf", { von: "2026-09-29", bis: "2026-10-02", vertreter: "b.keller", vertreterName: "Bernd Keller" }]]),
    phones: async () => ({ telefon: "", mobil: "" }),
  };
  const app = createApp({ profileClient });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me", null, ADMIN);
  await call("GET", "/api/me", null, BERND);
  await call("GET", "/api/me", null, CARLA);
  customerId = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Bau, Müller; Söhne GmbH", Date.now()).lastInsertRowid;
});
after(() => server.close());

// --- Konfliktlogik (rein) --------------------------------------------------------------------------
const day = (iso, windows, freeLabel = null) => ({ iso, fromMs: APPT.zonedDayStart(iso), toMs: APPT.zonedDayStart(APPT.addDays(iso, 1)), windows, freeLabel });

test("Konflikt: Überschneidung derselben Person, abgesagte und eigene Id zählen nicht", () => {
  const appts = [
    { id: 1, username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 11 * H, status: "geplant", ticketLabel: "T-1" },
    { id: 2, username: "b.keller", startsAt: MON + 13 * H, endsAt: MON + 14 * H, status: "abgesagt", ticketLabel: "T-2" },
    { id: 3, username: "c.wolf", startsAt: MON + 9 * H, endsAt: MON + 11 * H, status: "geplant", ticketLabel: "T-3" },
  ];
  const fmt = (ts) => `${Math.round((ts - MON) / H)}h`;
  const hit = CORE.analyze({ username: "b.keller", startsAt: MON + 10 * H, endsAt: MON + 12 * H }, { appts, fmtClock: fmt });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].kind, "ueberschneidung");
  assert.match(hit[0].text, /Überschneidung mit einem Termin \(T-1 9h–11h\)/);
  // Ende = Beginn des anderen: keine Überschneidung
  assert.deepEqual(CORE.analyze({ username: "b.keller", startsAt: MON + 11 * H, endsAt: MON + 12 * H }, { appts }), []);
  // abgesagter Termin blockiert nichts; eigene Id wird ausgenommen
  assert.deepEqual(CORE.analyze({ username: "b.keller", startsAt: MON + 13 * H, endsAt: MON + 14 * H }, { appts }), []);
  assert.deepEqual(CORE.analyze({ username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 11 * H, excludeId: 1 }, { appts }), []);
});

test("Konflikt: Abwesenheit mit und ohne Vertretung", () => {
  const absences = { "c.wolf": { von: "2026-09-29", bis: "2026-10-02", fromMs: APPT.zonedDayStart("2026-09-29"), toMs: APPT.zonedDayStart("2026-10-03"), vertreter: "b.keller", vertreterName: "Bernd Keller" } };
  const inside = CORE.analyze({ username: "c.wolf", startsAt: MON + 33 * H, endsAt: MON + 34 * H }, { absences });
  assert.equal(inside[0].kind, "abwesend");
  assert.match(inside[0].text, /Abwesend 29\.09\.–02\.10\., Vertretung: Bernd Keller/);
  absences["c.wolf"].vertreterName = null;
  absences["c.wolf"].vertreter = null;
  assert.match(CORE.analyze({ username: "c.wolf", startsAt: MON + 33 * H, endsAt: MON + 34 * H }, { absences })[0].text, /keine Vertretung eingetragen/);
  // Vorher und nachher: nichts; andere Person: nichts
  assert.deepEqual(CORE.analyze({ username: "c.wolf", startsAt: MON + 9 * H, endsAt: MON + 10 * H }, { absences }), []);
  assert.deepEqual(CORE.analyze({ username: "c.wolf", startsAt: APPT.zonedDayStart("2026-10-03") + 9 * H, endsAt: APPT.zonedDayStart("2026-10-03") + 10 * H }, { absences }), []);
  assert.deepEqual(CORE.analyze({ username: "b.keller", startsAt: MON + 33 * H, endsAt: MON + 34 * H }, { absences }), []);
});

test("Konflikt: außerhalb der Geschäftszeit, Feiertag, unbekannter Bereich", () => {
  const d = MON;
  const days = [day("2026-09-28", [[d + 8 * H, d + 12 * H], [d + 13 * H, d + 17 * H]]), day("2026-09-29", [], "Feiertag: Testtag")];
  const w = (a, b, at = d) => CORE.analyze({ username: "b.keller", startsAt: at + a * H, endsAt: at + b * H }, { days });
  assert.deepEqual(w(9, 11), []);
  assert.equal(w(11, 14)[0].kind, "ausserhalb", "über die Mittagspause");
  assert.equal(w(16, 18)[0].kind, "ausserhalb", "ragt über Feierabend");
  assert.equal(w(6, 7)[0].kind, "ausserhalb");
  assert.match(w(9, 10, d + 24 * H)[0].text, /Außerhalb der Geschäftszeit \(Feiertag: Testtag\)/);
  // Termin jenseits der bekannten Tage oder ohne Tage: nichts behaupten
  assert.deepEqual(w(9, 10, d + 72 * H), []);
  assert.deepEqual(CORE.analyze({ username: "b.keller", startsAt: d + 9 * H, endsAt: d + 10 * H }, { days: [] }), []);
  assert.deepEqual(CORE.mergeWindows([[5, 8], [1, 3], [3, 4], [9, 9]]), [[1, 4], [5, 8]]);
  assert.equal(CORE.coveredBy(1, 4, [[1, 3], [3, 4]]), true);
  assert.equal(CORE.coveredBy(1, 5, [[1, 4], [5, 8]]), false);
});

test("Konflikt: Bahnen für überlappende Blöcke, Raster, Kurztext", () => {
  const { lane, count } = CORE.assignLanes([{ id: 1, startsAt: 0, endsAt: 10 }, { id: 2, startsAt: 5, endsAt: 15 }, { id: 3, startsAt: 10, endsAt: 20 }]);
  assert.equal(count, 2);
  assert.deepEqual([lane.get(1), lane.get(2), lane.get(3)], [0, 1, 0]);
  assert.equal(CORE.snap(MON + 9 * H + 7 * 60000, 15), MON + 9 * H);
  assert.equal(CORE.snap(MON + 9 * H + 8 * 60000, 15), MON + 9 * H + 15 * 60000);
  assert.equal(CORE.shortDay("2026-10-03"), "03.10.");
  assert.equal(CORE.summarize([{ text: "A" }, { text: "B" }]), "! A · ! B");
});

test("Tage des Betriebs: Geschäftsfenster in UTC, Feiertag, Wochenende, Kalender ohne Zeiten", () => {
  const cal = BC.defaultCalendar();
  const infos = DISPATCH.dayInfos(cal, "2026-09-28", "2026-10-04");
  assert.equal(infos.length, 7);
  assert.deepEqual(infos[0].windows[0], [Date.UTC(2026, 8, 28, 6), Date.UTC(2026, 8, 28, 15)], "Mo 08–17 Uhr Sommerzeit");
  assert.equal(infos[0].freeLabel, null);
  assert.match(infos[5].freeLabel, /^Feiertag: /, "3.10. Tag der Deutschen Einheit");
  assert.equal(infos[6].freeLabel, "Wochenende");
  assert.equal(infos[0].fromMs, MON);
  const none = { ...cal, hours: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] } };
  assert.deepEqual(DISPATCH.dayInfos(none, "2026-09-28", "2026-09-29"), []);
});

test("Zeilen der Tafel: Ticketrechte filtern, gesperrte Rechteverwaltung lässt alle drin", async () => {
  db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES ('x.rein', 'Rein Lesend', 'x@example', 1)").run();
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, priority, assignee, created_at, updated_at) VALUES ((SELECT COALESCE(MAX(number),1000)+1 FROM tickets), ?, 'Zeilen', 'offen', 'normal', 'x.rein', 1, 1)").run(customerId);
  const args = { from: "2030-01-07", to: "2030-01-13", me: "a.schmidt", names: new Map(), isLocked: (a) => a.locked };
  const names = (list) => list.map((t) => t.username);
  const filtered = await DISPATCH.technicians(db, { ...args, permsFor: async () => ({ permissions: new Set(["tickets.anlegen"]), locked: false }) });
  assert.ok(names(filtered).includes("a.schmidt"), "ich selbst bleibe immer");
  assert.ok(!names(filtered).includes("x.rein"), "ohne tickets.bearbeiten/planen keine Zeile");
  const allowed = await DISPATCH.technicians(db, { ...args, permsFor: async () => ({ permissions: new Set(["tickets.planen"]), locked: false }) });
  assert.ok(names(allowed).includes("x.rein"));
  const locked = await DISPATCH.technicians(db, { ...args, permsFor: async () => ({ permissions: new Set(), locked: true }) });
  assert.ok(names(locked).includes("x.rein"), "gesperrte Rechteverwaltung: lieber eine Zeile zu viel");
  assert.ok(locked.find((t) => t.username === "a.schmidt").isMe);
});

// --- ICS: Format ------------------------------------------------------------------------------------
test("ICS: Maskierung und Faltung auf 75 Oktette (nie mitten im UTF-8-Zeichen)", () => {
  assert.equal(ICAL.escapeText("a,b;c\\d\ne\r\nf"), "a\\,b\\;c\\\\d\\ne\\nf");
  assert.equal(ICAL.escapeText("x\u0000y\u0007z"), "xyz", "Steuerzeichen fallen weg");
  const long = "Ä".repeat(60) + "😀".repeat(20);
  const folded = ICAL.foldLine(`SUMMARY:${long}`);
  const lines = folded.split("\r\n");
  assert.ok(lines.length > 2);
  for (const l of lines) assert.ok(Buffer.byteLength(l, "utf8") <= 75, `Zeile zu lang: ${Buffer.byteLength(l, "utf8")}`);
  assert.ok(lines.slice(1).every((l) => l.startsWith(" ")));
  assert.equal(folded.replace(/\r\n /g, ""), `SUMMARY:${long}`);
  assert.equal(ICAL.foldLine("kurz"), "kurz");
});

test("ICS: Kalender mit VTIMEZONE Europe/Berlin, Ortszeit, Sommer-/Winterzeit, ohne Notiz", () => {
  const ev = (id, startsAt, endsAt, extra = {}) => ({
    id, startsAt, endsAt, updatedAt: Date.UTC(2026, 8, 25, 10, 0, 0), summary: "T-1 Drucker, kaputt; dringend (Bau, Müller; Söhne GmbH)",
    location: "Vor Ort: Bau, Müller; Söhne GmbH", description: "Ticket: https://x.test/#/tickets/1", url: "https://x.test/#/tickets/1", ...extra,
  });
  const winter = APPT.zonedDayStart("2026-12-07") + 9 * H;
  const dst = APPT.zonedDayStart("2026-10-25") + 5 * H; // 00:00 MESZ + 5 h = 04:00 MEZ (Tag mit 25 Stunden)
  const ics = ICAL.buildCalendar({ name: "Einsätze Anna, Schmidt", events: [ev(7, MON + 9 * H, MON + 11 * H), ev(8, winter, winter + H), ev(9, dst, dst + H, { location: null, description: null })], now: Date.UTC(2026, 8, 26), uidDomain: "tickets.example.test" });
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/(^|[^\r])\n/.test(ics), "nur CRLF");
  for (const l of ics.split("\r\n")) assert.ok(Buffer.byteLength(l, "utf8") <= 75, `Zeile zu lang: ${l}`);
  const flat = ics.replace(/\r\n /g, "");
  assert.match(flat, /BEGIN:VTIMEZONE\r\nTZID:Europe\/Berlin\r\n/);
  assert.match(flat, /BEGIN:DAYLIGHT\r\nTZOFFSETFROM:\+0100\r\nTZOFFSETTO:\+0200\r\nTZNAME:CEST\r\nDTSTART:19700329T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT/);
  assert.match(flat, /BEGIN:STANDARD\r\nTZOFFSETFROM:\+0200\r\nTZOFFSETTO:\+0100\r\nTZNAME:CET\r\nDTSTART:19701025T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nEND:VTIMEZONE/);
  assert.match(flat, /X-WR-CALNAME:Einsätze Anna\\, Schmidt\r\n/);
  assert.match(flat, /DTSTART;TZID=Europe\/Berlin:20260928T090000\r\nDTEND;TZID=Europe\/Berlin:20260928T110000\r\n/);
  assert.match(flat, /DTSTART;TZID=Europe\/Berlin:20261207T090000\r\n/, "Winterzeit");
  assert.match(flat, /DTSTART;TZID=Europe\/Berlin:20261025T040000\r\nDTEND;TZID=Europe\/Berlin:20261025T050000\r\n/, "über die Umstellung");
  assert.match(flat, /SUMMARY:T-1 Drucker\\, kaputt\\; dringend \(Bau\\, Müller\\; Söhne GmbH\)\r\n/);
  assert.match(flat, /LOCATION:Vor Ort: Bau\\, Müller\\; Söhne GmbH\r\n/);
  assert.match(flat, /UID:appt-7@tickets\.example\.test\r\n/);
  assert.match(flat, /DTSTAMP:20260925T100000Z\r\n/);
  assert.equal((flat.match(/^BEGIN:VEVENT$/gm) || []).length, 3);
  assert.equal((flat.match(/^END:VEVENT$/gm) || []).length, 3);
  assert.equal((flat.match(/^BEGIN:/gm) || []).length, (flat.match(/^END:/gm) || []).length);
  assert.equal((flat.match(/^LOCATION:/gm) || []).length, 2, "ohne Ort keine LOCATION-Zeile");
});

// --- Schlüssel ---------------------------------------------------------------------------------------
test("Schlüssel: Format, nur der Hash liegt in der Datenbank, Ersetzen und Widerruf", () => {
  const k = ICAL.newKey();
  assert.match(k, ICAL.KEY_RE);
  assert.notEqual(ICAL.newKey(), k);
  assert.equal(ICAL.keyFromParam(`${k}.ics`), k);
  assert.equal(ICAL.keyFromParam(k), k);
  for (const bad of ["", "abc", `${k.slice(0, -1)}.ics`, `${k}x`, `ics_${"!".repeat(43)}`, null, undefined, `../${k}`, `${k}/../x`]) assert.equal(ICAL.keyFromParam(bad), null, String(bad));
  const key1 = ICAL.createFeed(db, "feed.user", 1000);
  assert.equal(ICAL.usernameForKey(db, key1), "feed.user");
  const row = db.prepare("SELECT * FROM ical_feeds WHERE username = 'feed.user'").get();
  assert.equal(row.key_hash, ICAL.hashKey(key1));
  assert.ok(!JSON.stringify(row).includes(key1), "Klartext nie in der Datenbank");
  assert.match(row.key_hint, /^ics_.{3}….{3}$/);
  const key2 = ICAL.createFeed(db, "feed.user", 2000);
  assert.equal(ICAL.usernameForKey(db, key1), null, "der alte Schlüssel ist sofort ungültig");
  assert.equal(ICAL.usernameForKey(db, key2), "feed.user");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ical_feeds WHERE username = 'feed.user'").get().n, 1, "höchstens ein Link je Person");
  assert.equal(ICAL.revokeFeed(db, "feed.user"), true);
  assert.equal(ICAL.usernameForKey(db, key2), null);
  assert.equal(ICAL.revokeFeed(db, "feed.user"), false);
  assert.equal(ICAL.usernameForKey(db, ""), null);
});

// --- ICS-Abo über HTTP ----------------------------------------------------------------------------------
async function feed(url, ip) {
  const res = await fetch(base + new URL(url, "http://x").pathname, { headers: { ...PUBLIC, "X-Forwarded-For": ip } });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

test("Abo-Link: Klartext nur einmal, Kalender ohne SSO, nur eigene Termine, keine Notiz, Widerruf und Erneuern", async () => {
  const at = Math.ceil((Date.now() + 2 * 24 * H) / H) * H;
  const t1 = await newTicket({ title: "Drucker, kaputt; dringend" });
  await newAppt(t1, { username: "b.keller", startsAt: at, endsAt: at + 2 * H, note: "Zugangscode 4711" });
  const t2 = await newTicket({ title: "Fremdes Ticket" });
  await newAppt(t2, { username: "c.wolf", startsAt: at, endsAt: at + H });
  const t3 = await newTicket({ title: "Abgesagt" });
  const cancelled = await newAppt(t3, { username: "b.keller", startsAt: at + 5 * H, endsAt: at + 6 * H });

  assert.equal((await call("GET", "/api/ical/feed", null, BERND)).data.exists, false);
  const made = await call("POST", "/api/ical/feed", null, BERND);
  assert.equal(made.status, 201);
  assert.match(made.data.url, /^https:\/\/tickets\.example\.test\/api\/public\/ical\/ics_[A-Za-z0-9_-]{43}\.ics$/);
  assert.equal(made.data.webcal, made.data.url.replace("https:", "webcal:"));
  assert.equal(made.headers.get("cache-control"), "no-store");
  const status = await call("GET", "/api/ical/feed", null, BERND);
  assert.equal(status.data.exists, true);
  assert.ok(!JSON.stringify(status.data).includes(made.data.url.split("/").pop().replace(".ics", "")), "Status verrät den Schlüssel nicht");
  assert.ok(status.data.hint.startsWith("ics_"));

  const r = await feed(made.data.url, "192.0.2.11");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "text/calendar; charset=utf-8");
  assert.match(r.headers.get("x-robots-tag"), /noindex/);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.match(r.text, /BEGIN:VCALENDAR/);
  assert.match(r.text.replace(/\r\n /g, ""), /SUMMARY:T-\d+ Drucker\\, kaputt\\; dringend \(Bau\\, Müller\\; Söhne GmbH\)/);
  assert.match(r.text.replace(/\r\n /g, ""), /LOCATION:Vor Ort: Bau\\, Müller\\; Söhne GmbH/);
  assert.ok(r.text.includes(`#/tickets/${t1}`), "Ticketlink");
  assert.ok(!r.text.includes("Zugangscode"), "die Notiz bleibt draußen");
  assert.ok(!r.text.includes("Fremdes"), "nur eigene Termine");
  assert.equal((r.text.match(/^BEGIN:VEVENT/gm) || []).length, 2, "eigener + der noch nicht abgesagte");
  assert.ok((await feed(made.data.url.replace(/\.ics$/, ""), "192.0.2.11")).status === 200, "auch ohne Endung");

  // Absagen nimmt den Termin aus dem Kalender
  assert.equal((await call("PATCH", `/api/appointments/${cancelled.id}`, { status: "abgesagt" })).status, 200);
  assert.equal(((await feed(made.data.url, "192.0.2.11")).text.match(/^BEGIN:VEVENT/gm) || []).length, 1);

  // falsche und falsch geformte Schlüssel: 404, nichts über den Grund
  assert.equal((await feed(`/api/public/ical/${ICAL.newKey()}.ics`, "192.0.2.12")).status, 404);
  assert.equal((await feed("/api/public/ical/abc.ics", "192.0.2.12")).status, 404);
  assert.equal((await feed("/api/public/ical/x", "192.0.2.12")).status, 404);

  // Erneuern: der alte Link ist tot, der neue lebt; Widerruf: auch der ist tot
  const again = await call("POST", "/api/ical/feed", null, BERND);
  assert.notEqual(again.data.url, made.data.url);
  assert.equal((await feed(made.data.url, "192.0.2.13")).status, 404);
  assert.equal((await feed(again.data.url, "192.0.2.13")).status, 200);
  assert.deepEqual((await call("DELETE", "/api/ical/feed", null, BERND)).data, { ok: true, revoked: true });
  assert.equal((await feed(again.data.url, "192.0.2.13")).status, 404);
  assert.equal((await call("GET", "/api/ical/feed", null, BERND)).data.exists, false);
  // Ohne Benutzer kein Zugang zur Verwaltung des Links; ohne Internal-Auth kein Zugang zu gar nichts
  const anon = await fetch(`${base}/api/ical/feed`, { headers: { "X-Internal-Auth": "test" } });
  assert.equal(anon.status, 400);
  assert.equal((await fetch(`${base}/api/public/ical/${again.data.url.split("/").pop()}`)).status, 403);
});

test("Abo-Link: nur falsch geformte Schlüssel zählen für die Sperre — gültig geformte unbekannte nie", async () => {
  const key = ICAL.createFeed(db, "b.keller", Date.now());
  const ip = "198.51.100.77";
  // widerrufene Abos (gültig geformt, unbekannt) fragen weiter: 404, keine Sperre
  for (let i = 0; i < 12; i++) assert.equal((await feed(`/api/public/ical/${ICAL.newKey()}.ics`, ip)).status, 404);
  assert.equal((await feed(`/api/public/ical/${key}.ics`, ip)).status, 200, "gültiger Feed hinter derselben Adresse bleibt erreichbar");
  for (let i = 0; i < 5; i++) assert.equal((await feed(`/api/public/ical/kaputt${i}.ics`, ip)).status, 404);
  assert.equal((await feed("/api/public/ical/kaputt9.ics", ip)).status, 429);
  assert.equal((await feed(`/api/public/ical/${key}.ics`, ip)).status, 429, "Raten mit falschen Formaten sperrt die Adresse");
  assert.equal((await feed(`/api/public/ical/${key}.ics`, "198.51.100.78")).status, 200, "andere Adresse unberührt");
  ICAL.revokeFeed(db, "b.keller");
});

// --- Tafel-API ------------------------------------------------------------------------------------------
test("Tafel: Techniker, Abwesenheit mit Vertretung, Tage mit Geschäftszeit; Zeitraum wird geprüft", async () => {
  const t = await newTicket({ title: "Woche" });
  await newAppt(t, { username: "c.wolf", startsAt: MON + 9 * H, endsAt: MON + 10 * H });
  const r = await call("GET", "/api/dispatch/board?from=2026-09-28&to=2026-10-04", null, BERND);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const users = r.data.technicians.map((x) => x.username);
  assert.ok(users.includes("b.keller") && users.includes("c.wolf"));
  assert.equal(r.data.technicians.find((x) => x.username === "b.keller").isMe, true);
  assert.equal(r.data.technicians.find((x) => x.username === "c.wolf").name, "Carla Wolf");
  assert.equal(r.data.absences["c.wolf"].vertreterName, "Bernd Keller");
  assert.equal(r.data.absences["c.wolf"].fromMs, APPT.zonedDayStart("2026-09-29"));
  assert.equal(r.data.absences["c.wolf"].toMs, APPT.zonedDayStart("2026-10-03"));
  assert.equal(r.data.days.length, 7);
  assert.match(r.data.days[5].freeLabel, /Feiertag/);
  assert.equal(r.data.days[6].freeLabel, "Wochenende");
  assert.equal((await call("GET", "/api/dispatch/board?from=2026-10-04&to=2026-09-28")).status, 400);
  assert.equal((await call("GET", "/api/dispatch/board?from=2026-09-01&to=2026-09-20")).status, 400, "höchstens 14 Tage");
  assert.equal((await call("GET", "/api/dispatch/board?from=x&to=y")).status, 400);
});

test("Zu planende Tickets: nur offen und ohne Termin, nach Fälligkeit, mit Wort; Suche und Kundenfilter", async () => {
  const crit = await newTicket({ title: "U-kritisch", priority: "kritisch" });
  const low = await newTicket({ title: "U-niedrig", priority: "niedrig" });
  const planned = await newTicket({ title: "U-geplant" });
  await newAppt(planned, { username: "b.keller", startsAt: Date.now() + 3 * 24 * H, endsAt: Date.now() + 3 * 24 * H + H });
  const pastOnly = await newTicket({ title: "U-nur-vergangen" });
  await newAppt(pastOnly, { username: "b.keller", startsAt: Date.now() - 5 * 24 * H, endsAt: Date.now() - 5 * 24 * H + H });
  const waiting = await newTicket({ title: "U-wartet" });
  db.prepare("UPDATE tickets SET status = 'wartet_kunde' WHERE id = ?").run(waiting);
  const closed = await newTicket({ title: "U-zu" });
  db.prepare("UPDATE tickets SET status = 'geschlossen' WHERE id = ?").run(closed);
  const overdue = await newTicket({ title: "U-überfällig", priority: "niedrig" });
  db.prepare("UPDATE tickets SET first_response_at = NULL, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = '24x7' WHERE id = ?").run(Date.now() - 3 * H, Date.now() - 2 * H, overdue);

  const list = (await call("GET", "/api/dispatch/unplanned")).data.unplanned;
  const ids = list.map((x) => x.id);
  for (const id of [crit, low, overdue, pastOnly]) assert.ok(ids.includes(id), `Ticket ${id} gehört in die Liste`);
  for (const id of [planned, waiting, closed]) assert.ok(!ids.includes(id), `Ticket ${id} gehört nicht in die Liste`);
  assert.equal(ids[0], overdue, "Überfälliges zuerst");
  assert.equal(list[0].dueState, "ueberfaellig");
  assert.match(list[0].dueWord, /^Überfällig seit \d+ (Min|Std|Tg)/);
  assert.ok(ids.indexOf(crit) < ids.indexOf(low), "kritisch vor niedrig");
  assert.match(list.find((x) => x.id === crit).dueWord, /^(Fällig in|Überfällig seit) /);
  assert.equal(list.find((x) => x.id === crit).customerName, "Bau, Müller; Söhne GmbH");
  // Suche: Text, Nummer, Kunde; „wartet"-Schalter; Kundenfilter
  assert.deepEqual((await call("GET", "/api/dispatch/unplanned?q=U-kritisch")).data.unplanned.map((x) => x.id), [crit]);
  const number = db.prepare("SELECT number FROM tickets WHERE id = ?").get(low).number;
  assert.deepEqual((await call("GET", `/api/dispatch/unplanned?q=T-${number}`)).data.unplanned.map((x) => x.id), [low]);
  assert.ok((await call("GET", "/api/dispatch/unplanned?q=Söhne")).data.unplanned.length >= 4);
  assert.ok(!(await call("GET", "/api/dispatch/unplanned")).data.unplanned.some((x) => x.id === waiting));
  assert.ok((await call("GET", "/api/dispatch/unplanned?wartend=1")).data.unplanned.some((x) => x.id === waiting));
  assert.equal((await call("GET", "/api/dispatch/unplanned?customerId=999999")).data.unplanned.length, 0);
  assert.equal((await call("GET", `/api/dispatch/unplanned?q=${encodeURIComponent("%")}`)).data.unplanned.length, 0, "Platzhalter werden maskiert");
  // dieselbe Liste steckt in der Tafel
  assert.ok((await call("GET", "/api/dispatch/board?from=2026-09-28&to=2026-09-28")).data.unplanned.some((x) => x.id === crit));
  // Terminieren nimmt das Ticket aus der Liste
  await newAppt(crit, { username: "b.keller", startsAt: Date.now() + 26 * H, endsAt: Date.now() + 27 * H });
  assert.ok(!(await call("GET", "/api/dispatch/unplanned")).data.unplanned.some((x) => x.id === crit));
});

test("Prüfung: Überschneidung, Abwesenheit mit Vertretung, Geschäftszeit — Hinweise blockieren nie", async () => {
  const t = await newTicket({ title: "Prüfung" });
  const a = await newAppt(t, { username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 11 * H });
  const chk = (body) => call("POST", "/api/dispatch/check", body);
  let r = await chk({ username: "b.keller", startsAt: MON + 10 * H, endsAt: MON + 12 * H });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.warnings.map((w) => w.kind), ["ueberschneidung"]);
  assert.match(r.data.warnings[0].text, /Überschneidung mit einem Termin \(T-\d+ 09:00–11:00\)/);
  assert.deepEqual((await chk({ username: "b.keller", startsAt: MON + 10 * H, endsAt: MON + 12 * H, excludeId: a.id })).data.warnings, [], "der eigene Termin zählt nicht");
  r = await chk({ username: "c.wolf", startsAt: MON + 24 * H + 9 * H, endsAt: MON + 24 * H + 10 * H });
  assert.deepEqual(r.data.warnings.map((w) => w.kind), ["abwesend"]);
  assert.match(r.data.warnings[0].text, /Abwesend 29\.09\.–02\.10\., Vertretung: Bernd Keller/);
  r = await chk({ username: "b.keller", startsAt: MON + 19 * H, endsAt: MON + 20 * H });
  assert.deepEqual(r.data.warnings.map((w) => w.kind), ["ausserhalb"]);
  r = await chk({ username: "b.keller", startsAt: APPT.zonedDayStart("2026-10-03") + 10 * H, endsAt: APPT.zonedDayStart("2026-10-03") + 11 * H });
  // Demo-Termine liegen in der laufenden Woche und können sich hier überschneiden: nur prüfen, dass der Hinweis dabei ist.
  assert.ok(r.data.warnings.some((w) => /Feiertag/.test(w.text)), JSON.stringify(r.data.warnings));
  r = await chk({ username: "b.keller", startsAt: APPT.zonedDayStart("2026-10-04") + 10 * H, endsAt: APPT.zonedDayStart("2026-10-04") + 11 * H });
  assert.ok(r.data.warnings.some((w) => /Wochenende/.test(w.text)), JSON.stringify(r.data.warnings));
  assert.equal((await chk({ username: "b.keller", startsAt: MON + 9 * H, endsAt: MON + 9 * H })).status, 400);
  assert.equal((await chk({ username: "b.keller" })).status, 400);
  assert.equal((await chk({ username: "b.keller", startsAt: MON, endsAt: MON + 25 * H })).status, 400);
  // nicht blockierend: dieselbe Überschneidung lässt sich trotzdem speichern
  const over = await call("POST", `/api/tickets/${t}/appointments`, { username: "b.keller", startsAt: MON + 10 * H, endsAt: MON + 12 * H });
  assert.equal(over.status, 201);
  assert.equal(over.data.conflicts.length, 1);
});

// --- Verschieben mit Rechten ---------------------------------------------------------------------------
const bells = (user) => db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE username = ? AND kind = 'appointment'").get(user).n;

test("Verschieben: Rechte-Tabelle, Fremde 403, ein PATCH = eine Glocke, ein Verlaufseintrag", async () => {
  const P = require("../lib/permissions");
  assert.deepEqual(P.ruleFor("PATCH", "/api/appointments/5"), ["tickets.planen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/5/appointments"), ["tickets.planen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/dispatch/check"), [], "Prüfen verändert nichts");
  assert.deepEqual(P.ruleFor("GET", "/api/dispatch/board"), []);

  const t = await newTicket({ title: "Verschieben" });
  const a = await newAppt(t, { username: "b.keller", startsAt: MON + 33 * H, endsAt: MON + 35 * H });
  const bernd0 = bells("b.keller");
  const carla0 = bells("c.wolf");
  let r = await call("PATCH", `/api/appointments/${a.id}`, { startsAt: a.startsAt + H, endsAt: a.endsAt + H }, CARLA);
  assert.equal(r.status, 403, "weder Ersteller noch eingeplant");
  assert.equal(db.prepare("SELECT starts_at FROM ticket_appointments WHERE id = ?").get(a.id).starts_at, a.startsAt);

  // Admin: eine Stunde später UND anderer Techniker — Volltext wie beim Loslassen in der Tafel
  const body = { startsAt: a.startsAt + H, endsAt: a.endsAt + H, username: "c.wolf", teamId: null, location: "vor_ort", note: "", status: "geplant" };
  r = await call("PATCH", `/api/appointments/${a.id}`, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.appointment.username, "c.wolf");
  assert.equal(r.data.appointment.startsAt, a.startsAt + H);
  assert.equal(bells("b.keller") - bernd0, 1, "der bisherige Techniker erfährt es genau einmal");
  assert.equal(bells("c.wolf") - carla0, 1, "der neue Techniker bekommt genau eine Meldung");
  const events = (await call("GET", `/api/tickets/${t}`)).data.events.filter((e) => e.kind === "appointment_changed");
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.from.username, "b.keller");
  assert.equal(events[0].payload.from.startsAt, a.startsAt);

  // Bernd ist nicht mehr eingeplant und hat den Termin nicht angelegt → nicht mehr berechtigt
  assert.equal((await call("PATCH", `/api/appointments/${a.id}`, { startsAt: a.startsAt + 2 * H, endsAt: a.endsAt + 2 * H }, BERND)).status, 403);
  // Carla (jetzt eingeplant) darf verschieben; für sich selbst keine Glocke
  const carla1 = bells("c.wolf");
  r = await call("PATCH", `/api/appointments/${a.id}`, { startsAt: a.startsAt + 2 * H, endsAt: a.endsAt + 2 * H }, CARLA);
  assert.equal(r.status, 200);
  assert.equal(bells("c.wolf"), carla1);
  // Länge ziehen (nur das Ende) ist derselbe PATCH
  r = await call("PATCH", `/api/appointments/${a.id}`, { endsAt: a.endsAt + 4 * H }, CARLA);
  assert.equal(r.status, 200);
  assert.equal(r.data.appointment.endsAt, a.endsAt + 4 * H);
  assert.equal(r.data.appointment.startsAt, a.startsAt + 2 * H, "der Beginn bleibt");
  // Überschneidung beim Ablegen: gemeldet, nicht verhindert
  const t2 = await newTicket({ title: "Verschieben 2" });
  const b = await newAppt(t2, { username: "c.wolf", startsAt: MON + 60 * H, endsAt: MON + 61 * H });
  r = await call("PATCH", `/api/appointments/${b.id}`, { startsAt: a.startsAt + 2 * H, endsAt: a.startsAt + 3 * H }, CARLA);
  assert.equal(r.status, 200);
  assert.equal(r.data.conflicts.length, 1);
});

test("Demo: die Wochen-Termine der Demo-Techniker stehen in der aktuellen Woche und die Marken sind eindeutig", () => {
  const seed = require("../seed-demo");
  const items = Object.values(seed.DEMO_DISPO_APPOINTMENTS).flat();
  assert.ok(items.length >= 6);
  assert.ok(items.every((a) => ["a.schmidt", "b.keller"].includes(a.username) && a.weekday >= 0 && a.weekday <= 4 && a.note.startsWith("Demo-Dispo:")));
  assert.equal(new Set(items.map((a) => a.note)).size, items.length, "eindeutige Marken für die Idempotenz");
  // Die absichtliche Überschneidung von b.keller am Mittwoch
  const wed = items.filter((a) => a.username === "b.keller" && a.weekday === 2 && a.status === "geplant");
  assert.ok(wed.length >= 2 && wed[0].from < wed[1].to && wed[1].from < wed[0].to);
});
