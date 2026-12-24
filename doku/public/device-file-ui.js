// Geräteakte (Paket T, Ausbau-Playbook 2026-09-24) — docs/plans/2026-09-24-geraeteakte.md.
//
// Seit dem Ninja-Umbau (2026-09-30) die Bausteine, die Geräteseite (device-page-ui.js) und
// Gerätetabelle (device-table-ui.js) gemeinsam benutzen: Karten des Reiters Dokumentation
// (Zugänge, Schrank, Tickets, Runbooks, Notfallplan, Überwachung, Wissen), das Schrankgerät ohne
// Doku-Datensatz, Mehr-Menü-Aktionen (Etikett, status) und die Filter von RMM › Alle Geräte.
//
// Lädt als klassisches (nicht-Modul-)Skript nach app.js: `view`, `api`, `escapeHtml`,
// `loadingHtml`, `dispatchRoute`, `setHeaderPath`, `setShellCustomer`, `relativeTimeDe` sind
// globale Bindungen aus app.js und hier direkt nutzbar (aufgerufen wird alles erst aus route()).
"use strict";

// Status nie nur über Farbe (Bauregel 20/21): Zeichen + Wort, die Punktfarbe ist nur Zusatz.
function stateBadge(kind, label) {
  const dot = kind === "ok" ? "st-ok" : kind === "bad" ? "st-crit" : "is-stale";
  const sign = kind === "ok" ? "✓" : kind === "bad" ? "✕" : "—";
  return `<span class="dot ${dot}" aria-hidden="true"></span>${sign} ${escapeHtml(label)}`;
}

// Live-Befund 2 (Paket T2): der Typ eines Schrankgeräts ist ein fester enum-Wert (switch/
// patchpanel/firewall/router/server/ups/other, s. server.js DEVICE_TYPES) und wurde bisher roh
// angezeigt ("firewall" klein statt "Firewall"). TYPE_LABELS (app.js, lädt vor dieser Datei) ist
// schon die Bezeichnungstabelle, die der Rack-Editor selbst benutzt — hier wiederverwendet statt
// einer zweiten Kopie. Ein general_devices-Gerätetyp ist Freitext (kein enum); trifft er zufällig
// exakt einen der sieben Schlüssel (z. B. weil jemand "firewall" eingetragen hat), wird er
// derselben Bezeichnung angeglichen — sonst bleibt er unverändert stehen.
function typeLabel(kind) {
  const k = String(kind || "").trim();
  if (!k) return "";
  const known = typeof TYPE_LABELS === "object" && TYPE_LABELS ? TYPE_LABELS[k.toLowerCase()] : null;
  return known || k;
}

// --- Namensähnlichkeit fürs Verknüpfen (Live-Befund 1/4) ----------------------------------------
// Vorschläge nach gleichem/ähnlichem Namen: normalisiert (klein, nur Buchstaben/Ziffern getrennt
// durch je ein Leerzeichen) und dann exakt / Teilstring / gemeinsame Wörter — bewusst keine
// Bibliothek für echte Fuzzy-Distanz, das Beispiel aus der Spec ("Firewall FW-01" ↔ "FW-01") ist
// mit einem Teilstring-Treffer schon abgedeckt, mehr bräuchte mehr Erklärungsaufwand als Nutzen.
function normalizeDeviceName(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9äöüß]+/g, " ").trim();
}
function deviceNameSimilarity(a, b) {
  const na = normalizeDeviceName(a);
  const nb = normalizeDeviceName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  if (na.includes(nb) || nb.includes(na)) return 80;
  const ta = new Set(na.split(" ").filter((w) => w.length > 1));
  const tb = new Set(nb.split(" ").filter((w) => w.length > 1));
  let common = 0;
  for (const w of ta) if (tb.has(w)) common++;
  return common > 0 ? Math.min(70, 30 + common * 20) : 0;
}
// Vorschläge zu EINEM Schrankgerät, gegen eine Liste von {id, name}: Top-Treffer zuerst, nur
// echte (score > 0), höchstens `limit`.
function suggestLinkCandidates(rackName, generalItems, limit = 5) {
  return (generalItems || [])
    .map((g) => ({ ...g, score: deviceNameSimilarity(rackName, g.name) }))
    .filter((g) => g.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "de"))
    .slice(0, limit);
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

// Online-Einstufung eines RMM-Agenten — dieselben Schwellen wie deviceStatus in
// app.js (DEVICE_ONLINE_MINUTES/DEVICE_STALE_HOURS), hier eigenständig gehalten: ein Import aus
// app.js wäre eine stille Kopplung an dessen interne Variablen, die diese Datei laut Auftrag
// gerade vermeiden soll.
function agentOnlineState(lastSeenAt) {
  if (!lastSeenAt) return { kind: "unknown", label: "Noch nie gemeldet" };
  const minutes = (Date.now() - new Date(lastSeenAt).getTime()) / 60000;
  const ago = typeof relativeTimeDe === "function" ? relativeTimeDe(Date.now() - new Date(lastSeenAt).getTime()) : fmtDateTime(lastSeenAt);
  if (minutes <= 10) return { kind: "ok", label: `Online (${ago})` };
  if (minutes <= 24 * 60) return { kind: "stale", label: `Zuletzt ${ago}` };
  return { kind: "bad", label: `Zuletzt ${ago}` };
}

function wireFolds() {
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
}

// --- Kopf: Mehr-Menü-Aktionen --------------------------------------------------------------------
// "Fernzugriff": es gibt keinen eigenständigen Knopf, der ohne die Werkzeuge-Reiter-Seite
// aufrufbar wäre (renderRemoteTool in rmm-access-ui.js rendert IN einen dort vorhandenen Bereich)
// — der Menüpunkt verlinkt deshalb auf genau diesen vorhandenen Reiter, statt die Funktion hier
// zu duplizieren (Bauregel: keine App-eigenen Kopien gemeinsamer Bausteine).
// small: in einer Knopfreihe aus .btn-sm (Kopf der Geräteansicht) gleich hoch wie die Nachbarn.
// `actions`: Beschriftung „Aktionen“ mit Pfeil wie am Agent-Gerät (DK-03), sonst „⋮ Mehr“.
function moreMenuHtml(items, { small = false, actions = false } = {}) {
  const id = "device-file-more-list";
  return `
    <div class="more-menu">
      <button type="button" class="btn btn-secondary${small ? " btn-sm" : ""}" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}">
        ${actions ? `Aktionen ${stackIcon.svg('<path d="M6 9l6 6 6-6"/>', 14)}` : `${stackIcon.svg('<circle cx="12" cy="5" r="1.4"></circle><circle cx="12" cy="12" r="1.4"></circle><circle cx="12" cy="19" r="1.4"></circle>', 16)}
        Mehr`}
      </button>
      <div class="menu more-menu-list" id="${id}" role="menu" hidden>
        ${items
          // Ein Eintrag ohne auflösbares Ziel (z. B. "Etikett drucken" ohne central_id, oder ein
          // Modul, das links.js gerade nicht kennt) fällt raus, statt als toter Link zu erscheinen.
          .filter((it) => it && (it.href || it.action))
          .map((it) =>
            it.href
              ? `<a class="menu-item" role="menuitem" href="${it.href}"${it.external ? ' target="_blank" rel="noopener"' : ""}>${escapeHtml(it.label)}</a>`
              : `<button type="button" class="menu-item" role="menuitem" data-action="${it.action}">${escapeHtml(it.label)}</button>`
          )
          .join("")}
      </div>
    </div>`;
}

// --- Karte: Zugänge (general_devices' eigene Benutzername/Passwort-Felder) --------------------
// access_credentials (die "Zugänge" der übrigen doku-Ansichten) hat KEIN Gerätefeld (geprüft:
// migrations/001/021) — ein Zugang lässt sich dort nicht an ein Gerät hängen. Was es gibt, ist das
// Gerät selbst: general_devices führt Benutzername/Passwort schon lange als eigene Felder (Kap.
// "Zugang" in RECORD_TYPES, server.js registerRecordType "general_devices"), maskiert bisher aber
// nur im generischen Datensatz-Dialog, nicht in der Geräteakte. Diese Karte zeigt genau diese
// Felder — dieselbe Komponente (sensitiveWrapHtml/wireSensitiveDisplays, app.js), keine neue
// Entschlüsselung: /api/general-devices/:id/detail liefert nur `has_secret` (Paket doku-passwort),
// Auge/Kopieren holen den Wert per POST /api/general-devices/:id/reveal (Recht + Verlaufseintrag).
function renderAccessCard(d) {
  return `
    <dl class="def-list">
      ${defRow("Benutzername", d.username)}
      <div class="def-row"><dt>Passwort</dt><dd class="mono">${sensitiveWrapHtml("passwort", !!d.has_secret, `/api/general-devices/${d.id}/reveal`)}</dd></div>
    </dl>
    ${!d.username && !d.has_secret ? `<p class="muted">Kein Zugang am Gerät hinterlegt.</p>` : ""}
  `;
}
// Der Wert kommt über data-reveal-url am Element (wireSensitiveDisplays), nicht aus `d`.
function wireAccessCard() {
  wireSensitiveDisplays(view);
}

function renderDocumentsCard(documents) {
  const items = Array.isArray(documents) ? documents : [];
  return `
    <section class="card" data-fold="dokumente">
      <h2>Dokumente &amp; Anhänge</h2>
      ${
        items.length
          ? `<ul class="plain-list">${items
              .map((doc) => `<li><a href="#/kunden/${doc.customer_id}/dokumente/${doc.slug || doc.id}">${escapeHtml(doc.title)}</a></li>`)
              .join("")}</ul>`
          : `<p class="muted">Keine verknüpften Dokumente.</p>`
      }
    </section>`;
}

function defRow(label, value, html) {
  if (value == null || value === "") return "";
  return `<div class="def-row"><dt>${escapeHtml(label)}</dt><dd>${html ? value : escapeHtml(String(value))}</dd></div>`;
}

// --- Karte: Schrankgerät (devices) -------------------------------------------------------------

// Kunde › Geräte › Zeile „nur Schrank" (#/kunden/:id/geraete/r<id>, device-page-ui.js renderRackDevicePage) zeichnet hier
// in opts.container. Seit Design-Welle 3 (DK-03) hat die Seite wie die Agent-Geräteseite einen eigenen Kopf (Pfad Kunden ›
// Kunde › Geräte › Name, H1 = Gerätename, ein Stern, ein Mehr-Menü) und steht nicht mehr im Kundenrahmen.
async function renderRackDeviceFile(customerId, customer, key, detail, opts = {}) {
  const d = detail.device;
  const target = opts.container || view;

  const centralId = customer && customer.central_id;
  const ticketHref = centralId
    ? moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${d.name}`, source: "doku-geraeteakte", device: key })
    : null;

  target.innerHTML = `
    ${pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], [customer.name, `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete`], d.name],
      title: d.name, viewTitle: `${d.name} · ${customer.name}`,
      // Stern wie auf der Geräteseite (Live-Check B1): Schlüssel = Routenschlüssel r<id>.
      lineHtml: `<button type="button" class="fav-star" data-fav="device:${escapeHtml(customerId)}:${escapeHtml(key)}" aria-pressed="false" title="Zu Favoriten" aria-label="Zu Favoriten">${typeof dpIcon === "function" ? dpIcon("star", 18) : ""}</button>`,
      statusHtml: `<span class="muted">${escapeHtml([typeLabel(d.type), d.rack_name, "nur im Schrank dokumentiert"].filter(Boolean).join(" · "))}</span>`,
      actions: `
        <a class="btn btn-secondary" href="#/schrank/${d.rack_id}">Im Schrank ansehen</a>
        ${ticketHref ? `<span id="dev-ticket-new"></span>` : ""}
        ${moreMenuHtml([
          centralId ? { label: "Etikett drucken", action: "labels" } : null,
          meState.canWrite ? { label: "Bearbeiten", href: `#/schrank/${d.rack_id}?geraet=${d.id}` } : null,
          // Netzwerkplan (Paket R, 2026-09-24): hebt diesen Knoten in der Grafik hervor.
          { label: "Im Netzwerkplan zeigen", href: `#/kunden/${customerId}/netzwerkplan?geraet=${key}` },
        ], { actions: true })}` })}

    <div class="work-body is-fit"><div class="work-cols cols-3 dp-overview dp-docu">
      <div class="work-col">
        <section class="card">
          <div class="card-head"><h2>Informationen zum Gerät</h2></div>
          <dl class="kv-list">
            ${dpKv("Typ", typeLabel(d.type))}
            ${dpKv("Schrank", `<a href="#/schrank/${d.rack_id}">${escapeHtml(d.rack_name)}</a>`, { html: true })}
            ${dpKv("Position", d.shelf_id ? `auf einem Fachboden in HE ${d.position_u}, ${Math.round(d.shelf_x_mm || 0)} mm von links` : `${heRangeText(d.position_u, d.height_u)} von ${d.rack_height_u}`)}
            ${rackDeviceModelHtml(d)}
            ${dpKv("Anschlüsse", [d.port_count ? `${d.port_count} RJ45` : "", d.sfp_port_count ? `${d.sfp_port_count} SFP` : "", d.power_port_count ? `${d.power_port_count} Strom` : ""].filter(Boolean).join(", "))}
            ${dpKv("Leistung", Number.isInteger(d.power_w) ? `${d.power_w} W` : "")}
            ${dpKv("Stromquelle", d.power_source)}
            ${dpKv("Anleitung", d.know_url ? `<a href="${escapeHtml(d.know_url)}" target="_blank" rel="noopener">Öffnen</a>` : "", { html: true })}
          </dl>
        </section>
        <section class="card">
          <div class="card-head"><h2>Mit einem Gerät verknüpfen</h2></div>
          <p class="mt-0 muted text-sm">Verknüpft mit einem Eintrag der Geräteliste stehen Zugänge, Wissen, Tickets und Überwachung auf einer Seite.</p>
          <div id="device-file-link-form">${loadingTextHtml("Lädt Geräteliste …")}</div>
        </section>
      </div>
      <div class="work-col is-scroll">
        <section class="card">
          <div class="card-head"><h2>Verkabelung</h2></div>
          <div id="device-file-paths">${loadingTextHtml("Lädt Wege …")}</div>
        </section>
      </div>
      <div class="work-col is-scroll">
        <section class="card">
          <div class="card-head"><h2>Aktivitäten</h2><span class="card-meta"><a href="#/verlauf/${customerId}?q=${encodeURIComponent(`"${d.name}"`)}">Verlauf</a></span></div>
          ${rackDeviceFeedHtml(customerId, key, detail.audit)}
        </section>
        ${(detail.documents || []).length ? renderDocumentsCard(detail.documents) : ""}
        <section class="card" id="device-file-knowledge-card" hidden><div class="card-head"><h2>Wissen</h2></div><div id="device-file-knowledge"></div></section>
      </div>
    </div></div>
  `;
  loadDevicePathsCard(customerId, d);
  wireFolds();
  target.querySelector('[data-action="labels"]')?.addEventListener("click", () => openLabelsForDevices(customerId, [key]));
  mountNewTicketButton(target.querySelector("#dev-ticket-new"), customerId, key, ticketHref, "btn btn-secondary");
  loadLinkForm(customerId, d);
  // Wissen erscheint nur mit Treffern: ein Patchfeld hat selten einen Eintrag.
  loadKnowledgeCard(customerId, key, [d.name, typeLabel(d.type)].filter(Boolean).join(" ")).then(() => {
    const card = document.getElementById("device-file-knowledge-card");
    if (card && card.querySelector("a[href]")) card.hidden = false;
  });
}

// Bibliotheksmodell mit Hersteller, Vermerk zur Anordnung und Quelle (Herstellervorlagen 2026-12-20).
function rackDeviceModelHtml(d) {
  const L = window.dokuRackLibrary;
  const m = L && d.library_model ? L.findModel(d.library_model) : null;
  return m ? dpKv("Modell", `${escapeHtml(m.vendor === L.VENDOR ? m.name : `${m.name} (${m.vendor})`)}${rackLibraryModelNoteHtml(m)}`, { html: true }) : "";
}

// Verlauf des Geräts und seiner Kabel, gebündelt wie „Letzte Änderungen“ beim Kunden (customer-overview-ui.js coRecentRow).
function rackDeviceFeedHtml(customerId, key, audit) {
  const O = window.dokuOverview;
  const rows = (audit || []).map((e) => coRecentRow(e, customerId));
  if (!rows.length) return `<p class="m-0 text-sm muted">Für dieses Gerät wurde noch nichts aufgezeichnet.</p>`;
  return `<ul class="feed-list ov-feed">${O.activityListHtml(rows, O.scopeOf(customerId, key), new Date(), { limit: 10 })}</ul>`;
}

// --- Karte: Verkabelung (Patchen 2026-12-21) ----------------------------------------------------
// Je belegtem Port der ganze Weg (Dose → Patchfeld → Switch …), mit Sprung in den Schrank, der den Weg hervorhebt.
async function loadDevicePathsCard(customerId, d) {
  const box = document.getElementById("device-file-paths");
  if (!box) return;
  let graph;
  try {
    graph = await patchLoadGraph(Number(customerId));
  } catch {
    box.innerHTML = `<p class="muted">Die Wege ließen sich nicht laden.</p>`;
    return;
  }
  const P = window.dokuRackPatch;
  const dev = graph.devices.get(d.id);
  const ports = dev ? [...dev.ports].sort((a, b) => a.port_number - b.port_number).filter((p) => graph.connByPort.has(p.id) || graph.outletByPort.has(p.id)) : [];
  if (!ports.length) {
    box.innerHTML = `<p class="muted">Noch keine Kabel an diesem Gerät.</p>`;
    return;
  }
  box.innerHTML = `<ul class="stripe-list patch-file-paths">${ports
    .map((p) => `<li><a href="#/schrank/${d.rack_id}?weg=${p.id}">${escapeHtml(window.dokuRackModel.portDisplay(p, dev))}</a>: <span class="patch-list-path">${escapeHtml(P.pathText(graph, P.tracePath(graph, p.id)))}</span></li>`)
    .join("")}</ul>`;
}

// --- Karte: Verknüpfen (Live-Befund 1) ----------------------------------------------------------
// Ersetzt den bisherigen Entwicklertext ("general_devices-Eintrag", "PATCH …/inventory") durch
// eine echte Oberfläche: Vorschläge nach Namensähnlichkeit oben (anklickbar, sofort verknüpft),
// darunter eine Auswahl (natives <select>, base-select-gestaltet wie überall — dieselbe
// Rn-Inventory-Auswahl, die schon im Schrank-Bearbeiten-Dialog existiert, hier zusätzlich mit den
// Vorschlägen vorne einsortiert) für den gezielten Griff aus der vollen Liste. Beides ruft
// PATCH /api/devices/:id/inventory (rack-routes.js, existiert bereits) und leitet danach auf die
// g-Akte um — EIN Gerät, eine Akte.
async function loadLinkForm(customerId, d) {
  const el = document.getElementById("device-file-link-form");
  if (!el) return;
  let items;
  try {
    items = (await api(`/api/customers/${customerId}/general-devices-list`)).items || [];
  } catch {
    el.innerHTML = `<p class="muted">Geräteliste nicht verfügbar.</p>`;
    return;
  }
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Für diesen Kunden gibt es noch keine Geräte in der Geräteliste.</p>`;
    return;
  }
  // Verknüpfen schreibt; ohne Schreibrecht ein Hinweis statt Knöpfen, die mit 403 enden.
  if (!meState.canWrite) {
    el.innerHTML = `<p class="muted">Verknüpfen kann, wer Dokumentation bearbeiten darf.</p>`;
    return;
  }
  const suggestions = suggestLinkCandidates(d.name, items);
  const suggestedIds = new Set(suggestions.map((s) => String(s.id)));
  const rest = items.filter((i) => !suggestedIds.has(String(i.id))).sort((a, b) => a.name.localeCompare(b.name, "de"));
  el.innerHTML = `
    ${
      suggestions.length
        ? `<p><strong>Vorschläge</strong></p>
           <ul class="plain-list">
             ${suggestions
               .map(
                 (s) =>
                   `<li>${escapeHtml(s.name)} <button type="button" class="btn btn-secondary btn-sm" data-link-suggest="${s.id}">Verknüpfen</button></li>`
               )
               .join("")}
           </ul>`
        : ""
    }
    <label for="dfl-link-select">${suggestions.length ? "Anderes Gerät" : "Gerät aus der Liste"}</label>
    <select id="dfl-link-select">
      <option value="">— Gerät wählen —</option>
      ${suggestions.length ? `<optgroup label="Vorschläge">${suggestions.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}</optgroup>` : ""}
      <optgroup label="${suggestions.length ? "Übrige Geräte" : "Alle Geräte"}">
        ${rest.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}
      </optgroup>
    </select>
    <div class="mt-2 cluster">
      <button type="button" class="btn btn-primary" id="dfl-link-btn" disabled>Verknüpfen</button>
    </div>
  `;
  const select = document.getElementById("dfl-link-select");
  const btn = document.getElementById("dfl-link-btn");
  select.addEventListener("change", () => { btn.disabled = !select.value; });
  btn.addEventListener("click", () => linkRackDevice(customerId, d.id, select.value));
  el.querySelectorAll("[data-link-suggest]").forEach((b) =>
    b.addEventListener("click", () => linkRackDevice(customerId, d.id, b.dataset.linkSuggest))
  );
}

async function linkRackDevice(customerId, rackDeviceId, generalDeviceId) {
  if (!generalDeviceId) return;
  try {
    await api(`/api/devices/${rackDeviceId}/inventory`, { method: "PATCH", body: JSON.stringify({ general_device_id: Number(generalDeviceId) }) });
  } catch (err) {
    if (window.stackDialog) window.stackDialog.error(err.message || "Verknüpfung fehlgeschlagen.");
    return;
  }
  window.location.hash = `/kunden/${customerId}/geraete/${generalDeviceId}`;
}

// --- Fan-out-Karten: Tickets / Überwachung --------------------------------------------------

// „Ticket anlegen“ im Kopf des Schrankgeräts: erst deaktiviert (fail-closed), dann nach der Antwort
// von tickets (canCreate) freigeschaltet oder mit Grund deaktiviert gelassen. (Die Geräteseite teilt
// sich den Abruf mit ihren Tickets-Karten, device-page-ui.js dpTickets.)
async function mountNewTicketButton(el, customerId, key, href, cls) {
  if (!el || !href) return;
  el.innerHTML = window.deviceTickets.newTicketHtml(href, null, cls);
  let data = null;
  try { data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/tickets`); } catch { data = null; }
  el.innerHTML = window.deviceTickets.newTicketHtml(href, data, cls);
}

// Karte "Runbooks" (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2): dieselbe Form wie die
// Tickets-Karte der Geräteseite (dpFillTickets), status nie nur über Farbe -- statusWord/Fortschritt
// stehen als Text da.
async function loadRunbooksCard(customerId, key) {
  const el = document.getElementById("device-file-runbooks");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/runbooks`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const runs = data.runs || [];
  if (runs.length === 0) {
    el.innerHTML = `<p class="muted">Keine Durchläufe zu diesem Gerät.</p>`;
    return;
  }
  const row = (r) => `<li><a href="${r.url}">${escapeHtml(r.title)}</a> <span class="muted">— ${escapeHtml(r.status)}${r.overdue ? ", überfällig" : ""}${r.progress ? ` (${escapeHtml(r.progress.label || "")})` : ""}</span></li>`;
  el.innerHTML = `<ul class="plain-list">${runs.map(row).join("")}</ul>`;
}

// Karte "Notfallplan" (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4): bleibt komplett
// versteckt, wenn das Gerät nicht als System im Notfallplan geführt wird oder emergency nicht
// erreichbar ist -- anders als "Runbooks"/"Tickets" oben ist das kein Listen-, sondern ein reiner
// Status-Hinweis, der bei "nichts da" keinen eigenen Kartenrahmen braucht.
async function loadEmergencyCard(customerId, key) {
  const card = document.getElementById("device-file-emergency-card");
  const el = document.getElementById("device-file-emergency");
  if (!card || !el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/emergency`);
  } catch {
    return;
  }
  if (!data || data.available === false || !data.system) return;
  const s = data.system;
  el.innerHTML = `<p>Im Notfallplan: Kritikalität ${escapeHtml(s.criticality)}${s.restartOrder ? ` (Wiederanlauf-Reihenfolge ${escapeHtml(String(s.restartOrder))})` : ""} — <a href="${escapeHtml(s.url)}">im Notfallhandbuch öffnen</a></p>`;
  card.hidden = false;
}

async function loadMonitorsCard(customerId, targets) {
  const el = document.getElementById("device-file-monitors");
  if (!el) return;
  if (targets.length === 0) {
    el.innerHTML = `<p class="muted">Kein Ziel (keine IP hinterlegt).</p>`;
    return;
  }
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file-monitors?targets=${encodeURIComponent(targets.join(","))}`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const items = data.items || [];
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Kein Monitor auf dieses Gerät.</p>`;
    return;
  }
  el.innerHTML = `<ul class="plain-list">${items
    .map((m) => `<li><a href="${m.url}">${escapeHtml(m.name)}</a> ${stateBadge(m.state === "up" ? "ok" : m.state === "down" ? "bad" : "unknown", m.state)}</li>`)
    .join("")}</ul>`;
}

// „HE 9“ bei einer Höheneinheit, sonst „HE 9–12“.
const heRangeText = (from, height) => (height > 1 ? `HE ${from}–${from + height - 1}` : `HE ${from}`);

// --- Karte: Verknüpfung (g-Akte eines verknüpften Geräts, Live-Befund 1) ------------------------
// "Im Schrank: <Schrank> HE x" mit Link, plus "Verknüpfung lösen" (stackDialog.confirm statt
// window.confirm). Löst PATCH /api/devices/:rackId/inventory mit general_device_id: null — derselbe
// Endpunkt, den auch das Verknüpfen-Formular der Rack-Akte benutzt (rack-routes.js, bereits
// vorhanden), hier nur in Gegenrichtung aufgerufen.
async function loadRackLinkCard(customerId, key, d) {
  const el = document.getElementById("device-file-link");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/rack-link`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const linked = data && data.linked;
  // Hängt nicht im Schrank, steckt aber direkt an einem Anschluss dort (racks-outside-ui.js).
  const plugged = ((data && data.plugged) || [])
    .map((c) => `<p>Angeschlossen an <a href="#/schrank/${c.rackId}?weg=${c.portId}">${escapeHtml([c.device, c.port].join(", "))}</a> <span class="muted">${escapeHtml([c.rack, c.vlan ? `VLAN ${c.vlan}` : "", c.room].filter(Boolean).join(" · "))}</span></p>`)
    .join("");
  if (!linked) {
    el.innerHTML = plugged || `<p class="muted">Nicht mit einem Schrankgerät verknüpft.</p>`;
    return;
  }
  el.innerHTML = `${plugged}
    <p>Im Schrank: <a href="#/schrank/${linked.rackId}">${escapeHtml(linked.rackName)}</a>
       ${heRangeText(linked.positionU, linked.heightU)}</p>
    ${meState.canWrite ? `<button type="button" class="btn btn-ghost btn-sm" id="dfl-unlink-btn">Verknüpfung lösen</button>` : ""}
  `;
  const unlinkBtn = document.getElementById("dfl-unlink-btn");
  if (unlinkBtn) unlinkBtn.addEventListener("click", async () => {
    if (window.stackDialog && !(await window.stackDialog.confirm(`Verknüpfung zu „${linked.name}“ im Schrank „${linked.rackName}“ wirklich lösen?`, { title: "Verknüpfung lösen", confirmLabel: "Lösen" }))) return;
    try {
      await api(`/api/devices/${linked.deviceId}/inventory`, { method: "PATCH", body: JSON.stringify({ general_device_id: null }) });
      loadRackLinkCard(customerId, key, d);
      if (window.stackDialog) window.stackDialog.notice("Verknüpfung gelöst.");
    } catch (err) {
      if (window.stackDialog) window.stackDialog.error(err.message || "Verknüpfung konnte nicht gelöst werden.");
    }
  });
}

// --- Karte: Wissen (Live-Befund/offener Punkt 6) -------------------------------------------------
// know_url des Schrankgeräts (bei einem verknüpften general_devices-Gerät über rack-link, s. o.)
// plus bis zu 5 know-Treffer zur Modell-/Gerätebezeichnung über know's interne Suche (dasselbe
// Muster wie tickets/lib/know-search.js — hier device-file-routes.js' fetchKnowledge).
async function loadKnowledgeCard(customerId, key, query) {
  const el = document.getElementById("device-file-knowledge");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/knowledge?q=${encodeURIComponent(query || "")}`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const items = data.items || [];
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Keine passenden Wissenseinträge gefunden.</p>`;
    return;
  }
  el.innerHTML = `<ul class="plain-list">${items.map((i) => `<li><a href="${escapeHtml(i.url || "#")}">${escapeHtml(i.title)}</a></li>`).join("")}</ul>`;
}

// --- Mehr-Menü: "In status überwachen" ----------------------------------------------------------

function wireMoreMenuActions(customerId, key, { host, deviceName, centralId, onMonitor }) {
  // Inventar 2 N2: „Etikett drucken" über dieselbe Funktion wie Zeilenmenü und Sammelaktion.
  view.querySelector('[data-action="labels"]')?.addEventListener("click", () =>
    openLabelsForDevices(customerId, [/^g\d+$/.test(key) ? Number(key.slice(1)) : key]));
  const btn = view.querySelector('[data-action="monitor"]');
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!host) {
      if (window.stackDialog) window.stackDialog.warn("Dieses Gerät hat keine IP hinterlegt.");
      return;
    }
    btn.disabled = true;
    try {
      const r = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/monitor`, {
        method: "POST",
        body: JSON.stringify({ host, deviceName }),
      });
      if (window.stackDialog) window.stackDialog.notice(r.existing ? "Es gibt schon einen Monitor auf dieses Ziel." : "Monitor angelegt.");
      await loadMonitorsCard(customerId, [host, deviceName].filter(Boolean));
      if (onMonitor) onMonitor();
    } catch (err) {
      if (window.stackDialog) window.stackDialog.error(err.message || "Monitor konnte nicht angelegt werden.");
    } finally {
      btn.disabled = false;
    }
  });
}

// Deep-Link in eine andere App, im selben Stil wie tickets' moduleUrl() — eigene, kleine Kopie
// statt eines Imports (diese Apps teilen kein gemeinsames Modul dafür), Bauregel 1 (kein
// Hostname im Code) bleibt gewahrt: der Host kommt immer aus window.stack.url().
function moduleUrlDF(slug, path, params) {
  if (!(window.stack && window.stack.url)) return null;
  const base = window.stack.url(slug);
  if (!base) return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v) q.set(k, String(v));
  const qs = q.toString();
  return `${base}${path || ""}${qs ? (String(path || "").includes("?") ? "&" : "?") + qs : ""}`;
}

// --- Filter von RMM › Alle Geräte (kundenübergreifend, offener Punkt 7) ----------------------------
//
// Die Tabelle selbst ist seit dem Ninja-Umbau (2026-09-30) device-table-ui.js (Modus „global"); hier
// bleiben die Filter aus der Adresse (#/rmm/geraete?agent=online&seite=2 …) und die
// API-Adresse, weil sie auch alte Links auflösen. Seitenweise vom Server (Tiefe-Runde 2026-09-26):
// Suche und Filter gehen über den ganzen Bestand, die Kacheln der RMM-Übersicht zeigen direkt auf
// eine gefilterte Liste.
const ALL_DEVICES_AGENT_HASH = { any: "mit", none: "ohne", online: "online", offline: "offline" };

function allDevicesFiltersFromQuery(query) {
  const q = query || new URLSearchParams();
  const agentByHash = Object.fromEntries(Object.entries(ALL_DEVICES_AGENT_HASH).map(([k, v]) => [v, k]));
  // Inventar 2 H2: „Nur mit Problemen" und „Agent offline" sind im Zustandsfilter aufgegangen —
  // alte Adressen (probleme=1, agent=offline) landen dort.
  const stateParam = q.get("zustand") || (q.get("agent") === "offline" ? "offline" : q.get("probleme") === "1" ? "problems" : "");
  return {
    q: q.get("q") || "", type: q.get("typ") || "", location: q.get("standort") || "", customer: q.get("kunde") || "",
    // Kundengruppen (Migration 074): ?gruppe=a,b — Geräte der Kunden in mindestens einer der Gruppen.
    group: q.get("gruppe") || "",
    agent: q.get("agent") === "offline" ? "" : agentByHash[q.get("agent")] || (q.get("filter") === "agent" ? "any" : q.get("filter") === "ohne" ? "none" : ""),
    alerts: q.get("alarme") === "1", reboot: q.get("neustart") === "1",
    // „Älter als 5 Jahre" (Hardwarealter, Migration 073): ?alter=5.
    alter5: q.get("alter") === "5",
    page: Math.min(999999, Math.max(1, Number.parseInt(q.get("seite"), 10) || 1)),
    // D1 (Abschluss-Fixrunde): Zustand aus dem Lagebild (lib/rmm-fleet.js), serverseitig gefiltert.
    state: ALL_DEVICES_STATES.some(([k]) => k === stateParam) ? stateParam : "",
    // Abschluss-Fixrunde 2: Vorgabe „Dringlichkeit" (dringendste zuerst), Alternative Name.
    sort: q.get("sortierung") === "name" ? "name" : "",
    // Paket C (Ninja-Umbau Welle 2): ?filter=<Schlüssel der Gerätegesundheit> — Datensicherung, Virenschutz,
    // Updates, Neustart … (public/rmm-health-map.js); serverseitig als ?flag=. Die Segmente der Kundentabelle
    // „agent" und „ohne" gelten auch hier (mit/ohne Agent).
    flag: filterFlag(q.get("filter")),
  };
}
function filterFlag(value) {
  return window.dokuRmmHealth && window.dokuRmmHealth.isDeviceFilter(value) ? value : "";
}
const ALL_DEVICES_STATES = [["", "Alle"], ["problems", "Mit Befund"], ["offline", "Offline"], ["critical", "Kritisch"], ["warning", "Warnung"], ["ok", "In Ordnung"]];

function allDevicesHash(f, activeOnly = false) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.type) p.set("typ", f.type);
  if (f.location) p.set("standort", f.location);
  if (f.customer) p.set("kunde", f.customer);
  if (f.group) p.set("gruppe", f.group);
  if (f.agent) p.set("agent", ALL_DEVICES_AGENT_HASH[f.agent]);
  if (f.alerts) p.set("alarme", "1");
  if (f.reboot) p.set("neustart", "1");
  if (f.alter5) p.set("alter", "5");
  if (f.state) p.set("zustand", f.state);
  if (f.sort) p.set("sortierung", f.sort);
  if (f.flag) p.set("filter", f.flag);
  if (activeOnly) p.set("aktive", "1");
  if (f.page > 1) p.set("seite", String(f.page));
  const qs = p.toString();
  return `#/rmm/geraete${qs ? `?${qs}` : ""}`;
}

function allDevicesApiUrl(f, activeOnly) {
  const p = new URLSearchParams({ activeOnly: activeOnly ? "1" : "0", page: String(f.page) });
  for (const k of ["q", "type", "location", "customer", "agent", "group"]) if (f[k]) p.set(k, f[k]);
  for (const k of ["alerts", "reboot", "alter5"]) if (f[k]) p.set(k, "1");
  if (f.state) p.set("state", f.state);
  if (f.sort) p.set("sort", f.sort);
  if (f.flag) p.set("flag", f.flag);
  return `/api/device-file-list-all?${p}`;
}
