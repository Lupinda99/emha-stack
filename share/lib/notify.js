const serviceAuth = require("@emha/stack-core/service-auth");
// Optional download/upload email notifications. Versandweg in fester Reihenfolge (Vertrag
// Einstellungen, Abschnitt 5):
//   1. eigener Umgebungs-SMTP (SHARE_SMTP_HOST …) — Mail direkt an die Adresse des Erstellers,
//      wie bisher;
//   2. zentraler Konnektor in `settings` (SETTINGS_INTERNAL_SECRET): Ereignis `share.activity` an
//      den Ersteller (Benutzername); settings löst die Adresse auf und prüft seine Vorlieben;
//   3. nichts — der Notifier ist dann inert, die UI blendet die Kästchen aus (public/app.js).
// `enabled` ist beim zentralen Weg ein Getter: er folgt dem zuletzt abgefragten Zustand des
// Konnektors (refresh()/start()), damit die Kästchen erst erscheinen, wenn Versand möglich ist.
let nodemailer;
try {
  nodemailer = require("nodemailer");
} catch (e) {
  nodemailer = null;
}

const STATUS_INTERVAL_MS = 60 * 1000;

function createNotifier(env = process.env, deps = {}) {
  const host = env.SHARE_SMTP_HOST || "";
  if (host && nodemailer) {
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
    return { enabled: true, via: "umgebung", notify, from };
  }

  if (!serviceAuth.canCall("settings", env)) {
    return { enabled: false, via: null, notify: async () => {}, refresh: async () => false, start: () => null };
  }

  const stackMail = deps.stackMail || require("@emha/stack-core/stack-mail");
  let configured = false;
  async function refresh() {
    const r = await stackMail.mailStatus();
    configured = !!(r.ok && r.configured);
    return configured;
  }
  function start(intervalMs = STATUS_INTERVAL_MS) {
    const tick = () => refresh().catch(() => {});
    tick();
    const timer = setInterval(tick, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }
  // `username` = Ersteller der Freigabe. Ohne ihn (Freigaben von vor dem Update tragen nur die
  // Adresse) gibt es auf diesem Weg keine Mail — settings adressiert Nutzer, keine Adressen.
  // `event`: share.activity (Vorgabe) oder share.upload.received (Kunden-Upload ohne Mail-Häkchen).
  // P9 portal-eins: `groups` für den Kundenportal-Eingang, der keinen Ersteller hat (settings löst
  // Gruppen selbst auf, wie bei doku tool-doku).
  async function notify({ username, groups, subject, text, url, dedupeKey, event = "share.activity" }) {
    const groupList = Array.isArray(groups) ? groups.filter((g) => typeof g === "string" && g) : [];
    if (!username && !groupList.length) return { ok: false, reason: "kein-benutzer" };
    const recipients = groupList.length ? { users: username ? [username] : [], groups: groupList } : { users: [username] };
    const payload = { app: "share", event, recipients, subject, text };
    if (url) payload.url = url;
    if (dedupeKey) payload.dedupeKey = dedupeKey;
    const r = await stackMail.notify(payload);
    if (!r.ok && r.reason !== "kein-konnektor") console.error(`share: Benachrichtigung über settings fehlgeschlagen: ${r.reason}`);
    return r;
  }
  return {
    get enabled() {
      return configured;
    },
    via: "zentral",
    notify,
    refresh,
    start,
  };
}

module.exports = { createNotifier };
