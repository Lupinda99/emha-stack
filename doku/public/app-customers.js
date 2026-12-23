// Kundenliste, Kunde anbinden, Übernahme, Einrichtung, Kunden-Dashboard
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app.js geladen — Reihenfolge nicht ändern.

// --- Kundenliste ---
// showInactive: modulweiter Zustand statt in localStorage — bewusst flüchtig (Kap. 21, Theme ist
// die einzige Einstellung, die im Cookie überlebt); ein Neuladen zeigt wieder nur aktive Kunden.
let kundenShowInactive = false;

// Zellen der Kundentabelle (Design-Runde 2). Status nie nur farbig — jede Angabe trägt ihr Wort
// oder ihre Einheit, und die Zeichen ✕ / ! / i stehen zusätzlich davor (Bauregel 21). Solange
// die Zahlen nachladen, steht ein Gedankenstrich mit Klartext für Screenreader.
const KUNDEN_PENDING = `<span class="muted" aria-hidden="true">…</span><span class="sr-only">${stackText.LOADING}</span>`;
// Geräte = dokumentierte Geräte; davor steht die Zahl, dahinter, wie es den Agenten geht (DK-05): ein Kunde mit 40 dokumentierten
// Geräten ohne Agent sieht sonst aus wie einer ohne Geräte. Gesund ist leise, nur Offline-Agenten bekommen Farbe.
function kundenDevicesCell(risk) {
  if (!risk) return KUNDEN_PENDING;
  const docs = Number(risk.devicesTotal) || 0;
  const agents = Number(risk.agentsTotal) || 0;
  if (!docs && !agents) return `<span class="muted">keine Geräte</span>`;
  const head = `${docs} ${docs === 1 ? "Gerät" : "Geräte"}`;
  if (risk.agentsTotal === null) return head;   // ohne „RMM ansehen“ weiß die Liste nichts über Agenten
  if (!agents) return `${head} <span class="muted">· kein Agent</span>`;
  const state = risk.agentsOffline > 0
    ? `<span class="st-text st-crit"><span aria-hidden="true">✕</span> ${risk.agentsOffline} von ${agents} Agenten offline</span>`
    : `<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> ${agents} ${agents === 1 ? "Agent" : "Agenten"} erreichbar</span>`;
  return `${head} <span class="muted" aria-hidden="true">·</span> ${state}`;
}
function kundenAlertsCell(risk) {
  if (!risk) return KUNDEN_PENDING;
  return risk.openAlerts > 0
    ? `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${risk.openAlerts} ${risk.openAlerts === 1 ? "Alarm" : "Alarme"}</span>`
    : `<span class="muted">keine</span>`;
}
// Notiz und Schrankzahl klein unter dem Namen (Nachbesserung d2-fix: bei der Umstellung auf die
// Tabelle in Runde 2 gingen beide Angaben aus der früheren Karte verloren, obwohl /api/customers
// sie längst mitliefert — hier nur wieder anzeigen, nichts an der API ändern). Die Notiz bleibt
// einzeilig und gekürzt, der volle Text steht als title-Tooltip.
function kundenNoteHtml(r) {
  const parts = [];
  if (r.racks) parts.push(`${r.racks} ${r.racks === 1 ? "Schrank" : "Schränke"}`);
  if (r.notes) {
    const oneLine = String(r.notes).replace(/\s+/g, " ").trim();
    if (oneLine) {
      const short = oneLine.length > 60 ? oneLine.slice(0, 60) + "…" : oneLine;
      parts.push(`<span title="${escapeHtml(oneLine)}">${escapeHtml(short)}</span>`);
    }
  }
  return parts.length ? `<span class="kunden-hinweise">${parts.join('<span aria-hidden="true"> · </span>')}</span>` : "";
}
// Was es sonst zu tun gibt, klein unter dem Namen — nur, wenn es etwas gibt.
function kundenHintsHtml(risk) {
  if (!risk) return "";
  const parts = [];
  if (risk.expiring > 0) parts.push(`<span class="st-text st-warn"><span aria-hidden="true">!</span> ${risk.expiring} ${risk.expiring === 1 ? "Ablauf" : "Abläufe"} in 30 Tagen</span>`);
  if (risk.pendingSuggestions > 0)
    parts.push(`<span><span aria-hidden="true">i</span> ${risk.pendingSuggestions} ${risk.pendingSuggestions === 1 ? "Vorschlag" : "Vorschläge"} offen</span>`);
  if (risk.mergePending) parts.push(`<span class="st-text st-warn"><span aria-hidden="true">!</span> Zusammenführung nicht nachgezogen</span>`);
  return parts.length ? `<span class="kunden-hinweise">${parts.join('<span aria-hidden="true"> · </span>')}</span>` : "";
}

// Der frühere RMM-Knopf oben rechts (Nutzerwunsch 2026-09-24) steht seit der Knopf-Runde 2026-12-01
// als „RMM-Dashboard" im Mehr-Menü; derselbe Weg ist „Dashboard" in der Seitenleiste.

// Mehr-Menü der Startansicht (Navigations-Umbau Welle 2; seit Vereinfachung Welle 2 ohne Datenpflege). Was hier früher
// stand, liegt jetzt an genau einem Ort: Alle Geräte, RMM-Alarme, Vorfälle, RMM-Verwaltung unter
// RMM (Knopf daneben); Abläufe, Geräte-Vorlagen, Änderungsverlauf, Abgleich, Asset-Typen,
// Fristen-Erinnerungen unter Dokumentations-Einstellungen, Papierkorb/Abgleich in customers, Ausscheiden in settings › Benutzer.
// Knopf-Runde 2026-12-01: neben dem einen Hauptknopf steht nur noch dieses Menü — „Kunde anbinden"
// (Kennung link-customer-btn unverändert) und der Weg ins RMM stehen hier oben statt als eigene Knöpfe.
function dokuStartMoreMenuHtml() {
  return toolsMenuHtml([
    ...(meState.canWrite ? [{ label: "Kunde anbinden", id: "link-customer-btn" }] : []),
    ...(can("rmm.view") ? [{ label: "RMM-Lagebild", href: "#/rmm" }] : []),
    { sep: true },
    { label: "Fristen", href: "#/fristen" }, { label: "Dokumentations-Einstellungen", href: "#/einstellungen" }, { label: "Änderungsverlauf", href: "#/verlauf" },
  ]);
}

// Sortierung der Kundenliste: modulweit wie kundenShowInactive (flüchtig, kein localStorage).
// Standard „Dringlichkeit" — Kunden mit Alarmen oder nicht erreichbaren Agenten zuerst.
let kundenSort = { field: "urgency", dir: "asc" };
// Kundengruppen-Filter der Liste (Auswahl bleibt beim Neuzeichnen), siehe customer-groups-ui.js.
let kundenGroupSel = [];

// Kundenliste als sortierbare Tabelle (Design-Runde 2, Paket d2-doku; vorher eine Karte je Kunde).
// Die Liste steht sofort mit Name und Nummer; Befund (Geräte, Alarme, letzte Änderung) und
// Doku-Stand laden danach mit je EINER Sammelanfrage nach und sortieren die Zeilen dann neu.
async function renderCustomerList() {
  setHeaderPath();
  view.innerHTML = loadingHtml("Lädt Kundenliste …");
  const [{ customers: allCustomers }, groupData] = await Promise.all([api("/api/customers"), window.dokuCustomerGroups.load(api)]);
  const inactiveCount = allCustomers.filter((c) => c.active === false).length;
  const customers = kundenShowInactive ? allCustomers : allCustomers.filter((c) => c.active !== false);
  const L = window.dokuCustomerList;
  const rows = customers.map((c) => ({ id: c.id, name: c.name, number: c.number, active: c.active, central: c.central_id, notes: c.notes, racks: c.rack_count, risk: undefined, score: undefined }));
  let risksFailed = false;
  let scoresFailed = false;
  let query = "";

  const sortHead = (field, label) =>
    `<th scope="col" aria-sort="none" data-sort-field="${field}"><button type="button" class="th-sort">${label}<span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const rmm = can("rmm.view");
  const sortOptions = Object.entries(L.FIELDS)
    .filter(([k]) => rmm || k !== "alerts")
    .map(([k, f]) => `<option value="${k}"${kundenSort.field === k ? " selected" : ""}>${escapeHtml(k === "devices" && !rmm ? "Geräte" : f.label)}</option>`)
    .join("");

  view.innerHTML = `
    ${pageHeadHtml({ crumbs: ["Kunden"], title: "Kunden", viewTitle: "Kunden", introHtml: `IT-Dokumentation je Kunde: Netzwerk, Geräte, Zugänge, Passwörter und Notizen an einem Ort.`, actions: `${meState.canWrite ? `<a class="btn btn-primary" href="${window.dokuNav.starterHref()}" id="new-customer-starter" data-shortcut="new">${PLUS_ICON} Neuen Kunden einrichten</a>` : ""}
        ${dokuStartMoreMenuHtml()}`, })}
    ${
      customers.length === 0 && inactiveCount === 0
        ? `<div class="empty-state">
            ${stackIcon.svg('<rect x="2" y="3" width="20" height="5" rx="1"></rect><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"></path><line x1="10" y1="12" x2="14" y2="12"></line>', 32, { cls: "icon" })}
            <h2>Noch kein Kunde angebunden</h2>
            <p>Kunden werden im Kundenstamm gepflegt und hier angebunden — so gibt es sie im ganzen Stack genau einmal.</p>
            ${meState.canWrite ? `<button class="btn btn-primary" id="empty-link-customer-btn">Kunde anbinden</button>` : ""}
          </div>`
        : `<div class="list-toolbar is-dense" data-filter-fold>
      <div class="list-toolbar-search" role="search">
        <label class="sr-only" for="kunden-search">Kunden und Dokumentation durchsuchen</label>
        <input id="kunden-search" type="search" placeholder="Kunden, Geräte, IPs, Benutzer durchsuchen …" autocomplete="off">
      </div>
      <div class="list-toolbar-filters">
        <label class="sr-only" for="kunden-sort">Sortierung</label>
        <select id="kunden-sort" title="Sortierung">${sortOptions}</select>
        <div id="kunden-groups"></div>
        ${
          inactiveCount > 0
            ? `<label class="check"><input type="checkbox" id="kunden-show-inactive" ${kundenShowInactive ? "checked" : ""}> ${inactiveCount} inaktive anzeigen</label>`
            : ""
        }
      </div>
      <div class="list-toolbar-actions"><span class="muted text-sm" id="kunden-count" role="status"></span></div>
    </div>
    <div id="kunden-search-results" class="hidden"></div>
    <div class="table-wrap is-framed"><table class="data-table is-dense" id="customer-table" data-caption="Kunden">
      <thead><tr>
        ${sortHead("name", "Kunde")}
        ${sortHead("number", "Kundennr.")}
        ${sortHead("score", "Doku-Stand")}
        ${sortHead("devices", "Geräte")}
        ${rmm ? sortHead("alerts", "Offene Alarme") : ""}
        ${sortHead("changed", "Letzte Änderung")}
        <th scope="col"><span class="sr-only">Aktionen</span></th>
      </tr></thead>
      <tbody></tbody>
    </table></div>
    <p class="muted hidden" id="kunden-filter-empty">Kein Kunde passt zu diesem Filter. <button type="button" class="btn btn-ghost btn-sm" id="kunden-filter-reset">Filter zurücksetzen</button></p>`
    }
  `;
  document.getElementById("link-customer-btn")?.addEventListener("click", () => openLinkCustomerDialog());
  document.getElementById("empty-link-customer-btn")?.addEventListener("click", () => openLinkCustomerDialog());
  wireToolsMenu();
  const table = document.getElementById("customer-table");
  if (!table) return;
  const tbody = table.querySelector("tbody");

  const rowHtml = (r) => {
    const risk = risksFailed ? null : r.risk;
    const fail = `<span class="muted">– nicht abrufbar</span>`;
    const scoreCell = scoresFailed ? fail : r.score === undefined ? KUNDEN_PENDING : r.score === null ? `<span class="muted">–</span>` : completenessBadgeHtml(r.score);
    const changed = risk && risk.lastActivityAt ? window.stackFormat.date(risk.lastActivityAt) : risk ? `<span class="muted">–</span>` : risksFailed ? fail : KUNDEN_PENDING;
    // Handy: der Doku-Stand steht in der Meta-Zeile (nicht als „status“ neben dem Titel), damit der Titel die volle Kartenbreite hat.
    return `<tr data-row-menu="doku-customer" data-customer-id="${r.id}" data-central="${escapeHtml(r.central || "")}">
      <td data-card="title" class="kunden-name-cell">
        <a class="row-link" href="#/kunden/${r.id}">${escapeHtml(r.name)}</a>
        ${r.active === false ? `<span class="st-text st-crit"><span aria-hidden="true">–</span> inaktiv</span>` : ""}
        ${kundenNoteHtml(r)}
        ${kundenHintsHtml(risk)}
      </td>
      <td data-card="meta" class="muted">${r.number ? `<span class="ident">${escapeHtml(r.number)}</span>` : "–"}</td>
      <td data-card="meta">${scoreCell}</td>
      <td data-card="meta">${risksFailed ? fail : kundenDevicesCell(risk)}</td>
      ${rmm ? `<td data-card="meta">${risksFailed ? fail : kundenAlertsCell(risk)}</td>` : ""}
      <td data-card="meta" class="kunden-changed">${changed}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${r.name}`) : ""}</td>
    </tr>`;
  };

  function draw() {
    // Sortieren/Suchen/Nachladen bauen die tbody komplett neu — der Fokus (Zeile oder
    // Zeilenmenü-Knopf) ginge sonst verloren. Über data-customer-id wiederfinden (Nachbesserung
    // d2-fix), dieselbe Kennung wie im Zeilenmenü (data-row-menu="doku-customer").
    const activeEl = document.activeElement;
    const activeRow = activeEl && activeEl.closest ? activeEl.closest("tr[data-customer-id]") : null;
    const focusId = activeRow ? activeRow.getAttribute("data-customer-id") : null;
    const focusMenu = !!(focusId && activeEl.closest(".row-menu-cell"));
    const shown = L.sortCustomers(L.filterCustomers(window.dokuCustomerGroups.filterRows(rows, kundenGroupSel, groupData && groupData.members), query), kundenSort.field, kundenSort.dir);
    const narrowed = Boolean(query) || kundenGroupSel.length > 0;
    tbody.innerHTML = rows.length
      ? shown.map(rowHtml).join("")
      : `<tr><td colspan="${rmm ? 7 : 6}" class="muted">Kein aktiver Kunde — die inaktiven blendet das Kästchen oben ein.</td></tr>`;
    if (focusId) {
      const row = tbody.querySelector(`tr[data-customer-id="${CSS.escape(focusId)}"]`);
      const target = row && (focusMenu ? row.querySelector(".row-menu-btn") : row.querySelector(".row-link"));
      if (target) target.focus();
    }
    table.querySelectorAll("th[data-sort-field]").forEach((th) => {
      const active = th.dataset.sortField === kundenSort.field;
      th.setAttribute("aria-sort", active ? (kundenSort.dir === "asc" ? "ascending" : "descending") : "none");
      th.querySelector(".sort-arrow").textContent = active ? (kundenSort.dir === "asc" ? "↑" : "↓") : "";
    });
    document.getElementById("kunden-sort").value = kundenSort.field;
    document.getElementById("kunden-count").textContent = narrowed
      ? `${shown.length} von ${rows.length}`
      : `${rows.length} ${rows.length === 1 ? "Kunde" : "Kunden"}`;
    document.getElementById("kunden-filter-empty").classList.toggle("hidden", shown.length > 0 || !narrowed);
  }
  // Kundengruppen: Mehrfachauswahl als Chips (ohne Gruppen im Kundenstamm erscheint nichts).
  let groupMount = null;
  const groupHost = document.getElementById("kunden-groups");
  if (groupHost && groupData && groupData.groups.length) {
    groupMount = window.dokuCustomerGroups.mount(groupHost, { groups: groupData.groups, selected: kundenGroupSel, label: "Kundengruppe", onChange: (ids) => { kundenGroupSel = ids; draw(); } });
    kundenGroupSel = groupMount.get();
  } else {
    kundenGroupSel = [];
  }
  draw();

  table.querySelectorAll("th[data-sort-field] .th-sort").forEach((btn) =>
    btn.addEventListener("click", () => {
      const field = btn.closest("th").dataset.sortField;
      if (kundenSort.field === field) kundenSort.dir = kundenSort.dir === "asc" ? "desc" : "asc";
      else kundenSort = { field, dir: L.FIELDS[field].firstDir };
      draw();
    })
  );
  document.getElementById("kunden-sort").addEventListener("change", (ev) => {
    const field = ev.target.value;
    kundenSort = { field, dir: L.FIELDS[field].firstDir };
    draw();
  });
  document.getElementById("kunden-show-inactive")?.addEventListener("change", (ev) => {
    kundenShowInactive = ev.target.checked;
    renderCustomerList();
  });

  // Befund je Kunde (/api/customer-risks) und Doku-Reifegrad (/api/customer-completeness):
  // beide nachgeladen, damit die Liste nicht auf sie wartet; jede darf für sich scheitern.
  api("/api/customer-risks")
    .then(({ risks }) => {
      const byId = new Map(risks.map((r) => [String(r.id), r]));
      rows.forEach((r) => (r.risk = byId.get(String(r.id)) || null));
    })
    .catch(() => (risksFailed = true))
    .then(() => view.contains(table) && draw());
  loadCompletenessScores()
    .then((scores) => rows.forEach((r) => (r.score = scores.has(String(r.id)) ? scores.get(String(r.id)) : null)))
    .catch(() => (scoresFailed = true))
    .then(() => view.contains(table) && draw());

  // Ein Feld für beides: tippen filtert sofort die Kundenliste (lokal, ohne Anfrage), und ab
  // zwei Zeichen kommen zusätzlich die Volltexttreffer aus der ganzen Dokumentation dazu.
  const searchInput = document.getElementById("kunden-search");
  const searchResultsEl = document.getElementById("kunden-search-results");
  let kundenSearchTimeout;

  document.getElementById("kunden-filter-reset")?.addEventListener("click", () => {
    if (groupMount) { groupMount.set([]); kundenGroupSel = []; }
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input"));
    searchInput.focus();
  });

  searchInput.addEventListener("input", () => {
    clearTimeout(kundenSearchTimeout);
    const q = searchInput.value.trim();
    query = q;
    draw();
    if (q.length < 2) {
      searchResultsEl.classList.add("hidden");
      searchResultsEl.innerHTML = "";
      return;
    }
    kundenSearchTimeout = setTimeout(() => runKundenSearch(q), 300);
  });

  async function runKundenSearch(q) {
    searchResultsEl.classList.remove("hidden");
    searchResultsEl.innerHTML = `<p class="muted" role="status">Sucht „${escapeHtml(q)}“ …</p>`;
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (searchInput.value.trim() !== q) return; // a newer keystroke already superseded this request
    if (results.length === 0) {
      searchResultsEl.innerHTML = `<p class="muted">Keine Treffer in der Dokumentation.</p>`;
      return;
    }
    searchResultsEl.innerHTML = `<h2 class="sr-only">Treffer in der Dokumentation</h2>
      <div class="table-wrap"><table class="data-table" data-caption="Treffer in der Dokumentation">
      <thead><tr><th scope="col">Typ</th><th scope="col">Treffer</th><th scope="col">Kunde</th></tr></thead>
      <tbody>
        ${results
          .map(
            (r) => `
          <tr>
            <td>${escapeHtml(r.type)}</td>
            <td><a href="#${escapeHtml(r.link)}">${escapeHtml(r.label)}</a>${r.matchReason ? `<div class="text-xs muted">Treffer: ${escapeHtml(r.matchReason)}</div>` : ""}</td>
            <td>${escapeHtml(r.customerName)}</td>
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`;
  }
}

// --- „Kunde anbinden" (Auftrag Punkt 1) ---------------------------------------------------------
//
// Ersetzt „+ Neuer Kunde". Ein Kunde entsteht im Kundenstamm, nicht in doku — hier wird er nur
// ausgewählt und angebunden. Damit kann kein Kunde mehr in doku existieren, den der Kundenstamm
// nicht kennt (und der beim nächsten Abgleich als Dublette auftaucht).
function openLinkCustomerDialog() {
  openDialog(`
    <h2>Kunde anbinden</h2>
    <p class="text-sm measure muted">
      Kunden werden im Kundenstamm gepflegt. Wähle hier den Kunden aus, dessen IT-Dokumentation
      du hier führen möchtest.
    </p>
    <label for="link-customer-search">Kunde suchen</label>
    <input id="link-customer-search" type="text" autofocus placeholder="Name oder Kundennummer">
    <div id="link-customer-list">
      ${loadingTextHtml("Lädt Kundenstamm …")}
    </div>
    <div id="link-customer-error" class="form-error field-error"></div>
    <div class="actions">
      <a class="btn btn-primary" href="${window.dokuNav.starterHref()}" id="link-customer-starter">Neuen Kunden einrichten</a>
      <button type="button" class="btn btn-ghost" id="link-customer-cancel">Abbrechen</button>
    </div>
  `);
  document.getElementById("link-customer-cancel").addEventListener("click", closeDialog);
  document.getElementById("link-customer-starter").addEventListener("click", closeDialog);
  const listEl = document.getElementById("link-customer-list");
  const errEl = document.getElementById("link-customer-error");
  const searchEl = document.getElementById("link-customer-search");
  let all = [];

  function draw() {
    const q = searchEl.value.trim().toLowerCase();
    const hits = all.filter((c) => !q || `${c.name} ${c.number || ""}`.toLowerCase().includes(q));
    if (hits.length === 0) {
      listEl.innerHTML = `<p class="muted">Kein Kunde im Kundenstamm passt dazu.</p>`;
      return;
    }
    listEl.innerHTML = `<ul class="rel-list">${hits
      .slice(0, 100)
      .map(
        (c) => `<li class="gap-3 flex-wrap rel-item">
          <strong>${escapeHtml(c.name)}</strong>
          <span class="text-xs muted">${c.number ? `<span class="ident">${escapeHtml(c.number)}</span>` : "ohne Nummer"} · ${
            c.device_count + c.rack_count > 0 ? `${c.device_count} Geräte, ${c.rack_count} Schränke dokumentiert` : "noch nichts dokumentiert"
          }${c.active === false ? " · im Kundenstamm inaktiv" : ""}</span>
          <button type="button" class="ml-auto btn btn-primary btn-sm link-customer-pick" data-central="${escapeHtml(c.central_id)}" data-name="${escapeHtml(c.name)}"
                  data-leer="${c.device_count + c.rack_count === 0 ? "1" : "0"}">Anbinden</button>
        </li>`
      )
      .join("")}</ul>`;
    listEl.querySelectorAll(".link-customer-pick").forEach((btn) =>
      btn.addEventListener("click", async () => {
        stackDialog.clearFieldError(errorScope(errEl));
        btn.disabled = true;
        try {
          const { customer } = await api("/api/customers/anbinden", {
            method: "POST",
            body: JSON.stringify({ centralId: btn.dataset.central }),
          });
          closeDialog();
          // Ist zu diesem Kunden in doku noch nichts dokumentiert, geht es direkt in den Kunden-Starter
          // (Übernehmen: der Kunde steht schon im Kundenstamm) statt auf eine leere Kundenseite.
          if (btn.dataset.leer === "1") {
            window.location.hash = window.dokuNav.starterHref(null, new URLSearchParams({ uebernehmen: btn.dataset.central, name: btn.dataset.name }).toString());
          } else {
            window.location.hash = `/kunden/${customer.id}`;
          }
        } catch (err) {
          btn.disabled = false;
          stackDialog.fieldError(errorScope(errEl), err.message);
        }
      })
    );
  }

  searchEl.addEventListener("input", draw);
  api("/api/customers/anbindbar")
    .then(({ customers }) => {
      all = customers;
      draw();
    })
    .catch((err) => {
      listEl.innerHTML = `<div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div>`;
    });
}

// Nur noch Bearbeiten: angelegt wird im Kundenstamm, angebunden über openLinkCustomerDialog
// (Auftrag Punkt 1). Der frühere Anlege-Zweig ist weg, damit es keinen zweiten Weg zu einem
// Kunden gibt, den der Kundenstamm nicht kennt.
function openCustomerDialog(customer, onSaved) {
  if (!customer) return;
  openDialog(`
    <h2>Kunde bearbeiten</h2>
    <form id="customer-form">
      <label for="c-name">Name</label>
      <input id="c-name" name="name" type="text" required autofocus value="${escapeHtml(customer.name)}">
      <p class="mt-1 mb-2 mx-0 text-xs muted">
        Anschrift und Ansprechpartner werden im Kundenstamm gepflegt${
          customer.central_id
            ? ` — <a href="${escapeHtml(window.stack && window.stack.url ? window.stack.url("customers") : "")}#/kunden/${encodeURIComponent(customer.central_id)}" target="_blank" rel="noopener">dort öffnen</a>`
            : ""
        }.
      </p>
      <label for="c-notes">Notizen (nur in der Dokumentation) <span class="muted">(optional)</span></label>
      <textarea id="c-notes" name="notes" rows="2">${escapeHtml(customer.notes || "")}</textarea>
      <div id="c-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="c-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  document.getElementById("c-cancel").addEventListener("click", closeDialog);
  document.getElementById("customer-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const payload = { name: fd.get("name"), notes: fd.get("notes") };
    try {
      await api(`/api/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      closeDialog();
      // Redraw whichever page opened this dialog (see openLocationDialog's onSaved for the same
      // reasoning) — editing the customer from the Dashboard must not drop you on the rack list.
      if (onSaved) onSaved();
      else route();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("c-error")), err.message);
    }
  });
}

// Datensätze übernehmen (#/uebernahme): was der Kundenstamm zusammengeführt hat und in der Dokumentation noch an der
// Quellzeile hängt (Migration 019). Der Abgleich selbst (Befunde, App-Zustand, nicht übernommene Kunden) ist seit
// Vereinfachung Welle 2 nur noch in customers; sein Befund „Zusammenführung nicht nachgezogen“ führt hierher. Kein
// Automatismus — pro Befund eine Vorschau mit Zählung je Tabelle und eine Bestätigung, in der der Name des
// Quellkunden abgetippt werden muss.
async function renderTakeoverView() {
  setHeaderPath("Datensätze übernehmen");
  view.innerHTML = loadingHtml("Lädt Zusammenführungen …");
  const data = await api("/api/customers/merge-befunde");
  const findings = data.mergedSourcesWithData || [];
  const customersUrl = window.stack && window.stack.url ? `${window.stack.url("customers")}/#/abgleich` : "";
  view.innerHTML = `
    ${pageHeadHtml({ crumbs: [["Dokumentation", "#/"], "Datensätze übernehmen"], title: "Datensätze übernehmen", introHtml: `Führt der Kundenstamm zwei Kunden zusammen, bleiben Geräte, Dokumente und Zugänge in der Dokumentation beim bisherigen Kunden stehen. Das ist Absicht: ein automatisches Umhängen wäre nicht zurückzunehmen. Hier steht, was nachzuziehen ist.`, actions: `${customersUrl ? `<a class="btn btn-ghost" href="${escapeHtml(customersUrl)}">Zum Abgleich im Kundenstamm</a>` : ""}`, })}
    <section class="mt-4 dash-card">
      <header class="dash-card-head"><h2>Zusammenführungen mit Datenbestand</h2>
        <span class="${findings.length > 0 ? "st-text st-warn" : "st-text st-ok is-quiet"}"><span aria-hidden="true">${findings.length > 0 ? "!" : "✓"}</span> ${findings.length}</span>
      </header>
      ${
        findings.length === 0
          ? `<p class="muted">Nichts nachzuziehen.</p>`
          : `<div class="table-wrap"><table class="data-table" data-caption="Zusammenführungen mit Datenbestand">
              <thead><tr><th scope="col">Quellkunde</th><th scope="col">Zielkunde</th><th scope="col">Datensätze</th><th scope="col">Bemerkt</th><th scope="col">Aktion</th></tr></thead>
              <tbody>${findings
                .map(
                  (f) => `<tr>
                    <td>${escapeHtml(f.name)}</td>
                    <td>${f.targetName ? escapeHtml(f.targetName) : `<span class="st-text st-warn"><span aria-hidden="true">!</span> in der Dokumentation nicht angebunden</span>`}</td>
                    <td>${f.rows}</td>
                    <td>${f.seenAt ? escapeHtml(window.stackFormat.date(f.seenAt)) : "—"}</td>
                    <td>${
                      meState.isAdmin && f.targetLocalId
                        ? `<button type="button" class="btn btn-ghost btn-sm takeover-btn" data-source="${f.localId}" data-target="${f.targetLocalId}">Datensätze übernehmen</button>`
                        : `<span class="muted">${meState.isAdmin ? "Ziel fehlt" : "nur Admins"}</span>`
                    }</td>
                  </tr>`
                )
                .join("")}</tbody></table></div>`
      }
    </section>`;
  view.querySelectorAll(".takeover-btn").forEach((btn) =>
    btn.addEventListener("click", () => openTakeoverDialog(Number(btn.dataset.source), Number(btn.dataset.target)))
  );
}

// Vorschau mit Zählung je Tabelle, dann Bestätigung mit dem Objekt selbst (Sicherheitsbericht 4).
async function openTakeoverDialog(sourceId, targetId) {
  openDialog(`<h2>Datensätze übernehmen</h2>${loadingTextHtml("Zählt die betroffenen Datensätze …")}`);
  let data;
  try {
    data = await api(`/api/customers/${sourceId}/uebernahme-vorschau?target=${targetId}`);
  } catch (err) {
    openDialog(`<h2>Datensätze übernehmen</h2><div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div>
      <div class="actions"><button type="button" class="btn btn-ghost" id="to-close">Schließen</button></div>`);
    document.getElementById("to-close").addEventListener("click", closeDialog);
    return;
  }
  openDialog(`
    <h2>Datensätze von „${escapeHtml(data.source.name)}“ nach „${escapeHtml(data.target.name)}“ übernehmen</h2>
    <p class="text-sm measure muted">
      <strong>${data.total} ${data.total === 1 ? "Datensatz ist" : "Datensätze sind"} betroffen.</strong>
      Sie wechseln dauerhaft zum Zielkunden. Der Quellkunde bleibt als inaktive Zeile stehen, damit
      nichts verschwindet — rückgängig macht das nur ein Zurückspielen der Sicherung.
    </p>
    ${
      data.encrypted && data.encrypted.total > 0
        ? `<p class="text-sm measure muted">
             <strong>${data.encrypted.total} ${data.encrypted.total === 1 ? "verschlüsseltes Feld wird" : "verschlüsselte Felder werden"} umgeschlüsselt</strong>
             (${escapeHtml(data.encrypted.perColumn.map((c) => `${c.column}: ${c.n}`).join(", "))}).
             Passwörter sind an ihren Kunden gebunden; ohne diesen Schritt wären sie nach der
             Übernahme nicht mehr lesbar. Lässt sich auch nur eines nicht entschlüsseln, bricht die
             Übernahme ab und es wird nichts verändert.
           </p>`
        : ""
    }
    ${
      data.encrypted && data.encrypted.trashRows > 0
        ? `<p class="text-sm measure muted">
             ${data.encrypted.trashRows} ${
               data.encrypted.trashRows === 1 ? "Eintrag im Papierkorb wechselt" : "Einträge im Papierkorb wechseln"
             } mit zum Zielkunden und ${data.encrypted.trashRows === 1 ? "wird" : "werden"} mit umgeschlüsselt.
           </p>`
        : ""
    }
    ${
      data.counts.length === 0
        ? `<p class="muted">Es gibt nichts zu übernehmen.</p>`
        : `<div class="table-wrap"><table class="data-table" data-caption="Betroffene Datensätze je Tabelle">
            <thead><tr><th scope="col">Bereich</th><th scope="col">Datensätze</th></tr></thead>
            <tbody>${data.counts.map((c) => `<tr><td>${escapeHtml(c.table)}</td><td>${c.n}</td></tr>`).join("")}</tbody>
          </table></div>`
    }
    <label for="to-confirm">Zum Bestätigen den Namen des Quellkunden eintippen</label>
    <input id="to-confirm" type="text" autocomplete="off" placeholder="${escapeHtml(data.source.name)}">
    <div class="form-error field-error" id="to-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="to-cancel">Abbrechen</button>
      <button type="button" class="btn btn-danger" id="to-go"${data.total === 0 ? " disabled" : ""}>Übernehmen</button>
    </div>
  `);
  document.getElementById("to-cancel").addEventListener("click", closeDialog);
  document.getElementById("to-go").addEventListener("click", async () => {
    const errEl = document.getElementById("to-error");
    stackDialog.clearFieldError(errorScope(errEl));
    try {
      const result = await api(`/api/customers/${sourceId}/uebernehmen`, {
        method: "POST",
        body: JSON.stringify({ targetId, confirm: document.getElementById("to-confirm").value }),
      });
      closeDialog();
      stackDialog.notice(`${result.moved} Datensätze übernommen, ${result.rekeyed} verschlüsselte Felder umgeschlüsselt.`);
      renderReconcileView();
    } catch (err) {
      stackDialog.fieldError(errorScope(errEl), err.message);
    }
  });
}

// Der frühere Einrichtungsassistent (Schränke kurz anlegen, dann Geräte-Import) ist im Kunden-Starter aufgegangen
// (app-starter.js, #/kunde-einrichten, Abschnitte Schränke und Geräte).

// Consumed once by renderRecordListSection right after the Geräte-Tab actually renders — set here
// rather than calling renderCombinedImportStep1 directly, since getting there goes through the
// async hash router (fetches customer + tab data first). Carries the Standort the import was
// started from (Kunden-Dashboard → Standort-Zeile), so the devices land at the right site instead
// of "ohne Standort"; null means "der Kunde allgemein".
let pendingCombinedImport = null;
// Dasselbe für den Gesamt-Import einer Excel-Mappe aus dem Einstiegsdialog.
let pendingWorkbookImport = false;

// Der erklärende Einstieg in den Geräte-Import: was man hochladen kann und was daraus wird.
// Lief früher ausschließlich einmalig im Anlege-Assistenten eines neuen Kunden und war danach nie
// wieder erreichbar ("das Import-Fenster kommt immer nur am Anfang") — jetzt hängt er zusätzlich am
// Kunden-Dashboard und an jeder Standort-Zeile.
// `options.locationId`  — Standort, in den importiert wird (Standort-Zeile im Dashboard)
// `options.onSkip`      — was "Später" tut; ohne Angabe schließt der Dialog einfach.
function openImportStartDialog(customerId, customerName, options) {
  const opts = options || {};
  openDialog(`
    <h2>Daten importieren</h2>
    <p class="mt-0 muted">Kunde: <strong>${escapeHtml(customerName)}</strong>${opts.locationName ? ` · Standort: <strong>${escapeHtml(opts.locationName)}</strong>` : ""}</p>
    <p class="muted">
      Windows-Server-Export-Skript auf dem Server laufen lassen, optional einen Netzwerk-Scan
      (Advanced IP Scanner) oder RMM-Export dazu vorbereiten, dann alles zusammen hochladen —
      Server, Netzwerk-Daten, Benutzer und Geräte werden zusammengeführt, mit dem vorhandenen
      Bestand abgeglichen und erst nach deiner Bestätigung gespeichert.
    </p>
    <p class="muted">
      Das Skript liest auch DHCP-Reservierungen, DNS-Einträge, virtuelle Maschinen und
      Netzwerkdrucker aus — also die Geräte, die in keiner Domäne stehen.
    </p>
    <p class="muted">
      Die IT-Doku liegt schon als Excel-Mappe vor (Geräte, Benutzer, Zugänge, Lizenzen)? Dann alle
      Blätter auf einmal übernehmen.
    </p>
    <div class="mt-4 justify-end actions">
      <button type="button" class="btn btn-ghost" id="setup-doku-skip">${opts.onSkip ? "Später" : "Abbrechen"}</button>
      <button type="button" class="btn btn-secondary" id="setup-doku-workbook">Excel-Mappe</button>
      <button type="button" class="btn btn-primary" id="setup-doku-go">Geräte importieren</button>
    </div>
  `);
  document.getElementById("setup-doku-skip").addEventListener("click", () => {
    closeDialog();
    if (opts.onSkip) opts.onSkip();
  });
  document.getElementById("setup-doku-workbook").addEventListener("click", () => {
    closeDialog();
    pendingWorkbookImport = true;
    const target = `#/kunden/${customerId}/geraete`;
    if (window.location.hash === target) route();
    else window.location.hash = target;
  });
  document.getElementById("setup-doku-go").addEventListener("click", () => {
    closeDialog();
    pendingCombinedImport = { locationId: opts.locationId || null };
    // Der Import läuft in Kunde › Geräte (Abschluss-Fixrunde 2); steht man schon dort, neu zeichnen.
    const target = `#/kunden/${customerId}/geraete`;
    if (window.location.hash === target) route();
    else window.location.hash = target;
  });
}

// --- Kunden-Dashboard (Landing-Page eines Kunden) ---
// The first screen when you open a customer. Its job is orientation, not data entry: how big is
// this customer, where are they, what needs attention, what changed — with one click to whichever
// working surface answers the next question. Every number here is a link to where that data lives;
// a figure you can't act on has no business on a landing page.

// Shared by the dashboard and the Schränke page's Werkzeuge menu — both offer "Alles exportieren",
// and the re-entrancy/blob-download handling is identical (see the comment at the Schränke call site
// for why it's a plain flag rather than a disabled-button state).
function wireExportAllButton(btnId, customerId, customerName) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  let running = false;
  btn.addEventListener("click", async () => {
    if (running) return;
    running = true;
    try {
      const res = await fetchRaw(`/api/customers/${customerId}/export-all`);
      if (!res.ok) throw new Error(`Der Export ist fehlgeschlagen. ${friendlyFetchError(null, res, await res.json().catch(() => null))}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${customerName} - Export.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      running = false;
    }
  });
}

// Kennzahl im gemeinsamen Baustein `.kpi-grid > .kpi` (shared/tokens.css, Design-Runde 2): Zahl
// oben, Bezeichnung darunter, Zusatz als `.kpi-meta`. `tone` ("st-crit" | "st-warn" | "is-quiet" | "is-info"; gesund ist leise, nie grün)
// färbt die linke Kante; Zeichen vor der Bezeichnung setzt tokens.css (Status nie nur Farbe).
function kpiTileHtml({ label, value, sub, tone, href }) {
  return `<a class="kpi${tone ? ` ${tone}` : ""}" href="${href}">
    <span class="kpi-value">${escapeHtml(String(value ?? ""))}</span>
    <span class="kpi-label">${escapeHtml(label)}</span>
    ${sub ? `<span class="kpi-meta">${escapeHtml(sub)}</span>` : ""}
  </a>`;
}

// renderCustomerDashboard (Kunde › Überblick, #/kunden/:id) steht seit dem Ninja-Umbau Welle 2 in
// customer-overview-ui.js: drei Spalten mit den Geräten, Betriebszustand und Gerätegesundheit des Kunden,
// Ausgeführten Aktionen und der Karte Dokumentation (alle bisherigen Kacheln, Reifegrad, Standorte).

// --- Kunde-Detail ---
// Die frühere Schränke-Seite (#/kunden/:id/schraenke, renderCustomerDetail) ist seit der
// Übersicht-Runde 2026-09-22 der Reiter „Schränke" der Kundenseite: renderRacksSection und
// openNewRackDialog stehen bei drawItDoku, die alte Adresse leitet in route() dorthin um.

