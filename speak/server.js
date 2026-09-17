const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { execFile } = require("child_process");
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

const PIPER_BIN = "/opt/piper/piper";
const VOICES_DIR = "/opt/voices";

// Persistent (named Docker volume) — die "Bibliothek" gespeicherter Telefonansagen, WAV-Dateien
// plus die SQLite-Datenbank (Kunden-Ordner, Vorlagen, Metadaten/Versionen/Tags), beides im selben
// Volume, damit sie bei Container-Neubau/-Neustart erhalten bleiben.
const LIBRARY_DIR = "/data/library";
if (!fs.existsSync(LIBRARY_DIR)) fs.mkdirSync(LIBRARY_DIR, { recursive: true });
const DB_PATH = path.join(LIBRARY_DIR, "speak.db");
const LEGACY_JSON_PATH = path.join(LIBRARY_DIR, "library.json");
const db = createDb(DB_PATH);
migrateJsonLibrary(db, LEGACY_JSON_PATH);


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

function escapeXml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}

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
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const name of fs.readdirSync(TMP_DIR)) {
    const fp = path.join(TMP_DIR, name);
    if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
  }
}, 10 * 60 * 1000);

function runPiper(text, voiceId, speed, outPath) {
  return new Promise((resolve, reject) => {
    const modelPath = path.join(VOICES_DIR, voiceId, "model.onnx");
    // User-facing "speed" is intuitive (>1 = faster); Piper's own --length-scale is the inverse
    // (it scales duration, so a smaller number means faster speech).
    const lengthScale = Number.isFinite(speed) && speed > 0 ? 1 / speed : 1;
    const child = execFile(
      PIPER_BIN,
      ["--model", modelPath, "--output_file", outPath, "--length_scale", String(lengthScale)],
      (err) => (err ? reject(err) : resolve())
    );
    child.stdin.write(text);
    child.stdin.end();
  });
}

async function synthesizeAzure(text, voiceId) {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region) {
    const err = new Error("Azure Speech ist auf diesem Server nicht konfiguriert (Key/Region fehlen).");
    err.code = "NO_API_KEY";
    throw err;
  }
  // Requesting Azure's own high-quality PCM output rather than its 8kHz option deliberately —
  // the same enforcePhoneFormat() ffmpeg pass downsamples every engine's raw output uniformly,
  // so engine-specific output-format quirks never leak into the shared pipeline.
  const locale = voiceId.split("-").slice(0, 2).join("-"); // "de-DE-ConradNeural" -> "de-DE"
  // Every interpolated value gets escaped, not just the spoken text — voiceId/locale come in from
  // the request body and would otherwise be able to inject SSML markup of their own.
  const ssml = `<speak version='1.0' xml:lang='${escapeXml(locale)}'><voice xml:lang='${escapeXml(locale)}' name='${escapeXml(voiceId)}'>${escapeXml(text)}</voice></speak>`;
  let res;
  try {
    res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
        "User-Agent": "emha-speak",
      },
      body: ssml,
    });
  } catch (err) {
    const e = new Error("Azure Speech nicht erreichbar.");
    e.code = "AZURE_ERROR";
    throw e;
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    const err = new Error(bodyText || `Azure-Fehler (${res.status})`);
    err.code = res.status === 401 || res.status === 403 ? "NO_API_KEY" : "AZURE_ERROR";
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

async function synthesizeElevenLabs(text, voiceId, modelKey) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    const err = new Error("ElevenLabs ist auf diesem Server nicht konfiguriert (kein API-Key hinterlegt).");
    err.code = "NO_API_KEY";
    throw err;
  }
  // Unknown/missing keys fall back to the default model inside resolveElevenLabsModel().
  const model = elevenlabsMod.resolveElevenLabsModel(modelKey);
  const body = { text, model_id: model.id };
  // language_code is rejected by eleven_multilingual_v2 ("not supported for multilingual_v2
  // models" per ElevenLabs' own API docs) but improves language enforcement/text normalization on
  // the Flash/Turbo v2.5 models — only sent when the chosen model actually accepts it.
  if (model.supportsLanguageCode) body.language_code = "de";
  let res;
  try {
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const e = new Error("ElevenLabs nicht erreichbar.");
    e.code = "ELEVENLABS_ERROR";
    throw e;
  }
  if (!res.ok) {
    let detail = null;
    try {
      detail = await res.json();
    } catch {
      /* non-JSON error body, fall through to generic message */
    }
    const mapped = elevenlabsMod.mapElevenLabsError(res.status, detail);
    const err = new Error(mapped.message);
    err.code = mapped.code;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

// Zielformat ist jetzt je Preset (Telefonanlagen-Presets, presets.js) unterschiedlich — der
// "generic"-Preset ist das bisherige Verhalten (8 kHz/mono/PCM, 8- oder 16-bit per Checkbox),
// alle anderen legen Samplerate/Codec fest nach Herstellervorgabe vor.
function buildAudioFilter(volume) {
  const v = parseFloat(volume);
  const filters = ["loudnorm=I=-16:TP=-1.5:LRA=11"];
  if (Number.isFinite(v) && v > 0 && Math.abs(v - 1) > 0.01) filters.push(`volume=${v}`);
  return filters.join(",");
}

function codecForPreset(preset, bitDepth) {
  if (preset.id === "generic") return bitDepth === "8" ? "pcm_u8" : "pcm_s16le";
  return preset.codec;
}

function enforcePhoneFormat(inputPath, outputPath, preset, bitDepth, volume) {
  const codec = codecForPreset(preset, bitDepth);
  const af = buildAudioFilter(volume);
  return new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", inputPath, "-ar", String(preset.sampleRate), "-ac", String(preset.channels), "-acodec", codec, "-af", af, outputPath],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function verifyPhoneFormat(filePath, preset, bitDepth) {
  const expectedCodec = codecForPreset(preset, bitDepth);
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", filePath],
      (err, stdout) => {
        if (err) return reject(new Error("ffprobe fehlgeschlagen"));
        let info;
        try {
          info = JSON.parse(stdout).streams[0];
        } catch {
          return reject(new Error("ffprobe-Ausgabe unlesbar"));
        }
        if (
          !info ||
          info.codec_name !== expectedCodec ||
          String(info.sample_rate) !== String(preset.sampleRate) ||
          info.channels !== preset.channels
        ) {
          return reject(
            new Error(
              `Format-Verifikation fehlgeschlagen: ${info ? `${info.codec_name}, ${info.sample_rate} Hz, ${info.channels} Kanal/Kanäle` : "keine Audiospur"}`
            )
          );
        }
        resolve(info);
      }
    );
  });
}

// Shared by the live-preview endpoint and the "save to library" endpoint, so what you hear during
// preview is exactly what gets stored — same principle as the pre-rebuild version, now spanning
// two possible source engines that both funnel through the same format-enforcement step.
const ENGINES = ["azure", "elevenlabs", "piper"];
function resolveEngine(body) {
  return ENGINES.includes(body.engine) ? body.engine : "azure";
}

async function synthesizePhoneAnnouncement(opts, finalPath) {
  const { engine, text, voice, speed, volume, preset, bitDepth, model } = opts;
  const rawPath = finalPath + (engine === "elevenlabs" ? ".raw.mp3" : ".raw.wav");
  if (engine === "azure") {
    fs.writeFileSync(rawPath, await synthesizeAzure(text, voice));
  } else if (engine === "elevenlabs") {
    fs.writeFileSync(rawPath, await synthesizeElevenLabs(text, voice, model));
  } else {
    await runPiper(text, voice, speed, rawPath);
  }
  await enforcePhoneFormat(rawPath, finalPath, preset, bitDepth, volume);
  const info = await verifyPhoneFormat(finalPath, preset, bitDepth);
  if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
  return info;
}

function validateSpeakInput(body, preset) {
  const text = String(body.text || "").trim();
  if (!text) return "Text fehlt";
  if (text.length > 2000) return "Text zu lang (max. 2000 Zeichen)";
  const engine = resolveEngine(body);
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

app.post("/api/speak", async (req, res) => {
  const preset = presetsMod.resolvePreset(req.body.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const engine = resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";

  const jobId = crypto.randomUUID();
  const outPath = path.join(TMP_DIR, `${jobId}.wav`);
  try {
    await synthesizePhoneAnnouncement(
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
app.post("/api/holiday-sets", async (req, res) => {
  const { state, year, templateId, placeholders, customerId } = req.body;
  let holidays;
  try {
    holidays = holidaysMod.computeHolidays(state, year);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  const template = db.prepare("SELECT * FROM templates WHERE id = ?").get(templateId);
  if (!template) return res.status(400).json({ error: "Vorlage nicht gefunden" });
  if (customerId && !db.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) {
    return res.status(400).json({ error: "Kunde nicht gefunden" });
  }
  const preset = presetsMod.resolvePreset(req.body.preset);
  const engine = resolveEngine(req.body);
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
      await synthesizePhoneAnnouncement(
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
app.get("/api/customers", (req, res) => res.json({ items: libraryDb.listCustomers(db) }));

app.post("/api/customers", (req, res) => {
  try {
    const c = libraryDb.createCustomer(db, req.body.name);
    res.status(201).json({ item: c });
  } catch (err) {
    res.status(err.code === "DUPLICATE" ? 409 : 400).json({ error: err.message });
  }
});

app.delete("/api/customers/:id", (req, res) => {
  const ok = libraryDb.deleteCustomer(db, req.params.id);
  if (!ok) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

app.get("/api/customers/:id/zip", (req, res) => {
  const customer = db.prepare("SELECT name FROM customers WHERE id = ?").get(req.params.id);
  if (!customer) return res.status(404).json({ error: "Nicht gefunden" });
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
  const head = libraryDb.getLibraryItem(db, req.params.id);
  if (!head) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ items: libraryDb.listVersions(db, req.params.id) });
});

app.post("/api/library", async (req, res) => {
  const preset = presetsMod.resolvePreset(req.body.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  if (req.body.customerId && !db.prepare("SELECT 1 FROM customers WHERE id = ?").get(req.body.customerId)) {
    return res.status(400).json({ error: "Kunde nicht gefunden" });
  }
  const engine = resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";
  const tags = Array.isArray(req.body.tags)
    ? Array.from(new Set(req.body.tags.map((t) => String(t).trim()).filter(Boolean)))
    : [];

  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synthesizePhoneAnnouncement(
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
app.post("/api/library/:id/new-version", async (req, res) => {
  const parent = libraryDb.getLibraryItem(db, req.params.id);
  if (!parent) return res.status(404).json({ error: "Nicht gefunden" });
  const preset = presetsMod.resolvePreset(req.body.preset || parent.preset);
  const error = validateSpeakInput(req.body, preset);
  if (error) return res.status(400).json({ error });
  const engine = resolveEngine(req.body);
  const bitDepth = preset.allowBitToggle && req.body.bitDepth === "8" ? "8" : "16";

  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synthesizePhoneAnnouncement(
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
  const entry = libraryDb.getLibraryItem(db, req.params.id);
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Datei fehlt" });
  const safeName = sanitizeFilename(entry.name) || "ansage";
  res.download(filePath, `${safeName}.wav`);
});

app.delete("/api/library/:id", (req, res) => {
  const entry = libraryDb.getLibraryItem(db, req.params.id);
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`speak listening on ${PORT}`));
