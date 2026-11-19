// Karte „Ereignisse" in settings (Ereignis-Rückgrat, 2026-10-01): je Erzeuger offen/tot/letzter
// Fehler, die Abonnenten des Kundenstamms und die letzten Abweisungen — und „Erneut zustellen".
//
// Woher die Zahlen kommen:
//   1. live: customers fragt die App über ihre interne Route GET /api/internal/events/outbox-status
//      (derselbe Aufrufweg wie die Console-Fan-outs, fanout.callModule). Nur für Apps, deren
//      Fan-out-Endpunkte das Kundenstamm-Geheimnis annehmen (LIVE_APPS).
//   2. Bericht: sonst (und wenn die App gerade nicht antwortet) der letzte Stand, den die App bei
//      ihrem letzten Versand mitgeschickt hat (producers.js) — mit Zeitstempel und „veraltet".
//   pass und portal kennen das Kundenstamm-Geheimnis bewusst nicht; für sie gilt immer 2., und
//   „Erneut zustellen" wartet, bis sie sich das nächste Mal melden (höchstens 5 min).
"use strict";

const { PRODUCERS, PRODUCER_LABELS } = require("@emha/stack-core/stack-events");
const { callModule, postModule } = require("./fanout");
const serviceAuth = require("@emha/stack-core/service-auth");
const producers = require("./producers");
const { subscriptionStatus, reviveDeliveries } = require("./dispatch");
const { recentRejects } = require("./events");

const LIVE_APPS = ["doku", "tickets", "status", "know", "share", "runbooks"];
const STATUS_PATH = "/api/internal/events/outbox-status";
const RETRY_PATH = "/api/internal/events/outbox-retry";

function clean(s) {
  return {
    pending: Math.max(0, Number(s.pending) || 0),
    dead: Math.max(0, Number(s.dead) || 0),
    lastError: s.lastError ? String(s.lastError).slice(0, 300) : null,
    lastDeadAt: Number.isFinite(Number(s.lastDeadAt)) && s.lastDeadAt != null ? Number(s.lastDeadAt) : null,
  };
}

async function overview(db, { fetchImpl, now = Date.now(), timeoutMs = 3000 } = {}) {
  const reported = new Map(producers.listProducers(db, { now }).map((p) => [p.app, p]));
  const apps = PRODUCERS.filter((p) => p !== "customers");
  const rows = await Promise.all(apps.map(async (app) => {
    const rep = reported.get(app) || null;
    const base = { app, label: PRODUCER_LABELS[app] || app, retryRequestedAt: rep ? rep.retryRequestedAt : null };
    if (LIVE_APPS.includes(app) && serviceAuth.canCall(app)) {
      const r = await callModule(app, STATUS_PATH, { timeoutMs, fetchImpl });
      if (r.ok && r.data && typeof r.data === "object") {
        if (r.data.enabled === false) return { ...base, source: "off", pending: 0, dead: 0, lastError: null, lastDeadAt: null, at: now };
        return { ...base, source: "live", ...clean(r.data), at: now };
      }
      if (!rep) return { ...base, source: "unreachable", pending: null, dead: null, lastError: null, lastDeadAt: null, at: null };
      return { ...base, source: "report", stale: rep.stale, ...clean(rep), at: rep.reportedAt, liveError: r.reason || "error" };
    }
    if (!rep) return { ...base, source: "none", pending: null, dead: null, lastError: null, lastDeadAt: null, at: null };
    return { ...base, source: "report", stale: rep.stale, ...clean(rep), at: rep.reportedAt };
  }));
  return {
    producers: rows,
    subscriptions: subscriptionStatus(db),
    rejects: recentRejects(db, { now }),
    generatedAt: now,
  };
}

// Liefert { status, body }. app = "customers" → tote Zustellungen an Abonnenten.
async function retry(db, app, { fetchImpl, now = Date.now() } = {}) {
  const slug = String(app || "").trim();
  if (slug === "customers") return { status: 200, body: { app: slug, mode: "direct", revived: reviveDeliveries(db, { now }) } };
  if (!PRODUCERS.includes(slug)) return { status: 400, body: { error: "Unbekannte App" } };
  if (LIVE_APPS.includes(slug) && serviceAuth.canCall(slug)) {
    const r = await postModule(slug, RETRY_PATH, {}, { fetchImpl });
    if (r.ok) return { status: 200, body: { app: slug, mode: "direct", revived: Number(r.data && r.data.revived) || 0 } };
  }
  if (producers.requestRetry(db, slug, { now })) return { status: 202, body: { app: slug, mode: "queued" } };
  return { status: 409, body: { error: "Diese App hat sich noch nie gemeldet — es gibt nichts erneut zuzustellen." } };
}

module.exports = { overview, retry, LIVE_APPS };
