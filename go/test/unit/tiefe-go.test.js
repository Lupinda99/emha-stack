// Tiefe-Paket lookup-go-tiefe: G-5 Berichte je Kampagne/Kunde, G-6 Link-Gesundheit.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const health = require("../../lib/link-health");
const { buildScope, buildReport, reportCsv, rangeLabel } = require("../../lib/reports");
const { buildAttention } = require("../../routes/internal");
const { RULES, PERMS } = require("../../lib/permissions");

// --- G-6 -----------------------------------------------------------------------------------------

function fakeRequest(map) {
  const calls = [];
  const impl = async (url, method) => {
    calls.push({ url, method });
    const r = map[`${method} ${url}`] || map[url];
    if (r instanceof Error) throw r;
    if (!r) throw Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" });
    return { status: r.status, location: r.location || null };
  };
  return { impl, calls };
}
const publicResolve = async () => ["93.184.216.34"];

// Mock-Hostnamen unten: `.mockhost` statt `.example` (Design-Runde 2, Paket d2-klein) — seit
// isTestDomain() in link-health.js wird `.example`/`.test`/`.invalid`/`example.com` gar nicht mehr
// angefragt ("nicht_pruefbar"), das würde diese Tests hier (die genau die Anfrage-Attrappen prüfen
// wollen) am eigentlichen Prüfpfad vorbeilaufen lassen. `.mockhost` ist keine reservierte Domain.
test("G-6 checkUrl: ok, Weiterleitung selbst verfolgt, HEAD→GET bei 405", async () => {
  const f = fakeRequest({
    "HEAD https://a.mockhost/x": { status: 301, location: "/y" },
    "HEAD https://a.mockhost/y": { status: 405 },
    "GET https://a.mockhost/y": { status: 200 },
  });
  const r = await health.checkUrl("https://a.mockhost/x", { request: f.impl, resolve: publicResolve });
  assert.deepEqual([r.status, r.code], ["ok", 200]);
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url}`), ["HEAD https://a.mockhost/x", "HEAD https://a.mockhost/y", "GET https://a.mockhost/y"]);
});

test("G-6 checkUrl: 404/5xx kaputt, 403 eingeschränkt, DNS/TLS/Timeout als Wort", async () => {
  const check = (status) => health.checkUrl("https://a.mockhost/", { request: fakeRequest({ "https://a.mockhost/": { status } }).impl, resolve: publicResolve });
  assert.equal((await check(404)).status, "kaputt");
  assert.match((await check(404)).detail, /nicht gefunden/);
  assert.equal((await check(503)).status, "kaputt");
  assert.equal((await check(403)).status, "eingeschränkt");
  const dnsFail = await health.checkUrl("https://gibt-es-nicht.mockhost/", { resolve: async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); } });
  assert.deepEqual([dnsFail.status, dnsFail.detail], ["kaputt", "Domain nicht auflösbar"]);
  const tls = await health.checkUrl("https://a.mockhost/", { request: fakeRequest({ "https://a.mockhost/": Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }) }).impl, resolve: publicResolve });
  assert.equal(tls.detail, "TLS-Fehler (Zertifikat)");
  const slow = await health.checkUrl("https://a.mockhost/", { request: fakeRequest({ "https://a.mockhost/": Object.assign(new Error("t"), { name: "TimeoutError" }) }).impl, resolve: publicResolve });
  assert.equal(slow.detail, "Zeitüberschreitung");
});

test("G-6 isPrivateIp: auch Benchmark, IETF, NAT64, 6to4, Teredo, IPv4-gemappt/-kompatibel", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "198.19.255.254", "192.0.0.8", "224.0.0.1",
    "::1", "::", "fd00::1", "fe80::1", "ff02::1", "::ffff:10.0.0.1", "::ffff:a00:1", "::ffff:8.8.8.8", "::10.0.0.1", "64:ff9b::a00:1", "64:ff9b::8.8.8.8", "2002:a00:1::1", "2001:0:4136:e378::1"]) {
    assert.equal(health.isPrivateIp(ip), true, ip);
  }
  for (const ip of ["93.184.216.34", "8.8.8.8", "198.20.0.1", "2606:4700::1111", "2a00:1450:4001::1"]) assert.equal(health.isPrivateIp(ip), false, ip);
});

test("G-6 checkUrl: interne Ziele (auch über Weiterleitung) werden nie angefragt", async () => {
  const direct = fakeRequest({});
  const r1 = await health.checkUrl("http://postgresql:5432/", { request: direct.impl, resolve: async () => ["172.18.0.4"] });
  assert.equal(r1.status, "übersprungen");
  assert.equal(direct.calls.length, 0);
  const redirect = fakeRequest({ "https://a.mockhost/": { status: 302, location: "http://intern.local/" } });
  const r2 = await health.checkUrl("https://a.mockhost/", {
    request: redirect.impl,
    resolve: async (h) => (h === "intern.local" ? ["10.0.0.9"] : ["93.184.216.34"]),
  });
  assert.equal(r2.status, "übersprungen");
  assert.equal(redirect.calls.length, 1, "die interne Station wird nicht angefragt");
});

test("G-6 DNS-Rebinding: Vorprüfung öffentlich, beim Verbindungsaufbau intern → keine Verbindung", async () => {
  // Attrappe: erste Auflösung (Vorprüfung) öffentlich, jede weitere (lookup des Sockets) intern.
  let calls = 0;
  const rebinding = async () => (++calls === 1 ? ["93.184.216.34"] : ["127.0.0.1"]);
  const r = await health.checkUrl("http://rebind.mockhost:9/", { resolve: rebinding, timeoutMs: 2000 });
  assert.equal(r.status, "übersprungen");
  assert.equal(calls, 2, "der Socket hat selbst noch einmal aufgelöst");
  // Die Sperre selbst: lookup liefert einen Fehler, keine Adresse — auch für { all: true }.
  const lookup = health.createGuardedLookup(async () => ["::ffff:127.0.0.1"]);
  const err = await new Promise((res) => lookup("x.mockhost", { all: true }, (e) => res(e)));
  assert.equal(err.code, "EPRIVATETARGET");
  const ok = await new Promise((res) => health.createGuardedLookup(publicResolve)("x.mockhost", {}, (e, addr, fam) => res([e, addr, fam])));
  assert.deepEqual(ok, [null, "93.184.216.34", 4]);
});

test("G-6 runPass: nacheinander, speichert je Link, zählt kaputte; SQL setzt broken_since nur bei kaputt", async () => {
  const queries = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM links/.test(sql)) return { rows: [{ id: 1, target_url: "https://ok.example" }, { id: 2, target_url: "https://weg.example" }] };
      return { rows: [] };
    },
  };
  const out = await health.runPass(pool, {
    pauseMs: 0,
    check: async (url) => (url.includes("weg") ? { status: "kaputt", code: 404, detail: "Seite nicht gefunden (HTTP 404)" } : { status: "ok", code: 200, detail: "HTTP 200" }),
  });
  assert.deepEqual(out, { checked: 2, broken: 1 });
  const select = queries[0].sql;
  assert.match(select, /archived_at IS NULL AND \(expires_at IS NULL OR expires_at > now\(\)\)/);
  const updates = queries.filter((q) => /UPDATE links SET health_status/.test(q.sql));
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[1].params.slice(0, 3), [2, "kaputt", 404]);
  assert.equal(updates[1].params[5], true);
  assert.equal(updates[0].params[5], false);
  assert.match(updates[0].sql, /health_broken_since = CASE WHEN \$6::boolean THEN COALESCE\(health_broken_since, \$5::timestamptz\) ELSE NULL END/);
});

test("G-6 Hinweis: kaputte Links (ab 2. Prüfung) erscheinen als Alarm mit since/dueAt", async () => {
  let seenParams = null;
  const fakeDb = {
    async query(sql, params) {
      if (/health_status = 'kaputt'/.test(sql)) {
        seenParams = params;
        return { rows: [{ id: 4, title: "Aktion", short_code: "akt", target_url: "https://weg.example", health_detail: "Seite nicht gefunden (HTTP 404)", health_broken_since: new Date("2026-09-24T06:00:00Z"), customer_central_id: "c-1", customer_name: "Kunde A" }] };
      }
      return { rows: [] };
    },
  };
  const out = await buildAttention(fakeDb, "https://go.example.test");
  assert.deepEqual(seenParams, [health.BROKEN_ALERT_AFTER]);
  assert.equal(health.BROKEN_ALERT_AFTER, 2);
  const item = out.items.find((i) => i.id === "go:link-broken-4");
  assert.equal(item.kind, "alarm");
  assert.equal(item.severity, "warning");
  assert.equal(item.since, "2026-09-24T06:00:00.000Z");
  assert.equal(item.dueAt, item.since);
  assert.match(item.problem, /^Link-Ziel kaputt: Seite nicht gefunden/);
  assert.equal(item.object.url, "https://go.example.test/app/#/link/4?customer=c-1");
});

// --- G-5 -----------------------------------------------------------------------------------------

test("G-5 buildScope: Kampagne, Kunde samt seiner Kampagnen, Zeitraum, Bots, Papierkorb", () => {
  const camp = buildScope({ campaignId: "7", range: { from: new Date("2026-09-01T00:00:00Z") } });
  assert.match(camp.cte, /WHERE campaign_id = \$1\)/);
  assert.deepEqual(camp.params, [7, "2026-09-01T00:00:00.000Z"]);
  assert.match(camp.where, /h\.occurred_at >= \$2 AND h\.is_bot = false/);
  const cust = buildScope({ customerCentralId: "c-1", bots: true, trashed: new Set(["c-9"]) });
  assert.match(cust.cte, /customer_central_id = \$1 OR campaign_id IN \(SELECT id FROM campaigns WHERE customer_central_id = \$1\)/);
  assert.match(cust.cte, /NOT \(customer_central_id = ANY\(\$2::text\[\]\)\)/);
  assert.deepEqual(cust.params, ["c-1", ["c-9"]]);
  assert.equal(cust.where, "", "Bots eingeblendet, kein Zeitraum");
  for (const t of ["links", "pixels", "images", "files", "sites"]) assert.match(cust.cte, new RegExp(`FROM ${t}\\b`));
  assert.throws(() => buildScope({}), /Bereich fehlt/);
});

test("G-5 buildReport + CSV: Ereignisse mit Wort, Träger, Aufschlüsselung, Formel-Schutz", async () => {
  const fakeDb = {
    async query(sql) {
      if (/SELECT COUNT\(h\.id\)::int AS hits/.test(sql)) return { rows: [{ hits: 12, unique_visitors: 5 }] };
      if (/GROUP BY h\.event/.test(sql)) return { rows: [{ event: "click", count: 10 }, { event: "open", count: 2 }] };
      if (/JOIN conversions co ON co\.hit_id = h\.id/.test(sql) && !/GROUP BY/.test(sql)) return { rows: [{ count: 1, value: 49.9 }] };
      if (/GROUP BY s\.carrier_type/.test(sql)) return { rows: [{ carrier_type: "link", carrier_id: 3, name: "=HYPERLINK(1)", hits: 10, unique_visitors: 4, conversions: 1 }] };
      if (/SELECT COUNT\(\*\)::int AS n FROM s/.test(sql)) return { rows: [{ n: 2 }] };
      if (/to_char\(date_trunc/.test(sql)) return { rows: [{ day: "2026-09-20", count: 12 }] };
      if (/h\.device_type/.test(sql)) return { rows: [{ label: "mobile", count: 8 }] };
      return { rows: [] };
    },
  };
  const r = await buildReport(fakeDb, { campaignId: 1, range: {} });
  assert.deepEqual(r.totals, { hits: 12, unique_visitors: 5, conversions: 1, conversion_value: 49.9, carriers: 2 });
  assert.deepEqual(r.events.map((e) => [e.label, e.count]), [["Klicks", 10], ["Öffnungen", 2], ["Bildaufrufe", 0], ["Downloads", 0], ["Seitenaufrufe", 0]]);
  assert.equal(r.carriers[0].type_label, "Link");
  const csv = reportCsv(r, { title: "Kampagne „Herbst“", rangeLabel: rangeLabel({}), generatedAt: "26.9.2026" });
  assert.ok(csv.startsWith("﻿Bericht,Kampagne „Herbst“\r\n"));
  assert.match(csv, /Zeitraum,gesamter Zeitraum/);
  assert.match(csv, /\r\nKlicks,10\r\n/);
  assert.match(csv, /Link,'=HYPERLINK\(1\),10,4,1/);
  assert.match(csv, /\r\nGerät,Treffer\r\nmobile,8\r\n/);
});

test("G-5/G-6: Rechte und Verdrahtung", () => {
  assert.deepEqual(PERMS.ruleFor(RULES, "GET", "/api/reports"), ["go.statistiken"]);
  assert.deepEqual(PERMS.ruleFor(RULES, "GET", "/api/reports.csv"), ["go.statistiken"]);
  assert.deepEqual(PERMS.ruleFor(RULES, "POST", "/api/links/5/health-check"), ["go.links"]);
  const reports = fs.readFileSync(path.join(__dirname, "..", "..", "lib", "reports.js"), "utf8");
  assert.match(reports, /COUNT\(DISTINCT h\.id\)::int AS hits/, "Treffer je Träger nicht doppelt bei mehreren Conversions");
  const server = fs.readFileSync(path.join(__dirname, "..", "..", "server.js"), "utf8");
  assert.match(server, /reports\.mount\(app\);/);
  assert.match(server, /createHealthJob\(\{ pool \}\)\.start\(\);/);
  assert.match(server, /createBranding\(\{ app: "go" \}\)\.mountRoutes\(app\);/);
  const carriers = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "carriers.js"), "utf8");
  assert.match(carriers, /app\.post\("\/api\/links\/:id\/health-check", healthCheckLimit, async/);
  assert.match(carriers, /if \(set\.target_url !== old\.target_url\) \{\n\s+await linkHealth\.resetHealth\(pool, rows\[0\]\.id\);/);
  const schema = fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8");
  for (const col of ["health_status TEXT", "health_code INTEGER", "health_detail TEXT", "health_checked_at TIMESTAMPTZ", "health_fail_count INTEGER NOT NULL DEFAULT 0", "health_broken_since TIMESTAMPTZ"]) {
    assert.match(schema, new RegExp(`ALTER TABLE links ADD COLUMN IF NOT EXISTS ${col}`));
  }
});
