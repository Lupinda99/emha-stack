// Tickets eines Geräts als HTML-Liste (Nummer, Titel, Status als Wort, Link ins Ticket in tickets).
// Rein, ohne DOM: wird von device-file-ui.js (Karte „Tickets“ im Reiter Dokumentation und Abschnitt
// im Überblick) benutzt und in test/device-tickets.test.js geprüft. Der Link kommt fertig von tickets
// (Host aus dessen Umgebung, nie fest); hier nur http(s) zugelassen.
(function (root) {
  "use strict";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const okUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "");

  function rowHtml(t) {
    const href = okUrl(t.url);
    const label = esc(t.label || "Ticket");
    const link = href ? `<a href="${esc(href)}">${label}</a>` : label;
    return `<li>${link} ${esc(t.title)} <span class="muted">— ${esc(t.statusWord || t.status || "")}</span></li>`;
  }

  // Paket D2 (wiederkehrend): „Alarm 4× in 30 Tagen – Problem-Ticket T-… (offen)“ je Muster, mit
  // Zeichen und Wort (nie nur Farbe). Links kommen fertig von tickets; nur http(s).
  function recurrenceHintHtml(data) {
    if (!data || data.available === false) return "";
    const list = Array.isArray(data.recurrences) ? data.recurrences : [];
    return list.map((r) => {
      const what = r.kind === "alarm" ? "Alarm" : "Anfrage";
      const p = r.problem;
      const pHref = p ? okUrl(p.url) : "";
      const problem = p
        ? `Problem-Ticket ${pHref ? `<a href="${esc(pHref)}">${esc(p.label)}</a>` : esc(p.label)} (${esc(p.word || p.statusWord || "")})`
        : "noch kein Problem-Ticket";
      const href = okUrl(r.url);
      return `<p class="callout callout-warn m-0 text-sm">! ${what} ${esc(r.countText || "")} – ${problem}${r.title ? ` · „${esc(r.title)}“` : ""}${href ? ` · <a href="${esc(href)}">Muster ansehen</a>` : ""}</p>`;
    }).join("");
  }

  // data: { available, open: [], closed: [], recurrences: [] } wie /api/customers/:id/device-file/:key/tickets.
  function ticketsHtml(data) {
    if (!data || data.available === false) return `<p class="m-0 text-sm muted">Nicht verfügbar.</p>`;
    const open = data.open || [];
    const closed = data.closed || [];
    const hint = recurrenceHintHtml(data);
    if (!open.length && !closed.length) return `${hint}<p class="m-0 text-sm muted">Keine Tickets zu diesem Gerät.</p>`;
    return `${hint}
    ${open.length ? `<p><strong>Offen</strong></p><ul class="plain-list">${open.map(rowHtml).join("")}</ul>` : `<p class="muted">Keine offenen Tickets.</p>`}
    ${closed.length ? `<p><strong>Zuletzt erledigt</strong></p><ul class="plain-list">${closed.slice(0, 5).map(rowHtml).join("")}</ul>` : ""}
  `;
  }

  // „Ticket anlegen“ am Gerät. Das Recht liegt in tickets („Tickets anlegen“); tickets meldet es als
  // data.canCreate mit. Fail-closed: nur bei ausdrücklichem true ein Link, sonst ein deaktivierter Knopf
  // mit Grund (Text, nicht nur Farbe). data = Antwort der Ticket-Abfrage oder null (noch unbekannt/Fehler).
  function newTicketHtml(href, data, cls) {
    const c = esc(cls || "btn btn-secondary btn-sm");
    const url = String(href || "");
    if (!url) return "";
    if (data && data.available !== false && data.canCreate === true) return `<a class="${c}" href="${esc(url)}">Ticket anlegen</a>`;
    const why = !data || data.available === false
      ? "Ticket anlegen ist gerade nicht prüfbar (Ticket-App nicht erreichbar)."
      : "Dir fehlt das Recht „Tickets anlegen“ in der Ticket-App.";
    return `<button type="button" class="${c}" disabled title="${esc(why)}" aria-label="Ticket anlegen (nicht möglich: ${esc(why)})">Ticket anlegen</button>`;
  }

  const api = { ticketsHtml, rowHtml, newTicketHtml, recurrenceHintHtml };
  root.deviceTickets = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
