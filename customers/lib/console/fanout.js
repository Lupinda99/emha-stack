// Fan-out der Console: parallel an alle berechtigten Module, jedes mit eigenem Zeitbudget, ein
// Ausfall degradiert genau eine Zeile — nie die Seite.
//
// Verallgemeinerung von lib/cockpit.js (das diese Funktionen seit 2026-09-22 benutzt). Die
// wichtigste Eigenschaft ist die alte geblieben: eine fremde Antwort wird MISSTRAUISCH gelesen.
// Jedes Feld wird auf Typ und Länge geprüft, Links nur http/https (sonst stünde ein
// javascript:-Link in der Attention Queue), `severity` nur aus der bekannten Menge, `id` und
// `module` werden erzwungen. Freitext (`problem`, `impact`, `owner`) kommt aus fremden Apps und
// wird in der Oberfläche als Text gerendert, nie als HTML.
//
// Aufrufer-Kontext: `X-Console-Actor` und `X-Console-Groups` reisen mit, damit jede App ihre
// eigenen Sichtbarkeitsregeln anwenden kann (Sicherheitsbericht 3.2). Das gemeinsame Secret
// allein ist kein Ausweis für eine feinere Rechtestufe innerhalb eines Moduls.
"use strict";

const { internalUrl } = require("./modules");

const TIMEOUT_MS = 3000;
const MAX_ITEMS = 25;
const SEVERITIES = ["critical", "warning", "info"];
const SUMMARY_KINDS = ["ticket", "device", "alarm", "backup", "license", "runbook", "contract", "change", "count"];

function text(value, max) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, " ").trim().slice(0, max);
  return s || null;
}

function httpUrl(value) {
  if (typeof value !== "string" || !value || value.length > 500) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function customerRef(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = text(raw.id, 64);
  const name = text(raw.name, 160);
  if (!id) return null;
  return { id, name: name || id };
}

// AttentionItem laut Vertrag 2.1. `module` wird erzwungen (ein Modul darf nicht für ein anderes
// sprechen), `id` bekommt den Modulpräfix, `severity` fällt auf "info" zurück.
function sanitizeAttentionItems(raw, slug) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const out = [];
  for (const item of raw.items.slice(0, MAX_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    const problem = text(item.problem, 300);
    if (!problem) continue;
    const rawId = text(item.id, 120) || String(out.length + 1);
    const id = rawId.startsWith(`${slug}:`) ? rawId : `${slug}:${rawId}`;
    const object = item.object && typeof item.object === "object" ? item.object : {};
    const action = item.action && typeof item.action === "object" ? item.action : {};
    const since = text(item.since, 40);
    out.push({
      id,
      severity: SEVERITIES.includes(item.severity) ? item.severity : "info",
      module: slug,
      customer: customerRef(item.customer),
      object: {
        type: text(object.type, 40) || "eintrag",
        label: text(object.label, 200) || problem,
        url: httpUrl(object.url),
      },
      problem,
      since: since && Number.isFinite(Date.parse(since)) ? new Date(Date.parse(since)).toISOString() : null,
      impact: text(item.impact, 200),
      owner: text(item.owner, 150),
      action: { label: text(action.label, 60) || "Öffnen", url: httpUrl(action.url) },
    });
  }
  return out;
}

// SearchResult laut Vertrag 2.1. Ohne brauchbare URL ist ein Treffer wertlos (die Palette
// navigiert nur) — solche Zeilen fallen weg.
function sanitizeSearchResults(raw, slug) {
  if (!raw || !Array.isArray(raw.results)) return [];
  const out = [];
  for (const r of raw.results.slice(0, MAX_ITEMS)) {
    if (!r || typeof r !== "object") continue;
    const label = text(r.label, 200);
    const url = httpUrl(r.url);
    if (!label || !url) continue;
    const score = Number(r.score);
    out.push({
      type: text(r.type, 40) || "eintrag",
      label,
      sub: text(r.sub, 200),
      url,
      customer: customerRef(r.customer),
      score: Number.isFinite(score) ? Math.max(0, Math.min(1000, score)) : 0,
      module: slug,
    });
  }
  return out;
}

// Summary-Items der Kundenakte, jetzt mit `kind` (UX-Konzept Abschnitt 4). Module, die noch das
// alte `{label, value, url}` liefern, bekommen `kind: "count"` — die Kachel rendert dann wie bisher.
function sanitizeSummaryItems(raw, { maxItems = 8 } = {}) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const out = [];
  for (const item of raw.items.slice(0, maxItems)) {
    if (!item || typeof item !== "object") continue;
    const label = text(item.label, 80);
    if (!label) continue;
    let value = item.value;
    if (typeof value === "number" && Number.isFinite(value)) {
      // Zahl bleibt Zahl — die Kachel setzt sie rechtsbündig mit Tabellenziffern.
    } else if (typeof value === "string") {
      value = value.replace(/\s+/g, " ").trim().slice(0, 80);
    } else if (value == null) {
      value = "—";
    } else {
      value = String(value).slice(0, 80);
    }
    const entry = { label, value, url: httpUrl(item.url) };
    if (SUMMARY_KINDS.includes(item.kind)) entry.kind = item.kind;
    if (SEVERITIES.includes(item.severity)) entry.severity = item.severity;
    if (item.meta && typeof item.meta === "object" && !Array.isArray(item.meta)) {
      const meta = {};
      for (const [k, v] of Object.entries(item.meta).slice(0, 6)) {
        if (typeof v === "number" && Number.isFinite(v)) meta[String(k).slice(0, 30)] = v;
        else {
          const s = text(v, 80);
          if (s) meta[String(k).slice(0, 30)] = s;
        }
      }
      if (Object.keys(meta).length) entry.meta = meta;
    }
    out.push(entry);
  }
  return out;
}

// Ein Aufruf an ein Modul. Liefert nie einen Fehler zurück, sondern immer ein Ergebnis mit
// `reason`: "timeout" (Zeitbudget), "unavailable" (404 — Endpunkt gibt es dort noch nicht),
// "error" (alles andere: 5xx, kaputtes JSON, Verbindung abgelehnt).
async function callModule(slug, pathname, { secret, actor = "", groups = [], timeoutMs = TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(internalUrl(slug, pathname), {
      headers: {
        "X-Internal-Auth": secret || "",
        "X-Origin-App": "customers",
        "X-Console-Actor": String(actor || "").slice(0, 150),
        "X-Console-Groups": (Array.isArray(groups) ? groups : []).join("|").slice(0, 500),
        accept: "application/json",
      },
      signal: controller.signal,
    });
    if (res.status === 404) return { ok: false, reason: "unavailable", status: 404 };
    if (!res.ok) return { ok: false, reason: "error", status: res.status };
    const data = await res.json();
    return { ok: true, data };
  } catch (err) {
    const aborted = controller.signal.aborted || (err && (err.name === "AbortError" || /abort/i.test(String(err.message || ""))));
    return { ok: false, reason: aborted ? "timeout" : "error" };
  } finally {
    clearTimeout(timer);
  }
}

// Fan-out an mehrere Module. `mods` sind bereits auf die Rechte des Nutzers gefiltert — was hier
// ankommt, darf angefragt werden. Nicht berechtigte Module tauchen weder in `results` noch in
// `degraded` auf (Sicherheitsbericht 3.8: „kein Zugriff" ist nicht „nicht erreichbar").
async function fanout(mods, { capability, pathname, cache, ttlMs, keyOf, secret, actor, groups, timeoutMs = TIMEOUT_MS, fetchImpl = fetch }) {
  const results = [];
  const degraded = [];

  await Promise.all(mods.map(async (mod) => {
    if (cache && cache.isMissing(mod.slug, capability)) {
      degraded.push({ module: mod.slug, reason: "unavailable" });
      return;
    }
    if (cache && cache.isOpen(mod.slug)) {
      degraded.push({ module: mod.slug, reason: "timeout" });
      return;
    }
    const key = keyOf ? keyOf(mod) : `${capability}:${mod.slug}`;
    const cached = cache ? cache.get(key) : undefined;
    if (cached !== undefined) {
      results.push({ slug: mod.slug, label: mod.label, data: cached });
      return;
    }
    const r = await callModule(mod.slug, typeof pathname === "function" ? pathname(mod) : pathname, { secret, actor, groups, timeoutMs, fetchImpl });
    if (!r.ok) {
      if (r.reason === "unavailable" && cache) cache.markMissing(mod.slug, capability);
      if (r.reason === "timeout" && cache) cache.noteTimeout(mod.slug);
      degraded.push({ module: mod.slug, reason: r.reason });
      return;
    }
    if (cache) {
      cache.noteSuccess(mod.slug);
      cache.set(key, r.data, ttlMs);
    }
    results.push({ slug: mod.slug, label: mod.label, data: r.data });
  }));

  // Stabile Reihenfolge, damit Antworten vergleichbar bleiben (Tests, Caching, Oberfläche).
  const order = new Map(mods.map((m, i) => [m.slug, i]));
  results.sort((a, b) => (order.get(a.slug) ?? 0) - (order.get(b.slug) ?? 0));
  degraded.sort((a, b) => (order.get(a.module) ?? 0) - (order.get(b.module) ?? 0));
  return { results, degraded };
}

module.exports = {
  fanout, callModule,
  sanitizeAttentionItems, sanitizeSearchResults, sanitizeSummaryItems,
  text, httpUrl, customerRef,
  TIMEOUT_MS, SEVERITIES, SUMMARY_KINDS, MAX_ITEMS,
};
