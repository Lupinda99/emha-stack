// Kundenkreis eines Kontos, das im HINTERGRUND handelt: Besitzer eines Jobs, Anleger einer Alarm-
// oder Automatik-Regel, Techniker mit Fernsteuerungs-Recht im Aufräumlauf (Review W4 doku Nr. 1/2).
//
// Superuser sind in der Oberfläche unbeschränkt (isAdmin), settings liefert für sie aber KEIN „alle"
// (settings/lib/scopes.js Regel 4: das prüft die App). Ohne Anfrage gibt es kein isAdmin — deshalb
// kommt das Merkmal hier aus dem settings-Verzeichnis (GET /api/internal/users, `superuser`), nie aus
// einer Angabe des Kontos selbst (Name, Kopfzeile, Regel). Mit dem Merkmal rechnet forUser mit der
// Admin-Gruppe, also „alle" wie in der Oberfläche.
//
// Verzeichnis (Nachzug 2, N1): prozessweit geteilt, höchstens DIRECTORY_TTL_MS alt. Scheitert ein
// Abruf, gilt die LETZTE GUTE Antwort weiter (Alter im Log) — ein Superuser bleibt so auch bei einem
// settings-Ausfall unbeschränkt, ein Entzug wirkt erst, wenn settings wieder antwortet. Nur wenn es nie
// eine gab, ist der Kreis „nicht ermittelbar“. Neuer Versuch frühestens nach DIRECTORY_TTL_MS.
// Eine Sitzung (session()) gilt für EINEN Durchlauf: Kreis je Konto höchstens einmal rechnen.
// Ergebnis von scopeOf(name, {uid}):
//   null    Kundenkreis aus (SCOPE_ENFORCE=off) oder kein Kundenkreis verdrahtet → nichts schneiden
//   Scope   der heutige Kreis (bei log offen, meldet aber, was on auslassen würde)
//   wirft   Kreis nicht ermittelbar (settings bei on nicht erreichbar) → Aufrufer lässt die Handlung aus
// known(name) sagt, ob das Konto im Verzeichnis steht (true/false), null = Verzeichnis unbekannt.
"use strict";
const stackScope = require("@emha/stack-core/stack-scope");

const ADMIN_GROUPS = ["admins"]; // = adminGroups-Vorgabe von createScope in server.js
const RULE_OUT_OF_SCOPE = "übersprungen (Kundenkreis): Kunde liegt außerhalb des Kreises des Regel-Anlegers.";
// Kein „übersprungen“: der Aufrufer versucht es im nächsten Takt erneut (Alarm) bzw. bucht den Lauf als
// fehlgeschlagen (Automatik, ein Ereignis wird nicht nachgeholt).
const RULE_SCOPE_UNKNOWN = "Kundenkreis: Kreis des Regel-Verantwortlichen nicht ermittelbar (settings nicht erreichbar).";
const DIRECTORY_TTL_MS = 60_000;

function createOwnerScopes({
  scopes, fetchUsers = () => require("./settings-users").fetchUsers(), mode = () => stackScope.scopeEnforce(),
  now = Date.now, log = console,
} = {}) {
  let good = null;       // { list, at } — letzte gute Antwort
  let triedAt = -Infinity;
  let inflight = null;
  function directory() {
    if (now() - triedAt < DIRECTORY_TTL_MS) return Promise.resolve(good ? good.list : null);
    if (!inflight) {
      inflight = (async () => {
        triedAt = now();
        let list = null;
        try { list = await fetchUsers(); } catch { list = null; }
        if (Array.isArray(list)) { good = { list, at: now() }; return list; }
        if (good) {
          log.warn(`Kundenkreis: settings-Verzeichnis nicht erreichbar, nutze die letzte gute Antwort (${Math.round((now() - good.at) / 1000)} s alt).`);
          return good.list;
        }
        log.warn("Kundenkreis: settings-Verzeichnis nicht erreichbar und noch nie geladen — Kreis der Verantwortlichen nicht ermittelbar.");
        return null;
      })().finally(() => { inflight = null; });
    }
    return inflight;
  }

  function session({ directory: given } = {}) {
    let dirP = given !== undefined ? Promise.resolve(given) : null;
    const loadDir = () => dirP || (dirP = directory());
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
    //   Kreis nicht ermittelbar (settings bei on aus, nie ein Verzeichnis) → { ok: false, retry: true }:
    //   nie „alle", aber auch nie endgültig (Nachzug 2, N1)
    async function allowsRule(rule, customerId) {
      if (!scopes || mode() === "off" || customerId == null) return { ok: true };
      const createdBy = rule && typeof rule === "object" ? rule.created_by : rule;
      const creator = String(createdBy || "").trim();
      if (!creator) return { ok: true };
      const isKnown = await known(creator);
      // Verzeichnis nie geladen: nicht ermittelbar — wiederholen statt endgültig überspringen.
      if (isKnown === null) return mode() === "on" ? { ok: false, retry: true, reason: RULE_SCOPE_UNKNOWN } : { ok: true };
      if (isKnown === false) return { ok: true };
      let sc;
      try {
        sc = await scopeOf(creator);
      } catch {
        return mode() === "on" ? { ok: false, retry: true, reason: RULE_SCOPE_UNKNOWN } : { ok: true };
      }
      return !sc || sc.has(customerId) ? { ok: true } : { ok: false, reason: RULE_OUT_OF_SCOPE };
    }

    return { scopeOf, known, allowsRule };
  }
  return { session };
}

module.exports = { createOwnerScopes, ADMIN_GROUPS, RULE_OUT_OF_SCOPE, RULE_SCOPE_UNKNOWN, DIRECTORY_TTL_MS };
