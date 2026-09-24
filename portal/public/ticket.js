// Ticketdetail (Schritt 2, nur lesen). Nachrichtentext geht über textContent + CSS
// white-space:pre-wrap -- kein HTML, kein Markdown, keine automatische Verlinkung (Spec §5,
// "XSS über Ticketinhalt"): ein Techniker oder ein Mail-Absender könnte sonst Skript einschleusen.
"use strict";
(function () {
  const C = window.portalCommon;
  const params = new URLSearchParams(location.search);
  const ref = params.get("ref") || "";

  const titleEl = document.getElementById("ticket-title");
  const metaEl = document.getElementById("ticket-meta");
  const bodyEl = document.getElementById("ticket-body");
  const descEl = document.getElementById("ticket-description");
  const messagesEl = document.getElementById("messages");
  const errorEl = document.getElementById("ticket-error");
  const errorTextEl = document.getElementById("ticket-error-text");

  function formatDate(ms) {
    if (!ms) return "";
    try {
      return new Date(ms).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
    } catch {
      return "";
    }
  }

  function renderMessage(m) {
    const card = document.createElement("div");
    card.className = "card card-sm";
    const head = document.createElement("div");
    head.className = "card-head";
    const von = document.createElement("strong");
    von.textContent = m.von;
    const when = document.createElement("span");
    when.className = "muted";
    when.textContent = formatDate(m.createdAt);
    head.appendChild(von);
    head.appendChild(when);
    const body = document.createElement("p");
    body.style.whiteSpace = "pre-wrap";
    body.textContent = m.body;
    card.appendChild(head);
    card.appendChild(body);
    if (Array.isArray(m.attachments) && m.attachments.length) {
      const list = document.createElement("div");
      list.className = "chips";
      for (const a of m.attachments) {
        const link = document.createElement("a");
        link.className = "chip";
        link.href = `/api/attachments/${encodeURIComponent(a.ref)}`;
        link.textContent = a.filename;
        list.appendChild(link);
      }
      card.appendChild(list);
    }
    return card;
  }

  async function load() {
    if (!ref) {
      errorTextEl.textContent = "Diesen Vorgang gibt es nicht (mehr).";
      errorEl.hidden = false;
      return;
    }
    const r = await C.api("GET", `/api/tickets/${encodeURIComponent(ref)}`);
    if (!r.ok) {
      errorTextEl.textContent = r.data.error || "Diesen Vorgang gibt es nicht (mehr).";
      errorEl.hidden = false;
      return;
    }
    const t = r.data;
    titleEl.textContent = `${t.label} · ${t.title}`;
    document.title = `${t.label} -- Kundenportal`;
    metaEl.textContent = `${t.statusWord} · ${t.category || ""} · zuletzt aktualisiert ${formatDate(t.updatedAt)}`.replace(/\s*·\s*·/, " ·");
    descEl.textContent = t.description || "";
    messagesEl.textContent = "";
    for (const m of t.messages || []) messagesEl.appendChild(renderMessage(m));
    bodyEl.hidden = false;
  }

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
