// Checks und Fehlerschwellen (Masterplan Kap. 66, 68). Rein: nimmt einen Schnappschuss eines
// Geräts (letzte Messwerte + Agent) und ein Check-Objekt, gibt ein Urteil zurück. Was daraus wird
// (Zähler, Alert), entscheidet der Auswertungsjob in rmm-monitor.js anhand von stepCheck().
const crypto = require("crypto");
const clockSkew = require("../lib/clock-skew");
const snmpOids = require("./snmp-oids");

// Parameterarten: "string"/"number" Pflicht, "string?"/"number?" optional. example: Vorbelegung
// in der Oberfläche.
const CHECK_TYPES = {
  // P1-6 (Tiefen-Audit A8, Szenario 3): drive "*" = alle festen Laufwerke, Urteil nach dem
  // schlechtesten; Grenze in Prozent und/oder in GB (10 % von 8 TB sind 800 GB — da ist Alarm unnötig).
  disk_free_percent:     { label: "Laufwerk: frei unter …% / … GB",      params: { drive: "string", lessThan: "number?", lessThanGb: "number?" },
                           example: { drive: "*", lessThan: 10, lessThanGb: "" } },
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
  // Agent 2.9 (Abgleich Nr. 15): Zertifikate im Speicher des Geräts (je Betreff das neueste) — nur lesend.
  local_cert_expiry:     { label: "Zertifikat im Gerätespeicher läuft in weniger als … Tagen ab (ab Agent 2.9)", probe: true, minAgent: "2.9.0",
                           params: { store: "string", days: "number", subjectContains: "string?" },
                           example: { store: "LocalMachine\\My", days: 21, subjectContains: "" } },
  // Agent 2.9 (Abgleich Nr. 17): Name über die DNS-Server des Geräts auflösen (z. B. „findet der PC den DC?“).
  dns_resolve:           { label: "DNS-Name vom Gerät aus nicht auflösbar (ab Agent 2.9)", probe: true, minAgent: "2.9.0",
                           params: { name: "string", recordType: "string?", expect: "string?" },
                           example: { name: "_ldap._tcp.dc._msdcs.firma.local", recordType: "SRV", expect: "" } },
  disk_health:           { label: "Festplattenzustand (SMART/Speicher-Subsystem) nicht in Ordnung", params: {}, example: {} },
  hyperv_vm:             { label: "Hyper-V-VM läuft nicht („*“ = alle mit automatischem Start)", params: { vm: "string" }, example: { vm: "*" } },
  // Tiefen-Audit A8, P1-5: Uhrzeit des Geräts gegen die Serverzeit (Abweichung beim Empfang der
  // Messwerte, lib/clock-skew.js). Eine falsche Uhr lässt Befehle beim Agenten still verfallen.
  clock_skew:            { label: "Uhrzeit des Geräts weicht um mehr als … Minuten ab", params: { maxSkewMinutes: "number" }, example: { maxSkewMinutes: 5 } },
  // Agent 2.9 (Inventar-Tiefe, Migration 080): Zustände aus dem täglichen Block hardware (hardware: true) — ein
  // Urteil je Inventar, deshalb Fehlerschwelle 1. Ohne Block (Agent vor 2.9) kein Urteil, kein Alarm.
  tpm_missing:           { label: "Kein TPM vorhanden (täglich, ab Agent 2.9)", hardware: true, params: {}, example: {} },
  secureboot_off:        { label: "Secure Boot aus (täglich, ab Agent 2.9)", hardware: true, params: {}, example: {} },
  battery_health_below:  { label: "Akku-Gesundheit unter …% (täglich, ab Agent 2.9)", hardware: true, params: { lessThan: "number" }, example: { lessThan: 60 } },
  // Bisher nur als Prüfskript (Vorlage „BitLocker schützt das Systemlaufwerk“); jetzt direkt aus den Messwerten.
  bitlocker_off:         { label: "BitLocker auf dem Systemlaufwerk aus", params: {}, example: {} },
  // SNMP-Geräte (snmp: true): gelten für die eingerichteten SNMP-Ziele, nicht für Agenten-Geräte.
  snmp_unreachable:      { label: "SNMP-Gerät antwortet nicht", snmp: true, params: {}, example: {} },
  printer_supply_low:    { label: "Drucker: Verbrauchsmaterial unter …%", snmp: true, params: { lessThan: "number" }, example: { lessThan: 10 } },
  ups_on_battery:        { label: "USV läuft auf Batterie", snmp: true, params: {}, example: {} },
  ups_charge_low:        { label: "USV: Ladung unter …%", snmp: true, params: { lessThan: "number" }, example: { lessThan: 50 } },
  snmp_interface_down:   { label: "Switch-Port ist aus (Verwaltung an, Verbindung aus)", snmp: true, params: { interface: "string" }, example: { interface: "GigabitEthernet1/0/1" } },
  // Agent 2.9 (Abgleich Nr. 16): Werte aus dem OID-Profil des Ziels (rmm/snmp-oids.js); die Grenzen stehen im Profil,
  // label grenzt auf einen Wert ein (leer = alle).
  snmp_oid_threshold:    { label: "SNMP-Wert aus dem OID-Profil außerhalb der Grenze (ab Agent 2.9)", snmp: true, params: { label: "string?" }, example: { label: "" } },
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
    case "snmp_oid_threshold":
      return snmpOids.evaluate(check, d);
    default:
      return { failed: false, value: "" };
  }
}
const PROBE_TYPES = Object.keys(CHECK_TYPES).filter((t) => CHECK_TYPES[t].probe);
const { CERT_STORES, DNS_TYPES, DNS_NAME_RE, DNS_SERVER_RE } = require("./command-state");
// Proben, die erst ein neuerer Agent kennt: ein älterer meldete „Unbekannte Probe“ — die bekommt er gar nicht
// erst (agent-extras.js watchExtras).
function probeKnownBy(version, type) {
  const min = (CHECK_TYPES[type] || {}).minAgent;
  if (!min) return true;
  const pa = String(version || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = min.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== pb[i]) return (pa[i] || 0) > pb[i];
  return true;
}
const HARDWARE_TYPES = Object.keys(CHECK_TYPES).filter((t) => CHECK_TYPES[t].hardware);
// Das Inventar kommt täglich; ohne neues seit drei Tagen ist der Zustand unbekannt.
const HARDWARE_STALE_MS = 3 * 24 * 3600000;

// BitLocker-Wert aus den Messwerten (MetricsCollector.cs übersetzt ProtectionStatus in „Aktiviert“/„Nicht
// aktiviert“; Rohwerte On/Off/1/0 und „FullyEncrypted“ gelten gleich) — wie compliance.js disk_encryption.
function bitlockerState(v) {
  const s = String(v || "").trim();
  if (["Aktiviert", "On", "1", "FullyEncrypted"].includes(s)) return "on";
  if (["Nicht aktiviert", "Off", "0"].includes(s) || /decrypt/i.test(s)) return "off";
  return s ? "unclear" : "unknown";
}

// Schlüssel einer Probe: gleiche Frage (Typ + Messparameter) = gleicher Schlüssel, auch über
// mehrere Checks und Kunden hinweg. Schwellen (minCount, maxMs, days, expectStatus) gehören NICHT
// dazu — die wertet der Server aus, der Agent misst nur.
const PROBE_FIELDS = {
  eventlog_match: ["log", "source", "eventId", "level", "minutes"],
  ping_host: ["host"], tcp_port: ["host", "port"], http_check: ["url", "contains"], cert_expiry: ["host", "port"],
  local_cert_expiry: ["store", "subjectContains"],
  dns_resolve: ["name", "recordType"],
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

// Alle gemeldeten Laufwerke mit Prozent und GB frei (der Agent meldet nur lokale Festplatten,
// DriveType 3). Laufwerke ohne Größe fallen weg.
function diskList(metrics) {
  const list = Array.isArray(metrics?.disks) ? metrics.disks : [];
  return list
    .filter((d) => d && Number(d.totalGb) > 0 && Number.isFinite(Number(d.freeGb)))
    .map((d) => ({ drive: String(d.drive || "").toUpperCase(), freeGb: Number(d.freeGb), totalGb: Number(d.totalGb),
                   percent: Math.round((Number(d.freeGb) / Number(d.totalGb)) * 100) }));
}

// Urteil über den Plattenplatz (P1-6). Grenze in Prozent, in GB oder beides. Mit beiden ist ein
// Laufwerk erst knapp, wenn es BEIDE unterschreitet: 5 % von 8 TB (400 GB) sind kein Notfall, 5 %
// von 60 GB schon. Bei "*" zählt das schlechteste Laufwerk
// (erst die knappen, darunter das mit dem wenigsten Prozent frei) — der Wert nennt es.
function diskVerdict(metrics, p) {
  const all = diskList(metrics);
  const want = String(p.drive || "C:").toUpperCase();
  const disks = want === "*" ? all : all.filter((d) => d.drive === want);
  if (!disks.length) return { failed: false, value: "" };
  const pct = p.lessThan === undefined || p.lessThan === null || p.lessThan === "" ? null : Number(p.lessThan);
  const gb = p.lessThanGb === undefined || p.lessThanGb === null || p.lessThanGb === "" ? null : Number(p.lessThanGb);
  if (pct === null && gb === null) return { failed: false, value: "" };
  const low = (d) => (pct === null || d.percent < pct) && (gb === null || d.freeGb < gb);
  const fmtGb = (n) => String(Math.round(n));
  // GB nur, wenn eine GB-Grenze gilt: der Wert landet in rmm_check_state, und ein Text, der sich
  // mit jedem Megabyte ändert, wäre bei jeder Messung ein Schreibvorgang.
  const text = (d) => `${want === "*" ? `${d.drive} ` : ""}${d.percent} %${gb !== null ? ` (${fmtGb(d.freeGb)} GB frei)` : ""}`;
  const bad = disks.filter(low).sort((a, b) => a.percent - b.percent);
  if (bad.length) return { failed: true, value: bad.map(text).join("; ").slice(0, 300) };
  const worst = [...disks].sort((a, b) => a.percent - b.percent)[0];
  return { failed: false, value: want === "*" && disks.length > 1 ? `${disks.length} Laufwerke, knappstes ${text(worst)}` : text(worst) };
}

// Lebenszeichen für agent_offline_minutes: im Dienstmodus der Heartbeat, sonst der letzte Kontakt.
function offlineStamp(agent) {
  return agent?.service_mode ? agent.last_heartbeat_at || agent.last_seen_at : agent?.last_seen_at;
}

// Rückgabe { failed, value }. Unbekanntes ist NICHT kaputt: ohne Messwert kein Fehlschlag —
// sonst würde jedes frisch angelegte Gerät sofort alarmieren.
function evaluateCheck(check, { metrics, agent, now, scriptResult, hardware }) {
  const p = check.params || {};
  switch (check.type) {
    case "tpm_missing": {
      const t = hardware?.tpm;
      if (!t || typeof t.present !== "boolean") return { failed: false, value: "nicht ermittelbar" };
      if (!t.present) return { failed: true, value: "kein TPM" };
      return { failed: false, value: `TPM${t.version ? ` ${t.version}` : ""} ${t.ready === true ? "bereit" : t.ready === false ? "nicht bereit" : "vorhanden"}` };
    }
    case "secureboot_off": {
      const s = hardware?.secureBoot;
      if (typeof s !== "boolean") return { failed: false, value: "nicht ermittelbar" };
      return { failed: !s, value: s ? "an" : "aus" };
    }
    case "battery_health_below": {
      const b = hardware?.battery;
      if (!b || b.present !== true) return { failed: false, value: b && b.present === false ? "kein Akku" : "nicht ermittelbar" };
      const h = b.healthPercent;
      if (!Number.isInteger(h)) return { failed: false, value: "Gesundheit nicht lesbar" };
      return { failed: h < Number(p.lessThan), value: `${h} %` };
    }
    case "bitlocker_off": {
      const st = bitlockerState(metrics?.bitlocker);
      if (st === "unknown") return { failed: false, value: "" };
      if (st === "unclear") return { failed: false, value: `unklar: ${String(metrics.bitlocker).slice(0, 60)}` };
      return { failed: st === "off", value: st === "off" ? "aus" : "an" };
    }
    case "disk_free_percent":
      return diskVerdict(metrics, p);
    case "cpu_percent": {
      const v = metrics?.cpu_percent;
      return v == null ? { failed: false, value: "" } : { failed: Number(v) > Number(p.greaterThan), value: `${Math.round(v)} %` };
    }
    case "mem_percent": {
      const v = metrics?.mem_percent;
      return v == null ? { failed: false, value: "" } : { failed: Number(v) > Number(p.greaterThan), value: `${Math.round(v)} %` };
    }
    case "agent_offline_minutes": {
      const stamp = offlineStamp(agent);
      if (!stamp || agent.status !== "active") return { failed: false, value: "" };
      const min = (now - new Date(stamp)) / 60000;
      // Im Normalfall ein fester Wert: rmm-monitor.js schreibt den Zustand nur bei Änderung, und
      // "3 min", "4 min", … wäre jede Minute eine Änderung je Gerät.
      const failed = min > Number(p.greaterThan);
      return { failed, value: failed ? `${Math.round(min)} min` : "erreichbar" };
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
    case "local_cert_expiry": case "dns_resolve":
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
    case "clock_skew": {
      const s = metrics?.clock_skew_seconds;
      if (s === null || s === undefined || !Number.isFinite(Number(s))) return { failed: false, value: "" };
      const failed = Math.abs(Number(s)) > Number(p.maxSkewMinutes) * 60;
      // Im Normalfall ein fester Wert (Zustand wird nur bei Änderung geschrieben).
      return { failed, value: failed ? clockSkew.describe(Number(s)) : `Abweichung unter ${Number(p.maxSkewMinutes)} min` };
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
    case "local_cert_expiry": {
      if (r.error) return { failed: true, value: r.error };
      // Kein Zertifikat: mit Filter fehlt das gesuchte (Alarm), ohne Filter ist der Speicher leer (kein Urteil).
      if (!(Number(r.n) > 0) || typeof r.daysLeft !== "number") {
        return p.subjectContains ? { failed: true, value: "kein passendes Zertifikat" } : { failed: false, value: "keine Zertifikate" };
      }
      const days = Math.floor(r.daysLeft);
      const when = days < 0 ? `seit ${-days} Tagen abgelaufen` : `${days} Tage`;
      return { failed: r.daysLeft < Number(p.days), value: `${when}${r.last ? ` (${r.last})` : ""}, ${r.n} geprüft`.slice(0, 300) };
    }
    case "dns_resolve": {
      if (r.ok !== true) return { failed: true, value: `nicht aufgelöst${r.error ? ` (${r.error})` : ""}`.slice(0, 300) };
      const answers = String(r.last || "");
      // Erwarteter Wert (z. B. eine IP): muss unter den Antworten sein (ohne Groß/Klein).
      if (p.expect && !answers.toLowerCase().split(/,\s*/).some((a) => a === String(p.expect).toLowerCase() || a.endsWith(` ${String(p.expect).toLowerCase()}`))) {
        return { failed: true, value: `${answers || "–"} (erwartet ${p.expect})`.slice(0, 300) };
      }
      return { failed: false, value: `${answers}${r.ms !== undefined ? `, ${r.ms} ms` : ""}`.slice(0, 300) };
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

// --- Frische und Zustandsübergänge (Tiefe-Runde R2, 2026-09-26) ---------------------------------
//
// Der Check-Lauf kommt jede Minute, Messwerte alle fünf (agent-api.js: metricsIntervalSeconds).
// Bis R2 zählte jeder Lauf dieselbe Messung erneut gegen die Fehlerschwelle — "3 Fehlschläge in
// Folge" hieß damit "3 Minuten" und eine einzelne CPU-Spitze reichte für einen Alarm. Und ein
// ausgeschaltetes Gerät behielt den Alarm seiner letzten Messung für immer.
//
// Jetzt:
//   - Messwert-Checks zählen nur eine NEUE Messung (collected_at > last_sample_at).
//   - Ist die neueste Messung älter als 3 Intervalle, ist der Zustand "unbekannt": der Zähler
//     bleibt stehen, es öffnet sich nichts, ein stehender Alarm bleibt zunächst stehen (ein über
//     Nacht ausgeschalteter Rechner soll nicht jeden Abend schließen und jeden Morgen neu öffnen)
//     und wird nach UNKNOWN_RESOLVE_MS ohne neue Messung automatisch geschlossen.
//   - Zeitbasierte Checks (agent_offline_minutes, snmp_unreachable ohne frisches Ergebnis) zählen
//     weiter je Lauf — dort IST die Zeit das Urteil.
//   - Ein Alarm öffnet sich wieder, solange der Fehler besteht: nach abgelaufener Unterdrückung
//     sofort, nach manuellem Auflösen mit der nächsten neuen Fehl-Messung.
const METRICS_INTERVAL_MS = 5 * 60000;
const STALE_AFTER_MS = 3 * METRICS_INTERVAL_MS;
const UNKNOWN_RESOLVE_MS = 24 * 3600000;
const SNMP_STALE_MS = 20 * 60000;

// Der Wert bei "unbekannt" ist bewusst fest (kein "vor n min"): er landet in rmm_check_state, und
// ein Text, der sich jede Minute ändert, wäre jede Minute ein Schreibvorgang. Seit wann, steht in
// unknown_since.
// Urteil samt Messzeitpunkt. sampleAt null = zeitbasiert (jeder Lauf zählt). unknown = kein
// Urteil möglich (keine oder veraltete Messung). pending = Prüfskript ohne fertiges Ergebnis.
// lastSampleAt (nur Prüfskript): Zeitpunkt des zuletzt gezählten Ergebnisses aus rmm_check_state —
// ohne neues Ergebnis (Gerät aus, Läufe verfallen) wird der Zustand daran gemessen.
//
// Seit P1-5 (Tiefen-Audit A8, Szenario 12) ist collected_at die KORRIGIERTE Sammelzeit
// (agent-api.js: collectedAt + agenttypische Abweichung, lib/clock-skew.js). Vorher ging die rohe
// Agent-Uhr ein: ging sie mehr als 15 Minuten nach, galt jede Messung als veraltet und alle Checks
// standen still auf „unbekannt". Nicht die Empfangszeit (received_at): nachgereichte Pakete aus
// der Warteschlange des Agenten kämen damit als frisch an und urteilten mit alten Werten.
//
// offlineGuard (P0-2, lib/intake-guard.js guardFor): Schutz vor Fehl-Offline-Alarmen, wenn WIR
// nicht zugehört haben. hold → kein Urteil (pending, held nennt den Grund); since → die
// Offline-Zeit zählt frühestens ab since.
function sampleTime(metrics) {
  return new Date(metrics.collected_at);
}

function offlineVerdict(check, { agent, now, guard }) {
  const r = { ...evaluateCheck(check, { agent, now }), sampleAt: null };
  if (!r.failed || !guard) return r;
  if (guard.hold) return { failed: false, pending: true, held: guard.hold, siteKey: guard.siteKey || null, value: r.value, sampleAt: null };
  if (guard.since) {
    const from = Math.max(new Date(offlineStamp(agent)).getTime(), new Date(guard.since).getTime());
    if ((now - from) / 60000 <= Number(check.params?.greaterThan)) return { failed: false, pending: true, held: "grace", value: r.value, sampleAt: null };
  }
  return r;
}

function verdict(check, { metrics, agent, now, scriptResult, lastSampleAt = null, offlineGuard = null, hardware = null }) {
  if (check.type === "agent_offline_minutes") return offlineVerdict(check, { agent, now, guard: offlineGuard });
  if (HARDWARE_TYPES.includes(check.type)) {
    // Agent 2.9: gezählt wird je Inventar (sampleAt = Sammelzeit des Blocks). Nie gemeldet → kein Urteil und kein
    // „unbekannt“, das bei jedem älteren Agenten dauerhaft stünde; veraltet → unbekannt.
    if (!hardware || !hardware.collected_at) return { failed: false, value: "nicht gemeldet (ab Agent 2.9)", sampleAt: null };
    const at = new Date(hardware.collected_at);
    if (!Number.isFinite(at.getTime()) || now - at > HARDWARE_STALE_MS) return { failed: false, unknown: true, value: "unbekannt: kein aktuelles Inventar", sampleAt: null };
    return { ...evaluateCheck(check, { hardware }), sampleAt: at };
  }
  if (check.type === "script_check") {
    // Frische wie bei Messwerten: drei Prüfintervalle ohne neues Ergebnis = unbekannt.
    const staleMs = 3 * Math.max(5, Number(check.params?.intervalMinutes) || 15) * 60000;
    const r = evaluateCheck(check, { scriptResult });
    const at = r.pending ? (lastSampleAt ? new Date(lastSampleAt) : null) : scriptResult.finished_at ? new Date(scriptResult.finished_at) : now;
    if (at && now - at > staleMs) return { failed: false, unknown: true, value: "unbekannt: kein aktuelles Prüfergebnis", sampleAt: null };
    if (r.pending) return r;
    return { ...r, sampleAt: at };
  }
  if (!metrics || !metrics.collected_at) return { failed: false, unknown: true, value: "unbekannt: keine Messwerte", sampleAt: null };
  const at = sampleTime(metrics);
  if (now - at > STALE_AFTER_MS) {
    return { failed: false, unknown: true, value: "unbekannt: keine aktuellen Messwerte", sampleAt: null };
  }
  return { ...evaluateCheck(check, { metrics, agent, now }), sampleAt: at };
}

// Dasselbe für SNMP-Ziele (rmm_snmp_status). Antwortet das Gerät nicht, wissen die übrigen
// SNMP-Checks nichts — vorher galt das als "in Ordnung" und schloss z. B. den USV-Alarm.
function snmpVerdict(check, status, now) {
  if (!status || !status.collected_at) return { failed: false, unknown: true, value: "unbekannt: noch kein Ergebnis", sampleAt: null };
  const at = new Date(status.collected_at);
  const stale = now - at > SNMP_STALE_MS;
  const r = evaluateSnmp(check, status, now);
  if (check.type === "snmp_unreachable") return { ...r, sampleAt: stale ? null : at };
  if (stale) return { failed: false, unknown: true, value: "unbekannt: kein aktuelles Ergebnis", sampleAt: null };
  if (!status.ok) return { failed: false, unknown: true, value: "unbekannt: Gerät antwortet nicht", sampleAt: null };
  // Ein Check kann selbst „unbekannt“ urteilen (snmp_oid_threshold ohne Messwert): zählt nicht als Messung.
  if (r.unknown) return { ...r, sampleAt: null };
  return { ...r, sampleAt: at };
}

const ms = (d) => (d ? new Date(d).getTime() : null);

// Mehrere SNMP-Ziele am selben dokumentierten Gerät (Review 2026-09-26; heute verhindert das noch
// der UNIQUE-Schlüssel rmm_snmp_targets.general_device_id, fällt der, stimmt es hier trotzdem): Zustand und Alarm hängen
// am Gerät, also EIN Urteil je Check×Gerät statt "das zuletzt ausgewertete Ziel gewinnt" (das
// ließ den Zustand zwischen den Zielen flattern, und ein krankes Ziel erreichte die Schwelle nie).
// Ein fehlschlagendes Ziel reicht; unbekannt nur, wenn alle unbekannt sind. sampleAt ist die
// neueste Messung (null, sobald ein beteiligtes Urteil zeitbasiert ist).
function combineVerdicts(list) {
  if (list.length === 1) return list[0];
  const known = list.filter((v) => !v.unknown);
  if (!known.length) return list[0];
  const failing = known.filter((v) => v.failed);
  const used = failing.length ? failing : known;
  const value = [...new Set(used.map((v) => v.value).filter(Boolean))].join("; ").slice(0, 300);
  const sampleAt = known.some((v) => !v.sampleAt) ? null : new Date(Math.max(...known.map((v) => v.sampleAt.getTime())));
  return { failed: failing.length > 0, value, sampleAt };
}

// Ein Schritt je Check×Gerät. Rein: bekommt den bisherigen Zustand, das Urteil und den lebenden
// Alarm (open/acknowledged/suppressed oder null) und sagt, was zu tun ist.
//   prev:  { failures, value, sampleAt, unknownSince } | null
//   alive: { status, suppressedUntil } | null
// Rückgabe: { state, changed, action } mit action ∈
//   null | "open" (neuer Alarm) | "reopen" (Unterdrückung abgelaufen) | "persist" (Alarm steht,
//   Fehler besteht — für die Eskalation) | "resolve" | "resolve-unknown"
function stepCheck(prev, v, { threshold, now, alive = null, unknownResolveMs = UNKNOWN_RESOLVE_MS }) {
  const t = Math.max(1, Number(threshold) || 1);
  const p = {
    failures: prev?.failures || 0, value: prev?.value ?? "",
    sampleAt: prev?.sampleAt ? new Date(prev.sampleAt) : null,
    unknownSince: prev?.unknownSince ? new Date(prev.unknownSince) : null,
  };
  const next = { ...p };
  let action = null;
  const suppressionOver = alive && alive.status === "suppressed" && (!alive.suppressedUntil || ms(alive.suppressedUntil) <= now.getTime());

  if (v.pending) {
    // nichts
  } else if (v.unknown) {
    next.unknownSince = p.unknownSince || now;
    next.value = v.value;
    if (alive && now - next.unknownSince >= unknownResolveMs) { action = "resolve-unknown"; next.failures = 0; }
  } else {
    next.unknownSince = null;
    const isNew = !v.sampleAt || !p.sampleAt || v.sampleAt.getTime() > p.sampleAt.getTime();
    if (isNew) {
      next.value = v.value;
      if (v.sampleAt) next.sampleAt = v.sampleAt;
      if (v.failed) {
        next.failures = p.failures + 1;
        if (next.failures >= t) action = !alive ? "open" : suppressionOver ? "reopen" : "persist";
      } else {
        next.failures = 0;
        if (alive) action = "resolve";
      }
    } else if (v.failed && p.failures >= t && suppressionOver) {
      // Dieselbe Messung wie im letzten Lauf, aber die Unterdrückung ist inzwischen abgelaufen.
      action = "reopen";
    }
  }
  const changed = next.failures !== p.failures || next.value !== p.value ||
    ms(next.sampleAt) !== ms(p.sampleAt) || ms(next.unknownSince) !== ms(p.unknownSince);
  return { state: next, changed, action };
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
  if (check.type === "local_cert_expiry") {
    if (!CERT_STORES.includes(p.store)) return `Speicher: ${CERT_STORES.join(", ")}.`;
    if (!(Number(p.days) >= 1 && Number(p.days) <= 365)) return "Tage: 1 bis 365.";
    if (p.subjectContains && (String(p.subjectContains).length > 100 || /[\u0000-\u001f]/.test(p.subjectContains))) return "Betreff-Filter: bis 100 Zeichen.";
  }
  if (check.type === "dns_resolve") {
    const type = p.recordType || "A";
    if (!DNS_TYPES.includes(type)) return `Eintragstyp: ${DNS_TYPES.join(", ")}.`;
    const ip = DNS_SERVER_RE.test(p.name) || (/^[0-9A-Fa-f:.]{2,45}$/.test(p.name) && String(p.name).includes(":"));
    if (!DNS_NAME_RE.test(p.name) && !(type === "PTR" && ip)) return "Ungültiger Name.";
    if (p.expect && (String(p.expect).length > 200 || /[\u0000-\u001f,]/.test(p.expect))) return "Erwarteter Wert: bis 200 Zeichen, ohne Komma.";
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
  if (check.type === "snmp_oid_threshold" && p.label && (String(p.label).length > 60 || /[\u0000-\u001f]/.test(p.label))) return "Bezeichnung: bis 60 Zeichen.";
  if (check.type === "snmp_interface_down" && !/^[^\u0000-\u001f]{1,120}$/.test(p.interface)) return "Portname fehlt.";
  if (["printer_supply_low", "ups_charge_low", "battery_health_below"].includes(check.type) && !(Number(p.lessThan) >= 1 && Number(p.lessThan) <= 100)) return "Prozent: 1 bis 100.";
  if (check.type === "service_running" && !/^[A-Za-z0-9_.\-]{1,80}$/.test(p.service)) return "Ungültiger Dienstname.";
  if (check.type === "process_running" && !/^[A-Za-z0-9_. \-]{1,100}$/.test(p.process)) return "Ungültiger Prozessname.";
  if (check.type === "disk_free_percent") {
    if (!/^([A-Za-z]:|\*)$/.test(String(p.drive || ""))) return "Laufwerk: Buchstabe mit Doppelpunkt (z. B. D:) oder * für alle.";
    const has = (v) => v !== undefined && v !== null && v !== "";
    if (!has(p.lessThan) && !has(p.lessThanGb)) return "Grenze fehlt: Prozent oder GB angeben.";
    if (has(p.lessThan) && !(Number(p.lessThan) >= 1 && Number(p.lessThan) <= 100)) return "Prozent: 1 bis 100.";
    if (has(p.lessThanGb) && !(Number(p.lessThanGb) > 0 && Number(p.lessThanGb) <= 1000000)) return "GB: größer als 0.";
  }
  if (check.type === "clock_skew" && !(Number.isInteger(Number(p.maxSkewMinutes)) && p.maxSkewMinutes >= 1 && p.maxSkewMinutes <= 1440)) return "Abweichung: 1 bis 1440 Minuten.";
  if (check.type === "script_check") {
    if (!Number.isInteger(Number(p.versionId)) || Number(p.versionId) < 1) return "Skriptversion fehlt.";
    const iv = Number(p.intervalMinutes);
    if (!Number.isInteger(iv) || iv < 5 || iv > 1440) return "Prüfintervall: 5 bis 1440 Minuten.";
  }
  const th = Number(check.failure_threshold);
  if (!Number.isInteger(th) || th < 1 || th > 100) return "Fehlerschwelle muss zwischen 1 und 100 liegen.";
  return null;
}

// --- Formular, Geltungsbereich, Ausnahmen, Vorlagen (Tiefe-Runde R5, Migration 038) --------------

// Beschriftung und Eingabeart je Parameter für das Check-Formular (statt JSON). kind "select" mit
// options; "script" = Auswahl aus der Skriptbibliothek. hint erscheint unter dem Feld.
const PARAM_FIELDS = {
  drive:          { label: "Laufwerk", placeholder: "C:", hint: "Laufwerksbuchstabe mit Doppelpunkt, * = alle festen Laufwerke (das knappste zählt)" },
  lessThan:       { label: "Grenze (unter … %)", min: 1, max: 100, step: 1 },
  lessThanGb:     { label: "Grenze (unter … GB frei)", min: 1, max: 1000000, step: 1, hint: "Statt oder zusätzlich zu Prozent. Mit beiden Grenzen meldet der Check erst, wenn beide unterschritten sind (große Datenlaufwerke)" },
  greaterThan:    { label: "Grenze (über …)", min: 1, max: 100000, step: 1 },
  service:        { label: "Dienstname", placeholder: "Spooler", hint: "Der kurze Dienstname, nicht der Anzeigename" },
  process:        { label: "Prozessname", placeholder: "outlook.exe" },
  versionId:      { label: "Prüfskript", kind: "script" },
  intervalMinutes:{ label: "Prüfintervall (Minuten)", min: 5, max: 1440, step: 5 },
  log:            { label: "Protokoll", placeholder: "System" },
  source:         { label: "Quelle", placeholder: "Microsoft-Windows-Kernel-Power" },
  eventId:        { label: "Ereignis-ID", min: 0, max: 65535, step: 1 },
  level:          { label: "Stufe", kind: "select", options: [["", "alle"], ["critical", "kritisch"], ["error", "Fehler"], ["warning", "Warnung"]] },
  minCount:       { label: "Mindestens … Einträge", min: 1, max: 1000, step: 1 },
  minutes:        { label: "In den letzten … Minuten", min: 5, max: 1440, step: 5 },
  host:           { label: "Host", placeholder: "srv-dc01 oder 192.168.1.1" },
  maxMs:          { label: "Höchstens … ms", min: 1, max: 10000, step: 1 },
  port:           { label: "Port", min: 1, max: 65535, step: 1 },
  url:            { label: "Adresse", placeholder: "https://intranet.firma.local/" },
  expectStatus:   { label: "Erwarteter HTTP-Status", min: 100, max: 599, step: 1 },
  contains:       { label: "Seite enthält Text" },
  days:           { label: "Warnen ab … Tagen", min: 1, max: 365, step: 1 },
  vm:             { label: "VM-Name", placeholder: "*", hint: "„*“ = alle VMs mit automatischem Start" },
  interface:      { label: "Portname", placeholder: "GigabitEthernet1/0/1" },
  label:          { label: "Wert (Bezeichnung im OID-Profil)", placeholder: "CPU", hint: "Leer = alle Werte des Profils; die Grenzen stehen im SNMP-Profil" },
  maxSkewMinutes: { label: "Höchstens … Minuten Abweichung", min: 1, max: 1440, step: 1, hint: "Gegen die Serverzeit beim Empfang der Messwerte" },
  store:          { label: "Zertifikatsspeicher", kind: "select", options: [["LocalMachine\\My", "Computer › Eigene Zertifikate"],
                    ["LocalMachine\\WebHosting", "Computer › Webhosting"], ["LocalMachine\\CA", "Computer › Zwischenzertifizierungsstellen"],
                    ["LocalMachine\\Root", "Computer › Vertrauenswürdige Stammzertifizierungsstellen"]] },
  name:           { label: "DNS-Name", placeholder: "srv-dc01.firma.local", hint: "Bei PTR auch eine IP-Adresse" },
  recordType:     { label: "Eintragstyp", kind: "select", options: [["", "A (IPv4)"], ["AAAA", "AAAA (IPv6)"], ["CNAME", "CNAME"], ["MX", "MX"],
                    ["NS", "NS"], ["PTR", "PTR (Rückwärts)"], ["SRV", "SRV"], ["TXT", "TXT"]] },
  expect:         { label: "Erwarteter Wert", placeholder: "192.168.1.10", hint: "Optional: muss unter den Antworten sein (bei MX/SRV genügt der Zielname)" },
  subjectContains:{ label: "Name enthält", placeholder: "mail.firma.de", hint: "Teil des Betreffs oder eines DNS-Namens; leer = alle im Speicher (je Name das neueste)" },
};

// Sammelrollen für den Geltungsbereich: "alle Server" / "alle Arbeitsplätze" über die Einzelrollen
// aus policies.ROLES (die Rolle eines Geräts rechnet policy-store.roleOf).
const ROLE_GROUPS = {
  "any-server": { label: "alle Server", roles: ["windows-server", "domain-controller", "terminal-server", "hyper-v-host"] },
  "any-workstation": { label: "alle Arbeitsplätze und Notebooks", roles: ["windows-workstation", "windows-notebook"] },
};

function roleMatches(scopeRole, role) {
  if (!scopeRole) return true;
  if (ROLE_GROUPS[scopeRole]) return ROLE_GROUPS[scopeRole].roles.includes(role);
  return scopeRole === role;
}

// Gilt der Check für dieses Gerät? dev: { customer_id, location_id, role }. groupMatch(groupId, dev)
// entscheidet die dynamische Gruppe (der Aufrufer hat die Gruppen geladen; unbekannte Gruppe → false).
function checkApplies(check, dev, { groupMatch = () => false } = {}) {
  if (check.customer_id !== null && check.customer_id !== undefined && check.customer_id !== dev.customer_id) return false;
  if (check.scope_location_id && check.scope_location_id !== dev.location_id) return false;
  if (check.scope_role && !roleMatches(check.scope_role, dev.role)) return false;
  if (check.scope_group_id && !groupMatch(check.scope_group_id, dev)) return false;
  return true;
}

// Ausnahme eines Geräts anwenden: null = ausgenommen, sonst der Check mit eigener Schwelle.
function applyOverride(check, override) {
  if (!override) return check;
  if (override.mode === "exclude") return null;
  const params = { ...(check.params || {}), ...(override.params || {}) };
  const th = Number(override.failure_threshold);
  return { ...check, params, failure_threshold: Number.isInteger(th) && th >= 1 && th <= 100 ? th : check.failure_threshold };
}

// Zahl-Parameter, die eine Ausnahme überschreiben darf: die Schwellen, nie der Gegenstand der
// Prüfung (Laufwerk, Dienst, Host) — sonst prüfte die "Ausnahme" etwas ganz anderes.
const OVERRIDABLE_PARAMS = ["lessThan", "lessThanGb", "greaterThan", "maxMs", "days", "minCount", "maxSkewMinutes"];

function validateOverride(check, body) {
  const b = body || {};
  const mode = String(b.mode || "");
  if (!["exclude", "threshold"].includes(mode)) return { error: "Art: ausnehmen oder eigene Schwelle." };
  const note = String(b.note || "").trim().slice(0, 300);
  if (mode === "exclude") return { value: { mode, params: {}, failure_threshold: null, note } };
  const def = CHECK_TYPES[check.type] || { params: {} };
  const params = {};
  for (const [k, v] of Object.entries(b.params && typeof b.params === "object" ? b.params : {})) {
    if (v === "" || v === null || v === undefined) continue;
    if (!OVERRIDABLE_PARAMS.includes(k) || !def.params[k]) return { error: `Parameter ${k} lässt sich je Gerät nicht überschreiben.` };
    if (!Number.isFinite(Number(v))) return { error: `Parameter ${k} muss eine Zahl sein.` };
    params[k] = Number(v);
  }
  let th = null;
  if (b.failure_threshold !== undefined && b.failure_threshold !== null && b.failure_threshold !== "") {
    th = Number(b.failure_threshold);
    if (!Number.isInteger(th) || th < 1 || th > 100) return { error: "Fehlerschwelle muss zwischen 1 und 100 liegen." };
  }
  if (!Object.keys(params).length && th === null) return { error: "Eigene Schwelle: mindestens einen Wert angeben." };
  // Mit den überschriebenen Werten muss der Check weiter gültig sein (z. B. Prozent 1–100).
  const merged = { ...check, params: { ...(check.params || {}), ...params }, failure_threshold: th ?? check.failure_threshold };
  const err = validateCheck(merged);
  if (err) return { error: err };
  return { value: { mode, params, failure_threshold: th, note } };
}

// Geltungsbereich aus dem Request prüfen (rein). Ob Gruppe/Standort existieren und zum Kunden
// passen, prüft die Route. roles: gültige Einzelrollen (policies.ROLES).
function validateScope(check, roles) {
  const r = check.scope_role || "";
  if (r && !ROLE_GROUPS[r] && !Object.prototype.hasOwnProperty.call(roles || {}, r)) return "Unbekannte Geräterolle.";
  if (check.scope_location_id && !check.customer_id) return "Ein Standort geht nur zusammen mit einem Kunden.";
  const def = CHECK_TYPES[check.type];
  if (def && def.snmp && (r || check.scope_group_id || check.scope_location_id)) {
    return "SNMP-Checks gelten für die SNMP-Ziele eines Kunden — Rolle, Gruppe und Standort gehen dort nicht.";
  }
  return null;
}

// Vorlagen (R5): Standard-Checksets. key je Eintrag ist stabil — "Vorlage anwenden" legt nur an,
// was es für diesen Kunden (bzw. global) noch nicht gibt (rmm_checks.template_key).
//
// P1-1/P1-6 (Tiefen-Audit A8): Einträge mit library statt versionId sind Prüfskripte aus der
// Skriptbibliothek. "Vorlage anwenden" übernimmt das Bibliotheksskript dafür (global, einmal;
// lib/library-adopt.js) und trägt die Versionsnummer ein. ticket_mode „always“: Ticket bei Alarm
// unabhängig vom Kundenschalter (Migration 061; ohne Angabe gilt die Kundenvorgabe). Die
// Server-Plattenchecks prüfen seit P1-6 alle festen Laufwerke ("*"); wer die Vorlage schon
// angewendet hat, behält seine C:-Checks (gleicher key) und stellt das Laufwerk dort bei Bedarf auf "*".
const DEFENDER_LOG = "Microsoft-Windows-Windows Defender/Operational";
const CHECK_TEMPLATES = {
  server: {
    label: "MSP-Grundschutz Server",
    description: "Offline, Plattenplatz, Defender, Firewall, Festplattenzustand, Hyper-V-VMs, Uhrzeit und die üblichen Serverdienste. Gilt für alle Server; Dienste, die es auf einem Server nicht gibt, lösen keinen Alarm aus.",
    scope_role: "any-server",
    checks: [
      { key: "srv-offline", name: "Server seit 15 min offline", type: "agent_offline_minutes", params: { greaterThan: 15 }, severity: "critical", failure_threshold: 1 },
      { key: "srv-disk-10", name: "Server: ein Laufwerk unter 10 % und 50 GB frei", type: "disk_free_percent", params: { drive: "*", lessThan: 10, lessThanGb: 50 }, severity: "error", failure_threshold: 2 },
      { key: "srv-disk-5", name: "Server: ein Laufwerk unter 5 % und 20 GB frei", type: "disk_free_percent", params: { drive: "*", lessThan: 5, lessThanGb: 20 }, severity: "critical", failure_threshold: 1 },
      { key: "srv-defender", name: "Server: Defender aus", type: "defender_off", params: {}, severity: "error", failure_threshold: 2 },
      { key: "srv-firewall", name: "Server: Firewall aus", type: "firewall_off", params: {}, severity: "error", failure_threshold: 2 },
      { key: "srv-smart", name: "Server: Festplatte nicht in Ordnung", type: "disk_health", params: {}, severity: "critical", failure_threshold: 1 },
      { key: "srv-hyperv", name: "Hyper-V-VM läuft nicht", type: "hyperv_vm", params: { vm: "*" }, severity: "error", failure_threshold: 2 },
      { key: "srv-ntds", name: "Active Directory (NTDS) läuft nicht", type: "service_running", params: { service: "NTDS" }, severity: "critical", failure_threshold: 2 },
      { key: "srv-dns", name: "DNS-Server läuft nicht", type: "service_running", params: { service: "DNS" }, severity: "critical", failure_threshold: 2 },
      { key: "srv-sql", name: "SQL Server läuft nicht", type: "service_running", params: { service: "MSSQLSERVER" }, severity: "error", failure_threshold: 2 },
      { key: "srv-veeam", name: "Veeam Backup-Dienst läuft nicht", type: "service_running", params: { service: "VeeamBackupSvc" }, severity: "error", failure_threshold: 2 },
      { key: "srv-reboot", name: "Server: Neustart ausstehend", type: "pending_reboot", params: {}, severity: "info", failure_threshold: 3 },
      { key: "srv-clock", name: "Server: Uhrzeit weicht ab", type: "clock_skew", params: { maxSkewMinutes: 5 }, severity: "warning", failure_threshold: 2 },
    ],
  },
  workstation: {
    label: "MSP-Grundschutz Arbeitsplatz",
    description: "Plattenplatz, Defender, Firewall, Festplattenzustand und Uhrzeit für Arbeitsplätze und Notebooks. Kein Offline-Check: Arbeitsplätze sind abends aus.",
    scope_role: "any-workstation",
    checks: [
      { key: "ws-disk-10", name: "Arbeitsplatz: ein Laufwerk unter 10 % und 10 GB frei", type: "disk_free_percent", params: { drive: "*", lessThan: 10, lessThanGb: 10 }, severity: "warning", failure_threshold: 3 },
      { key: "ws-defender", name: "Arbeitsplatz: Defender aus", type: "defender_off", params: {}, severity: "error", failure_threshold: 2 },
      { key: "ws-firewall", name: "Arbeitsplatz: Firewall aus", type: "firewall_off", params: {}, severity: "warning", failure_threshold: 3 },
      { key: "ws-smart", name: "Arbeitsplatz: Festplatte nicht in Ordnung", type: "disk_health", params: {}, severity: "error", failure_threshold: 1 },
      { key: "ws-clock", name: "Arbeitsplatz: Uhrzeit weicht ab", type: "clock_skew", params: { maxSkewMinutes: 5 }, severity: "warning", failure_threshold: 3 },
    ],
  },
  // P1-1 (Szenario 1, Ransomware-Verdacht): Defender-Ereignisse sofort, dazu der Zustand des
  // Virenschutzes, BitLocker und neue lokale Admins über Prüfskripte. Gilt für alle Geräte mit Agent.
  security: {
    label: "Sicherheit (Virenschutz, BitLocker, Admins)",
    description: "Defender meldet eine Bedrohung oder eine gescheiterte Entfernung (sofort kritisch, mit Ticket), Echtzeitschutz abgeschaltet, Firewall aus; dazu Prüfskripte für Virenschutz aktiv und Signaturen aktuell (auch Fremd-Virenschutz auf Arbeitsplätzen), BitLocker auf dem Systemlaufwerk und neue Mitglieder der lokalen Administratoren. Prüfskripte laufen nur, wo die Richtlinie Skripte erlaubt.",
    scope_role: "",
    checks: [
      { key: "sec-defender-threat", name: "Defender: Bedrohung erkannt", type: "eventlog_match", params: { log: DEFENDER_LOG, eventId: 1116, minCount: 1, minutes: 15 }, severity: "critical", failure_threshold: 1, ticket_mode: "always" },
      { key: "sec-defender-behavior", name: "Defender: verdächtiges Verhalten erkannt", type: "eventlog_match", params: { log: DEFENDER_LOG, eventId: 1015, minCount: 1, minutes: 15 }, severity: "critical", failure_threshold: 1, ticket_mode: "always" },
      { key: "sec-defender-action-failed", name: "Defender: Bedrohung NICHT entfernt", type: "eventlog_match", params: { log: DEFENDER_LOG, eventId: 1118, minCount: 1, minutes: 15 }, severity: "critical", failure_threshold: 1, ticket_mode: "always" },
      { key: "sec-defender-action", name: "Defender: Maßnahme gegen Bedrohung ausgeführt", type: "eventlog_match", params: { log: DEFENDER_LOG, eventId: 1117, minCount: 1, minutes: 15 }, severity: "warning", failure_threshold: 1 },
      { key: "sec-defender-rtp-off", name: "Defender: Echtzeitschutz abgeschaltet", type: "eventlog_match", params: { log: DEFENDER_LOG, eventId: 5001, minCount: 1, minutes: 15 }, severity: "error", failure_threshold: 1 },
      { key: "sec-defender-off", name: "Defender aus", type: "defender_off", params: {}, severity: "error", failure_threshold: 2 },
      { key: "sec-firewall-off", name: "Firewall aus", type: "firewall_off", params: {}, severity: "error", failure_threshold: 2 },
      { key: "sec-av-status", name: "Virenschutz aktiv und aktuell", type: "script_check", library: "defender-status-check", params: { intervalMinutes: 240 }, severity: "error", failure_threshold: 2 },
      { key: "sec-bitlocker", name: "BitLocker schützt das Systemlaufwerk", type: "script_check", library: "bitlocker-check", params: { intervalMinutes: 1440 }, severity: "warning", failure_threshold: 1 },
      { key: "sec-local-admins", name: "Neue lokale Administratoren", type: "script_check", library: "local-admins-check", params: { intervalMinutes: 60 }, severity: "error", failure_threshold: 1, ticket_mode: "always" },
    ],
  },
  // P1-6: Backup-Überwachung auf Servern. Ereignisse (Veeam, Windows-Server-Sicherung) für den
  // Fehlschlag, das Prüfskript für den Fall, den kein Ereignis meldet: es lief gar nichts.
  backup: {
    label: "Backup-Überwachung Server",
    description: "Veeam-Job fehlgeschlagen (Veeam Backup & Replication und Veeam Agent, Ereignis 190 mit Stufe Fehler), Windows-Server-Sicherung fehlgeschlagen (Ereignisse 5, 49 und 517) und ein Prüfskript, das meldet, wenn die letzte erfolgreiche Sicherung älter als 26 Stunden ist. Server ohne Veeam oder Windows-Server-Sicherung lösen keinen Alarm aus.",
    scope_role: "any-server",
    checks: [
      { key: "bak-veeam-br-failed", name: "Veeam Backup: Job fehlgeschlagen", type: "eventlog_match", params: { log: "Veeam Backup", eventId: 190, level: "error", minCount: 1, minutes: 60 }, severity: "error", failure_threshold: 1, ticket_mode: "always" },
      { key: "bak-veeam-agent-failed", name: "Veeam Agent: Sicherung fehlgeschlagen", type: "eventlog_match", params: { log: "Veeam Agent", eventId: 190, level: "error", minCount: 1, minutes: 60 }, severity: "error", failure_threshold: 1, ticket_mode: "always" },
      { key: "bak-wsb-failed", name: "Windows-Server-Sicherung fehlgeschlagen", type: "eventlog_match", params: { log: "Microsoft-Windows-Backup", eventId: 5, minCount: 1, minutes: 60 }, severity: "error", failure_threshold: 1, ticket_mode: "always" },
      { key: "bak-wsb-target", name: "Windows-Server-Sicherung: Sicherungsziel fehlt", type: "eventlog_match", params: { log: "Microsoft-Windows-Backup", eventId: 49, minCount: 1, minutes: 60 }, severity: "error", failure_threshold: 1 },
      { key: "bak-wsb-app", name: "Windows-Server-Sicherung: Fehler im Anwendungsprotokoll", type: "eventlog_match", params: { log: "Application", source: "Microsoft-Windows-Backup", eventId: 517, minCount: 1, minutes: 60 }, severity: "error", failure_threshold: 1 },
      { key: "bak-last-success", name: "Letzte erfolgreiche Sicherung älter als 26 Stunden", type: "script_check", library: "backup-status-check", params: { intervalMinutes: 120 }, severity: "error", failure_threshold: 2, ticket_mode: "always" },
    ],
  },
};

// Kategorie „immer melden" (Re-Audit R1, N1): diese Checks öffnen ihren Alarm auch im
// Wartungsfenster, und die Benachrichtigung schweigt dafür nicht. Entscheidend ist allein das Flag
// am Check (rmm_checks.ignore_maintenance, Migration 046, im Formular abschaltbar). Gesetzt wird es
// von den Vorlagen Sicherheit und Backup, für die Defender-/Firewall-Einträge der Grundschutz-
// Vorlagen und als Vorgabe beim Anlegen eines Checks der Art Defender aus oder Firewall aus.
const ALWAYS_REPORT_TYPES = new Set(["defender_off", "firewall_off"]);
const ALWAYS_REPORT_TEMPLATES = new Set(["security", "backup"]);

function alwaysReports(check) {
  return !!check && check.ignore_maintenance === true;
}

// Setzt „Vorlage anwenden" das Flag für diesen Eintrag?
function templateAlwaysReports(templateKey, entry) {
  return ALWAYS_REPORT_TEMPLATES.has(templateKey) || ALWAYS_REPORT_TYPES.has(entry.type);
}

// Bibliotheksskripte, die eine Vorlage braucht (für "Vorlage anwenden" und die Tests).
function templateLibraryIds(key) {
  const tpl = CHECK_TEMPLATES[key];
  return tpl ? [...new Set(tpl.checks.map((c) => c.library).filter(Boolean))] : [];
}

module.exports = {
  CHECK_TYPES, SEVERITIES, PROBE_TYPES, CERT_STORES, probeKnownBy, SNMP_TYPES, HARDWARE_TYPES, HARDWARE_STALE_MS, bitlockerState, STALE_AFTER_MS, UNKNOWN_RESOLVE_MS, SNMP_STALE_MS,
  PARAM_FIELDS, ROLE_GROUPS, CHECK_TEMPLATES, OVERRIDABLE_PARAMS, templateLibraryIds,
  ALWAYS_REPORT_TYPES, alwaysReports, templateAlwaysReports,
  diskList, diskVerdict,
  evaluateSnmp, normalizeParams, evaluateCheck, verdict, offlineStamp, sampleTime, snmpVerdict, combineVerdicts, stepCheck, validateCheck, diskFree, probeKey, probeParams,
  roleMatches, checkApplies, applyOverride, validateOverride, validateScope,
};
