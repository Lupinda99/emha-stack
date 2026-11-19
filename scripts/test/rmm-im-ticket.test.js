"use strict";
// Paket rmm-im-ticket (D4): die Gerätekarte der Ticketakte und die Übergabe nach doku betreffen zwei
// Apps. Hier (Repo-Wurzel, ganzes Repo sichtbar) wird geprüft, dass sie zusammenpassen:
//   1. jede Adresse, die tickets baut, wird von shared/handoff.js und doku gelesen (gleiche Aktion,
//      gleiche Ticket-ID, gleicher Geräteschlüssel) — und dieselben drei Aktionsnamen kennen beide,
//   2. beide Seiten laden die Skripte in der richtigen Reihenfolge und benutzen sie,
//   3. die internen Wege (brief: tickets → doku, rmm-note: doku → tickets) heißen auf beiden Seiten
//      gleich und lassen nur den jeweils richtigen Absender zu,
//   4. kein Hostname und keine Marke in den neuen Dateien.
// Die Einzelheiten testet jede App in ihrem eigenen Testordner.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const H = require(path.join(ROOT, "shared", "handoff.js"));
const CARD = require(path.join(ROOT, "tickets", "public", "device-card.js"));
const DOKU = require(path.join(ROOT, "doku", "public", "ticket-handoff.js"));

const CENTRAL = "11111111-2222-3333-4444-555555555555";

test("Jede Adresse der Karte wird von shared/handoff.js und doku gelesen — Aktion, Ticket, Gerät kommen an", () => {
  for (const action of Object.keys(CARD.ACTIONS)) {
    const u = new URL(CARD.handoffUrl("https://doku.example.test", { customer: CENTRAL, device: "g12", ticketId: 17, ticketNumber: 1042, action }));
    // Query vor dem Hash, Ziel #/geraet (so löst doku ?customer= auf, siehe deep-link.js)
    assert.equal(u.hash, "#/geraet");
    const read1 = H.read(u.search, u.hash);
    assert.deepEqual(read1.from, { app: "tickets", ref: "T-1042" });
    assert.equal(read1.values.customer, CENTRAL);
    const got = DOKU.fromHandoff(read1);
    assert.deepEqual(got, { ticketId: 17, ticketLabel: "T-1042", action, deviceKey: "g12", shown: false }, action);
    // …und führt zu einem Werkzeug der Geräteseite
    assert.match(DOKU.hashFor("/kunden/5/geraete/12", got), /^\/kunden\/5\/geraete\/12\/(werkzeuge\/(fernsteuerung|skripte)|details\/benutzer)$/);
  }
});

test("Die Karte (Zur Geräteakte) trägt keine Übergabe: weder from noch action", () => {
  const u = new URL(CARD.deviceUrl("https://doku.example.test", { customer: CENTRAL, device: "g12" }));
  assert.equal(H.read(u.search, u.hash).from, null);
  assert.equal(u.searchParams.has("action"), false);
});

test("tickets und doku kennen dieselben drei Aktionen", () => {
  assert.deepEqual(Object.keys(CARD.ACTIONS).sort(), Object.keys(DOKU.ACTIONS).sort());
  assert.deepEqual(Object.keys(DOKU.ACTIONS).sort(), ["reboot", "remote", "script"]);
});

test("Seiten laden die Skripte in Reihenfolge und benutzen sie", () => {
  const order = (html, names) => {
    const at = names.map((n) => html.indexOf(`/${n}`));
    at.forEach((i, k) => assert.ok(i > 0, `${names[k]} fehlt`));
    for (let i = 1; i < at.length; i++) assert.ok(at[i] > at[i - 1], `${names[i]} nach ${names[i - 1]}`);
  };
  const tHtml = read("tickets", "public", "index.html");
  order(tHtml, ["shared/handoff.js", "device-card.js?v=", "app.js?v="]);
  const tApp = read("tickets", "public", "app.js");
  assert.match(tApp, /window\.ticketDeviceCard/);
  assert.match(tApp, /\/api\/tickets\/\$\{t\.id\}\/device-brief/);
  assert.match(tApp, /deviceCardHtml\(t, null\)/);

  const dHtml = read("doku", "public", "index.html");
  order(dHtml, ["deep-link.js?v=", "shared/handoff.js", "ticket-handoff.js?v=", "app.js?v="]);
  const dApp = read("doku", "public", "app.js");
  assert.match(dApp, /dokuTicketHandoff\.fromHandoff\(window\.stackHandoff\.read\(/);
  assert.match(dApp, /dokuTicketHandoff\.headersFor\(/);
  // gelesen wird VOR dem Bereinigen der Adresse (replaceState), sonst wären from/action schon weg
  const resolve = dApp.slice(dApp.indexOf("async function resolveCustomerDeepLink"));
  assert.ok(resolve.indexOf("ticketHandoffFromUrl()") > 0 && resolve.indexOf("ticketHandoffFromUrl()") < resolve.indexOf("history.replaceState(null, \"\", window.location.pathname);"));
  assert.match(read("doku", "public", "device-page-ui.js"), /dokuTicketHandoff\.apply\(/);
});

test("Gerätekarte: brief — tickets ruft /api/internal/devices/:key/brief, doku lässt nur tickets herein", () => {
  assert.match(read("tickets", "lib", "device-brief.js"), /\/api\/internal\/devices\/\$\{key\}\/brief/);
  // doku: interne Routen in routes/internal.js, briefPermissionSet in routes/search.js (Welle 3, M7).
  assert.match(read("doku", "routes", "internal.js"), /"\/api\/internal\/devices",\s*\n\s*require\("\.\.\/lib\/device-brief"\)\.briefRouter\(/);
  assert.match(read("doku", "lib", "device-brief.js"), /secretMatches\(req, secret, \["tickets"\]\)/);
  assert.match(read("doku", "routes", "search.js"), /trustCallerContext\(req, \["tickets"\]\)/);
});

test("Rückkanal: rmm-note — doku ruft /api/internal/tickets/:id/rmm-note, tickets lässt nur doku herein; gleiche Arten", () => {
  assert.match(read("doku", "lib", "ticket-note.js"), /\/api\/internal\/tickets\/\$\{ticketId\}\/rmm-note/);
  const tickets = read("tickets", "server.js");
  assert.match(tickets, /app\.post\("\/api\/internal\/tickets\/:id\/rmm-note", serviceAuth\.serviceAuth\(\{ app: "tickets", allow: \["doku"\]/);
  const kinds = /const RMM_NOTE_KINDS = \[([^\]]+)\]/.exec(tickets)[1].split(",").map((s) => s.trim().replace(/"/g, "")).sort();
  assert.deepEqual(kinds, ["reboot", "remote", "script"]);
  // Was doku meldet, kennt tickets
  const noteSrc = read("doku", "lib", "ticket-note.js");
  for (const k of kinds) assert.match(noteSrc, new RegExp(`"${k}"`), k);
  // doku hängt die Middleware nach dem JSON-Parser ein (req.body) und vor die Rechte-Sperre der Schreibwege
  const server = read("doku", "server.js");
  assert.ok(server.indexOf("viaTicketMiddleware(") > server.indexOf("const globalJson = express.json"));
});

test("Kein Hostname und keine Marke in den neuen Dateien", () => {
  const files = [
    ["doku", "lib", "device-brief.js"], ["doku", "lib", "ticket-note.js"], ["doku", "public", "ticket-handoff.js"],
    ["tickets", "lib", "device-brief.js"], ["tickets", "public", "device-card.js"],
  ];
  for (const f of files) {
    const src = read(...f);
    assert.doesNotMatch(src, /emha\.app/i, f.join("/"));
    assert.doesNotMatch(src, /https?:\/\/[a-z0-9-]+\.[a-z]{2,}/i, f.join("/"));
  }
});
