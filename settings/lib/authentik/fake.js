// Authentik-Attrappe für Tests und die lokale Oberflächenprüfung (dev-proxy).
// Bildet nur die Endpunkte nach, die lib/authentik/directory.js benutzt — mit denselben
// Rechteprüfungen wie Authentik 2026.5.7 (Codenamen siehe authentik/blueprints/
// settings-service-account.yaml), damit ein fehlendes Recht im Blueprint hier auffällt.
//
//   const fake = createFakeAuthentik({ token: "t" });
//   const server = await fake.listen(3522);
//   … AUTHENTIK_API_URL=http://127.0.0.1:3522 AUTHENTIK_SETTINGS_TOKEN=t
//
// Direkt starten (Demo-Daten): node lib/authentik/fake.js [port] [token]
"use strict";

const http = require("http");

const ALL_PERMS = [
  "authentik_core.view_user",
  "authentik_core.add_user",
  "authentik_core.change_user",
  "authentik_core.reset_user_password",
  "authentik_core.view_group",
  "authentik_core.add_user_to_group",
  "authentik_core.remove_user_from_group",
  "authentik_core.enable_group_superuser",
  "authentik_core.delete_authenticatedsession",
];

function demoData() {
  const groups = [
    { pk: "g-admins", name: "admins", is_superuser: true },
    ...["customers", "tickets", "doku", "know", "status", "share", "pass", "lookup"].map((s) => ({
      pk: `g-${s}`,
      name: `tool-${s}`,
      is_superuser: false,
    })),
    { pk: "g-other", name: "authentik Read-only", is_superuser: false },
  ];
  const users = [
    { pk: 1, username: "akadmin", name: "authentik Default Admin", email: "root@example.invalid", is_active: true, type: "internal", groups: ["g-admins"], last_login: "2026-09-20T08:00:00Z" },
    { pk: 2, username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.invalid", is_active: true, type: "internal", groups: ["g-admins", "g-tickets", "g-doku"], last_login: "2026-09-22T07:41:00Z" },
    { pk: 3, username: "b.keller", name: "Ben Keller", email: "b.keller@example.invalid", is_active: true, type: "internal", groups: ["g-tickets", "g-know"], last_login: "2026-09-21T15:02:00Z" },
    { pk: 4, username: "c.wagner", name: "Clara Wagner", email: "c.wagner@example.invalid", is_active: false, type: "internal", groups: ["g-doku"], last_login: null },
    { pk: 5, username: "svc-settings", name: "Einstellungen (Dienstkonto)", email: "", is_active: true, type: "service_account", groups: [], last_login: null },
    { pk: 6, username: "ak-outpost-1234", name: "Outpost", email: "", is_active: true, type: "internal_service_account", groups: [], last_login: null },
  ];
  // Laufende Anmeldungen (authentik_core.AuthenticatedSession), je Nutzer-pk.
  const sessions = [
    { uuid: "s-anna-1", user: 2 },
    { uuid: "s-ben-1", user: 3 },
    { uuid: "s-ben-2", user: 3 },
  ];
  return { groups, users, sessions };
}

function createFakeAuthentik({ token = "test-token", perms = ALL_PERMS, recoveryFlow = true, data = demoData() } = {}) {
  const state = {
    groups: data.groups.map((g) => ({ ...g })),
    users: data.users.map((u) => ({ ...u, groups: [...u.groups] })),
    sessions: (data.sessions || []).map((s) => ({ ...s })),
    perms: new Set(perms),
    recoveryFlow,
    requests: [],
    nextPk: 100,
    failNext: null, // {status, body} für die nächste Anfrage (Fehlerpfade testen)
  };

  const isSuper = (u) => u.groups.some((pk) => (state.groups.find((g) => g.pk === pk) || {}).is_superuser);
  const serialize = (u) => ({
    pk: u.pk,
    // Wie Authentik: SHA-256-Hex, hier aus dem pk abgeleitet (stabil je Nutzer).
    uid: require("crypto").createHash("sha256").update(`fake-${u.pk}`).digest("hex"),
    username: u.username,
    name: u.name,
    email: u.email,
    is_active: u.is_active,
    last_login: u.last_login,
    is_superuser: isSuper(u),
    groups: [...u.groups],
    type: u.type,
    path: "users",
  });

  function send(res, status, body) {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(text);
  }
  const noPerm = (res) => send(res, 403, { detail: "You do not have permission to perform this action." });

  function page(res, list, qs) {
    const size = Math.max(1, Math.min(100, Number(qs.get("page_size")) || 20));
    const pageNo = Math.max(1, Number(qs.get("page")) || 1);
    const start = (pageNo - 1) * size;
    const results = list.slice(start, start + size);
    const next = start + size < list.length ? pageNo + 1 : 0;
    send(res, 200, { pagination: { next, previous: pageNo > 1 ? pageNo - 1 : 0, count: list.length, current: pageNo }, results });
  }

  function handle(req, res, body) {
    const url = new URL(req.url, "http://fake");
    const qs = url.searchParams;
    const p = url.pathname.replace(/^\/api\/v3/, "");
    state.requests.push({ method: req.method, path: p, query: url.search, host: req.headers.host, proto: req.headers["x-forwarded-proto"], body });
    if (req.headers.authorization !== `Bearer ${token}`) return send(res, 403, { detail: "Authentication credentials were not provided." });
    if (state.failNext) {
      const f = state.failNext;
      state.failNext = null;
      return send(res, f.status, f.body);
    }
    const can = (perm) => state.perms.has(perm);
    let m;

    if (req.method === "GET" && p === "/core/groups/") {
      if (!can("authentik_core.view_group")) return page(res, [], qs);
      return page(res, state.groups.map((g) => ({ pk: g.pk, name: g.name, is_superuser: g.is_superuser })), qs);
    }
    if (req.method === "GET" && p === "/core/users/") {
      if (!can("authentik_core.view_user")) return page(res, [], qs);
      let list = state.users.slice().sort((a, b) => a.username.localeCompare(b.username));
      if (qs.get("username")) list = list.filter((u) => u.username === qs.get("username"));
      if (qs.get("is_active")) list = list.filter((u) => String(u.is_active) === qs.get("is_active"));
      if (qs.get("groups_by_name")) {
        const g = state.groups.find((x) => x.name === qs.get("groups_by_name"));
        list = g ? list.filter((u) => u.groups.includes(g.pk)) : [];
      }
      return page(res, list.map(serialize), qs);
    }
    if ((m = p.match(/^\/core\/users\/(\d+)\/$/))) {
      const u = state.users.find((x) => x.pk === Number(m[1]));
      if (!u || !can("authentik_core.view_user")) return send(res, 404, { detail: "Not found." });
      if (req.method === "GET") return send(res, 200, serialize(u));
      if (req.method === "PATCH") {
        if (!can("authentik_core.change_user")) return noPerm(res);
        if (u.type === "internal_service_account") return send(res, 400, { non_field_errors: ["Can't modify internal service account users"] });
        for (const k of ["name", "email", "is_active"]) if (body[k] !== undefined) u[k] = body[k];
        // Wie core/signals.py user_deactivated_delete_sessions.
        if (u.is_active === false) state.sessions = state.sessions.filter((s) => s.user !== u.pk);
        return send(res, 200, serialize(u));
      }
    }
    if (req.method === "POST" && p === "/core/users/") {
      if (!can("authentik_core.add_user")) return noPerm(res);
      if (state.users.some((u) => u.username === body.username)) return send(res, 400, { username: ["This field must be unique."] });
      const groups = body.groups || [];
      const addsSuper = groups.some((pk) => (state.groups.find((g) => g.pk === pk) || {}).is_superuser);
      if (addsSuper && !can("authentik_core.enable_group_superuser"))
        return send(res, 400, { groups: ["User does not have permission to add members to a superuser group."] });
      const u = { pk: state.nextPk++, username: body.username, name: body.name, email: body.email, is_active: body.is_active !== false, type: body.type || "internal", groups: [...groups], last_login: null };
      state.users.push(u);
      return send(res, 201, serialize(u));
    }
    if (req.method === "POST" && (m = p.match(/^\/core\/users\/(\d+)\/recovery\/$/))) {
      if (!can("authentik_core.reset_user_password")) return noPerm(res);
      const u = state.users.find((x) => x.pk === Number(m[1]));
      if (!u) return send(res, 404, { detail: "Not found." });
      if (!state.recoveryFlow) return send(res, 400, { non_field_errors: ["No recovery flow set."] });
      const host = req.headers.host;
      return send(res, 200, { link: `http://${host}/if/flow/stack-recovery/?flow_token=tok-${u.pk}-${Date.now()}` });
    }
    if (req.method === "POST" && (m = p.match(/^\/core\/groups\/([^/]+)\/(add_user|remove_user)\/$/))) {
      const g = state.groups.find((x) => x.pk === decodeURIComponent(m[1]));
      if (!g || !can("authentik_core.view_group")) return send(res, 404, { detail: "Not found." });
      const u = state.users.find((x) => x.pk === Number(body.pk));
      if (!u) return send(res, 404, { detail: "Not found." });
      if (m[2] === "add_user") {
        if (!can("authentik_core.add_user_to_group")) return noPerm(res);
        if (g.is_superuser && !u.groups.includes(g.pk) && !can("authentik_core.enable_group_superuser"))
          return send(res, 403, { detail: "User does not have permission to add members to a superuser group." });
        if (!u.groups.includes(g.pk)) u.groups.push(g.pk);
      } else {
        if (!can("authentik_core.remove_user_from_group")) return noPerm(res);
        u.groups = u.groups.filter((x) => x !== g.pk);
      }
      res.writeHead(204);
      return res.end();
    }
    // Wie AuthenticatedSessionViewSet.bulk_delete (2026.8): nur das globale Recht, Pflichtparameter
    // user_pks (Liste ganzer Zahlen), Antwort 200 {deleted}.
    if (req.method === "DELETE" && p === "/core/authenticated_sessions/bulk_delete/") {
      if (!can("authentik_core.delete_authenticatedsession")) return noPerm(res);
      const pks = qs.getAll("user_pks");
      if (!pks.length || pks.some((x) => !/^\d+$/.test(x))) return send(res, 400, { user_pks: ["This field is required."] });
      const wanted = new Set(pks.map(Number));
      const before = state.sessions.length;
      state.sessions = state.sessions.filter((s) => !wanted.has(s.user));
      return send(res, 200, { deleted: before - state.sessions.length });
    }
    send(res, 404, { detail: "Not found." });
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      } catch {
        return send(res, 400, { detail: "JSON parse error" });
      }
      handle(req, res, body);
    });
  });

  return {
    state,
    server,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createFakeAuthentik, demoData, ALL_PERMS };

if (require.main === module) {
  const port = Number(process.argv[2]) || 3529;
  const token = process.argv[3] || "dev-token";
  createFakeAuthentik({ token })
    .listen(port)
    // Den Token nicht ausgeben (no-secret-logging): er steht im Aufruf bzw. ist „dev-token".
    .then(() => console.log(`Authentik-Attrappe auf http://127.0.0.1:${port} (Token wie beim Aufruf, Vorgabe dev-token)`));
}
