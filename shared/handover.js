// Geheimnis an Passwörter übergeben (TX-04 „Per Einmal-Link teilen“): ein Zugang aus der Dokumentation landet mit
// EINEM Klick vorbelegt im Einmal-Link-Formular von Passwörter (pass). Der Mensch prüft dort Gültigkeit und Abrufzahl
// und erzeugt den Link selbst; pass verschlüsselt wie immer im Browser, kein Server sieht den Klartext eines Links.
//
// Übergabeweg – NUR window.postMessage zwischen dem Fenster, das den Klick hatte (Öffner: doku, später tickets), und
// dem von dort geöffneten pass-Fenster. Das Geheimnis steht nie in einer Adresse, nie in Web-Storage, Cookie,
// BroadcastChannel, window.name, Log oder Zwischenablage. In der Adresse von pass stehen nur Nonce und Herkunft
// (#/?werkzeug=secret&uebernahme=<nonce>&von=doku); pass nimmt beides sofort per replaceState wieder heraus.
//
//   Öffner (synchron im Klick):  Nonce (16 Byte crypto.getRandomValues) → window.open(pass, "_blank")
//   pass:                        prüft eigenes Recht → {step:"ready"|"refuse"} an window.opener, targetOrigin = Herkunft
//   Öffner:                      nur origin === pass UND source === geöffnetes Fenster UND Nonce → JETZT erst
//                                reveal (protokolliert) → {step:"secret", value, label} mit targetOrigin = pass → Wert weg
//   pass:                        origin in der Erlaubnisliste UND = Herkunft, source === window.opener, Nonce, genaue
//                                Form, Längen → genau EINE Annahme, Hörer weg, window.opener = null
// Zeitgrenzen: Öffner 60 s bis „bereit“ (Anmeldung im neuen Fenster), Fenster zu → Abbruch; pass 90 s bis zur Übergabe.
// Kein Rückfall auf einen anderen Weg: schlägt etwas fehl, steht eine Meldung da und es wurde nichts übergeben.
// Ursprünge kommen aus shared/links.js (window.stack.url), nie ein Hostname im Code. Sicherheitsnotiz: ergebnis TX-04.
//
//   Öffner:  stackHandover.passAllowedNow()  // true | false | null (unbekannt) – Zeilenmenü-Eintrag nur ohne false
//            stackHandover.shareToPass({ from: "doku", label: "Firewall Admin", reveal: () => fetchValue() })
//   pass:    stackHandover.receive({ checkPermission, onWaiting, onSecret, onEnd })
(function (root) {
  "use strict";

  const TYPE = "emha-handover";
  const VERSION = 1;
  // Nur Öffner, die es wirklich gibt (Sicherheitsreview TX-04): jede weitere Herkunft wäre ein weiterer Ursprung, dessen
  // Skripte pass einen Wert „aus <App>“ unterschieben könnten. tickets kommt erst mit einem eigenen Sender (und Review) dazu.
  const SOURCES = ["doku"];
  const NONCE_RE = /^[0-9a-f]{32}$/;
  const LIMITS = Object.freeze({ value: 8192, label: 200 });
  const TIMEOUTS = Object.freeze({ ready: 60000, receive: 90000, poll: 500 });
  // Gründe, die über die Leitung gehen dürfen – feste Wörter, nie freier Text.
  const REFUSE_REASONS = ["no-permission", "unavailable"];
  const ABORT_REASONS = ["reveal-failed", "empty", "too-long", "timeout"];
  const HASH_NONCE = "uebernahme";
  const HASH_FROM = "von";

  function makeNonce(cryptoObj) {
    const c = cryptoObj || root.crypto;
    if (!c || typeof c.getRandomValues !== "function") throw new Error("Kein sicherer Zufall verfügbar.");
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function originOf(url) {
    try {
      return new URL(String(url)).origin;
    } catch {
      return "";
    }
  }

  function passUrl(passOrigin, nonce, from) {
    return `${passOrigin}/#/?werkzeug=secret&${HASH_NONCE}=${nonce}&${HASH_FROM}=${from}`;
  }

  function splitHash(hash) {
    const h = String(hash || "");
    const i = h.indexOf("?");
    return i < 0 ? { path: h, params: new URLSearchParams("") } : { path: h.slice(0, i), params: new URLSearchParams(h.slice(i + 1)) };
  }

  // { nonce, from } aus dem Hash von pass – oder null, wenn eines fehlt oder nicht passt.
  function readTicket(hash) {
    const { params } = splitHash(hash);
    const nonce = params.get(HASH_NONCE);
    const from = params.get(HASH_FROM);
    if (!nonce || !NONCE_RE.test(nonce) || SOURCES.indexOf(from) < 0) return null;
    return { nonce, from };
  }

  // Hash ohne Nonce und Herkunft (auch wenn sie ungültig waren); übrige Parameter bleiben.
  function hashWithoutTicket(hash) {
    const { path, params } = splitHash(hash);
    params.delete(HASH_NONCE);
    params.delete(HASH_FROM);
    const q = params.toString();
    return q ? `${path}?${q}` : path;
  }

  function isPlainObject(x) {
    if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
    const proto = Object.getPrototypeOf(x);
    return proto === null || Object.getPrototypeOf(proto) === null; // auch ein Object.prototype eines anderen Realms
  }
  function hasExactKeys(obj, keys) {
    const own = Object.keys(obj);
    return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
  }
  // Der Name erscheint in pass als „Übernommen aus …: <Name>“: ohne Steuer- und Richtungszeichen (U+202E u. a.
  // könnten die Zeile optisch umdrehen), damit dort genau der Text steht, den doku zeigt.
  const LABEL_STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
  function plainLabel(s) {
    return String(s).replace(LABEL_STRIP_RE, "").trim();
  }
  function header(d, nonce) {
    return isPlainObject(d) && d.type === TYPE && d.v === VERSION && typeof d.nonce === "string" && d.nonce === nonce;
  }

  // Antwort von pass an den Öffner. ctx: { passOrigin, win, nonce }. Rückgabe {step, reason?} oder null.
  function checkReply(event, ctx) {
    if (!event || !ctx || !ctx.win || !ctx.passOrigin) return null;
    if (event.origin !== ctx.passOrigin || event.source !== ctx.win) return null;
    const d = event.data;
    if (!header(d, ctx.nonce)) return null;
    if (d.step === "ready" && hasExactKeys(d, ["type", "v", "step", "nonce"])) return { step: "ready" };
    if (d.step === "refuse" && hasExactKeys(d, ["type", "v", "step", "nonce", "reason"]) && REFUSE_REASONS.indexOf(d.reason) >= 0) {
      return { step: "refuse", reason: d.reason };
    }
    return null;
  }

  // Nachricht des Öffners an pass. ctx: { allowedOrigins, expectedOrigin, opener, nonce, from }.
  function checkOffer(event, ctx) {
    if (!event || !ctx || !ctx.opener || event.source !== ctx.opener) return null;
    if (!Array.isArray(ctx.allowedOrigins) || ctx.allowedOrigins.indexOf(event.origin) < 0) return null;
    if (!ctx.expectedOrigin || event.origin !== ctx.expectedOrigin) return null;
    const d = event.data;
    if (!header(d, ctx.nonce)) return null;
    if (d.step === "secret") {
      if (!hasExactKeys(d, ["type", "v", "step", "nonce", "from", "label", "value"])) return null;
      if (d.from !== ctx.from) return null;
      if (typeof d.value !== "string" || d.value.length < 1 || d.value.length > LIMITS.value) return null;
      if (typeof d.label !== "string" || d.label.length > LIMITS.label) return null;
      return { step: "secret", value: d.value, label: plainLabel(d.label) };
    }
    if (d.step === "abort" && hasExactKeys(d, ["type", "v", "step", "nonce", "reason"]) && ABORT_REASONS.indexOf(d.reason) >= 0) {
      return { step: "abort", reason: d.reason };
    }
    return null;
  }

  function defaultTimers() {
    return {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (id) => clearTimeout(id),
      every: (fn, ms) => setInterval(fn, ms),
      clearEvery: (id) => clearInterval(id),
    };
  }

  // Öffner-Seite ohne Browser: o = { win, passOrigin, nonce, from, label, reveal, onDone, timers?, readyMs? }.
  // onDone({ result: "sent"|"refused"|"timeout"|"closed"|"reveal-failed"|"empty"|"too-long", reason?, error? }).
  function createOpenerSession(o) {
    const t = o.timers || defaultTimers();
    let state = "waiting"; // waiting → revealing → done
    let readyTimer = null;
    let pollTimer = null;
    const label = String(o.label == null ? "" : o.label).slice(0, LIMITS.label);
    function post(msg) {
      try {
        o.win.postMessage(msg, o.passOrigin); // nie "*"
      } catch {
        /* Fenster weg – der nächste Abfragetakt meldet „closed“ */
      }
    }
    function abort(reason) {
      post({ type: TYPE, v: VERSION, step: "abort", nonce: o.nonce, reason });
    }
    function finish(result) {
      if (state === "done") return;
      state = "done";
      t.clear(readyTimer);
      t.clearEvery(pollTimer);
      o.onDone(result);
    }
    function start() {
      readyTimer = t.set(() => {
        if (state !== "waiting") return;
        abort("timeout");
        finish({ result: "timeout" });
      }, o.readyMs || TIMEOUTS.ready);
      pollTimer = t.every(() => {
        if (o.win.closed) finish({ result: "closed" });
      }, TIMEOUTS.poll);
    }
    async function handle(event) {
      if (state !== "waiting") return false;
      const r = checkReply(event, o);
      if (!r) return false;
      if (r.step === "refuse") {
        finish({ result: "refused", reason: r.reason });
        return true;
      }
      state = "revealing";
      t.clear(readyTimer);
      let value;
      try {
        value = await o.reveal();
      } catch (error) {
        if (state !== "done") {
          abort("reveal-failed");
          finish({ result: "reveal-failed", error });
        }
        return true;
      }
      value = value == null ? "" : String(value);
      if (state === "done" || o.win.closed) {
        value = null;
        finish({ result: "closed" });
        return true;
      }
      if (!value || value.length > LIMITS.value) {
        const reason = value ? "too-long" : "empty";
        value = null;
        abort(reason);
        finish({ result: reason });
        return true;
      }
      post({ type: TYPE, v: VERSION, step: "secret", nonce: o.nonce, from: o.from, label, value });
      value = null; // nur so lange im Speicher wie nötig
      finish({ result: "sent" });
      return true;
    }
    return { start, handle, cancel: () => finish({ result: "closed" }), get state() { return state; } };
  }

  // pass-Seite ohne Browser: o = { nonce, from, expectedOrigin, allowedOrigins, opener, onSecret, onEnd, timers?, receiveMs? }.
  // start(permission): permission === true → „bereit“, sonst ein REFUSE_REASONS-Wort → „abgelehnt“.
  // onEnd(kind, reason): "refused" | "aborted" | "timeout" | "no-opener".
  function createReceiver(o) {
    const t = o.timers || defaultTimers();
    let state = "idle"; // idle → waiting → done
    let timer = null;
    const valid = !!o.expectedOrigin && Array.isArray(o.allowedOrigins) && o.allowedOrigins.indexOf(o.expectedOrigin) >= 0;
    function post(msg) {
      try {
        o.opener.postMessage(msg, o.expectedOrigin); // nie "*"
      } catch {
        /* Öffner weg – die Zeitgrenze beendet das Warten */
      }
    }
    function end(kind, reason) {
      if (state === "done") return;
      state = "done";
      t.clear(timer);
      if (o.onEnd) o.onEnd(kind, reason);
    }
    function start(permission) {
      if (state !== "idle") return;
      if (!valid || !o.opener || o.opener.closed) return end("no-opener");
      if (permission !== true) {
        const reason = REFUSE_REASONS.indexOf(permission) >= 0 ? permission : "unavailable";
        post({ type: TYPE, v: VERSION, step: "refuse", nonce: o.nonce, reason });
        return end("refused", reason);
      }
      state = "waiting";
      timer = t.set(() => end("timeout"), o.receiveMs || TIMEOUTS.receive);
      post({ type: TYPE, v: VERSION, step: "ready", nonce: o.nonce });
    }
    function handle(event) {
      if (state !== "waiting") return false;
      const r = checkOffer(event, o);
      if (!r) return false;
      if (r.step === "abort") {
        end("aborted", r.reason);
        return true;
      }
      state = "done";
      t.clear(timer);
      o.onSecret({ value: r.value, label: r.label, from: o.from });
      return true;
    }
    return { start, handle, get state() { return state; } };
  }

  // --- Browser ------------------------------------------------------------------------------------------------

  function stackOrigin(slug) {
    const s = root.stack;
    return s && typeof s.url === "function" ? originOf(s.url(slug)) : "";
  }
  function sourceName(from) {
    const s = root.stack;
    return s && typeof s.appName === "function" ? s.appName(from) : from;
  }

  const TEXT = {
    blocked: () => `${sourceName("pass")} ließ sich nicht öffnen: der Browser hat das neue Fenster blockiert. Erlaube Pop-ups für diese Seite und wähle „Per Einmal-Link teilen“ noch einmal. Es wurde nichts abgerufen.`,
    unavailable: () => `Die Übergabe an ${sourceName("pass")} ist hier nicht möglich. Es wurde nichts abgerufen.`,
    timeout: () => `${sourceName("pass")} hat sich nicht gemeldet. Zeigt das neue Fenster eine Anmeldung oder „kein Zugriff“, fehlt dir der Zugang zu ${sourceName("pass")} – frag deine Administration. Sonst das Fenster schließen und noch einmal versuchen. Es wurde nichts abgerufen.`,
    "no-permission": () => `In ${sourceName("pass")} fehlt dir das Recht, Einmal-Links zu erzeugen. Es wurde nichts abgerufen.`,
    "refused-unavailable": () => `${sourceName("pass")} konnte deine Rechte gerade nicht prüfen. Bitte gleich noch einmal versuchen. Es wurde nichts abgerufen.`,
    closed: () => `Übergabe abgebrochen: das Fenster von ${sourceName("pass")} wurde geschlossen.`,
    empty: () => "Bei diesem Zugang ist kein Passwort hinterlegt – es gibt nichts zu teilen.",
    "too-long": () => `Der Wert ist zu lang für einen Einmal-Link (höchstens ${LIMITS.value} Zeichen). Es wurde nichts übergeben.`,
    revealFailed: (err) => `${(err && err.message) || "Das Passwort konnte nicht abgerufen werden."} Es wurde nichts übergeben.`,
    sent: () => `An ${sourceName("pass")} übergeben – den Link erzeugst du dort.`,
  };

  function report(r) {
    const d = root.stackDialog;
    if (!d) return;
    switch (r.result) {
      case "sent":
        if (root.stackShell && typeof root.stackShell.toast === "function") root.stackShell.toast(TEXT.sent(), "ok");
        else d.notice(TEXT.sent());
        break;
      case "refused":
        d.error(r.reason === "no-permission" ? TEXT["no-permission"]() : TEXT["refused-unavailable"]());
        break;
      case "timeout": d.error(TEXT.timeout()); break;
      case "closed": d.notice(TEXT.closed()); break;
      case "empty": d.warn(TEXT.empty()); break;
      case "too-long": d.error(TEXT["too-long"]()); break;
      case "reveal-failed": d.error(TEXT.revealFailed(r.error)); break;
      default: break;
    }
  }

  // Muss SYNCHRON im Klick aufgerufen werden (sonst sperrt der Browser das Fenster). opts: { from, label, reveal }.
  function shareToPass(opts) {
    const o = opts || {};
    const dialog = root.stackDialog;
    const passOrigin = stackOrigin("pass");
    let nonce = "";
    try {
      nonce = makeNonce();
    } catch {
      nonce = "";
    }
    if (SOURCES.indexOf(o.from) < 0 || !passOrigin || !nonce || typeof o.reveal !== "function") {
      if (dialog) dialog.error(TEXT.unavailable());
      return Promise.resolve({ result: "unavailable" });
    }
    let win = null;
    try {
      // Bewusst OHNE „noopener“: pass braucht window.opener für die Rückmeldung. Fester Zielname "_blank",
      // window.name trägt nichts.
      win = root.open(passUrl(passOrigin, nonce, o.from), "_blank");
    } catch {
      win = null;
    }
    if (!win) {
      if (dialog) dialog.error(TEXT.blocked());
      return Promise.resolve({ result: "blocked" });
    }
    return new Promise((resolve) => {
      function onMessage(ev) {
        session.handle(ev);
      }
      const session = createOpenerSession({
        win, passOrigin, nonce, from: o.from, label: o.label, reveal: o.reveal,
        onDone: (r) => {
          root.removeEventListener("message", onMessage);
          report(r);
          resolve({ result: r.result });
        },
      });
      root.addEventListener("message", onMessage);
      session.start();
    });
  }

  // pass: Übergabe aus der Adresse lesen, Adresse säubern, auf genau eine Nachricht warten. Ohne Übergabe: null.
  // opts: { checkPermission: () => Promise<true|"no-permission"|"unavailable">, onWaiting(fromName),
  //         onSecret({ value, label, from, fromName }), onEnd(kind, reason, fromName) }
  function receive(opts) {
    const o = opts || {};
    const loc = root.location;
    const hash = loc ? loc.hash : "";
    const ticket = readTicket(hash);
    const cleaned = hashWithoutTicket(hash);
    if (cleaned !== hash && root.history && typeof root.history.replaceState === "function") {
      root.history.replaceState(root.history.state, "", cleaned || loc.pathname + loc.search);
    }
    if (!ticket) return null;
    const fromName = sourceName(ticket.from);
    function cutOpener() {
      root.removeEventListener("message", onMessage);
      try {
        root.opener = null; // keine Verbindung zurück, sobald die eine Übergabe vorbei ist
      } catch {
        /* nur lesbar in manchen Umgebungen */
      }
    }
    function onMessage(ev) {
      rec.handle(ev);
    }
    const rec = createReceiver({
      nonce: ticket.nonce,
      from: ticket.from,
      expectedOrigin: stackOrigin(ticket.from),
      allowedOrigins: SOURCES.map(stackOrigin).filter(Boolean),
      opener: root.opener,
      onSecret: (s) => {
        cutOpener();
        if (o.onSecret) o.onSecret({ value: s.value, label: s.label, from: s.from, fromName });
      },
      onEnd: (kind, reason) => {
        cutOpener();
        if (o.onEnd) o.onEnd(kind, reason, fromName);
      },
    });
    root.addEventListener("message", onMessage);
    if (o.onWaiting) o.onWaiting(fromName);
    Promise.resolve()
      .then(() => (typeof o.checkPermission === "function" ? o.checkPermission() : true))
      .then((p) => rec.start(p), () => rec.start("unavailable"));
    return rec;
  }

  // Darf der Nutzer pass öffnen? Quelle wie das Werkzeugmenü: /api/console/nav (modules[].allowed). Einmal je
  // Seite; ohne Antwort (statischer Modus) bleibt es „unbekannt“ (null) – dann sagt pass bzw. die Anmeldung es.
  let navState = null; // null = unbekannt
  let navPromise = null;
  function passAvailable() {
    if (!navPromise) {
      navPromise = (typeof fetch === "function" ? fetch("/api/console/nav", { cache: "no-store", credentials: "same-origin" }) : Promise.reject(new Error("kein fetch")))
        .then((r) => (r.ok ? r.json() : null))
        .then((nav) => {
          const m = nav && Array.isArray(nav.modules) ? nav.modules.find((x) => x && x.slug === "pass") : null;
          navState = m ? m.allowed !== false : null;
          return navState;
        })
        .catch(() => null);
    }
    return navPromise;
  }
  function passAllowedNow() {
    if (!navPromise) passAvailable();
    return navState;
  }

  const api = {
    TYPE, VERSION, SOURCES, LIMITS, TIMEOUTS, REFUSE_REASONS, ABORT_REASONS,
    makeNonce, originOf, passUrl, readTicket, hashWithoutTicket, checkReply, checkOffer,
    createOpenerSession, createReceiver, shareToPass, receive, passAvailable, passAllowedNow, TEXT,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandover = Object.freeze(api);
})(typeof window !== "undefined" ? window : globalThis);
