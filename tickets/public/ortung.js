// Ortung, Oberfläche: „Besuche“ (#/besuche, eigene Besuche bestätigen und buchen, Handy einrichten) und die
// Einstellungsseite „Ortung & Besuche“ (#/ortung: Büro, Regeln, Kundenorte, Geräte). Server: lib/ortung-routes.js.
// Wird VOR app.js geladen; die Helfer aus app.js/activities.js (api, view, field, openDialog, wireDialogForm,
// escapeHtml, fmtDate, fmtDay, flash, render, can, rowMenuButtonHtml, wireMaskedFields, fmtHm,
// parseDuration, PLUS_ICON, EYE_ICON, COPY_ICON) werden erst beim Aufruf gebraucht.
//
// Das Gerätepasswort kommt genau einmal vom Server (beim Einrichten) und steht danach nur noch als Hash dort.

/* eslint-disable no-unused-vars */

const PHONE_ICON = stackIcon.svg('<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>', 16);
const PIN_ICON = stackIcon.svg('<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', 16);
const ORT_STATUS = {
  ok: '<span class="st-text st-ok">✓ gefunden</span>',
  pending: '<span class="st-text st-none">… wird gesucht</span>',
  not_found: '<span class="st-text st-warn">! nicht gefunden</span>',
  error: '<span class="st-text st-warn">! Fehler bei der Suche</span>',
  no_address: '<span class="st-text st-none">– keine Adresse</span>',
};
const ORT_TRAVEL_MODES = { pkw: "PKW", firmenwagen: "Firmenwagen", oepnv: "ÖPNV/Bahn", fahrrad_fuss: "Fahrrad/zu Fuß", sonstige: "Sonstige" };

function ortKm(km) {
  return km == null ? "" : `${Number(km).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`;
}
function ortTravelHtml(t) {
  if (!t) return '<span class="muted">—</span>';
  const parts = [`${fmtHm(t.minutes)} h`];
  if (t.km != null) parts.push(ortKm(t.km));
  const why = t.source === "schaetzung" ? (t.measured != null ? `geschätzt (gemessen ${fmtHm(t.measured)} h)` : "geschätzt") : "gemessen";
  return `${escapeHtml(parts.join(" · "))}<br><span class="muted text-xs">${escapeHtml(why)}</span>`;
}

// ---- Besuche ----
let ortVisits = [];

async function renderBesuche(query) {
  const params = new URLSearchParams(query || "");
  const done = params.get("status") === "erledigt";
  setPageHeader("besuche", { secondary: { id: "hdr-ortung-device", label: "Handy einrichten", icon: PHONE_ICON } });
  let me;
  let data;
  try {
    [me, data] = await Promise.all([api("/api/ortung/me"), api(`/api/ortung/visits${done ? "?status=erledigt" : ""}`)]);
  } catch (err) {
    view.innerHTML = `<p class="field-error">Die Besuche konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  ortVisits = data.visits;
  // Ohne eingerichtetes Handy steht „Handy einrichten“ nur im Leerzustand (eine Stelle), danach im Kopf (Pause, Wechsel).
  if (!me.device) setPageHeader("besuche", {});
  document.getElementById("hdr-ortung-device")?.addEventListener("click", () => openOrtDeviceDialog(me));
  const openCount = (me.counts.open || 0) + (me.counts.onsite || 0);
  const seg = `<div class="segmented" role="group" aria-label="Besuche">
      <button type="button" class="seg-btn${done ? "" : " is-active"}" data-href="#/besuche" aria-pressed="${!done}">Zu bestätigen <span class="chip-count">${openCount}</span></button>
      <button type="button" class="seg-btn${done ? " is-active" : ""}" data-href="#/besuche?status=erledigt" aria-pressed="${done}">✓ Erledigt</button>
    </div>`;
  let body;
  if (!me.device) {
    body = `<div class="empty-state"><h2>Noch kein Handy eingerichtet</h2>
      <p>Mit OwnTracks auf dem Handy erkennt der Service Desk, wann du bei einem Kunden ankommst und wieder fährst. Daraus entstehen hier Besuche mit Arbeits- und Reisezeit, die du nur noch bestätigst.</p>
      <button type="button" class="btn btn-primary" id="ort-setup">${PHONE_ICON} Handy einrichten</button></div>`;
  } else if (!ortVisits.length) {
    body = `<div class="empty-state"><h2>${done ? "Noch nichts erledigt" : "Alles bestätigt"}</h2><p>${done ? "Gebuchte und verworfene Besuche der letzten Zeit erscheinen hier." : "Neue Besuche erscheinen hier, sobald das Handy eine Abfahrt bei einem Kunden meldet."}</p></div>`;
  } else {
    body = ortVisitsTableHtml(ortVisits, done);
  }
  const pausedNote = me.device && me.device.paused ? '<p class="callout callout-warn">! Die Ortung ist pausiert. Solange entstehen keine Besuche. Fortsetzen unter „Handy einrichten“.</p>' : "";
  const offNote = !me.enabled ? '<p class="callout callout-warn">! Die Ortung ist in den Einstellungen ausgeschaltet.</p>' : "";
  view.innerHTML = `<div class="stack">${offNote}${pausedNote}
    <form class="list-toolbar" aria-label="Besuche filtern"><div class="list-toolbar-filters">${seg}</div></form>
    ${body}</div>`;
  view.querySelector("form.list-toolbar")?.addEventListener("submit", (e) => e.preventDefault());
  view.querySelectorAll(".seg-btn[data-href]").forEach((b) => b.addEventListener("click", () => navigate(b.dataset.href)));
  view.querySelector("#ort-setup")?.addEventListener("click", () => openOrtDeviceDialog(me));
  view.querySelectorAll(".ort-book").forEach((b) => b.addEventListener("click", () => openOrtBookDialog(ortVisits.find((v) => String(v.id) === b.dataset.id))));
  view.querySelectorAll(".ort-dismiss").forEach((b) => b.addEventListener("click", () => dismissOrtVisit(ortVisits.find((v) => String(v.id) === b.dataset.id))));
}

function ortVisitsTableHtml(list, done) {
  const rows = list.map((v) => {
    const when = `${escapeHtml(fmtDay(v.day))}<br><span class="muted text-xs">${escapeHtml(v.from)}–${escapeHtml(v.to || "…")} Uhr</span>`;
    const stay = v.status === "onsite" ? '<span class="st-text st-none">• noch vor Ort</span>' : `${escapeHtml(fmtHm(v.stayMinutes))} h`;
    const state = v.status === "booked"
      ? `<span class="st-text st-ok">✓ gebucht</span>${v.ticketId ? `<br><a href="#/tickets/${v.ticketId}">${escapeHtml(v.ticketLabel || "Ticket")}</a>` : ""}`
      : v.status === "dismissed" ? '<span class="st-text st-none">– verworfen</span>' : v.status === "onsite" ? '<span class="st-text st-none">• läuft</span>' : '<span class="st-text st-warn">! zu bestätigen</span>';
    const actions = done ? "" : `<td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für den Besuch bei ${v.customerName}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm ort-book" data-id="${v.id}">Buchen</button>
        <button type="button" class="btn btn-danger btn-sm ort-dismiss" data-id="${v.id}">Verwerfen</button>
      </div></td>`;
    const name = done ? escapeHtml(v.customerName) : `<button type="button" class="row-link ort-book" data-id="${v.id}">${escapeHtml(v.customerName)}</button>`;
    return `<tr${done ? "" : ' data-row-menu=""'}>
      <td>${name}${v.place !== v.customerName ? `<br><span class="muted text-xs">${escapeHtml(v.place)}</span>` : ""}</td>
      <td>${when}</td>
      <td>${stay}</td>
      <td>${ortTravelHtml(v.travel)}</td>
      <td>${ortTravelHtml(v.returnTravel)}</td>
      <td>${state}</td>
      ${actions}
    </tr>`;
  }).join("");
  return `<div class="table-wrap"><table class="data-table"><caption class="sr-only">${done ? "Erledigte Besuche" : "Besuche zum Bestätigen"}</caption>
    <thead><tr><th scope="col">Kunde</th><th scope="col">Datum</th><th scope="col">Vor Ort</th><th scope="col">Anfahrt</th><th scope="col">Rückfahrt</th><th scope="col">Zustand</th>${done ? "" : '<th scope="col"><span class="sr-only">Aktionen</span></th>'}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

async function dismissOrtVisit(v) {
  if (!v) return;
  const ok = await window.stackDialog.confirm(`Den Besuch bei „${v.customerName}“ am ${fmtDay(v.day)} verwerfen? Es wird keine Zeit gebucht.`, { title: "Besuch verwerfen", confirmLabel: "Verwerfen" });
  if (!ok) return;
  try {
    await api(`/api/ortung/visits/${v.id}/dismiss`, { method: "POST" });
    flash("Besuch verworfen.");
    render();
  } catch (err) {
    window.stackDialog.error(err.message);
  }
}

function ortLegFieldsHtml(key, label, t, mode) {
  const on = !!t;
  const hint = t ? `Gemessen ${t.measured != null ? `${fmtHm(t.measured)} h` : "—"}, Schätzung ${t.estimated != null ? `${fmtHm(t.estimated)} h` : "—"}${t.km != null ? ` für ${ortKm(t.km)} (Luftlinie × 1,3)` : ""}.` : "Keine Fahrt erkannt. Bei Bedarf von Hand eintragen.";
  return `<fieldset class="is-full stack" data-leg="${key}">
      <legend>${escapeHtml(label)}</legend>
      <label class="switch-line"><input type="checkbox" role="switch" id="ob-${key}-on" ${on ? "checked" : ""}> ${escapeHtml(label)} als Reisezeit buchen</label>
      <div class="form-grid" data-leg-fields ${on ? "" : "hidden"}>
        ${field(`<label for="ob-${key}-min">Dauer</label>`, `<input id="ob-${key}-min" inputmode="decimal" value="${t ? escapeHtml(fmtHm(t.minutes)) : ""}" placeholder="0:20">`)}
        ${field(`<label for="ob-${key}-km">Kilometer</label>`, `<input id="ob-${key}-km" inputmode="decimal" value="${t && t.km != null ? escapeHtml(String(t.km).replace(".", ",")) : ""}">`)}
      </div>
      <p class="hint">${escapeHtml(hint)}</p>
    </fieldset>`;
}

async function openOrtBookDialog(v) {
  if (!v) return;
  let opts;
  try {
    opts = await api(`/api/ortung/visits/${v.id}/tickets`);
  } catch (err) {
    window.stackDialog.error(err.message);
    return;
  }
  const NEW = "__neu";
  const ticketOptions = [
    ...opts.tickets.map((t) => `<option value="${t.id}">${escapeHtml(`${t.label} · ${t.title}`)}${t.mine ? " (mir zugewiesen)" : ""}</option>`),
    opts.canCreate ? `<option value="${NEW}" ${opts.tickets.length ? "" : "selected"}>+ Neues Ticket anlegen</option>` : "",
  ].join("");
  if (!opts.tickets.length && !opts.canCreate) {
    window.stackDialog.warn("Für diesen Kunden gibt es kein offenes Ticket, und dir fehlt das Recht, eines anzulegen.");
    return;
  }
  const modeOpts = Object.entries(ORT_TRAVEL_MODES).map(([k, l]) => `<option value="${k}" ${k === v.travelMode ? "selected" : ""}>${escapeHtml(l)}</option>`).join("");
  const overlay = openDialog(`
    <h2>Besuch buchen: ${escapeHtml(v.customerName)}</h2>
    <p class="muted">${escapeHtml(fmtDay(v.day))}, ${escapeHtml(v.from)}–${escapeHtml(v.to || "…")} Uhr${v.travel && v.travel.fromLabel ? ` · Anfahrt von ${escapeHtml(v.travel.fromLabel)}` : ""}</p>
    <form id="ob-form" class="stack form-grid" novalidate autocomplete="off" data-search-selects>
      ${field('<label for="ob-ticket">Ticket <span aria-hidden="true">*</span></label>', `<select id="ob-ticket">${ticketOptions}</select>`, '<span class="hint">Offene Tickets dieses Kunden, deine zuerst.</span>')}
      <div class="is-full" data-new-ticket ${opts.tickets.length ? "hidden" : ""}>
        ${field('<label for="ob-title">Titel des neuen Tickets <span aria-hidden="true">*</span></label>', '<input id="ob-title" maxlength="200" placeholder="Vor-Ort-Einsatz">')}
      </div>
      ${field('<label for="ob-desc">Was wurde gemacht? <span aria-hidden="true">*</span></label>', '<textarea id="ob-desc" rows="3" required maxlength="4000" placeholder="Steht im Leistungsnachweis"></textarea>', "")}
      ${field('<label for="ob-min">Arbeitszeit vor Ort <span aria-hidden="true">*</span></label>', `<input id="ob-min" inputmode="decimal" required value="${v.stayMinutes ? escapeHtml(fmtHm(v.stayMinutes)) : ""}" placeholder="1:30">`, '<span class="hint">Minuten (30), h:mm (1:30) oder Stunden (1,5). Stimmt sie mit dem Aufenthalt überein, steht auch Von–Bis im Nachweis.</span>')}
      ${field('<label for="ob-mode">Reiseart</label>', `<select id="ob-mode">${modeOpts}</select>`)}
      ${ortLegFieldsHtml("travel", "Anfahrt", v.travel, v.travelMode)}
      ${ortLegFieldsHtml("returnTravel", "Rückfahrt", v.returnTravel, v.travelMode)}
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Buchen</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  const syncNew = () => { overlay.querySelector("[data-new-ticket]").hidden = $("ob-ticket").value !== NEW; };
  $("ob-ticket").addEventListener("change", syncNew);
  syncNew();
  overlay.querySelectorAll("[data-leg]").forEach((fs) => {
    const sw = fs.querySelector('input[role="switch"]');
    sw.addEventListener("change", () => { fs.querySelector("[data-leg-fields]").hidden = !sw.checked; });
  });
  wireDialogForm(overlay, "#ob-form", async () => {
    const minutes = parseDuration($("ob-min").value);
    if (!minutes || minutes < 1) throw new Error("Arbeitszeit: Minuten (30), h:mm (1:30) oder Stunden (1,5) angeben.");
    const description = $("ob-desc").value.trim();
    if (!description) throw new Error("Bitte kurz beschreiben, was gemacht wurde — das steht im Leistungsnachweis.");
    const body = { minutes, description };
    if ($("ob-ticket").value === NEW) {
      body.newTicketTitle = $("ob-title").value.trim();
      if (!body.newTicketTitle) throw new Error("Titel des neuen Tickets angeben.");
    } else body.ticketId = Number($("ob-ticket").value);
    for (const [key, label] of [["travel", "Anfahrt"], ["returnTravel", "Rückfahrt"]]) {
      if (!$(`ob-${key}-on`).checked) continue;
      const m = parseDuration($(`ob-${key}-min`).value);
      if (!m || m < 1) throw new Error(`${label}: Dauer angeben oder das Buchen der ${label} ausschalten.`);
      const kmRaw = $(`ob-${key}-km`).value.trim();
      body[key] = { minutes: m, km: kmRaw ? kmRaw.replace(",", ".") : null, travelMode: $("ob-mode").value };
    }
    const r = await api(`/api/ortung/visits/${v.id}/book`, { method: "POST", body });
    overlay.remove();
    flash(r.created ? `Ticket ${r.label} angelegt und Besuch gebucht.` : `Besuch auf ${r.label} gebucht.`);
    render();
  });
}

// ---- Handy einrichten ----
function ortCopyFieldHtml(id, label, value, secret) {
  return field(`<label for="${id}">${escapeHtml(label)}</label>`, `<div class="input-with-actions">
      <input id="${id}" class="mono" readonly value="${escapeHtml(value)}" ${secret ? 'type="password" autocomplete="off"' : ""}>
      ${secret ? `<button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="${escapeHtml(label)} anzeigen">${EYE_ICON}</button>` : ""}
      <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="${escapeHtml(label)} kopieren">${COPY_ICON}</button>
    </div>`);
}

function openOrtDeviceDialog(me) {
  const d = me.device;
  const status = !d
    ? '<span class="st-text st-none">– noch nicht eingerichtet</span>'
    : d.lastSeenAt ? `<span class="st-text st-ok">✓ meldet sich</span> <span class="muted">zuletzt ${escapeHtml(fmtDate(d.lastSeenAt))}</span>` : '<span class="st-text st-warn">! eingerichtet, hat sich aber noch nie gemeldet</span>';
  const overlay = openDialog(`
    <h2>Handy einrichten</h2>
    <div class="stack">
      <p>Zustand: ${status}</p>
      ${!me.enabled ? '<p class="callout callout-warn">! Die Ortung ist in den Einstellungen ausgeschaltet.</p>' : ""}
      ${!me.officeReady ? '<p class="callout callout-warn">! Das Büro hat noch keinen Ort. Ohne ihn wird die Anfahrt erst ab dem zweiten Kunden des Tages erkannt (Einstellungen → Ortung &amp; Besuche).</p>' : ""}
      <ol>
        <li><strong>OwnTracks installieren</strong> (kostenlos, App Store bzw. Google Play).</li>
        <li><strong>Einrichtungslink erzeugen</strong> (unten). Öffnest du diese Seite auf dem Handy, übernimmt „In OwnTracks öffnen“ alles auf einmal. Am Rechner: die drei Werte in OwnTracks unter <em>Einstellungen → Verbindung</em> eintragen, Modus <em>HTTP</em>.</li>
        <li>In OwnTracks den Standortzugriff <strong>„Immer“</strong> erlauben. Nur dann kommen Ankunft und Abfahrt auch bei gesperrtem Handy an.</li>
      </ol>
      <div id="ort-setup-out"></div>
      <details class="fold is-plain">
        <summary>Was gespeichert wird</summary>
        <div class="fold-body"><ul>
          <li>Ankunft und Abfahrt an bekannten Orten: Büro und Kunden. Daraus werden deine Besuche.</li>
          <li>Die letzte Position, nur um dem Handy die nächstgelegenen Kunden als Bereiche zu schicken. Sie wird bei jeder Meldung überschrieben, eine Bewegungsspur gibt es nicht.</li>
          <li>Die Verwaltung sieht nur, ob und wann sich dein Handy gemeldet hat, nicht wo du bist.</li>
          <li>Unbestätigte und verworfene Besuche verschwinden nach ${escapeHtml(String(me.retentionDays))} Tagen, gebuchte Zeiten bleiben am Ticket.</li>
        </ul></div>
      </details>
      ${d ? `<label class="switch-line"><input type="checkbox" role="switch" id="ort-paused" ${d.paused ? "checked" : ""}> Ortung pausieren (z. B. Feierabend, privat unterwegs)</label>` : ""}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        ${d ? '<button type="button" class="btn btn-danger" id="ort-delete">Gerät entfernen</button>' : ""}
        <span class="spacer"></span>
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button>
        <button type="button" class="btn btn-primary" id="ort-link" ${me.enabled ? "" : "disabled"}>${d ? "Neuen Einrichtungslink erzeugen" : "Einrichtungslink erzeugen"}</button>
      </div>
    </div>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  $("dlg-cancel").addEventListener("click", () => { overlay.remove(); render(); });
  $("ort-link").addEventListener("click", async () => {
    if (d) {
      const ok = await window.stackDialog.confirm("Ein neuer Link erzeugt ein neues Passwort. Das bisher eingerichtete Handy meldet sich danach nicht mehr, bis du den neuen Link dort übernimmst.", { title: "Neuen Einrichtungslink erzeugen", confirmLabel: "Neuen Link erzeugen" });
      if (!ok) return;
    }
    try {
      const r = await api("/api/ortung/me/device", { method: "POST" });
      $("ort-setup-out").innerHTML = `<div class="stack card">
        <p class="callout callout-warn">! Das Passwort wird nur jetzt angezeigt. Später hilft nur ein neuer Link.</p>
        <p><a class="btn btn-primary" href="${escapeHtml(r.link)}">${PHONE_ICON} In OwnTracks öffnen</a></p>
        <div class="form-grid">
          ${ortCopyFieldHtml("ort-url", "Adresse (URL)", r.endpoint, false)}
          ${ortCopyFieldHtml("ort-user", "Benutzer", r.username, false)}
          ${ortCopyFieldHtml("ort-pass", "Passwort", r.token, true)}
        </div>
      </div>`;
      wireMaskedFields($("ort-setup-out"));
      $("ort-link").textContent = "Neuen Einrichtungslink erzeugen";
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
  $("ort-paused")?.addEventListener("change", async (e) => {
    try {
      await api("/api/ortung/me/pause", { method: "PUT", body: { paused: e.target.checked } });
      flash(e.target.checked ? "Ortung pausiert." : "Ortung läuft wieder.");
    } catch (err) {
      e.target.checked = !e.target.checked;
      stackDialog.fieldError(overlay, err.message);
    }
  });
  $("ort-delete")?.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm("Gerät entfernen? Das Handy meldet sich danach nicht mehr, und alle noch nicht gebuchten Besuche werden gelöscht. Gebuchte Zeiten bleiben an den Tickets. In OwnTracks kannst du die Verbindung anschließend löschen.", { title: "Gerät entfernen", confirmLabel: "Entfernen und löschen" });
    if (!ok) return;
    try {
      await api("/api/ortung/me/device", { method: "DELETE" });
      overlay.remove();
      flash("Gerät entfernt, offene Besuche gelöscht.");
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// ---- Einstellungen „Ortung & Besuche“ ----
let ortAdmin = null;

async function renderOrtungSettings() {
  try {
    ortAdmin = await api("/api/settings/ortung");
  } catch (err) {
    view.innerHTML = `<p class="field-error">Die Einstellungen der Ortung konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  const d = ortAdmin;
  const s = d.settings;
  const office = d.office;
  const officeState = office ? `${ORT_STATUS[office.status] || ""}${office.source === "manual" ? ' <span class="muted">(von Hand)</span>' : ""}` : '<span class="st-text st-none">– noch nicht gesetzt</span>';
  const placesOk = d.places.filter((p) => p.status === "ok").length;
  const placeRows = d.places.map((p) => `<tr data-row-menu="">
      <td><button type="button" class="row-link ort-place" data-id="${p.id}">${escapeHtml(p.label)}</button>${p.active ? "" : ' <span class="badge">ausgeschlossen</span>'}</td>
      <td>${p.address ? escapeHtml(p.address) : '<span class="muted">—</span>'}</td>
      <td>${ORT_STATUS[p.status] || escapeHtml(p.status)}${p.source === "manual" ? '<br><span class="muted text-xs">von Hand</span>' : ""}</td>
      <td class="mono">${p.lat != null ? `<a href="https://www.openstreetmap.org/?mlat=${p.lat}&amp;mlon=${p.lon}#map=17/${p.lat}/${p.lon}" target="_blank" rel="noopener">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</a>` : "—"}</td>
      <td>${p.radiusM ? `${p.radiusM} m` : `<span class="muted">${s.radiusM} m</span>`}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${p.label}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-ghost btn-sm ort-place" data-id="${p.id}">Ort bearbeiten</button>
        ${p.source === "manual" ? `<button type="button" class="btn btn-ghost btn-sm ort-reset" data-id="${p.id}">Wieder aus der Adresse bestimmen</button>` : ""}
        <button type="button" class="btn btn-ghost btn-sm ort-toggle" data-id="${p.id}" data-active="${p.active ? "1" : "0"}">${p.active ? "Ausschließen" : "Wieder einbeziehen"}</button>
      </div></td>
    </tr>`).join("");
  const deviceRows = d.devices.map((x) => `<tr data-row-menu="">
      <td>${escapeHtml(x.name)}</td>
      <td>${escapeHtml(fmtDate(x.createdAt))}</td>
      <td>${x.lastSeenAt ? escapeHtml(fmtDate(x.lastSeenAt)) : '<span class="st-text st-warn">! noch nie</span>'}</td>
      <td>${x.paused ? '<span class="st-text st-none">– pausiert</span>' : '<span class="st-text st-ok is-quiet">✓ aktiv</span>'}</td>
      <td>${x.openVisits}</td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${x.name}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-danger btn-sm ort-dev-del" data-user="${escapeHtml(x.username)}" data-name="${escapeHtml(x.name)}">Gerät entfernen</button>
      </div></td>
    </tr>`).join("");
  view.innerHTML = `<div class="stack">
    <section class="card admin-sec" data-sec="ort-general">
      <div class="card-head"><h2>Allgemein</h2></div>
      <form id="ort-settings" class="stack form-grid" novalidate autocomplete="off">
        <label class="switch-line is-full"><input type="checkbox" role="switch" id="os-enabled" ${s.enabled ? "checked" : ""}> Ortung eingeschaltet</label>
        ${field('<label for="os-office">Büroadresse</label>', `<input id="os-office" maxlength="300" value="${escapeHtml(s.officeAddress)}" ${d.companyAddress ? `placeholder="${escapeHtml(d.companyAddress)}" ` : ""}aria-describedby="os-office-hint">`, `<span class="hint" id="os-office-hint">Startpunkt der Anfahrt und Ziel der Rückfahrt, Format „Straße Nr, PLZ Ort“. ${d.companyAddress ? `Leer = Firmenanschrift aus <a href="${escapeHtml(settingsHref("#/unternehmen"))}">Einstellungen › Unternehmen ↗</a>${s.officeAddress ? "" : " (gilt gerade)"}; eine eigene Adresse weicht davon ab.` : `Noch keine Firmenanschrift in <a href="${escapeHtml(settingsHref("#/unternehmen"))}">Einstellungen › Unternehmen ↗</a> — dort eintragen oder hier eine eigene Adresse.`} Zustand: ${officeState}</span>`)}
        ${field('<label for="os-office-coords">Büro-Koordinaten (optional)</label>', `<input id="os-office-coords" class="mono" aria-describedby="os-office-coords-hint" value="${office && office.source === "manual" && office.lat != null ? `${office.lat}, ${office.lon}` : ""}">`, '<span class="hint" id="os-office-coords-hint">Nur nötig, wenn die Adresse nicht gefunden wird. Breite, Länge, z. B. 48.39840, 9.99160 aus OpenStreetMap.</span>')}
        ${field('<label for="os-radius">Radius um einen Ort (m)</label>', `<input id="os-radius" type="number" min="50" max="2000" step="10" value="${s.radiusM}">`)}
        ${field('<label for="os-minstay">Mindestaufenthalt (min)</label>', `<input id="os-minstay" type="number" min="1" max="120" value="${s.minStayMin}">`, '<span class="hint">Kürzer gilt als Vorbeifahrt.</span>')}
        ${field('<label for="os-maxtravel">Längste Fahrt (h)</label>', `<input id="os-maxtravel" type="number" min="1" max="12" value="${s.maxTravelH}">`, '<span class="hint">Größere Lücken zwischen Abfahrt und Ankunft zählen nicht als Fahrt.</span>')}
        ${field('<label for="os-retention">Aufbewahrung (Tage)</label>', `<input id="os-retention" type="number" min="7" max="730" value="${s.retentionDays}">`, '<span class="hint">Danach werden erledigte und unbestätigte Besuche gelöscht. Gebuchte Zeiten bleiben am Ticket.</span>')}
        ${field('<label for="os-mode">Reiseart (Vorgabe)</label>', `<select id="os-mode">${d.travelModes.map((m) => `<option value="${m.value}" ${m.value === s.travelMode ? "selected" : ""}>${escapeHtml(m.label)}</option>`).join("")}</select>`)}
        <p class="field-error form-error is-full" hidden></p>
        <div class="is-full">${autosaveNoteHtml("os-status")}</div>
      </form>
      <p class="hint">Mitarbeitende richten ihr Handy selbst unter „Besuche → Handy einrichten“ ein und können die Ortung jederzeit pausieren. Vor dem Einsatz alle Betroffenen informieren und, falls vorhanden, den Betriebsrat beteiligen.</p>
    </section>
    <section class="card admin-sec" data-sec="ort-places">
      <div class="card-head"><h2>Kundenorte</h2><span class="muted">${placesOk} von ${d.places.length} mit Ort</span></div>
      <p class="muted">Aus den Adressen im Kundenstamm${d.geocoder ? " (Ortssuche über OpenStreetMap)" : ""}. Wird eine Adresse nicht gefunden, Koordinaten von Hand setzen. Das Handy überwacht immer das Büro und die nächstgelegenen Kunden (höchstens 19 Bereiche).</p>
      <div class="toolbar"><button type="button" class="btn btn-secondary btn-sm" id="ort-sync">${PIN_ICON} Mit Kundenstamm abgleichen</button></div>
      ${d.places.length ? `<div class="table-wrap mt-3"><table class="data-table"><caption class="sr-only">Kundenorte</caption>
        <thead><tr><th scope="col">Kunde</th><th scope="col">Adresse</th><th scope="col">Zustand</th><th scope="col">Koordinaten</th><th scope="col">Radius</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${placeRows}</tbody></table></div>` : '<div class="empty-state"><h3>Noch keine Kundenorte</h3><p>Mit dem Kundenstamm abgleichen, dann werden die Adressen gesucht.</p></div>'}
      <p class="field-error form-error" hidden></p>
    </section>
    <section class="card admin-sec" data-sec="ort-devices">
      <div class="card-head"><h2>Geräte</h2><span class="muted">${d.devices.length}</span></div>
      <p class="muted">Wer ein Handy eingerichtet hat. Positionen sind hier bewusst nicht zu sehen.</p>
      ${d.devices.length ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Eingerichtete Geräte</caption>
        <thead><tr><th scope="col">Person</th><th scope="col">Eingerichtet</th><th scope="col">Zuletzt gemeldet</th><th scope="col">Zustand</th><th scope="col">Offene Besuche</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${deviceRows}</tbody></table></div>` : '<p class="muted">Noch niemand.</p>'}
    </section>
  </div>`;
  wireOrtungSettings();
}

function ortParseCoords(raw) {
  const m = /^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/.exec(String(raw || ""));
  if (!m) return null;
  return { lat: Number(m[1].replace(",", ".")), lon: Number(m[2].replace(",", ".")) };
}

function wireOrtungSettings() {
  const $ = (id) => view.querySelector(`#${id}`);
  const placesSec = view.querySelector('[data-sec="ort-places"]');
  // Einstellungen speichern sich selbst (ein Speichermodell für alle Einstellungsseiten, autosave.js). Kein render()
  // im Speichern: das wartet selbst auf diesen Weg.
  const readOrt = () => {
    const body = {
      enabled: $("os-enabled").checked, officeAddress: $("os-office").value.trim(), radiusM: Number($("os-radius").value), minStayMin: Number($("os-minstay").value),
      maxTravelH: Number($("os-maxtravel").value), retentionDays: Number($("os-retention").value), travelMode: $("os-mode").value,
    };
    const rawCoords = $("os-office-coords").value.trim();
    if (rawCoords) {
      const c = ortParseCoords(rawCoords);
      if (!c) return { error: "Büro-Koordinaten: Breite, Länge (z. B. 48.39840, 9.99160)." };
      body.officeLat = c.lat;
      body.officeLon = c.lon;
    }
    return { body };
  };
  const ortForm = $("ort-settings");
  wireAutosaveForm(ortForm, {
    statusEl: $("os-status"),
    validate: () => formValidityMessage(ortForm) || readOrt().error || "",
    save: async () => {
      const r = readOrt();
      if (r.error) throw new Error(r.error);
      const res = await api("/api/settings/ortung", { method: "PUT", body: r.body });
      if (res.office && res.office.status === "not_found") flash("Die Büroadresse wurde nicht gefunden, bitte Koordinaten setzen.", "warn");
    },
  });
  $("ort-sync").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    try {
      const r = await api("/api/settings/ortung/sync", { method: "POST" });
      const g = r.geocoded || {};
      flash(`${r.customers} Kunden abgeglichen, ${g.ok || 0} Orte gefunden${g.notFound ? `, ${g.notFound} nicht gefunden` : ""}.`);
      render();
    } catch (err) {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      stackDialog.fieldError(placesSec, err.message);
    }
  });
  view.querySelectorAll(".ort-place").forEach((b) => b.addEventListener("click", () => openOrtPlaceDialog(ortAdmin.places.find((p) => String(p.id) === b.dataset.id))));
  view.querySelectorAll(".ort-reset").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/settings/ortung/places/${b.dataset.id}`, { method: "PATCH", body: { reset: true } });
      flash("Ort wird wieder aus der Adresse bestimmt (beim nächsten Abgleich).");
      render();
    } catch (err) {
      stackDialog.fieldError(placesSec, err.message);
    }
  }));
  view.querySelectorAll(".ort-toggle").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/settings/ortung/places/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
      render();
    } catch (err) {
      stackDialog.fieldError(placesSec, err.message);
    }
  }));
  view.querySelectorAll(".ort-dev-del").forEach((b) => b.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm(`Das Gerät von „${b.dataset.name}“ entfernen? Es meldet sich danach nicht mehr, nicht gebuchte Besuche dieser Person werden gelöscht.`, { title: "Gerät entfernen", confirmLabel: "Entfernen" });
    if (!ok) return;
    try {
      await api(`/api/settings/ortung/devices/${encodeURIComponent(b.dataset.user)}`, { method: "DELETE" });
      flash("Gerät entfernt.");
      render();
    } catch (err) {
      window.stackDialog.error(err.message);
    }
  }));
}

function openOrtPlaceDialog(p) {
  if (!p) return;
  const overlay = openDialog(`
    <h2>Ort: ${escapeHtml(p.label)}</h2>
    <form id="op-form" class="stack form-grid" novalidate autocomplete="off">
      <p class="is-full muted">${p.address ? escapeHtml(p.address) : "Im Kundenstamm ist keine Adresse hinterlegt."}</p>
      ${field('<label for="op-coords">Koordinaten (Breite, Länge)</label>', `<input id="op-coords" class="mono" value="${p.lat != null ? `${p.lat}, ${p.lon}` : ""}" placeholder="48.39840, 9.99160">`, '<span class="hint">In OpenStreetMap rechts klicken → „Adresse anzeigen“ zeigt die Koordinaten. Von Hand gesetzte Werte überschreibt kein Abgleich.</span>')}
      ${field('<label for="op-radius">Radius (m)</label>', `<input id="op-radius" type="number" min="50" max="2000" step="10" value="${p.radiusM || ""}" placeholder="Vorgabe ${ortAdmin.settings.radiusM}">`, '<span class="hint">Leer = Vorgabe. Größer bei weitläufigem Gelände.</span>')}
      <p class="field-error form-error is-full" hidden></p>
      <div class="actions is-full"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  wireDialogForm(overlay, "#op-form", async () => {
    const body = {};
    const raw = $("op-coords").value.trim();
    const sameCoords = p.lat != null && raw === `${p.lat}, ${p.lon}`;
    if (raw && !sameCoords) {
      const c = ortParseCoords(raw);
      if (!c) throw new Error("Koordinaten: Breite, Länge (z. B. 48.39840, 9.99160).");
      body.lat = c.lat;
      body.lon = c.lon;
    }
    const rad = $("op-radius").value.trim();
    body.radiusM = rad ? Number(rad) : null;
    await api(`/api/settings/ortung/places/${p.id}`, { method: "PATCH", body });
    overlay.remove();
    flash("Ort gespeichert.");
    render();
  });
}
