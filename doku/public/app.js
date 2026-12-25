// Kern der Oberfläche: Rechte, Laden, API, Dialog, Router, Menüs. Seit Vereinfachung Welle 3 (M7)
// nur noch der erste von zehn klassischen Skripten (Reihenfolge in index.html): app-customers.js,
// app-racks.js, app-itdoku.js, app-itdoku-tabs.js, app-records.js, app-import.js, app-audit.js
// (startet die App), app-devices.js, rmm.js. Alle teilen den globalen Gültigkeitsbereich.

// Safest failure mode for a permission check: if /api/me fails, stay non-admin and assume the
// most restrictive doku-readonly/doku-no-secrets state rather than the most permissive one.
let meState = { user: "", isAdmin: false, canWrite: false, canViewSecrets: false, permissions: new Set() };
// Nur fürs Ein-/Ausblenden — der Server prüft jede Aktion selbst (Kap. 124).
function can(name) { return meState.permissions.has(name); }
async function loadMe() {
  try {
    const data = await api("/api/me");
    meState = { user: data.user || "", isAdmin: !!data.isAdmin, canWrite: !!data.canWrite, canViewSecrets: !!data.canViewSecrets,
      permissions: new Set(Array.isArray(data.permissions) ? data.permissions : []) };
  } catch {
    // stays maximally restricted — see comment above
  }
}

const view = document.getElementById("view");
// Stern am Kopf eines Schranks oder Raums (Favorit in der Seitenleiste, shared/work-shell.js verdrahtet [data-fav]).
function placeStarHtml(kind, id) {
  return `<button type="button" class="fav-star no-print" data-fav="${kind}:${Number(id)}" aria-pressed="false" title="Zu Favoriten" aria-label="Zu Favoriten">${dpIcon("star", 18)}</button>`;
}
// „Mehr dazu“ in einer langen Einleitung (page-head.js foldIntro): klappt den Rest auf und wieder zu.
view.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-intro-more]");
  if (!btn) return;
  const rest = btn.parentElement.querySelector(".intro-rest");
  const open = rest.hidden;
  rest.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.textContent = open ? "Weniger" : "Mehr dazu";
  // Aufgeklappt steht der Knopf hinter dem Text, damit man ihn dort findet, wo das Lesen endet.
  if (open) btn.before(rest); else btn.after(rest);
});
const brandEl = document.querySelector(".app-header .brand");
// Das Ladewort des Gerüsts in index.html kommt aus der gemeinsamen Konstante (TX-14), nicht aus dem Markup.
document.querySelectorAll("[data-loading-label]").forEach((el) => { el.textContent = stackText.LOADING; });

// Shared loading placeholder for a top-level view — replaces the old bare loading text, which on
// a slow connection just reads as an empty page for several seconds with no indication anything is
// happening. `label` is the sr-only status text; the shimmer bars themselves are decorative.
function loadingHtml(label) {
  return `
    <div class="loading-state" role="status" aria-busy="true">
      <span class="sr-only">${escapeHtml(label || stackText.LOADING)}</span>
      <div class="skeleton-line w-35"></div>
      <div class="skeleton-block"></div>
      <div class="skeleton-line w-55"></div>
    </div>`;
}

// Lighter-weight accessible loading text for small embedded areas (an attachments list inside an
// already-rendered page, a dialog's body) where a full skeleton block would be disproportionate to
// the space — still properly announced, just not a structural placeholder.
function loadingTextHtml(label) {
  return `<p class="muted" role="status" aria-busy="true">${escapeHtml(label || stackText.LOADING)}</p>`;
}

// Every route below is dispatched through this so a failed fetch (offline, 500, timeout — anything
// api() throws on) lands on a real error state with a retry action instead of leaving the view
// stuck on its loading skeleton forever with a silent unhandled rejection in the console.
// 403/404 einer Route: Seitenkopf (pageHeadHtml mit H1) wie jede Ansicht, darunter der Weg zurück
// (Live-Check Welle 1, B14: vorher nur die Karte ohne Titel). title und intro sind fertiges, maskiertes Markup.
// Weg zum Recht (DK-12, TX-13): im Text steht nie ein Rechteschlüssel. Administratoren bekommen den Link auf Benutzer in den
// Einstellungen, alle anderen den Hinweis, wen sie fragen. Der Schlüssel selbst bleibt als data-permission am Element.
function askAdminHtml() {
  const url = window.stack && window.stack.url ? `${window.stack.url("settings")}/#/benutzer` : "";
  return meState && meState.isAdmin && url
    ? `Rechte vergibst du unter <a href="${escapeHtml(url)}">Einstellungen › Benutzer</a>.`
    : "Frag einen Administrator danach.";
}
function routeNoticeHtml(status, title, intro, next, action, permission = "") {
  return `
    ${pageHeadHtml({ crumbs: [["Dokumentation", "#/"], status === 403 ? "Kein Zugriff" : "Nicht gefunden"], titleHtml: title, introHtml: intro })}
    <div class="empty-state" id="route-error-state" data-status="${status}"${permission ? ` data-permission="${permission}"` : ""}>
      <h2>Wie geht es weiter?</h2>
      <p>${next}</p>
      ${action}
    </div>`;
}
// Name der Ansicht für „Kein Zugriff auf …“, aus der Adresse (Live-Check H6: der Titel „Kein Zugriff“ allein sagte nicht, worauf).
const ROUTE_AREA_NAMES = {
  "": "das RMM-Lagebild", kunden: "die Kunden mit Agent", geraete: "die RMM-Geräteliste", patching: "Patching", programme: "Software", software: "den Softwarekatalog",
  aktivitaeten: "die Aktivitäten", alarme: "die Alarme", konfiguration: "die RMM-Einstellungen", updates: "die Windows-Update-Einstellungen",
  agenten: "die Agent-Freigaben", checks: "die Prüfungen", skripte: "die Skriptbibliothek", benachrichtigungen: "die Benachrichtigungen",
  vorfaelle: "die Vorfälle", wartung: "die Wartungsfenster", gruppen: "die Gerätegruppen", monatsberichte: "die Monatsberichte", richtlinien: "die Richtlinien", jobs: "die Jobs",
  automatik: "die Automatik-Regeln",
};
function routeAreaName(hash) {
  const parts = String(hash || "").replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean);
  if (parts[0] === "rmm") return ROUTE_AREA_NAMES[parts[1] || ""] || "diese RMM-Ansicht";
  if (parts[0] === "kunden" && /^\d+$/.test(parts[1] || "")) {
    const tab = parts[2] || "";
    if (tab === "rmm") return "die RMM-Seite dieses Kunden";
    if (tab === "alarme") return "die Alarme des Kunden";
    if (tab === "patching") return "Patching des Kunden";
    if (tab === "software") return "die Software des Kunden";
    if (tab === "aktivitaeten") return "die Aktivitäten des Kunden";
  }
  return "diese Ansicht";
}
function accessOrMissingHtml(err) {
  if (!err || (err.status !== 403 && err.status !== 404)) return "";
  const back = `<a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>`;
  if (err.status === 403) {
    // Nennt die Antwort das fehlende Recht (requirePermission in server.js), steht es mit Klartext da.
    const key = err.data && typeof err.data.permission === "string" ? err.data.permission : "";
    const label = err.data && typeof err.data.permissionLabel === "string" ? err.data.permissionLabel : "";
    // Im Text steht nur der Klartext; der Schlüssel bleibt als data-permission am Leerzustand (maschinenlesbar).
    const right = key ? `Dafür fehlt dir das Recht „${escapeHtml(label && label !== key ? label : key)}“.` : "Für diese Ansicht fehlt dir das Recht.";
    return routeNoticeHtml(403, `Kein Zugriff auf ${escapeHtml(routeAreaName(window.location.hash))}`, right, `${askAdminHtml()} Oder geh zurück zur Kundenliste.`, back, escapeHtml(key));
  }
  // Nur ein Text des Servers wird gezeigt; die allgemeine Antwort für 404 sagt hier weniger als dieser Satz.
  const why = escapeHtml(err.data && err.data.error && err.message ? err.message : "Das gibt es hier nicht (mehr).");
  return routeNoticeHtml(404, "Nicht gefunden", why, "Die Adresse ist veraltet oder der Eintrag wurde entfernt. Über die Kundenliste findest du weiter.", back);
}
// Kein Zugriff auf die App selbst (Authentik-Gruppe fehlt, Sitzung abgelaufen): die Anfragen scheitern
// dann ohne brauchbare Antwort (Weiterleitung zur Anmeldung, 401/403 der Vorschaltung) und ließen die
// Ansicht mit „konnte nicht geladen werden" stehen. Ein Blick auf /api/me unterscheidet das von einer
// echten Störung (Durchklick 2026-09-30, F8).
async function noAppAccessHtml(err) {
  if (err && err.status && err.status !== 401) return "";
  try {
    const r = await fetch("/api/me", { credentials: "same-origin", redirect: "manual" });
    if (r.type !== "opaqueredirect" && r.status !== 401 && r.status !== 403) return "";
  } catch {
    return "";
  }
  return routeNoticeHtml(403, "Kein Zugriff", "Für die Dokumentation fehlt dir der Zugang, oder deine Sitzung ist abgelaufen.",
    "Lade die Seite neu; hilft das nicht, frag einen Administrator.", `<button type="button" class="btn btn-primary" id="reload-page-btn">Seite neu laden</button>`);
}


function dispatchRoute(result) {
  // Scrollposition (shared/scroll-memory.js): Ansicht steht → gehaltene Position sofort setzen,
  // statt auf die Ruhepause zu warten.
  const settled = () => window.stackScroll && window.stackScroll.settled();
  Promise.resolve(result).then(settled, settled);
  if (result && typeof result.catch === "function") {
    result.catch(async (err) => {
      // 403/404 sind keine Verbindungsprobleme: „Kein Zugriff" bzw. „Nicht gefunden" mit Weg zurück
      // (Durchklick 2026-09-30, E3/K1) — gilt für jede Route, auch die RMM-Ansichten ohne Recht.
      // Erwartete Fälle (unbekannte Kunden-ID) landen nicht als Fehler in der Konsole.
      const notice = accessOrMissingHtml(err) || (await noAppAccessHtml(err));
      if (notice) { view.innerHTML = notice; document.getElementById("reload-page-btn")?.addEventListener("click", () => window.location.reload()); return; }
      console.error("View konnte nicht geladen werden", err);
      view.innerHTML = `
        <div class="empty-state">
          <h2>Diese Ansicht konnte nicht geladen werden</h2>
          <p>Möglicherweise ist die Verbindung unterbrochen.</p>
          <button type="button" class="btn btn-primary" id="retry-view-btn">Erneut versuchen</button>
        </div>`;
      document.getElementById("retry-view-btn").addEventListener("click", route);
    });
  }
  return result;
}

// --- Tabellen barrierefrei nachrüsten (Frontend-Befund 5) ---------------------------------------
//
// doku rendert Tabellen an 18 Stellen in drei Dateien, jede als Vorlagenzeichenkette. Keine hatte
// `scope="col"` oder eine `<caption>`. Statt 18 Vorlagen einzeln anzufassen (und die nächste neue
// wieder zu vergessen) läuft die Ergänzung hier mechanisch über den fertig gerenderten Baum:
// jede Kopfzelle bekommt `scope="col"`, jede Tabelle eine unsichtbare Beschriftung. Der Text
// kommt aus `data-caption`, sonst aus der nächsten Überschrift darüber — so liest ein
// Screenreader „Tabelle: Zugangsdaten" statt „Tabelle mit 6 Spalten".
//
// Ein MutationObserver statt eines Aufrufs je Render: die Ansichten bauen ihr Markup an sehr
// vielen Stellen nach (Nachladen, Filter, Dialoge, assets-ui.js/documents-ui.js), und jede
// vergessene Aufrufstelle wäre eine Tabelle ohne Beschriftung.
function nearestTableLabel(table) {
  let node = table;
  while (node && node !== document.body) {
    let sib = node.previousElementSibling;
    while (sib) {
      if (/^H[1-6]$/.test(sib.tagName)) return sib.textContent.trim();
      const inner = sib.querySelector && sib.querySelector("h1, h2, h3, h4");
      if (inner) return inner.textContent.trim();
      sib = sib.previousElementSibling;
    }
    node = node.parentElement;
  }
  return "";
}

function enhanceTables(root) {
  const scope = root && root.querySelectorAll ? root : document;
  scope.querySelectorAll("table:not([data-a11y])").forEach((table) => {
    table.setAttribute("data-a11y", "1");
    table.querySelectorAll("thead th:not([scope])").forEach((th) => {
      // Eine leere Kopfzelle (Aktionsspalte, Auswahlkästchen) ist keine Spaltenüberschrift —
      // `scope="col"` darauf würde nur „leer" vorlesen lassen.
      if (th.textContent.trim() || th.querySelector("input, button")) th.setAttribute("scope", "col");
    });
    if (!table.querySelector("caption")) {
      const label = table.getAttribute("data-caption") || nearestTableLabel(table);
      if (label) {
        const cap = document.createElement("caption");
        cap.className = "sr-only";
        cap.textContent = label;
        table.prepend(cap);
      }
    }
  });
}

{
  const observer = new MutationObserver((records) => {
    for (const rec of records) {
      for (const node of rec.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === "TABLE" || node.querySelector?.("table")) enhanceTables(node.parentElement || node);
      }
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    enhanceTables(document);
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

// --- Deep-Link `?customer=<zentrale uuid>` (Vertrag Punkt 4, Architektur Z5) ---------------------
//
// Die Ops-Console kennt nur die ZENTRALE Kunden-ID. doku arbeitet intern mit seiner lokalen,
// numerischen id (sie steckt in Fremdschlüsseln, Exporten und alten Lesezeichen — Z5 sagt
// ausdrücklich, dass sie bleibt). Gelesen wird `customer=` an beiden Stellen: in der echten
// Query der Seite (`?customer=…#/…`, die Form, die die Console baut) und in der Query hinter dem
// Hash (`#/…?customer=…`, die Form, die ein handgebautes Lesezeichen haben kann).
// `kunde=<lokale id>` bleibt unverändert gültig.
// Die Auswertung selbst steht in deep-link.js (dieselbe Datei prüft deep-link.test.js ohne DOM).
// Zentrale ID -> lokale id. Klein gehalten und gemerkt: die Auflösung passiert beim allerersten
// Rendern, bevor irgendeine Liste geladen ist.
const centralIdCache = new Map();
async function localIdForCentral(centralId) {
  if (centralIdCache.has(centralId)) return centralIdCache.get(centralId);
  try {
    const { customer } = await api(`/api/customers/by-central/${encodeURIComponent(centralId)}`);
    centralIdCache.set(centralId, customer.id);
    return customer.id;
  } catch {
    centralIdCache.set(centralId, null);
    return null;
  }
}

// Der aktive Kunde der Console als zentrale ID — vom Assistenten mitgeschickt, damit sein Kontext
// auf diesen Kunden begrenzt bleibt (Auftrag Punkt 5).
let activeCentralCustomerId = null;

// Löst `?customer=<uuid>` auf und schreibt den Hash auf die echte Route um. Gibt true zurück,
// wenn umgeleitet wurde (der Aufrufer bricht seinen Durchlauf dann ab — `hashchange` kommt gleich).
async function resolveCustomerDeepLink(hash, query) {
  const plan = window.dokuDeepLink.planDeepLink(hash, window.location.search, query.toString());
  if (plan.kind === "none") return false;
  activeCentralCustomerId = plan.centralId;
  // `?customer=` an einer Route, die den Kunden schon im Pfad trägt: nur den Kontext merken.
  if (plan.kind === "context") {
    if (window.location.search) history.replaceState(null, "", window.location.pathname + window.location.hash);
    return false;
  }
  const raw = plan.centralId;
  const target = plan.toHash;
  const localId = await localIdForCentral(raw);
  if (localId === null) {
    setHeaderPath();
    view.innerHTML = `
      <div class="empty-state">
        <h2>Dieser Kunde ist in der Dokumentation nicht angebunden</h2>
        <p>Der Kundenstamm kennt ihn, die Dokumentation noch nicht. Über „Kunde anbinden“ auf der Kundenliste holst du ihn her.</p>
        <a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>
      </div>`;
    history.replaceState(null, "", window.location.pathname + window.location.hash);
    return true;
  }
  // Übergabe aus der Ticketakte (Paket rmm-im-ticket): from/ticket/device/action aus der Adresse lesen,
  // BEVOR sie gleich bereinigt wird, und zum passenden Werkzeug der Geräteseite führen. Es wird nur
  // geöffnet — ausgeführt wird erst mit dem Klick des Menschen (ticket-handoff.js).
  const handoff = ticketHandoffFromUrl();
  history.replaceState(null, "", window.location.pathname);
  window.location.hash = handoff ? window.dokuTicketHandoff.hashFor(target(localId, plan.deviceId), handoff) : target(localId, plan.deviceId);
  return true;
}

function ticketHandoffFromUrl() {
  if (!window.stackHandoff || !window.dokuTicketHandoff) return null;
  const h = window.dokuTicketHandoff.fromHandoff(window.stackHandoff.read(window.location.search, window.location.hash));
  if (h) window.dokuTicketHandoff.activate(h);
  return h;
}

const TYPE_LABELS = {
  switch: "Switch",
  patchpanel: "Patchfeld",
  firewall: "Firewall",
  router: "Router",
  server: "Server",
  ups: "USV",
  other: "Sonstiges",
};
// Device types that physically have no network ports — hide the port fields for these.
const PORTLESS_TYPES = ["ups"];
// Typical rack-unit height per device type, so picking a type suggests a sensible default
// instead of always starting at 1 HE.
const TYPE_DEFAULT_HEIGHT = {
  switch: 1,
  patchpanel: 1,
  firewall: 1,
  router: 1,
  server: 2,
  ups: 2,
  other: 1,
};
const CABLE_TYPES = ["Cat5e", "Cat6", "Cat6a", "Cat7", "Cat8", "Fiber LC/LC", "Fiber SC/SC", "DAC/Direct Attach"];
const SPEED_OPTIONS = ["100 Mbit/s", "1 Gbit/s", "2.5 Gbit/s", "5 Gbit/s", "10 Gbit/s", "25 Gbit/s", "40 Gbit/s", "100 Gbit/s"];

const EYE_ICON =
  stackIcon("eye", 14);
const COPY_ICON =
  stackIcon("copy", 14);
const CLOSE_ICON =
  stackIcon("close", 14);
const CHECK_ICON =
  stackIcon("check", 14);
// Same key glyph as pass.emha.app's own dashboard tile — reusing it here (instead of a generic
// "external link" icon) makes the visual association to that specific tool obvious at a glance.
const KEY_ICON = stackIcon("key", 14);
const FILE_ICON =
  stackIcon("file", 16);

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  // innerHTML round-tripping only escapes &/</> — quotes stay literal in text nodes, which is
  // fine there but breaks a value="${escapeHtml(x)}" attribute if x contains one. Passwords are
  // free-text and plausibly contain quotes/apostrophes, so escape those too; &quot;/&#39; decode
  // back to the literal characters in a text node just as well, so this is safe everywhere.
  return d.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// --- Password-manager-style masked display for the IT-Dokumentation password fields ---
// Masking is a display convenience only, not an access boundary — the decrypted value is
// already present in the page (same "wie bisher" visibility decision as every other field),
// this just keeps it off the screen by default so it isn't visible over someone's shoulder or
// in a screen-share. Reveal/copy only ever touch .textContent/.value, never .innerHTML, so
// nothing a real password contains (quotes, HTML-looking text, anything) can be interpreted
// as markup.
// hasValue: whether this field is actually set at all — a masked "••••••••" on an empty field
// looked exactly like a real, hidden password, which was genuinely confusing ("wenn kein Passwort
// drin steht soll man das Feld als leer sehen"). Only ever pass false when the caller can actually
// tell (i.e. it has the decrypted-or-placeholder value to check, same visibility rules as
// everywhere else — a "doku-no-secrets" user's row still reads "kein Zugriff", not "leer", since
// they can't tell the difference either way and "leer" would be a real information leak there).
// revealUrl (Paket doku-passwort): Listen und Detailansichten bekommen den Wert nicht mehr mit
// (nur `has_secret`), Auge und Kopieren holen ihn per POST <revealUrl> — je Klick ein
// Verlaufseintrag auf dem Server (aufgedeckt bzw. kopiert).
function sensitiveWrapHtml(fieldName, hasValue, revealUrl) {
  // A "doku-no-secrets" user never receives the real value at all (the backend sends a fixed
  // placeholder instead) — showing a reveal/copy button on top of that would just be pointless UI
  // pretending there's something to unlock, so it renders as a plain locked indicator instead.
  if (!meState.canViewSecrets) {
    return `<span class="sensitive-wrap sensitive-locked" data-field="${escapeHtml(fieldName)}" title="Keine Berechtigung, Passwörter einzusehen">
      ${stackIcon("lock", 14)} kein Zugriff
    </span>`;
  }
  if (hasValue === false) {
    return `<span class="sensitive-wrap sensitive-empty" data-field="${escapeHtml(fieldName)}">—</span>`;
  }
  return `<span class="sensitive-wrap" data-field="${escapeHtml(fieldName)}"${revealUrl ? ` data-reveal-url="${escapeHtml(revealUrl)}"` : ""}>
    <span class="sensitive-value" data-revealed="false">••••••••</span>
    <button type="button" class="btn-icon reveal-btn" title="Anzeigen" aria-label="Passwort anzeigen" aria-pressed="false">${EYE_ICON}</button>
    <button type="button" class="btn-icon copy-btn" title="Kopieren" aria-label="Passwort kopieren">${COPY_ICON}</button>
  </span>`;
}

// Einzelabruf eines Geheimnisses (secret-routes.js). purpose: "reveal" | "copy" | "edit" — steht
// so im Verlauf. Wirft mit der deutschen Meldung des Servers (403 ohne Recht, 409 nicht
// entschlüsselbar, 429 zu viele Abrufe).
async function revealSecret(url, purpose) {
  const { value } = await api(url, { method: "POST", body: JSON.stringify({ purpose }) });
  return value == null ? "" : String(value);
}

// Auge/Kopieren an allen .sensitive-wrap eines Bereichs (shared/copy.js: stackReveal, stackCopy). Mit
// data-reveal-url holt ein Klick den Wert vom Server (Auge: "reveal", Kopieren ohne vorheriges Aufdecken:
// "copy" — beides protokolliert). Ein aufgedeckter Wert wird nach 30 s und beim Verlassen des Tabs wieder
// maskiert und aus dem Speicher genommen: ein erneutes Aufdecken holt ihn neu (und steht neu im Verlauf).
// Ohne URL (Altaufrufer) liefert resolveValue(field, wrapEl) den Wert.
function wireSensitiveDisplays(scopeEl, resolveValue) {
  // „Rotieren empfohlen" (offboarding-ui.js, Paket rmm-p1-offboarding): ein Abruf je Bereich.
  if (typeof decorateRotationFlags === "function") decorateRotationFlags(scopeEl);
  scopeEl.querySelectorAll(".sensitive-wrap").forEach((wrap) => {
    if (wrap.classList.contains("sensitive-locked") || wrap.classList.contains("sensitive-empty")) return; // no reveal/copy buttons to wire up
    if (wrap.dataset.wired === "true") return;
    wrap.dataset.wired = "true";
    const field = wrap.dataset.field;
    const url = wrap.dataset.revealUrl;
    const valueEl = wrap.querySelector(".sensitive-value");
    const revealBtn = wrap.querySelector(".reveal-btn");
    const copyBtn = wrap.querySelector(".copy-btn");
    // Fremde .sensitive-wrap ohne Auge/Kopieren-Knöpfe (rmm-device-ui: [data-reveal]/[data-copy]) verdrahtet ihr eigener Code.
    if (!revealBtn || !copyBtn) return;
    const load = async (purpose) => {
      if (!url) return String((resolveValue && resolveValue(field, wrap)) || "");
      return revealSecret(url, purpose);
    };
    const reveal = stackReveal(revealBtn, valueEl, { load: () => load("reveal"), forget: true, iconSize: 14 });
    copyBtn.addEventListener("click", () => stackCopy(copyBtn, () => (reveal.value !== null ? reveal.value : load("copy")), { announce: "Passwort kopiert", iconSize: 14 }));
  });
}

// Same random-password algorithm as pass.emha.app's own generator (secureRandomInt via
// crypto.getRandomValues, rejection-sampled so every character stays unbiased) — reimplemented
// here rather than imported so the key button can fill the field in place instead of sending the
// admin to a separate tab to generate one and copy it back (that round trip was the actual
// complaint: "jetzt kommt man immer in nem neuen Tab auf pass, das ist nicht sehr hilfreich").
// Runs entirely client-side, nothing generated here is ever sent anywhere until the form is saved.
const PW_GEN_CHARSETS = {
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lower: "abcdefghijklmnopqrstuvwxyz",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.<>/?",
};
function pwGenSecureRandomInt(maxExclusive) {
  const bits = Math.max(1, Math.ceil(Math.log2(maxExclusive)));
  const bytesNeeded = Math.ceil(bits / 8);
  const mask = (1 << bits) - 1;
  let val;
  do {
    const buf = new Uint8Array(bytesNeeded);
    crypto.getRandomValues(buf);
    val = 0;
    for (let i = 0; i < bytesNeeded; i++) val = (val << 8) | buf[i];
    val = val & mask;
  } while (val >= maxExclusive);
  return val;
}
function generatePassword(length = 20) {
  const chars = [...(PW_GEN_CHARSETS.upper + PW_GEN_CHARSETS.lower + PW_GEN_CHARSETS.digits + PW_GEN_CHARSETS.symbols)];
  let value = "";
  for (let i = 0; i < length; i++) value += chars[pwGenSecureRandomInt(chars.length)];
  return value;
}

// Same idea for an *editable* password field: a real <input type="password"> (masked by the
// browser itself, so even a screenshot/recording tool can't grab it) with an eye button that
// flips it to type="text" to check what was typed, and a copy button that never unmasks it.
// Befund 7: ein Wert, den der Server nicht entschlüsseln konnte, kommt mit U+FFFD markiert
// zurück (siehe crypto-fields.js). Er darf NICHT als gewöhnlicher Wert in ein Eingabefeld:
// vorher stand dort der Satz "(nicht entschlüsselbar)", und der nächste Klick auf Speichern
// verschlüsselte genau diesen Satz als neues Passwort — das echte war damit endgültig weg.
//
// Das Feld wird deshalb gesperrt und benannt. Abgeschickt wird der Platzhalter trotzdem, und
// der Server lehnt den ganzen Datensatz mit 409 ab: solange der Schlüssel nicht stimmt, soll
// hier nichts gespeichert werden können — genau das bewahrt den gespeicherten Wert.
const DECRYPT_FAILED_MARK = "\uFFFD";
function isDecryptFailure(v) {
  return typeof v === "string" && v.includes(DECRYPT_FAILED_MARK);
}

// opts.revealUrl + opts.hasValue (Paket doku-passwort): beim Bearbeiten eines bestehenden
// Passworts steht das Feld LEER („unverändert"); Auge/Kopieren laden den Wert erst auf Klick per
// Einzelabruf (Zweck "edit" bzw. "copy", beides im Verlauf). Solange niemand das Feld anfasst,
// schickt das Formular es gar nicht mit (secretBodyValue) — der Server lässt es dann stehen.
function passwordInputHtml(id, name, value, opts = {}) {
  if (opts.revealUrl && opts.hasValue) {
    return `<div class="input-with-actions">
    <input id="${id}" name="${name}" type="password" class="mono" autocomplete="new-password" value=""
           data-reveal-url="${escapeHtml(opts.revealUrl)}" data-pristine="true" data-had-value="true"
           placeholder="•••••••• (unverändert)" aria-describedby="${id}-hint">
    <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Passwort anzeigen" aria-pressed="false">${EYE_ICON}</button>
    <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" title="Kopieren" aria-label="Passwort kopieren">${COPY_ICON}</button>
    <button type="button" class="btn-icon pw-generate-btn" data-target="${id}" title="Neues Passwort erzeugen" aria-label="Neues Passwort erzeugen">${KEY_ICON}</button>
  </div>
  <p id="${id}-hint" class="mt-1 muted">Leer lassen, um das gespeicherte Passwort zu behalten.
    <button type="button" class="btn btn-ghost btn-sm pw-clear-btn" data-target="${id}">Passwort entfernen</button></p>`;
  }
  if (isDecryptFailure(value)) {
    return `<div class="input-with-actions">
      <input id="${id}" name="${name}" type="text" class="mono pw-undecryptable" readonly
             aria-invalid="true" aria-describedby="${id}-undecryptable" value="${escapeHtml(value)}">
    </div>
    <p id="${id}-undecryptable" class="pw-undecryptable-note">
      Nicht entschlüsselbar — der hinterlegte Schlüssel passt nicht zu diesem Wert.
      Dieser Datensatz lässt sich nicht speichern, solange das so ist; das gespeicherte
      Passwort bleibt dadurch unangetastet.
    </p>`;
  }
  return `<div class="input-with-actions">
    <input id="${id}" name="${name}" type="password" class="mono" autocomplete="new-password" value="${escapeHtml(
    value || ""
  )}">
    <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Passwort anzeigen" aria-pressed="false">${EYE_ICON}</button>
    <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" title="Kopieren" aria-label="Passwort kopieren">${COPY_ICON}</button>
    <button type="button" class="btn-icon pw-generate-btn" data-target="${id}" title="Neues Passwort erzeugen" aria-label="Neues Passwort erzeugen">${KEY_ICON}</button>
  </div>`;
}

// Ein Feld im Zustand „unverändert, noch nicht geladen" (siehe passwordInputHtml opts).
function isPristineSecret(input) {
  return !!input && input.dataset.pristine === "true";
}

// Wert eines Passwortfelds für den Anfragerumpf: undefined = nicht mitschicken (unverändert).
// Ein geladener, unveränderter Wert darf mit — der Server erkennt ihn als unverändert.
function secretBodyValue(form, name) {
  const input = form.querySelector(`[name="${name}"]`);
  if (!input) return undefined;
  if (isPristineSecret(input)) return undefined;
  // Ohne Passwortrecht heißt leer weiterhin „nicht ändern".
  if (!meState.canViewSecrets && !input.value) return undefined;
  // Ein Feld, das mit einem gespeicherten Passwort startete, wird durch Leeren NICHT gelöscht
  // (versehentlich markiert und gelöscht, Browser-Autofill …) — nur über „Passwort entfernen"
  // mit Rückfrage (Sicherheits-Review doku-passwort).
  if (input.dataset.hadValue === "true" && !input.value) return input.dataset.clear === "true" ? "" : undefined;
  return input.value;
}

// Lädt ein noch nicht geladenes Passwortfeld (Einzelabruf) und hebt den Zustand „unverändert" auf.
async function loadPristineSecret(input, purpose) {
  const value = await revealSecret(input.dataset.revealUrl, purpose);
  input.value = value;
  input.dataset.pristine = "false";
  input.placeholder = "";
  return value;
}

// Aufdecker je Passwortfeld (stackReveal), damit „Erzeugen" das Feld aufdecken und Neuverdrahten es nicht doppeln kann.
const secretReveals = new WeakMap();

function wirePasswordInputs(scopeEl) {
  // Tippen, Einfügen oder Leeren eines unberührten Felds ist eine Änderung — ab dann geht es mit.
  scopeEl.querySelectorAll("input[data-pristine]").forEach((input) => {
    input.addEventListener("input", () => {
      input.dataset.pristine = "false";
      if (input.value) delete input.dataset.clear;
    });
  });
  // Echtes Löschen eines gespeicherten Passworts nur hier, mit Rückfrage.
  scopeEl.querySelectorAll(".pw-clear-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.target);
      const okClear = await stackDialog.confirm("Das gespeicherte Passwort wird beim Speichern entfernt. Die bisherige Fassung bleibt unter „Frühere Passwörter“ erhalten.", {
        title: "Passwort entfernen?",
        confirmLabel: "Entfernen",
      });
      if (!okClear) return;
      input.value = "";
      input.dataset.pristine = "false";
      input.dataset.clear = "true";
      input.placeholder = "wird beim Speichern entfernt";
    });
  });
  scopeEl.querySelectorAll(".pw-reveal-btn").forEach((btn) => {
    const input = document.getElementById(btn.dataset.target);
    if (!input || secretReveals.has(input)) return;
    // Ein unberührtes gespeichertes Passwort steht noch nicht im Feld: das erste Aufdecken holt es (Zweck "edit",
    // protokolliert). Nach 30 s oder beim Verlassen des Tabs wieder maskiert; der Wert bleibt im Feld (er gehört dem Formular).
    const reveal = stackReveal(btn, input, { iconSize: 14, load: () => (isPristineSecret(input) ? loadPristineSecret(input, "edit") : undefined) });
    secretReveals.set(input, reveal);
  });
  scopeEl.querySelectorAll(".pw-copy-btn").forEach((btn) => {
    const input = document.getElementById(btn.dataset.target);
    // Kopieren ohne Aufdecken: der Wert kommt per Einzelabruf ("copy", protokolliert), das Feld bleibt dabei
    // „unverändert" und zeigt nichts an.
    btn.addEventListener("click", () => stackCopy(btn, () => (isPristineSecret(input) ? revealSecret(input.dataset.revealUrl, "copy") : input.value || ""), { announce: (btn.getAttribute("aria-label") || "Passwort kopieren").replace(/ kopieren$/, " kopiert"), iconSize: 14 }));
  });
  scopeEl.querySelectorAll(".pw-generate-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      input.value = generatePassword();
      if (input.dataset.pristine) {
        input.dataset.pristine = "false";
        input.placeholder = "";
      }
      // Reveal it immediately — a freshly generated value is exactly the one moment seeing it
      // plainly is actually useful, unlike an existing stored password.
      const reveal = secretReveals.get(input);
      if (reveal) reveal.show();
      else input.type = "text";
      input.focus();
    });
  });
}

// „Frühere Passwörter" (Passwort-Historie, Migration 036): aufklappbar (shared/tokens.css `.fold`)
// im Bearbeiten-Dialog. Die Liste zeigt nur Zeitpunkt und Person je Fassung, den Wert holt das
// Auge bzw. Kopieren per Einzelabruf — jeder Abruf steht im Verlauf. Nur mit Passwortrecht.
function secretHistoryHtml(historyUrl) {
  if (!meState.canViewSecrets || !historyUrl) return "";
  return `<details class="fold secret-history" data-url="${escapeHtml(historyUrl)}">
    <summary>Frühere Passwörter</summary>
    <div class="fold-body secret-history-body"></div>
  </details>`;
}

function wireSecretHistory(scopeEl) {
  scopeEl.querySelectorAll("details.secret-history").forEach((details) => {
    details.addEventListener("toggle", async () => {
      if (!details.open || details.dataset.loaded === "true") return;
      details.dataset.loaded = "true";
      const body = details.querySelector(".secret-history-body");
      body.innerHTML = loadingTextHtml("Lädt frühere Passwörter …");
      try {
        const { items, keep } = await api(details.dataset.url);
        body.innerHTML =
          items.length === 0
            ? `<p class="muted">Noch keine früheren Passwörter — eine Fassung entsteht, sobald das Passwort geändert wird.</p>`
            : `<ul class="secret-history-list">
                ${items
                  .map(
                    (h) => `<li>
                      <span class="muted">bis ${escapeHtml(window.stackFormat.dateTime(h.replaced_at))} · geändert von ${escapeHtml(h.replaced_by || "—")}</span>
                      <span class="mono sensitive-cell">${sensitiveWrapHtml(`hist_${h.id}`, true, `/api/secret-history/${h.id}/reveal`)}</span>
                    </li>`
                  )
                  .join("")}
              </ul>
              <p class="muted">Aufbewahrt werden die letzten ${Number(keep) || 10} Fassungen.</p>`;
        wireSensitiveDisplays(body);
      } catch (err) {
        details.dataset.loaded = "false";
        body.innerHTML = `<p class="form-error field-error" role="alert">${escapeHtml(err.message)}</p>`;
      }
    });
  });
}

// Haelt die klebende Kopfleiste darauf, wo man gerade ist — die Brotkrume unter dem Seitentitel
// ist nicht mehr zu sehen, sobald man tief in einen Schrank gescrollt hat.
//
// Ein Segment ist entweder ein reiner Text (eine Ortsangabe) oder ein Paar [Text, Ziel] und dann
// ein Weg zurueck. Vorher war JEDES Segment reiner Text: die Leiste sah aus wie eine Brotkrume,
// war aber keine — "Bopp" und "IT-Dokumentation" liessen sich nicht anklicken, obwohl genau das
// der Sinn einer Brotkrume ist.
//
// Das letzte Segment bleibt bewusst ohne Ziel, wenn es auf die Seite zeigen wuerde, auf der man
// schon steht; es bekommt dann aria-current="page" und wird gedaempft gesetzt. Nur wenn die Seite
// einen eigenen Anfangszustand hat, auf den zurueckzuspringen etwas bewirkt (die IT-Dokumentation
// mit ihren Reitern), traegt auch das letzte Segment ein Ziel.
function setHeaderPath(...segments) {
  const parts = segments.map((seg) => {
    const [label, href] = Array.isArray(seg) ? seg : [seg, null];
    const text = escapeHtml(String(label));
    const body = href
      ? `<a href="${escapeHtml(href)}">${text}</a>`
      : `<span aria-current="page">${text}</span>`;
    return `<span class="sep">/</span>${body}`;
  });
  brandEl.innerHTML =
    '<a href="#" data-link="dashboard" data-brand="wordmark"></a><span class="sep">/</span><a href="#/" data-brand="app">Dokumentation</a>' +
    parts.join("");
  // Der Brand-Block wird hier neu gebaut, nachdem links.js beim DOMContentLoaded einmal ueber das
  // Markup gelaufen ist — ohne diesen Aufruf blieben Wortmarke und Dashboard-Ziel leer.
  if (window.stack && window.stack.apply) window.stack.apply(brandEl);
}

// Platzhalter fuer das Wissensdatenbank-Feld (frueher hart auf know.emha.app verdrahtet). Die
// Basisdomain kommt zur Laufzeit von links.js; ohne dieses Modul bleibt nur ein neutrales Beispiel.
function knowUrlPlaceholder() {
  if (window.stack && window.stack.url) return `${window.stack.url("know")}/#/...`;
  return "https://…/#/...";
}

// Formularfehler (AX-05): Serverfehler und eigene Prüfungen gehen über stackDialog.fieldError(bereich, text[, feld]).
// Die Fehlerzeile jedes Formulars trägt class="form-error field-error"; errorScope(zeile) nennt den Bereich, in dem
// sie steht (Formular, sonst Dialogkarte/Karte), damit fieldError genau diese Zeile ansagt (role="alert").
function errorScope(slot) {
  const el = typeof slot === "string" ? document.getElementById(slot) : slot;
  return (el && (el.closest("form") || el.closest(".dialog-card, .card, section") || el.parentElement)) || document;
}

// fetch für Uploads/Downloads, die nicht über api() laufen: ein Netzfehler wird zum verständlichen Satz.
async function fetchRaw(url, opts) {
  try {
    return await fetch(url, opts);
  } catch (err) {
    throw new Error(friendlyFetchError(err));
  }
}

async function api(path, opts) {
  // Handlung aus einer Ticket-Übergabe: der Kopf X-Via-Ticket lässt doku nach dem Erfolg eine Notiz ins
  // Ticket schreiben (nur für Neustart, Skript, Fernzugriff; ticket-handoff.js headersFor).
  const via = window.dokuTicketHandoff ? window.dokuTicketHandoff.headersFor(opts && opts.method, path) : {};
  // Signierte Befehle (Paket H2): dieser Browser kann signieren — nur dann legt der Server einen
  // signaturpflichtigen Befehl als „wartet auf Signatur“ an (rmm-signing-ui.js, lib/signing.js contextFrom).
  const sign = opts && opts.method && opts.method !== "GET" && window.dokuSign && window.dokuSign.capable() ? { "X-Doku-Sign": "1" } : {};
  const headers = { ...(opts && opts.body ? { "Content-Type": "application/json" } : {}), ...via, ...sign };
  // Netzfehler/Abbruch: ein Satz mit Ursache und Ausweg statt „Failed to fetch“ (TX-03).
  const res = await fetchRaw(path, {
    ...opts,
    headers: Object.keys(headers).length ? headers : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  // status/data bleiben am Error: manche 409 tragen ein Angebot (z. B. „Agent ersetzen?", P0-4).
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  // Wartet auf die Signatur des Technikers: hier signieren (WebAuthn) und dem Aufrufer die Antwort geben,
  // die die Route ohne Signatur geliefert hätte — jede Ansicht bekommt den Signierfluss ohne eigenen Code.
  if (res.status === 202 && data && data.status === "awaiting_signature" && data.signing && window.dokuSign) {
    let wait = 0;
    try { wait = Number(JSON.parse(opts.body).wait) || 0; } catch { wait = 0; }
    return window.dokuSign.complete(data, { wait });
  }
  // „Unsigniert gesendet“ (Richtlinie warnen ohne Schlüssel oder ohne Signierweg): sagen, nicht verschweigen.
  if (data && data.signatureNotice && window.stackDialog) window.stackDialog.warn(data.signatureNotice);
  // Modelle aus dem Schrank-Katalog, die in der Antwort vorkommen (rack-catalog-routes.js): hier anmelden, dann kennt sie jede Ansicht.
  // Eine Liste trägt sie an ihrem ersten Eintrag.
  const rackModels = data && (Array.isArray(data) ? data[0] && data[0].rack_models : data.rack_models);
  if (rackModels && window.dokuRackLibrary) window.dokuRackLibrary.addModels(rackModels);
  return data;
}

// Agent einem Gerät zuordnen (P0-4): hängt dort schon ein aktiver Agent, antwortet der Server mit
// 409 und dem bisherigen Agenten. Dann fragen, ob er ersetzt werden soll — nie still danebenlegen.
// Liefert true, wenn zugeordnet wurde, false bei Abbruch; andere Fehler gehen an den Aufrufer.
async function linkAgentToDevice(agentId, deviceId) {
  const body = { generalDeviceId: Number(deviceId) };
  try {
    await api(`/api/agents/${agentId}/link`, { method: "POST", body: JSON.stringify(body) });
    return true;
  } catch (err) {
    const c = err.status === 409 && err.data && err.data.conflict;
    if (!c) throw err;
    const seen = c.agent.lastSeenAt ? window.stackFormat.dateTime(c.agent.lastSeenAt) : "nie";
    const ok = await stackDialog.confirm(
      `Am Gerät „${c.deviceName}“ hängt schon der aktive Agent „${c.agent.hostname}“ (zuletzt gesehen: ${seen}).\n\n` +
      `Ersetzen nimmt ihn außer Betrieb (Papierkorb, 30 Tage wiederherstellbar), bricht seine offenen Befehle ab und übernimmt die Identität (MachineGuid, SMBIOS-UUID, Seriennummer) vom neuen Agenten.`,
      { title: "Agent ersetzen?", confirmLabel: "Ersetzen" });
    if (!ok) return false;
    await api(`/api/agents/${agentId}/link`, {
      method: "POST", body: JSON.stringify({ ...body, replace: true, replaceAgentId: c.agent.id }),
    });
    return true;
  }
}

// --- Dialog: stackDialog.open (shared/dialog.js) -----------------------------------------------
// Fokusfalle, Escape, Klick daneben (nur wenn er dort begann), Name aus der Überschrift und Fokusrückgabe
// kommen aus der gemeinsamen Fassung (AX-06). Es gibt genau einen Dokumentations-Dialog zugleich: ein neuer
// ersetzt den offenen (Ladezustand → Inhalt, Schritt → Schritt). Rückfragen (stackDialog.confirm) liegen
// als eigene Schicht darüber. dialogOverlay/dialogContent zeigen auf das offene Overlay und seine Karte,
// damit die Aufrufer nach openDialog() im Inhalt suchen können.
let dialogOverlay = null;
let dialogContent = null;
let dialogOpener = null;

// wide: breiter Formulardialog (.dialog-card.is-form aus tokens.css) — Checks und Richtlinien.
function openDialog(html, { wide = false, onClose = null, beforeClose = null } = {}) {
  const opener = dialogOverlay ? dialogOpener : document.activeElement;
  if (dialogOverlay) dialogOverlay.close("replace", { force: true });
  // Einige Dialoge bringen ihre eigene .dialog-card mit (Wiederherstellungs-Skripte): deren Inhalt und
  // Klassen wandern in die Karte von stackDialog.open, damit keine Karte in der Karte liegt.
  let content = html;
  let className = wide ? "is-form" : "";
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const own = tpl.content.children.length === 1 && tpl.content.firstElementChild.classList.contains("dialog-card") ? tpl.content.firstElementChild : null;
  if (own) {
    content = own.innerHTML;
    className = `${className} ${[...own.classList].filter((c) => c !== "dialog-card").join(" ")}`.trim();
  }
  const dlg = stackDialog.open(content, {
    className,
    returnFocusTo: opener,
    beforeClose,
    onClose: () => {
      if (dialogOverlay === dlg) {
        dialogOverlay = null;
        dialogContent = null;
        dialogOpener = null;
      }
      onClose?.(); // egal wie: Knopf, Esc, Klick daneben
    },
  });
  dialogOverlay = dlg;
  dialogContent = dlg.card;
  dialogOpener = opener;
  // Ohne <h2> (nur <h3>) nennt die Überschrift den Dialog trotzdem.
  if (!dlg.card.getAttribute("aria-labelledby")) {
    const heading = dlg.card.querySelector("h3");
    if (heading) {
      if (!heading.id) heading.id = `dialog-title-${Math.random().toString(36).slice(2, 9)}`;
      dlg.card.setAttribute("aria-labelledby", heading.id);
    }
  }
  return dlg;
}

function closeDialog() {
  if (dialogOverlay) dialogOverlay.close();
}

function typeOptions(selected) {
  return Object.entries(TYPE_LABELS)
    .map(([val, label]) => `<option value="${val}" ${val === selected ? "selected" : ""}>${label}</option>`)
    .join("");
}

function selectOptions(options, selected) {
  return (
    `<option value="">—</option>` +
    options.map((o) => `<option value="${escapeHtml(o)}" ${o === selected ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")
  );
}

// Shows/hides the port-related fields in a device/template form based on the chosen type —
// device types like a UPS have no network ports at all.
function togglePortlessFields(typeSelect, portsFieldset) {
  const hide = PORTLESS_TYPES.includes(typeSelect.value);
  portsFieldset.hidden = hide;
}

// --- Router ---
// Read by shared/assistant-widget.js on every message it sends, so the assistant backend can scope
// its context down to "what the user is currently looking at" instead of always sending every
// customer's full topology — reset on every navigation, only set where a customer is actually in
// scope (see route() and renderRackEditor() below).
window.opsAssistantContext = null;

// Die Positivliste des Widgets kennt nur die vier Schreibaktionen von 2026-09. Die lesenden
// Fähigkeiten (Abhängigkeiten, Doku-Lücken) und der Neustart-VORSCHLAG kommen hier dazu —
// erlaubt wird damit nur, dass das Widget die Adresse überhaupt aufrufen darf; ob der Nutzer das
// Recht hat, entscheidet weiterhin die Route selbst (server.js, requirePermission).
window.opsAssistantAllowedActions = [
  { method: "POST", pattern: /^\/api\/connections$/ },
  { method: "DELETE", pattern: /^\/api\/connections\/\d+$/ },
  { method: "PATCH", pattern: /^\/api\/devices\/\d+$/ },
  { method: "POST", pattern: /^\/api\/racks\/\d+\/devices$/ },
  { method: "GET", pattern: /^\/api\/general-devices\/\d+\/relations$/ },
  { method: "GET", pattern: /^\/api\/customers\/\d+\/doku-luecken$/ },
  { method: "POST", pattern: /^\/api\/agents\/\d+\/commands$/ },
];

// --- Scrollposition: zentral in shared/scroll-memory.js (seit 2026-09-29 für alle Apps; vorher
// eine eigene Fassung hier). Zurück stellt her, dieselbe Ansicht hält, sonst oben.

// Zählt die Seitenwechsel: wer Daten lädt und danach zeichnet, prüft damit, ob seine Seite noch offen ist.
let routeTurn = 0;
function route() {
  routeTurn++;
  // Eine offene Portauswahl im Schrank-Editor gehört an die jeweilige Seite — beim Verlassen
  // (auch per Zurück-Link, nicht nur Esc) verfällt sie, statt unsichtbar hängen zu bleiben.
  pendingPortId = null;
  window.opsAssistantContext = null;
  // Offene 3D-Szene des Schranks freigeben (racks-3d-ui.js), bevor irgendeine andere Ansicht gezeichnet wird.
  if (typeof rack3dClose === "function") rack3dClose();
  if (typeof room3dClose === "function") room3dClose();
  // Scan-Token aus der Adresse (Paket P11): go leitet auf …/?scan=<token>#/scan/<token>. Bei der Anmeldung geht
  // der #-Teil verloren, die Query kommt mit zurück — fehlt der Hash, wird daraus wieder #/scan/<token>.
  {
    const q = new URLSearchParams(window.location.search);
    const scanParam = q.get("scan");
    if (scanParam !== null) {
      q.delete("scan");
      const rest = q.toString();
      const hash = /^[A-Za-z0-9_-]{22}$/.test(scanParam) && !window.location.hash.startsWith("#/scan/") ? `#/scan/${scanParam}` : window.location.hash;
      history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + hash);
    }
  }
  const [rawHash, queryString] = window.location.hash.slice(1).split("?");
  const hash = rawHash || "/";
  const query = new URLSearchParams(queryString || "");
  const parts = hash.split("/").filter(Boolean);
  // Deep-Link der Console zuerst: `?customer=<uuid>` wird auf die echte Route umgeschrieben,
  // danach läuft route() über hashchange erneut. dispatchRoute fängt einen Fehler dabei ab.
  if (new URLSearchParams(window.location.search).has("customer") || query.has("customer")) {
    return dispatchRoute(
      resolveCustomerDeepLink(hash, query).then((redirected) => {
        if (!redirected) routeAfterCustomer(hash, parts, query, queryString);
      })
    );
  }
  return routeAfterCustomer(hash, parts, query, queryString);
}

// Kunden-IDs, die schon einmal geladen werden konnten. Unbekannte IDs (veraltetes Lesezeichen, gelöschter Kunde) werden
// EINMAL geprüft, statt dass jede Teilansicht (Kopf, Zähler, Reiter, Inhalt) für sich eine 404 erzeugt (Audit B).
const knownCustomerIds = new Set();

function routeAfterCustomer(hash, parts, query, queryString) {
  // Kundenrahmen (customer-tabs-ui.js) bei JEDER Route zurücksetzen (Fix-Runde 1, C1): sonst
  // bleibt der MutationObserver von withCustomerTabs aktiv und setzt den Kopf/Reiter eines
  // Kunden auf fremde Seiten (Kundenliste, RMM, Dokument-/Asset-Einzelseite, Schrank-Editor …).
  // withCustomerTabs setzt den Rahmen im selben Aufruf gleich wieder, wenn die Route tatsächlich
  // eine Kundenseite ist — kein Flackern, nur ein sauberer Zustand vor jedem Routenwechsel.
  if (window.resetCustomerTabs) window.resetCustomerTabs();
  // Alte Adressen (Task 1, Navigations-Umbau 2026-09-28): nav-map.js kennt jede verschobene
  // Route rein (ohne DOM, getestet in nav-map.test.js). Ein Treffer schreibt den neuen Hash und
  // routet neu; kein Treffer läuft unverändert weiter (auch Adressen, die schon neu sind).
  // Papierkorb und Kundenstamm-Abgleich liegen in customers: hart dorthin (andere App, anderer Host).
  const crossTo = window.dokuNav && window.dokuNav.crossAppTarget(hash + (queryString ? `?${queryString}` : ""));
  if (crossTo && window.stack && window.stack.url) { window.location.replace(`${window.stack.url(crossTo.app)}/#${crossTo.hash}`); return; }
  const legacyTo = window.dokuNav && window.dokuNav.legacyRedirect(hash + (queryString ? `?${queryString}` : ""));
  if (legacyTo) {
    history.replaceState(null, "", "#" + legacyTo);
    return route();
  }
  if (parts[0] === "kunden" && parts.length >= 2 && /^\d+$/.test(parts[1]) && !knownCustomerIds.has(parts[1])) {
    const customerId = parts[1];
    return dispatchRoute(api(`/api/customers/${customerId}`).then(() => {
      knownCustomerIds.add(customerId);
      // Während der Prüfung weitergeklickt: die neuere Route gewinnt.
      if (window.location.hash.slice(1).split("?")[0].split("/").filter(Boolean)[1] === customerId) return routeAfterCustomer(hash, parts, query, queryString);
    }));
  }
  if (parts[0] === "kunden" && parts.length >= 2 && /^\d+$/.test(parts[1])) {
    window.opsAssistantContext = { customerId: Number(parts[1]), customer: activeCentralCustomerId || undefined };
  }
  if (parts.length === 0) return dispatchRoute(renderCustomerList());
  // Ohne RMM-Recht (rmm.view) zuerst die Sperrseite — bevor die Ansicht etwas lädt (Abnahme Welle 2, H6): keine Anfrage
  // (kein 403 in der Konsole), kein Reiter- und kein Navigationsgerüst, überall derselbe Kopf mit „Kein Zugriff".
  // Gilt für alles unter #/rmm und die Kundenreiter, die das Recht verlangen (Alarme, RMM-Einstellungen …).
  const lockTitle = window.dokuNav && !can("rmm.view") ? window.dokuNav.rmmLockTitle(parts) : null;
  if (lockTitle) {
    const lockedCustomer = parts[0] === "kunden" ? parts[1] : null;
    const denied = rmmRenderDenied(lockTitle, lockedCustomer);
    return dispatchRoute(lockedCustomer ? withCustomerTabs(lockedCustomer, parts[2], denied) : denied);
  }
  // Datenpflege ist aufgelöst (Vereinfachung Welle 2, Paket P): Fristen = Arbeitsliste, Asset-Typen · Geräte-Vorlagen ·
  // Fristen-Erinnerungen = Dokumentations-Einstellungen, Änderungsverlauf, Ausscheiden (Einstieg in settings › Benutzer),
  // Datensätze übernehmen (vom Kundenstamm-Abgleich in customers aus). Alte Adressen leitet nav-map.js um.
  // app-starter.js: Kunden-Starter „Neuen Kunden einrichten“ (#/kunde-einrichten, #/kunde-einrichten/<entwurfId>).
  if (parts[0] === "kunde-einrichten") {
    const starter = window.dokuNav.starterRoute(parts);
    if (starter) return dispatchRoute(renderStarter(starter.draftId, query));
  }
  if (parts[0] === "fristen" && parts.length === 1) return dispatchRoute(renderAblaufView(query));
  if (parts[0] === "einstellungen" && parts.length <= 2) {
    const key = parts[1] || DOKU_SETTINGS_ITEMS[0].key;
    const item = DOKU_SETTINGS_ITEMS.find((i) => i.key === key);
    if (item) return dispatchRoute(withDokuSettings(key, item.render()));
  }
  if (parts[0] === "verlauf" && parts.length <= 2) return dispatchRoute(renderAuditLog(parts[1], query));
  // offboarding-ui.js (Paket rmm-p1-offboarding): Techniker scheidet aus.
  if (parts[0] === "ausscheiden" && parts.length === 1) return dispatchRoute(renderOffboarding(query));
  if (parts[0] === "uebernahme" && parts.length === 1) return dispatchRoute(renderTakeoverView());
  // RMM › Dashboard (Ninja-Umbau Welle 2): Überblick · Kunden · Geräte · Patching · Software · Alarme ·
  // Aktivitäten (Kopf und Reiter: withRmmTabs, rmm-fleet-ui.js), dazu die Konfiguration. Der alte Umschalter
  // ?ansicht=kunden|geraete und #/geraete-alle leiten über nav-map.js auf #/rmm/kunden und #/rmm/geraete um.
  if (parts[0] === "rmm" && parts.length === 1) return dispatchRoute(withRmmTabs("lagebild", renderRmmOverview(query)));
  // Kunden: die Tabelle „Nach Kunden" (rmm-dashboard-ui.js); Geräte: die globale Gerätetabelle (device-table-ui.js).
  if (parts[0] === "rmm" && parts[1] === "kunden" && parts.length === 2) return dispatchRoute(withRmmTabs("kunden", renderRmmCustomers(query)));
  if (parts[0] === "rmm" && parts[1] === "geraete" && parts.length === 2) return dispatchRoute(withRmmTabs("geraete", renderGlobalDeviceTable(query)));
  // rmm-worklist-ui.js: Alarme mit Segment Offen · Vorfälle · Erledigt (#/rmm/vorfaelle → ?ansicht=vorfaelle).
  if (parts[0] === "rmm" && parts[1] === "alarme") return dispatchRoute(withRmmTabs("alarme", renderRmmAlarmsPage(query)));
  // Patching · Software (Adresse .../programme, weil #/rmm/software der Softwarekatalog der Konfiguration bleibt) ·
  // Aktivitäten über alle Kunden (rmm-overview-ui.js, Ninja-Umbau Welle 2, Paket D).
  if (parts[0] === "rmm" && parts.length === 2 && parts[1] === "patching") return dispatchRoute(withRmmTabs("patching", renderRmmPatching(query)));
  if (parts[0] === "rmm" && parts.length === 2 && parts[1] === "programme") return dispatchRoute(withRmmTabs("programme", renderRmmProgramme(query)));
  if (parts[0] === "rmm" && parts.length === 2 && parts[1] === "aktivitaeten") return dispatchRoute(withRmmTabs("aktivitaeten", renderRmmActivity(query)));
  // rmm-incident-ui.js (Tiefen-Audit A8, P1-1): ein Vorfall.
  if (parts[0] === "rmm" && parts[1] === "vorfaelle" && parts[2]) return dispatchRoute(withRmmTabs("alarme", renderRmmIncident(parts[2])));
  // rmm-reconcile-ui.js (Inventar-Abgleich, Paket P6): Unverknüpfte Agenten · Verwaiste Geräte · Konflikte.
  if (parts[0] === "rmm" && parts.length === 2 && parts[1] === "abgleich") return dispatchRoute(renderRmmReconcile(query));
  // RMM-Einstellungen (rmm-admin-ui.js, 2026-09-28): alles Einstellbare mit Seitenleiste. Die
  // Bereiche sind die bisherigen Seiten unter ihren alten Adressen — Lesezeichen bleiben gültig.
  // Die Kundenseiten (…/verwaltung/kunde/:id und …/agenten) sind seit Welle 2 der Reiter
  // RMM-Einstellungen beim Kunden; legacyRedirect (nav-map.js) leitet dorthin um.
  if (parts[0] === "rmm" && parts[1] === "konfiguration") return dispatchRoute(withRmmAdmin("start", renderRmmAdmin()));
  if (parts[0] === "rmm" && parts[1] === "checks") return dispatchRoute(withRmmAdmin("checks", renderRmmChecks(), query));
  if (parts[0] === "rmm" && parts[1] === "wartung") return dispatchRoute(withRmmAdmin("wartung", renderRmmMaintenance(query), query));
  if (parts[0] === "rmm" && parts[1] === "agenten") return dispatchRoute(withRmmAdmin(query.get("ansicht") === "lebenszyklus" || query.has("seit") || query.has("tage") ? "lebenszyklus" : "agenten", renderRmmAgentLifecycle(query)));
  if (parts[0] === "rmm" && parts[1] === "gruppen") return dispatchRoute(withRmmAdmin("gruppen", renderRmmGroups(parts[2] || null), query));
  // Monatsberichte (Ausbau-Playbook 2026-09-24, Paket E) — rmm-monthly-report-ui.js.
  if (parts[0] === "rmm" && parts[1] === "monatsberichte") return dispatchRoute(withRmmTabs("berichte", renderRmmMonthlyReports()));
  if (parts[0] === "rmm" && parts[1] === "agent-versionen") return dispatchRoute(withRmmAdmin("agent-versionen", renderAgentVersions()));
  // Signierte Befehle (Paket H2): eigene Schlüssel, Vertrauensliste (rmm-signing-ui.js).
  if (parts[0] === "rmm" && parts[1] === "signierschluessel") return dispatchRoute(withRmmAdmin("signierschluessel", renderSigningKeys()));
  if (parts[0] === "rmm" && parts[1] === "flags") return dispatchRoute(withRmmAdmin("flags", renderFeatureFlags()));
  // rmm-tools-ui.js (Agent-Ausbau 2026-09-23)
  if (parts[0] === "rmm" && parts[1] === "richtlinien") return dispatchRoute(withRmmAdmin("richtlinien", renderRmmPolicies()));
  // rmm-automation-ui.js: Skriptbibliothek, Jobs, Läufe
  // rmm-script-library-ui.js: Vorlagenbibliothek (Ausbau-Playbook 2026-09-24, Paket M) — eigene
  // Route VOR der generischen "skripte"-Route, sonst würde "bibliothek" als Skript-id gelesen.
  if (parts[0] === "rmm" && parts[1] === "skripte" && parts[2] === "bibliothek") return dispatchRoute(withRmmAdmin("skripte", renderScriptLibrary(parts[3] || null, parts[4] || null)));
  if (parts[0] === "rmm" && parts[1] === "skripte") return dispatchRoute(withRmmAdmin("skripte", renderRmmScripts(parts[2] || null), query));
  if (parts[0] === "rmm" && parts[1] === "jobs" && parts[2] === "lauf") return dispatchRoute(withRmmAdmin("jobs", renderRmmJobRun(parts[3])));
  if (parts[0] === "rmm" && parts[1] === "jobs") return dispatchRoute(withRmmAdmin("jobs", renderRmmJobs(parts[2] || null)));
  // rmm-automation-rules-ui.js: Automatik-Regeln „Ereignis → Bedingung → Aktionen" (Paket P5) und Verlauf je Regel.
  if (parts[0] === "rmm" && parts[1] === "automatik") return dispatchRoute(withRmmAdmin("automatik", renderRmmAutomation(parts[2] || null), query));
  if (parts[0] === "rmm" && parts[1] === "updates") return dispatchRoute(withRmmAdmin("updates", renderRmmUpdates(), query));
  // rmm-software-ui.js: Softwarekatalog, Compliance-Bericht (Runde F)
  if (parts[0] === "rmm" && parts[1] === "software") return dispatchRoute(withRmmAdmin("software", renderRmmSoftware(query), query));
  // rmm-notify-ui.js: Alarm-Benachrichtigungen
  if (parts[0] === "rmm" && parts[1] === "benachrichtigungen") return dispatchRoute(withRmmAdmin("benachrichtigungen", renderRmmNotifications(), query));
  // Search now lives inline on the Kunden page itself (a big, always-visible box) rather than a
  // separate page — redirect any old bookmark/link to #/suche there instead of a 404.
  if (parts[0] === "suche") {
    window.location.hash = "/kunden";
    return;
  }
  // Scan-Seite (scan-ui.js, Paket P11): #/scan/<token> ist das Ziel des QR-Codes auf dem Geräte-Etikett.
  if (parts[0] === "scan" && parts.length === 2) return dispatchRoute(renderScanPage(parts[1]));
  if (parts[0] === "kunden" && parts.length === 1) return dispatchRoute(renderCustomerList());
  // /kunden/:id is the Kunden-Dashboard (2026-09-15): the overview you want when you open a
  // customer — wie viele Geräte, welche Standorte, was läuft ab, was hat sich geändert — with the
  // actual working surfaces one click away. IT-Dokumentation went back to its own /it-doku segment
  // (it was briefly the bare route earlier the same day); a link that still carries ?tab= or
  // ?location= is one of those older IT-Doku links, so it lands there rather than on the dashboard.
  if (parts[0] === "kunden" && parts.length === 2) {
    if (query.get("tab") || query.get("location")) {
      window.location.hash = `/kunden/${parts[1]}/it-doku?${queryString}`;
      return;
    }
    return dispatchRoute(withCustomerTabs(parts[1], "ueberblick", renderCustomerDashboard(parts[1])));
  }
  // Kunde › RMM für diesen Kunden (rmm-admin-ui.js, Welle 2): Richtlinie, Installation, Agenten,
  // Windows Update, Notaus, Bedenkzeit, „Nur für diesen Kunden". ?abschnitt= springt erst NACH dem
  // Einsetzen des Kundenkopfs an (sonst verschiebt der Kopf die Seite danach noch, Review M11).
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "rmm")
    return dispatchRoute(withCustomerTabs(parts[1], "rmm", renderCustomerRmmSettings(parts[1])).then((r) => {
      rmmSettingsScrollTo(query.get("abschnitt"));
      return r;
    }));
  // Kunde › Tickets (Task 2, Schritt 5): kein App-übergreifender Aufruf für die offenen Tickets
  // EINES Kunden vorhanden — renderCustomerTickets zeigt einen Link ins Modul statt einer Liste.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "tickets")
    return dispatchRoute(withCustomerTabs(parts[1], "tickets", renderCustomerTickets(parts[1])));
  // Kunde › Alarme: Umschalter Offen/Vorfälle (?ansicht=vorfaelle) in renderCustomerAlertsTab.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "alarme")
    return dispatchRoute(withCustomerTabs(parts[1], "alarme", renderCustomerAlertsTab(parts[1], query)));
  // Kunde › Patching · Software · Aktivitäten (rmm-overview-ui.js): dieselben Listen wie unter RMM, fest auf diesen Kunden.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "patching")
    return dispatchRoute(withCustomerTabs(parts[1], "patching", renderCustomerPatching(parts[1], query)));
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "software")
    return dispatchRoute(withCustomerTabs(parts[1], "software", renderCustomerSoftware(parts[1], query)));
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "aktivitaeten")
    return dispatchRoute(withCustomerTabs(parts[1], "aktivitaeten", renderCustomerActivity(parts[1], query)));
  // Kunde kündigt (offboarding-ui.js, Paket rmm-p1-offboarding).
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "abbau")
    return dispatchRoute(renderDecommission(parts[1]));
  // Kunde › Geräte: dichte Tabelle (device-table-ui.js, Ninja-Umbau 2026-09-30) im Kundenrahmen.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "geraete")
    return dispatchRoute(withCustomerTabs(parts[1], "geraete", renderCustomerDeviceTable(parts[1], query)));
  // Compliance-Bericht (Fix-Runde 1, I1): eigene Route VOR der Geräteseite unten, sonst liest die
  // den Text "bericht" als Geräte-ID und zeigt „nicht gefunden".
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "geraete" && parts[3] === "bericht")
    return dispatchRoute(withCustomerTabs(parts[1], "geraete", renderRmmReport(parts[1])));
  // Schrankgerät ohne Doku-Datensatz (r<id>): eigene Seite mit eigenem Kopf (DK-03), nicht im Kundenrahmen — wie die Geräteseite.
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "geraete" && /^r\d+$/.test(parts[3]))
    return dispatchRoute(renderRackDevicePage(parts[1], parts[3].slice(1)));
  // Geräteseite (device-page-ui.js): eigene Seite in voller Breite, Reiter und Unterpunkt im Pfad
  // (#/kunden/:id/geraete/:dev/:reiter/:unter). Die Geräte-ID steckt im Pfad, damit ein Gerät
  // verlinkbar bleibt — „schau dir mal DC01 an" ist der häufigste Grund, sie zu öffnen. :dev ist
  // eine Zahl oder agent-<id>; alte ?tab=-Links und die Kurzform a<id> leitet nav-map.js vorher um.
  if (parts[0] === "kunden" && /^\d+$/.test(parts[1] || "") && parts[2] === "geraete" && parts.length >= 4 && parts.length <= 6)
    return dispatchRoute(renderDevicePage(parts[1], parts[3], parts[4] || "", parts[5] || ""));
  // `/geraete-alle`, `/netzwerkplan`, `/verbindungen`, `/vlans`, `/schraenke`, `/dokumente` und
  // `/assets` (je ohne weiteres Segment) waren eigene Seiten. legacyRedirect (nav-map.js) leitet
  // jedes alte Lesezeichen an den neuen Ort (IT-Doku-Reiter bzw. RMM › Geräte).
  // Kundendokumente (2026-09-21): EIN Dokument bleibt verlinkbar (Suche, Verknüpfungen) — sein
  // Krümel zeigt in die IT-Dokumentation (documents-ui.js).
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "dokumente")
    return dispatchRoute(renderDocumentPage(parts[1], parts[3], { edit: query.get("bearbeiten") === "1" }));
  // Flexible Assets (2026-09-21): EIN Asset bleibt verlinkbar aus demselben Grund (assets-ui.js).
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "assets")
    return dispatchRoute(renderAssetPage(parts[1], parts[3]));
  // Kunde › Zugänge (Design-Welle 5, DK-09): die Zugangsliste als eigener Reiter; alte Adressen (it-doku?tab=access-credentials …) leitet nav-map.js um.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "zugaenge")
    return dispatchRoute(withCustomerTabs(parts[1], "zugaenge", renderCustomerAccess(parts[1], query.get("open"))));
  // Die Abschnitte der Dokumentation (Netzwerk, Standorte & Schränke, Benutzer …) sind Reiter des Kunden; ?tab= nennt den Abschnitt.
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "it-doku") {
    const tab = window.dokuNav.itDokuTab(query.get("tab"));
    return dispatchRoute(withCustomerTabs(parts[1], tab.key, renderItDoku(parts[1], tab.section, query.get("location"), query.get("open"), query.get("geraet"), query.get("filter"))));
  }
  if (parts[0] === "schrank" && parts.length === 2) {
    pendingPortId = null;
    // Umsteckliste eines Tauschs (2026-12-24, racks-swap-ui.js): ?umstecken=<tausch>.
    if (/^\d+$/.test(query.get("umstecken") || "")) {
      patchModeSet(false);
      rackCheck.on = false;
      return dispatchRoute(renderSwapList(parts[1], query.get("umstecken")));
    }
    // Planliste (2026-12-25, racks-plan-ui.js): ?planung=1 dieser Schrank, ?planung=alle alle Schränke des Kunden.
    if (query.get("planung")) {
      patchModeSet(false);
      rackCheck.on = false;
      return dispatchRoute(renderPlanList(parts[1], { all: query.get("planung") === "alle" }));
    }
    // ?seite=hinten: Rückansicht (Schrank Stufe 1), ?seite=3d[&blick=…]: 3D (Stufe 3), sonst Vorderseite.
    const seite = query.get("seite");
    // Patchen (2026-12-21, racks-patch-ui.js): ?modus=patchen schaltet den Patch-Modus ein (nur mit Schreibrecht),
    // ?weg=<port-id> zeigt den Weg dieses Ports (Sprung aus Suche, Dosenliste, Geräteakte).
    // Am Handy (unter 640 px) ist der Patch-Modus eine Liste der Anschlüsse und steht auch Lesenden offen (nicht in 3D).
    const patchList = patchMobileNarrow() && seite !== "3d";
    // Prüfung vor Ort (2026-12-24, racks-check-ui.js): ?modus=pruefen, immer für genau einen Schrank.
    rackCheck.on = query.get("modus") === "pruefen" && meState.canWrite && seite !== "3d";
    rackCheck.deviceId = null;
    patchModeSet(query.get("modus") === "patchen" && (meState.canWrite || patchList));
    patchUi.status = ""; // die Meldung gehört zum Schritt davor, nicht zur neu geöffneten Seite
    patchUi.pathPortId = Number(query.get("weg")) || null;
    // Schränke nebeneinander (2026-12-21, racks-pair-ui.js): ?neben=<id>[,<id> …][&seiten=vorn,hinten …].
    const pair = window.dokuRackCanvas.parseSideBySide(parts[1], query);
    if (pair) return dispatchRoute(renderRackPair(pair.ids, { sides: pair.sides }));
    return dispatchRoute(renderRackEditor(parts[1], { openDeviceId: query.get("geraet"), side: seite === "hinten" ? "rear" : seite === "3d" ? "3d" : patchUi.pathPortId ? undefined : "front", view3d: query.get("blick") || undefined, wayPortId: patchUi.pathPortId }));
  }
  // Raum mit mehreren Schränken (2026-12-20): ?seite=hinten Rückseite der Reihen, ?seite=3d Raum in 3D (racks-room-ui.js).
  if (parts[0] === "raum" && parts.length === 2 && /^\d+$/.test(parts[1])) {
    const side = { hinten: "rear", "3d": "3d" }[query.get("seite")] || "front";
    patchModeSet(false);
    rackCheck.on = false;
    patchUi.pathPortId = Number(query.get("weg")) || null;
    // Gepatcht wird in der Schrankansicht mit den Schränken nebeneinander: ?modus=patchen führt dorthin.
    if (query.get("modus") === "patchen" && meState.canWrite) return dispatchRoute(openRoomPatch(parts[1], side));
    return dispatchRoute(renderRoomView(parts[1], { side }));
  }
  // Unbekannte Adresse (RA-01): Hinweis „Diese Ansicht gibt es nicht“ und zurück zur Startansicht (Kundenliste).
  stackShell.unknownRoute({ home: "#/" });
}
window.addEventListener("hashchange", route);

// --- Downloads: Fehler nie als Datei -----------------------------------------------------------
// Ein <a download> auf /api/… speichert bei 403/409/503 den JSON-Fehlertext als Datei, ohne Meldung
// (Durchklick 2026-09-30, B4/E1). Deshalb holen wir jede solche Datei per fetch: nur bei ok wird ein
// Blob gespeichert, sonst erscheint der Grund als Meldung. Das gilt für alle Download-Links der App.
function downloadFileName(res, url) {
  const cd = res.headers.get("Content-Disposition") || "";
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd);
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* fällt auf filename zurück */ } }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  if (plain) return plain[1];
  return decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "download");
}

async function downloadFile(url) {
  let res;
  try {
    res = await fetch(url, { credentials: "same-origin" });
  } catch (err) {
    await stackDialog.error(`Der Download ist fehlgeschlagen. ${friendlyFetchError(err)}`);
    return false;
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* kein JSON */ }
    await stackDialog.error((data && typeof data.error === "string" && data.error) || `Der Download ist fehlgeschlagen. ${friendlyFetchError(null, res, data)}`);
    return false;
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = downloadFileName(res, url);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  return true;
}

document.addEventListener("click", (ev) => {
  const a = ev.target instanceof Element ? ev.target.closest('a[download][href^="/api/"]') : null;
  if (!a || ev.defaultPrevented || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
  ev.preventDefault();
  downloadFile(a.getAttribute("href"));
});

// --- „⋯ Mehr"-Menü (Übersicht-Runde 2026-09-22, Vertrag Regel 1) ---------------------------------
//
// Bis zur Übersicht-Runde trug jede Seite ein eigenes „Werkzeuge"-Aufklappmenü (account-menu-
// Markup, eigenes Öffnen/Schließen hier). Jetzt gibt es im ganzen Stack genau EIN Menü für
// Seltenes: shared/more-menu.js. Es arbeitet deklarativ über Ereignisdelegation am document —
// öffnen, schließen, Esc, Pfeiltasten, Klick daneben erledigt es selbst. toolsMenuHtml baut nur
// noch dessen Markup; die bisherigen Aufrufer (Einträge mit `href` oder `id`) bleiben unverändert.
//
// Einträge: {label, href} ist ein echter Link, {label, id} ein Knopf, dessen Klick der Aufrufer
// per document.getElementById(id) selbst verdrahtet. `danger: true` färbt wie eine Löschaktion,
// `newTab: true` öffnet ein Ziel außerhalb der App (Notfallblatt) in einem neuen Tab.
// Gliederung: {group: "Überschrift"} setzt eine Zwischenüberschrift, {sep: true} eine Linie.
// `options.id` gibt dem Menü eigene Kennungen ("<id>-btn"/"<id>-dropdown"), `options.label` die
// Knopfbeschriftung (Vorgabe „Mehr"), `options.slotId` einen leeren Bereich am Anfang der Liste, den
// eine Ansicht später selbst füllt (Reiter-Aktionen der Kundenseite).
const MORE_ICON =
  stackIcon("more", 16);
function moreMenuItemHtml(it) {
  if (it.sep) return '<div class="menu-sep" role="separator"></div>';
  if (it.group) return `<div class="menu-label" role="presentation">${escapeHtml(it.group)}</div>`;
  const cls = `menu-item${it.danger ? " is-danger" : ""}`;
  if (it.href) {
    return `<a class="${cls}" role="menuitem" href="${escapeHtml(it.href)}"${it.id ? ` id="${it.id}"` : ""}${it.current ? ` aria-current="page"` : ""}${
      it.newTab ? ` target="_blank" rel="noopener"` : ""
    }>${escapeHtml(it.label)}</a>`;
  }
  return `<button type="button" class="${cls}" role="menuitem"${it.id ? ` id="${it.id}"` : ""}>${escapeHtml(it.label)}</button>`;
}

// Wege in die anderen Module für einen Kunden — dieselben Einträge im Mehr-Menü der Übersicht,
// der Kundenseite und im Zeilenmenü der Kundenliste. Im selben Tab (Playbook „Listenzeilen":
// Links innerhalb der Suite öffnen nie einen neuen Tab; wer einen will, nimmt Strg-Klick).
function stackModuleUrl(slug, path, centralId) {
  const base = window.stack && window.stack.url ? window.stack.url(slug) : "";
  return base ? `${String(base).replace(/\/+$/, "")}${path}${centralId ? `?customer=${encodeURIComponent(centralId)}` : ""}` : "";
}
// tickets: true = Liste und „Neues Ticket“ (Zeilenmenü der Kundenliste), "new" = nur „Neues Ticket“ (Kundenkopf: die Liste ist
// dort ein Reiter, D8).
function customerModuleItems(centralId, { tickets = true } = {}) {
  if (!centralId) return [];
  return [
    { group: "In anderen Apps" },
    { label: "Kundenakte (Kundenstamm)", href: stackModuleUrl("customers", `/#/kunden/${encodeURIComponent(centralId)}`) },
    tickets === true && { label: "Tickets dieses Kunden", href: stackModuleUrl("tickets", "/#/tickets", centralId) },
    tickets && { label: "Neues Ticket", href: stackModuleUrl("tickets", "/#/new", centralId) },
  ].filter((it) => it && (it.group || it.href));
}
if (window.stackRowMenu) {
  window.stackRowMenu.define("doku-customer", (row) => [
    { label: "Überblick", href: `#/kunden/${row.dataset.customerId}` },
    { label: "Geräte", href: `#/kunden/${row.dataset.customerId}/geraete` },
    ...customerModuleItems(row.dataset.central).filter((it) => !it.group),
  ]);
}
function toolsMenuHtml(items, options) {
  const key = (options && options.id) || "tools";
  const label = (options && options.label) || "Mehr";
  const slot = options && options.slotId ? `<div id="${options.slotId}" role="none"></div>` : "";
  // Eine Überschrift oder Linie ganz am Anfang/Ende oder doppelt hintereinander (weil ein Eintrag
  // dazwischen nur mit einem Recht erscheint) wäre ein leerer Abschnitt — weg damit.
  const clean = [];
  for (const it of items) {
    if (it.sep && (clean.length === 0 || clean[clean.length - 1].sep)) continue;
    if (it.group && clean.length && clean[clean.length - 1].group) clean.pop();
    if (it.group && clean.length && !clean[clean.length - 1].sep) clean.push({ sep: true });
    clean.push(it);
  }
  while (clean.length && (clean[clean.length - 1].sep || clean[clean.length - 1].group)) clean.pop();
  return `<div class="more-menu">
    <button type="button" class="btn btn-secondary" id="${key}-btn" data-more-menu
            aria-haspopup="true" aria-expanded="false" aria-controls="${key}-dropdown">${MORE_ICON} ${escapeHtml(label)}</button>
    <div class="menu more-menu-list" id="${key}-dropdown" role="menu" hidden>
      ${slot}${clean.map(moreMenuItemHtml).join("")}
    </div>
  </div>`;
}
// Früher verdrahtete diese Funktion Öffnen/Schließen. Das tut jetzt shared/more-menu.js; sie
// bleibt, weil viele Ansichten sie aufrufen, und verhindert nur noch das Springen an den
// Seitenanfang bei einem Eintrag, der versehentlich href="#" trägt.
function wireToolsMenu(id) {
  const dd = document.getElementById(`${id || "tools"}-dropdown`);
  if (!dd) return;
  dd.querySelectorAll('a.menu-item[href="#"]').forEach((a) => a.addEventListener("click", (ev) => ev.preventDefault()));
}

// Notfallblatt (Spec §6.3) — dieselben ein bis zwei Einträge im Werkzeuge-Menü des
// Kunden-Dashboards und der IT-Dokumentation, deshalb einmal hier.
//
// Das Blatt ist eine eigenständige, serverseitig gerenderte Seite (kein app.js), also ein echter
// Link in einem neuen Tab und kein Dialog. Die zweite Fassung mit Klartext-Passwörtern erscheint
// nur, wenn /api/me das Recht meldet — entscheiden tut die Route selbst (403 ohne Recht), das
// Menü blendet nur aus, was ohnehin nicht ginge.
function notfallblattMenuItems(customerId) {
  // Beide Fassungen sind ein Export (Recht „doku.export", lib/permission-gates.js).
  if (!can("doku.export")) return [];
  const base = `/api/customers/${encodeURIComponent(customerId)}/notfallblatt`;
  return [
    { label: "Notfallblatt", href: `${base}?passwoerter=0`, newTab: true },
    ...(meState.canViewSecrets
      ? [{ label: "Notfallblatt mit Passwörtern", href: `${base}?passwoerter=1`, newTab: true }]
      : []),
  ];
}

