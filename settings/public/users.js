// Bereich „Benutzer“ (früher „Benutzer & Rechte“) des Einstellungen-Portals (Vertrag Abschnitt 6 und 8).
//
//   window.settingsUsers.render(container, ctx)
//     container  leeres Element im Reiter; wird vollständig von hier gefüllt
//     ctx        optional: { toast(text, kind?), apiBase = "/api/users" }
//
// Bausteine aus /shared: tokens.css (.toolbar, .data-table, .sidepanel, .badge, .field …),
// dialog.js (window.stackDialog.trap/release, fieldError), icons.js, copy.js. Status nie nur per Farbe (Zeichen + Wort).
// Eigene Regeln dieses Bereichs (.su-*) stehen in styles.css.
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function fmtDate(iso) {
    if (!iso) return "nie";
    const d = new Date(iso);
    if (isNaN(d)) return "–";
    return d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  // „Dora Neu“ → „d.neu“ (Vorschlag, solange der Benutzername nicht selbst getippt wurde).
  function suggestUsername(name) {
    const map = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
    const parts = String(name || "")
      .toLowerCase()
      .replace(/[äöüß]/g, (c) => map[c])
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/[^a-z0-9\s-]/g, "")
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return "";
    if (parts.length === 1) return parts[0];
    return `${parts[0][0]}.${parts[parts.length - 1]}`;
  }

  // Fehlerobjekt aus einer Serverantwort. Die Routen antworten mit { error: <Code>, message: <Text> }:
  // der lesbare Text gewinnt (auch bei 502, dort steht z. B. „Dienstkonto fehlt ein Recht“); ein reiner
  // Code ohne Text (roles: „ungueltig“, „name-vergeben“) wird nie angezeigt, dann greift die gemeinsame Meldung.
  function httpFail(res, data) {
    data = data && typeof data === "object" ? data : {};
    const text = typeof data.message === "string" ? data.message.trim() : "";
    let err;
    if (text) {
      err = new Error(text);
      err.status = res ? res.status : 0;
      err.data = data;
    } else {
      const isCode = typeof data.error === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(data.error);
      const fieldsOnly = isCode && data.fields && typeof data.fields === "object";
      err = friendlyFetchError.httpError(res, isCode ? { ...data, error: fieldsOnly ? "Bitte die markierten Felder prüfen." : undefined } : data);
    }
    err.code = data.error;
    err.fields = data.fields;
    return err;
  }

  function render(container, ctx) {
    ctx = ctx || {};
    const apiBase = ctx.apiBase || "/api/users";

    const state = { data: null, roles: null, scopes: null, scopeError: null, q: "", status: "alle", module: "", internal: false, error: null };
    let panel = null;

    function toast(text, kind) {
      if (typeof ctx.toast === "function") return ctx.toast(text, kind);
      const region = container.querySelector(".su-live");
      if (region) region.textContent = text;
    }

    async function api(path, opts) {
      opts = opts || {};
      let res;
      try {
        res = await fetch(apiBase + path, {
          method: opts.method || "GET",
          headers: opts.body ? { "content-type": "application/json" } : undefined,
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          credentials: "same-origin",
        });
      } catch (err) {
        throw new Error(friendlyFetchError(err));
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw httpFail(res, data);
      return data;
    }

    container.innerHTML = `
      <div class="stack">
        <div class="su-callouts"></div>
        <div class="toolbar su-toolbar" role="search">
          <div class="field su-search">
            <label class="sr-only" for="su-q">Benutzer suchen</label>
            <input id="su-q" type="search" placeholder="Name, Benutzername oder E-Mail" autocomplete="off">
          </div>
          <div class="field">
            <label class="sr-only" for="su-status">Status</label>
            <select id="su-status">
              <option value="alle">Alle Status</option>
              <option value="aktiv">Aktiv</option>
              <option value="inaktiv">Inaktiv</option>
            </select>
          </div>
          <div class="field">
            <label class="sr-only" for="su-module">App</label>
            <select id="su-module"><option value="">Alle Apps</option></select>
          </div>
          <label class="cluster su-internal-toggle"><input type="checkbox" id="su-internal"> Interne Konten</label>
          <button type="button" class="btn btn-ghost btn-sm su-reset hidden">Zurücksetzen</button>
          <span class="spacer"></span>
        </div>
        <p class="muted su-count" aria-live="polite"></p>
        <div class="su-list"><div class="loading-state"><span class="spinner" aria-hidden="true"></span> Benutzer werden aus Authentik geladen …</div></div>
        <div class="sr-only su-live" role="status" aria-live="polite"></div>
      </div>`;

    const $ = (sel) => container.querySelector(sel);
    $("#su-q").addEventListener("input", (e) => {
      state.q = e.target.value.trim().toLowerCase();
      renderList();
    });
    $("#su-status").addEventListener("change", (e) => {
      state.status = e.target.value;
      renderList();
    });
    $("#su-module").addEventListener("change", (e) => {
      state.module = e.target.value;
      renderList();
    });
    $("#su-internal").addEventListener("change", (e) => {
      state.internal = e.target.checked;
      load();
    });
    $(".su-reset").addEventListener("click", () => {
      state.q = "";
      state.status = "alle";
      state.module = "";
      $("#su-q").value = "";
      $("#su-status").value = "alle";
      $("#su-module").value = "";
      renderList();
    });
    if (ctx.actionsEl) {
      ctx.actionsEl.innerHTML = '<button type="button" class="btn btn-primary" id="su-new-hdr" data-shortcut="new">' + stackIcon("plus") + " Benutzer anlegen</button>";
      ctx.actionsEl.querySelector("#su-new-hdr").addEventListener("click", (e) => switchPanel(null, e.currentTarget));
    }

    function moduleLabel(slug) {
      const m = state.data && state.data.modules.find((x) => x.slug === slug);
      return m ? m.label : slug;
    }

    function renderCallouts() {
      const box = $(".su-callouts");
      const parts = [];
      if (state.error) {
        parts.push(`<div class="callout callout-danger" role="alert"><strong>! Authentik:</strong> ${esc(state.error)}</div>`);
      } else if (state.data && state.data.mailConfigured === false) {
        parts.push(
          `<div class="callout">i Kein E-Mail-Konnektor eingerichtet: Einladungen und Passwort-Links werden nach dem Anlegen einmalig angezeigt und müssen von Hand weitergegeben werden.</div>`
        );
      }
      box.innerHTML = parts.join("");
    }

    function filtered() {
      if (!state.data) return [];
      return state.data.users.filter((u) => {
        if (state.status === "aktiv" && !u.active) return false;
        if (state.status === "inaktiv" && u.active) return false;
        if (state.module === "__admin" && !u.admin) return false;
        if (state.module && state.module !== "__admin" && !u.modules.includes(state.module)) return false;
        if (state.q) {
          const hay = `${u.name} ${u.username} ${u.email}`.toLowerCase();
          if (!hay.includes(state.q)) return false;
        }
        return true;
      });
    }

    function statusCell(u) {
      return u.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Inaktiv</span>';
    }

    function modsCell(u) {
      const chips = [];
      if (u.admin) chips.push('<span class="badge badge-info">Administrator</span>');
      else if (u.superuser) chips.push('<span class="badge badge-info">Superuser</span>');
      // Bis zu drei Apps einzeln, darüber eine Zusammenfassung („12 Apps“) mit allen Namen im
      // title und für Screenreader — sonst bricht die Badge-Reihe mehrzeilig um und bläht die Zeile auf.
      if (u.modules.length <= 3) {
        for (const s of u.modules) chips.push(`<span class="badge">${esc(moduleLabel(s))}</span>`);
      } else {
        const names = u.modules.map(moduleLabel).join(", ");
        chips.push(`<span class="badge" title="${esc(names)}">${u.modules.length} Apps<span class="sr-only">: ${esc(names)}</span></span>`);
      }
      // Rollen (Rechtegruppen, Bereich „Rollen“) — nur die Namen; ohne Rolle gelten die Standardrechte.
      const roleIds = (state.roles && state.roles.assignments[String(u.username)]) || [];
      for (const id of roleIds) {
        const r = state.roles.roles.find((x) => x.id === id);
        if (r) chips.push(`<span class="badge st-ok">Rolle: ${esc(r.name)}</span>`);
      }
      // Eigener Kundenkreis (übersteuert die Rollen); den wirksamen zeigt das Panel.
      const own = state.scopes && state.scopes.users[String(u.username)];
      if (own) {
        const n = own.customers.length + own.groups.length;
        const text = own.mode === "alle" ? "alle Kunden" : n ? `${own.customers.length} Kunden, ${own.groups.length} Gruppen` : "kein Kunde";
        chips.push(`<span class="badge st-warn">Kundenkreis: ${esc(text)}</span>`);
      }
      if (!chips.length) chips.push('<span class="muted">keine</span>');
      return `<div class="su-mods">${chips.join("")}</div>`;
    }

    function renderList() {
      const list = $(".su-list");
      const active = state.q || state.status !== "alle" || state.module;
      $(".su-reset").classList.toggle("hidden", !active);
      if (!state.data) return;
      const rows = filtered();
      const total = state.data.users.length;
      $(".su-count").textContent = rows.length === total ? `${total} Benutzer` : `${rows.length} von ${total} Benutzern`;
      if (!rows.length) {
        list.innerHTML = `<div class="empty-state"><p>${total ? "Kein Benutzer passt zu den Filtern." : "Noch keine Benutzer."}</p></div>`;
        return;
      }
      list.innerHTML = `
        <div class="table-wrap">
          <table class="data-table su-table">
            <caption class="sr-only">Benutzer mit Status, letztem Login und freigeschalteten Apps</caption>
            <thead><tr>
              <th scope="col">Name</th><th scope="col" class="su-col-user">Benutzername</th><th scope="col" class="su-col-email">E-Mail</th>
              <th scope="col">Status</th><th scope="col" class="su-col-login">Letzter Login</th><th scope="col">Apps</th>
            </tr></thead>
            <tbody>
              ${rows
                .map(
                  (u) => `<tr data-pk="${esc(u.pk)}">
                <th scope="row"><button type="button" class="row-link su-open" data-pk="${esc(u.pk)}">${esc(u.name || u.username)}</button>${u.readonly ? ' <span class="badge">nur lesend</span>' : ""}</th>
                <td class="mono su-col-user">${esc(u.username)}</td>
                <td class="su-col-email">${esc(u.email) || '<span class="muted">–</span>'}</td>
                <td class="su-nowrap">${statusCell(u)}</td>
                <td class="su-col-login su-nowrap">${esc(fmtDate(u.lastLogin))}</td>
                <td>${modsCell(u)}</td>
              </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`;
      // Die ganze Zeile öffnet über den Zeilen-Link (.row-link, Playbook 7a) — kein Zuhörer auf <tr>.
      list.querySelectorAll(".su-open").forEach((btn) => {
        btn.addEventListener("click", () => {
          const u = state.data.users.find((x) => String(x.pk) === btn.dataset.pk);
          if (u) switchPanel(u, btn);
        });
      });
    }

    function fillModuleFilter() {
      const sel = $("#su-module");
      const keep = state.module;
      sel.innerHTML =
        '<option value="">Alle Apps</option><option value="__admin">Administratoren</option>' +
        state.data.modules.map((m) => `<option value="${esc(m.slug)}">${esc(m.label)}</option>`).join("");
      sel.value = keep;
    }

    async function load() {
      try {
        state.data = await api(state.internal ? "/?internal=1" : "/");
        state.roles = await rolesApi("").catch(() => null);
        await loadScopes();
        state.error = null;
        fillModuleFilter();
      } catch (err) {
        state.error = err.message;
        state.data = state.data || null;
        if (!state.data) $(".su-list").innerHTML = "";
      }
      renderCallouts();
      renderList();
    }

    // Rollen liegen unter /api/roles (routes/roles.js), nicht unter /api/users.
    async function rolesApi(path, opts) {
      opts = opts || {};
      let res;
      try {
        res = await fetch("/api/roles" + path, {
          method: opts.method || "GET",
          headers: opts.body ? { "content-type": "application/json" } : undefined,
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          credentials: "same-origin",
        });
      } catch (err) {
        throw new Error(friendlyFetchError(err));
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw httpFail(res, data);
      return data;
    }

    // Kundenkreis (Spec „Rechte je Kunde", public/scopes.js): Kunden, Kundengruppen, Kreise je Benutzer/Rolle.
    async function loadScopes() {
      if (!window.settingsScopes) {
        state.scopes = null;
        state.scopeError = "Baustein nicht geladen";
        return;
      }
      try {
        state.scopes = await rolesApi("/scopes");
        state.scopeError = null;
      } catch (err) {
        state.scopes = null;
        state.scopeError = err.message;
      }
    }
    function ownScope(username) {
      const s = state.scopes && state.scopes.users[String(username)];
      return s ? { mode: s.mode, customers: [...s.customers], groups: [...s.groups] } : { mode: "rollen", customers: [], groups: [] };
    }
    function scopeFormHtml(u, readonly, draft) {
      const head = '<h3>Kundenkreis</h3><p class="hint">Welche Kunden der Benutzer in den Apps sieht. Ohne eigene Einstellung gilt der Kundenkreis seiner Rollen.</p>';
      if (!state.scopes) {
        return `<section class="su-section su-scope-form stack">${head}<div class="callout callout-warn" role="note">! Kundenkreis kann gerade nicht geladen werden${state.scopeError ? ` (${esc(state.scopeError)})` : ""}.</div><div class="su-scope-effective"></div></section>`;
      }
      const editor = readonly ? "" : window.settingsScopes.editorHtml({ id: "su-scope", draft, catalog: state.scopes, userMode: true, hideLegend: true }); // die Überschrift steht schon über dem Abschnitt
      return `<section class="su-section su-scope-form stack">${head}${editor}<div class="su-scope-effective"><p class="muted">${stackText.LOADING}</p></div></section>`;
    }

    // Was darf dieser Benutzer? Aus der Auskunft von /api/roles/user/:name, nach App gruppiert.
    function effectiveHtml(eff, isAdmin) {
      if (isAdmin) return '<p class="su-effective">Administrator — darf in allen Apps alles, unabhängig von Rollen.</p>';
      const on = new Set(eff.permissions);
      const catalog = (state.roles && state.roles.catalog) || [];
      const intro = eff.source === "rollen"
        ? `Rechte aus ${eff.roles.length === 1 ? "der Rolle" : "den Rollen"} ${eff.roles.map((n) => `„${esc(n)}“`).join(", ")}:`
        : "Keine Rolle vergeben — es gelten die Rechte der Standard-Rolle:";
      const apps = catalog
        .map((a) => {
          const items = a.groups.flatMap((g) => g.perms.filter((p) => on.has(p.key)).map((p) => `<li>✓ ${esc(p.label)}</li>`));
          return `<div><strong>${esc(a.label)}</strong>${items.length ? `<ul>${items.join("")}</ul>` : '<p class="muted">– keine Rechte</p>'}</div>`;
        })
        .join("");
      return `<details class="fold su-effective"><summary>Was darf dieser Benutzer?</summary><p>${intro}</p>${apps}</details>`;
    }

    function rolesFormHtml(u, readonly) {
      if (!state.roles) return '<p class="muted">Rollen konnten nicht geladen werden.</p>';
      const mine = new Set(state.roles.assignments[String(u.username)] || []);
      const boxes = state.roles.roles
        .filter((r) => !r.isDefault)
        .map((r) => `<label class="check"><input type="checkbox" name="role" value="${r.id}" ${mine.has(r.id) ? "checked" : ""} ${readonly ? "disabled" : ""}> <span>${esc(r.name)}${r.description ? `<span class="su-hint">${esc(r.description)}</span>` : ""}</span></label>`)
        .join("");
      return `<section class="su-section su-roles-form stack">
          <h3>Rollen</h3>
          <p class="hint">Rollen regeln, was der Benutzer in den Apps tun darf (Abrechnung, Passwörter, RMM …). Die Rollen selbst stellst du unter Benutzer › <a href="#/benutzer/rollen">Rollen</a> ein.</p>
          <div class="su-roles">${boxes || '<p class="muted">Noch keine Rollen angelegt.</p>'}</div>
          <div class="su-effective-box"><p class="muted">${stackText.LOADING}</p></div>
        </section>`;
    }

    // --- Panel: Benutzer anlegen / bearbeiten -------------------------------------------------
    // Das Panel ist ein nicht-modales Seitenpanel (stackDialog.open mit drawer: true): die Liste dahinter bleibt
    // bedienbar, Esc schließt, solange der Fokus im Panel steht. Ungespeicherte Änderungen (gemeinsame
    // Speichern-Leiste) werden beim Schließen erst nachgefragt.
    const isDirty = () => !!(panel && panel.saveBar && panel.saveBar.isDirty());
    async function confirmDiscard(switching) {
      return window.stackDialog.confirm(`Die Änderungen an diesem Benutzer sind noch nicht gespeichert. ${switching ? "Trotzdem wechseln?" : "Panel trotzdem schließen?"}`, { title: "Änderungen verwerfen?", confirmLabel: switching ? "Verwerfen und wechseln" : "Verwerfen und schließen" });
    }
    async function closePanel() {
      if (!panel) return;
      if (isDirty() && !(await confirmDiscard())) return;
      if (panel) panel.el.close("close", { force: true });
    }
    // Wechsel zu einem anderen Benutzer oder zu „Benutzer anlegen“ aus der weiter bedienbaren Liste: offene Änderungen
    // erst nachfragen (Schlussreview W3), sonst wären sie still verworfen. Die internen Neuaufbauten nach dem Speichern
    // und „Verwerfen“ rufen openPanel direkt auf.
    async function switchPanel(user, opener) {
      if (isDirty() && !(await confirmDiscard(true))) return;
      openPanel(user, opener);
    }
    // Sofort entfernen, ohne Nachfrage (Neuaufbau nach dem Speichern, nach bestätigtem Wechsel).
    function removePanel() {
      if (!panel) return;
      panel.el.close("remove", { force: true });
    }

    // Bereichswechsel per Adresse (Zurück-Taste, Lesezeichen): Panel schließen, mit derselben Rückfrage wie beim
    // Schließen, wenn Änderungen offen sind. confirmed: die Nachfrage der Navigationsleiste kam schon.
    async function leaveGuard(confirmed) {
      if (!panel) return true;
      if (confirmed) { removePanel(); return true; }
      await closePanel();
      return !panel;
    }
    if (typeof ctx.setLeaveGuard === "function") ctx.setLeaveGuard(leaveGuard);

    function fieldHtml(id, label, value, attrs) {
      return `<div class="field">
        <label for="${id}">${label}</label>
        <input id="${id}" name="${id.replace(/^su-f-/, "")}" value="${esc(value || "")}" ${attrs || ""}>
      </div>`;
    }

    function modulesHtml(u, disabled) {
      const me = state.data.me;
      const ag = state.data.adminGroup;
      const isSelf = u && me && u.username.toLowerCase() === String(me.username).toLowerCase();
      const adminLocked = disabled || (ag.superuser && !me.superuser) || (isSelf && u.admin) || !ag.exists;
      const adminHint = !ag.exists
        ? "Gruppe „admins“ fehlt in Authentik."
        : isSelf && u && u.admin
          ? "Eigene Administratorrechte lassen sich nicht entziehen."
          : ag.superuser && !me.superuser
            ? "Nur Superuser können Administratoren ernennen."
            : "Voller Zugriff auf alle Apps und die Authentik-Verwaltung.";
      const mods = state.data.modules
        .map((m) => {
          const on = u ? u.modules.includes(m.slug) : false;
          return `<label><input type="checkbox" name="module" value="${esc(m.slug)}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}>
            <span>${esc(m.label)}${m.open ? '<span class="su-hint">für alle offen</span>' : ""}</span></label>`;
        })
        .join("");
      return `<fieldset class="field-group">
          <legend>Apps</legend>
          <div class="su-modules" data-error-for="modules">${mods || '<p class="muted">Keine App-Gruppen (tool-*) in Authentik gefunden.</p>'}</div>
          ${state.data.modules.some((m) => m.open) ? '<p class="hint">„für alle offen“: Zugang haben alle Mitarbeiter; die Gruppe steuert Zuständigkeit und Benachrichtigungen.</p>' : ""}
        </fieldset>
        <label class="cluster"><input type="checkbox" name="admin" ${u && u.admin ? "checked" : ""} ${adminLocked ? "disabled" : ""}>
          <span><strong>Administrator</strong><span class="su-hint">${esc(adminHint)}</span></span></label>`;
    }

    function linkBoxHtml(invite, kind) {
      if (!invite) return "";
      if (invite.sent) return `<div class="callout callout-ok" role="status">✓ ${kind === "reset" ? "Link zum Zurücksetzen" : "Einladung"} per E-Mail an ${esc(invite.to)} gesendet.</div>`;
      if (invite.error) return `<div class="callout callout-danger" role="alert">! ${esc(invite.error)}</div>`;
      const why = invite.reason === "kein-konnektor" ? "Kein E-Mail-Konnektor eingerichtet." : invite.reason === "keine-adresse" ? "Keine E-Mail-Adresse hinterlegt." : "Die E-Mail konnte nicht gesendet werden.";
      return `<div class="callout callout-warn" role="status">
          <p>! ${why} Diesen Link jetzt kopieren und sicher weitergeben — er wird nur einmal angezeigt (${kind === "reset" ? "24 Stunden" : "7 Tage"} gültig).</p>
          <div class="input-with-actions">
            <label class="sr-only" for="su-link">Einmal-Link</label>
            <input id="su-link" type="password" class="mono" readonly value="${esc(invite.link)}">
            <button type="button" class="btn-icon su-reveal" aria-label="Link anzeigen" aria-pressed="false" title="Anzeigen">${stackIcon("eye")}</button>
            <button type="button" class="btn-icon su-copy" aria-label="Link kopieren" title="Kopieren">${stackIcon("copy")}</button>
          </div>
        </div>`;
    }

    function wireLinkBox(scope) {
      const input = scope.querySelector("#su-link");
      if (!input) return;
      // Aufdecken (aria-pressed, nach 30 s wieder maskiert) und Kopieren (Häkchen + „Kopiert“, Ansage): shared/copy.js.
      stackReveal(scope.querySelector(".su-reveal"), input);
      const copyBtn = scope.querySelector(".su-copy");
      copyBtn.addEventListener("click", () => stackCopy(copyBtn, () => input.value, { announce: "Link kopiert" }));
    }

    // Serverfehler am Feld (name, username, email) bzw. in der Formularzeile — angesagt und mit dem Feld verbunden.
    const showFieldErrors = (scope, fields) => window.stackDialog.fieldError(scope, fields || {});

    function readAccess(scope) {
      return {
        modules: [...scope.querySelectorAll('input[name="module"]:checked')].map((i) => i.value),
        admin: Boolean(scope.querySelector('input[name="admin"]') && scope.querySelector('input[name="admin"]').checked),
      };
    }

    // resultHtml: Meldung, die oben im Panel stehen soll (z. B. Einladungslink nach dem Anlegen).
    function openPanel(user, opener, resultHtml) {
      removePanel();
      if (!state.data) return;
      const isNew = !user;
      const me = state.data.me;
      const readonly = Boolean(user && user.readonly);
      const scopeDraft = user ? ownScope(user.username) : null;
      const isSelf = user && me && user.username.toLowerCase() === String(me.username).toLowerCase();
      const title = isNew ? "Benutzer anlegen" : user.name || user.username;
      const html = `
        <div class="sidepanel-head">
          <h2 id="su-panel-title">${esc(title)}</h2>
          <button type="button" class="icon-btn su-close" aria-label="Schließen">${stackIcon("close")}</button>
        </div>
        <div class="sidepanel-body">
          <div class="su-result"></div>
          ${
            isNew
              ? `<form class="su-section su-create form-grid" data-form-layout="off" novalidate>
                  ${fieldHtml("su-f-name", "Name", "", 'autocomplete="off" required')}
                  ${fieldHtml("su-f-username", "Benutzername", "", 'class="mono" autocomplete="off" spellcheck="false" required')}
                  ${fieldHtml("su-f-email", "E-Mail", "", 'type="email" autocomplete="off" required')}
                  ${modulesHtml(null, false)}
                  <p class="hint">${state.data.mailConfigured === false ? "Nach dem Anlegen wird ein Einladungslink angezeigt (kein E-Mail-Konnektor)." : "Der neue Benutzer bekommt eine Einladung per E-Mail und legt darüber sein Passwort fest."}</p>
                  <div class="su-actions"><button type="button" class="btn btn-secondary su-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Benutzer anlegen</button></div>
                </form>`
              : `
                ${readonly ? `<div class="callout">i ${user.internal ? "Internes Konto bzw. Dienstkonto – hier nur lesend." : "Superuser können nur von Superusern geändert werden."}</div>` : ""}
                <dl class="facts">
                  <div><dt>Benutzername</dt><dd class="mono">${esc(user.username)}</dd></div>
                  <div><dt>Status</dt><dd>${statusCell(user)}</dd></div>
                  <div><dt>Letzter Login</dt><dd>${esc(fmtDate(user.lastLogin))}</dd></div>
                </dl>
                <form class="su-panel-form stack" novalidate>
                <section class="su-section su-edit stack">
                  <h3>Stammdaten</h3>
                  ${fieldHtml("su-f-name", "Name", user.name, readonly ? "disabled" : 'autocomplete="off"')}
                  ${fieldHtml("su-f-email", "E-Mail", user.email, readonly ? "disabled" : 'type="email" autocomplete="off"')}
                </section>
                <section class="su-section su-access stack">
                  <h3>App-Zugang</h3>
                  <p class="hint">Welche Apps der Benutzer öffnen darf. Was er darin tun darf, regeln die Rollen.</p>
                  ${modulesHtml(user, readonly)}
                </section>
                ${rolesFormHtml(user, readonly)}
                ${scopeFormHtml(user, readonly, scopeDraft)}
                </form>
                ${
                  readonly
                    ? ""
                    : `<div class="su-section">
                  <h3>Konto</h3>
                  <div class="su-actions">
                    ${user.active ? '<button type="button" class="btn btn-secondary su-reset-pw">Passwort zurücksetzen</button>' : ""}
                    ${user.active ? (isSelf ? "" : '<button type="button" class="btn btn-danger su-toggle">Deaktivieren</button>') : '<button type="button" class="btn btn-secondary su-toggle">Aktivieren</button>'}
                  </div>
                  <p class="hint">${isSelf ? "Das eigene Konto lässt sich hier nicht deaktivieren." : user.active ? "Deaktivieren sperrt die Anmeldung sofort und beendet laufende Sitzungen. Gelöscht wird niemand." : "Das Konto ist gesperrt. Aktivieren erlaubt die Anmeldung wieder."}</p>
                  ${isSelf ? "" : `<p class="hint">Scheidet jemand aus: Fernwartungs-Zugänge entziehen, Jobs, Zuständigkeiten übergeben, aufgedeckte Kennwörter zum Wechseln markieren. Alarm- und Automatik-Regeln, für die das Konto verantwortlich ist, müssen übergeben oder gelöscht werden, sonst laufen sie nach dem Ausscheiden nicht mehr (verwaist). Erst das Ausscheiden dort abschließen, dann das Konto hier deaktivieren. Endgültig löschen lässt sich ein Konto nur im Admin-Panel (Authentik) — <a class="su-offboard" href="#" target="_blank" rel="noopener">Ausscheiden vorbereiten (öffnet ${esc(window.stack && typeof window.stack.appName === "function" ? window.stack.appName("doku") : "doku")})</a>.</p>`}
                </div>`
                }`
          }
        </div>`;
      let el = null;
      el = window.stackDialog.open(html, {
        drawer: true,
        returnFocusTo: opener,
        initialFocus: false,
        // Esc (und jedes Schließen ohne force): bei offenen Änderungen erst nachfragen, dann erzwungen schließen.
        beforeClose: (why) => {
          if (why === "remove" || !isDirty()) return true;
          confirmDiscard().then((ok) => { if (ok && panel && panel.el === el) el.close("close", { force: true }); });
          return false;
        },
        onClose: () => {
          if (!panel || panel.el !== el) return;
          if (panel.saveBar) panel.saveBar.detach();
          panel = null;
        },
      });
      panel = { el, user, opener };
      el.querySelector(".su-close").addEventListener("click", closePanel);
      // Offboarding lebt in doku (Paket rmm-p1-offboarding); Host aus links.js, nie im Code.
      const offboard = el.querySelector(".su-offboard");
      if (offboard && window.stack && window.stack.url) {
        offboard.href = `${window.stack.url("doku")}/#/ausscheiden?user=${encodeURIComponent(user.username)}`;
      } else if (offboard) {
        offboard.closest("p").remove();
      }

      const result = el.querySelector(".su-result");
      const setResult = (html) => {
        result.innerHTML = html;
        wireLinkBox(result);
        if (html) result.scrollIntoView({ block: "nearest" });
      };
      const busy = async (btn, fn) => {
        if (btn) btn.disabled = true;
        try {
          await fn();
        } catch (err) {
          if (err.fields) showFieldErrors(el, err.fields);
          setResult(`<div class="callout callout-danger" role="alert">! ${esc(err.message)}</div>`);
        } finally {
          if (btn && btn.isConnected) btn.disabled = false;
        }
      };
      const afterChange = async (updated) => {
        await load();
        const fresh = state.data && state.data.users.find((x) => x.pk === (updated && updated.pk));
        return fresh || updated;
      };

      if (isNew) {
        const form = el.querySelector(".su-create");
        const nameIn = form.querySelector("#su-f-name");
        const userIn = form.querySelector("#su-f-username");
        form.querySelector(".su-cancel").addEventListener("click", closePanel);
        let touched = false;
        userIn.addEventListener("input", () => (touched = userIn.value !== ""));
        nameIn.addEventListener("input", () => {
          if (!touched) userIn.value = suggestUsername(nameIn.value);
        });
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const btn = form.querySelector('button[type="submit"]');
          busy(btn, async () => {
            const body = { name: nameIn.value, username: userIn.value, email: form.querySelector("#su-f-email").value, ...readAccess(form) };
            const r = await api("/", { method: "POST", body });
            toast(`${r.user.name || r.user.username} angelegt.`);
            const fresh = await afterChange(r.user);
            openPanel(fresh, opener, linkBoxHtml(r.invite, "invite"));
          });
        });
        nameIn.focus();
        return;
      }

      // Stammdaten, App-Zugang und Rollen: ein Formular, eine Speichern-Leiste (shared/save-bar.js). Gespeichert
      // wird nur der Teil, der sich geändert hat — jeder Teil hat weiter seinen eigenen Endpunkt und seine Prüfung.
      const panelForm = el.querySelector(".su-panel-form");
      const edit = el.querySelector(".su-edit");
      const access = el.querySelector(".su-access");
      const rolesForm = el.querySelector(".su-roles-form");
      const scopeForm = el.querySelector(".su-scope-form");
      const showScope = (sc) => {
        const box = scopeForm && scopeForm.querySelector(".su-scope-effective");
        if (box && window.settingsScopes) box.innerHTML = window.settingsScopes.effectiveHtml(sc, state.scopes || { customers: [], groups: [] });
      };
      const loadScope = () => {
        if (!scopeForm || !state.scopes) return Promise.resolve();
        return rolesApi(`/user/${encodeURIComponent(user.username)}/scope`).then((r) => showScope(r.scope)).catch((err) => {
          const box = scopeForm.querySelector(".su-scope-effective");
          if (box) box.innerHTML = `<div class="callout callout-warn" role="note">! Wirksamer Kundenkreis nicht ermittelbar: ${esc(err.message)}</div>`;
        });
      };
      if (scopeForm && state.scopes && !readonly) window.settingsScopes.wire(scopeForm, { id: "su-scope", draft: scopeDraft, catalog: state.scopes }, () => {});
      loadScope();
      const fieldsOf = (sec) => (sec ? sec.querySelectorAll("input, select, textarea") : []);
      const snap = (sec) => window.stackSaveBar.snapshot(fieldsOf(sec));
      const showEffective = (eff) => {
        const box = rolesForm && rolesForm.querySelector(".su-effective-box");
        if (box) box.innerHTML = effectiveHtml(eff, user.admin || user.superuser);
      };
      if (rolesForm) {
        rolesApi(`/user/${encodeURIComponent(user.username)}`).then((r) => showEffective(r.effective)).catch(() => {
          const box = rolesForm.querySelector(".su-effective-box");
          if (box) box.innerHTML = "";
        });
      }
      if (panelForm && !readonly && window.stackSaveBar) {
        const base = { edit: snap(edit), access: snap(access), roles: snap(rolesForm), scope: snap(scopeForm) };
        const save = async () => {
          const done = [];
          // Stand beim Klick: was während des Speicherns getippt wird, bleibt „ungespeichert“.
          const now = { edit: snap(edit), access: snap(access), roles: snap(rolesForm), scope: snap(scopeForm) };
          // Kundenkreis (Review N8): nimmt die neue Rollenauswahl die letzte beschränkte Rolle weg, sieht
          // der Benutzer danach alle Kunden — vorher fragen. Gilt nicht, wenn im selben Zug eine eigene
          // Einstellung gespeichert wird (sie übersteuert die Rollen).
          const ownScopeNow = scopeForm && state.scopes && now.scope !== base.scope && scopeDraft.mode !== "rollen";
          if (rolesForm && state.scopes && now.roles !== base.roles && !ownScopeNow) {
            const ids = [...rolesForm.querySelectorAll('input[name="role"]:checked')].map((i) => Number(i.value));
            const impact = await rolesApi(`/user/${encodeURIComponent(user.username)}/scope-impact?roleIds=${ids.join(",")}`).catch(() => null);
            if (impact && impact.count && !(await stackDialog.confirm(`${user.name || user.username} sieht danach alle Kunden statt nur der zugewiesenen, weil keine beschränkte Rolle mehr übrig bleibt. Trotzdem speichern?`, { title: "Kundenkreis wird aufgehoben", confirmLabel: "Trotzdem speichern" }))) {
              throw new Error("abgebrochen"); // die Leiste bleibt offen, nichts gespeichert
            }
          }
          try {
            if (edit && now.edit !== base.edit) {
              const body = { name: edit.querySelector("#su-f-name").value, email: edit.querySelector("#su-f-email").value };
              const r = await api(`/${user.pk}`, { method: "PATCH", body });
              showFieldErrors(el, {});
              panel.user = await afterChange(r.user);
              el.querySelector("#su-panel-title").textContent = panel.user.name || panel.user.username;
              base.edit = now.edit;
              done.push("Stammdaten");
            }
            if (access && now.access !== base.access) {
              const r = await api(`/${user.pk}/access`, { method: "PUT", body: readAccess(access) });
              panel.user = await afterChange(r.user);
              base.access = now.access;
              done.push("App-Zugang (gilt ab der nächsten Anmeldung bzw. Sitzungserneuerung)");
            }
            if (rolesForm && now.roles !== base.roles) {
              const roleIds = [...rolesForm.querySelectorAll('input[name="role"]:checked')].map((i) => Number(i.value));
              const r = await rolesApi(`/user/${encodeURIComponent(user.username)}`, { method: "PUT", body: { roleIds } });
              showEffective(r.effective);
              state.roles = await rolesApi("").catch(() => state.roles);
              renderList();
              base.roles = now.roles;
              done.push("Rollen (die Apps übernehmen sie innerhalb einer Minute)");
              loadScope(); // andere Rollen → anderer wirksamer Kundenkreis
            }
            if (scopeForm && state.scopes && now.scope !== base.scope) {
              const body = { mode: scopeDraft.mode, customers: scopeDraft.customers, groups: scopeDraft.groups };
              const r = await rolesApi(`/user/${encodeURIComponent(user.username)}/scope`, { method: "PUT", body });
              showScope(r.scope);
              await loadScopes();
              base.scope = now.scope;
              done.push("Kundenkreis (die Apps übernehmen ihn innerhalb einer Minute)");
            }
          } catch (err) {
            if (err.fields) showFieldErrors(el, err.fields);
            const saved = done.length ? ` Gespeichert wurde bereits: ${done.join(", ")}.` : "";
            setResult(`<div class="callout callout-danger" role="alert">! ${esc(err.message)}${esc(saved)}</div>`);
            throw err; // die Leiste bleibt offen
          }
          if (done.length) {
            toast("Gespeichert.");
            setResult(`<div class="callout callout-ok" role="status">✓ Gespeichert: ${esc(done.join(", "))}.</div>`);
          }
        };
        panel.saveBar = window.stackSaveBar.attach(panelForm, { onSave: save, onDiscard: () => { panel.saveBar.detach(); panel.saveBar = null; openPanel(panel.user, opener); } });
      }
      const resetBtn = el.querySelector(".su-reset-pw");
      if (resetBtn) {
        resetBtn.addEventListener("click", async () => {
          if (!await stackDialog.confirm(`Neuen Link zum Festlegen des Passworts für ${user.name || user.username} erzeugen?`)) return;
          busy(resetBtn, async () => {
            const r = await api(`/${user.pk}/reset-password`, { method: "POST" });
            setResult(linkBoxHtml(r.invite, "reset"));
            const linkInput = el.querySelector("#su-link");
            if (linkInput) linkInput.focus();
          });
        });
      }
      const toggle = el.querySelector(".su-toggle");
      if (toggle) {
        toggle.addEventListener("click", async () => {
          const deactivate = user.active;
          if (deactivate && !await stackDialog.confirm(`${user.name || user.username} deaktivieren? Die Anmeldung wird sofort gesperrt.`)) return;
          busy(toggle, async () => {
            const r = await api(`/${user.pk}/${deactivate ? "deactivate" : "activate"}`, { method: "POST" });
            toast(deactivate ? "Benutzer deaktiviert." : "Benutzer aktiviert.");
            const fresh = await afterChange(r.user);
            openPanel(fresh, opener);
          });
        });
      }
      if (resultHtml) setResult(resultHtml);
      const first = el.querySelector("#su-link") || el.querySelector("#su-f-name:not([disabled])") || el.querySelector(".su-close");
      first.focus();
    }

    load();
    return { reload: load, destroy: removePanel };
  }

  window.settingsUsers = { render, _suggestUsername: suggestUsername, _httpFail: httpFail };
})();
