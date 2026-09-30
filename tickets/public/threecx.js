// 3CX-Anbindung, Oberfläche: die Verwaltungsseite „Telefonie (3CX)“ (#/telefonie), die Karte
// „Telefonate“ in der Ticketakte samt „Als Tätigkeit buchen“ und tel:-Links (Click-to-Call: der
// 3CX-Client übernimmt tel:). Wird VOR app.js geladen; Helfer aus app.js (api, view, field,
// openDialog, wireDialogForm, escapeHtml, customerOptionsHtml, loadCustomers, rowMenuButtonHtml,
// wireMaskedFields, fmtDate, flash, render, PLUS_ICON, EYE_ICON, COPY_ICON, showFormError) werden
// erst beim Aufruf gebraucht. Server: lib/threecx-routes.js. Ein API-Schlüssel kommt genau einmal
// vom Server (beim Anlegen oder Erneuern) und steht danach nur noch als Hash dort.

/* eslint-disable no-unused-vars */

const TCX_JOURNAL_MODES = {
  append: "Am letzten offenen Ticket des Kontakts vermerken, sonst neues Ticket",
  append_only: "Nur am letzten offenen Ticket vermerken (nie ein neues Ticket)",
  new: "Immer ein neues Ticket anlegen",
  off: "Anrufe nicht protokollieren",
};
const TCX_UNKNOWN_MODES = {
  log: "Nur im Anrufprotokoll führen (kein Ticket)",
  ticket: "Ticket bei „Unzugeordnet“ anlegen",
};
const TCX_CALL_WORDS = { Inbound: "eingehend", Outbound: "ausgehend", Missed: "verpasst", Notanswered: "nicht angenommen" };
const TCX_CALL_GLYPH = { Inbound: "↙", Outbound: "↗", Missed: "✕", Notanswered: "✕" };

function tcxTelHref(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const cleaned = s.replace(/\(\s*0\s*\)/g, "").replace(/[^\d+]/g, "");
  if (cleaned.startsWith("00")) return `tel:+${cleaned.slice(2)}`;
  if (cleaned.startsWith("+")) return `tel:${cleaned}`;
  return cleaned ? `tel:${cleaned}` : "";
}
// Rufnummer als Link (Click-to-Call). Leer → Strich.
function telLinkHtml(raw, href) {
  const h = href || tcxTelHref(raw);
  if (!raw) return '<span class="is-empty">—</span>';
  return h ? `<a href="${escapeHtml(h)}">${escapeHtml(raw)}</a>` : escapeHtml(raw);
}

function tcxDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ---- Karte „Telefonate“ in der Ticketakte ----
function callsCardHtml(t) {
  if (!t.calls || !t.calls.length) return "";
  const items = t.calls.map((c) => {
    const word = TCX_CALL_WORDS[c.callType] || c.callType;
    const parts = [`<span>${TCX_CALL_GLYPH[c.callType] || ""} ${escapeHtml(word)}</span>`];
    if (c.seconds) parts.push(escapeHtml(tcxDuration(c.seconds)));
    parts.push(escapeHtml(fmtDate(c.at)));
    if (c.extension) parts.push(`Nebenstelle ${escapeHtml(c.extension)}${c.agentName ? ` (${escapeHtml(c.agentName)})` : ""}`);
    parts.push(telLinkHtml(c.number));
    let action = "";
    if (c.booked) action = '<span class="status-ok">✓ Tätigkeit erfasst</span>';
    else if (c.suggestedMinutes && (can("zeiten.erfassen") || can("tickets.bearbeiten"))) {
      action = `<button type="button" class="btn btn-ghost btn-sm" data-call-book="${c.id}" data-ticket="${t.id}" data-minutes="${c.suggestedMinutes}">Als Tätigkeit buchen (${c.suggestedMinutes} min)</button>`;
    } else if (c.suggestedMinutes) action = `<span class="muted">Vorschlag: ${c.suggestedMinutes} min</span>`;
    return `<li>${parts.join(" · ")}${action ? ` <span class="no-print">${action}</span>` : ""}</li>`;
  }).join("");
  return `<section class="card" aria-label="Telefonate">
    <div class="card-head"><h2>Telefonate</h2><span class="muted">${t.calls.length}</span></div>
    <p class="muted text-xs">Aus der 3CX-Anbindung. Die Dauer ist nur ein Vorschlag — abgerechnet wird erst, wenn du eine Tätigkeit daraus erfasst.</p>
    <ul class="list-plain stack">${items}</ul>
  </section>`;
}

document.addEventListener("click", async (e) => {
  const btn = e.target.closest && e.target.closest("[data-call-book]");
  if (!btn) return;
  const minutes = Number(btn.dataset.minutes) || 0;
  btn.disabled = true;
  try {
    await api(`/api/tickets/${btn.dataset.ticket}/calls/${btn.dataset.callBook}/book`, { method: "POST", body: { minutes } });
    flash(`Tätigkeit über ${minutes} Minuten erfasst.`);
    render();
  } catch (err) {
    btn.disabled = false;
    window.stackDialog.error(err.message);
  }
});

// ---- Verwaltungsseite ----
let tcxData = null;

function tcxSystemsHtml(d) {
  const rows = d.systems.map((s) => `<tr data-row-menu="">
      <td><button type="button" class="row-link tcx-edit" data-id="${s.id}">${escapeHtml(s.name)}</button>${s.demo ? ' <span class="badge">Demo</span>' : ""}</td>
      <td>${s.active ? '<span class="status-ok">✓ aktiv</span>' : '<span class="status-unknown">– inaktiv</span>'}</td>
      <td class="mono">${escapeHtml(s.keyHint)}</td>
      <td>${escapeHtml(TCX_JOURNAL_MODES[s.journalMode] || s.journalMode)}</td>
      <td>${s.lastSeenAt ? escapeHtml(fmtDate(s.lastSeenAt)) : '<span class="muted">noch nie</span>'}</td>
      <td>${s.callCount}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${s.name}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm tcx-rotate" data-id="${s.id}" data-name="${escapeHtml(s.name)}">Neuen Schlüssel erzeugen</button>
        <button type="button" class="btn btn-danger btn-sm tcx-del" data-id="${s.id}" data-name="${escapeHtml(s.name)}">Löschen</button>
      </div></td>
    </tr>`).join("");
  return `<section class="card admin-sec" data-sec="tcx-anlagen">
    <div class="card-head"><h2>3CX-Anlagen</h2><span class="muted">${d.systems.length}</span></div>
    <p class="muted">Jede 3CX-Anlage bekommt einen eigenen API-Schlüssel. 3CX ruft den Service Desk damit serverseitig auf: Kontakt zur Rufnummer suchen, Anrufe protokollieren, auf Wunsch Kontakte anlegen.</p>
    ${d.systems.length === 0
      ? `<div class="empty-state"><h3>Noch keine 3CX-Anlage</h3><p>Lege eine Anlage an, kopiere den Schlüssel und folge der Anleitung unten.</p><button type="button" class="btn btn-primary tcx-new">${PLUS_ICON} 3CX-Anlage anlegen</button></div>`
      : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">3CX-Anlagen</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Zustand</th><th scope="col">Schlüssel</th><th scope="col">Anruf-Journal</th><th scope="col">Zuletzt gesehen</th><th scope="col">Anrufe</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="toolbar mt-3"><button type="button" class="btn btn-ghost btn-sm tcx-new">${PLUS_ICON} 3CX-Anlage anlegen</button></div>`}
    <p class="field-error form-error" hidden></p>
  </section>`;
}

function tcxCopyFieldHtml(id, label, value) {
  return field(`<label for="${id}">${label}</label>`, `<div class="input-with-actions">
      <input id="${id}" class="mono" readonly value="${escapeHtml(value)}">
      <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="${label} kopieren">${COPY_ICON}</button>
    </div>`);
}

function tcxSetupHtml(d) {
  return `<section class="card admin-sec" data-sec="tcx-setup">
    <div class="card-head"><h2>Einrichtung in 3CX (V20)</h2></div>
    <ol>
      <li><strong>Anlage anlegen</strong> (oben) und den API-Schlüssel kopieren — er wird nur einmal angezeigt.</li>
      <li><strong>Vorlage herunterladen:</strong> <a class="btn btn-secondary btn-sm" href="${escapeHtml(d.templateUrl)}" download>CRM-Vorlage (XML) herunterladen</a></li>
      <li>In der 3CX-Admin-Konsole: <em>Integrationen → CRM → Hinzufügen</em>, die XML-Datei als Vorlage importieren und als Server-Integration auswählen.</li>
      <li>Im Feld <em>API-Schlüssel</em> den kopierten Schlüssel eintragen, <em>Anrufe im Service Desk protokollieren</em> nach Wunsch ein- oder ausschalten und speichern.</li>
      <li>Mit <em>Test</em> eine bekannte Rufnummer (zum Beispiel die eines Ansprechpartners) prüfen. Trifft es, erscheint der Kontakt; sonst stimmt Schlüssel oder Rufnummer nicht.</li>
      <li><strong>Anrufer-Popup:</strong> im 3CX-Web-Client unter <em>Einstellungen → Erweitert</em> bzw. in der Client-Vorgabe der Anlage „URL bei eingehendem Anruf öffnen“ die Adresse unten eintragen. Der Platzhalter <span class="mono">%CallerNumber%</span> setzt 3CX selbst ein.</li>
      <li><strong>Click-to-Call:</strong> Rufnummern in Kontakten und Tickets sind <span class="mono">tel:</span>-Links. Der 3CX-Client (oder die 3CX-Erweiterung) muss als Standard-App für tel: gesetzt sein.</li>
    </ol>
    <div class="form-grid mt-3">
      ${tcxCopyFieldHtml("tcx-api", "Adresse der Schnittstelle (steht schon in der Vorlage)", d.apiUrl)}
      ${tcxCopyFieldHtml("tcx-popup", "Popup-Adresse für den 3CX-Client", d.popupUrl)}
    </div>
    <p class="hint">Die Kontaktsuche nutzt die Rufnummern der Ansprechpartner im Kundenstamm (deutsche Schreibweisen 0731…, +49…, 0049…, mit Durchwahl). Kontakte ohne Rufnummer werden nie gefunden.</p>
  </section>`;
}

function tcxCallsHtml(d) {
  const rows = d.calls.map((c) => `<tr>
      <td>${escapeHtml(fmtDate(c.at))}</td>
      <td>${TCX_CALL_GLYPH[c.callType] || ""} ${escapeHtml(TCX_CALL_WORDS[c.callType] || c.callType)}</td>
      <td>${telLinkHtml(c.number)}${c.contactName ? `<br><span class="muted text-xs">${escapeHtml(c.contactName)}</span>` : ""}</td>
      <td>${c.seconds ? escapeHtml(tcxDuration(c.seconds)) : "—"}</td>
      <td>${c.extension ? `${escapeHtml(c.extension)}${c.agentName ? `<br><span class="muted text-xs">${escapeHtml(c.agentName)}</span>` : ""}` : "—"}</td>
      <td>${c.ticketId ? `<a href="#/tickets/${c.ticketId}">T-${c.ticketNumber}</a> <span class="muted text-xs">${c.result === "neues-ticket" ? "neu angelegt" : "angehängt"}</span>` : '<span class="muted">nur Protokoll</span>'}</td>
    </tr>`).join("");
  return `<section class="card admin-sec" data-sec="tcx-calls">
    <div class="card-head"><h2>Letzte Anrufe</h2><span class="muted">${d.calls.length}</span></div>
    ${d.calls.length === 0 ? '<p class="muted">Noch kein Anruf protokolliert.</p>' : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Zuletzt protokollierte Anrufe</caption>
      <thead><tr><th scope="col">Zeit</th><th scope="col">Art</th><th scope="col">Nummer</th><th scope="col">Dauer</th><th scope="col">Nebenstelle</th><th scope="col">Ticket</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`}
  </section>`;
}

async function renderTelefonie() {
  let data;
  try {
    [data] = await Promise.all([api("/api/settings/threecx"), loadCustomers()]);
  } catch (err) {
    view.innerHTML = `<p class="field-error">Die 3CX-Einstellungen konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  tcxData = data;
  view.innerHTML = `<div class="stack">${tcxSystemsHtml(data)}${tcxSetupHtml(data)}${tcxCallsHtml(data)}</div>`;
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
  wireMaskedFields(view);
  wireTelefonie(data);
}

function wireTelefonie(d) {
  const sec = view.querySelector('[data-sec="tcx-anlagen"]');
  document.getElementById("hdr-new-3cx")?.addEventListener("click", () => openTcxDialog(null));
  view.querySelectorAll(".tcx-new").forEach((b) => b.addEventListener("click", () => openTcxDialog(null)));
  view.querySelectorAll(".tcx-edit").forEach((b) => b.addEventListener("click", () => openTcxDialog(d.systems.find((s) => String(s.id) === b.dataset.id))));
  view.querySelectorAll(".tcx-rotate").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Für „${b.dataset.name}“ einen neuen Schlüssel erzeugen? Der alte Schlüssel gilt sofort nicht mehr; der neue muss danach in 3CX eingetragen werden.`, { title: "Neuen Schlüssel erzeugen", confirmLabel: "Neuen Schlüssel erzeugen" });
    if (!ok) return;
    try {
      const r = await api(`/api/settings/threecx/${b.dataset.id}/rotate`, { method: "POST" });
      showTcxKey(r.apiKey, b.dataset.name);
    } catch (err) {
      showFormError(sec, err.message);
    }
  }));
  view.querySelectorAll(".tcx-del").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Die Anlage „${b.dataset.name}“ löschen? 3CX kann den Service Desk danach nicht mehr aufrufen. Bereits protokollierte Anrufe bleiben an den Tickets.`, { title: "Anlage löschen", confirmLabel: "Löschen" });
    if (!ok) return;
    try {
      await api(`/api/settings/threecx/${b.dataset.id}`, { method: "DELETE" });
      flash("Anlage gelöscht.");
      render();
    } catch (err) {
      showFormError(sec, err.message);
    }
  }));
}

// Der Schlüssel erscheint genau einmal: maskiert, mit Auge und Kopieren-Knopf.
function showTcxKey(key, name) {
  const overlay = openDialog(`
    <h2>API-Schlüssel für ${escapeHtml(name)}</h2>
    <div class="stack">
      <p class="callout callout-warn">! Dieser Schlüssel wird nur jetzt angezeigt. Kopiere ihn in das Feld „API-Schlüssel“ der 3CX-Integration; später lässt er sich nur durch einen neuen ersetzen.</p>
      ${field('<label for="tcx-key">API-Schlüssel</label>', `<div class="input-with-actions">
        <input id="tcx-key" type="password" class="mono" readonly value="${escapeHtml(key)}" autocomplete="off">
        <button type="button" class="btn-icon reveal-btn" data-target="tcx-key" title="Anzeigen" aria-label="API-Schlüssel anzeigen">${EYE_ICON}</button>
        <button type="button" class="btn-icon copy-btn" data-target="tcx-key" title="Kopieren" aria-label="API-Schlüssel kopieren">${COPY_ICON}</button>
      </div>`)}
      <div class="actions"><span class="spacer"></span><button type="button" class="btn btn-primary" id="tcx-key-done">Fertig, Schlüssel ist kopiert</button></div>
    </div>`);
  wireMaskedFields(overlay);
  overlay.querySelector("#tcx-key-done").addEventListener("click", () => {
    overlay.remove();
    render();
  });
}

function openTcxDialog(existing) {
  const s = existing || { name: "", journalMode: "append", journalMissed: true, journalUnknown: "log", createContacts: false, defaultCustomerId: null, active: true };
  const opt = (v, l, sel) => `<option value="${escapeHtml(v)}" ${sel ? "selected" : ""}>${escapeHtml(l)}</option>`;
  const overlay = openDialog(`
    <h2>${existing ? "3CX-Anlage bearbeiten" : "3CX-Anlage anlegen"}</h2>
    <form id="tcx-form" class="stack form-grid" novalidate autocomplete="off" data-search-selects>
      ${field('<label for="tcx-name">Name <span aria-hidden="true">*</span></label>', `<input id="tcx-name" required maxlength="80" value="${escapeHtml(s.name)}" placeholder="3CX Hauptstelle">`)}
      ${field('<label for="tcx-mode">Anruf-Journal</label>', `<select id="tcx-mode">${Object.entries(TCX_JOURNAL_MODES).map(([k, l]) => opt(k, l, s.journalMode === k)).join("")}</select>`, '<span class="hint">Was passiert, wenn ein Gespräch endet. Die Dauer wird nur als Vorschlag für eine Tätigkeit gemerkt, nie automatisch abgerechnet.</span>')}
      ${field('<label for="tcx-unknown">Unbekannte Anrufer</label>', `<select id="tcx-unknown">${Object.entries(TCX_UNKNOWN_MODES).map(([k, l]) => opt(k, l, s.journalUnknown === k)).join("")}</select>`)}
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="tcx-missed" ${s.journalMissed ? "checked" : ""}> Verpasste und nicht angenommene Anrufe ebenfalls protokollieren</label>
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="tcx-create" ${s.createContacts ? "checked" : ""}> Kontakte aus dem 3CX-Client anlegen erlauben</label>
      ${field('<label for="tcx-customer">Standardkunde für neue Kontakte</label>', `<select id="tcx-customer">${customerOptionsHtml(s.defaultCustomerId || "", { empty: "— keiner —" })}</select>`, '<span class="hint">Neue Kontakte landen beim Kunden, dessen Name mit der Firma aus 3CX übereinstimmt, sonst hier.</span>')}
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="tcx-active" ${s.active ? "checked" : ""}> Aktiv (3CX darf den Service Desk aufrufen)</label>
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlage anlegen"}</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  wireDialogForm(overlay, "#tcx-form", async () => {
    const body = {
      name: $("tcx-name").value, journalMode: $("tcx-mode").value, journalUnknown: $("tcx-unknown").value, journalMissed: $("tcx-missed").checked,
      createContacts: $("tcx-create").checked, defaultCustomerId: $("tcx-customer").value || null, active: $("tcx-active").checked,
    };
    if (!body.name.trim()) throw new Error("Name: erforderlich.");
    if (body.createContacts && !body.defaultCustomerId) throw new Error("Für die Kontaktanlage bitte einen Standardkunden wählen.");
    if (existing) {
      await api(`/api/settings/threecx/${existing.id}`, { method: "PUT", body });
      overlay.remove();
      flash("Anlage gespeichert.");
      render();
    } else {
      const r = await api("/api/settings/threecx", { method: "POST", body });
      overlay.remove();
      showTcxKey(r.apiKey, body.name.trim());
    }
  });
}
