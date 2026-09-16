// Fully local fallback engine — every voice is an ONNX model baked into the image at build time
// (see Dockerfile), so this path never makes a network call. Used when ElevenLabs isn't
// configured/available, or when the user explicitly wants a no-cost/offline render.
//
// Eigenes Modul, damit die Whitelist-Prüfung testbar ist, ohne server.js zu laden (das würde beim
// Require sofort den Port öffnen).
const PIPER_VOICES = {
  "de_DE-thorsten-high": { label: "Thorsten (männlich)", lang: "de", langLabel: "Deutsch" },
  "de_DE-kerstin-low": { label: "Kerstin (weiblich)", lang: "de", langLabel: "Deutsch" },
};

// Ein nackter PIPER_VOICES[name]-Zugriff findet auch alles an Object.prototype: "constructor" oder
// "__proto__" galten damit als gültige Stimme und scheiterten erst tief in der Synthese (500 statt
// sauberer Ablehnung). hasOwnProperty.call prüft nur die eigenen Schlüssel.
function isPiperVoice(voice) {
  return typeof voice === "string" && Object.prototype.hasOwnProperty.call(PIPER_VOICES, voice);
}

module.exports = { PIPER_VOICES, isPiperVoice };
