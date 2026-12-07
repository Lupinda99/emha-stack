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

const crypto = require("crypto");
const { internalUrl } = require("./modules");
const { serviceFetch } = require("@emha/stack-core/service-auth");

const TIMEOUT_MS = 3000;
const MAX_ITEMS = 25;
// Attention darf mehr liefern als eine Suchliste — gekappt wird erst NACH der Sortierung.
const MAX_ATTENTION_ITEMS = 50;
const MAX_ATTENTION_RAW = 500;
const SEVERITIES = ["critical", "warning", "info"];
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };
// `activity` (seit der Übersicht-Runde 2026-09-22): eine erfasste Tätigkeit aus tickets für
// „Letzte Tätigkeiten" in der Kundenakte — label = Beschreibung, value = Zeitart + Dauer,
// meta = { date, author, ticket }. Das Cockpit führt sie mit eigener Obergrenze (lib/cockpit.js).
const SUMMARY_KINDS = ["ticket", "device", "alarm", "backup", "license", "runbook", "contract", "change", "count", "activity"];
// Vertrag 2.3 (Heute-Runde 2026-09-26): welche Art von Fälligkeit ein Attention-Eintrag ist.
// Die Oberfläche übersetzt sie in ein Wort ("SLA", "Frist", "Alarm" …); unbekannte Werte fallen auf
// null (keine Angabe) statt eine fremde Zeichenkette als Etikett anzuzeigen.
const ATTENTION_KINDS = ["sla", "frist", "alarm", "runbook", "pruefung", "eingang", "abgleich"];
const MAX_ACTIONS = 2;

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

// Recht, das zum Sehen eines Eintrags nötig ist: ein Schlüssel des Rechte-Katalogs wie "rmm.view"
// (Nachbesserung Welle G). Das Modul nennt das Recht, der Kundenstamm erzwingt es beim Ausliefern je
// Nutzer (attention.js, server.js Cockpit). Ein Eintrag OHNE Angabe ist für jeden sichtbar, der das Modul
// sehen darf. Wer ein Recht verlangt, es aber unlesbar oder verkehrt schreibt, bekommt trotzdem ein Schloss
// ("?"), das nur Admins öffnen — nie ein offener Eintrag durch einen Tippfehler.
function permOf(value) {
  if (value == null || value === "") return null;
  return text(value, 64) || "?";
}

// Wert einer Kachel: eine Zahl bleibt Zahl — die Kachel setzt sie rechtsbündig mit Tabellenziffern —, Text wird
// bereinigt und auf 80 Zeichen gekürzt, ein fehlender Wert ist „—“.
function summaryValue(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") return raw.replace(/\s+/g, " ").trim().slice(0, 80);
  if (raw == null) return "—";
  return String(raw).slice(0, 80);
}

// Volle Fassung einer freien Kachel für Aufrufer mit einem Recht (Nachbesserung Welle J, doku „Geräte … davon n mit
// Problemen“): `{ perm, value, severity }`. `value`/`severity` der Kachel gelten für jeden, der das Modul sehen darf; wer `perm`
// hat, bekommt stattdessen diese Fassung (lib/cockpit.js withoutGatedItems). Ohne lesbares Recht gibt es keine zweite Fassung
// (null) – nie eine, die jemand ohne Recht zu sehen bekäme; ein unleserliches Recht wird zum Schloss "?", das nur Admins öffnen.
function withPermOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const perm = permOf(raw.perm);
  if (!perm) return null;
  const out = { perm, value: summaryValue(raw.value) };
  if (SEVERITIES.includes(raw.severity)) out.severity = raw.severity;
  return out;
}

// Reihenfolge der Attention Queue: erst die Schwere, dann das Alter (das Ältere zuerst gesehene
// oben). Wird an zwei Stellen gebraucht — je Modul beim Kappen und noch einmal über alle Module.
function bySeverityThenSince(a, b) {
  const s = (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3);
  if (s !== 0) return s;
  return (b.since ? Date.parse(b.since) : 0) - (a.since ? Date.parse(a.since) : 0);
}

// AttentionItem laut Vertrag 2.1. `module` wird erzwungen (ein Modul darf nicht für ein anderes
// sprechen), `id` bekommt den Modulpräfix, `severity` fällt auf "info" zurück.
//
// ERST SORTIEREN, DANN KAPPEN. Ein Modul baut seine Liste in Abfragereihenfolge: doku hängt bis
// zu 200 offline gemeldete Agenten vor die RMM-Alarme. Würde hier vorne abgeschnitten, fielen ab
// dem 26. Gerät sämtliche `critical`-Alarme aus der Queue — genau der stille Verlust, vor dem der
// Kopf von attention.js warnt (Review 1, Befund 3).
//
// `owner` ist der ANMELDENAME (oder null), `ownerName` der Anzeigename. Die Console filtert
// `mine=1` über `owner`, das Dashboard zeigt `ownerName || owner` (Vertrag 2.1, präzisiert in
// Korrekturrunde 1). Ein Modul, das nur einen Anzeigenamen kennt, lässt `owner` leer — dann
// taucht der Eintrag unter „Meine Arbeit" nicht auf, und das ist richtig so: geraten wird nicht.
function isoOrNull(value) {
  const s = text(value, 40);
  return s && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null;
}

// Vertrag 2.3: zusätzliche Aktionen eines Eintrags — reine Sprungziele (Deep-Links in die App,
// in der die fachliche Erledigung stattfindet, z. B. „Alarm quittieren"). Höchstens zwei, nur
// http(s), ohne Beschriftung oder Ziel fällt die Aktion weg. Die Console führt nie selbst etwas
// in einem Modul aus.
function sanitizeActions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const a of raw.slice(0, 10)) {
    if (!a || typeof a !== "object") continue;
    const label = text(a.label, 60);
    const url = httpUrl(a.url);
    if (!label || !url) continue;
    out.push({ label, url });
    if (out.length >= MAX_ACTIONS) break;
  }
  return out;
}

function sanitizeAttentionItems(raw, slug) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const out = [];
  for (const item of raw.items.slice(0, MAX_ATTENTION_RAW)) {
    if (!item || typeof item !== "object") continue;
    const problem = text(item.problem, 300);
    if (!problem) continue;
    const rawId = text(item.id, 120) || String(out.length + 1);
    const id = rawId.startsWith(`${slug}:`) ? rawId : `${slug}:${rawId}`;
    const object = item.object && typeof item.object === "object" ? item.object : {};
    const action = item.action && typeof item.action === "object" ? item.action : {};
    const since = text(item.since, 40);
    out.push({
      // Vertrag 2.3: `dueAt` (wann es reißt bzw. seit wann es fällig ist), `kind` und `actions`.
      // Alle drei sind optional; ein Modul, das sie (noch) nicht liefert, bleibt voll gültig.
      dueAt: isoOrNull(item.dueAt),
      kind: ATTENTION_KINDS.includes(item.kind) ? item.kind : null,
      actions: sanitizeActions(item.actions),
      ...(permOf(item.perm) ? { perm: permOf(item.perm) } : {}),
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
      ownerName: text(item.ownerName, 150),
      action: { label: text(action.label, 60) || "Öffnen", url: httpUrl(action.url) },
    });
  }
  out.sort(bySeverityThenSince);
  return out.slice(0, MAX_ATTENTION_ITEMS);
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
    const entry = { label, value: summaryValue(item.value), url: httpUrl(item.url) };
    if (SUMMARY_KINDS.includes(item.kind)) entry.kind = item.kind;
    if (SEVERITIES.includes(item.severity)) entry.severity = item.severity;
    const perm = permOf(item.perm);
    if (perm) entry.perm = perm;
    const withPerm = withPermOf(item.withPerm);
    if (withPerm) entry.withPerm = withPerm;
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

// Gruppenliste für den Header: ganze Gruppen, nie eine halbe. `.slice(0, 500)` auf der fertigen
// Zeichenkette hätte die letzte Gruppe mitten im Namen abgeschnitten (`tool-runbo`) — ein Modul,
// das die Liste auswertet, würde daraus eine falsche Rechteentscheidung ableiten.
function utf8Header(value) {
  return Buffer.from(String(value), "utf8").toString("latin1").replace(/[\r\n\0]/g, " ");
}

function groupHeader(groups, max = 500) {
  const out = [];
  let length = 0;
  for (const g of Array.isArray(groups) ? groups : []) {
    const s = String(g);
    const add = out.length ? s.length + 1 : s.length;
    if (length + add > max) break;
    out.push(s);
    length += add;
  }
  return out.join("|");
}

// Cache-Schlüssel-Anteil für den Aufrufer-Kontext. Er MUSS hinein, sobald `X-Console-Groups`
// mitgeschickt wird: ein Modul darf seine Antwort nach diesen Gruppen filtern (Vertrag 1.1), und
// dann wäre eine ungeteilte Zwischenablage die Antwort des ersten Anfragers für alle anderen.
// Sortiert, damit die Reihenfolge im Header den Schlüssel nicht sprengt; gehasht, damit ein
// Nutzer mit vielen Gruppen keine endlosen Schlüssel erzeugt.
// `circle`: Kundenkreis des Aufrufers (scope-filter.js circleKey, Rechte je Kunde). Leer = unbeschränkt,
// der Schlüssel bleibt dann byte-gleich zu früher; ein beschränkter Kreis teilt nie einen Eintrag mit
// einem anderen Kreis, auch nicht beim selben Benutzer vor und nach einer Änderung der Zuweisung.
function groupScope(groups, actor = "", circle = "") {
  const sorted = [...new Set((Array.isArray(groups) ? groups : []).map(String))].sort();
  // Seit 2026-09-29 auch der Nutzer: doku filtert Agent-Treffer nach seiner Rolle, nicht nur nach Gruppen.
  return crypto.createHash("sha256").update(sorted.join("|") + "|@" + String(actor || "") + (circle ? `|#${circle}` : "")).digest("hex").slice(0, 16);
}

// Ein Aufruf an ein Modul. Liefert nie einen Fehler zurück, sondern immer ein Ergebnis mit
// `reason`: "timeout" (Zeitbudget), "unavailable" (404 — Endpunkt gibt es dort noch nicht),
// "error" (alles andere: 5xx, kaputtes JSON, Verbindung abgelehnt).
// `slug` ist der Docker-Dienstname, `aud` der App-Name im Dienst-Token (Vorgabe: derselbe; bei
// sites heißt der Dienst sites-gateway). Header setzt serviceFetch (lib/service-auth.js).
async function callModule(slug, pathname, { actor = "", groups = [], uid = "", timeoutMs = TIMEOUT_MS, fetchImpl = fetch, aud = slug } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch(aud, internalUrl(slug, pathname), {
      fetch: fetchImpl,
      iss: "customers",
      headers: {
        // Header-Werte sind Byte-Folgen: fetch wirft bei Zeichen über U+00FF (etwa „ł" im
        // Benutzernamen) und das Modul fiele für diesen Nutzer als „nicht erreichbar" aus. Deshalb
        // UTF-8-Bytes als Latin-1 verpacken — genau das dekodieren die Apps mit headerUtf8().
        "X-Console-Actor": utf8Header(String(actor || "").slice(0, 150)),
        "X-Console-Groups": utf8Header(groupHeader(groups)),
        // Authentik-Uid des Aufrufers (Kundenkreis, Review N2): ohne sie wertet settings eine Benutzerzeile
        // mit gespeicherter Uid als „beschränkt, leer“. Nur gesetzt, wenn bekannt.
        ...(uid ? { "X-Console-Uid": utf8Header(String(uid).slice(0, 128)) } : {}),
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

// Schreibender Aufruf an ein Modul (Ereignis-Rückgrat: Zustellung an Abonnenten, „Erneut
// zustellen"). Dieselben Kopfzeilen wie callModule, aber ohne Nutzerkontext — hier spricht der
// Kundenstamm selbst, kein Mensch. Wirft nie; Rückgabe wie callModule. Header (Dienst-Token, im
// Übergang das alte Geheimnis) setzt serviceFetch (lib/service-auth.js); `aud` wie bei callModule.
async function postModule(slug, pathname, body, { timeoutMs = TIMEOUT_MS, fetchImpl = fetch, aud = slug } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch(aud, internalUrl(slug, pathname), {
      fetch: fetchImpl,
      iss: "customers",
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body || {}),
      signal: controller.signal,
    });
    if (res.status === 404) return { ok: false, reason: "unavailable", status: 404 };
    if (!res.ok) return { ok: false, reason: "error", status: res.status };
    let data = null;
    try { data = await res.json(); } catch { data = null; }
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
async function fanout(mods, { capability, pathname, cache, ttlMs, keyOf, actor, groups, uid = "", circle = "", timeoutMs = TIMEOUT_MS, fetchImpl = fetch }) {
  const results = [];
  const degraded = [];
  // Der Aufrufer-Kontext steckt im Schlüssel, weil er auch im Aufruf steckt (siehe groupScope).
  const scope = groupScope(groups, actor, circle);

  await Promise.all(mods.map(async (mod) => {
    if (cache && cache.isMissing(mod.slug, capability)) {
      degraded.push({ module: mod.slug, reason: "unavailable" });
      return;
    }
    if (cache && cache.isOpen(mod.slug)) {
      degraded.push({ module: mod.slug, reason: "timeout" });
      return;
    }
    const key = `${keyOf ? keyOf(mod) : `${capability}:${mod.slug}`}#${scope}`;
    const cached = cache ? cache.get(key) : undefined;
    if (cached !== undefined) {
      results.push({ slug: mod.slug, label: mod.label, data: cached });
      return;
    }
    // `mod.containerName` überschreibt den Docker-Dienstnamen, wenn er vom Slug abweicht (siehe
    // "sites" in modules.js -- es gibt keinen Dienst, der so heißt).
    const r = await callModule(mod.containerName || mod.slug, typeof pathname === "function" ? pathname(mod) : pathname, { actor, groups, uid, timeoutMs, fetchImpl, aud: mod.slug });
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
  fanout, callModule, postModule, groupScope, bySeverityThenSince,
  sanitizeAttentionItems, sanitizeSearchResults, sanitizeSummaryItems, sanitizeActions,
  text, httpUrl, customerRef, permOf,
  TIMEOUT_MS, SEVERITIES, SEVERITY_ORDER, SUMMARY_KINDS, ATTENTION_KINDS, MAX_ITEMS, MAX_ATTENTION_ITEMS,
};
