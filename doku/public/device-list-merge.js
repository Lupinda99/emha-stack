// device-list-merge.js — eine Geräteliste je Kunde (Task 3, Navigations-Umbau Welle 1,
// 2026-09-28): führt Doku-Geräte (general_devices) und RMM-Agenten zu EINER Zeile je Gerät
// zusammen. Ein Agent ohne verknüpftes Doku-Gerät fällt nicht weg (Review Focus 3), sondern
// erscheint als eigene Zeile mit `deviceId: null` — „nur Agent", bis jemand ihn verknüpft.
//
// Abschluss-Fixrunde (F1): dazu Schrankgeräte ohne Doku-Datensatz (devices, Schlüssel r<id>) als
// eigene Zeile „nur Schrank" — jede Maschine genau einmal. Ein Schrankgerät, das mit einem geladenen
// Doku-Gerät verknüpft ist (linkedDeviceId), erscheint nicht zusätzlich.
//
// Rein, ohne DOM — getestet in doku/device-list-merge.test.js.
(function (root) {
  const PROBLEM_STATES = new Set(["offline", "warn", "pending"]);
  // Fix-Runde 1 (I4): mehrere Agenten an einem Gerät (z. B. ein gesperrter alter, ein aktiver
  // neuer) ergeben deterministisch den BESTEN Zustand, unabhängig von der Reihenfolge im
  // übergebenen Array — nicht mehr "wer zuletzt kommt gewinnt".
  const STATE_PRIORITY = { online: 4, warn: 3, pending: 2, offline: 1, none: 0 };
  const statePriority = (s) => (Object.prototype.hasOwnProperty.call(STATE_PRIORITY, s) ? STATE_PRIORITY[s] : 0);

  function mergeDeviceRows(devices, agents, racks) {
    const byDeviceId = new Map();
    const rows = [];
    for (const d of devices || []) {
      const row = {
        key: `d${d.id}`,
        name: d.name,
        type: d.type || d.geraetetyp || "",
        location: d.location || "",
        agentState: "none",
        agentId: null,
        deviceId: d.id,
        tags: Array.isArray(d.tags) ? d.tags : [],
      };
      rows.push(row);
      byDeviceId.set(d.id, row);
    }
    for (const a of agents || []) {
      const linked = a.general_device_id != null ? byDeviceId.get(a.general_device_id) : null;
      const state = a.state || "none";
      // Re-Review I4 (Abschluss-Fixrunde): ein gesperrter/abgemeldeter Agent macht ein Gerät nicht
      // zu einem „Offline-Gerät mit Agent“ — er zählt am Gerät gar nicht.
      if (linked && a.retired) continue;
      if (linked) {
        // Erster Agent gewinnt automatisch (kein bisheriger), sonst nur bei einem ECHT besseren
        // Zustand — ein gesperrter/deinstallierter Zweitagent darf einen aktiven nicht verdrängen.
        if (linked.agentId == null || statePriority(state) > statePriority(linked.agentState)) {
          linked.agentState = state;
          linked.agentId = a.id;
        }
      } else if (!a.retired) {
        // Agent ohne (mehr) verknüpftes Doku-Gerät: eigene Zeile, "nur Agent" — nicht gar nicht
        // anzeigen (Review Focus 3). Gesperrte/deinstallierte Agenten OHNE Gerät bleiben aber
        // draußen (I4): sie würden sonst für immer als tote "Probleme"-Zeile stehen bleiben.
        rows.push({
          key: `a${a.id}`,
          name: a.hostname || a.name || `Agent ${a.id}`,
          type: a.type || "",
          location: a.location || "",
          agentState: state,
          agentId: a.id,
          deviceId: null,
        });
      }
    }
    for (const r of racks || []) {
      if (r.linkedDeviceId != null && byDeviceId.has(Number(r.linkedDeviceId))) continue;
      rows.push({
        key: `r${r.id}`,
        name: r.name,
        type: r.type || r.kind || "",
        location: r.location || "",
        agentState: "none",
        agentId: null,
        deviceId: null,
        rackDeviceId: r.id,
      });
    }
    rows.sort((x, y) => String(x.name || "").localeCompare(String(y.name || ""), "de"));
    return rows;
  }

  function filterRows(rows, filter) {
    switch (filter) {
      case "agent":
        return rows.filter((r) => r.agentId != null);
      case "ohne":
        return rows.filter((r) => r.agentId == null);
      case "probleme":
        return rows.filter((r) => PROBLEM_STATES.has(r.agentState));
      default:
        return rows;
    }
  }

  // F3: Typ-Filter der Kunden-Geräteliste (leer = alle), Groß-/Kleinschreibung egal.
  function filterByType(rows, type) {
    const t = String(type || "").trim().toLowerCase();
    return t ? rows.filter((r) => String(r.type || "").trim().toLowerCase() === t) : rows;
  }
  function typesOf(rows) {
    const seen = new Map();   // gleich geschrieben bis auf Groß/klein = ein Eintrag
    for (const r of rows) {
      const t = String(r.type || "").trim();
      if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, "de"));
  }

  // Abschluss-Fixrunde 2: Tag-Filter (wie die Chips der früheren Geräte-Tabelle).
  function filterByTag(rows, tag) {
    const t = String(tag || "").trim().toLowerCase();
    return t ? rows.filter((r) => (r.tags || []).some((x) => String(x).toLowerCase() === t)) : rows;
  }

  // Abschluss-Fixrunde 3 (I2): Agenten ohne Gerät und Schrankgeräte filtert der Suchbegriff immer,
  // unabhängig davon, ob die Doku-Geräte schon serverseitig gefiltert sind.
  function searchUnlinked(agents, racks, term) {
    const t = String(term || "").trim().toLowerCase();
    const hit = (vals) => !t || vals.some((v) => String(v || "").toLowerCase().includes(t));
    return {
      agents: (agents || []).filter((a) => a.general_device_id != null || hit([a.hostname])),
      racks: (racks || []).filter((r) => hit([r.name, r.kind, r.location])),
    };
  }

  const api = { mergeDeviceRows, filterRows, filterByType, filterByTag, typesOf, searchUnlinked, PROBLEM_STATES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuDeviceListMerge = api;
})(typeof window !== "undefined" ? window : globalThis);
