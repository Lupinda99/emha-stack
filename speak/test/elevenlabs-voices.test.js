const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isUsableElevenLabsVoice,
  filterElevenLabsVoices,
  staticFallbackVoices,
  resolveElevenLabsModel,
  modelListForClient,
  mapElevenLabsError,
  CURATED_VOICES,
  DEFAULT_VOICE_ID,
} = require("../elevenlabs-voices");

// --- isUsableElevenLabsVoice ---
// The rule this whole module exists to enforce: free-tier accounts get 402 payment_required from
// ElevenLabs' Text-to-Speech API for anything that isn't a "premade" (ElevenLabs' own stock)
// voice, even once a paid-tier Library voice has been added to the account's own workspace — see
// module header. Confirmed live against the account on 2026-09-17.
test("isUsableElevenLabsVoice akzeptiert nur category=premade", () => {
  assert.equal(isUsableElevenLabsVoice({ category: "premade" }), true);
  for (const category of ["professional", "cloned", "generated", undefined, null, ""]) {
    assert.equal(isUsableElevenLabsVoice({ category }), false, `category=${category} darf nicht nutzbar sein`);
  }
});

test("isUsableElevenLabsVoice lehnt fehlende/kaputte Eingaben ab", () => {
  for (const v of [null, undefined, {}, "premade"]) assert.equal(isUsableElevenLabsVoice(v), false);
});

// --- filterElevenLabsVoices ---
const RAW_VOICES = [
  // premade, curated, German-verified -> should appear, with the curated German label
  { voice_id: "nPczCjzI2devNBz1zQrb", name: "Brian - Deep, Resonant and Comforting", category: "premade", verified_languages: [{ language: "de" }, { language: "en" }] },
  // premade, not in the curated list, no German verification -> left out (speaks German with an accent)
  { voice_id: "unknown-premade-id", name: "Zed - Test Voice", category: "premade", verified_languages: [{ language: "en" }] },
  // paid-tier voice pulled from the shared Library and added to the workspace: still listed by
  // GET /v1/voices, but 402s on synthesis — must be filtered out entirely, this is the bug fixed here
  { voice_id: "jdKpAe6rxAe99tFGbsAc", name: "Daniel - Corporate Narration", category: "professional", verified_languages: [{ language: "de" }] },
  // a cloned voice would behave the same way on free tier — also excluded
  { voice_id: "some-cloned-id", name: "Meine geklonte Stimme", category: "cloned", verified_languages: [] },
];

test("filterElevenLabsVoices schließt alles außer premade aus", () => {
  const result = filterElevenLabsVoices(RAW_VOICES);
  const ids = result.map((v) => v.id);
  assert.ok(!ids.includes("jdKpAe6rxAe99tFGbsAc"), "professional-Stimme (kostenpflichtig, 402 im Free-Tarif) darf nicht auftauchen");
  assert.ok(!ids.includes("some-cloned-id"), "cloned-Stimme darf nicht auftauchen");
  assert.deepEqual(ids, ["nPczCjzI2devNBz1zQrb"]);
});

test("filterElevenLabsVoices setzt das kuratierte deutsche Label, wo vorhanden", () => {
  const result = filterElevenLabsVoices(RAW_VOICES);
  const brian = result.find((v) => v.id === "nPczCjzI2devNBz1zQrb");
  assert.equal(brian.name, "Brian (männlich, tief, beruhigend)");
  const helga = filterElevenLabsVoices([{ voice_id: "de-premade-id", name: "Helga - Test", category: "premade", verified_languages: [{ language: "de" }] }]);
  assert.equal(helga[0].name, "Helga - Test", "ohne kuratiertes Label bleibt der Originalname stehen");
});

test("filterElevenLabsVoices lässt Stimmen ohne Deutsch weg", () => {
  const result = filterElevenLabsVoices(RAW_VOICES);
  assert.ok(!result.some((v) => v.id === "unknown-premade-id"), "nur-englische Stimme darf nicht angeboten werden");
  assert.ok(result.every((v) => v.verifiedGerman));
});

test("filterElevenLabsVoices verarbeitet leere/kaputte Eingaben ohne zu werfen", () => {
  assert.deepEqual(filterElevenLabsVoices([]), []);
  assert.deepEqual(filterElevenLabsVoices(null), []);
  assert.deepEqual(filterElevenLabsVoices(undefined), []);
});

// --- staticFallbackVoices ---
test("staticFallbackVoices liefert dieselbe Stimmenzahl wie CURATED_VOICES, alle als premade/verifiedGerman markiert", () => {
  const fallback = staticFallbackVoices();
  assert.equal(fallback.length, CURATED_VOICES.length);
  for (const v of fallback) {
    assert.equal(v.category, "premade");
    assert.equal(v.verifiedGerman, true);
    assert.ok(v.id && v.name);
  }
});

test("die Standard-Stimme ist Teil der kuratierten/Fallback-Liste", () => {
  assert.ok(CURATED_VOICES.some((v) => v.id === DEFAULT_VOICE_ID));
});

// --- resolveElevenLabsModel ---
test("resolveElevenLabsModel: eleven_multilingual_v2 unterstützt kein language_code", () => {
  const m = resolveElevenLabsModel("multilingual");
  assert.equal(m.id, "eleven_multilingual_v2");
  assert.equal(m.supportsLanguageCode, false);
});

test("resolveElevenLabsModel: eleven_flash_v2_5 unterstützt language_code", () => {
  const m = resolveElevenLabsModel("flash");
  assert.equal(m.id, "eleven_flash_v2_5");
  assert.equal(m.supportsLanguageCode, true);
});

test("resolveElevenLabsModel fällt bei unbekanntem/fehlendem Key auf multilingual zurück", () => {
  for (const key of [undefined, null, "", "does-not-exist"]) {
    assert.equal(resolveElevenLabsModel(key).id, "eleven_multilingual_v2");
  }
});

test("modelListForClient liefert beide Modelle mit key+label", () => {
  const list = modelListForClient();
  assert.deepEqual(
    list.map((m) => m.key).sort(),
    ["flash", "multilingual"]
  );
  for (const m of list) assert.equal(typeof m.label, "string");
});

// --- mapElevenLabsError ---
test("mapElevenLabsError erkennt free_users_not_allowed (Bibliotheks-Stimme) als VOICE_NOT_ALLOWED", () => {
  const mapped = mapElevenLabsError(402, { detail: { status: "free_users_not_allowed", message: "Free users cannot use library voices via the API." } });
  assert.equal(mapped.code, "VOICE_NOT_ALLOWED");
  assert.match(mapped.message, /Plan nicht/);
});

test("mapElevenLabsError erkennt Kontingent-Fehler als QUOTA_EXCEEDED", () => {
  for (const status of ["quota_exceeded", "character_limit_exceeded"]) {
    const mapped = mapElevenLabsError(401, { detail: { status } });
    assert.equal(mapped.code, "QUOTA_EXCEEDED");
    assert.match(mapped.message, /kontingent/i);
  }
});

test("mapElevenLabsError erkennt 401 ohne bekannten detail.status als UNAUTHORIZED", () => {
  const mapped = mapElevenLabsError(401, { detail: { status: "missing_permissions", message: "fehlende Berechtigung" } });
  assert.equal(mapped.code, "UNAUTHORIZED");
});

test("mapElevenLabsError erkennt 429 als RATE_LIMITED", () => {
  const mapped = mapElevenLabsError(429, null);
  assert.equal(mapped.code, "RATE_LIMITED");
});

test("mapElevenLabsError fällt auf ELEVENLABS_ERROR mit lesbarer Nachricht zurück", () => {
  const withMessage = mapElevenLabsError(500, { detail: { message: "irgendwas kaputt" } });
  assert.equal(withMessage.code, "ELEVENLABS_ERROR");
  assert.equal(withMessage.message, "irgendwas kaputt");

  const withoutBody = mapElevenLabsError(500, null);
  assert.equal(withoutBody.code, "ELEVENLABS_ERROR");
  assert.match(withoutBody.message, /500/);
});
