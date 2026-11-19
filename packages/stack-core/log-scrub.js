// Log-Wächter (Paket secret-hygiene, 2026-10-01): hält Geheimnisse aus dem Container-Log.
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/log-scrub") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
// Jede App mit server.js lädt sie in der ersten Zeile (Wächter scripts/test/log-scrub-env.test.js).
//
// Einbindung: ERSTE Zeile jeder server.js, vor allen anderen require():
//   require("./lib/log-scrub").install();
// (in Dateien mit "use strict" steht die Direktive davor in derselben Zeile).
//
// Was ersetzt wird (durch „[entfernt]"):
//   - Werte aller Umgebungsvariablen, deren Name ein Geheimnis bezeichnet (…_SECRET, …_KEY, …_PASS,
//     …_PASSWORD, …_TOKEN, auch mittendrin wie SERVICE_KEY_DOKU / CUSTOMERS_SECRET_TICKETS, dazu
//     PGPASSWORD und …_KEYS_RETIRED-Listen), sofern mindestens 12 Zeichen lang; Kennwörter in
//     URL-Werten (scheme://user:kennwort@host) jeder Variable.
//   - Werte der Kopfzeilen Authorization, Proxy-Authorization, X-Service-Token, X-Internal-Auth,
//     X-Console-Auth, X-Portal-Context, Cookie, Set-Cookie — als Text, util.inspect-Ausgabe oder JSON.
//   - „Bearer <wert>" und Dienst-Tokens (v1.<payload>.<signatur>, lib/service-auth.js) überall.
//   - mit register(wert) zur Laufzeit bekannt gemachte Geheimnisse (z. B. aus der DB entschlüsselt).
//
// Umhüllt console.log/info/warn/error/debug/trace. Ein Aufruf ohne Fund geht mit denselben
// Argumenten an das Original (keine Verhaltensänderung); mit Fund wird der fertig formatierte Text
// (util.format, wie console selbst) bereinigt ausgegeben. Nur node:util, keine Abhängigkeiten.
"use strict";

const util = require("node:util");

const REDACTED = "[entfernt]";
const MIN_LEN = 12;
const METHODS = ["log", "info", "warn", "error", "debug", "trace"];
const MARK = Symbol.for("stack.log-scrub.installed");

// Name bezeichnet ein Geheimnis: Segment SECRET/KEY/KEYS/PASS/PASSWORD/TOKEN (…_KEY, SERVICE_KEY_DOKU,
// DOKU_ENCRYPTION_KEYS_RETIRED) oder Endung PASSWORD/SECRET/TOKEN ohne Unterstrich (PGPASSWORD).
// SERVICE_PUBKEYS (öffentliche Schlüssel) fällt bewusst nicht darunter.
const SECRET_NAME_RE = /(^|_)(SECRET|KEY|KEYS|PASS|PASSWORD|TOKEN)(_|$)|(PASSWORD|SECRET|TOKEN)$/i;
const URL_CREDENTIAL_RE = /^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:([^@\s]+)@/i;
const HEADER_NAMES = "proxy-authorization|authorization|x-service-token|x-internal-auth|x-console-auth|x-portal-context|set-cookie|cookie";
// <name>[quote]: <wert> — Wert in Anführungszeichen bis zum passenden Zeichen, sonst bis Zeilenende,
// Komma oder schließender Klammer.
const HEADER_RE = new RegExp(`(\\b(?:${HEADER_NAMES})\\b["']?\\s*[:=]\\s*)(?:(["'])((?:\\\\.|(?!\\2)[^\\\\\\r\\n])*)\\2|([^\\r\\n,}]+))`, "gi");
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g;
const SERVICE_TOKEN_RE = /\bv1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{40,}/g;

function isSecretName(name) {
  return SECRET_NAME_RE.test(String(name || ""));
}

function addValue(set, value) {
  const v = String(value == null ? "" : value).trim();
  if (v.length >= MIN_LEN) set.add(v);
}

// Werte, die nie im Log stehen dürfen, aus einer Umgebung (Standard process.env).
function secretValues(env = process.env) {
  const out = new Set();
  for (const [name, raw] of Object.entries(env || {})) {
    if (typeof raw !== "string" || !raw) continue;
    const url = URL_CREDENTIAL_RE.exec(raw.trim());
    if (url) {
      addValue(out, url[1]);
      try {
        addValue(out, decodeURIComponent(url[1]));
      } catch {
        // kein gültiges Prozent-Encoding — der Rohwert ist schon erfasst
      }
    }
    if (!isSecretName(name)) continue;
    addValue(out, raw);
    // Listen früherer Schlüssel: „etikett:wert,wert,…" (DOKU_/SETTINGS_ENCRYPTION_KEYS_RETIRED).
    if (raw.includes(",") || raw.includes(":")) {
      for (const part of raw.split(",")) {
        addValue(out, part);
        const i = part.indexOf(":");
        if (i > 0) addValue(out, part.slice(i + 1));
      }
    }
  }
  return [...out];
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function createScrubber(env = process.env) {
  const values = new Set(secretValues(env));
  let valueRe = null;
  function rebuild() {
    const list = [...values].sort((a, b) => b.length - a.length).map(escapeRe);
    valueRe = list.length ? new RegExp(list.join("|"), "g") : null;
  }
  rebuild();

  function scrub(text) {
    let s = String(text);
    if (valueRe) s = s.replace(valueRe, REDACTED);
    s = s.replace(HEADER_RE, (m, head, quote, quoted, bare) => (quote ? `${head}${quote}${REDACTED}${quote}` : `${head}${REDACTED}`));
    s = s.replace(BEARER_RE, (m, scheme) => `${scheme} ${REDACTED}`);
    s = s.replace(SERVICE_TOKEN_RE, REDACTED);
    return s;
  }

  function register(value) {
    const before = values.size;
    addValue(values, value);
    if (values.size !== before) rebuild();
  }

  return { scrub, register, size: () => values.size };
}

let active = createScrubber({});

// Umhüllt die console-Methoden von `target` (Standard: globales console). true = neu installiert.
function install({ env = process.env, target = console } = {}) {
  if (!target || target[MARK]) return false;
  const scrubber = createScrubber(env);
  if (target === console) active = scrubber;
  for (const method of METHODS) {
    const original = target[method];
    if (typeof original !== "function") continue;
    target[method] = function scrubbedConsole(...args) {
      let text;
      try {
        text = util.format(...args);
      } catch {
        return original.apply(this, args);
      }
      const clean = scrubber.scrub(text);
      if (clean === text) return original.apply(this, args);
      return original.call(this, clean);
    };
  }
  Object.defineProperty(target, MARK, { value: scrubber, enumerable: false });
  return true;
}

// Für Stellen, die selbst Text ins Log oder in Antworten schreiben (z. B. Fehlermeldungen Dritter).
function scrub(text) {
  return active.scrub(text);
}

// Ein zur Laufzeit bekanntes Geheimnis (mind. 12 Zeichen) ab jetzt ebenfalls entfernen.
function register(value) {
  active.register(value);
}

module.exports = { install, scrub, register, secretValues, createScrubber, isSecretName, REDACTED, MIN_LEN };
