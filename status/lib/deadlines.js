// Fristen des Monitorings (Paket P17 fristen): Domain-Ablauf und Zertifikat-Resttage je Monitor mit
// Kunde, in der Normalform {kind, title, due, daysLeft, url, severity} für die Fristen-Zentrale der
// Kundenakte (customers) und den Monatsbericht (tickets). GET /api/internal/deadlines in server.js.
//
// Quelle ist die letzte Messung (`monitor_state.last_meta`), kein neuer Netzaufruf:
//   domain  meta.expiresAt   Ablaufdatum der Registrierung (ISO)
//   tls     meta.validTo     „valid_to" des Zertifikats (z. B. „Dec 31 23:59:59 2026 GMT")
//   smtp    meta.tlsValidTo  Zertifikat des Mailservers (STARTTLS), wenn die Prüfung es gelesen hat
// `daysLeft` wird HIER aus dem Datum neu gerechnet (Berliner Kalendertag), nicht aus
// `meta.daysRemaining`: die Messung kann Stunden alt sein, und die Liste soll heute stimmen.
//
// Nur aktive Monitore MIT Kunde (ein Stack-eigener Monitor ohne Kunde gehört in keine Kundenakte)
// und nur Kunden außerhalb des Papierkorbs. Kein Ziel, keine Konfiguration, kein Registrar in der
// Antwort — nur Monitorname, Datum und Link.
//
// Schwere nach Resttagen wie in den anderen Apps: <= 7 (und überfällig) kritisch, <= 30 Warnung,
// sonst Hinweis. (Die Attention Queue dieser App meldet Zertifikate/Domains strenger — 3/14 Tage —,
// weil sie ein Alarm ist; diese Liste ist ein Kalender.)
"use strict";

const { visibleCustomerSql } = require("./customer-visibility");

const DAY_MS = 24 * 60 * 60 * 1000;

function berlinToday(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function dayNumber(isoDay) {
  const [y, m, d] = isoDay.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

// Das Datum (UTC-Kalendertag) aus ISO-Text oder dem Zertifikatsformat; null bei Unsinn.
function dueOf(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const ms = Date.parse(String(raw));
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function severityFor(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "info";
  if (daysLeft <= 7) return "critical";
  if (daysLeft <= 30) return "warning";
  return "info";
}

function parseMeta(raw) {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function monitorUrl(baseUrl, monitorId, centralId) {
  const q = new URLSearchParams({ monitor: String(monitorId) });
  if (centralId) q.set("customer", centralId);
  return `${baseUrl}/#/monitors?${q.toString()}`;
}

// `customerCentralId` null = alle Kunden. `scope` (Pflicht): Kundenkreis des genannten Benutzers oder
// SYSTEM (ohne Benutzer) — fremde Kunden fallen weg, auch bei ausdrücklich genanntem Kunden.
function deadlineItems(db, { customerCentralId = null, days = 90, now = Date.now(), baseUrl = "", scope } = {}) {
  const today = berlinToday(now);
  const rows = db
    .prepare(
      `SELECT m.id, m.kind, m.name, s.last_meta, c.name AS customer_name, c.central_id AS customer_central_id
         FROM monitors m
         JOIN monitor_state s ON s.monitor_id = m.id
         JOIN customers c ON c.id = m.customer_id
        WHERE m.active = 1 AND m.kind IN ('domain', 'tls', 'smtp') AND ${visibleCustomerSql("m.customer_id", scope)}
          ${customerCentralId ? "AND c.central_id = ?" : ""}
        ORDER BY m.id ASC`
    )
    .all(...(customerCentralId ? [customerCentralId] : []));
  const items = [];
  for (const row of rows) {
    const meta = parseMeta(row.last_meta);
    if (!meta) continue;
    const raw = row.kind === "domain" ? meta.expiresAt : row.kind === "tls" ? meta.validTo : meta.tlsValidTo;
    const due = dueOf(raw);
    if (!due) continue;
    const daysLeft = dayNumber(due) - dayNumber(today);
    if (daysLeft > days) continue;
    items.push({
      kind: row.kind === "domain" ? "domain" : "certificate",
      title: row.name,
      due,
      daysLeft,
      url: monitorUrl(baseUrl, row.id, row.customer_central_id),
      severity: severityFor(daysLeft),
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
    });
  }
  items.sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title, "de"));
  return items;
}

module.exports = { berlinToday, dueOf, severityFor, deadlineItems };
