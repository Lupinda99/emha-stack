// Nachbesserung Welle G: RMM-Inhalte der Console (Befunde der Queue, Kacheln und Zeilen des Cockpits) tragen das
// Recht, das zum Sehen nötig ist (`perm: "rmm.view"`); der Kundenstamm erzwingt es je Nutzer. Hier die Seite von
// doku: WELCHE Einträge das Recht tragen. Sicherer Vorgabewert — gesperrt ist alles, was nicht ausdrücklich zu
// den Befunden/Kacheln ohne RMM-Bezug gehört. Gemockter Pool wie in console-api.test.js, läuft ohne Datenbank.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildAttention, buildSummary } = require("./central-customers");

const CENTRAL = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";

function fakePool(rowsByPattern) {
  return {
    async query(sql) {
      for (const [pattern, rows] of rowsByPattern) if (pattern.test(sql)) return { rows };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

const daysFromNow = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

// Alle Quellen der Queue gefüllt: die eigenen Abfragen (Agent, Alarm, Vorschläge, Zugang, Fernsteuerung) und die
// von außen hereingereichten Pakete. Jeder Eintrag hat ein Stück Id, damit der Test zeigen kann, wer was ist.
function fullAttention() {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, [{ id: 3, hostname: "srv01", customer_id: 7, last_contact: new Date(Date.now() - 2 * 3600 * 1000) }]],
    [/FROM rmm_alerts al/, [{ id: 9, customer_id: 7, device_name: "srv01", title: "Platte voll", severity: "critical", opened_at: new Date("2026-09-20T10:00:00Z"), acknowledged_by: "" }]],
    [/FROM rmm_sync_suggestions s/, [{ customer_id: 7, n: 2, oldest: new Date("2026-09-19T08:00:00Z") }]],
    [/FROM rmm_enrollment_profiles p/, [
      { id: 15, name: "Standard", customer_id: 7, created_at: new Date("2026-08-01T00:00:00Z"), expires_at: null, agent_count: 0, expires_soon: false, stale_package: true },
      { id: 16, name: "Neu", customer_id: 7, created_at: new Date("2026-08-01T00:00:00Z"), expires_at: new Date(Date.now() + 2 * 86400000), agent_count: 1, expires_soon: true, stale_package: false },
    ]],
    [/FROM rmm_remote_grants g JOIN rmm_agents a/, [{ customer_id: 7, n: 2, since: new Date("2026-09-30T10:00:00Z") }]],
  ]);
  const extern = (id, problem) => async ({ link, customer }) => [{
    id, severity: "warning", module: "doku", customer: customer(7), object: { type: "Test", label: problem, url: link(7) },
    problem, since: null, impact: null, owner: null, ownerName: null, action: { label: "Öffnen", url: link(7) }, dueAt: null,
  }];
  return buildAttention(pool, {
    domain: "example.test",
    // Ohne RMM-Bezug: Lizenz, Garantie, Asset, Zugangsdaten-Erneuerung.
    expiringLicenses: async () => [{ id: 4, customer_id: 7, produkt: "M365", ablaufdatum: daysFromNow(10) }],
    expiringWarranties: () => [{ id: 5, customer_id: 7, name: "Drucker", warranty_until: daysFromNow(12) }],
    expiringRackChecks: () => [{ id: 8, customer_id: 7, name: "Verteiler EG", due: daysFromNow(-4) }],
    expiringAssets: async () => [{ id: 6, field: "Zertifikat", customerId: 7, title: "Wildcard", typeName: "Zertifikat", date: daysFromNow(14), daysLeft: 14 }],
    expiringCredentials: async () => [{ customer_id: 7, rotate_date: daysFromNow(20) }],
    // Mit RMM-Bezug, von außen hereingereicht.
    rmmOrphanCounts: async () => new Map([[7, 5]]),
    healthAttention: extern("doku:health-low:7:2026-10-02", "Kunde unter 60: 2 Geräte kritisch"),
    grundschutzAttention: extern("doku:grundschutz-software:7:2026-10-02", "2 Geräte mit verbotener Software"),
    maintenanceAttention: extern("doku:maintenance-long:7:1", "Gerät seit 9 Tagen in Wartung"),
  });
}

test("Queue: Befunde mit RMM-Bezug tragen rmm.view, Ablaufbefunde nicht", async () => {
  const { items } = await fullAttention();
  const perm = Object.fromEntries(items.map((i) => [i.id.replace(/(:\d+)(:.*)?$/, "$1"), i.perm ?? null]));
  // gesperrt
  for (const id of ["doku:agent-offline:3", "doku:alert:9", "doku:sync-suggestions:7", "doku:enrollment-no-expiry:15", "doku:enrollment-renew:16",
    "doku:mesh-unsynced:7", "doku:health-low:7", "doku:grundschutz-software:7", "doku:maintenance-long:7"]) {
    assert.equal(perm[id], "rmm.view", `${id} muss rmm.view verlangen`);
  }
  assert.ok(Object.keys(perm).some((k) => k.startsWith("doku:rmm-orphaned:")), "Geräte ohne Agent fehlen im Test");
  for (const [id, value] of Object.entries(perm)) if (id.startsWith("doku:rmm-orphaned:")) assert.equal(value, "rmm.view");
  // offen
  for (const id of ["doku:license:4", "doku:warranty:5", "doku:rackcheck:8", "doku:asset:6", "doku:credentials-rotation:7"]) {
    assert.ok(id in perm, `${id} fehlt im Test`);
    assert.equal(perm[id], null, `${id} ist kein RMM-Befund`);
  }
});

test("Queue: sicherer Vorgabewert — ein unbekannter neuer Befund bleibt gesperrt, bis er ausdrücklich freigegeben ist", async () => {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  const neu = async ({ customer }) => [{ id: "doku:irgendwas-neues:1", severity: "info", module: "doku", customer: customer(7), object: { type: "Neu", label: "Neu" },
    problem: "Neuer Befund", since: null, impact: null, owner: null, ownerName: null, action: { label: "Öffnen", url: null }, dueAt: null }];
  const { items } = await buildAttention(pool, { domain: "example.test", healthAttention: neu });
  assert.equal(items.length, 1);
  assert.equal(items[0].perm, "rmm.view");
});

test("Queue: die Kennzeichnung ändert weder Reihenfolge noch Inhalt der Befunde", async () => {
  const { items } = await fullAttention();
  const rank = { critical: 0, warning: 1, info: 2 };
  for (let i = 1; i < items.length; i += 1) assert.ok(rank[items[i - 1].severity] <= rank[items[i].severity], "weiter nach Schwere sortiert");
  for (const item of items) {
    assert.equal(item.module, "doku");
    assert.ok(item.problem && item.customer && item.customer.id === CENTRAL);
  }
});

// --- Cockpit-Kacheln ------------------------------------------------------------------------------

function summaryPool() {
  return fakePool([
    [/FROM customers WHERE central_id/, [{ id: 7 }]],
    [/FROM rmm_agents/, [{ id: 3, hostname: "srv01", last_contact: null }, { id: 4, hostname: "Geräte", last_contact: null }]],
    [/FROM general_devices/, [{ n: 12, problems: 1 }]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 4 }]],
  ]);
}

test("Cockpit: Offene Alarme, RMM-Abdeckung, Gesundheitsscore, Grundschutz und stille Rechner tragen rmm.view", async () => {
  const summary = await buildSummary(summaryPool(), CENTRAL, {
    domain: "example.test",
    completenessScore: async () => 80,
    rmmCoverage: async () => ({ total: 10, withAgent: 8, exempt: 0, orphaned: 2 }),
    healthScore: async (_id, url) => ({ health: { value: 72 }, item: { kind: "count", label: "Gesundheitsscore", value: "72 · ausreichend", url } }),
    grundschutz: async (_id, url) => ({ grundschutz: { percent: 80 }, item: { kind: "count", label: "Grundschutz", value: "80 % · 1 Abweichung hoch", url, severity: "warning" } }),
  });
  const gated = summary.items.filter((i) => i.perm === "rmm.view").map((i) => `${i.kind}:${i.label}`);
  assert.deepEqual(gated.sort(), ["alarm:Offene Alarme", "count:Grundschutz", "count:Gesundheitsscore", "count:RMM-Abdeckung", "device:Geräte", "device:srv01"].sort());
  const open = summary.items.filter((i) => !i.perm).map((i) => i.label);
  assert.deepEqual(open, ["Geräte", "Standorte", "Dokumente", "Abläufe (90 Tage)", "Doku-Reifegrad"]);
  // Ein Rechner, der zufällig so heißt wie eine offene Kachel, bleibt trotzdem gesperrt (kind device).
  assert.equal(summary.items.filter((i) => i.label === "Geräte").length, 2);
  assert.equal(summary.items.find((i) => i.kind === "device" && i.label === "Geräte").perm, "rmm.view");
});

test("Cockpit: eine neue Kachel bleibt gesperrt, bis sie ausdrücklich in die Liste der offenen eingetragen ist", async () => {
  const summary = await buildSummary(summaryPool(), CENTRAL, {
    domain: "example.test",
    healthScore: async (_id, url) => ({ health: {}, item: { kind: "count", label: "Neue Kachel", value: "1", url } }),
  });
  assert.equal(summary.items.find((i) => i.label === "Neue Kachel").perm, "rmm.view");
});

test("Queue: eine überfällige Schrankprüfung bleibt stehen, mit Schrankname, Datum und Link auf den Schrank (kein RMM-Recht nötig)", async () => {
  const { items } = await fullAttention();
  const r = items.find((i) => i.id === "doku:rackcheck:8");
  assert.ok(r, "Eintrag fehlt");
  assert.equal(r.perm, undefined);
  assert.equal(r.kind, "frist");
  assert.equal(r.severity, "critical", "überfällig ist kritisch");
  assert.deepEqual([r.object.type, r.object.label], ["Schrankprüfung", "Verteiler EG"]);
  assert.match(r.problem, /^Prüfung vor Ort überfällig seit \d{2}\.\d{2}\.\d{4}$/);
  assert.match(r.action.url, /#\/schrank\/8$/);
  assert.equal(r.action.label, "Schrank öffnen");
});
