// Ticketliste (Schritt 2, nur lesen). Jede Ausgabe geht über textContent -- kein innerHTML mit
// Werten aus der Antwort (Titel, Meldername kommen letztlich von Kunden/Mitarbeitern).
"use strict";
(function () {
  const C = window.portalCommon;
  const list = document.getElementById("list");
  const empty = document.getElementById("empty");
  const emptyText = document.getElementById("empty-text");
  const tabOffen = document.getElementById("tab-offen");
  const tabErledigt = document.getElementById("tab-erledigt");
  const numberFilter = document.getElementById("number-filter");

  let state = "offen";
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

  async function load() {
    list.textContent = "";
    empty.hidden = true;
    const qs = new URLSearchParams({ state });
    const number = numberFilter.value.trim();
    if (number) qs.set("number", number);
    const r = await C.api("GET", `/api/tickets?${qs.toString()}`);
    if (!r.ok) {
      window.stackDialog.error(r.data.error || "Vorgänge sind gerade nicht erreichbar.");
      return;
    }
    const tickets = r.data.tickets || [];
    if (!tickets.length) {
      emptyText.textContent = state === "offen" ? "Aktuell liegt nichts Offenes vor." : "Es liegt noch nichts Erledigtes vor.";
      empty.hidden = false;
      return;
    }
    for (const t of tickets) list.appendChild(renderRow(t));
  }

  function setTab(next) {
    state = next;
    tabOffen.classList.toggle("active", state === "offen");
    tabOffen.setAttribute("aria-selected", String(state === "offen"));
    tabErledigt.classList.toggle("active", state === "erledigt");
    tabErledigt.setAttribute("aria-selected", String(state === "erledigt"));
    load();
  }

  tabOffen.addEventListener("click", () => setTab("offen"));
  tabErledigt.addEventListener("click", () => setTab("erledigt"));
  numberFilter.addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(load, 250);
  });

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
