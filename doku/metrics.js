// Basismetriken im Prometheus-Textformat (Masterplan Kap. 158). Rein im Speicher, ohne
// Bibliothek: ein Dutzend Zähler brauchen kein prom-client, und jede zusätzliche Abhängigkeit im
// Sicherheitsrand dieses Dienstes will begründet sein.
//
// Was hier zählt, ist absichtlich klein: Anfragen nach Statusklasse, Dauer, Heartbeats, Inventar-
// Fehler. Warteschlangentiefe und Pool-Auslastung werden beim Abruf frisch ermittelt (Gauges).
const counters = {
  http_requests_total: new Map(), // key: "2xx" | "3xx" | "4xx" | "5xx"
  http_request_duration_ms_sum: 0,
  http_request_duration_ms_count: 0,
  agent_heartbeats_total: 0,
  agent_inventory_total: 0,
  agent_inventory_failures_total: 0,
  agent_command_results_total: new Map(), // key: success | failed | warning
  audit_denied_total: 0,
  // Abgewiesene Agent-Anfragen (Tiefe-Runde P0-1), key: "<endpunkt>_<status>", z. B. "inventory_429".
  agent_rejected_total: new Map(),
  // Tiefen-Audit A8, P1-7: vorgelegte, aber unbekannte Agent-Credentials (nach einem Restore die
  // ausgesperrten Agenten; sonst Rateversuche).
  agent_auth_unknown_total: 0,
  // Tiefen-Audit A8, P0-5: abgewiesene Registrierungen, key: token | source | pending (Grenze der
  // wartenden Agenten je Profil) — ein Rollout, der an 429 hängt, soll hier auffallen.
  agent_enroll_rejected_total: new Map(),
};

function observeRequest(status, ms) {
  const cls = `${Math.floor(status / 100)}xx`;
  counters.http_requests_total.set(cls, (counters.http_requests_total.get(cls) || 0) + 1);
  counters.http_request_duration_ms_sum += ms;
  counters.http_request_duration_ms_count += 1;
}
function inc(name, label) {
  const c = counters[name];
  if (c instanceof Map) c.set(label, (c.get(label) || 0) + 1);
  else if (typeof c === "number") counters[name] += 1;
}

// gauges: { commands_queued, commands_oldest_queued_seconds, db_pool_total, db_pool_idle, db_pool_waiting }
function render(gauges) {
  const lines = [];
  const help = (n, t, h) => lines.push(`# HELP ${n} ${h}`, `# TYPE ${n} ${t}`);
  help("http_requests_total", "counter", "HTTP-Anfragen nach Statusklasse");
  for (const [k, v] of counters.http_requests_total) lines.push(`http_requests_total{class="${k}"} ${v}`);
  help("http_request_duration_ms", "summary", "Dauer der Anfragen in Millisekunden");
  lines.push(`http_request_duration_ms_sum ${counters.http_request_duration_ms_sum}`);
  lines.push(`http_request_duration_ms_count ${counters.http_request_duration_ms_count}`);
  help("agent_heartbeats_total", "counter", "Angenommene Heartbeats");
  lines.push(`agent_heartbeats_total ${counters.agent_heartbeats_total}`);
  help("agent_inventory_total", "counter", "Angenommene Inventare");
  lines.push(`agent_inventory_total ${counters.agent_inventory_total}`);
  help("agent_inventory_failures_total", "counter", "Abgewiesene Inventare");
  lines.push(`agent_inventory_failures_total ${counters.agent_inventory_failures_total}`);
  help("agent_command_results_total", "counter", "Gemeldete Befehlsergebnisse");
  for (const [k, v] of counters.agent_command_results_total) lines.push(`agent_command_results_total{status="${k}"} ${v}`);
  help("audit_denied_total", "counter", "Abgelehnte Aktionen");
  lines.push(`audit_denied_total ${counters.audit_denied_total}`);
  help("agent_rejected_total", "counter", "Abgewiesene Agent-Anfragen (zu gross oder zu haeufig)");
  for (const [k, v] of counters.agent_rejected_total) lines.push(`agent_rejected_total{reason="${k}"} ${v}`);
  help("agent_auth_unknown_total", "counter", "Abgewiesene unbekannte Agent-Credentials");
  lines.push(`agent_auth_unknown_total ${counters.agent_auth_unknown_total}`);
  help("agent_enroll_rejected_total", "counter", "Abgewiesene Agent-Registrierungen (Ratengrenze je Token/Quelle, wartende Freigaben)");
  for (const [k, v] of counters.agent_enroll_rejected_total) lines.push(`agent_enroll_rejected_total{reason="${k}"} ${v}`);
  for (const [k, v] of Object.entries(gauges || {})) {
    help(k, "gauge", k.replace(/_/g, " "));
    lines.push(`${k} ${Number.isFinite(v) ? v : 0}`);
  }
  return lines.join("\n") + "\n";
}

module.exports = { observeRequest, inc, render, _counters: counters };
