// Kundenkreis je Benutzer oder Rolle (Spec „Rechte je Kunde", Abschnitt 2.1, Paket P0b).
//
// Tabellen (settings/migrations/202612071200_kundenkreis.sql):
//   scope_subjects  (subject_type 'user'|'role', subject, mode 'alle'|'beschraenkt', subject_uid, …)
//   scope_targets   (subject_type, subject, target_type 'customer'|'group'|'location', customer_id, target_ref, …)
// Benutzer: subject = exakter Authentik-Benutzername (wie user_roles, Vergleich BINARY).
// Rolle:    subject = roles.id als Text (Umbenennen ändert nichts; ids werden nie wieder vergeben).
//
// Regeln für den WIRKSAMEN Kundenkreis eines Benutzers:
//   1. Keine Zeile = „alle".
//   2. „beschraenkt" mit leerer Zielliste = sieht keinen Kunden.
//   3. Eigene Zeile des Benutzers → nur sie. Sonst Vereinigung seiner Rollen; eine Rolle ohne Zeile
//      zählt als „alle". Ohne Rolle gilt die Standard-Rolle.
//   4. Superuser sehen immer alles — das prüfen die Apps selbst vor der Abfrage (wie bei den Rechten);
//      die Oberfläche zeigt es an.
//   5. „Gruppe" heißt hier Rolle aus settings, nicht Authentik-Gruppe.
//   6. Kundengruppen werden beim Auflösen expandiert (Spiegel aus dem Kundenstamm, unten).
// Dazu Entscheidung 5: an der Benutzerzeile steht die Authentik-Uid beim Speichern. Meldet der
// Aufrufer eine andere Uid (neues Konto mit altem Namen), gilt „beschränkt, leer". Meldet er KEINE
// Uid, gilt eine Zeile mit gespeicherter Uid ebenfalls als „beschränkt, leer" (Review N2) — die
// Apps müssen die Uid mitschicken (stack-perms tut es aus X-Authentik-Uid).
// Umbenennung (Review M1): gefunden wird eine Benutzerzeile ZUERST über die Uid. Liegt sie unter
// einem anderen Namen, gilt diese Zeile (Quelle „umbenannt", die Oberfläche zeigt es an) — eine
// Umbenennung in Authentik hebt den Kreis nicht auf. ROLLEN hängen weiter am Namen: ein
// umbenanntes Konto ohne eigene Zeile verliert seine Rollen und fällt auf die Standard-Rolle
// zurück (Rechte UND Kreis), bis ein Admin die Rollen unter dem neuen Namen vergibt.
//
// Antwortform (Vertrag mit packages/stack-core, fest):
//   scope: { mode: "alle"|"beschraenkt", customers: ["<central_id>", …], locations: { "<central_id>": ["<standort>", …] } }
//
// Spiegel der Kundengruppen: GET /api/internal/customers?since=0 über lib/customers.js (serviceFetch).
// Frisch 60 s; nach einem Fehlschlag frühestens nach 15 s neu versucht. Fällt der Kundenstamm aus,
// gilt die letzte bekannte Zuordnung (auch über einen Neustart, gespeichert in kv) — höchstens 24 h
// (MIRROR_MAX_AGE_MS, Review N1); ist sie älter oder gab es nie eine, expandiert eine Gruppe zu
// NICHTS — nie zu „alle" — mit Warnung im Log und in der Oberfläche.
// Die Rechte-Auskunft wartet NIE auf den Kundenstamm (Review M4): sie rechnet mit dem letzten
// Spiegel und stößt die Auffrischung im Hintergrund an. Ein Entzug über eine Kundengruppe wirkt
// deshalb nach bis zu 60 s (Spiegel) + 60 s (Cache der App) = 120 s.
"use strict";

const R = require("./roles");
const { kvGet, kvSet } = require("./db");

const MODES = ["alle", "beschraenkt"];
const USER_MODES = ["rollen", ...MODES]; // „rollen" = keine eigene Zeile, es gelten die Rollen
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_CUSTOMERS = 1000;
const MAX_GROUPS = 200;
const MIRROR_KEY = "scope.customer-mirror";
const TTL_MS = 60 * 1000;
const RETRY_MS = 15 * 1000;
const MIRROR_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// --- Validierung (eigener, ablehnender Schritt vor dem Speichern, Bauregel 16) -----------------------
function idList(input, field, max, errors) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    errors[field] = "Liste erwartet.";
    return [];
  }
  const ids = [...new Set(input.map((x) => String(x == null ? "" : x).trim()))];
  const bad = ids.filter((id) => !ID_RE.test(id));
  if (bad.length) errors[field] = `Ungültige Kennung: ${bad.slice(0, 3).join(", ")}`;
  else if (ids.length > max) errors[field] = `Höchstens ${max} Einträge.`;
  return ids;
}

// subjectType "user" erlaubt zusätzlich mode "rollen" (eigene Zeile entfernen).
function validateScope(body, { subjectType }) {
  const b = body && typeof body === "object" ? body : {};
  const errors = {};
  const allowed = subjectType === "user" ? USER_MODES : MODES;
  const mode = String(b.mode || "");
  if (!allowed.includes(mode)) errors.mode = `Modus muss ${allowed.map((m) => `„${m}“`).join(", ")} sein.`;
  // Standorte nimmt erst Welle 3 an (Entscheidung 2); bis dahin nicht still verwerfen.
  if (b.locations !== undefined && !(Array.isArray(b.locations) && b.locations.length === 0)) {
    errors.locations = "Standorte lassen sich noch nicht zuweisen.";
  }
  const customers = idList(b.customers, "customers", MAX_CUSTOMERS, errors);
  const groups = idList(b.groups, "groups", MAX_GROUPS, errors);
  if (Object.keys(errors).length) return { errors };
  const restricted = mode === "beschraenkt";
  return { value: { mode, customers: restricted ? customers : [], groups: restricted ? groups : [] } };
}

// --- Speicher ----------------------------------------------------------------------------------------
function subjectKey(type, subject) {
  return [type, String(subject)];
}

function getSubject(db, type, subject) {
  const [t, s] = subjectKey(type, subject);
  const row = db.prepare("SELECT * FROM scope_subjects WHERE subject_type = ? AND subject = ? COLLATE BINARY").get(t, s);
  if (!row) return null;
  const targets = db
    .prepare("SELECT target_type, customer_id, target_ref FROM scope_targets WHERE subject_type = ? AND subject = ? COLLATE BINARY ORDER BY rowid")
    .all(t, s);
  return {
    mode: row.mode,
    uid: row.subject_uid || null,
    customers: targets.filter((x) => x.target_type === "customer").map((x) => x.customer_id),
    groups: targets.filter((x) => x.target_type === "group").map((x) => x.target_ref),
    locations: targets.filter((x) => x.target_type === "location").map((x) => ({ customerId: x.customer_id, ref: x.target_ref })),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by || null,
  };
}

function listSubjects(db) {
  const out = { users: {}, roles: {} };
  for (const r of db.prepare("SELECT subject_type, subject FROM scope_subjects").all()) {
    const s = getSubject(db, r.subject_type, r.subject);
    if (r.subject_type === "user") out.users[r.subject] = s;
    else out.roles[r.subject] = s;
  }
  return out;
}

function deleteSubject(db, type, subject) {
  const [t, s] = subjectKey(type, subject);
  return db.prepare("DELETE FROM scope_subjects WHERE subject_type = ? AND subject = ? COLLATE BINARY").run(t, s).changes > 0;
}

// value aus validateScope(). Benutzer „rollen" und Rolle „alle" entfernen die Zeile (Regel 1); ein
// Benutzer „alle" bleibt als Zeile stehen, weil sie seine Rollen übersteuert (Regel 3).
// Liefert getSubject() danach (null = keine Zeile).
function saveSubject(db, type, subject, value, { actor = null, uid = null, now = Date.now() } = {}) {
  const [t, s] = subjectKey(type, subject);
  const drop = value.mode === "rollen" || (t === "role" && value.mode === "alle");
  db.transaction(() => {
    if (drop) {
      deleteSubject(db, t, s);
      return;
    }
    db.prepare(
      "INSERT INTO scope_subjects (subject_type, subject, mode, subject_uid, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (subject_type, subject) DO UPDATE SET mode = excluded.mode, subject_uid = excluded.subject_uid, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
    ).run(t, s, value.mode, t === "user" ? uid || null : null, now, actor);
    db.prepare("DELETE FROM scope_targets WHERE subject_type = ? AND subject = ? COLLATE BINARY").run(t, s);
    const ins = db.prepare(
      "INSERT INTO scope_targets (subject_type, subject, target_type, customer_id, target_ref, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    for (const id of value.customers) ins.run(t, s, "customer", id, null, now, actor);
    for (const id of value.groups) ins.run(t, s, "group", null, id, now, actor);
  })();
  return getSubject(db, t, s);
}

// --- Spiegel der Kundengruppen ---------------------------------------------------------------------
// snapshot: { at, error, groups: Map<gid, string[]>, catalog: [{id,name,color}], customers: [{id,name,number,active}] }
function mirrorFromResponse(data, at) {
  const groups = new Map();
  const customers = [];
  for (const c of (data && data.customers) || []) {
    if (!c || typeof c.id !== "string" || !c.id) continue;
    // Zusammengeführte und endgültig gelöschte Kunden gibt es in keiner App mehr. Kunden im
    // Papierkorb bleiben Mitglied: kommen sie zurück, sind sie ohne Zutun wieder sichtbar.
    if (c.mergedInto || c.purgedAt) continue;
    customers.push({ id: c.id, name: String(c.name || ""), number: String(c.number || ""), active: !c.deletedAt });
    for (const g of Array.isArray(c.groups) ? c.groups : []) {
      if (!g || typeof g.id !== "string") continue;
      if (!groups.has(g.id)) groups.set(g.id, []);
      groups.get(g.id).push(c.id);
    }
  }
  const catalog = ((data && data.groups) || [])
    .filter((g) => g && typeof g.id === "string" && g.id)
    .map((g) => ({ id: g.id, name: String(g.name || g.id), color: g.color || "grau" }));
  return { at, error: null, groups, catalog, customers };
}

function serializeMirror(m) {
  return { at: m.at, groups: Object.fromEntries(m.groups), catalog: m.catalog, customers: m.customers };
}

function deserializeMirror(raw) {
  if (!raw || typeof raw !== "object" || !raw.at) return null;
  const groups = new Map();
  for (const [gid, ids] of Object.entries(raw.groups || {})) if (Array.isArray(ids)) groups.set(gid, ids.map(String));
  return { at: Number(raw.at), error: null, groups, catalog: Array.isArray(raw.catalog) ? raw.catalog : [], customers: Array.isArray(raw.customers) ? raw.customers : [] };
}

function createMirror({ db, client, now = () => Date.now(), ttlMs = TTL_MS, retryMs = RETRY_MS, log = console } = {}) {
  let snap = deserializeMirror(kvGet(db, MIRROR_KEY, null));
  let lastError = null;
  let lastFailAt = 0;
  let inflight = null;

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const r = client ? await client.list() : { status: 503, data: { error: "Kundenstamm nicht angebunden." } };
        if (!r || r.status !== 200) throw new Error((r && r.data && r.data.error) || "Kundenstamm nicht erreichbar.");
        const next = mirrorFromResponse(r.data, now());
        snap = next;
        lastError = null;
        try {
          kvSet(db, MIRROR_KEY, serializeMirror(next), "system");
        } catch (err) {
          log.warn("settings: Spiegel der Kundengruppen nicht gespeichert:", err.message);
        }
        return true;
      } catch (err) {
        lastError = err.message || String(err);
        lastFailAt = now();
        log.warn(`settings: Kundengruppen nicht abgeglichen (${lastError}); es gilt die letzte bekannte Zuordnung.`);
        return false;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function stale() {
    return !snap || now() - snap.at > ttlMs;
  }

  // Frisch genug machen, wenn möglich; nie werfen.
  async function fresh() {
    if (stale() && now() - lastFailAt >= retryMs) await refresh();
    return snapshot();
  }

  function snapshot() {
    return snap ? { ...snap, error: lastError } : { at: 0, error: lastError || "noch nicht abgeglichen", groups: new Map(), catalog: [], customers: [], unknown: true };
  }

  // Laufende Auffrischung (oder sofort erfüllt) — für Tests und geordnetes Herunterfahren.
  function idle() {
    return inflight || Promise.resolve(true);
  }

  return { refresh, fresh, snapshot, stale, idle };
}

// --- Auflösung ---------------------------------------------------------------------------------------
function emptyRestricted() {
  return { mode: "beschraenkt", customers: [], locations: {} };
}

// Ziele einer Zeile in Kunden- und Standortmengen; Gruppen über den Spiegel.
function expandInto(subj, mirror, acc) {
  for (const id of subj.customers) acc.customers.add(id);
  for (const gid of subj.groups) {
    acc.usesGroups = true;
    for (const id of mirror.groups.get(gid) || []) acc.customers.add(id);
  }
  for (const l of subj.locations) {
    if (!acc.locations.has(l.customerId)) acc.locations.set(l.customerId, new Set());
    acc.locations.get(l.customerId).add(l.ref);
  }
}

function finish(acc) {
  const customers = [...acc.customers].sort();
  const locations = {};
  // Ein ganz sichtbarer Kunde braucht keine Standortliste („nur teilweise sichtbar" heißt Eintrag hier).
  for (const [cid, refs] of [...acc.locations.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!acc.customers.has(cid)) locations[cid] = [...refs].sort();
  }
  return { mode: "beschraenkt", customers, locations };
}

// Benutzerzeile finden: zuerst über die Uid (bei mehreren die unter dem angefragten Namen, sonst die
// zuletzt geänderte), sonst über den exakten Namen. → { subj, name } | null
function findUserRow(db, user, uid) {
  if (uid) {
    const row = db
      .prepare("SELECT subject FROM scope_subjects WHERE subject_type = 'user' AND subject_uid = ? ORDER BY (subject = ? COLLATE BINARY) DESC, updated_at DESC LIMIT 1")
      .get(String(uid), user);
    if (row) return { subj: getSubject(db, "user", row.subject), name: row.subject };
  }
  const own = getSubject(db, "user", user);
  return own ? { subj: own, name: user } : null;
}

// Rein auf der Datenbank und einem Spiegel-Abzug. Liefert { scope, detail }.
// detail: { source: "benutzer"|"umbenannt"|"uid-abweichung"|"uid-fehlt"|"rollen"|"standard",
//           roles: [{id,name,restricted}], openedBy: [Rollennamen ohne Kundenkreis, die eine
//           beschränkte Rolle aufheben], usesGroups, own (Benutzerzeile oder null), renamedFrom? }
// uidRequired (Vorgabe true): ohne Uid gilt eine Zeile mit gespeicherter Uid als „beschränkt, leer"
// (N2). Nur die Admin-Ansicht schaltet das ab, wenn das Verzeichnis keine Uid liefern konnte.
// roles (optional): Rollenliste statt der gespeicherten — für die Vorschau „wer sähe danach alles" (N8).
function resolveScope(db, username, { uid = null, mirror, uidRequired = true, roles: roleOverride = null } = {}) {
  const m = mirror || { groups: new Map() };
  const user = String(username || "");
  const found = findUserRow(db, user, uid ? String(uid) : null);
  if (found) {
    const own = found.subj;
    const renamedFrom = found.name !== user ? found.name : null;
    const base = { roles: [], openedBy: [], usesGroups: false, own };
    if (!renamedFrom && own.uid && uid && own.uid !== String(uid)) {
      return { scope: emptyRestricted(), detail: { ...base, source: "uid-abweichung" } };
    }
    if (!renamedFrom && own.uid && !uid && uidRequired) {
      return { scope: emptyRestricted(), detail: { ...base, source: "uid-fehlt" } };
    }
    const source = renamedFrom ? "umbenannt" : "benutzer";
    const extra = renamedFrom ? { renamedFrom } : {};
    if (own.mode === "alle") return { scope: { mode: "alle", customers: [], locations: {} }, detail: { ...base, ...extra, source } };
    const acc = { customers: new Set(), locations: new Map(), usesGroups: false };
    expandInto(own, m, acc);
    return { scope: finish(acc), detail: { ...base, ...extra, source, usesGroups: acc.usesGroups } };
  }
  let roles = (roleOverride || R.rolesOfUser(db, user)).filter((r) => r && !r.isDefault);
  let source = "rollen";
  if (roles.length === 0) {
    const d = R.defaultRole(db);
    roles = d ? [d] : [];
    source = "standard";
  }
  const acc = { customers: new Set(), locations: new Map(), usesGroups: false };
  const info = [];
  const open = [];
  for (const r of roles) {
    const subj = getSubject(db, "role", r.id);
    const restricted = !!subj && subj.mode === "beschraenkt";
    info.push({ id: r.id, name: r.name, restricted });
    if (!restricted) open.push(r.name);
    else expandInto(subj, m, acc);
  }
  // Ohne jede Rolle (keine Standard-Rolle angelegt) gilt Regel 1: alle.
  if (open.length || roles.length === 0) {
    const restrictedCount = info.filter((x) => x.restricted).length;
    return {
      scope: { mode: "alle", customers: [], locations: {} },
      detail: { source, roles: info, openedBy: restrictedCount ? open : [], usesGroups: acc.usesGroups, own: null },
    };
  }
  return { scope: finish(acc), detail: { source, roles: info, openedBy: [], usesGroups: acc.usesGroups, own: null } };
}

// Zugewiesene Kunden und Gruppen, die es im Kundenstamm (laut Spiegel) nicht gibt. null = unbekannt.
function missingTargets(subj, mirror) {
  if (!subj || subj.mode !== "beschraenkt" || !mirror || mirror.unknown) return null;
  const known = new Set(mirror.customers.map((c) => c.id));
  const groups = new Set(mirror.catalog.map((g) => g.id));
  return {
    customers: subj.customers.filter((id) => !known.has(id)),
    groups: subj.groups.filter((id) => !groups.has(id)),
  };
}

// Dienst mit Spiegel: was server.js und routes/roles.js benutzen.
function createScopes({ db, customersClient, now, ttlMs, retryMs, log = console, mirrorMaxAgeMs = MIRROR_MAX_AGE_MS } = {}) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const mirror = createMirror({ db, client: customersClient, now, ttlMs, retryMs, log });
  let lastExpiredWarn = 0;

  // Spiegel älter als 24 h: Kundengruppen zählen nicht mehr (nie „alle"), mit Warnung (N1).
  function usable(snap) {
    if (!snap.at || clock() - snap.at <= mirrorMaxAgeMs) return snap;
    if (clock() - lastExpiredWarn > 10 * 60 * 1000) {
      lastExpiredWarn = clock();
      log.warn(`settings: Spiegel der Kundengruppen ist älter als ${Math.round(mirrorMaxAgeMs / 3600000)} h (Kundenstamm nicht erreichbar) — Kundengruppen zählen nicht, betroffene Konten sehen nur ihre einzeln zugewiesenen Kunden.`);
    }
    return { ...snap, groups: new Map(), expired: true };
  }

  // Für GET /api/internal/permissions. Wartet NIE auf den Kundenstamm (M4): gerechnet wird mit dem
  // letzten Spiegel; ist er veraltet und braucht die Auflösung Gruppen, wird im Hintergrund
  // aufgefrischt — die übliche Anfrage (keine Zeile) kostet keinen Aufruf beim Kundenstamm.
  // uid: X-Authentik-Uid des anfragenden Kontos — Pflicht, sobald bekannt (N2, siehe Kopf).
  async function scopeFor(username, { uid = null } = {}) {
    const r = resolveScope(db, username, { uid, mirror: usable(mirror.snapshot()) });
    if (r.detail.usesGroups && mirror.stale()) mirror.fresh().catch(() => {});
    return r.scope;
  }

  // Für die Oberfläche: wirksamer Kreis samt Herkunft und Hinweisen. Ohne Uid (Verzeichnis nicht
  // erreichbar) wird die Uid-Bindung nicht ausgewertet — die Ansicht soll die gespeicherte
  // Einstellung zeigen, nicht den Rückfall.
  async function describe(username, { uid = null } = {}) {
    const snap = usable(await mirror.fresh());
    const r = resolveScope(db, username, { uid, mirror: snap, uidRequired: !!uid });
    const own = r.detail.own;
    const restrictedRoles = r.detail.roles.filter((x) => x.restricted);
    const missing = { customers: new Set(), groups: new Set() };
    const subjects = own ? [own] : restrictedRoles.map((x) => getSubject(db, "role", x.id));
    let unknown = false;
    for (const s of subjects) {
      const miss = missingTargets(s, snap);
      if (miss === null) {
        if (s && s.mode === "beschraenkt") unknown = true;
        continue;
      }
      miss.customers.forEach((id) => missing.customers.add(id));
      miss.groups.forEach((id) => missing.groups.add(id));
    }
    return {
      own: own ? { mode: own.mode, customers: own.customers, groups: own.groups, uidBound: !!own.uid } : null,
      effective: r.scope,
      source: r.detail.source,
      ...(r.detail.renamedFrom ? { renamedFrom: r.detail.renamedFrom } : {}),
      roles: r.detail.roles,
      openedBy: r.detail.openedBy,
      missing: unknown ? null : { customers: [...missing.customers], groups: [...missing.groups] },
      mirror: { at: snap.at || null, error: snap.error || null, expired: !!snap.expired },
    };
  }

  // Je Rolle: wer sie hat und durch eine weitere Rolle ohne Kundenkreis doch alles sieht.
  function openedForRole(roleId) {
    const subj = getSubject(db, "role", roleId);
    if (!subj || subj.mode !== "beschraenkt") return [];
    const members = db.prepare("SELECT username FROM user_roles WHERE role_id = ?").all(Number(roleId)).map((x) => x.username);
    return members.filter((u) => !getSubject(db, "user", u) && resolveScope(db, u, { mirror: mirror.snapshot() }).scope.mode === "alle");
  }

  // Vorschau (N8): wer sieht nach der Änderung ALLE Kunden, obwohl er heute beschränkt ist?
  //   { deleteRoleId }      Rolle löschen (Mitglieder verlieren sie, ggf. → Standard-Rolle)
  //   { username, roleIds } Rollen eines Benutzers neu setzen
  // Benutzer mit eigener Zeile ändern sich nicht (die Zeile übersteuert die Rollen). → [Benutzernamen]
  function widenedBy({ deleteRoleId = null, username = null, roleIds = null } = {}) {
    const snap = usable(mirror.snapshot());
    const opts = { mirror: snap, uidRequired: false };
    const widens = (u, roles) => resolveScope(db, u, opts).scope.mode === "beschraenkt" && resolveScope(db, u, { ...opts, roles }).scope.mode === "alle";
    if (deleteRoleId != null) {
      const id = Number(deleteRoleId);
      const members = db.prepare("SELECT username FROM user_roles WHERE role_id = ?").all(id).map((x) => x.username);
      return members.filter((u) => widens(u, R.rolesOfUser(db, u).filter((r) => r.id !== id)));
    }
    if (username) {
      const roles = (Array.isArray(roleIds) ? roleIds : []).map((id) => R.getRole(db, id)).filter(Boolean);
      return widens(String(username), roles) ? [String(username)] : [];
    }
    return [];
  }

  return { mirror, scopeFor, describe, openedForRole, widenedBy, missingTargets: (subj) => missingTargets(subj, mirror.snapshot()) };
}

// Gruppen-Empfänger einer Benachrichtigung filtern (Spec 4.5): ist eine Kundenkennung angegeben,
// bekommt ein Mitglied ohne diesen Kunden im Kreis nichts. Superuser sehen immer alles (Regel 4).
// Vertrag (Review N4): `customerId` ist die ZENTRALE Kundenkennung des Kundenstamms (nie eine
// lokale ID einer App); `uid` die Authentik-Uid des Empfängers, wo bekannt (Uid-Bindung, N2).
// isSuperuser: async (username) → bool. Liefert true = darf benachrichtigt werden.
async function allowsCustomer(service, username, customerId, { isSuperuser, uid = null } = {}) {
  if (!customerId) return true;
  const scope = await service.scopeFor(username, { uid: uid || null });
  if (scope.mode === "alle" || scope.customers.includes(customerId)) return true;
  if (isSuperuser) {
    try {
      if (await isSuperuser(username)) return true;
    } catch {
      /* unbekannt = kein Superuser */
    }
  }
  return false;
}

// Gruppen-Empfänger einer Benachrichtigung OHNE Kundenkennung (Spec 4.5, Welle 2): Sammelmeldungen
// können Kunden nennen, ohne einen zu tragen (Fristen-Übersicht, Monatsbericht, Stack-Alarm). Solange die
// App nicht ausdrücklich `noCustomer: true` sagt, bekommen sie nur Unbeschränkte und Superuser.
async function allowsWithoutCustomer(service, username, { isSuperuser, uid = null } = {}) {
  const scope = await service.scopeFor(username, { uid: uid || null });
  if (scope.mode === "alle") return true;
  if (isSuperuser) {
    try {
      if (await isSuperuser(username)) return true;
    } catch {
      /* unbekannt = kein Superuser */
    }
  }
  return false;
}

module.exports = {
  allowsWithoutCustomer,
  MODES, USER_MODES, MAX_CUSTOMERS, MAX_GROUPS, MIRROR_KEY, MIRROR_MAX_AGE_MS,
  validateScope, getSubject, listSubjects, saveSubject, deleteSubject,
  createMirror, mirrorFromResponse, resolveScope, missingTargets, createScopes, allowsCustomer,
};
