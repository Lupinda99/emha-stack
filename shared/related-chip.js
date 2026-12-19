// Chip „Verknüpft" (Paket objektref, 2026-10-01): zu einem Objekt (Kunde, Gerät, Ticket …) die
// Verknüpfungen aus allen Apps — „Verknüpft: 2 offene Tickets · 1 Wissenseintrag · Zugangsdaten
// vorhanden"; ein Klick öffnet die Liste mit Deep-Links, gruppiert nach App.
//
// Einbinden (nach /shared/object-ref.js, vor dialog.js):
//   <script src="/shared/object-ref.js"></script>
//   <script src="/shared/related-chip.js"></script>
// Markup erzeugt die App mit stackRelated.chipHtml({ ref, customer, label }) — `ref` aus
// stackObjectRef.formatRef(), `customer` die zentrale Kennung (Kontext für Deep-Links), `label` ein
// Anzeigename (Gerätename für den Abgleich in know). Rein deklarativ: der Chip lädt LAZY beim ersten
// Sichtbarwerden über GET /api/console/related (Console-API auf jedem SSO-Host, Caddy-Snippet
// `console_api`) — auch nach einem innerHTML-Neuaufbau, ein MutationObserver findet neue Chips.
//
// Nichts verknüpft oder Abruf gescheitert: der Chip verschwindet (kein Knopf ins Leere). Zustände
// stehen als Zeichen + Wort im Etikett, nie nur als Farbe. Alle Texte kommen aus fremden Apps und
// werden escaped. Links bleiben im selben Tab; die Ziel-App folgt dem ?customer= selbst
// (stackShell.followCustomer) — der Chip setzt keinen Kundenkontext.
// Nicht im Kundenportal (dort gibt es keine Console-API) und nicht in customers (Cockpit-Kacheln).
(function (factory) {
  const objectRef = typeof window === "object" && window && window.stackObjectRef
    ? window.stackObjectRef
    : typeof require === "function" ? require("./object-ref.js") : null;
  const api = factory(objectRef);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window === "object" && window && !window.stackRelated) {
    window.stackRelated = api;
    api.start();
  }
})(function (objectRef) {
  "use strict";

  const MAX_PARTS = 3;
  const MEMO_MS = 30000;
  const GLYPH = { ok: "✓", danger: "✕", warn: "!", info: "–" };
  // Stufe aus der Zustandsleiter (.badge.st-*); „info“ ist keine Stufe, sondern Hinweis (.badge-info).
  const TONE_CLASS = { ok: "st-ok", danger: "st-crit", warn: "st-warn", info: "badge-info" };
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Zeichen aus dem gemeinsamen Satz shared/icons.js (SY-09/ID-08), erst beim Zeichnen geholt.
  const icon = (name, size) => {
    const set = (typeof window !== "undefined" && window.stackIcon) || (typeof require === "function" ? require("./icons.js") : null);
    return set ? set(name, size) : "";
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function validRef(ref) {
    const p = objectRef && objectRef.parseRef(ref);
    return p ? p.ref : null;
  }

  function httpUrl(value) {
    return typeof value === "string" && /^https?:\/\//i.test(value) ? value : null;
  }

  function day(value) {
    if (!value) return "";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
  }

  // --- Markup (rein) ----------------------------------------------------------------------------
  // `context` (z. B. „Kunde", „Gerät PC-12") unterscheidet zwei Chips in einem Kopf.
  function summaryText(data, context) {
    const groups = data && Array.isArray(data.groups) ? data.groups : [];
    const parts = groups.map((g) => g && g.summary).filter(Boolean);
    if (!parts.length) return "";
    const shown = parts.length > MAX_PARTS + 1 ? parts.slice(0, MAX_PARTS) : parts;
    const rest = parts.length - shown.length;
    return `Verknüpft${context ? ` (${String(context).slice(0, 60)})` : ""}: ${shown.join(" · ")}${rest ? ` · +${rest} weitere` : ""}`;
  }

  function requestUrl({ ref, customer, label } = {}) {
    const r = validRef(ref);
    if (!r) return null;
    const params = new URLSearchParams({ ref: r });
    if (customer && UUID_RE.test(customer)) params.set("customer", customer);
    if (label) params.set("label", String(label).slice(0, 80));
    return `/api/console/related?${params.toString()}`;
  }

  function chipHtml({ ref, customer, label, context } = {}) {
    const r = validRef(ref);
    if (!r) return "";
    const attrs = [`data-ref="${escapeHtml(r)}"`];
    if (customer && UUID_RE.test(customer)) attrs.push(`data-customer="${escapeHtml(customer.toLowerCase())}"`);
    if (label) attrs.push(`data-label="${escapeHtml(String(label).slice(0, 80))}"`);
    if (context) attrs.push(`data-context="${escapeHtml(String(context).slice(0, 60))}"`);
    return `<button type="button" class="chip related-chip" ${attrs.join(" ")} aria-haspopup="dialog" aria-expanded="false" aria-busy="true">${icon("link", 14)}<span class="related-chip-text">Verknüpft …</span></button>`;
  }

  function stateHtml(item) {
    if (!item.state) return "";
    const tone = GLYPH[item.tone] ? item.tone : "info";
    return `<span class="badge ${TONE_CLASS[tone]}"><span aria-hidden="true">${GLYPH[tone]} </span>${escapeHtml(item.state)}</span>`;
  }

  function itemHtml(item) {
    const inner =
      `<span class="related-item-title">${escapeHtml(item.title)}</span>` +
      stateHtml(item) +
      (day(item.when) ? `<span class="related-item-when">${escapeHtml(day(item.when))}</span>` : "");
    const url = httpUrl(item.url);
    return `<li>${url ? `<a class="menu-item related-item" href="${escapeHtml(url)}">${inner}</a>` : `<span class="related-item is-static">${inner}</span>`}</li>`;
  }

  function groupHtml(g) {
    const items = Array.isArray(g.items) ? g.items : [];
    const more = httpUrl(g.moreUrl);
    return (
      `<section class="related-group" aria-label="${escapeHtml(`${g.appLabel || g.app}: ${g.title}`)}">` +
      `<div class="related-group-head"><span class="related-group-app">${escapeHtml(g.appLabel || g.app)}</span>` +
      `<span class="related-group-title">${escapeHtml(g.title)}</span>` +
      `<span class="related-group-summary">${escapeHtml(g.summary || "")}</span></div>` +
      (items.length ? `<ul class="related-list">${items.map(itemHtml).join("")}</ul>` : "") +
      (g.detail ? `<p class="related-detail">${escapeHtml(g.detail)}</p>` : "") +
      (more ? `<a class="related-more" href="${escapeHtml(more)}">Alle anzeigen</a>` : "") +
      "</section>"
    );
  }

  function appName(slug) {
    try {
      if (typeof window === "object" && window.stack && typeof window.stack.appName === "function") return window.stack.appName(slug) || slug;
    } catch (err) {
      /* links.js fehlt: dann der Kurzname */
    }
    return slug;
  }

  function popoverHtml(data, { context } = {}) {
    const groups = data && Array.isArray(data.groups) ? data.groups : [];
    const degraded = data && Array.isArray(data.degraded) ? data.degraded : [];
    return (
      `<div class="related-pop-head">Verknüpft${context ? ` (${escapeHtml(String(context).slice(0, 60))})` : ""}</div>` +
      groups.map(groupHtml).join("") +
      (degraded.length ? `<p class="related-degraded" role="status">Nicht erreichbar: ${escapeHtml(degraded.map((d) => appName(d.module)).join(", "))}</p>` : "")
    );
  }

  // --- Laden ------------------------------------------------------------------------------------
  const pageMemo = new Map(); // url -> { at, promise }

  function fetchRelated(url, { fetchImpl, memo }) {
    const now = Date.now();
    const hit = memo.get(url);
    if (hit && now - hit.at < MEMO_MS) return hit.promise;
    const promise = Promise.resolve()
      .then(() => fetchImpl(url, { credentials: "same-origin", redirect: "manual", headers: { accept: "application/json" } }))
      .then((res) => (res && res.ok ? res.json() : null))
      .catch(() => null);
    memo.set(url, { at: now, promise });
    return promise;
  }

  // Ein Chip: laden, Zusammenfassung setzen oder verschwinden. Das Ergebnis hängt am Element
  // (`_related`), der Popover liest es beim Öffnen.
  async function load(chip, { fetchImpl = typeof fetch === "function" ? fetch : null, memo = pageMemo } = {}) {
    const url = requestUrl({ ref: chip.getAttribute("data-ref"), customer: chip.getAttribute("data-customer"), label: chip.getAttribute("data-label") });
    const data = url && fetchImpl ? await fetchRelated(url, { fetchImpl, memo }) : null;
    const text = summaryText(data, chip.getAttribute("data-context"));
    chip.removeAttribute("aria-busy");
    if (!text) {
      chip.hidden = true;
      return null;
    }
    chip._related = data;
    const span = chip.querySelector(".related-chip-text");
    if (span) span.textContent = text;
    chip.setAttribute("title", text);
    chip.hidden = false;
    return data;
  }

  // --- Popover ----------------------------------------------------------------------------------
  let pop = null;
  let openChip = null;
  let seq = 0;

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement("div");
    pop.className = "menu related-pop";
    pop.id = "related-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Verknüpft");
    pop.hidden = true;
    document.body.appendChild(pop);
    return pop;
  }

  function place(chip) {
    if (window.stackMoreMenu && typeof window.stackMoreMenu.placeAt === "function") {
      window.stackMoreMenu.placeAt(chip, pop);
      return;
    }
    const b = chip.getBoundingClientRect();
    pop.style.position = "fixed";
    pop.style.top = `${Math.round(b.bottom + 4)}px`;
    pop.style.left = `${Math.max(8, Math.min(Math.round(b.left), document.documentElement.clientWidth - pop.offsetWidth - 8))}px`;
  }

  function close(returnFocus) {
    if (!openChip || !pop) return;
    const chip = openChip;
    openChip = null;
    pop.hidden = true;
    pop.innerHTML = "";
    chip.setAttribute("aria-expanded", "false");
    if (returnFocus && document.contains(chip)) chip.focus();
  }

  function open(chip, focusFirst) {
    // Noch nicht geladen (Klick, bevor der Chip sichtbar wurde): jetzt laden, dann öffnen — oder er
    // verschwindet, wenn nichts verknüpft ist.
    if (!chip._related) {
      load(chip).then((data) => { if (data && document.contains(chip)) open(chip, focusFirst); });
      return;
    }
    ensurePop();
    if (openChip && openChip !== chip) close(false);
    // Steht der Chip in einem Dialog oder einer Seitenleiste (know: Eintrag im Overlay), hängt die
    // Liste dort — sonst hielte deren Fokusfalle die Tastatur fest und ein Klick hineinzu zählte
    // als „außerhalb".
    const host = chip.closest(".overlay, dialog, [role='dialog'], .sheet, .sidepanel") || document.body;
    if (pop.parentNode !== host) host.appendChild(pop);
    pop.innerHTML = popoverHtml(chip._related, { context: chip.getAttribute("data-context") });
    pop.hidden = false;
    chip.setAttribute("aria-expanded", "true");
    chip.setAttribute("aria-controls", pop.id);
    openChip = chip;
    place(chip);
    if (focusFirst) {
      const first = pop.querySelector("a");
      if (first) first.focus();
    }
  }

  // --- Verdrahtung ------------------------------------------------------------------------------
  let io = null;
  function watch(chip) {
    if (chip.getAttribute("data-related-ready")) return;
    chip.setAttribute("data-related-ready", String(++seq));
    if (io) io.observe(chip);
    else load(chip);
  }

  function scan(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope.matches && scope.matches(".related-chip[data-ref]")) watch(scope);
    scope.querySelectorAll(".related-chip[data-ref]").forEach(watch);
  }

  function start() {
    if (typeof document !== "object") return;
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          load(e.target);
        }
      });
    }
    const boot = () => {
      scan(document);
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();

    document.addEventListener("click", (ev) => {
      const chip = ev.target.closest && ev.target.closest(".related-chip[data-ref]");
      if (chip) {
        ev.preventDefault();
        if (openChip === chip) close(false);
        else open(chip, ev.detail === 0);
        return;
      }
      if (!openChip) return;
      if (pop && pop.contains(ev.target)) {
        if (ev.target.closest("a")) close(false);
        return;
      }
      close(false);
    });
    // Esc schließt NUR das offene Popover: in der Capture-Phase am window, also vor der Fokusfalle
    // von dialog.js (document, capture) und vor den Esc-Handlern der Overlays — sonst schließt Esc
    // in know den ganzen Eintrag mit. Ohne offenes Popover läuft Esc unverändert weiter.
    window.addEventListener("keydown", (ev) => {
      if (!openChip || ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      ev.stopPropagation();
      close(true);
    }, true);
    // Fokus verlässt Chip und Liste: zu (nicht modal, keine Fokusfalle).
    document.addEventListener("focusin", (ev) => {
      if (!openChip) return;
      if (ev.target === openChip || (pop && pop.contains(ev.target))) return;
      close(false);
    });
    window.addEventListener("hashchange", () => close(false));
    window.addEventListener("resize", () => openChip && place(openChip));
    window.addEventListener("scroll", (ev) => {
      if (!openChip) return;
      if (pop && ev.target instanceof Node && pop.contains(ev.target)) return;
      if (!document.contains(openChip)) return close(false);
      place(openChip);
    }, true);
  }

  return { summaryText, requestUrl, chipHtml, popoverHtml, load, scan, start, open: (chip) => open(chip, false), close: () => close(false) };
});
