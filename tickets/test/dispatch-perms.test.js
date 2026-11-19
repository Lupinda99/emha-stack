// Disposition: der ICS-Feed folgt den Rechten der Person (ausgeschieden/ohne Ticketrechte = 404) und
// die öffentlichen Browser-Skripte definieren keine globalen Namen doppelt (ein späteres Skript
// überschrieb sonst still eine Funktion des früheren, z. B. openMoveDialog).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-dispatch-perms-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const ROLES = {
  "e.tech": ["tickets.bearbeiten", "tickets.planen"],
  "f.raus": ["tickets.anlegen"],
};
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ source: "rollen", roles: ["Test"], permissions: ROLES[user] || [] }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ICAL = require("../lib/ical");

let server;
let base;
async function feed(key) {
  const res = await fetch(`${base}/api/public/ical/${key}.ics`, { headers: { "X-Internal-Auth": "test" } });
  return res.status;
}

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

test("Feed: nur mit Ticketrechten ausgeliefert, sonst 404 — ohne die Fehlversuchssperre zu füttern", async () => {
  const db = getDb();
  const good = ICAL.createFeed(db, "e.tech", Date.now());
  const gone = ICAL.createFeed(db, "f.raus", Date.now());
  assert.equal(await feed(good), 200);
  for (let i = 0; i < 25; i++) assert.equal(await feed(gone), 404, "ausgeschieden/ohne Rechte");
  assert.equal(await feed(good), 200, "gültiger Feed bleibt erreichbar");
  // Rechte kommen zurück → Feed lebt wieder (der Schlüssel selbst blieb gültig)
  ROLES["f.raus"] = ["tickets.planen"];
  const { clearCache } = require("@emha/stack-core/stack-perms");
  if (clearCache) clearCache();
  assert.equal(await feed(gone), 200);
});

test("Öffentliche Skripte: keine globale Funktion/Konstante doppelt über die Ladereihenfolge der index.html", () => {
  const dir = path.join(__dirname, "..", "public");
  const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
  const files = [...html.matchAll(/<script src="\/([\w.-]+\.js)(?:\?[^"]*)?"/g)].map((m) => m[1]).filter((f) => fs.existsSync(path.join(dir, f)));
  assert.ok(files.includes("app.js") && files.includes("dispatch.js"));
  const seen = new Map();
  const clashes = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    // nur Deklarationen am Zeilenanfang (Spalte 0) sind global; Eingerückte liegen in Funktionen/Blöcken
    for (const m of src.matchAll(/^(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|(?:const|let|var|class)\s+([A-Za-z_$][\w$]*))/gm)) {
      const name = m[1] || m[2];
      if (seen.has(name) && seen.get(name) !== f) clashes.push(`${name}: ${seen.get(name)} und ${f}`);
      else seen.set(name, f);
    }
  }
  assert.deepEqual(clashes, []);
});

test("Protokoll-POST: die Zeile in server.js ist nur der größere Rumpfparser, den Handler gibt es einmal", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const lines = src.split("\n").filter((l) => /app\.post\("\/api\/tickets\/:id\/protocols"/.test(l));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /express\.json\(\{ limit: PROT\.BODY_LIMIT \}\)\);\s*$/, "nur Middleware ohne Handler");
  const lib = fs.readFileSync(path.join(__dirname, "..", "lib", "protocols.js"), "utf8");
  assert.equal((lib.match(/app\.post\("\/api\/tickets\/:id\/protocols"/g) || []).length, 1);
});
