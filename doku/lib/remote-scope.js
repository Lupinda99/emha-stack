// remote-scope.js — Fernsteuerung für Konten mit Kundenbeschränkung (Auftrag kke-fern, 2026-12-08;
// Spec emha-plans/2026-12-08-spec-fernsteuerung-kundenkreis.md, „Nachtrag zweite Runde“).
//
// Weg S (Gerätefreigabe statt Benutzersitzung): Ein beschränktes Konto bekommt in MeshCentral keine
// Sitzung und keinen Steuerkanal (control.ashx). doku legt beim Sitzungsstart als Freigabe-Benutzer
// `user//s-…` eine befristete Gerätefreigabe für genau dieses Gerät und diesen Modus an und schickt den
// Browser auf `/sharing?c=…`. Die Relay-Cookies dieser Seite sind an den einen Knoten gebunden und von
// control.ashx ausgeschlossen (MeshCentral 1.3.1, webserver.js isDeviceShareGuestCookie). Damit entfällt
// die ganze Befehlsschnittstelle von MeshCentral als Angriffsfläche (Review kke-fern, Befund 1).
//
// Die Schranke (GET /api/remote/gate) lässt ein beschränktes Konto nur durch:
//   - zu `/sharing?c=…`, wenn der SHA-256 des `c` zu einem gültigen Recht DIESES Kontos gehört, jedes noch
//     mögliche Recht des Freigabe-Benutzers im Kreis liegt, alle Agenten des Knotens im Kreis sind und
//     MeshCentral für den Freigabe-Benutzer nur Sperrbits und nur Geräte-Links im Kreis meldet;
//   - zu den statischen Dateien der Freigabeseite (/scripts/, /styles/ …), solange es eine gültige
//     Freigabe gibt (ohne Rückfrage bei MeshCentral);
//   - sonst nirgends (Oberfläche, Anmeldung, control.ashx, webrelay.ashx …).
// Im Zweifel zu: Fehler, MeshCentral stumm, unbekanntes Gerät, Kreis leer (scopeFallback).
//
// Schalter SCOPE_REMOTE (nur doku): "on" schaltet den Weg frei, alles andere (leer, off, unbekannt)
// lässt die Sperre wie vor dem Umbau. Unbeschränkte, Superuser und der Probebetrieb (SCOPE_ENFORCE=log)
// sind nie betroffen: für sie entscheidet unrestricted() wie bisher.
"use strict";

const { unrestricted } = require("./rmm-scope");
const { meshNodeId, SHARE_SITE_RIGHTS } = require("./mesh-control");
const { GrantError, LIVE_SQL, shareHash } = require("./mesh-users");
const { appName } = require("@emha/stack-core/app-names");

// Zwischenspeicher für den Zustand bei MeshCentral und die Knoten→Kunden-Zuordnung. Gespeichert wird nur
// der rohe Zustand; bewertet wird bei jeder Anfrage neu gegen den heutigen Kreis. Fehler werden nicht
// gespeichert. Gleichzeitige Anfragen teilen sich eine laufende Abfrage (Review kke-fern, Befund 6).
const CACHE_MS = 20000;
const NODES_MS = 10000;
const cache = new Map();
const inflight = new Map();
let nodesCache = null;
let nodesInflight = null;

function enabled() {
  return String(process.env.SCOPE_REMOTE || "").trim().toLowerCase() === "on";
}

// Beschränkt im Sinn der Durchsetzung (SCOPE_ENFORCE=on und Kreis nicht „alle“). Ohne Riegel (kein
// req.scope) wie bisher unbeschränkt.
function restricted(req, what) {
  return Boolean(req && req.scope && !unrestricted(req.scope, what));
}

const LOCKED_TEXT = "Die Fernsteuerung ist für Konten mit Kundenbeschränkung auf diesem Server nicht freigegeben.";

const WHY = {
  admin: "der Freigabe-Benutzer in MeshCentral hat dort Verwaltungsrechte — ein Admin muss sie in MeshCentral entfernen",
  group: "der Freigabe-Benutzer in MeshCentral hat dort Rechte an einer Gerätegruppe oder Benutzergruppe — ein Admin muss sie in MeshCentral entfernen",
  outside: "es gibt noch Rechte an Geräten außerhalb deines Kundenkreises — doku entzieht sie binnen einer Minute, Rechte, die doku nicht vergeben hat, entfernt ein Admin",
  noShare: `Starte die Sitzung am Gerät in der ${appName("doku")} (Knopf „Fernsteuerung“) — geöffnet wird nur die Freigabe aus der ${appName("doku")}, und nur solange sie gilt`,
  onlyShare: `für Konten mit Kundenbeschränkung öffnet sich nur die Freigabe eines Geräts, nicht die Oberfläche von MeshCentral — starte die Sitzung am Gerät in der ${appName("doku")}`,
  noUid: "keine Authentik-Kennung in der Anfrage",
};

// Statische Dateien der Freigabeseite (MeshCentral views/sharing.handlebars: scripts/, styles/,
// images/; dazu Schriften und Symbol). Kein Nutzerinhalt.
const STATIC_PREFIXES = ["/scripts/", "/styles/", "/images/", "/fonts/"];
const STATIC_FILES = ["/favicon.ico", "/favicon-303x303.png"];
function isStatic(path) {
  return STATIC_FILES.includes(path) || STATIC_PREFIXES.some((p) => path.startsWith(p) && !path.includes(".."));
}

// Rein: darf dieser Zustand bei MeshCentral für diesen Kreis durch? null oder Grund.
//   state          { exists, siteadmin, links: [Schlüssel] } aus mesh-control userState
//   nodeCustomers  Map node//… → [customer_id …] aller doku-Agenten mit diesem Knoten
//   allowedSite    erlaubte Sperrbits (Vorgabe: die des Freigabe-Benutzers)
function meshStateRefusal(state, nodeCustomers, scope, allowedSite = SHARE_SITE_RIGHTS) {
  if (!state || typeof state !== "object") return "MeshCentral hat keinen lesbaren Zustand geliefert";
  const sa = state.siteadmin == null ? 0 : state.siteadmin;
  // Nur Sperrbits (keine Gruppen anlegen, keine Gruppenbefehle, Einstellungen gesperrt, keine neuen
  // Geräte, gesperrt). Alles andere ist ein Recht: 2 Benutzer verwalten, 2048 alle Ereignisse, 0xFFFFFFFF …
  if (typeof sa !== "number" || !Number.isInteger(sa) || sa < 0 || sa > 0xFFFFFFFF || (sa & ~allowedSite) !== 0) return WHY.admin;
  const links = Array.isArray(state.links) ? state.links : [];
  for (const key of links) if (!String(key).startsWith("node/")) return WHY.group;
  for (const key of links) {
    const customers = nodeCustomers.get(String(key));
    if (!customers || !customers.length || customers.some((c) => c == null || !scope.has(c))) return WHY.outside;
  }
  return null;
}

// Knoten → Kunden aller Agenten (auch ausgemusterte: sonst zählte ein alter Knoten eines anderen Kunden
// als „unbekannt“ und ein neuer mit demselben Knoten als „im Kreis“ — beide müssen im Kreis liegen).
// Kurz zwischengespeichert, eine laufende Abfrage wird geteilt.
async function nodeCustomers(pool) {
  if (nodesCache && Date.now() - nodesCache.at < NODES_MS) return nodesCache.map;
  if (nodesInflight) return nodesInflight;
  nodesInflight = (async () => {
    const { rows } = await pool.query(`SELECT mesh_node_id, customer_id FROM rmm_agents WHERE mesh_node_id <> ''`);
    const map = new Map();
    for (const r of rows) {
      const key = meshNodeId(r.mesh_node_id);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r.customer_id);
    }
    nodesCache = { at: Date.now(), map };
    return map;
  })();
  try {
    return await nodesInflight;
  } finally {
    nodesInflight = null;
  }
}

// doku-Seite: Rechte dieses (Freigabe-)Benutzers, die in MeshCentral noch gelten können. Jedes muss im
// Kreis liegen; mindestens eins muss gültig sein.
async function grantsRefusal(pool, meshUser, scope) {
  const { rows } = await pool.query(
    `SELECT g.agent_id, (g.revoked_at IS NULL AND g.expires_at > now()) AS wanted,
            ARRAY(SELECT o.customer_id FROM rmm_agents o WHERE o.id = g.agent_id OR (g.node_id <> '' AND o.mesh_node_id = g.node_id)) AS customers
       FROM rmm_remote_grants g
      WHERE g.mesh_user = $1 AND ${LIVE_SQL}`, [meshUser]);
  const outside = (r) => !Array.isArray(r.customers) || !r.customers.length || r.customers.some((c) => c == null || !scope.has(c));
  if (rows.some(outside)) return WHY.outside;
  if (!rows.some((r) => r.wanted)) return WHY.noShare;
  return null;
}

async function meshState(mesh, meshUser) {
  const hit = cache.get(meshUser);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.state;
  if (inflight.has(meshUser)) return inflight.get(meshUser);
  const p = (async () => {
    const state = await mesh.withSession((c) => c.userState(meshUser));
    cache.set(meshUser, { at: Date.now(), state });
    return state;
  })();
  inflight.set(meshUser, p);
  try {
    return await p;
  } finally {
    inflight.delete(meshUser);
  }
}

function clearCache(meshUser) {
  if (meshUser) cache.delete(meshUser); else cache.clear();
  nodesCache = null;
}

function reasonOf(err) {
  return String((err && err.message) || err || "unbekannt").slice(0, 200);
}

// Schranke für ein beschränktes Konto bei SCOPE_REMOTE=on: null = durch, sonst Grund. Wirft nie.
//   uri  X-Forwarded-Uri der Anfrage an MeshCentral (Pfad und Query)
async function shareGateRefusal({ pool, mesh, scope, shareUser, uri }) {
  if (!shareUser) return WHY.noUid;
  let path = "/";
  let c = "";
  try {
    const u = new URL(String(uri || "/"), "https://x.invalid");
    path = u.pathname;
    c = u.searchParams.get("c") || "";
  } catch {
    return WHY.onlyShare;
  }
  const page = path === "/sharing";
  // Download der Freigabeseite (Review kke-fern2, Befund 2): devicefile.ashx?c=<Relay-Cookie>. Das Cookie
  // ist verschlüsselt und doku unbekannt; durch nur mit eigener gültiger Freigabe im Modus Dateien.
  const download = path === "/devicefile.ashx";
  if (!page && !download && !isStatic(path)) return WHY.onlyShare;
  try {
    const why = await grantsRefusal(pool, shareUser, scope);
    if (why) return why;
    if (!page && !download) return null; // statische Datei: gültige Freigabe im Kreis genügt
    if (!c) return WHY.noShare;
    const { rows } = download ? await pool.query(
      `SELECT g.agent_id, g.node_id,
              ARRAY(SELECT o.customer_id FROM rmm_agents o WHERE o.id = g.agent_id OR (g.node_id <> '' AND o.mesh_node_id = g.node_id)) AS customers
         FROM rmm_remote_grants g
        WHERE g.mesh_user = $1 AND g.mode = 'files' AND g.share_public_id IS NOT NULL AND g.revoked_at IS NULL AND g.expires_at > now()`,
      [shareUser]) : await pool.query(
      `SELECT g.agent_id, g.node_id,
              ARRAY(SELECT o.customer_id FROM rmm_agents o WHERE o.id = g.agent_id OR (g.node_id <> '' AND o.mesh_node_id = g.node_id)) AS customers
         FROM rmm_remote_grants g
        WHERE g.mesh_user = $1 AND g.share_cookie_sha256 = $2 AND g.revoked_at IS NULL AND g.expires_at > now()`,
      [shareUser, shareHash(c)]);
    if (!rows.length) return WHY.noShare;
    for (const r of rows) {
      const customers = r.customers || [];
      if (!customers.length || customers.some((x) => x == null || !scope.has(x))) return WHY.outside;
    }
  } catch (err) {
    return `die Rechte ließen sich nicht prüfen (${reasonOf(err)})`;
  }
  let state;
  try {
    state = await meshState(mesh, shareUser);
  } catch (err) {
    return `MeshCentral ist gerade nicht erreichbar oder antwortet nicht (${reasonOf(err)}) — im Zweifel bleibt die Freigabe zu`;
  }
  try {
    return meshStateRefusal(state, await nodeCustomers(pool), scope);
  } catch (err) {
    return `die Rechte ließen sich nicht prüfen (${reasonOf(err)})`;
  }
}

// Sitzungsstart: Nachprüfung im Steuerkanal von openGrant (vor und nach dem Setzen, ohne
// Zwischenspeicher). Wirft GrantError 403 — openGrant nimmt das Recht dann sofort zurück.
function verifier(pool, scope) {
  return async (c, meshUser) => {
    nodesCache = null;
    const why = meshStateRefusal(await c.userState(meshUser), await nodeCustomers(pool), scope);
    if (why) throw new GrantError(`Fernsteuerung nicht freigegeben: ${why}.`, 403);
  };
}

// Entscheidung der Schranke je Konto merken (Review kke-fern3, Befund 4): die Oberfläche ordnet über die
// Gruppe admins ein, der Hintergrund über das Superuser-Merkmal des Verzeichnisses. dropRestrictedTechUsers
// (lib/mesh-users.js) folgt der Schranke. Nur bei SCOPE_ENFORCE=on (nur dann wird gelöscht); geschrieben wird
// nur bei einem Wechsel oder nach VERDICT_REFRESH_MS, nie je Anfrage. Fehler beim Schreiben: still.
const VERDICT_REFRESH_MS = 5 * 60 * 1000;
const verdicts = new Map();
function noteGateVerdict(pool, meshUser, verdict) {
  if (!meshUser || require("@emha/stack-core/stack-scope").scopeEnforce() !== "on") return;
  const last = verdicts.get(meshUser);
  if (last && last.verdict === verdict && Date.now() - last.at < VERDICT_REFRESH_MS) return;
  verdicts.set(meshUser, { verdict, at: Date.now() });
  Promise.resolve()
    .then(() => pool.query(`UPDATE rmm_mesh_users SET gate_verdict = $2, gate_verdict_at = now() WHERE mesh_user = $1`, [meshUser, verdict]))
    .catch(() => verdicts.delete(meshUser));
}
function clearVerdicts() {
  verdicts.clear();
}

// Sofortiger Lauf nach Änderungen, die Geräte zwischen Kunden verschieben (Kundenzusammenführung):
// rmm/engines.js hängt hier den minütlichen Freigabe-Lauf ein (Review kke-fern, Befund 4).
let kickHandler = null;
function onKick(fn) {
  kickHandler = typeof fn === "function" ? fn : null;
}
function kick() {
  nodesCache = null;
  if (kickHandler) Promise.resolve().then(kickHandler).catch((err) => console.error("Fernsteuerung (Freigaben):", err && err.message));
}

module.exports = {
  enabled, restricted, meshStateRefusal, nodeCustomers, grantsRefusal, shareGateRefusal, verifier, clearCache, isStatic,
  onKick, kick, noteGateVerdict, clearVerdicts, CACHE_MS, LOCKED_TEXT, WHY,
};
