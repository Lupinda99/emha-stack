// Alarmregeln: wer bekommt welche RMM-Alarme über welchen Kanal (lib/alert-notifier.js).
//
// Die Zieladresse von Teams/ntfy/Webhook ist ein Geheimnis — wer die URL kennt, kann in den Kanal
// schreiben bzw. das ntfy-Thema mitlesen. Sie liegt deshalb verschlüsselt in target_secret (AAD an
// den Kunden der Regel gebunden, bei Kundenübernahme umgeschlüsselt: central-customers.js) und
// geht nie zurück an die Oberfläche; angezeigt wird nur der Host.
const notifier = require("../lib/alert-notifier");
const stackMail = require("@emha/stack-core/stack-mail");
const sms = require("../lib/sms");
const central = require("../lib/central-channels");
const oncall = require("../lib/oncall");
const { scopeOf, allows, unrestricted, requireUnrestricted } = require("../lib/rmm-scope");
const ruleOrphans = require("../lib/rule-orphans");
const { responsibleOf } = require("../lib/owner-scope");
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");

// "settings" ist ein Kanal aus Einstellungen › Kanäle; gespeichert als webhook + Spalte settings_channel_id
// (lib/central-channels.js). Teams/ntfy/Webhook mit eigener Adresse legt hier niemand
// mehr neu an — bestehende Regeln übernimmt der Start nach settings (importLegacy).
const CHANNELS = ["email", "teams", "ntfy", "webhook", "sms", "settings"];
const NEW_CHANNELS = ["email", "sms", "settings"];
const SEVERITIES = ["info", "warning", "error", "critical"];
const aad = (customerId) => fieldAad("rmm_notification_rules", "target_secret", customerId ?? null);

function openSecret(rule) {
  if (!rule.target_secret) return {};
  try {
    const v = JSON.parse(decryptField(rule.target_secret, aad(rule.customer_id)));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

// Prüfen und normalisieren (Bauregel 16: Validierung als eigener, ablehnender Schritt).
function cleanRule(body, { existingSecret = null } = {}) {
  const b = body || {};
  const name = String(b.name || "").trim().slice(0, 120);
  if (!name) return { error: "Name fehlt." };
  if (!CHANNELS.includes(b.channel)) return { error: "Unbekannter Kanal." };
  // Eigene Adressen nur noch für Regeln, die schon so gespeichert sind und es bleiben (Bearbeiten ohne Wechsel).
  if (!NEW_CHANNELS.includes(b.channel) && !existingSecret) return { error: "Teams, Push und Webhook gehören in Einstellungen › Kanäle — dort anlegen und hier auswählen." };
  if (!SEVERITIES.includes(b.minSeverity)) return { error: "Ungültige Mindest-Schwere." };
  let customerId = null;
  if (b.customerId !== undefined && b.customerId !== null && b.customerId !== "") {
    customerId = Number(b.customerId);
    if (!Number.isInteger(customerId) || customerId < 1) return { error: "Kunde ungültig." };
  }
  const hour = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  const quietStart = hour(b.quietStart), quietEnd = hour(b.quietEnd);
  for (const h of [quietStart, quietEnd]) {
    if (h !== null && (!Number.isInteger(h) || h < 0 || h > 23)) return { error: "Ruhezeit: volle Stunden 0 bis 23." };
  }
  if ((quietStart === null) !== (quietEnd === null)) return { error: "Ruhezeit braucht Beginn und Ende." };
  const repeat = Number(b.repeatMinutes || 0);
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > 1440 || (repeat > 0 && repeat < 15)) return { error: "Erinnerung: 0 (aus) oder 15 bis 1440 Minuten." };

  let recipients = "";
  let settingsChannelId = null;
  let secret = null;
  if (b.channel === "email") {
    const tokens = String(b.recipients || "").split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
    if (!tokens.length) return { error: "Empfänger fehlen (Adressen oder Authentik-Gruppen)." };
    if (tokens.length > 20) return { error: "Höchstens 20 Empfänger." };
    for (const t of tokens) {
      if (t.includes("@") ? !/^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[A-Za-z]{2,}$/.test(t) : !/^[A-Za-z0-9_.-]{1,80}$/.test(t)) return { error: `Ungültiger Empfänger: ${t}` };
    }
    recipients = tokens.join(", ");
  } else if (b.channel === "settings") {
    const id = String(b.settingsChannelId || "");
    if (!central.ID_RE.test(id)) return { error: "Bitte einen Kanal aus den Einstellungen wählen." };
    settingsChannelId = id;
  } else if (b.channel === "sms") {
    // Rufnummern (E.164) in `recipients`; Adresse und Token gibt es hier nicht — das Gateway kommt aus der
    // Umgebung (lib/sms.js). Ablehnend vor dem Speichern (Bauregel 16).
    const parsed = sms.parsePhones(b.recipients);
    if (parsed.error) return { error: parsed.error };
    recipients = parsed.numbers.join(", ");
  } else {
    const url = String(b.url || "").trim();
    const token = String(b.token || "").trim();
    if (!url && existingSecret && existingSecret.url) {
      secret = { ...existingSecret, ...(token ? { token } : {}) };
    } else {
      let u;
      try { u = new URL(url); } catch { return { error: "Adresse ungültig." }; }
      if (u.protocol !== "https:") return { error: "Nur https-Adressen." };
      if (u.username || u.password) return { error: "Keine Zugangsdaten in der Adresse — dafür gibt es das Token-Feld." };
      if (url.length > 1000) return { error: "Adresse zu lang." };
      if (b.channel === "ntfy" && u.pathname.split("/").filter(Boolean).length !== 1) return { error: "ntfy: Adresse mit genau einem Thema, z. B. https://ntfy.sh/mein-geheimes-thema." };
      secret = { url, ...(token ? { token } : existingSecret && existingSecret.token && !b.clearToken ? { token: existingSecret.token } : {}) };
    }
    if (secret.token && (secret.token.length > 500 || /[\r\n]/.test(secret.token))) return { error: "Token ungültig." };
  }
  return {
    value: {
      name, enabled: b.enabled !== false, customerId, minSeverity: b.minSeverity, channel: b.channel === "settings" ? "webhook" : b.channel, recipients, settingsChannelId,
      quietStart, quietEnd, quietExceptCritical: b.quietExceptCritical !== false, repeatMinutes: repeat,
      notifyResolved: b.notifyResolved !== false,
    },
    secret,
  };
}

// Kurzform der Stufen für Audit und Liste: „1 sofort SMS Bereitschaft · 2 nach 15 min E-Mail fest“.
function stageSummary(stages, planNames = new Map()) {
  return stages.map((x) => `${x.stage_no} ${x.stage_no === 1 ? "sofort" : `nach ${x.delay_minutes} min`} ${x.channel === "sms" ? "SMS" : "E-Mail"} ${
    x.target === "oncall" ? `Dienst${planNames.get(x.plan_id) ? ` „${planNames.get(x.plan_id)}“` : ""}` : "fest"}`).join(" · ");
}

function publicStage(x, planNames = new Map()) {
  return {
    stage_no: x.stage_no, delay_minutes: x.delay_minutes, channel: x.channel, target: x.target,
    recipients: x.target === "fixed" ? x.recipients : "", plan_id: x.plan_id, plan_name: x.plan_id ? planNames.get(x.plan_id) || "" : "",
  };
}

function publicRule(r, channels = []) {
  const centralId = central.settingsChannelOf(r);
  const s = r.channel === "email" || r.channel === "sms" || centralId ? {} : openSecret(r);
  const named = centralId ? channels.find((c) => c.id === centralId) : null;
  return {
    id: r.id, name: r.name, enabled: r.enabled, customer_id: r.customer_id, customer_name: r.customer_name || null,
    min_severity: r.min_severity, channel: centralId ? "settings" : r.channel, recipients: centralId ? "" : r.recipients,
    settings_channel_id: centralId, settings_channel_name: centralId ? (named ? named.name : "Kanal nicht mehr vorhanden") : null,
    target_host: s.url ? hostOf(s.url) : "", has_token: Boolean(s.token),
    quiet_start: r.quiet_start, quiet_end: r.quiet_end, quiet_except_critical: r.quiet_except_critical,
    repeat_minutes: r.repeat_minutes, notify_resolved: r.notify_resolved, created_by: r.created_by, created_at: r.created_at,
    responsible_by: r.responsible_by || null,
  };
}

function register(app, { pool, requirePermission, logAudit, currentUser, env = process.env, smsFetch, ownerSession = () => null }) {
  const session = () => { try { return ownerSession() || null; } catch { return null; } };
  // Kundenkreis: Regel eines fremden Kunden ist „nicht gefunden"; Regeln für alle Kunden bleiben lesbar,
  // ändern/testen nur Unbeschränkte (writable).
  const load = async (id, sc) => (await pool.query(`SELECT * FROM rmm_notification_rules WHERE id = $1 AND ${sc.sqlOrGlobal("customer_id")}`, [Number(id)])).rows[0] || null;
  const writable = (sc, rule) => rule.customer_id != null || unrestricted(sc, "global-aendern");
  const GLOBAL_LOCKED = "Eine Regel für alle Kunden ändert nur ein Konto ohne Kundenbeschränkung.";

  app.get("/api/rmm/notification-rules", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const { rows } = await pool.query(
      `SELECT r.*, c.name AS customer_name FROM rmm_notification_rules r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE ${scopeOf(req).sqlOrGlobal("r.customer_id")} ORDER BY lower(r.name)`);
    const mail = await stackMail.mailStatus();
    // SMS: Gateway eingerichtet? Und je SMS-Regel die Zustellungen von heute (Berliner Tag) gegen den Tagesdeckel —
    // die Oberfläche zeigt „Tagesdeckel erreicht“ als Wort (Attention in der Regelliste).
    const cap = sms.dailyCap(env);
    const today = new Map();
    if (rows.some((r) => r.channel === "sms")) {
      const t = await pool.query(
        `SELECT rule_id, count(*)::int AS n FROM rmm_notification_log
          WHERE ok AND created_at >= ${sms.TODAY_BERLIN_SQL} AND rule_id = ANY($1::int[]) GROUP BY rule_id`,
        [rows.filter((r) => r.channel === "sms").map((r) => r.id)]);
      for (const x of t.rows) today.set(x.rule_id, x.n);
    }
    // Kanäle aus Einstellungen (ohne Adressen); ohne Antwort bleibt die Liste leer und die Oberfläche sagt es.
    let channels = [];
    let channelsError = "";
    try { channels = await central.listCentral(); } catch (err) { channelsError = err.message; }
    // Eskalationsstufen je Regel mit Plannamen.
    const stageRows = rows.length ? (await pool.query(
      `SELECT s.*, p.name AS plan_name FROM rmm_notification_stages s LEFT JOIN rmm_oncall_plans p ON p.id = s.plan_id
        WHERE s.rule_id = ANY($1::int[]) ORDER BY s.rule_id, s.stage_no`, [rows.map((r) => r.id)])).rows : [];
    const planNames = new Map(stageRows.filter((x) => x.plan_id).map((x) => [x.plan_id, x.plan_name]));
    // Verwaist (A4): Verantwortlicher gesetzt, Konto nicht mehr im Verzeichnis — die Regel läuft dann nicht.
    const orphans = await ruleOrphans.orphansOf(rows, session());
    const items = rows.map((r) => {
      const pub = publicRule(r, channels);
      pub.orphan = orphans.get(r.id);
      pub.stages = stageRows.filter((x) => x.rule_id === r.id).map((x) => publicStage(x, planNames));
      if (r.channel === "sms") { pub.sms_today = today.get(r.id) || 0; pub.sms_cap_reached = pub.sms_today >= cap; }
      return pub;
    });
    res.json({ can_adopt: unrestricted(scopeOf(req), "regel-uebernehmen"), items, channels: channels.map((c) => ({ id: c.id, name: c.name, kind: c.kind, kindLabel: c.kindLabel, hint: c.hint, active: c.active })), channelsError, mailConfigured: mail.ok && mail.configured, smsConfigured: sms.gatewayConfig(env).configured, smsDailyCap: cap });
  });

  // Review W1 Nr. 2: Zeilen ohne Alarm (Automatik-SMS „Automatik „<Regel>“, Lauf #…“, interne Meldungen)
  // gehören zu keinem sichtbaren Kunden — Beschränkte sehen nur Zeilen zu Alarmen ihres Kreises.
  const logRowScope = (sc) => (unrestricted(sc, "protokoll-ohne-alarm") ? `(a.id IS NULL OR ${sc.sql("a.customer_id")})` : `(a.id IS NOT NULL AND ${sc.sql("a.customer_id")})`);

  app.get("/api/rmm/notification-log", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Kundenkreis: Zustellungen eigener und globaler Regeln, aber nur zu Alarmen sichtbarer Kunden.
    const sc = scopeOf(req);
    const { rows } = await pool.query(
      `SELECT l.id, l.kind, l.ok, l.skipped, l.detail, l.created_at, r.name AS rule_name, r.channel, a.title AS alert_title, a.device_name
         FROM rmm_notification_log l JOIN rmm_notification_rules r ON r.id = l.rule_id LEFT JOIN rmm_alerts a ON a.id = l.alert_id
        WHERE ${sc.sqlOrGlobal("r.customer_id")} AND ${logRowScope(sc)}
        ORDER BY l.created_at DESC LIMIT 100`);
    res.json({ items: rows });
  });

  async function save(req, res, existing) {
    // Die gespeicherte Adresse gilt nur weiter, solange der Kanal derselbe bleibt.
    const c = cleanRule(req.body, { existingSecret: existing && existing.channel === req.body?.channel && !central.settingsChannelOf(existing) ? openSecret(existing) : null });
    if (c.error) return res.status(400).json({ error: c.error });
    const v = c.value;
    // Kundenkreis: fremder Kunde wie ein unbekannter (23503-Antwort unten), globale Regel nur Unbeschränkte.
    if (!allows(scopeOf(req), v.customerId)) return res.status(400).json({ error: "Kunde oder Bereitschaftsplan nicht gefunden." });
    // Der gewählte Kanal muss in den Einstellungen existieren (eigener, ablehnender Schritt, Bauregel 16).
    if (req.body.channel === "settings") {
      const id = v.settingsChannelId;
      let list;
      try { list = await central.listCentral({ fresh: true }); } catch (err) { return res.status(502).json({ error: err.message }); }
      if (!list.some((x) => x.id === id)) return res.status(400).json({ error: "Dieser Kanal existiert in den Einstellungen nicht (mehr)." });
    }
    // Die AAD hängt am Kunden: ändert sich der Kunde einer Regel, wird mit dem neuen verschlüsselt.
    const secretText = c.secret ? encryptField(JSON.stringify(c.secret), aad(v.customerId)) : "";
    const params = [v.name, v.enabled, v.customerId, v.minSeverity, v.channel, v.recipients, secretText,
      v.quietStart, v.quietEnd, v.quietExceptCritical, v.repeatMinutes, v.notifyResolved, v.settingsChannelId];
    // Eskalationsstufen (lib/oncall.js): fehlt `stages` im Körper, bleiben die gespeicherten unverändert.
    const st = oncall.cleanStages(req.body.stages);
    if (st.error) return res.status(400).json({ error: st.error });
    if (st.value && st.value.some((x) => x.plan_id)) {
      const ids = [...new Set(st.value.map((x) => x.plan_id).filter(Boolean))];
      const found = (await pool.query(`SELECT id FROM rmm_oncall_plans WHERE id = ANY($1::int[])`, [ids])).rows.map((r) => r.id);
      const missing = st.value.find((x) => x.plan_id && !found.includes(x.plan_id));
      if (missing) return res.status(400).json({ error: `Stufe ${missing.stage_no}: Bereitschaftsplan nicht gefunden.` });
    }
    // Verantwortlicher (Nachzug 2, N2/N3): wer anlegt ODER ändert — danach prüft der Takt den Kundenkreis.
    const resp = responsibleOf(req, currentUser);
    const client = await pool.connect();
    let id;
    try {
      await client.query("BEGIN");
      if (existing) {
        await client.query(
          `UPDATE rmm_notification_rules SET name=$2, enabled=$3, customer_id=$4, min_severity=$5, channel=$6, recipients=$7, target_secret=$8,
                  quiet_start=$9, quiet_end=$10, quiet_except_critical=$11, repeat_minutes=$12, notify_resolved=$13,
                  settings_channel_id=$14, responsible_by=$15, responsible_uid=$16, updated_at=now()
            WHERE id=$1`, [existing.id, ...params, resp.name, resp.uid]);
        id = existing.id;
      } else {
        id = (await client.query(
          `INSERT INTO rmm_notification_rules (name, enabled, customer_id, min_severity, channel, recipients, target_secret,
                  quiet_start, quiet_end, quiet_except_critical, repeat_minutes, notify_resolved, settings_channel_id, created_by,
                  responsible_by, responsible_uid)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`, [...params, currentUser(req), resp.name, resp.uid])).rows[0].id;
      }
      if (st.value) {
        await client.query(`DELETE FROM rmm_notification_stages WHERE rule_id = $1`, [id]);
        for (const x of st.value) {
          await client.query(
            `INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, recipients, plan_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, x.stage_no, x.delay_minutes, x.channel, x.target, x.recipients, x.plan_id]);
        }
      }
      const stageNote = st.value ? `, ${st.value.length ? `${st.value.length} Eskalationsstufe(n): ${stageSummary(st.value)}` : "keine Eskalationsstufen"}` : "";
      await logAudit(client, {
        customerId: v.customerId || undefined, entityType: "rmm_notification_rules", entityName: v.name, action: existing ? "update" : "create",
        detail: `${v.channel}, ab ${v.minSeverity}${v.enabled ? "" : " (aus)"}${stageNote}`, actor: currentUser(req),
      }, { emit: false });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err.code === "23503") return res.status(400).json({ error: "Kunde oder Bereitschaftsplan nicht gefunden." });
      throw err;
    } finally {
      client.release();
    }
    res.status(existing ? 200 : 201).json({ id });
  }

  app.post("/api/rmm/notification-rules", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    await save(req, res, null);
  });

  app.put("/api/rmm/notification-rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const existing = await load(req.params.id, scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!writable(scopeOf(req), existing)) return res.status(403).json({ error: GLOBAL_LOCKED });
    await save(req, res, existing);
  });

  app.delete("/api/rmm/notification-rules/:id", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const existing = await load(req.params.id, scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!writable(scopeOf(req), existing)) return res.status(403).json({ error: GLOBAL_LOCKED });
    await pool.query(`DELETE FROM rmm_notification_rules WHERE id = $1`, [existing.id]);
    await logAudit(pool, { customerId: existing.customer_id || undefined, entityType: "rmm_notification_rules", entityName: existing.name, action: "delete", actor: currentUser(req) });
    res.json({ ok: true });
  });

  // Verwaiste Regel übernehmen (A4): der Übernehmende wird Verantwortlicher. Nur Unbeschränkte (die Regel kann einen
  // beliebigen Kunden betreffen) und nur, solange sie wirklich verwaist ist.
  app.post("/api/rmm/notification-rules/:id/adopt", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const existing = await load(req.params.id, scopeOf(req));
    if (!existing) return res.status(404).json({ error: "Regel nicht gefunden." });
    requireUnrestricted(scopeOf(req), "regel-uebernehmen");
    const gate = await ruleOrphans.adoptGate(session(), existing);
    if (gate) return res.status(gate.status).json({ error: gate.error });
    const resp = responsibleOf(req, currentUser);
    await pool.query(`UPDATE rmm_notification_rules SET responsible_by = $2, responsible_uid = $3, updated_at = now() WHERE id = $1`, [existing.id, resp.name, resp.uid]);
    await logAudit(pool, {
      customerId: existing.customer_id || undefined, entityType: "rmm_notification_rules", entityName: existing.name, action: "responsible-adopted",
      detail: `Verwaiste Regel übernommen (vorher verantwortlich: ${existing.responsible_by || "?"})`, actor: currentUser(req),
    });
    res.json({ ok: true });
  });

  // Testnachricht über genau diese Regel — ohne Alarm, ohne Protokoll-Eintrag zu einem Alarm.
  app.post("/api/rmm/notification-rules/:id/test", async (req, res) => {
    if (!requirePermission(req, res, "rmm.notifications.edit")) return;
    const rule = await load(req.params.id, scopeOf(req));
    if (!rule) return res.status(404).json({ error: "Regel nicht gefunden." });
    if (!writable(scopeOf(req), rule)) return res.status(403).json({ error: GLOBAL_LOCKED });
    const fake = {
      id: 0, customer_id: rule.customer_id || 0, customer_name: "Testkunde", device_name: "TEST-PC", title: "Testnachricht der Alarmregel",
      detail: `Regel „${rule.name}" von ${currentUser(req)}`, severity: rule.min_severity, status: "open", opened_at: new Date().toISOString(),
    };
    const msg = notifier.messageFor("test", fake, (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, ""));
    msg.dedupe = `rmm-test-${rule.id}-${Date.now()}`;
    msg.alert = { id: 0, test: true };
    msg.sms = sms.smsText("test", { title: fake.title, severity: fake.severity, device: fake.device_name, customer: fake.customer_name }, { brand: process.env.BRAND_NAME || "" });
    // attempt() fasst Versand, Gateway-/Tagesdeckel-Prüfung (SMS) und Fehler zusammen; übersprungen ist kein Fehler des Ziels.
    const r = await notifier.attempt(pool, rule, () => openSecret(rule), msg, { stackMail, env, fetchImpl: smsFetch });
    await notifier.logDelivery(pool, rule.id, null, "test", r);
    if (r.ok) return res.json({ ok: true, detail: r.detail });
    if (r.skipped) return res.status(409).json({ error: `Nicht gesendet: ${r.detail}.` });
    res.status(502).json({ error: `Versand fehlgeschlagen: ${r.detail}` });
  });
}

module.exports = { register, cleanRule, openSecret, publicRule, stageSummary, CHANNELS };
