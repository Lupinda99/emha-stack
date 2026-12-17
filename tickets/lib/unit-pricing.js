// Pauschalen je Gerät und je Benutzer (Welle 3, „Verträge mit Preis je Gerät", MSP-Modell wie
// NinjaOne/Datto): ein Vertrag trägt neben Stundensatz und Pauschale Monatspreise je Geräteklasse
// (Server, Arbeitsplatz, Netzwerkgerät, sonstige) und je Benutzer, mit Mindestmenge und optionaler
// Staffel.
//
// Zählung
//   Je Vertrag und Kalendermonat EINE Zählung (Tabelle device_counts, Migration 40) aus doku
//   (GET /api/internal/customers/:centralId/billing-counts): aktive, freigegebene RMM-Agenten und —
//   bei Zählbasis „Agenten + Doku" — dokumentierte Geräte ohne aktiven Agenten. Die Klasse ergibt
//   sich aus Rolle/Gerätetyp über die Begriffsliste (einstellbar, settings-Schlüssel unit_class_terms).
//   Vor dem Stichtag ist die Zählung vorläufig (wird bei jedem Entwurf/Tageslauf aufgefrischt und
//   blockiert das Festschreiben), ab dem Stichtag wird sie EINMAL genommen und bleibt stehen.
//   Beim Festschreiben bekommt sie die billing_run_id des Laufs; ab dann ist sie unveränderlich
//   (Trigger in Migration 40). Ein Storno lässt sie am stornierten Lauf hängen; der nächste Entwurf
//   übernimmt ihre Werte als neue offene Zählung (source „uebernommen"), statt neu zu zählen —
//   der Stichtag ist dann ja vorbei.
//
// Positionen (lib/billing.js computeDraft): je Monat, dessen Beginn im Abrechnungszeitraum liegt,
// je Klasse mit Preis eine Position „Geräte-Pauschale Server 09/2026", Menge = max(Zählung,
// Mindestmenge), Einzelpreis = Staffelpreis (Mengenstaffel: der Preis der höchsten erreichten
// Stufe gilt für alle Einheiten; Menge × Einzelpreis = Betrag, centgenau für lexoffice/sevDesk).
"use strict";
const crypto = require("crypto");
const CT = require("./contracts");
const { appName } = require("@emha/stack-core/app-names");

const DEVICE_CLASSES = ["server", "arbeitsplatz", "netzwerk", "sonstige"];
const CLASSES = [...DEVICE_CLASSES, "benutzer"];
const CLASS_LABELS = { server: "Server", arbeitsplatz: "Arbeitsplatz", netzwerk: "Netzwerkgerät", sonstige: "Sonstiges Gerät", benutzer: "Benutzer" };
const COUNT_DAY_RE = /^(monatsletzter|monatserster|tag-([2-9]|1\d|2[0-8]))$/;
const BASES = ["agenten", "agenten_doku"];
const USER_SOURCES = ["doku", "m365", "manuell"];
const MAX_QTY = 100000;
const MAX_PRICE = 10000000; // 100.000 € je Einheit und Monat
const MAX_LIST = 2000;

// Begriffe je Klasse (Teilwort, ohne Groß-/Kleinschreibung). Reihenfolge der Prüfung: Server,
// Netzwerk, Arbeitsplatz; ohne Treffer „sonstige" (dokumentierte Geräte) bzw. „arbeitsplatz"
// (Agenten — ein Agent läuft immer auf einem Rechner).
const TERM_ORDER = ["server", "netzwerk", "arbeitsplatz"];
const DEFAULT_TERMS = {
  server: ["server", "domain-controller", "domain controller", "terminal", "hyper-v", "esx", "vmware", "proxmox"],
  netzwerk: ["switch", "firewall", "router", "access point", "accesspoint", "wlan", "gateway", "unifi", "fortigate", "sophos", "lancom"],
  arbeitsplatz: ["workstation", "notebook", "laptop", "desktop", "arbeitsplatz", "pc", "client", "tablet"],
};
const TERMS_KEY = "unit_class_terms";

function isObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function int(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
}
function sha(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function parse(json, fallback) {
  try {
    const v = JSON.parse(json);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

// --- Vertrag: Konfiguration prüfen (ablehnend, vor dem Speichern) -------------------------------
// Eingabe/Speicherform:
//   { countDay, basis, userSource, manualUsers, lines: { <klasse>: { priceCents, minQty, tiers: [{ from, priceCents }], article } } }
// Klassen ohne Preis fallen weg; ohne eine einzige Klasse mit Preis ist das Ergebnis null (aus).
function validate(raw) {
  if (raw == null || raw === "") return { value: null };
  if (!isObj(raw)) return { error: "Pauschalen je Gerät/Benutzer: ungültige Angabe" };
  const countDay = raw.countDay == null || raw.countDay === "" ? "monatsletzter" : String(raw.countDay);
  if (!COUNT_DAY_RE.test(countDay)) return { error: "Stichtag: Monatsletzter, Monatserster oder ein Tag 2 bis 28" };
  const basis = raw.basis == null || raw.basis === "" ? "agenten_doku" : String(raw.basis);
  if (!BASES.includes(basis)) return { error: "Zählbasis: nur Agenten oder Agenten und dokumentierte Geräte" };
  const userSource = raw.userSource == null || raw.userSource === "" ? "doku" : String(raw.userSource);
  if (!USER_SOURCES.includes(userSource)) return { error: "Quelle der Benutzerzahl: doku, M365-Lizenzen oder manuell" };
  const lines = {};
  const src = isObj(raw.lines) ? raw.lines : {};
  for (const cls of Object.keys(src)) {
    if (!CLASSES.includes(cls)) return { error: `Unbekannte Klasse „${String(cls).slice(0, 30)}“` };
    const l = isObj(src[cls]) ? src[cls] : {};
    const label = CLASS_LABELS[cls];
    const priceCents = int(l.priceCents);
    if (priceCents == null) continue;
    if (Number.isNaN(priceCents) || priceCents < 0 || priceCents > MAX_PRICE) return { error: `${label}: Preis je Monat ungültig` };
    const minQty = int(l.minQty) ?? 0;
    if (Number.isNaN(minQty) || minQty < 0 || minQty > MAX_QTY) return { error: `${label}: Mindestmenge 0 bis ${MAX_QTY}` };
    const tiers = [];
    const rawTiers = Array.isArray(l.tiers) ? l.tiers : [];
    if (rawTiers.length > 10) return { error: `${label}: höchstens 10 Staffelstufen` };
    for (const t of rawTiers) {
      const from = int(t && t.from);
      const tp = int(t && t.priceCents);
      if (from == null || Number.isNaN(from) || from < 2 || from > MAX_QTY) return { error: `${label}: Staffel „ab“ muss eine Zahl ab 2 sein` };
      if (tp == null || Number.isNaN(tp) || tp < 0 || tp > MAX_PRICE) return { error: `${label}: Staffelpreis ungültig` };
      if (tiers.length && from <= tiers[tiers.length - 1].from) return { error: `${label}: Staffelstufen aufsteigend und ohne Doppelte angeben` };
      tiers.push({ from, priceCents: tp });
    }
    const article = String(l.article == null ? "" : l.article).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 60) || null;
    if (priceCents === 0 && !tiers.length) continue;
    lines[cls] = { priceCents, minQty, tiers, article };
  }
  let manualUsers = int(raw.manualUsers);
  if (Number.isNaN(manualUsers) || (manualUsers != null && (manualUsers < 0 || manualUsers > MAX_QTY))) return { error: `Benutzerzahl (manuell): 0 bis ${MAX_QTY}` };
  if (lines.benutzer && userSource === "manuell" && manualUsers == null) return { error: "Benutzerzahl (manuell) fehlt" };
  if (userSource !== "manuell") manualUsers = null;
  if (!Object.keys(lines).length) return { value: null };
  return { value: { countDay, basis, userSource, manualUsers, lines } };
}

function configOf(contract) {
  if (!contract || !contract.unit_pricing) return null;
  const v = validate(parse(contract.unit_pricing, null));
  return v.value || null;
}

// Braucht die Konfiguration eine Zählung aus doku? (Nur manuelle Benutzer: nein.)
function needsCount(cfg) {
  return !!cfg && Object.keys(cfg.lines).some((cls) => cls !== "benutzer" || cfg.userSource !== "manuell");
}

// --- Klassen-Zuordnung --------------------------------------------------------------------------
function normalizeTerms(raw) {
  const out = {};
  const src = isObj(raw) ? raw : {};
  for (const cls of TERM_ORDER) {
    const list = Array.isArray(src[cls]) ? src[cls] : typeof src[cls] === "string" ? src[cls].split(",") : null;
    if (!list) { out[cls] = [...DEFAULT_TERMS[cls]]; continue; }
    out[cls] = [...new Set(list.map((t) => String(t == null ? "" : t).toLowerCase().replace(/\s+/g, " ").trim().slice(0, 40)).filter(Boolean))].slice(0, 40);
  }
  return out;
}

function validateTerms(raw) {
  if (!isObj(raw)) return { error: "Zuordnung fehlt" };
  for (const cls of TERM_ORDER) {
    const v = raw[cls];
    if (v != null && !Array.isArray(v) && typeof v !== "string") return { error: `${CLASS_LABELS[cls]}: Liste von Begriffen erwartet` };
  }
  return { value: normalizeTerms(raw) };
}

function readTerms(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(TERMS_KEY);
  return normalizeTerms(row ? parse(row.value, null) : null);
}

function writeTerms(db, terms, actor) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(TERMS_KEY, JSON.stringify(terms), Date.now(), actor || null);
}

function classify(text, terms, fallback) {
  const t = String(text || "").toLowerCase();
  for (const cls of TERM_ORDER) if ((terms[cls] || []).some((w) => w && t.includes(w))) return cls;
  return fallback;
}

// Zählung aus der doku-Antwort: { classes, list, users }. `list` ist die Zählliste (Name, Klasse,
// Quelle, Typ) — ohne IPs, Seriennummern oder Benutzernamen.
function buildCount(data, cfg, terms) {
  const classes = { server: 0, arbeitsplatz: 0, netzwerk: 0, sonstige: 0 };
  const list = [];
  const agents = Array.isArray(data && data.agents) ? data.agents : [];
  for (const a of agents) {
    const kind = [a.role, a.deviceType, a.os].filter(Boolean).join(" · ");
    const cls = classify(kind, terms, "arbeitsplatz");
    classes[cls] += 1;
    list.push({ name: String(a.name || "Agent").slice(0, 200), cls, source: "agent", kind: kind.slice(0, 120) });
  }
  if (cfg.basis === "agenten_doku") {
    const devices = Array.isArray(data && data.devices) ? data.devices : [];
    for (const d of devices) {
      const kind = String(d.kind || "").slice(0, 120);
      const cls = classify(kind, terms, "sonstige");
      classes[cls] += 1;
      list.push({ name: String(d.name || "Gerät").slice(0, 200), cls, source: "doku", kind });
    }
  }
  list.sort((x, y) => DEVICE_CLASSES.indexOf(x.cls) - DEVICE_CLASSES.indexOf(y.cls) || x.name.localeCompare(y.name, "de"));
  const u = isObj(data && data.users) ? data.users : {};
  const users = {
    documented: Number.isInteger(u.documented) ? u.documented : null,
    m365Licensed: Number.isInteger(u.m365Licensed) ? u.m365Licensed : null,
  };
  return { classes, list: list.slice(0, MAX_LIST), users, truncated: list.length > MAX_LIST };
}

// --- Monate und Stichtag ------------------------------------------------------------------------
function monthStartOf(day) {
  return `${day.slice(0, 7)}-01`;
}

function previousMonthStart(day) {
  return CT.addMonths(monthStartOf(day), -1);
}

function countDayOf(monthStart, rule) {
  if (rule === "monatserster") return monthStart;
  if (rule && rule.startsWith("tag-")) return `${monthStart.slice(0, 8)}${String(Number(rule.slice(4))).padStart(2, "0")}`;
  return CT.addDays(CT.addMonths(monthStart, 1), -1);
}

function monthLabel(monthStart) {
  return `${monthStart.slice(5, 7)}/${monthStart.slice(0, 4)}`;
}

// Kalendermonate, deren Beginn in [from, to] liegt — ab dem Monat des Vertragsbeginns, solange
// der Vertrag aktiv und nicht vor Monatsbeginn abgelaufen ist.
function unitWindows(contract, cfg, from, to) {
  if (!cfg || !contract.active || !CT.isIsoDay(contract.period_start)) return [];
  const first = monthStartOf(contract.period_start);
  const out = [];
  let m = monthStartOf(from) < from ? CT.addMonths(monthStartOf(from), 1) : monthStartOf(from);
  if (m < first) m = first;
  for (let guard = 0; m <= to && guard < 240; guard += 1) {
    if (!(CT.isIsoDay(contract.renews_at) && contract.renews_at < m)) {
      out.push({ start: m, end: CT.addMonths(m, 1), countDay: countDayOf(m, cfg.countDay) });
    }
    m = CT.addMonths(m, 1);
  }
  return out;
}

// Menge und Preis einer Klasse: Mindestmenge, dann Mengenstaffel.
function priceFor(line, counted) {
  const qty = Math.max(counted || 0, line.minQty || 0);
  let unit = line.priceCents;
  for (const t of line.tiers || []) if (qty >= t.from) unit = t.priceCents;
  return { qty, unitPriceCents: unit, amountCents: qty * unit, minApplied: qty > (counted || 0) };
}

function userCount(cfg, count) {
  if (cfg.userSource === "manuell") return cfg.manualUsers;
  const users = count ? parse(count.users_json, {}) : {};
  return cfg.userSource === "m365" ? (Number.isInteger(users.m365Licensed) ? users.m365Licensed : null) : (Number.isInteger(users.documented) ? users.documented : null);
}

// --- Zählungen in der Datenbank ----------------------------------------------------------------
function openCount(db, contractId, monthStart) {
  return db.prepare("SELECT * FROM device_counts WHERE contract_id = ? AND period_start = ? AND billing_run_id IS NULL").get(contractId, monthStart) || null;
}

// Nachträglich gezählt (Review Welle 3): eine feste Zählung, deren Zähltag NACH dem Stichtag liegt
// (Tageslauf am Stichtag fehlgeschlagen, erster Entwurf erst später, „Jetzt zählen“ nach dem
// Stichtag). Sie zeigt den Gerätestand des Zähltags, nicht den des Stichtags — Vorschau, Entwurf,
// Zählliste und Zähldialog sagen das dazu. Liefert den Zähltag (JJJJ-MM-TT) oder null. Eine
// übernommene Zählung (Storno) trägt den Zähltag ihrer Vorlage.
function lateOf(r) {
  if (!r || r.provisional || r.source === "demo") return null;
  const day = CT.todayIso(r.taken_at);
  return day > r.count_day ? day : null;
}

function countRow(r, { withList = false } = {}) {
  if (!r) return null;
  const out = {
    id: r.id, contractId: r.contract_id, customerId: r.customer_ref, periodStart: r.period_start, periodEnd: r.period_end, countDay: r.count_day,
    provisional: !!r.provisional, demo: !!r.demo, source: r.source, classes: parse(r.classes_json, {}), users: parse(r.users_json, {}),
    sha256: r.content_sha256, takenAt: r.taken_at, takenBy: r.taken_by, billingRunId: r.billing_run_id || null, copiedFrom: r.copied_from || null,
    lateOn: lateOf(r),
  };
  if (withList) out.list = parse(r.list_json, []);
  return out;
}

function storeCount(db, { contract, window, count, provisional, demo, source, now, actor, copiedFrom = null, takenAt = null }) {
  const content = { classes: count.classes, users: count.users, list: count.list, countDay: window.countDay, provisional: !!provisional, demo: !!demo };
  const hash = sha(content);
  return db.transaction(() => {
    const open = openCount(db, contract.id, window.start);
    const vals = [window.end, window.countDay, provisional ? 1 : 0, demo ? 1 : 0, source, JSON.stringify(count.classes), JSON.stringify(count.users), JSON.stringify(count.list), hash, takenAt || now, actor || null, copiedFrom];
    if (open) {
      db.prepare(
        `UPDATE device_counts SET period_end = ?, count_day = ?, provisional = ?, demo = ?, source = ?, classes_json = ?, users_json = ?, list_json = ?, content_sha256 = ?, taken_at = ?, taken_by = ?, copied_from = ?
          WHERE id = ? AND billing_run_id IS NULL`
      ).run(...vals, open.id);
      return open.id;
    }
    return db.prepare(
      `INSERT INTO device_counts (customer_ref, contract_id, period_start, period_end, count_day, provisional, demo, source, classes_json, users_json, list_json, content_sha256, taken_at, taken_by, copied_from)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(contract.customer_id, contract.id, window.start, ...vals).lastInsertRowid;
  })();
}

// Schon (nicht storniert) abgerechnete Klassen-Monate eines Vertrags: Set "klasse:monatsbeginn".
function billedUnits(db, contractId) {
  const rows = db.prepare(
    `SELECT i.detail_json FROM billing_run_items i JOIN billing_runs r ON r.id = i.run_id
      WHERE i.contract_id = ? AND i.kind IN ('geraete','benutzer') AND r.status IN ('festgeschrieben','uebertragen')`
  ).all(contractId);
  const out = new Set();
  for (const r of rows) {
    const d = parse(r.detail_json, {});
    if (d.cls && d.periodStart) out.add(`${d.cls}:${d.periodStart}`);
  }
  return out;
}

function unitContracts(db, customerId) {
  return db.prepare("SELECT * FROM contracts WHERE customer_id = ? AND unit_pricing IS NOT NULL ORDER BY id").all(customerId)
    .map((c) => ({ contract: c, cfg: configOf(c) })).filter((x) => x.cfg);
}

// Zählungen für [from, to] sicherstellen (vor Vorschau, Entwurf, Neu rechnen und im Tageslauf).
// fetchCounts(customerId) → { available, demo, agents, devices, users } (lib/doku-devices.js).
// force: auch eine schon feste, noch nicht festgeschriebene Zählung neu nehmen („Neu zählen").
async function ensureCounts(db, { customerId, from, to, fetchCounts, isDemo = false, now = Date.now(), actor = null, force = false, onlyContractId = null }) {
  const today = CT.todayIso(now);
  const result = { taken: 0, kept: 0, failed: null };
  let fetched;
  const fetchOnce = async () => {
    if (fetched === undefined) {
      try {
        fetched = fetchCounts ? await fetchCounts(customerId) : { available: false, reason: "nicht-eingerichtet" };
      } catch (err) {
        fetched = { available: false, reason: (err && err.message) || "fehler" };
      }
    }
    return fetched;
  };
  const terms = readTerms(db);
  for (const { contract, cfg } of unitContracts(db, customerId)) {
    if (onlyContractId && contract.id !== onlyContractId) continue;
    if (!needsCount(cfg)) continue;
    const billed = billedUnits(db, contract.id);
    for (const w of unitWindows(contract, cfg, from, to)) {
      if (Object.keys(cfg.lines).every((cls) => billed.has(`${cls}:${w.start}`))) continue;
      const open = openCount(db, contract.id, w.start);
      if (open && open.source === "demo" && !force) { result.kept += 1; continue; }
      if (open && !open.provisional && !force) { result.kept += 1; continue; }
      const reached = today >= w.countDay;
      if (!open && reached) {
        // Nach einem Storno: die Zählung des stornierten Laufs übernehmen, nicht neu zählen.
        const prior = db.prepare("SELECT * FROM device_counts WHERE contract_id = ? AND period_start = ? AND billing_run_id IS NOT NULL AND provisional = 0 ORDER BY id DESC LIMIT 1").get(contract.id, w.start);
        if (prior) {
          storeCount(db, {
            contract, window: w, count: { classes: parse(prior.classes_json, {}), users: parse(prior.users_json, {}), list: parse(prior.list_json, []) },
            provisional: false, demo: !!prior.demo, source: "uebernommen", now, actor, copiedFrom: prior.id, takenAt: prior.taken_at,
          });
          result.taken += 1;
          continue;
        }
      }
      const data = await fetchOnce();
      if (!data || !data.available) { result.failed = (data && data.reason) || "nicht-erreichbar"; continue; }
      storeCount(db, { contract, window: w, count: buildCount(data, cfg, terms), provisional: !reached, demo: !!(isDemo || data.demo), source: "doku", now, actor });
      result.taken += 1;
    }
  }
  return result;
}

// --- Positionen für den Entwurf (synchron, liest nur gespeicherte Zählungen) ---------------------
// Liefert Positionen im Format von lib/billing.js; warn(code, text, opts) wie dort.
function draftItems(db, contract, from, to, { money, warn }) {
  const cfg = configOf(contract);
  if (!cfg) return [];
  const items = [];
  const billed = billedUnits(db, contract.id);
  for (const w of unitWindows(contract, cfg, from, to)) {
    const classes = Object.keys(cfg.lines).filter((cls) => !billed.has(`${cls}:${w.start}`));
    if (!classes.length) continue;
    const count = needsCount(cfg) ? openCount(db, contract.id, w.start) : null;
    const label = monthLabel(w.start);
    if (needsCount(cfg) && !count) {
      warn("zaehlung_fehlt", `Vertrag „${contract.name}“: keine Gerätezählung für ${label} — doku nicht erreichbar oder Kunde dort unbekannt. Später „Neu rechnen“.`, { blocking: true, once: `cnt:${contract.id}:${w.start}` });
    }
    if (count && count.provisional) {
      warn("zaehlung_vorlaeufig", `Vertrag „${contract.name}“: Stichtag ${isoDe(w.countDay)} für ${label} noch nicht erreicht — vorläufige Zählung, Festschreiben erst ab dem Stichtag.`, { blocking: true, once: `prov:${contract.id}:${w.start}` });
    }
    const late = lateOf(count);
    if (late) {
      warn("zaehlung_nachtraeglich", `Vertrag „${contract.name}“: Zählung für ${label} nachträglich am ${isoDe(late)} genommen (Stichtag ${isoDe(w.countDay)}) — Gerätestand des Zähltags. Bitte prüfen.`, { once: `late:${contract.id}:${w.start}` });
    }
    if (count && count.demo) {
      warn("zaehlung_demo", `Vertrag „${contract.name}“: Zählung eines Demo-Kunden — nur Vorschau, wird nie festgeschrieben.`, { blocking: true, once: `demo:${contract.id}` });
    }
    const counted = count ? parse(count.classes_json, {}) : {};
    for (const cls of CLASSES.filter((k) => classes.includes(k))) {
      const line = cfg.lines[cls];
      let n;
      if (cls === "benutzer") {
        n = userCount(cfg, count);
        if (n == null) {
          if (count || cfg.userSource === "manuell") warn("benutzer_fehlt", `Vertrag „${contract.name}“: keine Benutzerzahl (${cfg.userSource === "m365" ? `keine M365-Lizenzdaten in ${appName("doku")}` : "Quelle leer"}) für ${label}.`, { blocking: true, once: `usr:${contract.id}:${w.start}` });
          continue;
        }
      } else {
        if (!count) continue;
        n = Number.isInteger(counted[cls]) ? counted[cls] : 0;
      }
      const p = priceFor(line, n);
      if (!p.qty) continue;
      const word = cls === "benutzer" ? "Benutzer-Pauschale" : `Geräte-Pauschale ${CLASS_LABELS[cls]}`;
      items.push({
        kind: cls === "benutzer" ? "benutzer" : "geraete", sourceTable: "contracts", sourceId: contract.id, sourceKey: `einheit:${contract.id}:${cls}:${w.start}`,
        ticketId: null, ticketNumber: null, contractId: contract.id, contractName: contract.name, day: w.start,
        text: `${contract.name}: ${word} ${label}${p.minApplied ? ` (gezählt ${n}, Mindestmenge ${line.minQty})` : ""}`,
        detail: {
          periodStart: w.start, periodEnd: w.end, cls, counted: n, minQty: line.minQty, countDay: w.countDay,
          countId: count ? count.id : null, countSha: count ? count.content_sha256 : null, lateOn: late, userSource: cls === "benutzer" ? cfg.userSource : null,
        },
        minutes: null, qtyMilli: p.qty * 1000, unit: cls === "benutzer" ? "Benutzer" : "Gerät", unitPriceCents: p.unitPriceCents, amountCents: p.amountCents,
        taxRateBp: money.taxRateBp, articleRef: line.article || money.billingArticle, mode: "einheit",
      });
    }
  }
  return items;
}

function isoDe(iso) {
  return iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "";
}

// Beim Festschreiben (in der Transaktion von finalize): die Zählungen der Positionen an den Lauf
// binden. Jede muss noch offen und fest sein — sonst hat sich zwischen Entwurf und Festschreiben
// etwas geändert (die Prüfsumme deckt countSha zwar schon ab; das hier ist die harte Sperre).
function lockCounts(db, runId, items) {
  const ids = [...new Set(items.filter((it) => (it.kind === "geraete" || it.kind === "benutzer") && it.detail && it.detail.countId).map((it) => it.detail.countId))];
  const lock = db.prepare("UPDATE device_counts SET billing_run_id = ? WHERE id = ? AND billing_run_id IS NULL AND provisional = 0 AND demo = 0");
  for (const id of ids) if (lock.run(runId, id).changes !== 1) return false;
  return true;
}

// Aktuelle Zählung eines Vertrags (laufender Monat, sonst die jüngste) mit voraussichtlichem
// Monatsbetrag — für Vertragsliste und Kundenakte.
function currentOverview(db, contract, today = CT.todayIso()) {
  const cfg = configOf(contract);
  if (!cfg) return null;
  const month = monthStartOf(today);
  const count = needsCount(cfg)
    ? db.prepare("SELECT * FROM device_counts WHERE contract_id = ? AND period_start <= ? ORDER BY period_start DESC, (billing_run_id IS NULL) DESC, id DESC LIMIT 1").get(contract.id, month) || null
    : null;
  const counted = count ? parse(count.classes_json, {}) : {};
  const lines = [];
  let total = 0;
  let complete = true;
  for (const cls of CLASSES.filter((k) => cfg.lines[k])) {
    const n = cls === "benutzer" ? userCount(cfg, count) : count ? (Number.isInteger(counted[cls]) ? counted[cls] : 0) : null;
    if (n == null) { complete = false; lines.push({ cls, label: CLASS_LABELS[cls], counted: null }); continue; }
    const p = priceFor(cfg.lines[cls], n);
    total += p.amountCents;
    lines.push({ cls, label: CLASS_LABELS[cls], counted: n, qty: p.qty, unitPriceCents: p.unitPriceCents, amountCents: p.amountCents, minApplied: p.minApplied });
  }
  return {
    countDay: cfg.countDay, basis: cfg.basis, userSource: cfg.userSource,
    count: countRow(count), lines, netCents: complete ? total : null, complete,
  };
}

function summaryText(ov, { withPrices }) {
  const parts = ov.lines.filter((l) => l.counted != null && l.counted > 0).map((l) => `${l.counted} ${l.cls === "benutzer" ? "Benutzer" : l.label}`);
  const counts = parts.length ? parts.join(" · ") : "noch keine Zählung";
  if (!withPrices || ov.netCents == null) return counts;
  return `${counts} · ≈ ${(ov.netCents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" })}/Monat`;
}

// Zählliste als CSV (Anlage zum Lauf): Vertrag; Monat; Stichtag; Klasse; Gerät; Quelle; Typ.
function listCsv(rows, contractNames) {
  const cell = (v) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [["Vertrag", "Monat", "Stichtag", "Gezählt am", "Hinweis", "Klasse", "Gerät", "Quelle", "Typ"].join(";")];
  for (const r of rows) {
    const taken = new Date(r.taken_at).toISOString().slice(0, 10);
    const late = lateOf(r);
    const note = late ? `nachträglich am ${isoDe(late)}` : r.provisional ? "vorläufig" : "";
    for (const d of parse(r.list_json, [])) {
      lines.push([contractNames.get(r.contract_id) || `Vertrag ${r.contract_id}`, monthLabel(r.period_start), isoDe(r.count_day), isoDe(taken), note, CLASS_LABELS[d.cls] || d.cls, d.name, d.source === "agent" ? "RMM-Agent" : "Dokumentation", d.kind].map(cell).join(";"));
    }
    const users = parse(r.users_json, {});
    if (users.documented != null || users.m365Licensed != null) {
      lines.push([contractNames.get(r.contract_id) || "", monthLabel(r.period_start), isoDe(r.count_day), isoDe(taken), note, "Benutzer", `doku: ${users.documented ?? "—"}, M365 lizenziert: ${users.m365Licensed ?? "—"}`, "Zählwert", ""].map(cell).join(";"));
    }
  }
  return Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8");
}

module.exports = {
  CLASSES, DEVICE_CLASSES, CLASS_LABELS, DEFAULT_TERMS, TERMS_KEY, BASES, USER_SOURCES,
  validate, configOf, lateOf, needsCount, normalizeTerms, validateTerms, readTerms, writeTerms, classify, buildCount,
  countDayOf, monthStartOf, previousMonthStart, unitWindows, priceFor, openCount, countRow, storeCount, ensureCounts, draftItems, lockCounts,
  currentOverview, summaryText, listCsv, unitContracts,
};
