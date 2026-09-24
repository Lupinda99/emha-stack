// Review 2026-09-24, Befund 9 (DSGVO-Purge): ein fehlgeschlagener Portal-Purge (Portal gerade
// nicht erreichbar) darf nicht spurlos verloren gehen -- queue() trägt ihn ein, retry() (läuft im
// bestehenden täglichen Aufräumlauf, lib/trash.js schedulePurge) versucht ihn erneut, bis er
// gelingt. Reine lib-Ebene, gegen ein Double von lib/portal-admin-client.js -- kein echtes Portal.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CUSTOMERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-purge-queue-"));
process.env.INTERNAL_SECRET = "test";

const { getDb } = require("../lib/db");
const purgeQueue = require("../lib/portal-purge-queue");

const db = getDb();
const silentLog = { warn: () => {}, error: () => {}, log: () => {} };

function pendingIds() {
  return db.prepare("SELECT contact_central_id FROM pending_portal_purges ORDER BY created_at ASC").all().map((r) => r.contact_central_id);
}

test("queue() ist idempotent (kein doppelter Eintrag) und leer/fehlende Id wird ignoriert", () => {
  db.exec("DELETE FROM pending_portal_purges");
  purgeQueue.queue(db, "contact-a");
  purgeQueue.queue(db, "contact-a");
  purgeQueue.queue(db, "");
  purgeQueue.queue(db, null);
  assert.deepEqual(pendingIds(), ["contact-a"]);
});

test("retry(): bei Erfolg wird der Eintrag entfernt", async () => {
  db.exec("DELETE FROM pending_portal_purges");
  purgeQueue.queue(db, "contact-erfolg");
  const calls = [];
  const portalAdmin = { purge: async (id) => { calls.push(id); return { ok: true }; } };
  purgeQueue.retry(db, { portalAdmin, log: silentLog });
  await new Promise((r) => setTimeout(r, 20)); // retry() feuert asynchron
  assert.deepEqual(calls, ["contact-erfolg"]);
  assert.deepEqual(pendingIds(), [], "nach Erfolg bleibt kein Eintrag stehen");
});

test("retry(): bei Fehlschlag bleibt der Eintrag stehen, ein weiterer Lauf versucht ihn erneut", async () => {
  db.exec("DELETE FROM pending_portal_purges");
  purgeQueue.queue(db, "contact-fehlschlag");
  let attempts = 0;
  const portalAdmin = { purge: async () => { attempts += 1; return { ok: false, reason: "nicht-erreichbar" }; } };
  purgeQueue.retry(db, { portalAdmin, log: silentLog });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(pendingIds(), ["contact-fehlschlag"], "ein fehlgeschlagener Versuch darf den Eintrag nicht entfernen");
  purgeQueue.retry(db, { portalAdmin, log: silentLog }); // "der bestehende Job versucht es erneut"
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(attempts, 2, "ein zweiter Lauf muss denselben offenen Eintrag erneut versuchen");
});

test("retry(): wirft nie, auch wenn portalAdmin.purge ablehnt (Promise-Rejection)", async () => {
  db.exec("DELETE FROM pending_portal_purges");
  purgeQueue.queue(db, "contact-wirft");
  const portalAdmin = { purge: async () => { throw new Error("kaputt"); } };
  assert.doesNotThrow(() => purgeQueue.retry(db, { portalAdmin, log: silentLog }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(pendingIds(), ["contact-wirft"], "bleibt für den naechsten Lauf stehen");
});
