// customers — „Kunde einrichten" und „Abbau und Export" in der Kundenakte (Paket P13 on-offboarding).
//
// Wird VOR app.js geladen und nutzt dessen Helfer (escapeHtml, api, fmtDate, fmtDay, can, me,
// render, openCustomerDialog, openContactDialog, appUrl) erst beim Aufruf — klassische Skripte im
// selben globalen Bereich, wie akte.js.
//
// Einrichtung: Karte mit neun Schritten (Server: lib/onboarding.js). Zustand immer als Zeichen +
// Wort (✓ erledigt, – offen, → übersprungen). Deep-Links kommen als { app, path, params } und
// werden hier mit window.stack.url(app) zur Adresse — kein Hostname im Code.
// Abbau und Export: nur für Administratoren; Export-Paket erstellen, herunterladen (24 h gültig).

// Zustand eines Schritts als Text mit Zeichen: erledigt leise (✓), offen und übersprungen gedämpft (○ / →), keine Pillen.
const ONB_STATE = { done: "st-text st-ok is-quiet", skipped: "st-text st-none", open: "st-text st-none" };

function lifecycleHref(link) {
  if (!link || !link.app) return null;
  const base = appUrl(link.app);
  if (!base) return null;
  const query = new URLSearchParams(link.params || {}).toString();
  return `${String(base).replace(/\/+$/, "")}${link.path || "/"}${query ? `${String(link.path || "").includes("?") ? "&" : "?"}${query}` : ""}`;
}

function onboardingSlotHtml() {
  return `<section class="card" id="onboarding-card" data-fold="onboarding" aria-labelledby="onboarding-heading">
      <div class="card-head"><h2 id="onboarding-heading">Einrichtung</h2><span class="muted small" id="onboarding-note" role="status"></span></div>
      <div id="onboarding-body"><div class="loading-state" role="status"><span class="sr-only">Lädt Einrichtung …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>
    </section>`;
}

// Zeilenaktionen eines Schritts: ein sichtbarer Knopf, der Rest im Zeilenmenü (siehe unten).
function onboardingActionsHtml(s, editable) {
  if (!editable) return "";
  const href = lifecycleHref(s.link);
  const open = s.state !== "done";
  const cls = (c) => (c ? ` class="${c}"` : "");
  const button = (attrs, text, lead) => ({ lead, html: (c) => `<button type="button"${cls(c)} ${attrs}>${text}</button>` });
  const acts = [];
  if (s.mode === "run" && open) acts.push(button(`data-onb-run="${s.key}"`, "Ausführen", "btn btn-secondary btn-sm"));
  if (href) acts.push({ lead: open ? "btn btn-ghost btn-sm" : "", html: (c) => `<a${cls(c)} href="${escapeHtml(href)}">Öffnen</a>` });
  else if (s.link && s.link.local && open) acts.push(button(`data-onb-local="${escapeHtml(s.link.local)}"`, escapeHtml(s.link.label || "Öffnen"), "btn btn-ghost btn-sm"));
  if (s.mode === "check" && open && (s.app || s.key === "stammdaten" || s.key === "kontakte")) acts.push(button(`data-onb-run="${s.key}"`, "Prüfen", ""));
  if (s.mode === "open" && s.state === "open") acts.push(button(`data-onb-mark="${s.key}" data-state="done"`, "Abhaken", ""));
  if (s.mode !== "check" && s.state === "open" && s.skippable) acts.push(button(`data-onb-mark="${s.key}" data-state="skipped"`, "Überspringen", ""));
  if (s.mode !== "check" && s.state !== "open") acts.push(button(`data-onb-mark="${s.key}" data-state="open"`, "Wieder öffnen", ""));
  // Der erste Eintrag mit Stufe ist der eine sichtbare Knopf (die nächste sinnvolle Handlung); alles Seltene
  // steht im Zeilenmenü (⋯, shared/row-menu.js). Die Knöpfe bleiben im Markup (data-row-actions, unsichtbar):
  // die Handler in wireOnboarding gelten unverändert.
  const lead = acts[0] && acts[0].lead ? acts[0] : null;
  const menu = acts.filter((x) => x !== lead).map((x) => x.html(""));
  if (!lead && !menu.length) return ""; // leere Zelle: am Handy ausgeblendet (styles.css), keine leere Zeile „Aktionen“
  const menuBtn = menu.length && typeof window !== "undefined" && window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Weitere Aktionen: ${s.label}`) : "";
  return `<span class="cluster">${lead ? lead.html(lead.lead) : ""}${menu.length ? `${menuBtn}<div data-row-actions hidden>${menu.join("")}</div>` : ""}</span>`;
}

function onboardingTableHtml(v, editable) {
  return `<div class="table-wrap"><table class="data-table is-compact is-cards onboarding-table"><caption class="sr-only">Schritte der Einrichtung</caption>
      <thead><tr><th scope="col">Schritt</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${v.steps.map((s) => `<tr data-row-menu="">
        <td data-label="Schritt" data-card="title"><strong>${escapeHtml(s.label)}</strong>${s.required ? ' <span class="muted small">· Pflicht</span>' : ""}<br><span class="muted small">${escapeHtml(s.hint || "")}</span></td>
        <td data-label="Zustand"><div class="onb-state"><span class="${ONB_STATE[s.state] || "st-text st-none"} nowrap">${escapeHtml(`${s.state === "open" ? "○" : s.sign} ${s.stateWord}`)}</span>${s.detail ? `<br><span class="small">${escapeHtml(s.detail)}</span>` : ""}${s.doneAt ? `<br><span class="muted small">${escapeHtml(fmtDate(s.doneAt))}${s.by ? ` · ${escapeHtml(s.by)}` : ""}</span>` : ""}</div></td>
        <td data-label="Aktionen" class="no-print">${onboardingActionsHtml(s, editable)}</td>
      </tr>`).join("")}</tbody>
    </table></div>`;
}

// Offen/zu der Schrittliste überlebt das Neuzeichnen nach „Ausführen“, „Abhaken“ usw.
let onboardingStepsOpen = false;

function renderOnboarding(c, v) {
  const body = document.getElementById("onboarding-body");
  const note = document.getElementById("onboarding-note");
  if (!body) return;
  const editable = can("customers.bearbeiten");
  if (note) note.textContent = v.complete ? "" : `${v.progress.done} von ${v.progress.total} Schritten erledigt`;
  const showSteps = v.complete ? false : onboardingStepsOpen;
  // Eine Zeile: Fortschritt, was als Pflicht noch fehlt, ein Knopf zum Fortsetzen. Die neun Schritte klappen darunter auf.
  const requiredOpen = v.steps.filter((x) => x.required && x.state === "open").map((x) => x.label);
  const head = v.complete
    ? `<p class="onb-line"><span class="st-text st-ok is-quiet">✓ Einrichtung abgeschlossen</span> <span class="muted small">${v.completedAt ? `am ${escapeHtml(fmtDay(v.completedAt))}` : ""}${v.completedBy ? ` · ${escapeHtml(v.completedBy)}` : ""}</span>
        <button type="button" class="btn btn-ghost btn-sm no-print" id="onboarding-toggle" aria-expanded="false" aria-controls="onboarding-steps">Schritte anzeigen</button></p>`
    : `<div class="onb-line">
        <progress class="onb-progress" max="${v.progress.total}" value="${v.progress.done}" aria-label="Fortschritt der Einrichtung">${v.progress.done} von ${v.progress.total}</progress>
        <span class="muted small onb-next">${requiredOpen.length ? `Pflicht offen: ${requiredOpen.map(escapeHtml).join(", ")}` : "Pflichtschritte erledigt — Weiteres nach Bedarf."}</span>
        <button type="button" class="btn btn-secondary btn-sm no-print" id="onboarding-toggle" aria-expanded="${showSteps}" aria-controls="onboarding-steps">${showSteps ? "Schritte ausblenden" : editable ? "Einrichtung fortsetzen" : "Schritte anzeigen"}</button>
      </div>`;
  const steps = `<div id="onboarding-steps"${showSteps ? "" : " hidden"}>
      <p class="muted small">Das ist die eine Checkliste für „Kunde fertig eingerichtet“; der Reifegrad in der Dokumentation misst nur, wie gut dokumentiert ist. Pflichtschritte: Stammdaten, Ansprechpartner, IT-Dokumentation, Vertrag. Alles Weitere nach Bedarf — jeder Schritt lässt sich gefahrlos wiederholen.${editable ? "" : " Bearbeiten darf, wer das Recht „Kunden bearbeiten“ hat."}</p>
      ${editable && !v.complete ? '<p class="no-print"><button type="button" class="btn btn-ghost btn-sm" id="onboarding-check">Alle prüfen</button></p>' : ""}
      ${onboardingTableHtml(v, editable)}
    </div>`;
  body.innerHTML = `${head}${steps}`;
  wireOnboarding(c);
}

async function loadOnboarding(c, { check = true } = {}) {
  const body = document.getElementById("onboarding-body");
  if (!body) return;
  let v;
  try {
    v = await api(`/api/customers/${encodeURIComponent(c.id)}/onboarding`);
  } catch (err) {
    body.innerHTML = `<p class="muted">Einrichtung nicht verfügbar: ${escapeHtml(err.message)}</p>`;
    return;
  }
  renderOnboarding(c, v);
  // Beim Öffnen einmal alle Fremd-Apps fragen (summary), solange die Einrichtung offen ist.
  if (check && !v.complete && can("customers.bearbeiten")) {
    try {
      renderOnboarding(c, await api(`/api/customers/${encodeURIComponent(c.id)}/onboarding/check`, { method: "POST" }));
    } catch { /* Prüfung ist Beiwerk — die Karte steht schon */ }
  }
}

const ONB_CONFIRM = {
  portal: (c) => `Kundenportal für „${c.name}“ einschalten und den Hauptkontakt einladen? Er bekommt eine E-Mail mit dem Anmeldelink.`,
  monitore: (c) => `${window.appPhrases.inApp("status", true)} Domain-Ablauf und Zertifikat für „${c.website || "die Website"}“ überwachen?`,
};

function wireOnboarding(c) {
  const card = document.getElementById("onboarding-card");
  if (!card) return;
  const busy = (btn, on) => { if (btn) { btn.disabled = on; btn.setAttribute("aria-busy", on ? "true" : "false"); } };
  document.getElementById("onboarding-toggle")?.addEventListener("click", (ev) => {
    const steps = document.getElementById("onboarding-steps");
    const open = steps.hidden;
    steps.hidden = !open;
    onboardingStepsOpen = open;
    ev.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
    const finished = !document.querySelector(".onb-progress");
    ev.currentTarget.textContent = open ? "Schritte ausblenden" : finished ? "Schritte anzeigen" : "Einrichtung fortsetzen";
  });
  document.getElementById("onboarding-check")?.addEventListener("click", async (ev) => {
    busy(ev.currentTarget, true);
    try {
      renderOnboarding(c, await api(`/api/customers/${encodeURIComponent(c.id)}/onboarding/check`, { method: "POST" }));
    } catch (err) {
      busy(ev.currentTarget, false);
      stackDialog.error(err.message);
    }
  });
  card.querySelectorAll("[data-onb-run]").forEach((btn) => btn.addEventListener("click", async () => {
    const key = btn.dataset.onbRun;
    if (ONB_CONFIRM[key] && !(await stackDialog.confirm(ONB_CONFIRM[key](c), { title: "Einrichtung", confirmLabel: "Ausführen" }))) return;
    busy(btn, true);
    try {
      const r = await api(`/api/customers/${encodeURIComponent(c.id)}/onboarding/steps/${encodeURIComponent(key)}/run`, { method: "POST" });
      // Portal eingeschaltet: die Portal-Karte darunter muss den neuen Zustand zeigen.
      if (key === "portal") return render();
      renderOnboarding(c, r.onboarding);
    } catch (err) {
      stackDialog.error(err.message);
      loadOnboarding(c, { check: false });
    }
  }));
  card.querySelectorAll("[data-onb-mark]").forEach((btn) => btn.addEventListener("click", async () => {
    const state = btn.dataset.state;
    let note = "";
    if (state === "skipped") {
      const answer = await stackDialog.prompt("Warum wird dieser Schritt übersprungen? (optional, steht im Änderungsprotokoll)", { value: "", title: "Schritt überspringen", confirmLabel: "Überspringen", required: false, maxLength: 200 });
      if (answer === null || answer === undefined || answer === false) return;
      note = String(answer);
    }
    busy(btn, true);
    try {
      const r = await api(`/api/customers/${encodeURIComponent(c.id)}/onboarding/steps/${encodeURIComponent(btn.dataset.onbMark)}`, { method: "POST", body: { state, note } });
      renderOnboarding(c, r.onboarding);
    } catch (err) {
      busy(btn, false);
      stackDialog.error(err.message);
    }
  }));
  card.querySelectorAll("[data-onb-local]").forEach((btn) => btn.addEventListener("click", () => {
    const what = btn.dataset.onbLocal;
    if (what === "edit") openCustomerDialog(c);
    else if (what === "new-contact") openContactDialog(c.id, null);
    else if (what === "portal") document.querySelector('[data-fold="portal"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
}

// --- Abbau und Export -----------------------------------------------------------------------------------
function exportFoldHtml(c) {
  const doku = lifecycleHref({ app: "doku", path: "/#/it-doku", params: { customer: c.id } });
  return `<details class="fold" id="export-fold">
      <summary>Abbau und Export-Paket <span class="fold-count" id="export-count"></span></summary>
      <div class="fold-body">
        <p class="muted small">Ein Paket mit den Daten dieses Kunden aus allen Apps (Tickets, IT-Dokumentation ohne Passwörter, Wissen, Runbooks, Notfallhandbuch, Freigaben, Monitoring) als ZIP mit Prüfsummen. Nur für Administratoren, 24 Stunden abrufbar, jede Erstellung und jeder Download steht im Änderungsprotokoll.${doku ? ` Die Abbau-Checkliste (Agenten, Profile, Übergabe) führt ${window.appPhrases.theApp("doku")}: <a href="${escapeHtml(doku)}">Kunde ${window.appPhrases.inApp("doku")} öffnen</a> → „Kunde abbauen“.` : ""}</p>
        <div id="export-body"><div class="loading-state" role="status"><span class="sr-only">Lädt Export-Pakete …</span><div class="skeleton-line"></div></div></div>
      </div>
    </details>`;
}

// Anzeigename der App (window.stack.appName); ohne links.js — etwa im Test — das Kürzel.
function exportAppLabel(slug) {
  return typeof window !== "undefined" && window.stack && window.stack.appName ? window.stack.appName(slug) : slug;
}

function exportAppsHtml(apps) {
  return `<span class="cluster">${(apps || []).map((a) => {
    const cls = a.status === "ok" ? "badge st-ok" : a.status === "leer" ? "badge" : "badge st-crit";
    const sign = a.status === "ok" ? "✓" : a.status === "leer" ? "–" : "✕";
    return `<span class="${cls}" title="${escapeHtml(a.zustand || "")}${a.reason ? ` — ${escapeHtml(a.reason)}` : ""}">${sign} ${escapeHtml(exportAppLabel(a.app))}</span>`;
  }).join("")}</span>`;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  return n >= 1048576 ? `${(n / 1048576).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(n / 1024)).toLocaleString("de-DE")} KB`;
}

function renderExportBody(c, data, { working = false } = {}) {
  const body = document.getElementById("export-body");
  if (!body) return;
  const count = document.getElementById("export-count");
  const live = data.packages.filter((p) => p.available);
  if (count) count.textContent = live.length ? `(${live.length} abrufbar)` : "";
  const rows = data.packages.map((p) => `<tr>
      <td data-label="Erstellt" data-card="title">${escapeHtml(fmtDate(p.createdAt))}<br><span class="muted small">${escapeHtml(p.createdBy || "")}</span></td>
      <td data-label="Inhalt">${exportAppsHtml(p.apps)}</td>
      <td data-label="Größe" class="num">${escapeHtml(fmtSize(p.bytes))}</td>
      <td data-label="Zustand">${p.available ? `<span class="st-text st-ok is-quiet">✓ abrufbar</span><br><span class="muted small">bis ${escapeHtml(fmtDate(p.expiresAt))}</span>` : '<span class="badge">– abgelaufen</span>'}</td>
      <td data-label="Aktion" class="no-print">${p.available ? `<a class="btn btn-secondary btn-sm" href="/api/customers/${encodeURIComponent(c.id)}/export-package/${encodeURIComponent(p.file)}" download>Herunterladen</a>` : ""}</td>
    </tr>`).join("");
  body.innerHTML = `
    ${data.configured ? "" : `<div class="callout callout-warn"><strong>Ablageort fehlt.</strong> ${escapeHtml(data.configError || "")}</div>`}
    <p class="no-print"><button type="button" class="btn btn-secondary btn-sm" id="export-create"${data.configured && !working ? "" : " disabled"}${working ? ' aria-busy="true"' : ""}>${working ? "Paket wird erstellt …" : "Export-Paket erstellen"}</button>
      <span class="muted small" id="export-status" role="status">${working ? "Alle Apps werden abgefragt — das kann einige Minuten dauern." : ""}</span></p>
    ${data.packages.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards"><caption class="sr-only">Export-Pakete</caption>
      <thead><tr><th scope="col">Erstellt</th><th scope="col">Inhalt</th><th scope="col" class="num">Größe</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : '<p class="muted">Noch kein Export-Paket erstellt.</p>'}`;
  document.getElementById("export-create")?.addEventListener("click", () => createExportPackage(c, data));
}

async function loadExportPackages(c) {
  const body = document.getElementById("export-body");
  if (!body) return null;
  try {
    const data = await api(`/api/customers/${encodeURIComponent(c.id)}/export-packages`);
    renderExportBody(c, data);
    return data;
  } catch (err) {
    body.innerHTML = `<p class="muted">Export-Pakete nicht verfügbar: ${escapeHtml(err.message)}</p>`;
    return null;
  }
}

async function createExportPackage(c, data) {
  if (!(await stackDialog.confirm(`Export-Paket für „${c.name}“ erstellen? Es enthält Kundendaten aus allen Apps (ohne Passwörter) und ist 24 Stunden für Administratoren abrufbar.`, { title: "Export-Paket", confirmLabel: "Erstellen" }))) return;
  renderExportBody(c, data, { working: true });
  try {
    const r = await api(`/api/customers/${encodeURIComponent(c.id)}/export-package`, { method: "POST" });
    const failed = (r.package.apps || []).filter((a) => a.status === "fehler").map((a) => a.app);
    await loadExportPackages(c);
    if (failed.length) stackDialog.warn(`Paket erstellt, aber ohne Daten aus: ${failed.map(exportAppLabel).join(", ")}. Gründe stehen in manifest.json; später erneut versuchen.`);
    else stackDialog.notice("Export-Paket erstellt.");
  } catch (err) {
    await loadExportPackages(c);
    stackDialog.error(err.message);
  }
}

function wireExport(c) {
  const fold = document.getElementById("export-fold");
  if (!fold) return;
  let loaded = false;
  const load = () => { if (!loaded) { loaded = true; loadExportPackages(c); } };
  fold.addEventListener("toggle", () => { if (fold.open) load(); });
  // Deep-Link aus doku („Kunde abbauen" → Export): #/kunden/<id>/export öffnet diesen Abschnitt.
  if (/\/export$/.test(location.hash.split("?")[0])) {
    fold.open = true;
    load();
    fold.scrollIntoView({ block: "start" });
  }
}
