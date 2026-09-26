// Übungen und Tests mit Nachweis (BSI-Standard 200-4, Tiefe-Runde emergency, Audit S3 E6). Reine
// Logik, kein I/O. Mindestens einmal im Jahr je Kunde, bei geübten Szenarien auch je Szenario;
// Versicherer und Prüfer fragen nach dem Nachweis (Datum, Teilnehmende, Ergebnis, Maßnahmen).
"use strict";

const { DAY_MS } = require("./reminders");

const EXERCISE_KINDS = ["alarmierung", "tabletop", "wiederherstellung", "notfalluebung"];
const EXERCISE_KIND_LABELS = {
  alarmierung: "Alarmierungstest",
  tabletop: "Planspiel (Tabletop)",
  wiederherstellung: "Wiederherstellungstest",
  notfalluebung: "Notfallübung",
};
const EXERCISE_RESULTS = ["", "erfolgreich", "maengel", "nicht_bestanden"];
const EXERCISE_RESULT_LABELS = { "": "noch offen", erfolgreich: "erfolgreich", maengel: "mit Mängeln", nicht_bestanden: "nicht bestanden" };
const DUE_SOON_DAYS = 30;

function dayTs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function isoDay(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}
function plusOneYear(iso) {
  const ts = dayTs(iso);
  if (ts == null) return null;
  const d = new Date(ts);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return isoDay(d.getTime());
}

// Zustand aus einer Liste von Übungen (einer Kunden- oder Szenario-Teilmenge).
// → { state: "never"|"due"|"soon"|"ok", lastPerformed, nextDue, planned }
function stateOf(list, now) {
  const performed = list.map((e) => e.performed_on).filter((d) => dayTs(d) != null).sort();
  const lastPerformed = performed.length ? performed[performed.length - 1] : null;
  const today = isoDay(now);
  const planned = list
    .filter((e) => !e.performed_on && dayTs(e.planned_on) != null && e.planned_on >= today)
    .map((e) => e.planned_on)
    .sort()[0] || null;
  if (!lastPerformed) return { state: "never", lastPerformed: null, nextDue: planned, planned };
  const nextDue = plusOneYear(lastPerformed);
  const endOfDue = dayTs(nextDue) + DAY_MS;
  let state = "ok";
  if (endOfDue <= now) state = "due";
  else if (endOfDue - now <= DUE_SOON_DAYS * DAY_MS) state = "soon";
  return { state, lastPerformed, nextDue, planned };
}

// Gesamt- und Szenario-Fälligkeit. scenarios: [{ id, title }] des Kunden.
function exerciseStatus(exercises = [], scenarios = [], now = Date.now()) {
  const overall = stateOf(exercises, now);
  const perScenario = scenarios
    .map((s) => {
      const list = exercises.filter((e) => e.scenario_id === s.id);
      if (list.length === 0) return null;
      return { scenarioId: s.id, title: s.title, ...stateOf(list, now) };
    })
    .filter(Boolean);
  // Offene Maßnahmen: Frist gesetzt, nicht erledigt.
  const today = isoDay(now);
  const openMeasures = exercises
    .filter((e) => String(e.measures || "").trim() && !Number(e.measures_done))
    .map((e) => ({ exerciseId: e.id, title: e.title, due: e.measures_due || null, overdue: !!(e.measures_due && e.measures_due < today) }));
  return { ...overall, perScenario, openMeasures };
}

// „Übung in den letzten 12 Monaten“ für die Vollständigkeit.
function hasRecentExercise(exercises = [], now = Date.now()) {
  const s = stateOf(exercises, now);
  return s.state === "ok" || s.state === "soon";
}

module.exports = {
  EXERCISE_KINDS,
  EXERCISE_KIND_LABELS,
  EXERCISE_RESULTS,
  EXERCISE_RESULT_LABELS,
  DUE_SOON_DAYS,
  exerciseStatus,
  hasRecentExercise,
  plusOneYear,
  stateOf,
};
