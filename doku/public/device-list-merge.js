// device-list-merge.js — eine Geräteliste je Kunde (Task 3, Navigations-Umbau Welle 1,
// 2026-09-28): führt Doku-Geräte (general_devices) und RMM-Agenten zu EINER Zeile je Gerät
// zusammen. Ein Agent ohne verknüpftes Doku-Gerät fällt nicht weg (Review Focus 3), sondern
// erscheint als eigene Zeile mit `deviceId: null` — „nur Agent", bis jemand ihn verknüpft.
//
// Rein, ohne DOM — getestet in doku/device-list-merge.test.js.
(function (root) {
  const PROBLEM_STATES = new Set(["offline", "warn", "pending"]);
  // Fix-Runde 1 (I4): mehrere Agenten an einem Gerät (z. B. ein gesperrter alter, ein aktiver
  // neuer) ergeben deterministisch den BESTEN Zustand, unabhängig von der Reihenfolge im
  // übergebenen Array — nicht mehr "wer zuletzt kommt gewinnt".
  const STATE_PRIORITY = { online: 4, warn: 3, pending: 2, offline: 1, none: 0 };
  const statePriority = (s) => (Object.prototype.hasOwnProperty.call(STATE_PRIORITY, s) ? STATE_PRIORITY[s] : 0);

  function mergeDeviceRows(devices, agents) {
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
      };
      rows.push(row);
      byDeviceId.set(d.id, row);
    }
    for (const a of agents || []) {
      const linked = a.general_device_id != null ? byDeviceId.get(a.general_device_id) : null;
      const state = a.state || "none";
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

  const api = { mergeDeviceRows, filterRows, PROBLEM_STATES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuDeviceListMerge = api;
})(typeof window !== "undefined" ? window : globalThis);
