"use strict";

// Verlauf der Domain-Prüfungen (Tiefe-Runde 2026-09-26, Audit A6). Vorher wurde history.json
// (bis 500 Einträge mit vollem Ergebnis, mehrere MB) bei JEDER Prüfung synchron komplett gelesen
// und geschrieben: das blockierte die Ereignisschleife, und zwei parallele Prüfungen verloren
// Einträge (beide lasen denselben Stand, der zweite Schreiber überschrieb den ersten).
//
// Jetzt: eine Liste im Speicher, einmal beim ersten Zugriff geladen. Anhängen ist ein reiner
// Speicherschritt, geschrieben wird gebündelt und asynchron (Temp-Datei + rename) — höchstens eine
// Schreibrunde gleichzeitig, weitere Änderungen währenddessen landen in der nächsten. `flush()`
// schreibt sofort (beim Herunterfahren). Ein Umbau auf SQLite ist als eigenes Paket offen.

const fs = require("node:fs");

function createHistoryStore({ file, maxEntries = 500, debounceMs = 2000, log = console } = {}) {
  let list = null;
  let dirty = false;
  let timer = null;
  let writing = null;

  function load() {
    if (list) return list;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      list = [];
    }
    return list;
  }

  async function writeNow() {
    if (writing) {
      // Eine Runde läuft schon — danach noch einmal, damit nichts liegen bleibt.
      await writing;
      if (!dirty) return;
    }
    dirty = false;
    const snapshot = JSON.stringify(load());
    const tmp = `${file}.tmp`;
    writing = fs.promises
      .writeFile(tmp, snapshot)
      .then(() => fs.promises.rename(tmp, file))
      .catch((err) => {
        dirty = true; // beim nächsten Anlass erneut versuchen
        log.error("history write failed", err);
      })
      .finally(() => {
        writing = null;
      });
    await writing;
  }

  function schedule() {
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      writeNow();
    }, debounceMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  return {
    all() {
      return load();
    },
    append(entry) {
      const l = load();
      l.unshift(entry);
      if (l.length > maxEntries) l.length = maxEntries;
      schedule();
    },
    find(id) {
      return load().find((e) => e.id === id) || null;
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (dirty || writing) await writeNow();
    },
  };
}

module.exports = { createHistoryStore };
