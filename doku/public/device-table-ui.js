// device-table-ui.js — Gerätetabelle (Ninja-Umbau Welle 1, Paket B, 2026-09-30).
//
// Eine dichte Tabelle für zwei Orte: Kunde › Geräte (Modus „customer", ersetzt die Liste links der
// früheren Geräteansicht) und RMM › Alle Geräte (Modus „global", seitenweise vom Server, ersetzt
// renderAllDevicesList). Zustandsstreifen · Auswahl · Name · Zustand · Verbindung · (Kunde) · Typ ·
// Betriebssystem · Standort · IP · Updates offen · ⋯; weitere Spalten über „Spalten" (gespeichert
// je Person unter /api/me/prefs/device-table-columns), Export der gefilterten Zeilen als CSV.
// Darüber Hinweisleisten (Freigabe, Neuanmeldung, Inventar prüfen, Schrankgeräte-Gegenstück),
// Werkzeugleiste und Auswahlleiste mit allen Sammelaktionen; die ganze Zeile öffnet die
// Geräteseite (device-page-ui.js), Rechtsklick/⋯ das Zeilenmenü.
//
// Klassisches Skript nach app.js und den rmm-*-ui.js; der reine Teil (Spalten, Sortierung, Filter,
// CSV) ist ohne DOM getestet (doku/device-table.test.js).
"use strict";

(function (root) {
  // modes: wo die Spalte vorkommt; def: sichtbar ohne eigene Wahl (defGlobal: false = im globalen Modus
  // nicht — dort steht die Spalte Kunde und die Tabelle muss bei 1366 px mit offener Seitenleiste ohne
  // waagerechtes Scrollen passen); sort: Sortierschlüssel; server: im globalen Modus sortiert der Server
  // (nur Dringlichkeit und Name).
  const COLUMNS = [
    { key: "zustand", label: "Zustand", def: true, sort: true, server: true },
    { key: "verbindung", label: "Verbindung", def: true, sort: true },
    { key: "kunde", label: "Kunde", def: true, sort: true, modes: ["global"] },
    // Typ nicht in der Vorgabe: das Symbol am Namen zeigt ihn schon (Entscheidung Review B; spart
    // Breite bei 1366 px mit offener Seitenleiste). Über „Spalten wählen" zuschaltbar.
    { key: "typ", label: "Typ", def: false, sort: true },
    { key: "os", label: "Betriebssystem", def: true, sort: true },
    { key: "standort", label: "Standort", def: true, defGlobal: false, sort: true },
    { key: "ip", label: "IP", def: true, defGlobal: false, sort: true },
    { key: "updates", label: "Updates offen", def: true, sort: true, num: true },
    { key: "alarme", label: "Alarme offen", def: false, sort: true, num: true },
    { key: "tags", label: "Tags", def: false, modes: ["customer"] },
    { key: "ueberwachung", label: "Überwachung", def: false },
    { key: "tickets", label: "Tickets offen", def: false, num: true, modes: ["customer"] },
    { key: "garantie", label: "Garantie bis", def: false, sort: true },
    // Hardwarealter in Jahren aus dem Anschaffungsdatum (Migration 073); nur mit gepflegtem Datum, nie geschätzt.
    { key: "alter", label: "Alter", def: false, sort: true, num: true },
  ];
  const SEGMENTS = [["", "Alle"], ["agent", "Mit Agent"], ["ohne", "Ohne Agent"], ["probleme", "Probleme"]];
  // Kunde ohne Agent (2026-12-23): „Mit Agent 0 · Probleme 0“ sagt dort nichts, und die Spalten aus dem RMM sind in jeder Zeile leer.
  // Der Umschalter trennt stattdessen, was gepflegt ist, von dem, was nur im Schrank steht; Typ und IP stehen vorn.
  const SEGMENTS_DOCU = [["", "Alle"], ["dokumentiert", "Dokumentiert"], ["schrank", "Nur im Schrank"]];
  const RMM_COLUMNS = ["zustand", "verbindung", "updates", "alarme"];
  const DOCU_COLUMNS = ["typ", "ip", "os", "standort"];
  const segmentsFor = (hasAgents) => (hasAgents ? SEGMENTS : SEGMENTS_DOCU);
  // chosen: die für alle Kunden gespeicherte Wahl (normalizeColumns); own: gibt es überhaupt eine eigene Wahl?
  function docuColumns(chosen, own) {
    const rest = own ? chosen.filter((k) => !RMM_COLUMNS.includes(k)) : [];
    return rest.length ? rest : DOCU_COLUMNS;
  }
  // Weitere ?filter=-Schlüssel der Kunden-Geräteliste, die nicht aus dem Lagebild kommen (also auch ohne RMM-Recht gelten):
  // „Erkannte Änderungen" = Geräte mit offenen Vorschlägen des Agenten (Karte Dokumentation im Kunden-Überblick, Abnahme Welle 2).
  // „Fernsteuerung nicht abgleichbar“ = Geräte mit einem Fernsteuerungs-Recht, das MeshCentral nicht bestätigen kann
  // (Attention der Console; die Spalte kommt nur mit rmm.view aus der Geräteliste, ohne das Recht bleibt der Filter leer).
  const EXTRA_FILTERS = { vorschlaege: "Erkannte Änderungen", fernsteuerung: "Fernsteuerung nicht abgleichbar" };
  // Dringlichkeit (Abnahme Welle 2, H7): kritisch, Aufmerksamkeit, offline, in Ordnung, ohne Agent — wie lib/rmm-fleet.js.
  const STATE_RANK = { "st-crit": 0, "st-warn": 1, "st-off": 2, "st-ok": 3, "st-none": 4 };

  function columnsFor(mode) {
    return COLUMNS.filter((c) => !c.modes || c.modes.includes(mode));
  }
  function defaultColumns(mode) {
    return columnsFor(mode).filter((c) => c.def && (mode !== "global" || c.defGlobal !== false)).map((c) => c.key);
  }
  // Gespeicherte Wahl ({ customer: [...], global: [...] } oder eine Liste) → gültige Spalten in
  // fester Reihenfolge. Unbekanntes fällt weg; nichts gespeichert → Vorgabe.
  // Die gespeicherte Wahl einer Ansicht ("customer" | "global"), null = nie etwas gewählt. Ältere Einstellungen sind eine Liste für beide.
  function chosenColumns(pref, mode) {
    if (Array.isArray(pref)) return pref;
    return pref && typeof pref === "object" && Array.isArray(pref[mode]) ? pref[mode] : null;
  }
  function normalizeColumns(pref, mode) {
    const list = chosenColumns(pref, mode);
    if (!list) return defaultColumns(mode);
    const want = new Set(list.map(String));
    return columnsFor(mode).filter((c) => want.has(c.key)).map((c) => c.key);
  }

  const isProblem = (r) => ["st-off", "st-crit", "st-warn"].includes(r.health && r.health.st);
  // Filter der Gerätegesundheit (?filter=<Schlüssel>, Katalog public/rmm-health-map.js): alle Zustandsstufen und
  // Merker kommen aus dem Lagebild (r.flags, /api/rmm/fleet?flags=1) — dieselben, aus denen Betriebszustand und
  // Kundenliste zählen, damit die Zahl der Zeilenzahl der Liste entspricht (Review M1). Die Anzeige-Ampel der Zeile
  // (health) stellt „wartet auf Freigabe" vor den Lagebild-Zustand und bewertet Agenten ohne Gerät nach dem Kontakt:
  // danach darf nicht gefiltert werden. Freigabe, Quarantäne und „Agent ohne Gerät" kommen vom Agenten der Zeile
  // selbst (auch Agenten ohne Gerät haben keine Lagebild-Zeile).
  function matchesProblem(r, key) {
    if (key === "freigabe") return Boolean(r.pendingApproval);
    if (key === "quarantaene") return Boolean(r.quarantined);
    if (key === "ohne-geraet") return r.rowKind === "agent";
    if (key === "vorschlaege") return (r.suggestions || 0) > 0;
    if (key === "fernsteuerung") return Boolean(r.meshUnsynced);
    return (r.flags || []).includes(key);
  }
  function filterProblem(rows, key) {
    return key ? rows.filter((r) => matchesProblem(r, key)) : rows;
  }
  // „Älter als 5 Jahre" (?alter=5): Zeilen tragen older5 aus dem Anschaffungsdatum (public/device-age.js).
  function filterOld(rows, on) {
    return on ? rows.filter((r) => r.older5 === true) : rows;
  }
  // Warum eine Zeile zur Suche passt, wenn der Grund nicht in der Zeile steht (lib/device-search.js).
  const MATCH_REASONS = ["Seriennummer", "MAC", "Hostname", "Benutzer", "Tag"];
  function matchHint(reason) {
    return MATCH_REASONS.includes(reason) ? `Treffer: ${reason}` : "";
  }
  function filterSegment(rows, seg) {
    if (seg === "agent") return rows.filter((r) => r.agentId != null);
    if (seg === "ohne") return rows.filter((r) => r.agentId == null);
    if (seg === "probleme") return rows.filter(isProblem);
    if (seg === "dokumentiert") return rows.filter((r) => r.deviceId != null);
    if (seg === "schrank") return rows.filter((r) => r.rackDeviceId != null);
    return rows;
  }

  const text = (v) => String(v == null ? "" : v);
  const byName = (a, b) => text(a.name).localeCompare(text(b.name), "de", { numeric: true });
  // IP numerisch (10.0.0.9 vor 10.0.0.10), sonst Text.
  function ipKey(ip) {
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)/.exec(text(ip));
    return m ? m.slice(1).map((x) => x.padStart(3, "0")).join(".") : `~${text(ip)}`;
  }
  function sortValue(r, key) {
    switch (key) {
      case "zustand": return STATE_RANK[r.health && r.health.st] ?? 9;
      case "verbindung": return r.seenMs == null ? Number.MAX_SAFE_INTEGER : -r.seenMs;
      case "kunde": return text(r.customerName).toLowerCase();
      case "typ": return text(r.type).toLowerCase();
      case "os": return text(r.os).toLowerCase();
      case "standort": return text(r.location).toLowerCase();
      case "ip": return r.ip ? ipKey(r.ip) : "";
      case "updates": return r.updates == null ? -1 : r.updates;
      case "alarme": return r.alerts == null ? -1 : r.alerts;
      case "garantie": return text(r.warranty) || "9999";
      case "alter": return r.ageYears == null ? -1 : r.ageYears;
      default: return text(r.name).toLowerCase();
    }
  }
  // Bei gleichem Zustand zuerst, was den Betrieb trägt (Server, Netzwerk, USV), dann Arbeitsplätze und Drucker, zuletzt Patchfelder
  // und Fachböden (2026-12-23). Ohne Agent haben alle Geräte denselben Zustand – ohne diese Ordnung begann die Liste mit „A“, „A“, „B“,
  // den Patchfeldern. r.kind kommt aus dokuDevicePage.kindOf, r.type ist der Typ als Schlüssel oder Wort.
  const KIND_RANK = { server: 0, network: 1, ups: 2, pc: 3, notebook: 3, printer: 4, mobile: 5 };
  const PASSIVE_TYPE = /patch|fachboden|blindplatte|kabelf|rangier|steckdosenleiste/i;
  function kindRank(r) {
    if (PASSIVE_TYPE.test(text(r.type))) return 9;
    return KIND_RANK[r.kind] ?? 6;
  }
  // Leere Werte stehen immer hinten; bei Gleichstand nach Name. Zustand heißt Dringlichkeit:
  // kritisch, Warnung, offline, in Ordnung, ohne Agent.
  function sortRows(rows, key = "zustand", dir = "asc") {
    const sign = dir === "desc" ? -1 : 1;
    const empty = (v) => v === "" || v === -1;
    return rows.slice().sort((a, b) => {
      const va = sortValue(a, key);
      const vb = sortValue(b, key);
      if (key !== "name" && key !== "zustand" && empty(va) !== empty(vb)) return empty(va) ? 1 : -1;
      if (va < vb) return -sign;
      if (va > vb) return sign;
      return (key === "zustand" ? kindRank(a) - kindRank(b) : 0) || byName(a, b);
    });
  }

  // Zelltext für CSV (und Titel): Zustand mit Zeichen, Zahlen als Zahl.
  function cellText(r, key) {
    switch (key) {
      case "name": return text(r.name);
      case "zustand": return r.health ? `${r.health.sign} ${r.health.word}` : "";
      case "verbindung": return text(r.connection && r.connection.label);
      case "kunde": return text(r.customerName);
      case "typ": return text(r.type);
      case "os": return text(r.os);
      case "standort": return text(r.location);
      case "ip": return text(r.ip);
      case "updates": return r.updates == null ? "" : String(r.updates);
      case "alarme": return r.alerts == null ? "" : String(r.alerts);
      case "tags": return (r.tags || []).join(", ");
      case "ueberwachung": return r.monitor ? text(r.monitor.state) : "";
      case "tickets": return r.tickets == null ? "" : String(r.tickets);
      case "garantie": return text(r.warranty);
      case "alter": return r.ageYears == null ? "" : r.ageYears.toFixed(1).replace(".", ",");
      default: return "";
    }
  }
  // Semikolon und BOM (vor dem Text, beim Herunterladen) — so öffnet Excel mit deutscher
  // Einstellung die Datei ohne Import-Assistent. Formeln am Zellanfang werden entschärft.
  function csvCell(v) {
    let s = text(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  function toCsv(rows, columns, labels) {
    const cols = ["name", ...columns];
    const head = cols.map((k) => csvCell(k === "name" ? "Name" : (labels && labels[k]) || (COLUMNS.find((c) => c.key === k) || {}).label || k));
    return [head.join(";"), ...rows.map((r) => cols.map((k) => csvCell(cellText(r, k))).join(";"))].join("\r\n");
  }

  // Sortierung in der Adresse (Kunde › Geräte): ?sort=ip (aufsteigend) oder ?sort=-ip (absteigend); nur bekannte Schlüssel;
  // die Vorgabe (Dringlichkeit aufsteigend) steht nicht in der Adresse.
  function parseSort(value) {
    const raw = String(value || "");
    const desc = raw.startsWith("-");
    const key = desc ? raw.slice(1) : raw;
    const ok = key === "name" || COLUMNS.some((c) => c.key === key && c.sort);
    return ok ? { key, dir: desc ? "desc" : "asc" } : { key: "zustand", dir: "asc" };
  }
  function sortParam(sort) {
    if (!sort || (sort.key === "zustand" && sort.dir === "asc")) return "";
    return `${sort.dir === "desc" ? "-" : ""}${sort.key}`;
  }
  const api = { COLUMNS, RMM_COLUMNS, segmentsFor, docuColumns, EXTRA_FILTERS, parseSort, sortParam, columnsFor, defaultColumns, chosenColumns, normalizeColumns, isProblem, filterSegment, filterOld, matchHint, matchesProblem, filterProblem, sortRows, cellText, csvCell, toCsv };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuDeviceTable = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Oberfläche (nur im Browser)
// ================================================================================================

let dtState = null;
const DT_PAGE_SIZE = 100;
const DT_PREF_KEY = "device-table-columns";
const DT_ICON_COLS = stackIcon.svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>', 16);
const DT_ICON_CSV = stackIcon("download", 16);

// Spaltenwahl je Person. Bis die Routen von Paket A live sind, antwortet der Server 404 — dann still
// die Vorgabe (kein Fehler, keine Meldung).
async function dtLoadPrefs() {
  try {
    const r = await api(`/api/me/prefs/${DT_PREF_KEY}`);
    return r && r.value ? r.value : null;
  } catch {
    return null;
  }
}

function dtIcon(kind) {
  return typeof dpIcon === "function" ? dpIcon(kind) : "";
}

// --- Zeilen ------------------------------------------------------------------------------------

// Agent-Zustand für healthOf (online|stale|never|offline) aus agentContact (app.js).
function dtContactOf(agent) {
  const c = agentContact(agent);
  return c.dot === "st-ok" ? "online" : c.dot === "is-stale" ? "stale" : /noch nie/.test(c.label) ? "never" : "offline";
}
function dtSeenMs(agent, device) {
  const t = [agent && (agent.service_mode && agent.last_heartbeat_at ? agent.last_heartbeat_at : agent.last_seen_at), device && device.last_seen_at]
    .filter(Boolean).map((x) => new Date(x).getTime()).filter((x) => !Number.isNaN(x));
  return t.length ? Math.max(...t) : null;
}

// Hardwarealter einer Zeile aus dem Anschaffungsdatum (Berliner Kalendertag, public/device-age.js):
// ohne Datum, ungültig oder in der Zukunft kein Alter (null), nie geschätzt.
function dtAgeOf(acquired) {
  const A = window.dokuDeviceAge;
  const today = A.berlinToday();
  return { acquired: acquired || "", ageYears: A.ageYears(acquired, today), older5: A.isOlderThan(acquired, 5, today) };
}

// Kunde: Doku-Geräte, Agenten ohne Gerät und Schrankgeräte ohne Doku-Datensatz — je Maschine eine
// Zeile (device-list-merge.js), dazu Lagebild (Zustand, Befunde, Updates), Tags, Garantie, Extras.
function dtCustomerRows() {
  const s = dtState;
  const M = window.dokuDeviceListMerge;
  const P = window.dokuDevicePage;
  const q = s.serverFiltered ? "" : s.filter.trim().toLowerCase();
  const devices = q
    ? s.items.filter((d) => [d.name, d.ip_adresse, d.geraetetyp, d.os, d.location_name].some((v) => String(v || "").toLowerCase().includes(q)))
    : s.items;
  // Agenten ohne Gerät und Schrankgeräte filtert der Suchbegriff immer im Browser (Fixrunde 3, I2).
  const deviceIds = new Set(devices.map((d) => d.id));
  const found = M.searchUnlinked(s.agents, s.racks, s.filter.trim().toLowerCase());
  const agents = found.agents.filter((a) => a.general_device_id == null || deviceIds.has(a.general_device_id));
  const merged = M.mergeDeviceRows(
    devices.map((d) => ({ id: d.id, name: d.name, type: d.geraetetyp || "", location: d.location_name || "", tags: d.tags || [] })),
    agents.map(toMergeAgent), found.racks);
  const byDevice = new Map(s.items.map((d) => [d.id, d]));
  const byAgent = new Map(s.agents.map((a) => [a.id, a]));
  const byFile = new Map((s.fileItems || []).map((i) => [i.key, i]));
  const cid = s.customerId;
  // Ohne rmm.view kennt die Liste weder Agent noch Kontakt noch Alarme (die Routen liefern sie nicht): Zustand „nur mit RMM-Recht“
  // statt „ohne Agent“, Verbindung und Alarme „–“ – nie der letzte Lauf des Collectors (Review Welle I).
  const rmm = can("rmm.view");
  return M.filterByTag(M.filterByType(merged, s.type), s.tag)
    .filter((r) => !s.location || (r.location || "") === s.location)
    .map((r) => {
      const d = r.deviceId != null ? byDevice.get(r.deviceId) : null;
      const a = r.agentId != null ? byAgent.get(r.agentId) : null;
      const fleet = r.deviceId != null ? s.fleetById.get(r.deviceId) || null : null;
      const fileKey = r.deviceId != null ? `g${r.deviceId}` : r.rackDeviceId != null ? `r${r.rackDeviceId}` : "";
      const file = byFile.get(fileKey) || null;
      const extras = s.extras ? s.extras.get(fileKey) : null;
      const rack = r.rackDeviceId != null ? (s.racks || []).find((x) => x.id === r.rackDeviceId) : null;
      const health = rack
        ? { st: "st-none", sign: "–", word: "nur Schrank" }
        : P.healthOf({ rmm, hasAgent: Boolean(a), pending: Boolean(a && a.approval_pending_at), fleet, contact: a ? dtContactOf(a) : null, worstAlert: d && d.open_alerts ? "warning" : null });
      const conn = !rmm ? { dot: "is-never", label: "" } : a ? agentContact(a) : d ? deviceStatus(d, null) : { dot: "is-never", label: "" };
      return {
        key: r.key,
        // Routenschlüssel wie in der Adresse: Zahl, agent-<id>, r<id>.
        dev: r.deviceId != null ? String(r.deviceId) : r.agentId != null ? `agent-${r.agentId}` : `r${r.rackDeviceId}`,
        deviceId: r.deviceId, agentId: r.agentId, rackDeviceId: r.rackDeviceId != null ? r.rackDeviceId : null,
        customerId: cid, customerName: s.customer.name, name: r.name,
        kind: P.kindOf(r.type, (fleet && fleet.os) || (d && d.os) || (a && a.os)),
        type: r.type, os: (fleet && fleet.os) || (d && d.os) || (a && a.os) || "",
        location: r.location || "", ip: (d && d.ip_adresse) || (a && a.ip_address) || "",
        health, issues: fleet ? fleet.issues || [] : [],
        // Nur dokumentiert, nie gemeldet: kein Kontakt („–"), der Zustand sagt schon „ohne Agent".
        connection: { dot: conn.dot, label: a || (d && d.last_seen_at) ? conn.label : "" },
        seenMs: rmm ? dtSeenMs(a, d) : null,
        updates: fleet ? fleet.patchesOpen : a && file ? file.patchesOpen : null,
        // Alarme hängen am Doku-Gerät: ohne Gerät (nur Agent, nur Schrank) oder ohne RMM-Recht „–" statt einer geratenen 0.
        alerts: d && rmm ? d.open_alerts || 0 : null,
        tags: r.tags || [],
        warranty: file ? file.warrantyUntil || "" : "",
        ...dtAgeOf(file ? file.acquiredAt : ""),
        matchReason: d ? d.match_reason || null : null,
        maintenance: Boolean(fleet && fleet.inMaintenance),
        pendingReboot: Boolean(a && a.heartbeat_state === "pending_reboot"),
        // Filter der Gerätegesundheit (?filter=…): Merker aus dem Lagebild, Freigabe und Quarantäne vom Agenten.
        flags: fleet ? fleet.flags || [] : [],
        suggestions: d ? d.pending_suggestions || 0 : 0,
        meshUnsynced: Boolean(d && d.mesh_unsynced),
        pendingApproval: Boolean(a && a.approval_pending_at),
        quarantined: Boolean(a && a.status === "quarantined"),
        origin: r.deviceId != null ? "" : rack ? (rack.rackName ? `in ${rack.rackName}` : "") : "nur Agent",
        rowKind: r.deviceId != null ? "device" : rack ? "rack" : "agent",
        // undefined = lädt noch („…"); nach dem Sammelaufruf ohne Eintrag (Agent ohne Gerät) → null („–").
        monitor: s.extras ? (extras ? extras.monitor : null) : undefined,
        tickets: s.extras ? (extras ? extras.tickets : null) : undefined,
        selectable: r.deviceId != null || r.agentId != null,
      };
    });
}

// Global: eine Seite vom Server (/api/device-file-list-all), Zustand aus dem Lagebild.
function dtGlobalRows() {
  const s = dtState;
  const P = window.dokuDevicePage;
  const ext = s.extras;
  return (s.items || []).map((i) => {
    const rack = i.source === "rack";
    const seen = i.lastSeenAt ? new Date(i.lastSeenAt).getTime() : null;
    const on = i.hasAgent ? agentOnlineState(i.lastSeenAt) : null;
    const contact = !on ? null : on.kind === "ok" ? "online" : on.kind === "stale" ? "stale" : i.lastSeenAt ? "offline" : "never";
    const health = rack ? { st: "st-none", sign: "–", word: "nur Schrank" }
      : P.healthOf({ hasAgent: i.hasAgent, pending: false, fleet: i.fleetState ? { state: i.fleetState, issues: i.issues || [] } : null, contact, worstAlert: i.openAlerts ? "warning" : null });
    const e = ext ? ext.get(i.key) : null;
    return {
      key: i.key, dev: rack ? i.key : i.key.slice(1), deviceId: rack ? null : Number(i.key.slice(1)), agentId: i.agentId || null,
      rackDeviceId: rack ? Number(i.key.slice(1)) : null, customerId: i.customerId, customerName: i.customerName || "",
      name: i.name, kind: P.kindOf(i.kind, i.os), type: typeLabel(i.kind), os: i.os || "", location: i.location || "", ip: i.ip || "",
      health, issues: i.issues || [],
      connection: on ? { dot: on.kind === "ok" ? "st-ok" : on.kind === "stale" ? "is-stale" : "is-never", label: on.label } : { dot: "is-never", label: "" },
      seenMs: seen, updates: i.hasAgent ? i.patchesOpen || 0 : null, alerts: rack ? null : i.openAlerts || 0, tags: [],
      warranty: i.warrantyUntil || "", ...dtAgeOf(i.acquiredAt), matchReason: i.matchReason || null,
      maintenance: Boolean(i.inMaintenance), pendingReboot: Boolean(i.pendingReboot),
      origin: "", rowKind: rack ? "rack" : "device", monitor: ext ? (e ? e.monitor : null) : undefined, tickets: null,
      selectable: !rack, source: i.source,
    };
  });
}

function dtRows() {
  const T = window.dokuDeviceTable;
  const s = dtState;
  if (s.mode === "global") return dtGlobalRows();
  const all = dtCustomerRows();
  s.segmentCounts = Object.fromEntries(T.segmentsFor(s.hasAgents).map(([k]) => [k, T.filterSegment(all, k).length]));
  return T.sortRows(T.filterOld(T.filterProblem(T.filterSegment(all, s.segment), s.problem), s.old), s.sort.key, s.sort.dir);
}

// --- Kunde › Geräte ----------------------------------------------------------------------------

async function renderCustomerDeviceTable(customerId, query) {
  // Von einer Geräteseite hierher: oben beginnen (device-page-ui.js, Review B, M1). Späte Antworten
  // nach einem weiteren Routenwechsel zeichnen nichts mehr (M2).
  dpEnterPlace(`${customerId}:geraete`);
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Geräte …");
  const T = window.dokuDeviceTable;
  const q0 = query || new URLSearchParams();
  const filterParam = q0.get("filter") || "";
  const rmm = can("rmm.view");
  // Filter der Gerätegesundheit (Katalog public/rmm-health-map.js): nur mit RMM-Recht, denn die Merker kommen aus dem Lagebild.
  const problem = (rmm && window.dokuRmmHealth && window.dokuRmmHealth.isDeviceFilter(filterParam)) || Object.prototype.hasOwnProperty.call(T.EXTRA_FILTERS, filterParam) ? filterParam : "";
  // ?q= und ?standort= aus der Adresse (auch von alten Links und aus dem Pfad der Geräteseite).
  const qFromHash = (q0.get("q") || "").trim();
  const standort = (q0.get("standort") || "").trim();
  const [overview, agentsRes, { customer }, fileList, reenrollRes, uploadsRes, tagRes, fleetRes, prefs] = await Promise.all([
    api(`/api/customers/${customerId}/devices-overview?limit=${DT_PAGE_SIZE}${qFromHash ? `&q=${encodeURIComponent(qFromHash)}` : ""}`),
    // Agenten, Freigaben, Inventar und Lagebild nur mit rmm.view (die Routen verlangen es).
    rmm ? api(`/api/customers/${customerId}/agents`).catch(() => null) : null,
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/device-file-list`).catch(() => null),
    rmm ? api(`/api/customers/${customerId}/agent-reenrollments`).catch(() => ({ items: [] })) : { items: [] },
    rmm ? api(`/api/customers/${customerId}/inventory-uploads`).catch(() => null) : null,
    api(`/api/customers/${customerId}/tags`).catch(() => null),
    rmm ? api(`/api/rmm/fleet?customer=${customerId}&pageSize=500&flags=1`).catch(() => null) : null,
    dtLoadPrefs(),
  ]);
  if (dpRouteMoved(token)) return;
  if (tagRes && tagRes.tags) customerTagsCache = tagRes.tags;
  const fileItems = fileList ? fileList.items || [] : [];
  const agents = agentsRes ? agentsRes.items : [];
  // Ohne Agent (oder ohne RMM-Recht) die Ansicht der Dokumentation: eigene Spalten, eigener Umschalter.
  // Scheitert der Abruf, bleibt die Ansicht mit Zustand und Verbindung: „kein Agent“ wäre dann geraten.
  const hasAgents = agentsRes ? agents.some((a) => !["revoked", "disabled"].includes(a.status)) : rmm;
  const columnsAll = T.normalizeColumns(prefs, "customer");
  dtState = {
    mode: "customer", customerId: String(customerId), customer,
    items: overview.items, total: overview.total,
    agents, hasAgents,
    fleetById: new Map(((fleetRes && fleetRes.items) || []).map((i) => [i.id, i])),
    fileItems,
    racks: fileItems.filter((i) => i.source === "rack").map((i) => ({ id: Number(String(i.key).slice(1)), name: i.name, kind: i.kind, location: i.location, rackName: i.rackName || "" })),
    reenrollments: reenrollRes.items || [], uploads: uploadsRes ? uploadsRes.items || [] : [],
    tagVocab: ((tagRes && tagRes.tags) || []).map((t) => t.name),
    // Alles, was die Tabelle filtert oder ordnet, steht in der Adresse (Live-Check B2): ein Link mit anderen
    // Parametern zeigt nie einen Rest der vorigen Suche.
    filter: qFromHash, serverFiltered: Boolean(qFromHash),
    segment: T.segmentsFor(hasAgents).some(([k]) => k === filterParam) ? filterParam : "", problem,
    type: (q0.get("typ") || "").trim(), tag: (q0.get("tag") || "").trim(), location: standort,
    // „Älter als 5 Jahre" (Dashboard › Kunden, Spalte „> 5 Jahre"): ?alter=5.
    old: q0.get("alter") === "5",
    sort: T.parseSort(q0.get("sort")),
    // columnsAll: die gespeicherte Wahl für alle Kunden, columns: was dieser Kunde davon zeigt.
    selected: new Map(), prefs, columnsAll, columns: hasAgents ? columnsAll : T.docuColumns(columnsAll, Boolean(T.chosenColumns(prefs, "customer"))),
    extras: null,
  };
  setHeaderPath([customer.name, `#/kunden/${customerId}`], "Geräte");
  setShellCustomer(customer);
  view.innerHTML = `
    ${customerSlotHtml({ title: "Geräte", cls: "no-print", actions: dtHeadActionsHtml() })}
    <div id="dt-flow" hidden></div>
    <div class="work-body dt-body" id="dt-main">
      <div class="hint-bars" id="dt-hints">${dtHintsHtml()}</div>
      ${dtToolbarHtml()}
      ${dtBulkBarHtml()}
      <div class="table-wrap is-framed dt-wrap${hasAgents ? "" : " is-docu"}"><table class="data-table is-dense is-cards" id="dt-table"></table></div>
      <div class="dt-foot" id="dt-foot"></div>
    </div>`;
  dtWireHints();
  dtWireToolbar();
  dtWireBulk();
  dtRenderTable();
  // Kombinierter Import aus „Daten importieren" (Kundenkopf, openImportStartDialog): läuft hier.
  if (pendingWorkbookImport) {
    pendingWorkbookImport = false;
    dtStartFlow(renderWorkbookImportStep1);
  }
  if (pendingCombinedImport) {
    const { locationId } = pendingCombinedImport;
    pendingCombinedImport = null;
    dtStartFlow((host, cid, r) => renderCombinedImportStep1(host, cid, r, locationId));
  }
  // „Geräte zusammenführen" aus RMM › Abgleich (rmm-reconcile-ui.js): ?werkzeug=dubletten öffnet die
  // vorhandene Doppel-Einträge-Suche (Importieren › Werkzeuge) direkt. Das Merkmal verschwindet aus der
  // Adresse, damit die Liste nach dem Zusammenführen nicht erneut in die Suche springt.
  if (q0.get("werkzeug") === "dubletten" && meState.canWrite) {
    history.replaceState(null, "", `#/kunden/${customerId}/geraete`);
    dtStartFlow(renderDuplicatesScreen);
  }
}

// Import-/Werkzeug-Abläufe zeichnen sich in einen eigenen Behälter; nach dem Ablauf
// (renderRecordListSection auf diesem Behälter) geht es zurück zur Geräteliste.
function dtStartFlow(run) {
  const main = document.getElementById("dt-main");
  const host = document.getElementById("dt-flow");
  if (!main || !host) return;
  main.hidden = true;
  host.hidden = false;
  host.__afterRecordFlow = () => route();
  run(host, dtState.customerId, GENERAL_DEVICES_RT());
}

// --- Hinweisleisten (Kunde) ----------------------------------------------------------------------
// Je Art EINE Zeile: Zeichen + Anzahl als Wort, Namen, Hauptaktion rechts; Einzelheiten aufklappbar.
const DT_HINT_MARK = { warn: "!", danger: "!", info: "i" };
function dtHintHtml({ tone, title, body, action, more, moreLabel }) {
  const cls = tone === "warn" ? " st-warn" : tone === "danger" ? " st-crit" : "";
  return `<div class="hint-bar${cls}" role="status">
    <span class="hint-bar-text"><strong><span aria-hidden="true">${DT_HINT_MARK[tone] || "i"}</span> ${escapeHtml(title)}:</strong> ${body}</span>
    ${more ? `<details class="fold is-plain dev-hint-more"><summary>${escapeHtml(moreLabel || "Einzelheiten")}</summary>${more}</details>` : ""}
    ${action ? `<span class="cluster">${action}</span>` : ""}
  </div>`;
}
function dtNames(htmlNames) {
  const shown = htmlNames.slice(0, 3).join(", ");
  const rest = htmlNames.length - 3;
  return rest > 0 ? `${shown} <span class="muted">und ${rest} weitere</span>` : shown;
}

// Hinweisleiste „Filter: …" über der Tabelle (Filter der Gerätegesundheit aus dem Dashboard).
function dtFilterHintHtml(key) {
  const label = window.dokuDeviceTable.EXTRA_FILTERS[key] || (window.dokuRmmHealth ? window.dokuRmmHealth.filterLabel(key) : key);
  return `<div class="hint-bar" role="status"><span class="hint-bar-text"><strong>Filter:</strong> ${escapeHtml(label)}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-dt-clear-filter>Filter entfernen</button></div>`;
}

function dtHintsHtml() {
  const s = dtState;
  const cid = s.customerId;
  const parts = [];
  if (s.problem) parts.push(dtFilterHintHtml(s.problem));
  // F2: Schrankgerät könnte zu einem Doku-Gerät gehören (dieselbe Ähnlichkeitsfunktion wie das
  // Verknüpfen-Formular der Schrankgeräte-Seite, device-file-ui.js suggestLinkCandidates).
  const rackItems = (s.fileItems || []).filter((i) => i.source === "rack");
  const generalItems = (s.fileItems || []).filter((i) => i.source === "general");
  const withSuggestion = rackItems.filter((r) => suggestLinkCandidates(r.name, generalItems, 1).length > 0);
  if (withSuggestion.length) {
    const n = withSuggestion.length;
    parts.push(dtHintHtml({
      tone: "info",
      title: `${n} Schrankgerät${n === 1 ? "" : "e"} mit möglichem Gegenstück`,
      body: `könnte${n === 1 ? "" : "n"} zu ${n === 1 ? "einem Gerät" : "Geräten"} der Liste gehören`,
      // Verknüpfen schreibt (PATCH …/inventory); Nur-Lesen-Rollen bekommen keinen Knopf in eine Sackgasse.
      action: meState.canWrite ? `<a class="btn btn-secondary btn-sm" href="#/kunden/${cid}/geraete/${escapeHtml(withSuggestion[0].key)}">Prüfen und verknüpfen</a>` : "",
    }));
  }
  // Wartende Agenten freigeben (approveAgents, dieselbe Funktion wie Konfiguration › Freigaben).
  // Unter „Ohne Agent" keine Freigabe-Leiste (device-list-merge.js pendingAgentsFor).
  const pending = window.dokuDeviceListMerge.pendingAgentsFor(s.agents, s.segment);
  if (pending.length) {
    const mayApprove = can("rmm.agent.quarantine");
    const link = (a) => `<a href="#/kunden/${cid}/geraete/${a.general_device_id ? a.general_device_id : `agent-${a.id}`}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a>`;
    const one = pending.length === 1 ? pending[0] : null;
    parts.push(dtHintHtml({
      tone: "warn",
      title: `${pending.length} ${one ? "Agent wartet" : "Agenten warten"} auf Freigabe`,
      body: one ? `${link(one)} <span class="text-xs muted">${escapeHtml([one.location_name, one.ip_address, one.agent_version].filter(Boolean).join(" · "))}</span>` : dtNames(pending.map(link)),
      action: !mayApprove ? `<span class="text-xs muted">Zum Freigeben fehlt das Recht.</span>`
        : one ? `<button type="button" class="btn btn-secondary btn-sm" data-approve="${one.id}">Freigeben …</button>`
        : `<button type="button" class="btn btn-primary btn-sm" data-approve-all>Alle ${pending.length} freigeben …</button>`,
      more: `<p class="mt-0 mb-2 text-xs muted measure">Sie melden schon, bekommen aber keine Befehle, keine Onboarding-Jobs und keine geheimen Parameter. Nur freigeben, was wirklich zu diesem Kunden gehört.</p>
        ${one ? "" : `<ul class="rel-list">${pending.map((a) => `<li class="gap-3 flex-wrap rel-item">${link(a)}
          <span class="text-xs muted">${escapeHtml([a.location_name, a.ip_address, a.agent_version].filter(Boolean).join(" · "))}</span>
          ${mayApprove ? `<button type="button" class="ml-auto btn btn-secondary btn-sm" data-approve="${a.id}">Freigeben …</button>` : ""}</li>`).join("")}</ul>`}`,
      moreLabel: one ? "Was heißt das?" : "Einzeln anzeigen",
    }));
  }
  const re = s.reenrollments || [];
  if (re.length) {
    const r1 = re.length === 1 ? re[0] : null;
    const mayDecide = can("rmm.agent.link");
    parts.push(dtHintHtml({
      tone: "danger",
      title: `${re.length} ${r1 ? "Neuanmeldung wartet" : "Neuanmeldungen warten"} auf Freigabe`,
      body: dtNames(re.map((r) => `<strong>${escapeHtml(r.hostname)}</strong>`)),
      action: r1 && mayDecide ? `<button type="button" class="btn btn-secondary btn-sm reenroll-approve-btn" data-id="${r1.id}" data-name="${escapeHtml(r1.hostname)}">Freigeben</button>
        <button type="button" class="btn btn-ghost btn-sm reenroll-reject-btn" data-id="${r1.id}" data-name="${escapeHtml(r1.hostname)}">Ablehnen</button>`
        : r1 ? `<span class="text-xs muted">Zum Entscheiden fehlt das Recht.</span>` : "",
      more: reenrollmentsSectionHtml(r1 ? [] : re) || `<p class="m-0 text-xs muted measure">Ein Rechner hat sich mit der Identität eines Agenten angemeldet, der sich noch meldet (Neuaufsetzen, Hardwaretausch). Bis zur Freigabe behält der bisherige Agent seinen Zugang. Nur freigeben, wenn der Rechner wirklich neu aufgesetzt oder ersetzt wurde.</p>`,
      moreLabel: r1 ? "Was heißt das?" : "Einzeln anzeigen",
    }));
  }
  const up = s.uploads || [];
  if (up.length) {
    const u1 = up.length === 1 ? up[0] : null;
    parts.push(dtHintHtml({
      tone: "info",
      title: `${up.length} eingegangene${u1 ? "s Inventar wartet" : " Inventare warten"} auf Prüfung`,
      body: u1 ? `<strong>${escapeHtml(u1.source_host)}</strong> <span class="text-xs muted">${window.stackFormat.dateTime(u1.received_at)}</span>`
        : dtNames(up.map((u) => `<strong>${escapeHtml(u.source_host)}</strong>`)),
      action: u1 && meState.canWrite ? `<button type="button" class="btn btn-primary btn-sm upload-review-btn" data-id="${u1.id}">Prüfen</button>
        <button type="button" class="btn btn-ghost btn-sm upload-discard-btn" data-id="${u1.id}" data-name="${escapeHtml(u1.source_host)}">Verwerfen</button>` : "",
      more: u1 ? "" : `<p class="mt-0 mb-2 text-xs muted">Was ein Agent schickt, wartet hier — übernommen wird nichts von allein.</p><ul class="rel-list">${up.map((u) => uploadRowHtml(cid, u)).join("")}</ul>`,
      moreLabel: "Einzeln anzeigen",
    }));
  }
  return parts.join("");
}

function dtWireHints() {
  const root = document.getElementById("dt-hints");
  if (!root) return;
  const reload = () => route();
  root.querySelector("[data-dt-clear-filter]")?.addEventListener("click", () => {
    dtState.problem = "";
    root.innerHTML = dtHintsHtml();
    dtWireHints();
    dtSyncHash();
    dtRenderTable();
  });
  root.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", async () => {
    if (await approveAgents([Number(b.dataset.approve)])) reload();
  }));
  root.querySelector("[data-approve-all]")?.addEventListener("click", async () => {
    const ids = [...root.querySelectorAll("[data-approve]")].map((b) => Number(b.dataset.approve));
    if (await approveAgents(ids)) reload();
  });
  // Neuanmeldungen (Freigeben/Ablehnen) und Inventar (Prüfen/Verwerfen): wireAgentsView auf die Leiste.
  wireAgentsView(dtState.customerId, reload, root);
}

// --- Werkzeugleiste -------------------------------------------------------------------------------

// Hauptaktion und Werkzeuge der Geräteliste stehen wie auf jedem Reiter im Kopf: der Kundenrahmen übernimmt den Knopf und sortiert das
// Menü in sein Mehr-Menü ein (customer-tabs-ui.js). Bis 2026-12-23 standen sie in einer zweiten Zeile über der Tabelle.
function dtHeadActionsHtml() {
  const cid = dtState.customerId;
  const mayWrite = meState.canWrite;
  const rmm = can("rmm.view");
  // Alles Seltene im Mehr-Menü (Knopf-Inventar W3): Agent, Bericht, Importe, Werkzeuge – je ein Ort.
  const moreItems = [
    ...(rmm && can("rmm.enrollment.manage") ? [{ label: "Agent installieren", href: `#/kunden/${cid}/rmm?abschnitt=installation` }] : []),
    ...(rmm ? [{ label: "Compliance-Bericht", href: `#/kunden/${cid}/geraete/bericht` }] : []),
    ...(mayWrite ? [
      { group: "Importieren" },
      { label: "Netzwerk-Scan / Re-Scan", id: "dev-scan-import-btn" },
      { label: "Excel-Import", id: "dev-excel-import-btn" },
      { label: "Excel-Mappe (alle Blätter)", id: "dev-workbook-import-btn" },
      { group: "Aufräumen" },
      { label: "Doppel-Einträge finden", id: "dev-duplicates-btn" },
      { label: "Gerätetypen aus MAC nachtragen", id: "dev-fill-types-btn" },
    ] : []),
  ];
  return `${mayWrite ? `<button type="button" class="btn btn-primary" id="dev-add-btn">${PLUS_ICON} Gerät anlegen</button>` : ""}
    ${moreItems.length ? toolsMenuHtml(moreItems, { id: "dev-import", label: "Werkzeuge" }) : ""}`;
}

function dtToolbarHtml() {
  const s = dtState;
  const M = window.dokuDeviceListMerge;
  const T = window.dokuDeviceTable;
  const opt = (v, label, cur) => `<option value="${escapeHtml(v)}"${String(v).toLowerCase() === String(cur || "").toLowerCase() ? " selected" : ""}>${escapeHtml(label)}</option>`;
  if (s.mode === "global") return dtGlobalToolbarHtml();
  const allRows = M.mergeDeviceRows(s.items.map((d) => ({ id: d.id, name: d.name, type: d.geraetetyp || "" })), s.agents.map(toMergeAgent), s.racks);
  const types = M.typesOf(allRows);
  const locations = [...new Set([...s.items.map((d) => d.location_name), ...s.racks.map((r) => r.location)].filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  if (s.location && !locations.includes(s.location)) locations.unshift(s.location);
  const allTags = [...new Set([...(s.tagVocab || []), ...s.items.flatMap((d) => d.tags || [])])].filter(Boolean).sort((a, b) => a.localeCompare(b, "de"));
  const rmm = can("rmm.view");
  // Ohne Agent lohnt der Umschalter nur, wenn es Geräte gibt, die allein im Schrank stehen.
  const showSegments = s.hasAgents || (s.racks.length > 0 && (s.total || s.items.length) > 0);
  return `<div class="list-toolbar is-dense" role="search" data-filter-fold>
    <div class="list-toolbar-filters">
      ${showSegments ? `<div class="segmented" id="dt-segments" role="group" aria-label="Geräte filtern">${T.segmentsFor(s.hasAgents).map(([k, label]) =>
        `<button type="button" class="seg-btn${s.segment === k ? " is-active" : ""}" data-seg="${k}" aria-pressed="${s.segment === k}">${escapeHtml(label)} <span class="chip-count" data-seg-count="${k}"></span></button>`).join("")}</div>` : ""}
      ${types.length > 1 ? `<select id="dt-type" aria-label="Typ"><option value="">Alle Typen</option>${types.map((t) => opt(t, t, s.type)).join("")}</select>` : ""}
      ${locations.length ? `<select id="dt-location" aria-label="Standort"><option value="">Alle Standorte</option>${locations.map((l) => opt(l, l, s.location)).join("")}</select>` : ""}
      ${allTags.length ? `<select id="dt-tag" aria-label="Tag"><option value="">Alle Tags</option>${allTags.map((t) => opt(t, t, s.tag)).join("")}</select>` : ""}
      ${s.fileItems.some((i) => i.acquiredAt) || s.old ? `<label class="check"><input type="checkbox" id="dt-old"${s.old ? " checked" : ""}> Älter als 5 Jahre</label>` : ""}
    </div>
    <div class="list-toolbar-search"><input type="search" id="dt-search" placeholder="Name, IP, MAC, Tag …" title="${rmm ? "Name, IP, MAC, Seriennummer, Tag, Benutzer" : "Name, IP, MAC, Seriennummer, Tag"}" aria-label="Geräte suchen" value="${escapeHtml(s.filter)}"></div>
    <div class="list-toolbar-actions">${dtColumnCsvButtonsHtml()}</div>
  </div>`;
}

function dtColumnCsvButtonsHtml() {
  return `<button type="button" class="btn-icon" id="dt-columns" title="Spalten wählen" aria-label="Spalten wählen">${DT_ICON_COLS}</button>
    <button type="button" class="btn-icon" id="dt-csv" title="Als CSV exportieren (gefilterte Zeilen)" aria-label="Als CSV exportieren">${DT_ICON_CSV}</button>`;
}

// Filter in der Adresse halten (Zurück, Lesezeichen) — ohne Neuaufbau (replaceState, kein hashchange).
function dtSyncHash() {
  const s = dtState;
  if (s.mode !== "customer") return;
  const p = new URLSearchParams();
  if (s.problem || s.segment) p.set("filter", s.problem || s.segment);
  if (s.filter.trim()) p.set("q", s.filter.trim());
  if (s.location) p.set("standort", s.location);
  if (s.type) p.set("typ", s.type);
  if (s.tag) p.set("tag", s.tag);
  if (s.old) p.set("alter", "5");
  const sort = window.dokuDeviceTable.sortParam(s.sort);
  if (sort) p.set("sort", sort);
  const qs = p.toString();
  history.replaceState(null, "", `#/kunden/${s.customerId}/geraete${qs ? `?${qs}` : ""}`);
}

function dtWireToolbar() {
  const s = dtState;
  if (s.mode === "global") return dtWireGlobalToolbar();
  const cid = s.customerId;
  const rt = GENERAL_DEVICES_RT();
  document.getElementById("dt-segments")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-seg]");
    if (!b) return;
    s.segment = b.dataset.seg;
    s.problem = "";   // ein Segment ersetzt den Filter der Gerätegesundheit
    document.querySelectorAll("#dt-segments [data-seg]").forEach((x) => {
      const on = x === b;
      x.classList.toggle("is-active", on);
      x.setAttribute("aria-pressed", String(on));
    });
    // Die Freigabe-Leiste hängt am Filter (unter „Ohne Agent" keine).
    const hints = document.getElementById("dt-hints");
    if (hints) { hints.innerHTML = dtHintsHtml(); dtWireHints(); }
    dtSyncHash();
    dtRenderTable();
  });
  document.getElementById("dt-type")?.addEventListener("change", (e) => { s.type = e.target.value; dtSyncHash(); dtRenderTable(); });
  document.getElementById("dt-tag")?.addEventListener("change", (e) => { s.tag = e.target.value; dtSyncHash(); dtRenderTable(); });
  document.getElementById("dt-location")?.addEventListener("change", (e) => { s.location = e.target.value; dtSyncHash(); dtRenderTable(); });
  document.getElementById("dt-old")?.addEventListener("change", (e) => { s.old = e.target.checked; dtSyncHash(); dtRenderTable(); });
  // Suche: solange alles geladen ist, filtert der Browser. Liegt auf dem Server mehr, fragt die Suche
  // dort — sonst fände sie nur, was zufällig auf der ersten Seite steht.
  const search = document.getElementById("dt-search");
  let timer = null;
  let request = 0;
  search?.addEventListener("input", () => {
    s.filter = search.value;
    dtSyncHash();
    // Sofort die Felder, die schon geladen sind (Name, IP, Typ, Betriebssystem, Standort); der Server
    // ergänzt MAC, Seriennummer, Tags und mit rmm.view Hostname und Benutzer (lib/device-search.js).
    dtRenderTable();
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = s.filter.trim();
      // Anfragezähler (Review B, M2): eine langsame ältere Antwort („a") überschreibt nie die neuere („ab").
      const mine = ++request;
      let page;
      try {
        page = await api(`/api/customers/${cid}/devices-overview?limit=${DT_PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
      } catch (err) {
        if (mine === request && dtState === s) stackDialog.error(err.message || "Suche fehlgeschlagen.");
        return;
      }
      if (mine !== request || dtState !== s) return;
      s.items = page.items;
      s.total = page.total;
      s.serverFiltered = Boolean(q);
      dtRenderTable();
    }, 250);
  });
  // Pflege der Doku-Geräte (Abschluss-Fixrunde 2, D2): Gerät anlegen, Importe, Werkzeuge.
  wireToolsMenu("dev-import");
  document.getElementById("dev-add-btn")?.addEventListener("click", () => openDeviceEditDialog(cid, null));
  document.getElementById("dev-scan-import-btn")?.addEventListener("click", () => dtStartFlow(renderScanImportStep1));
  document.getElementById("dev-excel-import-btn")?.addEventListener("click", () => dtStartFlow(renderExcelImportStep1));
  document.getElementById("dev-workbook-import-btn")?.addEventListener("click", () => dtStartFlow(renderWorkbookImportStep1));
  document.getElementById("dev-duplicates-btn")?.addEventListener("click", () => dtStartFlow(renderDuplicatesScreen));
  let fillRunning = false;
  document.getElementById("dev-fill-types-btn")?.addEventListener("click", async () => {
    if (fillRunning) return;
    fillRunning = true;
    try { if ((await fillDeviceTypesFromMac(cid)) > 0) route(); } finally { fillRunning = false; }
  });
  dtWireColumnsCsv(rt);
}

function dtWireColumnsCsv() {
  document.getElementById("dt-columns")?.addEventListener("click", dtChooseColumns);
  document.getElementById("dt-csv")?.addEventListener("click", dtExportCsv);
}

// Spaltenwahl: Dialog mit Ankreuzfeldern, gespeichert je Person (Paket A: /api/me/prefs).
async function dtChooseColumns() {
  const T = window.dokuDeviceTable;
  const s = dtState;
  // Kunde ohne Agent: die Spalten aus dem RMM stehen nicht zur Wahl, ihre gespeicherte Auswahl bleibt für die anderen Kunden erhalten.
  const docu = s.mode === "customer" && !s.hasAgents;
  const cols = T.columnsFor(s.mode).filter((c) => !docu || !T.RMM_COLUMNS.includes(c.key));
  const chosen = await rmmDialog(`
    <h2>Spalten wählen</h2>
    <form id="dt-cols-form" class="stack" data-form-layout="off">
      <p class="m-0 text-sm muted">Name, Zustandsstreifen, Auswahl und Zeilenmenü stehen immer da. Die Wahl gilt für ${s.mode === "global" ? "RMM › Alle Geräte" : "die Geräte aller Kunden"} und wird für dich gespeichert.</p>
      <fieldset class="fieldset-plain stack">
        <legend class="sr-only">Spalten</legend>
        ${cols.map((c) => `<label class="check"><input type="checkbox" name="col" value="${c.key}"${s.columns.includes(c.key) ? " checked" : ""}> ${escapeHtml(c.label)}</label>`).join("")}
      </fieldset>
      <div class="cluster"><button type="submit" class="btn btn-primary">Übernehmen</button>
        <button type="button" class="btn btn-ghost" data-dt-default>Vorgabe</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "dt-cols-form", (form) => [...form.querySelectorAll('input[name="col"]:checked')].map((i) => i.value), (form) => {
    form.querySelector("[data-dt-default]").addEventListener("click", () => {
      const def = docu ? T.docuColumns([], false) : T.defaultColumns(s.mode);
      form.querySelectorAll('input[name="col"]').forEach((i) => { i.checked = def.includes(i.value); });
    });
  });
  if (!chosen || dtState !== s) return;
  s.columns = T.normalizeColumns(chosen, s.mode);
  const all = docu ? T.normalizeColumns([...s.columnsAll.filter((k) => T.RMM_COLUMNS.includes(k)), ...chosen], s.mode) : s.columns;
  if (s.mode === "customer") s.columnsAll = all;
  const value = { ...(s.prefs && typeof s.prefs === "object" && !Array.isArray(s.prefs) ? s.prefs : {}), [s.mode]: all };
  s.prefs = value;
  dtRenderTable();
  try {
    await api(`/api/me/prefs/${DT_PREF_KEY}`, { method: "PUT", body: JSON.stringify({ value }) });
  } catch (err) {
    // Bis Paket A live ist, gibt es die Route nicht: dann gilt die Wahl bis zum Neuladen.
    if (err.status !== 404) stackDialog.warn(`Spaltenwahl gilt nur bis zum Neuladen: ${err.message}`);
  }
}

// CSV der gefilterten Zeilen (sichtbare Spalten) — vollständig (Review B, L3): Kunde lädt vorher die
// noch nicht geladenen Doku-Geräte nach, global alle Seiten des Filters; Überwachung und Tickets
// kommen für alle exportierten Geräte dazu, nicht nur für die angezeigte Seite.
const DT_EXPORT_MAX = 20000;
async function dtExportCsv(e) {
  const T = window.dokuDeviceTable;
  const s = dtState;
  const btn = e && e.currentTarget;
  const needExtras = s.columns.some((k) => k === "ueberwachung" || k === "tickets");
  const keep = { items: s.items, extras: s.extras };
  let rows;
  let cut = 0;   // Geräte über der Obergrenze, die nicht in der Datei stehen
  if (btn) btn.disabled = true;
  try {
    if (s.mode === "global") {
      const f = { ...s.server.filters };
      const all = [];
      let total = 0;
      for (let page = 1; all.length < DT_EXPORT_MAX; page++) {
        const url = allDevicesApiUrl({ ...f, page }, s.activeOnly).replace(/([?&])page=\d+/, `$1page=${page}`) + "&pageSize=500";
        const data = await api(url);
        total = data.total;
        all.push(...data.items);
        if (all.length >= data.total || !data.items.length) break;
      }
      cut = Math.max(0, total - all.length);
      s.items = all;
      if (needExtras) s.extras = await dtFetchExtras(all, "global", null);
      rows = dtGlobalRows();
    } else {
      const q = s.filter.trim();
      const all = s.items.slice();
      while (all.length < (s.total || 0)) {
        const more = await api(`/api/customers/${s.customerId}/devices-overview?limit=500&offset=${all.length}${q && s.serverFiltered ? `&q=${encodeURIComponent(q)}` : ""}`);
        if (!more.items.length) break;
        all.push(...more.items);
      }
      s.items = all;
      if (needExtras && !s.extras) s.extras = await dtFetchExtras(s.fileItems || [], "customer", s.customerId);
      rows = dtRows();
    }
  } catch (err) {
    stackDialog.error(err.message || "Export fehlgeschlagen.");
    return;
  } finally {
    // Die Tabelle zeigt weiter ihren Stand; nur der Export sah alles. (Kunde: die Extras gelten für
    // alle Geräte des Kunden und dürfen bleiben.)
    s.items = keep.items;
    if (s.mode === "global" && needExtras) s.extras = keep.extras;
    if (btn) btn.disabled = false;
  }
  const labels = Object.fromEntries(T.COLUMNS.map((c) => [c.key, c.label]));
  const csv = `﻿${T.toCsv(rows, s.columns, labels)}`;
  const name = s.mode === "global" ? "geraete-alle" : `geraete-${String(s.customer.name || s.customerId).toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (cut) stackDialog.warn(`${rows.length} Zeilen exportiert — ${cut} weitere liegen über der Obergrenze von ${DT_EXPORT_MAX}. Filter enger stellen und erneut exportieren.`);
  else stackDialog.notice(`${rows.length} ${rows.length === 1 ? "Zeile" : "Zeilen"} exportiert.`);
}

// --- Auswahlleiste und Sammelaktionen ------------------------------------------------------------

function dtBulkBarHtml() {
  const s = dtState;
  const mayWrite = meState.canWrite;
  const cust = s.mode === "customer";
  const b = (action, label, cls = "btn-secondary") => `<button type="button" class="btn ${cls} btn-sm" data-dt-bulk="${action}">${label}</button>`;
  return `<div class="bulk-bar" id="dt-bulk" role="region" aria-label="Sammelaktionen" hidden>
    <strong id="dt-bulk-count" role="status"></strong>
    ${can("rmm.jobs.edit") ? b("job", "Skript oder Befehl starten …") : ""}
    ${can("rmm.policies.edit") ? b("role", "Richtlinie (Geräterolle) zuweisen …") : ""}
    ${mayWrite ? b("tags", "Tags vergeben …") : ""}
    ${cust && mayWrite ? b("location", "Standort zuweisen …") : ""}
    ${cust ? b("labels", "Etiketten drucken") : ""}
    ${can("rmm.alerts.ack") ? b("maint", "Wartungsmodus …") : ""}
    ${cust && mayWrite ? b("trash", "In den Papierkorb …", "btn-danger") : ""}
    <span class="spacer"></span>
    ${b("clear", "Auswahl aufheben", "btn-ghost")}
  </div>`;
}

function dtUpdateBulk() {
  const s = dtState;
  const bar = document.getElementById("dt-bulk");
  if (!bar) return;
  const sel = [...s.selected.values()];
  const n = sel.length;
  const withAgent = sel.filter((r) => r.agentId != null).length;
  const docu = sel.filter((r) => r.deviceId != null).length;
  bar.hidden = n === 0;
  // Die Auswahlleiste klebt oben (styles.css .dt-body); der Tabellenkopf klebt unmittelbar darunter (keine Lücke, durch die Zeilen scheinen) — --dt-bulk-h sagt, wie hoch sie ist.
  const main = document.getElementById("dt-main");
  if (main) main.style.setProperty("--dt-bulk-h", n === 0 ? "0px" : `${bar.offsetHeight}px`);
  const extra = [withAgent !== n ? `${withAgent} mit Agent` : "", docu !== n ? `${docu} dokumentiert` : ""].filter(Boolean).join(", ");
  document.getElementById("dt-bulk-count").textContent = `${n} ${n === 1 ? "Gerät" : "Geräte"} ausgewählt${extra ? ` (${extra})` : ""}`;
  const all = document.getElementById("dt-all");
  const boxes = [...document.querySelectorAll("#dt-table .dt-select")];
  if (all) {
    all.closest("label").hidden = boxes.length === 0;
    all.checked = boxes.length > 0 && boxes.every((x) => x.checked);
    all.indeterminate = !all.checked && boxes.some((x) => x.checked);
  }
}

function dtWireBulk() {
  const s = dtState;
  const table = document.getElementById("dt-table");
  table.addEventListener("change", (e) => {
    const cb = e.target;
    const rows = s.lastRows || [];
    if (cb.id === "dt-all") {
      // „Alle" = alle gerade sichtbaren Zeilen (nach Suche/Filter), nie verborgene.
      table.querySelectorAll(".dt-select").forEach((x) => {
        x.checked = cb.checked;
        const r = rows.find((y) => y.key === x.dataset.key);
        if (r && x.checked) s.selected.set(r.key, r); else s.selected.delete(x.dataset.key);
      });
    } else if (cb.classList.contains("dt-select")) {
      const r = rows.find((y) => y.key === cb.dataset.key);
      if (r && cb.checked) s.selected.set(r.key, r); else s.selected.delete(cb.dataset.key);
    } else return;
    dtUpdateBulk();
  });
  document.getElementById("dt-bulk")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-dt-bulk]");
    if (b) dtBulk(b.dataset.dtBulk, b);
  });
}

async function dtBulk(action, btn) {
  const s = dtState;
  const reload = () => (s.mode === "global" ? dtReloadGlobal() : route());
  if (action === "clear") {
    s.selected.clear();
    document.querySelectorAll("#dt-table .dt-select").forEach((x) => (x.checked = false));
    dtUpdateBulk();
    return;
  }
  const items = [...s.selected.values()];
  if (!items.length) return;
  const docIds = items.filter((r) => r.deviceId != null).map((r) => r.deviceId);
  const agents = items.filter((r) => r.agentId != null);
  const customers = [...new Set(items.map((r) => r.customerId))];
  const label = `${items.length} ${items.length === 1 ? "Gerät" : "Geräte"}${customers.length === 1 ? ` von ${items[0].customerName}` : ` von ${customers.length} Kunden`}`;
  const needDoc = () => { if (docIds.length) return false; stackDialog.warn("Keines der gewählten Geräte ist dokumentiert (nur Agent oder nur Schrank)."); return true; };
  const needAgent = () => { if (agents.length) return false; stackDialog.warn("Keines der gewählten Geräte hat einen Agenten."); return true; };
  const rt = GENERAL_DEVICES_RT();
  btn.disabled = true;
  try {
    if (action === "labels") { if (!needDoc()) openLabelsForDevices(s.customerId, docIds); }
    else if (action === "location") { if (!needDoc()) openBulkLocationDialog(s.customerId, docIds, reload); }
    else if (action === "tags") {
      if (needDoc()) return;
      // Inventar 2 N3: derselbe Tag-Dialog (hinzufügen und entfernen), je Kunde ein Aufruf.
      if (s.mode === "global") customerTagsCache = customers.length === 1 ? ((await api(`/api/customers/${customers[0]}/tags`).catch(() => null)) || {}).tags || [] : [];
      openBulkTagDialogGroups(rt, customers.map((cid) => ({ customerId: cid, ids: items.filter((r) => r.customerId === cid && r.deviceId != null).map((r) => r.deviceId) })).filter((g) => g.ids.length), reload);
    } else if (action === "trash") {
      if (needDoc()) return;
      if (await trashRecordsBulk(rt, docIds, s.items)) reload();
    } else if (action === "job") {
      if (needAgent()) return;
      const { catalog } = await api("/api/rmm/jobs");
      await openMassAction(catalog, {
        agentIds: agents.map((r) => r.agentId),
        label: `${agents.length} ${agents.length === 1 ? "Gerät" : "Geräte"} mit Agent${agents.length !== items.length ? ` (${items.length - agents.length} ohne Agent ausgelassen)` : ""}`,
        customerId: customers.length === 1 ? Number(customers[0]) : null,
      });
    } else if (action === "role") {
      if (needAgent()) return;
      const { roles } = await api("/api/rmm/policies?customerId=0");
      const answer = await rmmDialog(`
        <h2>Richtlinie zuweisen: ${escapeHtml(label)}</h2>
        <form id="dt-role-form" class="stack">
          <p class="m-0">Die Geräterolle entscheidet, welche Rollen-Richtlinie gilt (Windows Update, Skripte, Neustart …). „Automatisch“ leitet sie wieder aus dem Inventar ab.</p>
          <div class="field"><label for="dt-role">Geräterolle</label><select id="dt-role"><option value="">automatisch ableiten</option>${Object.entries(roles).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join("")}</select></div>
          <div class="cluster"><button type="submit" class="btn btn-primary">Zuweisen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "dt-role-form", (form) => ({ role: form.querySelector("#dt-role").value }));
      if (!answer) return;
      const out = await api("/api/rmm/agents/role", { method: "POST", body: JSON.stringify({ agentIds: agents.map((r) => r.agentId), role: answer.role }) });
      stackDialog.notice(`Geräterolle bei ${out.updated} ${out.updated === 1 ? "Gerät" : "Geräten"} gesetzt.`);
    } else if (action === "maint") {
      if (needDoc()) return;
      if (await openMaintenanceDialog({ deviceIds: docIds, label })) reload();
    }
  } catch (err) {
    stackDialog.error(err.message);
  } finally {
    btn.disabled = false;
  }
}

// --- Tabelle ---------------------------------------------------------------------------------------

function dtHeadCell(key, label, num) {
  const s = dtState;
  const col = window.dokuDeviceTable.COLUMNS.find((c) => c.key === key);
  const sortable = s.mode === "global" ? key === "name" || key === "zustand" : key === "name" || Boolean(col && col.sort);
  const cur = s.mode === "global" ? (s.server.filters.sort === "name" ? "name" : "zustand") : s.sort.key;
  const dir = s.mode === "global" ? "asc" : s.sort.dir;
  const on = cur === key;
  const aria = on ? ` aria-sort="${dir === "asc" ? "ascending" : "descending"}"` : "";
  // Zahlenspalten mit zweiwortigem Kopf („Updates offen") dürfen im Kopf umbrechen — die Werte sind schmal.
  const cls = num ? ' class="num dt-th-wrap"' : "";
  if (!sortable) return `<th scope="col"${cls}>${escapeHtml(label)}</th>`;
  const hint = key === "zustand" ? "Dringlichkeit" : label;
  return `<th scope="col"${cls}${aria}><button type="button" class="th-sort${on ? " is-active" : ""}" data-dt-sort="${key}" title="Nach ${escapeHtml(hint)} sortieren">${escapeHtml(label)}<span class="th-arrow" aria-hidden="true">${on ? (dir === "asc" ? "↑" : "↓") : ""}</span></button></th>`;
}

// Lange Werte kürzt die Zelle mit „…" (voller Text im title), damit die dichte Tabelle bei 1280 px
// möglichst ohne waagerechtes Scrollen auskommt (Playbook 7d).
function dtClip(value, cls) {
  return `<span class="dt-clip ${cls}" title="${escapeHtml(value)}">${escapeHtml(value)}</span>`;
}

function dtCellHtml(r, key) {
  const dash = `<span class="muted">–</span>`;
  switch (key) {
    case "zustand": {
      const extra = [
        r.maintenance ? `<span class="badge badge-info">‖ Wartung</span>` : "",
        r.pendingReboot && !(r.issues || []).some((i) => /Neustart/.test(i.text)) ? `<span class="badge" title="Neustart ausstehend">Neustart</span>` : "",
      ].filter(Boolean).join("");
      const texts = (r.issues || []).map((i) => i.text).filter(Boolean);
      // Mehr als ein Befund: alle aufklappbar (Tastatur und Touch), nicht nur im Tooltip (Review B, L6).
      const more = texts.length > 1
        ? `<details class="fold is-plain dt-issues"><summary>alle ${texts.length} Befunde</summary><ul>${texts.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul></details>` : "";
      return `<td data-label="Zustand" data-card="status"><span class="cluster dt-state"><span class="dp-health dt-clip dt-clip-state ${r.health.st}" title="${escapeHtml(texts.join(" · ") || r.health.word)}"><span aria-hidden="true">${r.health.sign}</span> ${escapeHtml(r.health.word)}</span>${extra}</span>${more}</td>`;
    }
    case "verbindung": return `<td data-label="Verbindung" data-card="meta">${r.connection.label
      ? `<span class="dp-contact"><span class="dot ${r.connection.dot}" aria-hidden="true"></span>${dtClip(r.connection.label, "dt-clip-conn")}</span>`
      : `<span class="muted" title="kein Kontakt">–</span><span class="sr-only">kein Kontakt</span>`}</td>`;
    // Handy-Karte (Playbook 7d): Kunde, Typ, Betriebssystem, Standort, IP in EINER gedämpften Zeile;
    // Zahlen nur, wenn es etwas zu sagen gibt (sonst data-card="hide").
    case "kunde": return `<td data-label="Kunde" data-card="meta">${r.customerId ? `<a class="row-sublink dt-clip dt-clip-customer" href="#/kunden/${r.customerId}" title="${escapeHtml(r.customerName)}">${escapeHtml(r.customerName)}</a>` : escapeHtml(r.customerName || "–")}</td>`;
    case "typ": return `<td data-label="Typ"${r.type ? ' data-card="meta"' : ' data-card="hide"'}>${r.type ? escapeHtml(r.type) : dash}</td>`;
    case "os": return `<td data-label="Betriebssystem"${r.os ? ' data-card="meta"' : ' data-card="hide"'}>${r.os ? dtClip(r.os, "dt-clip-os") : dash}</td>`;
    case "standort": return `<td data-label="Standort"${r.location ? ' data-card="meta"' : ' data-card="hide"'}>${r.location ? dtClip(r.location, "dt-clip-loc") : dash}</td>`;
    case "ip": return `<td data-label="IP" class="mono"${r.ip ? ' data-card="meta"' : ' data-card="hide"'}>${r.ip ? escapeHtml(r.ip) : dash}</td>`;
    case "updates": return `<td data-label="Updates offen" class="num"${r.updates ? "" : ' data-card="hide"'}>${r.updates == null ? dash : r.updates ? `<span class="st-text st-warn">${r.updates}</span>` : "0"}</td>`;
    case "alarme": return `<td data-label="Alarme offen" class="num"${r.alerts ? "" : ' data-card="hide"'}>${r.alerts == null ? dash : r.alerts ? `<span class="st-text st-warn">${r.alerts}</span>` : "0"}</td>`;
    case "tags": return `<td data-label="Tags"${(r.tags || []).length ? "" : ' data-card="hide"'}>${(r.tags || []).length ? `<span class="tags">${r.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</span>` : dash}</td>`;
    case "ueberwachung": {
      if (r.monitor === undefined) return `<td data-label="Überwachung" data-card="hide"><span class="muted">…</span></td>`;
      if (!r.monitor) return `<td data-label="Überwachung" data-card="hide">${dash}</td>`;
      const st = r.monitor.state;
      return `<td data-label="Überwachung">${r.monitor.url ? `<a class="row-sublink" href="${escapeHtml(r.monitor.url)}">` : ""}${stateBadge(st === "up" ? "ok" : st === "down" ? "bad" : "unknown", st)}${r.monitor.url ? "</a>" : ""}</td>`;
    }
    case "tickets": return `<td data-label="Tickets offen" class="num"${r.tickets ? "" : ' data-card="hide"'}>${r.tickets === undefined ? `<span class="muted">…</span>` : r.tickets == null ? dash : String(r.tickets)}</td>`;
    case "garantie": {
      if (!r.warranty) return `<td data-label="Garantie bis" data-card="hide">${dash}</td>`;
      const expired = new Date(r.warranty).getTime() < Date.now();
      return `<td data-label="Garantie bis">${escapeHtml(formatDateDe(r.warranty))}${expired ? ` <span class="st-text st-crit"><span aria-hidden="true">✕</span> abgelaufen</span>` : ""}</td>`;
    }
    case "alter": {
      if (r.ageYears == null) return `<td data-label="Alter" class="num" data-card="hide">${dash}</td>`;
      // Über fünf Jahre mit Zeichen und Wort, nie nur Farbe.
      return `<td data-label="Alter" class="num">${r.older5 ? `<span class="st-text st-warn" title="älter als 5 Jahre"><span aria-hidden="true">!</span> ${escapeHtml(r.ageYears.toFixed(1).replace(".", ","))}</span><span class="sr-only"> Jahre, älter als 5 Jahre</span>` : `${escapeHtml(r.ageYears.toFixed(1).replace(".", ","))}<span class="sr-only"> Jahre</span>`}</td>`;
    }
    default: return "<td></td>";
  }
}

// Der Zeilen-Link steht direkt in der Namenszelle (Symbol und Name darin): nur so spannt tokens.css
// (tr:has(> th > .row-link)) die Klickfläche über die ganze Zeile auf.
function dtRowHtml(r) {
  const s = dtState;
  const href = `#/kunden/${r.customerId}/geraete/${r.dev}`;
  const pick = r.selectable
    ? `<label class="check"><input type="checkbox" class="dt-select" data-key="${escapeHtml(r.key)}"${s.selected.has(r.key) ? " checked" : ""}> <span class="sr-only">${escapeHtml(r.name)} auswählen</span></label>` : "";
  return `<tr class="${r.health.st}" data-row-menu="doku-device-row" data-customer-id="${escapeHtml(r.customerId)}" data-dev="${escapeHtml(r.dev)}"
      data-device-id="${r.deviceId != null ? r.deviceId : ""}" data-agent="${r.agentId != null ? "1" : ""}" data-name="${escapeHtml(r.name)}">
    <td class="st-cell" data-card="hide"></td>
    <td class="select-cell">${pick}</td>
    <th scope="row" data-card="title"><a class="row-link cell-name" href="${href}" title="${escapeHtml(r.name)}">${dtIcon(r.rowKind === "agent" ? "agent" : r.rowKind === "rack" && r.kind === "device" ? "rack" : r.kind)}<span class="dt-clip dt-clip-name ident">${escapeHtml(r.name)}</span></a>${r.origin ? `<span class="dt-origin">${escapeHtml(r.origin)}</span>` : ""}${r.matchReason ? `<span class="dt-origin">${escapeHtml(window.dokuDeviceTable.matchHint(r.matchReason))}</span>` : ""}</th>
    ${s.columns.map((k) => dtCellHtml(r, k)).join("")}
    <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${r.name}`) : ""}</td>
  </tr>`;
}

function dtRenderTable() {
  const s = dtState;
  const table = document.getElementById("dt-table");
  if (!table || !s) return;
  const T = window.dokuDeviceTable;
  const rows = dtRows();
  s.lastRows = rows;
  // Gewählt bleibt nur, was sichtbar ist — Sammelaktionen treffen nie verborgene Geräte (Review M7).
  const visible = new Set(rows.map((r) => r.key));
  for (const k of [...s.selected.keys()]) if (!visible.has(k)) s.selected.delete(k);
  else s.selected.set(k, rows.find((r) => r.key === k));
  const labels = Object.fromEntries(T.COLUMNS.map((c) => [c.key, c]));
  const colCount = 4 + s.columns.length;
  const empty = s.mode === "customer" && !s.items.length && !s.agents.length && !s.racks.length
    ? "Für diesen Kunden ist noch kein Gerät erfasst." : "Kein Gerät passt zu Suche oder Filter.";
  table.innerHTML = `
    <caption class="sr-only">${s.mode === "global" ? "Alle Geräte" : "Geräte des Kunden"}</caption>
    <thead><tr>
      <th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>
      <th class="select-cell" scope="col"><label class="check"><input type="checkbox" id="dt-all"> <span class="sr-only">Alle sichtbaren auswählen</span></label></th>
      ${dtHeadCell("name", "Name")}
      ${s.columns.map((k) => dtHeadCell(k, labels[k].label, labels[k].num)).join("")}
      <th class="row-menu-cell" scope="col"><span class="sr-only">Aktionen</span></th>
    </tr></thead>
    <tbody>${rows.length ? rows.map(dtRowHtml).join("") : `<tr><td colspan="${colCount}"><div class="empty-state"><p>${empty}</p>${s.mode === "customer" && meState.canWrite && !s.items.length ? `<button type="button" class="btn btn-primary" data-dt-add>Erstes Gerät anlegen</button>` : ""}</div></td></tr>`}</tbody>`;
  table.querySelectorAll("[data-dt-sort]").forEach((b) => b.addEventListener("click", () => dtSortBy(b.dataset.dtSort)));
  table.querySelector("[data-dt-add]")?.addEventListener("click", () => openDeviceEditDialog(s.customerId, null));
  if (s.segmentCounts) {
    document.querySelectorAll("#dt-segments [data-seg-count]").forEach((el) => { el.textContent = String(s.segmentCounts[el.dataset.segCount] ?? ""); });
  }
  dtRenderFoot(rows);
  dtUpdateBulk();
  dtFitCheck();
  // Überwachung/Tickets je Zeile: EIN Sammelaufruf je App — nur, wenn die Spalte gewählt ist.
  if (!s.extras && !s.extrasLoading && s.columns.some((k) => k === "ueberwachung" || k === "tickets")) dtLoadExtras();
}

// Tabellenkopf und Auswahlleiste bleiben beim Scrollen der Seite sichtbar (Live-Check B7). Dafür darf die Tabelle keinen
// eigenen Bildlaufbereich bilden (overflow-x: clip, styles.css) — wird sie breiter als die Seite (viele Spalten gewählt),
// fällt sie auf waagerechtes Scrollen zurück (.is-scrolling), damit keine Spalte unerreichbar wird.
function dtFitCheck() {
  for (const wrap of document.querySelectorAll(".dt-wrap")) {
    const table = wrap.querySelector("table");
    if (!table) continue;
    wrap.classList.remove("is-scrolling");
    if (table.getBoundingClientRect().width > wrap.clientWidth + 1) wrap.classList.add("is-scrolling");
  }
}
if (typeof window !== "undefined" && !window.__dtFitBound) {
  window.__dtFitBound = true;
  let fitTimer = null;
  window.addEventListener("resize", () => { clearTimeout(fitTimer); fitTimer = setTimeout(dtFitCheck, 120); });
}

function dtSortBy(key) {
  const s = dtState;
  if (s.mode === "global") {
    s.server.filters.sort = key === "name" ? "name" : "";
    s.server.filters.page = 1;
    dtReloadGlobal();
    return;
  }
  s.sort = s.sort.key === key ? { key, dir: s.sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" };
  dtSyncHash();
  dtRenderTable();
  document.querySelector(`#dt-table [data-dt-sort="${key}"]`)?.focus();
}

function dtRenderFoot(rows) {
  const s = dtState;
  const el = document.getElementById("dt-foot");
  if (!el) return;
  if (s.mode === "global") return dtRenderPager();
  const remaining = (s.total || 0) - s.items.length;
  el.innerHTML = `<span class="text-sm muted" role="status">${rows.length} ${rows.length === 1 ? "Eintrag" : "Einträge"}${remaining > 0 ? ` · ${s.items.length} von ${s.total} dokumentierten Geräten geladen` : ""}</span>
    ${remaining > 0 ? `<button type="button" class="btn btn-ghost btn-sm" id="dt-more">Weitere ${Math.min(DT_PAGE_SIZE, remaining)} laden (${remaining} übrig)</button>` : ""}`;
  document.getElementById("dt-more")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const q = s.filter.trim();
    const before = s.items;
    try {
      const more = await api(`/api/customers/${s.customerId}/devices-overview?limit=${DT_PAGE_SIZE}&offset=${s.items.length}${q && s.serverFiltered ? `&q=${encodeURIComponent(q)}` : ""}`);
      // Inzwischen neu gesucht: diese Seite gehört zur alten Trefferliste.
      if (dtState !== s || s.items !== before) return;
      s.items = s.items.concat(more.items);
      s.total = more.total;
      dtRenderTable();
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  });
}

// F3: Überwachungszustand und offene Tickets zu Geräten (Kunde: Überwachung und Tickets; global: nur
// Überwachung, tickets nimmt je Aufruf genau einen Kunden). Sammelaufrufe in Blöcken zu 200 — so
// viel nimmt ein Aufruf; vorher blieb ab dem 201. Gerät „Tickets offen" auf einer geratenen 0
// (Review B, L4). Ergebnis: Schlüssel → { monitor, tickets }; tickets null, wo keine Antwort kam.
const DT_BATCH = 200;
function dtChunks(list) {
  const out = [];
  for (let i = 0; i < list.length; i += DT_BATCH) out.push(list.slice(i, i + DT_BATCH));
  return out;
}
async function dtFetchExtras(src, mode, customerId) {
  const targets = [...new Set(src.flatMap((i) => [i.ip, i.name]).filter(Boolean).map((t) => String(t).toLowerCase()))];
  const monitorUrl = (part) => `${mode === "global" ? "/api/device-file-monitors-all" : `/api/customers/${customerId}/device-file-monitors`}?targets=${encodeURIComponent(part.join(","))}`;
  const ticketsUrl = (part) => `/api/customers/${customerId}/device-file-tickets-batch?keys=${encodeURIComponent(part.join(","))}`;
  const [monitorParts, ticketParts] = await Promise.all([
    Promise.all(dtChunks(targets).map((part) => api(monitorUrl(part)).catch(() => null))),
    mode === "customer"
      ? Promise.all(dtChunks(src.map((i) => i.key)).map((part) => api(ticketsUrl(part)).then((r) => ({ part, r }), () => ({ part, r: null }))))
      : [],
  ]);
  const byTarget = new Map();
  for (const m of monitorParts) if (m && m.available !== false) for (const x of m.items || []) byTarget.set(String(x.target || "").toLowerCase(), x);
  const tickets = new Map();
  const answered = new Set();   // Schlüssel, zu denen tickets geantwortet hat — fehlt einer dort, ist das 0
  for (const { part, r } of ticketParts) {
    if (!r || r.available === false) continue;
    for (const k of part) answered.add(k);
    for (const t of r.items || []) tickets.set(t.device, t.open);
  }
  const map = new Map();
  for (const i of src) {
    const m = (i.ip && byTarget.get(String(i.ip).toLowerCase())) || (i.name && byTarget.get(String(i.name).toLowerCase())) || null;
    map.set(i.key, {
      monitor: m ? { state: m.state, url: m.url, name: m.name } : null,
      tickets: tickets.has(i.key) ? tickets.get(i.key) : answered.has(i.key) ? 0 : null,
    });
  }
  return map;
}

// Je Tabellenstand ein Abruf; eine Folgenummer verwirft die Antwort einer inzwischen verlassenen
// Seite (global blättern, während noch geladen wird — Review B, L4).
async function dtLoadExtras() {
  const s = dtState;
  const seq = (s.extrasSeq || 0) + 1;
  s.extrasSeq = seq;
  s.extrasLoading = true;
  const map = await dtFetchExtras(s.mode === "global" ? s.items : s.fileItems || [], s.mode, s.customerId);
  if (dtState !== s || s.extrasSeq !== seq) return;
  s.extras = map;
  s.extrasLoading = false;
  dtRenderTable();
}

// --- RMM › Alle Geräte (global, seitenweise) ----------------------------------------------------------

async function renderGlobalDeviceTable(query) {
  view.innerHTML = loadingHtml("Lädt Geräte …");
  setShellCustomer(null);
  const T = window.dokuDeviceTable;
  const filters = allDevicesFiltersFromQuery(query);
  const activeOnly = (query && query.get("aktive")) === "1";
  const token = dpRouteToken();
  const groupData = await window.dokuCustomerGroups.load(api);
  // Eine gelöschte Gruppe aus einer alten Adresse filtert nichts weg.
  if (groupData) filters.group = window.dokuCustomerGroups.serializeIds(window.dokuCustomerGroups.knownOnly(window.dokuCustomerGroups.parseIds(filters.group), groupData.groups));
  const [first, prefs] = await Promise.all([api(allDevicesApiUrl(filters, activeOnly)), dtLoadPrefs()]);
  if (dpRouteMoved(token)) return;
  const data = await dtClampPage(filters, first, activeOnly);
  if (dpRouteMoved(token)) return;
  dtState = {
    mode: "global", activeOnly, groupData, server: { filters, data }, items: data.items,
    selected: new Map(), prefs, columns: T.normalizeColumns(prefs, "global"), extras: null,
  };
  setHeaderPath(["RMM", "#/rmm"], "Geräte");
  // Der Kopf (Dashboard, Reiter) kommt von withRmmTabs (rmm-fleet-ui.js); der Titel „Geräte" entspricht dem Reiter.
  view.innerHTML = `
    ${rmmDashHead("geraete", { introHtml: `Alle Geräte aller Kunden, mit und ohne Agent.`, })}
    <div class="work-body dt-body" id="dt-main">
      <div id="dt-flag"></div>
      <div class="dt-bar"><div id="dt-states"></div><div id="dt-groups"></div><div class="list-toolbar-actions">${dtColumnCsvButtonsHtml()}</div></div>
      ${dtToolbarHtml()}
      ${dtBulkBarHtml()}
      <div class="table-wrap is-framed dt-wrap"><table class="data-table is-dense is-cards" id="dt-table"></table></div>
      <div class="dt-foot" id="dt-foot"></div>
    </div>`;
  dtWireToolbar();
  dtWireBulk();
  dtRenderStates();
  dtRenderGroups();
  dtRenderTable();
}

// Filter „Kundengruppe“ (Mehrfachauswahl) über der globalen Geräteliste; Auswahl in der Adresse (?gruppe=).
function dtRenderGroups() {
  const el = document.getElementById("dt-groups");
  const s = dtState;
  if (!el || !s || s.mode !== "global" || !s.groupData || !s.groupData.groups.length) return;
  const GF = window.dokuCustomerGroups;
  const f = s.server.filters;
  GF.mount(el, {
    groups: s.groupData.groups, selected: GF.parseIds(f.group), label: "Kundengruppe",
    onChange: (ids) => { f.group = GF.serializeIds(ids); f.page = 1; dtReloadGlobal(); },
  });
}

function dtGlobalToolbarHtml() {
  const f = dtState.server.filters;
  const data = dtState.server.data;
  const sel = (a, b) => (a === b ? " selected" : "");
  // Ein Typ/Standort aus der Adresse, den es (nicht mehr) gibt: sichtbar als gewählter Eintrag.
  const missing = (list, value) => (value && !list.includes(value) ? `<option value="${escapeHtml(value)}" selected>${escapeHtml(value)} (nicht vorhanden)</option>` : "");
  return `<div class="list-toolbar is-dense" role="search" data-filter-fold>
    <div class="list-toolbar-filters">
      <select id="dt-g-type" aria-label="Typ"><option value="">Alle Typen</option>${missing(data.types, f.type)}${data.types.map((t) => `<option value="${escapeHtml(t)}"${sel(t, f.type)}>${escapeHtml(typeLabel(t))}</option>`).join("")}</select>
      <select id="dt-g-location" aria-label="Standort"><option value="">Alle Standorte</option>${missing(data.locations, f.location)}${data.locations.map((l) => `<option value="${escapeHtml(l)}"${sel(l, f.location)}>${escapeHtml(l)}</option>`).join("")}</select>
      <select id="dt-g-agent" aria-label="Agent">
        <option value="">Mit und ohne Agent</option>
        <option value="any"${sel("any", f.agent)}>Mit Agent</option>
        <option value="online"${sel("online", f.agent)}>Agent online</option>
        <option value="none"${sel("none", f.agent)}>Ohne Agent</option>
      </select>
      <label class="check"><input type="checkbox" id="dt-g-alerts"${f.alerts ? " checked" : ""}> Offener Alarm</label>
      <label class="check"><input type="checkbox" id="dt-g-reboot"${f.reboot ? " checked" : ""}> Neustart ausstehend</label>
      <label class="check"><input type="checkbox" id="dt-g-active"${dtState.activeOnly ? " checked" : ""}> Aktive Kunden</label>
      ${data.hasAge || f.alter5 ? `<label class="check"><input type="checkbox" id="dt-g-old"${f.alter5 ? " checked" : ""}> Älter als 5 Jahre</label>` : ""}
    </div>
    <div class="list-toolbar-search"><input type="search" id="dt-g-search" value="${escapeHtml(f.q)}" placeholder="Name, IP, MAC …" title="${can("rmm.view") ? "Name, IP, MAC, Seriennummer, Tag, Benutzer, Kunde" : "Name, IP, MAC, Seriennummer, Tag, Kunde"}" aria-label="Geräte suchen"></div>
  </div>`;
}

function dtWireGlobalToolbar() {
  const s = dtState;
  const f = s.server.filters;
  const set = (key, value) => { f[key] = value; f.page = 1; dtReloadGlobal(); };
  const byId = (id) => document.getElementById(id);
  let timer = null;
  byId("dt-g-search").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => set("q", e.target.value.trim()), 300); });
  byId("dt-g-type").addEventListener("change", (e) => set("type", e.target.value));
  byId("dt-g-location").addEventListener("change", (e) => set("location", e.target.value));
  byId("dt-g-agent").addEventListener("change", (e) => set("agent", e.target.value));
  byId("dt-g-alerts").addEventListener("change", (e) => set("alerts", e.target.checked));
  byId("dt-g-reboot").addEventListener("change", (e) => set("reboot", e.target.checked));
  byId("dt-g-old")?.addEventListener("change", (e) => set("alter5", e.target.checked));
  byId("dt-g-active").addEventListener("change", (e) => { s.activeOnly = e.target.checked; f.page = 1; dtReloadGlobal(); });
  dtWireColumnsCsv();
}

// D1: Zustandsfilter mit Zählern aus dem Lagebild über der einen Geräteliste.
function dtRenderStates() {
  const el = document.getElementById("dt-states");
  const s = dtState;
  if (!el || s.mode !== "global") return;
  const counts = s.server.data.stateCounts;
  const f = s.server.filters;
  const flag = document.getElementById("dt-flag");
  flag.innerHTML = f.flag ? dtFilterHintHtml(f.flag) : "";
  flag.querySelector("[data-dt-clear-filter]")?.addEventListener("click", () => { f.flag = ""; f.page = 1; dtReloadGlobal(); });
  if (!counts) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="segmented is-scroll" role="group" aria-label="Nach Zustand filtern">${ALL_DEVICES_STATES.map(([k, label]) => {
    const on = f.state === k;
    const n = k ? counts[k] : null;
    return `<button type="button" class="seg-btn${on ? " is-active" : ""}" data-state="${k}" aria-pressed="${on}">${escapeHtml(label)}${n == null ? "" : ` <span class="chip-count">${n}</span>`}</button>`;
  }).join("")}</div>`;
  // Ein Segment ersetzt den Filter aus der Gesundheitskarte (?filter=), wie in Kunde › Geräte — sonst bliebe der Chip stehen (Abnahme N5).
  el.querySelectorAll("[data-state]").forEach((b) => b.addEventListener("click", () => { f.state = b.dataset.state; f.flag = ""; f.page = 1; dtReloadGlobal(); }));
}

// Neu laden nach einer Filteränderung, ohne die Werkzeugleiste neu zu bauen (die Suche behält den
// Fokus). Die Adresse zieht per replaceState mit — kein hashchange, also kein zweites Rendern.
let dtGlobalRequest = 0;
async function dtReloadGlobal() {
  const s = dtState;
  const f = s.server.filters;
  const mine = ++dtGlobalRequest;
  let data;
  try {
    data = await dtClampPage(f, await api(allDevicesApiUrl(f, s.activeOnly)), s.activeOnly);
  } catch (err) {
    stackDialog.error(err.message || "Geräte konnten nicht geladen werden.");
    return;
  }
  if (mine !== dtGlobalRequest || dtState !== s) return;   // überholt
  history.replaceState(null, "", allDevicesHash(f, s.activeOnly));
  s.server.data = data;
  s.items = data.items;
  // Neue Seite: Extras neu laden — ein noch laufender Abruf der alten Seite zählt nicht mehr.
  s.extras = null;
  s.extrasLoading = false;
  s.extrasSeq = (s.extrasSeq || 0) + 1;
  s.selected.clear();
  dtRenderStates();
  dtRenderTable();
}

// Eine Seite hinter dem Ende (Lesezeichen, kleinerer Bestand): auf die letzte Seite springen statt „101–72 von 72" und
// leerem Zustand (Live-Check B13). Setzt filters.page und liefert die Antwort der letzten Seite.
async function dtClampPage(filters, data, activeOnly) {
  const pages = Math.max(1, Math.ceil((data.total || 0) / (data.pageSize || 1)));
  if (data.total > 0 && filters.page > pages) {
    filters.page = pages;
    return api(allDevicesApiUrl(filters, activeOnly));
  }
  return data;
}

function dtRenderPager() {
  const el = document.getElementById("dt-foot");
  const s = dtState;
  const { total, page, pageSize } = s.server.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  // Paginierung nur, wenn es mehr als eine Seite gibt (Playbook 7d).
  el.innerHTML = `<span class="text-sm muted" role="status">${total ? `${from}–${to} von ${total} ${total === 1 ? "Gerät" : "Geräten"}${pages > 1 ? ` · Seite ${page} von ${pages}` : ""}` : "Kein Gerät"}</span>
    ${pages > 1 ? `<span class="cluster"><button type="button" class="btn btn-secondary btn-sm" id="dt-prev"${page <= 1 ? " disabled" : ""}>Zurück</button>
      <button type="button" class="btn btn-secondary btn-sm" id="dt-next"${page >= pages ? " disabled" : ""}>Weiter</button></span>` : ""}`;
  const go = (delta) => { s.server.filters.page = page + delta; dtReloadGlobal(); };
  document.getElementById("dt-prev")?.addEventListener("click", () => go(-1));
  document.getElementById("dt-next")?.addEventListener("click", () => go(1));
}

// --- Zeilenmenü (shared/row-menu.js) --------------------------------------------------------------
// Öffnen / neuer Tab / Link kopieren kommen vom gemeinsamen Menü (Ziel: die Geräteseite).
if (typeof window !== "undefined" && window.stackRowMenu) {
  window.stackRowMenu.define("doku-device-row", (row) => {
    const { customerId: cid, dev, deviceId, agent, name } = row.dataset;
    const id = deviceId ? Number(deviceId) : null;
    const global = dtState && dtState.mode === "global";
    const reload = () => (global ? dtReloadGlobal() : route());
    return [
      agent && can("rmm.view") && { label: "Werkzeuge (Fernzugriff, Skripte)", href: `#/kunden/${cid}/geraete/${dev}/werkzeuge` },
      id && meState.canWrite && { label: "Bearbeiten", run: () => openDeviceEditDialog(cid, id) },
      id && meState.canWrite && { label: "Standort zuweisen …", run: () => openBulkLocationDialog(cid, [id], reload) },
      id && !global && { label: "Etikett drucken", run: () => openLabelsForDevices(cid, [id]) },
      (id || /^r\d+$/.test(dev)) && { label: "Im Netzwerkplan zeigen", href: `#/kunden/${cid}/netzwerkplan?geraet=${id ? `g${id}` : dev}` },
      id && can("rmm.alerts.ack") && { label: "Wartungsmodus …", run: async () => { if (await openMaintenanceDialog({ scope: "device", deviceId: id, label: name })) reload(); } },
      global && { label: "Alle Geräte dieses Kunden", href: `#/kunden/${cid}/geraete` },
      global && { label: "Kundenseite", href: `#/kunden/${cid}` },
      id && !global && can("doku.delete") && { label: "In den Papierkorb", danger: true, run: async () => { if (await trashRecordsBulk(GENERAL_DEVICES_RT(), [id], dtState.items)) route(); } },
    ];
  });
}
