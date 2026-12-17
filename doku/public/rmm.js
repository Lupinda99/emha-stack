// RMM: Agent-Installation, Enrollment, Notaus, Übersicht, Alarme, Gruppen, Agenten
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-devices.js geladen — Reihenfolge nicht ändern.

// --- Agent-Installation (Karte auf der Kundenübersicht) ---------------------

// MSI- und ZIP-Knopf für einen Kunden oder Standort (base = "/api/customers/<id>" bzw. "/api/locations/<id>").
// Ohne Recht deaktiviert und mit Grund, nie ein Link, dessen Klick eine Fehler-Datei speichert.
function agentDownloadButtons(base, mayDownload) {
  if (!mayDownload) {
    const why = "Dafür fehlt das Recht „Enrollment verwalten“.";
    return `<button type="button" class="btn btn-primary btn-sm" disabled title="${why}">Installationsdatei (MSI)</button>
      <button type="button" class="btn btn-ghost btn-sm" disabled title="${why}">Paket für GPO (ZIP)</button>`;
  }
  return `<a class="btn btn-primary btn-sm" href="${base}/agent-msi" download>Installationsdatei (MSI)</a>
    <a class="btn btn-ghost btn-sm" href="${base}/agent-paket" download
       title="MSI und Installieren.ps1 für Gruppenrichtlinie oder Freigabe">Paket für GPO (ZIP)</a>`;
}

// Die Agent-Karte. Kern der Aussage: pro Standort eine Datei, sonst nichts.
//
// Vorher standen hier zwei Knoepfe mit der Aufschrift "MSI" — einer fuer die rohe Datei ohne
// Token, einer beim Token. Wer den falschen nahm, installierte einen Collector, der sich nie
// melden konnte, und merkte es erst, wenn nichts ankam. Die rohe Datei ist deshalb aus der
// Oberflaeche verschwunden, und der Zugang ist kein Gegenstand mehr, den jemand anlegt: er
// entsteht beim ersten Download fuer einen Standort und wird danach wiederverwendet.
function agentCardHtml(customerId, info, tokens, locations) {
  if (!info || !info.available) {
    return `
      <section class="dash-card" id="agent">
        <header class="dash-card-head"><h2>Agent installieren</h2></header>
        <p class="m-0 text-sm muted">
          Die Installationsdatei steht auf diesem Server gerade nicht bereit.
          Sie entsteht mit <code>agent/build.sh</code>.
        </p>
      </section>`;
  }

  const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
  const size = info.files.msi ? mb(info.files.msi.size) : "";
  const list = locations || [];
  // Die Dateien verlangen serverseitig rmm.enrollment.manage; ohne das Recht kein Knopf, der ins Leere
  // (403) läuft — stattdessen ein deaktivierter Knopf mit Grund (Durchklick 2026-09-30, E1).
  const mayDownload = can("rmm.enrollment.manage");

  return `
    <section class="dash-card" id="agent">
      <header class="dash-card-head">
        <h2>Agent installieren</h2>
      </header>

      <p class="mt-0 mb-4 mx-0 text-sm measure muted">
        Eine Installationsdatei je Standort: auf den Rechner legen und doppelklicken, fertig. Der
        Zugang steckt im Dateinamen — die Datei deshalb nicht umbenennen. Für die Verteilung per
        Gruppenrichtlinie oder Freigabe gibt es das Paket (ZIP) mit Skript. Neue Rechner erscheinen
        danach im Reiter Geräte und warten dort auf Freigabe.
      </p>

      ${
        list.length === 0
          ? `<p class="m-0 text-sm muted">
               Dieser Kunde hat noch keinen Standort —
               ${agentDownloadButtons(`/api/customers/${customerId}`, mayDownload)}
             </p>`
          : `<ul class="agent-loc-list">
               ${list
                 .map(
                   // Seit Agent 2.7.3 ist die MSI der Standardweg: unveränderte Datei, der Token
                   // steht im Dateinamen (server.js sendMsiWithToken). Das ZIP mit Skript bleibt
                   // für GPO und Freigaben, wo der Dateiname nicht mitreist.
                   // `cluster` (tokens.css): auf schmalen Schirmen brechen die Knöpfe um statt
                   // die Seite zu verbreitern (Live-Check M3); am Desktop passt alles in eine Zeile.
                   (l) => `<li class="agent-loc cluster">
                     <span class="agent-loc-name">${escapeHtml(l.name)}</span>
                     ${agentDownloadButtons(`/api/locations/${l.id}`, mayDownload)}
                   </li>`
                 )
                 .join("")}
             </ul>`
      }

      ${mayDownload ? "" : `<p class="agent-hint" role="note">Die Installationsdateien lädt, wer Agent-Zugänge verwalten darf (Recht „Enrollment verwalten“). Frag dafür einen Administrator.</p>`}
      ${agentDownloadWarnungHtml()}
      ${size ? `<p class="agent-hint">${info.version ? `Agent ${escapeHtml(info.version)}, ` : ""}${escapeHtml(size)}${info.files.msi.built ? `, bereitgestellt am ${escapeHtml(window.stackFormat.dateTime(info.files.msi.built))}` : ""}. Alle Kunden laden immer diese aktuelle Fassung.</p>` : ""}

      ${
        // Wer Zugänge ausstellen DARF (Recht des Servers, lib/enrollment-routes.js POST), sieht den Abschnitt — nicht nur die
        // Administratorgruppe (Nachbesserung Welle G); ohne das Recht bliebe das Formular ein Knopf, der 403 liefert.
        mayDownload
          ? `<details class="fold is-plain agent-advanced">
               <summary>Zugänge verwalten</summary>
               <p class="mt-3 mb-3 mx-0 text-sm measure muted">
                 Je Standort gibt es genau einen Zugang; er entsteht beim ersten Download (${ENROLL_DEFAULT_DAYS} Tage
                 gültig) und wird wiederverwendet. Jeder Zugang läuft ab, höchstens ${ENROLL_MAX_DAYS} Tage nach dem
                 Ausstellen. Widerrufen sperrt nur neue Installationen — bereits gemeldete Geräte laufen
                 weiter, und beim nächsten Download entsteht ein neuer Zugang.
               </p>
               ${(tokens || []).length > 0 ? enrollTokenListHtml(tokens) : ""}
               ${enrollTokenFormHtml(list)}
             </details>`
          : ""
      }
    </section>`;
}

// Gültigkeit eines Enrollment-Tokens (Paket H1): Pflicht, 1 bis 90 Tage, Vorgabe 30 — dieselben
// Grenzen prüft der Server (lib/enrollment-expiry.js) und die Datenbank (Migration 068).
const ENROLL_MIN_DAYS = 1;
const ENROLL_MAX_DAYS = 90;
const ENROLL_DEFAULT_DAYS = 30;

// Formular „Zugang mit eigener Gültigkeit ausstellen“ — für einen geplanten Rollout per
// Gruppenrichtlinie (bis 90 Tage) oder eine einmalige Aktion (wenige Tage). Der Standard-Download
// je Standort braucht es nicht; er stellt seinen Zugang mit der Vorgabe selbst aus.
function enrollTokenFormHtml(locations) {
  return `<form class="mt-4 stack" id="enroll-form" novalidate>
      <h3 class="m-0">Zugang mit eigener Gültigkeit ausstellen</h3>
      <p class="m-0 text-sm measure muted">Der neue Zugang steht danach oben in der Liste, mit Paket und Skript zum Herunterladen.</p>
      <div class="field-row">
        <div class="field">
          <label for="enroll-loc">Standort</label>
          <select id="enroll-loc">
            <option value="">Ganzer Kunde (ohne Standort)</option>
            ${(locations || []).map((l) => `<option value="${escapeHtml(String(l.id))}">${escapeHtml(l.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="enroll-days">Gültig für (Tage)</label>
          <input id="enroll-days" type="number" inputmode="numeric" min="${ENROLL_MIN_DAYS}" max="${ENROLL_MAX_DAYS}" step="1"
                 value="${ENROLL_DEFAULT_DAYS}" required aria-describedby="enroll-days-hint">
          <p class="hint" id="enroll-days-hint">${ENROLL_MIN_DAYS} bis ${ENROLL_MAX_DAYS} Tage, Vorgabe ${ENROLL_DEFAULT_DAYS}. Danach lehnt der Server neue Installationen mit diesem Zugang ab.</p>
        </div>
        <div class="field">
          <label for="enroll-name">Bezeichnung (freiwillig)</label>
          <input id="enroll-name" type="text" maxlength="120" placeholder="z. B. Rollout Buchhaltung">
        </div>
      </div>
      <div class="actions"><button type="submit" class="btn btn-primary btn-sm">Zugang ausstellen</button></div>
    </form>`;
}

// Ablehnende Prüfung im Browser, bevor etwas abgeschickt wird (der Server prüft dasselbe noch einmal).
function enrollDaysError(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return `Bitte die Gültigkeit angeben (${ENROLL_MIN_DAYS} bis ${ENROLL_MAX_DAYS} Tage) — ein Zugang läuft immer ab.`;
  const n = /^\d{1,3}$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(n) || n < ENROLL_MIN_DAYS || n > ENROLL_MAX_DAYS) return `Bitte eine ganze Zahl von ${ENROLL_MIN_DAYS} bis ${ENROLL_MAX_DAYS} Tagen angeben.`;
  return "";
}

function wireAgentCard(customerId, locations, reload) {
  // Kein Befehlszeilen-Kopierknopf: der Zugang entsteht beim ersten Download je Standort von selbst,
  // und die Datei traegt ihn bereits in sich. Einen Zugang mit eigener Gültigkeit stellt das
  // Formular unter „Zugänge verwalten“ aus (Paket H1); den Token zeigt es nie an — Paket und
  // Skript in der Liste tragen ihn.
  const enrollForm = view.querySelector("#enroll-form");
  if (enrollForm) {
    enrollForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const daysEl = enrollForm.querySelector("#enroll-days");
      const problem = enrollDaysError(daysEl.value);
      // Meldung am Feld: angesagt, mit aria-invalid und aria-describedby verbunden, Fokus im Feld (AX-05).
      if (problem) { stackDialog.fieldError(enrollForm, problem, daysEl); return; }
      stackDialog.clearFieldError(enrollForm);
      const loc = enrollForm.querySelector("#enroll-loc").value;
      const name = enrollForm.querySelector("#enroll-name").value.trim();
      const submit = enrollForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const out = await api(`/api/customers/${customerId}/enrollment-profiles`, {
          method: "POST",
          body: JSON.stringify({ expiresInDays: Number(daysEl.value), ...(loc ? { locationId: Number(loc) } : {}), ...(name ? { name } : {}) }),
        });
        stackDialog.notice(`Zugang ausgestellt, gültig bis ${window.stackFormat.date(out.expiresAt)}. Paket und Skript stehen jetzt in der Liste.`);
        if (reload) await reload();
      } catch (err) {
        stackDialog.fieldError(enrollForm, err.message || "Der Zugang ließ sich nicht ausstellen.");
      } finally {
        submit.disabled = false;
      }
    });
  }
  view.querySelectorAll(".token-revoke-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Zugang „${b.dataset.name}" widerrufen?

Bereits gemeldete Geräte laufen weiter — nur neue Installationen mit diesem Zugang werden abgelehnt. Beim nächsten Download entsteht ein neuer.`)) return;
      await api(`/api/enrollment-profiles/${b.dataset.id}/revoke`, { method: "POST" });
      if (reload) await reload();
    });
  });
  // Freigabe-Modus eines Zugangs (Tiefen-Audit A8, P0-5): gilt für Agenten, die sich ab jetzt melden.
  view.querySelectorAll(".token-approve-mode-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      const toAuto = b.dataset.auto !== "1";
      const text = toAuto
        ? `Neue Agenten von „${b.dataset.name}" ab jetzt sofort aktivieren?\n\nDann bekommt jedes Gerät, das den Token hat, sofort Befehle, Onboarding-Jobs und deren geheime Parameter. Nur für einen laufenden, geplanten Rollout.`
        : `Neue Agenten von „${b.dataset.name}" ab jetzt erst nach Freigabe aktivieren?`;
      if (!await stackDialog.confirm(text, { title: "Freigabe", confirmLabel: toAuto ? "Sofort aktivieren" : "Freigabe verlangen" })) return;
      try {
        await api(`/api/enrollment-profiles/${b.dataset.id}`, { method: "PATCH", body: JSON.stringify({ autoApprove: toAuto }) });
        if (reload) await reload();
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  });
  // „Token geleakt" (P0-5, Szenario 6): Zugang sperren und die seither registrierten Agenten
  // zurück in die Freigabe. Anders als „Agenten sperren" bleiben die Credentials gültig — echte
  // Geräte lassen sich danach einzeln oder gesammelt wieder freigeben.
  view.querySelectorAll(".token-leaked-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      const since = await stackDialog.prompt(`Seit wann ist der Token von „${b.dataset.name}" vermutlich abgeflossen?\n\nDatum und Uhrzeit (TT.MM.JJJJ HH:MM) — leer = seit dem Anlegen des Zugangs.`,
        { title: "Token geleakt", value: "", confirmLabel: "Weiter", required: false });
      if (since === null) return;
      let iso = "";
      const m = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?\s*$/.exec(since);
      if (since.trim()) {
        if (!m) { stackDialog.error("Bitte als TT.MM.JJJJ oder TT.MM.JJJJ HH:MM angeben."); return; }
        iso = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0)).toISOString();
      }
      try {
        const preview = await api(`/api/enrollment-profiles/${b.dataset.id}/leaked`, { method: "POST", body: JSON.stringify(iso ? { since: iso } : {}) });
        const names = preview.hostnames.length ? `\n\n${preview.hostnames.join(", ")}${preview.agents > preview.hostnames.length ? " …" : ""}` : "";
        const ok = await stackDialog.confirm(`Zugang „${b.dataset.name}" sperren und ${preview.agents} ${preview.agents === 1 ? "Agent" : "Agenten"} (registriert seit ${window.stackFormat.dateTime(preview.since)}) zurück in die Freigabe setzen? Wartende Befehle dieser Agenten werden zurückgezogen.${names}`,
          { title: "Token geleakt", confirmLabel: "Sperren und in Freigabe", danger: true });
        if (!ok) return;
        const out = await api(`/api/enrollment-profiles/${b.dataset.id}/leaked`, { method: "POST", body: JSON.stringify({ confirm: true, ...(iso ? { since: iso } : {}) }) });
        stackDialog.notice(`Zugang gesperrt. ${out.quarantined} ${out.quarantined === 1 ? "Agent wartet" : "Agenten warten"} wieder auf Freigabe, ${out.cancelledCommands} Befehl(e) zurückgezogen.${out.runningCommands ? ` ${out.runningCommands} laufende Befehle laufen zu Ende (Abbrechen erst ab Agent 2.7) — im Verlauf vermerkt.` : ""}`);
        if (reload) await reload();
      } catch (err) { stackDialog.error(err.message || "Fehlgeschlagen."); }
    });
  });
  // Massenwiderruf (AP-8 / Befund 1.9): einen Zugang zu widerrufen hindert nur NEUE
  // Installationen. Ist der Token abgeflossen, laufen die damit registrierten Agenten weiter —
  // dafür gab es bis jetzt keinen Hebel. Zwei Schritte: erst die Vorschau vom Server holen
  // ("n Agenten betroffen"), dann bestätigen.
  view.querySelectorAll(".token-revoke-agents-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      let preview;
      try {
        preview = await api(`/api/enrollment-profiles/${b.dataset.id}/revoke-agents`, { method: "POST", body: JSON.stringify({}) });
      } catch (err) {
        stackDialog.error(err.message || "Vorschau fehlgeschlagen.");
        return;
      }
      openDialog(`
        <h2>Agenten dieses Zugangs sperren</h2>
        <p class="text-sm measure muted">
          <strong>${preview.agents} ${preview.agents === 1 ? "Agent ist" : "Agenten sind"} betroffen</strong>
          (Zugang „${escapeHtml(preview.profile.name)}"). Gesperrt heißt: das Credential ist sofort
          ungültig, wartende Befehle werden abgebrochen. Entsperren ist nicht vorgesehen — ein
          gesperrtes Gerät muss neu registriert werden.
        </p>
        ${
          preview.hostnames.length
            ? `<ul class="rel-list">${preview.hostnames.map((h) => `<li class="rel-item">${escapeHtml(h || "ohne Namen")}</li>`).join("")}
               ${preview.agents > preview.hostnames.length ? `<li class="rel-item muted">… und ${preview.agents - preview.hostnames.length} weitere</li>` : ""}</ul>`
            : `<p class="muted">Kein aktiver Agent hängt an diesem Zugang.</p>`
        }
        <label for="ra-reason">Begründung (steht im Änderungsverlauf)</label>
        <input id="ra-reason" type="text" maxlength="300" placeholder="z. B. Token war auf einer öffentlichen Freigabe">
        <div class="form-error field-error" id="ra-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="ra-cancel">Abbrechen</button>
          <button type="button" class="btn btn-danger" id="ra-go"${preview.agents === 0 ? " disabled" : ""}>${preview.agents} ${preview.agents === 1 ? "Agent" : "Agenten"} sperren</button>
        </div>`);
      document.getElementById("ra-cancel").addEventListener("click", closeDialog);
      document.getElementById("ra-go").addEventListener("click", async () => {
        try {
          const result = await api(`/api/enrollment-profiles/${b.dataset.id}/revoke-agents`, {
            method: "POST",
            body: JSON.stringify({ confirm: true, reason: document.getElementById("ra-reason").value }),
          });
          closeDialog();
          stackDialog.notice(`${result.revoked} Agent(en) gesperrt, ${result.cancelledCommands} Befehl(e) abgebrochen.`);
          if (reload) await reload();
        } catch (err) {
          stackDialog.fieldError(errorScope(document.getElementById("ra-error")), err.message);
        }
      });
    });
  });
}

// D5 (Abschluss-Fixrunde): Notaus je Kunde/Standort/Gerät schaltet man beim Kunden (Kunde ›
// RMM-Einstellungen › Notaus des Kunden). Hier nur global; die aktiven Ausnahmen stehen lesend mit
// Link zum Kunden da.
function killSwitchOverridesHtml(overrides) {
  const scopeLabel = { customer: "Kunde", location: "Standort", device: "Gerät" };
  const active = overrides.filter((o) => !o.enabled);
  if (!active.length) return `<p class="text-sm muted">Bei keinem Kunden, Standort oder Gerät ausgelöst. Auslösen je Kunde: Kunde › RMM-Einstellungen › Notaus des Kunden.</p>`;
  return `<ul class="rel-list">${active.map((o) => `<li class="gap-3 rel-item">
    <span class="st-text st-crit"><span aria-hidden="true">✕</span> aus</span>
    <span>${scopeLabel[o.scope] || o.scope} <strong>${escapeHtml(o.scope_name || String(o.scope_id))}</strong></span>
    ${o.owner_customer_id ? `<a class="ml-auto btn btn-ghost btn-sm" href="#/kunden/${o.owner_customer_id}/rmm?abschnitt=notaus">Beim Kunden öffnen</a>` : ""}
  </li>`).join("")}</ul>`;
}

// Funktionsschalter und Notaus (Kap. 154): renderFeatureFlags steht seit Audit B in rmm-flags-ui.js.


// ============================================================================
// RMM — globale Übersicht, Alerts, Checks, Gruppen (Masterplan Kap. 63–69, 117–121)
// ============================================================================

const SEVERITY_LABELS = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const ALERT_STATUS_LABELS = { open: "offen", acknowledged: "bestätigt", suppressed: "unterdrückt", resolved: "aufgelöst" };

function severityBadgeHtml(sev) {
  const st = { warning: " st-warn", error: " st-crit", critical: " st-crit" }[sev] || "";
  return `<span class="badge${st}">${SEVERITY_LABELS[sev] || escapeHtml(sev)}</span>`;
}

// Sonderalarme (lib/alert-kinds.js) schließen nicht von Hand — kein „Auflösen" für sie.
const ALERT_SPECIAL_KINDS = new Set(["incident", "patch-gate", "site"]);

// Je Alarm genau EINE Primäraktion (Design-Runde 2): die, die man bei diesem Alarm fast immer
// als Nächstes tut. Alles Weitere steht im „⋯"-Menü daneben.
//   Hilfeanfrage ohne Ticket → Ticket anlegen (jemand wartet auf einen Rückruf)
//   Vorfall                  → Vorfall öffnen (er schließt den Alarm)
//   offen                    → Bestätigen („gesehen, kümmere mich")
//   unterdrückt              → Wieder öffnen
//   bestätigt                → Auflösen (bei Sonderalarmen: Gesundheits-Tor → Updates, sonst keine)
function alertPrimaryAction(a) {
  if (a.kind === "help" && !a.ticket_label) return { action: "ticket", label: "Ticket anlegen" };
  if (a.kind === "incident" && a.incident_id) return { href: `#/rmm/vorfaelle/${a.incident_id}`, label: "Vorfall öffnen" };
  if (a.status === "open") return { action: "ack", label: "Bestätigen" };
  if (a.status === "suppressed") return { action: "reopen", label: "Wieder öffnen" };
  if (a.kind === "patch-gate" && can("rmm.patch.approve")) return { href: "#/rmm/updates", label: "Zurückgehaltene Updates" };
  if (ALERT_SPECIAL_KINDS.has(a.kind)) return null;
  return { action: "resolve", label: "Auflösen" };
}

// Die übrigen Aktionen fürs „⋯"-Menü, ohne die Primäraktion.
function alertMenuActions(a, primary) {
  const p = primary && primary.action;
  return [
    !a.ticket_label && p !== "ticket" ? { action: "ticket", label: "Ticket anlegen" } : null,
    a.status === "open" && p !== "ack" ? { action: "ack", label: "Bestätigen" } : null,
    a.status === "open" || a.status === "acknowledged" ? { action: "suppress", label: "Unterdrücken (24 Stunden)" } : null,
    a.status === "suppressed" && p !== "reopen" ? { action: "reopen", label: "Wieder öffnen" } : null,
    !ALERT_SPECIAL_KINDS.has(a.kind) && p !== "resolve" ? { action: "resolve", label: "Auflösen" } : null,
  ].filter(Boolean);
}

function alertActionButtonHtml(a, act, cls) {
  const kind = act.action === "ticket" ? "alert-ticket" : "alert-act";
  return `<button type="button" class="${cls} ${kind}" data-id="${a.id}"${act.action === "ticket" ? "" : ` data-action="${act.action}"`}${cls.includes("menu-item") ? ' role="menuitem"' : ""}>${escapeHtml(act.label)}</button>`;
}

// opts.select: Ankreuzfeld je Zeile für „Ausgewählte bestätigen" (nur offene Alarme sind wählbar).
function alertRowHtml(a, { showCustomer = true, showDevice = true, select = false } = {}) {
  const when = window.stackFormat.dateTimeSeconds(a.opened_at);
  // Alarm → Ticket (Paket alarm-ticket): Rückverweis auf das Ticket bzw. Knopf zum Anlegen.
  const ticket = a.ticket_url && /^https?:\/\//.test(a.ticket_url)
    ? ` · <a href="${escapeHtml(a.ticket_url)}">Ticket ${escapeHtml(a.ticket_label || "")}</a>`
    : a.ticket_label ? ` · Ticket ${escapeHtml(a.ticket_label)}` : "";
  let acts = "";
  if (can("rmm.alerts.ack") && a.status !== "resolved") {
    const primary = alertPrimaryAction(a);
    const primaryHtml = !primary
      ? ""
      : primary.href
        ? `<a class="btn btn-secondary btn-sm" href="${primary.href}">${escapeHtml(primary.label)}</a>`
        : alertActionButtonHtml(a, primary, "btn btn-secondary btn-sm");
    const menu = alertMenuActions(a, primary);
    const menuId = `alert-menu-${a.id}`;
    acts = `<div class="cluster alert-actions">
         ${primaryHtml}
         <div class="more-menu">
           <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${menuId}"
                   aria-label="Weitere Aktionen: ${escapeHtml(a.title)}" title="Weitere Aktionen">${MORE_ICON}</button>
           <div class="menu more-menu-list" id="${menuId}" role="menu" hidden>
             ${menu.map((act) => alertActionButtonHtml(a, act, "menu-item")).join("")}
             ${menu.length ? '<div class="menu-sep" role="separator"></div>' : ""}
             <a class="menu-item" role="menuitem" href="#/rmm/alarme?alarm=${a.id}">In der Arbeitsliste öffnen (Notiz, Verlauf)</a>
           </div>
         </div>
       </div>`;
  }
  const box = select
    ? `<label class="check alert-select">${
        a.status === "open"
          ? `<input type="checkbox" class="alert-select-box" data-id="${a.id}">`
          : `<input type="checkbox" disabled title="Nur offene Alarme lassen sich bestätigen">`
      }<span class="sr-only">${escapeHtml(a.title)} auswählen</span></label>`
    : "";
  return `<li class="alert-row alert-${escapeHtml(a.status)}">
    ${box}
    <div class="alert-main">
      ${severityBadgeHtml(a.severity)}
      <strong>${escapeHtml(a.title)}</strong>
      ${showDevice && a.general_device_id ? `<a href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.device_name)}</a>` : showDevice ? `<span>${escapeHtml(a.device_name)}</span>` : ""}
      ${showCustomer && a.customer_name ? `<span class="muted">· ${escapeHtml(a.customer_name)}</span>` : ""}
    </div>
    <div class="meta">${escapeHtml(ALERT_STATUS_LABELS[a.status] || a.status)} · ${when}${a.detail ? " · " + escapeHtml(a.detail) : ""}${a.acknowledged_by ? " · " + escapeHtml(a.acknowledged_by) : ""}${ticket}</div>
    ${acts}
  </li>`;
}

function wireAlertActions(root, onDone) {
  root.querySelectorAll(".alert-ticket").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await api(`/api/rmm/alerts/${btn.dataset.id}/ticket`, { method: "POST", body: "{}" });
        if (r.ticket) stackDialog.notice(r.action === "grouped" ? `Der Alarm steht im Sammelticket ${r.ticket.label} (Sturmschutz).` : r.action === "created" ? `Ticket ${r.ticket.label} angelegt.` : `Der Alarm hängt schon an Ticket ${r.ticket.label}.`, { title: "Ticket" });
        await onDone();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Ticket konnte nicht angelegt werden.");
      }
    })
  );
  root.querySelectorAll(".alert-act").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api(`/api/alerts/${btn.dataset.id}/${btn.dataset.action}`, { method: "POST", body: JSON.stringify({ hours: 24 }) });
        await onDone();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      }
    })
  );
}

// Notaus sichtbar machen (AP-2, Wunsch 6a des RMM-Agenten). `agent_commands` ist das einzige
// Flag mit `defaultEnabled: true` — steht es global oder für einen Bereich auf AUS, holen die
// betroffenen Agenten keine Befehle mehr ab. Das ist ein Zustand, in dem jemand auf einen
// Neustart wartet, der nie kommt; er gehört auf jede Seite, auf der man Befehle auslöst. Wort
// und Zeichen, nicht nur Farbe (Bauregel 21).
// Seit P1-2 zwei Stufen: agent_commands („alles", PROCESS_LIST/KILL gehen durch) und
// automation_commands („nur Skripte und Automatik").
function notausBannerHtml(flagState) {
  if (!flagState || !flagState.items) return "";
  const where = (flag) => {
    const def = flagState.flags && flagState.flags[flag];
    if (!def) return "";
    const rows = flagState.items.filter((i) => i.flag === flag);
    const global = rows.find((r) => r.scope === "global");
    const globalOff = global ? !global.enabled : def.defaultEnabled !== true;
    const partial = rows.filter((r) => r.scope !== "global" && !r.enabled);
    if (!globalOff && partial.length === 0) return "";
    return globalOff
      ? "für <strong>alle Agenten</strong>"
      : `für ${partial.length} ${partial.length === 1 ? "Bereich" : "Bereiche"} (${partial
          .map((p) => escapeHtml(p.scope_name || `#${p.scope_id}`))
          .join(", ")})`;
  };
  const all = where("agent_commands");
  const scripts = where("automation_commands");
  if (!all && !scripts) return "";
  const link = can("rmm.flags.edit") ? ` <a href="#/rmm/flags">Funktionsschalter und Notaus öffnen</a>` : "";
  return `<div class="mb-4 callout callout-warn" role="status">
    ${all ? `<p><span aria-hidden="true">!</span> <strong>Befehlsauslieferung angehalten</strong> ${all}.
    Die Agenten melden weiter, holen aber keine Befehle mehr ab — außer „Prozesse anzeigen“ und
    „Prozess beenden“; alles Wartende bleibt in der Warteschlange stehen.${link}</p>` : ""}
    ${scripts ? `<p><span aria-hidden="true">!</span> <strong>Skripte und Automatik angehalten</strong> ${scripts}.
    Werkzeuge gehen weiter; Jobs, Checks und Patchverwaltung legen keine neuen Befehle an.${all ? "" : link}</p>` : ""}
  </div>`;
}

// Fehlalarm-Schutz (Tiefen-Audit A8, P0-2): hört der Server gerade nicht (Eingangslücke), läuft
// die Schonfrist nach einem Wiederanlauf oder ist ein Standort still, steht es über der Übersicht —
// sonst sähe man nur, dass keine Offline-Alarme kommen, aber nicht warum.
function intakeBannerHtml(intake) {
  if (!intake) return "";
  const time = (iso) => new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const link = `<a href="#/rmm/agenten?ansicht=lebenszyklus">Wiederanlauf prüfen</a>`;
  const parts = [];
  if (intake.gap) {
    parts.push(`<div class="mb-4 callout callout-danger" role="alert">
      <p><span aria-hidden="true">✕</span> <strong>Agent-Eingang gestört</strong> seit ${escapeHtml(time(intake.gap.since))}:
      ${intake.gap.kind === "total"
        ? `von ${intake.gap.total} zuvor aktiven Agenten kommt nichts an.`
        : `${intake.gap.silent} von ${intake.gap.total} Servern bei ${intake.gap.customers} Kunden sind gleichzeitig still.`}
      Das liegt vermutlich an uns (Zertifikat, Proxy, Netz des Servers), nicht an den Kunden. Offline-Alarme sind angehalten.</p>
    </div>`);
  } else if (intake.graceUntil) {
    // Eingeklappt (Design-Prüfung 09-28): der Hinweis ist wichtig, aber kein Alarm — eine Zeile
    // reicht, die Einzelheiten liegen hinter dem Aufklapper.
    parts.push(`<div class="mb-4 callout callout-warn" role="status"><details class="fold is-plain">
      <summary><span aria-hidden="true">!</span> <strong>Schonfrist nach Wiederanlauf</strong> bis ${escapeHtml(time(intake.graceUntil))} — keine Offline-Alarme</summary>
      <p>Die Agenten melden sich gerade zurück, bis dahin öffnen sich keine Offline-Alarme.
      ${intake.lastOutage ? `Unterbrechung ${escapeHtml(time(intake.lastOutage.from))} bis ${escapeHtml(time(intake.lastOutage.to))}.` : ""} ${link}</p>
    </details></div>`);
  } else if (intake.lastOutage && Date.now() - new Date(intake.lastOutage.to).getTime() < 24 * 3600000) {
    parts.push(`<div class="mb-4 callout" role="status">
      <p><span aria-hidden="true">i</span> Letzte Unterbrechung des Agent-Eingangs: ${escapeHtml(time(intake.lastOutage.from))} bis ${escapeHtml(time(intake.lastOutage.to))}.
      Offline-Zeiten zählen ab dem Ende. ${link}</p>
    </div>`);
  }
  // Nur Standorte mit Servern: ein reines Büro, das um 17 Uhr zentral herunterfährt, ist kein Befund.
  const sites = (intake.sitesOffline || []).filter((s) => s.servers > 0);
  if (!intake.gap && sites.length) {
    parts.push(`<div class="mb-4 callout callout-warn" role="status">
      <p><span aria-hidden="true">!</span> <strong>${sites.length} ${sites.length === 1 ? "Standort ist" : "Standorte sind"} still</strong>
      (mehr als 60 % der Agenten gleichzeitig ohne Lebenszeichen). Statt Einzelalarmen gibt es je Standort einen Sammelalarm „Standort offline". <a href="#/rmm/alarme">Alarme öffnen</a></p>
    </div>`);
  }
  return parts.join("");
}

// RMM › Dashboard (Überblick #/rmm, Kunden #/rmm/kunden) steht seit dem Ninja-Umbau Welle 2 in
// rmm-dashboard-ui.js (Kopf und Reiter: rmm-fleet-ui.js). Die Kacheln des früheren Lagebilds sind Zeilen der
// Karte „Gerätegesundheit" (public/rmm-health-map.js), die Tabelle „Nach Kunden" ist #/rmm/kunden.
// Glocken-Links #/rmm?bedenkzeit=<id> landen weiter auf dem Überblick (Karte Bedenkzeit).

// Checks (#/rmm/checks): rmm-checks-ui.js (Formular statt JSON, Tiefe-Runde R5).

// --- Gruppen ----------------------------------------------------------------------------------
// Vergleiche auf Deutsch (der Server kennt die englischen Schlüssel, device-groups.js OPERATORS).
const GROUP_OPERATOR_LABELS = {
  equals: "ist gleich", not_equals: "ist nicht", contains: "enthält", less_than: "kleiner als",
  greater_than: "größer als", is_empty: "ist leer", older_than_minutes: "älter als (Minuten)",
};
// Ja/Nein-Felder (kind boolean, z. B. „Secure Boot an“): Auswahl ja/nein statt Freitext und nur die passenden
// Vergleiche (Nachzug rp, Befund F2 — „ja“ galt früher still als falsch). Gespeichert wird true/false; ältere Regeln
// mit „ja“, „an“, „1“ … zeigen dieselbe Auswahl (wie device-groups.js parseBool). Unlesbares bleibt „bitte wählen“,
// dann lehnt der Server das Speichern mit Grund ab statt still falsch zu suchen.
const GROUP_BOOL_WORDS = { ja: true, an: true, true: true, 1: true, nein: false, aus: false, false: false, 0: false };
function groupBoolValue(value) {
  const key = String(value === undefined || value === null ? "" : value).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(GROUP_BOOL_WORDS, key) ? GROUP_BOOL_WORDS[key] : null;
}
const isBoolField = (fields, field) => Boolean(fields && fields[field] && fields[field].kind === "boolean");
// Eine Regel als lesbarer Satz für die Tabelle: „Gerätetyp ist gleich Server und …".
function groupRulesText(rules, fields) {
  const all = (rules && rules.all) || [];
  if (!all.length) return "—";
  return all.map((r) => {
    const f = (fields && fields[r.field] && fields[r.field].label) || r.field;
    const op = GROUP_OPERATOR_LABELS[r.operator] || r.operator;
    const b = isBoolField(fields, r.field) || typeof r.value === "boolean" ? groupBoolValue(r.value) : null;
    const v = b === true ? "ja" : b === false ? "nein" : r.value === undefined ? "" : String(r.value);
    return r.operator === "is_empty" ? `${f} ${op}` : `${f} ${op} ${v}`;
  }).join(" und ");
}
function ruleValueHtml(isBool, value) {
  if (!isBool) return `<input class="rule-value" aria-label="Wert" value="${escapeHtml(value === undefined ? "" : String(value))}" placeholder="Wert">`;
  const b = groupBoolValue(value);
  return `<select class="rule-value" aria-label="Wert">${b === null ? '<option value="" selected>bitte wählen</option>' : ""}
      <option value="true"${b === true ? " selected" : ""}>ja</option><option value="false"${b === false ? " selected" : ""}>nein</option></select>`;
}
function ruleRowHtml(fields, operators, rule = {}, boolOperators = []) {
  const field = rule.field && fields[rule.field] ? rule.field : Object.keys(fields)[0];
  const isBool = isBoolField(fields, field);
  const ops = isBool && boolOperators.length ? operators.filter((o) => boolOperators.includes(o)) : operators;
  return `<div class="rule-row cluster">
    <select class="rule-field" aria-label="Feld">${Object.entries(fields).map(([k, f]) => `<option value="${k}" ${field === k ? "selected" : ""}>${escapeHtml(f.label)}</option>`).join("")}</select>
    <select class="rule-op" aria-label="Vergleich">${ops.map((o) => `<option value="${o}" ${rule.operator === o ? "selected" : ""}>${escapeHtml(GROUP_OPERATOR_LABELS[o] || o.replace(/_/g, " "))}</option>`).join("")}</select>
    ${ruleValueHtml(isBool, rule.value)}
    <button type="button" class="btn btn-ghost btn-sm rule-del" aria-label="Regel entfernen">×</button>
  </div>`;
}
function rulesFromForm(form) {
  const all = [...form.querySelectorAll(".rule-row")].map((r) => {
    const field = r.querySelector(".rule-field").value, operator = r.querySelector(".rule-op").value;
    let value = r.querySelector(".rule-value").value.trim();
    if (value === "true") value = true; else if (value === "false") value = false; else if (value !== "" && !Number.isNaN(Number(value)) && !/^\d+\.\d+\.\d+$/.test(value)) value = Number(value);
    return operator === "is_empty" ? { field, operator } : { field, operator, value };
  });
  return { all };
}

async function renderRmmGroups(groupId) {
  view.innerHTML = loadingHtml("Lädt Gruppen...");
  const [{ items, fields, operators, booleanOperators = [] }, { customers }] = await Promise.all([api("/api/rmm/groups"), api("/api/customers")]);
  setHeaderPath("Gruppen");
  const editable = can("rmm.checks.edit");
  const selected = groupId ? items.find((g) => String(g.id) === String(groupId)) : null;
  const members = selected ? await api(`/api/rmm/groups/${selected.id}/devices?limit=200`) : null;
  // Nutzermeldung 2026-09-29: Gruppen und Mitglieder standen als gequetschte Namenslisten in
  // zwei schmalen Karten, das Formular ohne Feldraster. Jetzt Tabellen (.data-table, Zeile öffnet
  // die Gruppe, ⋯ = Zeilenmenü) und die zentralen Formularfelder (.field, .field-row).
  const groupRows = items.map((g) => `<tr data-row-menu="">
      <td data-card="title" class="nowrap"><a class="row-link" href="#/rmm/gruppen/${g.id}"${selected && selected.id === g.id ? ' aria-current="true"' : ""}>${escapeHtml(g.name)}</a></td>
      <td data-card="meta" class="nowrap">${escapeHtml(g.customer_name || "alle Kunden")}</td>
      <td data-card="meta" class="group-rule">${escapeHtml(groupRulesText(g.rules, fields))}</td>
      <td class="row-menu-cell">${editable && window.stackRowMenu ? `${window.stackRowMenu.buttonHtml(`Aktionen für ${g.name}`)}<span data-row-actions hidden><button type="button" class="btn btn-danger btn-sm group-del" data-id="${g.id}" data-name="${escapeHtml(g.name)}">Löschen</button></span>` : ""}</td>
    </tr>`).join("");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Dynamische Gruppen</h1>
        <p class="measure muted">Eine Gruppe ist eine gespeicherte Regel über Inventar-, Messwert- und Agentenfelder.
          Sie wird bei jeder Abfrage neu ausgewertet — ein Gerät gehört dazu, sobald es die Regel erfüllt.</p></div>
    </div>
    <div class="stack">
      <section class="dash-card">
        <header class="dash-card-head"><h2>Gruppen</h2><span class="muted">${items.length}</span></header>
        ${items.length ? `<div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Gerätegruppen</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Gilt für</th><th scope="col">Regel</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
          <tbody>${groupRows}</tbody>
        </table></div>` : `<div class="empty-state"><h2>Noch keine Gruppe</h2><p>Lege unten eine Gruppe an, zum Beispiel „Alle Server“ mit der Regel Gerätetyp ist Server. Sie füllt sich von selbst, sobald ein Gerät passt.</p></div>`}
      </section>
      <section class="dash-card">
        <header class="dash-card-head"><h2>${selected ? escapeHtml(selected.name) : "Neue Gruppe"}</h2>${selected ? `<span class="muted">${members.total} ${members.total === 1 ? "Gerät" : "Geräte"}</span>` : ""}</header>
        ${editable ? `<form id="group-form" class="stack">
          <div class="field-row">
            <div class="field"><label for="g-name">Name</label><input id="g-name" name="name" required maxlength="120" value="${selected ? escapeHtml(selected.name) : ""}"></div>
            <div class="field"><label for="g-cust">Gilt für</label><select id="g-cust" name="customer_id" data-search><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}" ${selected && selected.customer_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
          </div>
          <fieldset class="field-group">
            <legend>Regeln (alle müssen zutreffen)</legend>
            <div id="rules">${((selected && selected.rules && selected.rules.all) || [{}]).map((r) => ruleRowHtml(fields, operators, r, booleanOperators)).join("")}</div>
            <button type="button" class="btn btn-ghost btn-sm" id="rule-add">+ Regel</button>
          </fieldset>
          <div class="cluster">
            <button type="button" class="btn btn-secondary" id="group-preview">Vorschau</button>
            <button type="submit" class="btn btn-primary">${selected ? "Speichern" : "Gruppe anlegen"}</button>
            ${selected ? `<a class="btn btn-ghost" href="#/rmm/gruppen">Neue Gruppe</a>` : ""}
          </div>
          <p class="m-0 muted" id="group-preview-out" role="status"></p>
        </form>` : selected ? `<p class="m-0">${escapeHtml(groupRulesText(selected.rules, fields))}</p>` : ""}
        ${selected ? `<div class="dash-subsection"><h3>Mitglieder</h3>${members.items.length ? `<div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Geräte in der Gruppe ${escapeHtml(selected.name)}</caption>
          <thead><tr><th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Betriebssystem</th></tr></thead>
          <tbody>${members.items.map((d) => `<tr>
            <td data-card="title"><a class="row-link" href="#/kunden/${d.customer_id}/geraete/${d.id}">${escapeHtml(d.name)}</a></td>
            <td data-card="meta">${escapeHtml(d.customer_name || "")}</td>
            <td data-card="meta">${d.os ? escapeHtml(d.os) : '<span class="muted">—</span>'}</td>
          </tr>`).join("")}</tbody>
        </table></div>${members.total > members.items.length ? `<p class="text-xs muted">Die ersten ${members.items.length} von ${members.total} Geräten.</p>` : ""}` : `<p class="muted">Kein Gerät erfüllt die Regel.</p>`}</div>` : ""}
      </section>
    </div>`;
  const form = document.getElementById("group-form");
  if (form) {
    const rules = document.getElementById("rules");
    const wireDel = () => rules.querySelectorAll(".rule-del").forEach((b) => (b.onclick = () => { if (rules.children.length > 1) b.closest(".rule-row").remove(); }));
    wireDel();
    document.getElementById("rule-add").addEventListener("click", () => { rules.insertAdjacentHTML("beforeend", ruleRowHtml(fields, operators, {}, booleanOperators)); wireDel(); });
    // Anderes Feld: Vergleiche und Wertfeld passend zur Art neu (Ja/Nein-Auswahl oder Freitext); was passt, bleibt stehen.
    rules.addEventListener("change", (e) => {
      const sel = e.target.closest(".rule-field");
      if (!sel) return;
      const row = sel.closest(".rule-row");
      const input = row.querySelector(".rule-value");
      const value = input.value;
      const wasBool = input.tagName === "SELECT";
      const keep = isBoolField(fields, sel.value) ? (groupBoolValue(value) === null ? undefined : value) : (wasBool ? undefined : value);
      row.insertAdjacentHTML("afterend", ruleRowHtml(fields, operators, { field: sel.value, operator: row.querySelector(".rule-op").value, value: keep }, booleanOperators));
      const fresh = row.nextElementSibling;
      row.remove();
      wireDel();
      fresh.querySelector(".rule-field").focus();
    });
    document.getElementById("group-preview").addEventListener("click", async () => {
      const out = document.getElementById("group-preview-out");
      try {
        const p = await api("/api/rmm/groups/preview", { method: "POST", body: JSON.stringify({ rules: rulesFromForm(form), customer_id: form.customer_id.value || null }) });
        out.textContent = `${p.total} Geräte betroffen${p.sample.length ? ": " + p.sample.map((d) => d.name).join(", ") + (p.total > p.sample.length ? " …" : "") : ""}`;
      } catch (err) { out.textContent = err.message; }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { name: form.name.value, rules: rulesFromForm(form), customer_id: form.customer_id.value || null };
      try {
        const saved = selected
          ? await api(`/api/rmm/groups/${selected.id}`, { method: "PATCH", body: JSON.stringify(body) })
          : await api("/api/rmm/groups", { method: "POST", body: JSON.stringify(body) });
        window.location.hash = `/rmm/gruppen/${saved.id}`;
        if (selected) await renderRmmGroups(saved.id);
        if (saved.heldJobs && saved.heldJobs.length) {
          stackDialog.notice(`Die Gruppe ist gespeichert. Weil Geräte dazugekommen sind, ${saved.heldJobs.length === 1 ? "wartet der Job" : "warten die Jobs"} ${saved.heldJobs.map((j) => `„${j.name}“`).join(", ")} in der Bedenkzeit. ${saved.heldJobs[0].message}`);
        }
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  }
  view.querySelectorAll(".group-del").forEach((b) => b.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Gruppe „${b.dataset.name}" löschen?`)) return;
    try { await api(`/api/rmm/groups/${b.dataset.id}`, { method: "DELETE" }); window.location.hash = "/rmm/gruppen"; await renderRmmGroups(null); }
    catch (err) { stackDialog.error(err.message); }
  }));
}

// Kompatibilitätsmatrix (Kap. 153): drei Versionen, vom Betreiber gepflegt. Aus ihr entsteht
// der Versionsstatus in der Agentenliste und in der Heartbeat-Antwort.
async function renderAgentVersions() {
  view.innerHTML = loadingHtml();
  const m = await api("/api/rmm/agent-versions");
  setHeaderPath(["RMM", "#/rmm"], "Agent-Versionen");
  const mayEdit = can("rmm.versions.edit");
  const field = (name, label, value, hint) => `
    <div class="field">
      <label for="ver-${name}">${label}</label>
      <input id="ver-${name}" name="${name}" type="text" inputmode="numeric" pattern="\\d+\\.\\d+\\.\\d+" placeholder="z. B. 2.0.0" value="${escapeHtml(value || "")}"${mayEdit ? "" : " readonly"}>
      <span class="hint">${hint}</span>
    </div>`;
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Agent-Versionen</h1>
        <p class="measure muted">Welche Agent-Version als aktuell, empfohlen und mindestens gilt, und welche Releases die Agenten selbst einspielen.</p></div>
    </div>
    <section class="card">
      <h2 class="mt-0">Versionsgrenzen</h2>
      <form id="ver-form" class="form-grid">
        ${field("current_version", "Aktuelle Version", m.current_version, "Was heute gebaut wird. Agenten darunter zeigen „Update verfügbar“.")}
        ${field("recommended_version", "Empfohlene Version", m.recommended_version, "Ab hier gilt ein Agent als in Ordnung; darunter „veraltet“.")}
        ${field("minimum_version", "Mindestversion", m.minimum_version, "Darunter „nicht unterstützt“ — Pflichtfeld.")}
        <div class="cluster">
          <button type="submit" class="btn btn-primary" ${mayEdit ? "" : "disabled"}>Speichern</button>
          ${mayEdit ? "" : `<span class="text-xs muted">Nur lesbar: zum Ändern fehlt das Recht „Agent-Versionen verwalten“.</span>`}
          <span class="text-xs muted">${m.updated_by ? `Zuletzt ${window.stackFormat.dateTime(m.updated_at)} · ${escapeHtml(rmmAuthorName(m.updated_by))}` : ""}</span>
        </div>
      </form>
    </section>
    <div id="agent-releases"></div>`;
  // Selbstupdate (rmm-patches-ui.js)
  mountAgentReleases(document.getElementById("agent-releases"));
  document.getElementById("ver-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api("/api/rmm/agent-versions", { method: "PUT", body: JSON.stringify(Object.fromEntries(f)) });
      await renderAgentVersions();
    } catch (err) {
      stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
    }
  });
}

// Befund 4: eine Wiederanmeldung auf eine Identität, die gerade noch produktiv ist, tauscht das
// Credential nicht mehr still aus, sondern landet hier. Das ist der Rechnertausch mit gleicher
// Hardware-Identität — er soll möglich bleiben, aber nicht unbemerkt passieren. Ganz oben und
// in Warnfarbe, weil die Alternative wäre, dass jemand sich gerade als ein fremdes Gerät ausgibt.
function reenrollmentsSectionHtml(items) {
  if (!items || items.length === 0) return "";
  const mayDecide = can("rmm.agent.link");
  return `<section class="dash-card is-danger-edge">
    <header class="dash-card-head">
      <h2>${items.length} ${items.length === 1 ? "Neuanmeldung wartet" : "Neuanmeldungen warten"} auf Freigabe</h2>
    </header>
    <p class="mt-0 mb-4 mx-0 text-sm measure muted">
      Ein Rechner hat sich mit der Identität eines Agenten angemeldet, der sich noch meldet.
      Das ist der normale Fall nach einem Neuaufsetzen oder Hardwaretausch — solange bis jemand
      freigibt, behält aber der bisherige Agent seinen Zugang. Gib nur frei, wenn du
      weißt, dass dieser Rechner neu aufgesetzt oder ersetzt wurde.
    </p>
    <ul class="rel-list">
      ${items
        .map((r) => {
          const seen = r.last_seen_at
            ? `bisheriger Agent zuletzt ${relativeTimeDe(Date.now() - new Date(r.last_seen_at).getTime())}`
            : "bisheriger Agent hat sich nie gemeldet";
          const facts = [r.device_name || "ohne Gerät", r.location_name, r.ip_address, r.agent_version]
            .map((x) => String(x || "").trim())
            .filter(Boolean);
          return `<li class="gap-3 flex-wrap rel-item">
            <strong>${escapeHtml(r.hostname)}</strong>
            <span class="text-xs muted">
              ${escapeHtml(facts.join(" · "))} · ${escapeHtml(seen)} · Anfrage von ${escapeHtml(r.source_ip || "unbekannt")}
              am ${window.stackFormat.dateTime(r.requested_at)}
            </span>
            ${
              mayDecide
                ? `<span class="cluster ml-auto">
                     <button type="button" class="btn btn-primary btn-sm reenroll-approve-btn"
                             data-id="${r.id}" data-name="${escapeHtml(r.hostname)}">Freigeben</button>
                     <button type="button" class="btn btn-ghost btn-sm reenroll-reject-btn"
                             data-id="${r.id}" data-name="${escapeHtml(r.hostname)}">Ablehnen</button>
                   </span>`
                : `<span class="ml-auto text-xs muted">Zum Entscheiden fehlt das Recht.</span>`
            }
          </li>`;
        })
        .join("")}
    </ul>
  </section>`;
}

function unlinkedAgentRowHtml(agent, devices) {
  // Vorschlagsreihenfolge: das Geraet mit dem aehnlichsten Namen ganz oben, weil das in der
  // Praxis fast immer das richtige ist.
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const host = norm(agent.hostname);
  const sorted = [...devices].sort((a, b) => {
    const sa = norm(a.name) === host ? 0 : norm(a.name).includes(host) || host.includes(norm(a.name)) ? 1 : 2;
    const sb = norm(b.name) === host ? 0 : norm(b.name).includes(host) || host.includes(norm(b.name)) ? 1 : 2;
    return sa - sb || a.name.localeCompare(b.name, "de");
  });

  // Was der Agent von sich aus mitgeteilt hat. Steht hier, damit man entscheiden kann, ohne
  // erst woanders nachzusehen — und damit sichtbar ist, was in einem neu angelegten Geraet
  // stehen wird.
  const facts = [agent.device_type, agent.os, agent.ip_address, agent.mac_address]
    .map((x) => String(x || "").trim())
    .filter(Boolean);

  return `<li class="unlinked-agent">
    <div class="unlinked-head">
      <strong>${escapeHtml(agent.hostname)}</strong>
      ${facts.length ? `<span class="muted">${escapeHtml(facts.join(" · "))}</span>` : ""}
      ${agent.conflict_device_name ? `<span class="muted">Passt zu „${escapeHtml(agent.conflict_device_name)}“ — dort hängt schon ein aktiver Agent. Zuordnen bietet „Ersetzen“ an.</span>` : ""}
    </div>
    <div class="unlinked-actions">
      ${!can("rmm.agent.link") ? `<span class="text-xs muted">Zum Zuordnen fehlt das Recht.</span>` : `
      <select class="agent-link-select" data-agent-id="${agent.id}" aria-label="Gerät für ${escapeHtml(agent.hostname)}">
        <option value="">Vorhandenem Gerät zuordnen …</option>
        ${sorted
          .map(
            (d) =>
              `<option value="${d.id}"${d.id === agent.link_conflict_device_id ? " selected" : ""}>${escapeHtml(d.name)}${
                d.location_name ? ` — ${escapeHtml(d.location_name)}` : ""
              }</option>`
          )
          .join("")}
      </select>
      <button type="button" class="btn btn-ghost btn-sm agent-link-btn" data-agent-id="${agent.id}">Zuordnen</button>
      <span class="unlinked-or">oder</span>
      <button type="button" class="btn btn-primary btn-sm agent-create-btn"
              data-agent-id="${agent.id}" data-name="${escapeHtml(agent.hostname)}">Als neues Gerät anlegen</button>`}
    </div>
  </li>`;
}


// --- Zustand eines Agenten (Kap. 120/153) ------------------------------------------------------
//
// Im Dienst-Modus zählt der Heartbeat (alle 60 s), sonst der letzte Kontakt der geplanten
// Aufgabe (alle 5 min). Text UND Farbe — nie nur der Punkt.
function agentContact(agent) {
  if (agent.status === "revoked") return { dot: "is-never", label: "gesperrt" };
  // Seit der sauberen Deinstallation (AP-5, RMM-Agent 2026-09-22) meldet sich ein Agent beim
  // Abbau selbst ab und landet auf 'disabled'. Das ist der Normalfall dieses Status und heißt
  // „abgemeldet", nicht „deaktiviert" — ein von Hand deaktivierter Agent ist die Ausnahme.
  if (agent.status === "disabled") return { dot: "is-never", label: "abgemeldet (deinstalliert)" };
  const stamp = agent.service_mode && agent.last_heartbeat_at ? agent.last_heartbeat_at : agent.last_seen_at;
  if (!stamp) return { dot: "is-never", label: "noch nie gemeldet" };
  const ageMin = (Date.now() - new Date(stamp).getTime()) / 60000;
  const onlineLimit = agent.service_mode ? 3 : DEVICE_ONLINE_MINUTES;
  // P0-5: ein neuer Agent, der auf Freigabe wartet, steht mit genau diesem Wort in der Liste.
  const held = agent.approval_pending_at ? " (wartet auf Freigabe)" : agent.status === "quarantined" ? " (Quarantäne)" : "";
  if (ageMin <= onlineLimit) return { dot: "st-ok", label: `Online${held}` };
  if (ageMin <= 24 * 60) return { dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMin * 60000)}${held}` };
  return { dot: "is-never", label: `Offline seit ${relativeTimeDe(ageMin * 60000).replace(/^vor /, "")}` };
}

const VERSION_STATUS_LABELS = {
  update_available: { text: "Update verfügbar", cls: "" },
  outdated: { text: "veraltet", cls: "st-warn" },
  unsupported: { text: "nicht unterstützt", cls: "st-crit" },
};
// Seit Agent 2.7: was der Agent dieser Version kann (Server: command-state.js agentFeatures). Nur
// ein kurzer Satz unter der Version; die volle Liste steht im Tooltip.
function agentFeaturesHtml(agent) {
  const f = agent.features;
  if (!f || !f.version) return "";
  if (f.cancel || f.uninstall) {
    return `<br><span class="text-xs muted" title="${escapeHtml(f.list.join(" · "))}">${f.knownTypes} Befehlsarten · kann abbrechen und sich deinstallieren</span>`;
  }
  return `<br><span class="text-xs muted" title="Laufende Befehle abbrechen, Deinstallation per Befehl, Postausgang mit Retry-After: ab Agent 2.7">${f.knownTypes} Befehlsarten · ohne Abbruch/Deinstallation (ab 2.7)</span>`;
}
function versionBadgeHtml(agent) {
  const v = VERSION_STATUS_LABELS[agent.version_status];
  return `${escapeHtml(agent.agent_version || "—")}${v ? ` <span class="badge ${v.cls}">${v.text}</span>` : ""}${agentFeaturesHtml(agent)}`;
}

// Die Knöpfe je Agent — nur, was der Server auch erlauben würde (can() ist Kosmetik, entscheiden
// tut die Route). Befehle, die den Dienst brauchen, gibt es erst ab Agent 2.0 im Dienst-Modus.
function agentActionsHtml(agent) {
  if (agent.status === "revoked") return "";
  const b = [];
  const cmd = (type, label, extra = "") =>
    `<button type="button" class="btn btn-ghost btn-sm agent-cmd-btn" data-agent-id="${agent.id}" data-type="${type}"
             data-name="${escapeHtml(agent.hostname)}" ${extra}>${label}</button>`;
  if (agent.status === "active") {
    if (can("rmm.command.inventory")) { b.push(cmd("RUN_INVENTORY", "Inventar jetzt")); b.push(cmd("RUN_METRICS", "Messwerte jetzt")); }
    if (agent.service_mode && can("rmm.command.service")) b.push(cmd("RESTART_SERVICE", "Dienst neu starten…"));
    // Neustart (sofort oder mit Rückfrage) nur im Werkzeug „Benutzer › Neustart“ (Inventar 2 N4).
  }
  // Wartende Agenten gibt die Hinweisleiste über Kunde › Geräte frei (approveAgents) — hier kein
  // zweiter Freigeben-Knopf.
  if (can("rmm.agent.quarantine") && !agent.approval_pending_at) {
    b.push(`<button type="button" class="btn btn-ghost btn-sm agent-quarantine-btn" data-agent-id="${agent.id}"
              data-on="${agent.status === "quarantined" ? "0" : "1"}" data-name="${escapeHtml(agent.hostname)}">
              ${agent.status === "quarantined" ? "Quarantäne aufheben" : "Quarantäne"}</button>`);
  }
  if (can("rmm.agent.revoke")) {
    b.push(`<button type="button" class="btn btn-ghost btn-sm agent-revoke-btn" data-agent-id="${agent.id}"
              data-name="${escapeHtml(agent.hostname)}">Sperren</button>`);
  }
  // Agent 2.7: Deinstallation per Befehl (eigenes Recht, Bestätigung mit dem Rechnernamen).
  if (agent.status === "active" && agent.service_mode && agent.features?.uninstall && can("rmm.agent.uninstall")) {
    b.push(`<button type="button" class="btn btn-danger btn-sm agent-uninstall-btn" data-agent-id="${agent.id}"
              data-name="${escapeHtml(agent.hostname)}">Deinstallieren…</button>`);
  }
  // Nur Lesen (kein einziger Aktionsknopf oben): dieselbe Ansicht, ehrlich beschriftet; Abbrechen-Knöpfe
  // in der Liste erscheinen ohnehin nur mit dem Befehlsrecht (commandHistoryHtml).
  const historyLabel = b.length === 0 ? "Befehle ansehen" : "Befehle";
  b.push(`<button type="button" class="btn btn-ghost btn-sm agent-history-btn" data-agent-id="${agent.id}"
            aria-expanded="false">${historyLabel}${agent.open_commands ? ` (${agent.open_commands} offen)` : ""}</button>`);
  return `<div class="agent-actions">${b.join("")}</div>`;
}

const COMMAND_STATUS_LABELS = {
  awaiting_signature: "wartet auf Signatur", held: "gehalten (Bedenkzeit)", queued: "wartet", delivered: "zugestellt", running: "läuft",
  success: "erledigt", failed: "fehlgeschlagen", warning: "Warnung", expired: "abgelaufen", cancelled: "abgebrochen",
};
// features (Agent 2.7): zugestellte und laufende Befehle lassen sich dann ebenfalls abbrechen.
function commandHistoryHtml(items, types, features) {
  if (items.length === 0) return `<p class="m-0 text-sm muted">Noch keine Befehle.</p>`;
  return `<ul class="cmd-list">${items
    .map((c) => {
      const label = (types && types[c.type] && types[c.type].label) || c.type;
      const params = c.params && Object.keys(c.params).length ? ` ${escapeHtml(JSON.stringify(c.params))}` : "";
      const perm = (types && types[c.type] && types[c.type].permission) || "rmm.command.inventory";
      const inFlight = (c.status === "delivered" || c.status === "running") && features && features.cancel
        && c.type !== "CANCEL_COMMAND" && c.type !== "UNINSTALL_AGENT";
      // Bedenkzeit (rmm-hold-ui.js): gehalten = Zeichen + Wort + Restzeit, abbrechbar wie „wartet".
      // Signierte Befehle (Paket H2): „wartet auf Signatur“ ebenso abbrechbar; Signatur und Ergebnis des Geräts als Wort.
      const open = c.status === "queued" || c.status === "held" || c.status === "awaiting_signature" || inFlight;
      const signature = window.dokuSigning ? window.dokuSigning.commandSignatureHtml(c.signature_info) : "";
      return `<li class="cmd-row cmd-${escapeHtml(c.status)}">
        <span class="cmd-type">${escapeHtml(label)}${params}</span>
        <span class="cmd-status">${c.status === "held" ? holdBadgeHtml(c.hold_until) : COMMAND_STATUS_LABELS[c.status] || escapeHtml(c.status)}${
          Number.isInteger(c.exit_code) && c.status !== "success" ? ` (Exit ${c.exit_code})` : ""}</span>
        <span class="muted cmd-meta">${window.stackFormat.dateTimeSeconds(c.created_at)} · ${escapeHtml(c.created_by || "")}</span>
        ${signature}
        ${c.output ? `<span class="cmd-output mono">${escapeHtml(c.output.slice(0, 300))}</span>` : ""}
        ${open && can(perm) ? `<button type="button" class="btn btn-ghost btn-sm cmd-cancel-btn" data-id="${c.id}" data-running="${inFlight ? "1" : "0"}">Abbrechen</button>` : ""}
      </li>`;
    })
    .join("")}</ul>`;
}

function agentPanelHtml(customerId, agent) {
  const st = agentContact(agent);
  const revoked = agent.status === "revoked";
  return `<div class="agent-panel${revoked ? " agent-revoked" : ""}" data-agent-row="${agent.id}">
    <dl class="facts-grid agent-facts">
      <div><dt>Rechner</dt><dd>${escapeHtml(agent.hostname)}${agent.service_mode ? ` <span class="muted" title="Läuft als Dienst (Agent 2.0)">· Dienst</span>` : ""}</dd></div>
      <div><dt>Standort</dt><dd>${escapeHtml(agent.location_name || "—")}</dd></div>
      <div><dt>Version</dt><dd>${versionBadgeHtml(agent)}</dd></div>
      <div><dt>Zustand</dt><dd><span class="dev-status"><span class="dot ${st.dot}" aria-hidden="true"></span>${escapeHtml(st.label)}</span>${
        agent.heartbeat_state === "pending_reboot" ? ` <span class="muted">· Neustart ausstehend</span>` : ""}</dd></div>
    </dl>
    ${agentActionsHtml(agent)}
    <div class="agent-history-row hidden" data-history-for="${agent.id}"><div></div></div>
  </div>`;
}

function uploadRowHtml(customerId, upload) {
  const parts = [
    upload.n_computers ? `${upload.n_computers} Computer` : "",
    upload.n_users ? `${upload.n_users} Benutzer` : "",
    upload.n_vms ? `${upload.n_vms} VMs` : "",
    upload.n_printers ? `${upload.n_printers} Drucker` : "",
  ].filter(Boolean);

  return `<li class="gap-3 flex-wrap rel-item">
    <strong>${escapeHtml(upload.source_host)}</strong>
    <span class="text-xs muted">
      ${window.stackFormat.dateTime(upload.received_at)}${parts.length ? " · " + escapeHtml(parts.join(" · ")) : ""}
    </span>
    ${meState.canWrite ? `<span class="cluster ml-auto">
      <button type="button" class="btn btn-primary btn-sm upload-review-btn" data-id="${upload.id}">Prüfen</button>
      <button type="button" class="btn btn-ghost btn-sm upload-discard-btn" data-id="${upload.id}"
              data-name="${escapeHtml(upload.source_host)}">Verwerfen</button>
    </span>` : ""}
  </li>`;
}

// Agent-Aktionen (Abschluss-Fixrunde): Befehle, Quarantäne, Sperren, Deinstallieren, Befehlsverlauf
// am Gerät (Geräteseite bzw. „nur Agent"-Detail, Block „Agent"); Neuanmeldungen und eingegangenes
// Inventar in der Hinweisleiste über Kunde › Geräte. `root` = der Block, der gerade gezeichnet wurde
// (nie doppelt verdrahten).
function wireAgentsView(customerId, reload, root = view) {
  const decideReenroll = (btn, decision, question, confirmLabel) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(question(btn.dataset.name), { title: "Neuanmeldung", confirmLabel })) return;
      btn.disabled = true;
      try {
        await api(`/api/agent-reenrollments/${btn.dataset.id}/decide`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Entscheidung fehlgeschlagen");
      }
    });
  };
  root.querySelectorAll(".reenroll-approve-btn").forEach((btn) =>
    decideReenroll(btn, "approve", (n) =>
      `Neuanmeldung von „${n}“ freigeben?\n\nDer bisherige Zugang dieses Agenten wird damit ungültig; der neu angemeldete Rechner übernimmt ihn.`, "Freigeben")
  );
  root.querySelectorAll(".reenroll-reject-btn").forEach((btn) =>
    decideReenroll(btn, "reject", (n) =>
      `Neuanmeldung von „${n}“ ablehnen?\n\nDer bisherige Agent behält seinen Zugang. Der anfragende Rechner bekommt keinen.`, "Ablehnen")
  );

  root.querySelectorAll(".agent-revoke-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Agent „${btn.dataset.name}" sperren?\n\nDas Credential wird sofort ungültig (beim Kunden mit Bedenkzeit erst nach deren Ablauf). Das Gerät meldet sich dann nicht mehr, bis es neu registriert wird.`)) return;
      try {
        rmmHoldNotice(await api(`/api/agents/${btn.dataset.agentId}/revoke`, { method: "POST" }));
      } catch (err) {
        stackDialog.error(err.message || "Sperren fehlgeschlagen.");
      }
      await reload();
    });
  });

  // Befehle (Kap. 19): jeder Klick ist ein Eintrag in der Warteschlange, der Agent holt ihn beim
  // nächsten Poll. Dienst neu starten fragt den Dienstnamen ab, alles andere geht sofort.
  root.querySelectorAll(".agent-cmd-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const type = btn.dataset.type;
      const params = {};
      if (type === "RESTART_SERVICE") {
        const name = await stackDialog.prompt(`Welcher Dienst auf „${btn.dataset.name}" soll neu gestartet werden? (Dienstname, z. B. Spooler)`, { title: "Dienst neu starten", confirmLabel: "Neu starten" });
        if (!name) return;
        params.service = name.trim();
      }
      btn.disabled = true;
      try {
        rmmHoldNotice(await api(`/api/agents/${btn.dataset.agentId}/commands`, { method: "POST", body: JSON.stringify({ type, params }) }));
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Befehl konnte nicht eingereiht werden.");
      }
    });
  });

  // Agent 2.7: Deinstallation per Befehl. Bestätigung mit dem Rechnernamen — der Agent prüft ihn
  // noch einmal gegen seinen eigenen und entfernt sonst nichts.
  root.querySelectorAll(".agent-uninstall-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const name = btn.dataset.name;
      const typed = await stackDialog.prompt(
        `Den Agenten auf „${name}“ vollständig entfernen?\n\nDienst, geplante Aufgaben, Registry-Einträge, Credential und Programmdateien werden gelöscht; danach meldet sich der Agent ab. Das Gerät bleibt in der Dokumentation. Zurück geht es nur mit einer neuen Installation.\n\nZur Bestätigung den Rechnernamen eingeben:`,
        { title: "Agent deinstallieren", confirmLabel: "Deinstallieren", value: "" });
      if (!typed) return;
      btn.disabled = true;
      try {
        const r = await api(`/api/agents/${btn.dataset.agentId}/uninstall`, { method: "POST", body: JSON.stringify({ confirm: typed.trim() }) });
        if (!rmmHoldNotice(r)) stackDialog.notice(`Deinstallation angefordert. „${name}“ entfernt den Agenten, sobald er den Befehl abholt, und meldet sich danach ab.`);
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Deinstallation konnte nicht angefordert werden.");
      }
    });
  });

  root.querySelectorAll(".agent-quarantine-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const on = btn.dataset.on === "1";
      if (on && !await stackDialog.confirm(`„${btn.dataset.name}" in Quarantäne?\n\nDas Gerät meldet weiter Zustand und Inventar, führt aber keine Befehle mehr aus.`)) return;
      try {
        await api(`/api/agents/${btn.dataset.agentId}/quarantine`, { method: "POST", body: JSON.stringify({ quarantined: on }) });
        await reload();
      } catch (err) {
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      }
    });
  });

  root.querySelectorAll(".agent-history-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.agentId;
      const row = root.querySelector(`.agent-history-row[data-history-for="${id}"]`);
      if (!row) return;
      const open = btn.getAttribute("aria-expanded") === "true";
      if (open) { row.classList.add("hidden"); btn.setAttribute("aria-expanded", "false"); return; }
      row.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
      row.firstElementChild.innerHTML = loadingHtml("Lädt Befehle...");
      const { items, types, features } = await api(`/api/agents/${id}/commands?limit=10`);
      row.firstElementChild.innerHTML = commandHistoryHtml(items, types, features);
      row.querySelectorAll(".cmd-cancel-btn").forEach((c) =>
        c.addEventListener("click", async () => {
          // Laufend (Agent 2.7): der Agent beendet den Prozessbaum — das ist nicht umkehrbar.
          if (c.dataset.running === "1" && !await stackDialog.confirm(
            "Den laufenden Befehl abbrechen?\n\nDer Agent beendet alle Prozesse, die der Befehl gestartet hat. Was bis dahin geändert wurde, bleibt geändert.",
            { title: "Befehl abbrechen", confirmLabel: "Befehl abbrechen", cancelLabel: "Weiterlaufen lassen", danger: true })) return;
          c.disabled = true;
          try {
            const r = await api(`/api/commands/${c.dataset.id}/cancel`, { method: "POST" });
            if (r && r.cancelRequested) stackDialog.notice("Abbruch an den Agenten geschickt. Der Befehl steht gleich auf „abgebrochen“.");
            await reload();
          } catch (err) {
            c.disabled = false;
            stackDialog.error(err.message || "Abbrechen fehlgeschlagen.");
          }
        })
      );
    });
  });

  root.querySelectorAll(".upload-discard-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Eingegangenes Inventar von „${btn.dataset.name}" verwerfen?`)) return;
      try {
        await api(`/api/inventory-uploads/${btn.dataset.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: "discarded" }),
        });
      } catch (err) {
        await stackDialog.error(err.message || "Das Inventar konnte nicht verworfen werden.");
        return;
      }
      await reload();
    });
  });

  root.querySelectorAll(".upload-review-btn").forEach((btn) => {
    btn.addEventListener("click", () => openUploadReview(customerId, btn.dataset.id, reload));
  });
}

// Das eingegangene Inventar durch dieselbe Prüfstrecke schicken, die auch eine hochgeladene Datei
// nimmt — der Server wertet es mit derselben Funktion aus (buildWindowsImportPreview).
async function openUploadReview(customerId, uploadId, onDone) {
  let preview;
  try {
    preview = await api(`/api/customers/${customerId}/inventory-uploads/${uploadId}/preview`, { method: "POST" });
  } catch (err) {
    stackDialog.error(err.message || "Das eingegangene Inventar ist nicht lesbar.");
    return;
  }

  const lines = [
    `Server: ${preview.server.name}${preview.serverExisting ? " (bereits dokumentiert)" : " (neu)"}`,
    `Benutzer: ${preview.users.length}`,
    `Computer: ${preview.computers.length}`,
    preview.network.domaene ? `Domäne: ${preview.network.domaene}` : "",
  ].filter(Boolean);

  // Bewusst als Zusammenfassung mit Weiterleitung in den vorhandenen Import und nicht als zweiter,
  // eigener Übernahmedialog: der Import kann das alles schon, inklusive Konfliktauswahl. Ein
  // paralleler Weg dafür würde beim ersten Unterschied auseinanderlaufen.
  const ok = await stackDialog.confirm(
    `${lines.join("\n")}\n\n` +
      `Zum Übernehmen den Import öffnen. Danach kann dieser Eingang als geprüft abgehakt werden.\n\n` +
      `Jetzt als geprüft markieren?`,
    { title: "Eingegangenes Inventar", confirmLabel: "Als geprüft markieren" }
  );
  if (!ok) return;

  await api(`/api/inventory-uploads/${uploadId}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "reviewed" }),
  });
  await onDone();
}

// Hinweisleiste über jedem Installationsdownload. Wortlaut aus dem Sicherheitsbericht
// 2026-09-22, Abschnitt 6 („Für die Oberfläche"). Die MSI mit Token bleibt erreichbar — sie zu
// entfernen ist eine Eigentümerentscheidung, nicht die dieses Umbaus; sie steht nur nicht mehr
// als erster Weg da (Paket-Weg ist der Standardknopf).
function agentDownloadWarnungHtml() {
  return `<div class="agent-warnleiste" role="note">
    <p><strong>Diese Installationsdatei ist nicht digital signiert.</strong> Windows zeigt beim Start
    eine SmartScreen-Warnung; der Kunde kann die Herkunft der Datei nicht prüfen.</p>
    <p>Der Dateiname enthält den Zugangsschlüssel dieses Standorts (30 Tage gültig) — die Datei nach
    dem Rollout löschen bzw. von der Freigabe entfernen.</p>
    <p class="muted">Reifegrad: Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite.</p>
  </div>`;
}

function enrollTokenListHtml(tokens) {
  if (tokens.length === 0) {
    return `<p class="m-0 text-sm muted">
      Noch kein Token ausgestellt. Ohne einen kann sich kein Gerät registrieren.
    </p>`;
  }
  const now = Date.now();
  return `<ul class="token-list">${tokens
    .map((t) => {
      const expired = t.expired === true || (t.expires_at && new Date(t.expires_at).getTime() < now);
      const dead = t.revoked_at || !t.enabled || expired;
      const uses = t.max_uses ? `${t.use_count} / ${t.max_uses}` : `${t.use_count}`;
      // Restzeit als Wort (Paket H1): der Server rechnet sie nach Berliner Kalendertag
      // (lib/enrollment-expiry.js) — „läuft ab in 12 Tagen“, „läuft morgen ab“, „läuft heute ab“.
      const until = t.expires_at ? window.stackFormat.date(t.expires_at) : "";
      const note = t.revoked_at ? "widerrufen" : expired ? "abgelaufen" : t.expiry_word
        ? `${t.expiry_word} (${until})`
        : t.expires_at ? `bis ${until}` : "ohne Ablauf";
      // Befund 3: ein Token ohne Ablauf ist genau das, was man sehen soll. Seit Migration 068 gibt es
      // keinen mehr (expires_at Pflicht) — das Abzeichen bleibt als Rückfall für alte Antworten.
      const noExpiry = !t.revoked_at && !expired && !t.expires_at;
      // In den letzten sieben Tagen als Abzeichen mit Wort: danach lehnt der Server neue Installationen ab.
      const endingSoon = !dead && Number.isInteger(t.days_left) && t.days_left <= 7 && t.expiry_word;
      // Der Standort steht nur da, wenn er etwas hinzufuegt. Ein Token wird meist nach seinem
      // Standort benannt — dann stand "Laichingen Laichingen" nebeneinander und las sich wie ein
      // Fehler statt wie zwei Angaben.
      const place = t.location_name && t.location_name !== t.name ? t.location_name : null;
      return `<li class="token-row${dead ? " is-dead" : ""}">
        <span class="token-name">${escapeHtml(t.name)}</span>
        ${place ? `<span class="badge">${escapeHtml(place)}</span>` : ""}
        ${noExpiry ? `<span class="badge st-warn" title="Dieser Zugang läuft nie ab">ohne Ablauf</span>` : ""}
        ${endingSoon ? `<span class="badge st-warn" title="Danach lehnt der Server neue Installationen mit diesem Zugang ab">! ${escapeHtml(t.expiry_word)}</span>` : ""}
        ${
          dead
            ? ""
            : `<span class="token-actions">
                 ${
                   t.package_available === false
                     ? `<button type="button" class="btn btn-primary btn-sm" disabled title="${escapeHtml(t.package_reason || "Kein Paket verfügbar.")}">Paket</button>
                 <button type="button" class="btn btn-ghost btn-sm" disabled title="${escapeHtml(t.package_reason || "Kein Skript verfügbar.")}">nur Skript</button>
                 <span class="token-meta" role="note">Kein Paket: ${escapeHtml(t.package_reason || "Token neu ausstellen.")}</span>`
                     : `<a class="btn btn-primary btn-sm" href="/api/enrollment-profiles/${t.id}/package" download>Paket</a>
                 <a class="btn btn-ghost btn-sm" href="/api/enrollment-profiles/${t.id}/script" download>nur Skript</a>`
                 }
                 <button type="button" class="btn btn-ghost btn-sm token-revoke-btn"
                         data-id="${t.id}" data-name="${escapeHtml(t.name)}">Widerrufen</button>
                 ${
                   t.agent_count > 0
                     ? `<button type="button" class="btn btn-ghost btn-sm token-revoke-agents-btn"
                             data-id="${t.id}" data-name="${escapeHtml(t.name)}">Agenten sperren</button>`
                     : ""
                 }
                 ${t.purpose === "recovery" ? "" : `<button type="button" class="btn btn-ghost btn-sm token-approve-mode-btn"
                         data-id="${t.id}" data-auto="${t.auto_approve ? "1" : "0"}" data-name="${escapeHtml(t.name)}">${t.auto_approve ? "Freigabe verlangen" : "Sofort aktivieren"}</button>`}
               </span>`
        }
        ${t.purpose === "recovery" ? "" : `<button type="button" class="btn btn-ghost btn-sm token-leaked-btn" data-id="${t.id}" data-name="${escapeHtml(t.name)}">Token geleakt …</button>`}
        ${!dead && t.auto_approve && t.purpose !== "recovery" ? `<span class="badge st-warn" title="Jedes Gerät mit diesem Token ist sofort aktiv">! Neue Agents sofort aktiv — Freigabe empfohlen</span>` : ""}
        <span class="token-meta">${escapeHtml(note)} · ${uses} verwendet · ${t.agent_count} Agent(en)
          · neue Agenten: ${t.auto_approve ? "sofort aktiv" : "<strong>warten auf Freigabe</strong>"}
          · ${t.enrolled_24h || 0} in 24 h${t.pending ? ` · <strong>${t.pending} wartend</strong>` : ""}${t.rejected_429 ? ` · ${t.rejected_429}× abgewiesen (Ratengrenze)` : ""}</span>
      </li>`;
    })
    .join("")}</ul>`;
}
