// Reine Funktionen ohne E/A: Validierung der Eingaben und die Schutzregeln für Benutzer & Rechte.
// Getrennt vom Authentik-Zugriff, damit die Regeln einzeln testbar sind (Vertrag Abschnitt 6).
"use strict";

// Interne Konten: Dienstkonten (type service_account / internal_service_account) und die
// bekannten Namen des Stacks. Sie erscheinen nur auf Wunsch und nur lesend.
const INTERNAL_NAME = /^(akadmin$|svc-|outpost-|ak-outpost)/i;
function isInternalAccount(u) {
  if (!u) return false;
  if (u.type === "service_account" || u.type === "internal_service_account") return true;
  return INTERNAL_NAME.test(String(u.username || ""));
}

const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@+-]{1,149}$/;
// Bewusst schlicht: ein @, kein Leerraum, Punkt in der Domain. Die echte Prüfung ist die Zustellung.
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

// Ablehnender Schritt vor jedem Schreiben (Bauregel 16). Gibt {ok, value} oder {ok:false, errors}.
// `knownModules` = Liste der Slugs, die es in Authentik gibt.
function validateCreate(body, knownModules) {
  const errors = {};
  const name = str(body && body.name);
  const username = str(body && body.username);
  const email = str(body && body.email).toLowerCase();
  if (!name) errors.name = "Name fehlt.";
  else if (name.length > 150) errors.name = "Name ist zu lang (höchstens 150 Zeichen).";
  if (!username) errors.username = "Benutzername fehlt.";
  else if (!USERNAME_RE.test(username))
    errors.username = "Benutzername: 2–150 Zeichen, Buchstaben, Ziffern und . _ @ + - (keine Leerzeichen).";
  else if (isInternalAccount({ username })) errors.username = "Dieser Name ist für interne Konten reserviert.";
  if (!email) errors.email = "E-Mail fehlt.";
  else if (!EMAIL_RE.test(email) || email.length > 254) errors.email = "E-Mail-Adresse ist ungültig.";
  const mods = validateModules(body && body.modules, knownModules);
  if (mods.error) errors.modules = mods.error;
  const admin = body && body.admin === true;
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, username, email, modules: mods.value, admin } };
}

function validateEdit(body) {
  const errors = {};
  const value = {};
  if (body && body.name !== undefined) {
    const name = str(body.name);
    if (!name) errors.name = "Name fehlt.";
    else if (name.length > 150) errors.name = "Name ist zu lang (höchstens 150 Zeichen).";
    else value.name = name;
  }
  if (body && body.email !== undefined) {
    const email = str(body.email).toLowerCase();
    if (!email || !EMAIL_RE.test(email) || email.length > 254) errors.email = "E-Mail-Adresse ist ungültig.";
    else value.email = email;
  }
  if (!Object.keys(errors).length && !Object.keys(value).length) errors.form = "Keine Änderung angegeben.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value };
}

function validateModules(list, knownModules) {
  if (list === undefined || list === null) return { value: [] };
  if (!Array.isArray(list)) return { error: "Module müssen eine Liste sein." };
  const known = new Set(knownModules || []);
  const out = [];
  for (const m of list) {
    if (typeof m !== "string" || !known.has(m)) return { error: `Unbekanntes Modul: ${String(m).slice(0, 40)}` };
    if (!out.includes(m)) out.push(m);
  }
  return { value: out };
}

function validateAccess(body, knownModules) {
  const mods = validateModules(body && body.modules, knownModules);
  const errors = {};
  if (!body || !Array.isArray(body.modules)) errors.modules = "Module fehlen.";
  else if (mods.error) errors.modules = mods.error;
  if (!body || typeof body.admin !== "boolean") errors.admin = "Angabe „Administrator“ fehlt.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { modules: mods.value, admin: body.admin } };
}

function deny(status, code, message) {
  return { status, code, message };
}

// Schutzregeln (Vertrag 6):
//  - interne Konten sind nur lesend,
//  - Superuser dürfen nur von Superusern geändert werden,
//  - niemand deaktiviert sich selbst oder entzieht sich selbst `admins`,
//  - Administrator ernennen ist Superuser-Recht, wenn `admins` Superuser-Status verleiht
//    (in diesem Stack: ja, access-control.yaml `is_superuser: true`) — sonst könnte ein
//    Nicht-Superuser sich über einen Strohmann hochstufen,
//  - der letzte aktive Administrator bleibt Administrator und aktiv.
//
// ctx = { actor:{username, superuser}, target:{username, superuser, internal, active, admin},
//         action: "edit"|"access"|"deactivate"|"activate"|"reset",
//         addsAdmin, removesAdmin, activeAdminCount, adminGroupSuperuser }
// Ergebnis: null (erlaubt) oder {status, code, message}.
function checkChange(ctx) {
  const { actor, target, action } = ctx;
  if (!actor || !actor.username) return deny(403, "kein-nutzer", "Angemeldeter Nutzer unbekannt.");
  if (!target) return deny(404, "nicht-gefunden", "Nutzer nicht gefunden.");
  if (target.internal) return deny(403, "intern", "Interne Konten und Dienstkonten sind hier nur lesend.");
  if (target.superuser && !actor.superuser)
    return deny(403, "superuser", "Superuser können nur von Superusern geändert werden.");
  const self = String(actor.username).toLowerCase() === String(target.username).toLowerCase();
  if (self && action === "deactivate") return deny(409, "selbst", "Du kannst dich nicht selbst deaktivieren.");
  if (self && ctx.removesAdmin)
    return deny(409, "selbst", "Du kannst dir die Administratorrechte nicht selbst entziehen.");
  if (ctx.addsAdmin && ctx.adminGroupSuperuser && !actor.superuser)
    return deny(403, "superuser", "Administratoren ernennen dürfen nur Superuser (die Gruppe „admins“ verleiht Superuser-Rechte).");
  const losesAdmin = target.admin && target.active && (ctx.removesAdmin || action === "deactivate");
  if (losesAdmin && (ctx.activeAdminCount || 0) <= 1)
    return deny(409, "letzter-admin", "Der letzte aktive Administrator kann nicht entfernt oder deaktiviert werden.");
  return null;
}

module.exports = {
  isInternalAccount,
  validateCreate,
  validateEdit,
  validateAccess,
  validateModules,
  checkChange,
  USERNAME_RE,
  EMAIL_RE,
};
