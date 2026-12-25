"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

// Server-Proxy zu doku: liefert die Geräte eines Kunden für "Aus doku übernehmen" (Paket C,
// docs/plans/2026-09-24-ausbau-playbook.md). Kein Cache wie lib/customers-proxy.js — das ist kein
// Tastendruck-Feld, sondern ein bewusster Klick ("Geräte laden" nach Kundenauswahl), und die Liste
// soll dann immer den aktuellen Stand zeigen statt bis zu 60s alt zu sein.
//
// Derselbe Weg wie beim Kundenstamm-Proxy (Dienst-Token von labels): doku sichert seinen
// Cockpit-Endpunkt (/api/internal/customers/:centralId/devices) per Allowlist, nicht mit einem eigenen Geheimnis
// (siehe doku/server.js, doku/central-customers.js — derselbe Router, der auch die Summary/Users-
// Kacheln beantwortet). labels braucht kein neues Geheimnis in .env.
//
// Verhalten:
//   - ohne Dienst-Schlüssel oder ohne centralId: { devices: [], available: false }
//   - Kunde unbekannt ODER im zentralen Papierkorb (doku antwortet dann 404, central-customers.js
//     findLocalId({activeOnly:true})): { devices: [], available: true, notFound: true } — ein
//     Aufrufer unterscheidet damit "doku nicht erreichbar" von "dieser Kunde hat hier nichts".
//   - Netzfehler/Timeout/anderer HTTP-Fehler/kaputtes JSON: { devices: [], available: false }
//
// Jedes Gerät wird auf eine feste, geprüfte Form gebracht (nur die Felder, die labels braucht) —
// eine spätere Erweiterung von doku antwortet also nie mit unerwarteten zusätzlichen Feldern in
// labels' Etikettenzeilen.

const DEFAULT_TIMEOUT_MS = 5000;

// Kurzadresse aus dem Geräte-Angebot von doku (Paket P11 „scan-seite“): https://go.<domain>/d/<22
// Zeichen>. Alles andere wird verworfen — in den QR-Code kommt nur diese Form, nie ein beliebiger
// Text aus einer Antwort. `qrUrl` ist, was auf das Etikett gedruckt wird: die Kurzadresse, sonst
// (älteres doku ohne scanUrl) die lange Adresse, damit alter Stand und alte Etiketten weitergehen.
const SCAN_URL_RE = /^https?:\/\/[^\s/?#]+\/d\/[A-Za-z0-9_-]{22}$/;

function toDevice(d) {
  const url = typeof d.url === "string" ? d.url : "";
  const scanUrl = typeof d.scanUrl === "string" && SCAN_URL_RE.test(d.scanUrl) ? d.scanUrl : "";
  return {
    id: String(d.id),
    source: d.source === "rack" ? "rack" : "general",
    name: String(d.name || ""),
    kind: d.kind ? String(d.kind) : "",
    location: d.location ? String(d.location) : "",
    ip: d.ip ? String(d.ip) : "",
    serial: d.serial ? String(d.serial) : "",
    url,
    scanUrl,
    qrUrl: scanUrl || url,
  };
}

// --- Verkabelung (Kabel, Dosen, Patchfelder) für die Etiketten ------------------------------
// Dieselbe Regel wie bei den Geräten: jede Zeile wird auf eine feste, geprüfte Form gebracht, Texte
// werden einzeilig gemacht und begrenzt, Zeilen ohne Kennung fallen weg. Die Obergrenzen schützen
// labels vor einer unerwartet großen Antwort (ein Haus mit tausenden Anschlüssen ist gewollt, mehr
// nicht): höchstens 5000 Kabel, 5000 Dosen, 500 Patchfelder à 96 Anschlüsse, 500 Schränke.
const CABLING_LIMITS = { racks: 500, cables: 5000, outlets: 5000, panels: 500, portsPerPanel: 96 };

// Steuerzeichen (auch Zeilenumbrüche) raus, Leerraum zusammenfassen, kürzen — nie ein Objekt oder
// eine Zahl-als-Text durchreichen, die doku nicht gemeint hat.
function oneLine(v, max) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function posInt(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function toRack(r) {
  const id = posInt(r && r.id);
  return id ? { id, name: oneLine(r.name, 80) } : null;
}

function toCable(c) {
  const id = posInt(c && c.id);
  if (!id) return null;
  return {
    id,
    no: oneLine(c.no, 20),
    from: oneLine(c.from, 60),
    to: oneLine(c.to, 60),
    fromRack: oneLine(c.fromRack, 80),
    toRack: oneLine(c.toRack, 80),
    rackIds: (Array.isArray(c.rackIds) ? c.rackIds : []).map(posInt).filter(Boolean).slice(0, 10),
    type: oneLine(c.type, 40),
    length: oneLine(c.length, 20),
    color: oneLine(c.color, 30),
    purpose: oneLine(c.purpose, 40),
    planned: c.planned === true,
  };
}

function toOutlet(o) {
  const id = posInt(o && o.id);
  const label = oneLine(o && o.label, 40);
  if (!id || !label) return null;
  return { id, label, room: oneLine(o.room, 80), panel: oneLine(o.panel, 60), rack: oneLine(o.rack, 80), rackId: posInt(o.rackId) };
}

function toPanel(p) {
  const id = posInt(p && p.id);
  if (!id) return null;
  const ports = (Array.isArray(p.ports) ? p.ports : [])
    .slice(0, CABLING_LIMITS.portsPerPanel)
    .map((x) => ({ nr: oneLine(x && x.nr, 12), text: oneLine(x && x.text, 20) }))
    .filter((x) => x.nr);
  return ports.length ? { id, name: oneLine(p.name, 60), rack: oneLine(p.rack, 80), rackId: posInt(p.rackId), ports } : null;
}

function shapeList(list, limit, shape) {
  return (Array.isArray(list) ? list : []).slice(0, limit).map(shape).filter(Boolean);
}

const EMPTY_CABLING = () => ({ racks: [], cables: [], outlets: [], panels: [] });

function createDokuProxy({ baseUrl = "http://doku:3000", timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl, log = console } = {}) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  function warn(msg) {
    if (log && typeof log.warn === "function") log.warn(`doku-proxy: ${msg}`);
  }

  return {
    async devices(centralId) {
      if (!serviceAuth.canCall("doku") || !centralId) return { devices: [], available: false };
      let res;
      try {
        res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/devices`, {
          fetch: doFetch,
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        warn(`Abruf fehlgeschlagen: ${(err && err.message) || err}`);
        return { devices: [], available: false };
      }
      if (res.status === 404) return { devices: [], available: true, notFound: true };
      if (!res.ok) {
        warn(`HTTP ${res.status}`);
        return { devices: [], available: false };
      }
      let data;
      try {
        data = await res.json();
      } catch (err) {
        warn(`Antwort nicht lesbar: ${(err && err.message) || err}`);
        return { devices: [], available: false };
      }
      const rows = Array.isArray(data.devices) ? data.devices : [];
      const devices = rows.filter((d) => d && d.id != null && d.name).map(toDevice);
      return { devices, available: true };
    },

    // Kabel, Dosen und Patchfelder eines Kunden (GET /api/internal/customers/:centralId/cabling).
    // Gleiche Antwortarten wie devices(): ohne Schlüssel/ID, bei Netzfehler oder kaputter Antwort
    // available:false, bei 404 (Kunde unbekannt oder im Papierkorb) available:true + notFound.
    async cabling(centralId) {
      if (!serviceAuth.canCall("doku") || !centralId) return { ...EMPTY_CABLING(), available: false };
      let res;
      try {
        res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/cabling`, {
          fetch: doFetch,
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        warn(`Abruf (Verkabelung) fehlgeschlagen: ${(err && err.message) || err}`);
        return { ...EMPTY_CABLING(), available: false };
      }
      if (res.status === 404) return { ...EMPTY_CABLING(), available: true, notFound: true };
      if (!res.ok) {
        warn(`HTTP ${res.status} (Verkabelung)`);
        return { ...EMPTY_CABLING(), available: false };
      }
      let data;
      try {
        data = await res.json();
      } catch (err) {
        warn(`Antwort (Verkabelung) nicht lesbar: ${(err && err.message) || err}`);
        return { ...EMPTY_CABLING(), available: false };
      }
      if (!data || typeof data !== "object") return { ...EMPTY_CABLING(), available: false };
      // Mehr als die Obergrenzen: gekürzt, aber nicht stumm — die Oberfläche sagt es.
      const cut = (list, limit) => Array.isArray(list) && list.length > limit;
      const truncated = cut(data.racks, CABLING_LIMITS.racks) || cut(data.cables, CABLING_LIMITS.cables) || cut(data.outlets, CABLING_LIMITS.outlets) || cut(data.panels, CABLING_LIMITS.panels);
      return {
        truncated,
        racks: shapeList(data.racks, CABLING_LIMITS.racks, toRack),
        cables: shapeList(data.cables, CABLING_LIMITS.cables, toCable),
        outlets: shapeList(data.outlets, CABLING_LIMITS.outlets, toOutlet),
        panels: shapeList(data.panels, CABLING_LIMITS.panels, toPanel),
        available: true,
      };
    },
  };
}

// Audit C16 (2026-12-02): die Geräteliste trägt IP-Adressen und Seriennummern, die doku selbst nur
// tool-doku zeigt. labels reicht sie deshalb nur an admins oder Mitglieder von tool-doku weiter.
function mayUseDoku(groups) {
  const list = Array.isArray(groups) ? groups : [];
  return list.includes("admins") || list.includes("tool-doku");
}

module.exports = { createDokuProxy, mayUseDoku, CABLING_LIMITS };
