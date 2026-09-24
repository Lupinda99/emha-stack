// Verarbeitung EINER Login-Anfrage, Spec §2.1-§2.3 -- läuft immer NACH der 202-Antwort an den
// Browser (server.js ruft requestLogin() über setImmediate auf, ohne auf sie zu warten), damit
// Kandidatensuche/Mailversand nie einen Laufzeitunterschied zwischen bekannter und unbekannter
// Adresse verraten. Wirft nie -- ein Fehler hier darf höchstens bedeuten "keine Mail", nie einen
// Absturz oder eine sichtbare Fehlermeldung.
"use strict";
const { emailHash, normalizeEmail, randomToken, sha256Hex } = require("./tokens");
const customersClient = require("./customers-client");
const loginMailClient = require("./login-mail-client");
const { bucketIp } = require("./net");
const RL = require("./ratelimit");

const TOKEN_TTL_MS = 15 * 60 * 1000;

const LIMITS_IP = [{ windowMs: 15 * 60 * 1000, limit: 10 }];
const LIMITS_EMAIL = [
  { windowMs: 15 * 60 * 1000, limit: 3 },
  { windowMs: 24 * 60 * 60 * 1000, limit: 10 },
];
// Review 2026-09-24, Befund 4: das globale Fenster darf nur tatsächlich VERSENDETE Mails zählen --
// vorher zählte jeder Anmeldeversuch, egal ob die Adresse überhaupt existierte, also konnte jeder
// unbekannte Wert genauso den Schutzschalter auslösen wie ein echter Massenversand. `peek()` prüft
// deshalb nur (verbraucht nichts), das eigentliche Verbrauchen (`RL.allow`) passiert erst, nachdem
// eine Mail wirklich rausgegangen ist -- pro tatsächlich verschickter Mail, nicht pro Anfrage.
const LIMIT_GLOBAL = { windowMs: 60 * 60 * 1000, limit: 200 };
// Der Schutzschalter selbst darf nicht in jeder Minute erneut eine Mail an die Admins schicken.
const LIMITS_GLOBAL_NOTIFY = [{ windowMs: 60 * 60 * 1000, limit: 1 }];

async function requestLogin(db, { email, ip, publicBaseUrl, notifyFn, log = console }, now = Date.now()) {
  try {
    const normalized = normalizeEmail(email);
    if (!normalized || !normalized.includes("@") || normalized.length > 254) return;

    // Review 2026-09-24, Befund 4: IPv6 auf /64 zusammenfassen (siehe lib/net.js) -- sonst
    // umgeht ein Provider-Netz die Bremse einfach mit der nächsten Adresse desselben /64.
    const ipKey = ip ? bucketIp(ip) : null;
    if (ipKey && !RL.allow(db, `login-ip:${ipKey}`, LIMITS_IP, now)) return;

    const eHash = emailHash(normalized);
    if (!RL.allow(db, `login-email:${eHash}`, LIMITS_EMAIL, now)) return;

    // Nur PRÜFEN (nicht verbrauchen) -- ob überhaupt noch Luft im globalen Fenster ist, bevor
    // Kandidatensuche und Tokenerzeugung überhaupt anlaufen.
    if (!RL.peek(db, "login-global", LIMIT_GLOBAL, now)) {
      if (notifyFn && RL.allow(db, "login-global-notify", LIMITS_GLOBAL_NOTIFY, now)) {
        await notifyFn().catch((err) => log.warn("portal: Hinweis an admins fehlgeschlagen:", err && err.message));
      }
      return;
    }

    const candidates = await customersClient.loginCandidates(normalized);
    if (!candidates.length) return;

    const links = [];
    for (const c of candidates) {
      if (!c || !c.contactId || !c.customerId) continue;
      // "nur der jüngste gilt": alle noch gültigen Token dieses Kontakts werden entwertet, bevor
      // der neue entsteht.
      db.prepare("UPDATE login_tokens SET used_at = ? WHERE contact_id = ? AND used_at IS NULL").run(now, c.contactId);
      const token = randomToken();
      db.prepare(
        `INSERT INTO login_tokens (hash, contact_id, customer_id, email_hash, created_at, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`
      ).run(sha256Hex(token), c.contactId, c.customerId, eHash, now, now + TOKEN_TTL_MS);
      links.push({ customerName: c.customerName || "Ihr Zugang", token });
    }
    if (!links.length) return;

    // Ein Kontakt mit Zugang zu mehreren Kunden bekommt mehrere separate Mails (Befund 3: settings
    // baut Betreff/Text selbst und nimmt dafür nur {to, link} entgegen, kein Feld für mehrere
    // Links). Jede tatsächlich erfolgreich verschickte Mail verbraucht EIN Stück vom globalen
    // Fenster -- erst nach dem Versand, nie vorher.
    for (const l of links) {
      if (!RL.peek(db, "login-global", LIMIT_GLOBAL, now)) break;
      const link = `${publicBaseUrl}/anmelden#t=${l.token}`;
      const sent = await loginMailClient.sendLoginMail({ to: normalized, link });
      if (sent.ok) {
        RL.allow(db, "login-global", [LIMIT_GLOBAL], now);
      } else {
        log.warn("portal: Anmeldemail nicht versendet:", sent.reason);
      }
    }
  } catch (err) {
    log.error("portal: Login-Verarbeitung fehlgeschlagen:", err && err.message);
  }
}

module.exports = { requestLogin, TOKEN_TTL_MS };
