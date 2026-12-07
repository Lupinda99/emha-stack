// Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.5), Welle 2: die Dienstpfade von go für die
// Console. Mit genanntem Benutzer (X-Console-Actor/-Groups/-Uid) gilt dessen Kundenkreis, ohne Benutzer
// bleibt alles wie vorher. Echte Routen über express, Datenbank durch einen Ersatz von pool.query.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const saKit = require("@emha/stack-core/service-auth-testkit");
const kit = require("@emha/stack-core/scope-testkit");

saKit.install("go");
const realFetch = globalThis.fetch;
// Alles außer der Rechte-Auskunft (settingsStub) ist hier nicht erreichbar — auch nicht der Kundenstamm.
globalThis.fetch = async () => { throw new Error("kein Netz im Test"); };
const stub = kit.settingsStub({ app: "go", centralA: "c-a" });

const { pool } = require("../../lib/db");
const MARK_B = kit.marker("B");
pool.query = async (sql) => {
  const row = (id, central, name) => ({ id, name, title: name, short_code: `k${id}`, target_url: "https://x.example", customer_central_id: central, customer_name: central ? `Kunde ${central}` : null });
  if (/FROM mailing_recipients/.test(sql)) return { rows: [] };
  if (/health_status/.test(sql)) return { rows: [] };
  if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 1 }] };
  if (/FROM links/.test(sql) && /expires_at < now\(\)/.test(sql)) {
    return { rows: [{ ...row(1, "c-a", "Link A"), expires_at: new Date("2020-01-01") }, { ...row(2, "c-b", `Link ${MARK_B}`), expires_at: new Date("2020-01-01") }, { ...row(3, null, "Link ohne"), expires_at: new Date("2020-01-01") }] };
  }
  if (/FROM campaigns/.test(sql)) return { rows: [row(4, "c-a", "Aktion A"), row(5, "c-b", `Aktion ${MARK_B}`), row(6, null, "Aktion ohne")] };
  if (/FROM links/.test(sql)) return { rows: [row(7, "c-a", "Aktion Link A"), row(8, "c-b", `Aktion Link ${MARK_B}`)] };
  throw new Error(`unerwartete Abfrage: ${sql}`);
};

const app = express();
require("../../routes/internal").mount(app);
let server;
let base;
test.before(async () => {
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  stub.restore();
  globalThis.fetch = realFetch;
  delete process.env.SCOPE_ENFORCE;
});

// Aufruf „vom Kundenstamm an go", wahlweise mit genanntem Benutzer.
async function call(path, account) {
  const headers = { ...saKit.headers("customers", "go") };
  if (account) {
    const a = kit.ACCOUNTS[account];
    headers["X-Console-Actor"] = a.username;
    headers["X-Console-Groups"] = a.groups.join("|");
    headers["X-Console-Uid"] = `uid-${a.username}`;
  }
  return kit.capture(await realFetch(base + path, { headers }));
}
const json = (r) => JSON.parse(r.body.toString("utf8"));

test("on, genannter Benutzer beschränkt auf A: attention/search ohne B und ohne Einträge ohne Kunde", async () => {
  process.env.SCOPE_ENFORCE = "on";
  for (const path of ["/api/internal/attention", "/api/internal/search?q=Aktion"]) {
    const r = await call(path, "nurA");
    assert.equal(r.status, 200, path);
    kit.assertNoMarker(r, [MARK_B]);
    const list = json(r).items || json(r).results;
    assert.ok(list.length > 0, `${path}: A bleibt sichtbar`);
    assert.ok(list.every((e) => e.customer && e.customer.id === "c-a"), `${path}: nur A`);
    const leer = json(await call(path, "leer"));
    assert.equal((leer.items || leer.results).length, 0, `${path}: „beschränkt, leer“ sieht nichts`);
  }
  assert.ok(stub.requests.some((r) => r.user === kit.ACCOUNTS.nurA.username && r.uid === `uid-${kit.ACCOUNTS.nurA.username}`), "Uid geht an settings");
});

test("on: Kundenakte (summary) eines fremden Kunden = dieselbe 404 wie ein unbekannter", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const fremd = await call("/api/internal/customers/c-b/summary", "nurA");
  const unbekannt = await call("/api/internal/customers/c-gibt-es-nicht/summary", "nurA");
  assert.equal(fremd.status, 404);
  assert.deepEqual(json(fremd), json(unbekannt));
  assert.equal((await call("/api/internal/customers/c-a/summary", "nurA")).status, 200);
});

test("ohne Benutzer, unbeschränkt, Superuser und off: alles wie vorher (B und Einträge ohne Kunde sichtbar)", async () => {
  for (const [mode, account] of [["on", null], ["on", "unbeschraenkt"], ["on", "superuser"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    const r = await call("/api/internal/search?q=Aktion", account);
    const ids = json(r).results.map((e) => (e.customer ? e.customer.id : null));
    assert.ok(ids.includes("c-b") && ids.includes(null), `${mode}/${account}: ungefiltert`);
    assert.equal((await call("/api/internal/customers/c-b/summary", account)).status, 200, `${mode}/${account}: summary`);
  }
});
