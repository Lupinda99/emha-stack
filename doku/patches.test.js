// Tests für patches.js — Freigaberegeln, Ringe, Eingangsnormalisierung (Kap. 90–94).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const p = require("./patches");

const ID = "0a1b2c3d-1111-2222-3333-444455556666";

test("Automatische Freigabe nach Regel", () => {
  const crit = { severity: "Critical", categories: ["Security Updates"], update_type: 1 };
  const imp = { severity: "Important", categories: ["Sicherheitsupdates"], update_type: 1 };
  const feature = { severity: "", categories: ["Feature Packs"], update_type: 1 };
  const driver = { severity: "", categories: ["Drivers"], update_type: 2 };
  assert.equal(p.autoApproves("none", crit), false);
  assert.equal(p.autoApproves("critical", crit), true);
  assert.equal(p.autoApproves("critical", imp), false);
  assert.equal(p.autoApproves("security", imp), true);
  assert.equal(p.autoApproves("security", feature), false);
  assert.equal(p.autoApproves("all", feature), true);
  assert.equal(p.autoApproves("all", driver), false);
});

test("Entscheidung: Kunde vor global, Regel nur bei auto, abgelaufene Zurückstellung zählt nicht", () => {
  const patch = { severity: "Critical", categories: [], first_seen_at: "2026-09-01T00:00:00Z" };
  const now = new Date("2026-09-23T00:00:00Z");
  const global = { customer_id: null, decision: "approved", decided_at: "2026-09-20T00:00:00Z" };
  const own = { customer_id: 7, decision: "declined", decided_at: "2026-09-21T00:00:00Z" };
  assert.equal(p.decide(patch, [global, own], { patchMode: "approve" }, 7, now).decision, "declined");
  assert.equal(p.decide(patch, [global, own], { patchMode: "approve" }, 8, now).decision, "approved");
  assert.equal(p.decide(patch, [], { patchMode: "approve", patchAutoApprove: "all" }, 7, now).decision, "pending");
  assert.equal(p.decide(patch, [], { patchMode: "auto", patchAutoApprove: "critical" }, 7, now).decision, "approved");
  const deferredOld = { customer_id: null, decision: "deferred", defer_until: "2026-09-22T00:00:00Z", decided_at: "2026-09-15T00:00:00Z" };
  assert.equal(p.decide(patch, [deferredOld], { patchMode: "approve" }, 7, now).decision, "pending");
  const deferredNew = { ...deferredOld, defer_until: "2026-09-30T00:00:00Z" };
  assert.equal(p.decide(patch, [deferredNew], { patchMode: "auto", patchAutoApprove: "all" }, 7, now).decision, "deferred");
});

test("Rollout-Ringe warten 0/2/5/7 Tage", () => {
  const now = new Date("2026-09-23T00:00:00Z");
  const since = new Date("2026-09-20T00:00:00Z"); // 3 Tage
  assert.equal(p.ringAllows(0, since, now), true);
  assert.equal(p.ringAllows(1, since, now), true);
  assert.equal(p.ringAllows(2, since, now), false);
  assert.equal(p.ringAllows(3, since, now), false);
  assert.equal(p.ringAllows(0, null, now), false);
});

test("Scan-Ergebnis wird an der Eingangstür bereinigt", () => {
  const out = p.normalizeScan({
    pendingReboot: true,
    updates: [
      { id: ID.toUpperCase(), rev: 3, title: "Kumulatives Update", kb: "5031234", severity: "Critical", categories: ["Security Updates"], type: 1, sizeMb: 512.4, reboot: 1, released: "2026-09-10T00:00:00Z" },
      { id: "kein-guid", title: "x" },
      { id: "0a1b2c3d-1111-2222-3333-444455556667", severity: "Mega", type: 99, sizeMb: "viel", reboot: 7, released: "kaputt" },
    ],
  });
  assert.equal(out.pendingReboot, true);
  assert.equal(out.updates.length, 2);
  assert.equal(out.updates[0].update_id, ID);
  assert.equal(out.updates[1].severity, "");
  assert.equal(out.updates[1].update_type, 1);
  assert.equal(out.updates[1].size_mb, null);
  assert.equal(out.updates[1].reboot_behavior, 0);
  assert.equal(out.updates[1].released_at, null);
});

test("Installationsergebnis: 2 und 3 sind Erfolg", () => {
  const out = p.normalizeInstall({ rebootRequired: true, result: { installed: [{ id: ID, resultCode: 2 }, { id: "0a1b2c3d-1111-2222-3333-444455556667", resultCode: 4, hresult: -2145124329 }] } });
  assert.equal(out.rebootRequired, true);
  assert.deepEqual(out.items.map((i) => i.ok), [true, false]);
  // Einzelnes Objekt statt Liste (PowerShell macht aus einem Element kein Array).
  assert.equal(p.normalizeInstall({ result: { installed: { id: ID, resultCode: 3 } } }).items[0].ok, true);
});
