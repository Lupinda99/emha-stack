// Client für profile („Mein Konto", Re-Audit S4): Telefon/Mobil eines Technikers für die
// Platzhalter der Mail-Signatur und laufende Abwesenheiten (Hinweis beim Zuweisen).
//
// Wie lib/shares-client.js: CUSTOMERS_INTERNAL_SECRET (kein neues Geheimnis), kurze Zeitgrenze,
// nie werfen — ist profile nicht erreichbar, bleiben die Platzhalter leer bzw. es gibt keinen
// Abwesenheitshinweis. profile liefert Nummern nur, wenn der Techniker sie für die Signatur
// freigegeben hat. Kleiner Cache (60 s), damit eine Antwortserie nicht jedes Mal fragt.
"use strict";
const { serviceFetch } = require("./service-auth");
const DEFAULT_BASE_URL = "http://profile:3000";
const DEFAULT_TIMEOUT_MS = 1500;
const CACHE_MS = 60 * 1000;

const PHONE_MAX = 40;

function createProfileClient(overrides = {}) {
  const baseUrl = String(overrides.baseUrl || process.env.PROFILE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const secret = overrides.secret ?? (process.env.CUSTOMERS_INTERNAL_SECRET || "");
  const timeoutMs = overrides.timeoutMs || DEFAULT_TIMEOUT_MS;
  const doFetch = overrides.fetchImpl || ((...args) => globalThis.fetch(...args));
  const now = overrides.now || (() => Date.now());
  const cache = new Map();

  async function getJson(path) {
    if (!secret) return null;
    const hit = cache.get(path);
    if (hit && now() - hit.at < CACHE_MS) return hit.data;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await serviceFetch("profile", `${baseUrl}${path}`, {
        fetch: doFetch,
        iss: "tickets",
        legacySecret: secret,
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json();
      cache.set(path, { at: now(), data });
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

  // { telefon, mobil } — leer, wenn nicht freigegeben oder nicht erreichbar.
  async function phones(username) {
    if (!username) return { telefon: "", mobil: "" };
    const data = await getJson(`/api/internal/profiles/${encodeURIComponent(username)}`);
    if (!data) return { telefon: "", mobil: "" };
    return { telefon: str(data.telefon, PHONE_MAX), mobil: str(data.mobil, PHONE_MAX) };
  }

  // Map username → { von, bis, vertreter, vertreterName }; leer, wenn nicht erreichbar.
  async function absences() {
    const data = await getJson("/api/internal/absences");
    const map = new Map();
    for (const a of (data && Array.isArray(data.absences) ? data.absences : [])) {
      if (!a || typeof a.username !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.von)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.bis))) continue;
      map.set(a.username, { von: a.von, bis: a.bis, vertreter: str(a.vertreter, 150) || null, vertreterName: str(a.vertreterName, 200) || null });
    }
    return map;
  }

  return { phones, absences };
}

// Platzhalter der Signatur ({{techniker.name}}, {{techniker.email}}, {{techniker.telefon}},
// {{techniker.mobil}}). Eine Zeile, in der ALLE Platzhalter leer blieben, fällt weg — sonst stünde
// z. B. „Mobil: " ohne Nummer in der Mail. Ohne Platzhalter bleibt die Signatur unverändert.
const PLACEHOLDER_RE = /\{\{\s*techniker\.(name|email|telefon|mobil)\s*\}\}/g;
function renderSignature(template, tech = {}) {
  const text = String(template || "");
  if (!/\{\{\s*techniker\./.test(text)) return text;
  return text
    .split("\n")
    .map((line) => {
      const keys = [...line.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
      if (!keys.length) return line;
      if (keys.every((k) => !String(tech[k] || "").trim())) return null;
      return line.replace(PLACEHOLDER_RE, (_, k) => String(tech[k] || "").trim());
    })
    .filter((line) => line !== null)
    .join("\n");
}

module.exports = { createProfileClient, renderSignature };
