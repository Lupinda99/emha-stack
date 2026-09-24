// Checks und Fehlerschwellen (Masterplan Kap. 66, 68). Rein: nimmt einen Schnappschuss eines
// Geräts (letzte Messwerte + Agent) und ein Check-Objekt, gibt ein Urteil zurück. Was daraus wird
// (Zähler, Alert), entscheidet der Auswertungsjob in server.js anhand von nextState().
const crypto = require("crypto");

// Parameterarten: "string"/"number" Pflicht, "string?"/"number?" optional. example: Vorbelegung
// in der Oberfläche.
const CHECK_TYPES = {
  disk_free_percent:     { label: "Freier Platz auf Laufwerk unter …%", params: { drive: "string", lessThan: "number" } },
  cpu_percent:           { label: "CPU-Auslastung über …%",            params: { greaterThan: "number" } },
  mem_percent:           { label: "Arbeitsspeicher über …%",            params: { greaterThan: "number" } },
  agent_offline_minutes: { label: "Agent länger als … Minuten offline", params: { greaterThan: "number" } },
  pending_reboot:        { label: "Neustart ausstehend",                params: {} },
  defender_off:          { label: "Defender deaktiviert",               params: {} },
  firewall_off:          { label: "Firewall deaktiviert",               params: {} },
  // Agent-Ausbau 2026-09-23 (Kap. 66): Zustand, den der Agent auf Anforderung meldet
  // (Heartbeat "watch" → Messwerte "watch"), und Skripte als Check.
  service_running:       { label: "Dienst läuft",                       params: { service: "string" } },
  process_running:       { label: "Prozess läuft",                      params: { process: "string" } },
  script_check:          { label: "Prüfskript (Exitcode 0 = in Ordnung)", params: { versionId: "number", intervalMinutes: "number" } },
  // Seit Agent 2.6: Proben, die der Agent alle 5 Minuten ausführt (probe: true), und Zustände aus
  // dem Messwertpaket (Festplatten, Hyper-V).
  eventlog_match:        { label: "Ereignisanzeige: mindestens … passende Einträge in … Minuten", probe: true,
                           params: { log: "string", minCount: "number", minutes: "number", source: "string?", eventId: "number?", level: "string?" },
                           example: { log: "System", source: "Microsoft-Windows-Kernel-Power", eventId: 41, level: "", minCount: 1, minutes: 15 } },
  ping_host:             { label: "Ping vom Gerät aus (Host nicht erreichbar oder zu langsam)", probe: true,
                           params: { host: "string", maxMs: "number?" }, example: { host: "192.168.1.1", maxMs: 200 } },
  tcp_port:              { label: "TCP-Port vom Gerät aus nicht erreichbar", probe: true,
                           params: { host: "string", port: "number" }, example: { host: "srv-dc01", port: 445 } },
  http_check:            { label: "Webseite/HTTP vom Gerät aus", probe: true,
                           params: { url: "string", expectStatus: "number?", contains: "string?" }, example: { url: "https://intranet.firma.local/", expectStatus: 200, contains: "" } },
  cert_expiry:           { label: "Zertifikat läuft in weniger als … Tagen ab", probe: true,
                           params: { host: "string", port: "number?", days: "number" }, example: { host: "mail.firma.de", port: 443, days: 21 } },
  disk_health:           { label: "Festplattenzustand (SMART/Speicher-Subsystem) nicht in Ordnung", params: {}, example: {} },
  hyperv_vm:             { label: "Hyper-V-VM läuft nicht („*“ = alle mit automatischem Start)", params: { vm: "string" }, example: { vm: "*" } },
  // SNMP-Geräte (snmp: true): gelten für die eingerichteten SNMP-Ziele, nicht für Agenten-Geräte.
  snmp_unreachable:      { label: "SNMP-Gerät antwortet nicht", snmp: true, params: {}, example: {} },
  printer_supply_low:    { label: "Drucker: Verbrauchsmaterial unter …%", snmp: true, params: { lessThan: "number" }, example: { lessThan: 10 } },
  ups_on_battery:        { label: "USV läuft auf Batterie", snmp: true, params: {}, example: {} },
  ups_charge_low:        { label: "USV: Ladung unter …%", snmp: true, params: { lessThan: "number" }, example: { lessThan: 50 } },
  snmp_interface_down:   { label: "Switch-Port ist aus (Verwaltung an, Verbindung aus)", snmp: true, params: { interface: "string" }, example: { interface: "GigabitEthernet1/0/1" } },
};
const SNMP_TYPES = Object.keys(CHECK_TYPES).filter((t) => CHECK_TYPES[t].snmp);

// Urteil über den letzten SNMP-Stand eines Ziels (rmm_snmp_status). status: {ok, error, collected_at, data}.
// Veraltet (über 20 min kein Ergebnis) zählt als "antwortet nicht" — nur für snmp_unreachable; die
// übrigen urteilen dann gar nicht.
function evaluateSnmp(check, status, now = new Date()) {
  const p = check.params || {};
  const stale = !status || now - new Date(status.collected_at) > 20 * 60000;
  if (check.type === "snmp_unreachable") {
    if (!status) return { failed: false, value: "" };
    if (stale) return { failed: true, value: "kein Ergebnis seit über 20 Minuten (Poller aus?)" };
    return status.ok ? { failed: false, value: "antwortet" } : { failed: true, value: status.error || "keine Antwort" };
  }
  if (stale || !status.ok) return { failed: false, value: "" };
  const d = status.data || {};
  switch (check.type) {
    case "printer_supply_low": {
      const low = (d.supplies || []).filter((s) => typeof s.percent === "number" && s.percent < Number(p.lessThan));
      return low.length ? { failed: true, value: low.map((s) => `${s.name}: ${s.percent} %`).join("; ").slice(0, 300) } : { failed: false, value: "ausreichend" };
    }
    case "ups_on_battery":
      if (!d.ups) return { failed: false, value: "" };
      return d.ups.onBattery ? { failed: true, value: `auf Batterie${d.ups.minutesLeft != null ? `, noch ca. ${d.ups.minutesLeft} min` : ""}` } : { failed: false, value: "Netzbetrieb" };
    case "ups_charge_low":
      if (!d.ups || typeof d.ups.chargePercent !== "number") return { failed: false, value: "" };
      return { failed: d.ups.chargePercent < Number(p.lessThan) || d.ups.batteryLow === true, value: `${d.ups.chargePercent} %${d.ups.batteryLow ? ", Batterie schwach" : ""}` };
    case "snmp_interface_down": {
      const i = (d.interfaces || []).find((x) => String(x.name).toLowerCase() === String(p.interface).toLowerCase());
      if (!i) return { failed: false, value: "Port nicht gefunden" };
      return { failed: i.adminUp && !i.operUp, value: i.operUp ? "verbunden" : i.adminUp ? "keine Verbindung" : "abgeschaltet" };
    }
    default:
      return { failed: false, value: "" };
  }
}
const PROBE_TYPES = Object.keys(CHECK_TYPES).filter((t) => CHECK_TYPES[t].probe);

// Schlüssel einer Probe: gleiche Frage (Typ + Messparameter) = gleicher Schlüssel, auch über
// mehrere Checks und Kunden hinweg. Schwellen (minCount, maxMs, days, expectStatus) gehören NICHT
// dazu — die wertet der Server aus, der Agent misst nur.
const PROBE_FIELDS = {
  eventlog_match: ["log", "source", "eventId", "level", "minutes"],
  ping_host: ["host"], tcp_port: ["host", "port"], http_check: ["url", "contains"], cert_expiry: ["host", "port"],
};
function probeParams(check) {
  const p = check.params || {};
  const out = {};
  for (const f of PROBE_FIELDS[check.type] || []) if (p[f] !== undefined && p[f] !== null && p[f] !== "") out[f] = p[f];
  if (check.type === "cert_expiry" && !out.port) out.port = 443;
  return out;
}
function probeKey(check) {
  const p = probeParams(check);
  const canon = JSON.stringify([check.type, Object.keys(p).sort().map((k) => [k, p[k]])]);
  return crypto.createHash("sha256").update(canon).digest("hex").slice(0, 16);
}
const SEVERITIES = ["info", "warning", "error", "critical"];

function diskFree(metrics, drive) {
  const list = Array.isArray(metrics?.disks) ? metrics.disks : [];
  const d = list.find((x) => String(x.drive || "").toUpperCase() === String(drive || "C:").toUpperCase());
  return d && Number(d.totalGb) > 0 ? Math.round((Number(d.freeGb) / Number(d.totalGb)) * 100) : null;
}

// Rückgabe { failed, value }. Unbekanntes ist NICHT kaputt: ohne Messwert kein Fehlschlag —
// sonst würde jedes frisch angelegte Gerät sofort alarmieren.
function evaluateCheck(check, { metrics, agent, now, scriptResult }) {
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
    case "service_running": {
      const state = metrics?.watch?.services?.[p.service];
      // Nicht gemeldet oder auf diesem Rechner gar nicht vorhanden: kein Fehlschlag. Ein
      // kundenweiter Check "Veeam läuft" soll nicht auf jedem Arbeitsplatz ohne Veeam alarmieren.
      if (state === undefined || state === null) return { failed: false, value: "" };
      if (state === "Missing") return { failed: false, value: "nicht vorhanden" };
      return { failed: state !== "Running", value: state === "Running" ? "läuft" : state };
    }
    case "process_running": {
      const running = metrics?.watch?.processes?.[p.process];
      if (typeof running !== "boolean") return { failed: false, value: "" };
      return { failed: !running, value: running ? "läuft" : "läuft nicht" };
    }
    case "script_check": {
      // Das Ergebnis des letzten fertigen Prüflaufs (rmm-monitor.js reicht es herein). Solange
      // keiner fertig ist, gibt es kein Urteil — und damit keinen Zählerschritt.
      const r = scriptResult;
      if (!r) return { failed: false, value: "", pending: true };
      const firstLine = String(r.output || "").split(/\r?\n/).find((l) => l.trim()) || "";
      // "warning" (Exitcode 1, Skriptbibliothekskonvention) löst KEINEN Fehler-Alarm aus — nur ein
      // echter Fehlschlag (Exitcode ≥ 2, vom Agenten als "failed" gemeldet) zählt gegen die
      // Fehlerschwelle. Der Exitcode bleibt trotzdem im Wert sichtbar, damit ein Techniker eine
      // Warnung nicht mit einem sauberen Lauf verwechselt.
      return { failed: r.status === "failed", value: `Exit ${r.exit_code ?? "–"}${firstLine ? `: ${firstLine.slice(0, 120)}` : ""}` };
    }
    case "eventlog_match": case "ping_host": case "tcp_port": case "http_check": case "cert_expiry":
      return evaluateProbe(check, metrics?.watch?.probes?.[probeKey(check)]);
    case "disk_health": {
      const disks = Array.isArray(metrics?.disk_health) ? metrics.disk_health : null;
      if (!disks || !disks.length) return { failed: false, value: "" };
      const bad = disks.filter((d) => d.health && d.health !== "Healthy");
      return bad.length
        ? { failed: true, value: bad.map((d) => `${d.name}: ${d.health}${d.operational ? ` (${d.operational})` : ""}`).join("; ").slice(0, 300) }
        : { failed: false, value: `${disks.length} in Ordnung` };
    }
    case "hyperv_vm": {
      const vms = Array.isArray(metrics?.vms) ? metrics.vms : null;
      if (!vms) return { failed: false, value: "" };
      const want = String(p.vm || "*");
      if (want === "*") {
        const down = vms.filter((v) => v.autoStart && v.state !== "Running");
        return down.length ? { failed: true, value: down.map((v) => `${v.name}: ${v.state}`).join("; ").slice(0, 300) } : { failed: false, value: `${vms.length} VMs` };
      }
      const vm = vms.find((v) => String(v.name).toLowerCase() === want.toLowerCase());
      if (!vm) return { failed: false, value: "nicht vorhanden" };
      return { failed: vm.state !== "Running", value: vm.state };
    }
    default:
      return { failed: false, value: "" };
  }
}

// Urteil über eine Messung des Agenten. Ohne Messung (Agent zu alt, Probe noch nicht gelaufen)
// kein Fehlschlag.
function evaluateProbe(check, r) {
  const p = check.params || {};
  if (!r || typeof r !== "object") return { failed: false, value: "" };
  switch (check.type) {
    case "eventlog_match": {
      if (r.error) return { failed: false, value: `Abfrage: ${r.error}` };
      const n = Number(r.n) || 0;
      return { failed: n >= Number(p.minCount || 1), value: `${n} in ${p.minutes || 15} min${n && r.last ? `: ${r.last}` : ""}`.slice(0, 300) };
    }
    case "ping_host":
      if (r.ok !== true) return { failed: true, value: r.error ? `nicht erreichbar (${r.error})` : "nicht erreichbar" };
      return p.maxMs && Number(r.ms) > Number(p.maxMs) ? { failed: true, value: `${r.ms} ms` } : { failed: false, value: `${r.ms} ms` };
    case "tcp_port":
      return r.ok === true ? { failed: false, value: `offen (${r.ms} ms)` } : { failed: true, value: `geschlossen${r.error ? ` (${r.error})` : ""}` };
    case "http_check": {
      if (r.error) return { failed: true, value: r.error };
      const expect = Number(p.expectStatus) || 0;
      const statusBad = expect ? r.status !== expect : !(r.status >= 200 && r.status < 400);
      if (statusBad) return { failed: true, value: `HTTP ${r.status}` };
      if (p.contains && r.ok === false) return { failed: true, value: `HTTP ${r.status}, Text fehlt` };
      return { failed: false, value: `HTTP ${r.status}, ${r.ms} ms` };
    }
    case "cert_expiry": {
      if (r.error || typeof r.daysLeft !== "number") return { failed: true, value: r.error || "kein Zertifikat" };
      const days = Math.floor(r.daysLeft);
      return { failed: r.daysLeft < Number(p.days), value: `${days} Tage${r.ok === false ? ", Kette ungültig" : ""}${r.last ? ` (${r.last})` : ""}` };
    }
    default:
      return { failed: false, value: "" };
  }
}

// Zahlparameter, die als Text kommen ("445"), als Zahl speichern — der Agent liest in den Proben
// nur JSON-Zahlen (Review 2026-09-24). Leeres bei optionalen Feldern fällt weg.
function normalizeParams(type, params) {
  const def = CHECK_TYPES[type];
  const p = params && typeof params === "object" ? { ...params } : {};
  if (!def) return p;
  for (const [name, kind] of Object.entries(def.params)) {
    const v = p[name];
    if (kind.endsWith("?") && (v === "" || v === null)) { delete p[name]; continue; }
    if (kind.startsWith("number") && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) p[name] = Number(v);
  }
  return p;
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
    const optional = kind.endsWith("?");
    const base = kind.replace("?", "");
    const v = p[name];
    if (optional && (v === undefined || v === null || v === "")) continue;
    if (base === "number" && !Number.isFinite(Number(v))) return `Parameter ${name} muss eine Zahl sein.`;
    if (base === "string" && typeof v !== "string") return `Parameter ${name} fehlt.`;
  }
  const host = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
  if (["ping_host", "tcp_port", "cert_expiry"].includes(check.type) && !host.test(p.host)) return "Ungültiger Host.";
  if (check.type === "tcp_port" && !(Number.isInteger(Number(p.port)) && p.port >= 1 && p.port <= 65535)) return "Port 1 bis 65535.";
  if (check.type === "cert_expiry") {
    if (p.port !== undefined && p.port !== "" && !(Number.isInteger(Number(p.port)) && p.port >= 1 && p.port <= 65535)) return "Port 1 bis 65535.";
    if (!(Number(p.days) >= 1 && Number(p.days) <= 365)) return "Tage: 1 bis 365.";
  }
  if (check.type === "ping_host" && p.maxMs !== undefined && p.maxMs !== "" && !(Number(p.maxMs) >= 1 && Number(p.maxMs) <= 10000)) return "maxMs: 1 bis 10000.";
  if (check.type === "http_check") {
    let u;
    try { u = new URL(p.url); } catch { return "Ungültige Adresse."; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return "Nur http/https.";
    if (p.contains && String(p.contains).length > 200) return "Suchtext zu lang.";
  }
  if (check.type === "eventlog_match") {
    if (!/^[A-Za-z0-9 _./\-]{1,120}$/.test(p.log)) return "Ungültiges Protokoll.";
    if (p.source && !/^[A-Za-z0-9 _.()\-]{1,120}$/.test(p.source)) return "Ungültige Quelle.";
    if (p.eventId !== undefined && p.eventId !== "" && !(Number.isInteger(Number(p.eventId)) && p.eventId >= 0 && p.eventId <= 65535)) return "Ereignis-ID 0 bis 65535.";
    if (p.level && !["critical", "error", "warning"].includes(p.level)) return "Stufe: critical, error, warning oder leer.";
    if (!(Number.isInteger(Number(p.minutes)) && p.minutes >= 5 && p.minutes <= 1440)) return "Minuten: 5 bis 1440.";
    if (!(Number.isInteger(Number(p.minCount)) && p.minCount >= 1 && p.minCount <= 1000)) return "Anzahl: 1 bis 1000.";
  }
  if (check.type === "hyperv_vm" && !/^[^\u0000-\u001f]{1,100}$/.test(p.vm)) return "VM-Name fehlt.";
  if (check.type === "snmp_interface_down" && !/^[^\u0000-\u001f]{1,120}$/.test(p.interface)) return "Portname fehlt.";
  if (["printer_supply_low", "ups_charge_low"].includes(check.type) && !(Number(p.lessThan) >= 1 && Number(p.lessThan) <= 100)) return "Prozent: 1 bis 100.";
  if (check.type === "service_running" && !/^[A-Za-z0-9_.\-]{1,80}$/.test(p.service)) return "Ungültiger Dienstname.";
  if (check.type === "process_running" && !/^[A-Za-z0-9_. \-]{1,100}$/.test(p.process)) return "Ungültiger Prozessname.";
  if (check.type === "script_check") {
    if (!Number.isInteger(Number(p.versionId)) || Number(p.versionId) < 1) return "Skriptversion fehlt.";
    const iv = Number(p.intervalMinutes);
    if (!Number.isInteger(iv) || iv < 5 || iv > 1440) return "Prüfintervall: 5 bis 1440 Minuten.";
  }
  const th = Number(check.failure_threshold);
  if (!Number.isInteger(th) || th < 1 || th > 100) return "Fehlerschwelle muss zwischen 1 und 100 liegen.";
  return null;
}

module.exports = { CHECK_TYPES, SEVERITIES, PROBE_TYPES, SNMP_TYPES, evaluateSnmp, normalizeParams, evaluateCheck, nextState, validateCheck, diskFree, probeKey, probeParams };
