// MeshCentral-Steuerkanal (control.ashx) für doku — Paket rmm-p1-offboarding (Tiefe-Audit A8, P1-4).
//
// Dieselbe Mechanik wie meshctrl.js aus MeshCentral 1.2.5 (`--loginuser emha --loginkey …`):
// WebSocket an control.ashx mit `?auth=<Cookie>`, der Cookie ist mit dem gemeinsamen Login-Schlüssel
// (REMOTE_LOGIN_KEY, bei MeshCentral loginCookieEncryptionKey) verschlüsselt und nennt das
// Dienstkonto `user//emha`. Danach JSON-Befehle mit `responseid`, die Antwort trägt dieselbe
// `responseid` (meshuser.js). Belegt im Image-Quellcode meshcentral 1.2.5:
//   meshctrl.js encodeCookie / Verbindungsaufbau (Zeilen ~1362–1392)
//   meshuser.js serverCommandAddUser  (adduser, randomPassword, siteadmin, realname)
//               serverCommandAddDeviceUser (adddeviceuser: userids, nodeid, rights, remove)
//               case 'deleteuser'  (entfernt alle Verknüpfungen, trennt die Sitzungen des Benutzers)
//               case 'endDesktopMultiplex' (trennt Desktop-Betrachter eines Benutzers auf einem Knoten)
//               case 'changeDeviceMesh' (verschiebt Knoten in eine andere Gerätegruppe)
//               case 'nodes' (alle sichtbaren Knoten, nach Gerätegruppe)
//               serverCommandUsers (users: Benutzer mit links und siteadmin; 1.3.1, Kundenkreis)
//
// Nie werfen ohne verständliche Meldung; nie den Schlüssel oder Cookie ausgeben.
"use strict";

const crypto = require("crypto");

// Rechte auf einem Gerät (meshuser.js MESHRIGHT_*). Der Techniker bekommt Fernsteuerung, aber
// nie Verwaltung (EDITMESH/MANAGEUSERS/MANAGECOMPUTERS lehnt MeshCentral für Geräte-Links ohnehin
// ab), keine Intel-AMT-, Registry- oder Software-Reiter und nur seine eigenen Ereignisse.
const MESHRIGHT = {
  REMOTECONTROL: 0x8,
  NOTERMINAL: 0x200,
  NOFILES: 0x400,
  NOAMT: 0x800,
  LIMITEVENTS: 0x2000,
  NODESKTOP: 0x10000,
  GUESTSHARING: 0x80000,
  NOREGISTRY: 0x400000,
  NOSOFTWARE: 0x800000,
};
// Site-Rechte des Technikerkontos (SITERIGHT_*): keine Gerätegruppen anlegen (64), keine
// Befehle an Gruppen (128), Kontoeinstellungen gesperrt (1024), keine neuen Geräte (4096).
// Kein Bit 2 (Benutzer verwalten), kein 0xFFFFFFFF — also kein Site-Admin.
const TECH_SITE_RIGHTS = 64 | 128 | 1024 | 4096;
// Freigabe-Benutzer (Kundenkreis, Auftrag kke-fern2): dieselben Sperrbits und zusätzlich 32 „gesperrt“
// — keine Oberfläche, keine Anmeldung mit Kennwort (webserver.js handleRootRequestEx, checkUserPassword).
// Die Cookie-Anmeldung des Steuerkanals (doku) und die Relay-Cookies der Freigabe prüfen das Bit nicht.
const SHARE_SITE_RIGHTS = TECH_SITE_RIGHTS | 32;

const MODES = ["desktop", "terminal", "files"];
// Protokoll einer Gerätefreigabe (meshuser.js createDeviceShareLink: 1 Konsole, 2 Bildschirm, 4 Dateien).
const SHARE_PROTOCOL = { terminal: 1, desktop: 2, files: 4 };

// Vereinigung der erlaubten Modi → Rechte-Bitmaske für adddeviceuser. Leere Menge → 0 (entziehen).
function rightsFor(modes) {
  const set = new Set([...(modes || [])].filter((m) => MODES.includes(m)));
  if (!set.size) return 0;
  let r = MESHRIGHT.REMOTECONTROL | MESHRIGHT.NOAMT | MESHRIGHT.NOREGISTRY | MESHRIGHT.NOSOFTWARE | MESHRIGHT.LIMITEVENTS;
  if (!set.has("desktop")) r |= MESHRIGHT.NODESKTOP;
  if (!set.has("terminal")) r |= MESHRIGHT.NOTERMINAL;
  if (!set.has("files")) r |= MESHRIGHT.NOFILES;
  return r;
}

// MeshCentral-Benutzer je Authentik-Nutzer: `user//t-<erste 12 Zeichen der Authentik-UID>`.
// Die UID ist in Authentik ein SHA-256-Hex je Nutzer und Installation — nicht der Anmeldename, der
// sich ändern kann. Ohne brauchbare UID gibt es keinen Benutzer (null).
function meshUserFor(uid) {
  const clean = String(uid || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  if (clean.length < 12) return null;
  return `user//t-${clean.slice(0, 12)}`;
}

// Freigabe-Benutzer je Authentik-Nutzer (Kundenkreis, Auftrag kke-fern2): `user//s-<dieselben 12 Zeichen>`.
// Konten mit Kundenbeschränkung bekommen keine MeshCentral-Sitzung, sondern eine Gerätefreigabe; deren
// Relay-Cookie trägt den Ersteller als Identität — deshalb nie das Dienstkonto, sondern dieser Benutzer
// mit Links nur auf die freigegebenen Geräte. Er bekommt nie ein Login-Token (remote-routes.js loginToken).
function shareUserFor(uid) {
  const t = meshUserFor(uid);
  return t ? t.replace("user//t-", "user//s-") : null;
}

function isShareUser(meshUser) {
  return /^user\/\/s-[0-9a-f]{12}$/.test(String(meshUser || ""));
}

// Rechte eines Benutzers auf einem Knoten: Freigabe-Benutzer brauchen zusätzlich GUESTSHARING, sonst
// lehnt MeshCentral createDeviceShareLink ab (meshuser.js 4693–4699). Leere Menge bleibt 0.
function rightsForUser(meshUser, modes) {
  const r = rightsFor(modes);
  return r && isShareUser(meshUser) ? r | MESHRIGHT.GUESTSHARING : r;
}

function shortName(meshUser) {
  return String(meshUser || "").split("/").pop();
}

// Knoten-ID in der Form, die MeshCentral in Steuerbefehlen erwartet („node//" + Base64 mit
// + → @ und / → $). Der Agent meldet sie als Hex (Registry NodeId des Mesh-Agenten); `gotonode`
// im Browser nimmt Hex an, adddeviceuser/endDesktopMultiplex aber nicht — dort blieb die Antwort
// ohne Fehlermeldung aus (Live-Befund 2026-09-26).
function meshNodeId(id) {
  const s = String(id || "").trim();
  if (s.startsWith("node/")) return s;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) {
    return "node//" + Buffer.from(s, "hex").toString("base64").replace(/\+/g, "@").replace(/\//g, "$").replace(/=+$/, "");
  }
  return "node//" + s;
}

// Cookie wie meshctrl.js encodeCookie (AES-256-GCM, erste 32 Byte des Schlüssels, IV 12, Tag 16,
// Base64 mit + → @ und / → $).
function authCookie(key, username = "emha") {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key.subarray(0, 32), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ userid: `user//${username}`, domainid: "", time: Math.floor(Date.now() / 1000) }), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64").replace(/\+/g, "@").replace(/\//g, "$");
}

class MeshError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || "mesh";
  }
}

function envKey() {
  const hex = process.env.REMOTE_LOGIN_KEY || "";
  return /^[0-9a-f]{160}$/i.test(hex) ? Buffer.from(hex, "hex") : null;
}

// Ein Steuerkanal für eine Handvoll Befehle, danach wieder zu. Kein Dauerkanal: doku braucht ihn
// nur beim Sitzungsstart, beim Entziehen und im Aufräumlauf.
function createClient({
  url = process.env.REMOTE_CONTROL_URL || "ws://remote:4430/control.ashx",
  key = envKey(),
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 8000,
} = {}) {
  function configured() {
    return Boolean(url && key && WebSocketImpl);
  }

  // as: Steuerkanal nicht als Dienstkonto, sondern als Freigabe-Benutzer (nur `user//s-…`) — für
  // createShare/removeShare, die MeshCentral dem Ersteller zuordnet. Jeder andere Name wirft.
  async function withSession(fn, { as = null } = {}) {
    if (!configured()) throw new MeshError("Der Steuerkanal zu MeshCentral ist nicht eingerichtet (REMOTE_LOGIN_KEY).", "not-configured");
    if (as != null && !isShareUser(as)) throw new MeshError("Steuerkanal: nur Freigabe-Benutzer (user//s-…) neben dem Dienstkonto.", "as");
    const ws = new WebSocketImpl(`${url}${url.includes("?") ? "&" : "?"}auth=${authCookie(key, as ? shortName(as) : "emha")}`);
    const pending = new Map();
    let seq = 0;
    let closed = false;
    let closeReason = "";
    const failAll = (err) => {
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
      pending.clear();
    };
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")); } catch { return; }
      if (msg && msg.action === "close") {
        // MeshCentral meldet eine abgelehnte Anmeldung mit {action:"close", cause:"noauth"}.
        closeReason = String(msg.cause || msg.msg || "close");
        failAll(new MeshError(`MeshCentral hat die Anmeldung des Dienstkontos abgelehnt (${closeReason}).`, "auth"));
        return;
      }
      let key = msg && msg.responseid;
      let p = key ? pending.get(key) : null;
      // Manche Antworten tragen bei Erfolg keine responseid (meshuser.js serverCommandUsers 1.3.1):
      // dann die älteste offene Anfrage, die ausdrücklich auf genau diese Aktion wartet.
      if (!p && msg && !msg.responseid && typeof msg.action === "string") {
        for (const [k, v] of pending) if (v.action === msg.action) { key = k; p = v; break; }
      }
      if (!p) return;
      pending.delete(key);
      clearTimeout(p.timer);
      p.resolve(msg);
    });
    ws.addEventListener("close", () => {
      closed = true;
      failAll(new MeshError(closeReason ? `MeshCentral hat den Steuerkanal beendet (${closeReason}).` : "MeshCentral hat den Steuerkanal beendet.", closeReason ? "auth" : "closed"));
    });
    // Scheitert der Aufbau (Fehler, Zeitüberschreitung), den Socket sofort schließen — sonst hinge
    // ein halb offener Kanal bis zum Betriebssystem-Timeout (Review 2026-09-26).
    const abandon = () => { closed = true; try { ws.close(); } catch { /* schon zu */ } };
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new MeshError("MeshCentral antwortet nicht (Zeitüberschreitung).", "timeout")), timeoutMs);
        ws.addEventListener("open", () => { clearTimeout(timer); resolve(); });
        ws.addEventListener("error", () => { clearTimeout(timer); reject(new MeshError("MeshCentral ist nicht erreichbar.", "unreachable")); });
      });
    } catch (err) {
      abandon();
      throw err;
    }

    const send = (cmd) => {
      if (closed) throw new MeshError("MeshCentral hat den Steuerkanal beendet.", "closed");
      ws.send(JSON.stringify(cmd));
    };
    const request = (cmd, { byAction = false } = {}) => new Promise((resolve, reject) => {
      const responseid = `doku-${++seq}`;
      const timer = setTimeout(() => {
        pending.delete(responseid);
        reject(new MeshError(`MeshCentral antwortet nicht auf „${cmd.action}“.`, "timeout"));
      }, timeoutMs);
      pending.set(responseid, { resolve, reject, timer, action: byAction ? cmd.action : null });
      try { send({ ...cmd, responseid }); } catch (err) { clearTimeout(timer); pending.delete(responseid); reject(err); }
    });

    const api = {
      // Legt den Benutzer an; „existiert schon" ist kein Fehler. Kennwort erzeugt MeshCentral selbst
      // (randomPassword) — es verlässt den Server nie und wird nirgends gespeichert.
      async ensureUser(meshUser, realname) {
        const r = await request({
          action: "adduser", username: shortName(meshUser), randomPassword: true,
          siteadmin: isShareUser(meshUser) ? SHARE_SITE_RIGHTS : TECH_SITE_RIGHTS,
          realname: String(realname || "").slice(0, 200) || undefined,
        });
        if (r.result === "ok" || r.result === "User already exists") return r.result === "ok" ? "created" : "exists";
        throw new MeshError(`MeshCentral: Benutzer ließ sich nicht anlegen (${r.result}).`, "adduser");
      },
      // Rechte des Benutzers auf genau diesem Knoten setzen; 0 entfernt die Verknüpfung.
      async setDeviceRights(meshUser, nodeId, rights) {
        const cmd = { action: "adddeviceuser", nodeid: meshNodeId(nodeId), userids: [meshUser], rights: rights || 0 };
        if (!rights) cmd.remove = true;
        const r = await request(cmd);
        if (r.result !== "ok") throw new MeshError(`MeshCentral: Rechte auf dem Gerät ließen sich nicht setzen (${r.result}).`, "adddeviceuser");
      },
      // Knoten in eine andere Gerätegruppe verschieben (meshuser.js case 'changeDeviceMesh'; die
      // Gruppen-ID ohne Präfix ergänzt MeshCentral zu mesh//<id>). Schon dort zu sein ist kein Fehler.
      async moveDevice(nodeId, meshId) {
        const r = await request({ action: "changeDeviceMesh", nodeids: [meshNodeId(nodeId)], meshid: meshId });
        if (r.result === "ok" || r.result === "Device already in correct group") return r.result === "ok" ? "moved" : "unchanged";
        throw new MeshError(`MeshCentral: Gerät ließ sich nicht in die Gerätegruppe verschieben (${r.result}).`, "changeDeviceMesh");
      },
      // Alle Knoten mit ihrer Gerätegruppe (meshuser.js case 'nodes'): Map node//… → mesh//….
      async nodeGroups() {
        const r = await request({ action: "nodes" });
        if (!r.nodes || typeof r.nodes !== "object") throw new MeshError(`MeshCentral: Geräteliste nicht lesbar (${r.result || "leer"}).`, "nodes");
        const out = new Map();
        for (const [meshId, list] of Object.entries(r.nodes)) {
          for (const n of Array.isArray(list) ? list : []) if (n && n._id) out.set(n._id, meshId);
        }
        return out;
      },
      // Zustand eines Benutzers, wie MeshCentral ihn kennt (Kundenkreis, Auftrag kke-fern): Site-Rechte
      // und die Schlüssel seiner Verknüpfungen (node/…, mesh/…, ugrp/…). Quelle `users` (meshuser.js
      // serverCommandUsers, verlangt beim Aufrufer Bit 2 — das Dienstkonto ist Site-Admin; Antwort bei
      // Erfolg ohne responseid, Einträge aus CloneSafeUser mit links und siteadmin). Gibt es den Benutzer
      // nicht: exists false. Eine unlesbare Antwort wirft — nie still „kein Benutzer“.
      async userState(meshUser) {
        const r = await request({ action: "users" }, { byAction: true });
        if (!Array.isArray(r.users)) throw new MeshError(`MeshCentral: Benutzerliste nicht lesbar (${r.result || "leer"}).`, "users");
        const u = r.users.find((x) => x && x._id === meshUser);
        if (!u) return { exists: false, siteadmin: 0, links: [] };
        const links = u.links && typeof u.links === "object" ? Object.keys(u.links) : [];
        return { exists: true, siteadmin: u.siteadmin == null ? 0 : u.siteadmin, links };
      },
      // Offene Desktop-Betrachter dieses Benutzers auf dem Knoten trennen. MeshCentral antwortet
      // nur im Fehlerfall — deshalb ohne Warten; der nächste request() folgt in derselben Reihenfolge.
      endDesktop(meshUser, nodeId) {
        send({ action: "endDesktopMultiplex", nodeid: meshNodeId(nodeId), xuserid: meshUser });
      },
      // Gerätefreigabe anlegen (meshuser.js case 'createDeviceShareLink', nur im Steuerkanal eines
      // Freigabe-Benutzers): genau ein Knoten, ein Modus, Beginn/Ende in Sekunden; die Rückfrage am Gerät
      // bestimmt die Gerätegruppe (meshrelay.js verodert cf mit mesh.consent). Antwort bei Erfolg: der
      // Befehl selbst mit result "OK", url (…/sharing?c=<Einladung>) und publicid. Geliefert wird nur das
      // `c` — die Adresse baut doku selbst (der Host in MeshCentrals Antwort trägt den internen Port).
      async createShare({ nodeId, mode, guestName, start, end }) {
        const p = SHARE_PROTOCOL[mode];
        if (!p) throw new MeshError("Gerätefreigabe: unbekannter Modus.", "share");
        const r = await request({
          action: "createDeviceShareLink", nodeid: meshNodeId(nodeId), guestname: String(guestName || "Techniker").slice(0, 128),
          p, consent: 0, start: Math.floor(start / 1000), end: Math.floor(end / 1000),
        });
        let c = "";
        try { c = new URL(String(r.url || ""), "https://x.invalid").searchParams.get("c") || ""; } catch { c = ""; }
        if (r.result !== "OK" || !/^[A-Za-z0-9@$_-]{20,4000}$/.test(c) || typeof r.publicid !== "string" || !r.publicid) {
          throw new MeshError(`MeshCentral: Gerätefreigabe ließ sich nicht anlegen (${r.result || "ohne Adresse"}).`, "share");
        }
        return { publicId: r.publicid, cookie: c };
      },
      // Gerätefreigabe löschen (case 'removeDeviceShare'): MeshCentral schließt dabei jede offene Verbindung
      // dieser Freigabe sofort (Ereignis removedDeviceShare, meshrelay.js 177–181). Die erste Antwort trägt
      // `removed` (null = gab es nicht mehr) — beides ist Erfolg; ein `result` außer "OK" ist ein Fehler.
      async removeShare(nodeId, publicId) {
        const r = await request({ action: "removeDeviceShare", nodeid: meshNodeId(nodeId), publicid: String(publicId) });
        if ("removed" in r) return r.removed ? "removed" : "missing";
        if (r.result === "OK") return "removed";
        if (r.result === "Invalid device share identifier.") return "missing";
        throw new MeshError(`MeshCentral: Gerätefreigabe ließ sich nicht löschen (${r.result || "keine Antwort"}).`, "share");
      },
      // Benutzer löschen: MeshCentral entfernt alle Geräte-Verknüpfungen und trennt seine
      // Web-Sitzungen. „Gibt es nicht" ist kein Fehler.
      async deleteUser(meshUser) {
        const r = await request({ action: "deleteuser", userid: meshUser });
        if (r.result === "ok" || r.result === "User does not exists") return r.result === "ok" ? "deleted" : "missing";
        throw new MeshError(`MeshCentral: Benutzer ließ sich nicht löschen (${r.result}).`, "deleteuser");
      },
    };
    try {
      return await fn(api);
    } finally {
      failAll(new MeshError("Steuerkanal geschlossen.", "closed"));
      try { ws.close(); } catch { /* schon zu */ }
    }
  }

  return { configured, withSession };
}

module.exports = {
  createClient, rightsFor, rightsForUser, meshUserFor, shareUserFor, isShareUser, shortName, meshNodeId, authCookie, MeshError, MESHRIGHT,
  TECH_SITE_RIGHTS, SHARE_SITE_RIGHTS, SHARE_PROTOCOL, MODES,
};
