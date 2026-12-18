// customers — Bausteine der Tiefe-Runde 2026-09-26 für Kundenakte, Papierkorb, Import und Abgleich:
// Ansprechpartner mit Rollen, Abrechnungsstamm, Änderungsprotokoll mit Feld-Diff und Filter,
// Kontakt-Zusammenführung, Papierkorb der Ansprechpartner, CSV für Ansprechpartner.
//
// Wird VOR app.js geladen. Die Funktionen hier nutzen Helfer aus app.js (escapeHtml, api, field,
// stackDialog (shared/dialog.js), fmtDate, fmtDay, me, meta, can, render …) erst beim Aufruf — beide
// Dateien sind klassische Skripte im selben globalen Bereich, keine Module.

const ROLE_FALLBACK = { entscheider: "Entscheider", technik: "Technik", buchhaltung: "Buchhaltung", notfall: "Notfall" };
const CHANNEL_FALLBACK = { email: "E-Mail", telefon: "Telefon", mobil: "Mobil", teams: "Teams", portal: "Kundenportal" };
const roleLabels = () => meta.contactRoles || ROLE_FALLBACK;
const channelLabels = () => meta.contactChannels || CHANNEL_FALLBACK;
const ability = (key) => !!(me.isAdmin || (me.abilities && me.abilities[key]));
const EMPTY = '<span class="is-empty">—</span>';

// --- Ansprechpartner: Rollen, Kanal, Erreichbarkeit --------------------------------------------------
// Rollen für die kompakte Liste (Etikett mit Wort, nie nur Farbe): EIN Etikett für die Hauptkontakt-Rollen („✓ Hauptkontakt:
// Technik, Buchhaltung"), die übrigen Rollen als schlichter Text — so bleibt die Zeile eine Zeile.
// „ok ist leise“ (Playbook 5): gesunde Zustände als gedämpfter Text „✓ …“ ohne Pille, Pille nur für Abweichungen.
const okText = (text) => `<span class="st-text st-ok is-quiet">✓ ${escapeHtml(text)}</span>`;
const offText = (text) => `<span class="st-text st-none">– ${escapeHtml(text)}</span>`;

function contactRolesCompactHtml(k) {
  const labels = roleLabels();
  const main = (k.mainRoles || []).map((r) => labels[r] || r);
  const rest = (k.roles || []).filter((r) => !(k.mainRoles || []).includes(r)).map((r) => labels[r] || r);
  const parts = [];
  if (k.isPrimary) parts.push('<span class="badge st-ok">✓ Hauptkontakt</span>');
  if (main.length) parts.push(`<span class="badge badge-info">✓ ${k.isPrimary ? "" : "Hauptkontakt: "}${escapeHtml(main.join(", "))}</span>`);
  if (rest.length) parts.push(`<span class="muted small">${escapeHtml(rest.join(", "))}</span>`);
  return parts.length ? `<span class="cluster contact-roles">${parts.join("")}</span>` : EMPTY;
}

// Eine Zeile Erreichbarkeit für die kompakte Liste: E-Mail · Telefon · Mobil. Der bevorzugte Kanal
// und die Erreichbarkeitszeiten stehen als Tooltip dabei und vollständig im Dialog.
function telHref(raw) {
  let c = String(raw || "").replace(/\(\s*0\s*\)/g, "").replace(/[^\d+]/g, "");
  if (c.startsWith("00")) c = "+" + c.slice(2);
  return `tel:${c}`;
}
function contactLineHtml(k) {
  const parts = [];
  if (k.email) parts.push(`<a href="mailto:${escapeHtml(k.email)}">${escapeHtml(k.email)}</a>`);
  // tel:-Links: der 3CX-Client (oder ein anderes Telefonprogramm) übernimmt den Anruf.
  if (k.phone) parts.push(`<a class="mono nowrap" href="${escapeHtml(telHref(k.phone))}">${escapeHtml(k.phone)}</a>`);
  if (k.mobile) parts.push(`<a class="mono nowrap" href="${escapeHtml(telHref(k.mobile))}">${escapeHtml(k.mobile)}</a>`);
  if (!parts.length) return '<span class="is-empty">keine Kontaktdaten</span>';
  const reach = [];
  if (k.preferredChannel) reach.push(`bevorzugt: ${channelLabels()[k.preferredChannel] || k.preferredChannel}`);
  if (k.availability) reach.push(`erreichbar: ${k.availability}`);
  return `<span class="contact-line"${reach.length ? ` title="${escapeHtml(reach.join(" · "))}"` : ""}>${parts.join(" · ")}</span>`;
}

function contactFormExtrasHtml(k) {
  const labels = roleLabels();
  const roles = new Set(k.roles || []);
  const main = new Set(k.mainRoles || []);
  return `
    <fieldset class="field role-set">
      <legend class="field-label">Rollen</legend>
      <div class="cluster">${Object.entries(labels).map(([v, l]) => `<label class="check"><input type="checkbox" class="kf-role" value="${v}" ${roles.has(v) ? "checked" : ""}> ${escapeHtml(l)}</label>`).join("")}</div>
    </fieldset>
    <fieldset class="field role-set">
      <legend class="field-label">Hauptkontakt für</legend>
      <div class="cluster">${Object.entries(labels).map(([v, l]) => `<label class="check"><input type="checkbox" class="kf-main" value="${v}" ${main.has(v) ? "checked" : ""}> ${escapeHtml(l)}</label>`).join("")}</div>
      <span class="hint">Je Rolle gibt es beim Kunden genau einen Hauptkontakt — wer ihn übernimmt, nimmt ihn dem bisherigen ab.</span>
    </fieldset>
    <div class="field-row">
      ${field(`<label for="kf-channel">Bevorzugter Kanal</label>`, `<select id="kf-channel"><option value="">— keine Angabe —</option>${Object.entries(channelLabels()).map(([v, l]) => `<option value="${v}" ${k.preferredChannel === v ? "selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>`)}
      ${field(`<label for="kf-availability">Erreichbarkeit</label>`, `<input id="kf-availability" maxlength="120" value="${escapeHtml(k.availability || "")}" placeholder="Mo–Fr 8–12 Uhr">`)}
    </div>`;
}
// Hauptkontakt für eine Rolle setzt die Rolle voraus: Häkchen wandern mit.
function wireContactFormExtras(overlay) {
  overlay.querySelectorAll(".kf-main").forEach((box) => box.addEventListener("change", () => {
    if (!box.checked) return;
    const role = overlay.querySelector(`.kf-role[value="${box.value}"]`);
    if (role) role.checked = true;
  }));
  overlay.querySelectorAll(".kf-role").forEach((box) => box.addEventListener("change", () => {
    if (box.checked) return;
    const main = overlay.querySelector(`.kf-main[value="${box.value}"]`);
    if (main) main.checked = false;
  }));
}
function readContactFormExtras(overlay) {
  const picked = (sel) => [...overlay.querySelectorAll(sel)].filter((b) => b.checked).map((b) => b.value);
  return {
    roles: picked(".kf-role"),
    mainRoles: picked(".kf-main"),
    preferredChannel: overlay.querySelector("#kf-channel").value,
    availability: overlay.querySelector("#kf-availability").value,
  };
}

// Zusätzliche Einträge im Zeilenmenü eines Ansprechpartners (shared/row-menu.js macht aus jedem
// Knopf in [data-row-actions] einen Menüeintrag).
function contactRowActionsHtml(k, contacts) {
  const out = [];
  if (can("customers.kontakte") && contacts.length > 1) out.push(`<button type="button" class="btn btn-ghost btn-sm contact-merge" data-id="${escapeHtml(k.id)}">Zusammenführen mit …</button>`);
  if (can("customers.auskunft")) out.push(`<button type="button" class="btn btn-ghost btn-sm contact-auskunft" data-id="${escapeHtml(k.id)}">Datenauskunft (DSGVO) herunterladen</button>`);
  return out.join("");
}
function wireContactRowActions(root, customer, contacts) {
  root.querySelectorAll(".contact-merge").forEach((b) => b.addEventListener("click", () => {
    const source = contacts.find((k) => k.id === b.dataset.id);
    if (source) openContactMergeDialog(source, contacts);
  }));
  root.querySelectorAll(".contact-auskunft").forEach((b) => b.addEventListener("click", () => downloadAuskunft(b.dataset.id)));
}
async function downloadAuskunft(contactId) {
  try {
    let res;
    try {
      res = await fetch(`/api/contacts/${encodeURIComponent(contactId)}/auskunft`);
    } catch (e) {
      throw new Error(friendlyFetchError(e));
    }
    if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `auskunft-${contactId}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    stackDialog.notice("Die Auskunft wurde heruntergeladen und im Änderungsprotokoll vermerkt.");
  } catch (err) {
    stackDialog.error(err.message);
  }
}

async function openContactMergeDialog(source, contacts) {
  const others = contacts.filter((k) => k.id !== source.id);
  const overlay = stackDialog.open(`
    <h2>Ansprechpartner zusammenführen</h2>
    <p class="muted">„${escapeHtml(source.name)}“ geht im gewählten Ansprechpartner auf. Das Ziel behält seine Angaben; leere Felder werden aus der Quelle gefüllt, Rollen vereinigt. Der Portalzugang wird der <strong>engere</strong> der beiden. Die Quelle kommt danach in den Papierkorb und wird nach der Frist anonymisiert; Verweise in Tickets zeigen aufs Ziel. Abweichende Werte der Quelle stehen im Protokoll des Ziels.</p>
    <form id="cmerge-form" class="stack">
      ${field(`<label for="cm-target">Ziel <span aria-hidden="true">*</span></label>`, `<select id="cm-target" required><option value="">— Ziel wählen —</option>${others.map((k) => `<option value="${escapeHtml(k.id)}">${escapeHtml(k.name)}${k.email ? ` (${escapeHtml(k.email)})` : ""}</option>`).join("")}</select>`)}
      <div id="cm-preview"></div>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="cm-submit" disabled>Zusammenführen</button>
      </div>
    </form>`);
  const target = overlay.querySelector("#cm-target");
  const preview = overlay.querySelector("#cm-preview");
  const submit = overlay.querySelector("#cm-submit");
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  const accessLabels = { none: "kein Zugang", own: "eigene Tickets", all: "alle Tickets" };
  target.addEventListener("change", async () => {
    submit.disabled = true;
    preview.innerHTML = "";
    if (!target.value) return;
    try {
      const p = (await api(`/api/contacts/${encodeURIComponent(source.id)}/merge-preview`, { method: "POST", body: { targetId: target.value } })).preview;
      const labels = roleLabels();
      preview.innerHTML = `<div class="callout"><strong>Was passiert:</strong><ul class="plain-list">
        <li>${p.fieldsFilled.length ? `Leere Felder des Ziels gefüllt: ${p.fieldsFilled.map((f) => escapeHtml(f.label)).join(", ")}` : "Keine leeren Felder zu füllen"}</li>
        ${p.conflicts.length ? `<li>Abweichend, das Ziel behält seinen Wert: ${p.conflicts.map((f) => `${escapeHtml(f.label)} („${escapeHtml(String(f.kept))}“ statt „${escapeHtml(String(f.dropped))}“)`).join(", ")}</li>` : ""}
        <li>${p.rolesAdded.length ? `Rollen ergänzt: ${p.rolesAdded.map((r) => escapeHtml(labels[r] || r)).join(", ")}` : "Keine neuen Rollen"}</li>
        <li>Portalzugang danach: <strong>${escapeHtml(accessLabels[p.portalAccess.result])}</strong> (Quelle: ${escapeHtml(accessLabels[p.portalAccess.source])}, Ziel: ${escapeHtml(accessLabels[p.portalAccess.target])})</li>
        ${p.primary ? "<li>Das Ziel ist danach Hauptkontakt</li>" : ""}
      </ul></div>`;
      submit.disabled = false;
      stackDialog.clearFieldError(overlay);
    } catch (err) {
      stackDialog.fieldError(overlay, err.message, "cm-target");
    }
  });
  overlay.querySelector("#cmerge-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!target.value) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(source.id)}/merge`, { method: "POST", body: { targetId: target.value } });
      overlay.close();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Abrechnungsstamm ----------------------------------------------------------------------------------
// Steuerfall (Re-Audit R2, R-C1) — gleiche Werte wie customers/lib/validate.js VAT_TREATMENTS.
const VAT_TREATMENT_TEXT = {
  inland: "Inland (19 % / 7 % nach Vertrag)",
  eu_reverse_charge: "EU-Ausland, Reverse Charge (0 %, USt-ID nötig)",
  drittland: "Drittland (0 %, nicht steuerbar)",
};
function billingCardHtml(c) {
  const b = c.billing || {};
  const editable = ability("abrechnung") && !c.purgedAt;
  const address = b.addressDiffers
    ? [b.billingName, b.billingStreet, [b.billingZip, b.billingCity].filter(Boolean).join(" "), b.billingCountry].filter(Boolean).map(escapeHtml).join("<br>")
    : '<span class="muted">wie Firmenanschrift</span>';
  const facts = [
    ["Debitorennummer", b.debtorNumber ? `<span class="mono">${escapeHtml(b.debtorNumber)}</span>` : EMPTY],
    ["DATEV-Debitorenkonto", b.datevAccount ? `<span class="mono">${escapeHtml(b.datevAccount)}</span>` : EMPTY],
    ["USt-ID", b.vatId ? `<span class="mono">${escapeHtml(b.vatId)}</span>` : EMPTY],
    ["Steuerfall", escapeHtml(VAT_TREATMENT_TEXT[b.vatTreatment || "inland"] || b.vatTreatment)],
    ["Zahlungsziel", b.paymentTermsDays != null ? (b.paymentTermsDays === 1 ? "1 Tag" : `${b.paymentTermsDays} Tage`) :'<span class="muted">Standard der Exportvorlage</span>'],
    ["Rechnungsanschrift", address],
    ["Rechnungs-E-Mail", b.billingEmail ? `<a href="mailto:${escapeHtml(b.billingEmail)}">${escapeHtml(b.billingEmail)}</a>` : EMPTY],
    ["lexoffice-Kontakt", b.lexofficeId ? `<span class="mono">${escapeHtml(b.lexofficeId)}</span>` : EMPTY],
    ["sevDesk-Kontakt", b.sevdeskId ? `<span class="mono">${escapeHtml(b.sevdeskId)}</span>` : EMPTY],
  ];
  return `<section class="card" data-fold="billing">
      <div class="card-head"><h2>Abrechnung</h2>${editable ? '<button type="button" class="btn btn-ghost btn-sm no-print" id="billing-btn">Bearbeiten</button>' : ""}</div>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
      <p class="muted small">Der Service Desk nimmt diese Angaben beim Festschreiben eines Abrechnungslaufs: DATEV-Konto bzw. Debitorennummer statt Kundennummer, die lexoffice-/sevDesk-Kontakt-Id ohne Suche, das Zahlungsziel vor dem der Vorlage.${editable ? "" : " Ändern darf, wer das Recht „Abrechnungsstamm bearbeiten“ hat."}</p>
    </section>`;
}

function openBillingDialog(c) {
  const b = c.billing || {};
  const v = (x) => escapeHtml(x == null ? "" : String(x));
  const overlay = stackDialog.open(`
    <h2>Abrechnung von ${escapeHtml(c.name)}</h2>
    <form id="billing-form" class="stack">
      <div class="field-row">
        ${field(`<label for="bf-debtor">Debitorennummer</label>`, `<input id="bf-debtor" maxlength="20" value="${v(b.debtorNumber)}" autocomplete="off">`, '<span class="hint">Eindeutig je Kunde.</span>')}
        ${field(`<label for="bf-datev">DATEV-Debitorenkonto</label>`, `<input id="bf-datev" maxlength="9" inputmode="numeric" value="${v(b.datevAccount)}" autocomplete="off">`, '<span class="hint">4–9 Ziffern, Länge wie in der DATEV-Vorlage.</span>')}
      </div>
      ${field(`<label for="bf-vat">Steuerfall</label>`, `<select id="bf-vat">${Object.entries(VAT_TREATMENT_TEXT).map(([k, l]) => `<option value="${k}"${(b.vatTreatment || "inland") === k ? " selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>`, '<span class="hint">EU-Ausland nur mit der USt-ID eines anderen EU-Staats in den Stammdaten; die Abrechnung setzt dann 0 % mit Hinweistext.</span>')}
      <div class="field-row">
        ${field(`<label for="bf-terms">Zahlungsziel (Tage)</label>`, `<input id="bf-terms" type="number" min="0" max="365" step="1" value="${v(b.paymentTermsDays)}">`, '<span class="hint">Leer = Standard der Exportvorlage.</span>')}
        ${field(`<label for="bf-email">Rechnungs-E-Mail</label>`, `<input id="bf-email" type="email" maxlength="254" value="${v(b.billingEmail)}">`)}
      </div>
      <fieldset class="field-group is-full">
        <legend>Abweichende Rechnungsanschrift</legend>
        ${field(`<label for="bf-name">Rechnungsempfänger</label>`, `<input id="bf-name" maxlength="160" value="${v(b.billingName)}">`)}
        ${field(`<label for="bf-street">Straße</label>`, `<input id="bf-street" maxlength="120" value="${v(b.billingStreet)}">`)}
        <div class="field-row">
          ${field(`<label for="bf-zip">PLZ</label>`, `<input id="bf-zip" maxlength="20" value="${v(b.billingZip)}">`)}
          ${field(`<label for="bf-city">Ort</label>`, `<input id="bf-city" maxlength="80" value="${v(b.billingCity)}">`)}
          ${field(`<label for="bf-country">Land</label>`, `<input id="bf-country" maxlength="60" value="${v(b.billingCountry)}">`)}
        </div>
        <span class="hint">Leer lassen, wenn die Rechnung an die Firmenanschrift geht.</span>
      </fieldset>
      <fieldset class="field-group is-full">
        <legend>Kontakt im Buchhaltungssystem</legend>
        <div class="field-row">
          ${field(`<label for="bf-lex">lexoffice-Kontakt-Id</label>`, `<input id="bf-lex" maxlength="80" value="${v(b.lexofficeId)}" autocomplete="off">`)}
          ${field(`<label for="bf-sev">sevDesk-Kontakt-Id</label>`, `<input id="bf-sev" maxlength="80" value="${v(b.sevdeskId)}" autocomplete="off">`)}
        </div>
        <span class="hint">Ohne Id sucht die Übertragung den Kontakt über die Kundennummer.</span>
      </fieldset>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#billing-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = (id) => overlay.querySelector(id).value;
    const body = {
      debtorNumber: val("#bf-debtor"), datevAccount: val("#bf-datev"), paymentTermsDays: val("#bf-terms"), billingEmail: val("#bf-email"),
      billingName: val("#bf-name"), billingStreet: val("#bf-street"), billingZip: val("#bf-zip"), billingCity: val("#bf-city"), billingCountry: val("#bf-country"),
      lexofficeId: val("#bf-lex"), sevdeskId: val("#bf-sev"), vatTreatment: val("#bf-vat"),
    };
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}/billing`, { method: "PUT", body });
      overlay.close();
      render();
    } catch (err) {
      // Doppelte Nummer: die Meldung nennt das Feld (Debitorennummer / DATEV-Debitorenkonto).
      stackDialog.fieldError(overlay, err.message, /^DATEV/i.test(err.message) ? "bf-datev" : /^Debitor/i.test(err.message) ? "bf-debtor" : undefined);
    }
  });
}

// --- Automatik (Paket P7 auto-vorgaenge) --------------------------------------------------------------
// Zwei Kundenschalter, Vorgabe an. Zustand immer als Zeichen UND Wort; Schalter nur mit dem Recht
// „Kunden bearbeiten“ (dasselbe Recht verlangt der Server für PUT …/automation).
const AUTOMATION_ROWS = [
  { key: "autoTickets", id: "auto-tickets", label: "Automatische Vorgänge aus Störungen und Alarmen",
    hint: "Störungen aus dem Monitoring und Alarme aus dem RMM legen für diesen Kunden selbst ein Ticket an." },
  { key: "autoResolve", id: "auto-resolve", label: "Automatisch schließen bei Entwarnung",
    hint: "Erholen sich alle Alarme eines Alarm-Tickets, löst der Service Desk das Ticket selbst. „Zustand unbekannt“ zählt nie als Entwarnung." },
];
function automationCardHtml(c) {
  const a = c.automation || {};
  const editable = can("customers.bearbeiten");
  const rows = AUTOMATION_ROWS.map((r) => {
    const on = a[r.key] !== false;
    const state = on ? okText("an") : offText("aus");
    const head = editable
      ? `<label class="switch-line"><input type="checkbox" role="switch" id="${r.id}" data-automation="${r.key}"${on ? " checked" : ""}> ${escapeHtml(r.label)}</label>`
      : `<span class="field-label">${escapeHtml(r.label)}</span>`;
    return `<div class="field">${head}<div class="cluster">${state}<span class="hint">${escapeHtml(r.hint)}</span></div></div>`;
  }).join("");
  return `<section class="card" data-fold="automation">
      <div class="card-head"><h2>Automatik</h2></div>
      ${rows}
      <p class="muted small">Gilt für jeden Check im RMM und jeden Monitor dieses Kunden, der auf „Kundenvorgabe“ steht. Dort lässt sich je Check bzw. Monitor auch „immer“ oder „nie“ festlegen.${editable ? "" : " Ändern darf, wer das Recht „Kunden bearbeiten“ hat."}</p>
    </section>`;
}

function wireAutomationCard(c) {
  document.querySelectorAll("[data-automation]").forEach((input) => input.addEventListener("change", async () => {
    const value = input.checked;
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}/automation`, { method: "PUT", body: { [input.dataset.automation]: value } });
      render();
    } catch (err) {
      input.checked = !value;
      stackDialog.error(err.message);
    }
  }));
}

// --- Änderungsprotokoll mit Filter und Feld-Diff -------------------------------------------------------
function changeLogFoldHtml(data) {
  const kinds = meta.changeKinds || {};
  const contacts = data.contacts || [];
  return `<details class="fold" id="changes-fold">
    <summary>Änderungsprotokoll <span class="fold-count" id="changes-count">(${data.changes.length})</span></summary>
    <div class="fold-body">
      <form class="list-toolbar no-print" id="changes-filter" role="search" aria-label="Änderungsprotokoll filtern">
        <div class="list-toolbar-filters">
        <label class="sr-only" for="ch-kind">Bereich</label>
        <select id="ch-kind"><option value="">Alle Bereiche</option>${Object.entries(kinds).map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join("")}</select>
        ${contacts.length ? `<label class="sr-only" for="ch-contact">Ansprechpartner</label>
        <select id="ch-contact"><option value="">Alle Ansprechpartner</option>${contacts.map((k) => `<option value="${escapeHtml(k.id)}">${escapeHtml(k.name)}</option>`).join("")}</select>` : ""}
        </div>
        <div class="list-toolbar-search">
          <label class="sr-only" for="ch-q">Im Protokoll suchen</label>
          <input id="ch-q" type="search" placeholder="Suche: Feld, Wert, Person">
        </div>
      </form>
      <div id="changes-body">${changeListHtml(data.changes)}</div>
    </div>
  </details>`;
}

function changeValueHtml(v) {
  return v == null || v === "" ? EMPTY : `<span class="diff-value">${escapeHtml(String(v))}</span>`;
}
function changeListHtml(changes) {
  if (!changes.length) return '<p class="muted">Keine Einträge für diesen Filter.</p>';
  const kinds = meta.changeKinds || {};
  return `<ul class="timeline change-list">${changes.map((ch) => {
    const diff = ch.diff || [];
    const kind = ch.kind && kinds[ch.kind] ? ` <span class="chip">${escapeHtml(kinds[ch.kind])}</span>` : "";
    return `<li><span class="when">${fmtDate(ch.ts)}</span><div class="change-main"><span>${escapeHtml(ch.summary)}${ch.actor ? ` <span class="muted">· ${escapeHtml(ch.actor)}</span>` : ""}${ch.app ? ` <span class="muted">· ${escapeHtml(ch.app)}</span>` : ""}${kind}</span>
      ${diff.length ? `<details class="fold is-plain change-diff"><summary>${diff.length === 1 ? "1 Feld" : `${diff.length} Felder`}: alt → neu</summary>
        <div class="fold-body"><div class="table-wrap"><table class="data-table diff-table"><caption class="sr-only">Geänderte Felder mit altem und neuem Wert</caption>
          <thead><tr><th scope="col">Feld</th><th scope="col">vorher</th><th scope="col">nachher</th></tr></thead>
          <tbody>${diff.map((d) => `<tr><th scope="row">${escapeHtml(d.label)}</th><td>${changeValueHtml(d.from)}</td><td>${changeValueHtml(d.to)}</td></tr>`).join("")}</tbody>
        </table></div></div></details>` : ""}
    </div></li>`;
  }).join("")}</ul>`;
}

function wireChangeLog(customer) {
  const form = document.getElementById("changes-filter");
  if (!form) return;
  let seq = 0;
  let timer;
  const load = async () => {
    const my = ++seq;
    const p = new URLSearchParams();
    const kind = document.getElementById("ch-kind").value;
    const contact = document.getElementById("ch-contact")?.value || "";
    const q = document.getElementById("ch-q").value.trim();
    if (kind) p.set("kind", kind);
    if (contact) p.set("contactId", contact);
    if (q) p.set("q", q);
    try {
      const r = await api(`/api/customers/${encodeURIComponent(customer.id)}/changes?${p}`);
      if (my !== seq) return;
      document.getElementById("changes-body").innerHTML = changeListHtml(r.changes);
      document.getElementById("changes-count").textContent = `(${r.changes.length}${kind || contact || q ? " gefiltert" : ""})`;
    } catch (err) {
      document.getElementById("changes-body").innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    }
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); load(); });
  form.querySelectorAll("select").forEach((s) => s.addEventListener("change", load));
  document.getElementById("ch-q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
}

// --- Papierkorb: Ansprechpartner ------------------------------------------------------------------------
async function contactTrashHtml() {
  let data;
  try {
    data = await api("/api/contacts/trash");
  } catch (err) {
    return `<p class="field-error">${escapeHtml(err.message)}</p>`;
  }
  const days = data.trashDays || meta.trashDays;
  const due = (ts) => fmtDay(ts + days * 24 * 60 * 60 * 1000);
  if (!data.contacts.length) return `<p class="muted">Keine entfernten Ansprechpartner. Wer in einer Kundenakte entfernt wird, landet hier und wird nach ${days} Tagen anonymisiert.</p>`;
  return `<p class="muted">Entfernte Ansprechpartner werden nach ${days} Tagen <strong>anonymisiert</strong>: Name, E-Mail, Telefon und Notiz verschwinden, die Zeile bleibt als „Ehemaliger Kontakt“ stehen, damit Tickets und Portal-Antworten ihren Verweis behalten.</p>
    <div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Entfernte Ansprechpartner mit Termin der Anonymisierung</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Kunde</th><th scope="col">Entfernt am</th><th scope="col">Anonymisierung</th><th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${data.contacts.map((k) => `<tr data-row-menu="">
        <td data-card="title">${escapeHtml(k.name)}${k.email ? `<br><span class="muted small">${escapeHtml(k.email)}</span>` : ""}</td>
        <td><a class="row-link" href="#/kunden/${escapeHtml(k.customerId)}">${escapeHtml(k.customerName)}</a></td>
        <td>${fmtDay(k.deletedAt)}</td>
        <td><span class="muted">am ${due(k.deletedAt)}</span></td>
        <td class="row-menu-cell">${can("customers.kontakte") ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${k.name}`) : ""}<div data-row-actions hidden><button type="button" class="contact-restore" data-id="${escapeHtml(k.id)}">Wiederherstellen</button>${me.isAdmin ? `<button type="button" class="btn-danger contact-anonymize" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}">Jetzt anonymisieren …</button>` : ""}</div>` : '<span class="muted">– fehlendes Recht</span>'}</td>
      </tr>`).join("")}</tbody>
    </table></div>`;
}
function wireContactTrash(root) {
  root.querySelectorAll(".contact-restore").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}/restore`, { method: "POST" });
      stackDialog.notice("Wiederhergestellt — ohne Portalzugang und ohne Hauptkontakt-Merker; beides bei Bedarf neu vergeben.");
      render();
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
  root.querySelectorAll(".contact-anonymize").forEach((b) => b.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`„${b.dataset.name}“ jetzt anonymisieren? Name, E-Mail, Telefon und Notiz werden gelöscht, auch aus dem Änderungsprotokoll. Das lässt sich nicht rückgängig machen.`, { title: "Anonymisieren", confirmLabel: "Anonymisieren" }))) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}/anonymize`, { method: "POST" });
      render();
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
}

// --- Import/Export: Ansprechpartner ---------------------------------------------------------------------
function contactsIoCardHtml() {
  // Ohne Import-Recht nur der Export (die Seite heißt dann „Export“): kein Hinweis auf fehlende Rechte, keine Vorlage.
  if (!can("customers.import")) {
    return ability("kontakteExport") ? `<section class="card" id="contacts-io">
    <div class="card-head"><h2>Ansprechpartner (CSV)</h2></div>
    <p class="muted">Alle Ansprechpartner der sichtbaren Kunden als CSV-Datei.</p>
    <p><a class="btn btn-secondary" href="/api/contacts/export.csv" download>${DOWNLOAD_ICON} Alle Ansprechpartner exportieren</a></p>
  </section>` : "";
  }
  return `<section class="card" id="contacts-io">
    <div class="card-head"><h2>Ansprechpartner (CSV)</h2></div>
    <p class="muted">Zuordnung über die Spalte <strong>Kundennummer</strong> (sonst <strong>Kunde</strong> = Name). Doppelte erkennt der Import an der E-Mail-Adresse, ohne Adresse am Namen. Der Portalzugang kommt nie aus einer Datei; Hauptkontakte werden nur gesetzt, wo der Kunde noch keinen hat.</p>
    ${can("customers.import") ? `<form id="cimport-form" class="stack">
      ${csvDropHtml("ci-file")}
      <fieldset class="field-group is-full">
        <legend>Vorhandene Ansprechpartner</legend>
        <label class="check"><input type="radio" name="ci-mode" value="neu" checked> nur neue anlegen, vorhandene überspringen</label>
        <label class="check"><input type="radio" name="ci-mode" value="ergaenzen"> zusätzlich leere Felder und fehlende Rollen ergänzen (nie überschreiben)</label>
      </fieldset>
      <p class="field-error form-error" hidden></p>
      <div class="actions actions-start">
        <button type="submit" class="btn btn-secondary">Vorschau (nichts schreiben)</button>
        <button type="button" class="btn btn-secondary" id="ci-go" disabled>Importieren</button>
      </div>
    </form>` : '<div class="callout callout-warn"><strong>Fehlendes Recht.</strong> Importieren darf, wer „Kunden importieren“ hat.</div>'}
    <p class="cluster mt-4"><a href="/api/contacts/import/template.csv" download>${DOWNLOAD_ICON} Vorlage herunterladen</a>${ability("kontakteExport") ? `<a href="/api/contacts/export.csv" download>${DOWNLOAD_ICON} Alle Ansprechpartner exportieren</a>` : ""}</p>
    <div id="cimport-report"></div>
  </section>`;
}
function wireContactsIo() {
  const form = document.getElementById("cimport-form");
  if (!form) return;
  wireCsvDrop(form);
  const fileInput = document.getElementById("ci-file");
  const report = document.getElementById("cimport-report");
  const go = document.getElementById("ci-go");
  const mode = () => (form.querySelector('input[name="ci-mode"]:checked') || {}).value || "neu";
  const ACTION = { create: ["st-ok", "✓ neu"], update: ["badge-info", "+ ergänzen"], skip: ["st-warn", "– übersprungen"], error: ["st-crit", "✕ Fehler"] };
  // Importieren erst nach einer Vorschau derselben Datei im selben Modus.
  let previewed = null;
  const reset = () => { previewed = null; go.disabled = true; };
  fileInput.addEventListener("change", reset);
  form.querySelectorAll('input[name="ci-mode"]').forEach((r) => r.addEventListener("change", reset));
  async function send(dryRun) {
    stackDialog.clearFieldError(form);
    const file = fileInput.files && fileInput.files[0];
    if (!file) { stackDialog.fieldError(form, "Bitte eine CSV-Datei wählen.", "ci-file"); return; }
    if (file.size > 2 * 1024 * 1024) { stackDialog.fieldError(form, "Die Datei ist größer als 2 MB.", "ci-file"); return; }
    report.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Import läuft …</span><div class="skeleton-line"></div></div>`;
    try {
      const r = await api(`/api/contacts/import?mode=${mode()}&dryRun=${dryRun ? "1" : "0"}`, { method: "POST", body: await file.text(), contentType: "text/csv" });
      report.innerHTML = `
        <div class="callout ${r.failed ? "callout-warn" : ""}">
          <strong>${r.dryRun ? "Vorschau" : "Import"}: ${r.created} ${r.dryRun ? "anzulegen" : "angelegt"}, ${r.updated} ${r.dryRun ? "zu ergänzen" : "ergänzt"}, ${r.skipped} übersprungen, ${r.failed} fehlerhaft</strong>
        </div>
        <div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Ergebnis je Zeile der Datei</caption>
          <thead><tr><th scope="col">Zeile</th><th scope="col">Name</th><th scope="col">Kunde</th><th scope="col">Ergebnis</th></tr></thead>
          <tbody>${r.rows.map((m) => `<tr><td class="num">${m.line}</td><td>${escapeHtml(m.name || "—")}</td><td>${m.customer ? escapeHtml(m.customer.name) : '<span class="is-empty">—</span>'}</td>
            <td><span class="badge ${ACTION[m.action][0]}">${ACTION[m.action][1]}</span> ${escapeHtml(m.text)}${m.diff && m.diff.length ? ` <span class="muted small">(${m.diff.map(escapeHtml).join(", ")})</span>` : ""}${(m.warnings || []).map((w) => `<br><span class="small">! ${escapeHtml(w)}</span>`).join("")}</td></tr>`).join("")}</tbody>
        </table></div>`;
      if (dryRun) {
        previewed = true;
        go.disabled = !(r.created || r.updated);
      } else reset();
    } catch (err) {
      report.innerHTML = "";
      stackDialog.fieldError(form, err.message);
    }
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); send(true); });
  go.addEventListener("click", async () => {
    if (!previewed) return;
    if (!(await stackDialog.confirm("Die Vorschau jetzt ausführen? Neue Ansprechpartner werden angelegt, vorhandene nur ergänzt.", { title: "Ansprechpartner importieren", confirmLabel: "Importieren" }))) return;
    send(false);
  });
}

// --- Abgleich: doppelte Ansprechpartner -----------------------------------------------------------------
function contactFindingHtml(f) {
  const list = (f.detail && f.detail.contacts) || [];
  const same = f.detail && f.detail.sameCustomer;
  return `<li class="list-row finding-row" data-row-menu="">
    <div class="finding-main">
      <span><strong>${escapeHtml(f.subjectLabel || f.kindLabel)}</strong></span>
      ${f.detail && f.detail.reason ? `<span class="finding-detail">${escapeHtml(f.detail.reason)}</span>` : ""}
      <span class="finding-detail">${list.map((k) => `${escapeHtml(k.name)} · ${escapeHtml(k.customerName || "")}${k.customerNumber ? ` (${escapeHtml(k.customerNumber)})` : ""}`).join(" ↔ ")}</span>
      <span class="muted small">Zuerst gesehen ${fmtDate(f.firstSeen)} · zuletzt ${fmtDate(f.lastSeen)}</span>
    </div>
    <span class="spacer"></span>
    ${findingActionsHtml([
      same && list.length >= 2 && can("customers.kontakte") ? { html: (c) => `<button type="button" class="${c}rc-contact-merge" data-customer="${escapeHtml(list[0].customerId)}" data-source="${escapeHtml(list[0].id)}">${c ? MERGE_ICON + " " : ""}Zusammenführen …</button>` } : null,
      ...[...new Set(list.map((k) => k.customerId))].slice(0, 2).map((id) => ({ html: (c) => `<a class="${c}" href="#/kunden/${escapeHtml(id)}">Kundenakte${list.length && !same ? ` ${escapeHtml((list.find((k) => k.customerId === id) || {}).customerName || "")}` : ""}</a>` })),
      me.isAdmin ? { last: true, html: (c) => `<button type="button" class="${c}rc-ignore" data-id="${escapeHtml(String(f.id))}" data-label="${escapeHtml(f.subjectLabel || f.kindLabel)}">Ignorieren</button>` } : null,
    ], f.subjectLabel || f.kindLabel)}
  </li>`;
}
function wireContactFindings(root) {
  root.querySelectorAll(".rc-contact-merge").forEach((b) => b.addEventListener("click", async () => {
    try {
      const r = await api(`/api/customers/${encodeURIComponent(b.dataset.customer)}/contacts`);
      const source = r.contacts.find((k) => k.id === b.dataset.source);
      if (!source) throw new Error("Der Ansprechpartner ist nicht mehr vorhanden — bitte „Jetzt prüfen“.");
      openContactMergeDialog(source, r.contacts);
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
}

// Zeilenmenü eines Ansprechpartners: nur was das Recht erlaubt; ohne Einträge gibt es keinen
// Menüknopf (kein Knopf ins Leere, Live-Test 2026-09-30).
function contactRowMenuHtml(k, contacts) {
  const remove = can("customers.kontakte")
    ? `<button type="button" class="btn btn-danger btn-sm contact-delete" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}">Entfernen</button>`
    : "";
  const actions = contactRowActionsHtml(k, contacts) + remove;
  if (!actions) return "";
  return `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${k.name}`) : ""}<div data-row-actions hidden>${actions}</div>`;
}
