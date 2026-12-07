// Kundenkreis für Benachrichtigungen und den Kalender-Feed (Spec „Rechte je Kunde" 4.5, Welle 2 P7).
//
// Wer eine Nachricht zu einem Kunden bekommt, muss den Kunden sehen dürfen:
//   - einzeln genannte Empfänger (recipients.users) filtert tickets selbst: Kreis des Kontos über
//     scopes.forUser(name, [], uid); die Uid kommt aus settings (user-security, derselbe Cache wie die
//     Besitzerprüfung der API-Schlüssel). Nicht feststellbar → nicht zustellen (fail-closed).
//   - Gruppen (recipients.groups) löst settings auf; dafür geht die ZENTRALE Kundenkennung als
//     `customerId` mit (Vertrag Review N4), settings filtert die Mitglieder.
// Bei SCOPE_ENFORCE=off ändert sich nichts (keine zusätzliche Abfrage, Nutzlast unverändert).
"use strict";

function createRecipientScope({ db, scopes, ownerCheck }) {
  const active = () => scopes.mode() !== "off";
  const centralOf = db.prepare("SELECT central_id FROM customers WHERE id = ?");

  async function scopeOf(username) {
    let uid;
    if (active() && ownerCheck && typeof ownerCheck.check === "function") {
      const acc = await ownerCheck.check(username);
      uid = (acc && acc.uid) || undefined;
    }
    return scopes.forUser(username, [], uid);
  }

  // Kreis je Benutzer; null = nicht feststellbar.
  async function scopesOf(users) {
    return Promise.all(users.map((u) => scopeOf(u).then((sc) => [u, sc]).catch((err) => {
      console.error(`tickets: Kundenkreis für Empfänger ${u} nicht prüfbar, keine Zustellung:`, (err && err.message) || err);
      return [u, null];
    })));
  }

  // Empfänger, die den Kunden (lokale ID) sehen; ohne Kunde nur Unbeschränkte.
  async function filterUsers(users, localId) {
    const list = Array.isArray(users) ? users : [];
    if (!active() || list.length === 0) return list;
    const out = [];
    for (const [u, sc] of await scopesOf(list)) {
      if (sc && (localId == null ? sc.all : sc.has(localId))) out.push(u);
    }
    return out;
  }

  // Nutzlast für settings (stack-mail.notify) auf den Kunden zuschneiden. null = niemand bleibt übrig.
  async function scopePayload(payload, localId) {
    if (!active()) return payload;
    const r = payload.recipients || {};
    const users = await filterUsers(r.users || [], localId);
    const groups = Array.isArray(r.groups) ? r.groups : [];
    if (users.length === 0 && groups.length === 0) return null;
    const recipients = {};
    if (users.length) recipients.users = users;
    if (groups.length) recipients.groups = groups;
    const out = { ...payload, recipients };
    const c = localId != null ? centralOf.get(localId) : null;
    if (c && c.central_id) out.customerId = c.central_id;
    return out;
  }

  return { active, scopeOf, scopesOf, filterUsers, scopePayload };
}

module.exports = { createRecipientScope };
