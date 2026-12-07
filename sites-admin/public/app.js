(function () {
  "use strict";

  const EYE_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z\"></path><circle cx=\"12\" cy=\"12\" r=\"3\"></circle></svg>";
  const COPY_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"9\" y=\"9\" width=\"13\" height=\"13\" rx=\"2\" ry=\"2\"></rect><path d=\"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1\"></path></svg>";
  const CHECK_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><polyline points=\"20 6 9 17 4 12\"></polyline></svg>";
  const KEY_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><circle cx=\"7.5\" cy=\"15.5\" r=\"5.5\"></circle><path d=\"M21 2l-9.6 9.6\"></path><path d=\"M15.5 7.5l3 3L22 7l-3-3\"></path></svg>";
  const TRASH_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><polyline points=\"3 6 5 6 21 6\"></polyline><path d=\"M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6\"></path><path d=\"M10 11v6\"></path><path d=\"M14 11v6\"></path><path d=\"M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2\"></path></svg>";
  const UPLOAD_ICON =
    "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"></path><polyline points=\"17 8 12 3 7 8\"></polyline><line x1=\"12\" y1=\"3\" x2=\"12\" y2=\"15\"></line></svg>";

  function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str == null ? "" : String(str);
    return d.innerHTML;
  }

  function slugify(label) {
    return (label || "")
      .toLowerCase()
      .normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
  }

  // Muss zur Server-Pruefung passen (PASSWORD_MIN in lib/app.js); der Server lehnt kuerzere
  // Passwoerter mit 400 ab, die Pruefung hier spart nur den Umweg.
  const PASSWORD_MIN = 12;

  function passwordTooShort(password) {
    return password.length > 0 && password.length < PASSWORD_MIN;
  }

  function passwordInputHtml(id) {
    return `<div class="input-with-actions">
      <input id="${id}" type="password" class="mono" autocomplete="new-password" minlength="${PASSWORD_MIN}" placeholder="ohne Passwort = offen, sonst mind. ${PASSWORD_MIN} Zeichen">
      <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen">${EYE_ICON}</button>
      <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" title="Kopieren">${COPY_ICON}</button>
      <button type="button" class="btn-icon pw-generate-btn" data-target="${id}" title="Zufaelliges Passwort erzeugen">${KEY_ICON}</button>
    </div>`;
  }

  function generatePassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = new Uint32Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  }

  function wirePasswordInputs(scopeEl) {
    scopeEl.querySelectorAll(".pw-reveal-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target);
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        btn.title = showing ? "Anzeigen" : "Verbergen";
        btn.classList.toggle("active", !showing);
      });
    });
    scopeEl.querySelectorAll(".pw-copy-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const input = document.getElementById(btn.dataset.target);
        try {
          await navigator.clipboard.writeText(input.value || "");
          btn.innerHTML = CHECK_ICON;
          setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
        } catch (err) {
          btn.title = "Kopieren fehlgeschlagen";
        }
      });
    });
    scopeEl.querySelectorAll(".pw-generate-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target);
        input.value = generatePassword();
        input.type = "text";
        const revealBtn = scopeEl.querySelector(`.pw-reveal-btn[data-target="${btn.dataset.target}"]`);
        if (revealBtn) { revealBtn.title = "Verbergen"; revealBtn.classList.add("active"); }
      });
    });
  }

  async function api(path, options) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    let body = null;
    try { body = await res.json(); } catch (err) { /* z.B. 204 ohne Body */ }
    if (!res.ok) {
      throw new Error((body && body.error) || `Fehler (${res.status})`);
    }
    return body;
  }

  // Link als Text + Kopieren-Icon (Design-Runde 2, Paket d2-klein): vorher ein schreibgeschuetztes
  // Eingabefeld, das wie ein Formularfeld aussah, obwohl man darin nichts eintippt. Jetzt ein
  // normaler Link zum Anklicken (neuer Tab -- Adresse nach aussen, Regel 7a.3) plus Kopieren-Knopf.
  function linkCellHtml(link) {
    return `<span class="link-cell"><a class="mono" href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(link)}</a>
      <button type="button" class="btn-icon copy-text-btn" data-copy-text="${escapeHtml(link)}" title="Link kopieren" aria-label="Link kopieren">${COPY_ICON}</button></span>`;
  }

  // Domain-Zelle der Liste: eigene Kundendomain (falls hinterlegt) mit demselben Status-Badge wie im
  // Verwalten-Panel, sonst ein Gedankenstrich -- die Basisadresse steht schon in der Link-Spalte.
  function domainCellHtml(client) {
    const cd = client.customDomain;
    if (!cd) return `<span class="muted">–</span>`;
    return `<span class="mono">${escapeHtml(cd.host)}</span> ${verifyBadge(cd.hostVerified)}`;
  }

  // Ein Kopieren-Knopf fuer beliebigen Text ueber `data-copy-text` (statt einer Eingabefeld-ID wie
  // bisher `wireLinkCopyButtons`/`wirePasswordInputs.pw-copy-btn`) -- fuer die Link-Spalte, die kein
  // Feld mehr ist. `dataset.copyWired` verhindert doppelte Listener, weil loadList() bei jedem Reload
  // neu rendert, aber wireCopyTextButtons() global auf listBody haengt.
  function wireCopyTextButtons(scopeEl) {
    scopeEl.querySelectorAll("[data-copy-text]").forEach((btn) => {
      if (btn.dataset.copyWired) return;
      btn.dataset.copyWired = "1";
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.copyText || "");
          btn.innerHTML = CHECK_ICON;
          setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
        } catch (err) {
          btn.title = "Kopieren fehlgeschlagen";
        }
      });
    });
  }

  // Datum/Zeit ueber shared/format.js (Playbook 1c) statt eigener toLocaleString-Optionen.
  function fmtDate(iso) {
    return window.stackFormat ? window.stackFormat.date(iso) : (iso || "-");
  }

  const overlay = document.getElementById("dialog-overlay");
  const dialogContent = document.getElementById("dialog-content");
  let dialogPreviouslyFocused = null;
  function closeDialog() {
    overlay.classList.add("hidden");
    dialogContent.innerHTML = "";
    if (dialogPreviouslyFocused && dialogPreviouslyFocused.focus) dialogPreviouslyFocused.focus();
    dialogPreviouslyFocused = null;
  }
  function confirmDelete(slug, label) {
    return new Promise((resolve) => {
      dialogPreviouslyFocused = document.activeElement;
      dialogContent.innerHTML = `
        <h2>Website in den Papierkorb legen?</h2>
        <p>Website <strong>${escapeHtml(label)}</strong> (<span class="mono">${escapeHtml(slug)}</span>) ist sofort
        nicht mehr erreichbar, eine eigene Domain wird frei. Dateien, Versionen und Einstellungen bleiben
        30 Tage im Papierkorb und lassen sich dort wiederherstellen.</p>
        <p>Zum Bestätigen Adresse eintippen: <strong class="mono">${escapeHtml(slug)}</strong></p>
        <input type="text" id="confirm-slug-input" class="mono" autocomplete="off" style="width:100%">
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="confirm-cancel">Abbrechen</button>
          <button type="button" class="btn btn-danger" id="confirm-delete" disabled>In den Papierkorb</button>
        </div>`;
      overlay.classList.remove("hidden");
      const input = document.getElementById("confirm-slug-input");
      const delBtn = document.getElementById("confirm-delete");
      input.addEventListener("input", () => { delBtn.disabled = input.value !== slug; });
      input.focus();
      document.getElementById("confirm-cancel").addEventListener("click", () => { closeDialog(); resolve(false); });
      delBtn.addEventListener("click", () => { closeDialog(); resolve(true); });
      const onKeydown = (ev) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        overlay.removeEventListener("keydown", onKeydown);
        closeDialog();
        resolve(false);
      };
      overlay.addEventListener("keydown", onKeydown);
    });
  }
  // Nur schließen, wenn der Klick auf dem Hintergrund begann (Markieren über den Rand hinaus).
  let downOnBackdrop = false;
  overlay.addEventListener("mousedown", (ev) => { downOnBackdrop = ev.target === overlay; });
  overlay.addEventListener("click", (ev) => { if (downOnBackdrop && ev.target === overlay) closeDialog(); });

  const listBody = document.getElementById("list-body");

  // Status nie nur ueber Farbe -- Zeichen + Wort auch hier (vorher ohne Zeichen). "Geschuetzt" ist
  // kein Fehlerzustand (ein Passwort ist eine bewusste Einstellung), deshalb neutral als
  // badge-info mit Schloss statt "!"/badge-warn (Nachbesserung d2-fix).
  const LOCK_ICON =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="10" rx="2"></rect><path d="M7 10V7a5 5 0 0 1 10 0v3"></path></svg>';
  function statusBadge(hasPassword) {
    return hasPassword
      ? `<span class="badge badge-info">${LOCK_ICON} Geschützt</span>`
      : `<span class="badge badge-ok">✓ Offen</span>`;
  }

  // Status nie nur ueber Farbe: jedes Badge traegt zusaetzlich ein Zeichen/Wort.
  function verifyBadge(verified) {
    return verified
      ? `<span class="badge badge-ok">✓ Aktiv</span>`
      : `<span class="badge badge-warn">… ausstehend</span>`;
  }

  // --- Ziel 1: eigene Kundendomain ---------------------------------------------------------------
  function domainBlockHtml(client) {
    const cd = client.customDomain;
    const target = client.dnsTarget;
    if (!cd) {
      return `
        <h3>Eigene Domain</h3>
        <p class="hint">Statt <span class="mono">${escapeHtml(client.link)}</span> kann die Website auch unter einer eigenen
          Kundendomain laufen, z. B. <span class="mono">www.kunde.de</span>.</p>
        <div class="field-row">
          <div class="field">
            <label for="dom-host-${client.slug}">Domain</label>
            <input id="dom-host-${client.slug}" type="text" autocomplete="off" placeholder="www.kunde.de" maxlength="253">
          </div>
        </div>
        <label class="check"><input type="checkbox" id="dom-redirect-${client.slug}"> auch die Gegenstück-Adresse (www/Apex) einrichten und dorthin weiterleiten</label>
        <p class="field-error" id="dom-error-${client.slug}"></p>
        <div class="actions">
          <button type="button" class="btn btn-sm btn-secondary domain-save-btn" data-slug="${client.slug}">Domain speichern</button>
        </div>`;
    }
    const redirectRow = cd.redirectHost
      ? `<p><span class="mono">${escapeHtml(cd.redirectHost)}</span> ${verifyBadge(cd.redirectVerified)} — leitet auf ${escapeHtml(cd.host)} weiter</p>`
      : "";
    return `
      <h3>Eigene Domain</h3>
      <p><span class="mono">${escapeHtml(cd.host)}</span> ${verifyBadge(cd.hostVerified)}</p>
      ${redirectRow}
      <div class="hint" id="dom-instructions-${client.slug}">
        DNS beim Anbieter der Domain einrichten: CNAME auf <span class="mono">${escapeHtml(target)}</span>
        (falls kein CNAME an dieser Stelle erlaubt ist, z. B. bei einer Apex-Domain ohne "www": A-Eintrag auf
        die Server-IP — die aktuelle IP zeigt der Prüfen-Knopf unten an). Danach auf „Prüfen“ klicken.
      </div>
      <p class="field-error" id="dom-verify-result-${client.slug}"></p>
      <div class="actions">
        <button type="button" class="btn btn-sm btn-ghost domain-verify-btn" data-slug="${client.slug}">Prüfen</button>
        <button type="button" class="btn btn-sm btn-ghost is-danger domain-remove-btn" data-slug="${client.slug}">Entfernen</button>
      </div>`;
  }

  function wireDomainBlock(scopeEl, client) {
    const saveBtn = scopeEl.querySelector(".domain-save-btn");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        const hostInput = document.getElementById(`dom-host-${client.slug}`);
        const withRedirect = document.getElementById(`dom-redirect-${client.slug}`).checked;
        const errorEl = document.getElementById(`dom-error-${client.slug}`);
        errorEl.textContent = "";
        saveBtn.disabled = true;
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}/domain`, {
            method: "POST",
            body: JSON.stringify({ host: hostInput.value.trim(), withRedirect }),
          });
          await loadList();
        } catch (err) {
          errorEl.textContent = err.message;
        } finally {
          saveBtn.disabled = false;
        }
      });
    }
    const verifyBtn = scopeEl.querySelector(".domain-verify-btn");
    if (verifyBtn) {
      verifyBtn.addEventListener("click", async () => {
        const resultEl = document.getElementById(`dom-verify-result-${client.slug}`);
        verifyBtn.disabled = true;
        verifyBtn.setAttribute("aria-busy", "true");
        try {
          const r = await api(`/api/clients/${encodeURIComponent(client.slug)}/domain/verify`, { method: "POST", body: JSON.stringify({}) });
          const parts = [];
          parts.push(r.host.ok ? `${r.host.value}: ✓ verifiziert (${r.host.via === "cname" ? "CNAME" : "A-Eintrag"})` : `${r.host.value}: ✕ nicht gefunden — ${verifyReasonText(r.host)}`);
          if (r.redirect) {
            parts.push(r.redirect.ok ? `${r.redirect.value}: ✓ verifiziert` : `${r.redirect.value}: ✕ ${verifyReasonText(r.redirect)}`);
          }
          resultEl.textContent = parts.join(" · ") + (r.referenceIp ? ` (Server-IP aktuell: ${r.referenceIp})` : "");
          await loadList();
        } catch (err) {
          resultEl.textContent = err.message;
        } finally {
          verifyBtn.disabled = false;
          verifyBtn.removeAttribute("aria-busy");
        }
      });
    }
    const removeBtn = scopeEl.querySelector(".domain-remove-btn");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const ok = await stackDialog.confirm(`Eigene Domain für „${client.label}“ wirklich entfernen? Die Website ist danach nur noch unter ${client.link} erreichbar.`, { title: "Domain entfernen", confirmLabel: "Entfernen" });
        if (!ok) return;
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}/domain`, { method: "DELETE" });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    }
  }

  function verifyReasonText(r) {
    if (r.reason === "mismatch") return `A-Eintrag zeigt auf ${(r.foundIps || []).join(", ") || "nichts"}, erwartet ${r.expectedIp}`;
    if (r.reason === "timeout") return "DNS-Zeitüberschreitung, bitte erneut versuchen";
    if (r.reason === "server-error") return "eigene Server-IP konnte gerade nicht ermittelt werden";
    return "keine passende DNS-Eintragung gefunden";
  }

  // --- Ziel 2: Kontaktformular --------------------------------------------------------------------
  function contactBlockHtml(client) {
    const cf = client.contactForm || { enabled: false, to: "", redirectTo: "" };
    return `
      <h3>Kontaktformular</h3>
      <p class="hint">Nachrichten aus dem Kontaktformular der Website gehen über euren Mail-Konnektor an die
        Empfänger-Adresse und liegen zusätzlich 90 Tage im Postfach unten — auch wenn der Versand scheitert. Den fertigen Formular-Baustein für die Website enthält das Handbuch
        (Kunden-Websites → Formular-Baustein).</p>
      <label class="switch-line"><input type="checkbox" role="switch" id="cf-enabled-${client.slug}" ${cf.enabled ? "checked" : ""}> Aktiv</label>
      <div class="field-row">
        <div class="field">
          <label for="cf-to-${client.slug}">Empfänger-Adresse</label>
          <input id="cf-to-${client.slug}" type="email" autocomplete="off" maxlength="254" value="${escapeHtml(cf.to || "")}" placeholder="kontakt@kunde.de">
        </div>
        <div class="field">
          <label for="cf-redirect-${client.slug}">Danke-Seite <span class="muted">(optional, eigener Pfad)</span></label>
          <input id="cf-redirect-${client.slug}" type="text" autocomplete="off" maxlength="300" value="${escapeHtml(cf.redirectTo || "")}" placeholder="/danke.html">
        </div>
      </div>
      <p class="field-error" id="cf-error-${client.slug}"></p>
      <div class="actions">
        <button type="button" class="btn btn-sm btn-secondary contact-save-btn" data-slug="${client.slug}">Speichern</button>
        ${cf.enabled ? `<button type="button" class="btn btn-sm btn-ghost contact-disable-btn" data-slug="${client.slug}">Deaktivieren</button>` : ""}
      </div>
      ${inboxSummaryHtml(client)}`;
  }

  // --- Kontaktformular-Postfach -----------------------------------------------------------------
  // Jede Einsendung liegt hier, auch wenn der Mailversand scheiterte. Status immer als Wort + Zeichen.
  const MAIL_STATUS = {
    gesendet: `<span class="badge badge-ok">✓ gemailt</span>`,
    fehlgeschlagen: `<span class="badge badge-danger">! Versand fehlgeschlagen</span>`,
    ausstehend: `<span class="badge badge-warn">… Versand offen</span>`,
  };
  function inboxSummaryHtml(client) {
    const ib = client.inbox || { total: 0, unread: 0, failed: 0 };
    if (!ib.total) return `<p class="hint">Postfach: noch keine Nachrichten.</p>`;
    return `<details class="fold inbox-fold" data-slug="${escapeHtml(client.slug)}">
      <summary>Postfach <span class="fold-count">${ib.total} Nachricht${ib.total === 1 ? "" : "en"}${ib.unread ? ` · ${ib.unread} neu` : ""}${ib.failed ? ` · ${ib.failed} nicht gemailt` : ""}</span></summary>
      <div class="fold-body inbox-body"><p class="hint">Lädt …</p></div>
    </details>`;
  }
  function inboxMessageHtml(m) {
    return `<li class="inbox-msg${m.readAt ? "" : " is-unread"}" data-id="${escapeHtml(m.id)}">
      <div class="inbox-meta">
        ${m.readAt ? "" : `<span class="badge badge-info">● neu</span>`}
        ${MAIL_STATUS[m.mail] || ""}
        <span>${fmtDateTime(m.receivedAt)}</span>
        <span>${escapeHtml(m.name || "ohne Namen")}${m.email ? ` · <a href="mailto:${escapeHtml(m.email)}">${escapeHtml(m.email)}</a>` : ""}</span>
      </div>
      ${m.subject ? `<strong>${escapeHtml(m.subject)}</strong>` : ""}
      <p class="inbox-text">${escapeHtml(m.message)}</p>
      <div class="actions">
        ${m.readAt ? "" : `<button type="button" class="btn btn-sm btn-ghost inbox-read-btn">Als gelesen markieren</button>`}
        <button type="button" class="btn btn-sm btn-ghost inbox-del-btn">Löschen</button>
      </div>
    </li>`;
  }
  async function loadInbox(foldEl) {
    const slug = foldEl.dataset.slug;
    const body = foldEl.querySelector(".inbox-body");
    try {
      const msgs = await api(`/api/clients/${encodeURIComponent(slug)}/inbox`);
      body.innerHTML = msgs.length
        ? `<ul class="inbox-list">${msgs.map(inboxMessageHtml).join("")}</ul>`
        : `<p class="hint">Keine Nachrichten.</p>`;
    } catch (err) {
      body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    body.querySelectorAll(".inbox-msg").forEach((li) => {
      const id = li.dataset.id;
      const readBtn = li.querySelector(".inbox-read-btn");
      if (readBtn) {
        readBtn.addEventListener("click", async () => {
          try {
            await api(`/api/clients/${encodeURIComponent(slug)}/inbox/${encodeURIComponent(id)}/read`, { method: "POST", body: "{}" });
            await loadInbox(foldEl);
          } catch (err) {
            stackDialog.error(err.message);
          }
        });
      }
      li.querySelector(".inbox-del-btn").addEventListener("click", async () => {
        const ok = await stackDialog.confirm("Diese Nachricht endgültig löschen?", { title: "Nachricht löschen", confirmLabel: "Löschen" });
        if (!ok) return;
        try {
          await api(`/api/clients/${encodeURIComponent(slug)}/inbox/${encodeURIComponent(id)}`, { method: "DELETE" });
          await loadInbox(foldEl);
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    });
  }

  function wireContactBlock(scopeEl, client) {
    const inboxFold = scopeEl.querySelector(".inbox-fold");
    if (inboxFold) {
      inboxFold.addEventListener("toggle", () => {
        if (inboxFold.open) loadInbox(inboxFold);
      });
    }
    scopeEl.querySelector(".contact-save-btn").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const errorEl = document.getElementById(`cf-error-${client.slug}`);
      errorEl.textContent = "";
      const enabled = document.getElementById(`cf-enabled-${client.slug}`).checked;
      const to = document.getElementById(`cf-to-${client.slug}`).value.trim();
      const redirectTo = document.getElementById(`cf-redirect-${client.slug}`).value.trim();
      btn.disabled = true;
      try {
        await api(`/api/clients/${encodeURIComponent(client.slug)}/contact-form`, {
          method: "POST",
          body: JSON.stringify({ enabled, to, redirectTo }),
        });
        await loadList();
      } catch (err) {
        errorEl.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });
    const disableBtn = scopeEl.querySelector(".contact-disable-btn");
    if (disableBtn) {
      disableBtn.addEventListener("click", async () => {
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}/contact-form`, { method: "DELETE" });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    }
  }

  // --- Ziel 3: ZIP-Upload und Veroeffentlichung -----------------------------------------------------
  function fmtBytes(n) {
    if (!Number.isFinite(n)) return "-";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  function fmtDateTime(iso) {
    return window.stackFormat ? window.stackFormat.dateTime(iso) : (iso || "-");
  }

  function publishBlockHtml(client) {
    const pub = client.publish;
    const versions = pub && Array.isArray(pub.versions) ? pub.versions : [];
    const rows = versions
      .map((v) => {
        const isCurrent = pub.current === v.n;
        return `<tr>
          <td>Version ${v.n}${isCurrent ? ` <span class="badge badge-ok">✓ aktuell</span>` : ""}</td>
          <td>${fmtDateTime(v.publishedAt)}</td>
          <td>${v.files ?? "-"} Dateien, ${fmtBytes(v.bytes)}</td>
          <td>${isCurrent ? "" : `<button type="button" class="btn btn-sm btn-ghost rollback-btn" data-slug="${client.slug}" data-version="${v.n}">Zurückrollen</button>`}</td>
        </tr>`;
      })
      .join("");
    return `
      <h3>Veröffentlichen</h3>
      <p class="hint">Website als ZIP hochladen (Inhalt eines Astro-<span class="mono">dist</span>-Ordners). Die letzten
        3 Versionen bleiben erhalten, jede davon lässt sich als „aktuell“ zurückholen.</p>
      <div class="field-row">
        <div class="field">
          <label for="pub-file-${client.slug}">ZIP-Datei</label>
          <input id="pub-file-${client.slug}" type="file" accept=".zip,application/zip">
        </div>
      </div>
      <p class="field-error" id="pub-error-${client.slug}"></p>
      <div class="actions">
        <button type="button" class="btn btn-sm btn-primary publish-btn" data-slug="${client.slug}">${UPLOAD_ICON} Veröffentlichen</button>
      </div>
      ${versions.length ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Versionen</caption>
        <thead><tr><th scope="col">Version</th><th scope="col">Veröffentlicht</th><th scope="col">Umfang</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>` : `<p class="hint">Noch keine ZIP-Veröffentlichung — die Website liegt (falls vorhanden) noch im per scp befüllten Ordner.</p>`}`;
  }

  function wirePublishBlock(scopeEl, client) {
    scopeEl.querySelector(".publish-btn").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const errorEl = document.getElementById(`pub-error-${client.slug}`);
      errorEl.textContent = "";
      const fileInput = document.getElementById(`pub-file-${client.slug}`);
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        errorEl.textContent = "Bitte eine ZIP-Datei auswählen.";
        return;
      }
      const form = new FormData();
      form.append("zip", file, file.name);
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      try {
        const res = await fetch(`/api/clients/${encodeURIComponent(client.slug)}/publish`, { method: "POST", body: form });
        let body = null;
        try { body = await res.json(); } catch (err) { /* ignore */ }
        if (!res.ok) throw new Error((body && body.error) || `Fehler (${res.status})`);
        await loadList();
      } catch (err) {
        errorEl.textContent = err.message;
      } finally {
        btn.disabled = false;
        btn.removeAttribute("aria-busy");
      }
    });
    scopeEl.querySelectorAll(".rollback-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const version = btn.dataset.version;
        const ok = await stackDialog.confirm(`Version ${version} von „${client.label}“ wieder als aktuelle Version veröffentlichen?`, { title: "Zurückrollen", confirmLabel: "Zurückrollen" });
        if (!ok) return;
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}/publish/rollback`, {
            method: "POST",
            body: JSON.stringify({ version: Number(version) }),
          });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    });
  }

  // --- Ziel 4: Zugriffsschutz (Design-Runde 2, Paket d2-klein) -------------------------------------
  // Vorher stand Passwortfeld + "Uebernehmen"/"Entfernen" direkt in der Listenzeile (eine Spalte
  // "Passwort" neben Name/Link/Angelegt/Status/Aktionen) -- Credential-Regel 4 (maskiert, Auge,
  // Kopieren) war zwar schon erfuellt, aber die Zeile war ueberladen. Jetzt ein eigener Block im
  // "Verwalten"-Panel wie Domain/Kontaktformular/Veroeffentlichen.
  function accessBlockHtml(client) {
    return `
      <h3>Zugriffsschutz</h3>
      <p class="hint">${client.hasPassword ? "Diese Website ist mit einem Passwort geschützt." : "Diese Website ist ohne Passwort frei erreichbar."} ${statusBadge(client.hasPassword)}</p>
      <div class="field-row">
        <div class="field">
          <label for="pw-${client.slug}">${client.hasPassword ? "Neues Passwort" : "Passwort"}</label>
          ${passwordInputHtml(`pw-${client.slug}`)}
        </div>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-sm btn-secondary access-save-btn" data-slug="${client.slug}">Übernehmen</button>
        ${client.hasPassword ? `<button type="button" class="btn btn-sm btn-ghost access-remove-btn" data-slug="${client.slug}">Entfernen</button>` : ""}
      </div>`;
  }

  function wireAccessBlock(scopeEl, client) {
    wirePasswordInputs(scopeEl);
    const pwId = `pw-${client.slug}`;
    scopeEl.querySelector(".access-save-btn").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      const input = document.getElementById(pwId);
      const password = input.value;
      if (!password) return;
      if (passwordTooShort(password)) {
        stackDialog.warn(`Passwort muss mindestens ${PASSWORD_MIN} Zeichen haben.`);
        return;
      }
      btn.disabled = true;
      try {
        await api(`/api/clients/${encodeURIComponent(client.slug)}`, { method: "PATCH", body: JSON.stringify({ password }) });
        await loadList();
      } catch (err) {
        stackDialog.error(err.message);
        btn.disabled = false;
      }
    });
    const removeBtn = scopeEl.querySelector(".access-remove-btn");
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        removeBtn.disabled = true;
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}`, { method: "PATCH", body: JSON.stringify({ password: null }) });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
          removeBtn.disabled = false;
        }
      });
    }
  }

  function manageBlockHtml(client) {
    const ib = client.inbox || {};
    const flag = ib.failed
      ? ` <span class="badge badge-danger">! ${ib.failed} nicht gemailt</span>`
      : ib.unread ? ` <span class="badge badge-info">● ${ib.unread} neu</span>` : "";
    return `<details class="fold">
      <summary>Verwalten <span class="fold-count">Domain · Zugriffsschutz · Kontaktformular · Veröffentlichen</span>${flag}</summary>
      <div class="fold-body manage-grid">
        <section class="manage-block" data-block="domain">${domainBlockHtml(client)}</section>
        <section class="manage-block" data-block="access">${accessBlockHtml(client)}</section>
        <section class="manage-block" data-block="contact">${contactBlockHtml(client)}</section>
        <section class="manage-block" data-block="publish">${publishBlockHtml(client)}</section>
      </div>
    </details>`;
  }

  function wireManageBlock(rowEl, client) {
    wireDomainBlock(rowEl.querySelector('[data-block="domain"]'), client);
    wireAccessBlock(rowEl.querySelector('[data-block="access"]'), client);
    wireContactBlock(rowEl.querySelector('[data-block="contact"]'), client);
    wirePublishBlock(rowEl.querySelector('[data-block="publish"]'), client);
  }

  async function loadList() {
    listBody.innerHTML = `<div class="loading-state" role="status" aria-busy="true"><span class="sr-only">Laedt...</span><div class="skeleton-line" style="width:35%"></div><div class="skeleton-block"></div></div>`;
    let clients;
    try {
      clients = await api("/api/clients");
    } catch (err) {
      listBody.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    if (!clients.length) {
      listBody.innerHTML = `<div class="empty-state"><h2>Noch keine Websites</h2><p>Oben die erste Website anlegen.</p></div>`;
      return;
    }
    const rows = clients
      .map((c) => {
        return `<tr data-slug="${escapeHtml(c.slug)}">
          <td data-card="title">${escapeHtml(c.label)}</td>
          <td data-card="${c.customDomain ? "meta" : "hide"}">${domainCellHtml(c)}</td>
          <td data-card="meta">${linkCellHtml(c.link)}</td>
          <td data-card="status">${statusBadge(c.hasPassword)}</td>
          <td data-card="hide">${fmtDate(c.createdAt)}</td>
          <td class="row-menu-cell"><button type="button" class="btn-icon is-danger delete-btn" data-slug="${escapeHtml(c.slug)}" data-label="${escapeHtml(c.label)}" title="In den Papierkorb" aria-label="${escapeHtml(c.label)} in den Papierkorb legen">${TRASH_ICON}</button></td>
        </tr>
        <tr class="detail-row"><td colspan="6">${manageBlockHtml(c)}</td></tr>`;
      })
      .join("");
    listBody.innerHTML = `<div class="table-wrap"><table class="data-table sites-list">
      <caption class="sr-only">Websites</caption>
      <thead><tr><th scope="col">Website</th><th scope="col">Domain</th><th scope="col">Link</th><th scope="col">Status</th><th scope="col">Angelegt</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;

    wireCopyTextButtons(listBody);
    listBody.querySelectorAll("tr.detail-row").forEach((row, i) => wireManageBlock(row, clients[i]));

    listBody.querySelectorAll(".delete-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await confirmDelete(btn.dataset.slug, btn.dataset.label);
        if (!ok) return;
        try {
          await api(`/api/clients/${encodeURIComponent(btn.dataset.slug)}`, { method: "DELETE", body: JSON.stringify({ confirm: btn.dataset.slug }) });
          await loadList();
          await loadTrash();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    });
  }

  // --- Papierkorb -----------------------------------------------------------------------------
  const trashBody = document.getElementById("trash-body");
  async function loadTrash() {
    let items;
    try {
      items = await api("/api/trash");
    } catch (err) {
      trashBody.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    if (!items.length) {
      trashBody.innerHTML = `<p class="hint">Der Papierkorb ist leer.</p>`;
      return;
    }
    trashBody.innerHTML = `<div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Papierkorb</caption>
      <thead><tr><th scope="col">Website</th><th scope="col">Gelöscht</th><th scope="col">Frist</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${items.map((t) => `<tr data-id="${escapeHtml(t.id)}" data-slug="${escapeHtml(t.slug)}" data-label="${escapeHtml(t.label)}">
        <td>${escapeHtml(t.label)} <span class="mono muted">${escapeHtml(t.slug)}</span>${t.customDomain ? `<br><span class="muted">${escapeHtml(t.customDomain)}</span>` : ""}</td>
        <td>${fmtDateTime(t.deletedAt)}${t.deletedBy ? ` · ${escapeHtml(t.deletedBy)}` : ""}</td>
        <td>endgültig weg ab ${fmtDate(t.purgeAfter)}</td>
        <td class="trash-actions">
          <button type="button" class="btn btn-sm btn-ghost trash-restore-btn">Wiederherstellen</button>
          <button type="button" class="btn btn-sm btn-ghost is-danger trash-purge-btn">Endgültig löschen</button>
        </td>
      </tr>`).join("")}</tbody>
    </table></div>`;
    trashBody.querySelectorAll("tr[data-id]").forEach((row) => {
      const { id, slug, label } = row.dataset;
      row.querySelector(".trash-restore-btn").addEventListener("click", async () => {
        try {
          await api(`/api/trash/${encodeURIComponent(id)}/restore`, { method: "POST", body: "{}" });
          await loadList();
          await loadTrash();
          stackDialog.notice(`„${label}“ ist wiederhergestellt und wieder erreichbar.`);
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
      row.querySelector(".trash-purge-btn").addEventListener("click", async () => {
        const typed = await stackDialog.prompt(`„${label}“ mit allen Dateien, Versionen und Postfach-Nachrichten endgültig löschen? Das lässt sich nicht rückgängig machen. Zum Bestätigen die Adresse „${slug}“ eintippen.`, { title: "Endgültig löschen", confirmLabel: "Endgültig löschen", value: "" });
        if (typed === null || typed === undefined) return;
        if (String(typed).trim() !== slug) {
          stackDialog.warn("Die Adresse stimmt nicht überein — nichts gelöscht.");
          return;
        }
        try {
          await api(`/api/trash/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ confirm: slug }) });
          await loadTrash();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    });
  }

  // --- Protokoll -----------------------------------------------------------------------------
  const LOG_ACTIONS = {
    angelegt: "angelegt",
    "passwort-gesetzt": "Passwort gesetzt",
    "passwort-entfernt": "Passwort entfernt",
    "domain-gesetzt": "Domain hinterlegt",
    "domain-entfernt": "Domain entfernt",
    "kontaktformular-aktiv": "Kontaktformular aktiv",
    "kontaktformular-aus": "Kontaktformular aus",
    veroeffentlicht: "veröffentlicht",
    zurueckgerollt: "zurückgerollt",
    papierkorb: "in den Papierkorb",
    wiederhergestellt: "wiederhergestellt",
    "endgueltig-geloescht": "endgültig gelöscht",
    "nachricht-geloescht": "Postfach-Nachricht gelöscht",
  };
  const logFold = document.getElementById("log-fold");
  const logBody = document.getElementById("log-body");
  async function loadLog() {
    try {
      const rows = await api("/api/log");
      logBody.innerHTML = rows.length
        ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Protokoll</caption>
          <thead><tr><th scope="col">Zeit</th><th scope="col">Website</th><th scope="col">Aktion</th><th scope="col">Wer</th></tr></thead>
          <tbody>${rows.map((r) => `<tr><td>${fmtDateTime(r.ts)}</td><td class="mono">${escapeHtml(r.slug || "-")}</td><td>${escapeHtml(LOG_ACTIONS[r.action] || r.action)}${r.detail ? ` <span class="muted">(${escapeHtml(r.detail)})</span>` : ""}</td><td>${escapeHtml(r.by || "-")}</td></tr>`).join("")}</tbody>
        </table></div>`
        : `<p class="hint">Noch keine Einträge.</p>`;
    } catch (err) {
      logBody.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    }
  }
  logFold.addEventListener("toggle", () => {
    if (logFold.open) loadLog();
  });

  // Adress-Suffix ("sites.kunde.de") kommt zur Laufzeit vom Server statt fest im Markup zu
  // stehen -- dieselbe Domain, die auch tatsaechlich fuer neu angelegte Kunden verwendet wird.
  (async function loadSiteSuffix() {
    const suffixEl = document.getElementById("f-slug-suffix");
    try {
      const me = await api("/api/me");
      if (me && me.siteSuffix) suffixEl.textContent = `(${me.siteSuffix})`;
    } catch (err) {
      /* Label bleibt leer, Anlegen funktioniert trotzdem */
    }
  })();

  const form = document.getElementById("create-form");
  const labelInput = document.getElementById("f-label");
  const slugInput = document.getElementById("f-slug");
  const slugError = document.getElementById("f-slug-error");
  const createError = document.getElementById("create-error");
  const submitBtn = document.getElementById("create-submit");
  let slugTouched = false;

  document.getElementById("f-password-field").insertAdjacentHTML("beforeend", passwordInputHtml("f-password"));
  wirePasswordInputs(document.getElementById("f-password-field"));

  labelInput.addEventListener("input", () => {
    if (!slugTouched) { slugInput.value = slugify(labelInput.value); slugInput.setCustomValidity(""); }
  });
  // Eine eingegebene Adresse wird nicht still umgeschrieben (aus „Ab_c“ wurde „ab-c“): sie wird geprüft und mit
  // Meldung am Feld abgelehnt. Nur der Vorschlag aus dem Namen (oben) ist bereinigt.
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
  function slugProblem(value) {
    if (!value || SLUG_RE.test(value)) return "";
    const hint = slugify(value);
    return "Nur Kleinbuchstaben, Ziffern und Bindestrich, mindestens 2 Zeichen, nicht mit Bindestrich am Anfang." + (SLUG_RE.test(hint) ? ` Vorschlag: „${hint}“.` : "");
  }
  slugInput.addEventListener("input", () => {
    slugTouched = true;
    slugInput.setCustomValidity(slugProblem(slugInput.value.trim()));
    slugError.textContent = "";
  });
  slugInput.addEventListener("change", () => { if (!slugInput.checkValidity()) slugInput.reportValidity(); });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    createError.textContent = "";
    const label = labelInput.value.trim();
    const slug = slugInput.value.trim();
    const password = document.getElementById("f-password").value;
    if (!slug) { slugError.textContent = "Adresse darf nicht leer sein."; return; }
    const problem = slugProblem(slug);
    if (problem) { slugInput.setCustomValidity(problem); slugInput.reportValidity(); return; }
    if (passwordTooShort(password)) {
      createError.textContent = `Passwort muss mindestens ${PASSWORD_MIN} Zeichen haben.`;
      return;
    }

    submitBtn.disabled = true;
    submitBtn.setAttribute("aria-busy", "true");
    try {
      await api("/api/clients", {
        method: "POST",
        body: JSON.stringify({ slug, label, password: password || undefined }),
      });
      form.reset();
      slugInput.setCustomValidity("");
      slugTouched = false;
      await loadList();
    } catch (err) {
      createError.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.removeAttribute("aria-busy");
    }
  });

  loadList();
  loadTrash();
})();
