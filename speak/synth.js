// Die eigentliche Sprachausgabe-Pipeline (Engine-Aufruf + Telefonanlagen-Format erzwingen +
// verifizieren) — eigenes Modul, damit server.js (HTTP-Endpunkte) und seed-demo.js (Kommandozeile,
// keine offene Portbindung) exakt dieselbe Funktion aufrufen und nie zwei leicht unterschiedliche
// Implementierungen des Formats driften.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const elevenlabsMod = require("./elevenlabs-voices");
const pauses = require("./lib/pauses");
const pronunciation = require("./lib/pronunciation");
const mixing = require("./lib/mixing");

const PIPER_BIN = "/opt/piper/piper";
const VOICES_DIR = "/opt/voices";

function escapeXml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}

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

function azureErrorMessage(status) {
  if (status === 401 || status === 403) return "Azure Speech hat den API-Schlüssel abgelehnt (Schlüssel oder Region prüfen).";
  if (status === 400) return "Azure Speech hat die Anfrage abgelehnt (Stimme oder Text ungültig).";
  if (status === 429) return "Azure Speech: Anfragelimit oder Kontingent erreicht — bitte später erneut versuchen.";
  if (status >= 500) return "Azure Speech ist gerade gestört — bitte später erneut versuchen.";
  return `Azure Speech-Fehler (${status}).`;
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
        "User-Agent": `${process.env.DOMAIN || "localhost"}-speak`,
      },
      body: ssml,
    });
  } catch (err) {
    const e = new Error("Azure Speech nicht erreichbar.");
    e.code = "AZURE_ERROR";
    throw e;
  }
  if (!res.ok) {
    // Re-Audit R4/S4: der Azure-Antwortkörper (kann Regions-/Ressourcendetails enthalten) geht nur
    // gekürzt ins Log, die Oberfläche bekommt einen festen Text je Statusklasse.
    const bodyText = await res.text().catch(() => "");
    console.error(`[speak] Azure TTS ${res.status}: ${bodyText.replace(/\s+/g, " ").slice(0, 300)}`);
    const err = new Error(azureErrorMessage(res.status));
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

// Zielformat ist je Preset (Telefonanlagen-Presets, presets.js) unterschiedlich — der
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
      ["-y", "-loglevel", "error", ...mixing.FILE_ONLY, "-i", inputPath, "-ar", String(preset.sampleRate), "-ac", String(preset.channels), "-acodec", codec, "-af", af, outputPath],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function verifyPhoneFormat(filePath, preset, bitDepth) {
  const expectedCodec = codecForPreset(preset, bitDepth);
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", ...mixing.FILE_ONLY, filePath],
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

// Shared by the live-preview endpoint, the "save to library" endpoint and seed-demo.js, so what
// you hear during preview is exactly what gets stored and exactly what the demo seed produces —
// same principle as the pre-rebuild version, now spanning three possible source engines that all
// funnel through the same format-enforcement step.
const ENGINES = ["azure", "elevenlabs", "piper"];
function resolveEngine(body) {
  return ENGINES.includes(body.engine) ? body.engine : "azure";
}

// Ein Sprachsegment in eine Rohdatei synthetisieren — der Engine-Zweig, den
// synthesizePhoneAnnouncement schon vorher hatte, jetzt eigenständig, damit die Mehrsegment-Pfad
// (Pausen, siehe unten) ihn je Textstück wiederverwenden kann.
async function synthesizeRawSegment(engine, text, voice, speed, model, outPath) {
  if (engine === "azure") {
    fs.writeFileSync(outPath, await synthesizeAzure(text, voice));
  } else if (engine === "elevenlabs") {
    fs.writeFileSync(outPath, await synthesizeElevenLabs(text, voice, model));
  } else {
    await runPiper(text, voice, speed, outPath);
  }
}

function probeDurationSeconds(filePath) {
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", ...mixing.FILE_ONLY, filePath],
      (err, stdout) => {
        if (err) return reject(new Error("ffprobe fehlgeschlagen (Dauer)"));
        const n = parseFloat(stdout);
        if (!Number.isFinite(n) || n <= 0) return reject(new Error("Dauer der Audiodatei nicht lesbar"));
        resolve(n);
      }
    );
  });
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, (err) => (err ? reject(err) : resolve()));
  });
}

// Pausen im Text ("[pause 1s]", lib/pauses.js) -> jedes Textsegment einzeln synthetisiert, jede
// Pause als Stille, alles per ffmpeg-Concat (lib/mixing.js#buildConcatArgs) zu einer Datei
// zusammengefügt. tmpDir bekommt die Zwischendateien, die der Aufrufer im finally aufräumt.
async function synthesizeWithPauses(segments, { engine, voice, speed, model }, tmpDir, tmpPrefix) {
  const parts = [];
  const cleanup = [];
  let i = 0;
  for (const seg of segments) {
    if (seg.type === "pause") {
      parts.push({ type: "silence", seconds: seg.seconds });
      continue;
    }
    const text = seg.text.trim();
    if (!text) continue;
    const segPath = path.join(tmpDir, `${tmpPrefix}-seg${i}${engine === "elevenlabs" ? ".mp3" : ".wav"}`);
    i += 1;
    await synthesizeRawSegment(engine, text, voice, speed, model, segPath);
    cleanup.push(segPath);
    parts.push({ type: "audio", path: segPath });
  }
  try {
    if (!parts.some((p) => p.type === "audio")) throw new Error("Text besteht nur aus Pausen");
    const concatPath = path.join(tmpDir, `${tmpPrefix}-concat.wav`);
    await runFfmpeg(mixing.buildConcatArgs(parts, concatPath));
    return concatPath;
  } finally {
    for (const p of cleanup) if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

// Musikbett unter die fertige Sprachdatei mischen (Ducking + Vor-/Nachlauf + Ein-/Ausblenden,
// siehe lib/mixing.js#buildMixArgs). Braucht zuerst die Dauer der Sprachaufnahme (ffprobe), damit
// das Musikbett exakt auf leadIn+Sprache+leadOut zugeschnitten werden kann.
async function mixWithMusicBed(speechPath, music, outPath) {
  const speechDurationSeconds = await probeDurationSeconds(speechPath);
  await runFfmpeg(
    mixing.buildMixArgs({
      speechPath,
      musicPath: music.bedPath,
      outputPath: outPath,
      speechDurationSeconds,
      leadIn: music.leadIn,
      leadOut: music.leadOut,
      fadeSeconds: music.fade,
      duckDb: music.duckDb,
    })
  );
  return outPath;
}

// Text (nach Anwendung des Aussprache-Wörterbuchs) in EINE Rohdatei verwandeln: ohne Pausenmarker
// ein einzelner Engine-Aufruf, mit Pausenmarkern Segmente + Stille per ffmpeg zusammengefügt
// (lib/pauses.js, synthesizeWithPauses oben). Von synthesizePhoneAnnouncement UND
// synthesizeBilingualCombined genutzt, damit "Text -> eine Sprachdatei" nur einmal implementiert
// ist — bei Zweisprachig-Sets läuft diese Funktion zweimal (einmal je Sprache, mit ggf.
// unterschiedlicher Engine/Stimme), danach werden beide Ergebnisse zusammengefügt.
async function synthesizeTextToFile(rawText, { engine, voice, speed, model, pronunciationEntries }, tmpDir, tmpPrefix) {
  const text = pronunciation.applyDictionary(rawText, pronunciationEntries || []);
  const segments = pauses.parseSegments(text);
  if (segments.length === 1 && segments[0].type === "text") {
    const rawPath = path.join(tmpDir, `${tmpPrefix}-raw${engine === "elevenlabs" ? ".mp3" : ".wav"}`);
    await synthesizeRawSegment(engine, segments[0].text.trim(), voice, speed, model, rawPath);
    return rawPath;
  }
  return synthesizeWithPauses(segments, { engine, voice, speed, model }, tmpDir, tmpPrefix);
}

// opts.pronunciationEntries: vor der Synthese angewandtes Aussprache-Wörterbuch (bereits vom
// Aufrufer für den passenden Kunden/global aufgelöst, siehe pronunciation-store.js).
// opts.music: optionales Musikbett { bedPath, duckDb, leadIn, leadOut, fade } (lib/mixing.js).
// Beides zusammen mit den Pausen im Text (lib/pauses.js) macht aus einem einzelnen Engine-Aufruf
// im einfachen Fall (kein Pausenmarker, kein Musikbett — die weit überwiegende Mehrheit aller
// Ansagen) im komplexeren Fall eine kleine ffmpeg-Pipeline: Segmente -> Concat -> Musikmischung ->
// dieselbe Formatdurchsetzung wie bisher.
async function synthesizePhoneAnnouncement(opts, finalPath) {
  const { engine, text, voice, speed, volume, preset, bitDepth, model, pronunciationEntries, music } = opts;
  const tmpDir = path.dirname(finalPath);
  const tmpPrefix = path.basename(finalPath, path.extname(finalPath)) + "-" + crypto.randomUUID().slice(0, 8);

  let speechPath = null;
  let mixedPath = null;
  try {
    speechPath = await synthesizeTextToFile(text, { engine, voice, speed, model, pronunciationEntries }, tmpDir, tmpPrefix);

    let sourcePath = speechPath;
    if (music && music.bedPath) {
      mixedPath = path.join(tmpDir, `${tmpPrefix}-mixed.wav`);
      await mixWithMusicBed(speechPath, music, mixedPath);
      sourcePath = mixedPath;
    }

    await enforcePhoneFormat(sourcePath, finalPath, preset, bitDepth, volume);
    return await verifyPhoneFormat(finalPath, preset, bitDepth);
  } finally {
    if (speechPath && fs.existsSync(speechPath)) fs.unlinkSync(speechPath);
    if (mixedPath && fs.existsSync(mixedPath)) fs.unlinkSync(mixedPath);
  }
}

// Zweisprachiges Set, "eine Datei"-Modus (Paket O): Deutsch, Stille, Englisch — als EIN
// zusammenhängendes Stück, danach dieselbe Musikmischung/Formatdurchsetzung wie überall sonst.
// Jede Sprache bekommt ihre eigene Engine/Stimme (Piper kann nur Deutsch, siehe voices.js) und ihr
// eigenes Pausen-Handling über synthesizeTextToFile.
async function synthesizeBilingualCombined(opts, finalPath) {
  const {
    textDe, engineDe, voiceDe, modelDe,
    textEn, engineEn, voiceEn, modelEn,
    speed, volume, preset, bitDepth, pauseBetween, pronunciationEntries, music,
  } = opts;
  const tmpDir = path.dirname(finalPath);
  const tmpPrefix = path.basename(finalPath, path.extname(finalPath)) + "-" + crypto.randomUUID().slice(0, 8);

  let dePath = null, enPath = null, concatPath = null, mixedPath = null;
  try {
    dePath = await synthesizeTextToFile(textDe, { engine: engineDe, voice: voiceDe, speed, model: modelDe, pronunciationEntries }, tmpDir, `${tmpPrefix}-de`);
    enPath = await synthesizeTextToFile(textEn, { engine: engineEn, voice: voiceEn, speed, model: modelEn, pronunciationEntries }, tmpDir, `${tmpPrefix}-en`);
    concatPath = path.join(tmpDir, `${tmpPrefix}-concat.wav`);
    await runFfmpeg(
      mixing.buildConcatArgs(
        [{ type: "audio", path: dePath }, { type: "silence", seconds: pauseBetween }, { type: "audio", path: enPath }],
        concatPath
      )
    );

    let sourcePath = concatPath;
    if (music && music.bedPath) {
      mixedPath = path.join(tmpDir, `${tmpPrefix}-mixed.wav`);
      await mixWithMusicBed(sourcePath, music, mixedPath);
      sourcePath = mixedPath;
    }

    await enforcePhoneFormat(sourcePath, finalPath, preset, bitDepth, volume);
    return await verifyPhoneFormat(finalPath, preset, bitDepth);
  } finally {
    if (dePath && fs.existsSync(dePath)) fs.unlinkSync(dePath);
    if (enPath && fs.existsSync(enPath)) fs.unlinkSync(enPath);
    if (concatPath && fs.existsSync(concatPath)) fs.unlinkSync(concatPath);
    if (mixedPath && fs.existsSync(mixedPath)) fs.unlinkSync(mixedPath);
  }
}

module.exports = {
  PIPER_BIN,
  VOICES_DIR,
  escapeXml,
  runPiper,
  synthesizeAzure,
  azureErrorMessage,
  synthesizeElevenLabs,
  synthesizeRawSegment,
  probeDurationSeconds,
  buildAudioFilter,
  codecForPreset,
  enforcePhoneFormat,
  verifyPhoneFormat,
  ENGINES,
  resolveEngine,
  synthesizePhoneAnnouncement,
  synthesizeBilingualCombined,
};
