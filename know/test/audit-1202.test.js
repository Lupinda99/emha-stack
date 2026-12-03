"use strict";
// Audit-Nachprüfung 2026-12-02 für know: C13/C14 (Endnutzerrecht auf den internen Pfaden), C15
// (Ersteller über die Authentik-uid), E7 (Links bei geändertem Sichtbarkeitsbereich widerrufen), E6
// (öffentliche Links fail-closed). server.js startet ohne Postgres nicht — die Regeln liegen in lib/
// und werden hier direkt geprüft, die Verdrahtung in server.js per Quelltext.
require("@emha/stack-core/service-auth-testkit").install("know");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { mayRead } = require("../lib/related");
const { isEntryOwner } = require("../lib/owner");
const { shareScopeChanged, revokeOpenLinks } = require("../lib/shareLinks");
const { createCustomersProxy } = require("../lib/customersProxy");

const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const perms = (set) => ({ permissionsFor: async () => ({ source: "rollen", permissions: new Set(set) }), isLocked: () => false });
const routeBody = (start) => server.slice(server.indexOf(start), server.indexOf("\n});", server.indexOf(start)));

test("C13: interne Suche und Assistent prüfen den durchgereichten Endnutzer", async () => {
  assert.equal(await mayRead("", [], perms(["know.lesen"])), false, "ohne Aufrufer nichts");
  assert.equal(await mayRead("t.techniker", ["tool-doku"], perms(["know.lesen"])), false, "ohne tool-know nichts");
  assert.equal(await mayRead("t.techniker", ["tool-know"], perms([])), false);
  assert.equal(await mayRead("t.techniker", ["tool-know"], perms(["know.lesen"])), true);
  assert.match(routeBody('app.get("/api/internal/search"'), /if \(!\(await internalEndUserMay\(req\)\)\) return res\.json\(\{ items: \[\] \}\);/);
  assert.match(routeBody('app.post("/api/internal/assistant"'), /if \(!\(await internalEndUserMay\(req\)\)\)[\s\S]*found: false/);
  assert.match(server, /RELATED\.mayRead\(headerUtf8\(req, "X-Console-Actor"\), groups, PERMS, permission\)/);
});

test("C14: Eintrag aus Ticket nur mit know.schreiben", async () => {
  assert.equal(await mayRead("a", ["tool-know"], perms(["know.lesen"]), "know.schreiben"), false);
  assert.equal(await mayRead("a", ["tool-know"], perms(["know.schreiben"]), "know.schreiben"), true);
  assert.equal(await mayRead("a", ["admins"], perms([]), "know.schreiben"), true);
  const fromTicket = server.slice(server.indexOf('"/api/internal/entries/from-ticket"'));
  const guard = fromTicket.indexOf('internalEndUserMay(req, "know.schreiben")');
  assert.ok(guard > 0 && guard < fromTicket.indexOf("validateTicketPayload(req.body)"), "Prüfung vor jeder Verarbeitung");
});

test("C15: Ersteller mit uid nur über die uid; Altbestand über E-Mail", () => {
  const withUid = { created_by: "a@firma.example", created_by_uid: "uid-a" };
  assert.equal(isEntryOwner(withUid, { id: "a@firma.example", uid: "uid-a" }), true);
  assert.equal(isEntryOwner(withUid, { id: "a@firma.example", uid: "uid-b" }), false, "gleiche E-Mail, andere uid");
  assert.equal(isEntryOwner(withUid, { id: "a@firma.example", uid: "" }), false);
  const legacy = { created_by: "a@firma.example", created_by_uid: null };
  assert.equal(isEntryOwner(legacy, { id: "a@firma.example", uid: "uid-x" }), true);
  assert.equal(isEntryOwner(legacy, { id: "b@firma.example", uid: "uid-x" }), false);
  assert.doesNotMatch(server, /created_by !== currentUser\(req\)/);
  assert.match(server, /headerUtf8\(req, "X-Authentik-Uid"\) \|\| null,/);
  const mig = fs.readFileSync(path.join(__dirname, "..", "migrations", "202612022100_entries_created_by_uid.sql"), "utf8");
  assert.match(mig, /ADD COLUMN IF NOT EXISTS created_by_uid TEXT/);
});

test("E7: Wechsel von Sichtbarkeit/Kunde widerruft offene Links, Inhaltsänderung nicht", async () => {
  const base = { visibility: "kunde", customer: "A GmbH", customer_central_id: "c1", title: "x" };
  assert.equal(shareScopeChanged(base, { ...base, title: "y" }), false);
  assert.equal(shareScopeChanged(base, { ...base, visibility: "intern", customer: "", customer_central_id: null }), true);
  assert.equal(shareScopeChanged(base, { ...base, customer: "B GmbH", customer_central_id: "c2" }), true);
  assert.equal(shareScopeChanged({ visibility: "intern", customer: "", customer_central_id: null }, { visibility: "intern", customer: null, customer_central_id: undefined }), false);
  const calls = [];
  const db = { query: async (sql, params) => (calls.push({ sql, params }), { rows: [{ id: 4 }, { id: 9 }] }) };
  assert.deepEqual(await revokeOpenLinks(db, 17), [4, 9]);
  assert.match(calls[0].sql, /UPDATE share_links SET revoked_at = now\(\) WHERE entry_id = \$1 AND revoked_at IS NULL/);
  assert.deepEqual(calls[0].params, [17]);
  assert.match(routeBody('app.patch("/api/entries/:id"'), /shareScopeChanged\(existing, result\.rows\[0\]\)[\s\S]*revokeOpenLinks\(client, existing\.id\)/);
  assert.match(routeBody('app.post("/api/entries/:id/versions/:versionId/restore"'), /revokeOpenLinks\(pool, existing\.id\)/);
});

test("E6: trashState nie geladen → gesperrt; öffentliche Links nutzen publicTrashBlocked", async () => {
  let up = false;
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    cacheMs: 1000,
    fetchImpl: async () => {
      if (!up) throw new Error("weg");
      return { ok: true, status: 200, json: async () => ({ customers: [{ id: "c9", name: "X", deletedAt: 1 }] }) };
    },
  });
  assert.equal((await proxy.trashState(0)).loaded, false);
  up = true;
  const warm = await proxy.trashState(5000);
  assert.equal(warm.loaded, true);
  assert.deepEqual([...warm.ids], ["c9"]);
  const shareRoutes = server.slice(server.indexOf('app.get("/share/:token"'));
  assert.equal((shareRoutes.match(/await publicTrashBlocked\(/g) || []).length >= 2, true);
});

test("E7: bei offenem Freigabelink ändern nur Ersteller und Admins den Inhalt", async () => {
  const { hasOpenLink, OPEN_LINK_LOCKED } = require("../lib/shareLinks");
  const calls = [];
  const open = { query: async (sql, params) => (calls.push({ sql, params }), { rows: [{ "?column?": 1 }] }) };
  assert.equal(await hasOpenLink(open, 17), true);
  assert.match(calls[0].sql, /FROM share_links WHERE entry_id = \$1 AND revoked_at IS NULL AND \(expires_at IS NULL OR expires_at > now\(\)\)/);
  assert.deepEqual(calls[0].params, [17]);
  assert.equal(await hasOpenLink({ query: async () => ({ rows: [] }) }, 17), false);
  assert.match(OPEN_LINK_LOCKED, /Freigabelink/);
  // Verdrahtung: Bearbeiten (in der Transaktion, vor dem Schnappschuss) und Wiederherstellen.
  const patch = server.slice(server.indexOf('app.patch("/api/entries/:id", async'), server.indexOf('app.patch("/api/entries/:id/verify"'));
  const guard = /!isAdminReq\(req\) && !isEntryOwner\((existing|owner\.rows\[0\]), ownerKeyOf\(req\)\) && \(await hasOpenLink\(/g;
  assert.equal((patch.match(guard) || []).length, 2, "PATCH und Wiederherstellen prüfen beide");
  assert.ok(patch.indexOf("hasOpenLink(client, existing.id)") < patch.indexOf("await snapshotVersion(req.params.id, currentUser(req), client, existing)"));
  const mig = fs.readFileSync(path.join(__dirname, "..", "migrations", "202612031200_entry_events_redact_purged.sql"), "utf8");
  assert.match(mig, /p\.action = 'customer_purged'/);
});
