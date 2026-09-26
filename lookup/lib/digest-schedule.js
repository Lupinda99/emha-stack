"use strict";

// Wochen-Digest der Watchlist zuverlässig (Tiefe-Runde 2026-09-26, Audit A6). Vorher war es ein
// nacktes setInterval(7 Tage) ohne gespeicherten Zeitpunkt: jeder Deploy setzte die Uhr zurück,
// der Lauf kam bei üblicher Deploy-Frequenz praktisch nie. Jetzt steht der letzte Lauf in einer
// kleinen Zustandsdatei auf dem Volume; eine stündliche Prüfung (und eine kurz nach dem Start)
// holt einen fälligen Lauf nach — auch wenn der Container zwischendurch neu gestartet wurde.

const fs = require("node:fs");

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

// Rein: ist ein Lauf fällig? Ohne gespeicherten Zeitpunkt (erster Start) zählt die Anlage der
// Zustandsdatei als Beginn — sonst liefe gleich nach dem ersten Deploy ein teurer Voll-Lauf.
function isDue(lastRunAt, now, intervalMs = WEEK_MS) {
  if (!Number.isFinite(lastRunAt)) return false;
  return now - lastRunAt >= intervalMs;
}

// `firstRunDelayMs` (Re-Audit R3 L-R1): beim allerersten Start den ersten Lauf nach dieser Zeit
// statt erst nach einer vollen Woche (server.js: 10 min). Ohne Angabe wie bisher eine Woche.
function createDigestSchedule({ file, run, intervalMs = WEEK_MS, now = () => Date.now(), log = console, firstRunDelayMs = null } = {}) {
  let running = null;

  function state() {
    const s = readState(file);
    if (!Number.isFinite(s.lastDigestAt)) {
      // Erster Start: Beginn merken, nicht sofort laufen — mit firstRunDelayMs so zurückdatiert,
      // dass der erste Lauf nach dieser Verzögerung fällig ist.
      s.lastDigestAt = Number.isFinite(firstRunDelayMs) ? now() - intervalMs + Math.max(0, firstRunDelayMs) : now();
      try {
        writeState(file, s);
      } catch (err) {
        log.error("digest state write failed", err);
      }
    }
    return s;
  }

  async function checkAndRun() {
    if (running) return running;
    const s = state();
    if (!isDue(s.lastDigestAt, now(), intervalMs)) return false;
    running = (async () => {
      try {
        await run();
        s.lastDigestAt = now();
        s.lastError = null;
      } catch (err) {
        // Auch ein Fehlschlag zählt als Lauf — sonst versuchte es jede Stunde erneut den ganzen
        // teuren Durchgang; der Fehler steht in der Zustandsdatei und im Log.
        s.lastDigestAt = now();
        s.lastError = String((err && err.message) || err);
        log.error("weekly digest failed", err);
      }
      try {
        writeState(file, s);
      } catch (err) {
        log.error("digest state write failed", err);
      }
      return true;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return { checkAndRun, state: () => readState(file) };
}

module.exports = { createDigestSchedule, isDue, WEEK_MS };
