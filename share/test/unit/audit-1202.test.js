require("@emha/stack-core/service-auth-testkit").install("share");
// Audit-Nachprüfung 2026-12-02: No-JS-Upload (F9, Passwort-Typ), Vorschau-Protokoll, Besitz an der
// Authentik-uid (C19), Papierkorb-Sperre der öffentlichen Links (E6). server.js lädt in Tests nicht
// (fester /data-Pfad) — die Regeln liegen deshalb in lib/ und werden hier direkt geprüft; die
// Verdrahtung in server.js sichern Quelltext-Prüfungen ab.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { hashPassword, verifyPassword } = require("../../lib/password");
const { globalRoomOk } = require("../../lib/transfer");
const { canViewShare, isShareOwner } = require("../../lib/permissions");
const { createCustomersProxy, blockedByCustomer } = require("../../lib/customersProxy");

const server = fs.readFileSync(path.join(__dirname, "..", "..", "server.js"), "utf8");
const GB = 1024 ** 3;

test("verifyPassword: doppeltes Feld (Array) oder password[x] (Objekt) ist ein Fehlversuch, kein Wurf", () => {
  const entry = hashPassword("geheim1");
  assert.equal(verifyPassword("geheim1", entry), true);
  assert.equal(verifyPassword("falsch", entry), false);
  assert.equal(verifyPassword(["geheim1", "geheim1"], entry), false);
  assert.equal(verifyPassword({ x: "geheim1" }, entry), false);
  assert.equal(verifyPassword(undefined, entry), false);
  assert.equal(verifyPassword(["egal"], {}), true, "ohne Passwort bleibt die Freigabe offen");
});

test("globalRoomOk: Gesamtkontingent und Mindest-Freiplatz gelten auch für schon geschriebene Bytes", () => {
  const base = { maxTotal: 100 * GB, minFree: 5 * GB };
  assert.equal(globalRoomOk({ ...base, usedBytes: 99 * GB, addBytes: 2 * GB, freeBytes: 500 * GB, alreadyOnDisk: true }), false);
  assert.equal(globalRoomOk({ ...base, usedBytes: 10 * GB, addBytes: 2 * GB, freeBytes: 4 * GB, alreadyOnDisk: true }), false);
  assert.equal(globalRoomOk({ ...base, usedBytes: 10 * GB, addBytes: 2 * GB, freeBytes: 6 * GB, alreadyOnDisk: true }), true);
  // Chunk-Init: die Bytes kommen erst noch, also vom Freiplatz abziehen.
  assert.equal(globalRoomOk({ ...base, usedBytes: 10 * GB, addBytes: 2 * GB, freeBytes: 6 * GB }), false);
});

test("No-JS-Upload prüft das Gesamtkontingent vor UND im Index-Schritt und räumt tmp/ bei Fehlern", () => {
  const simple = server.slice(server.indexOf('app.post("/u/:token/simple"'));
  assert.match(simple, /simpleUploadFits\(store\.loadIndex\(\)/);
  assert.match(simple, /simpleUploadFits\(items, acceptedBytes\)/);
  assert.match(simple, /\.catch\(\(e\) => \{\s*\/\/[^\n]*\n[^\n]*\n\s*\(req\.files \|\| \[\]\)\.forEach\(\(f\) => fs\.unlink/);
  assert.match(server, /require\("\.\/lib\/password"\)/);
  assert.doesNotMatch(server, /function verifyPassword/);
});

test("Vorschau erscheint im Protokoll der Freigabe", () => {
  const preview = server.slice(server.indexOf('app.get("/d/:token/preview/:fileId"'), server.indexOf("function serveLogo"));
  // Seit 2026-12-03 zählt die Vorschau wie ein Download: sie reserviert über reserveDownload
  // (Prüfung + Erhöhung in einem Schritt) und gibt die Reservierung bei frühem Abbruch zurück.
  assert.match(preview, /reserveDownload\(req, res, \[file\.id\], \{ preview: true \}\)/);
  assert.match(preview, /cleanupIfLimitReached\(entry\.id\)/);
  assert.match(preview, /releaseReservation\(entry\.id, fileIds\)/);
  assert.match(server, /logEvent\(target, preview \? "preview" :/);
  const ui = fs.readFileSync(path.join(__dirname, "..", "..", "public", "app.js"), "utf8");
  assert.match(ui, /preview: "Vorschau angesehen"/);
});

test("isShareOwner: gespeicherte uid entscheidet, gleiche E-Mail mit anderer uid ist fremd", () => {
  const entry = { createdBy: "a@firma.example", createdByUid: "uid-a" };
  assert.equal(isShareOwner(entry, { id: "a@firma.example", uid: "uid-a" }), true);
  assert.equal(isShareOwner(entry, { id: "a@firma.example", uid: "uid-b" }), false);
  assert.equal(isShareOwner(entry, { id: "a@firma.example", uid: "" }), false);
  assert.equal(isShareOwner(entry, "a@firma.example"), false);
  assert.equal(canViewShare(entry, { id: "a@firma.example", uid: "uid-b" }, { seeAll: false }), false);
  assert.equal(canViewShare(entry, { id: "x", uid: "uid-b" }, { seeAll: true }), true);
});

test("isShareOwner: Altbestand ohne uid bleibt über die E-Mail erreichbar (verwaist nicht)", () => {
  const legacy = { createdBy: "a@firma.example" };
  assert.equal(isShareOwner(legacy, { id: "a@firma.example", uid: "uid-a" }), true);
  assert.equal(isShareOwner(legacy, "a@firma.example"), true);
  assert.equal(isShareOwner(legacy, { id: "b@firma.example", uid: "uid-a" }), false);
});

test("server.js: neue Freigaben speichern die uid, Besitzprüfungen laufen über isShareOwner", () => {
  assert.match(server, /createdByUid: headerUtf8\(req, "X-Authentik-Uid"\)/);
  assert.doesNotMatch(server, /createdBy !== requesterOf\(req\)/);
  assert.doesNotMatch(server, /createdBy === requesterOf\(req\)/);
});

test("blockedByCustomer: Papierkorb sperrt, unbekannter Stand sperrt nur kundenbezogene Freigaben", () => {
  const known = { loaded: true, ids: new Set(["c9"]) };
  assert.equal(blockedByCustomer({ customerCentralId: "c9" }, known), true);
  assert.equal(blockedByCustomer({ customerCentralId: "c1" }, known), false);
  assert.equal(blockedByCustomer({ customerCentralId: "c1" }, { loaded: false, ids: new Set() }), true);
  assert.equal(blockedByCustomer({}, { loaded: false, ids: new Set() }), false);
  assert.match(server, /!blockedByCustomer\(entry, publicTrash\)/);
});

test("trashState: Kaltstart ohne Kundenstamm = nicht geladen; nach Erfolg geladen mit Papierkorb", async () => {
  let ok = false;
  const fetchImpl = async () => {
    if (!ok) throw new Error("weg");
    return { ok: true, status: 200, json: async () => ({ customers: [{ id: "c9", name: "X", deletedAt: 1 }, { id: "c1", name: "Y" }] }) };
  };
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", fetchImpl, cacheMs: 1000 });
  const cold = await proxy.trashState(0);
  assert.equal(cold.loaded, false);
  ok = true;
  const warm = await proxy.trashState(5000);
  assert.equal(warm.loaded, true);
  assert.deepEqual([...warm.ids], ["c9"]);
  ok = false;
  const stale = await proxy.trashState(20000);
  assert.equal(stale.loaded, true, "einmal geladen: alter Stand gilt weiter");
});
