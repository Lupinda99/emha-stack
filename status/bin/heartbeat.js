#!/usr/bin/env node
// Heartbeat-Signal von der Kommandozeile, ohne Token (Paket rp-stack, 2026-10-05).
//
//   docker compose exec -T status node bin/heartbeat.js --monitor "Tägliches Backup"
//   docker compose exec -T status node bin/heartbeat.js --monitor "Tägliches Backup" --fail --message "Dump gescheitert"
//
// Läuft im status-Container und schreibt direkt in dessen SQLite-Datenbank — über denselben
// Codepfad wie der öffentliche Empfänger `/h/<token>` (lib/heartbeat.js recordBeat). Der Token
// steht deshalb nirgends im Skript: scripts/backup.sh (läuft als root auf dem Host, hat docker)
// ruft diese Datei nur per `docker compose exec` auf. Siehe docs/betrieb/backup.md.
//
// Exit-Codes: 0 gemeldet (auch bei --fail: die Meldung selbst ist gelungen), 1 Monitor nicht
// gefunden oder Datenbankfehler, 2 falsche Aufrufargumente.
"use strict";

const USAGE = [
  "Aufruf: node bin/heartbeat.js --monitor <Name> [--fail] [--message <Text>]",
  "  --monitor <Name>   Heartbeat-Monitor, z. B. \"Tägliches Backup\" (Pflicht)",
  "  --fail             Lauf als gescheitert melden (Monitor sofort gestört)",
  "  --message <Text>   Meldung zum Signal (höchstens 200 Zeichen)",
].join("\n");

function parseArgs(argv) {
  const out = { monitor: null, fail: false, message: null };
  const list = Array.from(argv);
  for (let i = 0; i < list.length; i++) {
    let arg = list[i];
    let inline = null;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 0) {
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    const value = (flag) => {
      if (inline !== null) return inline;
      if (i + 1 >= list.length) throw new Error(`${flag} braucht einen Wert`);
      return list[++i];
    };
    try {
      if (arg === "--help" || arg === "-h") return { help: true };
      else if (arg === "--fail") out.fail = true;
      else if (arg === "--monitor") out.monitor = value("--monitor");
      else if (arg === "--message") out.message = value("--message");
      else return { error: `Unbekannte Option ${arg}` };
    } catch (err) {
      return { error: err.message };
    }
  }
  if (!out.monitor) return { error: "--monitor <Name> fehlt" };
  return out;
}

// db und log sind für die Tests einsetzbar; im Container bleibt es bei getDb() und console.
function run(argv, { db = null, log = console.log, now = Date.now() } = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log(USAGE);
    return 0;
  }
  if (args.error) {
    log(`${args.error}\n${USAGE}`);
    return 2;
  }
  let conn = db;
  try {
    // getDb() migriert und legt „Tägliches Backup“ an, falls der Server noch nie gelaufen ist.
    if (!conn) conn = require("../lib/db").getDb();
    const { recordBeat } = require("../lib/heartbeat");
    const beat = recordBeat(conn, { name: args.monitor, message: args.message, fail: args.fail, now });
    if (!beat.ok) {
      log(`Heartbeat-Monitor „${args.monitor}“ nicht gefunden`);
      return 1;
    }
    log(beat.failed ? `Fehlschlag gemeldet für „${beat.name}“` : `OK — Signal für „${beat.name}“ gespeichert`);
    return 0;
  } catch (err) {
    log(`Heartbeat nicht gespeichert: ${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}

module.exports = { parseArgs, run, USAGE };
