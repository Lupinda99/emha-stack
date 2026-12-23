// customer-list.js — Sortierung und Filter der doku-Kundenliste (Design-Runde 2, Paket d2-doku).
//
// Eigene Datei aus demselben Grund wie deep-link.js: reine Logik ohne DOM, damit
// customer-list.test.js sie unverändert in `node --test` laden kann. Der Browser bekommt sie über
// `window.dokuCustomerList`, app.js zeichnet damit die Tabelle.
//
// Eine Zeile ist { id, name, number, active, risk, score }:
//   risk  = Eintrag aus /api/customer-risks (oder undefined, solange er nachlädt),
//   score = Doku-Reifegrad 0–100 aus /api/customer-completeness (oder undefined).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuCustomerList = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const collator = new Intl.Collator("de", { sensitivity: "base", numeric: true });
  const byName = (a, b) => collator.compare(a.name || "", b.name || "");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : -1);

  // Dringlichkeit: erst Kunden mit offenen Alarmen oder nicht erreichbaren Agenten, darin mehr
  // Alarme vor weniger, dann mehr offline vor weniger; danach anstehende Abläufe; sonst nach Name.
  // Kunden, deren Befund noch nicht geladen ist, stehen hinter allen mit Befund — sie springen
  // nach oben, sobald die Zahlen da sind.
  function urgencyCompare(a, b) {
    const ra = a.risk, rb = b.risk;
    const hot = (r) => (r && (r.openAlerts > 0 || r.agentsOffline > 0) ? 0 : r ? 1 : 2);
    return (
      hot(ra) - hot(rb) ||
      num(rb && rb.openAlerts) - num(ra && ra.openAlerts) ||
      num(rb && rb.agentsOffline) - num(ra && ra.agentsOffline) ||
      num(rb && rb.expiring) - num(ra && ra.expiring) ||
      byName(a, b)
    );
  }

  // Spalten, nach denen sortiert werden kann. Zahlen zeigen beim ersten Klick das Größte oben
  // (dort steht die Arbeit), Texte das Alphabet.
  const FIELDS = {
    urgency: { label: "Dringlichkeit", firstDir: "asc", cmp: urgencyCompare },
    name: { label: "Kunde", firstDir: "asc", cmp: byName },
    number: { label: "Kundennr.", firstDir: "asc", cmp: (a, b) => collator.compare(a.number || "￿", b.number || "￿") },
    score: { label: "Doku-Stand", firstDir: "asc", cmp: (a, b) => num(a.score) - num(b.score) },
    devices: {
      label: "Geräte offline",
      firstDir: "desc",
      cmp: (a, b) => num(a.risk && a.risk.agentsOffline) - num(b.risk && b.risk.agentsOffline) || num(a.risk && a.risk.agentsTotal) - num(b.risk && b.risk.agentsTotal) || num(a.risk && a.risk.devicesTotal) - num(b.risk && b.risk.devicesTotal),
    },
    alerts: { label: "Offene Alarme", firstDir: "desc", cmp: (a, b) => num(a.risk && a.risk.openAlerts) - num(b.risk && b.risk.openAlerts) },
    changed: {
      label: "Letzte Änderung",
      firstDir: "desc",
      cmp: (a, b) => collator.compare((a.risk && a.risk.lastActivityAt) || "", (b.risk && b.risk.lastActivityAt) || ""),
    },
  };

  // Sortiert eine Kopie. Gleichstand entscheidet immer der Name, damit die Reihenfolge stabil
  // bleibt, wenn Zahlen nachladen.
  function sortCustomers(rows, field, dir) {
    const f = FIELDS[field] || FIELDS.urgency;
    const sign = dir === "desc" ? -1 : 1;
    return rows.slice().sort((a, b) => sign * f.cmp(a, b) || byName(a, b));
  }

  // Lokaler Filter über Name und Kundennummer (die Volltextsuche über die ganze Dokumentation
  // läuft daneben über /api/search).
  function filterCustomers(rows, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => `${r.name || ""} ${r.number || ""}`.toLowerCase().includes(q));
  }

  return { FIELDS, urgencyCompare, sortCustomers, filterCustomers };
});
