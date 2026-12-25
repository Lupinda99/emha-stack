// Ablauf-Erinnerungen je Frist mit Vorlauf (Welle 3, Paket I) — Ergänzung zum bestehenden
// Wochen-Digest (lib/deadline-digest.js, bleibt unverändert bestehen und unabhängig davon
// weiterlaufen). Statt einer wöchentlichen Sammelmail pro Kunde meldet dieser Takt gezielt, wenn
// eine einzelne Frist eine ihrer konfigurierten Vorlaufstufen erreicht (z. B. 60/30/7 Tage vorher).
//
// FRISTART. Der Schlüssel, unter dem Admins Vorlaufstufen einstellen (doku_reminder_settings):
//   'license'          alle Lizenzen
//   'credential'       alle Zugangsdaten-Erneuerungen
//   'm365'             Verlängerungen der Microsoft-365-Abonnements (M365-Import, Migration 037)
//   'warranty'         Garantieende eines Geräts (general_devices.warranty_until, lib/warranty.js,
//                      Paket P17 fristen) — Vorgabe 90/30 Tage statt 60/30/7: eine Garantie
//                      verlängert man nicht in der Woche vor Ablauf, sondern früh und mit Angebot.
//   'rackcheck'        nächste Prüfung eines Schranks vor Ort (racks.check_months, lib/rack-check-due.js) —
//                      Vorgabe 30/7 Tage; überfällig bleibt sie stehen, bis geprüft ist.
//   'asset:<type_id>'  alle Assets EINES Asset-Typs — ein SSL-Zertifikat braucht eine andere
//                      Reaktionszeit als ein Wartungsvertrag, deshalb je Typ statt nur "asset".
//                      Ein neu angelegter Typ ohne eigene Zeile läuft automatisch mit
//                      DEFAULT_STAGES, siehe effectiveStages() unten.
//
// IDENTITÄT EINER FRIST. (kind, id, fieldKey) — ein Asset kann mehrere Felder mit "expires: true"
// haben (migrations/015 sieht das im Datenmodell vor, auch wenn kein mitgelieferter Typ es
// braucht), deshalb reicht die Datensatz-ID allein nicht. `id` ist die ID der Zeile in
// assets/licenses/access_credentials, NICHT die einer Log- oder Einstellungszeile.
//
// IDEMPOTENZ. doku_reminder_log hält (kind, id, fieldKey, stage, due_date) einmalig fest — ändert
// sich due_date (Datum verlängert/vorgezogen), ist die Kombination neu und die Stufe wird, sobald
// wieder erreicht, erneut gemeldet. Alte Zeilen werden nie gelöscht oder überschrieben, sie sind
// der Verlauf. Zusätzlich ein Tagesmerker im Speicher (wie beim Digest der Wochenmerker) und ein
// Advisory-Lock über die Datenbank (Muster aus lib/alert-notifier.js) gegen Mehrfachstart.
//
// VERSAND. Ein Lauf, der etwas findet, verschickt GENAU EINE Sammelmail mit allen in diesem Lauf
// neu erreichten Stufen (Muster des Wochen-Digests) — das hält es bei vielen Kunden lesbar, ohne
// dass "genau eine Erinnerung je Stufe" verletzt würde: jede Stufe steht trotzdem nur einmal
// (nämlich in dem Lauf, in dem sie zum ersten Mal erreicht wurde) in einer Mail.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const { berlinParts, daysUntil } = require("./deadline-digest");
const audience = require("./notify-audience");

const DEFAULT_STAGES = [60, 30, 7];
// Abweichende Vorgaben je Fristart (ohne Zeile in doku_reminder_settings bzw. nach „Zurücksetzen“).
// Migration 064 legt für 'warranty' zusätzlich eine Zeile mit denselben Werten an, Migration 202612251800 für 'rackcheck'.
const DEFAULT_STAGES_BY_FRISTART = { warranty: [90, 30], rackcheck: [30, 7] };
const STAGE_MIN = 1;
const STAGE_MAX = 365;
const MAX_STAGES = 6;
const EVENT = "doku.deadline_reminder";
const TICK_MS = 10 * 60 * 1000;
const LOCK_REMINDERS = 7756;

// Ganztägig ab 06:00 Berlin (nicht nur ein enges Fenster wie beim Wochen-Digest): eine verpasste
// Frist wäre der schlechtere Fehler als eine Mail, die einmal später am Tag als sonst kommt — ein
// Dienst, der genau im engen Fenster aus war, dürfte eine echte Ablauf-Erinnerung nicht verlieren.
function inSendWindow(now) {
  return berlinParts(now).hour >= 6;
}

function berlinDay(now) {
  const p = berlinParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

// Eine Liste ganzer Tage zwischen STAGE_MIN und STAGE_MAX, ohne Dopplung, absteigend sortiert
// (nur für eine stabile Anzeige — die Berechnung selbst ist ordnungsunabhängig). Eine leere Liste
// ist gültig: sie bedeutet "keine Stufe, also nie erinnern".
function normalizeStages(raw) {
  if (!Array.isArray(raw)) throw new Error("Vorlaufstufen müssen eine Liste von Tagen sein.");
  if (raw.length > MAX_STAGES) throw new Error(`Höchstens ${MAX_STAGES} Vorlaufstufen.`);
  const nums = raw.map((v) => Number(v));
  if (nums.some((n) => !Number.isInteger(n) || n < STAGE_MIN || n > STAGE_MAX)) {
    throw new Error(`Jede Vorlaufstufe ist eine ganze Zahl Tage zwischen ${STAGE_MIN} und ${STAGE_MAX}.`);
  }
  return [...new Set(nums)].sort((a, b) => b - a);
}

function fristartKey(kind, typeId) {
  return kind === "asset" ? `asset:${typeId}` : kind;
}

function defaultStagesFor(fristart) {
  return DEFAULT_STAGES_BY_FRISTART[fristart] || DEFAULT_STAGES;
}

// Welche Stufen gelten für GENAU DIESE EINE Frist? Eine Überschreibung (auch eine leere = "nicht
// erinnern") sticht immer. Sonst die Fristart-Vorgabe; eine abgeschaltete Fristart liefert keine
// Stufen. Ohne Zeile für die Fristart (noch nicht konfiguriert, z. B. ein frisch angelegter
// Asset-Typ): DEFAULT_STAGES.
function effectiveStages({ fristart, override, settingsByFristart }) {
  if (override && Array.isArray(override.stages_json)) return override.stages_json;
  const s = settingsByFristart.get(fristart);
  if (!s) return defaultStagesFor(fristart);
  if (!s.enabled) return [];
  return Array.isArray(s.stages_json) && s.stages_json.length ? s.stages_json : defaultStagesFor(fristart);
}

// Welche Stufe kommt als Nächstes, wenn `daysLeft` weiter herunterzählt? Die größte noch nicht
// erreichte Stufe (Stufen zählen von groß nach klein ab: 60 vor 30 vor 7). null heißt: keine
// weitere Stufe kommt noch (alle bereits erreicht/überfällig, oder gar keine Stufe konfiguriert).
function nextStageInfo(stages, daysLeft) {
  if (!Array.isArray(stages) || stages.length === 0 || daysLeft === null || daysLeft === undefined) {
    return { next: null };
  }
  const upcoming = stages.filter((s) => daysLeft > s);
  return { next: upcoming.length ? Math.max(...upcoming) : null };
}

// Welche der konfigurierten Stufen sind JETZT (bei diesem `daysLeft`) erreicht und stehen noch
// nicht im Protokoll für das aktuelle Ablaufdatum? Erreicht = Vorlauftage >= Resttage — ein
// überfälliger Termin (negative Resttage) hat damit automatisch jede Stufe erreicht.
function dueStages(stages, daysLeft, loggedStages) {
  if (daysLeft === null || daysLeft === undefined) return [];
  const logged = loggedStages || new Set();
  return stages.filter((s) => daysLeft <= s && !logged.has(s));
}

// Für die Ablauf-Ansicht: Zusammenfassung "was gilt für diese eine Frist" ohne das Protokoll zu
// befragen (rein aus Konfiguration + Resttagen, wie in nextStageInfo beschrieben).
function reminderInfoFor(item, config) {
  const fristart = fristartKey(item.kind, item.typeId);
  const oKey = `${item.kind}:${item.id}:${item.fieldKey || ""}`;
  const override = config.overrideByKey.get(oKey);
  const stages = effectiveStages({ fristart, override, settingsByFristart: config.settingsByFristart });
  return {
    fristart,
    enabled: stages.length > 0,
    stages,
    next: nextStageInfo(stages, item.daysLeft).next,
    overridden: !!override,
  };
}

async function loadReminderConfig(db) {
  const [settings, overrides] = await Promise.all([
    db.query(`SELECT fristart, stages_json, enabled FROM doku_reminder_settings`),
    db.query(`SELECT kind, record_id, field_key, stages_json FROM doku_reminder_overrides`),
  ]);
  return {
    settingsByFristart: new Map(settings.rows.map((r) => [r.fristart, r])),
    overrideByKey: new Map(overrides.rows.map((r) => [`${r.kind}:${r.record_id}:${r.field_key}`, r])),
  };
}

function germanDate(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

function whenWord(daysLeft) {
  if (daysLeft < 0) return daysLeft === -1 ? "seit 1 Tag überfällig" : `seit ${-daysLeft} Tagen überfällig`;
  if (daysLeft === 0) return "heute";
  if (daysLeft === 1) return "morgen";
  return `in ${daysLeft} Tagen`;
}

function typeLabel(kind, typeName) {
  if (kind === "license") return "Lizenz";
  if (kind === "credential") return "Zugang";
  if (kind === "m365") return "Microsoft 365";
  if (kind === "warranty") return "Garantie";
  if (kind === "rackcheck") return "Schrankprüfung";
  return typeName || "Asset";
}

// Text der Sammelmail eines Laufs. `events`: [{kind, id, fieldKey, stage, item}] — `item` hat
// customer/customerId/title/typeName/field/date/daysLeft. null, wenn nichts fällig ist (dann geht
// auch keine Mail raus). Hat eine Frist mehrere Stufen auf einmal erreicht (gerade erst eingetragen, oder der Takt stand), steht sie
// einmal da, mit der engsten.
function buildReminderMail(all, { baseUrl, brandName } = {}) {
  if (!all || all.length === 0) return null;
  const tightest = new Map();
  for (const e of all) {
    const key = `${e.kind}:${e.id}:${e.fieldKey || ""}`;
    if (!tightest.has(key) || e.stage < tightest.get(key).stage) tightest.set(key, e);
  }
  const events = [...tightest.values()];
  const byCustomer = new Map();
  for (const e of events) {
    const key = e.item.customerId;
    if (!byCustomer.has(key)) byCustomer.set(key, { name: e.item.customer || "(ohne Name)", events: [] });
    byCustomer.get(key).events.push(e);
  }
  const customers = [...byCustomer.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "de"));
  const lines = [
    `${events.length} ${events.length === 1 ? "Frist erreicht" : "Fristen erreichen"} heute ihre Vorlaufstufe:`,
  ];
  for (const [id, c] of customers) {
    lines.push("", c.name);
    for (const e of c.events.slice().sort((a, b) => a.item.daysLeft - b.item.daysLeft)) {
      const label = `${typeLabel(e.kind, e.item.typeName)} „${e.item.title}“${e.item.field ? `: ${e.item.field}` : ""}`;
      lines.push(`- ${label} — Vorlauf ${e.stage} Tage, ${e.kind === "rackcheck" ? "fällig" : "Ablauf"} ${germanDate(e.item.date)} (${whenWord(e.item.daysLeft)})`);
    }
    if (baseUrl) lines.push(`  Ansehen: ${baseUrl}/#/ablauf?kunde=${id}`);
  }
  if (baseUrl) lines.push("", `Alle Fristen: ${baseUrl}/#/ablauf`);
  if (brandName) lines.push("", brandName);
  return {
    subject: `Fristen-Erinnerung: ${events.length} ${events.length === 1 ? "Frist erreicht" : "Fristen erreichen"} die Vorlaufstufe`,
    text: lines.join("\n"),
  };
}

// Ein Durchlauf. `collectDeps.collect({days})` liefert dieselbe Item-Form wie GET /api/ablauf
// (assets-routes.js' collectAblaufItems): {kind, id, fieldKey, typeId, customerId, customer,
// typeName, title, field, date, ...} — `daysLeft` wird HIER aus `date` neu berechnet (Berliner
// Kalendertag, wie beim Digest), damit beide Jobs bei einem Datum immer zum selben Tag kommen.
// `force` umgeht Fenster und Tagesmerker (für Tests und einen späteren "jetzt senden"-Knopf).
// `excludeCustomers(ids)` liefert aus den Kunden-IDs der Fristen die, die nie gemeldet werden
// (Standard: Demo-Kunden, lib/demo-customers.js — deren Fristen sind erfunden).
function createReminderJob({ pool, collectDeps, notify, baseUrl, brandName, log = console, excludeCustomers = null }) {
  let lastDay = null;
  let running = false;

  async function runOnce({ now = Date.now(), force = false } = {}) {
    if (!serviceAuth.canCall("settings")) return { skipped: "kein-secret" };
    if (!force && !inSendWindow(now)) return { skipped: "ausserhalb-fenster" };
    const day = berlinDay(now);
    if (!force && lastDay === day) return { skipped: "schon-gelaufen" };
    if (running) return { skipped: "laeuft" };
    running = true;
    let client;
    try {
      client = await pool.connect();
      const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_REMINDERS])).rows[0].ok;
      if (!got) return { skipped: "gesperrt" };
      try {
        const [settingsRows, overrideRows] = await Promise.all([
          client.query(`SELECT fristart, stages_json, enabled FROM doku_reminder_settings`),
          client.query(`SELECT kind, record_id, field_key, stages_json FROM doku_reminder_overrides`),
        ]);
        const settingsByFristart = new Map(settingsRows.rows.map((r) => [r.fristart, r]));
        const overrideByKey = new Map(overrideRows.rows.map((r) => [`${r.kind}:${r.record_id}:${r.field_key}`, r]));

        const maxOf = (arr) => (arr && arr.length ? Math.max(...arr) : 0);
        const window = Math.max(
          DEFAULT_STAGES[0],
          maxOf(Object.values(DEFAULT_STAGES_BY_FRISTART).flat()),
          maxOf(settingsRows.rows.flatMap((r) => r.stages_json || [])),
          maxOf(overrideRows.rows.flatMap((r) => r.stages_json || []))
        );

        const collected = (await collectDeps.collect({ days: window })) || [];
        const ids = collected.map((i) => i.customerId);
        const skip = excludeCustomers ? await excludeCustomers(ids) : await require("./demo-customers").among(client, ids);
        const rawItems = collected.filter((i) => !skip.has(i.customerId));
        const items = rawItems
          .map((i) => ({ ...i, daysLeft: daysUntil(i.date, now) }))
          .filter((i) => i.daysLeft !== null);

        const keys = [...new Set(items.map((i) => `${i.kind}:${i.id}:${i.fieldKey || ""}`))];
        const logRows = keys.length
          ? (await client.query(
              `SELECT kind, record_id, field_key, stage_days, to_char(due_date, 'YYYY-MM-DD') AS due_date
                 FROM doku_reminder_log
                WHERE (kind || ':' || record_id || ':' || field_key) = ANY($1::text[])`,
              [keys]
            )).rows
          : [];
        const loggedByRecordDate = new Map();
        for (const r of logRows) {
          const k = `${r.kind}:${r.record_id}:${r.field_key}:${r.due_date}`;
          if (!loggedByRecordDate.has(k)) loggedByRecordDate.set(k, new Set());
          loggedByRecordDate.get(k).add(r.stage_days);
        }

        const events = [];
        for (const item of items) {
          const fristart = fristartKey(item.kind, item.typeId);
          const oKey = `${item.kind}:${item.id}:${item.fieldKey || ""}`;
          const stages = effectiveStages({ fristart, override: overrideByKey.get(oKey), settingsByFristart });
          if (!stages.length) continue;
          const logged = loggedByRecordDate.get(`${oKey}:${item.date}`);
          for (const stage of dueStages(stages, item.daysLeft, logged)) {
            events.push({ kind: item.kind, id: item.id, fieldKey: item.fieldKey || "", stage, item });
          }
        }

        if (events.length === 0) {
          lastDay = day;
          return { skipped: "keine-faelligen-stufen", day };
        }

        const mail = buildReminderMail(events, { baseUrl, brandName });
        const payload = {
          app: "doku", event: EVENT, recipients: { groups: ["tool-doku"] },
          subject: mail.subject, text: mail.text, dedupeKey: `${EVENT}:${day}`,
        };
        if (baseUrl) payload.url = `${baseUrl}/#/ablauf`;
        // Kundenkreis (P7): Sammelmail über mehrere Kunden nur an Unbeschränkte, über einen Kunden an dessen Kreis.
        const customerId = await audience.forCustomers(events.map((e) => e.item.customerId), audience.centralLookup(client));
        if (customerId) payload.customerId = customerId;
        const r = await notify(payload);
        if (!r || !r.ok) {
          log.error(`doku: Fristen-Erinnerung nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
          return { error: true };
        }
        lastDay = day;
        for (const e of events) {
          await client.query(
            `INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
            [e.kind, e.id, e.fieldKey, e.stage, e.item.date]
          );
        }
        return { sent: true, day, total: events.length };
      } finally {
        await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_REMINDERS]).catch(() => {});
      }
    } catch (err) {
      log.error("doku: Fristen-Erinnerung fehlgeschlagen:", err.message);
      return { error: true };
    } finally {
      if (client) client.release();
      running = false;
    }
  }

  function start(intervalMs = TICK_MS) {
    if (!serviceAuth.canCall("settings")) return null;
    const timer = setInterval(() => { runOnce().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  return { runOnce, start };
}

module.exports = {
  EVENT, DEFAULT_STAGES, DEFAULT_STAGES_BY_FRISTART, STAGE_MIN, STAGE_MAX, MAX_STAGES,
  inSendWindow, normalizeStages, fristartKey, defaultStagesFor, effectiveStages, nextStageInfo, dueStages,
  reminderInfoFor, loadReminderConfig, buildReminderMail, createReminderJob,
};
