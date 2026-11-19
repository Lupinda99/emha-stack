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
  for (const route of ["/api/tls-deep", "/api/whois", "/api/blacklist", "/api/fullcheck", "/api/path-diagnosis"]) {
    assert.match(src, new RegExp(`app\\.post\\("${route.replace(/\//g, "\\/")}", expensiveLimit, async`), route);
  }
  assert.match(src, /app\.post\("\/api\/batch-check", batchLimit, async/);
  assert.match(src, /const expensiveCheckLimiter = createRateLimiter\(10, 60000\)/);
  assert.match(src, /limitMiddleware\(expensiveCheckLimiter, rateLimitKey\)/);
  assert.match(src, /headerUtf8\(req, "X-Authentik-Username"\) \|\| currentUser\(req\)/, "Schlüssel ist der Authentik-Nutzername");
});

test("Watchlist-Läufe melden Befundwechsel an tickets — unter EINEM Schloss (Re-Audit R3 L-R1)", () => {
  assert.match(src, /const ticketLock = watchlistMerge\.createLock\(\);/);
  assert.match(src, /refreshEntry: async \(entry\) => refreshBlacklistEntry\(await refreshWatchlistEntry\(entry\)\)/);
  assert.match(src, /refreshEntry: refreshDigestEntry,/);
  // Beide Läufe melden über dieselbe Funktion und dasselbe Schloss.
  assert.equal((src.match(/process: processTickets,\s*lock: ticketLock,/g) || []).length, 2);
  assert.match(src, /fields: watchlistMerge\.CHECK_FIELDS,/);
  assert.match(src, /fields: watchlistMerge\.DIGEST_FIELDS,/);
  assert.match(src, /app\.put\("\/api\/watchlist\/:id\/ticket-rule", async/);
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ""), /TICKETS_ALERTS_SECRET/, "kein altes Dienst-Geheimnis mehr (vf-w3b-auth)");
  // Löschen meldet feuernde Befunde als erledigt; Outbox wird nachgeholt; Digest-Erstlauf nach 10 min.
  assert.match(src, /watchTickets\.process\(\{ \.\.\.entry \}, \{ disable: true, reason: "Eintrag wurde von der Watchlist gelöscht\." \}\)/);
  assert.match(src, /watchTickets\.retryPending\(\)/);
  assert.match(src, /firstRunDelayMs: 10 \* 60 \* 1000/);
});

test("Watchlist-Läufe ersetzen die Liste nicht mehr, sondern mergen je ID", () => {
  // Seit 2026-09-22 mit `skip` für Kunden im zentralen Papierkorb (lib/customer-trash.js).
  assert.match(src, /watchlistMerge\.runRefreshPass\(\{ \.\.\.sslRefresh, skip: await skipForRuns\(\) \}\)/);
  assert.match(src, /watchlistMerge\.runRefreshPass\(\{ \.\.\.digestRefresh, skip: await skipForRuns\(\) \}\)/);
  assert.match(src, /watchlistMerge\.refreshOne\(\{ \.\.\.sslRefresh, id: req\.params\.id \}\)/);
  assert.match(src, /watchlistMerge\.refreshOne\(\{ \.\.\.digestRefresh, id: req\.params\.id \}\)/);
  // Das alte Muster (Momentaufnahme nach dem await komplett zurückschreiben) darf nicht mehr vorkommen.
  assert.doesNotMatch(src, /for \(const entry of list\) \{\s*await refresh(Watchlist|Digest)Entry\(entry\);\s*\}\s*saveWatchlist\(list\);/);
});

test("Kunden im Papierkorb: Liste gefiltert, Direktaufruf 404, Läufe überspringen", () => {
  assert.match(src, /forList\(readWatchlist\(\), await customersProxy\.trashedIds\(\), await customersProxy\.directory\(\)/);
  assert.match(src, /app\.post\("\/api\/watchlist\/:id\/recheck", async \(req, res\) => \{\n  if \(!\(await guardTrashedEntry\(req\.params\.id, res\)\)\) return;/);
  assert.match(src, /app\.post\("\/api\/watchlist\/:id\/digest", async \(req, res\) => \{\n  if \(!\(await guardTrashedEntry\(req\.params\.id, res\)\)\) return;/);
});

test("L-1: übernommene Einträge prüft lookup nicht mehr selbst; Übernahme-Routen verdrahtet", () => {
  // L-9: pausierter Monitor in status → lookup prüft solange selbst (statusReconcile.checkedByStatus).
  assert.match(src, /return \(entry\) => isTrashed\(entry, trashed\) \|\| statusReconcile\.checkedByStatus\(entry\);/);
  assert.match(src, /app\.post\("\/api\/watchlist\/to-status", async/);
  assert.match(src, /app\.post\("\/api\/status-monitors", async/);
  assert.match(src, /app\.post\("\/api\/status-monitors\/bulk", async/);
  // Übernahme meldet noch offene lookup-Befunde als erledigt und schaltet den eigenen Schalter aus.
  assert.match(src, /watchTickets\.process\(\{ \.\.\.cur \}, \{ disable: true, reason: "In Monitoring übernommen/);
  assert.match(src, /found\.ticketOnFinding = false;/);
});

test("L-2/L-3: Verlauf in SQLite, Kundenkontext vor der Prüfung, Kundenakte hinter eigenem Geheimnis", () => {
  assert.match(src, /createHistoryDb\(\{ file: path\.join\(DATA_DIR, "lookup\.db"\), legacyFile: HISTORY_FILE \}\)/);
  assert.match(src, /app\.post\(HISTORY_CHECK_ROUTES, async \(req, res, next\) => \{/);
  assert.equal((src.match(/, responseBody, req\.checkCustomer\);/g) || []).length, 7);
  // Kundenakte zählt Verlauf zusammengeführter Kunden mit.
  assert.match(src, /historyDb\.customerStats\(\[centralId, \.\.\.mergedIds\]/);
  // Die Kundenakte-Route liegt VOR der INTERNAL_SECRET-Sperre.
  assert.ok(src.indexOf('app.get("/api/internal/customers/:centralId/summary"') < src.indexOf("--- Interne Aufruf-Sperre ---"));
});
