// Optional download/upload email notifications. Entirely inert unless SHARE_SMTP_HOST is set —
// the UI hides the checkboxes in that case (see public/app.js) and this module simply no-ops so
// the rest of the app never has to branch on whether mail is configured.
let nodemailer;
try {
  nodemailer = require("nodemailer");
} catch (e) {
  nodemailer = null;
}

function createNotifier(env = process.env) {
  const host = env.SHARE_SMTP_HOST || "";
  if (!host || !nodemailer) {
    return { enabled: false, notify: async () => {} };
  }
  const transport = nodemailer.createTransport({
    host,
    port: Number(env.SHARE_SMTP_PORT) || 587,
    secure: env.SHARE_SMTP_SECURE === "true",
    auth: env.SHARE_SMTP_USER ? { user: env.SHARE_SMTP_USER, pass: env.SHARE_SMTP_PASS } : undefined,
  });
  const domain = env.DOMAIN || "localhost";
  const from = env.SHARE_SMTP_FROM || `share@${domain}`;
  async function notify({ to, subject, text }) {
    if (!to) return;
    try {
      await transport.sendMail({ from, to, subject, text });
    } catch (e) {
      console.error("share: E-Mail-Benachrichtigung fehlgeschlagen:", e.message);
    }
  }
  return { enabled: true, notify, from };
}

module.exports = { createNotifier };
