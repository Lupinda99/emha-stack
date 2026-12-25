// central-customers.test.js — reine Logik von central-customers.js (Summary-Zusammenbau,
// 404-Fälle, Middleware) mit einem gemockten Pool/Request. Läuft ohne Datenbank, immer mit
// `node --test` (siehe scripts/ci.sh's node:20-alpine-Lauf) — DB-Tests dafür in
// central-db.test.js (TEST_DB=1).
//
// `enabled` aus test-db.js heißt hier NICHT "Datenbank da" (die Middleware-Tests unten brauchen
// keine), sondern wird als dasselbe Signal wiederverwendet, das agent-api.test.js/documents.test.js
// schon nutzen: "läuft das hier gegen das gebaute Image mit node_modules, oder gegen das nackte
// node:20-alpine ohne welche" (siehe scripts/ci.sh). Der Middleware-Test unten baut einen echten
// HTTP-Server und braucht dafür express — `require("express")` deshalb erst dort drin, nicht am
// Dateikopf, sonst wäre die ganze Datei im nackten node:20-alpine-Lauf nicht ladbar.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const svcHeaders = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "doku");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { enabled } = require("./test-db");
const { secretMatches, findLocalId, buildSummary, buildDevices, buildEmergencyFacts, buildUsers, USER_FIELDS, internalCustomersRouter } = require("./central-customers");

// Ein Pool-Double, das nur die Query-Texte mitschreibt und feste Zeilen zurückgibt — kein
// echtes SQL, central-customers.js entscheidet nur "welche Abfrage mit welchen Parametern",
// nicht ob Postgres sie versteht (das prüft central-db.test.js gegen die echte Datenbank).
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

// Seit vf-w3b-auth prüft secretMatches nur noch Dienst-Tokens (Name aus historischen Gründen).
test("secretMatches: altes Geheimnis allein lehnt ab, gültiges Token lässt durch", () => {
  const legacy = { header: (name) => (name === "X-Internal-Auth" ? "geheim" : "") };
  assert.equal(secretMatches(legacy), false);
  assert.equal(secretMatches(legacy, ["customers"]), false);
  const h = require("@emha/stack-core/service-auth-testkit").headers("customers", "doku");
  const ok = { header: (name) => h[name] };
  assert.equal(secretMatches(ok, ["customers"]), true);
});

test("secretMatches: fremder Absender und kaputtes Token lehnen ab, ohne zu werfen", () => {
  const h = require("@emha/stack-core/service-auth-testkit").headers("status", "doku");
  assert.equal(secretMatches({ header: (name) => h[name] }, ["customers"]), false);
  assert.equal(secretMatches({ header: (name) => (name === "X-Service-Token" ? "kurz" : "") }), false);
});

test("findLocalId: unbekannte central_id liefert null", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await findLocalId(pool, "central-x"), null);
});

test("findLocalId: leere central_id fragt gar nicht erst die Datenbank", async () => {
  const pool = fakePool([]);
  assert.equal(await findLocalId(pool, ""), null);
  assert.equal(pool.calls.length, 0);
});

test("findLocalId: gefundene Zeile liefert die lokale id", async () => {
  const pool = fakePool([[/FROM customers/, [{ id: 42 }]]]);
  assert.equal(await findLocalId(pool, "central-x"), 42);
});

test("buildSummary: unbekannte central_id liefert null (404-Fall)", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  const summary = await buildSummary(pool, "central-x", { domain: "example.test" });
  assert.equal(summary, null);
});

test("buildSummary: fünf Kacheln mit Werten und Links, Abläufe aus expiringAssets+expiringLicenses", async () => {
  const pool = fakePool([
    // Die Agenten-Abfrage steht vor den Zählungen: ihr Muster muss zuerst greifen, sonst fängt
    // /FROM customers/ (im JOIN) sie ab.
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 12 }]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 5 }]],
  ]);
  const summary = await buildSummary(pool, "central-x", {
    domain: "example.test",
    expiringAssets: async () => [{ a: 1 }, { a: 2 }],
    expiringLicenses: async () => [{ l: 1 }],
  });
  assert.deepEqual(
    summary.items.map((i) => i.label),
    ["Geräte", "Standorte", "Offene Alarme", "Dokumente", "Abläufe (90 Tage)"]
  );
  assert.deepEqual(
    summary.items.map((i) => i.value),
    [12, 2, 1, 5, 3]
  );
  assert.ok(summary.items.every((i) => i.url.startsWith("https://doku.example.test/")));
  // Seit der Ops-Console (2026-09-22) trägt jede Kachel ein `kind` und jede URL die zentrale ID.
  assert.deepEqual(
    summary.items.map((i) => i.kind),
    ["count", "count", "alarm", "count", "license"]
  );
  assert.ok(summary.items.every((i) => i.url.includes("?customer=central-x")));
});

// Geräteakte (Paket T2, 2026-09-24, offener Punkt 8): "Geräte" trägt "N, davon M mit Problemen" statt der nackten
// Zahl, sobald es Probleme gibt, und zeigt severity: "warning". Nachbesserung Welle J: M zählt die Geräte mit offenen
// RMM-Alarmen mit – eine RMM-Angabe. Die freie Fassung (`value`/`severity`, für jeden, der doku sehen darf) nennt deshalb
// nur die abgelaufene Garantie, die die Dokumentation selbst kennt; "davon M mit Problemen" steht in `withPerm` und
// kommt beim Aufrufer mit rmm.view an (customers/lib/cockpit.js withoutGatedItems).
function devicePool(row) {
  return fakePool([
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [row]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 5 }]],
  ]);
}
const geraeteOf = async (row) => (await buildSummary(devicePool(row), "central-x", { domain: "example.test" })).items.find((i) => i.label === "Geräte");

test("buildSummary: Geräte-Kachel – Probleme nur durch RMM-Alarme: freier Wert ist die nackte Zahl, die volle Fassung steht in withPerm", async () => {
  const geraete = await geraeteOf({ n: 12, problems: 3, warranty_problems: 0 });
  assert.equal(geraete.value, 12, "kein Zusatz ohne RMM-Recht");
  assert.equal(geraete.severity, undefined, "kein Warnton aus einer RMM-Zahl");
  assert.deepEqual(geraete.withPerm, { perm: "rmm.view", value: "12, davon 3 mit Problemen", severity: "warning" });
  assert.equal(geraete.perm, undefined, "die Kachel selbst bleibt frei");
  assert.equal(geraete.url, "https://doku.example.test/?customer=central-x#/geraet");
  // Nichts Freies verrät die RMM-Zahl: weder Wert noch Schwere noch Zusatzangaben.
  const { withPerm, ...free } = geraete;
  assert.ok(!JSON.stringify(free).includes("Problemen"), JSON.stringify(free));
});

test("buildSummary: Geräte-Kachel – abgelaufene Garantie bleibt in der freien Fassung (Dokumentation), RMM-Alarme kommen in der vollen dazu", async () => {
  const geraete = await geraeteOf({ n: 12, problems: 3, warranty_problems: 1 });
  assert.equal(geraete.value, "12, davon 1 mit abgelaufener Garantie");
  assert.equal(geraete.severity, "warning");
  assert.deepEqual(geraete.withPerm, { perm: "rmm.view", value: "12, davon 3 mit Problemen", severity: "warning" });
});

test("buildSummary: Geräte-Kachel – nur abgelaufene Garantie: beide Fassungen nennen dieselbe Zahl", async () => {
  const geraete = await geraeteOf({ n: 4, problems: 2, warranty_problems: 2 });
  assert.equal(geraete.value, "4, davon 2 mit abgelaufener Garantie");
  assert.equal(geraete.withPerm.value, "4, davon 2 mit Problemen");
});

test("buildSummary: Geräte-Kachel – eine Garantiezahl über der Gesamtzahl der Probleme wird auf diese gekappt (nie mehr als alle Probleme)", async () => {
  const geraete = await geraeteOf({ n: 4, problems: 1, warranty_problems: 5 });
  assert.equal(geraete.value, "4, davon 1 mit abgelaufener Garantie");
});

test("buildSummary: Geräte-Kachel bleibt die nackte Zahl ohne severity und ohne zweite Fassung, wenn es keine Probleme gibt", async () => {
  const geraete = await geraeteOf({ n: 4, problems: 0, warranty_problems: 0 });
  assert.equal(geraete.value, 4);
  assert.equal(geraete.severity, undefined);
  assert.equal("withPerm" in geraete, false);
  // Ältere Zeile ohne die neue Spalte (Attrappe, alter Stand): wie 0.
  const old = await geraeteOf({ n: 4, problems: 0 });
  assert.equal(old.value, 4);
});

test("buildSummary: Geräte-Kachel ohne die Spalte warranty_problems (alter Stand der Abfrage) verrät nichts Freies – die volle Fassung bleibt", async () => {
  const geraete = await geraeteOf({ n: 12, problems: 3 });
  assert.equal(geraete.value, 12);
  assert.equal(geraete.severity, undefined);
  assert.equal(geraete.withPerm.value, "12, davon 3 mit Problemen");
});

test("buildSummary: die Abfrage zählt abgelaufene Garantie getrennt von den Problemen mit RMM-Alarmen (SQL)", async () => {
  const pool = devicePool({ n: 1, problems: 0, warranty_problems: 0 });
  await buildSummary(pool, "central-x", { domain: "example.test" });
  const sql = pool.calls.map((c) => c.sql).find((s) => /AS problems/.test(s));
  assert.ok(sql, "Geräte-Abfrage nicht gefunden");
  assert.match(sql, /AS warranty_problems/);
  // Der freie Teil kennt keine Alarme: zwischen "warranty_problems" und dem Anfang seiner Zeile steht kein rmm_alerts.
  const warranty = sql.slice(sql.indexOf("AS problems") + "AS problems".length);
  assert.ok(!/rmm_alerts/.test(warranty), "warranty_problems darf nicht aus rmm_alerts rechnen");
  assert.match(warranty, /warranty_until/);
});

test("buildSummary: ohne expiringAssets/expiringLicenses zählt die Abläufe-Kachel 0, statt zu werfen", async () => {
  const pool = fakePool([
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 0 }]],
    [/FROM locations/, [{ n: 0 }]],
    [/FROM rmm_alerts/, [{ n: 0 }]],
    [/FROM documents/, [{ n: 0 }]],
  ]);
  const summary = await buildSummary(pool, "central-x", { domain: "example.test" });
  assert.equal(summary.items.find((i) => i.label === "Abläufe (90 Tage)").value, 0);
});

// Kunden im zentralen Papierkorb (lokal active = false) gelten für die internen Endpunkte als
// unbekannt (offene Punkte 2026-09-22). Das Pool-Double spielt die Datenbank: eine Kundenzeile
// mit active = false, die nur dann gefunden wird, wenn die Abfrage NICHT nach active filtert.
function poolWithInactiveCustomer() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM customers/.test(sql)) {
        const row = { id: 7, active: false };
        return { rows: /active IS NOT FALSE/.test(sql) && row.active === false ? [] : [{ id: row.id }] };
      }
      return { rows: [{ n: 1 }] };
    },
  };
}

test("findLocalId: ohne activeOnly findet es auch inaktive Kunden (Deep-Link, Assistent)", async () => {
  assert.equal(await findLocalId(poolWithInactiveCustomer(), "c-weg"), 7);
});

test("findLocalId: mit activeOnly ist ein inaktiver Kunde unbekannt", async () => {
  assert.equal(await findLocalId(poolWithInactiveCustomer(), "c-weg", { activeOnly: true }), null);
});

test("buildDevices/buildUsers/buildSummary: Kunde im zentralen Papierkorb -> null (404)", async () => {
  assert.equal(await buildDevices(poolWithInactiveCustomer(), "c-weg"), null);
  assert.equal(await buildUsers(poolWithInactiveCustomer(), "c-weg"), null);
  assert.equal(await buildSummary(poolWithInactiveCustomer(), "c-weg", { domain: "example.test" }), null);
});

// Kachel „Doku-Reifegrad" fürs Cockpit (Übersicht-Runde 2026-09-22).
function summaryPool() {
  return fakePool([
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 3 }]],
    [/FROM locations/, [{ n: 1 }]],
    [/FROM rmm_alerts/, [{ n: 0 }]],
    [/FROM documents/, [{ n: 0 }]],
  ]);
}

test("buildSummary: mit completenessScore eine Kachel „Doku-Reifegrad\" mit Prozentwert und Link auf die Kundenseite", async () => {
  const seen = [];
  const summary = await buildSummary(summaryPool(), "c-1", {
    domain: "example.test",
    completenessScore: async (id) => {
      seen.push(id);
      return 89.6;
    },
  });
  // Mit der LOKALEN id gefragt — lib/completeness.js arbeitet auf dokus eigener Kundenzeile.
  assert.deepEqual(seen, [7]);
  const item = summary.items.find((i) => /Reifegrad/.test(i.label));
  assert.ok(item, "keine Reifegrad-Kachel");
  assert.equal(item.value, "90 %");
  assert.equal(item.url, "https://doku.example.test/?customer=c-1#/it-doku");
  assert.equal(summary.items.length, 6);
});

test("buildSummary: scheitert der Reifegrad, fehlt nur diese Kachel", async () => {
  const summary = await buildSummary(summaryPool(), "c-1", {
    domain: "example.test",
    completenessScore: async () => {
      throw new Error("kaputt");
    },
  });
  assert.equal(summary.items.length, 5);
  assert.ok(!summary.items.some((i) => /Reifegrad/.test(i.label)));
});

test("buildSummary: ohne completenessScore bleibt es bei den fünf Kacheln", async () => {
  const summary = await buildSummary(summaryPool(), "c-1", { domain: "example.test" });
  assert.equal(summary.items.length, 5);
  assert.equal(summary.rmmCoverage, null);
});

// Kachel „RMM-Abdeckung" (Inventar-Abgleich, Paket P6).
test("buildSummary: RMM-Abdeckung als Zahl + Wort, Link in RMM › Abgleich, rmmCoverage strukturiert", async () => {
  const seen = [];
  const summary = await buildSummary(summaryPool(), "c-1", {
    domain: "example.test",
    rmmCoverage: async (id) => { seen.push(id); return { withAgent: 12, total: 15, exempt: 1, orphaned: 2 }; },
  });
  assert.deepEqual(seen, [7], "mit der lokalen id gefragt");
  const tile = summary.items.find((i) => i.label === "RMM-Abdeckung");
  assert.equal(tile.value, "12/15 Geräte · 2 ohne Agent · 1 bewusst ohne");
  assert.equal(tile.url, "https://doku.example.test/?customer=c-1#/rmm/abgleich");
  assert.equal(tile.kind, "count");
  assert.equal(tile.severity, "info");
  assert.deepEqual(summary.rmmCoverage, { withAgent: 12, total: 15, exempt: 1, orphaned: 2 });
  // Vor den einzelnen offline-Agenten (der Kundenstamm nimmt höchstens neun Kacheln; die Agenten zählt er getrennt).
  assert.equal(summary.items.indexOf(tile), 5);
});

test("buildSummary: RMM-Abdeckung ohne Lücke ohne Hinweis; ohne agentenfähige Geräte oder bei Fehler keine Kachel", async () => {
  const full = await buildSummary(summaryPool(), "c-1", { domain: "example.test", rmmCoverage: async () => ({ withAgent: 4, total: 4, exempt: 0, orphaned: 0 }) });
  const tile = full.items.find((i) => i.label === "RMM-Abdeckung");
  assert.equal(tile.value, "4/4 Geräte · vollständig");
  assert.equal(tile.severity, undefined);
  const none = await buildSummary(summaryPool(), "c-1", { domain: "example.test", rmmCoverage: async () => ({ withAgent: 0, total: 0, exempt: 0, orphaned: 0 }) });
  assert.equal(none.items.length, 5);
  assert.equal(none.rmmCoverage, null);
  const broken = await buildSummary(summaryPool(), "c-1", { domain: "example.test", rmmCoverage: async () => { throw new Error("kaputt"); } });
  assert.equal(broken.items.length, 5);
});

test("buildDevices: unbekannte central_id liefert null", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await buildDevices(pool, "central-x"), null);
});

test("buildDevices: Rack-Geräte und general_devices zusammengeführt, keine Zugangsdaten-Spalten, je Gerät ein Deep-Link", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM devices d/, [{ id: 1, name: "SRV-01", kind: "Rack-Gerät", location: "Serverraum" }]],
    [
      /FROM general_devices/,
      [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro", ip: "10.0.0.5", serial: "SN-42" }],
    ],
  ]);
  const { devices } = await buildDevices(pool, "central-x", { domain: "example.test" });
  assert.equal(devices.length, 2);
  assert.deepEqual(
    Object.keys(devices[0]).sort(),
    ["id", "ip", "key", "kind", "location", "name", "scanUrl", "serial", "source", "url"].sort()
  );
  assert.ok(!("passwort" in devices[0]) && !("username" in devices[0]));
  // Rack-Geräte: `key` ist `r<id>` (die nackte id ist über devices/general_devices NICHT
  // eindeutig) — Link geht auf die Geräteakte, wie bei general_devices.
  assert.equal(devices[0].source, "rack");
  assert.equal(devices[0].key, "r1");
  assert.equal(devices[0].ip, "");
  assert.equal(devices[0].url, "https://doku.example.test/?customer=central-x&device=r1#/geraet");
  // general_devices: IP/Seriennummer durchgereicht, `key` ist `g<id>`, Link öffnet die Geräteakte.
  const gd = devices[1];
  assert.equal(gd.source, "general");
  assert.equal(gd.key, "g2");
  assert.equal(gd.ip, "10.0.0.5");
  assert.equal(gd.serial, "SN-42");
  assert.equal(gd.url, "https://doku.example.test/?customer=central-x&device=g2#/geraet");
});

// Paket P11 (scan-seite): jedes Gerät trägt die Kurzadresse für den QR-Code (go: /d/<token>) — nur
// der opake Token, nie Name oder Kunde; die lange Adresse bleibt für ältere labels-Stände.
const TOKEN_G = "AbCdEfGhIjKlMnOpQrSt-_";
const TOKEN_R = "ZyXwVuTsRqPoNmLkJiHg-0";

test("buildDevices: scanUrl = go-Kurzadresse mit dem Token des Geräts (Schrank- und Doku-Gerät)", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM devices d/, [{ id: 1, name: "SRV-01", kind: "Rack-Gerät", location: "Serverraum", scan_token: TOKEN_R }]],
    [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro", scan_token: TOKEN_G }]],
  ]);
  const { devices } = await buildDevices(pool, "central-x", { domain: "example.test" });
  assert.equal(devices[0].scanUrl, `https://go.example.test/d/${TOKEN_R}`);
  assert.equal(devices[1].scanUrl, `https://go.example.test/d/${TOKEN_G}`);
  for (const d of devices) {
    assert.ok(!d.scanUrl.includes("central-x") && !d.scanUrl.includes(encodeURIComponent(d.name)), "weder Kunde noch Name in der Kurzadresse");
  }
  // Die SQL liest den Token, mehr nicht von Geheimem (keine Passwort-Spalten).
  const sqls = pool.calls.map((c) => c.sql).join(" ");
  assert.match(sqls, /d\.scan_token/);
  assert.match(sqls, /gd\.scan_token/);
});

test("buildDevices: fehlt der Token (älterer Stand) oder ist er ungültig, bleibt scanUrl leer und labels nimmt die lange Adresse", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM devices d/, [{ id: 1, name: "SRV-01", kind: "Rack-Gerät", location: "Serverraum" }]],
    [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro", scan_token: "kurz" }]],
  ]);
  const { devices } = await buildDevices(pool, "central-x", { domain: "example.test" });
  assert.equal(devices[0].scanUrl, "");
  assert.equal(devices[1].scanUrl, "");
  assert.ok(devices[0].url && devices[1].url);
});

test("buildDevices: ohne domain fällt der Deep-Link auf localhost zurück statt zu crashen", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM devices d/, []],
    [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro" }]],
  ]);
  const { devices } = await buildDevices(pool, "central-x");
  assert.match(devices[0].url, /^https:\/\/doku\.localhost\//);
  assert.equal(devices[0].ip, "");
  assert.equal(devices[0].serial, "");
});

// --- Notfallplan-Übernahme (Paket K, 2026-09-24) — Fakten für emergency ------------------------

test("buildEmergencyFacts: unbekannte central_id liefert null (404-Fall)", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await buildEmergencyFacts(pool, "central-x"), null);
});

function emergencyFactsPool() {
  return fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [
      /FROM locations l LEFT JOIN network_overview/,
      [
        {
          id: 3,
          name: "Hauptstandort",
          oeffentliche_ip: "203.0.113.9",
          ip_adressbereich: "10.0.0.0/24",
          dhcp_bereich: "10.0.0.100-200",
          gateway: "10.0.0.1",
          dns: "10.0.0.1",
          domaene: "muster.local",
          backup: "Veeam, taeglich 22 Uhr, NAS im Serverraum",
          mailsystem: "Exchange Online",
          azure_connect: "Tenant muster.onmicrosoft.com",
          cloud_bundle: "Microsoft 365 Business Premium",
          managed_service: "",
        },
      ],
    ],
    [/FROM devices d JOIN racks r/, [{ id: 11, name: "SRV-FILE", type: "Server", location: "Hauptstandort" }]],
    [
      /FROM general_devices gd/,
      [{ id: 21, name: "FW-01", kind: "Firewall", location: "Serverraum", ip: "10.0.0.1" }],
    ],
    [
      /FROM access_credentials WHERE customer_id = \$1 AND kategorie = 'provider'/,
      [{ id: 31, anwendung: "Telekom Business", kundennummer: "KD-1234", portal: "https://geschaeftskunden.telekom.de" }],
    ],
  ]);
}

// Kundenstamm-Kontakte, wie sie GET /api/internal/customers/:id/contacts liefert (contactOut aus
// customers/server.js) — die Form, die fetchCentralContacts an buildEmergencyFacts zurückgibt.
function sampleCentralContacts() {
  return [
    { id: 101, name: "Erika Kontakt", role: "IT-Leitung", email: "erika@muster.test", phone: "0731 1234560", mobile: "0170 1234560", isPrimary: false, deletedAt: null },
    { id: 102, name: "M. Muster", role: "Geschäftsführung", email: "", phone: "", mobile: "0170 9999999", isPrimary: true, deletedAt: null },
    { id: 103, name: "Alt-Kontakt", role: "ehemalig", email: "", phone: "", mobile: "", isPrimary: false, deletedAt: "2026-01-01T00:00:00.000Z" },
  ];
}

test("buildEmergencyFacts: Kontakte kommen aus fetchCentralContacts (Kundenstamm) — nie mehr aus domaenen_admin", async () => {
  const facts = await buildEmergencyFacts(emergencyFactsPool(), "central-x", {
    domain: "example.test",
    fetchCentralContacts: async (centralId) => {
      assert.equal(centralId, "central-x");
      return sampleCentralContacts();
    },
  });
  // Gelöschter Kontakt (deletedAt gesetzt) fehlt; Hauptansprechpartner steht zuerst.
  assert.equal(facts.contacts.length, 2);
  assert.equal(facts.contacts[0].name, "M. Muster");
  assert.equal(facts.contacts[0].primary, true);
  assert.equal(facts.contacts[0].role, "Geschäftsführung");
  // Kein eigenes Telefon, nur Mobil -> phone fällt auf mobile zurück, phoneAlt bleibt leer.
  assert.equal(facts.contacts[0].phone, "0170 9999999");
  assert.equal(facts.contacts[0].phoneAlt, "");
  assert.equal(facts.contacts[0].key, "kst:102");
  assert.equal(facts.contacts[0].url, "https://customers.example.test/#/kunden/central-x");

  const second = facts.contacts[1];
  assert.equal(second.name, "Erika Kontakt");
  assert.equal(second.primary, false);
  // Telefon UND Mobil vorhanden -> phone bleibt das Festnetz, phoneAlt bekommt das Mobil.
  assert.equal(second.phone, "0731 1234560");
  assert.equal(second.phoneAlt, "0170 1234560");
  assert.equal(second.email, "erika@muster.test");
  assert.equal(second.key, "kst:101");

  assert.equal(facts.devices.length, 2);
  assert.match(facts.devices[0].url, /^https:\/\/doku\.example\.test\/\?customer=central-x&device=r\d+#\/geraet$/);
  assert.equal(facts.devices[1].url, "https://doku.example.test/?customer=central-x&device=g21#/geraet");
  assert.equal(facts.network.length, 1);
  assert.equal(facts.network[0].oeffentliche_ip, "203.0.113.9");
  assert.equal(facts.backup.length, 1);
  assert.match(facts.backup[0].note, /Veeam/);
  assert.equal(facts.m365.length, 1);
  assert.match(facts.m365[0].azure_connect, /muster\.onmicrosoft\.com/);
  assert.equal(facts.providers.length, 1);
  assert.equal(facts.providers[0].name, "Telekom Business");

  // Ausdrücklicher Geheimnis-Test (Auftrag): kein Passwort/Zugangsdaten-Feld, weder als Schlüssel
  // noch als Wert, taucht irgendwo in der Antwort auf.
  const json = JSON.stringify(facts).toLowerCase();
  for (const needle of ["passwort", "password", "domaenen_admin_passwort", "wlan_passwort", "benutzer", "secret", "geheim"]) {
    assert.ok(!json.includes(needle), `verbotenes Feld/Wert in buildEmergencyFacts-Antwort: ${needle}`);
  }
});

test("buildEmergencyFacts: Kundenstamm nicht erreichbar (fetchCentralContacts wirft) -> Kontakte leer, Rest der Fakten bleibt", async () => {
  const facts = await buildEmergencyFacts(emergencyFactsPool(), "central-x", {
    domain: "example.test",
    fetchCentralContacts: async () => {
      throw new Error("Kundenstamm nicht erreichbar");
    },
  });
  assert.deepEqual(facts.contacts, []);
  assert.equal(facts.devices.length, 2);
  assert.equal(facts.network.length, 1);
  assert.equal(facts.backup.length, 1);
  assert.equal(facts.m365.length, 1);
  assert.equal(facts.providers.length, 1);
});

test("buildEmergencyFacts: ohne fetchCentralContacts (Abhängigkeit fehlt) bleiben Kontakte leer, kein Wurf", async () => {
  const facts = await buildEmergencyFacts(emergencyFactsPool(), "central-x", { domain: "example.test" });
  assert.deepEqual(facts.contacts, []);
  assert.equal(facts.devices.length, 2);
});

test("buildEmergencyFacts: keine der SELECT-Abfragen liest eine Passwortspalte", async () => {
  const pool = emergencyFactsPool();
  await buildEmergencyFacts(pool, "central-x", { domain: "example.test" });
  for (const call of pool.calls) {
    assert.ok(!/passwort/i.test(call.sql), `Abfrage liest eine Passwortspalte: ${call.sql}`);
  }
});

test("buildEmergencyFacts: Standort ohne Netzwerkfelder/Backup/M365 erzeugt dort keine leeren Einträge", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM locations l LEFT JOIN network_overview/, [{ id: 3, name: "Zweigstelle" }]],
    [/FROM devices d JOIN racks r/, []],
    [/FROM general_devices gd/, []],
    [/FROM access_credentials WHERE customer_id = \$1 AND kategorie = 'provider'/, []],
  ]);
  const facts = await buildEmergencyFacts(pool, "central-x", { domain: "example.test" });
  assert.deepEqual(facts, { contacts: [], devices: [], network: [], backup: [], m365: [], providers: [] });
});

// --- Benutzer für das „Betrifft"-Feld in tickets (Übersicht-Runde, Vertrag 2.6) ---------------

test("buildUsers: unbekannte central_id liefert null (404-Fall)", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await buildUsers(pool, "central-x"), null);
});

test("buildUsers: liefert nur id, name, username, email, department — nie Passwort oder Notiz", async () => {
  // Das Pool-Double gibt absichtlich MEHR Spalten zurück, als die Abfrage verlangt (so, als wäre
  // jemand später ein `SELECT *` hineingerutscht) — herauskommen dürfen trotzdem nur die fünf.
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [
      /FROM it_users/,
      [
        { id: 1, benutzer: "mmustermann", email: "m@example.test", passwort: "enc:v1:geheim", sonstiges: "PIN 1234", geraet: "PC-01", linked_general_device_id: "3" },
        { id: 2, benutzer: "Erika Muster", email: "", passwort: "Klartext!", sonstiges: "" },
      ],
    ],
  ]);
  const { users } = await buildUsers(pool, "central-x");
  assert.equal(users.length, 2);
  for (const u of users) {
    assert.deepEqual(Object.keys(u).sort(), [...USER_FIELDS].sort());
    const json = JSON.stringify(u);
    assert.ok(!/passwort|geheim|Klartext|PIN|sonstiges|linked|geraet/i.test(json), `Geheimfeld in ${json}`);
  }
  assert.deepEqual(users[0], { id: 1, name: "mmustermann", username: "mmustermann", email: "m@example.test", department: "" });
  // Ein Name mit Leerzeichen ist kein Anmeldename — lieber leer als geraten.
  assert.equal(users[1].username, "");
  assert.equal(users[1].name, "Erika Muster");
});

test("buildUsers: die Abfrage liest keine Geheimspalten und ist auf 500 begrenzt", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM it_users/, []],
  ]);
  await buildUsers(pool, "central-x");
  const q = pool.calls.find((c) => /FROM it_users/.test(c.sql));
  assert.ok(q, "keine Abfrage auf it_users");
  const selectList = /SELECT([\s\S]*?)FROM/.exec(q.sql)[1];
  assert.ok(!/passwort|sonstiges|\*/.test(selectList), `SELECT-Liste enthält Geheimspalten: ${selectList}`);
  assert.match(q.sql, /LIMIT 500/);
  assert.deepEqual(q.params, [7]);
});

test("buildUsers: schneidet auch eine zu lange Antwort auf 500 ab", async () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, benutzer: `u${i}`, email: "" }));
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM it_users/, many],
  ]);
  const { users } = await buildUsers(pool, "central-x");
  assert.equal(users.length, 500);
});

// --- Middleware: gegen einen echten (aber leichten) HTTP-Server, kein Mock von req/res für die
// Statuscodes — ein 404 muss wirklich als HTTP-404 rausgehen, nicht nur als Rückgabewert. Braucht
// express (siehe Dateikopf) und läuft deshalb nur, wenn node_modules da ist.
// Am Root gemountet, nicht unter /api/internal/customers: der Präfix selbst wird in server.js
// gesetzt (siehe die Doku dort) und hier nicht erneut geprüft — dieser Test prüft nur, was die
// Middleware-Funktion selbst entscheidet (Secret, 404-Fälle, Antwortform).
if (!enabled) {
  test("internalCustomersRouter (übersprungen: braucht express, siehe Dateikopf)", { skip: true }, () => {});
} else {
  const express = require("express");

  async function withRouter(middleware, run) {
    const app = express();
    app.use(middleware);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const port = server.address().port;
    try {
      await run(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  function getJson(url, headers) {
    return new Promise((resolve, reject) => {
      http
        .get(url, { headers }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            let json = null;
            try {
              json = body ? JSON.parse(body) : null;
            } catch {
              json = null;
            }
            resolve({ status: res.statusCode, json });
          });
        })
        .on("error", reject);
    });
  }

  test("internalCustomersRouter: kaputte %-Folge in der ID ist 404, kein 500", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/%E0%A4%A/summary`, svcHeaders("customers"));
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: Verkabelung für Etiketten nur für labels, unbekannter Kunde 404", async () => {
    const pool = fakePool([[/FROM customers WHERE central_id/, [{ id: 7 }]]]);
    const asked = [];
    const patchData = async (_db, id) => {
      asked.push(id);
      return { racks: [{ id: 1, name: "V" }], devices: [], connections: [], outlets: [] };
    };
    await withRouter(internalCustomersRouter({ getPool: () => pool, domain: "example.test", patchData }), async (base) => {
      const res = await getJson(`${base}/central-x/cabling`, svcHeaders("labels"));
      assert.equal(res.status, 200);
      assert.deepEqual([res.json, asked], [{ racks: [{ id: 1, name: "V" }], cables: [], outlets: [], panels: [] }, [7]]);
      assert.equal((await getJson(`${base}/central-x/cabling`, svcHeaders("tickets"))).status, 404);
    });
    await withRouter(internalCustomersRouter({ getPool: () => fakePool([[/FROM customers/, []]]), domain: "example.test", patchData }), async (base) => {
      assert.equal((await getJson(`${base}/unbekannt/cabling`, svcHeaders("labels"))).status, 404);
    });
  });

  test("internalCustomersRouter: ohne Secret in der Umgebung antwortet jede Route 404", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`);
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: falsches X-Internal-Auth antwortet 404, nicht 403", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`, { "X-Internal-Auth": "falsch" });
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: richtiges Secret, aber unbekannte central_id -> 404", async () => {
    const pool = fakePool([[/FROM customers/, []]]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/unbekannt/summary`, svcHeaders("customers"));
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: richtiges Secret und bekannte central_id -> 200 mit Kacheln", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM general_devices/, [{ n: 3 }]],
      [/FROM locations/, [{ n: 1 }]],
      [/FROM rmm_alerts/, [{ n: 0 }]],
      [/FROM documents/, [{ n: 0 }]],
      // Offline-Agenten (seit der Console-Runde Teil der Zusammenfassung) — fehlte, der Test lief 500.
      [/FROM rmm_agents/, []],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`, svcHeaders("customers"));
      assert.equal(res.status, 200);
      assert.equal(res.json.items.length, 5);
    });
  });

  test("internalCustomersRouter: /devices mit bekannter central_id -> 200 mit devices-Liste", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM devices d/, []],
      [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro" }]],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/devices`, svcHeaders("customers"));
      assert.equal(res.status, 200);
      assert.equal(res.json.devices.length, 1);
    });
  });

  test("internalCustomersRouter: /users mit bekannter central_id -> 200, nur die fünf Felder", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM it_users/, [{ id: 1, benutzer: "mmustermann", email: "m@example.test", passwort: "geheim" }]],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/users`, svcHeaders("tickets"));
      assert.equal(res.status, 200);
      assert.equal(res.json.users.length, 1);
      assert.deepEqual(Object.keys(res.json.users[0]).sort(), [...USER_FIELDS].sort());
      assert.ok(!JSON.stringify(res.json).includes("geheim"));
    });
  });

  test("internalCustomersRouter: /users mit unbekannter central_id -> 404, falsches Secret -> 404", async () => {
    const pool = fakePool([[/FROM customers/, []]]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      assert.equal((await getJson(`${base}/unbekannt/users`, svcHeaders("tickets"))).status, 404);
      assert.equal((await getJson(`${base}/central-x/users`, { "X-Internal-Auth": "falsch" })).status, 404);
    });
  });

  test("internalCustomersRouter: /emergency-facts mit bekannter central_id -> 200, nie Passwörter", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM locations l LEFT JOIN network_overview/, [{ id: 3, name: "Hauptstandort" }]],
      [/FROM devices d JOIN racks r/, []],
      [/FROM general_devices gd/, [{ id: 21, name: "FW-01", kind: "Firewall", ip: "10.0.0.1" }]],
      [/FROM access_credentials WHERE customer_id = \$1 AND kategorie = 'provider'/, []],
    ]);
    const middleware = internalCustomersRouter({
      getPool: () => pool,
      secret: "richtig",
      domain: "example.test",
      fetchCentralContacts: async () => [{ id: 5, name: "M. Muster", role: "IT-Leitung", phone: "0731 123", mobile: "", email: "", isPrimary: true, deletedAt: null }],
    });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/emergency-facts`, svcHeaders("emergency"));
      assert.equal(res.status, 200);
      assert.equal(res.json.devices.length, 1);
      assert.equal(res.json.contacts[0].name, "M. Muster");
      assert.equal(res.json.contacts[0].key, "kst:5");
      assert.ok(!JSON.stringify(res.json).toLowerCase().includes("passwort"));
    });
  });

  test("internalCustomersRouter: /emergency-facts ohne fetchCentralContacts (Kundenstamm-Abgleich aus) -> 200, Kontakte leer statt 500", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM locations l LEFT JOIN network_overview/, [{ id: 3, name: "Hauptstandort" }]],
      [/FROM devices d JOIN racks r/, []],
      [/FROM general_devices gd/, [{ id: 21, name: "FW-01", kind: "Firewall", ip: "10.0.0.1" }]],
      [/FROM access_credentials WHERE customer_id = \$1 AND kategorie = 'provider'/, []],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/emergency-facts`, svcHeaders("emergency"));
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.contacts, []);
      assert.equal(res.json.devices.length, 1);
    });
  });

  test("internalCustomersRouter: /emergency-facts mit unbekannter central_id -> 404, falsches Secret -> 404", async () => {
    const pool = fakePool([[/FROM customers/, []]]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      assert.equal((await getJson(`${base}/unbekannt/emergency-facts`, svcHeaders("emergency"))).status, 404);
      assert.equal((await getJson(`${base}/central-x/emergency-facts`, { "X-Internal-Auth": "falsch" })).status, 404);
    });
  });

  test("internalCustomersRouter: unbekannter Pfad unter dem Präfix geht per next() weiter (404 der Test-App, nicht 404 der Middleware)", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/unbekannt`, svcHeaders("customers"));
      // Kein next()-Handler in dieser Mini-Test-App -> Express' eigenes "Cannot GET" — der Punkt
      // ist nur: die Middleware selbst antwortet hier NICHT mit ihrem eigenen 404 (das täte sie
      // nur für /summary, /devices und /users), sie lässt die Anfrage durch.
      assert.equal(res.status, 404);
    });
  });
}

// Durchklick-Rest 2026-09-30 (w0d, F2): die Kachel „Offene Alarme“ führt zu Kunde › RMM › Alarme (#/alarme),
// nicht mehr in die Geräteliste „Mit Agent“.
test("buildSummary: Kachel „Offene Alarme“ zeigt auf die Alarme des Kunden", async () => {
  const pool = fakePool([
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 12 }]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 5 }]],
  ]);
  const summary = await buildSummary(pool, "central-x", {
    domain: "example.test",
    expiringAssets: async () => [],
    expiringLicenses: async () => [],
  });
  const alarm = summary.items.find((i) => i.label === "Offene Alarme");
  assert.equal(alarm.url, "https://doku.example.test/?customer=central-x#/alarme");
});

// Kachel „Gesundheitsscore" (Paket D1): Wert mit Wort, Stufe als Schwere, Link in die Kundenakte,
// dazu das strukturierte Feld `health`. Fehlt der Wert oder scheitert er, fehlt nur diese Kachel.
test("buildSummary: Gesundheitsscore als Kachel nach der RMM-Abdeckung und als Feld health", async () => {
  const seen = [];
  const summary = await buildSummary(summaryPool(), "c-1", {
    domain: "example.test",
    rmmCoverage: async () => ({ withAgent: 4, total: 4, exempt: 0, orphaned: 0 }),
    healthScore: async (id, url) => {
      seen.push([id, url]);
      return {
        health: { score: 58, level: "kritisch", word: "kritisch", sign: "✕", devices: 4, critical: 2, trend: { dir: "down", sign: "▼", word: "schlechter", delta: -9 } },
        item: { kind: "count", label: "Gesundheitsscore", value: "58 · kritisch", url, severity: "critical", meta: { score: 58, critical: 2, trend: "▼ schlechter" } },
      };
    },
  });
  assert.deepEqual(seen, [[7, "https://doku.example.test/?customer=c-1#/kunde"]], "lokale id, Link in die Kundenakte mit zentraler ID");
  const tile = summary.items.find((i) => i.label === "Gesundheitsscore");
  assert.equal(tile.value, "58 · kritisch");
  assert.equal(tile.severity, "critical");
  assert.equal(summary.items.indexOf(tile), summary.items.findIndex((i) => i.label === "RMM-Abdeckung") + 1);
  assert.equal(summary.health.score, 58);
  assert.equal(summary.health.trend.word, "schlechter");
});

test("buildSummary: ohne Gesundheitswert oder bei Fehler keine Kachel, health null", async () => {
  const none = await buildSummary(summaryPool(), "c-1", { domain: "example.test", healthScore: async () => null });
  assert.ok(!none.items.some((i) => i.label === "Gesundheitsscore"));
  assert.equal(none.health, null);
  const broken = await buildSummary(summaryPool(), "c-1", { domain: "example.test", healthScore: async () => { throw new Error("kaputt"); } });
  assert.equal(broken.items.length, 5);
  assert.equal(broken.health, null);
  const without = await buildSummary(summaryPool(), "c-1", { domain: "example.test" });
  assert.equal(without.health, null);
});

// Kachel „Grundschutz" (Paket G2): Prozentwert, hohe Abweichungen als Schwere, Link in Kunde › RMM ›
// Grundschutz, dazu das Feld `grundschutz`. Ohne Vorgabe oder bei Fehler fehlt nur diese Kachel.
test("buildSummary: Grundschutz als Kachel nach dem Gesundheitsscore und als Feld grundschutz", async () => {
  const seen = [];
  const summary = await buildSummary(summaryPool(), "c-1", {
    domain: "example.test",
    healthScore: async (id, url) => ({ health: { score: 90 }, item: { kind: "count", label: "Gesundheitsscore", value: "90 · gut", url } }),
    grundschutz: async (id, url) => {
      seen.push([id, url]);
      return {
        grundschutz: { percent: 87, ok: 20, deviation: 3, unknown: 9, high: 2, devices: 4 },
        item: { kind: "count", label: "Grundschutz", value: "87 % · 2 Abweichungen hoch", url, severity: "warning", meta: { percent: 87, high: 2 } },
      };
    },
  });
  assert.deepEqual(seen, [[7, "https://doku.example.test/?customer=c-1#/grundschutz"]]);
  const tile = summary.items.find((i) => i.label === "Grundschutz");
  assert.equal(tile.value, "87 % · 2 Abweichungen hoch");
  assert.equal(tile.severity, "warning");
  assert.equal(summary.items.indexOf(tile), summary.items.findIndex((i) => i.label === "Gesundheitsscore") + 1);
  assert.equal(summary.grundschutz.percent, 87);
  const none = await buildSummary(summaryPool(), "c-1", { domain: "example.test", grundschutz: async () => null });
  assert.equal(none.grundschutz, null);
  const broken = await buildSummary(summaryPool(), "c-1", { domain: "example.test", grundschutz: async () => { throw new Error("kaputt"); } });
  assert.ok(!broken.items.some((i) => i.label === "Grundschutz"));
});
