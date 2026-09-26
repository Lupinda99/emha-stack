// Öffentliches Meldeformular: Token aus dem Pfad, Kundenname vom Server, Ticket per POST. Keine
// Nutzerdaten außer dem, was der Melder selbst eingibt.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const main = document.getElementById("form-main");
const token = location.pathname.split("/").filter(Boolean).pop();

function field(labelHtml, controlHtml, hint) {
  return `<div class="field">${labelHtml}${controlHtml}${hint ? `<span class="hint">${hint}</span>` : ""}<span class="field-error" hidden></span></div>`;
}

function renderForm(customerName, brandName) {
  document.title = `Störung melden — ${customerName}`;
  main.innerHTML = `
    <h1>Störung oder Anfrage melden</h1>
    <div class="card">
      <p class="muted">Für <strong>${escapeHtml(customerName)}</strong>. Sie erhalten nach dem Absenden eine Ticketnummer${brandName ? ` von ${escapeHtml(brandName)}` : ""}; bitte geben Sie diese bei Rückfragen an.</p>
      <form id="report-form" class="stack" novalidate>
        <div class="field-row">
          ${field(`<label for="f-name">Ihr Name <span aria-hidden="true">*</span></label>`, `<input id="f-name" name="name" type="text" required autocomplete="name" maxlength="200">`)}
          ${field(`<label for="f-email">Ihre E-Mail-Adresse <span aria-hidden="true">*</span></label>`, `<input id="f-email" name="email" type="email" required autocomplete="email" maxlength="254">`)}
        </div>
        ${field(`<label for="f-subject">Betreff <span aria-hidden="true">*</span></label>`, `<input id="f-subject" name="subject" type="text" required maxlength="200" placeholder="Kurz: was funktioniert nicht?">`)}
        ${field(`<label for="f-description">Beschreibung <span aria-hidden="true">*</span></label>`, `<textarea id="f-description" name="description" rows="6" required maxlength="20000" placeholder="Was ist passiert, seit wann, welches Gerät oder Programm ist betroffen?"></textarea>`)}
        ${field(`<label for="f-priority">Dringlichkeit</label>`, `<select id="f-priority" name="priority"><option value="normal">Normal — ich kann weiterarbeiten</option><option value="hoch">Hoch — ich kann nicht weiterarbeiten</option></select>`)}
        <div class="hp-field" aria-hidden="true">
          <label for="f-website">Website (bitte leer lassen)</label>
          <input id="f-website" name="website" type="text" tabindex="-1" autocomplete="off">
        </div>
        <p class="field-error" id="form-error" hidden></p>
        <p class="muted" id="required-hint"><span aria-hidden="true">*</span> Pflichtfeld</p>
        <div class="actions"><button type="submit" class="btn btn-primary" id="submit-btn">Meldung absenden</button></div>
      </form>
    </div>
  `;
  const form = document.getElementById("report-form");
  form.addEventListener("submit", onSubmit);
}

function setFieldError(input, message) {
  const err = input.closest(".field").querySelector(".field-error");
  if (message) {
    input.setAttribute("aria-invalid", "true");
    err.textContent = message;
    err.hidden = false;
  } else {
    input.removeAttribute("aria-invalid");
    err.textContent = "";
    err.hidden = true;
  }
}

function validate() {
  let ok = true;
  const name = document.getElementById("f-name");
  const email = document.getElementById("f-email");
  const subject = document.getElementById("f-subject");
  const description = document.getElementById("f-description");
  const checks = [
    [name, () => name.value.trim() !== "", "Bitte geben Sie Ihren Namen an."],
    [email, () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()), "Bitte geben Sie eine gültige E-Mail-Adresse an, damit wir antworten können."],
    [subject, () => subject.value.trim() !== "", "Bitte geben Sie einen Betreff an."],
    [description, () => description.value.trim() !== "", "Bitte beschreiben Sie das Problem kurz."],
  ];
  let firstBad = null;
  for (const [input, test, msg] of checks) {
    const good = test();
    setFieldError(input, good ? "" : msg);
    if (!good) {
      ok = false;
      if (!firstBad) firstBad = input;
    }
  }
  if (firstBad) firstBad.focus();
  return ok;
}

async function onSubmit(ev) {
  ev.preventDefault();
  const formError = document.getElementById("form-error");
  formError.hidden = true;
  if (!validate()) return;
  const btn = document.getElementById("submit-btn");
  btn.classList.add("is-busy");
  btn.disabled = true;
  const body = {
    name: document.getElementById("f-name").value.trim(),
    email: document.getElementById("f-email").value.trim(),
    subject: document.getElementById("f-subject").value.trim(),
    description: document.getElementById("f-description").value.trim(),
    priority: document.getElementById("f-priority").value,
    website: document.getElementById("f-website").value,
  };
  try {
    const res = await fetch(`/api/public/form/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) throw new Error("Zu viele Meldungen in kurzer Zeit. Bitte versuchen Sie es in einer Minute erneut.");
    if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
    renderSuccess(data.label, body.email);
  } catch (err) {
    formError.textContent = err.message;
    formError.hidden = false;
    btn.classList.remove("is-busy");
    btn.disabled = false;
  }
}

function renderSuccess(label, email) {
  // role="status" bleibt auf dem gemeinsamen Wrapper (nicht mehr auf .card): die Vorlesehilfe
  // soll H1 UND Text der Bestätigung ansagen, nicht nur den Karteninhalt (Re-Audit R4/D4 — H1
  // gehört strukturell vor die .card, aber hier ohne .view-header, da diese Seite kein Konto,
  // keine Shell-Navigation und keinen Weg zurück in den Stack kennt).
  main.innerHTML = `
    <div role="status">
      <h1>Vielen Dank, Ihre Meldung ist eingegangen.</h1>
      <div class="card form-success">
        ${label ? `<p>Ihre Ticketnummer lautet:</p><p class="ticket-number">${escapeHtml(label)}</p>` : ""}
        <p class="muted">Wir melden uns${email ? ` unter ${escapeHtml(email)}` : ""}. Bitte nennen Sie bei Rückfragen die Ticketnummer.</p>
        <div class="actions"><button type="button" class="btn btn-ghost" id="again-btn">Weitere Meldung</button></div>
      </div>
    </div>
  `;
  document.getElementById("again-btn").addEventListener("click", () => init());
}

async function init() {
  try {
    const res = await fetch(`/api/public/form/${encodeURIComponent(token)}`);
    if (!res.ok) throw new Error(res.status === 404 ? "Dieses Meldeformular gibt es nicht (mehr). Bitte wenden Sie sich direkt an Ihren IT-Ansprechpartner." : `Fehler (${res.status})`);
    const data = await res.json();
    renderForm(data.customerName, data.brandName);
  } catch (err) {
    document.title = "Meldeformular nicht verfügbar";
    main.innerHTML = `<div class="empty-state"><h2>Formular nicht verfügbar</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}

init();
