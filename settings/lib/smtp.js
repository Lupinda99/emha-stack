// SMTP-Ausgang (nodemailer) und IMAP-Eingang (imapflow) des Konnektors der Art „smtp".
//
// Alles, was eine Verbindung aufbaut, bekommt seine Bibliothek über `deps` — die Tests reichen
// Attrappen herein, im Betrieb sind es nodemailer und imapflow.
"use strict";
const { imapSecurity } = require("./validate");

// Ohne Grenzen wartet nodemailer bei einem hängenden Server bis zu 10 Minuten.
const TIMEOUTS = { connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 30000 };

function transportOptions(smtp, password) {
  return {
    host: smtp.host,
    port: smtp.port,
    // tls = implizites TLS (465), starttls = Upgrade erzwingen, none = nur mit Häkchen (internes Relay).
    secure: smtp.security === "tls",
    requireTLS: smtp.security === "starttls",
    ignoreTLS: smtp.security === "none",
    auth: smtp.user ? { user: smtp.user, pass: password || "" } : undefined,
    ...TIMEOUTS,
  };
}

function createSmtp(smtp, password, deps = {}) {
  const nodemailer = deps.nodemailer || require("nodemailer");
  const transporter = nodemailer.createTransport(transportOptions(smtp, password));
  return {
    async verify() {
      await transporter.verify();
      return { ok: true, detail: `Anmeldung an ${smtp.host}:${smtp.port} erfolgreich.` };
    },
    // `message` im nodemailer-Format (from, to, cc, subject, text, html, attachments, …).
    async send(message) {
      const info = await transporter.sendMail(message);
      return { messageId: (info && info.messageId) || null };
    },
  };
}

function imapOptions(imap, password) {
  // tls = implizites TLS (993), starttls = Upgrade erzwingen, none = nie upgraden (nur mit Häkchen).
  const security = imapSecurity(imap) || "tls";
  return {
    host: imap.host,
    port: imap.port,
    secure: security === "tls",
    doSTARTTLS: security === "starttls" ? true : security === "none" ? false : undefined,
    auth: { user: imap.user, pass: password || "" },
    logger: false,
    socketTimeout: 45000,
  };
}

// Eingang: für jede ungelesene Nachricht `handle(rawBuffer)` aufrufen. Liefert handle "done",
// wird die Nachricht als gelesen markiert, bei "retry" bleibt sie ungelesen (nächster Durchlauf).
// Gelöscht wird nie — das Postfach bleibt die Quelle der Wahrheit.
function createImap(imap, password, deps = {}) {
  const { ImapFlow } = deps.imapflow || require("imapflow");
  const folder = imap.folder || "INBOX";
  return {
    async verify() {
      const client = new ImapFlow(imapOptions(imap, password));
      await client.connect();
      try {
        const status = await client.status(folder, { unseen: true, messages: true });
        return { ok: true, detail: `Postfach ${folder}: ${status.messages ?? "?"} Nachrichten, ${status.unseen ?? "?"} ungelesen.` };
      } finally {
        await client.logout().catch(() => {});
      }
    },
    // handle(raw|null, {size, tooLarge, key}) → "done" (\Seen setzen) | "retry" | "skip".
    // isSkipped(key): dauerhaft übersprungene („giftige") Nachrichten werden nicht erneut geladen
    // und zählen nicht gegen `limit`, damit sie neue Mails nicht verdrängen.
    async fetchUnread(handle, { maxBytes = 25 * 1024 * 1024, limit = 50, isSkipped = () => false } = {}) {
      const client = new ImapFlow(imapOptions(imap, password));
      const summary = { seen: 0, done: 0, retry: 0, skip: 0 };
      await client.connect();
      try {
        const lock = await client.getMailboxLock(folder);
        try {
          // UIDs zuerst per SEARCH einsammeln, dann einzeln holen: während eines fetch-Iterators
          // darf imapflow keine weiteren Befehle (Flags setzen) absetzen.
          const found = (await client.search({ seen: false }, { uid: true })) || [];
          const keyOf = (uid) => `imap:${folder}:${uid}`;
          for (const uid of found.filter((u) => !isSkipped(keyOf(u))).slice(0, limit)) {
            summary.seen += 1;
            const key = keyOf(uid);
            const head = await client.fetchOne(String(uid), { size: true }, { uid: true });
            const size = Number(head && head.size) || 0;
            let outcome;
            if (size > maxBytes) {
              outcome = await handle(null, { tooLarge: true, size, key });
            } else {
              const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
              outcome = msg && msg.source ? await handle(msg.source, { size, key }) : "done";
            }
            if (outcome === "done") {
              await client.messageFlagsAdd({ uid: String(uid) }, ["\\Seen"], { uid: true });
              summary.done += 1;
            } else if (outcome === "skip") {
              summary.skip += 1;
            } else {
              summary.retry += 1;
            }
          }
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => {});
      }
      return summary;
    },
  };
}

module.exports = { createSmtp, createImap, transportOptions, imapOptions };
