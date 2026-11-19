// Übung als runbooks-Durchlauf (Tiefe-Runde emergency-tiefe, Audit S3 E6). runbooks bietet dafür
// interne Endpunkte hinter CUSTOMERS_INTERNAL_SECRET (runbooks/lib/exercise-api.js) — dasselbe
// Geheimnis wie Kundenstamm- und doku-Abgleich, kein neues. Nur auf ausdrücklichen Klick.
"use strict";

const serviceAuth = require("@emha/stack-core/service-auth");
const { serviceFetch } = serviceAuth;
class RunbooksUnavailableError extends Error {
  constructor(message) {
    super(message || "Prozesse (runbooks) sind gerade nicht erreichbar.");
    this.name = "RunbooksUnavailableError";
  }
}

function createRunbooksClient({ baseUrl, fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const enabled = !!baseUrl && serviceAuth.canCall("runbooks");

  async function call(method, path, body, { timeout = timeoutMs } = {}) {
    if (!enabled) throw new RunbooksUnavailableError("Prozesse (runbooks) sind nicht angebunden.");
    let res;
    try {
      res = await serviceFetch("runbooks", `${baseUrl.replace(/\/+$/, "")}${path}`, {
        fetch: fetchImpl,
        iss: "emergency",
        method,
        headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new RunbooksUnavailableError();
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (res.status === 404) return { notFound: true, data };
    if (!res.ok) {
      const err = new Error((data && data.error) || `runbooks antwortet mit ${res.status}`);
      err.status = res.status >= 400 && res.status < 500 ? 400 : 502;
      throw err;
    }
    return { data };
  }

  return {
    enabled,
    async templates() {
      const r = await call("GET", "/api/internal/exercise-templates");
      return r.notFound ? [] : (r.data && r.data.templates) || [];
    },
    // → { runId, url, status, progress } oder null (Kunde/Vorlage in runbooks unbekannt)
    async startRun({ templateId, customerCentralId, title, exerciseUrl, requestedBy, dueOn }) {
      const r = await call("POST", "/api/internal/exercise-runs", { templateId, customerCentralId, title, exerciseUrl, requestedBy, dueOn });
      return r.notFound ? null : r.data;
    },
    // Stand eines Durchlaufs; null, wenn es ihn nicht (mehr) gibt. Kurzes Zeitlimit — die Übungsliste
    // darf nie auf runbooks warten.
    // Review: mit Kundenkennung — runbooks liefert nur Durchläufe genau dieses Kunden.
    async runSummary(runId, customerCentralId, { timeout = 2500 } = {}) {
      const r = await call("GET", `/api/internal/runs/${encodeURIComponent(runId)}/summary?customer=${encodeURIComponent(customerCentralId || "")}`, null, { timeout });
      return r.notFound ? null : r.data;
    },
  };
}

module.exports = { createRunbooksClient, RunbooksUnavailableError };
