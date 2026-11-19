// Wächter (Ereignis-Rückgrat, 2026-10-01): jeder Ereignisname, den eine App an settings
// POST /api/internal/notify schickt, steht im Benachrichtigungskatalog settings/lib/events.js.
// Sonst antwortet settings mit 400 „Unbekanntes Ereignis" und die Mail/Glocke kommt nie an —
// genau so liefen doku.deadline_reminder und go.links_weekly monatelang ins Leere.
//
// Gesucht wird in jeder Quelldatei einer App, die `notify(` aufruft (lib/stack-mail.js-Client oder
// eigene Hülle), nach Zeichenketten der Form "<app>.<ereignis>". Rechte-Schlüssel (stack-perms
// Katalog) und Dateinamen (*.sqlite, *.html …) sind keine Ereignisse und fallen heraus.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const { EVENTS } = require(path.join(root, "settings", "lib", "events.js"));
const { ALL_KEYS } = require(path.join(root, "packages", "stack-core", "stack-perms.js"));

const APPS = ["tickets", "status", "doku", "share", "runbooks", "emergency", "go", "know", "pass", "portal", "customers", "lookup", "labels", "speak", "profile", "sites"];
const NAME_RE = new RegExp(`["'\`]((?:${APPS.join("|")})\\.[a-z][a-z_]*(?:\\.[a-z][a-z_]*)?)["'\`]`, "g");
const FILE_SUFFIX = /\.(db|sqlite|json|html|js|mjs|css|pdf|zip|zpl|csv|txt|md|png|svg|xml|log|tmp)$/;
const PERMS = new Set(ALL_KEYS);

// Ereignisnamen in einem Quelltext — nur, wenn er notify( aufruft.
function eventNamesIn(src) {
  if (!/\bnotify\s*\(/.test(src)) return [];
  const out = new Set();
  for (const m of src.matchAll(NAME_RE)) {
    const name = m[1];
    if (PERMS.has(name) || FILE_SUFFIX.test(name)) continue;
    out.add(name);
  }
  return [...out];
}

function missingFrom(catalog, names) {
  const known = new Set(catalog.map((e) => e.event));
  return names.filter((n) => !known.has(n));
}

function sourceFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "public", "test", "tests", "unit", "migrations", "handbuch", "data", "dev"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, acc);
    else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js") && !/^seed-demo/.test(entry.name)) acc.push(full);
  }
  return acc;
}

test("Wächter findet einen fehlenden Eintrag (rot bei Lücke)", () => {
  const src = `stackMail.notify({ app: "doku", event: "doku.gibt_es_nicht", recipients: {} });\nconst perm = "doku.write";\nconst file = "status.db";`;
  const names = eventNamesIn(src);
  assert.deepEqual(names, ["doku.gibt_es_nicht"], "Rechte-Schlüssel und Dateinamen zählen nicht");
  assert.deepEqual(missingFrom(EVENTS, names), ["doku.gibt_es_nicht"]);
  assert.deepEqual(eventNamesIn(`const x = "doku.gibt_es_nicht";`), [], "ohne notify( kein Befund");
});

test("jedes an settings gemeldete Ereignis steht im Katalog settings/lib/events.js", () => {
  const found = new Map();
  for (const app of APPS) {
    const dir = path.join(root, app);
    if (!fs.existsSync(dir)) continue;
    for (const file of sourceFiles(dir)) {
      for (const name of eventNamesIn(fs.readFileSync(file, "utf8"))) {
        if (!found.has(name)) found.set(name, path.relative(root, file));
      }
    }
  }
  assert.ok(found.size >= 15, `nur ${found.size} Ereignisnamen gefunden — Suchmuster kaputt?`);
  const missing = missingFrom(EVENTS, [...found.keys()]).map((n) => `${n} (${found.get(n)})`);
  assert.deepEqual(missing, [], `nicht im Katalog settings/lib/events.js: ${missing.join(", ")}`);
});
