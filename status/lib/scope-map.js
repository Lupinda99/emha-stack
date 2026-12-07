// Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.2): Einordnung JEDER Route von status.
// Die erste passende Regel gilt; was hier fehlt, ist für beschränkte Konten unter /api/ gesperrt
// (404, fail-closed). Unbeschränkte Konten und Superuser berührt der Riegel nicht.
//
// Was in status an einem Kunden hängt (Spalte customer_id): Monitore (monitors), Wartungsfenster
// (maintenance_windows, auch über ihren Monitor), Störungsmeldungen (manual_incidents), Statusseiten
// (public_pages, ihre Monitor-Verknüpfungen über die Monitore). Alles Weitere hängt daran:
// Zustände, Prüfungen, Vorfälle, Quittierungen und Alarmprotokoll über monitor_id; SLA-Berichte
// rechnen über Kunde oder Monitor. Kanäle, Alarmregeln und das Alarmprotokoll sind kundenübergreifende
// Verwaltung (siehe `nur-unbeschraenkt`).
//
// Entscheidung (wie tickets): Datensätze OHNE Kunde (gemeinsame Infrastruktur, fest eingerichtete
// Stack-Monitore) sind für Beschränkte unsichtbar und nicht änderbar. Ausnahme: ein Wartungsfenster
// ohne Kunde und ohne Monitor („für alle") ist lesbar, nicht änderbar.
"use strict";

const { GLOBAL } = require("@emha/stack-core/stack-scope");
const { windowLinks } = require("./scope-helpers");

const MONITOR_ACTIONS = /^\/api\/monitors\/([^/]+)\/(test|rebaseline|heartbeat-url|ack|unack|assign|escalate|link-ticket)$/;

module.exports = (db) => {
  const monitorRow = db.prepare("SELECT customer_id FROM monitors WHERE id = ?");
  const windowRow = db.prepare("SELECT customer_id, monitor_id FROM maintenance_windows WHERE id = ?");
  const incidentRow = db.prepare("SELECT customer_id FROM manual_incidents WHERE id = ?");
  const pageRow = db.prepare("SELECT customer_id FROM public_pages WHERE id = ?");
  const customerByCentral = db.prepare("SELECT id FROM customers WHERE central_id = ?");

  // Auflöser: lokale Kunden-ID | Liste | GLOBAL | null (unbekannt oder ohne Kunde → 404).
  const monitorCustomer = (id) => {
    const row = monitorRow.get(id);
    return row ? row.customer_id : null;
  };
  const byMonitor = (p) => monitorCustomer(p.id);
  const byMonitorAction = (p) => monitorCustomer(p[1]);
  const byWindow = (p) => {
    const w = windowRow.get(p.id);
    if (!w) return null;
    const links = windowLinks(monitorCustomer, w);
    if (links.orphan) return null;
    return links.global ? GLOBAL : links.ids;
  };
  const byIncident = (p) => {
    const row = incidentRow.get(p.id);
    return row ? row.customer_id : null;
  };
  const byPage = (p) => {
    const row = pageRow.get(p.id);
    return row ? row.customer_id : null;
  };
  const byCentral = (p) => {
    const row = customerByCentral.get(String(p.centralId));
    return row ? row.id : null;
  };
  // Zahl aus der Abfragezeichenkette; alles andere (Liste, Text) zählt als unbekannt.
  const queryId = (value) => (typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : null);
  // SLA-Bericht: customerId hat Vorrang vor monitorId (wie im Handler).
  const bySla = (p, req) => {
    if (req.query.customerId) return queryId(req.query.customerId);
    if (req.query.monitorId) {
      const id = queryId(req.query.monitorId);
      return id == null ? null : monitorCustomer(id);
    }
    return null;
  };
  // Standardwert des Monitor-Editors: ohne Kunde antwortet die Route nur „keine Vorgabe“, ohne Daten.
  const byAutomation = (p, req) => {
    const raw = req.query.customerId;
    if (raw == null || raw === "") return GLOBAL;
    return queryId(raw);
  };

  return [
    // --- Betrieb, Dienstpfade, öffentliche Wege (keine Rechte-Abfrage) ---
    { path: "/healthz", class: "intern" },
    { path: "/readyz", class: "intern" },
    { path: "/api/internal/*", class: "intern", note: "Dienst-Token (Console, lookup, doku, tickets, portal); eigene Welle (P6)" },
    { path: "/h/:token", class: "oeffentlich", note: "Heartbeat-Eingang fremder Systeme, der Token ist das Recht" },
    { path: "/p/:token/*", class: "oeffentlich", note: "öffentliche Kunden-Statusseite samt Logos" },
    { method: "GET", path: "/api/public/:token", class: "oeffentlich", note: "Daten der öffentlichen Statusseite, Token" },

    // --- Konstanten und Oberfläche, keine Kundendaten ---
    { method: "GET", path: "/api/me", class: "global" },
    { method: "GET", path: "/api/assistant/profile", class: "global", note: "statisches Profil" },
    { method: "GET", path: "/api/kinds", class: "global", note: "Monitor-Arten und Intervalle" },
    { method: "GET", path: "/api/stack-extra", class: "global", note: "Plattenbelegung des Servers" },
    { method: "GET", path: "/api/alerts/email-available", class: "global", note: "ob ein Mail-Weg besteht" },
    { method: "GET", path: "/api/branding/company-logo", class: "global" },
    { method: "GET", path: "/api/branding/customer-logo/:centralId", class: "kunde", customer: byCentral },
    { method: "POST", path: "/api/monitors/preview-test", class: "global", note: "einmaliger Testlauf gegen ein Ziel aus dem Rumpf; liest und schreibt keine Datensätze" },

    // --- Alarme, Monitore ---
    { method: "GET", path: "/api/attention", class: "liste", note: "collectAlerts mit req.scope" },
    { method: "GET", path: "/api/automation", class: "kunde", customer: byAutomation },
    { method: "GET", path: "/api/monitors", class: "liste" },
    { method: "POST", path: "/api/monitors", class: "liste", note: "Kunde und Eltern-Monitor im Rumpf: req.scope.require()" },
    { method: "GET,PUT,DELETE", path: "/api/monitors/:id", class: "kunde", customer: byMonitor },
    { path: MONITOR_ACTIONS, class: "kunde", customer: byMonitorAction, note: "test, rebaseline, heartbeat-url, ack, unack, assign, escalate, link-ticket" },

    // --- Kunden (lokaler Spiegel des Kundenstamms) ---
    { method: "GET", path: "/api/customers", class: "liste" },
    { method: "POST", path: "/api/customers", class: "nur-unbeschraenkt", note: "ein neuer Kunde läge nie im Kreis des Anlegers" },
    { method: "PUT", path: "/api/customers/:id", class: "kunde", customer: "id" },
    { method: "DELETE", path: "/api/customers/:id", class: "nur-unbeschraenkt", note: "löscht den Kunden zentral; im Kundenstamm ebenfalls nur Unbeschränkte" },

    // --- Wartungsfenster, Störungsmeldungen ---
    { method: "GET", path: "/api/maintenance", class: "liste" },
    { method: "POST", path: "/api/maintenance", class: "liste", note: "Kunde und Monitor im Rumpf: req.scope.require(); ohne beides nur Unbeschränkte" },
    { method: "POST", path: "/api/maintenance/:id/localize", class: "kunde", customer: byWindow },
    { method: "DELETE", path: "/api/maintenance/:id", class: "kunde", customer: byWindow },
    { method: "GET", path: "/api/incidents/manual", class: "liste" },
    { method: "POST", path: "/api/incidents/manual", class: "liste", note: "Kunde im Rumpf: req.scope.require()" },
    { method: "POST", path: "/api/incidents/manual/:id/updates", class: "kunde", customer: byIncident },

    // --- Kundenübergreifende Verwaltung ---
    { path: "/api/alert-channels/*", class: "nur-unbeschraenkt", note: "Kanäle sind global (Einstellungen › Kanäle)" },
    { path: "/api/alert-rules/*", class: "nur-unbeschraenkt", note: "Regeln gelten je Monitor oder für alle" },
    { path: "/api/alert-log", class: "nur-unbeschraenkt", note: "Protokoll über alle Monitore, Texte nennen Kunden-Monitore" },

    // --- Kunden-Statusseiten (Verwaltung) und Berichte ---
    { method: "GET", path: "/api/public-pages", class: "liste" },
    { method: "POST", path: "/api/public-pages", class: "liste", note: "Kunde und Monitore im Rumpf: req.scope.require()" },
    { method: "PUT,DELETE", path: "/api/public-pages/:id", class: "kunde", customer: byPage },
    { method: "GET", path: "/api/sla", class: "kunde", customer: bySla, note: "customerId oder monitorId aus der Abfrage" },

    // --- Oberfläche (SPA-Auffangroute und statische Dateien) ---
    { method: "GET", path: /^\/(?!api(\/|$))/, class: "oeffentlich", note: "Seiten und statische Dateien, keine Daten" },
  ];
};
