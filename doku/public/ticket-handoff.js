// ticket-handoff.js — Übergabe aus der Ticketakte (Paket rmm-im-ticket, D4).
//
// Die Karte „Gerät“ in tickets führt mit einer Adresse wie
//   ?customer=<uuid>&device=g12&from=tickets:T-1042&ticket=17&action=reboot#/geraet
// hierher. shared/handoff.js liest sie (from, ticket, device, action), diese Datei entscheidet:
//   - welche Aktion gemeint ist — NUR die drei bekannten (ACTIONS); jeder andere Name bewirkt nichts,
//   - wohin auf der Geräteseite sie führt (hashFor: Fernsteuerung, Benutzer und Anmeldungen, Skripte),
//   - den Hinweis „Aus Ticket T-1042 geöffnet …“ und den Fokus auf das passende Eingabefeld,
//   - den Kopf X-Via-Ticket für die vier Handlungen, damit doku nach dem Erfolg eine Notiz ins Ticket
//     schreiben lässt (lib/ticket-note.js).
//
// NICHTS ohne Klick: diese Datei schickt nichts, klickt nichts und sendet nichts ab — sie zeigt einen
// Hinweis und setzt den Fokus. Ausgeführt wird erst, wenn der Mensch den Knopf des Werkzeugs drückt,
// mit seiner eigenen Sitzung, seinen Rechten, den Prüfungen, der Bedenkzeit und dem Verlauf von doku.
//
// Eigene Datei (wie deep-link.js), damit die Auswertung ohne DOM und ohne Browser prüfbar ist
// (ticket-handoff.test.js). Im Browser hängt sie an window.dokuTicketHandoff.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuTicketHandoff = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Aktionsname → Ort auf der Geräteseite (tab/sub wie device-page-ui.js) und das Feld, das den Fokus
  // bekommt. tickets (public/device-card.js) hält dieselben Namen.
  const ACTIONS = Object.freeze({
    remote: { tab: "werkzeuge", sub: "fernsteuerung", label: "Fernzugriff", focus: '[data-open="desktop"]' },
    reboot: { tab: "details", sub: "benutzer", label: "Neustart anfragen", focus: "#rr-reason" },
    script: { tab: "werkzeuge", sub: "skripte", label: "Skript ausführen", focus: "#run-script" },
  });
  const MAX_AGE_MS = 30 * 60 * 1000;
  const TICKET_ID_RE = /^[1-9]\d{0,8}$/;
  const LABEL_RE = /^T-[1-9]\d{0,8}$/;
  const KEY_RE = /^[gr][1-9]\d{0,9}$/;
  const VIA_PATH_RE = /^\/api\/agents\/[1-9]\d{0,9}\/(?:reboot-request|commands|scripts\/run|remote\/session)$/;

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // h = Ergebnis von stackHandoff.read(). Gültig nur von tickets, mit Ticket-ID, Geräteschlüssel und
  // einer bekannten Aktion; sonst null (dann geschieht nichts).
  function fromHandoff(h) {
    if (!h || !h.from || h.from.app !== "tickets") return null;
    const v = h.values || {};
    if (typeof v.ticket !== "string" || !TICKET_ID_RE.test(v.ticket)) return null;
    if (typeof v.device !== "string" || !KEY_RE.test(v.device)) return null;
    if (typeof v.action !== "string" || !hasOwn(ACTIONS, v.action)) return null;
    return {
      ticketId: Number(v.ticket),
      ticketLabel: typeof h.from.ref === "string" && LABEL_RE.test(h.from.ref) ? h.from.ref : "Ticket",
      action: v.action,
      deviceKey: v.device,
      shown: false,
    };
  }

  // Die Route der Geräteseite (`/kunden/<id>/geraete/<n>`) um das Werkzeug der Aktion erweitern.
  // Schrankgeräte (r<id>) haben keinen Agenten und bleiben bei der Akte.
  function hashFor(baseHash, h) {
    if (!h || !hasOwn(ACTIONS, h.action) || String(h.deviceKey || "").charAt(0) !== "g") return baseHash;
    const a = ACTIONS[h.action];
    return `${baseHash}/${a.tab}/${a.sub}`;
  }

  // --- Zustand: eine Übergabe, 30 Minuten gültig ---------------------------------------------------------
  let active = null;
  let activeAt = 0;
  function activate(h, now = Date.now()) {
    active = h || null;
    activeAt = now;
  }
  function clear() {
    active = null;
    activeAt = 0;
  }
  function current(now = Date.now()) {
    if (!active) return null;
    if (now - activeAt > MAX_AGE_MS) { clear(); return null; }
    return active;
  }

  // Kopf für die vier Handlungen (Neustart-Rückfrage, Befehl, Skript, Fernsteuerung). Der Server
  // meldet nur nach Erfolg und prüft in tickets Gerät und Kunde; der Kopf ist ein Hinweis.
  function headersFor(method, path, now = Date.now()) {
    const h = current(now);
    if (!h || String(method || "").toUpperCase() !== "POST") return {};
    return VIA_PATH_RE.test(String(path || "").split("?")[0]) ? { "X-Via-Ticket": String(h.ticketId) } : {};
  }

  // --- Hinweis und Fokus ----------------------------------------------------------------------------------
  const defaultEscape = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function noticeHtml(h, { escape, ticketUrl } = {}) {
    const esc = escape || defaultEscape;
    const back = ticketUrl ? ` <a href="${esc(ticketUrl)}">Zurück zum Ticket</a>` : "";
    return `<div class="callout" role="status" data-ticket-handoff><p class="m-0">Aus Ticket <strong>${esc(h.ticketLabel)}</strong> geöffnet: `
      + `<strong>${esc(ACTIONS[h.action].label)}</strong>. Hier ist noch nichts ausgeführt — das passiert erst mit deinem Klick, mit den Rechten, `
      + `Prüfungen und dem Verlauf der IT-Dokumentation. Danach steht eine Notiz im Ticket.${back}</p></div>`;
  }

  function unavailableHtml(h, { escape, ticketUrl } = {}) {
    const esc = escape || defaultEscape;
    const back = ticketUrl ? ` <a href="${esc(ticketUrl)}">Zurück zum Ticket</a>` : "";
    return `<div class="callout callout-warn" role="status" data-ticket-handoff><p class="m-0"><span aria-hidden="true">!</span> Aus Ticket <strong>${esc(h.ticketLabel)}</strong> geöffnet — `
      + `<strong>${esc(ACTIONS[h.action].label)}</strong> ist hier gerade nicht verfügbar (fehlendes Recht, kein Agent oder gesperrt durch die Richtlinie). `
      + `Die Geräteakte steht trotzdem offen.${back}</p></div>`;
  }

  // Fokus auf das Eingabefeld, sobald das Werkzeug geladen ist (die Panels füllen sich asynchron):
  // sofort versuchen, sonst alle 200 ms, höchstens maxTries mal.
  //
  // Reihenfolge ist Absicht: erst der Hinweis in den sichtbaren Bereich, DANN der Fokus ohne eigenes
  // Scrollen des Browsers, dann höchstens minimal zum Feld nachrollen. Vorher stellte
  // scrollIntoView({ block: "center" }) das Feld in die Mitte — der Hinweis darüber („Aus Ticket …
  // Zurück zum Ticket“) lag danach außerhalb des Bildes (Live-Check 2026-10-01).
  function focusWhenReady(rootEl, selector, deps) {
    const attempt = () => {
      const el = rootEl.querySelector(selector);
      if (!el) return false;
      const notice = rootEl.querySelector("[data-ticket-handoff]");
      if (notice && typeof notice.scrollIntoView === "function") notice.scrollIntoView({ block: "start" });
      if (typeof el.focus === "function") el.focus({ preventScroll: true });
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
      return true;
    };
    if (attempt()) return;
    const setIv = deps.setInterval || (typeof setInterval === "function" ? setInterval : null);
    const clearIv = deps.clearInterval || (typeof clearInterval === "function" ? clearInterval : null);
    if (!setIv || !clearIv) return;
    let tries = 0;
    const max = deps.maxTries || 40;
    const id = setIv(() => {
      tries += 1;
      if (attempt() || tries >= max) clearIv(id);
    }, 200);
  }

  // Beim Zeichnen eines Reiters der Geräteseite: gehört er zur Übergabe, erscheint der Hinweis oben und
  // das Feld bekommt den Fokus; sonst („nicht verfügbar“) nur der Hinweis. Einmal je Übergabe.
  // info: { tab, sub, root (Element mit querySelector und insertAdjacentHTML) , now, deps }.
  function apply({ tab, sub, root: el, now = Date.now(), deps = {} } = {}) {
    const h = current(now);
    if (!h || h.shown || !el) return false;
    h.shown = true;
    const spec = ACTIONS[h.action];
    const here = tab === spec.tab && sub === spec.sub;
    let ticketUrl = deps.ticketUrl;
    if (ticketUrl === undefined && typeof window !== "undefined" && window.stack && typeof window.stack.url === "function") {
      const base = window.stack.url("tickets");
      ticketUrl = base ? `${String(base).replace(/\/+$/, "")}/#/tickets/${h.ticketId}` : null;
    }
    const opts = { escape: deps.escape || (typeof escapeHtml === "function" ? escapeHtml : undefined), ticketUrl };
    el.insertAdjacentHTML("afterbegin", here ? noticeHtml(h, opts) : unavailableHtml(h, opts));
    if (here) focusWhenReady(el, spec.focus, deps);
    return true;
  }

  return { ACTIONS, MAX_AGE_MS, fromHandoff, hashFor, activate, clear, current, headersFor, noticeHtml, unavailableHtml, apply };
});
