"use strict";
// Re-Audit R4/S4: Papierkorb statt rmSync, Protokoll, Kontaktformular-Postfach.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp } = require("../../lib/app");
const { loadRegistry } = require("../../lib/registry");
const trash = require("../../lib/trash");
const inbox = require("../../lib/inbox");

const SECRET = "test-internal-secret";
let server, port, dataDir;

async function api(method, urlPath, body) {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers: { "X-Internal-Auth": SECRET, "Content-Type": "application/json", "X-Authentik-Username": "moritz" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 204 */ }
  return { status: res.status, json };
}

// `dirKey` ist der Ordnername unter `.inbox/` -- seit T-S1 die `siteId` einer lebenden Website
// (siehe siteIdOf() unten), nicht mehr ihr Slug. Direkt geschriebene Nachrichten hier simulieren
// bewusst noch das ALTE, eingebettete Format (mail/readAt direkt im Objekt, keine `.mail.json`) --
// inbox.js liest das als Rückfallebene, siehe deren Kopfkommentar.
function writeInboxMsg(dirKey, ts, extra = {}) {
  const dir = path.join(dataDir, ".inbox", dirKey);
  fs.mkdirSync(dir, { recursive: true });
  const id = `${ts}-${"a".repeat(12)}`;
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, slug: dirKey, receivedAt: new Date(ts).toISOString(), name: "Anna", message: "Hallo", mail: "gesendet", readAt: null, ...extra }));
  return id;
}

// Die siteId eines lebenden Eintrags -- seit T-S1 der Ordnername für dessen Postfach.
function siteIdOf(slug) {
  return loadRegistry(dataDir)[slug].siteId;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-trash-test-"));
  const app = createApp({ dataDir, siteSuffix: ".sites.test", internalSecret: SECRET, domain: "emha.test", dnsVerifier: { verifyHost: async () => ({ ok: true }), referenceIp: async () => null } });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("Löschen ohne Bestätigung (Slug im Body) wird abgelehnt, nichts passiert", async () => {
  await api("POST", "/api/clients", { slug: "ohnebest", label: "Ohne" });
  let r = await api("DELETE", "/api/clients/ohnebest");
  assert.equal(r.status, 400);
  r = await api("DELETE", "/api/clients/ohnebest", { confirm: "falsch" });
  assert.equal(r.status, 400);
  assert.ok(loadRegistry(dataDir).ohnebest);
});

test("Löschen legt in den Papierkorb, Wiederherstellen bringt Eintrag und Dateien 1:1 zurück", async () => {
  await api("POST", "/api/clients", { slug: "musterbau", label: "Musterbau GmbH", password: "ein-langes-passwort" });
  fs.writeFileSync(path.join(dataDir, "musterbau", "index.html"), "<h1>hallo</h1>");
  await api("POST", "/api/clients/musterbau/domain", { host: "www.musterbau.de" });
  const before = loadRegistry(dataDir).musterbau;

  let r = await api("DELETE", "/api/clients/musterbau", { confirm: "musterbau" });
  assert.equal(r.status, 204);
  assert.equal(loadRegistry(dataDir).musterbau, undefined, "Gateway sieht die Site nicht mehr");
  assert.equal(fs.existsSync(path.join(dataDir, "musterbau")), false);

  r = await api("GET", "/api/trash");
  const item = r.json.find((t) => t.slug === "musterbau");
  assert.ok(item);
  assert.equal(item.label, "Musterbau GmbH");
  assert.equal(item.deletedBy, "moritz");
  assert.equal(item.customDomain, "www.musterbau.de");
  assert.ok(Date.parse(item.purgeAfter) - Date.parse(item.deletedAt) === trash.TRASH_RETENTION_MS);

  r = await api("POST", `/api/trash/${item.id}/restore`);
  assert.equal(r.status, 200);
  const after = loadRegistry(dataDir).musterbau;
  assert.equal(after.passwordHash, before.passwordHash);
  assert.equal(after.customDomain.host, "www.musterbau.de");
  assert.equal(fs.readFileSync(path.join(dataDir, "musterbau", "index.html"), "utf8"), "<h1>hallo</h1>");
  r = await api("GET", "/api/trash");
  assert.equal(r.json.some((t) => t.id === item.id), false);
});

test("Wiederherstellen scheitert mit 409, wenn Adresse oder Domain inzwischen vergeben sind", async () => {
  await api("POST", "/api/clients", { slug: "doppelt", label: "Alt" });
  await api("POST", "/api/clients/doppelt/domain", { host: "www.doppelt.de" });
  await api("DELETE", "/api/clients/doppelt", { confirm: "doppelt" });
  const id = (await api("GET", "/api/trash")).json.find((t) => t.slug === "doppelt").id;

  await api("POST", "/api/clients", { slug: "doppelt", label: "Neu" });
  let r = await api("POST", `/api/trash/${id}/restore`);
  assert.equal(r.status, 409);
  assert.equal(loadRegistry(dataDir).doppelt.label, "Neu", "neue Site bleibt unangetastet");

  await api("DELETE", "/api/clients/doppelt", { confirm: "doppelt" });
  await api("POST", "/api/clients", { slug: "andere", label: "Andere" });
  await api("POST", "/api/clients/andere/domain", { host: "www.doppelt.de" });
  r = await api("POST", `/api/trash/${id}/restore`);
  assert.equal(r.status, 409, "Domain gehört inzwischen einer anderen Site");
});

test("Endgültig löschen verlangt Bestätigung und entfernt Ordner und Postfach", async () => {
  await api("POST", "/api/clients", { slug: "weg", label: "Weg" });
  const wegId = siteIdOf("weg");
  writeInboxMsg(wegId, Date.now());
  await api("DELETE", "/api/clients/weg", { confirm: "weg" });
  const id = (await api("GET", "/api/trash")).json.find((t) => t.slug === "weg").id;
  let r = await api("DELETE", `/api/trash/${id}`);
  assert.equal(r.status, 400);
  r = await api("DELETE", `/api/trash/${id}`, { confirm: "weg" });
  assert.equal(r.status, 204);
  assert.equal(fs.existsSync(path.join(dataDir, ".trash", id)), false);
  assert.equal(fs.existsSync(path.join(dataDir, ".inbox", wegId)), false, "Postfach hängt an der siteId, nicht am Slug (T-S1)");
  r = await api("DELETE", "/api/trash/..%2Fregistry.json-1234567890123", { confirm: "x" });
  assert.equal(r.status, 400);
});

test("Aufräumlauf löscht das Postfach der ALTEN siteId, auch wenn der Slug inzwischen neu vergeben ist (T-S1, Befund 1)", async () => {
  await api("POST", "/api/clients", { slug: "wiederverwendet", label: "Erste Website" });
  const ersteId = siteIdOf("wiederverwendet");
  writeInboxMsg(ersteId, Date.now());
  await api("DELETE", "/api/clients/wiederverwendet", { confirm: "wiederverwendet" });

  // Derselbe Slug wird (innerhalb der 30-Tage-Frist) für eine ANDERE Website neu vergeben --
  // deren Postfach bekommt eine eigene, neue siteId und darf vom Aufräumlauf nie getroffen werden.
  await api("POST", "/api/clients", { slug: "wiederverwendet", label: "Zweite Website" });
  const zweiteId = siteIdOf("wiederverwendet");
  assert.notEqual(ersteId, zweiteId, "jede Anlage bekommt eine frische siteId");
  writeInboxMsg(zweiteId, Date.now());

  // Papierkorb-Frist manuell abgelaufen setzen und den Sweep erneut anstoßen (statt eine Stunde
  // zu warten) -- direkt über die Bibliothek, wie im übrigen Papierkorb-Test.
  const trashId = trash.listTrash(dataDir).find((t) => t.slug === "wiederverwendet" && t.entry.siteId === ersteId).id;
  const metaPath = path.join(dataDir, ".trash", trashId, "meta.json");
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  meta.deletedAt = new Date(Date.now() - trash.TRASH_RETENTION_MS - 1000).toISOString();
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  for (const item of trash.purgeExpiredTrash(dataDir)) inbox.deleteAllForSlug(path.join(dataDir, ".inbox"), item.entry.siteId || item.slug);

  assert.equal(fs.existsSync(path.join(dataDir, ".inbox", ersteId)), false, "Postfach der gelöschten ersten Website ist weg");
  assert.equal(fs.existsSync(path.join(dataDir, ".inbox", zweiteId)), true, "Postfach der aktuellen (neu vergebenen) Website bleibt unberührt");
});

test("purgeExpiredTrash räumt erst nach 30 Tagen ab", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-trash-purge-"));
  try {
    fs.mkdirSync(path.join(dir, "alt"));
    const now = Date.now();
    const id = trash.moveToTrash(dir, "alt", { label: "Alt" }, { by: "x", now: now - trash.TRASH_RETENTION_MS - 1000 });
    fs.mkdirSync(path.join(dir, "neu"));
    trash.moveToTrash(dir, "neu", { label: "Neu" }, { by: "x", now });
    const purged = trash.purgeExpiredTrash(dir, now);
    assert.deepEqual(purged.map((p) => p.slug), ["alt"]);
    assert.equal(fs.existsSync(path.join(dir, ".trash", id)), false);
    assert.equal(trash.listTrash(dir).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Protokoll hält Anlegen, Papierkorb und Wiederherstellen mit Person fest", async () => {
  const r = await api("GET", "/api/log?slug=musterbau");
  const actions = r.json.map((e) => e.action);
  assert.ok(actions.includes("angelegt"));
  assert.ok(actions.includes("papierkorb"));
  assert.ok(actions.includes("wiederhergestellt"));
  assert.ok(r.json.every((e) => e.by === "moritz"));
  assert.equal((await api("GET", "/api/log?slug=__proto__")).status, 400);
});

test("Postfach: Liste, Zähler in /api/clients, gelesen markieren, löschen", async () => {
  await api("POST", "/api/clients", { slug: "postfach", label: "Postfach" });
  const postfachId = siteIdOf("postfach");
  const id1 = writeInboxMsg(postfachId, Date.now() - 1000);
  writeInboxMsg(postfachId, Date.now(), { mail: "fehlgeschlagen" });
  let r = await api("GET", "/api/clients");
  assert.deepEqual(r.json.find((c) => c.slug === "postfach").inbox, { total: 2, unread: 2, failed: 1 });
  r = await api("GET", "/api/clients/postfach/inbox");
  assert.equal(r.json.length, 2);
  assert.equal(r.json[0].mail, "fehlgeschlagen", "neueste zuerst");
  r = await api("POST", `/api/clients/postfach/inbox/${id1}/read`);
  assert.equal(r.status, 200);
  assert.ok(r.json.readAt);
  assert.equal(r.json.readBy, "moritz");
  r = await api("DELETE", `/api/clients/postfach/inbox/${id1}`);
  assert.equal(r.status, 204);
  r = await api("DELETE", "/api/clients/postfach/inbox/..%2F..%2Fregistry");
  assert.equal(r.status, 404);
  r = await api("GET", "/api/clients");
  assert.deepEqual(r.json.find((c) => c.slug === "postfach").inbox, { total: 1, unread: 1, failed: 1 });
});

test("purgeExpiredMessages löscht Nachrichten nach 90 Tagen", () => {
  // Eigener, isolierter Ordner (literal "postfach", nicht die siteId von oben): die vorigen Tests
  // legen ihre Nachrichten seit T-S1 unter der siteId ab, dieser Test prüft purgeExpiredMessages()
  // bewusst auf Bibliotheksebene mit einer frischen (aktuellen) und einer abgelaufenen Nachricht.
  writeInboxMsg("postfach", Date.now());
  const old = writeInboxMsg("postfach", Date.now() - inbox.INBOX_RETENTION_MS - 5000);
  inbox.purgeExpiredMessages(path.join(dataDir, ".inbox"));
  assert.equal(inbox.readMessage(path.join(dataDir, ".inbox"), "postfach", old), null);
  assert.equal(inbox.listMessages(path.join(dataDir, ".inbox"), "postfach").length, 1);
});
