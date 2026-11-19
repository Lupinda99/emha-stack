// „Keine Listen- oder Detailantwort enthält ein Klartext-Passwort" (Paket doku-passwort).
//
// server.js lässt sich in keinem Test laden (initDb/listen beim Import), die HTTP-Tests für den
// Einzelabruf stehen deshalb in secret-routes-db.test.js. Diese Datei hält die übrigen Routen am
// Quelltext fest — ohne Datenbank, in jedem `node --test`-Lauf:
//   1. decryptIfAllowed (entschlüsselt ein Geheimnis für eine Antwort) gibt es nur noch in den
//      Exporten (IT-Dokumentation-PDF, Notfallblatt mit Passwörtern).
//   2. Jede Route, die eine Zeile einer Geheimnis-Tabelle vollständig liest (SELECT * / x.*) und
//      JSON antwortet, maskiert sie (maskSecret/publicRecord) — oder steht mit Begründung in ALLOW.
//   3. Die generischen Datensatzrouten antworten über publicRecord.
//   4. Die Registry im DB-Test, lib/secret-history.js TARGETS und server.js passen zusammen.
//   5. Die Oberfläche liest kein Passwort mehr aus Listendaten, jedes Auge hat eine Abruf-URL.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (p) => fs.readFileSync(path.join(__dirname, p), "utf8");
// Seit Welle 3 (M7) stehen die Routen in routes/ und rmm/: geprüft wird der gesamte Server-Quelltext
// in Registrierreihenfolge (test/server-source.js), die Module im register()-Rumpf eingerückt.
const server = require("./test/server-source").serverSource();

const SECRET_TABLES = ["access_credentials", "general_devices", "it_users", "licenses", "wlans", "network_overview"];

// Route-Stücke: vom Beginn eines app.<methode>(-Aufrufs bis zum schließenden `});` in derselben
// Einrückung (server.js und routes/ sind durchgehend so formatiert, auch im registerRecordType-Rumpf).
function routeChunks(src) {
  const re = /^([ \t]*)app\.(get|post|put|patch|delete)\(\s*(["`])([^"`]+)\3/gm;
  const out = [];
  let m;
  while ((m = re.exec(src))) {
    const close = src.indexOf(`\n${m[1]}});`, m.index);
    out.push({ method: m[2].toUpperCase(), path: m[4], body: src.slice(m.index, close < 0 ? src.length : close) });
  }
  return out;
}

function functionBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Funktion ${name} nicht gefunden`);
  // Ende: nächste Funktion bzw. Route in derselben Einrückung wie die Funktion selbst.
  const indent = /^[ \t]*/.exec(src.slice(src.lastIndexOf("\n", start) + 1))[0];
  const next = src.slice(start + 10).search(new RegExp(`\\n${indent}(async )?function |\\n${indent}app\\.(get|post|put|patch|delete)\\(`));
  return { start, end: next < 0 ? src.length : start + 10 + next };
}

test("decryptIfAllowed nur noch in den Exporten", () => {
  const pdf = functionBody(server, "buildItDokuPdfBuffer");
  const def = server.indexOf("function decryptIfAllowed(");
  const re = /decryptIfAllowed\(/g;
  let m;
  const outside = [];
  while ((m = re.exec(server))) {
    if (m.index === def + "function ".length) continue;
    // Getter im deps-Kontext von server.js (`get decryptIfAllowed() { … }`) reicht nur weiter, ruft nicht auf.
    if (server.slice(m.index - 4, m.index) === "get ") continue;
    if (m.index >= pdf.start && m.index < pdf.end) continue;
    outside.push(server.slice(0, m.index).split("\n").length);
  }
  assert.deepEqual(outside, [], `decryptIfAllowed außerhalb des PDF-Exports in server.js, Zeile(n) ${outside.join(", ")}`);

  const tools = read("tools-routes.js");
  const nf = tools.indexOf('"/api/customers/:id/notfallblatt"');
  const uses = [...tools.matchAll(/decryptIfAllowed\(/g)].map((x) => x.index).filter((i) => i > tools.indexOf("function register"));
  assert.ok(uses.length > 0);
  for (const i of uses) assert.ok(i > nf && i < tools.indexOf("§6.4", nf), "tools-routes.js: decryptIfAllowed nur im Notfallblatt");
});

// Routen, die eine Geheimnis-Zeile vollständig lesen, aber nichts davon ausliefern — mit Grund.
const ALLOW = new Map([
  ["DELETE /api/wlans/:id", "legt die Zeile in den Papierkorb, antwortet 204"],
  ["GET /api/wlans/:id/qrcode.svg", "QR-Code ist selbst ein Einzelabruf mit Recht und Verlaufseintrag"],
  ["POST /api/customers/:id/general-devices/import-commit", "Netzwerk-Scan: liest Bestandszeilen zum Abgleich, antwortet nur mit Zählern"],
  ["PUT /api/locations/:id/network-overview", "liest die bisherige Zeile für Teil-Update und Historie, antwortet 204"],
]);

test("Routen mit vollständig gelesener Geheimnis-Zeile antworten maskiert", () => {
  const offenders = [];
  const selectAll = new RegExp(`SELECT (?:\\*|[a-z]+\\.\\*)[^\`]*FROM (${SECRET_TABLES.join("|")})\\b`);
  for (const r of routeChunks(server)) {
    if (!selectAll.test(r.body)) continue;
    if (!/res\.(status\(\d+\)\.)?json\(/.test(r.body)) continue;
    if (/maskSecret\(|publicRecord\(/.test(r.body)) continue;
    const key = `${r.method} ${r.path}`;
    if (ALLOW.has(key)) continue;
    offenders.push(key);
  }
  assert.deepEqual(offenders, [], "diese Routen lesen eine Geheimnis-Zeile und antworten ohne maskSecret/publicRecord");
});

test("generische Datensatzrouten (Liste, Anlegen, Ändern) antworten über publicRecord", () => {
  const rt = server.slice(server.indexOf("function registerRecordType("), server.search(/\n[ \t]*registerRecordType\(app, \{/));
  const list = rt.slice(rt.indexOf("app.get(`/api/customers/:id/${urlSegment}`"), rt.indexOf("app.post(`/api/customers/:id/${urlSegment}`"));
  assert.match(list, /publicRecord\(rt, r,/);
  const patch = rt.slice(rt.indexOf("app.patch(`/api/${urlSegment}/:id`"), rt.indexOf("app.delete(`/api/${urlSegment}/:id`"));
  assert.match(patch, /publicRecord\(rt, rows\[0\]/);
  const insert = server.slice(server.indexOf("async function insertRecordRow("), server.indexOf("function sendFieldError("));
  assert.match(insert, /publicRecord\(rt, rows\[0\]/);
  // publicRecord maskiert jedes Geheimnis.
  const pr = server.slice(server.indexOf("function publicRecord("), server.indexOf("function registerRecordType("));
  assert.match(pr, /if \(rt\.secret\) return maskSecret\(row, rt\.encryptedField\)/);
});

function secretRegistrations() {
  const out = [];
  const re = /\n([ \t]*)registerRecordType\(app, \{([\s\S]*?)\n\1\}\);/g;
  let m;
  while ((m = re.exec(server))) {
    const body = m[2];
    const get = (k) => (new RegExp(`\\b${k}: "([^"]+)"`).exec(body) || [])[1];
    out.push({ table: get("table"), urlSegment: get("urlSegment"), encryptedField: get("encryptedField"), secret: /\bsecret: true/.test(body) });
  }
  return out;
}

test("Registry, Historien-Ziele und Test-Registry passen zu server.js", () => {
  const regs = secretRegistrations();
  assert.ok(regs.length >= 5, "registerRecordType-Aufrufe gefunden");
  const secret = regs.filter((r) => r.secret);
  const { TARGETS } = require("./lib/secret-history");
  for (const r of secret) {
    assert.ok(TARGETS[r.table] && TARGETS[r.table].fields.includes(r.encryptedField), `${r.table}.${r.encryptedField} fehlt in secret-history TARGETS`);
  }
  assert.ok(TARGETS.wlans && TARGETS.network_overview);
  const dbTest = read("secret-routes-db.test.js");
  for (const r of secret) {
    assert.ok(dbTest.includes(`table: "${r.table}", urlSegment: "${r.urlSegment}", encryptedField: "${r.encryptedField}"`), `${r.table} fehlt in der Registry von secret-routes-db.test.js`);
  }
  const { isRevealPath } = require("./secret-routes");
  for (const r of secret) assert.ok(isRevealPath(`/api/${r.urlSegment}/1/reveal`), `Schreibsperre kennt /api/${r.urlSegment}/:id/reveal nicht`);
});

test("Oberfläche: kein Passwort aus Listendaten, jedes Auge mit Abruf-URL", () => {
  for (const file of [...require("./test/app-source").appFiles(), "public/device-file-ui.js"]) {
    const src = read(file);
    // Früher: resolveValue las den Klartext aus dem Listeneintrag.
    assert.ok(!/\?\.passwort \|\| ""|item\.passwort;|d\.passwort \|\| ""/.test(src), `${file}: liest ein Passwort aus Listendaten`);
    const calls = [...src.matchAll(/sensitiveWrapHtml\(([^;]*?)\)\}/g)].map((m) => m[1]);
    for (const c of calls) assert.match(c, /reveal/, `${file}: sensitiveWrapHtml ohne Abruf-URL: ${c.slice(0, 80)}`);
  }
});

test("Weitere Klartext-Wege: QR-Code und BitLocker/LAPS mit gemeinsamem Zähler und no-store", () => {
  const qr = routeChunks(server).find((r) => r.path === "/api/wlans/:id/qrcode.svg");
  assert.ok(qr, "QR-Route gefunden");
  assert.match(qr.body, /rateLimit\.perUser\(secretRoutes\.REVEAL_PER_MINUTE, "secret-reveal"/);
  assert.match(qr.body, /Cache-Control", "no-store"/);
  const ds = read("device-secrets-routes.js");
  assert.match(ds, /perUser\(REVEAL_PER_MINUTE, "secret-reveal"/);
  assert.match(ds, /app\.post\("\/api\/device-secrets\/:id\/reveal", limiter,/);
  assert.match(ds, /Cache-Control", "no-store"/);
  const { lookupFor } = require("./lib/trashed-customer-guard");
  assert.ok(lookupFor("POST", "/api/device-secrets/5/reveal"), "Papierkorb-Schutz kennt device-secrets");
  assert.ok(lookupFor("POST", "/api/secret-history/5/reveal"), "Papierkorb-Schutz kennt secret-history");
});

test("Excel-Import prüft eindeutige Felder vorab (Bestand und innerhalb der Datei)", () => {
  // Beide Commit-Routen (ein Datentyp / ganze Mappe) prüfen über validateBulkRows vor dem ersten
  // insertRecordRow; die Prüfung selbst kennt Bestand (assertUniqueInCustomer) und Datei (seenUnique).
  for (const path of ["/api/customers/:id/bulk-import/:urlSegment/commit", "/api/customers/:id/bulk-import-all/commit"]) {
    const route = routeChunks(server).find((r) => r.path === path && r.method === "POST");
    assert.ok(route, `Import-Route gefunden: ${path}`);
    const pre = route.body.slice(0, route.body.indexOf("insertRecordRow("));
    assert.match(pre, /validateBulkRows\(/, path);
  }
  const helper = server.slice(server.indexOf("async function validateBulkRows("), server.indexOf("app.post(`/api/customers/:id/bulk-import/:urlSegment/commit`"));
  assert.match(helper, /seenUnique/);
  assert.match(helper, /assertUniqueInCustomer\(target\.rt/);
});
