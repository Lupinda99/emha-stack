// Bereich „Benutzer › Rollen" (Rechtegruppen): Rollen anlegen und je Recht per Kippschalter einstellen.
// Server: routes/roles.js, Modell lib/roles.js, Katalog client/stack-perms.js.
// Geladen von app.js wie users.js; stellt window.settingsRoles.render(container, ctx) bereit.
(function () {
  "use strict";

  function render(container, ctx) {
    const { api, escapeHtml: esc, toast } = ctx;
    const state = { roles: [], catalog: [], selectedId: null, draft: null, bar: null, filter: "", openApps: new Set(), scopes: null, scopeError: null };
    const S = window.settingsScopes;

    container.innerHTML = `
      <div class="stack">
        <p class="muted roles-intro">Jeder Benutzer bekommt unter „Benutzer“ eine oder mehrere Rollen und darf alles, was eine seiner Rollen erlaubt. Benutzer ohne Rolle bekommen die Rechte der Rolle „Standard – alle ohne Rolle“ (ab Werk: so wie bisher). Administratoren dürfen immer alles. <strong>App-Zugang</strong> (welche Apps jemand öffnen darf) steuert weiterhin der Benutzer selbst, nicht die Rolle.</p>
        <div class="roles-layout">
          <section class="card roles-list-card" aria-labelledby="roles-list-h">
            <div class="card-head"><h2 id="roles-list-h">Rollen</h2><button type="button" class="btn btn-primary btn-sm" id="roles-new">+ Neue Rolle</button></div>
            <ul class="list roles-list" id="roles-list"></ul>
          </section>
          <section class="card roles-editor" id="roles-editor" aria-live="polite"></section>
        </div>
      </div>`;
    const listEl = container.querySelector("#roles-list");
    const editorEl = container.querySelector("#roles-editor");

    async function load(selectId) {
      const data = await api("/api/roles");
      state.roles = data.roles;
      state.catalog = data.catalog;
      // Kundenkreis (Spec „Rechte je Kunde"): Kunden, Kundengruppen und die Kreise der Rollen.
      try {
        state.scopes = S ? await S.load(api) : null;
        state.scopeError = S ? null : "nicht geladen";
      } catch (err) {
        state.scopes = null;
        state.scopeError = err.message;
      }
      state.selectedId = selectId !== undefined ? selectId : state.selectedId || (state.roles[0] && state.roles[0].id) || null;
      const sel = state.roles.find((r) => r.id === state.selectedId);
      state.draft = sel ? draftOf(sel) : null;
      renderList();
      renderEditor();
    }

    // Kundenkreis einer Rolle: ohne Eintrag „alle“.
    function scopeOf(id) {
      const s = state.scopes && id != null ? state.scopes.roles[String(id)] : null;
      return s || { mode: "alle", customers: [], groups: [], missing: null, openedFor: [] };
    }
    function draftOf(r) {
      const sc = scopeOf(r.id);
      return { ...r, permissions: [...r.permissions], scope: { mode: sc.mode, customers: [...sc.customers], groups: [...sc.groups] } };
    }
    function scopeMeta(r) {
      const sc = scopeOf(r.id);
      if (sc.mode !== "beschraenkt") return "alle Kunden";
      const n = sc.customers.length + sc.groups.length;
      return n ? `Kundenkreis: ${sc.customers.length} Kunden, ${sc.groups.length} Gruppen` : "Kundenkreis: kein Kunde";
    }

    function renderList() {
      listEl.innerHTML = state.roles.length
        ? state.roles
            .map(
              (r) => `<li class="list-row roles-row${r.id === state.selectedId ? " is-current" : ""}" data-row-menu="" data-id="${r.id}">
                <div>
                  <button type="button" class="row-link role-open" data-id="${r.id}"${r.id === state.selectedId ? ' aria-current="true"' : ""}>${esc(r.name)}</button>
                  <div class="meta">${r.permissions.length} Rechte · ${r.isDefault ? "gilt für alle ohne Rolle" : `${r.memberCount} Benutzer`} · ${esc(scopeMeta(r))}</div>
                </div>
                <span>${window.stackRowMenu ? window.stackRowMenu.buttonHtml("Aktionen für " + r.name) : ""}<span data-row-actions hidden>
                  <button type="button" class="role-copy" data-id="${r.id}">Kopieren</button>
                  ${r.isDefault ? "" : `<button type="button" class="btn-danger role-delete" data-id="${r.id}">Löschen</button>`}
                </span></span>
              </li>`
            )
            .join("")
        : '<li class="muted">Noch keine Rollen.</li>';
      listEl.querySelectorAll(".role-open").forEach((b) => b.addEventListener("click", () => select(Number(b.dataset.id))));
      listEl.querySelectorAll(".role-copy").forEach((b) => b.addEventListener("click", () => copyRole(Number(b.dataset.id))));
      listEl.querySelectorAll(".role-delete").forEach((b) => b.addEventListener("click", () => deleteRole(Number(b.dataset.id))));
    }

    // Ungespeichert = die gemeinsame Speichern-Leiste (shared/save-bar.js) steht offen.
    const isDirty = () => !!(state.bar && state.bar.isDirty());
    async function confirmDiscard() {
      if (!isDirty()) return true;
      return window.stackDialog.confirm("Die Änderungen an dieser Rolle sind noch nicht gespeichert. Verwerfen?", { title: "Ungespeicherte Änderungen", confirmLabel: "Verwerfen" });
    }

    async function select(id) {
      if (id === state.selectedId) return;
      if (!(await confirmDiscard())) return;
      state.selectedId = id;
      const r = state.roles.find((x) => x.id === id);
      state.draft = r ? draftOf(r) : null;
      renderList();
      renderEditor();
    }

    async function newRole(from) {
      if (!(await confirmDiscard())) return;
      state.selectedId = null;
      state.draft = {
        id: null,
        name: from ? from.name.replace(/^Standard – alle ohne Rolle$/, "Standard") + " (Kopie)" : "",
        description: from ? from.description : "",
        permissions: from ? [...from.permissions] : [],
        scope: from ? { ...scopeOf(from.id), customers: [...scopeOf(from.id).customers], groups: [...scopeOf(from.id).groups] } : { mode: "alle", customers: [], groups: [] },
      };
      renderList();
      renderEditor();
      editorEl.querySelector("#role-name").focus();
    }
    function copyRole(id) {
      newRole(state.roles.find((r) => r.id === id));
    }

    async function deleteRole(id) {
      const r = state.roles.find((x) => x.id === id);
      if (!r) return;
      const who = r.memberCount ? ` ${r.memberCount} Benutzer verlieren sie; wer danach keine Rolle mehr hat, bekommt die Rechte der Standard-Rolle.` : "";
      // Kundenkreis: wer heute beschränkt ist und danach alle Kunden sähe (Review N8).
      let widened = "";
      if (r.memberCount) {
        try {
          const impact = await api(`/api/roles/${id}/scope-impact`);
          if (impact.count) widened = ` ${impact.count === 1 ? "1 Benutzer sieht" : `${impact.count} Benutzer sehen`} danach alle Kunden statt nur ${impact.count === 1 ? "seiner" : "ihrer"} zugewiesenen.`;
        } catch {
          widened = " Ob Benutzer danach alle Kunden sehen, ließ sich gerade nicht prüfen.";
        }
      }
      if (!(await window.stackDialog.confirm(`Rolle „${r.name}“ löschen?${who}${widened}`, widened ? { title: "Kundenkreis wird aufgehoben", confirmLabel: "Trotzdem löschen" } : undefined))) return;
      try {
        await api("/api/roles/" + id, { method: "DELETE" });
        toast("Rolle gelöscht.");
        await load(state.selectedId === id ? null : state.selectedId);
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    // Suche ohne Umlaut-Falle: „passwort“ findet auch „Passwörter“.
    const fold = (t) => String(t || "").toLowerCase().replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "ss");
    function switchHtml(p, on) {
      return `<label class="switch-line role-switch" data-search="${esc(fold(p.label + " " + (p.hint || "") + " " + p.key))}">
        <input type="checkbox" role="switch" name="perm:${esc(p.key)}" data-key="${esc(p.key)}"${on ? " checked" : ""}>
        <span><span class="role-switch-label">${esc(p.label)}</span>${p.standard ? ' <span class="badge">Standard</span>' : ""}${p.hint ? `<span class="hint">${esc(p.hint)}</span>` : ""}</span>
      </label>`;
    }

    function scopeSectionHtml(d) {
      if (!S || !state.scopes) {
        return `<div class="callout callout-warn" role="note">! Kundenkreis kann gerade nicht geladen werden${state.scopeError ? ` (${esc(state.scopeError)})` : ""}.</div>`;
      }
      const sc = scopeOf(d.id);
      const intro = d.isDefault
        ? "Welche Kunden Benutzer <strong>ohne Rolle</strong> sehen. Ein Kundenkreis am Benutzer übersteuert das."
        : "Welche Kunden Benutzer mit dieser Rolle sehen. Hat jemand mehrere Rollen, gilt die Vereinigung; eine Rolle mit „Alle Kunden“ öffnet alles. Ein Kundenkreis am Benutzer übersteuert die Rollen.";
      return `${S.editorHtml({ id: "role-scope", draft: d.scope, catalog: state.scopes, userMode: false, intro })}
        ${d.id ? S.missingHtml(sc.missing) + S.openedForHtml(sc.openedFor) : ""}`;
    }

    function renderEditor() {
      if (state.bar) { state.bar.detach(); state.bar = null; }
      const d = state.draft;
      if (!d) {
        editorEl.innerHTML = '<div class="empty-state"><h2>Keine Rolle gewählt</h2><p>Links eine Rolle wählen oder eine neue anlegen.</p></div>';
        return;
      }
      const on = new Set(d.permissions);
      const total = state.catalog.reduce((n, a) => n + a.groups.reduce((m, g) => m + g.perms.length, 0), 0);
      editorEl.innerHTML = `
        <form id="role-form" class="stack" novalidate>
          <div class="card-head"><h2>${d.id ? esc(d.name) : "Neue Rolle"}</h2><span class="muted" id="role-count">${d.permissions.length} von ${total} Rechten</span></div>
          ${d.isDefault ? '<div class="callout" role="note">i Diese Rolle gilt für jeden Benutzer, dem keine Rolle zugewiesen ist. Sie lässt sich bearbeiten, aber nicht löschen.</div>' : ""}
          <div class="field-row">
            <div class="field"><label for="role-name">Name</label><input id="role-name" maxlength="60" required value="${esc(d.name)}"><p class="field-error" id="role-name-err"></p></div>
            <div class="field"><label for="role-desc">Beschreibung</label><input id="role-desc" maxlength="300" value="${esc(d.description)}"></div>
          </div>
          ${scopeSectionHtml(d)}
          <div class="toolbar">
            <label class="sr-only" for="role-filter">Rechte durchsuchen</label>
            <input id="role-filter" type="search" data-save-ignore placeholder="Rechte durchsuchen …" title="Rechte durchsuchen, z. B. „Passwort“ oder „Abrechnung“" value="${esc(state.filter)}"><span class="muted small" id="role-filter-note" role="status"></span>
          </div>
          ${state.catalog
            .map(
              (a) => `<details class="fold roles-app" data-app="${esc(a.app)}"${state.openApps.has(a.app) ? " open" : ""}>
                <summary>${esc(a.label)} <span class="fold-count" data-app-count="${esc(a.app)}"></span></summary>
                <div class="fold-body"><div class="roles-app-actions"><button type="button" class="btn btn-ghost btn-sm" data-all="${esc(a.app)}" data-on="1">Alle an</button><button type="button" class="btn btn-ghost btn-sm" data-all="${esc(a.app)}" data-on="0">Alle aus</button></div>
                ${a.groups
                  .map(
                    (g) => `<div class="roles-group">
                      <h3>${esc(g.label)}</h3>
                      <div class="roles-switches">${g.perms.map((p) => switchHtml(p, on.has(p.key))).join("")}</div>
                    </div>`
                  )
                  .join("")}
              </div></details>`
            )
            .join("")}
          <p class="field-error form-error" id="role-error" hidden></p>
          <input type="hidden" id="role-unsaved" value="0">
        </form>`;
      const form = editorEl.querySelector("#role-form");
      if (S && state.scopes) S.wire(form, { id: "role-scope", draft: d.scope, catalog: state.scopes }, () => {});
      // Zähler je App („Service Desk · 18 von 32“) neben dem Gesamtzähler.
      const syncCount = () => {
        state.draft.permissions = [...form.querySelectorAll("input[data-key]:checked")].map((i) => i.dataset.key);
        editorEl.querySelector("#role-count").textContent = `${state.draft.permissions.length} von ${total} Rechten`;
        form.querySelectorAll(".roles-app").forEach((f) => {
          const all = f.querySelectorAll("input[data-key]");
          const active = [...all].filter((i) => i.checked).length;
          f.querySelector("[data-app-count]").textContent = `${active} von ${all.length}`;
        });
      };
      form.querySelectorAll(".roles-app").forEach((f) => f.addEventListener("toggle", () => {
        // Nur die eigene Wahl merken; die Suche klappt vorübergehend auf.
        if (state.filter.trim()) return;
        if (f.open) state.openApps.add(f.dataset.app); else state.openApps.delete(f.dataset.app);
      }));
      syncCount();
      form.querySelectorAll("input[data-key]").forEach((i) => i.addEventListener("change", syncCount));
      form.querySelector("#role-name").addEventListener("input", (e) => { state.draft.name = e.target.value; });
      form.querySelector("#role-desc").addEventListener("input", (e) => { state.draft.description = e.target.value; });
      form.querySelectorAll("[data-all]").forEach((b) =>
        b.addEventListener("click", () => {
          form.querySelectorAll(`.roles-app[data-app="${b.dataset.all}"] input[data-key]`).forEach((i) => {
            if (!i.closest(".role-switch").hidden) i.checked = b.dataset.on === "1";
          });
          syncCount();
          form.dispatchEvent(new Event("change", { bubbles: true }));
        })
      );
      const applyFilter = () => {
        const q = fold(state.filter.trim());
        form.querySelectorAll(".role-switch").forEach((l) => { l.hidden = !!q && !l.dataset.search.includes(q); });
        form.querySelectorAll(".roles-group").forEach((g) => { g.hidden = !g.querySelector(".role-switch:not([hidden])"); });
        form.querySelectorAll(".roles-app").forEach((f) => {
          f.hidden = !f.querySelector(".roles-group:not([hidden])");
          // Suche klappt Treffer auf; ohne Suche gilt wieder die eigene Wahl.
          f.open = q ? true : state.openApps.has(f.dataset.app);
        });
        const hits = form.querySelectorAll(".role-switch:not([hidden])").length;
        form.querySelector("#role-filter-note").textContent = q ? (hits ? `${hits} ${hits === 1 ? "Recht" : "Rechte"} gefunden` : "Kein Recht gefunden") : "";
      };
      form.querySelector("#role-filter").addEventListener("input", (e) => { state.filter = e.target.value; applyFilter(); });
      applyFilter();
      const save = async () => {
        const errEl = editorEl.querySelector("#role-error");
        const nameErr = editorEl.querySelector("#role-name-err");
        errEl.hidden = true;
        nameErr.textContent = "";
        const body = { name: state.draft.name.trim(), description: state.draft.description.trim(), permissions: state.draft.permissions };
        if (!body.name) {
          nameErr.textContent = "Bitte einen Namen angeben.";
          form.querySelector("#role-name").focus();
          throw new Error("Name fehlt");
        }
        try {
          const res = state.draft.id
            ? await api("/api/roles/" + state.draft.id, { method: "PUT", body })
            : await api("/api/roles", { method: "POST", body });
          // Kundenkreis nur senden, wenn er sich geändert hat (eigener Protokolleintrag „scope.role“).
          const sc = state.draft.scope;
          const old = scopeOf(state.draft.id);
          const changed = state.scopes && sc && JSON.stringify([sc.mode, sc.customers, sc.groups]) !== JSON.stringify([old.mode, old.customers, old.groups]);
          if (changed) await api("/api/roles/" + res.role.id + "/scope", { method: "PUT", body: { mode: sc.mode, customers: sc.customers, groups: sc.groups } });
          toast(state.draft.id ? "Rolle gespeichert. Die Apps übernehmen sie innerhalb einer Minute." : "Rolle angelegt.");
          await load(res.role.id);
        } catch (err) {
          if (err.fields && err.fields.name) nameErr.textContent = err.fields.name;
          else {
            errEl.textContent = err.message;
            errEl.hidden = false;
          }
          throw err;
        }
      };
      // Verwerfen: gespeicherten Stand neu laden; eine noch nicht angelegte Rolle fällt auf die Liste zurück.
      const discard = () => {
        if (state.draft.id) {
          const r = state.roles.find((x) => x.id === state.selectedId);
          state.draft = r ? draftOf(r) : null;
          renderEditor();
        } else {
          load().catch(() => {});
        }
      };
      state.bar = window.stackSaveBar.attach(form, { onSave: save, onDiscard: discard });
      // Eine neue (oder kopierte) Rolle gilt bis zum Anlegen als ungespeichert: die Leiste steht sofort offen.
      if (!d.id) {
        const saveBtn = form.querySelector('[data-save-bar="save"]');
        if (saveBtn) saveBtn.textContent = "Rolle anlegen";
        form.querySelector("#role-unsaved").value = "1";
        form.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }

    container.querySelector("#roles-new").addEventListener("click", () => newRole(null));
    load().catch((err) => {
      editorEl.innerHTML = `<p class="field-error">Rollen konnten nicht geladen werden: ${esc(err.message)}</p>`;
    });
  }

  window.settingsRoles = { render };
})();
