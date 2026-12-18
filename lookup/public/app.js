const view = document.getElementById("view");

// Anzeigenamen statt App-Kurznamen in Fließtext (Re-Audit R4, Nutzerbefund): "status" ist der
// Docker-/URL-Slug, kein Nutzerwort. window.stack.appName() kommt aus shared/links.js, derselben
// Quelle wie Kopfzeile und Dashboard-Kacheln — so bleibt der Text richtig, wenn der Name sich
// dort mal ändert.
const STATUS_NAME = window.stack.appName("status");
const LOOKUP_NAME = window.stack.appName("lookup");

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Mehrere Stellen setzen Werte in `value="…"`/`data-…="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Eine Live-Region für alle Fehlertexte: die Fehler landen sonst nur per innerHTML in der
// jeweiligen Ergebnisfläche, was Screenreader nicht ansagen. Die Region ist visuell verborgen
// (.sr-only aus tokens.css) und wird vor jeder Meldung geleert, damit derselbe Text zweimal
// hintereinander erneut angesagt wird.
const liveErrors = document.createElement("div");
liveErrors.id = "live-errors";
liveErrors.className = "sr-only";
liveErrors.setAttribute("aria-live", "polite");
liveErrors.setAttribute("aria-atomic", "true");
document.body.appendChild(liveErrors);

function announceError(message) {
  liveErrors.textContent = "";
  requestAnimationFrame(() => {
    liveErrors.textContent = `Fehler: ${message}`;
  });
}

// Sichtbare Fehlermeldung als Markup PLUS Ansage in der Live-Region — an jeder Stelle, die einen
// Fehler in eine Ergebnisfläche schreibt, statt beides einzeln zu pflegen.
function errorHtml(message) {
  const text = String(message || friendlyFetchError.TEXT.unexpected);
  announceError(text);
  return `<p class="field-error">${escapeHtml(text)}</p>`;
}

// --- Kundenkontext (L-3) ---
// Für welchen Kunden gerade geprüft wird. Kommt aus dem Feld „Kunde“ über den Prüfformularen oder
// aus dem Shell-Kunden (?customer=<zentrale Kennung>). Jede Prüfung schickt ihn mit; der Verlauf
// merkt ihn sich, die Kundenakte zeigt ihn. Nur Anzeige- und Zuordnungshilfe: der Server prüft die
// Kennung selbst (unbekannt oder im Papierkorb → abgelehnt).
let checkCustomer = null; // { id, name }
let centralCustomers = null; // Liste aus GET /api/customers, einmal geladen
const initialCustomerId = new URLSearchParams(location.search).get("customer");
if (initialCustomerId) checkCustomer = { id: initialCustomerId, name: "" };
else if (window.stackShell && window.stackShell.customer) checkCustomer = window.stackShell.customer;

// Das Feld „Kunde“ übernimmt den in der Kopfzeile gewählten Kunden, statt ihn ein zweites Mal
// abzufragen (Design-Runde 3, 2026-09-28): die Shell meldet jeden Kundenwechsel (auch die erste
// Wiederherstellung aus Cache/Adresse) über dieses Ereignis. Wer die Prüfung ohne Kunde speichern
// will, überschreibt das Feld weiterhin frei per Hand (`change`-Listener in wireCustomerContext).
document.addEventListener("stack:customer", (ev) => {
  const c = ev.detail;
  checkCustomer = c && c.id ? { id: String(c.id), name: c.name || "" } : null;
  const input = document.getElementById("ctx-customer");
  if (!input) return;
  input.value = checkCustomer ? checkCustomer.name : "";
  const state = document.getElementById("ctx-customer-state");
  if (state) state.textContent = checkCustomer ? `✓ Prüfungen werden „${checkCustomer.name}“ zugeordnet.` : "";
});

async function loadCentralCustomers() {
  if (centralCustomers) return centralCustomers;
  try {
    const data = await fetch("/api/customers").then((r) => r.json());
    centralCustomers = Array.isArray(data.customers) ? data.customers : [];
  } catch {
    centralCustomers = [];
  }
  if (checkCustomer && !checkCustomer.name) {
    const hit = centralCustomers.find((c) => String(c.id) === String(checkCustomer.id));
    checkCustomer = hit ? { id: String(hit.id), name: hit.name } : null;
  }
  return centralCustomers;
}
function customerByName(name) {
  const needle = String(name || "").trim().toLowerCase();
  if (!needle || !centralCustomers) return null;
  const hit = centralCustomers.find((c) => c.name.trim().toLowerCase() === needle);
  return hit ? { id: String(hit.id), name: hit.name } : null;
}

// Feld „Kunde“ über den Prüfformularen. Ein Name aus dem Kundenstamm setzt den Kontext, ein leeres
// Feld löscht ihn; Freitext ohne Treffer zählt nicht (der Verlauf kennt nur zentrale Kunden).
function customerContextHtml() {
  return `
    <div class="customer-context">
      <label for="ctx-customer">Kunde <span class="muted">(optional — Prüfungen erscheinen dann in der Kundenakte)</span></label>
      <input id="ctx-customer" type="text" list="ctx-customer-options" autocomplete="off" placeholder="Kunde wählen" value="${escapeHtml(checkCustomer ? checkCustomer.name : "")}">
      <datalist id="ctx-customer-options"></datalist>
      <p class="muted ctx-customer-state" id="ctx-customer-state" role="status">${checkCustomer && checkCustomer.name ? `&#10003; Prüfungen werden „${escapeHtml(checkCustomer.name)}“ zugeordnet.` : ""}</p>
    </div>`;
}
async function wireCustomerContext(onChange) {
  const input = document.getElementById("ctx-customer");
  if (!input) return;
  const list = await loadCentralCustomers();
  const datalist = document.getElementById("ctx-customer-options");
  if (datalist) datalist.innerHTML = list.map((c) => `<option value="${escapeHtml(c.name)}">`).join("");
  if (checkCustomer && checkCustomer.name && !input.value) input.value = checkCustomer.name;
  const state = document.getElementById("ctx-customer-state");
  const show = () => {
    if (!state) return;
    if (checkCustomer) state.textContent = `✓ Prüfungen werden „${checkCustomer.name}“ zugeordnet.`;
    else if (input.value.trim()) state.textContent = "! Kein Kunde aus dem Kundenstamm — Prüfungen werden ohne Kunde gespeichert.";
    else state.textContent = "";
  };
  show();
  input.addEventListener("change", () => {
    checkCustomer = customerByName(input.value);
    show();
    if (onChange) onChange();
  });
}

// fetch mit lesbaren Fehlern (TX-03): Netz-, Sitzungs- und Neustartfehler werden zu einem Satz mit Ausweg.
async function fetchJson(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    throw new Error(friendlyFetchError(err));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

async function api(path, body) {
  return fetchJson(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, customerCentralId: checkCustomer ? checkCustomer.id : null, customerName: checkCustomer ? checkCustomer.name : null }),
  });
}

// --- Übernahme nach status (L-1) ---
// Aus den Ergebnisreitern: welcher Reiter welche Überwachung in status anbietet.
const TRANSFER_BY_MODE = { ssl: ["ssl"], whois: ["domain"], blacklist: ["blacklist"], emailsec: ["emailsec"], dns: ["dns"], full: ["ssl", "domain", "blacklist", "emailsec"] };
const TRANSFER_LABELS = { ssl: "Zertifikat", domain: "Domain-Ablauf", blacklist: "Blacklist", emailsec: "Mail-Konfiguration", dns: "DNS-Änderungen" };
const canTransfer = () => Boolean(window.stackPerms && window.stackPerms.can("lookup.nach-status"));

function transferResultText(data) {
  const ok = data.results.filter((r) => r.ok);
  const bad = data.results.filter((r) => !r.ok);
  const lines = ok.map((r) => `✓ ${r.host} — ${TRANSFER_LABELS[r.type] || r.type}: ${r.existing ? "schon vorhanden, verknüpft" : "angelegt"}`);
  bad.forEach((r) => lines.push(`! ${r.host} — ${TRANSFER_LABELS[r.type] || r.type}: ${r.error}`));
  return lines.join("\n");
}

// Knopf „In status überwachen“ unter einem Ergebnis. Beim Gesamt-Check mehrere Arten auf einmal.
function appendTransferOffer(el, forMode, host) {
  const types = TRANSFER_BY_MODE[forMode];
  if (!types || !host || !canTransfer()) return;
  const box = document.createElement("div");
  box.className = "transfer-offer";
  const label = types.length > 1 ? `In ${STATUS_NAME} überwachen (${types.map((t) => TRANSFER_LABELS[t]).join(", ")})` : `In ${STATUS_NAME} überwachen (${TRANSFER_LABELS[types[0]]})`;
  box.innerHTML = `<button type="button" class="btn btn-ghost">${escapeHtml(label)}</button>`;
  el.appendChild(box);
  const btn = box.querySelector("button");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const data = await api("/api/status-monitors/bulk", { items: types.map((type) => ({ host, type })) });
      const text = transferResultText(data);
      if (data.failed) await window.stackDialog.warn(text, { title: "Teilweise übernommen" });
      else await window.stackDialog.notice(`${text}\n\nWarnungen kommen ab jetzt über die Benachrichtigungen von ${STATUS_NAME}.`, { title: `In ${STATUS_NAME} überwacht` });
    } catch (err) {
      await window.stackDialog.error(err.message, { title: "Nicht übernommen" });
    } finally {
      btn.disabled = false;
    }
  });
}

// lookup prüft immer nur genau jetzt. Dauerhafte Überwachung mit Alarm liegt in status — dieser
// Hinweis zeigt den Weg dorthin, ohne dass hier eine Domain im Code steht: data-link wird von
// /shared/links.js aufgelöst. Weil er in dynamisch gerendertes Markup kommt, muss nach dem
// innerHTML-Setzen applyStackLinks() laufen (links.js löst nur beim DOMContentLoaded von selbst).
function monitoringHintHtml(reasonText) {
  return `<p class="muted monitoring-hint">${escapeHtml(reasonText)} Dauerhaft überwachen mit Alarm → <a href="#" data-link="app:status">Monitoring</a></p>`;
}
function applyStackLinks(scope) {
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(scope || document);
}

const DNS_TYPE_LABELS = { A: "A", AAAA: "AAAA", MX: "MX", TXT: "TXT", NS: "NS", CNAME: "CNAME", SOA: "SOA" };
const PROPAGATION_TYPE_LABELS = { A: "A", AAAA: "AAAA", MX: "MX", TXT: "TXT", NS: "NS", CNAME: "CNAME" };
const TAB_LABELS = {
  full: "Gesamt-Check",
  emailsec: "E-Mail-Sicherheit",
  dns: "DNS",
  dnsprop: "DNS-Propagation",
  ptr: "Reverse DNS",
  port: "Port-Check",
  path: "Pfad-Diagnose",
  ssl: "SSL-Zertifikat",
  tlsdeep: "TLS-Tiefenprüfung",
  httpcheck: "HTTP-Sicherheit",
  whois: "Whois",
  blacklist: "Blacklist",
  mac: "MAC-Hersteller",
  geoip: "GeoIP",
  subnet: "Subnetz-Rechner",
  watchlist: "SSL-Watchlist",
  batch: "Batch-Modus",
  history: "Verlauf",
};
// Fachliche Gruppierung statt einer gleichrangigen Button-Wolke — Gesamt-Check zuerst (am
// häufigsten gebraucht), Rest nach Themenbereich. Reine Anzeige-Reihenfolge; TAB_LABELS bleibt die
// Quelle für den Text jeder Prüfung.
const TAB_GROUPS = [
  { label: "Schnellprüfung", modes: ["full", "batch", "history"] },
  { label: "E-Mail", modes: ["emailsec"] },
  { label: "DNS", modes: ["dns", "dnsprop", "ptr"] },
  { label: "Netzwerk", modes: ["port", "path", "geoip", "subnet", "mac"] },
  { label: "Web & Sicherheit", modes: ["ssl", "tlsdeep", "httpcheck", "blacklist", "watchlist"] },
  { label: "Informationen", modes: ["whois"] },
];

// Shared by render() and renderWatchlistTab() — both show the same tab bar, just with different
// panel content below it. Real role="tablist"/"tab" semantics (not just styled buttons): the
// selection immediately swaps which form/panel is shown, which is exactly the case the APG tab
// pattern is for. Group labels are plain text between buttons, not part of the tab strip itself —
// arrow-key navigation (see shared/tablist.js) only ever lands on the buttons.
function tabsHtml() {
  return `
    <div class="tabs is-pills" role="tablist" id="lookup-tabs" aria-label="Diagnoseart">
      ${TAB_GROUPS.map(
        (g) => `
        <div class="tab-group" role="none"><span class="tab-group-label">${escapeHtml(g.label)}</span><div class="tab-group-tabs scroll-row" role="none">${g.modes
          .map(
            (m) => `<button type="button" role="tab" id="tab-${m}" aria-selected="${mode === m}" aria-controls="lookup-panel"
              class="tab-btn ${mode === m ? "active" : ""}" data-mode="${m}">${TAB_LABELS[m]}</button>`
          )
          .join("")}</div></div>`
      ).join("")}
    </div>`;
}
// Am Handy springt der Fokus nicht ins Feld: er öffnet die Tastatur und scrollt den Kopf mit der Werkzeugwahl aus dem Bild
// (Live-Prüfung Welle 3, 375 px). Am Rechner bleibt das Feld beim Laden vorbelegt wie bisher.
function hostAutofocus() {
  const narrow = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(max-width: 640px), (pointer: coarse)").matches;
  return narrow ? "" : " autofocus";
}
function wireTabs() {
  const tablist = view.querySelector('[role="tablist"]');
  // Adresse „#<diagnoseart>“ (WZ-04): die alten Sprünge #watchlist und #history aus Ticket und Kundenakte
  // sind dieselbe Schreibweise. Beim Laden/Zurück/Link (source "hash") bleibt der Fokus, wo er ist (AX-07).
  // Der ganze Hash gehört dieser Leiste: „#zzz“ oder „#/gibtsnicht“ melden „Diesen Reiter gibt es nicht“ (RA-01).
  wireTablist(
    tablist,
    (tab, { source } = {}) => {
      mode = tab.dataset.mode;
      const targetId = tab.id;
      render();
      if (source !== "hash") document.getElementById(targetId)?.focus();
    },
    { hash: { prefix: "#", unknown: true } }
  );
}

let mode = "full";
let lastHost = "";

// Deep-Link mit vorbelegtem Host (Design-Runde 4, Paket d4-rest): ?host=<Eingabe> aus der
// Palettenaktion „Domain prüfen: …" (shared/app-shell.js, dieselbe Prüfung dort als
// hostLikeQuery) oder einem externen Link. Streng geprüft, BEVOR der Wert das Feld füllt — die
// Adresse kam nicht zwingend vom Nutzer selbst. Ein ungültiger Wert wird stillschweigend
// ignoriert: kein vorbelegtes Feld, keine Fehlermeldung (die Adresse ist kein Formular, das der
// Nutzer gerade abgeschickt hat).
// Review-Nachbesserung: der Check startet nur automatisch, wenn zusätzlich &run=1 in der Adresse
// steht — das setzt ausschließlich die eigene Palettenaktion. Ein fremder Link mit nur ?host=
// (Chat, Mail, ein präparierter „Domain prüfen"-Link von außen) füllt das Feld vor, löst aber
// keinen Netzwerk-Zugriff auf einen fremden Host mehr ohne bewussten Klick auf „Prüfen" aus.
// Beide Parameter verschwinden danach aus der Adresse (wie ?neu=1 in shared/app-shell.js), damit
// ein Neuladen nicht denselben Check wiederholt.
const HOST_PARAM_RE = /^(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/i;
function validHostParam(value) {
  const v = String(value || "").trim();
  if (!v || v.length > 253 || /\s/.test(v)) return "";
  return HOST_PARAM_RE.test(v) ? v : "";
}
const hostUrlParams = new URLSearchParams(location.search);
const hostParam = validHostParam(hostUrlParams.get("host"));
const hostAutoRun = Boolean(hostParam) && hostUrlParams.get("run") === "1";
if (hostParam) lastHost = hostParam;
function stripHostUrlParams() {
  const search = new URLSearchParams(location.search);
  search.delete("host");
  search.delete("run");
  const s = search.toString();
  history.replaceState(history.state, "", location.pathname + (s ? "?" + s : "") + location.hash);
}

// Per-viewer convenience only (like the theme toggle) — never anything sensitive, just recently
// queried hostnames so you don't have to retype them.
const RECENT_KEY = "lookup_recent_hosts";
function getRecentHosts() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}
function addRecentHost(host) {
  try {
    const list = getRecentHosts().filter((h) => h !== host);
    list.unshift(host);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    // localStorage unavailable (private mode etc.) — recent-hosts is a convenience, fine to skip.
  }
}

// Reiter, deren Prüfungen im Verlauf landen oder die eine Übernahme nach status anbieten — dort
// steht das Kundenfeld über dem Formular.
const CONTEXT_MODES = ["full", "emailsec", "dns", "ssl", "tlsdeep", "httpcheck", "whois", "blacklist"];

// Kopf jeder Ansicht: H1 bleibt der Werkzeugname, der Reiter steht im Tab-Titel (data-view-title, „Gesamt-Check · Netzwerkanalyse · Marke“).
function lookupHeader() {
  return `<div class="view-header"><div><h1 data-view-title="${escapeHtml(TAB_LABELS[mode] || "")}">Netzwerkanalyse</h1><p>DNS, Erreichbarkeit, Zertifikate und E-Mail-Sicherheit einer Domain oder IP prüfen.</p></div></div>`;
}

// Ein/Mehrzahl ohne „(en)“-Klammern.
function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
// „2 kritische Probleme, 1 Warnung“ — richtige Ein-/Mehrzahl statt „1 Warnung(en)“.
function issueSummaryText(critical, warn) {
  const crit = critical === 1 ? "1 kritisches Problem" : `${critical} kritische Probleme`;
  const warnings = plural(warn, "Warnung", "Warnungen");
  return critical > 0 ? `${crit}, ${warnings}` : warn > 0 ? warnings : "Keine Probleme gefunden";
}

// --- Ergebniskopf (WZ-02) ----------------------------------------------------------------------------------
// Jede Prüfung zeichnet ihr Ergebnis selbst (render…Result); hier bekommt es danach überall denselben Kopf wie im
// Werkzeug-Muster (shared/tokens.css): Titel links, rechts Kopieren und – wo es sie gibt – die Berichtsknöpfe.
// Kopiert wird der Ergebnistext in Zeilen („Aussteller: …“), nicht das Markup.
const RESULT_TEXT_SKIP = ".tool-result-head, button, script, style, .transfer-offer, .monitoring-hint";
function collectResultText(node, out) {
  for (const c of node.children) {
    if (c.matches(RESULT_TEXT_SKIP)) continue;
    if (c.matches(".result-row")) out.push(`${c.children[0] ? c.children[0].textContent.trim() : ""}: ${c.children[1] ? c.children[1].textContent.trim() : ""}`);
    else if (c.matches("h3")) out.push("", c.textContent.trim());
    else if (c.matches("tr")) out.push(Array.from(c.children).map((x) => x.textContent.trim()).join("  |  "));
    else if (c.matches("li, p, pre, caption, .port-chip")) {
      const t = c.textContent.replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    } else if (c.children.length) collectResultText(c, out);
    else if (c.textContent.trim()) out.push(c.textContent.trim());
  }
}
function decorateResult(el) {
  const oldRow = el.querySelector(":scope > .result-header-row");
  const h = oldRow ? oldRow.querySelector("h2") : el.querySelector(":scope > h2");
  if (!h) return; // Fehler und Leerzustände haben keinen Kopf
  const title = h.textContent.trim();
  const head = oldRow || document.createElement("div");
  head.className = "tool-result-head";
  const titleBox = document.createElement("div");
  titleBox.className = "tool-result-title";
  let actions = oldRow ? oldRow.querySelector(".result-header-actions") : null;
  if (!actions) {
    actions = document.createElement("div");
    // Ein Knopf, der direkt neben der Überschrift stand (TLS, HTTP): in die Aktionen.
    if (oldRow) Array.from(oldRow.children).filter((c) => c !== h).forEach((c) => actions.appendChild(c));
  }
  actions.className = "tool-result-actions";
  if (!oldRow) h.parentNode.insertBefore(head, h);
  titleBox.appendChild(h);
  head.replaceChildren(titleBox, actions);
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "btn-icon is-outlined";
  copy.setAttribute("aria-label", "Ergebnis kopieren");
  copy.title = "Ergebnis kopieren";
  copy.innerHTML = stackIcon("copy");
  actions.insertBefore(copy, actions.firstChild);
  copy.addEventListener("click", () => {
    const lines = [title];
    collectResultText(el, lines);
    stackCopy(copy, lines.join("\n").replace(/\n{3,}/g, "\n\n"));
  });
}

function render() {
  if (mode === "watchlist") {
    renderWatchlistTab();
    return;
  }
  if (mode === "batch") {
    renderBatchTab();
    return;
  }
  if (mode === "history") {
    renderHistoryTab();
    return;
  }
  const recent = getRecentHosts();
  view.innerHTML = `
    ${lookupHeader()}
    ${tabsHtml()}
    <div class="card">
      ${CONTEXT_MODES.includes(mode) ? customerContextHtml() : ""}
      <form id="lookup-form" class="tool-input">
        <div class="field">
          <label for="lf-host">${mode === "mac" ? "MAC-Adresse" : mode === "subnet" ? "IP-Adresse / Prefix (CIDR)" : "Host / Domain / IP"}</label>
          <input id="lf-host" name="host" type="text" required placeholder="${
            mode === "mac" ? "z.B. AA:BB:CC:DD:EE:FF" : mode === "subnet" ? "z.B. 192.168.1.10/24" : "z.B. example.com"
          }" value="${mode === "mac" || mode === "subnet" ? "" : escapeHtml(lastHost)}"${hostAutofocus()}>
        </div>
        ${
          mode === "dns"
            ? `<div class="field"><label for="lf-type">Record-Typ</label>
               <select id="lf-type" name="type">
                 ${Object.keys(DNS_TYPE_LABELS)
                   .map((t) => `<option value="${t}">${DNS_TYPE_LABELS[t]}</option>`)
                   .join("")}
               </select></div>`
            : ""
        }
        ${
          mode === "dnsprop"
            ? `<div class="field"><label for="lf-type">Record-Typ</label>
               <select id="lf-type" name="type">
                 ${Object.keys(PROPAGATION_TYPE_LABELS)
                   .map((t) => `<option value="${t}">${PROPAGATION_TYPE_LABELS[t]}</option>`)
                   .join("")}
               </select></div>`
            : ""
        }
        ${
          mode === "port"
            ? `<div class="field"><label for="lf-port">Port</label>
               <input id="lf-port" name="port" type="number" min="1" max="65535" value="443" required></div>`
            : ""
        }
        ${
          mode === "ssl" || mode === "tlsdeep"
            ? `<div class="field"><label for="lf-port">Port <span class="muted">(optional, Standard 443)</span></label>
               <input id="lf-port" name="port" type="number" min="1" max="65535" placeholder="443"></div>`
            : ""
        }
        ${
          mode === "emailsec"
            ? `<div class="field"><label for="lf-selector">DKIM-Selector <span class="muted">(optional, falls bekannt — sonst werden gängige Selectoren automatisch versucht)</span></label>
               <input id="lf-selector" name="selector" type="text" placeholder="z.B. selector1"></div>`
            : ""
        }
        <button type="submit" class="btn btn-primary" id="lf-submit">Prüfen</button>
      </form>
      ${
        recent.length > 0 && mode !== "mac" && mode !== "subnet"
          ? `<div class="recent-chips">${recent
              .map((h) => `<button type="button" class="chip" data-host="${escapeHtml(h)}">${escapeHtml(h)}</button>`)
              .join("")}</div>`
          : ""
      }
      <div role="tabpanel" id="lookup-panel" aria-labelledby="tab-${mode}">
      <section class="tool-result" id="lookup-result-section" hidden><div id="lookup-result"></div></section>
      </div>
    </div>
  `;

  wireTabs();
  wireCustomerContext();
  view.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("lf-host").value = btn.dataset.host;
    });
  });

  document.getElementById("lookup-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const host = String(fd.get("host") || "").trim();
    lastHost = host;
    const resultEl = document.getElementById("lookup-result");
    document.getElementById("lookup-result-section").hidden = false;
    const submitBtn = document.getElementById("lf-submit");
    submitBtn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Prüfe...${
      mode === "full"
        ? " (DNS, Ports, TLS, HTTP, Whois, Blacklists — kann einige Sekunden dauern)"
        : mode === "emailsec"
        ? " (SPF, DKIM, DMARC, MTA-STS, TLS-RPT, BIMI, MX — kann einige Sekunden dauern)"
        : mode === "dnsprop"
        ? " (mehrere Resolver parallel)"
        : mode === "path"
        ? " (Ping + Pfad-Analyse — kann 10-20 Sekunden dauern)"
        : ""
    }</p>`;
    try {
      if (mode === "full") {
        const data = await api("/api/fullcheck", { host });
        renderFullCheckResult(resultEl, data);
      } else if (mode === "emailsec") {
        const data = await api("/api/email-security", { host, selector: fd.get("selector") });
        renderEmailSecurityResult(resultEl, data);
      } else if (mode === "dns") {
        const data = await api("/api/dns", { host, type: fd.get("type") });
        renderDnsResult(resultEl, data);
      } else if (mode === "dnsprop") {
        const data = await api("/api/dns-propagation", { host, type: fd.get("type") });
        renderDnsPropagationResult(resultEl, data);
      } else if (mode === "ptr") {
        const data = await api("/api/reverse-dns", { host });
        renderReverseDnsResult(resultEl, data);
      } else if (mode === "port") {
        const data = await api("/api/port", { host, port: fd.get("port") });
        renderPortResult(resultEl, data);
      } else if (mode === "path") {
        const data = await api("/api/path-diagnosis", { host });
        renderPathDiagnosisResult(resultEl, data);
      } else if (mode === "ssl") {
        const data = await api("/api/ssl", { host, port: fd.get("port") || 443 });
        renderSslResult(resultEl, data);
      } else if (mode === "tlsdeep") {
        const data = await api("/api/tls-deep", { host, port: fd.get("port") || 443 });
        renderTlsDeepResult(resultEl, data);
      } else if (mode === "httpcheck") {
        const data = await api("/api/http-check", { host });
        renderHttpCheckResult(resultEl, data);
      } else if (mode === "whois") {
        const data = await api("/api/whois", { host });
        renderWhoisResult(resultEl, data);
      } else if (mode === "blacklist") {
        const data = await api("/api/blacklist", { host });
        renderBlacklistResult(resultEl, data);
      } else if (mode === "mac") {
        const data = await api("/api/mac-vendor", { mac: host });
        renderMacVendorResult(resultEl, data);
      } else if (mode === "geoip") {
        const data = await api("/api/geoip", { host });
        renderGeoipResult(resultEl, data);
      } else if (mode === "subnet") {
        const data = await api("/api/subnet", { cidr: host });
        renderSubnetResult(resultEl, data);
      }
      decorateResult(resultEl);
      if (mode !== "mac" && mode !== "subnet") addRecentHost(host);
      appendTransferOffer(resultEl, mode, host);
    } catch (err) {
      resultEl.innerHTML = errorHtml(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });
}

function daysClass(days) {
  if (days == null) return "";
  return days <= 14 ? "st-text st-crit" : days <= 30 ? "st-text st-warn" : "st-text st-ok";
}

// Keeps the most recently seen digest per watchlist entry so the export button (wired once via
// delegation, since the content re-renders on every open/recheck) always has real data to hand,
// without needing to re-parse it back out of the rendered HTML.
const lastDigests = {};

function digestHtml(digest, host, entryId) {
  if (digest) lastDigests[entryId] = { host, digest };
  if (!digest) return `<p class="muted">Noch kein Bericht erzeugt.</p>`;
  const exportBtn = `<button type="button" class="btn btn-ghost wl-digest-export" data-id="${entryId}" style="margin-top:0.5rem">Als Text herunterladen</button>`;
  // Gespeicherter Zustand, kein frischer Fehler: nur anzeigen, nicht über die Live-Region ansagen.
  if (digest.error) return `<p class="field-error">${escapeHtml(digest.error)}</p>${exportBtn}`;
  if (digest.issues.length === 0) return `<p class="st-text st-ok">Keine Probleme gefunden.</p>${exportBtn}`;
  return `<ul class="issue-list">${digest.issues.map((i) => `<li class="${severityClass(i.severity)}">${escapeHtml(i.text)}</li>`).join("")}</ul>${exportBtn}`;
}

function buildDigestReportText(host, digest) {
  const lines = [`SSL-Watchlist-Bericht: ${host}`, `Erzeugt am: ${new Date(digest.generatedAt).toLocaleString("de-DE")}`, ""];
  if (digest.error) lines.push(`Fehler: ${digest.error}`);
  else if (digest.issues.length === 0) lines.push("Keine Probleme gefunden.");
  else lines.push("Probleme:", ...digest.issues.map((i) => `  [${i.severity.toUpperCase()}] ${i.text}`));
  return lines.join("\n");
}

function buildGroupDigestReportText(customerLabel, results) {
  const lines = [`Gruppen-Bericht: ${customerLabel}`, `Erzeugt am: ${new Date().toLocaleString("de-DE")}`, ""];
  for (const r of results) {
    lines.push(`--- ${r.host} ---`);
    if (r.digest && r.digest.error) lines.push(`Fehler: ${r.digest.error}`);
    else if (!r.digest || r.digest.issues.length === 0) lines.push("Keine Probleme gefunden.");
    else lines.push(...r.digest.issues.map((i) => `  [${i.severity.toUpperCase()}] ${i.text}`));
    lines.push("");
  }
  return lines.join("\n");
}

const WATCHLIST_TYPE_LABELS = { ssl: "SSL-Ablauf", domain: "Domain-Ablauf" };

// Groups entries by their free-text customer name; entries without one land in a fixed
// "Ohne Kunde" bucket that always sorts last so a growing customer list stays alphabetical above it.
function groupWatchlist(entries) {
  const groups = new Map();
  for (const e of entries) {
    const key = e.customer || "Ohne Kunde";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.entries()].sort((a, b) => {
    if (a[0] === "Ohne Kunde") return 1;
    if (b[0] === "Ohne Kunde") return -1;
    return a[0].localeCompare(b[0], "de");
  });
}

function watchlistRowValue(e) {
  if (e.error) return { cls: "st-text st-crit", text: e.error };
  if (e.type === "domain") {
    if (!e.domainExpiry) return { cls: "muted", text: "—" };
    if (e.domainExpiry.daysRemaining == null) return { cls: "muted", text: e.domainExpiry.raw || "—" };
    return { cls: daysClass(e.domainExpiry.daysRemaining), text: `${e.domainExpiry.daysRemaining} Tage (${new Date(e.domainExpiry.date).toLocaleDateString("de-DE")})` };
  }
  if (!e.ssl) return { cls: "muted", text: "—" };
  return { cls: daysClass(e.ssl.daysRemaining), text: `${e.ssl.daysRemaining} Tage (${new Date(e.ssl.validTo).toLocaleDateString("de-DE")})` };
}

// Einträge inaktiver Kunden (Kundenstamm) standardmäßig ausgeblendet — bewusst flüchtig wie in doku,
// ein Neuladen zeigt wieder nur aktive.
// Übernahme in status (Paket F): verknüpft → Link auf den Monitor, sonst Knopf (Recht „lookup.nach-status“).
// L-9: status meldet den Monitor als pausiert → Link bleibt, lookup prüft solange selbst; in status
// gelöscht → Hinweis mit „Erneut übernehmen“ und „Hinweis ausblenden“ (statusLostHtml).
function checkedByStatus(e) {
  return Boolean(e.statusMonitorId && !e.statusInactiveSince);
}
function statusAction(e) {
  if (e.statusMonitorId) {
    const href = `${window.stack.url("status")}#/monitors?monitor=${encodeURIComponent(e.statusMonitorId)}`;
    if (e.statusInactiveSince) {
      return `<a class="btn btn-ghost wl-digest-btn" href="${href}" target="_blank" rel="noopener" title="Der Monitor ist in ${STATUS_NAME} pausiert — ${LOOKUP_NAME} prüft solange selbst">! In ${STATUS_NAME} pausiert</a>`;
    }
    return `<a class="btn btn-ghost wl-digest-btn" href="${href}" target="_blank" rel="noopener">&#10003; In ${STATUS_NAME} überwacht</a>`;
  }
  if (!window.stackPerms || !window.stackPerms.can("lookup.nach-status")) return "";
  const label = e.statusLost ? `Erneut nach ${STATUS_NAME} übernehmen` : "Dauerhaft überwachen";
  return `<button type="button" class="btn btn-ghost wl-digest-btn wl-to-status" data-id="${e.id}" title="Als Monitor im Monitoring anlegen — mit Warnung per Mail/Teams">${label}</button>`;
}
function statusLostHtml(e) {
  if (!e.statusLost) return "";
  const when = new Date(e.statusLost.at).toLocaleDateString("de-DE");
  return `<div class="callout callout-warn wl-status-lost"><span class="st-text st-warn">! Monitor in ${STATUS_NAME} gelöscht</span> (festgestellt am ${escapeHtml(when)}) — ${LOOKUP_NAME} prüft diesen Eintrag wieder selbst.
    <button type="button" class="btn btn-ghost btn-sm wl-status-dismiss" data-perm="lookup.watchlist" data-id="${e.id}">Hinweis ausblenden</button></div>`;
}

// Watchlist-Befund → Ticket (Paket alarm-ticket): Schalter je Eintrag und Rückverweis auf das
// gemeldete Ticket (Link im selben Tab). Zustand mit Zeichen und Wort, nicht nur Farbe.
function ticketRuleHtml(e) {
  const alerts = e.ticketAlerts || {};
  const refs = Object.values(alerts)
    .filter((a) => a && a.ticket && a.ticket.label)
    .map((a) => {
      const label = `${a.state === "firing" ? "! " : "✓ "}Ticket ${escapeHtml(a.ticket.label)}`;
      return a.ticket.url && /^https?:\/\//.test(a.ticket.url) ? `<a href="${escapeHtml(a.ticket.url)}">${label}</a>` : label;
    });
  // Re-Audit R3 L-R1: Meldung wartet in der Outbox (tickets war nicht erreichbar).
  if (Object.values(alerts).some((a) => a && a.pending)) refs.push(`… Meldung an ${window.stack.appName("tickets")} wartet`);
  return `<label class="switch-line wl-ticket-rule"><input type="checkbox" role="switch" class="wl-ticket-toggle" data-id="${e.id}" ${e.ticketOnFinding ? "checked" : ""}> Ticket bei Befund</label>${refs.length ? ` <span class="muted">${refs.join(" · ")}</span>` : ""}`;
}

let watchlistShowInactive = false;
let watchlistMe = null;
let watchlistFilter = null; // null = noch nicht gesetzt → Vorgabe aus dem Kundenkontext

// Massenübernahme nach status (L-1): immer mit Rückfrage, nie automatisch.
async function transferWatchlistEntries(ids, what, btn, reload) {
  if (!ids.length) return;
  const ok = await window.stackDialog.confirm(
    `${what} nach ${STATUS_NAME} übernehmen? Dort entstehen Monitore mit Alarm über die Benachrichtigungen von ${STATUS_NAME}; ${LOOKUP_NAME} prüft diese Einträge danach nicht mehr selbst. Ein eingeschaltetes „Ticket bei Befund“ geht als „Ticket anlegen“ an den Monitor.`,
    { title: `Nach ${STATUS_NAME} übernehmen`, confirmLabel: "Übernehmen" }
  );
  if (!ok) return;
  if (btn) btn.disabled = true;
  try {
    const data = await fetchJson("/api/watchlist/to-status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
    const text = transferResultText(data);
    if (data.failed) await window.stackDialog.warn(text, { title: `${data.transferred} übernommen, ${data.failed} nicht` });
    else await window.stackDialog.notice(text, { title: `${data.transferred} Einträge übernommen` });
  } catch (err) {
    await window.stackDialog.error(err.message, { title: "Nicht übernommen" });
  } finally {
    if (btn) btn.disabled = false;
  }
  await reload();
}

// Angebot für den Bestand (Migrationspfad L-1): solange Einträge noch von lookup selbst geprüft
// werden, steht über der Liste ein Hinweis mit „Alle übernehmen“. Nichts passiert ohne Klick.
function wireTransferOffer(el, groups, reload) {
  if (!el) return;
  const pending = groups.flatMap(([, entries]) => entries).filter((e) => !e.statusMonitorId);
  if (!pending.length || !canTransfer()) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `
    <div class="callout callout-warn transfer-offer-banner" role="note">
      <p><strong>! ${pending.length} ${pending.length === 1 ? "Eintrag wird" : "Einträge werden"} noch von ${LOOKUP_NAME} selbst geprüft.</strong>
      Dauerhafte Überwachung mit Alarm gehört nach ${STATUS_NAME} — dort gibt es Wartungsfenster, Eskalation und Verfügbarkeit.</p>
      <button type="button" class="btn btn-secondary" id="wl-transfer-all">Alle ${pending.length} nach ${STATUS_NAME} übernehmen</button>
    </div>`;
  const btn = document.getElementById("wl-transfer-all");
  btn.addEventListener("click", () => transferWatchlistEntries(pending.map((e) => e.id), `Alle ${pending.length} angezeigten Einträge`, btn, reload));
}

async function renderWatchlistTab() {
  view.innerHTML = `
    ${lookupHeader()}
    ${tabsHtml()}
    <div class="card">
      ${monitoringHintHtml("Diese Watchlist prüft nur auf Zuruf.")}
      <form id="watchlist-add-form" class="tool-input">
        <div class="field"><label for="wl-host" class="sr-only">Host</label>
          <input id="wl-host" type="text" placeholder="z.B. example.com" required></div>
        <div class="field"><label for="wl-customer" class="sr-only">Kunde</label>
          <input id="wl-customer" type="text" placeholder="Kunde (optional)" list="wl-customer-options" autocomplete="off">
          <datalist id="wl-customer-options"></datalist></div>
        <div class="field"><label for="wl-type" class="sr-only">Typ</label>
          <select id="wl-type">
            ${Object.keys(WATCHLIST_TYPE_LABELS)
              .map((t) => `<option value="${t}">${WATCHLIST_TYPE_LABELS[t]}</option>`)
              .join("")}
          </select></div>
        <button type="submit" class="btn btn-primary" data-perm="lookup.watchlist">Hinzufügen</button>
      </form>
      <div role="tabpanel" id="lookup-panel" aria-labelledby="tab-${mode}">
      <p id="wl-status" class="muted" role="status"></p>
      <div class="toolbar wl-toolbar">
        <label for="wl-filter" class="sr-only">Nach Kunde filtern</label>
        <select id="wl-filter"><option value="">Alle Kunden</option></select>
        <label class="check"><input type="checkbox" id="wl-show-inactive"${watchlistShowInactive ? " checked" : ""}> Inaktive Kunden zeigen</label>
      </div>
      <div id="wl-transfer-offer"></div>
      <section class="tool-result"><div id="wl-table"></div></section>
      </div>
    </div>
  `;
  wireTabs();
  applyStackLinks(view);

  const statusEl = document.getElementById("wl-status");
  const tableEl = document.getElementById("wl-table");

  // Kundenstamm-Combobox (Variante B, GET /api/customers): Freitext bleibt möglich, ein Treffer
  // aus der Liste liefert zusätzlich die central_id fürs Speichern. Die Liste lädt einmal je Seite
  // (loadCentralCustomers oben), der Server cacht ohnehin 60 s.
  function centralIdForCustomerName(name) {
    const hit = customerByName(name);
    return hit ? hit.id : null;
  }
  loadCentralCustomers().then((list) => {
    const datalist = document.getElementById("wl-customer-options");
    if (datalist) datalist.innerHTML = list.map((c) => `<option value="${escapeHtml(c.name)}">`).join("");
    const customerInput = document.getElementById("wl-customer");
    if (customerInput && checkCustomer && !customerInput.value) customerInput.value = checkCustomer.name;
  });

  async function runGroupDigest(customerLabel, entries, resultEl) {
    resultEl.classList.remove("hidden");
    const results = [];
    for (const e of entries) {
      resultEl.innerHTML = `<p class="muted">Prüfe ${results.length + 1} von ${entries.length}: ${escapeHtml(e.host)} …</p>`;
      try {
        const res = await fetch(`/api/watchlist/${e.id}/digest`, { method: "POST" });
        results.push(await res.json());
      } catch (err) {
        results.push({ host: e.host, digest: { issues: [], error: err.message } });
      }
    }
    const totalIssues = results.reduce((sum, r) => sum + (r.digest && r.digest.issues ? r.digest.issues.length : 0), 0);
    resultEl.innerHTML = `
      <p class="${totalIssues > 0 ? "st-text st-warn" : "st-text st-ok"}">${
      totalIssues > 0 ? `${plural(totalIssues, "Problem", "Probleme")} insgesamt` : "Keine Probleme gefunden"
    } — ${plural(results.length, "Domain", "Domains")} geprüft.</p>
      <ul class="result-list">
        ${results
          .map(
            (r) =>
              `<li class="mono">${escapeHtml(r.host)}: ${
                r.digest && r.digest.error ? escapeHtml(r.digest.error) : r.digest && r.digest.issues.length > 0 ? plural(r.digest.issues.length, "Problem", "Probleme") : "OK"
              }</li>`
          )
          .join("")}
      </ul>
      <button type="button" class="btn btn-ghost wl-group-export">Als Text herunterladen</button>
    `;
    resultEl.querySelector(".wl-group-export").addEventListener("click", () => {
      downloadTextFile(`gruppen-bericht-${customerLabel}.txt`, buildGroupDigestReportText(customerLabel, results));
    });
  }

  async function loadList() {
    if (!watchlistMe) {
      watchlistMe = await fetch("/api/me").then((r) => r.json()).catch(() => ({}));
      if (window.stackPerms) window.stackPerms.init(watchlistMe);
    }
    const res = await fetch(watchlistShowInactive ? "/api/watchlist?inactive=1" : "/api/watchlist");
    const data = await res.json();
    if (data.entries.length === 0) {
      tableEl.innerHTML = `
        <div class="empty-state">
          <h2>Noch keine Domains auf der Watchlist</h2>
          <p>Füg oben eine Domain hinzu, um ihr SSL-Zertifikat oder ihren Domain-Ablauf im Blick zu behalten.</p>
        </div>
      `;
      return;
    }
    // Filter nach Kunde (L-3): Vorgabe ist der Kundenkontext (Feld „Kunde“ bzw. ?customer=).
    const filterEl = document.getElementById("wl-filter");
    const allGroups = groupWatchlist(data.entries);
    if (watchlistFilter === null) watchlistFilter = checkCustomer ? checkCustomer.name : "";
    if (!allGroups.some(([name]) => name === watchlistFilter)) watchlistFilter = "";
    filterEl.innerHTML = `<option value="">Alle Kunden</option>${allGroups
      .map(([name]) => `<option value="${escapeHtml(name)}"${name === watchlistFilter ? " selected" : ""}>${escapeHtml(name)}</option>`)
      .join("")}`;
    const groups = watchlistFilter ? allGroups.filter(([name]) => name === watchlistFilter) : allGroups;
    wireTransferOffer(document.getElementById("wl-transfer-offer"), groups, loadList);
    tableEl.innerHTML = groups
      .map(([customer, entries], gi) => {
        // Deep-Link in den Kundenstamm: nimmt die erste central_id, die irgendein Eintrag der
        // Gruppe schon trägt (Freitext-Einträge ohne Treffer haben keine und bekommen keinen Link).
        const centralId = entries.map((e) => e.customerCentralId).find(Boolean);
        const centralLink = centralId
          ? `<a class="btn btn-ghost" href="${window.stack.url("customers")}#/kunden/${encodeURIComponent(centralId)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>`
          : "";
        return `
      <div class="wl-group">
        <div class="wl-group-header">
          <h3>${escapeHtml(customer)}${entries.some((e) => e.customerInactive) ? ` <span class="badge">inaktiv</span>` : ""}</h3>
          ${centralLink}
          <button type="button" class="btn btn-ghost wl-group-digest-btn" data-perm="lookup.watchlist" data-gi="${gi}">Bericht für Gruppe</button>
          ${canTransfer() && entries.some((e) => !e.statusMonitorId) ? `<button type="button" class="btn btn-ghost wl-group-transfer-btn" data-gi="${gi}">Alle nach ${STATUS_NAME} übernehmen</button>` : ""}
        </div>
        <div class="wl-group-digest-result hidden" id="wl-group-digest-${gi}"></div>
        ${entries
          .map((e) => {
            const value = checkedByStatus(e) ? { cls: "muted", text: `Prüfung und Alarm in ${STATUS_NAME}` } : watchlistRowValue(e);
            return `
          <div class="result-row wl-row">
            <span>${escapeHtml(e.host)} <span class="muted mono">(${escapeHtml(WATCHLIST_TYPE_LABELS[e.type] || WATCHLIST_TYPE_LABELS.ssl)})</span></span>
            <span class="${value.cls}">${escapeHtml(value.text)}</span>
            <button type="button" class="btn-icon wl-recheck" data-perm="lookup.watchlist" data-id="${e.id}" title="Erneut prüfen" aria-label="Erneut prüfen"${checkedByStatus(e) ? " hidden" : ""}>${stackIcon("refresh")}</button>
            <button type="button" class="btn-icon wl-remove" data-perm="lookup.watchlist" data-id="${e.id}" title="Entfernen" aria-label="Eintrag entfernen">${stackIcon("close")}</button>
          </div>
          <div class="wl-digest-row">
            <button type="button" class="btn btn-ghost wl-digest-btn wl-report-btn" data-perm="lookup.watchlist" data-id="${e.id}">
              Bericht${e.digest ? ` (${new Date(e.digest.generatedAt).toLocaleDateString("de-DE")})` : " erzeugen"}
            </button>
            ${statusAction(e)}
            ${e.statusMonitorId ? "" : ticketRuleHtml(e)}
            ${statusLostHtml(e)}
            <div class="wl-digest-content hidden" id="wl-digest-${e.id}">
              ${digestHtml(e.digest, e.host, e.id)}
            </div>
          </div>`;
          })
          .join("")}
      </div>`;
      })
      .join("");

    tableEl.querySelectorAll(".wl-group-digest-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gi = Number(btn.dataset.gi);
        const [customerLabel, entries] = groups[gi];
        btn.disabled = true;
        runGroupDigest(customerLabel, entries, document.getElementById(`wl-group-digest-${gi}`)).finally(() => (btn.disabled = false));
      });
    });
    tableEl.querySelectorAll(".wl-group-transfer-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [customerLabel, entries] = groups[Number(btn.dataset.gi)];
        const ids = entries.filter((e) => !e.statusMonitorId).map((e) => e.id);
        await transferWatchlistEntries(ids, `Alle ${ids.length} Einträge von „${customerLabel}“`, btn, loadList);
      });
    });
    tableEl.querySelectorAll(".wl-to-status").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const res = await fetch(`/api/watchlist/${btn.dataset.id}/to-status`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          btn.disabled = false;
          await window.stackDialog.error(data.error || "Übernahme fehlgeschlagen", { title: "Nicht übernommen" });
          return;
        }
        await window.stackDialog.notice(
          data.existing
            ? `In ${STATUS_NAME} gibt es für diesen Host schon den Monitor „${data.monitor.name}“ — der Eintrag ist jetzt damit verknüpft.`
            : `In ${STATUS_NAME} wurde der Monitor „${data.monitor.name}“ angelegt. Warnungen kommen ab jetzt über die Benachrichtigungen von ${STATUS_NAME}.`,
          { title: "Dauerhaft überwacht" }
        );
        await loadList();
      });
    });
    tableEl.querySelectorAll(".wl-status-dismiss").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const res = await fetch(`/api/watchlist/${btn.dataset.id}/status-lost/dismiss`, { method: "POST" }).catch(() => null);
        if (!res || !res.ok) {
          btn.disabled = false;
          window.stackDialog.error("Hinweis konnte nicht ausgeblendet werden");
          return;
        }
        await loadList();
      });
    });
    tableEl.querySelectorAll(".wl-ticket-toggle").forEach((box) => {
      box.addEventListener("change", async () => {
        const enabled = box.checked;
        box.disabled = true;
        const res = await fetch(`/api/watchlist/${box.dataset.id}/ticket-rule`, {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }),
        }).catch(() => null);
        const body = res ? await res.json().catch(() => ({})) : {};
        box.disabled = false;
        if (!res || !res.ok) {
          box.checked = !enabled;
          window.stackDialog.error(body.error || "Speichern fehlgeschlagen");
          return;
        }
        if (enabled && !body.intake) {
          await window.stackDialog.warn("Gespeichert. Die Ticket-Anbindung ist aber noch nicht eingerichtet (Dienst-Schlüssel fehlt) — bis dahin entsteht kein Ticket.");
        }
        await loadList();
      });
    });
    tableEl.querySelectorAll(".wl-recheck").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const res = await fetch(`/api/watchlist/${btn.dataset.id}/recheck`, { method: "POST" }).catch(() => null);
        if (!res || !res.ok) {
          const data = res ? await res.json().catch(() => ({})) : {};
          btn.disabled = false;
          window.stackDialog.error(data.error || "Prüfung fehlgeschlagen");
          return;
        }
        await loadList();
      });
    });
    tableEl.querySelectorAll(".wl-remove").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const entry = data.entries.find((x) => String(x.id) === btn.dataset.id);
        const ok = await window.stackDialog.confirm(`„${entry ? entry.host : "Eintrag"}“ von der Watchlist entfernen? Ein daraus angelegter Monitor in ${STATUS_NAME} bleibt bestehen.`, {
          title: "Watchlist-Eintrag entfernen",
          confirmLabel: "Entfernen",
        });
        if (!ok) return;
        const res = await fetch(`/api/watchlist/${btn.dataset.id}`, { method: "DELETE" }).catch(() => null);
        if (!res || !res.ok) {
          const body = res ? await res.json().catch(() => ({})) : {};
          window.stackDialog.error(body.error || "Entfernen fehlgeschlagen");
          return;
        }
        await loadList();
      });
    });
    // Nur die Bericht-Knöpfe: `wl-digest-btn` ist auch die Stilklasse von „Dauerhaft überwachen"
    // und dem Link „In status überwacht" — über sie gebunden, startete ein Klick dort zusätzlich den
    // teuren Gesamt-Check (bzw. warf beim Link einen TypeError, weil `data-id` fehlt).
    tableEl.querySelectorAll(".wl-report-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const contentEl = document.getElementById(`wl-digest-${btn.dataset.id}`);
        if (!contentEl) return;
        if (!contentEl.classList.contains("hidden")) {
          contentEl.classList.add("hidden");
          return;
        }
        btn.disabled = true;
        contentEl.innerHTML = `<p class="muted">Erzeuge Bericht …</p>`;
        contentEl.classList.remove("hidden");
        const res = await fetch(`/api/watchlist/${btn.dataset.id}/digest`, { method: "POST" });
        const entry = await res.json();
        contentEl.innerHTML = digestHtml(entry.digest, entry.host, entry.id);
        const exportBtn = contentEl.querySelector(".wl-digest-export");
        if (exportBtn) {
          exportBtn.addEventListener("click", () => {
            downloadTextFile(`ssl-watchlist-${entry.host}.txt`, buildDigestReportText(entry.host, entry.digest));
          });
        }
        btn.disabled = false;
        await loadList();
      });
    });
    tableEl.querySelectorAll(".wl-digest-export").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = lastDigests[btn.dataset.id];
        if (!rec) return;
        downloadTextFile(`ssl-watchlist-${rec.host}.txt`, buildDigestReportText(rec.host, rec.digest));
      });
    });
  }

  document.getElementById("watchlist-add-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const hostInput = document.getElementById("wl-host");
    const customerInput = document.getElementById("wl-customer");
    const typeInput = document.getElementById("wl-type");
    const host = hostInput.value.trim();
    const customerName = customerInput.value.trim();
    statusEl.textContent = "Prüfe …";
    try {
      await fetchJson("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host, customer: customerName, customerCentralId: centralIdForCustomerName(customerName), type: typeInput.value }),
      });
      hostInput.value = "";
      customerInput.value = "";
      statusEl.textContent = "";
      await loadList();
    } catch (err) {
      statusEl.textContent = "Fehler: " + err.message;
    }
  });

  document.getElementById("wl-filter").addEventListener("change", (ev) => {
    watchlistFilter = ev.target.value;
    loadList();
  });
  document.getElementById("wl-show-inactive").addEventListener("change", (ev) => {
    watchlistShowInactive = ev.target.checked;
    loadList();
  });

  await loadList();
}

// --- Batch-Modus ---
const BATCH_MAX_DOMAINS = 100;

function batchCellClass(status) {
  return status === "ok" ? "st-text st-ok" : status === "warn" ? "st-text st-warn" : status === "fail" ? "st-text st-crit" : "muted";
}

function batchSslCell(r) {
  if (r.error) return { status: null, text: r.error };
  if (!r.ssl) return { status: null, text: "—" };
  if (r.ssl.error) return { status: "fail", text: r.ssl.error };
  return { status: r.ssl.status, text: `${r.ssl.daysRemaining} Tage` };
}
function batchEmailCell(r) {
  if (r.error) return { status: null, text: r.error };
  if (!r.email) return { status: null, text: "—" };
  if (r.email.error) return { status: "fail", text: r.email.error };
  const parts = [];
  if (r.email.spf) parts.push("SPF");
  if (r.email.dmarc) parts.push("DMARC");
  return { status: r.email.status, text: parts.length ? parts.join("+") : "fehlt" };
}
function batchHttpCell(r) {
  if (r.error) return { status: null, text: r.error };
  if (!r.http) return { status: null, text: "—" };
  if (r.http.error) return { status: "fail", text: r.http.error };
  return { status: r.http.status, text: r.http.grade };
}
function batchBlacklistCell(r) {
  if (r.error) return { status: null, text: r.error };
  if (!r.blacklist) return { status: null, text: "—" };
  if (r.blacklist.error) return { status: "fail", text: r.blacklist.error };
  return { status: r.blacklist.status, text: r.blacklist.listed ? "gelistet" : "sauber" };
}

function batchTransferItems(results, checks) {
  const items = [];
  for (const r of results) {
    if (!r || r.error || !r.host) continue;
    if (checks.ssl) items.push({ host: r.host, type: "ssl" });
    if (checks.email) items.push({ host: r.host, type: "emailsec" });
    if (checks.blacklist) items.push({ host: r.host, type: "blacklist" });
  }
  return items;
}

function renderBatchTable(el, results, checks) {
  const cols = [
    checks.ssl ? { label: "SSL", fn: batchSslCell } : null,
    checks.email ? { label: "E-Mail", fn: batchEmailCell } : null,
    checks.http ? { label: "HTTP", fn: batchHttpCell } : null,
    checks.blacklist ? { label: "Blacklist", fn: batchBlacklistCell } : null,
  ].filter(Boolean);
  el.innerHTML = `
    <div class="table-wrap batch-table-wrap">
    <table class="batch-table data-table">
      <caption class="sr-only">Ergebnisse der Stapelprüfung</caption>
      <thead><tr><th scope="col">Domain</th>${cols.map((c) => `<th scope="col">${c.label}</th>`).join("")}</tr></thead>
      <tbody>
        ${results
          .map(
            (r) => `<tr>
          <td class="mono">${escapeHtml(r.host)}</td>
          ${cols
            .map((c) => {
              const cell = c.fn(r);
              return `<td class="${batchCellClass(cell.status)}">${escapeHtml(cell.text)}</td>`;
            })
            .join("")}
        </tr>`
          )
          .join("")}
      </tbody>
    </table>
    </div>
  `;
}

function buildBatchCsv(results, checks) {
  const cols = [
    checks.ssl ? { label: "SSL", fn: batchSslCell } : null,
    checks.email ? { label: "E-Mail", fn: batchEmailCell } : null,
    checks.http ? { label: "HTTP", fn: batchHttpCell } : null,
    checks.blacklist ? { label: "Blacklist", fn: batchBlacklistCell } : null,
  ].filter(Boolean);
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [["Domain", ...cols.map((c) => c.label)].map(esc).join(",")];
  for (const r of results) {
    lines.push([r.host, ...cols.map((c) => c.fn(r).text)].map(esc).join(","));
  }
  return lines.join("\r\n");
}

async function renderBatchTab() {
  view.innerHTML = `
    ${lookupHeader()}
    ${tabsHtml()}
    <div class="card">
      ${customerContextHtml()}
      <form id="batch-form" class="tool-input">
        <div class="field">
          <label for="batch-domains">Domains <span class="muted">(eine pro Zeile oder durch Komma getrennt, max. ${BATCH_MAX_DOMAINS})</span></label>
          <textarea id="batch-domains" rows="6" placeholder="example.com&#10;example.org&#10;example.net" class="mono"></textarea>
        </div>
        <button type="submit" class="btn btn-primary" id="batch-start-btn">Batch starten</button>
      </form>
      <div role="tabpanel" id="lookup-panel" aria-labelledby="tab-${mode}">
      <details class="fold">
        <summary>Erweitert</summary>
        <div class="fold-body">
          <div class="batch-checks">
            <label class="batch-check-label"><input type="checkbox" id="batch-check-ssl" checked> SSL-Zertifikat</label>
            <label class="batch-check-label"><input type="checkbox" id="batch-check-email" checked> E-Mail (SPF/DMARC)</label>
            <label class="batch-check-label"><input type="checkbox" id="batch-check-http" checked> HTTP-Sicherheit</label>
            <label class="batch-check-label"><input type="checkbox" id="batch-check-blacklist" checked> Blacklist</label>
          </div>
        </div>
      </details>
      <p id="batch-progress" class="muted" role="status"></p>
      <section class="tool-result" id="batch-result" hidden>
        <div class="tool-result-head">
          <div class="tool-result-title"><h2>Ergebnis</h2><span class="tool-result-sub" id="batch-sub"></span></div>
          <div class="tool-result-actions">
            <button type="button" class="btn-icon is-outlined hidden" id="batch-copy-btn" aria-label="Ergebnis als CSV kopieren" title="Als CSV kopieren">${stackIcon("copy")}</button>
            <button type="button" class="btn btn-secondary hidden" id="batch-export-btn">Als CSV herunterladen</button>
            <button type="button" class="btn btn-ghost hidden" id="batch-transfer-btn">Alle nach ${STATUS_NAME} übernehmen</button>
          </div>
        </div>
        <div id="batch-table"></div>
      </section>
      </div>
    </div>
  `;
  wireTabs();

  const progressEl = document.getElementById("batch-progress");
  const tableEl = document.getElementById("batch-table");
  const copyBtn = document.getElementById("batch-copy-btn");
  const exportBtn = document.getElementById("batch-export-btn");
  const transferBtn = document.getElementById("batch-transfer-btn");
  let lastResults = [];
  let lastChecks = {};
  wireCustomerContext();

  document.getElementById("batch-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let domains = document
      .getElementById("batch-domains")
      .value.split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (domains.length === 0) {
      // Durchklick 2026-12-08: leere Liste brach still ab.
      progressEl.innerHTML = `<p class="field-error" role="alert">Bitte mindestens eine Domain eintragen.</p>`;
      document.getElementById("batch-domains").focus();
      return;
    }
    const truncated = domains.length > BATCH_MAX_DOMAINS;
    domains = domains.slice(0, BATCH_MAX_DOMAINS);
    const checks = {
      ssl: document.getElementById("batch-check-ssl").checked,
      email: document.getElementById("batch-check-email").checked,
      http: document.getElementById("batch-check-http").checked,
      blacklist: document.getElementById("batch-check-blacklist").checked,
    };
    const startBtn = document.getElementById("batch-start-btn");
    startBtn.disabled = true;
    exportBtn.classList.add("hidden");
    transferBtn.classList.add("hidden");
    copyBtn.classList.add("hidden");
    document.getElementById("batch-result").hidden = false;
    document.getElementById("batch-sub").textContent = "";
    const results = [];
    tableEl.innerHTML = "";
    for (let i = 0; i < domains.length; i++) {
      progressEl.textContent = `Prüfe ${i + 1} von ${domains.length}: ${domains[i]}${truncated && i === 0 ? ` (auf ${BATCH_MAX_DOMAINS} Domains gekürzt)` : ""}`;
      let result;
      try {
        result = await api("/api/batch-check", { host: domains[i], checks });
      } catch (err) {
        result = { host: domains[i], error: err.message };
      }
      results.push(result);
      renderBatchTable(tableEl, results, checks);
    }
    progressEl.textContent = `Fertig — ${plural(domains.length, "Domain", "Domains")} geprüft.`;
    startBtn.disabled = false;
    lastResults = results;
    lastChecks = checks;
    exportBtn.classList.remove("hidden");
    copyBtn.classList.remove("hidden");
    document.getElementById("batch-sub").textContent = plural(domains.length, "Domain", "Domains");
    if (canTransfer() && batchTransferItems(results, checks).length) transferBtn.classList.remove("hidden");
  });

  // Massenübernahme aus der Stapelprüfung (L-1): je geprüfter Domain die gewählten Arten, die status
  // dauerhaft überwachen kann (SSL → Zertifikat, E-Mail → Mail-Konfiguration, Blacklist).
  transferBtn.addEventListener("click", async () => {
    const items = batchTransferItems(lastResults, lastChecks);
    const hosts = new Set(items.map((i) => i.host)).size;
    const ok = await window.stackDialog.confirm(
      `${plural(items.length, "Überwachung", "Überwachungen")} für ${plural(hosts, "Domain", "Domains")} in ${STATUS_NAME} anlegen${checkCustomer ? ` (Kunde „${checkCustomer.name}“)` : " (ohne Kunde)"}? Vorhandene Monitore werden nur verknüpft.`,
      { title: `Nach ${STATUS_NAME} übernehmen`, confirmLabel: "Übernehmen" }
    );
    if (!ok) return;
    transferBtn.disabled = true;
    const all = { results: [], transferred: 0, failed: 0 };
    try {
      for (let i = 0; i < items.length; i += 50) {
        progressEl.textContent = `Übernehme ${Math.min(i + 50, items.length)} von ${items.length}…`;
        const part = await api("/api/status-monitors/bulk", { items: items.slice(i, i + 50) });
        all.results.push(...part.results);
        all.transferred += part.transferred;
        all.failed += part.failed;
      }
      progressEl.textContent = `${plural(all.transferred, "Überwachung", "Überwachungen")} in ${STATUS_NAME}, ${all.failed} nicht übernommen.`;
      const text = transferResultText(all);
      if (all.failed) await window.stackDialog.warn(text, { title: "Teilweise übernommen" });
      else await window.stackDialog.notice(text, { title: `In ${STATUS_NAME} überwacht` });
    } catch (err) {
      await window.stackDialog.error(err.message, { title: "Nicht übernommen" });
    } finally {
      transferBtn.disabled = false;
    }
  });

  copyBtn.addEventListener("click", () => stackCopy(copyBtn, () => buildBatchCsv(lastResults, lastChecks)));
  exportBtn.addEventListener("click", () => {
    downloadTextFile(`batch-check-${new Date().toISOString().slice(0, 10)}.csv`, buildBatchCsv(lastResults, lastChecks));
  });
}

// --- Verlauf ---
// Re-runs a logged check with one click: switches to its tab, prefills the host (and, for checks
// that have one, the port/selector), then submits the already-wired form exactly as if the user
// had typed it in and pressed "Prüfen".
function repeatHistoryEntry(entry) {
  if (entry.customerCentralId) checkCustomer = { id: entry.customerCentralId, name: entry.customerName || "" };
  mode = entry.type;
  lastHost = entry.host;
  render();
  if (entry.params) {
    const portEl = document.getElementById("lf-port");
    if (portEl && entry.params.port) portEl.value = entry.params.port;
    const selectorEl = document.getElementById("lf-selector");
    if (selectorEl && entry.params.selector) selectorEl.value = entry.params.selector;
  }
  const form = document.getElementById("lookup-form");
  if (form) form.requestSubmit();
}

function renderHistoryCompare(el, data) {
  const total = data.diff.changed.length + data.diff.added.length + data.diff.removed.length;
  el.innerHTML = `
    <h3>Vergleich: ${escapeHtml(data.a.host)}</h3>
    <div class="result-row"><span>A — ${new Date(data.a.timestamp).toLocaleString("de-DE")}</span><span>${escapeHtml(data.a.typeLabel)}: ${escapeHtml(data.a.summary)}</span></div>
    <div class="result-row"><span>B — ${new Date(data.b.timestamp).toLocaleString("de-DE")}</span><span>${escapeHtml(data.b.typeLabel)}: ${escapeHtml(data.b.summary)}</span></div>
    ${total === 0 ? `<p class="st-text st-ok" style="margin-top:var(--space-3)">Keine Unterschiede gefunden.</p>` : ""}
    ${
      data.diff.changed.length > 0
        ? `<h4>Geändert</h4><ul class="issue-list">${data.diff.changed
            .map((c) => `<li class="st-text st-warn"><span class="mono">${escapeHtml(c.path)}</span>: ${escapeHtml(String(c.from))} → ${escapeHtml(String(c.to))}</li>`)
            .join("")}</ul>`
        : ""
    }
    ${
      data.diff.added.length > 0
        ? `<h4>Neu hinzugekommen</h4><ul class="issue-list">${data.diff.added
            .map((a) => `<li class="muted"><span class="mono">${escapeHtml(a.path)}</span>: ${escapeHtml(String(a.value))}</li>`)
            .join("")}</ul>`
        : ""
    }
    ${
      data.diff.removed.length > 0
        ? `<h4>Weggefallen</h4><ul class="issue-list">${data.diff.removed
            .map((r) => `<li class="muted"><span class="mono">${escapeHtml(r.path)}</span>: ${escapeHtml(String(r.value))}</li>`)
            .join("")}</ul>`
        : ""
    }
  `;
}

// Verlauf (L-2): Filter und Seite bleiben beim Wechsel der Reiter erhalten (nur im Speicher).
const HISTORY_PAGE = 50;
const HISTORY_TYPES = { full: "Gesamt-Check", emailsec: "E-Mail-Sicherheit", tlsdeep: "TLS-Tiefenprüfung", httpcheck: "HTTP-Sicherheit", ssl: "SSL-Zertifikat", whois: "Whois", blacklist: "Blacklist" };
let historyFilter = { customer: null, type: "", host: "", user: "", offset: 0 };

async function renderHistoryTab() {
  view.innerHTML = `
    ${lookupHeader()}
    ${tabsHtml()}
    <div class="card">
      <div class="history-toolbar">
        <p class="muted">Sicherheitsrelevante Prüfungen werden automatisch gesammelt und 180 Tage aufbewahrt. Zwei Einträge auswählen, um Änderungen zu vergleichen.</p>
        <button type="button" class="btn btn-primary" id="history-compare-btn" disabled>Vergleichen</button>
      </div>
      <form class="filter-bar toolbar history-filter" id="history-filter">
        <label for="hf-customer" class="sr-only">Kunde</label>
        <select id="hf-customer"><option value="">Alle Kunden</option><option value="none">Ohne Kunde</option></select>
        <label for="hf-type" class="sr-only">Art</label>
        <select id="hf-type"><option value="">Alle Arten</option>${Object.entries(HISTORY_TYPES)
          .map(([k, l]) => `<option value="${k}"${historyFilter.type === k ? " selected" : ""}>${escapeHtml(l)}</option>`)
          .join("")}</select>
        <label for="hf-host" class="sr-only">Host</label>
        <input id="hf-host" type="text" placeholder="Host (genau)" value="${escapeHtml(historyFilter.host)}">
        <label for="hf-user" class="sr-only">Geprüft von</label>
        <input id="hf-user" type="text" placeholder="Geprüft von" value="${escapeHtml(historyFilter.user)}">
        <button type="submit" class="btn btn-ghost">Filtern</button>
      </form>
      <div role="tabpanel" id="lookup-panel" aria-labelledby="tab-${mode}">
      <div id="history-list">${stackText.loadingHtml()}</div>
      <div class="toolbar history-pager" id="history-pager"></div>
      <div id="history-compare-result"></div>
      </div>
    </div>
  `;
  wireTabs();

  const listEl = document.getElementById("history-list");
  const compareBtn = document.getElementById("history-compare-btn");
  const compareResultEl = document.getElementById("history-compare-result");
  let selected = [];

  const pagerEl = document.getElementById("history-pager");
  const customerSel = document.getElementById("hf-customer");
  // Vorgabe des Kundenfilters: der Kundenkontext (Feld „Kunde“ bzw. ?customer=).
  if (historyFilter.customer === null) historyFilter.customer = checkCustomer ? checkCustomer.id : "";
  loadCentralCustomers().then((list) => {
    customerSel.insertAdjacentHTML("beforeend", list.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join(""));
    customerSel.value = historyFilter.customer;
  });
  document.getElementById("history-filter").addEventListener("submit", (ev) => {
    ev.preventDefault();
    historyFilter = {
      customer: customerSel.value,
      type: document.getElementById("hf-type").value,
      host: document.getElementById("hf-host").value.trim(),
      user: document.getElementById("hf-user").value.trim(),
      offset: 0,
    };
    renderHistoryTab();
  });

  let data;
  try {
    const qs = new URLSearchParams({ limit: String(HISTORY_PAGE), offset: String(historyFilter.offset) });
    for (const k of ["customer", "type", "host", "user"]) if (historyFilter[k]) qs.set(k, historyFilter[k]);
    data = await fetchJson(`/api/history?${qs}`);
  } catch (err) {
    listEl.innerHTML = errorHtml(err.message || "Verlauf konnte nicht geladen werden.");
    return;
  }
  const filtered = ["customer", "type", "host", "user"].some((k) => historyFilter[k]);
  if (data.entries.length === 0) {
    listEl.innerHTML = filtered
      ? `<div class="empty-state"><h2>Keine Treffer</h2><p>Für diese Filter gibt es keine Prüfungen im Verlauf.</p><button type="button" class="btn btn-ghost" id="history-filter-reset">Filter zurücksetzen</button></div>`
      : `
      <div class="empty-state">
        <h2>Noch keine Abfragen</h2>
        <p>Gesamt-Check, E-Mail-Sicherheit, TLS-Tiefenprüfung, HTTP-Sicherheit, SSL-Zertifikat, Whois und Blacklist werden hier automatisch gesammelt.</p>
      </div>
    `;
    document.getElementById("history-filter-reset")?.addEventListener("click", () => {
      historyFilter = { customer: "", type: "", host: "", user: "", offset: 0 };
      renderHistoryTab();
    });
    return;
  }
  const from = data.offset + 1;
  const to = data.offset + data.entries.length;
  pagerEl.innerHTML = `
    <span class="muted">${from}–${to} von ${data.total}</span>
    <span class="spacer"></span>
    <button type="button" class="btn btn-ghost" id="history-prev"${data.offset === 0 ? " disabled" : ""}>Zurück</button>
    <button type="button" class="btn btn-ghost" id="history-next"${to >= data.total ? " disabled" : ""}>Weiter</button>`;
  document.getElementById("history-prev").addEventListener("click", () => {
    historyFilter.offset = Math.max(0, data.offset - HISTORY_PAGE);
    renderHistoryTab();
  });
  document.getElementById("history-next").addEventListener("click", () => {
    historyFilter.offset = data.offset + HISTORY_PAGE;
    renderHistoryTab();
  });
  listEl.innerHTML = `
    <div class="history-rows">
      ${data.entries
        .map(
          (e) => `
        <div class="history-row">
          <input type="checkbox" class="history-select" data-id="${e.id}">
          <span class="mono">${new Date(e.timestamp).toLocaleString("de-DE")}</span>
          <span>${escapeHtml(e.typeLabel)}</span>
          <span class="mono">${escapeHtml(e.host)}</span>
          <span class="${emailStatusClass(e.status)}">${escapeHtml(e.summary || "—")}</span>
          <span class="muted">${e.customerName ? escapeHtml(e.customerName) : "ohne Kunde"} · ${escapeHtml(e.user)}</span>
          <button type="button" class="btn-icon history-repeat" data-id="${e.id}" title="Wiederholen" aria-label="Prüfung wiederholen">${stackIcon("refresh")}</button>
        </div>`
        )
        .join("")}
    </div>
  `;

  listEl.querySelectorAll(".history-repeat").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const r = await fetch(`/api/history/${btn.dataset.id}`);
        if (!r.ok) return;
        const entry = await r.json();
        repeatHistoryEntry(entry);
      } catch {
        // Network hiccup on a "repeat" click — nothing to show inline per-row; the user can just click again.
      }
    });
  });
  listEl.querySelectorAll(".history-select").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) {
        selected.push(cb.dataset.id);
        if (selected.length > 2) {
          const removedId = selected.shift();
          const removedCb = listEl.querySelector(`.history-select[data-id="${removedId}"]`);
          if (removedCb) removedCb.checked = false;
        }
      } else {
        selected = selected.filter((id) => id !== cb.dataset.id);
      }
      compareBtn.disabled = selected.length !== 2;
    });
  });
  compareBtn.addEventListener("click", async () => {
    compareBtn.disabled = true;
    compareResultEl.innerHTML = `<p class="muted">Vergleiche …</p>`;
    try {
      const cmpData = await fetchJson("/api/history/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idA: selected[0], idB: selected[1] }),
      });
      renderHistoryCompare(compareResultEl, cmpData);
    } catch (err) {
      compareResultEl.innerHTML = errorHtml(err.message);
    }
    compareBtn.disabled = selected.length !== 2;
  });
}

function severityClass(sev) {
  return sev === "critical" ? "st-text st-crit" : sev === "warn" ? "st-text st-warn" : "muted";
}

// Matches the server's RISKY_OPEN_PORTS — only used here to decide chip color, not to gate
// anything: the server already flagged these as issues if open, this just highlights which
// chips those were at a glance without repeating the reasoning.
const RISKY_PORTS = new Set([21, 23, 3306, 3389, 5432]);
function portChipClass(p) {
  if (!p.open) return "port-closed";
  return RISKY_PORTS.has(p.port) ? "port-open-risky" : "port-open-normal";
}

// Plain-text download for handing a result to a customer as evidence (e.g. "your mail server has
// no SPF") — a real file save works fine in the actual deployed app, this restriction only exists
// for Claude's own Artifact preview sandbox, not for a normal web app like this one.
function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// PDF is rendered server-side (pdfkit) from this normalized {title, host, summaryLine, sections}
// shape — one payload format shared by every report type, so the server needs exactly one
// rendering code path instead of one per check.
async function downloadPdfReport(payload) {
  let res;
  try {
    res = await fetch("/api/report-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new Error(friendlyFetchError(err));
  }
  if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bericht-${(payload.host || "bericht").replace(/[^a-z0-9.-]/gi, "_")}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function wirePdfButton(btn, buildPayload) {
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const originalText = btn.textContent;
    btn.textContent = "Erzeuge PDF …";
    try {
      await downloadPdfReport(buildPayload());
      btn.textContent = originalText;
    } catch (err) {
      btn.textContent = "Fehler: " + err.message;
      setTimeout(() => {
        btn.textContent = originalText;
      }, 4000);
    } finally {
      btn.disabled = false;
    }
  });
}

function buildFullCheckReportText(data) {
  const issues = data.issues || [];
  const lines = [
    `Gesamt-Check: ${data.host}`,
    `Erzeugt am: ${new Date().toLocaleString("de-DE")}`,
    "",
    issues.length > 0 ? "Probleme:" : "Keine Probleme gefunden.",
    ...issues.map((i) => `  [${i.severity.toUpperCase()}] ${i.text}`),
    "",
    "DNS:",
    `  A-Records: ${data.dns.a.join(", ") || "—"}`,
    `  MX-Records: ${data.dns.mx.join(", ") || "—"}`,
    `  NS-Records: ${data.dns.ns.join(", ") || "—"}`,
    `  SPF: ${data.dns.spf ? "vorhanden" : "fehlt"}`,
    `  DMARC: ${data.dns.dmarc ? "vorhanden" : "fehlt"}`,
    "",
    "TLS-Zertifikat:",
    data.ssl && !data.ssl.error
      ? `  Aussteller: ${data.ssl.issuer}\n  Gültig bis: ${new Date(data.ssl.validTo).toLocaleDateString("de-DE")} (${data.ssl.daysRemaining} Tage)\n  Vertrauenswürdig: ${data.ssl.authorized ? "Ja" : "Nein"}`
      : `  ${(data.ssl && data.ssl.error) || "Nicht verfügbar"}`,
    "",
    "HTTP-Header:",
    data.http.reachable
      ? `  HSTS: ${data.http.hsts ? "Ja" : "Nein"}\n  Content-Security-Policy: ${data.http.csp ? "Ja" : "Nein"}`
      : "  HTTPS nicht erreichbar.",
    "",
    "Offene Ports:",
    ...data.ports.map((p) => `  ${p.port} (${p.label}): ${p.open ? "offen" : "geschlossen"}`),
    "",
    "Whois:",
    `  Registrar: ${data.whois.registrar || "unbekannt"}`,
    `  Läuft ab: ${data.whois.expiryDate || "unbekannt"}`,
    "",
    "Blacklists:",
    `  ${(data.blacklist.results || []).map((r) => `${r.label}: ${blacklistText(r).toUpperCase()}${r.reason ? " (" + r.reason + ")" : ""}`).join("\n  ")}`,
  ];
  return lines.join("\n");
}

function buildFullCheckPdfPayload(data) {
  const issues = data.issues || [];
  const critical = issues.filter((i) => i.severity === "critical").length;
  const warn = issues.filter((i) => i.severity === "warn").length;
  const anyListed = (data.blacklist.results || []).some((r) => r.listed);
  return {
    title: "Gesamt-Check",
    host: data.host,
    generatedAt: new Date().toISOString(),
    summaryLine: {
      text: issueSummaryText(critical, warn),
      status: critical > 0 ? "fail" : warn > 0 ? "warn" : "ok",
    },
    sections: [
      {
        heading: "DNS",
        rows: [
          { label: "A-Records", value: data.dns.a.join(", ") || "—" },
          { label: "MX-Records", value: data.dns.mx.join(", ") || "—" },
          { label: "NS-Records", value: data.dns.ns.join(", ") || "—" },
          { label: "SPF", value: data.dns.spf ? "vorhanden" : "fehlt" },
          { label: "DMARC", value: data.dns.dmarc ? "vorhanden" : "fehlt" },
        ],
      },
      {
        heading: "TLS-Zertifikat",
        rows:
          data.ssl && !data.ssl.error
            ? [
                { label: "Aussteller", value: data.ssl.issuer },
                { label: "Gültig bis", value: `${new Date(data.ssl.validTo).toLocaleDateString("de-DE")} (${data.ssl.daysRemaining} Tage)` },
                { label: "Vertrauenswürdig", value: data.ssl.authorized ? "Ja" : "Nein" },
              ]
            : [{ label: "Status", value: (data.ssl && data.ssl.error) || "Nicht verfügbar" }],
      },
      {
        heading: "HTTP-Header",
        rows: data.http.reachable
          ? [
              { label: "HSTS", value: data.http.hsts ? "Ja" : "Nein" },
              { label: "Content-Security-Policy", value: data.http.csp ? "Ja" : "Nein" },
            ]
          : [{ label: "Status", value: "HTTPS nicht erreichbar" }],
      },
      { heading: "Offene Ports", rows: data.ports.map((p) => ({ label: `${p.port} (${p.label})`, value: p.open ? "offen" : "geschlossen" })) },
      {
        heading: "Whois",
        rows: [
          { label: "Registrar", value: data.whois.registrar || "unbekannt" },
          { label: "Läuft ab", value: data.whois.expiryDate || "unbekannt" },
        ],
      },
      { heading: "Blacklists", rows: [{ label: "Status", value: anyListed ? "Auf mindestens einer Liste gelistet" : "Sauber" }] },
      { heading: "Probleme", issues: issues.map((i) => `[${i.severity.toUpperCase()}] ${i.text}`) },
    ],
  };
}

function renderFullCheckResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const issues = data.issues || [];
  const critical = issues.filter((i) => i.severity === "critical").length;
  const warn = issues.filter((i) => i.severity === "warn").length;
  const summaryClass = critical > 0 ? "st-text st-crit" : warn > 0 ? "st-text st-warn" : "st-text st-ok";
  const summaryText =
    issueSummaryText(critical, warn);
  const anyListed = (data.blacklist.results || []).some((r) => r.listed);

  el.innerHTML = `
    <div class="result-header-row">
      <h2>Gesamt-Check: ${escapeHtml(data.host)}</h2>
      <div class="result-header-actions">
        <button type="button" class="btn btn-ghost" id="fullcheck-export-btn">Als Text herunterladen</button>
        <button type="button" class="btn btn-secondary" id="fullcheck-pdf-btn">Als PDF herunterladen</button>
      </div>
    </div>
    <p class="summary-line ${summaryClass}">${summaryText}</p>
    ${
      issues.length > 0
        ? `<ul class="issue-list">${issues.map((i) => `<li class="${severityClass(i.severity)}">${escapeHtml(i.text)}</li>`).join("")}</ul>`
        : ""
    }

    <h3>DNS</h3>
    <div class="result-row"><span>A-Records</span><span class="mono">${escapeHtml(data.dns.a.join(", ") || "—")}</span></div>
    <div class="result-row"><span>MX-Records</span><span class="mono">${escapeHtml(data.dns.mx.join(", ") || "—")}</span></div>
    <div class="result-row"><span>NS-Records</span><span class="mono">${escapeHtml(data.dns.ns.join(", ") || "—")}</span></div>
    <div class="result-row"><span>SPF</span><span class="${data.dns.spf ? "st-text st-ok" : "st-text st-warn"}">${
    data.dns.spf ? "vorhanden" : "fehlt"
  }</span></div>
    <div class="result-row"><span>DMARC</span><span class="${data.dns.dmarc ? "st-text st-ok" : "st-text st-warn"}">${
    data.dns.dmarc ? "vorhanden" : "fehlt"
  }</span></div>

    <h3>TLS-Zertifikat</h3>
    ${
      data.ssl && !data.ssl.error
        ? `<div class="result-row"><span>Aussteller</span><span>${escapeHtml(data.ssl.issuer)}</span></div>
           <div class="result-row"><span>Gültig bis</span><span class="${
             data.ssl.daysRemaining <= 14 ? "st-text st-crit" : data.ssl.daysRemaining <= 30 ? "st-text st-warn" : ""
           }">${new Date(data.ssl.validTo).toLocaleDateString("de-DE")} (${data.ssl.daysRemaining} Tage)</span></div>
           <div class="result-row"><span>Vertrauenswürdig</span><span class="${
             data.ssl.authorized ? "st-text st-ok" : "st-text st-crit"
           }">${data.ssl.authorized ? "Ja" : "Nein"}</span></div>`
        : `<p class="muted">${escapeHtml((data.ssl && data.ssl.error) || "Nicht verfügbar")}</p>`
    }

    <h3>HTTP-Header</h3>
    ${
      data.http.reachable
        ? `<div class="result-row"><span>HSTS</span><span class="${data.http.hsts ? "st-text st-ok" : "st-text st-warn"}">${
            data.http.hsts ? "Ja" : "Nein"
          }</span></div>
           <div class="result-row"><span>Content-Security-Policy</span><span class="${
             data.http.csp ? "st-text st-ok" : "st-text st-warn"
           }">${data.http.csp ? "Ja" : "Nein"}</span></div>`
        : `<p class="muted">HTTPS nicht erreichbar.</p>`
    }

    <h3>Offene Ports</h3>
    <div class="port-grid">
      ${data.ports
        .map(
          (p) =>
            `<div class="port-chip ${portChipClass(p)}" title="${p.open ? "offen" : "geschlossen"}">${p.port}<span class="muted"> ${escapeHtml(
              p.label
            )}</span></div>`
        )
        .join("")}
    </div>

    <h3>Whois</h3>
    <div class="result-row"><span>Registrar</span><span>${escapeHtml(data.whois.registrar || "unbekannt")}</span></div>
    <div class="result-row"><span>Läuft ab</span><span>${escapeHtml(data.whois.expiryDate || "unbekannt")}</span></div>

    <h3>Blacklists</h3>
    <div class="result-row"><span>Status</span><span class="${anyListed ? "st-text st-crit" : "st-text st-ok"}">${
    anyListed ? "Auf mindestens einer Liste gelistet" : `Sauber (${(data.blacklist.results || []).length} Listen geprüft)`
  }</span></div>
  `;
  document.getElementById("fullcheck-export-btn").addEventListener("click", () => {
    downloadTextFile(`gesamt-check-${data.host}.txt`, buildFullCheckReportText(data));
  });
  wirePdfButton(document.getElementById("fullcheck-pdf-btn"), () => buildFullCheckPdfPayload(data));
}

function emailStatusClass(s) {
  return s === "ok" ? "st-text st-ok" : s === "warn" ? "st-text st-warn" : s === "fail" ? "st-text st-crit" : "muted";
}
function emailStatusLabel(s) {
  return s === "ok" ? "OK" : s === "warn" ? "Warnung" : s === "fail" ? "Fehler" : "Info";
}

function buildEmailSecurityReportText(data) {
  const section = (title, s) => {
    const lines = [`${title}: ${emailStatusLabel(s.status)}`];
    if (s.recommendation) lines.push(`  ${s.recommendation}`);
    (s.issues || []).forEach((i) => lines.push(`  - ${i}`));
    return lines.join("\n");
  };
  return [
    `E-Mail-Sicherheits-Check: ${data.host}`,
    `Erzeugt am: ${new Date().toLocaleString("de-DE")}`,
    "",
    section("SPF", data.spf),
    "",
    section("DKIM", data.dkim),
    "",
    section("DMARC", data.dmarc),
    "",
    section("MTA-STS", data.mtaSts),
    "",
    section("TLS-RPT", data.tlsRpt),
    "",
    section("BIMI", data.bimi),
    "",
    section("MX / STARTTLS", data.mx),
  ].join("\n");
}

function emailSection(title, s, extraRows) {
  return `
    <h3>${escapeHtml(title)}</h3>
    <div class="result-row"><span>Status</span><span class="${emailStatusClass(s.status)}">${emailStatusLabel(s.status)}</span></div>
    ${extraRows || ""}
    ${s.recommendation ? `<p class="muted">${escapeHtml(s.recommendation)}</p>` : ""}
    ${
      (s.issues || []).length > 0
        ? `<ul class="issue-list">${s.issues.map((i) => `<li class="st-text st-warn">${escapeHtml(i)}</li>`).join("")}</ul>`
        : ""
    }
  `;
}

function buildEmailSecurityPdfPayload(data) {
  const section = (heading, s) => ({
    heading,
    rows: [{ label: "Status", value: emailStatusLabel(s.status) }],
    issues: [s.recommendation, ...(s.issues || [])].filter(Boolean),
  });
  const critical = [data.spf, data.dmarc, data.mtaSts, data.tlsRpt, data.bimi, data.mx].filter((s) => s.status === "fail").length;
  const warn = [data.spf, data.dkim, data.dmarc, data.mtaSts, data.tlsRpt, data.bimi, data.mx].filter((s) => s.status === "warn").length;
  return {
    title: "E-Mail-Sicherheit",
    host: data.host,
    generatedAt: new Date().toISOString(),
    summaryLine: {
      text: issueSummaryText(critical, warn),
      status: critical > 0 ? "fail" : warn > 0 ? "warn" : "ok",
    },
    sections: [
      section("SPF", data.spf),
      section("DKIM", data.dkim),
      section("DMARC", data.dmarc),
      section("MTA-STS", data.mtaSts),
      section("TLS-RPT", data.tlsRpt),
      section("BIMI", data.bimi),
      section("MX / STARTTLS", data.mx),
    ],
  };
}

function renderEmailSecurityResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const critical = [data.spf, data.dmarc, data.mtaSts, data.tlsRpt, data.bimi, data.mx].filter((s) => s.status === "fail").length;
  const warn = [data.spf, data.dkim, data.dmarc, data.mtaSts, data.tlsRpt, data.bimi, data.mx].filter((s) => s.status === "warn").length;
  const summaryClass = critical > 0 ? "st-text st-crit" : warn > 0 ? "st-text st-warn" : "st-text st-ok";
  const summaryText = issueSummaryText(critical, warn);

  el.innerHTML = `
    <div class="result-header-row">
      <h2>E-Mail-Sicherheit: ${escapeHtml(data.host)}</h2>
      <div class="result-header-actions">
        <button type="button" class="btn btn-ghost" id="emailsec-export-btn">Als Text herunterladen</button>
        <button type="button" class="btn btn-secondary" id="emailsec-pdf-btn">Als PDF herunterladen</button>
      </div>
    </div>
    <p class="summary-line ${summaryClass}">${summaryText}</p>

    ${emailSection(
      "SPF",
      data.spf,
      data.spf.found
        ? `<div class="result-row"><span>Eintrag</span><span class="mono">${escapeHtml(data.spf.record)}</span></div>
           <div class="result-row"><span>DNS-Lookups</span><span class="mono">${data.spf.lookupCount} / 10</span></div>`
        : ""
    )}

    ${emailSection(
      "DKIM",
      data.dkim,
      data.dkim.found
        ? `<ul class="result-list">${data.dkim.records
            .map((r) => `<li class="mono">Selector „${escapeHtml(r.selector)}“ — ${r.hasPublicKey ? "Schlüssel vorhanden" : "Schlüssel leer/widerrufen"}</li>`)
            .join("")}</ul>`
        : `<p class="muted">Geprüfte Selectoren: ${escapeHtml(data.dkim.selectorsChecked.join(", "))}</p>`
    )}

    ${emailSection(
      "DMARC",
      data.dmarc,
      data.dmarc.found
        ? `<div class="result-row"><span>Policy</span><span class="mono">p=${escapeHtml(data.dmarc.parsed.p || "—")}</span></div>
           <div class="result-row"><span>Anteil (pct)</span><span class="mono">${data.dmarc.parsed.pct}%</span></div>
           <div class="result-row"><span>Berichte (rua)</span><span class="mono">${escapeHtml(data.dmarc.parsed.rua || "—")}</span></div>`
        : ""
    )}

    ${emailSection(
      "MTA-STS",
      data.mtaSts,
      data.mtaSts.found && data.mtaSts.policy
        ? `<div class="result-row"><span>Modus</span><span class="mono">${escapeHtml(data.mtaSts.policy.mode || "—")}</span></div>
           <div class="result-row"><span>MX in Policy</span><span class="mono">${escapeHtml((data.mtaSts.policy.mx || []).join(", ") || "—")}</span></div>`
        : ""
    )}

    ${emailSection("TLS-RPT", data.tlsRpt)}

    ${emailSection("BIMI", data.bimi)}

    ${emailSection(
      "MX / STARTTLS",
      data.mx,
      `<div class="result-row"><span>MX-Records</span><span class="mono">${escapeHtml(data.mx.records.join(", ") || "—")}</span></div>
       ${
         data.mx.starttls
           ? `<div class="result-row"><span>STARTTLS (${escapeHtml(data.mx.starttls.mxHost || "")})</span><span class="mono">${
               data.mx.starttls.supported === true ? "unterstützt" : data.mx.starttls.supported === false ? "nicht unterstützt" : "nicht prüfbar"
             }${data.mx.starttls.error ? " — " + escapeHtml(data.mx.starttls.error) : ""}</span></div>`
           : ""
       }`
    )}
  `;
  document.getElementById("emailsec-export-btn").addEventListener("click", () => {
    downloadTextFile(`email-sicherheit-${data.host}.txt`, buildEmailSecurityReportText(data));
  });
  wirePdfButton(document.getElementById("emailsec-pdf-btn"), () => buildEmailSecurityPdfPayload(data));
}

function renderMacVendorResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.mac)}</h2>
    ${
      data.vendor
        ? `<div class="result-row"><span>Hersteller</span><span class="st-text st-ok">${escapeHtml(data.vendor)}</span></div>`
        : `<p class="muted">Kein Hersteller gefunden (unbekannter oder privater/randomisierter OUI-Präfix).</p>`
    }
  `;
}

function renderGeoipResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}${data.ip && data.ip !== data.host ? ` (${escapeHtml(data.ip)})` : ""}</h2>
    ${
      !data.found
        ? `<p class="muted">Keine GeoIP-Daten gefunden (private/lokale Adresse oder unbekannt).</p>`
        : `<div class="result-row"><span>Land</span><span class="mono">${escapeHtml(data.country || "—")}</span></div>
           <div class="result-row"><span>Region</span><span class="mono">${escapeHtml(data.region || "—")}</span></div>
           <div class="result-row"><span>Stadt</span><span class="mono">${escapeHtml(data.city || "—")}</span></div>
           <div class="result-row"><span>Zeitzone</span><span class="mono">${escapeHtml(data.timezone || "—")}</span></div>`
    }
  `;
}

function renderSubnetResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.input)}</h2>
    <div class="result-row"><span>Netzwerk-Adresse</span><span class="mono">${escapeHtml(data.networkAddress)}</span></div>
    <div class="result-row"><span>Broadcast-Adresse</span><span class="mono">${escapeHtml(data.broadcastAddress || "—")}</span></div>
    <div class="result-row"><span>Subnetzmaske</span><span class="mono">${escapeHtml(data.subnetMask)}</span></div>
    <div class="result-row"><span>Wildcard-Maske</span><span class="mono">${escapeHtml(data.wildcardMask)}</span></div>
    <div class="result-row"><span>Nutzbare Hosts</span><span class="mono">${data.usableHosts}</span></div>
    <div class="result-row"><span>Erster nutzbarer Host</span><span class="mono">${escapeHtml(data.usableFirst)}</span></div>
    <div class="result-row"><span>Letzter nutzbarer Host</span><span class="mono">${escapeHtml(data.usableLast)}</span></div>
  `;
}

function renderDnsResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.type)}-Records für ${escapeHtml(data.host)}</h2>
    ${
      data.records.length === 0
        ? `<p class="muted">Keine Einträge gefunden.</p>`
        : `<ul class="result-list">${data.records.map((r) => `<li class="mono">${escapeHtml(r)}</li>`).join("")}</ul>`
    }
  `;
}

function propagationRow(entry) {
  if (entry.error) {
    return `<div class="result-row"><span>${escapeHtml(entry.label)}</span><span class="st-text st-crit">${escapeHtml(entry.error)}</span></div>`;
  }
  const valueClass = entry.matchesConsensus === false ? "st-text st-warn" : "";
  const value = (entry.records.join(", ") || "—") + (entry.ttl != null ? ` (TTL ${entry.ttl}s)` : "");
  return `<div class="result-row"><span>${escapeHtml(entry.label)}</span><span class="mono ${valueClass}">${escapeHtml(value)}</span></div>`;
}

function renderDnsPropagationResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const all = [...data.resolvers, ...data.authoritative];
  const anyDivergence = all.some((e) => e.matchesConsensus === false);
  const summaryClass = anyDivergence ? "st-text st-warn" : "st-text st-ok";
  const summaryText = anyDivergence
    ? "Abweichungen zwischen den Resolvern — die Änderung ist noch nicht überall verteilt."
    : "Alle geprüften Resolver liefern denselben Stand.";

  el.innerHTML = `
    <h2>${escapeHtml(data.type)}-Propagation für ${escapeHtml(data.host)}</h2>
    <p class="summary-line ${summaryClass}">${summaryText}</p>

    <h3>Öffentliche Resolver</h3>
    ${data.resolvers.map(propagationRow).join("")}

    <h3>Autoritative Nameserver</h3>
    ${
      data.authoritative.length === 0
        ? `<p class="muted">Keine eigenen Nameserver gefunden (evtl. eine Subdomain ohne eigene Zone — die übergeordnete Domain prüfen).</p>`
        : data.authoritative.map(propagationRow).join("")
    }
  `;
}

function renderReverseDnsResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}${data.ip && data.ip !== data.host ? ` (${escapeHtml(data.ip)})` : ""}</h2>
    ${
      data.hostnames.length === 0
        ? `<p class="muted">Kein PTR-Eintrag gefunden.</p>`
        : `<ul class="result-list">${data.hostnames.map((h) => `<li class="mono">${escapeHtml(h)}</li>`).join("")}</ul>`
    }
  `;
}

function renderPortResult(el, data) {
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}:${data.port}</h2>
    <p class="${data.open ? "st-text st-ok" : "st-text st-crit"}">${
    data.open ? `Offen (${data.latencyMs} ms)` : `Geschlossen / nicht erreichbar${data.error ? " — " + escapeHtml(data.error) : ""}`
  }</p>
  `;
}

function renderPathDiagnosisResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const p = data.ping;
  el.innerHTML = `
    <h2>Pfad-Diagnose: ${escapeHtml(data.host)}${data.ip && data.ip !== data.host ? ` (${escapeHtml(data.ip)})` : ""}</h2>

    <h3>Ping (${p.sent} Pakete)</h3>
    <div class="result-row"><span>Verlust</span><span class="${p.lossPercent === 0 ? "st-text st-ok" : p.lossPercent < 50 ? "st-text st-warn" : "st-text st-crit"}">${p.lossPercent}%</span></div>
    ${
      p.rtt
        ? `<div class="result-row"><span>Latenz (min/avg/max)</span><span class="mono">${p.rtt.min} / ${p.rtt.avg} / ${p.rtt.max} ms</span></div>`
        : `<p class="muted">Keine Antworten erhalten.</p>`
    }

    <h3>Pfad (Traceroute)</h3>
    ${
      data.mtrError
        ? `<p class="muted">${escapeHtml(data.mtrError)}</p>`
        : `<div class="table-wrap batch-table-wrap"><table class="batch-table data-table">
      <caption class="sr-only">Pfad-Diagnose (Traceroute)</caption>
      <thead><tr><th scope="col">Hop</th><th scope="col">Host</th><th scope="col">Verlust</th><th scope="col">Latenz (avg)</th><th scope="col">Ort</th></tr></thead>
      <tbody>
        ${data.hops
          .map(
            (h) => `<tr>
          <td class="mono">${h.hop}</td>
          <td class="mono">${escapeHtml(h.host || "—")}</td>
          <td class="${h.lossPercent === 0 ? "st-text st-ok" : h.lossPercent === 100 ? "muted" : "st-text st-warn"}">${h.lossPercent}%</td>
          <td class="mono">${h.avgMs != null && h.lossPercent < 100 ? h.avgMs + " ms" : "—"}</td>
          <td class="muted">${h.geo ? escapeHtml([h.geo.city, h.geo.country].filter(Boolean).join(", ")) : "—"}</td>
        </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }
  `;
}

function renderSslResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const expiring = data.daysRemaining <= 14;
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}:${data.port}</h2>
    <div class="result-row"><span>Aussteller</span><span>${escapeHtml(data.issuer)}</span></div>
    <div class="result-row"><span>Subjekt</span><span>${escapeHtml(data.subject)}</span></div>
    <div class="result-row"><span>Gültig ab</span><span>${new Date(data.validFrom).toLocaleDateString("de-DE")}</span></div>
    <div class="result-row"><span>Gültig bis</span><span class="${expiring ? "st-text st-crit" : ""}">${new Date(
    data.validTo
  ).toLocaleDateString("de-DE")} (${data.daysRemaining} Tage)</span></div>
    <div class="result-row"><span>Vertrauenswürdig</span><span class="${data.authorized ? "st-text st-ok" : "st-text st-crit"}">${
    data.authorized ? "Ja" : "Nein" + (data.authorizationError ? " — " + escapeHtml(data.authorizationError) : "")
  }</span></div>
  `;
}

function gradeClass(grade) {
  return grade === "A" || grade === "B" ? "st-text st-ok" : grade === "C" ? "st-text st-warn" : "st-text st-crit";
}

function buildTlsDeepPdfPayload(data) {
  return {
    title: "TLS-Tiefenprüfung",
    host: `${data.host}:${data.port}`,
    generatedAt: new Date().toISOString(),
    summaryLine: { text: `Bewertung: ${data.grade}`, status: data.grade === "A" || data.grade === "B" ? "ok" : data.grade === "C" ? "warn" : "fail" },
    sections: [
      {
        heading: `Zertifikatskette (${data.chain.length})`,
        rows: data.chain.flatMap((c, i) => [
          { label: i === 0 ? "Endzertifikat" : c.selfSigned ? "Root" : "Zwischenzertifikat", value: c.subject },
          { label: "Aussteller", value: c.issuer },
          { label: "Gültig", value: `${new Date(c.validFrom).toLocaleDateString("de-DE")} – ${new Date(c.validTo).toLocaleDateString("de-DE")}` },
        ]),
      },
      {
        heading: "Unterstützte Protokolle",
        rows: data.protocols.map((p) => ({ label: p.version, value: p.supported ? `unterstützt${p.cipher ? " (" + p.cipher + ")" : ""}` : "nicht unterstützt" })),
      },
      { heading: "OCSP-Stapling", rows: [{ label: "Status", value: data.ocspStapled ? "Aktiv" : "Nicht aktiv" }] },
      { heading: "Probleme", issues: data.issues },
    ],
  };
}

function renderTlsDeepResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <div class="result-header-row">
      <h2>TLS-Tiefenprüfung: ${escapeHtml(data.host)}:${data.port}</h2>
      <button type="button" class="btn btn-secondary" id="tlsdeep-pdf-btn">Als PDF herunterladen</button>
    </div>
    <p class="summary-line ${gradeClass(data.grade)}">Bewertung: ${escapeHtml(data.grade)}</p>
    ${
      data.issues.length > 0
        ? `<ul class="issue-list">${data.issues.map((i) => `<li class="st-text st-warn">${escapeHtml(i)}</li>`).join("")}</ul>`
        : `<p class="st-text st-ok">Keine Probleme gefunden.</p>`
    }

    <h3>Zertifikatskette (${data.chain.length})</h3>
    ${data.chain
      .map(
        (c, i) => `
      <div class="result-row"><span>${i === 0 ? "Endzertifikat" : c.selfSigned ? "Root" : "Zwischenzertifikat"}</span><span>${escapeHtml(c.subject)}</span></div>
      <div class="result-row"><span>Aussteller</span><span>${escapeHtml(c.issuer)}</span></div>
      <div class="result-row"><span>Gültig</span><span class="mono">${new Date(c.validFrom).toLocaleDateString("de-DE")} – ${new Date(
          c.validTo
        ).toLocaleDateString("de-DE")}</span></div>
      ${
        i === 0 && c.san
          ? `<div class="result-row"><span>SAN</span><span class="mono">${escapeHtml(c.san)}</span></div>`
          : ""
      }
    `
      )
      .join("")}

    <h3>Unterstützte Protokolle</h3>
    ${data.protocols
      .map(
        (p) =>
          `<div class="result-row"><span>${escapeHtml(p.version)}</span><span class="${
            p.supported ? ((p.version === "TLSv1" || p.version === "TLSv1.1") ? "st-text st-crit" : "st-text st-ok") : "muted"
          }">${p.supported ? `unterstützt${p.cipher ? " (" + escapeHtml(p.cipher) + ")" : ""}` : "nicht unterstützt"}</span></div>`
      )
      .join("")}

    <h3>OCSP-Stapling</h3>
    <div class="result-row"><span>Status</span><span class="${data.ocspStapled ? "st-text st-ok" : "muted"}">${data.ocspStapled ? "Aktiv" : "Nicht aktiv"}</span></div>
  `;
  wirePdfButton(document.getElementById("tlsdeep-pdf-btn"), () => buildTlsDeepPdfPayload(data));
}

function buildHttpCheckPdfPayload(data) {
  const f = data.final;
  return {
    title: "HTTP-Sicherheit",
    host: data.host,
    generatedAt: new Date().toISOString(),
    summaryLine: { text: `Bewertung: ${data.grade}`, status: data.grade === "A" || data.grade === "B" ? "ok" : data.grade === "C" ? "warn" : "fail" },
    sections: [
      { heading: "Weiterleitungskette", rows: data.chain.map((hop) => ({ label: hop.url, value: hop.error || `→ ${hop.statusCode}` })) },
      {
        heading: `Security-Header (Endpunkt: ${f.host})`,
        rows: [
          { label: "HTTP → HTTPS Weiterleitung", value: data.redirectsToHttps ? "Ja" : "Nein" },
          { label: "Strict-Transport-Security (HSTS)", value: f.hsts ? "Ja" : "Nein" },
          { label: "Content-Security-Policy", value: f.csp ? "Ja" : "Nein" },
          { label: "X-Content-Type-Options", value: f.xContentTypeOptions ? "Ja" : "Nein" },
          { label: "X-Frame-Options", value: f.xFrameOptions ? "Ja" : "Nein" },
          { label: "Referrer-Policy", value: f.referrerPolicy ? "Ja" : "Nein" },
          { label: "Permissions-Policy", value: f.permissionsPolicy ? "Ja" : "Nein" },
          ...(f.server ? [{ label: "Server-Header", value: f.server }] : []),
        ],
      },
      {
        heading: `Cookies (${data.cookies.length})`,
        rows: data.cookies.map((c) => ({ label: c.name, value: `Secure: ${c.secure ? "Ja" : "Nein"} · HttpOnly: ${c.httpOnly ? "Ja" : "Nein"} · SameSite: ${c.sameSite || "—"}` })),
      },
      { heading: "Probleme", issues: data.issues },
    ],
  };
}

function renderHttpCheckResult(el, data) {
  if (!data.final) {
    const lastHop = data.chain[data.chain.length - 1];
    el.innerHTML = errorHtml((lastHop && lastHop.error) || "Keine Antwort erhalten.");
    return;
  }
  const f = data.final;
  const row = (label, ok, extra) =>
    `<div class="result-row"><span>${label}</span><span class="${ok ? "st-text st-ok" : "st-text st-crit"}">${
      ok ? "Ja" : "Nein"
    }${extra ? " " + extra : ""}</span></div>`;
  el.innerHTML = `
    <div class="result-header-row">
      <h2>HTTP-Sicherheit: ${escapeHtml(data.host)}</h2>
      <button type="button" class="btn btn-secondary" id="httpcheck-pdf-btn">Als PDF herunterladen</button>
    </div>
    <p class="summary-line ${gradeClass(data.grade)}">Bewertung: ${escapeHtml(data.grade)}</p>
    ${
      data.issues.length > 0
        ? `<ul class="issue-list">${data.issues.map((i) => `<li class="st-text st-warn">${escapeHtml(i)}</li>`).join("")}</ul>`
        : `<p class="st-text st-ok">Keine Probleme gefunden.</p>`
    }

    <h3>Weiterleitungskette</h3>
    <ul class="result-list">
      ${data.chain
        .map((hop) => `<li class="mono">${escapeHtml(hop.url)} ${hop.error ? "— " + escapeHtml(hop.error) : "→ " + hop.statusCode}</li>`)
        .join("")}
    </ul>

    <h3>Security-Header (Endpunkt: ${escapeHtml(f.host)})</h3>
    ${row("HTTP → HTTPS Weiterleitung", data.redirectsToHttps)}
    ${row("Strict-Transport-Security (HSTS)", f.hsts)}
    ${row("Content-Security-Policy", f.csp)}
    ${row("X-Content-Type-Options", f.xContentTypeOptions)}
    ${row("X-Frame-Options", f.xFrameOptions)}
    ${row("Referrer-Policy", f.referrerPolicy)}
    ${row("Permissions-Policy", f.permissionsPolicy)}
    ${f.server ? `<div class="result-row"><span>Server-Header</span><span class="mono">${escapeHtml(f.server)}</span></div>` : ""}

    <h3>Cookies (${data.cookies.length})</h3>
    ${
      data.cookies.length === 0
        ? `<p class="muted">Keine Cookies gesetzt.</p>`
        : data.cookies
            .map(
              (c) => `<div class="result-row"><span>${escapeHtml(c.name)}</span><span class="mono">Secure: ${c.secure ? "Ja" : "Nein"} · HttpOnly: ${
                c.httpOnly ? "Ja" : "Nein"
              } · SameSite: ${escapeHtml(c.sameSite || "—")}</span></div>`
            )
            .join("")
    }
  `;
  wirePdfButton(document.getElementById("httpcheck-pdf-btn"), () => buildHttpCheckPdfPayload(data));
}

function renderWhoisResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  el.innerHTML = `
    <h2>Whois für ${escapeHtml(data.host)}</h2>
    <pre class="whois-output">${escapeHtml(data.raw || "Keine Daten erhalten.")}</pre>
  `;
}

// Zustand einer Blacklist-Zeile (lib/blacklist.js im Server). Ältere Verlaufseinträge kennen nur
// `listed`. „Nicht geprüft“/„Fehler“ bekommen die Warnfarbe UND ein eigenes Wort.
function blacklistText(r) {
  if (r.state === "listed" || (r.state === undefined && r.listed)) return "Gelistet";
  if (r.state === "skipped") return "Nicht geprüft";
  if (r.state === "error") return "Fehler";
  return "Sauber";
}
function blacklistClass(r) {
  if (r.listed) return "st-text st-crit";
  return r.state === "skipped" || r.state === "error" ? "st-text st-warn" : "st-text st-ok";
}

function renderBlacklistResult(el, data) {
  if (data.error) {
    el.innerHTML = errorHtml(data.error);
    return;
  }
  const anyListed = data.results.some((r) => r.listed);
  el.innerHTML = `
    <h2>${escapeHtml(data.host)} (${escapeHtml(data.ip)})</h2>
    ${
      anyListed
        ? `<p class="st-text st-crit">Auf mindestens einer Blacklist gelistet</p>`
        : `<p class="st-text st-ok">Auf keiner geprüften Blacklist gelistet</p>`
    }
    ${
      data.results.some((r) => r.state === "skipped" || r.state === "error")
        ? `<p class="muted">Einige Listen waren nicht abfragbar (z. B. lehnt Spamhaus Abfragen über öffentliche Resolver ab) — sie zählen weder als gelistet noch als sauber.</p>`
        : ""
    }
    ${data.results
      .map(
        (r) =>
          `<div class="result-row"><span>${escapeHtml(r.label || r.list)}</span><span class="${blacklistClass(r)}">${escapeHtml(
            blacklistText(r)
          )}${r.reason ? ` <span class="muted">· ${escapeHtml(r.reason)}</span>` : ""}</span></div>`
      )
      .join("")}
    ${monitoringHintHtml("Diese Prüfung ist eine Momentaufnahme.")}
  `;
  applyStackLinks(el);
}

// Deep-Link aus einem Ticket (Paket alarm-ticket): #watchlist öffnet gleich die Watchlist; aus der
// Kundenakte (L-3) auch #history.
{
  let fromHash = "";
  try {
    fromHash = decodeURIComponent(location.hash.slice(1).split("?")[0]);
  } catch (_) { /* kaputte Prozentkodierung: Startansicht */ }
  if (Object.prototype.hasOwnProperty.call(TAB_LABELS, fromHash)) mode = fromHash;
}
// Rechte vor dem ersten Zeichnen laden: die Übernahme-Knöpfe fragen stackPerms.
fetch("/api/me")
  .then((r) => r.json())
  .catch(() => ({}))
  .then((me) => {
    watchlistMe = me;
    if (window.stackPerms) window.stackPerms.init(me);
  })
  .finally(() => {
    render();
    // ?host=+&run=1 startet nach dem ersten Zeichnen einmal den Standard-Check (mode ist zu
    // diesem Zeitpunkt immer "full", außer #watchlist/#history stehen schon in der Adresse — dort
    // gibt es kein lookup-form, der Aufruf bleibt dann ein no-op statt einen Fehler zu werfen).
    // Ohne run=1 wurde das Feld oben schon vorbelegt, hier passiert dann nichts mehr.
    if (hostAutoRun) document.getElementById("lookup-form")?.requestSubmit();
    // Adresse danach bereinigen (wie ?neu=1 in shared/app-shell.js) — sonst startete ein Neuladen
    // denselben Check erneut bzw. bliebe ein &run=1 stehen, das ein geteilter Link nicht haben soll.
    if (hostParam) stripHostUrlParams();
  });
