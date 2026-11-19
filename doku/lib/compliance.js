// compliance.js — Grundschutz (Paket G2, Welle G 2026-10-02): Soll-Vorgaben je Richtlinie und der
// Vergleich mit dem, was ein Gerät meldet. Nur Vergleich und Anzeige — nichts hier deinstalliert oder
// behebt etwas; Handlungen gehen als Übergabe in die vorhandenen Wege (Skriptbibliothek, Bedenkzeit).
//
// REIN: keine Datenbank, keine Uhr außer dem übergebenen `now`, keine node_modules. Die Eingaben (das
// „Gerätebild“) sammelt lib/compliance-store.js; getestet in compliance.test.js.
//
// Regeln hängen an einer Ebene der Richtlinien (rmm_policies, Migration 022/067): je Ebene und Regelart
// höchstens eine Zeile, die genaueste Ebene gewinnt (effectiveRules) — wie eine Einstellung der
// Richtlinie. Eine abgeschaltete Regel auf einer tieferen Ebene nimmt die Vorgabe von oben zurück.
//
// Gerätebild (alles optional; was fehlt, ergibt „unbekannt“ — nie ein geratenes „erfüllt“):
//   role       Geräterolle (policies.ROLES) — für „gilt für: nur Server / nur Arbeitsplätze“
//   software   { at, list: [{ name, version }] }           Programmliste (SOFTWARE_LIST, täglich)
//   patches    { at, ages: [Tage] }                         letzte Update-Suche; Alter der ausstehenden
//                                                          kritischen/wichtigen Updates (nicht abgelehnt)
//   metrics    { at, pendingReboot, rebootDays, bitlocker, firewallOk }   letzter Messwert des Agenten
//   av         { at, status, text, product, sigAgeDays, sigState, defender: { present, passive, tamper },
//                firewallProfiles: { domain, private, public } }          Virenschutz-Überwachung (av.js)
//   backup     { monitoring, at, jobs, staleDays }           Backup-Überwachung (backups.js)
//   security   normalizeSecurity(...)                        Inventar-Block ab Agent 2.8
//                                                            (docs/rmm/grundschutz-felder.md)
// Ein Stand älter als STALE_DAYS zählt nicht als Befund (Nachweis: ein seit Wochen stilles Gerät ist
// nicht „erfüllt“, sondern unbekannt).
"use strict";

const { SCOPES } = require("../rmm/policies");
const { compareVersions } = require("./rmm-overview-text");

const STALE_DAYS = 30;
const DAY_MS = 86400000;
const SEVERITIES = ["low", "medium", "high"];
const SEVERITY_LABELS = Object.freeze({ low: "niedrig", medium: "mittel", high: "hoch" });
const APPLIES_TO = Object.freeze({ all: "alle Geräte", servers: "nur Server", workstations: "nur Arbeitsplätze und Notebooks" });
const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);
const STATES = ["ok", "deviation", "unknown"];
const PROFILE_LABELS = Object.freeze({ domain: "Domäne", private: "Privat", public: "Öffentlich" });
const LIMITS = Object.freeze({ patternLength: 200, listMax: 100, starsMax: 10, accountLength: 256, detailItems: 10, itemLength: 160 });
const AGENT28_TEXT = "Liefert der Agent ab Version 2.8.";
const AGENT29_TEXT = "Liefert der Agent ab Version 2.9.";

// Der Katalog. `fields` beschreibt die Einstellungen je Regelart für Prüfung und Formular; `agent28`
// markiert Regelarten, deren Zustand erst der Inventar-Block `security` von Agent 2.8 vollständig liefert.
const RULE_KINDS = Object.freeze({
  forbidden_software: {
    label: "Verbotene Software", group: "Software", severity: "high",
    help: "Ist ein passendes Programm installiert, ist das eine Abweichung. Typisch: private Fernwartung (TeamViewer, AnyDesk) und Tauschbörsen — die häufigsten Einbruchswege.",
    fields: { patterns: { type: "patterns", min: 1, label: "Programme (je Zeile ein Muster)", help: "Name wie in der Programmliste; * steht für beliebige Zeichen, z. B. TeamViewer* findet auch „TeamViewer 15“. Groß- und Kleinschreibung zählt nicht." } },
  },
  required_software: {
    label: "Pflicht-Software", group: "Software", severity: "medium",
    help: "Fehlt eines der Programme, ist das eine Abweichung — etwa der Backup- oder Virenschutz-Agent eines Herstellers.",
    fields: { patterns: { type: "patterns", min: 1, label: "Programme (je Zeile ein Muster)", help: "Jedes Muster muss mindestens ein installiertes Programm treffen. * steht für beliebige Zeichen." } },
  },
  min_version: {
    label: "Mindestversion", group: "Software", severity: "medium",
    help: "Ist ein Programm installiert, muss es mindestens diese Version haben. Nicht installiert heißt: die Vorgabe greift nicht.",
    fields: { items: { type: "versions", min: 1, label: "Programm = Version (je Zeile eins)", help: "Zum Beispiel „Google Chrome = 120“ oder „7-Zip* = 23.1“. Verglichen wird Abschnitt für Abschnitt als Zahl." } },
  },
  av_active: {
    label: "Virenschutz aktiv", group: "Schutz", severity: "high",
    help: "Ein Virenschutz ist aktiv und der Echtzeitschutz an. Quelle: die Virenschutz-Überwachung (herstellerunabhängig).",
    fields: {},
  },
  av_signatures_max_days: {
    label: "Virenschutz-Signaturen aktuell", group: "Schutz", severity: "medium",
    help: "Die Signaturen sind höchstens so viele Tage alt. Bei Drittprodukten ohne Altersangabe zählt, was das Produkt dem Sicherheitscenter meldet.",
    fields: { days: { type: "int", min: 1, max: 60, default: 7, label: "Höchstens … Tage alt" } },
  },
  defender_tamper_protection: {
    label: "Manipulationsschutz an (Microsoft Defender)", group: "Schutz", severity: "medium", agent28: true,
    agent28Note: "Vollständig ab Agent 2.8; bis dahin aus der Virenschutz-Überwachung, wo Microsoft Defender aktiv ist.",
    help: "Der Manipulationsschutz verhindert, dass Schadsoftware Microsoft Defender abschaltet. Gilt nur, wo Defender der aktive Virenschutz ist.",
    fields: {},
  },
  backup_last_success_max_days: {
    label: "Datensicherung erfolgreich", group: "Datensicherung", severity: "high",
    help: "Die letzte erfolgreiche Sicherung ist höchstens so viele Tage alt; ohne überwachten Sicherungsauftrag ist das eine Abweichung. Quelle: die Backup-Überwachung.",
    fields: { days: { type: "int", min: 1, max: 90, default: 3, label: "Höchstens … Tage alt" } },
  },
  patch_backlog_max_days: {
    label: "Windows-Updates eingespielt", group: "Updates", severity: "medium",
    help: "Kein kritisches oder wichtiges Windows-Update steht länger als so viele Tage aus. Abgelehnte Updates zählen nicht.",
    fields: { days: { type: "int", min: 1, max: 365, default: 30, label: "Höchstens … Tage offen" } },
  },
  reboot_pending_max_days: {
    label: "Neustart nicht überfällig", group: "Updates", severity: "low",
    help: "Ein ausstehender Neustart (meist nach Updates) wartet höchstens so viele Tage.",
    fields: { days: { type: "int", min: 1, max: 90, default: 14, label: "Höchstens … Tage ausstehend" } },
  },
  disk_encryption: {
    label: "Systemlaufwerk verschlüsselt", group: "System", severity: "high",
    help: "BitLocker schützt das Systemlaufwerk. Quelle: die Messwerte des Agenten.",
    fields: {},
  },
  firewall_all_profiles: {
    label: "Firewall in allen Profilen an", group: "System", severity: "high",
    help: "Die Windows-Firewall ist in den Profilen Domäne, Privat und Öffentlich an.",
    fields: {},
  },
  smb1_disabled: {
    label: "SMBv1 aus", group: "System", severity: "high", agent28: true,
    help: "Das veraltete Dateifreigabe-Protokoll SMBv1 ist abgeschaltet (Einfallstor früherer Erpressungswellen).",
    fields: {},
  },
  rdp_disabled_or_nla: {
    label: "Remotedesktop aus oder mit NLA", group: "System", severity: "high", agent28: true,
    help: "Remotedesktop ist aus — oder nur mit vorgeschalteter Anmeldung (Netzwerkebenen-Authentifizierung, NLA) erreichbar.",
    fields: {},
  },
  local_admins_allowlist: {
    label: "Nur erlaubte lokale Administratoren", group: "System", severity: "high", agent28: true,
    help: "Jedes Mitglied der lokalen Gruppe Administratoren steht auf dieser Liste. Ohne \\ zählt nur der Kontoname (z. B. Administrator), mit \\ der ganze Name (z. B. KUNDE\\Domänen-Admins). * steht für beliebige Zeichen.",
    fields: { allowed: { type: "accounts", min: 1, label: "Erlaubte Konten (je Zeile eins)", help: "Zum Beispiel Administrator, emha-admin, KUNDE\\Domänen-Admins." } },
  },
  screen_lock_max_minutes: {
    label: "Bildschirmsperre", group: "System", severity: "medium", agent28: true,
    help: "Der Bildschirm sperrt sich nach höchstens so vielen Minuten ohne Eingabe.",
    fields: { minutes: { type: "int", min: 1, max: 240, default: 15, label: "Spätestens nach … Minuten" } },
  },
  // Agent 2.9 (Inventar-Tiefe, Migration 080): Zustand aus dem Block hardware (lib/hardware-inventory.js).
  tpm_ready: {
    label: "TPM 2.0 vorhanden und bereit", group: "System", severity: "medium", agentNote: "Liefert der Agent ab Version 2.9. Bis dahin steht der Zustand auf „unbekannt“.",
    help: "Ein TPM 2.0 ist vorhanden, eingeschaltet und aktiviert — Voraussetzung für Windows 11, BitLocker ohne Kennwort und Windows Hello.",
    fields: {},
  },
  secure_boot_on: {
    label: "Secure Boot an", group: "System", severity: "medium", agentNote: "Liefert der Agent ab Version 2.9. Bis dahin steht der Zustand auf „unbekannt“.",
    help: "Die UEFI-Firmware startet nur signierte Bootlader — schützt vor Bootkits. Geräte mit altem BIOS-Start können es nicht und bleiben „unbekannt“.",
    fields: {},
  },
});
const KINDS = Object.freeze(Object.keys(RULE_KINDS));
const GROUPS = Object.freeze(["Software", "Schutz", "Datensicherung", "Updates", "System"]);

// Vorlage „Grundschutz“ (Spec G2): die häufigsten Einbruchswege bei kleinen Firmen. Nur ein Startwert
// im Formular — gespeichert wird, was danach dort steht (validateRules wie immer).
const TEMPLATES = Object.freeze({
  grundschutz: {
    label: "Vorlage Grundschutz",
    description: "Verbietet private Fernwartung und Tauschbörsen, verlangt Virenschutz, Datensicherung (Server), Updates ≤ 30 Tage, Neustart ≤ 14 Tage, BitLocker, SMBv1 aus, Remotedesktop aus oder mit NLA, Manipulationsschutz, Firewall in allen Profilen und Bildschirmsperre ≤ 15 Minuten.",
    rules: {
      forbidden_software: { active: true, severity: "high", config: { patterns: ["TeamViewer*", "AnyDesk*", "RustDesk*", "Splashtop Personal*", "uTorrent*"], applies_to: "all" } },
      av_active: { active: true, severity: "high", config: { applies_to: "all" } },
      av_signatures_max_days: { active: true, severity: "medium", config: { days: 7, applies_to: "all" } },
      backup_last_success_max_days: { active: true, severity: "high", config: { days: 3, applies_to: "servers" } },
      patch_backlog_max_days: { active: true, severity: "medium", config: { days: 30, applies_to: "all" } },
      reboot_pending_max_days: { active: true, severity: "low", config: { days: 14, applies_to: "all" } },
      disk_encryption: { active: true, severity: "high", config: { applies_to: "all" } },
      smb1_disabled: { active: true, severity: "high", config: { applies_to: "all" } },
      rdp_disabled_or_nla: { active: true, severity: "high", config: { applies_to: "all" } },
      defender_tamper_protection: { active: true, severity: "medium", config: { applies_to: "all" } },
      firewall_all_profiles: { active: true, severity: "high", config: { applies_to: "all" } },
      screen_lock_max_minutes: { active: true, severity: "medium", config: { minutes: 15, applies_to: "all" } },
    },
  },
});

// --- kleine Helfer -------------------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const days = (n) => Math.floor(Number(n));
// Alter in ganzen Tagen — knapp über der Grenze (3,4 Tage bei erlaubten 3) heißt es „über 3“, damit Zahl
// und Urteil nie widersprechen. many: „Tagen“ (seit …) oder „Tage“ (… alt).
const ageText = (age, limit, many) => (days(age) > limit ? plural(days(age), "Tag", many) : `über ${plural(limit, "Tag", many)}`);
const BERLIN_DATE = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
const deDate = (v) => {
  const t = Date.parse(v);
  return Number.isFinite(t) ? BERLIN_DATE.format(new Date(t)) : "";
};

// „A, B, C und 2 weitere“ — höchstens `max` Einträge ausgeschrieben.
function listText(items, max) {
  const list = items.slice(0, max);
  const rest = items.length - list.length;
  return `${list.join(", ")}${rest > 0 ? ` und ${rest} ${rest === 1 ? "weiteres" : "weitere"}` : ""}`;
}

function out(state, text, extra = {}) {
  return { state, detail: { text: String(text).slice(0, 300), ...extra } };
}

// Alter eines Zeitpunkts in Tagen; null ohne gültige Zeit.
function ageDays(at, now) {
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? (now - t) / DAY_MS : null;
}
// null = frisch genug; sonst der Befund „unbekannt“ mit Stand.
function staleCheck(at, now, what) {
  const age = ageDays(at, now);
  if (age === null) return null;
  if (age > STALE_DAYS) return out("unknown", `${what} älter als ${STALE_DAYS} Tage (Stand ${deDate(at)})`);
  return null;
}

// --- Namen, Muster, Versionen ----------------------------------------------------------------------------
// Vergleichsform eines Programm- oder Kontonamens: Unicode vereinheitlicht, µ/μ als u (µTorrent), Leerraum
// zusammengefasst, klein.
function normalizeName(s) {
  return String(s ?? "").normalize("NFKC").replace(/[µμ]/g, "u").replace(/\s+/g, " ").trim().toLowerCase();
}

// Platzhalter * ohne regulären Ausdruck (kein Rückverfolgen): Anfang, Ende und die Teile dazwischen der
// Reihe nach. Ohne * muss der ganze Name passen.
function matchPattern(pattern, name) {
  const p = normalizeName(pattern);
  if (!p) return false;
  const n = normalizeName(name);
  const parts = p.split("*");
  if (parts.length === 1) return n === p;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first.length + last.length > n.length) return false;
  if (!n.startsWith(first) || !n.endsWith(last)) return false;
  let pos = first.length;
  const end = n.length - last.length;
  for (let i = 1; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const at = n.indexOf(part, pos);
    if (at === -1 || at + part.length > end) return false;
    pos = at + part.length;
  }
  return true;
}

// Kontonamen „DOMÄNE\Name“: ein Muster ohne \ vergleicht nur den Kontonamen, mit \ den ganzen Namen.
function matchAccount(pattern, account) {
  const p = String(pattern || "");
  if (p.includes("\\")) return matchPattern(p, account);
  const a = String(account || "");
  return matchPattern(p, a.slice(a.lastIndexOf("\\") + 1));
}

// Erste Zahlenfolge „1.2.3“ einer Versionsangabe; Zusätze wie „(x64)“ oder „v“ fallen weg.
function versionCore(v) {
  const m = String(v ?? "").match(/\d+(?:\.\d+)*/);
  return m ? m[0] : null;
}
// true/false, oder null, wenn eine der Versionen keine Zahl enthält.
function versionAtLeast(installed, required) {
  const a = versionCore(installed);
  const b = versionCore(required);
  if (!a || !b) return null;
  return compareVersions(a, b) >= 0;
}

function softwareText(s) {
  const name = String(s.name || "").trim();
  const version = String(s.version || "").trim();
  const text = version && !name.includes(version) ? `${name} ${version}` : name;
  return text.slice(0, LIMITS.itemLength);
}

// --- Bewertung je Regelart ---------------------------------------------------------------------------------
function softwareGate(device, now) {
  const s = device.software;
  if (!s || !Array.isArray(s.list) || (!s.at && !s.list.length)) return out("unknown", "Softwareliste noch nicht erfasst");
  return staleCheck(s.at, now, "Softwareliste");
}

function avGate(device, now) {
  const a = device.av;
  if (!a || !a.at) return out("unknown", "Virenschutz-Überwachung liefert noch kein Ergebnis");
  if (a.status === "off") return out("unknown", "Virenschutz-Überwachung in der Richtlinie ausgeschaltet");
  const stale = staleCheck(a.at, now, "Ergebnis der Virenschutz-Überwachung");
  if (stale) return stale;
  if (a.status === "unknown" || !a.status) return out("unknown", "Virenschutz-Überwachung liefert noch kein Ergebnis");
  return null;
}

function metricsGate(device, now) {
  const m = device.metrics;
  if (!m || !m.at) return out("unknown", "Noch keine Messwerte vom Agenten");
  return staleCheck(m.at, now, "Letzter Messwert");
}

// Felder des Blocks `security` (Agent 2.8). Ohne Block (älterer Agent): unbekannt mit dem Hinweis „ab Agent
// 2.8“. Mit Block, aber Feld null: der Agent hat den Wert nicht ermitteln können (agent/README.md §2.8, Spalte
// „null heißt“) — unbekannt, ohne den Hinweis, mit dem Grund (Paket H4: Abgleich mit dem gebauten Agenten).
const UNREAD_TEXT = {
  local_admins: "Der Agent konnte die Gruppe der Administratoren nicht lesen",
  rdp_enabled: "Remotedesktop ist auf dem Gerät nirgends eingestellt",
  smb1_enabled: "Der Agent konnte den SMBv1-Zustand nicht ermitteln",
};
function securityGate(device, now, field) {
  const s = device.security;
  if (!s) return out("unknown", AGENT28_TEXT, { hint: "agent28" });
  const stale = staleCheck(s.collected_at, now, "Sicherheitsangaben des Agenten");
  if (stale) return stale;
  if (!hasOwn(s, field) || s[field] === null || s[field] === undefined) return out("unknown", UNREAD_TEXT[field] || "Der Agent konnte diesen Wert nicht ermitteln", { source: "agent" });
  return null;
}

const EVALUATORS = {
  forbidden_software(config, device, now) {
    const gate = softwareGate(device, now);
    if (gate) return gate;
    const patterns = config.patterns || [];
    const found = device.software.list.filter((s) => patterns.some((p) => matchPattern(p, s.name))).map(softwareText);
    if (!found.length) return out("ok", "Keine verbotene Software gefunden");
    return out("deviation", `Gefunden: ${listText(found, LIMITS.detailItems)}`, { items: found.slice(0, LIMITS.detailItems), count: found.length });
  },

  required_software(config, device, now) {
    const gate = softwareGate(device, now);
    if (gate) return gate;
    const patterns = config.patterns || [];
    const missing = patterns.filter((p) => !device.software.list.some((s) => matchPattern(p, s.name)));
    if (!missing.length) return out("ok", patterns.length === 1 ? "Pflichtprogramm vorhanden" : `Alle ${patterns.length} Pflichtprogramme vorhanden`);
    return out("deviation", `Fehlt: ${listText(missing, LIMITS.detailItems)}`, { items: missing.slice(0, LIMITS.detailItems), count: missing.length });
  },

  min_version(config, device, now) {
    const gate = softwareGate(device, now);
    if (gate) return gate;
    const old = [];
    const unreadable = [];
    for (const item of config.items || []) {
      for (const s of device.software.list.filter((x) => matchPattern(item.pattern, x.name))) {
        const ok = versionAtLeast(s.version, item.version);
        if (ok === false) old.push(`${softwareText(s)} (verlangt mindestens ${item.version})`);
        else if (ok === null) unreadable.push(softwareText(s));
      }
    }
    if (old.length) return out("deviation", listText(old, LIMITS.detailItems).replace(/\), /g, "); "), { items: old.slice(0, LIMITS.detailItems), count: old.length });
    if (unreadable.length) return out("unknown", `Version nicht lesbar: ${listText(unreadable, LIMITS.detailItems)}`);
    return out("ok", "Installierte Programme erfüllen die Mindestversion");
  },

  av_active(config, device, now) {
    const gate = avGate(device, now);
    if (gate) return gate;
    const a = device.av;
    if (a.status === "none" || a.status === "rtp_off") return out("deviation", a.text || (a.status === "none" ? "Kein wirksamer Virenschutz" : "Echtzeitschutz aus"));
    return out("ok", `${a.product || "Virenschutz"} aktiv`);
  },

  av_signatures_max_days(config, device, now) {
    const gate = avGate(device, now);
    if (gate) return gate;
    const a = device.av;
    if (a.status === "none" || a.status === "rtp_off") return out("unknown", "Kein wirksamer Virenschutz (siehe „Virenschutz aktiv“)");
    const limit = config.days;
    if (Number.isFinite(a.sigAgeDays) && a.sigAgeDays !== null) {
      if (a.sigAgeDays > limit) return out("deviation", `Signaturen ${ageText(a.sigAgeDays, limit, "Tage")} alt (erlaubt: ${limit})`);
      return out("ok", `Signaturen ${plural(days(a.sigAgeDays), "Tag", "Tage")} alt (erlaubt: ${limit})`);
    }
    if (a.sigState === "outdated") return out("deviation", "Signaturen veraltet (Meldung an das Sicherheitscenter)");
    if (a.sigState === "current") return out("ok", "Signaturen aktuell (Meldung an das Sicherheitscenter)");
    return out("unknown", "Alter der Signaturen nicht lesbar");
  },

  defender_tamper_protection(config, device, now) {
    const s = device.security;
    if (s && typeof s.defender_tamper_protection === "boolean") {
      const stale = staleCheck(s.collected_at, now, "Sicherheitsangaben des Agenten");
      if (!stale) return s.defender_tamper_protection ? out("ok", "Manipulationsschutz an", { source: "agent" }) : out("deviation", "Manipulationsschutz aus", { source: "agent" });
    }
    const a = device.av;
    const d = a && a.defender;
    if (d && d.present === true && d.passive !== true && typeof d.tamper === "boolean" && !avGate(device, now)) {
      return d.tamper ? out("ok", "Manipulationsschutz an (Virenschutz-Überwachung)", { source: "av" }) : out("deviation", "Manipulationsschutz aus (Virenschutz-Überwachung)", { source: "av" });
    }
    // Agent 2.8 hat gemeldet, aber ohne Wert: kein Defender (oder nicht der aktive Virenschutz).
    if (s && !staleCheck(s.collected_at, now, "x")) return out("unknown", "Microsoft Defender ist hier nicht der aktive Virenschutz — kein Manipulationsschutz zu prüfen", { source: "agent" });
    return out("unknown", `${AGENT28_TEXT.slice(0, -1)} (oder Microsoft Defender ist nicht der aktive Virenschutz).`, { hint: "agent28" });
  },

  backup_last_success_max_days(config, device, now) {
    const b = device.backup;
    if (!b) return out("unknown", "Backup-Überwachung liefert noch kein Ergebnis");
    if (b.monitoring === false) return out("unknown", "Backup-Überwachung in der Richtlinie ausgeschaltet");
    if (!b.at) return out("unknown", "Backup-Überwachung liefert noch kein Ergebnis");
    const stale = staleCheck(b.at, now, "Ergebnis der Backup-Überwachung");
    if (stale) return stale;
    if (!(Number(b.jobs) > 0)) return out("deviation", "Kein überwachter Sicherungsauftrag gefunden");
    const limit = config.days;
    const age = Number.isFinite(Number(b.staleDays)) && b.staleDays !== null ? Number(b.staleDays) : null;
    if (age === null) return out("unknown", "Alter der letzten Sicherung nicht lesbar");
    if (age > limit) return out("deviation", `Seit ${ageText(age, limit, "Tagen")} keine erfolgreiche Sicherung (erlaubt: ${limit})`);
    return out("ok", `Letzte erfolgreiche Sicherung ${age < 1 ? "vor weniger als einem Tag" : `vor ${plural(days(age), "Tag", "Tagen")}`} (erlaubt: ${limit})`);
  },

  patch_backlog_max_days(config, device, now) {
    const p = device.patches;
    if (!p || !p.at) return out("unknown", "Noch keine Suche nach Windows-Updates");
    const stale = staleCheck(p.at, now, "Letzte Suche nach Windows-Updates");
    if (stale) return stale;
    const limit = config.days;
    const over = (Array.isArray(p.ages) ? p.ages : []).map(Number).filter((a) => Number.isFinite(a) && a > limit);
    if (!over.length) return out("ok", `Kein kritisches oder wichtiges Update länger als ${limit} Tage offen`);
    return out("deviation", `${plural(over.length, "Update", "Updates")} länger als ${limit} Tage offen (ältestes ${ageText(Math.max(...over), limit, "Tage")})`, { count: over.length });
  },

  reboot_pending_max_days(config, device, now) {
    const gate = metricsGate(device, now);
    if (gate) return gate;
    const m = device.metrics;
    if (m.pendingReboot === false) return out("ok", "Kein Neustart ausstehend");
    if (m.pendingReboot !== true) return out("unknown", "Agent meldet den Neustart-Status nicht");
    const limit = config.days;
    const age = Number.isFinite(Number(m.rebootDays)) && m.rebootDays !== null ? Number(m.rebootDays) : 0;
    if (age > limit) return out("deviation", `Neustart seit ${ageText(age, limit, "Tagen")} ausstehend (erlaubt: ${limit})`);
    return out("ok", `Neustart seit ${age < 1 ? "heute" : plural(days(age), "Tag", "Tagen")} ausstehend (erlaubt: ${limit})`);
  },

  disk_encryption(config, device, now) {
    const gate = metricsGate(device, now);
    if (gate) return gate;
    // Der Agent übersetzt ProtectionStatus On/Off in „Aktiviert“/„Nicht aktiviert“ (MetricsCollector.cs);
    // die Rohwerte (On/1, Off/0) und VolumeStatus „FullyEncrypted“ gelten genauso.
    const v = String(device.metrics.bitlocker || "").trim();
    if (["Aktiviert", "On", "1", "FullyEncrypted"].includes(v)) return out("ok", "BitLocker auf dem Systemlaufwerk aktiviert");
    if (["Nicht aktiviert", "Off", "0"].includes(v)) return out("deviation", "BitLocker auf dem Systemlaufwerk nicht aktiviert");
    if (/decrypt/i.test(v)) return out("deviation", `BitLocker: ${v.slice(0, 60)}`);
    if (!v) return out("unknown", "Agent meldet keinen BitLocker-Status (Funktion nicht installiert?)");
    return out("unknown", `BitLocker-Status „${v.slice(0, 60)}“ nicht eindeutig`);
  },

  firewall_all_profiles(config, device, now) {
    // Eine Profilangabe ist ein Urteil, sobald ein Profil ausdrücklich AUS ist — auch wenn der Agent die übrigen nicht lesen konnte
    // (null): „mindestens ein Profil aus = Abweichung“ (Nachbesserung Welle G; vorher wurde eine Teilangabe übergangen und die
    // ausgeschaltete Firewall blieb unbemerkt). „Alle an“ gilt nur, wenn alle drei gemeldet sind. Sonst keine Aussage dieser
    // Quelle (null), die nächste entscheidet.
    const judge = (profiles, source) => {
      if (!isObj(profiles)) return null;
      const keys = Object.keys(PROFILE_LABELS);
      const off = keys.filter((k) => profiles[k] === false).map((k) => PROFILE_LABELS[k]);
      const unread = keys.filter((k) => typeof profiles[k] !== "boolean").map((k) => PROFILE_LABELS[k]);
      if (off.length) return out("deviation", `Aus: ${off.join(", ")}${unread.length ? ` — ${unread.join(", ")} nicht gemeldet` : ""}`, { source });
      if (!unread.length) return out("ok", "Alle Profile an (Domäne, Privat, Öffentlich)", { source });
      return null;
    };
    const s = device.security;
    if (s && !staleCheck(s.collected_at, now, "x")) {
      const v = judge(s.firewall_profiles, "agent");
      if (v) return v;
    }
    const a = device.av;
    if (a && !avGate(device, now)) {
      const v = judge(a.firewallProfiles, "av");
      if (v) return v;
    }
    const m = device.metrics;
    if (m && typeof m.firewallOk === "boolean" && !metricsGate(device, now)) {
      return m.firewallOk ? out("ok", "Alle Profile an (Messwerte des Agenten)", { source: "metrics" }) : out("deviation", "Mindestens ein Profil aus (Messwerte des Agenten)", { source: "metrics" });
    }
    return out("unknown", "Weder Messwerte noch Virenschutz-Überwachung melden die Firewall");
  },

  smb1_disabled(config, device, now) {
    const gate = securityGate(device, now, "smb1_enabled");
    if (gate) return gate;
    return device.security.smb1_enabled ? out("deviation", "SMBv1 ist an", { source: "agent" }) : out("ok", "SMBv1 ist aus", { source: "agent" });
  },

  rdp_disabled_or_nla(config, device, now) {
    const gate = securityGate(device, now, "rdp_enabled");
    if (gate) return gate;
    const s = device.security;
    if (s.rdp_enabled === false) return out("ok", "Remotedesktop aus", { source: "agent" });
    if (s.rdp_nla === true) return out("ok", "Remotedesktop an, nur mit Netzwerkebenen-Authentifizierung (NLA)", { source: "agent" });
    if (s.rdp_nla === false) return out("deviation", "Remotedesktop an ohne Netzwerkebenen-Authentifizierung (NLA)", { source: "agent" });
    return out("unknown", "Remotedesktop an, NLA nicht lesbar", { source: "agent" });
  },

  local_admins_allowlist(config, device, now) {
    const gate = securityGate(device, now, "local_admins");
    if (gate) return gate;
    const list = device.security.local_admins;
    const allowed = config.allowed || [];
    const bad = list.filter((acc) => !allowed.some((p) => matchAccount(p, acc))).map((x) => x.slice(0, LIMITS.itemLength));
    if (!bad.length) return out("ok", `Nur erlaubte Administratoren (${list.length})`, { source: "agent" });
    return out("deviation", `Nicht erlaubt: ${listText(bad, LIMITS.detailItems)}`, { items: bad.slice(0, LIMITS.detailItems), count: bad.length, source: "agent" });
  },

  screen_lock_max_minutes(config, device, now) {
    // Agent 2.8 meldet „keine Sperre“ als null (keine Vorgabe, oder ein angemeldeter Benutzer ohne Sperre —
    // agent/README.md §2.8), nicht als 0. Mit gemeldetem Block ist null deshalb eine Abweichung.
    const s = device.security;
    if (s && (s.screen_lock_minutes === null || s.screen_lock_minutes === undefined) && !staleCheck(s.collected_at, now, "x")) {
      return out("deviation", "Keine Bildschirmsperre vorgegeben (oder ein angemeldeter Benutzer ohne Sperre)", { source: "agent" });
    }
    const gate = securityGate(device, now, "screen_lock_minutes");
    if (gate) return gate;
    const v = device.security.screen_lock_minutes;
    const limit = config.minutes;
    if (v === 0) return out("deviation", "Keine Bildschirmsperre eingerichtet", { source: "agent" });
    if (v > limit) return out("deviation", `Sperre erst nach ${v} Minuten (erlaubt: ${limit})`, { source: "agent" });
    return out("ok", `Sperre nach ${v} ${v === 1 ? "Minute" : "Minuten"} (erlaubt: ${limit})`, { source: "agent" });
  },

  tpm_ready(config, device, now) {
    const gate = hardwareGate(device, now);
    if (gate) return gate;
    const t = device.hardware.tpm;
    const note = hardwareNote(device, "tpm");
    if (!isObj(t) || typeof t.present !== "boolean") return out("unknown", `TPM nicht lesbar${note}`, { source: "agent" });
    if (!t.present) return out("deviation", "Kein TPM gefunden (fehlt oder in der Firmware ausgeschaltet)", { source: "agent" });
    const version = typeof t.version === "string" ? t.version : "";
    const major = Number.parseFloat(version);
    if (version && Number.isFinite(major) && major < 2) return out("deviation", `TPM ${version} — verlangt ist 2.0`, { source: "agent" });
    if (t.ready === false) return out("deviation", `TPM${version ? ` ${version}` : ""} vorhanden, aber nicht bereit (ausgeschaltet oder nicht aktiviert)`, { source: "agent" });
    if (t.ready !== true) return out("unknown", `TPM${version ? ` ${version}` : ""} vorhanden, Bereitschaft nicht lesbar${note}`, { source: "agent" });
    if (!version) return out("unknown", "TPM bereit, Version nicht lesbar", { source: "agent" });
    return out("ok", `TPM ${version} bereit`, { source: "agent" });
  },

  secure_boot_on(config, device, now) {
    const gate = hardwareGate(device, now);
    if (gate) return gate;
    const s = device.hardware.secureBoot;
    if (s === true) return out("ok", "Secure Boot an", { source: "agent" });
    if (s === false) return out("deviation", "Secure Boot aus", { source: "agent" });
    const bios = isObj(device.hardware.bios) && device.hardware.bios.firmwareType === "BIOS";
    return out("unknown", bios ? "Gerät startet im alten BIOS-Modus — kein Secure Boot möglich" : `Secure Boot nicht ermittelbar${hardwareNote(device, "secureBoot")}`, { source: "agent" });
  },
};

// Inventar-Block hardware (ab Agent 2.9): fehlt er, unbekannt mit dem Hinweis agent29; ist er älter als
// STALE_DAYS, kein Befund.
function hardwareGate(device, now) {
  const h = device.hardware;
  if (!isObj(h)) return out("unknown", AGENT29_TEXT, { hint: "agent29" });
  return staleCheck(h.collected_at, now, "Hardware-Inventar des Agenten");
}
function hardwareNote(device, part) {
  const n = isObj(device.hardware) && isObj(device.hardware.notes) ? device.hardware.notes[part] : "";
  return typeof n === "string" && n ? ` (${n.slice(0, LIMITS.itemLength)})` : "";
}

// Ergebnis { state, detail } einer Regel für ein Gerät. Unbekannte Regelart: unbekannt, nie „erfüllt“.
function evaluate(kind, config, device, { now = Date.now() } = {}) {
  const fn = EVALUATORS[kind];
  if (!fn) return out("unknown", "Unbekannte Regelart");
  return fn(isObj(config) ? config : {}, isObj(device) ? device : {}, Number(now));
}

// --- Prüfung der Regeln (ablehnend, vor dem Speichern) -------------------------------------------------
function defaultConfig(kind) {
  const def = RULE_KINDS[kind];
  const cfg = { applies_to: "all" };
  if (!def) return cfg;
  for (const [key, f] of Object.entries(def.fields)) {
    if (f.type === "int") cfg[key] = f.default;
    else cfg[key] = [];
  }
  return cfg;
}

function checkPattern(raw, label) {
  if (typeof raw !== "string") return { error: `${label}: Muster als Text erwartet.` };
  const p = raw.trim();
  if (CONTROL_RE.test(p)) return { error: `${label}: Steuerzeichen im Muster.` };
  if (p.length > LIMITS.patternLength) return { error: `${label}: Muster höchstens ${LIMITS.patternLength} Zeichen.` };
  if (p && !p.replace(/\*/g, "").trim()) return { error: `${label}: Ein Muster darf nicht nur aus * bestehen.` };
  if ((p.match(/\*/g) || []).length > LIMITS.starsMax) return { error: `${label}: höchstens ${LIMITS.starsMax} * je Muster.` };
  return { value: p };
}

function checkList(raw, label, { min, active }) {
  if (!Array.isArray(raw)) return { error: `${label}: Liste von Mustern erwartet.` };
  if (raw.length > LIMITS.listMax) return { error: `${label}: höchstens ${LIMITS.listMax} Einträge.` };
  const seen = new Map();
  for (const x of raw) {
    const c = checkPattern(x, label);
    if (c.error) return c;
    if (c.value && !seen.has(normalizeName(c.value))) seen.set(normalizeName(c.value), c.value);
  }
  const list = [...seen.values()];
  if (active && list.length < min) return { error: `${label}: mindestens ein Eintrag.` };
  return { value: list };
}

const VERSION_RE = /^\d{1,9}(\.\d{1,9}){0,5}$/;
function checkVersions(raw, label, { min, active }) {
  if (!Array.isArray(raw)) return { error: `${label}: Liste erwartet.` };
  if (raw.length > LIMITS.listMax) return { error: `${label}: höchstens ${LIMITS.listMax} Einträge.` };
  const list = [];
  for (const it of raw) {
    if (!isObj(it)) return { error: `${label}: Eintrag mit Muster und Version erwartet.` };
    const extra = Object.keys(it).find((k) => k !== "pattern" && k !== "version");
    if (extra) return { error: `${label}: Unbekanntes Feld ${String(extra).slice(0, 40)}.` };
    const c = checkPattern(it.pattern, label);
    if (c.error) return c;
    if (!c.value) return { error: `${label}: Muster fehlt.` };
    const v = typeof it.version === "string" ? it.version.trim() : "";
    if (!VERSION_RE.test(v)) return { error: `${label}: Version „${String(it.version ?? "").slice(0, 40)}“ ungültig (z. B. 120.0.1).` };
    list.push({ pattern: c.value, version: v });
  }
  if (active && list.length < min) return { error: `${label}: mindestens ein Eintrag.` };
  return { value: list };
}

function checkRule(kind, raw) {
  const def = RULE_KINDS[kind];
  const label = def.label;
  if (!isObj(raw)) return { error: `${label}: Angaben fehlen.` };
  const extraTop = Object.keys(raw).find((k) => !["active", "severity", "config"].includes(k));
  if (extraTop) return { error: `${label}: Unbekanntes Feld ${String(extraTop).slice(0, 40)}.` };
  if (typeof raw.active !== "boolean") return { error: `${label}: an oder aus erwartet.` };
  if (!SEVERITIES.includes(raw.severity)) return { error: `${label}: unzulässige Schwere.` };
  const cfg = raw.config === undefined ? {} : raw.config;
  if (!isObj(cfg)) return { error: `${label}: Einstellungen fehlen.` };
  const unknown = Object.keys(cfg).find((k) => k !== "applies_to" && !hasOwn(def.fields, k));
  if (unknown) return { error: `${label}: Unbekanntes Feld ${String(unknown).slice(0, 40)}.` };
  const config = {};
  const applies = cfg.applies_to === undefined ? "all" : cfg.applies_to;
  if (!hasOwn(APPLIES_TO, applies)) return { error: `${label}: „Gilt für“ unzulässig.` };
  for (const [key, f] of Object.entries(def.fields)) {
    const v = cfg[key];
    if (f.type === "int") {
      if (v === undefined || v === null) { config[key] = f.default; continue; }
      if (typeof v !== "number" || !Number.isInteger(v)) return { error: `${label}: ganze Zahl erwartet.` };
      if (v < f.min || v > f.max) return { error: `${label}: erlaubt sind ${f.min} bis ${f.max}.` };
      config[key] = v;
    } else if (f.type === "versions") {
      const c = checkVersions(v === undefined ? [] : v, label, { min: f.min, active: raw.active });
      if (c.error) return c;
      config[key] = c.value;
    } else {
      const c = checkList(v === undefined ? [] : v, label, { min: f.min, active: raw.active });
      if (c.error) return c;
      config[key] = c.value;
    }
  }
  config.applies_to = applies;
  return { value: { active: raw.active, severity: raw.severity, config } };
}

// input: { <kind>: null | { active, severity, config } } — null heißt: diese Ebene setzt die Regelart
// nicht (geerbt). Liefert { rules } (nur gesetzte Arten) oder { error }.
function validateRules(input) {
  if (!isObj(input)) return { error: "Soll-Vorgaben fehlen." };
  const rules = {};
  for (const [kind, raw] of Object.entries(input)) {
    if (!hasOwn(RULE_KINDS, kind)) return { error: `Unbekannte Regelart: ${String(kind).slice(0, 60)}` };
    if (raw === null) continue;
    const c = checkRule(kind, raw);
    if (c.error) return { error: c.error };
    rules[kind] = c.value;
  }
  return { rules };
}

// --- Sicherheitsblock des Inventars (Agent 2.8) ---------------------------------------------------------
// Feldnamen verbindlich in docs/rmm/grundschutz-felder.md. Bereinigt Feld für Feld: was nicht passt, wird
// null (= unbekannt) — ein kaputtes Feld kostet nie die übrigen und nie das restliche Inventar. Unbekannte
// Schlüssel fallen weg (vorwärtsverträglich, und nichts Unerwartetes landet in der Datenbank).
function normalizeSecurity(raw, { now = Date.now() } = {}) {
  if (!isObj(raw)) return null;
  const bool = (v) => (typeof v === "boolean" ? v : null);
  let admins = null;
  if (Array.isArray(raw.local_admins) && raw.local_admins.length <= LIMITS.listMax) {
    admins = raw.local_admins
      .filter((x) => typeof x === "string")
      .map((x) => x.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, LIMITS.accountLength))
      .filter(Boolean);
  }
  let profiles = null;
  if (isObj(raw.firewall_profiles)) {
    profiles = {};
    for (const k of Object.keys(PROFILE_LABELS)) profiles[k] = bool(raw.firewall_profiles[k]);
  }
  const lock = raw.screen_lock_minutes;
  const t = typeof raw.collected_at === "string" ? Date.parse(raw.collected_at) : NaN;
  return {
    local_admins: admins,
    rdp_enabled: bool(raw.rdp_enabled),
    rdp_nla: bool(raw.rdp_nla),
    smb1_enabled: bool(raw.smb1_enabled),
    defender_tamper_protection: bool(raw.defender_tamper_protection),
    firewall_profiles: profiles,
    screen_lock_minutes: Number.isInteger(lock) && lock >= 0 && lock <= 1000000 ? lock : null,
    collected_at: Number.isFinite(t) && t <= Number(now) + 3600000 ? new Date(t).toISOString() : null,
  };
}

// --- Vererbung, Geltung, Zahlen ------------------------------------------------------------------------
// layers: Ebenen eines Geräts (policy-store.loadLayers / rmm-health bulk), rules: Zeilen aus
// rmm_policy_rules. Je Regelart die Zeile der genauesten Ebene — auch eine abgeschaltete (active=false),
// die die Vorgabe von oben zurücknimmt. Regeln fremder Ebenen gelten nicht.
function effectiveRules(layers, rules) {
  const sorted = [...(layers || [])].filter((l) => l && SCOPES.includes(l.scope))
    .sort((a, b) => SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope));
  const byPolicy = new Map();
  for (const r of rules || []) {
    if (!r || !hasOwn(RULE_KINDS, r.kind)) continue;
    if (!byPolicy.has(r.policy_id)) byPolicy.set(r.policy_id, []);
    byPolicy.get(r.policy_id).push(r);
  }
  const winner = new Map();
  for (const layer of sorted) {
    for (const r of byPolicy.get(layer.id) || []) {
      winner.set(r.kind, { ...r, layer: { id: layer.id, scope: layer.scope, label: layer.label || "" } });
    }
  }
  return KINDS.filter((k) => winner.has(k)).map((k) => winner.get(k));
}

function appliesTo(config, role) {
  const a = (config && config.applies_to) || "all";
  if (a === "servers") return SERVER_ROLES.has(role);
  if (a === "workstations") return !SERVER_ROLES.has(role);
  return true;
}

// Erfüllte über erfüllte plus abweichende; „unbekannt“ zählt nicht. Abgerundet: 100 % nur ohne Abweichung.
function summarize(rows) {
  const c = { ok: 0, deviation: 0, unknown: 0 };
  for (const r of rows || []) if (r && hasOwn(c, r.state)) c[r.state] += 1;
  const judged = c.ok + c.deviation;
  return { ...c, total: c.ok + c.deviation + c.unknown, percent: judged ? Math.floor((c.ok * 100) / judged) : null };
}

// Eingabe für den Gesundheitsscore (lib/health-score.js): nur die drei Regelarten mit Abzug.
function scoreInput(rows) {
  const dev = (rows || []).filter((r) => r && r.state === "deviation");
  const items = (kind) => dev.filter((r) => r.kind === kind)
    .flatMap((r) => (r.detail && Array.isArray(r.detail.items) ? r.detail.items : []))
    .map((x) => String(x).slice(0, LIMITS.itemLength));
  const forbidden = dev.some((r) => r.kind === "forbidden_software");
  const required = dev.some((r) => r.kind === "required_software");
  const encryption = dev.some((r) => r.kind === "disk_encryption");
  if (!forbidden && !required && !encryption) return null;
  // Eine Abweichung ohne Namen im Befund zählt trotzdem (der Abzug hängt an der Abweichung, nicht am Text).
  const named = (has, list, fallback) => (has ? (list.length ? list : [fallback]) : []);
  return {
    forbidden: named(forbidden, items("forbidden_software"), "ohne Namen"),
    requiredMissing: named(required, items("required_software"), "ohne Namen"),
    encryptionMissing: encryption,
  };
}

// Kurzer Satz zu einer Regel (Übersicht, Verlauf, PDF).
function ruleText(kind, config = {}) {
  const def = RULE_KINDS[kind];
  if (!def) return String(kind);
  const c = isObj(config) ? config : {};
  const scope = c.applies_to && c.applies_to !== "all" ? ` (${APPLIES_TO[c.applies_to] || c.applies_to})` : "";
  const list = (xs) => listText(xs || [], 3);
  let text;
  switch (kind) {
    case "forbidden_software": text = `Verbotene Software: ${list(c.patterns)}`; break;
    case "required_software": text = `Pflicht-Software: ${list(c.patterns)}`; break;
    case "min_version": text = `Mindestversion: ${list((c.items || []).map((i) => `${i.pattern} ≥ ${i.version}`))}`; break;
    case "av_signatures_max_days": text = `Virenschutz-Signaturen höchstens ${c.days} Tage alt`; break;
    case "backup_last_success_max_days": text = `Erfolgreiche Datensicherung höchstens ${c.days} Tage alt`; break;
    case "patch_backlog_max_days": text = `Windows-Updates höchstens ${c.days} Tage offen`; break;
    case "reboot_pending_max_days": text = `Neustart höchstens ${c.days} Tage ausstehend`; break;
    case "local_admins_allowlist": text = `Lokale Administratoren nur: ${list(c.allowed)}`; break;
    case "screen_lock_max_minutes": text = `Bildschirmsperre nach höchstens ${c.minutes} Minuten`; break;
    default: text = def.label;
  }
  return `${text}${scope}`;
}

module.exports = {
  STALE_DAYS, SEVERITIES, SEVERITY_LABELS, APPLIES_TO, STATES, PROFILE_LABELS, LIMITS, RULE_KINDS, KINDS, GROUPS, TEMPLATES,
  SERVER_ROLES, AGENT28_TEXT,
  normalizeName, matchPattern, matchAccount, versionAtLeast, evaluate, defaultConfig, validateRules, normalizeSecurity,
  effectiveRules, appliesTo, summarize, scoreInput, ruleText,
};
