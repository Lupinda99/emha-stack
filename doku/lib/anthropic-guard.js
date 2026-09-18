// Ob der Assistent (/api/assistant/interpret) einen Anthropic-Key hat.
//
// new Anthropic({ apiKey: undefined }) wirft NICHT beim Start (anders als man vermuten könnte —
// @anthropic-ai/sdk 0.32.x prüft den Key erst beim ersten anthropic.messages.create(), dort dann
// mit einem rohen "Could not resolve authentication method..." ohne jeden Bezug zu emha.app). Ohne
// diese Prüfung landete das bei einer frischen Installation ohne ANTHROPIC_API_KEY (Installer-Runde,
// 2026-09-18: der Schlüssel bleibt in .env absichtlich leer) als generisches
// "Der Assistent konnte die Anfrage gerade nicht verarbeiten." (Status 500) beim Nutzer — nicht von
// einem echten Fehler zu unterscheiden. Eigenes Modul statt Inline-Check in server.js, damit sich
// die eine Zeile ohne DB-Pool und Port-Bindung testen lässt (gleiche Bauart wie in know).
const MESSAGE = "Funktion nicht konfiguriert (ANTHROPIC_API_KEY fehlt)";

function isConfigured(env = process.env) {
  return Boolean(env.ANTHROPIC_API_KEY);
}

// Für Express-Handler: schreibt bei fehlendem Key die 503-Antwort und meldet false, damit der
// Aufrufer mit "if (!requireConfigured(req, res)) return;" abbricht, ohne die Anthropic-API
// überhaupt erst anzufragen.
function requireConfigured(req, res, env = process.env) {
  if (isConfigured(env)) return true;
  res.status(503).json({ error: MESSAGE });
  return false;
}

module.exports = { isConfigured, requireConfigured, MESSAGE };
