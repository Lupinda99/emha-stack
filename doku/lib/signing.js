"use strict";
// Signierte RMM-Befehle — Serverseite in doku (Paket H2, Signaturformat v1: docs/rmm/signatur-format.md).
//
// Ziel: ein übernommener Server oder eine gestohlene Sitzung bringt keinen fremden Code mehr auf Geräte.
// Skriptversionen und Ad-hoc-Befehle tragen eine WebAuthn-Signatur (ES256) des Technikers; der Agent 2.8
// prüft sie gegen eine offline signierte Vertrauensliste. Der Server prüft jede eingehende Signatur mit
// denselben Schritten (lib/webauthn-verify.js) und nimmt nur an, was das Gerät auch annähme.
//
// Hier liegt alles, was die Routen (signing-routes.js), die Warteschlange (command-queue.js) und die
// Agent-API brauchen:
//   Modus       signedCommands aus der effektiven Richtlinie (off | warn | enforce, Vorgabe off), mindestens
//               aber der offline signierte Mindestmodus der Vertrauensliste (min_mode, effectiveMode)
//   Tor         refusal(): in enforce keine signaturpflichtigen Typen an Agenten < 2.8 (Versionsmatrix),
//               keine unsignierte Skriptversion (Automatik wie Hand) — gateReason/gate
//   Anlegen     enqueue(): Befehlssignatur nötig → awaiting_signature mit Nutzlast (decideCommand),
//               ohne Schlüssel/ohne Signierweg je Modus unsigniert mit Hinweis oder abgelehnt
//   Annehmen    acceptCommandSignature / acceptVersionSignature (vollständige Prüfung, Signaturzähler)
//   Vertrauen   hochgeladene Liste (rmm_trustlist), bei jedem Laden erneut gegen den Release-Schlüssel
//               geprüft; hier widerrufene Schlüssel gelten im Server sofort als widerrufen
//   Schlüssel   Registrierung (lib/webauthn-register.js), Widerruf, Export der unsignierten Liste
//   Aufräumen   awaiting_signature nach 5 Minuten → expired; Sperrprotokoll nach 30 Tagen weg
//   Attention   „n Skripte unsigniert – Automatik ausgesetzt" (enforce), „n unsignierte Befehle in 24 h" (warn)
// Kein Schlüsselmaterial in Protokolle, Ereignisse oder Antworten außer der kid-Kurzform; Nutzlasten
// enthalten nur Hashes, nie Parameter oder Geheimnisse im Klartext.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const verify = require("./webauthn-verify");
const register = require("./webauthn-register");
const commandState = require("../rmm/command-state");
const { appName } = require("@emha/stack-core/app-names");

const MODES = ["off", "warn", "enforce"];
const MODE_RANK = { off: 0, warn: 1, enforce: 2 };
const SIGN_WINDOW_MINUTES = 5;
const MAX_KEYS_PER_USER = 10;
const TRUST_CACHE_MS = 30 * 1000;
// Eine Vertrauensliste darf höchstens so weit in der Zukunft stehen (Review N4; Agent: TrustListStore.FutureTolerance).
const TRUST_FUTURE_MS = 10 * 60 * 1000;
const RELEASE_PEM_FILE = path.join(__dirname, "..", "agent-update-public.pem");
const MODE_WORDS = { off: "aus", warn: "warnen", enforce: "erzwingen" };

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// --- Konfiguration (Tests setzen eigene Werte) -----------------------------------------------------

const state = {
  domain: null, baseUrl: null, releasePem: null, brandName: null,
  trust: { at: 0, value: null },
  challenges: new Map(),
  warned: "",
};

function configure(opts = {}) {
  for (const k of ["domain", "baseUrl", "releasePem", "brandName"]) if (opts[k] !== undefined) state[k] = opts[k];
  invalidateTrust();
  return state;
}

// RP-ID = Basisdomain (DOMAIN); signiert wird auf doku.<DOMAIN> (bzw. PUBLIC_BASE_URL). Kein Hostname im Code.
function rpId() {
  return String(state.domain || process.env.DOMAIN || "localhost").trim().toLowerCase();
}
function originUrl() {
  const base = String(state.baseUrl || process.env.PUBLIC_BASE_URL || `https://doku.${rpId()}`).replace(/\/+$/, "");
  try {
    const u = new URL(base);
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return `https://doku.${rpId()}`;
  }
}
function originHost() {
  try {
    return new URL(originUrl()).host;
  } catch {
    return `doku.${rpId()}`;
  }
}
function brandName() {
  return String(state.brandName || process.env.BRAND_NAME || rpId());
}
function releasePem() {
  if (!state.releasePem) state.releasePem = fs.readFileSync(RELEASE_PEM_FILE, "utf8");
  return state.releasePem;
}

// --- rein: Einordnung, Modus, Entscheidungen ---------------------------------------------------------

// Server oder Domänencontroller? Der Agent liest ProductType (WinNT = Arbeitsplatz) und zählt alles
// Unlesbare als Server. Der Server kennt nur, was der Agent gemeldet hat — deshalb ebenso im Zweifel
// Server: ohne Betriebssystem, „Server" im Namen, Mehrbenutzer-Windows (meldet ProductType ServerNT)
// oder eine Server-Rolle. Weicht das ab, verlangt höchstens der Server eine Signatur, die das Gerät
// nicht braucht — nie umgekehrt.
function serverClass(agent) {
  if (!agent) return true;
  const os = String(agent.os || "").trim();
  if (!os) return true;
  if (/server|multi-session|virtual desktops/i.test(os)) return true;
  return require("./command-guard").isServerAgent(agent);
}

function modeOf(eff) {
  const m = eff && eff.values ? eff.values.signedCommands : undefined;
  return MODES.includes(m) ? m : "off";
}

function strictest(modes) {
  return (modes || []).reduce((acc, m) => (MODES.includes(m) && MODE_RANK[m] > MODE_RANK[acc] ? m : acc), "off");
}

function tooOld(version) {
  return commandState.compareVersions(version || "0.0.0", commandState.SIGNED_MIN_AGENT) < 0;
}

// Tor in command-queue.refusal() — gilt für jeden Weg (Hand, Job, Automatik, Freigabe nach Bedenkzeit).
//   kind "command": in enforce kein signaturpflichtiger Typ an Agenten vor 2.8 (sie prüfen nicht)
//   kind "script":  in enforce keine Skriptversion ohne gültige Signatur (das Gerät lehnte sie ab)
function gateReason({ mode, required, kind, agentVersion, versionSigned = false, versionReason = "" }) {
  if (!required || mode !== "enforce") return null;
  if (tooOld(agentVersion)) {
    return `Agent zu alt für signierte Befehle (${agentVersion || "unbekannt"}, nötig ${commandState.SIGNED_MIN_AGENT}) — im Modus „Signierte Befehle: erzwingen“ bekommt er keine signaturpflichtigen Befehle.`;
  }
  if (kind === "script" && !versionSigned) {
    return `Skriptversion nicht signiert${versionReason ? ` (${versionReason})` : ""} — im Modus „Signierte Befehle: erzwingen“ führt das Gerät sie nicht aus. Version signieren: RMM › RMM-Einstellungen › Automatisierung › Skriptbibliothek.`;
  }
  return null;
}

// CMD-Skripte (Review Welle H). Die Skriptsignatur (Stufe 1) bindet Name, Text und Version — nicht die
// Argumente und Geheimnisse, die der Server mitschickt. PowerShell bekommt sie als Daten (Umgebung bzw.
// benannte Argumente); cmd.exe setzt %EMHA_NAME% dagegen als TEXT in die Zeile und liest sie danach: ein
// Wert mit & | < > ^ " ( ) % ! oder einem Steuerzeichen wäre dort Code. Ohne Befehlssignatur wäre damit jede
// signierte CMD-Version mit Parameter ein Weg für fremden Code. Derselbe Maßstab wie der Agent 2.8
// (Core/SignaturePolicy.cs UnboundCmdArgument), der in „erzwingen" ebenso ablehnt. "" = unbedenklich;
// sonst der Grund — mit dem Parameternamen, nie mit dem Wert (er kann ein Geheimnis sein).
const CMD_UNSAFE = /[&|<>^"()%!\u0000-\u001f]/;
function unboundCmdArgument(language, args, secrets) {
  if (language !== "cmd") return "";
  for (const [what, obj] of [["Argument", args], ["Geheimnis", secrets]]) {
    if (!isObject(obj)) continue;
    for (const [name, value] of Object.entries(obj)) {
      if (typeof value === "string" && CMD_UNSAFE.test(value)) {
        return `CMD-Skript: ${what} „${String(name).slice(0, 40)}“ enthält Zeichen, die cmd.exe als Befehl liest (& | < > ^ " ( ) % ! oder Steuerzeichen). Die Skriptsignatur bindet keine Argumente — im Modus „Signierte Befehle: erzwingen“ läuft das nicht. Wert ändern oder das Skript in PowerShell schreiben.`;
      }
    }
  }
  return "";
}

// Für enqueue() in „erzwingen": Sprache der Skriptversion nachsehen, dann unboundCmdArgument.
async function cmdArgumentRefusal(db, { scriptVersionId, args, secrets }) {
  const id = Number(scriptVersionId);
  if (!Number.isInteger(id) || id <= 0) return "";
  const row = (await db.query(
    `SELECT s.language FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`, [id])).rows[0];
  return row ? unboundCmdArgument(row.language, args, secrets) : "";
}

// Befehlssignatur beim Anlegen (alle signaturpflichtigen Typen außer RUN_SCRIPT). Liefert
//   { action: "none" }                       Modus aus
//   { action: "await", allow: [kid…] }       Befehl wartet auf die Signatur des Technikers
//   { action: "unsigned", notice }           warnen: unsigniert, mit Hinweis (Automatik ohne Hinweis)
//   { action: "refuse", reason, block }      erzwingen: nicht anlegen (block = Automatik, ins Sperrprotokoll)
function decideCommand({ mode, agentVersion, machineGuid, human, capable, usableKeys = [] }) {
  if (mode !== "warn" && mode !== "enforce") return { action: "none" };
  const enforce = mode === "enforce";
  const unsigned = (notice) => ({ action: "unsigned", notice });
  const refuse = (reason, block = false) => ({ action: "refuse", reason, block });
  if (tooOld(agentVersion)) {
    return enforce
      ? refuse(gateReason({ mode, required: true, kind: "command", agentVersion }))
      : unsigned(human ? `Unsigniert gesendet: der Agent (${agentVersion || "unbekannt"}) prüft Signaturen erst ab ${commandState.SIGNED_MIN_AGENT}.` : "");
  }
  if (!verify.normalizeGuid(machineGuid)) {
    return enforce
      ? refuse("Signatur nicht möglich: der Agent hat keine MachineGuid gemeldet — das Gerät kann eine Signatur nicht zuordnen.", !human)
      : unsigned(human ? "Unsigniert gesendet: der Agent hat keine MachineGuid gemeldet." : "");
  }
  if (!human) {
    return enforce
      ? refuse("Automatik: signaturpflichtiger Befehl ohne Signatur — im Modus „Signierte Befehle: erzwingen“ ausgesetzt (nur Bibliotheksskripte mit signierter Version laufen automatisch).", true)
      : unsigned("");
  }
  if (!capable) {
    return enforce
      ? refuse(`Signatur nötig — dieser Weg kann nicht signieren. Bitte am Gerät in der ${appName("doku")} ausführen (Windows Hello oder Sicherheitsschlüssel).`)
      : unsigned("Unsigniert gesendet: dieser Weg kann nicht signieren (Richtlinie „Signierte Befehle: warnen“).");
  }
  if (!usableKeys.length) {
    return enforce
      ? refuse("Signatur nötig: kein Signierschlüssel in der Vertrauensliste. Unter RMM › RMM-Einstellungen › Erweitert › Signierschlüssel einen Schlüssel registrieren und die Vertrauensliste neu signieren lassen.")
      : unsigned("Unsigniert gesendet: du hast keinen Signierschlüssel in der Vertrauensliste (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel).");
  }
  return { action: "await", allow: [...usableKeys] };
}

// --- rein: Nutzlasten (Format §2) -------------------------------------------------------------------

function newNonce() {
  return verify.b64url(crypto.randomBytes(16));
}

const present = (o, name) => Object.prototype.hasOwnProperty.call(o, name) && o[name] !== null && o[name] !== undefined;

// delivered: der Befehl genau so, wie der Agent ihn bekommt (command-queue.deliveryForm). Die Hashes
// entstehen aus derselben Zustellform, die der Agent nachrechnet: params (fehlt: {}), Skripttext,
// entschlüsselte Geheimnisse (fehlen: null).
function commandPayload({ delivered, agent, nonce, notBefore, expiresAt }) {
  const params = present(delivered, "params") ? delivered.params : {};
  const body = isObject(delivered.script) && typeof delivered.script.body === "string" ? delivered.script.body : null;
  return verify.canonicalize({
    agent_id: Number(agent.id),
    command_id: String(delivered.id),
    customer_id: Number(agent.customer_id),
    expires_at: new Date(expiresAt).toISOString(),
    kind: "command",
    machine_guid: verify.normalizeGuid(agent.machine_guid),
    nonce,
    not_before: new Date(notBefore).toISOString(),
    params_sha256: verify.sha256Hex(verify.canonicalize(params)),
    script_sha256: body !== null ? verify.sha256Hex(body) : null,
    secrets_sha256: present(delivered, "secrets") ? verify.sha256Hex(verify.canonicalize(delivered.secrets)) : null,
    type: String(delivered.type),
    v: 1,
  });
}

function scriptPayload({ name, scriptId, body, version }) {
  return verify.canonicalize({
    kind: "script", name: String(name), script_id: Number(scriptId), sha256: verify.sha256Hex(String(body)), v: 1, version: Number(version),
  });
}

// --- rein: Vertrauensliste --------------------------------------------------------------------------

function etagOf(list, sig) {
  return `"${verify.sha256Hex(`${verify.canonicalize(list)}\n${sig}`).slice(0, 32)}"`;
}

// Unsignierter Export (Format §1): alle registrierten Schlüssel, widerrufene mit Zeitpunkt. minMode
// (Review M3): signierter Mindestmodus — nur wenn strenger als „off“ als Feld min_mode in der Liste
// (fehlt das Feld, gilt „off“; so bleibt der Export ohne Mindestmodus genau wie bisher).
function buildTrustlist(rows, { rpId: rp = rpId(), now = new Date(), minMode = "off" } = {}) {
  const sorted = [...rows].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || String(a.kid).localeCompare(String(b.kid)));
  return {
    v: 1,
    rp_id: rp,
    generated_at: new Date(now).toISOString(),
    ...(minMode && minMode !== "off" ? { min_mode: minMode } : {}),
    keys: sorted.map((r) => ({
      kid: r.kid, user: r.username, alg: "ES256", spki: r.spki, name: r.name,
      created_at: new Date(r.created_at).toISOString(),
      revoked_at: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    })),
  };
}

// --- rein: Anzeige --------------------------------------------------------------------------------
// keys: Map kid → { name, active }. Das Ergebnisfeld des Geräts wird immer gespeichert, aber erst ab
// „warnen" gezeigt (Festlegung §7.8).
function displayOf(row, keys) {
  const kid = row.signature_kid || null;
  const key = kid && keys ? keys.get(kid) : null;
  const mode = MODES.includes(row.signature_mode) ? row.signature_mode : "off";
  const state = mode !== "off" && verify.CLASSES.includes(row.signature_state) ? row.signature_state : null;
  return {
    required: Boolean(row.signature_required),
    mode,
    state,
    stateWord: state ? verify.describe(state) : null,
    signed: Boolean(kid),
    signedBy: kid ? row.signed_by || null : null,
    keyName: key ? key.name : null,
    keyActive: key ? Boolean(key.active) : null,
  };
}

// --- Vertrauensliste aus der Datenbank ---------------------------------------------------------------

function invalidateTrust() {
  state.trust = { at: 0, value: null };
}

// Die geltende Liste: jüngstes generated_at. Bei jedem Laden erneut gegen den Release-Schlüssel geprüft —
// eine von Hand eingefügte oder veränderte Zeile zählt nie (dann: keine Liste).
async function loadTrust(db, { fresh = false } = {}) {
  if (!fresh && state.trust.value && Date.now() - state.trust.at < TRUST_CACHE_MS) return state.trust.value;
  const row = (await db.query(
    `SELECT * FROM rmm_trustlist ORDER BY generated_at DESC, id DESC LIMIT 1`)).rows[0] || null;
  let value = { row: null, list: null, etag: null };
  if (row) {
    const r = verify.verifyTrustlist({ trustlist: row.body, sig: row.sig, signed_at: row.signed_at }, releasePem());
    if (r.ok && r.list.rpId === rpId()) {
      value = { row, list: r.list, etag: row.etag };
    } else {
      const why = r.ok ? `rp_id ${r.list.rpId} statt ${rpId()}` : r.error;
      if (state.warned !== `${row.id}:${why}`) {
        state.warned = `${row.id}:${why}`;
        console.error(`Signierte Befehle: gespeicherte Vertrauensliste #${row.id} ungültig (${why}) — es gilt keine Liste.`);
      }
      value = { row, list: null, etag: null, invalid: why };
    }
  }
  state.trust = { at: Date.now(), value };
  return value;
}

async function currentEtag(db) {
  try {
    return (await loadTrust(db)).etag || null;
  } catch {
    return null;
  }
}

// Signierter Mindestmodus der geltenden Vertrauensliste (Review M3, Format §1 min_mode): „off“ ohne gültige
// Liste oder ohne Feld. Die Agenten 2.8 rechnen genauso (CommandRunner.CheckSignature) — der Server richtet
// Tor, Automatik und Anzeige danach, damit er nichts anlegt, was das Gerät ablehnt.
async function trustMinMode(db) {
  const { list } = await loadTrust(db);
  return list && MODES.includes(list.minMode) ? list.minMode : "off";
}

// Wirksamer Modus = der strengere von Richtlinie (modeOf) und Mindestmodus der Vertrauensliste.
async function effectiveMode(db, eff) {
  return strictest([modeOf(eff), await trustMinMode(db)]);
}

// Sicht des Servers: hochgeladene Liste, dazu alles, was hier widerrufen ist (sofort wirksam; die
// Agenten erfahren es mit der nächsten signierten Liste).
async function serverTrust(db) {
  const { list } = await loadTrust(db);
  if (!list) return null;
  const kids = list.keys.map((k) => k.kid);
  if (!kids.length) return list;
  const revoked = (await db.query(
    `SELECT kid FROM rmm_signing_keys WHERE kid = ANY($1::text[]) AND revoked_at IS NOT NULL`, [kids])).rows.map((r) => r.kid);
  return verify.withRevoked(list, revoked);
}

// Schlüssel dieses Benutzers, mit denen er jetzt signieren kann: hier aktiv UND aktiv in der Liste.
async function usableKeys(db, username, trust = undefined) {
  const t = trust === undefined ? await serverTrust(db) : trust;
  if (!t || !username) return [];
  const rows = (await db.query(
    `SELECT kid FROM rmm_signing_keys WHERE username = $1 AND revoked_at IS NULL ORDER BY created_at`, [username])).rows;
  return rows.map((r) => r.kid).filter((kid) => {
    const k = verify.trustFind(t, kid);
    return k && k.active;
  });
}

// Gilt die Signatur einer Skriptversion? Geprüft wurde sie vollständig beim Annehmen; hier zählt, ob
// ihr Schlüssel noch aktiv ist (Liste und Server).
async function versionSignatureState(db, versionId, trust = undefined) {
  const v = Number.isInteger(Number(versionId)) && Number(versionId) > 0
    ? (await db.query(`SELECT id, signature, signature_kid, signed_by FROM rmm_script_versions WHERE id = $1`, [Number(versionId)])).rows[0]
    : null;
  if (!v) return { signed: false, reason: "Version unbekannt" };
  if (!v.signature || !v.signature_kid) return { signed: false, reason: "keine Signatur" };
  const t = trust === undefined ? await serverTrust(db) : trust;
  if (!t) return { signed: false, reason: "keine gültige Vertrauensliste", kid: v.signature_kid };
  const k = verify.trustFind(t, v.signature_kid);
  if (!k || !k.active) return { signed: false, reason: "Schlüssel widerrufen oder nicht in der Vertrauensliste", kid: v.signature_kid };
  return { signed: true, kid: v.signature_kid, signedBy: v.signed_by || null };
}

// Für refusal(): Pflicht, Modus und Tor-Entscheidung zu einem Befehl. effOf liefert die effektive
// Richtlinie (einmal je Aufruf geladen).
async function gate(db, { agent, type, params = {}, effOf }) {
  const required = commandState.signatureRequired(type, serverClass(agent));
  if (!required) return { required: false, mode: "off", kind: commandState.signatureKind(type), refuse: null };
  // Wirksamer Modus: Richtlinie oder signierter Mindestmodus der Vertrauensliste, der strengere (Review M3).
  const mode = await effectiveMode(db, await effOf());
  const kind = commandState.signatureKind(type);
  let vs = { signed: false };
  if (kind === "script" && mode !== "off") vs = await versionSignatureState(db, params && params.versionId);
  const refuse = gateReason({ mode, required, kind, agentVersion: agent.agent_version, versionSigned: vs.signed, versionReason: vs.reason });
  return { required, mode, kind, refuse, versionKid: vs.signed ? vs.kid : null, versionSignedBy: vs.signed ? vs.signedBy : null };
}

// Sperrprotokoll der Automatik (Attention „n Skripte unsigniert – Automatik ausgesetzt"). Wirft nie.
async function recordBlock(db, { customerId, kind, ref, scriptVersionId = null, source, reason }) {
  try {
    await db.query(
      `INSERT INTO rmm_signature_blocks (customer_id, kind, ref, script_version_id, source, last_reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (customer_id, kind, ref, source) DO UPDATE
         SET attempts = rmm_signature_blocks.attempts + 1, last_at = now(), last_reason = EXCLUDED.last_reason`,
      [customerId, kind, String(ref), scriptVersionId, String(source || "automation").slice(0, 40), String(reason || "").slice(0, 300)]);
  } catch (err) {
    console.error("Signierte Befehle: Sperrprotokoll:", err.message);
  }
}

// Strengster Modus, der für eine Skriptbibliothek gilt: globale Skripte → alle Ebenen, kundeneigene →
// Global, Rollen und die Ebenen dieses Kunden (Standorte, Geräte eingeschlossen).
async function libraryMode(db, customerId = null) {
  const { rows } = await db.query(
    `SELECT DISTINCT p.settings->>'signedCommands' AS m
       FROM rmm_policies p
       LEFT JOIN locations l ON l.id = p.location_id
       LEFT JOIN general_devices d ON d.id = p.general_device_id
      WHERE p.settings ? 'signedCommands'
        AND ($1::int IS NULL OR p.scope IN ('global', 'role') OR COALESCE(p.customer_id, l.customer_id, d.customer_id) = $1)`,
    [customerId]);
  return strictest([...rows.map((r) => r.m), await trustMinMode(db)]);
}

// Wie viele Schlüssel tragen „erzwingen"? Aktiv in der hochgeladenen Liste UND hier nicht widerrufen.
async function enforceKeyCount(db) {
  const t = await serverTrust(db);
  return t ? t.keys.filter((k) => k.active).length : 0;
}

function identityOf(agent) {
  return { agentId: agent.id, customerId: agent.customer_id, machineGuid: agent.machine_guid };
}

// Nutzlast eines eben angelegten Befehls im Zustand awaiting_signature (command-queue.enqueue).
async function prepareAwaiting(db, { id, agent, notBefore = new Date() }) {
  const row = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [id])).rows[0];
  const delivered = await require("../rmm/command-queue").deliveryForm(db, row);
  const payload = commandPayload({ delivered, agent, nonce: newNonce(), notBefore, expiresAt: row.expires_at });
  await db.query(`UPDATE rmm_commands SET signature_payload = $2 WHERE id = $1`, [id, payload]);
  return payload;
}

// Antwort der anlegenden Route (202): result ist, was die Route ohne Signatur geantwortet hätte.
function awaitingResponse(out, result = {}) {
  return { status: "awaiting_signature", id: out.id, signing: out.signing, result: { ...result, status: "awaiting_signature" } };
}

// Vom Browser gesetzt (doku/public/app.js api(), nur wo WebAuthn verfügbar ist). Andere Wege (Assistent,
// API, Automatik) können nicht signieren.
function contextFrom(req, currentUser) {
  return { user: currentUser(req), capable: String(req.get("X-Doku-Sign") || "") === "1" };
}

// --- Ereignis und Verlauf ---------------------------------------------------------------------------

async function noteRejected(db, { agent, command = null, cls, reason, kid = "", by = "server", logAudit = null, actor = "system", subject = "" }) {
  if (logAudit) {
    await logAudit(db, {
      customerId: agent ? agent.customer_id : undefined, entityType: command ? "rmm_commands" : "rmm_scripts",
      entityName: agent ? agent.hostname : subject, action: "signature-rejected",
      agentId: agent ? agent.id : undefined, deviceId: agent && agent.general_device_id ? agent.general_device_id : undefined,
      detail: `${by === "agent" ? "Gerät" : "Server"}: ${cls} (${verify.describe(cls)})${reason ? ` — ${reason}` : ""}${command ? ` · ${command.type} (${String(command.id).slice(0, 8)})` : ""}${subject && !agent ? ` · ${subject}` : ""}${kid ? ` · Schlüssel ${verify.shortKid(kid)}…` : ""}`.slice(0, 1000),
      actor, result: "denied",
    }).catch((err) => console.error("audit:", err.message));
  }
  if (agent) {
    require("./doku-events").signatureRejected(db, agent, { cls, by, type: command ? command.type : "" }).catch(() => {});
  }
}

// Das Gerät hat in „erzwingen" abgelehnt (Ergebnis failed, Exitcode 7, „Signatur: <Klasse> — <Grund>").
async function noteAgentRejection(db, { agent, command, cls, reason = "", logAudit = null }) {
  const why = String(reason || "").replace(/^Signatur:\s*\S+\s*—\s*/, "").slice(0, 300);
  await noteRejected(db, { agent, command, cls, reason: why, by: "agent", logAudit, actor: "agent" });
}

function rejection(cls, reason) {
  return { status: 400, cls, reason, error: `Signatur abgelehnt: ${verify.describe(cls)} — ${reason}` };
}

// Signaturzähler fortschreiben (atomar gegen den gelesenen Stand). Rückschritt: Schlüssel sperren.
async function lockKeyForCounter(db, key, reason, { logAudit = null } = {}) {
  const r = await db.query(
    `UPDATE rmm_signing_keys SET revoked_at = now(), revoked_by = 'system', revoked_reason = $2
      WHERE id = $1 AND revoked_at IS NULL RETURNING id`, [key.id, `Signaturzähler rückwärts — Verdacht auf kopierten Schlüssel (${reason})`.slice(0, 300)]);
  invalidateTrust();
  if (r.rowCount && logAudit) {
    await logAudit(db, {
      entityType: "rmm_signing_keys", entityName: key.name, action: "signing-key-revoked",
      detail: `Automatisch gesperrt: ${reason} · Schlüssel ${verify.shortKid(key.kid)}… von ${key.username}. Vertrauensliste neu exportieren, signieren und hochladen.`,
      actor: "system", result: "error",
    }).catch(() => {});
  }
}

// --- Befehlssignatur annehmen (POST /api/commands/:id/signature) -------------------------------------
async function acceptCommandSignature(db, { commandId, user, signature, logAudit = null, now = new Date() }) {
  if (!isObject(signature)) return { status: 400, error: "Signaturobjekt fehlt." };
  if (JSON.stringify(signature).length > 16384) return { status: 400, error: "Signaturobjekt zu groß." };
  const cmd = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [commandId])).rows[0];
  if (!cmd) return { status: 404, error: "Befehl nicht gefunden." };
  if (cmd.created_by !== user) return { status: 403, error: "Signieren kann nur, wer den Befehl angelegt hat." };
  if (cmd.status !== "awaiting_signature") return { status: 409, error: `Der Befehl wartet nicht (mehr) auf eine Signatur (${cmd.status}).`, commandStatus: cmd.status };
  if (now - new Date(cmd.created_at) > SIGN_WINDOW_MINUTES * 60000) {
    await expireOne(db, cmd.id);
    return { status: 409, error: `Das Signierfenster (${SIGN_WINDOW_MINUTES} Minuten) ist abgelaufen — Befehl neu anlegen.`, commandStatus: "expired" };
  }
  const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [cmd.agent_id])).rows[0];
  if (!agent) return { status: 404, error: "Agent nicht gefunden." };
  const kid = verify.normalizeId(signature.kid);
  const reject = async (cls, reason) => {
    await noteRejected(db, { agent, command: cmd, cls, reason, kid, logAudit, actor: user });
    return rejection(cls, reason);
  };
  if (typeof signature.payload !== "string" || signature.payload !== cmd.signature_payload) {
    return reject("mismatch", "Nutzlast weicht von der ausgegebenen ab");
  }
  const key = kid ? (await db.query(`SELECT * FROM rmm_signing_keys WHERE kid = $1`, [kid])).rows[0] : null;
  if (!key) return reject("unknown_key", "Schlüssel ist hier nicht registriert");
  if (key.username !== user) return reject("unknown_key", "Schlüssel gehört einem anderen Benutzer");
  if (key.revoked_at) return reject("unknown_key", "Schlüssel ist widerrufen");
  const trust = await serverTrust(db);
  const delivered = await require("../rmm/command-queue").deliveryForm(db, cmd);
  const res = verify.verifyCommand({ ...delivered, signature }, identityOf(agent), trust, now, { originHost: originHost() });
  if (res.cls !== "ok") return reject(res.cls, res.reason);
  const sc = verify.signCountCheck(key.sign_count, verify.authCounter(verify.b64Decode(signature.authenticator_data, 1024)));
  if (!sc.ok) {
    if (sc.regression) await lockKeyForCounter(db, key, sc.reason, { logAudit });
    return reject("invalid", sc.reason);
  }

  // Bedenkzeit (lib/rmm-hold.js) erst jetzt: ein Antrag entsteht nur für einen signierten Befehl.
  const rmmHold = require("./rmm-hold");
  const risk = await rmmHold.decideCommand(db, { agent, type: cmd.type, params: cmd.params || {}, source: cmd.source || "manual" });
  const own = typeof db.connect === "function" && typeof db.release !== "function";
  const conn = own ? await db.connect() : db;
  let updated;
  let hold = null;
  try {
    if (own) await conn.query("BEGIN");
    const k = await conn.query(
      `UPDATE rmm_signing_keys SET sign_count = $2, last_used_at = now()
        WHERE id = $1 AND sign_count = $3 AND revoked_at IS NULL RETURNING id`, [key.id, sc.next, key.sign_count]);
    if (!k.rowCount) throw Object.assign(new Error("Schlüssel wurde gleichzeitig verwendet oder widerrufen — bitte erneut signieren."), { status: 409 });
    updated = (await conn.query(
      `UPDATE rmm_commands
          SET signature = $2::jsonb, signature_kid = $3, signed_by = $4, signed_at = now(), signature_payload = NULL,
              status = $5
        WHERE id = $1 AND status = 'awaiting_signature' RETURNING *`,
      [cmd.id, JSON.stringify(signature), res.kid, user, risk ? "held" : "queued"])).rows[0];
    if (!updated) throw Object.assign(new Error("Der Befehl wurde in der Zwischenzeit geändert (abgebrochen oder abgelaufen)."), { status: 409 });
    if (risk) {
      const def = commandState.commandDef(cmd.type);
      ({ hold } = await rmmHold.createHold(conn, {
        kind: "command", customerId: agent.customer_id, commandId: cmd.id, agentId: agent.id, riskClass: risk.riskClass,
        summary: `${def ? def.label : cmd.type} auf ${agent.hostname}`, detail: { type: cmd.type, hostname: agent.hostname }, requestedBy: user,
      }, { logAudit }));
    }
    if (own) await conn.query("COMMIT");
  } catch (err) {
    if (own) await conn.query("ROLLBACK").catch(() => {});
    if (err.status) return { status: err.status, error: err.message };
    throw err;
  } finally {
    if (own) conn.release();
  }
  if (logAudit) {
    await logAudit(db, {
      customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname, action: "command-signed",
      agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `${cmd.type} (${String(cmd.id).slice(0, 8)}) signiert mit Schlüssel „${key.name}“ (${verify.shortKid(key.kid)}…)${risk ? " — Bedenkzeit läuft" : ""}`,
      actor: user,
    });
  }
  if (!risk) require("./command-bus").notifyAgent(agent.id);
  return { status: 200, ok: true, command: updated, held: hold ? rmmHold.heldResponse(hold) : null };
}

// Nur im Modus „warnen": den wartenden Befehl ohne Signatur freigeben (der Techniker hat das
// Signieren abgebrochen und will trotzdem senden). In „erzwingen" nie.
async function releaseUnsigned(db, { commandId, user, logAudit = null }) {
  const cmd = (await db.query(`SELECT * FROM rmm_commands WHERE id = $1`, [commandId])).rows[0];
  if (!cmd) return { status: 404, error: "Befehl nicht gefunden." };
  if (cmd.created_by !== user) return { status: 403, error: "Freigeben kann nur, wer den Befehl angelegt hat." };
  if (cmd.status !== "awaiting_signature") return { status: 409, error: `Der Befehl wartet nicht (mehr) auf eine Signatur (${cmd.status}).` };
  const agent = (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [cmd.agent_id])).rows[0];
  if (!agent) return { status: 404, error: "Agent nicht gefunden." };
  const mode = await effectiveMode(db, await require("../rmm/policy-store").effectiveForAgent(db, agent));
  if (mode !== "warn") return { status: 409, error: `Ohne Signatur geht es nur im Modus „warnen“ — hier gilt „${MODE_WORDS[mode]}“.` };
  const rmmHold = require("./rmm-hold");
  const risk = await rmmHold.decideCommand(db, { agent, type: cmd.type, params: cmd.params || {}, source: cmd.source || "manual" });
  const own = typeof db.connect === "function" && typeof db.release !== "function";
  const conn = own ? await db.connect() : db;
  let hold = null;
  let updated;
  try {
    if (own) await conn.query("BEGIN");
    updated = (await conn.query(
      `UPDATE rmm_commands SET status = $2, signature_payload = NULL WHERE id = $1 AND status = 'awaiting_signature' RETURNING *`,
      [cmd.id, risk ? "held" : "queued"])).rows[0];
    if (!updated) throw Object.assign(new Error("Der Befehl wurde in der Zwischenzeit geändert."), { status: 409 });
    if (risk) {
      const def = commandState.commandDef(cmd.type);
      ({ hold } = await rmmHold.createHold(conn, {
        kind: "command", customerId: agent.customer_id, commandId: cmd.id, agentId: agent.id, riskClass: risk.riskClass,
        summary: `${def ? def.label : cmd.type} auf ${agent.hostname}`, detail: { type: cmd.type, hostname: agent.hostname }, requestedBy: user,
      }, { logAudit }));
    }
    if (own) await conn.query("COMMIT");
  } catch (err) {
    if (own) await conn.query("ROLLBACK").catch(() => {});
    if (err.status) return { status: err.status, error: err.message };
    throw err;
  } finally {
    if (own) conn.release();
  }
  if (logAudit) {
    await logAudit(db, {
      customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname, action: "command-unsigned",
      agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: `${cmd.type} (${String(cmd.id).slice(0, 8)}) ohne Signatur freigegeben (Richtlinie „Signierte Befehle: warnen“)`, actor: user,
    });
  }
  if (!risk) require("./command-bus").notifyAgent(agent.id);
  return { status: 200, ok: true, command: updated, held: hold ? rmmHold.heldResponse(hold) : null };
}

// --- Skriptversionen ---------------------------------------------------------------------------------

async function versionRow(db, scriptId, version) {
  return (await db.query(
    `SELECT v.*, s.name AS script_name, s.customer_id AS script_customer_id, s.archived_at
       FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id
      WHERE v.script_id = $1 AND v.version = $2`, [scriptId, version])).rows[0] || null;
}

// Was der Browser zum Signieren einer Version braucht (auch direkt nach dem Veröffentlichen).
async function versionSigning(db, { scriptId, version, user, row = null }) {
  const v = row || (await versionRow(db, scriptId, version));
  if (!v) return null;
  const allow = await usableKeys(db, user);
  if (!allow.length) return { payload: null, allowCredentials: [], rpId: rpId() };
  return {
    kind: "script", scriptId: v.script_id, version: v.version,
    payload: scriptPayload({ name: v.script_name, scriptId: v.script_id, body: v.body, version: v.version }),
    rpId: rpId(), allowCredentials: allow,
  };
}

async function acceptVersionSignature(db, { scriptId, version, user, signature, logAudit = null, now = new Date() }) {
  if (!isObject(signature)) return { status: 400, error: "Signaturobjekt fehlt." };
  if (JSON.stringify(signature).length > 16384) return { status: 400, error: "Signaturobjekt zu groß." };
  const v = await versionRow(db, scriptId, version);
  if (!v) return { status: 404, error: "Skriptversion nicht gefunden." };
  if (v.archived_at) return { status: 409, error: "Das Skript ist archiviert." };
  const subject = `${v.script_name} v${v.version}`;
  const kid = verify.normalizeId(signature.kid);
  const reject = async (cls, reason) => {
    await noteRejected(db, { agent: null, cls, reason, kid, logAudit, actor: user, subject });
    return rejection(cls, reason);
  };
  const expected = scriptPayload({ name: v.script_name, scriptId: v.script_id, body: v.body, version: v.version });
  if (v.sha256 !== verify.sha256Hex(v.body)) return { status: 409, error: "Gespeicherte Prüfsumme passt nicht zum Skripttext — bitte melden." };
  if (typeof signature.payload !== "string" || signature.payload !== expected) return reject("mismatch", "Nutzlast passt nicht zu dieser Version (Name, Text oder Nummer)");
  const key = kid ? (await db.query(`SELECT * FROM rmm_signing_keys WHERE kid = $1`, [kid])).rows[0] : null;
  if (!key) return reject("unknown_key", "Schlüssel ist hier nicht registriert");
  if (key.username !== user) return reject("unknown_key", "Schlüssel gehört einem anderen Benutzer");
  if (key.revoked_at) return reject("unknown_key", "Schlüssel ist widerrufen");
  const trust = await serverTrust(db);
  const probe = { id: "skriptversion", type: "RUN_SCRIPT", params: {}, script: { body: v.body, scriptId: v.script_id, version: v.version }, script_signature: signature };
  const res = verify.verifyCommand(probe, null, trust, now, { originHost: originHost() });
  if (res.cls !== "ok") return reject(res.cls, res.reason);
  const sc = verify.signCountCheck(key.sign_count, verify.authCounter(verify.b64Decode(signature.authenticator_data, 1024)));
  if (!sc.ok) {
    if (sc.regression) await lockKeyForCounter(db, key, sc.reason, { logAudit });
    return reject("invalid", sc.reason);
  }
  const own = typeof db.connect === "function" && typeof db.release !== "function";
  const conn = own ? await db.connect() : db;
  try {
    if (own) await conn.query("BEGIN");
    const k = await conn.query(
      `UPDATE rmm_signing_keys SET sign_count = $2, last_used_at = now() WHERE id = $1 AND sign_count = $3 AND revoked_at IS NULL RETURNING id`,
      [key.id, sc.next, key.sign_count]);
    if (!k.rowCount) throw Object.assign(new Error("Schlüssel wurde gleichzeitig verwendet oder widerrufen — bitte erneut signieren."), { status: 409 });
    await conn.query(
      `UPDATE rmm_script_versions SET signature = $2::jsonb, signature_kid = $3, signed_by = $4, signed_at = now() WHERE id = $1`,
      [v.id, JSON.stringify(signature), res.kid, user]);
    if (own) await conn.query("COMMIT");
  } catch (err) {
    if (own) await conn.query("ROLLBACK").catch(() => {});
    if (err.status) return { status: err.status, error: err.message };
    throw err;
  } finally {
    if (own) conn.release();
  }
  if (logAudit) {
    await logAudit(db, {
      customerId: v.script_customer_id || undefined, entityType: "rmm_scripts", entityName: v.script_name, action: "version-signed",
      detail: `Version ${v.version} (${v.sha256.slice(0, 12)}…) signiert mit Schlüssel „${key.name}“ (${verify.shortKid(key.kid)}…)${v.signature ? " — vorherige Signatur ersetzt" : ""}`,
      actor: user,
    });
  }
  return { status: 200, ok: true, scriptId: v.script_id, version: v.version, signedBy: user, keyName: key.name };
}

// --- Schlüssel registrieren und widerrufen ---------------------------------------------------------

function sweepChallenges(now = Date.now()) {
  for (const [k, e] of state.challenges) if (e.expires < now) state.challenges.delete(k);
  while (state.challenges.size > 5000) state.challenges.delete(state.challenges.keys().next().value);
}

// Einmalige Challenge, 5 Minuten gültig, an Benutzer und Zweck gebunden (Spec H2: einmalig, befristet).
function issueChallenge(user, purpose, ttlMs = SIGN_WINDOW_MINUTES * 60000) {
  sweepChallenges();
  const c = crypto.randomBytes(32);
  state.challenges.set(verify.b64url(c), { user, purpose, expires: Date.now() + ttlMs });
  return c;
}

function takeChallenge(b64, user, purpose) {
  const key = verify.normalizeId(b64, 64);
  const e = key ? state.challenges.get(key) : null;
  if (key) state.challenges.delete(key);
  if (!e || e.user !== user || e.purpose !== purpose || e.expires < Date.now()) return null;
  return verify.b64Decode(key, 64);
}

const NAME_RE = /^[^\u0000-\u001f\u007f]{1,80}$/;
function checkKeyName(name) {
  const n = String(name ?? "").trim();
  if (!n) return { error: "Bitte einen Namen für den Schlüssel angeben (z. B. „Arbeitsplatz – Windows Hello“)." };
  if (!NAME_RE.test(n)) return { error: "Name: höchstens 80 Zeichen, ohne Steuerzeichen." };
  return { name: n };
}

async function registrationOptions(db, { user, displayName = "" }) {
  const existing = (await db.query(`SELECT kid, revoked_at FROM rmm_signing_keys WHERE username = $1`, [user])).rows;
  const active = existing.filter((r) => !r.revoked_at).length;
  if (active >= MAX_KEYS_PER_USER) return { status: 409, error: `Höchstens ${MAX_KEYS_PER_USER} aktive Schlüssel je Benutzer — erst einen widerrufen.` };
  const challenge = issueChallenge(user, "register");
  return {
    status: 200,
    publicKey: register.creationOptions({ rpId: rpId(), rpName: brandName(), username: user, displayName, challenge, exclude: existing.map((r) => r.kid) }),
  };
}

async function finishRegistration(db, { user, name, clientDataJSON, attestationObject, rawId, logAudit = null }) {
  const n = checkKeyName(name);
  if (n.error) return { status: 400, error: n.error };
  const cd = verify.b64Decode(String(clientDataJSON || ""), 4096);
  const att = verify.b64Decode(String(attestationObject || ""), 8192);
  const raw = rawId ? verify.b64Decode(String(rawId), 1024) : null;
  if (!cd || !att) return { status: 400, error: "Antwort des Authenticators fehlt oder ist kein base64url." };
  let challengeText = "";
  try {
    const parsed = JSON.parse(cd.toString("utf8"));
    challengeText = typeof parsed.challenge === "string" ? parsed.challenge : "";
  } catch {
    return { status: 400, error: "clientDataJSON ist kein JSON." };
  }
  const challenge = takeChallenge(challengeText, user, "register");
  if (!challenge) return { status: 400, error: "Anfrage abgelaufen oder unbekannt — bitte „Schlüssel hinzufügen“ erneut starten." };
  const r = register.verifyRegistration({ clientDataJSON: cd, attestationObject: att, challenge, rpId: rpId(), origin: originUrl(), rawId: raw });
  if (!r.ok) return { status: 400, error: `Schlüssel nicht angenommen: ${r.error}` };
  let row;
  try {
    row = (await db.query(
      `INSERT INTO rmm_signing_keys (username, kid, spki, name, aaguid, sign_count) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, username, kid, name, aaguid, created_at, revoked_at, last_used_at`,
      [user, r.kid, r.spki, n.name, r.aaguid, r.signCount])).rows[0];
  } catch (err) {
    if (err.code === "23505") return { status: 409, error: "Dieser Schlüssel ist schon registriert." };
    throw err;
  }
  if (logAudit) {
    await logAudit(db, {
      entityType: "rmm_signing_keys", entityName: n.name, action: "signing-key-added",
      detail: `Signierschlüssel „${n.name}“ (${verify.shortKid(r.kid)}…, ${r.fmt}) für ${user} registriert — gilt für Agenten erst mit der nächsten signierten Vertrauensliste.`,
      actor: user,
    });
  }
  return { status: 200, key: row };
}

async function revokeKey(db, { id, user, admin = false, reason = "", logAudit = null }) {
  const key = (await db.query(`SELECT * FROM rmm_signing_keys WHERE id = $1`, [id])).rows[0];
  if (!key) return { status: 404, error: "Schlüssel nicht gefunden." };
  if (key.username !== user && !admin) return { status: 403, error: "Widerrufen kann nur der Besitzer oder ein Admin." };
  if (key.revoked_at) return { status: 409, error: "Der Schlüssel ist schon widerrufen." };
  const why = String(reason || "").trim().slice(0, 300) || (key.username === user ? "vom Besitzer widerrufen" : "von einem Admin widerrufen");
  const r = await db.query(
    `UPDATE rmm_signing_keys SET revoked_at = now(), revoked_by = $2, revoked_reason = $3 WHERE id = $1 AND revoked_at IS NULL
     RETURNING id, revoked_at`, [id, user, why]);
  if (!r.rowCount) return { status: 409, error: "Der Schlüssel ist schon widerrufen." };
  invalidateTrust();
  if (logAudit) {
    await logAudit(db, {
      entityType: "rmm_signing_keys", entityName: key.name, action: "signing-key-revoked",
      detail: `Signierschlüssel „${key.name}“ (${verify.shortKid(key.kid)}…) von ${key.username} widerrufen: ${why}. Im Server sofort ungültig; Agenten erst nach dem Hochladen einer neu signierten Vertrauensliste.`,
      actor: user,
    });
  }
  return { status: 200, ok: true, revokedAt: r.rows[0].revoked_at };
}

// --- Vertrauensliste exportieren und hochladen ------------------------------------------------------

// minMode (Review M3): signierter Mindestmodus für alle Agenten. Ablehnend geprüft: nur off|warn|enforce,
// „erzwingen“ nur mit mindestens zwei aktiven Schlüsseln (Zweitschlüssel-Prinzip wie in der Richtlinie).
// Liefert { status, error } oder { status: 200, list }.
async function exportTrustlist(db, { now = new Date(), minMode = "off" } = {}) {
  if (!MODES.includes(minMode)) return { status: 400, error: "Mindestmodus: nur „aus“, „warnen“ oder „erzwingen“." };
  const rows = (await db.query(`SELECT kid, username, spki, name, created_at, revoked_at FROM rmm_signing_keys ORDER BY created_at, id`)).rows;
  const active = rows.filter((r) => !r.revoked_at).length;
  if (minMode === "enforce" && active < 2) {
    return { status: 400, error: `Mindestmodus „erzwingen“ braucht mindestens zwei aktive Schlüssel (jetzt: ${active}) — sonst sperrt ein verlorener Schlüssel jedes Gerät. Zweiten Schlüssel registrieren oder zunächst „warnen“ wählen.` };
  }
  return { status: 200, list: buildTrustlist(rows, { rpId: rpId(), now, minMode }) };
}

// signed: { trustlist, sig, signed_at } (Objekt, wie sign-trustlist.mjs es schreibt).
async function uploadTrustlist(db, { signed, user, logAudit = null, now = new Date() }) {
  const r = verify.verifyTrustlist(signed, releasePem());
  if (!r.ok) return { status: 400, error: `Vertrauensliste abgelehnt: ${r.error}.` };
  const list = r.list;
  if (list.rpId !== rpId()) return { status: 400, error: `Vertrauensliste abgelehnt: rp_id ${list.rpId} gehört nicht zu dieser Installation (${rpId()}).` };
  // Stand in der Zukunft (Review N4): eine solche Liste ließe die Agenten jede spätere, echte Liste als
  // „älter“ ablehnen (Rückspielschutz) — ein Widerruf käme nicht mehr an. Der Export setzt die Serverzeit.
  if (list.generatedAt.getTime() > now.getTime() + TRUST_FUTURE_MS) {
    return { status: 400, error: `Vertrauensliste abgelehnt: Stand ${list.generatedAt.toISOString()} liegt in der Zukunft — Liste neu exportieren und signieren.` };
  }
  if (list.minMode === "enforce" && list.keys.filter((k) => k.active).length < 2) {
    return { status: 400, error: "Vertrauensliste abgelehnt: Mindestmodus „erzwingen“ braucht mindestens zwei aktive Schlüssel in der Liste." };
  }
  const raw = signed.trustlist;
  const rawKeys = Array.isArray(raw.keys) ? raw.keys : [];
  const foreign = rawKeys.filter((k) => !k || k.alg !== "ES256");
  if (foreign.length) return { status: 400, error: "Vertrauensliste abgelehnt: ein Eintrag ist kein ES256-Schlüssel — Format v1 kennt nur ES256." };
  const cur = await loadTrust(db, { fresh: true });
  if (cur.list && list.generatedAt < cur.list.generatedAt) {
    return { status: 409, error: `Vertrauensliste abgelehnt: Stand ${list.generatedAt.toISOString()} ist älter als der geltende (${cur.list.generatedAt.toISOString()}) — Agenten lehnten sie als Rückspiel ab.` };
  }
  // Gleicher Stand, anderer Inhalt (Review M3): zwischen zwei so signierten Listen könnte ein übernommener
  // Server hin und her schalten (z. B. auf den schwächeren Mindestmodus). Jeder Export hat einen eigenen
  // Stand; dieselbe Liste noch einmal signiert (anderer sig, gleicher Inhalt) bleibt erlaubt. Agent: ebenso.
  if (cur.list && list.generatedAt.getTime() === cur.list.generatedAt.getTime() && verify.canonicalize(raw) !== verify.canonicalize(cur.row.body)) {
    return { status: 409, error: "Vertrauensliste abgelehnt: gleicher Stand wie die geltende, aber anderer Inhalt — Liste neu exportieren und signieren." };
  }
  const kids = list.keys.map((k) => k.kid);
  const known = new Map((await db.query(
    `SELECT kid, spki, revoked_at FROM rmm_signing_keys WHERE kid = ANY($1::text[])`, [kids])).rows.map((x) => [x.kid, x]));
  for (const k of list.keys) {
    const db1 = known.get(k.kid);
    if (!db1) return { status: 400, error: `Vertrauensliste abgelehnt: Schlüssel ${verify.shortKid(k.kid)}… ist hier nicht registriert (unbekannte kid).` };
    if (Buffer.from(db1.spki, "base64").compare(k.spki) !== 0) return { status: 400, error: `Vertrauensliste abgelehnt: Schlüssel ${verify.shortKid(k.kid)}… passt nicht zur Registrierung.` };
    if (k.active && db1.revoked_at) {
      return { status: 400, error: `Vertrauensliste abgelehnt: Schlüssel ${verify.shortKid(k.kid)}… ist hier widerrufen, in der Liste aber aktiv — Liste neu exportieren und signieren.` };
    }
  }
  const etag = etagOf(raw, signed.sig);
  const same = (await db.query(`SELECT id FROM rmm_trustlist WHERE etag = $1`, [etag])).rows[0];
  if (same) return { status: 200, ok: true, unchanged: true, etag };
  const active = list.keys.filter((k) => k.active).length;
  await db.query(
    `INSERT INTO rmm_trustlist (body, sig, signed_at, rp_id, generated_at, active_keys, total_keys, etag, uploaded_by)
     VALUES ($1::jsonb, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [JSON.stringify(raw), signed.sig, String(signed.signed_at || "").slice(0, 40), list.rpId, list.generatedAt, active, list.keys.length, etag, user]);
  invalidateTrust();
  if (logAudit) {
    await logAudit(db, {
      entityType: "rmm_trustlist", entityName: `Stand ${list.generatedAt.toISOString()}`, action: "trustlist-uploaded",
      detail: `Vertrauensliste hochgeladen: ${active} aktive von ${list.keys.length} Schlüsseln, Mindestmodus „${MODE_WORDS[list.minMode] || "aus"}“, Stand ${list.generatedAt.toISOString()}, ETag ${etag.slice(1, 9)}… — Agenten holen sie mit dem nächsten Heartbeat.`,
      actor: user,
    });
  }
  return { status: 200, ok: true, etag, active, total: list.keys.length, minMode: list.minMode };
}

// --- Aufräumen ---------------------------------------------------------------------------------------

async function expireOne(db, id) {
  await db.query(
    `UPDATE rmm_commands SET status = 'expired', finished_at = now(), signature_payload = NULL, secret_params = '',
            output = 'Nicht signiert — nach ${SIGN_WINDOW_MINUTES} Minuten verworfen.'
      WHERE id = $1 AND status = 'awaiting_signature'`, [id]);
}

async function expireAwaiting(db, { logAudit = null } = {}) {
  const { rows } = await db.query(
    `UPDATE rmm_commands c SET status = 'expired', finished_at = now(), signature_payload = NULL, secret_params = '',
            output = 'Nicht signiert — nach ${SIGN_WINDOW_MINUTES} Minuten verworfen.'
      FROM rmm_agents a
     WHERE a.id = c.agent_id AND c.status = 'awaiting_signature' AND c.created_at < now() - interval '${SIGN_WINDOW_MINUTES} minutes'
     RETURNING c.id, c.type, c.customer_id, c.agent_id, c.created_by, a.hostname, a.general_device_id`);
  if (logAudit) {
    for (const r of rows) {
      await logAudit(db, {
        customerId: r.customer_id, entityType: "rmm_commands", entityName: r.hostname, action: "command-expired",
        agentId: r.agent_id, deviceId: r.general_device_id || undefined,
        detail: `${r.type} (${String(r.id).slice(0, 8)}) nicht signiert — nach ${SIGN_WINDOW_MINUTES} Minuten verworfen`, actor: "system",
      }).catch(() => {});
    }
  }
  await db.query(`DELETE FROM rmm_signature_blocks WHERE last_at < now() - interval '30 days'`);
  return rows.length;
}

// --- Attention (Console-Fan-out, central-customers.js buildAttention) --------------------------------
// link(localId, hash) baut den Deep-Link, customer(localId) den Kunden. Zwei Befunde je Kunde:
//   enforce: Automatik ausgesetzt, weil Skriptversionen/Befehle unsigniert sind (Sperrprotokoll, 24 h)
//   warn:    unsignierte (oder vom Gerät nicht als gültig gemeldete) signaturpflichtige Befehle in 24 h
async function attentionItems(db, { link, customer }) {
  const [blocked, unsigned] = await Promise.all([
    db.query(
      `SELECT b.customer_id, count(DISTINCT b.ref) FILTER (WHERE b.kind = 'script')::int AS scripts,
              count(DISTINCT b.ref) FILTER (WHERE b.kind = 'command')::int AS commands, min(b.first_at) AS since
         FROM rmm_signature_blocks b JOIN customers c ON c.id = b.customer_id AND c.deleted_at IS NULL
        WHERE b.last_at > now() - interval '24 hours' GROUP BY b.customer_id`),
    db.query(
      `SELECT r.customer_id, count(*)::int AS n, min(r.created_at) AS since
         FROM rmm_commands r JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
        WHERE r.created_at > now() - interval '24 hours' AND r.signature_required AND r.signature_mode = 'warn'
          AND (r.signature_kid IS NULL OR (r.signature_state IS NOT NULL AND r.signature_state <> 'ok'))
        GROUP BY r.customer_id`),
  ]);
  const items = [];
  for (const b of blocked.rows) {
    const url = link(b.customer_id, "/rmm/skripte");
    const parts = [];
    if (b.scripts) parts.push(`${b.scripts} ${b.scripts === 1 ? "Skript" : "Skripte"} unsigniert`);
    if (b.commands) parts.push(`${b.commands} ${b.commands === 1 ? "Befehlsart" : "Befehlsarten"} ohne Signatur`);
    items.push({
      id: `doku:signature-blocked:${b.customer_id}`, dedupeKey: `signature-blocked:${b.customer_id}`, severity: "warning", module: "doku",
      customer: customer(b.customer_id), object: { type: "Skripte", label: "Signierte Befehle", url },
      problem: `${parts.join(", ")} – Automatik ausgesetzt`,
      since: new Date(b.since).toISOString(),
      impact: "Im Modus „Signierte Befehle: erzwingen“ reiht doku unsignierte Skriptversionen und Befehle für Jobs, Prüfskripte, Behebung und Abfragen nicht ein.",
      owner: null, ownerName: null, action: { label: "Skripte signieren", url }, kind: "pruefung",
    });
  }
  for (const u of unsigned.rows) {
    const url = link(u.customer_id, "/rmm/aktivitaeten");
    items.push({
      id: `doku:signature-unsigned:${u.customer_id}`, dedupeKey: `signature-unsigned:${u.customer_id}`, severity: "info", module: "doku",
      customer: customer(u.customer_id), object: { type: "Befehle", label: "Signierte Befehle", url },
      problem: `${u.n} ${u.n === 1 ? "unsignierter Befehl" : "unsignierte Befehle"} in 24 h`,
      since: new Date(u.since).toISOString(),
      impact: "Richtlinie „Signierte Befehle: warnen“: diese Befehle liefen ohne gültige Signatur — mit „erzwingen“ würde das Gerät sie ablehnen.",
      owner: null, ownerName: null, action: { label: "Aktivitäten ansehen", url }, kind: "pruefung",
    });
  }
  return items;
}

// --- Anzeige in Listen ---------------------------------------------------------------------------------
// rows: Befehlszeilen mit signature_*-Spalten. Hängt `signature` (displayOf) an.
async function decorate(db, rows) {
  const kids = [...new Set(rows.map((r) => r.signature_kid).filter(Boolean))];
  const keys = new Map();
  if (kids.length) {
    for (const k of (await db.query(`SELECT kid, name, revoked_at FROM rmm_signing_keys WHERE kid = ANY($1::text[])`, [kids])).rows) {
      keys.set(k.kid, { name: k.name, active: !k.revoked_at });
    }
  }
  for (const r of rows) r.signature_info = displayOf(r, keys);
  return rows;
}

// --- Übersicht für die Seite Signierschlüssel ----------------------------------------------------------
async function overview(db, { user, admin = false }) {
  const t = await loadTrust(db, { fresh: true });
  const list = t.list;
  const keyRows = (await db.query(
    `SELECT id, username, kid, name, aaguid, created_at, revoked_at, revoked_by, revoked_reason, last_used_at
       FROM rmm_signing_keys WHERE ($1::boolean OR username = $2) ORDER BY revoked_at IS NOT NULL, created_at`, [admin, user])).rows;
  const inList = (kid) => {
    const k = list ? verify.trustFind(list, kid) : null;
    return k ? (k.active ? "active" : "revoked") : "missing";
  };
  const keys = keyRows.map((k) => ({ ...k, kidShort: verify.shortKid(k.kid), own: k.username === user, trustlist: inList(k.kid) }));
  const modes = (await db.query(
    `SELECT settings->>'signedCommands' AS m, count(*)::int AS n FROM rmm_policies WHERE settings ? 'signedCommands' GROUP BY 1`)).rows;
  const modeCounts = { warn: 0, enforce: 0 };
  for (const m of modes) if (m.m in modeCounts) modeCounts[m.m] += m.n;
  const out = {
    rpId: rpId(), origin: originUrl(), admin, user,
    usable: (await usableKeys(db, user)).length,
    keys, modes: modeCounts,
    // Signierter Mindestmodus der geltenden Liste (Review M3): gilt für alle Agenten 2.8, egal was die Richtlinie sagt.
    minMode: list ? list.minMode : "off",
    trustlist: list ? {
      present: true, generatedAt: list.generatedAt.toISOString(), signedAt: list.signedAt || "",
      uploadedAt: t.row.uploaded_at, uploadedBy: t.row.uploaded_by, etag: t.etag,
      activeKeys: list.keys.filter((k) => k.active).length, totalKeys: list.keys.length, minMode: list.minMode,
    } : { present: false, invalid: t.invalid || null },
    enforceKeys: list ? await enforceKeyCount(db) : 0,
  };
  if (admin) {
    const all = (await db.query(`SELECT kid, revoked_at FROM rmm_signing_keys`)).rows;
    out.trustlist.missing = all.filter((k) => !k.revoked_at && inList(k.kid) !== "active").length;
    out.trustlist.staleRevoked = all.filter((k) => k.revoked_at && inList(k.kid) === "active").length;
  }
  // Vor „erzwingen“: welche Skripte (neueste Version) tragen keine gültige Signatur? Vorfall-Skripte
  // (isolate-device …) und die Abfragen der Backup-/Virenschutz-Überwachung liefen dort sonst nicht.
  const trust = await serverTrust(db);
  const latest = (await db.query(
    `SELECT s.id, s.name, s.library_id, v.version, v.signature_kid
       FROM rmm_scripts s
       JOIN LATERAL (SELECT version, signature_kid FROM rmm_script_versions WHERE script_id = s.id ORDER BY version DESC LIMIT 1) v ON true
      WHERE s.archived_at IS NULL
      ORDER BY s.library_id IS NULL, lower(s.name)`)).rows;
  const unsigned = latest.filter((r) => {
    const k = r.signature_kid && trust ? verify.trustFind(trust, r.signature_kid) : null;
    return !(k && k.active);
  });
  out.unsignedScripts = { count: unsigned.length, items: unsigned.slice(0, 12).map((r) => ({ id: r.id, name: r.name, version: r.version, library: Boolean(r.library_id) })) };
  return out;
}

module.exports = {
  MODES, MODE_RANK, MODE_WORDS, SIGN_WINDOW_MINUTES, MAX_KEYS_PER_USER, TRUST_FUTURE_MS,
  configure, rpId, originUrl, originHost, releasePem,
  serverClass, modeOf, strictest, gateReason, unboundCmdArgument, cmdArgumentRefusal, decideCommand, newNonce, commandPayload, scriptPayload, etagOf, buildTrustlist, displayOf,
  loadTrust, invalidateTrust, currentEtag, serverTrust, trustMinMode, effectiveMode, usableKeys, versionSignatureState, gate, recordBlock, libraryMode, enforceKeyCount,
  identityOf, prepareAwaiting, awaitingResponse, contextFrom, noteAgentRejection,
  acceptCommandSignature, releaseUnsigned, versionRow, versionSigning, acceptVersionSignature,
  issueChallenge, takeChallenge, checkKeyName, registrationOptions, finishRegistration, revokeKey,
  exportTrustlist, uploadTrustlist, expireAwaiting, attentionItems, decorate, overview,
};
