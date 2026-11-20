// Alarmkanäle aus settings (Welle 3b der Vereinfachung, 2026-11-19): Kanäle pflegt nur noch
// Einstellungen › Kanäle. Die RMM-Alarmregeln (rmm_notification_rules) wählen darin einen Kanal.
//
// Eine Regel mit settings-Kanal trägt die Kanal-ID in settings_channel_id (Migration
// 202611201200_alarmregel_settings_kanal, vorher Präfix 'settings:<ID>' in recipients), dazu
// channel = 'webhook', leere recipients und leeres target_secret. E-Mail- und SMS-Regeln behalten ihr
// Ziel in recipients (Adressen, Authentik-Gruppen, Rufnummern); Gruppen und SMS gibt es in settings
// nicht. Alte Regeln mit Teams-/ntfy-/Webhook-Adresse übernimmt importLegacy() einmalig nach
// settings (idempotent über die Herkunft „doku:rule<id>“) und trägt die Kanal-ID ein; ihre
// Adresse bleibt in der Zeile stehen (nichts verwerfen), gesendet wird danach über settings.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const TIMEOUT_MS = 8000;
const LIST_TTL_MS = 60 * 1000;
// Art der alten Regel → Art in settings. Ein Webhook-Token (Bearer) kennt settings nicht.
const KIND_OF = { teams: "teams", ntfy: "ntfy", webhook: "generic" };
// doku kennt vier Schwerestufen, settings drei.
const SEVERITY = { info: "info", warning: "warning", error: "critical", critical: "critical" };

// Kanal-ID einer Regel oder null (Regel sendet selbst).
function settingsChannelOf(rule) {
  const id = rule && typeof rule.settings_channel_id === "string" ? rule.settings_channel_id : "";
  if (!id || rule.channel === "email" || rule.channel === "sms") return null;
  return ID_RE.test(id) ? id : null;
}

function config() {
  return { baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "") };
}

async function call(method, path, body, deps = {}) {
  const res = await serviceFetch("settings", `${config().baseUrl}${path}`, {
    method,
    iss: "doku",
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    timeoutMs: TIMEOUT_MS,
    ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, ok: res.ok, data: data || {} };
}

let listCache = { at: 0, value: null };
function _resetCache() { listCache = { at: 0, value: null }; }

// Kanäle aus settings (ohne Adressen). Wirft, wenn settings nicht antwortet.
async function listCentral(deps = {}) {
  if (!deps.fresh && listCache.value && Date.now() - listCache.at < LIST_TTL_MS) return listCache.value;
  let r;
  try {
    r = await call("GET", "/api/internal/channels", undefined, deps);
  } catch {
    throw new Error("Einstellungen sind nicht erreichbar — die Kanäle lassen sich gerade nicht laden.");
  }
  if (!r.ok || !Array.isArray(r.data.channels)) throw new Error(`Kanäle aus den Einstellungen nicht lesbar (HTTP ${r.status}).`);
  listCache = { at: Date.now(), value: r.data.channels };
  return r.data.channels;
}

// Nachricht der Alarm-Benachrichtigung (lib/alert-notifier.js messageFor) an einen Kanal zustellen.
async function sendCentral(channelId, msg, deps = {}) {
  let r;
  try {
    r = await call("POST", `/api/internal/channels/${encodeURIComponent(channelId)}/send`, {
      title: msg.title,
      text: msg.text,
      severity: msg.kind === "resolved" ? "info" : SEVERITY[msg.severity] || "info",
      event: `doku.rmm_alert_${/^[a-z]{1,20}$/.test(msg.kind || "") ? msg.kind : "alarm"}`,
      url: msg.url || null,
      customerName: (msg.alert && msg.alert.customer) || null,
    }, deps);
  } catch {
    throw new Error("Zustellung über die Einstellungen fehlgeschlagen: Dienst nicht erreichbar");
  }
  if (!r.ok) throw new Error(`Zustellung über die Einstellungen fehlgeschlagen: ${String(r.data.error || `HTTP ${r.status}`).slice(0, 200)}`);
  return "Einstellungen › Kanäle";
}

// Alte Regeln mit eigener Adresse einmalig nach settings übernehmen. openSecret(rule) → { url, token }.
// Regeln mit Token bleiben stehen (settings kennt keinen Bearer-Token) und zählen als `blocked`.
// Liefert { imported, failed, blocked }.
async function importLegacy(pool, openSecret, deps = {}) {
  const rows = (await pool.query(
    `SELECT * FROM rmm_notification_rules WHERE channel IN ('teams', 'ntfy', 'webhook') AND settings_channel_id IS NULL ORDER BY id`)).rows;
  const out = { imported: 0, failed: 0, blocked: 0 };
  for (const row of rows) {
    const secret = openSecret(row) || {};
    if (!secret.url) { out.failed += 1; continue; }
    if (secret.token) { out.blocked += 1; continue; }
    try {
      const r = await call("POST", "/api/internal/channels/import",
        { key: `doku:rule${row.id}`, name: String(row.name).slice(0, 80), kind: KIND_OF[row.channel], url: secret.url }, deps);
      if ((r.status === 200 || r.status === 201) && r.data.id && ID_RE.test(String(r.data.id))) {
        await pool.query(`UPDATE rmm_notification_rules SET settings_channel_id = $2, updated_at = now() WHERE id = $1 AND settings_channel_id IS NULL`, [row.id, String(r.data.id)]);
        out.imported += 1;
      } else {
        out.failed += 1;
      }
    } catch {
      out.failed += 1;
    }
  }
  if (out.imported) _resetCache();
  return out;
}

// Beim Start und danach stündlich, bis nichts mehr offen ist.
function startLegacyImport(pool, openSecret, intervalMs = 60 * 60 * 1000) {
  const tick = () => importLegacy(pool, openSecret).then((r) => {
    if (r.imported || r.failed || r.blocked) console.log(`doku: Alarmregel-Ziele nach Einstellungen übernommen: ${r.imported}, offen: ${r.failed}, mit Token (bleiben): ${r.blocked}`);
  }).catch((err) => console.error("doku: Übernahme der Alarmregel-Ziele:", err && err.message));
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

module.exports = { ID_RE, settingsChannelOf, listCentral, sendCentral, importLegacy, startLegacyImport, KIND_OF, _resetCache };
