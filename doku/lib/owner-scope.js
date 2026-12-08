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
const RULE_OUT_OF_SCOPE = "übersprungen (Kundenkreis): Kunde liegt außerhalb des Kreises des Regel-Verantwortlichen.";
const RULE_OWNER_GONE = "übersprungen (Kundenkreis): Verantwortlicher der Regel ist nicht mehr im Verzeichnis — Regel übergeben oder löschen.";
const RULE_OWNER_AMBIGUOUS = "übersprungen (Kundenkreis): Verantwortlicher der Regel ist nicht eindeutig (mehrere Konten mit dieser Mail) — Regel neu speichern.";
// Authentik-Uid, wie sie Caddy/Authentik in X-Authentik-Uid durchreicht (gleiche Form wie lib/rmm-api.js).
const UID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

// Eintrag im Verzeichnis: zuerst über die Uid (strictUid: NUR darüber), dann Benutzername, dann Mail
// (created_by/responsible_by ist currentUser(): die Mail, sonst der Benutzername). Mehrere Treffer
// (Authentik erzwingt keine eindeutige Mail) → ambiguous, nie „irgendeiner".
function lookup(dir, name, uid, { strictUid = false } = {}) {
  if (uid) {
    const byUid = dir.find((d) => d && d.uid && d.uid === uid);
    if (byUid || strictUid) return { hit: byUid || null, ambiguous: false };
  }
  const lower = String(name || "").trim().toLowerCase();
  if (!lower) return { hit: null, ambiguous: false };
  for (const field of lower.includes("@") ? ["username", "email"] : ["username"]) {
    const all = dir.filter((d) => d && String(d[field] || "").toLowerCase() === lower);
    if (all.length === 1) return { hit: all[0], ambiguous: false };
    if (all.length > 1) return { hit: null, ambiguous: true };
  }
  return { hit: null, ambiguous: false };
}

// Verantwortlicher einer Regel aus der Anfrage (Nachzug 2, N2/N3): Name wie created_by, Uid nur in
// gültiger Form (sonst null — dann Nachschlagen über den Namen).
function responsibleOf(req, currentUser) {
  const get = (h) => (req && typeof req.get === "function" ? req.get(h) : req && typeof req.header === "function" ? req.header(h) : "") || "";
  const uid = String(get("X-Authentik-Uid")).trim();
  return { name: currentUser(req), uid: UID_RE.test(uid) ? uid : null };
}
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
      if (!Array.isArray(dir)) return { dir: null, hit: null, ambiguous: false };
      return { dir, ...lookup(dir, name, uid) };
    }

    async function known(name) {
      if (!String(name || "").trim()) return false;
      const { dir, hit } = await entry(name);
      return dir ? Boolean(hit) : null;
    }

    // Kreis eines Verzeichnis-Eintrags: exakter Name (settings vergleicht genau), Uid von dort, Admin-
    // Gruppe nur mit dem Merkmal aus dem Verzeichnis. Je Sitzung je Konto höchstens einmal gerechnet.
    function scopeOfEntry(hit, fallbackName, uid) {
      const exact = hit ? hit.username : fallbackName;
      const theUid = (hit && hit.uid) || uid || undefined;
      const key = `${String(exact).toLowerCase()}|${theUid || ""}|${hit && hit.superuser === true ? "su" : ""}`;
      if (!cache.has(key)) cache.set(key, scopes.forUser(exact, hit && hit.superuser === true ? ADMIN_GROUPS : [], theUid));
      return cache.get(key);
    }

    // Job-Besitzer, Mesh-Konten: wie bisher Uid, dann Name/Mail; eine mehrdeutige Mail trifft niemanden
    // (Kreis dann für den rohen Namen, nie Superuser).
    async function scopeOf(name, { uid } = {}) {
      const owner = String(name || "").trim();
      if (!scopes || mode() === "off" || !owner) return null;
      const { hit } = await entry(owner, uid);
      return scopeOfEntry(hit, owner, uid);
    }

    // Wirkt eine Alarm- oder Automatik-Regel heute noch für diesen Kunden? Geprüft wird ihr
    // VERANTWORTLICHER (wer sie zuletzt angelegt/geändert/geschaltet hat, Nachzug 2 N2/N3), Altregeln
    // ohne Verantwortlichen über created_by. → { ok: true } | { ok: false, reason } | { ok: false, retry: true, reason }
    //   off, ohne Kunde, Altregel mit leerem oder unbekanntem Anleger → ok (Firmenregel, wie bisher)
    //   Verantwortlicher mit Uid: nur über die Uid; nicht (mehr) im Verzeichnis → on: übersprungen, log: Warnung
    //   mehrdeutige Mail (Verantwortlicher oder Altregel) → wie „nicht im Verzeichnis" (strenger), nie Superuser
    //   Kunde im heutigen Kreis (Superuser, Unbeschränkte: immer) → ok; log: ok, has() meldet
    //   Kreis nicht ermittelbar (settings bei on aus, nie ein Verzeichnis) → retry: nie „alle", nie endgültig (N1)
    async function allowsRule(rule, customerId) {
      if (!scopes || mode() === "off" || customerId == null) return { ok: true };
      const r = rule && typeof rule === "object" ? rule : { created_by: rule };
      const respName = String(r.responsible_by || "").trim();
      const respUid = String(r.responsible_uid || "").trim();
      const responsible = Boolean(respName || respUid);
      const name = responsible ? respName : String(r.created_by || "").trim();
      if (!name && !respUid) return { ok: true };
      const notKnowable = () => (mode() === "on" ? { ok: false, retry: true, reason: RULE_SCOPE_UNKNOWN } : { ok: true });
      const dir = await loadDir();
      if (!Array.isArray(dir)) return notKnowable();
      const found = lookup(dir, name, respUid || null, { strictUid: Boolean(respUid) });
      if (!found.hit) {
        if (!responsible && !found.ambiguous) return { ok: true };
        const reason = found.ambiguous ? RULE_OWNER_AMBIGUOUS : RULE_OWNER_GONE;
        if (mode() === "on") return { ok: false, reason };
        log.warn(`Kundenkreis (log, on würde überspringen): Regel ${r.id != null ? r.id : "?"} — ${reason}`);
        return { ok: true };
      }
      let sc;
      try {
        sc = await scopeOfEntry(found.hit, name, respUid || undefined);
      } catch {
        return notKnowable();
      }
      return !sc || sc.has(customerId) ? { ok: true } : { ok: false, reason: RULE_OUT_OF_SCOPE };
    }

    // Gehört ein Eintrag eines Bereitschaftsplans (Name, Mail) zu einem Konto mit beschränktem Kundenkreis?
    // Bereitschaft gilt für alle Kunden, ein beschränktes Konto gehört nicht in einen Plan (Auftrag A3).
    // → { state: 'ok' | 'restricted' | 'unknown', accounts: [Anmeldenamen], uncertain: [Anmeldenamen] }
    //   Nur EINDEUTIG zugeordnet zählt (Anmeldename oder exakt gleiche Mail, genau ein Konto): ein Treffer allein über
    //   den Anzeigenamen oder über eine Mail, die mehrere Konten tragen, schaltet niemanden ab (Review Nr. 4: der
    //   Anzeigename ist frei wählbar, sonst ließe sich ein Diensthabender durch Namensgleichheit stilllegen). Solche
    //   Treffer auf beschränkte Konten stehen in uncertain (Hinweis „Zuordnung unsicher“).
    //   off, log: immer ok (log meldet nur); on ohne Verzeichnis oder bei Fehler der Rechteauskunft: unknown —
    //   nur für Einträge mit Name oder Mail (eine reine Rufnummer lässt sich nie zuordnen, also nie unknown)
    async function restrictionOf(contact) {
      const ok = (uncertain = []) => ({ state: "ok", accounts: [], uncertain });
      if (!scopes || mode() === "off") return ok();
      const c = contact || {};
      if (!String(c.name || "").trim() && !String(c.email || "").trim()) return ok();
      const dir = await loadDir();
      if (!Array.isArray(dir)) return mode() === "on" ? { state: "unknown", accounts: [], uncertain: [] } : ok();
      const m = matchContact(dir, c);
      const isRestricted = async (hit) => {
        const sc = await scopeOfEntry(hit, hit.username, undefined);
        return Boolean(sc && sc.all === false);
      };
      const uncertain = [];
      try {
        for (const hit of [...m.ambiguous, ...m.weak]) if (await isRestricted(hit)) uncertain.push(hit.username);
        if (m.account) {
          if (await isRestricted(m.account)) return { state: "restricted", accounts: [m.account.username], uncertain };
          const sc = await scopeOfEntry(m.account, m.account.username, undefined);
          if (sc && sc.strict && !sc.strict.all) log.warn(`Kundenkreis (log, on würde ablehnen): Bereitschaftseintrag gehört zum beschränkten Konto ${m.account.username}.`);
        }
      } catch {
        return mode() === "on" ? { state: "unknown", accounts: [], uncertain: [] } : ok();
      }
      return ok(uncertain);
    }

    // Alle beschränkten Konten des Verzeichnisses (für den Plan-Editor): nur Name, Anmeldename, Mail.
    // null = nicht ermittelbar (on ohne Verzeichnis).
    async function restrictedAccounts() {
      if (!scopes || mode() === "off") return [];
      const dir = await loadDir();
      if (!Array.isArray(dir)) return mode() === "on" ? null : [];
      const out = [];
      for (const hit of dir) {
        try {
          const sc = await scopeOfEntry(hit, hit.username, undefined);
          if (sc && sc.all === false) out.push({ username: hit.username, name: hit.name || "", email: hit.email || "" });
        } catch {
          return mode() === "on" ? null : [];
        }
      }
      return out;
    }

    // Verwaiste Regel: Verantwortlicher gesetzt, Konto nicht (mehr) im Verzeichnis. Nur bei on (dort überspringt
    // der Takt die Regel wirklich). → 'none' (kein Verantwortlicher, Firmenregel, oder Konto vorhanden, oder nicht on)
    // | 'unknown' (on, aber kein Verzeichnis: keine Aussage) | 'gone' | 'ambiguous'
    async function orphanState(rule) {
      if (!scopes || mode() !== "on" || !rule) return "none";
      const name = String(rule.responsible_by || "").trim();
      const uid = String(rule.responsible_uid || "").trim();
      if (!name && !uid) return "none";
      const dir = await loadDir();
      if (!Array.isArray(dir)) return "unknown";
      const found = lookup(dir, name, uid || null, { strictUid: Boolean(uid) });
      if (found.hit) return "none";
      return found.ambiguous ? "ambiguous" : "gone";
    }
    // Für Listen: nur eine sichere Aussage ('gone' | 'ambiguous'), sonst null.
    async function orphanOf(rule) {
      const st = await orphanState(rule);
      return st === "gone" || st === "ambiguous" ? st : null;
    }

    // Ein Konto aus dem Verzeichnis (Übergabeziel): Name/Mail/Uid → Eintrag, null = unbekannt, undefined = kein Verzeichnis.
    async function account(name, uid) {
      const { dir, hit, ambiguous } = await entry(name, uid);
      if (!dir) return undefined;
      return hit ? { ...hit } : { ambiguous };
    }

    return { mode: () => mode(), scopeOf, known, allowsRule, restrictionOf, restrictedAccounts, orphanState, orphanOf, account };
  }
  return { session };
}

// Verzeichnis-Einträge zu den Kontaktangaben eines Plan-Eintrags (Name, Mail). Eindeutig ist nur die Kennung:
// Anmeldename (als Name oder Mail-Feld) oder exakt gleiche Mailadresse — und nur, wenn genau EIN Konto passt.
//   account    das eindeutig zugeordnete Konto, sonst null
//   ambiguous  mehrere Konten passen über Kennung/Mail (keines davon gilt)
//   weak       Konten, die nur über den Anzeigenamen passen (frei wählbar, nie ausreichend)
function matchContact(dir, { name, email } = {}) {
  const lc = (v) => String(v || "").trim().toLowerCase();
  const tokens = [...new Set([email, name].map(lc).filter(Boolean))];
  const none = { account: null, ambiguous: [], weak: [] };
  if (!tokens.length) return none;
  const strong = dir.filter((d) => d && ((d.username && tokens.includes(lc(d.username))) || (d.email && tokens.includes(lc(d.email)))));
  const weak = dir.filter((d) => d && d.name && tokens.includes(lc(d.name)) && !strong.includes(d));
  if (strong.length === 1) return { account: strong[0], ambiguous: [], weak };
  return { account: null, ambiguous: strong, weak };
}
// Alte Form (alle passenden Konten), nur für Aufrufer, die ausdrücklich alle Treffer brauchen.
function matchAccounts(dir, contact) {
  const m = matchContact(dir, contact);
  return [...(m.account ? [m.account] : []), ...m.ambiguous, ...m.weak];
}

// Eine Instanz je scopes-Objekt (Verzeichnis-Cache für alle Aufrufer gemeinsam).
const sharedInstances = new WeakMap();
function shared(scopes) {
  if (!scopes) return null;
  if (!sharedInstances.has(scopes)) sharedInstances.set(scopes, createOwnerScopes({ scopes }));
  return sharedInstances.get(scopes);
}

module.exports = { createOwnerScopes, shared, matchAccounts, matchContact, responsibleOf, lookup, ADMIN_GROUPS, RULE_OUT_OF_SCOPE, RULE_OWNER_GONE, RULE_OWNER_AMBIGUOUS, RULE_SCOPE_UNKNOWN, DIRECTORY_TTL_MS };
