// API-Schlüssel der öffentlichen REST-API v1 (Welle 4, Paket „API und Webhooks", Migration 44).
//
// Grundsätze:
//   - Ein Schlüssel handelt IMMER im Namen seines Besitzers (= wer ihn angelegt hat). Wirksam ist
//     die Schnittmenge aus den Bereichen (Scopes) des Schlüssels und den Rechten des Besitzers aus
//     seinen Rollen in den Einstellungen (lib/stack-perms.js, fail-closed). Die Admin-Gruppe gilt
//     für Schlüssel NICHT: der Besitzer bekommt über die API höchstens seine Rollen- bzw.
//     Standardrechte (die Gruppenzugehörigkeit ist ohne Anmeldung nicht prüfbar).
//   - Gespeichert wird nur der SHA-256-Hash (256 Bit Zufall, kein Wörterbuchangriff möglich). Der
//     Klartext verlässt den Server genau einmal, in der Antwort auf das Anlegen.
//   - Format `sdk_<Kennung 12 hex>_<Geheimnis 43 base64url>`: die Kennung findet die Zeile, der
//     Hash wird danach zeitkonstant verglichen (crypto.timingSafeEqual).
//   - Deaktivierter Besitzer (Authentik) = Schlüssel ungültig. Geprüft über settings
//     /api/internal/user-security (60 s zwischengespeichert, fail-closed). Zusätzlich gilt ein
//     Schlüssel nur für das Konto, auf das seine owner_uid zeigt (Audit C21).
"use strict";
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");

const crypto = require("crypto");
const net = require("net");
const PERMS = require("@emha/stack-core/stack-perms");

const KEY_PREFIX = "sdk_";
const KEY_RE = /^sdk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

// Bereiche: Schlüssel, Klartext, welche Besitzer-Rechte für welche Aktion nötig sind (die Tabelle
// in lib/public-api.js nennt je Endpunkt Bereich + Recht). Reihenfolge = Anzeige in der Verwaltung.
const SCOPES = [
  { key: "tickets:read", label: "Tickets lesen", hint: "Liste, einzelne Tickets, Kommentare — nur, was der Besitzer sehen darf" },
  { key: "tickets:write", label: "Tickets anlegen und Status ändern", hint: "Braucht beim Besitzer „Tickets anlegen“ bzw. „Tickets bearbeiten“" },
  { key: "comments:write", label: "Kommentare schreiben", hint: "Braucht beim Besitzer „Kommentare und Antworten schreiben“" },
  { key: "time:write", label: "Zeiten erfassen", hint: "Braucht beim Besitzer „Tätigkeiten und Zeiten erfassen“" },
  { key: "customers:read", label: "Kunden lesen", hint: "Name, Kennung und offene Tickets aus dem Kundenstamm" },
  { key: "devices:read", label: "Geräte lesen (Grunddaten)", hint: "Name, Art, Standort aus der Dokumentation — nie Zugangsdaten" },
  { key: "devices:details", label: "Geräte: Seriennummer und IP-Adresse", hint: "Nur zusammen mit „Geräte lesen“" },
  // RMM (Paket api-rmm): Rechte des Besitzers wie in der Oberfläche; Notaus, Richtlinie, Vorfall-Modus,
  // Feature-Flags und Bedenkzeit gelten genauso (doku entscheidet).
  { key: "rmm:read", label: "RMM lesen", hint: "Inventar, Software, Richtlinie, Alarme, Skripte, Befehle, Jobs — braucht beim Besitzer „RMM ansehen“" },
  { key: "rmm:alerts", label: "RMM: Alarme quittieren und auflösen", hint: "Braucht beim Besitzer „Alarme bestätigen“" },
  { key: "rmm:actions", label: "RMM: Befehle am Gerät", hint: "Neustart, Herunterfahren, Wecken, Updates, Inventar, Dienst — je Befehl das Recht des Besitzers; nur zusammen mit „Geräte lesen“" },
  { key: "rmm:jobs", label: "RMM: Jobläufe starten", hint: "Höchstens 50 Geräte je Lauf; braucht beim Besitzer „Jobs und Massenaktionen“" },
  { key: "rmm:scripts", label: "RMM: Skripte aus der Bibliothek ausführen", hint: "Braucht beim Besitzer „Skripte ausführen“; nur zusammen mit „Geräte lesen“" },
];
// Bereiche, die an einem Gerät handeln, brauchen „Geräte lesen“ (die Geräte-Unterrouten tun es auch).
const NEEDS_DEVICES_READ = ["devices:details", "rmm:actions", "rmm:scripts"];
const SCOPE_KEYS = SCOPES.map((s) => s.key);

const LIMITS = { name: 80, ipEntries: 20, ipEntry: 64 };

function newKey() {
  const publicId = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(32).toString("base64url");
  return { key: `${KEY_PREFIX}${publicId}_${secret}`, publicId };
}
function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}
function keyHint(key) {
  return `${key.slice(0, KEY_PREFIX.length + 12)}…${key.slice(-4)}`;
}
// Zeitkonstanter Vergleich zweier Hex-Hashes gleicher Länge.
function sameHash(a, b) {
  const x = Buffer.from(String(a || ""), "utf8");
  const y = Buffer.from(String(b || ""), "utf8");
  if (x.length !== y.length || x.length === 0) return false;
  return crypto.timingSafeEqual(x, y);
}

// --- IP-Freigaben: einzelne Adressen oder CIDR (IPv4 und IPv6) ------------------------------------
function ipv6Words(a) {
  let s = String(a).split("%")[0].toLowerCase();
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    s = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const words = [...head, ...Array(fill).fill("0"), ...tail].map((w) => parseInt(w, 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null;
}
// Adresse als Bit-Array (IPv4 32, IPv6 128). IPv4-mapped IPv6 (::ffff:a.b.c.d) gilt als IPv4.
function ipBits(ip) {
  let s = String(ip || "").trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (mapped) s = mapped[1];
  if (net.isIPv4(s)) return { v: 4, bits: s.split(".").map(Number).flatMap((o) => [...Array(8)].map((_, i) => (o >> (7 - i)) & 1)) };
  if (net.isIPv6(s)) {
    const w = ipv6Words(s);
    if (!w) return null;
    return { v: 6, bits: w.flatMap((x) => [...Array(16)].map((_, i) => (x >> (15 - i)) & 1)) };
  }
  return null;
}
function parseIpEntry(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > LIMITS.ipEntry) return null;
  const [addr, prefixRaw, extra] = s.split("/");
  if (extra !== undefined) return null;
  const parsed = ipBits(addr);
  if (!parsed) return null;
  const max = parsed.v === 4 ? 32 : 128;
  let prefix = max;
  if (prefixRaw !== undefined) {
    if (!/^\d{1,3}$/.test(prefixRaw)) return null;
    prefix = Number(prefixRaw);
    if (prefix < 0 || prefix > max) return null;
  }
  return { v: parsed.v, bits: parsed.bits, prefix, text: prefixRaw !== undefined ? `${addr}/${prefix}` : addr };
}
function ipAllowed(list, ip) {
  if (!Array.isArray(list) || list.length === 0) return true;
  const who = ipBits(ip);
  if (!who) return false;
  for (const raw of list) {
    const e = parseIpEntry(raw);
    if (!e || e.v !== who.v) continue;
    let ok = true;
    for (let i = 0; i < e.prefix; i++) if (e.bits[i] !== who.bits[i]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

// --- Prüfung der Eingaben (eigener, ablehnender Schritt vor dem Speichern) -------------------------
function validateKeyInput(body, now = Date.now()) {
  const b = body && typeof body === "object" ? body : {};
  const name = String(b.name == null ? "" : b.name).trim().replace(/\s+/g, " ");
  if (!name) return { error: "Name: erforderlich." };
  if (name.length > LIMITS.name) return { error: `Name: höchstens ${LIMITS.name} Zeichen.` };
  if (!Array.isArray(b.scopes) || b.scopes.length === 0) return { error: "Bereiche: mindestens einen Bereich wählen." };
  const scopes = [];
  for (const s of b.scopes) {
    if (!SCOPE_KEYS.includes(s)) return { error: `Bereiche: unbekannter Bereich „${String(s).slice(0, 40)}“.` };
    if (!scopes.includes(s)) scopes.push(s);
  }
  for (const s of NEEDS_DEVICES_READ) {
    if (scopes.includes(s) && !scopes.includes("devices:read")) {
      return { error: `Bereiche: „${SCOPES.find((x) => x.key === s).label.replace(/^Geräte: /, "")}“ nur zusammen mit „Geräte lesen“.` };
    }
  }
  let expiresAt = null;
  if (b.expiresAt != null && b.expiresAt !== "") {
    const s = String(b.expiresAt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { error: "Ablaufdatum: als JJJJ-MM-TT angeben." };
    // Gültig bis einschließlich dieses Tages (Serverzeit, Ende des Tages).
    const t = new Date(`${s}T23:59:59`).getTime();
    if (!Number.isFinite(t)) return { error: "Ablaufdatum: ungültiges Datum." };
    if (t <= now) return { error: "Ablaufdatum: muss in der Zukunft liegen." };
    if (t > now + 3 * 366 * 24 * 3600 * 1000) return { error: "Ablaufdatum: höchstens drei Jahre im Voraus." };
    expiresAt = t;
  }
  const rawList = Array.isArray(b.ipAllowlist)
    ? b.ipAllowlist
    : String(b.ipAllowlist == null ? "" : b.ipAllowlist).split(/[\s,;]+/);
  const ips = [];
  for (const raw of rawList) {
    const s = String(raw || "").trim();
    if (!s) continue;
    const e = parseIpEntry(s);
    if (!e) return { error: `IP-Freigaben: „${s.slice(0, 64)}“ ist keine IP-Adresse oder kein Netz (z. B. 203.0.113.7 oder 203.0.113.0/24).` };
    if (!ips.includes(e.text)) ips.push(e.text);
  }
  if (ips.length > LIMITS.ipEntries) return { error: `IP-Freigaben: höchstens ${LIMITS.ipEntries} Einträge.` };
  return { value: { name, scopes, expiresAt, ipAllowlist: ips } };
}

function parseList(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function keyState(row, now = Date.now()) {
  if (row.revoked_at) return "widerrufen";
  if (row.expires_at && row.expires_at <= now) return "abgelaufen";
  return "aktiv";
}

function describe(row, now = Date.now()) {
  return {
    id: row.id,
    name: row.name,
    keyHint: row.key_hint,
    owner: row.owner,
    ownerName: row.owner_name || row.owner,
    scopes: parseList(row.scopes_json),
    ipAllowlist: parseList(row.ip_allowlist_json),
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    revokedBy: row.revoked_by || null,
    state: keyState(row, now),
    demo: !!row.demo,
    createdBy: row.created_by,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || null,
    lastUsedIp: row.last_used_ip || null,
  };
}

// --- Rate-Limit (Festfenster, im Speicher) ---------------------------------------------------------
function createLimiter({ max, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    // { ok, remaining, retryAfter (s) }
    hit(key) {
      const t = now();
      let e = hits.get(key);
      if (!e || e.resetAt <= t) {
        e = { count: 0, resetAt: t + windowMs };
        hits.set(key, e);
        if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
      }
      e.count += 1;
      return { ok: e.count <= max, remaining: Math.max(0, max - e.count), retryAfter: Math.max(1, Math.ceil((e.resetAt - t) / 1000)), limit: max };
    },
  };
}

// --- Besitzer aktiv? (settings → Authentik) -------------------------------------------------------
// ownerActive(username) → true/false oder null (= unbekannt: settings nicht erreichbar und keine
// frische Antwort). Webhooks benutzen nur diese Form.
//
// ownerActive.check(username, expectedUid) → { state, uid } für API-Schlüssel (Audit C21):
//   state "active" | "inactive" | "replaced" | "unknown"; uid = heutige Authentik-uid des Kontos
//   (oder null, wenn settings keine liefert). "replaced": der Schlüssel trägt eine uid, das heutige
//   Konto dieses Benutzernamens eine andere — der Name wurde neu vergeben, der Schlüssel gilt nicht.
//   Ohne gespeicherte uid (Altschlüssel) oder ohne uid von settings wird nur `active` geprüft.
// Authentik-uid: SHA-256-Hex (64 Zeichen); bewusst etwas weiter gefasst, unverändert verglichen.
const UID_RE = /^[0-9A-Za-z_-]{16,128}$/;
function normUid(v) {
  const s = String(v == null ? "" : v).trim();
  return UID_RE.test(s) ? s : null;
}
function createOwnerCheck({ fetchImpl, now = () => Date.now() } = {}) {
  const cache = new Map();
  const FRESH = 60 * 1000;
  const STALE = PERMS.CACHE_MAX_AGE_MS;
  // → { active, uid } oder null (unbekannt).
  async function account(user) {
    if (!canCall("settings")) return PERMS.strictMode() ? null : { active: true, uid: null };
    const hit = cache.get(user);
    if (hit && now() - hit.at < FRESH) return hit;
    const base = String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "");
    const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    try {
      const res = await serviceFetch("settings", `${base}/api/internal/user-security?user=${encodeURIComponent(user)}`, {
        fetch: doFetch,
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(3000),
      });
      let active;
      let uid = null;
      if (res.status === 404) active = false;
      else if (!res.ok) throw new Error(`http-${res.status}`);
      else {
        const data = await res.json();
        active = data && data.active === true;
        uid = normUid(data && data.uid);
      }
      const entry = { at: now(), active, uid };
      cache.set(user, entry);
      return entry;
    } catch {
      if (hit && now() - hit.at < STALE) return hit;
      return null;
    }
  }
  async function ownerActive(username) {
    const user = String(username || "");
    if (!user) return false;
    const a = await account(user);
    return a ? a.active : null;
  }
  ownerActive.check = async function check(username, expectedUid) {
    const user = String(username || "");
    if (!user) return { state: "inactive", uid: null };
    const a = await account(user);
    if (!a) return { state: "unknown", uid: null };
    if (!a.active) return { state: "inactive", uid: a.uid };
    const want = normUid(expectedUid);
    if (want && a.uid && want !== a.uid) return { state: "replaced", uid: a.uid };
    return { state: "active", uid: a.uid };
  };
  return ownerActive;
}

// --- Datenbank ---------------------------------------------------------------------------------------
function createStore(db, { now = () => Date.now() } = {}) {
  const q = {
    byPublicId: db.prepare("SELECT * FROM api_keys WHERE public_id = ?"),
    byId: db.prepare("SELECT * FROM api_keys WHERE id = ?"),
    list: db.prepare("SELECT * FROM api_keys ORDER BY revoked_at IS NOT NULL, created_at DESC, id DESC"),
    touch: db.prepare("UPDATE api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ?"),
    audit: db.prepare("INSERT INTO api_audit (key_id, method, route, status, error_code, ip, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
  };

  // user.uid: Authentik-uid des Anlegenden (X-Authentik-Uid); fehlt sie, trägt der erste
  // erfolgreiche Abgleich sie nach (setOwnerUid).
  function create(value, user) {
    const { key, publicId } = newKey();
    const t = now();
    const info = db.prepare(
      `INSERT INTO api_keys (public_id, key_hash, key_hint, name, owner, owner_name, owner_uid, scopes_json, ip_allowlist_json, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(publicId, hashKey(key), keyHint(key), value.name, user.username, user.name || null, normUid(user.uid), JSON.stringify(value.scopes),
      JSON.stringify(value.ipAllowlist), value.expiresAt, user.username, t);
    return { id: Number(info.lastInsertRowid), apiKey: key };
  }

  // Nur nachtragen, nie überschreiben: eine einmal gespeicherte uid bleibt die Bindung.
  function setOwnerUid(id, uid) {
    const u = normUid(uid);
    if (!u) return false;
    return db.prepare("UPDATE api_keys SET owner_uid = ? WHERE id = ? AND owner_uid IS NULL").run(u, id).changes > 0;
  }

  function revoke(id, username) {
    const row = q.byId.get(id);
    if (!row) return { status: 404, error: "Schlüssel nicht gefunden" };
    if (row.revoked_at) return { ok: true, already: true };
    db.prepare("UPDATE api_keys SET revoked_at = ?, revoked_by = ? WHERE id = ?").run(now(), username || null, id);
    // Offene Idempotenz-Antworten gehören zu einem Schlüssel, den es nicht mehr gibt.
    db.prepare("DELETE FROM api_idempotency WHERE key_id = ?").run(id);
    return { ok: true };
  }

  // Nur widerrufene Schlüssel lassen sich löschen (die Liste bleibt sonst unbegrenzt); die Aufrufe
  // bleiben im Protokoll (key_id wird leer, ON DELETE SET NULL).
  function remove(id) {
    const row = q.byId.get(id);
    if (!row) return { status: 404, error: "Schlüssel nicht gefunden" };
    if (!row.revoked_at) return { status: 409, error: "Nur widerrufene Schlüssel lassen sich löschen. Widerrufe ihn zuerst." };
    db.prepare("DELETE FROM api_keys WHERE id = ?").run(id);
    return { ok: true };
  }

  // Liefert { row } oder { code } (unauthorized | expired | revoked) — der Aufrufer macht daraus
  // eine einheitliche 401 (welcher Fall es war, steht nur im Audit-Log).
  function lookup(given) {
    const m = KEY_RE.exec(String(given || "").trim());
    if (!m) return { code: "unauthorized" };
    const row = q.byPublicId.get(m[1]);
    // Auch ohne Treffer einmal hashen und vergleichen: die Antwortzeit verrät nicht, ob es die
    // Kennung gibt.
    const expected = row ? row.key_hash : "0".repeat(64);
    const ok = sameHash(hashKey(m[0]), expected);
    if (!row || !ok) return { code: "unauthorized" };
    if (row.revoked_at) return { code: "revoked", row };
    if (row.expires_at && row.expires_at <= now()) return { code: "expired", row };
    return { row };
  }

  function touch(id, ip) {
    q.touch.run(now(), ip ? String(ip).slice(0, 64) : null, id);
  }

  function audit({ keyId, method, route, status, errorCode, ip, durationMs }) {
    q.audit.run(keyId || null, String(method).slice(0, 10), String(route).slice(0, 120), status, errorCode || null, ip ? String(ip).slice(0, 64) : null,
      Number.isFinite(durationMs) ? Math.round(durationMs) : null, now());
  }

  function auditList({ keyId = null, limit = 50 } = {}) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = keyId
      ? db.prepare("SELECT a.*, k.name AS key_name FROM api_audit a LEFT JOIN api_keys k ON k.id = a.key_id WHERE a.key_id = ? ORDER BY a.id DESC LIMIT ?").all(keyId, n)
      : db.prepare("SELECT a.*, k.name AS key_name FROM api_audit a LEFT JOIN api_keys k ON k.id = a.key_id ORDER BY a.id DESC LIMIT ?").all(n);
    return rows.map((r) => ({
      id: r.id, keyId: r.key_id, keyName: r.key_name || null, method: r.method, route: r.route, status: r.status,
      errorCode: r.error_code, ip: r.ip, durationMs: r.duration_ms, at: r.created_at,
    }));
  }

  // Aufräumen: Audit 90 Tage, Idempotenz 24 Stunden.
  function prune() {
    const t = now();
    db.prepare("DELETE FROM api_audit WHERE created_at < ?").run(t - 90 * 24 * 3600 * 1000);
    db.prepare("DELETE FROM api_idempotency WHERE created_at < ?").run(t - 24 * 3600 * 1000);
  }

  // --- Idempotency-Key ---
  // begin(): { replay: {status, body} } | { conflict: "mismatch"|"in_progress" } | { fresh: true }
  function idemBegin(keyId, idemKey, requestHash) {
    const t = now();
    return db.transaction(() => {
      const row = db.prepare("SELECT * FROM api_idempotency WHERE key_id = ? AND idem_key = ?").get(keyId, idemKey);
      if (row && row.created_at >= t - 24 * 3600 * 1000) {
        if (row.request_hash !== requestHash) return { conflict: "mismatch" };
        if (row.state === "done") {
          let body = null;
          try { body = JSON.parse(row.response_json); } catch { body = null; }
          return { replay: { status: row.status, body } };
        }
        // Hängengebliebene Anfrage (Absturz mitten drin): nach 60 s darf sie neu laufen.
        if (row.created_at >= t - 60 * 1000) return { conflict: "in_progress" };
      }
      db.prepare(
        `INSERT INTO api_idempotency (key_id, idem_key, request_hash, state, status, response_json, created_at) VALUES (?, ?, ?, 'pending', NULL, NULL, ?)
         ON CONFLICT(key_id, idem_key) DO UPDATE SET request_hash = excluded.request_hash, state = 'pending', status = NULL, response_json = NULL, created_at = excluded.created_at`
      ).run(keyId, idemKey, requestHash, t);
      return { fresh: true };
    })();
  }
  function idemFinish(keyId, idemKey, status, body) {
    // Nur Erfolge und Eingabefehler werden gemerkt; ein 5xx/429 darf mit demselben Schlüssel erneut laufen.
    if (status >= 500 || status === 429) {
      db.prepare("DELETE FROM api_idempotency WHERE key_id = ? AND idem_key = ?").run(keyId, idemKey);
      return;
    }
    db.prepare("UPDATE api_idempotency SET state = 'done', status = ?, response_json = ? WHERE key_id = ? AND idem_key = ?")
      .run(status, JSON.stringify(body == null ? null : body), keyId, idemKey);
  }

  return {
    create, setOwnerUid, revoke, remove, lookup, touch, audit, auditList, prune, idemBegin, idemFinish,
    get: (id) => { const r = q.byId.get(id); return r ? describe(r, now()) : null; },
    list: () => q.list.all().map((r) => describe(r, now())),
  };
}

module.exports = {
  KEY_PREFIX, KEY_RE, SCOPES, SCOPE_KEYS, NEEDS_DEVICES_READ, LIMITS,
  newKey, hashKey, keyHint, sameHash, ipAllowed, parseIpEntry, validateKeyInput, describe, keyState, normUid,
  createLimiter, createOwnerCheck, createStore,
};
