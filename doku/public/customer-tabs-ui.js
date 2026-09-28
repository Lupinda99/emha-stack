// customer-tabs-ui.js — Kundenrahmen mit festen Reitern (Navigations-Umbau Welle 1, 2026-09-28).
//
// Jede Kundenseite (Überblick, Geräte, IT-Doku, Tickets, Alarme, RMM-Einstellungen) bekommt
// denselben Rahmen: EIN .view-header mit Kundenname/Ort/Aktionen, darunter <nav class="tabs">
// aus dokuNav.CUSTOMER_TABS, darunter der Inhalt der jeweiligen Ansicht — die eingebettete Seite
// baut ihren eigenen Kopf nicht mehr selbst (Vorbild withRmmTabs in rmm-fleet-ui.js, das dieselbe
// Trennung für die RMM-Seiten schon macht; hier zusätzlich der Kundenkopf selbst, weil er für
// jeden Reiter gleich aussieht statt nur eine Reiterleiste zu sein).
//
// Ein MutationObserver setzt Kopf+Reiter auch nach einem Neuzeichnen der eingebetteten Seite
// wieder ein (z. B. nach dem Speichern eines Dialogs, der nur `view.innerHTML` neu setzt statt
// über route() zu gehen) — so muss keine der Ansichten selbst daran denken.
let customerTabsActive = null;
let customerTabsId = null;
let customerTabsCustomer = null;
let customerTabsCounts = null;
let customerTabsObserver = null;

function customerTabsNavHtml() {
  const tabs = window.dokuNav.CUSTOMER_TABS.filter((t) => !t.perm || can(t.perm));
  return `<nav class="tabs customer-tabs" aria-label="Kundenbereiche">${tabs
    .map((t) => {
      const on = t.key === customerTabsActive;
      const n = customerTabsCounts && customerTabsCounts[t.key] != null
        ? ` <span class="chip-count">${customerTabsCounts[t.key]}</span>`
        : "";
      return `<a class="tab-btn${on ? " active" : ""}" href="${window.dokuNav.customerTabHref(customerTabsId, t.key)}"${on ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${n}</a>`;
    })
    .join("")}</nav>`;
}

// Kopf der Kundenseite: Name/Nummer/Notiz links, Aktionen rechts (Vertrag Punkt 3 der Welle-1-
// Entscheidungen: Standort anlegen, Daten importieren, Alles exportieren, Änderungsverlauf, Kunde
// abbauen, Kunde löschen). Bereichs-Knöpfe (Geräte, Assets, Dokumente, VLANs …) stehen nicht mehr
// hier — das sind jetzt die Reiter selbst.
function customerHeaderHtml(customer) {
  const id = customer.id;
  const items = [
    ...(meState.canWrite ? [{ label: "Standort anlegen", id: "ctabs-new-location-btn" }] : []),
    { label: "Daten importieren", id: "ctabs-import-btn" },
    ...(can("doku.export") ? [{ label: "Alles exportieren", id: "ctabs-export-all-btn" }] : []),
    { label: "Änderungsverlauf", href: `#/datenpflege/verlauf?kunde=${id}` },
    ...notfallblattMenuItems(id),
    ...customerModuleItems(customer.central_id),
    ...(meState.isAdmin ? [{ label: "Kunde abbauen (Kündigung)", href: `#/kunden/${id}/abbau` }] : []),
    ...(meState.isAdmin ? [{ label: "Kunde löschen", id: "ctabs-delete-btn", danger: true }] : []),
  ];
  return `<div class="view-header">
    <div>
      <div class="crumb"><a href="#/kunden">Kunden</a></div>
      <h1>${escapeHtml(customer.name)}${customer.number ? ` <span class="muted kunde-kopf-nr">${escapeHtml(customer.number)}</span>` : ""}${customer.active === false ? ` <span class="status-fail kunde-kopf-nr"><span aria-hidden="true">–</span> inaktiv</span>` : ""}</h1>
      ${customer.notes ? `<p class="mt-1 mb-0 mx-0 muted">${escapeHtml(customer.notes)}</p>` : ""}
    </div>
    <div class="cluster">
      ${meState.canWrite ? `<button type="button" class="btn btn-secondary" id="ctabs-edit-btn">Bearbeiten</button>` : ""}
      ${rmmButtonHtml(id)}
      ${toolsMenuHtml(items, { id: "ctabs" })}
    </div>
  </div>`;
}

function wireCustomerHeader(customer) {
  const id = customer.id;
  wireToolsMenu("ctabs");
  document.getElementById("ctabs-edit-btn")?.addEventListener("click", () => openCustomerDialog(customer, () => route()));
  document.getElementById("ctabs-new-location-btn")?.addEventListener("click", () => openLocationDialog(id, null, () => route()));
  document.getElementById("ctabs-import-btn")?.addEventListener("click", () => openImportStartDialog(id, customer.name, {}));
  wireExportAllButton("ctabs-export-all-btn", id, customer.name);
  document.getElementById("ctabs-delete-btn")?.addEventListener("click", async () => {
    if (
      !(await stackDialog.confirm(
        `"${customer.name}" wirklich löschen? Das entfernt UNWIDERRUFLICH alle Schränke, Geräte, Verbindungen, Zugänge, Lizenzen, Dokumente und die Netzwerk-Übersicht dieses Kunden.`
      ))
    )
      return;
    try {
      await api(`/api/customers/${id}`, { method: "DELETE" });
      window.location.hash = "#/kunden";
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Setzt Kopf+Reiter ein: ersetzt ein evtl. vorhandenes .view-header (das die eingebettete Ansicht
// noch selbst baut) oder stellt sie an den Anfang. Einzige Stelle, die das DOM dafür anfasst —
// sowohl withCustomerTabs (frischer Aufruf) als auch ensureCustomerTabs (Beobachter) rufen sie.
function renderCustomerHeaderAndTabs() {
  if (!customerTabsCustomer) return;
  setShellCustomer(customerTabsCustomer);
  const existing = view.querySelector(":scope > .view-header");
  const html = customerHeaderHtml(customerTabsCustomer) + customerTabsNavHtml();
  if (existing) existing.outerHTML = html;
  else view.insertAdjacentHTML("afterbegin", html);
  view.querySelector(":scope > .view-header").classList.add("customer-view-header");
  wireCustomerHeader(customerTabsCustomer);
}

// Fügt Kopf+Reiter ein, falls sie (noch) fehlen — z. B. nach einem Neuzeichnen der eingebetteten
// Seite, das nicht über withCustomerTabs lief. Kein Aufwand, wenn schon alles da ist.
function ensureCustomerTabs() {
  if (customerTabsActive === null || !customerTabsCustomer) return;
  if (view.querySelector(":scope > .view-header.customer-view-header")) return;
  renderCustomerHeaderAndTabs();
}

// customerId: lokale Kunden-ID. tabKey: aktiver Reiter (dokuNav.CUSTOMER_TABS). rendering: die
// bereits laufende Promise der eingebetteten Ansicht (sie setzt view.innerHTML selbst, OHNE
// eigenen Kopf/Reiter — die liefert dieser Rahmen).
async function withCustomerTabs(customerId, tabKey, rendering) {
  customerTabsActive = tabKey;
  customerTabsId = customerId;
  customerTabsCustomer = null;
  customerTabsCounts = null;
  if (!customerTabsObserver) {
    customerTabsObserver = new MutationObserver(ensureCustomerTabs);
    customerTabsObserver.observe(view, { childList: true });
  }
  // Kopf und Zähler unabhängig vom Seiteninhalt laden — ein Fehler hier darf die eigentliche
  // Ansicht nicht mitreißen (Review Focus 2: fehlende Zähler zeigen keinen Zähler, kein
  // "undefined").
  const [customer, counts, result] = await Promise.all([
    api(`/api/customers/${customerId}`).then((r) => r.customer).catch(() => null),
    api(`/api/customers/${customerId}/tab-counts`).catch(() => null),
    rendering,
  ]);
  // Ein Reiterwechsel während des Ladens (schneller zweiter Klick) darf den älteren Aufruf nicht
  // mehr zeigen lassen, was der neuere schon überschrieben hat.
  if (customerTabsId !== customerId || customerTabsActive !== tabKey) return result;
  customerTabsCustomer = customer;
  customerTabsCounts = counts;
  renderCustomerHeaderAndTabs();
  return result;
}

// --- Reiter „Tickets" (Task 2, Schritt 5) --------------------------------------------------------
// doku hat (Stand 2026-09-28) keinen App-übergreifenden Aufruf, der die offenen Tickets EINES
// Kunden abfragt (nur den Fan-out je Gerät, device-file-routes.js — s. customer-tab-counts.js).
// Statt einer erfundenen Liste steht hier deshalb ein Link ins Modul; central_id kommt aus dem
// ohnehin geladenen Kundensatz.
async function renderCustomerTickets(customerId) {
  view.innerHTML = loadingHtml("Lädt...");
  const { customer } = await api(`/api/customers/${customerId}`);
  setHeaderPath([customer.name, `#/kunden/${customerId}`], "Tickets");
  const centralId = customer.central_id;
  const openHref = stackModuleUrl("tickets", "/#/tickets", centralId);
  const newHref = stackModuleUrl("tickets", "/#/new", centralId);
  view.innerHTML = `
    <section class="dash-card">
      ${centralId && openHref
        ? `<div class="empty-state">
             <h2>Tickets dieses Kunden</h2>
             <p>doku fragt die offenen Tickets eines Kunden (noch) nicht selbst ab — die Liste lebt in tickets.</p>
             <div class="cluster"><a class="btn btn-primary" href="${openHref}" data-link="app:tickets">Tickets dieses Kunden in tickets öffnen</a>
               ${newHref ? `<a class="btn btn-secondary" href="${newHref}" data-link="app:tickets">Neues Ticket</a>` : ""}</div>
           </div>`
        : `<div class="empty-state"><h2>Kein Kundenstamm-Verweis</h2><p>Dieser Kunde ist nicht mit dem Kundenstamm verknüpft — tickets kann ihn nicht zuordnen.</p></div>`}
    </section>`;
}

// --- Reiter „Alarme" (Task 2, Schritt 5): Offen/Vorfälle -----------------------------------------
function alarmModeToggleHtml(customerId, mode) {
  const hrefFor = (m) => `#/kunden/${customerId}/alarme${m === "vorfaelle" ? "?ansicht=vorfaelle" : ""}`;
  return `<div class="segmented" role="group" aria-label="Ansicht">
    <a class="seg-btn${mode === "offen" ? " is-active" : ""}" href="${hrefFor("offen")}"${mode === "offen" ? ' aria-current="page"' : ""}>Offen</a>
    <a class="seg-btn${mode === "vorfaelle" ? " is-active" : ""}" href="${hrefFor("vorfaelle")}"${mode === "vorfaelle" ? ' aria-current="page"' : ""}>Vorfälle</a>
  </div>`;
}

async function renderCustomerAlertsTab(customerId, query) {
  const mode = query && query.get("ansicht") === "vorfaelle" ? "vorfaelle" : "offen";
  if (mode === "vorfaelle") {
    const q = new URLSearchParams(query || "");
    q.set("kunde", String(customerId));
    await renderRmmIncidents(q);
  } else {
    await renderCustomerAlerts(customerId);
  }
  // Umschalter über den Inhalt setzen (nicht in eine .card — Playbook 7d); beide Ansichten oben
  // haben ihr eigenes .view-header wieder verloren (withCustomerTabs ersetzt es), der Umschalter
  // kommt direkt danach.
  const head = view.querySelector(":scope > .view-header");
  if (head) head.insertAdjacentHTML("afterend", alarmModeToggleHtml(customerId, mode));
}
