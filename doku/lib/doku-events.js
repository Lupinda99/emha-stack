// Ereignisse aus doku (Ereignis-Rückgrat, 2026-10-01) — die Bibliothek lag hier seit Phase B,
// emittiert wurde nichts. Jetzt:
//
//   device.created / device.linked / credential.viewed   aus dem zentralen Verlauf (logAudit in
//                                                         server.js ruft fromAudit())
//   alarm.raised / alarm.resolved, backup.failed /       aus dem einen Weg, den jeder Alarmwechsel
//   backup.ok_again                                       nimmt (lib/alert-tickets.js flush → fromAlerts())
//   av.threat                                             neue Bedrohungen (av-engine.js)
//   patch.failed                                          Installationsergebnis (patch-engine.js)
//   device.offline / device.online                        Zustandswechsel, nicht je Herzschlag
//                                                         (rmm-monitor.js → trackPresence())
//   maintenance.started / maintenance.ended               Wartungsfenster beginnt / endet (lib/maintenance-series.js, Minutentakt)
//   device.health_dropped                                 Gesundheitsscore fällt unter 60, einmal je
//                                                         Unterschreitung (lib/health-score-store.js)
//   policy.deviation                                      neue Grundschutz-Abweichung mit Schwere hoch
//                                                         (lib/compliance-store.js)
//   device.rebooted / hardware.changed /                  aus Inventar, Messwerten und Softwarebestand
//   software.installed / software.removed                 (lib/device-events.js → fromDeviceEvents())
//   rmm.signature_rejected                                Signatur abgelehnt — Server beim Annehmen oder
//                                                         Gerät in „erzwingen" (lib/signing.js)
//   rmm.canary_triggered                                  Köderdatei ausgelöst: erste Meldung einer Auslösung
//                                                         und Wechsel der Isolierung (lib/canary-store.js)
//
// Grundsätze: Ereignisse sind Anzeige, kein Audit. Nichts hier darf eine Fachänderung kippen —
// jede Funktion fängt ihre Fehler, und geschrieben wird über den Pool, nie über den Transaktions-
// Client des Aufrufers (ein Fehler dort bräche dessen Transaktion ab). In `data` nur Kennungen,
// Namen und Zustände — von Zugangsdaten nur der Verweis (Tabelle/Datensatz), nie ein Inhalt.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");

let lib = null;
try {
  lib = require("@emha/stack-core/stack-events");
} catch {
  lib = null;
}

const ONLINE_MS = 15 * 60 * 1000; // wie av-engine/backup-engine isOnline()

const state = { emitter: null, pool: null, publicBase: "", centralCache: new Map() };

// --- Zuhörer im Prozess (Paket P5 automation, lib/automation-engine.js) ---------------------------
// Jedes Ereignis, das emit() erzeugt, geht zusätzlich an die Zuhörer hier — in-process, ohne
// Polling, unabhängig davon, ob die Outbox an ist. Ein Zuhörer bekommt die LOKALE Sicht (Kunden-ID
// von doku, Gerät/Agent aus dem Betreff) und läuft entkoppelt (setImmediate): er kann die
// Fachänderung weder aufhalten noch kippen. Ereignisse, die eine Automatik selbst ausgelöst hat
// (asAutomation()), tragen source: "automation" — die Engine lässt sie liegen (Schleifenschutz).
const listeners = new Set();
const scope = new AsyncLocalStorage();

function subscribe(fn) {
  if (typeof fn !== "function") throw new Error("doku-events: Zuhörer muss eine Funktion sein");
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// fn läuft „als Automatik": Ereignisse darin lösen keine Regel aus.
function asAutomation(fn) {
  return scope.run({ automation: true }, fn);
}
function inAutomation() {
  const s = scope.getStore();
  return !!(s && s.automation);
}

// Gibt es überhaupt jemanden, der Ereignisse will (Outbox oder Zuhörer)?
function active() {
  return !!state.emitter || listeners.size > 0;
}

function localView({ type, customerId, actor, subject, data, eventId, source }) {
  const s = subject || {};
  const num = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return {
    type, eventId, customerId: num(customerId), actor: actor || null, subject: s, data: data || {}, source: source || "",
    deviceId: s.type === "device" ? num(s.id) : null,
    agentId: s.type === "agent" ? num(s.id) : null,
  };
}

function dispatch(view) {
  for (const fn of listeners) {
    setImmediate(() => {
      try {
        Promise.resolve(fn(view)).catch((err) => console.warn(`doku: Zuhörer für ${view.type} gescheitert:`, err.message));
      } catch (err) {
        console.warn(`doku: Zuhörer für ${view.type} gescheitert:`, err.message);
      }
    });
  }
}

function flushDeferred(views) {
  for (const v of views || []) dispatch(v);
}

function publicBase() {
  if (state.publicBase) return state.publicBase;
  const domain = process.env.DOMAIN || "localhost";
  return String(process.env.PUBLIC_BASE_URL || `https://doku.${domain}`).replace(/\/+$/, "");
}

// Im Dienst: Emitter mit Postgres-Outbox (Migration 059). Ohne Geheimnis oder Bibliothek aus.
function start(pool, { baseUrl = process.env.CUSTOMERS_URL || "http://customers:3000", log = console } = {}) {
  state.pool = pool;
  if (!lib || !serviceAuth.canCall("customers")) {
    if (log && typeof log.warn === "function") log.warn("doku: Ereignisse aus (Dienst-Schlüssel oder lib/stack-events.js fehlt).");
    return null;
  }
  state.emitter = lib.createEventEmitter({ app: "doku", baseUrl, adapter: lib.pgOutbox(pool), log });
  Promise.resolve(state.emitter.start()).catch((err) => log.warn("doku: Ereignis-Outbox konnte nicht starten:", err.message));
  return state.emitter;
}

// Für Tests: eigener Emitter (z. B. mit In-Memory-Adapter) und eigener Pool.
function useForTests({ emitter = null, pool = null, base = "" } = {}) {
  state.emitter = emitter;
  state.pool = pool;
  state.publicBase = base;
  state.centralCache.clear();
}

function emitter() {
  return state.emitter;
}

// Zentrale Kunden-uuid (customers) zur lokalen Kunden-ID, 5 min gemerkt.
async function centralIdOf(db, customerId) {
  if (customerId == null) return null;
  const key = Number(customerId);
  const hit = state.centralCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.id;
  const { rows } = await db.query("SELECT central_id FROM customers WHERE id = $1", [key]);
  const id = (rows[0] && rows[0].central_id) || null;
  state.centralCache.set(key, { id, at: Date.now() });
  return id;
}

function deviceUrl(customerId, deviceId) {
  return `${publicBase()}/#/kunden/${customerId}/geraete/${deviceId}`;
}

function deviceSubject(customerId, deviceId, name) {
  return {
    type: "device",
    id: String(deviceId),
    label: String(name || `Gerät ${deviceId}`).slice(0, 300),
    url: deviceUrl(customerId, deviceId),
    ref: `emha:doku:device:g${deviceId}`,
  };
}

// `outbox` geht an die Outbox weiter: { client } legt das Ereignis in die offene Transaktion dieses
// Clients (nur für eigene Transaktionen wie in trackPresence, nie die eines Aufrufers).
// outbox.deferred (Array): die Zuhörer bekommen das Ereignis NICHT sofort, der Aufrufer reicht es
// nach seinem COMMIT weiter (flushDeferred) — ein zurückgerolltes Ereignis löst keine Regel aus.
async function emit(db, { type, customerId, actor, subject, data }, outbox = {}) {
  const e = state.emitter;
  if (!e && !listeners.size) return null;
  const eventId = crypto.randomUUID();
  const fromAutomation = inAutomation();
  const payloadData = fromAutomation ? { ...(data || {}), source: "automation" } : data;
  const { deferred, ...outboxOpts } = outbox || {};
  if (listeners.size) {
    const view = localView({ type, customerId, actor, subject, data: payloadData, eventId, source: fromAutomation ? "automation" : "" });
    if (Array.isArray(deferred)) deferred.push(view);
    else dispatch(view);
  }
  if (!e) return null;
  try {
    const central = await centralIdOf(db || state.pool, customerId);
    return e.emit({
      schema: "stack.event/1",
      event_id: eventId,
      type,
      ts: new Date().toISOString(),
      customer_id: central,
      actor: actor || { kind: "system", name: "doku" },
      subject,
      data: payloadData,
    }, outboxOpts);
  } catch (err) {
    console.warn(`doku: Ereignis ${type} nicht abgelegt:`, err.message);
    return null;
  }
}

function actorOf(name) {
  const n = String(name || "").trim();
  if (!n || n === "system" || n === "unbekannt") return { kind: "system", name: "doku" };
  return { kind: "user", name: n.slice(0, 150) };
}

// --- aus dem Verlauf (logAudit) -------------------------------------------------------------------
// entry = Argument von logAudit(). Liefert ein Promise, wirft nie; logAudit wartet nicht darauf.
async function fromAudit(entry) {
  try {
    const e = entry || {};
    const db = state.pool;
    if (!active() || !db) return null;
    const type = String(e.entityType || "");
    if ((type === "general_device" || type === "general_devices") && e.action === "created") {
      const id = Number.isInteger(e.recordId) ? e.recordId : Number.isInteger(e.deviceId) ? e.deviceId : null;
      if (!id) return null;
      return emit(db, {
        type: "device.created", customerId: e.customerId, actor: actorOf(e.actor),
        subject: deviceSubject(e.customerId, id, e.entityName),
        data: { device: String(e.entityName || `Gerät ${id}`).slice(0, 200) },
      });
    }
    if (type === "rmm_agents" && e.action === "linked" && Number.isInteger(e.deviceId)) {
      const name = await deviceName(db, e.deviceId);
      return emit(db, {
        type: "device.linked", customerId: e.customerId, actor: actorOf(e.actor),
        subject: deviceSubject(e.customerId, e.deviceId, name),
        data: { device: String(name || e.entityName || "").slice(0, 200) || `Gerät ${e.deviceId}`, agent: String(e.entityName || "").slice(0, 200) },
      });
    }
    if (e.action === "secret-revealed" || e.action === "secret-copied") {
      // Nur der Verweis: Tabelle und Datensatz, nie Feldinhalt. Der Name ist die Bezeichnung des
      // Datensatzes („Firewall Admin", „LAPS SRV-01"), kein Geheimnis.
      const table = String(e.recordTable || type || "zugang").replace(/[^a-z_]/gi, "").slice(0, 40) || "zugang";
      const recordId = Number.isInteger(e.recordId) ? e.recordId : null;
      return emit(db, {
        type: "credential.viewed", customerId: e.customerId, actor: actorOf(e.actor),
        subject: {
          type: "credential",
          id: recordId ? `${table}:${recordId}` : table,
          label: String(e.entityName || "Zugangsdaten").slice(0, 300),
          url: Number.isInteger(e.deviceId) ? deviceUrl(e.customerId, e.deviceId) : null,
          ...(recordId ? { ref: `emha:doku:credential:${recordId}` } : {}),
        },
        data: { record: recordId ? `${table}:${recordId}` : table, purpose: e.action === "secret-copied" ? "kopiert" : "angezeigt" },
      });
    }
  } catch (err) {
    console.warn("doku: Ereignis aus dem Verlauf nicht abgelegt:", err.message);
  }
  return null;
}

async function deviceName(db, id) {
  try {
    const { rows } = await db.query("SELECT name FROM general_devices WHERE id = $1", [id]);
    return rows[0] ? rows[0].name : null;
  } catch {
    return null;
  }
}

// --- Alarme (lib/alert-tickets.js flush) ----------------------------------------------------------
// events = [{ alertId, state: firing | resolved | stale }]. Ein Alarm der Datensicherung heißt
// backup.failed/backup.ok_again; eine Virenschutz-Bedrohung meldet av.threat selbst (kein zweites
// alarm.raised); alles andere alarm.raised/alarm.resolved.
async function fromAlerts(db, events) {
  try {
    if (!active() || !Array.isArray(events) || !events.length) return 0;
    const ids = [...new Set(events.map((e) => Number(e.alertId)).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return 0;
    const pool = state.pool || db;
    const { rows } = await pool.query(
      `SELECT al.id, al.customer_id, al.general_device_id, al.device_name, al.title, al.severity, al.kind, al.ticket_external_id, c.deleted_at
         FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id WHERE al.id = ANY($1::int[])`, [ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    let n = 0;
    for (const ev of events) {
      const a = byId.get(Number(ev.alertId));
      if (!a || a.deleted_at) continue;
      const firing = ev.state === "firing";
      let type;
      if (a.kind === "backup") type = firing ? "backup.failed" : ev.state === "resolved" ? "backup.ok_again" : "alarm.resolved";
      else if (firing && String(a.ticket_external_id || "").startsWith("av:threats:")) continue;
      else type = firing ? "alarm.raised" : "alarm.resolved";
      const subject = a.general_device_id
        ? { ...deviceSubject(a.customer_id, a.general_device_id, a.device_name), url: `${publicBase()}/#/rmm/alarme?alarm=${a.id}` }
        : { type: "alarm", id: String(a.id), label: String(a.title || "Alarm").slice(0, 300), url: `${publicBase()}/#/rmm/alarme?alarm=${a.id}` };
      const data = { alarm: String(a.title || "Alarm").slice(0, 200), alarmId: a.id };
      if (type === "alarm.raised") data.severity = String(a.severity || "warning");
      if (a.kind) data.kind = String(a.kind).slice(0, 30);
      if (ev.state === "stale") data.reason = "Zustand unbekannt";
      if (await emit(pool, { type, customerId: a.customer_id, subject, data })) n++;
    }
    return n;
  } catch (err) {
    console.warn("doku: Alarm-Ereignisse nicht abgelegt:", err.message);
    return 0;
  }
}

// --- Virenschutz / Patches ------------------------------------------------------------------------
async function avThreat(db, agent, threats) {
  try {
    if (!active() || !agent || !Array.isArray(threats) || !threats.length) return null;
    const names = [...new Set(threats.map((t) => String(t.name || "").trim()).filter(Boolean))].slice(0, 3).map((s) => s.slice(0, 120));
    const subject = agent.general_device_id
      ? deviceSubject(agent.customer_id, agent.general_device_id, agent.hostname)
      : { type: "agent", id: String(agent.id), label: String(agent.hostname || `Agent ${agent.id}`).slice(0, 300) };
    return emit(state.pool || db, { type: "av.threat", customerId: agent.customer_id, subject, data: { count: threats.length, names } });
  } catch (err) {
    console.warn("doku: av.threat nicht abgelegt:", err.message);
    return null;
  }
}

// items = [{ update_id, kb?, title? }] der fehlgeschlagenen Updates eines Installationslaufs.
async function patchFailed(db, agent, items) {
  try {
    if (!active() || !agent || !Array.isArray(items) || !items.length) return null;
    const kbs = [...new Set(items.map((i) => String(i.kb || "").trim()).filter(Boolean))].slice(0, 5).map((s) => s.slice(0, 20));
    const subject = agent.general_device_id
      ? deviceSubject(agent.customer_id, agent.general_device_id, agent.hostname)
      : { type: "agent", id: String(agent.id), label: String(agent.hostname || `Agent ${agent.id}`).slice(0, 300) };
    return emit(state.pool || db, { type: "patch.failed", customerId: agent.customer_id, subject, data: { count: items.length, ...(kbs.length ? { kbs } : {}) } });
  } catch (err) {
    console.warn("doku: patch.failed nicht abgelegt:", err.message);
    return null;
  }
}

// --- Gesundheitsscore (Paket D1) ------------------------------------------------------------------
// row = Gerätezeile aus lib/health-score-store.js ({ agentId, customerId, deviceId, name, score,
// reasons, previous }). Der Tagesjob ruft das mit { client } in SEINER Transaktion: Tageswert und
// Ereignis entstehen zusammen oder gar nicht — ein zweiter Lauf am selben Tag meldet nicht erneut.
async function healthDropped(db, row, outbox = {}) {
  try {
    if (!active() || !row) return null;
    const subject = row.deviceId
      ? deviceSubject(row.customerId, row.deviceId, row.name)
      : { type: "agent", id: String(row.agentId), label: String(row.name || `Agent ${row.agentId}`).slice(0, 300) };
    const main = Array.isArray(row.reasons) && row.reasons.length ? row.reasons[0] : null;
    const data = {
      device: String(row.name || "").slice(0, 200) || `Gerät ${row.deviceId || row.agentId}`,
      score: Number(row.score),
      ...(Number.isFinite(Number(row.previous)) && row.previous !== null ? { previous: Number(row.previous) } : {}),
      ...(main ? { reason: `−${main.points} ${String(main.text || "")}`.slice(0, 200) } : {}),
    };
    return emit(db || state.pool, { type: "device.health_dropped", customerId: row.customerId, subject, data }, outbox);
  } catch (err) {
    console.warn("doku: device.health_dropped nicht abgelegt:", err.message);
    return null;
  }
}

// --- Grundschutz (Paket G2) -----------------------------------------------------------------------
// row = { agentId, customerId, deviceId, name, kind, rule, severity, detail } aus lib/compliance-store.js.
// Nur bei NEUER Abweichung mit Schwere hoch (die Auswahl trifft der Abgleich); in dessen Transaktion
// ({ client }), damit Zustand und Ereignis zusammen entstehen. `detail` ist der Befund in Worten
// (Programm- oder Kontoname), nie ein Geheimnis.
async function policyDeviation(db, row, outbox = {}) {
  try {
    if (!state.emitter || !row) return null;
    const subject = row.deviceId
      ? deviceSubject(row.customerId, row.deviceId, row.name)
      : { type: "agent", id: String(row.agentId), label: String(row.name || `Agent ${row.agentId}`).slice(0, 300) };
    const data = {
      device: String(row.name || "").slice(0, 200) || `Gerät ${row.deviceId || row.agentId}`,
      rule: String(row.rule || row.kind || "Grundschutz").slice(0, 200),
      kind: String(row.kind || "").slice(0, 40),
      severity: String(row.severity || "high").slice(0, 10),
      ...(row.detail ? { detail: String(row.detail).slice(0, 200) } : {}),
    };
    return emit(db || state.pool, { type: "policy.deviation", customerId: row.customerId, subject, data }, outbox);
  } catch (err) {
    console.warn("doku: policy.deviation nicht abgelegt:", err.message);
    return null;
  }
}

// --- Geräte-Ereignisse (Paket P2 timeline, lib/device-events.js) ----------------------------------
// Nach außen nur Neustart, Hardware geändert, Programm installiert/entfernt — der Rest bleibt
// gerätelokal (rmm_device_events). Nie für Demo-Kunden. Programme vollständig (Name, Version,
// Hersteller), damit eine Automatik darauf reagieren kann; höchstens MAX_SOFTWARE_OUT je Lauf (der
// erste Lauf nach einer Neuinstallation kann Hunderte Zeilen haben — die stehen am Gerät).
const MAX_SOFTWARE_OUT = 25;
async function fromDeviceEvents(db, agent, events) {
  try {
    if (!active() || !agent || !Array.isArray(events) || !events.length) return 0;
    const pool = state.pool || db;
    const demo = await require("./demo-customers").among(pool, [agent.customer_id]);
    if (demo.has(agent.customer_id)) return 0;
    const device = String(agent.hostname || "").slice(0, 200) || `Gerät ${agent.general_device_id || agent.id}`;
    const subject = agent.general_device_id
      ? deviceSubject(agent.customer_id, agent.general_device_id, agent.hostname)
      : { type: "agent", id: String(agent.id), label: String(agent.hostname || `Agent ${agent.id}`).slice(0, 300) };
    const text = (v, max = 200) => String(v == null ? "" : v).slice(0, max);
    let software = 0;
    let n = 0;
    for (const e of events) {
      const d = e && e.detail && typeof e.detail === "object" ? e.detail : {};
      let data = null;
      if (e.kind === "device.rebooted") {
        data = { device, ...(e.at ? { bootedAt: new Date(e.at).toISOString() } : {}), ...(Number.isFinite(d.previousUptimeSeconds) ? { uptimeBefore: d.previousUptimeSeconds } : {}) };
      } else if (e.kind === "hardware.changed") {
        data = { device, field: text(d.field, 30), from: text(d.from), to: text(d.to) };
      } else if (e.kind === "software.installed" || e.kind === "software.removed") {
        if (software >= MAX_SOFTWARE_OUT) continue;
        software++;
        data = { device, name: text(d.name), version: text(d.version, 80), publisher: text(d.publisher) };
      }
      if (!data) continue;
      if (await emit(pool, { type: e.kind, customerId: agent.customer_id, subject, data })) n++;
    }
    return n;
  } catch (err) {
    console.warn("doku: Geräte-Ereignisse nicht abgelegt:", err.message);
    return 0;
  }
}

// --- Befehle und Jobläufe (Paket api-rmm, 2026-10-02) ---------------------------------------------
// command.finished nur für Befehle von Menschen: Oberfläche ('manual') und öffentliche API ('api').
// Jobs, Checks, Patch- und Inventarläufe melden sich über job.finished bzw. gar nicht — sonst flutete
// jeder Minutenlauf die Timeline. Reine Lese-Werkzeuge der Geräteansicht (Katalog audit 'read':
// Prozesse, Dienste, Ereignisanzeige …) nur, wenn sie über die API kamen. Nie die Ausgabe.
const COMMAND_EVENT_SOURCES = ["manual", "api"];
const FINISHED_STATES = ["success", "failed", "warning", "expired", "cancelled"];
function commandEventWanted(cmd, def) {
  if (!cmd || !COMMAND_EVENT_SOURCES.includes(cmd.source || "manual")) return false;
  if (!FINISHED_STATES.includes(cmd.status)) return false;
  if (def && def.audit === "read" && cmd.source !== "api") return false;
  return true;
}
// agent = rmm_agents-Zeile, cmd = { id, type, status, source, exit_code|exitCode, created_by }.
async function commandFinished(db, agent, cmd, { def = null } = {}) {
  try {
    if (!state.emitter || !agent || !commandEventWanted(cmd, def)) return null;
    const name = String(agent.hostname || `Agent ${agent.id}`).slice(0, 200);
    const subject = agent.general_device_id
      ? deviceSubject(agent.customer_id, agent.general_device_id, name)
      : { type: "agent", id: String(agent.id), label: name.slice(0, 300) };
    const exit = cmd.exit_code !== undefined ? cmd.exit_code : cmd.exitCode;
    const data = {
      device: name,
      command: String(cmd.type || "").slice(0, 40),
      status: String(cmd.status),
      commandId: String(cmd.id || "").slice(0, 64),
      source: String(cmd.source || "manual").slice(0, 20),
      ...(def && def.label ? { label: String(def.label).slice(0, 80) } : {}),
      ...(exit !== null && exit !== undefined && Number.isFinite(Number(exit)) ? { exitCode: Number(exit) } : {}),
    };
    return emit(state.pool || db, { type: "command.finished", customerId: agent.customer_id, actor: actorOf(cmd.created_by), subject, data });
  } catch (err) {
    console.warn("doku: command.finished nicht abgelegt:", err.message);
    return null;
  }
}

// Zustand eines fertigen Laufs aus den Zählern je Ziel: failed, sobald ein Gerät scheiterte.
function runStatus(run, counts) {
  const c = counts && typeof counts === "object" ? counts : {};
  if (run && run.cancelled_at) return "cancelled";
  if ((c.failed || 0) + (c.expired || 0) > 0) return "failed";
  if ((c.success || 0) === 0 && (c.skipped || 0) > 0) return "skipped";
  return "success";
}
// run = rmm_job_runs-Zeile, counts = { status: Anzahl } der Ziele.
async function jobFinished(db, run, counts) {
  try {
    if (!state.emitter || !run) return null;
    const c = {};
    for (const [k, v] of Object.entries(counts || {})) if (/^[a-z_]{1,20}$/.test(k)) c[k] = Number(v) || 0;
    const name = String(run.job_name || `Lauf ${run.id}`).slice(0, 200);
    const status = runStatus(run, c);
    return emit(state.pool || db, {
      type: "job.finished",
      customerId: run.customer_id || null,
      actor: actorOf(run.started_by),
      subject: { type: "job_run", id: String(run.id), label: name, url: `${publicBase()}/#/rmm/jobs` },
      data: { job: name, status, runId: run.id, ...(run.job_id ? { jobId: run.job_id } : {}), trigger: String(run.trigger || "").slice(0, 30), counts: c },
    });
  } catch (err) {
    console.warn("doku: job.finished nicht abgelegt:", err.message);
    return null;
  }
}

// --- Signierte Befehle (Paket H2) -----------------------------------------------------------------
// Eine Signatur wurde abgelehnt: vom Server beim Annehmen (POST /api/commands/:id/signature) oder vom
// Gerät in „erzwingen" (Agent 2.8, Ergebnis failed mit Exitcode 7). In `data` nur Gerät, Klasse,
// wer abgelehnt hat und der Befehlstyp — nie Nutzlast, Schlüssel, Parameter oder Skripttext.
async function signatureRejected(db, agent, { cls = "invalid", by = "server", type = "" } = {}) {
  try {
    if (!state.emitter || !agent) return null;
    const subject = agent.general_device_id
      ? deviceSubject(agent.customer_id, agent.general_device_id, agent.hostname)
      : { type: "agent", id: String(agent.id), label: String(agent.hostname || `Agent ${agent.id}`).slice(0, 300) };
    const data = {
      device: String(agent.hostname || "").slice(0, 200) || `Agent ${agent.id}`,
      class: String(cls || "invalid").slice(0, 20),
      by: by === "agent" ? "agent" : "server",
      ...(type ? { command: String(type).slice(0, 40) } : {}),
    };
    return emit(state.pool || db, { type: "rmm.signature_rejected", customerId: agent.customer_id, subject, data });
  } catch (err) {
    console.warn("doku: rmm.signature_rejected nicht abgelegt:", err.message);
    return null;
  }
}

// --- Köderdateien (Paket H4, Agent 2.8) -----------------------------------------------------------
// row = { customerId, deviceId, agentId, name, file, event, hits, isolation, process } aus lib/canary-store.js.
// Beim ersten Treffer einer Auslösung und beim Wechsel der Isolierung (isoliert/gescheitert), in dessen
// Transaktion ({ client }). Nur der Dateiname des Köders und der Prozessname — nie der Pfad (kann einen
// Benutzernamen enthalten) und nie der angemeldete Benutzer.
async function canaryTriggered(db, row, outbox = {}) {
  try {
    if (!state.emitter || !row) return null;
    const subject = row.deviceId
      ? deviceSubject(row.customerId, row.deviceId, row.name)
      : { type: "agent", id: String(row.agentId), label: String(row.name || `Agent ${row.agentId}`).slice(0, 300) };
    const data = {
      device: String(row.name || "").slice(0, 200) || `Gerät ${row.deviceId || row.agentId}`,
      file: String(row.file || "").slice(0, 200) || "Köderdatei",
      event: String(row.event || "unknown").slice(0, 20),
      hits: Number.isInteger(row.hits) ? row.hits : 0,
      isolation: String(row.isolation || "none").slice(0, 20),
      ...(row.process ? { process: String(row.process).slice(0, 120) } : {}),
    };
    return emit(db || state.pool, { type: "rmm.canary_triggered", customerId: row.customerId, subject, data }, outbox);
  } catch (err) {
    console.warn("doku: rmm.canary_triggered nicht abgelegt:", err.message);
    return null;
  }
}

// --- Wartungsfenster (Paket G1) -------------------------------------------------------------------
// row = Zeile aus rmm_maintenance mit customer_name/device_name/location_name (lib/maintenance-series.js
// emitTransitions). Betreff je Bereich: Gerät (Geräteakte), Standort oder Kunde. Der Beginn geschieht von
// selbst (Akteur system); endet das Fenster von Hand, steht der Beender als Akteur dabei. In `data` nur
// Bereich, Ziel, Ende und Serie/Patches als Merker — NIE der Freitext-Grund (siehe maintenanceData).
function maintenanceSubject(row) {
  const base = publicBase();
  if (row.scope === "device" && row.general_device_id) return deviceSubject(row.customer_id, row.general_device_id, row.device_name);
  if (row.scope === "location" && row.location_id) {
    return {
      type: "location", id: String(row.location_id), label: String(row.location_name || `Standort ${row.location_id}`).slice(0, 300),
      url: `${base}/#/kunden/${row.customer_id}`, ref: `emha:doku:location:${row.location_id}`,
    };
  }
  return { type: "customer", id: String(row.customer_id), label: String(row.customer_name || `Kunde ${row.customer_id}`).slice(0, 300), url: `${base}/#/kunden/${row.customer_id}` };
}

function maintenanceTarget(row) {
  const name = row.scope === "device" ? row.device_name : row.scope === "location" ? row.location_name : row.customer_name;
  return String(name || (row.scope === "device" ? `Gerät ${row.general_device_id}` : row.scope === "location" ? `Standort ${row.location_id}` : `Kunde ${row.customer_id}`)).slice(0, 200);
}

// Der Grund („Serverumzug bei …“, was ein Techniker eben tippt) ist Freitext für Kollegen und bleibt im Verlauf der Wartung.
// Ins Ereignis — und damit an Zeitleiste und Webhooks nach außen — gehört nur die Kennung: Bereich, Ziel, Ende, Merker
// (Nachbesserung Welle G; die Aufmerksamkeit der Console lässt ihn aus demselben Grund weg).
function maintenanceData(row) {
  return {
    scope: row.scope,
    target: maintenanceTarget(row),
    until: new Date(row.ends_at).toISOString(),
    ...(row.series_id ? { series: true } : {}),
    ...(row.prefer_patching ? { patches: true } : {}),
  };
}

async function maintenanceStarted(db, row, outbox = {}) {
  try {
    if (!state.emitter || !row) return null;
    return await emit(db || state.pool, { type: "maintenance.started", customerId: row.customer_id, subject: maintenanceSubject(row), data: maintenanceData(row) }, outbox);
  } catch (err) {
    console.warn("doku: maintenance.started nicht abgelegt:", err.message);
    return null;
  }
}

async function maintenanceEnded(db, row, outbox = {}) {
  try {
    if (!state.emitter || !row) return null;
    const early = Boolean(row.ended_at);
    return await emit(db || state.pool, {
      type: "maintenance.ended", customerId: row.customer_id, actor: early ? actorOf(row.ended_by) : undefined,
      subject: maintenanceSubject(row), data: { ...maintenanceData(row), ...(early ? { early: true } : {}) },
    }, outbox);
  } catch (err) {
    console.warn("doku: maintenance.ended nicht abgelegt:", err.message);
    return null;
  }
}

// --- Online/Offline aus dem Herzschlag ------------------------------------------------------------
function isOnline(agent, now) {
  const t = Math.max(new Date(agent.last_heartbeat_at || 0).getTime(), new Date(agent.last_seen_at || 0).getTime());
  return now - t < ONLINE_MS;
}

// Rein: aus dem gemerkten Zustand (Map agentId → online) und den Agenten die Wechsel.
// `guard(agent)` (Eingangslage, lib/intake-guard.js) darf einen Offline-Wechsel zurückhalten —
// hören WIR gerade nicht zu (Neustart, Eingangslücke, stiller Standort), ist das Gerät nicht offline.
function diffPresence(previous, agents, { now = Date.now(), guard = null } = {}) {
  const changes = [];
  for (const a of agents) {
    const online = isOnline(a, now);
    const prev = previous.has(a.id) ? previous.get(a.id) : undefined;
    if (prev === undefined) {
      changes.push({ agent: a, online, emit: false });
      continue;
    }
    if (prev === online) continue;
    if (!online && guard && guard(a)) continue;
    changes.push({ agent: a, online, emit: true });
  }
  return changes;
}

// Ein Lauf (rmm-monitor.js, jede Minute nach dem Check-Lauf). Nur aktive, mit einem Gerät
// verknüpfte Agenten; Quarantäne zählt nicht (kein „normal offline"), Demo-Kunden nie.
//
// Merkzettel und Ereignis je Wechsel in EINER eigenen Transaktion: Die Outbox schreibt über
// denselben Client, pg führt dessen Abfragen der Reihe nach aus — COMMIT folgt also auf das INSERT
// und wartet es ab. Erst danach gilt der Wechsel als gemeldet. Ohne das stand der neue Zustand fest,
// während das Ereignis noch unterwegs war (über eine andere Verbindung des Pools); scheiterte es,
// war der Wechsel für immer verloren. Scheitert das INSERT jetzt, verwirft Postgres die ganze
// Transaktion (COMMIT meldet „ROLLBACK"), der alte Zustand bleibt, der nächste Lauf meldet erneut.
async function trackPresence(pool, { now = Date.now(), guard = null, demoAmong = null } = {}) {
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.customer_id, a.general_device_id, a.hostname, a.location_id, a.last_seen_at, a.last_heartbeat_at, gd.name AS device_name, gd.location_id AS device_location_id
         FROM rmm_agents a JOIN general_devices gd ON gd.id = a.general_device_id
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.status = 'active'`);
    const demo = demoAmong ? await demoAmong(pool, rows.map((r) => r.customer_id)) : new Set();
    const agents = rows.filter((r) => !demo.has(r.customer_id));
    const prev = new Map((await pool.query("SELECT agent_id, online FROM rmm_agent_presence")).rows.map((r) => [r.agent_id, r.online]));
    const changes = diffPresence(prev, agents, { now, guard });
    let emitted = 0;
    for (const c of changes) {
      const a = c.agent;
      const client = await pool.connect();
      const deferred = [];
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO rmm_agent_presence (agent_id, online, changed_at) VALUES ($1, $2, now())
           ON CONFLICT (agent_id) DO UPDATE SET online = EXCLUDED.online, changed_at = now()`, [a.id, c.online]);
        let id = null;
        if (c.emit) {
          const since = new Date(Math.max(new Date(a.last_heartbeat_at || 0).getTime(), new Date(a.last_seen_at || 0).getTime()) || now).toISOString();
          id = await emit(client, {
            type: c.online ? "device.online" : "device.offline",
            customerId: a.customer_id,
            subject: deviceSubject(a.customer_id, a.general_device_id, a.device_name || a.hostname),
            data: { device: String(a.device_name || a.hostname || "").slice(0, 200) || `Gerät ${a.general_device_id}`, lastSeen: since },
          }, { client, deferred });
        }
        const done = await client.query("COMMIT");
        if (done.command === "COMMIT") {
          if (id) emitted++;
          flushDeferred(deferred);
        }
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        console.warn(`doku: Online-Zustand von Agent ${a.id} nicht gemerkt:`, err.message);
      } finally {
        client.release();
      }
    }
    return { changes: changes.length, emitted };
  } catch (err) {
    console.warn("doku: Online-Zustand nicht ausgewertet:", err.message);
    return { changes: 0, emitted: 0 };
  }
}

function outboxHandlers() {
  return lib ? lib.outboxHandlers({ app: "doku", getEmitter: () => state.emitter }) : null;
}

module.exports = {
  start, useForTests, emitter, subscribe, asAutomation, inAutomation, fromAudit, fromAlerts, avThreat, patchFailed, healthDropped, policyDeviation, signatureRejected, canaryTriggered, fromDeviceEvents,
  commandFinished, commandEventWanted, jobFinished, runStatus, maintenanceStarted, maintenanceEnded,
  trackPresence, diffPresence, isOnline,
  outboxHandlers, centralIdOf, ONLINE_MS,
};
