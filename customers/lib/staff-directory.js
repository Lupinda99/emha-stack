// Wer als „Zuständig" eines Kunden in Frage kommt: die aktiven Benutzer aus Authentik, gelesen über
// settings GET /api/internal/users mit dem Kundenstamm-Geheimnis (SETTINGS_PERMS_SECRET =
// CUSTOMERS_INTERNAL_SECRET). settings gibt auf diesem Weg nur Kennung und Namen aktiver Konten
// heraus — keine Mail, keine UID.
//
// Vorher kannte die Auswahl nur den Angemeldeten und die schon vergebenen Zuständigen; auf einem
// frischen System stand dort deshalb nur ein einziger Name (Nutzermeldung 2026-09-29).
//
// Nie werfen: ist settings nicht erreichbar oder Authentik nicht eingerichtet, kommt `null`
// (die Oberfläche fällt dann auf die bekannten Namen zurück). Ergebnis 5 Minuten im Speicher.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 4000;

function createStaffDirectory({
  url = process.env.SETTINGS_URL || "http://settings:3000",
  secret = process.env.SETTINGS_PERMS_SECRET || "",
  fetchImpl = fetch,
  cacheMs = CACHE_MS,
  now = Date.now,
} = {}) {
  let cache = null;
  async function list() {
    if (!secret) return null;
    if (cache && now() - cache.at < cacheMs) return cache.users;
    try {
      const res = await serviceFetch("settings", `${String(url).replace(/\/+$/, "")}/api/internal/users`, {
        fetch: fetchImpl,
        legacySecret: secret,
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return cache ? cache.users : null;
      const data = await res.json();
      if (!data || !Array.isArray(data.users)) return cache ? cache.users : null;
      const users = data.users
        .filter((u) => u && typeof u.username === "string" && u.username && u.active !== false)
        .map((u) => ({ username: u.username, name: typeof u.name === "string" ? u.name : "" }));
      cache = { at: now(), users };
      return users;
    } catch {
      return cache ? cache.users : null;
    }
  }
  return { list };
}

// Eine Liste für die Auswahl: Authentik-Benutzer, dazu schon vergebene Zuständige und der
// Angemeldete (falls sie im Verzeichnis fehlen, z. B. ausgeschieden oder settings nicht erreichbar).
// Sortiert nach Anzeigename, ohne Doppelte.
function mergeStaff(directoryUsers, owners, me) {
  const byName = new Map();
  for (const u of directoryUsers || []) byName.set(u.username, { username: u.username, name: u.name || "", inDirectory: true });
  for (const o of owners || []) if (o && !byName.has(o)) byName.set(o, { username: o, name: "", inDirectory: false });
  // Der Angemeldete kommt über Authentik herein — er fehlt nur, weil settings interne Konten wie
  // akadmin ausblendet; „ohne aktiven Zugang" wäre bei ihm falsch.
  if (me && me.username && !byName.has(me.username)) byName.set(me.username, { username: me.username, name: me.name || "", inDirectory: true });
  return [...byName.values()].sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username, "de", { sensitivity: "base" }));
}

module.exports = { createStaffDirectory, mergeStaff };
