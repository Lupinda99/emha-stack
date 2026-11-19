"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

// Watchlist-Befund → Ticket (Tiefe-Runde, Paket alarm-ticket). Je Eintrag schaltbar
// („Ticket bei Befund", entry.ticketOnFinding, Vorgabe aus). Nach jeder Prüfung (Stundenlauf,
// „Erneut prüfen", Bericht) werden die Befunde des Eintrags mit dem gemerkten Zustand verglichen;
// nur ein WECHSEL wird an den Alarm-Eingang von tickets gemeldet (POST /api/internal/alerts,
// TICKETS_ALERTS_SECRET): neu → firing, verschwunden → resolved. Dedupe und Sturmschutz macht
// tickets; hier steht nur, welches Ticket gemeldet wurde (entry.ticketAlerts).
//
// Befundarten (externe ID `watch:<id>:<art>`):
//   expiry     Zertifikat läuft in ≤ 14 Tagen ab (≤ 3 kritisch) bzw. Domain in ≤ 30 Tagen (≤ 7)
//   blacklist  DNSBL-Listung — Re-Audit R3 L-R1: aus der eigenen Blacklist-Prüfung im Stundenlauf
//              (entry.blacklist), nicht mehr erst aus dem Wochen-Digest; der jüngere der beiden
//              Befunde (entry.blacklist.checkedAt bzw. entry.digest.generatedAt) zählt.
// Ein fehlgeschlagener Lauf (Host nicht erreichbar, Whois leer, alle Blacklist-Abfragen abgelehnt)
// ändert den Zustand nicht — sonst käme bei jedem Netzaussetzer eine „Erholung".
//
// Zustellung (Re-Audit R3 L-R1): scheitert eine Meldung, landet sie in einer kleinen Outbox-Datei
// (`outboxFile`, Reihenfolge je externer ID, Wiederholung mit Backoff 1, 2, 4 … min bis 1 h, nach
// 20 Versuchen verworfen) und der gemerkte Zustand rückt trotzdem vor. Wartet zu einer ID schon
// eine Meldung, reiht sich die neue dahinter ein. Ohne `outboxFile` bleibt es beim alten Verhalten:
// Zustand stehen lassen, der nächste Lauf versucht es erneut.

const SSL_WARN_DAYS = 14;
const SSL_CRIT_DAYS = 3;
const DOMAIN_WARN_DAYS = 30;
const DOMAIN_CRIT_DAYS = 7;
const BLACKLIST_PREFIX = "Auf Blacklist gelistet";
const TIMEOUT_MS = 5000;
const SEVERITY_RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const OUTBOX_MAX_ATTEMPTS = 20;
const fs = require("node:fs");

function outboxBackoffMs(attempts) {
  return Math.min(60000 * 2 ** Math.max(0, attempts - 1), 60 * 60 * 1000);
}

function ts(value) {
  const n = Date.parse(value || "");
  return Number.isFinite(n) ? n : -Infinity;
}

function daysText(days) {
  if (days < 0) return `ist seit ${-days} Tag(en) abgelaufen`;
  if (days === 0) return "läuft heute ab";
  return `läuft in ${days} Tag(en) ab`;
}

// Befunde eines Eintrags: { expiry, blacklist } je null (ok), ein Befund, oder undefined (unbekannt).
function findingsOf(entry) {
  const out = { expiry: undefined, blacklist: undefined };
  const type = entry.type || "ssl";
  if (type === "ssl" && entry.ssl && Number.isFinite(entry.ssl.daysRemaining)) {
    const d = entry.ssl.daysRemaining;
    out.expiry = d <= SSL_WARN_DAYS
      ? { severity: d <= SSL_CRIT_DAYS ? "critical" : "warning", title: `Zertifikat ${entry.host} ${daysText(d)}`, text: entry.ssl.validTo ? `Gültig bis ${entry.ssl.validTo}${entry.ssl.issuer ? `, Aussteller ${entry.ssl.issuer}` : ""}` : "" }
      : null;
  } else if (type === "domain" && entry.domainExpiry && Number.isFinite(entry.domainExpiry.daysRemaining)) {
    const d = entry.domainExpiry.daysRemaining;
    out.expiry = d <= DOMAIN_WARN_DAYS
      ? { severity: d <= DOMAIN_CRIT_DAYS ? "critical" : "warning", title: `Domain ${entry.host} ${daysText(d)}`, text: `Ablaufdatum ${entry.domainExpiry.date || "?"}${entry.domainExpiry.registrar ? `, Registrar ${entry.domainExpiry.registrar}` : ""}` }
      : null;
  }
  const bl = entry.blacklist && typeof entry.blacklist === "object" ? entry.blacklist : null;
  const digestOk = entry.digest && !entry.digest.error && Array.isArray(entry.digest.issues);
  // Der jüngere Befund zählt: Stundenlauf (entry.blacklist) oder Wochen-Digest.
  if (bl && (!digestOk || ts(bl.checkedAt) >= ts(entry.digest.generatedAt))) {
    if (!bl.unknown && Array.isArray(bl.listed)) {
      const listed = bl.listed.map((label) => `${BLACKLIST_PREFIX}: ${label}`);
      out.blacklist = listed.length ? { severity: "critical", title: `${entry.host} steht auf einer Blacklist`, text: listed.join("\n") } : null;
    }
  } else if (digestOk) {
    const listed = entry.digest.issues.filter((i) => i && typeof i.text === "string" && i.text.startsWith(BLACKLIST_PREFIX)).map((i) => i.text);
    out.blacklist = listed.length ? { severity: "critical", title: `${entry.host} steht auf einer Blacklist`, text: listed.join("\n") } : null;
  }
  return out;
}

// Wechsel gegenüber dem gemerkten Zustand: [{ kind, state, finding }]. Rein.
// `disable`: der Schalter wird gerade ausgeschaltet — jeder noch gemeldete Befund geht als
// „resolved" hinterher, damit im Ticket kein Alarm ewig als ausgelöst steht.
// Steigt die Schwere eines gemeldeten Befunds (Warnung → kritisch), geht ein erneutes firing mit
// der neuen Schwere hinaus; tickets vermerkt das als „Schwere erhöht".
// `reason`: Text der Erledigt-Meldung beim Ausschalten bzw. Löschen des Eintrags.
function transitionsOf(entry, { disable = false, reason = "Ticket bei Befund wurde ausgeschaltet." } = {}) {
  const prev = entry.ticketAlerts || {};
  if (disable) {
    return ["expiry", "blacklist"]
      .filter((kind) => prev[kind] && prev[kind].state === "firing")
      .map((kind) => ({ kind, state: "resolved", finding: { severity: prev[kind].severity || "warning", title: prev[kind].title || `${entry.host}: Überwachung beendet`, text: reason } }));
  }
  if (!entry.ticketOnFinding) return [];
  const findings = findingsOf(entry);
  const out = [];
  for (const kind of ["expiry", "blacklist"]) {
    const f = findings[kind];
    if (f === undefined) continue;
    const firing = !!(prev[kind] && prev[kind].state === "firing");
    if (f && !firing) out.push({ kind, state: "firing", finding: f });
    else if (f && firing && prev[kind].severity && (SEVERITY_RANK[f.severity] || 0) > (SEVERITY_RANK[prev[kind].severity] || 0)) out.push({ kind, state: "firing", finding: f, update: true });
    else if (!f && firing) out.push({ kind, state: "resolved", finding: { severity: prev[kind].severity || "warning", title: prev[kind].title || `${entry.host}: Befund erledigt`, text: "" } });
  }
  return out;
}

// outboxFile: Pfad der Outbox-Datei (optional). onDelivered(body, out): nach einer nachgeholten
// Zustellung aus der Outbox (z. B. Ticketnummer am Eintrag vermerken).
function createWatchTickets({ baseUrl, publicBase, fetchImpl, outboxFile = null, onDelivered = null, now = () => Date.now() } = {}) {
  const root = String(baseUrl || "http://tickets:3000").replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const link = `${String(publicBase || "").replace(/\/+$/, "")}/#watchlist`;

  function bodyFor(entry, t) {
    return {
      source: "lookup", externalId: `watch:${entry.id}:${t.kind}`, state: t.state, severity: t.finding.severity,
      title: t.finding.title.slice(0, 200), text: (t.finding.text || "").slice(0, 4000), ref: entry.host,
      customerCentralId: entry.customerCentralId || null, url: publicBase ? link : null,
    };
  }

  // Pfad als Text oder Funktion (server.js kennt DATA_DIR erst später im Modul).
  const outboxPath = () => (typeof outboxFile === "function" ? outboxFile() : outboxFile);
  function readOutbox() {
    if (!outboxFile) return [];
    try {
      const list = JSON.parse(fs.readFileSync(outboxPath(), "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  function writeOutbox(list) {
    const tmp = `${outboxPath()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, outboxPath());
  }
  function enqueue(body, error) {
    const list = readOutbox();
    list.push({ body, attempts: 1, nextAt: now() + outboxBackoffMs(1), lastError: String(error || ""), createdAt: now() });
    writeOutbox(list);
  }

  async function send(entry, t) {
    return sendBody(bodyFor(entry, t));
  }

  async function sendBody(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await serviceFetch("tickets", `${root}/api/internal/alerts`, {
        fetch: doFetch,
        iss: "lookup",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) return { ok: false, error: (data && data.error) || `HTTP ${res.status}` };
      return { ok: true, action: data.action, ticket: data.ticket || null };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  // Meldet die Wechsel eines frisch geprüften Eintrags und schreibt entry.ticketAlerts fort. Ein
  // fehlgeschlagener Aufruf lässt den Zustand stehen — der nächste Lauf versucht es erneut.
  async function process(entry, { disable = false, reason } = {}) {
    if (!serviceAuth.canCall("tickets")) return entry;
    const transitions = transitionsOf(entry, { disable, reason });
    if (!transitions.length) return entry;
    const next = { ...(entry.ticketAlerts || {}) };
    for (const t of transitions) {
      const body = bodyFor(entry, t);
      // Wartet zu dieser ID schon eine Meldung: dahinter einreihen, nicht überholen.
      const waiting = outboxFile && readOutbox().some((m) => m.body && m.body.externalId === body.externalId);
      const out = waiting ? { ok: false, error: "wartet hinter einer älteren Meldung" } : await sendBody(body);
      if (!out.ok) {
        if (!outboxFile) {
          console.error(`lookup: Ticket-Meldung für ${entry.host} (${t.kind}) fehlgeschlagen: ${out.error}`);
          continue;
        }
        enqueue(body, out.error);
        if (!waiting) console.error(`lookup: Ticket-Meldung für ${entry.host} (${t.kind}) fehlgeschlagen, in der Outbox: ${out.error}`);
      }
      const prevTicket = next[t.kind] && next[t.kind].ticket;
      const ticket = out.ok && out.ticket && out.ticket.label ? { label: out.ticket.label, url: out.ticket.url || null } : prevTicket || null;
      next[t.kind] = { state: t.state, severity: t.finding.severity, title: t.finding.title, ticket, at: new Date().toISOString(), ...(out.ok ? {} : { pending: true }) };
    }
    entry.ticketAlerts = next;
    return entry;
  }

  // Outbox abarbeiten: je externer ID in Reihenfolge, bei einem Fehlschlag wartet der Rest der ID.
  // Gegen doppelten Aufruf (Intervall und Nachholen überlappend) geschützt: ein laufender Durchgang
  // wird geteilt, sonst gingen dieselben Meldungen zweimal hinaus.
  let retrying = null;
  function retryPending() {
    if (!retrying) retrying = retryPendingOnce().finally(() => { retrying = null; });
    return retrying;
  }
  async function retryPendingOnce() {
    if (!serviceAuth.canCall("tickets") || !outboxFile) return 0;
    let list = readOutbox();
    if (!list.length) return 0;
    const blocked = new Set();
    let sent = 0;
    for (const msg of [...list]) {
      const id = msg.body && msg.body.externalId;
      if (!id || blocked.has(id)) continue;
      if (msg.nextAt > now()) {
        blocked.add(id);
        continue;
      }
      const out = await sendBody(msg.body);
      list = readOutbox();
      const idx = list.findIndex((m) => m.createdAt === msg.createdAt && m.body && m.body.externalId === id && m.body.state === msg.body.state);
      if (idx === -1) continue;
      if (out.ok) {
        list.splice(idx, 1);
        sent++;
        if (onDelivered) {
          try {
            await onDelivered(msg.body, out);
          } catch (err) {
            console.error("lookup: Outbox-Nachtrag fehlgeschlagen", err);
          }
        }
      } else if (list[idx].attempts + 1 >= OUTBOX_MAX_ATTEMPTS) {
        console.error(`lookup: Ticket-Meldung ${id} nach ${list[idx].attempts + 1} Versuchen verworfen: ${out.error}`);
        list.splice(idx, 1);
        blocked.add(id);
      } else {
        list[idx] = { ...list[idx], attempts: list[idx].attempts + 1, nextAt: now() + outboxBackoffMs(list[idx].attempts + 1), lastError: String(out.error || "") };
        blocked.add(id);
      }
      writeOutbox(list);
    }
    return sent;
  }

  return { process, send, retryPending, pending: () => readOutbox(), enabled: !!serviceAuth.canCall("tickets") };
}

module.exports = { findingsOf, transitionsOf, createWatchTickets, outboxBackoffMs, SSL_WARN_DAYS, DOMAIN_WARN_DAYS };
