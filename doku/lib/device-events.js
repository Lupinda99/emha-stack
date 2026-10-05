"use strict";
// Geräte-Ereignisse (Paket P2 timeline, Migration 072): eine chronologische Historie je Gerät, die
// auch ohne Technikeraktion wächst — Software installiert/entfernt/aktualisiert, Hardware geändert,
// Neustart, Name/IP/Betriebssystem/Domäne geändert, Agent installiert/aktualisiert, angemeldeter
// Benutzer gewechselt.
//
// Quellen (alle im Eingang, keine eigene Abfrage je Herzschlag):
//   Softwarebestand   software-inventory.ingestList: alter Stand vor dem DELETE gelesen, Diff und
//                     Ereignisse in DERSELBEN Transaktion wie das Ersetzen (diffSoftware).
//   Inventar          agent-api POST /inventory: Zustand rmm_agents.event_inventory_state
//                     (Name, IPv4, Betriebssystem, Domäne, Hersteller/Modell/Seriennummer).
//   Messwerte         agent-api POST /metrics: Zustand rmm_agents.event_metrics_state (Uptime,
//                     Benutzer, RAM, Laufwerke) — der Agent ist ohnehin geladen, der Zustand wird mit
//                     dem vorhandenen UPDATE last_seen_at geschrieben.
//   Herzschlag        agent-api POST /heartbeat: Agent-Version alt → neu.
//   Registrierung     agent-api POST /enroll: Agent installiert (nur ohne Freigabepflicht).
//
// Regeln:
//   * Diff-Funktionen sind rein und werfen nie: fehlende, alte oder kaputte Felder → leeres Diff.
//   * Erste Meldung (kein gemerkter Stand) erzeugt nie Ereignisse, sie merkt nur.
//   * Kein Ereignis aus Agenten in Quarantäne oder mit offener Freigabe (eventsAllowed) — der Stand
//     wird trotzdem gemerkt, damit nach der Freigabe nur echte Änderungen erscheinen.
//   * Keine Geheimnisse, keine Skriptausgaben: nur Namen, Versionen, Größen, Adressen.
//   * Nach außen (Ereigniskatalog stack-events über doku-events.js) gehen nur EXTERNAL_KINDS, nie
//     für Demo-Kunden; der Rest bleibt gerätelokal.

const KINDS = Object.freeze([
  "software.installed", "software.removed", "software.updated",
  "hardware.changed", "device.rebooted",
  "device.renamed", "device.ip_changed", "device.os_changed", "device.domain_changed",
  "agent.installed", "agent.updated", "user.changed",
]);
const KIND_SET = new Set(KINDS);
const EXTERNAL_KINDS = Object.freeze(["device.rebooted", "hardware.changed", "software.installed", "software.removed"]);

// Gruppen für Oberfläche und Handbuch (Umschalter „Gerät": Software, Hardware, Neustarts, Benennung).
const CATEGORY = Object.freeze({
  "software.installed": "software", "software.removed": "software", "software.updated": "software",
  "hardware.changed": "hardware", "device.rebooted": "reboot",
  "device.renamed": "identity", "device.ip_changed": "identity", "device.os_changed": "identity", "device.domain_changed": "identity",
  "agent.installed": "agent", "agent.updated": "agent", "user.changed": "user",
});

const REBOOT_TOLERANCE_S = 120;
// 32-Bit-Millisekundenzähler (GetTickCount): nach 49,7 Tagen beginnt er bei 0. Der Collector rechnet
// die Uptime heute aus LastBootUpTime, ältere/andere Quellen tun das nicht.
const UPTIME_WRAP_S = 4294967.296;
// Ein Softwarelauf schreibt höchstens so viele Zeilen (erster Lauf nach einer Neuinstallation o. Ä.).
const MAX_SOFTWARE_EVENTS = 300;
const SUMMARY_MAX = 200;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function clean(value, max = 200) {
  // eslint-disable-next-line no-control-regex
  const s = String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…` : s;
}

function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function ms(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v === "string" && v) return Date.parse(v);
  return NaN;
}

const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

function eventsAllowed(agent) {
  return Boolean(agent && agent.status === "active" && !agent.approval_pending_at);
}

function event(kind, summary, detail, at) {
  return { kind, summary: clean(summary, SUMMARY_MAX), detail, ...(at ? { at } : {}) };
}

// --- Software ------------------------------------------------------------------------------------

// Einträge { name, version, publisher, key? }: key ist der normalisierte Name (software-inventory.nameKey,
// in der Datenbank name_key) — „Firefox 130 (x64 de)" und „Firefox 131 (x64 de)" sind dasselbe Programm.
function normSoftware(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const s of list) {
    if (!isObj(s)) continue;
    const name = clean(s.name, 255);
    if (!name) continue;
    const version = clean(s.version, 80);
    if (seen.has(`${name}|${version}`)) continue;
    seen.add(`${name}|${version}`);
    const key = clean(s.key, 120) || name.toLowerCase();
    out.push({ name, version, publisher: clean(s.publisher, 200), key });
  }
  return out;
}

const withVersion = (name, version) => (version ? `${name} ${version}` : name);
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0);

// Alter gegen neuen Bestand. Erste Meldung (alter Bestand leer) und eine leere neue Liste (Abfrage
// gescheitert, nicht „alles deinstalliert") ergeben keine Ereignisse.
function diffSoftware(oldList, newList) {
  try {
    const before = normSoftware(oldList);
    const after = normSoftware(newList);
    if (!before.length || !after.length) return [];
    const group = (list) => {
      const m = new Map();
      for (const s of list) {
        if (!m.has(s.key)) m.set(s.key, []);
        m.get(s.key).push(s);
      }
      return m;
    };
    const o = group(before);
    const n = group(after);
    const keys = [...new Set([...o.keys(), ...n.keys()])].sort();
    const out = [];
    for (const key of keys) {
      let olds = o.get(key) || [];
      let news = n.get(key) || [];
      // Genau gleiche Einträge (Name und Version) fallen heraus.
      const exact = new Set(olds.map((s) => `${s.name}|${s.version}`));
      const kept = new Set(news.map((s) => `${s.name}|${s.version}`));
      olds = olds.filter((s) => !kept.has(`${s.name}|${s.version}`)).sort(byName);
      news = news.filter((s) => !exact.has(`${s.name}|${s.version}`)).sort(byName);
      const pairs = Math.min(olds.length, news.length);
      for (let i = 0; i < pairs; i++) {
        const a = olds[i];
        const b = news[i];
        if (a.version === b.version) continue; // nur der Name änderte sich (Sprach-/Architekturzusatz)
        out.push(event("software.updated", `Programm aktualisiert: ${b.name} ${a.version || "?"} → ${b.version || "?"}`,
          { name: b.name, version: b.version, publisher: b.publisher || a.publisher, from: a.version }));
      }
      for (const a of olds.slice(pairs)) {
        out.push(event("software.removed", `Programm entfernt: ${withVersion(a.name, a.version)}`, { name: a.name, version: a.version, publisher: a.publisher }));
      }
      for (const b of news.slice(pairs)) {
        out.push(event("software.installed", `Programm installiert: ${withVersion(b.name, b.version)}`, { name: b.name, version: b.version, publisher: b.publisher }));
      }
    }
    return out.slice(0, MAX_SOFTWARE_EVENTS);
  } catch {
    return [];
  }
}

// --- Hardware ------------------------------------------------------------------------------------

const HW_TEXT = { manufacturer: "Hersteller", model: "Modell", serial: "Seriennummer" };
const gb = (v) => `${Math.round(v)} GB`;

function normDisks(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const d of list.slice(0, 16)) {
    if (!isObj(d)) continue;
    const drive = clean(d.drive, 20).toUpperCase();
    const totalGb = num(d.totalGb);
    if (!drive || totalGb === null || totalGb <= 0 || seen.has(drive)) continue;
    seen.add(drive);
    out.push({ drive, totalGb });
  }
  return out;
}

// old/neu: { memGb?, disks?, manufacturer?, model?, serial? } — verglichen wird nur, was BEIDE Seiten
// melden. Laufwerke: erst ab der zweiten Liste (eine leere alte Liste ist „noch nie gemeldet").
function diffHardware(oldState, newState) {
  try {
    if (!isObj(oldState) || !isObj(newState)) return [];
    const out = [];
    const a = num(oldState.memGb);
    const b = num(newState.memGb);
    if (a !== null && b !== null && a > 0 && b > 0 && Math.round(a) !== Math.round(b)) {
      out.push(event("hardware.changed", `Hardware geändert: Arbeitsspeicher ${gb(a)} → ${gb(b)}`,
        { field: "memory", label: "Arbeitsspeicher", from: gb(a), to: gb(b) }));
    }
    const od = normDisks(oldState.disks);
    const nd = normDisks(newState.disks);
    if (od.length && nd.length) {
      const nm = new Map(nd.map((d) => [d.drive, d]));
      const om = new Map(od.map((d) => [d.drive, d]));
      for (const d of od) {
        const x = nm.get(d.drive);
        if (!x) {
          out.push(event("hardware.changed", `Hardware geändert: Laufwerk ${d.drive} entfernt`,
            { field: "disk", label: "Laufwerk", from: `${d.drive} ${gb(d.totalGb)}`, to: "" }));
        } else if (Math.abs(x.totalGb - d.totalGb) > Math.max(1, 0.02 * Math.max(x.totalGb, d.totalGb))) {
          out.push(event("hardware.changed", `Hardware geändert: Laufwerk ${d.drive} ${gb(d.totalGb)} → ${gb(x.totalGb)}`,
            { field: "disk", label: "Laufwerk", from: `${d.drive} ${gb(d.totalGb)}`, to: `${d.drive} ${gb(x.totalGb)}` }));
        }
      }
      for (const x of nd) {
        if (om.has(x.drive)) continue;
        out.push(event("hardware.changed", `Hardware geändert: Laufwerk ${x.drive} hinzugekommen (${gb(x.totalGb)})`,
          { field: "disk", label: "Laufwerk", from: "", to: `${x.drive} ${gb(x.totalGb)}` }));
      }
    }
    for (const field of ["manufacturer", "model", "serial"]) {
      const from = clean(oldState[field], 120);
      const to = clean(newState[field], 120);
      if (!from || !to || same(from, to)) continue;
      out.push(event("hardware.changed", `Hardware geändert: ${HW_TEXT[field]} ${from} → ${to}`, { field, label: HW_TEXT[field], from, to }));
    }
    out.push(...diffHardwareLists(oldState, newState));
    return out;
  } catch {
    return [];
  }
}

// Inventar-Tiefe (Agent 2.9): Speicherriegel, physische Platten, Monitore als Listen von Fingerabdrücken
// {key, text} (lib/hardware-inventory.js eventLists). Verglichen wird nur, wenn BEIDE Stände die Liste haben —
// der erste Stand eines 2.9-Agenten merkt nur. Höchstens MAX_LIST_EVENTS Ereignisse je Inventar, der Rest als
// eine Sammelzeile.
const LIST_TEXT = {
  ram: { label: "Speicherriegel", added: "eingebaut", removed: "entfernt" },
  pdisks: { label: "Platte", added: "eingebaut", removed: "entfernt" },
  monitors: { label: "Monitor", added: "angeschlossen", removed: "entfernt" },
};
const MAX_LIST_EVENTS = 10;
function fingerprints(list) {
  if (!Array.isArray(list)) return null;
  return list.filter((x) => isObj(x) && typeof x.key === "string" && x.key).slice(0, 64)
    .map((x) => ({ key: clean(x.key, 300).toLowerCase(), text: clean(x.text, 160) }));
}
function diffHardwareLists(oldState, newState) {
  const out = [];
  let more = 0;
  for (const field of Object.keys(LIST_TEXT)) {
    const a = fingerprints(oldState[field]);
    const b = fingerprints(newState[field]);
    if (!a || !b) continue;
    const count = (xs) => xs.reduce((m, x) => m.set(x.key, (m.get(x.key) || 0) + 1), new Map());
    const ca = count(a);
    const cb = count(b);
    const t = LIST_TEXT[field];
    const changes = [];
    for (const x of b) {
      if ((ca.get(x.key) || 0) > 0) ca.set(x.key, ca.get(x.key) - 1);
      else changes.push({ kind: "added", text: x.text });
    }
    for (const x of a) {
      if ((cb.get(x.key) || 0) > 0) cb.set(x.key, cb.get(x.key) - 1);
      else changes.push({ kind: "removed", text: x.text });
    }
    for (const c of changes) {
      if (out.length >= MAX_LIST_EVENTS) { more++; continue; }
      out.push(event("hardware.changed", `Hardware geändert: ${t.label} ${t[c.kind]} (${c.text})`,
        { field, label: t.label, from: c.kind === "removed" ? c.text : "", to: c.kind === "added" ? c.text : "" }));
    }
  }
  if (more) out.push(event("hardware.changed", `Hardware geändert: ${more} weitere Änderungen an Speicherriegeln, Platten oder Monitoren`, { field: "lists", label: "weitere", count: more }));
  return out;
}

// --- Neustart ------------------------------------------------------------------------------------

function durationText(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} Min.`;
  if (s < 86400) return `${Math.round(s / 3600)} Std.`;
  const d = Math.round(s / 86400);
  return d === 1 ? "1 Tag" : `${d} Tage`;
}

// prevUptime/uptime in Sekunden, prevAt/now Zeitpunkte der Messungen (korrigierte Sammelzeit).
// Neustart = der Startzeitpunkt (Zeit − Uptime) liegt deutlich nach dem bisherigen UND nach der
// vorigen Messung. So zählen Messrauschen (± 120 s), die Sommerzeit-Umstellung (die Uptime aus
// LastBootUpTime springt um eine Stunde, der Start läge VOR der vorigen Messung) und ein
// Zähler-Wrap (2^32 ms) nicht. at = jetzt − Uptime.
function detectReboot(prevUptime, prevAt, uptime, now) {
  try {
    if (typeof prevUptime !== "number" || typeof uptime !== "number") return null;
    const p = num(prevUptime);
    const u = num(uptime);
    if (p === null || u === null || p < 0 || u < 0) return null;
    const pa = ms(prevAt);
    const n = ms(now);
    if (!Number.isFinite(pa) || !Number.isFinite(n) || n <= pa) return null;
    const expected = p + (n - pa) / 1000;
    if (expected >= UPTIME_WRAP_S && Math.abs(u - (expected - UPTIME_WRAP_S)) <= REBOOT_TOLERANCE_S) return null;
    const prevBoot = pa / 1000 - p;
    const boot = n / 1000 - u;
    if (boot - prevBoot <= REBOOT_TOLERANCE_S) return null;
    if (boot < pa / 1000 - REBOOT_TOLERANCE_S) return null;
    const at = new Date(Math.round(boot * 1000));
    return event("device.rebooted", `Neustart erkannt (lief davor mindestens ${durationText(p)})`,
      { uptimeSeconds: Math.round(u), previousUptimeSeconds: Math.round(p) }, at);
  } catch {
    return null;
  }
}

// --- Identität -----------------------------------------------------------------------------------

function ipv4List(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const raw of list.slice(0, 64)) {
    const ip = clean(raw, 45);
    if (!/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip)) continue;
    if (ip.split(".").some((x) => Number(x) > 255)) continue;
    if (ip.startsWith("127.") || ip.startsWith("169.254.") || ip === "0.0.0.0") continue;
    out.add(ip);
  }
  return [...out].sort().slice(0, 10);
}

const VM_MARKERS = /virtual machine|vmware|virtualbox|kvm|qemu|xen|hyper-v/i;
function inventoryState(payload) {
  const srv = isObj(payload) && isObj(payload.server) ? payload.server : {};
  const str = (v, max) => (typeof v === "string" ? clean(v, max) : "");
  const state = {
    hostname: str(srv.hostname, 200),
    ips: ipv4List(srv.ipAddresses),
    os: str(srv.os, 200),
    domain: str(srv.domain, 200),
    manufacturer: str(srv.manufacturer, 120),
    model: str(srv.model, 120),
    serial: str(srv.serialNumber, 120),
  };
  // Agent 2.9: Fingerabdrücke aus dem (im Eingang schon bereinigten) Block hardware. Monitore nicht bei
  // Notebooks — die wechseln mit der Dockingstation täglich und füllten die Zeitleiste mit Rauschen.
  // Speicherriegel nicht bei virtuellen Maschinen: es gibt keine, und dynamischer Arbeitsspeicher (Hyper-V) meldet
  // nach jedem Neustart andere „Riegel“ (Merkmale wie SystemCollector.DeriveDeviceType).
  if (isObj(payload) && isObj(payload.hardware)) {
    const lists = require("./hardware-inventory").eventLists(payload.hardware);
    if (/notebook/i.test(str(srv.deviceType, 60))) delete lists.monitors;
    if (/^vm$/i.test(str(srv.deviceType, 60)) || VM_MARKERS.test(`${state.manufacturer} ${state.model}`)) delete lists.ram;
    Object.assign(state, lists);
  }
  return state;
}

const ipText = (list) => (list.length ? list.join(", ") : "keine");

function diffIdentity(oldState, newState) {
  try {
    if (!isObj(oldState) || !isObj(newState)) return [];
    const out = [];
    const oh = clean(oldState.hostname, 200);
    const nh = clean(newState.hostname, 200);
    if (oh && nh && !same(oh, nh)) out.push(event("device.renamed", `Gerätename geändert: ${oh} → ${nh}`, { from: oh, to: nh }));
    const oi = ipv4List(oldState.ips);
    const ni = ipv4List(newState.ips);
    if (oi.length && ni.length && oi.join(",") !== ni.join(",")) {
      out.push(event("device.ip_changed", `IP-Adresse geändert: ${ipText(oi)} → ${ipText(ni)}`, { from: oi.slice(0, 5), to: ni.slice(0, 5) }));
    }
    const oo = clean(oldState.os, 200);
    const no = clean(newState.os, 200);
    if (oo && no && !same(oo, no)) out.push(event("device.os_changed", `Betriebssystem geändert: ${oo} → ${no}`, { from: oo, to: no }));
    if (typeof oldState.domain === "string" && typeof newState.domain === "string" && !same(oldState.domain, newState.domain)) {
      const od = clean(oldState.domain, 200);
      const nd = clean(newState.domain, 200);
      const show = (d) => d || "keine (Arbeitsgruppe)";
      out.push(event("device.domain_changed", `Domäne geändert: ${show(od)} → ${show(nd)}`, { from: od, to: nd }));
    }
    return out;
  } catch {
    return [];
  }
}

function evaluateInventory(prevState, payload) {
  const state = inventoryState(payload);
  if (!isObj(prevState)) return { state, events: [] };
  const events = [...diffIdentity(prevState, state), ...diffHardware(prevState, state)];
  // Fehlt eine Liste im neuen Inventar (Teil nicht lesbar, Agent vor 2.9, --skip hardware), bleibt die gemerkte
  // stehen — sonst ginge die nächste echte Änderung verloren.
  for (const k of Object.keys(LIST_TEXT)) {
    if (!Array.isArray(state[k]) && Array.isArray(prevState[k])) state[k] = prevState[k];
  }
  return { state, events };
}

// --- Messwerte -----------------------------------------------------------------------------------

function diffUser(prevUser, user) {
  if (typeof prevUser !== "string" || typeof user !== "string") return null;
  const a = clean(prevUser, 200);
  const b = clean(user, 200);
  if (same(a, b)) return null;
  const show = (u) => u || "niemand angemeldet";
  return event("user.changed", `Angemeldeter Benutzer: ${show(a)} → ${show(b)}`, { from: a, to: b });
}

// prevState = rmm_agents.event_metrics_state, m = Messpaket, atIso = korrigierte Sammelzeit.
// Ergebnis { state, events }; state null = nichts schreiben (nachgereichtes älteres Paket).
// Fehlt ein Wert im Paket, bleibt der gemerkte stehen (Uptime samt ihrem Zeitpunkt).
function evaluateMetrics(prevState, m, atIso) {
  try {
    let atMs = ms(atIso);
    if (!Number.isFinite(atMs)) atMs = Date.now();
    const at = new Date(atMs).toISOString();
    const prev = isObj(prevState) ? prevState : null;
    if (prev && Number.isFinite(ms(prev.at)) && ms(prev.at) > atMs) return { state: null, events: [] };
    const p = isObj(m) ? m : {};
    const uptime = num(p.uptimeSeconds);
    const up = uptime !== null && uptime >= 0 && typeof p.uptimeSeconds === "number" ? uptime : null;
    const user = typeof p.loggedOnUser === "string" ? clean(p.loggedOnUser, 200) : undefined;
    const memRaw = typeof p.memTotalGb === "number" ? num(p.memTotalGb) : null;
    const memGb = memRaw !== null && memRaw > 0 ? memRaw : null;
    const disks = normDisks(p.disks);
    const state = {
      at,
      uptime: up !== null ? up : prev && typeof prev.uptime === "number" ? prev.uptime : null,
      uptimeAt: up !== null ? at : prev && typeof prev.uptimeAt === "string" ? prev.uptimeAt : null,
      user: user !== undefined ? user : prev && typeof prev.user === "string" ? prev.user : null,
      memGb: memGb !== null ? memGb : prev && typeof prev.memGb === "number" ? prev.memGb : null,
      disks: disks.length ? disks : prev ? normDisks(prev.disks) : [],
    };
    if (!prev) return { state, events: [] };
    const events = [];
    if (up !== null) {
      const r = detectReboot(prev.uptime, prev.uptimeAt, up, atMs);
      if (r) events.push(r);
    }
    if (user !== undefined) {
      const u = diffUser(prev.user, user);
      if (u) events.push(u);
    }
    events.push(...diffHardware({ memGb: prev.memGb, disks: prev.disks }, { memGb, disks }));
    return { state, events };
  } catch {
    return { state: null, events: [] };
  }
}

// --- Agent ---------------------------------------------------------------------------------------

function agentInstalled(version, { reinstall = false } = {}) {
  const v = clean(version, 40);
  const what = reinstall ? "Agent neu installiert" : "Agent installiert";
  return event("agent.installed", v ? `${what} (Version ${v})` : what, { version: v, reinstall: Boolean(reinstall) });
}

function agentUpdated(from, to) {
  const a = clean(from, 40);
  const b = clean(to, 40);
  if (!a || !b || a === b) return null;
  return event("agent.updated", `Agent aktualisiert: ${a} → ${b}`, { from: a, to: b });
}

// --- Datenbank -----------------------------------------------------------------------------------

// Ereignisse → Zeilen (unbekannte Arten fallen weg). at fehlt → jetzt.
function rowsFor(events, now = new Date()) {
  const fallback = new Date(ms(now) || Date.now()).toISOString();
  const out = [];
  for (const e of Array.isArray(events) ? events : []) {
    if (!isObj(e) || !KIND_SET.has(e.kind)) continue;
    const t = ms(e.at);
    out.push({
      kind: e.kind,
      at: Number.isFinite(t) ? new Date(t).toISOString() : fallback,
      summary: clean(e.summary, SUMMARY_MAX).slice(0, SUMMARY_MAX),
      detail: JSON.stringify(isObj(e.detail) ? e.detail : {}),
    });
  }
  return out;
}

// Eine Anweisung je Lauf (unnest), egal wie viele Ereignisse. db = Pool oder Transaktions-Client.
async function insertEvents(db, agent, events, { now = new Date() } = {}) {
  const rows = rowsFor(events, now);
  if (!rows.length || !agent || !Number.isInteger(Number(agent.id)) || !agent.customer_id) return 0;
  await db.query(
    `INSERT INTO rmm_device_events (agent_id, general_device_id, customer_id, kind, at, summary, detail)
     SELECT $1, $2, $3, x.k, x.t, x.s, x.d::jsonb
       FROM unnest($4::text[], $5::timestamptz[], $6::text[], $7::text[]) AS x(k, t, s, d)`,
    [agent.id, agent.general_device_id || null, agent.customer_id,
      rows.map((r) => r.kind), rows.map((r) => r.at), rows.map((r) => r.summary), rows.map((r) => r.detail)]);
  return rows.length;
}

// Nach außen (Katalog) — über doku-events.js, wirft nie. Aufrufen NACH dem Festschreiben.
async function publish(pool, agent, events) {
  try {
    if (!events || !events.some((e) => EXTERNAL_KINDS.includes(e.kind))) return 0;
    return await require("./doku-events").fromDeviceEvents(pool, agent, events);
  } catch {
    return 0;
  }
}

// Schreiben und veröffentlichen außerhalb einer Transaktion (Inventar, Messwerte, Herzschlag).
// Wirft nie: ein Fehler hier darf den Eingang des Agenten nicht scheitern lassen.
async function record(pool, agent, events, opts = {}) {
  try {
    if (!eventsAllowed(agent) || !Array.isArray(events) || !events.length) return 0;
    const n = await insertEvents(pool, agent, events, opts);
    if (n) await publish(pool, agent, events);
    return n;
  } catch (err) {
    console.warn(`doku: Geräte-Ereignisse von Agent ${agent && agent.id} nicht gespeichert:`, err.message);
    return 0;
  }
}

module.exports = {
  KINDS, EXTERNAL_KINDS, CATEGORY, REBOOT_TOLERANCE_S, UPTIME_WRAP_S, MAX_SOFTWARE_EVENTS, SUMMARY_MAX,
  eventsAllowed, diffSoftware, diffHardware, detectReboot, diffIdentity, diffUser, inventoryState, evaluateInventory, evaluateMetrics,
  agentInstalled, agentUpdated, rowsFor, insertEvents, publish, record,
};
