// Rückkanal doku → Ticket (Paket rmm-im-ticket, D4).
//
// Wer die Ticketakte verlässt und in doku handelt (Übergabe von der Karte „Gerät“), trägt in den
// Anfragen den Kopf X-Via-Ticket: <Ticket-ID>. Nach einer ERFOLGREICHEN Handlung — Neustart angefragt,
// Skript gestartet, Fernzugriff geöffnet — meldet doku das an tickets
// (POST /api/internal/tickets/:id/rmm-note), und dort entsteht eine interne Notiz („Neustart
// angefragt von …“). Gemeldet wird erst nach der Antwort (2xx), nie vorher, und ein Ausfall von
// tickets berührt die Handlung nicht: er wird nur protokolliert.
//
// Der Kopf ist Angabe des Browsers und deshalb nur ein Hinweis: tickets nimmt die Notiz nur an, wenn
// das Gerät und der Kunde zum Ticket passen (409 sonst) und begrenzt sie je Ticket. Gemeldet werden
// nur Art, Ausgang, Gerät, Kunde, Nutzer und — für den Wortlaut — Skriptname bzw. Fernzugriffsmodus,
// nie Parameter, Ausgaben oder Geheimnisse.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");

const VIA_HEADER = "x-via-ticket";
const TIMEOUT_MS = 4000;
const ID_RE = /^[1-9]\d{0,8}$/;
const PATH_RE = /^\/api\/agents\/([1-9]\d{0,9})\/(reboot-request|commands|scripts\/run|remote\/session)$/;
const MODE_WORDS = { desktop: "Desktop", terminal: "Terminal", files: "Dateien" };

function ticketIdOf(req) {
  const raw = typeof req.header === "function" ? req.header(VIA_HEADER) : req.headers && req.headers[VIA_HEADER];
  return typeof raw === "string" && ID_RE.test(raw) ? Number(raw) : 0;
}

// Zählt die Anfrage als eine der vier Handlungen? → { kind, agentId } | null. Befehle zählen nur als
// REBOOT (Herunterfahren und alles andere gehören nicht zur Ticket-Übergabe).
function match(req) {
  if (req.method !== "POST") return null;
  const m = PATH_RE.exec(req.path || "");
  if (!m) return null;
  const agentId = Number(m[1]);
  if (m[2] === "reboot-request") return { kind: "reboot-request", agentId };
  if (m[2] === "commands") return req.body && req.body.type === "REBOOT" ? { kind: "reboot-command", agentId } : null;
  if (m[2] === "scripts/run") return { kind: "script", agentId };
  return { kind: "remote", agentId };
}

const AGENT_SQL = `
  SELECT a.hostname, a.general_device_id, c.central_id
    FROM rmm_agents a JOIN customers c ON c.id = a.customer_id
   WHERE a.id = $1`;
const SCRIPT_SQL = `
  SELECT s.name FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`;

const oneLine = (v, max) => String(v == null ? "" : v).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

async function describe(pool, hit, req, status) {
  const agent = (await pool.query(AGENT_SQL, [hit.agentId])).rows[0];
  if (!agent || !agent.general_device_id || !agent.central_id) return null;
  const payload = {
    kind: hit.kind === "script" ? "script" : hit.kind === "remote" ? "remote" : "reboot",
    outcome: status === 202 ? "held" : "done",
    deviceKey: `g${agent.general_device_id}`,
    customer: agent.central_id,
  };
  if (hit.kind === "script") {
    const versionId = Number(req.body && req.body.versionId);
    if (Number.isInteger(versionId) && versionId > 0) {
      const row = (await pool.query(SCRIPT_SQL, [versionId])).rows[0];
      const name = row ? oneLine(row.name, 120) : "";
      if (name) payload.detail = name;
    }
  } else if (hit.kind === "remote") {
    // Wie remote-routes.js: ein unbekannter oder fehlender Modus gilt als Desktop.
    const mode = req.body && Object.prototype.hasOwnProperty.call(MODE_WORDS, req.body.mode) ? req.body.mode : "desktop";
    payload.detail = MODE_WORDS[mode];
  }
  return payload;
}

// Middleware: ohne Kopf oder passende Route geschieht nichts; bei Treffern wird erst NACH der Antwort
// (2xx) gemeldet. `notify({ ticketId, payload })` liefert { ok, status } oder wirft; `log(text)`.
function viaTicketMiddleware({ getPool, currentUser, notify, log = (m) => console.warn(m) }) {
  return function viaTicket(req, res, next) {
    const ticketId = ticketIdOf(req);
    if (ticketId && req.method === "POST" && PATH_RE.test(req.path || "")) {
      res.on("finish", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        const hit = match(req);
        if (!hit) return;
        Promise.resolve()
          .then(() => describe(getPool(), hit, req, res.statusCode))
          .then(async (payload) => {
            if (!payload) return;
            const out = await notify({ ticketId, payload: { ...payload, actor: currentUser(req) } });
            if (out && out.ok === false) log(`ticket-note: tickets hat die Notiz für Ticket ${ticketId} nicht angenommen (${out.status || out.error || "?"})`);
          })
          .catch((err) => log(`ticket-note: Notiz für Ticket ${ticketId} nicht gemeldet: ${err && err.message}`));
      });
    }
    next();
  };
}

// POST an tickets. Wirft nie: Netzfehler, Zeitüberschreitung und Fehlerstatus kommen als Ergebnis zurück.
async function notifyTicket({ ticketId, payload }, { ticketsUrl = "http://tickets:3000", secret, fetchImpl, timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("tickets", `${String(ticketsUrl).replace(/\/+$/, "")}/api/internal/tickets/${ticketId}/rmm-note`, {
      method: "POST",
      iss: "doku",
      fetch: fetchImpl,
      legacySecret: secret || undefined,
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return { ok: !!res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { viaTicketMiddleware, notifyTicket, ticketIdOf, match, VIA_HEADER };
