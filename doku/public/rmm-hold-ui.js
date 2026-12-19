// Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3, doku/lib/rmm-hold.js).
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel). Geladen NACH app.js; `api`,
// `escapeHtml`, `can`, `loadingHtml` und `stackDialog` kommen von dort bzw. aus /shared/dialog.js.
//
//   rmmHoldNotice(r)             Antwort einer Route mit held:true → Hinweis „wird um … ausgeführt"
//   holdBadgeHtml(until)         Status mit Zeichen + Wort (nie nur Farbe) und Restzeit
//   holdFocusId()                Antrag aus einem Glocken-Link (#/rmm?bedenkzeit=<id>); die Karte „Bedenkzeit" im
//                                RMM-Dashboard (rmm-dashboard-ui.js, rmmHoldsCardHtml) hebt ihn hervor
//   wireHoldCancel(el, reload)   Abbrechen-Knöpfe (.hold-cancel-btn) einer Liste wartender Anträge
//   mountBedenkzeitCard(el, id)  Kunde › RMM für diesen Kunden: Schalter je Kunde, wartende Anträge nur als
//                                Zahl + Link (D6: Abbrechen einzig im RMM-Dashboard, Karte „Bedenkzeit")
"use strict";

function holdClock(iso) {
  return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function holdRemainingText(iso) {
  const min = Math.ceil((new Date(iso) - Date.now()) / 60000);
  return min > 0 ? `noch ${min} min` : "wird gleich ausgeführt";
}

function holdBadgeHtml(untilIso) {
  return `<span class="badge st-warn">◷ gehalten</span>${
    untilIso ? ` <span class="muted">bis ${holdClock(untilIso)} Uhr · ${holdRemainingText(untilIso)}</span>` : ""}`;
}

function rmmHoldNotice(r) {
  if (!r || !r.held) return false;
  stackDialog.notice(r.message || "Bedenkzeit: die Aktion wird später ausgeführt, falls niemand abbricht.");
  return true;
}

function wireHoldCancel(container, reload) {
  container.querySelectorAll(".hold-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`„${btn.dataset.summary}“ abbrechen?\n\nDie Aktion wird nicht ausgeführt. Der Abbruch steht mit deinem Namen im Verlauf.`,
        { title: "Bedenkzeit", confirmLabel: "Aktion abbrechen", cancelLabel: "Wartend lassen" })) return;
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

// Kunde › RMM für diesen Kunden: Schalter je Kunde (Standard aus) und die wartenden Anträge dieses Kunden.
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
      ? `<span class="badge st-warn">◷ Ausschalten angefordert</span> <span class="muted">wirksam um ${holdClock(s.pendingOff.hold_until)} Uhr (${escapeHtml(s.pendingOff.requested_by)})</span>`
      : s.enabled ? `<span class="st-text st-ok is-quiet">✓ an</span>` : `<span class="badge">– aus</span>`;
    el.innerHTML = `<section class="dash-card">
      <header class="dash-card-head"><h2>Bedenkzeit für riskante Aktionen</h2>${state}</header>
      <p class="muted hold-intro">
        PowerShell, CMD, Terminal, Neustart und Herunterfahren auf Servern, Skriptversionen, die bei diesem Kunden noch nie
        erfolgreich liefen, Massenaktionen über 20 Geräte, Sperren und Deinstallieren von Agenten warten ${s.holdMinutes} Minuten.
        Admins und doku-Team bekommen eine Nachricht, jeder Berechtigte kann abbrechen. Automatik (Zeitpläne, Patches, Checks) läuft
        unverändert; stattdessen wartet das Anlegen oder Ändern eines riskanten Jobs. Ausschalten wirkt erst nach der Bedenkzeit.
      </p>
      <label class="switch-line"><input type="checkbox" role="switch" id="hold-switch"${s.enabled ? " checked" : ""}${s.canEdit && !s.pendingOff ? "" : " disabled"}> Bedenkzeit bei diesem Kunden</label>
      ${holds.items.length ? `<p class="mt-3 mb-0"><span class="badge st-warn">◷ ${holds.items.length} ${holds.items.length === 1 ? "Aktion wartet" : "Aktionen warten"}</span>
        <a href="#/rmm?bedenkzeit=${holds.items[0].id}">Im RMM-Lagebild ansehen und abbrechen</a></p>` : ""}
    </section>`;
    const sw = el.querySelector("#hold-switch");
    sw.addEventListener("change", async () => {
      const on = sw.checked;
      if (!on && !await stackDialog.confirm(
        `Bedenkzeit ausschalten?\n\nDas wirkt erst in ${s.holdMinutes} Minuten; bis dahin werden Admins und doku-Team benachrichtigt und können es abbrechen.`,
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
