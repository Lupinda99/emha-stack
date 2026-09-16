// status.emha.app — internal service-health dashboard. Polls a FIXED, server-side-only list of
// this stack's own internal service URLs (never a user-supplied target) — deliberately not a
// general-purpose "check any host" tool, so it needs none of lookup's SSRF guard: there is no
// input here an attacker could redirect anywhere.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const app = express();

app.get("/healthz", (req, res) => res.status(200).send("ok"));

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.set("trust proxy", true);
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

// Fixed inventory of this stack's own services — hardcoded, never derived from request input.
const SERVICES = [
  { name: "dashboard", label: "dashboard", url: "http://dashboard:80/" },
  { name: "authbrand", label: "auth (Login-UI)", url: "http://authbrand:80/" },
  { name: "shared", label: "shared (Design-Tokens)", url: "http://shared:80/tokens.css" },
  { name: "know", label: "know", url: "http://know:3000/readyz" },
  { name: "doku", label: "doku", url: "http://doku:3000/readyz" },
  { name: "convert", label: "convert", url: "http://convert:3000/healthz" },
  { name: "lookup", label: "lookup", url: "http://lookup:3000/healthz" },
  { name: "speak", label: "speak", url: "http://speak:3000/healthz" },
  { name: "pass", label: "pass", url: "http://pass:80/" },
  { name: "share", label: "share", url: "http://share:3000/healthz" },
  { name: "go", label: "go", url: "http://go:3000/readyz" },
  { name: "profile", label: "profile", url: "http://profile:3000/readyz" },
];

async function checkOne(svc) {
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const r = await fetch(svc.url, { signal: controller.signal });
    clearTimeout(timeout);
    return {
      name: svc.name,
      label: svc.label,
      up: r.status >= 200 && r.status < 400,
      statusCode: r.status,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return { name: svc.name, label: svc.label, up: false, error: err.name === "AbortError" ? "Zeitüberschreitung" : "nicht erreichbar" };
  }
}

// Die Befehlswarteschlange von doku (Kap. 158: "command queue depth", "oldest queued command")
// als eigene Kachel. Sie zaehlt als "gestoert", wenn ein Befehl laenger als zehn Minuten wartet —
// dann holt der Agent nicht ab, oder der Dienst laeuft nicht.
async function checkRmmQueue() {
  const label = "doku Befehlswarteschlange";
  const secret = process.env.DOKU_INTERNAL_SECRET || "";
  if (!secret) return { name: "rmm-queue", label, up: false, error: "kein Zugang konfiguriert" };
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const r = await fetch("http://doku:3000/metrics", { signal: controller.signal, headers: { "X-Internal-Auth": secret } });
    clearTimeout(timeout);
    const text = await r.text();
    const num = (n) => Number((text.match(new RegExp(`^${n} (\\d+)`, "m")) || [])[1] || 0);
    const queued = num("commands_queued"), oldest = num("commands_oldest_queued_seconds");
    return { name: "rmm-queue", label, up: r.ok && oldest < 600, statusCode: r.status,
      detail: queued === 0 ? "leer" : `${queued} wartend, ältester seit ${Math.round(oldest / 60)} min` };
  } catch (err) {
    return { name: "rmm-queue", label, up: false, error: err.name === "AbortError" ? "Zeitüberschreitung" : "nicht erreichbar" };
  }
}

app.get("/api/status", async (req, res) => {
  const results = await Promise.all([...SERVICES.map(checkOne), checkRmmQueue()]);
  res.json({ checkedAt: new Date().toISOString(), services: results });
});

// --- Uptime history ---
// Polled independently of the frontend (every 5 min, server-side) so the % is accurate even if
// nobody has the page open. Flat JSON file on a named volume, same pattern as lookup's
// watchlist.json and speak's library.json — this doesn't need a real database, and a compact
// {t, s:{name:up}} record per cycle at 5-min resolution for 7 days is ~2000 tiny records, trivial
// for a JSON file.
const DATA_DIR = "/data";
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const HISTORY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(HISTORY_FILE)) fs.writeFileSync(HISTORY_FILE, "[]");

function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
  } catch {
    return [];
  }
}
function saveHistory(list) {
  const tmp = HISTORY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list));
  fs.renameSync(tmp, HISTORY_FILE);
}

async function recordHistoryCycle() {
  const results = await Promise.all(SERVICES.map(checkOne));
  const record = { t: Date.now(), s: {} };
  results.forEach((r) => (record.s[r.name] = r.up));
  const cutoff = Date.now() - HISTORY_RETENTION_MS;
  const history = readHistory().filter((r) => r.t >= cutoff);
  history.push(record);
  saveHistory(history);
}
recordHistoryCycle().catch((err) => console.error("initial history cycle failed", err));
setInterval(() => recordHistoryCycle().catch((err) => console.error("history cycle failed", err)), 5 * 60 * 1000);

app.get("/api/uptime", (req, res) => {
  const history = readHistory();
  const summary = SERVICES.map((svc) => {
    const samples = history.filter((r) => svc.name in r.s);
    const upCount = samples.filter((r) => r.s[svc.name]).length;
    const uptimePercent = samples.length > 0 ? (upCount / samples.length) * 100 : null;

    // Incidents: consecutive down-samples collapsed into one {start, end} span each.
    const incidents = [];
    let current = null;
    for (const r of samples) {
      if (!r.s[svc.name]) {
        if (!current) current = { start: r.t, end: r.t };
        else current.end = r.t;
      } else if (current) {
        incidents.push(current);
        current = null;
      }
    }
    if (current) incidents.push(current);

    return { name: svc.name, label: svc.label, uptimePercent, sampleCount: samples.length, incidents: incidents.slice(-5).reverse() };
  });
  res.json({ retentionDays: HISTORY_RETENTION_MS / (24 * 60 * 60 * 1000), services: summary });
});

app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = 3000;
app.listen(PORT, () => console.log(`status listening on ${PORT}`));
