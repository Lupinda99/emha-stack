// Lokale Benutzer am Gerät (Agent 2.9, Abgleich Nr. 32): EINE Route für alle LOCALUSER_*-Befehle.
//
// Warum eine eigene Route (command-state.js dedicatedRoute): nur hier kommt das Kennwort dazu — als
// Geheimnis neben params ({password, salt}), verschlüsselt in rmm_commands.secret_params, nach der
// Zustellung verworfen (agent-api.js DISCARD_SECRETS_SQL). Es steht nie in params, im Verlauf, in einer
// Antwort oder einer Fehlermeldung. Das zufällige salt sorgt dafür, dass der Hash in der Signatur-Nutzlast
// (secrets_sha256, gespeichert in signature_payload) kein Kennwort-Hash ist, den man durchprobieren könnte.
//
// Recht rmm.localusers.manage (Vorgabe: nur Admins), Kundenkreis: nur Unbeschränkte (scope-map.js).
// Alles andere — Agent-Version, Richtlinie, Signaturpflicht, Bedenkzeit, Audit — prüft command-queue.enqueue
// wie bei jedem Befehl.
"use strict";
const crypto = require("crypto");
const commandState = require("./command-state");
const commandQueue = require("./command-queue");
const signing = require("../lib/signing");
const rateLimit = require("../rate-limit");
const policyStore = require("./policy-store");

const ACTIONS = {
  list: "LOCALUSER_LIST",
  create: "LOCALUSER_CREATE",
  password: "LOCALUSER_PASSWORD",
  enable: "LOCALUSER_ENABLE",
  group: "LOCALUSER_GROUP",
};
// Welche Felder des Rumpfs zu welcher Aktion gehören — alles andere wird nicht übernommen.
const FIELDS = {
  list: [],
  create: ["name", "fullName", "groups", "mustChange"],
  password: ["sid", "mustChange"],
  enable: ["sid", "enabled"],
  group: ["sid", "group", "member"],
};
const WITH_PASSWORD = new Set(["create", "password"]);

// Rumpf → { type, params, secrets } oder { error }. Rein (Tests ohne Server). Die Fehlermeldung nennt
// das Kennwort nie.
function buildCommand(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const action = String(b.action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return { error: "Unbekannte Aktion." };
  const type = ACTIONS[action];
  const params = {};
  for (const f of FIELDS[action]) {
    if (b[f] === undefined || b[f] === null || b[f] === "") continue;
    params[f] = typeof b[f] === "string" ? b[f].trim() : b[f];
  }
  if (action === "create" && Array.isArray(params.groups) && params.groups.length === 0) delete params.groups;
  const bad = commandState.validateParams(type, params);
  if (bad) return { error: bad };
  let secrets = null;
  if (WITH_PASSWORD.has(action)) {
    const why = commandState.localPasswordError(b.password);
    if (why) return { error: why };
    secrets = { password: b.password, salt: crypto.randomBytes(16).toString("base64url") };
  } else if (b.password !== undefined && b.password !== null && b.password !== "") {
    return { error: "Zu dieser Aktion gehört kein Kennwort." };
  }
  return { type, params, secrets };
}

// Verlaufstext: was getan wird, ohne Kennwort (der Zusatz „+ geheim: password, salt“ kommt von enqueue).
function auditText(type, p) {
  switch (type) {
    case "LOCALUSER_LIST": return "Lokale Benutzer anzeigen";
    case "LOCALUSER_CREATE":
      return `Lokalen Benutzer anlegen: ${p.name}${p.fullName ? ` (${p.fullName})` : ""}${p.groups ? `, Gruppen ${p.groups.join(", ")}` : ""}${p.mustChange ? ", Kennwort bei Anmeldung ändern" : ""}`;
    case "LOCALUSER_PASSWORD": return `Kennwort setzen: ${p.sid}${p.mustChange ? ", bei Anmeldung ändern" : ""}`;
    case "LOCALUSER_ENABLE": return `${p.enabled ? "Entsperren" : "Sperren"}: ${p.sid}`;
    case "LOCALUSER_GROUP": return `${p.member ? "In Gruppe aufnehmen" : "Aus Gruppe entfernen"}: ${p.sid} → ${p.group}`;
    default: return type;
  }
}

// Domänencontroller (Review Agent-Paket B Nr. 1): dort gibt es keine lokale SAM — NetUserAdd legte ein
// DOMÄNENkonto an, S-1-5-32-544 wäre Admin auf allen DCs. Kennt der Server die Rolle (gesetzt, aus dem
// Inventar erkannt oder als Gerätetyp gemeldet), lehnt er jede LOCALUSER-Aktion ab. Kennt er sie nicht
// (Server-Betriebssystem ohne Rollenangabe), entscheidet der Agent (ProductType LanmanNT) — die Antwort
// sagt das dazu. Arbeitsplätze sind nie DCs.
const DC_REFUSAL = "Domänencontroller: hier gibt es keine lokalen Konten — Änderungen träfen Domänenkonten. Konten bitte im Active Directory pflegen.";
const DC_NOTICE = "Rolle des Servers unbekannt: ist er ein Domänencontroller, lehnt der Agent die Aktion ab.";
const roleKnown = (agent) => Boolean(agent && (agent.role || agent.detected_role || agent.device_type));
function dcRefusal(agent) {
  return roleKnown(agent) && policyStore.roleOf(agent) === "domain-controller" ? DC_REFUSAL : "";
}
function dcNotice(agent) {
  if (!agent || roleKnown(agent)) return "";
  return /server/i.test(String(agent.os || "")) ? DC_NOTICE : "";
}

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  app.post("/api/agents/:id/localusers", rateLimit.perUser(30, "localusers", currentUser), async (req, res) => {
    // Das Kennwort sofort aus dem Rumpf nehmen: nichts danach (Fehlerbehandlung, Protokoll) soll es sehen.
    const body = req.body && typeof req.body === "object" ? { ...req.body } : {};
    if (req.body && typeof req.body === "object") delete req.body.password;
    if (!requirePermission(req, res, "rmm.localusers.manage")) return;
    const built = buildCommand(body);
    body.password = undefined;
    if (built.error) return res.status(400).json({ error: built.error });
    const id = Number(req.params.id);
    const agent = Number.isInteger(id) && id > 0 ? (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] : null;
    if (!agent) return res.status(404).json({ error: "Agent nicht gefunden." });
    const dc = dcRefusal(agent);
    if (dc) return res.status(409).json({ error: dc });
    const notice = dcNotice(agent);
    const out = await commandQueue.enqueue(pool, {
      agent, type: built.type, params: built.params, secrets: built.secrets, createdBy: currentUser(req), logAudit,
      auditDetail: auditText(built.type, built.params), signing: signing.contextFrom(req, currentUser),
    });
    built.secrets = null;
    if (out.error) return res.status(409).json({ error: out.error });
    const dcInfo = notice ? { dcNotice: notice } : {};
    if (out.awaitingSignature) return res.status(202).json({ ...signing.awaitingResponse(out, { id: out.id, expiresAt: out.expiresAt }), ...dcInfo });
    if (out.held) {
      const { notice: _n, ...held } = out;
      return res.status(202).json({ id: out.id, expiresAt: out.expiresAt, status: "held", ...held, ...dcInfo });
    }
    res.json({ id: out.id, expiresAt: out.expiresAt, ...(out.signatureNotice ? { signatureNotice: out.signatureNotice } : {}), ...dcInfo });
  });
}

module.exports = { register, buildCommand, auditText, dcRefusal, dcNotice, ACTIONS };
