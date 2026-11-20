// Microsoft-365-Abgleich in doku (Tiefe-Runde, Paket M365).
//
// Woher: settings (App-Registrierung, Tenant je zentralem Kunden) liefert über seine interne API
// die verbundenen Tenants und je Tenant einen normalisierten Schnappschuss — Zugangsdaten zu
// Microsoft kennt doku nie. Auth: Dienst-Token an settings (serviceFetch, iss doku), SETTINGS_URL.
//
// Was: je Tenant eine Zeile m365_tenants (Kunde über customers.central_id), Benutzer, Abonnements,
// Zuordnung Benutzer ↔ Lizenz, ein Protokolleintrag je Lauf (m365_sync_runs) mit Fehler/Warnungen
// je Tenant. Ein Tenant, der scheitert, hält die übrigen nicht auf.
//
// Nie still überschreiben: it_users/licenses fasst der Abgleich nicht an. Er rechnet Vorschläge
// (lib/m365-match.js) und legt sie in m365_suggestions ab — offene, die nicht mehr zutreffen, werden
// „superseded"; ein ignorierter Befund mit gleichem Fingerabdruck entsteht nicht neu.
//
// Wann: täglich ab 03:00 Berlin (Takt 15 min, Advisory-Lock gegen Mehrfachstart, „schon gelaufen"
// steht in der Datenbank und übersteht Neustarts) und per Knopf „Jetzt abgleichen" je Kunde.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

const { computeSuggestions } = require("./m365-match");
const { berlinParts } = require("./deadline-digest");

const LOCK_M365 = 7757;
const TICK_MS = 15 * 60 * 1000;
const DAILY_HOUR = 3;
const MAX_TEXT = 500;

function cut(v, n = MAX_TEXT) {
  return String(v ?? "").slice(0, n);
}

function settingsConfig(env = process.env) {
  return {
    baseUrl: String(env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
  };
}

// Schmaler Client für settings' interne M365-API. Fehler als Error mit .status und Klartext.
function createSettingsM365Client({ fetch: fetchImpl, env = process.env } = {}) {
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  async function get(path, timeoutMs) {
    const { baseUrl } = settingsConfig(env);
    if (!serviceAuth.canCall("settings")) throw Object.assign(new Error("Dienst-Schlüssel SERVICE_KEY_DOKU fehlt — der Abgleich mit Microsoft 365 ist nicht eingerichtet."), { status: 503, code: "nicht-eingerichtet" });
    let res;
    try {
      res = await serviceFetch("settings", `${baseUrl}/api/internal/m365${path}`, { fetch: f, headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw Object.assign(new Error(`Einstellungen nicht erreichbar (${err.name === "TimeoutError" ? "Zeitüberschreitung" : err.message}).`), { status: 502 });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 403) throw Object.assign(new Error("Einstellungen lehnen den Abgleich ab (Dienst-Token nicht zugelassen)."), { status: 502 });
    if (!res.ok) throw Object.assign(new Error(cut((data && data.error) || `Einstellungen antworten mit ${res.status}.`, 400)), { status: res.status });
    return data;
  }
  return {
    configured: () => serviceAuth.canCall("settings", env),
    tenants: () => get("/tenants", 15000),
    snapshot: (tenantId) => get(`/tenants/${encodeURIComponent(tenantId)}/snapshot`, 180000),
  };
}

// --- Schnappschuss ablegen (eine Transaktion je Tenant) -------------------------------------------
async function applySnapshot(client, { tenantRowId, customerId, snap }) {
  const userIds = new Map();
  for (const u of snap.users || []) {
    const r = await client.query(
      `INSERT INTO m365_users (tenant_row_id, customer_id, object_id, upn, display_name, mail, account_enabled, user_type,
                               job_title, department, on_prem_synced, last_sign_in_at, mfa_state, mfa_methods, is_admin, admin_roles,
                               first_seen_at, last_seen_at, removed_in_tenant_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::text[], $15, $16::text[], now(), now(), NULL)
       ON CONFLICT (tenant_row_id, object_id) DO UPDATE SET
         upn = EXCLUDED.upn, display_name = EXCLUDED.display_name, mail = EXCLUDED.mail,
         account_enabled = EXCLUDED.account_enabled, user_type = EXCLUDED.user_type, job_title = EXCLUDED.job_title,
         department = EXCLUDED.department, on_prem_synced = EXCLUDED.on_prem_synced,
         last_sign_in_at = COALESCE(EXCLUDED.last_sign_in_at, m365_users.last_sign_in_at),
         mfa_state = EXCLUDED.mfa_state, mfa_methods = EXCLUDED.mfa_methods, is_admin = EXCLUDED.is_admin,
         admin_roles = EXCLUDED.admin_roles, last_seen_at = now(), removed_in_tenant_at = NULL
       RETURNING id`,
      [
        tenantRowId, customerId, cut(u.objectId, 64), cut(u.upn, 256), cut(u.displayName, 256), cut(u.mail, 256),
        u.accountEnabled !== false, u.userType === "Guest" ? "Guest" : "Member", cut(u.jobTitle, 256), cut(u.department, 256),
        u.onPremSynced === true, u.lastSignInAt || null,
        ["registered", "not_registered"].includes(u.mfaState) ? u.mfaState : "unknown",
        (u.mfaMethods || []).slice(0, 20).map((m) => cut(m, 60)), u.isAdmin === true, (u.adminRoles || []).slice(0, 30).map((m) => cut(m, 120)),
      ]
    );
    userIds.set(u.objectId, { id: r.rows[0].id, skuIds: u.skuIds || [] });
  }
  // now() ist in der Transaktion konstant: wer in diesem Lauf nicht vorkam, hat ein älteres last_seen_at.
  await client.query(
    `UPDATE m365_users SET removed_in_tenant_at = now() WHERE tenant_row_id = $1 AND removed_in_tenant_at IS NULL AND last_seen_at < now()`,
    [tenantRowId]
  );

  const subIds = new Map();
  for (const s of snap.subscriptions || []) {
    const r = await client.query(
      `INSERT INTO m365_subscriptions (tenant_row_id, customer_id, sku_id, sku_part_number, friendly_name, free, enabled_units,
                                       consumed_units, suspended_units, warning_units, capability_status, next_lifecycle_at,
                                       first_seen_at, last_seen_at, removed_in_tenant_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now(), now(), NULL)
       ON CONFLICT (tenant_row_id, sku_id) DO UPDATE SET
         sku_part_number = EXCLUDED.sku_part_number, friendly_name = EXCLUDED.friendly_name, free = EXCLUDED.free,
         enabled_units = EXCLUDED.enabled_units, consumed_units = EXCLUDED.consumed_units,
         suspended_units = EXCLUDED.suspended_units, warning_units = EXCLUDED.warning_units,
         capability_status = EXCLUDED.capability_status, next_lifecycle_at = EXCLUDED.next_lifecycle_at,
         last_seen_at = now(), removed_in_tenant_at = NULL
       RETURNING id`,
      [
        tenantRowId, customerId, cut(s.skuId, 64), cut(s.skuPartNumber, 120), cut(s.friendlyName, 200), s.free === true,
        Number(s.enabledUnits) || 0, Number(s.consumedUnits) || 0, Number(s.suspendedUnits) || 0, Number(s.warningUnits) || 0,
        cut(s.capabilityStatus, 40), s.nextLifecycleAt || null,
      ]
    );
    subIds.set(s.skuId, r.rows[0].id);
  }
  await client.query(
    `UPDATE m365_subscriptions SET removed_in_tenant_at = now() WHERE tenant_row_id = $1 AND removed_in_tenant_at IS NULL AND last_seen_at < now()`,
    [tenantRowId]
  );

  await client.query(`DELETE FROM m365_user_licenses WHERE user_row_id IN (SELECT id FROM m365_users WHERE tenant_row_id = $1)`, [tenantRowId]);
  const pairs = [];
  for (const { id, skuIds } of userIds.values()) for (const sku of skuIds) if (subIds.has(sku)) pairs.push([id, subIds.get(sku)]);
  if (pairs.length) {
    await client.query(
      `INSERT INTO m365_user_licenses (user_row_id, subscription_row_id)
       SELECT * FROM unnest($1::int[], $2::int[]) ON CONFLICT DO NOTHING`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])]
    );
  }
  return { users: userIds.size, subscriptions: subIds.size };
}

// Vorschläge neu rechnen und abgleichen. Liefert die Zahl NEU angelegter Vorschläge.
async function refreshSuggestions(client, { tenantRowId, customerId }) {
  // Nacheinander: ein Client (Transaktion) verträgt keine parallelen Abfragen.
  const users = await client.query(
    `SELECT u.*, (SELECT count(*)::int FROM m365_user_licenses ul WHERE ul.user_row_id = u.id) AS sku_count
       FROM m365_users u WHERE u.tenant_row_id = $1`,
    [tenantRowId]
  );
  const subs = await client.query(`SELECT * FROM m365_subscriptions WHERE tenant_row_id = $1`, [tenantRowId]);
  const itUsers = await client.query(`SELECT id, benutzer, email FROM it_users WHERE customer_id = $1`, [customerId]);
  const licenses = await client.query(`SELECT id, produkt, lizenz, ablaufdatum FROM licenses WHERE customer_id = $1`, [customerId]);
  const found = computeSuggestions({ users: users.rows, subs: subs.rows, itUsers: itUsers.rows, licenses: licenses.rows });
  const keys = new Set(found.map((x) => `${x.kind}|${x.fingerprint}`));

  const existing = await client.query(`SELECT id, kind, fingerprint, status FROM m365_suggestions WHERE tenant_row_id = $1 AND status IN ('pending', 'ignored')`, [tenantRowId]);
  const pending = new Set();
  const ignored = new Set();
  for (const r of existing.rows) (r.status === "pending" ? pending : ignored).add(`${r.kind}|${r.fingerprint}`);
  const stale = existing.rows.filter((r) => r.status === "pending" && !keys.has(`${r.kind}|${r.fingerprint}`)).map((r) => r.id);
  if (stale.length) {
    await client.query(`UPDATE m365_suggestions SET status = 'superseded', reviewed_at = now(), reviewed_by = 'Abgleich' WHERE id = ANY($1::int[])`, [stale]);
  }
  let created = 0;
  for (const x of found) {
    const key = `${x.kind}|${x.fingerprint}`;
    if (pending.has(key) || ignored.has(key)) continue;
    await client.query(
      `INSERT INTO m365_suggestions (customer_id, tenant_row_id, kind, m365_user_id, m365_subscription_id, it_user_id, license_id, title, detail, proposed, fingerprint)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11) ON CONFLICT DO NOTHING`,
      [customerId, tenantRowId, x.kind, x.m365UserId || null, x.m365SubscriptionId || null, x.itUserId || null, x.licenseId || null,
       cut(x.title, 300), cut(x.detail, 1000), JSON.stringify(x.proposed || {}), cut(x.fingerprint, 600)]
    );
    created += 1;
  }
  return created;
}

// --- Lauf -------------------------------------------------------------------------------------------
function createM365Sync({ pool, settings, log = console, logAudit = null }) {
  const running = new Set(); // tenant_id, gegen gleichzeitige Läufe desselben Tenants

  async function syncTenant(t, { trigger, actor }) {
    const cust = await pool.query(`SELECT id, name FROM customers WHERE central_id = $1 AND deleted_at IS NULL`, [t.customerCentralId]);
    if (!cust.rows.length) return { tenantId: t.tenantId, skipped: "kunde-unbekannt" };
    const customerId = cust.rows[0].id;
    const tid = String(t.tenantId).toLowerCase();
    // Tenant einem anderen Kunden neu zugeordnet (in settings getrennt und neu verbunden): die alten
    // Daten gehören zum alten Kunden und gehen mit, statt unter falschem Kunden weiterzuleben.
    await pool.query(`DELETE FROM m365_tenants WHERE tenant_id = $1 AND customer_id <> $2`, [tid, customerId]);
    const tRow = (await pool.query(
      `INSERT INTO m365_tenants (customer_id, tenant_id, display_name, primary_domain, demo, connected, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, now())
       ON CONFLICT (tenant_id) DO UPDATE SET display_name = EXCLUDED.display_name, primary_domain = EXCLUDED.primary_domain,
         demo = EXCLUDED.demo, connected = true, updated_at = now()
       RETURNING id`,
      [customerId, tid, cut(t.tenantName, 200), cut(t.primaryDomain, 200), !!t.demo]
    )).rows[0];
    if (running.has(tid)) return { tenantId: tid, customerId, skipped: "laeuft" };
    running.add(tid);
    const run = (await pool.query(
      `INSERT INTO m365_sync_runs (tenant_row_id, customer_id, tenant_id, trigger, started_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tRow.id, customerId, tid, trigger, cut(actor, 200)]
    )).rows[0];
    let result;
    try {
      const snap = await settings.snapshot(tid);
      const client = await pool.connect();
      let counts;
      let created;
      try {
        await client.query("BEGIN");
        counts = await applySnapshot(client, { tenantRowId: tRow.id, customerId, snap });
        created = await refreshSuggestions(client, { tenantRowId: tRow.id, customerId });
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      const warnings = (snap.warnings || []).map((w) => cut(w, 400)).slice(0, 20);
      const status = warnings.length ? "warnung" : "ok";
      const caps = snap.capabilities || {};
      await pool.query(
        `UPDATE m365_sync_runs SET finished_at = now(), status = $2, users_count = $3, subscriptions_count = $4,
                suggestions_created = $5, warnings = $6::jsonb WHERE id = $1`,
        [run.id, status, counts.users, counts.subscriptions, created, JSON.stringify(warnings)]
      );
      await pool.query(
        `UPDATE m365_tenants SET last_sync_at = now(), last_status = $2, last_error = '', mfa_source = $3,
                sign_in_available = $4, entra_p1 = $5, demo = $6,
                display_name = COALESCE(NULLIF($7, ''), display_name), primary_domain = COALESCE(NULLIF($8, ''), primary_domain),
                updated_at = now() WHERE id = $1`,
        [tRow.id, status, caps.mfaReport === "ok" ? "ok" : "nicht-verfuegbar", caps.signIn === true, typeof caps.entraP1 === "boolean" ? caps.entraP1 : null,
         !!snap.demo, cut(snap.organization && snap.organization.displayName, 200), cut(snap.organization && snap.organization.primaryDomain, 200)]
      );
      result = { tenantId: tid, customerId, status, users: counts.users, subscriptions: counts.subscriptions, suggestions: created, warnings };
    } catch (err) {
      const msg = cut(err.message || "Abgleich fehlgeschlagen", 400);
      await pool.query(`UPDATE m365_sync_runs SET finished_at = now(), status = 'fehler', error = $2 WHERE id = $1`, [run.id, msg]).catch(() => {});
      await pool.query(`UPDATE m365_tenants SET last_sync_at = now(), last_status = 'fehler', last_error = $2, updated_at = now() WHERE id = $1`, [tRow.id, msg]).catch(() => {});
      result = { tenantId: tid, customerId, status: "fehler", error: msg };
    } finally {
      running.delete(tid);
    }
    if (logAudit) {
      logAudit(pool, {
        customerId, customerName: cust.rows[0].name, entityType: "m365", entityName: t.tenantName || tid,
        action: "m365-sync", detail: result.status === "fehler" ? `Abgleich fehlgeschlagen: ${result.error}` : `Abgleich (${trigger}): ${result.users} Benutzer, ${result.subscriptions} Abonnements, ${result.suggestions} neue Vorschläge`,
        actor: actor || "system", result: result.status === "fehler" ? "error" : "ok",
      }).catch((e) => log.error("audit (m365):", e.message));
    }
    return result;
  }

  // Alle (oder die Tenants EINES doku-Kunden). Wirft nur, wenn settings gar nicht antwortet.
  async function runAll({ trigger = "manuell", actor = "system", customerId = null } = {}) {
    const list = await settings.tenants();
    const tenants = Array.isArray(list.tenants) ? list.tenants : [];
    const listed = tenants.map((t) => String(t.tenantId).toLowerCase());
    // Nicht mehr geliefert (getrennt oder Abgleich aus): als getrennt markieren, Daten bleiben.
    await pool.query(
      `UPDATE m365_tenants SET connected = false, updated_at = now() WHERE connected = true AND NOT (tenant_id = ANY($1::text[]))${customerId ? " AND customer_id = $2" : ""}`,
      customerId ? [listed, customerId] : [listed]
    );
    let wanted = tenants;
    if (customerId) {
      const c = await pool.query(`SELECT central_id FROM customers WHERE id = $1`, [customerId]);
      const central = c.rows[0] && c.rows[0].central_id;
      wanted = tenants.filter((t) => central && t.customerCentralId === central);
    }
    const results = [];
    for (const t of wanted) results.push(await syncTenant(t, { trigger, actor }));
    return { demoMode: !!list.demoMode, total: wanted.length, results };
  }

  // Täglicher Takt: ab DAILY_HOUR Berlin, wenn in den letzten 20 h kein täglicher Lauf stattfand.
  async function dailyTick({ now = Date.now() } = {}) {
    if (!settings.configured()) return { skipped: "kein-secret" };
    if (berlinParts(now).hour < DAILY_HOUR) return { skipped: "zu-frueh" };
    const client = await pool.connect();
    try {
      const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_M365])).rows[0].ok;
      if (!got) return { skipped: "gesperrt" };
      try {
        const recent = await client.query(`SELECT 1 FROM m365_sync_runs WHERE trigger = 'taeglich' AND started_at > now() - interval '20 hours' LIMIT 1`);
        if (recent.rows.length) return { skipped: "schon-gelaufen" };
        const result = await runAll({ trigger: "taeglich", actor: "system" });
        // Merker auch ohne Tenant (sonst fragte jeder Takt settings erneut). Antwortet settings gar
        // nicht, wirft runAll vorher — dann kein Merker, der nächste Takt versucht es wieder.
        await client.query(`INSERT INTO m365_sync_runs (trigger, started_by, status, finished_at) VALUES ('taeglich', 'system', 'ok', now())`);
        return result;
      } finally {
        await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_M365]).catch(() => {});
      }
    } catch (err) {
      log.error("doku: M365-Abgleich fehlgeschlagen:", err.message);
      return { error: err.message };
    } finally {
      client.release();
    }
  }

  function start(intervalMs = TICK_MS) {
    if (!settings.configured()) return null;
    const timer = setInterval(() => { dailyTick().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  return { runAll, syncTenant, dailyTick, start };
}

// Verlängerungen für GET /api/ablauf und die Fristen-Erinnerungen (Art 'm365').
async function expiringSubscriptions(pool, { days, customerId = null, activeOnly = false }) {
  const params = [days];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND s.customer_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT s.id, s.customer_id, c.name AS customer_name, s.friendly_name, s.sku_part_number, s.enabled_units,
            to_char(s.next_lifecycle_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD') AS date
       FROM m365_subscriptions s
       JOIN m365_tenants t ON t.id = s.tenant_row_id
       JOIN customers c ON c.id = s.customer_id
      WHERE s.next_lifecycle_at IS NOT NULL AND s.removed_in_tenant_at IS NULL AND NOT s.free AND s.enabled_units > 0
        AND t.connected
        AND (s.next_lifecycle_at AT TIME ZONE 'Europe/Berlin')::date <= (now() + ($1 || ' days')::interval)::date
        AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
      ORDER BY s.next_lifecycle_at ASC`,
    params
  );
  return rows;
}

module.exports = { createSettingsM365Client, createM365Sync, applySnapshot, refreshSuggestions, expiringSubscriptions, LOCK_M365 };
