// Ortung → Besuche (2026-11-13): OwnTracks auf dem Handy meldet Ankunft und Abfahrt an Kundenorten, daraus
// werden Besuche mit Anfahrt und Rückfahrt. Gebucht wird erst, wenn der Techniker den Besuch in tickets
// bestätigt (#/besuche, lib/ortung-routes.js) — hier steht nur die Fachlogik ohne HTTP.
//
// Datensparsam mit Absicht:
//  - Gespeichert werden Ankunft und Abfahrt an bekannten Orten (Büro, Kunden). Keine Bewegungsspur: die
//    letzte Position je Gerät wird überschrieben und dient nur dazu, die nächstgelegenen Kunden als
//    Bereiche ans Handy zu schicken.
//  - Pausieren (Schalter am Gerät) verwirft eingehende Meldungen sofort, Löschen nimmt Gerät und alle
//    nicht gebuchten Besuche mit. Erledigte Besuche verschwinden nach der Aufbewahrungsfrist.
//
// Bereiche (Geofences): iOS überwacht höchstens 20 Bereiche je App. Der Server wählt deshalb Büro +
// die nächstgelegenen Kunden zur letzten Position und schickt die Liste per `cmd setWaypoints` in der
// Antwort auf eine Meldung (HTTP-Modus von OwnTracks). Die Kundenkoordinaten kommen aus der Adresse im
// Kundenstamm (Geokodierung, siehe syncPlaces) oder sind von Hand gesetzt.
"use strict";

const crypto = require("crypto");

const SETTINGS_KEY = "ortung";
const DEFAULTS = Object.freeze({
  enabled: true,
  radiusM: 150, // Bereich um den Kundenort
  minStayMin: 5, // kürzer gilt als Vorbeifahrt (kein Besuch)
  maxTravelH: 3, // längere Lücke zwischen Abfahrt und Ankunft ist keine Fahrt mehr
  retentionDays: 90,
  travelMode: "pkw",
  officeAddress: "",
});
const LIMITS = { radiusM: [50, 2000], minStayMin: [1, 120], maxTravelH: [1, 12], retentionDays: [7, 730] };
const MAX_REGIONS = 19; // iOS: 20 Bereiche je App, einer bleibt für eigene Einträge des Technikers frei
const TOKEN_PREFIX = "ot_";
const RID_PREFIX = "emha-";
const ROAD_FACTOR = 1.3; // Luftlinie → Straße, grob
const AVG_KMH = 50;
const SETUP_MIN = 5; // Parken, Losfahren
const REPUSH_MS = 24 * 3600 * 1000;
const MAX_ACC_M = 500; // ungenauere Positionen zählen nicht für Bereichsentscheidungen

const now = () => Date.now();

// --- Schema ---------------------------------------------------------------------------------------
// ortung_places hat bewusst KEINE customer_id: Kundenorte hängen an der zentralen Kundenkennung
// (central_id), weil die Adresse aus dem Kundenstamm kommt. So bleibt die Tabelle beim Zusammenführen und
// endgültigen Löschen außen vor (VIS.CUSTOMER_REFS) und wird beim nächsten Abgleich bereinigt.
function migrate56(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ortung_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      token_hint TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      last_lat REAL,
      last_lon REAL,
      last_fix_at INTEGER,
      last_event_at INTEGER,
      sends_inrids INTEGER NOT NULL DEFAULT 0,
      leave_at INTEGER,
      leave_place_id INTEGER,
      leave_label TEXT,
      leave_lat REAL,
      leave_lon REAL,
      pushed_json TEXT NOT NULL DEFAULT '[]',
      pushed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS ortung_places (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('office','customer')),
      central_id TEXT,
      label TEXT NOT NULL,
      address TEXT,
      lat REAL,
      lon REAL,
      radius_m INTEGER,
      source TEXT NOT NULL DEFAULT 'geocode' CHECK (source IN ('geocode','manual')),
      geo_status TEXT NOT NULL DEFAULT 'pending' CHECK (geo_status IN ('pending','ok','not_found','error','no_address')),
      geo_address TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ortung_places_central ON ortung_places(central_id) WHERE kind = 'customer';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ortung_places_office ON ortung_places(kind) WHERE kind = 'office';
    CREATE TABLE IF NOT EXISTS ortung_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      place_id INTEGER REFERENCES ortung_places(id) ON DELETE SET NULL,
      place_label TEXT NOT NULL,
      arrived_at INTEGER NOT NULL,
      left_at INTEGER,
      travel_start_at INTEGER,
      travel_from_label TEXT,
      travel_from_place_id INTEGER,
      travel_from_lat REAL,
      travel_from_lon REAL,
      travel_km REAL,
      return_start_at INTEGER,
      return_end_at INTEGER,
      return_to_label TEXT,
      return_km REAL,
      status TEXT NOT NULL DEFAULT 'onsite' CHECK (status IN ('onsite','open','booked','dismissed')),
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      decided_at INTEGER,
      decided_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ortung_visits_user ON ortung_visits(username, status, arrived_at);
    CREATE INDEX IF NOT EXISTS idx_ortung_visits_customer ON ortung_visits(customer_id);
  `);
}

// --- Hilfen ---------------------------------------------------------------------------------------
function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}
function newToken() {
  return TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
}
function tokenHint(token) {
  return `…${String(token).slice(-4)}`;
}

// Luftlinie in km (Haversine).
function distanceKm(aLat, aLon, bLat, bLon) {
  if (![aLat, aLon, bLat, bLon].every((x) => Number.isFinite(x))) return null;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLon = rad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// Straßen-km (geschätzt) und daraus eine plausible Fahrzeit in Minuten.
function roadKm(straightKm) {
  return straightKm == null ? null : Math.round(straightKm * ROAD_FACTOR * 10) / 10;
}
function estimateMinutes(km) {
  if (km == null) return null;
  return Math.max(1, Math.round((km / AVG_KMH) * 60 + SETUP_MIN));
}
// Vorschlag für die Reisezeit: die gemessene Zeit, außer sie ist deutlich länger als die Strecke
// hergibt (Tanken, Bäcker, Stau-Umweg) — dann die Schätzung. Beides geht an die Oberfläche.
function suggestTravel(measuredMin, km) {
  const est = estimateMinutes(km);
  if (measuredMin == null) return { minutes: est, measured: null, estimated: est, source: est == null ? null : "schaetzung" };
  if (est != null && measuredMin > est * 1.5 + 15) return { minutes: est, measured: measuredMin, estimated: est, source: "schaetzung" };
  return { minutes: Math.max(1, measuredMin), measured: measuredMin, estimated: est, source: "gemessen" };
}

const ridOf = (placeId) => `${RID_PREFIX}${placeId}`;
function placeIdOfRid(rid) {
  const m = new RegExp(`^${RID_PREFIX}(\\d{1,9})$`).exec(String(rid || ""));
  return m ? Number(m[1]) : null;
}

function clampInt(v, [lo, hi], fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function readSettings(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY);
  let stored = {};
  if (row && row.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed;
    } catch {
      stored = {};
    }
  }
  const s = { ...DEFAULTS, ...stored };
  return {
    enabled: s.enabled !== false,
    radiusM: clampInt(s.radiusM, LIMITS.radiusM, DEFAULTS.radiusM),
    minStayMin: clampInt(s.minStayMin, LIMITS.minStayMin, DEFAULTS.minStayMin),
    maxTravelH: clampInt(s.maxTravelH, LIMITS.maxTravelH, DEFAULTS.maxTravelH),
    retentionDays: clampInt(s.retentionDays, LIMITS.retentionDays, DEFAULTS.retentionDays),
    travelMode: typeof s.travelMode === "string" ? s.travelMode : DEFAULTS.travelMode,
    officeAddress: typeof s.officeAddress === "string" ? s.officeAddress.slice(0, 300) : "",
  };
}

// Validierung als eigener Schritt (Bauregel 16): liefert { value } oder { error }, schreibt nichts.
function validateSettings(body, travelModes) {
  const b = body || {};
  const out = {};
  if (b.enabled !== undefined) out.enabled = b.enabled === true || b.enabled === 1 || b.enabled === "1";
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (b[k] === undefined) continue;
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) return { error: `${LABELS[k]} muss eine ganze Zahl zwischen ${lo} und ${hi} sein` };
    out[k] = n;
  }
  if (b.travelMode !== undefined) {
    if (!travelModes.includes(b.travelMode)) return { error: "Unbekannte Reiseart" };
    out.travelMode = b.travelMode;
  }
  if (b.officeAddress !== undefined) {
    if (typeof b.officeAddress !== "string" || b.officeAddress.length > 300) return { error: "Büroadresse: höchstens 300 Zeichen" };
    out.officeAddress = b.officeAddress.trim();
  }
  return { value: out };
}
const LABELS = { radiusM: "Radius (m)", minStayMin: "Mindestaufenthalt (min)", maxTravelH: "Längste Fahrt (h)", retentionDays: "Aufbewahrung (Tage)" };

function validateCoords(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || la < -90 || la > 90 || !Number.isFinite(lo) || lo < -180 || lo > 180) return { error: "Koordinaten: Breite −90…90, Länge −180…180" };
  return { value: { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 } };
}

function addressOf(c) {
  const street = String(c.street || "").trim();
  const zip = String(c.zip || "").trim();
  const city = String(c.city || "").trim();
  if (!street || !(zip || city)) return null;
  return { street, zip, city, country: String(c.country || "").trim().toUpperCase() || "DE", text: `${street}, ${[zip, city].filter(Boolean).join(" ")}` };
}

// --- Kern -----------------------------------------------------------------------------------------
function createOrtung({ db, fetchImpl, geocoderUrl, geocoderAgent, customersFetch, log = console, clock = now }) {
  const settings = () => readSettings(db);
  const q = {
    deviceByHash: db.prepare("SELECT * FROM ortung_devices WHERE token_hash = ?"),
    deviceByUser: db.prepare("SELECT * FROM ortung_devices WHERE username = ?"),
    place: db.prepare("SELECT * FROM ortung_places WHERE id = ?"),
    office: db.prepare("SELECT * FROM ortung_places WHERE kind = 'office'"),
    onsite: db.prepare("SELECT * FROM ortung_visits WHERE username = ? AND status = 'onsite' ORDER BY arrived_at DESC LIMIT 1"),
    customerByCentral: db.prepare("SELECT id, name FROM customers WHERE central_id = ? AND COALESCE(active, 1) = 1"),
  };

  function saveSettings(patch, actor) {
    const next = { ...settings(), ...patch };
    db.prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).run(SETTINGS_KEY, JSON.stringify(next), clock(), actor || null);
    return settings();
  }

  // --- Geräte ---
  function createDevice(username) {
    const token = newToken();
    const t = clock();
    const existing = q.deviceByUser.get(username);
    if (existing) {
      // Neuer Einrichtungslink = neues Passwort; das alte Handy meldet ab jetzt 401. Besuche bleiben.
      db.prepare("UPDATE ortung_devices SET token_hash = ?, token_hint = ?, pushed_json = '[]', pushed_at = NULL WHERE id = ?").run(hashToken(token), tokenHint(token), existing.id);
    } else {
      db.prepare("INSERT INTO ortung_devices (username, token_hash, token_hint, created_at) VALUES (?, ?, ?, ?)").run(username, hashToken(token), tokenHint(token), t);
    }
    return { token, device: q.deviceByUser.get(username) };
  }

  function deleteDevice(username) {
    return db.transaction(() => {
      const visits = db.prepare("DELETE FROM ortung_visits WHERE username = ? AND status IN ('onsite','open','dismissed')").run(username).changes;
      const devices = db.prepare("DELETE FROM ortung_devices WHERE username = ?").run(username).changes;
      return { devices, visits };
    })();
  }

  function setPaused(username, paused) {
    const d = q.deviceByUser.get(username);
    if (!d) return null;
    db.transaction(() => {
      // Ein laufender Besuch endet mit dem Pausieren — die Abfahrt kommt sonst nie. Danach beginnt keine
      // Fahrt an diesem Punkt: was in der Pause passiert, wird nicht erfasst.
      if (paused) {
        const on = q.onsite.get(username);
        if (on) closeVisit(on, clock());
      }
      db.prepare("UPDATE ortung_devices SET paused = ?, leave_at = NULL, leave_place_id = NULL, leave_label = NULL, leave_lat = NULL, leave_lon = NULL WHERE id = ?").run(paused ? 1 : 0, d.id);
    })();
    return q.deviceByUser.get(username);
  }

  // Basic-Auth des Handys: Benutzer = Anmeldename, Passwort = Token. Gibt das Gerät oder null.
  function deviceForToken(username, token) {
    const given = String(token || "");
    if (!given.startsWith(TOKEN_PREFIX) || given.length > 200) return null;
    const d = q.deviceByHash.get(hashToken(given));
    if (!d) return null;
    if (username && String(username).toLowerCase() !== d.username.toLowerCase()) return null;
    return d;
  }

  // --- Orte ---
  function activePlaces() {
    return db.prepare("SELECT * FROM ortung_places WHERE active = 1 AND lat IS NOT NULL AND lon IS NOT NULL").all();
  }

  // Büro: Adresse (wird geokodiert) oder Koordinaten von Hand. Gleiche Adresse wie zuletzt → Koordinaten bleiben.
  function setOffice({ address, coords }) {
    const t = clock();
    const cur = q.office.get();
    const addr = address ? String(address).trim() : null;
    let lat = null;
    let lon = null;
    let source = "geocode";
    let status = addr ? "pending" : "no_address";
    if (coords) {
      ({ lat, lon } = coords);
      source = "manual";
      status = "ok";
    } else if (cur && cur.address === addr && cur.lat != null) {
      ({ lat, lon, source } = cur);
      status = "ok";
    }
    if (cur) {
      db.prepare("UPDATE ortung_places SET address = ?, lat = ?, lon = ?, source = ?, geo_status = ?, geo_address = NULL, updated_at = ? WHERE id = ?")
        .run(addr, lat, lon, source, status, t, cur.id);
    } else {
      db.prepare("INSERT INTO ortung_places (kind, central_id, label, address, lat, lon, source, geo_status, created_at, updated_at) VALUES ('office', NULL, 'Büro', ?, ?, ?, ?, ?, ?, ?)")
        .run(addr, lat, lon, source, status, t, t);
    }
    return q.office.get();
  }

  function updatePlace(id, patch) {
    const p = q.place.get(id);
    if (!p) return null;
    const t = clock();
    if (patch.coords) {
      db.prepare("UPDATE ortung_places SET lat = ?, lon = ?, source = 'manual', geo_status = 'ok', updated_at = ? WHERE id = ?").run(patch.coords.lat, patch.coords.lon, t, id);
    }
    if (patch.resetCoords) {
      db.prepare("UPDATE ortung_places SET lat = NULL, lon = NULL, source = 'geocode', geo_status = CASE WHEN address IS NULL THEN 'no_address' ELSE 'pending' END, geo_address = NULL, updated_at = ? WHERE id = ?").run(t, id);
    }
    if (patch.radiusM !== undefined) db.prepare("UPDATE ortung_places SET radius_m = ?, updated_at = ? WHERE id = ?").run(patch.radiusM, t, id);
    if (patch.active !== undefined) db.prepare("UPDATE ortung_places SET active = ?, updated_at = ? WHERE id = ?").run(patch.active ? 1 : 0, t, id);
    return q.place.get(id);
  }

  // Kundenstamm → Orte. Neue oder geänderte Adresse → Status „pending“ (nächste Geokodierung); von Hand
  // gesetzte Koordinaten bleiben, bis jemand sie zurücksetzt. Kunden, die es nicht mehr gibt, fallen raus.
  async function syncPlaces({ geocodeLimit = 40 } = {}) {
    if (!customersFetch) return { error: "Kundenstamm nicht angebunden", status: 503 };
    let list;
    try {
      list = await customersFetch();
    } catch (err) {
      return { error: `Kundenstamm nicht erreichbar (${err.message})`, status: 503 };
    }
    const t = clock();
    const seen = new Set();
    let added = 0;
    let changed = 0;
    db.transaction(() => {
      for (const c of list) {
        if (!c || c.id == null || c.deletedAt || c.mergedInto || c.purgedAt) continue;
        const central = String(c.id);
        seen.add(central);
        const addr = addressOf(c);
        const cur = db.prepare("SELECT * FROM ortung_places WHERE kind = 'customer' AND central_id = ?").get(central);
        const label = String(c.name || "Kunde").slice(0, 200);
        if (!cur) {
          db.prepare("INSERT INTO ortung_places (kind, central_id, label, address, geo_status, created_at, updated_at) VALUES ('customer', ?, ?, ?, ?, ?, ?)")
            .run(central, label, addr ? addr.text : null, addr ? "pending" : "no_address", t, t);
          added++;
          continue;
        }
        const newAddr = addr ? addr.text : null;
        if (cur.label !== label || cur.address !== newAddr) {
          if (cur.address === newAddr || cur.source === "manual") {
            db.prepare("UPDATE ortung_places SET label = ?, address = ?, updated_at = ? WHERE id = ?").run(label, newAddr, t, cur.id);
          } else {
            db.prepare("UPDATE ortung_places SET label = ?, address = ?, lat = NULL, lon = NULL, geo_address = NULL, geo_status = ?, updated_at = ? WHERE id = ?")
              .run(label, newAddr, newAddr ? "pending" : "no_address", t, cur.id);
          }
          changed++;
        }
      }
      const stale = db.prepare("SELECT id, central_id FROM ortung_places WHERE kind = 'customer'").all().filter((p) => !seen.has(p.central_id));
      for (const p of stale) db.prepare("DELETE FROM ortung_places WHERE id = ?").run(p.id);
    })();
    const geo = await geocodePending({ limit: geocodeLimit });
    return { customers: seen.size, added, changed, geocoded: geo };
  }

  let geocodeBusy = false;
  async function geocodePending({ limit = 40 } = {}) {
    const result = { ok: 0, notFound: 0, errors: 0, skipped: !geocoderUrl };
    if (!geocoderUrl || geocodeBusy) return result;
    geocodeBusy = true;
    try {
      const rows = db.prepare("SELECT * FROM ortung_places WHERE geo_status IN ('pending','error') AND source = 'geocode' AND address IS NOT NULL ORDER BY kind DESC, id LIMIT ?").all(limit);
      for (let i = 0; i < rows.length; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 1100)); // Nominatim: höchstens 1 Anfrage je Sekunde
        const p = rows[i];
        const hit = await geocode(p.address);
        const t = clock();
        if (hit.error) {
          db.prepare("UPDATE ortung_places SET geo_status = 'error', updated_at = ? WHERE id = ?").run(t, p.id);
          result.errors++;
        } else if (!hit.value) {
          db.prepare("UPDATE ortung_places SET geo_status = 'not_found', geo_address = ?, updated_at = ? WHERE id = ?").run(p.address, t, p.id);
          result.notFound++;
        } else {
          // Nur schreiben, wenn sich die Adresse inzwischen nicht geändert hat und niemand von Hand gesetzt hat.
          db.prepare("UPDATE ortung_places SET lat = ?, lon = ?, geo_status = 'ok', geo_address = ?, updated_at = ? WHERE id = ? AND address = ? AND source = 'geocode'")
            .run(hit.value.lat, hit.value.lon, p.address, t, p.id, p.address);
          result.ok++;
        }
      }
    } finally {
      geocodeBusy = false;
    }
    return result;
  }

  async function geocode(address) {
    try {
      const url = new URL(geocoderUrl);
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("limit", "1");
      url.searchParams.set("q", address);
      const f = fetchImpl || globalThis.fetch;
      const res = await f(url, { headers: { "User-Agent": geocoderAgent || "ticket-geocoder/1.0", Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(8000) });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const data = await res.json();
      const first = Array.isArray(data) ? data[0] : null;
      if (!first) return { value: null };
      const c = validateCoords(first.lat, first.lon);
      return c.error ? { value: null } : { value: c.value };
    } catch (err) {
      if (log && log.warn) log.warn(JSON.stringify({ at: "ortung.geocode", error: err.message }));
      return { error: err.message };
    }
  }

  // --- Bereiche fürs Handy ---
  function waypointOf(p, s) {
    return {
      _type: "waypoint",
      desc: p.kind === "office" ? "Büro" : p.label,
      lat: p.lat,
      lon: p.lon,
      rad: p.radius_m || s.radiusM,
      // OwnTracks (Android sicher, iOS je nach Version) erkennt einen Bereich am tst. Ein Abgleich legt viele Orte
      // in derselben Sekunde an, deshalb + id: eindeutig und stabil.
      tst: Math.floor(p.created_at / 1000) + p.id,
      rid: ridOf(p.id),
    };
  }

  function regionsFor(device) {
    const s = settings();
    const places = activePlaces();
    const office = places.find((p) => p.kind === "office");
    let customers = places.filter((p) => p.kind === "customer");
    const hasPos = Number.isFinite(device.last_lat) && Number.isFinite(device.last_lon);
    if (hasPos) {
      customers = customers
        .map((p) => ({ p, d: distanceKm(device.last_lat, device.last_lon, p.lat, p.lon) }))
        .sort((a, b) => a.d - b.d)
        .map((x) => x.p);
    } else {
      // Ohne Position: Kunden mit offenen Tickets des Technikers zuerst, dann alle mit offenen Tickets.
      const rank = new Map();
      const rows = db.prepare(
        `SELECT c.central_id AS cid, SUM(CASE WHEN t.assignee = ? THEN 2 ELSE 1 END) AS score
           FROM tickets t JOIN customers c ON c.id = t.customer_id
          WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND c.central_id IS NOT NULL GROUP BY c.central_id`
      ).all(device.username);
      for (const r of rows) rank.set(r.cid, r.score);
      customers.sort((a, b) => (rank.get(b.central_id) || 0) - (rank.get(a.central_id) || 0) || a.label.localeCompare(b.label, "de"));
    }
    const chosen = [...(office ? [office] : []), ...customers].slice(0, MAX_REGIONS);
    return chosen.map((p) => waypointOf(p, s));
  }

  // Antwort an das Handy: [] oder ein setWaypoints-Befehl, wenn sich die Bereiche geändert haben (oder
  // seit einem Tag nicht mehr geschickt wurden). Entfernte Bereiche gehen mit ungültigen Koordinaten mit —
  // so löscht OwnTracks einen Bereich.
  function pendingCommands(device) {
    const list = regionsFor(device);
    let pushed = [];
    try {
      pushed = JSON.parse(device.pushed_json || "[]");
    } catch {
      pushed = [];
    }
    if (!Array.isArray(pushed)) pushed = [];
    const key = (w) => `${w.rid}|${w.desc}|${w.lat}|${w.lon}|${w.rad}`;
    const same = pushed.length === list.length && pushed.every((w, i) => key(w) === key(list[i]));
    const fresh = device.pushed_at && clock() - device.pushed_at < REPUSH_MS;
    if (same && fresh) return [];
    const keep = new Set(list.map((w) => w.rid));
    const removed = pushed.filter((w) => w && w.rid && !keep.has(w.rid)).map((w) => ({ _type: "waypoint", desc: w.desc, tst: w.tst, rid: w.rid, rad: w.rad, lat: 1000, lon: 1000 }));
    db.prepare("UPDATE ortung_devices SET pushed_json = ?, pushed_at = ? WHERE id = ?").run(JSON.stringify(list), clock(), device.id);
    return [{ _type: "cmd", action: "setWaypoints", waypoints: { _type: "waypoints", waypoints: [...list, ...removed] } }];
  }

  // --- Ereignisse ---
  function placeForMessage(msg) {
    const id = placeIdOfRid(msg.rid);
    if (id) {
      const p = q.place.get(id);
      if (p) return p;
    }
    // Rückfall über den Namen (ältere OwnTracks-Versionen schicken kein rid). Nur eindeutige Treffer.
    if (typeof msg.desc === "string" && msg.desc) {
      if (msg.desc === "Büro") return q.office.get() || null;
      const rows = db.prepare("SELECT * FROM ortung_places WHERE kind = 'customer' AND label = ?").all(msg.desc);
      if (rows.length === 1) return rows[0];
    }
    return null;
  }

  function setLeave(device, place, ts) {
    db.prepare("UPDATE ortung_devices SET leave_at = ?, leave_place_id = ?, leave_label = ?, leave_lat = ?, leave_lon = ? WHERE id = ?")
      .run(ts, place ? place.id : null, place ? (place.kind === "office" ? "Büro" : place.label) : null, place ? place.lat : null, place ? place.lon : null, device.id);
  }
  function clearLeave(device) {
    db.prepare("UPDATE ortung_devices SET leave_at = NULL, leave_place_id = NULL, leave_label = NULL, leave_lat = NULL, leave_lon = NULL WHERE id = ?").run(device.id);
  }

  // Ein Besuch endet. Zu kurz → war eine Vorbeifahrt: Besuch weg, die Fahrt davor läuft weiter.
  function closeVisit(visit, ts) {
    const s = settings();
    const device = q.deviceByUser.get(visit.username);
    if (ts - visit.arrived_at < s.minStayMin * 60000) {
      db.prepare("DELETE FROM ortung_visits WHERE id = ?").run(visit.id);
      if (device && visit.travel_start_at) {
        db.prepare("UPDATE ortung_devices SET leave_at = ?, leave_place_id = ?, leave_label = ?, leave_lat = ?, leave_lon = ? WHERE id = ?")
          .run(visit.travel_start_at, visit.travel_from_place_id, visit.travel_from_label, visit.travel_from_lat, visit.travel_from_lon, device.id);
      }
      return { dropped: true };
    }
    db.prepare("UPDATE ortung_visits SET left_at = ?, status = 'open' WHERE id = ?").run(ts, visit.id);
    if (device) {
      const place = visit.place_id ? q.place.get(visit.place_id) : null;
      setLeave(device, place || { id: null, kind: "customer", label: visit.place_label, lat: null, lon: null }, ts);
    }
    return { closed: true };
  }

  function enter(device, place, ts) {
    const s = settings();
    const on = q.onsite.get(device.username);
    if (on && on.place_id === place.id) return { duplicate: true };
    if (on) {
      closeVisit(on, ts);
      device = q.deviceByUser.get(device.username);
    }
    const leg =
      device.leave_at && ts > device.leave_at && ts - device.leave_at <= s.maxTravelH * 3600000 && device.leave_place_id !== place.id
        ? { start: device.leave_at, fromId: device.leave_place_id, fromLabel: device.leave_label, fromLat: device.leave_lat, fromLon: device.leave_lon, km: roadKm(distanceKm(device.leave_lat, device.leave_lon, place.lat, place.lon)) }
        : null;
    if (place.kind === "office") {
      // Zurück im Büro: die Fahrt ist die Rückfahrt des Besuchs, von dem sie ausging (wenn er noch offen ist).
      if (leg && leg.fromId) {
        db.prepare(
          `UPDATE ortung_visits SET return_start_at = ?, return_end_at = ?, return_to_label = 'Büro', return_km = ?
            WHERE id = (SELECT id FROM ortung_visits WHERE username = ? AND place_id = ? AND left_at = ? AND status = 'open' AND return_start_at IS NULL ORDER BY id DESC LIMIT 1)`
        ).run(leg.start, ts, leg.km, device.username, leg.fromId, leg.start);
      }
      clearLeave(device);
      return { office: true };
    }
    const customer = place.central_id ? q.customerByCentral.get(place.central_id) : null;
    if (!customer) {
      clearLeave(device);
      return { unknownCustomer: true };
    }
    const info = db.prepare(
      `INSERT INTO ortung_visits (username, customer_id, place_id, place_label, arrived_at, travel_start_at, travel_from_label, travel_from_place_id,
         travel_from_lat, travel_from_lon, travel_km, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'onsite', ?)`
    ).run(device.username, customer.id, place.id, place.label, ts, leg ? leg.start : null, leg ? leg.fromLabel : null, leg ? leg.fromId : null,
      leg ? leg.fromLat : null, leg ? leg.fromLon : null, leg ? leg.km : null, clock());
    clearLeave(device);
    return { visitId: Number(info.lastInsertRowid) };
  }

  function leave(device, place, ts) {
    const on = q.onsite.get(device.username);
    if (on && on.place_id === place.id) {
      if (ts <= on.arrived_at) return { ignored: true };
      return closeVisit(on, ts);
    }
    // Abfahrt ohne erfasste Ankunft (oder vom Büro): nur der Startpunkt der nächsten Fahrt.
    setLeave(device, place, ts);
    return { leaveOnly: true };
  }

  // OwnTracks-Meldungen (eine oder mehrere) verarbeiten. Liefert die Antwort-Liste fürs Handy. Die Bereiche
  // werden erst nach der letzten Meldung bestimmt, damit kein Befehl zwischen zwei Meldungen verloren geht.
  function handleMessages(device, messages) {
    db.prepare("UPDATE ortung_devices SET last_seen_at = ? WHERE id = ?").run(clock(), device.id);
    if (device.paused || !settings().enabled) return [];
    for (const msg of messages) processMessage(q.deviceByUser.get(device.username) || device, msg);
    return pendingCommands(q.deviceByUser.get(device.username));
  }
  const handleMessage = (device, msg) => handleMessages(device, [msg]);

  function processMessage(device, msg) {
    const t = clock();
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
    const tsSec = Number(msg.tst);
    // Zeitstempel des Handys (Sekunden). Unplausibel (Zukunft, älter als 7 Tage) → Empfangszeit.
    let ts = Number.isFinite(tsSec) ? tsSec * 1000 : t;
    if (ts > t + 5 * 60000 || ts < t - 7 * 86400000) ts = t;
    const acc = Number(msg.acc);
    const accurate = !Number.isFinite(acc) || acc <= MAX_ACC_M;
    const lat = Number(msg.lat);
    const lon = Number(msg.lon);
    const hasPos = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

    db.transaction(() => {
      if (hasPos && accurate && (!device.last_fix_at || ts >= device.last_fix_at)) {
        db.prepare("UPDATE ortung_devices SET last_lat = ?, last_lon = ?, last_fix_at = ? WHERE id = ?").run(lat, lon, ts, device.id);
      }
      if (msg._type === "transition" && (msg.event === "enter" || msg.event === "leave")) {
        const place = placeForMessage(msg);
        if (place && place.active) {
          const d = q.deviceByUser.get(device.username);
          if (msg.event === "enter") enter(d, place, ts);
          else leave(d, place, ts);
          db.prepare("UPDATE ortung_devices SET last_event_at = MAX(COALESCE(last_event_at, 0), ?) WHERE id = ?").run(ts, device.id);
        }
      } else if (msg._type === "location" && accurate && hasPos && !["c", "C", "b"].includes(msg.t)) {
        // Rückfall, falls ein Bereichsereignis verloren ging: der Standort sagt, in welchen Bereichen das
        // Handy gerade ist. OwnTracks lässt inrids weg, wenn das Handy in keinem Bereich ist. Fehlend zählt
        // deshalb als leer, aber erst, wenn das Gerät schon einmal inrids geschickt hat (sonst kann es das nicht).
        // Nur Meldungen, die neuer sind als das letzte Bereichsereignis.
        if (Array.isArray(msg.inrids)) db.prepare("UPDATE ortung_devices SET sends_inrids = 1 WHERE id = ? AND sends_inrids = 0").run(device.id);
        const d = q.deviceByUser.get(device.username);
        if (!Array.isArray(msg.inrids) && !d.sends_inrids) return;
        if (d.last_event_at && ts <= d.last_event_at) return;
        const inside = new Set((Array.isArray(msg.inrids) ? msg.inrids : []).map(placeIdOfRid).filter(Boolean));
        const on = q.onsite.get(d.username);
        let acted = false;
        if (on && on.place_id && !inside.has(on.place_id)) {
          leave(d, q.place.get(on.place_id) || { id: on.place_id, kind: "customer", label: on.place_label }, ts);
          acted = true;
        }
        const onNow = q.onsite.get(d.username);
        if (!onNow) {
          const places = [...inside].map((id) => q.place.get(id)).filter((p) => p && p.active && p.kind === "customer");
          if (places.length === 1) {
            enter(q.deviceByUser.get(d.username), places[0], ts);
            acted = true;
          }
        }
        if (acted) db.prepare("UPDATE ortung_devices SET last_event_at = ? WHERE id = ?").run(ts, device.id);
      }
    })();
  }

  // --- Besuche ---
  function retention() {
    const s = settings();
    const cutoff = clock() - s.retentionDays * 86400000;
    return db.prepare("DELETE FROM ortung_visits WHERE (status IN ('booked','dismissed') AND decided_at < ?) OR (status IN ('open','onsite') AND arrived_at < ?)").run(cutoff, cutoff).changes;
  }

  // Konfiguration für OwnTracks (iOS, HTTP-Modus). monitoring 1 = „significant“: sparsam, Bereichsereignisse
  // laufen unabhängig davon über iOS. cmd: true, damit die Bereiche per Antwort aktualisiert werden können.
  function deviceConfig({ username, token, url, tid }) {
    const device = q.deviceByUser.get(username);
    return {
      _type: "configuration",
      mode: 3,
      url,
      auth: true,
      username,
      password: token,
      deviceId: "handy",
      tid: tid || "ET",
      monitoring: 1,
      cmd: true,
      allowRemoteLocation: false,
      extendedData: false,
      waypoints: device ? regionsFor(device) : [],
    };
  }

  return {
    settings, saveSettings, createDevice, deleteDevice, setPaused, deviceForToken, deviceByUser: (u) => q.deviceByUser.get(u),
    setOffice, updatePlace, syncPlaces, geocodePending, regionsFor, pendingCommands, handleMessage, handleMessages, closeVisit, retention, deviceConfig,
    _enter: enter, _leave: leave,
  };
}

module.exports = {
  SETTINGS_KEY, DEFAULTS, LIMITS, MAX_REGIONS, TOKEN_PREFIX, migrate56, createOrtung, readSettings, validateSettings, validateCoords,
  distanceKm, roadKm, estimateMinutes, suggestTravel, hashToken, newToken, ridOf, placeIdOfRid, addressOf,
};
