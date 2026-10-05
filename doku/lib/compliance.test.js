"use strict";
// Grundschutz (Paket G2, 2026-10-02): reiner Teil lib/compliance.js — Muster, Versionen, jede Regelart
// mit erfüllt/Abweichung/unbekannt, ablehnende Prüfung der Regeln, Vorlage, Vererbung über die
// Richtlinien-Ebenen, Sicherheitsblock des Inventars (Agent 2.8), Prozentwert und Score-Eingabe.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("./compliance");

const NOW = Date.parse("2026-10-02T08:00:00Z");
const ago = (days) => new Date(NOW - days * 86400000).toISOString();
const ev = (kind, config, device) => C.evaluate(kind, { ...C.defaultConfig(kind), ...config }, device, { now: NOW });
const sw = (list, at = ago(1)) => ({ at, list: list.map(([name, version = ""]) => ({ name, version })) });

// --- Katalog -----------------------------------------------------------------------------------------
test("Katalog: genau die 17 Regelarten (15 der Spec G2, TPM und Secure Boot ab Agent 2.9), jede mit Wort, Gruppe, Schwere und Feldern", () => {
  assert.deepEqual([...C.KINDS].sort(), [
    "av_active", "av_signatures_max_days", "backup_last_success_max_days", "defender_tamper_protection", "disk_encryption",
    "firewall_all_profiles", "forbidden_software", "local_admins_allowlist", "min_version", "patch_backlog_max_days",
    "rdp_disabled_or_nla", "reboot_pending_max_days", "required_software", "screen_lock_max_minutes", "secure_boot_on", "smb1_disabled",
    "tpm_ready",
  ]);
  for (const k of C.KINDS) {
    const d = C.RULE_KINDS[k];
    assert.ok(d.label && d.label.length <= 80, `${k}: Wort`);
    assert.ok(d.group, `${k}: Gruppe`);
    assert.ok(C.SEVERITIES.includes(d.severity), `${k}: Schwere`);
    assert.ok(d.fields && typeof d.fields === "object", `${k}: Felder`);
    assert.ok(d.help && d.help.length > 20, `${k}: Hilfetext`);
  }
  // Was der Agent heute nicht liefert, ist markiert (Hinweis „ab Agent 2.8“ in der Oberfläche).
  assert.deepEqual(C.KINDS.filter((k) => C.RULE_KINDS[k].agent28).sort(),
    ["defender_tamper_protection", "local_admins_allowlist", "rdp_disabled_or_nla", "screen_lock_max_minutes", "smb1_disabled"]);
  assert.deepEqual(C.KINDS.filter((k) => /2\.9/.test(C.RULE_KINDS[k].agentNote || "")).sort(), ["secure_boot_on", "tpm_ready"]);
  assert.equal(C.SEVERITY_LABELS.high, "hoch");
});

// --- Muster und Versionen ----------------------------------------------------------------------------
test("Muster: Name ohne Groß-/Kleinschreibung, * als Platzhalter, sonst genau; µTorrent wie uTorrent", () => {
  assert.equal(C.matchPattern("AnyDesk", "anydesk"), true);
  assert.equal(C.matchPattern("AnyDesk", "AnyDesk 8"), false, "ohne * ganzer Name");
  assert.equal(C.matchPattern("AnyDesk*", "AnyDesk 8.0.1"), true);
  assert.equal(C.matchPattern("*viewer*", "TeamViewer Host"), true);
  assert.equal(C.matchPattern("Team*Host", "TeamViewer Host"), true);
  assert.equal(C.matchPattern("Team*Host", "TeamViewer Hosting"), false);
  assert.equal(C.matchPattern("a*a", "a"), false, "Anfang und Ende dürfen sich nicht überlappen");
  assert.equal(C.matchPattern("uTorrent*", "µTorrent"), true);
  assert.equal(C.matchPattern("Splashtop Personal*", "Splashtop  Personal"), true, "Leerraum zusammengefasst");
  assert.equal(C.matchPattern("*", "irgendwas"), true);
  assert.equal(C.matchPattern("", "x"), false);
});

test("Versionen: segmentweise numerisch, Zusatz hinter der Zahl zählt nicht, unlesbar ist null", () => {
  assert.equal(C.versionAtLeast("120.0.6099.130", "120.0.6099.71"), true);
  assert.equal(C.versionAtLeast("120.0.6099.71", "120.0.6099.130"), false);
  assert.equal(C.versionAtLeast("10.0", "10"), true);
  assert.equal(C.versionAtLeast("9.9.9", "10"), false);
  assert.equal(C.versionAtLeast("23.01 (x64)", "23.1"), true, "23.01 = 23.1 numerisch, Zusatz fällt weg");
  assert.equal(C.versionAtLeast("v2.3", "2.3"), true);
  assert.equal(C.versionAtLeast("", "1.0"), null);
  assert.equal(C.versionAtLeast("unbekannt", "1.0"), null);
});

// --- Software ----------------------------------------------------------------------------------------
test("Verbotene Software: Fund ist Abweichung mit Namen, ohne Liste unbekannt", () => {
  const dev = { software: sw([["AnyDesk", "8.0.1"], ["Google Chrome", "140.0"], ["µTorrent", "3.6"]]) };
  const r = ev("forbidden_software", { patterns: ["TeamViewer*", "AnyDesk*", "uTorrent*"] }, dev);
  assert.equal(r.state, "deviation");
  assert.deepEqual(r.detail.items, ["AnyDesk 8.0.1", "µTorrent 3.6"]);
  assert.match(r.detail.text, /^Gefunden: AnyDesk 8\.0\.1, µTorrent 3\.6$/);
  assert.equal(ev("forbidden_software", { patterns: ["TeamViewer*"] }, dev).state, "ok");
  assert.equal(ev("forbidden_software", { patterns: ["TeamViewer*"] }, {}).state, "unknown");
  assert.match(ev("forbidden_software", { patterns: ["TeamViewer*"] }, {}).detail.text, /Softwareliste/);
  const stale = ev("forbidden_software", { patterns: ["AnyDesk*"] }, { software: sw([["AnyDesk"]], ago(45)) });
  assert.equal(stale.state, "unknown", "Stand älter als 30 Tage zählt nicht als Befund");
  assert.match(stale.detail.text, /älter als 30 Tage/);
});

test("Verbotene Software: höchstens zehn Funde im Befund, die Zahl stimmt trotzdem", () => {
  const list = Array.from({ length: 14 }, (_, i) => [`Spiel ${i}`, "1.0"]);
  const r = ev("forbidden_software", { patterns: ["Spiel*"] }, { software: sw(list) });
  assert.equal(r.state, "deviation");
  assert.equal(r.detail.items.length, 10);
  assert.equal(r.detail.count, 14);
  assert.match(r.detail.text, /und 4 weitere/);
});

test("Pflicht-Software: fehlendes Muster ist Abweichung, vorhanden erfüllt", () => {
  const dev = { software: sw([["Veeam Agent for Microsoft Windows", "6.1"], ["Sophos Endpoint Agent", "2024.2"]]) };
  assert.equal(ev("required_software", { patterns: ["Veeam Agent*", "Sophos*"] }, dev).state, "ok");
  const r = ev("required_software", { patterns: ["Veeam Agent*", "ESET*"] }, dev);
  assert.equal(r.state, "deviation");
  assert.deepEqual(r.detail.items, ["ESET*"]);
  assert.match(r.detail.text, /^Fehlt: ESET\*$/);
  assert.equal(ev("required_software", { patterns: ["X"] }, { software: null }).state, "unknown");
});

test("Mindestversion: zu alt ist Abweichung, nicht installiert erfüllt, unlesbare Version unbekannt", () => {
  const dev = { software: sw([["Google Chrome", "118.0.5993.70"], ["7-Zip 23.01 (x64)", "23.01"], ["Seltsam", "neueste"]]) };
  const old = ev("min_version", { items: [{ pattern: "Google Chrome", version: "120" }] }, dev);
  assert.equal(old.state, "deviation");
  assert.match(old.detail.text, /Google Chrome 118\.0\.5993\.70 \(verlangt mindestens 120\)/);
  assert.equal(ev("min_version", { items: [{ pattern: "7-Zip*", version: "23.1" }] }, dev).state, "ok");
  assert.equal(ev("min_version", { items: [{ pattern: "Firefox*", version: "130" }] }, dev).state, "ok", "nicht installiert: Vorgabe greift nicht");
  assert.equal(ev("min_version", { items: [{ pattern: "Seltsam", version: "2" }] }, dev).state, "unknown");
  assert.equal(ev("min_version", { items: [{ pattern: "Google Chrome", version: "120" }, { pattern: "Seltsam", version: "2" }] }, dev).state, "deviation", "Abweichung vor unbekannt");
});

// --- Virenschutz -------------------------------------------------------------------------------------
const av = (status, extra = {}) => ({ av: { at: ago(0.1), status, text: extra.text || "", sigAgeDays: null, sigState: "unknown", ...extra } });
test("Virenschutz aktiv: ok und veraltet gelten als aktiv, kein Schutz/Echtzeit aus ist Abweichung, ohne Ergebnis unbekannt", () => {
  assert.equal(ev("av_active", {}, av("ok", { product: "Microsoft Defender" })).state, "ok");
  assert.match(ev("av_active", {}, av("ok", { product: "Microsoft Defender" })).detail.text, /Microsoft Defender aktiv/);
  assert.equal(ev("av_active", {}, av("outdated")).state, "ok");
  const none = ev("av_active", {}, av("none", { text: "kein Virenschutzprogramm gefunden" }));
  assert.equal(none.state, "deviation");
  assert.equal(none.detail.text, "kein Virenschutzprogramm gefunden");
  assert.equal(ev("av_active", {}, av("rtp_off", { text: "Echtzeitschutz von Sophos ist aus" })).state, "deviation");
  assert.equal(ev("av_active", {}, av("unknown")).state, "unknown");
  assert.match(ev("av_active", {}, av("off")).detail.text, /ausgeschaltet/);
  assert.equal(ev("av_active", {}, {}).state, "unknown");
  assert.equal(ev("av_active", {}, { av: { at: ago(40), status: "ok" } }).state, "unknown", "veraltetes Ergebnis");
});

test("Signaturen: Alter gegen Tage, ohne Alter das Urteil des Sicherheitscenters", () => {
  assert.equal(ev("av_signatures_max_days", { days: 7 }, av("ok", { sigAgeDays: 2 })).state, "ok");
  const old = ev("av_signatures_max_days", { days: 7 }, av("outdated", { sigAgeDays: 9 }));
  assert.equal(old.state, "deviation");
  assert.match(old.detail.text, /9 Tage alt \(erlaubt: 7\)/);
  assert.equal(ev("av_signatures_max_days", { days: 7 }, av("ok", { sigState: "current" })).state, "ok");
  assert.equal(ev("av_signatures_max_days", { days: 7 }, av("outdated", { sigState: "outdated" })).state, "deviation");
  assert.equal(ev("av_signatures_max_days", { days: 7 }, av("ok")).state, "unknown");
  assert.equal(ev("av_signatures_max_days", { days: 7 }, av("none")).state, "unknown", "ohne Schutz zählt „Virenschutz aktiv“");
});

// --- Datensicherung, Updates, Neustart, Verschlüsselung ---------------------------------------------
test("Datensicherung: letzter Erfolg gegen Tage, kein Auftrag ist Abweichung, Überwachung aus unbekannt", () => {
  const b = (x) => ({ backup: { monitoring: true, at: ago(0.2), jobs: 1, staleDays: 1, ...x } });
  assert.equal(ev("backup_last_success_max_days", { days: 3 }, b({})).state, "ok");
  const late = ev("backup_last_success_max_days", { days: 3 }, b({ staleDays: 5.4 }));
  assert.equal(late.state, "deviation");
  assert.match(late.detail.text, /Seit 5 Tagen keine erfolgreiche Sicherung \(erlaubt: 3\)/);
  assert.match(ev("backup_last_success_max_days", { days: 3 }, b({ jobs: 0 })).detail.text, /Kein überwachter Sicherungsauftrag/);
  assert.equal(ev("backup_last_success_max_days", { days: 3 }, b({ jobs: 0 })).state, "deviation");
  assert.equal(ev("backup_last_success_max_days", { days: 3 }, b({ monitoring: false })).state, "unknown");
  assert.equal(ev("backup_last_success_max_days", { days: 3 }, b({ at: null })).state, "unknown");
  assert.equal(ev("backup_last_success_max_days", { days: 3 }, {}).state, "unknown");
});

test("Knapp über der Grenze: Zahl und Urteil widersprechen sich nie („über 3 Tagen“ statt „3 Tagen“)", () => {
  const b = ev("backup_last_success_max_days", { days: 3 }, { backup: { monitoring: true, at: ago(0.1), jobs: 1, staleDays: 3.4 } });
  assert.equal(b.state, "deviation");
  assert.match(b.detail.text, /^Seit über 3 Tagen keine erfolgreiche Sicherung/);
  assert.match(ev("patch_backlog_max_days", { days: 30 }, { patches: { at: ago(0.1), ages: [30.5] } }).detail.text, /ältestes über 30 Tage/);
  assert.match(ev("reboot_pending_max_days", { days: 14 }, { metrics: { at: ago(0.01), pendingReboot: true, rebootDays: 14.2 } }).detail.text, /seit über 14 Tagen/);
  assert.match(ev("av_signatures_max_days", { days: 7 }, { av: { at: ago(0.1), status: "ok", sigAgeDays: 7.5 } }).detail.text, /über 7 Tage alt/);
});

test("Update-Rückstand: kritische/wichtige Updates älter als die Grenze, ohne Suche unbekannt", () => {
  const p = (ages, at = ago(0.5)) => ({ patches: { at, ages } });
  assert.equal(ev("patch_backlog_max_days", { days: 30 }, p([3, 29.9])).state, "ok");
  const r = ev("patch_backlog_max_days", { days: 30 }, p([45.2, 31, 2]));
  assert.equal(r.state, "deviation");
  assert.match(r.detail.text, /2 Updates länger als 30 Tage offen \(ältestes 45 Tage\)/);
  assert.equal(ev("patch_backlog_max_days", { days: 30 }, p([], null)).state, "unknown");
  assert.equal(ev("patch_backlog_max_days", { days: 30 }, p([40], ago(60))).state, "unknown");
});

test("Neustart: ausstehend länger als erlaubt ist Abweichung, kürzer erfüllt, ohne Messwert unbekannt", () => {
  const m = (x) => ({ metrics: { at: ago(0.01), pendingReboot: true, rebootDays: 3, bitlocker: "", firewallOk: null, ...x } });
  assert.equal(ev("reboot_pending_max_days", { days: 14 }, m({ pendingReboot: false })).state, "ok");
  assert.equal(ev("reboot_pending_max_days", { days: 14 }, m({})).state, "ok");
  assert.match(ev("reboot_pending_max_days", { days: 14 }, m({ rebootDays: 20.5 })).detail.text, /seit 20 Tagen ausstehend \(erlaubt: 14\)/);
  assert.equal(ev("reboot_pending_max_days", { days: 14 }, m({ rebootDays: 20.5 })).state, "deviation");
  assert.equal(ev("reboot_pending_max_days", { days: 14 }, m({ pendingReboot: null })).state, "unknown");
  assert.equal(ev("reboot_pending_max_days", { days: 14 }, {}).state, "unknown");
});

test("Verschlüsselung: BitLocker aktiviert/nicht aktiviert/entschlüsselt, leer unbekannt", () => {
  const m = (bitlocker) => ({ metrics: { at: ago(0.01), bitlocker } });
  assert.equal(ev("disk_encryption", {}, m("Aktiviert")).state, "ok");
  assert.equal(ev("disk_encryption", {}, m("On")).state, "ok", "Rohwert von Get-BitLockerVolume");
  assert.equal(ev("disk_encryption", {}, m("Nicht aktiviert")).state, "deviation");
  assert.equal(ev("disk_encryption", {}, m("Off")).state, "deviation");
  assert.equal(ev("disk_encryption", {}, m("FullyDecrypted")).state, "deviation");
  assert.equal(ev("disk_encryption", {}, m("")).state, "unknown");
  assert.equal(ev("disk_encryption", {}, m("EncryptionInProgress")).state, "unknown");
  assert.equal(ev("disk_encryption", {}, { metrics: { at: ago(31), bitlocker: "Aktiviert" } }).state, "unknown");
});

// --- Felder ab Agent 2.8 und ihre heutigen Ersatzquellen -----------------------------------------------
const sec = (x) => ({ security: { collected_at: ago(0.5), local_admins: null, rdp_enabled: null, rdp_nla: null, smb1_enabled: null,
  defender_tamper_protection: null, firewall_profiles: null, screen_lock_minutes: null, ...x } });
test("Ohne Sicherheitsblock: unbekannt mit Hinweis „ab Agent 2.8“", () => {
  for (const kind of ["local_admins_allowlist", "rdp_disabled_or_nla", "smb1_disabled", "screen_lock_max_minutes", "defender_tamper_protection"]) {
    const r = ev(kind, kind === "local_admins_allowlist" ? { allowed: ["Administrator"] } : {}, {});
    assert.equal(r.state, "unknown", kind);
    assert.equal(r.detail.hint, "agent28", kind);
    assert.match(r.detail.text, /ab Version 2\.8/, kind);
  }
});

test("Lokale Administratoren: Liste gegen erlaubte Namen, ohne \\ zählt nur der Kontoname", () => {
  const d = sec({ local_admins: ["PC-01\\Administrator", "KUNDE\\Domänen-Admins", "PC-01\\max"] });
  const r = ev("local_admins_allowlist", { allowed: ["Administrator", "KUNDE\\Domänen-Admins"] }, d);
  assert.equal(r.state, "deviation");
  assert.deepEqual(r.detail.items, ["PC-01\\max"]);
  assert.equal(ev("local_admins_allowlist", { allowed: ["Administrator", "*\\Domänen-Admins", "max"] }, d).state, "ok");
  assert.equal(ev("local_admins_allowlist", { allowed: ["administrator", "domänen-admins", "M*"] }, d).state, "ok", "ohne Backslash: nur der Kontoname");
});

test("Remotedesktop, SMBv1, Bildschirmsperre aus dem Sicherheitsblock", () => {
  assert.equal(ev("rdp_disabled_or_nla", {}, sec({ rdp_enabled: false })).state, "ok");
  assert.equal(ev("rdp_disabled_or_nla", {}, sec({ rdp_enabled: true, rdp_nla: true })).state, "ok");
  assert.equal(ev("rdp_disabled_or_nla", {}, sec({ rdp_enabled: true, rdp_nla: false })).state, "deviation");
  assert.equal(ev("rdp_disabled_or_nla", {}, sec({ rdp_enabled: true })).state, "unknown");
  assert.equal(ev("smb1_disabled", {}, sec({ smb1_enabled: false })).state, "ok");
  assert.equal(ev("smb1_disabled", {}, sec({ smb1_enabled: true })).state, "deviation");
  assert.equal(ev("screen_lock_max_minutes", { minutes: 15 }, sec({ screen_lock_minutes: 10 })).state, "ok");
  assert.match(ev("screen_lock_max_minutes", { minutes: 15 }, sec({ screen_lock_minutes: 30 })).detail.text, /nach 30 Minuten \(erlaubt: 15\)/);
  assert.match(ev("screen_lock_max_minutes", { minutes: 15 }, sec({ screen_lock_minutes: 0 })).detail.text, /Keine Bildschirmsperre/);
  assert.equal(ev("screen_lock_max_minutes", { minutes: 15 }, sec({ screen_lock_minutes: 0 })).state, "deviation");
  assert.equal(ev("smb1_disabled", {}, { security: { ...sec({ smb1_enabled: false }).security, collected_at: ago(45) } }).state, "unknown");
});

// Paket H4: Abgleich mit dem gebauten Agenten 2.8 (agent/README.md §2.8, Spalte „null heißt“). Mit Block ist
// null kein „ab Agent 2.8“ mehr: Bildschirmsperre null = keine Vorgabe → Abweichung; sonst nicht ermittelbar.
test("Agent 2.8 mit Block, Feld null: Bildschirmsperre ist eine Abweichung, die übrigen unbekannt mit Grund (ohne „ab 2.8“)", () => {
  const lock = ev("screen_lock_max_minutes", { minutes: 15 }, sec({}));
  assert.equal(lock.state, "deviation");
  assert.match(lock.detail.text, /Keine Bildschirmsperre vorgegeben/);
  assert.equal(lock.detail.source, "agent");
  const old = { security: { ...sec({}).security, collected_at: ago(45) } };
  assert.equal(ev("screen_lock_max_minutes", { minutes: 15 }, old).state, "unknown", "veralteter Block: unbekannt");
  for (const [kind, config, re] of [
    ["smb1_disabled", {}, /SMBv1-Zustand nicht ermitteln/],
    ["local_admins_allowlist", { allowed: ["Administrator"] }, /Administratoren nicht lesen/],
    ["rdp_disabled_or_nla", {}, /nirgends eingestellt/],
    ["defender_tamper_protection", {}, /nicht der aktive Virenschutz/],
  ]) {
    const r = ev(kind, config, sec({}));
    assert.equal(r.state, "unknown", kind);
    assert.equal(r.detail.hint, undefined, `${kind}: kein „ab Agent 2.8“`);
    assert.match(r.detail.text, re, kind);
  }
});

test("Manipulationsschutz: Sicherheitsblock vor der Virenschutz-Überwachung, passiver Defender zählt nicht", () => {
  assert.equal(ev("defender_tamper_protection", {}, sec({ defender_tamper_protection: false })).state, "deviation");
  const viaAv = (defender) => ({ av: { at: ago(0.1), status: "ok", defender } });
  assert.equal(ev("defender_tamper_protection", {}, viaAv({ present: true, passive: false, tamper: true })).state, "ok");
  assert.equal(ev("defender_tamper_protection", {}, viaAv({ present: true, passive: false, tamper: false })).state, "deviation");
  assert.equal(ev("defender_tamper_protection", {}, viaAv({ present: true, passive: true, tamper: false })).state, "unknown");
  assert.equal(ev("defender_tamper_protection", {}, { ...viaAv({ present: true, passive: false, tamper: false }), ...sec({ defender_tamper_protection: true }) }).state, "ok", "Agent 2.8 geht vor");
});

test("Firewall: alle drei Profile — aus dem Sicherheitsblock, der Virenschutz-Überwachung oder den Messwerten", () => {
  assert.equal(ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: true, private: true, public: true } })).state, "ok");
  const off = ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: true, private: true, public: false } }));
  assert.equal(off.state, "deviation");
  assert.match(off.detail.text, /Aus: Öffentlich/);
  assert.equal(ev("firewall_all_profiles", {}, { av: { at: ago(0.1), status: "ok", firewallProfiles: { domain: true, private: false, public: true } } }).state, "deviation");
  assert.equal(ev("firewall_all_profiles", {}, { metrics: { at: ago(0.01), firewallOk: true } }).state, "ok");
  assert.equal(ev("firewall_all_profiles", {}, { metrics: { at: ago(0.01), firewallOk: false } }).state, "deviation");
  assert.equal(ev("firewall_all_profiles", {}, {}).state, "unknown");
});

// Nachbesserung Welle G (Review-Rest): „mindestens ein Profil aus = Abweichung“ gilt auch, wenn der Agent die übrigen Profile nicht lesen
// konnte (null). Vorher zählte eine Teilangabe als unvollständig und wurde übergangen — eine ausgeschaltete Firewall blieb unbemerkt.
test("Firewall: ein Profil ausdrücklich aus = Abweichung, auch wenn andere Profile nicht gemeldet sind", () => {
  const partialOff = ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: true, private: null, public: false } }));
  assert.equal(partialOff.state, "deviation");
  assert.match(partialOff.detail.text, /Aus: Öffentlich/);
  assert.match(partialOff.detail.text, /Privat nicht gemeldet/, "was fehlt, steht im Befund");
  assert.equal(partialOff.detail.source, "agent");
  const two = ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: false, private: null, public: false } }));
  assert.match(two.detail.text, /Aus: Domäne, Öffentlich/);
  // Die Teilangabe des Agenten geht vor den übrigen Quellen: ein „alles an“ aus den Messwerten übertönt sie nicht.
  const overMetrics = ev("firewall_all_profiles", {}, { ...sec({ firewall_profiles: { domain: null, private: true, public: false } }), metrics: { at: ago(0.01), firewallOk: true } });
  assert.equal(overMetrics.state, "deviation");
  // Auch die Virenschutz-Überwachung als Quelle.
  const viaAv = ev("firewall_all_profiles", {}, { av: { at: ago(0.1), status: "ok", firewallProfiles: { domain: true, private: false, public: null } } });
  assert.equal(viaAv.state, "deviation");
  assert.equal(viaAv.detail.source, "av");
  assert.match(viaAv.detail.text, /Aus: Privat/);
});

test("Firewall: eine Teilangabe OHNE ausdrückliches aus ist weder erfüllt noch Abweichung — die nächste Quelle entscheidet, sonst unbekannt", () => {
  const partialOn = { firewall_profiles: { domain: true, private: null, public: true } };
  assert.equal(ev("firewall_all_profiles", {}, sec(partialOn)).state, "unknown");
  assert.equal(ev("firewall_all_profiles", {}, { ...sec(partialOn), metrics: { at: ago(0.01), firewallOk: true } }).state, "ok", "Messwerte entscheiden");
  assert.equal(ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: null, private: null, public: null } })).state, "unknown");
  assert.equal(ev("firewall_all_profiles", {}, sec({ firewall_profiles: null })).state, "unknown");
  assert.equal(ev("firewall_all_profiles", {}, sec({ firewall_profiles: { domain: true, private: true, public: true } })).detail.text, "Alle Profile an (Domäne, Privat, Öffentlich)", "vollständig an: Text unverändert");
});

test("Firewall: veraltete Sicherheitsangaben zählen nicht, auch mit einem Profil aus", () => {
  const stale = { security: { ...sec({ firewall_profiles: { domain: true, private: true, public: false } }).security, collected_at: ago(40) } };
  assert.notEqual(ev("firewall_all_profiles", {}, stale).state, "deviation");
  assert.equal(ev("firewall_all_profiles", {}, stale).state, "unknown");
});

// --- Sicherheitsblock des Inventars ------------------------------------------------------------------
test("Sicherheitsblock: nur bekannte Felder mit passendem Typ, Listen gekappt, Zeit nicht in der Zukunft", () => {
  assert.equal(C.normalizeSecurity(null), null);
  assert.equal(C.normalizeSecurity([1, 2]), null);
  assert.equal(C.normalizeSecurity("x"), null);
  const out = C.normalizeSecurity({
    local_admins: ["PC\\Administrator", "  ", 5, "x".repeat(400)], rdp_enabled: "true", rdp_nla: true, smb1_enabled: false,
    defender_tamper_protection: null, firewall_profiles: { domain: true, private: "ja", public: false, extra: true },
    screen_lock_minutes: 10.5, collected_at: "2026-10-02T03:00:00Z", password: "geheim", unbekannt: 1,
  }, { now: NOW });
  assert.deepEqual(out, {
    local_admins: ["PC\\Administrator", "x".repeat(256)], rdp_enabled: null, rdp_nla: true, smb1_enabled: false,
    defender_tamper_protection: null, firewall_profiles: { domain: true, private: null, public: false },
    screen_lock_minutes: null, collected_at: "2026-10-02T03:00:00.000Z",
  });
  assert.equal(C.normalizeSecurity({ local_admins: Array.from({ length: 101 }, (_, i) => `a${i}`) }).local_admins, null, "mehr als 100 Einträge: unbrauchbar");
  assert.equal(C.normalizeSecurity({ collected_at: "2027-01-01T00:00:00Z" }, { now: NOW }).collected_at, null);
  assert.equal(C.normalizeSecurity({ screen_lock_minutes: 0 }).screen_lock_minutes, 0);
  assert.equal(C.normalizeSecurity({ screen_lock_minutes: -1 }).screen_lock_minutes, null);
});

// --- Prüfung der Regeln (ablehnend, vor dem Speichern) -------------------------------------------------
test("Regeln prüfen: gültige Eingabe wird bereinigt, Zahlen bekommen ihre Vorgabe, null heißt geerbt", () => {
  const v = C.validateRules({
    forbidden_software: { active: true, severity: "high", config: { patterns: [" AnyDesk* ", "anydesk*", "TeamViewer*"] } },
    patch_backlog_max_days: { active: true, severity: "medium", config: {} },
    backup_last_success_max_days: { active: false, severity: "low", config: { days: 5, applies_to: "servers" } },
    smb1_disabled: null,
  });
  assert.equal(v.error, undefined);
  assert.deepEqual(v.rules.forbidden_software, { active: true, severity: "high", config: { patterns: ["AnyDesk*", "TeamViewer*"], applies_to: "all" } });
  assert.deepEqual(v.rules.patch_backlog_max_days.config, { days: 30, applies_to: "all" });
  assert.deepEqual(v.rules.backup_last_success_max_days, { active: false, severity: "low", config: { days: 5, applies_to: "servers" } });
  assert.equal(Object.prototype.hasOwnProperty.call(v.rules, "smb1_disabled"), false);
});

test("Regeln prüfen: alles Unbekannte, Überlange und außerhalb der Grenzen wird abgewiesen", () => {
  const bad = (input, re) => assert.match(C.validateRules(input).error || "", re, JSON.stringify(input).slice(0, 80));
  bad(null, /fehlen/);
  bad([], /fehlen/);
  bad({ nix: { active: true } }, /Unbekannte Regelart/);
  bad({ smb1_disabled: { active: "ja", severity: "high", config: {} } }, /an oder aus/);
  bad({ smb1_disabled: { active: true, severity: "kritisch", config: {} } }, /Schwere/);
  bad({ smb1_disabled: { active: true, severity: "high", config: { extra: 1 } } }, /Unbekanntes Feld/);
  bad({ smb1_disabled: { active: true, severity: "high", config: { applies_to: "drucker" } } }, /Gilt für/);
  bad({ smb1_disabled: { active: true, severity: "high", config: [] } }, /Einstellungen/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: [] } } }, /mindestens/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: ["x".repeat(201)] } } }, /200 Zeichen/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: Array.from({ length: 101 }, (_, i) => `p${i}`) } } }, /100 Einträge/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: ["a\u0000b"] } } }, /Steuerzeichen/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: ["***"] } } }, /nur aus \*/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: ["a*b*c*d*e*f*g*h*i*j*k*l"] } } }, /höchstens 10/);
  bad({ forbidden_software: { active: true, severity: "high", config: { patterns: "AnyDesk" } } }, /Liste/);
  bad({ patch_backlog_max_days: { active: true, severity: "high", config: { days: 0 } } }, /1 bis 365/);
  bad({ patch_backlog_max_days: { active: true, severity: "high", config: { days: 2.5 } } }, /ganze Zahl/);
  bad({ screen_lock_max_minutes: { active: true, severity: "high", config: { minutes: 9999 } } }, /1 bis 240/);
  bad({ min_version: { active: true, severity: "high", config: { items: [{ pattern: "Chrome", version: "neu" }] } } }, /Version/);
  bad({ min_version: { active: true, severity: "high", config: { items: [{ pattern: "", version: "1" }] } } }, /Muster/);
  bad({ min_version: { active: true, severity: "high", config: { items: [{ pattern: "a", version: "1", x: 1 }] } } }, /Unbekanntes Feld/);
  bad({ local_admins_allowlist: { active: true, severity: "high", config: { allowed: [] } } }, /mindestens/);
});

test("Regeln prüfen: abgeschaltete Regel darf eine leere Liste haben", () => {
  const v = C.validateRules({ forbidden_software: { active: false, severity: "high", config: { patterns: [] } } });
  assert.equal(v.error, undefined);
  assert.deepEqual(v.rules.forbidden_software.config.patterns, []);
});

test("Vorlage Grundschutz: besteht die eigene Prüfung und enthält, was die Spec verlangt", () => {
  const t = C.TEMPLATES.grundschutz;
  assert.ok(t.label && t.description);
  const v = C.validateRules(t.rules);
  assert.equal(v.error, undefined, v.error);
  assert.deepEqual(v.rules.forbidden_software.config.patterns, ["TeamViewer*", "AnyDesk*", "RustDesk*", "Splashtop Personal*", "uTorrent*"]);
  assert.equal(v.rules.forbidden_software.severity, "high");
  assert.equal(v.rules.patch_backlog_max_days.config.days, 30);
  assert.equal(v.rules.reboot_pending_max_days.config.days, 14);
  assert.equal(v.rules.screen_lock_max_minutes.config.minutes, 15);
  assert.equal(v.rules.backup_last_success_max_days.config.applies_to, "servers", "Arbeitsplätze sichern meist nicht selbst");
  for (const k of ["av_active", "disk_encryption", "smb1_disabled", "rdp_disabled_or_nla", "defender_tamper_protection", "firewall_all_profiles"]) {
    assert.equal(v.rules[k].active, true, k);
  }
  assert.equal(v.rules.required_software, undefined, "Pflicht-Software ist kundenspezifisch");
});

// --- Vererbung und Geltung ---------------------------------------------------------------------------
test("Vererbung: je Regelart gewinnt die genaueste Ebene, auch eine abgeschaltete", () => {
  const layers = [
    { id: 1, scope: "global", label: "Globale Einstellungen" },
    { id: 7, scope: "customer", label: "Richtlinie Kunde A" },
    { id: 9, scope: "device", label: "Richtlinie Gerät PC-1" },
  ];
  const rules = [
    { id: 11, policy_id: 1, kind: "forbidden_software", active: true, severity: "high", config: { patterns: ["AnyDesk*"] } },
    { id: 12, policy_id: 1, kind: "smb1_disabled", active: true, severity: "high", config: {} },
    { id: 13, policy_id: 7, kind: "forbidden_software", active: true, severity: "medium", config: { patterns: ["uTorrent*"] } },
    { id: 14, policy_id: 9, kind: "smb1_disabled", active: false, severity: "high", config: {} },
    { id: 15, policy_id: 99, kind: "disk_encryption", active: true, severity: "high", config: {} },
  ];
  const eff = C.effectiveRules(layers, rules);
  const by = Object.fromEntries(eff.map((r) => [r.kind, r]));
  assert.equal(by.forbidden_software.id, 13);
  assert.equal(by.forbidden_software.layer.label, "Richtlinie Kunde A");
  assert.equal(by.smb1_disabled.id, 14);
  assert.equal(by.smb1_disabled.active, false);
  assert.equal(by.disk_encryption, undefined, "Regel einer fremden Ebene gilt nicht");
});

test("Geltung: nur Server / nur Arbeitsplätze nach der Geräterolle", () => {
  assert.equal(C.appliesTo({ applies_to: "servers" }, "windows-server"), true);
  assert.equal(C.appliesTo({ applies_to: "servers" }, "domain-controller"), true);
  assert.equal(C.appliesTo({ applies_to: "servers" }, "windows-notebook"), false);
  assert.equal(C.appliesTo({ applies_to: "workstations" }, "windows-workstation"), true);
  assert.equal(C.appliesTo({ applies_to: "workstations" }, "hyper-v-host"), false);
  assert.equal(C.appliesTo({}, "terminal-server"), true);
});

// --- Zahlen ------------------------------------------------------------------------------------------
test("Prozent: erfüllte über erfüllte plus abweichende, unbekannt zählt nicht, 100 nur ohne Abweichung", () => {
  assert.deepEqual(C.summarize([{ state: "ok" }, { state: "ok" }, { state: "deviation" }, { state: "unknown" }]),
    { ok: 2, deviation: 1, unknown: 1, total: 4, percent: 66 });
  assert.equal(C.summarize([{ state: "unknown" }]).percent, null);
  const many = [...Array(999).fill({ state: "ok" }), { state: "deviation" }];
  assert.equal(C.summarize(many).percent, 99, "99,9 % wird nicht zu 100 % gerundet");
  assert.equal(C.summarize([{ state: "ok" }]).percent, 100);
});

test("Score-Eingabe: verbotene Software, fehlende Pflicht-Software, fehlende Verschlüsselung", () => {
  const input = C.scoreInput([
    { kind: "forbidden_software", state: "deviation", detail: { items: ["AnyDesk 8.0"] } },
    { kind: "required_software", state: "deviation", detail: { items: ["Veeam*"] } },
    { kind: "disk_encryption", state: "deviation", detail: {} },
    { kind: "smb1_disabled", state: "deviation", detail: {} },
    { kind: "required_software", state: "ok", detail: {} },
  ]);
  assert.deepEqual(input, { forbidden: ["AnyDesk 8.0"], requiredMissing: ["Veeam*"], encryptionMissing: true });
  assert.equal(C.scoreInput([]), null);
});

test("Kurztext einer Regel für Übersicht und Verlauf", () => {
  assert.equal(C.ruleText("forbidden_software", { patterns: ["A*", "B*", "C*", "D*"] }), "Verbotene Software: A*, B*, C* und 1 weiteres");
  assert.equal(C.ruleText("patch_backlog_max_days", { days: 30 }), "Windows-Updates höchstens 30 Tage offen");
  assert.equal(C.ruleText("screen_lock_max_minutes", { minutes: 15, applies_to: "workstations" }), "Bildschirmsperre nach höchstens 15 Minuten (nur Arbeitsplätze und Notebooks)");
  assert.equal(C.ruleText("smb1_disabled", {}), "SMBv1 aus");
});

// --- Agent 2.9: TPM und Secure Boot aus dem Block hardware -------------------------------------------------
test("tpm_ready: TPM 2.0 bereit = erfüllt; fehlt, 1.2 oder nicht bereit = Abweichung; ohne Block unbekannt (ab 2.9)", () => {
  const hw = (tpm, extra = {}) => ({ hardware: { tpm, secureBoot: true, notes: {}, collected_at: ago(1), ...extra } });
  assert.deepEqual(ev("tpm_ready", {}, hw({ present: true, version: "2.0", ready: true })).state, "ok");
  assert.equal(ev("tpm_ready", {}, hw({ present: true, version: "2.0", ready: true })).detail.text, "TPM 2.0 bereit");
  assert.equal(ev("tpm_ready", {}, hw({ present: false, version: "", ready: false })).state, "deviation");
  assert.equal(ev("tpm_ready", {}, hw({ present: true, version: "1.2", ready: true })).state, "deviation");
  assert.equal(ev("tpm_ready", {}, hw({ present: true, version: "2.0", ready: false })).state, "deviation");
  const unread = ev("tpm_ready", {}, hw({ present: true, version: "2.0", ready: null }, { notes: { tpm: "Bereitschaft: kein Zugriff (Administratorrechte nötig)" } }));
  assert.equal(unread.state, "unknown");
  assert.match(unread.detail.text, /Administratorrechte/);
  assert.equal(ev("tpm_ready", {}, hw(null)).state, "unknown");
  const old = ev("tpm_ready", {}, {});
  assert.equal(old.state, "unknown");
  assert.equal(old.detail.hint, "agent29");
  assert.equal(old.detail.text, "Liefert der Agent ab Version 2.9.");
  assert.equal(ev("tpm_ready", {}, hw({ present: false }, { collected_at: ago(45) })).state, "unknown", "veraltet");
});

test("secure_boot_on: an/aus; BIOS-Start und nicht lesbar sind unbekannt", () => {
  const hw = (secureBoot, firmwareType = "UEFI", notes = {}) => ({ hardware: { secureBoot, bios: { firmwareType }, notes, collected_at: ago(1) } });
  assert.equal(ev("secure_boot_on", {}, hw(true)).state, "ok");
  assert.equal(ev("secure_boot_on", {}, hw(false)).state, "deviation");
  const bios = ev("secure_boot_on", {}, hw(null, "BIOS"));
  assert.equal(bios.state, "unknown");
  assert.match(bios.detail.text, /BIOS-Modus/);
  assert.match(ev("secure_boot_on", {}, hw(null, "UEFI", { secureBoot: "Zustand nicht lesbar" })).detail.text, /nicht ermittelbar \(Zustand nicht lesbar\)/);
  assert.equal(ev("secure_boot_on", {}, {}).detail.hint, "agent29");
  assert.equal(C.validateRules({ tpm_ready: { active: true, severity: "medium", config: { applies_to: "workstations" } }, secure_boot_on: { active: true, severity: "high", config: {} } }).error, undefined);
});
