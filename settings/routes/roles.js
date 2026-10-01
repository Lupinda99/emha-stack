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
"use strict";
const express = require("express");
const R = require("../lib/roles");

module.exports = function rolesRouter({ db, requireAdmin, audit, onRolesChanged = () => {} }) {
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
    R.deleteRole(db, role.id);
    log(req, { action: "roles.delete", target: `Rolle „${role.name}"` });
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

  return router;
};
