(function () {
  "use strict";

  // Zeichen aus dem gemeinsamen Satz (shared/icons.js).
  const KEY_ICON = () => stackIcon("key", 14);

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

  // Platzhalter kurz halten: neben Auge, Kopieren und Erzeugen bleibt am Handy wenig Feldbreite.
  function passwordInputHtml(id, placeholder = `mind. ${PASSWORD_MIN} Zeichen`) {
    return `<div class="input-with-actions">
      <input id="${id}" type="password" class="mono" autocomplete="new-password" minlength="${PASSWORD_MIN}" placeholder="${placeholder}">
      <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" aria-label="Passwort anzeigen" aria-pressed="false">${stackIcon("eye", 14)}</button>
      <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" aria-label="Passwort kopieren" title="Passwort kopieren">${stackIcon("copy", 14)}</button>
      <button type="button" class="btn-icon pw-generate-btn" data-target="${id}" aria-label="Zufälliges Passwort erzeugen" title="Zufälliges Passwort erzeugen">${KEY_ICON()}</button>
    </div>`;
  }

  function generatePassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = new Uint32Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  }

  function wirePasswordInputs(scopeEl) {
    // Aufdecken mit aria-pressed und automatischem Wieder-Maskieren (stackReveal), Kopieren mit Rückmeldung (stackCopy).
    const reveals = new Map();
    scopeEl.querySelectorAll(".pw-reveal-btn").forEach((btn) => {
      const input = document.getElementById(btn.dataset.target);
      if (input) reveals.set(btn.dataset.target, stackReveal(btn, input));
    });
    scopeEl.querySelectorAll(".pw-copy-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target);
        if (input) stackCopy(btn, input.value || "", { announce: "Passwort kopiert" });
      });
    });
    scopeEl.querySelectorAll(".pw-generate-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target);
        input.value = generatePassword();
        const reveal = reveals.get(btn.dataset.target);
        if (reveal) reveal.show();
        else input.type = "text";
      });
    });
  }

  async function api(path, options) {
    let res;
    try {
      res = await fetch(path, {
        headers: { "Content-Type": "application/json" },
        ...options,
      });
    } catch (err) {
      throw new Error(friendlyFetchError(err));
    }
    let body = null;
    try { body = await res.json(); } catch (err) { /* z.B. 204 ohne Body */ }
    if (!res.ok) throw friendlyFetchError.httpError(res, body);
    return body;
  }

  // Link als Text + Kopieren-Icon (Design-Runde 2, Paket d2-klein): vorher ein schreibgeschuetztes
  // Eingabefeld, das wie ein Formularfeld aussah, obwohl man darin nichts eintippt. Jetzt ein
  // normaler Link zum Anklicken (neuer Tab -- Adresse nach aussen, Regel 7a.3) plus Kopieren-Knopf.
  function linkCellHtml(link) {
    return `<span class="link-cell"><a class="mono hit-area" href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(link)}</a>
      <button type="button" class="btn-icon copy-text-btn" data-copy-text="${escapeHtml(link)}" title="Link kopieren" aria-label="Link kopieren">${stackIcon("copy", 14)}</button></span>`;
  }

  // Adress-Zelle der Liste (WZ-08): Link und – falls hinterlegt – die eigene Kundendomain mit demselben Status-Badge
  // wie im Verwalten-Panel in EINER Spalte (vorher zwei, die Domain-Spalte war fast immer leer).
  function addressCellHtml(client) {
    const cd = client.customDomain;
    const domain = cd ? `<div class="site-domain"><span class="mono">${escapeHtml(cd.host)}</span> ${verifyBadge(cd.hostVerified)}</div>` : "";
    return linkCellHtml(client.link) + domain;
  }

  // Ein Kopieren-Knopf fuer beliebigen Text ueber `data-copy-text` (statt einer Eingabefeld-ID wie
  // bisher `wireLinkCopyButtons`/`wirePasswordInputs.pw-copy-btn`) -- fuer die Link-Spalte, die kein
  // Feld mehr ist. `dataset.copyWired` verhindert doppelte Listener, weil loadList() bei jedem Reload
  // neu rendert, aber wireCopyTextButtons() global auf listBody haengt.
  function wireCopyTextButtons(scopeEl) {
    scopeEl.querySelectorAll("[data-copy-text]").forEach((btn) => {
      if (btn.dataset.copyWired) return;
      btn.dataset.copyWired = "1";
      btn.addEventListener("click", () => stackCopy(btn, btn.dataset.copyText || "", { announce: "Link kopiert" }));
    });
  }

  // Datum/Zeit ueber shared/format.js (Playbook 1c) statt eigener toLocaleString-Optionen.
  function fmtDate(iso) {
    return window.stackFormat ? window.stackFormat.date(iso) : (iso || "-");
  }

  // Löschen in den Papierkorb: die Adresse muss eingetippt werden (stackDialog.open, AX-06) — der Knopf bleibt bis
  // dahin gesperrt. Schließen auf jedem anderen Weg (Abbrechen, Esc, Hintergrund) heißt: nein.
  function confirmDelete(slug, label) {
    return new Promise((resolve) => {
      let answered = false;
      const finish = (value) => {
        if (answered) return;
        answered = true;
        resolve(value);
      };
      const dlg = stackDialog.open(
        `<h2>Website in den Papierkorb legen?</h2>
        <p>Website <strong>${escapeHtml(label)}</strong> (<span class="mono">${escapeHtml(slug)}</span>) ist sofort
        nicht mehr erreichbar, eine eigene Domain wird frei. Dateien, Versionen und Einstellungen bleiben
        30 Tage im Papierkorb und lassen sich dort wiederherstellen.</p>
        <p><label for="confirm-slug-input">Zum Bestätigen Adresse eintippen: <strong class="mono">${escapeHtml(slug)}</strong></label></p>
        <input type="text" id="confirm-slug-input" class="mono" autocomplete="off" style="width:100%">
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="confirm-cancel">Abbrechen</button>
          <button type="button" class="btn btn-danger" id="confirm-delete" disabled>In den Papierkorb</button>
        </div>`,
        { onClose: () => finish(false) }
      );
      const input = dlg.card.querySelector("#confirm-slug-input");
      const delBtn = dlg.card.querySelector("#confirm-delete");
      input.addEventListener("input", () => { delBtn.disabled = input.value !== slug; });
      dlg.card.querySelector("#confirm-cancel").addEventListener("click", () => dlg.close());
      delBtn.addEventListener("click", () => {
        finish(true);
        dlg.close();
      });
    });
  }

  const listBody = document.getElementById("list-body");

  // Status nie nur ueber Farbe -- Zeichen + Wort auch hier (vorher ohne Zeichen). "Geschuetzt" ist
  // kein Fehlerzustand (ein Passwort ist eine bewusste Einstellung), deshalb neutral als
  // badge-info mit Schloss statt "!"/badge-warn (Nachbesserung d2-fix).
  function statusBadge(hasPassword) {
    return hasPassword
      ? `<span class="badge badge-info">${stackIcon("lock", 12)} Geschützt</span>`
      : `<span class="badge st-ok">✓ Offen</span>`;
  }

  // Status nie nur ueber Farbe: jedes Badge traegt zusaetzlich ein Zeichen/Wort.
  function verifyBadge(verified) {
    return verified
      ? `<span class="badge st-ok">✓ Aktiv</span>`
      : `<span class="badge st-warn">… ausstehend</span>`;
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
      <p class="hint" id="dom-verify-result-${client.slug}" role="status"></p>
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
        stackDialog.clearFieldError(scopeEl);
        saveBtn.disabled = true;
        try {
          await api(`/api/clients/${encodeURIComponent(client.slug)}/domain`, {
            method: "POST",
            body: JSON.stringify({ host: hostInput.value.trim(), withRedirect }),
          });
          await loadList();
        } catch (err) {
          stackDialog.fieldError(scopeEl, err.message, hostInput);
        } finally {
          saveBtn.disabled = false;
        }
      });
    }
    const verifyBtn = scopeEl.querySelector(".domain-verify-btn");
    if (verifyBtn) {
      verifyBtn.addEventListener("click", async () => {
        const resultEl = document.getElementById(`dom-verify-result-${client.slug}`);
        stackDialog.clearFieldError(scopeEl);
        verifyBtn.disabled = true;
        verifyBtn.setAttribute("aria-busy", "true");
        try {
          const r = await api(`/api/clients/${encodeURIComponent(client.slug)}/domain/verify`, { method: "POST", body: JSON.stringify({}) });
          const parts = [];
          parts.push(r.host.ok ? `${r.host.value}: ✓ verifiziert (${r.host.via === "cname" ? "CNAME" : "A-Eintrag"})` : `${r.host.value}: ✕ nicht gefunden — ${verifyReasonText(r.host)}`);
          if (r.redirect) {
            parts.push(r.redirect.ok ? `${r.redirect.value}: ✓ verifiziert` : `${r.redirect.value}: ✕ ${verifyReasonText(r.redirect)}`);
          }
          const resultText = parts.join(" · ") + (r.referenceIp ? ` (Server-IP aktuell: ${r.referenceIp})` : "");
          resultEl.textContent = resultText;
          await loadList();
          // loadList() zeichnet das offene Panel neu (syncManage) — das Prüfergebnis soll danach stehen bleiben.
          const freshEl = document.getElementById(`dom-verify-result-${client.slug}`);
          if (freshEl) freshEl.textContent = resultText;
        } catch (err) {
          // Fehler als Fehlermeldung (Rolle alert, „✕“-Zeichen aus fieldError), nicht als grauer Hinweis.
          resultEl.textContent = "";
          stackDialog.fieldError(scopeEl, err.message);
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
      <div class="actions">
        <button type="button" class="btn btn-sm btn-secondary contact-save-btn" data-slug="${client.slug}">Speichern</button>
        ${cf.enabled ? `<button type="button" class="btn btn-sm btn-ghost contact-disable-btn" data-slug="${client.slug}">Deaktivieren</button>` : ""}
      </div>
      ${inboxSummaryHtml(client)}`;
  }

  // --- Kontaktformular-Postfach -----------------------------------------------------------------
  // Jede Einsendung liegt hier, auch wenn der Mailversand scheiterte. Status immer als Wort + Zeichen.
  const MAIL_STATUS = {
    gesendet: `<span class="badge st-ok">✓ gemailt</span>`,
    fehlgeschlagen: `<span class="badge st-crit">! Versand fehlgeschlagen</span>`,
    ausstehend: `<span class="badge st-warn">… Versand offen</span>`,
  };
  function inboxSummaryHtml(client) {
    const ib = client.inbox || { total: 0, unread: 0, failed: 0 };
    if (!ib.total) return `<p class="hint">Postfach: noch keine Nachrichten.</p>`;
    return `<details class="fold inbox-fold" data-slug="${escapeHtml(client.slug)}">
      <summary>Postfach <span class="fold-count">${ib.total} Nachricht${ib.total === 1 ? "" : "en"}${ib.unread ? ` · ${ib.unread} neu` : ""}${ib.failed ? ` · ${ib.failed} nicht gemailt` : ""}</span></summary>
      <div class="fold-body inbox-body">${stackText.loadingHtml()}</div>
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
      stackDialog.clearFieldError(scopeEl);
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
        stackDialog.fieldError(scopeEl, err.message);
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
          <td>Version ${v.n}${isCurrent ? ` <span class="badge st-ok">✓ aktuell</span>` : ""}</td>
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
      <div class="actions">
        <button type="button" class="btn btn-sm btn-secondary publish-btn" data-slug="${client.slug}">${stackIcon("upload", 14)} Veröffentlichen</button>
      </div>
      ${versions.length ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Versionen</caption>
        <thead><tr><th scope="col">Version</th><th scope="col">Veröffentlicht</th><th scope="col">Umfang</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>` : `<p class="hint">Noch keine ZIP-Veröffentlichung — die Website liegt (falls vorhanden) noch im per scp befüllten Ordner.</p>`}`;
  }

  function wirePublishBlock(scopeEl, client) {
    scopeEl.querySelector(".publish-btn").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      stackDialog.clearFieldError(scopeEl);
      const fileInput = document.getElementById(`pub-file-${client.slug}`);
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        stackDialog.fieldError(scopeEl, "Bitte eine ZIP-Datei auswählen.", fileInput);
        return;
      }
      const form = new FormData();
      form.append("zip", file, file.name);
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      try {
        let res;
        try {
          res = await fetch(`/api/clients/${encodeURIComponent(client.slug)}/publish`, { method: "POST", body: form });
        } catch (err) {
          throw new Error(friendlyFetchError(err));
        }
        let body = null;
        try { body = await res.json(); } catch (err) { /* ignore */ }
        if (!res.ok) throw friendlyFetchError.httpError(res, body);
        await loadList();
      } catch (err) {
        stackDialog.fieldError(scopeEl, err.message);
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

  // --- Verwalten im Seitenpanel (WZ-08) ------------------------------------------------------------
  // Die ganze Zeile öffnet das Panel (vorher eine zweite Tabellenzeile „Verwalten“ je Website, bei sieben Websites
  // vierzehn Zeilen). Vier Reiter statt vier Blöcke untereinander; die Blöcke selbst und ihre ids sind unverändert.
  let clientsCache = [];
  let manage = null; // { slug, tab, panel }
  const MANAGE_TABS = [["domain", "Domain"], ["access", "Zugriffsschutz"], ["contact", "Kontaktformular"], ["publish", "Veröffentlichen"]];

  // Hinweis auf Nachrichten, die Aufmerksamkeit brauchen (stand vorher am Kopf der Verwalten-Zeile).
  function inboxFlagHtml(client) {
    const ib = client.inbox || {};
    if (ib.failed) return `<span class="badge st-crit">! ${ib.failed} nicht gemailt</span>`;
    if (ib.unread) return `<span class="badge badge-info">● ${ib.unread} neu</span>`;
    return "";
  }

  function manageBodyHtml(client, tab) {
    const blocks = { domain: domainBlockHtml, access: accessBlockHtml, contact: contactBlockHtml, publish: publishBlockHtml };
    const tabs = MANAGE_TABS.map(([key, label]) => {
      const on = key === tab;
      return `<button type="button" role="tab" id="mt-${key}" class="tab-btn${on ? " active" : ""}" aria-selected="${on}" aria-controls="mp-${key}" data-tab="${key}">${label}${key === "contact" ? " " + inboxFlagHtml(client) : ""}</button>`;
    }).join("");
    const panels = MANAGE_TABS.map(([key]) =>
      `<section class="manage-block" role="tabpanel" id="mp-${key}" aria-labelledby="mt-${key}" data-block="${key}" ${key === tab ? "" : "hidden"}>${blocks[key](client)}</section>`
    ).join("");
    return `<div class="tabs" role="tablist" aria-label="Verwalten" id="manage-tabs">${tabs}</div>${panels}`;
  }

  function renderManage() {
    const client = clientsCache.find((c) => c.slug === manage.slug);
    const body = manage.panel.querySelector(".sidepanel-body");
    // Auch „Fokus auf <body>“ zählt: der gedrückte Knopf (Speichern, Übernehmen …) ist während des Aufrufs gesperrt und
    // verliert dabei den Fokus — ohne Rückholen ins Panel ginge Esc ins Leere (der Esc-Griff hängt am Panel).
    const hadFocus = body.contains(document.activeElement) || !document.activeElement || document.activeElement === document.body;
    body.innerHTML = manageBodyHtml(client, manage.tab);
    wireDomainBlock(body.querySelector('[data-block="domain"]'), client);
    wireAccessBlock(body.querySelector('[data-block="access"]'), client);
    wireContactBlock(body.querySelector('[data-block="contact"]'), client);
    wirePublishBlock(body.querySelector('[data-block="publish"]'), client);
    wireTablist(body.querySelector("#manage-tabs"), (tab) => {
      manage.tab = tab.dataset.tab;
      body.querySelectorAll('[role="tab"]').forEach((t) => {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.classList.toggle("active", on);
        t.tabIndex = on ? 0 : -1;
      });
      body.querySelectorAll('[role="tabpanel"]').forEach((p) => { p.hidden = p.dataset.block !== manage.tab; });
      tab.focus();
    });
    if (hadFocus) body.querySelector('[role="tab"][aria-selected="true"]').focus();
  }

  function openManage(slug, tab, opener) {
    const client = clientsCache.find((c) => c.slug === slug);
    if (!client) return;
    if (manage) manage.panel.close("replace", { force: true });
    const panel = stackDialog.open(
      `<div class="sidepanel-head">
        <h2>${escapeHtml(client.label)} <span class="muted">verwalten</span></h2>
        <button type="button" class="icon-btn manage-close" aria-label="Schließen">${stackIcon("close")}</button>
      </div>
      <div class="sidepanel-body"></div>`,
      {
        drawer: true, className: "manage-panel", returnFocusTo: opener, initialFocus: false,
        onClose: () => {
          if (manage && manage.panel === panel) manage = null;
          // Nach Speichern & Co. hat loadList() die Liste neu gezeichnet, der Öffner ist weg: Fokus auf den Zeilen-Link
          // derselben Website statt auf <body>.
          const lost = !document.activeElement || document.activeElement === document.body;
          const again = lost && listBody.querySelector(`.manage-open[data-slug="${CSS.escape(slug)}"]`);
          if (again) again.focus();
        },
      }
    );
    manage = { slug, tab: tab || "domain", panel };
    panel.querySelector(".manage-close").addEventListener("click", () => panel.close());
    renderManage();
    panel.querySelector('[role="tab"][aria-selected="true"]').focus();
  }

  // Nach jedem Neuladen der Liste (Speichern, Prüfen, Veröffentlichen …) zeigt ein offenes Panel den neuen Stand;
  // ist die Website inzwischen weg (Papierkorb), schließt es.
  function syncManage() {
    if (!manage) return;
    if (!clientsCache.some((c) => c.slug === manage.slug)) manage.panel.close("gone", { force: true });
    else renderManage();
  }

  async function loadList() {
    listBody.innerHTML = `<div class="loading-state" role="status" aria-busy="true"><span class="sr-only">${stackText.LOADING}</span><div class="skeleton-line w-35"></div><div class="skeleton-block"></div></div>`;
    let clients;
    try {
      clients = await api("/api/clients");
    } catch (err) {
      listBody.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    if (!clients.length) {
      clientsCache = [];
      syncManage();
      listBody.innerHTML = `<div class="empty-state"><h2>Noch keine Websites</h2><p>Oben die erste Website anlegen.</p></div>`;
      return;
    }
    clientsCache = clients;
    const rows = clients
      .map((c) => {
        const flag = inboxFlagHtml(c);
        return `<tr data-slug="${escapeHtml(c.slug)}" data-row-menu="">
          <td data-card="title"><button type="button" class="row-link manage-open" data-slug="${escapeHtml(c.slug)}">${escapeHtml(c.label)}</button>${flag ? " " + flag : ""}</td>
          <td data-card="meta">${addressCellHtml(c)}</td>
          <td data-card="status">${statusBadge(c.hasPassword)}</td>
          <td data-card="hide">${fmtDate(c.createdAt)}</td>
          <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.label}`) : ""}<div data-row-actions hidden><button type="button" class="btn-danger delete-btn" data-slug="${escapeHtml(c.slug)}" data-label="${escapeHtml(c.label)}">In den Papierkorb legen</button></div></td>
        </tr>`;
      })
      .join("");
    listBody.innerHTML = `<div class="table-wrap"><table class="data-table sites-list">
      <caption class="sr-only">Websites — Zeile öffnet die Verwaltung der Website</caption>
      <thead><tr><th scope="col">Website</th><th scope="col">Adresse</th><th scope="col">Status</th><th scope="col">Angelegt</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;

    wireCopyTextButtons(listBody);
    listBody.querySelectorAll(".manage-open").forEach((btn) => {
      btn.addEventListener("click", () => openManage(btn.dataset.slug, "domain", btn));
    });
    syncManage();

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
    if (!trashBody.firstChild) stackText.loading(trashBody);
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
      <tbody>${items.map((t) => `<tr data-id="${escapeHtml(t.id)}" data-slug="${escapeHtml(t.slug)}" data-label="${escapeHtml(t.label)}" data-row-menu="">
        <td>${escapeHtml(t.label)} <span class="mono muted">${escapeHtml(t.slug)}</span>${t.customDomain ? `<br><span class="muted">${escapeHtml(t.customDomain)}</span>` : ""}</td>
        <td>${fmtDateTime(t.deletedAt)}${t.deletedBy ? ` · ${escapeHtml(t.deletedBy)}` : ""}</td>
        <td>endgültig weg ab ${fmtDate(t.purgeAfter)}</td>
        <td class="trash-actions row-menu-cell">
          <button type="button" class="btn btn-sm btn-secondary trash-restore-btn">Wiederherstellen</button>
          ${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${t.label}`) : ""}<div data-row-actions hidden><button type="button" class="btn-danger trash-purge-btn">Endgültig löschen</button></div>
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
    stackText.loading(logBody);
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
  const submitBtn = document.getElementById("create-submit");
  let slugTouched = false;

  // Bedeutung von „leer“ als Hinweis, nicht im Platzhalter (AX-02, Schlussreview W3): der verschwindet beim Tippen.
  document.getElementById("f-password-field").insertAdjacentHTML("beforeend", passwordInputHtml("f-password") +
    '<span class="hint" id="f-password-hint">Leer lassen: die Seite ist ohne Passwort erreichbar.</span>');
  document.getElementById("f-password").setAttribute("aria-describedby", "f-password-hint");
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
  });
  slugInput.addEventListener("change", () => { if (!slugInput.checkValidity()) slugInput.reportValidity(); });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    stackDialog.clearFieldError(form);
    const label = labelInput.value.trim();
    const slug = slugInput.value.trim();
    const password = document.getElementById("f-password").value;
    if (!slug) { stackDialog.fieldError(form, "Adresse darf nicht leer sein.", slugInput); return; }
    const problem = slugProblem(slug);
    if (problem) { slugInput.setCustomValidity(problem); slugInput.reportValidity(); return; }
    if (passwordTooShort(password)) {
      stackDialog.fieldError(form, `Passwort muss mindestens ${PASSWORD_MIN} Zeichen haben.`, "f-password");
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
      stackDialog.fieldError(form, err.message);
    } finally {
      submitBtn.disabled = false;
      submitBtn.removeAttribute("aria-busy");
    }
  });

  loadList();
  loadTrash();

  // Unbekannte Adresse („#/gibtsnicht", altes Lesezeichen): Hinweis und Rückfall auf die Startansicht (RA-01)
  // statt stumm die Startansicht unter der falschen Adresse. „#/?…" (Reiter in der Adresse) und Sprungmarken
  // wie „#main" sind keine Ansichten.
  function checkUnknownHash() {
    if (/^#\/[^?]/.test(location.hash) && window.stackShell && window.stackShell.unknownRoute) window.stackShell.unknownRoute({ home: "#/" });
  }
  window.addEventListener("hashchange", checkUnknownHash);
  setTimeout(checkUnknownHash, 0);
})();
