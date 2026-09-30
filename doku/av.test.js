// Regeln der Virenschutz-Überwachung (av.js, Welle 4 2026-09-30): Produkte zusammenführen, Urteil
// (kein Virenschutz, Echtzeitschutz aus, Signaturen veraltet, Hinweis bei zwei Produkten, Frische),
// Alarmentscheidung, Bedrohungen, Unterdrückung der Check-Art „Defender deaktiviert".
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const av = require("./av");
const parse = require("./lib/av-parse");
const seed = require("./seed-demo-rmm");

const NOW = new Date(Date.UTC(2026, 8, 30, 10, 0, 0));
const DAY = 86400000;
const sc = (name, ps) => ({ name, vendor: parse.vendorOf(name), productState: ps, decoded: parse.decodeProductState(ps) });
const defender = (over = {}) => ({ present: true, error: "", mode: "Normal", service: true, antivirus: true, rtp: true, tamper: true, sigAgeDays: 0, productVersion: "4.18", serviceState: "running", ...over });
const row = (parsed, { sigAgo = 0.2 * DAY, resultAgo = 10 * 60000, alertState = "" } = {}) => ({
  products: av.mergeProducts(parsed), defender: parsed.defender, sig_updated_at: new Date(NOW.getTime() - sigAgo),
  last_result_at: new Date(NOW.getTime() - resultAgo), alert_state: alertState,
});
const ws = (scProducts, def, thirdParty = []) => ({ securityCenter: { state: "ok" }, os: { server: false }, scProducts, defender: def, thirdParty });

test("Defender aktiv, aktuell → Geschützt", () => {
  const v = av.evaluate(row(ws([sc("Windows Defender", 397568)], defender())), { now: NOW });
  assert.equal(v.status, "ok");
  assert.equal(v.label, "Geschützt");
  assert.equal(v.sign, "✓");
  assert.equal(v.alert, null);
  assert.match(v.reason, /Microsoft Defender aktiv, Echtzeitschutz an/);
});

test("Sophos aktiv, Defender passiv → Geschützt mit Sophos, kein Hinweis auf zwei Produkte", () => {
  const parsed = ws([sc("Sophos Intercept X", 266240), sc("Windows Defender", 393472)], defender({ mode: "Passive Mode", rtp: false }),
    [{ key: "sophos", label: "Sophos", installed: true, running: true, service: "SEDService", version: "2024.3" }]);
  const products = av.mergeProducts(parsed);
  assert.equal(products.find((p) => p.key === "sophos").active, true);
  assert.equal(products.find((p) => p.key === "sophos").version, "2024.3");
  assert.equal(products.find((p) => p.key === "defender").state, "passive");
  const v = av.evaluate(row(parsed), { now: NOW });
  assert.equal(v.status, "ok");
  assert.equal(v.primary, "Sophos");
  assert.equal(v.hint, "");
});

test("kein aktiver Virenschutz → Alarm „Kein Virenschutz“ mit Grund als Wort", () => {
  const v = av.evaluate(row(ws([sc("Windows Defender", 393472)], defender({ antivirus: false, rtp: false }))), { now: NOW });
  assert.equal(v.status, "none");
  assert.deepEqual(v.alert, { type: "none", severity: "error" });
  assert.match(v.reason, /Microsoft Defender ist ausgeschaltet/);
  const empty = av.evaluate({ products: [], last_result_at: new Date(NOW.getTime() - 60000) }, { now: NOW });
  assert.equal(empty.status, "none");
  assert.match(empty.reason, /kein Virenschutzprogramm gefunden/);
  const stopped = av.mergeProducts({ securityCenter: { state: "not_available" }, scProducts: [], defender: {}, thirdParty: [{ key: "eset", label: "ESET", running: false, service: "ekrn", version: "11" }] });
  assert.match(av.evaluate({ products: stopped, last_result_at: NOW }, { now: NOW }).reason, /ESET installiert, Dienst läuft nicht/);
});

test("Echtzeitschutz aus → Alarm; pausiertes Drittprodukt ebenso", () => {
  const v = av.evaluate(row(ws([sc("Windows Defender", 397568)], defender({ rtp: false }))), { now: NOW });
  assert.equal(v.status, "rtp_off");
  assert.deepEqual(v.alert, { type: "rtp_off", severity: "error" });
  const snoozed = av.evaluate(row(ws([sc("ESET Endpoint Security", 270352)], null)), { now: NOW });
  assert.equal(snoozed.status, "rtp_off");
  assert.match(snoozed.reason, /ESET \(pausiert\)/);
});

test("Signaturen: Defender nach Alter (Vorgabe 3 Tage, Richtlinie), Drittprodukt nach Sicherheitscenter", () => {
  const parsed = ws([sc("Windows Defender", 397568)], defender());
  const old = av.evaluate(row(parsed, { sigAgo: 4 * DAY }), { now: NOW });
  assert.equal(old.status, "outdated");
  assert.deepEqual(old.alert, { type: "outdated", severity: "warning" });
  assert.match(old.reason, /4 Tage alt \(erlaubt: 3 Tage\)/);
  assert.equal(av.evaluate(row(parsed, { sigAgo: 2.9 * DAY }), { now: NOW }).status, "ok");
  assert.equal(av.evaluate(row(parsed, { sigAgo: 4 * DAY }), { now: NOW, values: { avMaxSignatureAgeDays: 5 } }).status, "ok");
  const third = av.evaluate(row(ws([sc("Bitdefender Endpoint Security Tools", 266256)], null)), { now: NOW });   // 0x041010
  assert.equal(third.status, "outdated");
  // Ohne Signaturangabe (nur Dienst, Server): geschützt, Signaturen nicht prüfbar
  const srv = av.mergeProducts({ securityCenter: { state: "not_available" }, scProducts: [], defender: {}, thirdParty: [{ key: "sentinelone", label: "SentinelOne", running: true }] });
  const vs = av.evaluate({ products: srv, last_result_at: NOW }, { now: NOW });
  assert.equal(vs.status, "ok");
  assert.match(vs.reason, /Signaturen nicht prüfbar/);
});

test("zwei aktive Produkte → Hinweis (kein Alarm); EDR nur über Dienst zählt auf Arbeitsplätzen nicht", () => {
  const two = av.evaluate(row(ws([sc("Windows Defender", 397568), sc("Avast Antivirus", 266240)], defender())), { now: NOW });
  assert.equal(two.status, "ok");
  assert.equal(two.alert, null);
  assert.match(two.hint, /Zwei Virenschutzprogramme gleichzeitig aktiv \(Microsoft Defender, Avast\/AVG\)/);
  const edr = av.evaluate(row(ws([sc("Windows Defender", 397568)], defender(), [{ key: "crowdstrike", label: "CrowdStrike Falcon", running: true }])), { now: NOW });
  assert.equal(edr.hint, "");
  // Server: Defender aktiv UND ESET-Dienst läuft → Hinweis
  const srv = { securityCenter: { state: "not_available" }, os: { server: true }, scProducts: [], defender: defender(), thirdParty: [{ key: "eset", label: "ESET", running: true }] };
  assert.match(av.evaluate(row(srv), { now: NOW }).hint, /Microsoft Defender, ESET/);
});

test("Frische: ohne neues Ergebnis wird „Geschützt“ zu „Unbekannt“ (halten), „Kein Virenschutz“ bleibt", () => {
  const parsed = ws([sc("Windows Defender", 397568)], defender());
  const stale = av.evaluate(row(parsed, { resultAgo: 13 * 3600000 }), { now: NOW });
  assert.equal(stale.status, "unknown");
  assert.equal(stale.hold, true);
  assert.equal(av.evaluate(row(parsed, { resultAgo: 11 * 3600000 }), { now: NOW }).status, "ok");
  const none = av.evaluate(row(ws([sc("Windows Defender", 393472)], defender({ antivirus: false })), { resultAgo: 5 * DAY }), { now: NOW });
  assert.equal(none.status, "none");
  const never = av.evaluate({ products: [] }, { now: NOW });
  assert.equal(never.status, "unknown");
  assert.equal(av.evaluate(row(parsed), { now: NOW, values: { avMonitor: "off" } }).status, "off");
});

test("Alarmentscheidung: öffnen, umstellen, halten, schließen, von Hand aufgelöst nicht neu", () => {
  const none = { alert: { type: "none", severity: "error" }, hold: false };
  const ok = { alert: null, hold: false };
  const hold = { alert: null, hold: true };
  assert.deepEqual(av.alarmDecision({ alert_state: "" }, none), { action: "open", state: "none", severity: "error" });
  assert.deepEqual(av.alarmDecision({ alert_state: "outdated" }, none), { action: "open", state: "none", severity: "error" });
  assert.equal(av.alarmDecision({ alert_state: "none" }, none).action, "none");
  assert.equal(av.alarmDecision({ alert_state: "none" }, hold).action, "none");
  assert.deepEqual(av.alarmDecision({ alert_state: "none" }, ok), { action: "resolve", state: "" });
  assert.equal(av.alarmDecision({ alert_state: "" }, ok).action, "none");
});

test("Bedrohungen: neue offene oder frische alarmieren, alte beseitigte nicht, gemeldete nie doppelt", () => {
  const h = (x) => new Date(NOW.getTime() - x * 3600000);
  const list = [
    { id: 1, status: "quarantined", detected_at: h(2), alerted: false, name: "A" },
    { id: 2, status: "removed", detected_at: h(200), alerted: false, name: "B" },
    { id: 3, status: "active", detected_at: h(300), alerted: false, name: "C" },
    { id: 4, status: "failed", detected_at: h(1), alerted: true, name: "D" },
  ];
  assert.deepEqual(av.threatsToAlert(list, { now: NOW }).map((x) => x.id), [1, 3]);
  assert.equal(av.threatAlertTitle([list[0]]), "Bedrohung erkannt: A");
  assert.equal(av.threatAlertTitle(list), "4 Bedrohungen erkannt");
  assert.match(av.threatAlertDetail([{ name: "A", status: "quarantined", path: "C:\\…\\x.exe" }]), /A \(in Quarantäne, C:\\…\\x\.exe\)/);
  const sum = av.threatSummary(list, { now: NOW });
  assert.equal(sum.count, 4);
  assert.equal(sum.worst, "active");
  assert.equal(sum.open, 2);
});

test("Check-Art „Defender deaktiviert“ schweigt nur auf überwachten Geräten", () => {
  const covered = new Set([7]);
  assert.equal(av.supersedes({ type: "defender_off" }, 7, covered), true);
  assert.equal(av.supersedes({ type: "defender_off" }, 8, covered), false);
  assert.equal(av.supersedes({ type: "firewall_off" }, 7, covered), false);
  assert.equal(av.supersededVerdict(NOW).failed, false);
  // Ereignis-Checks der Vorlage „Sicherheit“ für Defender-Erkennungen ebenso; 5001 und fremde nicht.
  for (const key of ["sec-defender-threat", "sec-defender-behavior", "sec-defender-action", "sec-defender-action-failed"]) {
    assert.equal(av.supersedes({ type: "eventlog_match", template_key: key }, 7, covered), true, key);
  }
  assert.equal(av.supersedes({ type: "eventlog_match", template_key: "sec-defender-rtp-off" }, 7, covered), false);
  assert.equal(av.supersedes({ type: "eventlog_match", template_key: "" }, 7, covered), false);
  assert.equal(av.supersedes({ type: "eventlog_match", template_key: "sec-defender-threat" }, 8, covered), false);
  assert.match(av.supersededVerdict(NOW, { type: "eventlog_match" }).value, /^unterdrückt: Virenschutz-Überwachung aktiv/);
  // Die Schlüssel gibt es wirklich in der Vorlage.
  const tpl = require("./checks").CHECK_TEMPLATES.security.checks.map((c) => c.key);
  for (const key of av.DEFENDER_DETECTION_TEMPLATES) assert.ok(tpl.includes(key), key);
});

test("Richtlinie: Vorgaben und Grenzen", () => {
  assert.deepEqual(av.settingsFrom({}), { mode: "on", intervalMinutes: 240, maxSigAgeDays: 3, ticket: true });
  assert.deepEqual(av.settingsFrom({ avMonitor: "off", avIntervalMinutes: 5, avMaxSignatureAgeDays: 99, avTicket: false }),
    { mode: "off", intervalMinutes: 240, maxSigAgeDays: 3, ticket: false });
  const policies = require("./policies");
  for (const k of ["avMonitor", "avIntervalMinutes", "avMaxSignatureAgeDays", "avTicket"]) assert.equal(policies.SETTINGS[k].group, "Virenschutz", k);
  assert.equal(policies.effectivePolicy([]).values.avMonitor, "on");
});

test("Demo Musterbau: Defender ok, Sophos ok, Signaturen veraltet, ohne Virenschutz, Bedrohung in Quarantäne", () => {
  const devices = seed.AV["Musterbau GmbH"].devices;
  const judge = (host) => {
    const x = devices[host];
    const parsed = seed.avDemoParsed(x.kind, { sigAgeDays: x.sigAgeDays || 0 });
    return av.evaluate({ products: av.mergeProducts(parsed), defender: parsed.defender,
      sig_updated_at: new Date(NOW.getTime() - ((x.sigAgeDays || 0) * DAY + 5 * 3600000)), last_result_at: new Date(NOW.getTime() - 8 * 60000) }, { now: NOW });
  };
  assert.equal(judge("PC-WEBER").status, "ok");
  assert.equal(judge("SRV-DC01").status, "ok");
  const vogel = judge("PC-VOGEL");
  assert.equal(vogel.status, "ok");
  assert.equal(vogel.primary, "Sophos");
  assert.equal(judge("PC-BAUHOF-01").status, "outdated");
  assert.equal(judge("NB-HOFFMANN").status, "none");
  assert.equal(devices["PC-EMPFANG"].threat.status, "quarantined");
  // Die gesäten Alarmzustände passen zum Urteil (sonst öffnete/schlösse der erste Lauf etwas).
  for (const [host, x] of Object.entries(devices)) assert.equal(x.alert || "", judge(host).alert ? judge(host).alert.type : "", host);
  assert.ok(seed.SEEDED_TABLES.includes("rmm_av_agents") && seed.SEEDED_TABLES.includes("rmm_av_threats"));
});
