// Köderdateien (Paket H4 „Grundschutz-2“, Agent 2.8) — der reine Teil: der Richtlinienblock `canary`
// für den Agenten, die ablehnende Prüfung von Pfaden und Adressen, die Meldung des Agenten bereinigen
// und die Wörter für Ereignis und Isolierung. Datenbank: lib/canary-store.js.
//
// Idee (agent/README.md §2.8 „Köderdateien“): ein paar unauffällige Dateien mit verlockenden Namen in den
// Dokumenten. Kein Mensch hat einen Grund, sie zu ändern; eine Verschlüsselungssoftware fasst sie als
// erste an. Ändert, verschiebt oder löscht etwas eine davon, meldet der Agent sofort (POST
// /api/agent/v1/help mit kind "canary") und isoliert auf Wunsch das Gerät — erst bei eindeutigem Bild
// (zwei verschiedene Köder binnen 10 min), nur nach angekommener Meldung. Aufheben nur vom Server.
//
// Die Grenzen hier sind dieselben wie im Agenten (Core/CanaryLogic.cs, CanaryConfig.Parse): der Agent
// liest den Block ablehnend und fiele bei einem Wert außerhalb still auf die Vorgabe zurück — deshalb
// lehnt doku solche Werte schon beim Speichern ab, statt sie zu speichern.
"use strict";

const MAX_COUNT = 6;              // CanaryConfig.MaxCount — es gibt sechs Vorlagen
const MAX_PATHS = 10;             // CanaryConfig.MaxPaths
const MAX_HOSTS = 10;             // der Agent nimmt höchstens zehn Adressen
const MAX_DELAY_SECONDS = 900;    // isolateDelaySeconds 0–900
const MAX_DEADMAN_HOURS = 168;    // = lib/incidents.js DEADMAN_MAX_HOURS
const DEFAULT_COUNT = 3;
const DEFAULT_DEADMAN_HOURS = 24; // = lib/incidents.js DEADMAN_DEFAULT_HOURS
const PATH_MIN = 3;
const PATH_MAX = 240;

// Gleich wie lib/incidents.js (HOST_RE/IPV4_RE) und CanaryConfig im Agenten; canary.test.js hält das fest.
// Hier eigene Kopie, weil policies.js (rein, ohne Abhängigkeiten) dieses Modul lädt.
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

const EVENTS = {
  modified: "geändert",
  renamed: "umbenannt oder verschoben",
  deleted: "gelöscht",
  unknown: "ausgelöst",
};

// Zustand der Isolierung laut Agent. sign: Zeichen neben dem Wort (Status nie nur per Farbe).
const ISOLATION = {
  none: { word: "nur gemeldet", sign: "!" },
  waiting: { word: "Isolierung wartet auf einen zweiten Köder", sign: "…" },
  pending: { word: "Isolierung läuft", sign: "…" },
  isolated: { word: "isoliert durch Köder", sign: "✕" },
  failed: { word: "Isolierung gescheitert", sign: "✕" },
  skipped: { word: "war schon isoliert", sign: "✕" },
  aborted: { word: "Isolierung abgebrochen", sign: "!" },
};

const ACTIONS = { alert: "nur melden", isolate: "melden und Gerät isolieren" };

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// Text aus der Meldung: Steuerzeichen raus, Ränder weg, gekappt. Nie mehr als die Anzeige braucht.
function clean(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

function intIn(v, min, max) {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

// --- Pfade und Adressen ------------------------------------------------------------------------------

// Wie CanaryConfig.ValidPath: absoluter lokaler Pfad (Laufwerk) oder einer, der mit %VARIABLE% beginnt
// (löst der Agent auf dem Gerät auf und prüft dann noch einmal). Keine Freigaben, keine Platzhalter,
// kein "..". Liefert den bereinigten Pfad (ohne abschließenden Backslash) oder null.
function validPath(raw) {
  const p = String(raw == null ? "" : raw).trim().replace(/\\+$/, "");
  if (p.length < PATH_MIN || p.length > PATH_MAX) return null;
  if (/[\u0000-\u001f*?"<>|]/.test(p)) return null;
  if (p.replace(/\//g, "\\").split("\\").some((seg) => seg === "..")) return null;
  if (/^[A-Za-z]:\\/.test(p)) return p;
  if (/^%[A-Za-z_][A-Za-z0-9_]{0,40}%(\\|$)/.test(p)) return p;
  return null;
}

// Warum ein Pfad nicht geht — für die Fehlermeldung beim Speichern. null = in Ordnung.
function pathProblem(raw) {
  const p = String(raw == null ? "" : raw).trim().replace(/\\+$/, "");
  if (validPath(p)) return null;
  if (/^(\\\\|\/\/)/.test(p)) return "Netzwerkfreigaben gehen nicht, nur lokale Ordner";
  if (/[*?]/.test(p)) return "Platzhalter wie * oder ? gehen nicht";
  if (/[\u0000-\u001f"<>|]/.test(p)) return "enthält ein Zeichen, das in Windows-Pfaden nicht vorkommt";
  if (p.replace(/\//g, "\\").split("\\").some((seg) => seg === "..")) return "„..“ ist nicht erlaubt";
  if (p.length > PATH_MAX) return `zu lang (höchstens ${PATH_MAX} Zeichen)`;
  return "kein lokaler Ordner — so beginnen: D:\\… oder %PUBLIC%\\…";
}

function normHost(raw) {
  const h = String(raw == null ? "" : raw).trim().toLowerCase();
  return HOST_RE.test(h) || IPV4_RE.test(h) ? h : null;
}

const uniqueCi = (list) => [...new Map(list.map((x) => [x.toLowerCase(), x])).values()];

// Ablehnende Prüfung einer Pfadliste (policies.validateLayer, Typ "pathlist"). Liefert {value} oder {error}.
function checkPaths(value, label = "Ordner") {
  if (!Array.isArray(value)) return { error: `${label}: Liste von Ordnern erwartet.` };
  if (value.length > MAX_PATHS) return { error: `${label}: höchstens ${MAX_PATHS} Ordner.` };
  const out = [];
  for (const raw of value) {
    if (typeof raw !== "string") return { error: `${label}: Ordner als Text erwartet.` };
    const why = pathProblem(raw);
    if (why) return { error: `${label}: „${String(raw).trim().slice(0, 80)}“ — ${why}.` };
    out.push(validPath(raw));
  }
  return { value: uniqueCi(out) };
}

// Ablehnende Prüfung einer Adressliste (Typ "hostlist"). Liefert {value} oder {error}.
function checkHosts(value, label = "Adressen") {
  if (!Array.isArray(value)) return { error: `${label}: Liste von Adressen erwartet.` };
  if (value.length > MAX_HOSTS) return { error: `${label}: höchstens ${MAX_HOSTS} Adressen.` };
  const out = [];
  for (const raw of value) {
    const h = typeof raw === "string" ? normHost(raw) : null;
    if (!h) return { error: `${label}: „${String(raw).trim().slice(0, 60)}“ ist kein Hostname und keine IPv4-Adresse.` };
    out.push(h);
  }
  return { value: [...new Set(out)] };
}

// --- Block für den Agenten -----------------------------------------------------------------------------

// Erreichbar beim Isolieren: dieselbe Liste wie im Vorfall-Modus (lib/incidents.js allowHosts: eigener
// Server, MeshCentral, INCIDENT_ALLOW_HOSTS) plus die Adressen aus der Richtlinie, höchstens zehn.
// Erst beim Aufruf geladen: incidents.js hängt über command-guard an policy-store und damit an
// policies.js, das dieses Modul lädt.
function allowHostsFor(own, env) {
  let base = [];
  try {
    base = require("./incidents").allowHosts(env || {}).hosts || [];
  } catch {
    base = [];
  }
  return [...new Set([...base, ...own])].slice(0, MAX_HOSTS);
}

function clampInt(v, min, max, fallback) {
  return typeof v === "number" && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

// Der Block `canary` im Heartbeat (policies.agentView) aus den effektiven Werten der Richtlinie.
// Feldnamen genau wie im Agenten: {enabled, action, count, paths, isolateDelaySeconds, allowHosts,
// deadmanHours}.
function agentBlock(values, env = process.env) {
  const v = values || {};
  const paths = uniqueCi((Array.isArray(v.canaryPaths) ? v.canaryPaths : []).map(validPath).filter(Boolean)).slice(0, MAX_PATHS);
  const own = (Array.isArray(v.canaryAllowHosts) ? v.canaryAllowHosts : []).map(normHost).filter(Boolean);
  return {
    enabled: v.canaryEnabled === true,
    action: v.canaryAction === "isolate" ? "isolate" : "alert",
    count: clampInt(v.canaryCount, 1, MAX_COUNT, DEFAULT_COUNT),
    paths,
    isolateDelaySeconds: clampInt(v.canaryIsolateDelaySeconds, 0, MAX_DELAY_SECONDS, 0),
    allowHosts: allowHostsFor(own, env),
    deadmanHours: clampInt(v.canaryDeadmanHours, 0, MAX_DEADMAN_HOURS, DEFAULT_DEADMAN_HOURS),
  };
}

// Kurzfassung für Menschen: „an — nur melden“ / „an — melden und Gerät isolieren“ / „aus“.
function policyText(values) {
  const v = values || {};
  if (v.canaryEnabled !== true) return "aus";
  return `an — ${ACTIONS[v.canaryAction === "isolate" ? "isolate" : "alert"]}`;
}

// --- Meldung des Agenten ---------------------------------------------------------------------------------

// body: { user, text, kind: "canary", canary: { event, path, newPath?, at, process?, pid?, loggedOnUser,
// hits, action, isolation, isolateInSeconds?, detail? } } (CanaryReport.Body im Agenten).
// Nachsichtig: auch eine unvollständige Meldung wird ein Treffer (nichts darf verloren gehen) —
// Unbekanntes wird zu "unknown"/"none", Texte werden bereinigt und gekappt.
function normalizeReport(body, { now = Date.now() } = {}) {
  const b = isObj(body) ? body : {};
  const c = isObj(b.canary) ? b.canary : {};
  const t = typeof c.at === "string" ? Date.parse(c.at) : NaN;
  // Zeit laut Agent nur, wenn plausibel (nicht über 10 min in der Zukunft, nicht älter als 7 Tage —
  // der Agent meldet höchstens eine Stunde lang nach). Sonst zählt der Empfang.
  const at = Number.isFinite(t) && t <= Number(now) + 10 * 60000 && t >= Number(now) - 7 * 86400000 ? new Date(t).toISOString() : null;
  const hits = intIn(c.hits, 0, 1000000);
  return {
    structured: isObj(b.canary),
    event: typeof c.event === "string" && hasOwn(EVENTS, c.event) ? c.event : "unknown",
    path: clean(c.path, 300),
    newPath: clean(c.newPath, 300),
    at,
    process: clean(c.process, 120),
    pid: intIn(c.pid, 0, 2147483647),
    user: clean(c.loggedOnUser, 100),
    hits: hits === null ? 1 : hits,
    action: c.action === "isolate" ? "isolate" : "alert",
    isolation: typeof c.isolation === "string" && hasOwn(ISOLATION, c.isolation) ? c.isolation : "none",
    isolateInSeconds: intIn(c.isolateInSeconds, 0, MAX_DELAY_SECONDS),
    detail: clean(c.detail, 300),
    text: clean(b.text, 500),
  };
}

// Dateiname aus einem Windows-Pfad (für Ereignis und Überschriften — der ganze Pfad kann einen
// Benutzernamen enthalten).
function fileName(path) {
  const parts = String(path || "").split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

// „!Archiv_Rechnungen_2023.xlsx geändert“ bzw. „… umbenannt oder verschoben → D:\…“
function hitHeadline(hit) {
  const name = fileName(hit.path) || "Köderdatei";
  return `${name} ${EVENTS[hit.event] || EVENTS.unknown}`;
}

// Zustand der Isolierung als Wort, mit Bedenkzeit.
function isolationText(hit) {
  if (hit.action !== "isolate" && hit.isolation === "none") return ACTIONS.alert;
  if (hit.isolation === "pending" && hit.isolateInSeconds) return `Isolierung in ${hit.isolateInSeconds} s`;
  return (ISOLATION[hit.isolation] || ISOLATION.none).word;
}

const AGENT_STATE_NOTE = {
  quarantined: "Der Agent steht in Quarantäne — gemeldet wird trotzdem.",
  pending: "Der Agent wartet noch auf Freigabe (unbestätigtes Gerät) — Meldung trotzdem ernst nehmen.",
};

// Titel des Vorfall-Alarms. Beginnt immer mit TITLE_PREFIX.
const TITLE_PREFIX = "Köderdatei ausgelöst";
function alertTitle(isolation) {
  if (isolation === "isolated" || isolation === "skipped") return `${TITLE_PREFIX}: Gerät isoliert`;
  if (isolation === "failed") return `${TITLE_PREFIX}: Isolierung gescheitert`;
  return `${TITLE_PREFIX}: Ransomware-Verdacht`;
}

// Text des Alarms (Benachrichtigung, Arbeitsliste). ctx: { deviceName, totalHits, agentState, linked,
// incidentUrl }.
function alertDetail(hit, { deviceName = "", totalHits = 0, agentState = "active", linked = true, incidentUrl = "" } = {}) {
  const lines = [
    `${hitHeadline(hit)}${hit.newPath ? ` → ${hit.newPath}` : ""} auf ${deviceName || "dem Gerät"}${hit.path ? ` (${hit.path})` : ""}.`,
    `Prozess: ${hit.process || "unbekannt"}${hit.pid !== null && hit.pid !== undefined ? ` (PID ${hit.pid})` : ""}; Benutzer: ${hit.user || "niemand angemeldet"}.`,
    totalHits > 0 ? `Treffer bisher: ${totalHits}.` : "",
    `Aktion: ${isolationText(hit)}.`,
    hit.detail ? `Agent: ${hit.detail}` : "",
    AGENT_STATE_NOTE[agentState] || "",
    linked ? "" : "Der Agent ist keinem Doku-Gerät zugeordnet.",
    incidentUrl ? `Vorfall mit Zeitleiste: ${incidentUrl}` : "",
    "Nächster Schritt: Gerät prüfen. Ransomware-Verdacht → im Vorfall isolieren und Beweise sichern; Fehlalarm → Vorfall mit Ergebnis abschließen.",
  ];
  return lines.filter(Boolean).join("\n").slice(0, 2000);
}

// Zeile aus rmm_canary_hits → dieselbe Form wie normalizeReport (für die Texte oben).
function rowToHit(r) {
  return {
    event: r.event, path: r.path || "", newPath: r.new_path || "", at: r.at || null, process: r.process || "",
    pid: r.pid === null || r.pid === undefined ? null : Number(r.pid), user: r.logged_on_user || "", hits: Number(r.hits) || 0,
    action: r.action || "alert", isolation: r.isolation || "none", isolateInSeconds: r.isolate_in_seconds ?? null, detail: r.detail || "",
  };
}

// Eintrag der Vorfall-Zeitleiste (lib/incidents.js buildTimeline). hits 0 ist eine reine Zustandsmeldung
// zur Isolierung, kein neuer Treffer.
function timelineText(r) {
  const hit = rowToHit(r);
  const status = hit.hits === 0;
  const title = status ? `Köderdatei: ${isolationText(hit)}` : `Köderdatei ${EVENTS[hit.event] || EVENTS.unknown}: ${fileName(hit.path) || "unbekannt"}`;
  const detail = [
    hit.path ? `${hit.path}${hit.newPath ? ` → ${hit.newPath}` : ""}` : "",
    status ? "" : `Prozess: ${hit.process || "unbekannt"}${hit.pid !== null ? ` (PID ${hit.pid})` : ""}; Benutzer: ${hit.user || "niemand angemeldet"}${hit.hits > 1 ? `; Treffer: ${hit.hits}` : ""}`,
    status ? "" : `Aktion: ${isolationText(hit)}`,
    hit.detail ? `Agent: ${hit.detail}` : "",
  ].filter(Boolean).join("\n");
  return { title, detail };
}

module.exports = {
  MAX_COUNT, MAX_PATHS, MAX_HOSTS, MAX_DELAY_SECONDS, MAX_DEADMAN_HOURS, DEFAULT_COUNT, DEFAULT_DEADMAN_HOURS,
  HOST_RE, IPV4_RE, EVENTS, ISOLATION, ACTIONS, TITLE_PREFIX, AGENT_STATE_NOTE,
  validPath, pathProblem, normHost, checkPaths, checkHosts,
  agentBlock, policyText, allowHostsFor,
  normalizeReport, fileName, hitHeadline, isolationText, alertTitle, alertDetail, rowToHit, timelineText,
};
