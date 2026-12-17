// canary-ui.js — Köderdateien in der Oberfläche (Paket H4 „Grundschutz-2“, Agent 2.8).
//
// Geräteseite › Überblick: Karte „Köderdateien“ unter dem Grundschutz — was die Richtlinie für dieses Gerät
// sagt (an/aus, nur melden oder isolieren, woher), ob der Agent es schon kann (ab 2.8), der offene Vorfall
// und die Treffer der letzten 30 Tage: Datei, was geschah (geändert/umbenannt/gelöscht), Prozess, Benutzer,
// Stand der Isolierung — immer mit Zeichen UND Wort. Ohne Köder in der Richtlinie und ohne Treffer bleibt die
// Karte weg. Daten: GET /api/rmm/customers/:id/canary (lib/canary-routes.js). Eingestellt wird in der
// Richtlinie (Gruppe „Köderdateien“), gehandelt im Vorfall (Isolieren, Aufheben, Abschließen).
//
// Oben der reine Teil (ohne DOM, getestet in doku/canary-ui.test.js), unten das Laden im Browser.
// Klassisches Skript nach app.js; aufgerufen wird erst aus route().
"use strict";

(function (root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const DATE_TIME = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  // Kurz für die schmale Spalte der Geräteseite (die Treffer reichen 30 Tage zurück): „02.10., 09:58“.
  const SHORT = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const valid = (v) => v && Number.isFinite(Date.parse(v));
  const deDateTime = (v) => (valid(v) ? DATE_TIME.format(new Date(v)) : "");
  const deShort = (v) => (valid(v) ? SHORT.format(new Date(v)) : "");

  // Stand der Isolierung je Treffer: Zeichen, Wortklasse, Streifen.
  const ISOLATION_VIEW = {
    none: { sign: "!", cls: "st-text st-warn", st: "st-warn" },
    waiting: { sign: "!", cls: "st-text st-warn", st: "st-warn" },
    pending: { sign: "…", cls: "st-text st-warn", st: "st-warn" },
    isolated: { sign: "✕", cls: "st-text st-crit", st: "st-crit" },
    skipped: { sign: "✕", cls: "st-text st-crit", st: "st-crit" },
    failed: { sign: "✕", cls: "st-text st-crit", st: "st-crit" },
    aborted: { sign: "!", cls: "st-text st-warn", st: "st-warn" },
  };

  function incidentHref(id) {
    return `#/rmm/vorfaelle/${encodeURIComponent(id)}`;
  }

  // Ein Treffer als Eintrag der Verlaufsliste. hits 0 = reine Zustandsmeldung zur Isolierung.
  function hitHtml(h) {
    const v = ISOLATION_VIEW[h.isolation] || ISOLATION_VIEW.none;
    const title = h.status ? "Isolierung" : `${h.file || "Köderdatei"} ${h.eventWord || "ausgelöst"}`;
    const who = h.status ? "" : [
      h.process ? `${esc(h.process)}${h.pid !== null && h.pid !== undefined ? ` (PID ${esc(h.pid)})` : ""}` : "Prozess unbekannt",
      h.user ? `Benutzer ${esc(h.user)}` : "niemand angemeldet",
      h.hits > 1 ? `${esc(h.hits)} Treffer` : "",
    ].filter(Boolean).join(" · ");
    return `<li class="${v.st}">
      <div class="feed-head"><span class="feed-glyph" aria-hidden="true">${esc(v.sign)}</span><b>${esc(title)}</b><time datetime="${esc(h.at)}" title="${esc(deDateTime(h.at))}">${esc(deShort(h.at))}</time></div>
      <p><span class="${v.cls}">${esc(h.isolationWord || "")}</span>${who ? ` — ${who}` : ""}</p>
      ${h.path ? `<p>${esc(h.path)}${h.newPath ? ` → ${esc(h.newPath)}` : ""}</p>` : ""}
      ${h.detail ? `<p>Agent: ${esc(h.detail)}</p>` : ""}
    </li>`;
  }

  // Zeile „Richtlinie“: an/aus, Aktion, woher; dazu, ob der Agent es schon kann.
  function policyHtml(policy, agent) {
    if (!policy) return '<p class="m-0 text-sm muted">Kein Agent an diesem Gerät — Köderdateien legt nur ein Agent ab Version 2.8 an.</p>';
    const on = policy.enabled;
    // Grün mit „✓“ nur, wenn die Köder auch wirken: bei einem Agenten vor 2.8 ist „an“ nur die Einstellung – neutral „–“, der
    // Hinweis darunter sagt warum (Browser-Check Welle H/I, Hinweis 8: das grüne „✓ an“ täuschte Schutz vor).
    const works = on && !(agent && !agent.supported);
    const line = `<p class="m-0 text-sm"><span class="${works ? "st-text st-ok" : "st-text st-none"}"><span aria-hidden="true">${works ? "✓" : "–"}</span> ${esc(on ? "an" : "aus")}</span>${on ? ` — ${esc(policy.action === "isolate" ? "melden und Gerät isolieren (ab dem zweiten Köder)" : "nur melden")}` : ""} <span class="muted">(${esc(policy.source || "Werkseinstellung")})</span></p>`;
    const old = on && agent && !agent.supported
      ? `<p class="m-0 mt-1 text-sm"><span class="st-text st-warn"><span aria-hidden="true">!</span> Agent ${esc(agent.version || "unbekannt")}:</span> Köderdateien gibt es erst ab Agent 2.8 — bis zum Update bleibt das Gerät ohne Köder.</p>`
      : "";
    return line + old;
  }

  function incidentHtml(inc) {
    if (!inc) return "";
    const isolated = inc.isolation === "isolated";
    return `<p class="m-0 mt-2 text-sm"><span class="st-text st-crit"><span aria-hidden="true">✕</span> Vorfall #${esc(inc.id)} offen</span> — ${esc(inc.isolationLabel || inc.isolation)}${isolated && inc.isolated_at ? ` seit ${esc(deDateTime(inc.isolated_at))}` : ""} · <a href="${incidentHref(inc.id)}">Vorfall öffnen</a></p>`;
  }

  // Ganze Karte oder "" (nichts zu zeigen: Köder aus und keine Treffer).
  function cardHtml(data) {
    const head = '<div class="card-head"><h2>Köderdateien</h2><span class="card-meta">letzte 30 Tage</span></div>';
    const open = '<section class="card" id="dp-canary">';
    if (!data) return `${open}${head}<p class="m-0 text-sm muted">Die Köderdateien sind gerade nicht abrufbar.</p></section>`;
    const hits = Array.isArray(data.hits) ? data.hits : [];
    if (!hits.length && !(data.policy && data.policy.enabled) && !data.incident) return "";
    // Ein Agent vor 2.8 überwacht nichts: dort steht neutral „–“, nie das grüne „✓ keine Auslösung“ (kein Schutz vortäuschen).
    const unsupported = Boolean(data.agent && !data.agent.supported);
    const list = hits.length
      ? `<ul class="feed-list mt-2">${hits.map(hitHtml).join("")}</ul>`
      : unsupported
        ? '<p class="m-0 mt-2 text-sm"><span class="st-text st-none"><span aria-hidden="true">–</span> Köder erst ab Agent 2.8</span></p>'
        : '<p class="m-0 mt-2 text-sm"><span class="st-text st-ok"><span aria-hidden="true">✓</span> keine Auslösung</span> <span class="muted">in den letzten 30 Tagen</span></p>';
    return `${open}${head}${policyHtml(data.policy, data.agent)}${incidentHtml(data.incident)}${list}</section>`;
  }

  const api = { ISOLATION_VIEW, hitHtml, policyHtml, incidentHtml, cardHtml, incidentHref, deDateTime };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuCanary = api;
})(typeof window !== "undefined" ? window : null);

// --- Browser ------------------------------------------------------------------------------------------

function cnDevicePlaceholderHtml() {
  return '<section class="card" id="dp-canary" hidden></section>';
}

// Lädt nach (wie Gesundheitsscore und Grundschutz). Gerät: ?deviceId, Agent ohne Gerät: ?agentId.
async function cnFillDeviceCard(ctx) {
  const el = document.getElementById("dp-canary");
  if (!el || !ctx || !ctx.customerId) return;
  const query = ctx.device ? `deviceId=${encodeURIComponent(ctx.device.id)}` : ctx.agent ? `agentId=${encodeURIComponent(ctx.agent.id)}` : "";
  if (!query) return;
  let data;
  try {
    data = await api(`/api/rmm/customers/${encodeURIComponent(ctx.customerId)}/canary?${query}`);
  } catch {
    data = null;
  }
  // Späte Antwort: nur in genau diese Karte, nie in die Seite eines inzwischen geöffneten anderen Geräts.
  if ((typeof dpCurrent !== "undefined" && ctx !== dpCurrent) || !el.isConnected) return;
  const html = window.dokuCanary.cardHtml(data);
  if (!html) {
    el.remove();
    return;
  }
  el.outerHTML = html;
}
