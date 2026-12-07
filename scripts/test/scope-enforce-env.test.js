// Kundenkreis (docs/betrieb/kundenkreis.md): der Schalter SCOPE_ENFORCE muss in jedem Container
// ankommen, dessen App den Kundenkreis durchsetzt (@emha/stack-core/stack-scope) — sonst bleibt die
// App still bei „off", während die anderen schon sperren. settings wertet ihn für den
// Empfängerfilter der Benachrichtigungen aus. Global über SCOPE_ENFORCE, je App übersteuerbar über
// SCOPE_ENFORCE_<APP> (Notbremse); die Vorgabe „off" steht in docker-compose.yml, nicht in der App.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8").replace(/\r\n/g, "\n");

function serviceBlock(name) {
  const lines = compose.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

const apps = [...new Set([...require("./lib/stack-core").appsUsing("stack-scope"), "settings"])].sort();

test("es gibt Apps mit stack-scope (sonst prüft dieser Test nichts)", () => {
  assert.ok(apps.length >= 12, apps.join(", "));
});

test("jede App mit Kundenkreis bekommt SCOPE_ENFORCE (global, je App übersteuerbar, Vorgabe off)", () => {
  const missing = [];
  for (const app of apps) {
    const block = serviceBlock(app);
    if (!block) { missing.push(`${app}: kein Dienst in docker-compose.yml`); continue; }
    const own = `SCOPE_ENFORCE_${app.toUpperCase().replace(/-/g, "_")}`;
    const want = `SCOPE_ENFORCE: \${${own}:-\${SCOPE_ENFORCE:-off}}`;
    if (!block.split("\n").some((l) => l.trim() === want)) missing.push(`${app}: erwartet „${want}"`);
  }
  assert.deepEqual(missing, []);
});

test("kein Dienst bekommt den Schalter, ohne ihn auszuwerten", () => {
  const extra = [];
  for (const m of compose.matchAll(/^  ([a-z0-9-]+):\n(?:(?!^  \S)[^\n]*\n)*?^\s+SCOPE_ENFORCE:/gm)) {
    if (!apps.includes(m[1])) extra.push(m[1]);
  }
  assert.deepEqual(extra, []);
});

test(".env.example und Betriebsdoku nennen den Schalter", () => {
  assert.match(fs.readFileSync(path.join(root, ".env.example"), "utf8"), /^SCOPE_ENFORCE=$/m);
  const doc = fs.readFileSync(path.join(root, "docs", "betrieb", "kundenkreis.md"), "utf8");
  assert.match(doc, /SCOPE_ENFORCE_<APP>/);
});
