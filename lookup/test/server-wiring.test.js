"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// server.js startet beim Laden sofort einen Listener und Timer — deshalb hier eine reine
// Quelltext-Prüfung der Verdrahtung, damit ein Refactoring die Drossel nicht stillschweigend
// von einer Route entfernt.
const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("teure Einzelchecks laufen durch expensiveLimit (10/min je Nutzer)", () => {
  for (const route of ["/api/tls-deep", "/api/whois", "/api/blacklist", "/api/fullcheck"]) {
    assert.match(src, new RegExp(`app\\.post\\("${route.replace(/\//g, "\\/")}", expensiveLimit, async`), route);
  }
  assert.match(src, /app\.post\("\/api\/batch-check", batchLimit, async/);
  assert.match(src, /const expensiveCheckLimiter = createRateLimiter\(10, 60000\)/);
  assert.match(src, /limitMiddleware\(expensiveCheckLimiter, rateLimitKey\)/);
  assert.match(src, /headerUtf8\(req, "X-Authentik-Username"\) \|\| currentUser\(req\)/, "Schlüssel ist der Authentik-Nutzername");
});

test("Watchlist-Läufe ersetzen die Liste nicht mehr, sondern mergen je ID", () => {
  assert.match(src, /watchlistMerge\.runRefreshPass\(sslRefresh\)/);
  assert.match(src, /watchlistMerge\.runRefreshPass\(digestRefresh\)/);
  assert.match(src, /watchlistMerge\.refreshOne\(\{ \.\.\.sslRefresh, id: req\.params\.id \}\)/);
  assert.match(src, /watchlistMerge\.refreshOne\(\{ \.\.\.digestRefresh, id: req\.params\.id \}\)/);
  // Das alte Muster (Momentaufnahme nach dem await komplett zurückschreiben) darf nicht mehr vorkommen.
  assert.doesNotMatch(src, /for \(const entry of list\) \{\s*await refresh(Watchlist|Digest)Entry\(entry\);\s*\}\s*saveWatchlist\(list\);/);
});
