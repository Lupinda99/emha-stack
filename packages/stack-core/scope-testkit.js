// Nur für Tests: Werkzeuge für die Kundenkreis-Matrix (Spec 2026-12-07 „Rechte je Kunde", Abschnitt 5).
// Je App ein scope-matrix.test.js; typischer Einsatz:
//
//   const kit = require("@emha/stack-core/scope-testkit");
//   const routes = kit.listRoutes(app);                       // Express-Router rekursiv auslesen
//   kit.assertScopeMapComplete(routes, scopeGuard, { samples: { uuid: "0000…" } });
//   const stub = kit.settingsStub({ app: "doku", centralA: "c-a" });   // settings liefert die 4 Konten
//   const res = await fetch(url, { headers: kit.headersFor("nurA") });
//   kit.assertNoMarker(await kit.capture(res), [markB]);
//   kit.assertSame404(await kit.capture(resFremd), await kit.capture(resUnbekannt));
//   stub.restore();
//
// Nur Node-Bordmittel (kein express nötig: gelesen wird die Struktur, die Express 4 aufbaut).
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const perms = require("./stack-perms");
const serviceAuth = require("./service-auth");
const { compileScopeMap, classifyRoute } = require("./stack-scope");

// --- Routen finden ------------------------------------------------------------------------------
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

// Mount-Pfad aus der RegExp einer Express-4-Schicht zurückgewinnen ("/api/rmm", "/api/c/:cid").
// null = nicht rückführbar.
// Nur Mounts aus TEXT-Pfaden enden auf die Express-Standardendung `\/?(?=\/|$)`; ein RegExp-Mount
// (`app.use(/^\/re/, r)`) übernimmt die RegExp unverändert und trifft auch `/rexyz/…` → null (Review N6).
const MOUNT_END = /\\\/\?\(\?=\\\/\|\$\)$/;
function mountPath(layer) {
  if (!layer.regexp || layer.regexp.fast_slash) return "";
  let src = layer.regexp.source;
  if (!src.startsWith("^") || !MOUNT_END.test(src)) return null;
  src = src.slice(1).replace(MOUNT_END, "");
  const keys = Array.isArray(layer.keys) ? [...layer.keys] : [];
  src = src.replace(/\(\?:\\\/\(\[\^\/\]\+\?\)\)(\?)?/g, (all, opt) => {
    const k = keys.shift();
    return k ? `/:${k.name}${opt ? "?" : ""}` : all;
  });
  src = src.replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, (all) => {
    const k = keys.shift();
    return k ? `:${k.name}` : all;
  });
  src = src.replace(/\\(.)/g, "$1");
  return /[()[\]*+?|^$\\]/.test(src) ? null : src;
}

function methodsOf(route) {
  const m = route.methods || {};
  if (m._all) return [...METHODS];
  return METHODS.filter((x) => m[x.toLowerCase()]);
}

const joinPath = (a, b) => (`${a}${b.startsWith("/") || !b ? b : `/${b}`}`.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1") || "/");

// Alle Routen eines Express-4-App- oder Router-Objekts, rekursiv über eingehängte Router.
// Ergebnis: [{ method, path, key: "GET /api/x/:id" }] (RegExp-Routen: path null, regexp gesetzt).
// Nicht rückführbare Einhängungen (eingehängte Express-Apps, RegExp-Mounts) stehen in
// `.unresolved`; mit { strict: true } (Vorgabe) wirft listRoutes dann — kein stilles Übersehen.
// Ebenso jede Middleware mit eigenem Mount-Pfad (`app.use("/files", handler)`, `express.static`
// unter einem Präfix, Proxys): sie beantwortet Anfragen ohne Route, die scope-map sieht sie nicht,
// und außerhalb von `covers` ließe der Riegel sie durch (Review M2). Bewusst geprüfte Präfixe
// stehen in `allowMiddleware` (Text = Mount-Pfad oder Präfix davon, oder RegExp über den Pfad).
function listRoutes(appOrRouter, { strict = true, allowMiddleware = [] } = {}) {
  const allowed = (p) => [].concat(allowMiddleware).some((a) => (a instanceof RegExp
    ? a.test(p)
    : p === String(a).replace(/\/+$/, "") || p.startsWith(`${String(a).replace(/\/+$/, "")}/`)));
  const root = appOrRouter && (appOrRouter._router || appOrRouter.router || appOrRouter);
  if (!root || !Array.isArray(root.stack)) throw new TypeError("scope-testkit: listRoutes braucht eine Express-App oder einen Router (mit .stack)");
  const out = [];
  const unresolved = [];
  const seen = new Set();
  (function walk(stack, base) {
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          for (const method of methodsOf(layer.route)) {
            const entry = p instanceof RegExp
              ? { method, path: null, regexp: base + p.source, key: `${method} ${base}${p}` }
              : { method, path: joinPath(base, String(p)), key: "" };
            if (!entry.key) entry.key = `${method} ${entry.path}`;
            if (!seen.has(entry.key)) { seen.add(entry.key); out.push(entry); }
          }
        }
        continue;
      }
      const isRouter = layer.handle && Array.isArray(layer.handle.stack);
      if (!isRouter) {
        const mp = mountPath(layer);
        if (layer.name === "mounted_app") {
          unresolved.push({ mount: mp == null ? String(layer.regexp) : joinPath(base, mp), reason: "eingehaengte Express-App" });
        } else if (mp == null) {
          unresolved.push({ mount: String(layer.regexp), reason: "Handler ohne Route (RegExp-Mount)" });
        } else if (mp !== "") {
          const full = joinPath(base, mp);
          if (!allowed(full)) unresolved.push({ mount: full, reason: `Handler ohne Route (${layer.name || "anonym"}) — in die scope-map aufnehmen und per allowMiddleware freigeben` });
        }
        continue;
      }
      const mp = mountPath(layer);
      if (mp == null) { unresolved.push({ mount: String(layer.regexp), reason: "Mount-Pfad nicht rueckfuehrbar" }); continue; }
      walk(layer.handle.stack, joinPath(base, mp).replace(/\/$/, ""));
    }
  })(root.stack, "");
  out.unresolved = unresolved;
  if (strict && unresolved.length) {
    throw new Error(`scope-testkit: nicht auslesbare Einhängungen: ${unresolved.map((u) => `${u.mount} (${u.reason})`).join("; ")} — Router direkt übergeben oder { strict: false }`);
  }
  return out;
}

// Musterpfad → Beispielpfad: jeder Parameter bekommt samples[name] oder "1"; "*" wird "x".
function samplePath(pattern, samples = {}) {
  return String(pattern)
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?\??/g, (_, name) => encodeURIComponent(String(samples[name] ?? "1")))
    .replace(/\*/g, "x");
}

// --- Vollständigkeit der scope-map --------------------------------------------------------------
function compiledOf(mapOrGuard) {
  if (typeof mapOrGuard === "function" && Array.isArray(mapOrGuard.rules)) return mapOrGuard.rules;
  return compileScopeMap(mapOrGuard);
}

// Ordnet jede Route über denselben Abgleich wie der Riegel ein. `samples`: Werte je Parametername;
// `paths`: Beispielpfad je Routen-Schlüssel (für RegExp-Routen oder Sonderfälle).
// Liefert { classified: [{ key, cls, rule, path }], missing: [key], unused: [Regel-Label],
//           shadowed: [{ rule, by, path }] }.
// `shadowed` (Review N7): eine kunde-Regel, die für einen Pfad passen würde, aber von einer FRÜHEREN
// Regel anderer Klasse verdeckt wird (erste passende Regel gilt) — geprüft an jeder Route und am
// Beispielpfad jeder kunde-Regel mit Text-Pfad.
function checkScopeMap(routes, mapOrGuard, { samples = {}, paths = {} } = {}) {
  const compiled = compiledOf(mapOrGuard);
  const used = new Set();
  const classified = [];
  const missing = [];
  const shadowed = [];
  const shadowSeen = new Set();
  const checkShadow = (method, p) => {
    const first = classifyRoute(compiled, method, p);
    if (!first || first.cls === "kunde") return;
    const later = compiled.find((c) => c.index > first.index && c.cls === "kunde" && c.methodOk(method === "HEAD" ? "GET" : method) && c.re.test(p.replace(/\/+$/, "") || "/"));
    if (!later) return;
    const k = `${later.index}|${first.index}`;
    if (shadowSeen.has(k)) return;
    shadowSeen.add(k);
    shadowed.push({ rule: later.label, by: first.label, path: `${method} ${p}` });
  };
  for (const r of routes) {
    const p = paths[r.key] || (r.path == null ? null : samplePath(r.path, samples));
    const hit = p == null ? null : classifyRoute(compiled, r.method, p);
    if (!hit) { missing.push(r.key); continue; }
    used.add(hit.index);
    classified.push({ key: r.key, cls: hit.cls, rule: hit.label, path: p });
    checkShadow(r.method, p);
  }
  for (const c of compiled) {
    if (c.cls !== "kunde" || typeof c.rule.path !== "string") continue;
    const p = samplePath(c.rule.path, samples);
    for (const m of METHODS) if (c.methodOk(m)) checkShadow(m, p);
  }
  const unused = compiled.filter((c) => !used.has(c.index)).map((c) => c.label);
  return { classified, missing, unused, shadowed };
}

// noUnused (Vorgabe AN, Review N7): eine Regel, die keine Route trifft, ist meist ein Tippfehler —
// oder eine verdeckte Regel. Abschalten nur mit Begründung ({ noUnused: false }).
// Verdeckte kunde-Regeln werden gemeldet (console.warn bzw. opts.onWarn(text)), nicht geworfen.
function assertScopeMapComplete(routes, mapOrGuard, opts = {}) {
  const { missing, unused, classified, shadowed } = checkScopeMap(routes, mapOrGuard, opts);
  assert.deepEqual(missing, [], `Routen ohne Eintrag in der scope-map (für beschränkte Konten 404):\n  ${missing.join("\n  ")}`);
  if (opts.noUnused !== false) assert.deepEqual(unused, [], `Regeln der scope-map, die keine Route treffen:\n  ${unused.join("\n  ")}`);
  if (shadowed.length) {
    const warn = typeof opts.onWarn === "function" ? opts.onWarn : (t) => console.warn(t);
    warn(`scope-testkit: kunde-Regeln von früheren Regeln anderer Klasse verdeckt (erste passende gilt):\n  ${shadowed.map((s) => `${s.rule} ← verdeckt von ${s.by} (${s.path})`).join("\n  ")}`);
  }
  return classified;
}

// --- Konten -------------------------------------------------------------------------------------
// Die vier Konten der Matrix (5.3). Superuser über die Gruppe "admins".
const ACCOUNTS = Object.freeze({
  leer: Object.freeze({ username: "scope-leer", groups: Object.freeze(["tool-test"]) }),
  nurA: Object.freeze({ username: "scope-nur-a", groups: Object.freeze(["tool-test"]) }),
  unbeschraenkt: Object.freeze({ username: "scope-alle", groups: Object.freeze(["tool-test"]) }),
  superuser: Object.freeze({ username: "scope-admin", groups: Object.freeze(["admins", "tool-test"]) }),
});

const accountOf = (a) => (typeof a === "string" ? ACCOUNTS[a] : a);

// Kundenkreis (Form wie settings ihn liefert) je Benutzername. `centralA`: zentrale ID von Kunde A
// (oder Liste). `extra`: weitere { username: scope }.
function accountScopes(centralA, extra = {}) {
  const a = [].concat(centralA).map(String);
  return {
    [ACCOUNTS.leer.username]: { mode: "beschraenkt", customers: [], locations: {} },
    [ACCOUNTS.nurA.username]: { mode: "beschraenkt", customers: a, locations: {} },
    [ACCOUNTS.unbeschraenkt.username]: { mode: "alle", customers: [], locations: {} },
    [ACCOUNTS.superuser.username]: { mode: "alle", customers: [], locations: {} },
    ...extra,
  };
}

// Ersatz für stack-perms.permissionsFor (Option `permissionsFor` von createScope/scopeLock).
// Unbekannte Benutzer bekommen keine scope (→ „beschränkt, leer", wenn nicht off).
function permissionsStub(centralA, { permissions = perms.ALL_KEYS, extra = {} } = {}) {
  const scopes = accountScopes(centralA, extra);
  return async (username) => {
    const raw = Object.prototype.hasOwnProperty.call(scopes, username) ? scopes[username] : undefined;
    return { source: "rollen", roles: [], permissions: new Set(permissions), scope: perms.effectiveScope({ scope: raw }) };
  };
}

// Ersetzt globalThis.fetch für GET {SETTINGS_URL}/api/internal/permissions?user= — damit läuft der
// ECHTE Weg (stack-perms, Cache, Normalisierung) in der App unter Test. Alles andere geht an das
// ursprüngliche fetch. `scopes`: { username: rohe scope | undefined (Feld fehlt) }.
function settingsStub({ app, centralA, scopes, permissions = perms.ALL_KEYS, extra = {} } = {}) {
  if (!serviceAuth.canCall("settings")) {
    if (!app) throw new Error("scope-testkit: settingsStub braucht { app } oder eingerichtete Dienst-Schlüssel");
    require("./service-auth-testkit").install(app);
  }
  const table = scopes || accountScopes(centralA, extra);
  const original = globalThis.fetch;
  const calls = [];
  const requests = []; // [{ user, uid|null }]
  globalThis.fetch = async (url, init) => {
    const u = String(url && url.url ? url.url : url);
    const m = /\/api\/internal\/permissions\?user=([^&]*)/.exec(u);
    if (!m) return original(url, init);
    const user = decodeURIComponent(m[1]);
    const um = /[?&]uid=([^&]*)/.exec(u);
    calls.push(user);
    requests.push({ user, uid: um ? decodeURIComponent(um[1]) : null });
    const body = { source: "rollen", roles: [], permissions: [...permissions] };
    if (Object.prototype.hasOwnProperty.call(table, user) && table[user] !== undefined) body.scope = table[user];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  perms.clearCache();
  return {
    calls,
    requests,
    set(user, scope) { table[user] = scope; perms.clearCache(); },
    restore() { globalThis.fetch = original; perms.clearCache(); },
  };
}

// Authentik-Kopfzeilen eines Kontos (wie Caddy sie durchreicht).
function headersFor(account, more = {}) {
  const a = accountOf(account);
  if (!a) throw new Error(`scope-testkit: unbekanntes Konto ${account}`);
  return { "X-Authentik-Username": a.username, "X-Authentik-Groups": (a.groups || []).join("|"), ...more };
}

// --- Markierungen (5.3 „liste") -----------------------------------------------------------------
// Eindeutige, rein alphanumerische Markierung (übersteht JSON, CSV, URL-Kodierung).
function marker(label = "B") {
  return `SCOPEMARK${String(label).toUpperCase().replace(/[^A-Z0-9]/g, "")}${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function unzipText(buf, depth = 0) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return buf.toString("latin1");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const parts = [];
  for (let n = 0; n < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n += 1) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    parts.push(buf.toString("utf8", p + 46, p + 46 + nlen));
    if (local + 30 <= buf.length && buf.readUInt32LE(local) === 0x04034b50) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + csize);
      let data = raw;
      try { if (method === 8) data = zlib.inflateRawSync(raw); } catch { data = raw; }
      parts.push(bodyText(data, depth + 1));
    }
    p += 46 + nlen + elen + clen;
  }
  return parts.join("\n");
}

function pdfText(buf) {
  const src = buf.toString("latin1");
  const parts = [src];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const end = src.indexOf("endstream", start);
    if (end < 0) break;
    const raw = buf.subarray(start, end);
    let data;
    try { data = zlib.inflateSync(raw); } catch { data = raw; }
    const s = data.toString("latin1");
    parts.push(s);
    for (const h of s.matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
      const hex = h[1].replace(/\s+/g, "");
      if (hex.length % 2 === 0) parts.push(Buffer.from(hex, "hex").toString("latin1"));
    }
    for (const l of s.matchAll(/\(((?:\\.|[^\\)])*)\)/g)) parts.push(l[1].replace(/\\(.)/g, "$1"));
    re.lastIndex = end;
  }
  return parts.join("\n");
}

// Text einer Antwort zum Durchsuchen: JSON/Text direkt, ZIP mit Dateinamen und entpacktem Inhalt
// (auch verschachtelt), PDF mit entpackten Inhaltsströmen samt Hex- und Klammer-Strings.
function bodyText(body, depth = 0) {
  if (body == null) return "";
  if (typeof body === "string") return body;
  if (body && typeof body === "object" && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
    if ("body" in body && "status" in body) return bodyText(body.body, depth); // capture()-Ergebnis
    return JSON.stringify(body);
  }
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (depth < 3 && buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return unzipText(buf, depth);
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return pdfText(buf);
  return buf.toString("utf8");
}

function markersIn(body, markers) {
  const text = bodyText(body);
  return [].concat(markers).filter((mk) => text.includes(mk));
}

function assertNoMarker(body, markers, message) {
  const found = markersIn(body, markers);
  assert.deepEqual(found, [], message || `Antwort enthält Daten eines fremden Kunden (Markierung ${found.join(", ")})`);
}

// --- Antworten vergleichen (5.3 „byte-gleich") --------------------------------------------------
async function capture(res) {
  const body = Buffer.from(await res.arrayBuffer());
  const headers = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  return { status: res.status, headers, body };
}

const DEFAULT_IGNORED = ["date", "connection", "keep-alive", "transfer-encoding"];
function assertSame404(a, b, { ignoreHeaders = [] } = {}) {
  const ignore = new Set([...DEFAULT_IGNORED, ...ignoreHeaders].map((h) => h.toLowerCase()));
  const strip = (h) => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), String(v)]).filter(([k]) => !ignore.has(k)).sort(([x], [y]) => (x < y ? -1 : 1)));
  assert.equal(a.status, 404, `erwartet 404, bekommen ${a.status}`);
  assert.equal(b.status, 404, `Vergleichsantwort: erwartet 404, bekommen ${b.status}`);
  assert.deepEqual(strip(a.headers), strip(b.headers), "404 unterscheidet sich in den Kopfzeilen");
  assert.ok(Buffer.from(a.body || "").equals(Buffer.from(b.body || "")), `404 unterscheidet sich im Inhalt: ${String(a.body)} ≠ ${String(b.body)}`);
}

// --- Middleware ohne Server ausführen -----------------------------------------------------------
// Liefert { next: true, err } wenn durchgelassen, sonst { status, headers, body (Buffer), json }.
function runMiddleware(mw, { method = "GET", path = "/", headers = {}, props = {} } = {}) {
  return new Promise((resolve) => {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const req = { method, path, baseUrl: "", url: path, originalUrl: path, headers: lower, get: (n) => lower[String(n).toLowerCase()], header: (n) => lower[String(n).toLowerCase()], ...props };
    const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
    const res = {
      headersSent: false,
      statusCode: 200,
      status(code) { this.statusCode = code; out.status = code; return this; },
      set(k, v) { out.headers[String(k).toLowerCase()] = String(v); return this; },
      setHeader(k, v) { return this.set(k, v); },
      getHeader(k) { return out.headers[String(k).toLowerCase()]; },
      type(t) { return this.set("content-type", t); },
      json(obj) {
        if (!out.headers["content-type"]) this.set("content-type", "application/json; charset=utf-8");
        return this.send(JSON.stringify(obj));
      },
      send(b) {
        out.body = Buffer.isBuffer(b) ? b : Buffer.from(b == null ? "" : String(b));
        return this.end();
      },
      end() {
        this.headersSent = true;
        try { out.json = JSON.parse(out.body.toString("utf8")); } catch { /* kein JSON */ }
        resolve({ ...out, req });
        return this;
      },
    };
    try {
      // headers: was die Middleware vor next() an der Antwort gesetzt hat (z. B. X-Scope-Locked).
      mw(req, res, (err) => resolve({ next: true, err, req, headers: out.headers }));
    } catch (err) {
      resolve({ next: true, err, req });
    }
  });
}

module.exports = {
  listRoutes, mountPath, samplePath,
  checkScopeMap, assertScopeMapComplete,
  ACCOUNTS, accountScopes, permissionsStub, settingsStub, headersFor,
  marker, bodyText, markersIn, assertNoMarker,
  capture, assertSame404, runMiddleware,
};
