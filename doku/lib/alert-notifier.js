// Alarm-Benachrichtigungen (Masterplan Kap. 69/70): offene RMM-Alarme per Mail, Microsoft Teams,
// ntfy (Push aufs Handy) oder eigenem Webhook melden.
//
// Entkoppelt vom Check-Lauf: ein eigener Takt (jede Minute, nach runChecks) sieht nach, welche
// Alarme zu welcher Regel noch nicht gemeldet sind. Dadurch fällt nichts durch, wenn ein Versand
// scheitert oder der Prozess mitten drin neu startet — was nicht im Protokoll steht, wird beim
// nächsten Takt nachgeholt. Das Protokoll (rmm_notification_log) ist zugleich die Wahrheit darüber,
// was schon verschickt wurde.
//
// Arten je Alarm und Regel:
//   opened     erste Meldung (auch nach Ende der Ruhezeit nachgeholt)
//   escalated  die automatische Behebung hat nichts gebracht → kritisch
//   repeat     Erinnerung, solange der Alarm offen und NICHT bestätigt ist (repeat_minutes)
//   resolved   wieder in Ordnung — nur, wenn vorher gemeldet wurde
//
// SMS (Kanal „sms“, lib/sms.js): übersprungene Zustellungen (Gateway fehlt, Tagesdeckel) stehen mit
// skipped = true im Protokoll. Übersprungen ist je Art endgültig (kein Dauerfeuer jede Minute) und
// zählt weder als Fehlversuch noch als „gemeldet“ — ein Behoben folgt also nur auf eine echte Meldung.
"use strict";
const https = require("https");
const { resolveGuardedTarget } = require("./ssrf");
const { DEVICE_IN_MAINTENANCE_SQL } = require("./maintenance");
const demoCustomers = require("./demo-customers");
const sms = require("./sms");
const central = require("./central-channels");
const audience = require("./notify-audience");

// Kundenkennung für die Gruppenauflösung (lib/notify-audience.js). Interne Meldungen (Agent-Eingang)
// tragen keine und auch kein noCustomer: ihr Text nennt Zahlen über alle Kunden — nur Unbeschränkte.
function alertAudience(msg) {
  const a = msg && msg.alert;
  if (!a || a.customerId == null) return undefined;
  return audience.forCustomer(msg.customerCentral);
}
const escalation = require("./escalation");

const SEVERITY_RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const SEVERITY_LABEL = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const KIND_LABEL = { opened: "Neuer Alarm", escalated: "Eskaliert", repeat: "Erinnerung", resolved: "Behoben", test: "Test", stage: "Eskalation" };
const MAX_REPEATS = 10;
const MAX_FAILURES = 3;
const LOCK_NOTIFY = 7751;

function berlinHour(date) {
  // formatToParts statt format: "de-DE" liefert "03 Uhr", und Number("03 Uhr") ist NaN.
  const part = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(date).find((p) => p.type === "hour");
  return Number(part ? part.value : 0) % 24;
}

// Ruhezeit über Mitternacht (22 → 7) wie innerhalb eines Tages (12 → 13).
function inQuietHours(rule, date = new Date()) {
  if (rule.quiet_start == null || rule.quiet_end == null || rule.quiet_start === rule.quiet_end) return false;
  const h = berlinHour(date);
  return rule.quiet_start < rule.quiet_end ? h >= rule.quiet_start && h < rule.quiet_end : h >= rule.quiet_start || h < rule.quiet_end;
}

function ruleMatches(rule, alert) {
  if (!rule.enabled) return false;
  if (rule.customer_id && rule.customer_id !== alert.customer_id) return false;
  return (SEVERITY_RANK[alert.severity] ?? 0) >= (SEVERITY_RANK[rule.min_severity] ?? 2);
}

// Was ist für (Alarm, Regel) jetzt fällig? log: bisherige Einträge dieser Kombination.
// Rückgabe: Art oder null. Rein, damit es sich ohne Datenbank testen lässt.
function dueKind(rule, alert, log, now = new Date()) {
  const sent = (k) => log.some((l) => l.kind === k && l.ok);
  const skipped = (k) => log.some((l) => l.kind === k && l.skipped);
  const failed = (k) => log.filter((l) => l.kind === k && !l.ok && !l.skipped).length;
  const announced = sent("opened") || sent("escalated");
  // Nur Alarme, die nach dem Anlegen der Regel entstanden (oder eskaliert) sind — eine neue Regel
  // soll nicht erst einmal den Altbestand verschicken.
  const since = new Date(rule.created_at);
  const fresh = new Date(alert.opened_at) >= since || (alert.escalated_at && new Date(alert.escalated_at) >= since);
  if (!fresh) return null;

  if (alert.status === "resolved") {
    if (!rule.notify_resolved || !announced || sent("resolved") || skipped("resolved") || failed("resolved") >= MAX_FAILURES) return null;
    return "resolved";
  }
  if (alert.status !== "open" && alert.status !== "acknowledged") return null;
  if (!ruleMatches(rule, alert)) return null;
  if (!announced) {
    const kind = alert.escalated_at ? "escalated" : "opened";
    return failed(kind) >= MAX_FAILURES || skipped(kind) ? null : kind;
  }
  if (alert.escalated_at && !sent("escalated") && !skipped("escalated") && failed("escalated") < MAX_FAILURES) return "escalated";
  if (alert.status === "open" && rule.repeat_minutes > 0) {
    // SMS kosten Geld: Erinnerungen höchstens alle 6 h, auch wenn die Regel häufiger sagt (lib/sms.js).
    const everyMinutes = rule.channel === "sms" ? Math.max(rule.repeat_minutes, sms.SMS_REPEAT_MIN_MINUTES) : rule.repeat_minutes;
    const repeats = log.filter((l) => l.kind === "repeat" && l.ok).length;
    // Eine übersprungene Erinnerung zählt für den Takt mit, sonst würde sie jede Minute neu versucht.
    const last = Math.max(...log.filter((l) => l.ok || (l.skipped && l.kind === "repeat")).map((l) => new Date(l.created_at).getTime()));
    if (repeats < MAX_REPEATS && now.getTime() - last >= everyMinutes * 60000) return "repeat";
  }
  return null;
}

function messageFor(kind, alert, baseUrl) {
  const sev = SEVERITY_LABEL[alert.severity] || alert.severity;
  const head = kind === "resolved" ? "Behoben" : `${KIND_LABEL[kind]} · ${sev}`;
  const title = `[${head}] ${alert.customer_name || "Kunde"} · ${alert.device_name || "Gerät"}: ${alert.title}`;
  // Deep-Link in die Alarm-Arbeitsliste (R4): öffnet genau diesen Alarm mit Verlauf.
  const url = baseUrl ? `${baseUrl}/#/rmm/alarme?alarm=${alert.id}` : "";
  const lines = [
    kind === "resolved" ? `Wieder in Ordnung: ${alert.title}` : `${alert.title} (${sev})`,
    `Kunde: ${alert.customer_name || "–"}`,
    `Gerät: ${alert.device_name || "–"}`,
    alert.detail ? `Detail: ${alert.detail}` : "",
    `Seit: ${new Date(alert.opened_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`,
    alert.status === "acknowledged" ? `Bestätigt von: ${alert.acknowledged_by || "–"}` : "",
    url ? `Öffnen: ${url}` : "",
  ].filter(Boolean);
  return { title: title.slice(0, 250), text: lines.join("\n"), url, severity: alert.severity, kind, sms: sms.smsText(kind, alert, { brand: process.env.BRAND_NAME || "" }) };
}

// Wartungsfenster (R6): schweigt die Benachrichtigung für diesen Alarm gerade? Nicht für die
// Kategorie „immer melden" (Re-Audit R1, N1/N2): Vorfall- und Hilfe-Alarme sowie Alarme eines
// Checks mit ignore_maintenance (Sicherheit, Backup). Entwarnungen gehen ohnehin immer.
const ALWAYS_NOTIFY_KINDS = new Set(["incident", "help"]);
function mutedByMaintenance(alert) {
  if (!alert.in_maintenance || alert.status === "resolved") return false;
  if (ALWAYS_NOTIFY_KINDS.has(alert.kind)) return false;
  return alert.check_ignore_maintenance !== true;
}

// --- Versand ----------------------------------------------------------------------------------

// HTTPS-POST an eine vom Nutzer eingetragene Adresse: nur https, die Adresse wird EINMAL aufgelöst
// und geprüft (keine internen/privaten Ziele), verbunden wird genau mit dieser IP (kein DNS-
// Rebinding zwischen Prüfung und Verbindung).
async function guardedPost(rawUrl, body, headers = {}, { timeoutMs = 10000 } = {}) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error("Ungültige Adresse"); }
  if (u.protocol !== "https:") throw new Error("Nur https-Adressen sind erlaubt");
  if (u.username || u.password) throw new Error("Zugangsdaten in der Adresse sind nicht erlaubt");
  const ip = await resolveGuardedTarget(u.hostname);
  const payload = Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: u.hostname, servername: u.hostname, port: u.port || 443, path: `${u.pathname}${u.search}`, method: "POST",
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: ip, family: ip.includes(":") ? 6 : 4 }]) : cb(null, ip, ip.includes(":") ? 6 : 4)),
      headers: { "Content-Length": payload.length, "User-Agent": "emha-doku-alerts", ...headers },
      timeout: timeoutMs,
    }, (res) => {
      let n = 0;
      res.on("data", (c) => { n += c.length; if (n > 65536) res.destroy(); });
      res.on("end", () => (res.statusCode >= 200 && res.statusCode < 300 ? resolve(res.statusCode) : reject(new Error(`HTTP ${res.statusCode}`))));
    });
    req.on("timeout", () => req.destroy(new Error("Zeitüberschreitung")));
    req.on("error", (e) => reject(new Error(e.code === "EBLOCKEDTARGET" ? e.message : e.message || "Verbindung fehlgeschlagen")));
    req.end(payload);
  });
}

const NTFY_PRIORITY = { info: "2", warning: "3", error: "4", critical: "5" };

async function sendTo(rule, secret, msg, { stackMail, env = process.env, fetchImpl, centralFetch } = {}) {
  // Kanal aus Einstellungen › Kanäle (lib/central-channels.js): Adresse und Format liegen dort.
  const centralId = central.settingsChannelOf(rule);
  if (centralId) return central.sendCentral(centralId, msg, centralFetch ? { fetchImpl: centralFetch } : {});
  switch (rule.channel) {
    case "sms": {
      // Rufnummern liegen wie die Mail-Empfänger in `recipients` (kein Zugangsgeheimnis); das
      // Gateway steckt in der Umgebung. Fehlt es, wirft sendSms einen SmsSkip (kein Fehlversuch).
      const parsed = sms.parsePhones(rule.recipients);
      if (parsed.error) throw new Error(parsed.error);
      return sms.sendSms(parsed.numbers, msg.sms || sms.smsText(msg.kind, msg.alert || {}, { brand: env.BRAND_NAME || "" }), { env, fetchImpl });
    }
    case "email": {
      const tokens = String(rule.recipients || "").split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
      const addresses = tokens.filter((t) => t.includes("@"));
      const groups = tokens.filter((t) => !t.includes("@"));
      const out = [];
      if (groups.length) {
        const r = await stackMail.notify({
          app: "doku", event: msg.kind === "resolved" ? "doku.rmm_alert_resolved" : "doku.rmm_alert",
          recipients: { groups }, subject: msg.title, text: msg.text, url: msg.url || undefined,
          dedupeKey: `${msg.dedupe}`,
          // Kundenkreis (P7): settings filtert die Gruppenmitglieder mit dem Kunden des Alarms.
          customerId: alertAudience(msg),
        });
        if (!r.ok) throw new Error(`Benachrichtigung: ${r.reason}`);
        out.push(`${r.sent ?? 0} über Gruppen${r.queued ? " (im Hintergrund)" : ""}`);
      }
      if (addresses.length) {
        const r = await stackMail.sendMail({ app: "doku", to: addresses, subject: msg.title, text: msg.text });
        if (!r.ok) throw new Error(`Mail: ${r.reason}`);
        out.push(`${addresses.length} Adresse(n)`);
      }
      if (!out.length) throw new Error("Keine Empfänger");
      return out.join(", ");
    }
    case "teams": {
      const card = {
        type: "message",
        attachments: [{
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
            body: [
              { type: "TextBlock", size: "Medium", weight: "Bolder", wrap: true, text: msg.title },
              { type: "TextBlock", wrap: true, text: msg.text.replace(/\n/g, "\n\n") },
            ],
            actions: msg.url ? [{ type: "Action.OpenUrl", title: "Alarm öffnen", url: msg.url }] : [],
          },
        }],
      };
      await guardedPost(secret.url, card, { "Content-Type": "application/json" });
      return "Teams";
    }
    case "ntfy": {
      const headers = {
        "Content-Type": "text/plain; charset=utf-8",
        // Header dürfen nur Latin-1 tragen; ntfy nimmt RFC-2047-kodierte Titel an.
        Title: `=?UTF-8?B?${Buffer.from(msg.title, "utf8").toString("base64")}?=`,
        Priority: msg.kind === "resolved" ? "2" : NTFY_PRIORITY[msg.severity] || "3",
        Tags: msg.kind === "resolved" ? "white_check_mark" : msg.severity === "critical" ? "rotating_light" : "warning",
      };
      if (msg.url) headers.Click = msg.url;
      if (secret.token) headers.Authorization = `Bearer ${secret.token}`;
      await guardedPost(secret.url, msg.text, headers);
      return "ntfy";
    }
    case "webhook": {
      const headers = { "Content-Type": "application/json" };
      if (secret.token) headers.Authorization = `Bearer ${secret.token}`;
      await guardedPost(secret.url, { event: `rmm.alert.${msg.kind}`, title: msg.title, text: msg.text, url: msg.url, severity: msg.severity, alert: msg.alert }, headers);
      return "Webhook";
    }
    default:
      throw new Error("Unbekannter Kanal");
  }
}

// Ein Versuch samt Ergebnis: { ok, skipped, detail }. SMS prüft vorher Gateway und Tagesdeckel
// (lib/sms.js skipReason) — das ist ein Grund zum Überspringen, kein Fehler. Schreibt nichts ins Protokoll.
async function attempt(db, rule, getSecret, msg, ctx) {
  try {
    if (rule.channel === "sms") {
      const why = await sms.skipReason(db, rule, { env: (ctx && ctx.env) || process.env });
      if (why) return { ok: false, skipped: true, detail: why.slice(0, 300) };
    }
    const secret = rule.channel === "email" ? {} : getSecret();
    return { ok: true, skipped: false, detail: await sendTo(rule, secret || {}, msg, ctx) };
  } catch (err) {
    if (err && err.skipped) return { ok: false, skipped: true, detail: String(err.message).slice(0, 300) };
    return { ok: false, skipped: false, partial: Number(err && err.delivered) > 0, detail: String((err && err.message) || err).slice(0, 300) };
  }
}

function logDelivery(db, ruleId, alertId, kind, r) {
  // Ohne Alarm (Test, interne Meldung): alert_id bleibt NULL.
  if (alertId == null) {
    return db.query(
      `INSERT INTO rmm_notification_log (rule_id, alert_id, kind, ok, detail, skipped, channel) VALUES ($1, NULL, $2, $3, $4, $5, $6)`,
      [ruleId, kind, r.ok, r.detail, r.skipped === true, r.channel || ""]);
  }
  return db.query(
    `INSERT INTO rmm_notification_log (rule_id, alert_id, kind, ok, detail, skipped, channel) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [ruleId, alertId, kind, r.ok, r.detail, r.skipped === true, r.channel || ""]);
}

// --- Interne Meldung ohne Alarmzeile (Tiefen-Audit A8, P0-2) ----------------------------------
//
// „Agent-Eingang gestört" betrifft keinen Kunden, sondern uns — und rmm_alerts verlangt einen
// Kunden. Deshalb geht diese Meldung direkt an die kundenübergreifenden Regeln (customer_id NULL)
// mit passender Schwere, über dieselben Kanäle, mit derselben Ruhezeit-Regel (kritisch darf
// durch, wenn die Regel es erlaubt). Protokolliert in rmm_notification_log ohne alert_id.
// event: { kind: "intake-gap" | "intake-restored" | …, severity, title, text }
async function notifyInternal(pool, event, { openSecret, stackMail, baseUrl, now = new Date() }) {
  const rules = (await pool.query(`SELECT * FROM rmm_notification_rules WHERE enabled AND customer_id IS NULL`)).rows;
  let sent = 0, failed = 0;
  const restored = event.kind === "intake-restored";
  for (const rule of rules) {
    // Die Entwarnung geht an dieselben Regeln wie die Warnung (kritisch), sonst bliebe die
    // Störmeldung beim Empfänger ohne Ende stehen.
    if (!ruleMatches(rule, { customer_id: null, severity: restored ? "critical" : event.severity })) continue;
    if (restored && !rule.notify_resolved) continue;
    if (inQuietHours(rule, now) && !(rule.quiet_except_critical && event.severity === "critical") && !restored) continue;
    const url = baseUrl ? `${baseUrl}/#/rmm` : "";
    const msg = {
      title: String(event.title).slice(0, 250), text: [event.text, url ? `Öffnen: ${url}` : ""].filter(Boolean).join("\n"),
      url, severity: event.severity, kind: restored ? "resolved" : "opened",
      sms: sms.smsText(restored ? "resolved" : "opened", { severity: event.severity, title: event.title }, { brand: process.env.BRAND_NAME || "" }),
      dedupe: `rmm-intake-${event.kind}-${rule.id}-${now.getTime()}`,
      alert: { id: null, customerId: null, customer: "", device: "", title: event.title, severity: event.severity, status: restored ? "resolved" : "open" },
    };
    const r = await attempt(pool, rule, () => openSecret(rule), msg, { stackMail });
    if (r.ok) sent++; else if (!r.skipped) failed++;
    await logDelivery(pool, rule.id, null, event.kind, { ...r, channel: rule.channel }).catch(() => {});
  }
  return { sent, failed };
}

// --- Takt -------------------------------------------------------------------------------------

// Eskalationsstufen (lib/escalation.js) laufen am Ende desselben Takts unter derselben Sperre.
// holdFor(alert) → Grund|null: Agent-Eingang gestört / Standort offline (engines.js, aus dem
// Fehlalarm-Schutz); haltState und logAudit sind für Tests einspeisbar.
// ownerSession() → Sitzung aus lib/owner-scope.js (einmal je Takt): eine Regel wirkt für einen Alarm
// nur, wenn ihr Anleger den Kunden heute im Kreis hat (Review W4 doku Nr. 1). Sonst steht die
// Zustellung als übersprungen im Protokoll (je Art endgültig, kein Dauerfeuer). Ist der Kreis nur
// nicht ermittelbar (settings aus, Nachzug 2 N1): nichts ins Protokoll, Warnzeile, nächster Takt prüft neu.
async function run(pool, { openSecret, stackMail, baseUrl, now = new Date(), logAudit, holdFor, haltState, env, ownerSession }) {
  const client = await pool.connect();
  try {
    const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_NOTIFY])).rows[0].ok;
    if (!got) return { skipped: true };
    try {
      const rules = (await client.query(`SELECT * FROM rmm_notification_rules WHERE enabled`)).rows;
      if (!rules.length) return { sent: 0 };
      // in_maintenance (R6): Gerät steht gerade in einem Wartungsfenster — dann schweigt der Takt für
      // offene Alarme (auch Erinnerungen) und holt nach dem Fenster nach, was dann noch fällig ist.
      // Ausnahmen: mutedByMaintenance().
      const allAlerts = (await client.query(
        `SELECT al.*, c.name AS customer_name, c.central_id AS customer_central_id, (gd.id IS NOT NULL AND ${DEVICE_IN_MAINTENANCE_SQL("gd")}) AS in_maintenance,
                ck.ignore_maintenance AS check_ignore_maintenance, gd.location_id AS device_location_id
           FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id
           LEFT JOIN general_devices gd ON gd.id = al.general_device_id
           LEFT JOIN rmm_checks ck ON ck.id = al.check_id
          WHERE al.status IN ('open', 'acknowledged')
             OR (al.status = 'resolved' AND al.resolved_at > now() - interval '12 hours')`)).rows;
      // Alarme erfundener Demo-Kunden gehen an niemanden (lib/demo-customers.js).
      const demo = await demoCustomers.among(client, allAlerts.map((a) => a.customer_id));
      const alerts = allAlerts.filter((a) => !demo.has(a.customer_id));
      if (!alerts.length) return { sent: 0 };
      const logRows = (await client.query(
        `SELECT rule_id, alert_id, kind, ok, skipped, created_at FROM rmm_notification_log WHERE alert_id = ANY($1::int[])`,
        [alerts.map((a) => a.id)])).rows;
      const logFor = new Map();
      for (const l of logRows) {
        // Zustellungen der Eskalationsstufen stehen im selben Protokoll (SMS-Tagesdeckel je Regel),
        // zählen aber nicht für Neu/Erinnerung/Behoben der Regel selbst.
        if (escalation.STAGE_LOG_KINDS.has(l.kind)) continue;
        const k = `${l.rule_id}:${l.alert_id}`;
        if (!logFor.has(k)) logFor.set(k, []);
        logFor.get(k).push(l);
      }
      let sent = 0, failed = 0;
      const owners = typeof ownerSession === "function" ? ownerSession() : null;
      const ownerCheck = async (rule, alert) => (owners ? owners.allowsRule(rule, alert.customer_id) : { ok: true });
      for (const rule of rules) {
        let secret = null;
        for (const alert of alerts) {
          if (mutedByMaintenance(alert)) continue;
          const log = logFor.get(`${rule.id}:${alert.id}`) || [];
          const kind = dueKind(rule, alert, log, now);
          if (!kind) continue;
          // Ruhezeit: verschoben, nicht verworfen — der nächste Takt nach dem Ende holt es nach.
          if (inQuietHours(rule, now) && !(rule.quiet_except_critical && alert.severity === "critical" && kind !== "resolved")) continue;
          const owner = await ownerCheck(rule, alert);
          if (!owner.ok && owner.retry) {
            console.warn(`Alarm-Benachrichtigung: Regel ${rule.id} für Alarm ${alert.id} zurückgestellt — ${owner.reason} Nächster Takt prüft neu.`);
            continue;
          }
          if (!owner.ok) {
            console.warn(`Alarm-Benachrichtigung: Regel ${rule.id} für Alarm ${alert.id} ${owner.reason}`);
            await logDelivery(client, rule.id, alert.id, kind, { ok: false, skipped: true, detail: owner.reason, channel: rule.channel });
            continue;
          }
          const msg = messageFor(kind, alert, baseUrl);
          msg.dedupe = `rmm-${alert.id}-${rule.id}-${kind}-${log.length}`;
          msg.alert = { id: alert.id, customerId: alert.customer_id, customer: alert.customer_name, device: alert.device_name, title: alert.title, severity: alert.severity, status: alert.status };
          // Nicht in msg.alert: das geht unverändert an Webhooks hinaus.
          msg.customerCentral = alert.customer_central_id || null;
          const r = await attempt(client, rule, () => (secret || (secret = openSecret(rule))), msg, { stackMail });
          if (r.ok) sent++; else if (!r.skipped) failed++;
          await logDelivery(client, rule.id, alert.id, kind, { ...r, channel: rule.channel });
        }
      }
      const chain = await escalation.runChain(client, rules, alerts, {
        notifier: module.exports, stackMail, baseUrl, now, logAudit, holdFor, haltState, env,
        allowPair: owners ? async (rule, alert) => (await ownerCheck(rule, alert)).ok : null,
        // Beschränkte Konten im Bereitschaftsplan zählen als nicht verfügbar (lib/oncall-scope.js).
        owners: owners,
      });
      return { sent: sent + chain.sent, failed: failed + chain.failed, stages: chain.sent };
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_NOTIFY]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

module.exports = { run, notifyInternal, attempt, logDelivery, dueKind, mutedByMaintenance, ALWAYS_NOTIFY_KINDS, inQuietHours, ruleMatches, messageFor, sendTo, guardedPost, SEVERITY_LABEL };
