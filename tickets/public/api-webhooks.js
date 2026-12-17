// Verwaltungsseite „API & Webhooks“ (#/api, Welle 4). Server: lib/api-admin.js, lib/public-api.js,
// lib/webhooks.js. Wird VOR app.js geladen; Helfer aus app.js (api, view, field, openDialog,
// wireDialogForm, escapeHtml, rowMenuButtonHtml, wireMaskedFields, fmtDate, flash, render,
// PLUS_ICON, EYE_ICON, COPY_ICON, setPageHeader) werden erst beim Aufruf gebraucht.
// Schlüssel und Webhook-Geheimnis kommen genau einmal vom Server (beim Anlegen bzw. Erneuern) und
// werden maskiert mit Auge und Kopieren-Knopf gezeigt.

/* eslint-disable no-unused-vars */

let apiPageData = null;

const API_KEY_STATE = {
  aktiv: '<span class="status-ok">✓ aktiv</span>',
  abgelaufen: '<span class="status-warn">! abgelaufen</span>',
  widerrufen: '<span class="status-unknown">– widerrufen</span>',
};
const API_DELIVERY_STATE = {
  ok: '<span class="status-ok">✓ zugestellt</span>',
  pending: '<span class="status-warn">… ausstehend</span>',
  failed: '<span class="status-fail">✕ gescheitert</span>',
};

function apiScopeLabel(key) {
  const s = apiPageData && apiPageData.scopes.find((x) => x.key === key);
  return s ? s.label : key;
}
function apiEventLabel(key) {
  const e = apiPageData && apiPageData.events.find((x) => x.key === key);
  return e ? e.label : key;
}
function apiDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE") : "";
}

// Hinweis zu einem HTTP-Status des Ziels (Testzustellung, Zustell-Log): sagt, woran es liegt.
const API_STATUS_HINTS = {
  400: "Das Ziel lehnt die Anfrage ab.",
  401: "Das Ziel verlangt eine Anmeldung.",
  403: "Das Ziel verweigert den Zugriff.",
  404: "Die Adresse gibt es beim Ziel nicht.",
  405: "Das Ziel lehnt POST ab.",
  410: "Die Adresse gibt es beim Ziel nicht mehr.",
  413: "Das Ziel lehnt die Größe der Nachricht ab.",
  429: "Das Ziel ist überlastet (zu viele Anfragen).",
};
function apiStatusHint(status) {
  return API_STATUS_HINTS[status] || (status >= 500 ? "Beim Ziel ist ein Fehler aufgetreten." : "");
}
// Ergebnisspalte im Zustell-Log: „HTTP 405“ nur einmal (der Server nennt den Status auch im Fehlertext).
function apiDeliveryResultHtml(d) {
  const http = d.lastStatus ? `HTTP ${d.lastStatus}` : "";
  const err = d.lastError && d.lastError !== http ? d.lastError : "";
  const hint = d.state === "failed" ? apiStatusHint(d.lastStatus) : "";
  return `${http ? escapeHtml(http) : ""}${err ? `<br><span class="muted text-xs">${escapeHtml(err)}</span>` : ""}${hint ? `<br><span class="muted text-xs">${escapeHtml(hint)}</span>` : ""}`;
}

// Widerrufene Schlüssel sind vorgabemäßig ausgeblendet (sie bleiben zur Nachvollziehbarkeit, bis man sie löscht).
let apiHideRevoked = true;

function apiKeysHtml(d) {
  const revokedCount = d.keys.filter((k) => k.state === "widerrufen").length;
  const shown = apiHideRevoked ? d.keys.filter((k) => k.state !== "widerrufen") : d.keys;
  const rows = shown.map((k) => `<tr data-row-menu="">
      <td><button type="button" class="row-link apik-audit" data-id="${k.id}">${escapeHtml(k.name)}</button>${k.demo ? ' <span class="badge">Demo</span>' : ""}
        <br><span class="muted text-xs mono">${escapeHtml(k.keyHint)}</span></td>
      <td>${API_KEY_STATE[k.state] || escapeHtml(k.state)}</td>
      <td>${escapeHtml(k.ownerName)}</td>
      <td><div class="chips">${k.scopes.map((s) => `<span class="badge">${escapeHtml(apiScopeLabel(s))}</span>`).join("")}</div></td>
      <td>${k.expiresAt ? escapeHtml(apiDay(k.expiresAt)) : '<span class="muted">unbegrenzt</span>'}${k.ipAllowlist.length ? `<br><span class="muted text-xs">nur ${k.ipAllowlist.length} IP-Freigabe${k.ipAllowlist.length === 1 ? "" : "n"}</span>` : ""}</td>
      <td>${k.lastUsedAt ? escapeHtml(fmtDate(k.lastUsedAt)) : '<span class="muted">noch nie</span>'}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${k.name}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm apik-audit" data-id="${k.id}">Aufrufe ansehen</button>
        ${k.state === "widerrufen" ? `<button type="button" class="btn btn-danger btn-sm apik-delete" data-id="${k.id}" data-name="${escapeHtml(k.name)}">Löschen</button>` : `<button type="button" class="btn btn-danger btn-sm apik-revoke" data-id="${k.id}" data-name="${escapeHtml(k.name)}">Widerrufen</button>`}
      </div></td>
    </tr>`).join("");
  return `<section class="card admin-sec" data-sec="api-keys">
    <div class="card-head"><h2>API-Schlüssel</h2><span class="muted">${shown.length}${shown.length !== d.keys.length ? ` von ${d.keys.length}` : ""}</span></div>
    <p class="muted">Ein Schlüssel handelt immer im Namen dessen, der ihn anlegt: Er darf nur, was die gewählten Bereiche erlauben <em>und</em> was diese Person laut ihrer Rolle darf. Wird die Person deaktiviert, gilt der Schlüssel nicht mehr.</p>
    ${d.keys.length === 0
      ? `<div class="empty-state"><h3>Noch kein API-Schlüssel</h3><p>Lege einen Schlüssel für n8n, eigene Skripte oder andere Werkzeuge an.</p><button type="button" class="btn btn-secondary apik-new">${PLUS_ICON} API-Schlüssel anlegen</button></div>`
      : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">API-Schlüssel</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Zustand</th><th scope="col">Besitzer</th><th scope="col">Bereiche</th><th scope="col">Gültig bis</th><th scope="col">Zuletzt benutzt</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7" class="muted">Alle Schlüssel sind widerrufen und ausgeblendet.</td></tr>'}</tbody></table></div>
      <div class="toolbar mt-3"><button type="button" class="btn btn-ghost btn-sm apik-new">${PLUS_ICON} API-Schlüssel anlegen</button>${revokedCount ? `<span class="spacer"></span><label class="check"><input type="checkbox" id="apik-hide-revoked"${apiHideRevoked ? " checked" : ""}> Widerrufene ausblenden (${revokedCount})</label>` : ""}</div>`}
    <p class="field-error form-error" hidden></p>
  </section>`;
}

function apiHookStateHtml(w) {
  if (w.active) return '<span class="status-ok">✓ aktiv</span>';
  if (w.disabledReason) return `<span class="status-fail">✕ abgeschaltet</span><br><span class="muted text-xs">${escapeHtml(w.disabledReason)}</span>`;
  return '<span class="status-unknown">– aus</span>';
}
function apiLastDeliveryHtml(w) {
  const l = w.lastDelivery;
  if (!l) return '<span class="muted">noch keine</span>';
  return `${API_DELIVERY_STATE[l.state] || escapeHtml(l.state)}<br><span class="muted text-xs">${escapeHtml(fmtDate(l.at))}${l.error ? ` · ${escapeHtml(l.error)}` : ""}</span>`;
}

// Ziel-URL: alle sehen nur Host und maskierten Pfad; der Besitzer kann die volle Adresse aufdecken.
function apiHookUrlHtml(w) {
  const masked = `<span class="mono" id="apiw-url-${w.id}">${escapeHtml(w.urlMasked || w.host)}</span>`;
  if (!w.isOwner || !w.url) return masked;
  return `${masked} <button type="button" class="btn-icon apiw-url-reveal" data-id="${w.id}" aria-pressed="false" title="Ziel-URL anzeigen" aria-label="Ziel-URL von ${escapeHtml(w.name)} anzeigen">${EYE_ICON}</button>`;
}

function apiHookActionsHtml(w) {
  const dataAttrs = `data-id="${w.id}" data-name="${escapeHtml(w.name)}" data-owner="${escapeHtml(w.ownerName)}" data-own="${w.isOwner ? "1" : ""}"`;
  return [
    w.isOwner ? `<button type="button" class="btn btn-ghost btn-sm apiw-edit" data-id="${w.id}">Bearbeiten</button>` : "",
    w.isOwner ? `<button type="button" class="btn btn-ghost btn-sm apiw-test" data-id="${w.id}">Test senden</button>` : "",
    `<button type="button" class="btn btn-ghost btn-sm apiw-log" data-id="${w.id}">Zustell-Log</button>`,
    w.isOwner ? `<button type="button" class="btn btn-ghost btn-sm apiw-rotate" ${dataAttrs}>Geheimnis erneuern</button>` : "",
    w.active ? `<button type="button" class="btn btn-ghost btn-sm apiw-off" ${dataAttrs}>Deaktivieren</button>` : "",
    `<button type="button" class="btn btn-danger btn-sm apiw-del" ${dataAttrs}>Löschen</button>`,
  ].join("");
}

function apiHookLogHtml(list) {
  if (!list || !list.length) return "";
  const rows = list.map((e) => `<tr>
      <td>${escapeHtml(fmtDate(e.at))}</td>
      <td>${escapeHtml(e.webhookName)}</td>
      <td>${escapeHtml(e.actionWord)}</td>
      <td>${escapeHtml(e.actorName)}${e.foreign ? ` <span class="muted text-xs">(Besitzer: ${escapeHtml(e.owner)})</span>` : ""}</td>
    </tr>`).join("");
  return `<h3 class="mt-3">Verlauf</h3>
    <div class="table-wrap"><table class="data-table"><caption class="sr-only">Verlauf der Webhook-Verwaltung</caption>
      <thead><tr><th scope="col">Zeit</th><th scope="col">Webhook</th><th scope="col">Aktion</th><th scope="col">Durch</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

function apiHooksHtml(d) {
  const rows = d.webhooks.map((w) => `<tr data-row-menu="">
      <td><button type="button" class="row-link ${w.isOwner ? "apiw-edit" : "apiw-log"}" data-id="${w.id}">${escapeHtml(w.name)}</button>${w.demo ? ' <span class="badge">Demo</span>' : ""}
        <br><span class="muted text-xs">${apiHookUrlHtml(w)}</span>
        <br><span class="muted text-xs">Besitzer: ${w.isOwner ? "du" : escapeHtml(w.ownerName)}</span></td>
      <td>${apiHookStateHtml(w)}</td>
      <td>${w.events.map((e) => `<span class="badge">${escapeHtml(e)}</span>`).join(" ")}${w.includeInternal ? '<br><span class="muted text-xs">mit internen Kommentaren</span>' : ""}</td>
      <td>${apiLastDeliveryHtml(w)}</td>
      <td>${w.pending ? `${w.pending} ausstehend` : "—"}${w.failedLastWeek ? `<br><span class="muted text-xs">${w.failedLastWeek} gescheitert (7 Tage)</span>` : ""}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${w.name}`)}<div data-row-actions hidden>
        ${apiHookActionsHtml(w)}
      </div></td>
    </tr>`).join("");
  const notReady = d.webhooksReady === false
    ? '<p class="callout callout-warn">! Webhooks sind noch nicht eingerichtet: auf dem Server fehlt der Webhook-Schlüssel. Ohne ihn lässt sich kein Webhook anlegen und nichts zustellen. Die Administration richtet ihn ein; Die Schritte stehen im Handbuch unter „Einstellungen“.</p>'
    : "";
  const newBtn = (cls) => (d.webhooksReady === false ? "" : `<button type="button" class="${cls} apiw-new">${PLUS_ICON} Webhook anlegen</button>`);
  return `<section class="card admin-sec" data-sec="api-hooks">
    <div class="card-head"><h2>Webhooks</h2><span class="muted">${d.webhooks.length}</span></div>
    ${notReady}
    <p class="muted">Der Service Desk meldet Ereignisse per HTTPS an eine Adresse deiner Wahl, signiert mit HMAC-SHA256. Gesendet wird nur, was die Person, die den Webhook angelegt hat, selbst sehen darf. Nach drei endgültig gescheiterten Zustellungen in Folge schaltet sich ein Webhook ab und du bekommst eine Meldung in der Glocke. Ändern und das Geheimnis erneuern kann nur der Besitzer; fremde Webhooks kannst du deaktivieren oder löschen (der Besitzer bekommt eine Meldung).</p>
    ${d.webhooks.length === 0
      ? `<div class="empty-state"><h3>Noch kein Webhook</h3><p>Ein Webhook schickt zum Beispiel jedes neue Ticket an n8n oder Teams.</p>${newBtn("btn btn-secondary")}</div>`
      : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Webhooks</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Zustand</th><th scope="col">Ereignisse</th><th scope="col">Letzte Zustellung</th><th scope="col">Warteschlange</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      ${newBtn("btn btn-ghost btn-sm") ? `<div class="toolbar mt-3">${newBtn("btn btn-ghost btn-sm")}</div>` : ""}`}
    ${apiHookLogHtml(d.webhookLog)}
    <p class="field-error form-error" hidden></p>
  </section>`;
}

function apiCopyFieldHtml(id, label, value) {
  return field(`<label for="${id}">${label}</label>`, `<div class="input-with-actions">
      <input id="${id}" class="mono" readonly value="${escapeHtml(value)}">
      <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="${label} kopieren">${COPY_ICON}</button>
    </div>`);
}

function apiStartHtml(d) {
  return `<section class="card admin-sec" data-sec="api-start">
    <div class="card-head"><h2>Schnittstelle</h2></div>
    <div class="form-grid">
      ${apiCopyFieldHtml("api-url", "Adresse der API", d.apiUrl)}
      ${apiCopyFieldHtml("api-openapi", "OpenAPI-Beschreibung (für n8n, Postman …)", d.openapiUrl)}
    </div>
    <p class="hint">Aufruf mit <span class="mono">Authorization: Bearer &lt;Schlüssel&gt;</span>. Beispiele mit curl, Fehlercodes, Rate-Limit und Signaturprüfung stehen im Handbuch unter „API und Webhooks“. Die Schnittstelle ist für Server gedacht, nicht für den Aufruf aus dem Browser.</p>
  </section>`;
}

function apiAuditRowsHtml(list, withKey) {
  return list.map((a) => `<tr>
      <td>${escapeHtml(fmtDate(a.at))}</td>
      ${withKey ? `<td>${a.keyName ? escapeHtml(a.keyName) : '<span class="muted">ohne gültigen Schlüssel</span>'}</td>` : ""}
      <td class="mono">${escapeHtml(a.method)} ${escapeHtml(a.route)}</td>
      <td>${a.status < 400 ? `<span class="status-ok">✓ ${a.status}</span>` : `<span class="status-fail">✕ ${a.status}</span>${a.errorCode ? ` <span class="muted text-xs mono">${escapeHtml(a.errorCode)}</span>` : ""}`}</td>
      <td class="mono">${escapeHtml(a.ip || "—")}</td>
      <td>${a.durationMs != null ? `${a.durationMs} ms` : "—"}</td>
    </tr>`).join("");
}

function apiAuditHtml(d) {
  return `<section class="card admin-sec" data-sec="api-audit">
    <div class="card-head"><h2>Letzte API-Aufrufe</h2><span class="muted">${d.audit.length}</span></div>
    <p class="muted text-xs">Protokolliert werden Zeit, Schlüssel, Endpunkt, Ergebnis, IP-Adresse und Dauer — keine Inhalte. Aufbewahrung 90 Tage.</p>
    ${d.audit.length === 0 ? '<p class="muted">Noch kein Aufruf.</p>' : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Letzte API-Aufrufe</caption>
      <thead><tr><th scope="col">Zeit</th><th scope="col">Schlüssel</th><th scope="col">Endpunkt</th><th scope="col">Ergebnis</th><th scope="col">IP</th><th scope="col">Dauer</th></tr></thead>
      <tbody>${apiAuditRowsHtml(d.audit, true)}</tbody></table></div>`}
  </section>`;
}

async function renderApiPage() {
  let data;
  try {
    data = await api("/api/settings/api-keys");
  } catch (err) {
    view.innerHTML = `<p class="field-error">API & Webhooks konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  apiPageData = data;
  view.innerHTML = `<div class="stack">${apiKeysHtml(data)}${apiHooksHtml(data)}${apiStartHtml(data)}${apiAuditHtml(data)}</div>`;
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
  wireMaskedFields(view);
  wireApiPage(data);
}

function wireApiPage(d) {
  const keySec = view.querySelector('[data-sec="api-keys"]');
  const hookSec = view.querySelector('[data-sec="api-hooks"]');
  document.getElementById("hdr-new-api-key")?.addEventListener("click", () => openApiKeyDialog());
  view.querySelectorAll(".apik-new").forEach((b) => b.addEventListener("click", () => openApiKeyDialog()));
  view.querySelectorAll(".apik-audit").forEach((b) => b.addEventListener("click", () => openApiKeyAudit(Number(b.dataset.id))));
  view.querySelectorAll(".apik-revoke").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Den Schlüssel „${b.dataset.name}“ widerrufen? Jeder Aufruf damit wird sofort abgelehnt. Das lässt sich nicht rückgängig machen.`, { title: "Schlüssel widerrufen", confirmLabel: "Widerrufen" });
    if (!ok) return;
    try {
      await api(`/api/settings/api-keys/${b.dataset.id}/revoke`, { method: "POST" });
      flash("Schlüssel widerrufen.");
      render();
    } catch (err) {
      stackDialog.fieldError(keySec, err.message);
    }
  }));
  document.getElementById("apik-hide-revoked")?.addEventListener("change", (e) => { apiHideRevoked = e.target.checked; renderApiPage(); });
  view.querySelectorAll(".apik-delete").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Den widerrufenen Schlüssel „${b.dataset.name}“ aus der Liste löschen? Seine Aufrufe bleiben im Protokoll, ohne Zuordnung.`, { title: "Schlüssel löschen", confirmLabel: "Löschen", danger: true });
    if (!ok) return;
    try {
      await api(`/api/settings/api-keys/${b.dataset.id}`, { method: "DELETE" });
      flash("Schlüssel gelöscht.");
      render();
    } catch (err) {
      stackDialog.fieldError(keySec, err.message);
    }
  }));
  view.querySelectorAll(".apiw-new").forEach((b) => b.addEventListener("click", () => openWebhookDialog(null)));
  view.querySelectorAll(".apiw-edit").forEach((b) => b.addEventListener("click", () => {
    const w = d.webhooks.find((x) => String(x.id) === b.dataset.id);
    if (w && w.isOwner) openWebhookDialog(w);
  }));
  view.querySelectorAll(".apiw-log").forEach((b) => b.addEventListener("click", () => openWebhookLog(Number(b.dataset.id))));
  view.querySelectorAll(".apiw-test").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      const r = await api(`/api/settings/webhooks/${b.dataset.id}/test`, { method: "POST" });
      const dl = r.delivery;
      if (dl.state === "ok") flash(`Test zugestellt (HTTP ${dl.status}).`);
      else window.stackDialog.warn(`Test nicht zugestellt: ${dl.error || `HTTP ${dl.status}`}${apiStatusHint(dl.status) ? `. ${apiStatusHint(dl.status)}` : ""}`);
      render();
    } catch (err) {
      b.disabled = false;
      stackDialog.fieldError(hookSec, err.message);
    }
  }));
  view.querySelectorAll(".apiw-rotate").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Für „${b.dataset.name}“ ein neues Signatur-Geheimnis erzeugen? Das alte gilt sofort nicht mehr; der Empfänger muss das neue eintragen, sonst lehnt er die Zustellungen ab.`, { title: "Geheimnis erneuern", confirmLabel: "Neues Geheimnis erzeugen" });
    if (!ok) return;
    try {
      const r = await api(`/api/settings/webhooks/${b.dataset.id}/rotate`, { method: "POST" });
      showApiSecret({ title: `Signatur-Geheimnis für ${b.dataset.name}`, label: "Signatur-Geheimnis", value: r.secret, note: "Trage es beim Empfänger ein, um die Kopfzeile X-Webhook-Signature zu prüfen." });
    } catch (err) {
      stackDialog.fieldError(hookSec, err.message);
    }
  }));
  view.querySelectorAll(".apiw-url-reveal").forEach((b) => b.addEventListener("click", () => {
    const w = d.webhooks.find((x) => String(x.id) === b.dataset.id);
    const span = document.getElementById(`apiw-url-${b.dataset.id}`);
    if (!w || !span || !w.url) return;
    const show = b.getAttribute("aria-pressed") !== "true";
    span.textContent = show ? w.url : w.urlMasked || w.host;
    b.setAttribute("aria-pressed", show ? "true" : "false");
    b.title = show ? "Ziel-URL verbergen" : "Ziel-URL anzeigen";
  }));
  const foreignNote = (b) => (b.dataset.own ? "" : ` Er gehört ${b.dataset.owner}; diese Person bekommt eine Meldung, und die Aktion steht im Verlauf.`);
  view.querySelectorAll(".apiw-off").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Den Webhook „${b.dataset.name}“ deaktivieren? Er stellt dann nichts mehr zu; ausstehende Zustellungen verfallen. Wieder einschalten kann nur der Besitzer.${foreignNote(b)}`, { title: "Webhook deaktivieren", confirmLabel: "Deaktivieren" });
    if (!ok) return;
    try {
      await api(`/api/settings/webhooks/${b.dataset.id}/deactivate`, { method: "POST" });
      flash("Webhook deaktiviert.");
      render();
    } catch (err) {
      stackDialog.fieldError(hookSec, err.message);
    }
  }));
  view.querySelectorAll(".apiw-del").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Den Webhook „${b.dataset.name}“ samt Zustell-Log löschen?${foreignNote(b)}`, { title: "Webhook löschen", confirmLabel: "Löschen" });
    if (!ok) return;
    try {
      await api(`/api/settings/webhooks/${b.dataset.id}`, { method: "DELETE" });
      flash("Webhook gelöscht.");
      render();
    } catch (err) {
      stackDialog.fieldError(hookSec, err.message);
    }
  }));
}

// Klartext genau einmal: maskiert, mit Auge und Kopieren-Knopf.
function showApiSecret({ title, label, value, note }) {
  const overlay = openDialog(`
    <h2>${escapeHtml(title)}</h2>
    <div class="stack">
      <p class="callout callout-warn">! Wird nur jetzt angezeigt. ${escapeHtml(note)} Später lässt es sich nur durch ein neues ersetzen.</p>
      ${field(`<label for="api-secret">${escapeHtml(label)}</label>`, `<div class="input-with-actions">
        <input id="api-secret" type="password" class="mono" readonly value="${escapeHtml(value)}" autocomplete="off">
        <button type="button" class="btn-icon reveal-btn" data-target="api-secret" title="Anzeigen" aria-label="${escapeHtml(label)} anzeigen">${EYE_ICON}</button>
        <button type="button" class="btn-icon copy-btn" data-target="api-secret" title="Kopieren" aria-label="${escapeHtml(label)} kopieren">${COPY_ICON}</button>
      </div>`)}
      <div class="actions"><span class="spacer"></span><button type="button" class="btn btn-primary" id="api-secret-done">Fertig, ist kopiert</button></div>
    </div>`);
  wireMaskedFields(overlay);
  overlay.querySelector("#api-secret-done").addEventListener("click", () => {
    overlay.remove();
    render();
  });
}

function openApiKeyDialog() {
  const scopes = (apiPageData && apiPageData.scopes) || [];
  const overlay = openDialog(`
    <h2>API-Schlüssel anlegen</h2>
    <form id="apik-form" class="stack form-grid" novalidate autocomplete="off">
      ${field('<label for="apik-name">Name <span aria-hidden="true">*</span></label>', '<input id="apik-name" required maxlength="80" placeholder="n8n Ticket-Import">', '<span class="hint">Wofür der Schlüssel ist — erscheint im Aufrufprotokoll.</span>')}
      ${field('<label for="apik-exp">Gültig bis</label>', '<input id="apik-exp" type="date">', '<span class="hint">Leer = unbegrenzt (höchstens drei Jahre sind möglich). Empfohlen: ein Datum setzen.</span>')}
      <fieldset class="field-group is-full"><legend>Bereiche <span aria-hidden="true">*</span></legend>
        <div class="field-row">${scopes.map((s) => `<label class="check"><input type="checkbox" name="apik-scope" value="${escapeHtml(s.key)}"> <span>${escapeHtml(s.label)}<br><span class="hint">${escapeHtml(s.hint)}</span></span></label>`).join("")}</div>
      </fieldset>
      ${field('<label for="apik-ips">IP-Freigaben</label>', '<textarea id="apik-ips" rows="3" class="mono" placeholder="203.0.113.7&#10;198.51.100.0/24"></textarea>', '<span class="hint">Optional. Eine Adresse oder ein Netz je Zeile (IPv4/IPv6, CIDR). Leer = von überall.</span>')}
      <p class="callout is-full">Der Schlüssel handelt in deinem Namen und kann nie mehr, als du laut deiner Rolle darfst.</p>
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Schlüssel anlegen</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  wireDialogForm(overlay, "#apik-form", async () => {
    const body = {
      name: $("apik-name").value,
      expiresAt: $("apik-exp").value || null,
      scopes: [...overlay.querySelectorAll('input[name="apik-scope"]:checked')].map((i) => i.value),
      ipAllowlist: $("apik-ips").value,
    };
    if (!body.name.trim()) throw new Error("Name: erforderlich.");
    if (!body.scopes.length) throw new Error("Bereiche: mindestens einen Bereich wählen.");
    const r = await api("/api/settings/api-keys", { method: "POST", body });
    overlay.remove();
    showApiSecret({ title: `API-Schlüssel „${body.name.trim()}“`, label: "API-Schlüssel", value: r.apiKey, note: "Kopiere ihn in dein Werkzeug (Kopfzeile Authorization: Bearer …)." });
  });
}

async function openApiKeyAudit(id) {
  let data;
  try {
    data = await api(`/api/settings/api-keys/${id}/audit`);
  } catch (err) {
    window.stackDialog.error(err.message);
    return;
  }
  const k = data.key;
  const overlay = openDialog(`
    <h2>Aufrufe: ${escapeHtml(k.name)}</h2>
    <div class="stack">
      <p class="muted">${API_KEY_STATE[k.state] || escapeHtml(k.state)} · Besitzer ${escapeHtml(k.ownerName)} · angelegt ${escapeHtml(fmtDate(k.createdAt))}${k.revokedAt ? ` · widerrufen ${escapeHtml(fmtDate(k.revokedAt))}` : ""}${k.ipAllowlist.length ? ` · IP-Freigaben: <span class="mono">${escapeHtml(k.ipAllowlist.join(", "))}</span>` : ""}</p>
      ${data.audit.length === 0 ? '<p class="muted">Mit diesem Schlüssel wurde noch nichts aufgerufen.</p>' : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Aufrufe mit diesem Schlüssel</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Endpunkt</th><th scope="col">Ergebnis</th><th scope="col">IP</th><th scope="col">Dauer</th></tr></thead>
        <tbody>${apiAuditRowsHtml(data.audit, false)}</tbody></table></div>`}
      <div class="actions"><span class="spacer"></span><button type="button" class="btn btn-primary" id="apik-audit-close">Schließen</button></div>
    </div>`);
  overlay.querySelector("#apik-audit-close").addEventListener("click", () => overlay.remove());
}

// Ereignisse nach App gruppiert (Katalog des Ereignis-Rückgrats). Bisherige Namen ohne eigenen
// Katalogtyp tragen den Zusatz „bisheriger Name" — sie bleiben gültig.
function webhookEventGroupsHtml(selected) {
  const groups = (apiPageData && apiPageData.eventGroups) || [{ app: "tickets", label: "Service Desk", events: (apiPageData && apiPageData.events) || [] }];
  const check = (e) => `<label class="check"><input type="checkbox" name="apiw-event" value="${escapeHtml(e.key)}" ${selected.includes(e.key) ? "checked" : ""}> <span>${escapeHtml(e.label)}${e.alias ? ' <span class="muted">(bisheriger Name)</span>' : ""}<br><span class="hint mono">${escapeHtml(e.key)}</span></span></label>`;
  return groups.map((g) => `<p class="chip-group-label" id="apiw-group-${escapeHtml(g.app)}">${escapeHtml(g.label)}</p>
        <div class="field-row" role="group" aria-labelledby="apiw-group-${escapeHtml(g.app)}">${g.events.map(check).join("")}</div>`).join("");
}

function openWebhookDialog(existing) {
  const w = existing || { name: "", url: "https://", events: ["ticket.created"], includeInternal: false, active: true };
  const overlay = openDialog(`
    <h2>${existing ? "Webhook bearbeiten" : "Webhook anlegen"}</h2>
    <form id="apiw-form" class="stack form-grid" novalidate autocomplete="off">
      ${field('<label for="apiw-name">Name <span aria-hidden="true">*</span></label>', `<input id="apiw-name" required maxlength="80" value="${escapeHtml(w.name)}" placeholder="n8n neue Tickets">`)}
      ${field('<label for="apiw-url">Ziel-URL <span aria-hidden="true">*</span></label>', `<input id="apiw-url" type="url" required maxlength="500" class="mono" value="${escapeHtml(w.url)}" placeholder="https://hooks.example.com/service-desk">`, '<span class="hint">Nur https. Interne Adressen (Docker-Netz, private Netze, localhost) sind gesperrt.</span>')}
      <fieldset class="field-group is-full"><legend>Ereignisse <span aria-hidden="true">*</span></legend>
        ${webhookEventGroupsHtml(w.events)}
      </fieldset>
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="apiw-internal" ${w.includeInternal ? "checked" : ""}> Interne Notizen mitsenden (sonst nur öffentliche Kommentare)</label>
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="apiw-active" ${w.active ? "checked" : ""}> Aktiv${existing && existing.disabledReason ? " (Einschalten setzt die Fehlerserie zurück)" : ""}</label>
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Webhook anlegen"}</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  wireDialogForm(overlay, "#apiw-form", async () => {
    const body = {
      name: $("apiw-name").value,
      url: $("apiw-url").value.trim(),
      events: [...overlay.querySelectorAll('input[name="apiw-event"]:checked')].map((i) => i.value),
      includeInternal: $("apiw-internal").checked,
      active: $("apiw-active").checked,
    };
    if (!body.name.trim()) throw new Error("Name: erforderlich.");
    if (!/^https:\/\/\S+/.test(body.url)) throw new Error("Ziel-URL: nur https:// ist erlaubt.");
    if (!body.events.length) throw new Error("Ereignisse: mindestens eines wählen.");
    if (existing) {
      await api(`/api/settings/webhooks/${existing.id}`, { method: "PUT", body });
      overlay.remove();
      flash("Webhook gespeichert.");
      render();
    } else {
      const r = await api("/api/settings/webhooks", { method: "POST", body });
      overlay.remove();
      showApiSecret({ title: `Signatur-Geheimnis für ${body.name.trim()}`, label: "Signatur-Geheimnis", value: r.secret, note: "Trage es beim Empfänger ein, um die Kopfzeile X-Webhook-Signature zu prüfen." });
    }
  });
}

async function openWebhookLog(id) {
  let data;
  try {
    data = await api(`/api/settings/webhooks/${id}/deliveries`);
  } catch (err) {
    window.stackDialog.error(err.message);
    return;
  }
  const rows = data.deliveries.map((d) => `<tr>
      <td>${escapeHtml(fmtDate(d.createdAt))}</td>
      <td class="mono">${escapeHtml(d.event)}${d.test ? ' <span class="badge">Test</span>' : ""}${d.ticketId ? `<br><a href="#/tickets/${d.ticketId}">Ticket öffnen</a>` : ""}</td>
      <td>${API_DELIVERY_STATE[d.state] || escapeHtml(d.state)}${d.nextAttemptAt ? `<br><span class="muted text-xs">nächster Versuch ${escapeHtml(fmtDate(d.nextAttemptAt))}</span>` : ""}</td>
      <td>${d.attempts}</td>
      <td>${apiDeliveryResultHtml(d)}</td>
      <td>${d.state === "failed" && !d.test ? `<button type="button" class="btn btn-ghost btn-sm apiw-retry" data-id="${d.id}">Erneut senden</button>` : ""}</td>
    </tr>`).join("");
  const overlay = openDialog(`
    <h2>Zustell-Log: ${escapeHtml(data.webhook.name)}</h2>
    <div class="stack">
      <p class="muted text-xs">Die letzten 50 Zustellungen. Wiederholung nach 1 min, 5 min, 30 min, 2 h, 6 h und 12 h; danach gilt eine Zustellung als gescheitert. Aufbewahrung 30 Tage.</p>
      ${data.deliveries.length === 0 ? '<p class="muted">Noch keine Zustellung.</p>' : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Zustellungen</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Ereignis</th><th scope="col">Zustand</th><th scope="col">Versuche</th><th scope="col">Antwort</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>`}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><span class="spacer"></span><button type="button" class="btn btn-primary" id="apiw-log-close">Schließen</button></div>
    </div>`);
  overlay.querySelector("#apiw-log-close").addEventListener("click", () => overlay.remove());
  overlay.querySelectorAll(".apiw-retry").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await api(`/api/settings/webhooks/deliveries/${b.dataset.id}/retry`, { method: "POST" });
      overlay.remove();
      flash("Zustellung wird erneut versucht.");
      openWebhookLog(id);
    } catch (err) {
      b.disabled = false;
      stackDialog.fieldError(overlay, err.message);
    }
  }));
}
