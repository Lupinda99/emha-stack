// Wöchentlicher Fristen-Digest (doku.deadlines_weekly): Zeitfenster, Empfänger, Inhalt ohne
// Geheimnisse, einmal je Woche. Ohne Datenbank — die drei Abfragen werden als Attrappen gereicht.
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const D = require("./deadline-digest");

// Montag, 28.09.2026, 06:30 Berlin (MESZ = UTC+2) → 04:30 UTC.
const MONDAY_0630 = Date.UTC(2026, 8, 28, 4, 30);
const MONDAY_0900 = Date.UTC(2026, 8, 28, 7, 0);
const SUNDAY_0630 = Date.UTC(2026, 8, 27, 4, 30);

function deps() {
  return {
    expiringAssets: async ({ days }) => {
      assert.equal(days, 30);
      return [
        { kind: "asset", customerId: 2, customer: "Bäckerei Muster", typeName: "Firewall", title: "FW-01", field: "Wartungsvertrag bis", date: "2026-10-05" },
      ];
    },
    expiringLicenses: async (days) => {
      assert.equal(days, 30);
      return [
        { id: 1, produkt: "Microsoft 365 Business", lizenz: "GEHEIM-LIZENZSCHLUESSEL-123", ablaufdatum: "2026-10-01", customer_id: 1, customer_name: "Architekturbüro Beispiel" },
        { id: 2, produkt: "Veeam", lizenz: "XYZ", ablaufdatum: "2026-09-20", customer_id: 1, customer_name: "Architekturbüro Beispiel" },
      ];
    },
    expiringCredentials: async () => [
      { id: 7, anwendung: "Domänen-Admin", rotation_interval_days: 90, customer_id: 1, customer_name: "Architekturbüro Beispiel", rotate_date: "2026-10-10" },
      { id: 8, anwendung: "WLAN-Router", rotation_interval_days: 180, customer_id: 1, customer_name: "Architekturbüro Beispiel", rotate_date: "2026-10-20" },
    ],
  };
}

let secret;
beforeEach(() => {
  secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").install("doku");
});
afterEach(() => {
  if (secret === undefined) require("@emha/stack-core/service-auth-testkit").uninstall("doku");
  else require("@emha/stack-core/service-auth-testkit").install("doku");
});

function job(calls, reply = { ok: true, sent: 2, skipped: [] }) {
  return D.createDigestJob({
    collectDeps: deps(),
    notify: async (payload) => { calls.push(payload); return typeof reply === "function" ? reply() : reply; },
    baseUrl: "https://doku.example",
    brandName: "Beispiel IT",
    log: { error: () => {} },
  });
}

test("Zeitfenster: nur Montag 06:00–07:59 Berlin", () => {
  assert.equal(D.inSendWindow(MONDAY_0630), true);
  assert.equal(D.inSendWindow(MONDAY_0900), false);
  assert.equal(D.inSendWindow(SUNDAY_0630), false);
  // Winterzeit (UTC+1): Montag, 07.12.2026, 06:10 Berlin = 05:10 UTC.
  assert.equal(D.inSendWindow(Date.UTC(2026, 11, 7, 5, 10)), true);
  assert.equal(D.isoWeek(MONDAY_0630), "2026-W40");
});

test("Montag früh: ein notify an tool-doku, Ereignis doku.deadlines_weekly, dedupeKey je Woche", async () => {
  const calls = [];
  const j = job(calls);
  const r = await j.runOnce({ now: MONDAY_0630 });
  assert.equal(r.sent, true);
  assert.equal(calls.length, 1);
  const p = calls[0];
  assert.equal(p.app, "doku");
  assert.equal(p.event, "doku.deadlines_weekly");
  assert.deepEqual(p.recipients, { groups: ["tool-doku"] });
  assert.equal(p.actor, undefined);
  assert.equal(p.dedupeKey, "doku.deadlines_weekly:2026-W40");
  assert.equal(p.url, "https://doku.example/#/ablauf?tage=30");
  assert.match(p.subject, /^Fristen-Übersicht KW 40: 5 Fristen \(1 überfällig\)$/);

  // Zweiter Takt in derselben Woche: nichts.
  const again = await j.runOnce({ now: MONDAY_0630 + 10 * 60000 });
  assert.equal(again.skipped, "schon-gesendet");
  assert.equal(calls.length, 1);
});

test("Inhalt: je Kunde, mit Links, ohne Geheimnisse (keine Lizenzschlüssel, keine Anwendung von Zugangsdaten)", async () => {
  const calls = [];
  await job(calls).runOnce({ now: MONDAY_0630 });
  const text = calls[0].text;
  assert.match(text, /Architekturbüro Beispiel/);
  assert.match(text, /Bäckerei Muster/);
  assert.ok(text.indexOf("Architekturbüro") < text.indexOf("Bäckerei"), "Kunden alphabetisch");
  assert.match(text, /Lizenz „Veeam“ — 20\.09\.2026 \(seit 8 Tagen überfällig\)/);
  assert.match(text, /Lizenz „Microsoft 365 Business“ — 01\.10\.2026 \(in 3 Tagen\)/);
  assert.match(text, /Firewall „FW-01“: Wartungsvertrag bis — 05\.10\.2026 \(in 7 Tagen\)/);
  assert.match(text, /Zugänge: 2 Erneuerungen fällig, früheste 10\.10\.2026 \(in 12 Tagen\)/);
  assert.match(text, /Ansehen: https:\/\/doku\.example\/#\/ablauf\?tage=30&kunde=1/);
  assert.match(text, /Alle Fristen: https:\/\/doku\.example\/#\/ablauf\?tage=30/);
  for (const secretText of ["GEHEIM-LIZENZSCHLUESSEL-123", "XYZ", "Domänen-Admin", "WLAN-Router"]) {
    assert.ok(!text.includes(secretText), `„${secretText}“ steht nicht in der Mail`);
    assert.ok(!calls[0].subject.includes(secretText));
  }
});

test("Außerhalb des Fensters und ohne Secret: nichts", async () => {
  const calls = [];
  assert.equal((await job(calls).runOnce({ now: SUNDAY_0630 })).skipped, "ausserhalb-fenster");
  require("@emha/stack-core/service-auth-testkit").uninstall("doku");
  assert.equal((await job(calls).runOnce({ now: MONDAY_0630 })).skipped, "kein-secret");
  assert.equal(calls.length, 0);
});

test("Keine Fristen: keine Mail; settings nicht erreichbar: nächster Takt versucht es erneut", async () => {
  const calls = [];
  const empty = D.createDigestJob({
    collectDeps: { expiringAssets: async () => [], expiringLicenses: async () => [], expiringCredentials: async () => [] },
    notify: async (p) => { calls.push(p); return { ok: true }; },
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  assert.equal((await empty.runOnce({ now: MONDAY_0630 })).skipped, "keine-fristen");
  assert.equal(calls.length, 0);

  let fail = true;
  const flaky = job(calls, () => (fail ? { ok: false, reason: "nicht-erreichbar" } : { ok: true, sent: 1, skipped: [] }));
  assert.equal((await flaky.runOnce({ now: MONDAY_0630 })).sent, false);
  fail = false;
  assert.equal((await flaky.runOnce({ now: MONDAY_0630 + 10 * 60000 })).sent, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].dedupeKey, calls[1].dedupeKey);
});

test("Fristen jenseits von 30 Tagen fallen heraus", async () => {
  const items = await D.collect({
    expiringAssets: async () => [],
    expiringLicenses: async () => [{ produkt: "Fern", ablaufdatum: "2026-12-31", customer_id: 1, customer_name: "A" }],
    expiringCredentials: async () => [],
    now: MONDAY_0630,
  });
  assert.equal(items.length, 0);
});

// --- Garantie (Paket P17 fristen) -------------------------------------------------------------

test("Garantie erscheint im Digest mit Gerätename und Datum, nie mit Seriennummer", async () => {
  const calls = [];
  const d = deps();
  d.expiringWarranties = async (days) => {
    assert.equal(days, 30);
    return [{ id: 5, name: "Notebook Vertrieb 3", serial: "SN-GEHEIM-1", customer_id: 2, customer_name: "Bäckerei Muster", warranty_until: "2026-10-16" }];
  };
  const j = D.createDigestJob({
    collectDeps: d,
    notify: async (payload) => { calls.push(payload); return { ok: true, sent: 1, skipped: [] }; },
    baseUrl: "https://doku.example", brandName: "Beispiel IT", log: { error: () => {} },
  });
  await j.runOnce({ now: MONDAY_0630 });
  const text = calls[0].text;
  assert.match(text, /Garantie „Notebook Vertrieb 3“ — 16\.10\.2026 \(in 18 Tagen\)/);
  assert.ok(!text.includes("SN-GEHEIM-1"));
});

test("Ohne Garantie-Quelle bleibt der Digest unverändert (Abhängigkeit ist optional)", async () => {
  const items = await D.collect({ ...deps(), now: MONDAY_0630 });
  assert.ok(!items.some((i) => i.kind === "warranty"));
});

test("Garantie jenseits von 30 Tagen fällt aus dem Digest", async () => {
  const items = await D.collect({
    ...deps(),
    expiringWarranties: async () => [{ id: 5, name: "NB", customer_id: 2, customer_name: "K", warranty_until: "2027-03-01" }],
    now: MONDAY_0630,
  });
  assert.ok(!items.some((i) => i.kind === "warranty"));
});

// --- Schrankprüfung vor Ort (2026-12-25) -----------------------------------------------------

test("Schrankprüfung erscheint im Digest mit Schrankname und Datum; überfällig bleibt in der Liste, jenseits von 30 Tagen nicht", async () => {
  const calls = [];
  const d = deps();
  d.expiringRackChecks = async (days) => {
    assert.equal(days, 30);
    return [
      { id: 4, name: "Verteiler EG", customer_id: 2, customer_name: "Bäckerei Muster", due: "2026-10-16" },
      { id: 5, name: "Verteiler alt", customer_id: 2, customer_name: "Bäckerei Muster", due: "2026-03-01" },
      { id: 6, name: "Verteiler fern", customer_id: 2, customer_name: "Bäckerei Muster", due: "2027-03-01" },
    ];
  };
  const j = D.createDigestJob({
    collectDeps: d,
    notify: async (payload) => { calls.push(payload); return { ok: true, sent: 1, skipped: [] }; },
    baseUrl: "https://doku.example", brandName: "Beispiel IT", log: { error: () => {} },
  });
  await j.runOnce({ now: MONDAY_0630 });
  const text = calls[0].text;
  assert.match(text, /Schrankprüfung „Verteiler EG“ — 16\.10\.2026 \(in 18 Tagen\)/);
  assert.match(text, /Schrankprüfung „Verteiler alt“ — 01\.03\.2026 \(seit \d+ Tagen überfällig\)/, "keine Untergrenze wie bei der Garantie");
  assert.ok(!text.includes("Verteiler fern"));
});

test("Ohne Quelle für Schrankprüfungen bleibt der Digest unverändert (Abhängigkeit ist optional)", async () => {
  const items = await D.collect({ ...deps(), now: MONDAY_0630 });
  assert.ok(!items.some((i) => i.kind === "rackcheck"));
});
