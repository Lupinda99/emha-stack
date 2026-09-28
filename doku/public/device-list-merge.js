// device-list-merge.js — eine Geräteliste je Kunde (Task 3, Navigations-Umbau Welle 1,
// 2026-09-28): führt Doku-Geräte (general_devices) und RMM-Agenten zu EINER Zeile je Gerät
// zusammen. Ein Agent ohne verknüpftes Doku-Gerät fällt nicht weg (Review Focus 3), sondern
// erscheint als eigene Zeile mit `deviceId: null` — „nur Agent", bis jemand ihn verknüpft.
//
// Rein, ohne DOM — getestet in doku/device-list-merge.test.js.
(function (root) {
  const PROBLEM_STATES = new Set(["offline", "warn", "pending"]);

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
      if (linked) {
        linked.agentState = a.state || "none";
        linked.agentId = a.id;
      } else {
        // Agent ohne (mehr) verknüpftes Doku-Gerät: eigene Zeile, "nur Agent" — nicht gar nicht
        // anzeigen (Review Focus 3).
        rows.push({
          key: `a${a.id}`,
          name: a.hostname || a.name || `Agent ${a.id}`,
          type: a.type || "",
          location: a.location || "",
          agentState: a.state || "none",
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
