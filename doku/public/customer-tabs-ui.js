// customer-tabs-ui.js — Kundenrahmen mit festen Reitern (Navigations-Umbau Welle 1, 2026-09-28; Kopf und
// Reiter neu im Ninja-Umbau Welle 2, 2026-09-30).
//
// Jede Kundenseite (Überblick, Geräte, Patching, Software, Alarme, Aktivitäten, IT-Doku, Tickets und die
// RMM-Einstellungen) bekommt denselben Rahmen: EIN .page-head mit Symbol, Kundenname, Nummer, Stern,
// Einleitung und den Knöpfen Bearbeiten · ⋯ Mehr (darin RMM-Einstellungen), darunter <nav class="tabs">
// aus dokuNav.CUSTOMER_TABS (mit Zahlen an Geräte und Alarme), darunter der Inhalt der jeweiligen Ansicht — die eingebettete Seite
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
let customerTabsCounts = null;   // { geraete, alarme } aus /api/customers/:id/tab-counts (null = keine Zähler)
let customerTabsObserver = null;
// Unterreiter der IT-Doku (Netzwerk, Zugänge …): steht im Tab-Titel statt nur „IT-Doku“ (W3-Nachlauf).
let customerTabsSection = "";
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
  customerTabsSection = "";
  if (customerTabsObserver) {
    customerTabsObserver.disconnect();
    customerTabsObserver = null;
  }
}
window.resetCustomerTabs = resetCustomerTabs;

function customerTabsNavHtml() {
  const tabs = window.dokuNav.CUSTOMER_TABS.filter((t) => !t.perm || can(t.perm));
  const counts = customerTabsCounts || {};
  return `<nav class="tabs customer-tabs" aria-label="Kundenbereiche">${tabs
    .map((t) => {
      const on = t.key === customerTabsActive;
      const n = t.count ? counts[t.count] : null;
      // Eine Zahl am Reiter, wenn es sie gibt; „Alarme 0" bleibt ohne Zahl (nichts offen).
      const show = Number.isFinite(n) && !(t.count === "alarme" && n === 0);
      return `<a class="tab-btn${on ? " active" : ""}" href="${window.dokuNav.customerTabHref(customerTabsId, t.key)}"${on ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${show ? ` <span class="tab-count">${n}</span>` : ""}</a>`;
    })
    .join("")}</nav>`;
}

// Chip „Verknüpft" (Paket objektref, shared/related-chip.js) im Kopf der Kundenseite: Tickets,
// Verträge, Wissen, Durchläufe, Monitore, Notfallkarte, Freigaben dieses Kunden aus allen Apps. Nur
// mit zentraler Kennung — ein noch nicht übernommener Kunde hat keine Identität im Stack.
function customerRelatedHtml(customer) {
  if (!customer.central_id || !window.stackRelated || !window.stackObjectRef) return "";
  const chip = window.stackRelated.chipHtml({
    ref: window.stackObjectRef.formatRef({ app: "customers", type: "customer", id: customer.central_id }),
    customer: customer.central_id,
  });
  return chip ? `<div class="page-related">${chip}</div>` : "";
}

// Kopf der Kundenseite (.page-head): Pfad, Symbol, Name mit Nummer und Stern, Einleitung (die Notiz),
// rechts Bearbeiten und das Mehr-Menü, in dem als erster Eintrag RMM-Einstellungen steht (Adresse #/kunden/:id/rmm, kein Reiter)
// (Vertrag Punkt 3 der Welle-1-Entscheidungen: Daten importieren, Alles exportieren, Änderungsverlauf,
// Notfallblatt, Kunde abbauen, Kunde löschen). Bereichs-Knöpfe (Geräte, Assets, Dokumente, VLANs …)
// stehen nicht hier — das sind die Reiter selbst.
function customerHeaderHtml(customer) {
  const id = customer.id;
  const rmmActive = customerTabsActive === "rmm";
  const items = [
    // Selten gebraucht, aber nur hier erreichbar (kein Reiter): Knopf-Inventar W3 – aus dem Kopf ins Mehr-Menü.
    ...(can("rmm.view") ? [{ label: "RMM für diesen Kunden", href: `#/kunden/${id}/rmm`, current: rmmActive }, { sep: true }] : []),
    // Review M14: wie vorher in der IT-Doku nur mit Schreibrecht.
    ...(meState.canWrite ? [{ label: "Daten importieren", id: "ctabs-import-btn" }] : []),
    ...(can("doku.export") ? [{ label: "Alles exportieren", id: "ctabs-export-all-btn" }] : []),
    { label: "Änderungsverlauf", href: `#/verlauf/${id}` },
    ...notfallblattMenuItems(id),
    ...customerModuleItems(customer.central_id, { tickets: false }),
    // Abbauen und Löschen gehören zur Dokumentation, nicht in die Gruppe „In anderen Apps“ darüber: eigener Abschnitt.
    ...(meState.isAdmin ? [{ sep: true }, { label: "Kunde abbauen (Kündigung)", href: `#/kunden/${id}/abbau` }] : []),
    ...(meState.isAdmin ? [{ label: "Kunde löschen", id: "ctabs-delete-btn", danger: true }] : []),
  ];
  const page = window.dokuNav.CUSTOMER_PAGES.find((t) => t.key === customerTabsActive);
  return pageHeadHtml({
    crumbs: [["Kunden", "#/kunden"], [customer.name, `#/kunden/${id}`], page ? page.label : "Kunde"],
    title: customer.name, cls: "customer-view-header", icon: rmmIcon("building", 20),
    lineHtml: `${customer.number ? `<span class="page-tag ident">${escapeHtml(customer.number)}</span>` : ""}${customer.active === false ? `<span class="st-text st-crit page-tag"><span aria-hidden="true">–</span> inaktiv</span>` : ""}
            <button type="button" class="fav-star" data-fav="customer:${id}" aria-pressed="false" title="Zu Favoriten" aria-label="Zu Favoriten">${dpIcon("star", 18)}</button>`,
    intro: customer.notes || undefined, belowHtml: customerRelatedHtml(customer),
    actions: `
        ${meState.canWrite ? `<button type="button" class="btn btn-secondary" id="ctabs-edit-btn">Bearbeiten</button>` : ""}
        ${toolsMenuHtml(items, { id: "ctabs" })}`,
  });
}

function wireCustomerHeader(customer) {
  const id = customer.id;
  wireToolsMenu("ctabs");
  document.getElementById("ctabs-edit-btn")?.addEventListener("click", () => openCustomerDialog(customer, () => route()));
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
// Welle 3 (Nachzug): gerettet wird ALLES, was im `.page-actions` der eingebetteten Seite steht (jedes direkte Kind), nicht nur
// fünf bekannte Selektoren — eine neue Aktionsart in einem eingebetteten Kopf geht so nicht mehr still verloren. Die
// Selektoren bleiben als Zusatz für Knoten, die außerhalb von `.page-actions` im Kopf sitzen; doku/test/customer-rescue.test.js
// hält beides fest.
const RESCUE_HEADER_SELECTORS = [".page-actions > *", "#itdoku-primary", "[data-edit-customer]", "a[download]", "[data-print]"];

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

// Seitentitel je Reiter bzw. Gerät (AX-07): die H1 ist auf jedem Kundenreiter der Kundenname; der
// Tab-Titel nennt davor, was man sieht („Alarme · MoLe GmbH", „Patchfeld 24 · MoLe GmbH").
// Der IT-Doku-Rahmen meldet seinen gewählten Unterreiter (drawItDoku); "" nimmt ihn zurück.
function setCustomerTabSection(label) {
  customerTabsSection = label || "";
  if (customerTabsActive === "it-doku") syncCustomerViewTitle(customerTabsSection || "IT-Doku");
}
window.setCustomerTabSection = setCustomerTabSection;

function syncCustomerViewTitle(what) {
  const h1 = customerTabsCustomer && view.querySelector(":scope > .customer-view-header h1");
  if (!h1) return;
  h1.setAttribute("data-view-title", what ? `${what} · ${customerTabsCustomer.name}` : customerTabsCustomer.name);
  if (window.stackShell && typeof window.stackShell.updateViewTitle === "function") window.stackShell.updateViewTitle();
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
  let subTitleText = "";
  if (existing) {
    for (const m of existing.querySelectorAll(".more-menu")) { m.remove(); menus.push(m); }   // zuerst: Menüs gehen ins Menü des Kundenkopfs
    for (const sel of RESCUE_HEADER_SELECTORS) {
      for (const node of existing.querySelectorAll(sel)) {
        if (!node.isConnected || rescued.includes(node)) continue;   // schon gerettet (Selektoren überlappen) oder mit einem Vorfahren entfernt
        if (node.closest(".more-menu")) continue;   // steckt im Menü, kommt mit dem Menü
        node.remove();
        rescued.push(node);
      }
    }
    // N1: Titel der eingebetteten Seite als Unterüberschrift erhalten, wenn er mehr sagt als der
    // Reiter (Compliance-Bericht im Reiter Geräte) — nicht, wenn er nur den Kunden- oder
    // Reiternamen wiederholt (IT-Doku, Alarme, RMM-Einstellungen).
    const h1 = existing.querySelector("h1");
    const tab = window.dokuNav.CUSTOMER_PAGES.find((t) => t.key === customerTabsActive);
    const title = h1 ? h1.textContent.trim() : "";
    if (title && title !== customerTabsCustomer.name && !title.startsWith(customerTabsCustomer.name) && (!tab || tab.label !== title)) {
      const intro = existing.querySelector(".page-intro");
      subTitleText = title;
      subTitle = `<div class="mb-3" data-embedded-title><h2 class="mt-0 mb-1">${escapeHtml(title)}</h2>${intro ? `<p class="m-0 muted">${intro.innerHTML}</p>` : ""}</div>`;
    }
  }
  const html = customerHeaderHtml(customerTabsCustomer) + customerTabsNavHtml() + (subTitle || "");
  if (existing) existing.outerHTML = html;
  else view.insertAdjacentHTML("afterbegin", html);
  const head = view.querySelector(":scope > .view-header");
  head.classList.add("customer-view-header");
  if (rescued.length) {
    const actions = head.querySelector(".page-actions");
    // Vor den Rahmen-eigenen Aktionen (Bearbeiten/⋯ Mehr): die Hauptaktion des Reiters
    // (Schrank/Datensatz anlegen, Richtlinie bearbeiten …) bleibt die auffälligste.
    for (let i = rescued.length - 1; i >= 0; i--) actions.prepend(rescued[i]);
  }
  const tabLabel = (window.dokuNav.CUSTOMER_PAGES.find((t) => t.key === customerTabsActive) || {}).label || "Diese Seite";
  // Seitentitel je Reiter bzw. eingebetteter Seite (AX-07): die H1 ist überall der Kundenname, der Titel
  // nennt davor den Reiter oder den Titel der eingebetteten Seite („Alarme · MoLe GmbH · Dokumentation · …").
  syncCustomerViewTitle(subTitleText || (customerTabsActive === "it-doku" && customerTabsSection) || tabLabel);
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
  if (!customerTabsObserver) {
    customerTabsObserver = new MutationObserver(ensureCustomerTabs);
    customerTabsObserver.observe(view, { childList: true });
  }
  // Kopf und Zähler unabhängig vom Seiteninhalt laden — ein Fehler hier darf die eigentliche
  // Ansicht nicht mitreißen (Review Focus 2: fehlende Zähler zeigen keinen Zähler, kein
  // "undefined").
  const [customer, counts, result] = await Promise.all([
    api(`/api/customers/${customerId}`).then((r) => r.customer).catch(() => null),
    // Zahlen an den Reitern (Geräte, Alarme): ein kleiner Abruf; fehlt er, stehen die Reiter ohne Zahl.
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
  view.innerHTML = loadingHtml();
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
             <p>Die Tickets dieses Kunden werden im Ticketsystem geführt. Von hier öffnest du die Liste oder legst ein neues Ticket an.</p>
             <div class="cluster"><a class="btn btn-primary" href="${openHref}">Tickets dieses Kunden öffnen</a>
               ${newHref ? `<a class="btn btn-secondary" href="${newHref}">Neues Ticket</a>` : ""}</div>
           </div>`
        : `<div class="empty-state"><h2>Kein Kundenstamm-Verweis</h2><p>Dieser Kunde ist nicht mit dem Kundenstamm verknüpft — tickets kann ihn nicht zuordnen.</p></div>`}
    </section>`;
}

// --- Reiter „Alarme": Offen · Vorfälle · Erledigt -----------------------------------------------
// D7 (Abschluss-Fixrunde): dieselben Komponenten wie RMM › Alarme (Arbeitsliste mit Filtern und
// Sammelaktionen, rmm-worklist-ui.js; Vorfälle, rmm-incident-ui.js), fest auf diesen Kunden und mit
// Adressen unter #/kunden/:id/alarme. Die frühere eigene Liste (renderCustomerAlerts) ist entfallen.
async function renderCustomerAlertsTab(customerId, query) {
  const q = new URLSearchParams(query || "");
  const baseHash = `#/kunden/${customerId}/alarme`;
  const mode = q.get("ansicht") === "vorfaelle" ? "vorfaelle" : q.get("status") === WL_STATUS_HASH.resolved ? "erledigt" : "offen";
  if (mode === "vorfaelle") {
    // Fix-Runde 1 (I3): eingebettet, mit festem Kunden und eigenem Ziel-Hash.
    await renderRmmIncidents(q, { embedded: true, fixedCustomer: String(customerId), baseHash });
  } else {
    await renderRmmAlarms(q, { embedded: true, fixedCustomer: String(customerId), baseHash });
  }
  // Re-Review N3: unter die Reiterleiste, falls der Beobachter den Kundenkopf schon eingesetzt hat.
  const anchor = view.querySelector(":scope > nav.customer-tabs") || view.querySelector(":scope > .view-header");
  const html = rmmAlarmSegmentHtml(mode, baseHash);
  if (anchor) anchor.insertAdjacentHTML("afterend", html);
  else view.insertAdjacentHTML("afterbegin", html);
}
