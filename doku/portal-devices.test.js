// Gerätesicht im Kundenportal: GET /api/internal/portal/devices[/:ref] (lib/portal-devices.js).
// Geprüft gegen eine Pool-Attrappe, die die Kundenbindung der SQL-Abfragen nachbildet (ohne Datenbank):
//   - nur Dienst-Token von portal UND signierter Kontext mit Abschnitt „devices“ — sonst immer 404;
//   - der Kunde kommt allein aus dem Kontext (ein ?customer= wird ignoriert), Kunde A sieht nie ein Gerät von B,
//     die Detailroute liefert für ein fremdes Gerät 404;
//   - die verbotenen Felder (Zugangsdaten, Notizen, Benutzer, IP/MAC, Seriennummer, Agent-Angaben) fehlen in der
//     Antwort UND werden von keiner Abfrage gelesen;
//   - Zustands-, Patch-, Alter- und Garantiewörter.
"use strict";
const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("doku");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const portalContext = require("@emha/stack-core/portal-context");
const { portalDevicesRouter, shapeDevice, devicesFor, STATE_LABELS } = require("./lib/portal-devices");

const SECRET = "portal-context-test-secret";
const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const B = "bbbbbbbb-0000-0000-0000-00000000000b";
const NOW = Date.now(); // die Route rechnet mit der echten Uhr
const minutesAgo = (m) => new Date(NOW - m * 60000);

// Zeilen so, wie die Datenbank sie liefern würde — ausdrücklich auch mit Spalten, die das Portal nie sehen darf
// (die Abfragen lesen sie nicht; die Attrappe stellt sie trotzdem hin, damit ein Durchreichen auffiele).
const DEVICES = [
  { id: 11, customer_id: 1, central: A, name: "PC-Buchhaltung", kind: "Arbeitsplatz", os: "Windows 11 Pro", location: "Zentrale Ulm", anschaffungsdatum: "2022-06-01", warranty_until: "2027-06-01", passwort: "geheim", username: "admin", ip_adresse: "10.0.0.5", mac_adresse: "AA:BB", serial: "SN-1", bemerkungen: "intern: Passwort im Tresor" },
  { id: 12, customer_id: 1, central: A, name: "FW-01", kind: "Firewall", os: "", location: null, anschaffungsdatum: "irgendwann", warranty_until: "2025-01-31", passwort: "x", username: "root", ip_adresse: "10.0.0.1", mac_adresse: "CC:DD", serial: "SN-2", bemerkungen: "" },
  { id: 21, customer_id: 2, central: B, name: "SRV-FREMD", kind: "Server", os: "Windows Server 2022", location: "Fremdstandort", anschaffungsdatum: "2020-01-01", warranty_until: "", passwort: "x", username: "x", ip_adresse: "10.9.9.9", mac_adresse: "EE:FF", serial: "SN-9", bemerkungen: "nur B" },
];
const AGENTS = [
  { device_id: 11, agent_id: 101, customer_id: 1, status: "active", os: "Windows 11 Pro 23H2", approval_pending_at: null, last_patch_scan_at: minutesAgo(600), seen: minutesAgo(3), hostname: "RECHNER-XY", agent_version: "2.9.0", credential_hash: "h" },
  { device_id: 21, agent_id: 201, customer_id: 2, status: "active", os: "x", approval_pending_at: null, last_patch_scan_at: minutesAgo(60), seen: minutesAgo(1), hostname: "SRV", agent_version: "2.9.0", credential_hash: "h" },
];

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM general_devices gd/.test(sql)) {
        const [central, only] = params;
        return { rows: DEVICES.filter((d) => d.central === central && (only === null || d.id === only)) };
      }
      const [ids, customerId] = params;
      if (/FROM rmm_agents a\s+WHERE a\.general_device_id/.test(sql)) return { rows: AGENTS.filter((a) => ids.includes(a.device_id) && a.customer_id === customerId) };
      if (/FROM rmm_alerts/.test(sql)) return { rows: ids.includes(11) ? [{ device_id: 11, n: 2 }] : [] };
      if (/FROM rmm_device_patches/.test(sql)) return { rows: ids.includes(101) ? [{ agent_id: 101, n: 4 }] : [] };
      if (/FROM rmm_inventory_uploads/.test(sql) || /CROSS JOIN LATERAL/.test(sql)) return { rows: ids.includes(101) ? [{ agent_id: 101, manufacturer: "Dell Inc.", model: "OptiPlex 7090", os: null }] : [] };
      if (/FROM rmm_device_hardware/.test(sql)) return { rows: [] };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

let server;
let base = "";
let pool;
before(async () => {
  pool = fakePool();
  const app = express();
  app.use("/api/internal/portal", portalDevicesRouter({ express, getPool: () => pool, contextSecret: () => SECRET }));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function ctx(customer, sections = ["devices"], over = {}) {
  return portalContext.sign({ contactCentralId: "k-1", customerCentralId: customer, scope: "own", sections, ...over }, SECRET);
}
// Jeder Aufruf trägt sein eigenes Token (die Wiederholsperre lässt ein Token nur einmal zu).
const get = (path, { from = "portal", context = ctx(A), headers = {} } = {}) =>
  fetch(`${base}/api/internal/portal${path}`, { headers: { ...kit.headers(from, "doku"), ...(context ? { "X-Portal-Context": context } : {}), ...headers } });

test("Liste: nur die Geräte des Kunden aus dem Kontext, nach Name sortiert, ohne Fremdgeräte", async () => {
  const r = await get("/devices");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const { devices } = await r.json();
  assert.deepEqual(devices.map((d) => d.name), ["PC-Buchhaltung", "FW-01"], "Reihenfolge kommt aus der Abfrage (lower(name))");
  assert.ok(!JSON.stringify(devices).includes("SRV-FREMD"), "kein Gerät von Kunde B");
  const rb = await (await get("/devices", { context: ctx(B) })).json();
  assert.deepEqual(rb.devices.map((d) => d.name), ["SRV-FREMD"]);
  assert.ok(!JSON.stringify(rb.devices).includes("PC-Buchhaltung"), "Kunde B sieht nichts von A");
});

test("Kundenbindung: ein ?customer= oder ein Header mit fremder Kennung ändert nichts", async () => {
  const r = await get(`/devices?customer=${B}&centralId=${B}`, { headers: { "X-Customer": B, "X-Portal-Customer": B } });
  const { devices } = await r.json();
  assert.deepEqual(devices.map((d) => d.ref), ["g11", "g12"]);
  for (const c of pool.calls.filter((x) => /FROM general_devices/.test(x.sql))) assert.ok(c.params[0] === A || c.params[0] === B);
});

test("Detail: eigenes Gerät 200, Gerät eines anderen Kunden 404, kaputte Kennung 404", async () => {
  const own = await get("/devices/g11");
  assert.equal(own.status, 200);
  assert.equal((await own.json()).device.name, "PC-Buchhaltung");
  const foreign = await get("/devices/g21");
  assert.equal(foreign.status, 404, "g21 gehört Kunde B");
  assert.equal((await get("/devices/g21", { context: ctx(B) })).status, 200, "dem Kunden B gehört es");
  assert.equal((await get("/devices/g11", { context: ctx(B) })).status, 404, "und g11 ist für B fremd");
  for (const bad of ["11", "g0", "g01", "gx", "g1;DROP", "g12345678901", "r5"]) assert.equal((await get(`/devices/${encodeURIComponent(bad)}`)).status, 404, bad);
});

test("Zugang: nur Aufrufer portal, nur mit gültigem Kontext samt Abschnitt „devices“ — sonst immer 404", async () => {
  assert.equal((await get("/devices", { from: "tickets" })).status, 404, "falscher Aufrufer");
  assert.equal((await get("/devices", { from: "customers" })).status, 404);
  assert.equal((await fetch(`${base}/api/internal/portal/devices`, { headers: { "X-Portal-Context": ctx(A) } })).status, 404, "ohne Dienst-Token");
  assert.equal((await fetch(`${base}/api/internal/portal/devices`, { headers: { ...kit.headers("portal", "doku"), "X-Internal-Auth": "alt" } })).status, 404, "ohne Kontext");
  assert.equal((await get("/devices", { context: null })).status, 404);
  assert.equal((await get("/devices", { context: "kaputt.kaputt" })).status, 404);
  assert.equal((await get("/devices", { context: ctx(A, ["status", "files"]) })).status, 404, "Abschnitt devices nicht freigeschaltet");
  assert.equal((await get("/devices", { context: ctx(A, []) })).status, 404);
  assert.equal((await get("/devices", { context: portalContext.sign({ contactCentralId: "k", customerCentralId: A, scope: "own", sections: ["devices"] }, "falsches-geheimnis") })).status, 404, "falsch signiert");
  assert.equal((await get("/devices/g11", { from: "tickets" })).status, 404);
  assert.equal((await get("/sonstwas")).status, 404);
  const post = await fetch(`${base}/api/internal/portal/devices`, { method: "POST", headers: { ...kit.headers("portal", "doku"), "X-Portal-Context": ctx(A) } });
  assert.equal(post.status, 404, "nur lesen");
});

test("Verbotene Felder: in keiner Antwort, von keiner Abfrage gelesen", async () => {
  const list = await (await get("/devices")).json();
  const detail = await (await get("/devices/g11")).json();
  const json = JSON.stringify([list, detail]);
  for (const forbidden of ["geheim", "Tresor", "admin", "root", "10.0.0.5", "10.0.0.1", "AA:BB", "CC:DD", "SN-1", "SN-2", "RECHNER-XY", "2.9.0", "credential", "hostname", "passwort", "password", "username", "serial", "mac", "bemerkung", "agent_version", "agentId", "customer_id", "customerId", "10.9.9.9", "SN-9"]) {
    assert.ok(!json.toLowerCase().includes(forbidden.toLowerCase()), `Antwort enthält „${forbidden}“`);
  }
  const allowed = ["ref", "name", "type", "manufacturer", "model", "os", "location", "state", "stateLabel", "lastContact", "openAlerts", "patchState", "patchLabel", "purchaseDate", "ageYears", "ageText", "ageEstimated", "warrantyUntil", "warrantyState", "warrantyLabel"];
  for (const d of list.devices) assert.deepEqual(Object.keys(d).sort(), [...allowed].sort());
  // Die Abfragen selbst lesen die Spalten gar nicht erst.
  const sqlText = pool.calls.map((c) => c.sql).join("\n");
  assert.doesNotMatch(sqlText, /passwort|username|bemerkungen|ip_adresse|mac_adresse|\bserial\b|credential|hostname|agent_version|machine_guid|smbios|rmm_device_secrets/i);
  // Hersteller-/Modellangabe kommt nur aus dem server-Block, nie ein Seriennummer-Feld.
  assert.doesNotMatch(sqlText.match(/payload->'server'[\s\S]*?LIMIT 1/)[0] + sqlText.match(/u\.server->>'\w+'/g).join(" "), /serial/i);
});

test("Inhalt eines Geräts mit Agent: Zustand, Alarme, Patchstand, Hersteller/Modell, Alter, Garantie", async () => {
  const d = (await (await get("/devices/g11")).json()).device;
  assert.equal(d.ref, "g11");
  assert.equal(d.type, "Arbeitsplatz");
  assert.equal(d.manufacturer, "Dell Inc.");
  assert.equal(d.model, "OptiPlex 7090");
  assert.equal(d.os, "Windows 11 Pro", "das Betriebssystem der Doku gewinnt");
  assert.equal(d.location, "Zentrale Ulm");
  assert.equal(d.state, "online");
  assert.equal(d.stateLabel, "Online");
  assert.ok(Date.parse(d.lastContact) > 0);
  assert.equal(d.openAlerts, 2);
  assert.equal(d.patchState, "pending");
  assert.equal(d.patchLabel, "Updates offen");
  assert.equal(d.purchaseDate, "2022-06-01");
  assert.equal(typeof d.ageYears, "number");
  assert.match(d.ageText, /Jahre$/);
  assert.equal(d.ageEstimated, false);
  assert.equal(d.warrantyUntil, "2027-06-01");
});

test("Gerät ohne Agent: nicht überwacht, Patchstand nicht ermittelt, Freitext-Datum zählt nicht, Garantie abgelaufen mit Wort", async () => {
  const d = (await (await get("/devices/g12")).json()).device;
  assert.equal(d.state, "none");
  assert.equal(d.stateLabel, "Nicht überwacht");
  assert.equal(d.lastContact, null);
  assert.equal(d.openAlerts, 0);
  assert.equal(d.patchState, "unknown");
  assert.equal(d.purchaseDate, null, "„irgendwann“ ist kein Datum");
  assert.equal(d.ageText, null);
  assert.equal(d.os, null);
  assert.equal(d.location, null);
  assert.equal(d.warrantyState, "expired");
  assert.equal(d.warrantyLabel, "Abgelaufen");
});

test("shapeDevice: Zustandswörter nach Kontaktalter und Agent-Zustand, Patchstand, Zukunftsdatum, Schätzung", () => {
  const row = { id: 5, name: "X", kind: null, os: null, location: null, anschaffungsdatum: "", warranty_until: "" };
  const at = (m, over = {}) => shapeDevice(row, { agent: { status: "active", seen: minutesAgo(m), approval_pending_at: null, last_patch_scan_at: minutesAgo(5), ...over }, pending: 0 }, { now: NOW });
  assert.equal(at(2).state, "online");
  assert.equal(at(20).state, "delayed");
  assert.equal(at(90).state, "offline");
  assert.equal(at(90).stateLabel, "Offline", "Wort statt nur Farbe");
  assert.equal(at(2, { status: "quarantined" }).state, "setup");
  assert.equal(at(2, { approval_pending_at: minutesAgo(1) }).state, "setup");
  assert.equal(at(2, { seen: null }).state, "never");
  assert.equal(shapeDevice(row, { agent: null }, { now: NOW }).state, "none");
  assert.equal(at(2).patchState, "current");
  assert.equal(at(2).patchLabel, "Aktuell");
  assert.equal(at(2, { last_patch_scan_at: null }).patchState, "unknown");
  assert.equal(shapeDevice({ ...row, anschaffungsdatum: "2030-01-01" }, {}, { now: NOW }).purchaseDate, null, "Zukunft zählt nicht");
  const est = shapeDevice(row, { hardware: { bios: { releaseDate: "2019-12-04" }, monitors: [] } }, { now: NOW });
  assert.equal(est.ageEstimated, true);
  assert.match(est.ageText, /^mindestens .* Jahre \(geschätzt\)$/);
  assert.deepEqual(Object.keys(STATE_LABELS).sort(), ["delayed", "never", "none", "offline", "online", "setup"]);
});

test("devicesFor: ohne Kundenkennung oder mit kaputter Gerätekennung keine Abfrage, kein Treffer", async () => {
  const p = fakePool();
  assert.deepEqual(await devicesFor(p, ""), []);
  assert.deepEqual(await devicesFor(p, A, { ref: "g1;DROP" }), []);
  assert.equal(p.calls.length, 0);
});

test("Datenbankfehler: 500 mit knappem Text, keine Stapelspur", async () => {
  const bad = express();
  bad.use("/api/internal/portal", portalDevicesRouter({ express, getPool: () => ({ query: async () => { throw new Error("db weg: geheimer Host"); } }), contextSecret: () => SECRET }));
  const s = await new Promise((resolve) => { const x = bad.listen(0, "127.0.0.1", () => resolve(x)); });
  const origError = console.error;
  console.error = () => {};
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/internal/portal/devices`, { headers: { ...kit.headers("portal", "doku"), "X-Portal-Context": ctx(A) } });
    assert.equal(r.status, 500);
    const text = await r.text();
    assert.ok(!/geheimer Host|at .*\.js/.test(text));
  } finally {
    console.error = origError;
    s.close();
  }
});
