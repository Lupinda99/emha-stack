// Eingangs-Postfächer und Routing-Regeln in der Verwaltung „E-Mail-Eingang" (Paket Mehrere
// Postfächer, 2026-09-30) sowie der einklappbare Zitat-/Signaturteil in Ticketakte und Kommentaren.
//
// Wird VOR app.js geladen und definiert nur Funktionen; Helfer aus app.js (api, view, field,
// openDialog, wireDialogForm, escapeHtml, customerOptionsHtml, teamOptionsHtml, loadCustomers,
// loadTeams, rowMenuButtonHtml, wireMaskedFields, fmtDate, flash, render, PRIORITY_LABELS …) werden
// erst beim Aufruf gebraucht. Server: /api/settings/mailboxes und /api/settings/mail-rules
// (server.js, lib/mailboxes.js). Passwörter kommen nie vom Server zurück: das Feld bleibt leer und
// zeigt „gespeichert"; leer lassen heißt unverändert.

/* eslint-disable no-unused-vars */

// Abgetrennter Teil einer Mail (Signatur, zitierter Vorgänger): eingeklappt, das Original bleibt am
// Ticket vollständig erhalten.
function foldedTextHtml(text) {
  return `<details class="fold quote-fold"><summary>Zitat und Signatur anzeigen</summary><div class="comment-body">${escapeHtml(text)}</div></details>`;
}

let mailboxData = null;
let mailboxCategories = [];

const MAILBOX_KIND_LABELS = { imap: "IMAP-Postfach", central: "Zentraler Konnektor" };

function mailboxStateHtml(m) {
  const parts = [m.active ? '<span class="st-text st-ok">✓ aktiv</span>' : '<span class="st-text st-none">– inaktiv</span>'];
  const line = (label, r) => (r ? `<div class="text-xs ${r.ok ? "" : "st-text st-crit"}">${r.ok ? "✓" : "✕"} ${label} ${escapeHtml(fmtDate(r.at))}: ${escapeHtml(r.text)}</div>` : "");
  if (m.kind === "imap") parts.push(m.lastPoll ? line("Abruf", m.lastPoll) : `<div class="muted text-xs">${m.active ? "Noch kein Abruf" : "Wird nicht abgerufen"}</div>`);
  parts.push(m.lastCheck ? line("Prüfung", m.lastCheck) : '<div class="muted text-xs">Noch nicht geprüft</div>');
  return parts.join("");
}

function mailboxDefaultsText(m) {
  const bits = [];
  if (m.teamName) bits.push(m.teamName);
  if (m.defaultCategory) bits.push(m.defaultCategory);
  if (m.defaultPriority) bits.push(PRIORITY_LABELS[m.defaultPriority] || m.defaultPriority);
  return bits.length ? bits.join(" · ") : "—";
}

function mailboxesSectionHtml(d) {
  const c = d.central;
  const central = c.envBlocked
    ? "Ein eigenes Konto, das die Administration auf dem Server eingerichtet hat, belegt den zentralen Eingang."
    : !c.configured
      ? "Der zentrale Konnektor in den Einstellungen ist nicht eingerichtet."
      : c.inbound
        ? `Der zentrale Konnektor liefert Mails${c.from ? ` (Konto ${c.from})` : ""}. Sie werden über die Empfängeradresse einem Postfach unten zugeordnet, sonst gilt der bisherige Eingang.`
        : "Der zentrale Konnektor ist eingerichtet, aber sein Eingang ist nicht eingeschaltet.";
  const rows = d.mailboxes.map((m) => `<tr data-row-menu="">
      <td><button type="button" class="row-link mb-edit" data-id="${m.id}">${escapeHtml(m.name)}</button><br><span class="muted text-xs">${escapeHtml(m.address)}</span></td>
      <td>${escapeHtml(MAILBOX_KIND_LABELS[m.kind] || m.kind)}${m.demo ? ' <span class="badge">Demo</span>' : ""}</td>
      <td>${escapeHtml(mailboxDefaultsText(m))}</td>
      <td>${m.ticketCount}</td>
      <td>${mailboxStateHtml(m)}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${m.name}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm mb-check" data-id="${m.id}">Verbindung prüfen</button>
        <button type="button" class="btn btn-danger btn-sm mb-del" data-id="${m.id}" data-name="${escapeHtml(m.name)}">Löschen</button>
      </div></td>
    </tr>`).join("");
  return `<section class="card admin-sec" data-sec="postfaecher">
    <div class="card-head"><h2>Postfächer</h2><span class="muted">${d.mailboxes.length}</span></div>
    <p class="muted">Jedes Postfach hat eine eigene Adresse, eine Zielgruppe und Vorgaben für Kategorie und Priorität. Mails, die an diese Adresse gehen, landen mit diesen Vorgaben im Service Desk; die Antwort geht von diesem Postfach raus. Abruf alle ${d.pollSeconds} Sekunden, nur ungelesene Nachrichten, nie gelöscht. ${escapeHtml(central)}</p>
    ${d.secretsReady ? "" : '<p class="callout callout-warn">! Schlüssel fehlt: Passwörter lassen sich nicht speichern. Bitte die Administration, den Postfach-Schlüssel einzurichten (Handbuch, „Einstellungen“).</p>'}
    ${d.mailboxes.length === 0
      ? `<div class="empty-state"><h3>Noch kein eigenes Postfach</h3><p>Ohne Postfach läuft der Eingang wie bisher über das eingerichtete Konto bzw. den zentralen Konnektor. Ein Postfach anzulegen lohnt sich, sobald Mails an mehrere Adressen (support@, rechnung@ …) in verschiedene Teams sortiert werden sollen.</p><button type="button" class="btn btn-secondary mb-new">${PLUS_ICON} Postfach anlegen</button></div>`
      : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Postfächer</caption>
      <thead><tr><th scope="col">Postfach</th><th scope="col">Art</th><th scope="col">Vorgaben (Team · Kategorie · Priorität)</th><th scope="col">Tickets</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="toolbar mt-3"><button type="button" class="btn btn-ghost btn-sm mb-new">${PLUS_ICON} Postfach anlegen</button></div>`}
    <p class="field-error form-error" hidden></p>
  </section>`;
}

function ruleEffectText(r) {
  const bits = [];
  if (r.customerName) bits.push(`Kunde ${r.customerName}`);
  if (r.teamName) bits.push(`Team ${r.teamName}`);
  if (r.category) bits.push(`Kategorie ${r.category}`);
  if (r.priority) bits.push(`Priorität ${PRIORITY_LABELS[r.priority] || r.priority}`);
  return bits.join(", ") || "—";
}

function mailRulesSectionHtml(d) {
  const last = d.rules.length - 1;
  const rows = d.rules.map((r, i) => `<tr data-row-menu="">
      <td class="num">${i + 1}</td>
      <td><button type="button" class="row-link rl-edit" data-id="${r.id}">${escapeHtml(r.name)}</button></td>
      <td>${escapeHtml(r.kindLabel)} „${escapeHtml(r.value)}“${r.mailboxName ? `<br><span class="muted text-xs">nur Postfach ${escapeHtml(r.mailboxName)}</span>` : ""}</td>
      <td>${escapeHtml(ruleEffectText(r))}</td>
      <td>${r.active ? '<span class="st-text st-ok">✓ aktiv</span>' : '<span class="st-text st-none">– aus</span>'}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${r.name}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm rl-move" data-id="${r.id}" data-dir="up" ${i === 0 ? "disabled" : ""}>Nach oben</button>
        <button type="button" class="btn btn-ghost btn-sm rl-move" data-id="${r.id}" data-dir="down" ${i === last ? "disabled" : ""}>Nach unten</button>
        <button type="button" class="btn btn-danger btn-sm rl-del" data-id="${r.id}" data-name="${escapeHtml(r.name)}">Löschen</button>
      </div></td>
    </tr>`).join("");
  return `<section class="card admin-sec" data-sec="mailregeln">
    <div class="card-head"><h2>Routing-Regeln</h2><span class="muted">${d.rules.length}</span></div>
    <p class="muted">Von oben nach unten geprüft, die <strong>erste passende Regel</strong> gilt. „Absender-Domain“ kann einem unbekannten Absender einen Kunden zuordnen (ein bekannter Ansprechpartner wird weiterhin automatisch erkannt und hat Vorrang); „Betreff enthält“ setzt Team, Kategorie und Priorität. Was eine Regel offen lässt, kommt aus den Vorgaben des Postfachs, sonst gilt Störung, Normal, ohne Team.</p>
    ${d.rules.length === 0 ? '<p class="muted">Noch keine Regeln.</p>' : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Routing-Regeln in der Reihenfolge, in der sie geprüft werden</caption>
      <thead><tr><th scope="col">Nr.</th><th scope="col">Name</th><th scope="col">Bedingung</th><th scope="col">Wirkung</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`}
    <div class="toolbar mt-3"><button type="button" class="btn btn-ghost btn-sm rl-new">${PLUS_ICON} Regel anlegen</button></div>
    <form id="rl-try-form" class="stack form-grid mt-4" novalidate>
      <h3 class="is-full">Regel probieren</h3>
      ${field('<label for="rt-from">Absender</label>', '<input id="rt-from" type="email" maxlength="254" placeholder="chef@firma.de">')}
      ${field('<label for="rt-subject">Betreff</label>', '<input id="rt-subject" maxlength="200" placeholder="Rechnung 4711">')}
      ${field('<label for="rt-box">Postfach</label>', `<select id="rt-box"><option value="">Keines (bisheriger Eingang)</option>${d.mailboxes.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}</select>`)}
      <div class="field is-full"><button type="submit" class="btn btn-secondary">Probieren</button></div>
      <p class="callout is-full" id="rt-result" role="status" aria-live="polite" hidden></p>
    </form>
    <p class="field-error form-error" hidden></p>
  </section>`;
}

async function renderMailboxes() {
  const anchor = view.querySelector('[data-sec="sig"]');
  if (!anchor) return;
  let data;
  try {
    const [d, cats] = await Promise.all([api("/api/settings/mailboxes"), api("/api/categories"), loadCustomers(), loadTeams()]);
    data = d;
    mailboxCategories = (cats.categories || []).filter((c) => c.active !== false);
  } catch (err) {
    anchor.insertAdjacentHTML("beforebegin", `<section class="card admin-sec" data-sec="postfaecher"><h2>Postfächer</h2><p class="callout callout-warn">! Die Postfächer konnten nicht geladen werden: ${escapeHtml(err.message)}</p></section>`);
    return;
  }
  mailboxData = data;
  anchor.insertAdjacentHTML("beforebegin", mailboxesSectionHtml(data) + mailRulesSectionHtml(data));
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
  wireMailboxes(data);
}

function wireMailboxes(d) {
  const boxSec = view.querySelector('[data-sec="postfaecher"]');
  const ruleSec = view.querySelector('[data-sec="mailregeln"]');
  document.getElementById("hdr-new-mailbox")?.addEventListener("click", () => openMailboxDialog(null));
  view.querySelectorAll(".mb-new").forEach((b) => b.addEventListener("click", () => openMailboxDialog(null)));
  view.querySelectorAll(".mb-edit").forEach((b) => b.addEventListener("click", () => openMailboxDialog(d.mailboxes.find((m) => String(m.id) === b.dataset.id))));
  view.querySelectorAll(".mb-check").forEach((b) => b.addEventListener("click", async () => {
    const m = d.mailboxes.find((x) => String(x.id) === b.dataset.id);
    b.disabled = true;
    try {
      const r = await api("/api/settings/mailboxes/test", { method: "POST", body: { id: m.id, name: m.name, address: m.address, kind: m.kind, imap: m.imap ? { ...m.imap, password: "" } : undefined, smtp: m.smtp ? { ...m.smtp, password: "" } : undefined, teamId: m.teamId, defaultCategory: m.defaultCategory, defaultPriority: m.defaultPriority, signature: m.signature, active: m.active } });
      window.stackDialog[r.ok ? "notice" : "warn"](`${r.ok ? "✓" : "✕"} ${m.name}: ${r.summary}. ${r.parts.map((p) => `${p.part}: ${p.text}`).join(" ")}`);
      render();
    } catch (err) {
      window.stackDialog.error(err.message);
    } finally {
      b.disabled = false;
    }
  }));
  view.querySelectorAll(".mb-del").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Das Postfach „${b.dataset.name}“ wirklich löschen? Mails werden im Postfach selbst nie gelöscht; hier verschwinden nur die Einstellungen.`, { title: "Postfach löschen", confirmLabel: "Löschen" });
    if (!ok) return;
    try {
      await api(`/api/settings/mailboxes/${b.dataset.id}`, { method: "DELETE" });
      flash("Postfach gelöscht.");
      render();
    } catch (err) {
      stackDialog.fieldError(boxSec, err.message);
    }
  }));

  view.querySelectorAll(".rl-new").forEach((b) => b.addEventListener("click", () => openMailRuleDialog(null)));
  view.querySelectorAll(".rl-edit").forEach((b) => b.addEventListener("click", () => openMailRuleDialog(d.rules.find((r) => String(r.id) === b.dataset.id))));
  view.querySelectorAll(".rl-move").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/settings/mail-rules/${b.dataset.id}/move`, { method: "POST", body: { direction: b.dataset.dir } });
      render();
    } catch (err) {
      stackDialog.fieldError(ruleSec, err.message);
    }
  }));
  view.querySelectorAll(".rl-del").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Die Regel „${b.dataset.name}“ löschen? Bereits angelegte Tickets bleiben unverändert.`, { title: "Regel löschen", confirmLabel: "Löschen" });
    if (!ok) return;
    try {
      await api(`/api/settings/mail-rules/${b.dataset.id}`, { method: "DELETE" });
      flash("Regel gelöscht.");
      render();
    } catch (err) {
      stackDialog.fieldError(ruleSec, err.message);
    }
  }));
  ruleSec.querySelector("#rl-try-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = ruleSec.querySelector("#rt-result");
    try {
      const r = await api("/api/settings/mail-rules/try", { method: "POST", body: { from: ruleSec.querySelector("#rt-from").value, subject: ruleSec.querySelector("#rt-subject").value, mailboxId: ruleSec.querySelector("#rt-box").value || null } });
      out.textContent = `${r.ruleName ? `Regel „${r.ruleName}“ greift.` : "Keine Regel greift."} Kunde: ${r.customerName ? `${r.customerName} (per Regel)` : "wie bisher über den Absender, sonst „Unzugeordnet“"}. Team: ${r.teamName || "keine"}. Kategorie: ${r.category}. Priorität: ${PRIORITY_LABELS[r.priority] || r.priority}.`;
      out.hidden = false;
      stackDialog.clearFieldError(ruleSec);
    } catch (err) {
      out.hidden = true;
      stackDialog.fieldError(ruleSec, err.message);
    }
  });
}

// --- Dialoge -------------------------------------------------------------------------------------

function mailboxPasswordFieldHtml(id, label, isSet, hint) {
  return field(`<label for="${id}">${label}</label>`, `<div class="input-with-actions">
      <input id="${id}" type="password" class="mono" autocomplete="new-password" maxlength="200" placeholder="${isSet ? "gespeichert" : ""}">
      <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="${label} anzeigen">${EYE_ICON}</button>
      <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="${label} kopieren">${COPY_ICON}</button>
    </div>`, hint ? `<span class="hint">${hint}</span>` : "");
}

function openMailboxDialog(existing) {
  const m = existing || { kind: "imap", active: true, imap: { host: "", port: 993, secure: true, user: "", folder: "INBOX", passwordSet: false }, smtp: null };
  const im = m.imap || { host: "", port: 993, secure: true, user: "", folder: "INBOX", passwordSet: false };
  const sm = m.smtp || { host: "", port: 587, user: "", passwordSet: false };
  const opt = (v, l, sel) => `<option value="${escapeHtml(v)}" ${sel ? "selected" : ""}>${escapeHtml(l)}</option>`;
  const overlay = openDialog(`
    <h2>${existing ? "Postfach bearbeiten" : "Postfach anlegen"}</h2>
    <form id="mb-form" class="stack form-grid" novalidate autocomplete="off">
      ${field('<label for="mb-name">Name <span aria-hidden="true">*</span></label>', `<input id="mb-name" required maxlength="80" value="${escapeHtml(m.name || "")}" placeholder="Support">`)}
      ${field('<label for="mb-address">Adresse des Postfachs <span aria-hidden="true">*</span></label>', `<input id="mb-address" type="email" required maxlength="254" value="${escapeHtml(m.address || "")}" placeholder="support@beispiel.de">`, '<span class="hint">Mails an diese Adresse gehören zu diesem Postfach; Antworten gehen von ihr raus.</span>')}
      ${existing ? "" : field('<label for="mb-kind">Art</label>', `<select id="mb-kind">${opt("imap", "IMAP-Postfach (wird hier abgerufen)", true)}${mailboxData && mailboxData.mailboxes.some((x) => x.kind === "central") ? "" : opt("central", "Zentraler Konnektor (Mails liefert der Konnektor in den Einstellungen)", false)}</select>`)}
      <fieldset class="field-group is-full" data-for="imap"><legend>Abruf (IMAP)</legend>
        <div class="form-grid">
          ${field('<label for="mb-host">Server <span aria-hidden="true">*</span></label>', `<input id="mb-host" maxlength="253" value="${escapeHtml(im.host)}" placeholder="imap.beispiel.de">`)}
          ${field('<label for="mb-port">Port</label>', `<input id="mb-port" type="number" min="1" max="65535" step="1" value="${im.port || 993}">`)}
          ${field('<label for="mb-user">Benutzername <span aria-hidden="true">*</span></label>', `<input id="mb-user" maxlength="254" autocomplete="off" value="${escapeHtml(im.user)}">`)}
          ${mailboxPasswordFieldHtml("mb-pass", "Passwort", im.passwordSet, existing ? "Leer lassen = das gespeicherte Passwort bleibt." : "Wird verschlüsselt gespeichert und nie wieder angezeigt.")}
          ${field('<label for="mb-folder">Ordner</label>', `<input id="mb-folder" maxlength="120" value="${escapeHtml(im.folder || "INBOX")}">`)}
          <label class="check"><input type="checkbox" id="mb-secure" ${im.secure ? "checked" : ""}> Verschlüsselt verbinden (TLS, üblich bei Port 993)</label>
        </div>
      </fieldset>
      <fieldset class="field-group is-full" data-for="imap"><legend>Versand für Antworten (optional)</legend>
        <p class="hint">Ohne eigenen Versand geht die Antwort über den allgemeinen Weg (eingerichtetes Konto oder zentraler Konnektor); die Adresse dieses Postfachs steht dann als Antwortadresse darin.</p>
        <div class="form-grid">
          ${field('<label for="mb-smtp-host">Versandserver</label>', `<input id="mb-smtp-host" maxlength="253" value="${escapeHtml(sm.host)}" placeholder="smtp.beispiel.de">`)}
          ${field('<label for="mb-smtp-port">Port</label>', `<input id="mb-smtp-port" type="number" min="1" max="65535" step="1" value="${sm.port || 587}">`)}
          ${field('<label for="mb-smtp-user">Benutzername</label>', `<input id="mb-smtp-user" maxlength="254" autocomplete="off" value="${escapeHtml(sm.user)}">`)}
          ${mailboxPasswordFieldHtml("mb-smtp-pass", "Versand-Passwort", sm.passwordSet, sm.passwordSet ? "Leer lassen = das gespeicherte Passwort bleibt." : "")}
        </div>
      </fieldset>
      <fieldset class="field-group is-full"><legend>Vorgaben für neue Tickets</legend>
        <div class="form-grid">
          ${field('<label for="mb-team">Team</label>', `<select id="mb-team">${teamOptionsHtml(m.teamId || "")}</select>`)}
          ${field('<label for="mb-cat">Kategorie</label>', `<select id="mb-cat"><option value="">— Vorgabe (Störung) —</option>${mailboxCategories.map((c) => opt(c.name, c.name, m.defaultCategory === c.name)).join("")}</select>`)}
          ${field('<label for="mb-prio">Priorität</label>', `<select id="mb-prio"><option value="">— Vorgabe (Normal) —</option>${mailboxData.priorities.map((p) => opt(p, `${PRIORITY_SIGN[p] || ""} ${PRIORITY_LABELS[p]}`.trim(), m.defaultPriority === p)).join("")}</select>`)}
          ${field('<label for="mb-sig">Signatur dieses Postfachs</label>', `<textarea id="mb-sig" rows="3" maxlength="1000" aria-describedby="mb-sig-hint">${escapeHtml(m.signature || "")}</textarea>`, '<span class="hint" id="mb-sig-hint">Leer lassen: es gilt die Signatur aus Einstellungen › Unternehmen. Sie steht unter jeder Mail an den Melder, wenn das Ticket über dieses Postfach kam. Platzhalter wie in der allgemeinen Signatur.</span>')}
        </div>
      </fieldset>
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="mb-active" ${m.active ? "checked" : ""}> Aktiv (wird abgerufen, nimmt Mails an)</label>
      <div class="is-full" id="mb-test-result" role="status" aria-live="polite" hidden></div>
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><span class="spacer"></span><button type="button" class="btn btn-secondary" id="mb-test">Verbindung prüfen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Postfach anlegen"}</button></div>
    </form>
  `);
  const $ = (id) => overlay.querySelector(`#${id}`);
  const kindOf = () => (existing ? existing.kind : $("mb-kind").value);
  const syncKind = () => overlay.querySelectorAll('[data-for="imap"]').forEach((el) => { el.hidden = kindOf() !== "imap"; });
  if (!existing) $("mb-kind").addEventListener("change", syncKind);
  syncKind();
  wireMaskedFields(overlay);

  const readBody = () => {
    const kind = kindOf();
    const body = {
      name: $("mb-name").value, address: $("mb-address").value, kind, active: $("mb-active").checked,
      teamId: $("mb-team").value || null, defaultCategory: $("mb-cat").value || null, defaultPriority: $("mb-prio").value || null, signature: $("mb-sig").value,
    };
    if (existing) body.id = existing.id;
    if (kind === "imap") {
      body.imap = { host: $("mb-host").value, port: $("mb-port").value, secure: $("mb-secure").checked, user: $("mb-user").value, password: $("mb-pass").value, folder: $("mb-folder").value };
      if ($("mb-smtp-host").value.trim()) body.smtp = { host: $("mb-smtp-host").value, port: $("mb-smtp-port").value, user: $("mb-smtp-user").value, password: $("mb-smtp-pass").value };
    }
    return body;
  };

  $("mb-test").addEventListener("click", async () => {
    const btn = $("mb-test");
    const out = $("mb-test-result");
    btn.disabled = true;
    out.hidden = false;
    out.className = "callout is-full";
    out.textContent = "Prüfe die Verbindung …";
    try {
      const r = await api("/api/settings/mailboxes/test", { method: "POST", body: readBody() });
      out.className = `callout is-full${r.ok ? "" : " callout-warn"}`;
      out.innerHTML = `<strong>${r.ok ? "✓" : "✕"} ${escapeHtml(r.summary)}</strong><ul>${r.parts.map((p) => `<li>${p.ok ? "✓" : "✕"} ${escapeHtml(p.part)}: ${escapeHtml(p.text)}</li>`).join("")}</ul>`;
    } catch (err) {
      out.className = "callout callout-warn is-full";
      out.textContent = `✕ Die Prüfung ist fehlgeschlagen: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  wireDialogForm(overlay, "#mb-form", async () => {
    const body = readBody();
    if (!body.name.trim()) throw new Error("Name: erforderlich.");
    if (!body.address.trim()) throw new Error("Adresse: erforderlich.");
    await api(existing ? `/api/settings/mailboxes/${existing.id}` : "/api/settings/mailboxes", { method: existing ? "PUT" : "POST", body });
    overlay.remove();
    flash(existing ? "Postfach gespeichert." : "Postfach angelegt.");
    render();
  });
}

function openMailRuleDialog(existing) {
  const r = existing || { kind: "sender_domain", value: "", active: true };
  const opt = (v, l, sel) => `<option value="${escapeHtml(v)}" ${sel ? "selected" : ""}>${escapeHtml(l)}</option>`;
  const overlay = openDialog(`
    <h2>${existing ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="rl-form" class="stack form-grid" novalidate data-search-selects>
      ${field('<label for="rl-name">Name <span aria-hidden="true">*</span></label>', `<input id="rl-name" required maxlength="80" value="${escapeHtml(r.name || "")}" placeholder="Rechnungen an die Buchhaltung">`)}
      ${field('<label for="rl-box">Gilt für Postfach</label>', `<select id="rl-box"><option value="">Alle Postfächer</option>${mailboxData.mailboxes.map((m) => opt(m.id, m.name, String(r.mailboxId) === String(m.id))).join("")}</select>`)}
      <fieldset class="field-group is-full"><legend>Bedingung</legend>
        <div class="form-grid">
          ${field('<label for="rl-kind">Wenn</label>', `<select id="rl-kind">${Object.entries(mailboxData.ruleKinds).map(([k, l]) => opt(k, l, r.kind === k)).join("")}</select>`)}
          ${field('<label for="rl-value">Wert <span aria-hidden="true">*</span></label>', `<input id="rl-value" required maxlength="120" value="${escapeHtml(r.value || "")}">`, '<span class="hint" id="rl-value-hint"></span>')}
        </div>
      </fieldset>
      <fieldset class="field-group is-full"><legend>Wirkung</legend>
        <div class="form-grid">
          <div class="field" data-for="sender_domain"><label for="rl-customer">Kunde zuordnen</label><select id="rl-customer">${customerOptionsHtml(r.customerId || "", { empty: "— nicht ändern —" })}</select><span class="hint">Nur für Absender, die der Kundenstamm nicht kennt.</span></div>
          ${field('<label for="rl-team">Team</label>', `<select id="rl-team">${teamOptionsHtml(r.teamId || "", { empty: "— Vorgabe des Postfachs —" })}</select>`)}
          ${field('<label for="rl-cat">Kategorie</label>', `<select id="rl-cat"><option value="">— Vorgabe des Postfachs —</option>${mailboxCategories.map((c) => opt(c.name, c.name, r.category === c.name)).join("")}</select>`)}
          ${field('<label for="rl-prio">Priorität</label>', `<select id="rl-prio"><option value="">— Vorgabe des Postfachs —</option>${mailboxData.priorities.map((p) => opt(p, `${PRIORITY_SIGN[p] || ""} ${PRIORITY_LABELS[p]}`.trim(), r.priority === p)).join("")}</select>`)}
        </div>
      </fieldset>
      <label class="switch-line is-full"><input type="checkbox" role="switch" id="rl-active" ${r.active ? "checked" : ""}> Aktiv</label>
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Regel anlegen"}</button></div>
    </form>
  `);
  const $ = (id) => overlay.querySelector(`#${id}`);
  const sync = () => {
    const domain = $("rl-kind").value === "sender_domain";
    overlay.querySelectorAll('[data-for="sender_domain"]').forEach((el) => { el.hidden = !domain; });
    $("rl-value-hint").textContent = domain ? "Domain ohne @, z. B. firma.de — Unterdomains zählen mit." : "Text im Betreff, Groß-/Kleinschreibung egal, z. B. Rechnung.";
  };
  $("rl-kind").addEventListener("change", sync);
  sync();
  wireDialogForm(overlay, "#rl-form", async () => {
    const domain = $("rl-kind").value === "sender_domain";
    const body = {
      name: $("rl-name").value, kind: $("rl-kind").value, value: $("rl-value").value, mailboxId: $("rl-box").value || null,
      customerId: domain ? $("rl-customer").value || null : null, teamId: $("rl-team").value || null, category: $("rl-cat").value || null, priority: $("rl-prio").value || null,
      active: $("rl-active").checked,
    };
    if (!body.name.trim()) throw new Error("Name: erforderlich.");
    if (!body.value.trim()) throw new Error("Wert: erforderlich.");
    await api(existing ? `/api/settings/mail-rules/${existing.id}` : "/api/settings/mail-rules", { method: existing ? "PUT" : "POST", body });
    overlay.remove();
    flash(existing ? "Regel gespeichert." : "Regel angelegt.");
    render();
  });
}
