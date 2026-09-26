// Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3, doku/lib/rmm-hold.js).
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel). Geladen NACH app.js; `api`,
// `escapeHtml`, `can`, `loadingHtml` und `stackDialog` kommen von dort bzw. aus /shared/dialog.js.
//
//   rmmHoldNotice(r)             Antwort einer Route mit held:true → Hinweis „wird um … ausgeführt"
//   holdBadgeHtml(until)         Status mit Zeichen + Wort (nie nur Farbe) und Restzeit
//   mountHoldsOverview(el)       RMM-Übersicht: alle wartenden Anträge (nur sichtbar, wenn es welche gibt)
//   mountBedenkzeitCard(el, id)  Kunde → Agenten: Schalter je Kunde plus die wartenden Anträge
"use strict";

function holdClock(iso) {
  return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function holdRemainingText(iso) {
  const min = Math.ceil((new Date(iso) - Date.now()) / 60000);
  return min > 0 ? `noch ${min} min` : "wird gleich ausgeführt";
}

function holdBadgeHtml(untilIso) {
  return `<span class="badge badge-warn">◷ gehalten</span>${
    untilIso ? ` <span class="muted">bis ${holdClock(untilIso)} Uhr · ${holdRemainingText(untilIso)}</span>` : ""}`;
}

function rmmHoldNotice(r) {
  if (!r || !r.held) return false;
  stackDialog.notice(r.message || "Bedenkzeit: die Aktion wird später ausgeführt, falls niemand abbricht.");
  return true;
}

function holdsTableHtml(items, { showCustomer = true, focusId = null } = {}) {
  return `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Aktion</th>${showCustomer ? "<th>Kunde</th>" : ""}<th>Warum</th><th>Ausgelöst von</th><th>Zustand</th><th></th></tr></thead>
    <tbody>${items.map((h) => `<tr data-hold-row="${h.id}"${String(h.id) === String(focusId) ? ' aria-current="true"' : ""}>
      <td>${escapeHtml(h.summary)}</td>
      ${showCustomer ? `<td>${h.customer_id ? `<a href="#/kunden/${h.customer_id}/agenten">${escapeHtml(h.customer_name || "")}</a>` : "–"}</td>` : ""}
      <td>${escapeHtml(h.risk_label || h.risk_class)}</td>
      <td>${escapeHtml(h.requested_by)} <span class="muted">· ${new Date(h.requested_at).toLocaleString("de-DE")}</span></td>
      <td>${holdBadgeHtml(h.hold_until)}${h.notify_error ? ` <span class="badge badge-danger" title="${escapeHtml(h.notify_error)}">! Nachricht nicht zugestellt</span>` : ""}</td>
      <td style="text-align:right;">${h.can_cancel
        ? `<button type="button" class="btn btn-ghost btn-sm hold-cancel-btn" data-id="${h.id}" data-summary="${escapeHtml(h.summary)}">Abbrechen</button>` : ""}</td>
    </tr>`).join("")}</tbody></table></div>`;
}

function wireHoldCancel(container, reload) {
  container.querySelectorAll(".hold-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`„${btn.dataset.summary}“ abbrechen?\n\nDie Aktion wird nicht ausgeführt. Der Abbruch steht mit deinem Namen im Verlauf.`,
        { title: "Bedenkzeit", confirmLabel: "Aktion abbrechen" })) return;
      btn.disabled = true;
      try {
        await api(`/api/rmm/holds/${btn.dataset.id}/cancel`, { method: "POST", body: JSON.stringify({}) });
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Abbrechen fehlgeschlagen.");
      }
    });
  });
}

function holdFocusId() {
  return new URLSearchParams(String(location.hash).split("?")[1] || "").get("bedenkzeit");
}

// RMM-Übersicht: eine Karte nur dann, wenn etwas wartet — die Übersicht bleibt sonst ruhig.
async function mountHoldsOverview(el) {
  if (!el) return;
  const draw = async () => {
    let data;
    try { data = await api("/api/rmm/holds"); } catch { el.innerHTML = ""; return; }
    const focusId = holdFocusId();
    if (!data.items.length) {
      el.innerHTML = focusId
        ? `<section class="dash-card"><header class="dash-card-head"><h2>Bedenkzeit</h2></header>
             <p class="muted" style="margin:0;">Dieser Antrag wartet nicht mehr — er ist schon ausgeführt oder abgebrochen. Der Verlauf steht im Änderungsverlauf.</p></section>`
        : "";
      return;
    }
    el.innerHTML = `<section class="dash-card">
      <header class="dash-card-head"><h2>Bedenkzeit: ${data.items.length} ${data.items.length === 1 ? "Aktion wartet" : "Aktionen warten"}</h2></header>
      <p class="muted" style="margin:0 0 var(--space-3); max-width:70ch;">Riskante Aktionen laufen erst nach ${data.holdMinutes} Minuten. Bis dahin kann jeder mit dem passenden Recht sie abbrechen.</p>
      ${holdsTableHtml(data.items, { focusId })}
    </section>`;
    wireHoldCancel(el, draw);
    const row = focusId && el.querySelector(`[data-hold-row="${CSS.escape(focusId)}"]`);
    if (row) row.scrollIntoView({ block: "center" });
  };
  await draw();
}

// Kunde → Agenten: Schalter je Kunde (Standard aus) und die wartenden Anträge dieses Kunden.
async function mountBedenkzeitCard(el, customerId) {
  if (!el) return;
  const draw = async () => {
    let s, holds;
    try {
      [s, holds] = await Promise.all([
        api(`/api/customers/${customerId}/rmm-bedenkzeit`),
        api(`/api/rmm/holds?customerId=${customerId}`),
      ]);
    } catch (err) {
      el.innerHTML = "";
      return;
    }
    const state = s.pendingOff
      ? `<span class="badge badge-warn">◷ Ausschalten angefordert</span> <span class="muted">wirksam um ${holdClock(s.pendingOff.hold_until)} Uhr (${escapeHtml(s.pendingOff.requested_by)})</span>`
      : s.enabled ? `<span class="badge badge-ok">✓ an</span>` : `<span class="badge">– aus</span>`;
    el.innerHTML = `<section class="dash-card">
      <header class="dash-card-head"><h2>Bedenkzeit für riskante Aktionen</h2>${state}</header>
      <p class="muted" style="margin:0 0 var(--space-3); max-width:70ch;">
        PowerShell, CMD, Terminal, Neustart und Herunterfahren auf Servern, Skriptversionen, die bei diesem Kunden noch nie
        erfolgreich liefen, Massenaktionen über 20 Geräte, Sperren und Deinstallieren von Agenten warten ${s.holdMinutes} Minuten.
        Alle Admins bekommen eine Nachricht, jeder Berechtigte kann abbrechen. Automatik (Zeitpläne, Patches, Checks) läuft
        unverändert; stattdessen wartet das Anlegen oder Ändern eines riskanten Jobs. Ausschalten wirkt erst nach der Bedenkzeit.
      </p>
      <label class="switch-line"><input type="checkbox" role="switch" id="hold-switch"${s.enabled ? " checked" : ""}${s.canEdit && !s.pendingOff ? "" : " disabled"}> Bedenkzeit bei diesem Kunden</label>
      ${holds.items.length ? `<h3 style="margin:var(--space-4) 0 var(--space-2);">Wartet gerade</h3>${holdsTableHtml(holds.items, { showCustomer: false, focusId: holdFocusId() })}` : ""}
    </section>`;
    wireHoldCancel(el, draw);
    const sw = el.querySelector("#hold-switch");
    sw.addEventListener("change", async () => {
      const on = sw.checked;
      if (!on && !await stackDialog.confirm(
        `Bedenkzeit ausschalten?\n\nDas wirkt erst in ${s.holdMinutes} Minuten; bis dahin werden alle Admins benachrichtigt und können es abbrechen.`,
        { title: "Bedenkzeit", confirmLabel: "Ausschalten anfordern" })) { sw.checked = true; return; }
      sw.disabled = true;
      try {
        const r = await api(`/api/customers/${customerId}/rmm-bedenkzeit`, { method: "PUT", body: JSON.stringify({ enabled: on }) });
        rmmHoldNotice(r);
      } catch (err) {
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      }
      await draw();
    });
  };
  await draw();
}
