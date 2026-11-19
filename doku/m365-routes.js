// Microsoft 365 in der Kundenakte (Tiefe-Runde, Paket M365). Daten und Abgleich: lib/m365-sync.js,
// Vorschlagsregeln: lib/m365-match.js. Verbunden wird ein Tenant in den Einstellungen (settings).
//
//   GET  /api/customers/:id/m365           Tenant, Benutzer, Abonnements, offene Vorschläge, Läufe
//   POST /api/customers/:id/m365/sync      „Jetzt abgleichen" (Recht doku.m365)
//   POST /api/m365/suggestions/:id/accept  Vorschlag übernehmen (doku.m365) — der EINZIGE Weg, auf
//                                          dem der Import it_users/licenses verändert
//   POST /api/m365/suggestions/:id/ignore  Vorschlag ignorieren (doku.m365)
//
// Ansehen braucht kein eigenes Recht (wie die übrige IT-Dokumentation); es gibt keine Geheimnisse.
"use strict";

const { pickProposed } = require("./lib/m365-match");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, sync, settings, createRecord, updateRecord }) {
  const idOf = (v) => (/^\d{1,9}$/.test(String(v || "")) ? Number(v) : null);

  async function liveCustomer(id) {
    const r = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [id]);
    return r.rows[0] || null;
  }

  app.get("/api/customers/:id/m365", async (req, res) => {
    const customerId = idOf(req.params.id);
    if (!customerId) return res.status(400).json({ error: "Ungültige ID" });
    const customer = await liveCustomer(customerId);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const [tenants, users, subs, suggestions, runs] = await Promise.all([
      pool.query(`SELECT * FROM m365_tenants WHERE customer_id = $1 ORDER BY id`, [customerId]),
      pool.query(
        `SELECT u.id, u.tenant_row_id, u.object_id, u.upn, u.display_name, u.mail, u.account_enabled, u.user_type, u.job_title,
                u.department, u.on_prem_synced, u.last_sign_in_at, u.mfa_state, u.mfa_methods, u.is_admin, u.admin_roles,
                u.it_user_id, it.benutzer AS it_user_name, u.removed_in_tenant_at, u.first_seen_at,
                COALESCE((SELECT array_agg(s.friendly_name ORDER BY s.friendly_name)
                            FROM m365_user_licenses ul JOIN m365_subscriptions s ON s.id = ul.subscription_row_id
                           WHERE ul.user_row_id = u.id), '{}') AS licenses
           FROM m365_users u LEFT JOIN it_users it ON it.id = u.it_user_id
          WHERE u.customer_id = $1
          ORDER BY (u.removed_in_tenant_at IS NOT NULL), lower(u.display_name)`,
        [customerId]
      ),
      pool.query(
        `SELECT s.id, s.tenant_row_id, s.sku_id, s.sku_part_number, s.friendly_name, s.free, s.enabled_units, s.consumed_units,
                s.suspended_units, s.warning_units, s.capability_status, s.next_lifecycle_at, s.license_id, l.produkt AS license_name,
                s.removed_in_tenant_at
           FROM m365_subscriptions s LEFT JOIN licenses l ON l.id = s.license_id
          WHERE s.customer_id = $1
          ORDER BY (s.removed_in_tenant_at IS NOT NULL), s.free, lower(s.friendly_name)`,
        [customerId]
      ),
      pool.query(
        `SELECT id, tenant_row_id, kind, m365_user_id, m365_subscription_id, it_user_id, license_id, title, detail, proposed, detected_at
           FROM m365_suggestions WHERE customer_id = $1 AND status = 'pending' ORDER BY kind, detected_at`,
        [customerId]
      ),
      pool.query(
        `SELECT id, tenant_id, trigger, started_by, started_at, finished_at, status, users_count, subscriptions_count,
                suggestions_created, warnings, error
           FROM m365_sync_runs WHERE customer_id = $1 ORDER BY started_at DESC LIMIT 10`,
        [customerId]
      ),
    ]);
    // Kennzahlen: nur aktive Mitgliedskonten, die im Tenant noch existieren. Freigegebene Postfächer
    // und Räume sind in M365 deaktivierte Konten und zählen deshalb nicht mit.
    const live = users.rows.filter((u) => !u.removed_in_tenant_at);
    const members = live.filter((u) => u.user_type !== "Guest" && u.account_enabled);
    res.json({
      configured: settings.configured(),
      canManage: hasPermission(req, "doku.m365"),
      tenants: tenants.rows,
      summary: {
        members: members.length,
        mfaRegistered: members.filter((u) => u.mfa_state === "registered").length,
        mfaMissing: members.filter((u) => u.mfa_state === "not_registered").length,
        mfaUnknown: members.filter((u) => u.mfa_state === "unknown").length,
        guests: live.filter((u) => u.user_type === "Guest").length,
        disabledLicensed: live.filter((u) => !u.account_enabled && u.licenses.length > 0).length,
        admins: live.filter((u) => u.is_admin).length,
        adminsWithoutMfa: live.filter((u) => u.is_admin && u.account_enabled && u.mfa_state === "not_registered").length,
      },
      users: users.rows,
      subscriptions: subs.rows,
      suggestions: suggestions.rows,
      runs: runs.rows,
    });
  });

  app.post("/api/customers/:id/m365/sync", async (req, res) => {
    if (!requirePermission(req, res, "doku.m365")) return;
    const customerId = idOf(req.params.id);
    if (!customerId) return res.status(400).json({ error: "Ungültige ID" });
    if (!(await liveCustomer(customerId))) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!settings.configured()) return res.status(409).json({ error: "Der Abgleich ist auf dem Server nicht eingerichtet (Dienst-Schlüssel SERVICE_KEY_DOKU fehlt)." });
    let result;
    try {
      result = await sync.runAll({ trigger: "manuell", actor: currentUser(req), customerId });
    } catch (err) {
      return res.status(502).json({ error: err.message });
    }
    if (!result.total) return res.status(404).json({ error: "Für diesen Kunden ist kein Microsoft-365-Tenant verbunden (Einstellungen → Microsoft 365)." });
    res.json(result);
  });

  // Einen offenen Vorschlag atomar für sich beanspruchen (Sicherheitsreview 2026-09-26): zwei
  // gleichzeitige Klicks dürfen nicht zweimal anlegen. Wer das UPDATE nicht gewinnt, bekommt 404.
  async function claim(id, status, actor) {
    const r = await pool.query(
      `UPDATE m365_suggestions SET status = $2, reviewed_at = now(), reviewed_by = $3
        WHERE id = $1 AND status = 'pending' RETURNING *`,
      [id, status, actor]
    );
    return r.rows[0] || null;
  }

  async function setStatus(id, status, actor) {
    await pool.query(
      `UPDATE m365_suggestions SET status = $2, reviewed_at = CASE WHEN $2 = 'pending' THEN NULL ELSE now() END, reviewed_by = $3 WHERE id = $1`,
      [id, status, actor]
    );
  }

  // Übernehmen: erst beanspruchen, dann prüfen, ob die Lage noch dieselbe ist (sonst 409, der
  // Vorschlag gilt als überholt), dann schreiben. Scheitert das Schreiben, ist er wieder offen.
  app.post("/api/m365/suggestions/:id/accept", async (req, res) => {
    if (!requirePermission(req, res, "doku.m365")) return;
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "Ungültige ID" });
    const actor = currentUser(req);
    const s = await claim(id, "accepted", actor);
    if (!s) return res.status(404).json({ error: "Dieser Vorschlag ist nicht mehr offen." });
    const stale = async (msg) => {
      await setStatus(id, "superseded", actor);
      return res.status(409).json({ error: msg });
    };
    let result = {};
    try {
      const customer = await liveCustomer(s.customer_id);
      if (!customer) {
        await setStatus(id, "pending", "");
        return res.status(404).json({ error: "Kunde nicht gefunden" });
      }
      const proposed = s.proposed || {};

      if (s.kind === "benutzer_neu") {
        const u = (await pool.query(`SELECT id, it_user_id, removed_in_tenant_at FROM m365_users WHERE id = $1`, [s.m365_user_id])).rows[0];
        if (!u || u.it_user_id || u.removed_in_tenant_at) return stale("Der Benutzer ist inzwischen verknüpft oder im Tenant entfernt.");
        const item = await createRecord(req, "users", s.customer_id, pickProposed("it_users", proposed), "aus Microsoft 365 übernommen");
        await pool.query(`UPDATE m365_users SET it_user_id = $2 WHERE id = $1`, [u.id, item.id]);
        result = { itUserId: item.id };
      } else if (s.kind === "benutzer_verknuepfen") {
        const it = (await pool.query(`SELECT id FROM it_users WHERE id = $1 AND customer_id = $2`, [s.it_user_id, s.customer_id])).rows[0];
        const taken = (await pool.query(`SELECT 1 FROM m365_users WHERE it_user_id = $1 AND id <> $2`, [s.it_user_id, s.m365_user_id])).rows.length;
        const u = (await pool.query(`SELECT id, it_user_id FROM m365_users WHERE id = $1`, [s.m365_user_id])).rows[0];
        if (!it || taken || !u || u.it_user_id) return stale("Benutzer oder Konto sind inzwischen anders verknüpft.");
        await pool.query(`UPDATE m365_users SET it_user_id = $2 WHERE id = $1 AND it_user_id IS NULL`, [u.id, it.id]);
        await logAudit(pool, { customerId: s.customer_id, customerName: customer.name, entityType: "it_user", entityName: s.title, action: "updated", detail: "mit Microsoft 365 verknüpft", actor });
        result = { itUserId: it.id };
      } else if (s.kind === "benutzer_offboarding") {
        // Schreibt nichts: der Techniker arbeitet die Offboarding-Checkliste am Benutzer ab.
        result = { itUserId: s.it_user_id };
      } else if (s.kind === "lizenz_neu") {
        const sub = (await pool.query(`SELECT id, license_id FROM m365_subscriptions WHERE id = $1`, [s.m365_subscription_id])).rows[0];
        if (!sub || sub.license_id) return stale("Das Abonnement ist inzwischen verknüpft.");
        const body = pickProposed("licenses", proposed);
        if (body.ablaufdatum && !DATE_RE.test(body.ablaufdatum)) body.ablaufdatum = "";
        const item = await createRecord(req, "licenses", s.customer_id, body, "aus Microsoft 365 übernommen");
        await pool.query(`UPDATE m365_subscriptions SET license_id = $2 WHERE id = $1`, [sub.id, item.id]);
        result = { licenseId: item.id };
      } else if (s.kind === "lizenz_aenderung") {
        const lic = (await pool.query(`SELECT * FROM licenses WHERE id = $1 AND customer_id = $2`, [s.license_id, s.customer_id])).rows[0];
        const sub = (await pool.query(`SELECT id, license_id FROM m365_subscriptions WHERE id = $1`, [s.m365_subscription_id])).rows[0];
        if (!lic || !sub || (sub.license_id && sub.license_id !== lic.id)) return stale("Lizenz oder Abonnement sind inzwischen anders verknüpft.");
        // Nur schreiben, wenn die Felder noch so aussehen wie beim Vorschlag — sonst hat jemand
        // inzwischen von Hand gepflegt, und das gewinnt.
        const before = proposed.before && typeof proposed.before === "object" ? proposed.before : {};
        const changed = Object.keys(before).filter((k) => String(lic[k] ?? "").trim() !== String(before[k] ?? "").trim());
        if (changed.length) return stale("Die Lizenz wurde seit dem Vorschlag geändert. Der nächste Abgleich schlägt, falls nötig, neu vor.");
        const fields = pickProposed("licenses", proposed);
        delete fields.produkt;
        delete fields.sonstiges;
        if (fields.ablaufdatum !== undefined && !DATE_RE.test(fields.ablaufdatum)) delete fields.ablaufdatum;
        if (Object.keys(fields).length) await updateRecord(req, "licenses", lic.id, fields, "aus Microsoft 365 übernommen");
        if (proposed.link === true) await pool.query(`UPDATE m365_subscriptions SET license_id = $2 WHERE id = $1 AND license_id IS NULL`, [sub.id, lic.id]);
        result = { licenseId: lic.id };
      } else {
        await setStatus(id, "pending", "");
        return res.status(400).json({ error: "Unbekannte Art." });
      }
    } catch (err) {
      await setStatus(id, "pending", "").catch(() => {});
      if (err && err.status === 400) return res.status(400).json({ error: err.message });
      throw err;
    }
    await logAudit(pool, { customerId: s.customer_id, entityType: "m365", entityName: s.title, action: "m365-accepted", detail: s.kind, actor });
    res.json({ ok: true, kind: s.kind, ...result });
  });

  app.post("/api/m365/suggestions/:id/ignore", async (req, res) => {
    if (!requirePermission(req, res, "doku.m365")) return;
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ error: "Ungültige ID" });
    const actor = currentUser(req);
    const s = await claim(id, "ignored", actor);
    if (!s) return res.status(404).json({ error: "Dieser Vorschlag ist nicht mehr offen." });
    await logAudit(pool, { customerId: s.customer_id, entityType: "m365", entityName: s.title, action: "m365-ignored", detail: s.kind, actor });
    res.json({ ok: true });
  });
}

module.exports = { register };
