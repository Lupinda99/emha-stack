// Gültigkeit der Enrollment-Token (Paket H1 „Härtung klein“ 2026-10-02, Punkt 1;
// docs/betrieb/agent-sicherheit.md §9.3 Nr. 6).
//
// Ein Enrollment-Token ist eine Rechtevergabe: wer ihn hat, registriert Geräte bei genau diesem Kunden
// (und Standort). Deshalb läuft er IMMER ab — 1 bis 90 Tage ab Ausstellung, Vorgabe 30. Die Regel
// steht dreimal, mit Absicht:
//   1. hier (ablehnende Prüfung jeder Ausstellung, Bauregel 16 — nie still korrigiert),
//   2. als Trigger in Migration 068 (BEFORE INSERT: kein NULL, höchstens 90 Tage ab created_at) —
//      das fängt jeden künftigen Schreibweg, auch Skripte und Seeds,
//   3. in agent-api.js beim Registrieren (ohne Ablaufdatum keine Registrierung).
// Registrierte Agenten sind davon unberührt: ihr Credential ist kein Enrollment-Token.
"use strict";

const assets = require("../assets");

const DAY_MS = 86400000;
const MIN_DAYS = 1;
const MAX_DAYS = 90;
const DEFAULT_DAYS = 30;

const RANGE_ERROR = `Gültigkeit muss zwischen ${MIN_DAYS} und ${MAX_DAYS} Tagen liegen.`;

// Ganze Zahl 1–90 (auch als Ziffern-Text aus einem Formular). Fehlt der Wert, ist das ein Fehler —
// unbefristet gibt es nicht mehr.
function validateExpiryDays(raw) {
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
    return { error: `Gültigkeit fehlt — ein Enrollment-Token läuft immer ab (${MIN_DAYS} bis ${MAX_DAYS} Tage).` };
  }
  let n = NaN;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^\s*\d{1,3}\s*$/.test(raw)) n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_DAYS || n > MAX_DAYS) return { error: RANGE_ERROR };
  return { value: n };
}

function expiresAtFor(days, now = Date.now()) {
  return new Date(now + days * DAY_MS);
}

// Dieselbe Obergrenze wie der Trigger in Migration 068: Ablauf nach der Ausstellung und höchstens
// 90 Tage danach.
function withinCap(createdAt, expiresAt) {
  if (!createdAt || !expiresAt) return false;
  const c = new Date(createdAt).getTime();
  const e = new Date(expiresAt).getTime();
  return Number.isFinite(c) && Number.isFinite(e) && e > c && e - c <= MAX_DAYS * DAY_MS;
}

const BERLIN_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });

// Restzeit als Wort (Status nie nur als Farbe): „läuft ab in 12 Tagen“, „läuft morgen ab“,
// „läuft heute ab“, „abgelaufen“. Kalendertage nach Europe/Berlin über assets.daysUntil — dieselbe
// Rechnung wie Fristen-Zentrale und Ablauf-Ansicht (sonst nachts 0–2 Uhr ein Tag Unterschied).
// Abgelaufen ist sekundengenau: ein Token, der heute Mittag ablief, heißt am Nachmittag nicht
// „läuft heute ab“.
function expiryInfo(expiresAt, now = Date.now()) {
  if (!expiresAt) return { daysLeft: null, word: "ohne Ablauf", expired: false };
  const at = new Date(expiresAt);
  const base = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(at.getTime())) return { daysLeft: null, word: "ohne Ablauf", expired: false };
  const daysLeft = assets.daysUntil(BERLIN_DATE.format(at), base);
  if (at.getTime() <= base.getTime()) return { daysLeft: Math.min(daysLeft, 0), word: "abgelaufen", expired: true };
  return { daysLeft, word: assets.expiryWord(daysLeft), expired: false };
}

module.exports = { MIN_DAYS, MAX_DAYS, DEFAULT_DAYS, DAY_MS, RANGE_ERROR, validateExpiryDays, expiresAtFor, withinCap, expiryInfo };
