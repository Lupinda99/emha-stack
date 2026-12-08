// Kundenkreis und Bereitschaftspläne (Auftrag A3, Entscheidung des Betreibers): Bereitschaft gilt über alle
// Kunden — ein Konto mit beschränktem Kundenkreis gehört nicht in einen Plan.
//
//   checkSave      Prüfschritt vor dem Speichern (Anlegen/Ändern): beschränktes Konto → ablehnen; settings nicht
//                  erreichbar → neue Personen ablehnen (Bestandspersonen bleiben änderbar).
//   restrictionsOf welche Einträge eines gespeicherten Plans zu beschränkten Konten gehören (Markierung in
//                  Planansicht/Vorschau, Laufzeit).
//   excludeFor     dasselbe als exclude-Funktion für lib/oncall.js (zur Laufzeit nicht verfügbar).
//   noticeRestricted / scanPlans  Meldung an Unbeschränkte, je Plan und Konto höchstens einmal je Berliner Tag.
//
// Ein Eintrag gehört zu einem Konto, wenn Anmeldename oder exakt gleiche Mail zu genau EINEM Konto im
// settings-Verzeichnis passen (lib/owner-scope.js restrictionOf). Ein Treffer nur über den Anzeigenamen (frei
// wählbar) oder über eine Mail mehrerer Konten gilt nie als beschränkt, er erscheint als Hinweis „Zuordnung
// unsicher“. Bekannte Grenze: Wer nur mit privater Mail, Spitznamen oder Rufnummer im Plan steht, wird nicht
// erkannt — dafür muss die Kennung im Plan stehen. Schalter off und log: nichts wird abgelehnt, markiert oder
// übersprungen.
//
// Kundenkreis nicht ermittelbar (settings aus): Alarme dürfen nie still bleiben. Die Eskalation stellt eine Stufe
// höchstens HOLD_MAX_MS nach ihrer Fälligkeit zurück, danach geht sie an den Rückfall-Empfänger (sonst gilt
// „unbesetzt“, die nächste Stufe folgt) — mit Vermerk im Protokoll (lib/escalation.js).
"use strict";
const oncall = require("./oncall");

const NOTICE_GROUPS = ["admins", "tool-doku"];
const EVENT = "doku.oncall_restricted";
const SUFFIX = "übersprungen (beschränktes Konto)";

const HOLD_MAX_MS = 5 * 60 * 1000; // Obergrenze für das Zurückstellen einer Stufe, wenn der Kundenkreis fehlt
const UNKNOWN_SUFFIX = "Kundenkreis nicht prüfbar";

const label = (c) => c.name || c.email || c.phone || "?";

// Alle Kontaktangaben eines GESPEICHERTEN Plans (Zeilen aus loadPlans).
function contactsOfPlan(plan) {
  const out = [];
  for (const s of plan.shifts || []) out.push({ name: s.person_name, email: s.email, phone: s.phone, where: "Schicht" });
  for (const o of plan.overrides || []) out.push({ name: o.person_name, email: o.email, phone: o.phone, where: "Ausnahme" });
  if (plan.fallback_email || plan.fallback_phone) out.push({ name: plan.fallback_name, email: plan.fallback_email, phone: plan.fallback_phone, where: "Rückfall-Empfänger" });
  return out.map((c) => ({ ...c, key: oncall.personKey(c) }));
}

// Dasselbe für einen geprüften Plan-Rumpf (cleanPlan().value), mit „Schicht 2“ usw. als Ort.
function contactsOfValue(v) {
  const out = [];
  v.shifts.forEach((s, i) => out.push({ name: s.person_name, email: s.email, phone: s.phone, where: `Schicht ${i + 1}` }));
  v.overrides.forEach((o, i) => out.push({ name: o.person_name, email: o.email, phone: o.phone, where: `Ausnahme ${i + 1}` }));
  if (v.fallback_email || v.fallback_phone) out.push({ name: v.fallback_name, email: v.fallback_email, phone: v.fallback_phone, where: "Rückfall-Empfänger" });
  return out.map((c) => ({ ...c, key: oncall.personKey(c) }));
}

// → { unknown, unknownKeys: Set, entries: [{ key, name, accounts }], keys: Set, uncertainKeys: Set, uncertain: [...] }.
// unknown: Kundenkreis mindestens eines Eintrags nicht ermittelbar (settings); uncertain: nur über den Anzeigenamen
// (oder eine mehrfach vergebene Mail) einem beschränkten Konto ähnlich — nie ein Grund zum Überspringen.
async function restrictionsOf(session, plan) {
  const out = { unknown: false, unknownKeys: new Set(), entries: [], keys: new Set(), uncertainKeys: new Set(), uncertain: [] };
  if (!session) return out;
  for (const c of contactsOfPlan(plan)) {
    const r = await session.restrictionOf(c);
    if (r.state === "unknown") { out.unknown = true; out.unknownKeys.add(c.key); continue; }
    if (r.state === "restricted" && !out.keys.has(c.key)) {
      out.keys.add(c.key);
      out.entries.push({ key: c.key, name: label(c), accounts: r.accounts });
    }
    if ((r.uncertain || []).length && r.state !== "restricted" && !out.uncertainKeys.has(c.key)) {
      out.uncertainKeys.add(c.key);
      out.uncertain.push({ key: c.key, name: label(c), accounts: r.uncertain });
    }
  }
  return out;
}

// → { unknown, unknownKeys, entries, uncertain, exclude(person) | null }. exclude trifft nur eindeutig beschränkte
// Einträge; fallbackKey: der Rückfall-Empfänger, den ein fehlender Kundenkreis nie ausschließt.
async function excludeFor(session, plan, { degraded = false } = {}) {
  const r = await restrictionsOf(session, plan);
  const fb = plan && (plan.fallback_email || plan.fallback_phone) ? oncall.personKey({ name: plan.fallback_name, email: plan.fallback_email, phone: plan.fallback_phone }) : null;
  const drop = (k) => r.keys.has(k) || (degraded && r.unknownKeys.has(k) && k !== fb);
  const any = r.keys.size || (degraded && r.unknownKeys.size);
  return {
    unknown: r.unknown, unknownKeys: r.unknownKeys, entries: r.entries, uncertain: r.uncertain, keys: r.keys,
    exclude: any ? (p) => drop(oncall.personKey(p)) : null,
  };
}

// Ablehnender Prüfschritt vor dem Speichern. loadExisting() liefert die Personenschlüssel des bisherigen Plans
// (nur gebraucht, wenn settings fehlt). → null (in Ordnung) | { status, error, code, accounts }
async function checkSave(session, value, loadExisting = async () => new Set()) {
  if (!session) return null;
  const contacts = contactsOfValue(value);
  const unknown = [];
  for (const c of contacts) {
    const r = await session.restrictionOf(c);
    if (r.state === "restricted") {
      return {
        status: 400, code: "restricted-account", accounts: r.accounts,
        error: `${c.where}: „${label(c)}“ ist das beschränkte Konto „${r.accounts.join("“, „")}“. Bereitschaft gilt für alle Kunden — ein beschränktes Konto gehört nicht in einen Bereitschaftsplan. Bitte den Eintrag ersetzen.`,
      };
    }
    if (r.state === "unknown") unknown.push(c);
  }
  if (!unknown.length) return null;
  const existing = await loadExisting();
  const fresh = unknown.filter((c) => !existing.has(c.key));
  if (!fresh.length) return null;
  return {
    status: 503, code: "scope-unavailable", accounts: [],
    error: `Der Kundenkreis von ${[...new Set(fresh.map(label))].map((n) => `„${n}“`).join(", ")} ist nicht prüfbar (Einstellungen nicht erreichbar). Neue Personen werden erst gespeichert, wenn die Prüfung wieder möglich ist — Bestandspersonen bleiben änderbar.`,
  };
}

// Berliner Kalendertag "YYYY-MM-DD".
function berlinDay(now) {
  const p = oncall.berlinParts(now);
  const two = (n) => String(n).padStart(2, "0");
  return `${p.y}-${two(p.mo)}-${two(p.d)}`;
}

// Meldung an Unbeschränkte (settings: Gruppen OHNE Kundenkennung gehen nur an Unbeschränkte). Je Plan und Konto
// höchstens einmal je Berliner Tag: die Tabelle merkt den Tag (Migration oncall_restricted_notices), die
// Beanspruchung ist atomar. Scheitert der Versand, wird der Tag wieder freigegeben (nächster Versuch).
// entries: [{ name, accounts: [Anmeldename…] }] → { sent }
async function noticeRestricted(db, plan, entries, { stackMail, now = new Date(), baseUrl = "", log = console } = {}) {
  let sent = 0;
  if (!stackMail || typeof stackMail.notify !== "function") return { sent };
  const day = berlinDay(now);
  const byAccount = new Map();
  for (const e of entries) for (const a of e.accounts) byAccount.set(a, [...(byAccount.get(a) || []), e.name]);
  for (const [account, names] of byAccount) {
    let claimed;
    try {
      claimed = (await db.query(
        `INSERT INTO rmm_oncall_restricted_notices (plan_id, account, notified_on) VALUES ($1, $2, $3::date)
         ON CONFLICT (plan_id, account) DO UPDATE SET notified_on = EXCLUDED.notified_on
           WHERE rmm_oncall_restricted_notices.notified_on < EXCLUDED.notified_on
         RETURNING 1 AS ok`, [plan.id, account, day])).rowCount > 0;
    } catch (err) {
      log.warn(`Bereitschaft: Meldung für Plan ${plan.id} nicht beansprucht — ${err.message}`);
      continue;
    }
    if (!claimed) continue;
    const link = `${String(baseUrl).replace(/\/+$/, "")}/#/rmm/benachrichtigungen`;
    let ok = false;
    try {
      const r = await stackMail.notify({
        app: "doku", event: EVENT,
        recipients: { groups: NOTICE_GROUPS },
        subject: `Bereitschaftsplan „${plan.name}“: beschränktes Konto wird nicht alarmiert`.slice(0, 200),
        text: [
          `Im Bereitschaftsplan „${plan.name}“ steht ${[...new Set(names)].map((n) => `„${n}“`).join(", ")} — das Konto „${account}“ hat einen beschränkten Kundenkreis.`,
          "",
          "Bereitschaft gilt für alle Kunden. Bei einer Eskalation wird dieser Eintrag übersprungen (nächste Person im Dienst, sonst der Rückfall-Empfänger).",
          "Bitte den Eintrag im Plan durch ein unbeschränktes Konto ersetzen.",
          "",
          `Plan öffnen: ${link}`,
        ].join("\n"),
        url: link,
        dedupeKey: `oncall-restricted-${plan.id}-${account}-${day}`,
        // Bewusst ohne customerId: settings nimmt dann nur Unbeschränkte (nie ein beschränktes Konto).
      });
      ok = Boolean(r && r.ok);
    } catch (err) {
      log.warn(`Bereitschaft: Meldung für Plan ${plan.id} fehlgeschlagen — ${err.message}`);
    }
    if (ok) { sent++; continue; }
    await db.query(`DELETE FROM rmm_oncall_restricted_notices WHERE plan_id = $1 AND account = $2`, [plan.id, account]).catch(() => {});
  }
  return { sent };
}

// Tagesprüfung über alle Pläne: ein Eintrag, der erst nach dem Speichern beschränkt wurde, fällt auf, bevor ein
// Alarm ihn trifft. → { plans, restricted (Plan×Konto), sent }
async function scanPlans(db, { owners, stackMail, now = new Date(), baseUrl = "", log = console } = {}) {
  const out = { plans: 0, restricted: 0, sent: 0 };
  if (!owners) return out;
  const { loadPlans } = require("./escalation");
  const ids = (await db.query(`SELECT id FROM rmm_oncall_plans ORDER BY id`)).rows.map((r) => r.id);
  const plans = await loadPlans(db, ids, now);
  for (const plan of plans.values()) {
    out.plans++;
    const r = await restrictionsOf(owners, plan);
    if (!r.entries.length) continue;
    out.restricted += new Set(r.entries.flatMap((e) => e.accounts)).size;
    out.sent += (await noticeRestricted(db, plan, r.entries, { stackMail, now, baseUrl, log })).sent;
  }
  return out;
}

module.exports = { checkSave, restrictionsOf, excludeFor, noticeRestricted, scanPlans, contactsOfPlan, contactsOfValue, berlinDay, SUFFIX, UNKNOWN_SUFFIX, HOLD_MAX_MS, EVENT };
