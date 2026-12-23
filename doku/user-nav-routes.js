// Favoriten, „Zuletzt besucht" und kleine Einstellungen je Benutzer — die Datenschicht der Seitenleiste
// (Ninja-Rahmen Welle 1, 2026-09-30; Migration 056, public/work-shell-ui.js).
//
//   GET    /api/me/favorites               eigene Favoriten, aufgelöst (Name, Kunde, Adresse)
//   POST   /api/me/favorites               { kind, ref } — Stern setzen
//   DELETE /api/me/favorites/:kind/:ref    Stern entfernen (ohne Eintrag: trotzdem 200)
//   GET    /api/me/recent                  die 10 zuletzt besuchten Kunden/Geräte, neueste zuerst
//   POST   /api/me/recent                  { kind, ref } — Besuch melden (Upsert, Rest über 10 fliegt raus)
//   GET    /api/me/prefs/:key              { key, value } — value null, solange nichts gespeichert ist
//   PUT    /api/me/prefs/:key              { value } — JSON, höchstens 4 KB, Schlüssel aus fester Liste
//
// Jeder Zugriff filtert auf den eigenen user_key (kleingeschriebenes currentUser(req)); es gibt keine
// Route, die Einträge anderer Benutzer liefert. Kunde: { kind: "customer", ref: "33" }. Gerät:
// { kind: "device", ref: "<Kunden-ID>:<Schlüssel>" }, Schlüssel wie in der Adresse
// #/kunden/33/geraete/<schlüssel>: Zahl (Doku-Gerät), agent-<id> (Agent ohne Gerät) oder r<id>
// (Schrankgerät). Für den Agenten ohne Gerät gilt der heutige Routenschlüssel agent-<id>; die Kurzform
// a<id> wird als Eingabe angenommen und zu agent-<id> vereinheitlicht (gespeichert und in der href).
// Schrank { kind: "rack", ref: "32" } und Raum { kind: "room", ref: "3" } seit Migration 202612232200: die Adresse nennt den Kunden
// nicht, deshalb steht er auch hier nicht – er wird beim Lesen aufgelöst und dann gegen den Kundenkreis geprüft.
//
// Aufgelöst wird beim Lesen: Kunden im Papierkorb, gelöschte Geräte, ein Agent, der inzwischen ein
// Gerät hat oder gesperrt ist, und (ohne Recht rmm.view) jeder Agent fehlen einfach in der Antwort —
// die Zeile bleibt in der Datenbank und erscheint mit der Wiederherstellung wieder. Die globale
// Schreibsperre in server.js sperrt Lesende („doku-readonly") von jedem POST/PUT/DELETE unter /api/;
// diese Pfade sind persönliche Einstellungen und ausgenommen (isUserNavPath).
"use strict";

// Arten mit ihrem Namen für Meldungen und Beschriftung; die Reihenfolge ist zugleich die der Favoriten (sortFavorites).
const KIND_NAMES = { customer: "Kunde", device: "Gerät", rack: "Schrank", room: "Raum" };
const KINDS = new Set(Object.keys(KIND_NAMES));
const PREF_KEYS = new Set(["device-table-columns", "work-side-collapsed"]);
const RECENT_MAX = 10;
const FAVORITES_MAX = 100;
const PREF_MAX_BYTES = 4096;

const ID = "[1-9]\\d{0,8}";
const ID_REF = new RegExp(`^(${ID})$`);   // Kunde, Schrank, Raum: nur die eigene ID
const DEVICE_REF = new RegExp(`^(${ID}):(${ID}|a${ID}|agent-${ID}|r${ID})$`);
const AGENT_KEY = new RegExp(`^(?:a|agent-)(${ID})$`);
const USER_NAV_PATH = /^\/api\/me\/(?:favorites|recent|prefs)(?:\/|$)/;

// Für die globale Schreibsperre in server.js.
function isUserNavPath(path) {
  return USER_NAV_PATH.test(String(path || ""));
}

// Benutzerschlüssel: kleingeschriebenes currentUser(req). "unbekannt" (kein Authentik-Kopf) und
// leer sind KEIN Benutzer — sonst teilten sich alle Anfragen ohne Kopf denselben Schlüssel.
function userKeyOf(currentUser, req) {
  const key = String(currentUser(req) || "").trim().toLowerCase();
  return key && key !== "unbekannt" ? key.slice(0, 200) : "";
}

// Validierung als eigener, ablehnender Schritt. Ergebnis: { ok, kind, ref, customerId, deviceKey }, bei Schrank und Raum
// { ok, kind, ref, customerId: null, placeId }, oder { ok: false, error }.
function parseRef(kind, ref) {
  if (typeof kind !== "string" || !KINDS.has(kind)) return { ok: false, error: "Art: customer, device, rack oder room." };
  if (typeof ref !== "string" && typeof ref !== "number") return { ok: false, error: "Verweis fehlt." };
  const text = String(ref).trim();
  if (kind === "customer") {
    const m = ID_REF.exec(text);
    if (!m) return { ok: false, error: "Kunde: Verweis ist die Kunden-ID." };
    return { ok: true, kind, ref: m[1], customerId: Number(m[1]), deviceKey: null, deviceType: null, deviceId: null };
  }
  if (kind === "rack" || kind === "room") {
    const m = ID_REF.exec(text);
    if (!m) return { ok: false, error: `${KIND_NAMES[kind]}: Verweis ist die ${KIND_NAMES[kind]}-ID.` };
    // customerId erst beim Auflösen (resolveItems).
    return { ok: true, kind, ref: m[1], customerId: null, placeId: Number(m[1]) };
  }
  const m = DEVICE_REF.exec(text);
  if (!m) return { ok: false, error: "Gerät: Verweis ist <Kunden-ID>:<Schlüssel> (Zahl, agent-<id> oder r<id>)." };
  // Schlüssel je Art: Zahl = Doku-Gerät, agent-<id> = Agent ohne Gerät, r<id> = Schrankgerät.
  const agent = AGENT_KEY.exec(m[2]);
  const deviceKey = agent ? `agent-${agent[1]}` : m[2];
  const deviceType = agent ? "agent" : m[2].startsWith("r") ? "rack" : "general";
  const deviceId = Number(agent ? agent[1] : deviceType === "rack" ? m[2].slice(1) : m[2]);
  return { ok: true, kind, ref: `${m[1]}:${deviceKey}`, customerId: Number(m[1]), deviceKey, deviceType, deviceId };
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Der Text, den Postgres aus einem jsonb-Wert macht (`value::text`): nach jedem „:" und „," ein Leerzeichen.
// Die 4-KB-Grenze wird an genau diesem Text gemessen, damit ein Wert, der die Prüfung besteht, auch in der
// Datenbank passt (der CHECK dort ist nur der Rückhalt, 8 KB) und nie als 500 endet. null = kein
// speicherbarer Wert: eine Zahl in Exponentenschreibweise (jsonb schreibt sie aus, die Länge stimmte nicht) oder
// ein Zeichen U+0000 (jsonb nimmt es nicht an).
function jsonbText(v) {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) && !/e/i.test(String(v)) ? String(v) : null;
  if (typeof v === "string") return v.includes("\u0000") ? null : JSON.stringify(v);
  if (Array.isArray(v)) {
    const parts = [];
    for (const x of v) { const t = jsonbText(x); if (t === null) return null; parts.push(t); }
    return `[${parts.join(", ")}]`;
  }
  if (isPlainObject(v)) {
    const parts = [];
    for (const k of Object.keys(v)) {
      const t = k.includes("\u0000") ? null : jsonbText(v[k]);
      if (t === null) return null;
      parts.push(`${JSON.stringify(k)}: ${t}`);
    }
    return `{${parts.join(", ")}}`;
  }
  return null;
}

// Einstellungswerte: nur die Schlüssel der festen Liste, JSON höchstens 4 KB (als jsonb-Text gemessen).
// work-side-collapsed nimmt true/false oder { collapsed, groups: { fav, rec } } (Standard des Kopfes:
// alles offen).
function validatePref(key, value) {
  if (typeof key !== "string" || !PREF_KEYS.has(key)) return { ok: false, error: "Unbekannte Einstellung." };
  if (value === undefined) return { ok: false, error: "Wert fehlt." };
  const text = jsonbText(value);
  if (text === null) return { ok: false, error: "Wert ist kein speicherbares JSON." };
  if (Buffer.byteLength(text, "utf8") > PREF_MAX_BYTES) return { ok: false, error: "Wert ist größer als 4 KB." };
  if (key === "work-side-collapsed") {
    if (typeof value === "boolean") return { ok: true, value: { collapsed: value } };
    if (!isPlainObject(value)) return { ok: false, error: "Seitenleiste: true/false oder { collapsed, groups }." };
    const out = {};
    for (const k of Object.keys(value)) {
      if (k === "collapsed" && typeof value.collapsed === "boolean") out.collapsed = value.collapsed;
      else if (k === "groups" && isPlainObject(value.groups)) {
        out.groups = {};
        for (const g of Object.keys(value.groups)) {
          if ((g !== "fav" && g !== "rec") || typeof value.groups[g] !== "boolean") return { ok: false, error: "Seitenleiste: groups.fav und groups.rec sind true/false." };
          out.groups[g] = value.groups[g];
        }
      } else return { ok: false, error: `Seitenleiste: unbekannte Angabe „${String(k).slice(0, 30)}“.` };
    }
    return { ok: true, value: out };
  }
  // device-table-columns: Liste (Spaltenschlüssel) oder ein einfaches Objekt — die Tabelle bestimmt den Inhalt.
  if (Array.isArray(value)) {
    if (value.length > 100) return { ok: false, error: "Zu viele Einträge." };
    return { ok: true, value };
  }
  if (isPlainObject(value)) return { ok: true, value };
  return { ok: false, error: "Spalten: Liste oder Objekt." };
}

// Zugriff auf die Datenbank an einer Stelle, damit die Routenlogik ohne Postgres testbar ist
// (user-nav-routes.test.js bringt einen Speicher im RAM mit, user-nav-db.test.js prüft das SQL).
function createStore(pool) {
  return {
    async listFavorites(user) {
      return (await pool.query(`SELECT kind, ref FROM user_favorites WHERE user_key = $1 ORDER BY created_at, id`, [user])).rows;
    },
    async favoriteState(user, kind, ref) {
      const r = (await pool.query(
        `SELECT count(*)::int AS n, COALESCE(bool_or(kind = $2 AND ref = $3), false) AS has FROM user_favorites WHERE user_key = $1`,
        [user, kind, ref])).rows[0];
      return { count: r.n, has: r.has };
    },
    async addFavorite(user, kind, ref) {
      await pool.query(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ($1, $2, $3) ON CONFLICT (user_key, kind, ref) DO NOTHING`, [user, kind, ref]);
    },
    async removeFavorite(user, kind, ref) {
      await pool.query(`DELETE FROM user_favorites WHERE user_key = $1 AND kind = $2 AND ref = $3`, [user, kind, ref]);
    },
    async listRecent(user) {
      return (await pool.query(
        `SELECT kind, ref FROM user_recent WHERE user_key = $1 ORDER BY visited_at DESC, id DESC LIMIT $2`, [user, RECENT_MAX])).rows;
    },
    async touchRecent(user, kind, ref) {
      await pool.query(
        `INSERT INTO user_recent (user_key, kind, ref) VALUES ($1, $2, $3)
         ON CONFLICT (user_key, kind, ref) DO UPDATE SET visited_at = now()`, [user, kind, ref]);
      await pool.query(
        `DELETE FROM user_recent WHERE user_key = $1 AND id NOT IN
           (SELECT id FROM user_recent WHERE user_key = $1 ORDER BY visited_at DESC, id DESC LIMIT $2)`, [user, RECENT_MAX]);
    },
    async getPref(user, key) {
      const r = await pool.query(`SELECT value FROM user_prefs WHERE user_key = $1 AND key = $2`, [user, key]);
      return r.rows.length ? r.rows[0].value : null;
    },
    async setPref(user, key, value) {
      await pool.query(
        `INSERT INTO user_prefs (user_key, key, value) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (user_key, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [user, key, JSON.stringify(value)]);
    },
    // Auflösung der Ziele: nur, was es gibt und nicht im Papierkorb liegt.
    async findCustomers(ids) {
      return (await pool.query(`SELECT id, name, COALESCE(number, '') AS number FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`, [ids])).rows;
    },
    async findGeneralDevices(ids) {
      return (await pool.query(`SELECT id, customer_id, name, geraetetyp AS type FROM general_devices WHERE id = ANY($1::int[])`, [ids])).rows;
    },
    async findAgents(ids) {
      return (await pool.query(
        `SELECT id, customer_id, hostname AS name FROM rmm_agents
          WHERE id = ANY($1::int[]) AND general_device_id IS NULL AND status NOT IN ('revoked', 'disabled')`, [ids])).rows;
    },
    async findRackDevices(ids) {
      return (await pool.query(
        `SELECT d.id, r.customer_id, d.name, d.type FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = ANY($1::int[])`, [ids])).rows;
    },
    async findRacks(ids) {
      return (await pool.query(`SELECT id, customer_id, name FROM racks WHERE id = ANY($1::int[])`, [ids])).rows;
    },
    async findRooms(ids) {
      return (await pool.query(`SELECT id, customer_id, name FROM rack_rooms WHERE id = ANY($1::int[])`, [ids])).rows;
    },
  };
}

// rows: [{ kind, ref }] → aufgelöste Einträge in derselben Reihenfolge; Unauffindbares fehlt.
// scope (Kundenkreis, P1): Einträge zu Kunden außerhalb des Kreises fehlen wie Unauffindbares —
// ein alter Favorit nennt so keinen Kunden, den der Benutzer nicht mehr sehen darf.
async function resolveItems(store, rows, { canRmm, scope = null }) {
  const inScope = (customerId) => !scope || scope.has(Number(customerId));
  const byId = (list) => new Map(list.map((r) => [Number(r.id), r]));
  const parsed = [];
  for (const row of rows) {
    const p = parseRef(row.kind, row.ref);
    if (p.ok && (p.customerId === null || inScope(p.customerId))) parsed.push(p);
  }
  // Schränke und Räume zuerst: erst ihre Zeile nennt den Kunden, und erst dann entscheidet der Kundenkreis.
  const placeIds = (kind) => [...new Set(parsed.filter((p) => p.kind === kind).map((p) => p.placeId))];
  const rackIds = placeIds("rack"), roomIds = placeIds("room");
  const [rackRows, roomRows] = await Promise.all([
    rackIds.length ? store.findRacks(rackIds) : [],
    roomIds.length ? store.findRooms(roomIds) : [],
  ]);
  const visible = (list) => byId(list.filter((r) => inScope(r.customer_id)));
  const places = { rack: visible(rackRows), room: visible(roomRows) };
  const customerIds = new Set(), general = new Set(), agents = new Set(), racks = new Set();
  for (const p of parsed) {
    if (p.placeId) {
      const place = places[p.kind].get(p.placeId);
      if (place) customerIds.add(Number(place.customer_id));
      continue;
    }
    customerIds.add(p.customerId);
    if (p.kind !== "device") continue;
    if (p.deviceType === "agent") { if (canRmm) agents.add(p.deviceId); } else if (p.deviceType === "rack") racks.add(p.deviceId); else general.add(p.deviceId);
  }
  const [customers, gen, ag, rk] = await Promise.all([
    customerIds.size ? store.findCustomers([...customerIds]) : [],
    general.size ? store.findGeneralDevices([...general]) : [],
    agents.size ? store.findAgents([...agents]) : [],
    racks.size ? store.findRackDevices([...racks]) : [],
  ]);
  const cMap = byId(customers), gMap = byId(gen), aMap = byId(ag), rMap = byId(rk);
  const out = [];
  for (const p of parsed) {
    if (p.placeId) {
      const place = places[p.kind].get(p.placeId);
      const owner = place && cMap.get(Number(place.customer_id));
      if (!owner) continue;
      out.push({
        kind: p.kind, ref: p.ref, label: place.name || `${KIND_NAMES[p.kind]} ${p.ref}`, customerId: Number(place.customer_id), customerName: owner.name,
        sub: owner.name, href: `#/${p.kind === "rack" ? "schrank" : "raum"}/${p.ref}`,
      });
      continue;
    }
    const customer = cMap.get(p.customerId);
    if (!customer) continue;
    if (p.kind === "customer") {
      out.push({
        kind: "customer", ref: p.ref, label: customer.name, customerId: p.customerId, customerName: customer.name,
        sub: customer.number || "", href: `#/kunden/${p.customerId}`,
      });
      continue;
    }
    const n = p.deviceId;
    const dev = p.deviceType === "agent" ? aMap.get(n) : p.deviceType === "rack" ? rMap.get(n) : gMap.get(n);
    if (!dev || Number(dev.customer_id) !== p.customerId) continue;
    out.push({
      kind: "device", ref: p.ref, label: dev.name || `Gerät ${n}`, customerId: p.customerId, customerName: customer.name,
      sub: customer.name, type: dev.type || "", href: `#/kunden/${p.customerId}/geraete/${p.deviceKey}`,
    });
  }
  return out;
}

// Favoriten: Kunden zuerst, dann Geräte, Schränke und Räume, je nach Name — eine Reihenfolge, die sich nicht mit dem
// Zeitpunkt des Anlegens verschiebt.
function sortFavorites(items) {
  const order = Object.keys(KIND_NAMES);
  const rank = (i) => order.indexOf(i.kind);
  return [...items].sort((a, b) => rank(a) - rank(b) || String(a.label).localeCompare(String(b.label), "de") || String(a.ref).localeCompare(String(b.ref)));
}

function register(app, { pool, currentUser, hasPermission, store = createStore(pool) }) {
  // Antwortet bei fehlendem Benutzer selbst (401). Rückgabe "" = Handler steigt aus.
  function requireUser(req, res) {
    const user = userKeyOf(currentUser, req);
    if (!user) res.status(401).json({ error: "Nicht angemeldet." });
    return user;
  }
  const canRmm = (req) => !!hasPermission && hasPermission(req, "rmm.view");
  const favoriteItems = async (user, req) => sortFavorites(await resolveItems(store, await store.listFavorites(user), { canRmm: canRmm(req), scope: req.scope }));
  const recentItems = async (user, req) => resolveItems(store, await store.listRecent(user), { canRmm: canRmm(req), scope: req.scope });
  const bodyOf = (req) => (req.body && typeof req.body === "object" ? req.body : {});

  app.get("/api/me/favorites", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.json({ items: await favoriteItems(user, req) });
  });

  app.post("/api/me/favorites", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(bodyOf(req).kind, bodyOf(req).ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    const found = await resolveItems(store, [p], { canRmm: canRmm(req), scope: req.scope });
    if (!found.length) return res.status(404).json({ error: `${KIND_NAMES[p.kind]} nicht gefunden.` });
    const state = await store.favoriteState(user, p.kind, p.ref);
    if (!state.has && state.count >= FAVORITES_MAX) {
      return res.status(409).json({ error: `Höchstens ${FAVORITES_MAX} Favoriten — erst einen entfernen.` });
    }
    await store.addFavorite(user, p.kind, p.ref);
    res.json({ ok: true, items: await favoriteItems(user, req) });
  });

  app.delete("/api/me/favorites/:kind/:ref", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(req.params.kind, req.params.ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    await store.removeFavorite(user, p.kind, p.ref);
    res.json({ ok: true, items: await favoriteItems(user, req) });
  });

  app.get("/api/me/recent", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.json({ items: await recentItems(user, req) });
  });

  // Ein Besuch, den es nicht mehr (oder für diesen Benutzer nicht) gibt, ist kein Fehler: recorded
  // false, damit die Oberfläche beim Öffnen einer veralteten Adresse keine Meldung in die Konsole schreibt.
  app.post("/api/me/recent", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(bodyOf(req).kind, bodyOf(req).ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    const found = await resolveItems(store, [p], { canRmm: canRmm(req), scope: req.scope });
    if (found.length) await store.touchRecent(user, p.kind, p.ref);
    res.json({ ok: true, recorded: found.length > 0, items: await recentItems(user, req) });
  });

  app.get("/api/me/prefs/:key", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    if (!PREF_KEYS.has(req.params.key)) return res.status(404).json({ error: "Unbekannte Einstellung." });
    res.json({ key: req.params.key, value: await store.getPref(user, req.params.key) });
  });

  app.put("/api/me/prefs/:key", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const v = validatePref(req.params.key, bodyOf(req).value);
    if (!v.ok) return res.status(v.error === "Unbekannte Einstellung." ? 404 : 400).json({ error: v.error });
    await store.setPref(user, req.params.key, v.value);
    res.json({ ok: true, key: req.params.key, value: v.value });
  });
}

module.exports = {
  register, isUserNavPath, userKeyOf, parseRef, validatePref, resolveItems, sortFavorites, createStore,
  jsonbText, KINDS, PREF_KEYS, RECENT_MAX, FAVORITES_MAX, PREF_MAX_BYTES,
};
