require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "speak" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const archiver = require("archiver");
const multer = require("multer");
const Anthropic = require("@anthropic-ai/sdk");

const { createDb, migrateJsonLibrary } = require("./db");
const libraryDb = require("./library");
const templatesDb = require("./templates");
const holidaysMod = require("./holidays");
const presetsMod = require("./presets");
const pricingMod = require("./pricing");
const pronunciationStore = require("./pronunciation-store");
const musicBedsDb = require("./music-beds");
const { CATEGORIES, fillTemplate } = require("./templates-data");
const { PIPER_VOICES, isPiperVoice } = require("./voices");
const elevenlabsMod = require("./elevenlabs-voices");
const synth = require("./synth");
const rateLimit = require("./lib/ratelimit");
const pausesMod = require("./lib/pauses");
const mixingMod = require("./lib/mixing");
const anthropicGuard = require("./lib/anthropicGuard");
const { createCustomerSync, CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
const { createCustomerAdapter } = require("./lib/customer-adapter");
const { headerUtf8, appLock } = require("@emha/stack-core/http");
const { createCompanySource } = require("@emha/stack-core/stack-company");
const BC = require("@emha/stack-core/business-calendar");

// Whitelabel: Basisdomain und Produktname kommen aus der Umgebung (docker-compose reicht sie an
// jeden Dienst durch), damit im Quelltext kein Hostname und kein Markenname mehr steht. Beide
// haben einen Default, damit die App auch ohne gesetzte Variablen startet.
const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
// Für absolute Deep-Links aus dem zentralen Kundenstamm-Cockpit heraus (Kachel "Ansagen in der
// Bibliothek" → zurück in diese App, gefiltert auf den Kunden).
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://speak.${DOMAIN}`;

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// CSRF-Sperre (Audit-Nachprüfung 2026-12-02, B4/B5): das SSO-Cookie gilt für die ganze Basisdomain,

// eine Kundenseite unter *.sites.<domain> ist „same-site“ und könnte sonst schreibende Anfragen mit

// dem Cookie eines Mitarbeiters auslösen. Dienst-Aufrufe ohne Browser-Kopfzeilen gehen durch.

app.use(require("@emha/stack-core/same-origin").sameOriginGuard);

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

// Musikbett-Bibliothek (Paket O): eigener Unterordner im selben Volume wie die Ansagen selbst,
// damit ein Backup weiterhin nur EIN Volume sichern muss.
const MUSIC_DIR = path.join(LIBRARY_DIR, "music");
if (!fs.existsSync(MUSIC_DIR)) fs.mkdirSync(MUSIC_DIR, { recursive: true });
const MUSIC_MIME_EXT = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav" };
const MUSIC_MAX_BYTES = 20 * 1024 * 1024; // ~20 Minuten MP3 in guter Qualität, weit über jedem sinnvollen Musikbett
const MUSIC_MAX_DURATION_SECONDS = 600; // Betten loopen beim Mischen ohnehin (lib/mixing.js) — länger als 10 Min. macht keinen Unterschied
const musicUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MUSIC_MAX_BYTES } });

// Übersetzung für zweisprachige Sets — derselbe Client wie know/server.js (lib/anthropicGuard.js
// prüft vorher, ob überhaupt ein Key gesetzt ist; ohne Key bleibt "Automatisch übersetzen" in der
// Oberfläche einfach aus).
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// --- Zentraler Kundenstamm (customers) -------------------------------------------------------
// Jede App behält ihre lokale Kundentabelle als Cache und synchronisiert sie ausschließlich über
// den Kundenstamm-Dienst (docs/module/customers.md). Ohne Dienst-Schlüssel (SERVICE_KEY_SPEAK) bleibt der
// Abgleich komplett aus, die Kundenrouten unten verhalten sich dann wie vor der Anbindung — die
// bestehende Testsuite braucht also keinen erreichbaren Kundenstamm.
//
// Adapter mit eigenem insert() (TEXT-Primärschlüssel) und purge(), das auch die WAV- und
// Musikbett-Dateien des Kunden löscht — siehe lib/customer-adapter.js.
const customerAdapter = createCustomerAdapter(db, { libraryDir: LIBRARY_DIR, musicDir: MUSIC_DIR });
const SERVICE_READY = serviceAuth.canCall("customers");
const sync = createCustomerSync({
  app: "speak",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
  adapter: customerAdapter,
});

// Kunden-Cockpit: der Kundenstamm ruft diesen Endpunkt für die Kachel in der Kundenakte auf.
// Auth NUR per Dienst-Token vom Kundenstamm (nicht das App-eigene INTERNAL_SECRET) — deshalb eine
// eigene Middleware, registriert VOR der allgemeinen Internal-Auth-Sperre weiter unten. Käme sie
// später, würde die dortige Prüfung (die ein anderes Geheimnis erwartet) jeden Cockpit-Aufruf
// schon mit 403 abweisen, bevor er hier ankommt.
const customersInternalRouter = express.Router();
// Dienst-Token vom Kundenstamm.
customersInternalRouter.use(serviceAuth.serviceAuth({ app: "speak", allow: ["customers"], rejectStatus: 404 }));
customersInternalRouter.get("/customers/:centralId/summary", (req, res) => {
  const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(req.params.centralId);
  if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
  // Review-Nachbesserung (NIEDRIG): beide Zaehler schlossen getrashte Ansagen bisher nicht aus —
  // die Kundenuebersicht im Kundenstamm zeigte damit Ansagen, die in speak laengst im Papierkorb
  // liegen. Gleiche deleted_at-Logik wie listLibrary()/listCustomers() in library.js.
  const active = db
    .prepare(
      `SELECT COUNT(*) AS n FROM library WHERE customer_id = ? AND deleted_at IS NULL
         AND id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL AND deleted_at IS NULL)`
    )
    .get(customer.id).n;
  const total = db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ? AND deleted_at IS NULL").get(customer.id).n;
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
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// App-Sperre (Caddy → speak): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
app.use(express.json());
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "speak", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username") }));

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

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

// Rate-Limit-Schlüssel: der Authentik-Nutzername (stabil, auch wenn die E-Mail geändert wird).
function rateLimitKey(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}

app.get("/api/me", (req, res) => {
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: isAdminReq(req),
    // Ob "Automatisch übersetzen" bei zweisprachigen Sets angeboten werden kann (ANTHROPIC_API_KEY
    // gesetzt) — billig genug, um hier mitzuschicken statt einer eigenen Route, siehe
    // lib/anthropicGuard.js.
    translateAvailable: anthropicGuard.isConfigured(),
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
// Nur Administratoren sehen das Kontingent (Nutzerentscheidung Welle 5): die Entscheidung fällt hier, nicht im Browser. Alle anderen
// bekommen weder Zahlen noch Tarif noch einen Hinweis auf fehlende API-Key-Rechte, und ElevenLabs wird für sie gar nicht gefragt.
function isAdminReq(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins");
}
app.get("/api/elevenlabs-quota", async (req, res) => {
  if (!isAdminReq(req)) return res.json({ available: false, reason: "admin_only" });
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
//
// A7-Audit (Absturzrisiko): fs.statSync/unlinkSync liefen bisher ohne try/catch direkt im
// setInterval-Callback. Löscht ein res.download-Callback dieselbe Datei zwischen readdirSync und
// statSync/unlinkSync, wirft eine der beiden synchron ENOENT — ein synchroner Wurf in einem
// Timer-Callback ist eine unbehandelte AUSNAHME (nicht "unhandledRejection"), die den Prozess
// beendet; nur ein process.on("unhandledRejection", …)-Netz existierte bisher. Jede Datei läuft
// jetzt einzeln in ihrem eigenen try/catch, ein verschwundenes Ziel (ENOENT) ist kein Fehler.
const tmpSweepTimer = setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  let names;
  try {
    names = fs.readdirSync(TMP_DIR);
  } catch (err) {
    console.error("speak: Temp-Sweep konnte das Verzeichnis nicht lesen:", err);
    return;
  }
  for (const name of names) {
    const fp = path.join(TMP_DIR, name);
    try {
      if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
    } catch (err) {
      if (err.code !== "ENOENT") console.error("speak: Temp-Sweep-Fehler bei", fp, err);
    }
  }
}, 10 * 60 * 1000);
if (typeof tmpSweepTimer.unref === "function") tmpSweepTimer.unref();

// Gleicher Sweep-Rhythmus für den Papierkorb der Bibliothek: abgelaufene Einträge (30 Tage, siehe
// library.js LIBRARY_TRASH_DAYS) endgültig entfernen, inklusive WAV-Datei. Jede Datei einzeln in
// ihrem eigenen try/catch — dieselbe Absturz-Lehre wie beim Temp-Sweep oben.
const libraryTrashSweepTimer = setInterval(() => {
  let purgedIds;
  try {
    purgedIds = libraryDb.purgeExpiredLibraryItems(db);
  } catch (err) {
    console.error("speak: Papierkorb-Sweep (DB) fehlgeschlagen:", err);
    return;
  }
  for (const id of purgedIds) {
    const fp = path.join(LIBRARY_DIR, `${id}.wav`);
    try {
      fs.unlinkSync(fp);
    } catch (err) {
      if (err.code !== "ENOENT") console.error("speak: Papierkorb-Sweep konnte Datei nicht löschen:", fp, err);
    }
  }
}, 60 * 60 * 1000);
if (typeof libraryTrashSweepTimer.unref === "function") libraryTrashSweepTimer.unref();

function validateSpeakInput(body, preset) {
  const text = String(body.text || "").trim();
  if (!text) return "Text fehlt";
  if (text.length > 2000) return "Text zu lang (max. 2000 Zeichen)";
  if (!pausesMod.stripPauseMarkers(text)) return "Text besteht nur aus Pausen";
  const engine = synth.resolveEngine(body);
  if (engine === "piper" && !isPiperVoice(body.voice)) return "Ungültige Stimme";
  if ((engine === "azure" || engine === "elevenlabs") && !String(body.voice || "").trim()) return "Ungültige Stimme";
  if (body.bitDepth !== undefined && !["8", "16"].includes(String(body.bitDepth))) return "Ungültige Bit-Tiefe";
  return null;
}

// Aussprache-Wörterbuch, das für eine Synthese gilt: global + (falls ein Kunde gewählt ist)
// dessen eigene Einträge, die gleichnamige globale überschreiben (pronunciation-store.js). Die
// Vorschau-Route /api/speak kennt keinen Kunden — dort gilt nur das globale Wörterbuch, siehe
// docs/module/speak.md.
function resolvePronunciationEntries(customerId) {
  return pronunciationStore.effectiveEntries(db, { customerId: customerId || null });
}

// Musikbett-Auswahl aus dem Request-Body auflösen: null, wenn keins gewählt wurde. Ein Bett, das
// einem ANDEREN Kunden gehört, wird abgelehnt statt still ignoriert — sonst könnte man aus
// Versehen ein fremdes Kundenbett unter eine Ansage mischen, nur weil man die ID erraten/kopiert
// hat. Ein globales Bett (customer_id NULL) ist immer erlaubt.
async function resolveMusicOptions(body, customerId) {
  if (!body || !body.musicBedId) return null;
  const bed = musicBedsDb.getMusicBed(db, body.musicBedId);
  if (!bed) {
    throw Object.assign(new Error("Musikbett nicht gefunden"), { code: "BAD_INPUT" });
  }
  if (bed.customer_id && bed.customer_id !== (customerId || null)) {
    throw Object.assign(new Error("Musikbett gehört zu einem anderen Kunden"), { code: "BAD_INPUT" });
  }
  const bedPath = path.join(MUSIC_DIR, bed.filename);
  if (!fs.existsSync(bedPath)) {
    throw Object.assign(new Error("Musikbett-Datei fehlt"), { code: "BAD_INPUT" });
  }
  return {
    bedPath,
    duckDb: mixingMod.clamp(body.musicDb, mixingMod.MIN_DUCK_DB, mixingMod.MAX_DUCK_DB, -18),
    leadIn: mixingMod.clamp(body.musicLeadIn, mixingMod.MIN_LEAD_SECONDS, mixingMod.MAX_LEAD_SECONDS, 1.5),
    leadOut: mixingMod.clamp(body.musicLeadOut, mixingMod.MIN_LEAD_SECONDS, mixingMod.MAX_LEAD_SECONDS, 1.5),
    fade: mixingMod.clamp(body.musicFade, mixingMod.MIN_FADE_SECONDS, mixingMod.MAX_FADE_SECONDS, 1),
  };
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
  // Kein Kunde bekannt (die Vorschau hat noch keinen ausgewählt) -> nur globale Aussprache/nur
  // globale Musikbetten, siehe resolvePronunciationEntries/resolveMusicOptions oben.
  let music;
  try {
    music = await resolveMusicOptions(req.body, null);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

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
        pronunciationEntries: resolvePronunciationEntries(null),
        music,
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
// Vorbelegung des Bundeslands: settings › Unternehmen ist die einzige Quelle (GET /api/internal/company,
// Dienst-Token). Letzter Stand liegt als Datei im Bibliotheks-Volume und überlebt Neustarts; ohne
// jeden Stand gilt die Vorgabe des Kalenders (BC.DEFAULT_STATE), wie bei tickets.
const COMPANY_SNAPSHOT_PATH = path.join(LIBRARY_DIR, "company-snapshot.json");
const companySource = createCompanySource({
  app: "speak",
  store: {
    load: () => {
      try { return JSON.parse(fs.readFileSync(COMPANY_SNAPSHOT_PATH, "utf8")); } catch { return null; }
    },
    save: (snap) => {
      const tmp = `${COMPANY_SNAPSHOT_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snap));
      fs.renameSync(tmp, COMPANY_SNAPSHOT_PATH);
    },
  },
});
function defaultHolidayState() {
  const snap = companySource.current();
  const state = snap && snap.calendar && typeof snap.calendar.state === "string" ? snap.calendar.state.toUpperCase() : "";
  return BC.STATES[state] ? state : BC.DEFAULT_STATE;
}

app.get("/api/holiday-states", (req, res) => {
  companySource.touch();
  res.json({ items: holidaysMod.listStates(), defaultState: defaultHolidayState() });
});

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
  let music;
  try {
    music = await resolveMusicOptions(req.body, customerId || null);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const pronunciationEntries = resolvePronunciationEntries(customerId || null);

  const tag = `feiertage-${year}`;
  const created = [];
  for (const h of holidays) {
    const text = fillTemplate(template.body, { ...placeholders, Feiertag: h.name, Datum: holidaysMod.formatGermanDate(h.date) });
    if (!text.trim() || text.length > 2000) continue;
    const id = crypto.randomUUID();
    const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
    try {
      await synth.synthesizePhoneAnnouncement(
        { engine, text, voice, speed: parseFloat(req.body.speed), volume: parseFloat(req.body.volume), preset, bitDepth, model: req.body.model, pronunciationEntries, music },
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
      musicBedId: music ? req.body.musicBedId : null,
      musicDb: music ? music.duckDb : null,
      musicLeadIn: music ? music.leadIn : null,
      musicLeadOut: music ? music.leadOut : null,
      musicFade: music ? music.fade : null,
    });
    created.push(entry);
  }
  res.status(201).json({ items: created });
});

// --- Kosten/Kontingent-Schätzung ---
app.get("/api/pricing", (req, res) => res.json(pricingMod.PRICING));

// --- Kunden-Ordner ---
// Anlegen/Umbenennen/Deaktivieren laufen immer zuerst über den Kundenstamm (sync.create/rename/
// remove); ist der Dienst-Schlüssel nicht gesetzt, bleibt der Abgleich aus und die Routen
// verhalten sich wie vor der Anbindung (lokale Anlage/Löschung, keine Netzabhängigkeit — so
// braucht die bestehende Testsuite keinen erreichbaren Kundenstamm).
app.get("/api/customers", async (req, res) => {
  if (SERVICE_READY) await sync.ensureFresh();
  // Standard: nur aktive Kunden (Papierkorb ausgeblendet). Der "Inaktive anzeigen"-Bereich der
  // Bibliothek ruft mit ?includeInactive=1 nach, um sie mit dem Wort "im Papierkorb" zu zeigen.
  const includeInactive = req.query.includeInactive === "1" || req.query.includeInactive === "true";
  res.json({ items: libraryDb.listCustomers(db, { includeInactive }) });
});

app.post("/api/customers", async (req, res) => {
  if (!SERVICE_READY) {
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
  if (!SERVICE_READY) return res.status(503).json({ error: "Kundenstamm nicht erreichbar" });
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
  if (!SERVICE_READY) {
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
  const { item: head, trashed, reason } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: reason === "item" ? libraryDb.ITEM_TRASHED_MESSAGE : libraryDb.CUSTOMER_TRASHED_MESSAGE });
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
  const customerId = req.body.customerId || null;
  let music;
  try {
    music = await resolveMusicOptions(req.body, customerId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const pronunciationEntries = resolvePronunciationEntries(customerId);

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
        pronunciationEntries,
        music,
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
      customerId,
      parentId: req.body.parentId || null,
      createdBy: currentUser(req),
      musicBedId: music ? req.body.musicBedId : null,
      musicDb: music ? music.duckDb : null,
      musicLeadIn: music ? music.leadIn : null,
      musicLeadOut: music ? music.leadOut : null,
      musicFade: music ? music.fade : null,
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
  const { item: parent, trashed, reason } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: reason === "item" ? libraryDb.ITEM_TRASHED_MESSAGE : libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!parent) return res.status(404).json({ error: "Nicht gefunden" });
  const preset = presetsMod.resolvePreset(req.body.preset || parent.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const engine = synth.resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";
  // Musikbett der neuen Version: nur übernehmen, wenn der Aufrufer keine eigene Wahl mitschickt
  // (musicBedId nicht im Body) — so wiederholt "Neue Version" automatisch dieselbe Mischung wie
  // die Vorgängerversion, ohne dass die kleine Nachbearbeiten-Oberfläche dafür eigene
  // Musikbett-Felder bräuchte.
  const musicBody =
    req.body.musicBedId !== undefined
      ? req.body
      : {
          musicBedId: parent.music_bed_id,
          musicDb: parent.music_db,
          musicLeadIn: parent.music_lead_in,
          musicLeadOut: parent.music_lead_out,
          musicFade: parent.music_fade,
        };
  let music;
  try {
    music = await resolveMusicOptions(musicBody, parent.customer_id);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const pronunciationEntries = resolvePronunciationEntries(parent.customer_id);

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
        pronunciationEntries,
        music,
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
    musicBedId: music ? musicBody.musicBedId : null,
    musicDb: music ? music.duckDb : null,
    musicLeadIn: music ? music.leadIn : null,
    musicLeadOut: music ? music.leadOut : null,
    musicFade: music ? music.fade : null,
  });
  res.status(201).json({ item: entry });
});

app.get("/api/library/:id/download", (req, res) => {
  const { item: entry, trashed, reason } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: reason === "item" ? libraryDb.ITEM_TRASHED_MESSAGE : libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Datei fehlt" });
  const safeName = sanitizeFilename(entry.name) || "ansage";
  res.download(filePath, `${safeName}.wav`);
});

// A7-Audit (Papierkorb): "Löschen" legt den Eintrag jetzt in den Papierkorb (30 Tage, siehe
// library.js LIBRARY_TRASH_DAYS) statt Zeile UND Datei sofort und ohne Rückweg zu entfernen.
app.delete("/api/library/:id", (req, res) => {
  const { item: entry, trashed, reason } = libraryDb.visibleLibraryItem(db, req.params.id);
  if (trashed) return res.status(404).json({ error: reason === "item" ? libraryDb.ITEM_TRASHED_MESSAGE : libraryDb.CUSTOMER_TRASHED_MESSAGE });
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  libraryDb.trashLibraryItem(db, entry.id);
  res.status(204).end();
});

app.get("/api/library/trash", (req, res) => {
  res.json({ items: libraryDb.listTrash(db) });
});

app.post("/api/library/:id/restore", (req, res) => {
  const entry = libraryDb.getTrashedItem(db, req.params.id);
  if (!entry) return res.status(404).json({ error: "Nicht im Papierkorb." });
  libraryDb.restoreLibraryItem(db, req.params.id);
  res.json({ item: libraryDb.getLibraryItem(db, req.params.id) });
});

// Endgültiges Löschen aus dem Papierkorb — erst hier verschwindet die WAV-Datei tatsächlich.
app.delete("/api/library/:id/purge", (req, res) => {
  const entry = libraryDb.getTrashedItem(db, req.params.id);
  if (!entry) return res.status(404).json({ error: "Nicht im Papierkorb." });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  libraryDb.purgeLibraryItem(db, entry.id);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  res.status(204).end();
});

// Zweisprachiges Set, getrennter Modus: beide Dateien (<name>_de.wav, <name>_en.wav) zusammen als
// ZIP — dasselbe archiver-Muster wie /api/customers/:id/zip oben.
app.get("/api/library/sets/:setId/zip", (req, res) => {
  const items = libraryDb.listBySetId(db, req.params.setId);
  if (items.length === 0) return res.status(404).json({ error: "Set nicht gefunden" });
  const base = sanitizeFilename(items[0].name) || "ansage";
  res.attachment(`${base}.zip`);
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    console.error("set zip error", err);
    res.status(500).end();
  });
  archive.pipe(res);
  for (const item of items) {
    const filePath = path.join(LIBRARY_DIR, `${item.id}.wav`);
    if (!fs.existsSync(filePath)) continue;
    archive.file(filePath, { name: `${base}_${item.language || "de"}.wav` });
  }
  archive.finalize();
});

// --- Aussprache-Wörterbuch (global oder je Kunde, vor jeder Synthese angewandt) ---
app.get("/api/pronunciation", (req, res) => {
  const customerId = req.query.customerId || null;
  res.json({
    global: pronunciationStore.listGlobal(db),
    customer: customerId ? pronunciationStore.listForCustomer(db, customerId) : [],
  });
});

app.post("/api/pronunciation", (req, res) => {
  try {
    const entry = pronunciationStore.createEntry(db, {
      customerId: req.body.customerId || null,
      word: req.body.word,
      replacement: req.body.replacement,
      caseSensitive: !!req.body.caseSensitive,
      createdBy: currentUser(req),
    });
    res.status(201).json({ item: entry });
  } catch (err) {
    const status = err.code === "DUPLICATE" ? 409 : err.code === "NOT_FOUND" ? 404 : 400;
    res.status(status).json({ error: err.message });
  }
});

app.delete("/api/pronunciation/:id", (req, res) => {
  const ok = pronunciationStore.deleteEntry(db, req.params.id);
  if (!ok) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

// --- Musikbett-Bibliothek (global oder je Kunde, zum Mischen unter eine Ansage) ---
app.get("/api/music-beds", (req, res) => {
  res.json({ items: musicBedsDb.listMusicBeds(db, { customerId: req.query.customerId || null }) });
});

// Mengengrenze (Audit B5): Hochladen war unbegrenzt oft möglich (bis 20 MB je Datei). Jetzt
// höchstens MUSIC_UPLOADS_PER_MINUTE je Nutzer und MUSIC_MAX_BEDS Betten insgesamt — geprüft vor
// dem Annehmen der Datei.
const MUSIC_MAX_BEDS = 200;
const MUSIC_UPLOADS_PER_MINUTE = 10;
function musicBedQuota(req, res, next) {
  const n = db.prepare("SELECT COUNT(*) AS n FROM music_beds").get().n;
  if (n >= MUSIC_MAX_BEDS) {
    return res.status(409).json({ error: `Zu viele Musikbetten (höchstens ${MUSIC_MAX_BEDS}) — bitte zuerst nicht mehr genutzte löschen.` });
  }
  next();
}
app.post("/api/music-beds", rateLimit.perUser(MUSIC_UPLOADS_PER_MINUTE, "music-beds", rateLimitKey), musicBedQuota, musicUpload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Datei fehlt" });
  const ext = MUSIC_MIME_EXT[req.file.mimetype];
  if (!ext) return res.status(400).json({ error: "Nur MP3 oder WAV erlaubt" });
  const customerId = req.body.customerId || null;
  if (customerId && !libraryDb.isCustomerActive(db, customerId)) {
    return res.status(400).json({ error: "Kunde nicht gefunden" });
  }
  const name = String(req.body.name || "").trim() || sanitizeFilename(req.file.originalname) || "Musikbett";

  const id = crypto.randomUUID();
  const tmpPath = path.join(TMP_DIR, `${id}-upload.${ext}`);
  fs.writeFileSync(tmpPath, req.file.buffer);
  let durationSeconds;
  try {
    durationSeconds = await synth.probeDurationSeconds(tmpPath);
  } catch {
    fs.unlinkSync(tmpPath);
    return res.status(400).json({ error: "Datei ist keine gültige Audiodatei" });
  }
  if (durationSeconds > MUSIC_MAX_DURATION_SECONDS) {
    fs.unlinkSync(tmpPath);
    return res.status(400).json({ error: `Musikbett zu lang (max. ${Math.round(MUSIC_MAX_DURATION_SECONDS / 60)} Minuten)` });
  }
  const filename = `${id}.${ext}`;
  fs.renameSync(tmpPath, path.join(MUSIC_DIR, filename));
  try {
    const bed = musicBedsDb.createMusicBed(db, { customerId, name, filename, durationSeconds, createdBy: currentUser(req) });
    res.status(201).json({ item: bed });
  } catch (err) {
    if (fs.existsSync(path.join(MUSIC_DIR, filename))) fs.unlinkSync(path.join(MUSIC_DIR, filename));
    res.status(400).json({ error: err.message });
  }
});

// Zum Vorhören in der Oberfläche (<audio>) — inline, kein Download-Header nötig.
app.get("/api/music-beds/:id/audio", (req, res) => {
  const bed = musicBedsDb.getMusicBed(db, req.params.id);
  if (!bed) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(MUSIC_DIR, bed.filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Datei fehlt" });
  res.sendFile(filePath);
});

app.delete("/api/music-beds/:id", (req, res) => {
  const bed = musicBedsDb.getMusicBed(db, req.params.id);
  if (!bed) return res.status(404).json({ error: "Nicht gefunden" });
  musicBedsDb.deleteMusicBed(db, req.params.id);
  const filePath = path.join(MUSIC_DIR, bed.filename);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  res.status(204).end();
});

// --- Übersetzung (für zweisprachige Sets) ---
app.post("/api/translate", rateLimit.perUser(10, "translate", rateLimitKey), async (req, res) => {
  if (!anthropicGuard.requireConfigured(req, res)) return;
  const text = String(req.body.text || "").trim();
  const targetLang = req.body.targetLang === "de" ? "de" : "en";
  if (!text) return res.status(400).json({ error: "Text fehlt" });
  if (text.length > 2000) return res.status(400).json({ error: "Text zu lang (max. 2000 Zeichen)" });
  try {
    const msg = await anthropic.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1024,
      system:
        targetLang === "en"
          ? "Übersetze den folgenden deutschen Text einer Telefonansage ins Englische. Natürlicher, förmlicher Ansagenton für Geschäftskunden. Antworte AUSSCHLIESSLICH mit der Übersetzung, keine Erklärungen, keine Anführungszeichen."
          : "Translate the following English phone-announcement text into German. Formal, natural announcement tone for business customers. Reply with ONLY the translation, no explanations, no quotation marks.",
      messages: [{ role: "user", content: text }],
    });
    const translated = ((msg.content[0] && msg.content[0].text) || "").trim();
    if (!translated) throw new Error("Leere Antwort");
    res.json({ text: translated });
  } catch (err) {
    // Wie beim JSON-Parsen von KI-Antworten (Bauregel 17): ein eigener, degradierter Fehler statt
    // eines rohen 500 — der Nutzer tippt den zweiten Text dann einfach von Hand.
    console.error("translate error", err);
    res.status(502).json({ error: "Übersetzung fehlgeschlagen, bitte Text von Hand eingeben." });
  }
});

// --- Zweisprachige Sets: eine Ansage in Deutsch + Englisch in einem Rutsch ---
app.post("/api/bilingual-sets", ...speakLimits, async (req, res) => {
  const preset = presetsMod.resolvePreset(req.body.preset);
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });

  const textDe = String(req.body.textDe || "").trim();
  if (!textDe) return res.status(400).json({ error: "Deutscher Text fehlt" });
  if (textDe.length > 2000) return res.status(400).json({ error: "Deutscher Text zu lang (max. 2000 Zeichen)" });
  if (!pausesMod.stripPauseMarkers(textDe)) return res.status(400).json({ error: "Deutscher Text besteht nur aus Pausen" });

  const engineDe = synth.ENGINES.includes(req.body.engineDe) ? req.body.engineDe : "azure";
  const voiceDe = req.body.voiceDe;
  if (engineDe === "piper" && !isPiperVoice(voiceDe)) return res.status(400).json({ error: "Ungültige deutsche Stimme" });
  if ((engineDe === "azure" || engineDe === "elevenlabs") && !String(voiceDe || "").trim()) {
    return res.status(400).json({ error: "Ungültige deutsche Stimme" });
  }

  // Piper spricht nur Deutsch (voices.js) — für die englische Spur bleiben nur die Cloud-Engines.
  const engineEn = req.body.engineEn === "elevenlabs" ? "elevenlabs" : "azure";
  const voiceEn = req.body.voiceEn;
  if (req.body.engineEn === "piper") {
    return res.status(400).json({ error: "Piper bietet nur Deutsch — für Englisch Azure oder ElevenLabs wählen." });
  }
  if (!String(voiceEn || "").trim()) return res.status(400).json({ error: "Ungültige englische Stimme" });

  let textEn = String(req.body.textEn || "").trim();
  if (!textEn && req.body.translate) {
    if (!anthropicGuard.isConfigured()) return res.status(503).json({ error: anthropicGuard.MESSAGE });
    try {
      const msg = await anthropic.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 1024,
        system:
          "Übersetze den folgenden deutschen Text einer Telefonansage ins Englische. Natürlicher, förmlicher Ansagenton für Geschäftskunden. Antworte AUSSCHLIESSLICH mit der Übersetzung, keine Erklärungen, keine Anführungszeichen.",
        messages: [{ role: "user", content: textDe }],
      });
      textEn = ((msg.content[0] && msg.content[0].text) || "").trim();
    } catch (err) {
      console.error("bilingual translate error", err);
      return res.status(502).json({ error: "Übersetzung fehlgeschlagen, bitte englischen Text von Hand eingeben." });
    }
  }
  if (!textEn) return res.status(400).json({ error: "Englischer Text fehlt" });
  if (textEn.length > 2000) return res.status(400).json({ error: "Englischer Text zu lang (max. 2000 Zeichen)" });
  if (!pausesMod.stripPauseMarkers(textEn)) return res.status(400).json({ error: "Englischer Text besteht nur aus Pausen" });

  const customerId = req.body.customerId || null;
  if (customerId && !libraryDb.isCustomerActive(db, customerId)) return res.status(400).json({ error: "Kunde nicht gefunden" });

  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";
  const speed = Number.isFinite(parseFloat(req.body.speed)) ? parseFloat(req.body.speed) : 1;
  const volume = Number.isFinite(parseFloat(req.body.volume)) ? parseFloat(req.body.volume) : 1;
  const mode = req.body.mode === "combined" ? "combined" : "separate";
  const pauseBetween = mixingMod.clamp(req.body.pauseBetween, 0.3, 5, 1.5);
  const tags = Array.isArray(req.body.tags)
    ? Array.from(new Set(req.body.tags.map((t) => String(t).trim()).filter(Boolean)))
    : [];

  let music;
  try {
    music = await resolveMusicOptions(req.body, customerId);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const pronunciationEntries = resolvePronunciationEntries(customerId);
  const musicFields = music
    ? { musicBedId: req.body.musicBedId, musicDb: music.duckDb, musicLeadIn: music.leadIn, musicLeadOut: music.leadOut, musicFade: music.fade }
    : { musicBedId: null, musicDb: null, musicLeadIn: null, musicLeadOut: null, musicFade: null };

  if (mode === "separate") {
    const setId = crypto.randomUUID();
    const created = [];
    const languagePlan = [
      { language: "de", text: textDe, engine: engineDe, voice: voiceDe, model: req.body.modelDe },
      { language: "en", text: textEn, engine: engineEn, voice: voiceEn, model: req.body.modelEn },
    ];
    for (const plan of languagePlan) {
      const id = crypto.randomUUID();
      const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
      try {
        await synth.synthesizePhoneAnnouncement(
          { engine: plan.engine, text: plan.text, voice: plan.voice, speed, volume, preset, bitDepth, model: plan.model, pronunciationEntries, music },
          finalPath
        );
      } catch (err) {
        console.error("bilingual-set error", plan.language, err);
        if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
        for (const c of created) {
          const fp = path.join(LIBRARY_DIR, `${c.id}.wav`);
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
          libraryDb.deleteLibraryItem(db, c.id);
        }
        const label = plan.language === "de" ? "Deutsch" : "Englisch";
        return res.status(errorStatus(err)).json({ error: `${label}: ${err.message || "Erzeugung fehlgeschlagen"}` });
      }
      const entry = libraryDb.insertLibraryItem(db, {
        id,
        name,
        text: plan.text,
        engine: plan.engine,
        voice: plan.voice,
        bitDepth,
        speed,
        volume,
        preset: preset.id,
        tags,
        customerId,
        createdBy: currentUser(req),
        language: plan.language,
        setId,
        ...musicFields,
      });
      created.push(entry);
    }
    return res.status(201).json({ items: created, setId });
  }

  // combined: eine Datei "Deutsch, dann Englisch" mit Pause dazwischen.
  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synth.synthesizeBilingualCombined(
      {
        textDe,
        engineDe,
        voiceDe,
        modelDe: req.body.modelDe,
        textEn,
        engineEn,
        voiceEn,
        modelEn: req.body.modelEn,
        speed,
        volume,
        preset,
        bitDepth,
        pauseBetween,
        pronunciationEntries,
        music,
      },
      finalPath
    );
  } catch (err) {
    console.error("bilingual-set combined error", err);
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Erzeugung fehlgeschlagen" });
  }
  const entry = libraryDb.insertLibraryItem(db, {
    id,
    name,
    text: `${textDe}\n\n[EN]\n${textEn}`,
    engine: engineDe,
    voice: voiceDe,
    bitDepth,
    speed,
    volume,
    preset: preset.id,
    tags,
    customerId,
    createdBy: currentUser(req),
    language: "de+en",
    setId: null,
    ...musicFields,
  });
  res.status(201).json({ items: [entry], setId: null });
});

// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));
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
  // Upload-Grenzen von multer (Musikbett > 20 MB, unerwartetes Dateifeld) tragen kein err.status
  // und landeten sonst als generisches "Ein interner Fehler ist aufgetreten" statt einer klaren,
  // abgelehnten Eingabe (gleiche Falle wie doku/server.js, Audit 2026-09-23).
  if (err && err.name === "MulterError") {
    const tooLarge = err.code === "LIMIT_FILE_SIZE";
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge ? `Datei ist zu groß (höchstens ${Math.round(MUSIC_MAX_BYTES / 1024 / 1024)} MB).` : "Upload abgelehnt.",
    });
  }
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
  if (SERVICE_READY) {
    sync.start().catch((err) => console.error("customers-sync: Start fehlgeschlagen", err));
  } else {
    console.warn("customers-sync: Dienst-Schlüssel SERVICE_KEY_SPEAK fehlt — Abgleich mit dem Kundenstamm deaktiviert.");
  }
  companySource.start();
  app.listen(PORT, () => console.log(`speak listening on ${PORT}`));
}

app.companySource = companySource;
module.exports = { app, db, sync, CustomersUnavailableError, SERVICE_READY };
