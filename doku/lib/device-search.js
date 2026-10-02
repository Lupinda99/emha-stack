// device-search.js — eine Suche für Geräte über mehr als Name und IP (Paket rl-suche-bericht).
//
// Ein Suchfeld, keine Zusatzfelder: derselbe Begriff trifft zusätzlich die MAC-Adresse (egal ob
// „aa:bb", „AA-BB" oder „aabb"), die Seriennummer, den Hostnamen des Agenten, den zuletzt
// angemeldeten Benutzer und die Tags des Geräts. Die Bausteine hier sind reine Textbausteine ohne
// Datenbankzugriff; die Oberflächen (Kunde › Geräte, Alle Geräte, Strg+K) setzen sie in ihre
// jeweilige Abfrage ein und bekommen neben der WHERE-Bedingung einen Hinweis „Treffer: MAC" für
// die Zeile.
//
// Sicherheit:
//   - % und _ im Suchbegriff sind Text (escapeLike), die Länge ist begrenzt.
//   - Der angemeldete Benutzer und der Agent-Hostname sind RMM-Daten: nur mit `rmm: true` (Recht
//     rmm.view), und der Benutzer erst ab drei Zeichen — kein Teilstring-Raten über ein, zwei Buchstaben.
//   - Kundenbindung bleibt beim Aufrufer (customer_id steht dort in der Abfrage, nicht hier).
"use strict";

const MAX_QUERY = 100;
const MIN_USER_QUERY = 3;
const MIN_MAC_HEX = 4;
const MAX_MAC_HEX = 12;
const REASONS = ["Seriennummer", "MAC", "Hostname", "Benutzer", "Tag"];

// MAC-Suche: nur Hexziffern und Trenner (: - . Leerzeichen), mindestens vier, höchstens zwölf
// Hexziffern → die Hexziffern in Kleinschrift, sonst null (dann ist es keine MAC-Suche).
function normalizeMacQuery(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!/^[0-9a-fA-F:.\-\s]+$/.test(text)) return null;
  const hex = text.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  return hex.length >= MIN_MAC_HEX && hex.length <= MAX_MAC_HEX ? hex : null;
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Suchbegriff → { text, like, macLike, userLike }; null bei leerem Begriff. `rmm`: der Aufrufer
// darf RMM-Daten sehen (Benutzer, Hostname).
function parseSearch(raw, { rmm = false } = {}) {
  const text = String(raw == null ? "" : raw).trim().slice(0, MAX_QUERY);
  if (!text) return null;
  const like = `%${escapeLike(text)}%`;
  const mac = normalizeMacQuery(text);
  return {
    text,
    like,
    macLike: mac ? `%${mac}%` : null,
    userLike: rmm && text.length >= MIN_USER_QUERY ? like : null,
    rmm: Boolean(rmm),
  };
}

// Die MAC-Spalte kann eine Liste sein („AA:BB:…, CC:DD:…"): Trenner fallen weg, das Komma bleibt,
// damit ein Muster nie über die Grenze zweier Adressen trifft. Derselbe Ausdruck steht in
// Migration 073 als Index.
const macNorm = (col) => `regexp_replace(lower(${col}), '[^0-9a-f,]', '', 'g')`;

// Bausteine für die WHERE-Bedingung und den Hinweis.
//   search     Ergebnis von parseSearch
//   add        (wert) → Platzhalter ($n) und hängt den Wert an die Parameter des Aufrufers
//   idExpr     SQL-Ausdruck der general_devices.id der Zeile (gd.id, e.gid …)
//   serialExpr SQL-Ausdruck der Seriennummer oder null (dann keine Seriennummer-Suche)
//   direct     (likePlatzhalter) → SQL der bisherigen Felder des Aufrufers, oder null, wenn nur die
//              Zusatztreffer gesucht werden (Strg+K ergänzt die Registry-Treffer)
// Ergebnis { where, extWhere, reason }: reason ist ein CASE-Ausdruck mit dem Grund (NULL bei einem
// direkten Treffer oder ohne Treffer).
function buildMatch(search, { add, idExpr, serialExpr = null, direct = null }) {
  const like = add(search.like);
  const parts = []; // [Grund, SQL]
  if (serialExpr) parts.push(["Seriennummer", `${serialExpr} ILIKE ${like}`]);
  if (search.macLike) {
    const mac = add(search.macLike);
    parts.push(["MAC", `EXISTS (SELECT 1 FROM general_devices gm WHERE gm.id = ${idExpr} AND ${macNorm("gm.mac_adresse")} LIKE ${mac})`]);
  }
  if (search.rmm) {
    parts.push(["Hostname", `EXISTS (SELECT 1 FROM rmm_agents ra WHERE ra.general_device_id = ${idExpr} AND ra.status <> 'revoked' AND ra.hostname ILIKE ${like})`]);
  }
  if (search.userLike) {
    const user = search.userLike === search.like ? like : add(search.userLike);
    parts.push(["Benutzer", `(SELECT lm.logged_on_user FROM rmm_device_metrics lm WHERE lm.general_device_id = ${idExpr} ORDER BY lm.collected_at DESC LIMIT 1) ILIKE ${user}`]);
  }
  parts.push(["Tag", `EXISTS (SELECT 1 FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id WHERE ta.entity_type = 'general_device' AND ta.entity_id = ${idExpr} AND t.name ILIKE ${like})`]);

  const extWhere = `(${parts.map(([, sql]) => sql).join(" OR ")})`;
  const directSql = direct ? direct(like) : null;
  const where = directSql ? `((${directSql}) OR ${extWhere.slice(1)}` : extWhere;
  const arms = parts.map(([why, sql]) => `WHEN ${sql} THEN '${why}'`).join(" ");
  const reason = `CASE ${directSql ? `WHEN (${directSql}) THEN NULL ` : ""}${arms} END`;
  return { where, extWhere, reason };
}

// „Treffer: MAC" für die Zeile; leer bei direktem Treffer oder unbekanntem Grund.
function reasonText(reason) {
  return REASONS.includes(reason) ? `Treffer: ${reason}` : "";
}

module.exports = { MIN_USER_QUERY, REASONS, normalizeMacQuery, escapeLike, parseSearch, macNorm, buildMatch, reasonText };
