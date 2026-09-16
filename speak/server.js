const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { execFile } = require("child_process");

const app = express();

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

// Persistent (named Docker volume) — the "Bibliothek" of saved phone announcements, kept across
// container rebuilds/restarts so a prompt generated once can be reused without regenerating it
// (and, for the ElevenLabs engine, without spending credits again).
const LIBRARY_DIR = "/data/library";
const LIBRARY_META = path.join(LIBRARY_DIR, "library.json");
if (!fs.existsSync(LIBRARY_DIR)) fs.mkdirSync(LIBRARY_DIR, { recursive: true });
if (!fs.existsSync(LIBRARY_META)) fs.writeFileSync(LIBRARY_META, "[]");

function loadLibrary() {
  try {
    return JSON.parse(fs.readFileSync(LIBRARY_META, "utf8"));
  } catch {
    return [];
  }
}
// Atomic write (temp + rename): a crash mid-write, or a read racing a write, can otherwise leave
// or observe a truncated library.json and lose every saved announcement.
function saveLibraryMeta(list) {
  const tmp = LIBRARY_META + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, LIBRARY_META);
}

// Fully local fallback engine — every voice is an ONNX model baked into the image at build time
// (see Dockerfile), so this path never makes a network call. Used when ElevenLabs isn't
// configured/available, or when the user explicitly wants a no-cost/offline render.
const PIPER_VOICES = {
  "de_DE-thorsten-high": { label: "Thorsten (männlich)", lang: "de", langLabel: "Deutsch" },
  "de_DE-kerstin-low": { label: "Kerstin (weiblich)", lang: "de", langLabel: "Deutsch" },
};

// Azure Neural TTS — the default engine. Purpose-built for telephony/IVR, very natural German
// voices, generous free tier (500k characters/month on the F0 Speech resource tier as of this
// writing). Direct REST call with a server-side subscription key (AZURE_SPEECH_KEY) + region
// (AZURE_SPEECH_REGION) — no SDK needed, the synthesize endpoint takes the key directly, no
// separate bearer-token exchange required.
const AZURE_DEFAULT_VOICE_ID = "de-DE-ConradNeural"; // male, calm — closest match to what "Daniel" was meant to be
const AZURE_DEFAULT_VOICE_LABEL = "Conrad (männlich, ruhig)";

// ElevenLabs — secondary engine (kept available; German TTS works fine through the multilingual
// model with any *premade*-category voice, just not with the account's paid-tier-only voices —
// see emha_app_speak_phone_rebuild.md for the full story). Calls ElevenLabs' own REST API
// directly with a server-side API key (ELEVENLABS_API_KEY); this is a plain HTTPS call, not
// related to any Claude-side MCP connector, so it works independently of whatever Claude session
// configured this app.
const ELEVENLABS_MODEL_ID = "eleven_multilingual_v2";
const ELEVENLABS_DEFAULT_VOICE_ID = "jdKpAe6rxAe99tFGbsAc"; // "Daniel – Corporate Narration", tested 2026-08-28
const ELEVENLABS_DEFAULT_VOICE_LABEL = "Daniel – Corporate Narration (männlich, ruhig, warm)";

function escapeXml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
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

// Only ever returns voices already in the account's own ElevenLabs workspace (GET /v1/voices) —
// never the public shared-voice library — which is exactly the set that actually works on a
// plan that rejects library voices with 400 'free_users_not_allowed'. No extra filtering needed:
// if it comes back from this endpoint, it's safe to use.
app.get("/api/elevenlabs-voices", async (req, res) => {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return res.json({ available: false, voices: [], defaultVoiceId: null });
  try {
    const r = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": apiKey } });
    if (!r.ok) return res.json({ available: false, voices: [], defaultVoiceId: null });
    const data = await r.json();
    const voices = (data.voices || []).map((v) => ({ id: v.voice_id, name: v.name, category: v.category || null }));
    res.json({ available: true, voices, defaultVoiceId: ELEVENLABS_DEFAULT_VOICE_ID, defaultVoiceLabel: ELEVENLABS_DEFAULT_VOICE_LABEL });
  } catch (err) {
    res.json({ available: false, voices: [], defaultVoiceId: null });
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

async function synthesizeElevenLabs(text, voiceId) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    const err = new Error("ElevenLabs ist auf diesem Server nicht konfiguriert (kein API-Key hinterlegt).");
    err.code = "NO_API_KEY";
    throw err;
  }
  let res;
  try {
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: ELEVENLABS_MODEL_ID }),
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
    const status = detail && detail.detail && detail.detail.status;
    if (status === "free_users_not_allowed") {
      const err = new Error(
        "Diese Stimme ist auf dem aktuellen ElevenLabs-Plan nicht verfügbar (Library-Stimme statt Workspace-eigener Stimme). Bitte eine andere Stimme wählen."
      );
      err.code = "VOICE_NOT_ALLOWED";
      throw err;
    }
    const rawMsg = detail && detail.detail && (detail.detail.message || detail.detail);
    const err = new Error(typeof rawMsg === "string" ? rawMsg : `ElevenLabs-Fehler (${res.status})`);
    err.code = "ELEVENLABS_ERROR";
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

// Fixed target format is the whole point of this app: WAV · Mono · 8 kHz · 16-bit PCM (or 8-bit
// on request) for telephone systems — enforced here regardless of which engine produced the raw
// audio, then independently verified via ffprobe (verifyPhoneFormat) rather than just trusted.
function buildAudioFilter(volume) {
  const v = parseFloat(volume);
  const filters = ["loudnorm=I=-16:TP=-1.5:LRA=11"];
  if (Number.isFinite(v) && v > 0 && Math.abs(v - 1) > 0.01) filters.push(`volume=${v}`);
  return filters.join(",");
}

function enforcePhoneFormat(inputPath, outputPath, bitDepth, volume) {
  const codec = bitDepth === "8" ? "pcm_u8" : "pcm_s16le";
  const af = buildAudioFilter(volume);
  return new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", inputPath, "-ar", "8000", "-ac", "1", "-acodec", codec, "-af", af, outputPath],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function verifyPhoneFormat(filePath, bitDepth) {
  const expectedCodec = bitDepth === "8" ? "pcm_u8" : "pcm_s16le";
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
        if (!info || info.codec_name !== expectedCodec || String(info.sample_rate) !== "8000" || info.channels !== 1) {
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
  const { engine, text, voice, speed, volume, bitDepth } = opts;
  const rawPath = finalPath + (engine === "piper" ? ".raw.wav" : engine === "azure" ? ".raw.wav" : ".raw.mp3");
  if (engine === "azure") {
    fs.writeFileSync(rawPath, await synthesizeAzure(text, voice));
  } else if (engine === "elevenlabs") {
    fs.writeFileSync(rawPath, await synthesizeElevenLabs(text, voice));
  } else {
    await runPiper(text, voice, speed, rawPath);
  }
  await enforcePhoneFormat(rawPath, finalPath, bitDepth, volume);
  const info = await verifyPhoneFormat(finalPath, bitDepth);
  if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
  return info;
}

function validateSpeakInput(body) {
  const text = String(body.text || "").trim();
  if (!text) return "Text fehlt";
  if (text.length > 2000) return "Text zu lang (max. 2000 Zeichen)";
  const engine = resolveEngine(body);
  if (engine === "piper" && !PIPER_VOICES[body.voice]) return "Ungültige Stimme";
  if ((engine === "azure" || engine === "elevenlabs") && !String(body.voice || "").trim()) return "Ungültige Stimme";
  if (body.bitDepth !== undefined && !["8", "16"].includes(String(body.bitDepth))) return "Ungültige Bit-Tiefe";
  return null;
}

function errorStatus(err) {
  return err.code === "NO_API_KEY" || err.code === "VOICE_NOT_ALLOWED" ? 400 : 500;
}

app.post("/api/speak", async (req, res) => {
  const error = validateSpeakInput(req.body);
  if (error) return res.status(400).json({ error });
  const engine = resolveEngine(req.body);
  const bitDepth = req.body.bitDepth === "8" ? "8" : "16";

  const jobId = crypto.randomUUID();
  const outPath = path.join(TMP_DIR, `${jobId}.wav`);
  try {
    await synthesizePhoneAnnouncement(
      { engine, text: req.body.text.trim(), voice: req.body.voice, speed: parseFloat(req.body.speed), volume: req.body.volume, bitDepth },
      outPath
    );
  } catch (err) {
    console.error("speak error", err);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Sprachausgabe fehlgeschlagen" });
  }
  res.download(outPath, "ansage.wav", () => {
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  });
});

// --- Saved announcements library (persistent, shared across all users) ---

app.get("/api/library", (req, res) => {
  res.json({ items: loadLibrary() });
});

app.post("/api/library", async (req, res) => {
  const error = validateSpeakInput(req.body);
  if (error) return res.status(400).json({ error });
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const engine = resolveEngine(req.body);
  const bitDepth = req.body.bitDepth === "8" ? "8" : "16";

  const id = crypto.randomUUID();
  const finalPath = path.join(LIBRARY_DIR, `${id}.wav`);
  try {
    await synthesizePhoneAnnouncement(
      { engine, text: req.body.text.trim(), voice: req.body.voice, speed: parseFloat(req.body.speed), volume: req.body.volume, bitDepth },
      finalPath
    );
  } catch (err) {
    console.error("library save error", err);
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
    return res.status(errorStatus(err)).json({ error: err.message || "Erzeugung fehlgeschlagen" });
  }

  const entry = {
    id,
    name,
    text: req.body.text.trim(),
    engine,
    voice: req.body.voice,
    bitDepth,
    speed: parseFloat(req.body.speed) || 1,
    volume: parseFloat(req.body.volume) || 1,
    createdAt: new Date().toISOString(),
    createdBy: currentUser(req),
  };
  const list = loadLibrary();
  list.unshift(entry);
  saveLibraryMeta(list);
  res.status(201).json({ item: entry });
});

app.get("/api/library/:id/download", (req, res) => {
  const entry = loadLibrary().find((e) => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: "Nicht gefunden" });
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Datei fehlt" });
  const safeName = entry.name.replace(/[^a-zA-Z0-9-_ äöüÄÖÜß]/g, "").trim() || "ansage";
  res.download(filePath, `${safeName}.wav`);
});

app.delete("/api/library/:id", (req, res) => {
  const list = loadLibrary();
  const idx = list.findIndex((e) => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Nicht gefunden" });
  const [entry] = list.splice(idx, 1);
  const filePath = path.join(LIBRARY_DIR, `${entry.id}.wav`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  saveLibraryMeta(list);
  res.status(204).end();
});

app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`speak listening on ${PORT}`));
