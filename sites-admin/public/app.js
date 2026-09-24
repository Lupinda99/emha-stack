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

  function copyLinkButtonHtml(id, link) {
    return `<div class="input-with-actions">
      <input id="${id}" type="text" class="mono" readonly value="${escapeHtml(link)}">
      <button type="button" class="btn-icon link-copy-btn" data-target="${id}" title="Link kopieren">${COPY_ICON}</button>
    </div>`;
  }

  function wireLinkCopyButtons(scopeEl) {
    scopeEl.querySelectorAll(".link-copy-btn").forEach((btn) => {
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
  }

  function fmtDate(iso) {
    if (!iso) return "-";
    try {
      return new Date(iso).toLocaleDateString("de-DE", { year: "numeric", month: "2-digit", day: "2-digit" });
    } catch (err) {
      return iso;
    }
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
        <h2>Kunde loeschen?</h2>
        <p>Kunde <strong>${escapeHtml(label)}</strong> (<span class="mono">${escapeHtml(slug)}</span>) wird
        inklusive aller abgelegten Dateien endgueltig entfernt. Der Link funktioniert danach nicht mehr.</p>
        <p>Zum Bestaetigen Slug eintippen: <strong class="mono">${escapeHtml(slug)}</strong></p>
        <input type="text" id="confirm-slug-input" class="mono" autocomplete="off" style="width:100%">
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="confirm-cancel">Abbrechen</button>
          <button type="button" class="btn btn-danger" id="confirm-delete" disabled>Endgueltig loeschen</button>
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
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) closeDialog(); });

  const listBody = document.getElementById("list-body");

  function statusBadge(hasPassword) {
    return hasPassword
      ? `<span class="badge badge-warn">geschuetzt</span>`
      : `<span class="badge badge-ok">offen</span>`;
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
      listBody.innerHTML = `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Oben den ersten Kunden anlegen.</p></div>`;
      return;
    }
    const rows = clients
      .map((c, i) => {
        const linkId = `link-${i}`;
        const pwId = `pw-${i}`;
        return `<tr data-slug="${escapeHtml(c.slug)}">
          <td>${escapeHtml(c.label)}</td>
          <td>${copyLinkButtonHtml(linkId, c.link)}</td>
          <td>${fmtDate(c.createdAt)}</td>
          <td>${statusBadge(c.hasPassword)}</td>
          <td class="col-pw">${passwordInputHtml(pwId)}
            <button type="button" class="btn btn-sm btn-ghost pw-save-btn" data-slug="${escapeHtml(c.slug)}" data-target="${pwId}">Uebernehmen</button>
            ${c.hasPassword ? `<button type="button" class="btn btn-sm btn-ghost pw-remove-btn" data-slug="${escapeHtml(c.slug)}">Entfernen</button>` : ""}
          </td>
          <td><button type="button" class="btn-icon is-danger delete-btn" data-slug="${escapeHtml(c.slug)}" data-label="${escapeHtml(c.label)}" title="Loeschen">${TRASH_ICON}</button></td>
        </tr>`;
      })
      .join("");
    listBody.innerHTML = `<div class="table-wrap"><table class="table">
      <caption class="sr-only">Kundenliste</caption>
      <thead><tr><th scope="col">Kunde</th><th scope="col">Link</th><th scope="col">Angelegt</th><th scope="col">Status</th><th scope="col">Passwort</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;

    wireLinkCopyButtons(listBody);
    wirePasswordInputs(listBody);

    listBody.querySelectorAll(".pw-save-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const input = document.getElementById(btn.dataset.target);
        const password = input.value;
        if (!password) return;
        if (passwordTooShort(password)) {
          stackDialog.warn(`Passwort muss mindestens ${PASSWORD_MIN} Zeichen haben.`);
          return;
        }
        btn.disabled = true;
        try {
          await api(`/api/clients/${encodeURIComponent(btn.dataset.slug)}`, {
            method: "PATCH",
            body: JSON.stringify({ password }),
          });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
          btn.disabled = false;
        }
      });
    });
    listBody.querySelectorAll(".pw-remove-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await api(`/api/clients/${encodeURIComponent(btn.dataset.slug)}`, {
            method: "PATCH",
            body: JSON.stringify({ password: null }),
          });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
          btn.disabled = false;
        }
      });
    });
    listBody.querySelectorAll(".delete-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await confirmDelete(btn.dataset.slug, btn.dataset.label);
        if (!ok) return;
        try {
          await api(`/api/clients/${encodeURIComponent(btn.dataset.slug)}`, { method: "DELETE" });
          await loadList();
        } catch (err) {
          stackDialog.error(err.message);
        }
      });
    });
  }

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
    if (!slugTouched) slugInput.value = slugify(labelInput.value);
  });
  slugInput.addEventListener("input", () => {
    slugTouched = true;
    slugInput.value = slugify(slugInput.value);
    slugError.textContent = "";
  });

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    createError.textContent = "";
    const label = labelInput.value.trim();
    const slug = slugInput.value.trim();
    const password = document.getElementById("f-password").value;
    if (!slug) { slugError.textContent = "Adresse darf nicht leer sein."; return; }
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
})();
