require("@emha/stack-core/service-auth-testkit").install("go"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { berlinParts, isoWeek, inSendWindow, buildDigest, createDigestJob, WINDOW_DAYS, EVENT } = require("../../lib/link-digest");

// Montag 2026-09-28, 06:30 Europe/Berlin (CEST, UTC+2) -> 04:30 UTC.
const MONDAY_IN_WINDOW = Date.parse("2026-09-28T04:30:00Z");
const MONDAY_BEFORE_WINDOW = Date.parse("2026-09-28T03:00:00Z"); // 05:00 Berlin
const TUESDAY = Date.parse("2026-09-29T06:30:00Z");

test("berlinParts liest Kalenderfelder in Europe/Berlin, nicht UTC", () => {
  const p = berlinParts(MONDAY_IN_WINDOW);
  assert.equal(p.weekday, "Mon");
  assert.equal(p.hour, 6);
  assert.equal(p.year, 2026);
  assert.equal(p.month, 9);
  assert.equal(p.day, 28);
});

test("isoWeek liefert eine stabile Kennung je Kalenderwoche", () => {
  assert.equal(isoWeek(MONDAY_IN_WINDOW), isoWeek(MONDAY_BEFORE_WINDOW));
  assert.notEqual(isoWeek(MONDAY_IN_WINDOW), isoWeek(TUESDAY - 7 * 86400000));
});

test("inSendWindow: nur Montag 06:00-07:59 Europe/Berlin", () => {
  assert.equal(inSendWindow(MONDAY_IN_WINDOW), true);
  assert.equal(inSendWindow(MONDAY_BEFORE_WINDOW), false);
  assert.equal(inSendWindow(TUESDAY), false);
});

test("buildDigest: keine opt-in Links -> null, keine Mail", () => {
  assert.equal(buildDigest([], { baseUrl: "https://go.example.test" }), null);
  assert.equal(buildDigest(null, {}), null);
});

test("buildDigest: fasst Klicks, Laender und Geraete je Link zusammen, auch bei 0 Klicks", () => {
  const items = [
    {
      link: { id: 1, short_code: "abc123", title: "Kampagne A", target_url: "https://example.test/a", customer_name: "Muster GmbH" },
      clicks: 12, unique: 9,
      countries: [{ label: "DE", n: 10 }, { label: "AT", n: 2 }],
      devices: [{ label: "Mobile", n: 8 }, { label: "Desktop", n: 4 }],
    },
    { link: { id: 2, short_code: "leer1", title: null, target_url: "https://example.test/b", customer_name: null }, clicks: 0, unique: 0, countries: [], devices: [] },
  ];
  const d = buildDigest(items, { baseUrl: "https://go.example.test", brandName: "emha", now: MONDAY_IN_WINDOW });
  assert.equal(d.total, 2);
  assert.equal(d.clicks, 12);
  assert.match(d.subject, /2 Links, 12 Klicks/);
  assert.match(d.text, /abc123 „Kampagne A“ \(Muster GmbH\): 12 Klicks, 9 eindeutig/);
  assert.match(d.text, /Länder: DE \(10\), AT \(2\)/);
  assert.match(d.text, /Geräte: Mobile \(8\), Desktop \(4\)/);
  assert.match(d.text, /leer1: 0 Klicks/, "auch Links ohne Klicks stehen drin");
  assert.match(d.text, /Ansehen: https:\/\/go\.example\.test\/app\/#\/link\/1/);
  assert.match(d.text, /emha/);
});

test("createDigestJob: ohne Dienst-Schlüssel ist runOnce/start ein No-Op", () => require("@emha/stack-core/service-auth-testkit").without("go", async () => {
  {
    const job = createDigestJob({ pool: { query: async () => ({ rows: [] }) }, notify: async () => ({ ok: true }), baseUrl: "https://go.example.test", log: { error() {} } });
    assert.deepEqual(await job.runOnce({ now: MONDAY_IN_WINDOW, force: true }), { skipped: "kein-secret" });
    assert.equal(job.start(), null);
  }
}));

test("createDigestJob: ausserhalb des Sendefensters ohne force -> uebersprungen, notify nie gerufen", async () => {
  const before = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").install("go");
  let notifyCalls = 0;
  try {
    const job = createDigestJob({ pool: { query: async () => ({ rows: [] }) }, notify: async () => { notifyCalls++; return { ok: true }; }, baseUrl: null, log: { error() {} } });
    const r = await job.runOnce({ now: TUESDAY });
    assert.equal(r.skipped, "ausserhalb-fenster");
    assert.equal(notifyCalls, 0);
  } finally {
    if (before === undefined) require("@emha/stack-core/service-auth-testkit").uninstall("go");
    else require("@emha/stack-core/service-auth-testkit").install("go");
  }
});

test("createDigestJob: im Fenster mit Daten wird genau einmal je Woche gesendet (Merker), danach uebersprungen", async () => {
  const before = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").install("go");
  const payloads = [];
  try {
    let call = 0;
    const pool = {
      query: async (sql) => {
        call++;
        if (/FROM links/.test(sql)) return { rows: [{ id: 1, short_code: "abc123", title: null, target_url: "https://example.test", customer_name: null }] };
        if (/COUNT\(\*\)::int AS n, COUNT\(DISTINCT/.test(sql)) return { rows: [{ n: 3, unique_n: 2 }] };
        return { rows: [] }; // Länder-/Geräte-Aufschlüsselung
      },
    };
    const job = createDigestJob({ pool, notify: async (p) => { payloads.push(p); return { ok: true }; }, baseUrl: "https://go.example.test", brandName: "emha", log: { error() {} } });
    const r1 = await job.runOnce({ now: MONDAY_IN_WINDOW });
    assert.equal(r1.sent, true);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].app, "go");
    assert.equal(payloads[0].event, EVENT);
    assert.deepEqual(payloads[0].recipients, { groups: ["tool-go"] });
    assert.match(payloads[0].dedupeKey, new RegExp(`^${EVENT}:`));
    const r2 = await job.runOnce({ now: MONDAY_IN_WINDOW + 60000 });
    assert.equal(r2.skipped, "schon-gesendet");
    assert.equal(payloads.length, 1, "kein zweiter Versand in derselben Kalenderwoche");
  } finally {
    if (before === undefined) require("@emha/stack-core/service-auth-testkit").uninstall("go");
    else require("@emha/stack-core/service-auth-testkit").install("go");
  }
});
