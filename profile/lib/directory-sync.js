"use strict";
// Hintergrund-Abgleich mit Authentik (über settings GET /api/internal/users, dasselbe Muster wie
// /api/colleagues und doku/lib/settings-users.js). Zwei Aufgaben, ein Durchlauf, weil beide
// dieselbe Benutzerliste brauchen:
//
//   1. anzeige_name/email nachführen (Befund 7, Tiefe-Audit T2 "GET schreibt"): das lief vorher
//      bei JEDEM GET /api/profile mit -- ein lesender Endpunkt sollte nie schreiben. Läuft jetzt
//      nur noch hier (regelmäßig) und in PUT /api/profile (bei einer echten Speicherung).
//   2. Offboarding (T-P1, Befund 5): ein in Authentik deaktiviertes Konto verliert seine
//      Kontaktdaten, Freigaben, Abwesenheit und Vertretung -- sonst bliebe die private Mobilnummer
//      einer ausgeschiedenen Person weiter zur Übernahme in Notfallhandbücher angeboten (die
//      aktive Prüfung in /api/internal/staff-contacts & /api/internal/absences filtert das
//      zusätzlich schon live heraus, dies hier räumt die Zeile selbst auf).
//
// `null` von settings (nicht erreichbar/nicht eingerichtet) räumt und ändert NICHTS -- lieber zu
// spät als ein aktives Konto fälschlich zu leeren (gleiches Prinzip wie
// doku/lib/settings-users.js: "null = unbekannt").
async function syncWithDirectory(pool, settingsClient) {
  const r = await settingsClient.users();
  if (!r.ok || !r.data || !Array.isArray(r.data.users)) {
    return { ok: false, synced: 0, cleared: 0 };
  }
  const byUsername = new Map(r.data.users.filter((u) => u && u.username).map((u) => [u.username, u]));
  const { rows } = await pool.query("SELECT authentik_username, anzeige_name, email FROM user_profiles");

  let synced = 0;
  let cleared = 0;
  for (const row of rows) {
    const dirUser = byUsername.get(row.authentik_username);
    if (!dirUser) continue; // unbekannt in Authentik (Tippfehler? gelöschtes Konto?) -- nicht anfassen

    if (typeof dirUser.active !== "boolean") continue; // ohne klaren Status nichts anfassen
    if (dirUser.active) {
      const name = dirUser.name || "";
      const email = dirUser.email || "";
      if (row.anzeige_name !== name || row.email !== email) {
        await pool.query("UPDATE user_profiles SET anzeige_name = $2, email = $3 WHERE authentik_username = $1", [row.authentik_username, name, email]);
        synced++;
      }
    } else {
      await pool.query(
        `UPDATE user_profiles SET strasse = '', plz = '', ort = '', telefon = '', mobil = '',
                signatur_freigabe = false, notfall_freigabe = false,
                abwesend_von = NULL, abwesend_bis = NULL, vertreter = '',
                anzeige_name = '', email = '', updated_at = now()
          WHERE authentik_username = $1`,
        [row.authentik_username]
      );
      cleared++;
    }
  }
  return { ok: true, synced, cleared };
}

module.exports = { syncWithDirectory };
