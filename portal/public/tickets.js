// Ticketliste (Schritt 2, nur lesen). Jede Ausgabe geht über textContent -- kein innerHTML mit
// Werten aus der Antwort (Titel, Meldername kommen letztlich von Kunden/Mitarbeitern).
"use strict";
(function () {
  const C = window.portalCommon;
  const list = document.getElementById("list");
  const empty = document.getElementById("empty");
  const emptyText = document.getElementById("empty-text");
  const tabs = { offen: document.getElementById("tab-offen"), erledigt: document.getElementById("tab-erledigt"), alle: document.getElementById("tab-alle") };
  const filterForm = document.getElementById("filter-form");
  const searchFilter = document.getElementById("search-filter");
  const statusFilter = document.getElementById("status-filter");
  const sortFilter = document.getElementById("sort-filter");
  const mineWrap = document.getElementById("mine-wrap");
  const mineFilter = document.getElementById("mine-filter");

  const moreWrap = document.getElementById("more-wrap");
  const loadMoreBtn = document.getElementById("load-more");

  let state = "offen";
  let page = 1;
  let filterTimer = null;

  function badgeClass(status) {
    if (status === "geloest" || status === "geschlossen") return "badge-ok";
    if (status === "wartet_kunde") return "badge-warn";
    return "badge-info";
  }

  function renderRow(t) {
    const a = document.createElement("a");
    a.className = "list-row";
    a.href = `/ticket.html?ref=${encodeURIComponent(t.ref)}`;

    const main = document.createElement("div");
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = `${t.label} · ${t.title}`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = t.mine ? "Von Ihnen gemeldet" : (t.reporterName || "");
    main.appendChild(name);
    main.appendChild(meta);

    const badge = document.createElement("span");
    badge.className = `badge ${badgeClass(t.status)}`;
    badge.textContent = t.statusWord;

    a.appendChild(main);
    a.appendChild(badge);
    return a;
  }

  // Tiefe-Audit A4 (portal, Befund 4): 50 je Seite, "Weitere Vorgänge laden" hängt die nächste
  // Seite an -- vorher waren ältere Vorgänge ab dem 51. nicht mehr erreichbar.
  async function load({ append = false } = {}) {
    if (!append) {
      page = 1;
      list.textContent = "";
    }
    empty.hidden = true;
    const qs = new URLSearchParams({ state, page: String(page) });
    const q = searchFilter.value.trim();
    if (q) qs.set("q", q);
    if (statusFilter.value) qs.set("status", statusFilter.value);
    if (sortFilter.value === "created") qs.set("sort", "created");
    if (!mineWrap.hidden && mineFilter.checked) qs.set("mine", "1");
    loadMoreBtn.disabled = true;
    const r = await C.api("GET", `/api/tickets?${qs.toString()}`);
    loadMoreBtn.disabled = false;
    if (!r.ok) {
      window.stackDialog.error(r.data.error || "Vorgänge sind gerade nicht erreichbar.");
      return;
    }
    const tickets = r.data.tickets || [];
    if (!append) fillStatuses(r.data.statuses || []);
    moreWrap.hidden = !r.data.hasMore;
    if (!tickets.length && !append) {
      const filtered = searchFilter.value.trim() || statusFilter.value || (!mineWrap.hidden && mineFilter.checked);
      emptyText.textContent = filtered ? "Keine Vorgänge passen zu Ihrer Suche." : state === "offen" ? "Aktuell liegt nichts Offenes vor." : state === "erledigt" ? "Es liegt noch nichts Erledigtes vor." : "Es liegen noch keine Vorgänge vor.";
      empty.hidden = false;
      return;
    }
    for (const t of tickets) list.appendChild(renderRow(t));
  }

  // Statusauswahl passend zum Reiter (tickets liefert die Liste mit Klartext); die gewählte
  // Auswahl bleibt, solange es sie im Reiter gibt.
  function fillStatuses(statuses) {
    const keep = statusFilter.value;
    statusFilter.textContent = "";
    statusFilter.appendChild(C.el("option", { value: "" }, "Alle Status"));
    for (const st of statuses) statusFilter.appendChild(C.el("option", { value: st.key }, st.word));
    statusFilter.value = statuses.some((st) => st.key === keep) ? keep : "";
  }

  function setTab(next) {
    state = next;
    statusFilter.value = "";
    for (const [key, btn] of Object.entries(tabs)) {
      btn.classList.toggle("active", key === state);
      btn.setAttribute("aria-selected", String(key === state));
    }
    load();
  }

  loadMoreBtn.addEventListener("click", () => {
    page += 1;
    load({ append: true });
  });
  for (const [key, btn] of Object.entries(tabs)) btn.addEventListener("click", () => setTab(key));
  filterForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    clearTimeout(filterTimer);
    load();
  });
  searchFilter.addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(load, 250);
  });
  for (const el of [statusFilter, sortFilter, mineFilter]) el.addEventListener("change", () => load());

  C.requireMe().then((me) => {
    if (!me) return;
    // „Nur meine“ ergibt nur Sinn, wenn der Kontakt überhaupt fremde Vorgänge sieht.
    mineWrap.hidden = me.access !== "all";
    load();
  });
})();
