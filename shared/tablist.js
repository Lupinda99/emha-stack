// Generic WAI-ARIA tablist keyboard behavior (arrow keys, Home/End, roving tabindex) for any
// `[role="tablist"]` container whose children are `[role="tab"]` buttons — used wherever a
// row of buttons immediately switches which panel/form is shown (lookup's Diagnoseart, pass's
// Zufälliges-Passwort/Passphrase, speak's ElevenLabs/Piper, labels' Labelart). Each app still
// builds its own tab markup (role="tab", aria-selected, id, aria-controls — data-driven per app);
// this only adds the shared keyboard/focus behavior on top, so it can be re-run after every
// re-render without needing to know anything about what a given tab actually does.
//
// Usage: <script src="/shared/tablist.js"></script>, then after rendering a
// `[role="tablist"]` element with its `[role="tab"]` children already carrying the right
// aria-selected state and a STABLE, deterministic `id` (e.g. `tab-${mode}`, same id scheme every
// render):
//   wireTablist(tablistEl, (tab, { source }) => {
//     mode = tab.dataset.mode;
//     render();                              // every caller here fully rebuilds its view's HTML
//     // so re-focus the new element by that same id — but only after a click or key, never when
//     // the tab came from the address (source "hash": first load, Back, link; AX-07 no focus theft)
//     if (source !== "hash") document.getElementById(tab.id)?.focus();
//   });
// onActivate's second argument is { source: "click" | "key" | "hash" }.
// This module deliberately does NOT call .focus() itself: every app using this switches tabs by
// wholesale re-rendering (`view.innerHTML = ...`), which destroys the very element a `.focus()`
// call here would have just focused — the focus would silently fall back to <body> a moment later.
// Re-focusing by id, after the caller's own render, is the caller's job because only it knows when
// its rebuild is actually finished.
//
// Reiter mit eigener Adresse (WZ-04, Design-Welle 2): dritter Parameter { hash: … }
//   wireTablist(el, onActivate, { hash: true })            → Adresse „#/<reiter>“ (Reiter = ganze Ansicht)
//   wireTablist(el, onActivate, { hash: { param: "tab" } }) → nur „tab=<reiter>“ im Hash, Pfad der App bleibt
//                                                              („#/pdf?tab=zusammenfuegen“) — für Apps mit eigenem Hash-Router
// Schlüssel eines Reiters: data-hash, sonst data-tab, data-mode, sonst die id ohne „tab-“.
// Ein Klick schreibt die Adresse (replaceState, kein neuer Verlaufseintrag; { hash: { push: true } } legt einen an).
// Beim Verdrahten und bei jedem hashchange (Link, Lesezeichen, Zurück) wird der Reiter aus der Adresse aktiviert —
// über denselben onActivate wie ein Klick. Je Reiterleiste gibt es genau einen Hash-Hörer, auch wenn die App die
// Leiste bei jedem Rendern neu baut und wireTablist erneut ruft (Schlüssel: id der Leiste oder opts.name).
// Gehört der Hash gerade einer anderen Ansicht der App (Pfad passt nicht zu { hash: { path: "#/pdf" } } bzw. kein
// Reiter heißt so), passiert nichts: der Router der App bleibt zuständig. Ausnahme Parameter-Modus: ein unbekannter
// Wert im eigenen Parameter („?tab=gibtsnicht“) bekommt einen Hinweis, die Adresse zeigt dann den offenen Reiter.
// Gehört der ganze Hash der Leiste (Reiter = alle Ansichten der App, lookup, speak), sagt { hash: { unknown } } das:
//   unknown: true      → unbekannter Schlüssel („#zzz“, „#/gibtsnicht“) bekommt denselben Hinweis, Adresse = offener Reiter
//   unknown: (key) => … → die App entscheidet (weitere Ansichten ohne Reiter, sonst stackShell.unknownRoute)
// Ein Sprunglink („#view“, „#main“: es gibt ein Element mit dieser id) ist nie unbekannt.
(function (root) {
  "use strict";

  function keyOf(tab) {
    const d = tab.dataset || {};
    return d.hash || d.tab || d.mode || String(tab.id || "").replace(/^tab-/, "");
  }
  // Hash zerlegen: „#/pdf?tab=x&y=1“ → { path: "#/pdf", params: URLSearchParams }
  function splitHash(hash) {
    const h = String(hash || "");
    const i = h.indexOf("?");
    return { path: i >= 0 ? h.slice(0, i) : h, params: new URLSearchParams(i >= 0 ? h.slice(i + 1) : "") };
  }
  function config(opts) {
    const h = opts && opts.hash;
    if (!h) return null;
    if (h === true) return { mode: "path", push: false, prefix: "#/" };
    return { mode: h.param ? "param" : "path", param: h.param || null, path: h.path || null, push: !!h.push, prefix: h.prefix || "#/", unknown: h.unknown || false };
  }
  // Reiter-Schlüssel aus einer Adresse; null = die Adresse sagt nichts über diese Leiste.
  function readKey(hash, cfg) {
    if (!cfg) return null;
    const { path, params } = splitHash(hash);
    if (cfg.mode === "param") {
      if (cfg.path && path !== cfg.path) return null;
      return params.get(cfg.param);
    }
    if (!path.startsWith(cfg.prefix)) return null;
    try {
      const key = decodeURIComponent(path.slice(cfg.prefix.length));
      // Leer oder nur Schrägstriche („#/“ bei prefix "#"): die Adresse nennt keinen Reiter, die App zeigt ihren Standard.
      return /^\/*$/.test(key) ? null : key;
    } catch (_) {
      return null; // kaputte Prozentkodierung („#/%“): die Adresse gehört nicht zu dieser Leiste
    }
  }
  // Neue Adresse mit dem Schlüssel; die übrigen Teile des Hashs bleiben.
  function writeKey(hash, key, cfg) {
    const { path, params } = splitHash(hash);
    if (cfg.mode === "param") {
      params.set(cfg.param, key);
      const base = cfg.path || path || "#/";
      return `${base}?${params.toString()}`;
    }
    const q = params.toString();
    return `${cfg.prefix}${encodeURIComponent(key)}${q ? `?${q}` : ""}`;
  }

  const registry = new Map(); // Name der Leiste → { find, onActivate, cfg }
  let listening = false;
  function syncFromHash(entry) {
    const container = entry.find();
    if (!container) return;
    const key = readKey(root.location.hash, entry.cfg);
    if (!key) return;
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    const target = tabs.find((t) => keyOf(t) === key);
    if (!target) {
      if (entry.cfg.mode === "param") fixUnknown(entry.cfg, tabs);
      else if (entry.cfg.unknown && !isJumpTarget(key)) {
        if (typeof entry.cfg.unknown === "function") entry.cfg.unknown(key);
        else fixUnknown(entry.cfg, tabs);
      }
      return;
    }
    if (target.getAttribute("aria-selected") === "true") return;
    // source "hash": aus der Adresse (Laden, Zurück, Link) – die App setzt dann KEINEN Fokus (AX-07).
    entry.onActivate(target, { source: "hash" });
  }
  // Unbekannter Reiter im Parameter (Tippfehler, altes Lesezeichen: „#/pdf?tab=gibtsnicht“): Der Parameter
  // gehört eindeutig dieser Leiste, also Hinweis und Adresse auf den offenen Reiter (replaceState, kein
  // neuer Verlaufseintrag) — wie RA-01 für unbekannte Ansichten (Schlussreview W2). Im Pfad-Modus kann die
  // Adresse einer anderen Ansicht der App gehören; dort bleibt der Router der App zuständig.
  function fixUnknown(cfg, tabs) {
    const active = tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0];
    if (!active) return;
    const next = writeKey(root.location.hash, keyOf(active), cfg);
    if (next !== root.location.hash) root.history.replaceState(root.history.state, "", next);
    const label = String(active.textContent || "").replace(/\s+/g, " ").trim();
    const msg = "Diesen Reiter gibt es nicht." + (label ? " Du siehst jetzt „" + label + "“." : "");
    if (root.stackDialog && typeof root.stackDialog.notice === "function") root.stackDialog.notice(msg);
  }
  function isJumpTarget(key) {
    const doc = root.document;
    return !!(doc && typeof doc.getElementById === "function" && doc.getElementById(key));
  }
  function onHashChange() {
    registry.forEach((entry) => {
      try {
        syncFromHash(entry);
      } catch (err) {
        // Eine Leiste mit Fehler darf die übrigen nicht abhängen.
        if (root.console) root.console.error(err);
      }
    });
  }

  function wireTablist(container, onActivate, opts) {
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    const cfg = config(opts);
    let activate = onActivate;
    if (cfg) {
      const name = (opts && opts.name) || container.id || "tablist";
      const id = container.id;
      const entry = {
        cfg,
        onActivate,
        // Die App baut die Leiste oft neu: über die id holen, sonst das zuletzt verdrahtete Element.
        find: () => (id && root.document.getElementById(id)) || (container.isConnected ? container : null),
      };
      registry.set(name, entry);
      if (!listening) {
        listening = true;
        root.addEventListener("hashchange", onHashChange);
      }
      activate = (tab, info) => {
        onActivate(tab, info);
        const next = writeKey(root.location.hash, keyOf(tab), cfg);
        if (next !== root.location.hash) {
          if (cfg.push) root.location.hash = next;
          else root.history.replaceState(root.history.state, "", next);
        }
      };
      // Adresse beim Verdrahten: nach dem laufenden Rendern der App, nie mitten hinein.
      setTimeout(() => syncFromHash(entry), 0);
    }
    tabs.forEach((tab, i) => {
      // Roving tabindex: only the selected tab is a normal Tab stop; arrow keys move among the
      // rest without adding every tab to the page's Tab order (the APG "tablist" pattern).
      tab.tabIndex = tab.getAttribute("aria-selected") === "true" ? 0 : -1;
      tab.addEventListener("click", () => activate(tab, { source: "click" }));
      tab.addEventListener("keydown", (ev) => {
        let target = null;
        if (ev.key === "ArrowRight" || ev.key === "ArrowDown") target = tabs[(i + 1) % tabs.length];
        else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") target = tabs[(i - 1 + tabs.length) % tabs.length];
        else if (ev.key === "Home") target = tabs[0];
        else if (ev.key === "End") target = tabs[tabs.length - 1];
        if (target) {
          ev.preventDefault();
          activate(target, { source: "key" });
        }
      });
    });
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { wireTablist, keyOf, readKey, writeKey, config };
  if (root && root.document) root.wireTablist = wireTablist;
})(typeof window !== "undefined" ? window : globalThis);
