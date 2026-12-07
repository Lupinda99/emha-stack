// Rollen (Rechtegruppen) — Verwaltung für Admins. Modell und Tabellen: lib/roles.js.
//
// Einbindung durch server.js:
//   app.use("/api/roles", require("./routes/roles")({ db, requireAdmin, audit }));
//
// Routen (alle nur für Admins):
//   GET    /                     → { roles, catalog, assignments: { username: [roleId] } }
//   POST   /                     { name, description, permissions[] }        → 201 { role }
//   PUT    /:id                  { name, description, permissions[] }        → { role }
//   DELETE /:id                                                              → 204
//   GET    /user/:username       → { roles, effective: { source, roles, permissions } }
//   PUT    /user/:username       { roleIds[] }                               → { roles, effective }
//
// Kundenkreis (lib/scopes.js, Spec „Rechte je Kunde" 2.1) — gleiche Admin-Sperre, gleiches Protokoll:
//   GET    /scopes               → { roles: { <roleId>: { mode, customers, groups, missing, openedFor } },
//                                    users: { <username>: { mode, customers, groups } },
//                                    customers: [{ id, name, number, active }], groups: [{ id, name, color }],
//                                    mirror: { at, error } }
//   PUT    /:id/scope            { mode: "alle"|"beschraenkt", customers[], groups[] } → { scope }
//   GET    /user/:username/scope → { scope: Beschreibung des wirksamen Kreises (scopes.describe) }
//   PUT    /user/:username/scope { mode: "rollen"|"alle"|"beschraenkt", customers[], groups[] } → { scope }
//   GET    /:id/scope-impact     → { widened: [username], count } — sähen nach dem Löschen der Rolle alle Kunden
//   GET    /user/:username/scope-impact?roleIds=1,2 → dito für neu gesetzte Rollen eines Benutzers
"use strict";
const express = require("express");
const R = require("../lib/roles");
const S = require("../lib/scopes");

module.exports = function rolesRouter({ db, requireAdmin, audit, scopes = null, accountOf = null, onRolesChanged = () => {} }) {
  const router = express.Router();
  router.use(requireAdmin);
  const log = (req, entry) => {
    try {
      audit(req, entry);
    } catch {
      /* Protokoll darf nie eine Änderung verhindern */
    }
  };

  router.get("/", (req, res) => {
    res.json({ roles: R.listRoles(db), catalog: R.CATALOG, assignments: R.assignments(db) });
  });

  router.post("/", (req, res) => {
    const v = R.validateRole(req.body);
    if (v.errors) return res.status(400).json({ error: "ungueltig", fields: v.errors });
    if (R.listRoles(db).some((r) => r.name.toLowerCase() === v.value.name.toLowerCase())) {
      return res.status(409).json({ error: "name-vergeben", fields: { name: "Diesen Namen gibt es schon." } });
    }
    const role = R.createRole(db, v.value, req.user && req.user.username);
    log(req, { action: "roles.create", target: `Rolle „${role.name}"`, after: { permissions: role.permissions.length } });
    res.status(201).json({ role });
  });

  router.put("/:id", (req, res) => {
    const before = R.getRole(db, req.params.id);
    if (!before) return res.status(404).json({ error: "Rolle nicht gefunden." });
    const v = R.validateRole(req.body);
    if (v.errors) return res.status(400).json({ error: "ungueltig", fields: v.errors });
    if (R.listRoles(db).some((r) => r.id !== before.id && r.name.toLowerCase() === v.value.name.toLowerCase())) {
      return res.status(409).json({ error: "name-vergeben", fields: { name: "Diesen Namen gibt es schon." } });
    }
    const role = R.updateRole(db, before.id, v.value, req.user && req.user.username);
    const added = role.permissions.filter((k) => !before.permissions.includes(k));
    const removed = before.permissions.filter((k) => !role.permissions.includes(k));
    log(req, { action: "roles.update", target: `Rolle „${role.name}"`, before: { name: before.name, entzogen: removed }, after: { name: role.name, erteilt: added } });
    res.json({ role });
  });

  router.delete("/:id", (req, res) => {
    const role = R.getRole(db, req.params.id);
    if (!role) return res.status(204).end();
    if (role.isDefault) return res.status(400).json({ error: "Die Standard-Rolle gilt für alle ohne Rolle und lässt sich nicht löschen — nur bearbeiten." });
    const scopeBefore = S.getSubject(db, "role", role.id);
    db.transaction(() => {
      R.deleteRole(db, role.id);
      S.deleteSubject(db, "role", role.id);
    })();
    log(req, { action: "roles.delete", target: `Rolle „${role.name}"`, ...(scopeBefore ? { before: { kundenkreis: scopeLog(scopeBefore) } } : {}) });
    res.status(204).end();
  });

  router.get("/user/:username", (req, res) => {
    res.json({ roles: R.rolesOfUser(db, req.params.username), effective: R.effectivePermissions(db, req.params.username) });
  });

  router.put("/user/:username", (req, res) => {
    const before = R.rolesOfUser(db, req.params.username).map((r) => r.name);
    const r = R.setUserRoles(db, req.params.username, (req.body || {}).roleIds);
    if (r.error) return res.status(400).json({ error: r.error });
    log(req, { action: "roles.assign", target: `Nutzer ${req.params.username}`, before: { rollen: before }, after: { rollen: r.roles.map((x) => x.name) } });
    // Ereignis-Rückgrat: user.role_changed (lib/settings-events.js) — nur bei echter Änderung.
    const after = r.roles.map((x) => x.name);
    if (JSON.stringify([...before].sort()) !== JSON.stringify([...after].sort())) {
      try {
        onRolesChanged(req, { username: req.params.username, before, after });
      } catch {
        /* ein Ereignis darf die Änderung nie verhindern */
      }
    }
    res.json({ roles: r.roles, effective: R.effectivePermissions(db, req.params.username) });
  });

  // --- Kundenkreis ---------------------------------------------------------------------------------
  function scopeLog(s) {
    if (!s) return { modus: "keine Angabe" };
    return { modus: s.mode, kunden: s.customers, kundengruppen: s.groups };
  }
  // Express 4 fängt verworfene Promises im Router nicht ab.
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const bad = (res, fields) => res.status(400).json({ error: "Bitte die markierten Felder prüfen.", fields });
  function scopesReady(res) {
    if (scopes) return true;
    res.status(503).json({ error: "Kundenkreis ist nicht eingerichtet." });
    return false;
  }

  router.get("/scopes", wrap(async (req, res) => {
    if (!scopesReady(res)) return;
    const snap = await scopes.mirror.fresh();
    const subjects = S.listSubjects(db);
    const out = {};
    for (const [id, s] of Object.entries(subjects.roles)) {
      out[id] = { mode: s.mode, customers: s.customers, groups: s.groups, missing: S.missingTargets(s, snap), openedFor: scopes.openedForRole(id) };
    }
    const users = {};
    for (const [name, s] of Object.entries(subjects.users)) users[name] = { mode: s.mode, customers: s.customers, groups: s.groups };
    const customers = [...snap.customers].sort((a, b) => a.name.localeCompare(b.name, "de"));
    res.set("Cache-Control", "no-store");
    const expired = !!snap.at && Date.now() - snap.at > S.MIRROR_MAX_AGE_MS;
    res.json({ roles: out, users, customers, groups: snap.catalog, mirror: { at: snap.at || null, error: snap.error || null, expired } });
  }));

  // Konto im Verzeichnis nachschlagen: nur Konten, die es dort gibt (Spec 8: andere Schreibweise
  // würde sonst still „alle" öffnen), Uid für Entscheidung 5.
  async function account(req, res) {
    if (typeof accountOf !== "function") {
      res.status(503).json({ error: "Das Benutzerverzeichnis ist nicht angebunden." });
      return null;
    }
    try {
      const a = await accountOf(req.params.username);
      if (!a || a.username !== req.params.username) {
        res.status(404).json({ error: "Diesen Benutzer gibt es im Verzeichnis nicht (Schreibweise beachten)." });
        return null;
      }
      return a;
    } catch {
      res.status(502).json({ error: "Das Benutzerverzeichnis ist gerade nicht erreichbar. Bitte später erneut versuchen." });
      return null;
    }
  }

  router.get("/user/:username/scope", wrap(async (req, res) => {
    if (!scopesReady(res)) return;
    const a = typeof accountOf === "function" ? await accountOf(req.params.username).catch(() => null) : null;
    const scope = await scopes.describe(req.params.username, { uid: a && a.uid });
    res.set("Cache-Control", "no-store");
    res.json({ scope: { ...scope, superuser: !!(a && a.superuser) } });
  }));

  router.put("/user/:username/scope", wrap(async (req, res) => {
    if (!scopesReady(res)) return;
    const v = S.validateScope(req.body, { subjectType: "user" });
    if (v.errors) return bad(res, v.errors);
    const a = await account(req, res);
    if (!a) return;
    const before = S.getSubject(db, "user", a.username);
    const after = S.saveSubject(db, "user", a.username, v.value, { actor: req.user && req.user.username, uid: a.uid });
    log(req, { action: "scope.user", target: `Nutzer ${a.username}`, before: { kundenkreis: before ? scopeLog(before) : { modus: "wie Rollen" } }, after: { kundenkreis: after ? scopeLog(after) : { modus: "wie Rollen" } } });
    const scope = await scopes.describe(a.username, { uid: a.uid });
    res.json({ scope: { ...scope, superuser: a.superuser } });
  }));

  // Vorschau vor dem Löschen einer Rolle bzw. dem Neusetzen der Rollen eines Benutzers (Review N8):
  // wer ist heute beschränkt und sähe danach ALLE Kunden? Die Oberfläche fragt vorher nach.
  router.get("/:id/scope-impact", (req, res) => {
    if (!scopesReady(res)) return;
    const role = R.getRole(db, req.params.id);
    if (!role) return res.status(404).json({ error: "Rolle nicht gefunden." });
    const widened = scopes.widenedBy({ deleteRoleId: role.id });
    res.set("Cache-Control", "no-store");
    res.json({ widened, count: widened.length });
  });

  router.get("/user/:username/scope-impact", (req, res) => {
    if (!scopesReady(res)) return;
    const roleIds = String(req.query.roleIds || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
    const widened = scopes.widenedBy({ username: req.params.username, roleIds });
    res.set("Cache-Control", "no-store");
    res.json({ widened, count: widened.length });
  });

  router.put("/:id/scope", (req, res) => {
    if (!scopesReady(res)) return;
    const role = R.getRole(db, req.params.id);
    if (!role) return res.status(404).json({ error: "Rolle nicht gefunden." });
    const v = S.validateScope(req.body, { subjectType: "role" });
    if (v.errors) return bad(res, v.errors);
    const before = S.getSubject(db, "role", role.id);
    const after = S.saveSubject(db, "role", role.id, v.value, { actor: req.user && req.user.username });
    log(req, { action: "scope.role", target: `Rolle „${role.name}"`, before: { kundenkreis: before ? scopeLog(before) : { modus: "alle" } }, after: { kundenkreis: after ? scopeLog(after) : { modus: "alle" } } });
    const snap = scopes.mirror.snapshot();
    res.json({
      scope: after
        ? { mode: after.mode, customers: after.customers, groups: after.groups, missing: S.missingTargets(after, snap), openedFor: scopes.openedForRole(role.id) }
        : null,
    });
  });

  return router;
};
