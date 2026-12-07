// The original fixed, code-defined check of this stack's own services — never derived from user
// input, so it needs none of lib/ssrf.js's guard (see server.js's original header comment, kept
// below). Now just one more "kind" of monitor feeding the same monitors/checks_raw tables, but
// the list of which services exist is still hardcoded here, not editable via the UI.
const { serviceFetch, hasOwnKey } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const INTERNAL_SERVICES = [
  { name: "dashboard", label: "dashboard", url: "http://dashboard:80/" },
  { name: "authbrand", label: "auth (Login-UI)", url: "http://authbrand:80/" },
  { name: "shared", label: "shared (Design-Tokens)", url: "http://shared:80/tokens.css" },
  { name: "know", label: "know", url: "http://know:3000/readyz" },
  { name: "doku", label: "doku", url: "http://doku:3000/readyz" },
  { name: "convert", label: "convert", url: "http://convert:3000/healthz" },
  { name: "lookup", label: "lookup", url: "http://lookup:3000/healthz" },
  { name: "speak", label: "speak", url: "http://speak:3000/healthz" },
  { name: "pass", label: "pass", url: "http://pass:3000/healthz" },
  { name: "share", label: "share", url: "http://share:3000/healthz" },
  { name: "labels", label: "labels", url: "http://labels:3000/healthz" },
  { name: "go", label: "go", url: "http://go:3000/readyz" },
  { name: "profile", label: "profile", url: "http://profile:3000/readyz" },
  // Seit der Verkaufsreife-Runde (21.09.) laufen vier weitere Dienste im Stack, die bis zur
  // Ops-Console-Runde von niemandem überwacht wurden (Architekturbericht, Wunsch 5).
  // Pfad je Dienst geprüft: nur runbooks hat ein /readyz, die anderen drei antworten auf
  // /healthz (customers/server.js:94, tickets/server.js:125, emergency/server.js:98).
  { name: "customers", label: "customers (Kundenstamm)", url: "http://customers:3000/healthz" },
  { name: "tickets", label: "tickets", url: "http://tickets:3000/healthz" },
  { name: "runbooks", label: "runbooks", url: "http://runbooks:3000/readyz" },
  { name: "emergency", label: "emergency", url: "http://emergency:3000/healthz" },
  // Rechte und Kundenkreis aller Apps hängen an settings (Review Kundenkreis Welle 1 Nr. 5): ist es
  // länger als 1 h weg, sehen bei SCOPE_ENFORCE=on alle Konten außer Superusern keine Kunden mehr.
  // Der Ausfall muss deshalb hier alarmieren, nicht erst im Log der Apps auffallen.
  { name: "settings", label: "settings (Rechte, Kundenkreis)", url: "http://settings:3000/healthz" },
];

async function checkOne(svc) {
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const r = await fetch(svc.url, { signal: controller.signal });
    clearTimeout(timeout);
    return { up: r.status >= 200 && r.status < 400, latencyMs: Date.now() - start, detail: `HTTP ${r.status} · ${Date.now() - start} ms`, meta: { statusCode: r.status } };
  } catch (err) {
    return { up: false, latencyMs: Date.now() - start, detail: err.name === "AbortError" ? "Zeitüberschreitung" : "nicht erreichbar", meta: null };
  }
}

// doku's command queue (Masterplan Kap. 158) as its own tile — "gestört" once a command has sat
// queued for more than ten minutes (either the agent isn't picking it up, or doku itself is down).
// Zugang per Dienst-Token (iss status) — die doku-App-Sperre (DOKU_INTERNAL_SECRET) kennt status nicht.
async function checkRmmQueue() {
  if (!hasOwnKey("status")) return { up: false, latencyMs: null, detail: "kein Zugang konfiguriert", meta: null };
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const r = await serviceFetch("doku", "http://doku:3000/metrics", { iss: "status", signal: controller.signal });
    clearTimeout(timeout);
    const text = await r.text();
    const num = (n) => Number((text.match(new RegExp(`^${n} (\\d+)`, "m")) || [])[1] || 0);
    const queued = num("commands_queued");
    const oldest = num("commands_oldest_queued_seconds");
    return {
      up: r.ok && oldest < 600,
      latencyMs: Date.now() - start,
      detail: queued === 0 ? "leer" : `${queued} wartend, ältester seit ${Math.round(oldest / 60)} min`,
      meta: { queued, oldest },
    };
  } catch (err) {
    return { up: false, latencyMs: Date.now() - start, detail: err.name === "AbortError" ? "Zeitüberschreitung" : "nicht erreichbar", meta: null };
  }
}

const INTERNAL_NAMES = [...INTERNAL_SERVICES.map((s) => s.name), "rmm-queue"];

async function runInternalCheck(name) {
  if (name === "rmm-queue") return checkRmmQueue();
  const svc = INTERNAL_SERVICES.find((s) => s.name === name);
  if (!svc) return { up: false, latencyMs: null, detail: "Unbekannter interner Dienst", meta: null };
  return checkOne(svc);
}

module.exports = { INTERNAL_SERVICES, INTERNAL_NAMES, runInternalCheck };
