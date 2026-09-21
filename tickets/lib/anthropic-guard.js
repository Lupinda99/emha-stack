// Ob der Assistent (/api/assistant/interpret) einen Anthropic-Schlüssel hat. Gleiche Bauart wie
// doku/lib/anthropic-guard.js und know: `new Anthropic({ apiKey: undefined })` wirft nicht beim
// Start, sondern erst beim ersten Aufruf — und dann mit einer Meldung, die niemandem sagt, was zu
// tun ist. Bei einer frischen Installation bleibt ANTHROPIC_API_KEY in .env absichtlich leer;
// ohne diese Prüfung käme dort statt „nicht konfiguriert" ein 500 an.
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
