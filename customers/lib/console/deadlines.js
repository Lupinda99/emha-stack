// Fristen-Zentrale (Paket P17 fristen): was in den Apps abläuft, an einer Stelle. Fan-out an
// `GET /api/internal/deadlines?customer=<zentrale Kennung>&days=<n>` von doku (Lizenzen, Zugangsdaten-
// Erneuerung, Asset-Ablauffelder, Garantie, Prüfung der Schränke vor Ort), status (Domain, Zertifikat), tickets (Verträge) und
// emergency (Notfallkarte, Gültig bis, Übung). Jedes Modul antwortet in der Normalform
// {kind, title, due, daysLeft, url, severity, customer}; hier wird zusammengeführt und sortiert.
//
// Dieselben Regeln wie überall im Fan-out (fanout.js): nur Module, die der Nutzer sehen darf, werden
// gefragt (ein nicht berechtigtes taucht weder bei den Zeilen noch bei „degradiert" auf), jedes mit
// eigenem Zeitbudget; ein Ausfall degradiert genau dieses Modul. Die Antwort eines Moduls wird
// MISSTRAUISCH gelesen: bekannte Art, echtes Datum, Titel gekürzt, Link nur http(s), `daysLeft` und
// im Zweifel die Schwere werden HIER aus dem Datum neu gerechnet (nie die Zahl des Moduls
// übernehmen — sie kann aus einem zwischengespeicherten Lauf von gestern stammen).
//
// Ohne `customer` über alle Kunden (Dashboard-Kachel); dann reicht die Console nur Zahlen weiter.
"use strict";

const { fanout, text, httpUrl, customerRef } = require("./fanout");
const { circleKey } = require("./scope-filter");

const TTL_MS = 30000;
const MAX_ITEMS_PER_MODULE = 300;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEVERITIES = ["critical", "warning", "info"];

// Arten, die ein Modul liefern darf — die Oberfläche kennt für jede ein Wort (public/fristen.js).
const KINDS = ["contract", "license", "credential", "asset", "m365", "warranty", "rackcheck", "domain", "certificate", "review", "validity", "exercise"];

function berlinToday(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function realDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return Math.round(probe.getTime() / DAY_MS);
}

function severityFor(daysLeft) {
  if (daysLeft <= 7) return "critical";
  if (daysLeft <= 30) return "warning";
  return "info";
}

// Normalform eines Moduls → geprüfte Zeilen. `module` wird erzwungen (ein Modul spricht nicht für ein anderes).
function sanitizeDeadlineItems(raw, slug, now = Date.now()) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const today = realDay(berlinToday(now));
  const out = [];
  for (const item of raw.items.slice(0, MAX_ITEMS_PER_MODULE)) {
    if (!item || typeof item !== "object") continue;
    const kind = KINDS.includes(item.kind) ? item.kind : null;
    const title = text(item.title, 200);
    const dueDay = realDay(item.due);
    if (!kind || !title || dueDay === null) continue;
    const daysLeft = dueDay - today;
    out.push({
      kind,
      title,
      due: String(item.due),
      daysLeft,
      url: httpUrl(item.url),
      severity: SEVERITIES.includes(item.severity) ? item.severity : severityFor(daysLeft),
      customer: customerRef(item.customer),
      module: slug,
    });
  }
  return out;
}

function byDueThenTitle(a, b) {
  return a.due.localeCompare(b.due) || a.title.localeCompare(b.title, "de");
}

// `mods` sind bereits auf die Rechte des Nutzers gefiltert (allowedWithCapability("deadlines", groups)).
async function deadlines({ mods, customer = null, days = 90, fetchImpl = fetch, cache = null, actor = "", groups = [], uid = "", scope = null, timeoutMs, now = Date.now() }) {
  const pathname = `/api/internal/deadlines?${customer ? `customer=${encodeURIComponent(customer)}&` : ""}days=${days}`;
  const { results, degraded } = await fanout(mods, {
    capability: "deadlines",
    pathname,
    keyOf: (mod) => `deadlines:${mod.slug}:${customer || "*"}:${days}`,
    cache,
    ttlMs: TTL_MS,
    
    actor,
    groups,
    uid,
    circle: circleKey(scope),
    timeoutMs,
    fetchImpl,
  });
  let items = [];
  for (const r of results) {
    for (const it of sanitizeDeadlineItems(r.data, r.slug, now)) items.push({ ...it, moduleLabel: r.label });
  }
  // Schutznetz Kundenkreis (Rechte je Kunde): vor Sortierung und Zählern, damit auch due30/overdue stimmen.
  // Bei einer Kundenakte (customer gesetzt, vom Riegel schon gegen den Kreis geprüft) gilt ein Eintrag ohne eigene
  // Kundenangabe als zu diesem Kunden gehörig; mit Angabe zählt die Angabe.
  if (scope) items = scope.filterRows(items, (i) => (i.customer && i.customer.id ? i.customer.id : customer));
  items.sort(byDueThenTitle);
  const labelOf = new Map(mods.map((m) => [m.slug, m.label]));
  return {
    items,
    degraded: degraded.map((d) => ({ ...d, label: labelOf.get(d.module) || d.module })),
    total: items.length,
    due30: items.filter((i) => i.daysLeft <= 30).length,
    overdue: items.filter((i) => i.daysLeft < 0).length,
    days,
    checkedAt: now,
  };
}

// Validierung der Parameter: eigener, ablehnender Schritt (Bauregel 16). Liefert {days} oder {error}.
function parseDays(raw) {
  if (raw === undefined || raw === "") return { days: 90 };
  const s = String(raw);
  if (!/^\d{1,3}$/.test(s)) return { error: "days muss zwischen 1 und 365 liegen" };
  const n = Number(s);
  if (n < 1 || n > 365) return { error: "days muss zwischen 1 und 365 liegen" };
  return { days: n };
}

module.exports = { deadlines, sanitizeDeadlineItems, parseDays, berlinToday, KINDS, TTL_MS, MAX_ITEMS_PER_MODULE };
