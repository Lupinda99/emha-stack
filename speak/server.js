const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const archiver = require("archiver");

const { createDb, migrateJsonLibrary } = require("./db");
const libraryDb = require("./library");
const templatesDb = require("./templates");
const holidaysMod = require("./holidays");
const presetsMod = require("./presets");
const pricingMod = require("./pricing");
const { CATEGORIES, fillTemplate } = require("./templates-data");
const { PIPER_VOICES, isPiperVoice } = require("./voices");
const elevenlabsMod = require("./elevenlabs-voices");
const synth = require("./synth");
const rateLimit = require("./lib/ratelimit");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("./lib/customers-sync");

// Whitelabel: Basisdomain und Produktname kommen aus der Umgebung (docker-compose reicht sie an
// jeden Dienst durch), damit im Quelltext kein Hostname und kein Markenname mehr steht. Beide
// haben einen Default, damit die App auch ohne gesetzte Variablen startet.
const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
// Für absolute Deep-Links aus dem zentralen Kundenstamm-Cockpit heraus (Kachel "Ansagen in der
// Bibliothek" → zurück in diese App, gefiltert auf den Kunden).
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://speak.${DOMAIN}`;

const app = express();

// Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
// request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
// below only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
// methods here, once and before any route is registered, forwards every async rejection to the
// central error middleware at the bottom of this file instead (same pattern as doku).
["get", "post", "put", "patch", "delete"].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    const wrapped = handlers.map((h) =>
      typeof h === "function" && h.length < 4
        ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
        : h
    );
    return original(routePath, ...wrapped);
  };
});

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// Persistent (named Docker volume) — die "Bibliothek" gespeicherter Telefonansagen, WAV-Dateien
// plus die SQLite-Datenbank (Kunden-Ordner, Vorlagen, Metadaten/Versionen/Tags), beides im selben
// Volume, damit sie bei Container-Neubau/-Neustart erhalten bleiben. Überschreibbar über
// SPEAK_LIBRARY_DIR (dieselbe Variable, die seed-demo.js schon kennt) — so bekommen Tests eine
// eigene, temporäre Bibliothek, ohne die echten Daten anzufassen. Muss hier stehen, vor der
// Kundenstamm-Cockpit-Route direkt darunter, die selbst wiederum vor der allgemeinen
// Internal-Auth-Sperre registriert wird.
const LIBRARY_DIR = process.env.SPEAK_LIBRARY_DIR || "/data/library";
if (!fs.existsSync(LIBRARY_DIR)) fs.mkdirSync(LIBRARY_DIR, { recursive: true });
const DB_PATH = path.join(LIBRARY_DIR, "speak.db");
const LEGACY_JSON_PATH = path.join(LIBRARY_DIR, "library.json");
const db = createDb(DB_PATH);
migrateJsonLibrary(db, LEGACY_JSON_PATH);

// --- Zentraler Kundenstamm (customers) -------------------------------------------------------
// Jede App behält ihre lokale Kundentabelle als Cache und synchronisiert sie ausschließlich über
// den Kundenstamm-Dienst (docs/module/customers.md). Ohne CUSTOMERS_INTERNAL_SECRET bleibt der
// Abgleich komplett aus, die Kundenrouten unten verhalten sich dann wie vor der Anbindung — die
// bestehende Testsuite braucht also keinen erreichbaren Kundenstamm.
//
// Befund für die Abgabe: sqliteAdapter().insert() aus customers-sync.js geht von einer
// INTEGER-PRIMARY-KEY-Tabelle aus (liest die neu eingefügte Zeile über `lastInsertRowid` zurück)
// und schreibt nur die fünf Sync-Spalten. speaks customers-Tabelle hat aber `id TEXT PRIMARY KEY`
// (kein Rowid-Alias) und das zusätzliche NOT-NULL-Feld `created_at`, das der Adapter nicht mit
// einfügt — unverändert eingesetzt würde jeder insert() entweder an der NOT-NULL-Constraint
// scheitern, oder (ohne das Feld) eine Zeile mit id = NULL anlegen, die anschließend niemand
// wiederfindet (findByLocalId(lastInsertRowid) liefert dann undefined). Die kanonische Datei
// bleibt unverändert (byte-identisch, siehe customers/test/client-copies.test.js); die ID wird
// hier stattdessen selbst vergeben, genau wie createCustomer() in library.js es auch tut.
const baseCustomerAdapter = sqliteAdapter(db, { table: "customers", refs: [["library", "customer_id"]] });
const customerAdapter = {
  ...baseCustomerAdapter,
  insert(row) {
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO customers (id, name, created_at, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(
      id,
      row.name,
      new Date().toISOString(),
      row.central_id || null,
      row.number || null,
      row.active == null ? 1 : row.active,
      row.central_version || null
    );
    return baseCustomerAdapter.findByLocalId(id);
  },
};
const CUSTOMERS_INTERNAL_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";
const sync = createCustomerSync({
  app: "speak",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
  secret: CUSTOMERS_INTERNAL_SECRET,
  adapter: customerAdapter,
});

// Kunden-Cockpit: der Kundenstamm ruft diesen Endpunkt für die Kachel in der Kundenakte auf.
// Auth NUR über CUSTOMERS_INTERNAL_SECRET (nicht das App-eigene INTERNAL_SECRET) — deshalb eine
// eigene Middleware, registriert VOR der allgemeinen Internal-Auth-Sperre weiter unten. Käme sie
// später, würde die dortige Prüfung (die ein anderes Geheimnis erwartet) jeden Cockpit-Aufruf
// schon mit 403 abweisen, bevor er hier ankommt.
const customersInternalRouter = express.Router();
customersInternalRouter.use((req, res, next) => {
  if (!CUSTOMERS_INTERNAL_SECRET) return res.status(404).end();
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(CUSTOMERS_INTERNAL_SECRET);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(404).end();
  next();
});
customersInternalRouter.get("/customers/:centralId/summary", (req, res) => {
  const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(req.params.centralId);
  if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
  const active = db
    .prepare(
      `SELECT COUNT(*) AS n FROM library WHERE customer_id = ?
         AND id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL)`
    )
    .get(customer.id).n;
  const total = db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ?").get(customer.id).n;
  // Deep-Link-Konvention (Z5): ?customer=<centralId>, nicht die lokale (ebenfalls uuid-förmige,
  // aber andere) ID — der central_id-Parameter kommt hier direkt aus der Route.
  const deepLink = `${PUBLIC_BASE_URL}/#/bibliothek?customer=${encodeURIComponent(req.params.centralId)}`;
  res.json({
    items: [
      { label: "Ansagen in der Bibliothek", value: active, url: deepLink },
      { label: "Versionen insgesamt", value: total, url: deepLink },
    ],
  });
});
// Console-Modulliste deklariert speak mit capabilities: ["summary", "search"] — ohne diese Route
// bekäme jede Console-Suche ein 404 von speak und das Modul landete dauerhaft in "degraded"
// (Review 1, Fachlogik-Befund 4). q < 2 Zeichen liefert leer, wie bei den anderen Modulen.
customersInternalRouter.get("/search", (req, res) => {
  const qText = String(req.query.q || "").trim();
  const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 20));
  if (qText.length < 2) return res.json({ results: [] });
  const items = libraryDb.listLibrary(db, { q: qText });
  const needle = qText.toLowerCase();
  const results = items.slice(0, limit).map((it) => ({
    type: "speak-announcement",
    label: it.name,
    sub: it.customerName || null,
    url: it.customerCentralId
      ? `${PUBLIC_BASE_URL}/#/bibliothek?customer=${encodeURIComponent(it.customerCentralId)}`
      : `${PUBLIC_BASE_URL}/#/bibliothek`,
    customer: it.customerCentralId ? { id: it.customerCentralId, name: it.customerName || null } : null,
    score: it.name.toLowerCase().startsWith(needle) ? 2 : 1,
  }));
  results.sort((a, b) => b.score - a.score);
  res.json({ results: results.slice(0, limit) });
});
app.use("/api/internal", customersInternalRouter);

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.use(express.json());

const TMP_DIR = "/tmp/speak-jobs";
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

// Azure Neural TTS — the default engine. Purpose-built for telephony/IVR, very natural German
// voices, generous free tier (500k characters/month on the F0 Speech resource tier as of this
// writing). Direct REST call with a server-side subscription key (AZURE_SPEECH_KEY) + region
// (AZURE_SPEECH_REGION) — no SDK needed, the synthesize endpoint takes the key directly, no
// separate bearer-token exchange required.
const AZURE_DEFAULT_VOICE_ID = "de-DE-ConradNeural"; // male, calm — closest match to what "Daniel" was meant to be
const AZURE_DEFAULT_VOICE_LABEL = "Conrad (männlich, ruhig)";

// ElevenLabs — secondary engine. Free-tier accounts CAN call the Text-to-Speech REST API directly
// with a server-side key (ELEVENLABS_API_KEY); this is a plain HTTPS call, not related to any
// Claude-side MCP connector, so it works independently of whatever Claude session configured this
// app. What actually fails on free is calling it with a "professional"/"cloned"/"generated" voice
// from ElevenLabs' shared Voice Library (402 "Free users cannot use library voices via the API"),
// even once such a voice has been added to the account's own workspace. Any "premade" voice (their
// own stock catalogue) works fine through eleven_multilingual_v2 for German — see
// elevenlabs-voices.js for the full rule and the curated/tested voice list, and
// emha_app_speak_phone_rebuild.md for history. Re-verified live against this account 2026-09-17:
// the previous default ("Daniel – Corporate Narration", professional) does 402; a premade voice at
// the same quality does 200.
const ELEVENLABS_DEFAULT_VOICE_ID = elevenlabsMod.DEFAULT_VOICE_ID;
const ELEVENLABS_DEFAULT_VOICE_LABEL = elevenlabsMod.DEFAULT_VOICE_LABEL;

function sanitizeFilename(name) {
  return String(name || "").replace(/[^a-zA-Z0-9-_ äöüÄÖÜß]/g, "").trim();
}

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

// Rate-Limit-Schlüssel: der Authentik-Nutzername (stabil, auch wenn die E-Mail geändert wird).
function rateLimitKey(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}

app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
});

app.get("/api/piper-voices", (req, res) => {
  res.json({ voices: Object.entries(PIPER_VOICES).map(([id, v]) => ({ id, ...v })) });
});

// Filtered to German neural voices only — Azure's full voice list spans every language it
// supports, which would be a huge, mostly-irrelevant dropdown for a German phone-announcement
// tool. "Neural" (not the older, more robotic "Standard" tier) is the natural-sounding one.
app.get("/api/azure-voices", async (req, res) => {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region) return res.json({ available: false, voices: [], defaultVoiceId: null });
  try {
    const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`, {
      headers: { "Ocp-Apim-Subscription-Key": key },
    });
    if (!r.ok) return res.json({ available: false, voices: [], defaultVoiceId: null });
    const all = await r.json();
    const voices = all
      .filter((v) => v.Locale === "de-DE" && v.VoiceType === "Neural")
      .map((v) => ({ id: v.ShortName, name: v.LocalName || v.DisplayName, gender: v.Gender }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ available: true, voices, defaultVoiceId: AZURE_DEFAULT_VOICE_ID, defaultVoiceLabel: AZURE_DEFAULT_VOICE_LABEL });
  } catch (err) {
    res.json({ available: false, voices: [], defaultVoiceId: null });
  }
});

// Only ever returns "premade" voices (ElevenLabs' own stock catalogue) — the one category the
// free-plan Text-to-Speech API actually accepts, see elevenlabs-voices.js. GET /v1/voices would
// also list any paid-tier "professional"/"cloned" voice already added to the account's workspace,
// but those still 402 on synthesis, so they're filtered out here rather than left for the user to
// discover by trial and error. Falls back to a static, previously-verified voice list (same
// filtering rule) if the live call fails, so the tab keeps working.
app.get("/api/elevenlabs-voices", async (req, res) => {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const models = elevenlabsMod.modelListForClient();
  const defaultModelKey = elevenlabsMod.DEFAULT_MODEL_KEY;
  if (!apiKey) {
    return res.json({ available: false, voices: [], defaultVoiceId: null, models, defaultModelKey });
  }
  const base = {
    available: true,
    defaultVoiceId: ELEVENLABS_DEFAULT_VOICE_ID,
    defaultVoiceLabel: ELEVENLABS_DEFAULT_VOICE_LABEL,
    models,
    defaultModelKey,
  };
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": apiKey } });
    if (!r.ok) throw new Error(`voices list ${r.status}`);
    const data = await r.json();
    const voices = elevenlabsMod.filterElevenLabsVoices(data.voices);
    res.json({ ...base, voices: voices.length ? voices : elevenlabsMod.staticFallbackVoices() });
  } catch (err) {
    // Live listing unreachable/erroring — degrade to the known-good static list instead of hiding
    // the whole engine; synthesis still gives a clear error later if the key itself is the problem.
    res.json({ ...base, voices: elevenlabsMod.staticFallbackVoices(), degraded: true });
  }
});

// Remaining monthly character quota, shown next to the ElevenLabs engine selector. Needs the
// key's "user_read" permission — API keys can be scoped down in the ElevenLabs dashboard, and a
// key restricted to voices/text-to-speech only (as this account's currently is) gets a plain 401
// here even though synthesis itself works fine. Degrades to a clear explanation rather than
// silently hiding the quota line in that case.
app.get("/api/elevenlabs-quota", async (req, res) => {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return res.json({ available: false, reason: "no_key" });
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": apiKey } });
    if (!r.ok) {
      let detail = null;
      try {
        detail = await r.json();
      } catch {
        /* non-JSON error body */
      }
      const missingPermission = r.status === 401 && detail && detail.detail && detail.detail.status === "missing_permissions";
      return res.json({ available: false, reason: missingPermission ? "permission" : "error" });
    }
    const data = await r.json();
    res.json({
      available: true,
      tier: data.tier || null,
      characterCount: Number.isFinite(data.character_count) ? data.character_count : null,
      characterLimit: Number.isFinite(data.character_limit) ? data.character_limit : null,
    });
  } catch (err) {
    res.json({ available: false, reason: "error" });
  }
});

// Background sweep for any output file that, for whatever reason, didn't get cleaned up right
// after its download (client disconnect mid-stream etc.) — same safety-net pattern as convert.
// unref(): darf einen Testlauf, der server.js requirt, nicht am Beenden hindern.
const tmpSweepTimer = setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const name of fs.readdirSync(TMP_DIR)) {
    const fp = path.join(TMP_DIR, name);
    if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
  }
}, 10 * 60 * 1000);
if (typeof tmpSweepTimer.unref === "function") tmpSweepTimer.unref();

function validateSpeakInput(body, preset) {
  const text = String(body.text || "").trim();
  if (!text) return "Text fehlt";
  if (text.length > 2000) return "Text zu lang (max. 2000 Zeichen)";
  const engine = synth.resolveEngine(body);
  if (engine === "piper" && !isPiperVoice(body.voice)) return "Ungültige Stimme";
  if ((engine === "azure" || engine === "elevenlabs") && !String(body.voice || "").trim()) return "Ungültige Stimme";
  if (body.bitDepth !== undefined && !["8", "16"].includes(String(body.bitDepth))) return "Ungültige Bit-Tiefe";
  return null;
}

// Everything not listed here (unreachable engine, ffmpeg/ffprobe failure, ...) is a server-side
// problem and stays 500.
const ERROR_STATUS_BY_CODE = {
  RATE_LIMITED: 429,
  NO_API_KEY: 400,
  VOICE_NOT_ALLOWED: 400,
  QUOTA_EXCEEDED: 400,
  UNAUTHORIZED: 400,
};
function errorStatus(err) {
  return ERROR_STATUS_BY_CODE[err.code] || 500;
}

// Kostenpflichtige Synthese: erst der Gleichzeitigkeits-Deckel (ein Doppelklick verbraucht sonst
// zwei Synthesen parallel und würde obendrein zwei Plätze im Minutenkontingent kosten), dann das
// Minutenkontingent je Nutzer. Gilt für JEDE Route, die synthetisiert (Vorschau, Bibliothek, neue
// Version, Feiertags-Set) — bis zum Audit 2026-09-23 hing es nur an /api/speak, die anderen drei
// liefen ungebremst gegen die kostenpflichtigen Anbieter.
const speakLimits = [
  rateLimit.inFlight(2, "speak", rateLimitKey, "Bitte warten, eine Ansage wird gerade erzeugt"),
  rateLimit.perUser(10, "speak", rateLimitKey),
];

app.post("/api/speak", ...speakLimits, async (req, res) => {
  const preset = presetsMod.resolvePreset(req.body.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const engine = synth.resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";

  const jobId = crypto.randomUUID();
  const outPath = path.join(TMP_DIR, `${jobId}.wav`);
  try {
    await synth.synthesizePhoneAnnouncement(
      {
        engine,
        text: req.body.text.trim(),
        voice: req.body.voice,
        speed: parseFloat(req.body.speed),
        volume: parseFloat(req.body.volume),
        preset,
        bitDepth,
        model: req.body.model,
      },
      outPath
    );
  } catch (err) {
    console.error("speak error", err);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Sprachausgabe fehlgeschlagen" });
  }
  const base = sanitizeFilename(req.body.name) || "ansage";
  const filename = preset.id === "generic" ? `${base}.wav` : `${base}-${preset.id}.wav`;
  res.download(outPath, filename, () => {
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  });
});

// --- Telefonanlagen-Presets ---
app.get("/api/presets", (req, res) => res.json({ items: presetsMod.listPresets() }));

// --- Vorlagen mit Platzhaltern ---
app.get("/api/templates", (req, res) => {
  res.json({ items: templatesDb.listTemplates(db), categories: CATEGORIES });
});

app.post("/api/templates", (req, res) => {
  try {
    const t = templatesDb.createTemplate(db, {
      category: req.body.category,
      name: req.body.name,
      body: req.body.body,
      createdBy: currentUser(req),
    });
    res.status(201).json({ item: t });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/templates/:id", (req, res) => {
  try {
    const ok = templatesDb.deleteTemplate(db, req.params.id);
    if (!ok) return res.status(404).json({ error: "Nicht gefunden" });
    res.status(204).end();
  } catch (err) {
    res.status(err.code === "FORBIDDEN" ? 403 : 500).json({ error: err.message });
  }
});

// --- Feiertage (lokal berechnet, keine externe API) ---
app.get("/api/holiday-states", (req, res) => res.json({ items: holidaysMod.listStates() }));

app.get("/api/holidays", (req, res) => {
  try {
    res.json({ items: holidaysMod.computeHolidays(req.query.state, req.query.year) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Erzeugt für jeden Feiertag eines Bundeslands/Jahres eine Ansage aus einer Vorlage und speichert
// sie direkt in der Bibliothek (optional unter einem Kunden, mit Tag "feiertage-<jahr>").
app.post("/api/holiday-sets", ...speakLimits, async (req, res) => {
  const { state, year, templateId, placeholders, customerId } = req.body;
  let holidays;
  try {
    holidays = holidaysMod.computeHolidays(state, year);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const template = db.prepare("SELECT * FROM templates WHERE id = ?").get(templateId);
  if (!template) return res.status(400).json({ error: "Vorlage nicht gefunden" });
  // Auswahlfelder blenden Kunden im Papierkorb aus (siehe /api/customers) — ein trotzdem
  // mitgeschickter customerId wird hier genauso abgelehnt wie ein unbekannter.
  if (customerId && !libraryDb.isCustomerActive(db, customerId)) {
    return res.status(400).json({ error: "Kunde nicht gefunden" });
  }
  const preset = presetsMod.resolvePreset(req.body.preset);
  const engine = synth.resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";
  const voice = req.body.voice;
  if (engine === "piper" && !isPiperVoice(voice)) return res.status(400).json({ error: "Ungültige Stimme" });
  if ((engine === "azure" || engine === "elevenlabs") && !String(voice || "").trim()) {
    return res.status(400).json({ error: "Ungültige Stimme" });
  }

  const tag = `feiertage-${year}`;
  const created = [];
  for (const h of holidays) {
    const text = fillTemplate(template.body, { ...placeholders, Feiertag: h.name, Datum: holidaysMod.formatGermanDate(h.date) });
    if (!text.trim() || text.length > 2000) continue;
    const id = crypto.randomUUID();
    const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
    try {
      await synth.synthesizePhoneAnnouncement(
        { engine, text, voice, speed: parseFloat(req.body.speed), volume: parseFloat(req.body.volume), preset, bitDepth, model: req.body.model },
        finalPath
      );
    } catch (err) {
      console.error("holiday-set error", h.name, err);
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      return res.status(errorStatus(err)).json({ error: `${h.name}: ${err.message || "Erzeugung fehlgeschlagen"}`, created });
    }
    const entry = libraryDb.insertLibraryItem(db, {
      id,
      name: `${h.name} ${year}`,
      text,
      engine,
      voice,
      bitDepth,
      speed: parseFloat(req.body.speed),
      volume: parseFloat(req.body.volume),
      preset: preset.id,
      tags: [tag],
      customerId: customerId || null,
      createdBy: currentUser(req),
    });
    created.push(entry);
  }
  res.status(201).json({ items: created });
});

// --- Kosten/Kontingent-Schätzung ---
app.get("/api/pricing", (req, res) => res.json(pricingMod.PRICING));

// --- Kunden-Ordner ---
// Anlegen/Umbenennen/Deaktivieren laufen immer zuerst über den Kundenstamm (sync.create/rename/
// remove); ist CUSTOMERS_INTERNAL_SECRET nicht gesetzt, bleibt der Abgleich aus und die Routen
// verhalten sich wie vor der Anbindung (lokale Anlage/Löschung, keine Netzabhängigkeit — so
// braucht die bestehende Testsuite keinen erreichbaren Kundenstamm).
app.get("/api/customers", async (req, res) => {
  if (CUSTOMERS_INTERNAL_SECRET) await sync.ensureFresh();
  // Standard: nur aktive Kunden (Papierkorb ausgeblendet). Der "Inaktive anzeigen"-Bereich der
  // Bibliothek ruft mit ?includeInactive=1 nach, um sie mit dem Wort "im Papierkorb" zu zeigen.
  const includeInactive = req.query.includeInactive === "1" || req.query.includeInactive === "true";
  res.json({ items: libraryDb.listCustomers(db, { includeInactive }) });
});

app.post("/api/customers", async (req, res) => {
  if (!CUSTOMERS_INTERNAL_SECRET) {
    try {
      const c = libraryDb.createCustomer(db, req.body.name);
      return res.status(201).json({ item: c });
    } catch (err) {
      return res.status(err.code === "DUPLICATE" ? 409 : 400).json({ error: err.message });
    }
  }
  try {
    const row = await sync.create({ name: req.body.name, actor: currentUser(req) });
    res.status(201).json({ item: { id: row.id, name: row.name, centralId: row.central_id, number: row.number, active: !!row.active } });
  } catch (err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
    throw err;
  }
});

// Umbenennen gab es vor der Anbindung nicht als eigene Route (nur Anlegen/Löschen) — Namensänderung
// ist jetzt immer eine Änderung des Kundenstamms, es gibt dafür keinen lokalen Fallback.
app.put("/api/customers/:id", async (req, res) => {
  if (!CUSTOMERS_INTERNAL_SECRET) return res.status(503).json({ error: "Kundenstamm nicht erreichbar" });
  try {
    const row = await sync.rename(req.params.id, req.body.name, currentUser(req));
    res.json({ item: { id: row.id, name: row.name, centralId: row.central_id, number: row.number, active: !!row.active } });
  } catch (err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
    if (err.message === "Kunde nicht gefunden") return res.status(404).json({ error: err.message });
    throw err;
  }
});

app.delete("/api/customers/:id", async (req, res) => {
  if (!CUSTOMERS_INTERNAL_SECRET) {
    const ok = libraryDb.deleteCustomer(db, req.params.id);
    if (!ok) return res.status(404).json({ error: "Nicht gefunden" });
    return res.status(204).end();
  }
  try {
    // Soft-Delete im Kundenstamm: die lokale Zeile wird nur inaktiv, nicht gelöscht — Ansagen
    // bleiben dem Kunden zugeordnet (Papierkorb statt Löschen, siehe Design).
    await sync.remove(req.params.id, currentUser(req));
    res.status(204).end();
  } catch (err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.message === "Kunde nicht gefunden") return res.status(404).json({ error: err.message });
    throw err;
  }
});

app.get("/api/customers/:id/zip", (req, res) => {
  const customer = db.prepare("SELECT name, active FROM customers WHERE id = ?").get(req.params.id);
  if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
  if (!customer.active) return res.status(404).json({ error: libraryDb.CUSTOMER_TRASHED_MESSAGE });
  const items = libraryDb.listLibrary(db, { customerId: req.params.id });
  if (items.length === 0) return res.status(404).json({ error: "Keine Ansagen für diesen Kunden" });

  res.attachment(`${sanitizeFilename(customer.name) || "kunde"}.zip`);
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    console.error("zip error", err);
    res.status(500).end();
  });
  archive.pipe(res);
  const usedNames = new Set();
  for (const item of items) {
    const filePath = path.join(LIBRARY_DIR, `${item.id}.wav`);
    if (!fs.existsSync(filePath)) continue;
    const base = sanitizeFilename(item.name) || "ansage";
    let name = `${base}.wav`;
    let n = 2;
    while (usedNames.has(name)) {
      name = `${base}-${n}.wav`;
      n += 1;
    }
    usedNames.add(name);
    archive.file(filePath, { name });
  }
  archive.finalize();
});

// --- Bibliothek (persistent, für alle Nutzer der App sichtbar) ---

app.get("/api/library", (req, res) => {
  res.json({ items: libraryDb.listLibrary(db, { customerId: req.query.customerId, tag: req.query.tag, q: req.query.q }) });
});

app.get("/api/library/tags", (req, res) => res.json({ items: libraryDb.distinctTags(db) }));

app.get("/api/library/:id/versions", (req, res) => {
  const { item: head, trashed } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!head) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ items: libraryDb.listVersions(db, req.params.id) });
});

app.post("/api/library", ...speakLimits, async (req, res) => {
  const preset = presetsMod.resolvePreset(req.body.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  // Auswahlfelder blenden Kunden im Papierkorb aus (siehe /api/customers) — ein trotzdem
  // mitgeschickter customerId wird hier genauso abgelehnt wie ein unbekannter.
  if (req.body.customerId && !libraryDb.isCustomerActive(db, req.body.customerId)) {
    return res.status(400).json({ error: "Kunde nicht gefunden" });
  }
  const engine = synth.resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";
  const tags = Array.isArray(req.body.tags)
    ? Array.from(new Set(req.body.tags.map((t) => String(t).trim()).filter(Boolean)))
    : [];

  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synth.synthesizePhoneAnnouncement(
      {
        engine,
        text: req.body.text.trim(),
        voice: req.body.voice,
        speed: parseFloat(req.body.speed),
        volume: parseFloat(req.body.volume),
        preset,
        bitDepth,
        model: req.body.model,
      },
      finalPath
    );
  } catch (err) {
    console.error("library save error", err);
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Erzeugung fehlgeschlagen" });
  }

  let entry;
  try {
    entry = libraryDb.insertLibraryItem(db, {
      id,
      name,
      text: req.body.text.trim(),
      engine,
      voice: req.body.voice,
      bitDepth,
      speed: parseFloat(req.body.speed),
      volume: parseFloat(req.body.volume),
      preset: preset.id,
      tags,
      customerId: req.body.customerId || null,
      parentId: req.body.parentId || null,
      createdBy: currentUser(req),
    });
  } catch (err) {
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    return res.status(err.code === "NOT_FOUND" ? 400 : 500).json({ error: err.message });
  }
  res.status(201).json({ item: entry });
});

// Text geändert -> neue Version anlegen: die alte Zeile bleibt unverändert erhalten, die neue
// referenziert sie per parent_id und wird zur neuen "Head"-Version in der Liste.
app.post("/api/library/:id/new-version", ...speakLimits, async (req, res) => {
  const { item: parent, trashed } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!parent) return res.status(404).json({ error: "Nicht gefunden" });
  const preset = presetsMod.resolvePreset(req.body.preset || parent.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const engine = synth.resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";

  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synth.synthesizePhoneAnnouncement(
      {
        engine,
        text: req.body.text.trim(),
        voice: req.body.voice,
        speed: parseFloat(req.body.speed),
        volume: parseFloat(req.body.volume),
        preset,
        bitDepth,
        model: req.body.model,
      },
      finalPath
    );
  } catch (err) {
    console.error("new-version error", err);
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Erzeugung fehlgeschlagen" });
  }
  const entry = libraryDb.insertLibraryItem(db, {
    id,
    name: parent.name,
    text: req.body.text.trim(),
    engine,
    voice: req.body.voice,
    bitDepth,
    speed: parseFloat(req.body.speed),
    volume: parseFloat(req.body.volume),
    preset: preset.id,
    tags: parent.tags,
    customerId: parent.customer_id,
    parentId: parent.id,
    createdBy: currentUser(req),
  });
  res.status(201).json({ item: entry });
});

app.get("/api/library/:id/download", (req, res) => {
  const { item: entry, trashed } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Datei fehlt" });
  const safeName = sanitizeFilename(entry.name) || "ansage";
  res.download(filePath, `${safeName}.wav`);
});

app.delete("/api/library/:id", (req, res) => {
  const { item: entry, trashed } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  libraryDb.deleteLibraryItem(db, entry.id);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  res.status(204).end();
});

app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Central error handler (4-arg signature, registered last as Express requires). It never returns
// err.message: anything arriving here is by definition an error no route turned into its own clear
// message, so it carries internal detail (stack fragments, paths, library internals) that must not
// reach a client.
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
  if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
    return res.status(status).json({ error: message });
  }
  res.status(status).type("text/plain").send(message);
});

// Safety net: under Node >= 15 an unhandled rejection terminates the process outright. The error
// middleware above covers the request path; this only catches a rejection genuinely outside any
// request (a background job, a stray promise).
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (outside any request, service kept running):", err);
});

// require.main === module: nur beim echten Start als Prozess läuft der Kundenstamm-Abgleich an
// und lauscht der Server auf dem Port. Ein `require("./server")` aus einem Test bekommt `app` und
// `sync` zurück und steuert beides selbst (eigener Port, eigener Zeitpunkt für sync.start()).
const PORT = process.env.PORT || 3000;
if (require.main === module) {
  if (CUSTOMERS_INTERNAL_SECRET) {
    sync.start().catch((err) => console.error("customers-sync: Start fehlgeschlagen", err));
  } else {
    console.warn("customers-sync: CUSTOMERS_INTERNAL_SECRET nicht gesetzt — Abgleich mit dem Kundenstamm deaktiviert.");
  }
  app.listen(PORT, () => console.log(`speak listening on ${PORT}`));
}

module.exports = { app, db, sync, CustomersUnavailableError, CUSTOMERS_INTERNAL_SECRET };
