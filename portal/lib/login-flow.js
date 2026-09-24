// Verarbeitung EINER Login-Anfrage, Spec §2.1-§2.3 -- läuft immer NACH der 202-Antwort an den
// Browser (server.js ruft requestLogin() über setImmediate auf, ohne auf sie zu warten), damit
// Kandidatensuche/Mailversand nie einen Laufzeitunterschied zwischen bekannter und unbekannter
// Adresse verraten. Wirft nie -- ein Fehler hier darf höchstens bedeuten "keine Mail", nie einen
// Absturz oder eine sichtbare Fehlermeldung.
"use strict";
const { emailHash, normalizeEmail, randomToken, sha256Hex } = require("./tokens");
const customersClient = require("./customers-client");
const stackMail = require("./stack-mail");
const { loginMail } = require("./mail-content");
const RL = require("./ratelimit");

const TOKEN_TTL_MS = 15 * 60 * 1000;

const LIMITS_IP = [{ windowMs: 15 * 60 * 1000, limit: 10 }];
const LIMITS_EMAIL = [
  { windowMs: 15 * 60 * 1000, limit: 3 },
  { windowMs: 24 * 60 * 60 * 1000, limit: 10 },
];
const LIMITS_GLOBAL = [{ windowMs: 60 * 60 * 1000, limit: 200 }];
// Der Schutzschalter selbst darf nicht in jeder Minute erneut eine Mail an die Admins schicken.
const LIMITS_GLOBAL_NOTIFY = [{ windowMs: 60 * 60 * 1000, limit: 1 }];

async function requestLogin(db, { email, ip, brandName, publicBaseUrl, notifyFn, log = console }, now = Date.now()) {
  try {
    const normalized = normalizeEmail(email);
    if (!normalized || !normalized.includes("@") || normalized.length > 254) return;

    if (ip && !RL.allow(db, `login-ip:${ip}`, LIMITS_IP, now)) return;

    const eHash = emailHash(normalized);
    if (!RL.allow(db, `login-email:${eHash}`, LIMITS_EMAIL, now)) return;

    if (!RL.allow(db, "login-global", LIMITS_GLOBAL, now)) {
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

    const mail = loginMail({ brandName, publicBaseUrl, links });
    const sent = await stackMail.sendMail({ app: "portal", to: [normalized], subject: mail.subject, text: mail.text });
    if (!sent.ok) log.warn("portal: Anmeldemail nicht versendet:", sent.reason);
  } catch (err) {
    log.error("portal: Login-Verarbeitung fehlgeschlagen:", err && err.message);
  }
}

module.exports = { requestLogin, TOKEN_TTL_MS };
