// Passende Wissenseinträge aus know zum Titel eines Tickets. know beantwortet das über
// GET /api/internal/search?q=… mit demselben Header wie der Kundenstamm-Endpunkt.
//
// Solange know den Endpunkt noch nicht hat, kommt ein 404 zurück — dann ist { available: false }
// die Antwort und die Oberfläche blendet den Kasten aus. Ein Wissensvorschlag ist Beiwerk; er
// darf ein Ticketdetail niemals aufhalten oder mit einer Fehlermeldung zumüllen.
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");
const DEFAULT_BASE_URL = "http://know:3000";
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_HITS = 5;
const MAX_QUERY = 200;

// Eine Trefferzeile auf das beschränken, was die Oberfläche zeigt. Ohne Titel ist ein Treffer
// nicht darstellbar und fällt weg.
function cleanHit(raw) {
  if (!raw || !raw.title) return null;
  return {
    id: raw.id != null ? String(raw.id) : null,
    title: String(raw.title).slice(0, 300),
    url: typeof raw.url === "string" ? raw.url.slice(0, 500) : null,
  };
}

// Endnutzer für know (seit 2026-12-02 prüft know dessen Recht selbst): Benutzername und Gruppen wie
// bei den Console-Aufrufen des Kundenstamms, UTF-8-Bytes als Latin-1 (Gegenstück headerUtf8()).
function actorHeaders(actor) {
  const u8 = (v) => Buffer.from(String(v == null ? "" : v), "utf8").toString("latin1");
  const a = actor || {};
  return { "X-Console-Actor": u8(String(a.username || "").slice(0, 150)), "X-Console-Groups": u8((a.groups || []).join("|")) };
}

async function search(query, { baseUrl = DEFAULT_BASE_URL, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, limit = MAX_HITS, actor } = {}) {
  const q = String(query || "").trim().slice(0, MAX_QUERY);
  if (!canCall("know")) return { available: false, reason: "kein-secret", items: [] };
  if (!q) return { available: true, items: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("know", `${root}/api/internal/search?q=${encodeURIComponent(q)}`, {
      fetch: doFetch,
      iss: "tickets",
      headers: { ...actorHeaders(actor), accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 404) return { available: false, reason: "nicht-gefunden", items: [] };
    if (!res.ok) return { available: false, reason: `http-${res.status}`, items: [] };
    const data = await res.json().catch(() => null);
    const list = data && Array.isArray(data.items) ? data.items : [];
    const items = list
      .slice(0, Math.min(Number(limit) || MAX_HITS, MAX_HITS))
      .map(cleanHit)
      .filter(Boolean);
    return { available: true, items };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar", items: [] };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { search, DEFAULT_BASE_URL, MAX_HITS };
