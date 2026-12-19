// Öffentliche Statusseite: Token aus dem Pfad, Stand vom Server, Antwort per POST. Es gibt keine
// Anmeldung und keine Nutzerdaten außer dem, was der Melder selbst schreibt. Das Token steht
// ausschließlich in der Adresszeile — nie im Markup und in keiner Meldung.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Titel „<Seitentitel> · <Marke>“ (Playbook 7f); die Seite trägt data-no-title und setzt ihn selbst.
function setTitle(t) { return window.stack && window.stack.setPageTitle ? window.stack.setPageTitle(t) : (document.title = t); }
const main = document.getElementById("status-main");
const token = location.pathname.split("/").filter(Boolean).pop();

function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—";
}

// Status immer als Wort plus Zeichen — nie als bloße Farbe.
const STATUS_SIGN = { neu: "•", offen: "›", wartet_kunde: "…", geloest: "✓", geschlossen: "–" };

function render(data) {
  setTitle(`Stand Ihrer Anfrage ${data.label}`);
  // Verborgenes Ticket (tickets.portal_hidden): nur Nummer und ein neutraler Hinweis.
  if (data.hidden) {
    main.innerHTML = `<div class="empty-state"><h1>${escapeHtml(data.label)}</h1><p>${escapeHtml(data.message || "")}</p></div>`;
    return;
  }
  main.innerHTML = `
    <header class="view-header">
      <div class="status-head">
        <span class="ticket-number ident">${escapeHtml(data.label)}</span>
        <h1>${escapeHtml(data.title)}</h1>
        <span class="badge">${STATUS_SIGN[data.status] || ""} ${escapeHtml(data.statusWord)}</span>
      </div>
    </header>
    <div class="card">
      <dl class="facts">
        <div><dt>Eingegangen</dt><dd>${fmtDate(data.createdAt)}</dd></div>
        <div><dt>Zuletzt bearbeitet</dt><dd>${fmtDate(data.updatedAt)}</dd></div>
      </dl>
      ${data.description ? `<h2>Ihre Meldung</h2><p class="status-description">${escapeHtml(data.description)}</p>` : ""}
    </div>

    ${data.portalAvailable ? `<p class="callout callout-info mt-4">Sie haben Zugang zum Kundenportal — dort sehen Sie alle Ihre Vorgänge. <a data-link="app:portal">Zum Kundenportal</a></p>` : ""}

    <section class="card mt-4">
      <h2>Nachrichten</h2>
      ${data.comments.length === 0
        ? `<p class="muted">Noch keine Nachrichten. Sobald wir etwas mitteilen, steht es hier.</p>`
        : `<ul class="msg-list">${data.comments.map((c) => `<li class="msg${c.von === "Sie" ? " is-mine" : ""}">
            <div class="msg-meta"><strong>${escapeHtml(c.von)}</strong><span>${fmtDate(c.createdAt)}</span></div>
            <div class="msg-body">${escapeHtml(c.body)}</div>
          </li>`).join("")}</ul>`}
    </section>

    <section class="card mt-4">
      <h2>Antwort schreiben</h2>
      <p class="muted">Ihre Antwort geht direkt an ${escapeHtml(data.brandName || "unseren Service Desk")}${data.closed ? " und öffnet den Vorgang wieder" : ""}.</p>
      <form id="reply-form" class="stack" novalidate>
        <div class="field">
          <label for="r-body">Ihre Nachricht <span aria-hidden="true">*</span></label>
          <textarea id="r-body" name="body" rows="5" required maxlength="5000" placeholder="Was hat sich geändert, was fehlt noch?"></textarea>
        </div>
        <div class="hp-field" aria-hidden="true">
          <label for="r-website">Website (bitte leer lassen)</label>
          <input id="r-website" name="website" type="text" tabindex="-1" autocomplete="off">
        </div>
        <p class="muted"><span aria-hidden="true">*</span> Pflichtfeld</p>
        <div class="actions"><button type="submit" class="btn btn-primary" id="submit-btn">Antwort senden</button></div>
      </form>
    </section>
  `;
  document.getElementById("reply-form").addEventListener("submit", onSubmit);
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(main);
}

async function onSubmit(ev) {
  ev.preventDefault();
  const form = document.getElementById("reply-form");
  stackDialog.clearFieldError(form);
  const textarea = document.getElementById("r-body");
  const body = textarea.value.trim();
  if (!body) {
    stackDialog.fieldError(form, "Bitte schreiben Sie eine Nachricht.", textarea);
    return;
  }
  const btn = document.getElementById("submit-btn");
  btn.classList.add("is-busy");
  btn.disabled = true;
  try {
    let res;
    try {
      res = await fetch(`/api/public/ticket/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body, website: document.getElementById("r-website").value }),
      });
    } catch (e) { throw new Error(friendlyFetchError(e)); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) throw new Error("Zu viele Antworten in kurzer Zeit. Bitte versuchen Sie es in einer Minute erneut.");
    if (!res.ok) throw friendlyFetchError.httpError(res, data);
    await init({ flash: "Ihre Antwort ist eingegangen." });
  } catch (err) {
    stackDialog.fieldError(form, err.message);
    btn.classList.remove("is-busy");
    btn.disabled = false;
  }
}

async function init({ flash } = {}) {
  try {
    let res;
    try { res = await fetch(`/api/public/ticket/${encodeURIComponent(token)}`); } catch (e) { throw new Error(friendlyFetchError(e)); }
    if (!res.ok) throw res.status === 404 ? new Error("Diesen Vorgang gibt es nicht (mehr). Bitte wenden Sie sich direkt an Ihren IT-Ansprechpartner.") : friendlyFetchError.httpError(res);
    render(await res.json());
    if (flash) main.insertAdjacentHTML("afterbegin", `<p class="callout callout-ok" role="status">${escapeHtml(flash)}</p>`);
  } catch (err) {
    setTitle("Vorgang nicht verfügbar");
    main.innerHTML = `<div class="empty-state"><h2>Vorgang nicht verfügbar</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}

init();
