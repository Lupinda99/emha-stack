// SNMP-Profile (Agent 2.9, RMM-Abgleich Nr. 16): eigene OIDs mit Grenzen, Karte unter RMM-Einstellungen › Checks.
// Profile sind global; mitgelieferte (FortiGate, Synology, UniFi-AP) sind schreibgeschützt und lassen sich kopieren.
// Zuordnung zum Gerät: Geräteseite › SNMP-Überwachung (rmm-device-ui.js). Server: rmm/snmp-routes.js.

const SNMP_PROFILE_KINDS = { firewall: "Firewall", nas: "NAS", ap: "Access Point", custom: "Eigenes" };
const SNMP_VALUE_KINDS = { gauge: "Messwert", counter: "Zähler (als Rate je Sekunde)", string: "Text", bool: "Ja/Nein (1 = ja)" };
const SNMP_AGGS = { "": "–", sum: "Summe", max: "Größter", min: "Kleinster", count: "Anzahl Zeilen" };

async function mountSnmpProfiles(el) {
  if (!el) return;
  let data;
  try { data = await api("/api/rmm/snmp-profiles"); } catch { el.hidden = true; return; }
  const editable = can("rmm.checks.edit");
  const items = data.items || [];
  el.innerHTML = `
    <div class="toolbar"><h2 class="m-0">SNMP-Profile</h2><span class="spacer"></span>
      ${editable ? `<button type="button" class="btn btn-secondary btn-sm" data-sp-new>Profil anlegen</button>` : ""}</div>
    <p class="measure muted">Eigene SNMP-Abfragen für Firewalls, NAS und Access Points. Ein Profil ordnest du am Gerät unter „SNMP-Überwachung“ zu
      (abgefragt von einem Agenten ab Version 2.9); Alarm gibt der Check „SNMP-Wert aus dem OID-Profil außerhalb der Grenze“.</p>
    ${items.length ? `<div class="table-scroll"><table class="data-table is-cards" id="sp-table">
      <caption class="sr-only">SNMP-Profile</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Art</th><th scope="col">Werte</th><th scope="col">Herkunft</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${items.map((p) => `<tr data-row-menu="">
        <td data-label="Name">${editable ? `<button type="button" class="row-link" data-sp-edit="${p.id}">${escapeHtml(p.name)}</button>` : `<strong>${escapeHtml(p.name)}</strong>`}
          ${p.description ? `<div class="text-xs muted">${escapeHtml(p.description)}</div>` : ""}</td>
        <td data-label="Art">${escapeHtml(SNMP_PROFILE_KINDS[p.kind] || p.kind)}</td>
        <td data-label="Werte">${escapeHtml((p.oids || []).map((o) => o.label).join(", "))}</td>
        <td data-label="Herkunft">${p.builtin ? rmmStatusBadge("info", "Mitgeliefert") : "eigenes"}</td>
        <td class="row-menu-cell">${editable ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${p.name}`) : ""}<div data-row-actions hidden>
          <button type="button" class="btn btn-ghost btn-sm" data-sp-edit="${p.id}">${p.builtin ? "Ansehen" : "Bearbeiten"}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-sp-copy="${p.id}">Kopie anlegen</button>
          ${p.builtin ? "" : `<button type="button" class="btn btn-danger btn-sm" data-sp-del="${p.id}">Löschen</button>`}</div>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>`
      : `<div class="empty-state"><h3>Noch keine SNMP-Profile</h3><p>Lege ein Profil mit den OIDs deines Geräts an.</p></div>`}`;
  if (!editable) return;
  const byId = (id) => items.find((p) => p.id === Number(id));
  el.querySelector("[data-sp-new]").addEventListener("click", () => snmpProfileDialog(el, null));
  el.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-sp-edit],[data-sp-copy],[data-sp-del]");
    if (!t) return;
    const p = byId(t.dataset.spEdit || t.dataset.spCopy || t.dataset.spDel);
    if (!p) return;
    if (t.dataset.spEdit) snmpProfileDialog(el, p);
    else if (t.dataset.spCopy) snmpProfileDialog(el, { ...p, id: null, builtin: false, name: `${p.name} (Kopie)` });
    else if (t.dataset.spDel) {
      if (!await stackDialog.confirm(`SNMP-Profil „${p.name}“ löschen?`, { title: "Profil löschen", confirmLabel: "Löschen" })) return;
      try { await api(`/api/rmm/snmp-profiles/${p.id}`, { method: "DELETE" }); mountSnmpProfiles(el); } catch (err) { stackDialog.error(err.message); }
    }
  });
}

function snmpOidRowHtml(o, i, readOnly) {
  const dis = readOnly ? "disabled" : "";
  const opt = (map, cur) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === (cur || "") ? "selected" : ""}>${escapeHtml(l)}</option>`).join("");
  return `<tr data-sp-row>
    <td data-label="OID"><input class="mono" data-f="oid" aria-label="OID ${i + 1}" maxlength="300" value="${escapeHtml(o.oid || "")}" placeholder="1.3.6.1.4.1…" ${dis}></td>
    <td data-label="Bezeichnung"><input data-f="label" aria-label="Bezeichnung ${i + 1}" maxlength="60" value="${escapeHtml(o.label || "")}" ${dis}></td>
    <td data-label="Wertart"><select data-f="kind" aria-label="Wertart ${i + 1}" ${dis}>${opt(SNMP_VALUE_KINDS, o.kind || "gauge")}</select></td>
    <td data-label="Einheit"><input data-f="unit" aria-label="Einheit ${i + 1}" maxlength="12" value="${escapeHtml(o.unit || "")}" ${dis}></td>
    <td data-label="Tabelle"><label class="check"><input type="checkbox" data-f="walk" ${o.walk ? "checked" : ""} ${dis}> Walk</label></td>
    <td data-label="Zusammenfassung"><select data-f="agg" aria-label="Zusammenfassung ${i + 1}" ${dis}>${opt(SNMP_AGGS, o.agg || "")}</select></td>
    <td data-label="Alarm über" class="num"><input type="number" step="any" data-f="warnAbove" aria-label="Alarm über ${i + 1}" value="${o.warnAbove ?? ""}" ${dis}></td>
    <td data-label="Alarm unter" class="num"><input type="number" step="any" data-f="warnBelow" aria-label="Alarm unter ${i + 1}" value="${o.warnBelow ?? ""}" ${dis}></td>
    <td>${readOnly ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-sp-rm>Entfernen</button>`}</td>
  </tr>`;
}

async function snmpProfileDialog(el, p) {
  const readOnly = !!(p && p.builtin);
  const oids = p && p.oids && p.oids.length ? p.oids : [{ kind: "gauge" }];
  const dis = readOnly ? "disabled" : "";
  const saved = await rmmDialog(`
    <h2>${readOnly ? "Mitgeliefertes SNMP-Profil" : p && p.id ? "SNMP-Profil bearbeiten" : "SNMP-Profil anlegen"}</h2>
    <form id="sp-form" class="stack">
      ${readOnly ? `<p class="m-0 hint">Mitgelieferte Profile sind schreibgeschützt. Für eigene Grenzen eine Kopie anlegen.</p>` : ""}
      <div class="form-grid">
        <div class="field"><label for="sp-name">Name</label><input id="sp-name" required maxlength="80" value="${escapeHtml(p ? p.name : "")}" ${dis}></div>
        <div class="field"><label for="sp-kind">Art</label><select id="sp-kind" ${dis}>${Object.entries(SNMP_PROFILE_KINDS).map(([k, l]) => `<option value="${k}" ${(p ? p.kind : "custom") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field is-full"><label for="sp-desc">Beschreibung</label><input id="sp-desc" maxlength="500" value="${escapeHtml(p ? p.description || "" : "")}" ${dis}></div>
      </div>
      <div class="table-scroll"><table class="data-table is-cards" id="sp-oids">
        <caption class="sr-only">OIDs des Profils</caption>
        <thead><tr><th scope="col">OID</th><th scope="col">Bezeichnung</th><th scope="col">Wertart</th><th scope="col">Einheit</th><th scope="col">Tabelle</th><th scope="col">Zusammenfassung</th><th scope="col" class="num">Alarm über</th><th scope="col" class="num">Alarm unter</th><th><span class="sr-only">Entfernen</span></th></tr></thead>
        <tbody>${oids.map((o, i) => snmpOidRowHtml(o, i, readOnly)).join("")}</tbody></table></div>
      ${readOnly ? "" : `<div class="cluster"><button type="button" class="btn btn-ghost btn-sm" data-sp-add>OID hinzufügen</button></div>
      <p class="m-0 hint">Nur numerische OIDs ab 1.3.6.1. Tabelle (Walk): alle Zeilen unter der OID, höchstens 32, zusammengefasst wie gewählt.
        Zähler werden als Rate je Sekunde verglichen. Text-Werte haben keine Grenze (außer „Anzahl Zeilen“). Höchstens 24 OIDs.</p>`}
      <p class="form-error field-error" role="alert" hidden></p>
      <div class="cluster">${readOnly ? "" : `<button type="submit" class="btn btn-primary">Speichern</button>`}
        <button type="button" class="btn btn-ghost" data-cancel>${readOnly ? "Schließen" : "Abbrechen"}</button></div>
    </form>`, "sp-form", async (form) => {
    if (readOnly) return null;
    const rows = [...form.querySelectorAll("[data-sp-row]")].map((tr) => {
      const f = (n) => tr.querySelector(`[data-f="${n}"]`);
      return {
        oid: f("oid").value.trim(), label: f("label").value.trim(), kind: f("kind").value, unit: f("unit").value.trim(),
        walk: f("walk").checked, agg: f("agg").value, warnAbove: f("warnAbove").value, warnBelow: f("warnBelow").value,
      };
    });
    const body = { name: form.querySelector("#sp-name").value.trim(), kind: form.querySelector("#sp-kind").value, description: form.querySelector("#sp-desc").value.trim(), oids: rows };
    try {
      await api(p && p.id ? `/api/rmm/snmp-profiles/${p.id}` : "/api/rmm/snmp-profiles", { method: p && p.id ? "PUT" : "POST", body: JSON.stringify(body) });
      return true;
    } catch (err) {
      const e = form.querySelector(".form-error");
      e.textContent = err.message;
      e.hidden = false;
      return undefined;
    }
  }, (form) => {
    const body = form.querySelector("#sp-oids tbody");
    form.querySelector("[data-sp-add]")?.addEventListener("click", () => {
      body.insertAdjacentHTML("beforeend", snmpOidRowHtml({ kind: "gauge" }, body.children.length, false));
    });
    body.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-sp-rm]");
      if (rm && body.children.length > 1) rm.closest("tr").remove();
    });
  }, { wide: true });
  if (saved) mountSnmpProfiles(el);
}
