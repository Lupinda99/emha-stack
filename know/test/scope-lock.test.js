// Sperrriegel (Spec 2026-12-07 „Rechte je Kunde", 4.5) in know: know filtert noch nicht nach Kunden,
// beschränkte Konten bekommen deshalb auf /api/* 403. Geprüft werden die Einhängestelle in server.js
// (Reihenfolge, Optionen exakt wie dort) und das Verhalten dieser Optionen. Der Test baut die App
// nicht auf (ohne Port, Datenbank und Fremdpakete lauffähig) und beweist deshalb NICHT, dass
// server.js beim Start fehlerfrei läuft — das deckt der Start-Test der CI ab.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const kit = require("@emha/stack-core/scope-testkit");
const { headerUtf8 } = require("@emha/stack-core/http");
const { scopeLock, LOCK_MESSAGE } = require("@emha/stack-core/stack-scope");

const APP = "know";
const SRC = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const PUBLIC_PATHS = ["/share/abc","/share/abc/attachments/1/download"]; // öffentliche Wege der App: nie gesperrt

// Die Optionen genau so, wie server.js sie einhängt.
function mountedOptions() {
  assert.equal(SRC.split("scopeLock(").length - 1, 1, "scopeLock( muss genau einmal in server.js stehen");
  const open = SRC.indexOf("scopeLock(") + "scopeLock".length;
  let depth = 0;
  let close = open;
  for (; close < SRC.length; close += 1) {
    if (SRC[close] === "(") depth += 1;
    else if (SRC[close] === ")" && (depth -= 1) === 0) break;
  }
  return new Function("headerUtf8", `return (${SRC.slice(open + 1, close)});`)(headerUtf8);
}

let stub;
let mw;
const saved = process.env.SCOPE_ENFORCE;
before(() => {
  process.env.SCOPE_ENFORCE = "on";
  stub = kit.settingsStub({ app: APP, centralA: "c-a" });
  mw = scopeLock(mountedOptions());
});
after(() => {
  stub.restore();
  if (saved === undefined) delete process.env.SCOPE_ENFORCE;
  else process.env.SCOPE_ENFORCE = saved;
});
const run = (account, p, method = "GET") => kit.runMiddleware(mw, { method, path: p, headers: kit.headersFor(account) });

test("Einhängestelle: nach der Rechte-Prüfung, vor allen /api/-Routen, App-Name stimmt", () => {
  const at = SRC.indexOf("scopeLock(");
  assert.ok(SRC.indexOf("appLock(") >= 0 && SRC.indexOf("appLock(") < at, "erst die App-Sperre, dann der Sperrriegel");
  const perms = SRC.search(/perms\.middleware\(PERM_RULES\)/);
  assert.ok(perms >= 0 && perms < at, "der Sperrriegel hängt direkt nach den Rechten");
  const firstRoute = SRC.search(/\bapp\.(get|post|put|patch|delete|all)\(\s*["'`]\/api\/(?!internal)/);
  assert.ok(firstRoute < 0 || firstRoute > at, "keine /api/-Route vor dem Sperrriegel");
  assert.equal(mountedOptions().app, APP);
});

test("beschränkte Konten: 403 mit Hinweis auf /api/*, auch beim Schreiben", async () => {
  for (const acct of ["nurA", "leer"]) {
    for (const [method, p] of [["GET", "/api/irgendwas"], ["POST", "/api/irgendwas/1"], ["DELETE", "/api/me"]]) {
      const r = await run(acct, p, method);
      assert.equal(r.status, 403, `${acct} ${method} ${p}`);
      assert.deepEqual(r.json, { error: LOCK_MESSAGE, scopeLocked: true });
    }
  }
});

test("Unbeschränkte, Superuser, Dienstpfade, Seiten und öffentliche Wege laufen durch", async () => {
  for (const acct of ["unbeschraenkt", "superuser"]) assert.equal((await run(acct, "/api/irgendwas")).next, true, acct);
  for (const acct of ["nurA", "leer"]) {
    for (const p of ["/api/internal/foo", "/api/health", "/", "/index.html", ...PUBLIC_PATHS]) {
      assert.equal((await run(acct, p)).next, true, `${acct} ${p}`);
    }
  }
  const noUser = await kit.runMiddleware(mw, { method: "GET", path: "/" });
  assert.equal(noUser.next, true, "Seiten ohne Benutzer");
});

test("SCOPE_ENFORCE=off (Vorgabe) und log: nichts ändert sich", async () => {
  for (const mode of ["off", "log"]) {
    process.env.SCOPE_ENFORCE = mode;
    try {
      for (const acct of ["nurA", "leer", "unbeschraenkt"]) assert.equal((await run(acct, "/api/irgendwas")).next, true, `${mode} ${acct}`);
    } finally {
      process.env.SCOPE_ENFORCE = "on";
    }
  }
  assert.ok(stub.calls.length > 0, "im Modus on wurde die Rechte-Auskunft befragt");
});

// Probebetrieb 12-07: das Handbuch (Kapitel aus know/handbuch/*.md, kein Kundenbezug) bleibt für
// beschränkte Konten lesbar — sonst führte „Handbuch“ für sie ins Leere. /api/me nennt nur das eigene
// Konto (Kontomenü der Handbuchseite). Schreiben und der Rest von know bleiben gesperrt.
test("Handbuch bleibt für beschränkte Konten lesbar, Schreiben und der Rest von know nicht", async () => {
  for (const acct of ["nurA", "leer"]) {
    for (const p of ["/api/handbuch", "/api/handbuch/suche", "/api/handbuch/kapitel/benutzer-und-rechte", "/api/me"]) {
      assert.equal((await run(acct, p)).next, true, `${acct} GET ${p}`);
      assert.equal((await run(acct, p, "HEAD")).next, true, `${acct} HEAD ${p}`);
    }
    for (const [method, p] of [
      ["PUT", "/api/handbuch/kapitel/x/portal"], ["GET", "/api/handbuch/kapitel/x/portal"], ["POST", "/api/handbuch"],
      ["PUT", "/api/me"], ["GET", "/api/me/x"], ["GET", "/api/handbuchx"], ["GET", "/api/people"], ["GET", "/api/entries"],
    ]) {
      const r = await run(acct, p, method);
      assert.equal(r.status, 403, `${acct} ${method} ${p}`);
      assert.deepEqual(r.json, { error: LOCK_MESSAGE, scopeLocked: true });
    }
  }
});

test("lesbare Pfade sind genau die Lese-Routen des Handbuchs und /api/me", () => {
  const { readable } = mountedOptions();
  assert.ok(readable instanceof RegExp);
  const sample = (p) => p.replace(/:[A-Za-z]+/g, "x");
  const routes = [...SRC.matchAll(/\bapp\.(get|post|put|patch|delete|all)\(\s*["'`](\/api\/[^"'`]*)["'`]/g)].map((m) => ({ method: m[1], path: m[2] }));
  assert.ok(routes.length > 30, `zu wenige Routen gefunden (${routes.length})`);
  const open = routes.filter((r) => readable.test(sample(r.path)));
  assert.deepEqual(open.map((r) => `${r.method} ${r.path}`).sort(), [
    "get /api/handbuch", "get /api/handbuch/kapitel/:slug", "get /api/handbuch/suche", "get /api/me",
  ]);
});
