// Video verkleinern (Ausbau-Playbook 2026-09-24, Paket G): Auflösung, Qualität, Ton — als reine
// Funktion, die aus den Formularwerten ffmpeg-Argumente baut. Nur Werte aus festen Listen werden
// übernommen; alles andere fällt still auf „wie bisher" zurück (Formatwechsel ohne Neuberechnung
// der Bildgröße).
"use strict";

// Nur verkleinern, nie vergrößern: min(Zielhöhe, Originalhöhe); Breite gerade (-2) für H.264.
const HEIGHTS = [1080, 720, 480, 360];
// CRF je Qualitätsstufe (niedriger = besser/größer). VP9 hat eine andere Skala.
const QUALITY = {
  hoch: { x264: 20, vp9: 28, mpeg4: 3 },
  mittel: { x264: 26, vp9: 34, mpeg4: 6 },
  klein: { x264: 32, vp9: 42, mpeg4: 10 },
};

function videoArgs(body, target) {
  const b = body || {};
  const height = HEIGHTS.includes(Number(b.height)) ? Number(b.height) : null;
  const quality = Object.prototype.hasOwnProperty.call(QUALITY, b.quality) ? b.quality : null;
  const mute = b.mute === true || b.mute === "true" || b.mute === "1";
  const fps = [24, 25, 30].includes(Number(b.fps)) ? Number(b.fps) : null;
  const args = [];
  if (height) args.push("-vf", `scale=-2:'min(${height},ih)'`);
  if (fps) args.push("-r", String(fps));
  // Ohne Qualitätswahl, aber mit geänderter Größe: „mittel" — sonst nähme ffmpeg Standardwerte,
  // die bei MP4 oft größer als das Original ausfallen.
  const q = QUALITY[quality || (height || fps ? "mittel" : "")];
  if (q) {
    if (target === "mp4" || target === "mov") {
      args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", String(q.x264), "-pix_fmt", "yuv420p");
      if (!mute) args.push("-c:a", "aac", "-b:a", "128k");
      if (target === "mp4") args.push("-movflags", "+faststart");
    } else if (target === "webm") {
      args.push("-c:v", "libvpx-vp9", "-crf", String(q.vp9), "-b:v", "0", "-deadline", "realtime", "-cpu-used", "8");
      if (!mute) args.push("-c:a", "libopus", "-b:a", "96k");
    } else if (target === "avi") {
      args.push("-c:v", "mpeg4", "-q:v", String(q.mpeg4));
      if (!mute) args.push("-c:a", "mp3", "-b:a", "128k");
    }
  }
  if (mute) args.push("-an");
  return args;
}

module.exports = { videoArgs, HEIGHTS, QUALITY };
