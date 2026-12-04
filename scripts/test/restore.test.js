// Neuaufbau aus dem Backup (scripts/restore.sh) ohne Docker: der Probelauf muss genau den Umfang aus
// scripts/backup-scope.sh zurückspielen wollen, ein fehlendes Archiv beim Namen nennen und abbrechen.
// Dazu die Doku: backup.md und notfall.md dürfen keine abgetippte Volume-Liste mehr führen — die war
// bis 2026-12-04 um acht Volumes veraltet (tickets, customers, settings … wären nicht zurückgekommen).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..", "..");
const scope = fs.readFileSync(path.join(root, "scripts", "backup-scope.sh"), "utf8");
const listOf = (name) => {
  const m = new RegExp(`^${name}="([^"]*)"`, "m").exec(scope);
  assert.ok(m, `${name} in backup-scope.sh`);
  return m[1].split(/\s+/).filter(Boolean);
};
// Im CI-Container (node:alpine) gibt es kein bash; dort prüft ci.sh die Syntax auf dem Host (bash -n).
const skipBash = spawnSync("bash", ["-c", "exit 0"]).status === 0 ? false : "bash fehlt";
const dbs = listOf("BACKUP_DATABASES");
const vols = listOf("BACKUP_VOLUMES");

function fakeBackup(skip = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-test-"));
  const files = ["globals.sql.gz", ...dbs.map((d) => `${d}.sql.gz`), ...vols.map((v) => `${v}.tar.gz`)];
  for (const f of files) if (!skip.includes(f)) fs.writeFileSync(path.join(dir, f), "x");
  fs.writeFileSync(path.join(dir, ".complete"), "");
  return dir;
}
// Pfad relativ übergeben: unter Windows (Git Bash) kommt ein absoluter Pfad mit Laufwerksbuchstaben an.
const run = (dir) =>
  spawnSync("bash", ["scripts/restore.sh", path.relative(root, dir).split(path.sep).join("/"), "--dry-run"], {
    cwd: root,
    encoding: "utf8",
  });

test("Probelauf nennt jede Datenbank und jedes Volume aus dem Backup-Umfang", { skip: skipBash }, () => {
  const dir = fakeBackup();
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const d of dbs) assert.match(r.stdout, new RegExp(`würde:\\s+${d} anlegen`), `Datenbank ${d}`);
    for (const v of vols) assert.match(r.stdout, new RegExp(`würde:\\s+stack_${v} aus ${v}\\.tar\\.gz`), `Volume ${v}`);
    assert.match(r.stdout, /globals\.sql\.gz einspielen/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fehlendes Archiv: Abbruch mit Namen, bevor irgendetwas geschieht", { skip: skipBash }, () => {
  const dir = fakeBackup(["tickets_data.tar.gz"]);
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /im Backup fehlen:.*tickets_data\.tar\.gz/);
    assert.doesNotMatch(r.stdout, /Postgres starten/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kein Schalter zum Überschreiben eines laufenden Systems", () => {
  const src = fs.readFileSync(path.join(root, "scripts", "restore.sh"), "utf8");
  assert.doesNotMatch(src, /--force|--ueberschreiben|--ja\b/);
  assert.match(src, /hier läuft bereits ein Stack/);
});

test("Doku führt keine abgetippte Volume-Liste, sondern verweist auf restore.sh", () => {
  for (const f of ["backup.md", "notfall.md"]) {
    const md = fs.readFileSync(path.join(root, "docs", "betrieb", f), "utf8");
    assert.match(md, /scripts\/restore\.sh/, `${f} nennt restore.sh`);
    assert.doesNotMatch(md, /for vol in [a-z]/, `${f}: Volume-Schleife mit festen Namen`);
  }
});
