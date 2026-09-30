// Regel-Editor in public/app.js (Workflow-Automationen): die Zeilen-Bausteine laufen ohne Browser, und
// was die Oberfläche an den Server schickt, besteht dessen Prüfschritt.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const V = require("../lib/validate");
const appJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const code = appJs.slice(appJs.indexOf("const AUT_TRIGGER_OPTIONS"), appJs.indexOf("async function openAutomationDialog"));

const escapeHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sandbox = {
  escapeHtml,
  SOURCE_LABELS: { intern: "intern", email: "E-Mail", portal: "Kundenportal", monitoring: "Monitoring", telefon: "Telefon (3CX)" },
  STATUS_LABELS: { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" },
  PRIORITY_LABELS: { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" },
  meta: { priorities: ["niedrig", "normal", "hoch", "kritisch"], sources: ["intern", "email", "portal", "monitoring", "telefon"], categories: [] },
  tagsCache: [{ id: 7, name: "VIP" }],
  customerOptionsHtml: () => '<option value="">— Kunde wählen —</option><option value="5">Musterbau</option>',
  teamOptionsHtml: () => '<option value="">— Gruppe wählen —</option><option value="2">Notdienst</option>',
  userOptionsHtml: () => '<option value="">— Person wählen —</option><option value="a.schmidt">Anna</option>',
  fmtDate: String,
};
vm.runInNewContext(`${code}\nthis.api = { autNewCondition, autNewStep, autConditionRowHtml, autStepRowHtml, autCleanCondition, autCleanStep, autFlowProblem, autProbeHtml, autLogHtml, AUT_COND_TYPES, AUT_STEP_TYPES };`, sandbox);
const UI = sandbox.api;
const ctx = { templates: [{ id: 3, title: "Eingang" }] };

test("Jede Bedingungs- und Aktionsart zeichnet eine Zeile mit beschrifteten Feldern", () => {
  UI.AUT_COND_TYPES.forEach(([type], i) => {
    const html = UI.autConditionRowHtml(UI.autNewCondition(type), 0, i, ctx);
    assert.match(html, /class="field-row aut-row"/);
    assert.match(html, /aut-cond-del/, `${type}: Entfernen-Knopf`);
    for (const m of html.matchAll(/<(?:select|input|textarea)[^>]*\bid="(auf\d+)"/g)) assert.ok(html.includes(`for="${m[1]}"`), `${type}: Feld ${m[1]} hat ein Etikett`);
  });
  UI.AUT_STEP_TYPES.forEach(([type], i) => {
    const html = UI.autStepRowHtml(UI.autNewStep(type), i, UI.AUT_STEP_TYPES.length, ctx);
    assert.match(html, /aut-step-del/, `${type}: Entfernen`);
    for (const m of html.matchAll(/<(?:select|input|textarea)[^>]*\bid="(auf\d+)"/g)) assert.ok(html.includes(`for="${m[1]}"`), `${type}: Feld ${m[1]} hat ein Etikett`);
  });
  assert.match(UI.autConditionRowHtml(UI.autNewCondition("time"), 0, 0, ctx), /<legend>Wochentage<\/legend>/);
  assert.doesNotMatch(UI.autStepRowHtml(UI.autNewStep("note"), 0, 1, ctx), /style=/);
});

test("Antwort an den Melder: Hinweis „geht an den Kunden“ und ausdrücklicher Haken", () => {
  const html = UI.autStepRowHtml(UI.autNewStep("reply"), 0, 1, ctx);
  assert.match(html, /! Geht an den Kunden/);
  assert.match(html, /data-k="toCustomer"/);
  assert.match(html, /Ja, diese Antwort geht an den Kunden/);
  assert.doesNotMatch(html, /toCustomer"[^>]* checked/, "Vorgabe: nicht angehakt");
});

test("Was die Oberfläche schickt, besteht die Prüfung des Servers", () => {
  const state = {
    groups: [
      [{ ...UI.autNewCondition("customer"), customerId: "5" }, { ...UI.autNewCondition("text"), contains: " dringend " }],
      [{ ...UI.autNewCondition("sla"), state: "gerissen", not: true }, { ...UI.autNewCondition("time"), weekdays: [6, 7] }, UI.autNewCondition("contract"), { ...UI.autNewCondition("status_since"), hours: "4" }],
      [],
    ],
    steps: [
      { ...UI.autNewStep("assignee"), username: "a.schmidt" }, { ...UI.autNewStep("team"), teamId: "2" }, UI.autNewStep("priority"),
      { ...UI.autNewStep("category"), value: "Störung" }, { ...UI.autNewStep("tag"), tagId: "7" }, { ...UI.autNewStep("note"), text: "Hallo" },
      { ...UI.autNewStep("reply"), templateId: "3", toCustomer: true }, { ...UI.autNewStep("watcher"), username: "b.keller" }, UI.autNewStep("status"),
      { ...UI.autNewStep("notify"), teamId: "2" }, { type: "wait", minutes: "15" }, { ...UI.autNewStep("notify"), teamId: 0, username: "a.schmidt" },
    ],
  };
  assert.equal(UI.autFlowProblem(state, "geaendert"), "");
  const body = { name: "UI", trigger: "geaendert", conditions: { v: 2, groups: state.groups.filter((g) => g.length).map((g) => g.map(UI.autCleanCondition)), once: false }, actions: { v: 2, steps: state.steps.map(UI.autCleanStep) } };
  const r = V.validateAutomation(body);
  assert.equal(r.error, undefined);
  assert.equal(r.value.flow.groups.length, 2, "die leere Gruppe fällt weg");
  assert.equal(r.value.flow.steps.length, 12);
  assert.deepEqual(r.value.flow.groups[1].find((c) => c.type === "time").weekdays, [6, 7]);
});

test("Lücken werden vor dem Speichern gemeldet (deutsch, mit Position)", () => {
  const ok = (over = {}) => ({ groups: [[]], steps: [{ ...UI.autNewStep("note"), text: "x" }], ...over });
  assert.equal(UI.autFlowProblem(ok(), "anlage"), "");
  assert.match(UI.autFlowProblem(ok({ groups: [[UI.autNewCondition("customer")]] }), "anlage"), /Bedingung 1\.1: Kunde wählen/);
  assert.match(UI.autFlowProblem(ok({ groups: [[UI.autNewCondition("text")]] }), "anlage"), /Suchtext fehlt/);
  assert.match(UI.autFlowProblem(ok({ steps: [UI.autNewStep("note")] }), "anlage"), /Aktion 1: Text der Notiz fehlt/);
  assert.match(UI.autFlowProblem(ok({ steps: [{ ...UI.autNewStep("reply"), templateId: "3" }] }), "anlage"), /ausdrücklich bestätigen/);
  assert.match(UI.autFlowProblem(ok({ steps: [{ ...UI.autNewStep("note"), text: "x" }, UI.autNewStep("wait")] }), "anlage"), /Nach der Wartezeit muss noch eine Aktion folgen/);
  assert.match(UI.autFlowProblem(ok({ steps: [UI.autNewStep("wait")] }), "anlage"), /Mindestens eine Aktion/);
});

test("Probelauf-Anzeige nennt Zeichen und Wort, nie nur Farbe", () => {
  const html = UI.autProbeHtml({
    ticket: { label: "T-1001", title: "Drucker" }, triggerLabel: "Bei Änderung", matched: true, alreadyRan: false,
    groups: [{ ok: true, conditions: [{ ok: true, text: "Priorität ist „hoch“" }, { ok: false, text: "Kunde ist „X“" }] }], daysCheck: null,
    steps: [{ text: "Notiz", effect: "wirkt" }, { text: "Priorität", effect: "ohne_wirkung" }, { text: "Warten", effect: "wartet" }, { text: "Antwort", effect: "uebersprungen", note: "kein Mailversand" }, { text: "Später", effect: "spaeter" }],
  });
  for (const word of ["✓ Die Regel würde greifen", "würde ausgeführt", "ohne Wirkung", "wartet:", "übersprungen:", "danach, falls die Bedingung noch gilt", "nichts geändert"]) assert.ok(html.includes(word), word);
  assert.match(UI.autLogHtml({ pending: 1, log: [{ at: 1, ticketId: 4, ticketLabel: "T-1004", ticketTitle: "Titel", outcome: "gebremst", details: ["Rate-Bremse: x"] }] }), /! Gebremst \(Rate-Bremse\)/);
  assert.match(UI.autLogHtml({ pending: 0, log: [] }), /Noch keine Ausführung/);
});
