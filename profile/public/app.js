// Mein Profil („Mein Konto", Re-Audit S4): Kontakt + Einwilligungen, Benachrichtigungen (aus
// settings, über den eigenen Server), Sicherheit (letzte Anmeldung, Links zu Authentik),
// Abwesenheit/Vertretung und die Visitenkarte. Alles wird über /api/profile gespeichert; die
// Benachrichtigungen über /api/notifications.
const $ = (id) => document.getElementById(id);
const nameEl = $("p-name");
const emailEl = $("p-email");
const form = $("profile-form");
const absenceForm = $("absence-form");

let profile = null;

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Der QR-Code kommt als PNG-Data-URL vom eigenen Server; alles andere nicht als src einsetzen.
function qrSrc(v) {
  return typeof v === "string" && v.startsWith("data:image/png;base64,") ? v : "";
}

function fmtDay(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("-");
  return `${d}.${m}.${y}`;
}
function fmtDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
}
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// TX-03: Netz-, Sitzungs- und Neustartfehler sagen, was zu tun ist (friendlyFetchError, shared/dialog.js).
async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: options.method || "GET",
      headers: options.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    throw new Error(friendlyFetchError(err));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

function statusOf(formEl) {
  return formEl.querySelector(".save-status");
}
function flash(formEl, text) {
  const el = statusOf(formEl);
  el.textContent = text;
  if (text) setTimeout(() => { if (el.textContent === text) el.textContent = ""; }, 3000);
}

// --- Kontakt + Abwesenheit: ein gemeinsamer Datensatz ------------------------------------------
function collect() {
  return {
    strasse: $("p-strasse").value.trim(),
    plz: $("p-plz").value.trim(),
    ort: $("p-ort").value.trim(),
    telefon: $("p-telefon").value.trim(),
    mobil: $("p-mobil").value.trim(),
    signaturFreigabe: $("p-sig").checked,
    notfallFreigabe: $("p-notfall").checked,
    abwesendVon: $("p-von").value || "",
    abwesendBis: $("p-bis").value || "",
    vertreter: $("p-vertreter").value || "",
  };
}

function fill(data) {
  profile = data;
  nameEl.removeAttribute("aria-busy");
  emailEl.removeAttribute("aria-busy");
  nameEl.textContent = data.name || "-";
  emailEl.textContent = data.email || "-";
  $("p-strasse").value = data.strasse || "";
  $("p-plz").value = data.plz || "";
  $("p-ort").value = data.ort || "";
  $("p-telefon").value = data.telefon || "";
  $("p-mobil").value = data.mobil || "";
  $("p-sig").checked = !!data.signaturFreigabe;
  $("p-notfall").checked = !!data.notfallFreigabe;
  $("p-von").value = data.abwesendVon || "";
  $("p-bis").value = data.abwesendBis || "";
  setVertreter(data.vertreter || "");
  renderAbsenceNow();
}

function renderAbsenceNow() {
  const box = $("absence-now");
  const von = profile && profile.abwesendVon;
  const bis = profile && profile.abwesendBis;
  if (!von || !bis || bis < todayIso()) {
    box.hidden = true;
    $("absence-clear").hidden = !von;
    return;
  }
  const running = von <= todayIso();
  const sel = $("p-vertreter");
  const opt = [...sel.options].find((o) => o.value === profile.vertreter);
  const who = profile.vertreter ? (opt ? opt.textContent : profile.vertreter) : "";
  box.textContent = `! ${running ? "Du bist als abwesend eingetragen" : "Geplante Abwesenheit"}: ${fmtDay(von)} bis ${fmtDay(bis)}${who ? ` — Vertretung: ${who}` : " — ohne Vertretung"}.`;
  box.hidden = false;
  $("absence-clear").hidden = false;
}

function setVertreter(username) {
  const sel = $("p-vertreter");
  if (username && ![...sel.options].some((o) => o.value === username)) {
    sel.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(username)}">${escapeHtml(username)}</option>`);
  }
  sel.value = username;
}

async function load() {
  try {
    fill(await api("/api/profile"));
  } catch (err) {
    nameEl.removeAttribute("aria-busy");
    emailEl.removeAttribute("aria-busy");
    // AX-05: bleibt stehen und wird angesagt (flash() verschwindet nach 3 s).
    stackDialog.fieldError(form, "Profil konnte nicht geladen werden. " + err.message, undefined, { focus: false });
  }
}

async function save(formEl, okText) {
  stackDialog.clearFieldError(formEl);
  flash(formEl, "Speichere …");
  try {
    await api("/api/profile", { method: "PUT", body: collect() });
    fill(await api("/api/profile"));
    flash(formEl, okText);
    loadVcard();
  } catch (err) {
    // Bei einer abgelehnten Eingabe (400) steht hier, WARUM; angesagt (role="alert"), nicht nur im Statusfeld (AX-05).
    flash(formEl, "");
    stackDialog.fieldError(formEl, err.message || friendlyFetchError(err));
  }
}

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  save(form, "Gespeichert.");
});
absenceForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  save(absenceForm, "Abwesenheit gespeichert.");
});
$("absence-clear").addEventListener("click", async () => {
  const ok = await stackDialog.confirm("Eingetragene Abwesenheit und Vertretung entfernen?", { title: "Abwesenheit entfernen", confirmLabel: "Entfernen" });
  if (!ok) return;
  $("p-von").value = "";
  $("p-bis").value = "";
  $("p-vertreter").value = "";
  save(absenceForm, "Abwesenheit entfernt.");
});

async function loadColleagues() {
  const hint = $("vertreter-hint");
  try {
    const data = await api("/api/colleagues");
    const sel = $("p-vertreter");
    const current = (profile && profile.vertreter) || sel.value;
    sel.innerHTML = `<option value="">— keine —</option>` + data.users.map((u) => `<option value="${escapeHtml(u.username)}">${escapeHtml(u.name)}</option>`).join("");
    setVertreter(current);
    hint.textContent = data.available ? "" : "Kollegenliste gerade nicht abrufbar — die gespeicherte Vertretung bleibt erhalten.";
    renderAbsenceNow();
  } catch {
    hint.textContent = "Kollegenliste gerade nicht abrufbar.";
  }
}

// --- Benachrichtigungen ---------------------------------------------------------------------
// Eine Zelle je Kanal: Kästchen, Wort (an/aus), Herkunft (Vorgabe/eigene Wahl) und bei eigener
// Wahl „Zurück zur Vorgabe". Schlüssel wie in settings: Ereignis für E-Mail, „inapp:<Ereignis>".
function channelCell(e, channel) {
  const inapp = channel === "inapp";
  const on = inapp ? e.inapp : e.mail;
  const own = inapp ? e.inappOwn : e.own;
  const key = (inapp ? "inapp:" : "") + e.event;
  const id = (inapp ? "ni-" : "n-") + e.event.replace(/\W/g, "-");
  const label = (inapp ? "In der App: " : "Per E-Mail: ") + e.label;
  return `<td data-label="${inapp ? "In der App" : "Per E-Mail"}"><label class="check"><input type="checkbox" id="${id}" data-event="${escapeHtml(key)}" aria-label="${escapeHtml(label)}"${on ? " checked" : ""}> <span class="state-word">${on ? "an" : "aus"}</span></label>
    <div class="hint">${own === null ? "Vorgabe" : "eigene Wahl"}</div>
    ${own !== null ? `<button type="button" class="btn btn-ghost btn-sm" data-reset="${escapeHtml(key)}">Zurück zur Vorgabe</button>` : ""}</td>`;
}

async function loadNotifications(focusId) {
  const area = $("notify-area");
  let data;
  try {
    data = await api("/api/notifications");
  } catch (err) {
    area.removeAttribute("aria-busy");
    area.innerHTML = `<div class="callout callout-warn">! ${escapeHtml(err.message)} <a href="#" data-link="app:settings">Zu den Einstellungen</a></div>`;
    if (window.stack) window.stack.apply(area);
    return;
  }
  const groups = {};
  data.events.forEach((e) => { (groups[e.appLabel] = groups[e.appLabel] || []).push(e); });
  const rows = Object.entries(groups)
    .map(([app, list]) => `<tr class="group-row"><th colspan="3" scope="colgroup">${escapeHtml(app)}</th></tr>` +
      list.map((e) => `<tr><td>${escapeHtml(e.label)}<div class="hint">${escapeHtml(e.audience || "")}</div></td>${channelCell(e, "mail")}${channelCell(e, "inapp")}</tr>`).join(""))
    .join("");
  area.removeAttribute("aria-busy");
  area.innerHTML = `
    ${data.email ? `<p class="muted">Mails gehen an <strong>${escapeHtml(data.email)}</strong>.</p>` : `<div class="callout callout-warn">! Für dein Konto ist keine E-Mail-Adresse hinterlegt — Mails können nicht zugestellt werden.</div>`}
    ${data.mailConfigured ? "" : `<div class="callout callout-warn">! Es ist noch kein E-Mail-Konnektor eingerichtet — bis dahin werden keine Mails verschickt. Deine Auswahl bleibt gespeichert.</div>`}
    <div class="table-wrap"><table class="data-table notify-table is-cards"><caption class="sr-only">Benachrichtigungen je Ereignis</caption>
      <thead><tr><th scope="col">Ereignis</th><th scope="col">Per E-Mail</th><th scope="col">In der App</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="hint">Über deine eigenen Aktionen bekommst du keine Nachricht.</p>`;
  area.querySelectorAll("[data-event]").forEach((cb) =>
    cb.addEventListener("change", async () => {
      cb.disabled = true;
      try {
        await api("/api/notifications", { method: "PUT", body: { [cb.dataset.event]: cb.checked } });
        await loadNotifications(cb.id);
      } catch (err) {
        cb.checked = !cb.checked;
        cb.disabled = false;
        stackDialog.error(err.message);
      }
    })
  );
  area.querySelectorAll("[data-reset]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api("/api/notifications", { method: "PUT", body: { [b.dataset.reset]: null } });
        await loadNotifications();
      } catch (err) {
        stackDialog.error(err.message);
      }
    })
  );
  if (focusId) $(focusId)?.focus();
}

// --- Sicherheit ------------------------------------------------------------------------------
async function loadSecurity() {
  const last = $("sec-last-login");
  last.removeAttribute("aria-busy");
  try {
    const data = await api("/api/security");
    if (!data.available) {
      last.textContent = "Gerade nicht abrufbar.";
    } else {
      last.textContent = data.lastLogin ? fmtDateTime(data.lastLogin) : "Noch keine erfasst.";
    }
  } catch {
    last.textContent = "Gerade nicht abrufbar.";
  }
}

// --- Visitenkarte ----------------------------------------------------------------------------
async function loadVcard() {
  const area = $("vcard-area");
  try {
    const res = await fetch("/api/vcard-qr");
    const data = await res.json().catch(() => ({}));
    area.removeAttribute("role");
    area.removeAttribute("aria-busy");
    if (!res.ok) {
      area.innerHTML = `<p class="muted">${escapeHtml(data.error || "Nicht verfügbar")}</p>`;
      return;
    }
    const lines = `<div>${escapeHtml(data.name)}</div>
      ${data.phone ? `<div>Tel. ${escapeHtml(data.phone)}</div>` : ""}
      ${data.mobile ? `<div>Mobil ${escapeHtml(data.mobile)}</div>` : ""}
      ${data.email ? `<div>${escapeHtml(data.email)}</div>` : ""}`;
    area.innerHTML = `
      <img src="${qrSrc(data.qr)}" alt="Visitenkarte QR-Code" class="vcard-qr">
      <div class="vcard-details muted">${lines}</div>
      <button type="button" class="btn btn-ghost" id="print-vcard-btn">Drucken</button>
    `;
    $("print-vcard-btn").addEventListener("click", () => {
      $("print-area").innerHTML = `
        <div class="vcard-print">
          <img src="${qrSrc(data.qr)}" alt="">
          <div><div class="vp-name">${escapeHtml(data.name)}</div>${lines.replace(/^<div>[^<]*<\/div>/, "")}</div>
        </div>
      `;
      window.print();
    });
  } catch (err) {
    area.removeAttribute("role");
    area.removeAttribute("aria-busy");
    area.innerHTML = `<p class="muted">Die Visitenkarte konnte nicht geladen werden. ${escapeHtml(friendlyFetchError(err))}</p>`;
  }
}

$("vcard-loading").textContent = stackText.LOADING;
load().then(loadColleagues);
loadNotifications();
loadSecurity();
loadVcard();

// Abschnitte als Reiter statt einer Sprungleiste mit Ankerlinks (Design-Runde 3, 2026-09-28):
// Deep-Link über den Hash bleibt (`#sicherheit` öffnet direkt den Sicherheit-Reiter), aber es wird
// nicht mehr gescrollt — nur noch der eine passende Abschnitt eingeblendet. Kein wholesale
// Re-Render wie in anderen Apps (das Formular hier ist statisches Markup, nur mit Daten befüllt),
// deshalb aktualisiert diese Funktion aria-selected/tabIndex selbst, statt sich auf einen frischen
// render() zu verlassen (siehe Kommentar in shared/tablist.js).
const PROFILE_TABS = ["kontakt", "benachrichtigungen", "sicherheit", "abwesenheit", "visitenkarte"];
const TAB_LABELS = { kontakt: "Kontakt", benachrichtigungen: "Benachrichtigungen", sicherheit: "Sicherheit", abwesenheit: "Abwesenheit", visitenkarte: "Visitenkarte" };
// AX-07: jeder Reiter bekommt seinen Titel („Sicherheit · Mein Profil · Marke“); die Überschrift der Seite bleibt gleich.
let activeTab = PROFILE_TABS[0];
function setTabTitle() {
  if (!window.stack) return;
  document.title = TAB_LABELS[activeTab] + " · " + window.stack.appName("profile") + " · " + window.stack.name;
}
function activateProfileTab(id, { focus = false } = {}) {
  if (!PROFILE_TABS.includes(id)) id = PROFILE_TABS[0];
  activeTab = id;
  PROFILE_TABS.forEach((key) => {
    const tab = $("tab-" + key);
    const isActive = key === id;
    tab.setAttribute("aria-selected", String(isActive));
    tab.classList.toggle("active", isActive);
    tab.tabIndex = isActive ? 0 : -1;
    // Panel-ids tragen ein „panel-" davor: hießen sie wie der Reiter-Hash (#kontakt), sprang der Browser beim
    // Laden zum Abschnitt und die Einleitung lag unter der Kopfleiste.
    $("panel-" + key).hidden = !isActive;
  });
  setTabTitle();
  if (focus) $("tab-" + id).focus();
}
// Adresse „#sicherheit“ (ohne Schrägstrich, wie bisher) schreibt und liest shared/tablist.js (WZ-04); der Skip-Link
// („#main“) und unbekannte Adressen lassen den Reiter stehen. Aus der Adresse (Laden, Zurück, Link) kein Fokus (AX-07).
wireTablist($("profile-tabs"), (tab, info) => activateProfileTab(tab.dataset.tab, { focus: !info || info.source !== "hash" }), { hash: { prefix: "#" } });
activateProfileTab(location.hash.slice(1));
// RA-01: eine unbekannte Adresse („#sicherhiet“, altes Lesezeichen) meldet die Shell, statt dass der Reiter stumm
// stehen bleibt; danach steht in der Adresse der angezeigte Reiter. Der Sprunglink „#main“ und „#“ sind keine Reiter.
function checkProfileHash(ev) {
  let key = location.hash.slice(1);
  try {
    key = decodeURIComponent(key);
  } catch {
    // Kaputte Prozent-Folge (z. B. abgeschnittener Link): Rohwert, er gilt dann als unbekannter Reiter.
  }
  if (!key || key === "main" || PROFILE_TABS.includes(key)) return;
  if (window.stackShell && typeof window.stackShell.unknownRoute === "function") {
    window.stackShell.unknownRoute({ home: "#" + activeTab, message: "Diesen Reiter gibt es nicht. " + (ev && ev.type === "hashchange" ? "Du bleibst im offenen Reiter." : "Du siehst jetzt den ersten Reiter.") });
  }
}
window.addEventListener("hashchange", checkProfileHash);
if (window.stackShell) checkProfileHash(null);
else document.addEventListener("DOMContentLoaded", checkProfileHash, { once: true });
// links.js setzt den Titel erst nach dem Laden der Seite: danach wieder den des Reiters.
document.addEventListener("DOMContentLoaded", setTabTitle);
