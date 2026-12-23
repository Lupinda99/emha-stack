// Datensatzlisten: Caches, Tags, Beziehungen, Sortierung, Dialoge, Benutzer-Detail
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-itdoku-tabs.js geladen — Reihenfolge nicht ändern.

// Populated per customer whenever the "Geräte"-Tab (general-devices) needs its
// "Verknüpftes Rack-Gerät" dropdown/badge — fetched once per renderRecordListSection call rather
// than per row, since it's the same customer-wide list for every row in the table.
let rackDevicesCache = [];
// Populated whenever the "Geräte" or "Benutzer" tab is open — used both for the
// general-device-select dropdown/badge on user entries and by the Windows-Server-Import summary.
let generalDevicesCache = [];
// Populated in renderRackEditor for the "Verbindung anlegen" dialog's VLAN datalist/hint (see
// onPortClick) — the customer's named VLANs (IT-Dokumentation → VLANs-Tab), so the admin picks a
// known "10 – Büro" instead of having to remember/retype bare numbers every time.
let rackVlansCache = [];

// The customer's Standorte, fetched whenever a record type has a location-select field — same
// fetch-once-per-render-not-once-per-row reasoning as rackDevicesCache above.
let locationsCache = [];
// The customer's whole tag vocabulary ({id, name, device_count, license_count}) — feeds the
// autocomplete in the record dialog and the bulk-tag dialog.
let customerTagsCache = [];

function locationBadge(locationId) {
  const l = locationsCache.find((x) => String(x.id) === String(locationId));
  if (!l) return `<span class="muted">—</span>`;
  return escapeHtml(l.name);
}

function tagBadgesHtml(tags) {
  if (!tags || tags.length === 0) return `<span class="muted">—</span>`;
  return `<span class="tags">${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</span>`;
}

// --- Tag-Eingabefeld (Chips + Autocomplete) ---
// Seit 2026-09-29 der zentrale Baustein shared/tag-input.js (vorher eine eigene Chip-Eingabe hier):
// Chips mit „×", Enter/Komma übernimmt, Rücktaste im leeren Feld entfernt den letzten, Vorschläge
// aus den vorhandenen Tags des Kunden über die <datalist>. Das Feld selbst trägt „a, b, c".
function tagInputHtml(currentTags, { id = "rt-tags", label = "Tags", placeholder = "Tag eingeben, Enter zum Hinzufügen" } = {}) {
  return `
    <label for="${id}">${escapeHtml(label)}</label>
    <input id="${id}" type="text" data-tag-input list="${id}-options" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml((currentTags || []).join(", "))}">
    <datalist id="${id}-options">${customerTagsCache
      .map((t) => `<option value="${escapeHtml(t.name)}"></option>`)
      .join("")}</datalist>`;
}

// Liefert { values() } — die aktuelle Tag-Liste, gelesen beim Absenden. Getipptes, aber nicht
// bestätigtes übernimmt shared/tag-input.js vor dem Absenden selbst.
function wireTagInput(scopeEl, id = "rt-tags") {
  const input = scopeEl.querySelector(`#${id}`);
  if (!input) return null;
  return {
    values: () => {
      const seen = new Set();
      return input.value.split(",").map((t) => t.trim().replace(/\s+/g, " ").slice(0, 40)).filter((t) => {
        const k = t.toLowerCase();
        if (!t || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
  };
}

// Bulk tagging on top of the list's existing multi-select. Add and remove in one dialog rather than
// two separate actions: "diese 30 Geräte sind jetzt Filiale-2, nicht mehr Zentrale" is one thought.
// Ein Tag-Dialog für alle Sammelaktionen (Inventar 2 N3): Kunde › Geräte, IT-Doku-Listen und die
// kundenübergreifende Liste (RMM › Lagebild › Alle Geräte, openBulkTagDialogGroups). Hinzufügen
// und Entfernen; Tags gehören je Kunde, deshalb ein Aufruf je Kunde.
function openBulkTagDialog(customerId, rt, ids, onDone) {
  openBulkTagDialogGroups(rt, [{ customerId, ids }], onDone);
}

function openBulkTagDialogGroups(rt, groups, onDone) {
  const total = groups.reduce((n, g) => n + g.ids.length, 0);
  openDialog(`
    <h2>Tags vergeben</h2>
    <p><strong>${total} ${total === 1 ? "Objekt ist" : "Objekte sind"} betroffen</strong>
       <span class="muted">(${escapeHtml(rt.tabLabel)}${groups.length > 1 ? `, ${groups.length} Kunden` : ""}).</span></p>
    <form id="bulk-tag-form">
      ${tagInputHtml([], { label: "Tags hinzufügen" })}
      ${tagInputHtml([], { id: "bulk-tag-remove", label: "Tags entfernen (optional)", placeholder: "Tag-Name, Enter übernimmt" })}
      <div class="form-error field-error" id="bulk-tag-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="bulk-tag-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Übernehmen</button>
      </div>
    </form>
  `);
  const tagField = wireTagInput(dialogContent);
  document.getElementById("bulk-tag-cancel").addEventListener("click", closeDialog);
  document.getElementById("bulk-tag-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const add = tagField ? tagField.values() : [];
    const remove = wireTagInput(dialogContent, "bulk-tag-remove").values();
    if (add.length === 0 && remove.length === 0) {
      stackDialog.fieldError(errorScope(document.getElementById("bulk-tag-error")), "Kein Tag angegeben.");
      return;
    }
    try {
      for (const g of groups) {
        if (!g.ids.length) continue;
        await api(`/api/customers/${g.customerId}/tags/bulk`, {
          method: "POST",
          body: JSON.stringify({ entity_type: rt.taggable, ids: g.ids, add, remove }),
        });
      }
      closeDialog();
      onDone();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("bulk-tag-error")), err.message);
    }
  });
}

// Assigns a Standort to many devices at once. The counterpart to bulk tagging, and the only
// practical way to sort an existing customer's already-imported devices onto their sites — an
// import that ran before Standorte existed left every device unassigned, and there is no reliable
// way to guess them (the free-text Standort field is empty on all of them).
// Abschluss-Fixrunde 3 (I1): die Standorte kommen immer frisch vom Kunden (nicht aus einem
// Zwischenspeicher, der zu einem anderen Kunden gehören oder leer sein kann), und eine leere Auswahl
// wird abgelehnt — Entfernen der Zuordnung nur über den eigenen Eintrag mit Rückfrage.
async function openBulkLocationDialog(customerId, ids, onDone) {
  let locations;
  try {
    locations = (await api(`/api/customers/${customerId}/locations`)).locations || [];
  } catch (err) {
    stackDialog.error(err.message || "Standorte konnten nicht geladen werden.");
    return;
  }
  openDialog(`
    <h2>Standort zuweisen</h2>
    <p><strong>${ids.length} ${ids.length === 1 ? "Objekt ist" : "Objekte sind"} betroffen</strong>
       <span class="muted">(Geräte). Der bisherige Standort wird überschrieben.</span></p>
    <form id="bulk-loc-form">
      <label for="bulk-loc-select">Standort</label>
      <select id="bulk-loc-select" name="location_id">
        <option value="">— bitte wählen —</option>
        ${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}
        <option value="__none">Standortzuordnung entfernen</option>
      </select>
      ${locations.length ? "" : `<p class="muted">Für diesen Kunden ist noch kein Standort angelegt (Reiter „Standorte &amp; Schränke“).</p>`}
      <div class="form-error field-error" id="bulk-loc-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="bulk-loc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Zuweisen</button>
      </div>
    </form>
  `);
  document.getElementById("bulk-loc-cancel").addEventListener("click", closeDialog);
  document.getElementById("bulk-loc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const value = document.getElementById("bulk-loc-select").value;
    if (!value) { stackDialog.fieldError(errorScope(document.getElementById("bulk-loc-error")), "Bitte einen Standort wählen."); return; }
    const clear = value === "__none";
    if (clear && !(await stackDialog.confirm(`Bei ${ids.length} ${ids.length === 1 ? "Gerät" : "Geräten"} die Standortzuordnung entfernen?`, { title: "Standort zuweisen", confirmLabel: "Entfernen" }))) return;
    try {
      await api(`/api/customers/${customerId}/general-devices/bulk-location`, {
        method: "POST",
        body: JSON.stringify(clear ? { ids, clear: true } : { ids, location_id: value }),
      });
      closeDialog();
      onDone();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("bulk-loc-error")), err.message);
    }
  });
}

// --- Geräte-Beziehungen im Bearbeiten-Dialog ---
// A compact list plus one "add" row, inside the device dialog. Explicitly not a diagram: the whole
// point of the "kleine Variante" is documenting "dieser Server hostet diese VM" where you're
// already looking, not maintaining a second topology model beside the rack view.
async function renderDeviceRelations(containerEl, device, customerId) {
  if (!containerEl) return;
  let data;
  try {
    data = await api(`/api/general-devices/${device.id}/relations`);
  } catch {
    containerEl.innerHTML = `<p class="muted">Verknüpfungen konnten nicht geladen werden.</p>`;
    return;
  }
  const others = generalDevicesCache.filter((d) => String(d.id) !== String(device.id));
  containerEl.innerHTML = `
    ${
      data.items.length === 0
        ? `<p class="mt-0 muted">Noch keine Verknüpfungen.</p>`
        : `<ul class="relation-list">
            ${data.items
              .map(
                (r) => `
              <li class="relation-row" data-id="${r.id}">
                <span class="relation-dir" aria-hidden="true">${r.direction === "out" ? "→" : "←"}</span>
                <span class="relation-label">${escapeHtml(r.label || "verbunden mit")}</span>
                <span class="relation-device">${
                  r.geraetetyp ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(r.geraetetyp)})"></span>` : ""
                }${escapeHtml(r.device_name)}</span>
                <span class="relation-origin muted">${r.direction === "out" ? "" : "(von dort verknüpft)"}</span>
                ${
                  meState.canWrite
                    ? `<button type="button" class="btn-icon is-danger relation-delete-btn" data-id="${r.id}" title="Verknüpfung entfernen" aria-label="Verknüpfung mit ${escapeHtml(r.device_name)} entfernen">${CLOSE_ICON}</button>`
                    : ""
                }
              </li>`
              )
              .join("")}
          </ul>`
    }
    ${
      !meState.canWrite || others.length === 0
        ? ""
        : `<div class="relation-add">
            <input id="rel-label" type="text" list="rel-label-options" placeholder="Beziehung (z.B. hostet)" value="hostet">
            <datalist id="rel-label-options">${data.labels.map((l) => `<option value="${escapeHtml(l)}"></option>`).join("")}</datalist>
            <select id="rel-target"><option value="">— Gerät wählen —</option>${others
              .map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`)
              .join("")}</select>
            <button type="button" class="btn btn-ghost btn-sm" id="rel-add-btn">Hinzufügen</button>
          </div>
          <div class="form-error field-error" id="rel-error"></div>`
    }
  `;
  containerEl.querySelectorAll(".relation-delete-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diese Beziehung zwischen den Geräten entfernen?", { title: "Beziehung entfernen", confirmLabel: "Entfernen", danger: true })) return;
      try {
        await api(`/api/device-relations/${btn.dataset.id}`, { method: "DELETE" });
      } catch (err) {
        await stackDialog.error(err.message || "Die Beziehung konnte nicht entfernt werden.");
        return;
      }
      renderDeviceRelations(containerEl, device, customerId);
    });
  });
  document.getElementById("rel-add-btn")?.addEventListener("click", async () => {
    const target = document.getElementById("rel-target").value;
    const errEl = document.getElementById("rel-error");
    stackDialog.clearFieldError(errorScope(errEl));
    if (!target) {
      stackDialog.fieldError(errorScope(errEl), "Bitte ein Gerät auswählen.");
      return;
    }
    try {
      await api(`/api/general-devices/${device.id}/relations`, {
        method: "POST",
        body: JSON.stringify({ related_device_id: target, label: document.getElementById("rel-label").value }),
      });
      renderDeviceRelations(containerEl, device, customerId);
    } catch (err) {
      stackDialog.fieldError(errorScope(errEl), err.message);
    }
  });
}

function linkedDeviceBadge(linkedId) {
  if (!linkedId) return "—";
  const d = rackDevicesCache.find((rd) => String(rd.id) === String(linkedId));
  if (!d) return `<span class="muted">(gelöscht)</span>`;
  return `<a href="#/schrank/${d.rack_id}" class="device-know-link" title="Im Schrank ${escapeHtml(d.rack_name)} anzeigen">${escapeHtml(
    d.name
  )}</a>`;
}

function linkedGeneralDeviceBadge(linkedId, customerId) {
  if (!linkedId) return "—";
  const d = generalDevicesCache.find((gd) => String(gd.id) === String(linkedId));
  if (!d) return `<span class="muted">(gelöscht)</span>`;
  return `<a href="#/kunden/${customerId}/geraete/${d.id}" class="device-know-link" title="Gerät öffnen">${escapeHtml(
    d.name
  )}</a>`;
}

// Plain-text search haystack for one row's client-side filter — every non-sensitive field's
// displayed value (resolving device-select/general-device-select to the linked name, dates to
// their displayed form), never the encrypted field, same "don't search ciphertext" reasoning as
// the backend's global /api/search.
function rowSearchText(item, rt) {
  return rt.fields
    .filter((f) => !f.sensitive && !f.hidden)
    .map((f) => {
      if (f.type === "date") return formatDateDe(item[f.name]);
      if (f.type === "device-select") {
        const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
        return d ? d.name : "";
      }
      if (f.type === "general-device-select") {
        const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
        return d ? d.name : "";
      }
      // The Standort's name, never its raw id — searching "3" must not match every device that
      // happens to sit at location 3.
      if (f.type === "location-select") {
        const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
        return l ? l.name : "";
      }
      // Beschriftung UND Schlüssel: die Suche nach „Provider" soll die Zugänge dieser Kategorie
      // finden, und ein getippter Rohwert aus einem Import ebenso.
      if (f.type === "select") {
        const o = (f.options || []).find((x) => x.value === item[f.name]);
        return o ? `${o.label} ${o.value}` : item[f.name] || "";
      }
      return item[f.name] || "";
    })
    .join(" ")
    .toLowerCase();
}

// Table columns for a compact field (see RECORD_TYPES) live in the row's "⋯" popover instead of
// their own <th> — this builds just the value (no <td> wrapper) for that popover.
function compactFieldValueHtml(f, item, customerId, rtKey) {
  if (f.sensitive) return sensitiveWrapHtml(f.name, !!item.has_secret, rtKey ? `/api/${rtKey}/${item.id}/reveal` : "");
  if (f.type === "date") return escapeHtml(formatDateDe(item[f.name]));
  if (f.type === "select") return escapeHtml((f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "—");
  if (f.type === "location-select") return locationBadge(item[f.name]);
  if (f.type === "device-select") return linkedDeviceBadge(item[f.name]);
  if (f.type === "general-device-select") return linkedGeneralDeviceBadge(item[f.name], customerId);
  if (f.name === "geraetetyp") {
    return `${
      item[f.name] ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(item[f.name])})"></span>` : ""
    }${escapeHtml(item[f.name] || "—")}`;
  }
  return escapeHtml(item[f.name] || "—");
}

// --- Sortier-/Filterzustand je Record-Liste ---
// Kept in memory per record type so switching tabs back and forth doesn't reset the sort you just
// set, but deliberately NOT in the URL or localStorage: this is a working view of a list, not
// something worth bookmarking, and a sticky filter that survives a reload would eventually have
// someone staring at a filtered list wondering where their devices went.
const recordListState = {};
function listStateFor(key) {
  if (!recordListState[key]) recordListState[key] = { sortField: null, sortDir: "asc", query: "", chips: {} };
  return recordListState[key];
}

// The value a row sorts by for a given column — resolves the same things the cell displays
// (linked device names, the Standort's name) rather than the raw id, so the order matches what's
// actually on screen. Returns "" for anything unset; those always sort last, in both directions.
function recordSortValue(item, f) {
  if (!f) return "";
  if (f.type === "date") return item[f.name] || "";
  // Sortiert nach dem, was in der Spalte steht (der deutschen Beschriftung), nicht nach dem
  // gespeicherten Schlüssel — sonst käme „Anwendung" hinter „Provider" heraus.
  if (f.type === "select") return (f.options || []).find((o) => o.value === item[f.name])?.label || String(item[f.name] || "");
  if (f.type === "location-select") return locationsCache.find((l) => String(l.id) === String(item[f.name]))?.name || "";
  if (f.type === "device-select") return rackDevicesCache.find((d) => String(d.id) === String(item[f.name]))?.name || "";
  if (f.type === "general-device-select") return generalDevicesCache.find((d) => String(d.id) === String(item[f.name]))?.name || "";
  if (f.name === "__tags") return (item.tags || []).join(", ");
  return String(item[f.name] ?? "").trim();
}

// Off-/Onboarding-Checkliste zu einem Benutzer (Spec §6.4). Der Server baut das Dokument aus dem
// verknüpften Gerät und den Kanten zusammen; hier wird nur angestoßen und danach dorthin
// gesprungen — das fertige Dokument IST die Rückmeldung. Passwörter stehen nie darin.
//
// `checklistInFlight` sperrt den zweiten Klick: zwischen Klick und Sprung vergeht eine spürbare
// Zeit (das Dokument wird erst gebaut), und ohne Sperre entstünden aus einem Doppelklick zwei
// gleich betitelte Checklisten, von denen eine sofort wieder gelöscht werden müsste.
let checklistInFlight = false;
async function createItUserChecklist(item, kind) {
  if (checklistInFlight) return;
  checklistInFlight = true;
  try {
    const res = await api(`/api/it-users/${item.id}/checklist`, {
      method: "POST",
      body: JSON.stringify({ kind }),
    });
    const doc = res.document || {};
    const cid = doc.customer_id || item.customer_id;
    window.location.hash = `/kunden/${cid}/dokumente/${res.document_id}`;
  } catch (err) {
    stackDialog.error(`Checkliste konnte nicht angelegt werden: ${err.message}`);
  } finally {
    checklistInFlight = false;
  }
}

// "Etiketten drucken" (Geräteliste, Mehr-Menü eines Geräts): öffnet labels mit dem Kunden und den
// ausgewählten general_devices vorausgewählt (Paket C, labels' "Aus doku übernehmen"). labels
// kennt nur die zentrale Kunden-ID (Kundenstamm), nie dokus lokale — deshalb erst nachschlagen,
// nie `customerId` selbst mitschicken. Kein data-link/app:labels hier: die Ziel-URL trägt eine
// Query, die data-link (nur ein Hostlabel) nicht bilden kann.
async function openLabelsForDevices(customerId, deviceIds) {
  let customer;
  try {
    ({ customer } = await api(`/api/customers/${customerId}`));
  } catch {
    stackDialog.error("Kunde konnte nicht geladen werden.");
    return;
  }
  if (!customer || !customer.central_id) {
    stackDialog.warn("Dieser Kunde ist nicht mit dem Kundenstamm verknüpft — labels kann ihn dort nicht finden.");
    return;
  }
  const base = window.stack && window.stack.url ? window.stack.url("labels") : "";
  const params = new URLSearchParams({ doku: customer.central_id });
  if (deviceIds && deviceIds.length) params.set("devices", deviceIds.join(","));
  window.open(`${base}/?${params.toString()}`, "_blank", "noopener");
}

// Anlegen/Bearbeiten-Dialog eines Datensatzes (herausgelöst aus renderRecordListSection, Abschluss-
// Fixrunde 2): dieselbe Maske für die IT-Doku-Listen und für Kunde › Geräte („Gerät anlegen",
// „Bearbeiten" auf der Geräteseite). Die Auswahllisten kommen aus den Caches, die
// loadRecordDialogCaches bzw. renderRecordListSection füllen. onSaved läuft nach dem Speichern.
function openRecordEditDialog(rt, customerId, item, onSaved) {
  const isEdit = !!item;
  // Name bzw. Bezeichnung ist Pflicht (der Server lehnt ein leeres Feld ebenso ab). Ein alter Eintrag
  // ohne Namen bleibt bearbeitbar, wie auf dem Server.
  const nameRequired = !isEdit || !!String((item && item[rt.nameField]) || "").trim();
  const requiredAttr = (f) => (f.name === rt.nameField && nameRequired ? " required" : "");
  function renderField(f) {
    return `
        <label for="rt-${f.name}">${escapeHtml(f.label)}${requiredAttr(f) ? ' <span aria-hidden="true">*</span>' : ""}</label>
        ${
          f.sensitive
            ? meState.canViewSecrets
              ? passwordInputHtml(`rt-${f.name}`, f.name, "", {
                  revealUrl: item ? `/api/${rt.key}/${item.id}/reveal` : "",
                  hasValue: !!(item && item.has_secret),
                }) + (item ? secretHistoryHtml(`/api/${rt.key}/${item.id}/secret-history`) : "")
              : `${passwordInputHtml(`rt-${f.name}`, f.name, "")}
                 <p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern — du kannst es nicht einsehen.</p>`
            : f.type === "device-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Rack-Gerät —</option>
                ${rackDevicesCache
                  .map(
                    (d) =>
                      `<option value="${d.id}" ${
                        item && String(item[f.name]) === String(d.id) ? "selected" : ""
                      }>${escapeHtml(d.rack_name)} · ${escapeHtml(d.name)}</option>`
                  )
                  .join("")}
              </select>`
            : f.type === "select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                ${(f.options || [])
                  .map((o) => {
                    const current = item ? item[f.name] : f.default;
                    return `<option value="${escapeHtml(o.value)}" ${String(current) === String(o.value) ? "selected" : ""}>${escapeHtml(
                      o.label
                    )}</option>`;
                  })
                  .join("")}
              </select>`
            : f.type === "general-device-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Gerät —</option>
                ${generalDevicesCache
                  .map(
                    (d) =>
                      `<option value="${d.id}" ${
                        item && String(item[f.name]) === String(d.id) ? "selected" : ""
                      }>${escapeHtml(d.name)}</option>`
                  )
                  .join("")}
              </select>`
            : f.type === "location-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Standort —</option>
                ${locationsCache
                  .map(
                    (l) =>
                      `<option value="${l.id}" ${
                        item && String(item[f.name]) === String(l.id) ? "selected" : ""
                      }>${escapeHtml(l.name)}</option>`
                  )
                  .join("")}
              </select>`
            : `<input id="rt-${f.name}" name="${f.name}" type="${f.type || "text"}"${requiredAttr(f)} value="${escapeHtml(
                (item && item[f.name]) || ""
              )}">`
        }
      `;
  }
  // Record types with 6 or fewer fields stay a flat list; general-devices' 10 fields are
  // clustered into fieldGroups (see RECORD_TYPES) so the dialog doesn't read as one
  // undifferentiated wall of inputs — same pattern as NETWORK_OVERVIEW_LAYOUT's groups.
  const dialogFields = rt.fields.filter((f) => !f.hidden);
  const fieldsHtml = rt.fieldGroups
    ? rt.fieldGroups
        .map(
          (g) => `
        <fieldset class="field-group">
          <legend>${escapeHtml(g.label)}</legend>
          ${dialogFields
            .filter((f) => f.group === g.key)
            .map(renderField)
            .join("")}
        </fieldset>
      `
        )
        .join("")
    : dialogFields.map(renderField).join("");
  openDialog(`
    <h2>${escapeHtml(rt.entityLabel || "Eintrag")} ${isEdit ? "bearbeiten" : "anlegen"}</h2>
    <form id="rt-form">
      ${fieldsHtml}
      ${rt.taggable ? tagInputHtml((item && item.tags) || []) : ""}
      ${
        // Geräte-Beziehungen only make sense for a device that already exists (both ends need an
        // id), so a brand-new entry gets the section on its next open rather than a disabled one now.
        rt.key === "general-devices" && isEdit
          ? `<fieldset class="field-group">
               <legend>Verknüpfte Geräte</legend>
               <div id="rt-relations">${loadingTextHtml("Lädt Verknüpfungen …")}</div>
             </fieldset>`
          : ""
      }
      ${
        // Verknüpfungen (2026-09-21) auf der Lizenz-Ansicht: eine Lizenz hat keine eigene
        // Detailseite, ihre Ansicht IST dieser Dialog — deshalb sitzt der Baustein hier, genau
        // wie die Geräte-Beziehungen darüber. Auch hier erst beim Bearbeiten: eine Kante braucht
        // an beiden Enden eine ID.
        // Benutzer seit Runde 3 (Spec §6.4) aus demselben Grund: ein Benutzer hat keine eigene
        // Seite, und „wer hat welches Gerät, welchen Zugang, welche Lizenz" ist genau die Frage,
        // die beim Offboarding gestellt wird — dieselben Kanten speisen auch die Checkliste.
        (rt.key === "licenses" || rt.key === "users") && isEdit
          ? `<fieldset class="field-group">
               <legend>Verknüpfungen</legend>
               <div id="rt-xrelations"></div>
             </fieldset>`
          : ""
      }
      ${
        // Anhänge (Runde 3, Spec §4.2) an JEDEM Datensatztyp — Rechnung zur Lizenz, Foto vom
        // Typenschild, Kündigungsschreiben zum Zugang. Erst beim Bearbeiten: eine Datei braucht
        // eine Zeile, an der sie hängen kann. Das Auswahlfeld darin trägt bewusst kein `name`,
        // damit das Absenden des Formulars es nicht mit in den Rumpf nimmt.
        isEdit
          ? `<fieldset class="field-group">
               <legend>Anhänge</legend>
               <div id="rt-attachments"></div>
             </fieldset>`
          : ""
      }
      <div class="form-error field-error" id="rt-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rt-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  wirePasswordInputs(dialogContent);
  wireSecretHistory(dialogContent);
  const tagField = rt.taggable ? wireTagInput(dialogContent) : null;
  if (rt.key === "general-devices" && isEdit) renderDeviceRelations(document.getElementById("rt-relations"), item, customerId);
  if ((rt.key === "licenses" || rt.key === "users") && isEdit) {
    mountRelations(document.getElementById("rt-xrelations"), {
      customerId,
      type: rt.key === "users" ? "it_user" : "license",
      id: item.id,
      canEdit: meState.canWrite,
    });
  }
  if (isEdit) {
    mountAttachments(document.getElementById("rt-attachments"), {
      urlPrefix: rt.key,
      id: item.id,
      canWrite: meState.canWrite,
    });
  }
  // Users only: picking a device in "Server/Gerät" also fills the plain-text "Gerät" field with
  // its name, so the two stay in sync instead of reading as two unrelated fields (the free-text
  // one stays editable/independent — e.g. for a device not documented in general_devices yet —
  // this just saves retyping the name when a real link is being made).
  const linkedDeviceSelect = document.getElementById("rt-linked_general_device_id");
  const geraetInput = document.getElementById("rt-geraet");
  if (linkedDeviceSelect && geraetInput) {
    linkedDeviceSelect.addEventListener("change", () => {
      if (!linkedDeviceSelect.value) return;
      const d = generalDevicesCache.find((gd) => String(gd.id) === linkedDeviceSelect.value);
      if (d) geraetInput.value = d.name;
    });
  }
  document.getElementById("rt-cancel").addEventListener("click", closeDialog);
  document.getElementById("rt-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const body = {};
    // Versteckte Felder haben kein Eingabefeld — ihr bisheriger Wert wird unverändert
    // mitgeschickt, sonst würde ihn jedes Speichern leeren.
    // Passwortfelder nur, wenn sie angefasst wurden (secretBodyValue) — sonst fehlt das Feld im
    // Rumpf und der Server lässt das gespeicherte Passwort stehen.
    rt.fields.forEach((f) => {
      if (f.sensitive) {
        const v = secretBodyValue(ev.target, f.name);
        if (v !== undefined) body[f.name] = v;
        return;
      }
      body[f.name] = f.hidden ? (item && item[f.name]) || "" : fd.get(f.name);
    });
    if (tagField) body.tags = tagField.values();
    try {
      if (isEdit) {
        await api(`/api/${rt.key}/${item.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api(`/api/customers/${customerId}/${rt.key}`, { method: "POST", body: JSON.stringify(body) });
      }
      closeDialog();
      if (onSaved) onSaved();
    } catch (err) {
      // Lehnt der Server ein Feld ab („Name fehlt.“, field: "name"), steht die Meldung an diesem Feld.
      const badField = err && err.data && err.data.field;
      const target = badField && ev.target.elements[badField];
      if (target) stackDialog.fieldError(ev.target, err.message, target);
      else stackDialog.fieldError(errorScope(document.getElementById("rt-error")), err.message);
    }
  });
}

// Mehrere Datensätze in den Papierkorb (herausgelöst, Abschluss-Fixrunde 2 — auch Sammelaktion in
// Kunde › Geräte). Rückfrage, jede Zeile für sich (Tiefen-Audit A1, Befund 8: Teilerfolg wird
// gemeldet). false = abgebrochen.
async function trashRecordsBulk(rt, ids, items) {
  if (!ids.length) return false;
  // Seit Runde 3 ist Löschen nicht mehr endgültig: die Zeile landet samt Tags, Verknüpfungen
  // und Anhängen 30 Tage lang im Papierkorb (Spec §4.2).
  if (!await stackDialog.confirm(`${ids.length === 1 ? "1 Eintrag" : `${ids.length} Einträge`} in den Papierkorb legen? Wiederherstellen geht 30 Tage lang.`, { confirmLabel: "In den Papierkorb" })) return false;
  const results = await Promise.allSettled(ids.map((id) => api(`/api/${rt.key}/${id}`, { method: "DELETE" })));
  const failed = results.map((r, i) => ({ r, id: ids[i] })).filter(({ r }) => r.status === "rejected");
  const done = ids.length - failed.length;
  if (done > 0) showTrashToast(`${done} ${done === 1 ? "Eintrag" : "Einträge"} in den Papierkorb verschoben`);
  if (failed.length > 0) {
    const byId = new Map((items || []).map((it) => [String(it.id), it]));
    const parts = failed.slice(0, 3).map(({ r, id }) => {
      const it = byId.get(String(id));
      const name = (it && it[rt.nameField]) || `${rt.entityLabel} ${id}`;
      return `„${name}“: ${friendlyFetchError(r.reason)}`;
    });
    if (failed.length > 3) parts.push(`und ${failed.length - 3} weitere`);
    stackDialog.error(`${failed.length} von ${ids.length} Einträgen nicht in den Papierkorb gelegt — ${parts.join("; ")}`);
  }
  return true;
}

// „Gerätetypen aus MAC nachtragen" (herausgelöst, Abschluss-Fixrunde 2). Gibt die Zahl der
// eingeordneten Geräte zurück; die Meldung erscheint hier.
async function fillDeviceTypesFromMac(customerId) {
  const { filled, checked } = await api(`/api/customers/${customerId}/general-devices/fill-types-from-mac`, { method: "POST" });
  stackDialog.notice(
    filled > 0
      ? `${filled} von ${checked} Geräten ohne Typ wurden anhand ihrer MAC-Adresse eingeordnet.`
      : checked === 0
      ? "Alle Geräte mit MAC-Adresse haben bereits einen Typ."
      : `Keiner der ${checked} Hersteller ließ sich einem Gerätetyp zuordnen.`
  );
  return filled;
}

// Dieselben Caches, die renderRecordListSection vor dem Zeichnen lädt — für den Dialog ohne Liste.
async function loadRecordDialogCaches(rt, customerId) {
  await Promise.all([
    rt.key === "general-devices" ? api(`/api/customers/${customerId}/rack-devices`).then((r) => (rackDevicesCache = r.items)).catch(() => {}) : null,
    rt.fields.some((f) => f.type === "location-select") ? api(`/api/customers/${customerId}/locations`).then((r) => (locationsCache = r.locations)).catch(() => {}) : null,
    rt.taggable ? api(`/api/customers/${customerId}/tags`).then((r) => (customerTagsCache = r.tags)).catch(() => {}) : null,
    rt.key === "general-devices" || rt.key === "users" ? api(`/api/customers/${customerId}/general-devices-list`).then((r) => (generalDevicesCache = r.items)).catch(() => {}) : null,
  ]);
}

// `openId` (aus dem Deep-Link `?tab=<key>&open=<id>`) öffnet nach dem Zeichnen den
// Bearbeiten-Dialog genau dieses Datensatzes — der Weg, auf dem ein Suchtreffer oder eine
// Verknüpfung direkt in den Eintrag führt statt nur in die Liste.
async function renderRecordListSection(container, customerId, rt, openId) {
  // Kunde › Geräte (Abschluss-Fixrunde 2) nutzt die Import-/Werkzeug-Abläufe ohne Tabelle: ist der
  // Behälter ein solcher Ablauf-Behälter, geht es nach dem Ablauf zurück zur Geräteliste.
  if (container.__afterRecordFlow) return container.__afterRecordFlow();
  // `hidden` heißt: existiert in der Datenbank, aber nirgends auf dem Bildschirm (siehe users.geraet).
  const visibleFields = rt.fields.filter((f) => !f.compact && !f.hidden);
  const compactFields = rt.fields.filter((f) => f.compact && !f.hidden);
  // Only used to prefix "Benutzername" as "DOMAIN\user" on the Geräte-Tab (see username rendering
  // below) — left empty/unused for every other record type.
  const tabToken = container.closest("#itdoku-content") && typeof itDokuTabToken === "function" ? itDokuTabToken() : null;
  const needsLocations = rt.fields.some((f) => f.type === "location-select");
  const [{ items }] = await Promise.all([
    api(`/api/customers/${customerId}/${rt.key}`),
    needsLocations ? api(`/api/customers/${customerId}/locations`).then((r) => (locationsCache = r.locations)) : Promise.resolve(),
    // The customer's whole tag vocabulary — the autocomplete needs every tag, including ones not
    // currently on any row of this tab, so it can't be derived from `items` alone.
    rt.taggable ? api(`/api/customers/${customerId}/tags`).then((r) => (customerTagsCache = r.tags)) : Promise.resolve(),
    rt.key === "users"
      ? api(`/api/customers/${customerId}/general-devices-list`).then((r) => (generalDevicesCache = r.items))
      : Promise.resolve(),
  ]);
  // Auf der Kundenseite: kam die Antwort erst nach einem Reiterwechsel, gehört sie nicht mehr
  // hierher — weder ihr Inhalt noch ihre Menüeinträge (Review P3, siehe setItDokuTabActions).
  if (tabToken !== null && tabToken !== itDokuTabToken()) return;
  // Import/bulk-maintenance actions are each reached for once in a while (initial setup, an
  // occasional re-scan), not on every visit — tucked into a Werkzeuge dropdown so the header stays
  // down to "<Art> anlegen" for the record types where there'd otherwise be 3-4 buttons up top.
  // A record type with only one such action (just Excel-Import) keeps it as a plain button instead
  // — a one-item dropdown is just an extra click for no real decluttering benefit.
  const rtToolsItems = [
    ...(rt.key === "users" ? [{ label: "Geräte automatisch verknüpfen", id: "rt-auto-link-btn" }] : []),
    { label: "Excel-Import", id: "rt-excel-import-btn" },
    { label: "Excel-Mappe (alle Blätter)", id: "rt-workbook-import-btn" },
  ];
  // Aktionen im "⋯"-Menü einer einzelnen Zeile (Spec §6.4). Seltene Handlungen, die genau EINEN
  // Datensatz betreffen — sie gehören nicht als weiterer Knopf in jede Zeile. `run` bekommt den
  // Datensatz; das Menü schließt shared/row-menu.js selbst.
  const rowActions =
    rt.key === "users" && meState.canWrite
      ? [
          { label: "Offboarding-Checkliste", run: (item) => createItUserChecklist(item, "offboarding") },
          { label: "Onboarding-Checkliste", run: (item) => createItUserChecklist(item, "onboarding") },
        ]
      : [];
  // „Per Einmal-Link teilen" (TX-04, shared/handover.js): nur bei Zugängen mit hinterlegtem Passwort, nur für wen
  // es aufdecken darf und Passwörter (pass) benutzen darf – Quelle wie das Werkzeugmenü; ist das unbekannt, steht
  // der Eintrag da und pass bzw. die Anmeldung sagt es. Der Wert kommt über den protokollierten Einzelabruf
  // (Zweck „share") erst, wenn pass sich gemeldet hat, und geht nur per postMessage an das geöffnete pass-Fenster.
  const canShareOnce = rt.key === "access-credentials" && !!meState.canViewSecrets && !!window.stackHandover;
  if (canShareOnce) window.stackHandover.passAvailable();
  function shareEntry(item) {
    if (!canShareOnce || !item.has_secret || window.stackHandover.passAllowedNow() === false) return null;
    return {
      label: "Per Einmal-Link teilen",
      run: () =>
        window.stackHandover.shareToPass({
          from: "doku",
          label: item[rt.nameField] || rt.entityLabel,
          reveal: () => revealSecret(`/api/${rt.key}/${item.id}/reveal`, "share"),
        }),
    };
  }
  const state = listStateFor(rt.key);
  // Columns are the visible fields plus, for a taggable type, one synthetic "Tags" column. Sorting
  // is offered on everything except password columns (their displayed value is "••••••••" for
  // everyone, so sorting by it would be theatre).
  const columns = [
    ...visibleFields.map((f) => ({ field: f, label: f.short || f.label, sortable: !f.sensitive })),
    ...(rt.taggable ? [{ field: { name: "__tags" }, label: "Tags", sortable: true }] : []),
  ];
  // A chip only exists for a value that's actually on a row — a filter that can only ever return
  // nothing isn't worth the space. Ordered by frequency: the big groups are what you reach for.
  // The values one row contributes to a given chip group. A device has many tags but exactly one
  // Standort — and "no Standort" is itself a group worth filtering by (that's how you find the
  // devices still waiting to be assigned), unlike an empty Gerätetyp, which is just missing data.
  function chipValuesOf(cf, item) {
    if (cf.kind === "tags") return item.tags || [];
    if (cf.kind === "location") {
      const l = locationsCache.find((x) => String(x.id) === String(item[cf.field]));
      return [l ? l.name : "Ohne Standort"];
    }
    return [String(item[cf.field] || "").trim()].filter(Boolean);
  }
  function chipOptions(cf) {
    const counts = new Map();
    for (const item of items) {
      const values = chipValuesOf(cf, item);
      for (const v of values) {
        const key = v.toLowerCase();
        if (!counts.has(key)) counts.set(key, { label: v, n: 0 });
        counts.get(key).n++;
      }
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, label: v.label, n: v.n }))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "de"))
      .slice(0, 14);
  }
  const chipFilters = (rt.chipFilters || [])
    .map((cf) => ({ ...cf, options: chipOptions(cf) }))
    // A field/Standort group with a single value partitions nothing (every row has it) — hide it.
    // Tags are different: a tag applies to a subset by definition, so even one tag is a useful
    // filter, and hiding it would mean you can't filter by the first tag you ever create.
    .filter((cf) => (cf.kind === "tags" ? cf.options.length >= 1 : cf.options.length > 1));
  for (const cf of chipFilters) if (!state.chips[cf.key]) state.chips[cf.key] = new Set();

  function matchesFilters(item) {
    const q = state.query;
    if (q) {
      const haystack = `${rowSearchText(item, rt)} ${(item.tags || []).join(" ").toLowerCase()}`;
      if (!haystack.includes(q)) return false;
    }
    for (const cf of chipFilters) {
      const selected = state.chips[cf.key];
      if (!selected || selected.size === 0) continue;
      if (!chipValuesOf(cf, item).some((v) => selected.has(v.toLowerCase()))) return false;
    }
    return true;
  }

  function currentRows() {
    const filtered = items.filter(matchesFilters);
    if (!state.sortField) return filtered;
    const f = state.sortField === "__tags" ? { name: "__tags" } : rt.fields.find((x) => x.name === state.sortField);
    const dir = state.sortDir === "desc" ? -1 : 1;
    return [...filtered].sort((a, b) => {
      const av = recordSortValue(a, f);
      const bv = recordSortValue(b, f);
      // Unset values always sink to the bottom, whichever direction is active — a column of empty
      // cells at the top is never what you asked for when you clicked "sort".
      if (!av !== !bv) return av ? -1 : 1;
      if (!av && !bv) return 0;
      // numeric:true makes "PC-2" sort before "PC-10" and orders IP addresses octet-by-octet.
      return dir * String(av).localeCompare(String(bv), "de", { numeric: true, sensitivity: "base" });
    });
  }

  // Die Namensspalte ist der Zeilen-Link (Playbook „Listenzeilen"): ein Gerät hat mit der
  // Geräteakte eine eigene Seite (echter Link, Strg-Klick = neuer Tab), ein IT-Benutzer seine
  // Detailansicht, alles andere öffnet im Bearbeiten-Dialog. Ohne Schreibrecht gibt es dort nichts
  // zu öffnen — die Felder, die in der Tabelle fehlen, zeigt das Zeilenmenü.
  // Ohne Schreibrecht, Detailfelder und Einzelaktionen hätte das Zeilenmenü nichts zu zeigen — dann
  // auch kein „⋯", das ins Leere klickt.
  const rowMenuHasEntries =
    meState.canWrite || compactFields.length > 0 || rowActions.length > 0 || rt.key === "users" || canShareOnce;
  function recordNameHtml(item) {
    const label = escapeHtml(item[rt.nameField] || rt.entityLabel || "—");
    if (rt.key === "users") return `<button type="button" class="row-link rt-row-open">${label}</button>`;
    return meState.canWrite ? `<button type="button" class="row-link rt-row-edit">${label}</button>` : label;
  }
  function cellHtml(f, item) {
    if (f.name === "__tags") return `<td>${tagBadgesHtml(item.tags)}</td>`;
    if (f.sensitive) return `<td class="mono sensitive-cell">${sensitiveWrapHtml(f.name, !!item.has_secret, `/api/${rt.key}/${item.id}/reveal`)}</td>`;
    if (f.type === "date") return `<td class="nowrap">${expiryDateHtml(item[f.name])}</td>`;
    // Gespeichert wird der Schlüssel, in der Spalte steht die Beschriftung (Kategorie eines Zugangs).
    if (f.type === "select")
      return `<td>${escapeHtml((f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "")}</td>`;
    if (f.type === "device-select") return `<td>${linkedDeviceBadge(item[f.name])}</td>`;
    if (f.type === "general-device-select") return `<td>${linkedGeneralDeviceBadge(item[f.name], customerId)}</td>`;
    if (f.type === "location-select") return `<td>${locationBadge(item[f.name])}</td>`;
    if (f.name === rt.nameField) return `<td class="rt-name-cell">${recordNameHtml(item)}</td>`;
    if (f.type === "url")
      return `<td>${
        item[f.name] ? `<a href="${escapeHtml(item[f.name])}" target="_blank" rel="noopener noreferrer" class="device-know-link">Öffnen</a>` : ""
      }</td>`;
    if (f.link) return `<td class="cell-clamp">${externalLinkHtml(item[f.name])}</td>`;
    if (f.name === "geraetetyp")
      return `<td>${
        item[f.name] ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(item[f.name])})"></span>` : ""
      }${escapeHtml(item[f.name] || "")}</td>`;
    if (f.clamp) return `<td class="cell-clamp" title="${escapeHtml(item[f.name] || "")}">${escapeHtml(item[f.name] || "")}</td>`;
    return `<td>${escapeHtml(item[f.name] || "")}</td>`;
  }

  // Auf der Kundenseite (Übersicht-Runde 2026-09-22) wandern „Anlegen" und die Werkzeuge dieses
  // Datensatztyps in den Kopf der Seite: die Hauptaktion als Knopf, die Werkzeuge als eigene Gruppe
  // im Mehr-Menü. Dieselben ids wie vorher — die Verdrahtung weiter unten findet sie dort per
  // getElementById, ohne zu wissen, wo sie stehen. Auf der VLAN-Seite bleibt alles, wie es war.
  const itDokuHost = !!container.closest("#itdoku-content") && !!document.getElementById("itdoku-tab-menu");
  // Ein Wort je Aktion (Nachlauf W2): Knopf, Leerzustand und Dialogtitel sagen dasselbe „<Art> anlegen“.
  const addLabel = ITDOKU_ADD_LABELS[rt.key] || (rt.entityLabel ? `${rt.entityLabel} anlegen` : "Eintrag anlegen");
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3 rt-section-head">
      <span class="spacer"></span>
      <div class="cluster">
        ${
          !meState.canWrite
            ? ""
            : `${rt.taggable ? `<button class="btn btn-ghost" id="rt-bulk-tag-btn" style="display:none;">Tags vergeben</button>` : ""}
        <button class="btn btn-danger" id="rt-bulk-delete-btn" style="display:none;">Ausgewählte löschen</button>
        ${
          itDokuHost
            ? ""
            : `${rtToolsItems.length > 1 ? toolsMenuHtml(rtToolsItems) : `<button class="btn btn-ghost" id="${rtToolsItems[0].id}">${escapeHtml(rtToolsItems[0].label)}</button>`}
        <button class="btn btn-primary" id="rt-add-btn">${stackIcon("plus")} ${escapeHtml(addLabel)}</button>`
        }`
        }
      </div>
    </div>
    ${
      items.length === 0
        ? ""
        : `<div class="list-toolbar is-dense" id="rt-toolbar" role="search" data-filter-fold>
      <div class="list-toolbar-search">
        <label class="sr-only" for="rt-filter">${escapeHtml(rt.tabLabel)} durchsuchen</label>
        <input id="rt-filter" type="search" placeholder="${escapeHtml(rt.tabLabel)} durchsuchen …" value="${escapeHtml(state.query)}" autocomplete="off">
      </div>
      ${chipFilters.length ? `<div class="list-toolbar-filters">${chipFilters
        .map(
          (cf) => `
        <div class="chips" role="group" aria-label="Nach ${escapeHtml(cf.label)} filtern" data-chip-key="${escapeHtml(cf.key)}">
          <span class="chip-group-label">${escapeHtml(cf.label)}</span>
          ${cf.options
            .map(
              (o) => `<button type="button" class="chip" data-chip-key="${escapeHtml(cf.key)}" data-chip-value="${escapeHtml(o.key)}"
                       aria-pressed="${state.chips[cf.key].has(o.key) ? "true" : "false"}">${escapeHtml(
                         // `labels` übersetzt gespeicherte Schlüssel in die Beschriftung auf dem
                         // Bildschirm (Kategorie eines Zugangs); ohne die Karte bleibt der Wert stehen.
                         (cf.labels && cf.labels[o.key]) || o.label
                       )}<span class="chip-count">${o.n}</span></button>`
            )
            .join("")}
        </div>`
        )
        .join("")}</div>` : ""}
      <div class="list-toolbar-actions"><span class="rt-result-count muted" id="rt-result-count" aria-live="polite"></span></div>
    </div>`
    }
    ${
      items.length === 0
        ? `<div class="empty-state">
              <h2>Noch keine ${escapeHtml(rt.tabLabel)}</h2>
              ${
                meState.canWrite
                  ? `<p>Leg den ersten Eintrag über „${escapeHtml(addLabel)}“ an${rt.key === "users" ? " oder importiere ihn" : ""}.</p>`
                  : `<p>Hier ist noch nichts dokumentiert.</p>`
              }
            </div>`
        : `<div class="table-wrap is-framed"><table class="data-table is-dense sortable-table" id="rt-table">
      <thead><tr>
        ${meState.canWrite ? `<th class="select-cell"><input type="checkbox" id="rt-select-all" title="Alle auswählen" aria-label="Alle auswählen"></th>` : ""}
        ${columns
          .map((c) =>
            c.sortable
              ? `<th aria-sort="none" data-sort-field="${escapeHtml(c.field.name)}"><button type="button" class="th-sort">${escapeHtml(
                  c.label
                )}<span class="sort-arrow" aria-hidden="true"></span></button></th>`
              : `<th>${escapeHtml(c.label)}</th>`
          )
          .join("")}
        <th></th>
      </tr></thead>
      <tbody></tbody>
    </table></div>`
    }
  `;
  if (itDokuHost && meState.canWrite) {
    setItDokuTabActions({
      token: tabToken ?? undefined,
      primary: { id: "rt-add-btn", label: addLabel },
      groupLabel: rt.tabLabel,
      items: rtToolsItems,
    });
  }

  const table = document.getElementById("rt-table");
  const tbody = table ? table.querySelector("tbody") : null;
  const resultCountEl = document.getElementById("rt-result-count");

  // One redraw path for sort, chips and the search box alike — the previous row-hiding approach
  // (toggling tr.hidden on a fixed row order) can't express sorting, and keeping two mechanisms
  // would mean a sorted list silently un-sorting itself the moment someone typed in the box.
  function drawRows() {
    if (!tbody) return;
    const rows = currentRows();
    tbody.innerHTML = rows
      .map(
        (item) => `
        <tr data-id="${item.id}" data-row-menu="doku-record-${rt.key}">
          ${meState.canWrite ? `<td class="select-cell"><input type="checkbox" class="rt-select"></td>` : ""}
          ${columns.map((c) => cellHtml(c.field, item)).join("")}
          <td class="row-menu-cell">${
            window.stackRowMenu && rowMenuHasEntries
              ? window.stackRowMenu.buttonHtml(`Aktionen für ${item[rt.nameField] || rt.entityLabel}`)
              : ""
          }</td>
        </tr>`
      )
      .join("");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${columns.length + (meState.canWrite ? 2 : 1)}" class="muted rt-table-empty">
        Keine Einträge passen zu Suche und Filtern.</td></tr>`;
    }
    if (resultCountEl) {
      const filtersActive = state.query || chipFilters.some((cf) => state.chips[cf.key].size > 0);
      resultCountEl.textContent = filtersActive ? `${rows.length} von ${items.length}` : `${items.length} ${items.length === 1 ? "Eintrag" : "Einträge"}`;
    }
    table.querySelectorAll("th[data-sort-field]").forEach((th) => {
      const active = th.dataset.sortField === state.sortField;
      th.setAttribute("aria-sort", active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none");
      th.querySelector(".sort-arrow").textContent = active ? (state.sortDir === "asc" ? "↑" : "↓") : "";
    });
    const selectAll = document.getElementById("rt-select-all");
    if (selectAll) selectAll.checked = false;
    wireRows();
    updateBulkButtons();
  }

  const filterInput = document.getElementById("rt-filter");
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      state.query = filterInput.value.trim().toLowerCase();
      drawRows();
    });
  }
  container.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const set = state.chips[chip.dataset.chipKey];
      const value = chip.dataset.chipValue;
      if (set.has(value)) set.delete(value);
      else set.add(value);
      chip.setAttribute("aria-pressed", set.has(value) ? "true" : "false");
      drawRows();
    });
  });
  if (table) {
    table.querySelectorAll("th[data-sort-field] .th-sort").forEach((btn) => {
      btn.addEventListener("click", () => {
        const field = btn.closest("th").dataset.sortField;
        if (state.sortField === field) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        else {
          state.sortField = field;
          state.sortDir = "asc";
        }
        drawRows();
      });
    });
  }

  const autoLinkBtn = document.getElementById("rt-auto-link-btn");
  if (autoLinkBtn) {
    // Re-entrancy flag, not a disabled/loading-text state — this now lives inside the Werkzeuge
    // dropdown, which closes the instant it's clicked (see wireToolsMenu), so there's no visible
    // button left to update; the closing notice (stackDialog.notice) is the actual feedback.
    let autoLinkRunning = false;
    autoLinkBtn.addEventListener("click", async () => {
      if (autoLinkRunning) return;
      autoLinkRunning = true;
      try {
        const { linked, checked } = await api(`/api/customers/${customerId}/users/auto-link-devices`, { method: "POST" });
        stackDialog.notice(linked > 0 ? `${linked} von ${checked} unverknüpften Benutzern automatisch verknüpft.` : "Keine passenden Geräte gefunden.");
        if (linked > 0) renderRecordListSection(container, customerId, rt);
      } finally {
        autoLinkRunning = false;
      }
    });
  }

  // Seit der Abschluss-Fixrunde 2 eine eigene Funktion (auch Kunde › Geräte und Geräteseite).
  function openRecordDialog(item) {
    openRecordEditDialog(rt, customerId, item, () => renderRecordListSection(container, customerId, rt));
  }

  const addBtn = document.getElementById("rt-add-btn");
  if (addBtn) addBtn.addEventListener("click", () => openRecordDialog(null));

  const excelImportBtn = document.getElementById("rt-excel-import-btn");
  if (excelImportBtn) excelImportBtn.addEventListener("click", () => renderExcelImportStep1(container, customerId, rt));
  document.getElementById("rt-workbook-import-btn")?.addEventListener("click", () => renderWorkbookImportStep1(container, customerId, rt));

  wireToolsMenu();

  const bulkDeleteBtn = document.getElementById("rt-bulk-delete-btn");
  const bulkTagBtn = document.getElementById("rt-bulk-tag-btn");
  function selectedIds() {
    if (!table) return [];
    return [...table.querySelectorAll(".rt-select:checked")].map((cb) => cb.closest("tr").dataset.id);
  }
  function updateBulkButtons() {
    const checked = selectedIds().length;
    if (bulkDeleteBtn) {
      bulkDeleteBtn.style.display = checked > 0 ? "" : "none";
      bulkDeleteBtn.textContent = `Ausgewählte löschen (${checked})`;
    }
    if (bulkTagBtn) {
      bulkTagBtn.style.display = checked > 0 ? "" : "none";
      bulkTagBtn.textContent = `Tags vergeben (${checked})`;
    }
  }
  const selectAllBox = document.getElementById("rt-select-all");
  if (selectAllBox && table) {
    selectAllBox.addEventListener("change", () => {
      // "Alle" means every row currently on screen, i.e. after filtering — selecting hidden rows
      // you can't see and then bulk-deleting them would be the worst possible surprise.
      table.querySelectorAll(".rt-select").forEach((cb) => (cb.checked = selectAllBox.checked));
      updateBulkButtons();
    });
  }
  if (bulkDeleteBtn) {
    bulkDeleteBtn.addEventListener("click", async () => {
      const ids = selectedIds();
      if (ids.length === 0) return;
      // Seit Runde 3 ist Löschen nicht mehr endgültig: die Zeile landet samt Tags, Verknüpfungen
      // und Anhängen 30 Tage lang im Papierkorb (Spec §4.2). Die Rückfrage sagt das jetzt auch.
      bulkDeleteBtn.disabled = true;
      try {
        if (!(await trashRecordsBulk(rt, ids, items))) return;
        renderRecordListSection(container, customerId, rt);
      } finally {
        bulkDeleteBtn.disabled = false;
      }
    });
  }
  if (bulkTagBtn) {
    bulkTagBtn.addEventListener("click", () => {
      const ids = selectedIds();
      if (ids.length === 0) return;
      openBulkTagDialog(customerId, rt, ids, () => renderRecordListSection(container, customerId, rt));
    });
  }

  // Re-attached after every redraw (sort, filter, search) — the rows themselves are rebuilt each
  // time, so listeners bound to the old <tr>s would be gone with them.
  function wireRows() {
    if (!table) return;
    wireSensitiveDisplays(table);
    const itemOf = (el) => items.find((i) => String(i.id) === el.closest("tr").dataset.id);
    table.querySelectorAll(".rt-row-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = itemOf(btn);
        if (item) openRecordDialog(item);
      });
    });
    table.querySelectorAll(".rt-row-open").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = itemOf(btn);
        if (item) openUserDetail(item, customerId, () => openRecordDialog(item));
      });
    });
    table.querySelectorAll(".rt-select").forEach((cb) => cb.addEventListener("change", updateBulkButtons));
  }

  // Zeilenmenü (shared/row-menu.js), gleich für Rechtsklick und „⋯": Bearbeiten, die seltenen
  // Einzelaktionen (rowActions), zuletzt der Papierkorb, darunter die Felder, die in der Tabelle keinen
  // Platz haben. Je Datentyp eine eigene Art, damit das Menü die Daten dieser Liste sieht;
  // beim nächsten Zeichnen wird sie mit den neuen Daten ersetzt.
  async function trashRecord(item) {
    const label = item[rt.nameField] || rt.entityLabel;
    if (!(await stackDialog.confirm(`„${label}“ in den Papierkorb legen? Der Eintrag lässt sich 30 Tage lang wiederherstellen.`))) return;
    await api(`/api/${rt.key}/${item.id}`, { method: "DELETE" });
    showTrashToast();
    renderRecordListSection(container, customerId, rt);
  }
  if (window.stackRowMenu) {
    window.stackRowMenu.define(`doku-record-${rt.key}`, (row) => {
      const item = items.find((i) => String(i.id) === row.dataset.id);
      if (!item) return [];
      const details = compactFields
        .map(
          (f) => `<div class="rmm-field">
            <div class="rmm-label">${escapeHtml(f.label)}</div>
            <div class="rmm-value">${compactFieldValueHtml(f, item, customerId, rt.key)}</div>
          </div>`
        )
        .join("");
      // Wo die Zeile nicht selbst den Dialog öffnet (Gerät → Geräteakte, Benutzer → Detail),
      // steht Bearbeiten als eigener Eintrag.
      const editSeparately = rt.key === "users";
      return {
        details,
        afterRender: (menu) => wireSensitiveDisplays(menu),
        items: [
          meState.canWrite && editSeparately && { label: "Bearbeiten", run: () => openRecordDialog(item) },
          ...rowActions.map((a) => ({ label: a.label, run: () => a.run(item) })),
          shareEntry(item),
          can("doku.delete") && { label: "In den Papierkorb", danger: true, run: () => trashRecord(item) },
        ],
      };
    });
  }

  drawRows();

  // Deep-Link `?open=<id>`: der Datensatz steht in der eben geladenen Liste, also braucht es keine
  // zweite Abfrage. Ist die id fremd oder gelöscht, passiert schlicht nichts — ein Fehlerdialog
  // wäre hier nur im Weg, die Liste dahinter ist ja trotzdem die richtige.
  if (openId) {
    const wanted = items.find((it) => String(it.id) === String(openId));
    if (!wanted) return;
    if (meState.canWrite) return openRecordDialog(wanted);
    // Ohne Schreibrecht kein Bearbeiten-Dialog, dessen „Speichern“ der Server ablehnt: der Benutzer zeigt seine Detailansicht, sonst
    // steht die Zeile in der Mitte und ihr Menü (mit den übrigen Feldern) hat den Fokus.
    if (rt.key === "users") return openUserDetail(wanted, customerId);
    const row = table && [...table.querySelectorAll("tr[data-id]")].find((tr) => tr.dataset.id === String(wanted.id));
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    const target = row.querySelector(".row-menu-btn") || row;
    if (target === row) row.tabIndex = -1;
    target.focus({ preventScroll: true, focusVisible: true });
  }
}

// --- Benutzer-Detailansicht: alle Felder auf einen Blick, inkl. eingebettetem verknüpften Gerät ---
// The user asked for this explicitly: clicking a Benutzer should show everything about them at
// once, including the linked device's own info — not just a small "→ Gerätename" badge they'd
// have to separately click through to the Geräte-Tab and search for.
const USER_DETAIL_DEVICE_FIELDS = [
  { name: "name", label: "Name" },
  { name: "ip_adresse", label: "IP-Adresse" },
  { name: "geraetetyp", label: "Gerätetyp" },
  { name: "standort", label: "Standort" },
  { name: "username", label: "Benutzername" },
  { name: "passwort", label: "Passwort", sensitive: true },
  { name: "os", label: "Betriebssystem" },
  { name: "bemerkungen", label: "Bemerkungen" },
];

async function openUserDetail(item, customerId, onEdit) {
  openDialog(loadingTextHtml());
  let device = null;
  if (item.linked_general_device_id) {
    try {
      const { items: devices } = await api(`/api/customers/${customerId}/general-devices`);
      device = devices.find((d) => String(d.id) === String(item.linked_general_device_id)) || null;
    } catch {
      device = null;
    }
  }
  openDialog(`
    <h2>${escapeHtml(item.benutzer || "Benutzer")}</h2>
    <div class="field-grid">
      <div class="field"><label>E-Mail</label><div>${escapeHtml(item.email || "—")}</div></div>
      <div class="field"><label>Passwort</label><div class="mono sensitive-cell">${sensitiveWrapHtml("passwort", !!item.has_secret, `/api/users/${item.id}/reveal`)}</div></div>
      <div class="field" style="grid-column:1/-1;"><label>Sonstiges</label><div>${escapeHtml(item.sonstiges || "—")}</div></div>
    </div>
    ${
      !item.linked_general_device_id
        ? `<p class="mt-4 muted">Kein Server/Gerät verknüpft.</p>`
        : !device
        ? `<p class="mt-4 muted">Verknüpftes Gerät wurde gelöscht.</p>`
        : `<h3>Verknüpftes Gerät: ${escapeHtml(device.name)}</h3>
           <div class="field-grid">
             ${USER_DETAIL_DEVICE_FIELDS.map(
               (f) => `
               <div class="field"><label>${escapeHtml(f.label)}</label><div class="${f.sensitive ? "mono sensitive-cell" : ""}">${
                 f.sensitive ? sensitiveWrapHtml(`device_${f.name}`, !!device.has_secret, `/api/general-devices/${device.id}/reveal`) : escapeHtml(device[f.name] || "—")
               }</div></div>`
             ).join("")}
           </div>`
    }
    <div class="mt-5 actions">
      <button type="button" class="btn btn-ghost" id="ud-close">Schließen</button>
      ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="ud-edit">Bearbeiten</button>` : ""}
    </div>
  `);
  wireSensitiveDisplays(dialogContent);
  document.getElementById("ud-close").addEventListener("click", closeDialog);
  document.getElementById("ud-edit")?.addEventListener("click", () => {
    closeDialog();
    onEdit();
  });
}

