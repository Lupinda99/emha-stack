// Backup-Heartbeat (Paket rp-stack, 2026-10-05): scripts/backup.sh meldet Erfolg und Fehlschlag an den
// gesperrten status-Monitor „Tägliches Backup“, ohne Token im Skript — per `docker compose exec -T
// status node bin/heartbeat.js …` (scripts/backup-heartbeat.sh). Best effort: ein nicht erreichbares
// status darf das Backup nie scheitern lassen. docker wird durch eine Attrappe ersetzt; ohne bash
// (CI im node:alpine-Container) laufen nur die statischen Prüfungen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..", "..");
const fwd = (p) => p.split(path.sep).join("/");
const BASH = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const skipBash = BASH ? false : "bash fehlt";
const backup = fs.readFileSync(path.join(root, "scripts", "backup.sh"), "utf8");
const helperFile = path.join(root, "scripts", "backup-heartbeat.sh");
const helper = fs.readFileSync(helperFile, "utf8");

test("backup.sh bindet den Heartbeat ein: Falle vor der Arbeit, Erfolgssignal nach der Fertig-Marke", () => {
  assert.match(backup, /^source "\$STACK_DIR\/scripts\/backup-heartbeat\.sh"$/m);
  assert.match(backup, /^trap backup_exit_trap EXIT$/m);
  const iTrap = backup.indexOf("trap backup_exit_trap EXIT");
  assert.ok(iTrap < backup.indexOf("mkdir -p \"$DEST\""), "Falle vor dem ersten Arbeitsschritt");
  assert.ok(iTrap < backup.indexOf("for db in $BACKUP_DATABASES"), "Falle vor dem ersten Dump");
  const iComplete = backup.indexOf('touch "$DEST/.complete"');
  const iFinished = backup.indexOf("BACKUP_FINISHED=1");
  const iOk = backup.indexOf("status_heartbeat ok");
  assert.ok(iComplete > 0 && iFinished > iComplete && iOk > iFinished, "erst .complete, dann FINISHED, dann Erfolgssignal");
});

test("kein Token und kein Hostname im Skript; Aufruf über docker compose exec im status-Container", () => {
  for (const text of [backup, helper]) {
    assert.doesNotMatch(text, /heartbeatToken|\/h\/[0-9a-f]{8,}|https?:\/\//i);
  }
  assert.match(helper, /docker compose exec -T status "\$\{args\[@\]\}"/);
  assert.match(helper, /node bin\/heartbeat\.js --monitor "\$BACKUP_HEARTBEAT_MONITOR"/);
  assert.match(helper, /BACKUP_HEARTBEAT_MONITOR="\$\{BACKUP_HEARTBEAT_MONITOR:-Tägliches Backup\}"/);
  assert.match(helper, /timeout "\$BACKUP_HEARTBEAT_TIMEOUT"/, "hängendes docker darf das Backup nicht blockieren");
});

test("der Monitor-Name im Skript ist der, den status anlegt (status/lib/seed.js)", () => {
  const seed = fs.readFileSync(path.join(root, "status", "lib", "seed.js"), "utf8");
  assert.ok(seed.includes("'Tägliches Backup'"), "seed.js legt „Tägliches Backup“ an");
});

test("status/Dockerfile kopiert bin/ ins Image", () => {
  // COPY . . + .dockerignore (Architektur-Review S3): bin/ darf nicht ausgeschlossen sein.
  assert.ok(require("./lib/docker-context").inImage("status", "bin/heartbeat.js"), "status/bin/heartbeat.js fehlt im Image");
});

test("Syntax: bash -n für backup.sh und backup-heartbeat.sh", { skip: skipBash }, () => {
  for (const f of ["backup.sh", "backup-heartbeat.sh"]) {
    const r = spawnSync("bash", ["-n", fwd(path.join(root, "scripts", f))], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
});

// Attrappe: protokolliert jedes Argument in eine eigene Zeile und endet mit FAKE_DOCKER_RC.
function fakeDocker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-hb-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const log = path.join(dir, "docker.log");
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/bash\n{ echo "---"; printf '%s\\n' "$@"; } >> "${fwd(log)}"\necho "fake docker: $FAKE_DOCKER_SAY"\nexit "\${FAKE_DOCKER_RC:-0}"\n`,
    { mode: 0o755 }
  );
  return { dir, bin, log, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function runBash(script, { fake, rc = 0, say = "OK", withDocker = true } = {}) {
  const pathParts = withDocker ? [fwd(fake.bin)] : [];
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      STACK_DIR: fwd(fake.dir),
      FAKE_DOCKER_RC: String(rc),
      FAKE_DOCKER_SAY: say,
      PATH: [...pathParts, process.env.PATH].join(path.delimiter),
    },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
const calls = (fake) => (fs.existsSync(fake.log) ? fs.readFileSync(fake.log, "utf8").split("---\n").filter(Boolean).map((c) => c.trimEnd().split("\n")) : []);
const SRC = `source "${fwd(helperFile)}"`;

test("status_heartbeat ok: docker compose exec -T status node bin/heartbeat.js --monitor … --message …", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`${SRC}; status_heartbeat ok "backup.sh ok: 20261005-031500 (61M)"; echo rc=$?`, { fake });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /rc=0/);
    assert.match(r.out, /status-heartbeat \(ok\)/);
    assert.deepEqual(calls(fake), [
      ["compose", "exec", "-T", "status", "node", "bin/heartbeat.js", "--monitor", "Tägliches Backup", "--message", "backup.sh ok: 20261005-031500 (61M)"],
    ]);
  } finally {
    fake.cleanup();
  }
});

test("status_heartbeat fail hängt --fail an", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`${SRC}; status_heartbeat fail "kaputt"`, { fake });
    assert.equal(r.status, 0, r.out);
    const [call] = calls(fake);
    assert.ok(call.includes("--fail"));
    assert.deepEqual(call.slice(0, 7), ["compose", "exec", "-T", "status", "node", "bin/heartbeat.js", "--monitor"]);
  } finally {
    fake.cleanup();
  }
});

test("best effort: docker scheitert → WARNUNG im Protokoll, Rückgabe 0, auch unter set -e", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`set -euo pipefail; ${SRC}; status_heartbeat ok "x"; echo weiter`, { fake, rc: 1, say: "status ist nicht erreichbar" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /WARNUNG: Heartbeat \(ok\) nicht an status gemeldet: .*nicht erreichbar/);
    assert.match(r.out, /weiter/);
  } finally {
    fake.cleanup();
  }
});

test("best effort: docker fehlt ganz → WARNUNG, Rückgabe 0", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    // PATH ohne die Attrappe; ein echtes docker auf dem Entwicklungsrechner würde hier ins Leere
    // laufen (kein docker-compose.yml in STACK_DIR) und ebenfalls mit WARNUNG enden.
    const r = runBash(`set -euo pipefail; ${SRC}; status_heartbeat ok "x"; echo weiter`, { fake, withDocker: false });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /WARNUNG: Heartbeat \(ok\) nicht an status gemeldet/);
    assert.match(r.out, /weiter/);
  } finally {
    fake.cleanup();
  }
});

test("EXIT-Falle: Abbruch unter set -e meldet Fehlschlag mit Exit-Code und behält den Exit-Code", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`set -euo pipefail; ${SRC}; trap backup_exit_trap EXIT; echo arbeit; (exit 7); echo nie`, { fake });
    assert.equal(r.status, 7, r.out);
    assert.doesNotMatch(r.out, /nie/);
    const all = calls(fake);
    assert.equal(all.length, 1);
    assert.ok(all[0].includes("--fail"));
    assert.ok(all[0].some((a) => /backup\.sh abgebrochen \(Exit 7\)/.test(a)), JSON.stringify(all[0]));
  } finally {
    fake.cleanup();
  }
});

test("EXIT-Falle: Fehler in einer Pipe (pipefail) zählt als Abbruch", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`set -euo pipefail; ${SRC}; trap backup_exit_trap EXIT; false | cat; echo nie`, { fake });
    assert.equal(r.status, 1, r.out);
    assert.equal(calls(fake).length, 1);
  } finally {
    fake.cleanup();
  }
});

test("EXIT-Falle: nach BACKUP_FINISHED=1 kein Fehlschlag-Signal; Exit 0 bleibt 0", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`set -euo pipefail; ${SRC}; trap backup_exit_trap EXIT; BACKUP_FINISHED=1; status_heartbeat ok "fertig"`, { fake });
    assert.equal(r.status, 0, r.out);
    const all = calls(fake);
    assert.equal(all.length, 1, "genau ein Aufruf: das Erfolgssignal");
    assert.ok(!all[0].includes("--fail"));
  } finally {
    fake.cleanup();
  }
});

test("EXIT-Falle: scheitert auch die Fehlmeldung, bleibt der ursprüngliche Exit-Code", { skip: skipBash }, () => {
  const fake = fakeDocker();
  try {
    const r = runBash(`set -euo pipefail; ${SRC}; trap backup_exit_trap EXIT; (exit 3)`, { fake, rc: 1, say: "status aus" });
    assert.equal(r.status, 3, r.out);
    assert.match(r.out, /WARNUNG/);
  } finally {
    fake.cleanup();
  }
});

test("status/Dockerfile kopiert bin/ ins Image (sonst fehlt die Heartbeat-CLI)", () => {
  // COPY . . + .dockerignore (Architektur-Review S3): bin/ darf nicht ausgeschlossen sein.
  assert.ok(require("./lib/docker-context").inImage("status", "bin/heartbeat.js"), "status/bin/heartbeat.js fehlt im Image");
});
