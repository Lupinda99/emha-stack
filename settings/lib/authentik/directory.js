// Benutzer- und Gruppenzugriff auf Authentik für „Benutzer & Rechte“.
//
// Verwendete Endpunkte (Authentik 2026.5.7, Belege im Bericht docs/plans/2026-09-23-einstellungen-b.md):
//   GET   /core/users/?page=&page_size=&include_groups=false&include_roles=false   (view_user)
//   GET   /core/users/{pk}/                                                        (view_user)
//   GET   /core/users/?username=<exakt>                                            (view_user)
//   GET   /core/users/?groups_by_name=admins&is_active=true&page_size=1           (Zählung)
//   POST  /core/users/                                                             (add_user; groups mit
//         Superuser-Gruppe zusätzlich enable_group_superuser)
//   PATCH /core/users/{pk}/  {name|email|is_active}                                (change_user;
//         is_active=false beendet in Authentik die Sitzungen des Nutzers)
//   GET   /core/groups/?include_users=false                                        (view_group)
//   POST  /core/groups/{uuid}/add_user/     {pk}                                   (add_user_to_group,
//         bei Superuser-Gruppe enable_group_superuser)
//   POST  /core/groups/{uuid}/remove_user/  {pk}                                   (remove_user_from_group)
//   POST  /core/users/{pk}/recovery/ {token_duration}  → {link}                    (reset_user_password;
//         setzt einen Wiederherstellungs-Ablauf an der Brand voraus, sonst 400 „No recovery flow set.“)
//   DELETE /core/authenticated_sessions/bulk_delete/?user_pks={pk}  → {deleted}    (delete_authenticatedsession;
//         Authentik 2026.8.3 authentik/core/api/authenticated_sessions.py: filter_backends=[], löscht je
//         Sitzung einzeln → pre_delete-Signal outpost_logout_revoke → outpost_session_end an alle Outposts
//         (event.session.end, sid = sha256(Sitzungsschlüssel)); der Proxy-Outpost meldet die Sitzungen
//         mit diesem sid ab (internal/outpost/proxyv2/ws.go). Zusätzlich löscht oauth2 die Access-Tokens.)
"use strict";

const { modulesFromGroups, PREFIX, ADMIN_GROUP } = require("./modules");
const { isInternalAccount } = require("./rules");

function createDirectory({ client, cacheMs = 60 * 1000, now = () => Date.now() } = {}) {
  if (!client) throw new Error("createDirectory: client fehlt");
  let groupCache = null; // {at, list}
  const superCache = new Map(); // username → {at, value}

  function invalidate() {
    groupCache = null;
    superCache.clear();
  }

  async function groups() {
    if (groupCache && now() - groupCache.at < cacheMs) return groupCache.list;
    const raw = await client.listAll("/core/groups/", { include_users: "false", include_children: "false", include_parents: "false" });
    const list = raw.map((g) => ({ pk: g.pk, name: g.name, superuser: Boolean(g.is_superuser) }));
    groupCache = { at: now(), list };
    return list;
  }

  async function modules() {
    return modulesFromGroups(await groups());
  }

  async function adminGroup() {
    return (await groups()).find((g) => g.name === ADMIN_GROUP) || null;
  }

  function mapUser(u, groupsByPk) {
    const names = (u.groups || []).map((pk) => (groupsByPk.get(pk) || {}).name).filter(Boolean);
    return {
      pk: u.pk,
      // Authentik-UID (SHA-256-Hex je Nutzer): dieselbe Kennung, die Caddy als X-Authentik-Uid an
      // die Apps weitergibt — doku leitet daraus den MeshCentral-Benutzer ab.
      uid: u.uid || "",
      username: u.username,
      name: u.name || "",
      email: u.email || "",
      active: Boolean(u.is_active),
      lastLogin: u.last_login || null,
      superuser: Boolean(u.is_superuser),
      admin: names.includes(ADMIN_GROUP),
      modules: names.filter((n) => n.startsWith(PREFIX)).map((n) => n.slice(PREFIX.length)).sort(),
      type: u.type || "internal",
      internal: isInternalAccount(u),
    };
  }

  async function groupsByPk() {
    return new Map((await groups()).map((g) => [g.pk, g]));
  }

  async function listUsers({ includeInternal = false } = {}) {
    const [raw, byPk] = await Promise.all([
      client.listAll("/core/users/", { include_groups: "false", include_roles: "false", ordering: "username" }),
      groupsByPk(),
    ]);
    return raw.map((u) => mapUser(u, byPk)).filter((u) => includeInternal || !u.internal);
  }

  async function getUser(pk) {
    const [raw, byPk] = await Promise.all([
      client.request("GET", `/core/users/${encodeURIComponent(pk)}/?include_groups=false&include_roles=false`),
      groupsByPk(),
    ]);
    return mapUser(raw, byPk);
  }

  async function findByUsername(username) {
    const qs = new URLSearchParams({ username, include_groups: "false", include_roles: "false" });
    const data = await client.request("GET", `/core/users/?${qs}`);
    const hit = ((data && data.results) || []).find((u) => u.username === username);
    if (!hit) return null;
    return mapUser(hit, await groupsByPk());
  }

  // Für die Admin-Prüfung des angemeldeten Nutzers (Vertrag 1: „is_superuser, gecacht“).
  // Fehler → false (lieber keine Admin-Rechte als falsche).
  async function isSuperuser(username) {
    if (!username) return false;
    const hit = superCache.get(username);
    if (hit && now() - hit.at < cacheMs) return hit.value;
    let value = false;
    try {
      const u = await findByUsername(username);
      value = Boolean(u && u.active && u.superuser);
    } catch {
      value = false;
    }
    superCache.set(username, { at: now(), value });
    return value;
  }

  async function activeAdminCount() {
    const qs = new URLSearchParams({ groups_by_name: ADMIN_GROUP, is_active: "true", page_size: "1", include_groups: "false", include_roles: "false" });
    const data = await client.request("GET", `/core/users/?${qs}`);
    if (data && data.pagination && typeof data.pagination.count === "number") return data.pagination.count;
    return ((data && data.results) || []).length;
  }

  async function createUser({ username, name, email, groupPks }) {
    const created = await client.request("POST", "/core/users/", {
      username,
      name,
      email,
      is_active: true,
      type: "internal",
      path: "users",
      groups: groupPks || [],
    });
    superCache.delete(username);
    return mapUser(created, await groupsByPk());
  }

  async function updateUser(pk, patch) {
    const body = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.email !== undefined) body.email = patch.email;
    if (patch.active !== undefined) body.is_active = patch.active;
    const updated = await client.request("PATCH", `/core/users/${encodeURIComponent(pk)}/`, body);
    superCache.clear();
    return mapUser(updated, await groupsByPk());
  }

  async function addToGroup(groupPk, userPk) {
    await client.request("POST", `/core/groups/${encodeURIComponent(groupPk)}/add_user/`, { pk: userPk });
    superCache.clear();
  }

  async function removeFromGroup(groupPk, userPk) {
    await client.request("POST", `/core/groups/${encodeURIComponent(groupPk)}/remove_user/`, { pk: userPk });
    superCache.clear();
  }

  // token_duration im Authentik-Format „days=7“ / „hours=24“.
  async function recoveryLink(pk, tokenDuration) {
    const data = await client.request("POST", `/core/users/${encodeURIComponent(pk)}/recovery/`, {
      token_duration: tokenDuration,
    });
    if (!data || typeof data.link !== "string") throw new Error("Authentik lieferte keinen Link.");
    return client.publicLink(data.link);
  }

  // Alle laufenden Authentik-Sitzungen eines Nutzers beenden (Rechte-Entzug, Deaktivierung): die
  // Outposts melden die daraus entstandenen App-Sitzungen ab, beim nächsten Aufruf meldet sich der
  // Nutzer neu an und bekommt die aktuellen Gruppen. → Anzahl beendeter Sitzungen.
  async function endSessions(userPk) {
    const qs = new URLSearchParams({ user_pks: String(userPk) });
    const data = await client.request("DELETE", `/core/authenticated_sessions/bulk_delete/?${qs}`);
    return data && Number.isFinite(data.deleted) ? data.deleted : 0;
  }

  // Für den Benachrichtigungsdienst (Vertrag 5.3): aktive Mitglieder einer Gruppe mit E-Mail.
  async function usersInGroup(name) {
    const raw = await client.listAll("/core/users/", {
      groups_by_name: name,
      is_active: "true",
      include_groups: "false",
      include_roles: "false",
    });
    return raw.filter((u) => !isInternalAccount(u)).map((u) => ({ username: u.username, uid: u.uid || "", name: u.name || "", email: u.email || "" }));
  }

  return {
    configured: () => client.configured(),
    invalidate,
    groups,
    modules,
    adminGroup,
    listUsers,
    getUser,
    findByUsername,
    isSuperuser,
    activeAdminCount,
    createUser,
    updateUser,
    addToGroup,
    removeFromGroup,
    recoveryLink,
    endSessions,
    usersInGroup,
  };
}

module.exports = { createDirectory };
