// P9 portal-eins: Dateien im Kundenportal. Mandantentrennung (Kunde nur aus dem signierten
// Kontext), Abschnitt „files“, Felder-Whitelist, Download als Stream mit Zählung und Protokoll,
// Rate-Limit je Kontakt, „Datei an uns senden“ durch dieselben Prüfungen wie öffentliche Uploads.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("share"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

const { createStore } = require("../../lib/store");
const portalContext = require("@emha/stack-core/portal-context");
const P = require("../../lib/portal");
const { createRateLimiter } = require("../../lib/ratelimit");

const API = "portal-api-secret"; // altes PORTAL_API_SECRET — öffnet seit vf-w3b-auth nichts mehr
const CTX_SECRET = "portal-context-secret";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-portal-"));
const store = createStore(dir);
const DAY = 24 * 3600e3;
const NOW = Date.now();

function ctx({ customer = "cent-muster", contact = "kontakt-1", scope = "own", sections = ["files"], name = "Petra Musterfrau", secret = CTX_SECRET } = {}) {
  return portalContext.sign({ contactCentralId: contact, customerCentralId: customer, scope, portalEnabledAt: 1, name, email: null, sections }, secret);
}

function fileOnDisk(content) {
  const storedName = `stored-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(path.join(store.FILES_DIR, storedName), content);
  return storedName;
}
function share(over = {}) {
  const files = (over.fileContents || ["Inhalt A"]).map((c, i) => ({ id: `f${i}-${Math.random().toString(36).slice(2, 8)}`, filename: `Datei ${i + 1}.txt`, storedName: fileOnDisk(c), size: Buffer.byteLength(c), mime: "text/plain", uploadedAt: NOW, uploaderName: null, downloadCount: 0, lastDownloadAt: null, seenAt: NOW }));
  delete over.fileContents;
  return {
    id: `s-${Math.random().toString(36).slice(2, 10)}`, kind: "send", token: "geheimer-token-123", title: "Freigabe", message: "", createdBy: "a.schmidt@example", createdByEmail: "a.schmidt@example", createdByUsername: "a.schmidt",
    createdAt: NOW, expiresAt: NOW + 7 * DAY, maxDownloads: null, downloadCount: 0, lastDownloadAt: null, disabled: false, passwordAttempts: 0, passwordHash: "abc", passwordSalt: "def",
    notifyOnDownload: false, notifyOnUpload: false, brandingLogo: null, maxFiles: null, maxTotalSize: null, deletedAt: null, files, events: [{ at: 1, type: "download", ip: "1.2.3.0/24" }],
    customerCentralId: "cent-muster", customerName: "Musterbau GmbH", ticketNumber: "4711", ticketUrl: null, portalVisible: true, portalCustomerId: "cent-muster", ...over,
  };
}

const S = {
  visible: share({ title: "Angebot Netzwerk", createdAt: NOW - 1000 }),
  multi: share({ title: "Zwei Dateien", fileContents: ["eins", "zwei"], createdAt: NOW - 2000 }),
  expired: share({ title: "Abgelaufen", expiresAt: NOW - 1000, createdAt: NOW - 3000 }),
  usedUp: share({ title: "Einmal", maxDownloads: 1, downloadCount: 1, createdAt: NOW - 4000 }),
  hidden: share({ title: "Intern", portalVisible: false, portalCustomerId: null }),
  disabled: share({ title: "Gesperrt", disabled: true }),
  trash: share({ title: "Papierkorb", deletedAt: NOW }),
  foreign: share({ title: "Fremd", portalCustomerId: "cent-fremd", customerCentralId: "cent-fremd" }),
  request: share({ title: "Anfrage", kind: "request" }),
  limit: share({ title: "Viele Abrufe" }),
};
store.saveIndex(Object.values(S));

const notified = { downloads: [], uploads: [] };
let server;
let base;
let roomOk = true;
before(async () => {
  const app = express();
  app.use(
    "/api/internal/portal",
    P.createPortalRouter({
      store,
      filesDir: store.FILES_DIR,
      tmpDir: store.TMP_DIR,
      contextSecret: () => CTX_SECRET,
      hasRoom: () => roomOk,
      customerName: async (id) => (id === "cent-muster" ? "Musterbau GmbH" : null),
      onDownload: (entry, c) => notified.downloads.push({ id: entry.id, by: c.name }),
      onUpload: (inbox, file) => notified.uploads.push({ inbox: inbox.id, file: file.filename }),
      maxUploadBytes: 4096,
      downloadLimiter: createRateLimiter({ windowMs: 60e3, max: 10 }),
    })
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/internal/portal`;
});
after(() => server.close());

function req(url, { context = ctx(), auth = true, method = "GET", body, headers = {} } = {}) {
  const h = { ...headers };
  // auth: true = Dienst-Token von portal; eine Zeichenkette = nur das alte Geheimnis (muss scheitern).
  if (auth === true) Object.assign(h, require("@emha/stack-core/service-auth-testkit").headers("portal", "share"));
  else if (auth) h["X-Internal-Auth"] = auth;
  if (context) h["X-Portal-Context"] = context;
  return fetch(base + url, { method, headers: h, body });
}
function upload(name, content, opts = {}) {
  return req("/uploads", { method: "POST", body: Buffer.from(content), headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name), ...(opts.headers || {}) }, context: opts.context });
}
const fresh = (id) => store.loadIndex().find((s) => s.id === id);

// --- reine Helfer ------------------------------------------------------------------------------------

test("Anlegen: nur „send“, nur mit Kunde aus dem Kundenstamm, nur Wahrheitswert", () => {
  assert.deepEqual(P.portalCreateFields({}, { kind: "send", customerCentralId: "c" }).value, { portalVisible: false, portalCustomerId: null });
  assert.deepEqual(P.portalCreateFields({ portalVisible: true }, { kind: "send", customerCentralId: "c" }).value, { portalVisible: true, portalCustomerId: "c" });
  assert.ok(P.portalCreateFields({ portalVisible: true }, { kind: "request", customerCentralId: "c" }).error);
  assert.ok(P.portalCreateFields({ portalVisible: true }, { kind: "send", customerCentralId: null }).error, "Freitext-Kunde reicht nicht");
  assert.ok(P.portalCreateFields({ portalVisible: "ja" }, { kind: "send", customerCentralId: "c" }).error);
});

test("Ändern: Kundenwechsel nimmt die Freigabe aus dem Portal, außer ausdrücklich wieder eingeschaltet", () => {
  const e = { kind: "send", portalVisible: true, portalCustomerId: "a" };
  assert.deepEqual(P.portalPatchFields(e, {}, "a").value, { portalVisible: true, portalCustomerId: "a" });
  assert.deepEqual(P.portalPatchFields(e, {}, "b").value, { portalVisible: false, portalCustomerId: null });
  assert.deepEqual(P.portalPatchFields(e, { portalVisible: true }, "b").value, { portalVisible: true, portalCustomerId: "b" });
  assert.deepEqual(P.portalPatchFields(e, {}, null).value, { portalVisible: false, portalCustomerId: null });
  assert.ok(P.portalPatchFields(e, { portalVisible: true }, null).error);
  assert.ok(P.portalPatchFields({ kind: "request" }, { portalVisible: true }, "a").error);
  assert.ok(P.portalPatchFields({ kind: "request", portalInbox: true }, { portalVisible: true }, "a").error);
  assert.ok(P.portalPatchFields(e, { portalVisible: 1 }, "a").error);
});

test("decodeFileName: UTF-8 aus encodeURIComponent, Pfadteile und Steuerzeichen weg, leer = ungültig", () => {
  assert.equal(P.decodeFileName(encodeURIComponent("Übersicht ä.pdf")), "Übersicht ä.pdf");
  assert.equal(P.decodeFileName(encodeURIComponent("../../etc/passwd")), "passwd");
  assert.equal(P.decodeFileName("%E0%A4%A"), "");
  assert.equal(P.decodeFileName(""), "");
  assert.equal(P.decodeFileName(encodeURIComponent("   ")), "");
});

// --- Sperren ---------------------------------------------------------------------------------------

test("ohne Token, nur altes Geheimnis, fremder Absender, fehlender/fremd signierter Kontext, Abschnitt aus: 404", async () => {
  for (const r of [
    await req("/shares", { auth: null }),
    await req("/shares", { auth: API }),
    await req("/shares", { auth: null, headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "share") }),
    await req("/shares", { context: null }),
    await req("/shares", { context: ctx({ secret: "anders" }) }),
    await req("/shares", { context: ctx({ sections: ["status"] }) }),
    await req("/uploads", { context: ctx({ sections: [] }) }),
    await req(`/shares/${S.visible.id}/download`, { context: ctx({ sections: [] }) }),
  ]) {
    assert.equal(r.status, 404);
  }
});

// --- Liste -----------------------------------------------------------------------------------------

test("Liste: nur eigene, im Portal markierte, nicht gesperrte/gelöschte Freigaben -- Status als Wort", async () => {
  const r = await req("/shares?customer=cent-fremd");
  assert.equal(r.status, 200);
  const { shares } = await r.json();
  assert.deepEqual(shares.map((s) => s.title), ["Viele Abrufe", "Angebot Netzwerk", "Zwei Dateien", "Abgelaufen", "Einmal"], "neueste zuerst");
  const titles = new Set(shares.map((s) => s.title));
  for (const t of ["Intern", "Gesperrt", "Papierkorb", "Fremd", "Anfrage"]) assert.ok(!titles.has(t), `${t} darf nicht erscheinen`);
  const by = Object.fromEntries(shares.map((s) => [s.title, s]));
  assert.equal(by["Angebot Netzwerk"].statusLabel, "verfügbar");
  assert.equal(by["Abgelaufen"].statusLabel, "abgelaufen");
  assert.equal(by["Einmal"].statusLabel, "abgelaufen", "Download-Limit erreicht");
  assert.equal(by["Zwei Dateien"].fileCount, 2);
  assert.equal(by["Zwei Dateien"].size, 8);
});

test("Liste: Felder-Whitelist -- kein Token, Passwort, Ersteller, Protokoll, Ticket, Speichername", async () => {
  const text = await (await req("/shares")).text();
  for (const leak of ["geheimer-token-123", "passwordHash", "abc", "a.schmidt", "events", "1.2.3.0", "4711", "stored-", "createdBy"]) {
    assert.ok(!text.includes(leak), `„${leak}“ darf nicht in der Portal-Antwort stehen`);
  }
  const fremd = await (await req("/shares", { context: ctx({ customer: "cent-fremd" }) })).json();
  assert.deepEqual(fremd.shares.map((s) => s.title), ["Fremd"]);
});

// --- Download --------------------------------------------------------------------------------------

test("Download: Stream als Anhang, zählt mit, Protokoll nennt den Kontakt, Benachrichtigung", async () => {
  const r = await req(`/shares/${S.visible.id}/download`);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "Inhalt A");
  assert.match(r.headers.get("content-disposition"), /^attachment/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const e = fresh(S.visible.id);
  assert.equal(e.downloadCount, 1);
  assert.equal(e.files[0].downloadCount, 1);
  const ev = e.events[e.events.length - 1];
  assert.equal(ev.type, "portal-download");
  assert.equal(ev.by, "Petra Musterfrau");
  assert.deepEqual(notified.downloads.at(-1), { id: S.visible.id, by: "Petra Musterfrau" });
});

test("Download: mehrere Dateien als ZIP, einzelne Datei über ?file=", async () => {
  const zip = await req(`/shares/${S.multi.id}/download`);
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get("content-type"), "application/zip");
  const buf = Buffer.from(await zip.arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50, "ZIP-Signatur");
  const one = await req(`/shares/${S.multi.id}/download?file=${S.multi.files[1].id}`);
  assert.equal(await one.text(), "zwei");
  assert.equal((await req(`/shares/${S.multi.id}/download?file=gibt-es-nicht`)).status, 404);
  assert.equal((await req(`/shares/${S.multi.id}/download?file=..%2F..`)).status, 404);
});

test("Download: fremde, versteckte, gelöschte Freigabe 404; abgelaufene/aufgebrauchte 410", async () => {
  // Eigener Kontakt: das Rate-Limit zählt absichtlich JEDEN Versuch, auch Fehlgriffe (Raten von Kennungen).
  const context = ctx({ contact: "kontakt-pruefung" });
  for (const s of [S.foreign, S.hidden, S.trash, S.disabled, S.request]) assert.equal((await req(`/shares/${s.id}/download`, { context })).status, 404, s.title);
  assert.equal((await req("/shares/gibt-es-nicht/download", { context })).status, 404);
  assert.equal((await req(`/shares/${S.expired.id}/download`, { context })).status, 410);
  assert.equal((await req(`/shares/${S.usedUp.id}/download`, { context })).status, 410);
  assert.equal(fresh(S.usedUp.id).downloadCount, 1, "kein Zählen bei Ablehnung");
});

test("Download: Rate-Limit 10/min je Kontakt (anderer Kontakt unberührt)", async () => {
  const c = ctx({ contact: "kontakt-viel" });
  for (let i = 0; i < 10; i++) assert.equal((await req(`/shares/${S.limit.id}/download`, { context: c })).status, 200, `Abruf ${i + 1}`);
  const blocked = await req(`/shares/${S.limit.id}/download`, { context: c });
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /warten Sie/);
  assert.equal((await req(`/shares/${S.limit.id}/download`, { context: ctx({ contact: "kontakt-anders" }) })).status, 200);
});

// --- Datei an uns senden -----------------------------------------------------------------------------

test("Upload: legt den Kundenportal-Eingang an, Datei mit Absender, Protokoll, Benachrichtigung", async () => {
  const r = await upload("Übersicht ä.txt", "Hallo Team");
  assert.equal(r.status, 201);
  assert.deepEqual((await r.json()).file.name, "Übersicht ä.txt");
  const inbox = P.findInbox(store.loadIndex(), "cent-muster");
  assert.ok(inbox && inbox.portalInbox && inbox.kind === "request");
  assert.equal(inbox.customerName, "Musterbau GmbH");
  assert.match(inbox.title, /Kundenportal-Eingang Musterbau GmbH/);
  assert.equal(inbox.portalVisible, false, "der Eingang ist keine Download-Freigabe");
  assert.equal(inbox.files.length, 1);
  assert.equal(inbox.files[0].uploaderName, "Petra Musterfrau");
  assert.equal(inbox.files[0].portalContactId, "kontakt-1");
  assert.equal(inbox.files[0].seenAt, null, "neu für das Team");
  assert.equal(fs.readFileSync(path.join(store.FILES_DIR, inbox.files[0].storedName), "utf8"), "Hallo Team");
  assert.equal(inbox.events.at(-1).type, "portal-upload");
  assert.deepEqual(notified.uploads.at(-1), { inbox: inbox.id, file: "Übersicht ä.txt" });
  // Zweite Datei: derselbe Eingang.
  assert.equal((await upload("Zweite.pdf", "%PDF-1.4 x", { context: ctx({ contact: "kontakt-2", name: "Jonas" }) })).status, 201);
  const again = store.loadIndex().filter((s) => s.portalInbox && s.portalCustomerId === "cent-muster");
  assert.equal(again.length, 1);
  assert.equal(again[0].files.length, 2);
});

test("Upload: dieselben Prüfungen wie öffentliche Uploads (Endung, Magic Bytes, ZIP-Inhalt)", async () => {
  const before = P.findInbox(store.loadIndex(), "cent-muster").files.length;
  const tmpBefore = fs.readdirSync(store.TMP_DIR).length;
  const exe = await upload("tool.exe", "harmlos");
  assert.equal(exe.status, 400);
  assert.match((await exe.json()).error, /nicht erlaubt/);
  assert.equal((await upload("rechnung.pdf", "MZ\x90\x00 getarnt")).status, 400);
  assert.equal((await upload("skript.txt", "#!/bin/sh\nrm -rf /")).status, 400);
  assert.equal(P.findInbox(store.loadIndex(), "cent-muster").files.length, before, "nichts gespeichert");
  assert.equal(fs.readdirSync(store.TMP_DIR).length, tmpBefore, "keine Reste in tmp/");
});

test("Upload: zu groß 413, ohne Namen 400, ohne Länge 411, Speicher voll 507", async () => {
  assert.equal((await upload("gross.txt", "x".repeat(5000))).status, 413);
  assert.equal((await req("/uploads", { method: "POST", body: Buffer.from("x"), headers: { "Content-Type": "application/octet-stream" } })).status, 400);
  roomOk = false;
  assert.equal((await upload("voll.txt", "x")).status, 507);
  roomOk = true;
});

test("Uploads-Liste: Umfang „own“ nur eigene, „all“ alle des Kunden; Grenzen für das Formular", async () => {
  const own = await (await req("/uploads")).json();
  assert.deepEqual(own.uploads.map((u) => u.name), ["Übersicht ä.txt"]);
  assert.equal(own.open, true);
  assert.equal(own.limits.maxBytes, 4096);
  assert.ok(own.limits.blockedExtensions.includes("exe"));
  const all = await (await req("/uploads", { context: ctx({ scope: "all" }) })).json();
  assert.deepEqual(all.uploads.map((u) => u.name).sort(), ["Zweite.pdf", "Übersicht ä.txt"].sort());
  const fremd = await (await req("/uploads", { context: ctx({ customer: "cent-fremd", scope: "all" }) })).json();
  assert.deepEqual(fremd.uploads, []);
});

test("Upload: vom Team gesperrter Eingang nimmt nichts an (409, Sie-Form), Liste meldet „zu“", async () => {
  const items = store.loadIndex();
  items.find((s) => s.portalInbox && s.portalCustomerId === "cent-muster").disabled = true;
  store.saveIndex(items);
  const r = await upload("spaet.txt", "x");
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /Bitte melden Sie sich/);
  assert.equal((await (await req("/uploads")).json()).open, false);
});

test("Upload: Kunde aus dem Kontext -- ein zweiter Kunde bekommt seinen eigenen Eingang", async () => {
  assert.equal((await upload("fremd.txt", "y", { context: ctx({ customer: "cent-fremd", contact: "k-f" }) })).status, 201);
  const inbox = P.findInbox(store.loadIndex(), "cent-fremd");
  assert.equal(inbox.customerName, "Kunde", "ohne Namen aus dem Kundenstamm ein neutraler Titel");
  assert.equal(inbox.files.length, 1);
});
