// CI-Netz für die DB-Tests (Paket rp-stack, 2026-10-05): scripts/ci.sh nahm `stack_db`, sobald dieses Netz
// existiert. Nach einem Rückweg (docs/betrieb/netze.md) ohne Netz-Entfernen bleibt `stack_db` leer
// bestehen, Postgres hängt wieder an `stack_internal` — die DB-Tests liefen ins Leere (PGHOST=postgresql
// nicht erreichbar). Jetzt fragt scripts/ci-db-netz.sh den Postgres-Container selbst (`docker inspect`)
// und nimmt das Netz, an dem er wirklich hängt; ohne Auskunft bleibt es bei der bisherigen Wahl.
// docker wird durch eine Attrappe ersetzt; ohne bash (CI im node:alpine-Container) laufen nur die
// statischen Prüfungen.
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
const ci = fs.readFileSync(path.join(root, "scripts", "ci.sh"), "utf8");
const helperFile = path.join(root, "scripts", "ci-db-netz.sh");

test("ci.sh bindet den Helfer ein und fragt nach dem Netz des Postgres-Containers, die bisherige Wahl bleibt Vorgabe", () => {
  assert.match(ci, /^source scripts\/ci-db-netz\.sh$/m);
  assert.match(ci, /^DB_NETZ=stack_db$/m);
  assert.match(ci, /docker network inspect "\$DB_NETZ" >\/dev\/null 2>&1 \|\| DB_NETZ=stack_internal$/m);
  assert.match(ci, /^DB_NETZ="\$\(db_netz_des_postgres "\$DB_NETZ"\)"$/m);
  const iVorgabe = ci.indexOf("|| DB_NETZ=stack_internal");
  const iHelfer = ci.indexOf('DB_NETZ="$(db_netz_des_postgres');
  const iRun = ci.indexOf('docker run --rm --network "$DB_NETZ"');
  assert.ok(iVorgabe > 0 && iHelfer > iVorgabe && iRun > iHelfer, "erst Vorgabe, dann Abgleich mit Postgres, dann docker run");
  assert.match(ci, /for skript in install\.sh update\.sh scripts\/install\/lib\.sh scripts\/promote\.sh scripts\/ci-db-netz\.sh;/, "bash -n auch für den Helfer");
});

// Attrappe: `compose ps -q postgresql`, `inspect` (Id und Netze des Containers) und `network inspect` (Internal).
//   FAKE_PG_CID          Container-Id von `compose ps -q postgresql` (leer: kein Treffer)
//   FAKE_PG_NAME_CID     Id, die `inspect … stack-postgresql-1` liefert (Rückfall; leer: unbekannt)
//   FAKE_PG_NETZE        Netze des Containers, durch Leerzeichen getrennt
//   FAKE_NETZE_INTERN    Netze, die internal: true sind
//   FAKE_DOCKER_KAPUTT=1 jeder Aufruf scheitert (Daemon aus)
function fakeDocker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-db-netz-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/bash
[ "\${FAKE_DOCKER_KAPUTT:-0}" = "1" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
case "$*" in
  "compose ps -q postgresql")
    [ -n "\${FAKE_PG_CID:-}" ] && echo "$FAKE_PG_CID"; exit 0 ;;
  "inspect -f "*"{{.Id}}"*" stack-postgresql-1")
    [ -n "\${FAKE_PG_NAME_CID:-}" ] || exit 1
    echo "$FAKE_PG_NAME_CID"; exit 0 ;;
  "inspect -f "*NetworkSettings.Networks*)
    cid="\${@: -1}"
    if [ "$cid" = "\${FAKE_PG_CID:-}" ] || [ "$cid" = "\${FAKE_PG_NAME_CID:-}" ]; then
      for n in $FAKE_PG_NETZE; do echo "$n"; done; exit 0
    fi
    exit 1 ;;
  "network inspect -f {{.Internal}} "*)
    n="\${@: -1}"
    case " \${FAKE_NETZE_INTERN:-} " in *" $n "*) echo true ;; *) echo false ;; esac
    exit 0 ;;
esac
exit 1
`,
    { mode: 0o755 }
  );
  return { dir, bin, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function wahl(vorgabe, env, { strict = true } = {}) {
  const fake = fakeDocker();
  try {
    const opts = strict ? "set -euo pipefail; " : "";
    const r = spawnSync("bash", ["-c", `${opts}source "${fwd(helperFile)}"; db_netz_des_postgres "${vorgabe}"; echo "rc=$?"`], {
      encoding: "utf8",
      env: { ...process.env, PATH: [fwd(fake.bin), process.env.PATH].join(path.delimiter), ...env },
    });
    const lines = r.stdout.trim().split("\n");
    return { netz: lines[lines.length - 2], rc: lines[lines.length - 1], status: r.status, err: r.stderr };
  } finally {
    fake.cleanup();
  }
}

test("Rückweg ohne Netz-Entfernen: stack_db existiert leer, Postgres hängt an stack_internal → stack_internal", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "stack_internal stack_web", FAKE_NETZE_INTERN: "stack_internal" });
  assert.equal(r.netz, "stack_internal", r.err);
  assert.equal(r.rc, "rc=0");
});

test("nach der Umstellung: Postgres hängt an stack_db und stack_auth-db → stack_db", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "stack_auth-db stack_db", FAKE_NETZE_INTERN: "stack_auth-db stack_db" });
  assert.equal(r.netz, "stack_db");
});

test("vor der Umstellung (nur das alte Netz existiert, Vorgabe stack_internal) → stack_internal", { skip: skipBash }, () => {
  const r = wahl("stack_internal", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "stack_internal", FAKE_NETZE_INTERN: "stack_internal" });
  assert.equal(r.netz, "stack_internal");
});

test("Postgres nur an stack_auth-db und stack_edge-fremdem Netz: ein internes Netz des Containers gewinnt", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "stack_edge stack_auth-db", FAKE_NETZE_INTERN: "stack_auth-db" });
  assert.equal(r.netz, "stack_auth-db", "nicht stack_edge: der Testcontainer soll nur Postgres erreichen");
});

test("anderer Projektname (kunde_db): erstes internes Netz des Containers", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "kunde_edge kunde_db", FAKE_NETZE_INTERN: "kunde_db" });
  assert.equal(r.netz, "kunde_db");
});

test("kein internes Netz am Container: das erste Netz, an dem er hängt", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "irgendeins zweites", FAKE_NETZE_INTERN: "" });
  assert.equal(r.netz, "irgendeins");
});

test("compose findet den Container nicht, der Name stack-postgresql-1 schon → Netz von dort", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "", FAKE_PG_NAME_CID: "def456", FAKE_PG_NETZE: "stack_internal", FAKE_NETZE_INTERN: "stack_internal" });
  assert.equal(r.netz, "stack_internal");
});

test("kein Postgres-Container auffindbar → die bisherige Wahl (Vorgabe) bleibt", { skip: skipBash }, () => {
  const r = wahl("stack_db", { FAKE_PG_CID: "", FAKE_PG_NAME_CID: "" });
  assert.equal(r.netz, "stack_db");
  assert.equal(r.rc, "rc=0");
});

test("Container ohne Netze oder Daemon aus → Vorgabe, auch unter set -euo pipefail ohne Abbruch", { skip: skipBash }, () => {
  assert.equal(wahl("stack_internal", { FAKE_PG_CID: "abc123", FAKE_PG_NETZE: "" }).netz, "stack_internal");
  const kaputt = wahl("stack_db", { FAKE_DOCKER_KAPUTT: "1" });
  assert.equal(kaputt.netz, "stack_db");
  assert.equal(kaputt.rc, "rc=0");
  assert.equal(kaputt.status, 0);
});

test("Syntax: bash -n für den Helfer", { skip: skipBash }, () => {
  const r = spawnSync("bash", ["-n", fwd(helperFile)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
