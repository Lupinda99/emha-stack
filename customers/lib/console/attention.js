// Attention Queue: was gerade Aufmerksamkeit braucht, quer über alle Module, die der Nutzer
// sehen darf. Fan-out an `GET /api/internal/attention`, dazu die eigenen Befunde des
// Kundenstamms (offene Abgleich-Befunde).
//
// Drei Zustände werden bewusst auseinandergehalten (Sicherheitsbericht 3.8):
//   - Befund          → Eintrag in `items`
//   - nicht erreichbar → Zeile in `degraded` (das Modul wurde gefragt und hat nicht geantwortet)
//   - kein Zugriff     → taucht NIRGENDS auf; das Modul wird gar nicht erst gefragt
// Ein stilles Weglassen der zweiten Gruppe wäre ein Sicherheitsproblem in der anderen Richtung:
// ein kritischer Alarm verschwände, weil eine Anfrage scheiterte, und niemand merkte es.
//
// Feinere Rechte INNERHALB eines Moduls (Nachbesserung Welle G): ein Modul kann einen Eintrag mit `perm`
// kennzeichnen — dem Schlüssel des Rechts, das zum Sehen nötig ist (doku: "rmm.view" für alles aus dem RMM).
// Der Fan-out-Zwischenspeicher hält die Antwort des Moduls je Aufrufer UND Gruppen (groupScope), die Prüfung
// geschieht aber nicht im Zwischenspeicher, sondern JEDES MAL beim Ausliefern: Admins sehen alles, alle anderen
// nur Einträge ohne `perm` oder mit einem Recht, das ihre Rollen enthalten. Ohne Rechteauskunft gilt die
// leere Menge (fail-closed, wie die Timeline). `perm` selbst verlässt den Kundenstamm nicht.
"use strict";

const { fanout, sanitizeAttentionItems, bySeverityThenSince } = require("./fanout");
const { allowedWithCapability, moduleUrl } = require("./modules");
const serviceAuth = require("@emha/stack-core/service-auth");
const { appName } = require("@emha/stack-core/app-names");
const { circleKey, filterByCustomerRef } = require("./scope-filter");

const TTL_MS = 30000;
const MAX_TOTAL = 200;

const FINDING_PROBLEM = {
  "dubletten-verdacht": "Zwei Kunden sehen fast gleich aus",
  "sync-fehler": "Abgleich einer App meldet einen Fehler",
  "merge-nicht-nachgezogen": "Zusammenführung ist in einer App nicht angekommen",
  unadoptiert: "Kunden einer App sind dem Kundenstamm nicht zugeordnet",
  waise: "Kundendatensatz ohne Gegenstück im Kundenstamm",
};

// Rechte, die Einträge dieser Queue sperren können. Die Antwort nennt davon die, die der Aufrufer NICHT hat
// (`restricted`), damit die Oberfläche nichts anbietet, was sie ihm nicht zeigen darf — im Dashboard die
// Kennzahlen „Offene Alarme“ und „Geräte offline“, sonst stünde dort ein ehrlich gemeintes „0 · Nichts offen“.
const GATED_PERMS = ["rmm.view"];

// Rechtemenge, die für den Aufrufer gilt: null = alles (Admin), sonst die übergebene Menge; fehlt sie, die leere.
function permissionSet(groups, perms) {
  if (Array.isArray(groups) && groups.includes("admins")) return null;
  return perms instanceof Set ? perms : new Set();
}

// Nur die Einträge, die der Aufrufer sehen darf, ohne das Feld `perm`.
function visibleItems(items, have) {
  const out = [];
  for (const item of items) {
    if (!item.perm) {
      out.push(item);
      continue;
    }
    if (have && !have.has(item.perm)) continue;
    const { perm, ...rest } = item;
    out.push(rest);
  }
  return out;
}

// Die eigenen Befunde des Kundenstamms: offene Einträge aus `reconcile_findings`. Sie stehen im
// selben Schema wie die Einträge der Module, damit die Oberfläche nur ein Format kennt.
function ownItems(db, { env = process.env, limit = 25 } = {}) {
  let rows;
  try {
    rows = db
      .prepare(`SELECT f.*, c.name AS customer_name FROM reconcile_findings f
                 LEFT JOIN customers c ON c.id = f.customer_id
                 WHERE f.resolved_at IS NULL AND f.ignored_at IS NULL ORDER BY f.last_seen DESC LIMIT ?`)
      .all(limit);
  } catch {
    return []; // Tabelle noch nicht migriert — kein Grund, die Queue zu kippen.
  }
  const base = moduleUrl("customers", env);
  return rows.map((row) => ({
    id: `customers:finding-${row.id}`,
    severity: "warning",
    module: "customers",
    customer: row.customer_id ? { id: row.customer_id, name: row.customer_name || row.customer_id } : null,
    object: { type: "abgleich", label: row.subject_label || row.kind, url: `${base}/#/abgleich` },
    problem: FINDING_PROBLEM[row.kind] || "Abgleich-Befund offen",
    since: new Date(row.first_seen).toISOString(),
    impact: row.app ? `Betrifft ${row.app}` : null,
    owner: null,
    ownerName: null,
    action: { label: "Abgleich öffnen", url: `${base}/#/abgleich` },
    // Vertrag 2.3: ein Abgleich-Befund hat keine Frist — er steht in der Queue, nicht in „Heute".
    dueAt: null,
    kind: "abgleich",
    actions: [],
  }));
}

// DSGVO-Anonymisierung im Service Desk offen (Nahtstellen R3, S2-Audit Bug 4): lib/ticket-scrub-
// queue.js hält Aufträge, die tickets noch nicht bestätigt hat — ohne Dienst-Schlüssel (etwa
// Bestandsinstallation ohne den neuen .env-Eintrag) für immer und bisher ohne jeden Hinweis. Fällig
// einen Tag nach dem ältesten Auftrag, damit es dann in „Heute" steht. Nur Anzahl und Alter, keine
// Kennungen.
const SCRUB_DUE_MS = 24 * 60 * 60 * 1000;
function scrubItems(db, { env = process.env } = {}) {
  let row;
  try {
    row = db.prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM pending_ticket_scrubs").get();
  } catch {
    return [];
  }
  if (!row || !row.n) return [];
  const noSecret = !serviceAuth.canCall("tickets", env);
  const days = Math.floor((Date.now() - row.oldest) / SCRUB_DUE_MS);
  const base = moduleUrl("customers", env);
  return [{
    id: "customers:ticket-scrub",
    severity: noSecret || days >= 1 ? "error" : "warning",
    module: "customers",
    customer: null,
    object: { type: "datenschutz", label: `${row.n} Kontakt${row.n === 1 ? "" : "e"}`, url: `${base}/#/abgleich` },
    problem: `Anonymisierung im ${appName("tickets")} offen`,
    since: new Date(row.oldest).toISOString(),
    impact: noSecret
      ? `Der Dienst-Schlüssel (SERVICE_KEY_CUSTOMERS) fehlt — die DSGVO-Löschung erreicht ${appName("tickets")} nicht.`
      : `Seit ${days < 1 ? "heute" : `${days} Tag${days === 1 ? "" : "en"}`} nicht bestätigt — ${appName("tickets")} nicht erreichbar? Der tägliche Lauf versucht es erneut.`,
    owner: null,
    ownerName: null,
    action: { label: "Abgleich öffnen", url: `${base}/#/abgleich` },
    dueAt: new Date(row.oldest + SCRUB_DUE_MS).toISOString(),
    kind: "frist",
    actions: [],
  }];
}

// Ereignis-Rückgrat (2026-10-01): tote Ereignisse je Erzeuger (gemeldeter Outbox-Zustand,
// producers.js) und je Abonnent (dispatch.js) — „Ereignisse nicht zugestellt: n". Nur für admins:
// das ist Betrieb, keine Facharbeit. Die Kennung trägt den Tag, damit ein quittierter Eintrag am
// nächsten Tag wieder erscheint, solange die Toten liegen bleiben.
function eventItems(db, { groups = [], env = process.env, now = Date.now() } = {}) {
  if (!groups.includes("admins")) return [];
  const day = new Date(now).toISOString().slice(0, 10);
  const url = `${moduleUrl("settings", env)}/#/protokoll`;
  const item = (key, label, n, since, lastError) => ({
    id: `customers:events-dead:${key}:${day}`,
    severity: "warning",
    module: "customers",
    customer: null,
    object: { type: "abgleich", label, url },
    problem: `Ereignisse nicht zugestellt: ${n}`,
    since: new Date(since || now).toISOString(),
    impact: lastError ? `Letzter Fehler: ${String(lastError).slice(0, 160)}` : null,
    owner: null,
    ownerName: null,
    action: { label: "Ereignisse ansehen", url },
    dueAt: null,
    kind: "abgleich",
    actions: [],
  });
  const out = [];
  try {
    for (const p of db.prepare("SELECT * FROM event_producers WHERE dead > 0 ORDER BY app").all()) {
      out.push(item(p.app, `Erzeuger ${p.app}`, p.dead, p.dead_since || p.last_dead_at, p.last_error));
    }
    const subs = db.prepare(
      `SELECT s.consumer_app, COUNT(*) AS n, MIN(d.dead_at) AS since, MAX(d.last_error) AS last_error
         FROM event_deliveries d JOIN event_subscriptions s ON s.id = d.subscription_id
        WHERE d.dead_at IS NOT NULL GROUP BY s.consumer_app ORDER BY s.consumer_app`
    ).all();
    for (const s of subs) out.push(item(`zu-${s.consumer_app}`, `Zustellung an ${s.consumer_app}`, s.n, s.since, s.last_error));
  } catch {
    return []; // Migration 15 noch nicht gelaufen
  }
  return out;
}

// `scope`: Kundenkreis des Aufrufers (req.scope, Rechte je Kunde). Beschränkte sehen nur Einträge ihrer Kunden;
// Einträge ohne Kunde (Betriebsmeldungen, Abgleich-Zähler) sind für sie unsichtbar. Fehlt `scope`: ungefiltert (Tests).
async function attention(db, { groups = [], actor = "", uid = "", customer = null, mine = false, includeMine = false, username = "", perms, scope, fetchImpl, cache, timeoutMs, env = process.env } = {}) {
  const mods = allowedWithCapability("attention", groups);
  const { results, degraded } = await fanout(mods, {
    capability: "attention",
    pathname: "/api/internal/attention",
    cache, ttlMs: TTL_MS, keyOf: (m) => `attention:${m.slug}`,
    actor, groups, uid, circle: circleKey(scope), timeoutMs, fetchImpl,
  });

  let items = [];
  for (const r of results) items = items.concat(sanitizeAttentionItems(r.data, r.slug));
  items = items.concat(ownItems(db, { env }), scrubItems(db, { env }), eventItems(db, { groups, env }));
  // Schutznetz Kundenkreis: zweiter Filter über das Gesamtergebnis (ein Modul filtert vielleicht noch nicht).
  items = filterByCustomerRef(items, scope);

  // Rechte je Aufrufer, VOR allem anderen: Kundenfilter, „meine Arbeit“, die Kappung und die Zählung
  // „ohne Befund“ sehen nur noch, was der Aufrufer sehen darf.
  const have = permissionSet(groups, perms);
  items = visibleItems(items, have);

  if (customer) items = items.filter((i) => i.customer && i.customer.id === customer);

  // `includeMine` liefert "alles" UND "meine Arbeit" aus demselben Fan-out zurück (ein
  // Netzwerk-Roundtrip statt zwei), fuer Aufrufer wie das Dashboard, die beide Sichten auf einen
  // Blick brauchen. `mine` bleibt fuer Rueckwaertskompatibilitaet erhalten (filtert `items` selbst).
  let mineItems = null;
  if (includeMine && username) {
    mineItems = items.filter((i) => i.owner && i.owner === username);
    mineItems.sort(bySeverityThenSince);
  }

  // `owner` ist der Anmeldename, `ownerName` nur die Anzeige. Verglichen wird ausschließlich der
  // Anmeldename — ein Modul, das nur „Anna Schmidt" kennt, taucht unter „Meine Arbeit" nicht auf.
  if (mine && username) items = items.filter((i) => i.owner && i.owner === username);

  items.sort(bySeverityThenSince);

  // „Ohne Befund" wird NACH dem Filtern gezählt, sonst stünde über einer leeren Kundenansicht
  // „2 Systeme ohne Befund", obwohl sieben Module gefragt wurden (Review 1, Befund 14).
  const loud = new Set(items.map((i) => i.module));
  const asked = results.length + 1; // die gefragten Module plus der Kundenstamm selbst
  const quiet = Math.max(0, asked - loud.size);

  const result = {
    items: items.slice(0, MAX_TOTAL),
    degraded,
    healthy: { modules: quiet, summary: quiet === 1 ? "1 System ohne Befund" : `${quiet} Systeme ohne Befund` },
    generatedAt: new Date().toISOString(),
    restricted: have ? GATED_PERMS.filter((key) => !have.has(key)) : [],
  };
  if (mineItems) result.mine = mineItems.slice(0, MAX_TOTAL);
  return result;
}

module.exports = { attention, ownItems, scrubItems, eventItems, permissionSet, visibleItems, TTL_MS, FINDING_PROBLEM, GATED_PERMS };
