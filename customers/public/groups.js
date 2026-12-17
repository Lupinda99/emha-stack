// Kundengruppen (Paket rl-sms-kundengruppen): Chips in der Kundenakte, Zuordnung per Auswahl mit Suchfeld
// (shared/select-search.js), Verwaltung des Katalogs als Dialog, Filter in der Kundenliste.
//
// Wird VOR app.js geladen. Nutzt Helfer aus app.js (api, escapeHtml, field,
// can, render) erst beim Aufruf — klassische Skripte im selben globalen Bereich, keine Module.
"use strict";

let groupsCache = [];
const GROUP_COLOR_LABELS = { grau: "Grau", blau: "Blau", gruen: "Grün", gelb: "Gelb", rot: "Rot" };

async function loadGroups() {
  try {
    groupsCache = (await api("/api/groups")).groups || [];
  } catch {
    groupsCache = [];
  }
  return groupsCache;
}

// Chips: der Name steht immer als Wort im Chip, die Farbe ist nur Beiwerk (nie allein tragend).
function groupChips(groups) {
  if (!groups || !groups.length) return '<span class="is-empty">—</span>';
  return `<span class="chips">${groups.map((g) => `<span class="chip tag-${escapeHtml(g.color || "grau")}">${escapeHtml(g.name)}</span>`).join("")}</span>`;
}

// Zeile „Kundengruppen“ der Stammdaten-Karte (neben den Tags).
function groupsFieldHtml(c) {
  const mayEdit = !c.purgedAt && can("customers.bearbeiten");
  return `<div class="field masterdata-groups">
    <span class="field-label">Kundengruppen</span>
    <div class="cluster">${groupChips(c.groups)}${mayEdit ? `<button type="button" class="btn btn-ghost btn-sm no-print" id="groups-btn">Gruppen ändern</button>` : ""}</div>
  </div>`;
}

// Filter der Kundenliste: Auswahl einer Gruppe, dazu „Ohne Gruppe“.
function groupFilterOptionsHtml(current) {
  const opt = (value, label) => `<option value="${escapeHtml(value)}"${current === value ? " selected" : ""}>${escapeHtml(label)}</option>`;
  return `<option value="">Alle Gruppen</option>${opt("-", "Ohne Gruppe")}${groupsCache.map((g) => opt(g.id, `${g.name} (${g.count})`)).join("")}`;
}

// Zuordnung eines Kunden: Chips mit Entfernen-Knopf, darunter eine Auswahl mit Suchfeld, aus der man
// die nächste Gruppe hinzufügt (so ergibt sich die Mehrfachauswahl aus der einfachen Auswahl).
async function openGroupsDialog(customer) {
  await loadGroups();
  let picked = (customer.groups || []).map((g) => g.id).filter((id) => groupsCache.some((g) => g.id === id));
  const manage = can("customers.bearbeiten");
  const overlay = stackDialog.open(`
    <h2>Kundengruppen von ${escapeHtml(customer.name)}</h2>
    <form id="groups-form" class="stack">
      <div class="field"><span class="field-label">Zugeordnet</span><div id="gf-chips" class="chips" role="list"></div></div>
      <div class="field"><label for="gf-add">Gruppe hinzufügen</label><select id="gf-add" data-search></select></div>
      <p class="muted" id="gf-none" hidden>Es gibt noch keine Gruppen.${manage ? " Mit „Gruppen verwalten“ in der Kundenliste legst du welche an." : ""}</p>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  const chips = overlay.querySelector("#gf-chips");
  const add = overlay.querySelector("#gf-add");
  const draw = () => {
    chips.innerHTML = picked.length
      ? picked.map((id) => {
        const g = groupsCache.find((x) => x.id === id);
        return `<span class="chip tag-${escapeHtml(g.color || "grau")}" role="listitem">${escapeHtml(g.name)} <button type="button" class="btn-icon" data-remove="${escapeHtml(id)}" aria-label="${escapeHtml(g.name)} entfernen" title="Entfernen">${stackIcon("close", 14)}</button></span>`;
      }).join("")
      : '<span class="is-empty">Keine Gruppe</span>';
    const rest = groupsCache.filter((g) => !picked.includes(g.id));
    add.innerHTML = `<option value="">${rest.length ? "Gruppe wählen …" : "Keine weitere Gruppe"}</option>${rest.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join("")}`;
    add.disabled = !rest.length;
    overlay.querySelector("#gf-none").hidden = groupsCache.length > 0;
  };
  draw();
  // Der Dialog setzt den Fokus beim Öffnen in die (noch leere) Auswahl; ist sie danach gesperrt (keine
  // weitere Gruppe), fiel er auf <body>. Dann auf „Abbrechen".
  if (add.disabled && (document.activeElement === add || !overlay.contains(document.activeElement))) overlay.querySelector("#dlg-cancel").focus();
  add.addEventListener("change", () => {
    if (add.value) picked = picked.concat(add.value);
    draw();
    add.focus();
  });
  chips.addEventListener("click", (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    picked = picked.filter((id) => id !== b.dataset.remove);
    draw();
  });
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#groups-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api(`/api/customers/${encodeURIComponent(customer.id)}/groups`, { method: "PUT", body: { groupIds: picked } });
      overlay.close();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// Katalog pflegen: anlegen, umbenennen, umfärben, löschen. Nach jeder Aktion wird die Liste neu geladen.
async function openGroupsManager(onChange) {
  await loadGroups();
  const colorSelect = (id, current) => `<select id="${id}" aria-label="Farbe">${Object.entries(GROUP_COLOR_LABELS).map(([k, l]) => `<option value="${k}"${k === current ? " selected" : ""}>${l}</option>`).join("")}</select>`;
  const overlay = stackDialog.open(`<h2>Kundengruppen verwalten</h2><div id="gm-body" class="stack"></div>
    <div class="actions"><button type="button" class="btn btn-primary" id="gm-close">Fertig</button></div>`, { className: "is-form" });
  const body = overlay.querySelector("#gm-body");
  const draw = () => {
    body.innerHTML = `
      <p class="muted m-0">Gruppen bündeln Kunden, zum Beispiel nach Vertrag oder Region. ${window.appPhrases.inApp("doku", true)} lässt sich danach filtern. Ein Kunde kann in mehreren Gruppen sein.</p>
      ${groupsCache.length ? `<div class="table-wrap"><table class="data-table is-compact">
        <caption class="sr-only">Kundengruppen</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Farbe</th><th scope="col">Kunden</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${groupsCache.map((g) => `<tr data-id="${escapeHtml(g.id)}">
          <td><input type="text" maxlength="60" value="${escapeHtml(g.name)}" aria-label="Name der Gruppe" data-f="name"></td>
          <td><select data-f="color" aria-label="Farbe">${Object.entries(GROUP_COLOR_LABELS).map(([k, l]) => `<option value="${k}"${k === g.color ? " selected" : ""}>${l}</option>`).join("")}</select></td>
          <td>${g.count}</td>
          <td><div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-save>Speichern</button><button type="button" class="btn btn-ghost btn-sm" data-del>Löschen</button></div></td>
        </tr>`).join("")}</tbody></table></div>` : '<div class="empty-state"><p>Noch keine Gruppe.</p></div>'}
      <form id="gm-new" class="field-row">
        <div class="field"><label for="gm-name">Neue Gruppe</label><input id="gm-name" type="text" maxlength="60" placeholder="z. B. Wartungsvertrag Gold" required></div>
        <div class="field"><label for="gm-color">Farbe</label>${colorSelect("gm-color", "grau")}</div>
        <div class="field"><label class="sr-only" for="gm-create">Anlegen</label><button type="submit" class="btn btn-secondary" id="gm-create">Anlegen</button></div>
      </form>
      <p class="field-error form-error" hidden></p>`;
  };
  const refresh = async () => { await loadGroups(); draw(); if (onChange) onChange(); };
  draw();
  body.addEventListener("submit", async (e) => {
    if (e.target.id !== "gm-new") return;
    e.preventDefault();
    try {
      await api("/api/groups", { method: "POST", body: { name: body.querySelector("#gm-name").value, color: body.querySelector("#gm-color").value } });
      await refresh();
      body.querySelector("#gm-name").focus();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
  body.addEventListener("click", async (e) => {
    const row = e.target.closest("tr[data-id]");
    if (!row) return;
    const g = groupsCache.find((x) => x.id === row.dataset.id);
    try {
      if (e.target.closest("[data-save]")) {
        await api(`/api/groups/${encodeURIComponent(g.id)}`, { method: "PATCH", body: { name: row.querySelector('[data-f="name"]').value, color: row.querySelector('[data-f="color"]').value } });
        await refresh();
        stackDialog.notice("Gruppe gespeichert.");
      } else if (e.target.closest("[data-del]")) {
        const text = g.count
          ? `Gruppe „${g.name}“ löschen? ${g.count} ${g.count === 1 ? "Kunde verliert" : "Kunden verlieren"} diese Zuordnung; die Kunden selbst bleiben unverändert.`
          : `Gruppe „${g.name}“ löschen?`;
        if (!await stackDialog.confirm(text, { title: "Gruppe löschen", confirmLabel: "Löschen" })) return;
        await api(`/api/groups/${encodeURIComponent(g.id)}`, { method: "DELETE" });
        await refresh();
      }
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
  overlay.querySelector("#gm-close").addEventListener("click", () => overlay.close());
}
