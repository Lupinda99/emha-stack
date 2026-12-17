// Karte „Gerät“ in der rechten Spalte der Ticketakte (Paket rmm-im-ticket, D4).
//
// Zeigt, was doku über das Gerät des Tickets weiß (Zustand des Agenten, offene Alarme, letzte
// Aktivitäten, ausstehender Neustart) und bietet Knöpfe an, die in doku weiterführen: „Fernzugriff“,
// „Neustart anfragen“, „Skript ausführen“, „Zur Geräteakte“. Ausgeführt wird NICHTS aus dem Ticket:
// jeder Knopf ist ein Link (Übergabe, shared/handoff.js) auf das Gerät in doku, wo der Mensch mit
// seiner eigenen Sitzung, seinen Rechten, der Bedenkzeit und dem Verlauf von doku handelt.
//
// Reine Abbildung Antwort → Markup und Adressen, ohne DOM — deshalb in Node testbar (wie
// handoff-prefill.js). Die Adresse von doku kommt als `base` herein (window.stack.url("doku")),
// nie als Literal. Alles aus der Antwort wird mit `escape` ausgegeben; Status steht immer mit
// Zeichen UND Wort da.
(function (root) {
  "use strict";

  const KEY_RE = /^[gr][1-9]\d{0,9}$/;
  const CENTRAL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const ID_RE = /^[1-9]\d{0,8}$/;
  const BASE_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/?$/;

  // Aktionsnamen der Übergabe → Beschriftung und welches Recht der Antwort (can) sie braucht. doku
  // hält dieselbe Tabelle (public/ticket-handoff.js) — ein Name, den doku nicht kennt, bewirkt dort nichts.
  const ACTIONS = Object.freeze({
    remote: { label: "Fernzugriff", can: "remote" },
    reboot: { label: "Neustart anfragen", can: "reboot" },
    script: { label: "Skript ausführen", can: "script" },
  });

  const STATE_SIGNS = {
    online: ["st-text st-ok", "✓"],
    delayed: ["st-text st-warn", "!"],
    offline: ["st-text st-crit", "✕"],
    never: ["st-text st-warn", "!"],
    quarantined: ["st-text st-warn", "!"],
    pending: ["st-text st-warn", "!"],
  };
  const SEVERITY_SIGNS = { critical: ["st-text st-crit", "!"], error: ["st-text st-crit", "!"], warning: ["st-text st-warn", "!"], info: ["st-text st-none", "i"] };
  // Stufen des Gesundheitsscores (doku, Paket D1): Zeichen wie auf der Geräteseite in doku.
  const HEALTH_SIGNS = { gut: ["st-text st-ok", "✓"], beobachten: ["st-text st-warn", "!"], kritisch: ["st-text st-crit", "✕"] };
  const WHY_NOT_ONLINE = {
    delayed: "das Gerät hat sich zuletzt vor einigen Minuten gemeldet und gilt noch nicht als online.",
    offline: "das Gerät ist offline.",
    never: "das Gerät hat sich noch nie gemeldet.",
    quarantined: "der Agent steht unter Quarantäne.",
    pending: "der Agent wartet auf Freigabe.",
  };
  // Dieselben Gründe kurz, als sichtbarer Text unter den Knöpfen (Handy und Tastatur haben kein Hover:
  // ein Grund nur im title wäre dort unsichtbar).
  const SHORT_WHY = {
    delayed: "Gerät meldet sich verzögert",
    offline: "Gerät ist offline",
    never: "Gerät hat sich noch nie gemeldet",
    quarantined: "Agent steht unter Quarantäne",
    pending: "Agent wartet auf Freigabe",
  };
  const WHY_ID = "device-card-remote-why";

  function baseOf(base) {
    const b = typeof base === "string" ? base.trim() : "";
    return BASE_RE.test(b) ? b.replace(/\/+$/, "") : null;
  }
  const valid = (re, v) => typeof v === "string" || typeof v === "number" ? re.test(String(v)) : false;

  // Adresse eines Geräts in doku. Query VOR dem Hash (so baut auch die Console ihre Links; nur der
  // Hash überlebt eine Anmeldung nicht). null, wenn irgendein Teil nicht stimmt.
  function deviceUrl(base, { customer, device } = {}) {
    const b = baseOf(base);
    if (!b || !valid(CENTRAL_RE, customer) || !valid(KEY_RE, device)) return null;
    return `${b}/?${new URLSearchParams({ customer: String(customer), device: String(device) })}#/geraet`;
  }

  // Übergabe aus dem Ticket: wie deviceUrl plus Herkunft (`from=tickets:T-<Nummer>`), Ticket-ID (für
  // den Rückkanal: doku meldet die Handlung ans Ticket) und Aktion.
  function handoffUrl(base, { customer, device, ticketId, ticketNumber, action } = {}) {
    const b = baseOf(base);
    if (!b || !valid(CENTRAL_RE, customer) || !valid(KEY_RE, device) || !valid(ID_RE, ticketId) || !valid(ID_RE, ticketNumber)) return null;
    if (typeof action !== "string" || !Object.prototype.hasOwnProperty.call(ACTIONS, action)) return null;
    const q = new URLSearchParams({ customer: String(customer), device: String(device), from: `tickets:T-${ticketNumber}`, ticket: String(ticketId), action });
    return `${b}/?${q}#/geraet`;
  }

  const defaultEscape = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function sign(map, key, word, esc) {
    const [cls, glyph] = map[key] || ["st-text st-none", "?"];
    return `<span class="${cls}"><span aria-hidden="true">${glyph}</span> ${esc(word)}</span>`;
  }

  function head(esc, extra) {
    return `<div class="card-head"><h2 class="card-title" id="h-device-card">Gerät</h2>${extra || ""}</div>`;
  }
  function wrap(inner) {
    return `<section class="card ticket-device-card" id="ticket-device-card" aria-labelledby="h-device-card">${inner}</section>`;
  }

  function actionsHtml(brief, opts, esc) {
    const { ticket, base } = opts;
    const parts = [];
    let hint = "";
    const agent = brief.agent;
    const can = brief.can || {};
    const link = (action, label) => {
      const url = handoffUrl(base, { customer: ticket.customerCentralId, device: ticket.deviceKey, ticketId: ticket.id, ticketNumber: ticket.number, action });
      return url ? `<a class="btn btn-ghost btn-sm" href="${esc(url)}" data-device-action="${action}">${esc(label)}</a>` : "";
    };
    if (agent && can.remote) {
      if (agent.online) parts.push(link("remote", ACTIONS.remote.label));
      else {
        const why = `${ACTIONS.remote.label} gerade nicht verfügbar: ${WHY_NOT_ONLINE[agent.state] || "der Zustand des Geräts ist unbekannt."}`;
        parts.push(`<button type="button" class="btn btn-ghost btn-sm" aria-disabled="true" aria-describedby="${WHY_ID}" data-device-why="${esc(why)}">${esc(ACTIONS.remote.label)}</button>`);
        hint = `<p class="hint device-card-why" id="${WHY_ID}"><span aria-hidden="true">!</span> ${esc(ACTIONS.remote.label)} nicht verfügbar: ${esc(SHORT_WHY[agent.state] || "Zustand des Geräts unbekannt")}.</p>`;
      }
    }
    if (agent && can.reboot) parts.push(link("reboot", ACTIONS.reboot.label));
    if (agent && can.script) parts.push(link("script", ACTIONS.script.label));
    const url = deviceUrl(base, { customer: ticket.customerCentralId, device: ticket.deviceKey });
    if (url) parts.push(`<a class="btn btn-ghost btn-sm" href="${esc(url)}">Zur Geräteakte</a>`);
    const out = parts.filter(Boolean);
    return out.length ? `<div class="toolbar no-print device-card-actions">${out.join(" ")}</div>${hint}` : "";
  }

  function okHtml(brief, opts, esc, fmt) {
    const a = brief.agent;
    const rows = [];
    const row = (dt, dd) => rows.push(`<dt>${dt}</dt><dd>${dd}</dd>`);
    row("Gerät", `<strong>${esc(brief.name)}</strong>${brief.kind ? ` <span class="muted">${esc(brief.kind)}</span>` : ""}`);
    if (a) {
      row("Zustand", `${sign(STATE_SIGNS, a.state, a.word || "unbekannt", esc)}${a.lastContactAt ? ` <span class="muted">· letzter Kontakt ${esc(fmt.dateTime(a.lastContactAt))}</span>` : ""}`);
    } else if (brief.alerts === undefined) {
      row("Zustand", '<span class="muted">RMM-Angaben sind für dich nicht freigegeben</span>');
    } else {
      row("Zustand", '<span class="muted">Kein RMM-Agent auf diesem Gerät</span>');
    }
    if (brief.health) {
      const h = brief.health;
      row("Gesundheit", `<strong>${esc(h.score)}</strong> <span class="muted">von 100</span> · ${sign(HEALTH_SIGNS, h.level, h.label || "unbekannt", esc)}`);
    }
    if (brief.customer && brief.customer.name) row("Kunde", esc(brief.customer.name));
    if (brief.location) row("Standort", esc(brief.location));
    if (brief.os) row("System", esc(brief.os));
    if (brief.ip) row("Letzte IP", `<span class="mono">${esc(brief.ip)}</span>`);
    if (brief.pendingReboot === true) row("Neustart", sign({ w: ["st-text st-warn", "!"] }, "w", "ausstehend", esc));
    else if (brief.pendingReboot === false) row("Neustart", sign({ o: ["st-text st-ok", "✓"] }, "o", "nicht nötig", esc));
    if (brief.credentials && brief.credentials.count) row("Zugangsdaten", `${esc(brief.credentials.count)} vorhanden`);
    let body = `<dl class="kv-list">${rows.join("")}</dl>`;

    if (brief.alerts) {
      const al = brief.alerts;
      body += `<h3 class="kv-heading">Offene Alarme (${esc(al.total)})</h3>`;
      if (!al.items.length) body += '<p class="muted">Keine offenen Alarme.</p>';
      else {
        body += `<ul class="device-card-list">${al.items.map((i) => `<li>${sign(SEVERITY_SIGNS, i.severity, i.severityWord, esc)} ${esc(i.title)}`
          + `<span class="muted">${i.since ? ` · seit ${esc(fmt.dateTime(i.since))}` : ""}${i.state ? ` · ${esc(i.state)}` : ""}</span></li>`).join("")}</ul>`;
        if (al.total > al.items.length) body += `<p class="muted">+ ${esc(al.total - al.items.length)} weitere in der Geräteakte</p>`;
      }
    }
    if (brief.activity) {
      body += '<h3 class="kv-heading">Letzte Aktivitäten</h3>';
      body += brief.activity.length
        ? `<ul class="device-card-list">${brief.activity.map((i) => `<li>${esc(i.title)} <span class="muted">· ${esc(fmt.dateTime(i.at))}</span></li>`).join("")}</ul>`
        : '<p class="muted">Keine Aktivitäten.</p>';
    }
    return wrap(`${head(esc)}${body}${actionsHtml(brief, opts, esc)}`);
  }

  // opts: { ticket: { id, number, deviceKey, deviceName, customerCentralId }, result, base, escape, fmt }
  //   result null → lädt; { available: true, empty, brief } | { available: false, degraded, word, reason }
  function cardHtml(opts) {
    const esc = opts.escape || defaultEscape;
    const fmt = opts.fmt || { dateTime: (v) => String(v) };
    const ticket = opts.ticket || {};
    const r = opts.result;
    const name = `<p class="m-0"><strong>${esc(ticket.deviceName || "")}</strong></p>`;
    if (!r) {
      return wrap(`${head(esc)}<div class="loading-state" role="status"><span class="sr-only">Lädt Gerätedaten …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>${name}`);
    }
    if (r.available && !r.empty && r.brief) return okHtml(r.brief, opts, esc, fmt);
    if (r.available && r.empty) {
      return wrap(`${head(esc)}${name}<p class="muted">Für dieses Gerät sind dir keine Angaben freigegeben.</p>`);
    }
    if (r.degraded) {
      const url = deviceUrl(opts.base, { customer: ticket.customerCentralId, device: ticket.deviceKey });
      return wrap(`${head(esc)}${name}<p class="callout callout-warn" role="status"><span aria-hidden="true">!</span> ${esc(r.word || "Gerätedaten gerade nicht verfügbar")}</p>`
        + (url ? `<div class="toolbar no-print device-card-actions"><a class="btn btn-ghost btn-sm" href="${esc(url)}">Zur Geräteakte</a></div>` : ""));
    }
    if (r.reason === "keine-central-id") {
      return wrap(`${head(esc)}${name}<p class="muted">Der Kunde ist nicht an den Kundenstamm angebunden — Gerätedaten gibt es erst mit zentraler Kundenkennung.</p>`);
    }
    return wrap(`${head(esc)}${name}`);
  }

  // --- Auswahl „Gerät zuordnen / wechseln“ ------------------------------------------------------------
  // Die Optionen eines <select data-search> (shared/select-search.js) aus der Geräteliste des Kunden
  // (GET /api/customers/:id/devices). value = Index in der Liste; das Gerät des Tickets ist vorgewählt.
  function pickerOptionsHtml(devices, currentKey, escape) {
    const esc = escape || defaultEscape;
    const list = Array.isArray(devices) ? devices : [];
    return '<option value="">— Gerät wählen —</option>' + list.map((d, i) => {
      const key = d.key || `g${d.deviceId}`;
      const current = currentKey && key === currentKey;
      const label = [d.name, d.type, d.location].filter(Boolean).join(" · ");
      return `<option value="${i}"${current ? " selected" : ""}>${esc(label)}${current ? " (zugeordnet)" : ""}</option>`;
    }).join("");
  }

  // Gewählter Index → Verweis für PUT /api/tickets/:id/device (genau die fünf Felder) und ob das ein
  // anderes Gerät als das aktuelle ist.
  function pickerState(devices, value, currentKey) {
    const list = Array.isArray(devices) ? devices : [];
    if (typeof value !== "string" || !/^(0|[1-9]\d{0,5})$/.test(value) || Number(value) >= list.length) return { ref: null, changed: false };
    const d = list[Number(value)];
    const key = d.key || `g${d.deviceId}`;
    return {
      ref: { deviceId: String(d.deviceId), customerCentralId: d.customerCentralId, name: d.name, key, source: d.source },
      changed: key !== currentKey,
    };
  }

  const api = { cardHtml, handoffUrl, deviceUrl, pickerOptionsHtml, pickerState, ACTIONS };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.ticketDeviceCard = api;
})(typeof window !== "undefined" ? window : globalThis);
