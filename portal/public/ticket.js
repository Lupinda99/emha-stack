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
  const attachmentsEl = document.getElementById("ticket-attachments");
  const messagesEl = document.getElementById("messages");
  const errorEl = document.getElementById("ticket-error");
  const errorTextEl = document.getElementById("ticket-error-text");
  const replyCard = document.getElementById("reply-card");
  const replyForm = document.getElementById("reply-form");
  const replyBody = document.getElementById("rp-body");
  const replyFiles = document.getElementById("rp-files");
  const replySubmit = document.getElementById("reply-submit");
  const replyClosedHint = document.getElementById("reply-closed-hint");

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
    // Review 2026-09-24, Befund 4: Anhänge direkt am Ticket (nicht an einem Kommentar) -- z. B.
    // beim Anlegen im Portal selbst hochgeladen. Vorher lieferte GET /api/tickets/:ref sie gar
    // nicht mit, die Oberfläche konnte sie also nicht zeigen.
    attachmentsEl.textContent = "";
    const ticketFiles = Array.isArray(t.attachments) ? t.attachments : [];
    if (ticketFiles.length) {
      for (const a of ticketFiles) {
        const link = document.createElement("a");
        link.className = "chip";
        link.href = `/api/attachments/${encodeURIComponent(a.ref)}`;
        link.textContent = a.filename;
        attachmentsEl.appendChild(link);
      }
      attachmentsEl.hidden = false;
    } else {
      attachmentsEl.hidden = true;
    }
    messagesEl.textContent = "";
    for (const m of t.messages || []) messagesEl.appendChild(renderMessage(m));
    bodyEl.hidden = false;
    // Tiefe-Audit A3 Paket 4: auch auf ein geschlossenes Ticket darf der Kunde antworten -- tickets
    // öffnet es wieder oder legt einen verknüpften Folgevorgang an (dieselbe Regel wie per Mail).
    replyCard.hidden = false;
    replyClosedHint.hidden = !t.closed;
  }

  function setError(id, message) {
    const el = document.getElementById(id);
    el.textContent = message || "";
    el.hidden = !message;
  }

  async function onReplySubmit(ev) {
    ev.preventDefault();
    setError("reply-error", "");
    setError("rp-body-error", "");
    const body = replyBody.value.trim();
    if (!body) {
      setError("rp-body-error", "Bitte schreiben Sie eine Nachricht.");
      replyBody.focus();
      return;
    }
    replySubmit.disabled = true;
    replySubmit.classList.add("is-busy");
    try {
      const files = Array.from(replyFiles.files || []);
      const r = await C.apiUpload("POST", `/api/tickets/${encodeURIComponent(ref)}/replies`, { body }, files);
      if (!r.ok) throw new Error(r.data.error || `Fehler (${r.status})`);
      replyBody.value = "";
      replyFiles.value = "";
      if (r.data.followUp && r.data.ref) {
        await window.stackDialog.notice(`Ihre Nachricht ist als neuer Vorgang ${r.data.label || ""} eingegangen, verknüpft mit dem abgeschlossenen Vorgang.`.replace("  ", " "));
        location.href = `/ticket.html?ref=${encodeURIComponent(r.data.ref)}`;
        return;
      }
      await load();
    } catch (err) {
      setError("reply-error", err.message);
    } finally {
      replySubmit.disabled = false;
      replySubmit.classList.remove("is-busy");
    }
  }
  replyForm.addEventListener("submit", onReplySubmit);

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
