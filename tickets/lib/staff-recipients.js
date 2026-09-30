// Empfänger für Mails an "das Team" (neue unzugewiesene Tickets, SLA ohne Zuständigen, Monatsbericht).
//
// Vorher ging das an die Authentik-Gruppe tool-tickets. Live hat sie keine Mitglieder (der Zugang zu
// tickets regelt der Rechte-Katalog), also erreichte die Mail niemanden. Jetzt:
//   1. Hat das Ticket eine Gruppe (team_id) mit Mitgliedern: genau diese Mitglieder.
//   2. Sonst alle bekannten Nutzer (users_seen), deren Rolle eines der geforderten Rechte hat
//      (z. B. tickets.offene-pool-sehen oder tickets.alle-sehen).
//   3. Immer zusätzlich die Gruppe admins (in Produktion nur das Notfallkonto, das settings beim
//      Auflösen weglässt) und tool-tickets — nie allein.
// Ist die Rechteverwaltung (settings) nicht erreichbar, bleibt es bei den Gruppen admins/tool-tickets:
// lieber zu viele als niemanden benachrichtigen.
"use strict";

async function staffRecipients(db, { teamId = null, anyPerms = [], extraGroups = [], permsFor, isLocked, limit = 200 } = {}) {
  const groups = ["admins", "tool-tickets", ...extraGroups.filter((g) => g !== "admins" && g !== "tool-tickets")];
  let users = [];
  try {
    if (teamId) {
      users = db.prepare("SELECT username FROM team_members WHERE team_id = ? ORDER BY username").all(teamId).map((r) => r.username);
    }
    if (!users.length && anyPerms.length && typeof permsFor === "function") {
      const seen = db.prepare("SELECT username FROM users_seen ORDER BY last_seen_at DESC LIMIT ?").all(limit).map((r) => r.username);
      const answers = await Promise.all(seen.map((u) => permsFor(u).then((a) => [u, a]).catch(() => [u, null])));
      for (const [u, a] of answers) {
        if (!a || (isLocked && isLocked(a))) continue; // unklar = nicht raten, die Gruppen unten fangen es auf
        if (anyPerms.some((k) => a.permissions && a.permissions.has(k))) users.push(u);
      }
    }
  } catch (err) {
    console.error("tickets: Empfänger nicht ermittelt, Rückfall auf Gruppen:", err.message);
    users = [];
  }
  return users.length ? { users: [...new Set(users)], groups } : { groups };
}

module.exports = { staffRecipients };
