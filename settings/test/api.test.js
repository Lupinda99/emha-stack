"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const H = require("./helper");

H.setup();
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
    "c.root": { username: "c.root", name: "Chef", email: "c@example.test", isActive: true, isSuperuser: true },
  },
});
const nm = H.fakeNodemailer();
let usersCtx = null;
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const app = createApp({
    directory,
    deps: { lookup: H.fakeLookup, nodemailer: nm },
    usersRouter: (ctx) => {
      usersCtx = ctx;
      const r = express.Router();
      r.get("/", ctx.requireAdmin, (req, res) => res.json({ me: ctx.currentUser(req).username }));
      return r;
    },
  });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("Ohne X-Internal-Auth: 403, /healthz offen", async () => {
  assert.equal((await call("GET", "/api/me", { headers: {} })).status, 403);
  assert.equal((await call("GET", "/api/me", { headers: { "X-Internal-Auth": "falsch" } })).status, 403);
  assert.equal((await call("GET", "/healthz", { headers: {} })).status, 200);
});

test("/api/me: Admin über Gruppe admins, Nutzer ohne", async () => {
  const a = await call("GET", "/api/me");
  assert.equal(a.data.isAdmin, true);
  assert.equal(a.data.domain, "example.test");
  const u = await call("GET", "/api/me", { headers: H.USER });
  assert.equal(u.data.isAdmin, false);
});

test("Superuser ohne Gruppe admins ist trotzdem Admin (Authentik-API)", async () => {
  const headers = { ...H.USER, "X-Authentik-Username": "c.root", "X-Authentik-Groups": "" };
  assert.equal((await call("GET", "/api/me", { headers })).data.isAdmin, true);
  assert.equal((await call("GET", "/api/company", { headers })).status, 200);
});

test("Admin-Routen: 403 für normale Nutzer", async () => {
  for (const [m, url] of [["GET", "/api/company"], ["PUT", "/api/company"], ["GET", "/api/mail"], ["PUT", "/api/mail"], ["POST", "/api/mail/verify"], ["POST", "/api/mail/test-send"], ["GET", "/api/audit"], ["GET", "/api/notifications/defaults"], ["GET", "/api/users"]]) {
    const r = await call(m, url, { headers: H.USER, body: m === "GET" ? undefined : {} });
    assert.equal(r.status, 403, `${m} ${url}`);
  }
});

test("Unternehmen speichern: Validierung lehnt ab, gültige Daten landen in /api/internal/company", async () => {
  const bad = await call("PUT", "/api/company", { body: { name: "" } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.name);
  // Bugfix 2026-09-24: Datenschutzerklaerung-URL wird wie Website geprueft.
  const badUrl = await call("PUT", "/api/company", { body: { name: "X", privacyUrl: "nix" } });
  assert.equal(badUrl.status, 400);
  assert.ok(badUrl.data.fields.privacyUrl);
  const ok = await call("PUT", "/api/company", { body: { name: "Muster IT GmbH", city: "Ulm", senderName: "Muster IT Service", signature: "Muster IT GmbH\nUlm", privacyUrl: "www.muster.de/datenschutz" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.company.privacyUrl, "https://www.muster.de/datenschutz");
  const internal = await call("GET", "/api/internal/company", { headers: H.INTERNAL });
  assert.equal(internal.data.name, "Muster IT GmbH");
  assert.equal(internal.data.brandName, "Beispiel-Stack");
  assert.equal(internal.data.privacyUrl, "https://www.muster.de/datenschutz");
});

test("Geschäftszeiten und Feiertage: zweiter Block, Bundesland, freie Tage; /api/internal/company liefert den Kalender", async () => {
  const hours = { mon: { closed: false, from: "08:00", to: "12:00", from2: "13:00", to2: "17:00" }, tue: { closed: false, from: "08:00", to: "17:00" }, wed: { closed: false, from: "08:00", to: "17:00" }, thu: { closed: false, from: "08:00", to: "17:00" }, fri: { closed: false, from: "08:00", to: "15:00" }, sat: { closed: true }, sun: { closed: true } };
  const base = { name: "Muster IT GmbH", city: "Ulm", senderName: "Muster IT Service", signature: "Muster IT GmbH\nUlm", privacyUrl: "www.muster.de/datenschutz", hours };
  for (const [body, field] of [
    [{ ...base, holidayState: "XX" }, "holidayState"],
    [{ ...base, freeDays: [{ from: "2026-13-01" }] }, "freeDays"],
    [{ ...base, hours: { ...hours, mon: { closed: false, from: "08:00", to: "12:00", from2: "11:00", to2: "17:00" } } }, "hours.mon"],
  ]) {
    const r = await call("PUT", "/api/company", { body });
    assert.equal(r.status, 400, field);
    assert.ok(r.data.fields[field], field);
  }
  const ok = await call("PUT", "/api/company", { body: { ...base, holidayState: "nw", freeDays: [{ from: "2026-12-31", label: "Silvester" }, { from: "2026-12-24", to: "2026-12-24", label: "Heiligabend" }] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.company.holidayState, "NW");
  assert.deepEqual(ok.data.company.freeDays.map((d) => d.from), ["2026-12-24", "2026-12-31"]);
  assert.ok(Object.values(ok.data.holidays.list)[0].some((h) => h.name === "Fronleichnam"));
  // Ältere Oberfläche ohne Feiertagsfelder: gespeicherte bleiben stehen
  const keep = await call("PUT", "/api/company", { body: base });
  assert.equal(keep.data.company.holidayState, "NW");
  assert.equal(keep.data.company.freeDays.length, 2);
  const internal = (await call("GET", "/api/internal/company", { headers: H.INTERNAL })).data;
  assert.deepEqual(internal.calendar.hours["1"], [["08:00", "12:00"], ["13:00", "17:00"]]);
  assert.deepEqual(internal.calendar.hours["5"], [["08:00", "15:00"]]);
  assert.deepEqual(internal.calendar.hours["6"], []);
  assert.equal(internal.calendar.state, "NW");
  assert.deepEqual(internal.calendar.days[1], { from: "2026-12-31", to: "2026-12-31", label: "Silvester" });
});

test("Konnektor: Geheimnisse nie an den Browser, nur {set:true}; verschlüsselt in der DB", async () => {
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password: "Sehr-Geheim-123", from: "it@firma.de" } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!r.text.includes("Sehr-Geheim-123"));
  assert.deepEqual(r.data.config.smtp.password, { set: true });
  assert.equal(r.data.config.smtp.passwordEnc, undefined);
  const row = getDb().prepare("SELECT value FROM kv WHERE key = 'mail'").get();
  assert.ok(!row.value.includes("Sehr-Geheim-123"));
  assert.match(row.value, /"passwordEnc":"v2:[0-9a-f]{8}:/);
  const g = await call("GET", "/api/mail");
  assert.ok(!g.text.includes("Sehr-Geheim-123") && !g.text.includes("v2:"));
  // Leer lassen = unverändert
  const again = await call("PUT", "/api/mail", { body: { kind: "smtp", smtp: { host: "smtp.firma.de", security: "starttls", user: "it@firma.de", password: "", from: "it@firma.de" } } });
  assert.equal(again.status, 200);
  assert.deepEqual(again.data.config.smtp.password, { set: true });
  const audit = await call("GET", "/api/audit");
  assert.ok(!audit.text.includes("Sehr-Geheim-123"));
  assert.ok(audit.data.entries.some((e) => e.action === "mail.update" && e.actor === "a.schmidt"));
});

test("Sicherheitsreview 1: Serverwechsel ohne neues Passwort wird abgelehnt, das alte geht nie an den neuen Server", async () => {
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", smtp: { host: "angreifer.example.com", port: 587, security: "starttls", user: "it@firma.de", password: "", from: "it@firma.de" } },
  });
  assert.equal(r.status, 400);
  assert.match(r.data.fields["smtp.password"], /neu eingeben/);
  const g = await call("GET", "/api/mail");
  assert.equal(g.data.config.smtp.host, "smtp.firma.de", "nichts gespeichert");
  // Interner Dienst als Ziel: abgelehnt
  const d = await call("PUT", "/api/mail", { body: { kind: "smtp", smtp: { host: "tickets", port: 3000, security: "none", allowPlain: true, from: "it@firma.de", password: "x" } } });
  assert.equal(d.status, 400);
  assert.ok(d.data.fields["smtp.host"]);
});

test("Testmail an mich über SMTP-Attrappe, mit Absendername und Signatur", async () => {
  const r = await call("POST", "/api/mail/test-send");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = nm.sent.at(-1);
  assert.deepEqual(m.to, ["a.schmidt@example.test"]);
  assert.deepEqual(m.from, { name: "Muster IT Service", address: "it@firma.de" });
  assert.match(m.text, /-- \nMuster IT GmbH/);
  const opts = nm.created.at(-1);
  assert.equal(opts.requireTLS, true);
  assert.equal(opts.secure, false);
  assert.equal(opts.auth.pass, "Sehr-Geheim-123");
});

test("Interne API: Status und Versand", async () => {
  const st = await call("GET", "/api/internal/mail/status", { headers: H.INTERNAL });
  assert.deepEqual(st.data, { configured: true, kind: "smtp", from: "it@firma.de", inbound: false });
  const bad = await call("POST", "/api/internal/mail/send", { headers: H.INTERNAL, body: { app: "tickets", to: [], subject: "", text: "" } });
  assert.equal(bad.status, 400);
  const ok = await call("POST", "/api/internal/mail/send", {
    headers: H.INTERNAL,
    body: { app: "tickets", to: ["kunde@example.com"], subject: "[T-1] Antwort", text: "Hallo", inReplyTo: "<a@b>", references: ["<a@b>"], attachments: [{ filename: "x.txt", contentType: "text/plain", contentBase64: Buffer.from("hi").toString("base64") }] },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.messageId);
  const m = nm.sent.at(-1);
  assert.equal(m.inReplyTo, "<a@b>");
  assert.equal(m.attachments[0].content.toString(), "hi");
  assert.equal(m.text, "Hallo", "Signatur nur auf Wunsch");
});

test("Kaputter Versand: 502 mit Klartext, Status zeigt letzten Fehler ohne Passwort", async () => {
  const failing = H.fakeNodemailer({ fail: "Authentication failed for Sehr-Geheim-123" });
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: failing } });
  const s = await H.listen(app);
  const c = H.caller(() => `http://127.0.0.1:${s.address().port}`);
  const r = await c("POST", "/api/internal/mail/send", { headers: H.INTERNAL, body: { app: "tickets", to: ["a@b.de"], subject: "x", text: "y" } });
  assert.equal(r.status, 502);
  assert.ok(!r.text.includes("Sehr-Geheim-123"));
  const v = await c("GET", "/api/mail");
  assert.match(v.data.runtime.lastSendError, /\*\*\*/);
  s.close();
});

test("Ohne Konnektor: 503 kein-konnektor", async () => {
  const db = getDb();
  const saved = db.prepare("SELECT value FROM kv WHERE key='mail'").get().value;
  db.prepare("UPDATE kv SET value = ? WHERE key='mail'").run(JSON.stringify({ kind: null }));
  const r = await call("POST", "/api/internal/mail/send", { headers: H.INTERNAL, body: { app: "tickets", to: ["a@b.de"], subject: "x", text: "y" } });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, "kein-konnektor");
  db.prepare("UPDATE kv SET value = ? WHERE key='mail'").run(saved);
});

test("Eingang gesperrt, wenn TICKETS_IMAP_HOST in der Umgebung steht", async () => {
  process.env.TICKETS_IMAP_HOST = "imap.firma.de";
  const g = await call("GET", "/api/mail");
  assert.equal(g.data.inboundLockedByEnv, true);
  const r = await call("PUT", "/api/mail", {
    body: { kind: "smtp", inboundToTickets: true, smtp: { host: "smtp.firma.de", security: "starttls", user: "it@firma.de", from: "it@firma.de" }, imap: { enabled: true, host: "imap.firma.de", user: "it", password: "x" } },
  });
  assert.equal(r.status, 400);
  assert.ok(r.data.fields.inboundToTickets);
  delete process.env.TICKETS_IMAP_HOST;
});

test("Persönliche Benachrichtigungen: lesen, abschalten, zurück zur Vorgabe", async () => {
  const l = await call("GET", "/api/me/notifications", { headers: H.USER });
  const assigned = l.data.events.find((e) => e.event === "tickets.assigned");
  assert.equal(assigned.mail, true);
  assert.equal(assigned.own, null);
  const off = await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "tickets.assigned": false } });
  assert.equal(off.data.events.find((e) => e.event === "tickets.assigned").mail, false);
  const bad = await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "gibts.nicht": true } });
  assert.equal(bad.status, 400);
  const reset = await call("PUT", "/api/me/notifications", { headers: H.USER, body: { "tickets.assigned": null } });
  assert.equal(reset.data.events.find((e) => e.event === "tickets.assigned").own, null);
});

test("Vorgaben (Admin) ändern den wirksamen Wert ohne eigene Wahl", async () => {
  const r = await call("PUT", "/api/notifications/defaults", { body: { "status.recovered": true } });
  assert.equal(r.status, 200);
  const l = await call("GET", "/api/me/notifications", { headers: H.USER });
  assert.equal(l.data.events.find((e) => e.event === "status.recovered").mail, true);
  await call("PUT", "/api/notifications/defaults", { body: { "status.recovered": false } });
});

test("Router von Benutzer & Rechte: Vertrag der Übergabe", async () => {
  assert.ok(usersCtx);
  for (const k of ["db", "requireAdmin", "audit", "mail", "currentUser"]) assert.ok(usersCtx[k], k);
  assert.equal(typeof usersCtx.mail.send, "function");
  const r = await call("GET", "/api/users");
  assert.deepEqual(r.data, { me: "a.schmidt" });
  usersCtx.audit({ actor: "a.schmidt", action: "user.create", target: "neu", after: { password: "x", name: "Neu" } });
  const a = await call("GET", "/api/audit?action=user.");
  assert.equal(a.data.entries[0].after.password, "(gesetzt)");
  const sendBad = await usersCtx.mail.send({ to: ["kein"], subject: "x", text: "y" });
  assert.equal(sendBad.ok, false);
  assert.equal(sendBad.status, 400);
});

test("/api/internal/* verlangt ebenfalls das Secret", async () => {
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: {} })).status, 403);
});

test("Getrennte Geheimnisse: das interne öffnet nie die Oberfläche (auch mit admins-Header)", async () => {
  // Ein Nachbarcontainer (tickets, status …) kennt nur sein eigenes App-Geheimnis und fälscht Header.
  const forged = { ...H.ADMIN, "X-Internal-Auth": "internal-test" };
  for (const [m, url] of [["GET", "/api/me"], ["GET", "/api/mail"], ["PUT", "/api/company"], ["GET", "/api/users"], ["GET", "/api/audit"], ["GET", "/"], ["GET", "/app.js"]]) {
    const r = await call(m, url, { headers: forged, body: m === "GET" ? undefined : {} });
    assert.equal(r.status, 403, `${m} ${url}`);
  }
});

test("Getrennte Geheimnisse: das Proxy-Secret öffnet nie /api/internal/* (auch nicht in anderer Schreibweise)", async () => {
  const proxy = { "X-Internal-Auth": "proxy-test" };
  for (const url of ["/api/internal/mail/status", "/api/internal/company", "/api/INTERNAL/company"]) {
    assert.equal((await call("GET", url, { headers: proxy })).status, 403, url);
  }
  assert.equal((await call("POST", "/api/internal/notify", { headers: proxy, body: {} })).status, 403);
  assert.equal((await call("POST", "/api/internal/mail/send", { headers: proxy, body: {} })).status, 403);
  // Gegenprobe: mit dem richtigen Secret geht es.
  // /API/… in anderer Schreibweise endet seit 2026-12-02 schon am Pfad-Wächter (stack-core/http) mit 404 —
  // für jeden Absender, auch den berechtigten.
  assert.equal((await call("GET", "/API/Internal/mail/status", { headers: proxy })).status, 404);
  assert.equal((await call("GET", "/API/Internal/mail/status", { headers: H.INTERNAL })).status, 404);
});

test("Sicherheitsreview 4: Gruppe admins im Header allein macht nicht zum Admin", async () => {
  // Header sagt admins, Authentik sagt: kein Superuser (z. B. Rechte gerade entzogen).
  const headers = { ...H.USER, "X-Authentik-Groups": "admins|tool-tickets" };
  assert.equal((await call("GET", "/api/me", { headers })).data.isAdmin, false);
  assert.equal((await call("GET", "/api/company", { headers })).status, 403);
  assert.equal((await call("GET", "/api/users", { headers })).status, 403);
});

test("Sicherheitsreview 3: CSRF — ändernde Oberflächen-Anfragen nur aus derselben Origin", async () => {
  const { "Sec-Fetch-Site": _drop, ...noFetchSite } = H.ADMIN;
  const body = { "tickets.assigned": true };
  // fremde Seite
  assert.equal((await call("PUT", "/api/me/notifications", { headers: { ...H.ADMIN, "Sec-Fetch-Site": "cross-site" }, body })).status, 403);
  assert.equal((await call("PUT", "/api/me/notifications", { headers: { ...H.ADMIN, "Sec-Fetch-Site": "same-site" }, body })).status, 403);
  // weder Sec-Fetch-Site noch Origin
  assert.equal((await call("PUT", "/api/me/notifications", { headers: noFetchSite, body })).status, 403);
  // Origin fremd / passend (ältere Browser ohne Sec-Fetch-Site)
  assert.equal((await call("PUT", "/api/me/notifications", { headers: { ...noFetchSite, Origin: "https://boese.example" }, body })).status, 403);
  const host = new URL(base).host;
  assert.equal((await call("PUT", "/api/me/notifications", { headers: { ...noFetchSite, Origin: `http://${host}` }, body })).status, 200);
  // gilt auch für Admin-Aktionen und den Router von Benutzer & Rechte
  assert.equal((await call("POST", "/api/mail/test-send", { headers: { ...H.ADMIN, "Sec-Fetch-Site": "cross-site" }, body: {} })).status, 403);
  assert.equal((await call("POST", "/api/users", { headers: { ...H.ADMIN, "Sec-Fetch-Site": "cross-site" }, body: {} })).status, 403);
  // GET bleibt frei, die interne API braucht es nicht
  assert.equal((await call("GET", "/api/me", { headers: noFetchSite })).status, 200);
  assert.equal((await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: { app: "tickets" } })).status, 400);
});

test("Sicherheitsreview 2: Mengenbremse je App auf /mail/send und /notify → 429 mit Klartext", async () => {
  const { createLimiter } = require("../lib/ratelimit");
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm }, limiter: createLimiter({ perApp: 3, total: 5 }) });
  const s = await H.listen(app);
  const c = H.caller(() => `http://127.0.0.1:${s.address().port}`);
  const send = (appName) => c("POST", "/api/internal/mail/send", { headers: H.INTERNAL, body: { app: appName, to: ["a@b.de"], subject: "x", text: "y" } });
  for (let i = 0; i < 3; i++) assert.equal((await send("share")).status, 200);
  const limited = await send("share");
  assert.equal(limited.status, 429);
  assert.match(limited.data.error, /Zu viele Anfragen von „share“/);
  // andere App hat ihr eigenes Kontingent; die abgelehnte share-Sendung zählt nicht in den
  // Gesamttopf (F8), die Gesamtgrenze (5) greift erst nach 3 + 2 erlaubten Sendungen
  assert.equal((await send("status")).status, 200);
  assert.equal((await send("status")).status, 200);
  assert.equal((await send("status")).status, 429, "Gesamtgrenze");
  // notify hat ein eigenes Kontingent
  assert.equal((await c("POST", "/api/internal/notify", { headers: H.INTERNAL, body: { app: "share" } })).status, 400);
  s.close();
});

test("Ohne gesetztes Proxy-Secret ist die Oberfläche zu (kein leeres Secret als Schlüssel)", async () => {
  const app = createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: nm }, proxySecret: "" });
  const s = await H.listen(app);
  const c = H.caller(() => `http://127.0.0.1:${s.address().port}`);
  assert.equal((await c("GET", "/api/me", { headers: { ...H.ADMIN, "X-Internal-Auth": "" } })).status, 403);
  assert.equal((await c("GET", "/api/internal/mail/status", { headers: H.INTERNAL })).status, 200);
  s.close();
});

test("Unbekannte API-Pfade 404, sonst index.html", async () => {
  assert.equal((await call("GET", "/api/gibtsnicht")).status, 404);
  const page = await call("GET", "/konto");
  assert.match(page.text, /data-app="settings"/);
});
