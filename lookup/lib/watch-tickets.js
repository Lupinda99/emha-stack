"use strict";

// Watchlist-Befund → Ticket (Tiefe-Runde, Paket alarm-ticket). Je Eintrag schaltbar
// („Ticket bei Befund", entry.ticketOnFinding, Vorgabe aus). Nach jeder Prüfung (Stundenlauf,
// „Erneut prüfen", Bericht) werden die Befunde des Eintrags mit dem gemerkten Zustand verglichen;
// nur ein WECHSEL wird an den Alarm-Eingang von tickets gemeldet (POST /api/internal/alerts,
// TICKETS_ALERTS_SECRET): neu → firing, verschwunden → resolved. Dedupe und Sturmschutz macht
// tickets; hier steht nur, welches Ticket gemeldet wurde (entry.ticketAlerts).
//
// Befundarten (externe ID `watch:<id>:<art>`):
//   expiry     Zertifikat läuft in ≤ 14 Tagen ab (≤ 3 kritisch) bzw. Domain in ≤ 30 Tagen (≤ 7)
//   blacklist  der Gesamt-Check-Bericht nennt eine Blacklist-Listung
// Ein fehlgeschlagener Lauf (Host nicht erreichbar, Whois leer) ändert den Zustand nicht — sonst
// käme bei jedem Netzaussetzer eine „Erholung".

const SSL_WARN_DAYS = 14;
const SSL_CRIT_DAYS = 3;
const DOMAIN_WARN_DAYS = 30;
const DOMAIN_CRIT_DAYS = 7;
const BLACKLIST_PREFIX = "Auf Blacklist gelistet";
const TIMEOUT_MS = 5000;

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
  if (entry.digest && !entry.digest.error && Array.isArray(entry.digest.issues)) {
    const listed = entry.digest.issues.filter((i) => i && typeof i.text === "string" && i.text.startsWith(BLACKLIST_PREFIX)).map((i) => i.text);
    out.blacklist = listed.length ? { severity: "critical", title: `${entry.host} steht auf einer Blacklist`, text: listed.join("\n") } : null;
  }
  return out;
}

// Wechsel gegenüber dem gemerkten Zustand: [{ kind, state, finding }]. Rein.
function transitionsOf(entry) {
  if (!entry.ticketOnFinding) return [];
  const prev = entry.ticketAlerts || {};
  const findings = findingsOf(entry);
  const out = [];
  for (const kind of ["expiry", "blacklist"]) {
    const f = findings[kind];
    if (f === undefined) continue;
    const firing = !!(prev[kind] && prev[kind].state === "firing");
    if (f && !firing) out.push({ kind, state: "firing", finding: f });
    else if (!f && firing) out.push({ kind, state: "resolved", finding: { severity: prev[kind].severity || "warning", title: prev[kind].title || `${entry.host}: Befund erledigt`, text: "" } });
  }
  return out;
}

function createWatchTickets({ baseUrl, secret, publicBase, fetchImpl } = {}) {
  const root = String(baseUrl || "http://tickets:3000").replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const link = `${String(publicBase || "").replace(/\/+$/, "")}/#watchlist`;

  async function send(entry, t) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await doFetch(`${root}/api/internal/alerts`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Internal-Auth": secret, "X-Origin-App": "lookup" },
        body: JSON.stringify({
          source: "lookup", externalId: `watch:${entry.id}:${t.kind}`, state: t.state, severity: t.finding.severity,
          title: t.finding.title.slice(0, 200), text: (t.finding.text || "").slice(0, 4000), ref: entry.host,
          customerCentralId: entry.customerCentralId || null, url: publicBase ? link : null,
        }),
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
  async function process(entry) {
    if (!secret) return entry;
    const transitions = transitionsOf(entry);
    if (!transitions.length) return entry;
    const next = { ...(entry.ticketAlerts || {}) };
    for (const t of transitions) {
      const out = await send(entry, t);
      if (!out.ok) {
        console.error(`lookup: Ticket-Meldung für ${entry.host} (${t.kind}) fehlgeschlagen: ${out.error}`);
        continue;
      }
      const prevTicket = next[t.kind] && next[t.kind].ticket;
      const ticket = out.ticket && out.ticket.label ? { label: out.ticket.label, url: out.ticket.url || null } : prevTicket || null;
      next[t.kind] = { state: t.state, severity: t.finding.severity, title: t.finding.title, ticket, at: new Date().toISOString() };
    }
    entry.ticketAlerts = next;
    return entry;
  }

  return { process, send, enabled: !!secret };
}

module.exports = { findingsOf, transitionsOf, createWatchTickets, SSL_WARN_DAYS, DOMAIN_WARN_DAYS };
