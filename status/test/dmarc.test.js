"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const test = require("node:test");
const assert = require("node:assert/strict");

const { checkDmarc } = require("../lib/checkers/dmarc");
const { validateKindConfig, pickKnownConfigKeys } = require("../lib/kinds");

const summary = (over = {}) => ({
  days: 7, reports: 3, total: 100, failed: 5, passed: 95, failPercent: 5, dkimFail: 5, spfFail: 7,
  reporters: ["google.com"], lastReportAt: 1790207999000, policy: { p: "none" },
  topFailing: [{ ip: "198.51.100.7", count: 5, dkim: "fail", spf: "fail", disposition: "none" }], ...over,
});

test("checkDmarc: über der Grenze → Warnung, nie Ausfall", async () => {
  const r = await checkDmarc("musterbau.example", { dmarcMaxFailPercent: 2 }, { summarize: async () => summary() });
  assert.equal(r.up, true);
  assert.equal(r.meta.warn, true);
  assert.match(r.detail, /5 % durchgefallen \(5 von 100 Mails\).*198\.51\.100\.7/);
});

test("checkDmarc: unter der Grenze und ohne Berichte", async () => {
  const ok = await checkDmarc("musterbau.example", { dmarcMaxFailPercent: 10 }, { summarize: async () => summary() });
  assert.equal(ok.meta.warn, false);
  assert.match(ok.detail, /95 von 100 Mails bestanden/);
  const none = await checkDmarc("musterbau.example", {}, { summarize: async () => summary({ reports: 0, total: 0 }) });
  assert.equal(none.up, true);
  assert.equal(none.meta.warn, false);
  assert.match(none.detail, /Keine DMARC-Berichte/);
});

test("checkDmarc: ungültige Domain", async () => {
  const r = await checkDmarc("kein domain", {}, { summarize: async () => summary() });
  assert.equal(r.up, false);
});

test("kinds: dmarc-Konfiguration wird geprüft und gefiltert", () => {
  assert.equal(validateKindConfig("dmarc", { dmarcWindowDays: 7, dmarcMaxFailPercent: 2.5 }), null);
  assert.ok(validateKindConfig("dmarc", { dmarcWindowDays: 0 }));
  assert.ok(validateKindConfig("dmarc", { dmarcMaxFailPercent: 101 }));
  assert.deepEqual(pickKnownConfigKeys("dmarc", { dmarcWindowDays: 3, foo: 1 }), { dmarcWindowDays: 3 });
});

test("dmarc-Ablage und Auswertung (nur mit better-sqlite3)", async (t) => {
  let Database;
  try {
    Database = require("better-sqlite3");
  } catch {
    t.skip("better-sqlite3 nicht verfügbar");
    return;
  }
  const D = require("../lib/dmarc");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
  D.ensureSchema(db);
  const now = Date.now();
  const report = {
    id: 1, org: "google.com", reportId: "r1", domain: "musterbau.example", begin: now - 86400000, end: now - 1000,
    policy: { p: "none" },
    records: [
      { ip: "203.0.113.5", count: 12, dkim: "pass", spf: "pass", disposition: "none" },
      { ip: "198.51.100.7", count: 3, dkim: "fail", spf: "fail", disposition: "none" },
      { ip: "192.0.2.9", count: 5, dkim: "fail", spf: "pass", disposition: "none" },
    ],
  };
  assert.equal(D.storeReport(db, report), 1);
  assert.equal(D.storeReport(db, report), 0);
  const s = D.summarize(db, "MUSTERBAU.example", { days: 7, now });
  assert.equal(s.total, 20);
  assert.equal(s.failed, 3);
  assert.equal(s.failPercent, 15);
  assert.equal(s.dkimFail, 8);
  assert.deepEqual(s.topFailing.map((x) => x.ip), ["198.51.100.7"]);

  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const after = Number(new URL(url).searchParams.get("after"));
    const reports = after < 5 ? [{ ...report, id: 5, reportId: "r2" }] : [];
    return { ok: true, json: async () => ({ reports }) };
  };
  const r = await D.pullOnce(db, { fetchImpl, secret: "x", settingsUrl: "http://settings:3000" });
  assert.equal(r.added, 1);
  assert.equal(r.cursor, 5);
  assert.match(calls[0], /after=0/);
  const again = await D.pullOnce(db, { fetchImpl, secret: "x", settingsUrl: "http://settings:3000" });
  assert.equal(again.added, 0);
});
