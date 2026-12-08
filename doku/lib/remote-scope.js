// remote-scope.js — Fernsteuerung für Konten mit Kundenbeschränkung (Auftrag kke-fern, 2026-12-08;
// Spec emha-plans/2026-12-08-spec-fernsteuerung-kundenkreis.md).
//
// Leitsatz: MeshCentral hält den Kreis selbst ein. Der Technikerbenutzer `user//t-…` hat dort nur
// Geräte-Links (adddeviceuser), keine Gruppen- und keine Verwaltungsrechte; MeshCentral zeigt und
// erlaubt ihm nur verknüpfte Geräte (webserver.js GetNodeRights/GetAllMeshIdWithRights, meshuser.js
// getUserExtraIds, 1.3.1). doku prüft das nach, bevor ein beschränktes Konto durch die Schranke darf:
//   1. doku: mindestens ein gültiges Recht, und JEDES noch mögliche Recht (LIVE_SQL) liegt im Kreis;
//   2. MeshCentral: siteadmin nur Sperrbits, nur node/-Links, jedes verknüpfte Gerät im Kreis.
// Im Zweifel zu: Fehler, MeshCentral stumm, unbekanntes Gerät, Kreis leer (scopeFallback).
//
// Schalter SCOPE_REMOTE (nur doku): "on" schaltet den Weg frei, alles andere (leer, off, unbekannt)
// lässt die Sperre wie vor dem Umbau. Unbeschränkte, Superuser und der Probebetrieb (SCOPE_ENFORCE=log)
// sind nie betroffen: für sie entscheidet unrestricted() wie bisher.
"use strict";

const { unrestricted } = require("./rmm-scope");
const { meshNodeId, TECH_SITE_RIGHTS } = require("./mesh-control");
const { GrantError, LIVE_SQL } = require("./mesh-users");

// Zwischenspeicher für den Zustand bei MeshCentral (die Oberfläche lädt Dutzende Dateien, jede läuft
// durch die Schranke). Gespeichert wird nur der rohe Zustand; bewertet wird bei jeder Anfrage neu gegen
// den heutigen Kreis und die heutigen Geräte. Fehler werden nicht gespeichert.
const CACHE_MS = 20000;
const cache = new Map();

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
  admin: "dein MeshCentral-Benutzer hat dort Verwaltungsrechte — ein Admin muss sie in MeshCentral entfernen",
  group: "dein MeshCentral-Benutzer hat dort Rechte an einer Gerätegruppe oder Benutzergruppe — ein Admin muss sie in MeshCentral entfernen",
  outside: "dein MeshCentral-Benutzer hat noch Rechte an Geräten außerhalb deines Kundenkreises — der Aufräumlauf entzieht sie spätestens in 5 Minuten, Rechte, die doku nicht vergeben hat, entfernt ein Admin",
  noGrant: "Starte die Sitzung am Gerät in doku (Knopf „Fernsteuerung“) — ohne gültiges Recht bleibt die Oberfläche zu",
  noUid: "keine Authentik-Kennung in der Anfrage",
};

// Rein: darf dieser Zustand bei MeshCentral für diesen Kreis durch? null oder Grund.
//   state          { exists, siteadmin, links: [Schlüssel] } aus mesh-control userState
//   nodeCustomers  Map node//… → [customer_id …] aller doku-Agenten mit diesem Knoten
function meshStateRefusal(state, nodeCustomers, scope) {
  if (!state || typeof state !== "object") return "MeshCentral hat keinen lesbaren Zustand geliefert";
  const sa = state.siteadmin == null ? 0 : state.siteadmin;
  // Nur Sperrbits (keine Gruppen anlegen, keine Gruppenbefehle, Einstellungen gesperrt, keine neuen
  // Geräte). Alles andere ist ein Recht: 2 Benutzer verwalten, 2048 alle Ereignisse, 0xFFFFFFFF …
  if (typeof sa !== "number" || !Number.isInteger(sa) || sa < 0 || sa > 0xFFFFFFFF || (sa & ~TECH_SITE_RIGHTS) !== 0) return WHY.admin;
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
async function nodeCustomers(pool) {
  const { rows } = await pool.query(`SELECT mesh_node_id, customer_id FROM rmm_agents WHERE mesh_node_id <> ''`);
  const out = new Map();
  for (const r of rows) {
    const key = meshNodeId(r.mesh_node_id);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(r.customer_id);
  }
  return out;
}

// doku-Seite: Rechte dieses Benutzers, die in MeshCentral noch gelten können.
async function grantsRefusal(pool, meshUser, scope) {
  const { rows } = await pool.query(
    `SELECT g.agent_id, a.customer_id, (g.revoked_at IS NULL AND g.expires_at > now()) AS wanted
       FROM rmm_remote_grants g
       JOIN rmm_agents a ON a.id = g.agent_id
      WHERE g.mesh_user = $1 AND ${LIVE_SQL}`, [meshUser]);
  if (rows.some((r) => r.customer_id == null || !scope.has(r.customer_id))) return WHY.outside;
  if (!rows.some((r) => r.wanted)) return WHY.noGrant;
  return null;
}

async function meshState(mesh, meshUser) {
  const hit = cache.get(meshUser);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.state;
  const state = await mesh.withSession((c) => c.userState(meshUser));
  cache.set(meshUser, { at: Date.now(), state });
  return state;
}

function clearCache(meshUser) {
  if (meshUser) cache.delete(meshUser); else cache.clear();
}

function reasonOf(err) {
  return String((err && err.message) || err || "unbekannt").slice(0, 200);
}

// Schranke: null = durch, sonst Grund (Text an den Browser). Wirft nie.
async function gateRefusal({ pool, mesh, scope, meshUser }) {
  if (!meshUser) return WHY.noUid;
  try {
    const why = await grantsRefusal(pool, meshUser, scope);
    if (why) return why;
  } catch (err) {
    return `die Rechte ließen sich nicht prüfen (${reasonOf(err)})`;
  }
  let state;
  try {
    state = await meshState(mesh, meshUser);
  } catch (err) {
    return `MeshCentral ist gerade nicht erreichbar oder antwortet nicht (${reasonOf(err)}) — im Zweifel bleibt die Oberfläche zu`;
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
    const why = meshStateRefusal(await c.userState(meshUser), await nodeCustomers(pool), scope);
    if (why) throw new GrantError(`Fernsteuerung nicht freigegeben: ${why}.`, 403);
  };
}

module.exports = {
  enabled, restricted, meshStateRefusal, nodeCustomers, grantsRefusal, gateRefusal, verifier, clearCache,
  CACHE_MS, LOCKED_TEXT, WHY,
};
