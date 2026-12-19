// Freitextsuche für die Operations Console (`GET /api/internal/search`, Vertrag 2.2). Drei
// Sorten Treffer: Monitore, Domains (die Ziele der Domain-/Mail-/Zertifikatsmonitore, je Host
// einmal) und offene wie geschlossene Störungsmeldungen.
//
// Keine Geheimnisse: gesucht und zurückgegeben werden Name, Art und Ziel — nie `config`
// (Heartbeat-Token, Basic-Auth-Passwort, DNS-Basis) und nie Webhook-Ziele.
"use strict";

const { visibleCustomerSql } = require("./customer-visibility");
const { hostOf } = require("./attention");
const { monitorDisplayName } = require("./display-name");

const MIN_QUERY = 2;
const MAX_LIMIT = 20;

// Monitorarten, deren Ziel fachlich eine Domain ist — nur die bilden die Trefferart „domain".
const DOMAIN_KINDS = new Set(["domain", "emailsec", "blacklist", "dnsdrift", "tls", "smtp"]);

const KIND_LABELS = {
  internal: "Stack-Dienst",
  http: "HTTP(S)",
  tcp: "TCP-Port",
  ping: "Ping",
  dns: "DNS",
  tls: "TLS-Zertifikat",
  blacklist: "Blacklist (DNSBL)",
  domain: "Domain-Ablauf",
  emailsec: "E-Mail-Sicherheit",
  dnsdrift: "DNS-Änderung",
  smtp: "Mailserver (SMTP)",
  heartbeat: "Heartbeat",
};

// Bewusst einfach und erklärbar: exakt > Wortanfang > enthalten. Die Console sortiert selbst über
// alle Module hinweg, deshalb reicht eine Zahl zwischen 0 und 1.
function score(haystack, needle) {
  if (!haystack) return 0;
  const h = haystack.toLowerCase();
  if (h === needle) return 1;
  if (h.startsWith(needle)) return 0.8;
  if (h.includes(needle)) return 0.6;
  return 0;
}

function customerOf(row) {
  if (row.customer_id == null) return null;
  return { id: row.central_id || null, name: row.customer_name || "Unbekannter Kunde" };
}

function appUrl(baseUrl, hash, customer) {
  const q = customer && customer.id ? `${hash.includes("?") ? "&" : "?"}customer=${encodeURIComponent(customer.id)}` : "";
  return `${baseUrl}/#/${hash}${q}`;
}

/**
 * @returns {{results: Array<{type,label,sub,url,customer,score}>}} bereits sortiert und gekürzt
 */
// `scope` (Pflicht): Kundenkreis des genannten Benutzers oder SYSTEM; Treffer fremder Kunden und
// (für Beschränkte) ohne Kunden fallen weg, eine geteilte Domain zählt nur sichtbare Monitore.
function search(db, rawQuery, rawLimit, { baseUrl = "", scope } = {}) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError("status search: Kundenkreis fehlt — scope oder SYSTEM übergeben");
  const q = String(rawQuery || "").trim().toLowerCase();
  if (q.length < MIN_QUERY) return { results: [] };
  const limit = Math.min(Math.max(Number(rawLimit) || 10, 1), MAX_LIMIT);

  const results = [];
  const monitors = db
    .prepare(
      `SELECT m.id, m.kind, m.name, m.target, m.customer_id, s.state,
              c.central_id, c.name AS customer_name
         FROM monitors m
         LEFT JOIN monitor_state s ON s.monitor_id = m.id
         LEFT JOIN customers c ON c.id = m.customer_id
        WHERE ${visibleCustomerSql("m.customer_id", scope)}`
    )
    .all();

  const seenDomains = new Map();
  for (const row of monitors) {
    const customer = customerOf(row);
    // Auch der Kundenname zählt, schwächer gewichtet: in der Praxis sucht jemand „Musterbau" und
    // will dessen Monitore sehen — die heißen aber „Website", „Mailserver", „Zertifikat". Ohne
    // diesen Zweig lieferte die Suche zu einem Kundennamen aus dem Demo-Bestand null Treffer
    // (Staging-Beobachtung der Korrekturrunde: `q=mu` → 0).
    const shownName = monitorDisplayName(row.kind, row.name);
    const hit = Math.max(score(row.name, q), score(shownName, q), score(row.target, q) * 0.9, score(row.customer_name, q) * 0.7);
    if (hit > 0) {
      results.push({
        type: "monitor",
        label: shownName,
        sub: [KIND_LABELS[row.kind] || row.kind, row.target || null].filter(Boolean).join(" · "),
        url: appUrl(baseUrl, `monitors?monitor=${row.id}`, customer),
        customer,
        score: hit,
      });
    }
    if (!DOMAIN_KINDS.has(row.kind)) continue;
    const host = hostOf(row.target);
    if (!host) continue;
    const domainHit = score(host, q);
    if (domainHit <= 0) continue;
    const previous = seenDomains.get(host);
    if (previous) {
      previous.monitors += 1;
      if (customer) previous.customers.add(customer.name);
      if (domainHit > previous.entry.score) previous.entry.score = domainHit;
      continue;
    }
    const entry = {
      type: "domain",
      label: host,
      sub: "1 Monitor",
      url: appUrl(baseUrl, "monitors", customer),
      customer,
      score: domainHit,
    };
    seenDomains.set(host, { entry, monitors: 1, customers: new Set(customer ? [customer.name] : []) });
    results.push(entry);
  }
  // Teilen sich mehrere Kunden einen Host, gehört der Treffer keinem von ihnen allein. Vorher
  // bekam er den Kunden des zuerst gelesenen Monitors, und die anderen verschwanden spurlos
  // (docs/plans/2026-09-22-review1-fachlogik.md, Befund 21).
  for (const { entry, monitors: n, customers } of seenDomains.values()) {
    const count = n === 1 ? "1 Monitor" : `${n} Monitore`;
    if (customers.size > 1) {
      entry.customer = null;
      entry.url = appUrl(baseUrl, "monitors", null);
      entry.sub = `${count} · ${customers.size} Kunden`;
    } else {
      entry.sub = count;
    }
  }

  const incidents = db
    .prepare(
      `SELECT i.id, i.title, i.status, i.created_at, i.customer_id,
              c.central_id, c.name AS customer_name
         FROM manual_incidents i
         LEFT JOIN customers c ON c.id = i.customer_id
        WHERE ${visibleCustomerSql("i.customer_id", scope)}`
    )
    .all();
  for (const row of incidents) {
    const hit = score(row.title, q);
    if (hit <= 0) continue;
    const customer = customerOf(row);
    results.push({
      type: "incident",
      label: row.title,
      sub: `Störungsmeldung · ${row.status}`,
      url: appUrl(baseUrl, "maintenance", customer),
      customer,
      score: hit,
    });
  }

  results.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label, "de"));
  return { results: results.slice(0, limit) };
}

module.exports = { search, MIN_QUERY, MAX_LIMIT, DOMAIN_KINDS };
