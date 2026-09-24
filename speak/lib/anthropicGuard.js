// Ob die Übersetzung für zweisprachige Ansagen-Sets einen Anthropic-Key hat. Kopie von
// know/lib/anthropicGuard.js (jede App ist ein eigenes Image, darum keine Importe über
// App-Grenzen) — gleicher Grund wie dort: new Anthropic({ apiKey: undefined }) wirft NICHT beim
// Start, sondern erst beim ersten anthropic.messages.create() mit einem rohen, nutzlosen Fehler.
// Ohne diese Prüfung landete das bei einer frischen Installation ohne ANTHROPIC_API_KEY als
// generisches "Übersetzung fehlgeschlagen" (Status 500) — nicht von einem echten Fehler zu
// unterscheiden. Ohne Key bleibt die Option "Automatisch übersetzen" in der Oberfläche einfach
// aus, der zweite Text wird dann von Hand eingegeben (siehe docs/module/speak.md).
const MESSAGE = "Funktion nicht konfiguriert (ANTHROPIC_API_KEY fehlt)";

function isConfigured(env = process.env) {
  return Boolean(env.ANTHROPIC_API_KEY);
}

function requireConfigured(req, res, env = process.env) {
  if (isConfigured(env)) return true;
  res.status(503).json({ error: MESSAGE });
  return false;
}

module.exports = { isConfigured, requireConfigured, MESSAGE };
