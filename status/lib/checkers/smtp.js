// Mailserver-Checker: Banner + EHLO + STARTTLS-Zertifikat + PTR.
// Vertrag wie alle Checker (siehe Kopf von lib/checkers.js): liefert { up, latencyMs, detail, meta }
// und wirft nie. Nur Node-Builtins + ../ssrf, damit `node --test` ohne node_modules läuft.
const net = require("net");
const tls = require("tls");
const dns = require("dns").promises;
const { resolveGuardedTarget, BlockedTargetError } = require("../ssrf");

const DEFAULT_PORT = 25;
const IMPLICIT_TLS_PORT = 465;
const DEFAULT_HELO = "status-check.invalid";
// Ein Mailserver darf uns nicht unbegrenzt volltexten: Banner und EHLO-Liste sind normalerweise
// weit unter 1 KB, alles jenseits von 16 KB ist kaputt oder feindlich.
const MAX_RESPONSE_BYTES = 16 * 1024;
const PTR_TIMEOUT_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BANNER_CHARS = 120;
const MAX_EXTENSIONS = 30;

// Standard-Abhängigkeiten. Tests injizieren Teilmengen davon; alles, was nicht übergeben wird,
// kommt von hier.
const DEFAULT_DEPS = {
  resolveTarget: resolveGuardedTarget,
  connect: net.connect,
  tlsConnect: tls.connect,
  // dns.promises-Methoden hängen an einem Resolver-Objekt und vertragen keinen losen Verweis.
  reverse: (ip) => dns.reverse(ip),
};

function clamp(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function smtpError(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function truncate(text, max) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// EHLO-Namen gehen unverändert auf die Leitung — ohne diese Prüfung könnte ein Admin mit einem
// CRLF im Namen zusätzliche SMTP-Kommandos einschleusen.
function safeHelo(name) {
  const candidate = String(name || "").trim();
  return /^[A-Za-z0-9._-]{1,255}$/.test(candidate) ? candidate : DEFAULT_HELO;
}

// Wartet auf ein Event oder bricht nach timeoutMs ab. Fehler-Events werden mit durchgereicht,
// damit ein ECONNREFUSED nicht erst in den Timeout läuft.
function waitFor(emitter, event, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    timer = setTimeout(() => done(smtpError("ETIMEOUTSMTP")), timeoutMs);
    emitter.once(event, () => done(null));
    emitter.once("error", (err) => done(err));
  });
}

// Zieht die erste vollständige SMTP-Antwort aus dem Puffer. Mehrzeilige Antworten markieren jede
// Zeile außer der letzten mit "250-" statt "250 " — erst die Zeile mit Leerzeichen (oder ganz ohne
// Text) schließt die Antwort ab.
function takeReply(state) {
  const lines = [];
  let index = 0;
  for (;;) {
    const nl = state.buffer.indexOf("\n", index);
    if (nl === -1) return null;
    const line = state.buffer.slice(index, nl).replace(/\r$/, "");
    index = nl + 1;
    const m = /^(\d{3})([ -]?)(.*)$/.exec(line);
    if (!m) {
      // Keine SMTP-Antwort: als Code 0 durchreichen, damit der Aufrufer „unerwartet“ melden kann.
      state.buffer = state.buffer.slice(index);
      return { code: 0, lines: [line], raw: line };
    }
    lines.push(m[3]);
    if (m[2] !== "-") {
      state.buffer = state.buffer.slice(index);
      return { code: Number(m[1]), lines, raw: `${m[1]} ${lines.join(" ")}`.trim() };
    }
  }
}

function createReplyReader(socket) {
  const state = { buffer: "", failure: null, pending: null };

  const settle = () => {
    if (!state.pending) return;
    const reply = takeReply(state);
    if (reply) {
      const p = state.pending;
      state.pending = null;
      p.resolve(reply);
      return;
    }
    if (state.failure) {
      const p = state.pending;
      state.pending = null;
      p.reject(state.failure);
    }
  };

  const fail = (err) => {
    if (!state.failure) state.failure = err;
    settle();
  };

  const onData = (chunk) => {
    state.buffer += chunk.toString("utf8");
    if (state.buffer.length > MAX_RESPONSE_BYTES) fail(smtpError("EOVERSIZE"));
    else settle();
  };
  const onError = (err) => fail(err && err.code ? err : smtpError("ESOCKET"));
  const onClose = () => fail(smtpError("ECLOSED"));

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);
  socket.on("end", onClose);

  return {
    read(timeoutMs) {
      return new Promise((resolve, reject) => {
        const reply = takeReply(state);
        if (reply) return resolve(reply);
        if (state.failure) return reject(state.failure);
        let timer = null;
        const entry = {
          resolve: (value) => { clearTimeout(timer); resolve(value); },
          reject: (err) => { clearTimeout(timer); reject(err); },
        };
        timer = setTimeout(() => {
          if (state.pending === entry) {
            state.pending = null;
            reject(smtpError("ETIMEOUTSMTP"));
          }
        }, timeoutMs);
        state.pending = entry;
      });
    },
    // Vor der TLS-Hochstufung müssen unsere Datenleser weg, sonst liest dieser Reader am
    // TLS-Handshake mit. Der Fehler-Listener bleibt bewusst hängen, damit ein
    // später auftretendes 'error' nicht als unbehandeltes Event den Prozess beendet. Was nach dem
    // "220 Go ahead" noch im Klartextpuffer liegt, wird verworfen (pipelined injection).
    detach() {
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("end", onClose);
      state.buffer = "";
    },
  };
}

// PTR ist ein Nice-to-have: ein fehlender Reverse-Eintrag ist eine Warnung, kein Ausfall, deshalb
// eigener kurzer Timeout und Fehler → null.
async function lookupPtr(reverse, ip) {
  try {
    const names = await Promise.race([
      reverse(ip),
      new Promise((_, rej) => setTimeout(() => rej(smtpError("ETIMEOUTSMTP")), PTR_TIMEOUT_MS)),
    ]);
    if (!Array.isArray(names) || names.length === 0) return null;
    return names.map((n) => String(n).replace(/\.$/, "").toLowerCase()).slice(0, 5);
  } catch {
    return null;
  }
}

function certDays(cert) {
  if (!cert || !cert.valid_to) return { tlsValidTo: null, tlsDaysRemaining: null };
  const validTo = new Date(cert.valid_to).getTime();
  if (!Number.isFinite(validTo)) return { tlsValidTo: null, tlsDaysRemaining: null };
  return { tlsValidTo: cert.valid_to, tlsDaysRemaining: Math.round((validTo - Date.now()) / DAY_MS) };
}

function readPeerCertificate(socket) {
  if (!socket || typeof socket.getPeerCertificate !== "function") return null;
  try {
    return socket.getPeerCertificate();
  } catch {
    return null;
  }
}

async function checkSmtp(target, config = {}, deps = {}) {
  const { resolveTarget, connect, tlsConnect, reverse } = { ...DEFAULT_DEPS, ...deps };
  const startedAt = Date.now();

  const raw = String(target == null ? "" : target).trim();
  const [hostPart, portPart] = raw.split(":");
  // Das Ziel gewinnt: wer `mail.kunde.de:2525` einträgt, meint 2525. `config.port` ist nur noch
  // der Rückfall für Ziele ohne Portangabe — vorher überschrieb er die Eingabe stillschweigend.
  const port = Number(portPart || config.port || DEFAULT_PORT);
  if (!hostPart || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { up: false, latencyMs: null, detail: "Ungültiges Ziel (host[:port])", meta: null };
  }

  let ip;
  try {
    ip = await resolveTarget(hostPart);
  } catch (err) {
    if (err instanceof BlockedTargetError || (err && err.code === "EBLOCKEDTARGET")) {
      return { up: false, latencyMs: null, detail: err.message, meta: null };
    }
    return { up: false, latencyMs: null, detail: "Ziel nicht auflösbar", meta: null };
  }

  const timeoutMs = clamp(config.timeoutMs, 8000, 1000, 15000);
  const tlsWarnDays = clamp(config.tlsWarnDays, 21, 1, 365);
  // Ein Budget für den gesamten Dialog, nicht je Schritt — sonst kann ein Server, der jede Antwort
  // knapp unter dem Timeout schickt, den Check beliebig lange am Leben halten.
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(deadline - Date.now(), 1);
  const implicitTls = port === IMPLICIT_TLS_PORT;

  let socket = null;
  let tlsSocket = null;
  let reader = null;
  try {
    socket = implicitTls
      ? tlsConnect({ host: ip, port, servername: hostPart, rejectUnauthorized: false })
      : connect({ host: ip, port });
    socket.on("error", () => {});
    await waitFor(socket, implicitTls ? "secureConnect" : "connect", remaining());

    reader = createReplyReader(socket);
    const banner = await reader.read(remaining());
    const latencyMs = Date.now() - startedAt;
    if (banner.code !== 220) {
      return { up: false, latencyMs, detail: `Unerwartete Begrüßung: ${truncate(banner.raw, 80)}`, meta: null };
    }

    socket.write(`EHLO ${safeHelo(config.heloName)}\r\n`);
    const ehlo = await reader.read(remaining());
    if (ehlo.code !== 250) {
      return { up: false, latencyMs, detail: `EHLO abgelehnt: ${truncate(ehlo.raw, 80)}`, meta: null };
    }
    // Erste Zeile ist die Begrüßung des Servers, alle weiteren sind Erweiterungen.
    const extensions = ehlo.lines
      .slice(1)
      .map((line) => {
        const parts = String(line).trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return "";
        return [parts[0].toUpperCase(), ...parts.slice(1)].join(" ");
      })
      .filter(Boolean)
      .slice(0, MAX_EXTENSIONS);
    const offersStarttls = extensions.some((e) => /^STARTTLS\b/.test(e));

    // starttls: true = angeboten, false = nicht angeboten bzw. abgelehnt, null = impliziter
    // TLS-Port, die Frage stellt sich dort nicht.
    let starttls = implicitTls ? null : offersStarttls;
    let starttlsRefused = false;
    let cert = null;

    if (implicitTls) {
      cert = readPeerCertificate(socket);
    } else if (offersStarttls && config.starttls !== false) {
      socket.write("STARTTLS\r\n");
      const ready = await reader.read(remaining());
      if (ready.code === 220) {
        reader.detach();
        // Hochstufung auf demselben Socket: die Verbindung zeigt weiterhin auf die geprüfte IP,
        // SNI bekommt den eingegebenen Hostnamen. rejectUnauthorized:false, weil wir das Zertifikat
        // bewerten und nicht dem Mailserver das Vertrauen aufkündigen wollen.
        tlsSocket = tlsConnect({ socket, servername: hostPart, rejectUnauthorized: false });
        tlsSocket.on("error", () => {});
        await waitFor(tlsSocket, "secureConnect", remaining());
        cert = readPeerCertificate(tlsSocket);
      } else {
        starttls = false;
        starttlsRefused = true;
      }
    }

    // QUIT ist Höflichkeit, keine Bedingung: nicht auf die 221 warten, das Ergebnis steht fest.
    try {
      (tlsSocket || socket).write("QUIT\r\n");
    } catch {
      /* Socket schon zu — egal, wir sind fertig. */
    }

    const { tlsValidTo, tlsDaysRemaining } = certDays(cert);
    const ptr = await lookupPtr(reverse, ip);

    const certWarn = tlsDaysRemaining !== null && tlsDaysRemaining <= tlsWarnDays;
    const noTls = starttls === false;
    // requirePtr: false für Cloud-Mailer, deren Eingangsserver bewusst keinen Reverse-Eintrag
    // tragen — der fehlende PTR bleibt im Detailtext sichtbar, löst aber keine Dauerwarnung aus.
    const noPtr = ptr === null && config.requirePtr !== false;
    const warn = noTls || certWarn || noPtr;

    const parts = ["220 ok"];
    if (implicitTls) parts.push("implizites TLS");
    else if (starttlsRefused) parts.push("STARTTLS abgelehnt");
    else if (!offersStarttls) parts.push("kein STARTTLS angeboten");
    else if (tlsSocket) parts.push("STARTTLS");
    else parts.push("STARTTLS angeboten");
    if (tlsDaysRemaining !== null) {
      parts.push(tlsDaysRemaining > 0 ? `Zertifikat noch ${tlsDaysRemaining} Tage` : `Zertifikat abgelaufen seit ${Math.abs(tlsDaysRemaining)} Tagen`);
    }
    parts.push(ptr ? `PTR ${ptr[0]}` : "kein PTR");
    parts.push(`${latencyMs} ms`);

    return {
      up: true,
      latencyMs,
      detail: parts.join(" · "),
      meta: {
        banner: truncate(banner.raw, MAX_BANNER_CHARS),
        extensions,
        starttls,
        tlsDaysRemaining,
        tlsValidTo,
        ptr,
        warn,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const code = err && err.code;
    if (code === "ETIMEOUTSMTP" || code === "ETIMEDOUT") return { up: false, latencyMs, detail: "Zeitüberschreitung", meta: null };
    if (code === "EOVERSIZE") return { up: false, latencyMs, detail: "Unerwartet große Antwort", meta: null };
    if (code === "ECLOSED") return { up: false, latencyMs, detail: "Verbindung vom Server geschlossen", meta: null };
    return { up: false, latencyMs, detail: `Port ${port} nicht erreichbar`, meta: null };
  } finally {
    // Sockets in jedem Fall abräumen, auch auf dem Erfolgspfad — ein offener Socket hält den
    // Scheduler-Prozess am Leben und der Mailserver zählt eine hängende Session.
    if (reader) reader.detach();
    try { if (tlsSocket) tlsSocket.destroy(); } catch { /* egal */ }
    try { if (socket) socket.destroy(); } catch { /* egal */ }
  }
}

module.exports = { checkSmtp, DEFAULT_HELO };
