// Steuerkanal zu MeshCentral (lib/mesh-control.js) gegen eine WebSocket-Attrappe, die sich wie
// meshuser.js 1.2.5 verhält. Der echte Durchstich gegen ein Wegwerf-MeshCentral steht in
// lib/mesh-control.live.test.js (nur mit MESH_LIVE_URL).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mc = require("./mesh-control");

const KEY = crypto.randomBytes(80);

function decodeCookie(cookie, key) {
  const buf = Buffer.from(cookie.replace(/@/g, "+").replace(/\$/g, "/"), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key.subarray(0, 32), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(d.update(buf.subarray(28), undefined, "utf8") + d.final("utf8"));
}

// Attrappe: merkt sich gesendete Befehle, antwortet über `respond(cmd)`.
function fakeWs({ respond = () => ({ result: "ok" }), openFails = false, rejectAuth = false } = {}) {
  const sockets = [];
  class FakeWs {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.listeners = {};
      this.closed = false;
      sockets.push(this);
      setImmediate(() => {
        if (openFails) return this.emit("error", {});
        this.emit("open", {});
        // MeshCentral schickt nach der Anmeldung ungefragt serverinfo/userinfo.
        this.emit("message", { data: JSON.stringify({ action: "serverinfo", serverinfo: {} }) });
        if (rejectAuth) {
          this.emit("message", { data: JSON.stringify({ action: "close", cause: "noauth" }) });
          this.close();
        }
      });
    }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg); }
    send(text) {
      const cmd = JSON.parse(text);
      this.sent.push(cmd);
      const r = respond(cmd);
      if (r && cmd.responseid) setImmediate(() => this.emit("message", { data: JSON.stringify({ action: cmd.action, responseid: cmd.responseid, ...r }) }));
    }
    close() { if (!this.closed) { this.closed = true; setImmediate(() => this.emit("close", {})); } }
  }
  return { FakeWs, sockets };
}

test("rightsFor: nur Fernsteuerung, je Modus die anderen Reiter aus, nie Verwaltung", () => {
  const R = mc.MESHRIGHT;
  assert.equal(mc.rightsFor([]), 0);
  const desk = mc.rightsFor(["desktop"]);
  assert.ok(desk & R.REMOTECONTROL);
  assert.ok(desk & R.NOTERMINAL && desk & R.NOFILES);
  assert.ok(!(desk & R.NODESKTOP));
  assert.equal(desk & 7, 0, "keine EDITMESH/MANAGEUSERS/MANAGECOMPUTERS");
  const term = mc.rightsFor(["terminal"]);
  assert.ok(term & R.NODESKTOP && term & R.NOFILES && !(term & R.NOTERMINAL));
  const both = mc.rightsFor(["desktop", "files"]);
  assert.ok(!(both & R.NODESKTOP) && !(both & R.NOFILES) && both & R.NOTERMINAL);
  for (const r of [desk, term, both]) assert.ok(r & R.NOAMT && r & R.NOREGISTRY && r & R.NOSOFTWARE && r & R.LIMITEVENTS);
  assert.equal(mc.rightsFor(["quatsch"]), 0);
});

test("meshUserFor: Präfix der Authentik-UID, sonst null", () => {
  assert.equal(mc.meshUserFor("0123456789ABCDEF0123"), "user//t-0123456789ab");
  assert.equal(mc.meshUserFor("abc"), null);
  assert.equal(mc.meshUserFor(""), null);
  assert.equal(mc.meshUserFor("zzzz-zzzz-zzzz-zzzz"), null, "nur Hex zählt");
});

test("Steuerkanal: Cookie nennt das Dienstkonto, Befehle mit responseid, Techniker ohne Site-Admin", async () => {
  const { FakeWs, sockets } = fakeWs();
  const client = mc.createClient({ url: "ws://remote:4430/control.ashx", key: KEY, WebSocketImpl: FakeWs });
  await client.withSession(async (c) => {
    assert.equal(await c.ensureUser("user//t-0123456789ab", "Max Muster"), "created");
    await c.setDeviceRights("user//t-0123456789ab", "node//abc", mc.rightsFor(["desktop"]));
    c.endDesktop("user//t-0123456789ab", "node//abc");
    await c.setDeviceRights("user//t-0123456789ab", "node//abc", 0);
    assert.equal(await c.deleteUser("user//t-0123456789ab"), "deleted");
  });
  const ws = sockets[0];
  const auth = new URL(ws.url.replace("ws://", "http://")).searchParams.get("auth");
  const cookie = decodeCookie(auth, KEY);
  assert.equal(cookie.userid, "user//emha");
  assert.ok(Math.abs(cookie.time - Date.now() / 1000) < 5);
  const [add, grant, end, remove, del] = ws.sent;
  assert.equal(add.action, "adduser");
  assert.equal(add.username, "t-0123456789ab");
  assert.equal(add.randomPassword, true);
  assert.equal(add.pass, undefined, "kein Kennwort von doku");
  assert.equal(add.siteadmin, mc.TECH_SITE_RIGHTS);
  assert.equal(add.siteadmin & 2, 0, "darf keine Benutzer verwalten");
  assert.notEqual(add.siteadmin, 0xffffffff);
  assert.equal(add.realname, "Max Muster");
  assert.deepEqual([grant.action, grant.nodeid, grant.userids[0], grant.remove], ["adddeviceuser", "node//abc", "user//t-0123456789ab", undefined]);
  assert.deepEqual([end.action, end.xuserid, end.nodeid], ["endDesktopMultiplex", "user//t-0123456789ab", "node//abc"]);
  assert.equal(remove.rights, 0);
  assert.equal(remove.remove, true);
  assert.equal(del.action, "deleteuser");
  assert.ok(ws.closed, "Kanal wieder zu");
  assert.ok(add.responseid && add.responseid !== grant.responseid);
});

test("Steuerkanal: 'existiert schon' und 'gibt es nicht' sind keine Fehler, echte Fehler schon", async () => {
  const { FakeWs } = fakeWs({
    respond: (cmd) => ({
      adduser: { result: "User already exists" },
      deleteuser: { result: "User does not exists" },
      adddeviceuser: { result: "Invalid rights" },
    })[cmd.action],
  });
  const client = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: FakeWs });
  await client.withSession(async (c) => {
    assert.equal(await c.ensureUser("user//t-0123456789ab"), "exists");
    assert.equal(await c.deleteUser("user//t-0123456789ab"), "missing");
    await assert.rejects(c.setDeviceRights("user//t-0123456789ab", "node//x", 8), /Invalid rights/);
  });
});

test("Steuerkanal: Gerät in andere Gruppe verschieben — schon dort ist kein Fehler", async () => {
  const results = ["ok", "Device already in correct group", "Device not found"];
  const { FakeWs, sockets } = fakeWs({ respond: () => ({ result: results.shift() }) });
  const client = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: FakeWs });
  const hex = "C77B4C33502C83CC15F0DBDB52CDBA709B8359A53464B02C74B3B5A10495B9D055A17E71A830FC568D811BF4B0432019";
  await client.withSession(async (c) => {
    assert.equal(await c.moveDevice(hex, "abc$@def"), "moved");
    assert.equal(await c.moveDevice(hex, "abc$@def"), "unchanged");
    await assert.rejects(c.moveDevice(hex, "abc$@def"), /Device not found/);
  });
  const cmd = sockets[0].sent[0];
  assert.equal(cmd.action, "changeDeviceMesh");
  assert.deepEqual(cmd.nodeids, [mc.meshNodeId(hex)], "Knoten in node//-Form, nicht als Hex");
  assert.equal(cmd.meshid, "abc$@def");
});

test("Steuerkanal: Knoten mit Gerätegruppe lesen", async () => {
  const { FakeWs } = fakeWs({
    respond: () => ({ nodes: { "mesh//u": [{ _id: "node//a" }, { _id: "node//b" }], "mesh//c": [{ _id: "node//c" }] } }),
  });
  const client = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: FakeWs });
  const map = await client.withSession((c) => c.nodeGroups());
  assert.deepEqual([...map], [["node//a", "mesh//u"], ["node//b", "mesh//u"], ["node//c", "mesh//c"]]);
  const denied = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: fakeWs({ respond: () => ({ result: "Access denied" }) }).FakeWs });
  await assert.rejects(denied.withSession((c) => c.nodeGroups()), /Access denied/);
});

test("Steuerkanal: abgelehnte Anmeldung, nicht erreichbar, keine Antwort", async () => {
  const noauth = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: fakeWs({ rejectAuth: true, respond: () => null }).FakeWs });
  await assert.rejects(noauth.withSession((c) => c.ensureUser("user//t-0123456789ab")), /abgelehnt|beendet/);

  const downWs = fakeWs({ openFails: true });
  const down = mc.createClient({ url: "ws://x/control.ashx", key: KEY, WebSocketImpl: downWs.FakeWs });
  await assert.rejects(down.withSession(async () => {}), /nicht erreichbar/);
  assert.equal(downWs.sockets[0].closed, true, "Socket nach Fehler sofort zu");

  // Öffnet nie: Zeitüberschreitung, Socket wird geschlossen.
  class NeverOpens { constructor() { this.closed = false; NeverOpens.last = this; } addEventListener() {} send() {} close() { this.closed = true; } }
  const hang = mc.createClient({ url: "ws://x/control.ashx", key: KEY, timeoutMs: 30, WebSocketImpl: NeverOpens });
  await assert.rejects(hang.withSession(async () => {}), /Zeitüberschreitung/);
  assert.equal(NeverOpens.last.closed, true, "Socket nach Zeitüberschreitung sofort zu");

  const mute = mc.createClient({ url: "ws://x/control.ashx", key: KEY, timeoutMs: 50, WebSocketImpl: fakeWs({ respond: () => null }).FakeWs });
  await assert.rejects(mute.withSession((c) => c.setDeviceRights("user//t-0123456789ab", "node//x", 8)), /antwortet nicht/);

  const unset = mc.createClient({ url: "ws://x/control.ashx", key: null, WebSocketImpl: fakeWs().FakeWs });
  assert.equal(unset.configured(), false);
  await assert.rejects(unset.withSession(async () => {}), /nicht eingerichtet/);
});

test("meshNodeId: Hex-NodeId des Agenten wird zur node//-Form (Live-Befund 2026-09-26)", () => {
  const hex = "C77B4C33502C83CC15F0DBDB52CDBA709B8359A53464B02C74B3B5A10495B9D055A17E71A830FC568D811BF4B0432019";
  assert.equal(mc.meshNodeId(hex), "node//x3tMM1Asg8wV8NvbUs26cJuDWaU0ZLAsdLO1oQSVudBVoX5xqDD8Vo2BG$SwQyAZ");
  assert.equal(mc.meshNodeId("node//abc$@"), "node//abc$@");
  assert.equal(mc.meshNodeId("x3tMM1As$@"), "node//x3tMM1As$@");
});
