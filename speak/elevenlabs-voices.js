// Pure helpers for the ElevenLabs engine: turning the raw /v1/voices payload into a safe,
// German-labelled voice list for the dropdown, mapping ElevenLabs' error shapes to readable
// German messages, and the model choice offered to the user. No network calls in this file on
// purpose — server.js does the fetching, everything here is plain data transformation so it can
// be unit-tested without hitting the real API (see test/elevenlabs-voices.test.js).
//
// Free-tier accounts CAN call the Text-to-Speech REST API directly with a server-side key — the
// earlier "ElevenLabs doesn't work on free" diagnosis was wrong. What actually fails is calling it
// with a voice from ElevenLabs' shared Voice Library: any voice whose `category` isn't "premade"
// (i.e. "professional", "cloned", "generated" — voices pulled in from the Library, even once added
// to the account's own workspace) gets rejected with 402 "Free users cannot use library voices via
// the API." GET /v1/voices still lists such voices once they're in the workspace, so `category` on
// each entry — not workspace membership — is the only reliable usability signal. Verified against
// the real account on 2026-09-17: the app's previous default, "Daniel – Corporate Narration"
// (jdKpAe6rxAe99tFGbsAc, category "professional"), fails with exactly that 402; a same-quality
// "premade" voice with the same model works (200, real audio bytes back).

// German-market corporate/phone-announcement labels for this account's German-verified premade
// voices, all confirmed 2026-09-17 (Brian, Bill, Eric, Matilda, Jessica, Lily tested live with
// eleven_multilingual_v2 -> 200 OK; the rest share the same "premade" category so the same rule
// applies). Doubles as the static offline fallback list if the live API call fails.
const CURATED_VOICES = [
  { id: "nPczCjzI2devNBz1zQrb", label: "Brian (männlich, tief, beruhigend)" },
  { id: "pqHfZKP75CvOlQylNhV4", label: "Bill (männlich, weise, ausgeglichen)" },
  { id: "cjVigY5qzO86Huf0OWal", label: "Eric (männlich, sanft, vertrauenswürdig)" },
  { id: "onwK4e9ZLuTAKqWW03F9", label: "Daniel (männlich, förmlich, sachlich)" },
  { id: "TX3LPaxmHKxFdv7VOQHJ", label: "Liam (männlich, energiegeladen, jung)" },
  { id: "CwhRBWXzGAHq8TQ4Fs17", label: "Roger (männlich, locker, voll)" },
  { id: "bIHbv24MWmeRgasZH58o", label: "Will (männlich, entspannt, freundlich)" },
  { id: "XrExE9yKIg1WjnnlVkGX", label: "Matilda (weiblich, sachkundig, professionell)" },
  { id: "cgSgspJ2msm6clMCkdW9", label: "Jessica (weiblich, freundlich, warm)" },
  { id: "pFZP5JQG7iQjIQuC4Bku", label: "Lily (weiblich, samtig, ruhig)" },
  { id: "FGY2WhTYpPnrIDTdsKH5", label: "Laura (weiblich, lebendig, jung)" },
];
const CURATED_BY_ID = new Map(CURATED_VOICES.map((v) => [v.id, v]));

const DEFAULT_VOICE_ID = "nPczCjzI2devNBz1zQrb"; // Brian — tested 2026-09-17, 200 OK on eleven_multilingual_v2
const DEFAULT_VOICE_LABEL = CURATED_BY_ID.get(DEFAULT_VOICE_ID).label;

// The only category the free-tier Text-to-Speech API actually accepts (see file header). Kept as
// its own predicate so the 402-avoidance rule lives in exactly one place.
function isUsableElevenLabsVoice(voice) {
  return !!voice && voice.category === "premade";
}

function isVerifiedGerman(voice) {
  return Array.isArray(voice?.verified_languages) && voice.verified_languages.some((l) => l && l.language === "de");
}

// Raw /v1/voices `voices` array -> what the frontend dropdown needs: usable voices only, with a
// German corporate label where we have one curated.
//
// Nur Stimmen, die Deutsch können (kuratiert oder von ElevenLabs für "de" verifiziert). Die übrigen
// Standard-Stimmen (Adam, Alice, Callum, Harry …) liefern zwar Audio, sprechen Deutsch aber mit
// englischem Akzent — für Telefonansagen unbrauchbar, der Nutzer hat sie am 2026-09-25 als
// "funktionieren nicht" gemeldet. Alle 21 angebotenen Stimmen synthetisierten an dem Tag mit 200.
function filterElevenLabsVoices(rawVoices) {
  return (Array.isArray(rawVoices) ? rawVoices : [])
    .filter(isUsableElevenLabsVoice)
    .map((v) => {
      const curated = CURATED_BY_ID.get(v.voice_id);
      const verifiedGerman = isVerifiedGerman(v) || !!curated;
      return { id: v.voice_id, name: curated ? curated.label : v.name, category: v.category, verifiedGerman };
    })
    .filter((v) => v.verifiedGerman)
    .sort((a, b) => {
      if (a.verifiedGerman !== b.verifiedGerman) return a.verifiedGerman ? -1 : 1;
      return a.name.localeCompare(b.name, "de");
    });
}

// No network access — same curated set as above, used when the live /v1/voices call fails so the
// ElevenLabs tab still offers a voice list that is known to actually work on this account/plan.
function staticFallbackVoices() {
  return CURATED_VOICES.map((v) => ({ id: v.id, name: v.label, category: "premade", verifiedGerman: true }));
}

// Model choice offered to the user. eleven_multilingual_v2 does not accept `language_code` (it
// auto-detects); eleven_flash_v2_5 does and costs half the character credits — see ElevenLabs API
// docs (2026-09), checked via context7 while building this.
const ELEVENLABS_MODELS = {
  multilingual: { id: "eleven_multilingual_v2", label: "Qualität (Multilingual v2)", supportsLanguageCode: false },
  flash: { id: "eleven_flash_v2_5", label: "Günstig (Flash v2.5, halbes Zeichen-Guthaben)", supportsLanguageCode: true },
};
const DEFAULT_MODEL_KEY = "multilingual";

function resolveElevenLabsModel(key) {
  return ELEVENLABS_MODELS[key] || ELEVENLABS_MODELS[DEFAULT_MODEL_KEY];
}

function modelListForClient() {
  return Object.entries(ELEVENLABS_MODELS).map(([key, m]) => ({ key, label: m.label }));
}

// Maps an ElevenLabs error response to a German, user-facing message plus a stable `code` the
// route handlers use to pick the right HTTP status (see errorStatus() in server.js). Pure — takes
// the already-parsed (or null, if the body wasn't JSON) error body, no network/await in here.
function mapElevenLabsError(status, detail) {
  const inner = (detail && detail.detail) || null; // ElevenLabs nests everything under `detail`
  const elStatus = inner && inner.status;
  if (elStatus === "free_users_not_allowed") {
    return {
      code: "VOICE_NOT_ALLOWED",
      message:
        "Diese Stimme ist auf dem aktuellen ElevenLabs-Plan nicht per API nutzbar (Bibliotheks-Stimme statt Standard-Stimme). Bitte eine andere Stimme wählen.",
    };
  }
  if (elStatus === "quota_exceeded" || elStatus === "character_limit_exceeded") {
    return {
      code: "QUOTA_EXCEEDED",
      message: "Zeichenkontingent bei ElevenLabs aufgebraucht. Bitte auf Azure oder Piper ausweichen oder bis zum nächsten Abrechnungszeitraum warten.",
    };
  }
  if (status === 401) {
    return { code: "UNAUTHORIZED", message: "ElevenLabs-API-Key ungültig oder ohne ausreichende Berechtigung." };
  }
  if (status === 429) {
    return { code: "RATE_LIMITED", message: "Zu viele Anfragen bei ElevenLabs. Bitte kurz warten und erneut versuchen." };
  }
  const rawMsg = inner && (inner.message || inner);
  return { code: "ELEVENLABS_ERROR", message: typeof rawMsg === "string" ? rawMsg : `ElevenLabs-Fehler (${status})` };
}

module.exports = {
  isUsableElevenLabsVoice,
  filterElevenLabsVoices,
  staticFallbackVoices,
  DEFAULT_VOICE_ID,
  DEFAULT_VOICE_LABEL,
  CURATED_VOICES,
  ELEVENLABS_MODELS,
  DEFAULT_MODEL_KEY,
  resolveElevenLabsModel,
  modelListForClient,
  mapElevenLabsError,
};
