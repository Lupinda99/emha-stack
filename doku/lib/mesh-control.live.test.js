// Durchstich gegen ein ECHTES MeshCentral (Wegwerf-Container, nie Live; grün mit 1.2.5 und 1.3.1): nur mit
//   MESH_LIVE_URL  ws://<host>:4430/control.ashx
//   MESH_LIVE_KEY  derselbe 80-Byte-Hex-Schlüssel wie loginCookieEncryptionKey dort
// Prüft: Dienstkonto meldet sich per Cookie an, Technikerkonto entsteht ohne Site-Admin, sieht
// nach adddeviceuser GENAU den einen Knoten mit den gesetzten Rechten, nach dem Entziehen keinen,
// und ist nach deleteuser weg (Anmeldung als Techniker scheitert).
//
// Wegwerf-Container (so am 2026-11-13 gefahren): config.json mit `cert` MIT Punkt (sonst schaltet
// MeshCentral in den LAN-only-Modus und createmesh mit relayid scheitert mit „Invalid group type“),
// port 4430, tlsOffload, WANonly, loginCookieEncryptionKey; Konto per `--createaccount emha` und
// `--adminaccount emha` (Server gestoppt). Den Containernamen ohne Punkte wählen (`mctest131`, nicht
// `mctest-1.3.1`): eine Ziffer am Ende des Hostnamens macht ihn für `new WebSocket` zur IPv4-Adresse.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const mc = require("./mesh-control");

const URL_ = process.env.MESH_LIVE_URL || "";
const KEY = /^[0-9a-f]{160}$/i.test(process.env.MESH_LIVE_KEY || "") ? Buffer.from(process.env.MESH_LIVE_KEY, "hex") : null;

// Roher Kanal als beliebiger Benutzer (wie meshctrl --loginuser <name> --loginkey …).
async function raw(username, fn) {
  const ws = new WebSocket(`${URL_}?auth=${mc.authCookie(KEY, username)}`);
  const inbox = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data));
    inbox.push(m);
    for (const w of [...waiters]) if (w.match(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const closed = new Promise((r) => ws.addEventListener("close", () => r("closed")));
  await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
  const wait = (match, ms = 5000) => {
    const hit = inbox.find(match);
    if (hit) return Promise.resolve(hit);
    return Promise.race([
      new Promise((resolve) => waiters.push({ match, resolve })),
      closed,
      new Promise((r) => setTimeout(() => r("timeout"), ms)),
    ]);
  };
  try { return await fn({ ws, wait, send: (o) => ws.send(JSON.stringify(o)) }); } finally { ws.close(); }
}

const TECH = "user//t-feedc0ffee12";

if (!URL_ || !KEY) {
  test("mesh-control live (übersprungen: MESH_LIVE_URL/MESH_LIVE_KEY fehlen)", { skip: true }, () => {});
} else {
  test("echtes MeshCentral: Techniker anlegen, Recht auf einen Knoten, entziehen, löschen", async () => {
    // Vorbereitung als Dienstkonto: lokale Gerätegruppe + ein Gerät ohne Agent.
    const nodeId = await raw("emha", async ({ wait, send }) => {
      send({ action: "createmesh", meshname: `p1ob-${Date.now()}`, meshtype: 3, relayid: "node//relay", responseid: "m" });
      const m = await wait((x) => x.responseid === "m");
      assert.equal(m.result, "ok", `createmesh: ${m.result}`);
      send({ action: "addlocaldevice", meshid: m.meshid, devicename: "PC-P1OB", hostname: "10.9.9.9", type: 4, responseid: "d" });
      assert.equal((await wait((x) => x.responseid === "d")).result, "ok");
      send({ action: "nodes", responseid: "n" });
      const n = await wait((x) => x.action === "nodes" && x.responseid === "n");
      return Object.values(n.nodes).flat().find((d) => d.name === "PC-P1OB")._id;
    });
    assert.match(nodeId, /^node\/\//);

    const client = mc.createClient({ url: URL_, key: KEY });
    await client.withSession(async (c) => {
      await c.deleteUser(TECH); // Rest eines früheren Laufs
      assert.equal(await c.ensureUser(TECH, "Test Techniker"), "created");
      assert.equal(await c.ensureUser(TECH, "Test Techniker"), "exists");
      await c.setDeviceRights(TECH, nodeId, mc.rightsFor(["desktop"]));
    });

    // Als Techniker: kein Site-Admin, sieht genau dieses Gerät mit genau diesen Rechten.
    await raw("t-feedc0ffee12", async ({ wait, send }) => {
      const ui = await wait((x) => x.action === "userinfo");
      assert.notEqual(ui.userinfo.siteadmin, 0xffffffff);
      assert.equal(ui.userinfo.siteadmin & 2, 0);
      send({ action: "nodes", responseid: "n" });
      const n = await wait((x) => x.action === "nodes" && x.responseid === "n");
      const all = Object.values(n.nodes).flat();
      assert.deepEqual(all.map((d) => d._id), [nodeId]);
      assert.equal(ui.userinfo.links[nodeId].rights, mc.rightsFor(["desktop"]));
    });

    await client.withSession(async (c) => {
      c.endDesktop(TECH, nodeId);
      await c.setDeviceRights(TECH, nodeId, 0);
    });
    await raw("t-feedc0ffee12", async ({ wait, send }) => {
      send({ action: "nodes", responseid: "n" });
      const n = await wait((x) => x.action === "nodes" && x.responseid === "n");
      assert.deepEqual(Object.values(n.nodes || {}).flat(), [], "nach dem Entziehen kein Gerät mehr");
    });

    await client.withSession(async (c) => { assert.equal(await c.deleteUser(TECH), "deleted"); });
    const after = await raw("t-feedc0ffee12", async ({ wait }) => wait((x) => x.action === "userinfo" || x.action === "close", 3000));
    assert.ok(after === "closed" || after === "timeout" || after.action === "close", "gelöschter Techniker kommt nicht mehr hinein");
  });

  test("echtes MeshCentral: falscher Schlüssel wird abgelehnt", async () => {
    const bad = mc.createClient({ url: URL_, key: Buffer.alloc(80, 7), timeoutMs: 4000 });
    await assert.rejects(bad.withSession((c) => c.ensureUser(TECH)), /abgelehnt|beendet|antwortet nicht/);
  });
}
