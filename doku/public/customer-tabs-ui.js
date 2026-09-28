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
// Fix-Runde 1 (C1): jeder Routenwechsel (routeAfterCustomer) zählt hoch und ruft resetCustomerTabs
// — withCustomerTabs merkt sich den Stand VOR seinem Ladevorgang und setzt den Rahmen nach dem
// Laden nur noch ein, wenn währenddessen kein neuerer Routenwechsel dazwischenkam. Ohne das würde
// eine spät ankommende Antwort (Kunde 7 lädt langsam, man ist längst auf der Kundenliste) den Kopf
// von Kunde 7 dort einsetzen.
let customerTabsGeneration = 0;

// Von jedem routeAfterCustomer-Aufruf gerufen (app.js), auch für Routen, die gar keine Kundenseite
// sind: räumt den Rahmen ab, BEVOR die eigentliche Route etwas ins DOM schreibt. Trennt außerdem
// den Beobachter — eine Route, die keine Kundenseite ist, braucht ihn nicht, und withCustomerTabs
// baut ihn bei Bedarf neu auf.
function resetCustomerTabs() {
  customerTabsGeneration += 1;
  customerTabsActive = null;
  customerTabsId = null;
  customerTabsCustomer = null;
  customerTabsCounts = null;
  if (customerTabsObserver) {
    customerTabsObserver.disconnect();
    customerTabsObserver = null;
  }
}
window.resetCustomerTabs = resetCustomerTabs;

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
    // Review M14: wie vorher in der IT-Doku nur mit Schreibrecht.
    ...(meState.canWrite ? [{ label: "Daten importieren", id: "ctabs-import-btn" }] : []),
    ...(can("doku.export") ? [{ label: "Alles exportieren", id: "ctabs-export-all-btn" }] : []),
    { label: "Änderungsverlauf", href: `#/datenpflege/verlauf/${id}` },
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

// Aktionsplätze der eingebetteten Seite, die beim Ersetzen ihres `.view-header` GERETTET
// (verschoben, nicht neu gebaut) werden, damit ihre Listener erhalten bleiben (Fix-Runde 1, C2):
// `#itdoku-primary` (Hauptaktion des jeweiligen IT-Doku-Reiters, setItDokuTabActions), `.more-menu`
// (das Werkzeuge-Menü von IT-Doku samt `#itdoku-tab-menu`-Einschub — more-menu.js selbst arbeitet
// über Ereignisdelegation am document und ist deshalb unabhängig davon, wohin sein Wurzelknoten
// wandert) und `[data-edit-customer]` ("Richtlinie bearbeiten …" der RMM-Einstellungen).
// Welle 2 (Re-Review N1): dazu Download-Links und Druckknöpfe der eingebetteten Seite
// (Compliance-Bericht: CSV, Drucken). Ein gerettetes `.more-menu` wird NICHT als zweiter
// „Mehr"-Knopf eingesetzt, sondern in das eine Menü des Kundenkopfs einsortiert (N2).
const RESCUE_HEADER_SELECTORS = ["#itdoku-primary", "[data-edit-customer]", "a[download]", "[data-print]"];

// N2: Einträge eines geretteten Menüs der eingebetteten Seite (IT-Doku: IP-Plan, Reifegrad,
// Checklisten, Drucken, Papierkorb samt Reiter-Einschub #itdoku-tab-menu; Bericht: Monatsbericht)
// wandern als eigene Gruppe an den Anfang des Kundenmenüs — dieselben Knoten, Listener und IDs
// bleiben erhalten. Einträge, deren Text es im Kundenmenü schon gibt, entfallen (jeder nur einmal).
function mergeEmbeddedMenu(headMenuList, embeddedMenu, groupLabel) {
  const list = embeddedMenu.querySelector(".more-menu-list");
  if (!headMenuList || !list) return;
  const have = new Set([...headMenuList.querySelectorAll(".menu-item")].map((x) => x.textContent.trim()));
  const moved = [...list.children].filter((n) => !(n.classList.contains("menu-item") && have.has(n.textContent.trim())));
  if (!moved.some((n) => n.classList.contains("menu-item") || n.id)) return;
  const frag = document.createDocumentFragment();
  const label = document.createElement("div");
  label.className = "menu-label";
  label.setAttribute("role", "presentation");
  label.textContent = groupLabel;
  frag.append(label, ...moved);
  const sep = document.createElement("div");
  sep.className = "menu-sep";
  sep.setAttribute("role", "separator");
  frag.append(sep);
  headMenuList.prepend(frag);
}

// Setzt Kopf+Reiter ein: ersetzt ein evtl. vorhandenes .view-header (das die eingebettete Ansicht
// noch selbst baut) oder stellt sie an den Anfang. Einzige Stelle, die das DOM dafür anfasst —
// sowohl withCustomerTabs (frischer Aufruf) als auch ensureCustomerTabs (Beobachter) rufen sie.
function renderCustomerHeaderAndTabs() {
  if (!customerTabsCustomer) return;
  setShellCustomer(customerTabsCustomer);
  const existing = view.querySelector(":scope > .view-header");
  const rescued = [];
  const menus = [];
  let subTitle = null;
  if (existing) {
    for (const sel of RESCUE_HEADER_SELECTORS) {
      for (const node of existing.querySelectorAll(sel)) {
        if (node.closest(".more-menu")) continue;   // steckt im Menü, kommt mit dem Menü
        node.remove();
        rescued.push(node);
      }
    }
    for (const m of existing.querySelectorAll(".more-menu")) { m.remove(); menus.push(m); }
    // N1: Titel der eingebetteten Seite als Unterüberschrift erhalten, wenn er mehr sagt als der
    // Reiter (Compliance-Bericht im Reiter Geräte) — nicht, wenn er nur den Kunden- oder
    // Reiternamen wiederholt (IT-Doku, Alarme, RMM-Einstellungen).
    const h1 = existing.querySelector("h1");
    const tab = window.dokuNav.CUSTOMER_TABS.find((t) => t.key === customerTabsActive);
    const title = h1 ? h1.textContent.trim() : "";
    if (title && title !== customerTabsCustomer.name && !title.startsWith(customerTabsCustomer.name) && (!tab || tab.label !== title)) {
      const intro = h1.parentElement.querySelector(":scope > p");
      subTitle = `<div class="mb-3" data-embedded-title><h2 class="mt-0 mb-1">${escapeHtml(title)}</h2>${intro ? `<p class="m-0 muted">${intro.innerHTML}</p>` : ""}</div>`;
    }
  }
  const html = customerHeaderHtml(customerTabsCustomer) + customerTabsNavHtml() + (subTitle || "");
  if (existing) existing.outerHTML = html;
  else view.insertAdjacentHTML("afterbegin", html);
  const head = view.querySelector(":scope > .view-header");
  head.classList.add("customer-view-header");
  if (rescued.length) {
    const cluster = head.querySelector(".cluster");
    // Vor den Rahmen-eigenen Aktionen (Bearbeiten/⋯ Mehr): die Hauptaktion des Reiters
    // (Schrank/Datensatz anlegen, Richtlinie bearbeiten …) bleibt die auffälligste.
    for (let i = rescued.length - 1; i >= 0; i--) cluster.prepend(rescued[i]);
  }
  const tabLabel = (window.dokuNav.CUSTOMER_TABS.find((t) => t.key === customerTabsActive) || {}).label || "Diese Seite";
  for (const m of menus) mergeEmbeddedMenu(head.querySelector("#ctabs-dropdown"), m, tabLabel);
  wireCustomerHeader(customerTabsCustomer);
}

// Fügt Kopf+Reiter ein, falls sie (noch) fehlen — z. B. nach einem Neuzeichnen der eingebetteten
// Seite, das nicht über withCustomerTabs lief. Kein Aufwand, wenn schon alles da ist. Zusätzliche
// Absicherung gegen C1 (der Beobachter selbst wird bei jedem Routenwechsel schon getrennt,
// s. resetCustomerTabs): ein Beobachter-Aufruf, der noch aus einer alten Kundenseite nachhängt,
// setzt nichts mehr ein, sobald der Hash nicht mehr zu diesem Kunden passt.
function ensureCustomerTabs() {
  if (customerTabsActive === null || !customerTabsCustomer) return;
  if (window.dokuNav && window.dokuNav.customerIdFromHash(window.location.hash) !== String(customerTabsId)) return;
  if (view.querySelector(":scope > .view-header.customer-view-header")) return;
  renderCustomerHeaderAndTabs();
}

// customerId: lokale Kunden-ID. tabKey: aktiver Reiter (dokuNav.CUSTOMER_TABS). rendering: die
// bereits laufende Promise der eingebetteten Ansicht (sie setzt view.innerHTML selbst, OHNE
// eigenen Kopf/Reiter — die liefert dieser Rahmen).
async function withCustomerTabs(customerId, tabKey, rendering) {
  // Fix-Runde 1 (C1): Stand VOR dem Laden merken. resetCustomerTabs (routeAfterCustomer, vor jeder
  // Route) hat die Generation für DIESEN Aufruf schon hochgezählt — eine spätere Route bumpt sie
  // erneut, und der Vergleich unten erkennt das zuverlässig, unabhängig vom Reiter/Kunden selbst.
  const myGeneration = customerTabsGeneration;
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
  // Während des Ladens ist mindestens ein weiterer Routenwechsel passiert (schneller zweiter
  // Klick, Navigation weg von der Kundenseite) — dessen Ergebnis darf diese späte Antwort nicht
  // mehr überschreiben (C1).
  if (customerTabsGeneration !== myGeneration) return result;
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
             <div class="cluster"><a class="btn btn-primary" href="${openHref}">Tickets dieses Kunden in tickets öffnen</a>
               ${newHref ? `<a class="btn btn-secondary" href="${newHref}">Neues Ticket</a>` : ""}</div>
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
    // Fix-Runde 1 (I3): eingebettet, mit festem Kunden und eigenem Ziel-Hash — der Statusfilter
    // bleibt damit im Kundenkontext statt auf der globalen RMM-Vorfälle-Seite zu landen.
    await renderRmmIncidents(q, { embedded: true, fixedCustomer: String(customerId), baseHash: `#/kunden/${customerId}/alarme` });
  } else {
    await renderCustomerAlerts(customerId);
  }
  // Umschalter über den Inhalt setzen (nicht in eine .card — Playbook 7d): nach einem evtl.
  // vorhandenen .view-header (Offen-Ansicht, renderCustomerAlerts baut noch einen — withCustomerTabs
  // ersetzt ihn gleich wieder), sonst an den Anfang (Vorfälle, eingebettet ohne eigenen Kopf,
  // Fix-Runde 1 I3).
  // Re-Review N3: unter die Reiterleiste, falls der Beobachter den Kundenkopf schon eingesetzt hat
  // (nach einer Alarmaktion läuft er vor dieser Fortsetzung) — sonst hinter den eigenen Kopf.
  const anchor = view.querySelector(":scope > nav.customer-tabs") || view.querySelector(":scope > .view-header");
  if (anchor) anchor.insertAdjacentHTML("afterend", alarmModeToggleHtml(customerId, mode));
  else view.insertAdjacentHTML("afterbegin", alarmModeToggleHtml(customerId, mode));
}
