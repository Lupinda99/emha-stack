// P9 portal-eins: Statusseite im Kundenportal (Spec 2026-10-01-spec-portal-eins.md, Baustein 2).
//
// GET /api/internal/portal/monitors -- eingehängt in server.js VOR der App-Sperre (das Portal kennt
// das App-Geheimnis nicht, dasselbe Muster wie know/runbooks/emergency/tickets). Doppelt gebunden:
//   1. PORTAL_API_SECRET (X-Internal-Auth) -- öffnet nur diesen Weg;
//   2. der von customers signierte Kontext (X-Portal-Context, PORTAL_CONTEXT_SECRET), der den
//      Kunden UND den freigeschalteten Abschnitt „status“ trägt.
// Fehlt eins davon: 404, nie 403 -- ein falscher Aufrufer soll sich wie vor einem unbekannten Pfad
// fühlen. Die Kundenkennung kommt ausschließlich aus dem Kontext, nie aus der Anfrage.
//
// Was das Portal sieht (Felder-Whitelist): Anzeigename (portal_name, Rückfall Monitorname), Zustand
// als Schlüssel + Wort, seit wann, Verfügbarkeit 30 Tage, Beginn einer laufenden Störung, offene
// Störungsmeldungen des Kunden (Titel/Status/letzte Nachricht -- die schreibt das Team ohnehin für
// Kunden), laufende und künftige Wartungsfenster. NIE Ziel, URL, Art, Fehlertext, Ursache, IDs.
"use strict";
const express = require("express");
const crypto = require("crypto");
const portalContext = require("./portal-context");
const { summarizeMonitors } = require("./availability");
const { loadActiveWindows, windowIsActive } = require("./maintenance");

const SECTION = "status";

const STATE_WORDS = {
  up: { label: "In Betrieb" },
  down: { label: "Gestört" },
  flapping: { label: "Eingeschränkt" },
  maintenance: { label: "Wartung" },
  unknown: { label: "Noch keine Daten" },
};
function stateWord(state) {
  return STATE_WORDS[state] || STATE_WORDS.unknown;
}

// Dieselben Wörter wie die Störungsmeldungen in der status-Oberfläche (public/app.js).
const INCIDENT_WORDS = { investigating: "Wird untersucht", identified: "Ursache erkannt", monitoring: "Wird beobachtet", resolved: "Behoben" };

function secretOk(got, want) {
  const a = Buffer.from(String(got || ""));
  const b = Buffer.from(String(want || ""));
  return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function round2(v) {
  return v == null ? null : Math.round(v * 100) / 100;
}

// Reine Abfrage, ohne Express -- auch für Tests direkt aufrufbar.
function portalStatusFor(db, customerCentralId, now = Date.now()) {
  const empty = { monitors: [], incidents: [], maintenance: [], summary: { total: 0, ok: 0, problems: 0, maintenance: 0, unknown: 0 }, generatedAt: now };
  const customer = db.prepare("SELECT id FROM customers WHERE central_id = ? AND active = 1").get(String(customerCentralId || ""));
  if (!customer) return empty;
  const rows = db
    .prepare(
      `SELECT m.id, m.name, m.portal_name, m.customer_id, s.state, s.last_change_at
         FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
        WHERE m.customer_id = ? AND m.portal_visible = 1 AND m.active = 1
        ORDER BY m.sort_order ASC, COALESCE(NULLIF(m.portal_name, ''), m.name) COLLATE NOCASE ASC, m.id ASC`
    )
    .all(customer.id);
  const ids = rows.map((r) => r.id);
  const availability = summarizeMonitors(db, ids, now);
  const openIncident = db.prepare("SELECT started_at FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL ORDER BY started_at DESC LIMIT 1");
  const windows = loadActiveWindows(db);
  const visible = new Set(ids);
  const displayName = (r) => String(r.portal_name || r.name || "").trim() || "Dienst";
  const nameById = new Map(rows.map((r) => [r.id, displayName(r)]));

  const monitors = rows.map((r) => {
    const inMaintenance = windows.some((w) => (w.monitorId === r.id || (w.monitorId == null && w.customerId === customer.id)) && windowIsActive(w, now));
    const state = inMaintenance ? "maintenance" : STATE_WORDS[r.state] && r.state !== "maintenance" ? r.state : "unknown";
    const incident = openIncident.get(r.id);
    const a = availability.get(r.id);
    return {
      name: nameById.get(r.id),
      state,
      stateLabel: stateWord(state).label,
      since: r.last_change_at || null,
      availability30d: round2(a ? a.d30 : null),
      incidentSince: incident ? incident.started_at : null,
    };
  });

  const incidents = db
    .prepare("SELECT id, title, status, created_at, updated_at FROM manual_incidents WHERE customer_id = ? AND status != 'resolved' ORDER BY created_at DESC LIMIT 50")
    .all(customer.id)
    .map((i) => {
      const last = db.prepare("SELECT message, ts FROM manual_incident_updates WHERE incident_id = ? ORDER BY ts DESC, id DESC LIMIT 1").get(i.id);
      return {
        title: i.title,
        status: i.status,
        statusLabel: INCIDENT_WORDS[i.status] || i.status,
        since: i.created_at,
        updatedAt: (last && last.ts) || i.updated_at,
        message: last && last.message ? String(last.message) : null,
      };
    });

  // Laufend oder künftig (einmalige Fenster mit Ende in der Zukunft, wöchentliche immer) -- nur
  // kundenweite Fenster dieses Kunden und Fenster an einem für das Portal sichtbaren Monitor.
  const maintenance = windows
    .filter((w) => (w.monitorId == null && w.customerId === customer.id) || (w.monitorId != null && visible.has(w.monitorId)))
    .filter((w) => (w.kind === "once" ? w.endTs != null && w.endTs > now : w.kind === "weekly"))
    .map((w) => {
      const active = windowIsActive(w, now);
      const out = { title: w.title, kind: w.kind, active, activeLabel: active ? "läuft gerade" : "geplant", appliesTo: w.monitorId == null ? null : [nameById.get(w.monitorId)] };
      if (w.kind === "once") Object.assign(out, { startTs: w.startTs, endTs: w.endTs });
      else Object.assign(out, { weekday: w.weekday, startMinute: w.startMinute, durationMinutes: w.durationMinutes, tz: w.tz || "UTC" });
      return out;
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || (a.startTs || 0) - (b.startTs || 0));

  const summary = { total: monitors.length, ok: 0, problems: 0, maintenance: 0, unknown: 0 };
  for (const m of monitors) {
    if (m.state === "up") summary.ok++;
    else if (m.state === "down" || m.state === "flapping") summary.problems++;
    else if (m.state === "maintenance") summary.maintenance++;
    else summary.unknown++;
  }
  return { monitors, incidents, maintenance, summary, generatedAt: now };
}

function createPortalRouter({ db, apiSecret = () => process.env.PORTAL_API_SECRET || "", contextSecret = () => process.env.PORTAL_CONTEXT_SECRET || "" }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!secretOk(req.header("X-Internal-Auth"), apiSecret())) return res.status(404).json({ error: "Nicht gefunden" });
    const ctx = portalContext.verify(req.header("X-Portal-Context"), contextSecret());
    if (!ctx || !portalContext.hasSection(ctx, SECTION)) return res.status(404).json({ error: "Nicht gefunden" });
    req.portalCtx = ctx;
    next();
  });
  router.get("/monitors", (req, res) => {
    res.json(portalStatusFor(db, req.portalCtx.customerCentralId));
  });
  router.use((req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  return router;
}

module.exports = { createPortalRouter, portalStatusFor, stateWord, STATE_WORDS };
