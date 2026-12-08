// Bereitschaftspläne und Eskalationsstufen (#/rmm/benachrichtigungen, RMM-Abgleich Nr. 24).
//
// Geladen nach rmm-notify-ui.js; nutzt rmmDialog/rmmStatusBadge (rmm-tools-ui.js) und api/escapeHtml/
// can (app.js). Der Server rechnet (lib/oncall.js) — hier wird nur angezeigt und eingegeben.
"use strict";

const ONCALL_WEEKDAYS = [[1, "Mo"], [2, "Di"], [3, "Mi"], [4, "Do"], [5, "Fr"], [6, "Sa"], [7, "So"]];
const ONCALL_STAGE_CHANNELS = { email: "E-Mail", sms: "SMS" };
const ONCALL_MAX_STAGES = 5;
const ONCALL_DT = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const ONCALL_TIME = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

function oncallWhen(iso) {
  return ONCALL_DT.format(new Date(iso));
}

// Zeitraum lesbar: gleicher Tag → „Mo., 07.12., 08:00–17:00“, sonst beide Zeitpunkte.
function oncallSpan(from, to) {
  const a = new Date(from), b = new Date(to);
  const sameDay = ONCALL_DT.format(a).slice(0, 11) === ONCALL_DT.format(new Date(b.getTime() - 60000)).slice(0, 11);
  return sameDay ? `${ONCALL_DT.format(a)}–${ONCALL_TIME.format(b)}` : `${ONCALL_DT.format(a)} – ${ONCALL_DT.format(b)}`;
}

// Kundenkreis (A3): Bereitschaft gilt für alle Kunden, ein beschränktes Konto gehört nicht in einen Plan. Ein Eintrag,
// der erst später beschränkt wurde, bleibt sichtbar, wird aber nicht alarmiert — mit Zeichen und Wort markiert.
const ONCALL_RESTRICTED_WORD = "beschränkt, wird nicht alarmiert";
function oncallRestrictedTag() {
  return `<span class="text-xs">! ${ONCALL_RESTRICTED_WORD}</span>`;
}

// Besetzung als Text mit Zeichen (nie nur Farbe).
function oncallDutyHtml(d) {
  if (!d || d.nobody) return rmmStatusBadge("warn", "niemand im Dienst");
  const flagged = new Set(d.restricted_names || []);
  const who = d.names.map((n) => (flagged.has(n) ? `${escapeHtml(n)} ${oncallRestrictedTag()}` : escapeHtml(n))).join(", ");
  return d.fallback ? `${who} <span class="text-xs muted">(Rückfall-Empfänger)</span>` : who;
}

function oncallWarningsHtml(p) {
  const out = [];
  for (const w of p.warnings || []) {
    if (w.kind === "gap") out.push(`${rmmStatusBadge("warn", "Lücke ohne Rückfall")} <span class="text-xs muted">ab ${escapeHtml(oncallWhen(w.from))}${w.count > 1 ? `, ${w.count} Lücken in 7 Tagen` : ""}</span>`);
    if (w.kind === "restricted") out.push(`${rmmStatusBadge("warn", "beschränktes Konto im Plan")} <span class="text-xs muted">${escapeHtml(w.names.join(", "))}: ${ONCALL_RESTRICTED_WORD} — Eintrag ersetzen</span>`);
    if (w.kind === "uncertain") out.push(`${rmmStatusBadge("info", "? Zuordnung unsicher")} <span class="text-xs muted">${escapeHtml(w.names.join(", "))}: nur der Anzeigename gleicht einem beschränkten Konto — wird nicht übersprungen, Kennung (Anmeldename oder Mail) eintragen</span>`);
    if (w.kind === "unstaffed") out.push(`${rmmStatusBadge("danger", "zuletzt niemand erreicht")} <span class="text-xs muted">${escapeHtml(oncallWhen(w.at))}${w.detail ? ` · ${escapeHtml(w.detail)}` : ""}</span>`);
  }
  return out.length ? out.map((x) => `<div>${x}</div>`).join("") : rmmStatusBadge("ok", "lückenlos");
}

// Kurzform der Stufen einer Regel für die Regelliste.
function oncallStageSummary(stages) {
  if (!stages || !stages.length) return "";
  return `Eskalation: ${stages.map((s) => `${s.stage_no}. ${s.stage_no === 1 ? "sofort" : `+${s.delay_minutes} min`} → ${
    s.target === "oncall" ? `Dienst „${s.plan_name || "?"}“` : s.recipients} (${ONCALL_STAGE_CHANNELS[s.channel] || s.channel})`).join(" · ")}`;
}

// --- Abschnitt auf der Benachrichtigungsseite -------------------------------------------------

function oncallSectionHtml(plans, mayEdit) {
  return `
    <section class="mt-4 card stack" id="oncall-plans">
      <div class="card-head">
        <h2>Bereitschaftspläne</h2>
        ${mayEdit ? `<button type="button" class="btn btn-secondary" data-oncall-new>Plan anlegen</button>` : ""}
      </div>
      <p class="m-0 muted">Wer wann Dienst hat. Eine Eskalationsstufe einer Regel kann an „wer gerade Dienst hat“ gehen; hat niemand Dienst, bekommt es der Rückfall-Empfänger des Plans.</p>
      ${plans.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Bereitschaftspläne</caption>
        <thead><tr><th scope="col">Plan</th><th scope="col">Jetzt im Dienst</th><th scope="col">Rückfall</th><th scope="col">Verwendet in</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${plans.map((p) => `<tr>
          <th scope="row" data-label="Plan">${escapeHtml(p.name)}<div class="text-xs fw-normal muted">${p.shifts.length} Schicht(en)${p.overrides.length ? `, ${p.overrides.length} Ausnahme(n)` : ""}</div></th>
          <td data-label="Jetzt im Dienst">${oncallDutyHtml(p.on_duty_now)}</td>
          <td data-label="Rückfall">${p.has_fallback ? escapeHtml(p.fallback_name || p.fallback_email || p.fallback_phone || "hinterlegt") : '<span class="muted">keiner</span>'}</td>
          <td data-label="Verwendet in">${p.used_by.length ? escapeHtml(p.used_by.map((r) => r.name).join(", ")) : '<span class="muted">–</span>'}</td>
          <td data-label="Status">${oncallWarningsHtml(p)}</td>
          <td data-label="Aktionen"><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm" data-oncall-preview="${p.id}">Vorschau</button>
            ${mayEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-oncall-edit="${p.id}">Bearbeiten</button>
            <button type="button" class="btn btn-ghost btn-sm" data-oncall-del="${p.id}">Löschen</button>` : ""}</div></td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch kein Plan. Ohne Plan gehen Stufen nur an feste Empfänger.</p>`}
    </section>`;
}

function wireOncallSection(view, plans, reload) {
  const find = (id) => plans.find((p) => p.id === Number(id));
  view.querySelectorAll("[data-oncall-new]").forEach((b) => b.addEventListener("click", async () => { if (await editOncallPlan(null)) reload(); }));
  view.querySelectorAll("[data-oncall-edit]").forEach((b) => b.addEventListener("click", async () => { if (await editOncallPlan(find(b.dataset.oncallEdit))) reload(); }));
  view.querySelectorAll("[data-oncall-preview]").forEach((b) => b.addEventListener("click", () => showOncallPreview(find(b.dataset.oncallPreview))));
  view.querySelectorAll("[data-oncall-del]").forEach((b) => b.addEventListener("click", async () => {
    const p = find(b.dataset.oncallDel);
    if (!await stackDialog.confirm(`Bereitschaftsplan „${p.name}“ löschen?`, { title: "Plan löschen", confirmLabel: "Löschen" })) return;
    try { await api(`/api/rmm/oncall-plans/${p.id}`, { method: "DELETE" }); } catch (err) { stackDialog.error(err.message); return; }
    reload();
  }));
}

async function showOncallPreview(plan) {
  let data;
  try { data = await api(`/api/rmm/oncall-plans/${plan.id}/preview`); } catch (err) { stackDialog.error(err.message); return; }
  await rmmDialog(`
    <h2>Vorschau: ${escapeHtml(plan.name)}</h2>
    <form id="oncall-preview" class="stack" data-form-layout="off">
      <p class="m-0"><strong>Jetzt im Dienst:</strong> ${oncallDutyHtml(data.on_duty_now)}</p>
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Besetzung der nächsten 7 Tage</caption>
        <thead><tr><th scope="col">Zeitraum</th><th scope="col">Im Dienst</th></tr></thead>
        <tbody>${data.segments.map((s) => `<tr>
          <td data-label="Zeitraum">${escapeHtml(oncallSpan(s.from, s.to))}</td>
          <td data-label="Im Dienst">${oncallDutyHtml(s)}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint m-0">Zeiten in Ortszeit Berlin; Sommer- und Winterzeit sind eingerechnet.</p>
      <div class="cluster"><button type="button" class="btn btn-ghost" data-cancel>Schließen</button></div>
    </form>`, "oncall-preview", () => true, null, { wide: true });
}

// --- Plan-Dialog ------------------------------------------------------------------------------

// Hinweis unter dem Namen einer Zeile (data-restricted-hint); leer, solange der Eintrag in Ordnung ist.
function oncallRowHint(account, uncertain = false) {
  if (!account && uncertain) return `<div class="text-xs muted" data-restricted-hint data-uncertain role="status">? Zuordnung unsicher: nur der Anzeigename gleicht einem beschränkten Konto — wird nicht übersprungen. Kennung (Anmeldename oder Mail) eintragen.</div>`;
  const text = typeof account === "string" ? `! beschränktes Konto „${account}“ — gehört nicht in einen Plan (Bereitschaft gilt für alle Kunden)`
    : account ? `! ${ONCALL_RESTRICTED_WORD} — Eintrag ersetzen` : "";
  return `<div class="text-xs field-error" data-restricted-hint role="status"${text ? "" : " hidden"}>${escapeHtml(text)}</div>`;
}

// Konten, die nicht in einen Plan gehören (nur Unbeschränkte dürfen die Liste abrufen, der Server lehnt sie beim
// Speichern ohnehin ab). Ohne Antwort: kein Hinweis beim Tippen, nur die Ablehnung des Servers.
async function oncallRestrictedAccounts() {
  try { return await api("/api/rmm/oncall-plans/restricted-accounts"); } catch { return { check: "unavailable", accounts: [] }; }
}

// Zeilen gegen die Liste prüfen: nur Anmeldename oder exakt gleiche Mail eines beschränkten Kontos gilt (wie der
// Server); der bloße Anzeigename ist nur ein Hinweis „Zuordnung unsicher“. Der Server entscheidet beim Speichern.
function wireOncallRestricted(form, data) {
  const tokensOf = (row) => ["name", "email"].map((f) => (row.querySelector(`[data-f="${f}"]`) || {}).value || "").map((v) => v.trim().toLowerCase()).filter(Boolean);
  const hit = (row) => {
    const tokens = tokensOf(row);
    return (data.accounts || []).find((a) => [a.username, a.email].some((x) => x && tokens.includes(String(x).trim().toLowerCase())));
  };
  const weak = (row) => {
    const tokens = tokensOf(row);
    return (data.accounts || []).find((a) => a.name && tokens.includes(String(a.name).trim().toLowerCase()));
  };
  const sync = () => form.querySelectorAll("[data-shift],[data-override]").forEach((row) => {
    const el = row.querySelector("[data-restricted-hint]");
    if (!el) return;
    const a = hit(row);
    const w = a ? null : weak(row);
    if (a) { el.textContent = `! beschränktes Konto „${a.username}“ — gehört nicht in einen Plan (Bereitschaft gilt für alle Kunden)`; el.classList.add("field-error"); el.hidden = false; }
    else if (w) { el.textContent = "? Zuordnung unsicher: nur der Anzeigename gleicht einem beschränkten Konto — wird nicht übersprungen. Kennung (Anmeldename oder Mail) eintragen."; el.classList.remove("field-error"); el.hidden = false; }
    else if (!el.dataset.fromServer) el.hidden = true;
  });
  form.querySelectorAll("[data-restricted-hint]:not([hidden])").forEach((el) => { el.dataset.fromServer = "1"; });
  form.addEventListener("input", sync);
  form.addEventListener("click", () => setTimeout(sync, 0));
  sync();
}

function oncallShiftRow(s = {}) {
  const days = s.weekdays || [1, 2, 3, 4, 5];
  return `<tr data-shift>
    <td data-label="Person"><input aria-label="Person" data-f="name" maxlength="120" value="${escapeHtml(s.name || "")}" placeholder="Name">${oncallRowHint(s.restricted, s.uncertain)}</td>
    <td data-label="E-Mail"><input aria-label="E-Mail" type="email" data-f="email" maxlength="254" value="${escapeHtml(s.email || "")}"></td>
    <td data-label="Rufnummer"><input aria-label="Rufnummer" data-f="phone" maxlength="30" value="${escapeHtml(s.phone || "")}" placeholder="+49…"></td>
    <td data-label="Tage"><div class="cluster" role="group" aria-label="Wochentage">${ONCALL_WEEKDAYS.map(([d, l]) =>
      `<label class="check"><input type="checkbox" data-wd="${d}" ${days.includes(d) ? "checked" : ""}> ${l}</label>`).join("")}</div></td>
    <td data-label="Von"><input aria-label="Von" type="time" data-f="start" value="${escapeHtml(s.start || "08:00")}"></td>
    <td data-label="Bis"><input aria-label="Bis" type="time" data-f="end" value="${escapeHtml(s.end || "17:00")}"></td>
    <td><button type="button" class="btn btn-ghost btn-sm" data-row-del>Entfernen</button></td>
  </tr>`;
}

function oncallOverrideRow(o = {}) {
  return `<tr data-override>
    <td data-label="Vertretung"><input aria-label="Vertretung" data-f="name" maxlength="120" value="${escapeHtml(o.name || "")}" placeholder="Name">${oncallRowHint(o.restricted, o.uncertain)}</td>
    <td data-label="E-Mail"><input aria-label="E-Mail der Vertretung" type="email" data-f="email" maxlength="254" value="${escapeHtml(o.email || "")}"></td>
    <td data-label="Rufnummer"><input aria-label="Rufnummer der Vertretung" data-f="phone" maxlength="30" value="${escapeHtml(o.phone || "")}" placeholder="+49…"></td>
    <td data-label="Vertritt"><input aria-label="Vertritt (leer = alle)" data-f="replacesName" maxlength="120" value="${escapeHtml(o.replaces_name || "")}" placeholder="alle"></td>
    <td data-label="Von"><input aria-label="Von" type="datetime-local" data-f="from" value="${escapeHtml(o.from || "")}"></td>
    <td data-label="Bis"><input aria-label="Bis" type="datetime-local" data-f="to" value="${escapeHtml(o.to || "")}"></td>
    <td><button type="button" class="btn btn-ghost btn-sm" data-row-del>Entfernen</button></td>
  </tr>`;
}

async function editOncallPlan(plan) {
  const restrictedData = await oncallRestrictedAccounts();
  const p = plan || { name: "", shifts: [{ weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "17:00" }], overrides: [] };
  return rmmDialog(`
    <h2>${plan ? "Bereitschaftsplan bearbeiten" : "Bereitschaftsplan anlegen"}</h2>
    <form id="oncall-form" class="stack" data-form-layout="off">
      <fieldset class="field-group form-grid">
        <legend>Plan und Rückfall-Empfänger</legend>
        <div class="field"><label for="oc-name">Name</label><input id="oc-name" required maxlength="120" value="${escapeHtml(p.name || "")}" placeholder="z. B. Bereitschaft Technik"></div>
        <div class="field"><label for="oc-fb-name">Rückfall: Name</label><input id="oc-fb-name" maxlength="120" value="${escapeHtml(p.fallback_name || "")}" placeholder="z. B. Zentrale"></div>
        <div class="field"><label for="oc-fb-email">Rückfall: E-Mail</label><input id="oc-fb-email" type="email" maxlength="254" value="${escapeHtml(p.fallback_email || "")}"></div>
        <div class="field"><label for="oc-fb-phone">Rückfall: Rufnummer</label><input id="oc-fb-phone" maxlength="30" value="${escapeHtml(p.fallback_phone || "")}" placeholder="+491701234567"></div>
        ${restrictedData.check === "unavailable" ? `<p class="hint m-0">! Der Kundenkreis der Personen ist gerade nicht prüfbar (Einstellungen nicht erreichbar): neue Personen werden erst gespeichert, wenn die Prüfung wieder möglich ist.</p>` : ""}
        <p class="hint m-0">Bereitschaft gilt für alle Kunden: Konten mit beschränktem Kundenkreis gehören nicht in einen Plan und werden beim Speichern abgelehnt.</p>
        <p class="hint m-0">Der Rückfall-Empfänger bekommt die Stufe, wenn zu dem Zeitpunkt niemand Dienst hat. Ohne ihn bleibt die Stufe unzugestellt und der Plan zeigt eine Warnung.</p>
      </fieldset>
      <fieldset class="field-group">
        <legend>Schichten</legend>
        <p class="hint m-0">Uhrzeiten in Ortszeit Berlin. Endet eine Schicht vor ihrem Beginn (22:00–06:00), läuft sie über Mitternacht bis zum Folgetag; gleiche Zeiten heißen 24 Stunden. Überschneidungen sind erlaubt — dann haben beide Dienst.</p>
        <div class="table-scroll"><table class="data-table is-compact is-cards">
          <caption class="sr-only">Schichten</caption>
          <thead><tr><th scope="col">Person</th><th scope="col">E-Mail</th><th scope="col">Rufnummer</th><th scope="col">Tage</th><th scope="col">Von</th><th scope="col">Bis</th><th scope="col"><span class="sr-only">Entfernen</span></th></tr></thead>
          <tbody data-shift-rows>${p.shifts.map(oncallShiftRow).join("")}</tbody></table></div>
        <div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-shift-add>Schicht hinzufügen</button></div>
      </fieldset>
      <fieldset class="field-group">
        <legend>Ausnahmen (Vertretung)</legend>
        <p class="hint m-0">„Vertritt“ mit Namen: die Vertretung übernimmt genau die Schichten dieser Person im Zeitraum. Leer: im Zeitraum hat nur die Vertretung Dienst, rund um die Uhr.</p>
        <div class="table-scroll"><table class="data-table is-compact is-cards">
          <caption class="sr-only">Ausnahmen</caption>
          <thead><tr><th scope="col">Vertretung</th><th scope="col">E-Mail</th><th scope="col">Rufnummer</th><th scope="col">Vertritt</th><th scope="col">Von</th><th scope="col">Bis</th><th scope="col"><span class="sr-only">Entfernen</span></th></tr></thead>
          <tbody data-override-rows>${p.overrides.map(oncallOverrideRow).join("")}</tbody></table></div>
        <div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-override-add>Ausnahme hinzufügen</button></div>
      </fieldset>
      <p class="form-error field-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "oncall-form", async (form) => {
    const val = (row, f) => row.querySelector(`[data-f="${f}"]`).value;
    const body = {
      name: form.querySelector("#oc-name").value,
      fallbackName: form.querySelector("#oc-fb-name").value,
      fallbackEmail: form.querySelector("#oc-fb-email").value,
      fallbackPhone: form.querySelector("#oc-fb-phone").value,
      shifts: [...form.querySelectorAll("[data-shift]")].map((row) => ({
        name: val(row, "name"), email: val(row, "email"), phone: val(row, "phone"), start: val(row, "start"), end: val(row, "end"),
        weekdays: [...row.querySelectorAll("[data-wd]")].filter((c) => c.checked).map((c) => Number(c.dataset.wd)),
      })),
      overrides: [...form.querySelectorAll("[data-override]")].map((row) => ({
        name: val(row, "name"), email: val(row, "email"), phone: val(row, "phone"), replacesName: val(row, "replacesName"), from: val(row, "from"), to: val(row, "to"),
      })),
    };
    try {
      await api(plan ? `/api/rmm/oncall-plans/${plan.id}` : "/api/rmm/oncall-plans", { method: plan ? "PUT" : "POST", body: JSON.stringify(body) });
      return true;
    } catch (err) {
      const el = form.querySelector(".form-error");
      el.textContent = err.message;
      el.hidden = false;
      return undefined;
    }
  }, (form) => {
    wireOncallRestricted(form, restrictedData);
    form.querySelector("[data-shift-add]").addEventListener("click", () => form.querySelector("[data-shift-rows]").insertAdjacentHTML("beforeend", oncallShiftRow()));
    form.querySelector("[data-override-add]").addEventListener("click", () => form.querySelector("[data-override-rows]").insertAdjacentHTML("beforeend", oncallOverrideRow()));
    form.addEventListener("click", (e) => {
      const del = e.target.closest("[data-row-del]");
      if (del) del.closest("tr").remove();
    });
  }, { wide: true });
}

// --- Stufen im Regel-Dialog (rmm-notify-ui.js editNotifyRule) ---------------------------------

function oncallStageRow(s, i, plans) {
  const no = i + 1;
  const target = s.target || (plans.length ? "oncall" : "fixed");
  return `<tr data-stage>
    <th scope="row" data-label="Stufe">${no}.</th>
    <td data-label="Wann">${no === 1 ? `<span data-stage-first>sofort</span>` : ""}<span data-stage-delay><input aria-label="Minuten nach der vorherigen Stufe" type="number" min="1" max="1440" step="1" data-f="delay" value="${escapeHtml(String(s.delay_minutes || 15))}"> min ohne Bestätigung</span></td>
    <td data-label="An"><select aria-label="Empfänger-Art" data-f="target">
      <option value="oncall" ${target === "oncall" ? "selected" : ""}>wer gerade Dienst hat</option>
      <option value="fixed" ${target === "fixed" ? "selected" : ""}>feste Empfänger</option></select></td>
    <td data-label="Empfänger">
      <select aria-label="Bereitschaftsplan" data-f="plan"><option value="">– Plan wählen –</option>${plans.map((p) => `<option value="${p.id}" ${Number(s.plan_id) === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}</select>
      <input aria-label="Feste Empfänger" data-f="recipients" maxlength="1000" value="${escapeHtml(s.recipients || "")}" placeholder="Adressen, Gruppen oder +49…"></td>
    <td data-label="Kanal"><select aria-label="Kanal" data-f="channel">${Object.entries(ONCALL_STAGE_CHANNELS).map(([k, l]) => `<option value="${k}" ${s.channel === k ? "selected" : ""}>${l}</option>`).join("")}</select></td>
    <td><button type="button" class="btn btn-ghost btn-sm" data-stage-del>Entfernen</button></td>
  </tr>`;
}

function oncallStagesHtml(stages, plans) {
  return `<fieldset class="field-group" data-stages>
    <legend>Eskalationsstufen (optional)</legend>
    <p class="hint m-0">Zusätzlich zur Zustellung oben: Stufe 1 geht sofort raus, jede weitere nach der eingestellten Wartezeit, solange niemand den Alarm bestätigt hat. Bestätigen oder Auflösen beendet die Kette. Wartungsfenster, Notaus und ein gestörter Agent-Eingang halten sie an. Die Ruhezeit gilt für die Stufen nicht — wer erreichbar ist, sagt der Bereitschaftsplan. SMS zählen zum Tagesdeckel der Regel.</p>
    <div class="table-scroll"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Eskalationsstufen</caption>
      <thead><tr><th scope="col">Stufe</th><th scope="col">Wann</th><th scope="col">An</th><th scope="col">Empfänger</th><th scope="col">Kanal</th><th scope="col"><span class="sr-only">Entfernen</span></th></tr></thead>
      <tbody data-stage-rows>${(stages || []).map((s, i) => oncallStageRow(s, i, plans)).join("")}</tbody></table></div>
    <div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-stage-add>Stufe hinzufügen</button>
      <span class="text-xs muted" data-stage-empty>${(stages || []).length ? "" : "Keine Stufen: die Regel meldet wie bisher."}</span></div>
  </fieldset>`;
}

function wireOncallStages(form, plans) {
  const body = form.querySelector("[data-stage-rows]");
  const sync = () => {
    const rows = [...body.querySelectorAll("[data-stage]")];
    rows.forEach((row, i) => {
      row.querySelector("th").textContent = `${i + 1}.`;
      const first = row.querySelector("[data-stage-first]");
      const delay = row.querySelector("[data-stage-delay]");
      if (i === 0 && !first) delay.insertAdjacentHTML("beforebegin", "<span data-stage-first>sofort</span>");
      if (i > 0 && first) first.remove();
      // style.display statt hidden (wie im Regel-Dialog): Steuerelemente in Zellen setzen display selbst.
      delay.style.display = i === 0 ? "none" : "";
      const fixed = row.querySelector('[data-f="target"]').value === "fixed";
      row.querySelector('[data-f="plan"]').style.display = fixed ? "none" : "";
      row.querySelector('[data-f="recipients"]').style.display = fixed ? "" : "none";
    });
    form.querySelector("[data-stage-add]").disabled = rows.length >= ONCALL_MAX_STAGES;
    form.querySelector("[data-stage-empty]").textContent = rows.length ? "" : "Keine Stufen: die Regel meldet wie bisher.";
  };
  form.querySelector("[data-stage-add]").addEventListener("click", () => {
    const n = body.querySelectorAll("[data-stage]").length;
    if (n >= ONCALL_MAX_STAGES) return;
    body.insertAdjacentHTML("beforeend", oncallStageRow({ channel: "email", delay_minutes: 15 }, n, plans));
    sync();
  });
  body.addEventListener("click", (e) => {
    const del = e.target.closest("[data-stage-del]");
    if (!del) return;
    del.closest("tr").remove();
    sync();
  });
  body.addEventListener("change", (e) => { if (e.target.matches('[data-f="target"]')) sync(); });
  sync();
}

function readOncallStages(form) {
  return [...form.querySelectorAll("[data-stage]")].map((row) => {
    const v = (f) => row.querySelector(`[data-f="${f}"]`).value;
    const target = v("target");
    return {
      target, channel: v("channel"), delayMinutes: Number(v("delay")),
      planId: target === "oncall" ? Number(v("plan")) || null : null,
      recipients: target === "fixed" ? v("recipients") : "",
    };
  });
}
