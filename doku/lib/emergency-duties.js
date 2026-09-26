// Meldepflichten zum Vorfall-Modus (Tiefe-Runde emergency-tiefe, Audit S3 E4): Fristen-Uhr und
// Meldeprotokoll liegen in emergency (dort stehen Einstufung, Meldepflicht-Matrix und Kontakte des
// Kunden); doku zeigt sie im Vorfall und schreibt Kenntnisnahme, Einschätzung und Meldungen durch.
// Transport: interne Routen von emergency hinter CUSTOMERS_INTERNAL_SECRET (dasselbe Geheimnis wie
// „Aus doku übernehmen“ und der Geräteakte-Rückverweis, kein neues).
//
//   POST/GET/PUT {EMERGENCY_URL}/api/internal/customers/:centralId/incidents/doku/:id
//   POST         …/notifications
//
// Ein nicht erreichbares emergency darf den Vorfall-Modus nie blockieren: das Öffnen meldet im
// Hintergrund an (fehlertolerant), die Anzeige holt mit kurzem Zeitlimit und meldet bei Bedarf nach.
"use strict";

const DEFAULT_TIMEOUT_MS = 3000;

class EmergencyUnavailableError extends Error {
  constructor(message) {
    super(message || "Das Notfallhandbuch (emergency) ist gerade nicht erreichbar.");
    this.name = "EmergencyUnavailableError";
    this.status = 503;
  }
}

function createDutiesClient({ baseUrl = process.env.EMERGENCY_URL || "http://emergency:3000", secret = process.env.CUSTOMERS_INTERNAL_SECRET || "", fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const enabled = !!(baseUrl && secret);
  const pathOf = (centralId, incidentId) => `/api/internal/customers/${encodeURIComponent(centralId)}/incidents/doku/${encodeURIComponent(incidentId)}`;

  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}${path}`, {
        method,
        headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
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
          actor: actor || "",
        });
        return r.status < 300 ? r.data : null;
      } catch {
        return null;
      }
    },
    // Fristen-Uhr + Protokoll. Unbekannt in emergency (vor dem Deploy geöffnet oder Anmeldung
    // verloren) → nachmelden und erneut lesen. → Daten oder { available: false, reason }
    async load(centralId, incident, actor) {
      if (!enabled) return { available: false, reason: "Notfallhandbuch nicht angebunden." };
      if (!centralId) return { available: false, reason: "Kunde ist nicht mit dem Kundenstamm verknüpft." };
      let r = await call("GET", pathOf(centralId, incident.id));
      if (r.status === 404 && r.data && r.data.unknown !== false) {
        const reg = await call("POST", pathOf(centralId, incident.id), {
          title: incident.title || "",
          url: incident.url || "",
          openedAt: new Date(incident.openedAt).getTime(),
          actor: actor || "",
        });
        if (reg.status === 404) return { available: false, reason: "Kunde im Notfallhandbuch nicht bekannt." };
        r = reg;
      }
      if (r.status === 404) return { available: false, reason: "Kunde im Notfallhandbuch nicht bekannt." };
      return { available: true, ...unwrap(r) };
    },
    async update(centralId, incidentId, body) {
      return { available: true, ...unwrap(await call("PUT", pathOf(centralId, incidentId), body)) };
    },
    async log(centralId, incidentId, body) {
      return { available: true, ...unwrap(await call("POST", `${pathOf(centralId, incidentId)}/notifications`, body)) };
    },
  };
}

module.exports = { createDutiesClient, EmergencyUnavailableError };
