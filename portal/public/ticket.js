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
  const ratingSubmit = document.getElementById("rating-submit");
  const replyClosedHint = document.getElementById("reply-closed-hint");
  const resolutionCard = document.getElementById("resolution-card");
  const resolutionText = document.getElementById("resolution-text");
  const confirmBtn = document.getElementById("confirm-btn");
  const persistsBtn = document.getElementById("persists-btn");
  const closeBtn = document.getElementById("close-btn");
  const ratingCard = document.getElementById("rating-card");
  const ratingDone = document.getElementById("rating-done");
  const ratingDoneText = document.getElementById("rating-done-text");
  const ratingComment = document.getElementById("rating-comment");
  const ratingCount = document.getElementById("rating-count");
  const RATING = window.portalRating;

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
    body.className = "pre-wrap";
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
      errorTextEl.textContent = r.status === 404 ? r.data.error || "Diesen Vorgang gibt es nicht (mehr)." : r.error;
      errorEl.hidden = false;
      return;
    }
    const t = r.data;
    titleEl.textContent = `${t.label} · ${t.title}`;
    document.title = `${t.label} · Kundenportal`;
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
    renderResolution(t);
  }

  // Tiefe-Runde portal-inhalte (A4 Paket 6): gelöst → bestätigen oder „besteht weiter“ (= Antwort,
  // öffnet wieder); offen → selbst schließen; danach einmal Zufriedenheit 1–5.
  function renderResolution(t) {
    confirmBtn.hidden = !t.canConfirm;
    persistsBtn.hidden = !t.canConfirm;
    closeBtn.hidden = !t.canClose;
    resolutionText.textContent = t.canConfirm
      ? "Wir haben diesen Vorgang als gelöst markiert. Bitte bestätigen Sie kurz, ob alles wieder funktioniert."
      : "Hat sich Ihr Anliegen erledigt? Dann können Sie den Vorgang hier selbst schließen.";
    resolutionCard.hidden = !(t.canConfirm || t.canClose);
    ratingCard.hidden = !t.canRate;
    // Höchstens EIN Hauptknopf je Ansicht: erst die Bestätigung („Problem ist behoben“), dann die Bewertung, sonst die Antwort.
    const main = t.canConfirm ? confirmBtn : t.canRate ? ratingSubmit : replySubmit;
    for (const b of [ratingSubmit, replySubmit]) {
      b.classList.toggle("btn-primary", b === main);
      b.classList.toggle("btn-secondary", b !== main);
    }
    if (t.rating) {
      ratingDoneText.textContent = RATING.doneText(t.rating);
      ratingDone.hidden = false;
    } else {
      ratingDone.hidden = true;
    }
  }

  async function sendResolution(action, reason) {
    const r = await C.api("POST", `/api/tickets/${encodeURIComponent(ref)}/resolution`, { action, reason });
    if (!r.ok) {
      window.stackDialog.error(r.error);
      return;
    }
    await load();
    if (!ratingCard.hidden) ratingCard.querySelector("input[name=score]").focus();
  }

  confirmBtn.addEventListener("click", async () => {
    const ok = await window.stackDialog.confirm("Funktioniert alles wieder? Dann schließen wir den Vorgang.", { title: "Problem ist behoben", confirmLabel: "Ja, schließen" });
    if (ok) sendResolution("bestaetigen");
  });
  persistsBtn.addEventListener("click", () => {
    replyBody.placeholder = "Bitte beschreiben Sie kurz, was noch nicht funktioniert.";
    replyBody.focus();
    replyCard.scrollIntoView({ block: "center" });
  });
  closeBtn.addEventListener("click", async () => {
    const reason = await window.stackDialog.prompt("Möchten Sie den Vorgang schließen? Optional ein kurzer Grund, z. B. „hat sich erledigt“:", { value: "", title: "Vorgang schließen", confirmLabel: "Schließen", required: false });
    if (reason === null) return;
    sendResolution("schliessen", reason);
  });

  ratingCard.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    window.stackDialog.clearFieldError(ratingCard);
    const picked = ratingCard.querySelector("input[name=score]:checked");
    const answer = { score: picked ? Number(picked.value) : null, comment: ratingComment.value.trim() };
    const problem = RATING.check(answer);
    if (problem) {
      window.stackDialog.fieldError(ratingCard, problem, null, { focus: false });
      // Ohne Auswahl springt der Fokus auf die erste Stufe, bei zu langem Kommentar ins Feld.
      if (!picked) ratingCard.querySelector("input[name=score]").focus();
      else ratingComment.focus();
      return;
    }
    const submit = document.getElementById("rating-submit");
    submit.disabled = true;
    try {
      const r = await C.api("POST", `/api/tickets/${encodeURIComponent(ref)}/rating`, answer);
      if (!r.ok) throw new Error(r.error);
      await load();
      // Dankeseite: Screenreader und Tastatur landen dort, nicht im verschwundenen Formular.
      if (!ratingDone.hidden) ratingDone.focus();
    } catch (err) {
      window.stackDialog.fieldError(ratingCard, err.message, null, { focus: false });
    } finally {
      submit.disabled = false;
    }
  });

  ratingComment.addEventListener("input", () => {
    ratingCount.textContent = RATING.counterText(ratingComment.value.length);
  });

  async function onReplySubmit(ev) {
    ev.preventDefault();
    stackDialog.clearFieldError(replyForm);
    const body = replyBody.value.trim();
    if (!body) {
      stackDialog.fieldError(replyForm, "Bitte schreiben Sie eine Nachricht.", replyBody);
      return;
    }
    replySubmit.disabled = true;
    replySubmit.classList.add("is-busy");
    try {
      const files = Array.from(replyFiles.files || []);
      const r = await C.apiUpload("POST", `/api/tickets/${encodeURIComponent(ref)}/replies`, { body }, files);
      if (!r.ok) throw new Error(r.error);
      replyBody.value = "";
      replyFiles.value = "";
      if (r.data.followUp && r.data.ref) {
        await window.stackDialog.notice(`Ihre Nachricht ist als neuer Vorgang ${r.data.label || ""} eingegangen, verknüpft mit dem abgeschlossenen Vorgang.`.replace("  ", " "));
        location.href = `/ticket.html?ref=${encodeURIComponent(r.data.ref)}`;
        return;
      }
      await load();
    } catch (err) {
      stackDialog.fieldError(replyForm, err.message);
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
