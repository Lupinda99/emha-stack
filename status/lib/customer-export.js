// Kunden-Export für das Export-Paket der Kundenakte (Paket P13 on-offboarding): Monitore EINES
// Kunden und ihr Verlauf der letzten 90 Tage (Stundenwerte, Störungen, Störungsmeldungen).
// Route GET /api/internal/export in server.js, Vertrag in lib/customer-export-kit.js.
//
// Bewusst NICHT im Paket: die Monitor-Konfiguration (Kopfzeilen, Zugangsdaten, Webhook-Geheimnisse),
// das Ziel eines Heartbeat-Monitors (dessen Token) und der Token der öffentlichen Statusseite.
// Freitexte (Name, Ziel, Störungsursache, Meldungen) laufen durch scrubText() des Export-Vertrags: eine
// Adresse mit Anmeldedaten (https://benutzer:passwort@host) oder Token (?token=…) wird zu „[entfernt]“,
// Hostnamen bleiben lesbar. Wie in tickets und runbooks (Review Welle C, Q1).
"use strict";

const KIT = require("@emha/stack-core/customer-export-kit");
const { appName } = require("@emha/stack-core/app-names");

const DAYS = 90;
const DAY_MS = 24 * 3600 * 1000;
const STATE_WORDS = { up: "erreichbar", down: "gestört", pending: "wird geprüft", paused: "pausiert" };
const iso = (ts) => (ts ? new Date(Number(ts)).toISOString() : null);

function buildStatusExport(db, centralId, envelope, { now = Date.now() } = {}) {
  const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
  if (!customer) {
    envelope.notFound();
    return;
  }
  const since = now - DAYS * DAY_MS;
  const counter = { count: 0 };
  const scrub = (v) => KIT.scrubDeep(v, counter);
  const monitors = db.prepare(
    `SELECT m.id, m.kind, m.name, m.target, m.interval_seconds, m.active, m.created_at, s.state, s.last_check_at, s.last_change_at
       FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
      WHERE m.customer_id = ? ORDER BY m.sort_order, m.name, m.id`
  ).all(customer.id);
  const hourly = db.prepare("SELECT hour_ts, up_count, total_count, avg_latency_ms FROM checks_hourly WHERE monitor_id = ? AND hour_ts >= ? ORDER BY hour_ts");
  const incidents = db.prepare("SELECT started_at, resolved_at, cause FROM incidents WHERE monitor_id = ? AND (started_at >= ? OR resolved_at IS NULL OR resolved_at >= ?) ORDER BY started_at");

  const monitorsOut = monitors.map((m) => scrub({
    name: m.name,
    art: m.kind,
    ziel: m.kind === "heartbeat" ? null : m.target || null,
    intervallSekunden: m.interval_seconds,
    aktiv: !!m.active,
    zustand: STATE_WORDS[m.state] || m.state || "unbekannt",
    zuletztGeprueft: iso(m.last_check_at),
    zustandSeit: iso(m.last_change_at),
    angelegt: iso(m.created_at),
  }));
  envelope.addJson("monitore.json", monitorsOut);
  envelope.addCsv("monitore.csv", monitorsOut, [
    ["name", "Name"], ["art", "Art"], ["ziel", "Ziel"], ["intervallSekunden", "Intervall (s)"], ["aktiv", "Aktiv"],
    ["zustand", "Zustand"], ["zuletztGeprueft", "Zuletzt geprüft"], ["angelegt", "Angelegt"],
  ]);

  const historyRows = [];
  const incidentRows = [];
  const perMonitor = monitors.map((m, index) => {
    const name = monitorsOut[index].name; // schon bereinigt
    const stunden = hourly.all(m.id, since).map((h) => ({
      stunde: iso(h.hour_ts), erreichbar: h.up_count, pruefungen: h.total_count, latenzMs: h.avg_latency_ms == null ? null : Math.round(h.avg_latency_ms),
    }));
    for (const h of stunden) historyRows.push({ monitor: name, ...h });
    const total = stunden.reduce((s, h) => s + h.pruefungen, 0);
    const up = stunden.reduce((s, h) => s + h.erreichbar, 0);
    for (const i of incidents.all(m.id, since, since)) {
      incidentRows.push(scrub({ monitor: name, beginn: iso(i.started_at), ende: iso(i.resolved_at), ursache: i.cause || null }));
    }
    return { name, verfuegbarkeitProzent: total ? Math.round((up / total) * 10000) / 100 : null, stunden };
  });
  const manual = db.prepare(
    `SELECT id, title, status, created_at, updated_at FROM manual_incidents WHERE customer_id = ? AND (created_at >= ? OR status != 'resolved') ORDER BY created_at`
  ).all(customer.id, since);
  const updates = db.prepare("SELECT status, message, ts FROM manual_incident_updates WHERE incident_id = ? ORDER BY ts");
  const meldungen = manual.map((mi) => scrub({
    titel: mi.title, status: mi.status, angelegt: iso(mi.created_at), geaendert: iso(mi.updated_at),
    verlauf: updates.all(mi.id).map((u) => ({ status: u.status, text: u.message || "", am: iso(u.ts) })),
  }));
  envelope.addJson("verlauf.json", { tage: DAYS, ab: iso(since), bis: iso(now), monitore: perMonitor, stoerungen: incidentRows, stoerungsmeldungen: meldungen });
  envelope.addCsv("verlauf-stuendlich.csv", historyRows, [
    ["monitor", "Monitor"], ["stunde", "Stunde"], ["erreichbar", "Erreichbar"], ["pruefungen", "Prüfungen"], ["latenzMs", "Latenz (ms)"],
  ]);
  envelope.addCsv("stoerungen.csv", incidentRows, [["monitor", "Monitor"], ["beginn", "Beginn"], ["ende", "Ende"], ["ursache", "Ursache"]]);
  const page = db.prepare("SELECT 1 FROM public_pages WHERE customer_id = ? AND revoked_at IS NULL LIMIT 1").get(customer.id);
  if (page) envelope.note(`Eine öffentliche Statusseite ist aktiv; ihr Link ist nicht im Paket (vor der Übergabe in ${appName("status")} widerrufen).`);
  envelope.note("Monitor-Konfigurationen (Kopfzeilen, Zugangsdaten, Heartbeat-Token) sind nicht enthalten.");
  if (counter.count) envelope.note(`${counter.count} Stelle(n) mit Zugangsdaten durch „[entfernt]“ ersetzt.`);
}

module.exports = { buildStatusExport, DAYS };
