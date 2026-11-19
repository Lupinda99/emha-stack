// Tests für patches.js — Freigaberegeln, Ringe, Eingangsnormalisierung (Kap. 90–94).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const p = require("./rmm/patches");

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

// --- Bevorzugte Wartungsfenster (Wartung-Delta, Paket G1) ---------------------------------------------------

const H = 3600000;
const D = 24 * H;
const T0 = new Date("2026-10-02T08:00:00Z"); // Freitag 10:00 Uhr Berliner Zeit
const win = (fromH, lenH, id = 1) => ({ id, from: new Date(T0.getTime() + fromH * H), to: new Date(T0.getTime() + (fromH + lenH) * H) });

test("Fensterwahl: ein laufendes bevorzugtes Fenster schlägt das Richtlinienfenster — auch wenn dieses gar nicht offen ist", () => {
  const pref = win(-1, 3, 7);
  const c = p.chooseInstallWindow({ preferred: [pref], policyWindow: null, readySince: null, now: T0 });
  assert.equal(c.mode, "preferred");
  assert.equal(c.id, 7);
  assert.equal(c.window.start.getTime(), pref.from.getTime());
  assert.equal(c.window.end.getTime(), pref.to.getTime());
  const both = p.chooseInstallWindow({ preferred: [pref], policyWindow: { start: new Date(T0 - 5 * H), end: new Date(T0.getTime() + H) }, readySince: new Date(T0 - 2 * D), now: T0 });
  assert.equal(both.mode, "preferred", "auch bei offenem Richtlinienfenster gilt das bevorzugte");
});

test("Fensterwahl: ein kommendes bevorzugtes Fenster in der Ring-Frist lässt den Lauf warten (Richtlinienfenster offen oder nicht)", () => {
  const next = win(60, 3, 9); // Sonntag 02:00 etwa 2,5 Tage später
  const policy = { start: new Date(T0 - H), end: new Date(T0.getTime() + 3 * H) };
  // Ein Update, das seit zwei Tagen fällig ist: Frist = fällig + 7 Tage → das Fenster in 60 h liegt drin.
  const c = p.chooseInstallWindow({ preferred: [next], policyWindow: policy, readySince: new Date(T0.getTime() - 2 * D), now: T0 });
  assert.equal(c.mode, "wait");
  assert.equal(c.id, 9);
  assert.equal(c.until.getTime(), next.from.getTime());
  assert.equal(p.chooseInstallWindow({ preferred: [next], policyWindow: null, readySince: new Date(T0.getTime() - 2 * D), now: T0 }).mode, "wait");
});

test("Fensterwahl: das Fenster darf nicht jenseits der Ring-Frist liegen (sieben Tage nach der Fälligkeit des Updates)", () => {
  const ready = new Date(T0.getTime() - 6 * D); // seit sechs Tagen fällig → Frist in einem Tag
  const late = win(30, 3); // beginnt in 30 h = nach der Frist
  const soon = win(20, 3); // beginnt in 20 h = vor der Frist
  const policy = { start: new Date(T0 - H), end: new Date(T0.getTime() + 3 * H) };
  const lateChoice = p.chooseInstallWindow({ preferred: [late], policyWindow: policy, readySince: ready, now: T0 });
  assert.equal(lateChoice.mode, "policy", "zu spät für dieses Update: wie bisher im Richtlinienfenster");
  assert.equal(lateChoice.window, policy);
  assert.equal(p.chooseInstallWindow({ preferred: [soon], policyWindow: policy, readySince: ready, now: T0 }).mode, "wait");
  // Die Frist selbst ist verstrichen: nie weiter warten.
  assert.equal(p.chooseInstallWindow({ preferred: [soon], policyWindow: policy, readySince: new Date(T0.getTime() - 8 * D), now: T0 }).mode, "policy");
  // Genau auf der Fristgrenze zählt das Fenster noch (≤ Frist), eine Sekunde danach nicht.
  const edge = { id: 3, from: new Date(ready.getTime() + 7 * D), to: new Date(ready.getTime() + 7 * D + 3 * H) };
  assert.equal(p.chooseInstallWindow({ preferred: [edge], policyWindow: policy, readySince: ready, now: T0 }).mode, "wait");
  assert.equal(p.chooseInstallWindow({ preferred: [{ ...edge, from: new Date(edge.from.getTime() + 1000) }], policyWindow: policy, readySince: ready, now: T0 }).mode, "policy");
});

test("Fensterwahl: ohne bevorzugtes Fenster oder ohne fälliges Update bleibt es beim Richtlinienfenster, wie heute", () => {
  const policy = { start: new Date(T0 - H), end: new Date(T0.getTime() + 3 * H) };
  assert.deepEqual(p.chooseInstallWindow({ preferred: [], policyWindow: policy, readySince: new Date(T0 - D), now: T0 }), { mode: "policy", window: policy });
  assert.deepEqual(p.chooseInstallWindow({ policyWindow: null, now: T0 }), { mode: "policy", window: null });
  // Kommendes Fenster, aber nichts fällig (readySince leer): kein Warten, das Richtlinienfenster bleibt maßgeblich.
  assert.equal(p.chooseInstallWindow({ preferred: [win(5, 3)], policyWindow: policy, readySince: null, now: T0 }).mode, "policy");
  // Ein vergangenes Fenster zählt nicht.
  assert.equal(p.chooseInstallWindow({ preferred: [win(-10, 3)], policyWindow: policy, readySince: new Date(T0 - D), now: T0 }).mode, "policy");
});

test("Fensterwahl: das erste kommende Fenster entscheidet, ein laufendes geht vor", () => {
  const first = win(10, 3, 1);
  const second = win(10 + 7 * 24, 3, 2);
  const c = p.chooseInstallWindow({ preferred: [first, second], policyWindow: null, readySince: new Date(T0 - D), now: T0 });
  assert.equal(c.id, 1);
  const running = win(-1, 3, 5);
  assert.equal(p.chooseInstallWindow({ preferred: [running, first], policyWindow: null, readySince: new Date(T0 - D), now: T0 }).id, 5);
});

test("Fälligkeit: frühester Ring-Zeitpunkt der Kandidaten (ringReadyAt) — Ring 0 sofort, Ring 3 nach sieben Tagen", () => {
  const since = new Map([["a", new Date(T0 - 10 * D)], ["b", new Date(T0 - 3 * D)]]);
  assert.equal(p.earliestReady(["a", "b"], since, 3).getTime(), T0.getTime() - 3 * D, "Ring 3: a seit 3 Tagen fällig (10 - 7), b erst in 4 Tagen");
  assert.equal(p.earliestReady(["a", "b"], since, 0).getTime(), T0.getTime() - 10 * D, "Ring 0: sofort");
  assert.equal(p.earliestReady([], since, 3), null);
  assert.equal(p.earliestReady(["x"], since, 3), null, "unbekannte Freigabe zählt nicht");
});
