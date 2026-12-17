// Anrufer-Popup: der 3CX-Client öffnet beim Klingeln /anrufer?number=<Nummer> (oder ?contact=<Kennung>
// über die Kontakt-Adresse aus der CRM-Suche). Die Seite zeigt Kontakt, Kunde, offene Tickets und
// bietet „Neues Ticket für diesen Anrufer“. Server: GET /api/calls/lookup (lib/threecx-routes.js).
(function () {
  "use strict";
  const view = document.getElementById("view");
  const intro = document.getElementById("caller-intro");
  intro.textContent = stackText.LOADING;
  const params = new URLSearchParams(location.search);
  const number = (params.get("number") || "").trim();
  const contact = (params.get("contact") || "").trim();

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const STATUS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde" };
  const PRIO = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };

  function tel(raw) {
    if (!raw) return "";
    let c = String(raw).replace(/\(\s*0\s*\)/g, "").replace(/[^\d+]/g, "");
    if (c.startsWith("00")) c = "+" + c.slice(2);
    return `<a href="tel:${esc(c)}">${esc(raw)}</a>`;
  }
  const newTicketHref = (c, numberText) => {
    const q = new URLSearchParams();
    if (c) {
      q.set("customer", String(c.customerId));
      q.set("title", `Anruf von ${c.name}`);
      q.set("reporter", c.name);
      if (c.email) q.set("reporterEmail", c.email);
    } else {
      q.set("title", `Anruf von ${numberText || "unbekannter Nummer"}`);
    }
    q.set("source", "telefon");
    return `/#/new?${q}`;
  };

  function contactCard(c) {
    const quality = c.quality === "exakt" || !c.quality ? "" : `<span class="badge" title="Die Rufnummer passt nur über Endziffern bzw. Durchwahl">${c.quality === "durchwahl" ? "Nebenstelle der Zentrale" : "Treffer über Endziffern"}</span>`;
    const counts = `${c.openTicketsContact} offen bei ${esc(c.name)}, ${c.openTicketsCustomer} offen beim Kunden`;
    return `<section class="card" aria-label="Kontakt ${esc(c.name)}">
      <div class="card-head"><h2>${esc(c.name)}</h2>${quality}</div>
      <dl class="facts">
        <div><dt>Kunde</dt><dd>${c.customerUrl ? `<a href="${esc(c.customerUrl)}">${esc(c.customerName)}</a>` : esc(c.customerName)} <span class="muted">(Kundenakte öffnen)</span></dd></div>
        ${c.role ? `<div><dt>Funktion</dt><dd>${esc(c.role)}</dd></div>` : ""}
        ${c.phone ? `<div><dt>Telefon</dt><dd>${tel(c.phone)}</dd></div>` : ""}
        ${c.mobile ? `<div><dt>Mobil</dt><dd>${tel(c.mobile)}</dd></div>` : ""}
        ${c.email ? `<div><dt>E-Mail</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd></div>` : ""}
        <div><dt>Offene Tickets</dt><dd>${counts}</dd></div>
      </dl>
      <div class="actions"><a class="btn btn-primary" href="${esc(newTicketHref(c))}">Neues Ticket für diesen Anrufer</a></div>
    </section>`;
  }

  function ticketRows(list) {
    return list.map((t) => `<tr>
      <td><a href="/#/tickets/${t.id}">${esc(t.label)}</a></td>
      <td>${esc(t.title)}${t.own ? ' <span class="badge">dieser Anrufer</span>' : ""}</td>
      <td>${esc(STATUS[t.status] || t.status)}</td>
      <td>${esc(PRIO[t.priority] || t.priority)}</td>
    </tr>`).join("");
  }

  async function load() {
    if (!number && !contact) {
      intro.textContent = "Keine Rufnummer übergeben.";
      view.innerHTML = '<div class="empty-state"><h2>Keine Rufnummer</h2><p>Die Adresse braucht <span class="mono">?number=</span> mit der Rufnummer des Anrufers.</p><a class="btn btn-ghost" href="/">Zum Service Desk</a></div>';
      return;
    }
    let data;
    try {
      const qs = contact ? `contact=${encodeURIComponent(contact)}` : `number=${encodeURIComponent(number)}`;
      let res;
      try { res = await fetch(`/api/calls/lookup?${qs}`, { headers: { accept: "application/json" } }); } catch (e) { throw new Error(friendlyFetchError(e)); }
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
    } catch (err) {
      intro.textContent = "Die Suche ist fehlgeschlagen.";
      view.innerHTML = `<p class="callout callout-warn" role="alert">! ${esc(err.message)}</p>`;
      return;
    }
    const shown = data.e164 || data.number || "";
    if (!data.contacts.length) {
      intro.textContent = `Anruf von ${shown || "unbekannter Nummer"} — kein Kontakt mit dieser Rufnummer im Kundenstamm.`;
      view.innerHTML = `<section class="card"><div class="card-head"><h2>Unbekannter Anrufer</h2></div>
        <p class="muted">${shown ? tel(shown) : ""} Die Rufnummer gehört zu keinem Ansprechpartner. Pflege sie im Kundenstamm nach, wenn du den Anrufer kennst.</p>
        <div class="actions"><a class="btn btn-primary" href="${esc(newTicketHref(null, shown))}">Neues Ticket für diesen Anrufer</a></div></section>`;
      return;
    }
    const first = data.contacts[0];
    intro.textContent = `Anruf von ${first.name} (${first.customerName})${shown ? ` · ${shown}` : ""}${data.contacts.length > 1 ? ` — ${data.contacts.length} Kontakte passen` : ""}`;
    const tickets = data.tickets.length
      ? `<section class="card"><div class="card-head"><h2>Offene Tickets</h2><span class="muted">${data.tickets.length}</span></div>
          <div class="table-wrap"><table class="data-table"><caption class="sr-only">Offene Tickets des Kunden</caption>
          <thead><tr><th scope="col">Ticket</th><th scope="col">Titel</th><th scope="col">Status</th><th scope="col">Priorität</th></tr></thead>
          <tbody>${ticketRows(data.tickets)}</tbody></table></div></section>`
      : '<section class="card"><div class="card-head"><h2>Offene Tickets</h2></div><p class="muted">Keine offenen Tickets.</p></section>';
    view.innerHTML = data.contacts.map(contactCard).join("") + tickets;
  }

  load();
})();
