// Was gerade Aufmerksamkeit braucht — einmal berechnet, zweifach verwendet: für den internen
// Fan-out der Operations Console (`GET /api/internal/attention`, Schema AttentionItem aus
// docs/superpowers/specs/2026-09-22-ops-console-design.md 2.2) und für die eigene Übersicht, die
// dieselben Alarme als Karten zeigt (UX-Konzept Abschnitt 7).
//
// Die Sammelfunktion liefert absichtlich mehr Felder als der Vertrag kennt (Quittierung,
// Wartungsfenster, letzte erfolgreiche Prüfung, Abhängigkeit): die Übersicht braucht sie, der
// Fan-out lässt sie beim Abbilden fallen. So gibt es genau eine Stelle, die entscheidet, was ein
// Alarm ist und wie schlimm er ist — nicht zwei, die auseinanderlaufen.
"use strict";

const { loadActiveWindows, isInMaintenance } = require("./maintenance");
const { monitorDisplayName } = require("./display-name");
const { visibleCustomerSql } = require("./customer-visibility");
const { SYSTEM } = require("@emha/stack-core/stack-scope");
const { loadDependencyMap, consequenceOfMap } = require("./dependencies");
const { FAILED_BEAT_PREFIX } = require("./heartbeat");

// Fristen für Zertifikate und Domains. Beides sind Kalenderereignisse, keine Ausfälle: drei Tage
// vorher ist es kritisch (danach steht der Dienst still), vierzehn Tage vorher eine Warnung.
const CRITICAL_DAYS = 3;
const WARNING_DAYS = 14;

// „Gleiche Ursache" heißt hier: gleicher Host bzw. gleicher Kunde UND Zustandsbeginn im selben
// Zwei-Minuten-Fenster. Mehr Heuristik wäre geraten — echte Abhängigkeiten stehen als Folgeticket
// im Vertrag (Abschnitt 5).
const GROUP_WINDOW_MS = 2 * 60 * 1000;

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

function parseJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Der Host, auf den ein Monitor zeigt — Grundlage der Gruppierung. `example.com:443` und
// `https://example.com/health` sollen denselben Schlüssel ergeben.
function hostOf(target) {
  if (!target) return null;
  let raw = String(target).trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `x://${raw}`;
  try {
    const host = new URL(withScheme).hostname;
    if (host) return host.toLowerCase();
  } catch {
    /* kein URL-förmiges Ziel — unten weiter */
  }
  raw = raw.replace(/^\[|\]$/g, "");
  return raw.split("/")[0].split(":")[0].toLowerCase() || null;
}

function customerOf(row) {
  if (row.customer_id == null) return null;
  return {
    id: row.central_id || null,
    localId: row.customer_id,
    name: row.customer_name || "Unbekannter Kunde",
    number: row.customer_number || null,
  };
}

// Absolute URLs mit `?customer=<centralId>` (Vertrag 2.2). Der Monitor-Parameter öffnet die
// Detailansicht direkt, der Kunde setzt zusätzlich den Filter der Liste.
function monitorUrl(baseUrl, monitorId, customer) {
  const params = new URLSearchParams();
  if (monitorId != null) params.set("monitor", String(monitorId));
  if (customer && customer.id) params.set("customer", customer.id);
  const q = params.toString();
  return `${baseUrl}/#/monitors${q ? `?${q}` : ""}`;
}
function incidentUrl(baseUrl, customer) {
  const q = customer && customer.id ? `?customer=${encodeURIComponent(customer.id)}` : "";
  return `${baseUrl}/#/maintenance${q}`;
}

function daysWord(days) {
  const n = Math.max(0, Math.round(days));
  if (n === 0) return "heute";
  return n === 1 ? "in 1 Tag" : `in ${n} Tagen`;
}

// `by` ist der Username (Filtergrundlage der Attention Queue), `byName` der Anzeigename (das,
// was ein Mensch lesen will). Bestandszeilen aus der Zeit vor Migration 5 tragen im
// Username-Feld einen Anzeigenamen — deshalb fällt `byName` darauf zurück.
function loadAcks(db, now, customerId) {
  const map = new Map();
  const rows =
    customerId == null
      ? db.prepare("SELECT * FROM alert_acks").all()
      : db.prepare("SELECT a.* FROM alert_acks a JOIN monitors m ON m.id = a.monitor_id WHERE m.customer_id = ?").all(customerId);
  for (const row of rows) {
    if (row.until != null && row.until <= now) continue; // abgelaufen — zählt nicht mehr
    map.set(row.monitor_id, {
      by: row.acked_by,
      byName: row.acked_by_name || row.acked_by,
      at: row.acked_at,
      note: row.note || null,
      until: row.until ?? null,
    });
  }
  return map;
}

// Ein quittierter oder in einem Wartungsfenster stehender Alarm verschwindet nicht, er wird
// leiser: severity `info`, und im Problemtext steht, wer ihn quittiert hat.
function applySuppression(alert) {
  if (alert.ack) {
    alert.severity = "info";
    alert.problem = `${alert.problem} (quittiert von ${alert.ack.byName})`;
  } else if (alert.maintenanceActive) {
    alert.severity = "info";
    alert.problem = `${alert.problem} (Wartungsfenster aktiv)`;
  }
  return alert;
}

// `customerId` engt die Abfrage schon in SQL ein, statt erst hinterher zu filtern: die
// Kundenakte ruft das je Kunde auf, und ohne die Klausel läse jeder Aufruf alle Monitore, alle
// Zustände, alle Quittierungen und alle Wartungsfenster des Stacks
// (docs/plans/2026-09-22-review1-fachlogik.md, Befund 15).
function monitorRowsWithState(db, customerId, scope = null) {
  const only = customerId == null ? "" : "AND m.customer_id = ? ";
  const stmt = db.prepare(
    `SELECT m.id, m.kind, m.name, m.target, m.config, m.customer_id, m.owner, m.owner_name, m.escalated_at, m.escalated_to, m.ticket_ref, m.ticket_url, m.depends_on_id,
            s.state, s.last_change_at, s.last_check_at, s.last_detail, s.last_meta, s.last_ok_at,
            c.central_id, c.name AS customer_name, c.number AS customer_number
       FROM monitors m
       LEFT JOIN monitor_state s ON s.monitor_id = m.id
       LEFT JOIN customers c ON c.id = m.customer_id
      WHERE m.active = 1 ${only}AND ${visibleCustomerSql("m.customer_id", scope || SYSTEM)}
      ORDER BY m.sort_order ASC, m.id ASC`
  );
  return customerId == null ? stmt.all() : stmt.all(customerId);
}

const OBJECT_TYPE_BY_KIND = { heartbeat: "backup", tls: "certificate", domain: "domain" };

// Gesperrter Eltern-Monitor aus Sicht eines beschränkten Kontos: weder Name noch ID dürfen
// durchsickern. Die Folge bleibt eine Folge, nur ohne Verweis (id -1 trifft keine Karte).
const HIDDEN_PARENT = Object.freeze({ id: -1, name: "übergeordneter Monitor" });

/**
 * Alle offenen Befunde als reiche Alarmobjekte. `now` und `baseUrl` werden hereingereicht, damit
 * die Funktion ohne Uhr und ohne Umgebungsvariablen testbar bleibt.
 * `scope` (req.scope, Kundenkreis): enger Kreis → nur Monitore und Meldungen dieser Kunden, Eltern-
 * Monitore außerhalb des Kreises erscheinen nicht mit Namen. Ohne `scope` (Hintergrund, Console)
 * unverändert alles.
 */
function collectAlerts(db, { now = Date.now(), baseUrl = "", customerId = null, scope = null } = {}) {
  const narrowed = !!scope && !scope.all;
  const visibleParents = narrowed ? new Set(db.prepare(`SELECT id FROM monitors WHERE ${scope.sql("customer_id")}`).all().map((r) => r.id)) : null;
  const parentVisible = (id) => !narrowed || visibleParents.has(id);
  const maskConsequence = (c) => (c && !parentVisible(c.id) ? HIDDEN_PARENT : c);
  const windows = loadActiveWindows(db);
  const acks = loadAcks(db, now, customerId);
  // Für die Ableitung "Ist der Eltern-Monitor gestört?" — unabhängig vom `customerId`-Filter unten:
  // ein Eltern-Monitor (z. B. die Firewall eines Kunden) kann außerhalb des gerade angefragten
  // Ausschnitts liegen (die Kundenakte ruft dies je Kunde auf), seinen aktuellen Zustand braucht
  // die Kette trotzdem vollständig.
  const depMap = loadDependencyMap(db);
  const alerts = [];

  for (const row of monitorRowsWithState(db, customerId, scope)) {
    const meta = parseJson(row.last_meta);
    const customer = customerOf(row);
    const maintenanceActive = isInMaintenance(windows, row.id, row.customer_id, now);
    const dependsOnEntry = row.depends_on_id != null && parentVisible(row.depends_on_id) ? depMap.get(row.depends_on_id) : null;
    const base = {
      id: `status:monitor-${row.id}`,
      monitorId: row.id,
      kind: row.kind,
      objectType: OBJECT_TYPE_BY_KIND[row.kind] || "monitor",
      label: monitorDisplayName(row.kind, row.name),
      customer,
      host: hostOf(row.target),
      lastOkAt: row.last_ok_at ?? null,
      lastCheckAt: row.last_check_at ?? null,
      maintenanceActive,
      // Statisch gepflegte Angabe "hängt ab von" — unabhängig davon, ob der Eltern-Monitor gerade
      // gestört ist (das ist die live abgeleitete `causedBy` weiter unten).
      dependsOn: row.depends_on_id != null && parentVisible(row.depends_on_id) ? { id: row.depends_on_id, name: dependsOnEntry ? dependsOnEntry.name : null } : null,
      isConsequence: false,
      causedBy: null,
      // Zwei Felder, zwei Aufgaben: `owner` ist der Username, gegen den die Attention Queue
      // „Meine Arbeit" filtert; `ownerName` ist das, was in der Oberfläche steht.
      owner: row.owner || null,
      ownerName: row.owner_name || row.owner || null,
      escalatedAt: row.escalated_at ?? null,
      escalatedTo: row.escalated_to || null,
      ticketRef: row.ticket_ref || null,
      ticketUrl: row.ticket_url || null,
      ack: acks.get(row.id) || null,
      detail: row.last_detail || null,
      url: monitorUrl(baseUrl, row.id, customer),
    };

    if (row.state === "down") {
      // Hängt dieser Monitor (direkt oder über mehrere Stufen) an einem Eltern-Monitor, der gerade
      // selbst gestört ist, ist dies eine FOLGE — kein eigener Alarm (lib/scheduler.js), hier nur
      // die Anzeige: leiser (severity "info", wie eine Quittierung) und mit Ursache im Text.
      const consequence = maskConsequence(consequenceOfMap(depMap, row.id));
      const rawProblem = row.kind === "heartbeat" ? (String(row.last_detail || "").startsWith(FAILED_BEAT_PREFIX) ? row.last_detail : `Kein Signal — ${row.last_detail || "überfällig"}`) : `Nicht erreichbar — ${row.last_detail || "Prüfung fehlgeschlagen"}`;
      alerts.push(
        applySuppression({
          ...base,
          severity: consequence ? "info" : "critical",
          objectType: row.kind === "heartbeat" ? "backup" : base.objectType,
          problem: consequence ? `Folge von „${consequence.name}“ — ${rawProblem}` : rawProblem,
          since: row.last_change_at ?? row.last_check_at ?? null,
          // Vertrag 2.3: ein Ausfall ist seit dem Zustandswechsel fällig (stabil über die Prüfungen
          // hinweg — last_check_at wanderte mit jeder Prüfung und höbe jede Quittung wieder auf).
          dueKind: "alarm",
          dueAt: row.last_change_at ?? null,
          isConsequence: !!consequence,
          causedBy: consequence,
        })
      );
      continue;
    }
    if (row.state === "flapping") {
      const consequence = maskConsequence(consequenceOfMap(depMap, row.id));
      const rawProblem = `Instabil — wechselt ständig zwischen erreichbar und gestört (${row.last_detail || "zuletzt unklar"})`;
      alerts.push(
        applySuppression({
          ...base,
          severity: consequence ? "info" : "warning",
          problem: consequence ? `Folge von „${consequence.name}“ — ${rawProblem}` : rawProblem,
          since: row.last_change_at ?? row.last_check_at ?? null,
          dueKind: "alarm",
          dueAt: row.last_change_at ?? null,
          isConsequence: !!consequence,
          causedBy: consequence,
        })
      );
      continue;
    }

    // Erreichbar, aber mit Frist- oder Sicherheitswarnung: Zertifikat/Domain laufen ab,
    // Blacklist-Eintrag, E-Mail-Sicherheit unvollständig.
    if (meta && meta.warn === true) {
      const days = typeof meta.daysRemaining === "number" ? meta.daysRemaining : null;
      const severity = days != null && days <= CRITICAL_DAYS ? "critical" : "warning";
      const problem =
        days != null
          ? `${row.kind === "domain" ? "Domain" : "Zertifikat"} läuft ${daysWord(days)} ab`
          : `${row.last_detail || "Warnung der letzten Prüfung"}`;
      // Vertrag 2.3: Zertifikat/Domain mit Ablaufdatum → Frist zum Ablauf; ohne Datum (Blacklist,
      // E-Mail-Sicherheit) ist es ein Befund seit dem letzten Zustandswechsel.
      const validTo = meta.validTo ? Date.parse(meta.validTo) : NaN;
      const due = Number.isFinite(validTo) ? { dueKind: "frist", dueAt: validTo } : { dueKind: "alarm", dueAt: row.last_change_at ?? null };
      alerts.push(applySuppression({ ...base, severity, problem, since: row.last_check_at ?? null, ...due }));
    }
  }

  // Offene manuelle Störungsmeldungen — kein Monitor dahinter, deshalb ohne Quittierung.
  const incidentScope = customerId == null ? "" : "AND i.customer_id = ? ";
  const incidentStmt = db.prepare(
    `SELECT i.id, i.title, i.status, i.created_at, i.customer_id,
            c.central_id, c.name AS customer_name, c.number AS customer_number
       FROM manual_incidents i
       LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.status != 'resolved' ${incidentScope}AND ${visibleCustomerSql("i.customer_id", scope || SYSTEM)}
      ORDER BY i.created_at DESC`
  );
  const incidents = customerId == null ? incidentStmt.all() : incidentStmt.all(customerId);
  for (const row of incidents) {
    const customer = customerOf(row);
    alerts.push({
      id: `status:incident-${row.id}`,
      monitorId: null,
      kind: "incident",
      objectType: "incident",
      label: row.title,
      customer,
      host: null,
      severity: "warning",
      problem: `Offene Störungsmeldung (${row.status})`,
      since: row.created_at,
      dueKind: "alarm",
      dueAt: row.created_at,
      lastOkAt: null,
      lastCheckAt: null,
      maintenanceActive: false,
      dependsOn: null,
      isConsequence: false,
      causedBy: null,
      owner: null,
      ownerName: null,
      escalatedAt: null,
      escalatedTo: null,
      ticketRef: null,
      ack: null,
      detail: null,
      url: incidentUrl(baseUrl, customer),
    });
  }

  alerts.sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    return (a.since || 0) - (b.since || 0); // älteste zuerst: was am längsten steht, drängt am meisten
  });
  return alerts;
}

// Gleiche Ursache zusammenfassen. Zwei Wege dorthin:
// 1. Eine echte Abhängigkeit (`causedBy`, aus `depends_on_id`): ein Folgealarm hängt IMMER an der
//    Karte seines Eltern-Monitors, wenn die schon existiert — das ist eine gepflegte Beziehung,
//    kein Zufall.
// 2. Ohne Abhängigkeit (oder wenn der Eltern-Monitor gerade keine eigene Karte hat, z. B. weil er
//    quittiert wurde und woanders steht): gleicher Host (oder, ohne Host, gleicher Kunde) und
//    Zustandsbeginn im selben Zwei-Minuten-Fenster — die bisherige Heuristik.
// Der erste Alarm der Gruppe führt, der Rest hängt als `others` daran und wird in der Karte als
// „n weitere" gezeigt.
function groupAlerts(alerts) {
  const groups = [];
  for (const alert of alerts) {
    if (alert.isConsequence && alert.causedBy) {
      const parentGroup = groups.find((g) => g.monitorId === alert.causedBy.id);
      if (parentGroup) {
        parentGroup.others.push(alert);
        continue;
      }
    }
    const key = alert.host || (alert.customer ? `customer:${alert.customer.localId}` : null);
    const lead =
      key == null
        ? null
        : groups.find(
            (g) =>
              g.groupKey === key &&
              g.severity === alert.severity &&
              Math.abs((g.since || 0) - (alert.since || 0)) <= GROUP_WINDOW_MS
          );
    if (lead) {
      lead.others.push(alert);
      continue;
    }
    groups.push({ ...alert, groupKey: key, others: [] });
  }
  return groups;
}

// Abbildung auf den Vertrag (2.2). Alles, was der Vertrag nicht kennt, bleibt hier liegen.
function toAttentionItems(alerts) {
  return alerts.map((a) => ({
    id: a.id,
    severity: a.severity,
    module: "status",
    customer: a.customer ? { id: a.customer.id, name: a.customer.name } : null,
    object: { type: a.objectType, label: a.label, url: a.url },
    problem: a.problem,
    since: a.since ? new Date(a.since).toISOString() : null,
    // `causedBy` (live: der Eltern-Monitor ist gerade selbst gestört) sagt mehr als die statische
    // `dependsOn`-Angabe — bevorzugt, wenn beides da ist.
    impact: a.causedBy ? `Folge von: ${a.causedBy.name}` : a.dependsOn ? `Hängt ab von: ${a.dependsOn.name || "?"}` : null,
    // `owner` ist der **Username** — genau das, was die Attention Queue mit
    // `X-Authentik-Username` vergleicht, wenn jemand „Nur meine" wählt. Bis zur Korrekturrunde
    // stand hier der Anzeigename, und die Ansicht blieb deshalb immer leer
    // (docs/plans/2026-09-22-review1-fachlogik.md, Befund 2). `ownerName` ist das, was angezeigt
    // wird; `ownerUsername` ist derselbe Wert wie `owner` und bedient die im Bericht
    // vorgeschlagene Feldschreibweise, damit die Console auf beide Namen filtern kann.
    owner: a.ack ? a.ack.by : a.owner || null,
    ownerUsername: a.ack ? a.ack.by : a.owner || null,
    ownerName: a.ack ? a.ack.byName : a.ownerName || null,
    action: { label: "Monitor öffnen", url: a.url },
    // Vertrag 2.3 (Heute-Runde 2026-09-26). `kind` ist hier die Art der Fälligkeit, nicht die
    // Monitorart (die steht im Alarmobjekt als `kind` und bleibt dort).
    kind: a.dueKind || null,
    dueAt: a.dueAt ? new Date(a.dueAt).toISOString() : null,
  }));
}

module.exports = {
  collectAlerts,
  groupAlerts,
  toAttentionItems,
  hostOf,
  CRITICAL_DAYS,
  WARNING_DAYS,
  GROUP_WINDOW_MS,
};
