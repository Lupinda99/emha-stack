// Verzeichnis-Sicht für die settings-Kernaufgaben: Gruppen → Nutzer, Nutzer → E-Mail (für
// /api/internal/notify) und „ist Superuser?" (für die Admin-Prüfung).
//
// Kein zweiter Authentik-Client: dies ist nur ein Adapter über lib/authentik (Benutzer & Rechte,
// getDirectory()), der dessen Nutzerform auf die schmale Form von notify abbildet und Fehler
// schluckt. Cache 5 Minuten je Nutzer und Gruppe (B cacht isSuperuser selbst 60 s).
//
// Form eines Nutzers hier: { username, name, email, isActive, isSuperuser }.
// Ohne Token oder bei Fehlern liefert jede Funktion „unbekannt" (null / [] / false), wirft nie.
"use strict";

const CACHE_MS = 5 * 60 * 1000;

function createDirectory(options = {}) {
  const ak = () => options.ak || require("./authentik").getDirectory();
  const now = options.now || (() => Date.now());
  const users = new Map();
  const groups = new Map();

  function available() {
    try {
      return !!ak().configured();
    } catch {
      return false;
    }
  }

  async function user(username) {
    if (!username || !available()) return null;
    const hit = users.get(username);
    if (hit && hit.at + CACHE_MS > now()) return hit.value;
    try {
      const u = await ak().findByUsername(username);
      const value = u && !u.internal
        ? { username: u.username, name: u.name || "", email: u.email || "", isActive: u.active !== false, isSuperuser: !!u.superuser }
        : null;
      users.set(username, { at: now(), value });
      return value;
    } catch (err) {
      console.error("settings: Authentik-Nutzerabfrage fehlgeschlagen:", err.message);
      return hit ? hit.value : null;
    }
  }

  // Aktive Mitglieder einer Gruppe (lib/authentik filtert inaktive und interne Konten schon).
  async function groupMembers(name) {
    if (!name || !available()) return [];
    const hit = groups.get(name);
    if (hit && hit.at + CACHE_MS > now()) return hit.value;
    try {
      const list = await ak().usersInGroup(name);
      // uid: für die Uid-Bindung des Kundenkreises (Benachrichtigungsfilter, lib/scopes.js).
      const value = list.map((u) => ({ username: u.username, uid: u.uid || "", name: u.name || "", email: u.email || "", isActive: true, isSuperuser: false }));
      groups.set(name, { at: now(), value });
      return value;
    } catch (err) {
      console.error("settings: Authentik-Gruppenabfrage fehlgeschlagen:", err.message);
      return hit ? hit.value : [];
    }
  }

  async function isSuperuser(username) {
    if (!username || !available()) return false;
    try {
      return !!(await ak().isSuperuser(username));
    } catch {
      return false;
    }
  }

  function clear() {
    users.clear();
    groups.clear();
  }

  return { available, user, groupMembers, isSuperuser, clear };
}

module.exports = { createDirectory, CACHE_MS };
