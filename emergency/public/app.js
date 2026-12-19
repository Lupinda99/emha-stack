const view = document.getElementById("view");

// Anzeigename statt App-Kurzname (Re-Audit R4, Nutzerbefund): "doku" ist der Slug, kein
// Nutzerwort. window.stack.appName() kommt aus shared/links.js (dieselbe Quelle wie Kopfzeile
// und Dashboard-Kacheln).
const DOKU_NAME = window.stack.appName("doku");

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Telefonnummern sind überall anrufbar (am Handy ein Tipp). telHref() macht aus der frei getippten
// Nummer das tel:-Ziel: nur Ziffern und ein führendes „+“; „(0)“ nach der Landesvorwahl fällt weg
// („+49 (0) 731 …“ wählt sonst eine falsche Nummer). Buchstaben („0800 CYBER“) oder weniger als drei
// Ziffern ergeben kein sicheres Ziel — dann bleibt es beim reinen Text (Leerstring). Die Anzeige
// bleibt, wie sie getippt wurde. Die Optik der Klasse tel-link liefert shared/tokens.css.
function telHref(raw) {
  const text = String(raw ?? "").trim();
  if (/[A-Za-zÄÖÜäöüß]/.test(text)) return "";
  // Zwei Nummern in einem Feld („0731 1234, 0171 2345“ oder „0731 1234 / 0171 2345“) ergäben
  // aneinandergehängte Ziffern und damit eine falsche Nummer: dann bleibt es reiner Text.
  if (/[,;\n]|\s\/|\/\s/.test(text)) return "";
  // „(0)“ entfällt nur direkt nach einer Landesvorwahl („+49 (0) 731 …“), sonst ginge die Null verloren.
  const cleaned = /^\+\d+/.test(text) ? text.replace(/^(\+\d+\s*)\(\s*0\s*\)/, "$1") : text;
  const digits = cleaned.replace(/\D/g, "");
  // Mehr als 15 Ziffern (E.164-Grenze) sind keine einzelne Nummer.
  if (digits.length < 3 || digits.length > 15) return "";
  return `tel:${/^\s*\+/.test(cleaned) ? "+" : ""}${digits}`;
}
function telLinkHtml(raw) {
  const text = String(raw ?? "");
  const href = telHref(text);
  return href ? `<a class="tel-link" href="${href}">${escapeHtml(text)}</a>` : escapeHtml(text);
}
function fmtDateTime(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" }) : "—";
}
function fmtDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
}
// valid_until ist ein reines Datum (JJJJ-MM-TT) ohne Uhrzeit — nicht über Date() drehen, sonst
// rutscht es je nach Zeitzone einen Tag.
function fmtIsoDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "—";
}
// „Gültig bis“ als Zustand (E2), gleiche Regel wie lib/reminders.js: gültig bis Tagesende.
function validityInfo(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return { state: "missing" };
  const end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  const now = Date.now();
  if (end <= now) return { state: "expired" };
  const daysLeft = Math.ceil((end - now) / 86400000) - 1;
  return { state: daysLeft < 30 ? "expiring" : "ok", daysLeft };
}
function validityHtml(iso) {
  const v = validityInfo(iso);
  if (v.state === "expired") return ` <span class="st-text st-crit">✕ abgelaufen</span>`;
  if (v.state === "expiring") return ` <span class="st-text st-warn">! läuft ${v.daysLeft === 0 ? "heute" : `in ${v.daysLeft} ${v.daysLeft === 1 ? "Tag" : "Tagen"}`} ab</span>`;
  return "";
}
// Freigabestatus (E1) als Text mit Zeichen — nie nur Farbe.
function releaseStatusHtml(release) {
  if (!release || !release.released) return `<span class="st-text st-warn">! noch nicht freigegeben</span>`;
  const label = release.latest ? release.latest.versionLabel : release.versionLabel;
  // Re-Audit R3 E-R1: Alt-Freigabe aus der Umstellung — hat niemand geprüft.
  if (release.legacy || (release.latest && release.latest.legacy)) {
    return `<span class="st-text st-warn">! Version ${escapeHtml(label || "—")} übernommen, nicht geprüft — bitte einmal freigeben</span>`;
  }
  if (release.current) return `<span class="st-text st-ok is-quiet">✓ freigegeben (Version ${escapeHtml(label || "—")})</span>`;
  const n = release.changesSince;
  return `<span class="st-text st-warn">! geändert seit Freigabe ${escapeHtml(label || "")}${n ? ` (${n} ${n === 1 ? "Änderung" : "Änderungen"})` : ""}</span>`;
}

function tsToInputDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function inputDateToTs(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0).getTime() : null;
}
function todayInputDate() {
  return tsToInputDate(Date.now());
}
function fmtHours(v) {
  if (v == null) return "—";
  return `${String(v).replace(".", ",")} h`;
}
// Mehrzeilige Felder: eine Zeile je Schritt. Eine vorhandene Nummerierung („1.“, „2)“) wird
// entfernt, weil die Liste sie selbst erzeugt — sonst stünde sie doppelt.
function lines(text) {
  return String(text || "")
    .split("\n")
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);
}
function listHtml(text, tag = "ol") {
  const items = lines(text);
  if (items.length === 0) return `<p class="muted">—</p>`;
  return `<${tag}>${items.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</${tag}>`;
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts?.method || "GET",
      headers: opts?.body ? { "content-type": "application/json" } : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

// --- Icons: gemeinsamer Satz aus shared/icons.js (stackIcon) -------------------------------------
const ICON_UP = stackIcon("chevron-up");
const ICON_DOWN = stackIcon("chevron-down");
const ICON_EDIT = stackIcon("edit");
const ICON_PLUS = stackIcon("plus");
const ICON_TRASH = stackIcon("trash");
const MORE_ICON = stackIcon("more");
const ICON_PRINT = stackIcon("print");
const ICON_CHECK = stackIcon("check", 18);
const ICON_CROSS = stackIcon("close", 18);
const ICON_PHONE = stackIcon("phone", 24);
const ICON_PHONE_BTN = stackIcon("phone");
const ICON_BOOK = stackIcon("book", 40);

// --- Konstanten vom Server ---------------------------------------------------------------------
let kinds = { systemKinds: ["Server", "Dienst", "Netz", "Cloud", "Telefonie", "Sonstiges"], criticalities: ["hoch", "mittel", "niedrig"], scenarioKinds: [], scenarioKindLabels: {}, standardScenarioKinds: [], brandName: "", customersSyncEnabled: false };
async function loadKinds() {
  if (kinds.scenarioKinds.length > 0) return kinds;
  try {
    kinds = await api("/api/kinds");
  } catch {
    // Fallback oben bleibt — das Formular ist dann trotzdem benutzbar.
  }
  return kinds;
}
const CRITICALITY_BADGE = { hoch: "st-crit", mittel: "st-warn", niedrig: "" };
function criticalityBadge(c) {
  return `<span class="badge ${CRITICALITY_BADGE[c] || ""}">${escapeHtml(c)}</span>`;
}
function scenarioKindLabel(kind) {
  return kinds.scenarioKindLabels[kind] || kind;
}
// Rückverweis (Auftrag Punkt 1): jeder aus doku übernommene Kontakt/System behält seinen Link.
function dokuSourceLinkHtml(row) {
  if (!row.source_url) return "";
  return `<br><a href="${escapeHtml(row.source_url)}" target="_blank" rel="noopener" class="text-xs muted">aus der Dokumentation ↗</a>`;
}

// --- Dialoge -----------------------------------------------------------------------------------
// Alle Dialoge laufen über shared/dialog.js: stackDialog.open (Fokusfalle, Escape, Klick auf den
// Hintergrund, Fokusrückgabe), stackDialog.confirm für Rückfragen. Schließen immer über overlay.close().

function field(labelHtml, controlHtml, hint, hintId) {
  return `<div class="field">${labelHtml}${controlHtml}${hint ? `<span class="hint"${hintId ? ` id="${hintId}"` : ""}>${hint}</span>` : ""}</div>`;
}
// Feld über die volle Breite des Formularrasters (lange Auswahltexte, Freitext in einer Zeile).
function fieldFull(labelHtml, controlHtml, hint, hintId) {
  return field(labelHtml, controlHtml, hint, hintId).replace('class="field"', 'class="field is-full"');
}
function required(label) {
  return `${label} <span aria-hidden="true">*</span><span class="sr-only"> (Pflichtfeld)</span>`;
}

// Formular-Dialog: Enter speichert (submit), Escape bricht ab, Fehler als Text unter dem Formular.
function formDialog({ title, bodyHtml, wide = false, submitLabel = "Speichern", onSubmit }) {
  const overlay = stackDialog.open(
    `<h2>${escapeHtml(title)}</h2>
     <form id="dlg-form" class="field-group" novalidate>
       ${bodyHtml}
       <div class="actions">
         <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
         <button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button>
       </div>
     </form>`,
    { wide }
  );
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#dlg-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    const btn = overlay.querySelector('button[type="submit"]');
    btn.classList.add("is-busy");
    try {
      await onSubmit(overlay);
      overlay.close();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
      btn.classList.remove("is-busy");
    }
  });
  return overlay;
}
function val(overlay, id) {
  const el = overlay.querySelector("#" + id);
  return el ? el.value : "";
}

// --- Router ------------------------------------------------------------------------------------
// #/                          Kundenliste
// #/kunden/:id                Kundenansicht mit Reitern
// #/kunden/:id?tab=<reiter>   Kundenansicht, Reiter mit eigener Adresse (kontakte ist die Vorgabe und
//                             steht nicht in der Adresse; unbekannter Wert → Hinweis, Vorgabe)
// #/kunden/:id/karte[/dl]     Notfallkarte (A4, mit /dl DIN lang)
// #/kunden/:id/handbuch       Handbuch (Druck)
let activeTab = "kontakte";
let activeCustomerId = null;

function parseRoute() {
  const hash = location.hash.replace(/^#/, "") || "/";
  const [pathPart, queryPart] = hash.split("?");
  const m = /^\/kunden\/(\d+)(?:\/(karte|handbuch))?(?:\/(dl))?\/?$/.exec(pathPart);
  if (m) {
    const route = { page: m[2] || "customer", id: Number(m[1]), format: m[3] || "a4" };
    if (route.page === "customer") {
      // Reiter aus der Adresse (WB-Reiteradressen): ohne Angabe die Vorgabe, bei Unsinn merkt route() es.
      const wanted = new URLSearchParams(queryPart || "").get("tab");
      route.tab = wanted === null || wanted === "" ? DEFAULT_TAB : TABS.some((t) => t.key === wanted) ? wanted : DEFAULT_TAB;
      if (wanted && route.tab === DEFAULT_TAB && wanted !== DEFAULT_TAB) route.badTab = wanted;
    }
    return route;
  }
  // Console-Deep-Link (Z5, verbindliche Konvention): ?customer=<centralId> statt der lokalen ID —
  // neben #/kunden/:id, sowohl auf #/kunden als auch auf der Wurzel #/.
  const params = new URLSearchParams(queryPart || "");
  const uuid = params.get("customer");
  if (uuid && (pathPart === "/kunden" || pathPart === "/")) return { page: "customer-uuid", uuid };
  // Unbekannte Adresse: Hinweis und Rückfall auf die Kundenliste (RA-01).
  if (pathPart !== "/" && pathPart !== "/kunden") return { page: "unknown" };
  return { page: "list" };
}

// Schnelles Vor/Zurück im Verlauf startet mehrere route()-Aufrufe parallel; nur der jüngste darf
// am Ende noch in #view schreiben, sonst überholt eine ältere, langsamere Antwort die aktuelle.
let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const r = parseRoute();
  stackDialog.closeAll();
  if (r.page === "unknown") {
    stackShell.unknownRoute({ home: "#/" });
    return;
  }
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">${stackText.LOADING}</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    await loadKinds();
    if (seq !== routeSeq) return;
    if (r.page === "list") await renderList();
    else if (r.page === "customer") {
      await renderCustomer(r.id, r.tab);
      if (r.badTab && seq === routeSeq) {
        history.replaceState(history.state, "", tabHash(r.id, r.tab));
        stackDialog.notice(`Diesen Reiter gibt es nicht. Du siehst jetzt „${TABS.find((t) => t.key === r.tab).label}“.`);
      }
    }
    else if (r.page === "karte") await renderCard(r.id, r.format);
    else if (r.page === "handbuch") await renderHandbook(r.id);
    else if (r.page === "customer-uuid") await renderCustomerByUuid(r.uuid);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 404) {
      const inTrash = err.message === "Kunde im Papierkorb";
      view.innerHTML = `<div class="empty-state">
        <h2>${inTrash ? "Kunde im Papierkorb" : "Kunde nicht gefunden"}</h2>
        <p>${inTrash ? "Der Kunde wurde im Kundenstamm gelöscht — seine Notfalldaten sind bis zur Wiederherstellung dort nicht mehr erreichbar." : "Der Eintrag existiert nicht mehr oder der Link ist veraltet."}</p>
        <a class="btn btn-secondary" href="#/">Zur Kundenliste</a>
      </div>`;
      return;
    }
    view.innerHTML = `<p class="field-error" role="alert">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}
window.addEventListener("hashchange", route);

// uuid → central_id → #/kunden/<lokal> (Z5). Ohne Treffer (Kunde noch nicht synchronisiert oder
// im Papierkorb) ein eigener Leerzustand statt eines generischen 404.
async function renderCustomerByUuid(uuid) {
  const { customers } = await api("/api/customers");
  const match = customers.find((c) => c.centralId === uuid && c.active !== false);
  if (!match) {
    view.innerHTML = `<div class="empty-state"><h2>Kunde nicht gefunden</h2><p>Der Kunde ist im Notfallhandbuch noch nicht bekannt oder liegt im Papierkorb.</p><a class="btn btn-secondary" href="#/">Zur Kundenliste</a></div>`;
    return;
  }
  location.hash = `#/kunden/${match.id}`;
}

// --- Kundenliste -------------------------------------------------------------------------------
// Inaktive Kunden (im Kundenstamm deaktiviert) sind standardmäßig ausgeblendet — die Daten
// bleiben, nur die Liste zeigt sie nicht ungefragt. Ein Filter blendet sie bei Bedarf wieder ein.
let showInactive = false;

async function renderList() {
  const { customers } = await api("/api/customers");
  const inactiveCount = customers.filter((c) => !c.active).length;
  const hasInactive = inactiveCount > 0;
  const visible = showInactive ? customers : customers.filter((c) => c.active);
  // Design-Runde 2: Tabelle statt Kachelraster — ein Kunde je Zeile, die ganze Zeile öffnet ihn
  // (Playbook 7a), Rechtsklick/„⋯" geben das gemeinsame Zeilenmenü.
  view.innerHTML = `
    <div class="view-header">
      <div>
        <h1>Notfallhandbuch</h1>
        <p>Pro Kunde festgehalten: wen du im Ernstfall anrufst, welche Systeme kritisch sind und wie sie wieder anlaufen – druckbar als Notfallkarte und Handbuch.</p>
      </div>
      <div class="view-header-actions">
        <button type="button" class="btn btn-primary" id="customer-new" data-shortcut="new" data-perm="customers.anlegen emergency.bearbeiten">${ICON_PLUS} Notfallhandbuch anlegen</button>
      </div>
    </div>
    ${hasInactive ? `<div class="list-toolbar"><label class="switch-line"><input type="checkbox" role="switch" id="show-inactive" ${showInactive ? "checked" : ""}> Inaktive anzeigen (${inactiveCount})</label></div>` : ""}
    ${
      visible.length === 0
        ? `<div class="empty-state">
             <span class="icon">${ICON_BOOK}</span>
             <h2>${customers.length === 0 ? "Noch kein Kunde" : "Kein aktiver Kunde"}</h2>
             <p>Das Notfallhandbuch hält je Kunde fest, wer im Ernstfall in welcher Reihenfolge anzurufen ist, welche Systeme kritisch sind und wie sie wieder anlaufen, und was bei Ransomware, Stromausfall oder Internetausfall sofort zu tun ist. Daraus entstehen zwei Druckstücke: die einseitige Notfallkarte zum Aushängen und das mehrseitige Handbuch.</p>
             ${customers.length === 0 ? `<button type="button" class="btn btn-secondary" id="customer-new-empty" data-perm="customers.anlegen emergency.bearbeiten">Erstes Notfallhandbuch anlegen</button>` : ""}
           </div>`
        : `<div class="table-wrap"><table class="data-table customer-table">
             <caption class="sr-only">Notfallhandbücher je Kunde</caption>
             <thead><tr>
               <th scope="col">Kunde</th><th scope="col">Kundennr.</th><th scope="col">Inhalt</th><th scope="col">Freigabe</th>
               <th scope="col">Vollständigkeit</th><th scope="col">Gültig bis</th><th scope="col">Letzte Prüfung</th>
               <th scope="col"><span class="sr-only">Aktionen</span></th>
             </tr></thead>
             <tbody>${visible.map(customerRowHtml).join("")}</tbody>
           </table></div>`
    }
  `;
  view.querySelectorAll("#customer-new, #customer-new-empty").forEach((btn) => btn.addEventListener("click", () => openCustomerDialog(null)));
  view.querySelector("#show-inactive")?.addEventListener("change", (e) => { showInactive = e.target.checked; renderList(); });
}

function customerNumberHtml(number) {
  return number ? `<span class="badge badge-info ident">${escapeHtml(number)}</span> ` : "";
}

function rowMenuCellHtml(label) {
  return `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : ""}</td>`;
}

// Ein Kunde im Papierkorb (active = false) ist über die Kundenliste nicht mehr in die App hinein
// verlinkt — GET /api/customers/:id würde 404 "Kunde im Papierkorb" liefern. Die Zeile zeigt nur
// das Nötigste zum Wiedererkennen; Wiederherstellen geht ausschließlich im Kundenstamm.
// data-card-Rollen (Nachbesserung d2-fix) statt einer nackten colspan-Zelle: die war auf dem Handy
// (.data-table.is-cards) eine leere volle Breite ohne Rolle — jetzt "hide" (kein Menü/Inhalt) bzw.
// "meta" fürs Kundenstamm-Link, passend zu den 8 Spalten seit der Inhalt-Spalte.
function trashedCustomerRowHtml(c) {
  const centralLink = c.centralId ? `${window.stack.url("customers")}#/kunden/${encodeURIComponent(c.centralId)}` : null;
  return `<tr class="is-trashed">
    <td data-card="title">${escapeHtml(c.name)}</td>
    <td data-card="${cardRole(c.number)}">${c.number ? window.stackFormat.ident(c.number) : "–"}</td>
    <td data-card="hide"></td>
    <td data-card="status"><span class="st-text st-warn">! im Papierkorb</span></td>
    <td colspan="3" data-card="${centralLink ? "meta" : "hide"}">${centralLink ? `<a href="${centralLink}">Im Kundenstamm öffnen</a>` : ""}</td>
    <td data-card="hide"></td>
  </tr>`;
}

// Kontakte/Systeme/Szenarien als eine kompakte Spalte statt drei (Nachbesserung d2-fix: die Zahlen
// kommen von der API schon mit /api/customers → counts, gingen beim Umbau auf die Tabelle in
// Runde 2 im Frontend nur verloren).
function contentCountsHtml(counts) {
  if (!counts) return "";
  return `<span class="muted">${counts.contacts} ${counts.contacts === 1 ? "Kontakt" : "Kontakte"} · ${counts.systems} ${counts.systems === 1 ? "System" : "Systeme"} · ${counts.scenarios} ${counts.scenarios === 1 ? "Szenario" : "Szenarien"}</span>`;
}

// Handy-Karte (WB-14): eine leere Zelle (keine Kundennummer, kein Ablaufdatum, nie geprüft) bleibt auf dem
// Desktop als „—“ in der Spalte, fehlt aber auf der Karte (data-card="hide") statt als „· — · —“ in der Meta-Zeile.
const cardRole = (filled) => (filled ? "meta" : "hide");

function customerRowHtml(c) {
  if (!c.active) return trashedCustomerRowHtml(c);
  const pct = c.completeness.percent;
  const complete = c.completeness.complete;
  return `<tr>
    <td data-card="title">
      <a class="row-link" href="#/kunden/${c.id}">${escapeHtml(c.name)}</a>
      ${c.address ? `<span class="customer-hint">${escapeHtml(c.address)}</span>` : ""}
    </td>
    <td data-card="${cardRole(c.number)}">${c.number ? window.stackFormat.ident(c.number) : "–"}</td>
    <td class="cell-counts" data-card="${cardRole(c.counts)}">${contentCountsHtml(c.counts)}</td>
    <td data-card="meta">${releaseStatusHtml(c.release)}</td>
    <td data-card="status"><span class="num">${pct}&nbsp;%</span> <span class="${complete ? "st-text st-ok is-quiet" : "st-text st-warn"}">${complete ? "✓ vollständig" : "! lückenhaft"}</span></td>
    <td data-card="${cardRole(c.valid_until)}"><span class="card-label">gültig bis </span>${fmtIsoDay(c.valid_until)}${validityHtml(c.valid_until)}</td>
    <td data-card="${cardRole(c.last_reviewed_at)}"><span class="card-label">geprüft </span>${fmtDay(c.last_reviewed_at)}</td>
    ${rowMenuCellHtml(`Aktionen für ${c.name}`)}
  </tr>`;
}

// Beim Anlegen (Kundenstamm angebunden) nur Name + App-eigene Felder (Notizen); die Adresse kommt
// aus dem Kundenstamm. Das Adressfeld hier bleibt für die Notfallkarte trotzdem verfügbar — die
// Bibliothek synchronisiert es nicht zentral —, nur eben erst beim Bearbeiten (Befund: siehe Abgabe).
function openCustomerDialog(customer) {
  const isEdit = !!customer;
  const showAddress = isEdit || !kinds.customersSyncEnabled;
  formDialog({
    title: isEdit ? "Notfallhandbuch bearbeiten" : "Notfallhandbuch anlegen",
    bodyHtml: `
      ${field(`<label for="cf-name">${required("Name")}</label>`, `<input id="cf-name" required maxlength="120" value="${escapeHtml(customer?.name || "")}">`)}
      ${!showAddress ? `<p class="m-0 hint">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>` : field(`<label for="cf-address">Adresse</label>`, `<input id="cf-address" maxlength="500" value="${escapeHtml(customer?.address || "")}">`, "Erscheint auf der Notfallkarte.")}
      ${field(`<label for="cf-notes">Notizen</label>`, `<textarea id="cf-notes" rows="3" maxlength="2000">${escapeHtml(customer?.notes || "")}</textarea>`, "Interne Hinweise, erscheinen nicht im Druck.")}
    `,
    submitLabel: isEdit ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = { name: val(o, "cf-name"), notes: val(o, "cf-notes") };
      if (showAddress) body.address = val(o, "cf-address");
      if (isEdit) {
        await api(`/api/customers/${customer.id}`, { method: "PUT", body });
        await route();
      } else {
        const { id } = await api("/api/customers", { method: "POST", body });
        location.hash = `#/kunden/${id}`;
      }
    },
  });
}

// --- Kundenansicht -----------------------------------------------------------------------------
// emergency-tiefe (BSI 200-4/NIS2): Geschäftsprozesse, Alarmierung, Meldepflichten, Übungen.
const DEFAULT_TAB = "kontakte";
const TABS = [
  { key: "kontakte", label: "Kontakte" },
  { key: "systeme", label: "Systeme" },
  { key: "prozesse", label: "Geschäftsprozesse" },
  { key: "szenarien", label: "Szenarien" },
  { key: "alarmierung", label: "Alarmierung" },
  { key: "meldepflichten", label: "Meldepflichten" },
  { key: "uebungen", label: "Übungen" },
  { key: "handbuch", label: "Handbuch" },
];

// Adresse eines Reiters: die Vorgabe bleibt ohne Parameter, jeder andere Reiter steht als ?tab=… im Hash.
function tabHash(customerId, tab) {
  return `#/kunden/${customerId}${tab === DEFAULT_TAB ? "" : `?tab=${encodeURIComponent(tab)}`}`;
}

// Wer ich bin, ändert sich innerhalb einer Sitzung nicht — einmal laden reicht.
let mePromise = null;
function loadMe() {
  if (!mePromise) mePromise = api("/api/me").catch(() => ({ isAdmin: false }));
  return mePromise;
}

async function renderCustomer(id, tab) {
  if (tab) activeTab = tab;
  else if (activeCustomerId !== id) activeTab = DEFAULT_TAB;
  activeCustomerId = id;
  const [customer, me] = await Promise.all([api(`/api/customers/${id}`), loadMe()]);
  const [revisions, releaseData] = activeTab === "handbuch"
    ? await Promise.all([api(`/api/customers/${id}/revisions`).then((r) => r.revisions), api(`/api/customers/${id}/releases`)])
    : [[], null];
  const comp = customer.completeness;
  const centralLink = customer.centralId ? `${window.stack.url("customers")}#/kunden/${encodeURIComponent(customer.centralId)}` : null;
  const deleteLabel = kinds.customersSyncEnabled ? "Deaktivieren" : "Löschen";
  view.innerHTML = `
    <div class="view-header">
      <div>
        <p class="crumb"><a href="#/">Kunden</a> / ${escapeHtml(customer.name)}</p>
        <h1 data-view-title="${escapeHtml(TABS.find((t) => t.key === activeTab).label)} · ${escapeHtml(customer.name)}">${customerNumberHtml(customer.number)}${escapeHtml(customer.name)}</h1>
        <p class="mt-1 mb-0 mx-0 muted">${escapeHtml(customer.address || "Keine Adresse hinterlegt")} · <strong class="num">${comp.percent} %</strong> <span class="${comp.complete ? "st-text st-ok is-quiet" : "st-text st-warn"}">${comp.complete ? "✓ vollständig" : "! lückenhaft"}</span> · ${releaseStatusHtml(customer.release)}${validityHtml(customer.meta.valid_until)}</p>
      </div>
      <div class="view-header-actions">
        <a class="btn btn-primary" data-perm="emergency.exportieren" href="#/kunden/${id}/karte">${ICON_PHONE_BTN} Ernstfall starten</a>
        <div class="more-menu">
          <button type="button" class="btn btn-secondary" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="customer-more-list">${MORE_ICON} Mehr</button>
          <div class="menu more-menu-list" id="customer-more-list" role="menu" hidden>
            <button type="button" class="menu-item" role="menuitem" id="customer-edit" data-perm="customers.bearbeiten emergency.bearbeiten">Kunde bearbeiten</button>
            <a class="menu-item" role="menuitem" data-perm="emergency.exportieren" href="#/kunden/${id}/handbuch">Handbuch drucken</a>
            ${centralLink ? `<a class="menu-item" role="menuitem" href="${centralLink}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : ""}
            ${me.isAdmin ? `<div class="menu-sep" role="separator"></div><button type="button" class="menu-item is-danger" role="menuitem" id="customer-delete">${deleteLabel}</button>` : ""}
          </div>
        </div>
      </div>
    </div>
    <div class="tabs" role="tablist" aria-label="Bereich">
      ${TABS.map((t) => `<button type="button" role="tab" id="tab-${t.key}" aria-selected="${t.key === activeTab}" aria-controls="panel" class="tab-btn ${t.key === activeTab ? "active" : ""}" data-tab="${t.key}">${t.label}</button>`).join("")}
    </div>
    <div id="panel" role="tabpanel" aria-labelledby="tab-${activeTab}" class="mt-5"></div>
  `;
  view.querySelector("#customer-edit").addEventListener("click", () => openCustomerDialog(customer));
  view.querySelector("#customer-delete")?.addEventListener("click", async () => {
    const message = kinds.customersSyncEnabled
      ? `Kunde „${customer.name}“ deaktivieren? Die Notfalldaten bleiben erhalten, der Kunde erscheint als inaktiv.`
      : `Kunde „${customer.name}“ mit allen Kontakten, Systemen, Szenarien und dem Änderungsprotokoll löschen?`;
    if (!(await stackDialog.confirm(message, { confirmLabel: deleteLabel, danger: true }))) return;
    await api(`/api/customers/${id}`, { method: "DELETE" });
    location.hash = "#/";
  });
  wireTablist(view.querySelector('[role="tablist"]'), async (tab) => {
    activeTab = tab.dataset.tab;
    // Der Reiter steht in der Adresse (Lesezeichen, Link kopieren, Neuladen); replaceState legt keinen Verlaufseintrag an.
    history.replaceState(history.state, "", tabHash(id, activeTab));
    await renderCustomer(id);
    document.getElementById(tab.id)?.focus();
  });

  const panel = view.querySelector("#panel");
  if (activeTab === "kontakte") renderContacts(panel, customer);
  else if (activeTab === "systeme") renderSystems(panel, customer);
  else if (activeTab === "prozesse") await renderProcesses(panel, customer);
  else if (activeTab === "szenarien") renderScenarios(panel, customer);
  else if (activeTab === "alarmierung") renderAlarm(panel, customer);
  else if (activeTab === "meldepflichten") await renderDuties(panel, customer);
  else if (activeTab === "uebungen") await renderExercises(panel, customer);
  else renderHandbookTab(panel, customer, revisions, releaseData);
}

// Hoch/Runter: Liste lokal umsortieren und komplett als PATCH schicken — der Server prüft, dass
// die Liste genau die vorhandenen Einträge enthält.
async function moveItem(customerId, kind, items, index, delta) {
  const ids = items.map((i) => i.id);
  const target = index + delta;
  if (target < 0 || target >= ids.length) return;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  await api(`/api/customers/${customerId}/${kind}/order`, { method: "PATCH", body: { ids } });
  await renderCustomer(customerId);
}
// Zeilenaktionen (Design-Welle 3, Knopf-Inventar): „Bearbeiten“ bleibt sichtbar, Seltenes (Reihenfolge,
// weitere Aktionen, Löschen als roter letzter Eintrag) liegt im gemeinsamen Zeilenmenü (row-menu.js). Die
// Knöpfe im verborgenen Block behalten Klassen und data-*; ihre Handler hängen weiter am Panel, das
// Menü löst sie per Klick aus. editAttrs/deleteAttrs: komplette Attribute (class, data-id …) ohne data-perm.
function rowActionsHtml({ what, name, editAttrs, deleteAttrs, order = null, extra = "" }) {
  const label = `${what} ${escapeHtml(name)}`;
  const perm = 'data-perm="emergency.bearbeiten"';
  const move = order
    ? `<button type="button" class="move-up" ${perm} data-index="${order.index}" ${order.index === 0 ? 'disabled title="Steht schon ganz oben."' : ""}>Nach oben</button>
       <button type="button" class="move-down" ${perm} data-index="${order.index}" ${order.index === order.total - 1 ? 'disabled title="Steht schon ganz unten."' : ""}>Nach unten</button>`
    : "";
  return `<span class="row-actions">
    <button type="button" ${editAttrs} ${perm} aria-label="${label} bearbeiten">${ICON_EDIT}</button>
    ${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Weitere Aktionen für ${label}`) : ""}
  </span>
  <div data-row-actions hidden>${extra}${move}<button type="button" ${deleteAttrs} ${perm}>Löschen</button></div>`;
}
function wireOrder(panel, customerId, kind, items) {
  panel.querySelectorAll(".move-up").forEach((b) => b.addEventListener("click", () => moveItem(customerId, kind, items, Number(b.dataset.index), -1)));
  panel.querySelectorAll(".move-down").forEach((b) => b.addEventListener("click", () => moveItem(customerId, kind, items, Number(b.dataset.index), 1)));
}

// --- Kontakte ----------------------------------------------------------------------------------
// E13: Einwilligung in „Mein Profil“ widerrufen — für Kunden geschwärzt, hier entscheiden.
function consentRevokedHtml(c) {
  const head = `<br><span class="st-text st-warn">! Einwilligung widerrufen</span><br><span class="text-xs muted">für Kunden geschwärzt</span>`;
  if (c.consent_reviewed_at) return `${head}<br><span class="text-xs st-text st-ok is-quiet">✓ geprüft</span>`;
  return `${head}<br><span class="cluster">${c.phone || c.phone_alt ? `<button type="button" class="btn btn-ghost btn-sm" data-perm="emergency.bearbeiten" data-consent="remove-number" data-id="${c.id}">Nummer entfernen</button>` : ""}<button type="button" class="btn btn-ghost btn-sm" data-perm="emergency.bearbeiten" data-consent="done" data-id="${c.id}">Erledigt</button></span>`;
}
function renderContacts(panel, customer) {
  const contacts = customer.contacts;
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0 muted">Reihenfolge = Anrufreihenfolge auf der Notfallkarte. Mindestens ein Kontakt mit Rolle „Bereitschaft“.</p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-secondary" id="contact-new" data-shortcut="new" data-perm="emergency.bearbeiten">Kontakt anlegen</button>
    </div>
    ${
      contacts.length === 0
        ? `<div class="mt-4 empty-state"><h2>Noch keine Kontakte</h2><p>Wer ist im Notfall zu erreichen — Systemhaus-Bereitschaft, IT-Verantwortliche(r) beim Kunden, Geschäftsführung, Internetanbieter, Versicherung?</p><button type="button" class="btn btn-secondary" id="contact-new-empty" data-perm="emergency.bearbeiten">Ersten Kontakt anlegen</button></div>`
        : `<div class="mt-4 table-wrap"><table class="data-table">
            <caption class="sr-only">Kontakte</caption>
            <thead><tr><th scope="col" class="num">#</th><th scope="col">Rolle</th><th scope="col">Name</th><th scope="col">Telefon</th><th scope="col">E-Mail</th><th scope="col">Erreichbarkeit</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${contacts
              .map(
                (c, i) => `<tr>
                  <td class="num">${i + 1}</td>
                  <td>${escapeHtml(c.role)}</td>
                  <td>${escapeHtml(c.name)}${c.is_primary ? ` <span class="badge badge-info">Hauptkontakt</span>` : ""}${dokuSourceLinkHtml(c)}</td>
                  <td class="mono phone-cell">${telLinkHtml(c.phone || "—")}${c.phone_alt ? `<br>${telLinkHtml(c.phone_alt)}` : ""}${c.source_username && !c.consent_revoked_at ? `<br><span class="text-xs muted">aus „Mein Profil“</span>` : ""}${c.consent_revoked_at ? consentRevokedHtml(c) : ""}</td>
                  <td>${escapeHtml(c.email || "—")}</td>
                  <td>${escapeHtml(c.availability || "—")}</td>
                  <td class="cell-actions">${rowActionsHtml({ what: "Kontakt", name: c.name, editAttrs: `class="btn-icon edit-btn" data-id="${c.id}"`, deleteAttrs: `class="is-danger delete-btn" data-id="${c.id}"`, order: { index: i, total: contacts.length } })}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`
    }
  `;
  panel.querySelectorAll("#contact-new, #contact-new-empty").forEach((b) => b.addEventListener("click", () => openContactDialog(customer, null)));
  panel.querySelectorAll("[data-consent]").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = contacts.find((x) => x.id === Number(b.dataset.id));
      if (b.dataset.consent === "remove-number" && !(await stackDialog.confirm(`Nummern von „${c.name}“ entfernen? Der alte Wert bleibt im Änderungsprotokoll.`, { confirmLabel: "Nummer entfernen", danger: true }))) return;
      await api(`/api/customers/${customer.id}/contacts/${c.id}/consent/${b.dataset.consent}`, { method: "POST" });
      await renderCustomer(customer.id);
    })
  );
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openContactDialog(customer, contacts.find((c) => c.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = contacts.find((x) => x.id === Number(b.dataset.id));
      if (!(await stackDialog.confirm(`Kontakt „${c.name}“ löschen?`, { confirmLabel: "Löschen", danger: true }))) return;
      await api(`/api/customers/${customer.id}/contacts/${c.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "contacts", contacts);
}

const ROLE_SUGGESTIONS = ["Systemhaus Bereitschaft", "IT-Verantwortlicher Kunde", "Geschäftsführung", "Internetanbieter (Störung)", "Versicherung (Cyber)", "Stromversorger (Störung)", "Datenschutzbeauftragte(r)"];

// Kolleg:innen aus „Mein Konto" (profile): nur wer der Übernahme zugestimmt hat. Die Werte
// werden in die Felder KOPIERT — keine Verknüpfung, keine automatische Aktualisierung.
async function wireStaffPicker(overlay) {
  const wrap = overlay.querySelector("#kf-staff-wrap");
  if (!wrap) return;
  let data;
  try {
    data = await api("/api/staff-contacts");
  } catch {
    data = { available: false, contacts: [] };
  }
  if (!data.available) {
    wrap.remove();
    return;
  }
  if (!data.contacts.length) {
    wrap.innerHTML = `<p class="hint">Noch keine Kolleg:innen haben in „Mein Profil“ zugestimmt, dass ihre Nummern in Notfallhandbücher übernommen werden dürfen.</p>`;
    return;
  }
  const select = wrap.querySelector("#kf-staff");
  select.innerHTML = `<option value="">— Kolleg:in wählen —</option>` + data.contacts.map((c, i) => `<option value="${i}">${escapeHtml(c.name)}${c.telefon ? ` · ${escapeHtml(c.telefon)}` : ""}${c.mobil ? ` · ${escapeHtml(c.mobil)}` : ""}</option>`).join("");
  select.disabled = false;
  select.addEventListener("change", () => {
    const c = data.contacts[Number(select.value)];
    if (!c) return;
    const set = (id, v) => { const el = overlay.querySelector(`#${id}`); if (el) el.value = v || ""; };
    // E13: der Kontakt merkt sich die Person — zieht sie die Einwilligung zurück, entfernt
    // emergency die Nummern wieder.
    overlay.dataset.sourceUsername = c.username;
    if (!overlay.querySelector("#kf-role").value.trim()) set("kf-role", "Systemhaus Bereitschaft");
    set("kf-name", c.name);
    set("kf-phone", c.telefon || c.mobil);
    set("kf-phone-alt", c.telefon && c.mobil ? c.mobil : "");
    if (c.email) set("kf-email", c.email);
  });
}

function openContactDialog(customer, contact) {
  const overlay = formDialog({
    title: contact ? "Kontakt bearbeiten" : "Kontakt anlegen",
    bodyHtml: `
      <div id="kf-staff-wrap">${field(`<label for="kf-staff">Aus Mitarbeiterprofil übernehmen</label>`, `<select id="kf-staff" disabled><option value="">${stackText.LOADING}</option></select>`, "Nur Kolleg:innen, die in „Mein Profil“ zugestimmt haben. Die Nummern werden kopiert; zieht die Person die Zustimmung zurück, sind sie für Kunden geschwärzt und „Heute“ bittet um Prüfung. Die Notfallkarte kann an den Kunden gehen (PDF, Kundenportal).")}</div>
      ${field(`<label for="kf-role">${required("Rolle")}</label>`, `<input id="kf-role" list="role-list" required maxlength="80" value="${escapeHtml(contact?.role || "")}"><datalist id="role-list">${ROLE_SUGGESTIONS.map((r) => `<option value="${escapeHtml(r)}">`).join("")}</datalist>`, "Enthält die Rolle „Bereitschaft“, zählt der Kontakt als Bereitschaft.")}
      ${field(`<label for="kf-name">${required("Name")}</label>`, `<input id="kf-name" required maxlength="120" value="${escapeHtml(contact?.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="kf-phone">${required("Telefon")}</label>`, `<input id="kf-phone" type="tel" required maxlength="40" class="mono" value="${escapeHtml(contact?.phone || "")}">`)}
        ${field(`<label for="kf-phone-alt">Telefon (alternativ)</label>`, `<input id="kf-phone-alt" type="tel" maxlength="40" class="mono" value="${escapeHtml(contact?.phone_alt || "")}">`)}
      </div>
      ${field(`<label for="kf-email">E-Mail</label>`, `<input id="kf-email" type="email" maxlength="200" value="${escapeHtml(contact?.email || "")}">`)}
      ${field(`<label for="kf-avail">Erreichbarkeit</label>`, `<input id="kf-avail" maxlength="200" placeholder="z. B. rund um die Uhr, Mo–Fr 8–17 Uhr" value="${escapeHtml(contact?.availability || "")}">`)}
      <label class="text-sm cluster"><input type="checkbox" id="kf-primary" ${contact?.is_primary ? "checked" : ""}> Hauptkontakt (wird auf der Notfallkarte hervorgehoben)</label>
    `,
    submitLabel: contact ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        role: val(o, "kf-role"),
        name: val(o, "kf-name"),
        phone: val(o, "kf-phone"),
        phone_alt: val(o, "kf-phone-alt"),
        email: val(o, "kf-email"),
        availability: val(o, "kf-avail"),
        is_primary: o.querySelector("#kf-primary").checked,
      };
      if (o.dataset.sourceUsername) body.source_username = o.dataset.sourceUsername;
      if (contact) await api(`/api/customers/${customer.id}/contacts/${contact.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/contacts`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
  wireStaffPicker(overlay);
}

// --- Systeme -----------------------------------------------------------------------------------
function renderSystems(panel, customer) {
  const systems = customer.systems;
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0 muted">Reihenfolge = Wiederanlauf-Reihenfolge (zuerst Netz und Speicher, dann Server, dann Dienste).</p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-secondary" id="system-new" data-shortcut="new" data-perm="emergency.bearbeiten">System anlegen</button>
    </div>
    ${
      systems.length === 0
        ? `<div class="mt-4 empty-state"><h2>Noch keine Systeme</h2><p>Welche Server, Dienste, Netzkomponenten und Cloud-Dienste sind für den Betrieb kritisch, und wie werden sie nach einem Ausfall wieder in Betrieb genommen?</p><button type="button" class="btn btn-secondary" id="system-new-empty" data-perm="emergency.bearbeiten">Erstes System anlegen</button></div>`
        : `<div class="mt-4 table-wrap"><table class="data-table">
            <caption class="sr-only">Systeme</caption>
            <thead><tr><th scope="col" class="num">Reihenfolge</th><th scope="col">System</th><th scope="col">Art</th><th scope="col">Kritikalität</th><th scope="col">Standort</th><th scope="col" class="num">RTO</th><th scope="col" class="num">RPO</th><th scope="col">Wiederanlauf</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${systems
              .map(
                (s, i) => `<tr>
                  <td class="num">${i + 1}</td>
                  <td><div><strong>${escapeHtml(s.name)}</strong>${dokuSourceLinkHtml(s)}${s.depends_on ? `<br><span class="text-xs muted">abhängig von: ${escapeHtml(s.depends_on)}</span>` : ""}</div></td>
                  <td>${escapeHtml(s.kind)}</td>
                  <td>${criticalityBadge(s.criticality)}</td>
                  <td>${escapeHtml(s.location || "—")}</td>
                  <td class="num">${fmtHours(s.rto_hours)}</td>
                  <td class="num">${fmtHours(s.rpo_hours)}</td>
                  <td>${lines(s.recovery_steps).length > 0 ? `<span class="st-text st-ok is-quiet cell-state">✓ ${lines(s.recovery_steps).length} Schritte</span>` : `<span class="st-text st-warn">! fehlt</span>`}</td>
                  <td class="cell-actions">${rowActionsHtml({ what: "System", name: s.name, editAttrs: `class="btn-icon edit-btn" data-id="${s.id}"`, deleteAttrs: `class="is-danger delete-btn" data-id="${s.id}"`, order: { index: i, total: systems.length } })}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`
    }
  `;
  if (systems.length > 0) mountBiaHints(panel, customer);
  panel.querySelectorAll("#system-new, #system-new-empty").forEach((b) => b.addEventListener("click", () => openSystemDialog(customer, null)));
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openSystemDialog(customer, systems.find((s) => s.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const s = systems.find((x) => x.id === Number(b.dataset.id));
      if (!(await stackDialog.confirm(`System „${s.name}“ löschen?`, { confirmLabel: "Löschen", danger: true }))) return;
      await api(`/api/customers/${customer.id}/systems/${s.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "systems", systems);
}

function optionsHtml(list, selected) {
  return list.map((v) => `<option value="${escapeHtml(v)}" ${v === selected ? "selected" : ""}>${escapeHtml(v)}</option>`).join("");
}

function openSystemDialog(customer, system) {
  formDialog({
    title: system ? "System bearbeiten" : "System anlegen",
    wide: true,
    bodyHtml: `
      ${field(`<label for="sf-name">${required("Name")}</label>`, `<input id="sf-name" required maxlength="120" value="${escapeHtml(system?.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="sf-kind">Art</label>`, `<select id="sf-kind">${optionsHtml(kinds.systemKinds, system?.kind || "Server")}</select>`)}
        ${field(`<label for="sf-crit">Kritikalität</label>`, `<select id="sf-crit">${optionsHtml(kinds.criticalities, system?.criticality || "mittel")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="sf-location">Standort</label>`, `<input id="sf-location" maxlength="200" placeholder="z. B. Serverraum EG, Rack 1" value="${escapeHtml(system?.location || "")}">`)}
        ${field(`<label for="sf-depends">Abhängig von</label>`, `<input id="sf-depends" maxlength="500" placeholder="z. B. Core-Switch, USV" value="${escapeHtml(system?.depends_on || "")}">`)}
      </div>
      ${field(`<label for="sf-steps">Wiederanlaufschritte</label>`, `<textarea id="sf-steps" rows="6" maxlength="5000" placeholder="Ein Schritt je Zeile">${escapeHtml(system?.recovery_steps || "")}</textarea>`, "Ein Schritt je Zeile; die Nummerierung entsteht im Druck von selbst.")}
      <div class="field-row">
        ${field(`<label for="sf-rto">RTO (Stunden)</label>`, `<input id="sf-rto" type="number" min="0" step="any" value="${system?.rto_hours ?? ""}">`, "Wie lange darf es maximal ausfallen?")}
        ${field(`<label for="sf-rpo">RPO (Stunden)</label>`, `<input id="sf-rpo" type="number" min="0" step="any" value="${system?.rpo_hours ?? ""}">`, "Wie viel Datenverlust ist maximal hinnehmbar?")}
        ${field(`<label for="sf-interval">Sicherungsintervall (Stunden)</label>`, `<input id="sf-interval" type="number" min="0" step="any" value="${system?.backup_interval_hours ?? ""}">`, "Wie oft wird gesichert? 24 = täglich. Wird gegen RPO und Geschäftsprozesse geprüft.")}
      </div>
      ${field(`<label for="sf-backup">Sicherungsort</label>`, `<input id="sf-backup" maxlength="300" placeholder="z. B. täglich auf NAS + Offsite-Kopie" value="${escapeHtml(system?.backup_location || "")}">`)}
      ${field(`<label for="sf-notes">Notizen</label>`, `<textarea id="sf-notes" rows="2" maxlength="2000">${escapeHtml(system?.notes || "")}</textarea>`)}
    `,
    submitLabel: system ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        name: val(o, "sf-name"),
        kind: val(o, "sf-kind"),
        criticality: val(o, "sf-crit"),
        location: val(o, "sf-location"),
        depends_on: val(o, "sf-depends"),
        recovery_steps: val(o, "sf-steps"),
        rto_hours: val(o, "sf-rto"),
        rpo_hours: val(o, "sf-rpo"),
        backup_interval_hours: val(o, "sf-interval"),
        backup_location: val(o, "sf-backup"),
        notes: val(o, "sf-notes"),
      };
      if (system) await api(`/api/customers/${customer.id}/systems/${system.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/systems`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

// --- Szenarien ---------------------------------------------------------------------------------
function renderScenarios(panel, customer) {
  const scenarios = customer.scenarios;
  const missingStandard = kinds.standardScenarioKinds.filter((k) => !scenarios.some((s) => s.kind === k));
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0 muted">Sofortmaßnahmen je Notfall — geschrieben für Menschen ohne IT-Kenntnisse.</p>
      <span class="spacer"></span>
      ${scenarios.length > 0 && missingStandard.length > 0 ? `<button type="button" class="btn btn-ghost" id="scenario-template" data-perm="emergency.bearbeiten">Fehlende Standard-Szenarien ergänzen (${missingStandard.length})</button>` : ""}
      <button type="button" class="btn btn-secondary" id="scenario-new" data-perm="emergency.bearbeiten">Szenario anlegen</button>
    </div>
    <p class="form-error field-error" hidden></p>
    ${
      scenarios.length === 0
        ? `<div class="mt-4 empty-state"><h2>Noch keine Szenarien</h2><p>Die Standard-Szenarien Ransomware, Stromausfall, Internetausfall und Datenverlust bringen praxistaugliche Sofortmaßnahmen mit und lassen sich danach je Kunde anpassen.</p><div class="justify-center cluster"><button type="button" class="btn btn-secondary" id="scenario-template-empty" data-perm="emergency.bearbeiten">Standard-Szenarien einfügen</button><button type="button" class="btn btn-ghost" id="scenario-new-empty" data-perm="emergency.bearbeiten">Eigenes Szenario anlegen</button></div></div>`
        : `<div class="mt-4 stack">${scenarios.map((s, i) => scenarioCardHtml(s, i, scenarios.length)).join("")}</div>`
    }
  `;
  panel.querySelectorAll("#scenario-new, #scenario-new-empty").forEach((b) => b.addEventListener("click", () => openScenarioDialog(customer, null)));
  panel.querySelectorAll("#scenario-template, #scenario-template-empty").forEach((b) =>
    b.addEventListener("click", () => fromTemplate(b, panel, `/api/customers/${customer.id}/scenarios/from-template`, customer.id))
  );
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openScenarioDialog(customer, scenarios.find((s) => s.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const s = scenarios.find((x) => x.id === Number(b.dataset.id));
      if (!(await stackDialog.confirm(`Szenario „${s.title}“ löschen?`, { confirmLabel: "Löschen", danger: true }))) return;
      await api(`/api/customers/${customer.id}/scenarios/${s.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "scenarios", scenarios);
}

function scenarioCardHtml(s, i, total) {
  return `<section class="card scenario-card" data-row-menu="">
    <div class="card-head">
      <h3><span class="badge">${escapeHtml(scenarioKindLabel(s.kind))}</span> ${escapeHtml(s.title)}</h3>
      ${rowActionsHtml({ what: "Szenario", name: s.title, editAttrs: `class="btn-icon edit-btn" data-id="${s.id}"`, deleteAttrs: `class="is-danger delete-btn" data-id="${s.id}"`, order: { index: i, total } })}
    </div>
    <p class="mt-3 mb-0 mx-0 section-label">Sofortmaßnahmen</p>
    ${listHtml(s.immediate_steps, "ol")}
    ${s.dont_do ? `<p class="mt-3 mb-0 mx-0 section-label dont-do">Auf keinen Fall</p>${listHtml(s.dont_do, "ul")}` : ""}
    ${s.escalation ? `<p class="mt-3 mb-0 mx-0 section-label">Eskalation</p><p class="mt-1 mb-0 mx-0 text-sm">${escapeHtml(s.escalation)}</p>` : ""}
  </section>`;
}

function openScenarioDialog(customer, scenario) {
  const kindOptions = kinds.scenarioKinds.map((k) => `<option value="${k}" ${(scenario?.kind || "sonstiges") === k ? "selected" : ""}>${escapeHtml(scenarioKindLabel(k))}</option>`).join("");
  formDialog({
    title: scenario ? "Szenario bearbeiten" : "Szenario anlegen",
    wide: true,
    bodyHtml: `
      <div class="field-row">
        ${field(`<label for="zf-kind">Art</label>`, `<select id="zf-kind">${kindOptions}</select>`)}
        ${field(`<label for="zf-title">${required("Titel")}</label>`, `<input id="zf-title" required maxlength="120" value="${escapeHtml(scenario?.title || "")}">`)}
      </div>
      ${field(`<label for="zf-steps">${required("Sofortmaßnahmen")}</label>`, `<textarea id="zf-steps" rows="7" required maxlength="5000" placeholder="Ein Schritt je Zeile">${escapeHtml(scenario?.immediate_steps || "")}</textarea>`, "Ein Schritt je Zeile, in der Reihenfolge, in der er ausgeführt wird.")}
      ${field(`<label for="zf-dont">Auf keinen Fall</label>`, `<textarea id="zf-dont" rows="3" maxlength="5000" placeholder="Ein Punkt je Zeile">${escapeHtml(scenario?.dont_do || "")}</textarea>`)}
      ${field(`<label for="zf-esc">Eskalation</label>`, `<input id="zf-esc" maxlength="1000" placeholder="z. B. Bereitschaft → Geschäftsführung → Versicherung" value="${escapeHtml(scenario?.escalation || "")}">`)}
    `,
    submitLabel: scenario ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = { kind: val(o, "zf-kind"), title: val(o, "zf-title"), immediate_steps: val(o, "zf-steps"), dont_do: val(o, "zf-dont"), escalation: val(o, "zf-esc") };
      if (scenario) await api(`/api/customers/${customer.id}/scenarios/${scenario.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/scenarios`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

// === emergency-tiefe: BIA, Alarmierung, Meldepflichten, Vorfälle, Übungen =========================
function disclaimerHtml() {
  return kinds.disclaimer ? `<p class="mt-0 mb-4 mx-0 callout"><span aria-hidden="true">i</span> ${escapeHtml(kinds.disclaimer)}</p>` : "";
}
function optionMap(map, selected, { empty = null } = {}) {
  return (empty != null ? `<option value="">${escapeHtml(empty)}</option>` : "") +
    Object.entries(map || {}).map(([k, v]) => `<option value="${escapeHtml(k)}" ${String(k) === String(selected ?? "") ? "selected" : ""}>${escapeHtml(v)}</option>`).join("");
}
// datetime-local ↔ Zeitstempel in Ortszeit.
function tsToLocalInput(ts) {
  if (!ts) return "";
  const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}
function localInputToIso(v) {
  return v ? new Date(v).toISOString() : "";
}
function findingHtml(f) {
  return `<li><span class="${f.severity === "warn" ? "st-text st-warn" : "muted"}">${f.severity === "warn" ? "!" : "i"}</span> ${escapeHtml(f.text)}</li>`;
}

// --- Systeme: BIA-Hinweise und Vorschlag Wiederanlauf-Reihenfolge ----------------------------------
async function mountBiaHints(panel, customer) {
  let bia;
  try {
    bia = await api(`/api/customers/${customer.id}/processes`);
  } catch {
    return; // Hinweis fehlt lieber, als dass der Reiter blockiert
  }
  if (!panel.isConnected) return;
  const warns = bia.findings.filter((f) => f.systemId != null);
  const suggest = bia.processes.length > 0 && bia.suggestion.differs;
  if (!warns.length && !suggest) return;
  const byId = new Map(customer.systems.map((s) => [s.id, s.name]));
  const box = document.createElement("div");
  box.className = "callout callout-warn";
  box.style.marginTop = "var(--space-4)";
  box.innerHTML = `
    ${warns.length ? `<p class="mt-0 mb-2 mx-0"><strong>Wiederanlauf passt nicht zu den Geschäftsprozessen</strong></p><ul class="m-0 plain-list">${warns.map(findingHtml).join("")}</ul>` : ""}
    ${suggest ? `<p class="mt-3 mb-2 mx-0">Vorschlag aus der kürzesten tolerierbaren Ausfallzeit (MTPD): ${bia.suggestion.ids.map((id) => escapeHtml(byId.get(id) || "")).join(" → ")}</p>
      <button type="button" class="btn btn-ghost btn-sm" id="apply-suggested-order" data-perm="emergency.bearbeiten">Vorschlag als Reihenfolge übernehmen</button>` : ""}`;
  panel.querySelector(".toolbar").after(box);
  box.querySelector("#apply-suggested-order")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm("Wiederanlauf-Reihenfolge nach dem Vorschlag umsortieren? Abhängigkeiten (Netz vor Server) bitte danach kurz prüfen.", { title: "Reihenfolge übernehmen", confirmLabel: "Übernehmen" }))) return;
    try {
      await api(`/api/customers/${customer.id}/systems/order`, { method: "PATCH", body: { ids: bia.suggestion.ids } });
      await renderCustomer(customer.id);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// --- Geschäftsprozesse (BIA light) ---------------------------------------------------------------
const PROCESS_CRIT = ["hoch", "mittel", "niedrig"];
async function renderProcesses(panel, customer) {
  const bia = await api(`/api/customers/${customer.id}/processes`);
  const processes = bia.processes;
  const sysName = new Map(customer.systems.map((s) => [s.id, s.name]));
  const contactName = new Map(customer.contacts.map((c) => [c.id, c.name]));
  const warns = bia.findings;
  const maxImpact = (p) => Math.max(0, ...["impact_finance", "impact_legal", "impact_reputation", "impact_operations"].map((k) => Number(p[k]) || 0));
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0 muted">Welche Abläufe des Kunden sind zeitkritisch, wie lange dürfen sie höchstens ausfallen (MTPD) — und schaffen die Systeme das?</p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-secondary" id="process-new" data-perm="emergency.bearbeiten">Prozess anlegen</button>
    </div>
    ${warns.length ? `<div class="mt-4 callout callout-warn"><p class="mt-0 mb-2 mx-0"><strong>${warns.filter((f) => f.severity === "warn").length} Widersprüche</strong> zwischen Prozessen und Wiederanlauf</p><ul class="m-0 plain-list">${warns.map(findingHtml).join("")}</ul></div>` : processes.length ? `<p class="mt-4 mb-0 mx-0"><span class="st-text st-ok">✓ Wiederanlauf passt zu den Prozessen</span></p>` : ""}
    ${
      processes.length === 0
        ? `<div class="mt-4 empty-state"><h2>Noch keine Geschäftsprozesse</h2><p>Die Business-Impact-Analyse (BSI 200-4) fragt: Was kostet es den Kunden, wenn Auftragsannahme, Abrechnung oder Produktion stillstehen? Aus der tolerierbaren Ausfallzeit folgt, welches System zuerst wieder laufen muss.</p><button type="button" class="btn btn-secondary" id="process-new-empty" data-perm="emergency.bearbeiten">Ersten Prozess anlegen</button></div>`
        : `<div class="mt-4 table-wrap"><table class="data-table">
            <caption class="sr-only">Geschäftsprozesse</caption>
            <thead><tr><th scope="col">Prozess</th><th scope="col">Kritikalität</th><th scope="col" class="num">MTPD</th><th scope="col" class="num">RTO-/RPO-Ziel</th><th scope="col">Systeme</th><th scope="col">Schaden</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${processes
              .map(
                (p, i) => `<tr>
                  <td><div><strong>${escapeHtml(p.name)}</strong>${p.owner_contact_id && contactName.has(p.owner_contact_id) ? `<br><span class="text-xs muted">verantwortlich: ${escapeHtml(contactName.get(p.owner_contact_id))}</span>` : ""}${p.emergency_operation ? `<br><span class="text-xs muted">Notbetrieb beschrieben</span>` : ""}</div></td>
                  <td>${criticalityBadge(p.criticality)}</td>
                  <td class="num">${fmtHours(p.mtpd_hours)}</td>
                  <td class="num">${fmtHours(p.rto_target_hours)} / ${fmtHours(p.rpo_target_hours)}</td>
                  <td>${p.systemIds.length ? escapeHtml(p.systemIds.map((id) => sysName.get(id)).filter(Boolean).join(", ")) : `<span class="st-text st-warn">! keine</span>`}</td>
                  <td>${maxImpact(p) ? escapeHtml(`${maxImpact(p)} – ${bia.impactLevels[maxImpact(p)]}`) : "—"}</td>
                  <td class="cell-actions">${rowActionsHtml({ what: "Prozess", name: p.name, editAttrs: `class="btn-icon edit-btn" data-id="${p.id}"`, deleteAttrs: `class="is-danger delete-btn" data-id="${p.id}"`, order: { index: i, total: processes.length } })}</td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`
    }
  `;
  panel.querySelectorAll("#process-new, #process-new-empty").forEach((b) => b.addEventListener("click", () => openProcessDialog(customer, null, bia)));
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openProcessDialog(customer, processes.find((p) => p.id === Number(b.dataset.id)), bia)));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const p = processes.find((x) => x.id === Number(b.dataset.id));
      if (!(await stackDialog.confirm(`Geschäftsprozess „${p.name}“ löschen?`, { title: "Prozess löschen", confirmLabel: "Löschen" }))) return;
      await api(`/api/customers/${customer.id}/processes/${p.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "processes", processes);
}

function openProcessDialog(customer, process, bia) {
  const impactSelect = (key, label) =>
    field(`<label for="pf-${key}">${label}</label>`, `<select id="pf-${key}">${optionMap(bia.impactLevels, process?.[key], { empty: "—" })}</select>`);
  const selected = new Set(process?.systemIds || []);
  formDialog({
    title: process ? "Geschäftsprozess bearbeiten" : "Geschäftsprozess anlegen",
    wide: true,
    bodyHtml: `
      <div class="field-row">
        ${field(`<label for="pf-name">${required("Name")}</label>`, `<input id="pf-name" required maxlength="120" placeholder="z. B. Auftragsannahme, Lohnabrechnung, Patientenaufnahme" value="${escapeHtml(process?.name || "")}">`)}
        ${field(`<label for="pf-owner">Verantwortlich</label>`, `<select id="pf-owner"><option value="">—</option>${customer.contacts.map((c) => `<option value="${c.id}" ${process?.owner_contact_id === c.id ? "selected" : ""}>${escapeHtml(`${c.name} (${c.role})`)}</option>`).join("")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="pf-crit">Kritikalität</label>`, `<select id="pf-crit">${optionsHtml(PROCESS_CRIT, process?.criticality || "mittel")}</select>`)}
        ${field(`<label for="pf-mtpd">MTPD (Stunden)</label>`, `<input id="pf-mtpd" type="number" min="0" step="any" value="${process?.mtpd_hours ?? ""}">`, "Maximal tolerierbare Ausfallzeit: Wie lange darf der Prozess höchstens stillstehen?")}
      </div>
      <div class="field-row">
        ${field(`<label for="pf-rto">RTO-Ziel (Stunden)</label>`, `<input id="pf-rto" type="number" min="0" step="any" value="${process?.rto_target_hours ?? ""}">`, "Bis wann müssen die Systeme wieder laufen (kleiner als MTPD, Puffer für Anlauf)?")}
        ${field(`<label for="pf-rpo">RPO-Ziel (Stunden)</label>`, `<input id="pf-rpo" type="number" min="0" step="any" value="${process?.rpo_target_hours ?? ""}">`, "Wie viele Stunden Daten dürfen höchstens verloren gehen?")}
      </div>
      <fieldset class="field"><legend>Schaden bei Ausfall (1 gering – 4 sehr hoch)</legend>
        <div class="field-row">
          ${impactSelect("impact_finance", "Finanzen")}
          ${impactSelect("impact_legal", "Recht/Vertrag")}
          ${impactSelect("impact_reputation", "Ansehen")}
          ${impactSelect("impact_operations", "Betrieb")}
        </div>
      </fieldset>
      <fieldset class="field"><legend>Benötigte Systeme</legend>
        ${customer.systems.length ? `<div class="gap-1 stack">${customer.systems.map((s) => `<label class="check"><input type="checkbox" name="pf-system" value="${s.id}" ${selected.has(s.id) ? "checked" : ""}> ${escapeHtml(s.name)} <span class="muted">(RTO ${escapeHtml(fmtHours(s.rto_hours))})</span></label>`).join("")}</div>` : `<p class="m-0 muted">Noch keine Systeme erfasst (Reiter „Systeme“).</p>`}
      </fieldset>
      ${field(`<label for="pf-emergency">Notbetrieb</label>`, `<textarea id="pf-emergency" rows="3" maxlength="5000" placeholder="Ein Schritt je Zeile, z. B. Aufträge auf Papierformular annehmen">${escapeHtml(process?.emergency_operation || "")}</textarea>`, "Wie läuft der Prozess ohne IT weiter? Steht im Handbuch.")}
      ${field(`<label for="pf-notes">Notizen</label>`, `<textarea id="pf-notes" rows="2" maxlength="2000">${escapeHtml(process?.notes || "")}</textarea>`)}
    `,
    submitLabel: process ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        name: val(o, "pf-name"),
        owner_contact_id: val(o, "pf-owner"),
        criticality: val(o, "pf-crit"),
        mtpd_hours: val(o, "pf-mtpd"),
        rto_target_hours: val(o, "pf-rto"),
        rpo_target_hours: val(o, "pf-rpo"),
        impact_finance: val(o, "pf-impact_finance"),
        impact_legal: val(o, "pf-impact_legal"),
        impact_reputation: val(o, "pf-impact_reputation"),
        impact_operations: val(o, "pf-impact_operations"),
        emergency_operation: val(o, "pf-emergency"),
        notes: val(o, "pf-notes"),
        systemIds: [...o.querySelectorAll('input[name="pf-system"]:checked')].map((cb) => Number(cb.value)),
      };
      if (process) await api(`/api/customers/${customer.id}/processes/${process.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/processes`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

// --- Alarmierungsstufen --------------------------------------------------------------------------
function renderAlarm(panel, customer) {
  const levels = customer.alarm || [];
  const anyDefined = levels.some((l) => l.defined);
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0 muted">Störung → Notfall → Krise (BSI 200-4): woran man die Stufe erkennt, wer sie ausruft und wer in welcher Reihenfolge alarmiert wird.</p>
      <span class="spacer"></span>
      ${levels.some((l) => !l.defined) && anyDefined ? `<button type="button" class="btn btn-ghost" id="alarm-template" data-perm="emergency.bearbeiten">Fehlende Stufen aus Vorlage</button>` : ""}
    </div>
    <p class="form-error field-error" hidden></p>
    ${
      !anyDefined
        ? `<div class="mt-4 empty-state"><h2>Noch keine Alarmierungsstufen</h2><p>Die Vorlage bringt Kriterien und Maßnahmen für Störung, Notfall und Krise mit; die Alarmierungskette stellst du danach aus den Kontakten zusammen.</p><button type="button" class="btn btn-secondary" id="alarm-template-empty" data-perm="emergency.bearbeiten">Stufen aus Vorlage anlegen</button></div>`
        : `<div class="mt-4 stack">${levels.map((l) => alarmLevelCardHtml(l)).join("")}</div>`
    }
  `;
  panel.querySelectorAll("#alarm-template, #alarm-template-empty").forEach((b) =>
    b.addEventListener("click", () => fromTemplate(b, panel, `/api/customers/${customer.id}/alarm/from-template`, customer.id))
  );
  panel.querySelectorAll("[data-alarm-edit]").forEach((b) => b.addEventListener("click", () => openAlarmDialog(customer, levels.find((l) => l.level === b.dataset.alarmEdit))));
}

// „Aus Vorlage anlegen“ (Szenarien, Alarmierungsstufen): ein Fehler steht als Fehlerzeile beim Knopf –
// im Leerzustand unter dem Knopf, sonst unter der Werkzeugleiste – über stackDialog.fieldError, also
// role="alert", bei jedem Versuch ersetzt statt angehängt (Design-Welle 2, Nachzug).
async function fromTemplate(btn, panel, url, customerId) {
  const scope = btn.closest(".empty-state") || panel;
  stackDialog.clearFieldError(scope);
  btn.classList.add("is-busy");
  btn.disabled = true;
  try {
    await api(url, { method: "POST", body: {} });
    await renderCustomer(customerId);
  } catch (err) {
    btn.classList.remove("is-busy");
    btn.disabled = false;
    stackDialog.fieldError(scope, err.message);
  }
}

function alarmLevelCardHtml(l) {
  return `<section class="card">
    <div class="card-head">
      <h3><span class="badge ${l.level === "krise" ? "st-crit" : l.level === "notfall" ? "st-warn" : ""}">${escapeHtml(l.label)}</span></h3>
      <button type="button" class="btn btn-ghost btn-sm" data-alarm-edit="${escapeHtml(l.level)}" data-perm="emergency.bearbeiten">${ICON_EDIT} Bearbeiten</button>
    </div>
    ${!l.defined ? `<p class="mt-2 mb-0 mx-0 muted">Noch nicht festgelegt.</p>` : `
      <div class="grid-auto mt-2" style="--col-min: 260px">
        <div><p class="m-0 section-label">Woran erkennbar</p>${listHtml(l.criteria, "ul")}</div>
        <div><p class="m-0 section-label">Was dann passiert</p>${listHtml(l.actions, "ol")}</div>
      </div>
      <p class="mt-2 mb-0 mx-0 text-sm"><strong>Wer ruft aus:</strong> ${escapeHtml(l.decidedBy || "—")}</p>`}
    <p class="mt-3 mb-1 mx-0 section-label">Alarmierungskette</p>
    ${l.chain.length
      ? `<ol class="plain-list">${l.chain.map((c, i) => `<li><span class="num">${i + 1}.</span> <strong>${escapeHtml(c.name)}</strong> <span class="muted">${escapeHtml(c.role)}</span> · <span class="mono">${telLinkHtml(c.phone)}</span>${c.reachMinutes != null ? ` · erreichbar binnen ${c.reachMinutes} min` : ""}${c.availability ? ` · ${escapeHtml(c.availability)}` : ""}${c.note ? ` · ${escapeHtml(c.note)}` : ""}</li>`).join("")}</ol>`
      : `<p class="m-0"><span class="st-text st-warn">! keine Kette</span> <span class="muted">— wer wird angerufen?</span></p>`}
  </section>`;
}

function openAlarmDialog(customer, level) {
  const inChain = new Map(level.chain.map((c, i) => [c.contactId, { ...c, pos: i + 1 }]));
  const defaults = level.defined ? level : { criteria: "", decidedBy: "", actions: "" };
  formDialog({
    title: `Alarmierungsstufe „${level.label}“`,
    wide: true,
    bodyHtml: `
      ${field(`<label for="al-criteria">Woran erkennbar</label>`, `<textarea id="al-criteria" rows="3" maxlength="2000" placeholder="Ein Kriterium je Zeile">${escapeHtml(defaults.criteria || "")}</textarea>`)}
      ${field(`<label for="al-decided">Wer ruft die Stufe aus</label>`, `<input id="al-decided" maxlength="200" value="${escapeHtml(defaults.decidedBy || "")}">`)}
      ${field(`<label for="al-actions">Was dann passiert</label>`, `<textarea id="al-actions" rows="3" maxlength="5000" placeholder="Ein Schritt je Zeile">${escapeHtml(defaults.actions || "")}</textarea>`)}
      <fieldset class="field"><legend>Alarmierungskette</legend>
        ${customer.contacts.length === 0 ? `<p class="m-0 muted">Noch keine Kontakte (Reiter „Kontakte“).</p>` : `
        <p class="mt-0 mb-2 mx-0 hint">Ankreuzen, wer alarmiert wird; die Position legt die Reihenfolge fest.</p>
        <div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Kontakte für die Alarmierungskette</caption>
          <thead><tr><th scope="col">Kontakt</th><th scope="col" class="num">Position</th><th scope="col" class="num">Erreichbar binnen (min)</th><th scope="col">Hinweis</th></tr></thead>
          <tbody>${customer.contacts.map((c) => {
            const cur = inChain.get(c.id);
            return `<tr>
              <td><label class="check"><input type="checkbox" name="al-contact" value="${c.id}" ${cur ? "checked" : ""}> ${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.role)})</span></label></td>
              <td class="num"><input type="number" min="1" max="99" class="emg-pos-input" aria-label="Position ${escapeHtml(c.name)}" id="al-pos-${c.id}" value="${cur ? cur.pos : ""}"></td>
              <td class="num"><input type="number" min="0" max="10080" class="emg-reach-input" aria-label="Erreichbar binnen Minuten, ${escapeHtml(c.name)}" id="al-reach-${c.id}" value="${cur && cur.reachMinutes != null ? cur.reachMinutes : ""}"></td>
              <td><input maxlength="200" aria-label="Hinweis ${escapeHtml(c.name)}" id="al-note-${c.id}" value="${escapeHtml(cur ? cur.note : "")}"></td>
            </tr>`;
          }).join("")}</tbody></table></div>`}
      </fieldset>
    `,
    onSubmit: async (o) => {
      const chosen = [...o.querySelectorAll('input[name="al-contact"]:checked')].map((cb, i) => {
        const id = Number(cb.value);
        const pos = Number(val(o, `al-pos-${id}`)) || 100 + i;
        return { contactId: id, pos, reachMinutes: val(o, `al-reach-${id}`), note: val(o, `al-note-${id}`) };
      });
      chosen.sort((a, b) => a.pos - b.pos);
      await api(`/api/customers/${customer.id}/alarm/${level.level}`, {
        method: "PUT",
        body: { criteria: val(o, "al-criteria"), decided_by: val(o, "al-decided"), actions: val(o, "al-actions"), chain: chosen.map(({ contactId, reachMinutes, note }) => ({ contactId, reachMinutes, note })) },
      });
      await renderCustomer(customer.id);
    },
  });
}

// --- Meldepflichten: Einstufung, Matrix, Vorfälle -----------------------------------------------
const DUTY_STATE = {
  ueberfaellig: ["st-text st-crit", "✕", "überfällig"],
  unverzueglich: ["st-text st-crit", "✕", "unverzüglich"],
  offen: ["st-text st-warn", "!", "offen"],
  pruefen: ["muted", "?", "prüfen"],
  gemeldet: ["st-text st-ok", "✓", "gemeldet"],
  nicht_erforderlich: ["muted", "–", "nicht erforderlich"],
  entfaellt: ["muted", "–", "entfällt"],
  optional: ["muted", "–", "optional"],
};
function dutyStateHtml(r) {
  const [cls, sign, word] = DUTY_STATE[r.state] || ["muted", "–", r.state];
  let extra = "";
  if (r.state === "offen" || r.state === "ueberfaellig") extra = ` ${r.remainingText.replace(/^überfällig /, "")} (Frist ${fmtDateTime(r.dueAt)})`;
  else if (r.state === "gemeldet" && r.last) extra = ` ${fmtDateTime(r.last.reportedAt)}${r.last.reference ? `, Az. ${r.last.reference}` : ""}`;
  return `<span class="${cls}">${sign} ${escapeHtml(word)}</span>${escapeHtml(extra)}${r.check ? `<br><span class="text-xs muted">? ${escapeHtml(r.checkReason)}</span>` : ""}`;
}

async function renderDuties(panel, customer) {
  const [d, inc] = await Promise.all([api(`/api/customers/${customer.id}/profile`), api(`/api/customers/${customer.id}/incidents`)]);
  const p = d.profile || {};
  const s = d.summary;
  const dpaOptions = Object.fromEntries(Object.entries(kinds.dpaAuthorities || {}).map(([k, v]) => [k, `${k} – ${v.name}`]));
  panel.innerHTML = `
    ${disclaimerHtml()}
    <div class="grid-auto" style="--col-min: 700px">
      <section class="card">
        <div class="card-head"><h2>Einstufung</h2><span class="${s.classified ? "st-text st-ok is-quiet" : "st-text st-warn"}">${s.classified ? "✓ eingestuft" : "! nicht eingestuft"}</span></div>
        <form id="profile-form" class="mt-3 field-group" novalidate>
          <div class="field-row">
            ${field(`<label for="pr-nis2">NIS2 (§ 28 BSIG)</label>`, `<select id="pr-nis2">${optionMap(kinds.nis2Classes, p.nis2_class || "")}</select>`, "Ob ein Kunde betroffen ist, hängt von Sektor und Größe ab — im Zweifel das BSI-Betroffenheitsprüfung-Werkzeug nutzen.")}
            <div class="justify-end field"><label class="check"><input type="checkbox" id="pr-kritis" ${p.kritis ? "checked" : ""}> Betreiber kritischer Anlagen (KRITIS)</label></div>
          </div>
          ${fieldFull(`<label for="pr-dpa">Datenschutz-Aufsicht (Bundesland)</label>`, `<select id="pr-dpa">${optionMap(dpaOptions, p.dpa_state || "", { empty: "— bitte wählen —" })}</select>`, s.dpaUrl ? `<a href="${escapeHtml(s.dpaUrl)}" target="_blank" rel="noopener">Website der Aufsicht</a> — Meldeformular und Adresse vor der Meldung prüfen.` : "Maßgeblich ist der Sitz des Kunden.")}
          ${fieldFull(`<label for="pr-dpa-contact">Hinweis zur Meldung (optional)</label>`, `<input id="pr-dpa-contact" maxlength="500" placeholder="z. B. Datenschutzbeauftragte(r) des Kunden, Kontakt" value="${escapeHtml(p.dpa_contact || "")}">`)}
          <div class="field-row">
            ${field(`<label for="pr-insurer">Cyberversicherung</label>`, `<input id="pr-insurer" maxlength="120" placeholder="Versicherer" value="${escapeHtml(p.insurer || "")}">`)}
            ${field(`<label for="pr-policy">Police-Nr.</label>`, `<input id="pr-policy" maxlength="80" value="${escapeHtml(p.insurance_policy || "")}">`)}
          </div>
          <div class="field-row">
            ${field(`<label for="pr-hotline">Schaden-Hotline</label>`, `<input id="pr-hotline" type="tel" class="mono" maxlength="40" value="${escapeHtml(p.insurance_hotline || "")}">`)}
            ${field(`<label for="pr-deadline">Meldefrist der Police (Stunden)</label>`, `<input id="pr-deadline" type="number" min="0" step="any" value="${p.insurance_deadline_hours ?? ""}">`)}
          </div>
          ${field(`<label for="pr-notes">Hinweise</label>`, `<textarea id="pr-notes" rows="2" maxlength="2000">${escapeHtml(p.notes || "")}</textarea>`)}
          <p id="profile-error" class="form-error field-error" hidden></p>
          <div class="cluster"><button type="submit" class="btn btn-secondary" data-perm="emergency.bearbeiten">Speichern</button></div>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>Vorfälle und Fristen</h2><button type="button" class="btn btn-ghost btn-sm" id="incident-new" data-perm="emergency.bearbeiten">Vorfall erfassen …</button></div>
        <p class="mt-2 mb-3 mx-0 text-sm muted">Vorfälle aus dem Vorfall-Modus der IT-Dokumentation erscheinen hier von selbst; Anruf, Phishing-Meldung oder verlorenes Notebook erfasst du direkt. Die Fristen laufen ab Kenntnisnahme.</p>
        ${inc.incidents.length === 0 ? `<p class="m-0 muted">Keine Vorfälle.</p>` : `<ul class="plain-list">${inc.incidents.map((i) => `<li>
          <button type="button" class="btn btn-ghost btn-sm" data-incident="${i.id}">${escapeHtml(i.title || "Vorfall")}</button>
          <span class="text-xs muted">Kenntnis ${fmtDateTime(i.awareAt)} · ${i.source === "doku" ? "aus dem Vorfall-Modus" : "manuell"}${i.closedAt ? ` · abgeschlossen ${fmtDateTime(i.closedAt)}${i.continueDuties ? " (Fristen laufen weiter)" : ""}` : ""}</span><br>
          ${i.summary.overdue ? `<span class="st-text st-crit">✕ ${i.summary.overdue} überfällig</span> ` : ""}${i.summary.open ? `<span class="st-text st-warn">! ${i.summary.open} offen</span>` : `<span class="st-text st-ok is-quiet">✓ nichts offen</span>`}${i.summary.next ? ` <span class="text-xs muted">nächste: ${escapeHtml(i.summary.next.label)} bis ${fmtDateTime(i.summary.next.dueAt)}</span>` : ""}
        </li>`).join("")}</ul>`}
      </section>
    </div>
    <section class="mt-5 card">
      <div class="card-head"><h2>Meldepflicht-Matrix</h2>
        <span class="cluster">
          ${d.customMatrix ? `<button type="button" class="btn btn-ghost btn-sm" id="duty-standard" data-perm="emergency.bearbeiten">Fehlende Standardpflichten ergänzen</button><button type="button" class="btn btn-secondary btn-sm" id="duty-new" data-perm="emergency.bearbeiten">Eigene Meldepflicht</button>`
            : `<button type="button" class="btn btn-ghost btn-sm" id="duty-standard" data-perm="emergency.bearbeiten">Standard übernehmen und anpassen</button>`}
        </span>
      </div>
      <p class="mt-2 mb-3 mx-0 text-sm muted">${d.customMatrix ? "Eigene Matrix dieses Kunden." : "Es gilt die Standard-Matrix (DSGVO, NIS2, Versicherung). Übernehmen, um sie für diesen Kunden anzupassen."} „Gilt“ folgt aus der Einstufung; ob eine Pflicht im Vorfall greift, aus der Einschätzung (personenbezogene Daten, erheblicher Vorfall).</p>
      <div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Meldepflichten</caption>
        <thead><tr><th scope="col">Meldung</th><th scope="col">An / Weg</th><th scope="col">Frist</th><th scope="col">Auslöser</th><th scope="col">Gilt</th>${d.customMatrix ? `<th scope="col"><span class="sr-only">Aktionen</span></th>` : ""}</tr></thead>
        <tbody>${d.matrix.map((m) => `<tr>
          <td><strong>${escapeHtml(m.label)}</strong><br><span class="text-xs muted">${escapeHtml(m.legalBasis)}</span></td>
          <td>${escapeHtml(m.recipient)}${m.channel ? `<br><span class="text-xs muted">${escapeHtml(m.channel)}</span>` : ""}</td>
          <td>${escapeHtml(m.deadlineText)}</td>
          <td>${escapeHtml(m.triggerLabel)}</td>
          <td>${m.applies ? (m.check ? `<span class="st-text st-warn">? prüfen</span><br><span class="text-xs muted">${escapeHtml(m.reason)}</span>` : `<span class="st-text st-ok is-quiet cell-state">✓ gilt</span>`) : `<span class="muted">– entfällt</span><br><span class="text-xs muted">${escapeHtml(m.reason)}</span>`}</td>
          ${d.customMatrix ? `<td class="cell-actions">${rowActionsHtml({ what: "Meldepflicht", name: m.label, editAttrs: `class="btn-icon" data-duty-edit="${m.id}"`, deleteAttrs: `class="is-danger" data-duty-delete="${m.id}"` })}</td>` : ""}
        </tr>`).join("")}${d.customMatrix ? d.duties.filter((x) => !x.active).map((x) => `<tr><td><span class="muted">${escapeHtml(x.label)}</span></td><td colspan="3"><span class="muted">– deaktiviert</span></td><td></td><td class="cell-actions"><span class="row-actions"><button type="button" class="btn-icon" data-duty-edit="${x.id}" data-perm="emergency.bearbeiten" aria-label="Meldepflicht ${escapeHtml(x.label)} bearbeiten">${ICON_EDIT}</button></span></td></tr>`).join("") : ""}</tbody>
      </table></div>
    </section>
  `;
  panel.querySelector("#profile-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    stackDialog.clearFieldError(form);
    try {
      await api(`/api/customers/${customer.id}/profile`, {
        method: "PUT",
        body: {
          nis2_class: panel.querySelector("#pr-nis2").value,
          kritis: panel.querySelector("#pr-kritis").checked,
          dpa_state: panel.querySelector("#pr-dpa").value,
          dpa_contact: panel.querySelector("#pr-dpa-contact").value,
          insurer: panel.querySelector("#pr-insurer").value,
          insurance_policy: panel.querySelector("#pr-policy").value,
          insurance_hotline: panel.querySelector("#pr-hotline").value,
          insurance_deadline_hours: panel.querySelector("#pr-deadline").value,
          notes: panel.querySelector("#pr-notes").value,
        },
      });
      stackDialog.notice("Einstufung gespeichert.");
      await renderCustomer(customer.id);
    } catch (err) {
      stackDialog.fieldError(form, err.message);
    }
  });
  panel.querySelector("#duty-standard")?.addEventListener("click", async () => {
    try {
      await api(`/api/customers/${customer.id}/duties/from-standard`, { method: "POST", body: {} });
      await renderCustomer(customer.id);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  panel.querySelector("#duty-new")?.addEventListener("click", () => openDutyDialog(customer, null));
  panel.querySelectorAll("[data-duty-edit]").forEach((b) => b.addEventListener("click", () => openDutyDialog(customer, d.duties.find((x) => x.id === Number(b.dataset.dutyEdit)))));
  panel.querySelectorAll("[data-duty-delete]").forEach((b) =>
    b.addEventListener("click", async () => {
      const x = d.duties.find((y) => y.id === Number(b.dataset.dutyDelete));
      if (!(await stackDialog.confirm(`Meldepflicht „${x.label}“ löschen? Standardpflichten lassen sich später wieder ergänzen; zum Pausieren lieber deaktivieren.`, { title: "Meldepflicht löschen", confirmLabel: "Löschen" }))) return;
      await api(`/api/customers/${customer.id}/duties/${x.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  panel.querySelector("#incident-new").addEventListener("click", () => openIncidentNewDialog(customer));
  panel.querySelectorAll("[data-incident]").forEach((b) => b.addEventListener("click", () => openIncidentDialog(customer, Number(b.dataset.incident))));
}

const DEADLINE_RULE_LABELS = { "": "Stunden ab Kenntnisnahme (leer = unverzüglich)", month_after_report: "1 Monat nach der Meldung", from_profile: "laut Police (Einstufung)" };
function openDutyDialog(customer, duty) {
  formDialog({
    title: duty ? "Meldepflicht bearbeiten" : "Eigene Meldepflicht",
    wide: true,
    bodyHtml: `
      ${field(`<label for="du-label">${required("Bezeichnung")}</label>`, `<input id="du-label" required maxlength="120" value="${escapeHtml(duty?.label || "")}">`)}
      <div class="field-row">
        ${field(`<label for="du-recipient">An</label>`, `<input id="du-recipient" maxlength="300" value="${escapeHtml(duty?.recipient || "")}">`)}
        ${field(`<label for="du-channel">Meldeweg</label>`, `<input id="du-channel" maxlength="300" value="${escapeHtml(duty?.channel || "")}">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="du-legal">Rechtsgrundlage</label>`, `<input id="du-legal" maxlength="200" value="${escapeHtml(duty?.legal_basis || "")}">`)}
        ${field(`<label for="du-trigger">Auslöser</label>`, `<select id="du-trigger">${optionMap(kinds.triggers, duty?.trigger || duty?.trigger_kind || "security")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="du-rule">Fristregel</label>`, `<select id="du-rule">${optionMap(DEADLINE_RULE_LABELS, duty?.deadline_rule || "")}</select>`)}
        ${field(`<label for="du-hours">Frist (Stunden)</label>`, `<input id="du-hours" type="number" min="0" step="any" value="${duty?.deadline_hours ?? ""}">`)}
      </div>
      ${field(`<label for="du-notes">Hinweise</label>`, `<textarea id="du-notes" rows="3" maxlength="2000">${escapeHtml(duty?.notes || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="du-active" ${!duty || duty.active ? "checked" : ""}> Aktiv (zählt in der Fristen-Uhr)</label>
    `,
    onSubmit: async (o) => {
      const body = {
        label: val(o, "du-label"), recipient: val(o, "du-recipient"), channel: val(o, "du-channel"), legal_basis: val(o, "du-legal"),
        trigger: val(o, "du-trigger"), deadline_rule: val(o, "du-rule"), deadline_hours: val(o, "du-hours"), notes: val(o, "du-notes"),
        active: o.querySelector("#du-active").checked,
      };
      if (duty) await api(`/api/customers/${customer.id}/duties/${duty.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/duties`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

function openIncidentNewDialog(customer, { onCreated } = {}) {
  formDialog({
    title: "Vorfall erfassen",
    bodyHtml: `
      ${field(`<label for="in-title">${required("Was ist passiert?")}</label>`, `<input id="in-title" required maxlength="200" placeholder="z. B. Phishing-Mail geöffnet, Notebook verloren">`)}
      ${field(`<label for="in-aware">${required("Kenntnisnahme")}</label>`, `<input id="in-aware" type="datetime-local" required value="${tsToLocalInput(Date.now())}">`, "Ab hier laufen die Meldefristen. Im Zweifel den früheren Zeitpunkt nehmen.")}
    `,
    submitLabel: "Erfassen",
    onSubmit: async (o) => {
      const r = await api(`/api/customers/${customer.id}/incidents`, { method: "POST", body: { title: val(o, "in-title"), awareAt: localInputToIso(val(o, "in-aware")) } });
      if (onCreated) onCreated(r.incident.id);
      else {
        await renderCustomer(customer.id);
        openIncidentDialog(customer, r.incident.id);
      }
    },
  });
}

// Fristen-Uhr und Meldeprotokoll eines Vorfalls — dieselbe Ansicht wie im Vorfall-Modus von doku.
async function openIncidentDialog(customer, incidentId, { onClosed } = {}) {
  let data;
  try {
    data = await api(`/api/customers/${customer.id}/incidents/${incidentId}`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  const overlay = stackDialog.open(`<div id="incident-body"></div>`, { wide: true, label: data.incident.title || "Vorfall", onClose: () => {
    if (onClosed) onClosed();
    else if (activeCustomerId === customer.id && activeTab === "meldepflichten") renderCustomer(customer.id);
  } });
  const body = overlay.querySelector("#incident-body");
  const render = (d) => {
    const inc = d.incident;
    body.innerHTML = `
      <h2>${escapeHtml(inc.title || "Vorfall")}</h2>
      <p class="mt-0 mb-2 mx-0 text-sm muted">${escapeHtml(d.disclaimer)}</p>
      <dl class="facts">
        <div><dt>Kenntnisnahme</dt><dd>${fmtDateTime(inc.awareAt)}${inc.awareSetBy ? ` <span class="muted">(${escapeHtml(inc.awareSetBy)})</span>` : ""}</dd></div>
        ${inc.url ? `<div><dt>Vorfall</dt><dd><a href="${escapeHtml(inc.url)}" target="_blank" rel="noopener">in der IT-Dokumentation öffnen ↗</a></dd></div>` : ""}
      </dl>
      <div class="mt-3 mb-3 mx-0 field-row">
        ${field(`<label for="ic-aware">Kenntnisnahme ändern</label>`, `<input id="ic-aware" type="datetime-local" data-perm="emergency.bearbeiten" value="${tsToLocalInput(inc.awareAt)}">`)}
        ${field(`<label for="ic-pd">Personenbezogene Daten betroffen?</label>`, `<select id="ic-pd" data-perm="emergency.bearbeiten">${optionMap(d.labels.personalData, inc.personalData)}</select>`)}
        ${field(`<label for="ic-sig">Erheblicher Sicherheitsvorfall (NIS2)?</label>`, `<select id="ic-sig" data-perm="emergency.bearbeiten">${optionMap(d.labels.significant, inc.significant)}</select>`)}
      </div>
      <div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Meldepflichten mit Fristen</caption>
        <thead><tr><th scope="col">Meldung</th><th scope="col">Frist</th><th scope="col">Stand</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
        <tbody>${d.clock.rows.map((r) => `<tr>
          <td><strong>${escapeHtml(r.label)}</strong><br><span class="text-xs muted">${escapeHtml([r.recipient, r.legalBasis].filter(Boolean).join(" · "))}</span></td>
          <td>${escapeHtml(r.deadlineText)}</td>
          <td>${dutyStateHtml(r)}</td>
          <td>${r.state !== "gemeldet" && r.state !== "entfaellt" ? `<button type="button" class="btn btn-ghost btn-sm" data-log="${escapeHtml(r.key)}" data-perm="emergency.bearbeiten">Protokollieren …</button>` : ""}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      <h3 class="mt-4 mb-2 mx-0">Meldeprotokoll</h3>
      ${d.log.length ? `<ul class="plain-list">${d.log.map((l) => `<li>${fmtDateTime(l.reportedAt)} · <strong>${escapeHtml(l.dutyLabel)}</strong> · <span class="${l.outcome === "gemeldet" ? "st-text st-ok" : "muted"}">${l.outcome === "gemeldet" ? "✓" : "–"} ${escapeHtml(l.outcomeLabel)}</span> · ${escapeHtml(l.outcome === "gemeldet" ? [l.recipient, l.channel].filter(Boolean).join(", ") : l.note)}${l.reference ? ` · Az. ${escapeHtml(l.reference)}` : ""} <span class="muted">(${escapeHtml(l.reportedBy || l.createdBy)})</span></li>`).join("")}</ul>` : `<p class="muted">Noch keine Meldung protokolliert.</p>`}
      <div class="actions"><button type="button" class="btn btn-ghost" id="ic-close">Schließen</button></div>`;
    body.querySelector("#ic-close").addEventListener("click", () => overlay.close());
    const put = async (payload) => {
      try {
        render(await api(`/api/customers/${customer.id}/incidents/${incidentId}`, { method: "PUT", body: payload }));
      } catch (err) {
        stackDialog.error(err.message);
      }
    };
    body.querySelector("#ic-aware").addEventListener("change", (e) => { if (e.target.value) put({ awareAt: localInputToIso(e.target.value) }); });
    body.querySelector("#ic-pd").addEventListener("change", (e) => put({ personalData: e.target.value }));
    body.querySelector("#ic-sig").addEventListener("change", (e) => put({ significant: e.target.value }));
    body.querySelectorAll("[data-log]").forEach((b) => b.addEventListener("click", () => {
      const r = d.clock.rows.find((x) => x.key === b.dataset.log);
      formDialog({
        title: r.label,
        bodyHtml: `
          ${field(`<label for="nl-outcome">Ergebnis</label>`, `<select id="nl-outcome">${optionMap(d.labels.outcomes, "gemeldet")}</select>`)}
          ${field(`<label for="nl-recipient">Gemeldet an</label>`, `<input id="nl-recipient" maxlength="300" value="${escapeHtml(r.recipient)}">`)}
          ${field(`<label for="nl-channel">Meldeweg</label>`, `<input id="nl-channel" maxlength="200" value="${escapeHtml(r.channel)}">`)}
          ${field(`<label for="nl-ref">Aktenzeichen / Referenz</label>`, `<input id="nl-ref" maxlength="200">`)}
          ${field(`<label for="nl-at">Gemeldet am</label>`, `<input id="nl-at" type="datetime-local" value="${tsToLocalInput(Date.now())}">`)}
          ${field(`<label for="nl-by">Gemeldet von</label>`, `<input id="nl-by" maxlength="120" aria-describedby="nl-by-hint">`, "Leer lassen: du selbst.", "nl-by-hint")}
          ${field(`<label for="nl-note">Bemerkung / Begründung</label>`, `<textarea id="nl-note" rows="2" maxlength="2000"></textarea>`, "Bei „nicht erforderlich“ Pflicht: warum keine Meldung nötig ist (Art. 33 Abs. 5 DSGVO).")}
        `,
        submitLabel: "Protokollieren",
        onSubmit: async (o) => {
          const next = await api(`/api/customers/${customer.id}/incidents/${incidentId}/notifications`, {
            method: "POST",
            body: { dutyKey: r.key, outcome: val(o, "nl-outcome"), recipient: val(o, "nl-recipient"), channel: val(o, "nl-channel"), reference: val(o, "nl-ref"), reportedAt: localInputToIso(val(o, "nl-at")), reportedBy: val(o, "nl-by"), note: val(o, "nl-note") },
          });
          if (body.isConnected) render(next);
        },
      });
    }));
  };
  render(data);
}

// --- Übungen mit Nachweis -----------------------------------------------------------------------
const EXERCISE_STATE = {
  never: ["st-text st-warn", "!", "noch keine Übung"],
  due: ["st-text st-crit", "✕", "überfällig"],
  soon: ["st-text st-warn", "!", "bald fällig"],
  ok: ["st-text st-ok is-quiet", "✓", "aktuell"],
};
const RUN_STATUS = { offen: "offen", in_arbeit: "in Arbeit", erledigt: "erledigt", abgebrochen: "abgebrochen", nicht_gefunden: "nicht mehr vorhanden" };
async function renderExercises(panel, customer) {
  const d = await api(`/api/customers/${customer.id}/exercises`);
  const st = d.status;
  const [cls, sign, word] = EXERCISE_STATE[st.state];
  const scenarioTitle = new Map(customer.scenarios.map((s) => [s.id, s.title]));
  panel.innerHTML = `
    <div class="toolbar">
      <p class="m-0"><span class="${cls}">${sign} ${word}</span> <span class="muted">${st.lastPerformed ? `Letzte Übung ${fmtIsoDay(st.lastPerformed)} · nächste fällig ${fmtIsoDay(st.nextDue)}` : st.planned ? `Geplant: ${fmtIsoDay(st.planned)}` : "Mindestens einmal im Jahr üben (BSI 200-4); Versicherer fragen nach dem Nachweis."}</span></p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-secondary" id="exercise-new" data-perm="emergency.bearbeiten">Übung planen oder erfassen</button>
    </div>
    ${st.perScenario.length ? `<p class="mt-3 mb-0 mx-0 text-sm muted">Je Szenario: ${st.perScenario.map((s) => `${escapeHtml(s.title)} <span class="${EXERCISE_STATE[s.state][0]}">${EXERCISE_STATE[s.state][1]} ${s.nextDue ? `fällig ${fmtIsoDay(s.nextDue)}` : EXERCISE_STATE[s.state][2]}</span>`).join(" · ")}</p>` : ""}
    ${st.openMeasures.length ? `<div class="mt-3 callout callout-warn"><strong>Offene Maßnahmen aus Übungen</strong><ul class="mt-1 mb-0 mx-0 plain-list">${st.openMeasures.map((m) => `<li><span class="${m.overdue ? "st-text st-crit" : "st-text st-warn"}">${m.overdue ? "✕ überfällig" : "! offen"}</span> ${escapeHtml(m.title)}${m.due ? ` — bis ${fmtIsoDay(m.due)}` : ""}</li>`).join("")}</ul></div>` : ""}
    ${
      d.exercises.length === 0
        ? `<div class="mt-4 empty-state"><h2>Noch keine Übung</h2><p>Alarmierungstest (alle erreichbar?), Planspiel am Tisch (Ransomware durchspielen) oder Wiederherstellungstest (Backup zurückspielen) — mit Datum, Teilnehmenden, Ergebnis und Maßnahmen als Nachweis im Handbuch.</p><button type="button" class="btn btn-secondary" id="exercise-new-empty" data-perm="emergency.bearbeiten">Erste Übung planen</button></div>`
        : `<div class="mt-4 table-wrap"><table class="data-table">
            <caption class="sr-only">Übungen</caption>
            <thead><tr><th scope="col">Datum</th><th scope="col">Übung</th><th scope="col">Teilnehmende</th><th scope="col">Ergebnis</th><th scope="col">Maßnahmen</th><th scope="col">Durchlauf</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${d.exercises.map((e) => `<tr>
              <td>${e.performed_on ? fmtIsoDay(e.performed_on) : `<span class="muted">geplant ${fmtIsoDay(e.planned_on)}</span>`}</td>
              <td><div><strong>${escapeHtml(e.title)}</strong><br><span class="text-xs muted">${escapeHtml(d.kinds[e.kind] || e.kind)}${e.scenario_id && scenarioTitle.has(e.scenario_id) ? ` · ${escapeHtml(scenarioTitle.get(e.scenario_id))}` : ""}</span></div></td>
              <td>${escapeHtml(e.participants || "—")}</td>
              <td>${e.result ? `<span class="${e.result === "erfolgreich" ? "st-text st-ok is-quiet" : e.result === "maengel" ? "st-text st-warn" : "st-text st-crit"}">${e.result === "erfolgreich" ? "✓" : e.result === "maengel" ? "!" : "✕"} ${escapeHtml(d.results[e.result])}</span>` : `<span class="muted">– offen</span>`}</td>
              <td>${e.measures ? `${escapeHtml(e.measures)}${e.measures_due ? `<br><span class="text-xs muted">bis ${fmtIsoDay(e.measures_due)}${e.measures_done ? " · ✓ erledigt" : ""}</span>` : ""}` : "—"}</td>
              <td>${e.run_url ? `<a href="${escapeHtml(e.run_url)}" target="_blank" rel="noopener">Durchlauf ↗</a><br><span class="text-xs muted">${escapeHtml(RUN_STATUS[e.run_status] || e.run_status || "")}${e.run_progress != null ? ` · ${e.run_progress} %` : ""}${e.run_status === "erledigt" && !e.result ? " — Ergebnis eintragen" : ""}</span>` : "—"}</td>
              <td class="cell-actions">${rowActionsHtml({ what: "Übung", name: e.title, editAttrs: `class="btn-icon" data-ex-edit="${e.id}"`, deleteAttrs: `class="is-danger" data-ex-delete="${e.id}"`, extra: d.runbooksAvailable && !e.run_url && !e.performed_on ? `<button type="button" data-ex-run="${e.id}" data-perm="emergency.bearbeiten">Als Durchlauf starten …</button>` : "" })}</td>
            </tr>`).join("")}</tbody>
          </table></div>`
    }
  `;
  panel.querySelectorAll("#exercise-new, #exercise-new-empty").forEach((b) => b.addEventListener("click", () => openExerciseDialog(customer, null, d)));
  panel.querySelectorAll("[data-ex-edit]").forEach((b) => b.addEventListener("click", () => openExerciseDialog(customer, d.exercises.find((e) => e.id === Number(b.dataset.exEdit)), d)));
  panel.querySelectorAll("[data-ex-delete]").forEach((b) =>
    b.addEventListener("click", async () => {
      const e = d.exercises.find((x) => x.id === Number(b.dataset.exDelete));
      if (!(await stackDialog.confirm(`Übung „${e.title}“ mit ihrem Nachweis löschen?`, { title: "Übung löschen", confirmLabel: "Löschen" }))) return;
      await api(`/api/customers/${customer.id}/exercises/${e.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  panel.querySelectorAll("[data-ex-run]").forEach((b) => b.addEventListener("click", () => startExerciseRun(customer, d.exercises.find((e) => e.id === Number(b.dataset.exRun)))));
}

function openExerciseDialog(customer, ex, d) {
  formDialog({
    title: ex ? "Übung bearbeiten" : "Übung planen oder erfassen",
    wide: true,
    bodyHtml: `
      <div class="field-row">
        ${field(`<label for="ex-kind">Art</label>`, `<select id="ex-kind">${optionMap(d.kinds, ex?.kind || "tabletop")}</select>`)}
        ${field(`<label for="ex-scenario">Szenario</label>`, `<select id="ex-scenario"><option value="">— allgemein —</option>${customer.scenarios.map((s) => `<option value="${s.id}" ${ex?.scenario_id === s.id ? "selected" : ""}>${escapeHtml(s.title)}</option>`).join("")}</select>`)}
      </div>
      ${field(`<label for="ex-title">${required("Titel")}</label>`, `<input id="ex-title" required maxlength="120" placeholder="z. B. Planspiel Ransomware mit Geschäftsführung" value="${escapeHtml(ex?.title || "")}">`)}
      <div class="field-row">
        ${field(`<label for="ex-planned">Geplant am</label>`, `<input id="ex-planned" type="date" value="${escapeHtml(ex?.planned_on || "")}">`)}
        ${field(`<label for="ex-performed">Durchgeführt am</label>`, `<input id="ex-performed" type="date" value="${escapeHtml(ex?.performed_on || "")}">`, "Erst nach der Übung eintragen — zählt für die Jahresfrist.")}
      </div>
      ${field(`<label for="ex-participants">Teilnehmende</label>`, `<input id="ex-participants" maxlength="1000" value="${escapeHtml(ex?.participants || "")}">`)}
      ${field(`<label for="ex-result">Ergebnis</label>`, `<select id="ex-result">${optionMap(d.results, ex?.result || "")}</select>`)}
      ${field(`<label for="ex-findings">Feststellungen</label>`, `<textarea id="ex-findings" rows="3" maxlength="5000">${escapeHtml(ex?.findings || "")}</textarea>`)}
      ${field(`<label for="ex-measures">Maßnahmen</label>`, `<textarea id="ex-measures" rows="2" maxlength="5000" placeholder="Was wird verbessert, von wem?">${escapeHtml(ex?.measures || "")}</textarea>`)}
      <div class="field-row">
        ${field(`<label for="ex-measures-due">Maßnahmen bis</label>`, `<input id="ex-measures-due" type="date" value="${escapeHtml(ex?.measures_due || "")}">`)}
        <div class="justify-end field"><label class="check"><input type="checkbox" id="ex-measures-done" ${ex?.measures_done ? "checked" : ""}> Maßnahmen erledigt</label></div>
      </div>
    `,
    submitLabel: ex ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        kind: val(o, "ex-kind"), scenario_id: val(o, "ex-scenario"), title: val(o, "ex-title"), planned_on: val(o, "ex-planned"), performed_on: val(o, "ex-performed"),
        participants: val(o, "ex-participants"), result: val(o, "ex-result"), findings: val(o, "ex-findings"), measures: val(o, "ex-measures"),
        measures_due: val(o, "ex-measures-due"), measures_done: o.querySelector("#ex-measures-done").checked,
      };
      if (ex) await api(`/api/customers/${customer.id}/exercises/${ex.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/exercises`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

async function startExerciseRun(customer, ex) {
  let t;
  try {
    t = await api("/api/exercise-templates");
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  if (!t.available || t.templates.length === 0) {
    stackDialog.warn(t.available ? "In den Prozessen gibt es keine Vorlage mit „Übung“ im Namen (z. B. „Notfallübung Ransomware“)." : "Die Prozesse sind gerade nicht erreichbar.");
    return;
  }
  formDialog({
    title: "Übung als Durchlauf starten",
    bodyHtml: `
      <p class="m-0 muted">Legt in den Prozessen einen Durchlauf für ${escapeHtml(customer.name)} an und verknüpft ihn mit dieser Übung. Das Ergebnis trägst du danach hier als Nachweis ein.</p>
      ${field(`<label for="er-template">Vorlage</label>`, `<select id="er-template">${t.templates.map((x) => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("")}</select>`)}
    `,
    submitLabel: "Durchlauf starten",
    onSubmit: async (o) => {
      await api(`/api/customers/${customer.id}/exercises/${ex.id}/run`, { method: "POST", body: { templateId: Number(val(o, "er-template")) } });
      stackDialog.notice("Durchlauf angelegt.");
      await renderCustomer(customer.id);
    },
  });
}

// --- Handbuch (Meta, Prüfliste, Protokoll) ----------------------------------------------------
function checklistHtml(comp) {
  return `<ul class="checklist">${comp.items
    .map(
      (i) => `<li class="${i.ok ? "st-ok" : "st-crit"}">${i.ok ? ICON_CHECK : ICON_CROSS}<span>${escapeHtml(i.label)}</span><span class="check-word">${i.ok ? "erfüllt" : "fehlt"}</span></li>`
    )
    .join("")}</ul>`;
}

// Änderungsprotokoll mit alten/neuen Werten (E2): Alteinträge haben nur den Satz.
const REVISION_FIELD_LABELS = {
  role: "Rolle", name: "Name", phone: "Telefon", phone_alt: "Telefon (alt.)", email: "E-Mail", availability: "Erreichbarkeit",
  is_primary: "Hauptkontakt", kind: "Art", criticality: "Kritikalität", location: "Standort", depends_on: "Abhängig von",
  recovery_steps: "Wiederanlaufschritte", rto_hours: "RTO (h)", rpo_hours: "RPO (h)", backup_location: "Sicherung", notes: "Notizen",
  restart_order: "Reihenfolge", title: "Titel", immediate_steps: "Sofortmaßnahmen", dont_do: "Auf keinen Fall", escalation: "Eskalation",
  version: "Version", valid_until: "Gültig bis", approved_by: "Freigegeben durch", last_reviewed_at: "Letzte Prüfung",
  storage_note: "Aufbewahrung", custom_intro: "Einleitung", address: "Adresse", reihenfolge: "Reihenfolge", szenarien: "Szenarien", eintraege: "Einträge",
};
function revisionValue(key, v) {
  if (v == null || v === "") return "—";
  if (key === "last_reviewed_at") return fmtDay(v);
  if (key === "valid_until") return fmtIsoDay(v);
  if (key === "is_primary") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.join(", ");
  const s = String(v);
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}
function revisionDiffHtml(r) {
  const before = r.before || {};
  const after = r.after || {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (!keys.length) return "";
  return `<details class="fold is-plain revision-diff"><summary>Details</summary><div class="fold-body"><ul>${keys
    .map((k) => {
      const label = escapeHtml(REVISION_FIELD_LABELS[k] || k);
      const hasB = k in before;
      const hasA = k in after;
      return `<li>${label}: ${hasB ? `<del>${escapeHtml(revisionValue(k, before[k]))}</del>` : ""}${hasB && hasA ? " → " : ""}${hasA ? `<ins>${escapeHtml(revisionValue(k, after[k]))}</ins>` : " (entfernt)"}</li>`;
    })
    .join("")}</ul></div></details>`;
}

function releaseCardHtml(customer, releaseData) {
  const status = (releaseData && releaseData.status) || customer.release;
  const list = (releaseData && releaseData.releases) || [];
  const realReleases = list.filter((r) => !r.legacy);
  const legacyOnly = list.length > 0 && realReleases.length === 0;
  return `<section class="card" id="release-card">
    <div class="card-head"><h2>Freigabe</h2><button type="button" class="btn btn-secondary" id="release-btn" data-perm="emergency.freigeben">Freigeben …</button></div>
    <p class="mt-2 mb-2 mx-0">${releaseStatusHtml(status)}</p>
    <p class="mt-0 mb-3 mx-0 text-xs muted">Freigeben schreibt den aktuellen Stand als neue Version fest (Version, Freigegeben durch, Prüfdatum). Jede spätere Änderung zeigt „geändert seit Freigabe“; frühere Fassungen bleiben als PDF abrufbar.</p>
    <label class="switch-line"><input type="checkbox" role="switch" id="portal-visible" data-perm="emergency.freigeben"${customer.meta && customer.meta.portal_visible ? " checked" : ""}> Im Kundenportal zeigen</label>
    <p class="mt-1 mb-3 mx-0 text-xs muted" id="portal-visible-hint">Nur für Kontakte mit Zugang „alle Tickets“. Gezeigt werden Anrufliste und Handbuch-PDF der jüngsten <strong>freigegebenen</strong> Fassung, nie der Entwurf und nie das Änderungsprotokoll.${list.length === 0 ? " Noch keine Freigabe — im Portal erscheint erst nach der ersten Freigabe etwas." : ""}</p>
    ${legacyOnly ? `<div class="callout callout-warn legacy-release-note">Die vorhandene Fassung wurde bei der Umstellung auf Freigaben <strong>übernommen, nicht geprüft</strong>. Das Kundenportal zeigt nichts, bis das Handbuch einmal echt freigegeben ist.</div>` : ""}
    ${
      list.length === 0
        ? ""
        : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Freigegebene Fassungen</caption><thead><tr><th scope="col">Version</th><th scope="col">Freigegeben</th><th scope="col">Durch</th><th scope="col"><span class="sr-only">PDF</span></th></tr></thead><tbody>${list
            .map(
              (r) => `<tr><td class="num">${escapeHtml(r.versionLabel)}</td><td>${fmtIsoDay(r.approvedOn)}<br><small class="muted">erfasst ${fmtDateTime(r.releasedAt)} von ${escapeHtml(r.releasedBy || "—")}</small></td><td>${escapeHtml(r.approvedBy)}${r.legacy ? `<br><span class="st-text st-warn">! übernommen, nicht geprüft</span>` : ""}${r.note ? `<br><small class="muted">${escapeHtml(r.note)}</small>` : ""}</td><td><a class="btn btn-ghost btn-sm" data-perm="emergency.exportieren" href="/api/customers/${customer.id}/releases/${r.id}/handbook.pdf">${ICON_PRINT} PDF</a></td></tr>`
            )
            .join("")}</tbody></table></div>`
    }
  </section>`;
}

function openReleaseDialog(customer) {
  const m = customer.meta;
  formDialog({
    title: "Notfallhandbuch freigeben",
    submitLabel: "Freigeben",
    bodyHtml: `
      <p class="m-0 muted">Der aktuelle Stand wird als neue Version festgeschrieben. Name und Datum der Freigabe beim Kunden stehen danach auf Deckblatt und Notfallkarte.</p>
      ${field(`<label for="rl-by">${required("Freigegeben durch (beim Kunden)")}</label>`, `<input id="rl-by" maxlength="120" required placeholder="Name, Funktion" value="${escapeHtml(m.approved_by || "")}">`)}
      ${field(`<label for="rl-on">Freigabedatum</label>`, `<input id="rl-on" type="date" value="${todayInputDate()}">`)}
      ${field(`<label for="rl-note">Bemerkung</label>`, `<textarea id="rl-note" rows="2" maxlength="1000" placeholder="z. B. Jahresprüfung mit Geschäftsführung"></textarea>`)}
    `,
    onSubmit: async (overlay) => {
      const r = await api(`/api/customers/${customer.id}/releases`, {
        method: "POST",
        body: { approvedBy: val(overlay, "rl-by"), approvedOn: val(overlay, "rl-on"), note: val(overlay, "rl-note") },
      });
      stackDialog.notice(`Freigegeben als Version ${r.versionLabel}.`);
      await renderCustomer(customer.id);
    },
  });
}

function renderHandbookTab(panel, customer, revisions, releaseData) {
  const m = customer.meta;
  const comp = customer.completeness;
  panel.innerHTML = `
    <div class="grid-auto" style="--col-min: 520px">
      <section class="card">
        <div class="card-head"><h2>Handbuch-Angaben</h2></div>
        <form id="meta-form" class="mt-3 mb-0 mx-0 field-group" novalidate>
          <dl class="m-0 facts">
            <div><dt>Version</dt><dd>${escapeHtml(m.version || "—")}</dd></div>
            <div><dt>Freigegeben durch</dt><dd>${escapeHtml(m.approved_by || "—")}</dd></div>
          </dl>
          <p class="m-0 hint">Version und „Freigegeben durch“ setzt die Freigabe (Karte „Freigabe“).</p>
          ${field(`<label for="mf-valid">Gültig bis</label>`, `<input id="mf-valid" type="date" value="${escapeHtml(m.valid_until || "")}">`, validityHtml(m.valid_until).trim() || undefined)}
          <div class="field-row">
            ${field(`<label for="mf-reviewed">Letzte Prüfung</label>`, `<input id="mf-reviewed" type="date" value="${tsToInputDate(m.last_reviewed_at)}">`)}
            <div class="field is-full"><span><button type="button" class="btn btn-ghost btn-sm" id="mf-today" data-perm="emergency.bearbeiten">Heute geprüft</button></span></div>
          </div>
          ${fieldFull(`<label for="mf-storage">Aufbewahrungsort der gedruckten Fassung</label>`, `<textarea id="mf-storage" rows="2" maxlength="500" placeholder="z. B. roter Ordner im Sekretariat, Notfallkarte am Schwarzen Brett">${escapeHtml(m.storage_note || "")}</textarea>`)}
          ${field(`<label for="mf-intro">Einleitung (Deckblatt)</label>`, `<textarea id="mf-intro" rows="3" maxlength="5000">${escapeHtml(m.custom_intro || "")}</textarea>`)}
          <p id="meta-error" class="form-error field-error" hidden></p>
          <div class="mt-3 cluster">
            <button type="submit" class="btn btn-secondary" data-perm="emergency.bearbeiten">Speichern</button>
            <span id="meta-saved" class="flash" hidden>✓ Gespeichert</span>
          </div>
        </form>
      </section>
      <div class="stack">
        ${releaseCardHtml(customer, releaseData)}
        <section class="card">
          <div class="card-head"><h2>Vollständigkeit</h2><span><strong class="num">${comp.percent} %</strong> <span class="${comp.complete ? "st-text st-ok is-quiet" : "st-text st-warn"}">${comp.complete ? "✓ vollständig" : "! lückenhaft"}</span></span></div>
          ${checklistHtml(comp)}
        </section>
        <section class="card">
          <div class="card-head"><h2>Drucken</h2></div>
          <p class="mt-2 mb-3 mx-0 muted">Die Notfallkarte ist eine Seite zum Aushängen (A4 oder DIN lang): „Notfallkarte drucken“ oben. Das Handbuch enthält alles inklusive Wiederanlaufplan und Änderungsprotokoll: oben unter „Mehr“ → „Handbuch drucken“.</p>
          <div class="cluster">
            <a class="btn btn-secondary" data-perm="emergency.exportieren" href="/api/customers/${customer.id}/handbook.pdf">${ICON_PRINT} Offline-PDF (mit Logos)</a>
          </div>
          <p class="mt-2 mb-0 mx-0 text-xs muted">Das Offline-PDF ist druckfertig fürs Ordner im Serverraum — mit Deckblatt, Logos und großer Anrufliste, unabhängig vom Browser.</p>
        </section>
        ${customer.dokuAvailable ? `
        <section class="card" id="doku-import-card">
          <div class="card-head"><h2>Aus ${DOKU_NAME} übernehmen</h2></div>
          <p class="mt-2 mb-3 mx-0 muted">Holt Kontakte, kritische Systeme, Internetanschluss, Backup, Microsoft 365 und Dienstleister aus der IT-Dokumentation — nie Passwörter. Jede Übernahme mit Vorschau, nichts wird ohne Auswahl geschrieben.</p>
          <div id="doku-freshness" class="mb-3 hidden"></div>
          <div class="cluster">
            <button type="button" class="btn btn-secondary" id="doku-import-btn" data-perm="emergency.bearbeiten">Aus ${DOKU_NAME} übernehmen</button>
          </div>
        </section>` : ""}
      </div>
    </div>
    <section class="mt-5 card">
      <div class="card-head"><h2>Änderungsprotokoll</h2></div>
      ${
        revisions.length === 0
          ? `<p class="mt-2 mb-0 mx-0 muted">Noch keine Einträge.</p>`
          : `<div class="mt-3 table-wrap"><table class="data-table"><caption class="sr-only">Änderungsprotokoll</caption><thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead><tbody>${revisions
              .map((r) => `<tr><td class="num">${fmtDateTime(r.created_at)}</td><td>${escapeHtml(r.actor)}</td><td>${escapeHtml(r.summary)}${revisionDiffHtml(r)}</td></tr>`)
              .join("")}</tbody></table></div>`
      }
    </section>
  `;
  panel.querySelector("#release-btn").addEventListener("click", () => openReleaseDialog(customer));
  const portalBox = panel.querySelector("#portal-visible");
  portalBox.addEventListener("change", async () => {
    const want = portalBox.checked;
    portalBox.checked = !want;
    if (want) {
      const ok = await stackDialog.confirm("Die jüngste freigegebene Fassung (Anrufliste und Handbuch-PDF) im Kundenportal zeigen? Sichtbar für Kontakte des Kunden mit Zugang „alle Tickets“.", { title: "Im Kundenportal zeigen", confirmLabel: "Zeigen" });
      if (!ok) return;
    }
    portalBox.disabled = true;
    try {
      const r = await api(`/api/customers/${customer.id}/portal`, { method: "PUT", body: { visible: want } });
      portalBox.checked = r.portalVisible;
      if (customer.meta) customer.meta.portal_visible = r.portalVisible ? 1 : 0;
      stackDialog.notice(r.portalVisible ? "Im Kundenportal sichtbar." : "Im Kundenportal ausgeblendet.");
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      portalBox.disabled = false;
    }
  });
  panel.querySelector("#mf-today").addEventListener("click", () => { panel.querySelector("#mf-reviewed").value = todayInputDate(); });
  panel.querySelector("#meta-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    stackDialog.clearFieldError(form);
    const body = {
      valid_until: panel.querySelector("#mf-valid").value,
      last_reviewed_at: inputDateToTs(panel.querySelector("#mf-reviewed").value),
      storage_note: panel.querySelector("#mf-storage").value,
      custom_intro: panel.querySelector("#mf-intro").value,
    };
    try {
      await api(`/api/customers/${customer.id}/handbook-meta`, { method: "PUT", body });
      await renderCustomer(customer.id);
      const saved = document.getElementById("meta-saved");
      if (saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 2000); }
    } catch (err) {
      stackDialog.fieldError(form, err.message);
    }
  });
  const dokuBtn = panel.querySelector("#doku-import-btn");
  if (dokuBtn) {
    dokuBtn.addEventListener("click", () => openDokuImportDialog(customer.id));
    checkDokuFreshness(customer.id, panel);
  }
}

// --- „Aus doku übernehmen" (Paket K) ------------------------------------------------------------
// Aktualitäts-Hinweis: beim Öffnen des Handbuch-Reiters abgefragt, mit serverseitigem Zeitlimit
// (lib/doku-import.js). Ein Fehler zeigt bewusst KEINEN Hinweis, statt die Ansicht zu blockieren.
async function checkDokuFreshness(customerId, panel) {
  const banner = panel.querySelector("#doku-freshness");
  if (!banner) return;
  try {
    const status = await api(`/api/customers/${customerId}/doku-import/status`);
    if (!banner.isConnected) return; // Reiter inzwischen gewechselt
    if (status.checked && status.changed) {
      banner.classList.remove("hidden");
      const n = status.openCount || 0;
      banner.innerHTML = `<span class="st-text st-warn">! ${n} ${n === 1 ? "Änderung" : "Änderungen"} in der Dokumentation offen</span><br><span class="muted">${status.everImported ? "Noch nicht übernommen — auch bewusst abgewählte Einträge zählen, bis sie übernommen sind." : "Noch nie aus der Dokumentation übernommen."}</span>`;
    }
  } catch {
    // Kein Hinweis statt Blockade (Auftrag Punkt 2).
  }
}

const DOKU_CATEGORY_ORDER = ["device", "firewall", "internet", "backup", "m365", "provider"];
function groupDokuPreview(preview) {
  const contacts = preview.contacts.filter((c) => c.status !== "unveraendert").map((c) => ({ ...c, table: "contacts" }));
  const byCategory = new Map();
  for (const s of preview.systems) {
    if (s.status === "unveraendert") continue;
    const key = s.category || "device";
    if (!byCategory.has(key)) byCategory.set(key, { label: s.categoryLabel || key, items: [] });
    byCategory.get(key).items.push({ ...s, table: "systems" });
  }
  const systemGroups = DOKU_CATEGORY_ORDER.filter((k) => byCategory.has(k)).map((k) => byCategory.get(k));
  return [{ label: "Ansprechpartner", items: contacts }, ...systemGroups].filter((g) => g.items.length > 0);
}
function dokuFieldSummary(table, fields) {
  return table === "contacts"
    ? `${fields.name || "—"} — ${fields.role || "—"}`
    : [fields.name, fields.kind, fields.location].filter(Boolean).join(" · ");
}
function dokuImportItemHtml(it) {
  const key = `${it.table}:${it.source_key}`;
  const summary = dokuFieldSummary(it.table, it.fields);
  const before = it.existing ? dokuFieldSummary(it.table, it.existing) : null;
  const badge = it.status === "neu" ? `<span class="badge badge-info">neu</span>` : `<span class="badge st-warn">! geändert</span>`;
  return `<li class="doku-import-item">
    <label class="check">
      <input type="checkbox" name="doku-import-key" value="${escapeHtml(key)}" checked>
      <span>${escapeHtml(summary)}</span>
    </label>
    ${badge}
    ${before ? `<p class="muted doku-import-sub">Bisher hier: ${escapeHtml(before)}</p>` : ""}
    ${it.source_url ? `<p class="doku-import-sub"><a href="${escapeHtml(it.source_url)}" target="_blank" rel="noopener">In ${DOKU_NAME} ansehen ↗</a></p>` : ""}
  </li>`;
}

// Alte "loc:*:admin"-Kontakte, die vor K2 (2026-09-24) übernommen wurden: doku liefert sie nicht
// mehr als Fakt (Domänen-Admin-KONTO, keine Person). Nur eine informative Liste, keine
// Auswahl-Checkbox — nichts wird hier automatisch geschrieben oder gelöscht (Auftrag), der Nutzer
// entfernt so einen Kontakt bei Bedarf selbst über die reguläre Kontaktverwaltung (Reiter Kontakte).
function orphanedContactsHtml(orphaned) {
  if (!orphaned || orphaned.length === 0) return "";
  return `<section class="mb-3 card">
    <div class="card-head"><h2>Nicht mehr in der Quelle</h2></div>
    <p class="mt-2 mb-2 mx-0 muted">Diese Kontakte kamen früher aus dem Domänen-Admin-Konto je Standort — ${DOKU_NAME} liefert sie seither nicht mehr. Sie werden nicht automatisch entfernt; bei Bedarf bitte selbst im Reiter „Kontakte" löschen.</p>
    <ul class="list-plain">${orphaned
      .map((c) => `<li class="doku-import-item">${escapeHtml(c.name || "—")} — ${escapeHtml(c.role || "—")}</li>`)
      .join("")}</ul>
  </section>`;
}

async function openDokuImportDialog(customerId) {
  let preview;
  try {
    preview = await api(`/api/customers/${customerId}/doku-import/preview`);
  } catch (err) {
    stackDialog.error(err.message || `${DOKU_NAME} ist gerade nicht erreichbar.`);
    return;
  }
  const groups = groupDokuPreview(preview);
  const orphaned = preview.orphanedContacts || [];
  if (groups.length === 0 && orphaned.length === 0) {
    stackDialog.notice("Keine neuen oder geänderten Fakten in der Dokumentation gefunden.");
    return;
  }
  const overlay = stackDialog.open(
    `<h2>Aus ${DOKU_NAME} übernehmen</h2>
     <form id="doku-import-form">
       <p class="muted">Vorschau der Fakten aus der Dokumentation — nie Passwörter. Ausgewählte Einträge werden als Kontakt bzw. System angelegt oder aktualisiert; alles andere bleibt unverändert.</p>
       ${groups.length > 0 ? `<div class="mt-2 mb-2 mx-0 cluster">
         <button type="button" class="btn btn-ghost" id="doku-select-all">Alle auswählen</button>
         <button type="button" class="btn btn-ghost" id="doku-select-none">Keine auswählen</button>
       </div>` : ""}
       ${groups
         .map(
           (g) => `<section class="mb-3 card">
              <div class="card-head"><h2>${escapeHtml(g.label)}</h2></div>
              <ul class="doku-import-list">${g.items.map(dokuImportItemHtml).join("")}</ul>
            </section>`
         )
         .join("")}
       ${orphanedContactsHtml(orphaned)}
       <p id="doku-import-error" class="form-error field-error" hidden></p>
       <div class="actions">
         <button type="button" class="btn btn-ghost" id="doku-import-cancel">${groups.length > 0 ? "Abbrechen" : "Schließen"}</button>
         ${groups.length > 0 ? `<button type="submit" class="btn btn-primary">Ausgewählte übernehmen</button>` : ""}
       </div>
     </form>`,
    { wide: true }
  );
  overlay.querySelector("#doku-import-cancel").addEventListener("click", () => overlay.close());
  // Ohne neue/geänderte Fakten (nur die "Nicht mehr in der Quelle"-Liste) gibt es weder die
  // Auswahl-Knöpfe noch den Absenden-Knopf — nur "Schließen" oben.
  overlay.querySelector("#doku-select-all")?.addEventListener("click", () => {
    overlay.querySelectorAll('input[name="doku-import-key"]').forEach((cb) => (cb.checked = true));
  });
  overlay.querySelector("#doku-select-none")?.addEventListener("click", () => {
    overlay.querySelectorAll('input[name="doku-import-key"]').forEach((cb) => (cb.checked = false));
  });
  overlay.querySelector("#doku-import-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (groups.length === 0) return;
    stackDialog.clearFieldError(overlay);
    const keys = [...overlay.querySelectorAll('input[name="doku-import-key"]:checked')].map((cb) => cb.value);
    if (keys.length === 0) {
      stackDialog.fieldError(overlay, "Bitte mindestens einen Eintrag auswählen.");
      return;
    }
    const btn = overlay.querySelector('button[type="submit"]');
    btn.classList.add("is-busy");
    try {
      const result = await api(`/api/customers/${customerId}/doku-import/apply`, { method: "POST", body: { keys } });
      overlay.close();
      const rest = result.openCount ? ` ${result.openCount} ${result.openCount === 1 ? "Änderung bleibt" : "Änderungen bleiben"} offen.` : "";
      stackDialog.notice(`${result.added} neu übernommen, ${result.updated} aktualisiert.${rest}`);
      if (activeCustomerId === customerId) await renderCustomer(customerId);
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
      btn.classList.remove("is-busy");
    }
  });
}

// --- Druck: Notfallkarte -----------------------------------------------------------------------
const CARD_STEPS = [
  "Ruhe bewahren – nichts überstürzen, nichts „schnell noch“ ausprobieren.",
  "Betroffene Geräte vom Netz trennen: Netzwerkkabel ziehen, WLAN aus. Geräte NICHT ausschalten.",
  "Sofort anrufen – in der Reihenfolge unten. Nicht erreichbar? Nächste Nummer.",
  "Festhalten: Was ist passiert? Seit wann? Welche Geräte? Foto vom Bildschirm machen.",
  "Keine Lösegeldforderung beantworten, keine Passwörter eingeben, nichts löschen.",
];

function printToolbar(customerId, extraHtml = "", { printPrimary = true } = {}) {
  return `<div class="toolbar print-toolbar no-print">
    <a class="btn btn-ghost" href="${tabHash(customerId, activeCustomerId === customerId ? activeTab : DEFAULT_TAB)}">← Zurück zum Kunden</a>
    ${extraHtml}
    <span class="spacer"></span>
    <button type="button" class="btn ${printPrimary ? "btn-primary" : "btn-secondary"}" id="print-btn">${ICON_PRINT} Drucken</button>
  </div>`;
}
function wirePrint() {
  view.querySelector("#print-btn").addEventListener("click", () => window.print());
}

// Ernstfall-Ansicht (WB-01): Bildschirmteil über der Notfallkarte — Fristen ab Kenntnis, offene Vorfälle,
// Knopf zum Starten der Uhr. Nur am Bildschirm; die Druckfassung der Karte bleibt unverändert.
function ernstfallHtml(hb, incidents) {
  const open = incidents.filter((i) => !i.closedAt || i.continueDuties);
  const duties = (hb.dutyMatrix || []).filter((d) => d.applies);
  return `<section class="card ernstfall no-print" aria-labelledby="ernstfall-h">
    <div class="card-head"><h2 id="ernstfall-h">Fristen im Ernstfall</h2>
      <button type="button" class="btn btn-primary" id="incident-start" data-perm="emergency.bearbeiten">${ICON_PLUS} Vorfall erfassen – Fristen starten</button>
    </div>
    <p class="mt-2 mb-3 mx-0 text-sm"><strong>Die Fristen laufen ab Kenntnis des Vorfalls.</strong> Uhrzeit sofort festhalten; im Zweifel den früheren Zeitpunkt nehmen.</p>
    ${open.length === 0 ? `<p class="mt-0 mb-3 mx-0 muted">Kein Vorfall offen.</p>` : `<ul class="plain-list mb-3">${open.map((i) => `<li>
      <button type="button" class="btn btn-secondary btn-sm" data-incident="${i.id}">${escapeHtml(i.title || "Vorfall")}</button>
      <span class="text-xs muted">Kenntnis ${fmtDateTime(i.awareAt)}</span>
      ${i.summary.overdue ? `<span class="st-text st-crit">✕ ${i.summary.overdue} überfällig</span> ` : ""}${i.summary.open ? `<span class="st-text st-warn">! ${i.summary.open} offen</span>` : `<span class="st-text st-ok is-quiet">✓ nichts offen</span>`}${i.summary.next ? ` <span class="text-xs muted">nächste: ${escapeHtml(i.summary.next.label)} bis ${fmtDateTime(i.summary.next.dueAt)}</span>` : ""}
    </li>`).join("")}</ul>`}
    ${duties.length === 0 ? `<p class="m-0 muted">Keine Meldepflicht hinterlegt oder eingestuft. Einstufung im Reiter Meldepflichten.</p>` : `<div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Meldepflichten mit Fristen</caption>
      <thead><tr><th scope="col">Meldung</th><th scope="col">An / Weg</th><th scope="col">Frist</th></tr></thead>
      <tbody>${duties.map((d) => `<tr><td><strong>${escapeHtml(d.label)}</strong>${d.check ? ` <span class="st-text st-warn">? prüfen</span>` : ""}</td><td>${escapeHtml([d.recipient, d.channel].filter(Boolean).join(" · "))}</td><td>${escapeHtml(d.deadlineText)}</td></tr>`).join("")}</tbody>
    </table></div>`}
  </section>`;
}

async function renderCard(id, format) {
  const [hb, incidents] = await Promise.all([
    api(`/api/customers/${id}/handbook`),
    api(`/api/customers/${id}/incidents`).then((r) => r.incidents).catch(() => []),
  ]);
  const c = hb.customer;
  const isDl = format === "dl";
  view.innerHTML = `
    ${printToolbar(id, `<nav class="m-0 tabs is-pills" aria-label="Format">
      <a class="tab-btn ${!isDl ? "active" : ""}" ${!isDl ? 'aria-current="page"' : ""} href="#/kunden/${id}/karte">A4</a>
      <a class="tab-btn ${isDl ? "active" : ""}" ${isDl ? 'aria-current="page"' : ""} href="#/kunden/${id}/karte/dl">DIN lang</a>
    </nav>`, { printPrimary: false })}
    <div class="view-header no-print"><div>
      <p class="crumb"><a href="${tabHash(id, DEFAULT_TAB)}">${escapeHtml(c.name)}</a> / Ernstfall</p>
      <h1 data-view-title="Ernstfall · ${escapeHtml(c.name)}">Ernstfall starten</h1>
      <p class="mt-1 mb-0 mx-0 muted">Wen du jetzt anrufst und welche Fristen laufen. Die Nummern sind antippbar; unten die Notfallkarte zum Drucken.</p>
    </div></div>
    ${ernstfallHtml(hb, incidents)}
    <article class="print-sheet emergency-card ${isDl ? "is-dl" : ""}" lang="de">
      <h2 class="card-title">IT-Notfallkarte</h2>
      <p class="customer-line"><strong>${escapeHtml(c.name)}</strong>${c.address ? ` · ${escapeHtml(c.address)}` : ""}</p>
      <h2>Im Notfall</h2>
      <ol class="card-steps">${CARD_STEPS.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>
      <h2 class="call-heading">${ICON_PHONE} Sofort anrufen – in dieser Reihenfolge</h2>
      ${
        hb.contacts.length === 0
          ? `<p>Noch keine Kontakte hinterlegt.</p>`
          : `<ol class="call-list">${hb.contacts
              .map(
                (k, i) => `<li>
                  <span class="call-nr num">${i + 1}.</span>
                  <span class="call-body">
                    <span class="call-head"><span class="call-role">${escapeHtml(k.role)}${k.is_primary ? " · Hauptkontakt" : ""}</span> <span class="call-name">${escapeHtml(k.name)}</span></span>
                    <span class="call-line"><span class="call-phone">${telLinkHtml(k.phone)}</span>${k.phone_alt ? ` <span class="call-alt">alt. ${telLinkHtml(k.phone_alt)}</span>` : ""}${k.availability ? ` <span class="call-avail">${escapeHtml(k.availability)}</span>` : ""}</span>
                  </span>
                </li>`
              )
              .join("")}</ol>`
      }
      <p class="card-footer">
        <span>Version ${escapeHtml(hb.meta.version || "—")}</span>
        <span>Stand ${fmtDay(hb.meta.last_reviewed_at || hb.generatedAt)}</span>
        <span>Gültig bis ${fmtIsoDay(hb.meta.valid_until)}</span>
        ${hb.meta.storage_note ? `<span class="dl-hide prewrap">Handbuch: ${escapeHtml(hb.meta.storage_note)}</span>` : ""}
        ${hb.brandName ? `<span class="dl-hide">Erstellt von ${escapeHtml(hb.brandName)}</span>` : ""}
      </p>
    </article>
  `;
  wirePrint();
  const again = () => renderCard(id, format);
  view.querySelector("#incident-start").addEventListener("click", () => openIncidentNewDialog(c, { onCreated: (iid) => { again().then(() => openIncidentDialog(c, iid, { onClosed: again })); } }));
  view.querySelectorAll("[data-incident]").forEach((b) => b.addEventListener("click", () => openIncidentDialog(c, Number(b.dataset.incident), { onClosed: again })));
}

// --- Druck: Kapitel aus emergency-tiefe (Alarmierung, Meldepflichten, BIA, Übungen) -------------
function printAlarmSection(hb) {
  const levels = (hb.alarm || []).filter((l) => l.defined || l.chain.length);
  return `<section>
    <h2>2. Alarmierung und Eskalation</h2>
    ${levels.length === 0 ? `<p class="muted">Noch keine Alarmierungsstufen festgelegt.</p>` : levels.map((l, i) => `<div class="scenario-block">
      <h3>2.${i + 1} ${escapeHtml(l.label)}</h3>
      ${l.criteria ? `<p class="section-label">Woran erkennbar</p>${listHtml(l.criteria, "ul")}` : ""}
      ${l.decidedBy ? `<p><strong>Wer ruft aus:</strong> ${escapeHtml(l.decidedBy)}</p>` : ""}
      ${l.actions ? `<p class="section-label">Was dann passiert</p>${listHtml(l.actions, "ol")}` : ""}
      ${l.chain.length ? `<p class="section-label">Alarmierungskette</p><table class="data-table"><caption class="sr-only">Alarmierungskette ${escapeHtml(l.label)}</caption><thead><tr><th scope="col" class="num">#</th><th scope="col">Rolle / Name</th><th scope="col">Telefon</th><th scope="col">Erreichbar</th></tr></thead><tbody>${l.chain
        .map((c, j) => `<tr><td class="num">${j + 1}</td><td>${escapeHtml(c.role)}: ${escapeHtml(c.name)}</td><td class="mono">${telLinkHtml(c.phone)}${c.phoneAlt ? `<br>${telLinkHtml(c.phoneAlt)}` : ""}</td><td>${escapeHtml([c.reachMinutes != null ? `binnen ${c.reachMinutes} min` : "", c.availability, c.note].filter(Boolean).join(" · ") || "—")}</td></tr>`)
        .join("")}</tbody></table>` : ""}
    </div>`).join("")}
  </section>`;
}

function printDutiesSection(hb) {
  const p = hb.profile || {};
  return `<section>
    <h2>3. Meldepflichten und Fristen</h2>
    <p class="small">${escapeHtml(hb.disclaimer || "")}</p>
    <dl class="facts">
      <div><dt>NIS2-Einstufung</dt><dd>${escapeHtml(p.nis2Label || "noch nicht eingestuft")}${p.kritis ? " · KRITIS" : ""}</dd></div>
      <div><dt>Datenschutz-Aufsicht</dt><dd class="${p.dpaName ? "" : "is-empty"}">${escapeHtml(p.dpaName ? `${p.dpaName}${p.dpaUrl ? ` (${p.dpaUrl})` : ""}` : "nicht hinterlegt")}</dd></div>
      <div><dt>Cyberversicherung</dt><dd class="${p.insurer ? "" : "is-empty"}">${p.insurer ? [escapeHtml(p.insurer), p.insurancePolicy && escapeHtml(`Police ${p.insurancePolicy}`), p.insuranceHotline && `Hotline ${telLinkHtml(p.insuranceHotline)}`, p.insuranceDeadlineHours != null && escapeHtml(`Meldefrist ${fmtHours(p.insuranceDeadlineHours)}`)].filter(Boolean).join(", ") : "keine hinterlegt"}</dd></div>
    </dl>
    <p><strong>Die Fristen laufen ab Kenntnis des Vorfalls — Uhrzeit sofort notieren.</strong></p>
    <table class="data-table"><caption class="sr-only">Meldepflichten</caption><thead><tr><th scope="col">Meldung</th><th scope="col">An / Weg</th><th scope="col">Frist</th><th scope="col">Wann</th></tr></thead><tbody>${(hb.dutyMatrix || [])
      .map((d) => `<tr><td>${escapeHtml(d.label)}<br><small>${escapeHtml(d.legalBasis)}</small></td><td>${escapeHtml([d.recipient, d.channel].filter(Boolean).join(" · "))}</td><td>${escapeHtml(d.deadlineText)}</td><td>${d.applies ? escapeHtml(d.triggerLabel) + (d.check ? " (Einstufung prüfen)" : "") : `– entfällt: ${escapeHtml(d.reason)}`}</td></tr>`)
      .join("")}</tbody></table>
  </section>`;
}

function printProcessesSection(hb) {
  const ps = hb.processes || [];
  return `<section>
    <h2>4. Geschäftsprozesse und tolerierbare Ausfallzeiten</h2>
    <p>MTPD = maximal tolerierbare Ausfallzeit des Prozesses. Die Systeme dahinter müssen vorher wieder laufen (RTO-Ziel) und dürfen höchstens so viele Stunden Daten verlieren (RPO-Ziel).</p>
    ${ps.length === 0 ? `<p class="muted">Keine Geschäftsprozesse erfasst.</p>` : `<table class="data-table"><caption class="sr-only">Geschäftsprozesse</caption><thead><tr><th scope="col">Prozess</th><th scope="col">Kritikalität</th><th scope="col" class="num">MTPD</th><th scope="col" class="num">RTO-/RPO-Ziel</th><th scope="col">Systeme</th></tr></thead><tbody>${ps
      .map((p) => `<tr><td>${escapeHtml(p.name)}${p.ownerName ? `<br><small>verantwortlich: ${escapeHtml(p.ownerName)}</small>` : ""}</td><td>${escapeHtml(p.criticality)}</td><td class="num">${fmtHours(p.mtpd_hours)}</td><td class="num">${fmtHours(p.rto_target_hours)} / ${fmtHours(p.rpo_target_hours)}</td><td>${escapeHtml((p.systemNames || []).join(", ") || "—")}</td></tr>`)
      .join("")}</tbody></table>
      ${ps.filter((p) => p.emergency_operation).map((p) => `<div class="system-block"><h3>Notbetrieb: ${escapeHtml(p.name)}</h3>${listHtml(p.emergency_operation, "ol")}</div>`).join("")}
      ${(hb.biaFindings || []).length ? `<p class="section-label">Prüfung Wiederanlauf gegen Prozesse</p><ul>${hb.biaFindings.map((f) => `<li>${f.severity === "warn" ? "! " : "i "}${escapeHtml(f.text)}</li>`).join("")}</ul>` : ""}`}
  </section>`;
}

function printExercisesSection(hb) {
  const ex = hb.exercises || [];
  const st = hb.exerciseStatus;
  return `<section>
    <h2>7. Übungen und Tests</h2>
    ${st ? `<p><strong>${st.lastPerformed ? `Letzte Übung ${fmtIsoDay(st.lastPerformed)} · nächste fällig ${fmtIsoDay(st.nextDue)}${st.state === "due" ? " (überfällig)" : ""}` : `Noch keine Übung durchgeführt${st.planned ? ` · geplant ${fmtIsoDay(st.planned)}` : ""}`}</strong></p>` : ""}
    ${ex.length === 0 ? `<p class="muted">Keine Übungen erfasst.</p>` : `<table class="data-table"><caption class="sr-only">Übungen</caption><thead><tr><th scope="col">Datum</th><th scope="col">Übung</th><th scope="col">Teilnehmende</th><th scope="col">Ergebnis</th><th scope="col">Maßnahmen</th></tr></thead><tbody>${ex
      .map((e) => `<tr><td>${e.performed_on ? fmtIsoDay(e.performed_on) : `geplant ${fmtIsoDay(e.planned_on)}`}</td><td>${escapeHtml(`${e.kindLabel}: ${e.title}`)}${e.scenarioTitle ? `<br><small>${escapeHtml(e.scenarioTitle)}</small>` : ""}</td><td>${escapeHtml(e.participants || "—")}</td><td>${escapeHtml(e.resultLabel)}</td><td>${escapeHtml(e.measures || "—")}${e.measures_due ? `<br><small>bis ${fmtIsoDay(e.measures_due)}${e.measures_done ? ", erledigt" : ""}</small>` : ""}</td></tr>`)
      .join("")}</tbody></table>`}
  </section>`;
}

// --- Druck: Handbuch ---------------------------------------------------------------------------
async function renderHandbook(id) {
  const hb = await api(`/api/customers/${id}/handbook`);
  const c = hb.customer;
  const m = hb.meta;
  view.innerHTML = `
    ${printToolbar(id)}
    <article class="print-sheet handbook" lang="de">
      <section class="cover no-break">
        <p class="section-label">IT-Notfallhandbuch</p>
        <h1 data-view-title="Handbuch · ${escapeHtml(c.name)}">${escapeHtml(c.name)}</h1>
        <p class="customer-line">${escapeHtml(c.address || "")}</p>
        <dl class="facts">
          <div><dt>Version</dt><dd>${escapeHtml(m.version || "—")}</dd></div>
          <div><dt>Stand</dt><dd>${fmtDay(m.last_reviewed_at || hb.generatedAt)}</dd></div>
          <div><dt>Gültig bis</dt><dd>${fmtIsoDay(m.valid_until)}</dd></div>
          <div><dt>Freigegeben durch</dt><dd class="${m.approved_by ? "" : "is-empty"}">${escapeHtml(m.approved_by || "nicht hinterlegt")}</dd></div>
          <div><dt>Freigabestatus</dt><dd>${releaseStatusHtml(hb.release)}</dd></div>
          <div><dt>Aufbewahrung</dt><dd class="${m.storage_note ? "prewrap" : "is-empty"}">${escapeHtml(m.storage_note || "nicht hinterlegt")}</dd></div>
          ${hb.brandName ? `<div><dt>Erstellt von</dt><dd>${escapeHtml(hb.brandName)}</dd></div>` : ""}
        </dl>
        ${m.custom_intro ? `<p class="mt-5 prewrap">${escapeHtml(m.custom_intro)}</p>` : ""}
        <p class="mt-5 small">Erstellt am ${fmtDateTime(hb.generatedAt)}. Vollständigkeit der Angaben: ${hb.completeness.percent} % (${hb.completeness.complete ? "vollständig" : "lückenhaft"}).</p>
      </section>

      <section class="toc">
        <h2>Inhalt</h2>
        <ol>
          <li>Notfallkontakte und Anrufreihenfolge</li>
          <li>Alarmierung und Eskalation</li>
          <li>Meldepflichten und Fristen</li>
          <li>Geschäftsprozesse und tolerierbare Ausfallzeiten</li>
          <li>Kritische Systeme und Wiederanlaufplan</li>
          <li>Notfallszenarien und Sofortmaßnahmen</li>
          <li>Übungen und Tests</li>
          <li>Anhang: Änderungsprotokoll</li>
        </ol>
      </section>

      <section>
        <h2>1. Notfallkontakte und Anrufreihenfolge</h2>
        <p>Im Notfall in dieser Reihenfolge anrufen. Ist ein Kontakt nicht erreichbar, den nächsten wählen.</p>
        ${
          hb.contacts.length === 0
            ? `<p class="muted">Keine Kontakte hinterlegt.</p>`
            : `<table class="data-table"><caption class="sr-only">Notfallkontakte</caption><thead><tr><th scope="col" class="num">#</th><th scope="col">Rolle</th><th scope="col">Name</th><th scope="col">Telefon</th><th scope="col">E-Mail</th><th scope="col">Erreichbarkeit</th></tr></thead><tbody>${hb.contacts
                .map(
                  (k, i) => `<tr><td class="num">${i + 1}</td><td>${escapeHtml(k.role)}${k.is_primary ? "<br><small>Hauptkontakt</small>" : ""}</td><td>${escapeHtml(k.name)}</td><td class="mono">${telLinkHtml(k.phone)}${k.phone_alt ? `<br>${telLinkHtml(k.phone_alt)}` : ""}</td><td>${escapeHtml(k.email || "—")}</td><td>${escapeHtml(k.availability || "—")}</td></tr>`
                )
                .join("")}</tbody></table>`
        }
      </section>

      ${printAlarmSection(hb)}
      ${printDutiesSection(hb)}
      ${printProcessesSection(hb)}

      <section>
        <h2>5. Kritische Systeme und Wiederanlaufplan</h2>
        <p>Wiederanlauf in der angegebenen Reihenfolge — erst wenn ein System läuft, das nächste starten. RTO = Zeit bis zum Wiederanlauf, RPO = maximal tolerierbarer Datenverlust.</p>
        ${
          hb.systems.length === 0
            ? `<p class="muted">Keine Systeme hinterlegt.</p>`
            : `<table class="data-table"><caption class="sr-only">Kritische Systeme</caption><thead><tr><th scope="col" class="num">Reihenfolge</th><th scope="col">System</th><th scope="col">Art</th><th scope="col">Kritikalität</th><th scope="col">Standort</th><th scope="col" class="num">RTO</th><th scope="col" class="num">RPO</th></tr></thead><tbody>${hb.systems
                .map((s, i) => `<tr><td class="num">${i + 1}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.kind)}</td><td>${escapeHtml(s.criticality)}</td><td>${escapeHtml(s.location || "—")}</td><td class="num">${fmtHours(s.rto_hours)}</td><td class="num">${fmtHours(s.rpo_hours)}</td></tr>`)
                .join("")}</tbody></table>
              ${hb.systems
                .map(
                  (s, i) => `<div class="system-block">
                    <h3>5.${i + 1} ${escapeHtml(s.name)} <span class="small">(${escapeHtml(s.kind)}, Kritikalität ${escapeHtml(s.criticality)})</span></h3>
                    <dl class="facts">
                      ${s.location ? `<div><dt>Standort</dt><dd>${escapeHtml(s.location)}</dd></div>` : ""}
                      ${s.depends_on ? `<div><dt>Abhängig von</dt><dd>${escapeHtml(s.depends_on)}</dd></div>` : ""}
                      ${s.backup_location ? `<div><dt>Sicherung</dt><dd>${escapeHtml(s.backup_location)}</dd></div>` : ""}
                      ${s.notes ? `<div><dt>Hinweise</dt><dd class="prewrap">${escapeHtml(s.notes)}</dd></div>` : ""}
                    </dl>
                    <p class="mt-2 section-label">Wiederanlaufschritte</p>
                    ${listHtml(s.recovery_steps, "ol")}
                  </div>`
                )
                .join("")}`
        }
      </section>

      <section>
        <h2>6. Notfallszenarien und Sofortmaßnahmen</h2>
        ${
          hb.scenarios.length === 0
            ? `<p class="muted">Keine Szenarien hinterlegt.</p>`
            : hb.scenarios
                .map(
                  (s, i) => `<div class="scenario-block">
                    <h3>6.${i + 1} ${escapeHtml(s.title)}${scenarioKindLabel(s.kind) !== s.title ? ` <span class="small">(${escapeHtml(scenarioKindLabel(s.kind))})</span>` : ""}</h3>
                    <p class="section-label">Sofortmaßnahmen</p>
                    ${listHtml(s.immediate_steps, "ol")}
                    ${s.dont_do ? `<p class="section-label dont-do">Auf keinen Fall</p>${listHtml(s.dont_do, "ul")}` : ""}
                    ${s.escalation ? `<p class="section-label">Eskalation</p><p>${escapeHtml(s.escalation)}</p>` : ""}
                  </div>`
                )
                .join("")
        }
      </section>

      ${printExercisesSection(hb)}

      <section>
        <h2>8. Anhang: Änderungsprotokoll</h2>
        ${
          hb.revisions.length === 0
            ? `<p class="muted">Keine Einträge.</p>`
            : `<table class="data-table"><caption class="sr-only">Änderungsprotokoll</caption><thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead><tbody>${hb.revisions
                .slice(0, 50)
                .map((r) => `<tr><td class="num">${fmtDateTime(r.created_at)}</td><td>${escapeHtml(r.actor)}</td><td>${escapeHtml(r.summary)}</td></tr>`)
                .join("")}</tbody></table>`
        }
      </section>
    </article>
  `;
  wirePrint();
}

// Wurzel-Deep-Link ?customer=<uuid> (ohne Hash, z. B. von einer Kundenchip-Aktion) — vor dem
// ersten route()-Aufruf in die Hash-Variante übersetzen, dann normal weiterrouten.
(function redirectRootCustomerDeepLink() {
  if (location.hash) return;
  const params = new URLSearchParams(location.search);
  const customer = params.get("customer");
  if (!customer) return;
  history.replaceState(null, "", location.pathname);
  location.hash = `#/kunden?customer=${encodeURIComponent(customer)}`;
})();

// Rechte (shared/perms-ui.js): deaktiviert Knöpfe mit data-perm, auch in später gerenderten Ansichten.
loadMe().then((me) => window.stackPerms && window.stackPerms.init(me));
route();
