// Paket service-auth (2026-10-01): Dienst-zu-Dienst-Tokens. Die Kette muss überall zusammenpassen:
//   Schlüssel-Liste (scripts/secrets/service-keys.js APPS) ⇔ compose (SERVICE_KEY_<APP> nur im eigenen
//   Container, SERVICE_PUBKEYS überall; SERVICE_AUTH_STRICT gibt es seit 2026-11-18 nicht mehr — strikt ist Standard) ⇔ .env.example ⇔ Installer ⇔
//   eine Bibliothek packages/stack-core/service-auth.js (@emha/stack-core, keine Kopien) ⇔ Identität in jeder App.
// Und: die alten Header-Namen stehen nur noch in der Bibliothek (Übergangs-Logik).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const compose = read("docker-compose.yml");
const { APPS, SERVICE_OF, processEnv } = require(path.join(root, "scripts", "secrets", "service-keys.js"));
const sa = require(path.join(root, "packages", "stack-core", "service-auth.js"));
const upper = (a) => a.toUpperCase().replace(/-/g, "_");

function serviceBlock(name) {
  const lines = compose.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}
const services = compose.split("\n").map((l) => /^  ([a-z0-9-]+):\s*$/.exec(l)).filter(Boolean).map((m) => m[1]);

test("compose: jede App der Schlüssel-Liste bekommt ihren Schlüssel und SERVICE_PUBKEYS, keinen Strict-Schalter mehr", () => {
  for (const app of APPS) {
    const svc = SERVICE_OF[app] || app;
    const block = serviceBlock(svc);
    assert.ok(block, `${app}: kein Dienst ${svc}`);
    const v = `SERVICE_KEY_${upper(app)}`;
    assert.match(block, new RegExp(`^\\s+${v}: \\$\\{${v}:-\\}\\s*$`, "m"), `${svc}: ${v}`);
    assert.match(block, /^\s+SERVICE_PUBKEYS: \$\{SERVICE_PUBKEYS:-\}\s*$/m, `${svc}: SERVICE_PUBKEYS`);
    assert.doesNotMatch(block, /SERVICE_AUTH_STRICT/, `${svc}: SERVICE_AUTH_STRICT entfällt`);
  }
});

test("compose: ein privater Schlüssel steht nur im eigenen Container", () => {
  for (const svc of services) {
    const block = serviceBlock(svc) || "";
    const keys = [...block.matchAll(/^\s+(SERVICE_KEY_[A-Z0-9_]+):/gm)].map((m) => m[1]);
    const own = APPS.filter((a) => (SERVICE_OF[a] || a) === svc).map((a) => `SERVICE_KEY_${upper(a)}`);
    assert.deepEqual(keys, own, svc);
  }
});

test("status hält das doku-App-Geheimnis nicht mehr (nur /metrics, jetzt per Token)", () => {
  assert.doesNotMatch(serviceBlock("status"), /^\s+DOKU_INTERNAL_SECRET:/m);
});

test("Schlüsselskript, Installer und .env.example kennen jeden Schlüssel", () => {
  const example = read(".env.example");
  const lib = read("scripts/install/lib.sh");
  const optional = /ENV_OPTIONAL="([^"]+)"/.exec(lib)[1].split(/\s+/);
  for (const v of [...APPS.map((a) => `SERVICE_KEY_${upper(a)}`), "SERVICE_PUBKEYS"]) {
    assert.match(example, new RegExp(`^${v}=$`, "m"), `.env.example: ${v}`);
    assert.ok(optional.includes(v), `lib.sh ENV_OPTIONAL: ${v}`);
  }
  assert.doesNotMatch(example + lib + read("scripts/secrets/manifest.json"), /SERVICE_AUTH_STRICT/, "Schalter entfällt");
  assert.match(read("install.sh"), /scripts\/secrets\/add-service-keys\.sh" "\$ENV_DATEI"/);
  assert.match(read("scripts/secrets/add-service-keys.sh"), /service-keys\.js/);
});

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === ".claude" || e.name === "packages") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test("service-auth.js gibt es nur in packages/stack-core, jede App der Liste lädt es von dort", () => {
  const copies = walk(root).filter((p) => path.basename(p) === "service-auth.js");
  assert.deepEqual(copies.map((p) => path.relative(root, p)), [], "Kopie gefunden — @emha/stack-core/service-auth benutzen");
  for (const app of APPS) {
    const uses = walk(path.join(root, app)).some((p) => p.endsWith(".js") && !/[\\/](test|tests)[\\/]|\.test\.js$/.test(p)
      && /require\(["']@emha\/stack-core\/(service-auth|customers-caller)["']\)/.test(fs.readFileSync(p, "utf8")));
    assert.ok(uses, `${app} lädt @emha/stack-core/service-auth nicht`);
  }
});

test("jede App nennt ihre Identität (install bzw. configure mit dem eigenen Namen)", () => {
  for (const app of APPS) {
    const files = ["server.js", "lib/app.js"].map((f) => path.join(root, app, f)).filter((f) => fs.existsSync(f));
    const src = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    const ok = src.includes(`require("@emha/stack-core/customers-caller").install({ app: "${app}" })`)
      || new RegExp(`(require\\(["']@emha/stack-core/service-auth["']\\)|serviceAuth)\\.configure\\(\\{ app: ["']${app}["'] \\}\\)`).test(src);
    assert.ok(ok, `${app}: weder customers-caller.install noch service-auth.configure mit „${app}"`);
  }
});

// Alte Header als String-Literal (nicht in Kommentaren) außerhalb der Bibliothek.
const OLD = /["'`](x-internal-auth|x-stack-caller|x-origin-app)["'`]/i;
const LIB = new Set(["service-auth.js", "customers-caller.js"]);
test("alte Header-Namen nur noch in der Übergangs-Logik der Bibliothek", () => {
  const hits = [];
  for (const app of APPS) {
    for (const file of walk(path.join(root, app))) {
      const rel = path.relative(path.join(root, app), file).split(path.sep).join("/");
      if (!file.endsWith(".js") || LIB.has(path.basename(file))) continue;
      if (/(^|\/)(test|tests|unit|public)\//.test(rel) || /\.test\.js$/.test(rel)) continue;
      fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
        if (OLD.test(line)) hits.push(`${app}/${rel}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(hits, []);
});

test("Schlüsselskript: erzeugt alle Paare, ist idempotent, füllt Platzhalter, Tokens prüfbar", () => {
  const first = processEnv("# Kopf\nDOMAIN=x.de\nSERVICE_KEY_DOKU=\nSERVICE_PUBKEYS=\n");
  assert.deepEqual(first.changed.sort(), [...APPS.map((a) => `SERVICE_KEY_${upper(a)}`), "SERVICE_PUBKEYS"].sort());
  const lines = first.text.split("\n");
  assert.equal(lines.filter((l) => l.startsWith("SERVICE_KEY_DOKU=")).length, 1, "Platzhalter in place gefüllt");
  assert.equal(lines[0], "# Kopf");
  const second = processEnv(first.text);
  assert.deepEqual(second.changed, []);
  assert.equal(second.text, first.text);
  const env = Object.fromEntries(lines.filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
  }));
  sa._reset();
  const token = sa.signServiceToken({ iss: "status", aud: "doku", env: { SERVICE_KEY_STATUS: env.SERVICE_KEY_STATUS } });
  assert.deepEqual(sa.verifyServiceToken(token, { aud: "doku", env: { SERVICE_PUBKEYS: env.SERVICE_PUBKEYS } }), { ok: true, iss: "status" });
});

test("Schlüsselskript: Rotation rotate → promote → retire hält beide Schlüssel, bis der alte geht", () => {
  const base = processEnv("").text;
  const count = (text) => (/^SERVICE_PUBKEYS="([^"]*)"$/m.exec(text)[1].match(/(^|,)doku:/g) || []).length;
  const rotated = processEnv(base, { mode: "--rotate", app: "doku" });
  assert.equal(count(rotated.text), 2);
  assert.throws(() => processEnv(rotated.text, { mode: "--rotate", app: "doku" }), /gibt es schon/);
  const promoted = processEnv(rotated.text, { mode: "--promote", app: "doku" });
  assert.equal(count(promoted.text), 2);
  assert.doesNotMatch(promoted.text, /^SERVICE_KEY_DOKU_NEXT=/m);
  const retired = processEnv(promoted.text, { mode: "--retire", app: "doku" });
  assert.equal(count(retired.text), 1);
  assert.doesNotMatch(retired.text, /^SERVICE_KEY_DOKU_OLD=/m);
  assert.throws(() => processEnv(base, { mode: "--rotate", app: "unbekannt" }), /Unbekannte App/);
  assert.throws(() => processEnv("SERVICE_KEY_DOKU=kaputt\n"), /kein gültiger privater Schlüssel/);
});

test("Schlüsselskript: gibt nie einen Schlüssel aus und behält die Dateirechte", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "service-keys-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "DOMAIN=x.de\n", { mode: 0o600 });
  try {
    const out = execFileSync(process.execPath, [path.join(root, "scripts", "secrets", "service-keys.js"), file], { encoding: "utf8" });
    const text = fs.readFileSync(file, "utf8");
    const values = text.split("\n").filter((l) => l.startsWith("SERVICE_")).map((l) => l.slice(l.indexOf("=") + 1).replace(/"/g, ""));
    for (const v of values) for (const part of v.split(",")) assert.ok(!out.includes(part.slice(-40)), "Schlüssel im Ausgabetext");
    assert.match(out, /^geändert: /);
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const again = execFileSync(process.execPath, [path.join(root, "scripts", "secrets", "service-keys.js"), file], { encoding: "utf8" });
    assert.match(again, /nichts zu tun/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
