// Verarbeitung EINER Login-Anfrage, Spec §2.1-§2.3 -- läuft immer NACH der 202-Antwort an den
// Browser (server.js ruft requestLogin() über setImmediate auf, ohne auf sie zu warten), damit
// Kandidatensuche/Mailversand nie einen Laufzeitunterschied zwischen bekannter und unbekannter
// Adresse verraten. Wirft nie -- ein Fehler hier darf höchstens bedeuten "keine Mail", nie einen
// Absturz oder eine sichtbare Fehlermeldung.
"use strict";
const crypto = require("crypto");
const { emailHash, normalizeEmail, randomToken, sha256Hex } = require("./tokens");
const customersClient = require("./customers-client");
const loginMailClient = require("./login-mail-client");
const { bucketIp } = require("./net");
const RL = require("./ratelimit");

const TOKEN_TTL_MS = 15 * 60 * 1000;

const LIMITS_IP = [{ windowMs: 15 * 60 * 1000, limit: 10 }];
const LIMITS_NET24 = [{ windowMs: 15 * 60 * 1000, limit: 40 }];

// "a.b.c.d" -> "a.b.c.0/24"; null für alles, was keine IPv4-Adresse ist (IPv6 fasst bucketIp()
// schon auf /64 zusammen). Auch eine IPv4-in-IPv6-Adresse ("::ffff:a.b.c.d") zählt als IPv4.
function ipv4Net24(ip) {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i.exec(String(ip || ""));
  return m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : null;
}
const LIMITS_EMAIL = [
  { windowMs: 15 * 60 * 1000, limit: 3 },
  { windowMs: 24 * 60 * 60 * 1000, limit: 10 },
];
// Audit E9 (2026-12-02): das Adressbudget oben gilt je ANFRAGENDEM (Netz /24 bzw. IPv6 /64), nicht
// je Adresse allein — sonst sperrte ein Fremder mit zehn Anfragen am Tag den Kontakt aus. Über alle
// Anfragenden hinweg bleibt eine weichere Grenze, damit niemand das Postfach des Kontakts flutet.
const LIMITS_EMAIL_TOTAL = [{ windowMs: 24 * 60 * 60 * 1000, limit: 30 }];

// Schlüssel des Anfragenden für das Adressbudget: das Netz, nicht die frei wählbare Browser-Nonce.
function requesterKey(ip) {
  return (ip && (ipv4Net24(ip) || bucketIp(ip))) || "ohne-ip";
}
// Review 2026-09-24, Befund 4: das globale Fenster darf nur tatsächlich VERSENDETE Mails zählen --
// vorher zählte jeder Anmeldeversuch, egal ob die Adresse überhaupt existierte, also konnte jeder
// unbekannte Wert genauso den Schutzschalter auslösen wie ein echter Massenversand. `peek()` prüft
// deshalb nur (verbraucht nichts), das eigentliche Verbrauchen (`RL.allow`) passiert erst, nachdem
// eine Mail wirklich rausgegangen ist -- pro tatsächlich verschickter Mail, nicht pro Anfrage.
const LIMIT_GLOBAL = { windowMs: 60 * 60 * 1000, limit: 200 };
// Der Schutzschalter selbst darf nicht in jeder Minute erneut eine Mail an die Admins schicken.
const LIMITS_GLOBAL_NOTIFY = [{ windowMs: 60 * 60 * 1000, limit: 1 }];

// 6 Ziffern, gleichverteilt (crypto.randomInt), führende Nullen bleiben.
function loginCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}
// Hash des Codes, an genau diesen Token gebunden: derselbe Code an einem anderen Token passt nicht.
function codeHash(tokenHash, code) {
  return sha256Hex(`${tokenHash}:${code}`);
}

// `browserHash` (Re-Audit R2, R-P1): SHA-256 der Browser-Nonce aus POST /api/login — der Link
// gilt dann nur in diesem Browser (lib/redeem.js).
async function requestLogin(db, { email, ip, publicBaseUrl, notifyFn, browserHash = null, log = console }, now = Date.now()) {
  try {
    const normalized = normalizeEmail(email);
    if (!normalized || !normalized.includes("@") || normalized.length > 254) return;

    // Review 2026-09-24, Befund 4: IPv6 auf /64 zusammenfassen (siehe lib/net.js) -- sonst
    // umgeht ein Provider-Netz die Bremse einfach mit der nächsten Adresse desselben /64.
    const ipKey = ip ? bucketIp(ip) : null;
    if (ipKey && !RL.allow(db, `login-ip:${ipKey}`, LIMITS_IP, now)) return;
    // Tiefe-Audit A4 (portal, Befund 5): IPv4 zusätzlich je /24 -- wer aus einem Netz rotiert,
    // umgeht die Bremse je Adresse sonst beliebig oft.
    const net24 = ip ? ipv4Net24(ip) : null;
    if (net24 && !RL.allow(db, `login-net:${net24}`, LIMITS_NET24, now)) return;

    // Befund 5: der Adress-Bucket wird nur noch GEPRÜFT und erst bei einem echten Kandidaten
    // gebucht -- Anfragen für unbekannte Adressen verbrauchen damit nichts mehr.
    const eHash = emailHash(normalized);
    const emailBucket = `login-email:${eHash}:${sha256Hex(requesterKey(ip)).slice(0, 16)}`;
    if (!RL.peekAll(db, emailBucket, LIMITS_EMAIL, now)) return;
    if (!RL.peekAll(db, `login-email-total:${eHash}`, LIMITS_EMAIL_TOTAL, now)) return;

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
    if (!RL.allow(db, emailBucket, LIMITS_EMAIL, now)) return;
    if (!RL.allow(db, `login-email-total:${eHash}`, LIMITS_EMAIL_TOTAL, now)) return;

    const links = [];
    for (const c of candidates) {
      if (!c || !c.contactId || !c.customerId) continue;
      // "nur der jüngste gilt" — je Browser (Audit E9): entwertet werden die offenen Token dieses
      // Kontakts aus DEMSELBEN Browser (gleiche Nonce; ohne Nonce: die ungebundenen). Kontaktweit
      // machte jede fremde Anfrage den gerade erhaltenen Link des Kontakts ungültig.
      db.prepare("UPDATE login_tokens SET used_at = ? WHERE contact_id = ? AND used_at IS NULL AND browser_hash IS ?").run(now, c.contactId, browserHash || null);
      const token = randomToken();
      // Nahtstellen R3: an einen Browser gebundener Link bekommt zusätzlich einen 6-stelligen Code
      // (Link am Handy geöffnet, Anmeldung am PC angefordert → Code am PC eingeben).
      const code = browserHash ? loginCode() : null;
      const tokenHash = sha256Hex(token);
      db.prepare(
        `INSERT INTO login_tokens (hash, contact_id, customer_id, email_hash, created_at, expires_at, used_at, browser_hash, code_hash)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      ).run(tokenHash, c.contactId, c.customerId, eHash, now, now + TOKEN_TTL_MS, browserHash || null, code ? codeHash(tokenHash, code) : null);
      links.push({ customerName: c.customerName || "Ihr Zugang", token, code });
    }
    if (!links.length) return;

    // Ein Kontakt mit Zugang zu mehreren Kunden bekommt mehrere separate Mails (Befund 3: settings
    // baut Betreff/Text selbst und nimmt dafür nur {to, link} entgegen, kein Feld für mehrere
    // Links). Jede tatsächlich erfolgreich verschickte Mail verbraucht EIN Stück vom globalen
    // Fenster -- erst nach dem Versand, nie vorher.
    for (const l of links) {
      if (!RL.peek(db, "login-global", LIMIT_GLOBAL, now)) break;
      const link = `${publicBaseUrl}/anmelden#t=${l.token}`;
      const sent = await loginMailClient.sendLoginMail({ to: normalized, link, code: l.code });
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

module.exports = { requestLogin, ipv4Net24, requesterKey, loginCode, codeHash, TOKEN_TTL_MS };
