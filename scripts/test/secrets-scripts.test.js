// Paket secret-hygiene (2026-10-01): Rotations- und Ergänzungsskripte unter scripts/secrets gegen eine
// Wegwerf-.env im Temp-Verzeichnis — nie gegen eine echte. Laufen nur, wenn bash da ist (in der CI
// im node:alpine-Container nicht: dort Skip); docker wird für die Neustarts durch eine Attrappe ersetzt.
//   rotation-log.sh               Zeile „<datum> <name>" je Rotation, --init als Grundstand
//   add-customers-secrets.sh      idempotent, protokolliert nur neu Ergänztes
//   add-service-keys.sh           idempotent, protokolliert neue und beförderte Schlüssel
//   rotate-secret.sh              tauscht genau den Wert, erzeugt die Dienste laut Manifest neu
//   rotate-meshcentral-admin.sh   neues Kennwort für emha, Prüfung per meshctrl, .env nur ersetzen
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..", "..");
const fwd = (p) => p.split(path.sep).join("/");
const SECRETS = fwd(path.join(root, "scripts", "secrets"));
const has = (cmd) => spawnSync("bash", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).status === 0;
const BASH = spawnSync("bash", ["-c", "exit 0"]).status === 0;
const OPENSSL = BASH && has("openssl");
const skipBash = BASH ? false : "bash fehlt";
const skipOpenssl = OPENSSL ? false : "bash oder openssl fehlt";
const manifest = JSON.parse(fs.readFileSync(path.join(root, "scripts", "secrets", "manifest.json"), "utf8"));

function tmpEnv(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-hygiene-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, content, { mode: 0o600 });
  return { dir, file, log: path.join(dir, "secrets-rotation", "rotation.log"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function run(script, args, { env = {}, pathPrefix = "" } = {}) {
  const r = spawnSync("bash", [`${SECRETS}/${script}`, ...args.map((a) => (path.isAbsolute(a) ? fwd(a) : a))], {
    encoding: "utf8",
    env: { ...process.env, ...env, ...(pathPrefix ? { PATH: `${pathPrefix}${path.delimiter}${process.env.PATH}` } : {}) },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
const today = () => new Date().toISOString().slice(0, 10);
const readLog = (t) => (fs.existsSync(t.log) ? fs.readFileSync(t.log, "utf8") : "");
const envValue = (text, name) => {
  const line = text.split("\n").find((l) => l.startsWith(`${name}=`));
  return line === undefined ? undefined : line.slice(name.length + 1).replace(/^"|"$/g, "");
};

// Attrappe für docker: protokolliert jeden Aufruf und spielt MeshCentral (meshctrl/--resetaccount) nach.
// `compose run … -c <skript>` führt das Skript für den Einweg-Container wirklich aus (lib.sh
// mesh_reset_inner_script), mit einer node-Attrappe, die MeshCentral 1.2.5 nachspielt (FAKE_MESH):
//   ok-haengt (Vorgabe, wie in Produktion: „Done.“, danach bleibt der Starter stehen), ok, stumm (hängt
//   ohne Ausgabe), unbekannt, extern (meldet „Done.“, setzt aber kein Kennwort), echo-pass (Fehler mit
//   dem Kennwort in der Ausgabe), client-haengt (schon der docker-Aufruf hängt).
// FAKE_NO_CONFIG=1: Konfiguration im laufenden remote fehlt; FAKE_KEY_BAD=1: Login-Schlüssel scheitert.
function fakeDocker(dir) {
  const bin = path.join(dir, "bin");
  const nodeBin = path.join(dir, "fake-node");
  const meshRoot = path.join(dir, "meshroot");
  fs.mkdirSync(bin);
  fs.mkdirSync(nodeBin);
  fs.mkdirSync(meshRoot);
  const calls = fwd(path.join(dir, "docker-calls.txt"));
  const state = fwd(path.join(dir, "mesh-pass.txt"));
  fs.writeFileSync(path.join(nodeBin, "node"), `#!/bin/bash
case "\${FAKE_MESH:-ok-haengt}" in
  ok) printf '%s' "$P" > "${state}"; echo "Done."; exit 0 ;;
  ok-haengt) printf '%s' "$P" > "${state}"; echo "Done."; exec sleep 300 ;;
  stumm) exec sleep 300 ;;
  unbekannt) echo "Unknown userid, usage: --resetaccount [userid] --domain (domain) --pass [password]."; exit 0 ;;
  extern) echo "This users domain has external authentication methods enabled so the password will not be changed if you set one"; echo "Done."; exit 0 ;;
  echo-pass) echo "Unable to reset password: weak $P"; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "docker"), `#!/bin/bash
echo "$*" >> "${calls}"
if [ "$1" = compose ] && [ "$2" = run ]; then
  [ "\${FAKE_MESH:-}" = client-haengt ] && exec sleep 300
  script=""; prev=""
  for a in "$@"; do [ "$prev" = "-c" ] && script="$a"; prev="$a"; done
  fake_node="$(cd "$(dirname "$0")/../fake-node" && pwd)"
  MESH_DIR="${fwd(meshRoot)}" PATH="$fake_node:$PATH" exec sh -c "$script"
fi
all="$*"
case "$all" in
  *"test -f"*) [ "\${FAKE_NO_CONFIG:-}" = 1 ] && exit 1; exit 0 ;;
  *--loginkey*) if [ -n "\${K:-}" ] && [ "\${FAKE_KEY_BAD:-}" != 1 ]; then echo "ok serverinfo"; else echo "Invalid login"; fi; exit 0 ;;
  *--loginpass*) if [ -f "${state}" ] && [ "\${P:-}" = "$(cat "${state}")" ]; then echo "ok serverinfo"; else echo "Invalid login"; fi; exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
  return { bin: fwd(bin), calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8") : ""), meshPass: () => (fs.existsSync(state) ? fs.readFileSync(state, "utf8") : "") };
}

test("rotate-secret.js (ohne bash, läuft auch in der CI): doppelte Zeilen, Länge, Ablehnung, Dienste", () => {
  const { rotateEnv } = require(path.join(root, "scripts", "secrets", "rotate-secret.js"));
  let n = 0;
  const random = (bytes) => `${"x".repeat(bytes * 2 - 1)}${++n}`;
  const r = rotateEnv("# Kopf\nTICKETS_ALERTS_SECRET=a\nDOMAIN=d\nTICKETS_ALERTS_SECRET=b\n", ["TICKETS_ALERTS_SECRET", "REMOTE_LOGIN_KEY"], { manifest, random });
  const lines = r.text.split("\n");
  assert.equal(lines.filter((l) => l.startsWith("TICKETS_ALERTS_SECRET=")).length, 2, "beide Zeilen ersetzt, keine entfernt");
  assert.ok(lines.filter((l) => l.startsWith("TICKETS_ALERTS_SECRET=")).every((l) => l === `TICKETS_ALERTS_SECRET=${"x".repeat(63)}1`));
  assert.equal(envValue(r.text, "REMOTE_LOGIN_KEY").length, 160, "80 Byte laut Manifest");
  assert.deepEqual(r.added, ["REMOTE_LOGIN_KEY"]);
  assert.deepEqual(r.services, [...new Set([...manifest.geheimnisse.TICKETS_ALERTS_SECRET.dienste, ...manifest.geheimnisse.REMOTE_LOGIN_KEY.dienste])].sort());
  assert.equal(lines[0], "# Kopf");
  for (const name of ["DOKU_ENCRYPTION_KEY", "SERVICE_KEY_DOKU", "DOMAIN", "GIBT_ES_NICHT"]) assert.throws(() => rotateEnv("", [name], { manifest }), /kein Geheimnis|nicht einfach tauschen/, name);
});

test("rotation-log.sh: schreibt <datum> <name>, --date, lehnt Unbekanntes ab, --init als Grundstand", { skip: skipBash }, () => {
  const t = tmpEnv("CONVERT_INTERNAL_SECRET=abc\nDOKU_PG_PASS=x\nDOMAIN=beispiel.test\nANTHROPIC_API_KEY=\n");
  try {
    let r = run("rotation-log.sh", ["--env", t.file, "CONVERT_INTERNAL_SECRET"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(readLog(t), `${today()} CONVERT_INTERNAL_SECRET\n`);
    r = run("rotation-log.sh", ["--env", t.file, "--date", "2026-09-26", "DOKU_PG_PASS"]);
    assert.equal(r.status, 0, r.out);
    assert.match(readLog(t), /^2026-09-26 DOKU_PG_PASS$/m);
    assert.notEqual(run("rotation-log.sh", ["--env", t.file, "GIBT_ES_NICHT_SECRET"]).status, 0, "unbekannter Name");
    assert.notEqual(run("rotation-log.sh", ["--env", t.file, "DOMAIN"]).status, 0, "Konfiguration ist kein Geheimnis");
    assert.notEqual(run("rotation-log.sh", ["--env", t.file, "--date", "26.09.2026", "DOKU_PG_PASS"]).status, 0, "Datum");
    const before = readLog(t);
    r = run("rotation-log.sh", ["--init", "--env", t.file]);
    assert.equal(r.status, 0, r.out);
    // Grundstand nur für gesetzte Geheimnisse ohne Eintrag: hier keins (beide schon da, ANTHROPIC leer).
    assert.equal(readLog(t), before);
    fs.appendFileSync(t.file, "TICKETS_ALERTS_SECRET=geheim\n");
    run("rotation-log.sh", ["--init", "--env", t.file]);
    assert.equal(readLog(t), `${before}${today()} TICKETS_ALERTS_SECRET erfasst\n`);
    run("rotation-log.sh", ["--init", "--env", t.file]);
    assert.equal(readLog(t), `${before}${today()} TICKETS_ALERTS_SECRET erfasst\n`, "zweites --init ändert nichts");
    assert.doesNotMatch(r.out, /geheim|abc/);
  } finally {
    t.cleanup();
  }
});

test("rotation-log.sh: SECRETS_ROTATION_LOG lenkt die Datei um", { skip: skipBash }, () => {
  const t = tmpEnv("DOMAIN=x\n");
  try {
    const other = path.join(t.dir, "anderswo.log");
    assert.equal(run("rotation-log.sh", ["--env", t.file, "PG_PASS"], { env: { SECRETS_ROTATION_LOG: fwd(other) } }).status, 0);
    assert.equal(fs.readFileSync(other, "utf8"), `${today()} PG_PASS\n`);
    assert.equal(readLog(t), "");
  } finally {
    t.cleanup();
  }
});

test("add-customers-secrets.sh: zweiter Lauf ändert nichts, Platzhalter in place, nur Neues protokolliert", { skip: skipOpenssl }, () => {
  const t = tmpEnv("# Kopf\nDOMAIN=beispiel.test\nCUSTOMERS_SECRET_DOKU=schon-gesetzt-1234567\nCUSTOMERS_SECRET_GO=\n");
  try {
    const r1 = run("add-customers-secrets.sh", [t.file]);
    assert.equal(r1.status, 0, r1.out);
    const first = fs.readFileSync(t.file, "utf8");
    assert.equal(envValue(first, "CUSTOMERS_SECRET_DOKU"), "schon-gesetzt-1234567");
    assert.match(envValue(first, "CUSTOMERS_SECRET_GO"), /^[0-9a-f]{64}$/);
    assert.equal(first.split("\n").filter((l) => l.startsWith("CUSTOMERS_SECRET_GO=")).length, 1);
    for (const line of first.split("\n").filter((l) => /^CUSTOMERS_/.test(l))) assert.ok(!r1.out.includes(line.slice(line.indexOf("=") + 1)) || line.endsWith("="), "Wert im Ausgabetext");
    const log1 = readLog(t);
    assert.match(log1, new RegExp(`^${today()} CUSTOMERS_SECRET_GO$`, "m"));
    assert.match(log1, new RegExp(`^${today()} CUSTOMERS_UI_SECRET$`, "m"));
    assert.doesNotMatch(log1, /CUSTOMERS_SECRET_DOKU/);
    const r2 = run("add-customers-secrets.sh", [t.file]);
    assert.equal(r2.status, 0, r2.out);
    assert.match(r2.out, /nichts zu tun/);
    assert.equal(fs.readFileSync(t.file, "utf8"), first, "zweiter Lauf ändert die .env nicht");
    assert.equal(readLog(t), log1, "zweiter Lauf protokolliert nichts");
  } finally {
    t.cleanup();
  }
});

test("add-service-keys.sh: zweiter Lauf ändert nichts; neue und beförderte Schlüssel stehen im Protokoll", { skip: skipBash }, () => {
  const t = tmpEnv("DOMAIN=beispiel.test\n");
  try {
    const r1 = run("add-service-keys.sh", [t.file]);
    assert.equal(r1.status, 0, r1.out);
    const first = fs.readFileSync(t.file, "utf8");
    const log1 = readLog(t);
    assert.match(log1, new RegExp(`^${today()} SERVICE_KEY_DOKU$`, "m"));
    assert.match(log1, new RegExp(`^${today()} SERVICE_KEY_SITES$`, "m"));
    assert.doesNotMatch(log1, /SERVICE_PUBKEYS/, "öffentliche Schlüssel sind kein Geheimnis");
    const r2 = run("add-service-keys.sh", [t.file]);
    assert.equal(r2.status, 0, r2.out);
    assert.match(r2.out, /nichts zu tun/);
    assert.equal(fs.readFileSync(t.file, "utf8"), first);
    assert.equal(readLog(t), log1);
    assert.equal(run("add-service-keys.sh", [t.file, "--rotate", "doku"]).status, 0);
    assert.equal(readLog(t), log1, "--rotate legt nur NEXT an, noch keine Rotation");
    assert.equal(run("add-service-keys.sh", [t.file, "--promote", "doku"]).status, 0);
    assert.equal(readLog(t), `${log1}${today()} SERVICE_KEY_DOKU\n`);
  } finally {
    t.cleanup();
  }
});

test("rotate-secret.sh: tauscht nur den Wert, protokolliert, erzeugt die Dienste laut Manifest in EINEM Aufruf neu", { skip: skipBash }, () => {
  const t = tmpEnv("# Kopf\nCONVERT_INTERNAL_SECRET=alter-wert-1234567890\nDOMAIN=beispiel.test\nREMOTE_LOGIN_KEY=alt\n");
  const docker = fakeDocker(t.dir);
  try {
    const r = run("rotate-secret.sh", ["--env", t.file, "CONVERT_INTERNAL_SECRET"], { pathPrefix: docker.bin });
    assert.equal(r.status, 0, r.out);
    const text = fs.readFileSync(t.file, "utf8");
    const value = envValue(text, "CONVERT_INTERNAL_SECRET");
    assert.match(value, /^[0-9a-f]{64}$/);
    assert.ok(!r.out.includes(value) && !r.out.includes("alter-wert"), "Wert im Ausgabetext");
    assert.equal(text.split("\n")[0], "# Kopf");
    assert.equal(envValue(text, "DOMAIN"), "beispiel.test");
    assert.match(readLog(t), new RegExp(`^${today()} CONVERT_INTERNAL_SECRET$`, "m"));
    const ups = docker.calls().split("\n").filter((l) => /compose .*up -d/.test(l));
    assert.equal(ups.length, 1, docker.calls());
    assert.match(ups[0], new RegExp(`up -d ${manifest.geheimnisse.CONVERT_INTERNAL_SECRET.dienste.join(" ")}$`));
    // Länge laut Manifest (REMOTE_LOGIN_KEY: 80 Byte = 160 Hex).
    assert.equal(run("rotate-secret.sh", ["--env", t.file, "--no-restart", "REMOTE_LOGIN_KEY"], { pathPrefix: docker.bin }).status, 0);
    assert.match(envValue(fs.readFileSync(t.file, "utf8"), "REMOTE_LOGIN_KEY"), /^[0-9a-f]{160}$/);
    assert.equal(docker.calls().split("\n").filter((l) => /up -d/.test(l)).length, 1, "--no-restart startet nichts");
  } finally {
    t.cleanup();
  }
});

test("rotate-secret.sh: verweigert Schlüssel mit Datenbezug und Unbekanntes, --dry-run ändert nichts", { skip: skipBash }, () => {
  const t = tmpEnv("DOKU_ENCRYPTION_KEY=aaaa\nPORTAL_API_SECRET=alt-alt-alt-alt-alt\n");
  const docker = fakeDocker(t.dir);
  try {
    const before = fs.readFileSync(t.file, "utf8");
    for (const name of ["DOKU_ENCRYPTION_KEY", "DOKU_PG_PASS", "SERVICE_KEY_DOKU", "REMOTE_ADMIN_PASS", "GIBT_ES_NICHT", "DOMAIN"]) {
      const r = run("rotate-secret.sh", ["--env", t.file, name], { pathPrefix: docker.bin });
      assert.notEqual(r.status, 0, name);
    }
    const r = run("rotate-secret.sh", ["--env", t.file, "--dry-run", "PORTAL_API_SECRET"], { pathPrefix: docker.bin });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /PORTAL_API_SECRET/);
    assert.equal(fs.readFileSync(t.file, "utf8"), before);
    assert.equal(readLog(t), "");
    assert.equal(docker.calls(), "");
  } finally {
    t.cleanup();
  }
});

test("rotate-meshcentral-admin.sh: neues Kennwort (nie ausgegeben), Login per meshctrl geprüft, .env nur ersetzt", { skip: skipOpenssl }, () => {
  const key = "ab".repeat(80);
  for (const withLine of [true, false]) {
    const t = tmpEnv(`REMOTE_LOGIN_KEY=${key}\n${withLine ? "REMOTE_ADMIN_PASS=altes-kennwort-123\n" : ""}DOMAIN=beispiel.test\n`);
    const docker = fakeDocker(t.dir);
    try {
      const r = run("rotate-meshcentral-admin.sh", ["--env", t.file, "--wait", "1"], { pathPrefix: docker.bin });
      assert.equal(r.status, 0, r.out);
      const pass = docker.meshPass();
      assert.match(pass, /^[A-Za-z0-9]{32}$/);
      assert.ok(!r.out.includes(pass), "Kennwort im Ausgabetext");
      assert.ok(!docker.calls().includes(pass), "Kennwort in der Befehlszeile (Prozessliste)");
      const calls = docker.calls();
      assert.ok(calls.indexOf("compose stop remote") < calls.indexOf("--resetaccount emha"), calls);
      assert.ok(calls.indexOf("--resetaccount emha") < calls.indexOf("compose start remote"), calls);
      assert.match(calls, /--loginkey/);
      assert.match(calls, /--loginpass/);
      // Paket H1 (Zusatzpunkt 7): Vorbereitung vor dem Anhalten, Reset im benannten Einweg-Container
      // ohne TTY, Erfolg an „Done.“ — obwohl MeshCentral danach stehen bleibt (Vorgabe der Attrappe).
      assert.ok(calls.indexOf("test -f /opt/meshcentral/meshcentral-data/config.json") < calls.indexOf("compose stop remote"), calls);
      assert.ok(calls.indexOf("--loginkey") < calls.indexOf("compose stop remote"), "Login-Schlüssel vor dem Anhalten geprüft");
      assert.match(calls, /compose run --rm --no-deps -T --name remote-kennwort-\d+ --entrypoint sh -e P -e MESH_RESET_WAIT remote -c/);
      assert.match(r.out, /MeshCentral bestätigt/);
      const text = fs.readFileSync(t.file, "utf8");
      if (withLine) assert.equal(envValue(text, "REMOTE_ADMIN_PASS"), pass, "vorhandene Zeile ersetzt");
      else assert.equal(envValue(text, "REMOTE_ADMIN_PASS"), undefined, "keine neue Zeile");
      assert.equal(envValue(text, "REMOTE_LOGIN_KEY"), key);
      assert.match(readLog(t), new RegExp(`^${today()} REMOTE_ADMIN_PASS$`, "m"));
    } finally {
      t.cleanup();
    }
  }
});

// --- Zusatzpunkt 7 (Paket H1): der Reset darf nie hängen bleiben ------------------------------------
const meshEnv = () => tmpEnv(`REMOTE_LOGIN_KEY=${"cd".repeat(80)}\nREMOTE_ADMIN_PASS=altes-kennwort-123\n`);
function meshFails(mode, args, extraEnv = {}) {
  const t = meshEnv();
  const docker = fakeDocker(t.dir);
  try {
    const before = fs.readFileSync(t.file, "utf8");
    const started = Date.now();
    const r = run("rotate-meshcentral-admin.sh", ["--env", t.file, "--wait", "1", ...args], { pathPrefix: docker.bin, env: { FAKE_MESH: mode, ...extraEnv } });
    return { r, seconds: (Date.now() - started) / 1000, calls: docker.calls(), envUnchanged: fs.readFileSync(t.file, "utf8") === before, log: readLog(t), pass: docker.meshPass() };
  } finally {
    t.cleanup();
  }
}
const remoteRestarted = (calls) => calls.lastIndexOf("compose start remote") > calls.indexOf("compose run");

test("rotate-meshcentral-admin.sh: MeshCentral hängt ohne Bestätigung → Frist, remote wieder an, .env unverändert", { skip: skipOpenssl }, () => {
  const x = meshFails("stumm", ["--reset-wait", "2"]);
  assert.equal(x.r.status, 1, x.r.out);
  assert.match(x.r.out, /Keine Bestätigung von MeshCentral \(„Done\.“\) innerhalb von 2 s/);
  assert.match(x.r.out, /remote wieder gestartet, \.env unverändert/);
  assert.ok(remoteRestarted(x.calls), x.calls);
  assert.match(x.calls, /rm -f remote-kennwort-\d+/, "Einweg-Container entfernt");
  assert.ok(x.envUnchanged);
  assert.equal(x.log, "");
  assert.ok(x.seconds < 20, `${x.seconds} s`);
});

test("rotate-meshcentral-admin.sh: schon der docker-Aufruf hängt → harte Grenze (--reset-timeout) greift", { skip: skipOpenssl }, () => {
  const x = meshFails("client-haengt", ["--reset-wait", "1", "--reset-timeout", "3"]);
  assert.equal(x.r.status, 1, x.r.out);
  assert.match(x.r.out, /Keine Bestätigung/);
  assert.ok(remoteRestarted(x.calls), x.calls);
  assert.ok(x.envUnchanged);
  assert.ok(x.seconds < 20, `${x.seconds} s`);
});

test("rotate-meshcentral-admin.sh: Konto unbekannt, externe Anmeldung oder Fehler → klare Meldung, Abbruch", { skip: skipOpenssl }, () => {
  for (const [mode, text] of [["unbekannt", /kennt das Konto emha nicht/], ["extern", /externe Anmeldung .* NICHT gesetzt/], ["echo-pass", /Fehler beim Zurücksetzen/]]) {
    const x = meshFails(mode, ["--reset-wait", "5"]);
    assert.equal(x.r.status, 1, `${mode}: ${x.r.out}`);
    assert.match(x.r.out, text, mode);
    assert.ok(remoteRestarted(x.calls), mode);
    assert.ok(x.envUnchanged, mode);
    assert.equal(x.log, "", mode);
    if (mode === "echo-pass") {
      assert.match(x.r.out, /Unable to reset password: weak \[Kennwort\]/, "Ausgabe gezeigt, Kennwort ersetzt");
    }
  }
});

test("rotate-meshcentral-admin.sh: scheitert die Vorbereitung, wird remote gar nicht erst angehalten", { skip: skipOpenssl }, () => {
  for (const [env, text] of [[{ FAKE_NO_CONFIG: "1" }, /Konfiguration fehlt — nichts geändert/], [{ FAKE_KEY_BAD: "1" }, /scheitert schon vor der Rotation — nichts geändert/]]) {
    const x = meshFails("ok", [], env);
    assert.equal(x.r.status, 1, x.r.out);
    assert.match(x.r.out, text);
    assert.ok(!x.calls.includes("compose stop remote"), x.calls);
    assert.ok(!x.calls.includes("compose run"), x.calls);
    assert.ok(x.envUnchanged);
  }
});

test("rotate-meshcentral-admin.sh: Wartezeiten nur als ganze Sekunden", { skip: skipBash }, () => {
  const t = meshEnv();
  try {
    for (const bad of [["--reset-wait", "0"], ["--reset-wait", "abc"], ["--reset-timeout", "-5"], ["--wait", "1.5"]]) {
      const r = run("rotate-meshcentral-admin.sh", ["--env", t.file, ...bad]);
      assert.equal(r.status, 2, `${bad.join(" ")}: ${r.out}`);
      assert.match(r.out, /ganze Sekunden/);
    }
  } finally {
    t.cleanup();
  }
});

test("lib.sh mesh_reset_verdict: Erfolg nur mit „Done.“ und ohne externe Anmeldung oder Fehler", { skip: skipBash }, () => {
  const verdict = (text) => spawnSync("bash", ["-c", `source "${SECRETS}/lib.sh"; mesh_reset_verdict "$OUT"`], { encoding: "utf8", env: { ...process.env, OUT: text } }).stdout.trim();
  assert.equal(verdict("Done."), "ok");
  assert.equal(verdict("ERR: (node:1) DeprecationWarning: something\nDone."), "ok", "Warnungen auf stderr sind kein Fehler");
  assert.equal(verdict("This users domain has external authentication methods enabled so the password will not be changed if you set one\nDone."), "extern");
  assert.equal(verdict("Unknown userid, usage: --resetaccount [userid] --domain (domain) --pass [password]."), "unbekannt");
  assert.equal(verdict("Invalid userid."), "unbekannt");
  assert.equal(verdict("Database error: kaputt"), "fehler");
  assert.equal(verdict("Unable to reset password: x"), "fehler");
  assert.equal(verdict('Invalid argument "foo", use --help.'), "fehler");
  assert.equal(verdict(""), "leer");
  assert.equal(verdict("MeshCentral HTTP redirection server running on port 80."), "leer", "Server-Start ist keine Bestätigung");
  assert.equal(verdict("NotDone."), "leer");
});

test("lib.sh mesh_masked_output: Kennwort ersetzt, höchstens 20 Zeilen", { skip: skipBash }, () => {
  const lines = Array.from({ length: 30 }, (_, i) => `Zeile ${i + 1}`).join("\n");
  const r = spawnSync("bash", ["-c", `source "${SECRETS}/lib.sh"; mesh_masked_output "$OUT" "$SECRET"`], {
    encoding: "utf8", env: { ...process.env, OUT: `${lines}\nPasswort Geheim123 und nochmal Geheim123`, SECRET: "Geheim123" },
  });
  assert.ok(!r.stdout.includes("Geheim123"));
  assert.match(r.stdout, /Passwort \[Kennwort\] und nochmal \[Kennwort\]/);
  assert.equal(r.stdout.trim().split("\n").length, 20);
});

test("lib.sh mesh_reset_inner_script: wartet auf „Done.“ und endet, auch wenn MeshCentral stehen bleibt", { skip: skipBash }, () => {
  const t = tmpEnv("");
  const docker = fakeDocker(t.dir);
  try {
    const inner = spawnSync("bash", ["-c", `source "${SECRETS}/lib.sh"; mesh_reset_inner_script`], { encoding: "utf8" }).stdout;
    assert.match(inner, /--resetaccount emha --pass "\$P"/, "Kennwort nur über die Umgebung");
    const runInner = (mode, wait) => {
      const started = Date.now();
      const r = spawnSync("sh", ["-c", inner], {
        encoding: "utf8",
        env: { ...process.env, P: "Neu123", FAKE_MESH: mode, MESH_RESET_WAIT: String(wait), MESH_DIR: fwd(path.join(t.dir, "meshroot")), PATH: `${fwd(path.join(t.dir, "fake-node"))}${path.delimiter}${process.env.PATH}` },
      });
      return { status: r.status, out: r.stdout, seconds: (Date.now() - started) / 1000 };
    };
    const hang = runInner("ok-haengt", 30);
    assert.equal(hang.status, 0);
    assert.match(hang.out, /Done\./);
    assert.ok(hang.seconds < 10, `endet nach „Done.“ statt auf MeshCentral zu warten (${hang.seconds} s)`);
    const silent = runInner("stumm", 2);
    assert.equal(silent.status, 124, "Frist abgelaufen");
    const unknown = runInner("unbekannt", 10);
    assert.equal(unknown.status, 1, "MeshCentral endete ohne „Done.“");
    assert.match(unknown.out, /Unknown userid/);
  } finally {
    t.cleanup();
  }
});

test("rotate-meshcentral-admin.sh: scheitert die Prüfung, bleibt .env unverändert und der Lauf meldet Fehler", { skip: skipOpenssl }, () => {
  const t = tmpEnv("REMOTE_LOGIN_KEY=\nREMOTE_ADMIN_PASS=altes-kennwort-123\n");
  const docker = fakeDocker(t.dir);
  try {
    const before = fs.readFileSync(t.file, "utf8");
    const r = run("rotate-meshcentral-admin.sh", ["--env", t.file, "--wait", "1"], { pathPrefix: docker.bin });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /REMOTE_LOGIN_KEY/);
    assert.equal(fs.readFileSync(t.file, "utf8"), before);
    assert.equal(readLog(t), "");
  } finally {
    t.cleanup();
  }
});
