// Lokale Benutzer am Gerät (Agent 2.9, Abgleich Nr. 32): auflisten, anlegen, sperren/entsperren, Kennwort
// setzen, Gruppenmitgliedschaft. Befehle LOCALUSER_* (doku/rmm/command-state.js), alle über die eigene Route
// POST /api/agents/:id/localusers (rmm/localusers-routes.js) — nur dort darf das Kennwort mitgehen. Ausgeführt
// vom Agenten (Tools/LocalUserTools.cs). Geladen NACH rmm-tools-ui.js (rmmDialog, rmmStatusBadge, rmmAgentAtLeast).
//
// Recht rmm.localusers.manage (Vorgabe: nur Admins). Jede Änderung ist signaturpflichtig; die Signatur
// erledigt api() (app.js) wie bei jedem anderen Befehl. Eingebaute Konten (Administrator, Gast,
// DefaultAccount, WDAGUtilityAccount) und Dienstkonten zeigt die Liste ohne Knöpfe; das letzte aktive
// Administratorkonto lehnt das Gerät selbst ab.
"use strict";

const LU_ADMINS_SID = "S-1-5-32-544";

// Wie rmmRun, nur über die eigene Route. Bedenkzeit: nicht warten.
async function luRun(agentId, body, { onWaiting, rounds = 3 } = {}) {
  let c = await api(`/api/agents/${agentId}/localusers`, { method: "POST", body: JSON.stringify(body) });
  // Server ohne bekannte Rolle: ist er ein Domänencontroller, lehnt der Agent ab (localusers-routes.js dcNotice).
  if (c && c.dcNotice && body.action !== "list") stackDialog.notice(c.dcNotice);
  if (c && c.held) { rmmHoldNotice(c); return c; }
  for (let i = 0; i <= rounds && !c.done; i++) {
    if (i > 0 && onWaiting) onWaiting(c);
    c = await api(`/api/commands/${c.id}?wait=25`);
  }
  return c;
}

function renderLocalUsersTool(panel, agent) {
  if (!rmmAgentAtLeast(agent, "2.9.0")) {
    panel.innerHTML = `<div class="empty-state"><h2>Ab Agent 2.9</h2>
      <p>Lokale Benutzer zeigt und ändert der Agent ab Version 2.9. Dieses Gerät meldet ${escapeHtml(agent.agent_version || "keine Version")}.</p></div>`;
    return;
  }
  const state = { users: null, groups: [], filter: "", at: null };

  async function load() {
    panel.innerHTML = loadingHtml("Lädt lokale Benutzer …");
    try {
      const c = await luRun(agent.id, { action: "list" }, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.users = c.result.users || [];
      state.groups = c.result.groups || [];
      state.at = new Date(c.finished_at || Date.now());
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  const groupName = (sid) => (state.groups.find((g) => g.sid === sid) || {}).name || sid;
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–");

  function draw() {
    const q = state.filter.trim().toLowerCase();
    const list = state.users.filter((u) => !q || `${u.name} ${u.fullName || ""} ${(u.groups || []).map(groupName).join(" ")}`.toLowerCase().includes(q));
    panel.innerHTML = `
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Benutzer durchsuchen" placeholder="Name, Gruppe" value="${escapeHtml(state.filter)}">
        <span class="spacer"></span>
        <span class="text-sm muted">${list.length} von ${state.users.length} · Stand ${escapeHtml(state.at.toLocaleTimeString("de-DE"))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-create>Benutzer anlegen …</button>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <p class="text-sm muted">Nur lokale Konten dieses Geräts, keine Domänenkonten. Jede Änderung braucht eine Signatur.</p>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Lokale Benutzer auf diesem Gerät</caption>
        <thead><tr><th scope="col">Benutzer</th><th scope="col">Status</th><th scope="col">Gruppen</th><th scope="col">Letzte Anmeldung</th>
          <th scope="col">Kennwort läuft ab</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>
          ${list.map((u) => {
            const status = u.enabled ? rmmStatusBadge("ok", "aktiv") : rmmStatusBadge("info", "gesperrt");
            const admin = u.admin ? ` ${rmmStatusBadge("warn", "Administrator")}` : "";
            const actions = u.protected
              ? `<span class="text-xs muted">geschützt: ${escapeHtml(u.protectedReason || "")}</span>`
              : `<button type="button" class="btn btn-ghost btn-sm" data-lu="password" data-sid="${escapeHtml(u.sid)}">Kennwort setzen …</button>
                 <button type="button" class="btn btn-ghost btn-sm" data-lu="${u.enabled ? "disable" : "enable"}" data-sid="${escapeHtml(u.sid)}">${u.enabled ? "Sperren" : "Entsperren"}</button>
                 <button type="button" class="btn btn-ghost btn-sm" data-lu="group" data-sid="${escapeHtml(u.sid)}">Gruppen …</button>`;
            return `<tr>
              <th scope="row" data-label="Benutzer"><span>${escapeHtml(u.name)}</span>
                ${u.fullName ? `<div class="text-xs muted">${escapeHtml(u.fullName)}</div>` : ""}</th>
              <td data-label="Status">${cardCellHtml(status + admin)}</td>
              <td data-label="Gruppen" class="text-sm">${escapeHtml((u.groups || []).map(groupName).join(", ") || "–")}</td>
              <td data-label="Letzte Anmeldung" class="text-sm">${escapeHtml(fmt(u.lastLogon))}</td>
              <td data-label="Kennwort läuft ab" class="text-sm">${escapeHtml(u.passwordExpires ? fmt(u.passwordExpires) : "nie")}</td>
              <td data-label="Aktionen"><div class="cluster">${actions}</div></td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
      </div>
      ${list.length === 0 ? `<p class="muted">Kein Benutzer passt zum Filter.</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelector("[data-reload]").addEventListener("click", load);
    panel.querySelector("[data-create]").addEventListener("click", create);
    panel.querySelectorAll("[data-lu]").forEach((btn) => btn.addEventListener("click", () => act(btn)));
  }

  async function send(body, done) {
    try {
      const c = await luRun(agent.id, body);
      if (c.held) return;
      if (c.status === "success") stackDialog.notice(c.output || done); else stackDialog.error(rmmFailureText(c));
    } catch (err) {
      stackDialog.error(err.message);
    }
    load();
  }

  async function act(btn) {
    const user = state.users.find((u) => u.sid === btn.dataset.sid);
    if (!user) return;
    const action = btn.dataset.lu;
    if (action === "disable" || action === "enable") {
      const text = action === "disable"
        ? `„${user.name}“ sperren? Das Konto kann sich danach nicht mehr anmelden; angemeldete Sitzungen laufen weiter.`
        : `„${user.name}“ entsperren? Das Konto kann sich danach wieder anmelden.`;
      if (!await stackDialog.confirm(text, { title: "Lokaler Benutzer", confirmLabel: action === "disable" ? "Sperren" : "Entsperren", danger: action === "disable" })) return;
      return send({ action: "enable", sid: user.sid, enabled: action === "enable" }, action === "disable" ? "Gesperrt." : "Entsperrt.");
    }
    if (action === "password") {
      const answer = await luPasswordDialog(user);
      if (answer) send({ action: "password", sid: user.sid, ...answer }, "Kennwort gesetzt.");
      return;
    }
    if (action === "group") {
      const answer = await luGroupDialog(user, state.groups);
      if (!answer) return;
      const verb = answer.member ? `in „${groupName(answer.group)}“ aufnehmen` : `aus „${groupName(answer.group)}“ entfernen`;
      if (!await stackDialog.confirm(`„${user.name}“ ${verb}?`, { title: "Gruppenmitgliedschaft", confirmLabel: answer.member ? "Aufnehmen" : "Entfernen" })) return;
      send({ action: "group", sid: user.sid, ...answer }, "Gruppen geändert.");
    }
  }

  async function create() {
    const answer = await luCreateDialog(state.groups);
    if (!answer) return;
    const admin = (answer.groups || []).includes(LU_ADMINS_SID);
    const text = `Lokales Konto „${answer.name}“ anlegen${admin ? " — als ADMINISTRATOR dieses Geräts" : ""}?`;
    if (!await stackDialog.confirm(text, { title: "Lokaler Benutzer", confirmLabel: "Anlegen" })) return;
    send({ action: "create", ...answer }, "Benutzer angelegt.");
  }

  load();
}

// Kennwortfeld wie überall (app.js passwordInputHtml: maskiert, Auge, Kopieren, Erzeugen).
function luPasswordFieldHtml(id) {
  return `<div class="field"><label for="${id}">Kennwort</label>${passwordInputHtml(id, "password", "")}
    <p class="hint">8 bis 127 Zeichen; die Kennwortrichtlinie des Geräts gilt zusätzlich. Das Kennwort wird nur an das Gerät übertragen und danach nirgends gespeichert — vorher kopieren, wenn es jemand bekommen soll.</p></div>`;
}

function luPasswordError(pw) {
  return pw.length < 8 || pw.length > 127 || /[\u0000-\u001f\u007f]/.test(pw) ? "Kennwort: 8 bis 127 Zeichen, keine Steuerzeichen." : "";
}

function luCreateDialog(groups) {
  const groupChecks = groups.map((g) => `<label class="check"><input type="checkbox" data-group="${escapeHtml(g.sid)}"> ${escapeHtml(g.name)}${g.sid === LU_ADMINS_SID ? " (volle Rechte auf diesem Gerät)" : ""}</label>`).join("");
  return rmmDialog(`
    <h2>Lokalen Benutzer anlegen</h2>
    <form id="lu-create-form" class="stack" novalidate>
      <div class="field-row">
        <div class="field"><label for="lu-name">Anmeldename</label><input id="lu-name" required maxlength="20" autocomplete="off" spellcheck="false">
          <p class="hint">Bis 20 Zeichen: Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich.</p></div>
        <div class="field"><label for="lu-full">Voller Name <span class="muted">(optional)</span></label><input id="lu-full" maxlength="100" autocomplete="off"></div>
      </div>
      ${luPasswordFieldHtml("lu-pw")}
      <label class="check"><input type="checkbox" id="lu-must" checked> Kennwort bei der ersten Anmeldung ändern</label>
      <fieldset class="stack"><legend>Zusätzliche Gruppen <span class="muted">(„Benutzer“ setzt Windows selbst)</span></legend>${groupChecks || '<p class="muted">Keine Gruppen gemeldet.</p>'}</fieldset>
      <p class="form-error field-error" id="lu-error" role="alert" hidden></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Weiter</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "lu-create-form", (form) => {
    const err = form.querySelector("#lu-error");
    const fail = (text) => { stackDialog.fieldError(errorScope(err), text); return undefined; };
    const name = form.querySelector("#lu-name").value.trim();
    if (!/^[A-Za-z0-9ÄÖÜäöüß](?:[A-Za-z0-9ÄÖÜäöüß._-]{0,18}[A-Za-z0-9ÄÖÜäöüß_-])?$/.test(name)) return fail("Anmeldename: bis 20 Zeichen aus Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich; nicht mit Punkt enden.");
    const password = form.querySelector("#lu-pw").value;
    const bad = luPasswordError(password);
    if (bad) return fail(bad);
    const out = { name, password, mustChange: form.querySelector("#lu-must").checked };
    const full = form.querySelector("#lu-full").value.trim();
    if (full) {
      if (/["\\]/.test(full)) return fail("Voller Name: ohne Anführungszeichen und Backslash.");
      out.fullName = full;
    }
    const sel = [...form.querySelectorAll("[data-group]:checked")].map((c) => c.dataset.group);
    if (sel.length) out.groups = sel;
    return out;
  }, (form) => wirePasswordInputs(form), { wide: true });
}

function luPasswordDialog(user) {
  return rmmDialog(`
    <h2>Kennwort für „${escapeHtml(user.name)}“ setzen</h2>
    <form id="lu-pw-form" class="stack" novalidate>
      ${luPasswordFieldHtml("lu-pw-new")}
      <label class="check"><input type="checkbox" id="lu-pw-must"> Kennwort bei der nächsten Anmeldung ändern</label>
      <p class="form-error field-error" id="lu-pw-error" role="alert" hidden></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Kennwort setzen</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "lu-pw-form", (form) => {
    const err = form.querySelector("#lu-pw-error");
    const password = form.querySelector("#lu-pw-new").value;
    const bad = luPasswordError(password);
    if (bad) { stackDialog.fieldError(errorScope(err), bad); return undefined; }
    return { password, ...(form.querySelector("#lu-pw-must").checked ? { mustChange: true } : {}) };
  }, (form) => wirePasswordInputs(form));
}

function luGroupDialog(user, groups) {
  const member = new Set(user.groups || []);
  const options = groups.map((g) => `<option value="${escapeHtml(g.sid)}">${escapeHtml(g.name)}${member.has(g.sid) ? " — Mitglied" : ""}</option>`).join("");
  return rmmDialog(`
    <h2>Gruppen von „${escapeHtml(user.name)}“</h2>
    <form id="lu-group-form" class="stack" novalidate>
      <div class="field"><label for="lu-group">Gruppe</label><select id="lu-group">${options}</select></div>
      <p class="text-sm" id="lu-group-state" role="status"></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary" id="lu-group-go">Aufnehmen</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "lu-group-form", (form) => {
    const group = form.querySelector("#lu-group").value;
    return group ? { group, member: !member.has(group) } : undefined;
  }, (form) => {
    const sel = form.querySelector("#lu-group");
    const sync = () => {
      const isMember = member.has(sel.value);
      form.querySelector("#lu-group-go").textContent = isMember ? "Entfernen" : "Aufnehmen";
      form.querySelector("#lu-group-state").textContent = isMember ? "Ist Mitglied — wird entfernt." : "Ist kein Mitglied — wird aufgenommen.";
    };
    sel.addEventListener("change", sync);
    sync();
  });
}

RMM_TOOLS.push({ key: "lokale-benutzer", label: "Lokale Benutzer", group: "Zugriff", perm: "rmm.localusers.manage", render: renderLocalUsersTool });
