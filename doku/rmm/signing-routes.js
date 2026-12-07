// Signierte RMM-Befehle — Routen (Paket H2, Signaturformat v1: docs/rmm/signatur-format.md). Rechte,
// Audit und Benutzer kommen aus server.js herein; die Logik steht in lib/signing.js.
//
//   Schlüssel (rmm.script.run; Admins sehen und widerrufen alle)
//     GET  /api/rmm/signing-keys                        Übersicht: eigene (Admin: alle) Schlüssel, Liste, Modi
//     POST /api/rmm/signing-keys/registration           Optionen für navigator.credentials.create
//     POST /api/rmm/signing-keys                        Registrierung abschließen (Attestation prüfen)
//     POST /api/rmm/signing-keys/:id/revoke             widerrufen (Besitzer oder Admin)
//   Vertrauensliste (nur Admins, Gruppe admins)
//     GET  /api/rmm/signing-keys/trustlist.json         unsignierter Export zum Offline-Signieren (?minMode=off|warn|enforce)
//     POST /api/rmm/signing-keys/trustlist              signierte Liste hochladen (Prüfung gegen den Release-Schlüssel)
//   Signaturen
//     POST /api/commands/:id/signature                  Befehlssignatur { signature } — Recht des Befehlstyps, nur der Anleger;
//                                                       { unsigned: true } nur im Modus „warnen"
//     GET  /api/rmm/scripts/:id/versions/:v/signing     Nutzlast zum Signieren einer Version (rmm.scripts.edit)
//     POST /api/rmm/scripts/:id/versions/:v/signature   Versionssignatur { signature } (rmm.scripts.edit)
// Die Agent-Route GET /api/agent/v1/trustlist steht in agent-api.js (Bearer, ETag).
"use strict";
const signing = require("../lib/signing");
const commandState = require("./command-state");
const { scopeOf, requireUnrestricted, unrestricted } = require("../lib/rmm-scope");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Die unsignierte Exportdatei (trustlist.json) ist der häufigste Bedienfehler beim Hochladen: sie ist die Liste selbst
// (v, rp_id, generated_at, keys …), die signierte Datei hüllt sie in { trustlist, sig, signed_at }. Daran erkennt man sie —
// ohne Hülle und ohne sig, aber mit rp_id und keys. Abgelehnt würde sie ohnehin (uploadTrustlist prüft weiter alles);
// hier ändert sich nur der Text: statt „Feld trustlist fehlt“ steht da, was zu tun ist (Nachbesserung Welle H, Befund 3).
function isUnsignedExport(signed) {
  return Boolean(signed) && typeof signed === "object" && !Array.isArray(signed)
    && !("trustlist" in signed) && !("sig" in signed)
    && typeof signed.rp_id === "string" && Array.isArray(signed.keys);
}
const UNSIGNED_EXPORT_ERROR = "Vertrauensliste abgelehnt: Die Datei ist nicht signiert – erst mit sign-trustlist.mjs signieren, dann die Datei trustlist.signed.json hochladen.";

function register(app, { pool, requirePermission, logAudit, currentUser, isAdminReq, headerUtf8 = null, commandForClient = null, waitForCommand = null }) {
  const intId = (v) => (/^[1-9]\d{0,9}$/.test(String(v)) && Number(v) <= 2147483647 ? Number(v) : null);
  const send = (res, out) => {
    const { status = 200, ...body } = out || {};
    return res.status(status).json(body);
  };
  // „Admin" wie überall in doku: Gruppe admins (server.js isAdminReq).
  const requireAdmin = (req, res) => {
    if (isAdminReq(req)) return true;
    res.status(403).json({ error: "Nur für Admins (Vertrauensliste der Signierschlüssel)." });
    return false;
  };

  // --- Schlüssel -------------------------------------------------------------------------------------

  app.get("/api/rmm/signing-keys", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run")) return;
    res.json(await signing.overview(pool, { user: currentUser(req), admin: isAdminReq(req) }));
  });

  app.post("/api/rmm/signing-keys/registration", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run")) return;
    const displayName = headerUtf8 ? headerUtf8(req, "X-Authentik-Name") : "";
    send(res, await signing.registrationOptions(pool, { user: currentUser(req), displayName }));
  });

  app.post("/api/rmm/signing-keys", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run")) return;
    const b = req.body || {};
    send(res, await signing.finishRegistration(pool, {
      user: currentUser(req), name: b.name, clientDataJSON: b.clientDataJSON, attestationObject: b.attestationObject, rawId: b.rawId, logAudit,
    }));
  });

  app.post("/api/rmm/signing-keys/:id/revoke", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run")) return;
    const id = intId(req.params.id);
    if (!id) return res.status(404).json({ error: "Schlüssel nicht gefunden." });
    send(res, await signing.revokeKey(pool, { id, user: currentUser(req), admin: isAdminReq(req), reason: req.body && req.body.reason, logAudit }));
  });

  // --- Vertrauensliste -------------------------------------------------------------------------------

  // ?minMode=off|warn|enforce (Review M3): signierter Mindestmodus für alle Agenten, ablehnend geprüft.
  app.get("/api/rmm/signing-keys/trustlist.json", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run") || !requireAdmin(req, res)) return;
    requireUnrestricted(scopeOf(req)); // Vertrauensliste gilt für alle Kunden
    const minMode = req.query.minMode === undefined ? "off" : String(req.query.minMode);
    const out = await signing.exportTrustlist(pool, { minMode });
    if (out.error) return send(res, out);
    res.set("Content-Disposition", 'attachment; filename="trustlist.json"');
    res.set("Cache-Control", "no-store");
    res.type("application/json").send(`${JSON.stringify(out.list, null, 2)}\n`);
  });

  app.post("/api/rmm/signing-keys/trustlist", async (req, res) => {
    if (!requirePermission(req, res, "rmm.script.run") || !requireAdmin(req, res)) return;
    requireUnrestricted(scopeOf(req)); // Vertrauensliste gilt für alle Kunden
    const signed = req.body && req.body.signed;
    if (!signed || typeof signed !== "object" || Array.isArray(signed)) return res.status(400).json({ error: "Signierte Liste fehlt (Datei trustlist.signed.json)." });
    if (isUnsignedExport(signed)) return res.status(400).json({ error: UNSIGNED_EXPORT_ERROR });
    send(res, await signing.uploadTrustlist(pool, { signed, user: currentUser(req), logAudit }));
  });

  // --- Befehlssignatur -------------------------------------------------------------------------------

  app.post("/api/commands/:id/signature", async (req, res) => {
    if (!UUID.test(String(req.params.id))) return res.status(404).json({ error: "Befehl nicht gefunden." });
    // Kundenkreis: Befehl an ein Gerät eines fremden Kunden ist „nicht gefunden".
    const cmd = (await pool.query(
      `SELECT c.type FROM rmm_commands c LEFT JOIN rmm_agents a ON a.id = c.agent_id WHERE c.id = $1 AND ${scopeOf(req).sql("a.customer_id")}`,
      [req.params.id])).rows[0];
    if (!cmd) return res.status(404).json({ error: "Befehl nicht gefunden." });
    const def = commandState.commandDef(cmd.type);
    if (!requirePermission(req, res, def ? def.permission : "rmm.script.run")) return;
    const b = req.body || {};
    const user = currentUser(req);
    const out = b.unsigned === true
      ? await signing.releaseUnsigned(pool, { commandId: req.params.id, user, logAudit })
      : await signing.acceptCommandSignature(pool, { commandId: req.params.id, user, signature: b.signature, logAudit });
    if (!out.ok) return send(res, out);
    // wait (Sekunden, max 30) wie bei der anlegenden Route: Werkzeuge wollen gleich das Ergebnis sehen.
    const wait = Math.min(30, Math.max(0, parseInt(b.wait, 10) || 0));
    if (!out.held && wait > 0 && waitForCommand) await waitForCommand(req.params.id, wait * 1000);
    const command = commandForClient ? await commandForClient(req.params.id) : out.command;
    res.json({ ok: true, ...(command || {}), ...(out.held || {}) });
  });

  // --- Skriptversionen -------------------------------------------------------------------------------

  // Kundenkreis: Skript eines fremden Kunden ist „nicht gefunden"; ein Skript für alle Kunden signieren
  // (= ändern) nur Unbeschränkte — für Beschränkte ebenfalls „nicht gefunden" (eine 404-Form).
  const versionParams = async (req, res) => {
    const scriptId = intId(req.params.id);
    const version = intId(req.params.v);
    const sc = scopeOf(req);
    const ok = scriptId && version && (unrestricted(sc, "skriptversion-global") || (await pool.query(
      `SELECT 1 FROM rmm_scripts WHERE id = $1 AND customer_id IS NOT NULL AND ${sc.sql("customer_id")}`, [scriptId])).rowCount);
    if (!ok) {
      res.status(404).json({ error: "Skriptversion nicht gefunden." });
      return null;
    }
    return { scriptId, version };
  };

  app.get("/api/rmm/scripts/:id/versions/:v/signing", async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    const p = await versionParams(req, res);
    if (!p) return;
    const out = await signing.versionSigning(pool, { ...p, user: currentUser(req) });
    if (!out) return res.status(404).json({ error: "Skriptversion nicht gefunden." });
    if (!out.payload) return res.status(409).json({ error: "Du hast keinen Signierschlüssel in der Vertrauensliste (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel)." });
    res.json(out);
  });

  app.post("/api/rmm/scripts/:id/versions/:v/signature", async (req, res) => {
    if (!requirePermission(req, res, "rmm.scripts.edit")) return;
    const p = await versionParams(req, res);
    if (!p) return;
    send(res, await signing.acceptVersionSignature(pool, { ...p, user: currentUser(req), signature: (req.body || {}).signature, logAudit }));
  });
}

module.exports = { register, isUnsignedExport };
