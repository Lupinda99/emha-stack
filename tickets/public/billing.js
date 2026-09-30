// Abrechnung (#/abrechnung): Monatsabschluss mit Abrechnungsläufen (Tiefe-Audit A3, Paket 1).
// Übersicht je Monat (Kunden mit offenen Positionen, Läufe) und Laufakte (#/abrechnung/<id>) mit
// Entwurf → Festschreiben → Export → Storno. Globale Hilfen (api, setHeader, escapeHtml, fmtDay,
// fmtDate, fmtHm, can, navigate, flash, fmtEuroCents …) kommen aus app.js/materials.js.
/* eslint-disable no-unused-vars */

let billingMonth = "";

const RUN_STATUS = {
  entwurf: { badge: "", sign: "–", word: "Entwurf" },
  festgeschrieben: { badge: "badge-ok", sign: "✓", word: "festgeschrieben" },
  uebertragen: { badge: "badge-ok", sign: "✓", word: "übertragen" },
  storniert: { badge: "badge-danger", sign: "✕", word: "storniert" },
};
const ITEM_KIND_LABELS = { zeit: "Tätigkeit", material: "Material", pauschale: "Pauschale", mehrstunden: "Mehrstunden", geraete: "Geräte-Pauschale", benutzer: "Benutzer-Pauschale" };

function runStatusBadge(status) {
  const s = RUN_STATUS[status] || { badge: "", sign: "–", word: status };
  return `<span class="badge ${s.badge}">${s.sign} ${escapeHtml(s.word)}</span>`;
}
function billingEuro(cents) {
  return cents == null ? '<span class="muted">Preis offen</span>' : escapeHtml(fmtEuroCents(cents));
}

// Projekte light (Welle 4): Zuordnung eines Postens zu einem Projekt — NUR Anzeige, aus dem
// aktuellen Ticket. Der Beleg (Snapshot) und die Prüfsumme enthalten sie nicht.
function billingProjectBadge(it) {
  if (!it.projectName) return "";
  const label = `Projekt: ${escapeHtml(it.projectName)}`;
  return ` <span class="badge">${can("projekte.sehen") ? `<a href="#/projekte/${it.projectId}">${label}</a>` : label}</span>`;
}
// Summen je Projekt (Stunden aus den Tätigkeiten, Betrag aller Positionen der Projekt-Tickets).
function billingByProjectHtml(items) {
  const groups = new Map();
  for (const it of items) {
    if (!it.projectName) continue;
    const g = groups.get(it.projectId) || { id: it.projectId, name: it.projectName, milli: 0, cents: 0, open: 0 };
    if (it.kind === "zeit" || it.kind === "mehrstunden") g.milli += it.qtyMilli || 0;
    if (it.amountCents == null) g.open += 1;
    else g.cents += it.amountCents;
    groups.set(it.projectId, g);
  }
  if (!groups.size) return "";
  const rows = [...groups.values()].map((g) => `<tr>
        <td data-label="Projekt">${can("projekte.sehen") ? `<a href="#/projekte/${g.id}">${escapeHtml(g.name)}</a>` : escapeHtml(g.name)}</td>
        <td data-label="Stunden" class="num">${(g.milli / 1000).toLocaleString("de-DE", { maximumFractionDigits: 2 })} Std</td>
        <td data-label="Betrag" class="num">${escapeHtml(fmtEuroCents(g.cents) || "0,00 €")}${g.open ? ` <span class="muted">(+ ${g.open} Preis offen)</span>` : ""}</td>
      </tr>`).join("");
  return `<h3>Nach Projekt</h3>
    <p class="muted">Nur zur Übersicht: die Posten sind wie immer nach Tätigkeit abgerechnet, das Projekt ändert weder Betrag noch Beleg.</p>
    <div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Summen je Projekt</caption>
      <thead><tr><th scope="col">Projekt</th><th scope="col" class="num">Stunden</th><th scope="col" class="num">Betrag</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}
function previousMonthKey() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function warningListHtml(warnings) {
  if (!warnings || !warnings.length) return "";
  return `<ul class="stack">${warnings.map((w) => `<li><span class="badge ${w.blocking ? "badge-danger" : "badge-warn"}">${w.blocking ? "! muss geklärt werden" : "! Hinweis"}</span> ${w.ticketId ? `<a href="#/tickets/${w.ticketId}">${escapeHtml(w.text)}</a>` : escapeHtml(w.text)}</li>`).join("")}</ul>`;
}
function warningBadges(warnings) {
  if (!warnings || !warnings.length) return '<span class="status-ok">✓ keine</span>';
  const blocking = warnings.filter((w) => w.blocking).length;
  const rest = warnings.length - blocking;
  return `<span class="cluster">${blocking ? `<span class="badge badge-danger">! ${blocking} offen</span>` : ""}${rest ? `<span class="badge badge-warn">! ${rest} Hinweis${rest === 1 ? "" : "e"}</span>` : ""}</span>`;
}

// Entwurf verwerfen (nur Entwürfe ohne Nummer; der Server lehnt alles andere ab). Ein Entwurf hat
// noch nichts markiert — die Zeiten und Materialien sind danach unverändert offen.
async function discardBillingDraft(runId, after) {
  const ok = await stackDialog.confirm("Diesen Entwurf verwerfen? Es wurde noch nichts markiert: die Zeiten und Materialien bleiben offen und lassen sich später erneut abrechnen.", { title: "Entwurf verwerfen", confirmLabel: "Verwerfen", danger: true });
  if (!ok) return;
  try {
    await api(`/api/billing/runs/${runId}`, { method: "DELETE" });
    flash("Entwurf verworfen.");
    after();
  } catch (err) { stackDialog.error(err.message); }
}

function billingPreviewHtml(p) {
  const rows = p.items.map((it) => `<tr>
        <td data-label="Datum">${fmtDay(it.day)}</td>
        <td data-label="Art">${escapeHtml(ITEM_KIND_LABELS[it.kind] || it.kind)}</td>
        <td data-label="Leistung">${escapeHtml(it.text)}${billingProjectBadge(it)}</td>
        <td data-label="Menge" class="num">${(it.qtyMilli / 1000).toLocaleString("de-DE", { maximumFractionDigits: 3 })} ${escapeHtml(it.unit)}</td>
        <td data-label="Betrag" class="num">${billingEuro(it.amountCents)}</td>
      </tr>`).join("");
  return `
    <h2>Vorschau: ${escapeHtml(p.customer.name)}</h2>
    <p class="muted">Leistungszeitraum ${fmtDay(p.from)} – ${fmtDay(p.to)}. Das ist nur eine Vorschau, es wurde nichts angelegt und nichts markiert.</p>
    ${p.items.length ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Positionen der Vorschau</caption>
      <thead><tr><th scope="col">Datum</th><th scope="col">Art</th><th scope="col">Leistung</th><th scope="col" class="num">Menge</th><th scope="col" class="num">Betrag</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p><strong>Summe netto: ${billingEuro(p.totals.netCents)}</strong></p>
      ${billingByProjectHtml(p.items)}` : `<div class="empty-state"><h3>Nichts abzurechnen</h3><p>In diesem Zeitraum gibt es keine offenen Positionen.</p></div>`}
    ${p.items.some((it) => it.kind === "geraete" || it.kind === "benutzer") ? `<p class="muted">Geräte-/Benutzerpauschalen: die Zählliste mit allen Gerätenamen gibt es am Entwurf (Knopf „Zählliste“) und bei jedem Vertrag unter „Zählung ansehen“.</p>` : ""}
    ${p.warnings && p.warnings.length ? `<h3>Hinweise</h3>${warningListHtml(p.warnings)}` : ""}
    ${p.existingDraftId ? `<p class="callout callout-warn" role="status">! Für diesen Zeitraum gibt es schon einen Entwurf. „Entwurf aktualisieren“ rechnet ihn neu.</p>` : ""}
    <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button>${p.existingDraftId ? `<a class="btn btn-secondary" id="bl-prev-open" href="#/abrechnung/${p.existingDraftId}">Entwurf öffnen</a>` : ""}<button type="button" class="btn btn-primary" id="bl-prev-create">${p.existingDraftId ? "Entwurf aktualisieren" : "Entwurf anlegen"}</button></div>`;
}

async function openBillingPreview(customerId) {
  let p;
  try {
    p = await api(`/api/billing/preview?month=${encodeURIComponent(billingMonth)}&customerId=${customerId}`);
  } catch (err) { stackDialog.error(err.message); return; }
  const overlay = openDialog(billingPreviewHtml(p));
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#bl-prev-open")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#bl-prev-create").addEventListener("click", async (ev) => {
    ev.currentTarget.disabled = true;
    try {
      const r = await api("/api/billing/runs", { method: "POST", body: { month: billingMonth, customerId } });
      overlay.remove();
      navigate(`#/abrechnung/${r.runs[0].id}`);
    } catch (err) {
      ev.currentTarget.disabled = false;
      stackDialog.error(err.message);
    }
  });
}

async function renderBillingPage(query) {
  const id = parseHash().id;
  if (id) return renderBillingRun(id);
  const params = new URLSearchParams(query || "");
  billingMonth = params.get("month") || billingMonth || previousMonthKey();
  setHeader({
    crumbs: [SERVICE_DESK_CRUMB, { label: "Auswertung" }], title: "Auswertung", docTitle: "Abrechnung", tabs: evalHeaderTabs("abrechnung"), tabsLabel: "Auswertung",
    after: `<span class="muted">Monatsabschluss: Entwurf je Kunde prüfen, festschreiben, exportieren. Festgeschriebene Zeiten und Materialien sind danach gesperrt; ein Storno mit Grund gibt sie wieder frei.</span>`,
    primary: { id: "hdr-billing-all", label: "Entwürfe für alle erstellen" },
    secondary: { id: "hdr-unit-classes", label: "Geräteklassen" },
  });
  const data = await api(`/api/billing/overview?month=${encodeURIComponent(billingMonth)}`);
  const openNet = data.customers.reduce((s, c) => s + c.open.netCents, 0);
  const blocking = data.customers.filter((c) => c.blocking).length;
  view.innerHTML = `
    <div class="toolbar list-toolbar">
      <label for="bl-month">Monat</label>
      <input id="bl-month" type="month" value="${escapeHtml(billingMonth)}">
      <p class="list-count" role="status"><strong>${data.customers.length}</strong> Kunde${data.customers.length === 1 ? "" : "n"} · <strong>${data.runs.length}</strong> Lauf/Läufe</p>
    </div>
    <section class="card">
      <h2>Offen im ${escapeHtml(fmtDay(data.from).slice(3))}</h2>
      <p><strong>${escapeHtml(fmtEuroCents(openNet) || "0,00 €")}</strong> netto noch nicht abgerechnet${blocking ? ` · <span class="badge badge-danger">! ${blocking} Kunde${blocking === 1 ? "" : "n"} mit offenen Punkten</span>` : ""}</p>
      ${data.lateCustomers && data.lateCustomers.length ? `<p class="callout callout-warn" role="status">! Nachzügler aus schon abgerechneten Zeiträumen, noch nicht abgerechnet: ${escapeHtml(data.lateCustomers.join(", "))}. Sie kommen mit dem nächsten Lauf des Kunden.</p>` : ""}
    </section>
    <section class="card">
      <h2>Kunden mit offenen Positionen</h2>
      ${data.customers.length ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Kunden mit offenen Positionen</caption>
        <thead><tr><th scope="col">Kunde</th><th scope="col" class="num">Zeit</th><th scope="col" class="num">Material</th><th scope="col" class="num">Pauschalen</th><th scope="col" class="num">Mehrstunden</th><th scope="col" class="num">Betrag netto</th><th scope="col">Hinweise</th><th scope="col">Lauf</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${data.customers.map((c) => `<tr data-row-menu="">
          <td data-label="Kunde"><button type="button" class="row-link" data-bl-open="${c.customerId}">${escapeHtml(c.customer.name)}</button></td>
          <td data-label="Zeit" class="num">${c.open.minutes ? escapeHtml(fmtHours(c.open.minutes)) : "—"}<br><span class="muted">${billingEuro(c.open.timeCents)}</span></td>
          <td data-label="Material" class="num">${c.open.materials ? billingEuro(c.open.materialCents) : "—"}</td>
          <td data-label="Pauschalen" class="num">${(c.open.feeCents || 0) + (c.open.unitCents || 0) ? billingEuro((c.open.feeCents || 0) + (c.open.unitCents || 0)) : "—"}</td>
          <td data-label="Mehrstunden" class="num">${c.open.overageCents ? billingEuro(c.open.overageCents) : "—"}</td>
          <td data-label="Betrag netto" class="num"><strong>${billingEuro(c.open.netCents)}</strong></td>
          <td data-label="Hinweise">${warningBadges(c.warnings)}</td>
          <td data-label="Lauf">${c.runs.length ? c.runs.map((r) => `<a href="#/abrechnung/${r.id}">${escapeHtml(r.runNo || "Entwurf")}</a> ${runStatusBadge(r.status)}`).join("<br>") : '<span class="muted">—</span>'}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${c.customer.name}`)}<div data-row-actions hidden><button type="button" class="btn btn-secondary btn-sm" data-bl-open="${c.customerId}">Vorschau ansehen</button>${c.runs.filter((r) => r.status === "entwurf").map((r) => `<button type="button" class="btn btn-ghost btn-sm" data-bl-discard="${r.id}">Entwurf verwerfen</button>`).join("")}</div></td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><h3>Nichts offen</h3><p>Für diesen Monat gibt es keine offenen abrechenbaren Zeiten, Materialien oder Vertragspositionen.</p></div>`}
    </section>
    <section class="card">
      <h2>Läufe im Monat</h2>
      ${data.runs.length ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Abrechnungsläufe</caption>
        <thead><tr><th scope="col">Lauf</th><th scope="col">Kunde</th><th scope="col">Zeitraum</th><th scope="col">Status</th><th scope="col" class="num">Netto</th><th scope="col">Festgeschrieben</th></tr></thead>
        <tbody>${data.runs.map((r) => `<tr>
          <td data-label="Lauf"><a class="row-link" href="#/abrechnung/${r.id}">${escapeHtml(r.runNo || `Entwurf #${r.id}`)}</a></td>
          <td data-label="Kunde">${escapeHtml(r.customer.name || "—")}${r.customerState !== "aktiv" ? ` <span class="badge">– ${r.customerState === "geloescht" ? "Kunde gelöscht" : "im Papierkorb"}</span>` : ""}</td>
          <td data-label="Zeitraum">${fmtDay(r.periodFrom)} – ${fmtDay(r.periodTo)}</td>
          <td data-label="Status">${runStatusBadge(r.status)}</td>
          <td data-label="Netto" class="num">${billingEuro(r.netCents)}</td>
          <td data-label="Festgeschrieben">${r.finalizedAt ? escapeHtml(fmtDate(r.finalizedAt)) : "—"}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="muted">Noch keine Läufe in diesem Monat.</p>`}
    </section>`;
  document.getElementById("bl-month").addEventListener("change", (e) => {
    if (!/^\d{4}-\d{2}$/.test(e.target.value)) return;
    billingMonth = e.target.value;
    navigate(`#/abrechnung?month=${billingMonth}`);
  });
  // Ein Klick auf den Kunden zeigt nur die Vorschau; einen Entwurf legt erst „Entwurf anlegen“ an.
  view.querySelectorAll("[data-bl-open]").forEach((b) => b.addEventListener("click", () => openBillingPreview(Number(b.dataset.blOpen))));
  view.querySelectorAll("[data-bl-discard]").forEach((b) => b.addEventListener("click", () => discardBillingDraft(Number(b.dataset.blDiscard), () => render())));
  document.getElementById("hdr-unit-classes").addEventListener("click", () => openUnitClassesDialog());
  document.getElementById("hdr-billing-all").addEventListener("click", async () => {
    const ok = await stackDialog.confirm(`Für alle Kunden mit offenen Positionen im ${fmtDay(data.from).slice(3)} einen Entwurf erstellen? Entwürfe markieren noch nichts.`, { title: "Entwürfe erstellen", confirmLabel: "Entwürfe erstellen" });
    if (!ok) return;
    try {
      const r = await api("/api/billing/runs", { method: "POST", body: { month: billingMonth, all: true } });
      flash(`${r.runs.length} Entwurf/Entwürfe erstellt oder aktualisiert.`);
      render();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Export-Einträge im Mehr-Menü: PDF-Beleg, je CSV-/DATEV-Vorlage eine Datei (Storno-Datei bei
// einem stornierten Lauf). Vorlagen pflegt die Verwaltung unter Einstellungen → Abrechnung.
function exportMenuHtml(run, templates) {
  const base = `/api/billing/runs/${run.id}/export`;
  const item = (href, label, hint) => `<a class="menu-item" role="menuitem" href="${escapeHtml(href)}" data-export="${escapeHtml(new URL(href, location.origin).searchParams.get("format") || "pdf")}" download>${escapeHtml(label)}${hint ? `<span class="menu-hint">${escapeHtml(hint)}</span>` : ""}</a>`;
  const storno = run.status === "storniert" ? " (Storno)" : "";
  const csv = templates.filter((t) => t.kind === "csv");
  const datev = templates.filter((t) => t.kind === "datev_csv");
  return [
    '<div class="menu-label">Export</div>',
    item(`${base}?format=pdf`, "Beleg (PDF)", "aus dem Snapshot"),
    ...(csv.length ? csv.map((t) => item(`${base}?format=csv&templateId=${t.id}`, `CSV${storno}: ${t.name}`)) : [item(`${base}?format=csv`, `CSV${storno}`, "Standardspalten")]),
    ...datev.map((t) => item(`${base}?format=datev&templateId=${t.id}`, `DATEV-Buchungsstapel${storno}: ${t.name}`)),
  ].join("");
}

// Vor dem Export warnen (Re-Audit R2, Paket R-T2): ein zweiter Buchhaltungsimport (CSV/DATEV) bucht
// doppelt, und ohne Abrechnungsstamm beim Festschreiben ist der Debitor nur die Kundennummer bzw.
// der Sammeldebitor. Liefert true, wenn exportiert werden soll.
async function confirmBillingExport(run, format) {
  const accounting = format === "csv" || format === "datev";
  const notes = [];
  // accountingExportedAt zählt nur CSV/DATEV — ein PDF dazwischen löscht die Warnung nicht mehr.
  if (accounting && run.accountingExportedAt) {
    notes.push(`Dieser Lauf wurde bereits am ${fmtDate(run.accountingExportedAt)}${run.accountingExportedBy ? ` von ${run.accountingExportedBy}` : ""} für die Buchhaltung exportiert. Ein zweiter Import bucht doppelt.`);
  }
  if (accounting && run.billingMissing) {
    notes.push("Beim Festschreiben lag kein Abrechnungsstamm aus dem Kundenstamm vor: Debitor ist die Kundennummer bzw. der Sammeldebitor der Vorlage. Bitte den Debitor vor dem Import prüfen.");
  }
  if (!notes.length) return true;
  return stackDialog.confirm(notes.join("\n\n"), { title: "Trotzdem exportieren?", confirmLabel: "Exportieren" });
}

async function renderBillingRun(id) {
  const [run, tpl] = await Promise.all([api(`/api/billing/runs/${id}`), api("/api/billing/templates").catch(() => ({ templates: [], stale: true }))]);
  const title = run.runNo ? `Abrechnung ${run.runNo}` : `Entwurf: ${run.customer.name}`;
  const isDraft = run.status === "entwurf";
  const locked = run.status === "festgeschrieben" || run.status === "uebertragen";
  const pushTemplates = tpl.templates.filter((t) => t.capabilities && t.capabilities.push);
  const menu = [
    isDraft || !can("abrechnung.export") ? "" : exportMenuHtml(run, tpl.templates),
    isDraft ? `<button type="button" class="menu-item is-danger" role="menuitem" id="bl-delete">Entwurf verwerfen</button>` : "",
    locked && !run.pushPending && can("abrechnung.storno") ? `<div class="menu-sep" role="separator"></div><button type="button" class="menu-item is-danger" role="menuitem" id="bl-cancel">Lauf stornieren …</button>` : "",
  ].join("");
  setHeader({
    crumbs: [SERVICE_DESK_CRUMB, { label: "Abrechnung", href: `#/abrechnung?month=${run.periodTo.slice(0, 7)}` }, { label: title }],
    title,
    after: `${runStatusBadge(run.status)} <span class="muted">${isDraft ? "Entwurf: noch nichts ist markiert. Prüfen, bei Bedarf in den Tickets korrigieren, „Neu rechnen“, dann festschreiben." : "Die Positionen sind gesperrt und als unveränderlicher Snapshot gespeichert."}</span>`,
    primary: isDraft ? { id: "bl-finalize", label: "Festschreiben" } : can("abrechnung.export") ? { id: "bl-pdf", label: "Beleg (PDF)" } : null,
    secondary: isDraft ? { id: "bl-refresh", label: "Neu rechnen" } : run.status === "festgeschrieben" && !run.pushPending && pushTemplates.length ? { id: "bl-push", label: "Übertragen …" } : null,
    menuHtml: menu || null,
  });
  const taxes = (run.taxes || []).map((t) => `<tr><th scope="row">USt ${(t.rateBp / 100).toLocaleString("de-DE")} % auf ${escapeHtml(fmtEuroCents(t.netCents))}</th><td class="num">${escapeHtml(fmtEuroCents(t.taxCents))}</td></tr>`).join("");
  const blocking = (run.warnings || []).filter((w) => w.blocking);
  view.innerHTML = `
    ${run.pushPending ? `<p class="callout callout-warn" role="status">↻ Wird gerade übertragen (seit ${escapeHtml(fmtDate(run.pushPending.since))}${run.pushPending.by ? ` von ${escapeHtml(run.pushPending.by)}` : ""}). Stornieren und erneutes Übertragen sind bis zum Abschluss gesperrt, höchstens 5 Minuten.</p>` : ""}
    ${run.billingMissing && run.status !== "storniert" ? `<p class="callout callout-warn" role="status">! Beim Festschreiben lag kein Abrechnungsstamm vor. Debitor im Export: Kundennummer bzw. Sammeldebitor der Vorlage.</p>` : ""}
    ${run.status === "storniert" ? `<p class="callout callout-warn" role="status">✕ Storniert am ${escapeHtml(fmtDate(run.cancelledAt))}${run.cancelledBy ? ` von ${escapeHtml(run.cancelledBy)}` : ""}: ${escapeHtml(run.cancelReason || "")}. Die Positionen sind wieder frei.</p>` : ""}
    <section class="card">
      <h2>Überblick</h2>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Kopfdaten</caption><tbody>
        <tr><th scope="row">Kunde</th><td>${escapeHtml(run.customer.name || "—")}${run.customer.number ? ` <span class="muted">(${escapeHtml(run.customer.number)})</span>` : ""}${run.customerState !== "aktiv" ? ` <span class="badge">– ${run.customerState === "geloescht" ? "Kunde gelöscht, Snapshot bleibt" : "im Papierkorb"}</span>` : ""}</td></tr>
        <tr><th scope="row">Leistungszeitraum</th><td>${fmtDay(run.periodFrom)} – ${fmtDay(run.periodTo)}</td></tr>
        <tr><th scope="row">Summe netto</th><td class="num"><strong>${billingEuro(run.netCents)}</strong></td></tr>
        ${taxes}
        <tr><th scope="row">Summe brutto</th><td class="num">${billingEuro(run.grossCents)}</td></tr>
        ${run.vat ? `<tr><th scope="row">Steuerfall</th><td>${escapeHtml(run.vat.label)}${run.vat.vatId ? ` · USt-ID <span class="mono">${escapeHtml(run.vat.vatId)}</span>` : ""}<br><span class="muted">${escapeHtml(run.vat.note || "")}</span></td></tr>` : ""}
        ${run.finalizedAt ? `<tr><th scope="row">Festgeschrieben</th><td>${escapeHtml(fmtDate(run.finalizedAt))}${run.finalizedBy ? ` von ${escapeHtml(run.finalizedBy)}` : ""}</td></tr>` : ""}
        ${run.intact != null ? `<tr><th scope="row">Prüfsumme</th><td>${run.intact ? '<span class="status-ok">✓ stimmt</span>' : '<span class="badge badge-danger">✕ weicht ab — Snapshot verändert</span>'} <code class="muted">${escapeHtml((run.sha256 || "").slice(0, 16))}…</code></td></tr>` : ""}
        ${run.exportedAt ? `<tr><th scope="row">Zuletzt exportiert</th><td>${escapeHtml(fmtDate(run.exportedAt))}${run.exportedBy ? ` von ${escapeHtml(run.exportedBy)}` : ""}</td></tr>` : ""}
        ${run.template ? `<tr><th scope="row">Exportvorlage</th><td>${escapeHtml(run.template.name)} <span class="muted">(${escapeHtml(run.template.kindLabel || run.template.kind)}, Stand beim Festschreiben)</span></td></tr>` : ""}
        ${run.externalId ? `<tr><th scope="row">Im Buchhaltungssystem</th><td>${run.externalUrl ? `<a href="${escapeHtml(run.externalUrl)}" target="_blank" rel="noopener">${escapeHtml(run.externalId)}</a>` : escapeHtml(run.externalId)}${run.externalId.startsWith("demo-") ? ' <span class="badge">– Demo-Modus</span>' : ""}${run.transferredAt ? ` · übertragen ${escapeHtml(fmtDate(run.transferredAt))}${run.transferredBy ? ` von ${escapeHtml(run.transferredBy)}` : ""}` : ""}</td></tr>` : ""}
      </tbody></table></div>
      ${run.warnings && run.warnings.length ? `<h3>Hinweise</h3>${warningListHtml(run.warnings)}` : ""}
    </section>
    <section class="card">
      <h2>Positionen</h2>
      ${run.items.some((it) => it.kind === "geraete" || it.kind === "benutzer") ? `<p class="cluster"><span class="muted">Geräte-/Benutzerpauschalen aus der Zählung zum Stichtag.</span> <a class="btn btn-ghost btn-sm" href="/api/billing/runs/${run.id}/zaehlliste" download>Zählliste (CSV)</a></p>` : ""}
      ${run.items.length ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Positionen</caption>
        <thead><tr><th scope="col" class="num">Pos.</th><th scope="col">Datum</th><th scope="col">Art</th><th scope="col">Leistung</th><th scope="col" class="num">Menge</th><th scope="col" class="num">Einzelpreis</th><th scope="col" class="num">Betrag</th></tr></thead>
        <tbody>${run.items.map((it) => `<tr>
          <td data-label="Pos." class="num">${it.position}</td>
          <td data-label="Datum">${fmtDay(it.day)}</td>
          <td data-label="Art">${escapeHtml(ITEM_KIND_LABELS[it.kind] || it.kind)}</td>
          <td data-label="Leistung">${it.ticketId ? `<a href="#/tickets/${it.ticketId}">${escapeHtml(it.text)}</a>` : escapeHtml(it.text)}${billingProjectBadge(it)}${it.mode === "enthalten" ? ' <span class="muted">(im Vertrag enthalten)</span>' : ""}</td>
          <td data-label="Menge" class="num">${(it.qtyMilli / 1000).toLocaleString("de-DE", { maximumFractionDigits: 3 })} ${escapeHtml(it.unit)}</td>
          <td data-label="Einzelpreis" class="num">${billingEuro(it.unitPriceCents)}</td>
          <td data-label="Betrag" class="num"><strong>${billingEuro(it.amountCents)}</strong></td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><h3>Keine Positionen</h3><p>In diesem Zeitraum gibt es nichts abzurechnen.</p></div>`}
      ${billingByProjectHtml(run.items)}
    </section>`;

  document.getElementById("bl-refresh")?.addEventListener("click", async () => {
    try {
      await api(`/api/billing/runs/${run.id}/refresh`, { method: "POST", body: {} });
      flash("Entwurf neu gerechnet.");
      render();
    } catch (err) { stackDialog.error(err.message); }
  });
  document.getElementById("bl-finalize")?.addEventListener("click", async () => {
    if (blocking.length) {
      stackDialog.warn(`Vor dem Festschreiben ${blocking.length === 1 ? "einen offenen Punkt" : `${blocking.length} offene Punkte`} klären (siehe „Hinweise“), dann „Neu rechnen“.`);
      return;
    }
    // Die gewählte Vorlage wird Teil des Snapshots: spätere Exporte ergeben dieselbe Datei, auch
    // wenn die Vorlage in den Einstellungen geändert wird.
    const choices = tpl.templates;
    const def = choices.find((t) => t.isDefault);
    const overlay = openDialog(`
      <h2>Festschreiben</h2>
      <form id="bl-finalize-form" class="stack" novalidate>
        <p>${run.items.length} Position(en) über <strong>${escapeHtml(fmtEuroCents(run.netCents))}</strong> netto für ${escapeHtml(run.customer.name)}. Danach sind diese Zeiten und Materialien gesperrt; ändern geht nur über ein Storno mit Grund.</p>
        ${field(`<label for="bl-template">Exportvorlage</label>`, `<select id="bl-template"><option value="">— keine (beim Export wählen) —</option>${choices.map((t) => `<option value="${escapeHtml(String(t.id))}"${def && def.id === t.id ? " selected" : ""}>${escapeHtml(t.name)} · ${escapeHtml(t.kindLabel)}</option>`).join("")}</select>`, `<span class="hint">${tpl.stale ? "! Einstellungen gerade nicht erreichbar — zuletzt bekannte Vorlagen. " : ""}Vorlagen pflegt die Verwaltung unter Einstellungen → Abrechnung.</span>`)}
        <p class="field-error form-error" hidden></p>
        <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Festschreiben</button></div>
      </form>`);
    wireDialogForm(overlay, "#bl-finalize-form", async () => {
      const templateId = overlay.querySelector("#bl-template").value || null;
      const done = await api(`/api/billing/runs/${run.id}/finalize`, { method: "POST", body: { sha256: run.sha256, templateId } });
      overlay.remove();
      flash(`Festgeschrieben als ${done.runNo}.`);
      render();
    });
  });
  // P2: Rechnungsentwurf in lexoffice/sevDesk. Ohne API-Schlüssel (Demo-Modus) wird nur simuliert.
  document.getElementById("bl-push")?.addEventListener("click", () => {
    const def = pushTemplates.find((t) => t.isDefault) || pushTemplates[0];
    const overlay = openDialog(`
      <h2>Als Rechnungsentwurf übertragen</h2>
      <form id="bl-push-form" class="stack" novalidate>
        <p>Legt im Buchhaltungssystem einen Rechnungs<strong>entwurf</strong> für ${escapeHtml(run.customer.name)} an (${escapeHtml(fmtEuroCents(run.netCents))} netto). Die Rechnungsnummer vergibt das Buchhaltungssystem beim Fertigstellen dort. Jeder Lauf wird höchstens einmal übertragen.</p>
        ${field(`<label for="bl-push-template">Ziel</label>`, `<select id="bl-push-template">${pushTemplates.map((t) => `<option value="${escapeHtml(String(t.id))}"${def && def.id === t.id ? " selected" : ""}>${escapeHtml(t.name)} · ${escapeHtml(t.kindLabel)}${t.hasSecret ? "" : " (Demo-Modus)"}</option>`).join("")}</select>`, `<span class="hint">Demo-Modus: ohne API-Schlüssel wird die Übertragung nur simuliert.</span>`)}
        <p class="field-error form-error" hidden></p>
        <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Übertragen</button></div>
      </form>`);
    wireDialogForm(overlay, "#bl-push-form", async () => {
      const r = await api(`/api/billing/runs/${run.id}/push`, { method: "POST", body: { templateId: overlay.querySelector("#bl-push-template").value } });
      overlay.remove();
      flash(r.recovered ? `Bereits übertragen — Entwurf ${r.externalId} übernommen.` : r.demo ? `Demo-Modus: Übertragung simuliert (${r.externalId}).` : `Übertragen als Entwurf ${r.externalId}.`, r.demo ? "warn" : "ok");
      render();
    });
  });
  document.getElementById("bl-pdf")?.addEventListener("click", () => {
    window.location.href = `/api/billing/runs/${run.id}/export?format=pdf`;
  });
  document.querySelectorAll("[data-export]").forEach((a) => a.addEventListener("click", async (ev) => {
    ev.preventDefault();
    if (await confirmBillingExport(run, a.dataset.export)) window.location.href = a.getAttribute("href");
  }));
  document.getElementById("bl-delete")?.addEventListener("click", () => discardBillingDraft(run.id, () => navigate(`#/abrechnung?month=${run.periodTo.slice(0, 7)}`)));
  document.getElementById("bl-cancel")?.addEventListener("click", async () => {
    const reason = await stackDialog.prompt(`Lauf ${run.runNo} stornieren: die Positionen werden wieder frei, der Lauf bleibt als „storniert“ sichtbar. Grund (Pflicht):`, { title: "Lauf stornieren", confirmLabel: "Stornieren", value: "" });
    if (reason == null) return;
    try {
      const r = await api(`/api/billing/runs/${run.id}/cancel`, { method: "POST", body: { reason } });
      // stackDialog.error statt flash(..., "warn") (Review-Nachbesserung): der Hinweis ist wichtig
      // genug, um länger stehen zu bleiben als der 6-Sekunden-Toast einer Warnung.
      if (r.hint) stackDialog.error(`Storniert. ${r.hint}`);
      else flash("Storniert — die Positionen sind wieder frei.");
      render();
    } catch (err) { stackDialog.error(err.message); }
  });
}
