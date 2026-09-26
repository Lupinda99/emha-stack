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
"use strict";

const { fanout, sanitizeAttentionItems, bySeverityThenSince } = require("./fanout");
const { allowedWithCapability, moduleUrl } = require("./modules");

const TTL_MS = 30000;
const MAX_TOTAL = 200;

const FINDING_PROBLEM = {
  "dubletten-verdacht": "Zwei Kunden sehen fast gleich aus",
  "sync-fehler": "Abgleich einer App meldet einen Fehler",
  "merge-nicht-nachgezogen": "Zusammenführung ist in einer App nicht angekommen",
  unadoptiert: "Kunden einer App sind dem Kundenstamm nicht zugeordnet",
  waise: "Kundendatensatz ohne Gegenstück im Kundenstamm",
};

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

async function attention(db, { groups = [], actor = "", customer = null, mine = false, includeMine = false, username = "", secret, fetchImpl, cache, timeoutMs, env = process.env } = {}) {
  const mods = allowedWithCapability("attention", groups);
  const { results, degraded } = await fanout(mods, {
    capability: "attention",
    pathname: "/api/internal/attention",
    cache, ttlMs: TTL_MS, keyOf: (m) => `attention:${m.slug}`,
    secret, actor, groups, timeoutMs, fetchImpl,
  });

  let items = [];
  for (const r of results) items = items.concat(sanitizeAttentionItems(r.data, r.slug));
  items = items.concat(ownItems(db, { env }));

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
  };
  if (mineItems) result.mine = mineItems.slice(0, MAX_TOTAL);
  return result;
}

module.exports = { attention, ownItems, TTL_MS, FINDING_PROBLEM };
