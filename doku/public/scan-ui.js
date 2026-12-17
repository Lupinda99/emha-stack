// scan-ui.js — Scan-Seite (Paket P11): #/scan/<token>, das Ziel des QR-Codes auf dem Geräte-Etikett
// (QR → go /d/<token> → hierher). Eine schlanke Ansicht für das Handy: Gerät, Kunde, Standort, Status aus
// dem RMM (Wort und Zeichen), drei Karten (RMM-Status, Verknüpft, Letzte Aktivitäten) und eine
// Knopfleiste (Ticket anlegen, Fernzugriff, Zur Geräteakte).
//
// Der reine Teil (Statuswort, Knöpfe je Recht, Karten als HTML-Text) hat weder DOM noch fetch und ist
// in scan-ui.test.js ohne Browser geprüft; die Seite bekommt ihre Umgebung (Rechte, Agent-Zustand, Zeit,
// Ticket-Antwort) als Parameter. Darunter das Browser-Skript: lädt GET /api/scan/<token> (lib/scan-routes.js)
// und ergänzt die Knopfleiste, sobald die Antworten aus tickets und der Fernsteuerung da sind.
//
// Rechte: Der Server liefert RMM-Angaben nur mit rmm.view (sonst fehlt der Block). Fernzugriff gibt es
// nur mit rmm.remote.desktop UND wenn der Agent online ist UND die Richtlinie ihn zulässt — dann
// führt der Knopf auf den vorhandenen Weg (Geräteseite › Werkzeuge › Fernsteuerung), der selbst nichts
// startet. Wer das Gerät nicht sehen darf, bekommt „Nicht gefunden“ (nie „Kein Zugriff“).
//
// Der Verknüpft-Chip (Objektreferenz, Paket P4, shared/related-chip.js) sitzt in der Karte „Verknüpft“
// in <div class="scan-related" data-related-ref="emha:doku:device:<key>">. Das Markup kommt über
// env.relatedChip (im Browser stackRelated.chipHtml), geladen wird er beim Sichtbarwerden vom Chip selbst;
// ohne zentrale Kundenkennung oder ohne das Skript bleibt der Platzhalter leer.
"use strict";

(function (root) {
  // Der Kopf der „Nicht gefunden“-Seite kommt aus page-head.js: im Browser global, im Test per require.
  const pageHeadHtml = root.pageHeadHtml || (typeof require === "function" ? require("./page-head.js").pageHeadHtml : null);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

  const ACTIVITY_LIMIT = 5;
  const SEVERITY_WORDS = { critical: "Kritisch", error: "Fehler", warning: "Warnung", info: "Hinweis" };
  const ALERT_STATE_WORDS = { open: "offen", acknowledged: "bestätigt" };
  const AUDIT_WORDS = { created: "Angelegt", updated: "Geändert", deleted: "Gelöscht", trashed: "In den Papierkorb gelegt", restored: "Wiederhergestellt", merged: "Zusammengeführt", imported: "Importiert" };

  // Adresse der Geräteakte: Doku-Gerät #/kunden/<id>/geraete/<n>, Schrankgerät …/geraete/r<n> (wie
  // device-page-ui.js pageHref und app.js route()).
  function deviceHref(data, tab, sub) {
    const dev = data.device.source === "rack" ? `r${data.device.id}` : String(data.device.id);
    const t = tab ? `/${tab}${sub ? `/${sub}` : ""}` : "";
    return `#/kunden/${data.customer.id}/geraete/${dev}${t}`;
  }

  function stampOf(agent) {
    return agent.service_mode && agent.last_heartbeat_at ? agent.last_heartbeat_at : agent.last_seen_at;
  }

  // Statuszeile: immer Zeichen UND Wort. Online/zuletzt/offline kommt vom Agent-Zustand der Oberfläche
  // (agentContact in app.js, dieselben Schwellen wie überall), Freigabe-Wartestand geht vor.
  function statusOf(data, env) {
    if (data.device.source === "rack") return { st: "st-none", sign: "–", word: "Schrankgerät ohne Agent" };
    if (!data.rmm) return { st: "st-none", sign: "–", word: "RMM-Status nicht sichtbar" };
    const agent = data.rmm.agent;
    if (!agent) return { st: "st-none", sign: "–", word: "Kein RMM-Agent" };
    if (agent.approval_pending_at) return { st: "st-warn", sign: "!", word: "Wartet auf Freigabe" };
    const c = env.agentContact(agent);
    if (c.dot === "st-ok") return { st: "st-ok", sign: "✓", word: "Online" };
    if (c.dot === "is-stale") return { st: "st-warn", sign: "!", word: cap(c.label) };
    return { st: "st-off", sign: "○", word: cap(c.label) };
  }

  function alertsSummary(data) {
    const alerts = data.rmm && data.rmm.alerts;
    if (!alerts) return "";
    if (!alerts.total) return `<span class="st-text st-ok"><span aria-hidden="true">✓</span> Keine offenen Alarme</span>`;
    const severe = alerts.items.some((a) => a.severity === "critical" || a.severity === "error");
    const word = alerts.total === 1 ? "1 offener Alarm" : `${alerts.total} offene Alarme`;
    return `<span class="${severe ? "st-text st-crit" : "st-text st-warn"}"><span aria-hidden="true">${severe ? "✕" : "!"}</span> ${word}</span>`;
  }

  function isOnline(data, env) {
    const agent = data.rmm && data.rmm.agent;
    return Boolean(agent) && !agent.approval_pending_at && env.agentContact(agent).dot === "st-ok";
  }

  // Grund, warum „Ticket anlegen“ nicht geht — als sichtbarer Text unter der Knopfleiste (ein Tooltip
  // gibt es auf dem Handy nicht). tickets: undefined = wird noch geprüft, null/available:false = nicht
  // erreichbar, canCreate:false = Recht fehlt.
  function ticketHint(tickets) {
    if (tickets === undefined) return "Das Recht zum Anlegen von Tickets wird geprüft …";
    if (!tickets || tickets.available === false) return "Ticket anlegen ist gerade nicht prüfbar (Ticket-App nicht erreichbar).";
    if (tickets.canCreate !== true) return "Ticket anlegen geht nicht: Dir fehlt das Recht „Tickets anlegen“ in der Ticket-App.";
    return "";
  }

  function actionsOf(data, env) {
    const out = [];
    const tickets = env.tickets;
    if (env.ticketHref) {
      const dt = root.deviceTickets;
      out.push({ key: "ticket", html: dt.newTicketHtml(env.ticketHref, tickets === undefined ? null : tickets, "btn btn-primary") });
    }
    const remoteOk = !env.remote || env.remote.ok !== false;
    if (env.can("rmm.remote.desktop") && isOnline(data, env) && remoteOk) {
      out.push({ key: "remote", html: `<a class="btn btn-secondary" href="${esc(deviceHref(data, "werkzeuge", "fernsteuerung"))}">Fernzugriff</a>` });
    }
    out.push({ key: "akte", html: `<a class="btn btn-secondary" href="${esc(deviceHref(data))}">Zur Geräteakte</a>` });
    return out;
  }

  function openTicketsWord(tickets) {
    if (tickets === undefined) return "Lädt Tickets …";
    if (!tickets || tickets.available === false) return "nicht verfügbar";
    return String((tickets.open || []).length);
  }

  function alertRowHtml(a, env) {
    return `<li><strong>${esc(SEVERITY_WORDS[a.severity] || cap(a.severity))}</strong> ${esc(a.title)} <span class="muted">— ${esc(ALERT_STATE_WORDS[a.status] || a.status)} · ${esc(env.time(a.opened_at))}</span></li>`;
  }

  function rmmCardHtml(data, env) {
    if (!data.rmm || data.device.source === "rack") return "";
    const agent = data.rmm.agent;
    if (!agent) {
      return `<section class="card"><div class="card-head"><h2>RMM-Status</h2></div><p class="m-0 text-sm muted">Diesem Gerät ist kein RMM-Agent zugeordnet.</p></section>`;
    }
    const c = env.agentContact(agent);
    const stamp = stampOf(agent);
    const alerts = data.rmm.alerts;
    const list = alerts.items.length
      ? `<ul class="plain-list mt-2">${alerts.items.map((a) => alertRowHtml(a, env)).join("")}</ul>${alerts.total > alerts.items.length ? `<p class="m-0 text-sm muted">${alerts.items.length} von ${alerts.total} offenen Alarmen · <a href="${esc(deviceHref(data, "alarme"))}">Alle Alarme</a></p>` : ""}`
      : `<p class="m-0 mt-2 text-sm muted">Keine offenen Alarme.</p>`;
    return `<section class="card">
      <div class="card-head"><h2>RMM-Status</h2><span class="card-meta"><a href="${esc(deviceHref(data, "alarme"))}">Alarme</a></span></div>
      <dl class="kv-list">
        <dt>Agent</dt><dd>${esc(agent.hostname || "—")}${agent.agent_version ? ` · Version ${esc(agent.agent_version)}` : ""}</dd>
        <dt>Verbindung</dt><dd>${esc(agent.approval_pending_at ? "Wartet auf Freigabe" : cap(c.label))}</dd>
        <dt>Letzter Kontakt</dt><dd>${stamp ? `<time datetime="${esc(stamp)}">${esc(env.time(stamp))}</time>` : "noch nie"}</dd>
      </dl>
      ${list}
    </section>`;
  }

  function relatedCardHtml(data, env) {
    const n = data.credentials.count;
    const creds = n > 0 ? `${n} vorhanden` : "keine";
    const ref = `emha:doku:device:${data.device.key}`;
    const chip = env.relatedChip ? env.relatedChip({ ref, customer: data.customer.centralId, label: data.device.name }) || "" : "";
    return `<section class="card">
      <div class="card-head"><h2>Verknüpft</h2></div>
      <dl class="kv-list is-spread">
        <dt>Zugangsdaten</dt><dd class="num">${esc(creds)}</dd>
        <dt>Offene Tickets</dt><dd class="num" id="scan-open-tickets">${esc(openTicketsWord(env.tickets))}</dd>
      </dl>
      <div class="scan-related" data-related-ref="${esc(ref)}">${chip}</div>
    </section>`;
  }

  // Einfacher Verlauf; im Browser nimmt die Seite stattdessen dpFeedHtml der Geräteseite (env.feedHtml).
  function defaultFeedHtml(items, env) {
    if (!items.length) return `<p class="m-0 text-sm muted">Für dieses Gerät wurde noch nichts aufgezeichnet.</p>`;
    return `<ul class="feed-list">${items.map((x) => `<li>
      <div class="feed-head"><span class="feed-glyph" aria-hidden="true">·</span><strong>${esc(AUDIT_WORDS[x.action] || x.action)}</strong><time datetime="${esc(String(x.created_at))}">${esc(env.time(x.created_at))}</time></div>
      <p>${esc([x.detail, x.actor || "unbekannt"].filter(Boolean).join(" · "))}</p>
    </li>`).join("")}</ul>`;
  }

  function activityCardHtml(data, env) {
    const items = (data.activity || []).slice(0, ACTIVITY_LIMIT);
    const body = env.feedHtml ? env.feedHtml(items) : defaultFeedHtml(items, env);
    return `<section class="card"><div class="card-head"><h2>Letzte Aktivitäten</h2></div>${body}</section>`;
  }

  // Alles, was die Seite zeigt, als Teile: der Browser tauscht nach den Antworten aus tickets und der
  // Fernsteuerung nur die Knopfleiste, den Hinweis und die Ticket-Zahl aus (der Verknüpft-Chip bleibt stehen).
  function buildScan(data, env) {
    const status = statusOf(data, env);
    const actions = actionsOf(data, env);
    const hint = env.ticketHref ? ticketHint(env.tickets) : "";
    return {
      status,
      actionsHtml: actions.map((a) => a.html).join(""),
      hintHtml: hint ? `<p class="muted text-sm m-0">${esc(hint)}</p>` : "",
      openTicketsWord: openTicketsWord(env.tickets),
      cards: [rmmCardHtml(data, env), relatedCardHtml(data, env), activityCardHtml(data, env)].filter(Boolean),
    };
  }

  function headHtml(data, env, m) {
    const agent = data.rmm && data.rmm.agent;
    const stamp = agent ? stampOf(agent) : null;
    const place = [data.location, data.rack].filter(Boolean).map(esc).join(" · ");
    const facts = [data.device.kind, data.device.os, data.device.ip].filter(Boolean).map(esc).join(" · ");
    return `<div class="view-header page-head">
      <nav class="page-crumbs" aria-label="Pfad"><a href="#/kunden">Kunden</a><span aria-hidden="true">›</span><a href="#/kunden/${esc(data.customer.id)}">${esc(data.customer.name)}</a><span aria-hidden="true">›</span><span aria-current="page">${esc(data.device.name)}</span></nav>
      <div class="page-title-row">
        <div class="page-title has-stripe ${m.status.st}">
          <div>
            <div class="page-title-line"><h1>${esc(data.device.name)}</h1></div>
            <p class="page-intro"><a href="#/kunden/${esc(data.customer.id)}">${esc(data.customer.name)}</a>${place ? ` · ${place}` : ""}</p>
            ${facts ? `<p class="page-intro">${facts}</p>` : ""}
            <p class="page-status"><span class="st-text ${m.status.st}"><span aria-hidden="true">${m.status.sign}</span> ${esc(m.status.word)}</span>${stamp ? `<span>Letzter Kontakt <time datetime="${esc(stamp)}">${esc(env.time(stamp))}</time></span>` : ""}${alertsSummary(data)}</p>
          </div>
        </div>
      </div>
    </div>`;
  }

  function scanHtml(data, env) {
    const m = buildScan(data, env);
    return `${headHtml(data, env, m)}
    <div class="scan-actions" id="scan-actions" role="group" aria-label="Aktionen">${m.actionsHtml}</div>
    <div id="scan-hint">${m.hintHtml}</div>
    <div class="scan-cards">${m.cards.join("")}</div>`;
  }

  // Kein Gerät zum Token (unbekannt, Kunde im Papierkorb, kein Recht): immer dieselbe Seite, nie „Kein Zugriff“.
  function notFoundHtml() {
    return `
    ${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], "Nicht gefunden"], title: "Nicht gefunden", intro: "Zu diesem Etikett gibt es kein Gerät (mehr)." })}
    <div class="empty-state" id="route-error-state" data-status="404">
      <h2>Wie geht es weiter?</h2>
      <p>Das Gerät wurde vielleicht gelöscht oder mit einem anderen zusammengeführt. Über die Kundenliste findest du es wieder.</p>
      <a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>
    </div>`;
  }

  const pureApi = { statusOf, buildScan, scanHtml, notFoundHtml, deviceHref, ACTIVITY_LIMIT };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = pureApi;
    return;
  }
  root.dokuScan = pureApi;

  // --- Browser: Seite laden und anzeigen ------------------------------------------------------------
  // Klassisches Skript nach app.js (api, view, can, setHeaderPath, setShellCustomer, loadingHtml,
  // agentContact, moduleUrlDF …) und device-page-ui.js (dpFeedHtml); aufgerufen aus route().
  function envFor(data, extra) {
    return {
      can: (p) => can(p),
      agentContact: (agent) => agentContact(agent),
      time: (iso) => (root.stackFormat ? root.stackFormat.dateTime(iso) : String(iso)),
      feedHtml: typeof dpFeedHtml === "function" ? (items) => dpFeedHtml(items, ACTIVITY_LIMIT) : undefined,
      ticketHref: data.customer.centralId
        ? moduleUrlDF("tickets", "/#/new", { customer: data.customer.centralId, title: `Gerät: ${data.device.name}`, source: "doku-geraeteakte", device: data.device.key, from: `emha:doku:device:${data.device.key}` })
        : null,
      // Chip „Verknüpft" (P4): nur mit zentraler Kundenkennung, wie auf der Geräteseite.
      relatedChip: root.stackRelated && data.customer.centralId ? (o) => root.stackRelated.chipHtml(o) : undefined,
      tickets: undefined,
      remote: null,
      ...extra,
    };
  }

  async function renderScanPage(token) {
    const here = () => String(window.location.hash).split("?")[0] === `#/scan/${token}`;
    view.innerHTML = loadingHtml("Lädt Gerät …");
    let data;
    try {
      data = await api(`/api/scan/${encodeURIComponent(token)}`);
    } catch (err) {
      if (!here()) return;
      if (err && err.status === 404) {
        setHeaderPath("Nicht gefunden");
        view.innerHTML = notFoundHtml();
        return;
      }
      throw err;
    }
    if (!here()) return;
    setHeaderPath(["Kunden", "#/kunden"], [data.customer.name, `#/kunden/${data.customer.id}`], data.device.name);
    window.opsAssistantContext = { customerId: data.customer.id, customer: data.customer.centralId || undefined };
    if (data.customer.centralId) setShellCustomer({ central_id: data.customer.centralId, name: data.customer.name });
    const env = envFor(data);
    view.innerHTML = scanHtml(data, env);

    // Ticket-Recht (tickets) und Fernsteuerung (Richtlinie, Notaus) kommen nach; nur die Knopfleiste,
    // der Hinweis und die Ticket-Zahl werden getauscht — der Rest der Seite (auch der Verknüpft-Chip) bleibt.
    const agent = data.rmm && data.rmm.agent;
    const wantsRemote = can("rmm.remote.desktop") && agent && !agent.approval_pending_at;
    const [tickets, quick] = await Promise.all([
      env.ticketHref ? api(`/api/customers/${data.customer.id}/device-file/${encodeURIComponent(data.device.key)}/tickets`).catch(() => null) : null,
      wantsRemote ? api(`/api/agents/${agent.id}/quick-actions`).catch(() => null) : null,
    ]);
    if (!here()) return;
    const remote = quick && Array.isArray(quick.items) ? quick.items.find((i) => i.key === "remote") || null : null;
    const m = buildScan(data, envFor(data, { tickets, remote }));
    const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
    set("scan-actions", m.actionsHtml);
    set("scan-hint", m.hintHtml);
    set("scan-open-tickets", esc(m.openTicketsWord));
  }
  root.renderScanPage = renderScanPage;
})(typeof window !== "undefined" ? window : globalThis);
