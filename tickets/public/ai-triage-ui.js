// KI-Einordnung (Paket „KI-Einordnung beim Eingang", 2026-09-30): Karte „KI-Vorschlag" in der
// Ticketakte und der Verwaltungsabschnitt „KI-Einordnung". Der Server macht den Vorschlag, hier wird
// nur angezeigt und auf Klick übernommen oder verworfen — nichts ändert sich ohne Zustimmung.
// Nutzt die Hilfen aus app.js (api, escapeHtml, flash, field, showFormError, wireAutosaveForm).

const AI_FIELD_HELP = { category: "Kategorie", priority: "Priorität", team: "Gruppe", customer: "Kunde", device: "Gerät" };
const AI_PRIORITY_WORDS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };

function aiValueText(key, value) {
  if (value == null || value === "") return "—";
  return key === "priority" ? AI_PRIORITY_WORDS[value] || value : value;
}

// Vorschlagskarte. Ohne offenen Vorschlag: leer. Ein Feld erscheint nur, wenn es noch etwas ändern würde.
function aiSuggestionCardHtml(t) {
  const s = t.aiSuggestion;
  if (!s) return "";
  const rows = s.fields.map((f) => `<li class="ai-field">
      <span class="ai-field-label">${escapeHtml(f.label)}</span>
      <span class="ai-field-change"><span class="muted">${escapeHtml(aiValueText(f.key, f.current))}</span> <span aria-hidden="true">→</span><span class="sr-only"> vorgeschlagen: </span> <strong>${escapeHtml(aiValueText(f.key, f.suggested))}</strong></span>
      <button type="button" class="btn btn-ghost btn-sm" data-ai-apply="${escapeHtml(f.key)}" aria-label="${escapeHtml(f.label)} übernehmen">Übernehmen</button>
    </li>`).join("");
  const similar = s.similar.length
    ? `<p class="ai-similar"><strong>Ähnliche offene Tickets:</strong> ${s.similar.map((x) => `<a href="#/tickets/${x.id}" class="mono">${escapeHtml(x.label)}</a> <span class="muted">${escapeHtml(x.title)}</span> <span class="badge">${escapeHtml(STATUS_SIGN[x.status] || "")} ${escapeHtml(STATUS_LABELS[x.status] || x.status)}</span>`).join(" · ")}</p>`
    : "";
  return `<section class="card no-print ai-card" id="ai-card" aria-labelledby="h-ai">
    <div class="card-head"><h2 class="card-title" id="h-ai">KI-Vorschlag</h2><span class="badge badge-info">${s.applied && s.applied.length ? "Vorschlag · teilweise übernommen" : "Vorschlag · noch nichts geändert"}</span></div>
    <p class="ai-summary">${escapeHtml(s.summary)}</p>
    ${rows ? `<ul class="ai-fields">${rows}</ul>` : `<p class="muted">Der Vorschlag deckt sich mit dem, was schon am Ticket steht.</p>`}
    ${similar}
    <div class="actions ai-actions">
      ${s.fields.length > 1 ? `<button type="button" class="btn btn-primary btn-sm" data-ai-apply="all">Alle übernehmen</button>` : ""}
      <button type="button" class="btn btn-ghost btn-sm" id="ai-discard">${s.fields.length ? "Verwerfen" : "Ausblenden"}</button>
      <span class="field-error" id="ai-error" hidden></span>
    </div>
    <p class="hint">Von einer KI (${escapeHtml(s.model || "Claude")}) aus Titel und Beschreibung erstellt${s.demo ? " (Beispiel)" : ""} — bitte prüfen.</p>
  </section>`;
}

// Knöpfe der Karte; `reload` zeichnet die Ticketakte neu.
function wireAiSuggestionCard(t, reload) {
  const card = document.getElementById("ai-card");
  if (!card) return;
  const showError = (msg) => { const el = document.getElementById("ai-error"); if (el) { el.textContent = msg; el.hidden = false; } };
  card.addEventListener("click", async (e) => {
    const apply = e.target.closest("[data-ai-apply]");
    const discard = e.target.closest("#ai-discard");
    if (!apply && !discard) return;
    try {
      if (apply) {
        const key = apply.dataset.aiApply;
        const r = await api(`/api/tickets/${t.id}/ai-suggestion/apply`, { method: "POST", body: { fields: key === "all" ? "all" : [key] } });
        if (r.skipped && r.skipped.length) flash(`Nicht übernommen: ${r.skipped.map((x) => `${AI_FIELD_HELP[x.key] || x.key} (${x.reason})`).join(", ")}`, "warn");
        else flash(key === "all" ? "KI-Vorschlag übernommen." : `${AI_FIELD_HELP[key] || key} übernommen.`);
      } else {
        await api(`/api/tickets/${t.id}/ai-suggestion/discard`, { method: "POST", body: {} });
        flash("KI-Vorschlag verworfen.");
      }
      reload();
    } catch (err) {
      showError(err.message);
    }
  });
}

// --- Verwaltung -------------------------------------------------------------------------------------
function aiUsageRow(label, u) {
  return `<tr><th scope="row">${label}</th><td>${u.calls}</td><td>${u.ok}</td><td>${u.failed + u.rejected}</td><td>${u.throttled}</td><td>${(u.inputTokens + u.outputTokens).toLocaleString("de-DE")}</td><td>${u.costUsd.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} $</td></tr>`;
}

function aiSettingsHtml(a) {
  if (!a) return "";
  const u = a.usage;
  return `<section class="card admin-sec" data-sec="ai">
      <h2>KI-Einordnung neuer Tickets</h2>
      <p class="muted">Bei jedem neuen Ticket (E-Mail, Kundenportal, Meldeformular, von Hand) macht eine KI im Hintergrund einen Vorschlag für Kategorie, Priorität, Gruppe, Kunde und Gerät und fasst das Anliegen kurz zusammen. Der Vorschlag steht als Karte „KI-Vorschlag“ in der Ticketakte und ändert nichts, bis jemand auf „Übernehmen“ klickt. Schlägt die KI fehl, gibt es keinen Vorschlag — das Ticket entsteht in jedem Fall.</p>
      <p>${a.configured ? '<span class="status-ok">✓ Schlüssel vorhanden</span>' : '<span class="status-unknown">– kein Schlüssel</span> <span class="muted">(in der Umgebung fehlt <code>ANTHROPIC_API_KEY</code>)</span>'} <span class="muted">Modell: <code>${escapeHtml(a.model)}</code></span></p>
      <div class="callout"><p><strong>Datenschutz (DSGVO).</strong> ${escapeHtml(a.note)} Die Verarbeitung durch Anthropic ist eine Auftragsverarbeitung: Vor dem Einschalten den Auftragsverarbeitungsvertrag (AVV) mit Anthropic abschließen und die Kunden in der Datenschutzerklärung darüber informieren. Vorgabe: aus.</p></div>
      <form id="ai-form" class="stack">
        <label class="switch-line"><input type="checkbox" role="switch" id="ai-enabled" ${a.enabled ? "checked" : ""}> KI-Einordnung einschalten</label>
        <label class="switch-line"><input type="checkbox" role="switch" id="ai-auto-category" ${a.autoCategory ? "checked" : ""}> Kategorie automatisch übernehmen</label>
        <p class="hint">Nur bei Tickets aus E-Mail und Meldeformular (dort hat niemand eine Kategorie gewählt). Im Verlauf steht „KI-Vorschlag automatisch übernommen“.</p>
        <label class="switch-line"><input type="checkbox" role="switch" id="ai-auto-team" ${a.autoTeam ? "checked" : ""}> Gruppe automatisch übernehmen</label>
        <p class="hint">Nur, wenn das Ticket noch keine Gruppe hat. Die Priorität wird nie automatisch gesetzt, sie bleibt ein Vorschlag.</p>
        <div class="field-row">${field(`<label for="ai-max">Aufrufe pro Stunde, höchstens</label>`, `<input id="ai-max" type="number" min="1" max="1000" step="1" required value="${a.maxPerHour}">`, `<span class="hint">Kostenbremse. Ist die Grenze erreicht, gibt es für weitere Tickets in dieser Stunde keinen Vorschlag. Vorgabe: 30.</span>`)}</div>
        <p class="field-error form-error" hidden></p>
        <div class="actions"><span class="autosave-status" id="ai-status" role="status" aria-live="polite"></span><button type="submit" class="btn btn-primary">Speichern</button></div>
      </form>
      <h3 class="side-subtitle">Nutzung und geschätzte Kosten</h3>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Aufrufe und Kosten der KI-Einordnung</caption>
        <thead><tr><th scope="col">Zeitraum</th><th scope="col">Aufrufe</th><th scope="col">Vorschläge</th><th scope="col">Fehler</th><th scope="col">Gebremst</th><th scope="col">Token</th><th scope="col">Kosten (ca.)</th></tr></thead>
        <tbody>${aiUsageRow("Diese Stunde", u.thisHour)}${aiUsageRow("24 Stunden", u.last24h)}${aiUsageRow("30 Tage", u.last30d)}${aiUsageRow("Gesamt", u.total)}</tbody></table></div>
      <p class="hint">Kosten nach den Listenpreisen des Modells (1 $ je Million Eingabe-, 5 $ je Million Ausgabe-Token), nur eine Schätzung.</p>
    </section>`;
}

function wireAiSettings(root) {
  const form = root.querySelector("#ai-form");
  if (!form) return;
  wireAutosaveForm(form, {
    statusEl: root.querySelector("#ai-status"),
    validate: () => formValidityMessage(form),
    save: async () => {
      await api("/api/settings/ai-triage", { method: "PUT", body: {
        enabled: document.getElementById("ai-enabled").checked,
        autoCategory: document.getElementById("ai-auto-category").checked,
        autoTeam: document.getElementById("ai-auto-team").checked,
        maxPerHour: Number(document.getElementById("ai-max").value),
      } });
    },
  });
}
