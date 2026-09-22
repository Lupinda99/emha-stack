// Lesender Zugriff auf Authentik für settings-Kernaufgaben: Gruppen → Nutzer, Nutzer → E-Mail
// (für /api/internal/notify) und „ist Superuser?" (für die Admin-Prüfung). Nur GET-Aufrufe mit dem
// Token des Service-Accounts svc-settings (AUTHENTIK_SETTINGS_TOKEN, Rechte: Nutzer und Gruppen
// ansehen). Das Anlegen/Ändern von Nutzern liegt in lib/authentik/ (Benutzer & Rechte).
//
// Cache 5 Minuten je Nutzer und Gruppe. Ohne Token oder bei Fehlern liefert jede Funktion
// „unbekannt" (null/[]), wirft aber nie in den Aufrufer.
"use strict";

const CACHE_MS = 5 * 60 * 1000;

function createDirectory(options = {}) {
  const fetchImpl = options.fetch || ((...a) => globalThis.fetch(...a));
  const baseUrl = String(options.baseUrl || process.env.AUTHENTIK_API_URL || "http://authentik-server:9000").replace(/\/+$/, "");
  const token = () => (options.token !== undefined ? options.token : process.env.AUTHENTIK_SETTINGS_TOKEN || "");
  const now = options.now || (() => Date.now());
  const users = new Map();
  const groups = new Map();

  function available() {
    return !!token();
  }

  async function get(pathAndQuery) {
    const res = await fetchImpl(`${baseUrl}/api/v3${pathAndQuery}`, {
      headers: { authorization: `Bearer ${token()}`, accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Authentik ${res.status}`);
    return res.json();
  }

  function slim(u) {
    return {
      username: u.username,
      name: u.name || "",
      email: u.email || "",
      isActive: u.is_active !== false,
      isSuperuser: u.is_superuser === true,
    };
  }

  async function user(username) {
    if (!username || !available()) return null;
    const hit = users.get(username);
    if (hit && hit.at + CACHE_MS > now()) return hit.value;
    try {
      const data = await get(`/core/users/?username=${encodeURIComponent(username)}`);
      const found = (data.results || []).find((u) => u.username === username);
      const value = found ? slim(found) : null;
      users.set(username, { at: now(), value });
      return value;
    } catch (err) {
      console.error("settings: Authentik-Nutzerabfrage fehlgeschlagen:", err.message);
      return hit ? hit.value : null;
    }
  }

  // Mitglieder einer Gruppe (aktive und inaktive; gefiltert wird beim Versand).
  async function groupMembers(name) {
    if (!name || !available()) return [];
    const hit = groups.get(name);
    if (hit && hit.at + CACHE_MS > now()) return hit.value;
    try {
      const data = await get(`/core/groups/?name=${encodeURIComponent(name)}&include_users=true`);
      const g = (data.results || []).find((x) => x.name === name);
      const value = g && Array.isArray(g.users_obj) ? g.users_obj.map(slim) : [];
      // Bewusst NICHT in den Nutzer-Cache übernehmen: users_obj der Gruppenantwort kennt
      // is_superuser nicht, isSuperuser() läse sonst ein falsches „nein".
      groups.set(name, { at: now(), value });
      return value;
    } catch (err) {
      console.error("settings: Authentik-Gruppenabfrage fehlgeschlagen:", err.message);
      return hit ? hit.value : [];
    }
  }

  async function isSuperuser(username) {
    const u = await user(username);
    return !!(u && u.isSuperuser);
  }

  function clear() {
    users.clear();
    groups.clear();
  }

  return { available, user, groupMembers, isSuperuser, clear };
}

module.exports = { createDirectory, CACHE_MS };
