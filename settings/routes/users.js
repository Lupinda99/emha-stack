// Benutzer & Rechte (Vertrag docs/superpowers/specs/2026-09-23-einstellungen-design.md, Abschnitt 6).
//
// Einbindung durch server.js (Vertrag 8):
//   app.use("/api/users", require("./routes/users")({ db, requireAdmin, audit, mail, currentUser }));
//
// Erwartete Formen der übergebenen Bausteine:
//   requireAdmin  Express-Middleware (403 für Nicht-Admins). Wird hier vor JEDE Route gehängt.
//   currentUser   (req) → { username, name?, email? } (oder direkt der Benutzername als String).
//   audit         ({ actor, action, target, before, after }) → beliebig; Fehler werden geschluckt.
//                 before/after enthalten nie Geheimnisse (kein Wiederherstellungslink).
//   mail          { send(msg) → { ok:true, messageId } | { ok:false, error } } wie Vertrag 5.2;
//                 optional status() → { configured }.
//   db            wird nicht benutzt (Authentik ist die Quelle), steht nur für die Vertragsform.
//   directory     optional (Tests): Ersatz für lib/authentik getDirectory().
//
// Routen (alle nur für Admins):
//   GET    /                  → { users, modules, me, adminGroup, mailConfigured }   ?internal=1 zeigt interne Konten (nur lesend)
//   POST   /                  { name, username, email, modules[], admin } → 201 { user, invite }
//   PATCH  /:pk               { name?, email? }                          → { user }
//   PUT    /:pk/access        { modules[], admin }                       → { user }
//   POST   /:pk/deactivate | /:pk/activate                              → { user }
//   POST   /:pk/reset-password                                          → { invite }
// invite = { sent:true, to } | { sent:false, link, reason } | { sent:false, error }
// Den Link gibt es genau einmal in dieser Antwort; er wird weder gespeichert noch protokolliert.
"use strict";

const express = require("express");
const { getDirectory, AuthentikError, rules } = require("../lib/authentik");

const INVITE_DURATION = "days=7";
const RESET_DURATION = "hours=24";

function publicSnapshot(u) {
  if (!u) return null;
  return { username: u.username, name: u.name, email: u.email, active: u.active, admin: u.admin, modules: u.modules };
}

function httpError(res, status, code, message, extra) {
  return res.status(status).json({ error: code, message, ...(extra || {}) });
}

// Authentik-Fehler in eine Antwort übersetzen, ohne Interna durchzureichen.
function sendAuthentikError(res, err) {
  if (!(err instanceof AuthentikError)) {
    console.error("[users]", err && err.stack ? err.stack : err);
    return httpError(res, 500, "interner-fehler", "Unerwarteter Fehler.");
  }
  switch (err.code) {
    case "nicht-eingerichtet":
      return httpError(res, 503, "authentik-nicht-eingerichtet", "Die Anbindung an Authentik ist nicht eingerichtet (AUTHENTIK_SETTINGS_TOKEN).");
    case "nicht-erreichbar":
      return httpError(res, 502, "authentik-nicht-erreichbar", "Authentik ist gerade nicht erreichbar. Bitte später erneut versuchen.");
    case "keine-berechtigung":
      return httpError(res, 502, "authentik-recht-fehlt", `Dem Dienstkonto svc-settings fehlt in Authentik ein Recht (${err.message}). Blueprint settings-service-account prüfen.`);
    case "nicht-gefunden":
      return httpError(res, 404, "nicht-gefunden", "Nutzer nicht gefunden.");
    case "abgelehnt":
      if (err.data && err.data.username) return httpError(res, 409, "benutzername-vergeben", "Dieser Benutzername ist bereits vergeben.");
      if (err.data && Array.isArray(err.data.non_field_errors) && err.data.non_field_errors.some((m) => /recovery flow/i.test(m)))
        return httpError(res, 409, "kein-wiederherstellungsablauf", "In Authentik ist kein Wiederherstellungs-Ablauf hinterlegt (Brand → Recovery flow). Blueprint settings-service-account einspielen.");
      return httpError(res, 400, "authentik-abgelehnt", `Authentik hat die Änderung abgelehnt: ${err.message}`);
    default:
      return httpError(res, 502, "authentik-fehler", `Authentik-Fehler: ${err.message}`);
  }
}

module.exports = function usersRouter({ requireAdmin, audit, mail, currentUser, directory } = {}) {
  if (typeof requireAdmin !== "function") throw new Error("routes/users: requireAdmin fehlt");
  if (typeof currentUser !== "function") throw new Error("routes/users: currentUser fehlt");
  const dir = directory || getDirectory();
  const router = express.Router();
  router.use(express.json({ limit: "32kb" }));
  router.use(requireAdmin);

  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => sendAuthentikError(res, err));

  // Prüfen und Ändern dürfen sich nicht überholen: zwei gleichzeitige Entzüge/Deaktivierungen
  // lasen sonst beide „2 Admins“ und leerten `admins` (Review P3). settings läuft als EIN Prozess,
  // eine Promise-Kette genügt. Innerhalb der Kette lädt jede Route das Ziel und zählt die Admins
  // frisch (activeAdminCount ist ungecacht), unmittelbar vor der Änderung.
  let chain = Promise.resolve();
  const wrapLocked = (fn) =>
    wrap((req, res) => {
      const run = chain.then(() => fn(req, res));
      chain = run.catch(() => {});
      return run;
    });

  async function actorOf(req) {
    const u = currentUser(req);
    const username = typeof u === "string" ? u : (u && u.username) || "";
    return { username, superuser: await dir.isSuperuser(username) };
  }

  function logAudit(entry) {
    if (typeof audit !== "function") return;
    try {
      const r = audit(entry);
      if (r && typeof r.catch === "function") r.catch((e) => console.error("[users] audit:", e.message));
    } catch (e) {
      console.error("[users] audit:", e.message);
    }
  }

  // true/false, oder null = unbekannt (kein status() übergeben; erst der Versand zeigt es).
  async function mailStatus() {
    if (!mail) return false;
    if (typeof mail.status !== "function") return typeof mail.send === "function" ? null : false;
    try {
      const s = await mail.status();
      return Boolean(s && s.configured);
    } catch {
      return false;
    }
  }

  async function trySend(msg) {
    if (!mail || typeof mail.send !== "function") return { sent: false, reason: "kein-konnektor" };
    try {
      const r = await mail.send(msg);
      if (r && (r.ok === true || r.messageId)) return { sent: true };
      return { sent: false, reason: (r && (r.error || r.reason)) || "versand-fehlgeschlagen" };
    } catch (e) {
      return { sent: false, reason: e && e.message ? e.message : "versand-fehlgeschlagen" };
    }
  }

  function inviteText(user, link, kind) {
    const brand = process.env.BRAND_NAME || "Werkzeugkasten";
    const domain = process.env.DOMAIN ? `https://${process.env.DOMAIN}` : "";
    const greeting = `Hallo ${user.name || user.username},`;
    if (kind === "reset") {
      return {
        subject: `${brand}: Passwort zurücksetzen`,
        text: [
          greeting,
          "",
          `für deinen Zugang zu ${brand} (Benutzername: ${user.username}) wurde ein neues Passwort angefordert.`,
          "Über diesen Link legst du es fest (24 Stunden gültig, nur einmal verwendbar):",
          "",
          link,
          "",
          "Wenn du das nicht erwartet hast, gib bitte deinem Administrator Bescheid.",
        ].join("\n"),
      };
    }
    return {
      subject: `Einladung zu ${brand}`,
      text: [
        greeting,
        "",
        `für dich wurde ein Zugang zu ${brand} eingerichtet. Dein Benutzername: ${user.username}`,
        "Über diesen Link legst du dein Passwort fest (7 Tage gültig, nur einmal verwendbar):",
        "",
        link,
        "",
        domain ? `Danach meldest du dich unter ${domain} an und richtest die Zwei-Faktor-Anmeldung ein.` : "Danach meldest du dich an und richtest die Zwei-Faktor-Anmeldung ein.",
      ].join("\n"),
    };
  }

  // Link erzeugen und per Konnektor senden; ohne Konnektor den Link einmalig zurückgeben.
  async function deliverLink(user, kind) {
    let link;
    try {
      link = await dir.recoveryLink(user.pk, kind === "reset" ? RESET_DURATION : INVITE_DURATION);
    } catch (err) {
      if (err instanceof AuthentikError && err.code === "abgelehnt" && /recovery flow/i.test(err.message))
        return { sent: false, error: "In Authentik ist kein Wiederherstellungs-Ablauf hinterlegt — Link konnte nicht erzeugt werden." };
      if (err instanceof AuthentikError) return { sent: false, error: `Link konnte nicht erzeugt werden: ${err.message}` };
      throw err;
    }
    if (!user.email) return { sent: false, link, reason: "keine-adresse" };
    const { subject, text } = inviteText(user, link, kind);
    const r = await trySend({ app: "settings", to: [user.email], subject, text });
    if (r.sent) return { sent: true, to: user.email };
    return { sent: false, link, reason: r.reason };
  }

  // Laufende Sitzungen beenden, nachdem Rechte entzogen oder das Konto deaktiviert wurde (Audit K1:
  // sonst gelten die alten Gruppen in der Outpost-Sitzung weiter). Best effort: die Änderung selbst
  // ist schon gespeichert und scheitert nie hieran; das Ergebnis steht im Protokoll.
  // → Anzahl beendeter Sitzungen oder "fehler".
  async function endSessions(target) {
    if (typeof dir.endSessions !== "function") return "fehler";
    try {
      return await dir.endSessions(target.pk);
    } catch (err) {
      console.error(`[users] Sitzungen von ${target.username} nicht beendet:`, err && err.message ? err.message : err);
      return "fehler";
    }
  }

  function knownSlugs(modules) {
    return modules.map((m) => m.slug);
  }

  async function loadTarget(req, res) {
    if (!/^\d{1,12}$/.test(req.params.pk)) {
      httpError(res, 404, "nicht-gefunden", "Nutzer nicht gefunden.");
      return null;
    }
    return dir.getUser(req.params.pk);
  }

  async function guard(res, ctx) {
    const denied = rules.checkChange(ctx);
    if (denied) {
      httpError(res, denied.status, denied.code, denied.message);
      return false;
    }
    return true;
  }

  router.get(
    "/",
    wrap(async (req, res) => {
      const includeInternal = req.query.internal === "1";
      const [users, modules, actor, adminGroup, mailOk] = await Promise.all([
        dir.listUsers({ includeInternal }),
        dir.modules(),
        actorOf(req),
        dir.adminGroup(),
        mailStatus(),
      ]);
      res.json({
        users: users.map((u) => ({ ...u, readonly: u.internal || (u.superuser && !actor.superuser) })),
        modules: modules.map(({ slug, label, open }) => ({ slug, label, open })),
        me: actor,
        adminGroup: adminGroup ? { exists: true, superuser: adminGroup.superuser } : { exists: false, superuser: false },
        mailConfigured: mailOk,
      });
    })
  );

  router.post(
    "/",
    wrapLocked(async (req, res) => {
      const modules = await dir.modules();
      const v = rules.validateCreate(req.body, knownSlugs(modules));
      if (!v.ok) return httpError(res, 400, "ungueltig", "Bitte die markierten Felder prüfen.", { fields: v.errors });
      const input = v.value;
      const [actor, adminGroup] = await Promise.all([actorOf(req), dir.adminGroup()]);
      if (input.admin && !adminGroup) return httpError(res, 409, "keine-admin-gruppe", "Die Gruppe „admins“ gibt es in Authentik nicht.");
      const ok = await guard(res, {
        actor,
        target: { username: input.username, internal: false, superuser: false, active: true, admin: false },
        action: "create",
        addsAdmin: input.admin,
        adminGroupSuperuser: Boolean(adminGroup && adminGroup.superuser),
      });
      if (!ok) return;
      if (await dir.findByUsername(input.username)) return httpError(res, 409, "benutzername-vergeben", "Dieser Benutzername ist bereits vergeben.");

      const bySlug = new Map(modules.map((m) => [m.slug, m.groupPk]));
      const groupPks = input.modules.map((s) => bySlug.get(s));
      if (input.admin) groupPks.push(adminGroup.pk);
      const user = await dir.createUser({ username: input.username, name: input.name, email: input.email, groupPks });
      logAudit({ actor: actor.username, action: "user.create", target: user.username, before: null, after: publicSnapshot(user) });

      const invite = await deliverLink(user, "invite");
      logAudit({
        actor: actor.username,
        action: "user.invite",
        target: user.username,
        before: null,
        after: { delivery: invite.sent ? "mail" : invite.link ? "link-angezeigt" : "fehlgeschlagen", to: invite.sent ? invite.to : undefined, error: invite.error },
      });
      res.status(201).json({ user, invite });
    })
  );

  router.patch(
    "/:pk",
    wrapLocked(async (req, res) => {
      const v = rules.validateEdit(req.body);
      if (!v.ok) return httpError(res, 400, "ungueltig", "Bitte die markierten Felder prüfen.", { fields: v.errors });
      const target = await loadTarget(req, res);
      if (!target) return;
      const actor = await actorOf(req);
      if (!(await guard(res, { actor, target, action: "edit" }))) return;
      const user = await dir.updateUser(target.pk, v.value);
      const before = {};
      const after = {};
      for (const k of Object.keys(v.value)) {
        before[k] = target[k];
        after[k] = user[k];
      }
      logAudit({ actor: actor.username, action: "user.update", target: target.username, before, after });
      res.json({ user });
    })
  );

  router.put(
    "/:pk/access",
    wrapLocked(async (req, res) => {
      const modules = await dir.modules();
      const v = rules.validateAccess(req.body, knownSlugs(modules));
      if (!v.ok) return httpError(res, 400, "ungueltig", "Bitte die Angaben prüfen.", { fields: v.errors });
      const target = await loadTarget(req, res);
      if (!target) return;
      const [actor, adminGroup] = await Promise.all([actorOf(req), dir.adminGroup()]);
      const want = v.value;
      if (want.admin !== target.admin && !adminGroup) return httpError(res, 409, "keine-admin-gruppe", "Die Gruppe „admins“ gibt es in Authentik nicht.");
      const removesAdmin = target.admin && !want.admin;
      const addsAdmin = !target.admin && want.admin;
      const ok = await guard(res, {
        actor,
        target,
        action: "access",
        addsAdmin,
        removesAdmin,
        adminGroupSuperuser: Boolean(adminGroup && adminGroup.superuser),
        activeAdminCount: removesAdmin ? await dir.activeAdminCount() : undefined,
      });
      if (!ok) return;

      const bySlug = new Map(modules.map((m) => [m.slug, m.groupPk]));
      const toAdd = want.modules.filter((s) => !target.modules.includes(s));
      // Nur Module entfernen, die hier verwaltet werden (Gruppen, die es gibt).
      const toRemove = target.modules.filter((s) => bySlug.has(s) && !want.modules.includes(s));
      const applied = { added: [], removed: [] };
      try {
        for (const s of toAdd) {
          await dir.addToGroup(bySlug.get(s), target.pk);
          applied.added.push(s);
        }
        for (const s of toRemove) {
          await dir.removeFromGroup(bySlug.get(s), target.pk);
          applied.removed.push(s);
        }
        if (addsAdmin) {
          await dir.addToGroup(adminGroup.pk, target.pk);
          applied.added.push("admins");
        }
        if (removesAdmin) {
          await dir.removeFromGroup(adminGroup.pk, target.pk);
          applied.removed.push("admins");
        }
      } finally {
        if (applied.added.length || applied.removed.length) {
          // Nur beim Entzug, und nicht bei sich selbst (das würde den handelnden Admin abmelden).
          const self = String(actor.username).toLowerCase() === String(target.username).toLowerCase();
          const sessions = applied.removed.length && !self ? await endSessions(target) : undefined;
          logAudit({
            actor: actor.username,
            action: "user.access",
            target: target.username,
            before: { modules: target.modules, admin: target.admin },
            after: { added: applied.added, removed: applied.removed, ...(sessions !== undefined ? { sessionsEnded: sessions } : {}) },
          });
        }
      }
      const user = await dir.getUser(target.pk);
      res.json({ user });
    })
  );

  for (const [path, active] of [
    ["deactivate", false],
    ["activate", true],
  ]) {
    router.post(
      `/:pk/${path}`,
      wrapLocked(async (req, res) => {
        const target = await loadTarget(req, res);
        if (!target) return;
        const actor = await actorOf(req);
        const ok = await guard(res, {
          actor,
          target,
          action: path,
          activeAdminCount: !active && target.admin ? await dir.activeAdminCount() : undefined,
        });
        if (!ok) return;
        if (target.active === active) return res.json({ user: target });
        const user = await dir.updateUser(target.pk, { active });
        // Authentik löscht beim Deaktivieren selbst die Sitzungen (core/signals.py
        // user_deactivated_delete_sessions); hier zusätzlich, falls das unterdrückt wurde.
        const sessions = active ? undefined : await endSessions(target);
        logAudit({
          actor: actor.username,
          action: `user.${path}`,
          target: target.username,
          before: { active: target.active },
          after: { active: user.active, ...(sessions !== undefined ? { sessionsEnded: sessions } : {}) },
        });
        res.json({ user });
      })
    );
  }

  router.post(
    "/:pk/reset-password",
    wrap(async (req, res) => {
      const target = await loadTarget(req, res);
      if (!target) return;
      const actor = await actorOf(req);
      if (!(await guard(res, { actor, target, action: "reset" }))) return;
      if (!target.active) return httpError(res, 409, "inaktiv", "Der Nutzer ist deaktiviert. Erst aktivieren, dann das Passwort zurücksetzen.");
      const invite = await deliverLink(target, "reset");
      logAudit({
        actor: actor.username,
        action: "user.reset-password",
        target: target.username,
        before: null,
        after: { delivery: invite.sent ? "mail" : invite.link ? "link-angezeigt" : "fehlgeschlagen", to: invite.sent ? invite.to : undefined, error: invite.error },
      });
      res.json({ invite });
    })
  );

  return router;
};
