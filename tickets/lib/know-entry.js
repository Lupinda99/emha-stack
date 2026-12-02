// Client für POST /api/internal/entries/from-ticket bei know ("Als Wissensartikel übernehmen" im
// Mehr-Menü einer gelösten/geschlossenen Ticketakte, Ausbau-Playbook Paket B "know-aus-ticket").
// Anders als lib/know-search.js (Vorschläge, degradiert bei jedem Fehler still) ist dies ein
// SCHREIBENDER, vom Nutzer ausgelöster Aufruf: server.js meldet einen Fehlschlag an den Client
// zurück statt ihn zu verschlucken, der Nutzer soll es erneut versuchen können. Gemeinsam mit
// know-search.js bleibt aber dieselbe Bauart (Zeitlimit per AbortController, kein Wurf nach außen,
// ein Ergebnisobjekt mit `ok`/`reason`).
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");
const DEFAULT_BASE_URL = "http://know:3000";
// Die KI-Strukturierung braucht spürbar länger als eine reine Suche (know ruft dafür Anthropic
// auf, siehe dort /api/structure) -- ein Zeitlimit wie bei know-search.js (4s) würde hier fast
// immer greifen, bevor das Modell fertig ist.
const DEFAULT_TIMEOUT_MS = 25000;

// Header-Werte dürfen kein UTF-8 enthalten -- know liest sie wie tickets selbst mit headerUtf8()
// zurück (Buffer.from(val, "latin1").toString("utf8")), der Absender muss also denselben Umweg in
// die andere Richtung gehen (identisches Muster: doku/server.js, customers/lib/console/fanout.js).
function utf8Header(value) {
  return Buffer.from(String(value == null ? "" : value), "utf8").toString("latin1");
}

async function createFromTicket(payload, { baseUrl = DEFAULT_BASE_URL, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, askedBy, actor } = {}) {
  if (!canCall("know")) return { ok: false, reason: "kein-secret" };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("know", `${root}/api/internal/entries/from-ticket`, {
      fetch: doFetch,
      iss: "tickets",
      method: "POST",
      headers: {
        "X-Asked-By": utf8Header(askedBy || "unbekannt").slice(0, 200),
        // know prüft seit 2026-12-02 das Schreibrecht des Endnutzers (know.schreiben) selbst.
        "X-Console-Actor": utf8Header(String((actor && actor.username) || "").slice(0, 150)),
        "X-Console-Groups": utf8Header(((actor && actor.groups) || []).join("|")),
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden" };
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, error: data && data.error };
    if (!data || !data.entry || data.entry.id == null) return { ok: false, reason: "kaputte-antwort" };
    return {
      ok: true,
      entry: { id: data.entry.id, title: typeof data.entry.title === "string" ? data.entry.title : "", url: typeof data.entry.url === "string" ? data.entry.url : "" },
    };
  } catch (err) {
    return { ok: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar" };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { createFromTicket, DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS, utf8Header };
