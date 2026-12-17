// Welle 3b (Live-Test Welle 3): Regelinhalte nur für Verwalter, Retry-After bei 429, doppelte
// Anzeigenamen in der Tafel, und die Layout-/Loslass-Regeln der Dispositionstafel (B1/B2/B4/B5/B6).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-w3b-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.ICAL_FAIL_MAX = "3";
delete process.env.TICKETS_SMTP_HOST;

const ROLES = {
  "e.lesend": ["tickets.alle-sehen"],
  "e.verwalter": ["automatisierungen.verwalten", "tickets.bearbeiten", "tickets.planen"],
};
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ source: "rollen", roles: ["Test"], permissions: ROLES[user] || [] }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const DISPATCH = require("../lib/dispatch");

const who = (u) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": u, "X-Authentik-Name": u, "X-Authentik-Email": `${u}@example.test`, "X-Authentik-Groups": "tool-tickets" });
let server;
let base;

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); settings.close(); });

test("B7: GET /api/automations und rmm-status nur mit „Regeln verwalten“", async () => {
  const get = (u, p) => fetch(`${base}${p}`, { headers: who(u) });
  const r1 = await get("e.lesend", "/api/automations");
  assert.equal(r1.status, 403);
  assert.ok(!(await r1.text()).includes("automations\":["), "keine Regelinhalte im Fehler");
  assert.equal((await get("e.lesend", "/api/automations/rmm-status")).status, 403);
  const ok = await get("e.verwalter", "/api/automations");
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray((await ok.json()).automations));
  assert.equal((await get("e.verwalter", "/api/automations/rmm-status")).status, 200);
});

test("B8: 429 der Bremsen trägt Retry-After (ICS-Sperre und allgemeine Bremse)", async () => {
  const feed = (name) => fetch(`${base}/api/public/ical/${name}.ics`, { headers: { "X-Internal-Auth": "test", "X-Forwarded-For": "203.0.113.50" } });
  for (let i = 0; i < 3; i++) assert.equal((await feed(`kaputt${i}`)).status, 404);
  const blocked = await feed("kaputt9");
  assert.equal(blocked.status, 429);
  const wait = Number(blocked.headers.get("retry-after"));
  assert.ok(wait >= 1 && wait <= 600, `Retry-After ${blocked.headers.get("retry-after")}`);
  // allgemeine Bremse (lib/ratelimit.js)
  const { rateLimiter } = require("../lib/ratelimit");
  const limit = rateLimiter({ windowMs: 60000, max: 1 });
  const res = { headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, type() { return this; }, send() { return this; } };
  limit({ ip: "1.1.1.1" }, res, () => {});
  limit({ ip: "1.1.1.1" }, res, () => {});
  assert.equal(res.code, 429);
  assert.ok(Number(res.headers["Retry-After"]) >= 1);
  // consume(): ein weiterer Aufruf innerhalb einer zugelassenen Anfrage zählt mit (Assistent, zweiter Modellaufruf).
  const two = rateLimiter({ windowMs: 60000, max: 2 });
  let passed = 0;
  two({ ip: "2.2.2.2" }, res, () => { passed += 1; });
  assert.equal(passed, 1);
  assert.equal(two.consume({ ip: "2.2.2.2" }), true, "zweiter Aufruf noch im Kontingent");
  assert.equal(two.consume({ ip: "2.2.2.2" }), false, "dritter nicht mehr");
  two({ ip: "2.2.2.2" }, res, () => { passed += 1; });
  assert.equal(passed, 1, "die nächste Anfrage wird abgewiesen");
});

test("B8: zwei Konten mit gleichem Anzeigenamen bekommen in der Tafel den Benutzernamen dazu", async () => {
  const db = getDb();
  const ins = db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, 1)");
  ins.run("akadmin", "Moritz Häberle", "a@x");
  ins.run("moritz.haeberle", "Moritz Häberle", "m@x");
  ins.run("anna", "Anna Eins", "n@x");
  const cid = db.prepare("INSERT INTO customers (name, active, created_at) VALUES ('W3b GmbH', 1, 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, priority, assignee, created_at, updated_at) VALUES ((SELECT COALESCE(MAX(number),1000)+1 FROM tickets), ?, 'x', 'offen', 'normal', 'moritz.haeberle', 1, 1)").run(cid);
  const list = await DISPATCH.technicians(db, { from: "2030-01-07", to: "2030-01-13", me: "akadmin", names: new Map(), permsFor: null, isLocked: null });
  const names = Object.fromEntries(list.map((t) => [t.username, t.name]));
  assert.equal(names.akadmin, "Moritz Häberle (akadmin)");
  assert.equal(names["moritz.haeberle"], "Moritz Häberle (moritz.haeberle)");
  assert.ok(list.filter((t) => t.name === "Moritz Häberle").length === 0, "kein Konto trägt den nackten doppelten Namen");
});

// --- Tafel: Layout und Loslassen (Quelltext-Regeln; das Verhalten prüft der jsdom-Rauchtest) ------------------
const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");

test("B1: die Vorschau-Leiste behält ihren Platz und das Ziel kommt vom Zeiger beim Loslassen", () => {
  const js = pub("dispatch.js");
  const css = pub("dispatch.css");
  const paint = js.slice(js.indexOf("const clearPreview"), js.indexOf("// Zielberechnung aus der Zeigerposition"));
  assert.ok(paint.length > 200 && !/\.hidden\s*=/.test(paint), "Leiste nie per hidden aus dem Fluss nehmen");
  assert.match(js, /class="disp-preview-bar is-idle" id="disp-preview"/);
  assert.match(css, /\.disp-preview-bar\s*\{[^}]*min-height/);
  assert.match(css, /\.disp-preview-bar\.is-idle\s*\{\s*visibility:\s*hidden/);
  const up = js.slice(js.indexOf("function onUp("), js.indexOf("function onCancel("));
  assert.match(up, /slotFor\(ev\.clientX,\s*ev\.clientY\)/, "Ziel beim Loslassen aus elementFromPoint");
  assert.ok(!/const slot = d\.slot/.test(up), "nicht der zuletzt gemalte Stand");
});

test("B2: die Tafel schiebt die Seite nicht auseinander (Grid-Spuren mit minmax(0,1fr))", () => {
  const css = pub("dispatch.css");
  assert.match(css, /\.disp-main\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.disp-side\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.disp-scroll\s*\{[^}]*overflow-x:\s*auto/);
});

test("B4/B5/B6: Zählungs-Dialog breit, Regel-Dialog räumt Fehler weg und startet ausgeschaltet, Link ersetzen mit Rückfrage", () => {
  assert.match(pub("unit-pricing.js"), /openDialog\(`\s*<h2>Zählung[\s\S]*?classList\.add\("is-form"\)/);
  const app = pub("app.js");
  assert.match(app, /clearFormError = \(\) => stackDialog\.clearFieldError\(overlay\)/);
  assert.match(app, /addEventListener\("change", clearFormError\)/);
  assert.match(app, /id="au-active" \$\{existing && a\.active !== false \? "checked" : ""\}/, "neue Regel: Aktiv nicht vorbelegt");
  assert.match(pub("dispatch.js"), /status\.exists && !\(await stackDialog\.confirm\(/);
});
