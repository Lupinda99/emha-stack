// Alarmkanäle aus settings (Welle 2 der Vereinfachung, 2026-11-18): Kanäle pflegt nur noch
// Einstellungen › Kanäle. status behält seine Regeln (alert_rules) und wählt darin nur Kanäle von dort.
//
// Damit Regeln, Alarmprotokoll und Fremdschlüssel bleiben, wie sie sind, steht jeder gewählte
// settings-Kanal als schlanke Spiegelzeile in alert_channels (type 'settings', settings_channel_id,
// keine Adresse). Alte, hier angelegte Kanäle (Migration 18 lässt sie stehen) übernimmt
// importLegacy() einmalig nach settings — idempotent über die Herkunft „status:<id>“ — und trägt die
// settings-Kennung ein; ab dann geht auch ihr Versand über settings. Bis dahin (settings nicht
// erreichbar) senden sie wie bisher selbst.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const { UserError } = require("./errors");

const TIMEOUT_MS = 8000;
const LIST_TTL_MS = 60 * 1000;
// Typen von status → Arten in settings.
const KIND_OF = { webhook_teams: "teams", webhook_slack: "slack", webhook_discord: "discord", webhook_generic: "generic", email: "email" };
const SEVERITY = { down: "critical", escalation: "critical", warn: "warning", up: "info", test: "info" };

function config() {
  return {
    baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
    secret: process.env.SETTINGS_INTERNAL_SECRET || "",
  };
}

async function call(method, path, body, deps = {}) {
  const { baseUrl, secret } = config();
  const res = await serviceFetch("settings", `${baseUrl}${path}`, {
    method,
    iss: "status",
    legacySecret: secret,
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    timeoutMs: TIMEOUT_MS,
    ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data: data || {} };
}

let listCache = { at: 0, value: null };
// Kanäle aus settings (ohne Adressen). Wirft UserError, wenn settings nicht antwortet.
async function listCentral(deps = {}) {
  if (!deps.fresh && listCache.value && Date.now() - listCache.at < LIST_TTL_MS) return listCache.value;
  let r;
  try {
    r = await call("GET", "/api/internal/channels", undefined, deps);
  } catch {
    throw new UserError("Einstellungen sind nicht erreichbar — die Kanäle lassen sich gerade nicht laden.", 502);
  }
  if (!r.ok || !Array.isArray(r.data.channels)) throw new UserError(`Kanäle aus den Einstellungen nicht lesbar (HTTP ${r.status}).`, 502);
  listCache = { at: Date.now(), value: r.data.channels };
  return r.data.channels;
}
function _resetCache() {
  listCache = { at: 0, value: null };
}

// Lokale Spiegelzeile zu einem settings-Kanal (anlegen oder Namen nachziehen); liefert die lokale id.
function mirror(db, central) {
  const row = db.prepare("SELECT id, name FROM alert_channels WHERE settings_channel_id = ? ORDER BY id LIMIT 1").get(central.id);
  if (row) {
    if (row.name !== central.name) db.prepare("UPDATE alert_channels SET name = ? WHERE id = ?").run(central.name, row.id);
    return row.id;
  }
  return Number(db.prepare("INSERT INTO alert_channels (name, type, config, active, created_at, settings_channel_id) VALUES (?, 'settings', '{}', 1, ?, ?)")
    .run(central.name, Date.now(), central.id).lastInsertRowid);
}

// Alarm über settings zustellen (event wie lib/alerts.js buildMessage).
async function sendCentral(settingsChannelId, message, event, deps = {}) {
  let r;
  try {
    r = await call("POST", `/api/internal/channels/${encodeURIComponent(settingsChannelId)}/send`, {
      title: message.title,
      text: message.text,
      severity: SEVERITY[event.kind] || "info",
      event: `status.${["down", "up", "warn", "escalation", "test"].includes(event.kind) ? event.kind : "alarm"}`,
      url: event.url || null,
      customerName: event.customerName || null,
    }, deps);
  } catch {
    throw new UserError("Zustellung über die Einstellungen fehlgeschlagen: Dienst nicht erreichbar", 502);
  }
  if (!r.ok) throw new UserError(`Zustellung über die Einstellungen fehlgeschlagen: ${String(r.data.error || `HTTP ${r.status}`).slice(0, 200)}`, 502);
}

// Alte Kanäle einmalig nach settings übernehmen. Keine Daten verwerfen: die Zeile bleibt (mit
// Adresse) stehen und bekommt nur die settings-Kennung. Liefert { imported, failed }.
async function importLegacy(db, deps = {}) {
  const rows = db.prepare("SELECT * FROM alert_channels WHERE settings_channel_id IS NULL AND type <> 'settings' ORDER BY id").all();
  const out = { imported: 0, failed: 0 };
  for (const row of rows) {
    const kind = KIND_OF[row.type];
    let cfg = {};
    try {
      cfg = JSON.parse(row.config || "{}");
    } catch {
      cfg = {};
    }
    const target = kind === "email" ? cfg.to : cfg.url;
    if (!kind || !target) {
      out.failed += 1;
      continue;
    }
    try {
      const r = await call("POST", "/api/internal/channels/import", { key: `status:${row.id}`, name: row.name, kind, url: target }, deps);
      if ((r.status === 200 || r.status === 201) && r.data.id) {
        db.prepare("UPDATE alert_channels SET settings_channel_id = ? WHERE id = ?").run(String(r.data.id), row.id);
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
function startLegacyImport(db, intervalMs = 60 * 60 * 1000) {
  const tick = () => importLegacy(db).then((r) => {
    if (r.imported || r.failed) console.log(`status: Alarmkanäle nach Einstellungen übernommen: ${r.imported}, offen: ${r.failed}`);
  }).catch((err) => console.error("status: Übernahme der Alarmkanäle:", err && err.message));
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

module.exports = { listCentral, mirror, sendCentral, importLegacy, startLegacyImport, KIND_OF, _resetCache };
