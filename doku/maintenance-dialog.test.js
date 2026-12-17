// Nachbesserung Welle G (Befund 6): Der Wartungsdialog prüft Dauerwartung und ein vergangenes Enddatum schon im
// Dialog (mit den Worten des Servers) und bleibt bei einer Ablehnung des Servers offen: Eingaben bleiben, der Grund
// steht im Dialog, der Knopf ruht, solange die Anfrage läuft. Dasselbe im Dialog „Serie bearbeiten“.
//
// Der reine Teil (maintenance-ui.js) wird gegen die Prüfung des Servers (lib/maintenance*.js) gehalten; die
// Dialogfunktionen aus public/rmm-worklist-ui.js laufen echt im vm-Kontext, nur Browser-Dinge sind Attrappen.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const U = require("./public/maintenance-ui.js");
const maintenance = require("./lib/maintenance");
const series = require("./lib/maintenance-series");

const NOW = new Date("2026-10-02T08:00:00Z"); // 10:00 in Berlin
const week = (extra) => ({ kind: "weekly", weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 60, reason: "", ...extra });

// --- vorab im Dialog ---------------------------------------------------------------------------------
test("Dauerwartung wird vorab gemeldet: alle sieben Tage rund um die Uhr; sechs Tage rund um die Uhr oder sieben Tage halbtags sind erlaubt", () => {
  assert.match(U.payloadFromForm(week({ durationMin: 1440 }), NOW).error, /ganze Woche ab — das wäre Dauerwartung/);
  assert.ok(U.payloadFromForm(week({ weekdays: [1, 2, 3, 4, 5, 6], durationMin: 1440 }), NOW).payload, "6 × 24 h ist Wartung am Stück, aber keine Dauerwartung");
  assert.ok(U.payloadFromForm(week({ durationMin: 720 }), NOW).payload, "7 × 12 h");
  assert.match(U.payloadFromForm(week({ weekdays: ["1", "2", "3", "4", "5", "6", "7", "7"], durationMin: "1440" }), NOW).error, /Dauerwartung/, "Schreibweisen aus dem Formular");
});

test("vergangenes Enddatum wird vorab gemeldet — gerechnet nach dem Kalendertag in Berlin, nicht in der Zeitzone des Browsers", () => {
  assert.equal(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-10-01" }), NOW).error, "Das Enddatum liegt in der Vergangenheit.");
  assert.equal(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-10-02" }), NOW).payload.recurrence.until, "2026-10-02", "heute ist erlaubt");
  assert.equal(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-12-31" }), NOW).payload.recurrence.until, "2026-12-31");
  // 21:30 UTC am 1.10. ist 23:30 in Berlin: der 1.10. gilt noch als heute. 22:30 UTC ist schon 00:30 am 2.10.
  assert.ok(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-10-01" }), new Date("2026-10-01T21:30:00Z")).payload);
  assert.equal(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-10-01" }), new Date("2026-10-01T22:30:00Z")).error, "Das Enddatum liegt in der Vergangenheit.");
  assert.equal(U.berlinToday(new Date("2026-10-01T22:30:00Z")), "2026-10-02");
  assert.equal(U.berlinToday(new Date("2026-03-28T23:30:00Z")), "2026-03-29", "Sommerzeit-Umstellung (Nacht auf Sonntag)");
  assert.match(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-02-30" }), NOW).error, /JJJJ-MM-TT/, "Datum, das es nicht gibt");
  assert.match(U.payloadFromForm(week({ weekdays: [7], untilDate: "morgen" }), NOW).error, /JJJJ-MM-TT/);
});

test("einmalig bis Zeitpunkt: mehr als 30 Tage voraus wird vorab gemeldet", () => {
  assert.equal(U.payloadFromForm({ kind: "once", dur: "until", until: "2026-11-15T10:00:00Z" }, NOW).error, "Höchstens 30 Tage am Stück.");
  assert.ok(U.payloadFromForm({ kind: "once", dur: "until", until: "2026-11-01T08:00:00Z" }, NOW).payload, "genau 30 Tage ist erlaubt");
});

test("Serie bearbeiten: Enddatum vorab geprüft, leer = unbefristet, Grund und Patches bevorzugt unverändert durchgereicht", () => {
  assert.deepEqual(U.seriesPatchFromForm({ until: "", reason: "  Patchtag ", preferPatching: true }, NOW), { payload: { reason: "Patchtag", preferPatching: true, until: null } });
  assert.deepEqual(U.seriesPatchFromForm({ until: "2026-12-31", reason: "", preferPatching: false }, NOW), { payload: { reason: "", preferPatching: false, until: "2026-12-31" } });
  assert.equal(U.seriesPatchFromForm({ until: "2026-09-30" }, NOW).error, "Das Enddatum liegt in der Vergangenheit.");
  assert.match(U.seriesPatchFromForm({ until: "31.12.2026" }, NOW).error, /JJJJ-MM-TT/);
});

// --- gleiche Zahlen und Worte wie der Server ------------------------------------------------------------
test("die Grenzen und Texte stimmen mit der Prüfung des Servers überein (eine Quelle der Wahrheit, hier gegengehalten)", () => {
  assert.equal(U.MAX_DAYS, maintenance.MAX_DAYS);
  assert.equal(U.MAX_DURATION_MIN, series.MAX_DURATION_MIN);
  const target = { scope: "device", deviceId: 5 };
  const serverWhole = series.validateSeries({ ...target, recurrence: { weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 1440 } }, NOW).error;
  assert.equal(U.payloadFromForm(week({ durationMin: 1440 }), NOW).error, serverWhole);
  const serverPast = series.validateSeries({ ...target, recurrence: { weekdays: [7], startTime: "02:00", durationMin: 60, until: "2026-10-01" } }, NOW).error;
  assert.equal(U.payloadFromForm(week({ weekdays: [7], untilDate: "2026-10-01" }), NOW).error, serverPast);
  const serverLong = maintenance.validateWindow({ ...target, until: "2026-11-15T10:00:00Z" }, NOW).error;
  assert.equal(U.payloadFromForm({ kind: "once", dur: "until", until: "2026-11-15T10:00:00Z" }, NOW).error, serverLong);
  const serverPatch = series.validateSeriesPatch({ until: "2026-09-30" }, { recurrence: { weekdays: [7], start_time: "02:00", duration_min: 60, tz: "Europe/Berlin" }, starts_at: "2026-09-01T00:00:00Z" }, { now: NOW }).error;
  assert.equal(U.seriesPatchFromForm({ until: "2026-09-30" }, NOW).error, serverPatch);
  // Was der Dialog durchlässt, nimmt der Server an.
  const ok = U.payloadFromForm(week({ weekdays: [1, 7], untilDate: "2026-12-31", durationMin: 180 }), NOW).payload;
  assert.equal(series.validateSeries({ ...target, ...ok }, NOW).error, undefined);
});

// --- Dialog: Ablehnung des Servers lässt ihn offen ----------------------------------------------------------
const SRC = fs.readFileSync(path.join(__dirname, "public", "rmm-worklist-ui.js"), "utf8");
function fnSource(name) {
  const at = SRC.indexOf(`async function ${name}(`);
  assert.ok(at >= 0, `${name} nicht gefunden`);
  let i = SRC.indexOf("{", SRC.indexOf(")", at)), depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}" && --depth === 0) break;
  }
  return SRC.slice(at, i + 1);
}

// Ein Formularersatz: Elemente nach Selektor, Wochentage als Liste.
function fakeForm(values = {}) {
  const els = new Map();
  const el = (sel, init = {}) => { if (!els.has(sel)) els.set(sel, { value: "", checked: false, hidden: false, disabled: false, textContent: "", dataset: {}, ...init }); return els.get(sel); };
  const defaults = {
    "#mw-kind": { value: "once" }, "#mw-reason": { value: "" }, "#mw-prefer": { checked: false }, "#mw-dur": { value: "4" }, "#mw-until": { value: "2026-10-03T10:00" },
    "#mw-start": { value: "02:00" }, "#mw-len": { value: "180" }, "#mw-until-day": { value: "" }, "#mw-error": { hidden: true }, "#mw-submit": {},
    "#mwe-until": { value: "" }, "#mwe-reason": { value: "" }, "#mwe-prefer": { checked: false }, "#mwe-error": { hidden: true }, "#mwe-submit": {},
  };
  for (const [sel, init] of Object.entries(defaults)) el(sel, { ...init, ...(values[sel] || {}) });
  const days = (values.days || [7]).map((n) => ({ dataset: { mwDay: String(n) } }));
  return { els, querySelector: (sel) => el(sel), querySelectorAll: (sel) => (sel === "[data-mw-day]:checked" ? days : []) };
}

// Lädt die Dialogfunktionen mit Attrappen. `rmmDialog` merkt sich die Rückgabewerte von collect (wie das echte: ein
// Wert schließt den Dialog, undefined lässt ihn offen).
function load(names, { api, form }) {
  const log = { notices: [], errors: [], closed: false, collected: [] };
  const ctx = vm.createContext({
    window: { dokuMaintenance: U },
    api,
    // Die Fehlerzeile ist hier ihr eigener Bereich (errorScope); fieldError/clearFieldError setzen Text und hidden wie die echten.
    errorScope: (slot) => slot,
    stackDialog: {
      notice: (t) => log.notices.push(t), error: (t) => log.errors.push(t),
      fieldError: (slot, msg) => { slot.textContent = msg; slot.hidden = false; },
      clearFieldError: (slot) => { slot.textContent = ""; slot.hidden = true; },
    },
    escapeHtml: (s) => String(s ?? ""),
    wlLocalInput: () => "2026-10-02T12:00",
    maintenanceScopeText: () => "Gerät SRV-01",
    MW_ALWAYS_HTML: "", MW_PREFER_HINT: "",
    rmmDialog: async (_html, _id, collect) => {
      const v = await collect(form);
      log.collected.push(v);
      log.closed = v !== undefined;
      return log.closed ? v : null;
    },
  });
  vm.runInContext(`${names.map(fnSource).join("\n")}\nthis.fns = { ${names.join(", ")} };`, ctx);
  return { fns: ctx.fns, log };
}

test("Anlegen: lehnt der Server ab, bleibt der Dialog offen, der Grund steht im Dialog, die Eingaben bleiben, der Knopf ist wieder frei", async () => {
  const form = fakeForm({ "#mw-kind": { value: "weekly" }, "#mw-reason": { value: "Serverumzug" }, days: [1, 2, 3, 4, 5, 6, 7], "#mw-len": { value: "1440" } });
  // Der Dialog fängt diese Eingabe schon selbst ab; der Server-Weg wird mit einer Eingabe geprüft, die der Dialog durchlässt.
  form.els.get("#mw-len").value = "180";
  let calls = 0;
  const api = async (url, opts) => {
    calls += 1;
    assert.equal(url, "/api/rmm/maintenance");
    assert.equal(opts.method, "POST");
    throw new Error("Der Kunde dieses Geräts liegt im Papierkorb.");
  };
  const { fns, log } = load(["openMaintenanceDialog"], { api, form });
  const created = await fns.openMaintenanceDialog({ scope: "device", deviceId: 5, label: "SRV-01" });
  assert.equal(created, false, "nicht angelegt");
  assert.equal(calls, 1);
  assert.equal(log.collected[0], undefined, "collect meldet „offen lassen“");
  assert.equal(log.closed, false);
  const err = form.els.get("#mw-error");
  assert.equal(err.textContent, "Der Kunde dieses Geräts liegt im Papierkorb.");
  assert.equal(err.hidden, false);
  assert.equal(form.els.get("#mw-submit").disabled, false, "der Knopf ruht nicht dauerhaft");
  assert.equal(form.els.get("#mw-reason").value, "Serverumzug", "Eingaben bleiben");
  assert.deepEqual(log.errors, [], "kein Popup über einer leeren Seite");
  assert.deepEqual(log.notices, []);
});

test("Anlegen: Fehler im Dialog (Client) ruft den Server gar nicht erst", async () => {
  const form = fakeForm({ "#mw-kind": { value: "weekly" }, days: [1, 2, 3, 4, 5, 6, 7], "#mw-len": { value: "1440" } });
  let calls = 0;
  const { fns } = load(["openMaintenanceDialog"], { api: async () => { calls += 1; return {}; }, form });
  assert.equal(await fns.openMaintenanceDialog({ scope: "device", deviceId: 5, label: "SRV-01" }), false);
  assert.equal(calls, 0);
  assert.match(form.els.get("#mw-error").textContent, /Dauerwartung/);
  assert.equal(form.els.get("#mw-error").hidden, false);
  // Vergangenes Enddatum: dasselbe.
  const form2 = fakeForm({ "#mw-kind": { value: "weekly" }, days: [7], "#mw-until-day": { value: "2020-01-01" } });
  const second = load(["openMaintenanceDialog"], { api: async () => { calls += 1; return {}; }, form: form2 });
  assert.equal(await second.fns.openMaintenanceDialog({ scope: "device", deviceId: 5, label: "SRV-01" }), false);
  assert.equal(calls, 0);
  assert.equal(form2.els.get("#mw-error").textContent, "Das Enddatum liegt in der Vergangenheit.");
});

test("Anlegen: bei Erfolg schließt der Dialog, die Rückmeldung nennt das Ergebnis; Gerätegruppen und Ziel reisen mit", async () => {
  const sent = [];
  const form = fakeForm({ "#mw-reason": { value: "Updates" }, "#mw-prefer": { checked: true } });
  const { fns, log } = load(["openMaintenanceDialog"], { api: async (url, opts) => { sent.push(JSON.parse(opts.body)); return { created: 1 }; }, form });
  assert.equal(await fns.openMaintenanceDialog({ scope: "device", customerId: 3, deviceId: 5, label: "SRV-01" }), true);
  assert.deepEqual(sent[0], { reason: "Updates", preferPatching: true, hours: 4, scope: "device", customerId: 3, deviceId: 5 });
  assert.equal(log.closed, true);
  assert.deepEqual(log.notices, ["Wartung gestartet."]);
  const many = [];
  const form2 = fakeForm();
  const second = load(["openMaintenanceDialog"], { api: async (url, opts) => { many.push(JSON.parse(opts.body)); return { created: 3 }; }, form: form2 });
  assert.equal(await second.fns.openMaintenanceDialog({ deviceIds: [1, 2, 3], label: "3 Geräte" }), true);
  assert.deepEqual(many[0].deviceIds, [1, 2, 3]);
  assert.deepEqual(second.log.notices, ["Wartung für 3 Geräte gestartet."]);
});

test("Serie bearbeiten: Ablehnung des Servers lässt den Dialog offen und nennt den Grund darin; Erfolg schließt und meldet", async () => {
  const m = { id: 9, recurrence: { until: "2026-12-31" }, recurrence_text: "wöchentlich", reason: "", prefer_patching: false };
  const form = fakeForm({ "#mwe-until": { value: "2026-08-01" }, "#mwe-reason": { value: "neu" } });
  // Datum liegt in der Zukunft relativ zu 2020, aber das Skript benutzt die echte Uhr: ein künftiges Datum wählen.
  form.els.get("#mwe-until").value = "2099-01-01";
  let attempt = 0;
  const api = async (url, opts) => {
    attempt += 1;
    assert.equal(url, "/api/rmm/maintenance/9");
    assert.equal(opts.method, "PATCH");
    if (attempt === 1) throw new Error("Das Enddatum liegt vor dem Beginn der Serie.");
    return { id: 9 };
  };
  const { fns, log } = load(["openSeriesEditDialog"], { api, form });
  assert.equal(await fns.openSeriesEditDialog(m), false);
  assert.equal(form.els.get("#mwe-error").textContent, "Das Enddatum liegt vor dem Beginn der Serie.");
  assert.equal(form.els.get("#mwe-error").hidden, false);
  assert.equal(form.els.get("#mwe-reason").value, "neu");
  assert.equal(form.els.get("#mwe-submit").disabled, false);
  assert.deepEqual(log.errors, []);
  // Zweiter Versuch im selben Dialog: Fehler weg, gespeichert, Rückmeldung.
  const again = load(["openSeriesEditDialog"], { api, form });
  assert.equal(await again.fns.openSeriesEditDialog(m), true);
  assert.equal(form.els.get("#mwe-error").hidden, true, "alter Fehler verschwindet beim nächsten Versuch");
  assert.deepEqual(again.log.notices, ["Serie gespeichert."]);
  // Vergangenes Enddatum: schon im Dialog, kein Aufruf.
  const past = fakeForm({ "#mwe-until": { value: "2020-01-01" } });
  let calls = 0;
  const third = load(["openSeriesEditDialog"], { api: async () => { calls += 1; return {}; }, form: past });
  assert.equal(await third.fns.openSeriesEditDialog(m), false);
  assert.equal(calls, 0);
  assert.equal(past.els.get("#mwe-error").textContent, "Das Enddatum liegt in der Vergangenheit.");
});

test("Quelltext: beide Dialoge haben ein Fehlerfeld mit role=alert, der Knopf trägt eine id, und es gibt kein stackDialog.error mehr nach dem Schließen", () => {
  const create = fnSource("openMaintenanceDialog");
  const edit = fnSource("openSeriesEditDialog");
  assert.match(create, /id="mw-error" role="alert" hidden/);
  assert.match(edit, /id="mwe-error" role="alert" hidden/);
  assert.match(edit, /id="mwe-submit"/);
  assert.doesNotMatch(create, /stackDialog\.error/);
  assert.doesNotMatch(edit, /stackDialog\.error/);
});
