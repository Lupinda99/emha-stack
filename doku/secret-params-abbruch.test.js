// Nachzug Welle 4 (Auftrag B + D4, Review Agent-Paket B Nr. 3): Jeder Weg, der einen Befehl
// endgültig beendet, ohne dass er zugestellt wird (abgebrochen, abgelaufen, widerrufen, Gerät
// entfernt), leert das verschlüsselte Geheimnis (rmm_commands.secret_params) SOFORT.
// Zentrale Stelle: der Trigger rmm_commands_clear_secret (Migration …_rmm_commands_secret_clear.sql)
// leert secret_params bei jedem Wechsel in einen Endzustand (commandState.FINAL_STATUSES) — für jeden
// heutigen und künftigen Weg, ohne Kopie in jeder Anweisung.
// Hier ohne Datenbank: der Trigger nennt genau die Endzustände, und JEDER Abbruchweg schreibt einen
// davon (sonst griffe der Trigger nicht). Die Wirkung in Postgres prüft secret-params-abbruch-db.test.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { FINAL_STATUSES } = require("./rmm/command-state");

const MIG_DIR = path.join(__dirname, "migrations");
const migration = () => {
  const f = fs.readdirSync(MIG_DIR).find((n) => /_rmm_commands_secret_clear\.sql$/.test(n));
  assert.ok(f, "Migration mit dem Trigger fehlt");
  return fs.readFileSync(path.join(MIG_DIR, f), "utf8");
};

test("Trigger: leert secret_params bei INSERT und bei jedem Statuswechsel in genau die Endzustände", () => {
  const sql = migration();
  assert.match(sql, /CREATE TRIGGER rmm_commands_clear_secret\s+BEFORE INSERT OR UPDATE OF status ON rmm_commands/);
  assert.match(sql, /NEW\.secret_params := ''/);
  const m = /NEW\.status IN \(([^)]*)\)/.exec(sql);
  assert.ok(m, "Statusliste im Trigger");
  const listed = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
  assert.deepEqual(listed, [...FINAL_STATUSES].sort());
  // Altbestand: was schon abgebrochen ist, wird beim Einspielen einmal geleert.
  assert.match(sql, /UPDATE rmm_commands SET secret_params = '' WHERE status IN/);
});

// Jeder bekannte Abbruchweg: Datei + Kennzeichen der Anweisung. Er muss einen Endzustand setzen.
const WAYS = [
  ["Patch-Bremse (Updates)", "lib/patch-brake.js", /output = 'Abgebrochen: Patch-Notbremse bzw\. Rückzug'/],
  ["Patch-Bremse (Software)", "lib/patch-brake.js", /output = 'Abgebrochen: Patch-Notbremse'\n/],
  ["Vorfall-Isolation (Automatik-Befehle)", "lib/incidents.js", /UPDATE rmm_commands c SET status = 'cancelled'/],
  ["Enroll-Guard (Agent ersetzt)", "lib/enroll-guard.js", /UPDATE rmm_commands SET status = 'cancelled'/],
  ["Agent sperren/widerrufen", "rmm/agent-revoke-routes.js", /UPDATE rmm_commands SET status = 'cancelled'/],
  ["Sammel-Außerbetriebnahme", "rmm/rmm-routes.js", /UPDATE rmm_commands SET status = 'cancelled'/],
  ["Gerät entfernt (Agent löschen)", "rmm/agents.js", /SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END/],
  ["Deinstallation/Neuregistrierung", "rmm/agent-api.js", /SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END/],
  ["Job-Schritt zurückgezogen", "rmm/job-engine.js", /UPDATE rmm_commands SET status = 'cancelled', finished_at = now\(\) WHERE id = \$1/],
  ["Job-Lauf abgebrochen", "rmm/job-engine.js", /UPDATE rmm_commands SET status = 'cancelled', finished_at = now\(\)\s*\n/],
  ["Ablauf (Abruf und Minutenlauf)", "rmm/rmm-monitor.js", /UPDATE rmm_commands SET status = 'expired'/],
  ["Signatur abgelaufen", "lib/signing.js", /UPDATE rmm_commands SET status = 'expired'/],
  ["Bedenkzeit abgebrochen", "lib/rmm-hold.js", /UPDATE rmm_commands SET status = 'cancelled'/],
  ["Agent außer Betrieb (Lebenszyklus)", "rmm/agent-lifecycle.js", /UPDATE rmm_commands SET status = 'cancelled'/],
];
for (const [label, file, mark] of WAYS) {
  test(`Abbruchweg „${label}" setzt einen Endzustand (Trigger leert das Geheimnis)`, () => {
    const src = fs.readFileSync(path.join(__dirname, file), "utf8");
    assert.match(src, mark, `${file}: Anweisung nicht gefunden — Test nachziehen`);
  });
}
