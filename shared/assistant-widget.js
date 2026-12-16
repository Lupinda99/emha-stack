// Shared cross-app "ops assistant" widget — a floating button + chat panel that any emha.app
// surface can add with a single <script> tag. It talks to THIS ORIGIN's own
// `/api/assistant/interpret` endpoint (relative path, no cross-origin calls, no CORS needed).
// On a surface that doesn't implement that endpoint, the button is not rendered at all (see
// backendAvailable below) — a customer must never see a button that can't do anything. This means
// the script can be added to every app from day one; the button appears once that app's backend
// grows a POST /api/assistant/interpret route AND its HTML declares
// `<meta name="stack-assistant" content="on">` (only then does this script ask at all — see
// announcesAssistant/backendAvailable, UX-Tiefe-Runde 2026-09-26).
//
// Design: the assistant NEVER executes anything itself. It only ever returns a structured
// {understood, description, params, api:{method,path}} proposal that the human must click
// "Ausführen" on — at which point THIS SCRIPT (running as the logged-in user, same session
// cookies) calls the real REST endpoint, identically to a manual UI action. The server decides
// the real api.method/path from a fixed action->endpoint table server-side; it never trusts a
// path coming out of the model. The confirmation card shows that method, path and the params next
// to the description, and this script checks the call against its own allowlist before it offers a
// confirm button at all — see the block around DEFAULT_ALLOWED_ACTIONS below.
//
// Übergabe an andere Apps (Paket P5): schlägt der Assistent eine Aktion einer ANDEREN App vor
// („Wissenseintrag anlegen", „Etikett drucken"), kommt statt eines API-Aufrufs eine Übergabe
// `{ understood, kind: "handoff", app, title, description, params, url }` zurück. Die Karte sagt in
// Worten, welche App sich öffnet; „Weiter in …“ öffnet die Ziel-App im SELBEN Tab (der Kundenkontext
// der Shell bleibt), dort bestätigt der Mensch mit seiner eigenen Sitzung — hier wird nichts
// ausgeführt und gespeichert. Die URL baut der Server aus einem Katalog (nie aus Modelltext) und
// wird hier trotzdem noch einmal geprüft (isSafeHandoffUrl: https, eine Stack-App derselben
// Basisdomain, keine Anmeldedaten/Ports). Den Katalog aller Apps (nach Rechten des Nutzers
// gefiltert) holt seit Welle A der Server der App selbst beim Kundenstamm — das Widget schickt
// keinen Katalog mehr mit (ein Feld `assistantCatalog` würde ignoriert).
//
// Deliberately not added to know.emha.app — it already has its own distinct KI-Assistent FAB
// (💬, bottom-right) for KB question-answering; a second competing floating button in the same
// corner would clash. Add this script to every OTHER new app from the start.
//
// A host page MAY define `window.opsAssistantContext` (a plain object, or a function returning
// one) describing what the user is currently looking at, e.g. `{customerId: 3}` — kept generic
// (not doku-specific) since any app's backend can choose to use or ignore it. Sent as `pageContext`
// on every request so a backend that wants to scope down what it hands the model (rather than
// always sending its full dataset) can, without every host page needing widget changes.
(function () {
  const STYLE = `
    .ops-assistant-fab {
      position: fixed; bottom: 1.5rem; right: 1.5rem; z-index: 90;
      width: 52px; height: 52px; border-radius: 50%;
      background: var(--accent-solid); color: white; border: none;
      display: flex; align-items: center; justify-content: center;
      box-shadow: var(--shadow-elevated); cursor: pointer;
    }
    .ops-assistant-fab:hover { background: var(--accent-solid-hover); }
    .ops-assistant-panel {
      position: fixed; bottom: 1.5rem; right: 1.5rem; z-index: 90;
      width: min(400px, calc(100vw - 2rem)); height: min(540px, calc(100vh - 4rem));
      background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-lg);
      box-shadow: var(--shadow-elevated); display: flex; flex-direction: column; overflow: hidden;
      animation: ops-panel-in 0.16s cubic-bezier(0.2, 0.7, 0.3, 1);
    }
    .ops-assistant-panel.hidden { display: none; }
    /* Handy: fast bildschirmfüllend, mit Abstand zur Home-Leiste (safe-area) und dvh statt vh —
       sonst liegt „Senden" hinter der Browserleiste. Knopf etwas kleiner und näher am Rand. */
    @media (max-width: 640px) {
      .ops-assistant-fab { width: 48px; height: 48px; right: 0.75rem; bottom: calc(0.75rem + env(safe-area-inset-bottom)); }
      .ops-assistant-panel {
        left: 0.5rem; right: 0.5rem; bottom: calc(0.5rem + env(safe-area-inset-bottom));
        width: auto; height: calc(100dvh - 1rem - env(safe-area-inset-bottom));
      }
    }
    @keyframes ops-panel-in {
      from { opacity: 0; transform: translateY(10px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .ops-assistant-panel { animation: none; }
    }
    .ops-assistant-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 0.9rem 1rem; border-bottom: 1px solid var(--border);
    }
    .ops-assistant-header strong { font-size: 0.95rem; }
    .ops-assistant-close {
      background: none; border: none; color: var(--muted); font-size: 1.3rem; cursor: pointer;
      width: 44px; height: 44px; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
    }
    .ops-assistant-messages { flex: 1; overflow-y: auto; padding: 1rem; display: flex; flex-direction: column; gap: 0.7rem; }
    .ops-assistant-msg { padding: 0.6rem 0.8rem; border-radius: var(--radius-sm); font-size: 0.88rem; line-height: 1.4; max-width: 90%; white-space: pre-wrap; }
    .ops-assistant-msg-user { background: var(--accent-solid); color: white; align-self: flex-end; }
    .ops-assistant-msg-bot { background: var(--bg); border: 1px solid var(--border); align-self: flex-start; }
    .ops-assistant-msg a { overflow-wrap: anywhere; }
    .ops-assistant-intro { color: var(--muted); font-size: 0.85rem; line-height: 1.45; }
    .ops-assistant-examples { display: flex; flex-wrap: wrap; gap: 0.4rem; padding: 0 1rem 0.8rem; }
    .ops-assistant-examples:empty { display: none; }
    .ops-assistant-proposal { background: var(--bg); border: 1px solid var(--accent-solid); border-radius: var(--radius-sm); padding: 0.7rem 0.8rem; align-self: flex-start; max-width: 92%; }
    .ops-assistant-proposal.is-critical { border-color: var(--danger); }
    .ops-assistant-proposal .desc { font-size: 0.88rem; margin-bottom: 0.5rem; }
    /* Risiko als Wort, nicht als Farbe: wer den Rotton nicht unterscheidet, muss
       trotzdem lesen können, ob hier etwas gelöscht wird. */
    .ops-assistant-risk {
      display: inline-flex; align-items: center; gap: 5px; margin-bottom: 0.5rem;
      font-size: 0.75rem; font-weight: 600; color: var(--muted);
    }
    .ops-assistant-risk.is-write { color: var(--warn); }
    .ops-assistant-risk.is-critical { color: var(--danger); }
    .ops-assistant-affected { margin: 0 0 0.6rem; padding-left: 1.1rem; font-size: 0.8rem; color: var(--text); }
    .ops-assistant-affected li { margin: 1px 0; }
    .ops-assistant-gate { margin-bottom: 0.6rem; }
    .ops-assistant-gate label { display: block; font-size: 0.78rem; color: var(--muted); margin-bottom: 0.2rem; }
    .ops-assistant-gate input { margin: 0; font-family: var(--font-mono); text-transform: uppercase; }
    .ops-assistant-proposal .call { margin-bottom: 0.6rem; font-size: 0.78rem; }
    .ops-assistant-proposal .call summary { cursor: pointer; color: var(--muted); }
    .ops-assistant-proposal .call summary code { font-size: 0.78rem; word-break: break-all; }
    .ops-assistant-proposal .call pre {
      margin: 0.4rem 0 0; padding: 0.5rem; background: var(--card); border: 1px solid var(--border);
      border-radius: var(--radius-sm); max-height: 11rem; overflow: auto; white-space: pre-wrap; word-break: break-all;
    }
    .ops-assistant-handoff .ops-assistant-intro { margin-bottom: 0.6rem; font-size: 0.78rem; }
    .ops-assistant-proposal .actions { display: flex; gap: 0.5rem; }
    .ops-assistant-proposal button { font-size: 0.82rem; padding: 0.35rem 0.7rem; }
    .ops-assistant-form { display: flex; gap: 0.5rem; padding: 0.8rem; border-top: 1px solid var(--border); flex-wrap: wrap; }
    .ops-assistant-form input { flex: 1; min-width: 0; margin: 0; }
    .ops-assistant-form .btn { margin: 0; white-space: nowrap; }
    .ops-assistant-typing { color: var(--muted); font-style: italic; font-size: 0.85rem; }
    /* Below ~360px the input + "Senden" side by side leaves too little room to type comfortably —
       stack them instead of letting the input shrink toward unusable/clipped-feeling width. */
    @media (max-width: 380px) {
      .ops-assistant-form input { flex-basis: 100%; }
      .ops-assistant-form .btn { flex: 1; }
    }
  `;

  function el(html) {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str ?? "";
    return d.innerHTML;
  }

  // --- Was der Mensch bestätigt, muss das sein, was gesendet wird ---------------------------------
  // Die Bestätigungskarte zeigte bis hierher nur `description` — reine Modellausgabe. Abgefeuert
  // wurden aber `api.method`, `api.path` und `params`, die niemand zu sehen bekam. Beschreibung und
  // Aktion können auseinanderlaufen (Halluzination oder Prompt-Injection über gespeicherte Inhalte),
  // und dann bestätigt der Mensch etwas anderes, als er liest. Zwei Gegenmaßnahmen:
  // 1. Die Karte zeigt Methode, Pfad und Parameter — kompakt, aufklappbar, Geheimnisse maskiert.
  // 2. Diese Freigabeliste: passt der (Methode, Pfadmuster)-Aufruf zu keinem bekannten Eintrag,
  //    wird gar keine Karte gebaut. Serverseitig entscheidet weiterhin die feste Aktionstabelle,
  //    das hier ist die zweite Instanz auf dem Rechner des Nutzers, keine Ablösung.
  // Eine Anwendung mit eigenen Assistenten-Aktionen ergänzt sie über
  // `window.opsAssistantAllowedActions = [{ method: "POST", pattern: /^\/api\/x$/ }]`.
  const DEFAULT_ALLOWED_ACTIONS = [
    { method: "POST", pattern: /^\/api\/connections$/ },
    { method: "DELETE", pattern: /^\/api\/connections\/\d+$/ },
    { method: "PATCH", pattern: /^\/api\/devices\/\d+$/ },
    { method: "POST", pattern: /^\/api\/racks\/\d+\/devices$/ },
  ];
  function allowedActions() {
    const extra = Array.isArray(window.opsAssistantAllowedActions) ? window.opsAssistantAllowedActions : [];
    return DEFAULT_ALLOWED_ACTIONS.concat(extra.filter((a) => a && typeof a.method === "string" && a.pattern instanceof RegExp));
  }
  function isAllowedCall(api) {
    if (!api || typeof api.method !== "string" || typeof api.path !== "string") return false;
    // Muss ein relativer Pfad auf dieser Herkunft bleiben: kein Schema, kein "//host", kein ".."
    // (Pfadauflösung normalisiert ".." weg und könnte so ein anderes Ziel treffen als angezeigt).
    // "%2e" zählt mit: der URL-Parser behandelt "%2e%2e" und ".%2e" ebenfalls als "..", und auch
    // "\" wird dort wie "/" gelesen ("/\host" wäre ein fremder Host).
    if (!api.path.startsWith("/") || api.path.startsWith("//") || api.path.includes("..") || /%2e|\\/i.test(api.path)) return false;
    const method = api.method.toUpperCase();
    return allowedActions().some((a) => a.method.toUpperCase() === method && a.pattern.test(api.path));
  }

  // Zugangsdaten gehören nicht sichtbar in eine Chat-Karte, die auch mal auf einem geteilten
  // Bildschirm steht — der Wert wird nur maskiert, gesendet wird unverändert data.params.
  const SECRET_KEY_RE = /(pass|passwort|secret|token|key|credential|geheim)/i;
  function maskParams(params) {
    if (!params || typeof params !== "object") return {};
    const out = Array.isArray(params) ? [] : {};
    for (const [k, v] of Object.entries(params)) {
      if (SECRET_KEY_RE.test(k) && v !== null && v !== undefined && v !== "") out[k] = "••••••";
      else if (v && typeof v === "object") out[k] = maskParams(v);
      else out[k] = v;
    }
    return out;
  }

  // --- Übergabe an andere Apps (Paket P5) ------------------------------------------------------------
  // Dieselbe Liste wie APP_SLUGS in customers/client/assistant-handoff.js (der Server baut die URL,
  // dies ist die zweite Instanz auf dem Rechner des Nutzers, keine Ablösung).
  const HANDOFF_APPS = ["customers", "doku", "know", "labels", "pass", "runbooks", "share", "status", "tickets"];
  const MAX_HANDOFF_URL = 2600;

  // Darf diese URL als Übergabe geöffnet werden? https, genau `<app>.<Basisdomain>` mit der Basis
  // der aktuellen Seite (tickets.example.org → example.org), eine bekannte App, keine Anmeldedaten,
  // kein Port. Leerraum und "\" fliegen vorab raus: ein Browser liest "\" wie "/".
  function isSafeHandoffUrl(value, loc) {
    if (typeof value !== "string" || !value || value.length > MAX_HANDOFF_URL || /[\\\s]/.test(value)) return { ok: false };
    const here = loc || window.location;
    let u;
    try {
      u = new URL(value);
    } catch (err) {
      return { ok: false };
    }
    if (u.protocol !== "https:" || here.protocol !== "https:" || u.username || u.password || u.port) return { ok: false };
    const parts = String(here.hostname || "").toLowerCase().split(".");
    if (parts.length < 3) return { ok: false };
    const base = parts.slice(1).join(".");
    const host = u.hostname.toLowerCase();
    const dot = host.indexOf(".");
    if (dot < 1 || host.slice(dot + 1) !== base) return { ok: false };
    const app = host.slice(0, dot);
    if (!HANDOFF_APPS.includes(app)) return { ok: false };
    return { ok: true, app, url: u.href };
  }

  function describeTarget(url) {
    const s = String(url || "").replace(/^https?:\/\//, "");
    return s.length > 140 ? s.slice(0, 139) + "…" : s;
  }

  // Die Übergabe-Karte, nur mit createElement/textContent gebaut: Titel, Beschreibung und Parameter
  // kommen aus Modellausgabe und Katalog und werden nie als Markup gesetzt.
  function buildHandoffCard(doc, data, opts) {
    const o = opts || {};
    const name = typeof o.appName === "function" ? o.appName(data.app) : data.app;
    const make = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const card = make("div", "ops-assistant-proposal ops-assistant-handoff");
    const risk = make("div", "ops-assistant-risk");
    const glyph = make("span", "", "→");
    glyph.setAttribute("aria-hidden", "true");
    risk.append(glyph, make("span", "risk-word", "Öffnet " + name));
    const desc = make("div", "desc");
    desc.append(make("strong", "", data.title), make("br"), data.description);
    // Was wirklich vorbefüllt wird, sagt der Server (prefilled) — nicht der Modelltext (Live-Check
    // 2026-10-02: „Beschreibung vorbefüllt“ bei leerer Beschreibung). Ältere Server ohne Angabe: keine Zeile.
    const extras = [];
    const prefilled = prefilledLabels(data.prefilled);
    if (prefilled) {
      extras.push(make("div", "ops-assistant-intro", prefilled.length ? "Vorbefüllt: " + prefilled.join(", ") : "Nichts vorbefüllt — die Ziel-App öffnet ein leeres Formular."));
    }
    const notice = typeof data.notice === "string" ? data.notice.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (notice) extras.push(make("div", "ops-assistant-intro", notice));
    const hint = make("div", "ops-assistant-intro", "Du bestätigst dort selbst — hier wird nichts gespeichert.");
    const details = make("details", "call");
    const summary = make("summary");
    summary.append(make("code", "", describeTarget(data.url)));
    details.append(summary, make("pre", "", JSON.stringify(maskParams(data.params), null, 2)));
    const actions = make("div", "actions");
    const cancel = make("button", "btn btn-ghost cancel-btn", "Verwerfen");
    cancel.setAttribute("type", "button");
    const go = make("button", "btn btn-primary confirm-btn", "Weiter in " + name);
    go.setAttribute("type", "button");
    cancel.addEventListener("click", () => {
      if (typeof o.onCancel === "function") o.onCancel();
    });
    go.addEventListener("click", () => {
      if (typeof o.onOpen === "function") o.onOpen(data.url);
    });
    actions.append(cancel, go);
    card.append(risk, desc, ...extras, hint, details, actions);
    return card;
  }

  // Feldnamen für „Vorbefüllt: …“: nur kurze, einzeilige Zeichenketten. null = keine Angabe.
  function prefilledLabels(list) {
    if (!Array.isArray(list)) return null;
    return list.filter((s) => typeof s === "string" && s.trim() && s.length <= 40 && !/[\r\n]/.test(s)).slice(0, 8);
  }

  // --- Lesbarer Text im Chat (Live-Check 2026-10-02) -------------------------------------------------
  // Antworten wie der Wissenseintrags-Entwurf kamen mit rohem Markdown („**Symptom**“) und einer
  // nicht klickbaren Adresse. appendRichText baut daraus Knoten — nur createElement/textContent, nie
  // Markup aus dem Text: „**fett**“ und „## Überschrift“ werden <strong>, eine Adresse wird nur dann
  // ein Link, wenn sie eine Stack-App derselben Basisdomain ist (isSafeHandoffUrl); alles andere bleibt Text.
  const URL_IN_TEXT_RE = /https:\/\/[^\s<>"'„“”]+/g;
  function appendLinks(doc, parent, text, loc) {
    let last = 0;
    for (const m of text.matchAll(URL_IN_TEXT_RE)) {
      const url = m[0].replace(/[.,;:!?)\]]+$/, "");
      const check = isSafeHandoffUrl(url, loc);
      if (!check.ok) continue;
      if (m.index > last) parent.append(text.slice(last, m.index));
      const a = doc.createElement("a");
      a.setAttribute("href", check.url);
      a.textContent = describeTarget(check.url);
      parent.append(a);
      last = m.index + url.length;
    }
    if (last < text.length) parent.append(text.slice(last));
  }
  function appendInline(doc, parent, line, loc) {
    for (const part of line.split(/(\*\*[^*\n]+\*\*)/)) {
      if (!part) continue;
      const bold = /^\*\*([^*\n]+)\*\*$/.exec(part);
      if (bold) {
        const strong = doc.createElement("strong");
        appendLinks(doc, strong, bold[1], loc);
        parent.append(strong);
      } else {
        appendLinks(doc, parent, part.replace(/`([^`\n]*)`/g, "$1"), loc);
      }
    }
  }
  function appendRichText(doc, parent, text, loc) {
    String(text == null ? "" : text).split("\n").forEach((line, i) => {
      if (i) parent.append("\n");
      const heading = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
      if (heading) {
        const strong = doc.createElement("strong");
        strong.textContent = heading[1].replace(/\*\*/g, "").trim();
        parent.append(strong);
        return;
      }
      appendInline(doc, parent, line, loc);
    });
  }

  // --- Kopf-Kunde und Suchtreffer (Nachzug W4 C1/C3) --------------------------------------------------
  // Zentrale Kennung des Kunden aus dem Kopf der App-Shell; alles andere (Name, Nummer) bleibt hier.
  function headerCustomerId(customer) {
    const id = customer && typeof customer === "object" ? customer.id : null;
    return typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
  }
  // Trefferliste als Text + Links; nur Pfade dieser Seite („/…“, nie „//…“ oder fremde Schemata).
  function buildSearchResult(doc, parent, data) {
    parent.append(String((data && data.description) || ""));
    const hits = Array.isArray(data && data.results) ? data.results : [];
    if (!hits.length) return;
    const list = doc.createElement("ul");
    for (const hit of hits) {
      if (!hit || typeof hit.link !== "string" || !hit.link.startsWith("/") || hit.link.startsWith("//")) continue;
      const item = doc.createElement("li");
      const a = doc.createElement("a");
      a.setAttribute("href", hit.link);
      a.textContent = String(hit.label || hit.link);
      item.append(a);
      const meta = [hit.type, hit.customerName].filter((v) => typeof v === "string" && v).join(" · ");
      if (meta) item.append(" (" + meta + ")");
      list.append(item);
    }
    parent.append(list);
  }

  // --- Beispiele aus dem Seitenkontext ----------------------------------------------------------------
  // Ein Profil darf Platzhalter wie {ticket} tragen; der Wert kommt aus window.opsAssistantContext
  // (z. B. { ticket: "T-1021" }). Ohne gültigen Wert fällt das Beispiel weg — ein Beispiel, das auf ein
  // fremdes Ticket zeigt, lehrt das Falsche (vorher fest „T-1003“).
  const PLACEHOLDER_RE = /\{([a-z]{2,20})\}/g;
  const CONTEXT_VALUE_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._#/-]{0,39}$/u;
  const MAX_EXAMPLES = 6;
  function fillExamples(examples, ctx) {
    const out = [];
    for (const example of Array.isArray(examples) ? examples : []) {
      if (typeof example !== "string") continue;
      let ok = true;
      const filled = example.replace(PLACEHOLDER_RE, (_, key) => {
        const value = ctx && typeof ctx === "object" ? ctx[key] : undefined;
        if (typeof value === "string" && CONTEXT_VALUE_RE.test(value)) return value;
        ok = false;
        return "";
      });
      if (ok && filled.trim()) out.push(filled);
      if (out.length >= MAX_EXAMPLES) break;
    }
    return out;
  }

  // --- Gibt es auf dieser Herkunft überhaupt ein Backend? -----------------------------------------
  // UX-Tiefe-Runde 2026-09-26: erst die Selbstauskunft der Seite ansehen, dann erst (nur dann)
  // nachfragen. Vorher fragte dieses Skript per OPTIONS auf JEDER Seite nach, auf der es
  // eingebunden ist — auf den meisten Apps gibt es unter `/api/assistant/interpret` gar keine
  // Route, Express beantwortet die Anfrage also selbst mit 404, und das erscheint in der Konsole
  // als roter Fehler, obwohl nichts kaputt ist. Eine Seite mit Backend meldet das jetzt selbst per
  // `<meta name="stack-assistant" content="on">` im `<head>` — ohne diese Meta-Angabe fragt das
  // Skript gar nicht erst nach (kein Request, kein Rauschen), der Knopf bleibt einfach verborgen.
  //
  // Die Meta-Angabe alleine reicht nicht als Beweis: sie kann veralten (Route entfernt, Meta
  // vergessen). Deshalb bestätigt eine Seite MIT der Meta-Angabe sich zusätzlich per OPTIONS, nicht
  // per GET/HEAD: die meisten Apps beantworten jeden unbekannten GET mit 200 und index.html
  // (SPA-Fallback `app.get("*")`), ein 404 wäre also kein verlässliches Signal. Express beantwortet
  // OPTIONS dagegen selbst — mit einem `Allow`-Header, der genau die Methoden nennt, für die es
  // unter diesem Pfad eine Route gibt. „POST“ steht nur dort drin, wo der Endpunkt existiert. Diese
  // automatische Antwort läuft durch keinen Route-Handler: kein Rate-Limiter, kein Modellaufruf,
  // kein Audit-Eintrag. Ein Backend, das OPTIONS selbst beantwortet, muss `Allow: POST` mitsenden.
  function announcesAssistant() {
    const meta = document.querySelector('meta[name="stack-assistant"]');
    return !!meta && meta.getAttribute("content") === "on";
  }
  async function backendAvailable() {
    if (!announcesAssistant()) return false;
    try {
      const res = await fetch("/api/assistant/interpret", { method: "OPTIONS", credentials: "same-origin" });
      return /\bPOST\b/i.test(res.headers.get("Allow") || "");
    } catch (err) {
      return false;
    }
  }

  // --- Profil je Modul ---------------------------------------------------------------------------
  // GET /api/assistant/profile -> { title, intro, placeholder, examples:[…], capabilities:[{key,label,risk}] }
  //
  // Warum das sein muss: der Platzhalter im Eingabefeld war bis hierher ein doku-Beispiel
  // ("Kunde Musterbau, Port 8 im EG mit Switch Port 20 verbinden") — auf jeder anderen Seite eine
  // Anleitung zu etwas, das dort gar nicht geht. Ein Beispiel, das nicht funktioniert, ist
  // schlimmer als keines: es lehrt die falsche Erwartung und der erste Versuch scheitert.
  // Jedes Backend beschreibt deshalb selbst, was es kann. Fehlt das Profil, steht hier bewusst
  // etwas Allgemeines OHNE technisches Beispiel.
  const GENERIC_PROFILE = {
    title: "Assistent",
    intro:
      "Was soll ich vorbereiten? Ich schlage die Aktion vor, du bestätigst sie — es passiert nichts ohne deine Bestätigung.",
    placeholder: "Frage oder Auftrag, z. B. „Zeige offene Punkte von Kunde …“",
    examples: [],
    capabilities: [],
  };

  async function loadProfile() {
    try {
      const res = await fetch("/api/assistant/profile", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return GENERIC_PROFILE;
      const data = await res.json();
      if (!data || typeof data !== "object") return GENERIC_PROFILE;
      return {
        title: typeof data.title === "string" && data.title.trim() ? data.title.trim() : GENERIC_PROFILE.title,
        intro: typeof data.intro === "string" && data.intro.trim() ? data.intro.trim() : GENERIC_PROFILE.intro,
        placeholder:
          typeof data.placeholder === "string" && data.placeholder.trim()
            ? data.placeholder.trim()
            : GENERIC_PROFILE.placeholder,
        // Bis zu zehn, angezeigt werden höchstens sechs (fillExamples, nach dem Einsetzen der Platzhalter).
        examples: Array.isArray(data.examples) ? data.examples.filter((e) => typeof e === "string" && e.trim()).slice(0, 10) : [],
        capabilities: Array.isArray(data.capabilities) ? data.capabilities.filter((c) => c && typeof c.key === "string") : [],
      };
    } catch (err) {
      return GENERIC_PROFILE;
    }
  }

  // --- Risiko ------------------------------------------------------------------------------------
  // Drei Stufen, und für jede ein Wort. Die Farbe verstärkt, sie trägt nicht.
  const RISK_WORDS = {
    read: "Nur lesend",
    write: "Verändert Daten",
    critical: "Kritisch — schwer rückgängig zu machen",
  };
  function riskOf(data, profile) {
    if (typeof data.risk === "string" && RISK_WORDS[data.risk]) return data.risk;
    const key = data.action || data.capability || null;
    if (key && profile && Array.isArray(profile.capabilities)) {
      const cap = profile.capabilities.find((c) => c.key === key);
      if (cap && RISK_WORDS[cap.risk]) return cap.risk;
    }
    // Ohne Angabe aus der Methode abgeleitet, und im Zweifel nach oben: ein
    // DELETE ohne Risikoangabe ist kritisch, nicht harmlos.
    const method = String(data.api && data.api.method).toUpperCase();
    if (method === "GET") return "read";
    if (method === "DELETE") return "critical";
    return "write";
  }
  // Betroffene Objekte: entweder Zeichenketten oder { type, label }.
  function affectedList(data) {
    const src = Array.isArray(data.affected) ? data.affected : Array.isArray(data.objects) ? data.objects : [];
    return src
      .map((o) => {
        if (typeof o === "string") return o;
        if (o && typeof o === "object") {
          const label = typeof o.label === "string" ? o.label : "";
          const type = typeof o.type === "string" ? o.type : "";
          return type && label ? type + ": " + label : label || type;
        }
        return "";
      })
      .filter(Boolean)
      .slice(0, 12);
  }

  async function init() {
    if (!(await backendAvailable())) return;
    const profile = await loadProfile();

    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.appendChild(style);

    const BOLT_ICON =
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>';
    const fab = el(`<button class="ops-assistant-fab" aria-label="Assistent öffnen">${BOLT_ICON}</button>`);
    const panel = el(`
      <div class="ops-assistant-panel hidden" role="dialog" aria-label="Assistent">
        <div class="ops-assistant-header">
          <strong class="ops-assistant-title"></strong>
          <button class="ops-assistant-close" aria-label="Schließen">×</button>
        </div>
        <div class="ops-assistant-messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="Verlauf"></div>
        <div class="ops-assistant-examples"></div>
        <form class="ops-assistant-form">
          <label for="ops-assistant-input" class="sr-only">Nachricht an den Assistenten</label>
          <input type="text" id="ops-assistant-input" autocomplete="off">
          <button type="submit" class="btn btn-primary">Senden</button>
        </form>
      </div>
    `);
    document.body.appendChild(fab);
    document.body.appendChild(panel);

    const messagesEl = panel.querySelector(".ops-assistant-messages");
    const form = panel.querySelector(".ops-assistant-form");
    const input = form.querySelector("input");
    const closeBtn = panel.querySelector(".ops-assistant-close");
    const examplesEl = panel.querySelector(".ops-assistant-examples");

    // Titel und Platzhalter kommen aus dem Profil des Moduls — per textContent
    // bzw. setAttribute, nie über innerHTML: es ist Servertext, kein Markup.
    panel.querySelector(".ops-assistant-title").textContent = profile.title;
    panel.setAttribute("aria-label", profile.title);
    fab.setAttribute("aria-label", profile.title + " öffnen");
    input.setAttribute("placeholder", profile.placeholder);
    input.setAttribute("title", profile.placeholder); // der Platzhalter kann in einem schmalen Feld abgeschnitten sein

    // Seitenkontext der Host-Seite (Objekt oder Funktion), bei jedem Aufruf neu gelesen.
    function pageContextNow() {
      try {
        return typeof window.opsAssistantContext === "function" ? window.opsAssistantContext() : window.opsAssistantContext;
      } catch (err) {
        return undefined;
      }
    }

    // Beispiele als anklickbare Pillen statt als Absatz: ein Beispiel, das man
    // abtippen muss, wird nicht benutzt. Neu gebaut bei jedem Öffnen — die Platzhalter
    // ({ticket}) hängen an der gerade geöffneten Ansicht.
    function renderExamples() {
      examplesEl.replaceChildren();
      fillExamples(profile.examples, pageContextNow()).forEach((text) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip";
        chip.textContent = text;
        chip.addEventListener("click", () => {
          input.value = text;
          input.focus();
          // Ein Beispiel mit Platzhalter („<Server>“) markiert ihn, damit die erste Eingabe ihn ersetzt
          // und nicht die spitzen Klammern mitgeschickt werden.
          const ph = /<[^<>]{1,40}>/.exec(text);
          if (ph && typeof input.setSelectionRange === "function") input.setSelectionRange(ph.index, ph.index + ph[0].length);
        });
        examplesEl.appendChild(chip);
      });
    }
    renderExamples();

    let history = [];
    let greeted = false;
    let gateSeq = 0;
    // Non-modal by design: the panel has no backdrop and never traps focus, so the rest of the page
    // stays reachable while it's open (a deliberate choice, not an oversight — see the header
    // comment at the top of this file). role="dialog" without aria-modal is the correct ARIA shape
    // for that ("non-modal dialog" in the WAI-ARIA APG); adding aria-modal="true" here would claim
    // background-blocking behavior the widget doesn't actually provide.
    let previouslyFocused = null;

    function open() {
      previouslyFocused = document.activeElement;
      renderExamples();
      panel.classList.remove("hidden");
      if (!greeted) {
        greeted = true;
        const intro = el(`<div class="ops-assistant-intro"></div>`);
        intro.textContent = profile.intro;
        messagesEl.appendChild(intro);
      }
      input.focus();
    }
    function close() {
      panel.classList.add("hidden");
      // Return focus to whatever opened the panel (normally the FAB) rather than leaving it on a
      // now-hidden element, which would otherwise drop focus back to <body>.
      const target = previouslyFocused && document.contains(previouslyFocused) ? previouslyFocused : fab;
      target.focus();
      previouslyFocused = null;
    }
    fab.addEventListener("click", () => (panel.classList.contains("hidden") ? open() : close()));
    closeBtn.addEventListener("click", close);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !panel.classList.contains("hidden")) close();
    });

    function addUserMessage(text) {
      messagesEl.appendChild(el(`<div class="ops-assistant-msg ops-assistant-msg-user">${escapeHtml(text)}</div>`));
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    function addBotMessage(text) {
      const msg = document.createElement("div");
      msg.className = "ops-assistant-msg ops-assistant-msg-bot";
      appendRichText(document, msg, text);
      messagesEl.appendChild(msg);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    function addSearchResult(data) {
      const msg = document.createElement("div");
      msg.className = "ops-assistant-msg ops-assistant-msg-bot";
      buildSearchResult(document, msg, data);
      messagesEl.appendChild(msg);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    function addHandoff(data) {
      const check = isSafeHandoffUrl(data.url);
      if (!check.ok || check.app !== data.app) {
        // Bewusst nicht als Karte: für ein Ziel, das nicht zu dieser Installation gehört, darf es
        // keinen „Weiter"-Knopf geben (wie bei einem nicht erlaubten API-Aufruf unten).
        addBotMessage("Abgelehnt: Der Assistent hat eine Übergabe vorgeschlagen, deren Ziel nicht zu dieser Installation gehört. Es wurde nichts geöffnet.");
        return;
      }
      const card = buildHandoffCard(document, { ...data, url: check.url }, {
        appName: (slug) => (window.stack && typeof window.stack.appName === "function" ? window.stack.appName(slug) : slug),
        onCancel: () => {
          card.remove();
          addBotMessage("Verworfen — nichts wurde geöffnet.");
        },
        // Im selben Tab: der aktive Kunde der Shell (Einstellung des Nutzers) bleibt erhalten.
        onOpen: (url) => window.location.assign(url),
      });
      messagesEl.appendChild(card);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    function addProposal(data) {
      const method = String(data.api.method).toUpperCase();
      const paramsJson = method === "DELETE" ? "" : JSON.stringify(maskParams(data.params), null, 2);
      const risk = riskOf(data, profile);
      const affected = affectedList(data);
      const card = el(`
        <div class="ops-assistant-proposal${risk === "critical" ? " is-critical" : ""}">
          <div class="ops-assistant-risk is-${escapeHtml(risk)}">
            <span aria-hidden="true">${risk === "critical" ? "●" : risk === "write" ? "!" : "i"}</span>
            <span class="risk-word"></span>
          </div>
          <div class="desc">${escapeHtml(data.description)}</div>
          <ul class="ops-assistant-affected"></ul>
          <details class="call">
            <summary><code>${escapeHtml(method)} ${escapeHtml(data.api.path)}</code></summary>
            <pre>${escapeHtml(paramsJson || "(kein Inhalt)")}</pre>
          </details>
          <div class="actions">
            <button type="button" class="btn btn-ghost cancel-btn">Verwerfen</button>
            <button type="button" class="btn btn-primary confirm-btn">Ausführen</button>
          </div>
        </div>
      `);
      card.querySelector(".risk-word").textContent = RISK_WORDS[risk];

      const affectedEl = card.querySelector(".ops-assistant-affected");
      if (affected.length) {
        affected.forEach((line) => {
          const li = document.createElement("li");
          li.textContent = line;
          affectedEl.appendChild(li);
        });
      } else {
        affectedEl.remove();
      }

      // Kritische Aktionen bekommen eine zweite Hürde: ein Wort abtippen. Nicht
      // als Schikane, sondern weil der Bestätigen-Knopf an derselben Stelle
      // steht wie bei jeder harmlosen Aktion davor — und die Hand dorthin
      // schneller ist als das Auge auf den Text. Das Abtippen unterbricht genau
      // diesen Automatismus.
      const confirmBtn = card.querySelector(".confirm-btn");
      if (risk === "critical") {
        const gate = el(`
          <div class="ops-assistant-gate">
            <label for="ops-assistant-gate-${gateSeq}">Zum Bestätigen AUSFÜHREN eintippen</label>
            <input type="text" id="ops-assistant-gate-${gateSeq}" autocomplete="off">
          </div>
        `);
        gateSeq += 1;
        const gateInput = gate.querySelector("input");
        confirmBtn.disabled = true;
        gateInput.addEventListener("input", () => {
          confirmBtn.disabled = gateInput.value.trim().toUpperCase() !== "AUSFÜHREN";
        });
        card.querySelector(".actions").before(gate);
      }

      card.querySelector(".cancel-btn").addEventListener("click", () => {
        card.remove();
        addBotMessage("Verworfen — nichts wurde verändert.");
      });
      card.querySelector(".confirm-btn").addEventListener("click", async () => {
        card.querySelectorAll("button").forEach((b) => (b.disabled = true));
        try {
          const opts = {
            method: data.api.method,
            headers: { "X-Via-Assistant": "1" },
          };
          if (data.api.method !== "DELETE") {
            opts.headers["Content-Type"] = "application/json";
            opts.body = JSON.stringify(data.params || {});
          }
          const res = await fetch(data.api.path, opts);
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `Fehler (${res.status})`);
          }
          card.remove();
          addBotMessage("Erledigt. Lade die betroffene Ansicht neu, um die Änderung zu sehen.");
        } catch (err) {
          card.querySelectorAll("button").forEach((b) => (b.disabled = false));
          addBotMessage("Fehlgeschlagen: " + err.message);
        }
      });
      messagesEl.appendChild(card);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      addUserMessage(text);
      history.push({ role: "user", content: text });
      // Steht im Verlauf (role="log"), wird also angesagt — Antworten ebenso (Design-Audit AX-09).
      const typing = el(`<div class="ops-assistant-typing">Assistent denkt nach …</div>`);
      messagesEl.appendChild(typing);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      try {
        const pageContext = pageContextNow();
        // Der aktive Kunde der App-Shell reist mit: ohne ihn muss der Nutzer in
        // jedem Satz wiederholen, an wem er gerade arbeitet. Das Backend darf ihn
        // benutzen, um die Auswahl einzugrenzen — als Berechtigung zählt er
        // ausdrücklich NICHT (der Server leitet Rechte aus der Sitzung ab, nie
        // aus einem Wert, den der Browser mitschickt).
        // Nur die zentrale Kennung reist mit (Nachzug W4 C3), nicht Name oder Nummer.
        let activeCustomer = null;
        try {
          activeCustomer = headerCustomerId(window.stackShell && window.stackShell.customer);
        } catch (err) {
          activeCustomer = null;
        }
        const res = await fetch("/api/assistant/interpret", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: text,
            history,
            pageContext,
            context: { customer: activeCustomer },
          }),
        });
        typing.remove();
        if (res.status === 404) {
          addBotMessage("Der Assistent ist auf dieser Seite noch nicht verfügbar.");
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (data.understood && data.kind === "handoff") {
          history.push({ role: "assistant", content: String(data.description || "") });
          addHandoff(data);
        } else if (data.understood && data.api) {
          if (!isAllowedCall(data.api)) {
            // Bewusst nicht als Karte: für einen Aufruf, den diese Seite nicht kennt, darf es gar
            // keinen Bestätigen-Knopf geben. Der Aufruf wird im Klartext genannt, damit ein
            // Fehlverhalten sichtbar und meldbar ist statt still zu verschwinden.
            addBotMessage(
              "Abgelehnt: Der Assistent hat eine Aktion vorgeschlagen, die diese Seite nicht erlaubt (" +
                String(data.api.method).toUpperCase() + " " + String(data.api.path) + "). Es wurde nichts ausgeführt."
            );
            return;
          }
          history.push({ role: "assistant", content: data.description });
          addProposal(data);
        } else if (data.understood && data.source === "search") {
          // Treffer der App-eigenen Suche (Nachzug W4 C1): lesend, nichts zu bestätigen.
          history.push({ role: "assistant", content: String(data.description || "") });
          addSearchResult(data);
        } else if (data.understood && data.source === "know") {
          // Read-only KB answer — nothing to confirm/execute, just show it.
          let msg = data.description;
          if (data.sources && data.sources.length) {
            msg += "\n\nQuelle(n): " + data.sources.map((s) => s.title).join(", ");
          }
          history.push({ role: "assistant", content: msg });
          addBotMessage(msg);
        } else {
          const msg = data.message || "Das habe ich nicht verstanden.";
          history.push({ role: "assistant", content: msg });
          addBotMessage(msg);
        }
      } catch (err) {
        typing.remove();
        addBotMessage("Der Assistent ist gerade nicht erreichbar.");
      }
    });
  }

  // Ohne document (Node-Test): die reinen Teile herausgeben, nichts starten.
  if (typeof document === "undefined") {
    if (typeof module === "object" && module.exports) {
      module.exports = { isSafeHandoffUrl, describeTarget, buildHandoffCard, maskParams, appendRichText, fillExamples, headerCustomerId, buildSearchResult };
    }
    return;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
