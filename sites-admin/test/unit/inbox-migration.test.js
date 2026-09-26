"use strict";
// T-S1 (Tiefe-Audit T2, Befund 1+2): das Postfach hängt seither an der siteId einer Website statt
// an ihrem (wiederverwendbaren) Slug. Diese Datei prüft die einmalige Migration beim Start:
// fehlende siteIds nachtragen (Registry, Papierkorb) und bestehende, nach Slug benannte Postfach-
// Ordner auf die passende siteId umziehen -- ohne dabei Nachrichten zu verlieren oder zu vermischen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const registry = require("../../lib/registry");
const trash = require("../../lib/trash");
const inbox = require("../../lib/inbox");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-migration-test-"));
}

test("ensureSiteIds (registry): trägt fehlende siteId nach, lässt vorhandene unangetastet, ist idempotent", () => {
  const dir = tmpDir();
  try {
    registry.saveRegistry(dir, { alt: { label: "Alt" }, neu: { label: "Neu", siteId: "vorhanden" } });
    registry.ensureSiteIds(dir);
    let reg = registry.loadRegistry(dir);
    assert.ok(reg.alt.siteId, "bekommt eine neue siteId");
    assert.equal(reg.neu.siteId, "vorhanden", "vorhandene siteId bleibt unverändert");
    const assigned = reg.alt.siteId;
    registry.ensureSiteIds(dir);
    reg = registry.loadRegistry(dir);
    assert.equal(reg.alt.siteId, assigned, "erneuter Lauf ändert nichts mehr");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureSiteIds (trash): trägt fehlende siteId im gespeicherten Eintrag nach", () => {
  const dir = tmpDir();
  try {
    const id = trash.moveToTrash(dir, "kunde", { label: "Kunde" }, { by: "x" });
    assert.equal(trash.readTrashItem(dir, id).entry.siteId, undefined, "Altbestand ohne siteId (vor T-S1)");
    trash.ensureSiteIds(dir);
    assert.ok(trash.readTrashItem(dir, id).entry.siteId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Postfach-Migration: alter, nach Slug benannter Ordner wandert zur siteId der lebenden Website", () => {
  const dir = tmpDir();
  try {
    registry.saveRegistry(dir, { kunde1: { label: "Kunde1" } });
    const inboxDir = path.join(dir, ".inbox");
    fs.mkdirSync(path.join(inboxDir, "kunde1"), { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, "kunde1", "1700000000000-aaaaaaaaaaaa.json"),
      JSON.stringify({ id: "1700000000000-aaaaaaaaaaaa", name: "A", message: "x", mail: "gesendet" })
    );

    registry.ensureSiteIds(dir);
    trash.ensureSiteIds(dir);
    inbox.migrateFoldersToSiteIds(dir, inboxDir);

    const siteId = registry.loadRegistry(dir).kunde1.siteId;
    assert.ok(siteId);
    assert.equal(fs.existsSync(path.join(inboxDir, "kunde1")), false, "alter, nach Slug benannter Ordner ist weg");
    assert.equal(fs.existsSync(path.join(inboxDir, siteId)), true, "Nachricht liegt jetzt unter der siteId");
    const msg = inbox.readMessage(inboxDir, siteId, "1700000000000-aaaaaaaaaaaa");
    assert.equal(msg.name, "A");
    assert.equal(msg.mail, "gesendet", "Altformat (mail eingebettet in der Basisdatei) bleibt ohne Migration lesbar");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Postfach-Migration: Ordner einer NUR im Papierkorb liegenden Website wandert zur siteId des Papierkorb-Eintrags", () => {
  const dir = tmpDir();
  try {
    trash.moveToTrash(dir, "kunde2", { label: "Kunde2" }, { by: "x" });
    const inboxDir = path.join(dir, ".inbox");
    fs.mkdirSync(path.join(inboxDir, "kunde2"), { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, "kunde2", "1700000000000-bbbbbbbbbbbb.json"),
      JSON.stringify({ id: "1700000000000-bbbbbbbbbbbb", name: "B", message: "y", mail: "gesendet" })
    );

    registry.ensureSiteIds(dir); // leere Registry -- nichts zu tun
    trash.ensureSiteIds(dir);
    inbox.migrateFoldersToSiteIds(dir, inboxDir);

    const item = trash.listTrash(dir).find((t) => t.slug === "kunde2");
    assert.ok(item.entry.siteId);
    assert.equal(fs.existsSync(path.join(inboxDir, "kunde2")), false);
    assert.equal(fs.existsSync(path.join(inboxDir, item.entry.siteId)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Postfach-Migration: Ordner ohne lebenden ODER Papierkorb-Treffer bleibt unverändert (kein Datenverlust bei Unklarheit)", () => {
  const dir = tmpDir();
  try {
    const inboxDir = path.join(dir, ".inbox");
    fs.mkdirSync(path.join(inboxDir, "verwaist"), { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, "verwaist", "1700000000000-cccccccccccc.json"),
      JSON.stringify({ id: "1700000000000-cccccccccccc", name: "C", message: "z", mail: "gesendet" })
    );
    inbox.migrateFoldersToSiteIds(dir, inboxDir);
    assert.equal(fs.existsSync(path.join(inboxDir, "verwaist")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
