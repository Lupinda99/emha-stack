// Telefonanlagen-Presets — Zielformat je Anlage. "generic" ist das bisherige Verhalten
// (8 kHz/mono/PCM, per Checkbox zwischen 8- und 16-bit wählbar) und bleibt Standard.
// Alle anderen Presets legen Samplerate/Codec fest vor (Herstellervorgabe), die 8-bit-Option
// blendet die Oberfläche für sie dann aus. Quellen für die Herstellerangaben: 3CX-Doku/Forum,
// FreePBX/Asterisk-Community, Auerswald-Audiokonverter-Seite, Microsoft Learn (Teams), AVM-Support
// -Anleitungen, Yealink/Snom-Supportseiten (Stand 09/2026).
const PBX_PRESETS = {
  generic: {
    id: "generic",
    label: "Generisch (empfohlen)",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: true,
    hint: "WAV · Mono · 8 kHz · 16-bit PCM (optional 8-bit) — passt auf die meisten TK-Anlagen. Wo genau die Datei hochgeladen wird, hängt vom Hersteller ab.",
  },
  "3cx": {
    id: "3cx",
    label: "3CX",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "3CX Admin Console → Prompt Sets bzw. IVR/Warteschleife → eigenen Prompt hochladen. Format: WAV, mono, 8 kHz, 16-bit PCM.",
  },
  asterisk: {
    id: "asterisk",
    label: "Asterisk / FreePBX",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "FreePBX → Admin → System Recordings → Datei hochladen. Format: WAV, mono, 8 kHz, 16-bit PCM.",
  },
  starface: {
    id: "starface",
    label: "Starface",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "STARFACE Configuration → Ansagen/Wartemusik → Datei hochladen. Format: WAV, mono, 8 kHz, 16-bit PCM.",
  },
  auerswald: {
    id: "auerswald",
    label: "Auerswald",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_alaw",
    allowBitToggle: false,
    hint: "Auerswald-Konfigurator → Ansagen/Wartemusik → Datei hochladen. Format vom Hersteller vorgeschrieben: WAV, A-Law, 8-bit, 8 kHz, mono.",
  },
  teams: {
    id: "teams",
    label: "Microsoft Teams Auto Attendant",
    sampleRate: 16000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "Teams Admin Center → Sprachsystem → Ansage hochladen (oder Import-CsOnlineAudioFile). Format: WAV, mono, 16 kHz, 16-bit PCM, max. 5 MB.",
  },
  fritzbox: {
    id: "fritzbox",
    label: "Fritz!Box",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "FRITZ!Box → Telefonie → Ansagen → „Eigene Ansage hochladen“. Format: WAV, mono, 8 kHz, 16-bit PCM. Max. 60 s Ansage / 30 s Warteschleife.",
  },
  yealink: {
    id: "yealink",
    label: "Yealink (Wartemusik)",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_mulaw",
    allowBitToggle: false,
    hint: "Yealink Web-Interface → Einstellungen → Wartemusik hochladen. Format vom Hersteller vorgeschrieben: WAV, µ-law, 8 kHz, mono.",
  },
  snom: {
    id: "snom",
    label: "Snom (Wartemusik)",
    sampleRate: 8000,
    channels: 1,
    codec: "pcm_s16le",
    allowBitToggle: false,
    hint: "Snom Web-Interface → Funktionen → Wartemusik hochladen. Format: WAV, PCM, 8 kHz, 16-bit, mono. Ladezeit unter 3 Sekunden halten (Datei klein halten).",
  },
};

function resolvePreset(id) {
  return Object.prototype.hasOwnProperty.call(PBX_PRESETS, id) ? PBX_PRESETS[id] : PBX_PRESETS.generic;
}

function listPresets() {
  return Object.values(PBX_PRESETS).map(({ id, label, hint, allowBitToggle }) => ({ id, label, hint, allowBitToggle }));
}

module.exports = { PBX_PRESETS, resolvePreset, listPresets };
