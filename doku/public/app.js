// Safest failure mode for a permission check: if /api/me fails, stay non-admin and assume the
// most restrictive doku-readonly/doku-no-secrets state rather than the most permissive one.
let meState = { isAdmin: false, canWrite: false, canViewSecrets: false, permissions: new Set() };
// Nur fürs Ein-/Ausblenden — der Server prüft jede Aktion selbst (Kap. 124).
function can(name) { return meState.permissions.has(name); }
async function loadMe() {
  try {
    const data = await api("/api/me");
    meState = { isAdmin: !!data.isAdmin, canWrite: !!data.canWrite, canViewSecrets: !!data.canViewSecrets,
      permissions: new Set(Array.isArray(data.permissions) ? data.permissions : []) };
  } catch {
    // stays maximally restricted — see comment above
  }
}

const view = document.getElementById("view");
const dialogOverlay = document.getElementById("dialog-overlay");
const dialogContent = document.getElementById("dialog-content");
const brandEl = document.querySelector(".app-header .brand");

// Shared loading placeholder for a top-level view — replaces the old bare "Lade..." text, which on
// a slow connection just reads as an empty page for several seconds with no indication anything is
// happening. `label` is the sr-only status text; the shimmer bars themselves are decorative.
function loadingHtml(label) {
  return `
    <div class="loading-state" role="status" aria-busy="true">
      <span class="sr-only">${escapeHtml(label || "Lädt...")}</span>
      <div class="skeleton-line w-35"></div>
      <div class="skeleton-block"></div>
      <div class="skeleton-line w-55"></div>
    </div>`;
}

// Lighter-weight accessible loading text for small embedded areas (an attachments list inside an
// already-rendered page, a dialog's body) where a full skeleton block would be disproportionate to
// the space — still properly announced, just not a structural placeholder.
function loadingTextHtml(label) {
  return `<p class="muted" role="status" aria-busy="true">${escapeHtml(label || "Lädt...")}</p>`;
}

// Every route below is dispatched through this so a failed fetch (offline, 500, timeout — anything
// api() throws on) lands on a real error state with a retry action instead of leaving the view
// stuck on its loading skeleton forever with a silent unhandled rejection in the console.
function accessOrMissingHtml(err) {
  if (!err || (err.status !== 403 && err.status !== 404)) return "";
  const denied = err.status === 403;
  return `
    <div class="empty-state" id="route-error-state" data-status="${err.status}">
      <h2>${denied ? "Kein Zugriff" : "Nicht gefunden"}</h2>
      <p>${denied ? "Für diese Ansicht fehlt dir das Recht. Frag bei Bedarf einen Administrator." : escapeHtml(err.message && err.message !== `Fehler (404)` ? err.message : "Das gibt es hier nicht (mehr).")}</p>
      <a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>
    </div>`;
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
  return `
    <div class="empty-state" id="route-error-state" data-status="403">
      <h2>Kein Zugriff</h2>
      <p>Für die Dokumentation fehlt dir der Zugang, oder deine Sitzung ist abgelaufen. Lade die Seite neu; hilft das nicht, frag einen Administrator.</p>
      <button type="button" class="btn btn-primary" id="reload-page-btn">Seite neu laden</button>
    </div>`;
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
  history.replaceState(null, "", window.location.pathname);
  window.location.hash = target(localId, plan.deviceId);
  return true;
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
// Die Höhe einer Höheneinheit in Pixeln steht seit Runde 3 (Kompakt-Umschalter, Spec §5.4) in
// rack-tools.js: `rackUnitPx()` liefert 76 px oder 44 px, je nach gespeicherter Vorliebe, und
// `.rack-body`/`.rack-body.compact` in styles.css tragen dieselben zwei Zahlen für die Lochreihe.

const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
// Same key glyph as pass.emha.app's own dashboard tile — reusing it here (instead of a generic
// "external link" icon) makes the visual association to that specific tool obvious at a glance.
const KEY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"></circle><path d="M21 2l-9.6 9.6"></path><path d="M15.5 7.5l3 3L22 7l-3-3"></path></svg>';
const FILE_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-3px"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';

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
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> kein Zugriff
    </span>`;
  }
  if (hasValue === false) {
    return `<span class="sensitive-wrap sensitive-empty" data-field="${escapeHtml(fieldName)}">—</span>`;
  }
  return `<span class="sensitive-wrap" data-field="${escapeHtml(fieldName)}"${revealUrl ? ` data-reveal-url="${escapeHtml(revealUrl)}"` : ""}>
    <span class="sensitive-value" data-revealed="false">••••••••</span>
    <button type="button" class="btn-icon reveal-btn" title="Anzeigen" aria-label="Passwort anzeigen">${EYE_ICON}</button>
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

// Kopieren eines Werts, der erst noch geladen wird. ClipboardItem mit Promise hält die
// Nutzergeste über den Abruf hinweg (Safari verlangt das); ohne ClipboardItem der einfache Weg.
async function copyLazyValue(loadValue) {
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
    const blob = loadValue().then((v) => new Blob([v], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  await navigator.clipboard.writeText(await loadValue());
}

function flashCopied(btn) {
  btn.innerHTML = CHECK_ICON;
  btn.title = "Kopiert";
  setTimeout(() => {
    btn.innerHTML = COPY_ICON;
    btn.title = "Kopieren";
  }, 1200);
}

// Auge/Kopieren an allen .sensitive-wrap eines Bereichs. Mit data-reveal-url holt ein Klick den Wert
// vom Server (Auge: "reveal", Kopieren ohne vorheriges Aufdecken: "copy" — beides protokolliert);
// ein einmal aufgedeckter Wert bleibt bis zum Neuzeichnen im Speicher dieses einen Elements, damit
// Verbergen/Anzeigen nicht jedes Mal einen neuen Abruf auslöst. Ohne URL (Altaufrufer) liefert
// resolveValue(field, wrapEl) den Wert.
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
    let cached = null;
    const load = async (purpose) => {
      if (cached !== null) return cached;
      if (!url) return String((resolveValue && resolveValue(field, wrap)) || "");
      const value = await revealSecret(url, purpose);
      if (purpose === "reveal") cached = value;
      return value;
    };
    revealBtn.addEventListener("click", async () => {
      const revealed = valueEl.dataset.revealed === "true";
      if (revealed) {
        valueEl.textContent = "••••••••";
      } else {
        revealBtn.disabled = true;
        try {
          valueEl.textContent = (await load("reveal")) || "(leer)";
        } catch (err) {
          stackDialog.error(err.message);
          return;
        } finally {
          revealBtn.disabled = false;
        }
      }
      valueEl.dataset.revealed = String(!revealed);
      revealBtn.title = revealed ? "Anzeigen" : "Verbergen";
      revealBtn.setAttribute("aria-label", revealed ? "Passwort anzeigen" : "Passwort verbergen");
      revealBtn.classList.toggle("active", !revealed);
    });
    copyBtn.addEventListener("click", async () => {
      try {
        await copyLazyValue(() => load("copy"));
        flashCopied(copyBtn);
      } catch (err) {
        copyBtn.title = "Kopieren fehlgeschlagen";
        if (err && err.message && !/clipboard|Document is not focused/i.test(err.message)) stackDialog.error(err.message);
      }
    });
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
    <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Passwort anzeigen">${EYE_ICON}</button>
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
    <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen">${EYE_ICON}</button>
    <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" title="Kopieren">${COPY_ICON}</button>
    <button type="button" class="btn-icon pw-generate-btn" data-target="${id}" title="Neues Passwort erzeugen">${KEY_ICON}</button>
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
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.target);
      const showing = input.type === "text";
      if (!showing && isPristineSecret(input)) {
        btn.disabled = true;
        try {
          await loadPristineSecret(input, "edit");
        } catch (err) {
          stackDialog.error(err.message);
          return;
        } finally {
          btn.disabled = false;
        }
      }
      input.type = showing ? "password" : "text";
      btn.title = showing ? "Anzeigen" : "Verbergen";
      btn.setAttribute("aria-label", showing ? "Passwort anzeigen" : "Passwort verbergen");
      btn.classList.toggle("active", !showing);
    });
  });
  scopeEl.querySelectorAll(".pw-copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.target);
      try {
        // Kopieren ohne Aufdecken: der Wert kommt per Einzelabruf ("copy", protokolliert), das Feld
        // bleibt dabei „unverändert" und zeigt nichts an.
        if (isPristineSecret(input)) await copyLazyValue(() => revealSecret(input.dataset.revealUrl, "copy"));
        else await navigator.clipboard.writeText(input.value || "");
        flashCopied(btn);
      } catch (err) {
        btn.title = "Kopieren fehlgeschlagen";
        if (err && err.message && !/clipboard|Document is not focused/i.test(err.message)) stackDialog.error(err.message);
      }
    });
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
      input.type = "text";
      const revealBtn = scopeEl.querySelector(`.pw-reveal-btn[data-target="${btn.dataset.target}"]`);
      if (revealBtn) {
        revealBtn.title = "Verbergen";
        revealBtn.classList.add("active");
      }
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
        body.innerHTML = `<p class="field-error" role="alert">${escapeHtml(err.message)}</p>`;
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

async function api(path, opts) {
  const res = await fetch(path, {
    ...opts,
    headers: opts && opts.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // status/data mitgeben: manche 409 tragen ein Angebot (z. B. „Agent ersetzen?", P0-4).
    const err = new Error(data.error || `Fehler (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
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

// --- Dialog (focus trap + Escape, same pattern as know.emha.app) ---
let dialogKeydownHandler = null;
let dialogPreviouslyFocused = null;
let dialogReleaseTrap = null;

function getFocusable(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
}

// wide: breiter Formulardialog (.dialog-card.is-form aus tokens.css) — Checks und Richtlinien.
function openDialog(html, { wide = false } = {}) {
  dialogContent.classList.toggle("is-form", Boolean(wide));
  dialogContent.innerHTML = html;
  // Einige Dialoge bringen eine eigene .dialog-card im Inhalt mit (Enrollment-Token). Ohne
  // role/aria-modal bekommt ein Screenreader keinen Hinweis, dass der Rest der Seite gerade
  // nicht gemeint ist (Frontend-Befund 6). Die äußere Karte in index.html hat beides schon;
  // hier werden die inneren mechanisch nachgezogen.
  dialogContent.querySelectorAll(".dialog-card").forEach((card) => {
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
  });
  // Eine Überschrift im Dialog ist sein Name — ohne aria-labelledby liest ein Screenreader nur
  // „Dialog".
  const heading = dialogContent.querySelector("h2, h3");
  if (heading) {
    if (!heading.id) heading.id = `dialog-title-${Math.random().toString(36).slice(2, 9)}`;
    dialogContent.setAttribute("aria-labelledby", heading.id);
  } else {
    dialogContent.removeAttribute("aria-labelledby");
  }
  dialogOverlay.classList.remove("hidden");
  dialogPreviouslyFocused = document.activeElement;
  // Gemeinsame Fokusfalle, wenn die Shell sie mitbringt (Vertrag 2.5) — sonst die eigene unten.
  // Sie darf nur EINE von beiden sein, sonst springt der Fokus bei Tab doppelt.
  // shared/dialog.js: trap(el, { onClose }) registriert die Falle (kein Rückgabewert), release()
  // gibt den Fokus an den Öffner zurück. onClose wird bei Escape gerufen und schließt hier.
  if (window.stackDialog && typeof window.stackDialog.trap === "function") {
    try {
      window.stackDialog.trap(dialogContent, { onClose: closeDialog, returnFocusTo: dialogPreviouslyFocused });
      dialogReleaseTrap = () => window.stackDialog.release();
      const focusableShared = getFocusable(dialogContent);
      (focusableShared[0] || dialogContent).focus();
      return;
    } catch {
      // Gemeinsame Falle nicht nutzbar (andere Signatur) — die eigene unten übernimmt.
      dialogReleaseTrap = null;
    }
  }
  const focusable = getFocusable(dialogContent);
  (focusable[0] || dialogContent).focus();
  dialogKeydownHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeDialog();
      return;
    }
    if (ev.key !== "Tab") return;
    const f = getFocusable(dialogContent);
    if (f.length === 0) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  };
  dialogOverlay.addEventListener("keydown", dialogKeydownHandler);
}

function closeDialog() {
  dialogOverlay.classList.add("hidden");
  dialogContent.innerHTML = "";
  if (dialogReleaseTrap) {
    dialogReleaseTrap();
    dialogReleaseTrap = null;
  }
  if (dialogKeydownHandler) {
    dialogOverlay.removeEventListener("keydown", dialogKeydownHandler);
    dialogKeydownHandler = null;
  }
  if (dialogPreviouslyFocused && dialogPreviouslyFocused.focus) dialogPreviouslyFocused.focus();
  dialogPreviouslyFocused = null;
}

// Close only on a genuine click on the backdrop — i.e. mousedown AND the resulting click both
// land on the backdrop itself. Checking the click target alone was wrong: selecting text inside
// a field (e.g. the HE input) and releasing the mouse outside the dialog card also fires a click
// whose target is the backdrop, which closed the dialog and looked like it "just disappeared".
let dialogMouseDownOnBackdrop = false;
dialogOverlay.addEventListener("mousedown", (ev) => {
  dialogMouseDownOnBackdrop = ev.target === dialogOverlay;
});
dialogOverlay.addEventListener("click", (ev) => {
  if (dialogMouseDownOnBackdrop && ev.target === dialogOverlay) closeDialog();
  dialogMouseDownOnBackdrop = false;
});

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

function route() {
  // Eine offene Portauswahl im Schrank-Editor gehört an die jeweilige Seite — beim Verlassen
  // (auch per Zurück-Link, nicht nur Esc) verfällt sie, statt unsichtbar hängen zu bleiben.
  if (pendingPortId !== null) pendingPortId = null;
  if (rackEscHandler) {
    document.removeEventListener("keydown", rackEscHandler);
    rackEscHandler = null;
  }
  window.opsAssistantContext = null;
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

function routeAfterCustomer(hash, parts, query, queryString) {
  // Anderes Gerät in derselben Geräteliste: nur die rechte Seite neu (Liste, Filter und Seite
  // bleiben stehen, Nutzermeldung 2026-09-29). Vor resetCustomerTabs — der Kundenkopf bleibt.
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "geraete" && parts[3] !== "bericht" && selectDeviceInPlace(parts[1], parts[3], query)) {
    window.opsAssistantContext = { customerId: Number(parts[1]), customer: activeCentralCustomerId || undefined };
    return;
  }
  // Kundenrahmen (customer-tabs-ui.js) bei JEDER Route zurücksetzen (Fix-Runde 1, C1): sonst
  // bleibt der MutationObserver von withCustomerTabs aktiv und setzt den Kopf/Reiter eines
  // Kunden auf fremde Seiten (Kundenliste, RMM, Dokument-/Asset-Einzelseite, Schrank-Editor …).
  // withCustomerTabs setzt den Rahmen im selben Aufruf gleich wieder, wenn die Route tatsächlich
  // eine Kundenseite ist — kein Flackern, nur ein sauberer Zustand vor jedem Routenwechsel.
  if (window.resetCustomerTabs) window.resetCustomerTabs();
  datenpflegeActive = null;   // Krümel „Datenpflege" nur auf deren Seiten (withDatenpflege)
  // Alte Adressen (Task 1, Navigations-Umbau 2026-09-28): nav-map.js kennt jede verschobene
  // Route rein (ohne DOM, getestet in nav-map.test.js). Ein Treffer schreibt den neuen Hash und
  // routet neu; kein Treffer läuft unverändert weiter (auch Adressen, die schon neu sind).
  const legacyTo = window.dokuNav && window.dokuNav.legacyRedirect(hash + (queryString ? `?${queryString}` : ""));
  if (legacyTo) {
    history.replaceState(null, "", "#" + legacyTo);
    return route();
  }
  if (parts[0] === "kunden" && parts.length >= 2 && /^\d+$/.test(parts[1])) {
    window.opsAssistantContext = { customerId: Number(parts[1]), customer: activeCentralCustomerId || undefined };
  }
  if (parts.length === 0) return dispatchRoute(renderCustomerList());
  // Datenpflege (Navigations-Umbau Welle 2; vorher „Verwaltung" plus die Einzelseiten #/ablauf,
  // #/vorlagen, #/verlauf): seltene, kundenübergreifende Pflege. Alte Adressen leitet nav-map.js um.
  if (parts[0] === "datenpflege") {
    const pages = {
      "": () => renderDatenpflegeView(),
      papierkorb: () => renderTrashView(),
      abgleich: () => renderReconcileView(),
      fristen: () => renderFristenPage(query),
      "asset-typen": () => renderAssetTypesView(),
      // offboarding-ui.js (Paket rmm-p1-offboarding): Techniker scheidet aus.
      ausscheiden: () => renderOffboarding(query),
      vorlagen: () => renderTemplates(),
      verlauf: () => renderAuditLog(parts[2], query.get("request") || ""),
    };
    const key = parts[1] || "";
    if (Object.prototype.hasOwnProperty.call(pages, key) && (key === "verlauf" || parts.length <= 2)) {
      return dispatchRoute(withDatenpflege(key, pages[key]()));
    }
  }
  // RMM oben (Navigations-Umbau Welle 2): Lagebild · Alarme · Konfiguration, nur kundenübergreifend.
  // Lagebild mit ?ansicht=kunden|geraete (rmm-fleet-ui.js „alle Geräte"; #/rmm/geraete und
  // #/geraete-alle leitet nav-map.js hierher um).
  if (parts[0] === "rmm" && parts.length === 1) return dispatchRoute(withRmmTabs("lagebild", renderRmmOverview(query)));
  // rmm-worklist-ui.js: Alarme mit Segment Offen · Vorfälle · Erledigt (#/rmm/vorfaelle → ?ansicht=vorfaelle).
  if (parts[0] === "rmm" && parts[1] === "alarme") return dispatchRoute(withRmmTabs("alarme", renderRmmAlarmsPage(query)));
  // rmm-incident-ui.js (Tiefen-Audit A8, P1-1): ein Vorfall.
  if (parts[0] === "rmm" && parts[1] === "vorfaelle" && parts[2]) return dispatchRoute(withRmmTabs("alarme", renderRmmIncident(parts[2])));
  // RMM › Konfiguration (rmm-admin-ui.js, 2026-09-28): alles Einstellbare mit Seitenleiste. Die
  // Bereiche sind die bisherigen Seiten unter ihren alten Adressen — Lesezeichen bleiben gültig.
  // Die Kundenseiten (…/verwaltung/kunde/:id und …/agenten) sind seit Welle 2 der Reiter
  // RMM-Einstellungen beim Kunden; legacyRedirect (nav-map.js) leitet dorthin um.
  if (parts[0] === "rmm" && parts[1] === "konfiguration") return dispatchRoute(withRmmAdmin("start", renderRmmAdmin()));
  if (parts[0] === "rmm" && parts[1] === "checks") return dispatchRoute(withRmmAdmin("checks", renderRmmChecks(), query));
  if (parts[0] === "rmm" && parts[1] === "wartung") return dispatchRoute(withRmmAdmin("wartung", renderRmmMaintenance(query), query));
  if (parts[0] === "rmm" && parts[1] === "agenten") return dispatchRoute(withRmmAdmin("agenten", renderRmmAgentLifecycle(query)));
  if (parts[0] === "rmm" && parts[1] === "gruppen") return dispatchRoute(withRmmAdmin("gruppen", renderRmmGroups(parts[2] || null), query));
  // Monatsberichte (Ausbau-Playbook 2026-09-24, Paket E) — rmm-monthly-report-ui.js.
  if (parts[0] === "rmm" && parts[1] === "monatsberichte") return dispatchRoute(withRmmAdmin("monatsberichte", renderRmmMonthlyReports()));
  if (parts[0] === "rmm" && parts[1] === "agent-versionen") return dispatchRoute(withRmmAdmin("agent-versionen", renderAgentVersions()));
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
  if (parts[0] === "rmm" && parts[1] === "updates") return dispatchRoute(withRmmAdmin("updates", renderRmmUpdates(), query));
  // rmm-software-ui.js: Softwarekatalog, Compliance-Bericht (Runde F)
  if (parts[0] === "rmm" && parts[1] === "software") return dispatchRoute(withRmmAdmin("software", renderRmmSoftware(), query));
  // rmm-notify-ui.js: Alarm-Benachrichtigungen
  if (parts[0] === "rmm" && parts[1] === "benachrichtigungen") return dispatchRoute(withRmmAdmin("benachrichtigungen", renderRmmNotifications(), query));
  // Search now lives inline on the Kunden page itself (a big, always-visible box) rather than a
  // separate page — redirect any old bookmark/link to #/suche there instead of a 404.
  if (parts[0] === "suche") {
    window.location.hash = "/kunden";
    return;
  }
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
  // Kunde › RMM-Einstellungen (rmm-admin-ui.js, Welle 2): Richtlinie, Installation, Agenten,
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
  // Geräteansicht: Liste links, gewähltes Gerät rechts. Die Geräte-ID steckt im Pfad und nicht in
  // einem Zustand im Speicher, damit ein Gerät verlinkbar bleibt — "schau dir mal DC01 an" ist der
  // häufigste Grund, warum jemand diese Seite überhaupt öffnet.
  // Kunde kündigt (offboarding-ui.js, Paket rmm-p1-offboarding).
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "abbau")
    return dispatchRoute(renderDecommission(parts[1]));
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "geraete")
    return dispatchRoute(withCustomerTabs(parts[1], "geraete", renderDevicesView(parts[1], null, query)));
  // Compliance-Bericht (Fix-Runde 1, I1): eigene Route VOR der allgemeinen /geraete/:gid-Zeile
  // unten, sonst liest die den Text "bericht" als Geräte-ID und zeigt eine Fehlerkarte.
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "geraete" && parts[3] === "bericht")
    return dispatchRoute(withCustomerTabs(parts[1], "geraete", renderRmmReport(parts[1])));
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "geraete") {
    // ?tab=werkzeuge (RMM-Symbol an Geräten): gleich im Reiter Werkzeuge landen.
    if (query.get("tab")) { deviceTab = query.get("tab"); deviceTabFromLink = true; }
    return dispatchRoute(withCustomerTabs(parts[1], "geraete", renderDevicesView(parts[1], parts[3], query)));
  }
  // `/geraete-alle`, `/netzwerkplan`, `/verbindungen`, `/vlans`, `/schraenke`, `/dokumente` und
  // `/assets` (je ohne weiteres Segment) waren eigene Seiten. legacyRedirect (nav-map.js) leitet
  // jedes alte Lesezeichen an den neuen Ort (IT-Doku-Reiter bzw. RMM-Lagebild „alle Geräte").
  // Kundendokumente (2026-09-21): EIN Dokument bleibt verlinkbar (Suche, Verknüpfungen) — sein
  // Krümel zeigt in die IT-Dokumentation (documents-ui.js).
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "dokumente")
    return dispatchRoute(renderDocumentPage(parts[1], parts[3], { edit: query.get("bearbeiten") === "1" }));
  // Flexible Assets (2026-09-21): EIN Asset bleibt verlinkbar aus demselben Grund (assets-ui.js).
  if (parts[0] === "kunden" && parts.length === 4 && parts[2] === "assets")
    return dispatchRoute(renderAssetPage(parts[1], parts[3]));
  if (parts[0] === "kunden" && parts.length === 3 && parts[2] === "it-doku")
    return dispatchRoute(withCustomerTabs(parts[1], "it-doku", renderItDoku(parts[1], query.get("tab"), query.get("location"), query.get("open"), query.get("geraet"))));
  if (parts[0] === "schrank" && parts.length === 2) {
    pendingPortId = null;
    return dispatchRoute(renderRackEditor(parts[1], { openDeviceId: query.get("geraet") }));
  }
  setHeaderPath();
  view.innerHTML = `
    <div class="empty-state">
      <h2>Seite nicht gefunden</h2>
      <p>Diese Adresse gibt es hier nicht (mehr).</p>
      <a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>
    </div>
  `;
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
  } catch {
    await stackDialog.error("Der Download ist fehlgeschlagen: keine Verbindung zum Server. Ist die Anmeldung abgelaufen, bitte die Seite neu laden und erneut anmelden.");
    return false;
  }
  if (!res.ok) {
    let msg = "";
    try { msg = (await res.json()).error || ""; } catch { /* kein JSON */ }
    await stackDialog.error(msg || `Der Download ist fehlgeschlagen (Fehler ${res.status}).`);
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
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="1.5"></circle><circle cx="12" cy="12" r="1.5"></circle><circle cx="19" cy="12" r="1.5"></circle></svg>';
function moreMenuItemHtml(it) {
  if (it.sep) return '<div class="menu-sep" role="separator"></div>';
  if (it.group) return `<div class="menu-label" role="presentation">${escapeHtml(it.group)}</div>`;
  const cls = `menu-item${it.danger ? " is-danger" : ""}`;
  if (it.href) {
    return `<a class="${cls}" role="menuitem" href="${escapeHtml(it.href)}"${it.id ? ` id="${it.id}"` : ""}${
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
// D8 (Abschluss-Fixrunde): im Kundenkopf ohne die tickets-Einträge (die stehen im Reiter Tickets);
// das Zeilenmenü der Kundenliste behält sie (dort gibt es keinen Reiter).
function customerModuleItems(centralId, { tickets = true } = {}) {
  if (!centralId) return [];
  return [
    { group: "In anderen Modulen" },
    { label: "Kundenakte (Kundenstamm)", href: stackModuleUrl("customers", `/#/kunden/${encodeURIComponent(centralId)}`) },
    tickets && { label: "Tickets dieses Kunden", href: stackModuleUrl("tickets", "/#/tickets", centralId) },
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

// --- Kundenliste ---
// showInactive: modulweiter Zustand statt in localStorage — bewusst flüchtig (Kap. 21, Theme ist
// die einzige Einstellung, die im Cookie überlebt); ein Neuladen zeigt wieder nur aktive Kunden.
let kundenShowInactive = false;

// Zellen der Kundentabelle (Design-Runde 2). Status nie nur farbig — jede Angabe trägt ihr Wort
// oder ihre Einheit, und die Zeichen ✕ / ! / i stehen zusätzlich davor (Bauregel 21). Solange
// die Zahlen nachladen, steht ein Gedankenstrich mit Klartext für Screenreader.
const KUNDEN_PENDING = `<span class="muted" aria-hidden="true">…</span><span class="sr-only">wird geladen</span>`;
function kundenDevicesCell(risk) {
  if (!risk) return KUNDEN_PENDING;
  if (!risk.agentsTotal) return `<span class="muted">keine</span>`;
  return risk.agentsOffline > 0
    ? `<span class="status-fail"><span aria-hidden="true">✕</span> ${risk.agentsOffline} von ${risk.agentsTotal} offline</span>`
    : `<span class="status-ok"><span aria-hidden="true">✓</span> ${risk.agentsTotal} erreichbar</span>`;
}
function kundenAlertsCell(risk) {
  if (!risk) return KUNDEN_PENDING;
  return risk.openAlerts > 0
    ? `<span class="status-warn"><span aria-hidden="true">!</span> ${risk.openAlerts} ${risk.openAlerts === 1 ? "Alarm" : "Alarme"}</span>`
    : `<span class="muted">keine</span>`;
}
// Notiz und Schrankzahl klein unter dem Namen (Nachbesserung d2-fix: bei der Umstellung auf die
// Tabelle in Runde 2 gingen beide Angaben aus der früheren Karte verloren, obwohl /api/customers
// sie längst mitliefert — hier nur wieder anzeigen, nichts an der API ändern). Die Notiz bleibt
// einzeilig und gekürzt, der volle Text steht als title-Tooltip.
function kundenNoteHtml(r) {
  const parts = [];
  if (r.racks) parts.push(`${r.racks} ${r.racks === 1 ? "Schrank" : "Schränke"}`);
  if (r.notes) {
    const oneLine = String(r.notes).replace(/\s+/g, " ").trim();
    if (oneLine) {
      const short = oneLine.length > 60 ? oneLine.slice(0, 60) + "…" : oneLine;
      parts.push(`<span title="${escapeHtml(oneLine)}">${escapeHtml(short)}</span>`);
    }
  }
  return parts.length ? `<span class="kunden-hinweise">${parts.join('<span aria-hidden="true"> · </span>')}</span>` : "";
}
// Was es sonst zu tun gibt, klein unter dem Namen — nur, wenn es etwas gibt.
function kundenHintsHtml(risk) {
  if (!risk) return "";
  const parts = [];
  if (risk.expiring > 0) parts.push(`<span class="status-warn"><span aria-hidden="true">!</span> ${risk.expiring} ${risk.expiring === 1 ? "Ablauf" : "Abläufe"} in 30 Tagen</span>`);
  if (risk.pendingSuggestions > 0)
    parts.push(`<span><span aria-hidden="true">i</span> ${risk.pendingSuggestions} ${risk.pendingSuggestions === 1 ? "Vorschlag" : "Vorschläge"} offen</span>`);
  if (risk.mergePending) parts.push(`<span class="status-warn"><span aria-hidden="true">!</span> Zusammenführung nicht nachgezogen</span>`);
  return parts.length ? `<span class="kunden-hinweise">${parts.join('<span aria-hidden="true"> · </span>')}</span>` : "";
}

// RMM-Knopf oben rechts (Nutzerwunsch 2026-09-24): auf der Kundenliste zur RMM-Übersicht, in
// einem Kunden direkt in dessen RMM — seit 2026-09-28 die Geräteliste des Kunden (alle Zustände)
// statt der Agenten-Seite. Ersetzt den früheren Reiter „Kunden · RMM".
const RMM_BTN_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path><path d="M7 11l2-2 2 3 2-4 2 3h2"></path></svg>';
// Nur noch auf der Kundenliste (Review Welle 2 M12): je Kunde führen die Reiter ins RMM.
function rmmButtonHtml() {
  if (!can("rmm.view")) return "";
  return `<a class="btn btn-secondary" href="#/rmm" title="RMM-Lagebild">${RMM_BTN_ICON} RMM</a>`;
}

// Mehr-Menü der Startansicht (Navigations-Umbau Welle 2): nur noch „Datenpflege". Was hier früher
// stand, liegt jetzt an genau einem Ort: Alle Geräte, RMM-Alarme, Vorfälle, RMM-Verwaltung unter
// RMM (Knopf daneben); Abläufe, Geräte-Vorlagen, Änderungsverlauf, Abgleich, Asset-Typen,
// Fristen-Erinnerungen, Ausscheiden, Papierkorb unter Datenpflege.
function dokuStartMoreMenuHtml() {
  return toolsMenuHtml([{ label: "Datenpflege", href: "#/datenpflege" }]);
}

// Sortierung der Kundenliste: modulweit wie kundenShowInactive (flüchtig, kein localStorage).
// Standard „Dringlichkeit" — Kunden mit Alarmen oder nicht erreichbaren Agenten zuerst.
let kundenSort = { field: "urgency", dir: "asc" };

// Kundenliste als sortierbare Tabelle (Design-Runde 2, Paket d2-doku; vorher eine Karte je Kunde).
// Die Liste steht sofort mit Name und Nummer; Befund (Geräte, Alarme, letzte Änderung) und
// Doku-Stand laden danach mit je EINER Sammelanfrage nach und sortieren die Zeilen dann neu.
async function renderCustomerList() {
  setHeaderPath();
  view.innerHTML = loadingHtml("Lädt Kundenliste...");
  const { customers: allCustomers } = await api("/api/customers");
  const inactiveCount = allCustomers.filter((c) => c.active === false).length;
  const customers = kundenShowInactive ? allCustomers : allCustomers.filter((c) => c.active !== false);
  const L = window.dokuCustomerList;
  const rows = customers.map((c) => ({ id: c.id, name: c.name, number: c.number, active: c.active, central: c.central_id, notes: c.notes, racks: c.rack_count, risk: undefined, score: undefined }));
  let risksFailed = false;
  let scoresFailed = false;
  let query = "";

  const sortHead = (field, label) =>
    `<th scope="col" aria-sort="none" data-sort-field="${field}"><button type="button" class="th-sort">${label}<span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const sortOptions = Object.entries(L.FIELDS)
    .map(([k, f]) => `<option value="${k}"${kundenSort.field === k ? " selected" : ""}>${escapeHtml(f.label)}</option>`)
    .join("");

  view.innerHTML = `
    <div class="view-header">
      <div class="view-title">
        <h1>Dokumentation</h1>
        <p class="muted">IT-Dokumentation je Kunde: Netzwerk, Geräte, Zugänge, Passwörter und Notizen an einem Ort.</p>
      </div>
      <div class="view-header-actions">
        ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="link-customer-btn" data-shortcut="new">${PLUS_ICON} Kunde anbinden</button>` : ""}
        ${rmmButtonHtml()}
        ${dokuStartMoreMenuHtml()}
      </div>
    </div>
    ${
      customers.length === 0 && inactiveCount === 0
        ? `<div class="empty-state">
            <svg class="icon" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="5" rx="1"></rect><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"></path><line x1="10" y1="12" x2="14" y2="12"></line></svg>
            <h2>Noch kein Kunde angebunden</h2>
            <p>Kunden werden im Kundenstamm gepflegt und hier angebunden — so gibt es sie im ganzen Stack genau einmal.</p>
            ${meState.canWrite ? `<button class="btn btn-primary" id="empty-link-customer-btn">Kunde anbinden</button>` : ""}
          </div>`
        : `<div class="list-toolbar">
      <div class="list-toolbar-search" role="search">
        <label class="sr-only" for="kunden-search">Kunden und Dokumentation durchsuchen</label>
        <input id="kunden-search" type="search" placeholder="Kunden, Geräte, IPs, Benutzer durchsuchen …" autocomplete="off">
      </div>
      <div class="list-toolbar-filters">
        <label class="sr-only" for="kunden-sort">Sortierung</label>
        <select id="kunden-sort" title="Sortierung">${sortOptions}</select>
        ${
          inactiveCount > 0
            ? `<label class="check"><input type="checkbox" id="kunden-show-inactive" ${kundenShowInactive ? "checked" : ""}> ${inactiveCount} inaktive anzeigen</label>`
            : ""
        }
      </div>
      <div class="list-toolbar-actions"><span class="muted" id="kunden-count" role="status"></span></div>
    </div>
    <div id="kunden-search-results" class="hidden"></div>
    <div class="table-wrap"><table class="data-table" id="customer-table" data-caption="Kunden">
      <thead><tr>
        ${sortHead("name", "Kunde")}
        ${sortHead("number", "Kundennr.")}
        ${sortHead("score", "Doku-Stand")}
        ${sortHead("devices", "Geräte")}
        ${sortHead("alerts", "Offene Alarme")}
        ${sortHead("changed", "Letzte Änderung")}
        <th scope="col"><span class="sr-only">Aktionen</span></th>
      </tr></thead>
      <tbody></tbody>
    </table></div>
    <p class="muted hidden" id="kunden-filter-empty">Kein Kunde passt zu diesem Filter. <button type="button" class="btn btn-ghost btn-sm" id="kunden-filter-reset">Filter zurücksetzen</button></p>`
    }
  `;
  document.getElementById("link-customer-btn")?.addEventListener("click", () => openLinkCustomerDialog());
  document.getElementById("empty-link-customer-btn")?.addEventListener("click", () => openLinkCustomerDialog());
  wireToolsMenu();
  const table = document.getElementById("customer-table");
  if (!table) return;
  const tbody = table.querySelector("tbody");

  const rowHtml = (r) => {
    const risk = risksFailed ? null : r.risk;
    const fail = `<span class="muted">– nicht abrufbar</span>`;
    const scoreCell = scoresFailed ? fail : r.score === undefined ? KUNDEN_PENDING : r.score === null ? `<span class="muted">–</span>` : completenessBadgeHtml(r.score);
    const changed = risk && risk.lastActivityAt ? window.stackFormat.date(risk.lastActivityAt) : risk ? `<span class="muted">–</span>` : risksFailed ? fail : KUNDEN_PENDING;
    return `<tr data-row-menu="doku-customer" data-customer-id="${r.id}" data-central="${escapeHtml(r.central || "")}">
      <td data-card="title" class="kunden-name-cell">
        <a class="row-link" href="#/kunden/${r.id}/it-doku">${escapeHtml(r.name)}</a>
        ${r.active === false ? `<span class="status-fail"><span aria-hidden="true">–</span> inaktiv</span>` : ""}
        ${kundenNoteHtml(r)}
        ${kundenHintsHtml(risk)}
      </td>
      <td data-card="meta" class="muted">${r.number ? escapeHtml(r.number) : "–"}</td>
      <td data-card="status">${scoreCell}</td>
      <td data-card="meta">${risksFailed ? fail : kundenDevicesCell(risk)}</td>
      <td data-card="meta">${risksFailed ? fail : kundenAlertsCell(risk)}</td>
      <td data-card="meta" class="kunden-changed">${changed}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${r.name}`) : ""}</td>
    </tr>`;
  };

  function draw() {
    // Sortieren/Suchen/Nachladen bauen die tbody komplett neu — der Fokus (Zeile oder
    // Zeilenmenü-Knopf) ginge sonst verloren. Über data-customer-id wiederfinden (Nachbesserung
    // d2-fix), dieselbe Kennung wie im Zeilenmenü (data-row-menu="doku-customer").
    const activeEl = document.activeElement;
    const activeRow = activeEl && activeEl.closest ? activeEl.closest("tr[data-customer-id]") : null;
    const focusId = activeRow ? activeRow.getAttribute("data-customer-id") : null;
    const focusMenu = !!(focusId && activeEl.closest(".row-menu-cell"));
    const shown = L.sortCustomers(L.filterCustomers(rows, query), kundenSort.field, kundenSort.dir);
    tbody.innerHTML = rows.length
      ? shown.map(rowHtml).join("")
      : `<tr><td colspan="7" class="muted">Kein aktiver Kunde — die inaktiven blendet das Kästchen oben ein.</td></tr>`;
    if (focusId) {
      const row = tbody.querySelector(`tr[data-customer-id="${CSS.escape(focusId)}"]`);
      const target = row && (focusMenu ? row.querySelector(".row-menu-btn") : row.querySelector(".row-link"));
      if (target) target.focus();
    }
    table.querySelectorAll("th[data-sort-field]").forEach((th) => {
      const active = th.dataset.sortField === kundenSort.field;
      th.setAttribute("aria-sort", active ? (kundenSort.dir === "asc" ? "ascending" : "descending") : "none");
      th.querySelector(".sort-arrow").textContent = active ? (kundenSort.dir === "asc" ? "↑" : "↓") : "";
    });
    document.getElementById("kunden-sort").value = kundenSort.field;
    document.getElementById("kunden-count").textContent = query
      ? `${shown.length} von ${rows.length}`
      : `${rows.length} ${rows.length === 1 ? "Kunde" : "Kunden"}`;
    document.getElementById("kunden-filter-empty").classList.toggle("hidden", shown.length > 0 || !query);
  }
  draw();

  table.querySelectorAll("th[data-sort-field] .th-sort").forEach((btn) =>
    btn.addEventListener("click", () => {
      const field = btn.closest("th").dataset.sortField;
      if (kundenSort.field === field) kundenSort.dir = kundenSort.dir === "asc" ? "desc" : "asc";
      else kundenSort = { field, dir: L.FIELDS[field].firstDir };
      draw();
    })
  );
  document.getElementById("kunden-sort").addEventListener("change", (ev) => {
    const field = ev.target.value;
    kundenSort = { field, dir: L.FIELDS[field].firstDir };
    draw();
  });
  document.getElementById("kunden-show-inactive")?.addEventListener("change", (ev) => {
    kundenShowInactive = ev.target.checked;
    renderCustomerList();
  });

  // Befund je Kunde (/api/customer-risks) und Doku-Reifegrad (/api/customer-completeness):
  // beide nachgeladen, damit die Liste nicht auf sie wartet; jede darf für sich scheitern.
  api("/api/customer-risks")
    .then(({ risks }) => {
      const byId = new Map(risks.map((r) => [String(r.id), r]));
      rows.forEach((r) => (r.risk = byId.get(String(r.id)) || null));
    })
    .catch(() => (risksFailed = true))
    .then(() => view.contains(table) && draw());
  loadCompletenessScores()
    .then((scores) => rows.forEach((r) => (r.score = scores.has(String(r.id)) ? scores.get(String(r.id)) : null)))
    .catch(() => (scoresFailed = true))
    .then(() => view.contains(table) && draw());

  // Ein Feld für beides: tippen filtert sofort die Kundenliste (lokal, ohne Anfrage), und ab
  // zwei Zeichen kommen zusätzlich die Volltexttreffer aus der ganzen Dokumentation dazu.
  const searchInput = document.getElementById("kunden-search");
  const searchResultsEl = document.getElementById("kunden-search-results");
  let kundenSearchTimeout;

  document.getElementById("kunden-filter-reset")?.addEventListener("click", () => {
    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input"));
    searchInput.focus();
  });

  searchInput.addEventListener("input", () => {
    clearTimeout(kundenSearchTimeout);
    const q = searchInput.value.trim();
    query = q;
    draw();
    if (q.length < 2) {
      searchResultsEl.classList.add("hidden");
      searchResultsEl.innerHTML = "";
      return;
    }
    kundenSearchTimeout = setTimeout(() => runKundenSearch(q), 300);
  });

  async function runKundenSearch(q) {
    searchResultsEl.classList.remove("hidden");
    searchResultsEl.innerHTML = `<p class="muted" role="status">Sucht „${escapeHtml(q)}" …</p>`;
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (searchInput.value.trim() !== q) return; // a newer keystroke already superseded this request
    if (results.length === 0) {
      searchResultsEl.innerHTML = `<p class="muted">Keine Treffer in der Dokumentation.</p>`;
      return;
    }
    searchResultsEl.innerHTML = `<h2 class="sr-only">Treffer in der Dokumentation</h2>
      <div class="table-wrap"><table class="data-table" data-caption="Treffer in der Dokumentation">
      <thead><tr><th scope="col">Typ</th><th scope="col">Treffer</th><th scope="col">Kunde</th></tr></thead>
      <tbody>
        ${results
          .map(
            (r) => `
          <tr>
            <td>${escapeHtml(r.type)}</td>
            <td><a href="#${escapeHtml(r.link)}">${escapeHtml(r.label)}</a></td>
            <td>${escapeHtml(r.customerName)}</td>
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`;
  }
}

// --- „Kunde anbinden" (Auftrag Punkt 1) ---------------------------------------------------------
//
// Ersetzt „+ Neuer Kunde". Ein Kunde entsteht im Kundenstamm, nicht in doku — hier wird er nur
// ausgewählt und angebunden. Damit kann kein Kunde mehr in doku existieren, den der Kundenstamm
// nicht kennt (und der beim nächsten Abgleich als Dublette auftaucht).
function openLinkCustomerDialog() {
  const customersUrl = window.stack && window.stack.url ? window.stack.url("customers") : "";
  openDialog(`
    <h2>Kunde anbinden</h2>
    <p class="text-sm measure muted">
      Kunden werden im Kundenstamm gepflegt. Wähle hier den Kunden aus, dessen IT-Dokumentation
      du hier führen möchtest.
    </p>
    <label for="link-customer-search">Kunde suchen</label>
    <input id="link-customer-search" type="text" autofocus placeholder="Name oder Kundennummer">
    <div id="link-customer-list">
      ${loadingTextHtml("Lädt Kundenstamm …")}
    </div>
    <div id="link-customer-error" class="field-error"></div>
    <div class="actions">
      ${customersUrl ? `<a class="btn btn-ghost" href="${escapeHtml(customersUrl)}/#/kunden/neu" target="_blank" rel="noopener">Neuen Kunden im Kundenstamm anlegen</a>` : ""}
      <button type="button" class="btn btn-ghost" id="link-customer-cancel">Abbrechen</button>
    </div>
  `);
  document.getElementById("link-customer-cancel").addEventListener("click", closeDialog);
  const listEl = document.getElementById("link-customer-list");
  const errEl = document.getElementById("link-customer-error");
  const searchEl = document.getElementById("link-customer-search");
  let all = [];

  function draw() {
    const q = searchEl.value.trim().toLowerCase();
    const hits = all.filter((c) => !q || `${c.name} ${c.number || ""}`.toLowerCase().includes(q));
    if (hits.length === 0) {
      listEl.innerHTML = `<p class="muted">Kein Kunde im Kundenstamm passt dazu.</p>`;
      return;
    }
    listEl.innerHTML = `<ul class="rel-list">${hits
      .slice(0, 100)
      .map(
        (c) => `<li class="gap-3 flex-wrap rel-item">
          <strong>${escapeHtml(c.name)}</strong>
          <span class="text-xs muted">${escapeHtml(c.number || "ohne Nummer")} · ${
            c.device_count + c.rack_count > 0 ? `${c.device_count} Geräte, ${c.rack_count} Schränke dokumentiert` : "noch nichts dokumentiert"
          }${c.active === false ? " · im Kundenstamm inaktiv" : ""}</span>
          <button type="button" class="ml-auto btn btn-primary btn-sm link-customer-pick" data-central="${escapeHtml(c.central_id)}"
                  data-leer="${c.device_count + c.rack_count === 0 ? "1" : "0"}">Anbinden</button>
        </li>`
      )
      .join("")}</ul>`;
    listEl.querySelectorAll(".link-customer-pick").forEach((btn) =>
      btn.addEventListener("click", async () => {
        errEl.textContent = "";
        btn.disabled = true;
        try {
          const { customer } = await api("/api/customers/anbinden", {
            method: "POST",
            body: JSON.stringify({ centralId: btn.dataset.central }),
          });
          closeDialog();
          // Ist zu diesem Kunden in doku noch nichts dokumentiert, geht es direkt in den
          // Einrichtungsassistenten (Schränke anlegen, dann Geräte-Import) statt auf eine leere
          // Kundenseite — derselbe Ablauf, den früher „+ Neuer Kunde" hatte.
          if (btn.dataset.leer === "1") {
            window.location.hash = `/kunden/${customer.id}`;
            openNewCustomerSetupWizard(customer.id, customer.name);
          } else {
            window.location.hash = `/kunden/${customer.id}`;
          }
        } catch (err) {
          btn.disabled = false;
          errEl.textContent = err.message;
        }
      })
    );
  }

  searchEl.addEventListener("input", draw);
  api("/api/customers/anbindbar")
    .then(({ customers }) => {
      all = customers;
      draw();
    })
    .catch((err) => {
      listEl.innerHTML = `<div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div>`;
    });
}

// Nur noch Bearbeiten: angelegt wird im Kundenstamm, angebunden über openLinkCustomerDialog
// (Auftrag Punkt 1). Der frühere Anlege-Zweig ist weg, damit es keinen zweiten Weg zu einem
// Kunden gibt, den der Kundenstamm nicht kennt.
function openCustomerDialog(customer, onSaved) {
  if (!customer) return;
  openDialog(`
    <h2>Kunde bearbeiten</h2>
    <form id="customer-form">
      <label for="c-name">Name</label>
      <input id="c-name" name="name" type="text" required autofocus value="${escapeHtml(customer.name)}">
      <p class="mt-1 mb-2 mx-0 text-xs muted">
        Anschrift und Ansprechpartner werden im Kundenstamm gepflegt${
          customer.central_id
            ? ` — <a href="${escapeHtml(window.stack && window.stack.url ? window.stack.url("customers") : "")}#/kunden/${encodeURIComponent(customer.central_id)}" target="_blank" rel="noopener">dort öffnen</a>`
            : ""
        }.
      </p>
      <label for="c-notes">Notizen (nur in der Dokumentation) <span class="muted">(optional)</span></label>
      <textarea id="c-notes" name="notes" rows="2">${escapeHtml(customer.notes || "")}</textarea>
      <div id="c-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="c-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  document.getElementById("c-cancel").addEventListener("click", closeDialog);
  document.getElementById("customer-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const payload = { name: fd.get("name"), notes: fd.get("notes") };
    try {
      await api(`/api/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      closeDialog();
      // Redraw whichever page opened this dialog (see openLocationDialog's onSaved for the same
      // reasoning) — editing the customer from the Dashboard must not drop you on the rack list.
      if (onSaved) onSaved();
      else route();
    } catch (err) {
      document.getElementById("c-error").textContent = err.message;
    }
  });
}

// --- Datenpflege (Navigations-Umbau Welle 2; vorher „Verwaltung", Ops-Console 2026-09-22) --------
//
// Papierkorb und Kundenstamm-Abgleich standen bisher als Anhängsel unter der Kundenliste. Beides
// sind seltene Pflegehandlungen und haben in der Ansicht, die jeden Tag benutzt wird, nichts
// verloren (UX-Konzept, Auftrag Punkt 1). Seit Welle 2 dazu Fristen und Abläufe (mit den
// Fristen-Erinnerungen), Geräte-Vorlagen und der Änderungsverlauf — je genau eine Adresse.
const DATENPFLEGE_PAGES = [
  { key: "papierkorb", label: "Papierkorb", meta: "Gelöschte Kunden 30 Tage lang zurückholen" },
  { key: "abgleich", label: "Abgleich mit dem Kundenstamm", meta: "Zusammenführungen nachziehen, nicht übernommene Kunden sehen" },
  { key: "fristen", label: "Fristen und Abläufe", meta: "Was bei allen Kunden demnächst abläuft; für Admins die Vorlaufstufen der Fristen-Erinnerungen" },
  { key: "asset-typen", label: "Asset-Typen", meta: "Felder und Ablaufdaten der flexiblen Assets" },
  { key: "ausscheiden", label: "Ausscheiden (Offboarding)", meta: "Techniker scheidet aus: Fernsteuerung entziehen, Jobs und Zuständigkeiten übergeben, gesehene Kennwörter wechseln", admin: true },
  { key: "vorlagen", label: "Geräte-Vorlagen", meta: "Vorlagen für neue Geräte und Schrankeinbauten" },
  { key: "verlauf", label: "Änderungsverlauf", meta: "Wer hat wann was geändert — einschließlich aufgedeckter Passwörter" },
];

async function renderDatenpflegeView() {
  setHeaderPath("Datenpflege");
  view.innerHTML = `
    <div class="view-header"><div><h1>Datenpflege</h1>
      <p class="measure muted">Seltene, kundenübergreifende Pflege. Was einen einzelnen Kunden betrifft, steht bei ihm.</p></div></div>
    <div class="list">
      ${DATENPFLEGE_PAGES.filter((p) => !p.admin || meState.isAdmin).map((p) => `<a class="list-row" href="#/datenpflege/${p.key}"><div>
          <div class="name">${escapeHtml(p.label)}</div>
          <div class="meta">${escapeHtml(p.meta)}</div>
        </div></a>`).join("")}
    </div>`;
}

// Kopf-Krümel „Datenpflege / <Seite>" für alle Unterseiten, auch nach einem Neuzeichnen der Seite
// (Wiederherstellen, Filter …): ein Beobachter wie bei withRmmTabs, damit die Seiten selbst
// unverändert bleiben (Global Constraint 5). routeAfterCustomer setzt datenpflegeActive zurück.
let datenpflegeActive = null;
let datenpflegeObserver = null;
function ensureDatenpflegeCrumb() {
  if (datenpflegeActive === null || !window.location.hash.startsWith("#/datenpflege")) return;
  const head = view.querySelector(":scope > .view-header");
  if (!head || head.querySelector("[data-dp-crumb]")) return;
  const page = DATENPFLEGE_PAGES.find((p) => p.key === datenpflegeActive);
  let crumbHtml = `<div class="crumb" data-dp-crumb><a href="#/datenpflege">Datenpflege</a></div>`;
  const old = head.querySelector(".crumb");
  // Verlauf eines Kunden (#/datenpflege/verlauf/:id): „Datenpflege / Änderungsverlauf / <Kunde>".
  const customerLink = old && datenpflegeActive === "verlauf" ? old.querySelector('a[href^="#/kunden/"]') : null;
  if (customerLink && page) {
    crumbHtml = `<div class="crumb" data-dp-crumb><a href="#/datenpflege">Datenpflege</a> / <a href="#/datenpflege/verlauf">${escapeHtml(page.label)}</a> / ${customerLink.outerHTML}</div>`;
  }
  if (old && old.querySelector('a[href="#/datenpflege"]')) { old.setAttribute("data-dp-crumb", ""); return; }
  if (old && old.querySelector('a[href^="#/datenpflege/"]')) {
    // Unterseite (z. B. „<Name> scheidet aus"): Datenpflege davor, den eigenen Krümel behalten.
    old.insertAdjacentHTML("afterbegin", '<a href="#/datenpflege">Datenpflege</a> / ');
    old.setAttribute("data-dp-crumb", "");
    return;
  }
  if (old) old.outerHTML = crumbHtml;
  else {
    const h1 = head.querySelector("h1");
    if (h1) h1.insertAdjacentHTML("beforebegin", crumbHtml);
  }
}
function withDatenpflege(key, rendering) {
  datenpflegeActive = key;
  if (!datenpflegeObserver) {
    datenpflegeObserver = new MutationObserver(ensureDatenpflegeCrumb);
    datenpflegeObserver.observe(view, { childList: true });
  }
  return Promise.resolve(rendering).then((result) => {
    if (datenpflegeActive !== key) return result;
    ensureDatenpflegeCrumb();
    const page = DATENPFLEGE_PAGES.find((p) => p.key === key);
    // Der Verlauf eines Kunden behält seinen eigenen Pfad (Kunde › Verlauf) aus renderAuditLog.
    if (page && !(key === "verlauf" && window.location.hash.startsWith("#/datenpflege/verlauf/"))) setHeaderPath(["Datenpflege", "#/datenpflege"], page.label);
    return result;
  });
}

// Datenpflege › Fristen und Abläufe (#/datenpflege/fristen): die Ablaufliste (assets-ui.js
// renderAblaufView, vorher #/ablauf) und darunter — nur für Admins — die Fristen-Erinnerungen
// (deadline-reminders-ui.js, vorher #/verwaltung/fristen-erinnerungen). ?einstellungen=1 springt
// zur Karte.
async function renderFristenPage(query) {
  await renderAblaufView(query);
  // Review Welle 2 M2: nur einfügen, wenn wir noch auf dieser Seite sind.
  if (!meState.isAdmin || !window.location.hash.startsWith("#/datenpflege/fristen")) return;
  view.insertAdjacentHTML("beforeend", `<div class="mt-4" id="fristen-einstellungen"></div>`);
  const el = document.getElementById("fristen-einstellungen");
  await mountFristenEinstellungenCard(el);
  if (query && query.get("einstellungen") === "1") el.scrollIntoView({ block: "start" });
}

async function renderTrashView() {
  setHeaderPath(["Datenpflege", "#/datenpflege"], "Papierkorb");
  view.innerHTML = loadingHtml("Lädt Papierkorb …");
  let items = [];
  try {
    ({ items } = await api("/api/customers-deleted"));
  } catch (err) {
    view.innerHTML = `<div class="view-header"><h1>Papierkorb</h1></div>
      <div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div>`;
    return;
  }
  view.innerHTML = `
    <div class="view-header"><h1>Papierkorb</h1></div>
    ${
      items.length === 0
        ? `<div class="empty-state"><h2>Der Papierkorb ist leer</h2>
             <p>Gelöschte Kunden erscheinen hier und lassen sich 30 Tage lang zurückholen.</p></div>`
        : `<ul class="rel-list">${items
            .map(
              (c) => `<li class="gap-3 flex-wrap rel-item">
          <strong>${escapeHtml(c.name)}</strong>
          <span class="text-xs muted">gelöscht ${window.stackFormat.dateTime(c.deleted_at)} · ${escapeHtml(c.deleted_by)} · ${c.device_count} Geräte · endgültig am ${window.stackFormat.date(c.purge_at)}</span>
          <button type="button" class="ml-auto btn btn-ghost btn-sm customer-restore-btn" data-id="${c.id}" data-name="${escapeHtml(c.name)}">Wiederherstellen</button>
        </li>`
            )
            .join("")}</ul>`
    }`;
  view.querySelectorAll(".customer-restore-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/customers/${b.dataset.id}/restore`, { method: "POST" });
        renderTrashView();
      } catch (err) {
        stackDialog.error(err.message || "Wiederherstellen fehlgeschlagen.");
      }
    })
  );
}

// Abgleich: was der Kundenstamm zusammengeführt hat und in doku noch an der Quellzeile hängt
// (Migration 019). Kein Automatismus — pro Befund eine Vorschau mit Zählung je Tabelle und eine
// Bestätigung, in der der Name des Quellkunden abgetippt werden muss.
async function renderReconcileView() {
  setHeaderPath(["Datenpflege", "#/datenpflege"], "Abgleich");
  view.innerHTML = loadingHtml("Lädt Abgleich …");
  const data = await api("/api/customers/merge-befunde");
  const findings = data.mergedSourcesWithData || [];
  view.innerHTML = `
    <div class="view-header"><h1>Abgleich mit dem Kundenstamm</h1></div>
    <p class="measure muted">
      Führt der Kundenstamm zwei Kunden zusammen, bleiben die Datensätze in der Dokumentation beim bisherigen
      Kunden stehen. Das ist Absicht: hinter Geräten, Dokumenten und Zugangsdaten liegen echte
      Kundendaten, und ein automatisches Umhängen wäre nicht zurückzunehmen. Hier steht, was
      nachzuziehen ist.
    </p>
    <section class="mt-4 dash-card">
      <header class="dash-card-head"><h2>Nicht im Kundenstamm übernommen</h2>
        <span class="${data.unadopted > 0 ? "status-warn" : "status-ok"}"><span aria-hidden="true">${data.unadopted > 0 ? "!" : "✓"}</span> ${data.unadopted}</span>
      </header>
      ${
        data.unadopted === 0
          ? `<p class="muted">Jeder Kunde in der Dokumentation hat eine Entsprechung im Kundenstamm.</p>`
          : `<p class="muted">Diese Kunden gibt es nur lokal in der Dokumentation. Sie gehören einzeln geprüft — Namen wie „Test" oder „Kunde 1" dürfen nicht zentral angelegt werden.</p>
             <ul class="rel-list">${(data.unadoptedNames || []).map((n) => `<li class="rel-item"><strong>${escapeHtml(n)}</strong></li>`).join("")}</ul>`
      }
    </section>
    <section class="mt-4 dash-card">
      <header class="dash-card-head"><h2>Zusammenführungen mit Datenbestand</h2>
        <span class="${findings.length > 0 ? "status-warn" : "status-ok"}"><span aria-hidden="true">${findings.length > 0 ? "!" : "✓"}</span> ${findings.length}</span>
      </header>
      ${
        findings.length === 0
          ? `<p class="muted">Nichts nachzuziehen.</p>`
          : `<div class="table-wrap"><table class="data-table" data-caption="Zusammenführungen mit Datenbestand">
              <thead><tr><th scope="col">Quellkunde</th><th scope="col">Zielkunde</th><th scope="col">Datensätze</th><th scope="col">Bemerkt</th><th scope="col">Aktion</th></tr></thead>
              <tbody>${findings
                .map(
                  (f) => `<tr>
                    <td>${escapeHtml(f.name)}</td>
                    <td>${f.targetName ? escapeHtml(f.targetName) : `<span class="status-warn"><span aria-hidden="true">!</span> in der Dokumentation nicht angebunden</span>`}</td>
                    <td>${f.rows}</td>
                    <td>${f.seenAt ? escapeHtml(new Date(f.seenAt).toLocaleDateString("de-DE")) : "—"}</td>
                    <td>${
                      meState.isAdmin && f.targetLocalId
                        ? `<button type="button" class="btn btn-ghost btn-sm takeover-btn" data-source="${f.localId}" data-target="${f.targetLocalId}">Datensätze übernehmen</button>`
                        : `<span class="muted">${meState.isAdmin ? "Ziel fehlt" : "nur Admins"}</span>`
                    }</td>
                  </tr>`
                )
                .join("")}</tbody></table></div>`
      }
    </section>`;
  view.querySelectorAll(".takeover-btn").forEach((btn) =>
    btn.addEventListener("click", () => openTakeoverDialog(Number(btn.dataset.source), Number(btn.dataset.target)))
  );
}

// Vorschau mit Zählung je Tabelle, dann Bestätigung mit dem Objekt selbst (Sicherheitsbericht 4).
async function openTakeoverDialog(sourceId, targetId) {
  openDialog(`<h2>Datensätze übernehmen</h2>${loadingTextHtml("Zählt die betroffenen Datensätze …")}`);
  let data;
  try {
    data = await api(`/api/customers/${sourceId}/uebernahme-vorschau?target=${targetId}`);
  } catch (err) {
    openDialog(`<h2>Datensätze übernehmen</h2><div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div>
      <div class="actions"><button type="button" class="btn btn-ghost" id="to-close">Schließen</button></div>`);
    document.getElementById("to-close").addEventListener("click", closeDialog);
    return;
  }
  openDialog(`
    <h2>Datensätze von „${escapeHtml(data.source.name)}" nach „${escapeHtml(data.target.name)}" übernehmen</h2>
    <p class="text-sm measure muted">
      <strong>${data.total} ${data.total === 1 ? "Datensatz ist" : "Datensätze sind"} betroffen.</strong>
      Sie wechseln dauerhaft zum Zielkunden. Der Quellkunde bleibt als inaktive Zeile stehen, damit
      nichts verschwindet — rückgängig macht das nur ein Zurückspielen der Sicherung.
    </p>
    ${
      data.encrypted && data.encrypted.total > 0
        ? `<p class="text-sm measure muted">
             <strong>${data.encrypted.total} ${data.encrypted.total === 1 ? "verschlüsseltes Feld wird" : "verschlüsselte Felder werden"} umgeschlüsselt</strong>
             (${escapeHtml(data.encrypted.perColumn.map((c) => `${c.column}: ${c.n}`).join(", "))}).
             Passwörter sind an ihren Kunden gebunden; ohne diesen Schritt wären sie nach der
             Übernahme nicht mehr lesbar. Lässt sich auch nur eines nicht entschlüsseln, bricht die
             Übernahme ab und es wird nichts verändert.
           </p>`
        : ""
    }
    ${
      data.encrypted && data.encrypted.trashRows > 0
        ? `<p class="text-sm measure muted">
             ${data.encrypted.trashRows} ${
               data.encrypted.trashRows === 1 ? "Eintrag im Papierkorb wechselt" : "Einträge im Papierkorb wechseln"
             } mit zum Zielkunden und ${data.encrypted.trashRows === 1 ? "wird" : "werden"} mit umgeschlüsselt.
           </p>`
        : ""
    }
    ${
      data.counts.length === 0
        ? `<p class="muted">Es gibt nichts zu übernehmen.</p>`
        : `<div class="table-wrap"><table class="data-table" data-caption="Betroffene Datensätze je Tabelle">
            <thead><tr><th scope="col">Bereich</th><th scope="col">Datensätze</th></tr></thead>
            <tbody>${data.counts.map((c) => `<tr><td>${escapeHtml(c.table)}</td><td>${c.n}</td></tr>`).join("")}</tbody>
          </table></div>`
    }
    <label for="to-confirm">Zum Bestätigen den Namen des Quellkunden eintippen</label>
    <input id="to-confirm" type="text" autocomplete="off" placeholder="${escapeHtml(data.source.name)}">
    <div class="field-error" id="to-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="to-cancel">Abbrechen</button>
      <button type="button" class="btn btn-danger" id="to-go"${data.total === 0 ? " disabled" : ""}>Übernehmen</button>
    </div>
  `);
  document.getElementById("to-cancel").addEventListener("click", closeDialog);
  document.getElementById("to-go").addEventListener("click", async () => {
    const errEl = document.getElementById("to-error");
    errEl.textContent = "";
    try {
      const result = await api(`/api/customers/${sourceId}/uebernehmen`, {
        method: "POST",
        body: JSON.stringify({ targetId, confirm: document.getElementById("to-confirm").value }),
      });
      closeDialog();
      stackDialog.notice(`${result.moved} Datensätze übernommen, ${result.rekeyed} verschlüsselte Felder umgeschlüsselt.`);
      renderReconcileView();
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

// --- Einrichtungsassistent für neue Kunden: Schränke kurz anlegen, dann direkt in die
// Geräte-Doku (Geräte-Import) einsteigen können, statt auf einer leeren Kunden-Seite zu landen. ---
function openNewCustomerSetupWizard(customerId, customerName) {
  openDialog(`
    <h2>${escapeHtml(customerName)} — Einrichtung</h2>
    <p class="muted">Kurz die Schränke anlegen (Name + HE-Höhe), dann optional direkt mit der Geräte-Dokumentation loslegen. Beides lässt sich jederzeit überspringen und später nachholen.</p>
    <h3 class="mt-4 mb-2 mx-0 text-base">Schränke</h3>
    <div id="setup-racks-rows"></div>
    <button type="button" class="mt-1 btn btn-ghost" id="setup-add-rack">+ Schrank</button>
    <div class="field-error" id="setup-error"></div>
    <div class="mt-5 actions">
      <button type="button" class="btn btn-ghost" id="setup-skip">Überspringen</button>
      <button type="button" class="btn btn-primary" id="setup-continue">Weiter</button>
    </div>
  `);

  const rowsEl = document.getElementById("setup-racks-rows");
  function addRackRow() {
    const row = document.createElement("div");
    row.className = "setup-rack-row";
    row.style.cssText = "display:flex; gap:8px; margin-bottom:6px;";
    row.innerHTML = `
      <input type="text" class="setup-rack-name" placeholder="Name (z.B. Serverraum)" style="flex:2;">
      <input type="number" class="setup-rack-he" placeholder="HE" min="1" value="12" style="flex:0 0 80px;">
      <button type="button" class="btn-icon setup-rack-remove" title="Entfernen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
    `;
    rowsEl.appendChild(row);
    row.querySelector(".setup-rack-remove").addEventListener("click", () => row.remove());
  }
  addRackRow();
  document.getElementById("setup-add-rack").addEventListener("click", addRackRow);

  document.getElementById("setup-skip").addEventListener("click", () => {
    closeDialog();
    window.location.hash = `#/kunden/${customerId}`;
  });

  document.getElementById("setup-continue").addEventListener("click", async () => {
    const racksToCreate = [...rowsEl.querySelectorAll(".setup-rack-row")]
      .map((row) => ({
        name: row.querySelector(".setup-rack-name").value.trim(),
        height_u: Number(row.querySelector(".setup-rack-he").value),
      }))
      .filter((r) => r.name && r.height_u > 0);
    document.getElementById("setup-error").textContent = "";
    try {
      for (const r of racksToCreate) {
        await api(`/api/customers/${customerId}/racks`, { method: "POST", body: JSON.stringify(r) });
      }
      closeDialog();
      openSetupDokuStep(customerId, customerName);
    } catch (err) {
      document.getElementById("setup-error").textContent = err.message;
    }
  });
}

// Consumed once by renderRecordListSection right after the Geräte-Tab actually renders — set here
// rather than calling renderCombinedImportStep1 directly, since getting there goes through the
// async hash router (fetches customer + tab data first). Carries the Standort the import was
// started from (Kunden-Dashboard → Standort-Zeile), so the devices land at the right site instead
// of "ohne Standort"; null means "der Kunde allgemein".
let pendingCombinedImport = null;
// Dasselbe für den Gesamt-Import einer Excel-Mappe aus dem Einstiegsdialog.
let pendingWorkbookImport = false;

// Der erklärende Einstieg in den Geräte-Import: was man hochladen kann und was daraus wird.
// Lief früher ausschließlich einmalig im Anlege-Assistenten eines neuen Kunden und war danach nie
// wieder erreichbar ("das Import-Fenster kommt immer nur am Anfang") — jetzt hängt er zusätzlich am
// Kunden-Dashboard und an jeder Standort-Zeile.
// `options.locationId`  — Standort, in den importiert wird (Standort-Zeile im Dashboard)
// `options.onSkip`      — was "Später" tut; ohne Angabe schließt der Dialog einfach.
function openImportStartDialog(customerId, customerName, options) {
  const opts = options || {};
  openDialog(`
    <h2>${escapeHtml(customerName)} — Geräte-Dokumentation</h2>
    ${opts.locationName ? `<p class="mt-0 muted">Standort: <strong>${escapeHtml(opts.locationName)}</strong></p>` : ""}
    <p class="muted">
      Windows-Server-Export-Skript auf dem Server laufen lassen, optional einen Netzwerk-Scan
      (Advanced IP Scanner) oder RMM-Export dazu vorbereiten, dann alles zusammen hochladen —
      Server, Netzwerk-Daten, Benutzer und Geräte werden zusammengeführt, mit dem vorhandenen
      Bestand abgeglichen und erst nach deiner Bestätigung gespeichert.
    </p>
    <p class="muted">
      Das Skript liest auch DHCP-Reservierungen, DNS-Einträge, virtuelle Maschinen und
      Netzwerkdrucker aus — also die Geräte, die in keiner Domäne stehen.
    </p>
    <p class="muted">
      Die IT-Doku liegt schon als Excel-Mappe vor (Geräte, Benutzer, Zugänge, Lizenzen)? Dann alle
      Blätter auf einmal übernehmen.
    </p>
    <div class="mt-4 justify-end actions">
      <button type="button" class="btn btn-ghost" id="setup-doku-skip">${opts.onSkip ? "Später" : "Abbrechen"}</button>
      <button type="button" class="btn btn-secondary" id="setup-doku-workbook">Excel-Mappe importieren</button>
      <button type="button" class="btn btn-primary" id="setup-doku-go">Geräte-Import starten</button>
    </div>
  `);
  document.getElementById("setup-doku-skip").addEventListener("click", () => {
    closeDialog();
    if (opts.onSkip) opts.onSkip();
  });
  document.getElementById("setup-doku-workbook").addEventListener("click", () => {
    closeDialog();
    pendingWorkbookImport = true;
    const target = `#/kunden/${customerId}/geraete`;
    if (window.location.hash === target) route();
    else window.location.hash = target;
  });
  document.getElementById("setup-doku-go").addEventListener("click", () => {
    closeDialog();
    pendingCombinedImport = { locationId: opts.locationId || null };
    // Der Import läuft in Kunde › Geräte (Abschluss-Fixrunde 2); steht man schon dort, neu zeichnen.
    const target = `#/kunden/${customerId}/geraete`;
    if (window.location.hash === target) route();
    else window.location.hash = target;
  });
}

function openSetupDokuStep(customerId, customerName) {
  openImportStartDialog(customerId, customerName, {
    // Back to Schränke, not IT-Dokumentation — the racks just created in the previous step are what's
    // worth seeing right after this dialog, not an empty Netzwerk-Übersicht.
    onSkip: () => {
      window.location.hash = `#/kunden/${customerId}/it-doku?tab=racks`;
    },
  });
}

// --- Kunden-Dashboard (Landing-Page eines Kunden) ---
// The first screen when you open a customer. Its job is orientation, not data entry: how big is
// this customer, where are they, what needs attention, what changed — with one click to whichever
// working surface answers the next question. Every number here is a link to where that data lives;
// a figure you can't act on has no business on a landing page.

// Shared by the dashboard and the Schränke page's Werkzeuge menu — both offer "Alles exportieren",
// and the re-entrancy/blob-download handling is identical (see the comment at the Schränke call site
// for why it's a plain flag rather than a disabled-button state).
function wireExportAllButton(btnId, customerId, customerName) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  let running = false;
  btn.addEventListener("click", async () => {
    if (running) return;
    running = true;
    try {
      const res = await fetch(`/api/customers/${customerId}/export-all`);
      if (!res.ok) throw new Error(`Export fehlgeschlagen (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${customerName} - Export.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      running = false;
    }
  });
}

// Kennzahl im gemeinsamen Baustein `.kpi-grid > .kpi` (shared/tokens.css, Design-Runde 2): Zahl
// oben, Bezeichnung darunter, Zusatz als `.kpi-meta`. `tone` ("danger" | "warn" | "ok" | "info")
// färbt die linke Kante; Zeichen vor der Bezeichnung setzt tokens.css (Status nie nur Farbe).
function kpiTileHtml({ label, value, sub, tone, href }) {
  return `<a class="kpi${tone ? ` is-${tone}` : ""}" href="${href}">
    <span class="kpi-value">${escapeHtml(String(value ?? ""))}</span>
    <span class="kpi-label">${escapeHtml(label)}</span>
    ${sub ? `<span class="kpi-meta">${escapeHtml(sub)}</span>` : ""}
  </a>`;
}

async function renderCustomerDashboard(customerId) {
  view.innerHTML = loadingHtml("Lädt Kunden-Dashboard...");
  // Die Karte „Agent installieren" (Installationsdateien je Standort) steht seit Welle 2 im Reiter
  // RMM-Einstellungen (rmm-admin-ui.js) — hier nur noch der Überblick.
  const { customer, locations, counts, deviceTypes, expiringLicenses, expiring, recent, topTags } =
    await api(`/api/customers/${customerId}/dashboard`);
  // Die Kundenseite (#/kunden/:id) ist seit dem Navigations-Umbau selbst die Basis — kein eigenes
  // Ziel mehr dahinter (Konvention von setHeaderPath: das letzte Segment ohne href, wenn es auf
  // die Seite zeigen würde, auf der man schon steht).
  setHeaderPath(customer.name);
  setShellCustomer(customer);
  const expiringSoon = expiringLicenses.filter((l) => l.days_left <= 30).length;
  // Top types by count, with everything past the seventh folded into one "Weitere" row rather than
  // a long tail of one-device types — the point of this block is "woraus besteht dieser Kunde", and
  // 20 near-empty bars answer that worse than 7 real ones do.
  const topTypes = deviceTypes.slice(0, 7);
  const restCount = deviceTypes.slice(7).reduce((sum, t) => sum + t.n, 0);
  const typeRows = restCount > 0 ? [...topTypes, { typ: "Weitere", n: restCount, rest: true }] : topTypes;
  const maxTypeCount = Math.max(1, ...typeRows.map((t) => t.n));

  // Kopf (Name/Nummer/Notiz) und Reiterleiste kommen seit dem Navigations-Umbau (Welle 1,
  // 2026-09-28) einheitlich vom Rahmen (customer-tabs-ui.js, withCustomerTabs) — nicht mehr aus
  // jeder Kundenseite einzeln. Was hier vorher als Bereichsknöpfe im Mehr-Menü stand (Geräte,
  // Assets, Dokumente, VLANs …), sind jetzt die Reiter selbst.
  view.innerHTML = `
    <div class="kpi-grid">
      ${kpiTileHtml({
        label: "Geräte",
        value: counts.devices,
        // Führt jetzt in die Geräteansicht statt in die Tabelle: wer auf die Gerätezahl klickt,
        // will ein Gerät ansehen, nicht eine Zeile bearbeiten. Die Tabelle bleibt einen Klick
        // entfernt und ist aus der Geräteansicht heraus erreichbar.
        href: `#/kunden/${customerId}/geraete`,
        // Offene Vorschläge des Agenten zuerst (Kap. 122) — das ist die Zahl, die eine Handlung
        // verlangt; "ohne Standort" und "im Schrank" sind nur Beschreibung.
        sub:
          counts.pending_suggestions > 0
            ? `${counts.pending_suggestions} erkannte ${counts.pending_suggestions === 1 ? "Änderung" : "Änderungen"}`
            : counts.devices_without_location > 0
              ? `${counts.devices_without_location} ohne Standort`
              : `${counts.rack_devices} davon im Schrank`,
      })}
      ${kpiTileHtml({
        label: "Alarme",
        value: counts.open_alerts || 0,
        href: `#/kunden/${customerId}/alarme`,
        sub: counts.open_alerts ? `${SEVERITY_LABELS[counts.worst_alert] || counts.worst_alert} als schlimmste` : "nichts offen",
        tone: counts.worst_alert === "critical" || counts.worst_alert === "error" ? "danger" : counts.open_alerts ? "warn" : "",
      })}
      ${kpiTileHtml({
        label: "Benutzer",
        value: counts.users,
        href: `#/kunden/${customerId}/it-doku?tab=users`,
        sub: counts.users > 0 ? `${counts.linked_users} mit Gerät verknüpft` : "",
      })}
      ${counts.m365_members > 0 ? (() => {
        // MFA x/y (M365-Import): aktive Mitgliedskonten des verbundenen Tenants. Ohne Entra ID P1
        // liefert Microsoft keinen Registrierungsbericht — dann steht das als Wort da, nicht als 0.
        const missing = counts.m365_members - counts.m365_mfa - counts.m365_mfa_unknown;
        const allUnknown = counts.m365_mfa_unknown === counts.m365_members;
        return kpiTileHtml({
          label: "MFA (Microsoft 365)",
          value: allUnknown ? "?" : `${counts.m365_mfa}/${counts.m365_members}`,
          href: `#/kunden/${customerId}/it-doku?tab=users`,
          // Kein "! " hier: bei tone "danger" setzt tokens.css das Zeichen (✕) schon vor das
          // kpi-label, ein zweites vor den Zusatztext wäre ein doppeltes Zeichen (Nachbesserung d2-fix).
          sub: allUnknown ? "Status unbekannt (ohne Entra ID P1)" : missing > 0 ? `${missing} ohne MFA` : "✓ alle mit MFA",
          tone: allUnknown ? "" : missing > 0 ? "danger" : "ok",
        });
      })() : ""}
      ${kpiTileHtml({
        label: "Lizenzen",
        value: counts.licenses,
        href: `#/kunden/${customerId}/it-doku?tab=licenses`,
        sub: expiringSoon > 0 ? `${expiringSoon} laufen bald ab` : counts.licenses > 0 ? "keine laufen bald ab" : "",
        tone: expiringSoon > 0 ? "warn" : "",
      })}
      ${kpiTileHtml({
        label: "Schränke",
        value: counts.racks,
        href: `#/kunden/${customerId}/it-doku?tab=racks`,
        sub: `${counts.rack_devices} eingebaute Geräte`,
      })}
      ${(() => {
        // Abläufe (2026-09-21): Assets UND Lizenzen zusammen. Die Zahl ist die ganze Aussage der
        // Kachel; der Zusatz sagt in Worten, ob etwas schon überfällig ist — nie nur über die Farbe.
        const e = expiring || { days: 90, total: 0, assets: [] };
        const overdue = (e.assets || []).filter((a) => a.daysLeft < 0).length;
        return kpiTileHtml({
          label: `Abläufe in ${e.days} Tagen`,
          value: e.total,
          href: `#/datenpflege/fristen?tage=${e.days}&kunde=${customerId}`,
          sub: overdue > 0 ? `${overdue} davon abgelaufen` : e.total > 0 ? "nichts überfällig" : "nichts in Sicht",
          tone: overdue > 0 ? "danger" : e.total > 0 ? "warn" : "",
        });
      })()}
    </div>

    <div class="dash-grid">
      <!-- Doku-Reifegrad (Spec §6.2, completeness-ui.js). Lädt für sich nach, damit das Dashboard
           nicht auf eine Handvoll Count-Abfragen wartet. -->
      <section id="dash-completeness-mount"></section>
      <section class="dash-card dash-locations">
        <header class="dash-card-head">
          <h2>Standorte</h2>
          <a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/it-doku?tab=racks">Standorte &amp; Schränke</a>
        </header>
        ${
          locations.length === 0
            ? `<p class="muted">Noch kein Standort angelegt.</p>`
            : `<ul class="loc-list">
            ${locations
              .map(
                (l) => `
              <li class="loc-item">
                <div class="loc-main">
                  <div class="loc-head">
                    <a class="loc-name" href="#/kunden/${customerId}/it-doku?location=${l.id}">${escapeHtml(l.name)}</a>
                    ${
                      meState.canWrite
                        ? `<button type="button" class="btn btn-ghost btn-sm loc-import-btn" data-id="${l.id}" data-name="${escapeHtml(
                            l.name
                          )}">Importieren</button>`
                        : ""
                    }
                  </div>
                  ${l.notes ? `<div class="muted loc-notes">${escapeHtml(l.notes)}</div>` : ""}
                  <div class="loc-stats">
                    <span>${l.device_count} Geräte</span>
                    <span>${l.rack_count} ${l.rack_count === 1 ? "Schrank" : "Schränke"}</span>
                    <span>${l.rack_device_count} im Schrank</span>
                    <span>${l.wlan_count} ${l.wlan_count === 1 ? "WLAN" : "WLANs"}</span>
                    ${l.overview_filled ? "" : `<span class="status-warn">Netzwerk-Übersicht leer</span>`}
                  </div>
                </div>
              </li>`
              )
              .join("")}
            ${
              counts.devices_without_location > 0
                ? `<li class="loc-item loc-item-unassigned">
                     <div class="loc-main">
                       <a class="loc-name" href="#/kunden/${customerId}/geraete">Ohne Standort</a>
                       <div class="loc-stats"><span>${counts.devices_without_location} Geräte noch keinem Standort zugeordnet</span></div>
                     </div>
                   </li>`
                : ""
            }
          </ul>`
        }
      </section>

      <section class="dash-card">
        <header class="dash-card-head"><h2>Geräte nach Typ</h2></header>
        ${
          typeRows.length === 0
            ? `<p class="muted">Noch keine Geräte dokumentiert.</p>`
            : `<div class="bar-list">
          ${typeRows
            .map(
              (t) => `
            <div class="bar-row">
              <span class="bar-label">${
                t.rest ? "" : `<span class="type-dot" style="background:var(${deviceTypeColorVar(t.typ)})"></span>`
              }${escapeHtml(t.typ)}</span>
              <span class="bar-track"><span class="bar-fill" style="width:${Math.round((t.n / maxTypeCount) * 100)}%"></span></span>
              <span class="bar-value">${t.n}</span>
            </div>`
            )
            .join("")}
        </div>`
        }
        ${
          topTags.length === 0
            ? ""
            : `<div class="dash-subsection">
                 <h3>Tags</h3>
                 <div class="tag-badges">${topTags
                   .map((t) => `<span class="tag-badge">${escapeHtml(t.name)}<span class="chip-count">${t.n}</span></span>`)
                   .join("")}</div>
               </div>`
        }
      </section>

      <section class="dash-card">
        <header class="dash-card-head">
          <h2>Ablaufende Lizenzen</h2>
          <a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/it-doku?tab=licenses">Alle</a>
        </header>
        ${
          expiringLicenses.length === 0
            ? `<p class="muted">In den nächsten 90 Tagen läuft nichts ab.</p>`
            : `<ul class="dash-list">
          ${expiringLicenses
            .map(
              (l) => `
            <li>
              <span class="dash-list-main">${escapeHtml(l.produkt || "Lizenz")}${
                l.installiert_auf ? ` <span class="muted">· ${escapeHtml(l.installiert_auf)}</span>` : ""
              }</span>
              <span class="dash-list-meta ${l.days_left <= 14 ? "status-fail" : l.days_left <= 30 ? "status-warn" : ""}">
                ${l.days_left < 0 ? `seit ${Math.abs(l.days_left)} Tagen abgelaufen` : l.days_left === 0 ? "läuft heute ab" : `in ${l.days_left} Tagen`}
              </span>
            </li>`
            )
            .join("")}
        </ul>`
        }
      </section>

      <section class="dash-card">
        <header class="dash-card-head">
          <h2>Letzte Änderungen</h2>
          <a class="btn btn-ghost btn-sm" href="#/datenpflege/verlauf/${customerId}">Verlauf</a>
        </header>
        ${
          recent.length === 0
            ? `<p class="muted">Noch nichts protokolliert.</p>`
            : `<ul class="dash-list">
          ${recent
            .map(
              (e) => `
            <li>
              <span class="dash-list-main">${AUDIT_ENTITY_LABELS[e.entity_type] || escapeHtml(e.entity_type)} „${escapeHtml(
                e.entity_name
              )}" ${AUDIT_ACTION_LABELS[e.action] || escapeHtml(e.action)}</span>
              <span class="dash-list-meta muted">${window.stackFormat.dateTimeSeconds(e.created_at)} · ${escapeHtml(e.actor)}</span>
            </li>`
            )
            .join("")}
        </ul>`
        }
      </section>

    </div>
  `;

  mountCompletenessCard(document.getElementById("dash-completeness-mount"), customerId);
  // Bearbeiten/Löschen/Exportieren/kundenweit Importieren kommen seit dem Navigations-Umbau aus
  // dem gemeinsamen Kopf (customer-tabs-ui.js); hier bleibt nur, was standort-spezifisch ist.
  // Der Import-Einstieg: einmal je Standort (Kopfzeile der Standorte-Karte) — der Standort wird
  // dann im Import vorausgewählt, damit die importierten Geräte gleich dort landen statt ohne
  // Zuordnung. Der kundenweite Import steht im Kopf (ctabs-import-btn, ohne Standortvorwahl).
  const openImport = (locationId, locationName) =>
    openImportStartDialog(customerId, customer.name, { locationId, locationName });
  view.querySelectorAll(".loc-import-btn").forEach((btn) => {
    btn.addEventListener("click", () => openImport(btn.dataset.id, btn.dataset.name));
  });
}

// --- Kunde-Detail ---
// Die frühere Schränke-Seite (#/kunden/:id/schraenke, renderCustomerDetail) ist seit der
// Übersicht-Runde 2026-09-22 der Reiter „Schränke" der Kundenseite: renderRacksSection und
// openNewRackDialog stehen bei drawItDoku, die alte Adresse leitet in route() dorthin um.

// --- Schrank-Editor (rack elevation view) ---
let pendingPortId = null;
// Esc bricht die Portauswahl ab (Nutzerwunsch 2026-09-23). Ein einziger, global registrierter
// Zuhörer statt einem pro Render: vor jedem renderRackView() wird der alte abgemeldet und durch
// einen neuen mit frischem Closure (rack/devices/connections/templates) ersetzt.
let rackEscHandler = null;
let autoOpenAddDeviceForRack = null;
let draggedDeviceId = null;
let dragGrabOffsetPx = 0;
// Per-viewer display preference (not shared data), same reasoning as the theme toggle — fine to
// keep in localStorage rather than the database.
let vlanColorMode = localStorage.getItem("doku_vlan_mode") === "1";

// Deterministic so the same VLAN always gets the same color across renders/devices, without
// needing to store a color anywhere.
function vlanColor(vlan) {
  const hue = (Number(vlan) * 47) % 360;
  return `hsl(${hue} 62% 37%)`;
}

function usedVlans(connections) {
  const set = new Set();
  connections.forEach((c) => {
    if (c.vlan) set.add(Number(c.vlan));
    if (c.trunk && c.tagged_vlans) {
      c.tagged_vlans
        .split(",")
        .filter(Boolean)
        .forEach((v) => set.add(Number(v)));
    }
  });
  return Array.from(set).sort((a, b) => a - b);
}

function freePortsByDevice(devices, connections) {
  return devices
    .map((d) => {
      const free = d.ports.filter((p) => !connections.some((c) => c.port_a_id === p.id || c.port_b_id === p.id));
      return { device: d, free };
    })
    .filter((entry) => entry.device.ports.length > 0);
}

function openFreePortDialog(devices, connections) {
  const entries = freePortsByDevice(devices, connections);
  openDialog(`
    <h2>Freie Ports</h2>
    <div class="list">
      ${entries
        .map((entry) => {
          const rj45 = entry.free.filter((p) => p.kind !== "sfp").map((p) => p.port_number);
          const sfp = entry.free.filter((p) => p.kind === "sfp");
          const parts = [];
          if (rj45.length) parts.push(`${rj45.length} frei: ${rj45.join(", ")}`);
          else parts.push("keine RJ45 frei");
          if (sfp.length) parts.push(`${sfp.length} SFP frei`);
          return `<div class="list-row">
            <div>
              <div class="name">${escapeHtml(entry.device.name)}</div>
              <div class="meta">${parts.join(" · ")}</div>
            </div>
          </div>`;
        })
        .join("") || `<p class="muted">Keine Geräte mit Ports in diesem Schrank.</p>`}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="fp-close">Schließen</button></div>
  `);
  document.getElementById("fp-close").addEventListener("click", closeDialog);
}

function openQrDialog(rack) {
  openDialog(`
    <h2>QR-Code · ${escapeHtml(rack.name)}</h2>
    <p class="muted">Zum Ausdrucken und am Schrank anbringen — führt direkt zu dieser Ansicht.</p>
    <div class="qr-dialog-body">
      <img src="/api/racks/${rack.id}/qrcode.svg" alt="QR-Code für ${escapeHtml(rack.name)}" width="176" height="176">
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="qr-close">Schließen</button></div>
  `);
  document.getElementById("qr-close").addEventListener("click", closeDialog);
}

function openRackPhotosDialog(rack) {
  openDialog(`
    <h2>Fotos &amp; Dateien · ${escapeHtml(rack.name)}</h2>
    <p class="muted">Für Übersichtsfotos des ganzen Schranks — für einzelne Geräte "Gerät bearbeiten" verwenden.</p>
    <div id="rack-attachments"></div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="rack-photos-close">Schließen</button></div>
  `);
  document.getElementById("rack-photos-close").addEventListener("click", closeDialog);
  mountAttachments(document.getElementById("rack-attachments"), {
    urlPrefix: "racks",
    id: rack.id,
    canWrite: meState.canWrite,
    // Hier ist wirklich ein Foto gemeint — nur an diesen beiden Stellen (Schrank und Rack-Gerät)
    // wird das Auswahlfeld auf Bilder und PDF verengt, überall sonst gilt kein Filter.
    accept: ATTACHMENT_ACCEPT_PHOTOS,
  });
}

// `onSaved` lets the caller decide what to redraw — the Schränke page redraws itself, the
// Kunden-Dashboard redraws itself; without it, saving a Standort from the dashboard would silently
// swap the page underneath you for the rack list.
function openLocationDialog(customerId, loc, onSaved) {
  const isEdit = !!loc;
  openDialog(`
    <h2>${isEdit ? "Standort bearbeiten" : "Neuer Standort"}</h2>
    <form id="location-form">
      <label for="loc-name">Name</label>
      <input id="loc-name" name="name" type="text" required autofocus placeholder="z.B. Hauptstandort, Filiale Nord" value="${escapeHtml(
        loc?.name || ""
      )}">
      <label for="loc-notes">Notizen</label>
      <textarea id="loc-notes" name="notes" rows="2">${escapeHtml(loc?.notes || "")}</textarea>
      <div id="loc-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="loc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  document.getElementById("loc-cancel").addEventListener("click", closeDialog);
  document.getElementById("location-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      const body = JSON.stringify({ name: fd.get("name"), notes: fd.get("notes") });
      if (isEdit) await api(`/api/locations/${loc.id}`, { method: "PATCH", body });
      else await api(`/api/customers/${customerId}/locations`, { method: "POST", body });
      closeDialog();
      if (onSaved) onSaved();
      else route();
    } catch (err) {
      document.getElementById("loc-error").textContent = err.message;
    }
  });
}

// Der Standort steht seit Runde 3 mit im Dialog (Spec §5.6). `GET /api/racks/:id` liefert ihn
// nicht mit, deshalb kommen Standortliste UND die aktuelle Zuordnung dieses Schranks aus der
// Kundenantwort. Die wird NACHgeladen, nicht vorher abgewartet: Name und Höhe sind das, wofür
// der Dialog meistens geöffnet wird, und die sollen nicht auf eine zweite Abfrage warten. Bis
// die Liste da ist, steht an ihrer Stelle ein Hinweis; wird nichts daraus, sagt er das auch.
function openEditRackDialog(rack) {
  openDialog(`
    <h2>Schrank bearbeiten</h2>
    <form id="rack-edit-form">
      <label for="re-name">Name / Standort im Gebäude</label>
      <input id="re-name" name="name" type="text" required autofocus value="${escapeHtml(rack.name)}">
      <div id="re-location-slot"><p class="hint" role="status">Standorte werden geladen…</p></div>
      <label for="re-height">Höhe (HE)</label>
      <input id="re-height" name="height_u" type="number" min="1" max="60" value="${rack.height_u}" required>
      <div id="re-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="re-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  document.getElementById("re-cancel").addEventListener("click", closeDialog);
  fillRackLocationSelect(rack);
  document.getElementById("rack-edit-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      // Ist die Liste noch nicht da (oder gab es keine), steht kein Auswahlfeld im Formular —
      // dann wird `location_id` nicht mitgeschickt und der Server lässt den Standort, wie er ist.
      const body = { name: fd.get("name"), height_u: fd.get("height_u") };
      if (fd.get("location_id") !== null) body.location_id = fd.get("location_id");
      await api(`/api/racks/${rack.id}`, { method: "PATCH", body: JSON.stringify(body) });
      closeDialog();
      renderRackEditor(rack.id);
    } catch (err) {
      document.getElementById("re-error").textContent = err.message;
    }
  });
}

// Zweiter Schritt von openEditRackDialog: Standortliste holen und an die Stelle des Hinweises
// setzen. Nach dem `await` wird die Stelle neu gesucht — der Dialog kann inzwischen geschlossen
// oder ein anderer geöffnet worden sein, und dann gehört das Ergebnis nicht mehr dorthin.
async function fillRackLocationSelect(rack) {
  let locations = [];
  let currentLocationId = null;
  try {
    const data = await api(`/api/customers/${rack.customer_id}`);
    locations = data.locations || [];
    const own = (data.racks || []).find((r) => r.id === rack.id);
    currentLocationId = own ? own.location_id : null;
  } catch {
    const failSlot = document.getElementById("re-location-slot");
    if (failSlot) failSlot.innerHTML = `<div class="field-error">Standorte konnten nicht geladen werden.</div>`;
    return;
  }
  const slot = document.getElementById("re-location-slot");
  if (!slot) return;
  if (locations.length === 0) {
    slot.innerHTML = "";
    return;
  }
  slot.innerHTML = `<label for="re-location">Standort</label>
    <select id="re-location" name="location_id">
      ${locations
        .map((l) => `<option value="${l.id}" ${l.id === currentLocationId ? "selected" : ""}>${escapeHtml(l.name)}</option>`)
        .join("")}
    </select>`;
}

// `openDeviceId` (Deep-Link `#/schrank/<id>?geraet=<geräte-id>`): ein Schrankgerät hat keinen
// eigenen Datensatz wie die Geräte der IT-Doku — „Bearbeiten" aus der Geräteakte führt deshalb in
// den Schrank und öffnet dort gleich den Bearbeiten-Dialog dieses Geräts (ohne Schreibrecht nur den
// Schrank).
async function renderRackEditor(rackId, { openDeviceId = null } = {}) {
  view.innerHTML = loadingHtml("Lädt Schrank...");
  const [{ rack, devices, connections }, { templates }] = await Promise.all([
    api(`/api/racks/${rackId}`),
    api("/api/device-templates"),
  ]);
  rackVlansCache = (await api(`/api/customers/${rack.customer_id}/vlans`)).items;
  // Gegenstellen mit Namen statt „anderer Schrank" (Spec §5.3): die Schrankantwort kennt nur
  // Port-Kennungen, die Kundenliste der Verbindungen kennt zu jedem Port Schrank, Gerät und
  // Portnummer. Einmal je Schrankaufruf geholt, danach fragt jede Stelle den Index in
  // rack-tools.js.
  try {
    buildRackPeerIndex((await api(`/api/customers/${rack.customer_id}/connections`)).connections);
  } catch {
    buildRackPeerIndex([]);
  }
  window.opsAssistantContext = { customerId: rack.customer_id, rackId: rack.id };
  renderRackView(rack, devices, connections, templates);
  if (autoOpenAddDeviceForRack === rack.id) {
    autoOpenAddDeviceForRack = null;
    openAddDeviceDialog(rack, devices, templates);
  } else if (openDeviceId && meState.canWrite) {
    const device = devices.find((d) => String(d.id) === String(openDeviceId));
    if (device) openEditDeviceDialog(device, rack);
  }
}

function connectionForPort(connections, portId) {
  return connections.find((c) => c.port_a_id === portId || c.port_b_id === portId) || null;
}

function findPort(devices, portId) {
  for (const d of devices) {
    const p = d.ports.find((p) => p.id === portId);
    if (p) return { port: p, device: d };
  }
  return null;
}

// "Welches Patchfeld hängt an welchem Switch" — an aggregated overview, independent of the
// port-level detail in the elevation itself.
// Seit Runde 3 (Spec §5.3) fallen Verbindungen in einen ANDEREN Schrank nicht mehr stillschweigend
// heraus: sie bekommen eine eigene Zeile mit Schrankname · Gerätename. Anklickbar sind sie nicht —
// der Paardialog darunter arbeitet mit Gerätekennungen dieses Schranks, und die Gegenstelle liegt
// per Definition außerhalb.
function devicePairSummary(devices, connections) {
  const pairs = new Map();
  for (const c of connections) {
    const a = findPort(devices, c.port_a_id);
    const b = findPort(devices, c.port_b_id);
    if (a && b) {
      const key = [a.device.id, b.device.id].sort((x, y) => x - y).join("-");
      if (!pairs.has(key)) pairs.set(key, { a: a.device, b: b.device, count: 0, external: false });
      pairs.get(key).count++;
      continue;
    }
    const local = a || b;
    if (!local) continue;
    const peer = rackPeerFor(local.port.id);
    const peerName = peer ? `${peer.rack} / ${peer.device}` : "anderer Schrank";
    const key = `ext:${local.device.id}:${peerName}`;
    if (!pairs.has(key)) {
      pairs.set(key, { a: local.device, b: { id: null, name: peerName }, count: 0, external: true });
    }
    pairs.get(key).count++;
  }
  return Array.from(pairs.values()).sort((x, y) => y.count - x.count);
}

function connectionsForPair(devices, connections, deviceAId, deviceBId) {
  const target = [deviceAId, deviceBId].sort((x, y) => x - y).join("-");
  return connections.filter((c) => {
    const a = findPort(devices, c.port_a_id);
    const b = findPort(devices, c.port_b_id);
    if (!a || !b) return false;
    return [a.device.id, b.device.id].sort((x, y) => x - y).join("-") === target;
  });
}

function openPairConnectionsDialog(rack, devices, connections, templates, deviceAId, deviceBId) {
  const deviceA = devices.find((d) => d.id === deviceAId);
  const deviceB = devices.find((d) => d.id === deviceBId);
  const list = connectionsForPair(devices, connections, deviceAId, deviceBId);
  openDialog(`
    <h2>${escapeHtml(deviceA ? deviceA.name : "?")} ↔ ${escapeHtml(deviceB ? deviceB.name : "?")}</h2>
    <div class="list">
      ${list
        .map((c) => {
          const a = findPort(devices, c.port_a_id);
          const b = findPort(devices, c.port_b_id);
          if (!a || !b) return "";
          const meta = [
            c.trunk
              ? "Trunk · native " + (c.vlan || "—") + (c.tagged_vlans ? " · getaggt " + escapeHtml(c.tagged_vlans) : "")
              : c.vlan
              ? "VLAN " + c.vlan
              : "",
            c.speed ? escapeHtml(c.speed) : "",
            c.cable_type ? escapeHtml(c.cable_type) : "",
            c.note ? escapeHtml(c.note) : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return `<div class="list-row">
            <div>
              <div class="name">${escapeHtml(a.device.name)} Port ${a.port.port_number} ↔ ${escapeHtml(
            b.device.name
          )} Port ${b.port.port_number}</div>
              ${meta ? `<div class="meta">${meta}</div>` : ""}
            </div>
            <button type="button" class="btn btn-danger" data-disconnect-id="${c.id}">Trennen</button>
          </div>`;
        })
        .join("")}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="p-close">Schließen</button></div>
  `);
  document.getElementById("p-close").addEventListener("click", closeDialog);
  dialogContent.querySelectorAll("[data-disconnect-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/connections/${btn.dataset.disconnectId}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      closeDialog();
      showTrashToast("Verbindung getrennt — sie liegt 30 Tage im Papierkorb (Werkzeuge › Papierkorb)");
      renderRackEditor(rack.id);
    });
  });
}

// Hinweiszeile über dem Schrank: normalerweise die kurze Erklärung, während eine Portauswahl
// läuft stattdessen Startpunkt + Anleitung (Nutzerwunsch 2026-09-23 — ersetzt die frühere
// Beschriftungsabfrage beim ersten Klick, die jetzt entfällt). `aria-live` sagt Screenreadern
// auch ohne Fokuswechsel, dass jetzt ein Zielport gefragt ist.
function rackHintHtml(pendingInfo) {
  if (!pendingInfo) {
    return `<p class="muted no-print">Klick auf einen freien Port markiert ihn als Startpunkt, Klick auf einen zweiten freien Port verbindet beide. Klick auf einen belegten Port zeigt die Verbindung. Geräte lassen sich per Drag &amp; Drop verschieben.</p>`;
  }
  return `<p class="muted no-print rack-hint-pending" role="status" aria-live="polite">
    › Startpunkt: <strong>${escapeHtml(pendingInfo.device.name)}, Port ${pendingInfo.port.port_number}</strong> —
    jetzt Zielport wählen. Esc oder Klick auf den Startport bricht ab.
    <button type="button" class="btn btn-ghost btn-sm" id="rack-hint-cross">Gegenstelle in anderem Schrank…</button>
    <button type="button" class="btn btn-ghost btn-sm" id="rack-hint-cancel">Abbrechen</button>
  </p>`;
}

function renderRackView(rack, devices, connections, templates) {
  const typesUsed = [...new Set(devices.map((d) => d.type))];
  setHeaderPath([rack.customer_name, `#/kunden/${rack.customer_id}`], rack.name);
  // Real 1U hardware with >24 ports (e.g. a 48-port switch) is physically two rows of ports, not
  // one wide row — mirror that so the rack stays a realistic, compact width instead of needing
  // to fit 48 ports side by side.
  const rj45PerRow = (count) => (count > 24 ? Math.ceil(count / 2) : count);
  const sfpRows = (device) => (device.sfp_port_count > 0 && device.port_count > 24 ? 2 : 1);
  // Beschriftete Ports brauchen eine zweite Zeile und damit breitere Kästchen — aber nur das
  // GERÄT, an dem wirklich etwas beschriftet ist (Spec §5.2). Innerhalb einer Blende sind alle
  // Kästchen gleich groß, zwischen zwei Geräten dürfen sie sich unterscheiden; sonst würde eine
  // einzige Dosenbeschriftung den ganzen Schrank auseinanderziehen. Im Kompakt-Modus steht die
  // Beschriftung nur im `title` — dort ist keine zweite Zeile mehr übrig. Die Zahlen hier und die
  // in styles.css (--port-w) gehören zusammen.
  const compact = rackCompactEnabled();
  const deviceHasLabels = (d) => !compact && d.ports.some((p) => p.label);
  const portStepFor = (d) => (compact ? 20 : deviceHasLabels(d) ? 46 : 24);
  const u = rackUnitPx();
  const rowWidth = (d) =>
    40 +
    rj45PerRow(d.port_count) * portStepFor(d) +
    (d.sfp_port_count > 0 ? 16 + Math.ceil(d.sfp_port_count / sfpRows(d)) * portStepFor(d) : 0);
  const bodyWidth = Math.max(280, devices.reduce((max, d) => Math.max(max, rowWidth(d)), 0));
  const usedU = devices.reduce((sum, d) => sum + (d.height_u || 0), 0);
  const pairs = devicePairSummary(devices, connections);
  const vlansInUse = usedVlans(connections);
  const today = new Date().toLocaleDateString("de-DE");

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${rack.customer_id}/it-doku">${escapeHtml(
    rack.customer_name
  )}</a> / <a href="#/kunden/${rack.customer_id}/it-doku?tab=racks">Schränke</a></div>
        <h1>${escapeHtml(rack.name)} <span class="muted text-base fw-normal">· ${
    rack.height_u
  } HE</span></h1>
        ${rackUsageHtml(usedU, rack.height_u)}
      </div>
      <div class="cluster no-print">
        ${toolsMenuHtml([
          { label: "Freien Port finden", id: "free-port-btn" },
          { label: `Kompakt: ${compact ? "An" : "Aus"}`, id: "rack-compact-btn" },
          { label: "Änderungsverlauf", href: `#/datenpflege/verlauf/${rack.customer_id}` },
          { label: "QR-Code", id: "qr-btn" },
          { label: "Fotos", id: "rack-photos-btn" },
          { label: "Drucken", id: "print-btn" },
          ...(meState.canWrite ? [{ label: "Schrank bearbeiten", id: "edit-rack-btn" }] : []),
          ...(meState.isAdmin ? [{ label: "Schrank löschen", id: "delete-rack-btn", danger: true }] : []),
        ])}
        ${meState.canWrite ? `<button class="btn btn-primary" id="add-device-btn">+ Gerät hinzufügen</button>` : ""}
      </div>
    </div>
    <div class="rack-toolbar no-print">
      <div class="cluster">
        <a class="btn btn-ghost" href="#/kunden/${rack.customer_id}/verbindungen">Verbindungen</a>
        <button class="btn btn-ghost" id="vlan-mode-btn" aria-pressed="${vlanColorMode}">VLAN-Ansicht ${
    vlanColorMode ? "An" : "Aus"
  }</button>
      </div>
    </div>
    ${rackHintHtml(pendingPortId !== null ? findPort(devices, pendingPortId) : null)}
    <div class="rack-print-header">
      <div>
        <strong>${escapeHtml(rack.customer_name)} · ${escapeHtml(rack.name)}</strong>
        <div class="muted">${rack.height_u} HE · Stand ${today}</div>
      </div>
      <img src="/api/racks/${rack.id}/qrcode.svg" alt="QR-Code" width="88" height="88">
    </div>
    <div class="rack-layout">
      <div class="rack-elevation">
        <div class="rack-ruler" style="height:${rack.height_u * u}px">
          ${Array.from({ length: rack.height_u }, (_, i) => {
            const he = i + 1;
            return `<span class="tick" style="top:${i * u + u / 2}px">${he}</span>`;
          }).join("")}
        </div>
        <div class="rack-body${compact ? " compact" : ""}" id="rack-body" style="height:${
    rack.height_u * u
  }px; width:${bodyWidth}px">
          ${devices.map((d) => renderDevice(d, connections, rack, deviceHasLabels(d))).join("")}
        </div>
      </div>
      <div class="device-summary">
        <h2>Verbindungsübersicht</h2>
        ${
          pairs.length === 0
            ? `<p class="muted">Noch keine Verbindungen.</p>`
            : pairs
                .map((p) =>
                  p.external
                    ? `<div class="summary-row is-external"><span>${escapeHtml(p.a.name)}</span><span class="muted">↔</span><span>${escapeHtml(
                        p.b.name
                      )}</span><span class="summary-count">${p.count}</span></div>`
                    : `<button type="button" class="summary-row" data-device-a="${p.a.id}" data-device-b="${
                        p.b.id
                      }"><span>${escapeHtml(p.a.name)}</span><span class="muted">↔</span><span>${escapeHtml(
                        p.b.name
                      )}</span><span class="summary-count">${p.count}</span></button>`
                )
                .join("")
        }
      </div>
    </div>
    ${
      typesUsed.length > 0
        ? `<div class="rack-legend">${typesUsed
            .map(
              (t) =>
                `<span class="item"><span class="swatch" style="background:var(--type-${t})"></span>${TYPE_LABELS[t]}</span>`
            )
            .join("")}</div>`
        : ""
    }
    ${
      vlanColorMode && vlansInUse.length > 0
        ? `<div class="rack-legend">${vlansInUse
            .map(
              (v) =>
                `<span class="item"><span class="swatch" style="background:${vlanColor(v)}"></span>VLAN ${v}</span>`
            )
            .join("")}</div>`
        : ""
    }
  `;

  // Solange ein Startport vorgemerkt ist: Esc bricht ab (global, damit der Fokus nicht extra auf
  // dem Port liegen muss), die beiden Knöpfe im Hinweisstreifen decken ab, was vorher im
  // entfallenen Popover steckte (Gegenstelle in anderem Schrank / Abbrechen).
  if (rackEscHandler) document.removeEventListener("keydown", rackEscHandler);
  rackEscHandler = (ev) => {
    if (ev.key !== "Escape" || pendingPortId === null) return;
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
  };
  document.addEventListener("keydown", rackEscHandler);
  document.getElementById("rack-hint-cross")?.addEventListener("click", () => {
    const startId = pendingPortId;
    openRackTargetPicker(rack.customer_id, {
      excludePortId: startId,
      onPick: (targetPortId, targetText) => {
        pendingPortId = null;
        openCreateConnectionDialog(rack, devices, connections, templates, startId, targetPortId, targetText);
      },
    });
  });
  document.getElementById("rack-hint-cancel")?.addEventListener("click", () => {
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
  });

  view.querySelectorAll(".port").forEach((el) => {
    el.addEventListener("click", () => onPortClick(Number(el.dataset.portId), rack, devices, connections, templates));
    el.addEventListener("mouseenter", () => {
      const conn = connectionForPort(connections, Number(el.dataset.portId));
      if (!conn) return;
      const portId = Number(el.dataset.portId);
      const otherId = conn.port_a_id === portId ? conn.port_b_id : conn.port_a_id;
      const otherEl = view.querySelector(`.port[data-port-id="${otherId}"]`);
      if (otherEl) otherEl.classList.add("highlight");
    });
    el.addEventListener("mouseleave", () => {
      const conn = connectionForPort(connections, Number(el.dataset.portId));
      if (!conn) return;
      const portId = Number(el.dataset.portId);
      const otherId = conn.port_a_id === portId ? conn.port_b_id : conn.port_a_id;
      const otherEl = view.querySelector(`.port[data-port-id="${otherId}"]`);
      if (otherEl) otherEl.classList.remove("highlight");
    });
  });
  view.querySelectorAll("button.summary-row").forEach((el) => {
    el.addEventListener("click", () => {
      openPairConnectionsDialog(
        rack,
        devices,
        connections,
        templates,
        Number(el.dataset.deviceA),
        Number(el.dataset.deviceB)
      );
    });
  });
  // Das Überfallmenü eines Geräts (⋯). Bis Runde 3 standen QR-Etikett und Löschen als zwei eigene
  // Knöpfe in der ohnehin engen Gerätezeile; seit die Patchliste und der Inventar-Sprung dazukommen
  // (Spec §5.2/§5.5), wären es vier — deshalb dasselbe Überfallmenü wie überall sonst, mit
  // ausgeschriebenen Beschriftungen statt zweier Kürzel.
  view.querySelectorAll(".device-more-btn").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const deviceId = Number(el.dataset.deviceId);
      const device = devices.find((d) => d.id === deviceId);
      if (!device) return;
      const items = [];
      if (meState.canWrite) items.push({ label: "Gerät bearbeiten", onClick: () => openEditDeviceDialog(device, rack) });
      if (device.ports.length > 0) {
        items.push({ label: "Patchliste drucken", onClick: () => printRackPatchlist(device.id) });
      }
      if (device.inventory) {
        items.push({
          label: "Inventar öffnen",
          href: `#/kunden/${rack.customer_id}/geraete/${device.inventory.id}`,
        });
      }
      items.push({ label: "Asset-Label drucken (QR)", onClick: () => printDeviceLabel(device.id) });
      if (meState.canWrite) {
        items.push({
          label: "Gerät löschen",
          danger: true,
          onClick: async () => {
            if (!await stackDialog.confirm(`„${device.name}" samt Ports und Verbindungen in den Papierkorb legen? Es lässt sich 30 Tage lang wiederherstellen.`)) return;
            try {
              await api(`/api/devices/${device.id}`, { method: "DELETE" });
              showTrashToast();
              renderRackEditor(rack.id);
            } catch (err) {
              stackDialog.error(err.message);
            }
          },
        });
      }
      openRackMenu(el, items);
    });
  });
  view.querySelectorAll(".device-name").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const deviceId = Number(el.closest(".device").dataset.deviceId);
      const device = devices.find((d) => d.id === deviceId);
      if (device) openEditDeviceDialog(device, rack);
    });
  });

  setupDragAndDrop(rack, devices);

  document.getElementById("add-device-btn")?.addEventListener("click", () => openAddDeviceDialog(rack, devices, templates));
  document.getElementById("edit-rack-btn")?.addEventListener("click", () => openEditRackDialog(rack));
  document.getElementById("delete-rack-btn")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Schrank „${rack.name}" samt Geräten und Verbindungen in den Papierkorb legen? Er lässt sich 30 Tage lang wiederherstellen.`)) return;
    try {
      await api(`/api/racks/${rack.id}`, { method: "DELETE" });
      showTrashToast();
      window.location.hash = `#/kunden/${rack.customer_id}/it-doku?tab=racks`;
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  document.getElementById("free-port-btn").addEventListener("click", () => openFreePortDialog(devices, connections));
  document.getElementById("rack-compact-btn").addEventListener("click", () => {
    setRackCompact(!rackCompactEnabled());
    renderRackView(rack, devices, connections, templates);
  });
  document.getElementById("qr-btn").addEventListener("click", () => openQrDialog(rack));
  document.getElementById("rack-photos-btn").addEventListener("click", () => openRackPhotosDialog(rack));
  document.getElementById("print-btn").addEventListener("click", () => window.print());
  document.getElementById("vlan-mode-btn").addEventListener("click", () => {
    vlanColorMode = !vlanColorMode;
    localStorage.setItem("doku_vlan_mode", vlanColorMode ? "1" : "0");
    renderRackView(rack, devices, connections, templates);
  });
  wireToolsMenu();
}

// Seit Runde 3 (Spec §5.1) sind hier ALLE Stammdaten änderbar, nicht nur Name/Link/Strom: Typ,
// Höhe, Position, Portanzahlen und PoE mussten bis dahin über Löschen und Neuanlegen „geändert"
// werden — und damit gingen die Verbindungen des Geräts verloren. Die Regeln dahinter stehen im
// Server (Überlappung, Schrankhöhe, verkabelte wegfallende Ports); der Dialog zeigt dessen
// Meldungen wörtlich an, statt eigene Prüfungen daneben zu stellen.
async function openEditDeviceDialog(device, rack) {
  // Inventarliste erst beim Öffnen holen. Fehlt sie (z.B. kein Recht), bleibt der Dialog der von
  // vorher, nur ohne das Auswahlfeld.
  let inventoryItems = null;
  try {
    inventoryItems = (await api(`/api/customers/${rack.customer_id}/general-devices-list`)).items;
  } catch {
    inventoryItems = null;
  }
  const linkedId = device.inventory ? String(device.inventory.id) : "";
  openDialog(`
    <h2>Gerät bearbeiten</h2>
    <form id="rename-form">
      <label for="rn-name">Name</label>
      <input id="rn-name" name="name" type="text" required autofocus value="${escapeHtml(device.name)}">
      <label for="rn-type">Typ</label>
      <select id="rn-type" name="type">${typeOptions(device.type)}</select>
      <label for="rn-height">Höhe (HE)</label>
      <input id="rn-height" name="height_u" type="number" min="1" max="${rack.height_u}" required value="${device.height_u}">
      <label for="rn-position">Position (HE, von oben gezählt)</label>
      <input id="rn-position" name="position_u" type="number" min="1" max="${rack.height_u}" required value="${
    device.position_u
  }">
      <fieldset id="rn-ports-fieldset" class="fieldset-plain">
        <label for="rn-ports">Anzahl Ports (RJ45)</label>
        <input id="rn-ports" name="port_count" type="number" min="0" max="96" required value="${device.port_count}">
        <label for="rn-sfp">Anzahl SFP/SFP+ Ports</label>
        <input id="rn-sfp" name="sfp_port_count" type="number" min="0" max="16" required value="${device.sfp_port_count}">
        <div class="checkbox-row">
          <input id="rn-poe" name="poe" type="checkbox" ${device.poe ? "checked" : ""}>
          <label for="rn-poe">PoE</label>
        </div>
        <div class="hint">Werden Ports weniger, fallen die obersten Nummern weg — hat einer davon eine Verbindung, lehnt der Server die Änderung ab und nennt die Ports.</div>
      </fieldset>
      ${
        inventoryItems
          ? `<label for="rn-inventory">Inventargerät <span class="muted">(optional)</span></label>
             <select id="rn-inventory" name="general_device_id">
               <option value="">— keins —</option>
               ${inventoryItems
                 .map(
                   (g) =>
                     `<option value="${g.id}" ${String(g.id) === linkedId ? "selected" : ""}>${escapeHtml(g.name)}</option>`
                 )
                 .join("")}
             </select>
             <div class="hint">Verbindet dieses Schrankgerät mit dem Datensatz aus der IT-Dokumentation. War das gewählte Inventargerät schon mit einem anderen Schrankgerät verknüpft, wird diese Verknüpfung dabei gelöst.</div>`
          : ""
      }
      <label for="rn-know">Wissensdatenbank-Link <span class="muted">(optional)</span></label>
      <input id="rn-know" name="know_url" type="url" placeholder="${escapeHtml(knowUrlPlaceholder())}" value="${escapeHtml(
    device.know_url || ""
  )}">
      <label for="rn-power">Stromquelle <span class="muted">(optional)</span></label>
      <input id="rn-power" name="power_source" type="text" placeholder="z.B. USV, Steckdosenleiste A Port 3" value="${escapeHtml(
        device.power_source || ""
      )}">
      <div id="rn-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
    <hr>
    <h3>Fotos &amp; Dateien</h3>
    <div id="device-attachments"></div>
  `);
  const nameInput = document.getElementById("rn-name");
  nameInput.select();
  const typeSelect = document.getElementById("rn-type");
  const portsFieldset = document.getElementById("rn-ports-fieldset");
  togglePortlessFields(typeSelect, portsFieldset);
  typeSelect.addEventListener("change", () => togglePortlessFields(typeSelect, portsFieldset));
  document.getElementById("rn-cancel").addEventListener("click", closeDialog);
  document.getElementById("rename-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const errorEl = document.getElementById("rn-error");
    try {
      await api(`/api/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: fd.get("name"),
          type: fd.get("type"),
          height_u: fd.get("height_u"),
          position_u: fd.get("position_u"),
          port_count: PORTLESS_TYPES.includes(fd.get("type")) ? 0 : fd.get("port_count"),
          sfp_port_count: PORTLESS_TYPES.includes(fd.get("type")) ? 0 : fd.get("sfp_port_count"),
          poe: fd.get("poe") === "on",
          know_url: fd.get("know_url"),
          power_source: fd.get("power_source"),
        }),
      });
    } catch (err) {
      errorEl.textContent = err.message;
      return;
    }
    // Die Inventar-Verknüpfung ist ein eigener Endpunkt, kein Feld des Geräts: sie steht in
    // general_devices.linked_device_id, also auf der anderen Seite. Sie wird erst geschrieben,
    // wenn die Stammdaten durch sind — und nur, wenn sie sich überhaupt geändert hat.
    if (inventoryItems) {
      const wanted = String(fd.get("general_device_id") || "");
      if (wanted !== linkedId) {
        try {
          await api(`/api/devices/${device.id}/inventory`, {
            method: "PATCH",
            body: JSON.stringify({ general_device_id: wanted === "" ? null : Number(wanted) }),
          });
        } catch (err) {
          errorEl.textContent = `Stammdaten gespeichert, aber die Inventar-Verknüpfung nicht: ${err.message}`;
          return;
        }
      }
    }
    closeDialog();
    renderRackEditor(rack.id);
  });
  // Liste/Hochladen/Löschen kommen seit Runde 3 aus attachments-ui.js — dieselbe Komponente wie im
  // Schrank-Dialog, in jedem Datensatz-Dialog, an Dokumenten und an Assets.
  mountAttachments(document.getElementById("device-attachments"), {
    urlPrefix: "devices",
    id: device.id,
    canWrite: meState.canWrite,
    // Siehe openRackPhotosDialog: die zweite und letzte Stelle, an der nur ein Foto gemeint ist.
    accept: ATTACHMENT_ACCEPT_PHOTOS,
  });
}

function setupDragAndDrop(rack, devices) {
  const rackBody = document.getElementById("rack-body");
  // Only the name/handle area is draggable — not the whole (very wide) device row. Making the
  // full row draggable meant any ordinary click-with-tiny-mouse-move on a port button could
  // start a native HTML5 drag, whose default ghost image is a snapshot of the full-width row,
  // rendered semi-transparent and mis-positioned across the page.
  view.querySelectorAll(".device-handle").forEach((handle) => {
    const el = handle.closest(".device");
    handle.addEventListener("dragstart", (ev) => {
      draggedDeviceId = Number(el.dataset.deviceId);
      dragGrabOffsetPx = ev.clientY - el.getBoundingClientRect().top;
      el.classList.add("dragging");
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setDragImage(handle, 10, 10);
    });
    handle.addEventListener("dragend", () => {
      el.classList.remove("dragging");
      draggedDeviceId = null;
    });
  });
  rackBody.addEventListener("dragover", (ev) => {
    if (draggedDeviceId === null) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
  });
  rackBody.addEventListener("drop", async (ev) => {
    ev.preventDefault();
    if (draggedDeviceId === null) return;
    const device = devices.find((d) => d.id === draggedDeviceId);
    if (!device) return;
    const rackTop = rackBody.getBoundingClientRect().top;
    const offsetPx = ev.clientY - rackTop - dragGrabOffsetPx;
    let newPositionU = Math.round(offsetPx / rackUnitPx()) + 1;
    newPositionU = Math.max(1, Math.min(newPositionU, rack.height_u - device.height_u + 1));
    draggedDeviceId = null;
    if (newPositionU === device.position_u) return;
    try {
      await api(`/api/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: device.name, position_u: newPositionU }),
      });
      renderRackEditor(rack.id);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Real 1U devices with more than 24 ports (e.g. a 48-port switch) physically stack two rows of
// ports rather than one wide row — split the same way here.
function splitIntoRows(ports, rowCount) {
  if (ports.length === 0) return [];
  const perRow = Math.ceil(ports.length / rowCount);
  const rows = [];
  for (let r = 0; r < rowCount; r++) {
    const slice = ports.slice(r * perRow, (r + 1) * perRow);
    if (slice.length > 0) rows.push(slice);
  }
  return rows;
}

// Prints a small physical asset label (QR + name/customer/rack) for one device — the QR links
// back to this device's rack view, so scanning the printed label at the hardware lands you where
// you'd actually look it up. Reuses the whole-page @media print approach the rack view itself
// already uses (`.no-print` hides chrome), just scoped to this one label instead of the rack.
async function printDeviceLabel(deviceId) {
  const data = await api(`/api/devices/${deviceId}/label`);
  let area = document.getElementById("device-label-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "device-label-print";
    document.body.appendChild(area);
  }
  area.innerHTML = `
    <div class="device-label-sheet">
      <img src="${data.qr}" alt="">
      <div>
        <div class="dl-title">${escapeHtml(data.title)}</div>
        <div class="dl-subtitle">${escapeHtml(data.subtitle)}</div>
      </div>
    </div>
  `;
  const viewEl = document.getElementById("view");
  viewEl.classList.add("no-print");
  window.print();
  const cleanup = () => {
    viewEl.classList.remove("no-print");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
}

function renderDevice(device, connections, rack, showPortLabels) {
  const u = rackUnitPx();
  const top = (device.position_u - 1) * u;
  const height = device.height_u * u - 1;
  const rj45Ports = device.ports.filter((p) => p.kind !== "sfp");
  const sfpPorts = device.ports.filter((p) => p.kind === "sfp");

  function portButton(p, displayLabel) {
    const conn = connections.find((c) => c.port_a_id === p.id || c.port_b_id === p.id);
    const isPending = !conn && p.id === pendingPortId;
    const cls = ["port", p.kind === "sfp" ? "sfp" : "", conn ? "connected" : isPending ? "pending" : ""]
      .filter(Boolean)
      .join(" ");
    const kindLabel = p.kind === "sfp" ? "SFP " + displayLabel.slice(1) : "Port " + displayLabel;
    const vlanInfo = conn
      ? conn.trunk
        ? `Trunk, native ${conn.vlan || "—"}${conn.tagged_vlans ? ", getaggt " + conn.tagged_vlans : ""}`
        : conn.vlan
        ? "VLAN " + conn.vlan
        : ""
      : "";
    // Die Gegenstelle steht seit Runde 3 mit im title — vorher stand da nur „verbunden", und wer
    // wissen wollte, wohin das Kabel geht, musste klicken (Spec §5.3).
    const peerText = conn ? rackPeerText(p.id) : "";
    const title = conn
      ? `${kindLabel}${p.label ? " (" + p.label + ")" : ""} — verbunden${peerText ? " → " + peerText : ""}${
          vlanInfo ? ", " + vlanInfo : ""
        }${conn.speed ? ", " + conn.speed : ""}`
      : isPending
      ? `${kindLabel}${p.label ? " (" + p.label + ")" : ""} — Startpunkt, jetzt Zielport wählen (Esc bricht ab)`
      : `${kindLabel}${p.label ? " (" + p.label + ")" : ""} — frei`;
    const style = vlanColorMode && conn && conn.vlan ? ` style="background:${vlanColor(conn.vlan)};border-color:${vlanColor(conn.vlan)}"` : "";
    // Die Beschriftung steht unter der Nummer (Spec §5.2) und wird per text-overflow gekürzt; im
    // Kompakt-Modus bleibt sie im title, weil in 44 px HE keine zweite Zeile mehr Platz hat.
    const labelLine = showPortLabels
      ? `<span class="port-label">${p.label ? escapeHtml(p.label) : ""}</span>`
      : "";
    return `<button type="button" class="${cls}" data-port-id="${p.id}"${style} title="${escapeHtml(
      title
    )}"><span class="port-nr">${displayLabel}</span>${labelLine}</button>`;
  }

  const rj45RowCount = rj45Ports.length > 24 ? 2 : 1;
  const rj45Rows = splitIntoRows(rj45Ports, rj45RowCount);
  const rj45Html = rj45Rows
    .map((row) => `<div class="port-row">${row.map((p) => portButton(p, String(p.port_number))).join("")}</div>`)
    .join("");

  const sfpRowCount = sfpPorts.length > 0 && rj45Rows.length > 1 ? 2 : 1;
  const sfpRows = splitIntoRows(sfpPorts, sfpRowCount);
  const sfpHtml = sfpRows
    .map(
      (row) =>
        `<div class="port-row">${row
          .map((p) => portButton(p, `S${sfpPorts.indexOf(p) + 1}`))
          .join("")}</div>`
    )
    .join("");

  return `
    <div class="device${showPortLabels ? " has-port-labels" : ""}" data-device-id="${
    device.id
  }" style="top:${top}px; height:${height}px; --type-color:var(--type-${device.type})">
      <div class="device-header">
        <span class="device-name device-handle" draggable="true" title="Ziehen zum Verschieben, Klick zum Bearbeiten">${escapeHtml(
          device.name
        )}</span>
        <span class="device-type">${TYPE_LABELS[device.type] || device.type}${device.poe ? " · PoE" : ""}${
    device.power_source ? " · " + escapeHtml(device.power_source) : ""
  }</span>
        ${
          device.inventory
            ? `<span class="device-ip" title="${escapeHtml(inventoryTitle(device.inventory))}">${escapeHtml(
                device.inventory.ip_adresse || "ohne IP"
              )}</span>
               <a class="device-know-link device-inv-link" href="#/kunden/${rack.customer_id}/geraete/${
                device.inventory.id
              }" title="Inventar öffnen">INV</a>`
            : ""
        }
        ${
          device.know_url
            ? `<a class="device-know-link" href="${escapeHtml(
                device.know_url
              )}" target="_blank" rel="noopener noreferrer" title="In der Wissensdatenbank öffnen">KB</a>`
            : ""
        }
        <button type="button" class="device-more-btn no-print" data-device-id="${
          device.id
        }" aria-label="Weitere Aktionen für dieses Gerät" title="Weitere Aktionen"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="12" r="1"></circle><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle></svg></button>
      </div>
      ${
        device.ports.length > 0
          ? `<div class="port-area">
               <div class="port-rows">${rj45Html}</div>
               ${sfpHtml ? `<div class="port-divider"></div><div class="port-rows">${sfpHtml}</div>` : ""}
             </div>`
          : ""
      }
    </div>
  `;
}

async function onPortClick(portId, rack, devices, connections, templates) {
  const rackId = rack.id;
  const found = findPort(devices, portId);
  if (!found) return;
  const existingConn = connectionForPort(connections, portId);

  if (existingConn) {
    const otherId = existingConn.port_a_id === portId ? existingConn.port_b_id : existingConn.port_a_id;
    const other = findPort(devices, otherId);
    // Steht das andere Ende in einem anderen Schrank, kennt `devices` es nicht — der Name kommt
    // dann aus dem Gegenstellen-Index (Spec §5.3), nicht mehr als „anderer Schrank".
    const peer = rackPeerFor(portId) || {};
    const otherText = other
      ? `${escapeHtml(other.device.name)}, Port ${other.port.port_number}`
      : escapeHtml(rackPeerText(portId) || "anderer Schrank");
    const otherLabel = other ? other.port.label || "" : peer.label || "";
    // Beide Seiten sind beschriftbar (Spec §5.2) — auch die in einem anderen Schrank: deren
    // Port-Kennung steht im Gegenstellen-Index.
    const otherPort = other ? other.port.id : peer.id || null;
    openDialog(`
      <h2>Verbindung</h2>
      <p class="conn-peer">${escapeHtml(found.device.name)}, Port ${found.port.port_number}
        →
        ${otherText}</p>
      ${
        existingConn.trunk
          ? `<p class="muted">Trunk · native VLAN ${existingConn.vlan || "—"}${
              existingConn.tagged_vlans ? " · getaggt " + escapeHtml(existingConn.tagged_vlans) : ""
            }</p>`
          : existingConn.vlan
          ? `<p class="muted">VLAN ${existingConn.vlan}</p>`
          : ""
      }
      ${existingConn.speed ? `<p class="muted">${escapeHtml(existingConn.speed)}</p>` : ""}
      ${existingConn.cable_type ? `<p class="muted">Kabel: ${escapeHtml(existingConn.cable_type)}</p>` : ""}
      ${existingConn.note ? `<p class="muted">${escapeHtml(existingConn.note)}</p>` : ""}
      <hr>
      <h3>Beschriftung</h3>
      ${rackPortLabelFieldHtml(
        "pl-a",
        `Diese Seite (Port ${found.port.port_number})`,
        found.port.label || "",
        meState.canWrite
      )}
      ${
        otherPort
          ? rackPortLabelFieldHtml(
              "pl-b",
              other
                ? `Gegenstelle (Port ${other.port.port_number})`
                : `Gegenstelle (${peer.rack} / ${peer.device}, Port ${peer.port})`,
              otherLabel,
              meState.canWrite
            )
          : ""
      }
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="p-close">Schließen</button>
        ${meState.canWrite ? `<button type="button" class="btn btn-danger" id="p-disconnect">Trennen</button>` : ""}
      </div>
    `);
    // Eine gespeicherte Beschriftung muss danach am Port stehen, nicht erst nach einem
    // Seitenwechsel — deshalb beim Schließen neu laden, aber nur dann.
    let labelChanged = false;
    const markChanged = () => {
      labelChanged = true;
    };
    wireRackPortLabelField("pl-a", found.port.id, markChanged);
    if (otherPort) wireRackPortLabelField("pl-b", otherPort, markChanged);
    document.getElementById("p-close").addEventListener("click", () => {
      closeDialog();
      if (labelChanged) renderRackEditor(rackId);
    });
    document.getElementById("p-disconnect")?.addEventListener("click", async () => {
      try {
        await api(`/api/connections/${existingConn.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      closeDialog();
      showTrashToast("Verbindung getrennt — sie liegt 30 Tage im Papierkorb (Werkzeuge › Papierkorb)");
      renderRackEditor(rackId);
    });
    return;
  }

  // Freier Port, noch nichts vorgemerkt: der Klick markiert ihn direkt als Startpunkt — keine
  // Rückfrage mehr davor (Nutzerwunsch 2026-09-23: „beim ersten Klick auf den ersten Port kommt
  // eine Beschriftungsabfrage — die kann weg, die kommt ja am Ende schon"). Die Beschriftung steht
  // jetzt im Abschlussdialog (openCreateConnectionDialog), zusammen mit „Gegenstelle in anderem
  // Schrank", die aus dem Hinweisstreifen erreichbar ist, solange ein Port vorgemerkt ist.
  if (pendingPortId === null) {
    if (!meState.canWrite) return; // nur zum Ansehen da — der Titel zeigt die Beschriftung schon
    pendingPortId = portId;
    renderRackView(rack, devices, connections, templates);
    return;
  }
  if (pendingPortId === portId) {
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
    return;
  }

  const wasPending = pendingPortId;
  pendingPortId = null;
  openCreateConnectionDialog(rack, devices, connections, templates, wasPending, portId, "");
}

// Der Dialog „Verbindung anlegen" — seit Runde 3 eine eigene Funktion, weil ihn zwei Wege
// erreichen: zwei Klicks im selben Schrank (wie bisher) und die Kaskade „Gegenstelle in anderem
// Schrank". `bText` ist gesetzt, wenn die Gegenstelle NICHT in diesem Schrank steht und deshalb
// nicht aus `devices` benannt werden kann.
function openCreateConnectionDialog(rack, devices, connections, templates, aId, bId, bText) {
  const aFound = findPort(devices, aId);
  const bFound = findPort(devices, bId);
  if (!aFound) return;

  openDialog(`
    <h2>Verbindung anlegen</h2>
    <p class="conn-peer">${escapeHtml(aFound.device.name)}, Port ${aFound.port.port_number}
      →
      ${bFound ? `${escapeHtml(bFound.device.name)}, Port ${bFound.port.port_number}` : escapeHtml(bText || "anderer Schrank")}</p>
    <form id="conn-form">
      <div class="checkbox-row">
        <input id="conn-trunk" name="trunk" type="checkbox">
        <label for="conn-trunk">Trunk (mehrere VLANs)</label>
      </div>
      <label for="conn-vlan" id="conn-vlan-label">VLAN <span class="muted">(optional)</span></label>
      <input id="conn-vlan" name="vlan" type="number" min="1" max="4094" list="conn-vlan-datalist">
      <datalist id="conn-vlan-datalist">
        ${rackVlansCache
          .map((v) => `<option value="${escapeHtml(v.vlan_id)}">${escapeHtml(v.vlan_id)}${v.name ? " – " + escapeHtml(v.name) : ""}</option>`)
          .join("")}
      </datalist>
      <div id="conn-tagged-row" class="hidden">
        <label for="conn-tagged">Getaggte VLANs <span class="muted">(kommagetrennt, optional)</span></label>
        <input id="conn-tagged" name="tagged_vlans" type="text" placeholder="z.B. 10,20,30">
        ${
          rackVlansCache.length > 0
            ? `<p class="mt-1 mb-0 mx-0 text-xs muted">Angelegte VLANs: ${rackVlansCache
                .map((v) => `${escapeHtml(v.vlan_id)}${v.name ? " (" + escapeHtml(v.name) + ")" : ""}`)
                .join(", ")}</p>`
            : ""
        }
      </div>
      <label for="conn-speed">Geschwindigkeit <span class="muted">(optional)</span></label>
      <select id="conn-speed" name="speed">${selectOptions(SPEED_OPTIONS)}</select>
      <label for="conn-cable">Kabeltyp <span class="muted">(optional)</span></label>
      <select id="conn-cable" name="cable_type">${selectOptions(CABLE_TYPES, "Cat7")}</select>
      <label for="conn-note">Notiz <span class="muted">(optional)</span></label>
      <input id="conn-note" name="note" type="text" placeholder="z.B. Access Point Flur 2">
      <div id="conn-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="conn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Verbinden</button>
      </div>
    </form>
    ${
      meState.canWrite
        ? `<hr>
    <h3>Beschriftung</h3>
    ${rackPortLabelFieldHtml("cl-a", `Diese Seite (Port ${aFound.port.port_number})`, aFound.port.label || "", true)}
    ${rackPortLabelFieldHtml(
      "cl-b",
      bFound ? `Gegenstelle (Port ${bFound.port.port_number})` : "Gegenstelle",
      bFound ? bFound.port.label || "" : "",
      true
    )}`
        : ""
    }
  `);
  // Wie beim Dialog eines schon belegten Ports: eine unabhängig gespeicherte Beschriftung muss bei
  // „Abbrechen" trotzdem sichtbar werden — dafür reicht ein Re-Render mit den alten `devices` aus
  // dem Closure nicht, es braucht den vollen Neuladen (renderRackEditor).
  let labelChanged = false;
  const markLabelChanged = () => {
    labelChanged = true;
  };
  if (meState.canWrite) {
    // Unabhängig vom Verbinden-Formular speicherbar (eigener Knopf je Seite) — wie im
    // Verbindungsdialog eines schon belegten Ports. So kommt die Beschriftung wirklich am Ende
    // des Anlegens, statt vorher als eigene Abfrage zu stehen (Nutzerwunsch 2026-09-23).
    wireRackPortLabelField("cl-a", aId, markLabelChanged);
    wireRackPortLabelField("cl-b", bId, markLabelChanged);
  }
  const trunkCheckbox = document.getElementById("conn-trunk");
  const taggedRow = document.getElementById("conn-tagged-row");
  const vlanLabel = document.getElementById("conn-vlan-label");
  trunkCheckbox.addEventListener("change", () => {
    taggedRow.classList.toggle("hidden", !trunkCheckbox.checked);
    vlanLabel.innerHTML = trunkCheckbox.checked
      ? 'Native/Untagged VLAN <span class="muted">(optional)</span>'
      : 'VLAN <span class="muted">(optional)</span>';
  });
  document.getElementById("conn-cancel").addEventListener("click", () => {
    pendingPortId = null;
    closeDialog();
    if (labelChanged) renderRackEditor(rack.id);
    else renderRackView(rack, devices, connections, templates);
  });
  document.getElementById("conn-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      await api("/api/connections", {
        method: "POST",
        body: JSON.stringify({
          port_a_id: aId,
          port_b_id: bId,
          vlan: fd.get("vlan"),
          speed: fd.get("speed"),
          cable_type: fd.get("cable_type"),
          note: fd.get("note"),
          trunk: fd.get("trunk") === "on",
          tagged_vlans: fd.get("tagged_vlans"),
        }),
      });
      pendingPortId = null;
      closeDialog();
      renderRackEditor(rack.id);
    } catch (err) {
      document.getElementById("conn-error").textContent = err.message;
    }
  });
}

function nextFreeSlot(devices, heightU, rackHeight) {
  const occupied = devices.map((d) => [d.position_u, d.position_u + d.height_u - 1]).sort((a, b) => a[0] - b[0]);
  let candidate = 1;
  for (const [start, end] of occupied) {
    if (candidate + heightU - 1 < start) break;
    candidate = Math.max(candidate, end + 1);
  }
  return candidate + heightU - 1 <= rackHeight ? candidate : "";
}

function openAddDeviceDialog(rack, devices, templates) {
  openDialog(`
    <h2>Gerät hinzufügen</h2>
    <form id="device-form">
      <label for="d-template">Aus Vorlage <span class="muted">(optional)</span></label>
      <select id="d-template">
        <option value="">— manuell eingeben —</option>
        ${templates.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("")}
      </select>
      <label for="d-name">Name</label>
      <input id="d-name" name="name" type="text" required autofocus placeholder="z.B. Switch Rack 1">
      <label for="d-type">Typ</label>
      <select id="d-type" name="type">${typeOptions("switch")}</select>
      <label for="d-height">Höhe (HE)</label>
      <input id="d-height" name="height_u" type="number" min="1" max="${rack.height_u}" value="1" required>
      <fieldset id="d-ports-fieldset" class="fieldset-plain">
        <label for="d-ports">Anzahl Ports (RJ45)</label>
        <input id="d-ports" name="port_count" type="number" min="0" max="96" value="24" required>
        <label for="d-sfp">Anzahl SFP/SFP+ Ports</label>
        <input id="d-sfp" name="sfp_port_count" type="number" min="0" max="16" value="0" required>
        <div class="checkbox-row">
          <input id="d-poe" name="poe" type="checkbox">
          <label for="d-poe">PoE</label>
        </div>
      </fieldset>
      <label for="d-position">Position (HE, von oben gezählt)</label>
      <input id="d-position" name="position_u" type="number" min="1" max="${rack.height_u}" required>
      <div class="hint">Vorschlag: erster freier Platz wird automatisch vorbelegt.</div>
      <div id="d-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="d-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Hinzufügen</button>
      </div>
    </form>
  `);

  const typeSelect = document.getElementById("d-type");
  const portsFieldset = document.getElementById("d-ports-fieldset");
  const heightInput = document.getElementById("d-height");
  const positionInput = document.getElementById("d-position");
  let positionManuallyEdited = false;
  let heightManuallyEdited = false;

  function updateSuggestedPosition() {
    if (positionManuallyEdited) return;
    const h = parseInt(heightInput.value, 10) || 1;
    positionInput.value = nextFreeSlot(devices, h, rack.height_u);
  }
  heightInput.addEventListener("input", () => {
    heightManuallyEdited = true;
    updateSuggestedPosition();
  });
  positionInput.addEventListener("input", () => {
    positionManuallyEdited = true;
  });
  updateSuggestedPosition();

  typeSelect.addEventListener("change", () => {
    togglePortlessFields(typeSelect, portsFieldset);
    // A type carries a typical HE height (a server usually isn't 1U) — suggest it, but never
    // fight a height the user already typed themselves.
    if (!heightManuallyEdited) {
      heightInput.value = TYPE_DEFAULT_HEIGHT[typeSelect.value] || 1;
      updateSuggestedPosition();
    }
  });
  togglePortlessFields(typeSelect, portsFieldset);

  document.getElementById("d-template").addEventListener("change", (ev) => {
    const t = templates.find((t) => String(t.id) === ev.target.value);
    if (!t) return;
    document.getElementById("d-name").value = t.name;
    typeSelect.value = t.type;
    document.getElementById("d-height").value = t.height_u;
    document.getElementById("d-ports").value = t.port_count;
    document.getElementById("d-sfp").value = t.sfp_port_count;
    document.getElementById("d-poe").checked = t.poe;
    togglePortlessFields(typeSelect, portsFieldset);
    updateSuggestedPosition();
  });

  document.getElementById("d-cancel").addEventListener("click", closeDialog);
  document.getElementById("device-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const portless = PORTLESS_TYPES.includes(typeSelect.value);
    try {
      await api(`/api/racks/${rack.id}/devices`, {
        method: "POST",
        body: JSON.stringify({
          name: fd.get("name"),
          type: fd.get("type"),
          height_u: fd.get("height_u"),
          port_count: portless ? 0 : fd.get("port_count"),
          sfp_port_count: portless ? 0 : fd.get("sfp_port_count"),
          poe: fd.get("poe") === "on",
          position_u: fd.get("position_u"),
        }),
      });
      closeDialog();
      renderRackEditor(rack.id);
    } catch (err) {
      document.getElementById("d-error").textContent = err.message;
    }
  });
}

// --- Geräte-Vorlagen ---
async function renderTemplates() {
  setHeaderPath("Geräte-Vorlagen");
  view.innerHTML = loadingHtml("Lädt Geräte-Vorlagen...");
  const { templates } = await api("/api/device-templates");
  view.innerHTML = `
    <div class="view-header">
      <h1>Geräte-Vorlagen</h1>
      <button class="btn btn-primary" id="new-template-btn">+ Neue Vorlage</button>
    </div>
    <p class="muted">Wiederverwendbare Hardware-Presets, damit das Hinzufügen eines Geräts im Schrank nur ein Klick ist.</p>
    <div class="list">
      ${
        templates.length === 0
          ? `<p class="muted">Noch keine Vorlagen angelegt.</p>`
          : templates
              .map(
                (t) => `
        <div class="list-row">
          <div>
            <div class="name">${escapeHtml(t.name)}</div>
            <div class="meta">${TYPE_LABELS[t.type] || t.type} · ${t.height_u} HE · ${t.port_count} Ports${
                  t.sfp_port_count ? " + " + t.sfp_port_count + " SFP" : ""
                }${t.poe ? " · PoE" : ""}</div>
          </div>
          <div class="actions">
            <button class="btn btn-danger" data-id="${t.id}">Löschen</button>
          </div>
        </div>
      `
              )
              .join("")
      }
    </div>
  `;
  view.querySelectorAll("[data-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Vorlage wirklich löschen?")) return;
      await api(`/api/device-templates/${btn.dataset.id}`, { method: "DELETE" });
      renderTemplates();
    });
  });
  document.getElementById("new-template-btn").addEventListener("click", () => {
    openDialog(`
      <h2>Neue Vorlage</h2>
      <form id="template-form">
        <label for="t-name">Name</label>
        <input id="t-name" name="name" type="text" required autofocus placeholder="z.B. Switch 48-Port PoE">
        <label for="t-type">Typ</label>
        <select id="t-type" name="type">${typeOptions("switch")}</select>
        <label for="t-height">Höhe (HE)</label>
        <input id="t-height" name="height_u" type="number" min="1" max="20" value="1" required>
        <fieldset id="t-ports-fieldset" class="fieldset-plain">
          <label for="t-ports">Anzahl Ports (RJ45)</label>
          <input id="t-ports" name="port_count" type="number" min="0" max="96" value="48" required>
          <label for="t-sfp">Anzahl SFP/SFP+ Ports</label>
          <input id="t-sfp" name="sfp_port_count" type="number" min="0" max="16" value="4" required>
          <div class="checkbox-row">
            <input id="t-poe" name="poe" type="checkbox">
            <label for="t-poe">PoE</label>
          </div>
        </fieldset>
        <div id="t-error" class="field-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="t-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary">Anlegen</button>
        </div>
      </form>
    `);
    const typeSelect = document.getElementById("t-type");
    const portsFieldset = document.getElementById("t-ports-fieldset");
    const heightInput = document.getElementById("t-height");
    let heightManuallyEdited = false;
    heightInput.addEventListener("input", () => {
      heightManuallyEdited = true;
    });
    typeSelect.addEventListener("change", () => {
      togglePortlessFields(typeSelect, portsFieldset);
      if (!heightManuallyEdited) heightInput.value = TYPE_DEFAULT_HEIGHT[typeSelect.value] || 1;
    });
    togglePortlessFields(typeSelect, portsFieldset);

    document.getElementById("t-cancel").addEventListener("click", closeDialog);
    document.getElementById("template-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const portless = PORTLESS_TYPES.includes(typeSelect.value);
      try {
        await api("/api/device-templates", {
          method: "POST",
          body: JSON.stringify({
            name: fd.get("name"),
            type: fd.get("type"),
            height_u: fd.get("height_u"),
            port_count: portless ? 0 : fd.get("port_count"),
            sfp_port_count: portless ? 0 : fd.get("sfp_port_count"),
            poe: fd.get("poe") === "on",
          }),
        });
        closeDialog();
        renderTemplates();
      } catch (err) {
        document.getElementById("t-error").textContent = err.message;
      }
    });
  });
}

// --- Verbindungs-Tabelle ---
// IT-Doku › Netzwerk (Task 4, Navigations-Umbau Welle 1, 2026-09-28): eingebettet als Abschnitt
// statt eigener Seite (`opts.embedded`) — Kopf, Krümel und Werkzeuge-Menü kommen dann vom Rahmen
// der IT-Dokumentation, nur die Tabelle selbst zeichnet hierher. Die eigene Seite (`#/verbindungen`
// existiert nicht mehr, legacyRedirect leitet um) bleibt als Funktion für den eingebetteten Fall.
// Verbindungen: nur noch als Abschnitt in IT-Doku › Netzwerk (Review Welle 2 M12: die eigene Seite
// mit Kopf hatte keinen Aufrufer mehr).
async function renderConnections(customerId, opts = {}) {
  const container = opts.container || view;
  const [{ customer }, { connections }] = await Promise.all([
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/connections`),
  ]);
  container.innerHTML = `
    <div class="cluster no-print mb-2">
      <button type="button" class="btn btn-ghost btn-sm" id="conn-csv-btn">CSV herunterladen</button>
      <button type="button" class="btn btn-ghost btn-sm" id="conn-print-btn">Drucken</button>
    </div>
    <input id="conn-search" class="page-search-input no-print" type="text" placeholder="Suche nach Schrank, Gerät, Notiz...">
    <div class="print-only-head">${escapeHtml(customer.name)} · Kabelliste · Stand ${new Date().toLocaleDateString(
    "de-DE"
  )}</div>
    ${
      connections.length === 0
        ? `<p class="muted">Noch keine Verbindungen dokumentiert.</p>`
        : `<div class="table-wrap"><table class="data-table" id="data-table">
      <thead><tr>
        <th>Schrank A</th><th>Gerät A</th><th>Port A</th><th>Beschriftung A</th>
        <th>Schrank B</th><th>Gerät B</th><th>Port B</th><th>Beschriftung B</th>
        <th>VLAN</th><th>Geschw.</th><th>Kabel</th><th>Notiz</th>
      </tr></thead>
      <tbody>
        ${connections
          .map(
            (c) => `
          <tr>
            <td>${escapeHtml(c.rack_a_name)}</td>
            <td>${escapeHtml(c.device_a_name)}</td>
            <td class="mono">${c.port_a_number}</td>
            <td>${escapeHtml(c.port_a_label || "")}</td>
            <td>${escapeHtml(c.rack_b_name)}</td>
            <td>${escapeHtml(c.device_b_name)}</td>
            <td class="mono">${c.port_b_number}</td>
            <td>${escapeHtml(c.port_b_label || "")}</td>
            <td>${
              c.trunk
                ? `<span class="vlan-tag">Trunk ${c.vlan || "—"}</span>${
                    c.tagged_vlans ? `<div class="mt-1 meta">getaggt: ${escapeHtml(c.tagged_vlans)}</div>` : ""
                  }`
                : c.vlan
                ? `<span class="vlan-tag">${c.vlan}</span>`
                : ""
            }</td>
            <td>${escapeHtml(c.speed || "")}</td>
            <td>${escapeHtml(c.cable_type || "")}</td>
            <td>${escapeHtml(c.note || "")}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
  `;
  const search = document.getElementById("conn-search");
  const table = document.getElementById("data-table");
  const csvBtn = document.getElementById("conn-csv-btn");
  // Die Suche blendet Zeilen aus (display:none), und genau die fehlen dann auch auf dem Papier.
  // Die CSV nimmt deshalb dieselben Zeilen: zwei Knöpfe nebeneinander dürfen nicht zwei
  // verschiedene Datenmengen liefern. Solange gefiltert wird, sagt der Knopf das dazu.
  function visibleConnections() {
    if (!table) return connections;
    const rows = Array.from(table.querySelectorAll("tbody tr"));
    return connections.filter((c, i) => rows[i] && rows[i].style.display !== "none");
  }
  if (search && table) {
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      table.querySelectorAll("tbody tr").forEach((tr) => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? "" : "none";
      });
      csvBtn.textContent = q ? "CSV (gefilterte Zeilen)" : "CSV herunterladen";
    });
  }
  // CSV aus den schon geladenen Zeilen, Druck über das Druck-CSS der Tabelle (Spec §5.6).
  csvBtn.addEventListener("click", () => {
    downloadConnectionsCsv(customer.name, visibleConnections());
  });
  document.getElementById("conn-print-btn").addEventListener("click", () => window.print());
}

// --- Kunden-IT-Dokumentation ---
// Fields with an "options" array render as a <select> (see renderNetworkOverviewSection) instead
// of a plain text input — the admin picks from the customer's real short list instead of retyping
// free text that then never matches itself between customers. "linkField" pairs a field with a
// second URL column (see safeUrl in server.js) rendered as a "Link öffnen" input beside it.
const NETWORK_OVERVIEW_LAYOUT = [
  { name: "oeffentliche_ip", label: "Öffentliche IP", group: "network" },
  { name: "ip_adressbereich", label: "IP-Adressbereich", group: "network" },
  { name: "dhcp_bereich", label: "DHCP-Bereich", group: "network" },
  { name: "dns", label: "DNS", group: "network" },
  { name: "gateway", label: "Gateway", group: "network" },
  { name: "domaene", label: "Domäne", group: "domain" },
  { name: "domaenen_admin", label: "Domänen-Admin", group: "domain" },
  { name: "domaenen_admin_passwort", label: "Domänen-Admin-Passwort", sensitive: true, group: "domain" },
  { name: "telefonanlage", label: "Telefonanlage", group: "systems", options: ["", "Mitel", "3CX"], linkField: "telefonanlage_link" },
  { name: "mailsystem", label: "Mailsystem", group: "systems", options: ["", "Exchange on prem", "Online Exchange", "POP/IMAP"] },
  { name: "azure_connect", label: "Azure Connect", group: "systems", options: ["", "Ja", "Nein"] },
  { name: "backup", label: "Backup", group: "systems" },
  { name: "managed_service", label: "Managed Service", group: "systems", options: ["", "Level 1", "Level 2", "Level 3"] },
  { name: "cloud_bundle", label: "Cloud-Bundle", group: "systems" },
];

const NETWORK_OVERVIEW_GROUPS = [
  { key: "network", label: "Netzwerk" },
  { key: "domain", label: "Domäne" },
  { key: "systems", label: "Systeme & Dienste" },
];

// Not in RECORD_TYPES (that array drives the IT-Dokumentation tab bar/print export automatically)
// — VLANs moved to their own page, reached via a button on the Schränke page instead of a Doku
// tab (2026-09-15), but still uses the same generic renderRecordListSection/openRecordDialog
// machinery every other record type uses, used by the VLAN fold of IT-Doku › Netzwerk.
const VLAN_RECORD_TYPE = {
  key: "vlans",
  tabLabel: "VLANs",
  entityLabel: "VLAN",
  nameField: "vlan_id",
  fields: [
    { name: "vlan_id", label: "VLAN-ID", type: "number" },
    { name: "name", label: "Name / Zweck" },
    { name: "bemerkung", label: "Bemerkung", clamp: true },
  ],
};

// Kategorie eines Zugangs (Migration 021). Die gespeicherten Werte sind englisch/klein — die
// Beschriftung daneben ist das, was auf dem Bildschirm steht, in der Spalte wie im Filter wie im
// Dialog. Reihenfolge ist die des Auswahlfelds.
const ACCESS_KATEGORIE_OPTIONS = [
  { value: "provider", label: "Provider" },
  { value: "anwendung", label: "Anwendung" },
  { value: "portal", label: "Portal" },
  { value: "sonstiges", label: "Sonstiges" },
];
const ACCESS_KATEGORIE_LABELS = Object.fromEntries(ACCESS_KATEGORIE_OPTIONS.map((o) => [o.value, o.label]));

const RECORD_TYPES = [
  {
    key: "general-devices",
    tabLabel: "Geräte",
    entityLabel: "Gerät",
    nameField: "name",
    // Entity type in tag_assignments (see server.js) — presence of this key is what switches on the
    // whole tag UI for a record type: badge column, filter chips, tag field in the dialog, bulk tagging.
    taggable: "general_device",
    // Chip filters above the list, in addition to the free-text search. "field" is filtered against
    // the row's own stored value; "tags" against the row's tag list.
    chipFilters: [
      { key: "geraetetyp", kind: "field", field: "geraetetyp", label: "Gerätetyp" },
      { key: "location", kind: "location", field: "location_id", label: "Standort" },
      { key: "tags", kind: "tags", label: "Tags" },
    ],
    // Grouped in the add/edit dialog (see openRecordDialog) — 10 flat fields in one modal read as
    // an undifferentiated wall of inputs, same reasoning as NETWORK_OVERVIEW_LAYOUT's groups.
    fieldGroups: [
      { key: "identity", label: "Identität" },
      { key: "access", label: "Zugang" },
      { key: "system", label: "System & Notizen" },
    ],
    fields: [
      { name: "name", label: "Name", group: "identity" },
      { name: "ip_adresse", label: "IP-Adresse", group: "identity" },
      { name: "geraetetyp", label: "Gerätetyp", group: "identity" },
      // The real Standort (2026-09-15): a dropdown of the customer's Standorte, which is what the
      // Kunden-Dashboard counts by. The free-text field below it keeps whatever an import wrote
      // (RMM exports carry their own Standort string) as provenance, in the "⋯" popover — same
      // structured-link-plus-raw-original split as Benutzer' "Gerät" vs "Server/Gerät".
      { name: "location_id", label: "Standort", type: "location-select", group: "identity" },
      { name: "mac_adresse", label: "MAC-Adresse", group: "identity", compact: true },
      { name: "standort", label: "Standort (Freitext, aus Import)", group: "access", compact: true },
      { name: "username", label: "Benutzername", group: "access" },
      { name: "passwort", label: "Passwort", sensitive: true, group: "access" },
      { name: "os", label: "Betriebssystem", clamp: true, group: "system", compact: true },
      // Geräteakte (Paket T2, 2026-09-24): Migration 032. Kein "expires"/Ablauf-Digest — die
      // Geräteakte und ihre Liste werten die Spalte selbst aus (device-file-ui.js), ein
      // zusätzlicher Fristen-Eintrag dafür wäre ein zweites System für dieselbe Frage.
      { name: "warranty_until", label: "Garantie bis", type: "date", group: "system", compact: true },
      { name: "bemerkungen", label: "Bemerkungen", clamp: true, group: "system", compact: true },
      { name: "linked_device_id", label: "Verknüpftes Rack-Gerät", type: "device-select", group: "system", compact: true },
    ],
  },
  {
    key: "users",
    tabLabel: "Benutzer",
    entityLabel: "Benutzer",
    nameField: "benutzer",
    // Es gibt genau EIN Gerätefeld: die Auswahl. Der Freitext daneben ("Gerät" aus dem Import) war
    // zweimal dasselbe in den Augen jedes Betrachters und wurde zuverlässig für einen Fehler
    // gehalten — er ist jetzt `hidden`: die Spalte, die "⋯"-Übersicht und der Dialog kennen ihn
    // nicht mehr. In der Datenbank bleibt er stehen und wird von den Importen weiter befüllt, weil
    // die automatische Verknüpfung (autoLinkGeneralDevice) genau diesen Text braucht, um ein
    // importiertes "PC-Buero1" dem dokumentierten Gerät zuzuordnen.
    // Tags seit Runde 3 (Spec §4.2): derselbe entity_type wie in TAGGABLE_TYPES (server.js), damit
    // Spalte, Filter-Chip, Dialogfeld und Sammel-Vergabe automatisch dieselben sind wie bei Geräten.
    taggable: "it_user",
    chipFilters: [{ key: "tags", kind: "tags", label: "Tags" }],
    fields: [
      { name: "benutzer", label: "Benutzer" },
      { name: "passwort", label: "Passwort", sensitive: true },
      { name: "email", label: "E-Mail", compact: true },
      { name: "geraet", label: "Gerät (Freitext, aus Import)", hidden: true },
      { name: "sonstiges", label: "Sonstiges", clamp: true, compact: true },
      { name: "linked_general_device_id", label: "Gerät", type: "general-device-select" },
    ],
  },
  {
    key: "access-credentials",
    // Seit Runde 3 (Migration 021) ist das der EINE Ort für alles, wofür es Zugangsdaten gibt —
    // der frühere Reiter „Provider" ist darin aufgegangen und steckt jetzt in der Kategorie.
    tabLabel: "Zugänge",
    entityLabel: "Zugang",
    nameField: "anwendung",
    // Tags seit Runde 3 (Spec §4.2), siehe Benutzer oben.
    taggable: "access_credential",
    chipFilters: [
      { key: "kategorie", kind: "field", field: "kategorie", label: "Kategorie", labels: ACCESS_KATEGORIE_LABELS },
      { key: "tags", kind: "tags", label: "Tags" },
    ],
    fields: [
      { name: "anwendung", label: "Anwendung" },
      {
        name: "kategorie",
        label: "Kategorie",
        type: "select",
        options: ACCESS_KATEGORIE_OPTIONS,
        // Die Datenbank hat denselben Standardwert (CHECK-Bedingung in 021) — hier steht er, damit
        // ein neuer Eintrag schon im Dialog auf „Anwendung" steht statt auf einem leeren Feld.
        default: "anwendung",
      },
      // `link`: in der Liste ein klickbarer Link (neuer Tab), s. externalLinkHtml.
      { name: "portal", label: "Portal / URL", link: true },
      { name: "benutzer", label: "Benutzer" },
      { name: "passwort", label: "Passwort", sensitive: true },
      { name: "kundennummer", label: "Kundennummer", compact: true },
      // Erneuerungs-Erinnerung (2026-09-21): server.js setzt last_rotated_at automatisch, sobald
      // dieses Speichern ein neues Passwort enthält — GET /api/ablauf sammelt die Fälligkeit
      // (letzte Rotation bzw. Anlage + dieses Intervall) für #/datenpflege/fristen ein.
      { name: "rotation_interval_days", label: "Erneuerung alle n Tage", type: "number", compact: true },
      { name: "bemerkung", label: "Bemerkung", clamp: true },
    ],
  },
  {
    key: "licenses",
    tabLabel: "Lizenzen",
    // Der Reiter heißt „Lizenzen & Verträge", weil unter der Lizenztabelle der Abschnitt
    // „Verträge & Dienste" (die Assets) steht. Überall sonst — Suchfeld, Leerzustand, Druckansicht
    // — bleibt es bei „Lizenzen": dort geht es nur um diese eine Tabelle.
    navLabel: "Lizenzen & Verträge",
    entityLabel: "Lizenz",
    nameField: "produkt",
    taggable: "license",
    chipFilters: [{ key: "tags", kind: "tags", label: "Tags" }],
    fields: [
      { name: "produkt", label: "Produkt" },
      { name: "lizenz", label: "Lizenz / Key" },
      { name: "ablaufdatum", label: "Läuft ab am", type: "date" },
      { name: "sonstiges", label: "Sonstiges" },
      { name: "installiert_auf", label: "Installiert auf" },
      { name: "bemerkung_user_passwort", label: "Bemerkung (Benutzer/Passwort)", sensitive: true },
    ],
  },
];

// Freitext aus „Portal / URL" als Link: „portal.azure.com" wird zu https://portal.azure.com.
// Nur http(s) — alles andere (Leerzeichen, Notizen, javascript:) bleibt reiner Text.
function externalHref(value) {
  const v = String(value || "").trim();
  if (!v || /\s/.test(v)) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v.replace(/^\/+/, "")}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (!u.hostname.includes(".") && u.hostname !== "localhost" && !/^\[/.test(u.hostname)) return "";
    return u.href;
  } catch {
    return "";
  }
}
function externalLinkHtml(value) {
  const href = externalHref(value);
  const text = escapeHtml(value || "");
  return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(href)}">${text}</a>` : text;
}

function formatDateDe(dateStr) {
  if (!dateStr) return "";
  return new Date(dateStr).toLocaleDateString("de-DE");
}

// Same day-based severity coloring convention lookup.emha.app uses for SSL-Zertifikat expiry.
function expiryClass(dateStr) {
  if (!dateStr) return "";
  const days = Math.round((new Date(dateStr).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  if (days <= 14) return "status-fail";
  if (days <= 30) return "status-warn";
  return "";
}

// Keyword match against the same --type-* identity colors the rack/Patchfeld view already uses
// per device type — extends that color language to the flat Geräte-list table (free-text
// Gerätetyp field, not the rack's fixed enum, so this is a best-effort keyword guess purely for
// the color dot, never used to change or validate the stored value).
function deviceTypeColorVar(typeText) {
  const t = (typeText || "").toLowerCase();
  if (!t) return "";
  if (t.includes("firewall")) return "--type-firewall";
  if (t.includes("switch")) return "--type-switch";
  if (t.includes("router")) return "--type-router";
  if (t.includes("usv")) return "--type-ups";
  if (t.includes("patchfeld") || t.includes("patch panel")) return "--type-patchpanel";
  if (t.includes("server")) return "--type-server";
  return "--type-other";
}

let itDokuActiveTab = "network-overview";
// Which Standort's Netzwerkübersicht is showing — only meaningful while itDokuActiveTab is
// "network-overview" (every other tab's data is still customer-wide, see the Standorte plan).
// Reset in renderItDoku on every navigation to the page, from the ?location= query param or the
// customer's first location.
let itDokuActiveLocationId = null;
// `?open=<id>` aus einem Suchtreffer oder einer Verknüpfung: nach dem Zeichnen der Liste geht der
// Bearbeiten-Dialog genau dieses Datensatzes auf. Ebenfalls einmalig.
let itDokuOpenRecordId = null;

// Alte Reiterschlüssel auf die heutigen. Ein Lesezeichen, ein Suchergebnis und jede gespeicherte
// URL aus der Zeit davor sollen weiter dort landen, wo der Inhalt heute steht — siehe Spec §4.1.
// `netzwerk`/`dokumente` kommen seit dem Navigations-Umbau (Task 1, nav-map.js legacyRedirect) von
// den alten Adressen `/vlans`, `/verbindungen`, `/netzwerkplan`, `/dokumente` dazu. `assets` zeigte
// vor Task 4 auf den Lizenzen-Reiter (Migration 021 hatte Assets dort untergebracht) — jetzt gibt es
// wieder einen eigenen Reiter, der Alias entfällt.
// Review M4: auch die deutschen Schlüssel aus dokuNav.IT_DOKU_SECTIONS (standorte/benutzer/zugaenge/lizenzen).
const IT_DOKU_TAB_ALIASES = { providers: "access-credentials", notes: "documents", netzwerk: "network-overview", dokumente: "documents", standorte: "racks", benutzer: "users", zugaenge: "access-credentials", lizenzen: "licenses" };
// Task 4 (Navigations-Umbau Welle 1, 2026-09-28): Microsoft 365 und Assets waren Unterabschnitte
// von Benutzer bzw. Lizenzen (Migration 021) — jetzt eigene Reiter (dieselben Bausteine,
// window.dokuM365.mountUsers/mountLicenses bzw. renderAssetsSection, nur an einem eigenen Ort).
function itDokuTabKeys() {
  // D2 (Abschluss-Fixrunde): „general-devices" gehört zu Kunde › Geräte (eine Liste mit Anlegen, Import und Sammelaktionen), nicht mehr hierher.
  return ["network-overview", ...RECORD_TYPES.map((rt) => rt.key).filter((k) => k !== "general-devices"), "m365", "assets", "documents", "racks"];
}

async function renderItDoku(customerId, initialTab, initialLocationId, initialOpenId, initialGeraet) {
  view.innerHTML = loadingHtml("Lädt IT-Dokumentation...");
  const { customer, locations } = await api(`/api/customers/${customerId}`);
  // Only overrides the (otherwise sticky-across-visits) active tab when a specific one was asked
  // for — e.g. a search result landing straight on "Zugänge" instead of Netzwerk-Übersicht.
  const wantedTab = IT_DOKU_TAB_ALIASES[initialTab] || initialTab;
  if (wantedTab && itDokuTabKeys().includes(wantedTab)) {
    itDokuActiveTab = wantedTab;
    // Fix-Runde 1 (I6): `open=plan|conn|vlan` (aus legacyRedirect, altes /netzwerkplan,
    // /verbindungen, /vlans) meint im Netzwerk-Reiter einen aufzuklappenden Abschnitt, nirgends
    // sonst einen Datensatz — die beiden Bedeutungen von `open` überschneiden sich nie: der
    // Netzwerk-Reiter kennt keine RECORD_TYPES-Liste, die itDokuOpenRecordId läse.
    if (wantedTab === "network-overview" && ["plan", "conn", "vlan"].includes(initialOpenId)) {
      itDokuFocusNetzFold = initialOpenId;
      itDokuFocusGeraet = initialGeraet || null;
      itDokuOpenRecordId = null;
    } else {
      itDokuOpenRecordId = initialOpenId || null;
      itDokuFocusNetzFold = null;
      itDokuFocusGeraet = null;
    }
  }
  const wantedLocationId = initialLocationId ? Number(initialLocationId) : null;
  if (wantedLocationId && locations.some((l) => l.id === wantedLocationId)) {
    itDokuActiveLocationId = wantedLocationId;
  } else if (!itDokuActiveLocationId || !locations.some((l) => l.id === itDokuActiveLocationId)) {
    itDokuActiveLocationId = locations[0]?.id || null;
  }
  setHeaderPath([customer.name, `#/kunden/${customerId}/it-doku`]);
  setShellCustomer(customer);
  // Kundenseite (Übersicht-Runde 2026-09-22): Brotkrume „Kunden / <Name>", H1 = Kundenname, rechts
  // EINE kontextabhängige Hauptaktion (setzt der gerade offene Reiter, siehe setItDokuTabActions)
  // und EIN Mehr-Menü. Vorher standen hier sechs Einzelknöpfe (Schränke, Verbindungen, Verlauf,
  // Fristen, Drucken, Werkzeuge) — die Schränke sind jetzt ein Reiter, der Rest steht im Menü.
  view.innerHTML = `
    <div class="view-header no-print">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <span aria-current="page">${escapeHtml(customer.name)}</span></div>
        <h1>${escapeHtml(customer.name)}${customer.number ? `<span class="muted kunde-kopf-nr">${escapeHtml(customer.number)}</span>` : ""}${
          customer.active === false ? ` <span class="status-fail kunde-kopf-nr"><span aria-hidden="true">–</span> inaktiv</span>` : ""
        }</h1>
      </div>
      <div class="cluster">
        <span id="itdoku-primary"></span>
        ${toolsMenuHtml(
          // Re-Review N2 (Welle 2): nur noch, was die IT-Doku selbst kann. Kundenweites (Bearbeiten,
          // Standort anlegen, Importieren, Alles exportieren, Notfallblatt, Module, Verlauf,
          // Löschen) steht einmal im Kundenkopf; Verbindungen/Netzwerkplan sind Abschnitte im
          // Reiter Netzwerk. Der Rahmen sortiert diese Einträge in das eine Menü des Kopfs ein.
          [
            { label: "Fristen dieses Kunden", href: `#/datenpflege/fristen?tage=90&kunde=${customerId}` },
            { label: "IP-Plan", id: "itdoku-ipplan-btn" },
            { label: "Checklisten (On-/Offboarding)", id: "itdoku-checklists-btn" },
            { label: "Drucken / Exportieren", id: "itdoku-print-btn" },
            { label: "Papierkorb", id: "itdoku-trash-btn" },
          ],
          { id: "itdoku-tools", slotId: "itdoku-tab-menu" }
        )}
      </div>
    </div>
    <div class="tabs no-print" id="itdoku-tabs" role="tablist" aria-label="Bereiche der Kundendokumentation"></div>
    <div class="no-print" id="itdoku-fristen"></div>
    <div class="no-print" id="itdoku-location-bar"></div>
    <div class="no-print" id="itdoku-content" role="tabpanel" aria-labelledby="itdoku-tab-${escapeHtml(itDokuActiveTab)}"></div>
    <div id="itdoku-print-area"></div>
  `;
  document.getElementById("itdoku-print-btn").addEventListener("click", () => printItDoku(customerId, customer.name, locations));
  wireToolsMenu("itdoku-tools");
  wireItDokuTrashMenu(customerId, locations);
  wireItDokuMoreMenu(customerId, customer, locations);
  // Die Fristen-Leiste lädt ihre eigene Zahl nach und darf dabei scheitern, ohne die Seite
  // mitzunehmen — sie ist ein Hinweis, keine Voraussetzung (fristen-ui.js).
  mountFristenBar(document.getElementById("itdoku-fristen"), customerId);
  drawItDoku(customerId, locations);
}

// „Papierkorb (n)" im Werkzeuge-Menü (Spec §4.2). Die Zahl wird beim Aufbau der Seite einmal geholt
// und danach bei JEDEM Öffnen des Menüs erneut: zwischendurch wird gelöscht und wiederhergestellt,
// ohne dass die Kopfzeile neu gezeichnet würde — eine nur einmal geholte Zahl wäre nach dem ersten
// Löschen falsch. Scheitert die Abfrage, bleibt schlicht „Papierkorb" stehen; der Eintrag selbst
// funktioniert weiter (der Dialog sagt dann selbst, was los ist).
function wireItDokuTrashMenu(customerId, locations) {
  const entry = document.getElementById("itdoku-trash-btn");
  if (!entry) return;
  async function refreshCount() {
    try {
      const n = await loadTrashCount(customerId);
      entry.textContent = `Papierkorb (${n})`;
    } catch {
      entry.textContent = "Papierkorb";
    }
  }
  document.getElementById("itdoku-tools-btn")?.addEventListener("click", () => {
    refreshCount();
  });
  entry.addEventListener("click", () => {
    openTrashDialog(customerId, {
      onRestored: () => {
        refreshCount();
        drawItDoku(customerId, locations);
      },
    });
  });
  refreshCount();
}

// --- Kundenseite: Kopf-Aktionen je Reiter (Übersicht-Runde 2026-09-22) --------------------------
//
// Der Kopf der Kundenseite trägt genau eine Hauptaktion, und die hängt am offenen Reiter („Gerät
// anlegen" im Reiter Geräte, „Schrank anlegen" im Reiter Schränke …). Dazu kommen die Werkzeuge
// dieses Reiters als eigene Gruppe OBEN im Mehr-Menü. Jeder Reiter meldet beides hier an; ein
// Reiterwechsel räumt vorher ab (drawItDoku ruft setItDokuTabActions(null)).
//
// `primary`/`items`: {label, id?, run?}. Mit `run` verdrahtet diese Funktion den Klick selbst;
// ohne `run` nur die `id` — dann hängt der Reiter seinen Klick wie bisher per getElementById an
// (so behält renderRecordListSection seine gesamte Verdrahtung unverändert).
const ITDOKU_ADD_LABELS = {
  "general-devices": "Gerät anlegen",
  users: "Benutzer anlegen",
  "access-credentials": "Zugang anlegen",
  licenses: "Lizenz anlegen",
};
// Der Reiter „Lizenzen & Verträge" trägt zwei Abschnitte (Lizenzen, Verträge & Dienste), die
// unabhängig voneinander laden. Deshalb sind die Menügruppen nach Schlüssel abgelegt: jeder
// Abschnitt setzt seine eigene Gruppe (`key`), ohne die des anderen zu überschreiben.
// setItDokuTabActions(null) räumt alles ab (Reiterwechsel). Ein Aufruf mit `primary` setzt die
// Hauptaktion; ohne `primary` bleibt die vorhandene stehen.
//
// Generation (Review P3): jeder Reiterwechsel zählt itDokuTabGeneration hoch. Ein Abschnitt merkt
// sich die Generation, BEVOR er lädt (itDokuTabToken()), und reicht sie als `token` mit. Kommt
// seine Antwort erst nach einem Reiterwechsel an, passt die Generation nicht mehr, und seine
// Aktionen landen NICHT im Menü des neuen Reiters. Ohne `token` (Aufrufer ausserhalb der
// Kundenseite) gilt der Aufruf wie bisher.
const itDokuTabGroups = new Map();
let itDokuTabGeneration = 0;
function itDokuTabToken() {
  return itDokuTabGeneration;
}
const PLUS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';

function setItDokuTabActions(actions) {
  const primarySlot = document.getElementById("itdoku-primary");
  const menuSlot = document.getElementById("itdoku-tab-menu");
  if (!primarySlot || !menuSlot) return false;
  if (actions && actions.token !== undefined && actions.token !== itDokuTabGeneration) return false;
  if (!actions) {
    itDokuTabGeneration += 1;
    itDokuTabGroups.clear();
    primarySlot.textContent = "";
    menuSlot.textContent = "";
    return true;
  }
  if (actions.primary !== undefined) {
    primarySlot.textContent = "";
    if (actions.primary && meState.canWrite) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-primary";
      if (actions.primary.id) b.id = actions.primary.id;
      b.innerHTML = PLUS_ICON + " " + escapeHtml(actions.primary.label);
      if (actions.primary.run) b.addEventListener("click", actions.primary.run);
      primarySlot.appendChild(b);
    }
  }
  if (actions.items) {
    itDokuTabGroups.set(actions.key || "tab", {
      label: actions.groupLabel || "Dieser Reiter",
      items: actions.items.filter(Boolean),
    });
  }
  menuSlot.textContent = "";
  for (const group of itDokuTabGroups.values()) {
    if (group.items.length === 0) continue;
    menuSlot.insertAdjacentHTML("beforeend", `<div class="menu-label" role="presentation">${escapeHtml(group.label)}</div>`);
    for (const it of group.items) {
      const el = document.createElement(it.href ? "a" : "button");
      if (it.href) {
        el.href = it.href;
        if (it.download) el.setAttribute("download", "");
      } else el.type = "button";
      el.className = "menu-item";
      el.setAttribute("role", "menuitem");
      if (it.id) el.id = it.id;
      el.textContent = it.label;
      if (it.run) el.addEventListener("click", it.run);
      menuSlot.appendChild(el);
    }
    menuSlot.insertAdjacentHTML("beforeend", '<div class="menu-sep" role="separator"></div>');
  }
  return true;
}

// Kundenkontext der Shell: eine Kundenseite meldet ihren Kunden. Seit 2026-09-23 setzt das den
// Chip nicht mehr von selbst (er bleibt leer, bis jemand einen Kunden wählt); ist schon einer
// gewählt, folgt der Chip — er zeigt nie einen anderen Kunden als die Seite. Nur mit zentraler ID.
function setShellCustomer(customer) {
  if (window.stackPrintBrand) window.stackPrintBrand.setCustomer(customer && customer.central_id);
  if (!customer || !customer.central_id) return;
  activeCentralCustomerId = customer.central_id;
  const shell = window.stackShell;
  if (!shell || typeof shell.followCustomer !== "function") return;
  shell.followCustomer({ id: customer.central_id, name: customer.name, number: customer.number || "" });
}

// Einmaliger Merker: „IP-Plan" im Mehr-Menü öffnet den Netzwerk-Reiter mit aufgeklapptem IP-Plan.
let itDokuFocusIpPlan = false;
// Fix-Runde 1 (I6): welcher Abschnitt im Netzwerk-Reiter aufgehen soll ("plan"/"conn"/"vlan", aus
// einer alten Adresse über legacyRedirect) und die Gerät-Hervorhebung für den Netzwerkplan
// ("Im Netzwerkplan zeigen" aus der Geräteakte). Beide einmalig, wie itDokuFocusIpPlan oben.
let itDokuFocusNetzFold = null;
let itDokuFocusGeraet = null;
// Ordner der Off-/Onboarding-Checklisten (tools-routes.js, CHECKLIST_FOLDER).
const CHECKLIST_FOLDER = "Onboarding und Offboarding";

async function confirmDeleteCustomer(customerId, customer) {
  if (
    !await stackDialog.confirm(
      `"${customer.name}" wirklich löschen? Das entfernt UNWIDERRUFLICH alle Schränke, Geräte, Verbindungen, Zugänge, Lizenzen, Dokumente und die Netzwerk-Übersicht dieses Kunden.`
    )
  )
    return;
  try {
    await api(`/api/customers/${customerId}`, { method: "DELETE" });
    window.location.hash = "#/kunden";
  } catch (err) {
    stackDialog.error(err.message);
  }
}

function wireItDokuMoreMenu(customerId, customer, locations) {
  const on = (id, fn) => document.getElementById(id)?.addEventListener("click", fn);
  on("itdoku-ipplan-btn", () => {
    itDokuActiveTab = "network-overview";
    itDokuFocusIpPlan = true;
    drawItDoku(customerId, locations);
  });
  on("itdoku-checklists-btn", () => {
    const state = docListStateFor(customerId);
    state.folder = CHECKLIST_FOLDER;
    state.tag = "";
    state.q = "";
    state.showDeleted = false;
    itDokuActiveTab = "documents";
    drawItDoku(customerId, locations);
  });
}

// Whole-customer printable export — everything the IT-Dokumentation page holds (every Standort's
// network overview + WLANs + all 5 record types), not just whichever tab happens to be open, since
// the point is a complete snapshot to hand to a customer.
// Passwörter (Paket doku-passwort): die Listen liefern keinen Klartext mehr, der Druck zeigt nur
// „hinterlegt". Eine Fassung mit Passwörtern gibt es über „Alles exportieren" bzw. das Notfallblatt
// mit Passwörtern — beide mit Exportrecht und Verlaufseintrag „Export mit Passwörtern".
const PRINT_SECRET_MASK = "•••••• (hinterlegt, nicht im Ausdruck)";
async function printItDoku(customerId, customerName, locations) {
  // Independent of whether the "Geräte"-Tab was ever opened this session — printItDoku must not
  // rely on rackDevicesCache already being populated from a prior tab visit.
  const [overviewsByLocation, rackDevicesResult, generalDevicesResult, ...recordResults] = await Promise.all([
    Promise.all(
      locations.map((l) =>
        Promise.all([api(`/api/locations/${l.id}/network-overview`), api(`/api/locations/${l.id}/wlans`)]).then(
          ([{ overview }, { items: wlans }]) => ({ location: l, overview, wlans })
        )
      )
    ),
    api(`/api/customers/${customerId}/rack-devices`),
    api(`/api/customers/${customerId}/general-devices-list`),
    ...RECORD_TYPES.map((rt) => api(`/api/customers/${customerId}/${rt.key}`)),
  ]);
  rackDevicesCache = rackDevicesResult.items;
  generalDevicesCache = generalDevicesResult.items;
  // So a location-select field prints the Standort's name rather than its raw id — this export can
  // run without the Geräte tab ever having been opened, so the cache may still be empty here.
  locationsCache = locations;
  const today = new Date().toLocaleDateString("de-DE");

  const overviewHtml = overviewsByLocation
    .map(({ location, overview, wlans }) => {
      const groupsHtml = NETWORK_OVERVIEW_GROUPS.map(
        (g) => `
      <h3>${escapeHtml(g.label)}</h3>
      ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
        .map((f) => `<div class="print-row"><span>${escapeHtml(f.label)}</span><span>${f.sensitive ? (overview.has_secret ? PRINT_SECRET_MASK : "—") : escapeHtml(overview[f.name] || "—")}</span></div>`)
        .join("")}
    `
      ).join("");
      const wlanHtml =
        wlans.length === 0
          ? ""
          : `<h3>WLAN</h3><table class="print-table"><thead><tr><th>SSID</th><th>Passwort</th><th>Verschlüsselung</th></tr></thead><tbody>
             ${wlans.map((w) => `<tr><td>${escapeHtml(w.ssid)}</td><td>${w.has_secret ? PRINT_SECRET_MASK : "—"}</td><td>${escapeHtml(w.verschluesselung || "—")}</td></tr>`).join("")}
             </tbody></table>`;
      return `${locations.length > 1 ? `<h2>Standort: ${escapeHtml(location.name)}</h2>` : ""}${groupsHtml}${wlanHtml}`;
    })
    .join("");

  function printCellHtml(f, item) {
    if (f.sensitive) return `<td>${item.has_secret ? PRINT_SECRET_MASK : "—"}</td>`;
    if (f.type === "date") return `<td>${escapeHtml(formatDateDe(item[f.name]))}</td>`;
    if (f.type === "select") {
      const o = (f.options || []).find((x) => x.value === item[f.name]);
      return `<td>${escapeHtml(o ? o.label : item[f.name] || "")}</td>`;
    }
    if (f.type === "device-select") {
      const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
      return `<td>${d ? escapeHtml(d.rack_name + " · " + d.name) : "—"}</td>`;
    }
    if (f.type === "general-device-select") {
      const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
      return `<td>${d ? escapeHtml(d.name) : "—"}</td>`;
    }
    if (f.type === "location-select") {
      const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
      return `<td>${l ? escapeHtml(l.name) : "—"}</td>`;
    }
    return `<td>${escapeHtml(item[f.name] || "")}</td>`;
  }
  function printTableHtml(fields, items) {
    return `
      <table class="print-table">
        <thead><tr>${fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
        <tbody>
          ${items.map((item) => `<tr>${fields.map((f) => printCellHtml(f, item)).join("")}</tr>`).join("")}
        </tbody>
      </table>`;
  }

  const recordsHtml = RECORD_TYPES.map((rt, i) => {
    const items = recordResults[i].items;
    if (items.length === 0) return `<h3>${escapeHtml(rt.tabLabel)}</h3><p class="muted">Keine Einträge.</p>`;
    // Zugänge nach Kategorie gruppiert (Spec §4.3): der frühere Abschnitt „Provider" ist damit in
    // der Druckfassung als eigene Gruppe erhalten geblieben, ohne einen zweiten Reiter zu brauchen.
    if (rt.key === "access-credentials") {
      const fields = rt.fields.filter((f) => f.name !== "kategorie");
      const known = new Set(ACCESS_KATEGORIE_OPTIONS.map((o) => o.value));
      const groups = ACCESS_KATEGORIE_OPTIONS.map((o) => ({
        label: o.label,
        rows: items.filter((it) => (it.kategorie || "anwendung") === o.value),
      }));
      // Eine Kategorie, die diese Liste nicht kennt (aus einem Import, aus einer künftigen
      // Migration), darf aus der Druckfassung nicht verschwinden — die soll vollständig sein.
      // Sie landet in der Restgruppe, deren Beschriftung ohnehin „Sonstiges" heißt.
      const rest = items.filter((it) => !known.has(it.kategorie || "anwendung"));
      if (rest.length > 0) {
        const sonstiges = groups.find((g) => g.label === "Sonstiges");
        if (sonstiges) sonstiges.rows = [...sonstiges.rows, ...rest];
        else groups.push({ label: "Sonstiges", rows: rest });
      }
      const shown = groups.filter((g) => g.rows.length > 0);
      return `<h3>${escapeHtml(rt.tabLabel)}</h3>${shown
        .map((g) => `<h4>${escapeHtml(g.label)} (${g.rows.length})</h4>${printTableHtml(fields, g.rows)}`)
        .join("")}`;
    }
    return `<h3>${escapeHtml(rt.tabLabel)}</h3>${printTableHtml(rt.fields, items)}`;
  }).join("");

  document.getElementById("itdoku-print-area").innerHTML = `
    <div class="itdoku-print">
      <h1>${escapeHtml(customerName)} — IT-Dokumentation</h1>
      <p class="muted">Stand: ${today}</p>
      ${overviewHtml}
      ${recordsHtml}
    </div>
  `;
  window.print();
}

function drawItDoku(customerId, locations) {
  const tabsEl = document.getElementById("itdoku-tabs");
  const locationBarEl = document.getElementById("itdoku-location-bar");
  const contentEl = document.getElementById("itdoku-content");
  // Acht Reiter (Task 4, Navigations-Umbau Welle 1, 2026-09-28 — vorher sieben, „Geräte" ist jetzt
  // Reiter „Geräte" der Kundenseite (Task 3), Microsoft 365 und Assets waren Unterabschnitte von
  // Benutzer/Lizenzen und sind jetzt eigene Reiter, dieselben Bausteine). Reihenfolge wie
  // dokuNav.IT_DOKU_SECTIONS (nav-map.js). Alte Reiterschlüssel leiten weiter
  // (IT_DOKU_TAB_ALIASES), #/kunden/:id/schraenke ebenso (route()). „Geräte" (general-devices)
  // ist kein IT-Doku-Reiter mehr: Liste, Anlegen, Import und Sammelaktionen liegen in Kunde › Geräte;
  // alte Links mit ?tab=general-devices leitet nav-map.js dorthin um.
  const tabs = [
    { key: "network-overview", label: "Netzwerk" },
    { key: "racks", label: "Standorte & Schränke" },
    { key: "users", label: "Benutzer" },
    { key: "m365", label: "Microsoft 365" },
    { key: "access-credentials", label: "Zugänge" },
    { key: "licenses", label: "Lizenzen & Verträge" },
    { key: "assets", label: "Assets" },
    { key: "documents", label: "Dokumente" },
  ];
  tabsEl.innerHTML = tabs
    .map((t) => {
      const on = t.key === itDokuActiveTab;
      return `<button type="button" class="tab-btn${on ? " active" : ""}" role="tab" id="itdoku-tab-${t.key}" data-tab="${t.key}"
        aria-selected="${on}" aria-controls="itdoku-content">${escapeHtml(t.label)}</button>`;
    })
    .join("");
  contentEl.setAttribute("aria-labelledby", `itdoku-tab-${itDokuActiveTab}`);
  const activate = (key) => {
    itDokuActiveTab = key;
    // Ein Reiterwechsel von Hand ist kein Deep-Link: weder springen noch einen Dialog öffnen.
    itDokuOpenRecordId = null;
    drawItDoku(customerId, locations);
    document.getElementById(`itdoku-tab-${key}`)?.focus();
  };
  if (typeof window.wireTablist === "function") window.wireTablist(tabsEl, (tab) => activate(tab.dataset.tab));
  else tabsEl.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => activate(btn.dataset.tab)));
  // Die Kopf-Aktionen gehören dem Reiter, der sie setzt — beim Wechsel erst einmal leer.
  setItDokuTabActions(null);
  // Netzwerk-Übersicht is per Standort now — only that tab needs the picker, and only when there's
  // a real choice (one location, the common case, is shown as a plain label instead).
  if (itDokuActiveTab === "network-overview" && locations.length > 0) {
    locationBarEl.innerHTML =
      locations.length === 1
        ? `<p class="muted itdoku-location-label">Standort: ${escapeHtml(locations[0].name)}</p>`
        : `<label for="itdoku-location-select" class="muted itdoku-location-label">Standort:</label>
           <select id="itdoku-location-select">
             ${locations.map((l) => `<option value="${l.id}" ${l.id === itDokuActiveLocationId ? "selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
           </select>`;
    document.getElementById("itdoku-location-select")?.addEventListener("change", (ev) => {
      itDokuActiveLocationId = Number(ev.target.value);
      drawItDoku(customerId, locations);
    });
  } else {
    locationBarEl.innerHTML = "";
  }
  contentEl.innerHTML = loadingTextHtml("Lädt...");
  // Einmal abgeholt, egal welcher Reiter: sonst bliebe ein `?open=` an einem Reiter ohne
  // Datensatzliste liegen und ginge beim nächsten Reiterwechsel unerwartet auf.
  const openId = takeItDokuOpenId();
  if (itDokuActiveTab === "network-overview") {
    const focusIpPlan = itDokuFocusIpPlan;
    itDokuFocusIpPlan = false;
    if (!itDokuActiveLocationId) {
      // Re-Review I6: die einmaligen Merker auch hier verbrauchen, sonst öffnen sie später unerwartet.
      itDokuFocusNetzFold = null;
      itDokuFocusGeraet = null;
      // Ohne Standort gibt es keine Netzwerkübersicht — die VLANs hängen am Kunden und stehen
      // trotzdem da, sonst wäre der Reiter hier komplett leer.
      const vlanOpenNoStandort = window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-vlan", true) : true;
      contentEl.innerHTML = `
        <p class="muted">Noch kein Standort angelegt — unter „Standorte &amp; Schränke" einen anlegen.</p>
        <div class="netz-folds">${netzFoldHtml("vlan", "VLANs", vlanOpenNoStandort)}</div>`;
      renderVlanSummarySection(document.getElementById("netz-fold-vlan-body"), customerId, { fold: "vlan" });
      wireNetzFoldPersistence(contentEl);
      return;
    }
    // Stammdaten (Netzwerk, Domäne, Systeme & Dienste) oben; WLAN, IP-Plan und VLANs darunter als
    // aufklappbare Abschnitte (Vertrag Abschnitt 3): alle drei standardmäßig zu (Nutzerwunsch
    // 2026-09-23: „WLAN muss nicht immer ausgeklappt sein"), IP-Plan geht bei ?open=ipplan/Deep-Link
    // trotzdem auf. Zustand je Abschnitt landet in localStorage (window.stackFold, shared/fold.js)
    // und bleibt so je Browser erhalten — jeweils mit Anzahl im Titel, damit man ohne Aufklappen
    // sieht, ob etwas drinsteht.
    // Fix-Runde 1 (I6): `open=plan|conn|vlan` aus einer alten Adresse (legacyRedirect) öffnet den
    // passenden Abschnitt zusätzlich zum gespeicherten Auf/Zu-Zustand — einmalig wie focusIpPlan.
    const focusNetzFold = itDokuFocusNetzFold;
    const focusGeraet = itDokuFocusGeraet;
    itDokuFocusNetzFold = null;
    itDokuFocusGeraet = null;
    const wlanOpen = window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-wlan", false) : false;
    const ipplanOpen =
      focusIpPlan || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-ipplan", false) : false);
    const vlanOpen =
      focusNetzFold === "vlan" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-vlan", false) : false);
    // Netzwerkplan und Verbindungen (Task 4, Schritt 2): standardmäßig zu, wie WLAN/IP-Plan/VLANs
    // — beide waren eigene Seiten (#/netzwerkplan, #/verbindungen), die legacyRedirect (Task 1)
    // jetzt hierher umleitet; ohne diese beiden Abschnitte liefe ein altes Lesezeichen ins Leere.
    const planOpen =
      focusNetzFold === "plan" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-plan", false) : false);
    const connOpen =
      focusNetzFold === "conn" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-conn", false) : false);
    contentEl.innerHTML = `
      <div id="netz-overview-mount"></div>
      <div class="netz-folds">
        ${netzFoldHtml("wlan", "WLAN", wlanOpen)}
        ${netzFoldHtml("ipplan", "IP-Plan", ipplanOpen)}
        ${netzFoldHtml("vlan", "VLANs", vlanOpen)}
        ${netzFoldHtml("plan", "Netzwerkplan", planOpen, true)}
        ${netzFoldHtml("conn", "Verbindungen", connOpen, true)}
      </div>`;
    wireNetzFoldPersistence(contentEl);
    renderNetworkOverviewSection(document.getElementById("netz-overview-mount"), itDokuActiveLocationId);
    renderWlanSection(document.getElementById("netz-fold-wlan-body"), itDokuActiveLocationId).catch((err) => {
      document.getElementById("netz-fold-wlan-body").innerHTML = `<p class="muted">WLANs konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    });
    // Der IP-Plan lädt für sich und darf scheitern, ohne die Abschnitte drumherum mitzunehmen —
    // er sagt in seinem eigenen Kasten, was los ist.
    mountIpPlan(document.getElementById("netz-fold-ipplan-body"), itDokuActiveLocationId, { fold: "ipplan" });
    renderVlanSummarySection(document.getElementById("netz-fold-vlan-body"), customerId, { fold: "vlan" });
    // Netzwerkplan/Verbindungen laden erst beim Aufklappen (können pro Standort/Kunde groß sein,
    // anders als die kurzen Zusammenfassungen darüber) — Details-Element feuert "toggle" auch beim
    // ersten programmatischen Öffnen über das open-Attribut nicht, deshalb hier einmalig anhand des
    // schon berechneten offen/zu-Zustands direkt geladen.
    let planLoaded = false, connLoaded = false;
    const loadPlanIfOpen = () => {
      if (planLoaded || !document.getElementById("netz-fold-plan")?.open) return;
      planLoaded = true;
      // I6: `geraet` (Hervorhebung aus der Geräteakte, "Im Netzwerkplan zeigen") geht an
      // renderNetworkPlan durch, statt beim Umbetten in den eingebetteten Abschnitt zu verschwinden.
      const params = { location: String(itDokuActiveLocationId || "") };
      if (focusGeraet) params.geraet = focusGeraet;
      loadNetzFold("plan", "Netzwerkplan", (container) =>
        renderNetworkPlan(customerId, new URLSearchParams(params), { embedded: true, container }));
    };
    const loadConnIfOpen = () => {
      if (connLoaded || !document.getElementById("netz-fold-conn")?.open) return;
      connLoaded = true;
      loadNetzFold("conn", "Verbindungen", (container) => renderConnections(customerId, { container }));
    };
    document.getElementById("netz-fold-plan")?.addEventListener("toggle", loadPlanIfOpen);
    document.getElementById("netz-fold-conn")?.addEventListener("toggle", loadConnIfOpen);
    loadPlanIfOpen();
    loadConnIfOpen();
    if (focusIpPlan) document.getElementById("netz-fold-ipplan")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusNetzFold) document.getElementById(`netz-fold-${focusNetzFold}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (itDokuActiveTab === "racks") {
    renderRacksSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Schränke konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "documents") {
    // „Dokument anlegen" und „Vorlagen" setzt renderDocumentsSection selbst in den Seitenkopf.
    renderDocumentsSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Dokumente konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "licenses") {
    // „Lizenzen & Verträge": nur noch die Lizenztabelle (Task 4: Microsoft 365 und Assets/Verträge
    // sind eigene Reiter, s. u. — vorher hingen beide hier als Unterabschnitt, Migration 021/Spec
    // §4.1). ?tab=assets zeigt seither direkt den Assets-Reiter statt hierher zu springen.
    const rt = RECORD_TYPES.find((r) => r.key === "licenses");
    renderRecordListSection(contentEl, customerId, rt, openId);
  } else if (itDokuActiveTab === "assets") {
    // Verträge & Dienste (Domains, Zertifikate, M365-Tenants, Backup-Jobs, Wartungsverträge) —
    // bis Task 4 der zweite Abschnitt des Lizenzen-Reiters, jetzt eigener Reiter (renderAssetsSection
    // unverändert, s. assets-ui.js — dieselbe Funktion wie im Reiter Assets für die
    // Einzeladresse #/kunden/:id/assets/:aid als Krümelziel nutzt).
    renderAssetsSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Assets konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "m365") {
    // Microsoft 365 (synchronisiert, inkl. MFA) — bis Task 4 Unterabschnitt von Benutzer UND
    // Lizenzen, jetzt ein eigener Reiter mit beiden Bausteinen unverändert (m365-ui.js). Ohne
    // verbundenen Tenant zeigt mountUsers ggf. einen Verbinden-Hinweis, mountLicenses bleibt leer.
    contentEl.innerHTML = `<div id="m365-users-mount"></div><div id="m365-licenses-mount"></div>`;
    if (window.dokuM365) {
      window.dokuM365.mountUsers(document.getElementById("m365-users-mount"), customerId);
      window.dokuM365.mountLicenses(document.getElementById("m365-licenses-mount"), customerId);
    }
  } else {
    const rt = RECORD_TYPES.find((r) => r.key === itDokuActiveTab);
    renderRecordListSection(contentEl, customerId, rt, openId);
  }
}

// Ein aufklappbarer Abschnitt im Netzwerk-Reiter (shared/tokens.css `.fold`). Die Anzahl setzt
// der jeweilige Abschnitt nach dem Laden selbst (setNetzFoldCount).
// `lazy` (Netzwerkplan, Verbindungen): lädt erst beim Aufklappen. Bis dahin KEIN Ladezustand —
// ein zugeklappter Abschnitt mit aria-busy="true" wäre ein Dauer-Spinner, der nie aufgelöst wird
// (Live-Check M1). Den Ladezustand setzt erst der Start des Ladens (loadNetzFold).
function netzFoldHtml(key, title, open, lazy = false) {
  return `<details class="fold" id="netz-fold-${key}"${open ? " open" : ""}>
    <summary>${escapeHtml(title)} <span class="fold-count" id="netz-fold-${key}-count"></span></summary>
    <div class="fold-body" id="netz-fold-${key}-body">${lazy ? `<p class="muted">Wird beim Aufklappen geladen.</p>` : loadingTextHtml(`Lädt ${title} …`)}</div>
  </details>`;
}
// Lädt einen `lazy`-Abschnitt: erst Ladezustand, dann Inhalt — scheitert das Laden, steht der
// Fehler im Abschnitt statt eines ewigen „Lädt …" (unbehandelte Ablehnung vorher).
function loadNetzFold(key, title, run) {
  const body = document.getElementById(`netz-fold-${key}-body`);
  if (!body) return;
  body.innerHTML = loadingTextHtml(`Lädt ${title} …`);
  Promise.resolve()
    .then(() => run(body))
    .catch((err) => {
      body.innerHTML = `<p class="muted">${escapeHtml(title)} konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    });
}
function setNetzFoldCount(key, text) {
  const el = document.getElementById(`netz-fold-${key}-count`);
  if (el) el.textContent = text === "" || text === null || text === undefined ? "" : `(${text})`;
}
// Merkt sich Auf/Zu je Abschnitt (WLAN/IP-Plan/VLANs) je Browser (Nutzerwunsch 2026-09-23).
// window.stackFold (shared/fold.js) übernimmt nur das Speichern/Lesen, nicht das Verdrahten —
// diese Abschnitte sind <details>, kein section.card, darum hier eine eigene, kurze Bindung.
function wireNetzFoldPersistence(root) {
  if (!window.stackFold) return;
  root.querySelectorAll("details.fold[id^='netz-fold-']").forEach((details) => {
    const key = details.id.replace("netz-fold-", "");
    details.addEventListener("toggle", () => {
      window.stackFold.save("doku.folds", "netz-" + key, details.open);
    });
  });
}

// Schränke als Reiter der Kundenseite (Übersicht-Runde 2026-09-22) — vorher die eigene Seite
// #/kunden/:id/schraenke (renderCustomerDetail), die jetzt hierher umleitet. Standortgruppen mit
// Schrankkacheln wie bisher; „Schrank anlegen" ist die Hauptaktion im Kopf, die Standort-Werkzeuge
// stehen je Gruppe. Kunde bearbeiten/löschen, Export und „Standort anlegen" stehen im Mehr-Menü
// der Kundenseite und sind hier deshalb nicht noch einmal.
async function renderRacksSection(container, customerId) {
  container.innerHTML = loadingTextHtml("Lädt Schränke...");
  const tabToken = itDokuTabToken();
  const { racks, locations } = await api(`/api/customers/${customerId}`);
  if (tabToken !== itDokuTabToken()) return;
  const redraw = () => renderRacksSection(container, customerId);
  // D9 (Abschluss-Fixrunde): „Standort anlegen" hat genau diesen einen Ort (Reiter Standorte & Schränke).
  setItDokuTabActions({
    token: tabToken,
    primary: { label: "Schrank anlegen", run: () => openNewRackDialog(customerId, locations) },
    groupLabel: "Standorte & Schränke",
    items: [meState.canWrite && { label: "Standort anlegen", id: "itdoku-new-location-btn", run: () => openLocationDialog(customerId, null, redraw) }],
  });
  const racksByLocation = new Map(locations.map((l) => [l.id, []]));
  const unassigned = [];
  racks.forEach((r) => {
    if (r.location_id && racksByLocation.has(r.location_id)) racksByLocation.get(r.location_id).push(r);
    else unassigned.push(r);
  });
  function rackGrid(list) {
    if (list.length === 0) return `<p class="muted">Noch keine Schränke an diesem Standort.</p>`;
    return `<div class="rack-grid">
      ${list
        .map(
          (r) => `
        <a class="rack-card" href="#/schrank/${r.id}">
          <div class="name">${escapeHtml(r.name)}</div>
          <div class="meta">${r.height_u} HE · ${r.device_count} Geräte</div>
          ${rackUsageHtml(r.used_u, r.height_u)}
        </a>`
        )
        .join("")}
    </div>`;
  }
  container.innerHTML = `
    <div id="locations-list">
      ${
        locations.length === 0 && unassigned.length === 0
          ? `<div class="empty-state"><h2>Noch keine Schränke</h2><p>Ein Schrank hält fest, welche Geräte wo im Rack stehen.</p>${meState.canWrite ? `<button type="button" class="btn btn-primary" id="rack-new-empty">Schrank anlegen</button>` : ""}</div>`
          : locations
              .map(
                (l) => `
        <div class="location-group" data-location-id="${l.id}">
          <div class="location-group-header">
            <h2>${escapeHtml(l.name)}</h2>
            ${l.notes ? `<p class="muted location-notes">${escapeHtml(l.notes)}</p>` : ""}
            ${
              meState.canWrite
                ? `<div class="location-actions">
                    <button type="button" class="btn btn-ghost btn-sm edit-location-btn" data-id="${l.id}">Standort bearbeiten</button>
                    <button type="button" class="btn btn-danger btn-sm delete-location-btn" data-id="${l.id}">Löschen</button>
                  </div>`
                : ""
            }
          </div>
          ${rackGrid(racksByLocation.get(l.id) || [])}
        </div>`
              )
              .join("") +
            (unassigned.length > 0
              ? `<div class="location-group"><div class="location-group-header"><h2>Ohne Standort</h2></div>${rackGrid(unassigned)}</div>`
              : "")
      }
    </div>`;
  container.querySelector("#rack-new-empty")?.addEventListener("click", () => openNewRackDialog(customerId, locations));
  container.querySelectorAll(".edit-location-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const loc = locations.find((l) => l.id === Number(btn.dataset.id));
      openLocationDialog(customerId, loc, redraw);
    });
  });
  container.querySelectorAll(".delete-location-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const loc = locations.find((l) => l.id === Number(btn.dataset.id));
      // Die Rückfrage nennt, was mitgeht (Tiefen-Audit A1): Netzwerkdaten und WLANs wandern mit in
      // den Papierkorb, Schränke und Geräte bleiben stehen und bekommen den Standort beim
      // Wiederherstellen zurück.
      let p = null;
      try {
        p = await api(`/api/locations/${loc.id}/delete-preview`);
      } catch {
        p = null;
      }
      const along = [];
      if (p && p.network_overview) along.push(p.domain_admin_password ? "Netzwerkdaten mit Domänen-Admin-Passwort" : "Netzwerkdaten");
      if (p && p.wlans) along.push(`${p.wlans} ${p.wlans === 1 ? "WLAN" : "WLANs"} mit Passwort`);
      const stay = [];
      if (p && p.racks) stay.push(`${p.racks} ${p.racks === 1 ? "Schrank" : "Schränke"}`);
      if (p && p.devices) stay.push(`${p.devices} ${p.devices === 1 ? "Gerät" : "Geräte"}`);
      const text =
        `Standort „${loc.name}" in den Papierkorb legen?` +
        (along.length ? ` Mit ihm gehen: ${along.join(", ")}.` : "") +
        (stay.length ? ` ${stay.join(" und ")} bleiben ohne Standort erhalten.` : "") +
        " Alles lässt sich 30 Tage lang wiederherstellen.";
      if (!(await stackDialog.confirm(text))) return;
      try {
        await api(`/api/locations/${loc.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      showTrashToast();
      redraw();
    });
  });
}

function openNewRackDialog(customerId, locations) {
  // Only asks for a Standort when there's a real choice to make — one location (the common
  // case, including every freshly-migrated customer's auto-created "Hauptstandort") is picked
  // silently server-side, zero locations get one auto-created too (see resolveLocationId).
  openDialog(`
    <h2>Neuer Schrank</h2>
    <form id="rack-form">
      <label for="r-name">Name / Standort im Schrank</label>
      <input id="r-name" name="name" type="text" required autofocus placeholder="z.B. Serverraum EG">
      ${
        locations.length > 1
          ? `<label for="r-location">Standort</label>
             <select id="r-location" name="location_id">
               ${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}
             </select>`
          : ""
      }
      <label for="r-height">Höhe (HE)</label>
      <input id="r-height" name="height_u" type="number" min="1" max="60" value="42" required>
      <div id="r-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="r-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  document.getElementById("r-cancel").addEventListener("click", closeDialog);
  document.getElementById("rack-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      const { rack } = await api(`/api/customers/${customerId}/racks`, {
        method: "POST",
        body: JSON.stringify({ name: fd.get("name"), height_u: fd.get("height_u"), location_id: fd.get("location_id") }),
      });
      closeDialog();
      // Fresh rack has nothing in it yet — go straight to adding the first device instead of
      // making the user find the button on an empty page.
      autoOpenAddDeviceForRack = rack.id;
      window.location.hash = `#/schrank/${rack.id}`;
    } catch (err) {
      document.getElementById("r-error").textContent = err.message;
    }
  });
}

// Der Deep-Link `?tab=<key>&open=<id>` gilt genau einmal — die nächste Neuzeichnung derselben
// Liste (nach dem Speichern, nach einem Filterklick) soll den Dialog nicht erneut aufreißen.
function takeItDokuOpenId() {
  const id = itDokuOpenRecordId;
  itDokuOpenRecordId = null;
  return id;
}

// Kurzliste der VLANs im Netzwerk-Reiter: welche es gibt, mehr nicht — gepflegt werden sie auf
// ihrer eigenen Seite, die von hier verlinkt ist (Spec §4.1).
// `opts.fold`: der Abschnitt steht in einem aufklappbaren Kasten (netzFoldHtml), dessen Titel schon
// „VLANs" sagt — dann keine zweite Überschrift, dafür die Anzahl in den Titel.
async function renderVlanSummarySection(container, customerId, opts = {}) {
  if (!container) return;
  container.innerHTML = `
    ${opts.fold ? "" : `<h2 class="doku-subsection-title">VLANs</h2>`}
    <div id="vlan-summary-body">${loadingTextHtml("Lädt VLANs...")}</div>`;
  const body = document.getElementById("vlan-summary-body");
  let items = [];
  try {
    ({ items } = await api(`/api/customers/${customerId}/vlans`));
  } catch (err) {
    body.innerHTML = `<p class="muted">VLANs konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (opts.fold) setNetzFoldCount(opts.fold, items.length);
  const link = `<a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/vlans">${meState.canWrite ? "VLANs bearbeiten" : "VLANs ansehen"}</a>`;
  if (items.length === 0) {
    body.innerHTML = `<p class="muted">Noch keine VLANs hinterlegt. ${link}</p>`;
    return;
  }
  const sorted = [...items].sort((a, b) => Number(a.vlan_id || 0) - Number(b.vlan_id || 0));
  body.innerHTML = `
    <ul class="vlan-summary">
      ${sorted
        .map(
          (v) => `<li class="vlan-summary-item">
            <span class="vlan-summary-id">VLAN ${escapeHtml(String(v.vlan_id ?? "—"))}</span>
            <span class="vlan-summary-name">${escapeHtml(v.name || "ohne Namen")}</span>
            ${v.bemerkung ? `<span class="muted vlan-summary-note">${escapeHtml(v.bemerkung)}</span>` : ""}
          </li>`
        )
        .join("")}
    </ul>
    <p class="doku-subsection-foot">${link}</p>`;
}

async function renderWlanSection(container, locationId) {
  const { items } = await api(`/api/locations/${locationId}/wlans`);
  // Anzahl in den Titel des aufklappbaren WLAN-Abschnitts (drawItDoku); ohne Kasten folgenlos.
  setNetzFoldCount("wlan", items.length);
  container.innerHTML = `
    <div class="field-group-header">
      <span></span>
      ${meState.canWrite ? `<button type="button" class="btn btn-ghost btn-sm" id="wlan-add-btn">+ WLAN hinzufügen</button>` : ""}
    </div>
    ${
      items.length === 0
        ? `<p class="muted">Noch kein WLAN hinterlegt.</p>`
        : `<div class="list">
      ${items
        .map(
          (w) => `
        <div class="list-row" data-id="${w.id}">
          <div>
            <div class="name">${escapeHtml(w.ssid)}</div>
            <div class="meta">${escapeHtml(w.verschluesselung || "—")} · <span class="mono sensitive-cell wlan-pw" data-id="${w.id}">${sensitiveWrapHtml(
            `wlan_${w.id}`,
            !!w.has_secret,
            `/api/wlans/${w.id}/reveal`
          )}</span></div>
          </div>
          <div class="actions">
            ${meState.canViewSecrets ? `<button type="button" class="btn btn-ghost btn-sm wlan-qr-btn" data-id="${w.id}" data-ssid="${escapeHtml(w.ssid)}" title="QR-Code zum Verbinden">QR-Code</button>` : ""}
            ${
              meState.canWrite
                ? `<button type="button" class="btn-icon wlan-edit-btn" data-id="${w.id}" title="Bearbeiten"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>
                   <button type="button" class="btn-icon is-danger wlan-delete-btn" data-id="${w.id}" title="Löschen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>`
                : ""
            }
          </div>
        </div>
      `
        )
        .join("")}
    </div>`
    }
  `;
  wireSensitiveDisplays(container);
  function openWlanDialog(wlan) {
    const isEdit = !!wlan;
    openDialog(`
      <h2>${isEdit ? "WLAN bearbeiten" : "WLAN hinzufügen"}</h2>
      <form id="wlan-form">
        <label for="wlan-ssid">SSID</label>
        <input id="wlan-ssid" name="ssid" type="text" required autofocus value="${escapeHtml(wlan?.ssid || "")}">
        <label for="wlan-passwort">Passwort</label>
        ${
          meState.canViewSecrets
            ? passwordInputHtml("wlan-passwort", "passwort", "", { revealUrl: isEdit ? `/api/wlans/${wlan.id}/reveal` : "", hasValue: !!wlan?.has_secret })
            : `${passwordInputHtml("wlan-passwort", "passwort", "")}<p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern.</p>`
        }
        ${isEdit ? secretHistoryHtml(`/api/wlans/${wlan.id}/secret-history`) : ""}
        <label for="wlan-verschluesselung">Verschlüsselung</label>
        <select id="wlan-verschluesselung" name="verschluesselung">
          ${selectOptions(["WPA2", "WPA3", "WEP", "Offen"], wlan?.verschluesselung || "")}
        </select>
        <div id="wlan-error" class="field-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="wlan-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Hinzufügen"}</button>
        </div>
      </form>
    `);
    wirePasswordInputs(dialogContent);
    wireSecretHistory(dialogContent);
    document.getElementById("wlan-cancel").addEventListener("click", closeDialog);
    document.getElementById("wlan-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      // Passwort nur, wenn es angefasst wurde (secretBodyValue) — sonst bleibt es auf dem Server stehen.
      const body = JSON.stringify({ ssid: fd.get("ssid"), passwort: secretBodyValue(ev.target, "passwort"), verschluesselung: fd.get("verschluesselung") });
      try {
        if (isEdit) await api(`/api/wlans/${wlan.id}`, { method: "PATCH", body });
        else await api(`/api/locations/${locationId}/wlans`, { method: "POST", body });
        closeDialog();
        renderWlanSection(container, locationId);
      } catch (err) {
        document.getElementById("wlan-error").textContent = err.message;
      }
    });
  }
  document.getElementById("wlan-add-btn")?.addEventListener("click", () => openWlanDialog(null));
  container.querySelectorAll(".wlan-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => openWlanDialog(items.find((w) => String(w.id) === btn.dataset.id)));
  });
  container.querySelectorAll(".wlan-delete-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const w = items.find((x) => String(x.id) === btn.dataset.id);
      if (!await stackDialog.confirm(`WLAN „${w.ssid}" in den Papierkorb legen? Es lässt sich 30 Tage lang wiederherstellen.`)) return;
      try {
        await api(`/api/wlans/${btn.dataset.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      showTrashToast();
      renderWlanSection(container, locationId);
    });
  });
  container.querySelectorAll(".wlan-qr-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openDialog(`
        <h2>QR-Code · ${escapeHtml(btn.dataset.ssid)}</h2>
        <p class="muted">Zum Scannen mit dem Handy — verbindet direkt mit diesem WLAN.</p>
        <div class="qr-dialog-body">
          <img src="/api/wlans/${btn.dataset.id}/qrcode.svg" alt="WLAN-QR-Code für ${escapeHtml(btn.dataset.ssid)}" width="220" height="220">
        </div>
        <div class="actions"><button type="button" class="btn btn-ghost" id="wlan-qr-close">Schließen</button></div>
      `);
      document.getElementById("wlan-qr-close").addEventListener("click", closeDialog);
    });
  });
}

// Stammdaten eines Standorts (Netzwerk, Domäne, Systeme & Dienste). Seit den offenen Punkten der
// Übersicht-Runde (2026-09-22) zuerst eine kompakte LESEansicht (Definitionsliste, 2–3 Spalten) —
// man liest die Netzwerkdaten viel öfter, als man sie ändert. „Bearbeiten" öffnet das Formular.
//
// PUT /api/locations/:id/network-overview ist seit dem Tiefen-Audit A1 ein Teil-Update: ein nicht
// mitgeschicktes Feld bleibt stehen. Das Formular schickt trotzdem alle Felder (auch den Link der
// Telefonanlage) — wer ein Feld leert, schickt es leer mit.
async function renderNetworkOverviewSection(container, locationId, opts = {}) {
  // Scheitert das Laden (auch nach dem Speichern oder beim Öffnen von „Bearbeiten"), bleibt ein
  // benannter Fehlerzustand mit „Erneut laden" stehen statt einer unbehandelten Ablehnung.
  let overview;
  try {
    ({ overview } = await api(`/api/locations/${locationId}/network-overview`));
  } catch (err) {
    container.innerHTML = `<div class="callout callout-warn" role="alert"><p><span aria-hidden="true">!</span> Stammdaten konnten nicht geladen werden: ${escapeHtml(err.message)}</p>
      <button type="button" class="btn btn-secondary btn-sm" id="netz-retry-btn">Erneut laden</button></div>`;
    container.querySelector("#netz-retry-btn").addEventListener("click", () => renderNetworkOverviewSection(container, locationId, opts));
    return;
  }
  if (opts.edit && meState.canWrite) {
    drawNetworkOverviewForm(container, locationId, overview);
    return;
  }
  const valueHtml = (f) => {
    if (f.sensitive)
      return `<span class="mono sensitive-cell">${sensitiveWrapHtml(f.name, !!overview.has_secret, `/api/locations/${locationId}/network-overview/reveal`)}</span>`;
    const v = String(overview[f.name] || "").trim();
    const link = f.linkField ? String(overview[f.linkField] || "").trim() : "";
    const text = v ? escapeHtml(v) : `<span class="muted">—</span>`;
    return link
      ? `${text} <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="netz-link">Öffnen<span class="sr-only"> (${escapeHtml(f.label)}, neues Fenster)</span></a>`
      : text;
  };
  const filled = NETWORK_OVERVIEW_LAYOUT.filter((f) => (f.sensitive ? overview.has_secret : String(overview[f.name] || "").trim())).length;
  container.innerHTML = `
    <section class="card netz-stamm" data-fold="netz-stamm" aria-labelledby="netz-stamm-title">
      <div class="netz-stamm-head card-head">
        <h2 class="doku-subsection-title" id="netz-stamm-title">Stammdaten <span class="muted netz-stamm-count">${filled} von ${NETWORK_OVERVIEW_LAYOUT.length} Feldern ausgefüllt</span></h2>
        ${meState.canWrite ? `<button type="button" class="btn btn-secondary btn-sm" id="netz-edit-btn">Bearbeiten</button>` : ""}
        <span id="no-saved" class="status-ok" role="status" hidden><span aria-hidden="true">✓</span> Gespeichert</span>
      </div>
      <div class="netz-stamm-groups">
        ${NETWORK_OVERVIEW_GROUPS.map(
          (g) => `
          <div class="netz-stamm-group">
            <h3>${escapeHtml(g.label)}</h3>
            <dl class="netz-dl">
              ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
                .map((f) => `<div class="netz-dl-row"><dt>${escapeHtml(f.label)}</dt><dd>${valueHtml(f)}</dd></div>`)
                .join("")}
            </dl>
          </div>`
        ).join("")}
      </div>
    </section>`;
  wireSensitiveDisplays(container);
  // Einklappbar wie WLAN/IP-Plan/VLANs (Nutzerwunsch 2026-09-23), Zustand je Browser.
  if (window.stackFold) window.stackFold.wire(container, { storageKey: "doku.folds" });
  if (opts.saved) {
    const saved = container.querySelector("#no-saved");
    saved.hidden = false;
    setTimeout(() => (saved.hidden = true), 2500);
  }
  // „Bearbeiten" lädt die Stammdaten FRISCH: PUT ersetzt die ganze Zeile, und eine lange offene
  // Leseansicht würde sonst Änderungen eines Kollegen oder eines Imports überschreiben.
  container.querySelector("#netz-edit-btn")?.addEventListener("click", () => {
    renderNetworkOverviewSection(container, locationId, { edit: true });
  });
}

// Auswahlfeld, das einen gespeicherten Wert AUSSERHALB der Liste nicht verliert: ein Import oder
// eine ältere Fassung kann dort „3CX (Cloud)" o. ä. hinterlassen haben. Ohne diese Zeile stünde das
// Feld auf „—", und weil PUT die ganze Zeile ersetzt, wäre der Wert beim nächsten Speichern weg.
function networkSelectOptions(options, current) {
  const list = options.filter(Boolean);
  const cur = String(current || "");
  return selectOptions(cur && !list.includes(cur) ? [...list, cur] : list, cur);
}

function drawNetworkOverviewForm(container, locationId, overview) {
  container.innerHTML = `
    <form id="network-overview-form" class="card netz-stamm">
      <div class="netz-stamm-head">
        <h2 class="doku-subsection-title">Stammdaten bearbeiten</h2>
      </div>
      ${NETWORK_OVERVIEW_GROUPS.map(
        (g) => `
        <fieldset class="field-group">
          <legend>${escapeHtml(g.label)}</legend>
          <div class="form-grid">
            ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
              .map(
                (f) => `
              <div class="field">
                <label for="no-${f.name}">${escapeHtml(f.label)}</label>
                ${
                  f.sensitive
                    ? meState.canViewSecrets
                      ? `${passwordInputHtml(`no-${f.name}`, f.name, "", {
                          revealUrl: `/api/locations/${locationId}/network-overview/reveal`,
                          hasValue: !!overview.has_secret,
                        })}${secretHistoryHtml(`/api/locations/${locationId}/network-overview/secret-history`)}`
                      : `${passwordInputHtml(`no-${f.name}`, f.name, "")}
                         <p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern — du kannst es nicht einsehen.</p>`
                    : f.options
                    ? `<select id="no-${f.name}" name="${f.name}">${networkSelectOptions(f.options, overview[f.name])}</select>`
                    : `<input id="no-${f.name}" name="${f.name}" type="text" value="${escapeHtml(overview[f.name] || "")}">`
                }
                ${
                  f.linkField
                    ? `<label for="no-${f.linkField}" class="mt-2">Link ${escapeHtml(f.label)}</label>
                       <input id="no-${f.linkField}" name="${f.linkField}" type="url" placeholder="https://..." value="${escapeHtml(overview[f.linkField] || "")}">`
                    : ""
                }
              </div>`
              )
              .join("")}
          </div>
        </fieldset>`
      ).join("")}
      <div id="no-error" class="field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="no-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`;
  wirePasswordInputs(container);
  wireSecretHistory(container);
  container.querySelector("#no-" + NETWORK_OVERVIEW_LAYOUT[0].name)?.focus();
  container.querySelector("#no-cancel").addEventListener("click", () => renderNetworkOverviewSection(container, locationId));
  container.querySelector("#network-overview-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    // Voll-Ersatz: jedes Feld der Übersicht, immer.
    const body = {};
    NETWORK_OVERVIEW_LAYOUT.forEach((f) => {
      // Das Passwort nur, wenn es angefasst wurde — sonst bleibt es auf dem Server stehen.
      body[f.name] = f.sensitive ? secretBodyValue(ev.target, f.name) : fd.get(f.name) ?? "";
      if (f.linkField) body[f.linkField] = fd.get(f.linkField) ?? "";
    });
    try {
      await api(`/api/locations/${locationId}/network-overview`, { method: "PUT", body: JSON.stringify(body) });
    } catch (err) {
      container.querySelector("#no-error").textContent = err.message;
      return;
    }
    renderNetworkOverviewSection(container, locationId, { saved: true });
  });
}

// Populated per customer whenever the "Geräte"-Tab (general-devices) needs its
// "Verknüpftes Rack-Gerät" dropdown/badge — fetched once per renderRecordListSection call rather
// than per row, since it's the same customer-wide list for every row in the table.
let rackDevicesCache = [];
// Populated whenever the "Geräte" or "Benutzer" tab is open — used both for the
// general-device-select dropdown/badge on user entries and by the Windows-Server-Import summary.
let generalDevicesCache = [];
// Populated in renderRackEditor for the "Verbindung anlegen" dialog's VLAN datalist/hint (see
// onPortClick) — the customer's named VLANs (IT-Dokumentation → VLANs-Tab), so the admin picks a
// known "10 – Büro" instead of having to remember/retype bare numbers every time.
let rackVlansCache = [];

// The customer's Standorte, fetched whenever a record type has a location-select field — same
// fetch-once-per-render-not-once-per-row reasoning as rackDevicesCache above.
let locationsCache = [];
// The customer's whole tag vocabulary ({id, name, device_count, license_count}) — feeds the
// autocomplete in the record dialog and the bulk-tag dialog.
let customerTagsCache = [];

function locationBadge(locationId) {
  const l = locationsCache.find((x) => String(x.id) === String(locationId));
  if (!l) return `<span class="muted">—</span>`;
  return escapeHtml(l.name);
}

function tagBadgesHtml(tags) {
  if (!tags || tags.length === 0) return `<span class="muted">—</span>`;
  return `<span class="tag-badges">${tags.map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`).join("")}</span>`;
}

// --- Tag-Eingabefeld (Chips + Autocomplete) ---
// Seit 2026-09-29 der zentrale Baustein shared/tag-input.js (vorher eine eigene Chip-Eingabe hier):
// Chips mit „×", Enter/Komma übernimmt, Rücktaste im leeren Feld entfernt den letzten, Vorschläge
// aus den vorhandenen Tags des Kunden über die <datalist>. Das Feld selbst trägt „a, b, c".
function tagInputHtml(currentTags, { id = "rt-tags", label = "Tags", placeholder = "Tag eingeben, Enter zum Hinzufügen" } = {}) {
  return `
    <label for="${id}">${escapeHtml(label)}</label>
    <input id="${id}" type="text" data-tag-input list="${id}-options" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml((currentTags || []).join(", "))}">
    <datalist id="${id}-options">${customerTagsCache
      .map((t) => `<option value="${escapeHtml(t.name)}"></option>`)
      .join("")}</datalist>`;
}

// Liefert { values() } — die aktuelle Tag-Liste, gelesen beim Absenden. Getipptes, aber nicht
// bestätigtes übernimmt shared/tag-input.js vor dem Absenden selbst.
function wireTagInput(scopeEl, id = "rt-tags") {
  const input = scopeEl.querySelector(`#${id}`);
  if (!input) return null;
  return {
    values: () => {
      const seen = new Set();
      return input.value.split(",").map((t) => t.trim().replace(/\s+/g, " ").slice(0, 40)).filter((t) => {
        const k = t.toLowerCase();
        if (!t || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
  };
}

// Bulk tagging on top of the list's existing multi-select. Add and remove in one dialog rather than
// two separate actions: "diese 30 Geräte sind jetzt Filiale-2, nicht mehr Zentrale" is one thought.
// Ein Tag-Dialog für alle Sammelaktionen (Inventar 2 N3): Kunde › Geräte, IT-Doku-Listen und die
// kundenübergreifende Liste (RMM › Lagebild › Alle Geräte, openBulkTagDialogGroups). Hinzufügen
// und Entfernen; Tags gehören je Kunde, deshalb ein Aufruf je Kunde.
function openBulkTagDialog(customerId, rt, ids, onDone) {
  openBulkTagDialogGroups(rt, [{ customerId, ids }], onDone);
}

function openBulkTagDialogGroups(rt, groups, onDone) {
  const total = groups.reduce((n, g) => n + g.ids.length, 0);
  openDialog(`
    <h2>Tags vergeben</h2>
    <p><strong>${total} ${total === 1 ? "Objekt ist" : "Objekte sind"} betroffen</strong>
       <span class="muted">(${escapeHtml(rt.tabLabel)}${groups.length > 1 ? `, ${groups.length} Kunden` : ""}).</span></p>
    <form id="bulk-tag-form">
      ${tagInputHtml([], { label: "Tags hinzufügen" })}
      ${tagInputHtml([], { id: "bulk-tag-remove", label: "Tags entfernen (optional)", placeholder: "Tag-Name, Enter übernimmt" })}
      <div class="field-error" id="bulk-tag-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="bulk-tag-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Übernehmen</button>
      </div>
    </form>
  `);
  const tagField = wireTagInput(dialogContent);
  document.getElementById("bulk-tag-cancel").addEventListener("click", closeDialog);
  document.getElementById("bulk-tag-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const add = tagField ? tagField.values() : [];
    const remove = wireTagInput(dialogContent, "bulk-tag-remove").values();
    if (add.length === 0 && remove.length === 0) {
      document.getElementById("bulk-tag-error").textContent = "Kein Tag angegeben.";
      return;
    }
    try {
      for (const g of groups) {
        if (!g.ids.length) continue;
        await api(`/api/customers/${g.customerId}/tags/bulk`, {
          method: "POST",
          body: JSON.stringify({ entity_type: rt.taggable, ids: g.ids, add, remove }),
        });
      }
      closeDialog();
      onDone();
    } catch (err) {
      document.getElementById("bulk-tag-error").textContent = err.message;
    }
  });
}

// Assigns a Standort to many devices at once. The counterpart to bulk tagging, and the only
// practical way to sort an existing customer's already-imported devices onto their sites — an
// import that ran before Standorte existed left every device unassigned, and there is no reliable
// way to guess them (the free-text Standort field is empty on all of them).
// Abschluss-Fixrunde 3 (I1): die Standorte kommen immer frisch vom Kunden (nicht aus einem
// Zwischenspeicher, der zu einem anderen Kunden gehören oder leer sein kann), und eine leere Auswahl
// wird abgelehnt — Entfernen der Zuordnung nur über den eigenen Eintrag mit Rückfrage.
async function openBulkLocationDialog(customerId, ids, onDone) {
  let locations;
  try {
    locations = (await api(`/api/customers/${customerId}/locations`)).locations || [];
  } catch (err) {
    stackDialog.error(err.message || "Standorte konnten nicht geladen werden.");
    return;
  }
  openDialog(`
    <h2>Standort zuweisen</h2>
    <p><strong>${ids.length} ${ids.length === 1 ? "Objekt ist" : "Objekte sind"} betroffen</strong>
       <span class="muted">(Geräte). Der bisherige Standort wird überschrieben.</span></p>
    <form id="bulk-loc-form">
      <label for="bulk-loc-select">Standort</label>
      <select id="bulk-loc-select" name="location_id">
        <option value="">— bitte wählen —</option>
        ${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}
        <option value="__none">Standortzuordnung entfernen</option>
      </select>
      ${locations.length ? "" : `<p class="muted">Für diesen Kunden ist noch kein Standort angelegt (IT-Doku › Standorte &amp; Schränke).</p>`}
      <div class="field-error" id="bulk-loc-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="bulk-loc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Zuweisen</button>
      </div>
    </form>
  `);
  document.getElementById("bulk-loc-cancel").addEventListener("click", closeDialog);
  document.getElementById("bulk-loc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const value = document.getElementById("bulk-loc-select").value;
    if (!value) { document.getElementById("bulk-loc-error").textContent = "Bitte einen Standort wählen."; return; }
    const clear = value === "__none";
    if (clear && !(await stackDialog.confirm(`Bei ${ids.length} ${ids.length === 1 ? "Gerät" : "Geräten"} die Standortzuordnung entfernen?`, { title: "Standort zuweisen", confirmLabel: "Entfernen" }))) return;
    try {
      await api(`/api/customers/${customerId}/general-devices/bulk-location`, {
        method: "POST",
        body: JSON.stringify(clear ? { ids, clear: true } : { ids, location_id: value }),
      });
      closeDialog();
      onDone();
    } catch (err) {
      document.getElementById("bulk-loc-error").textContent = err.message;
    }
  });
}

// --- Geräte-Beziehungen im Bearbeiten-Dialog ---
// A compact list plus one "add" row, inside the device dialog. Explicitly not a diagram: the whole
// point of the "kleine Variante" is documenting "dieser Server hostet diese VM" where you're
// already looking, not maintaining a second topology model beside the rack view.
async function renderDeviceRelations(containerEl, device, customerId) {
  if (!containerEl) return;
  let data;
  try {
    data = await api(`/api/general-devices/${device.id}/relations`);
  } catch {
    containerEl.innerHTML = `<p class="muted">Verknüpfungen konnten nicht geladen werden.</p>`;
    return;
  }
  const others = generalDevicesCache.filter((d) => String(d.id) !== String(device.id));
  containerEl.innerHTML = `
    ${
      data.items.length === 0
        ? `<p class="mt-0 muted">Noch keine Verknüpfungen.</p>`
        : `<ul class="relation-list">
            ${data.items
              .map(
                (r) => `
              <li class="relation-row" data-id="${r.id}">
                <span class="relation-dir" aria-hidden="true">${r.direction === "out" ? "→" : "←"}</span>
                <span class="relation-label">${escapeHtml(r.label || "verbunden mit")}</span>
                <span class="relation-device">${
                  r.geraetetyp ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(r.geraetetyp)})"></span>` : ""
                }${escapeHtml(r.device_name)}</span>
                <span class="relation-origin muted">${r.direction === "out" ? "" : "(von dort verknüpft)"}</span>
                ${
                  meState.canWrite
                    ? `<button type="button" class="btn-icon is-danger relation-delete-btn" data-id="${r.id}" title="Verknüpfung entfernen">×</button>`
                    : ""
                }
              </li>`
              )
              .join("")}
          </ul>`
    }
    ${
      !meState.canWrite || others.length === 0
        ? ""
        : `<div class="relation-add">
            <input id="rel-label" type="text" list="rel-label-options" placeholder="Beziehung (z.B. hostet)" value="hostet">
            <datalist id="rel-label-options">${data.labels.map((l) => `<option value="${escapeHtml(l)}"></option>`).join("")}</datalist>
            <select id="rel-target"><option value="">— Gerät wählen —</option>${others
              .map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`)
              .join("")}</select>
            <button type="button" class="btn btn-ghost btn-sm" id="rel-add-btn">Hinzufügen</button>
          </div>
          <div class="field-error" id="rel-error"></div>`
    }
  `;
  containerEl.querySelectorAll(".relation-delete-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diese Beziehung zwischen den Geräten entfernen?", { title: "Beziehung entfernen", confirmLabel: "Entfernen", danger: true })) return;
      try {
        await api(`/api/device-relations/${btn.dataset.id}`, { method: "DELETE" });
      } catch (err) {
        await stackDialog.error(err.message || "Die Beziehung konnte nicht entfernt werden.");
        return;
      }
      renderDeviceRelations(containerEl, device, customerId);
    });
  });
  document.getElementById("rel-add-btn")?.addEventListener("click", async () => {
    const target = document.getElementById("rel-target").value;
    const errEl = document.getElementById("rel-error");
    errEl.textContent = "";
    if (!target) {
      errEl.textContent = "Bitte ein Gerät auswählen.";
      return;
    }
    try {
      await api(`/api/general-devices/${device.id}/relations`, {
        method: "POST",
        body: JSON.stringify({ related_device_id: target, label: document.getElementById("rel-label").value }),
      });
      renderDeviceRelations(containerEl, device, customerId);
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
}

function linkedDeviceBadge(linkedId) {
  if (!linkedId) return "—";
  const d = rackDevicesCache.find((rd) => String(rd.id) === String(linkedId));
  if (!d) return `<span class="muted">(gelöscht)</span>`;
  return `<a href="#/schrank/${d.rack_id}" class="device-know-link" title="Im Schrank ${escapeHtml(d.rack_name)} anzeigen">${escapeHtml(
    d.name
  )}</a>`;
}

function linkedGeneralDeviceBadge(linkedId, customerId) {
  if (!linkedId) return "—";
  const d = generalDevicesCache.find((gd) => String(gd.id) === String(linkedId));
  if (!d) return `<span class="muted">(gelöscht)</span>`;
  return `<a href="#/kunden/${customerId}/geraete/${d.id}" class="device-know-link" title="Gerät öffnen">${escapeHtml(
    d.name
  )}</a>`;
}

// Plain-text search haystack for one row's client-side filter — every non-sensitive field's
// displayed value (resolving device-select/general-device-select to the linked name, dates to
// their displayed form), never the encrypted field, same "don't search ciphertext" reasoning as
// the backend's global /api/search.
function rowSearchText(item, rt) {
  return rt.fields
    .filter((f) => !f.sensitive && !f.hidden)
    .map((f) => {
      if (f.type === "date") return formatDateDe(item[f.name]);
      if (f.type === "device-select") {
        const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
        return d ? d.name : "";
      }
      if (f.type === "general-device-select") {
        const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
        return d ? d.name : "";
      }
      // The Standort's name, never its raw id — searching "3" must not match every device that
      // happens to sit at location 3.
      if (f.type === "location-select") {
        const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
        return l ? l.name : "";
      }
      // Beschriftung UND Schlüssel: die Suche nach „Provider" soll die Zugänge dieser Kategorie
      // finden, und ein getippter Rohwert aus einem Import ebenso.
      if (f.type === "select") {
        const o = (f.options || []).find((x) => x.value === item[f.name]);
        return o ? `${o.label} ${o.value}` : item[f.name] || "";
      }
      return item[f.name] || "";
    })
    .join(" ")
    .toLowerCase();
}

// Table columns for a compact field (see RECORD_TYPES) live in the row's "⋯" popover instead of
// their own <th> — this builds just the value (no <td> wrapper) for that popover.
function compactFieldValueHtml(f, item, customerId, rtKey) {
  if (f.sensitive) return sensitiveWrapHtml(f.name, !!item.has_secret, rtKey ? `/api/${rtKey}/${item.id}/reveal` : "");
  if (f.type === "date") return escapeHtml(formatDateDe(item[f.name]));
  if (f.type === "select") return escapeHtml((f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "—");
  if (f.type === "location-select") return locationBadge(item[f.name]);
  if (f.type === "device-select") return linkedDeviceBadge(item[f.name]);
  if (f.type === "general-device-select") return linkedGeneralDeviceBadge(item[f.name], customerId);
  if (f.name === "geraetetyp") {
    return `${
      item[f.name] ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(item[f.name])})"></span>` : ""
    }${escapeHtml(item[f.name] || "—")}`;
  }
  return escapeHtml(item[f.name] || "—");
}

// --- Sortier-/Filterzustand je Record-Liste ---
// Kept in memory per record type so switching tabs back and forth doesn't reset the sort you just
// set, but deliberately NOT in the URL or localStorage: this is a working view of a list, not
// something worth bookmarking, and a sticky filter that survives a reload would eventually have
// someone staring at a filtered list wondering where their devices went.
const recordListState = {};
function listStateFor(key) {
  if (!recordListState[key]) recordListState[key] = { sortField: null, sortDir: "asc", query: "", chips: {} };
  return recordListState[key];
}

// The value a row sorts by for a given column — resolves the same things the cell displays
// (linked device names, the Standort's name) rather than the raw id, so the order matches what's
// actually on screen. Returns "" for anything unset; those always sort last, in both directions.
function recordSortValue(item, f) {
  if (!f) return "";
  if (f.type === "date") return item[f.name] || "";
  // Sortiert nach dem, was in der Spalte steht (der deutschen Beschriftung), nicht nach dem
  // gespeicherten Schlüssel — sonst käme „Anwendung" hinter „Provider" heraus.
  if (f.type === "select") return (f.options || []).find((o) => o.value === item[f.name])?.label || String(item[f.name] || "");
  if (f.type === "location-select") return locationsCache.find((l) => String(l.id) === String(item[f.name]))?.name || "";
  if (f.type === "device-select") return rackDevicesCache.find((d) => String(d.id) === String(item[f.name]))?.name || "";
  if (f.type === "general-device-select") return generalDevicesCache.find((d) => String(d.id) === String(item[f.name]))?.name || "";
  if (f.name === "__tags") return (item.tags || []).join(", ");
  return String(item[f.name] ?? "").trim();
}

// Off-/Onboarding-Checkliste zu einem Benutzer (Spec §6.4). Der Server baut das Dokument aus dem
// verknüpften Gerät und den Kanten zusammen; hier wird nur angestoßen und danach dorthin
// gesprungen — das fertige Dokument IST die Rückmeldung. Passwörter stehen nie darin.
//
// `checklistInFlight` sperrt den zweiten Klick: zwischen Klick und Sprung vergeht eine spürbare
// Zeit (das Dokument wird erst gebaut), und ohne Sperre entstünden aus einem Doppelklick zwei
// gleich betitelte Checklisten, von denen eine sofort wieder gelöscht werden müsste.
let checklistInFlight = false;
async function createItUserChecklist(item, kind) {
  if (checklistInFlight) return;
  checklistInFlight = true;
  try {
    const res = await api(`/api/it-users/${item.id}/checklist`, {
      method: "POST",
      body: JSON.stringify({ kind }),
    });
    const doc = res.document || {};
    const cid = doc.customer_id || item.customer_id;
    window.location.hash = `/kunden/${cid}/dokumente/${res.document_id}`;
  } catch (err) {
    stackDialog.error(`Checkliste konnte nicht angelegt werden: ${err.message}`);
  } finally {
    checklistInFlight = false;
  }
}

// "Etiketten drucken" (Geräteliste, Mehr-Menü eines Geräts): öffnet labels mit dem Kunden und den
// ausgewählten general_devices vorausgewählt (Paket C, labels' "Aus doku übernehmen"). labels
// kennt nur die zentrale Kunden-ID (Kundenstamm), nie dokus lokale — deshalb erst nachschlagen,
// nie `customerId` selbst mitschicken. Kein data-link/app:labels hier: die Ziel-URL trägt eine
// Query, die data-link (nur ein Hostlabel) nicht bilden kann.
async function openLabelsForDevices(customerId, deviceIds) {
  let customer;
  try {
    ({ customer } = await api(`/api/customers/${customerId}`));
  } catch {
    stackDialog.error("Kunde konnte nicht geladen werden.");
    return;
  }
  if (!customer || !customer.central_id) {
    stackDialog.warn("Dieser Kunde ist nicht mit dem Kundenstamm verknüpft — labels kann ihn dort nicht finden.");
    return;
  }
  const base = window.stack && window.stack.url ? window.stack.url("labels") : "";
  const params = new URLSearchParams({ doku: customer.central_id });
  if (deviceIds && deviceIds.length) params.set("devices", deviceIds.join(","));
  window.open(`${base}/?${params.toString()}`, "_blank", "noopener");
}

// Anlegen/Bearbeiten-Dialog eines Datensatzes (herausgelöst aus renderRecordListSection, Abschluss-
// Fixrunde 2): dieselbe Maske für die IT-Doku-Listen und für Kunde › Geräte („Gerät erfassen",
// „Bearbeiten" auf der Geräteseite). Die Auswahllisten kommen aus den Caches, die
// loadRecordDialogCaches bzw. renderRecordListSection füllen. onSaved läuft nach dem Speichern.
function openRecordEditDialog(rt, customerId, item, onSaved) {
  const isEdit = !!item;
  function renderField(f) {
    return `
        <label for="rt-${f.name}">${escapeHtml(f.label)}</label>
        ${
          f.sensitive
            ? meState.canViewSecrets
              ? passwordInputHtml(`rt-${f.name}`, f.name, "", {
                  revealUrl: item ? `/api/${rt.key}/${item.id}/reveal` : "",
                  hasValue: !!(item && item.has_secret),
                }) + (item ? secretHistoryHtml(`/api/${rt.key}/${item.id}/secret-history`) : "")
              : `${passwordInputHtml(`rt-${f.name}`, f.name, "")}
                 <p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern — du kannst es nicht einsehen.</p>`
            : f.type === "device-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Rack-Gerät —</option>
                ${rackDevicesCache
                  .map(
                    (d) =>
                      `<option value="${d.id}" ${
                        item && String(item[f.name]) === String(d.id) ? "selected" : ""
                      }>${escapeHtml(d.rack_name)} · ${escapeHtml(d.name)}</option>`
                  )
                  .join("")}
              </select>`
            : f.type === "select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                ${(f.options || [])
                  .map((o) => {
                    const current = item ? item[f.name] : f.default;
                    return `<option value="${escapeHtml(o.value)}" ${String(current) === String(o.value) ? "selected" : ""}>${escapeHtml(
                      o.label
                    )}</option>`;
                  })
                  .join("")}
              </select>`
            : f.type === "general-device-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Gerät —</option>
                ${generalDevicesCache
                  .map(
                    (d) =>
                      `<option value="${d.id}" ${
                        item && String(item[f.name]) === String(d.id) ? "selected" : ""
                      }>${escapeHtml(d.name)}</option>`
                  )
                  .join("")}
              </select>`
            : f.type === "location-select"
            ? `<select id="rt-${f.name}" name="${f.name}">
                <option value="">— kein Standort —</option>
                ${locationsCache
                  .map(
                    (l) =>
                      `<option value="${l.id}" ${
                        item && String(item[f.name]) === String(l.id) ? "selected" : ""
                      }>${escapeHtml(l.name)}</option>`
                  )
                  .join("")}
              </select>`
            : `<input id="rt-${f.name}" name="${f.name}" type="${f.type || "text"}" value="${escapeHtml(
                (item && item[f.name]) || ""
              )}">`
        }
      `;
  }
  // Record types with 6 or fewer fields stay a flat list; general-devices' 10 fields are
  // clustered into fieldGroups (see RECORD_TYPES) so the dialog doesn't read as one
  // undifferentiated wall of inputs — same pattern as NETWORK_OVERVIEW_LAYOUT's groups.
  const dialogFields = rt.fields.filter((f) => !f.hidden);
  const fieldsHtml = rt.fieldGroups
    ? rt.fieldGroups
        .map(
          (g) => `
        <fieldset class="field-group">
          <legend>${escapeHtml(g.label)}</legend>
          ${dialogFields
            .filter((f) => f.group === g.key)
            .map(renderField)
            .join("")}
        </fieldset>
      `
        )
        .join("")
    : dialogFields.map(renderField).join("");
  openDialog(`
    <h2>${isEdit ? "Eintrag bearbeiten" : "Neuer Eintrag"}</h2>
    <form id="rt-form">
      ${fieldsHtml}
      ${rt.taggable ? tagInputHtml((item && item.tags) || []) : ""}
      ${
        // Geräte-Beziehungen only make sense for a device that already exists (both ends need an
        // id), so a brand-new entry gets the section on its next open rather than a disabled one now.
        rt.key === "general-devices" && isEdit
          ? `<fieldset class="field-group">
               <legend>Verknüpfte Geräte</legend>
               <div id="rt-relations">${loadingTextHtml("Lädt Verknüpfungen...")}</div>
             </fieldset>`
          : ""
      }
      ${
        // Verknüpfungen (2026-09-21) auf der Lizenz-Ansicht: eine Lizenz hat keine eigene
        // Detailseite, ihre Ansicht IST dieser Dialog — deshalb sitzt der Baustein hier, genau
        // wie die Geräte-Beziehungen darüber. Auch hier erst beim Bearbeiten: eine Kante braucht
        // an beiden Enden eine ID.
        // Benutzer seit Runde 3 (Spec §6.4) aus demselben Grund: ein Benutzer hat keine eigene
        // Seite, und „wer hat welches Gerät, welchen Zugang, welche Lizenz" ist genau die Frage,
        // die beim Offboarding gestellt wird — dieselben Kanten speisen auch die Checkliste.
        (rt.key === "licenses" || rt.key === "users") && isEdit
          ? `<fieldset class="field-group">
               <legend>Verknüpfungen</legend>
               <div id="rt-xrelations"></div>
             </fieldset>`
          : ""
      }
      ${
        // Anhänge (Runde 3, Spec §4.2) an JEDEM Datensatztyp — Rechnung zur Lizenz, Foto vom
        // Typenschild, Kündigungsschreiben zum Zugang. Erst beim Bearbeiten: eine Datei braucht
        // eine Zeile, an der sie hängen kann. Das Auswahlfeld darin trägt bewusst kein `name`,
        // damit das Absenden des Formulars es nicht mit in den Rumpf nimmt.
        isEdit
          ? `<fieldset class="field-group">
               <legend>Anhänge</legend>
               <div id="rt-attachments"></div>
             </fieldset>`
          : ""
      }
      <div class="field-error" id="rt-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rt-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  wirePasswordInputs(dialogContent);
  wireSecretHistory(dialogContent);
  const tagField = rt.taggable ? wireTagInput(dialogContent) : null;
  if (rt.key === "general-devices" && isEdit) renderDeviceRelations(document.getElementById("rt-relations"), item, customerId);
  if ((rt.key === "licenses" || rt.key === "users") && isEdit) {
    mountRelations(document.getElementById("rt-xrelations"), {
      customerId,
      type: rt.key === "users" ? "it_user" : "license",
      id: item.id,
      canEdit: meState.canWrite,
    });
  }
  if (isEdit) {
    mountAttachments(document.getElementById("rt-attachments"), {
      urlPrefix: rt.key,
      id: item.id,
      canWrite: meState.canWrite,
    });
  }
  // Users only: picking a device in "Server/Gerät" also fills the plain-text "Gerät" field with
  // its name, so the two stay in sync instead of reading as two unrelated fields (the free-text
  // one stays editable/independent — e.g. for a device not documented in general_devices yet —
  // this just saves retyping the name when a real link is being made).
  const linkedDeviceSelect = document.getElementById("rt-linked_general_device_id");
  const geraetInput = document.getElementById("rt-geraet");
  if (linkedDeviceSelect && geraetInput) {
    linkedDeviceSelect.addEventListener("change", () => {
      if (!linkedDeviceSelect.value) return;
      const d = generalDevicesCache.find((gd) => String(gd.id) === linkedDeviceSelect.value);
      if (d) geraetInput.value = d.name;
    });
  }
  document.getElementById("rt-cancel").addEventListener("click", closeDialog);
  document.getElementById("rt-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const body = {};
    // Versteckte Felder haben kein Eingabefeld — ihr bisheriger Wert wird unverändert
    // mitgeschickt, sonst würde ihn jedes Speichern leeren.
    // Passwortfelder nur, wenn sie angefasst wurden (secretBodyValue) — sonst fehlt das Feld im
    // Rumpf und der Server lässt das gespeicherte Passwort stehen.
    rt.fields.forEach((f) => {
      if (f.sensitive) {
        const v = secretBodyValue(ev.target, f.name);
        if (v !== undefined) body[f.name] = v;
        return;
      }
      body[f.name] = f.hidden ? (item && item[f.name]) || "" : fd.get(f.name);
    });
    if (tagField) body.tags = tagField.values();
    try {
      if (isEdit) {
        await api(`/api/${rt.key}/${item.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api(`/api/customers/${customerId}/${rt.key}`, { method: "POST", body: JSON.stringify(body) });
      }
      closeDialog();
      if (onSaved) onSaved();
    } catch (err) {
      document.getElementById("rt-error").textContent = err.message;
    }
  });
}

// Mehrere Datensätze in den Papierkorb (herausgelöst, Abschluss-Fixrunde 2 — auch Sammelaktion in
// Kunde › Geräte). Rückfrage, jede Zeile für sich (Tiefen-Audit A1, Befund 8: Teilerfolg wird
// gemeldet). false = abgebrochen.
async function trashRecordsBulk(rt, ids, items) {
  if (!ids.length) return false;
  // Seit Runde 3 ist Löschen nicht mehr endgültig: die Zeile landet samt Tags, Verknüpfungen
  // und Anhängen 30 Tage lang im Papierkorb (Spec §4.2).
  if (!await stackDialog.confirm(`${ids.length} Einträge in den Papierkorb legen? Sie lassen sich 30 Tage lang wiederherstellen.`)) return false;
  const results = await Promise.allSettled(ids.map((id) => api(`/api/${rt.key}/${id}`, { method: "DELETE" })));
  const failed = results.map((r, i) => ({ r, id: ids[i] })).filter(({ r }) => r.status === "rejected");
  const done = ids.length - failed.length;
  if (done > 0) showTrashToast(`${done} ${done === 1 ? "Eintrag" : "Einträge"} in den Papierkorb verschoben`);
  if (failed.length > 0) {
    const byId = new Map((items || []).map((it) => [String(it.id), it]));
    const parts = failed.slice(0, 3).map(({ r, id }) => {
      const it = byId.get(String(id));
      const name = (it && it[rt.nameField]) || `${rt.entityLabel} ${id}`;
      return `„${name}": ${(r.reason && r.reason.message) || "Fehler"}`;
    });
    if (failed.length > 3) parts.push(`und ${failed.length - 3} weitere`);
    stackDialog.error(`${failed.length} von ${ids.length} Einträgen nicht in den Papierkorb gelegt — ${parts.join("; ")}`);
  }
  return true;
}

// „Gerätetypen aus MAC nachtragen" (herausgelöst, Abschluss-Fixrunde 2). Gibt die Zahl der
// eingeordneten Geräte zurück; die Meldung erscheint hier.
async function fillDeviceTypesFromMac(customerId) {
  const { filled, checked } = await api(`/api/customers/${customerId}/general-devices/fill-types-from-mac`, { method: "POST" });
  stackDialog.notice(
    filled > 0
      ? `${filled} von ${checked} Geräten ohne Typ wurden anhand ihrer MAC-Adresse eingeordnet.`
      : checked === 0
      ? "Alle Geräte mit MAC-Adresse haben bereits einen Typ."
      : `Keiner der ${checked} Hersteller ließ sich einem Gerätetyp zuordnen.`
  );
  return filled;
}

// Dieselben Caches, die renderRecordListSection vor dem Zeichnen lädt — für den Dialog ohne Liste.
async function loadRecordDialogCaches(rt, customerId) {
  await Promise.all([
    rt.key === "general-devices" ? api(`/api/customers/${customerId}/rack-devices`).then((r) => (rackDevicesCache = r.items)).catch(() => {}) : null,
    rt.fields.some((f) => f.type === "location-select") ? api(`/api/customers/${customerId}/locations`).then((r) => (locationsCache = r.locations)).catch(() => {}) : null,
    rt.taggable ? api(`/api/customers/${customerId}/tags`).then((r) => (customerTagsCache = r.tags)).catch(() => {}) : null,
    rt.key === "general-devices" || rt.key === "users" ? api(`/api/customers/${customerId}/general-devices-list`).then((r) => (generalDevicesCache = r.items)).catch(() => {}) : null,
  ]);
}

// `openId` (aus dem Deep-Link `?tab=<key>&open=<id>`) öffnet nach dem Zeichnen den
// Bearbeiten-Dialog genau dieses Datensatzes — der Weg, auf dem ein Suchtreffer oder eine
// Verknüpfung direkt in den Eintrag führt statt nur in die Liste.
async function renderRecordListSection(container, customerId, rt, openId) {
  // Kunde › Geräte (Abschluss-Fixrunde 2) nutzt die Import-/Werkzeug-Abläufe ohne Tabelle: ist der
  // Behälter ein solcher Ablauf-Behälter, geht es nach dem Ablauf zurück zur Geräteliste.
  if (container.__afterRecordFlow) return container.__afterRecordFlow();
  // `hidden` heißt: existiert in der Datenbank, aber nirgends auf dem Bildschirm (siehe users.geraet).
  const visibleFields = rt.fields.filter((f) => !f.compact && !f.hidden);
  const compactFields = rt.fields.filter((f) => f.compact && !f.hidden);
  // Only used to prefix "Benutzername" as "DOMAIN\user" on the Geräte-Tab (see username rendering
  // below) — left empty/unused for every other record type.
  const tabToken = container.closest("#itdoku-content") && typeof itDokuTabToken === "function" ? itDokuTabToken() : null;
  const needsLocations = rt.fields.some((f) => f.type === "location-select");
  const [{ items }] = await Promise.all([
    api(`/api/customers/${customerId}/${rt.key}`),
    needsLocations ? api(`/api/customers/${customerId}/locations`).then((r) => (locationsCache = r.locations)) : Promise.resolve(),
    // The customer's whole tag vocabulary — the autocomplete needs every tag, including ones not
    // currently on any row of this tab, so it can't be derived from `items` alone.
    rt.taggable ? api(`/api/customers/${customerId}/tags`).then((r) => (customerTagsCache = r.tags)) : Promise.resolve(),
    rt.key === "users"
      ? api(`/api/customers/${customerId}/general-devices-list`).then((r) => (generalDevicesCache = r.items))
      : Promise.resolve(),
  ]);
  // Auf der Kundenseite: kam die Antwort erst nach einem Reiterwechsel, gehört sie nicht mehr
  // hierher — weder ihr Inhalt noch ihre Menüeinträge (Review P3, siehe setItDokuTabActions).
  if (tabToken !== null && tabToken !== itDokuTabToken()) return;
  // Import/bulk-maintenance actions are each reached for once in a while (initial setup, an
  // occasional re-scan), not on every visit — tucked into a Werkzeuge dropdown so the header stays
  // down to "+ Neuer Eintrag" for the record types where there'd otherwise be 3-4 buttons up top.
  // A record type with only one such action (just Excel-Import) keeps it as a plain button instead
  // — a one-item dropdown is just an extra click for no real decluttering benefit.
  const rtToolsItems = [
    ...(rt.key === "users" ? [{ label: "Geräte automatisch verknüpfen", id: "rt-auto-link-btn" }] : []),
    { label: "Excel-Import", id: "rt-excel-import-btn" },
    { label: "Excel-Mappe (alle Blätter)", id: "rt-workbook-import-btn" },
  ];
  // Aktionen im "⋯"-Menü einer einzelnen Zeile (Spec §6.4). Seltene Handlungen, die genau EINEN
  // Datensatz betreffen — sie gehören nicht als weiterer Knopf in jede Zeile. `run` bekommt den
  // Datensatz; das Menü schließt shared/row-menu.js selbst.
  const rowActions =
    rt.key === "users" && meState.canWrite
      ? [
          { label: "Offboarding-Checkliste", run: (item) => createItUserChecklist(item, "offboarding") },
          { label: "Onboarding-Checkliste", run: (item) => createItUserChecklist(item, "onboarding") },
        ]
      : [];
  const state = listStateFor(rt.key);
  // Columns are the visible fields plus, for a taggable type, one synthetic "Tags" column. Sorting
  // is offered on everything except password columns (their displayed value is "••••••••" for
  // everyone, so sorting by it would be theatre).
  const columns = [
    ...visibleFields.map((f) => ({ field: f, label: f.label, sortable: !f.sensitive })),
    ...(rt.taggable ? [{ field: { name: "__tags" }, label: "Tags", sortable: true }] : []),
  ];
  // A chip only exists for a value that's actually on a row — a filter that can only ever return
  // nothing isn't worth the space. Ordered by frequency: the big groups are what you reach for.
  // The values one row contributes to a given chip group. A device has many tags but exactly one
  // Standort — and "no Standort" is itself a group worth filtering by (that's how you find the
  // devices still waiting to be assigned), unlike an empty Gerätetyp, which is just missing data.
  function chipValuesOf(cf, item) {
    if (cf.kind === "tags") return item.tags || [];
    if (cf.kind === "location") {
      const l = locationsCache.find((x) => String(x.id) === String(item[cf.field]));
      return [l ? l.name : "Ohne Standort"];
    }
    return [String(item[cf.field] || "").trim()].filter(Boolean);
  }
  function chipOptions(cf) {
    const counts = new Map();
    for (const item of items) {
      const values = chipValuesOf(cf, item);
      for (const v of values) {
        const key = v.toLowerCase();
        if (!counts.has(key)) counts.set(key, { label: v, n: 0 });
        counts.get(key).n++;
      }
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, label: v.label, n: v.n }))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "de"))
      .slice(0, 14);
  }
  const chipFilters = (rt.chipFilters || [])
    .map((cf) => ({ ...cf, options: chipOptions(cf) }))
    // A field/Standort group with a single value partitions nothing (every row has it) — hide it.
    // Tags are different: a tag applies to a subset by definition, so even one tag is a useful
    // filter, and hiding it would mean you can't filter by the first tag you ever create.
    .filter((cf) => (cf.kind === "tags" ? cf.options.length >= 1 : cf.options.length > 1));
  for (const cf of chipFilters) if (!state.chips[cf.key]) state.chips[cf.key] = new Set();

  function matchesFilters(item) {
    const q = state.query;
    if (q) {
      const haystack = `${rowSearchText(item, rt)} ${(item.tags || []).join(" ").toLowerCase()}`;
      if (!haystack.includes(q)) return false;
    }
    for (const cf of chipFilters) {
      const selected = state.chips[cf.key];
      if (!selected || selected.size === 0) continue;
      if (!chipValuesOf(cf, item).some((v) => selected.has(v.toLowerCase()))) return false;
    }
    return true;
  }

  function currentRows() {
    const filtered = items.filter(matchesFilters);
    if (!state.sortField) return filtered;
    const f = state.sortField === "__tags" ? { name: "__tags" } : rt.fields.find((x) => x.name === state.sortField);
    const dir = state.sortDir === "desc" ? -1 : 1;
    return [...filtered].sort((a, b) => {
      const av = recordSortValue(a, f);
      const bv = recordSortValue(b, f);
      // Unset values always sink to the bottom, whichever direction is active — a column of empty
      // cells at the top is never what you asked for when you clicked "sort".
      if (!av !== !bv) return av ? -1 : 1;
      if (!av && !bv) return 0;
      // numeric:true makes "PC-2" sort before "PC-10" and orders IP addresses octet-by-octet.
      return dir * String(av).localeCompare(String(bv), "de", { numeric: true, sensitivity: "base" });
    });
  }

  // Die Namensspalte ist der Zeilen-Link (Playbook „Listenzeilen"): ein Gerät hat mit der
  // Geräteakte eine eigene Seite (echter Link, Strg-Klick = neuer Tab), ein IT-Benutzer seine
  // Detailansicht, alles andere öffnet im Bearbeiten-Dialog. Ohne Schreibrecht gibt es dort nichts
  // zu öffnen — die Felder, die in der Tabelle fehlen, zeigt das Zeilenmenü.
  // Ohne Schreibrecht, Detailfelder und Einzelaktionen hätte das Zeilenmenü nichts zu zeigen — dann
  // auch kein „⋯", das ins Leere klickt.
  const rowMenuHasEntries =
    meState.canWrite || compactFields.length > 0 || rowActions.length > 0 || rt.key === "users";
  function recordNameHtml(item) {
    const label = escapeHtml(item[rt.nameField] || rt.entityLabel || "—");
    if (rt.key === "users") return `<button type="button" class="row-link rt-row-open">${label}</button>`;
    return meState.canWrite ? `<button type="button" class="row-link rt-row-edit">${label}</button>` : label;
  }
  function cellHtml(f, item) {
    if (f.name === "__tags") return `<td>${tagBadgesHtml(item.tags)}</td>`;
    if (f.sensitive) return `<td class="mono sensitive-cell">${sensitiveWrapHtml(f.name, !!item.has_secret, `/api/${rt.key}/${item.id}/reveal`)}</td>`;
    if (f.type === "date") return `<td class="${expiryClass(item[f.name])}">${escapeHtml(formatDateDe(item[f.name]))}</td>`;
    // Gespeichert wird der Schlüssel, in der Spalte steht die Beschriftung (Kategorie eines Zugangs).
    if (f.type === "select")
      return `<td>${escapeHtml((f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "")}</td>`;
    if (f.type === "device-select") return `<td>${linkedDeviceBadge(item[f.name])}</td>`;
    if (f.type === "general-device-select") return `<td>${linkedGeneralDeviceBadge(item[f.name], customerId)}</td>`;
    if (f.type === "location-select") return `<td>${locationBadge(item[f.name])}</td>`;
    if (f.name === rt.nameField) return `<td>${recordNameHtml(item)}</td>`;
    if (f.type === "url")
      return `<td>${
        item[f.name] ? `<a href="${escapeHtml(item[f.name])}" target="_blank" rel="noopener noreferrer" class="device-know-link">Öffnen</a>` : ""
      }</td>`;
    if (f.link) return `<td class="cell-clamp">${externalLinkHtml(item[f.name])}</td>`;
    if (f.name === "geraetetyp")
      return `<td>${
        item[f.name] ? `<span class="type-dot" style="background:var(${deviceTypeColorVar(item[f.name])})"></span>` : ""
      }${escapeHtml(item[f.name] || "")}</td>`;
    if (f.clamp) return `<td class="cell-clamp" title="${escapeHtml(item[f.name] || "")}">${escapeHtml(item[f.name] || "")}</td>`;
    return `<td>${escapeHtml(item[f.name] || "")}</td>`;
  }

  // Auf der Kundenseite (Übersicht-Runde 2026-09-22) wandern „Anlegen" und die Werkzeuge dieses
  // Datensatztyps in den Kopf der Seite: die Hauptaktion als Knopf, die Werkzeuge als eigene Gruppe
  // im Mehr-Menü. Dieselben ids wie vorher — die Verdrahtung weiter unten findet sie dort per
  // getElementById, ohne zu wissen, wo sie stehen. Auf der VLAN-Seite bleibt alles, wie es war.
  const itDokuHost = !!container.closest("#itdoku-content") && !!document.getElementById("itdoku-tab-menu");
  container.innerHTML = `
    <div class="mt-0 view-header rt-section-head">
      <div></div>
      <div class="cluster">
        ${
          !meState.canWrite
            ? ""
            : `${rt.taggable ? `<button class="btn btn-ghost" id="rt-bulk-tag-btn" style="display:none;">Tags vergeben</button>` : ""}
        <button class="btn btn-danger" id="rt-bulk-delete-btn" style="display:none;">Ausgewählte löschen</button>
        ${
          itDokuHost
            ? ""
            : `${rtToolsItems.length > 1 ? toolsMenuHtml(rtToolsItems) : `<button class="btn btn-ghost" id="${rtToolsItems[0].id}">${escapeHtml(rtToolsItems[0].label)}</button>`}
        <button class="btn btn-primary" id="rt-add-btn">+ Neuer Eintrag</button>`
        }`
        }
      </div>
    </div>
    ${
      items.length === 0
        ? ""
        : `<div class="rt-toolbar">
      <div class="kunden-search-wrap is-narrow">
        <svg class="kunden-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input id="rt-filter" class="kunden-search-input" type="text" placeholder="${escapeHtml(rt.tabLabel)} durchsuchen..." value="${escapeHtml(state.query)}">
      </div>
      ${chipFilters
        .map(
          (cf) => `
        <div class="chips" role="group" aria-label="Nach ${escapeHtml(cf.label)} filtern" data-chip-key="${escapeHtml(cf.key)}">
          <span class="chip-group-label">${escapeHtml(cf.label)}</span>
          ${cf.options
            .map(
              (o) => `<button type="button" class="chip" data-chip-key="${escapeHtml(cf.key)}" data-chip-value="${escapeHtml(o.key)}"
                       aria-pressed="${state.chips[cf.key].has(o.key) ? "true" : "false"}">${escapeHtml(
                         // `labels` übersetzt gespeicherte Schlüssel in die Beschriftung auf dem
                         // Bildschirm (Kategorie eines Zugangs); ohne die Karte bleibt der Wert stehen.
                         (cf.labels && cf.labels[o.key]) || o.label
                       )}<span class="chip-count">${o.n}</span></button>`
            )
            .join("")}
        </div>`
        )
        .join("")}
      <div class="rt-result-count muted" id="rt-result-count" aria-live="polite"></div>
    </div>`
    }
    ${
      items.length === 0
        ? `<div class="empty-state">
              <h2>Noch keine ${escapeHtml(rt.tabLabel)}</h2>
              <p>Leg den ersten Eintrag über „+ Neuer Eintrag" an${
                rt.key === "users" ? " oder importiere ihn" : ""
              }.</p>
            </div>`
        : `<div class="table-wrap"><table class="data-table sortable-table" id="rt-table">
      <thead><tr>
        ${meState.canWrite ? `<th class="select-cell"><input type="checkbox" id="rt-select-all" title="Alle auswählen" aria-label="Alle auswählen"></th>` : ""}
        ${columns
          .map((c) =>
            c.sortable
              ? `<th aria-sort="none" data-sort-field="${escapeHtml(c.field.name)}"><button type="button" class="th-sort">${escapeHtml(
                  c.label
                )}<span class="sort-arrow" aria-hidden="true"></span></button></th>`
              : `<th>${escapeHtml(c.label)}</th>`
          )
          .join("")}
        <th></th>
      </tr></thead>
      <tbody></tbody>
    </table></div>`
    }
  `;
  if (itDokuHost && meState.canWrite) {
    setItDokuTabActions({
      token: tabToken ?? undefined,
      primary: { id: "rt-add-btn", label: ITDOKU_ADD_LABELS[rt.key] || "Eintrag anlegen" },
      groupLabel: rt.navLabel || rt.tabLabel,
      items: rtToolsItems,
    });
  }

  const table = document.getElementById("rt-table");
  const tbody = table ? table.querySelector("tbody") : null;
  const resultCountEl = document.getElementById("rt-result-count");

  // One redraw path for sort, chips and the search box alike — the previous row-hiding approach
  // (toggling tr.hidden on a fixed row order) can't express sorting, and keeping two mechanisms
  // would mean a sorted list silently un-sorting itself the moment someone typed in the box.
  function drawRows() {
    if (!tbody) return;
    const rows = currentRows();
    tbody.innerHTML = rows
      .map(
        (item) => `
        <tr data-id="${item.id}" data-row-menu="doku-record-${rt.key}">
          ${meState.canWrite ? `<td class="select-cell"><input type="checkbox" class="rt-select"></td>` : ""}
          ${columns.map((c) => cellHtml(c.field, item)).join("")}
          <td class="row-menu-cell">${
            window.stackRowMenu && rowMenuHasEntries
              ? window.stackRowMenu.buttonHtml(`Aktionen für ${item[rt.nameField] || rt.entityLabel}`)
              : ""
          }</td>
        </tr>`
      )
      .join("");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${columns.length + (meState.canWrite ? 2 : 1)}" class="muted rt-table-empty">
        Keine Einträge passen zu Suche und Filtern.</td></tr>`;
    }
    if (resultCountEl) {
      const filtersActive = state.query || chipFilters.some((cf) => state.chips[cf.key].size > 0);
      resultCountEl.textContent = filtersActive ? `${rows.length} von ${items.length}` : `${items.length} Einträge`;
    }
    table.querySelectorAll("th[data-sort-field]").forEach((th) => {
      const active = th.dataset.sortField === state.sortField;
      th.setAttribute("aria-sort", active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none");
      th.querySelector(".sort-arrow").textContent = active ? (state.sortDir === "asc" ? "↑" : "↓") : "";
    });
    const selectAll = document.getElementById("rt-select-all");
    if (selectAll) selectAll.checked = false;
    wireRows();
    updateBulkButtons();
  }

  const filterInput = document.getElementById("rt-filter");
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      state.query = filterInput.value.trim().toLowerCase();
      drawRows();
    });
  }
  container.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const set = state.chips[chip.dataset.chipKey];
      const value = chip.dataset.chipValue;
      if (set.has(value)) set.delete(value);
      else set.add(value);
      chip.setAttribute("aria-pressed", set.has(value) ? "true" : "false");
      drawRows();
    });
  });
  if (table) {
    table.querySelectorAll("th[data-sort-field] .th-sort").forEach((btn) => {
      btn.addEventListener("click", () => {
        const field = btn.closest("th").dataset.sortField;
        if (state.sortField === field) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        else {
          state.sortField = field;
          state.sortDir = "asc";
        }
        drawRows();
      });
    });
  }

  const autoLinkBtn = document.getElementById("rt-auto-link-btn");
  if (autoLinkBtn) {
    // Re-entrancy flag, not a disabled/loading-text state — this now lives inside the Werkzeuge
    // dropdown, which closes the instant it's clicked (see wireToolsMenu), so there's no visible
    // button left to update; the closing notice (stackDialog.notice) is the actual feedback.
    let autoLinkRunning = false;
    autoLinkBtn.addEventListener("click", async () => {
      if (autoLinkRunning) return;
      autoLinkRunning = true;
      try {
        const { linked, checked } = await api(`/api/customers/${customerId}/users/auto-link-devices`, { method: "POST" });
        stackDialog.notice(linked > 0 ? `${linked} von ${checked} unverknüpften Benutzern automatisch verknüpft.` : "Keine passenden Geräte gefunden.");
        if (linked > 0) renderRecordListSection(container, customerId, rt);
      } finally {
        autoLinkRunning = false;
      }
    });
  }

  // Seit der Abschluss-Fixrunde 2 eine eigene Funktion (auch Kunde › Geräte und Geräteseite).
  function openRecordDialog(item) {
    openRecordEditDialog(rt, customerId, item, () => renderRecordListSection(container, customerId, rt));
  }

  const addBtn = document.getElementById("rt-add-btn");
  if (addBtn) addBtn.addEventListener("click", () => openRecordDialog(null));

  const excelImportBtn = document.getElementById("rt-excel-import-btn");
  if (excelImportBtn) excelImportBtn.addEventListener("click", () => renderExcelImportStep1(container, customerId, rt));
  document.getElementById("rt-workbook-import-btn")?.addEventListener("click", () => renderWorkbookImportStep1(container, customerId, rt));

  wireToolsMenu();

  const bulkDeleteBtn = document.getElementById("rt-bulk-delete-btn");
  const bulkTagBtn = document.getElementById("rt-bulk-tag-btn");
  function selectedIds() {
    if (!table) return [];
    return [...table.querySelectorAll(".rt-select:checked")].map((cb) => cb.closest("tr").dataset.id);
  }
  function updateBulkButtons() {
    const checked = selectedIds().length;
    if (bulkDeleteBtn) {
      bulkDeleteBtn.style.display = checked > 0 ? "" : "none";
      bulkDeleteBtn.textContent = `Ausgewählte löschen (${checked})`;
    }
    if (bulkTagBtn) {
      bulkTagBtn.style.display = checked > 0 ? "" : "none";
      bulkTagBtn.textContent = `Tags vergeben (${checked})`;
    }
  }
  const selectAllBox = document.getElementById("rt-select-all");
  if (selectAllBox && table) {
    selectAllBox.addEventListener("change", () => {
      // "Alle" means every row currently on screen, i.e. after filtering — selecting hidden rows
      // you can't see and then bulk-deleting them would be the worst possible surprise.
      table.querySelectorAll(".rt-select").forEach((cb) => (cb.checked = selectAllBox.checked));
      updateBulkButtons();
    });
  }
  if (bulkDeleteBtn) {
    bulkDeleteBtn.addEventListener("click", async () => {
      const ids = selectedIds();
      if (ids.length === 0) return;
      // Seit Runde 3 ist Löschen nicht mehr endgültig: die Zeile landet samt Tags, Verknüpfungen
      // und Anhängen 30 Tage lang im Papierkorb (Spec §4.2). Die Rückfrage sagt das jetzt auch.
      bulkDeleteBtn.disabled = true;
      try {
        if (!(await trashRecordsBulk(rt, ids, items))) return;
        renderRecordListSection(container, customerId, rt);
      } finally {
        bulkDeleteBtn.disabled = false;
      }
    });
  }
  if (bulkTagBtn) {
    bulkTagBtn.addEventListener("click", () => {
      const ids = selectedIds();
      if (ids.length === 0) return;
      openBulkTagDialog(customerId, rt, ids, () => renderRecordListSection(container, customerId, rt));
    });
  }

  // Re-attached after every redraw (sort, filter, search) — the rows themselves are rebuilt each
  // time, so listeners bound to the old <tr>s would be gone with them.
  function wireRows() {
    if (!table) return;
    wireSensitiveDisplays(table);
    const itemOf = (el) => items.find((i) => String(i.id) === el.closest("tr").dataset.id);
    table.querySelectorAll(".rt-row-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = itemOf(btn);
        if (item) openRecordDialog(item);
      });
    });
    table.querySelectorAll(".rt-row-open").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = itemOf(btn);
        if (item) openUserDetail(item, customerId, () => openRecordDialog(item));
      });
    });
    table.querySelectorAll(".rt-select").forEach((cb) => cb.addEventListener("change", updateBulkButtons));
  }

  // Zeilenmenü (shared/row-menu.js), gleich für Rechtsklick und „⋯": Bearbeiten, die seltenen
  // Einzelaktionen (rowActions), zuletzt der Papierkorb, darunter die Felder, die in der Tabelle keinen
  // Platz haben. Je Datentyp eine eigene Art, damit das Menü die Daten dieser Liste sieht;
  // beim nächsten Zeichnen wird sie mit den neuen Daten ersetzt.
  async function trashRecord(item) {
    const label = item[rt.nameField] || rt.entityLabel;
    if (!(await stackDialog.confirm(`„${label}" in den Papierkorb legen? Der Eintrag lässt sich 30 Tage lang wiederherstellen.`))) return;
    await api(`/api/${rt.key}/${item.id}`, { method: "DELETE" });
    showTrashToast();
    renderRecordListSection(container, customerId, rt);
  }
  if (window.stackRowMenu) {
    window.stackRowMenu.define(`doku-record-${rt.key}`, (row) => {
      const item = items.find((i) => String(i.id) === row.dataset.id);
      if (!item) return [];
      const details = compactFields
        .map(
          (f) => `<div class="rmm-field">
            <div class="rmm-label">${escapeHtml(f.label)}</div>
            <div class="rmm-value">${compactFieldValueHtml(f, item, customerId, rt.key)}</div>
          </div>`
        )
        .join("");
      // Wo die Zeile nicht selbst den Dialog öffnet (Gerät → Geräteakte, Benutzer → Detail),
      // steht Bearbeiten als eigener Eintrag.
      const editSeparately = rt.key === "users";
      return {
        details,
        afterRender: (menu) => wireSensitiveDisplays(menu),
        items: [
          meState.canWrite && editSeparately && { label: "Bearbeiten", run: () => openRecordDialog(item) },
          ...rowActions.map((a) => ({ label: a.label, run: () => a.run(item) })),
          can("doku.delete") && { label: "In den Papierkorb", danger: true, run: () => trashRecord(item) },
        ],
      };
    });
  }

  drawRows();

  // Deep-Link `?open=<id>`: der Datensatz steht in der eben geladenen Liste, also braucht es keine
  // zweite Abfrage. Ist die id fremd oder gelöscht, passiert schlicht nichts — ein Fehlerdialog
  // wäre hier nur im Weg, die Liste dahinter ist ja trotzdem die richtige.
  if (openId) {
    const wanted = items.find((it) => String(it.id) === String(openId));
    if (wanted) openRecordDialog(wanted);
  }
}

// --- Benutzer-Detailansicht: alle Felder auf einen Blick, inkl. eingebettetem verknüpften Gerät ---
// The user asked for this explicitly: clicking a Benutzer should show everything about them at
// once, including the linked device's own info — not just a small "→ Gerätename" badge they'd
// have to separately click through to the Geräte-Tab and search for.
const USER_DETAIL_DEVICE_FIELDS = [
  { name: "name", label: "Name" },
  { name: "ip_adresse", label: "IP-Adresse" },
  { name: "geraetetyp", label: "Gerätetyp" },
  { name: "standort", label: "Standort" },
  { name: "username", label: "Benutzername" },
  { name: "passwort", label: "Passwort", sensitive: true },
  { name: "os", label: "Betriebssystem" },
  { name: "bemerkungen", label: "Bemerkungen" },
];

async function openUserDetail(item, customerId, onEdit) {
  openDialog(loadingTextHtml("Lädt..."));
  let device = null;
  if (item.linked_general_device_id) {
    try {
      const { items: devices } = await api(`/api/customers/${customerId}/general-devices`);
      device = devices.find((d) => String(d.id) === String(item.linked_general_device_id)) || null;
    } catch {
      device = null;
    }
  }
  openDialog(`
    <h2>${escapeHtml(item.benutzer || "Benutzer")}</h2>
    <div class="field-grid">
      <div class="field"><label>E-Mail</label><div>${escapeHtml(item.email || "—")}</div></div>
      <div class="field"><label>Passwort</label><div class="mono sensitive-cell">${sensitiveWrapHtml("passwort", !!item.has_secret, `/api/users/${item.id}/reveal`)}</div></div>
      <div class="field" style="grid-column:1/-1;"><label>Sonstiges</label><div>${escapeHtml(item.sonstiges || "—")}</div></div>
    </div>
    ${
      !item.linked_general_device_id
        ? `<p class="mt-4 muted">Kein Server/Gerät verknüpft.</p>`
        : !device
        ? `<p class="mt-4 muted">Verknüpftes Gerät wurde gelöscht.</p>`
        : `<h3>Verknüpftes Gerät: ${escapeHtml(device.name)}</h3>
           <div class="field-grid">
             ${USER_DETAIL_DEVICE_FIELDS.map(
               (f) => `
               <div class="field"><label>${escapeHtml(f.label)}</label><div class="${f.sensitive ? "mono sensitive-cell" : ""}">${
                 f.sensitive ? sensitiveWrapHtml(`device_${f.name}`, !!device.has_secret, `/api/general-devices/${device.id}/reveal`) : escapeHtml(device[f.name] || "—")
               }</div></div>`
             ).join("")}
           </div>`
    }
    <div class="mt-5 actions">
      <button type="button" class="btn btn-ghost" id="ud-close">Schließen</button>
      ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="ud-edit">Bearbeiten</button>` : ""}
    </div>
  `);
  wireSensitiveDisplays(dialogContent);
  document.getElementById("ud-close").addEventListener("click", closeDialog);
  document.getElementById("ud-edit")?.addEventListener("click", () => {
    closeDialog();
    onEdit();
  });
}

// --- Import-Ergebnis: gemeinsame "was wurde importiert"-Übersicht + Drucken/Exportieren ---
// Shared by the network-scan, Excel and Windows-Server importers below — each hands it one or
// more named sections (a heading + the imported rows + column definitions) once its commit step
// succeeds, instead of navigating straight back to the plain record list. Reuses the exact same
// @media-print isolation technique as printItDoku (a dedicated, normally-hidden print area).
function recordTypeColumns(rt) {
  return rt.fields.map((f) => ({
    label: f.label,
    value: (item) => {
      // Passwörter stehen in keiner Antwort mehr im Klartext (has_secret) — die Zusammenfassung
      // sagt nur, ob eins hinterlegt ist.
      if (f.sensitive) return item.has_secret ? "•••••• (hinterlegt)" : "";
      if (f.type === "date") return formatDateDe(item[f.name]);
      // Beschriftung statt Schlüssel — dieselbe Auflösung wie in der Liste und im Druck, sonst
      // stünde in der Import-Zusammenfassung „anwendung" und in der Tabelle daneben „Anwendung".
      if (f.type === "select") return (f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "";
      if (f.type === "device-select") {
        const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
        return d ? `${d.rack_name} · ${d.name}` : "—";
      }
      if (f.type === "general-device-select") {
        const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
        return d ? d.name : "—";
      }
      if (f.type === "location-select") {
        const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
        return l ? l.name : "—";
      }
      return item[f.name] || "";
    },
  }));
}

function sectionTableHtml(section, tableClass) {
  if (section.rows.length === 0) return `<p class="muted">Keine Einträge.</p>`;
  return `<table class="${tableClass}">
    <thead><tr>${section.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
    <tbody>
      ${section.rows
        .map(
          (r) => `<tr>${section.columns.map((c) => `<td>${escapeHtml(String(c.value(r) ?? ""))}</td>`).join("")}</tr>`
        )
        .join("")}
    </tbody>
  </table>`;
}

function importSummaryPrintArea() {
  let area = document.getElementById("import-summary-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "import-summary-print";
    document.body.appendChild(area);
  }
  return area;
}

async function printImportSummary(customerId, title, sections) {
  const { customer } = await api(`/api/customers/${customerId}`);
  const today = new Date().toLocaleDateString("de-DE");
  importSummaryPrintArea().innerHTML = `
    <div class="itdoku-print">
      <h1>${escapeHtml(customer.name)} — ${escapeHtml(title)}</h1>
      <p class="muted">Stand: ${today}</p>
      ${sections.map((sec) => `<h3>${escapeHtml(sec.heading)}</h3>${sectionTableHtml(sec, "print-table")}`).join("")}
    </div>
  `;
  window.print();
}

function renderImportSummaryScreen(container, customerId, rt, { title, sections }) {
  const totalCount = sections.reduce((sum, sec) => sum + sec.rows.length, 0);
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <h2 class="m-0">${escapeHtml(title)}</h2>
        <p class="muted">${totalCount} ${totalCount === 1 ? "Eintrag" : "Einträge"} importiert.</p>
      </div>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="import-summary-print-btn">Drucken / Exportieren</button>
        <button type="button" class="btn btn-primary" id="import-summary-done-btn">Fertig</button>
      </div>
    </div>
    ${sections
      .map(
        (sec) => `
      <h2>${escapeHtml(sec.heading)}</h2>
      <div class="table-wrap">${sectionTableHtml(sec, "data-table")}</div>
    `
      )
      .join("")}
  `;
  document
    .getElementById("import-summary-print-btn")
    .addEventListener("click", () => printImportSummary(customerId, title, sections));
  document
    .getElementById("import-summary-done-btn")
    .addEventListener("click", () => renderRecordListSection(container, customerId, rt));
}

// Zentrale Drop-Zone (shared/tokens.css .drop-zone) für eine einzelne .xlsx-Datei: das echte Dateifeld sitzt
// unsichtbar in der Fläche, ein abgelegte Datei geht denselben change-Weg wie die Dateiauswahl.
function xlsxDropZoneHtml(inputId) {
  return `<label for="${inputId}" class="drop-zone drop-zone-sm" data-xlsx-drop><span>Excel-Datei (.xlsx) hierher ziehen oder hier klicken</span><input type="file" id="${inputId}" accept=".xlsx" class="sr-only"></label>`;
}
function wireXlsxDropZone(scope) {
  const zone = scope.querySelector("[data-xlsx-drop]");
  if (!zone) return;
  const input = zone.querySelector("input[type=file]");
  for (const t of ["dragenter", "dragover"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.add("drag-over"); });
  for (const t of ["dragleave", "drop"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.remove("drag-over"); });
  zone.addEventListener("drop", (ev) => {
    const files = ev.dataTransfer && ev.dataTransfer.files;
    if (!files || !files.length) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(files[0]);
      input.files = dt.files;
    } catch { return; }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// --- Excel-Bulk-Import (alte Kunden-Vorlagen) — verfügbar für alle 5 Datensatz-Typen ---
// Same "admin reviews every row before anything is written" shape as the network-scan importer:
// upload → server does fuzzy header matching → editable preview table → explicit commit.
async function renderExcelImportStep1(container, customerId, rt) {
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div><a href="#" id="excel-import-back">← Zurück zur Liste</a></div>
    </div>
    <h2>Excel-Import: ${escapeHtml(rt.tabLabel)}</h2>
    <p class="muted">Sucht in der Excel-Datei das Blatt für ${escapeHtml(rt.tabLabel)} (nach Name oder Spalten),
      findet die Überschriftenzeile und ordnet die Spalten automatisch zu. Vorlagezeilen ohne echten Eintrag
      werden übersprungen. Die Datei wird nur auf diesem Server gelesen, nichts geht an externe Dienste.
      Gespeichert wird erst, wenn du im nächsten Schritt bestätigst.</p>
    <p class="muted">Mehrere Blätter auf einmal (Geräte, Benutzer, Zugänge …)?
      <button type="button" class="btn btn-ghost btn-sm" id="excel-import-all">Ganze Excel-Mappe importieren</button></p>
    ${xlsxDropZoneHtml("excel-import-file")}
    <div class="field-error" id="excel-import-error" role="alert"></div>
  `;
  document.getElementById("excel-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  wireXlsxDropZone(container);
  document.getElementById("excel-import-all").addEventListener("click", () => renderWorkbookImportStep1(container, customerId, rt));
  document.getElementById("excel-import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const errEl = document.getElementById("excel-import-error");
    errEl.textContent = "Wird gelesen …";
    try {
      const data = await uploadExcelFile(`/api/customers/${customerId}/bulk-import/${rt.key}/preview`, file);
      renderExcelImportStep2(container, customerId, rt, data);
    } catch (err) {
      errEl.textContent = err.message;
      ev.target.value = "";
    }
  });
}

// Excel-Datei hochladen und die Vorschau holen. Die Datei wird zuerst in den Speicher gelesen:
// Ist sie gerade gesperrt, verändert oder nur als OneDrive-Platzhalter vorhanden, meldete fetch()
// sonst bloß „Failed to fetch“. So gibt es eine Meldung, mit der man etwas anfangen kann.
async function uploadExcelFile(url, file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Bitte eine .xlsx-Datei wählen (ältere .xls-Dateien vorher in Excel als .xlsx speichern).");
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error("Die Datei ließ sich nicht lesen. Ist sie noch in Excel geöffnet oder liegt sie nur in OneDrive (nicht auf diesem Rechner)? Datei schließen bzw. lokal speichern und neu wählen.");
  }
  const fd = new FormData();
  fd.append("file", new Blob([bytes], { type: file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), file.name);
  let res;
  try {
    res = await fetch(url, { method: "POST", body: fd });
  } catch {
    throw new Error("Keine Verbindung zum Server. Bitte Seite neu laden und noch einmal versuchen.");
  }
  let data = null;
  try { data = await res.json(); } catch { /* z. B. HTML-Fehlerseite des Proxys */ }
  if (res.status === 413) throw new Error("Die Datei ist zu groß.");
  if (!res.ok || !data) throw new Error((data && data.error) || `Die Vorschau ist fehlgeschlagen (${res.status}).`);
  return data;
}

// Auswahlfeld in der Import-Vorschau. `.excel-cell` sitzt auf dem <select>, damit das Einsammeln
// beim Übernehmen unverändert über dieselbe Klasse läuft (ein <select> hat `.value` genau wie ein
// <input>). Der Standardwert des Feldes greift, wenn die Datei zu dieser Spalte nichts mitbringt.
function excelSelectCellHtml(f, rawValue) {
  const raw = String(rawValue ?? "").trim();
  const known = (f.options || []).some((o) => o.value === raw);
  // Was in der Datei stand, bleibt gewählt — auch wenn die Liste es nicht kennt. Nur wo die Datei
  // nichts mitbringt, greift der Standardwert des Feldes.
  const current = raw || f.default || "";
  const extra = raw && !known ? [{ value: raw, label: `${raw} (unbekannt)` }] : [];
  return `<select class="excel-cell" data-field="${f.name}">
    ${[...extra, ...(f.options || [])]
      .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === current ? "selected" : ""}>${escapeHtml(o.label)}</option>`)
      .join("")}
  </select>`;
}

function renderExcelImportStep2(container, customerId, rt, data) {
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div><a href="#" id="excel-import-back">← Zurück zur Liste</a></div>
      <div>
        <button type="button" class="btn btn-ghost" id="excel-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="excel-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    <h2>Vorschau: ${data.rowCount} Zeile(n) gefunden</h2>
    <p class="muted">
      ${data.sheet ? `Blatt „${escapeHtml(data.sheet)}“${data.headerRow ? `, Überschrift in Zeile ${data.headerRow}` : ""}.` : ""}
      ${data.skipped ? `${data.skipped} Vorlagezeile(n) ohne echten Eintrag übersprungen.` : ""}
      Automatisch zugeordnet: ${data.matchedFields.map((f) => escapeHtml(fieldLabel(rt, f))).join(", ") || "keine"}.
      ${
        data.unmatchedColumns.length > 0
          ? `Nicht zugeordnete Spalten aus der Datei (ignoriert): ${data.unmatchedColumns.map(escapeHtml).join(", ")}.`
          : ""
      }
      Alle Felder unten sind editierbar — bitte vor dem Übernehmen kurz gegenprüfen.
    </p>
    ${
      data.rows.length === 0
        ? `<p class="muted">Keine Datenzeilen gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="excel-import-table">
      <thead><tr>
        <th></th>
        ${rt.fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}
      </tr></thead>
      <tbody>
        ${data.rows
          .map(
            (row, i) => `
          <tr data-i="${i}">
            <td><input type="checkbox" class="excel-row-check" checked></td>
            ${rt.fields
              .map((f) =>
                // Ein Feld mit fester Werteliste bekommt auch hier die Auswahl, nicht ein
                // Textfeld: sonst tippt jemand „Provider " in eine Spalte, die der Server gegen
                // die CHECK-Bedingung prüft, und der ganze Import scheitert an einem Leerzeichen.
                // Ein Wert aus der Datei, den die Liste nicht kennt, steht als eigener, gewählter
                // Eintrag darin — er geht so nicht still verloren, sondern ist sichtbar falsch.
                f.type === "select"
                  ? `<td>${excelSelectCellHtml(f, row[f.name])}</td>`
                  : `<td><input type="text" class="excel-cell" data-field="${f.name}" value="${escapeHtml(row[f.name] || "")}"></td>`
              )
              .join("")}
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="field-error" id="excel-import-error"></div>
  `;
  document.getElementById("excel-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  document.getElementById("excel-import-cancel").addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("excel-import-commit").addEventListener("click", async () => {
    const rows = [];
    document.querySelectorAll("#excel-import-table tbody tr").forEach((tr) => {
      if (!tr.querySelector(".excel-row-check").checked) return;
      const obj = {};
      tr.querySelectorAll(".excel-cell").forEach((input) => (obj[input.dataset.field] = input.value));
      rows.push(obj);
    });
    if (rows.length === 0) {
      document.getElementById("excel-import-error").textContent = "Nichts ausgewählt.";
      return;
    }
    try {
      const { items } = await api(`/api/customers/${customerId}/bulk-import/${rt.key}/commit`, {
        method: "POST",
        body: JSON.stringify({ rows }),
      });
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Excel-Import (${rt.tabLabel})`,
        sections: [{ heading: rt.tabLabel, rows: items, columns: recordTypeColumns(rt) }],
      });
    } catch (err) {
      document.getElementById("excel-import-error").textContent = err.message;
    }
  });
}

// --- Gesamt-Import einer Excel-Mappe (2026-09-29) ---
// Eine Datei, alle Blätter: jedes Blatt wird einem Datentyp zugeordnet, dazu die Netzwerkangaben
// aus dem Kopf des Geräteblatts — eine Vorschau, ein Klick. Gelesen wird auf dem doku-Server,
// nicht bei einem externen Dienst.
const WORKBOOK_SECTIONS = [
  { key: "general-devices", rtKey: "general-devices", label: "Geräte" },
  { key: "users", rtKey: "users", label: "Benutzer" },
  { key: "providers", rtKey: "access-credentials", label: "Provider (als Zugänge)", fixed: ["kategorie"] },
  { key: "access-credentials", rtKey: "access-credentials", label: "Zugänge" },
  { key: "licenses", rtKey: "licenses", label: "Lizenzen" },
];
const WORKBOOK_OVERVIEW_LABELS = {
  telefonanlage: "Telefonanlage", mailsystem: "Mailsystem", azure_connect: "Azure Connect",
  oeffentliche_ip: "Öffentliche IP", ip_adressbereich: "IP-Adressbereich", dhcp_bereich: "DHCP-Bereich",
  dns: "DNS", gateway: "Gateway", domaene: "Domäne", domaenen_admin: "Domänen-Admin",
  domaenen_admin_passwort: "Passwort Domänen-Admin", backup: "Backup", managed_service: "Managed Service",
  cloud_bundle: "Cloud Bundle",
};

function renderWorkbookImportStep1(container, customerId, rt) {
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div><a href="#" id="wb-import-back">← Zurück zur Liste</a></div>
    </div>
    <h2>Excel-Mappe importieren</h2>
    <p class="muted">Liest alle Blätter der Datei auf einmal: Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen
      und die Netzwerkangaben oben im Geräteblatt (Gateway, DNS, Domäne …). Leere Vorlagezeilen werden
      übersprungen. Die Datei wird nur auf diesem Server gelesen, nichts geht an externe Dienste.
      Gespeichert wird erst nach deiner Bestätigung in der Vorschau.</p>
    ${xlsxDropZoneHtml("wb-import-file")}
    <div class="field-error" id="wb-import-error" role="alert"></div>
  `;
  document.getElementById("wb-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  wireXlsxDropZone(container);
  document.getElementById("wb-import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const errEl = document.getElementById("wb-import-error");
    errEl.textContent = "Wird gelesen …";
    try {
      const data = await uploadExcelFile(`/api/customers/${customerId}/bulk-import-all/preview`, file);
      await renderWorkbookImportStep2(container, customerId, rt, data);
    } catch (err) {
      errEl.textContent = err.message;
      ev.target.value = "";
    }
  });
}

function workbookCellHtml(sectionKey, i, f, value) {
  if (f.type === "select") return excelSelectCellHtml(f, value).replace('class="excel-cell"', `class="excel-cell" name="${f.name}"`);
  if (f.sensitive) return passwordInputHtml(`wb-${sectionKey}-${i}-${f.name}`, f.name, value || "");
  return `<input type="text" class="excel-cell" name="${f.name}" aria-label="${escapeHtml(f.label)}" value="${escapeHtml(value || "")}">`;
}

async function renderWorkbookImportStep2(container, customerId, rt, data) {
  const sections = data.sections
    .map((s) => {
      const def = WORKBOOK_SECTIONS.find((d) => d.key === s.key);
      const srt = def && RECORD_TYPES.find((r) => r.key === def.rtKey);
      if (!srt) return null;
      // Nur Spalten, die die Datei wirklich hat — dazu Auswahlfelder mit Standardwert.
      const fields = srt.fields.filter(
        (f) => !(def.fixed || []).includes(f.name) && !f.hidden && (s.matchedFields.includes(f.name) || f.type === "select")
      );
      return { ...s, def, rt: srt, fields };
    })
    .filter(Boolean);
  const overviewKeys = Object.keys(data.overview || {}).filter((k) => WORKBOOK_OVERVIEW_LABELS[k]);
  let locations = [];
  let current = {};
  if (overviewKeys.length) {
    locations = (await api(`/api/customers/${customerId}/locations`)).locations || [];
    if (locations.length) current = (await api(`/api/locations/${locations[0].id}/network-overview`)).overview || {};
  }
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const isEmpty = (k) => (k === "domaenen_admin_passwort" ? !current.has_secret : !String(current[k] || "").trim());

  container.innerHTML = `
    <div class="mt-0 view-header">
      <div><a href="#" id="wb-import-back">← Zurück zur Liste</a></div>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="wb-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="wb-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    <h2>Vorschau: ${total} ${total === 1 ? "Eintrag" : "Einträge"}${overviewKeys.length ? ` und ${overviewKeys.length} Netzwerkangabe(n)` : ""}</h2>
    <p class="muted">Alle Felder sind editierbar. Was nicht übernommen werden soll, einfach abhaken.</p>
    ${
      data.skippedSheets && data.skippedSheets.length
        ? `<p class="muted">Ohne Einträge: ${data.skippedSheets.map((s) => `„${escapeHtml(s.sheet)}“ (${escapeHtml(s.reason)})`).join(", ")}.</p>`
        : ""
    }
    ${
      overviewKeys.length
        ? `<section class="wb-section mt-4" id="wb-overview">
      <h3>Netzwerkangaben</h3>
      ${`${
              locations.length === 0
                ? `<p class="muted">Der Kunde hat noch keinen Standort — die Angaben kommen an einen neuen Standort „Hauptstandort“ (wie bei den übrigen Importen).</p>`
                : locations.length > 1
                ? `<div class="field"><label for="wb-location">Standort</label><select id="wb-location">${locations
                    .map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`)
                    .join("")}</select></div>`
                : `<p class="muted">Standort: <strong>${escapeHtml(locations[0].name)}</strong></p>`
            }
      <p class="muted">Vorhandene Werte werden nur überschrieben, wenn du den Haken setzt.</p>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th><span class="sr-only">Übernehmen</span></th><th>Feld</th><th>Aus der Datei</th><th>Bisher</th></tr></thead>
        <tbody>${overviewKeys
          .map(
            (k) => `<tr data-key="${k}">
          <td><label class="check"><input type="checkbox" class="wb-ov-check"${isEmpty(k) ? " checked" : ""}> <span class="sr-only">${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])} übernehmen</span></label></td>
          <td>${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])}</td>
          <td>${k === "domaenen_admin_passwort" ? passwordInputHtml(`wb-ov-${k}`, k, data.overview[k]) : `<input type="text" class="wb-ov-value" name="${k}" aria-label="${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])}" value="${escapeHtml(data.overview[k])}">`}</td>
          <td class="wb-ov-current">${k === "domaenen_admin_passwort" ? (current.has_secret ? "gesetzt" : "—") : escapeHtml(current[k] || "—")}</td>
        </tr>`
          )
          .join("")}</tbody>
      </table></div>`}
    </section>`
        : ""
    }
    ${sections
      .map(
        (s) => `<section class="wb-section mt-4" data-key="${s.key}">
      <h3>${escapeHtml(s.def.label)} <span class="muted">· ${s.rows.length} aus Blatt „${escapeHtml(s.sheet)}“</span></h3>
      <p class="muted">${s.skipped ? `${s.skipped} Vorlagezeile(n) ohne echten Eintrag übersprungen. ` : ""}${
        s.unmatchedColumns.length ? `Nicht zugeordnete Spalten (ignoriert): ${s.unmatchedColumns.map(escapeHtml).join(", ")}.` : ""
      }</p>
      ${
        s.fieldErrors && s.fieldErrors.length
          ? `<p class="callout callout-warn" role="status">! ${s.fieldErrors.length} Wert(e) passen nicht zur Auswahlliste — bitte in der Tabelle korrigieren.</p>`
          : ""
      }
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th><span class="sr-only">Übernehmen</span></th><th>Zeile</th>${s.fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
        <tbody>${s.rows
          .map(
            (row, i) => `<tr>
          <td><label class="check"><input type="checkbox" class="wb-row-check" checked> <span class="sr-only">Zeile übernehmen</span></label></td>
          <td class="muted">${s.rowNumbers ? s.rowNumbers[i] : i + 1}</td>
          ${s.fields.map((f) => `<td>${workbookCellHtml(s.key, i, f, row[f.name])}</td>`).join("")}
        </tr>`
          )
          .join("")}</tbody>
      </table></div>
    </section>`
      )
      .join("")}
    ${total === 0 && !overviewKeys.length ? `<p class="muted">In der Datei steht nichts, was sich übernehmen ließe.</p>` : ""}
    <div class="field-error" id="wb-import-error" role="alert"></div>
  `;
  wirePasswordInputs(container);
  // Anderer Standort: „Bisher" und die Vorauswahl der Haken folgen dessen Netzwerkangaben.
  document.getElementById("wb-location")?.addEventListener("change", async (ev) => {
    current = (await api(`/api/locations/${ev.target.value}/network-overview`)).overview || {};
    container.querySelectorAll("#wb-overview tbody tr").forEach((tr) => {
      const k = tr.dataset.key;
      tr.querySelector(".wb-ov-check").checked = isEmpty(k);
      tr.querySelector(".wb-ov-current").textContent = k === "domaenen_admin_passwort" ? (current.has_secret ? "gesetzt" : "—") : current[k] || "—";
    });
  });
  const back = () => renderRecordListSection(container, customerId, rt);
  document.getElementById("wb-import-back").addEventListener("click", (ev) => { ev.preventDefault(); back(); });
  document.getElementById("wb-import-cancel").addEventListener("click", back);

  const commitBtn = document.getElementById("wb-import-commit");
  commitBtn.addEventListener("click", async () => {
    const errEl = document.getElementById("wb-import-error");
    const payload = [];
    container.querySelectorAll(".wb-section[data-key]").forEach((sec) => {
      const rows = [];
      sec.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".wb-row-check").checked) return;
        const obj = {};
        tr.querySelectorAll("input[name], select[name]").forEach((el) => (obj[el.name] = el.value));
        rows.push(obj);
      });
      if (rows.length) payload.push({ key: sec.dataset.key, rows });
    });
    const overview = {};
    container.querySelectorAll("#wb-overview tbody tr").forEach((tr) => {
      if (!tr.querySelector(".wb-ov-check").checked) return;
      const el = tr.querySelector("input[name]");
      if (el && el.value.trim()) overview[el.name] = el.value.trim();
    });
    const locSel = document.getElementById("wb-location");
    let locationId = locSel ? locSel.value : locations[0] && locations[0].id;
    const withOverview = Object.keys(overview).length > 0;
    if (!payload.length && !withOverview) {
      errEl.textContent = "Nichts ausgewählt.";
      return;
    }
    commitBtn.disabled = true;
    errEl.textContent = "";
    try {
      let items = {};
      if (payload.length) {
        items = (await api(`/api/customers/${customerId}/bulk-import-all/commit`, { method: "POST", body: JSON.stringify({ sections: payload }) })).items;
      }
      let overviewNote = "";
      if (withOverview) {
        try {
          if (!locationId) {
            locationId = (await api(`/api/customers/${customerId}/locations`, { method: "POST", body: JSON.stringify({ name: "Hauptstandort" }) })).location.id;
          }
          await api(`/api/locations/${locationId}/network-overview`, { method: "PUT", body: JSON.stringify(overview) });
          overviewNote = `${Object.keys(overview).length} Netzwerkangabe(n) übernommen`;
        } catch (err) {
          // Die Einträge sind schon gespeichert — nur die Netzwerkangaben fehlen.
          overviewNote = `Netzwerkangaben nicht übernommen: ${err.message}`;
        }
      }
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Excel-Mappe${overviewNote ? ` (${overviewNote})` : ""}`,
        sections: sections
          .filter((s) => items[s.key] && items[s.key].length)
          .map((s) => ({ heading: s.def.label, rows: items[s.key], columns: recordTypeColumns(s.rt) })),
      });
    } catch (err) {
      errEl.textContent = err.message;
      commitBtn.disabled = false;
    }
  });
}

function fieldLabel(rt, fieldName) {
  const f = rt.fields.find((x) => x.name === fieldName);
  return f ? f.label : fieldName;
}

// --- Netzwerk-Scan-Import (Advanced IP Scanner) for the "Geräte" record type ---
// Status text is shown as-is (whatever the scanner printed, e.g. "On"/"Keine Reaktion") — this
// only controls the muted-vs-normal styling so a "no response" row stands out visually without
// being hidden or excluded; the admin still decides per row via the checkbox.
const ALIVE_STATUS_VALUES = new Set(["on", "alive", "up", "1", "true", "ja", "ein", "online"]);

async function renderScanImportStep1(container, customerId, rt) {
  const { locations } = await api(`/api/customers/${customerId}/locations`);
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <div class="crumb"><a href="#" id="scan-import-back">← Zurück zur Liste</a></div>
        <h1>Import / Re-Scan aus Netzwerk-Scan</h1>
      </div>
    </div>
    <p class="muted">
      In Advanced IP Scanner: <strong>Datei → Speichern unter...</strong>, als CSV, XML oder HTML exportieren
      und hier hochladen. Neue Geräte werden vorgeschlagen (Gerätetyp anhand des MAC-Herstellers,
      bei Bedarf per Online-Abfrage ergänzt), und bei bereits dokumentierten Geräten wird angezeigt,
      falls sich IP-Adresse oder Name seit der letzten Dokumentation geändert haben. Auf der
      nächsten Seite kann noch alles angepasst werden, bevor etwas gespeichert wird.
    </p>
    ${
      locations.length > 1
        ? `<div class="field is-narrow">
             <label for="scan-location">Standort <span class="muted">(für DHCP-Filter)</span></label>
             <select id="scan-location">${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}</select>
           </div>`
        : ""
    }
    <div class="toolbar">
      <input type="file" id="scan-file-input" accept=".csv,.xml,.txt,.html,.htm" hidden>
      <button type="button" class="btn btn-primary" id="scan-choose-btn">Datei auswählen</button>
      <span id="scan-filename" class="muted"></span>
    </div>
    <div class="field-error" id="scan-error"></div>
  `;
  document.getElementById("scan-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  const fileInput = document.getElementById("scan-file-input");
  document.getElementById("scan-choose-btn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    document.getElementById("scan-filename").textContent = `${file.name} — lade...`;
    document.getElementById("scan-error").textContent = "";
    const fd = new FormData();
    fd.append("file", file);
    const locationSelect = document.getElementById("scan-location");
    if (locationSelect) fd.append("location_id", locationSelect.value);
    try {
      const res = await fetch(`/api/customers/${customerId}/general-devices/import-preview`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.needsLocation) throw new Error("Bitte zuerst einen Standort auswählen.");
      if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
      const total = (data.newRows || []).length + (data.changedRows || []).length + (data.unchangedCount || 0);
      if (total === 0) {
        document.getElementById("scan-filename").textContent = file.name;
        document.getElementById("scan-error").textContent = "Keine Geräte in der Datei gefunden.";
        return;
      }
      renderScanImportStep2(container, customerId, rt, data.newRows || [], data.changedRows || [], data.unchangedCount || 0);
    } catch (err) {
      document.getElementById("scan-filename").textContent = file.name;
      document.getElementById("scan-error").textContent = err.message;
    }
  });
}

function renderScanImportStep2(container, customerId, rt, newRows, changedRows, unchangedCount) {
  const summaryParts = [];
  if (newRows.length) summaryParts.push(`${newRows.length} neu`);
  if (changedRows.length) summaryParts.push(`${changedRows.length} geändert`);
  if (unchangedCount) summaryParts.push(`${unchangedCount} unverändert`);

  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <h1>Import-Vorschau (${summaryParts.join(", ")})</h1>
        <p class="muted">Gerätetyp ist ein Vorschlag anhand des MAC-Herstellers — bitte prüfen.</p>
      </div>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="scan-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="scan-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    ${
      newRows.length === 0
        ? ""
        : `<h2>Neue Geräte</h2>
    <div class="table-wrap"><table class="data-table" id="scan-new-table">
      <thead><tr>
        <th></th><th>IP</th><th>MAC</th><th>Status</th><th>Hersteller</th><th>Name</th><th>Gerätetyp</th><th>Standort</th><th>Passwort</th>
      </tr></thead>
      <tbody>
        ${newRows
          .map(
            (r, i) => `
          <tr data-idx="${i}">
            <td><input type="checkbox" class="scan-include" checked></td>
            <td class="mono">${escapeHtml(r.ip)}</td>
            <td class="mono">${escapeHtml(r.mac)}</td>
            <td class="${ALIVE_STATUS_VALUES.has(r.status.toLowerCase()) ? "" : "muted"}">${escapeHtml(r.status)}</td>
            <td>${escapeHtml(r.manufacturer)}</td>
            <td><input type="text" class="scan-name" value="${escapeHtml(r.name)}"></td>
            <td><input type="text" class="scan-type" value="${escapeHtml(r.suggestedType)}"></td>
            <td><input type="text" class="scan-standort" value=""></td>
            <td>${passwordInputHtml(`scan-new-pw-${i}`, `scan-new-pw-${i}`, "")}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    ${
      changedRows.length === 0
        ? ""
        : `<h2>Geänderte Geräte (Re-Scan)</h2>
    <div class="table-wrap"><table class="data-table" id="scan-changed-table">
      <thead><tr>
        <th></th><th>MAC</th><th>Hersteller</th><th>Name</th><th>IP</th>
      </tr></thead>
      <tbody>
        ${changedRows
          .map(
            (r, i) => `
          <tr data-idx="${i}" data-existing-id="${r.existingId}">
            <td><input type="checkbox" class="scan-include" checked></td>
            <td class="mono">${escapeHtml(r.mac)}</td>
            <td>${escapeHtml(r.manufacturer)}</td>
            <td>${diffCellHtml(r.changes.name, r.name)}</td>
            <td class="mono">${diffCellHtml(r.changes.ip, r.ip)}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="field-error" id="scan-import-error"></div>
  `;
  wirePasswordInputs(container);
  document
    .getElementById("scan-import-cancel")
    .addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("scan-import-commit").addEventListener("click", async () => {
    const creates = [];
    const newTable = document.getElementById("scan-new-table");
    if (newTable) {
      newTable.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".scan-include").checked) return;
        const idx = Number(tr.dataset.idx);
        const r = newRows[idx];
        creates.push({
          ip_adresse: r.ip,
          mac_adresse: r.mac,
          name: tr.querySelector(".scan-name").value,
          geraetetyp: tr.querySelector(".scan-type").value,
          standort: tr.querySelector(".scan-standort").value,
          username: "",
          passwort: document.getElementById(`scan-new-pw-${idx}`).value,
          os: "",
          bemerkungen: r.manufacturer
            ? `Importiert via Netzwerk-Scan — Hersteller: ${r.manufacturer}`
            : "Importiert via Netzwerk-Scan",
        });
      });
    }
    const updates = [];
    const changedTable = document.getElementById("scan-changed-table");
    if (changedTable) {
      changedTable.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".scan-include").checked) return;
        const idx = Number(tr.dataset.idx);
        const r = changedRows[idx];
        updates.push({ id: Number(tr.dataset.existingId), ip_adresse: r.ip, name: r.name });
      });
    }
    if (creates.length === 0 && updates.length === 0) {
      document.getElementById("scan-import-error").textContent = "Nichts ausgewählt.";
      return;
    }
    try {
      await api(`/api/customers/${customerId}/general-devices/import-commit`, {
        method: "POST",
        body: JSON.stringify({ creates, updates }),
      });
      const summaryRows = [
        ...creates.map((r) => ({ ...r, _aktion: "Neu" })),
        ...updates.map((r) => ({ ...r, _aktion: "Aktualisiert" })),
      ];
      renderImportSummaryScreen(container, customerId, rt, {
        title: "Import-Ergebnis: Netzwerk-Scan",
        sections: [
          {
            heading: "Geräte",
            rows: summaryRows,
            columns: [
              { label: "Aktion", value: (r) => r._aktion },
              { label: "Name", value: (r) => r.name },
              { label: "IP-Adresse", value: (r) => r.ip_adresse },
              { label: "MAC-Adresse", value: (r) => r.mac_adresse },
              { label: "Gerätetyp", value: (r) => r.geraetetyp },
              { label: "Standort", value: (r) => r.standort },
            ],
          },
        ],
      });
    } catch (err) {
      document.getElementById("scan-import-error").textContent = err.message;
    }
  });
}

// change: {old, new} | undefined. Shows a strike-through old value → the new one when something
// changed, otherwise just the plain current value.
function diffCellHtml(change, currentValue) {
  if (!change) return escapeHtml(currentValue || "");
  return `<span class="diff-old">${escapeHtml(change.old || "–")}</span> → <span class="diff-new">${escapeHtml(
    change.new
  )}</span>`;
}

// --- Kombinierter Geräte-Import: Windows-Export + Netzwerk-Scan (Advanced IP Scanner) + RMM-Export ---
// One upload step accepting up to three optional files, merged server-side into one deduplicated
// device list (server.js's mergeDeviceSources) instead of three separate imports the admin would
// otherwise have to reconcile by hand. Server/Netzwerk-Übersicht/Benutzer only appear when a
// Windows-Export was included (only that source can provide them); the device list itself can come
// from any combination of the three, and merges across sources when the same physical device shows
// up in more than one (matched by MAC, else by name). An RMM export's "Letzte Anmeldung" auto-links
// the matching user to that device on commit — more reliable than guessing from name similarity.
async function renderCombinedImportStep1(container, customerId, rt, preselectLocationId) {
  const { locations } = await api(`/api/customers/${customerId}/locations`);
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <div class="crumb"><a href="#" id="ci-back">← Zurück zur Liste</a></div>
        <h1>Geräte-Import</h1>
      </div>
    </div>
    <p class="muted">
      Bis zu drei Quellen gleichzeitig hochladen — werden zu einer gemeinsamen Übersicht
      zusammengeführt (Duplikate über MAC-Adresse/Name erkannt), bevor irgendetwas gespeichert wird.
      Mindestens eine Datei wählen.
    </p>
    ${
      locations.length > 1
        ? `<div class="field is-narrow">
             <label for="ci-location">Standort <span class="muted">(für DHCP-Filter &amp; Netzwerk-Übersicht)</span></label>
             <select id="ci-location">${locations
               .map(
                 (l) =>
                   `<option value="${l.id}" ${String(l.id) === String(preselectLocationId) ? "selected" : ""}>${escapeHtml(l.name)}</option>`
               )
               .join("")}</select>
           </div>`
        : ""
    }
    <div class="field-grid">
      <div class="field">
        <label>Windows-Server-Export</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Server, Netzwerk-Daten, Benutzer, ggf. Domänen-PCs (PowerShell-Skript).</p>
        <div class="cluster">
          <a class="btn btn-ghost" href="/export-windows-server.ps1" download>Skript herunterladen</a>
          <input type="file" id="ci-windows-input" accept=".json" hidden>
          <button type="button" class="btn btn-ghost" id="ci-windows-choose">Datei wählen</button>
          <span id="ci-windows-name" class="muted"></span>
        </div>
      </div>
      <div class="field">
        <label>Netzwerk-Scan (Advanced IP Scanner)</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Findet auch Geräte ohne Windows/Domäne (Drucker, NAS, PCs in Arbeitsgruppen ...).</p>
        <div class="cluster">
          <input type="file" id="ci-scan-input" accept=".csv,.xml,.html,.htm,.txt" hidden>
          <button type="button" class="btn btn-ghost" id="ci-scan-choose">Datei wählen</button>
          <span id="ci-scan-name" class="muted"></span>
        </div>
      </div>
      <div class="field">
        <label>RMM-Export</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Nicht jeder Kunde hat unser RMM-Tool — falls ja, liefert es die reichhaltigsten Daten (Seriennummer, Garantie, letzter Benutzer).</p>
        <div class="cluster">
          <input type="file" id="ci-rmm-input" accept=".csv" hidden>
          <button type="button" class="btn btn-ghost" id="ci-rmm-choose">Datei wählen</button>
          <span id="ci-rmm-name" class="muted"></span>
        </div>
      </div>
    </div>
    <div class="mt-5">
      <button type="button" class="btn btn-primary" id="ci-continue" disabled>Weiter</button>
    </div>
    <div class="field-error" id="ci-error"></div>
  `;
  document.getElementById("ci-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });

  const files = { windows: null, scan: null, rmm: null };
  const continueBtn = document.getElementById("ci-continue");
  function wireFilePicker(key, inputId, chooseId, nameId) {
    const input = document.getElementById(inputId);
    document.getElementById(chooseId).addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      files[key] = input.files[0] || null;
      document.getElementById(nameId).textContent = files[key] ? files[key].name : "";
      continueBtn.disabled = !files.windows && !files.scan && !files.rmm;
    });
  }
  wireFilePicker("windows", "ci-windows-input", "ci-windows-choose", "ci-windows-name");
  wireFilePicker("scan", "ci-scan-input", "ci-scan-choose", "ci-scan-name");
  wireFilePicker("rmm", "ci-rmm-input", "ci-rmm-choose", "ci-rmm-name");

  continueBtn.addEventListener("click", async () => {
    continueBtn.disabled = true;
    continueBtn.textContent = "Lade...";
    document.getElementById("ci-error").textContent = "";
    const fd = new FormData();
    if (files.windows) fd.append("windowsFile", files.windows);
    if (files.scan) fd.append("scanFile", files.scan);
    if (files.rmm) fd.append("rmmFile", files.rmm);
    const locationSelect = document.getElementById("ci-location");
    if (locationSelect) fd.append("location_id", locationSelect.value);
    try {
      const res = await fetch(`/api/customers/${customerId}/combined-import/preview`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.needsLocation) throw new Error("Bitte zuerst einen Standort auswählen.");
      if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
      renderCombinedImportStep2(container, customerId, rt, data);
    } catch (err) {
      document.getElementById("ci-error").textContent = err.message;
      continueBtn.disabled = false;
      continueBtn.textContent = "Weiter";
    }
  });
}

const CI_NETWORK_FIELDS = [
  { key: "domaene", label: "Domäne" },
  { key: "dns", label: "DNS" },
  { key: "gateway", label: "Gateway" },
  { key: "ip_adressbereich", label: "IP-Adressbereich" },
  { key: "dhcp_bereich", label: "DHCP-Bereich" },
  { key: "oeffentliche_ip", label: "Öffentliche IP" },
  { key: "domaenen_admin", label: "Domänen-Admin" },
];

// Warum ein Gerät aus dem Import einem vorhandenen zugeordnet wurde — in der Sprache, in der man es
// auch beurteilen kann: die MAC ist so nah an einem Beweis wie es hier wird, der Name ist verlässlich,
// die IP allein ist nur ein Verdacht (DHCP vergibt Adressen neu).
const MATCH_REASON_LABELS = {
  mac: "gleiche MAC-Adresse",
  name: "gleicher Name",
  ip: "nur gleiche IP — bitte prüfen",
};

function renderCombinedImportStep2(container, customerId, rt, data) {
  const { server, serverExisting, network, users, devices, locationId, duplicateGroups, locations } = data;
  const hasNetworkData = network && CI_NETWORK_FIELDS.some((f) => network[f.key]);
  const locationName = (id) => locations?.find((l) => String(l.id) === String(id))?.name || "";
  const matchedCount = devices.filter((d) => d.match && d.defaultMode === "update").length;
  const conflictCount = devices.reduce((n, d) => n + (d.defaultMode === "update" ? d.conflicts.length : 0), 0);
  const skippedCount = devices.filter((d) => d.skipReason).length;
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <h1>Import-Vorschau</h1>
        <p class="muted">${devices.length} Gerät(e)${users.length ? `, ${users.length} Benutzer` : ""} gefunden.</p>
      </div>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="ci-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="ci-commit">Übernehmen</button>
      </div>
    </div>
    ${
      !server
        ? ""
        : `<h2>Server</h2>
    ${
      serverExisting
        ? `<p class="muted">Bereits dokumentiert als „${escapeHtml(
            serverExisting.name
          )}" — Benutzer werden damit verknüpft, es wird kein neues Gerät angelegt.</p>
           <input type="hidden" id="ci-server-existing-id" value="${serverExisting.id}">`
        : `<div class="table-wrap"><table class="data-table">
      <thead><tr><th></th><th>Name</th><th>IP-Adresse</th><th>Betriebssystem</th><th>Bemerkungen</th></tr></thead>
      <tbody><tr>
        <td><input type="checkbox" id="ci-server-include" checked></td>
        <td><input type="text" id="ci-server-name" value="${escapeHtml(server.name)}"></td>
        <td><input type="text" id="ci-server-ip" value="${escapeHtml(server.ip_adresse)}"></td>
        <td><input type="text" id="ci-server-os" value="${escapeHtml(server.os)}"></td>
        <td><input type="text" id="ci-server-bemerkungen" value="${escapeHtml(server.bemerkungen)}"></td>
      </tr></tbody>
    </table></div>`
    }
    <h2>Netzwerk-Übersicht</h2>
    <label class="check">
      <input type="checkbox" id="ci-network-include" ${hasNetworkData ? "checked" : ""}>
      Erkannte Werte in die Netzwerk-Übersicht des Kunden übernehmen (überschreibt nur leere Felder, nie bereits vorhandene Angaben)
    </label>
    <div class="table-wrap"><table class="data-table">
      <thead><tr>${CI_NETWORK_FIELDS.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
      <tbody><tr>
        ${CI_NETWORK_FIELDS.map(
          (f) => `<td><input type="text" class="ci-network-field" data-key="${f.key}" value="${escapeHtml((network && network[f.key]) || "")}"></td>`
        ).join("")}
      </tr></tbody>
    </table></div>
    <h2>Benutzer</h2>
    ${
      users.length === 0
        ? `<p class="muted">Keine Benutzer in der Datei gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="ci-users-table">
      <thead><tr><th></th><th>Benutzer</th><th>E-Mail</th><th>Passwort</th><th>Sonstiges</th></tr></thead>
      <tbody>
        ${users
          .map(
            (u, i) => `
          <tr data-idx="${i}">
            <td><input type="checkbox" class="ci-user-include" ${!u.alreadyExists && u.includeDefault !== false ? "checked" : ""}></td>
            <td>
              <input type="text" class="ci-user-name" value="${escapeHtml(u.benutzer)}">
              ${u.alreadyExists ? `<div class="hint">bereits vorhanden</div>` : ""}
              ${
                // Karteileichen kommen abgewählt, aber mit Begründung — ein AD ohne je gelöschte
                // Konten ist der Normalfall, und 40 tote Benutzer in der Doku helfen niemandem.
                u.disabled ? `<div class="hint">im AD deaktiviert</div>` : ""
              }
              ${
                typeof u.inactiveDays === "number" && u.inactiveDays > 365
                  ? `<div class="hint">seit ${u.inactiveDays} Tagen nicht angemeldet</div>`
                  : ""
              }
            </td>
            <td><input type="text" class="ci-user-email" value="${escapeHtml(u.email)}"></td>
            <td>${passwordInputHtml(`ci-user-pw-${i}`, `ci-user-pw-${i}`, "")}</td>
            <td><input type="text" class="ci-user-sonstiges" value="${escapeHtml(u.sonstiges)}"></td>
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }`
    }
    ${
      !duplicateGroups || duplicateGroups.length === 0
        ? ""
        : `<h2>Doppel-Einträge im Bestand (${duplicateGroups.length})</h2>
    <p class="muted">Diese Geräte stehen schon vor diesem Import mehrfach in der Doku. Zusammenführen behält den ältesten Eintrag (mit seinen Tags, Verknüpfungen und Benutzern) und übernimmt aus den anderen alles, was dort ausgefüllt ist.</p>
    <div id="ci-duplicates">
      ${duplicateGroups
        .map(
          (g, gi) => `
        <div class="dup-group" data-idx="${gi}">
          <label class="dup-merge-toggle">
            <input type="checkbox" class="ci-dup-include"> Zusammenführen <span class="muted">(${MATCH_REASON_LABELS[g.reason] || g.reason})</span>
          </label>
          <table class="data-table">
            <thead><tr><th>Behalten</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th></tr></thead>
            <tbody>
              ${g.rows
                .map(
                  (r) => `
                <tr>
                  <td><input type="radio" name="ci-dup-keep-${gi}" value="${r.id}" ${r.id === g.keepId ? "checked" : ""}></td>
                  <td>${escapeHtml(r.name || "")}</td>
                  <td class="mono">${escapeHtml(r.ip_adresse || "")}</td>
                  <td class="mono">${escapeHtml(r.mac_adresse || "")}</td>
                  <td>${escapeHtml(r.geraetetyp || "")}</td>
                  <td>${escapeHtml(r.os || "")}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
        )
        .join("")}
    </div>`
    }
    <h2>Geräte</h2>
    ${
      matchedCount === 0
        ? ""
        : `<p class="muted">${matchedCount} davon sind schon dokumentiert und werden ergänzt statt neu angelegt${
            conflictCount > 0 ? ` — ${conflictCount} Feld(er) widersprechen der bisherigen Doku und stehen unten zur Wahl` : ""
          }.</p>`
    }
    ${
      skippedCount === 0
        ? ""
        : `<p class="muted">${skippedCount} Gerät(e) mit DHCP-Adresse stehen nicht in der Rechnerliste des Skripts und sind auf „Ignorieren" vorausgewählt — sie stehen unten mit Begründung und können einzeln übernommen werden.</p>`
    }
    ${
      devices.length === 0
        ? `<p class="muted">Keine Geräte gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="ci-devices-table">
      <thead><tr><th>Aktion</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th><th>Quelle(n)</th><th>Letzter Benutzer</th></tr></thead>
      <tbody>
        ${devices
          .map((d, i) => {
            const isUpdate = d.defaultMode === "update";
            const changeCount = d.fills.length + d.appends.length + d.conflicts.length;
            return `
          <tr class="ci-device-row" data-idx="${i}">
            <td>
              <select class="ci-device-mode">
                ${
                  d.match
                    ? `<option value="update" ${isUpdate && d.includeDefault ? "selected" : ""}>Ergänzen</option>`
                    : ""
                }
                <option value="create" ${!isUpdate && d.includeDefault ? "selected" : ""}>Neu anlegen</option>
                <option value="skip" ${d.includeDefault ? "" : "selected"}>Ignorieren</option>
              </select>
            </td>
            <td>
              <input type="text" class="ci-device-name" value="${escapeHtml(d.name)}">
              ${
                d.match
                  ? `<div class="hint">↔ „${escapeHtml(d.match.name)}" · ${escapeHtml(
                      MATCH_REASON_LABELS[d.match.reason] || d.match.reason
                    )}</div>`
                  : ""
              }
              ${
                d.skipReason ? `<div class="hint">${escapeHtml(d.skipReason)}</div>` : ""
              }
              ${
                typeof d.inactiveDays === "number" && d.inactiveDays > 365
                  ? `<div class="hint">seit ${d.inactiveDays} Tagen nicht angemeldet</div>`
                  : ""
              }
              ${d.disabled ? `<div class="hint">im AD deaktiviert</div>` : ""}
              ${
                d.suggestedLocationId
                  ? `<div class="hint">Standort: ${escapeHtml(locationName(d.suggestedLocationId))}</div>`
                  : ""
              }
            </td>
            <td><input type="text" class="ci-device-ip mono" value="${escapeHtml(d.ip_adresse)}"></td>
            <td class="mono">${escapeHtml(d.mac_adresse)}</td>
            <td><input type="text" class="ci-device-typ" value="${escapeHtml(d.geraetetyp)}"></td>
            <td><input type="text" class="ci-device-os" value="${escapeHtml(d.os)}"></td>
            <td>${escapeHtml(d.sources.join(", "))}</td>
            <td>${
              d.lastLogonUser
                ? `<span title="Wird beim Übernehmen automatisch mit diesem Gerät verknüpft, falls der Benutzername passt">${escapeHtml(
                    d.lastLogonUser
                  )}</span>`
                : "—"
            }</td>
          </tr>
          ${
            !d.match || changeCount === 0
              ? ""
              : `<tr class="ci-detail-row" data-for="${i}">
            <td colspan="8">
              <div class="import-diff">
                ${
                  d.fills.length + d.appends.length === 0
                    ? ""
                    : `<div class="diff-fills"><strong>Wird ergänzt:</strong> ${[...d.fills, ...d.appends]
                        .map((f) => `${escapeHtml(f.label)} → ${escapeHtml(f.value)}`)
                        .join(" · ")}</div>`
                }
                ${d.conflicts
                  .map(
                    (c) => `
                  <div class="diff-conflict">
                    <span class="diff-label">${escapeHtml(c.label)}</span>
                    <label><input type="radio" name="ci-conf-${i}-${escapeHtml(c.field)}" value="old" ${
                      c.defaultNew ? "" : "checked"
                    }> bisher: <span class="mono">${escapeHtml(c.oldValue)}</span></label>
                    <label><input type="radio" name="ci-conf-${i}-${escapeHtml(c.field)}" value="new" ${
                      c.defaultNew ? "checked" : ""
                    }> neu: <span class="mono">${escapeHtml(c.newValue)}</span></label>
                    <span class="muted">${c.sources.length ? `laut ${escapeHtml(c.sources.join(", "))}` : ""}</span>
                  </div>`
                  )
                  .join("")}
              </div>
            </td>
          </tr>`
          }`;
          })
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="field-error" id="ci-import-error"></div>
  `;
  wirePasswordInputs(container);
  document.getElementById("ci-cancel").addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("ci-commit").addEventListener("click", async () => {
    const existingIdEl = document.getElementById("ci-server-existing-id");
    const serverIncludeEl = document.getElementById("ci-server-include");
    const serverPayload = !server
      ? { include: false }
      : existingIdEl
      ? { include: true, existingId: existingIdEl.value }
      : {
          include: serverIncludeEl ? serverIncludeEl.checked : false,
          name: document.getElementById("ci-server-name").value,
          ip_adresse: document.getElementById("ci-server-ip").value,
          os: document.getElementById("ci-server-os").value,
          bemerkungen: document.getElementById("ci-server-bemerkungen").value,
          geraetetyp: "Server",
        };
    const networkIncludeEl = document.getElementById("ci-network-include");
    const networkPayload = { include: networkIncludeEl ? networkIncludeEl.checked : false };
    document.querySelectorAll(".ci-network-field").forEach((input) => {
      networkPayload[input.dataset.key] = input.value;
    });
    const usersPayload = [];
    document.querySelectorAll("#ci-users-table tbody tr").forEach((tr) => {
      if (!tr.querySelector(".ci-user-include").checked) return;
      const idx = Number(tr.dataset.idx);
      usersPayload.push({
        include: true,
        benutzer: tr.querySelector(".ci-user-name").value,
        email: tr.querySelector(".ci-user-email").value,
        passwort: document.getElementById(`ci-user-pw-${idx}`).value,
        sonstiges: tr.querySelector(".ci-user-sonstiges").value,
      });
    });
    // Zwei Wege pro Gerät: "Ergänzen" schickt nur die tatsächlich gewählten Felder an den
    // vorhandenen Eintrag, "Neu anlegen" das ganze Gerät wie bisher. Die Werte aus den Eingabefeldern
    // gelten für den Neu-Anlegen-Weg; beim Ergänzen zählt ausschließlich, was der Abgleich
    // vorgeschlagen und der Nutzer bestätigt hat.
    const devicesPayload = [];
    document.querySelectorAll("#ci-devices-table tbody tr.ci-device-row").forEach((tr) => {
      const mode = tr.querySelector(".ci-device-mode").value;
      if (mode === "skip") return;
      const idx = Number(tr.dataset.idx);
      const d = devices[idx];
      if (mode === "update" && d.match) {
        // Geschickt wird das Kandidaten-Gerät plus die Konflikt-Entscheidungen, nicht die fertigen
        // Feldwerte: der Server rechnet den Abgleich beim Speichern gegen den dann aktuellen
        // Datenstand neu (siehe applyImportUpdate — ein vorher zusammengeführter Doppel-Eintrag hat
        // die Zeile womöglich gerade erst verändert).
        const choices = {};
        d.conflicts.forEach((c) => {
          const chosen = document.querySelector(`input[name="ci-conf-${idx}-${c.field}"]:checked`);
          if (chosen) choices[c.field] = chosen.value;
        });
        devicesPayload.push({
          include: true,
          mode: "update",
          matchId: d.match.id,
          candidate: {
            name: d.name,
            ip_adresse: d.ip_adresse,
            mac_adresse: d.mac_adresse,
            os: d.os,
            geraetetyp: d.geraetetyp,
            standort: d.standort,
            bemerkungen: d.bemerkungen,
          },
          choices,
          name: d.name,
          isVm: !!d.isVm,
          sources: d.sources,
        });
        return;
      }
      devicesPayload.push({
        include: true,
        mode: "create",
        name: tr.querySelector(".ci-device-name").value,
        ip_adresse: tr.querySelector(".ci-device-ip").value,
        mac_adresse: d.mac_adresse || "",
        geraetetyp: tr.querySelector(".ci-device-typ").value,
        os: tr.querySelector(".ci-device-os").value,
        standort: d.standort || "",
        bemerkungen: d.bemerkungen || "",
        sources: d.sources,
        lastLogonUser: d.lastLogonUser || "",
        isVm: !!d.isVm,
        location_id: d.suggestedLocationId || null,
      });
    });
    const mergesPayload = [];
    document.querySelectorAll("#ci-duplicates .dup-group").forEach((groupEl) => {
      if (!groupEl.querySelector(".ci-dup-include").checked) return;
      const gi = Number(groupEl.dataset.idx);
      const group = duplicateGroups[gi];
      const keepId = Number(document.querySelector(`input[name="ci-dup-keep-${gi}"]:checked`).value);
      mergesPayload.push({ keepId, dropIds: group.rows.map((r) => r.id).filter((id) => id !== keepId) });
    });
    if (
      !serverPayload.include &&
      usersPayload.length === 0 &&
      devicesPayload.length === 0 &&
      mergesPayload.length === 0 &&
      !networkPayload.include
    ) {
      document.getElementById("ci-import-error").textContent = "Nichts ausgewählt.";
      return;
    }
    try {
      const result = await api(`/api/customers/${customerId}/combined-import/commit`, {
        method: "POST",
        body: JSON.stringify({
          server: serverPayload,
          networkOverview: networkPayload,
          users: usersPayload,
          devices: devicesPayload,
          merges: mergesPayload,
          location_id: locationId,
        }),
      });
      const sections = [];
      const deviceColumns = recordTypeColumns(RECORD_TYPES.find((r) => r.key === "general-devices"));
      if (result.server) sections.push({ heading: "Server", rows: [result.server], columns: deviceColumns });
      if (result.users.length > 0) {
        sections.push({
          heading: "Benutzer",
          rows: result.users,
          columns: recordTypeColumns(RECORD_TYPES.find((r) => r.key === "users")),
        });
      }
      if (result.devices.length > 0) sections.push({ heading: "Neu angelegte Geräte", rows: result.devices, columns: deviceColumns });
      if (result.updatedDevices && result.updatedDevices.length > 0) {
        sections.push({ heading: "Ergänzte Geräte", rows: result.updatedDevices, columns: deviceColumns });
      }
      const extras = [
        result.autoLinkedCount > 0 ? `${result.autoLinkedCount} Benutzer automatisch verknüpft` : "",
        result.vmLinks > 0 ? `${result.vmLinks} VMs mit ihrem Host verknüpft` : "",
        result.merges && result.merges.length > 0 ? `${result.merges.length} Doppel-Einträge zusammengeführt` : "",
      ].filter(Boolean);
      // Eine Gruppe mit zwei RMM-Agenten o. ä. bleibt unzusammengeführt (device-merge.js) — gesagt,
      // nicht verschwiegen.
      if (Array.isArray(result.mergeErrors) && result.mergeErrors.length > 0) {
        stackDialog.warn(`${result.mergeErrors.length} Doppel-Eintrag-Gruppe(n) nicht zusammengeführt: ${result.mergeErrors[0].error}`);
      }
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Geräte-Import${extras.length > 0 ? ` (${extras.join(", ")})` : ""}`,
        sections,
      });
    } catch (err) {
      document.getElementById("ci-import-error").textContent = err.message;
    }
  });
}

// --- Doppel-Einträge finden (eigenes Werkzeug, unabhängig vom Import) ---
// Dieselbe Erkennung, die der Import-Abgleich benutzt (server-seitig in device-match.js), hier für
// den Bestand allein — man muss also nicht erst etwas importieren, um aufzuräumen.
// Was an einem Gerät hängt und beim Zusammenführen mitwandert (Vorschau, Tiefen-Audit A1).
function dupCarriesText(c) {
  if (!c) return "";
  const parts = [];
  const add = (n, one, many) => n > 0 && parts.push(`${n} ${n === 1 ? one : many}`);
  add(c.agents, "RMM-Agent", "RMM-Agenten");
  add(c.policies, "Richtlinie", "Richtlinien");
  add(c.snmpTargets, "SNMP-Ziel", "SNMP-Ziele");
  add(c.relations, "Verknüpfung", "Verknüpfungen");
  add(c.documentLinks, "Dokument", "Dokumente");
  add(c.attachments, "Anhang", "Anhänge");
  add(c.linkedUsers, "Benutzer", "Benutzer");
  add(c.tags, "Tag", "Tags");
  return parts.join(", ");
}

async function renderDuplicatesScreen(container, customerId, rt) {
  container.innerHTML = loadingHtml("Suche Doppel-Einträge...");
  const { groups } = await api(`/api/customers/${customerId}/general-devices/duplicates`);
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <div class="crumb"><a href="#" id="dup-back">← Zurück zur Liste</a></div>
        <h1>Doppel-Einträge</h1>
      </div>
    </div>
    ${
      groups.length === 0
        ? `<div class="empty-state">
             <h2>Keine Doppel-Einträge gefunden</h2>
             <p>Kein Gerät steht mit gleicher MAC-Adresse oder gleichem Namen mehrfach in der Doku.</p>
           </div>`
        : `<p class="muted">${groups.length} mögliche Doppel-Eintr${groups.length === 1 ? "ag" : "äge"}.
           Zusammenführen behält den gewählten Eintrag und übernimmt aus den anderen jedes Feld, das dort ausgefüllt ist und beim
           behaltenen fehlt. Verknüpfungen, Dokumente, Anhänge, Benutzer, Tags und RMM-Agent wandern mit; die anderen Einträge
           liegen danach 30 Tage im Papierkorb, alte Links auf ihre Geräteakte führen zum behaltenen Eintrag.</p>
      ${groups
        .map(
          (g, gi) => `
        <div class="dup-group" data-idx="${gi}">
          <div class="dup-group-head">
            <span class="muted">${escapeHtml(MATCH_REASON_LABELS[g.reason] || g.reason)}</span>
            ${
              can("doku.delete") && !(g.conflicts || []).length
                ? `<button type="button" class="btn btn-ghost btn-sm dup-merge-btn" data-idx="${gi}">Zusammenführen</button>`
                : ""
            }
          </div>
          ${
            (g.conflicts || []).length
              ? `<div class="callout callout-warn" role="status"><p>! Nicht zusammenführbar: ${escapeHtml(g.conflicts.join(", "))}.
                 Bitte zuerst im RMM trennen.</p></div>`
              : ""
          }
          <table class="data-table">
            <thead><tr><th>Behalten</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th><th>Hängt daran</th><th>Angelegt</th></tr></thead>
            <tbody>
              ${g.rows
                .map(
                  (r) => `
                <tr>
                  <td><input type="radio" name="dup-keep-${gi}" value="${r.id}" ${r.id === g.keepId ? "checked" : ""}></td>
                  <td>${escapeHtml(r.name || "")}</td>
                  <td class="mono">${escapeHtml(r.ip_adresse || "")}</td>
                  <td class="mono">${escapeHtml(r.mac_adresse || "")}</td>
                  <td>${escapeHtml(r.geraetetyp || "")}</td>
                  <td>${escapeHtml(r.os || "")}</td>
                  <td class="muted">${escapeHtml(dupCarriesText(r.carries)) || "–"}</td>
                  <td class="muted">${escapeHtml(formatDateDe(r.created_at))}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
          ${
            Object.keys(g.fills).length === 0
              ? ""
              : `<p class="mt-1 mb-0 mx-0 muted">Wird übernommen: ${Object.entries(g.fills)
                  .map(([field, value]) => `${escapeHtml(field)} → ${escapeHtml(value)}`)
                  .join(" · ")}</p>`
          }
        </div>`
        )
        .join("")}`
    }
    <div class="field-error" id="dup-error"></div>
  `;
  document.getElementById("dup-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  container.querySelectorAll(".dup-merge-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const gi = Number(btn.dataset.idx);
      const group = groups[gi];
      const keepId = Number(document.querySelector(`input[name="dup-keep-${gi}"]:checked`).value);
      const dropIds = group.rows.map((r) => r.id).filter((id) => id !== keepId);
      const keeper = group.rows.find((r) => r.id === keepId);
      if (!await stackDialog.confirm(`„${keeper.name}" behalten und ${dropIds.length} weitere(n) Eintrag/Einträge damit zusammenführen? Die anderen liegen danach 30 Tage im Papierkorb.`))
        return;
      btn.disabled = true;
      try {
        await api(`/api/customers/${customerId}/general-devices/merge`, {
          method: "POST",
          body: JSON.stringify({ keepId, dropIds }),
        });
        renderDuplicatesScreen(container, customerId, rt);
      } catch (err) {
        document.getElementById("dup-error").textContent = err.message;
        btn.disabled = false;
      }
    });
  });
}

// Die eigene Seite „Ablaufende Lizenzen" gibt es seit dem 21.09.2026 nicht mehr: sie ist in der
// Ansicht #/datenpflege/fristen aufgegangen, die dasselbe für Lizenzen UND für die Ablauffelder der Assets
// zeigt (assets-ui.js, renderAblaufView). /api/licenses/expiring bleibt als Endpunkt bestehen —
// das Ablauf-Dashboard benutzt dieselbe Abfrage serverseitig weiter.

// --- Änderungsverlauf (audit log) ---
const AUDIT_ACTION_LABELS = { created: "angelegt", updated: "geändert", deleted: "gelöscht", exported: "exportiert",
  denied: "abgelehnt", error: "fehlgeschlagen", enrolled: "registriert", received: "eingegangen", reviewed: "geprüft",
  discarded: "verworfen", msi_downloaded: "Installationspaket geladen",
  // Neu 2026-09-22: der Agent meldet sich bei der Deinstallation selbst ab (AP-5), ein
  // aufgedecktes Passwort hinterlässt eine Spur (AP-7), und der Massenwiderruf eines
  // Enrollment-Profils ist eine eigene Handlung (AP-8).
  deregistered: "abgemeldet", "secret-revealed": "Passwort angesehen", "secret-copied": "Passwort kopiert", "revoke-agents": "Agenten gesperrt",
  revoked: "widerrufen" };
// Ergebnis eines Eintrags (seit Migration 006). "ok" wird nicht angezeigt — das ist der Normalfall.
const AUDIT_RESULT_LABELS = { denied: "abgelehnt", error: "Fehler" };
const AUDIT_ENTITY_LABELS = {
  customer: "Kunde",
  rack: "Schrank",
  device: "Gerät",
  connection: "Verbindung",
  network_overview: "Netzwerk-Übersicht",
  general_device: "Gerät (allgemein)",
  user: "Benutzer",
  provider: "Provider",
  access_credential: "Zugangsdaten",
  license: "Lizenz",
  vlan: "VLAN",
  location: "Standort",
  wlan: "WLAN",
  note: "Notiz",
  tag: "Tag",
};

function auditRowHtml(e, showCustomer) {
  const when = window.stackFormat.dateTimeSeconds(e.created_at);
  const entityLabel = AUDIT_ENTITY_LABELS[e.entity_type] || escapeHtml(e.entity_type);
  const actionLabel = AUDIT_ACTION_LABELS[e.action] || escapeHtml(e.action);
  // Ergebnis als Text UND Farbe (nicht nur Farbe — Regel aus dem Barrierefreiheits-Durchgang).
  const resultLabel = AUDIT_RESULT_LABELS[e.result];
  const resultHtml = resultLabel ? ` <span class="audit-result audit-result-${escapeHtml(e.result)}">${resultLabel}</span>` : "";
  // Anfragekennung als Link auf den gefilterten Verlauf; Herkunft nur, wenn der Server sie
  // mitgibt (nur Admins, Kap. 163).
  const traceParts = [];
  if (e.request_id) traceParts.push(`<a href="#/datenpflege/verlauf?request=${encodeURIComponent(e.request_id)}" title="Alle Einträge dieser Anfrage">Anfrage ${escapeHtml(e.request_id.slice(0, 8))}</a>`);
  if (e.source_ip) traceParts.push(escapeHtml(e.source_ip));
  return `<div class="list-row">
    <div>
      <div class="name">${entityLabel} "${escapeHtml(e.entity_name)}" ${actionLabel}${resultHtml}${
    showCustomer && e.customer_name ? ` · ${escapeHtml(e.customer_name)}` : ""
  }</div>
      <div class="meta">${when} · ${escapeHtml(e.actor)}${e.detail ? " · " + escapeHtml(e.detail) : ""}${
    traceParts.length ? ` · <span class="audit-trace">${traceParts.join(" · ")}</span>` : ""
  }</div>
    </div>
  </div>`;
}

// Was a flat LIMIT 300 with no way to see anything older — a "Mehr laden" button (same pattern as
// know.emha.app's entry list) pages through offsets instead of that entries just disappearing.
const AUDIT_LOG_PAGE_SIZE = 100;

async function renderAuditLog(customerId, requestId = "") {
  view.innerHTML = loadingHtml("Lädt Verlauf...");
  const baseQuery = new URLSearchParams();
  if (customerId) baseQuery.set("customer_id", customerId);
  if (requestId) baseQuery.set("request_id", requestId);
  const [{ entries, hasMore }, customer] = await Promise.all([
    api(`/api/audit-log?${baseQuery}`),
    customerId ? api(`/api/customers/${customerId}`).then((r) => r.customer) : Promise.resolve(null),
  ]);
  setHeaderPath(...(customer ? [[customer.name, `#/kunden/${customerId}`], "Verlauf"] : ["Änderungsverlauf"]));
  view.innerHTML = `
    <div class="view-header">
      <div>
        ${
          customer
            ? `<div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(
                customer.name
              )}</a></div><h1>Verlauf</h1>`
            : `<div class="crumb"><a href="#/kunden">Kunden</a></div><h1>Änderungsverlauf</h1>`
        }
      </div>
    </div>
    ${
      requestId
        ? `<p class="muted audit-filter">Gefiltert nach Anfrage <code>${escapeHtml(requestId)}</code> ·
             <a href="#/datenpflege/verlauf${customerId ? "/" + customerId : ""}">alle Einträge</a></p>`
        : ""
    }
    ${
      entries.length === 0
        ? `<p class="muted">${requestId ? "Zu dieser Anfrage gibt es keine Einträge." : "Noch keine Änderungen protokolliert."}</p>`
        : `<div class="list" id="audit-list">${entries.map((e) => auditRowHtml(e, !customer)).join("")}</div>
           <button type="button" class="btn btn-ghost load-more-btn ${hasMore ? "" : "hidden"}" id="audit-load-more">Mehr laden</button>`
    }
  `;
  const loadMoreBtn = document.getElementById("audit-load-more");
  if (loadMoreBtn) {
    let offset = entries.length;
    loadMoreBtn.addEventListener("click", async () => {
      loadMoreBtn.disabled = true;
      const moreQuery = new URLSearchParams(baseQuery);
      moreQuery.set("offset", String(offset));
      const url = `/api/audit-log?${moreQuery}`;
      const more = await api(url);
      document.getElementById("audit-list").insertAdjacentHTML("beforeend", more.entries.map((e) => auditRowHtml(e, !customer)).join(""));
      offset += more.entries.length;
      loadMoreBtn.classList.toggle("hidden", !more.hasMore);
      loadMoreBtn.disabled = false;
    });
  }
}

// Erst routen, wenn auch die nach app.js eingebundenen Dateien (documents-ui.js … completeness-ui.js)
// ausgeführt sind. Vorher lief route() gleich nach /api/me — kam die Antwort schneller als die
// restlichen Skripte (kalter Cache direkt nach einem Deploy), brach die Kundenliste mit
// „mountCompletenessBadges is not defined" ab (live gesehen 2026-09-23; heute loadCompletenessScores).
const domReady = document.readyState === "loading"
  ? new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
  : Promise.resolve();
// Live-Check N3: ein alter Link als echter Pfad (/kunden/7/vlans) — der Server liefert index.html,
// gelesen wird aber nur der Hash. Pfad → Hash (nav-map.js), dann routet legacyRedirect weiter.
const pathHash = window.dokuNav && window.dokuNav.pathToHash(window.location.pathname, window.location.hash);
if (pathHash) history.replaceState(null, "", "/" + window.location.search + pathHash);
Promise.all([loadMe(), domReady]).then(() => route());

// ============================================================================
// Geräteansicht (Master-Detail) und Agent-Installation
// ----------------------------------------------------------------------------
// Links die Geräte des Kunden, rechts das gewählte Gerät — das Muster, das jedes
// größere RMM benutzt, und aus einem guten Grund: wer ein Problem sucht, klickt
// sich durch Geräte, und eine eigene Seite pro Gerät bedeutet nach jedem Klick
// zurück zur Liste und erneut scrollen.
// ============================================================================

let deviceViewState = { customerId: null, items: [], filter: "", total: 0, agents: [], agentsAvailable: true, segment: "" };
const DEVICE_PAGE_SIZE = 100;
// Zeilenmenü der Geräteliste links (shared/row-menu.js) — Öffnen / neuer Tab / Link kopieren
// kommen vom gemeinsamen Menü.
if (window.stackRowMenu) {
  window.stackRowMenu.define("doku-rmm-device", (row) => {
    const cid = deviceViewState.customerId;
    const id = row.dataset.deviceId;
    return [
      { label: "Werkzeuge (Fernzugriff, Skripte)", href: `#/kunden/${cid}/geraete/${id}?tab=werkzeuge` },
      meState.canWrite && { label: "Bearbeiten", run: () => openDeviceEditDialog(cid, id) },
      meState.canWrite && { label: "Standort zuweisen", run: () => openBulkLocationDialog(cid, [Number(id)], () => route()) },
      { label: "Etikett drucken", run: () => openLabelsForDevices(cid, [Number(id)]) },
      can("doku.delete") && { label: "In den Papierkorb", danger: true, run: async () => { if (await trashRecordsBulk(GENERAL_DEVICES_RT(), [Number(id)], deviceViewState.items)) route(); } },
    ];
  });
}

// Wann gilt ein Gerät als "meldet sich"? Bis der Collector regelmäßig läuft
// (Stufe 2) ist last_seen_at der Zeitpunkt des letzten Importlaufs, danach der
// des letzten Kontakts. Die Schwellen sind absichtlich großzügig: ein Gerät,
// das sich alle fünf Minuten melden soll, ist nach zehn Minuten Stille
// auffällig, nicht nach sechs.
const DEVICE_ONLINE_MINUTES = 10;
const DEVICE_STALE_HOURS = 24;

// agent (optional): ein verknüpfter Agent zählt als Lebenszeichen. Vorher stand im Kopf
// „Noch nie gemeldet" neben „Agent 2.7.0, Kontakt vor 3 Tagen", weil nur der Collector-Zeitstempel
// des Geräts galt (Nutzer-Screenshot 2026-09-29).
function deviceStatus(device, agent) {
  const times = [device.last_seen_at, agent && (agent.last_heartbeat_at || agent.last_seen_at)].filter(Boolean).map((t) => new Date(t).getTime()).filter((t) => !Number.isNaN(t));
  if (!times.length) {
    return { key: "never", dot: "is-never", label: "Noch nie gemeldet" };
  }
  const ageMs = Date.now() - Math.max(...times);
  const minutes = ageMs / 60000;
  if (minutes <= DEVICE_ONLINE_MINUTES) {
    return { key: "online", dot: "is-ok", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
  }
  if (minutes <= DEVICE_STALE_HOURS * 60) {
    return { key: "recent", dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
  }
  return { key: "stale", dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMs)}` };
}

// Deutsche Relativzeit ohne Bibliothek. Intl.RelativeTimeFormat kann das zwar,
// braucht aber für jede Einheit eine eigene Entscheidung — und "vor 90 Minuten"
// statt "vor 2 Stunden" ist genau die Art Detail, die man dann doch von Hand
// nachbessert.
function relativeTimeDe(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return "vor wenigen Sekunden";
  const m = Math.round(s / 60);
  if (m < 60) return `vor ${m} Minute${m === 1 ? "" : "n"}`;
  const h = Math.round(m / 60);
  if (h < 24) return `vor ${h} Stunde${h === 1 ? "" : "n"}`;
  const d = Math.round(h / 24);
  if (d < 31) return `vor ${d} Tag${d === 1 ? "" : "en"}`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `vor ${mo} Monat${mo === 1 ? "" : "en"}`;
  return `vor über einem Jahr`;
}

// Eine Geräteliste je Kunde (Task 3, Navigations-Umbau Welle 1, 2026-09-28): Doku-Geräte UND
// RMM-Agenten in einer Zeile (device-list-merge.js, mergeDeviceRows) — ein Agent ohne verknüpftes
// Doku-Gerät fällt nicht mehr weg, sondern erscheint als eigene Zeile ("nur Agent", Review Focus
// 3). Agenten kommen best-effort dazu: ohne rmm.view liefert /agents 403 → keine Agent-Spalte,
// keine Fehlerkarte (Review Focus 1).
function toMergeDevice(d) {
  const tags = deviceViewState.tagsById ? deviceViewState.tagsById.get(d.id) || [] : [];
  return { id: d.id, name: d.name, type: d.geraetetyp || "", location: d.location_name || "", tags };
}
// Zustand des Agenten aus denselben Feldern, die agentContact schon nutzt — hier
// nur auf die fünf groben Zustände von mergeDeviceRows verdichtet, keine neue Logik.
function agentMergeState(a) {
  if (a.approval_pending_at) return "pending";
  if (a.status === "revoked") return "offline";
  const c = agentContact(a);
  if (c.dot === "is-ok") return "online";
  if (c.dot === "is-stale") return "warn";
  return "offline";
}
function toMergeAgent(a) {
  return {
    id: a.id,
    general_device_id: a.general_device_id,
    hostname: a.hostname,
    state: agentMergeState(a),
    type: a.device_type || "",
    location: a.location_name || "",
    // Fix-Runde 1 (I4): gesperrt/deinstalliert OHNE Gerät bekommt keine eigene "nur Agent"-Zeile
    // mehr (device-list-merge.js filtert das). Mit Gerät zählt der Zustand trotzdem mit — ein
    // gesperrter Zweitagent an einem sonst aktiven Gerät darf dessen Zeile nur dann verschlechtern,
    // wenn er wirklich der bessere (oder einzige) Zustand ist (dieselbe Datei, statePriority).
    retired: a.status === "revoked" || a.status === "disabled",
  };
}
const DEVICE_ROW_AGENT_STATE = {
  online: { dot: "is-ok", word: "Online" },
  warn: { dot: "is-stale", word: "Kontakt unregelmäßig" },
  offline: { dot: "is-never", word: "Offline" },
  pending: { dot: "is-stale", word: "wartet auf Freigabe" },
};
const DEVICE_SEGMENTS = [["", "Alle"], ["agent", "Mit Agent"], ["ohne", "Ohne Agent"], ["probleme", "Probleme"]];

// Normiert die Auswahl aus der Route (Zahl = Doku-Gerät, "agent-<id>" = Agent ohne Gerät) auf den
// Zeilenschlüssel aus mergeDeviceRows ("d<id>"/"a<id>").
function deviceRowKeyFor(selection) {
  if (selection == null) return null;
  const m = /^agent-(\d+)$/.exec(String(selection));
  if (m) return `a${m[1]}`;
  // F1: "r<id>" = Schrankgerät ohne Doku-Datensatz (Zeilenschlüssel ebenfalls r<id>).
  if (/^r\d+$/.test(String(selection))) return String(selection);
  return `d${selection}`;
}

function deviceSegmentedHtml(customerId, selection, segment, rows) {
  const M = window.dokuDeviceListMerge;
  const hrefFor = (seg) => {
    const p = new URLSearchParams();
    if (seg) p.set("filter", seg);
    const base = `#/kunden/${customerId}/geraete${selection != null ? `/${selection}` : ""}`;
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };
  // Review M6: ohne rmm.view (keine Agentendaten) gibt es nur „Alle" — dann keine Segmente.
  if (!deviceViewState.agentsAvailable) return "";
  return `<div class="segmented" id="dev-segmented" role="group" aria-label="Geräte filtern">${DEVICE_SEGMENTS.map(([key, label]) => {
    const n = M.filterRows(rows, key).length;
    const on = segment === key;
    return `<a class="seg-btn${on ? " is-active" : ""}" href="${hrefFor(key)}" data-seg="${key}"${on ? ' aria-current="page"' : ""}>${escapeHtml(label)} <span class="chip-count">${n}</span></a>`;
  }).join("")}</div>`;
}
// Fix-Runde 1 (I5): die Segmentzahlen aus DENSELBEN Zeilen wie renderDeviceRail neu setzen, statt
// sie nur einmal beim ersten Zeichnen zu berechnen — sonst weichen sie ab, sobald "Weitere laden"
// oder die Suche greift (die Rail zeigt dann etwas anderes als die Zahlen daneben behaupten).
function updateDeviceSegmentedCounts(rows) {
  const el = document.getElementById("dev-segmented");
  if (!el) return;
  const M = window.dokuDeviceListMerge;
  el.querySelectorAll(".seg-btn").forEach((a) => {
    const key = a.dataset.seg || "";
    const countEl = a.querySelector(".chip-count");
    if (countEl) countEl.textContent = String(M.filterRows(rows, key).length);
  });
}

// Kunde › Geräte (Abschluss-Fixrunde): EINE Liste je Kunde — Doku-Geräte, Agenten ohne Gerät und
// Schrankgeräte ohne Doku-Datensatz (F1), mit Typ-Filter und je Zeile Überwachung/offene Tickets
// (F3, wie früher „Alle Geräte" des Kunden). Darüber die Hinweisleiste: Verknüpfungsvorschläge
// Schrank ↔ Gerät (F2), wartende Agenten (Freigeben), Neuanmeldungen, eingegangenes Inventar (I1).
// Pflege der Doku-Geräte (Abschluss-Fixrunde 2, D2): alles in DERSELBEN Liste — „Gerät erfassen",
// „Importieren" (Netzwerk-Scan, Excel; Werkzeuge Doppel-Einträge und Typen aus MAC), Ankreuzfelder
// je Zeile mit Sammelaktionsleiste (Etiketten, Standort zuweisen, Tags, Papierkorb); „Bearbeiten"
// und „Standort zuweisen" auf der Geräteseite. Dialoge und Abläufe sind aus der generischen
// Datensatzliste herausgelöst (openRecordEditDialog, trashRecordsBulk, fillDeviceTypesFromMac, …).
const GENERAL_DEVICES_RT = () => RECORD_TYPES.find((r) => r.key === "general-devices");

// Import-/Werkzeug-Abläufe zeichnen sich in einen Behälter; nach dem Ablauf (renderRecordListSection
// auf diesem Behälter) geht es zurück zur Geräteliste.
function startDeviceFlow(customerId, run) {
  const split = document.getElementById("dev-split");
  const host = document.getElementById("dev-flow");
  if (!split || !host) return;
  split.hidden = true;
  host.hidden = false;
  host.__afterRecordFlow = () => route();
  run(host, customerId, GENERAL_DEVICES_RT());
}

async function openDeviceEditDialog(customerId, deviceId) {
  const rt = GENERAL_DEVICES_RT();
  const [list] = await Promise.all([api(`/api/customers/${customerId}/${rt.key}`), loadRecordDialogCaches(rt, customerId)]);
  const item = deviceId == null ? null : (list.items || []).find((d) => String(d.id) === String(deviceId));
  if (deviceId != null && !item) { stackDialog.error("Gerät nicht gefunden."); return; }
  openRecordEditDialog(rt, customerId, item, () => route());
}

async function renderDevicesView(customerId, deviceId, query) {
  view.innerHTML = loadingHtml("Lädt Geräte...");
  const q0 = query || new URLSearchParams();
  const segment = DEVICE_SEGMENTS.some(([k]) => k === q0.get("filter")) ? q0.get("filter") : "";
  const agentsWanted = can("rmm.view");
  // Seitenweise (Kap. 161): die erste Seite sofort, der Rest auf Knopfdruck. Agenten, Schrankgeräte
  // und Hinweise kommen in einem Rutsch dazu und dürfen scheitern — dann fehlt nur dieser Teil.
  // ?q= (Abschluss-Fixrunde 2): Suche aus der Adresse, auch von alten Links weitergereicht.
  const qFromHash = (q0.get("q") || "").trim();
  const [{ items, total }, agentsRes, { customer }, fileList, reenrollRes, uploadsRes, tagRes] = await Promise.all([
    api(`/api/customers/${customerId}/devices-overview?limit=${DEVICE_PAGE_SIZE}${qFromHash ? `&q=${encodeURIComponent(qFromHash)}` : ""}`),
    agentsWanted ? api(`/api/customers/${customerId}/agents`).catch(() => null) : Promise.resolve(null),
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/device-file-list`).catch(() => null),
    agentsWanted ? api(`/api/customers/${customerId}/agent-reenrollments`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
    agentsWanted ? api(`/api/customers/${customerId}/inventory-uploads`).catch(() => null) : Promise.resolve(null),
    // Tag-Vokabular des Kunden: Tag-Filter und Vorschläge im Sammel-Tag-Dialog (Fixrunde 3, I1).
    api(`/api/customers/${customerId}/tags`).catch(() => null),
  ]);
  if (tagRes && tagRes.tags) customerTagsCache = tagRes.tags;
  // Tags je Gerät kommen mit devices-overview (Review M6), nicht aus einer zweiten Vollliste.
  const tagsById = new Map(items.map((d) => [d.id, d.tags || []]));
  const sameCustomer = deviceViewState.customerId === customerId;
  const fileItems = fileList ? fileList.items || [] : [];
  deviceViewState = {
    customerId, items, total, filter: qFromHash || (sameCustomer ? deviceViewState.filter || "" : ""),
    serverFiltered: !!qFromHash,
    type: sameCustomer ? deviceViewState.type || "" : "",
    tag: sameCustomer ? deviceViewState.tag || "" : "",
    // Live-Check M2: Sortierung Dringlichkeit (Vorgabe) | Name, bleibt beim selben Kunden erhalten.
    sort: sameCustomer && deviceViewState.sort === "name" ? "name" : "dringlichkeit",
    tagsById,
    selected: new Set(),
    agents: agentsRes ? agentsRes.items : [], agentsAvailable: !!agentsRes, segment: agentsRes ? segment : "", customer,
    racks: fileItems.filter((i) => i.source === "rack").map((i) => ({ id: Number(String(i.key).slice(1)), name: i.name, kind: i.kind, location: i.location, rackName: i.rackName || "" })),
    fileItems,
    extras: sameCustomer && deviceViewState.extras ? deviceViewState.extras : null,
    // Filter aus der Adresse, mit denen diese Liste gezeichnet wurde (selectDeviceInPlace).
    hashSegment: segment, hashQ: qFromHash,
  };
  setHeaderPath(customer.name, "Geräte");
  setShellCustomer(customer);

  const M = window.dokuDeviceListMerge;
  const mergedAll = M.mergeDeviceRows(items.map(toMergeDevice), deviceViewState.agents.map(toMergeAgent), deviceViewState.racks);
  const types = M.typesOf(mergedAll);
  const allTags = [...new Set([...((tagRes && tagRes.tags) || []).map((t) => t.name), ...[...tagsById.values()].flat()])].filter(Boolean).sort((a, b) => a.localeCompare(b, "de"));
  const mayWrite = meState.canWrite;

  view.innerHTML = `
    <div class="toolbar">
      ${deviceSegmentedHtml(customerId, deviceId, segment, mergedAll)}
      ${types.length > 1 ? `<label class="sr-only" for="dev-type">Typ</label><select id="dev-type" aria-label="Typ"><option value="">Alle Typen</option>${types.map((t) => `<option value="${escapeHtml(t)}"${t.toLowerCase() === deviceViewState.type.toLowerCase() ? " selected" : ""}>${escapeHtml(t)}</option>`).join("")}</select>` : ""}
      <label class="sr-only" for="dev-sort">Sortierung</label><select id="dev-sort" aria-label="Sortierung"><option value="dringlichkeit"${deviceViewState.sort === "name" ? "" : " selected"}>Dringlichkeit</option><option value="name"${deviceViewState.sort === "name" ? " selected" : ""}>Name</option></select>
      ${allTags.length ? `<label class="sr-only" for="dev-tag">Tag</label><select id="dev-tag" aria-label="Tag"><option value="">Alle Tags</option>${allTags.map((t) => `<option value="${escapeHtml(t)}"${t.toLowerCase() === deviceViewState.tag.toLowerCase() ? " selected" : ""}>${escapeHtml(t)}</option>`).join("")}</select>` : ""}
      <span class="spacer"></span>
      <div class="cluster">
        ${can("rmm.view") ? `<a class="btn btn-ghost" href="#/kunden/${customerId}/geraete/bericht">Compliance-Bericht</a>` : ""}
        ${mayWrite ? toolsMenuHtml([
          { label: "Netzwerk-Scan / Re-Scan", id: "dev-scan-import-btn" },
          { label: "Excel-Import", id: "dev-excel-import-btn" },
          { label: "Excel-Mappe (alle Blätter)", id: "dev-workbook-import-btn" },
          { group: "Werkzeuge" },
          { label: "Doppel-Einträge finden", id: "dev-duplicates-btn" },
          { label: "Gerätetypen aus MAC nachtragen", id: "dev-fill-types-btn" },
        ], { id: "dev-import", label: "Importieren" }) : ""}
        ${mayWrite ? `<button type="button" class="btn btn-secondary" id="dev-add-btn">Gerät erfassen</button>` : ""}
        ${can("rmm.view") ? `<a class="btn btn-primary" href="#/kunden/${customerId}/rmm?abschnitt=installation">Agent installieren</a>` : ""}
      </div>
    </div>
    <div class="toolbar" id="dev-bulk" role="region" aria-label="Sammelaktionen" hidden>
      <strong id="dev-bulk-count" role="status"></strong>
      <button type="button" class="btn btn-secondary btn-sm" data-dev-bulk="labels">Etiketten drucken</button>
      ${mayWrite ? `<button type="button" class="btn btn-secondary btn-sm" data-dev-bulk="location">Standort zuweisen …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-dev-bulk="tags">Tags vergeben …</button>
      <button type="button" class="btn btn-danger btn-sm" data-dev-bulk="trash">In den Papierkorb …</button>` : ""}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-dev-bulk="clear">Auswahl aufheben</button>
    </div>
    <div id="dev-flow" hidden></div>
    <div id="dev-hints" class="dev-hints mb-3">${deviceHintsHtml(customerId, reenrollRes.items || [], uploadsRes ? uploadsRes.items : [])}</div>

    <div class="dev-split ${deviceId ? "has-selection" : ""}" id="dev-split">
      <aside class="dev-rail">
        <div class="dev-rail-head">
          <input type="search" id="dev-search" class="dev-search" placeholder="Gerät suchen" aria-label="Gerät suchen"
                 value="${escapeHtml(deviceViewState.filter)}">
        </div>
        <!-- Listenkopf (Nutzermeldung 2026-09-29): „Alle auswählen" steht in der Spalte der
             Ankreuzfelder direkt über den Zeilen, daneben die Zahl — nicht mehr allein über der Suche. -->
        <div class="dev-list-head">
          <label class="check"><input type="checkbox" id="dev-select-all"> Alle auswählen</label>
          <span class="dev-rail-count" id="dev-count" role="status"></span>
        </div>
        <ul class="dev-rail-list" id="dev-list"></ul>
        <button type="button" class="btn btn-ghost btn-sm dev-more hidden" id="dev-more">Weitere laden</button>
      </aside>
      <div class="dev-detail" id="dev-detail"></div>
    </div>
  `;

  const reload = () => route();
  wireDeviceHints(customerId, reload);
  document.getElementById("dev-type")?.addEventListener("change", (e) => { deviceViewState.type = e.target.value; renderDeviceRail(deviceId); });
  document.getElementById("dev-tag")?.addEventListener("change", (e) => { deviceViewState.tag = e.target.value; renderDeviceRail(deviceId); });
  document.getElementById("dev-sort")?.addEventListener("change", (e) => { deviceViewState.sort = e.target.value; renderDeviceRail(deviceId); });
  wireDevicePflege(customerId);

  renderDeviceRail(deviceId);
  updateDeviceMoreButton();
  loadDeviceRowExtras();

  const moreBtn = document.getElementById("dev-more");
  moreBtn.addEventListener("click", async () => {
    moreBtn.disabled = true;
    const q = deviceViewState.filter.trim();
    const more = await api(`/api/customers/${customerId}/devices-overview?limit=${DEVICE_PAGE_SIZE}&offset=${deviceViewState.items.length}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
    deviceViewState.items = deviceViewState.items.concat(more.items);
    deviceViewState.total = more.total;
    renderDeviceRail(deviceId);
    updateDeviceMoreButton();
    moreBtn.disabled = false;
  });

  // Suche: solange alles geladen ist, filtert der Browser. Liegt auf dem Server mehr, fragt die
  // Suche dort — sonst fände sie nur, was zufällig auf der ersten Seite steht.
  const search = document.getElementById("dev-search");
  let searchTimer = null;
  search.addEventListener("input", () => {
    deviceViewState.filter = search.value;
    if (deviceViewState.total <= deviceViewState.items.length && !deviceViewState.serverFiltered) {
      renderDeviceRail(deviceId);
      return;
    }
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const q = deviceViewState.filter.trim();
      const page = await api(`/api/customers/${customerId}/devices-overview?limit=${DEVICE_PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
      deviceViewState.items = page.items;
      deviceViewState.total = page.total;
      deviceViewState.serverFiltered = !!q;
      renderDeviceRail(deviceId);
      updateDeviceMoreButton();
    }, 250);
  });

  await renderDeviceSelection(customerId, deviceId);
}

// Rechte Seite der Geräteansicht für die gewählte Zeile (Doku-Gerät, „nur Agent", Schrankgerät).
async function renderDeviceSelection(customerId, deviceId) {
  const agentMatch = deviceId != null ? /^agent-(\d+)$/.exec(String(deviceId)) : null;
  const rackMatch = deviceId != null ? /^r(\d+)$/.exec(String(deviceId)) : null;
  if (deviceId == null) {
    document.getElementById("dev-detail").innerHTML = `
      <div class="dev-placeholder">
        <p>Wähle links ein Gerät aus.</p>
      </div>`;
  } else if (agentMatch) {
    await renderUnlinkedAgentDetail(customerId, agentMatch[1]);
  } else if (rackMatch) {
    // F1: Schrankgerät ohne Doku-Datensatz — die bisherige Akte, eingebettet als Geräteseite.
    await renderRackDeviceDetail(customerId, rackMatch[1]);
  } else {
    await renderDeviceDetail(deviceId);
  }
}

// Schnellweg aus routeAfterCustomer: steht die Geräteliste desselben Kunden mit denselben Filtern
// schon da, wird nur die Auswahl umgesetzt und die rechte Seite neu gezeichnet. false = voller Weg.
function selectDeviceInPlace(customerId, selection, query) {
  const split = document.getElementById("dev-split");
  const list = document.getElementById("dev-list");
  if (!split || split.hidden || !list || String(deviceViewState.customerId) !== String(customerId)) return false;
  // Dieselbe Auswahl (Neuladen nach einer Aktion, route()) baut alles neu — Hinweise und Liste
  // können sich geändert haben. Ebenso nach einer Änderung, die die Liste betrifft (Agent
  // zugeordnet, Gerät angelegt, Schrankgerät verknüpft: deviceViewState.stale) und wenn die
  // Zeile gar nicht in der Liste steht.
  if (String(deviceViewState.selectedId) === String(selection) || deviceViewState.stale) return false;
  const key = deviceRowKeyFor(selection);
  if (![...list.querySelectorAll(".dev-item")].some((a) => a.dataset.rowKey === key)) return false;
  const segment = DEVICE_SEGMENTS.some(([k]) => k === query.get("filter")) ? query.get("filter") : "";
  if (segment !== (deviceViewState.hashSegment || "") || (query.get("q") || "").trim() !== (deviceViewState.hashQ || "")) return false;
  if (query.get("tab")) { deviceTab = query.get("tab"); deviceTabFromLink = true; }
  deviceViewState.selectedId = selection;
  list.querySelectorAll(".dev-item").forEach((a) => a.setAttribute("aria-current", String(a.dataset.rowKey === key)));
  split.classList.add("has-selection");
  const detail = document.getElementById("dev-detail");
  dispatchRoute(renderDeviceSelection(customerId, selection).then(() => {
    // Stand die rechte Seite schon oberhalb des Fensters (weit nach unten gescrollt), kommt ihr
    // Anfang ins Bild — aber nie der Seitenanfang.
    const top = detail ? detail.getBoundingClientRect().top : 0;
    if (top < 0) window.scrollBy(0, top - 16);
  }));
  return true;
}

// Knöpfe „Gerät erfassen", „Importieren", Ankreuzfelder und Sammelaktionen (Abschluss-Fixrunde 2).
function wireDevicePflege(customerId) {
  const rt = GENERAL_DEVICES_RT();
  wireToolsMenu("dev-import");
  document.getElementById("dev-add-btn")?.addEventListener("click", () => openDeviceEditDialog(customerId, null));
  document.getElementById("dev-scan-import-btn")?.addEventListener("click", () => startDeviceFlow(customerId, renderScanImportStep1));
  document.getElementById("dev-excel-import-btn")?.addEventListener("click", () => startDeviceFlow(customerId, renderExcelImportStep1));
  document.getElementById("dev-workbook-import-btn")?.addEventListener("click", () => startDeviceFlow(customerId, renderWorkbookImportStep1));
  document.getElementById("dev-duplicates-btn")?.addEventListener("click", () => startDeviceFlow(customerId, renderDuplicatesScreen));
  let fillRunning = false;
  document.getElementById("dev-fill-types-btn")?.addEventListener("click", async () => {
    if (fillRunning) return;
    fillRunning = true;
    try { if ((await fillDeviceTypesFromMac(customerId)) > 0) route(); } finally { fillRunning = false; }
  });
  // Kombinierter Import aus „Daten importieren" (Kundenkopf, openImportStartDialog): läuft hier.
  if (pendingWorkbookImport) {
    pendingWorkbookImport = false;
    startDeviceFlow(customerId, renderWorkbookImportStep1);
  }
  if (pendingCombinedImport) {
    const { locationId } = pendingCombinedImport;
    pendingCombinedImport = null;
    startDeviceFlow(customerId, (host, cid, r) => renderCombinedImportStep1(host, cid, r, locationId));
  }
  const list = document.getElementById("dev-list");
  list?.addEventListener("change", (e) => {
    const cb = e.target.closest(".dev-select");
    if (!cb) return;
    const id = Number(cb.dataset.id);
    if (cb.checked) deviceViewState.selected.add(id); else deviceViewState.selected.delete(id);
    updateDeviceBulkBar();
  });
  document.getElementById("dev-select-all")?.addEventListener("change", (e) => {
    // „Alle" = alle gerade sichtbaren Zeilen (nach Suche/Filter), nie verborgene.
    document.querySelectorAll("#dev-list .dev-select").forEach((cb) => {
      cb.checked = e.target.checked;
      const id = Number(cb.dataset.id);
      if (cb.checked) deviceViewState.selected.add(id); else deviceViewState.selected.delete(id);
    });
    updateDeviceBulkBar();
  });
  const bar = document.getElementById("dev-bulk");
  bar?.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-dev-bulk]");
    if (!b) return;
    const ids = [...deviceViewState.selected];
    const action = b.dataset.devBulk;
    if (action === "clear") {
      deviceViewState.selected.clear();
      document.querySelectorAll("#dev-list .dev-select").forEach((cb) => (cb.checked = false));
      updateDeviceBulkBar();
      return;
    }
    if (!ids.length) return;
    if (action === "labels") openLabelsForDevices(customerId, ids);
    else if (action === "location") openBulkLocationDialog(customerId, ids, () => route());
    else if (action === "tags") openBulkTagDialog(customerId, rt, ids, () => route());
    else if (action === "trash") {
      b.disabled = true;
      try { if (await trashRecordsBulk(rt, ids, deviceViewState.items)) route(); } finally { b.disabled = false; }
    }
  });
  updateDeviceBulkBar();
}

function updateDeviceBulkBar() {
  const bar = document.getElementById("dev-bulk");
  if (!bar) return;
  const n = deviceViewState.selected ? deviceViewState.selected.size : 0;
  // „Alle" spiegelt die sichtbaren Ankreuzfelder (auch teilweise).
  const all = document.getElementById("dev-select-all");
  const boxes = [...document.querySelectorAll("#dev-list .dev-select")];
  if (all) {
    // Ohne auswählbare Zeile (nur Agenten/Schrankgeräte sichtbar) gibt es nichts „alle" zu wählen.
    all.closest("label").hidden = boxes.length === 0;
    all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
    all.indeterminate = !all.checked && boxes.some((b) => b.checked);
  }
  bar.hidden = n === 0;
  const c = document.getElementById("dev-bulk-count");
  if (c) c.textContent = `${n} ${n === 1 ? "Gerät" : "Geräte"} ausgewählt`;
}

// --- Hinweisleiste über Kunde › Geräte ---------------------------------------------------------
// Eine Hinweiszeile: Zeichen + Anzahl als Wort (nie nur Farbe), kurze Namensliste, Hauptaktion
// rechts; Einzelheiten optional in <details> darunter.
const DEVICE_HINT_MARK = { warn: "!", danger: "!", info: "i" };
function deviceHintLineHtml({ tone, title, body, action, more, moreLabel }) {
  const cls = tone === "warn" ? " callout-warn" : tone === "danger" ? " callout-danger" : "";
  // Eine Zeile: Text, aufklappbare Einzelheiten (klein, direkt hinter dem Text), Aktion rechts.
  // Aufgeklappt bricht die Einzelheiten-Fläche auf volle Breite unter die Zeile um (styles.css).
  return `<div class="callout dev-hint${cls}" role="status">
    <div class="dev-hint-line">
      <span class="dev-hint-text"><strong><span aria-hidden="true">${DEVICE_HINT_MARK[tone] || "i"}</span> ${escapeHtml(title)}:</strong> ${body}</span>
      ${more ? `<details class="dev-hint-more"><summary>${escapeHtml(moreLabel || "Einzelheiten")}</summary>${more}</details>` : ""}
      ${action ? `<span class="cluster dev-hint-actions">${action}</span>` : ""}
    </div>
  </div>`;
}
// Bis zu drei Namen, danach „und N weitere".
function namesPreviewHtml(htmlNames) {
  const shown = htmlNames.slice(0, 3).join(", ");
  const rest = htmlNames.length - 3;
  return rest > 0 ? `${shown} <span class="muted">und ${rest} weitere</span>` : shown;
}

function deviceHintsHtml(customerId, reenrollments, uploads) {
  const parts = [];
  // F2: Schrankgerät könnte zu einem Doku-Gerät gehören (dieselbe Ähnlichkeitsfunktion wie das
  // Verknüpfen-Formular der Schrankgeräte-Seite, device-file-ui.js suggestLinkCandidates).
  const fileItems = deviceViewState.fileItems || [];
  const rackItems = fileItems.filter((i) => i.source === "rack");
  const generalItems = fileItems.filter((i) => i.source === "general");
  const withSuggestion = rackItems.filter((r) => suggestLinkCandidates(r.name, generalItems, 1).length > 0);
  if (withSuggestion.length) {
    parts.push(deviceHintLineHtml({
      tone: "info",
      title: `${withSuggestion.length} Schrankgerät${withSuggestion.length === 1 ? "" : "e"} mit möglichem Gegenstück`,
      body: `könnte${withSuggestion.length === 1 ? "" : "n"} zu ${withSuggestion.length === 1 ? "einem Gerät" : "Geräten"} der Liste gehören`,
      // Verknüpfen schreibt (PATCH …/inventory); Nur-Lesen-Rollen bekommen keinen Knopf in eine Sackgasse.
      action: meState.canWrite ? `<a class="btn btn-secondary btn-sm" href="#/kunden/${customerId}/geraete/${escapeHtml(withSuggestion[0].key)}">Prüfen und verknüpfen</a>` : "",
    }));
  }
  // I1: wartende Agenten freigeben — je Kunde nur hier (approveAgents, dieselbe Funktion wie
  // Konfiguration › Freigaben und Lebenszyklus kundenübergreifend).
  // Live-Check N1: unter „Ohne Agent" keine Freigabe-Leiste (device-list-merge.js pendingAgentsFor).
  // Nutzermeldung 2026-09-29: die drei Hinweise standen als große Karten über der Geräteliste und
  // schoben sie aus dem Bild. Jetzt je Art EINE Zeile mit Anzahl, Namen und der Hauptaktion; die
  // Einzelzeilen (bei mehr als einem Eintrag) und die Erklärung stehen aufklappbar darunter.
  const pending = window.dokuDeviceListMerge.pendingAgentsFor(deviceViewState.agents, deviceViewState.segment);
  if (pending.length) {
    const mayApprove = can("rmm.agent.quarantine");
    const link = (a) => `<a href="#/kunden/${customerId}/geraete/${a.general_device_id ? a.general_device_id : `agent-${a.id}`}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a>`;
    const one = pending.length === 1 ? pending[0] : null;
    const action = !mayApprove ? `<span class="text-xs muted">Zum Freigeben fehlt das Recht.</span>`
      : one ? `<button type="button" class="btn btn-primary btn-sm" data-approve="${one.id}">Freigeben …</button>`
      : `<button type="button" class="btn btn-primary btn-sm" data-approve-all>Alle ${pending.length} freigeben …</button>`;
    parts.push(deviceHintLineHtml({
      tone: "warn",
      title: `${pending.length} ${pending.length === 1 ? "Agent wartet" : "Agenten warten"} auf Freigabe`,
      body: one ? `${link(one)} <span class="text-xs muted">${escapeHtml([one.location_name, one.ip_address, one.agent_version].filter(Boolean).join(" · "))}</span>` : namesPreviewHtml(pending.map(link)),
      action,
      more: `<p class="mt-0 mb-2 text-xs muted measure">Sie melden schon, bekommen aber keine Befehle, keine Onboarding-Jobs und keine geheimen Parameter. Nur freigeben, was wirklich zu diesem Kunden gehört.</p>
        ${one ? "" : `<ul class="rel-list">${pending.map((a) => `<li class="gap-3 flex-wrap rel-item">
          ${link(a)}
          <span class="text-xs muted">${escapeHtml([a.location_name, a.ip_address, a.agent_version].filter(Boolean).join(" · "))}</span>
          ${mayApprove ? `<button type="button" class="ml-auto btn btn-secondary btn-sm" data-approve="${a.id}">Freigeben …</button>` : ""}
        </li>`).join("")}</ul>`}`,
      moreLabel: one ? "Was heißt das?" : "Einzeln anzeigen",
    }));
  }
  if (reenrollments.length) {
    const r1 = reenrollments.length === 1 ? reenrollments[0] : null;
    const mayDecide = can("rmm.agent.link");
    parts.push(deviceHintLineHtml({
      tone: "danger",
      title: `${reenrollments.length} ${reenrollments.length === 1 ? "Neuanmeldung wartet" : "Neuanmeldungen warten"} auf Freigabe`,
      body: namesPreviewHtml(reenrollments.map((r) => `<strong>${escapeHtml(r.hostname)}</strong>`)),
      action: r1 && mayDecide ? `<button type="button" class="btn btn-primary btn-sm reenroll-approve-btn" data-id="${r1.id}" data-name="${escapeHtml(r1.hostname)}">Freigeben</button>
        <button type="button" class="btn btn-ghost btn-sm reenroll-reject-btn" data-id="${r1.id}" data-name="${escapeHtml(r1.hostname)}">Ablehnen</button>`
        : r1 ? `<span class="text-xs muted">Zum Entscheiden fehlt das Recht.</span>` : "",
      // Die ausführliche Fassung (Erklärung, Fakten, Knöpfe je Eintrag) aufklappbar; bei genau
      // einem Eintrag stehen die Knöpfe schon in der Zeile und fehlen darunter.
      more: reenrollmentsSectionHtml(r1 ? [] : reenrollments) || `<p class="m-0 text-xs muted measure">Ein Rechner hat sich mit der Identität eines Agenten angemeldet, der sich noch meldet (Neuaufsetzen, Hardwaretausch). Bis zur Freigabe behält der bisherige Agent seinen Zugang. Nur freigeben, wenn der Rechner wirklich neu aufgesetzt oder ersetzt wurde.</p>`,
      moreLabel: r1 ? "Was heißt das?" : "Einzeln anzeigen",
    }));
  }
  if (uploads && uploads.length) {
    const u1 = uploads.length === 1 ? uploads[0] : null;
    parts.push(deviceHintLineHtml({
      tone: "info",
      title: `${uploads.length} eingegangene${uploads.length === 1 ? "s Inventar wartet" : " Inventare warten"} auf Prüfung`,
      body: u1 ? `<strong>${escapeHtml(u1.source_host)}</strong> <span class="text-xs muted">${window.stackFormat.dateTime(u1.received_at)}</span>`
        : namesPreviewHtml(uploads.map((u) => `<strong>${escapeHtml(u.source_host)}</strong>`)),
      action: u1 && meState.canWrite ? `<button type="button" class="btn btn-primary btn-sm upload-review-btn" data-id="${u1.id}">Prüfen</button>
        <button type="button" class="btn btn-ghost btn-sm upload-discard-btn" data-id="${u1.id}" data-name="${escapeHtml(u1.source_host)}">Verwerfen</button>` : "",
      more: u1 ? "" : `<p class="mt-0 mb-2 text-xs muted">Was ein Agent schickt, wartet hier — übernommen wird nichts von allein.</p><ul class="rel-list">${uploads.map((u) => uploadRowHtml(customerId, u)).join("")}</ul>`,
      moreLabel: "Einzeln anzeigen",
    }));
  }
  return parts.join("");
}

function wireDeviceHints(customerId, reload) {
  const root = document.getElementById("dev-hints");
  if (!root) return;
  root.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", async () => {
    if (await approveAgents([Number(b.dataset.approve)])) reload();
  }));
  root.querySelector("[data-approve-all]")?.addEventListener("click", async () => {
    const ids = [...root.querySelectorAll("[data-approve]")].map((b) => Number(b.dataset.approve));
    if (await approveAgents(ids)) reload();
  });
  // Neuanmeldungen (Freigeben/Ablehnen) und Inventar (Prüfen/Verwerfen): wireAgentsView auf die Leiste.
  wireAgentsView(customerId, reload, root);
}

// F3: Überwachungszustand und offene Tickets je Zeile — EIN Sammelaufruf je App (wie früher die
// Geräteliste des Kunden, device-file-ui.js loadDeviceListExtras), danach die Liste neu zeichnen.
async function loadDeviceRowExtras() {
  const s = deviceViewState;
  if (s.extras) return;
  const rows = s.fileItems || [];
  if (!rows.length) return;
  const targets = [...new Set(rows.flatMap((i) => [i.ip, i.name]).filter(Boolean).map((t) => t.toLowerCase()))].slice(0, 200);
  const keys = rows.map((i) => i.key).slice(0, 200);
  const [monitorsData, ticketsData] = await Promise.all([
    targets.length ? api(`/api/customers/${s.customerId}/device-file-monitors?targets=${encodeURIComponent(targets.join(","))}`).catch(() => null) : null,
    api(`/api/customers/${s.customerId}/device-file-tickets-batch?keys=${encodeURIComponent(keys.join(","))}`).catch(() => null),
  ]);
  if (deviceViewState !== s) return;   // inzwischen neu geladen
  const monitorByTarget = new Map();
  if (monitorsData && monitorsData.available !== false) {
    for (const m of monitorsData.items || []) monitorByTarget.set(String(m.target || "").toLowerCase(), m);
  }
  const ticketsByKey = new Map();
  if (ticketsData && ticketsData.available !== false) {
    for (const t of ticketsData.items || []) ticketsByKey.set(t.device, t.open);
  }
  const byKey = new Map();
  for (const i of rows) {
    const m = (i.ip && monitorByTarget.get(i.ip.toLowerCase())) || (i.name && monitorByTarget.get(i.name.toLowerCase())) || null;
    byKey.set(i.key, { monitor: m ? m.state : null, tickets: ticketsByKey.has(i.key) ? ticketsByKey.get(i.key) : 0 });
  }
  s.extras = byKey;
  renderDeviceRail(s.selectedId);
}

function deviceRowExtrasHtml(row) {
  const ex = deviceViewState.extras;
  if (!ex) return "";
  const key = row.deviceId != null ? `g${row.deviceId}` : row.rackDeviceId != null ? `r${row.rackDeviceId}` : null;
  const e = key ? ex.get(key) : null;
  if (!e) return "";
  const out = [];
  if (e.monitor) {
    const ok = e.monitor === "up";
    out.push(`<span class="dev-item-type ${ok ? "status-ok" : "status-fail"}" title="Überwachung"><span aria-hidden="true">${ok ? "✓" : "✕"}</span> Überwachung ${ok ? "ok" : escapeHtml(e.monitor)}</span>`);
  }
  if (e.tickets) out.push(`<span class="dev-item-type" title="Offene Tickets">${e.tickets} ${e.tickets === 1 ? "Ticket" : "Tickets"} offen</span>`);
  return out.join("");
}

function updateDeviceMoreButton() {
  const btn = document.getElementById("dev-more");
  if (!btn) return;
  const remaining = (deviceViewState.total || 0) - deviceViewState.items.length;
  btn.classList.toggle("hidden", remaining <= 0);
  btn.textContent = `Weitere ${Math.min(DEVICE_PAGE_SIZE, remaining)} laden (${remaining} übrig)`;
}

function renderDeviceRail(selectedId) {
  const list = document.getElementById("dev-list");
  if (!list) return;
  deviceViewState.selectedId = selectedId;
  const M = window.dokuDeviceListMerge;
  // Serverseitig gefiltert: nicht noch einmal im Browser filtern, sonst fehlen Treffer über
  // Standortnamen, die der Server kennt und die Liste nicht anzeigt.
  const q = deviceViewState.serverFiltered ? "" : deviceViewState.filter.trim().toLowerCase();
  const devices = q
    ? deviceViewState.items.filter(
        (d) =>
          d.name.toLowerCase().includes(q) ||
          (d.ip_adresse || "").toLowerCase().includes(q) ||
          (d.geraetetyp || "").toLowerCase().includes(q)
      )
    : deviceViewState.items;
  // Agenten ohne Gerät bleiben eigene Zeilen (Review Focus 3) — auch bei aktiver Suche, solange
  // ihr Rechnername passt. Ein Agent AN einem Gerät folgt der Gerätesuche (verschwindet mit ihm).
  const deviceIds = new Set(devices.map((d) => d.id));
  // Review Abschluss-Fixrunde 3 (I2): „nur Agent" und „nur Schrank" filtert IMMER der Browser mit
  // dem Suchbegriff — auch wenn die Doku-Geräte schon serverseitig gefiltert sind (?q=, >100 Geräte).
  const term = deviceViewState.filter.trim().toLowerCase();
  const found = M.searchUnlinked(deviceViewState.agents, deviceViewState.racks, term);
  const agents = found.agents.filter((a) => a.general_device_id == null || deviceIds.has(a.general_device_id));
  const racks = found.racks;
  const allRows = M.filterByTag(M.filterByType(M.mergeDeviceRows(devices.map(toMergeDevice), agents.map(toMergeAgent), racks), deviceViewState.type), deviceViewState.tag);
  // I5: aus denselben (such-gefilterten) Zeilen wie die Liste selbst, bei jedem Neuzeichnen.
  updateDeviceSegmentedCounts(allRows);
  const rows = M.filterRows(allRows, deviceViewState.segment);

  document.getElementById("dev-count").textContent = `${rows.length} ${rows.length === 1 ? "Eintrag" : "Einträge"}`;
  // Review M7: gewählt bleibt nur, was sichtbar ist — Sammelaktionen treffen nie verborgene Geräte.
  if (deviceViewState.selected) {
    const visible = new Set(rows.filter((r) => r.deviceId != null).map((r) => r.deviceId));
    for (const id of [...deviceViewState.selected]) if (!visible.has(id)) deviceViewState.selected.delete(id);
  }

  if (rows.length === 0) {
    // Review Focus 2: Leerzustand statt einer nackten Zeile.
    list.innerHTML = `<li class="empty-state"><p>${deviceViewState.items.length || (deviceViewState.agents || []).length || (deviceViewState.racks || []).length ? "Kein Gerät passt zu Suche oder Filter." : "Für diesen Kunden ist noch kein Gerät erfasst."}</p></li>`;
    return;
  }

  const selKey = deviceRowKeyFor(selectedId);
  // Live-Check M2: Vorgabe Dringlichkeit (Geräte mit Befund oben, eigene Gruppe), sonst nach
  // Standort — ohne Standort am Ende (device-list-merge.js groupRows).
  const groups = M.groupRows(rows, deviceViewState.sort);

  const cid = deviceViewState.customerId;
  list.innerHTML = groups
    .map(([location, groupRows]) => {
      const urgentGroup = location === M.URGENT_GROUP;
      const items = groupRows
        .map((r) => {
          const selected = r.key === selKey;
          const href = r.deviceId != null ? `#/kunden/${cid}/geraete/${r.deviceId}`
            : r.rackDeviceId != null ? `#/kunden/${cid}/geraete/r${r.rackDeviceId}`
            : `#/kunden/${cid}/geraete/agent-${r.agentId}`;
          const st = r.deviceId != null ? deviceStatus(deviceViewState.items.find((d) => d.id === r.deviceId) || {}, (deviceViewState.agents || []).find((a) => a.general_device_id === r.deviceId && a.status !== "revoked"))
            : r.rackDeviceId != null ? { dot: "is-never", label: "Schrankgerät ohne Doku-Datensatz" }
            : { dot: "is-never", label: "kein Doku-Gerät" };
          const ag = DEVICE_ROW_AGENT_STATE[r.agentState];
          const rackName = r.rackDeviceId != null ? ((deviceViewState.racks || []).find((x) => x.id === r.rackDeviceId) || {}).rackName : "";
          // In der Gruppe „Braucht Aufmerksamkeit" fehlt die Standort-Überschrift — der Standort
          // steht dann an der Zeile.
          // Nutzermeldung 2026-09-29: Zusätze stehen in der zweiten Zeile, damit der Name nicht zu
          // „PC…" zusammenschrumpft.
          const origin = r.deviceId != null ? "" : r.rackDeviceId != null ? `nur Schrank${rackName ? ` (${escapeHtml(rackName)})` : ""}` : "nur Agent";
          const where = urgentGroup && r.location ? escapeHtml(r.location) : "";
          // Ankreuzfeld für Doku-Geräte (Sammelaktionen wirken auf general_devices) — für alle, denn
          // „Etiketten drucken" braucht kein Schreibrecht (Review M3); schreibende Aktionen der Leiste
          // stehen weiter hinter meState.canWrite.
          const pick = r.deviceId != null
            ? `<label class="check"><input type="checkbox" class="dev-select" data-id="${r.deviceId}"${deviceViewState.selected && deviceViewState.selected.has(r.deviceId) ? " checked" : ""}> <span class="sr-only">${escapeHtml(r.name)} auswählen</span></label>`
            : `<span class="dev-pick-gap" aria-hidden="true"></span>`;
          const meta = [
            ag ? `<span class="dev-item-rmm"><span class="dot ${ag.dot}" aria-hidden="true"></span>${escapeHtml(ag.word)}</span>` : "",
            r.type ? `<span class="dev-item-type">${escapeHtml(r.type)}</span>` : "",
            origin ? `<span class="muted">${origin}</span>` : "",
            where ? `<span class="muted">${where}</span>` : "",
            deviceRowExtrasHtml(r),
          ].filter(Boolean).join("");
          return `<li class="dev-row">${pick}<a class="dev-item" data-row-key="${escapeHtml(r.key)}" data-device-id="${r.deviceId != null ? r.deviceId : ""}" ${r.deviceId != null ? 'data-row-menu="doku-rmm-device"' : ""}
                       href="${href}" aria-current="${selected}" title="${escapeHtml(st.label)}">
            <span class="dot ${st.dot}" aria-hidden="true"></span><span class="sr-only">${escapeHtml(st.label)}:</span>
            <span class="dev-item-body">
              <span class="dev-item-name">${escapeHtml(r.name)}</span>
              ${meta ? `<span class="dev-item-meta">${meta}</span>` : ""}
            </span>
          </a></li>`;
        })
        .join("");
      return `<li class="dev-group">${escapeHtml(location)}</li>${items}`;
    })
    .join("");

  // Ein Direktlink auf ein Gerät soll die Liste dorthin mitnehmen — nur den Scrollbereich der
  // Liste setzen (scrollIntoView verschöbe auch die Seite und damit die Überschrift).
  if (typeof updateDeviceBulkBar === "function") updateDeviceBulkBar();
  const current = list.querySelector('.dev-item[aria-current="true"]');
  if (current) {
    const top = current.offsetTop - list.clientHeight / 2 + current.offsetHeight / 2;
    list.scrollTop = Math.max(0, top);
  }
}

// Block „Agent" auf der Geräteseite: alle Agenten dieses Geräts bzw. der eine Agent einer
// „nur Agent"-Zeile (agentActionsHtml: Inventar/Messwerte jetzt, Dienst neu starten, Quarantäne,
// Sperren, Deinstallieren, Befehle). Neustart steht im Werkzeug „Benutzer" (renderUserTool),
// Freigeben in der Hinweisleiste darüber.
function deviceAgentBlockHtml(customerId, agents) {
  if (!agents.length) return "";
  // Nutzermeldung 2026-09-29: vorher eine sechsspaltige Tabelle im schmalen Detailbereich — Namen,
  // Standort und Zustand brachen Wort für Wort um, sieben Knöpfe stapelten sich in der letzten
  // Spalte. Jetzt je Agent ein Datenblatt (.facts-grid) und die Aktionen als Leiste darunter.
  return `<section class="dash-card" data-agent-block>
    <header class="dash-card-head"><h2>${agents.length === 1 ? "Agent" : `Agenten (${agents.length})`}</h2></header>
    ${agents.map((a) => agentPanelHtml(customerId, a)).join("")}
  </section>`;
}
function mountDeviceAgentBlock(el, customerId, agents) {
  if (!el) return;
  el.innerHTML = deviceAgentBlockHtml(customerId, agents);
  if (agents.length) wireAgentsView(customerId, () => route(), el);
}

// Detail einer Zeile ohne Doku-Gerät ("nur Agent"): Verknüpfen mit einem vorhandenen Gerät oder als
// neues Gerät anlegen (linkAgentToDevice, /api/agents/:id/create-device), darunter der Block „Agent".
async function renderUnlinkedAgentDetail(customerId, agentId) {
  const target = document.getElementById("dev-detail");
  if (!target) return;
  target.innerHTML = loadingHtml("Lädt Agent...");
  const agent = (deviceViewState.agents || []).find((a) => String(a.id) === String(agentId));
  if (!agent) {
    target.innerHTML = `<div class="empty-state"><h2>Agent nicht gefunden</h2><p>Er wurde vielleicht inzwischen verknüpft oder entfernt.</p></div>`;
    return;
  }
  target.innerHTML = `
    <div class="dev-head"><div><h1 class="dev-title">${escapeHtml(agent.hostname)}</h1><p class="dev-meta m-0">Meldet sich, ist aber keinem Doku-Gerät zugeordnet.</p></div></div>
    <ul class="rel-list mb-3">${unlinkedAgentRowHtml(agent, deviceViewState.items || [])}</ul>
    <div id="dev-agent-block"></div>
    <section class="dash-card mb-3" id="dev-agent-user" hidden><header class="dash-card-head"><h2>Benutzer und Neustart</h2></header><div data-user-tool></div></section>
  `;
  mountDeviceAgentBlock(document.getElementById("dev-agent-block"), customerId, [agent]);
  // Dasselbe Werkzeug wie im Reiter „Benutzer" der Geräteansicht (renderUserTool: Nachricht,
  // Neustart mit Rückfrage oder sofort) — auch ohne Doku-Gerät erreichbar.
  const userBox = document.getElementById("dev-agent-user");
  if (userBox && can("rmm.view") && agent.status === "active" && typeof renderUserTool === "function") {
    userBox.hidden = false;
    renderUserTool(userBox.querySelector("[data-user-tool]"), agent);
  }
  target.querySelectorAll(".agent-link-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.agentId;
      const select = target.querySelector(`.agent-link-select[data-agent-id="${id}"]`);
      const linkDeviceId = select?.value;
      if (!linkDeviceId) { select?.focus(); return; }
      btn.disabled = true;
      try {
        if (await linkAgentToDevice(id, linkDeviceId)) { deviceViewState.stale = true; window.location.hash = `/kunden/${customerId}/geraete/${linkDeviceId}`; }
        else btn.disabled = false;
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Zuordnen fehlgeschlagen");
      }
    });
  });
  target.querySelectorAll(".agent-create-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`„${btn.dataset.name}" als neues Gerät in der Dokumentation anlegen?`)) return;
      btn.disabled = true;
      try {
        const created = await api(`/api/agents/${btn.dataset.agentId}/create-device`, { method: "POST" });
        deviceViewState.stale = true;
        window.location.hash = `/kunden/${customerId}/geraete/${created.id}`;
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Anlegen fehlgeschlagen");
      }
    });
  });
}

// F1: Schrankgerät ohne Doku-Datensatz im Detailbereich (device-file-ui.js renderRackDeviceFile,
// eingebettet). Ein verknüpftes Schrankgerät leitet auf sein Doku-Gerät um.
async function renderRackDeviceDetail(customerId, rackDeviceId) {
  const target = document.getElementById("dev-detail");
  if (!target) return;
  target.innerHTML = loadingHtml("Lädt Schrankgerät...");
  let detail;
  try {
    detail = await api(`/api/devices/${rackDeviceId}/detail`);
  } catch {
    target.innerHTML = `<div class="empty-state"><h2>Gerät nicht gefunden</h2><p>Dieses Schrankgerät gibt es nicht (mehr).</p></div>`;
    return;
  }
  if (detail.linkedGeneralDevice && detail.linkedGeneralDevice.id) {
    window.location.replace(`#/kunden/${customerId}/geraete/${detail.linkedGeneralDevice.id}`);
    return;
  }
  // Review N2: ein Schrankgerät eines anderen Kunden gehört in dessen Rahmen.
  if (detail.device && detail.device.customer_id && String(detail.device.customer_id) !== String(customerId)) {
    window.location.replace(`#/kunden/${detail.device.customer_id}/geraete/r${rackDeviceId}`);
    return;
  }
  await renderRackDeviceFile(customerId, deviceViewState.customer, `r${rackDeviceId}`, detail, { container: target });
}

// --- Detailansicht eines Geräts --------------------------------------------------------------
//
// Aufbau nach dem Muster der großen RMM-Werkzeuge, weil es sich bewährt hat: Reiter oben,
// darunter drei Spalten — links die Ressourcen als eigene Bausteine, in der Mitte die Fakten zum
// Gerät, rechts was zuletzt passiert ist. Man sieht damit beim Öffnen sofort, wie es dem Gerät
// geht, ohne irgendwo hinzuscrollen.
//
// Bewusst nur drei Reiter, und zwar die drei, zu denen es auch wirklich Inhalt gibt. Leere Reiter
// für Patching oder Software wären ein Versprechen, das die Oberfläche nicht halten kann.

let deviceTab = "ueberblick";
let deviceTabFromLink = false;   // Reiter kam über ?tab= — beim ersten Rendern nicht zurücksetzen

async function renderDeviceDetail(deviceId, keepTab) {
  const target = document.getElementById("dev-detail");
  if (!target) return;
  target.innerHTML = loadingHtml("Lädt Gerät...");
  if (!keepTab && !deviceTabFromLink) deviceTab = "ueberblick";
  deviceTabFromLink = false;

  let data;
  try {
    data = await api(`/api/general-devices/${deviceId}/detail`);
  } catch (err) {
    // Alter Link auf ein zusammengeführtes Gerät (device_key_aliases, Migration 034): zum
    // behaltenen Gerät weiter (vorher in der Geräteakte, device-file-ui.js renderDeviceFile).
    const cid = deviceViewState.customerId;
    const resolved = cid ? await api(`/api/customers/${cid}/device-file/g${encodeURIComponent(deviceId)}/resolve`).catch(() => null) : null;
    const m = resolved && /^g(\d+)$/.exec(String(resolved.key || ""));
    if (m && m[1] !== String(deviceId)) { window.location.replace(`#/kunden/${cid}/geraete/${m[1]}`); return; }
    throw err;
  }
  const { device } = data;
  const st = deviceStatus(device, data.agent);
  const customerId = deviceViewState.customerId || device.customer_id;
  const deviceKey = `g${device.id}`;
  const ip = (device.ip_adresse || "").trim();
  const centralId = deviceViewState.customer && deviceViewState.customer.central_id;
  const ticketHref = centralId
    ? moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${device.name}`, source: "doku-geraeteakte", device: deviceKey })
    : null;

  const tabs = [
    { key: "ueberblick", label: "Überblick" },
    // Fernwartung (rmm-tools-ui.js): nur mit Agent, gleich neben dem Überblick. Richtlinie gibt es
    // auch ohne — sie sagt, was gälte, sobald einer installiert ist.
    // Ohne RMM-Recht (rmm.view bzw. mindestens ein Werkzeugrecht) gibt es den Reiter gar nicht.
    ...(data.agent && rmmToolsAvailable() ? [{ key: "werkzeuge", label: "Werkzeuge" }] : []),
    { key: "inventar", label: "Inventar" },
    // Was früher nur die Geräteakte zeigte (Zugänge, Schrank, Tickets, Runbooks, Überwachung,
    // Wissen) — seit 2026-09-28 gibt es für ein Doku-Gerät nur noch diese eine Ansicht.
    { key: "doku", label: "Dokumentation" },
    ...(can("rmm.view") ? [{ key: "richtlinie", label: "Richtlinie" }] : []),
    { key: "verlauf", label: "Verlauf" },
  ];
  if (!tabs.some((t) => t.key === deviceTab)) deviceTab = "ueberblick";

  target.innerHTML = `
    <a class="btn btn-ghost btn-sm dev-back" href="#/kunden/${customerId}/geraete">Zurück zur Liste</a>

    <div class="dev-head">
      <div>
        <h1 class="dev-title">${escapeHtml(device.name || "(ohne Namen)")}</h1>
        <div class="dev-meta">
          <span class="dev-status ${st.key === "online" ? "is-online" : ""}">
            <span class="dot ${st.dot}" aria-hidden="true"></span>${escapeHtml(st.label)}
          </span>
          ${device.geraetetyp ? `<span class="sep">·</span><span>${escapeHtml(device.geraetetyp)}</span>` : ""}
          ${device.location_name ? `<span class="sep">·</span><span>${escapeHtml(device.location_name)}</span>` : ""}
          ${device.ip_adresse ? `<span class="sep">·</span><span>${escapeHtml(device.ip_adresse)}</span>` : ""}
          ${data.agent ? `<span class="sep">·</span><span title="Verknüpfter Agent">Agent ${escapeHtml(data.agent.agent_version || "?")}${
            data.agent.service_mode && data.agent.last_heartbeat_at ? `, Kontakt ${escapeHtml(relativeTimeDe(Date.now() - new Date(data.agent.last_heartbeat_at).getTime()))}` : ""
          }${data.agent.status === "quarantined" ? " (Quarantäne)" : ""}</span>` : ""}
        </div>
      </div>
      <div class="cluster">
        ${can("rmm.power.wake") && (device.mac_adresse || data.agent) ? `<button type="button" class="btn btn-ghost btn-sm" id="dev-wake-btn">Aufwecken</button>` : ""}
        ${meState.canWrite ? `<button type="button" class="btn btn-secondary btn-sm" id="dev-edit-btn">Bearbeiten</button>
          <button type="button" class="btn btn-ghost btn-sm" id="dev-location-btn">Standort zuweisen</button>` : ""}
        ${ticketHref ? `<span id="dev-ticket-new"></span>` : ""}
        ${moreMenuHtml([
          // Inventar 2 N2: ein Weg zum Etikett (openLabelsForDevices), wie Zeilenmenü und Sammelaktion.
          centralId ? { label: "Etikett drucken", action: "labels" } : null,
          ip ? { label: `In ${window.stack.appName("lookup")} prüfen`, href: moduleUrlDF("lookup", "", {}) } : null,
          ip ? { label: `In ${window.stack.appName("status")} überwachen`, action: "monitor" } : null,
          { label: "Im Netzwerkplan zeigen", href: `#/kunden/${customerId}/netzwerkplan?geraet=${deviceKey}` },
        ], { small: true })}
      </div>
    </div>

    <!-- Schnellaktionen (rmm-device-ui.js): häufige Befehle direkt unter Aufwecken/Bearbeiten. -->
    <div id="dev-quick" hidden></div>

    <!-- Vorfall und Wartung (Knöpfe bzw. Hinweis) in EINER Zeile unter dem Kopf; ein offener
         Vorfall / eine laufende Wartung nimmt als Hinweis die ganze Breite ein. -->
    <div class="dev-ops">
      <div id="device-file-incident"></div>
      <div id="device-file-maint"></div>
    </div>
    <div id="dev-agent-block"></div>

    <div class="tabs" role="tablist" aria-label="Geräteansicht">
      ${tabs
        .map(
          (t) => `<button type="button" role="tab" id="devtab-${t.key}" data-tab="${t.key}"
                    class="tab-btn" aria-selected="${t.key === deviceTab}">${t.label}</button>`
        )
        .join("")}
    </div>

    <div id="dev-panel">${deviceTabPanelHtml(data, customerId)}</div>
  `;

  const tablist = target.querySelector(".tabs");
  wireTablist(tablist, (tab) => {
    deviceTab = tab.dataset.tab;
    renderDeviceDetail(deviceId, true).then(() => document.getElementById(tab.id)?.focus());
  });

  wireAlertActions(target, () => renderDeviceDetail(deviceId, true));

  // Nur im jeweiligen Reiter vorhanden; ohne Behälter steigen beide von selbst aus.
  mountDeviceTools(document.getElementById("rmm-tools"), data);
  // D2 (Abschluss-Fixrunde 2): Bearbeiten und Standort zuweisen am Gerät.
  document.getElementById("dev-edit-btn")?.addEventListener("click", () => openDeviceEditDialog(customerId, device.id));
  document.getElementById("dev-location-btn")?.addEventListener("click", () => openBulkLocationDialog(customerId, [device.id], () => route()));
  // I1/D3: Agent-Aktionen am Gerät (seine Agenten aus der schon geladenen Agentenliste des Kunden).
  mountDeviceAgentBlock(document.getElementById("dev-agent-block"), customerId,
    (deviceViewState.agents || []).filter((a) => a.general_device_id === device.id && a.status !== "revoked"));
  // Wake-on-LAN über einen Agenten am Standort (rmm-software-ui.js)
  wireDeviceWake(document.getElementById("dev-wake-btn"), device, data.agent);
  // Schnellaktionen: Werkzeuge öffnen den Reiter Werkzeuge beim passenden Werkzeug.
  // Alle RMM-Abrufe hängen am Recht rmm.view (die Routen verlangen es): ohne das Recht keine Hintergrundaufrufe,
  // also auch keine 403 in Konsole und Netzwerk.
  const rmmView = can("rmm.view");
  if (rmmView) {
    mountDeviceQuickActions(document.getElementById("dev-quick"), data.agent, (toolKey) => {
      rmmToolKey = toolKey;
      deviceTab = "werkzeuge";
      renderDeviceDetail(deviceId, true).then(() => document.getElementById(`rmmtool-${toolKey}`)?.focus());
    });
    mountDeviceSnmp(document.getElementById("dev-snmp"), device);
    // Datensicherung (rmm-backup-ui.js, Welle 2): nur sichtbar, wenn am Gerät etwas gefunden wurde.
    mountDeviceBackup(document.getElementById("dev-backup"), device);
    // Virenschutz (rmm-av-ui.js, Welle 4): Produkt, Echtzeitschutz, Signaturen, Bedrohungen.
    mountDeviceAv(document.getElementById("dev-av"), device);
    mountDevicePolicy(document.getElementById("rmm-policy"), data);
  }
  // Ticket anlegen: Recht kommt aus tickets (canCreate), bis zur Antwort deaktiviert.
  mountNewTicketButton(document.getElementById("dev-ticket-new"), customerId, deviceKey, ticketHref, "btn btn-secondary btn-sm");
  wireMoreMenuActions(customerId, deviceKey, { host: ip, deviceName: device.name, centralId });
  // Wartungsmodus und Vorfall (rmm-worklist-ui.js / rmm-incident-ui.js) über allen Reitern,
  // Leistungsverlauf im Überblick — vorher nur in der Geräteakte.
  if (rmmView) {
    mountDeviceMaintenance(document.getElementById("device-file-maint"), customerId, device.id, device.name);
    mountDeviceIncident(document.getElementById("device-file-incident"), customerId, device.id, device.name);
  }
  if (data.agent && rmmView) mountDevicePerformance(document.getElementById("device-file-perf"), device.id);
  if (document.getElementById("dev-tickets")) loadTicketsCard(customerId, deviceKey, "dev-tickets");
  if (deviceTab === "doku") {
    wireFolds();
    wireSensitiveDisplays(target);
    loadRackLinkCard(customerId, deviceKey, device);
    loadTicketsCard(customerId, deviceKey);
    loadRunbooksCard(customerId, deviceKey);
    loadEmergencyCard(customerId, deviceKey);
    loadMonitorsCard(customerId, [ip, device.name].filter(Boolean));
    loadKnowledgeCard(customerId, deviceKey, [device.name, device.geraetetyp, device.os].filter(Boolean).join(" "));
  }

  // Nur im Überblick vorhanden — in den anderen Reitern gibt es den Behälter nicht, und
  // mountRelations steigt dann von selbst aus.
  mountRelations(document.getElementById("dev-relations"), {
    customerId,
    type: "general_device",
    id: device.id,
    canEdit: meState.canWrite,
  });

  target.querySelectorAll(".sugg-row [data-decide]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const row = btn.closest(".sugg-row");
      row.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        await api(`/api/suggestions/${row.dataset.id}/decide`, {
          method: "POST",
          body: JSON.stringify({ decision: btn.dataset.decide }),
        });
      } catch (err) {
        row.querySelectorAll("button").forEach((b) => (b.disabled = false));
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
        return;
      }
      // Liste links und Gerät rechts neu — der Zähler am Listeneintrag und die Doku-Felder
      // haben sich beide geändert.
      await renderDeviceDetail(deviceId, true);
      if (deviceViewState.customerId) {
        const { items } = await api(`/api/customers/${deviceViewState.customerId}/devices-overview`);
        deviceViewState.items = items;
        renderDeviceRail(deviceId);
      }
    });
  });
}

function deviceTabPanelHtml(data, customerId) {
  if (deviceTab === "inventar") return deviceInventarHtml(data, customerId);
  if (deviceTab === "verlauf") return deviceVerlaufHtml(data, customerId);
  if (deviceTab === "werkzeuge") return deviceToolsHtml(data);
  if (deviceTab === "richtlinie") return devicePolicyHtml(data);
  if (deviceTab === "doku") return deviceDokuHtml(data);
  return deviceUeberblickHtml(data, customerId);
}

// Reiter „Dokumentation": die Karten der früheren Geräteakte (device-file-ui.js lädt sie nach).
function deviceDokuHtml({ device }) {
  return `
    <div class="device-file-grid">
      <section class="card" data-fold="zugaenge"><h2>Zugänge</h2>${renderAccessCard(device)}</section>
      <section class="card" data-fold="verknuepfung"><h2>Schrank</h2><div id="device-file-link">${loadingTextHtml("Lädt Verknüpfung...")}</div></section>
      <section class="card" data-fold="tickets"><h2>Tickets</h2><div id="device-file-tickets">${loadingTextHtml("Lädt Tickets...")}</div></section>
      <section class="card" data-fold="runbooks"><h2>Runbooks</h2><div id="device-file-runbooks">${loadingTextHtml("Lädt Durchläufe...")}</div></section>
      <section class="card" data-fold="notfallplan" id="device-file-emergency-card" hidden><h2>Notfallplan</h2><div id="device-file-emergency"></div></section>
      <section class="card" data-fold="ueberwachung"><h2>Überwachung</h2><div id="device-file-monitors">${loadingTextHtml("Lädt Überwachung...")}</div></section>
      <section class="card" data-fold="wissen"><h2>Wissen</h2><div id="device-file-knowledge">${loadingTextHtml("Sucht Wissenseinträge...")}</div></section>
    </div>`;
}

// --- Überblick -------------------------------------------------------------------------------


// --- Doku-Vorschläge am Gerät (Masterplan Kap. 54/122) ---------------------------------------
//
// Was der Agent anders sieht als die Dokumentation, liegt hier als Vorschlag. Drei Antworten
// (Kap. 54): übernehmen, ignorieren, oder dieses Feld künftig ohne Rückfrage vom Agenten nehmen.
// Bis jemand antwortet, ändert sich in der Dokumentation nichts.
const SUGGESTION_FIELD_LABELS = {
  name: "Name", ip_adresse: "IP-Adresse", mac_adresse: "MAC-Adresse", os: "Betriebssystem",
  geraetetyp: "Gerätetyp", standort: "Standort (Freitext)", bemerkungen: "Bemerkungen",
  machine_guid: "Machine GUID", smbios_uuid: "SMBIOS UUID", serial: "Seriennummer", ad_object_guid: "AD ObjectGUID",
};

function suggestionsPanelHtml(suggestions) {
  if (!suggestions || suggestions.length === 0) return "";
  const n = suggestions.length;
  // Befund 6: Übernehmen schreibt einen agentengelieferten Wert in die Dokumentation und
  // verlangt seither rmm.agent.link. Ohne das Recht bleibt die Liste sichtbar (sehen darf sie
  // jeder), aber ohne Knöpfe — entscheiden tut ohnehin der Server.
  const mayDecide = can("rmm.agent.link");
  return `
    <section class="dash-card sugg-panel" aria-labelledby="sugg-title">
      <header class="dash-card-head">
        <h2 id="sugg-title">${n} erkannte ${n === 1 ? "Änderung" : "Änderungen"}</h2>
        <span class="muted">vom Agenten gemeldet — noch nichts davon übernommen</span>
      </header>
      <ul class="sugg-list">
        ${suggestions
          .map(
            (s) => `<li class="sugg-row" data-id="${s.id}">
              <div class="sugg-field">${escapeHtml(SUGGESTION_FIELD_LABELS[s.field_name] || s.field_name)}</div>
              <div class="sugg-values">
                <span class="sugg-old">${escapeHtml(s.documented_value || "—")}</span>
                <span class="sugg-arrow" aria-hidden="true">→</span>
                <span class="sugg-new">${escapeHtml(s.kind === "append" && s.documented_value ? `${s.documented_value} · ${s.detected_value}` : s.detected_value)}</span>
              </div>
              ${mayDecide ? `<div class="cluster sugg-actions">
                <button type="button" class="btn btn-sm btn-primary" data-decide="accept">Übernehmen</button>
                <button type="button" class="btn btn-sm btn-ghost" data-decide="ignore">Ignorieren</button>
                <button type="button" class="btn btn-sm btn-ghost" data-decide="accept_always"
                        title="Dieses Feld künftig ohne Rückfrage vom Agenten übernehmen">Künftig automatisch</button>
              </div>` : `<div class="text-xs muted">Zum Übernehmen fehlt das Recht.</div>`}
            </li>`
          )
          .join("")}
      </ul>
    </section>`;
}

// Live-Inventar (Kap. 56): das, was der Agent zuletzt über sich gemeldet hat — als eigene Ebene,
// schreibgeschützt, ohne Kopieren in Doku-Felder.
function liveInventoryHtml(inv) {
  if (!inv || !inv.server) return "";
  const srv = inv.server;
  const list = (a) => (Array.isArray(a) && a.length ? a.join(", ") : "");
  return `<div class="dash-subsection live-inv">
    <h3>Live-Inventar <span class="muted">schreibgeschützt, vom Agenten am ${window.stackFormat.dateTime(inv.received_at)}</span></h3>
    <dl class="facts">
      ${factHtml("Hersteller / Modell", [srv.manufacturer, srv.model].filter(Boolean).join(" "))}
      ${factHtml("Seriennummer", srv.serialNumber, true)}
      ${factHtml("Betriebssystem", srv.os)}
      ${factHtml("Domäne", srv.domain)}
      ${factHtml("Rollen", list(srv.roles))}
      ${factHtml("IP-Adressen", list(srv.ipAddresses), true)}
      ${factHtml("MAC-Adressen", list(srv.macAddresses), true)}
      ${factHtml("Gerätetyp (erkannt)", srv.deviceType)}
      ${inv.n_vms ? factHtml("Virtuelle Maschinen", String(inv.n_vms)) : ""}
      ${inv.n_printers ? factHtml("Drucker", String(inv.n_printers)) : ""}
      ${inv.n_computers ? factHtml("Computer im AD", String(inv.n_computers)) : ""}
      ${factHtml("Collector", inv.collector_version)}
    </dl>
  </div>`;
}

function deviceUeberblickHtml({ device, agent, metrics, relations, audit, suggestions, liveInventory, alerts, documents }, customerId) {
  return `
    ${alerts && alerts.length ? `<section class="dash-card alert-panel"><header class="dash-card-head"><h2>${alerts.length} ${alerts.length === 1 ? "offener Alarm" : "offene Alarme"}</h2></header>
      <ul class="alert-list">${alerts.map((a) => alertRowHtml({ ...a, customer_id: device.customer_id, general_device_id: device.id, device_name: device.name }, { showCustomer: false, showDevice: false })).join("")}</ul></section>` : ""}
    ${suggestionsPanelHtml(suggestions)}
    <div class="ov-grid">
      <div class="ov-col">${resourcesHtml(device, metrics, customerId, agent)}</div>

      <section class="dash-card ov-facts">
        <header class="dash-card-head"><h2>Informationen zum Gerät</h2></header>
        <dl class="facts">
          ${factHtml("Betriebssystem", device.os)}
          ${factHtml("Gerätetyp", device.geraetetyp)}
          ${factHtml("IP-Adresse", device.ip_adresse)}
          ${factHtml("MAC-Adresse", device.mac_adresse, true)}
          ${factHtml("Standort", device.location_name || device.standort)}
          ${factHtml("Seriennummer", device.serial, true)}
          ${metrics ? factHtml("Angemeldet", metrics.logged_on_user) : ""}
          ${metrics ? factHtml("Laufzeit", uptimeText(metrics.uptime_seconds)) : ""}
          ${clockSkewFactHtml(metrics)}
          ${factHtml("Zuletzt gemeldet", device.last_seen_at ? window.stackFormat.dateTime(device.last_seen_at) : "")}
          ${factHtml("Quelle", device.last_source)}
          ${factHtml("Bemerkungen", device.bemerkungen)}
        </dl>
        ${
          relations.length > 0
            ? `<div class="dash-subsection"><h3>Abhängigkeiten</h3>
                 <ul class="rel-list">${relations
                   .map(
                     // Richtung ausschreiben (Auftrag Punkt 6): „versorgt" heißt, dieses Gerät
                     // trägt das andere; „hängt ab von" heißt, es ist umgekehrt. Ohne das Wort
                     // liest sich eine Beziehungsliste in beide Richtungen gleich.
                     (r) => `<li class="rel-item">
                       <span class="rel-verb">${r.direction === "in" ? "hängt ab von" : "versorgt"}</span>
                       <a href="#/kunden/${customerId}/geraete/${r.related_device_id}">${escapeHtml(r.related_name)}</a>
                       ${r.label ? `<span class="muted">(${escapeHtml(r.label)})</span>` : ""}</li>`
                   )
                   .join("")}</ul>
               </div>`
            : ""
        }
        ${liveInventoryHtml(liveInventory)}
      </section>

      <section class="dash-card ov-activity">
        <header class="dash-card-head"><h2>Aktivität</h2></header>
        ${activityHtml(audit, 8)}
        ${deviceDocumentsHtml(documents, customerId)}
        <!-- Verknüpfungen (2026-09-21): derselbe Baustein wie auf Lizenz-, Dokument- und
             Asset-Ansicht. Nachgeladen statt mitgeliefert, damit die Geräte-Detailabfrage nicht um
             eine weitere Auflösung über acht Tabellen wächst. -->
        <div class="dash-subsection"><h3>Tickets</h3><div id="dev-tickets">${loadingTextHtml("Lädt Tickets...")}</div></div>
        <div class="dash-subsection" id="dev-relations"></div>
        <!-- SNMP-Überwachung (Agent 2.6, rmm-device-ui.js): Drucker, USV, Switch über einen Agenten am Standort. -->
        <div class="dash-subsection" id="dev-snmp"></div>
      </section>
    </div>
    ${agent ? `<section class="dash-card mt-4" id="dev-backup" hidden></section>` : ""}
    ${agent ? `<section class="dash-card mt-4" id="dev-av" hidden></section>` : ""}
    ${agent ? `<section class="dash-card mt-4"><header class="dash-card-head"><h2>Leistungsverlauf</h2></header><div id="device-file-perf"></div></section>` : ""}`;
}

// Die Bausteine links. Jeder beantwortet eine Frage, und zwar dieselbe Frage, die man auch bei
// einem Anruf "der Rechner ist langsam" als erstes stellt.
function resourcesHtml(device, metrics, customerId, agent) {
  // Ohne Agent und ohne jede Meldung: der Weg zum Agenten. Mit Agent, aber ohne Messwerte: kein
  // „Agent installieren" (er ist ja da), sondern der Hinweis, dass noch keine Werte kamen.
  if (!metrics && !device.last_seen_at && !agent) {
    return `<div class="dev-empty ov-empty">
      <p><strong>Meldet sich noch nicht.</strong>
         Sobald der Collector darauf läuft, stehen hier Auslastung, Laufzeit und
         Sicherheitsstatus.</p>
      <a class="btn btn-primary btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=installation">Agent installieren</a>
    </div>`;
  }
  if (!metrics) {
    return `<div class="dev-empty ov-empty">
      <p><strong>Noch keine Messwerte.</strong>
         Das Gerät wurde erfasst, meldet aber noch keine laufenden Werte.</p>
    </div>`;
  }

  const disks = Array.isArray(metrics.disks) ? metrics.disks : [];

  return `
    ${resCardHtml("Prozessor", metrics.cpu_percent, "%", metrics.cpu_percent, 80, 92, "ausgelastet")}
    ${resCardHtml(
      "Arbeitsspeicher",
      metrics.mem_percent,
      "%",
      metrics.mem_percent,
      85,
      95,
      metrics.mem_total_gb
        ? `${(((metrics.mem_percent || 0) / 100) * metrics.mem_total_gb).toFixed(1)} von ${metrics.mem_total_gb} GB`
        : "ausgelastet"
    )}

    <section class="dash-card res-card">
      <h3 class="res-title">Laufwerke</h3>
      ${
        disks.length === 0
          ? `<p class="m-0 text-sm muted">keine erfasst</p>`
          : disks
              .map((d) => {
                const used = d.totalGb ? ((d.totalGb - d.freeGb) / d.totalGb) * 100 : 0;
                const tone = used >= 92 ? "is-fail" : used >= 85 ? "is-warn" : "";
                return `<div class="res-row">
                  <div class="res-row-head">
                    <span>${escapeHtml(d.drive || "")}</span>
                    <span class="res-num">${Math.round(used)} %</span>
                  </div>
                  <div class="health-bar ${tone}"><span style="width:${used.toFixed(0)}%"></span></div>
                  <span class="res-sub">${d.freeGb} von ${d.totalGb} GB frei</span>
                </div>`;
              })
              .join("")
      }
    </section>

    <section class="dash-card res-card">
      <h3 class="res-title">Sicherheit</h3>
      <ul class="sec-list">
        ${secRowHtml("Defender", metrics.defender_ok)}
        ${secRowHtml("Firewall", metrics.firewall_ok)}
        ${secRowHtml("BitLocker", metrics.bitlocker ? metrics.bitlocker.startsWith("Aktiv") : null, metrics.bitlocker)}
        ${secRowHtml("Neustart erforderlich", metrics.pending_reboot === true ? false : metrics.pending_reboot === false ? true : null,
                     metrics.pending_reboot === true ? "ja" : metrics.pending_reboot === false ? "nein" : "")}
      </ul>
    </section>`;
}

// Uhrzeit des Geräts (Tiefen-Audit A8, P1-5): erst ab 2 Minuten Abweichung erwähnenswert — eine
// falsche Uhr lässt Befehle beim Agenten still verfallen. Zeichen + Wort, nicht nur Farbe.
function clockSkewFactHtml(m) {
  const s = m ? m.clock_skew_seconds : null;
  if (s === null || s === undefined || Math.abs(s) < 120) return "";
  const abs = Math.abs(s);
  const amount = abs < 7200 ? `${Math.round(abs / 60)} min` : `ca. ${String(Math.round(abs / 360) / 10).replace(".", ",")} h`;
  return factHtml("Uhrzeit", `${abs > 300 ? "!" : "–"} geht ${amount} ${s > 0 ? "nach" : "vor"}`);
}

function resCardHtml(title, value, unit, level, warnAt, failAt, sub) {
  if (value === null || value === undefined) return "";
  const pct = Math.max(0, Math.min(100, level ?? 0));
  const tone = pct >= failAt ? "is-fail" : pct >= warnAt ? "is-warn" : "";
  return `<section class="dash-card res-card">
    <h3 class="res-title">${escapeHtml(title)}</h3>
    <div class="res-big">${Math.round(value)}<span class="unit">${escapeHtml(unit)}</span></div>
    <div class="health-bar ${tone}"><span style="width:${pct.toFixed(0)}%"></span></div>
    ${sub ? `<span class="res-sub">${escapeHtml(sub)}</span>` : ""}
  </section>`;
}

// Form UND Farbe, nicht Farbe allein — sonst ist der Sicherheitsstatus für farbfehlsichtige
// Nutzer nicht lesbar.
function secRowHtml(label, ok, text) {
  const state = ok === null || ok === undefined ? "unknown" : ok ? "ok" : "bad";
  const mark = state === "ok" ? "✓" : state === "bad" ? "!" : "–";
  const value = text || (state === "ok" ? "aktiv" : state === "bad" ? "nicht aktiv" : "unbekannt");
  return `<li class="sec-row is-${state}">
    <span class="sec-mark" aria-hidden="true">${mark}</span>
    <span class="sec-label">${escapeHtml(label)}</span>
    <span class="sec-value">${escapeHtml(value)}</span>
  </li>`;
}

// --- Inventar --------------------------------------------------------------------------------

function deviceInventarHtml({ device, tags, canViewSecrets }, customerId) {
  const identity = [
    ["Seriennummer", device.serial],
    ["Machine GUID", device.machine_guid],
    ["SMBIOS UUID", device.smbios_uuid],
    ["AD ObjectGUID", device.ad_object_guid],
  ].filter(([, v]) => v);

  return `
    <section class="dash-card">
      <header class="dash-card-head"><h2>Dokumentation</h2></header>
      <dl class="facts-grid">
        ${fieldHtml("Name", device.name)}
        ${fieldHtml("Gerätetyp", device.geraetetyp)}
        ${fieldHtml("IP-Adresse", device.ip_adresse)}
        ${fieldHtml("MAC-Adresse", device.mac_adresse, "mono")}
        ${fieldHtml("Betriebssystem", device.os)}
        ${fieldHtml("Standort", device.location_name || device.standort)}
        ${fieldHtml("Benutzername", canViewSecrets ? device.username : "—")}
        ${fieldHtml("Bemerkungen", device.bemerkungen)}
      </dl>
      ${
        tags.length > 0
          ? `<div class="dash-subsection"><h3>Tags</h3><div class="tag-badges">${tags
              .map((t) => `<span class="tag-badge">${escapeHtml(t.name)}</span>`)
              .join("")}</div></div>`
          : ""
      }
    </section>

    <section class="dash-card">
      <header class="dash-card-head"><h2>Identität</h2></header>
      ${
        identity.length === 0
          ? `<p class="m-0 text-sm measure muted">
               Für dieses Gerät ist noch keine Identität hinterlegt. Sie entsteht beim ersten Lauf
               des Collectors — ab dann wird das Gerät auch nach Umbenennung oder Hardwaretausch
               wiedererkannt statt doppelt angelegt.
             </p>`
          : `<p class="mt-0 agent-hint">Woran dieses Gerät wiedererkannt wird.</p>
             <dl class="facts-grid">${identity.map(([l, v]) => fieldHtml(l, v, "mono")).join("")}</dl>`
      }
    </section>`;
}

// --- Verlauf ---------------------------------------------------------------------------------

function deviceVerlaufHtml({ audit }, customerId) {
  return `
    <section class="dash-card">
      <header class="dash-card-head">
        <h2>Verlauf</h2>
        <a class="btn btn-ghost btn-sm" href="#/datenpflege/verlauf/${customerId}">Alle Änderungen des Kunden</a>
      </header>
      ${activityHtml(audit, 50)}
    </section>`;
}

function activityHtml(audit, limit) {
  if (!audit || audit.length === 0) {
    return `<p class="m-0 text-sm muted">
      Für dieses Gerät wurde noch nichts aufgezeichnet.
    </p>`;
  }
  return `<ul class="act-list">${audit
    .slice(0, limit)
    .map(
      (a) => `<li class="act-item">
        <div class="act-main">${escapeHtml(a.action)}${a.detail ? ` — ${escapeHtml(a.detail)}` : ""}</div>
        <div class="act-meta">${escapeHtml(a.actor || "unbekannt")} · ${window.stackFormat.dateTimeSeconds(a.created_at)}</div>
      </li>`
    )
    .join("")}</ul>`;
}

// --- Kleinkram -------------------------------------------------------------------------------

function factHtml(label, value, mono) {
  const has = value !== null && value !== undefined && String(value).trim() !== "";
  if (!has) return "";
  return `<div class="fact">
    <dt>${escapeHtml(label)}</dt>
    <dd${mono ? ' class="mono"' : ""}>${escapeHtml(String(value))}</dd>
  </div>`;
}

function uptimeText(seconds) {
  // BIGINT kommt aus node-postgres als Zeichenkette — ohne Umwandlung wäre das eine Textaddition.
  const s = Number(seconds || 0);
  if (!s) return "";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d > 0 ? `${d} Tage, ${h} Stunden` : `${h} Stunden`;
}

function fieldHtml(label, value, extraClass) {
  const has = value !== null && value !== undefined && String(value).trim() !== "";
  return `<div>
    <dt>${escapeHtml(label)}</dt>
    <dd class="${has ? extraClass || "" : "is-empty"}">${has ? escapeHtml(String(value)) : "nicht dokumentiert"}</dd>
  </div>`;
}

// --- Agent-Installation (Karte auf der Kundenübersicht) ---------------------

// MSI- und ZIP-Knopf für einen Kunden oder Standort (base = "/api/customers/<id>" bzw. "/api/locations/<id>").
// Ohne Recht deaktiviert und mit Grund, nie ein Link, dessen Klick eine Fehler-Datei speichert.
function agentDownloadButtons(base, mayDownload) {
  if (!mayDownload) {
    const why = "Dafür fehlt das Recht „Enrollment verwalten“.";
    return `<button type="button" class="btn btn-primary btn-sm" disabled title="${why}">Installationsdatei (MSI)</button>
      <button type="button" class="btn btn-ghost btn-sm" disabled title="${why}">Paket für GPO (ZIP)</button>`;
  }
  return `<a class="btn btn-primary btn-sm" href="${base}/agent-msi" download>Installationsdatei (MSI)</a>
    <a class="btn btn-ghost btn-sm" href="${base}/agent-paket" download
       title="MSI und Installieren.ps1 für Gruppenrichtlinie oder Freigabe">Paket für GPO (ZIP)</a>`;
}

// Die Agent-Karte. Kern der Aussage: pro Standort eine Datei, sonst nichts.
//
// Vorher standen hier zwei Knoepfe mit der Aufschrift "MSI" — einer fuer die rohe Datei ohne
// Token, einer beim Token. Wer den falschen nahm, installierte einen Collector, der sich nie
// melden konnte, und merkte es erst, wenn nichts ankam. Die rohe Datei ist deshalb aus der
// Oberflaeche verschwunden, und der Zugang ist kein Gegenstand mehr, den jemand anlegt: er
// entsteht beim ersten Download fuer einen Standort und wird danach wiederverwendet.
function agentCardHtml(customerId, info, tokens, locations) {
  if (!info || !info.available) {
    return `
      <section class="dash-card" id="agent">
        <header class="dash-card-head"><h2>Agent installieren</h2></header>
        <p class="m-0 text-sm muted">
          Die Installationsdatei steht auf diesem Server gerade nicht bereit.
          Sie entsteht mit <code>agent/build.sh</code>.
        </p>
      </section>`;
  }

  const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
  const size = info.files.msi ? mb(info.files.msi.size) : "";
  const list = locations || [];
  // Die Dateien verlangen serverseitig rmm.enrollment.manage; ohne das Recht kein Knopf, der ins Leere
  // (403) läuft — stattdessen ein deaktivierter Knopf mit Grund (Durchklick 2026-09-30, E1).
  const mayDownload = can("rmm.enrollment.manage");

  return `
    <section class="dash-card" id="agent">
      <header class="dash-card-head">
        <h2>Agent installieren</h2>
      </header>

      <p class="mt-0 mb-4 mx-0 text-sm measure muted">
        Eine Installationsdatei je Standort: auf den Rechner legen und doppelklicken, fertig. Der
        Zugang steckt im Dateinamen — die Datei deshalb nicht umbenennen. Für die Verteilung per
        Gruppenrichtlinie oder Freigabe gibt es das Paket (ZIP) mit Skript. Neue Rechner erscheinen
        danach im Reiter Geräte und warten dort auf Freigabe.
      </p>

      ${
        list.length === 0
          ? `<p class="m-0 text-sm muted">
               Dieser Kunde hat noch keinen Standort —
               ${agentDownloadButtons(`/api/customers/${customerId}`, mayDownload)}
             </p>`
          : `<ul class="agent-loc-list">
               ${list
                 .map(
                   // Seit Agent 2.7.3 ist die MSI der Standardweg: unveränderte Datei, der Token
                   // steht im Dateinamen (server.js sendMsiWithToken). Das ZIP mit Skript bleibt
                   // für GPO und Freigaben, wo der Dateiname nicht mitreist.
                   // `cluster` (tokens.css): auf schmalen Schirmen brechen die Knöpfe um statt
                   // die Seite zu verbreitern (Live-Check M3); am Desktop passt alles in eine Zeile.
                   (l) => `<li class="agent-loc cluster">
                     <span class="agent-loc-name">${escapeHtml(l.name)}</span>
                     ${agentDownloadButtons(`/api/locations/${l.id}`, mayDownload)}
                   </li>`
                 )
                 .join("")}
             </ul>`
      }

      ${mayDownload ? "" : `<p class="agent-hint" role="note">Die Installationsdateien lädt, wer Agent-Zugänge verwalten darf (Recht „Enrollment verwalten“). Frag dafür einen Administrator.</p>`}
      ${agentDownloadWarnungHtml()}
      ${size ? `<p class="agent-hint">${info.version ? `Agent ${escapeHtml(info.version)}, ` : ""}${escapeHtml(size)}${info.files.msi.built ? `, bereitgestellt am ${escapeHtml(window.stackFormat.dateTime(info.files.msi.built))}` : ""}. Alle Kunden laden immer diese aktuelle Fassung.</p>` : ""}

      ${
        (tokens || []).length > 0 && meState.isAdmin
          ? `<details class="agent-advanced">
               <summary>Zugänge verwalten</summary>
               <p class="mt-3 mb-3 mx-0 text-sm measure muted">
                 Je Standort gibt es genau einen Zugang; er entsteht beim ersten Download und wird
                 wiederverwendet. Widerrufen sperrt nur neue Installationen — bereits gemeldete
                 Geräte laufen weiter, und beim nächsten Download entsteht ein neuer Zugang.
               </p>
               ${enrollTokenListHtml(tokens)}
             </details>`
          : ""
      }
    </section>`;
}

function wireAgentCard(customerId, locations, reload) {
  // Kein "Token erzeugen" mehr und kein Befehlszeilen-Kopierknopf: der Zugang entsteht beim
  // ersten Download je Standort von selbst, und die Datei traegt ihn bereits in sich.
  view.querySelectorAll(".token-revoke-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Zugang „${b.dataset.name}" widerrufen?

Bereits gemeldete Geräte laufen weiter — nur neue Installationen mit diesem Zugang werden abgelehnt. Beim nächsten Download entsteht ein neuer.`)) return;
      await api(`/api/enrollment-profiles/${b.dataset.id}/revoke`, { method: "POST" });
      if (reload) await reload();
    });
  });
  // Freigabe-Modus eines Zugangs (Tiefen-Audit A8, P0-5): gilt für Agenten, die sich ab jetzt melden.
  view.querySelectorAll(".token-approve-mode-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      const toAuto = b.dataset.auto !== "1";
      const text = toAuto
        ? `Neue Agenten von „${b.dataset.name}" ab jetzt sofort aktivieren?\n\nDann bekommt jedes Gerät, das den Token hat, sofort Befehle, Onboarding-Jobs und deren geheime Parameter. Nur für einen laufenden, geplanten Rollout.`
        : `Neue Agenten von „${b.dataset.name}" ab jetzt erst nach Freigabe aktivieren?`;
      if (!await stackDialog.confirm(text, { title: "Freigabe", confirmLabel: toAuto ? "Sofort aktivieren" : "Freigabe verlangen" })) return;
      try {
        await api(`/api/enrollment-profiles/${b.dataset.id}`, { method: "PATCH", body: JSON.stringify({ autoApprove: toAuto }) });
        if (reload) await reload();
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  });
  // „Token geleakt" (P0-5, Szenario 6): Zugang sperren und die seither registrierten Agenten
  // zurück in die Freigabe. Anders als „Agenten sperren" bleiben die Credentials gültig — echte
  // Geräte lassen sich danach einzeln oder gesammelt wieder freigeben.
  view.querySelectorAll(".token-leaked-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      const since = await stackDialog.prompt(`Seit wann ist der Token von „${b.dataset.name}" vermutlich abgeflossen?\n\nDatum und Uhrzeit (TT.MM.JJJJ HH:MM) — leer = seit dem Anlegen des Zugangs.`,
        { title: "Token geleakt", value: "", confirmLabel: "Weiter", required: false });
      if (since === null) return;
      let iso = "";
      const m = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?\s*$/.exec(since);
      if (since.trim()) {
        if (!m) { stackDialog.error("Bitte als TT.MM.JJJJ oder TT.MM.JJJJ HH:MM angeben."); return; }
        iso = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0)).toISOString();
      }
      try {
        const preview = await api(`/api/enrollment-profiles/${b.dataset.id}/leaked`, { method: "POST", body: JSON.stringify(iso ? { since: iso } : {}) });
        const names = preview.hostnames.length ? `\n\n${preview.hostnames.join(", ")}${preview.agents > preview.hostnames.length ? " …" : ""}` : "";
        const ok = await stackDialog.confirm(`Zugang „${b.dataset.name}" sperren und ${preview.agents} ${preview.agents === 1 ? "Agent" : "Agenten"} (registriert seit ${window.stackFormat.dateTime(preview.since)}) zurück in die Freigabe setzen? Wartende Befehle dieser Agenten werden zurückgezogen.${names}`,
          { title: "Token geleakt", confirmLabel: "Sperren und in Freigabe", danger: true });
        if (!ok) return;
        const out = await api(`/api/enrollment-profiles/${b.dataset.id}/leaked`, { method: "POST", body: JSON.stringify({ confirm: true, ...(iso ? { since: iso } : {}) }) });
        stackDialog.notice(`Zugang gesperrt. ${out.quarantined} ${out.quarantined === 1 ? "Agent wartet" : "Agenten warten"} wieder auf Freigabe, ${out.cancelledCommands} Befehl(e) zurückgezogen.${out.runningCommands ? ` ${out.runningCommands} laufende Befehle laufen zu Ende (Abbrechen erst ab Agent 2.7) — im Verlauf vermerkt.` : ""}`);
        if (reload) await reload();
      } catch (err) { stackDialog.error(err.message || "Fehlgeschlagen."); }
    });
  });
  // Massenwiderruf (AP-8 / Befund 1.9): einen Zugang zu widerrufen hindert nur NEUE
  // Installationen. Ist der Token abgeflossen, laufen die damit registrierten Agenten weiter —
  // dafür gab es bis jetzt keinen Hebel. Zwei Schritte: erst die Vorschau vom Server holen
  // ("n Agenten betroffen"), dann bestätigen.
  view.querySelectorAll(".token-revoke-agents-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      let preview;
      try {
        preview = await api(`/api/enrollment-profiles/${b.dataset.id}/revoke-agents`, { method: "POST", body: JSON.stringify({}) });
      } catch (err) {
        stackDialog.error(err.message || "Vorschau fehlgeschlagen.");
        return;
      }
      openDialog(`
        <h2>Agenten dieses Zugangs sperren</h2>
        <p class="text-sm measure muted">
          <strong>${preview.agents} ${preview.agents === 1 ? "Agent ist" : "Agenten sind"} betroffen</strong>
          (Zugang „${escapeHtml(preview.profile.name)}"). Gesperrt heißt: das Credential ist sofort
          ungültig, wartende Befehle werden abgebrochen. Entsperren ist nicht vorgesehen — ein
          gesperrtes Gerät muss neu registriert werden.
        </p>
        ${
          preview.hostnames.length
            ? `<ul class="rel-list">${preview.hostnames.map((h) => `<li class="rel-item">${escapeHtml(h || "ohne Namen")}</li>`).join("")}
               ${preview.agents > preview.hostnames.length ? `<li class="rel-item muted">… und ${preview.agents - preview.hostnames.length} weitere</li>` : ""}</ul>`
            : `<p class="muted">Kein aktiver Agent hängt an diesem Zugang.</p>`
        }
        <label for="ra-reason">Begründung (steht im Änderungsverlauf)</label>
        <input id="ra-reason" type="text" maxlength="300" placeholder="z. B. Token war auf einer öffentlichen Freigabe">
        <div class="field-error" id="ra-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="ra-cancel">Abbrechen</button>
          <button type="button" class="btn btn-danger" id="ra-go"${preview.agents === 0 ? " disabled" : ""}>${preview.agents} ${preview.agents === 1 ? "Agent" : "Agenten"} sperren</button>
        </div>`);
      document.getElementById("ra-cancel").addEventListener("click", closeDialog);
      document.getElementById("ra-go").addEventListener("click", async () => {
        try {
          const result = await api(`/api/enrollment-profiles/${b.dataset.id}/revoke-agents`, {
            method: "POST",
            body: JSON.stringify({ confirm: true, reason: document.getElementById("ra-reason").value }),
          });
          closeDialog();
          stackDialog.notice(`${result.revoked} Agent(en) gesperrt, ${result.cancelledCommands} Befehl(e) abgebrochen.`);
          if (reload) await reload();
        } catch (err) {
          document.getElementById("ra-error").textContent = err.message;
        }
      });
    });
  });
}

// D5 (Abschluss-Fixrunde): Notaus je Kunde/Standort/Gerät schaltet man beim Kunden (Kunde ›
// RMM-Einstellungen › Notaus des Kunden). Hier nur global; die aktiven Ausnahmen stehen lesend mit
// Link zum Kunden da.
function killSwitchOverridesHtml(overrides) {
  const scopeLabel = { customer: "Kunde", location: "Standort", device: "Gerät" };
  const active = overrides.filter((o) => !o.enabled);
  if (!active.length) return `<p class="text-sm muted">Bei keinem Kunden, Standort oder Gerät ausgelöst. Auslösen je Kunde: Kunde › RMM-Einstellungen › Notaus des Kunden.</p>`;
  return `<ul class="rel-list">${active.map((o) => `<li class="gap-3 rel-item">
    <span class="status-fail"><span aria-hidden="true">✕</span> aus</span>
    <span>${scopeLabel[o.scope] || o.scope} <strong>${escapeHtml(o.scope_name || String(o.scope_id))}</strong></span>
    ${o.owner_customer_id ? `<a class="ml-auto btn btn-ghost btn-sm" href="#/kunden/${o.owner_customer_id}/rmm?abschnitt=notaus">Beim Kunden öffnen</a>` : ""}
  </li>`).join("")}</ul>`;
}

// Feature Flags (Kap. 154): eine Tabelle je Flag — globaler Schalter plus Ausnahmen je Kunde,
// Standort oder Gerät. Die spezifischste Ebene gewinnt.
async function renderFeatureFlags() {
  view.innerHTML = loadingHtml("Lädt...");
  const [{ flags, items }, { customers }] = await Promise.all([api("/api/rmm/flags"), api("/api/customers")]);
  setHeaderPath(["RMM", "#/rmm"], "Funktionsschalter und Notaus");
  const editable = can("rmm.flags.edit");
  const scopeLabel = { customer: "Kunde", location: "Standort", device: "Gerät" };
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Funktionsschalter und Notaus</h1></div>
    </div>
    <p class="measure muted">Riskante Funktionen sind aus, bis jemand sie freischaltet — global oder nur für einen
      Kunden, Standort oder ein Gerät. Die spezifischste Ebene gewinnt.</p>
    ${Object.entries(flags).map(([key, def]) => {
      // Geplantes Flag (feature-flags.js, planned: true): sichtbar als Ankündigung, aber ohne
      // Schalter und ohne Ausnahmen — der Server lehnt ein PUT dafür ohnehin ab.
      if (def.planned) {
        return `<section class="dash-card flag-card" data-flag="${key}">
          <header class="dash-card-head">
            <h2>${escapeHtml(def.label)} <code class="muted">${key}</code></h2>
            <span class="text-sm muted">geplant, noch kein Schalter</span>
          </header>
          <p class="m-0 text-sm muted">${escapeHtml(def.description)}</p>
        </section>`;
      }
      const rows = items.filter((i) => i.flag === key);
      const global = rows.find((r) => r.scope === "global");
      const overrides = rows.filter((r) => r.scope !== "global");
      // `defaultEnabled: true` gilt für den Notaus (agent_commands): ohne globale Zeile ist das
      // Flag AN. Der Schalter muss diesen Standard abbilden, sonst zeigt er „aus" für einen
      // Zustand, in dem Befehle sehr wohl ausgeliefert werden (Hinweis des RMM-Agenten, 6b).
      const defaultOn = def.defaultEnabled === true;
      const effectiveOn = global ? !!global.enabled : defaultOn;
      return `<section class="dash-card flag-card" data-flag="${key}">
        <header class="dash-card-head">
          <h2>${escapeHtml(def.label)} <code class="muted">${key}</code></h2>
          ${key === "patch_rollout"
            // Abschluss-Fixrunde 3 (N1): die Patch-Notbremse schaltet man global in Windows Update, je Kunde
            // beim Kunden — hier nur der Zustand mit Link.
            ? `<span class="flag-global">${effectiveOn ? `<span class="status-ok"><span aria-hidden="true">✓</span> global an</span>` : `<span class="status-fail"><span aria-hidden="true">✕</span> Notbremse global gezogen</span>`} · <a href="#/rmm/updates">in Windows Update schalten</a></span>`
            : `<label class="flag-global">
            <input type="checkbox" class="flag-global-toggle" data-flag="${key}" data-default-on="${defaultOn ? "1" : "0"}" ${effectiveOn ? "checked" : ""} ${editable && !(def.killSwitch && !effectiveOn && !can("rmm.notaus.loesen")) ? "" : "disabled"}>
            global ${effectiveOn ? "an" : "aus"} <span class="muted">(Standard: ${defaultOn ? "an" : "aus"})</span>
          </label>`}
        </header>
        ${
          defaultOn && !effectiveOn
            ? `<div class="callout callout-warn" role="status"><p><span aria-hidden="true">!</span>
                 ${key === "automation_commands"
                   ? `<strong>Skripte und Automatik angehalten.</strong> Werkzeuge am Gerät gehen weiter; Skripte
                      bleiben in der Warteschlange, Jobs, Checks und Patchverwaltung legen keine neuen Befehle an.`
                   : `<strong>Befehlsauslieferung angehalten.</strong> Die Agenten melden weiter, holen aber
                      keine Befehle mehr ab — außer „Prozesse anzeigen“ und „Prozess beenden“, damit sich ein
                      laufendes Skript stoppen lässt. Warteschlangen bleiben stehen, bis dieses Flag wieder an ist.`}
                 ${can("rmm.notaus.loesen") ? "" : " Aufheben darf nur, wer das Recht „Notaus lösen“ hat (Standard: Admins)."}</p></div>`
            : ""
        }
        <p class="mt-0 mb-3 mx-0 text-sm muted">${escapeHtml(def.description)}</p>
        ${def.killSwitch ? killSwitchOverridesHtml(overrides) : overrides.length ? `<ul class="rel-list">${overrides.map((o) => `<li class="gap-3 rel-item">
            <span>${scopeLabel[o.scope] || o.scope} <strong>${escapeHtml(o.scope_name || String(o.scope_id))}</strong> <span class="muted">(#${o.scope_id})</span>: ${o.enabled ? "an" : "aus"}</span>
            <span class="text-xs muted">${escapeHtml(o.updated_by || "")}</span>
            ${editable && !(def.killSwitch && !o.enabled && !can("rmm.notaus.loesen")) ? `<button type="button" class="ml-auto btn btn-ghost btn-sm flag-del-btn" data-id="${o.id}">Entfernen</button>` : ""}
          </li>`).join("")}</ul>` : `<p class="text-sm muted">Keine Ausnahmen.</p>`}
        ${editable && !def.killSwitch ? `<form class="mt-3 flex-wrap gap-2 flag-add-form cluster" data-flag="${key}">
          <select name="scope" aria-label="Ebene">
            <option value="customer">Kunde</option><option value="location">Standort (ID)</option><option value="device">Gerät (ID)</option>
          </select>
          <select name="customer_id" aria-label="Kunde">${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select>
          <input name="scope_id" type="number" min="1" placeholder="ID" aria-label="Kennung" class="hidden w-7">
          <select name="enabled" aria-label="Zustand"><option value="true">an</option><option value="false">aus</option></select>
          <button type="submit" class="btn btn-ghost btn-sm">Ausnahme hinzufügen</button>
        </form>` : ""}
      </section>`;
    }).join("")}`;

  view.querySelectorAll(".flag-global-toggle").forEach((cb) =>
    cb.addEventListener("change", async () => {
      // Ein Flag global AUSzuschalten, das standardmäßig an ist, ist der Notaus: er hält die
      // Befehlsauslieferung für JEDES Gerät an. Vorher die Zahl der betroffenen Geräte zeigen
      // (Sicherheitsbericht 4, Punkt 4 — „kein Modul zeigt, wie viele Objekte betroffen sind").
      if (cb.dataset.defaultOn === "1" && !cb.checked) {
        const overview = await api("/api/rmm/overview").catch(() => null);
        const n = overview?.agents?.total ?? null;
        const scriptsOnly = cb.dataset.flag === "automation_commands";
        const frage =
          (scriptsOnly ? `Skripte und Automatik für ALLE Agenten anhalten?\n\n` : `Befehlsauslieferung für ALLE Agenten anhalten?\n\n`) +
          (n === null ? "" : `${n} ${n === 1 ? "Gerät ist" : "Geräte sind"} betroffen.\n\n`) +
          (scriptsOnly
            ? `Werkzeuge am Gerät bleiben nutzbar. Skripte bleiben in der Warteschlange; Jobs, Checks, Automatik und Patchverwaltung legen keine neuen Befehle an.`
            : `Die Agenten melden weiter; wartende Befehle bleiben in der Warteschlange stehen, bis der Schalter wieder an ist. „Prozesse anzeigen“ und „Prozess beenden“ gehen weiter durch.`);
        if (!await stackDialog.confirm(frage)) {
          cb.checked = true;
          return;
        }
      }
      try {
        await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag: cb.dataset.flag, scope: "global", enabled: cb.checked }) });
        await renderFeatureFlags();
      } catch (err) { cb.checked = !cb.checked; stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    })
  );
  view.querySelectorAll(".flag-del-btn").forEach((btn) =>
    btn.addEventListener("click", async () => {
      try { await api(`/api/rmm/flags/${btn.dataset.id}`, { method: "DELETE" }); await renderFeatureFlags(); }
      catch (err) { stackDialog.error(err.message || "Entfernen fehlgeschlagen."); }
    })
  );
  view.querySelectorAll(".flag-add-form").forEach((form) => {
    const scopeSel = form.querySelector('[name="scope"]');
    const custSel = form.querySelector('[name="customer_id"]');
    const idInput = form.querySelector('[name="scope_id"]');
    scopeSel.addEventListener("change", () => {
      const isCustomer = scopeSel.value === "customer";
      custSel.classList.toggle("hidden", !isCustomer);
      idInput.classList.toggle("hidden", isCustomer);
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const scope = scopeSel.value;
      const scope_id = Number(scope === "customer" ? custSel.value : idInput.value);
      try {
        await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag: form.dataset.flag, scope, scope_id, enabled: form.querySelector('[name="enabled"]').value === "true" }) });
        await renderFeatureFlags();
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  });
}


// ============================================================================
// RMM — globale Übersicht, Alerts, Checks, Gruppen (Masterplan Kap. 63–69, 117–121)
// ============================================================================

const SEVERITY_LABELS = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const ALERT_STATUS_LABELS = { open: "offen", acknowledged: "bestätigt", suppressed: "unterdrückt", resolved: "aufgelöst" };

function severityBadgeHtml(sev) {
  return `<span class="sev-badge sev-${escapeHtml(sev)}">${SEVERITY_LABELS[sev] || escapeHtml(sev)}</span>`;
}

// Sonderalarme (lib/alert-kinds.js) schließen nicht von Hand — kein „Auflösen" für sie.
const ALERT_SPECIAL_KINDS = new Set(["incident", "patch-gate", "site"]);

// Je Alarm genau EINE Primäraktion (Design-Runde 2): die, die man bei diesem Alarm fast immer
// als Nächstes tut. Alles Weitere steht im „⋯"-Menü daneben.
//   Hilfeanfrage ohne Ticket → Ticket anlegen (jemand wartet auf einen Rückruf)
//   Vorfall                  → Vorfall öffnen (er schließt den Alarm)
//   offen                    → Bestätigen („gesehen, kümmere mich")
//   unterdrückt              → Wieder öffnen
//   bestätigt                → Auflösen (bei Sonderalarmen: Gesundheits-Tor → Updates, sonst keine)
function alertPrimaryAction(a) {
  if (a.kind === "help" && !a.ticket_label) return { action: "ticket", label: "Ticket anlegen" };
  if (a.kind === "incident" && a.incident_id) return { href: `#/rmm/vorfaelle/${a.incident_id}`, label: "Vorfall öffnen" };
  if (a.status === "open") return { action: "ack", label: "Bestätigen" };
  if (a.status === "suppressed") return { action: "reopen", label: "Wieder öffnen" };
  if (a.kind === "patch-gate" && can("rmm.patch.approve")) return { href: "#/rmm/updates", label: "Zurückgehaltene Updates" };
  if (ALERT_SPECIAL_KINDS.has(a.kind)) return null;
  return { action: "resolve", label: "Auflösen" };
}

// Die übrigen Aktionen fürs „⋯"-Menü, ohne die Primäraktion.
function alertMenuActions(a, primary) {
  const p = primary && primary.action;
  return [
    !a.ticket_label && p !== "ticket" ? { action: "ticket", label: "Ticket anlegen" } : null,
    a.status === "open" && p !== "ack" ? { action: "ack", label: "Bestätigen" } : null,
    a.status === "open" || a.status === "acknowledged" ? { action: "suppress", label: "Unterdrücken (24 Stunden)" } : null,
    a.status === "suppressed" && p !== "reopen" ? { action: "reopen", label: "Wieder öffnen" } : null,
    !ALERT_SPECIAL_KINDS.has(a.kind) && p !== "resolve" ? { action: "resolve", label: "Auflösen" } : null,
  ].filter(Boolean);
}

function alertActionButtonHtml(a, act, cls) {
  const kind = act.action === "ticket" ? "alert-ticket" : "alert-act";
  return `<button type="button" class="${cls} ${kind}" data-id="${a.id}"${act.action === "ticket" ? "" : ` data-action="${act.action}"`}${cls.includes("menu-item") ? ' role="menuitem"' : ""}>${escapeHtml(act.label)}</button>`;
}

// opts.select: Ankreuzfeld je Zeile für „Ausgewählte bestätigen" (nur offene Alarme sind wählbar).
function alertRowHtml(a, { showCustomer = true, showDevice = true, select = false } = {}) {
  const when = window.stackFormat.dateTimeSeconds(a.opened_at);
  // Alarm → Ticket (Paket alarm-ticket): Rückverweis auf das Ticket bzw. Knopf zum Anlegen.
  const ticket = a.ticket_url && /^https?:\/\//.test(a.ticket_url)
    ? ` · <a href="${escapeHtml(a.ticket_url)}">Ticket ${escapeHtml(a.ticket_label || "")}</a>`
    : a.ticket_label ? ` · Ticket ${escapeHtml(a.ticket_label)}` : "";
  let acts = "";
  if (can("rmm.alerts.ack") && a.status !== "resolved") {
    const primary = alertPrimaryAction(a);
    const primaryHtml = !primary
      ? ""
      : primary.href
        ? `<a class="btn btn-secondary btn-sm" href="${primary.href}">${escapeHtml(primary.label)}</a>`
        : alertActionButtonHtml(a, primary, "btn btn-secondary btn-sm");
    const menu = alertMenuActions(a, primary);
    const menuId = `alert-menu-${a.id}`;
    acts = `<div class="cluster alert-actions">
         ${primaryHtml}
         <div class="more-menu">
           <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${menuId}"
                   aria-label="Weitere Aktionen: ${escapeHtml(a.title)}" title="Weitere Aktionen">${MORE_ICON}</button>
           <div class="menu more-menu-list" id="${menuId}" role="menu" hidden>
             ${menu.map((act) => alertActionButtonHtml(a, act, "menu-item")).join("")}
             ${menu.length ? '<div class="menu-sep" role="separator"></div>' : ""}
             <a class="menu-item" role="menuitem" href="#/rmm/alarme?alarm=${a.id}">In der Arbeitsliste öffnen (Notiz, Verlauf)</a>
           </div>
         </div>
       </div>`;
  }
  const box = select
    ? `<label class="check alert-select">${
        a.status === "open"
          ? `<input type="checkbox" class="alert-select-box" data-id="${a.id}">`
          : `<input type="checkbox" disabled title="Nur offene Alarme lassen sich bestätigen">`
      }<span class="sr-only">${escapeHtml(a.title)} auswählen</span></label>`
    : "";
  return `<li class="alert-row alert-${escapeHtml(a.status)}">
    ${box}
    <div class="alert-main">
      ${severityBadgeHtml(a.severity)}
      <strong>${escapeHtml(a.title)}</strong>
      ${showDevice && a.general_device_id ? `<a href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.device_name)}</a>` : showDevice ? `<span>${escapeHtml(a.device_name)}</span>` : ""}
      ${showCustomer && a.customer_name ? `<span class="muted">· ${escapeHtml(a.customer_name)}</span>` : ""}
    </div>
    <div class="meta">${escapeHtml(ALERT_STATUS_LABELS[a.status] || a.status)} · ${when}${a.detail ? " · " + escapeHtml(a.detail) : ""}${a.acknowledged_by ? " · " + escapeHtml(a.acknowledged_by) : ""}${ticket}</div>
    ${acts}
  </li>`;
}

function wireAlertActions(root, onDone) {
  root.querySelectorAll(".alert-ticket").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await api(`/api/rmm/alerts/${btn.dataset.id}/ticket`, { method: "POST", body: "{}" });
        if (r.ticket) stackDialog.notice(r.action === "grouped" ? `Der Alarm steht im Sammelticket ${r.ticket.label} (Sturmschutz).` : r.action === "created" ? `Ticket ${r.ticket.label} angelegt.` : `Der Alarm hängt schon an Ticket ${r.ticket.label}.`, { title: "Ticket" });
        await onDone();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Ticket konnte nicht angelegt werden.");
      }
    })
  );
  root.querySelectorAll(".alert-act").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api(`/api/alerts/${btn.dataset.id}/${btn.dataset.action}`, { method: "POST", body: JSON.stringify({ hours: 24 }) });
        await onDone();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      }
    })
  );
}

// Notaus sichtbar machen (AP-2, Wunsch 6a des RMM-Agenten). `agent_commands` ist das einzige
// Flag mit `defaultEnabled: true` — steht es global oder für einen Bereich auf AUS, holen die
// betroffenen Agenten keine Befehle mehr ab. Das ist ein Zustand, in dem jemand auf einen
// Neustart wartet, der nie kommt; er gehört auf jede Seite, auf der man Befehle auslöst. Wort
// und Zeichen, nicht nur Farbe (Bauregel 21).
// Seit P1-2 zwei Stufen: agent_commands („alles", PROCESS_LIST/KILL gehen durch) und
// automation_commands („nur Skripte und Automatik").
function notausBannerHtml(flagState) {
  if (!flagState || !flagState.items) return "";
  const where = (flag) => {
    const def = flagState.flags && flagState.flags[flag];
    if (!def) return "";
    const rows = flagState.items.filter((i) => i.flag === flag);
    const global = rows.find((r) => r.scope === "global");
    const globalOff = global ? !global.enabled : def.defaultEnabled !== true;
    const partial = rows.filter((r) => r.scope !== "global" && !r.enabled);
    if (!globalOff && partial.length === 0) return "";
    return globalOff
      ? "für <strong>alle Agenten</strong>"
      : `für ${partial.length} ${partial.length === 1 ? "Bereich" : "Bereiche"} (${partial
          .map((p) => escapeHtml(p.scope_name || `#${p.scope_id}`))
          .join(", ")})`;
  };
  const all = where("agent_commands");
  const scripts = where("automation_commands");
  if (!all && !scripts) return "";
  const link = can("rmm.flags.edit") ? ` <a href="#/rmm/flags">Funktionsschalter und Notaus öffnen</a>` : "";
  return `<div class="mb-4 callout callout-warn" role="status">
    ${all ? `<p><span aria-hidden="true">!</span> <strong>Befehlsauslieferung angehalten</strong> ${all}.
    Die Agenten melden weiter, holen aber keine Befehle mehr ab — außer „Prozesse anzeigen“ und
    „Prozess beenden“; alles Wartende bleibt in der Warteschlange stehen.${link}</p>` : ""}
    ${scripts ? `<p><span aria-hidden="true">!</span> <strong>Skripte und Automatik angehalten</strong> ${scripts}.
    Werkzeuge gehen weiter; Jobs, Checks und Patchverwaltung legen keine neuen Befehle an.${all ? "" : link}</p>` : ""}
  </div>`;
}

// Fehlalarm-Schutz (Tiefen-Audit A8, P0-2): hört der Server gerade nicht (Eingangslücke), läuft
// die Schonfrist nach einem Wiederanlauf oder ist ein Standort still, steht es über der Übersicht —
// sonst sähe man nur, dass keine Offline-Alarme kommen, aber nicht warum.
function intakeBannerHtml(intake) {
  if (!intake) return "";
  const time = (iso) => new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const link = `<a href="#/rmm/agenten">Wiederanlauf prüfen</a>`;
  const parts = [];
  if (intake.gap) {
    parts.push(`<div class="mb-4 callout callout-danger" role="alert">
      <p><span aria-hidden="true">✕</span> <strong>Agent-Eingang gestört</strong> seit ${escapeHtml(time(intake.gap.since))}:
      ${intake.gap.kind === "total"
        ? `von ${intake.gap.total} zuvor aktiven Agenten kommt nichts an.`
        : `${intake.gap.silent} von ${intake.gap.total} Servern bei ${intake.gap.customers} Kunden sind gleichzeitig still.`}
      Das liegt vermutlich an uns (Zertifikat, Proxy, Netz des Servers), nicht an den Kunden. Offline-Alarme sind angehalten.</p>
    </div>`);
  } else if (intake.graceUntil) {
    // Eingeklappt (Design-Prüfung 09-28): der Hinweis ist wichtig, aber kein Alarm — eine Zeile
    // reicht, die Einzelheiten liegen hinter dem Aufklapper.
    parts.push(`<details class="mb-4 callout callout-warn" role="status">
      <summary><span aria-hidden="true">!</span> <strong>Schonfrist nach Wiederanlauf</strong> bis ${escapeHtml(time(intake.graceUntil))} — keine Offline-Alarme</summary>
      <p>Die Agenten melden sich gerade zurück, bis dahin öffnen sich keine Offline-Alarme.
      ${intake.lastOutage ? `Unterbrechung ${escapeHtml(time(intake.lastOutage.from))} bis ${escapeHtml(time(intake.lastOutage.to))}.` : ""} ${link}</p>
    </details>`);
  } else if (intake.lastOutage && Date.now() - new Date(intake.lastOutage.to).getTime() < 24 * 3600000) {
    parts.push(`<div class="mb-4 callout" role="status">
      <p><span aria-hidden="true">i</span> Letzte Unterbrechung des Agent-Eingangs: ${escapeHtml(time(intake.lastOutage.from))} bis ${escapeHtml(time(intake.lastOutage.to))}.
      Offline-Zeiten zählen ab dem Ende. ${link}</p>
    </div>`);
  }
  // Nur Standorte mit Servern: ein reines Büro, das um 17 Uhr zentral herunterfährt, ist kein Befund.
  const sites = (intake.sitesOffline || []).filter((s) => s.servers > 0);
  if (!intake.gap && sites.length) {
    parts.push(`<div class="mb-4 callout callout-warn" role="status">
      <p><span aria-hidden="true">!</span> <strong>${sites.length} ${sites.length === 1 ? "Standort ist" : "Standorte sind"} still</strong>
      (mehr als 60 % der Agenten gleichzeitig ohne Lebenszeichen). Statt Einzelalarmen gibt es je Standort einen Sammelalarm „Standort offline". <a href="#/rmm/alarme">Alarme öffnen</a></p>
    </div>`);
  }
  return parts.join("");
}

// Kachel "Nicht zugeordnet": Agenten ohne Gerät erscheinen beim Kunden unter Geräte als Zeile
// „nur Agent". Ein Kunde → direkt dorthin; mehrere → das Lagebild „nach Kunden" (Spalte
// "Ohne Gerät") nennt sie.
function unlinkedTileHtml(count, customers) {
  const withUnlinked = (customers || []).filter((c) => c.unlinked > 0);
  const href = withUnlinked.length === 1 ? `#/kunden/${withUnlinked[0].id}/geraete?filter=agent` : "#/rmm?ansicht=kunden";
  const sub = withUnlinked.length > 1 ? `Agenten ohne Gerät bei ${withUnlinked.length} Kunden` : "Agenten ohne Gerät";
  return kpiTileHtml({ label: "Nicht zugeordnet", value: count, href, sub, tone: count ? "warn" : "" });
}

// Kachel „Software-Updates ausstehend" (Welle 1, rmm-swupdates-ui.js): Gerät × Paket aus der
// WinGet-Quelle. Ein Kunde → direkt zu seinem Abschnitt; mehrere → die Spalte in „Nach Kunden".
function swUpdatesTileHtml(sw) {
  const list = sw.customers || [];
  const href = list.length === 1 ? `#/kunden/${list[0].id}/rmm?abschnitt=software-updates` : "#/rmm?ansicht=kunden";
  const sub = sw.failed ? `${sw.failed} fehlgeschlagen` : list.length > 1 ? `bei ${list.length} Kunden · Spalte unten` : "Gerät × Paket (WinGet)";
  return kpiTileHtml({ label: "Software-Updates ausstehend", value: sw.open, href, sub, tone: sw.failed ? "danger" : sw.open ? "warn" : "" });
}

// Kachel „Sicherungen mit Problemen" (Backup-Überwachung, rmm-backup-ui.js): Jobs mit Fehler,
// Überfällig oder Warnung. Ein Kunde → direkt zu seiner Datensicherung; mehrere → Spalte unten.
function backupsTileHtml(bk) {
  const list = (bk.customers || []).filter((c) => c.problems);
  const href = list.length === 1 ? `#/kunden/${list[0].id}/rmm?abschnitt=datensicherung` : "#/rmm?ansicht=kunden";
  const hard = bk.failed + bk.overdue;
  const sub = bk.problems
    ? [bk.failed ? `${bk.failed} Fehler` : "", bk.overdue ? `${bk.overdue} überfällig` : "", bk.warning ? `${bk.warning} Warnung` : ""].filter(Boolean).join(" · ")
    : `${bk.jobs} ${bk.jobs === 1 ? "Job" : "Jobs"} in Ordnung`;
  return kpiTileHtml({ label: "Sicherungen mit Problemen", value: bk.problems, href, sub, tone: hard ? "danger" : bk.problems ? "warn" : "" });
}

// Kachel „Geräte ohne wirksamen Virenschutz" (Virenschutz-Überwachung, rmm-av-ui.js): kein
// Virenschutz oder Echtzeitschutz aus. Ein Kunde → direkt zu seinem Virenschutz; mehrere → Spalte.
function avTileHtml(v) {
  const list = (v.customers || []).filter((c) => c.noEffective || c.outdated || c.threatsOpen);
  const href = list.length === 1 ? `#/kunden/${list[0].id}/rmm?abschnitt=virenschutz` : "#/rmm?ansicht=kunden";
  const sub = [v.outdated ? `${v.outdated} Signaturen veraltet` : "", v.threatsOpen ? `${v.threatsOpen} Bedrohungen nicht beseitigt` : ""].filter(Boolean).join(" · ")
    || `${v.devices} ${v.devices === 1 ? "Gerät" : "Geräte"} geprüft`;
  return kpiTileHtml({ label: "Geräte ohne wirksamen Virenschutz", value: v.noEffective, href, sub, tone: v.noEffective || v.threatsOpen ? "danger" : v.outdated ? "warn" : "" });
}

// RMM › Lagebild (#/rmm, Navigations-Umbau Welle 2): Kennzahlen + Umschalter „nach Kunden" /
// „alle Geräte" (?ansicht=kunden|geraete). Die frühere Übersicht zeigte zusätzlich die aktuellen
// Alarme (jetzt nur unter RMM › Alarme) und die dringendsten Geräte (= „alle Geräte", Mit Befund).
// Glocken-Links #/rmm?bedenkzeit=<id> landen weiter hier: mountHoldsOverview hebt den Antrag hervor.
const RMM_LAGE_VIEWS = [["kunden", "Nach Kunden"], ["geraete", "Alle Geräte"]];
function rmmLageViewsHtml(ansicht) {
  return `<div class="segmented mb-3" role="group" aria-label="Ansicht" data-lage-views>${RMM_LAGE_VIEWS.map(([k, label]) =>
    `<a class="seg-btn${k === ansicht ? " is-active" : ""}" href="#/rmm${k === "kunden" ? "" : `?ansicht=${k}`}"${k === ansicht ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</div>`;
}

async function renderRmmOverview(query) {
  const q = query || new URLSearchParams();
  const ansicht = q.get("ansicht") === "geraete" ? "geraete" : "kunden";
  // „Alle Geräte" (D1, Abschluss-Fixrunde): EINE Liste — Inventar mit Sammelaktionen, Spalte und
  // Filter „Zustand" aus dem Lagebild (device-file-ui.js renderAllDevicesList; vorher zwei
  // Darstellungen). Ohne Kennzahlen darüber, nur mit dem Umschalter.
  if (ansicht === "geraete") {
    await renderAllDevicesList(q);
    const anchor = view.querySelector(":scope > .rmm-tabs") || view.querySelector(":scope > .view-header");
    if (anchor && !view.querySelector("[data-lage-views]")) anchor.insertAdjacentHTML("afterend", rmmLageViewsHtml("geraete"));
    return;
  }
  view.innerHTML = loadingHtml("Lädt RMM-Lagebild...");
  const [o, flagState, sw, bkRaw, avRaw] = await Promise.all([
    api("/api/rmm/overview"),
    api("/api/rmm/flags").catch(() => null),
    // Software-Updates (Drittanbieter, rmm-swupdates-ui.js): darf fehlen, dann ohne Kachel.
    api("/api/rmm/swupdates/summary").catch(() => null),
    // Datensicherung (rmm-backup-ui.js): ohne überwachte Jobs keine Kachel und keine Spalte.
    api("/api/rmm/backups/summary").catch(() => null),
    // Virenschutz (rmm-av-ui.js): ohne ausgewertetes Gerät keine Kachel und keine Spalte.
    api("/api/rmm/av/summary").catch(() => null),
  ]);
  const bk = bkRaw && bkRaw.jobs ? bkRaw : null;
  const avs = avRaw && avRaw.devices ? avRaw : null;
  setHeaderPath("RMM");
  const a = o.agents;
  const alertTotal = Object.values(o.alerts).reduce((n, x) => n + x, 0);
  const worst = ["critical", "error", "warning", "info"].find((s) => o.alerts[s]);
  const updatesPending = o.customers.reduce((n, c) => n + (c.updates_pending || 0), 0);
  const geraeteHref = (extra) => `#/rmm?${new URLSearchParams({ ansicht: "geraete", ...extra })}`;
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/kunden">Kunden</a></div><h1>RMM</h1>
        <p class="measure muted">Alle Kunden auf einen Blick. Was einen Kunden betrifft, liegt bei ihm (Geräte, Alarme, RMM-Einstellungen).</p></div>
    </div>
    ${notausBannerHtml(flagState)}
    ${intakeBannerHtml(o.intake)}
    <div id="rmm-holds"></div>
    <div class="kpi-grid">
      ${kpiTileHtml({ label: "Agenten", value: a.total, href: geraeteHref({ zustand: "" }), sub: `${a.online} online · ${a.service_mode} als Dienst${a.unlinked ? ` · ${a.unlinked} ohne Gerät` : ""}` })}
      ${kpiTileHtml({ label: "Offline", value: a.offline, href: geraeteHref({ zustand: "offline" }), sub: `länger als 30 min${a.offline_unlinked ? ` · ${a.offline_unlinked} ohne Gerät` : ""}`, tone: a.offline ? "warn" : "" })}
      ${kpiTileHtml({ label: "Alarme", value: alertTotal, href: "#/rmm/alarme", sub: worst ? `${SEVERITY_LABELS[worst]} als schlimmste` : "nichts offen", tone: worst === "critical" || worst === "error" ? "danger" : worst ? "warn" : "" })}
      ${kpiTileHtml({ label: "Warten auf Freigabe", value: a.pending_approval || 0, href: "#/rmm/agenten", sub: a.quarantined ? `${a.quarantined} in Quarantäne` : "neue Agenten", tone: a.pending_approval ? "warn" : "" })}
      ${kpiTileHtml({ label: "Updates ausstehend", value: updatesPending, href: can("rmm.patch.approve") ? "#/rmm/updates" : "#/rmm?ansicht=kunden", sub: "Gerät × Update" })}
      ${sw ? swUpdatesTileHtml(sw) : ""}
      ${bk ? backupsTileHtml(bk) : ""}
      ${avs ? avTileHtml(avs) : ""}
      ${kpiTileHtml({ label: "Neustart ausstehend", value: a.pending_reboot, href: geraeteHref({ neustart: "1" }), sub: "laut Heartbeat" })}
      ${unlinkedTileHtml(a.unlinked, o.customers)}
      ${kpiTileHtml({ label: "Checks aktiv", value: o.checks, href: can("rmm.checks.edit") ? "#/rmm/checks" : "#/rmm/konfiguration", sub: "global und kundeneigen" })}
      ${kpiTileHtml({ label: "Gerätegruppen", value: o.groups.length, href: can("rmm.checks.edit") ? "#/rmm/gruppen" : "#/rmm/konfiguration", sub: "dynamisch, je Regel" })}
    </div>
    <div class="mt-4">${rmmLageViewsHtml(ansicht)}</div>
    <div id="rmm-lage-body">${rmmLageCustomersHtml(o, sw, bk, avs)}</div>`;
  // Bedenkzeit (rmm-hold-ui.js): wartende riskante Aktionen, nur sichtbar, wenn es welche gibt.
  mountHoldsOverview(document.getElementById("rmm-holds"));
  // Compliance je Kunde (rmm-software-ui.js) — lädt nach, damit das Lagebild nicht darauf wartet.
  mountComplianceOverview(document.getElementById("rmm-compliance"));
}

// „Nach Kunden": je Kunde eine Zeile; die Zeile führt in Kunde › Geräte › Probleme, die Zahlen
// in den passenden Reiter des Kunden.
function rmmLageCustomersHtml(o, sw, bk = null, avs = null) {
  const swOf = new Map(((sw && sw.customers) || []).map((c) => [c.id, c]));
  const bkOf = new Map(((bk && bk.customers) || []).map((c) => [c.id, c]));
  const avOf = new Map(((avs && avs.customers) || []).map((c) => [c.id, c]));
  // Virenschutz: Geräte ohne wirksamen Schutz (✕), sonst veraltete Signaturen (!), sonst „✓ n Geräte".
  const avCell = (c) => {
    const x = avOf.get(c.id);
    if (!x) return `<span class="muted">–</span>`;
    const href = `#/kunden/${c.id}/rmm?abschnitt=virenschutz`;
    const hard = x.noEffective + x.threatsOpen;
    if (hard) return `<a href="${href}" class="status-fail"><span aria-hidden="true">✕</span> ${hard}</a><span class="sr-only"> Geräte ohne wirksamen Virenschutz oder mit offener Bedrohung</span>`;
    if (x.outdated) return `<a href="${href}" class="status-warn"><span aria-hidden="true">!</span> ${x.outdated}</a><span class="sr-only"> Geräte mit veralteten Signaturen</span>`;
    return `<a href="${href}" class="status-ok"><span aria-hidden="true">✓</span> ${x.devices}</a><span class="sr-only"> Geräte geschützt oder ohne Befund</span>`;
  };
  // Datensicherung: Jobs mit Problemen (✕ bei Fehler/Überfällig, ! bei Warnung), sonst „✓ n Jobs".
  const bkCell = (c) => {
    const x = bkOf.get(c.id);
    if (!x) return `<span class="muted">–</span>`;
    const href = `#/kunden/${c.id}/rmm?abschnitt=datensicherung`;
    if (!x.problems) return `<a href="${href}" class="status-ok"><span aria-hidden="true">✓</span> ${x.jobs}</a><span class="sr-only"> Jobs in Ordnung</span>`;
    const hard = x.failed + x.overdue;
    return `<a href="${href}" class="status-${hard ? "fail" : "warn"}"><span aria-hidden="true">${hard ? "✕" : "!"}</span> ${x.problems}</a><span class="sr-only"> von ${x.jobs} Jobs mit Problemen</span>`;
  };
  const swCell = (c) => {
    const x = swOf.get(c.id);
    if (!x) return `<span class="muted">0</span>`;
    return `<a href="#/kunden/${c.id}/rmm?abschnitt=software-updates"${x.failed ? ' class="status-fail"' : ""}>${x.failed ? '<span aria-hidden="true">✕</span> ' : ""}${x.open}</a>${x.failed ? `<span class="sr-only">, davon ${x.failed} fehlgeschlagen</span>` : ""}`;
  };
  const num = (n, href, tone) => (n ? `<a href="${href}"${tone ? ` class="status-${tone}"` : ""}>${tone ? `<span aria-hidden="true">${tone === "fail" ? "✕" : "!"}</span> ` : ""}${n}</a>` : `<span class="muted">0</span>`);
  return `
    <section class="dash-card">
      <header class="dash-card-head"><h2>Kunden</h2><span class="muted">${o.customers.length}</span></header>
      ${o.customers.length ? `<div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Kunden mit Agent</caption>
        <thead><tr><th>Kunde</th><th class="num">Agenten</th><th class="num">Offline</th><th class="num">Hinweise</th><th class="num">Warnungen</th><th class="num">Fehler/Kritisch</th><th class="num">Updates ausstehend</th>${sw ? '<th class="num">Software-Updates</th>' : ""}${bk ? '<th class="num">Datensicherung</th>' : ""}${avs ? '<th class="num">Virenschutz</th>' : ""}<th class="num">Ohne Gerät</th></tr></thead>
        <tbody>${o.customers.map((c) => `<tr data-row-menu="">
          <td data-label="Kunde"><a class="row-link" href="#/kunden/${c.id}/geraete?filter=probleme">${escapeHtml(c.name)}</a></td>
          <td data-label="Agenten" class="num">${c.agents}</td>
          <td data-label="Offline" class="num">${num(c.offline, `#/kunden/${c.id}/geraete?filter=probleme`, "warn")}</td>
          <td data-label="Hinweise" class="num">${num(c.hints, `#/kunden/${c.id}/alarme`, "")}</td>
          <td data-label="Warnungen" class="num">${num(c.warnings, `#/kunden/${c.id}/alarme`, "warn")}</td>
          <td data-label="Fehler/Kritisch" class="num">${num(c.critical, `#/kunden/${c.id}/alarme`, "fail")}</td>
          <td data-label="Updates ausstehend" class="num">${num(c.updates_pending, `#/kunden/${c.id}/rmm?abschnitt=updates`, "")}</td>
          ${sw ? `<td data-label="Software-Updates" class="num">${swCell(c)}</td>` : ""}
          ${bk ? `<td data-label="Datensicherung" class="num">${bkCell(c)}</td>` : ""}
          ${avs ? `<td data-label="Virenschutz" class="num">${avCell(c)}</td>` : ""}
          <td data-label="Ohne Gerät" class="num">${num(c.unlinked, `#/kunden/${c.id}/geraete?filter=agent`, "warn")}</td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><p>Noch kein Kunde mit Agent.</p></div>`}
    </section>
    <div class="rmm-grid">
      <div id="rmm-compliance"></div>
    </div>`;
}

// Checks (#/rmm/checks): rmm-checks-ui.js (Formular statt JSON, Tiefe-Runde R5).

// --- Gruppen ----------------------------------------------------------------------------------
// Vergleiche auf Deutsch (der Server kennt die englischen Schlüssel, device-groups.js OPERATORS).
const GROUP_OPERATOR_LABELS = {
  equals: "ist gleich", not_equals: "ist nicht", contains: "enthält", less_than: "kleiner als",
  greater_than: "größer als", is_empty: "ist leer", older_than_minutes: "älter als (Minuten)",
};
// Eine Regel als lesbarer Satz für die Tabelle: „Gerätetyp ist gleich Server und …".
function groupRulesText(rules, fields) {
  const all = (rules && rules.all) || [];
  if (!all.length) return "—";
  return all.map((r) => {
    const f = (fields && fields[r.field] && fields[r.field].label) || r.field;
    const op = GROUP_OPERATOR_LABELS[r.operator] || r.operator;
    const v = r.value === true || r.value === "true" ? "ja" : r.value === false || r.value === "false" ? "nein" : r.value === undefined ? "" : String(r.value);
    return r.operator === "is_empty" ? `${f} ${op}` : `${f} ${op} ${v}`;
  }).join(" und ");
}
function ruleRowHtml(fields, operators, rule = {}) {
  return `<div class="rule-row cluster">
    <select class="rule-field" aria-label="Feld">${Object.entries(fields).map(([k, f]) => `<option value="${k}" ${rule.field === k ? "selected" : ""}>${escapeHtml(f.label)}</option>`).join("")}</select>
    <select class="rule-op" aria-label="Vergleich">${operators.map((o) => `<option value="${o}" ${rule.operator === o ? "selected" : ""}>${escapeHtml(GROUP_OPERATOR_LABELS[o] || o.replace(/_/g, " "))}</option>`).join("")}</select>
    <input class="rule-value" aria-label="Wert" value="${escapeHtml(rule.value === undefined ? "" : String(rule.value))}" placeholder="Wert">
    <button type="button" class="btn btn-ghost btn-sm rule-del" aria-label="Regel entfernen">×</button>
  </div>`;
}
function rulesFromForm(form) {
  const all = [...form.querySelectorAll(".rule-row")].map((r) => {
    const field = r.querySelector(".rule-field").value, operator = r.querySelector(".rule-op").value;
    let value = r.querySelector(".rule-value").value.trim();
    if (value === "true") value = true; else if (value === "false") value = false; else if (value !== "" && !Number.isNaN(Number(value)) && !/^\d+\.\d+\.\d+$/.test(value)) value = Number(value);
    return operator === "is_empty" ? { field, operator } : { field, operator, value };
  });
  return { all };
}

async function renderRmmGroups(groupId) {
  view.innerHTML = loadingHtml("Lädt Gruppen...");
  const [{ items, fields, operators }, { customers }] = await Promise.all([api("/api/rmm/groups"), api("/api/customers")]);
  setHeaderPath("Gruppen");
  const editable = can("rmm.checks.edit");
  const selected = groupId ? items.find((g) => String(g.id) === String(groupId)) : null;
  const members = selected ? await api(`/api/rmm/groups/${selected.id}/devices?limit=200`) : null;
  // Nutzermeldung 2026-09-29: Gruppen und Mitglieder standen als gequetschte Namenslisten in
  // zwei schmalen Karten, das Formular ohne Feldraster. Jetzt Tabellen (.data-table, Zeile öffnet
  // die Gruppe, ⋯ = Zeilenmenü) und die zentralen Formularfelder (.field, .field-row).
  const groupRows = items.map((g) => `<tr data-row-menu="">
      <td data-card="title" class="nowrap"><a class="row-link" href="#/rmm/gruppen/${g.id}"${selected && selected.id === g.id ? ' aria-current="true"' : ""}>${escapeHtml(g.name)}</a></td>
      <td data-card="meta" class="nowrap">${escapeHtml(g.customer_name || "alle Kunden")}</td>
      <td data-card="meta" class="group-rule">${escapeHtml(groupRulesText(g.rules, fields))}</td>
      <td class="row-menu-cell">${editable && window.stackRowMenu ? `${window.stackRowMenu.buttonHtml(`Aktionen für ${g.name}`)}<span data-row-actions hidden><button type="button" class="btn btn-danger btn-sm group-del" data-id="${g.id}" data-name="${escapeHtml(g.name)}">Löschen</button></span>` : ""}</td>
    </tr>`).join("");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Dynamische Gruppen</h1>
        <p class="measure muted">Eine Gruppe ist eine gespeicherte Regel über Inventar-, Messwert- und Agentenfelder.
          Sie wird bei jeder Abfrage neu ausgewertet — ein Gerät gehört dazu, sobald es die Regel erfüllt.</p></div>
    </div>
    <div class="stack">
      <section class="dash-card">
        <header class="dash-card-head"><h2>Gruppen</h2><span class="muted">${items.length}</span></header>
        ${items.length ? `<div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Gerätegruppen</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Gilt für</th><th scope="col">Regel</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
          <tbody>${groupRows}</tbody>
        </table></div>` : `<p class="m-0 muted">Noch keine Gruppe.</p>`}
      </section>
      <section class="dash-card">
        <header class="dash-card-head"><h2>${selected ? escapeHtml(selected.name) : "Neue Gruppe"}</h2>${selected ? `<span class="muted">${members.total} ${members.total === 1 ? "Gerät" : "Geräte"}</span>` : ""}</header>
        ${editable ? `<form id="group-form" class="stack">
          <div class="field-row">
            <div class="field"><label for="g-name">Name</label><input id="g-name" name="name" required maxlength="120" value="${selected ? escapeHtml(selected.name) : ""}"></div>
            <div class="field"><label for="g-cust">Gilt für</label><select id="g-cust" name="customer_id" data-search><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}" ${selected && selected.customer_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
          </div>
          <fieldset class="field-group">
            <legend>Regeln (alle müssen zutreffen)</legend>
            <div id="rules">${((selected && selected.rules && selected.rules.all) || [{}]).map((r) => ruleRowHtml(fields, operators, r)).join("")}</div>
            <button type="button" class="btn btn-ghost btn-sm" id="rule-add">+ Regel</button>
          </fieldset>
          <div class="cluster">
            <button type="button" class="btn btn-secondary" id="group-preview">Vorschau</button>
            <button type="submit" class="btn btn-primary">${selected ? "Speichern" : "Gruppe anlegen"}</button>
            ${selected ? `<a class="btn btn-ghost" href="#/rmm/gruppen">Neue Gruppe</a>` : ""}
          </div>
          <p class="m-0 muted" id="group-preview-out" role="status"></p>
        </form>` : selected ? `<p class="m-0">${escapeHtml(groupRulesText(selected.rules, fields))}</p>` : ""}
        ${selected ? `<div class="dash-subsection"><h3>Mitglieder</h3>${members.items.length ? `<div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Geräte in der Gruppe ${escapeHtml(selected.name)}</caption>
          <thead><tr><th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Betriebssystem</th></tr></thead>
          <tbody>${members.items.map((d) => `<tr>
            <td data-card="title"><a class="row-link" href="#/kunden/${d.customer_id}/geraete/${d.id}">${escapeHtml(d.name)}</a></td>
            <td data-card="meta">${escapeHtml(d.customer_name || "")}</td>
            <td data-card="meta">${d.os ? escapeHtml(d.os) : '<span class="muted">—</span>'}</td>
          </tr>`).join("")}</tbody>
        </table></div>${members.total > members.items.length ? `<p class="text-xs muted">Die ersten ${members.items.length} von ${members.total} Geräten.</p>` : ""}` : `<p class="muted">Kein Gerät erfüllt die Regel.</p>`}</div>` : ""}
      </section>
    </div>`;
  const form = document.getElementById("group-form");
  if (form) {
    const rules = document.getElementById("rules");
    const wireDel = () => rules.querySelectorAll(".rule-del").forEach((b) => (b.onclick = () => { if (rules.children.length > 1) b.closest(".rule-row").remove(); }));
    wireDel();
    document.getElementById("rule-add").addEventListener("click", () => { rules.insertAdjacentHTML("beforeend", ruleRowHtml(fields, operators)); wireDel(); });
    document.getElementById("group-preview").addEventListener("click", async () => {
      const out = document.getElementById("group-preview-out");
      try {
        const p = await api("/api/rmm/groups/preview", { method: "POST", body: JSON.stringify({ rules: rulesFromForm(form), customer_id: form.customer_id.value || null }) });
        out.textContent = `${p.total} Geräte betroffen${p.sample.length ? ": " + p.sample.map((d) => d.name).join(", ") + (p.total > p.sample.length ? " …" : "") : ""}`;
      } catch (err) { out.textContent = err.message; }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { name: form.name.value, rules: rulesFromForm(form), customer_id: form.customer_id.value || null };
      try {
        const saved = selected
          ? await api(`/api/rmm/groups/${selected.id}`, { method: "PATCH", body: JSON.stringify(body) })
          : await api("/api/rmm/groups", { method: "POST", body: JSON.stringify(body) });
        window.location.hash = `/rmm/gruppen/${saved.id}`;
        if (selected) await renderRmmGroups(saved.id);
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  }
  view.querySelectorAll(".group-del").forEach((b) => b.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Gruppe „${b.dataset.name}" löschen?`)) return;
    try { await api(`/api/rmm/groups/${b.dataset.id}`, { method: "DELETE" }); window.location.hash = "/rmm/gruppen"; await renderRmmGroups(null); }
    catch (err) { stackDialog.error(err.message); }
  }));
}

// Kompatibilitätsmatrix (Kap. 153): drei Versionen, vom Betreiber gepflegt. Aus ihr entsteht
// der Versionsstatus in der Agentenliste und in der Heartbeat-Antwort.
async function renderAgentVersions() {
  view.innerHTML = loadingHtml("Lädt...");
  const m = await api("/api/rmm/agent-versions");
  setHeaderPath(["RMM", "#/rmm"], "Agent-Versionen");
  const field = (name, label, value, hint) => `
    <div class="form-field">
      <label for="ver-${name}">${label}</label>
      <input id="ver-${name}" name="${name}" type="text" inputmode="numeric" pattern="\\d+\\.\\d+\\.\\d+" placeholder="z. B. 2.0.0" value="${escapeHtml(value || "")}">
      <span class="text-xs muted">${hint}</span>
    </div>`;
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Agent-Versionen</h1></div>
    </div>
    <section class="dash-card mw-agentver">
      <form id="ver-form" class="form-grid">
        ${field("current_version", "Aktuelle Version", m.current_version, "Was heute gebaut wird. Agenten darunter zeigen „Update verfügbar“.")}
        ${field("recommended_version", "Empfohlene Version", m.recommended_version, "Ab hier gilt ein Agent als in Ordnung; darunter „veraltet“.")}
        ${field("minimum_version", "Mindestversion", m.minimum_version, "Darunter „nicht unterstützt“ — Pflichtfeld.")}
        <div class="mt-3 cluster">
          <button type="submit" class="btn btn-primary" ${can("rmm.versions.edit") ? "" : "disabled"}>Speichern</button>
          <span class="text-xs muted">${m.updated_by ? `Zuletzt ${window.stackFormat.dateTime(m.updated_at)} · ${escapeHtml(m.updated_by)}` : ""}</span>
        </div>
      </form>
    </section>
    <div id="agent-releases"></div>`;
  // Selbstupdate (rmm-patches-ui.js)
  mountAgentReleases(document.getElementById("agent-releases"));
  document.getElementById("ver-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api("/api/rmm/agent-versions", { method: "PUT", body: JSON.stringify(Object.fromEntries(f)) });
      await renderAgentVersions();
    } catch (err) {
      stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
    }
  });
}

// Befund 4: eine Wiederanmeldung auf eine Identität, die gerade noch produktiv ist, tauscht das
// Credential nicht mehr still aus, sondern landet hier. Das ist der Rechnertausch mit gleicher
// Hardware-Identität — er soll möglich bleiben, aber nicht unbemerkt passieren. Ganz oben und
// in Warnfarbe, weil die Alternative wäre, dass jemand sich gerade als ein fremdes Gerät ausgibt.
function reenrollmentsSectionHtml(items) {
  if (!items || items.length === 0) return "";
  const mayDecide = can("rmm.agent.link");
  return `<section class="dash-card is-danger-edge">
    <header class="dash-card-head">
      <h2>${items.length} ${items.length === 1 ? "Neuanmeldung wartet" : "Neuanmeldungen warten"} auf Freigabe</h2>
    </header>
    <p class="mt-0 mb-4 mx-0 text-sm measure muted">
      Ein Rechner hat sich mit der Identität eines Agenten angemeldet, der sich noch meldet.
      Das ist der normale Fall nach einem Neuaufsetzen oder Hardwaretausch — solange bis jemand
      freigibt, behält aber der bisherige Agent seinen Zugang. Gib nur frei, wenn du
      weißt, dass dieser Rechner neu aufgesetzt oder ersetzt wurde.
    </p>
    <ul class="rel-list">
      ${items
        .map((r) => {
          const seen = r.last_seen_at
            ? `bisheriger Agent zuletzt ${relativeTimeDe(Date.now() - new Date(r.last_seen_at).getTime())}`
            : "bisheriger Agent hat sich nie gemeldet";
          const facts = [r.device_name || "ohne Gerät", r.location_name, r.ip_address, r.agent_version]
            .map((x) => String(x || "").trim())
            .filter(Boolean);
          return `<li class="gap-3 flex-wrap rel-item">
            <strong>${escapeHtml(r.hostname)}</strong>
            <span class="text-xs muted">
              ${escapeHtml(facts.join(" · "))} · ${escapeHtml(seen)} · Anfrage von ${escapeHtml(r.source_ip || "unbekannt")}
              am ${window.stackFormat.dateTime(r.requested_at)}
            </span>
            ${
              mayDecide
                ? `<span class="cluster ml-auto">
                     <button type="button" class="btn btn-primary btn-sm reenroll-approve-btn"
                             data-id="${r.id}" data-name="${escapeHtml(r.hostname)}">Freigeben</button>
                     <button type="button" class="btn btn-ghost btn-sm reenroll-reject-btn"
                             data-id="${r.id}" data-name="${escapeHtml(r.hostname)}">Ablehnen</button>
                   </span>`
                : `<span class="ml-auto text-xs muted">Zum Entscheiden fehlt das Recht.</span>`
            }
          </li>`;
        })
        .join("")}
    </ul>
  </section>`;
}

function unlinkedAgentRowHtml(agent, devices) {
  // Vorschlagsreihenfolge: das Geraet mit dem aehnlichsten Namen ganz oben, weil das in der
  // Praxis fast immer das richtige ist.
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const host = norm(agent.hostname);
  const sorted = [...devices].sort((a, b) => {
    const sa = norm(a.name) === host ? 0 : norm(a.name).includes(host) || host.includes(norm(a.name)) ? 1 : 2;
    const sb = norm(b.name) === host ? 0 : norm(b.name).includes(host) || host.includes(norm(b.name)) ? 1 : 2;
    return sa - sb || a.name.localeCompare(b.name, "de");
  });

  // Was der Agent von sich aus mitgeteilt hat. Steht hier, damit man entscheiden kann, ohne
  // erst woanders nachzusehen — und damit sichtbar ist, was in einem neu angelegten Geraet
  // stehen wird.
  const facts = [agent.device_type, agent.os, agent.ip_address, agent.mac_address]
    .map((x) => String(x || "").trim())
    .filter(Boolean);

  return `<li class="unlinked-agent">
    <div class="unlinked-head">
      <strong>${escapeHtml(agent.hostname)}</strong>
      ${facts.length ? `<span class="muted">${escapeHtml(facts.join(" · "))}</span>` : ""}
      ${agent.conflict_device_name ? `<span class="muted">Passt zu „${escapeHtml(agent.conflict_device_name)}“ — dort hängt schon ein aktiver Agent. Zuordnen bietet „Ersetzen“ an.</span>` : ""}
    </div>
    <div class="unlinked-actions">
      ${!can("rmm.agent.link") ? `<span class="text-xs muted">Zum Zuordnen fehlt das Recht.</span>` : `
      <select class="agent-link-select" data-agent-id="${agent.id}" aria-label="Gerät für ${escapeHtml(agent.hostname)}">
        <option value="">Vorhandenem Gerät zuordnen …</option>
        ${sorted
          .map(
            (d) =>
              `<option value="${d.id}"${d.id === agent.link_conflict_device_id ? " selected" : ""}>${escapeHtml(d.name)}${
                d.location_name ? ` — ${escapeHtml(d.location_name)}` : ""
              }</option>`
          )
          .join("")}
      </select>
      <button type="button" class="btn btn-ghost btn-sm agent-link-btn" data-agent-id="${agent.id}">Zuordnen</button>
      <span class="unlinked-or">oder</span>
      <button type="button" class="btn btn-primary btn-sm agent-create-btn"
              data-agent-id="${agent.id}" data-name="${escapeHtml(agent.hostname)}">Als neues Gerät anlegen</button>`}
    </div>
  </li>`;
}


// --- Zustand eines Agenten (Kap. 120/153) ------------------------------------------------------
//
// Im Dienst-Modus zählt der Heartbeat (alle 60 s), sonst der letzte Kontakt der geplanten
// Aufgabe (alle 5 min). Text UND Farbe — nie nur der Punkt.
function agentContact(agent) {
  if (agent.status === "revoked") return { dot: "is-never", label: "gesperrt" };
  // Seit der sauberen Deinstallation (AP-5, RMM-Agent 2026-09-22) meldet sich ein Agent beim
  // Abbau selbst ab und landet auf 'disabled'. Das ist der Normalfall dieses Status und heißt
  // „abgemeldet", nicht „deaktiviert" — ein von Hand deaktivierter Agent ist die Ausnahme.
  if (agent.status === "disabled") return { dot: "is-never", label: "abgemeldet (deinstalliert)" };
  const stamp = agent.service_mode && agent.last_heartbeat_at ? agent.last_heartbeat_at : agent.last_seen_at;
  if (!stamp) return { dot: "is-never", label: "noch nie gemeldet" };
  const ageMin = (Date.now() - new Date(stamp).getTime()) / 60000;
  const onlineLimit = agent.service_mode ? 3 : DEVICE_ONLINE_MINUTES;
  // P0-5: ein neuer Agent, der auf Freigabe wartet, steht mit genau diesem Wort in der Liste.
  const held = agent.approval_pending_at ? " (wartet auf Freigabe)" : agent.status === "quarantined" ? " (Quarantäne)" : "";
  if (ageMin <= onlineLimit) return { dot: "is-ok", label: `Online${held}` };
  if (ageMin <= 24 * 60) return { dot: "is-stale", label: `Zuletzt ${relativeTimeDe(ageMin * 60000)}${held}` };
  return { dot: "is-never", label: `Offline seit ${relativeTimeDe(ageMin * 60000).replace(/^vor /, "")}` };
}

const VERSION_STATUS_LABELS = {
  update_available: { text: "Update verfügbar", cls: "" },
  outdated: { text: "veraltet", cls: "-warn" },
  unsupported: { text: "nicht unterstützt", cls: "-danger" },
};
// Seit Agent 2.7: was der Agent dieser Version kann (Server: command-state.js agentFeatures). Nur
// ein kurzer Satz unter der Version; die volle Liste steht im Tooltip.
function agentFeaturesHtml(agent) {
  const f = agent.features;
  if (!f || !f.version) return "";
  if (f.cancel || f.uninstall) {
    return `<br><span class="text-xs muted" title="${escapeHtml(f.list.join(" · "))}">${f.knownTypes} Befehlsarten · kann abbrechen und sich deinstallieren</span>`;
  }
  return `<br><span class="text-xs muted" title="Laufende Befehle abbrechen, Deinstallation per Befehl, Postausgang mit Retry-After: ab Agent 2.7">${f.knownTypes} Befehlsarten · ohne Abbruch/Deinstallation (ab 2.7)</span>`;
}
function versionBadgeHtml(agent) {
  const v = VERSION_STATUS_LABELS[agent.version_status];
  return `${escapeHtml(agent.agent_version || "—")}${v ? ` <span class="ver-badge ${v.cls}">${v.text}</span>` : ""}${agentFeaturesHtml(agent)}`;
}

// Die Knöpfe je Agent — nur, was der Server auch erlauben würde (can() ist Kosmetik, entscheiden
// tut die Route). Befehle, die den Dienst brauchen, gibt es erst ab Agent 2.0 im Dienst-Modus.
function agentActionsHtml(agent) {
  if (agent.status === "revoked") return "";
  const b = [];
  const cmd = (type, label, extra = "") =>
    `<button type="button" class="btn btn-ghost btn-sm agent-cmd-btn" data-agent-id="${agent.id}" data-type="${type}"
             data-name="${escapeHtml(agent.hostname)}" ${extra}>${label}</button>`;
  if (agent.status === "active") {
    if (can("rmm.command.inventory")) { b.push(cmd("RUN_INVENTORY", "Inventar jetzt")); b.push(cmd("RUN_METRICS", "Messwerte jetzt")); }
    if (agent.service_mode && can("rmm.command.service")) b.push(cmd("RESTART_SERVICE", "Dienst neu starten…"));
    // Neustart (sofort oder mit Rückfrage) nur im Werkzeug „Benutzer › Neustart“ (Inventar 2 N4).
  }
  // Wartende Agenten gibt die Hinweisleiste über Kunde › Geräte frei (approveAgents) — hier kein
  // zweiter Freigeben-Knopf.
  if (can("rmm.agent.quarantine") && !agent.approval_pending_at) {
    b.push(`<button type="button" class="btn btn-ghost btn-sm agent-quarantine-btn" data-agent-id="${agent.id}"
              data-on="${agent.status === "quarantined" ? "0" : "1"}" data-name="${escapeHtml(agent.hostname)}">
              ${agent.status === "quarantined" ? "Quarantäne aufheben" : "Quarantäne"}</button>`);
  }
  if (can("rmm.agent.revoke")) {
    b.push(`<button type="button" class="btn btn-ghost btn-sm agent-revoke-btn" data-agent-id="${agent.id}"
              data-name="${escapeHtml(agent.hostname)}">Sperren</button>`);
  }
  // Agent 2.7: Deinstallation per Befehl (eigenes Recht, Bestätigung mit dem Rechnernamen).
  if (agent.status === "active" && agent.service_mode && agent.features?.uninstall && can("rmm.agent.uninstall")) {
    b.push(`<button type="button" class="btn btn-danger btn-sm agent-uninstall-btn" data-agent-id="${agent.id}"
              data-name="${escapeHtml(agent.hostname)}">Deinstallieren…</button>`);
  }
  // Nur Lesen (kein einziger Aktionsknopf oben): dieselbe Ansicht, ehrlich beschriftet; Abbrechen-Knöpfe
  // in der Liste erscheinen ohnehin nur mit dem Befehlsrecht (commandHistoryHtml).
  const historyLabel = b.length === 0 ? "Befehle ansehen" : "Befehle";
  b.push(`<button type="button" class="btn btn-ghost btn-sm agent-history-btn" data-agent-id="${agent.id}"
            aria-expanded="false">${historyLabel}${agent.open_commands ? ` (${agent.open_commands} offen)` : ""}</button>`);
  return `<div class="agent-actions">${b.join("")}</div>`;
}

const COMMAND_STATUS_LABELS = {
  held: "gehalten (Bedenkzeit)", queued: "wartet", delivered: "zugestellt", running: "läuft", success: "erledigt", failed: "fehlgeschlagen",
  warning: "Warnung", expired: "abgelaufen", cancelled: "abgebrochen",
};
// features (Agent 2.7): zugestellte und laufende Befehle lassen sich dann ebenfalls abbrechen.
function commandHistoryHtml(items, types, features) {
  if (items.length === 0) return `<p class="m-0 text-sm muted">Noch keine Befehle.</p>`;
  return `<ul class="cmd-list">${items
    .map((c) => {
      const label = (types && types[c.type] && types[c.type].label) || c.type;
      const params = c.params && Object.keys(c.params).length ? ` ${escapeHtml(JSON.stringify(c.params))}` : "";
      const perm = (types && types[c.type] && types[c.type].permission) || "rmm.command.inventory";
      const inFlight = (c.status === "delivered" || c.status === "running") && features && features.cancel
        && c.type !== "CANCEL_COMMAND" && c.type !== "UNINSTALL_AGENT";
      // Bedenkzeit (rmm-hold-ui.js): gehalten = Zeichen + Wort + Restzeit, abbrechbar wie „wartet".
      const open = c.status === "queued" || c.status === "held" || inFlight;
      return `<li class="cmd-row cmd-${escapeHtml(c.status)}">
        <span class="cmd-type">${escapeHtml(label)}${params}</span>
        <span class="cmd-status">${c.status === "held" ? holdBadgeHtml(c.hold_until) : COMMAND_STATUS_LABELS[c.status] || escapeHtml(c.status)}${
          Number.isInteger(c.exit_code) && c.status !== "success" ? ` (Exit ${c.exit_code})` : ""}</span>
        <span class="muted cmd-meta">${window.stackFormat.dateTimeSeconds(c.created_at)} · ${escapeHtml(c.created_by || "")}</span>
        ${c.output ? `<span class="cmd-output mono">${escapeHtml(c.output.slice(0, 300))}</span>` : ""}
        ${open && can(perm) ? `<button type="button" class="btn btn-ghost btn-sm cmd-cancel-btn" data-id="${c.id}" data-running="${inFlight ? "1" : "0"}">Abbrechen</button>` : ""}
      </li>`;
    })
    .join("")}</ul>`;
}

function agentPanelHtml(customerId, agent) {
  const st = agentContact(agent);
  const revoked = agent.status === "revoked";
  return `<div class="agent-panel${revoked ? " agent-revoked" : ""}" data-agent-row="${agent.id}">
    <dl class="facts-grid agent-facts">
      <div><dt>Rechner</dt><dd>${escapeHtml(agent.hostname)}${agent.service_mode ? ` <span class="muted" title="Läuft als Dienst (Agent 2.0)">· Dienst</span>` : ""}</dd></div>
      <div><dt>Standort</dt><dd>${escapeHtml(agent.location_name || "—")}</dd></div>
      <div><dt>Version</dt><dd>${versionBadgeHtml(agent)}</dd></div>
      <div><dt>Zustand</dt><dd><span class="dev-status"><span class="dot ${st.dot}" aria-hidden="true"></span>${escapeHtml(st.label)}</span>${
        agent.heartbeat_state === "pending_reboot" ? ` <span class="muted">· Neustart ausstehend</span>` : ""}</dd></div>
    </dl>
    ${agentActionsHtml(agent)}
    <div class="agent-history-row hidden" data-history-for="${agent.id}"><div></div></div>
  </div>`;
}

function uploadRowHtml(customerId, upload) {
  const parts = [
    upload.n_computers ? `${upload.n_computers} Computer` : "",
    upload.n_users ? `${upload.n_users} Benutzer` : "",
    upload.n_vms ? `${upload.n_vms} VMs` : "",
    upload.n_printers ? `${upload.n_printers} Drucker` : "",
  ].filter(Boolean);

  return `<li class="gap-3 flex-wrap rel-item">
    <strong>${escapeHtml(upload.source_host)}</strong>
    <span class="text-xs muted">
      ${window.stackFormat.dateTime(upload.received_at)}${parts.length ? " · " + escapeHtml(parts.join(" · ")) : ""}
    </span>
    ${meState.canWrite ? `<span class="cluster ml-auto">
      <button type="button" class="btn btn-primary btn-sm upload-review-btn" data-id="${upload.id}">Prüfen</button>
      <button type="button" class="btn btn-ghost btn-sm upload-discard-btn" data-id="${upload.id}"
              data-name="${escapeHtml(upload.source_host)}">Verwerfen</button>
    </span>` : ""}
  </li>`;
}

// Agent-Aktionen (Abschluss-Fixrunde): Befehle, Quarantäne, Sperren, Deinstallieren, Befehlsverlauf
// am Gerät (Geräteseite bzw. „nur Agent"-Detail, Block „Agent"); Neuanmeldungen und eingegangenes
// Inventar in der Hinweisleiste über Kunde › Geräte. `root` = der Block, der gerade gezeichnet wurde
// (nie doppelt verdrahten).
function wireAgentsView(customerId, reload, root = view) {
  const decideReenroll = (btn, decision, question) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(question(btn.dataset.name))) return;
      btn.disabled = true;
      try {
        await api(`/api/agent-reenrollments/${btn.dataset.id}/decide`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Entscheidung fehlgeschlagen");
      }
    });
  };
  root.querySelectorAll(".reenroll-approve-btn").forEach((btn) =>
    decideReenroll(btn, "approve", (n) =>
      `Neuanmeldung von „${n}“ freigeben?\n\nDer bisherige Zugang dieses Agenten wird damit ungültig; der neu angemeldete Rechner übernimmt ihn.`)
  );
  root.querySelectorAll(".reenroll-reject-btn").forEach((btn) =>
    decideReenroll(btn, "reject", (n) =>
      `Neuanmeldung von „${n}“ ablehnen?\n\nDer bisherige Agent behält seinen Zugang. Der anfragende Rechner bekommt keinen.`)
  );

  root.querySelectorAll(".agent-revoke-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Agent „${btn.dataset.name}" sperren?\n\nDas Credential wird sofort ungültig (beim Kunden mit Bedenkzeit erst nach deren Ablauf). Das Gerät meldet sich dann nicht mehr, bis es neu registriert wird.`)) return;
      try {
        rmmHoldNotice(await api(`/api/agents/${btn.dataset.agentId}/revoke`, { method: "POST" }));
      } catch (err) {
        stackDialog.error(err.message || "Sperren fehlgeschlagen.");
      }
      await reload();
    });
  });

  // Befehle (Kap. 19): jeder Klick ist ein Eintrag in der Warteschlange, der Agent holt ihn beim
  // nächsten Poll. Dienst neu starten fragt den Dienstnamen ab, alles andere geht sofort.
  root.querySelectorAll(".agent-cmd-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const type = btn.dataset.type;
      const params = {};
      if (type === "RESTART_SERVICE") {
        const name = await stackDialog.prompt(`Welcher Dienst auf „${btn.dataset.name}" soll neu gestartet werden? (Dienstname, z. B. Spooler)`, { title: "Dienst neu starten", confirmLabel: "Neu starten" });
        if (!name) return;
        params.service = name.trim();
      }
      btn.disabled = true;
      try {
        rmmHoldNotice(await api(`/api/agents/${btn.dataset.agentId}/commands`, { method: "POST", body: JSON.stringify({ type, params }) }));
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Befehl konnte nicht eingereiht werden.");
      }
    });
  });

  // Agent 2.7: Deinstallation per Befehl. Bestätigung mit dem Rechnernamen — der Agent prüft ihn
  // noch einmal gegen seinen eigenen und entfernt sonst nichts.
  root.querySelectorAll(".agent-uninstall-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const name = btn.dataset.name;
      const typed = await stackDialog.prompt(
        `Den Agenten auf „${name}“ vollständig entfernen?\n\nDienst, geplante Aufgaben, Registry-Einträge, Credential und Programmdateien werden gelöscht; danach meldet sich der Agent ab. Das Gerät bleibt in der Dokumentation. Zurück geht es nur mit einer neuen Installation.\n\nZur Bestätigung den Rechnernamen eingeben:`,
        { title: "Agent deinstallieren", confirmLabel: "Deinstallieren", value: "" });
      if (!typed) return;
      btn.disabled = true;
      try {
        const r = await api(`/api/agents/${btn.dataset.agentId}/uninstall`, { method: "POST", body: JSON.stringify({ confirm: typed.trim() }) });
        if (!rmmHoldNotice(r)) stackDialog.notice(`Deinstallation angefordert. „${name}“ entfernt den Agenten, sobald er den Befehl abholt, und meldet sich danach ab.`);
        await reload();
      } catch (err) {
        btn.disabled = false;
        stackDialog.error(err.message || "Deinstallation konnte nicht angefordert werden.");
      }
    });
  });

  root.querySelectorAll(".agent-quarantine-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const on = btn.dataset.on === "1";
      if (on && !await stackDialog.confirm(`„${btn.dataset.name}" in Quarantäne?\n\nDas Gerät meldet weiter Zustand und Inventar, führt aber keine Befehle mehr aus.`)) return;
      try {
        await api(`/api/agents/${btn.dataset.agentId}/quarantine`, { method: "POST", body: JSON.stringify({ quarantined: on }) });
        await reload();
      } catch (err) {
        stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      }
    });
  });

  root.querySelectorAll(".agent-history-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.agentId;
      const row = root.querySelector(`.agent-history-row[data-history-for="${id}"]`);
      if (!row) return;
      const open = btn.getAttribute("aria-expanded") === "true";
      if (open) { row.classList.add("hidden"); btn.setAttribute("aria-expanded", "false"); return; }
      row.classList.remove("hidden");
      btn.setAttribute("aria-expanded", "true");
      row.firstElementChild.innerHTML = loadingHtml("Lädt Befehle...");
      const { items, types, features } = await api(`/api/agents/${id}/commands?limit=10`);
      row.firstElementChild.innerHTML = commandHistoryHtml(items, types, features);
      row.querySelectorAll(".cmd-cancel-btn").forEach((c) =>
        c.addEventListener("click", async () => {
          // Laufend (Agent 2.7): der Agent beendet den Prozessbaum — das ist nicht umkehrbar.
          if (c.dataset.running === "1" && !await stackDialog.confirm(
            "Den laufenden Befehl abbrechen?\n\nDer Agent beendet alle Prozesse, die der Befehl gestartet hat. Was bis dahin geändert wurde, bleibt geändert.",
            { title: "Befehl abbrechen", confirmLabel: "Abbrechen" })) return;
          c.disabled = true;
          try {
            const r = await api(`/api/commands/${c.dataset.id}/cancel`, { method: "POST" });
            if (r && r.cancelRequested) stackDialog.notice("Abbruch an den Agenten geschickt. Der Befehl steht gleich auf „abgebrochen“.");
            await reload();
          } catch (err) {
            c.disabled = false;
            stackDialog.error(err.message || "Abbrechen fehlgeschlagen.");
          }
        })
      );
    });
  });

  root.querySelectorAll(".upload-discard-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Eingegangenes Inventar von „${btn.dataset.name}" verwerfen?`)) return;
      try {
        await api(`/api/inventory-uploads/${btn.dataset.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: "discarded" }),
        });
      } catch (err) {
        await stackDialog.error(err.message || "Das Inventar konnte nicht verworfen werden.");
        return;
      }
      await reload();
    });
  });

  root.querySelectorAll(".upload-review-btn").forEach((btn) => {
    btn.addEventListener("click", () => openUploadReview(customerId, btn.dataset.id, reload));
  });
}

// Das eingegangene Inventar durch dieselbe Prüfstrecke schicken, die auch eine hochgeladene Datei
// nimmt — der Server wertet es mit derselben Funktion aus (buildWindowsImportPreview).
async function openUploadReview(customerId, uploadId, onDone) {
  let preview;
  try {
    preview = await api(`/api/customers/${customerId}/inventory-uploads/${uploadId}/preview`, { method: "POST" });
  } catch (err) {
    stackDialog.error(err.message || "Das eingegangene Inventar ist nicht lesbar.");
    return;
  }

  const lines = [
    `Server: ${preview.server.name}${preview.serverExisting ? " (bereits dokumentiert)" : " (neu)"}`,
    `Benutzer: ${preview.users.length}`,
    `Computer: ${preview.computers.length}`,
    preview.network.domaene ? `Domäne: ${preview.network.domaene}` : "",
  ].filter(Boolean);

  // Bewusst als Zusammenfassung mit Weiterleitung in den vorhandenen Import und nicht als zweiter,
  // eigener Übernahmedialog: der Import kann das alles schon, inklusive Konfliktauswahl. Ein
  // paralleler Weg dafür würde beim ersten Unterschied auseinanderlaufen.
  const ok = await stackDialog.confirm(
    `${lines.join("\n")}\n\n` +
      `Zum Übernehmen den Import öffnen. Danach kann dieser Eingang als geprüft abgehakt werden.\n\n` +
      `Jetzt als geprüft markieren?`,
    { title: "Eingegangenes Inventar", confirmLabel: "Als geprüft markieren" }
  );
  if (!ok) return;

  await api(`/api/inventory-uploads/${uploadId}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "reviewed" }),
  });
  await onDone();
}

// Hinweisleiste über jedem Installationsdownload. Wortlaut aus dem Sicherheitsbericht
// 2026-09-22, Abschnitt 6 („Für die Oberfläche"). Die MSI mit Token bleibt erreichbar — sie zu
// entfernen ist eine Eigentümerentscheidung, nicht die dieses Umbaus; sie steht nur nicht mehr
// als erster Weg da (Paket-Weg ist der Standardknopf).
function agentDownloadWarnungHtml() {
  return `<div class="agent-warnleiste" role="note">
    <p><strong>Diese Installationsdatei ist nicht digital signiert.</strong> Windows zeigt beim Start
    eine SmartScreen-Warnung; der Kunde kann die Herkunft der Datei nicht prüfen.</p>
    <p>Der Dateiname enthält den Zugangsschlüssel dieses Standorts (30 Tage gültig) — die Datei nach
    dem Rollout löschen bzw. von der Freigabe entfernen.</p>
    <p class="muted">Reifegrad: Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite.</p>
  </div>`;
}

function enrollTokenListHtml(tokens) {
  if (tokens.length === 0) {
    return `<p class="m-0 text-sm muted">
      Noch kein Token ausgestellt. Ohne einen kann sich kein Gerät registrieren.
    </p>`;
  }
  const now = Date.now();
  return `<ul class="token-list">${tokens
    .map((t) => {
      const expired = t.expires_at && new Date(t.expires_at).getTime() < now;
      const dead = t.revoked_at || !t.enabled || expired;
      const uses = t.max_uses ? `${t.use_count} / ${t.max_uses}` : `${t.use_count}`;
      const note = t.revoked_at ? "widerrufen" : expired ? "abgelaufen" : t.expires_at
        ? `bis ${new Date(t.expires_at).toLocaleDateString("de-DE")}`
        : "ohne Ablauf";
      // Befund 3: "unbegrenzt" stand bisher unauffällig zwischen den übrigen Angaben. Ein Token
      // ohne Ablauf ist aber genau das, was man sehen soll — neu angelegte bekommen seither
      // automatisch 30 Tage, die alten nicht. Deshalb als Warnabzeichen und nicht als Fließtext.
      const noExpiry = !t.revoked_at && !expired && !t.expires_at;
      // Der Standort steht nur da, wenn er etwas hinzufuegt. Ein Token wird meist nach seinem
      // Standort benannt — dann stand "Laichingen Laichingen" nebeneinander und las sich wie ein
      // Fehler statt wie zwei Angaben.
      const place = t.location_name && t.location_name !== t.name ? t.location_name : null;
      return `<li class="token-row${dead ? " is-dead" : ""}">
        <span class="token-name">${escapeHtml(t.name)}</span>
        ${place ? `<span class="badge">${escapeHtml(place)}</span>` : ""}
        ${noExpiry ? `<span class="ver-badge -warn" title="Dieser Zugang läuft nie ab">ohne Ablauf</span>` : ""}
        ${
          dead
            ? ""
            : `<span class="token-actions">
                 ${
                   t.package_available === false
                     ? `<button type="button" class="btn btn-primary btn-sm" disabled title="${escapeHtml(t.package_reason || "Kein Paket verfügbar.")}">Paket</button>
                 <button type="button" class="btn btn-ghost btn-sm" disabled title="${escapeHtml(t.package_reason || "Kein Skript verfügbar.")}">nur Skript</button>
                 <span class="token-meta" role="note">Kein Paket: ${escapeHtml(t.package_reason || "Token neu ausstellen.")}</span>`
                     : `<a class="btn btn-primary btn-sm" href="/api/enrollment-profiles/${t.id}/package" download>Paket</a>
                 <a class="btn btn-ghost btn-sm" href="/api/enrollment-profiles/${t.id}/script" download>nur Skript</a>`
                 }
                 <button type="button" class="btn btn-ghost btn-sm token-revoke-btn"
                         data-id="${t.id}" data-name="${escapeHtml(t.name)}">Widerrufen</button>
                 ${
                   t.agent_count > 0
                     ? `<button type="button" class="btn btn-ghost btn-sm token-revoke-agents-btn"
                             data-id="${t.id}" data-name="${escapeHtml(t.name)}">Agenten sperren</button>`
                     : ""
                 }
                 ${t.purpose === "recovery" ? "" : `<button type="button" class="btn btn-ghost btn-sm token-approve-mode-btn"
                         data-id="${t.id}" data-auto="${t.auto_approve ? "1" : "0"}" data-name="${escapeHtml(t.name)}">${t.auto_approve ? "Freigabe verlangen" : "Sofort aktivieren"}</button>`}
               </span>`
        }
        ${t.purpose === "recovery" ? "" : `<button type="button" class="btn btn-ghost btn-sm token-leaked-btn" data-id="${t.id}" data-name="${escapeHtml(t.name)}">Token geleakt …</button>`}
        ${!dead && t.auto_approve && t.purpose !== "recovery" ? `<span class="ver-badge -warn" title="Jedes Gerät mit diesem Token ist sofort aktiv">! Neue Agents sofort aktiv — Freigabe empfohlen</span>` : ""}
        <span class="token-meta">${escapeHtml(note)} · ${uses} verwendet · ${t.agent_count} Agent(en)
          · neue Agenten: ${t.auto_approve ? "sofort aktiv" : "<strong>warten auf Freigabe</strong>"}
          · ${t.enrolled_24h || 0} in 24 h${t.pending ? ` · <strong>${t.pending} wartend</strong>` : ""}${t.rejected_429 ? ` · ${t.rejected_429}× abgewiesen (Ratengrenze)` : ""}</span>
      </li>`;
    })
    .join("")}</ul>`;
}
