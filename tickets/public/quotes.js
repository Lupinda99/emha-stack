// Angebote (#/angebote, Migration 42): Liste mit Statusfilter, Angebotsakte (#/angebote?id=<n>) mit
// Kopfdaten, Positionen, Texten, Versionen, Verlauf, Versand mit Rückfrage, Annahme eintragen und
// Beschaffung je Position. Wird VOR app.js geladen und definiert nur Funktionen; die Hilfen aus
// app.js/materials.js (api, view, setHeader, openDialog, field, fmtEuroCents, can, navigate, render …)
// werden erst beim Aufruf gebraucht.
//
// Status nie nur per Farbe: Zeichen + Wort. Beträge netto/brutto deutsch formatiert; ohne „Preise
// sehen" liefert der Server keine Beträge — dann steht ein Strich.
/* eslint-disable no-unused-vars */

const QUOTE_STATUS = {
  entwurf: { badge: "", sign: "–", word: "Entwurf" },
  versendet: { badge: "", sign: "→", word: "Versendet" },
  angenommen: { badge: "badge-ok", sign: "✓", word: "Angenommen" },
  abgelehnt: { badge: "badge-danger", sign: "✕", word: "Abgelehnt" },
  abgelaufen: { badge: "badge-warn", sign: "!", word: "Abgelaufen" },
  storniert: { badge: "badge-danger", sign: "✕", word: "Storniert" },
};
const QUOTE_FILTERS = [["offen", "Offen"], ["entwurf", "Entwurf"], ["versendet", "Versendet"], ["angenommen", "Angenommen"], ["abgelehnt", "Abgelehnt"], ["abgelaufen", "Abgelaufen"], ["storniert", "Storniert"], ["alle", "Alle"]];
const QUOTE_TAX_CHOICES = [[1900, "19 %"], [700, "7 %"], [0, "0 %"]];
const QUOTE_PROCUREMENT_WORDS = { offen: "offen", bestellt: "bestellt", geliefert: "geliefert" };

let quoteState = null; // { quote } der geöffneten Akte

function quoteStatusBadge(status) {
  const s = QUOTE_STATUS[status] || { badge: "", sign: "–", word: status };
  return `<span class="badge ${s.badge}">${s.sign} ${escapeHtml(s.word)}</span>`;
}
function quoteMoney(cents) {
  return cents == null ? '<span class="muted">—</span>' : escapeHtml(fmtEuroCents(cents));
}
function quotePercent(bp) {
  return `${((bp || 0) / 100).toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`;
}
function quoteHash(filter) {
  const qs = new URLSearchParams();
  if (filter.status && filter.status !== "offen") qs.set("status", filter.status);
  if (filter.customer) qs.set("customer", filter.customer);
  if (filter.q) qs.set("q", filter.q);
  if (filter.ticket) qs.set("ticket", filter.ticket);
  const s = qs.toString();
  return `#/angebote${s ? `?${s}` : ""}`;
}
function quoteMayEdit() {
  return can("angebote.bearbeiten") && can("preise.sehen");
}

// --- Liste ------------------------------------------------------------------------------------------
async function renderQuotesPage(query) {
  const params = new URLSearchParams(query || "");
  const id = Number(params.get("id"));
  if (Number.isInteger(id) && id > 0) return renderQuoteDetail(id, params.get("version"));
  quoteState = null;
  await loadCustomers();
  const filter = {
    status: QUOTE_FILTERS.some(([k]) => k === params.get("status")) ? params.get("status") : "offen",
    customer: await resolveCustomerParam(params.get("customer")),
    q: (params.get("q") || "").slice(0, 100),
    ticket: /^\d+$/.test(params.get("ticket") || "") ? params.get("ticket") : "",
  };
  setHeader({
    crumbs: [SERVICE_DESK_CRUMB, { label: "Angebote" }],
    title: "Angebote",
    after: `<span class="muted">Angebote an Kunden erstellen, per E-Mail versenden und die Annahme verfolgen. Eine angenommene Zusage wird zum Auftrag mit Material am Ticket. Nach dem Versand ist eine Version festgeschrieben; Änderungen sind dann eine neue Version.</span>`,
    primary: quoteMayEdit() ? { id: "hdr-new-quote", label: "Angebot anlegen", icon: PLUS_ICON } : null,
  });
  const qs = new URLSearchParams();
  qs.set("status", filter.status);
  if (filter.customer) qs.set("customerId", filter.customer);
  if (filter.q) qs.set("q", filter.q);
  if (filter.ticket) qs.set("ticketId", filter.ticket);
  const data = await api(`/api/quotes?${qs.toString()}`);
  const segment = ([key, label]) => `<button type="button" class="seg-btn status-seg${filter.status === key ? " is-active" : ""}" data-qfilter="${key}" aria-pressed="${filter.status === key}">${label} <span class="chip-count">${data.counts[key] == null ? 0 : data.counts[key]}</span></button>`;
  const rows = data.quotes.map((x) => `<tr data-row-menu="">
      <td data-label="Angebot"><a class="row-link" href="#/angebote?id=${x.id}">${escapeHtml(x.label || x.number)}</a>${x.currentVersion > 1 ? ` <span class="muted">V${x.currentVersion}</span>` : ""}${x.demo ? ' <span class="badge">Demo</span>' : ""}</td>
      <td data-label="Kunde">${escapeHtml(x.customerName || "—")}</td>
      <td data-label="Betreff">${escapeHtml(x.subject || "—")}${x.contactName ? `<br><span class="muted">${escapeHtml(x.contactName)}</span>` : ""}</td>
      <td data-label="Status">${quoteStatusBadge(x.status)}</td>
      <td data-label="Gültig bis">${x.validUntil ? escapeHtml(fmtDay(x.validUntil)) : "—"}</td>
      <td data-label="Netto" class="num">${quoteMoney(x.netCents)}</td>
      <td data-label="Brutto" class="num"><strong>${quoteMoney(x.grossCents)}</strong></td>
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${x.number || `Entwurf „${x.subject || ""}“`}`)}<div data-row-actions hidden>${x.orderTicketId ? `<a class="btn btn-ghost btn-sm" href="#/tickets/${x.orderTicketId}">Auftrag öffnen</a>` : ""}</div></td>
    </tr>`).join("");
  view.innerHTML = `
    <div class="toolbar list-toolbar">
      <div class="segmented status-bar scroll-row" role="group" aria-label="Status">${QUOTE_FILTERS.map(segment).join("")}</div>
    </div>
    <div class="toolbar list-toolbar" data-search-selects>
      <label for="qt-q" class="sr-only">Suche</label>
      <input id="qt-q" type="search" maxlength="100" placeholder="Nummer, Betreff oder Kunde suchen" value="${escapeHtml(filter.q)}">
      <label for="qt-customer" class="sr-only">Kunde</label>
      <select id="qt-customer" data-search>${customerOptionsHtml(filter.customer, { empty: "Alle Kunden" })}</select>
      ${filter.ticket ? `<button type="button" class="chip chip-remove" id="qt-clear-ticket">Nur Angebote zu T-Ticket ${escapeHtml(filter.ticket)} <span aria-hidden="true">✕</span><span class="sr-only">Filter entfernen</span></button>` : ""}
      <p class="list-count" role="status"><strong>${data.total}</strong> Angebot${data.total === 1 ? "" : "e"}</p>
    </div>
    <section class="card">
      ${data.quotes.length
        ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Angebote</caption>
            <thead><tr><th scope="col">Angebot</th><th scope="col">Kunde</th><th scope="col">Betreff</th><th scope="col">Status</th><th scope="col">Gültig bis</th><th scope="col" class="num">Netto</th><th scope="col" class="num">Brutto</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${rows}</tbody></table></div>`
        : `<div class="empty-state"><h3>${data.counts.alle ? "Keine Angebote in diesem Filter" : "Noch keine Angebote"}</h3><p>${data.counts.alle ? "Wähle einen anderen Status oder lösche die Suche." : "Lege das erste Angebot an: Positionen aus dem bisherigen Material übernehmen oder frei erfassen, als PDF an den Ansprechpartner senden."}</p>${quoteMayEdit() ? '<button type="button" class="btn btn-secondary" id="qt-empty-new">Angebot anlegen</button>' : ""}</div>`}
    </section>`;
  const go = (patch) => navigate(quoteHash({ ...filter, ...patch }));
  view.querySelectorAll("[data-qfilter]").forEach((b) => b.addEventListener("click", () => go({ status: b.dataset.qfilter })));
  let timer = null;
  document.getElementById("qt-q").addEventListener("input", (e) => {
    clearTimeout(timer);
    const value = e.target.value;
    timer = setTimeout(() => go({ q: value.trim() }), 400);
  });
  document.getElementById("qt-customer").addEventListener("change", (e) => go({ customer: e.target.value }));
  document.getElementById("qt-clear-ticket")?.addEventListener("click", () => go({ ticket: "" }));
  const openNew = () => openQuoteCreateDialog({ customerId: filter.customer || "" });
  document.getElementById("hdr-new-quote")?.addEventListener("click", openNew);
  document.getElementById("qt-empty-new")?.addEventListener("click", openNew);
}

// --- Anlegen ------------------------------------------------------------------------------------------
async function openQuoteCreateDialog({ customerId = "", ticketId = null, subject = "" } = {}) {
  await loadCustomers();
  const overlay = openDialog(`
    <h2>Angebot anlegen</h2>
    <p class="dialog-subtitle muted">${ticketId ? "Kunde, Betreff und Ansprechpartner kommen aus dem Ticket." : "Positionen und Texte ergänzt du gleich in der Angebotsakte."}</p>
    <form id="qc-form" class="stack" novalidate data-search-selects>
      ${field(`<label for="qc-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="qc-customer" required ${ticketId ? "disabled" : ""}>${customerOptionsHtml(customerId)}</select>`)}
      ${field(`<label for="qc-subject">Betreff</label>`, `<input id="qc-subject" maxlength="200" value="${escapeHtml(subject)}" placeholder="z. B. Erneuerung der Netzwerkinfrastruktur">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Angebot anlegen</button></div>
    </form>`);
  overlay.querySelector(ticketId ? "#qc-subject" : "#qc-customer").focus();
  wireDialogForm(overlay, "#qc-form", async () => {
    const customer = Number(overlay.querySelector("#qc-customer").value);
    if (!customer) { stackDialog.fieldError(overlay, "Bitte einen Kunden wählen"); return; }
    const body = { customerId: customer, subject: overlay.querySelector("#qc-subject").value.trim() };
    if (ticketId) body.ticketId = ticketId;
    const r = await api("/api/quotes", { method: "POST", body });
    overlay.remove();
    flash("Angebotsentwurf angelegt. Die Nummer wird beim ersten Versand vergeben.");
    navigate(`#/angebote?id=${r.id}`);
  });
}

function createQuoteFromTicket(t) {
  openQuoteCreateDialog({ customerId: t.customerId, ticketId: t.id, subject: t.title });
}

// --- Akte -------------------------------------------------------------------------------------------------
function quoteEventText(e) {
  const p = e.payload || {};
  const who = e.actor ? userLabel(e.actor) : "";
  const by = who ? ` (${who})` : "";
  switch (e.kind) {
    case "erstellt": return `Angebot angelegt${by}`;
    case "nummer": return `Nummer ${p.number || "—"} vergeben (erster Versand)`;
    case "festgeschrieben": return `Version ${e.version} festgeschrieben${p.sha256 ? ` (Prüfsumme ${String(p.sha256).slice(0, 12)} …)` : ""}`;
    case "versendet": return `Version ${e.version} per E-Mail an ${p.to || "—"} versendet${by}`;
    case "erneut_versendet": return `Version ${e.version} erneut an ${p.to || "—"} versendet${by}`;
    case "mail_fehler": return `! E-Mail an ${p.to || "—"} konnte nicht zugestellt werden${p.grund ? ` (${p.grund})` : ""}${by}`;
    case "neue_version": return `Neue Version ${e.version} angelegt${by}`;
    case "ueberarbeitung_verworfen": return `Überarbeitung (Version ${e.version}) verworfen${by}`;
    case "angenommen": return `Angenommen von ${p.name || "—"} (${p.channel === "portal" ? "im Kundenportal" : "intern eingetragen"}${p.ip ? `, IP ${p.ip}` : ""})${p.note ? `: ${p.note}` : ""}`;
    case "abgelehnt": return `Abgelehnt von ${p.name || "—"} (${p.channel === "portal" ? "im Kundenportal" : "intern eingetragen"}${p.ip ? `, IP ${p.ip}` : ""})${p.note ? `: ${p.note}` : ""}`;
    case "abgelaufen": return "Gültigkeit abgelaufen";
    case "storniert": return `Storniert${p.grund ? `: ${p.grund}` : ""}${by}`;
    case "auftrag": return `Auftrag angelegt: ${p.positionen} Position(en) als Material ${p.created ? "an einem neuen Ticket" : "am Ticket"} erfasst`;
    case "beschaffung": return `Beschaffung Position ${p.position} (${p.name}): ${QUOTE_PROCUREMENT_WORDS[p.von] || p.von} → ${QUOTE_PROCUREMENT_WORDS[p.nach] || p.nach}${by}`;
    default: return `Weiteres Ereignis (${e.kind})`;
  }
}

function quoteItemPayload(it) {
  return { key: it.key, name: it.name, articleNo: it.articleNo || null, description: it.description || "", quantity: it.quantity, unit: it.unit, unitPriceCents: it.unitPriceCents, discountBp: it.discountBp || 0, taxRateBp: it.taxRateBp, optional: !!it.optional };
}

function quoteTotalsHtml(v, selectedOptional) {
  const t = v.totals;
  if (t.netCents == null) return `<p class="muted">Beträge sind ohne das Recht „Stundensätze und Materialpreise sehen“ nicht sichtbar.</p>`;
  return `<table class="data-table quote-totals"><caption class="sr-only">Summen</caption><tbody>
    <tr><th scope="row">Summe netto</th><td class="num">${quoteMoney(t.netCents)}</td></tr>
    ${(t.taxLines || []).map((x) => `<tr><th scope="row">zzgl. USt ${quotePercent(x.rateBp)} auf ${escapeHtml(fmtEuroCents(x.netCents))}</th><td class="num">${quoteMoney(x.taxCents)}</td></tr>`).join("")}
    <tr><th scope="row">Gesamtsumme brutto</th><td class="num"><strong>${quoteMoney(t.grossCents)}</strong></td></tr>
    ${t.optionalNetCents ? `<tr><th scope="row"><span class="muted">Optionale Positionen, nicht enthalten (netto)</span></th><td class="num"><span class="muted">${quoteMoney(t.optionalNetCents)}</span></td></tr>` : ""}
  </tbody></table>`;
}

function quoteItemsHtml(q, editable) {
  const v = q.version;
  const rows = v.items.map((it, i) => `<tr data-row-menu="">
      <td data-label="Pos." class="num">${it.position}</td>
      <td data-label="Bezeichnung">${editable ? `<button type="button" class="row-link" data-qi-edit="${i}">${escapeHtml(it.name)}</button>` : `<strong>${escapeHtml(it.name)}</strong>`}${it.optional ? ` <span class="badge">optional${q.status === "angenommen" ? (q.decided && q.decided.optionalKeys.includes(it.key) ? " · gewählt" : " · nicht gewählt") : ""}</span>` : ""}${it.articleNo ? `<br><span class="muted">Art.-Nr. ${escapeHtml(it.articleNo)}</span>` : ""}${it.description ? `<br><span class="muted">${escapeHtml(it.description)}</span>` : ""}</td>
      <td data-label="Menge" class="num">${escapeHtml(fmtQty(it.quantity))} ${escapeHtml(it.unit)}</td>
      <td data-label="Einzelpreis" class="num">${quoteMoney(it.unitPriceCents)}</td>
      <td data-label="Rabatt" class="num">${it.discountBp ? escapeHtml(quotePercent(it.discountBp)) : "—"}</td>
      <td data-label="USt" class="num">${escapeHtml(quotePercent(it.taxRateBp))}</td>
      <td data-label="Betrag netto" class="num"><strong>${quoteMoney(it.lineNetCents)}</strong></td>
      ${editable ? `<td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für Position ${it.position}`)}<div data-row-actions hidden>
        <button type="button" class="btn btn-secondary btn-sm" data-qi-edit="${i}">Bearbeiten</button>
        <button type="button" class="btn btn-ghost btn-sm" data-qi-up="${i}"${i === 0 ? " disabled" : ""}>Nach oben</button>
        <button type="button" class="btn btn-ghost btn-sm" data-qi-down="${i}"${i === v.items.length - 1 ? " disabled" : ""}>Nach unten</button>
        <button type="button" class="btn btn-ghost btn-sm" data-qi-copy="${i}">Duplizieren</button>
        <button type="button" class="btn btn-danger btn-sm" data-qi-del="${i}">Entfernen</button></div></td>` : ""}
    </tr>`).join("");
  return `${v.items.length
    ? `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Positionen</caption>
        <thead><tr><th scope="col" class="num">Pos.</th><th scope="col">Bezeichnung</th><th scope="col" class="num">Menge</th><th scope="col" class="num">Einzelpreis</th><th scope="col" class="num">Rabatt</th><th scope="col" class="num">USt</th><th scope="col" class="num">Betrag netto</th>${editable ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${rows}</tbody></table></div>`
    : `<div class="empty-state"><h3>Noch keine Positionen</h3><p>${editable ? "Füge Artikel aus dem bisherigen Material oder freie Positionen hinzu." : "Dieses Angebot hat keine Positionen."}</p></div>`}
    ${quoteTotalsHtml(v)}`;
}

function quoteFactsCallouts(q) {
  const out = [];
  if (q.cancelled) out.push(`<p class="callout callout-warn" role="status">✕ Storniert am ${escapeHtml(fmtDate(q.cancelled.at))}${q.cancelled.reason ? `: ${escapeHtml(q.cancelled.reason)}` : ""}.</p>`);
  if (q.decided) {
    out.push(`<p class="callout ${q.status === "angenommen" ? "callout-ok" : "callout-warn"}" role="status">${q.status === "angenommen" ? "✓ Angenommen" : "✕ Abgelehnt"} am ${escapeHtml(fmtDate(q.decided.at))} von <strong>${escapeHtml(q.decided.by || "—")}</strong> ${q.decided.channel === "portal" ? "(im Kundenportal bestätigt" : "(intern eingetragen"}${q.decided.ip ? `, IP ${escapeHtml(q.decided.ip)}` : ""}), Version ${q.decided.version}.${q.decided.note ? ` Anmerkung: ${escapeHtml(q.decided.note)}` : ""}</p>`);
  }
  if (q.status === "angenommen") {
    if (q.orderTicket) out.push(`<p class="callout" role="status">Auftrag: <a href="#/tickets/${q.orderTicket.id}">${escapeHtml(q.orderTicket.label)} · ${escapeHtml(q.orderTicket.title)}</a>. Die Positionen stehen dort als Material und sind noch nicht abgerechnet.</p>`);
    else out.push(`<p class="callout callout-warn" role="alert">! Der Auftrag ist noch nicht angelegt${q.orderError ? ` (${escapeHtml(q.orderError)})` : ""}. Mit „Auftrag anlegen“ wird das Ticket mit dem Material erzeugt.</p>`);
  }
  if (q.mailFailed) out.push(`<p class="callout callout-warn" role="alert">! Die E-Mail mit dem Angebot konnte nicht zugestellt werden. Die Version ist festgeschrieben und die Nummer vergeben; mit „Erneut senden“ versuchst du den Versand noch einmal (auch an eine andere Adresse).</p>`);
  if ((q.status === "versendet" && !q.mailFailed) || q.status === "abgelaufen") out.push(`<p class="callout" role="status">${q.status === "abgelaufen" ? "! " : ""}Version ${q.sentVersion} ${q.sentAt ? `versendet am ${escapeHtml(fmtDate(q.sentAt))}` : "versendet"}${q.sentTo ? ` an ${escapeHtml(q.sentTo)}` : ""}${q.status === "abgelaufen" ? " — die Gültigkeit ist abgelaufen. Mit einer neuen Version kannst du das Angebot erneut senden." : ". Der Kunde kann es im Kundenportal annehmen oder ablehnen (mit Portalzugang), oder du trägst die Antwort selbst ein."}</p>`);
  if (q.status === "entwurf" && q.revisionFrom) out.push(`<p class="callout callout-warn" role="status">! Du überarbeitest ein bereits versendetes Angebot (Version ${q.currentVersion}). Im Kundenportal ist es bis zum erneuten Versand nicht sichtbar. „Überarbeitung verwerfen“ stellt den vorigen Stand wieder her.</p>`);
  return out.join("");
}

// Hinweis „Noch nicht versandfertig“: eigener Platz (#q-problems), damit er nach dem Ändern der Positionen sofort stimmt.
function quoteProblemsHtml(q) {
  if (!(q.version && !q.version.locked && q.status === "entwurf" && q.problems && q.problems.length)) return "";
  return `<p class="callout" role="status">Noch nicht versandfertig: ${q.problems.map(escapeHtml).join("; ")}.</p>`;
}

async function renderQuoteDetail(id, versionParam) {
  await Promise.all([loadCustomers(), loadUsers().catch(() => [])]);
  let q;
  try {
    q = await api(`/api/quotes/${id}${versionParam ? `?version=${encodeURIComponent(versionParam)}` : ""}`);
  } catch (err) {
    setHeader({ crumbs: [SERVICE_DESK_CRUMB, { label: "Angebote", href: "#/angebote" }, { label: "Nicht gefunden" }], title: "Angebot nicht gefunden" });
    view.innerHTML = `<div class="empty-state"><h2>Angebot nicht gefunden</h2><p>${escapeHtml(err.message)}</p><a class="btn btn-ghost" href="#/angebote">Zur Angebotsliste</a></div>`;
    return;
  }
  quoteState = { quote: q };
  const viewingOld = q.version.version !== q.currentVersion;
  const editable = q.editable && !viewingOld && quoteMayEdit();
  const mayEdit = quoteMayEdit();
  const maySend = can("angebote.versenden") && can("preise.sehen");
  const pdfHref = `/api/quotes/${q.id}/pdf?version=${q.version.version}`;
  const pdfViewHref = `${pdfHref}&inline=1`;

  // Kopf: eine Hauptaktion je Zustand, der Rest im Mehr-Menü.
  let primary = null;
  let secondary = null;
  const menu = [];
  const item = (id, label, hint = "") => `<button type="button" class="menu-item" role="menuitem" id="${id}">${escapeHtml(label)}${hint ? `<span class="menu-hint">${escapeHtml(hint)}</span>` : ""}</button>`;
  if (!viewingOld) {
    if (q.status === "entwurf") {
      if (maySend) primary = { id: "hdr-q-send", label: "Versenden …" };
      if (q.revisionFrom && mayEdit) menu.push(item("m-q-discard", "Überarbeitung verwerfen", "vorigen Stand wiederherstellen"));
    } else if (q.status === "versendet") {
      if (q.mailFailed && maySend) {
        primary = { id: "hdr-q-resend", label: "Erneut senden …" };
        if (mayEdit) secondary = { id: "hdr-q-accept", label: "Als angenommen markieren …" };
      } else {
        if (mayEdit) primary = { id: "hdr-q-accept", label: "Als angenommen markieren …" };
        if (mayEdit) secondary = { id: "hdr-q-newversion", label: "Neue Version …" };
      }
      if (mayEdit && q.mailFailed) menu.push(item("m-q-newversion", "Neue Version …"));
      if (mayEdit) menu.push(item("m-q-decline", "Als abgelehnt markieren …"));
      if (maySend && !q.mailFailed) menu.push(item("m-q-resend", "Erneut senden …", "gleiche Version, z. B. als Erinnerung"));
    } else if (q.status === "abgelaufen") {
      if (mayEdit) primary = { id: "hdr-q-newversion", label: "Neue Version …" };
      if (mayEdit) menu.push(item("m-q-accept", "Als angenommen markieren …", "Kunde hat sich nachträglich gemeldet"));
      if (mayEdit) menu.push(item("m-q-decline", "Als abgelehnt markieren …"));
    } else if (q.status === "abgelehnt") {
      if (mayEdit) primary = { id: "hdr-q-newversion", label: "Neue Version …" };
    } else if (q.status === "angenommen") {
      if (q.orderTicket) primary = { id: "hdr-q-order-open", label: "Auftrag öffnen" };
      else if (mayEdit) primary = { id: "hdr-q-order", label: "Auftrag anlegen" };
    }
    if (mayEdit && ["entwurf", "versendet", "abgelaufen", "abgelehnt"].includes(q.status)) menu.push(item("m-q-cancel", "Stornieren …", "Angebot zurückziehen"));
  }
  menu.unshift(`<a class="menu-item" role="menuitem" href="${escapeHtml(pdfViewHref)}" target="_blank" rel="noopener">PDF ansehen<span class="menu-hint">Version ${q.version.version}${q.version.locked ? "" : ", Vorschau"}, neuer Tab</span></a><a class="menu-item" role="menuitem" href="${escapeHtml(pdfHref)}" download>PDF herunterladen<span class="menu-hint">Version ${q.version.version}</span></a>`);
  if (q.ticket) menu.push(`<a class="menu-item" role="menuitem" href="#/tickets/${q.ticket.id}">Ursprungsticket ${escapeHtml(q.ticket.label)}</a>`);
  menu.push(`<a class="menu-item" role="menuitem" href="#/angebote?customer=${q.customerId}">Alle Angebote dieses Kunden</a>`);
  setHeader({
    crumbs: [SERVICE_DESK_CRUMB, { label: "Angebote", href: "#/angebote" }, { label: q.label || q.number || "Angebot" }],
    titleHtml: `${escapeHtml(q.number || q.version.subject || q.label)} <span class="view-title-status">${quoteStatusBadge(q.status)}</span>`,
    title: q.number || `Angebotsentwurf ${q.version.subject || ""}`.trim(),
    after: `<span class="muted">${escapeHtml(q.customerName || "")} · Version ${q.version.version}${q.version.locked ? " (festgeschrieben)" : " (Entwurf)"} · angelegt von ${escapeHtml(q.createdByName || "—")}</span>`,
    primary, secondary, menuHtml: menu.join(""),
  });

  const contactsOptions = `<option value="">— frei eingeben —</option>${(q.contacts || []).map((c) => `<option value="${escapeHtml(c.id)}" ${String(q.version.contactCentralId || "") === c.id ? "selected" : ""}>${escapeHtml(c.name)}${c.email ? ` (${escapeHtml(c.email)})` : ""}</option>`).join("")}`;
  const v = q.version;
  const canSeeTexts = true;
  view.innerHTML = `
    ${viewingOld ? `<p class="callout callout-warn" role="status">Du siehst Version ${v.version} (festgeschrieben, nur lesbar). <a href="#/angebote?id=${q.id}">Zur aktuellen Version ${q.currentVersion}</a></p>` : ""}
    ${quoteFactsCallouts(q)}
    <div id="q-problems">${quoteProblemsHtml(q)}</div>
    <form id="qf" class="stack" novalidate autocomplete="off" data-search-selects>
      <section class="card">
        <h2>Angebot</h2>
        <fieldset class="field-group" ${editable ? "" : "disabled"}>
          <legend class="sr-only">Kopfdaten</legend>
          <div class="form-grid">
            ${field(`<label for="qf-customer">Kunde</label>`, `<input id="qf-customer" value="${escapeHtml(q.customerName || "")}" readonly>`)}
            ${field(`<label for="qf-subject">Betreff <span aria-hidden="true">*</span></label>`, `<input id="qf-subject" maxlength="200" value="${escapeHtml(v.subject)}" placeholder="z. B. Erneuerung der Netzwerkinfrastruktur">`)}
            ${field(`<label for="qf-contact">Ansprechpartner</label>`, `<select id="qf-contact" data-search>${contactsOptions}</select>`)}
            ${field(`<label for="qf-contact-name">Name des Ansprechpartners</label>`, `<input id="qf-contact-name" maxlength="200" value="${escapeHtml(v.contactName || "")}">`)}
            ${field(`<label for="qf-contact-email">E-Mail des Ansprechpartners</label>`, `<input id="qf-contact-email" type="email" maxlength="254" value="${escapeHtml(v.contactEmail || "")}">`)}
            ${field(`<label for="qf-valid">Gültig bis <span aria-hidden="true">*</span></label>`, `<input id="qf-valid" type="date" value="${escapeHtml(v.validUntil || "")}">`)}
          </div>
        </fieldset>
      </section>
      <section class="card">
        <h2>Einleitung und Schlusstext</h2>
        <fieldset class="field-group" ${editable ? "" : "disabled"}>
          <legend class="sr-only">Texte</legend>
          <div class="form-grid">
            ${field(`<label for="qf-intro">Einleitung</label>`, `<textarea id="qf-intro" rows="3" maxlength="4000">${escapeHtml(v.introText || "")}</textarea>`)}
            ${field(`<label for="qf-closing">Schlusstext</label>`, `<textarea id="qf-closing" rows="3" maxlength="4000">${escapeHtml(v.closingText || "")}</textarea>`)}
          </div>
          <p class="hint">Die Texte stehen im PDF und sind für den Kunden bestimmt: bitte in Sie-Form schreiben. Über „Vorlage“ fügst du Textvorlagen ein.</p>
        </fieldset>
        ${editable ? `<div class="actions"><span class="autosave-status" id="qf-status" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span></div><p class="field-error form-error" hidden></p>` : ""}
      </section>
    </form>
    <section class="card" id="qi-card">
      <div class="card-head"><h2>Positionen</h2>${editable ? '<button type="button" class="btn btn-secondary btn-sm" id="qi-add">Position hinzufügen</button>' : ""}</div>
      <div id="qi-body">${quoteItemsHtml(q, editable)}</div>
    </section>
    ${q.status === "angenommen" && q.lines.length ? quoteProcurementCardHtml(q, mayEdit) : ""}
    <section class="card">
      <h2>Versionen</h2>
      <div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Versionen</caption>
        <thead><tr><th scope="col">Version</th><th scope="col">Stand</th><th scope="col">Gültig bis</th><th scope="col" class="num">Brutto</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${q.versions.map((x) => `<tr>
          <td data-label="Version">${x.version === q.currentVersion ? `<strong>Version ${x.version}</strong>` : `Version ${x.version}`}${x.version === v.version ? ' <span class="muted">(angezeigt)</span>' : ""}</td>
          <td data-label="Stand">${x.locked ? `✓ festgeschrieben am ${escapeHtml(fmtDate(x.lockedAt))}` : "– Entwurf"}</td>
          <td data-label="Gültig bis">${x.validUntil ? escapeHtml(fmtDay(x.validUntil)) : "—"}</td>
          <td data-label="Brutto" class="num" data-gross-of="${x.version}">${quoteMoney(x.grossCents)}</td>
          <td data-label="Aktionen">${x.version === q.version.version ? `<span class="muted" aria-current="true">✓ Wird angezeigt</span>` : `<a class="btn btn-ghost btn-sm" href="#/angebote?id=${q.id}${x.version === q.currentVersion ? "" : `&version=${x.version}`}">Ansehen</a>`} ${mayEdit || can("angebote.sehen") ? `<a class="btn btn-ghost btn-sm" href="/api/quotes/${q.id}/pdf?version=${x.version}&inline=1" target="_blank" rel="noopener">PDF ansehen<span class="sr-only"> (Version ${x.version}, neuer Tab)</span></a>` : ""}</td>
        </tr>`).join("")}</tbody></table></div>
    </section>
    <section class="card">
      <h2>Verlauf</h2>
      <ul class="stack quote-events">${q.events.map((e) => `<li><span class="muted">${escapeHtml(fmtDate(e.createdAt))}</span> — ${escapeHtml(quoteEventText(e))}${e.kind === "auftrag" && e.payload.ticketId ? ` <a href="#/tickets/${e.payload.ticketId}">Ticket öffnen</a>` : ""}${(e.kind === "versendet" || e.kind === "erneut_versendet") && e.payload.text ? `<details class="fold"><summary>Kopie der E-Mail (Betreff: ${escapeHtml(e.payload.subject || "")})</summary><div class="fold-body"><p class="ticket-description">${escapeHtml(e.payload.text)}</p>${e.payload.pdf ? `<p class="muted">Anhang: ${escapeHtml(e.payload.pdf.name)} · Prüfsumme ${escapeHtml(String(e.payload.pdf.sha256).slice(0, 16))} …</p>` : ""}</div></details>` : ""}</li>`).join("")}</ul>
    </section>`;

  // Kopfdaten und Texte: automatisch speichern (nur im Entwurf).
  if (editable) wireQuoteForm(q);
  else if (canSeeTexts) view.querySelectorAll("#qf textarea").forEach((t) => (t.readOnly = true));
  wireQuoteItems(q, editable);
  wireQuoteHeader(q);
  wireQuoteProcurement(q);
}

function quoteProcurementCardHtml(q, mayEdit) {
  return `<section class="card" id="qp-card">
    <h2>Beschaffung</h2>
    <p class="muted">Je Position: bestellt und geliefert, optional zu führen. Die Positionen stehen als Material am Auftragsticket.</p>
    <div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Beschaffung je Position</caption>
      <thead><tr><th scope="col" class="num">Pos.</th><th scope="col">Bezeichnung</th><th scope="col">Stand</th></tr></thead>
      <tbody>${q.lines.map((l) => `<tr>
        <td data-label="Pos." class="num">${l.position}</td>
        <td data-label="Bezeichnung">${escapeHtml(l.name)}</td>
        <td data-label="Stand">${mayEdit
          ? `<label class="sr-only" for="qp-${escapeHtml(l.itemKey)}">Beschaffungsstand Position ${l.position}</label><select id="qp-${escapeHtml(l.itemKey)}" data-qp="${escapeHtml(l.itemKey)}">${["offen", "bestellt", "geliefert"].map((s) => `<option value="${s}" ${l.procurement === s ? "selected" : ""}>${QUOTE_PROCUREMENT_WORDS[s]}</option>`).join("")}</select>`
          : escapeHtml(QUOTE_PROCUREMENT_WORDS[l.procurement] || l.procurement)}${l.procurementAt ? ` <span class="muted">seit ${escapeHtml(fmtDate(l.procurementAt))}</span>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>
  </section>`;
}

// --- Verdrahtung -----------------------------------------------------------------------------------------
function readQuoteForm() {
  const val = (id) => document.getElementById(id).value;
  return {
    subject: val("qf-subject").trim(),
    contactCentralId: val("qf-contact") || null,
    contactName: val("qf-contact-name").trim() || null,
    contactEmail: val("qf-contact-email").trim() || null,
    validUntil: val("qf-valid") || null,
    introText: val("qf-intro").trim(),
    closingText: val("qf-closing").trim(),
  };
}

function wireQuoteForm(q) {
  const form = document.getElementById("qf");
  const statusEl = document.getElementById("qf-status");
  const contact = document.getElementById("qf-contact");
  contact.addEventListener("change", () => {
    const c = (q.contacts || []).find((k) => k.id === contact.value);
    if (c) {
      document.getElementById("qf-contact-name").value = c.name;
      document.getElementById("qf-contact-email").value = c.email || "";
    }
  });
  for (const id of ["qf-intro", "qf-closing"]) {
    wireTextTemplateButton(document.getElementById(id), "reply", { buttonLabel: "Angebotstexte", ticket: { customerName: q.customerName, label: q.label || q.number, reporterName: q.version.contactName || "" } });
  }
  wireAutosaveForm(form, {
    statusEl,
    validate: () => {
      const b = readQuoteForm();
      if (b.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.contactEmail)) return "Bitte eine gültige E-Mail-Adresse angeben";
      return "";
    },
    save: async () => {
      await api(`/api/quotes/${q.id}`, { method: "PUT", body: readQuoteForm(), headers: { "X-Autosave": "1" } });
    },
  });
}

async function saveQuoteItems(q, items) {
  const r = await api(`/api/quotes/${q.id}`, { method: "PUT", body: { items: items.map(quoteItemPayload) } });
  q.version.items = r.items;
  q.version.totals = r.totals;
  document.getElementById("qi-body").innerHTML = quoteItemsHtml(q, true);
  wireQuoteItems(q, true);
  // Hinweis und Versionszeile (Brutto) sofort nachziehen, nicht erst nach Neuladen.
  try {
    const fresh = await api(`/api/quotes/${q.id}?version=${q.version.version}`);
    q.problems = fresh.problems;
    const slot = document.getElementById("q-problems");
    if (slot) slot.innerHTML = quoteProblemsHtml(q);
    const cell = view.querySelector(`[data-gross-of="${q.version.version}"]`);
    const row = (fresh.versions || []).find((x) => x.version === q.version.version);
    if (cell && row) cell.innerHTML = quoteMoney(row.grossCents);
  } catch (_) { /* Anzeige bleibt wie sie ist; Neuladen zeigt den Stand */ }
}

function wireQuoteItems(q, editable) {
  if (!editable) return;
  const items = () => q.version.items.map((x) => ({ ...x }));
  const run = async (fn) => { try { await fn(); } catch (err) { stackDialog.error(err.message); } };
  document.getElementById("qi-add")?.addEventListener("click", () => openQuoteItemDialog(q, null, (it) => run(() => saveQuoteItems(q, [...items(), it]))));
  const at = (btn, key) => Number(btn.dataset[key]);
  view.querySelectorAll("[data-qi-edit]").forEach((b) => b.addEventListener("click", () => {
    const i = at(b, "qiEdit");
    openQuoteItemDialog(q, q.version.items[i], (it) => run(() => { const list = items(); list[i] = it; return saveQuoteItems(q, list); }));
  }));
  view.querySelectorAll("[data-qi-up]").forEach((b) => b.addEventListener("click", () => run(() => { const i = at(b, "qiUp"); const list = items(); [list[i - 1], list[i]] = [list[i], list[i - 1]]; return saveQuoteItems(q, list); })));
  view.querySelectorAll("[data-qi-down]").forEach((b) => b.addEventListener("click", () => run(() => { const i = at(b, "qiDown"); const list = items(); [list[i + 1], list[i]] = [list[i], list[i + 1]]; return saveQuoteItems(q, list); })));
  view.querySelectorAll("[data-qi-copy]").forEach((b) => b.addEventListener("click", () => run(() => { const i = at(b, "qiCopy"); const list = items(); list.splice(i + 1, 0, { ...list[i], key: undefined }); return saveQuoteItems(q, list); })));
  view.querySelectorAll("[data-qi-del]").forEach((b) => b.addEventListener("click", async () => {
    const i = at(b, "qiDel");
    const ok = await stackDialog.confirm(`Position ${i + 1} „${q.version.items[i].name}“ aus dem Angebot entfernen?`, { title: "Position entfernen", confirmLabel: "Entfernen", danger: true });
    if (!ok) return;
    run(() => { const list = items(); list.splice(i, 1); return saveQuoteItems(q, list); });
  }));
}

let quoteSuggestTimer = null;
async function openQuoteItemDialog(q, existing, onSave) {
  const it = existing || { quantity: 1, unit: "Stk", taxRateBp: 1900, discountBp: 0, optional: false };
  await loadMaterialSuggestions("");
  const pickable = await loadPickableArticles();
  const overlay = openDialog(`
    <h2>${existing ? "Position bearbeiten" : "Position hinzufügen"}</h2>
    <p class="dialog-subtitle muted">Aus dem Artikelstamm oder dem bisherigen Material übernehmen (Vorschläge beim Tippen) oder frei erfassen.</p>
    <form id="qi-form" class="stack" novalidate>
      ${articlePickerHtml("qi", pickable)}
      ${field(`<label for="qi-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="qi-name" list="qi-suggest" maxlength="200" required value="${escapeHtml(it.name || "")}" placeholder="z. B. Switch 24 Port PoE"><datalist id="qi-suggest">${materialSuggestOptionsHtml()}</datalist>`)}
      ${field(`<label for="qi-article">Artikel-Nr.</label>`, `<input id="qi-article" maxlength="100" value="${escapeHtml(it.articleNo || "")}">`)}
      ${field(`<label for="qi-qty">Menge <span aria-hidden="true">*</span></label>`, `<input id="qi-qty" inputmode="decimal" required value="${it.quantity != null ? String(it.quantity).replace(".", ",") : ""}">`)}
      ${field(`<label for="qi-unit">Einheit</label>`, `<select id="qi-unit">${materialUnitOptionsHtml(it.unit)}</select>`)}
      ${field(`<label for="qi-price">Einzelpreis, netto (€) <span aria-hidden="true">*</span></label>`, `<input id="qi-price" inputmode="decimal" required value="${it.unitPriceCents != null ? centsToEuroInput(it.unitPriceCents) : ""}" placeholder="0,00">`)}
      ${field(`<label for="qi-discount">Rabatt (%)</label>`, `<input id="qi-discount" inputmode="decimal" value="${it.discountBp ? String(it.discountBp / 100).replace(".", ",") : ""}" placeholder="0">`)}
      ${field(`<label for="qi-tax">Umsatzsteuer</label>`, `<select id="qi-tax">${QUOTE_TAX_CHOICES.map(([bp, label]) => `<option value="${bp}" ${it.taxRateBp === bp ? "selected" : ""}>${label}</option>`).join("")}</select>`)}
      ${field(`<label for="qi-desc">Beschreibung (steht im Angebot unter der Bezeichnung)</label>`, `<textarea id="qi-desc" rows="2" maxlength="1000">${escapeHtml(it.description || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="qi-optional" ${it.optional ? "checked" : ""}> Optionale Position: steht im Angebot, zählt aber nur in die Summe, wenn der Kunde sie wählt</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Übernehmen" : "Hinzufügen"}</button></div>
    </form>`);
  wireArticlePicker(overlay, "qi", pickable, { articleNo: "qi-article", name: "qi-name", description: "qi-desc", unit: "qi-unit", price: "qi-price", tax: "qi-tax" });
  const nameInput = overlay.querySelector("#qi-name");
  nameInput.focus();
  nameInput.addEventListener("input", () => {
    clearTimeout(quoteSuggestTimer);
    quoteSuggestTimer = setTimeout(async () => {
      await loadMaterialSuggestions(nameInput.value);
      if (!overlay.isConnected) return;
      const dl = overlay.querySelector("#qi-suggest");
      if (dl) dl.innerHTML = materialSuggestOptionsHtml();
      const exact = materialSuggestCache.find((s) => s.name === nameInput.value);
      if (exact) {
        const article = overlay.querySelector("#qi-article");
        const unit = overlay.querySelector("#qi-unit");
        const price = overlay.querySelector("#qi-price");
        if (article && !article.value && exact.articleNo) article.value = exact.articleNo;
        if (unit && exact.unit) unit.value = exact.unit;
        if (price && !price.value && exact.unitPriceCents != null) price.value = centsToEuroInput(exact.unitPriceCents);
      }
    }, 200);
  });
  wireDialogForm(overlay, "#qi-form", async () => {
    const name = nameInput.value.trim();
    if (!name) { stackDialog.fieldError(overlay, "Bezeichnung erforderlich"); return; }
    const quantity = parseGermanNumber(overlay.querySelector("#qi-qty").value);
    if (quantity == null || quantity <= 0) { stackDialog.fieldError(overlay, "Menge muss größer als 0 sein"); return; }
    const price = parseEuroToCents(overlay.querySelector("#qi-price").value);
    if (price.error) { stackDialog.fieldError(overlay, price.error); return; }
    if (price.value == null) { stackDialog.fieldError(overlay, "Bitte einen Einzelpreis angeben (0,00 für inklusive Leistungen)"); return; }
    const discountRaw = overlay.querySelector("#qi-discount").value.trim();
    const discount = discountRaw ? parseGermanNumber(discountRaw) : 0;
    if (discount == null || discount < 0 || discount > 100) { stackDialog.fieldError(overlay, "Rabatt muss zwischen 0 und 100 % liegen"); return; }
    overlay.remove();
    onSave({
      key: it.key, name, articleNo: overlay.querySelector("#qi-article").value.trim() || null, description: overlay.querySelector("#qi-desc").value.trim(),
      quantity, unit: overlay.querySelector("#qi-unit").value, unitPriceCents: price.value, discountBp: Math.round(discount * 100),
      taxRateBp: Number(overlay.querySelector("#qi-tax").value), optional: overlay.querySelector("#qi-optional").checked,
    });
  });
}

function wireQuoteProcurement(q) {
  view.querySelectorAll("[data-qp]").forEach((sel) => sel.addEventListener("change", async () => {
    try {
      await api(`/api/quotes/${q.id}/procurement`, { method: "PUT", body: { itemKey: sel.dataset.qp, status: sel.value } });
      flash("Beschaffungsstand gespeichert.");
    } catch (err) {
      stackDialog.error(err.message);
      render();
    }
  }));
}

function wireQuoteHeader(q) {
  const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
  const act = (fn) => async () => { try { await fn(); } catch (err) { stackDialog.error(err.message); } };
  on("hdr-q-send", () => openQuoteSendDialog(q, false));
  on("m-q-resend", () => openQuoteSendDialog(q, true));
  on("hdr-q-resend", () => openQuoteSendDialog(q, true));
  on("hdr-q-accept", () => openQuoteDecisionDialog(q, "annehmen"));
  on("m-q-accept", () => openQuoteDecisionDialog(q, "annehmen"));
  on("m-q-decline", () => openQuoteDecisionDialog(q, "ablehnen"));
  on("hdr-q-order-open", () => navigate(`#/tickets/${q.orderTicket.id}`));
  on("hdr-q-order", act(async () => {
    const r = await api(`/api/quotes/${q.id}/order`, { method: "POST" });
    flash(r.already ? "Der Auftrag war schon angelegt." : "Auftrag angelegt.");
    render();
  }));
  const newVersion = act(async () => {
    const ok = await stackDialog.confirm(q.status === "versendet"
      ? "Eine neue Version anlegen? Das versendete Angebot bleibt lesbar, ist im Kundenportal aber nicht mehr sichtbar, bis du die neue Version versendest."
      : "Eine neue Version aus dem letzten Stand anlegen? Die alte Version bleibt lesbar.", { title: "Neue Version", confirmLabel: "Neue Version anlegen" });
    if (!ok) return;
    await api(`/api/quotes/${q.id}/new-version`, { method: "POST" });
    flash("Neue Version angelegt.");
    navigate(`#/angebote?id=${q.id}`);
  });
  on("hdr-q-newversion", newVersion);
  on("m-q-newversion", newVersion);
  on("m-q-discard", act(async () => {
    const ok = await stackDialog.confirm("Die Überarbeitung verwerfen? Der vorige Stand des Angebots wird wiederhergestellt.", { title: "Überarbeitung verwerfen", confirmLabel: "Verwerfen", danger: true });
    if (!ok) return;
    await api(`/api/quotes/${q.id}/revision`, { method: "DELETE" });
    flash("Überarbeitung verworfen.");
    navigate(`#/angebote?id=${q.id}`);
  }));
  on("m-q-cancel", act(async () => {
    const reason = await stackDialog.prompt(`${q.number ? `Angebot ${q.number}` : "Diesen Angebotsentwurf"} stornieren? Es wird zurückgezogen und lässt sich nicht mehr annehmen. Grund (optional):`, { value: "", title: "Angebot stornieren", confirmLabel: "Stornieren", required: false });
    if (reason === null) return;
    await api(`/api/quotes/${q.id}/cancel`, { method: "POST", body: { reason } });
    flash("Angebot storniert.");
    render();
  }));
}

// --- Versand mit Rückfrage ----------------------------------------------------------------------------------
async function openQuoteSendDialog(q, resend) {
  let prev;
  try {
    prev = await api(`/api/quotes/${q.id}/mail-preview`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  const blocked = prev.problems.length > 0 || !prev.mailAvailable;
  const overlay = openDialog(`
    <h2>${resend ? "Angebot erneut senden" : "Angebot versenden"}</h2>
    <p class="dialog-subtitle muted">${resend ? `Version ${prev.version} geht noch einmal an den Ansprechpartner.` : `Mit dem Versand wird Version ${prev.version} festgeschrieben. Danach ist jede Änderung eine neue Version.`}</p>
    ${prev.problems.length ? `<p class="callout callout-warn" role="alert">! Noch nicht versandfertig: ${prev.problems.map(escapeHtml).join("; ")}.</p>` : ""}
    ${prev.mailAvailable ? "" : `<p class="callout callout-warn" role="alert">! Es ist kein E-Mail-Versand eingerichtet (Einstellungen → E-Mail).</p>`}
    <form id="qs-form" class="stack" novalidate>
      ${field(`<label for="qs-to">An <span aria-hidden="true">*</span></label>`, `<input id="qs-to" type="email" required maxlength="254" value="${escapeHtml(prev.to)}" placeholder="ansprechpartner@kunde.example">`)}
      ${field(`<label for="qs-subject">Betreff <span aria-hidden="true">*</span></label>`, `<input id="qs-subject" required maxlength="200" value="${escapeHtml(prev.subject)}">`)}
      ${field(`<label for="qs-text">Text <span aria-hidden="true">*</span></label>`, `<textarea id="qs-text" rows="11" required maxlength="10000">${escapeHtml(prev.text)}</textarea>`, prev.signature ? `<span class="hint">Deine Signatur aus den Einstellungen wird darunter angehängt.</span>` : "")}
      ${prev.numberPending ? `<p class="callout" role="note">Die Angebotsnummer wird erst beim Versand vergeben. Der Platzhalter <span class="mono">${escapeHtml(prev.numberToken)}</span> in Betreff, Text und Dateiname wird dann durch sie ersetzt.</p>` : ""}
      <p class="muted">Anhang: <strong>${escapeHtml(prev.pdfName)}</strong> (PDF im Firmen-Layout)${prev.portalLink ? " · Der Text enthält den Link zum Kundenportal." : ""} Der Text und die Mail bleiben als Kopie im Verlauf des Angebots.</p>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary"${blocked ? " disabled" : ""}>Senden …</button></div>
    </form>`);
  wireTextTemplateButton(overlay.querySelector("#qs-text"), "reply", { buttonLabel: "Angebotstexte", ticket: { customerName: q.customerName, label: q.label || q.number, reporterName: q.version.contactName || "" } });
  wireDialogForm(overlay, "#qs-form", async () => {
    const to = overlay.querySelector("#qs-to").value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { stackDialog.fieldError(overlay, "Bitte eine gültige E-Mail-Adresse angeben"); return; }
    const subject = overlay.querySelector("#qs-subject").value.trim();
    const text = overlay.querySelector("#qs-text").value.trim();
    if (!subject || !text) { stackDialog.fieldError(overlay, "Betreff und Text sind erforderlich"); return; }
    const ok = await stackDialog.confirm(`${q.number ? `Angebot ${q.number}` : "Das Angebot"} jetzt an ${to} senden?${resend ? "" : " Version " + prev.version + " wird dabei festgeschrieben."}`, { title: "Angebot senden", confirmLabel: "Jetzt senden" });
    if (!ok) return;
    stackDialog.clearFieldError(overlay);
    try {
      await api(`/api/quotes/${q.id}/send`, { method: "POST", body: { confirm: true, to, subject, text } });
    } catch (err) {
      // Festgeschrieben, aber Mail nicht zugestellt (502 mit Angebotsstatus): der Zustand hat sich
      // geändert, ein zweites „Senden" aus diesem Dialog wäre falsch. Dialog zu, Seite neu, Meldung
      // des Servers als Warnung; „Erneut senden" steht dann im Kopf bereit.
      if (err.data && err.data.mailFailed) {
        overlay.remove();
        stackDialog.warn(err.message);
        await render();
        return;
      }
      // Sonst ist nichts passiert: Fehler steht im Dialog (aktuelle Meldung, Eingaben bleiben).
      stackDialog.fieldError(overlay, err.message);
      return;
    }
    overlay.remove();
    flash(resend ? "Angebot erneut gesendet." : `Angebot an ${to} gesendet.`);
    render();
  });
}

// --- Annahme / Ablehnung eintragen -----------------------------------------------------------------------------
function openQuoteDecisionDialog(q, action) {
  const accept = action === "annehmen";
  const optionals = q.version.items.filter((i) => i.optional);
  const overlay = openDialog(`
    <h2>${accept ? "Als angenommen markieren" : "Als abgelehnt markieren"}</h2>
    <p class="dialog-subtitle muted">${accept ? "Trage ein, dass der Kunde das Angebot außerhalb des Portals angenommen hat (z. B. telefonisch oder per Mail). Daraus entsteht der Auftrag: die Positionen werden als Material am Ticket erfasst, noch nicht abgerechnet." : "Trage ein, dass der Kunde das Angebot abgelehnt hat. Es lässt sich danach nur als neue Version wieder anbieten."}</p>
    <form id="qd-form" class="stack" novalidate>
      ${field(`<label for="qd-name">Wer hat geantwortet? <span aria-hidden="true">*</span></label>`, `<input id="qd-name" required maxlength="200" value="${escapeHtml(q.version.contactName || "")}" placeholder="Name des Ansprechpartners">`)}
      ${accept && optionals.length ? `<fieldset class="field-group"><legend>Gewählte optionale Positionen</legend>${optionals.map((o) => `<label class="check"><input type="checkbox" data-qd-optional="${escapeHtml(o.key)}"> ${escapeHtml(o.name)} (${escapeHtml(fmtEuroCents(o.lineNetCents) || "")} netto)</label>`).join("")}</fieldset>` : ""}
      ${field(`<label for="qd-note">Anmerkung</label>`, `<textarea id="qd-note" rows="2" maxlength="1000" placeholder="z. B. telefonisch zugesagt am ${escapeHtml(fmtDay(todayIso()))}"></textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn ${accept ? "btn-primary" : "btn-danger"}">${accept ? "Als angenommen markieren" : "Als abgelehnt markieren"}</button></div>
    </form>`);
  overlay.querySelector("#qd-name").focus();
  wireDialogForm(overlay, "#qd-form", async () => {
    const name = overlay.querySelector("#qd-name").value.trim();
    if (!name) { stackDialog.fieldError(overlay, "Bitte den Namen angeben"); return; }
    const optionalKeys = [...overlay.querySelectorAll("[data-qd-optional]")].filter((c) => c.checked).map((c) => c.dataset.qdOptional);
    const r = await api(`/api/quotes/${q.id}/decision`, { method: "POST", body: { action, name, note: overlay.querySelector("#qd-note").value.trim(), optionalKeys, version: q.sentVersion } });
    overlay.remove();
    if (accept && r.orderError) stackDialog.warn(`Das Angebot ist als angenommen markiert, der Auftrag konnte aber nicht angelegt werden: ${r.orderError}. Über „Auftrag anlegen“ kannst du es wiederholen.`);
    else flash(accept ? "Als angenommen markiert, Auftrag angelegt." : "Als abgelehnt markiert.");
    render();
  });
}
