// Kundenkreis eines Kontos, das im HINTERGRUND handelt: Besitzer eines Jobs, Anleger einer Alarm-
// oder Automatik-Regel, Techniker mit Fernsteuerungs-Recht im Aufräumlauf (Review W4 doku Nr. 1/2).
//
// Superuser sind in der Oberfläche unbeschränkt (isAdmin), settings liefert für sie aber KEIN „alle"
// (settings/lib/scopes.js Regel 4: das prüft die App). Ohne Anfrage gibt es kein isAdmin — deshalb
// kommt das Merkmal hier aus dem settings-Verzeichnis (GET /api/internal/users, `superuser`), nie aus
// einer Angabe des Kontos selbst (Name, Kopfzeile, Regel). Mit dem Merkmal rechnet forUser mit der
// Admin-Gruppe, also „alle" wie in der Oberfläche.
//
// Eine Sitzung (session()) gilt für EINEN Durchlauf: Verzeichnis höchstens einmal abrufen, Kreis je
// Konto höchstens einmal rechnen. Ergebnis von scopeOf(name, {uid}):
//   null    Kundenkreis aus (SCOPE_ENFORCE=off) oder kein Kundenkreis verdrahtet → nichts schneiden
//   Scope   der heutige Kreis (bei log offen, meldet aber, was on auslassen würde)
//   wirft   Kreis nicht ermittelbar (settings bei on nicht erreichbar) → Aufrufer lässt die Handlung aus
// known(name) sagt, ob das Konto im Verzeichnis steht (true/false), null = Verzeichnis unbekannt.
"use strict";
const stackScope = require("@emha/stack-core/stack-scope");

const ADMIN_GROUPS = ["admins"]; // = adminGroups-Vorgabe von createScope in server.js
const RULE_OUT_OF_SCOPE = "übersprungen (Kundenkreis): Kunde liegt außerhalb des Kreises des Regel-Anlegers.";
const RULE_SCOPE_UNKNOWN = "übersprungen (Kundenkreis): Kreis des Regel-Anlegers nicht ermittelbar (settings nicht erreichbar).";

function createOwnerScopes({ scopes, fetchUsers = () => require("./settings-users").fetchUsers(), mode = () => stackScope.scopeEnforce() } = {}) {
  function session({ directory } = {}) {
    let dirP = directory !== undefined ? Promise.resolve(directory) : null;
    const loadDir = () => dirP || (dirP = Promise.resolve().then(fetchUsers).catch(() => null));
    const cache = new Map();

    async function entry(name, uid) {
      const dir = await loadDir();
      if (!Array.isArray(dir)) return { dir: null, hit: null };
      const lower = String(name || "").toLowerCase();
      // created_by/owner ist currentUser(): die Mail, sonst der Benutzername — beides nachschlagen.
      const hit = (uid && dir.find((d) => d && d.uid && d.uid === uid))
        || dir.find((d) => d && String(d.username || "").toLowerCase() === lower)
        || (lower.includes("@") ? dir.find((d) => d && String(d.email || "").toLowerCase() === lower) : null)
        || null;
      return { dir, hit };
    }

    async function known(name) {
      if (!String(name || "").trim()) return false;
      const { dir, hit } = await entry(name);
      return dir ? Boolean(hit) : null;
    }

    function scopeOf(name, { uid } = {}) {
      const owner = String(name || "").trim();
      if (!scopes || mode() === "off" || !owner) return Promise.resolve(null);
      const key = `${owner.toLowerCase()}|${uid || ""}`;
      if (!cache.has(key)) {
        const p = (async () => {
          const { hit } = await entry(owner, uid);
          // Exakter Name aus dem Verzeichnis (settings vergleicht den Benutzernamen genau), Uid von dort
          // (ohne Uid gilt eine eigene Benutzerzeile als „beschränkt, leer").
          const exact = hit ? hit.username : owner;
          const theUid = (hit && hit.uid) || uid || undefined;
          return scopes.forUser(exact, hit && hit.superuser === true ? ADMIN_GROUPS : [], theUid);
        })();
        // Fehler nicht cachen über den Durchlauf hinaus — die Sitzung lebt ohnehin nur einen Lauf.
        cache.set(key, p);
      }
      return cache.get(key);
    }

    // Regel-Anleger (Alarm- und Automatik-Regeln, Review W4 doku Nr. 1): wirkt die Regel von
    // `createdBy` heute noch für diesen Kunden? → { ok: true } | { ok: false, reason }.
    //   off, ohne Kunde, Anleger leer / nicht (mehr) im Verzeichnis → ok (Firmenregel, wie bisher)
    //   Kunde im heutigen Kreis (Superuser, Unbeschränkte: immer) → ok; log: ok, has() meldet
    //   Kreis nicht ermittelbar (settings bei on aus) → nicht ok, nie „alle"
    async function allowsRule(createdBy, customerId) {
      if (!scopes || mode() === "off" || customerId == null) return { ok: true };
      const creator = String(createdBy || "").trim();
      if (!creator || (await known(creator)) === false) return { ok: true };
      let sc;
      try {
        sc = await scopeOf(creator);
      } catch {
        return mode() === "on" ? { ok: false, reason: RULE_SCOPE_UNKNOWN } : { ok: true };
      }
      return !sc || sc.has(customerId) ? { ok: true } : { ok: false, reason: RULE_OUT_OF_SCOPE };
    }

    return { scopeOf, known, allowsRule };
  }
  return { session };
}

module.exports = { createOwnerScopes, ADMIN_GROUPS, RULE_OUT_OF_SCOPE, RULE_SCOPE_UNKNOWN };
