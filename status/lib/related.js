"use strict";
// „Verknüpft" (Paket objektref, 2026-10-01): Monitore eines Kunden mit Zustand als Wort für
// GET /api/internal/related (Fan-out des Kundenstamms). Nur der Kunde ist hier ein Bezug —
// status ordnet Monitore Kunden zu, nicht Geräten (die Gerätezuordnung fragt doku selbst an).
// Gestörte zuerst, pausierte Monitore zählen nicht mit. Kunden im Papierkorb: nichts.

const { plural } = require("@emha/stack-core/object-ref");
const { monitorDisplayName } = require("./display-name");

const WORDS = { down: "gestört", flapping: "instabil", up: "erreichbar", unknown: "unbekannt" };
const TONES = { down: "danger", flapping: "warn", up: "ok" };
const ORDER = { down: 0, flapping: 1, unknown: 2, up: 3 };
const MAX_ITEMS = 5;

// `scope` (Pflicht): Kundenkreis des genannten Benutzers; ein fremder Kunde ist wie ein unbekannter (leer).
function relatedGroups(db, query, { baseUrl, scope } = {}) {
  if (!scope || typeof scope.has !== "function") throw new TypeError("status relatedGroups: Kundenkreis fehlt");
  const ref = query.ref;
  if (ref.app !== "customers" || ref.type !== "customer") return [];
  const customer = db.prepare("SELECT id, central_id FROM customers WHERE central_id = ? AND active = 1").get(ref.id);
  if (!customer || !scope.has(customer.id)) return [];
  const rows = db
    .prepare(
      `SELECT m.id, m.name, m.kind, COALESCE(s.state, 'unknown') AS state, s.last_change_at
         FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
        WHERE m.customer_id = ? AND m.active = 1`
    )
    .all(customer.id)
    .sort((a, b) => (ORDER[a.state] ?? 2) - (ORDER[b.state] ?? 2) || String(a.name).localeCompare(String(b.name), "de"));
  if (!rows.length) return [];
  const c = encodeURIComponent(customer.central_id);
  const down = rows.filter((r) => r.state === "down").length;
  return [{
    key: "monitors",
    title: "Monitore",
    count: rows.length,
    summary: `${plural(rows.length, "Monitor", "Monitore")}${down ? `, ${down} gestört` : ""}`,
    items: rows.slice(0, MAX_ITEMS).map((r) => ({
      ref: `emha:status:monitor:${r.id}`,
      title: monitorDisplayName(r.kind, r.name),
      url: `${baseUrl}/#/monitors?monitor=${r.id}&customer=${c}`,
      state: WORDS[r.state] || "unbekannt",
      tone: TONES[r.state] || null,
      when: r.last_change_at ? new Date(r.last_change_at).toISOString() : null,
    })),
    moreUrl: `${baseUrl}/#/monitors?customer=${c}`,
  }];
}

module.exports = { relatedGroups, WORDS };
