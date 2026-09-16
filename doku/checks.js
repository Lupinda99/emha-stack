// Checks und Fehlerschwellen (Masterplan Kap. 66, 68). Rein: nimmt einen Schnappschuss eines
// Geräts (letzte Messwerte + Agent) und ein Check-Objekt, gibt ein Urteil zurück. Was daraus wird
// (Zähler, Alert), entscheidet der Auswertungsjob in server.js anhand von nextState().
const CHECK_TYPES = {
  disk_free_percent:     { label: "Freier Platz auf Laufwerk unter …%", params: { drive: "string", lessThan: "number" } },
  cpu_percent:           { label: "CPU-Auslastung über …%",            params: { greaterThan: "number" } },
  mem_percent:           { label: "Arbeitsspeicher über …%",            params: { greaterThan: "number" } },
  agent_offline_minutes: { label: "Agent länger als … Minuten offline", params: { greaterThan: "number" } },
  pending_reboot:        { label: "Neustart ausstehend",                params: {} },
  defender_off:          { label: "Defender deaktiviert",               params: {} },
  firewall_off:          { label: "Firewall deaktiviert",               params: {} },
};
const SEVERITIES = ["info", "warning", "error", "critical"];

function diskFree(metrics, drive) {
  const list = Array.isArray(metrics?.disks) ? metrics.disks : [];
  const d = list.find((x) => String(x.drive || "").toUpperCase() === String(drive || "C:").toUpperCase());
  return d && Number(d.totalGb) > 0 ? Math.round((Number(d.freeGb) / Number(d.totalGb)) * 100) : null;
}

// Rückgabe { failed, value }. Unbekanntes ist NICHT kaputt: ohne Messwert kein Fehlschlag —
// sonst würde jedes frisch angelegte Gerät sofort alarmieren.
function evaluateCheck(check, { metrics, agent, now }) {
  const p = check.params || {};
  switch (check.type) {
    case "disk_free_percent": {
      const v = diskFree(metrics, p.drive);
      return v === null ? { failed: false, value: "" } : { failed: v < Number(p.lessThan), value: `${v} %` };
    }
    case "cpu_percent": {
      const v = metrics?.cpu_percent;
      return v == null ? { failed: false, value: "" } : { failed: Number(v) > Number(p.greaterThan), value: `${Math.round(v)} %` };
    }
    case "mem_percent": {
      const v = metrics?.mem_percent;
      return v == null ? { failed: false, value: "" } : { failed: Number(v) > Number(p.greaterThan), value: `${Math.round(v)} %` };
    }
    case "agent_offline_minutes": {
      const stamp = agent?.service_mode ? agent.last_heartbeat_at || agent.last_seen_at : agent?.last_seen_at;
      if (!stamp || agent.status !== "active") return { failed: false, value: "" };
      const min = (now - new Date(stamp)) / 60000;
      return { failed: min > Number(p.greaterThan), value: `${Math.round(min)} min` };
    }
    case "pending_reboot":
      return { failed: metrics?.pending_reboot === true, value: metrics?.pending_reboot === true ? "ja" : "nein" };
    case "defender_off":
      return { failed: metrics?.defender_ok === false, value: metrics?.defender_ok === false ? "aus" : "an" };
    case "firewall_off":
      return { failed: metrics?.firewall_ok === false, value: metrics?.firewall_ok === false ? "aus" : "an" };
    default:
      return { failed: false, value: "" };
  }
}

// Kap. 68: ein Alert erst nach threshold Fehlschlägen in Folge; Auflösung sobald ein Lauf
// wieder gut ist — aber nur, wenn vorher wirklich ein Alert entstanden war.
function nextState(prevFailures, failed, threshold) {
  const t = Math.max(1, Number(threshold) || 1);
  if (!failed) return { failures: 0, openAlert: false, resolveAlert: prevFailures >= t };
  const failures = prevFailures + 1;
  return { failures, openAlert: failures === t, resolveAlert: false };
}

// Prüft ein Check-Objekt aus dem Request (Typ, Parameter, Schwere). Fehlertext oder null.
function validateCheck(check) {
  const def = CHECK_TYPES[check?.type];
  if (!def) return "Unbekannter Check-Typ.";
  if (!String(check.name || "").trim()) return "Name fehlt.";
  if (!SEVERITIES.includes(check.severity)) return "Ungültige Schwere.";
  const p = check.params && typeof check.params === "object" ? check.params : {};
  for (const [name, kind] of Object.entries(def.params)) {
    if (kind === "number" && !Number.isFinite(Number(p[name]))) return `Parameter ${name} muss eine Zahl sein.`;
    if (kind === "string" && typeof p[name] !== "string") return `Parameter ${name} fehlt.`;
  }
  const th = Number(check.failure_threshold);
  if (!Number.isInteger(th) || th < 1 || th > 100) return "Fehlerschwelle muss zwischen 1 und 100 liegen.";
  return null;
}

module.exports = { CHECK_TYPES, SEVERITIES, evaluateCheck, nextState, validateCheck, diskFree };
