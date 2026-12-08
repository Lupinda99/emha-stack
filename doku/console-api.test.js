// console-api.test.js — die Fan-out-Endpunkte für die Ops-Console (Vertrag 2.2, 2026-09-22):
// GET /api/internal/attention, /api/internal/search, /api/internal/reconcile, plus die
// Redaktionsregeln aus Sicherheitsbericht 3.3.
//
// Gemockter Pool wie in central-customers.test.js — geprüft wird, WELCHE Abfrage mit welchen
// Parametern und was aus dem Ergebnis wird, nicht ob Postgres die Abfrage versteht (das prüft
// central-db.test.js gegen die echte Datenbank). Läuft deshalb ungated bei jedem `node --test`.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const svcHeaders = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "doku");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("node:fs");
const path = require("node:path");
const { enabled } = require("./test-db");
const {
  buildAttention,
  buildReconcile,
  buildSummary,
  redactConsoleSearch,
  countRowsFor,
  agentSeverity,
  expirySeverity,
  daysUntilIso,
  sortAttentionItems,
  ownerFields,
  internalConsoleRouter,
  CONSOLE_SEARCH_DENY_TYPES,
  CONSOLE_SEARCH_DENY_ENTITY_TYPES,
} = require("./central-customers");

function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) {
        if (pattern.test(sql)) return { rows };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

const CENTRAL = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
const TARGET = "11111111-2222-4333-8444-555555555555";

// --- Schwellen --------------------------------------------------------------------------------

test("agentSeverity: > 24 h kritisch, > 1 h Warnung, nie gemeldet kritisch", () => {
  assert.equal(agentSeverity(null), "critical");
  assert.equal(agentSeverity(new Date(Date.now() - 2 * 3600 * 1000)), "warning");
  assert.equal(agentSeverity(new Date(Date.now() - 30 * 3600 * 1000)), "critical");
});

test("expirySeverity: <= 7 Tage kritisch, sonst Warnung", () => {
  assert.equal(expirySeverity(7), "critical");
  assert.equal(expirySeverity(0), "critical");
  assert.equal(expirySeverity(-3), "critical");
  assert.equal(expirySeverity(8), "warning");
  assert.equal(expirySeverity(null), "warning");
});

test("daysUntilIso: rechnet auf Tagesgrenzen, krummes Datum ergibt null", () => {
  // „Morgen“ nach Berliner Kalendertag — wie die Rechnung selbst; mit dem UTC-Tag wäre der Test
  // zwischen 22 und 24 Uhr UTC um einen Tag daneben.
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date()).split("-").map(Number);
  const morgen = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  assert.equal(daysUntilIso(morgen), 1);
  // Feste Uhrzeiten: 22:30 UTC ist in Berlin schon der 2. Oktober, 03:00 UTC ebenso.
  assert.equal(daysUntilIso("2026-10-17", Date.parse("2026-10-01T22:30:00Z")), 15);
  assert.equal(daysUntilIso("2026-10-17T00:00:00Z", Date.parse("2026-10-02T03:00:00Z")), 15);
  assert.equal(daysUntilIso("kein Datum"), null);
  assert.equal(daysUntilIso(""), null);
});

// --- Redaktion der Suche (Sicherheitsbericht 3.3) ----------------------------------------------

test("Console-Suche liefert NIE Zugangsdaten", () => {
  const index = new Map([[1, { id: CENTRAL, name: "Musterfirma" }]]);
  const { results } = redactConsoleSearch(
    [
      { type: "Zugangsdaten", label: "Online-Banking", customerId: 1, customerName: "Musterfirma", link: "/kunden/1" },
      { type: "Gerät", label: "sw-core-01", customerId: 1, customerName: "Musterfirma", link: "/kunden/1/geraete/3" },
    ],
    "example.test",
    20,
    index
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].type, "Gerät");
  assert.ok(!JSON.stringify(results).includes("Online-Banking"));
  // Regressionstest laut Auftrag Punkt 7: das Ergebnis enthält nie `type: "access_credentials"`
  // bzw. dessen Anzeigenamen.
  assert.ok(!results.some((r) => r.type === "Zugangsdaten" || r.type === "access_credentials"));
});

// Migration 021 hat den Datensatztyp umbenannt (aus Provider + Zugangsdaten wurde „Zugang"). Eine
// Sperre, die an der deutschen Beschriftung hängt, geht bei der nächsten Umbenennung still auf.
// Gesperrt wird deshalb nach `entityType` — und zwar unabhängig davon, was in `type` steht.
test("Console-Suche sperrt Zugänge nach entityType, egal wie die Beschriftung heißt", () => {
  const index = new Map([[1, { id: CENTRAL, name: "Musterfirma" }]]);
  const zugang = (type) => ({
    type,
    entityType: "access_credential",
    label: "Online-Banking",
    customerId: 1,
    customerName: "Musterfirma",
    link: "/kunden/1/it-doku?tab=access-credentials",
  });
  for (const beschriftung of ["Zugang", "Zugangsdaten", "Zugriffsdaten (umbenannt 2027)", ""]) {
    const { results } = redactConsoleSearch([zugang(beschriftung)], "example.test", 20, index);
    assert.equal(results.length, 0, `Beschriftung „${beschriftung}" kam durch`);
  }
  assert.ok(CONSOLE_SEARCH_DENY_ENTITY_TYPES.has("access_credential"));
});

// Rückfalllinie: die Volltextsuchen über Dokumente und Assets bauen ihre Sätze selbst und kennen
// die Registry nicht — für sie bleibt die Beschriftung der einzige Anhaltspunkt.
test("ein Treffer ohne entityType wird weiter über die Beschriftung gesperrt", () => {
  const index = new Map([[1, { id: CENTRAL, name: "Musterfirma" }]]);
  for (const type of CONSOLE_SEARCH_DENY_TYPES) {
    const { results } = redactConsoleSearch(
      [{ type, label: "Online-Banking", customerId: 1, customerName: "Musterfirma", link: "/kunden/1" }],
      "example.test",
      20,
      index
    );
    assert.equal(results.length, 0, `Beschriftung „${type}" kam durch`);
  }
});

// `entityType` ist ein internes Feld: es steuert die Sperre, darf die Antwort aber nie verlassen.
test("entityType steht in keiner Console-Antwort", () => {
  const index = new Map([[1, { id: CENTRAL, name: "Musterfirma" }]]);
  const { results } = redactConsoleSearch(
    [{ type: "Gerät", entityType: "general_device", label: "sw-core-01", customerId: 1, customerName: "M", link: "/x" }],
    "example.test",
    20,
    index
  );
  assert.equal(results.length, 1);
  assert.ok(!("entityType" in results[0]), "entityType ist in die Console-Antwort durchgesickert");
  assert.deepEqual(Object.keys(results[0]).sort(), ["customer", "label", "score", "sub", "type", "url"]);
});

// Die Sperre greift nur, wenn globalSearch() den Bezeichner überhaupt mitschickt. Ohne diese
// Prüfung wäre der Umbau oben eine tote Zeile, und niemand würde es merken.
test("globalSearch schickt entityType an der Redaktion vorbei mit", () => {
  const src = fs.readFileSync(path.join(__dirname, "routes", "search.js"), "utf8");
  const fn = src.slice(src.indexOf("async function globalSearch("), src.indexOf('app.get("/api/search"'));
  assert.ok(fn.length > 0, "globalSearch nicht gefunden");
  assert.match(fn, /entityType:\s*rt\.entityType/);
});

test("Console-Suche wirft ein Ergebnis mit Hardware-Kennung komplett weg", () => {
  const index = new Map([[1, { id: CENTRAL, name: "Musterfirma" }]]);
  const { results } = redactConsoleSearch(
    [{ type: "Gerät", label: "x", customerId: 1, customerName: "M", link: "/x", machine_guid: "abc" }],
    "example.test",
    20,
    index
  );
  // machine_guid reist heute gar nicht mit; der Filter ist der Riegel gegen eine spätere
  // Erweiterung von globalSearch(), die ihn unbemerkt mitnähme.
  assert.equal(results.length, 0);
});

test("Console-Suche baut uuid-Deep-Links und deckelt auf das Limit", () => {
  const index = new Map([
    [1, { id: CENTRAL, name: "Musterfirma" }],
    [2, { id: null, name: "Nicht übernommen" }],
  ]);
  const { results } = redactConsoleSearch(
    [
      { type: "Gerät", label: "a", customerId: 1, customerName: "Musterfirma", link: "/kunden/1/geraete/3" },
      { type: "Gerät", label: "b", customerId: 2, customerName: "Nicht übernommen", link: "/kunden/2/geraete/4" },
      { type: "Gerät", label: "c", customerId: 1, customerName: "Musterfirma", link: "/kunden/1/geraete/5" },
    ],
    "example.test",
    2,
    index
  );
  assert.equal(results.length, 2);
  assert.equal(results[0].url, `https://doku.example.test/?customer=${CENTRAL}#/kunden/1/geraete/3`);
  assert.deepEqual(results[0].customer, { id: CENTRAL, name: "Musterfirma" });
  // Ohne central_id gibt es keinen Kundenbezug und keinen ?customer= im Link.
  assert.equal(results[1].url, "https://doku.example.test/#/kunden/2/geraete/4");
  assert.equal(results[1].customer, null);
});

// --- Summary ------------------------------------------------------------------------------------

test("buildSummary: jede Kachel hat ein kind, jede URL die zentrale ID", async () => {
  const pool = fakePool([
    [/FROM customers WHERE central_id/, [{ id: 7 }]],
    [/FROM rmm_agents/, [{ id: 3, hostname: "srv01", last_contact: null }]],
    [/FROM general_devices/, [{ n: 12 }]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 4 }]],
  ]);
  const summary = await buildSummary(pool, CENTRAL, { domain: "example.test" });
  const kinds = summary.items.map((i) => i.kind);
  assert.deepEqual(kinds.slice(0, 5), ["count", "count", "alarm", "count", "license"]);
  assert.ok(summary.items.every((i) => i.url.includes(`?customer=${CENTRAL}`)));
  assert.ok(summary.items.every((i) => !i.url.includes("/kunden/7")));
  // Der eine offline-Agent kommt als eigene Kachel mit kind "device" dazu.
  const device = summary.items.find((i) => i.kind === "device");
  assert.equal(device.label, "srv01");
  assert.equal(device.severity, "critical"); // nie gemeldet
});

// --- Attention ----------------------------------------------------------------------------------

function attentionPool(extra = []) {
  return fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, [{ id: 3, hostname: "srv01", customer_id: 7, last_contact: new Date(Date.now() - 2 * 3600 * 1000) }]],
    [
      /FROM rmm_alerts al/,
      [{ id: 9, customer_id: 7, device_name: "srv01", title: "Platte voll", severity: "critical", opened_at: new Date("2026-09-20T10:00:00Z"), acknowledged_by: "" }],
    ],
    [/FROM rmm_sync_suggestions s/, [{ customer_id: 7, n: 2, oldest: new Date("2026-09-19T08:00:00Z") }]],
    [
      /FROM rmm_enrollment_profiles p/,
      [{ id: 15, name: "Standard", customer_id: 7, created_at: new Date("2026-08-01T00:00:00Z"), expires_at: null, agent_count: 0, expires_soon: false, stale_package: true }],
    ],
    ...extra,
  ]);
}

test("buildAttention: Agent, Alarm, Vorschläge und unbefristetes Profil je als eigener Befund", async () => {
  const { items } = await buildAttention(attentionPool(), { domain: "example.test" });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId["doku:agent-offline:3"].severity, "warning");
  assert.equal(byId["doku:alert:9"].severity, "critical");
  assert.equal(byId["doku:sync-suggestions:7"].severity, "info");
  assert.equal(byId["doku:enrollment-no-expiry:15"].severity, "info");
  assert.ok(items.every((i) => i.module === "doku"));
  assert.ok(items.every((i) => i.customer && i.customer.id === CENTRAL));
  assert.ok(items.every((i) => i.action.url.includes(`?customer=${CENTRAL}`)));
});

test("buildAttention: Vertrag 2.3 — Alarme mit dueAt ab Öffnung, Abläufe mit Datum, Vorschläge ohne Frist", async () => {
  const lastContact = new Date(Date.now() - 2 * 3600 * 1000);
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, [{ id: 3, hostname: "srv01", customer_id: 7, last_contact: lastContact }]],
    [/FROM rmm_alerts al/, [{ id: 9, customer_id: 7, device_name: "srv01", title: "Platte voll", severity: "critical", opened_at: new Date("2026-09-20T10:00:00Z"), acknowledged_by: "" }]],
    [/FROM rmm_sync_suggestions s/, [{ customer_id: 7, n: 2, oldest: new Date("2026-09-19T08:00:00Z") }]],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  const { items } = await buildAttention(pool, {
    domain: "example.test",
    expiringLicenses: async () => [{ id: 4, customer_id: 7, produkt: "M365", ablaufdatum: "2026-10-01" }],
    expiringCredentials: async () => [{ customer_id: 7, rotate_date: "2026-10-05" }, { customer_id: 7, rotate_date: "2026-09-30" }],
  });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId["doku:alert:9"].kind, "alarm");
  assert.equal(byId["doku:alert:9"].dueAt, "2026-09-20T10:00:00.000Z");
  assert.equal(byId["doku:agent-offline:3"].kind, "alarm");
  assert.equal(byId["doku:agent-offline:3"].dueAt, lastContact.toISOString());
  assert.equal(byId["doku:license:4"].kind, "frist");
  assert.equal(byId["doku:license:4"].dueAt, "2026-10-01T00:00:00.000Z");
  assert.equal(byId["doku:credentials-rotation:7"].dueAt, "2026-09-30T00:00:00.000Z", "der früheste Termin zählt");
  assert.equal(byId["doku:sync-suggestions:7"].kind, "abgleich");
  assert.equal(byId["doku:sync-suggestions:7"].dueAt, null);
});

test("buildAttention: Rollout-Paket erneuern, wenn der Token bald abläuft und Agenten daran hängen", async () => {
  // Relativ zu jetzt (die Fixtur stand früher auf festen Daten und lief damit selbst ab).
  const inDays = (n) => new Date(Date.now() + n * 86400000 + 3600000);
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [
      /FROM rmm_enrollment_profiles p/,
      [
        { id: 20, name: "Laichingen", customer_id: 7, created_at: inDays(-25), expires_at: inDays(5), agent_count: 12, expires_soon: true, stale_package: false },
        { id: 21, name: "Altes Paket", customer_id: 7, created_at: inDays(-45), expires_at: inDays(40), agent_count: 0, expires_soon: false, stale_package: true },
        { id: 22, name: "Frisch", customer_id: 7, created_at: new Date(), expires_at: inDays(60), agent_count: 3, expires_soon: false, stale_package: false },
      ],
    ],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  const renew = items.filter((i) => i.id.startsWith("doku:enrollment-renew:"));
  assert.equal(renew.length, 2, "das frische Profil darf keinen Befund erzeugen");
  const soon = renew.find((i) => i.id.endsWith(":20"));
  assert.equal(soon.severity, "warning");
  assert.ok(soon.problem.includes("12 Agenten"));
  // Paket H1: die Restzeit steht als Wort da, nicht nur als Datum.
  assert.match(soon.problem, /Enrollment-Token läuft ab in [56] Tagen \(\d{2}\.\d{2}\.\d{4}\)/);
  assert.equal(soon.kind, "frist");
  assert.ok(soon.dueAt);
  assert.equal(renew.find((i) => i.id.endsWith(":21")).severity, "info");
});

test("buildAttention (H1): Token läuft in 7 Tagen ab, ohne angehängte Agenten → Hinweis (info) mit Wort", async () => {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, [
      { id: 30, name: "Neu, noch unbenutzt", customer_id: 7, created_at: new Date(Date.now() - 24 * 86400000), expires_at: new Date(Date.now() + 2 * 86400000 + 3600000), agent_count: 0, expires_soon: true, stale_package: false },
    ]],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  const item = items.find((i) => i.id === "doku:enrollment-renew:30");
  assert.ok(item, "Befund fehlt");
  assert.equal(item.severity, "info");
  assert.match(item.problem, /läuft (ab in [23] Tagen|morgen ab)/);
  assert.ok(!/Agent/.test(item.problem), "ohne Agenten keine Agentenzahl");
});

test("buildAttention (H1): Fernsteuerung nicht abgleichbar → ein Befund je Kunde mit Zahl als Wort", async () => {
  const since = new Date("2026-09-30T10:00:00Z");
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
    [/FROM rmm_remote_grants g JOIN rmm_agents a/, [{ customer_id: 7, n: 2, since }]],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  const item = items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.ok(item, "Befund fehlt");
  assert.equal(item.severity, "warning");
  assert.equal(item.problem, "2 Geräte nicht abgleichbar (Fernsteuerung)");
  assert.equal(item.since, since.toISOString());
  assert.equal(item.customer.id, CENTRAL);
  assert.match(item.action.url, /\?customer=/);
});

// Nachbesserung Welle G (Befund 8): die Queue nennt die betroffenen Geräte beim Namen und führt auf die Geräteliste, die nur
// diese zeigt (?filter=fernsteuerung) — vorher stand dort nur eine Zahl, und der Link zeigte alle Geräte ohne Markierung.
function meshPool(rows, customerRow = { id: 7, name: "Musterfirma", central_id: CENTRAL }) {
  return fakePool([
    [/SELECT id, name, central_id FROM customers/, [customerRow]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
    [/FROM rmm_remote_grants g JOIN rmm_agents a/, rows],
  ]);
}
// Einträge der Abfrage (je Zeile der Geräteliste): Geräte mit Eintrag bzw. ein Agent ohne Eintrag.
const linked = (...names) => names.map((name) => ({ name, unlinked: false }));
const agentOnly = (name) => ({ name, unlinked: true });
test("buildAttention (Welle G): Fernsteuerung nicht abgleichbar nennt bis zu drei Geräte, den Rest als Zahl, und führt auf die gefilterte Liste", async () => {
  const since = new Date("2026-09-30T10:00:00Z");
  const pool = meshPool([{ customer_id: 7, n: 5, since, entries: linked("PC-ALPHA", "PC-BETA", "PC-GAMMA", "PC-DELTA", "PC-EPSILON") }]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  const item = items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(item.object.label, "PC-ALPHA, PC-BETA, PC-GAMMA und 2 weitere");
  assert.equal(item.problem, "5 Geräte nicht abgleichbar (Fernsteuerung)", "die Zahl bleibt im Text");
  assert.equal(item.action.url, `https://doku.example.test/?customer=${CENTRAL}#/fernsteuerung`);
  assert.equal(item.object.url, item.action.url);
  assert.equal(item.action.label, "Betroffene Geräte ansehen");
  assert.equal(item.perm, "rmm.view");
  // Der Abfragetext holt die Namen (dokumentiertes Gerät, sonst Rechnername des Agenten) und hält die Kundenbindung.
  const sql = pool.calls.find((c) => /FROM rmm_remote_grants g JOIN rmm_agents a/.test(c.sql)).sql;
  assert.match(sql, /min\(COALESCE\(NULLIF\(btrim\(gd\.name\), ''\), NULLIF\(btrim\(a\.hostname\), ''\)/);
  assert.match(sql, /LEFT JOIN general_devices gd ON gd\.id = a\.general_device_id/);
  assert.match(sql, /JOIN customers c ON c\.id = a\.customer_id AND c\.deleted_at IS NULL/);
});

test("buildAttention (Welle G): zwei Geräte werden beide genannt; lange und mehrzeilige Namen werden gekürzt; ohne Namen bleibt die Zahl", async () => {
  const two = await buildAttention(meshPool([{ customer_id: 7, n: 2, since: new Date(), entries: linked("PC-WEBER", "PC-VOGEL") }]), { domain: "example.test" });
  assert.equal(two.items.find((i) => i.id === "doku:mesh-unsynced:7").object.label, "PC-WEBER, PC-VOGEL");
  const one = await buildAttention(meshPool([{ customer_id: 7, n: 1, since: new Date(), entries: linked("SRV-01") }]), { domain: "example.test" });
  assert.equal(one.items.find((i) => i.id === "doku:mesh-unsynced:7").object.label, "SRV-01");
  const longName = `${"X".repeat(80)}\nzweite Zeile`;
  const cut = await buildAttention(meshPool([{ customer_id: 7, n: 1, since: new Date(), entries: linked(longName) }]), { domain: "example.test" });
  const label = cut.items.find((i) => i.id === "doku:mesh-unsynced:7").object.label;
  assert.equal(label.length, 40);
  assert.ok(!/\n/.test(label), "Zeilenumbruch im Namen wird zum Leerzeichen");
  const none = await buildAttention(meshPool([{ customer_id: 7, n: 3, since: new Date() }]), { domain: "example.test" });
  assert.equal(none.items.find((i) => i.id === "doku:mesh-unsynced:7").object.label, "3 Geräte", "ältere Zeile ohne Namen");
  const empty = await buildAttention(meshPool([{ customer_id: 7, n: 1, since: new Date(), entries: [...linked(null, "  "), null] }]), { domain: "example.test" });
  assert.equal(empty.items.find((i) => i.id === "doku:mesh-unsynced:7").object.label, "1 Gerät");
});

test("buildAttention (Welle G): Kunde ohne zentrale Kennung — der Link bleibt die ungefilterte Geräteliste (ein toter Filterlink wäre schlimmer)", async () => {
  const { items } = await buildAttention(meshPool([{ customer_id: 7, n: 2, since: new Date(), entries: linked("A", "B") }], { id: 7, name: "Lokal", central_id: null }), { domain: "example.test" });
  const item = items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(item.customer, null);
  assert.equal(item.action.url, "https://doku.example.test/#/geraete");
});

// Nachbesserung Welle J (Befund 4): die gefilterte Geräteliste zeigt nur Geräte mit Eintrag. Ein Agent ohne Geräteeintrag steht
// im Text („(Agent ohne Geräteeintrag)“, „davon n …“), und der Link führt nie auf eine leere gefilterte Liste. Dass ein ENTZOGENER
// Agent ohne Eintrag gar nicht erst gezählt wird, ist Sache der Abfrage (Test gegen echte Zeilen in central-db.test.js).
test("buildAttention (Welle J): ein Agent ohne Geräteeintrag trägt den Zusatz, die Zahl bleibt, der Text nennt wie viele in der Liste fehlen", async () => {
  const since = new Date("2026-09-30T10:00:00Z");
  const pool = meshPool([{ customer_id: 7, n: 3, since, entries: [agentOnly("DESKTOP-V5BNO00"), ...linked("PC-ALPHA", "SRV-DC01")], n_unlinked: 1 }]);
  const item = (await buildAttention(pool, { domain: "example.test" })).items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(item.object.label, "DESKTOP-V5BNO00 (Agent ohne Geräteeintrag), PC-ALPHA, SRV-DC01");
  assert.equal(item.problem, "3 Geräte nicht abgleichbar (Fernsteuerung), davon 1 Agent ohne Geräteeintrag");
  assert.match(item.impact, /Agent ohne Geräteeintrag steht nicht in der gefilterten Geräteliste, sondern in der Geräteliste unter „Agent ohne Gerät“/);
  assert.equal(item.action.url, `https://doku.example.test/?customer=${CENTRAL}#/fernsteuerung`, "es gibt Geräte mit Eintrag: die gefilterte Liste zeigt sie");
  assert.equal(item.action.label, "Betroffene Geräte ansehen");
  // Ohne unverknüpfte Agenten bleibt alles wortgleich wie vorher (auch impact).
  const plain = (await buildAttention(meshPool([{ customer_id: 7, n: 2, since, entries: linked("PC-A", "PC-B"), n_unlinked: 0 }]), { domain: "example.test" })).items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(plain.problem, "2 Geräte nicht abgleichbar (Fernsteuerung)");
  assert.equal(plain.object.label, "PC-A, PC-B");
  assert.ok(!/Geräteeintrag/.test(plain.impact));
});

// Review Welle J: der Link führt auf genau die Agenten ohne Geräteeintrag (?filter=ohne-geraet, Zeilen „Agent ohne Gerät“), nicht auf
// /agenten (?filter=agent) – das wären alle Geräte mit Agent, und die Zahl im Titel fände sich in der Liste nicht wieder.
test("buildAttention (Welle J): sind alle Betroffenen Agenten ohne Geräteeintrag, führt der Link auf genau diese Agenten – nicht auf eine leere Geräteliste", async () => {
  const since = new Date("2026-09-30T10:00:00Z");
  const two = (await buildAttention(meshPool([{ customer_id: 7, n: 2, since, entries: [agentOnly("AGENT-EINS"), agentOnly("AGENT-ZWEI")], n_unlinked: 2 }]), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(two.problem, "2 Agenten ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)");
  assert.equal(two.object.label, "AGENT-EINS (Agent ohne Geräteeintrag), AGENT-ZWEI (Agent ohne Geräteeintrag)");
  assert.equal(two.action.url, `https://doku.example.test/?customer=${CENTRAL}#/ohne-geraet`);
  assert.equal(two.object.url, two.action.url);
  assert.equal(two.action.label, "Agenten ohne Geräteeintrag ansehen");
  // Das Ziel gibt es in der Oberfläche: die Geräteliste des Kunden mit dem Filter „Agent ohne Gerät“.
  const deep = require("./public/deep-link.js");
  assert.equal(deep.CUSTOMER_CONTEXT_ROUTES["/ohne-geraet"]("7"), "/kunden/7/geraete?filter=ohne-geraet");
  assert.ok(require("./public/rmm-health-map.js").isDeviceFilter("ohne-geraet"), "die Geräteliste versteht den Filter");
  const one = (await buildAttention(meshPool([{ customer_id: 7, n: 1, since, entries: [agentOnly("EINZEL")], n_unlinked: 1 }]), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(one.problem, "1 Agent ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)");
  // Kunde ohne zentrale Kennung: wie bisher die ungefilterte Liste.
  const local = (await buildAttention(meshPool([{ customer_id: 7, n: 1, since, entries: [agentOnly("EINZEL")], n_unlinked: 1 }], { id: 7, name: "Lokal", central_id: null }), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(local.action.url, "https://doku.example.test/#/geraete");
});

test("buildAttention (Welle J): der Zusatz hängt hinter dem gekürzten Namen; eine unstimmige Zahl wird gekappt", async () => {
  const since = new Date();
  const long = `${"X".repeat(60)} zwei`;
  const item = (await buildAttention(meshPool([{ customer_id: 7, n: 2, since, entries: [agentOnly(long), ...linked("PC-A")], n_unlinked: 5 }]), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(item.object.label, `${"X".repeat(40)} (Agent ohne Geräteeintrag), PC-A`, "der Zusatz wird nicht mit abgeschnitten");
  assert.equal(item.problem, "2 Agenten ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)", "mehr unverknüpfte als betroffene gibt es nicht: gekappt auf alle");
  // Kein Eintrag mit Merker -> keine Markierung, auch wenn n_unlinked > 0 gemeldet wird.
  const unnamed = (await buildAttention(meshPool([{ customer_id: 7, n: 2, since, entries: linked("PC-A", "PC-B"), n_unlinked: 1 }]), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(unnamed.object.label, "PC-A, PC-B");
});

// Review Welle J (niedrig): der Zusatz wurde über den Anzeigenamen zugeordnet – heißen ein Gerät mit Eintrag und ein Agent ohne Eintrag
// gleich, trugen beide (bzw. die eine zusammengefasste Zeile) den Zusatz. Jetzt trägt ihn genau der Eintrag des Agenten.
test("buildAttention (Review Welle J): gleichnamiges Gerät und Agent ohne Eintrag – der Zusatz trifft nur den Agenten", async () => {
  const item = (await buildAttention(meshPool([{ customer_id: 7, n: 2, since: new Date(), entries: [...linked("PC-DOPPEL"), agentOnly("PC-DOPPEL")], n_unlinked: 1 }]), { domain: "example.test" }))
    .items.find((i) => i.id === "doku:mesh-unsynced:7");
  assert.equal(item.object.label, "PC-DOPPEL, PC-DOPPEL (Agent ohne Geräteeintrag)");
  assert.equal(item.problem, "2 Geräte nicht abgleichbar (Fernsteuerung), davon 1 Agent ohne Geräteeintrag");
});

test("buildAttention (Welle J): die Abfrage nimmt entzogene Agenten ohne Geräteeintrag aus der Zählung und trennt die unverknüpften aus", async () => {
  const pool = meshPool([]);
  await buildAttention(pool, { domain: "example.test" });
  const sql = pool.calls.find((c) => /FROM rmm_remote_grants g JOIN rmm_agents a/.test(c.sql)).sql;
  // Dieselbe Grenze wie die Zeilen „Agent ohne Gerät“ der Geräteliste (public/app.js: retired = revoked|disabled) – ein abgemeldeter
  // (deinstallierter) Agent ohne Eintrag stünde sonst nur in der Zahl (Review Welle J).
  assert.match(sql, /AND NOT \(gd\.id IS NULL AND \(a\.status IN \('revoked', 'disabled'\) OR a\.retired_at IS NOT NULL\)\)/);
  // Eine Zeile je Gerät mit Eintrag (zwei Agenten am selben Gerät zählen einmal), je Agent ohne Eintrag; der Merker hängt am Eintrag.
  assert.match(sql, /GROUP BY a\.customer_id, COALESCE\('g' \|\| gd\.id::text, 'a' \|\| a\.id::text\)\) x/);
  assert.match(sql, /bool_and\(gd\.id IS NULL\) AS unlinked/);
  assert.match(sql, /\(count\(\*\) FILTER \(WHERE x\.unlinked\)\)::int AS n_unlinked/);
  assert.match(sql, /jsonb_build_object\('name', x\.name, 'unlinked', x\.unlinked\)/);
  // Die Bindung an den Kunden und die Auswahl der betroffenen Rechte bleiben, wie sie waren.
  // Dritte Runde kke-fern (Befund 5): dazu Gerätefreigaben, die sich 5-mal nicht löschen ließen.
  assert.match(sql, /WHERE \(NOT g\.mesh_synced AND g\.mesh_missing_since IS NOT NULL/);
  assert.match(sql, /OR \(g\.share_public_id IS NOT NULL AND g\.share_removed_at IS NULL AND g\.share_remove_failures >= 5 AND g\.expires_at > now\(\)\)\)/);
  assert.match(sql, /JOIN customers c ON c\.id = a\.customer_id AND c\.deleted_at IS NULL/);
  assert.match(sql, /GROUP BY a\.customer_id/);
});

test("buildAttention (H1): fehlt die Abfrage (Migration noch nicht da), bleibt die übrige Liste", async () => {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, [{ id: 3, hostname: "srv01", customer_id: 7, last_contact: new Date(Date.now() - 2 * 3600 * 1000) }]],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  assert.ok(items.some((i) => i.id === "doku:agent-offline:3"));
  assert.ok(!items.some((i) => i.id.startsWith("doku:mesh-unsynced:")));
});

test("buildAttention (H1): schon abgelaufene Zugänge fragt die Abfrage nicht mehr ab", async () => {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  await buildAttention(pool, { domain: "example.test" });
  const call = pool.calls.find((c) => /FROM rmm_enrollment_profiles p/.test(c.sql));
  assert.ok(call, "Abfrage fehlt");
  assert.match(call.sql, /p\.expires_at > now\(\)/);
});

test("buildAttention: Zugangsdaten nur als Anzahl — nie der Name der Anwendung", async () => {
  const expiringCredentials = async () => [
    { id: 1, anwendung: "Online-Banking", customer_id: 7, rotate_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) },
    { id: 2, anwendung: "Firewall-Admin", customer_id: 7, rotate_date: new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10) },
  ];
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", expiringCredentials });
  const finding = items.find((i) => i.id === "doku:credentials-rotation:7");
  assert.ok(finding, "Befund fehlt");
  assert.equal(finding.object.label, "2 Einträge");
  assert.equal(finding.severity, "critical"); // der schlimmste Einzelfall zählt (3 Tage)
  const dump = JSON.stringify(items);
  assert.ok(!dump.includes("Online-Banking"), "Anwendungsname darf nicht in der Antwort stehen");
  assert.ok(!dump.includes("Firewall-Admin"), "Anwendungsname darf nicht in der Antwort stehen");
});

// Inventar-Abgleich (Paket P6): „n Geräte ohne Agent" erst ab vier verwaisten Geräten je Kunde.
test("buildAttention: mehr als drei Geräte ohne Agent → info-Eintrag mit Wochenschlüssel und Link in den Abgleich", async () => {
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", rmmOrphanCounts: async () => new Map([[7, 5]]) });
  const hit = items.find((i) => i.id.startsWith("doku:rmm-orphaned:7:"));
  assert.ok(hit, "Befund fehlt");
  assert.match(hit.id, /^doku:rmm-orphaned:7:\d{4}-W\d{2}$/);
  assert.equal(hit.severity, "info");
  assert.equal(hit.problem, "5 Geräte ohne Agent");
  assert.equal(hit.kind, "abgleich");
  assert.equal(hit.action.url, `https://doku.example.test/?customer=${CENTRAL}#/rmm/abgleich`);
  assert.deepEqual(hit.customer, { id: CENTRAL, name: "Musterfirma" });
  const few = await buildAttention(attentionPool(), { domain: "example.test", rmmOrphanCounts: async () => new Map([[7, 3]]) });
  assert.ok(!few.items.some((i) => i.id.startsWith("doku:rmm-orphaned:")), "drei sind noch kein Befund");
  // Scheitert die Zählung, bleiben die übrigen Befunde.
  const broken = await buildAttention(attentionPool(), { domain: "example.test", rmmOrphanCounts: async () => { throw new Error("kaputt"); } });
  assert.ok(broken.items.some((i) => i.id === "doku:alert:9"));
});

// Gesundheitsscore (Paket D1): „Kunde unter 60" kommt aus lib/health-score-store.js; hier nur die
// Verdrahtung — Link und Kunde über die zentrale ID, ein Fehler kippt die übrigen Befunde nicht.
test("buildAttention: Kunde unter 60 mit zentraler ID im Link; Fehler der Quelle lässt den Rest stehen", async () => {
  const seen = [];
  const healthAttention = async ({ link, customer }) => {
    seen.push(link(7));
    return [{ id: "doku:health-low:7:2026-10-01", dedupeKey: "health-low:7:2026-10-01", severity: "warning", module: "doku", customer: customer(7),
      object: { type: "Gesundheitsscore", label: "Gesundheitsscore 52 · kritisch", url: link(7) }, problem: "Kunde unter 60: 2 Geräte kritisch",
      since: null, impact: null, owner: null, ownerName: null, action: { label: "Gesundheit ansehen", url: link(7) }, dueAt: null }];
  };
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", healthAttention });
  assert.deepEqual(seen, [`https://doku.example.test/?customer=${CENTRAL}#/kunde`]);
  const hit = items.find((i) => i.id === "doku:health-low:7:2026-10-01");
  assert.ok(hit);
  assert.deepEqual(hit.customer, { id: CENTRAL, name: "Musterfirma" });
  assert.equal(hit.problem, "Kunde unter 60: 2 Geräte kritisch");
  const broken = await buildAttention(attentionPool(), { domain: "example.test", healthAttention: async () => { throw new Error("kaputt"); } });
  assert.ok(broken.items.some((i) => i.id === "doku:alert:9"));
  assert.ok(!broken.items.some((i) => i.id.startsWith("doku:health-low:")));
});

// Grundschutz (Paket G2): „n Geräte mit verbotener Software" aus lib/compliance-store.js — Link in den
// Abschnitt Grundschutz über die zentrale ID, ein Fehler der Quelle kippt die übrigen Befunde nicht.
test("buildAttention: Geräte mit verbotener Software mit Link in den Grundschutz; Fehler lässt den Rest stehen", async () => {
  const seen = [];
  const grundschutzAttention = async ({ link, customer }) => {
    seen.push(link(7));
    return [{ id: "doku:grundschutz-verboten:7:2026-10-02", dedupeKey: "grundschutz-verboten:7:2026-10-02", severity: "warning", module: "doku", customer: customer(7),
      object: { type: "Grundschutz", label: "Verbotene Software", url: link(7) }, problem: "1 Gerät mit verbotener Software",
      since: null, impact: null, owner: null, ownerName: null, action: { label: "Abweichungen ansehen", url: link(7) }, dueAt: null }];
  };
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", grundschutzAttention });
  assert.deepEqual(seen, [`https://doku.example.test/?customer=${CENTRAL}#/grundschutz`]);
  const hit = items.find((i) => i.id === "doku:grundschutz-verboten:7:2026-10-02");
  assert.deepEqual(hit.customer, { id: CENTRAL, name: "Musterfirma" });
  assert.equal(hit.problem, "1 Gerät mit verbotener Software");
  const broken = await buildAttention(attentionPool(), { domain: "example.test", grundschutzAttention: async () => { throw new Error("kaputt"); } });
  assert.ok(broken.items.some((i) => i.id === "doku:alert:9"));
  assert.ok(!broken.items.some((i) => i.id.startsWith("doku:grundschutz-")));
});

// Wartung-Delta (Paket G1): „Dauerwartung prüfen“ kommt aus lib/maintenance.js; hier nur die Verdrahtung —
// Link in die Wartungsfenster über die zentrale ID, Art „pruefung“, ein Fehler der Quelle kippt nichts.
test("buildAttention: Dauerwartung prüfen mit Link in die Wartungsfenster; Fehler der Quelle lässt den Rest stehen", async () => {
  const seen = [];
  const maintenanceAttention = async ({ link, customer }) => {
    seen.push(link(7));
    return [{ id: "doku:maintenance-long:3", dedupeKey: "maintenance-long:3", severity: "warning", module: "doku", customer: customer(7),
      object: { type: "Wartungsfenster", label: "SRV-FILE01", url: link(7) }, problem: "Dauerwartung prüfen: SRV-FILE01 ist 20 Tage in Wartung",
      since: null, impact: null, owner: null, ownerName: null, action: { label: "Wartung ansehen", url: link(7) }, kind: "pruefung", dueAt: null }];
  };
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", maintenanceAttention });
  assert.deepEqual(seen, [`https://doku.example.test/?customer=${CENTRAL}#/rmm/wartung`]);
  const hit = items.find((i) => i.id === "doku:maintenance-long:3");
  assert.ok(hit);
  assert.deepEqual(hit.customer, { id: CENTRAL, name: "Musterfirma" });
  assert.equal(hit.kind, "pruefung");
  const broken = await buildAttention(attentionPool(), { domain: "example.test", maintenanceAttention: async () => { throw new Error("kaputt"); } });
  assert.ok(broken.items.some((i) => i.id === "doku:alert:9"));
  assert.ok(!broken.items.some((i) => i.id.startsWith("doku:maintenance-long:")));
});

test("buildAttention: ablaufende Lizenz ist <= 7 Tagen kritisch, sonst Warnung", async () => {
  const in3 = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const in20 = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const expiringLicenses = async () => [
    { id: 1, produkt: "Office", ablaufdatum: in3, customer_id: 7 },
    { id: 2, produkt: "Antivirus", ablaufdatum: in20, customer_id: 7 },
  ];
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", expiringLicenses });
  assert.equal(items.find((i) => i.id === "doku:license:1").severity, "critical");
  assert.equal(items.find((i) => i.id === "doku:license:2").severity, "warning");
});

test("buildAttention: ein Kunde ohne central_id bekommt keinen Kundenbezug untergeschoben", async () => {
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Nur lokal", central_id: null }]],
    [/FROM rmm_agents a JOIN customers/, [{ id: 3, hostname: "srv01", customer_id: 7, last_contact: null }]],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  assert.equal(items[0].customer, null);
  assert.ok(!items[0].action.url.includes("?customer="));
});

// --- Reihenfolge und Zuständigkeit (Review 1, Befunde 2 und 3) ---------------------------------

test("sortAttentionItems: kritisch zuerst, danach das Ältere, zuletzt stabil nach id", () => {
  const items = [
    { id: "b", severity: "info", since: "2026-09-01T00:00:00.000Z" },
    { id: "c", severity: "critical", since: "2026-09-20T00:00:00.000Z" },
    { id: "a", severity: "critical", since: "2026-09-18T00:00:00.000Z" },
    { id: "d", severity: "warning", since: null },
    { id: "e", severity: "warning", since: "2026-09-19T00:00:00.000Z" },
  ];
  assert.deepEqual(
    sortAttentionItems(items).map((i) => i.id),
    ["a", "c", "e", "d", "b"]
  );
});

test("buildAttention liefert bereits sortiert — die Console kappt, bevor sie sortiert", async () => {
  // 30 offline gemeldete Agenten vor einem kritischen Alarm: in Abfragereihenfolge fiele der
  // Alarm aus jeder gekappten Liste heraus, und niemand merkte es (Befund 3).
  const agents = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    hostname: `pc${i}`,
    customer_id: 7,
    last_contact: new Date(Date.now() - 2 * 3600 * 1000), // 2 h -> warning
  }));
  const pool = fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]],
    [/FROM rmm_agents a JOIN customers/, agents],
    [
      /FROM rmm_alerts al/,
      [{ id: 9, customer_id: 7, device_name: "srv01", title: "Platte voll", severity: "critical", opened_at: new Date("2026-09-20T10:00:00Z"), acknowledged_by: "" }],
    ],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
  const { items } = await buildAttention(pool, { domain: "example.test" });
  assert.equal(items.length, 31);
  assert.equal(items[0].id, "doku:alert:9");
  assert.equal(items[0].severity, "critical");
});

test("ownerFields: Vergleichswert (mine=1) getrennt vom Anzeigewert", () => {
  // doku speichert als Handelnden die E-Mail (server.js currentUser); die Console vergleicht
  // gegen X-Authentik-Username. Beides im selben Feld war der Grund, warum „Nur meine" leer blieb.
  assert.deepEqual(ownerFields("a.schmidt@example.test"), { owner: "a.schmidt", ownerName: "a.schmidt@example.test" });
  assert.deepEqual(ownerFields("akadmin"), { owner: "akadmin", ownerName: "akadmin" });
  assert.deepEqual(ownerFields("  "), { owner: null, ownerName: null });
  assert.deepEqual(ownerFields(null), { owner: null, ownerName: null });
});

test("jeder Attention-Befund trägt owner und ownerName (auch als null)", async () => {
  const { items } = await buildAttention(attentionPool(), { domain: "example.test" });
  assert.ok(items.length > 0);
  for (const item of items) {
    assert.ok("owner" in item, `${item.id} hat kein owner`);
    assert.ok("ownerName" in item, `${item.id} hat kein ownerName`);
  }
});

test("die Vorschlags-Abfrage liest detected_at — nicht created_at (Staging-500)", async () => {
  const pool = attentionPool();
  await buildAttention(pool, { domain: "example.test" });
  const sql = pool.calls.map((c) => c.sql).find((s) => /rmm_sync_suggestions/.test(s));
  assert.match(sql, /min\(s\.detected_at\)/);
  assert.ok(!/s\.created_at/.test(sql), "rmm_sync_suggestions hat keine Spalte created_at");
});

// --- Reconcile ------------------------------------------------------------------------------------

test("countRowsFor: zählt je Eintrag und summiert", async () => {
  const pool = fakePool([[/SELECT \(SELECT count/, [{ general_devices: 3, locations: 1, racks: 0, documents: 2, assets: 0, access_credentials: 0, licenses: 0, it_users: 0, providers: 0, vlans: 0 }]]]);
  const { counts, total } = await countRowsFor(pool, 7);
  assert.equal(total, 6);
  assert.equal(counts.general_devices.n, 3);
  assert.equal(counts.documents.label, "Dokumente");
});

// Migration 021: den Datensatztyp `providers` gibt es nicht mehr, den Schlüssel `providers` im
// Reconcile-Ergebnis schon — die Ops-Console liest ihn. Er kommt jetzt aus access_credentials,
// und beide Zugangs-Zeilen zusammen dürfen keine Zeile doppelt zählen.
test("countRowsFor: Provider kommen aus access_credentials, ohne Doppelzählung", async () => {
  const seen = [];
  const pool = {
    async query(sql) {
      seen.push(sql.replace(/\s+/g, " ").trim());
      return { rows: [{ general_devices: 0, locations: 0, racks: 0, documents: 0, assets: 0, access_credentials: 2, licenses: 0, it_users: 0, providers: 3, vlans: 0 }] };
    },
  };
  const { counts, total } = await countRowsFor(pool, 7);
  assert.ok(!/FROM providers\b/.test(seen[0]), `die Tabelle providers gibt es nicht mehr: ${seen[0]}`);
  assert.match(seen[0], /FROM access_credentials WHERE customer_id = \$1 AND kategorie = 'provider'\) AS providers/);
  assert.match(seen[0], /FROM access_credentials WHERE customer_id = \$1 AND kategorie <> 'provider'\) AS access_credentials/);
  assert.equal(counts.providers.label, "Provider");
  assert.equal(counts.access_credentials.label, "Zugänge");
  assert.equal(total, 5, "Provider und übrige Zugänge dürfen sich nicht überschneiden");
});

test("countRowsFor: der Papierkorb-Filter bleibt an Dokumenten und Assets", async () => {
  const seen = [];
  const pool = {
    async query(sql) {
      seen.push(sql.replace(/\s+/g, " ").trim());
      return { rows: [{}] };
    },
  };
  await countRowsFor(pool, 7);
  assert.match(seen[0], /FROM documents WHERE customer_id = \$1 AND deleted_at IS NULL\) AS documents/);
  assert.match(seen[0], /FROM assets WHERE customer_id = \$1 AND deleted_at IS NULL\) AS assets/);
});

test("buildReconcile: meldet nicht übernommene Kunden und nur Merge-Quellen MIT Daten", async () => {
  let countCall = 0;
  const pool = {
    async query(sql) {
      if (/central_id IS NULL AND deleted_at IS NULL/.test(sql)) return { rows: [{ id: 3, name: "Nur lokal" }] };
      if (/merged_into_central_id IS NOT NULL/.test(sql)) {
        return {
          rows: [
            { id: 7, name: "Alt GmbH", central_id: CENTRAL, merged_into_central_id: TARGET, merge_seen_at: new Date("2026-09-22T09:00:00Z"), target_local_id: 8, target_name: "Neu GmbH" },
            { id: 9, name: "Leer GmbH", central_id: "x", merged_into_central_id: TARGET, merge_seen_at: null, target_local_id: 8, target_name: "Neu GmbH" },
          ],
        };
      }
      if (/SELECT \(SELECT count/.test(sql)) {
        countCall += 1;
        const empty = { general_devices: 0, locations: 0, racks: 0, documents: 0, assets: 0, access_credentials: 0, licenses: 0, it_users: 0, providers: 0, vlans: 0 };
        return { rows: [countCall === 1 ? { ...empty, general_devices: 4 } : empty] };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
  const data = await buildReconcile(pool);
  assert.equal(data.unadopted, 1);
  assert.deepEqual(data.unadoptedNames, ["Nur lokal"]);
  assert.equal(data.mergedSourcesWithData.length, 1, "eine Quelle ohne Datensätze darf nicht gemeldet werden");
  assert.equal(data.mergedSourcesWithData[0].localId, 7);
  assert.equal(data.mergedSourcesWithData[0].rows, 4);
  assert.equal(data.mergedSourcesWithData[0].targetLocalId, 8);
});

// --- Router ---------------------------------------------------------------------------------------

test("internalConsoleRouter: Auth, Fehlersemantik und Header-Disziplin", { skip: !enabled }, async (t) => {
  const express = require("express");

  function serve(opts) {
    const app = express();
    app.use("/api/internal", internalConsoleRouter(opts));
    app.use("/api/internal", (req, res) => res.status(403).json({ error: "App-Secret" }));
    const server = http.createServer(app);
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
  }
  async function get(server, path, headers) {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: headers || {} });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  }

  await t.test("falsches Secret -> 404, nie 403", async () => {
    const server = await serve({ getPool: () => fakePool([]), secret: "geheim", domain: "example.test", search: async () => [] });
    assert.equal((await get(server, "/api/internal/attention")).status, 404);
    assert.equal((await get(server, "/api/internal/search?q=ab", { "X-Internal-Auth": "falsch" })).status, 404);
    server.close();
  });

  await t.test("leeres Secret lehnt alles ab (fail-closed)", async () => {
    const server = await serve({ getPool: () => fakePool([]), secret: "", domain: "example.test", search: async () => [] });
    assert.equal((await get(server, "/api/internal/reconcile", { "X-Internal-Auth": "" })).status, 404);
    server.close();
  });

  await t.test("X-Authentik-Header sind für diese Routen bedeutungslos", async () => {
    const server = await serve({ getPool: () => fakePool([]), secret: "geheim", domain: "example.test", search: async () => [] });
    // Mit gefälschten Authentik-Headern, aber ohne Secret: weiterhin 404.
    const res = await get(server, "/api/internal/attention", {
      "X-Authentik-Username": "akadmin",
      "X-Authentik-Groups": "admins",
    });
    assert.equal(res.status, 404);
    server.close();
  });

  await t.test("Suche: < 2 Zeichen liefert leer, ohne die Suchfunktion zu rufen", async () => {
    let called = 0;
    const server = await serve({
      getPool: () => fakePool([]),
      secret: "geheim",
      domain: "example.test",
      search: async () => {
        called += 1;
        return [];
      },
    });
    const res = await get(server, "/api/internal/search?q=a", svcHeaders("customers"));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { results: [] });
    assert.equal(called, 0);
    server.close();
  });

  await t.test("Suche: limit wird serverseitig auf 20 gedeckelt", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      type: "Gerät",
      label: `g${i}`,
      customerId: 7,
      customerName: "Musterfirma",
      link: `/kunden/7/geraete/${i}`,
    }));
    const server = await serve({
      getPool: () => fakePool([[/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterfirma", central_id: CENTRAL }]]]),
      secret: "geheim",
      domain: "example.test",
      search: async () => many,
    });
    const res = await get(server, "/api/internal/search?q=ab&limit=999", svcHeaders("customers"));
    assert.equal(res.body.results.length, 20);
    server.close();
  });

  await t.test("unbekannter Pfad fällt an die App-eigene Sperre durch", async () => {
    const server = await serve({ getPool: () => fakePool([]), secret: "geheim", domain: "example.test", search: async () => [] });
    const res = await get(server, "/api/internal/irgendwas", svcHeaders("customers"));
    assert.equal(res.status, 403);
    server.close();
  });
});
