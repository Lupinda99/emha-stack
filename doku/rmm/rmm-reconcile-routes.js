"use strict";
// RMM › Abgleich (Paket P6, 2026-10-01): Agenten ohne Doku-Gerät, Doku-Geräte ohne Agent, Konflikte.
//
//   GET  /api/rmm/reconcile[?customerId=]        alle drei Listen, Zähler, Abdeckung (mit Kunde), Rechte
//   POST /api/rmm/agents/:id/link {deviceKey}    Agent mit einem Doku-Gerät verknüpfen (auch „umhängen")
//   POST /api/rmm/agents/:id/create-device       Doku-Gerät aus dem Agenten anlegen und gleich verknüpfen
//   POST /api/rmm/agents/:id/conflict/keep       Konflikt: bestehende Verknüpfung behalten, Marke löschen
//   POST /api/rmm/devices/:key/rmm-exempt {exempt, reason}   „Ohne Agent (begründet)" setzen/aufheben
//
// Rechte: Lesen wie die RMM-Geräteliste (rmm.view), Schreiben mit rmm.agent.link (rmm-operator,
// rmm-admin, Admins) — dasselbe Recht wie die ältere Zuordnung POST /api/agents/:id/link in
// server.js. doku-readonly nimmt rmm.agent.link weg (permissions.js), also 403.
//
// Die Regeln stehen hier und nicht im Browser: gleicher Kunde (sonst 409), Gerät nicht schon an einem
// aktiven Agenten (409), Agent nicht in Quarantäne und nicht außer Betrieb (409), ein Agent höchstens
// an einem Gerät (409). Jede 409 nennt den Grund als Satz und als Schlüssel (`reason`). Geprüft wird
// in derselben Transaktion, die schreibt (FOR UPDATE), dahinter hält der UNIQUE-Index aus Migration 040.
//
// Bewusst NICHT hier: die ältere Route POST /api/agents/:id/link (Agentenliste des Kunden) bleibt
// unverändert — sie kennt zusätzlich „Ersetzen" (bisherigen Agenten außer Betrieb nehmen) und das
// Verknüpfen eines Agenten in Quarantäne. Der Abgleich ist der strengere Weg ohne diese Sonderfälle.
const deviceMatch = require("../device-match");
const R = require("../lib/rmm-reconcile");
const { alive } = require("../lib/alive-customer");
const { scopeOf } = require("../lib/rmm-scope");

const RIGHT_READ = "rmm.view";
const RIGHT_WRITE = "rmm.agent.link";
const REASON_MIN = 3;
const REASON_MAX = 300;

class Refusal extends Error {
  constructor(status, error, extra = {}) {
    super(error);
    this.status = status;
    this.extra = extra;
  }
}

// Warum sich dieser Agent nicht verknüpfen lässt — oder null.
function agentRefusal(a) {
  if (a.status === "revoked" || a.retired_at) return new Refusal(409, "Der Agent ist außer Betrieb genommen.", { reason: "retired" });
  if (a.status === "quarantined") {
    return new Refusal(409, "Der Agent steht in Quarantäne und lässt sich erst nach der Freigabe verknüpfen (RMM › RMM-Einstellungen › Geräte › Agent-Freigaben).", { reason: "quarantined" });
  }
  if (a.status !== "active") return new Refusal(409, "Der Agent ist nicht aktiv.", { reason: "inactive" });
  if (a.general_device_id) return new Refusal(409, "Der Agent ist schon mit einem Gerät verknüpft.", { reason: "linked" });
  return null;
}

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser }) {
  // Eine Transaktion; eine Refusal wird zur Antwort, der Wettlauf mit dem UNIQUE-Index zu 409.
  async function inTx(res, work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await work(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof Refusal) {
        res.status(err.status).json({ error: err.message, ...err.extra });
        return undefined;
      }
      if (err.code === "23505" && err.constraint === "uq_agents_one_active_per_device") {
        res.status(409).json({ error: "An diesem Gerät hängt inzwischen ein anderer aktiver Agent. Bitte neu laden.", reason: "taken" });
        return undefined;
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // sc: Kundenkreis der Anfrage — ein fremder Agent ist hier „nicht gefunden" (der Riegel lehnt ihn vorher ab).
  async function lockAgent(client, agentId, sc) {
    const a = (await client.query(
      `SELECT a.*, c.name AS customer_name FROM rmm_agents a JOIN customers c ON c.id = a.customer_id
        WHERE a.id = $1 AND ${alive("a.customer_id", sc)} FOR UPDATE OF a`, [agentId])).rows[0];
    if (!a) throw new Refusal(404, "Agent nicht gefunden.");
    return a;
  }

  // --- Lesen ---------------------------------------------------------------------------------------
  app.get("/api/rmm/reconcile", async (req, res) => {
    if (!requirePermission(req, res, RIGHT_READ)) return;
    const raw = req.query.customerId;
    if (Array.isArray(raw)) return res.status(400).json({ error: "Bitte höchstens einen Kunden angeben." });
    let customerId = null;
    if (raw !== undefined && raw !== "") {
      customerId = R.parseId(raw);
      if (!customerId) return res.status(400).json({ error: "Ungültige Kundennummer." });
      // Kundenkreis: ein fremder Kunde antwortet wie ein unbekannter.
      const found = await pool.query(`SELECT id FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${scopeOf(req).sql("id")}`, [customerId]);
      if (!found.rows.length) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    const edit = hasPermission(req, RIGHT_WRITE);
    const sc = scopeOf(req);
    const [data, customers] = await Promise.all([
      R.loadReconcile(pool, { customerId, maySeeIdentity: edit, scope: sc }),
      pool.query(`SELECT id, name FROM customers WHERE deleted_at IS NULL AND ${sc.sql("id")} ORDER BY lower(name), id`),
    ]);
    res.set("Cache-Control", "no-store");
    res.json({
      ...data,
      // Dieselben Wörter wie die Kachel im Kundenstamm (lib/rmm-reconcile.js coverageText).
      coverageText: data.coverage && data.coverage.total > 0 ? R.coverageText(data.coverage) : "",
      customerId,
      customers: customers.rows,
      // Für die Knöpfe der Oberfläche; der Server prüft jede Handlung trotzdem selbst.
      rights: { edit, enroll: hasPermission(req, "rmm.enrollment.manage"), merge: hasPermission(req, "doku.delete") },
    });
  });

  // --- Verknüpfen (auch „Auf anderes Gerät umhängen" aus einem Konflikt) ------------------------------
  app.post("/api/rmm/agents/:id/link", async (req, res) => {
    if (!requirePermission(req, res, RIGHT_WRITE)) return;
    const agentId = R.parseId(req.params.id);
    if (!agentId) return res.status(400).json({ error: "Ungültige Agent-Kennung." });
    const key = R.parseDeviceKey(req.body?.deviceKey);
    if (key.error) return res.status(400).json({ error: key.error });
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const agent = await lockAgent(client, agentId, scopeOf(req));
      const refusal = agentRefusal(agent);
      if (refusal) throw refusal;
      // Kundenkreis: ein Gerät eines fremden Kunden ist „nicht gefunden" (kein Hinweis „anderer Kunde").
      const device = (await client.query(`SELECT id, customer_id, name FROM general_devices WHERE id = $1 AND ${scopeOf(req).sql("customer_id")} FOR UPDATE`, [key.id])).rows[0];
      if (!device) throw new Refusal(404, "Gerät nicht gefunden.");
      if (device.customer_id !== agent.customer_id) {
        throw new Refusal(409, "Das Gerät gehört zu einem anderen Kunden als der Agent.", { reason: "customer" });
      }
      const other = (await client.query(
        `SELECT id, hostname FROM rmm_agents WHERE general_device_id = $1 AND id <> $2 AND status IN ('active', 'quarantined') LIMIT 1`,
        [device.id, agent.id])).rows[0];
      if (other) {
        throw new Refusal(409, `Am Gerät „${device.name}“ hängt schon der Agent „${other.hostname}“.`, { reason: "taken", agent: { id: other.id, hostname: other.hostname } });
      }
      // Wie die ältere Zuordnung: die Identität des Agenten wandert in leere Felder der Dokumentation
      // (ab dann erkennt auch der Import das Gerät); Vorhandenes bleibt. Eine Ausnahme „ohne Agent"
      // ist mit dem Agenten erledigt.
      await client.query(
        `UPDATE general_devices
            SET machine_guid = CASE WHEN machine_guid = '' THEN $2 ELSE machine_guid END,
                smbios_uuid  = CASE WHEN smbios_uuid  = '' THEN $3 ELSE smbios_uuid  END,
                serial       = CASE WHEN serial       = '' THEN $4 ELSE serial       END,
                last_seen_at = COALESCE($5, last_seen_at),
                last_source  = 'Collector',
                rmm_exempt = false, rmm_exempt_reason = '', rmm_exempt_at = NULL
          WHERE id = $1`,
        [device.id, agent.machine_guid || "", agent.smbios_uuid || "", agent.serial || "", agent.last_seen_at]);
      await client.query(
        `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
        [device.id, agent.id]);
      await logAudit(client, {
        customerId: agent.customer_id, customerName: agent.customer_name, entityType: "rmm_agents", entityName: agent.hostname,
        action: "linked", agentId: agent.id, deviceId: device.id, actor,
        detail: agent.link_conflict_device_id
          ? `Abgleich: Konflikt gelöst — Agent auf das Gerät „${device.name}“ umgehängt`
          : `Abgleich: Agent mit dem Gerät „${device.name}“ verknüpft`,
      });
      return { agentId: agent.id, deviceId: device.id, deviceKey: `g${device.id}`, deviceName: device.name };
    });
    if (out) res.json(out);
  });

  // --- Gerät aus Agent anlegen -----------------------------------------------------------------------
  app.post("/api/rmm/agents/:id/create-device", async (req, res) => {
    if (!requirePermission(req, res, RIGHT_WRITE)) return;
    const agentId = R.parseId(req.params.id);
    if (!agentId) return res.status(400).json({ error: "Ungültige Agent-Kennung." });
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const agent = await lockAgent(client, agentId, scopeOf(req));
      const refusal = agentRefusal(agent);
      if (refusal) throw refusal;
      // Gibt es das Gerät schon (starke Identität)? Dann dort verknüpfen statt eine Dublette anlegen —
      // dieselbe Prüfung wie POST /api/agents/:id/create-device.
      const candidates = (await client.query(
        `SELECT id, name, mac_adresse, machine_guid, smbios_uuid, serial, ad_object_guid FROM general_devices WHERE customer_id = $1`,
        [agent.customer_id])).rows;
      const hit = deviceMatch.matchExisting({
        name: agent.hostname, machine_guid: agent.machine_guid, smbios_uuid: agent.smbios_uuid, serial: agent.serial,
      }, candidates);
      if (hit && deviceMatch.IDENTITY_FIELDS.includes(hit.reason)) {
        throw new Refusal(409, `Dieses Gerät gibt es schon: „${hit.row.name}“. Bitte dort verknüpfen statt neu anzulegen.`,
          { reason: "exists", existingDeviceKey: `g${hit.row.id}` });
      }
      const type = R.typeFromAgent(agent);
      const name = String(agent.hostname || "").trim() || `Agent ${agent.id}`;
      const device = (await client.query(
        `INSERT INTO general_devices
           (customer_id, location_id, name, geraetetyp, ip_adresse, mac_adresse, os,
            machine_guid, smbios_uuid, serial, last_seen_at, last_source, created_by, bemerkungen)
         VALUES ($1, (SELECT id FROM locations WHERE id = $2 AND customer_id = $1), $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Collector', $12, $13)
         RETURNING id, name`,
        [agent.customer_id, agent.location_id, name, type, agent.ip_address || "", agent.mac_address || "", agent.os || "",
          agent.machine_guid || "", agent.smbios_uuid || "", agent.serial || "", agent.last_seen_at, actor,
          "Im Abgleich aus dem Agenten angelegt"])).rows[0];
      await client.query(
        `UPDATE rmm_agents SET general_device_id = $1, link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $2`,
        [device.id, agent.id]);
      await logAudit(client, {
        customerId: agent.customer_id, customerName: agent.customer_name, entityType: "general_devices", entityName: device.name,
        action: "created", agentId: agent.id, deviceId: device.id, actor,
        detail: `Abgleich: aus dem Agenten „${agent.hostname}“ angelegt${type ? ` (Typ ${type})` : ""}`,
      });
      await logAudit(client, {
        customerId: agent.customer_id, customerName: agent.customer_name, entityType: "rmm_agents", entityName: agent.hostname,
        action: "linked", agentId: agent.id, deviceId: device.id, actor,
        detail: `Abgleich: Agent mit dem neu angelegten Gerät „${device.name}“ verknüpft`,
      });
      return { agentId: agent.id, deviceId: device.id, deviceKey: `g${device.id}`, deviceName: device.name, type };
    });
    if (out) res.status(201).json(out);
  });

  // --- Konflikt: bestehende Verknüpfung behalten ------------------------------------------------------
  app.post("/api/rmm/agents/:id/conflict/keep", async (req, res) => {
    if (!requirePermission(req, res, RIGHT_WRITE)) return;
    const agentId = R.parseId(req.params.id);
    if (!agentId) return res.status(400).json({ error: "Ungültige Agent-Kennung." });
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const agent = await lockAgent(client, agentId, scopeOf(req));
      if (!agent.link_conflict_device_id || agent.general_device_id) {
        throw new Refusal(409, "Für diesen Agenten liegt kein Konflikt vor.", { reason: "no-conflict" });
      }
      if (agent.status === "revoked" || agent.retired_at) throw new Refusal(409, "Der Agent ist außer Betrieb genommen.", { reason: "retired" });
      const device = (await client.query(`SELECT name FROM general_devices WHERE id = $1`, [agent.link_conflict_device_id])).rows[0];
      await client.query(`UPDATE rmm_agents SET link_conflict_device_id = NULL, link_conflict_at = NULL WHERE id = $1`, [agent.id]);
      await logAudit(client, {
        customerId: agent.customer_id, customerName: agent.customer_name, entityType: "rmm_agents", entityName: agent.hostname,
        action: "conflict-kept", agentId: agent.id, deviceId: agent.link_conflict_device_id, actor,
        detail: `Abgleich: bestehende Verknüpfung von „${device ? device.name : "?"}“ behalten — der Agent bleibt ohne Gerät${
          agent.status === "quarantined" ? " und wartet weiter auf Freigabe" : " (RMM › Abgleich › Unverknüpfte Agenten)"}`,
      });
      return { agentId: agent.id, status: agent.status };
    });
    if (out) res.json(out);
  });

  // --- Ohne Agent (begründet) ------------------------------------------------------------------------
  app.post("/api/rmm/devices/:key/rmm-exempt", async (req, res) => {
    if (!requirePermission(req, res, RIGHT_WRITE)) return;
    const key = R.parseDeviceKey(req.params.key);
    if (key.error) return res.status(400).json({ error: key.error });
    const exempt = req.body?.exempt;
    if (typeof exempt !== "boolean") return res.status(400).json({ error: "Bitte angeben, ob das Gerät ohne Agent bleiben soll (exempt: true/false)." });
    const reason = typeof req.body?.reason === "string" ? req.body.reason.replace(/\s+/g, " ").trim() : "";
    if (exempt && reason.length < REASON_MIN) return res.status(400).json({ error: `Bitte eine Begründung angeben (mindestens ${REASON_MIN} Zeichen).` });
    if (reason.length > REASON_MAX) return res.status(400).json({ error: `Die Begründung ist zu lang (höchstens ${REASON_MAX} Zeichen).` });
    const actor = currentUser(req);
    const out = await inTx(res, async (client) => {
      const d = (await client.query(
        `SELECT gd.id, gd.customer_id, gd.name, gd.geraetetyp, gd.os, gd.rmm_exempt, c.name AS customer_name,
                EXISTS (SELECT 1 FROM rmm_agents a WHERE a.general_device_id = gd.id AND a.status IN ('active', 'quarantined')) AS has_agent
           FROM general_devices gd JOIN customers c ON c.id = gd.customer_id
          WHERE gd.id = $1 AND ${alive("gd.customer_id", scopeOf(req))} FOR UPDATE OF gd`, [key.id])).rows[0];
      if (!d) throw new Refusal(404, "Gerät nicht gefunden.");
      if (exempt && d.has_agent) throw new Refusal(409, "An diesem Gerät hängt ein Agent — eine Ausnahme ist nicht nötig.", { reason: "has-agent" });
      if (exempt && !R.isAgentCapable(d.geraetetyp, d.os)) {
        throw new Refusal(409, "Nur Arbeitsplätze, Notebooks und Server werden als „ohne Agent“ geführt.", { reason: "not-capable" });
      }
      await client.query(
        `UPDATE general_devices SET rmm_exempt = $2, rmm_exempt_reason = $3, rmm_exempt_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1`,
        [d.id, exempt, exempt ? reason : ""]);
      await logAudit(client, {
        customerId: d.customer_id, customerName: d.customer_name, entityType: "general_devices", entityName: d.name,
        action: exempt ? "rmm-exempt" : "rmm-exempt-removed", deviceId: d.id, actor,
        detail: exempt ? `Abgleich: bewusst ohne RMM-Agent — ${reason}` : "Abgleich: Ausnahme „ohne Agent“ aufgehoben — das Gerät gilt wieder als verwaist, bis ein Agent verknüpft ist",
      });
      return { deviceId: d.id, deviceKey: `g${d.id}`, exempt, reason: exempt ? reason : "" };
    });
    if (out) res.json(out);
  });
}

module.exports = { register, agentRefusal, RIGHT_READ, RIGHT_WRITE };
