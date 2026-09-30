// rmm-health-map.js — Katalog der „Gerätegesundheit" (Ninja-Umbau Welle 2, Paket C, 2026-09-30).
//
// EINE Liste für Browser und Server (lib/rmm-health.js): welche Zeilen die Karte „Gerätegesundheit" im
// RMM-Dashboard (#/rmm) und im Kunden-Überblick zeigt, wie sie heißen, in welcher Gruppe sie stehen und
// wohin ihre Zahl führt. Jede Zahl ist ein Link — auf die passend gefilterte Geräteliste (?filter=<Schlüssel>
// in Kunde › Geräte und RMM › Geräte), auf die Alarme (?schwere=…) oder, wo es keine Geräteliste gibt
// (Agent ohne Gerät, Inventar), auf die Kundenliste mit demselben Filter.
//
// Ohne DOM und ohne Abhängigkeiten, geprüft in doku/rmm-health-map.test.js (window.dokuRmmHealth im
// Browser, module.exports in Node).
(function (root) {
  "use strict";

  // Gruppen wie im Mockup: Fehlerhaft · Erfordert Aufmerksamkeit · Routine · Bestand. Das Zeichen steht
  // im Markup (Status nie nur per Farbe); st = Zustandsklasse für die Farbe.
  const GROUPS = [
    { key: "crit", title: "Fehlerhaft", glyph: "✕", st: "st-crit" },
    { key: "warn", title: "Erfordert Aufmerksamkeit", glyph: "!", st: "st-warn" },
    { key: "routine", title: "Routine", glyph: "↻", st: "" },
    { key: "stock", title: "Bestand", glyph: "·", st: "" },
  ];

  // kind: device = gefilterte Geräteliste · alerts = Alarme (schwere) · agents = Agenten (Freigaben und
  // Lebenszyklus) · customers = Kundenliste mit Filter (Agenten, die die globale Geräteliste nicht kennt: ohne Gerät,
  // Quarantäne, Inventar) · config = Seite der Konfiguration.
  // source: welche Überwachung die Zeile braucht (ohne sie steht die Zeile nicht da: keine überwachte
  // Sicherung, kein ausgewertetes Gerät). scope: nur "global" oder überall.
  // Reihenfolge = Anzeige.
  const ROWS = [
    { key: "server-offline", group: "crit", kind: "device", label: "Server offline" },
    { key: "alarme-kritisch", group: "crit", kind: "alerts", label: "Kritische Alarme und Fehler", severity: "critical,error" },
    { key: "backup", group: "crit", kind: "device", source: "backup", label: "Datensicherung fehlgeschlagen oder überfällig" },
    { key: "av-fehlt", group: "crit", kind: "device", source: "av", label: "Ohne wirksamen Virenschutz" },
    { key: "av-bedrohung", group: "crit", kind: "device", source: "av", label: "Virenschutz: aktive Bedrohungen" },
    { key: "wu-fehler", group: "crit", kind: "device", label: "Fehlgeschlagene Windows-Updates" },
    { key: "alarme-warnung", group: "warn", kind: "alerts", label: "Warnungen", severity: "warning" },
    { key: "alarme-hinweis", group: "warn", kind: "alerts", label: "Hinweise", severity: "info" },
    { key: "offline", group: "warn", kind: "device", label: "Offline länger als 30 Minuten" },
    { key: "freigabe", group: "warn", kind: "agents", label: "Warten auf Freigabe" },
    { key: "quarantaene", group: "warn", kind: "customers", label: "In Quarantäne" },
    { key: "ohne-geraet", group: "warn", kind: "customers", label: "Agent ohne Gerät" },
    { key: "inventar", group: "warn", kind: "customers", label: "Inventar wartet auf Prüfung" },
    { key: "av-veraltet", group: "warn", kind: "device", source: "av", label: "Virenschutz-Signaturen veraltet" },
    { key: "backup-warnung", group: "warn", kind: "device", source: "backup", label: "Datensicherung mit Warnung" },
    { key: "sw-fehler", group: "warn", kind: "device", source: "sw", label: "Fehlgeschlagene Software-Updates" },
    { key: "wartung", group: "warn", kind: "device", label: "Im Wartungsmodus" },
    // Die Zahl ist Gerät × Update: die Liste dazu ist Patching (status=open = ausstehend + fehlgeschlagen + abgelehnt, dieselbe
    // Zahl wie hier); die Geräteliste mit ?filter=updates gibt es zusätzlich (Filterschlüssel, Zeile „Updates offen").
    { key: "updates", group: "routine", kind: "device", label: "Ausstehende Windows-Updates", unit: "updates", link: "patching?status=open" },
    { key: "sw-updates", group: "routine", kind: "device", source: "sw", label: "Ausstehende Software-Updates", unit: "swUpdates" },
    { key: "neustart", group: "routine", kind: "device", label: "Neustart ausstehend" },
    { key: "checks", group: "stock", kind: "config", scope: "global", label: "Checks aktiv" },
    { key: "gruppen", group: "stock", kind: "config", scope: "global", label: "Gerätegruppen" },
    { key: "agenten", group: "stock", kind: "device", label: "Agenten gesamt", filter: "agent" },
    { key: "online", group: "stock", kind: "device", label: "Geräte online" },
  ];

  // Zustandsstufen der Betriebszustands-Leiste (Geräte mit Agent). ?filter=<key> in beiden Tabellen; die
  // globale Tabelle kennt dieselben Stufen zusätzlich als ?zustand= (server: ok|warning|critical|offline).
  const STATES = [
    { key: "gesund", state: "ok", label: "Gesund", glyph: "✓", st: "st-ok" },
    { key: "aufmerksamkeit", state: "warning", label: "Aufmerksamkeit", glyph: "!", st: "st-warn" },
    { key: "kritisch", state: "critical", label: "Kritisch", glyph: "✕", st: "st-crit" },
    { key: "offline", state: "offline", label: "Offline", glyph: "○", st: "st-off" },
  ];
  const STATE_BY_KEY = Object.fromEntries(STATES.map((s) => [s.key, s]));

  // Schlüssel, die ?filter= in einer Gerätetabelle versteht (die Segmente „agent", „ohne", „probleme" der
  // Kundentabelle kommen aus device-table-ui.js). Agenten- und Kundenzeilen (freigabe, quarantaene,
  // ohne-geraet) gelten nur in der Kundentabelle: die globale Liste kennt keine Agenten ohne Gerät.
  const DEVICE_FILTERS = [
    ...STATES.map((s) => s.key),
    ...ROWS.filter((r) => r.kind === "device" && !r.filter).map((r) => r.key),
    "freigabe", "quarantaene", "ohne-geraet",
  ].filter((k, i, all) => all.indexOf(k) === i);

  const LABELS = {
    ...Object.fromEntries(STATES.map((s) => [s.key, s.label])),
    ...Object.fromEntries(ROWS.map((r) => [r.key, r.label])),
  };

  const isDeviceFilter = (key) => DEVICE_FILTERS.includes(String(key || ""));
  const filterLabel = (key) => LABELS[key] || "";

  // Schlüssel, die die Kundenliste (#/rmm/kunden?filter=) versteht: Kunden, bei denen die Zahl über 0 liegt.
  const CUSTOMER_FILTERS = ROWS.filter((r) => r.kind === "customers").map((r) => r.key);

  // Zeilen für einen Bereich („global" = RMM gesamt, „customer" = ein Kunde).
  function rowsFor(scope, available = {}) {
    const isGlobal = scope !== "customer";
    return ROWS.filter((r) => (isGlobal || r.scope !== "global") && (!r.source || available[r.source] !== false));
  }

  // Ziel einer Zahl. ctx: { customerId, can(perm), customerCount (Kunden mit dieser Zahl), firstCustomerId }.
  // Immer eine Adresse — keine Zahl ohne Ziel.
  function hrefFor(scope, key, ctx = {}) {
    const row = ROWS.find((r) => r.key === key);
    const can = typeof ctx.can === "function" ? ctx.can : () => true;
    const cid = ctx.customerId;
    const base = scope === "customer" && cid ? `#/kunden/${cid}` : "";
    const list = (query) => `${base ? `${base}/geraete` : "#/rmm/geraete"}${query ? `?${query}` : ""}`;
    const state = STATE_BY_KEY[key];
    if (state) return scope === "customer" ? list(`filter=${key}`) : `#/rmm/geraete?zustand=${state.state}`;
    if (!row) return scope === "customer" && cid ? `#/kunden/${cid}` : "#/rmm";
    switch (row.kind) {
      case "alerts": return `${base ? `${base}/alarme` : "#/rmm/alarme"}?schwere=${row.severity}`;
      case "agents":
        // Freigabe und Quarantäne entscheidet man in der Agentenliste des RMM; beim Kunden steht sie in der Tabelle.
        return scope === "customer" ? list(`filter=${key}`) : "#/rmm/agenten";
      case "customers": {
        // Inventar prüft man in Kunde › Geräte (Hinweisleiste über der Tabelle); Agenten ohne Gerät und in Quarantäne stehen
        // dort als Zeilen (?filter=). Mehrere Kunden: die Kundenliste mit demselben Filter, ein Kunde: dessen Geräte.
        const kept = key === "ohne-geraet" || key === "quarantaene" ? `filter=${key}` : "";
        if (scope === "customer") return list(kept);
        return ctx.customerCount === 1 && ctx.firstCustomerId
          ? `#/kunden/${ctx.firstCustomerId}/geraete${kept ? `?${kept}` : ""}`
          : `#/rmm/kunden?filter=${key}`;
      }
      case "config":
        if (key === "checks") return can("rmm.checks.edit") ? "#/rmm/checks" : "#/rmm/konfiguration";
        return can("rmm.checks.edit") ? "#/rmm/gruppen" : "#/rmm/konfiguration";
      default:
        if (row.link) return `${scope === "customer" && cid ? base : "#/rmm"}/${row.link}`;
        if (row.filter) return list(`filter=${row.filter}`);
        return list(`filter=${key}`);
    }
  }

  // Zusatz hinter der Beschriftung einer Zeile: die Einheit, wo die Zahl nicht die Zeilen der Liste zählt — Gerät × Update,
  // Agenten (einer ohne Gerät fehlt in der Geräteliste), Zeilen, die auf eine Kundenliste führen. ctx: { n (angezeigte Zahl),
  // devices (Geräte in der Liste), agents ({ service, unlinked }), customerCount }. Leer, wenn nichts zu erklären ist.
  function noteFor(scope, key, ctx = {}) {
    const row = ROWS.find((r) => r.key === key);
    const n = Number(ctx.n) || 0;
    if (!row) return "";
    if (key === "agenten") {
      const a = ctx.agents || {};
      // Die globale Geräteliste kennt einen Agenten ohne Gerät nicht (sie zeigt eine Zeile weniger); beim Kunden steht er als Zeile da.
      const loose = a.unlinked ? `${a.unlinked} ohne Gerät${scope === "customer" ? "" : " (nicht in der Geräteliste)"}` : "";
      return [a.service ? `${a.service} als Dienst` : "", loose].filter(Boolean).join(", ");
    }
    if (row.unit) {
      const d = Number(ctx.devices) || 0;
      return n > 0 ? `auf ${d} ${d === 1 ? "Gerät" : "Geräten"}` : "";
    }
    if (row.kind === "customers" && n > 0) {
      if (scope === "customer") return key === "inventar" ? "Hinweisleiste über der Geräteliste" : "";
      const c = Number(ctx.customerCount) || 0;
      return c > 0 ? `bei ${c} ${c === 1 ? "Kunde" : "Kunden"}` : "";
    }
    return "";
  }

  const api = { GROUPS, ROWS, STATES, DEVICE_FILTERS, CUSTOMER_FILTERS, rowsFor, hrefFor, noteFor, isDeviceFilter, filterLabel };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRmmHealth = api;
})(typeof window !== "undefined" ? window : globalThis);
