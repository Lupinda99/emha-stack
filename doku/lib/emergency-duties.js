// Meldepflichten zum Vorfall-Modus (Tiefe-Runde emergency-tiefe, Audit S3 E4): Fristen-Uhr und
// Meldeprotokoll liegen in emergency (dort stehen Einstufung, Meldepflicht-Matrix und Kontakte des
// Kunden); doku zeigt sie im Vorfall und schreibt Kenntnisnahme, Einschätzung und Meldungen durch.
// Transport: interne Routen von emergency hinter EMERGENCY_INCIDENT_SECRET — ein eigenes Geheimnis,
// das nur doku und emergency kennen (Review: nicht das breite CUSTOMERS_INTERNAL_SECRET). Leer =
// Anbindung aus. Wer gehandelt hat, geht als Kopf X-Doku-Actor mit (URL-kodiert); emergency
// kennzeichnet ihn im Protokoll als „über doku: <Name>“.
//
//   POST/GET/PUT {EMERGENCY_URL}/api/internal/customers/:centralId/incidents/doku/:id
//   POST         …/notifications
//   POST         …/close          (Feinschliff A, E11: Abschluss des Vorfalls)
//
// Lebenszyklus (Feinschliff A, Tiefe-Audit T1 E11): nachgemeldet wird nur ein OFFENER Vorfall und
// nur, wenn der Aufrufer Vorfälle bearbeiten darf (rmm.incident) — ein Lesezugriff auf einen
// abgeschlossenen Altfall startet keine Fristen mehr. Der Abschluss fragt vorher die offenen
// Meldefristen ab (openDuties) und meldet ihn danach an emergency (close).
//
// Ein nicht erreichbares emergency darf den Vorfall-Modus nie blockieren: das Öffnen meldet im
// Hintergrund an (fehlertolerant), die Anzeige holt mit kurzem Zeitlimit und meldet bei Bedarf nach.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const DEFAULT_TIMEOUT_MS = 3000;

class EmergencyUnavailableError extends Error {
  constructor(message) {
    super(message || "Das Notfallhandbuch (emergency) ist gerade nicht erreichbar.");
    this.name = "EmergencyUnavailableError";
    this.status = 503;
  }
}

function createDutiesClient({ baseUrl = process.env.EMERGENCY_URL || "http://emergency:3000", secret = process.env.EMERGENCY_INCIDENT_SECRET || "", fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const enabled = !!(baseUrl && secret);
  const pathOf = (centralId, incidentId) => `/api/internal/customers/${encodeURIComponent(centralId)}/incidents/doku/${encodeURIComponent(incidentId)}`;

  async function call(method, path, body, actor = "") {
    let res;
    try {
      res = await serviceFetch("emergency", `${String(baseUrl).replace(/\/+$/, "")}${path}`, {
        fetch: fetchImpl,
        iss: "doku",
        legacySecret: secret,
        method,
        headers: { "X-Doku-Actor": encodeURIComponent(String(actor || "").slice(0, 100)), accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new EmergencyUnavailableError();
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  }

  // Fehler aus emergency (400 Validierung, 409) als klare Meldung weiterreichen, alles andere 503.
  function unwrap(r) {
    if (r.status >= 200 && r.status < 300) return r.data;
    if (r.status === 400 || r.status === 409) {
      const err = new Error((r.data && r.data.error) || "Ungültige Angabe");
      err.status = r.status;
      throw err;
    }
    throw new EmergencyUnavailableError();
  }

  return {
    enabled,
    // Vorfall anmelden (idempotent). Wirft nie — für den Hintergrund nach dem Öffnen.
    async register(centralId, incident, actor) {
      if (!enabled || !centralId) return null;
      try {
        const r = await call("POST", pathOf(centralId, incident.id), {
          title: incident.title || "",
          url: incident.url || "",
          openedAt: new Date(incident.openedAt).getTime(),
        }, actor);
        return r.status < 300 ? r.data : null;
      } catch {
        return null;
      }
    },
    // Fristen-Uhr + Protokoll. Unbekannt in emergency (vor dem Deploy geöffnet oder Anmeldung
    // verloren) → nachmelden und erneut lesen — aber nur für einen offenen Vorfall
    // (`incident.open`) und mit `mayRegister` (rmm.incident). → Daten oder { available: false, reason }
    async load(centralId, incident, actor, { mayRegister = true } = {}) {
      if (!enabled) return { available: false, reason: "Notfallhandbuch nicht angebunden." };
      if (!centralId) return { available: false, reason: "Kunde ist nicht mit dem Kundenstamm verknüpft." };
      let r = await call("GET", pathOf(centralId, incident.id));
      if (r.status === 404 && r.data && r.data.unknown !== false && incident.open === false) {
        return { available: false, notRecorded: true, reason: "Nicht erfasst: Der Vorfall wurde abgeschlossen, bevor das Notfallhandbuch ihn kannte — für ihn laufen keine Meldefristen." };
      }
      if (r.status === 404 && r.data && r.data.unknown !== false && !mayRegister) {
        return { available: false, reason: "Noch nicht im Notfallhandbuch angemeldet — das geschieht, sobald jemand mit dem Recht „Vorfälle bearbeiten“ den Vorfall öffnet." };
      }
      if (r.status === 404 && r.data && r.data.unknown !== false) {
        const reg = await call("POST", pathOf(centralId, incident.id), {
          title: incident.title || "",
          url: incident.url || "",
          openedAt: new Date(incident.openedAt).getTime(),
        }, actor);
        if (reg.status === 404) return { available: false, reason: "Kunde im Notfallhandbuch nicht bekannt." };
        r = reg;
      }
      if (r.status === 404) return { available: false, reason: "Kunde im Notfallhandbuch nicht bekannt." };
      return { available: true, ...unwrap(r) };
    },
    async update(centralId, incidentId, body, actor) {
      return { available: true, ...unwrap(await call("PUT", pathOf(centralId, incidentId), body, actor)) };
    },
    async log(centralId, incidentId, body, actor) {
      return { available: true, ...unwrap(await call("POST", `${pathOf(centralId, incidentId)}/notifications`, body, actor)) };
    },
    // Offene Meldefristen vor dem Abschluss (ohne Nachmelden).
    // → { checked: false } (aus/nicht erreichbar/Fehler) | { checked: true, known, rows: [...] }
    async openDuties(centralId, incidentId) {
      if (!enabled || !centralId) return { checked: false };
      let r;
      try {
        r = await call("GET", pathOf(centralId, incidentId));
      } catch {
        return { checked: false };
      }
      if (r.status === 404 && r.data && r.data.unknown !== false) return { checked: true, known: false, rows: [] };
      if (r.status !== 200 || !r.data) return { checked: false };
      const rows = ((r.data.clock && r.data.clock.rows) || [])
        .filter((row) => ["offen", "ueberfaellig", "unverzueglich"].includes(row.state))
        .map((row) => ({ key: row.key, label: row.label, state: row.state, deadlineText: row.deadlineText || "", check: !!row.check }));
      return { checked: true, known: true, rows };
    },
    // Abschluss an emergency melden. Wirft nie; → Daten, null (aus/Fehler) oder { unknown: true }.
    // continueDuties undefined = emergency entscheidet (Nachzug alter Abschlüsse).
    async close(centralId, incidentId, { closedAt, continueDuties } = {}, actor) {
      if (!enabled || !centralId) return null;
      try {
        const body = { closedAt: new Date(closedAt).getTime() };
        if (typeof continueDuties === "boolean") body.continueDuties = continueDuties;
        const r = await call("POST", `${pathOf(centralId, incidentId)}/close`, body, actor);
        if (r.status === 404) return { unknown: true };
        return r.status < 300 ? r.data : null;
      } catch {
        return null;
      }
    },
  };
}

module.exports = { createDutiesClient, EmergencyUnavailableError };
