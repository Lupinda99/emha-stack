// Paket secret-hygiene (2026-10-01): Secret-Manifest scripts/secrets/manifest.json.
//   - Jeder ${NAME} aus docker-compose.yml steht im Manifest (Geheimnis oder Konfiguration) und umgekehrt
//     (Ausnahme: Geheimnisse mit leerer Dienstliste, die nur noch in alten .env stehen).
//   - Jedes Geheimnis hat Zweck, Dienste (= laut compose), Herkunft, Rotationsweg, Folgen, Intervall.
//   - Herkunft passt zu install.sh / scripts/secrets/*; Rotationsskripte und Doku-Verweise existieren.
//   - Jede Container-Variable einer Node-App, die ein Geheimnis trägt, fällt unter den Log-Wächter.
//   - Kopie für settings byte-identisch, lesbare Fassung docs/betrieb/secrets.md nennt jedes Geheimnis.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const manifestText = read("scripts/secrets/manifest.json");
const manifest = JSON.parse(manifestText);
const { parse, containerEnv } = require(path.join(root, "scripts", "secrets", "compose-refs.js"));
const { isSecretName } = require(path.join(root, "packages", "stack-core", "log-scrub.js"));
const compose = read("docker-compose.yml");
const { refs } = parse(compose);
const S = manifest.geheimnisse;
const C = manifest.konfiguration;

test("compose-refs: Anker, maskierte $$-Variablen und Kommentare", () => {
  const sample = [
    "x-env: &env",
    "  DOMAIN: ${DOMAIN:?fehlt}",
    "services:",
    "  a:",
    "    environment:",
    "      <<: *env",
    "      A_SECRET: ${A_SECRET:-}",
    "      # B_SECRET: ${B_SECRET}",
    "    healthcheck: [\"CMD\", \"x $${POSTGRES_DB}\"]",
    "  b:",
    "    environment: &benv",
    "      C_KEY: ${C_KEY}",
    "  c:",
    "    environment: *benv",
  ].join("\n");
  const r = parse(sample).refs;
  assert.deepEqual([...r.keys()].sort(), ["A_SECRET", "C_KEY", "DOMAIN"]);
  assert.deepEqual([...r.get("DOMAIN")], ["a"]);
  assert.deepEqual([...r.get("C_KEY")].sort(), ["b", "c"]);
});

test("Manifest ⇔ docker-compose.yml: jeder Schlüssel steht drin, nichts Überzähliges", () => {
  const known = new Set([...Object.keys(S), ...Object.keys(C)]);
  const missing = [...refs.keys()].filter((n) => !known.has(n));
  assert.deepEqual(missing, [], "in compose, aber nicht im Manifest");
  const extra = [...known].filter((n) => !refs.has(n) && !(S[n] && S[n].dienste.length === 0));
  assert.deepEqual(extra, [], "im Manifest, aber nicht in compose");
  for (const n of Object.keys(S)) assert.ok(!(n in C), `${n} doppelt (Geheimnis und Konfiguration)`);
});

test("Manifest kennt jeden Schlüssel aus .env.example und install/lib.sh", () => {
  const known = new Set([...Object.keys(S), ...Object.keys(C)]);
  const example = [...read(".env.example").matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  const lib = read("scripts/install/lib.sh");
  const lists = ["ENV_PFLICHT", "ENV_OPTIONAL", "ENV_SECRET_HEX", "ENV_SECRET_ALNUM"].flatMap((v) => new RegExp(`${v}="([^"]+)"`).exec(lib)[1].split(/\s+/).filter(Boolean));
  for (const n of [...example, ...lists]) assert.ok(known.has(n), `${n} fehlt im Manifest`);
});

const RO_ART = ["skript", "schritte", "anbieter"];
test("jedes Geheimnis ist vollständig beschrieben", () => {
  for (const [name, e] of Object.entries(S)) {
    for (const f of ["zweck", "erzeugtVon", "verlust"]) assert.ok(typeof e[f] === "string" && e[f].length >= 8, `${name}: ${f}`);
    assert.ok(Array.isArray(e.dienste), `${name}: dienste`);
    assert.ok(e.rotation && RO_ART.includes(e.rotation.art), `${name}: rotation.art`);
    if (e.rotation.art === "skript") assert.match(e.rotation.befehl || "", /^scripts\/secrets\/[a-z-]+\.sh\b/, `${name}: rotation.befehl`);
    else assert.ok((e.rotation.schritte || "").length >= 20, `${name}: rotation.schritte`);
    assert.ok(e.intervallTage === null || (Number.isInteger(e.intervallTage) && e.intervallTage >= 30 && e.intervallTage <= 1095), `${name}: intervallTage`);
    assert.ok(isSecretName(name), `${name}: Name fällt nicht unter den Log-Wächter (log-scrub.js isSecretName)`);
  }
  for (const [name, z] of Object.entries(C)) {
    assert.ok(typeof z === "string" && z.length >= 8, `${name}: Zweck der Konfiguration`);
    assert.ok(!isSecretName(name), `${name}: klingt nach Geheimnis, steht aber unter konfiguration`);
  }
});

test("Dienste je Geheimnis = Dienste laut compose (Anker aufgelöst)", () => {
  for (const [name, e] of Object.entries(S)) {
    const expected = refs.has(name) ? [...refs.get(name)].sort() : [];
    assert.deepEqual(e.dienste, expected, name);
  }
});

test("Herkunft passt zu install.sh und scripts/secrets/*", () => {
  const lib = read("scripts/install/lib.sh");
  const generated = ["ENV_SECRET_HEX", "ENV_SECRET_ALNUM"].flatMap((v) => new RegExp(`${v}="([^"]+)"`).exec(lib)[1].split(/\s+/).filter(Boolean));
  for (const n of generated) assert.match(S[n].erzeugtVon, /install\.sh/, `${n}: install.sh erzeugt es`);
  const cust = read("scripts/secrets/add-customers-secrets.sh");
  // Seit vf-w3b-auth erzeugt das Skript nur noch CUSTOMERS_UI_SECRET (keine CUSTOMERS_SECRET_<APP> mehr).
  assert.doesNotMatch(cust, /^APPS=/m);
  assert.match(S.CUSTOMERS_UI_SECRET.erzeugtVon, /add-customers-secrets\.sh/);
  assert.deepEqual(Object.keys(S).filter((n) => /^CUSTOMERS_SECRET_|^CUSTOMERS_INTERNAL_SECRET$|^SETTINGS_INTERNAL_SECRET$|^PORTAL_API_SECRET$|^TICKETS_ALERTS_SECRET$/.test(n)), [], "alte Dienst-Geheimnisse stehen nicht mehr im Manifest");
  const { APPS } = require(path.join(root, "scripts", "secrets", "service-keys.js"));
  for (const a of APPS) {
    const n = `SERVICE_KEY_${a.toUpperCase()}`;
    assert.match(S[n].erzeugtVon, /add-service-keys\.sh/, n);
    assert.match(S[n].rotation.befehl, /add-service-keys\.sh .*--rotate/, n);
  }
  assert.match(S.REMOTE_LOGIN_KEY.erzeugtVon, /remote-setup\.sh/);
});

test("Rotationswege zeigen auf vorhandene Skripte und Dokumente", () => {
  for (const [name, e] of Object.entries(S)) {
    if (e.rotation.befehl) {
      const script = e.rotation.befehl.split(/\s+/)[0];
      assert.ok(fs.existsSync(path.join(root, script)), `${name}: ${script} fehlt`);
    }
    if (e.rotation.doku) assert.ok(fs.existsSync(path.join(root, e.rotation.doku)), `${name}: ${e.rotation.doku} fehlt`);
  }
});

// Schlüssel, deren Wechsel Daten unlesbar macht oder eine zweite Stelle braucht: nie per einfachem Tausch.
const NEVER_SIMPLE = /ENCRYPTION_KEY|_RETIRED$|_PG_PASS$|^PG_PASS$|^AUTHENTIK_SECRET_KEY$|^AUTHENTIK_BOOTSTRAP_PASSWORD$|^TICKETS_(MAILBOX|WEBHOOK)_KEY$|^SERVICE_KEY_|_SMTP_PASS$|_IMAP_PASS$|_API_KEY$|^AZURE_SPEECH_KEY$/;
test("rotate-secret.sh nur für einfach tauschbare Geheimnisse, die compose kennt", () => {
  for (const [name, e] of Object.entries(S)) {
    if (!/^scripts\/secrets\/rotate-secret\.sh\b/.test(e.rotation.befehl || "")) continue;
    assert.doesNotMatch(name, NEVER_SIMPLE, `${name} darf nicht per rotate-secret.sh getauscht werden`);
    assert.ok(e.dienste.length > 0, `${name}: ohne Dienste nichts neu zu erzeugen`);
    assert.equal(e.rotation.befehl, `scripts/secrets/rotate-secret.sh ${name}`, name);
  }
});

const SERVICE_DIR = { "sites-gateway": "sites" };
test("jede Container-Variable einer Node-App mit Geheimnis fällt unter den Log-Wächter", () => {
  const misses = [];
  for (const { service, name, value, refs: r } of containerEnv(compose)) {
    const dir = SERVICE_DIR[service] || service;
    if (!fs.existsSync(path.join(root, dir, "server.js"))) continue;
    if (!r.some((n) => S[n])) continue;
    if (isSecretName(name) || /^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:\$\{/i.test(value)) continue;
    misses.push(`${service}: ${name}`);
  }
  assert.deepEqual(misses, []);
});

test("settings hat eine byte-identische Kopie, docs/betrieb/secrets.md trägt die aktuelle Tabelle", () => {
  assert.equal(read("settings/lib/secrets-manifest.json"), manifestText, "settings/lib/secrets-manifest.json aus scripts/secrets/manifest.json kopieren");
  const doc = read("docs/betrieb/secrets.md");
  const { block } = require(path.join(root, "scripts", "secrets", "manifest-table.js"));
  assert.ok(doc.includes(block(manifest)), "Tabelle veraltet: node scripts/secrets/manifest-table.js --write");
  for (const name of Object.keys(S)) assert.ok(doc.includes(`\`${name}\``), `docs/betrieb/secrets.md: ${name}`);
});

// Der Zweck steht in settings unter „Schlüsselrotation“ und liest sich dort für Menschen (W3 RA-11, TX-07): ein Satz in
// Klartext mit dem Anzeigenamen der App, ohne Dateinamen, URL-Pfade, Header-Namen, Variablennamen und App-Kürzel.
// Gilt für alle Zeilen, auch die, die der Standardfilter ausblendet.
const { APP_NAMES } = require(path.join(root, "packages", "stack-core", "app-names.js"));
const ZWECK_VERBOTEN = [
  [/\.(?:ya?ml|json|js|sh|env|conf|md|sql|html|css|txt)\b/i, "Dateiendung"],
  [/\/api\//i, "URL-Pfad /api/"],
  [/\bX-[A-Za-z]/, "Header-Name X-…"],
  [/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, "Variablenname"],
  [/\b(?:Snippet|Blueprint|meshctrl)\b/i, "internes Werkzeug"],
];
const APP_KUERZEL = [...Object.keys(APP_NAMES), "sites-admin", "sites-gateway"];
function zweckProbleme(zweck) {
  const found = ZWECK_VERBOTEN.filter(([re]) => re.test(zweck)).map(([, what]) => what);
  for (const slug of APP_KUERZEL) if (new RegExp(`(?<![\\w-])${slug}(?![\\w-])`).test(zweck)) found.push(`App-Kürzel „${slug}“`);
  return found;
}

test("Zweck-Texte der Schlüssel: Klartext ohne Dateinamen, Pfade, Header und App-Kürzel", () => {
  const bad = Object.entries(S).map(([name, e]) => [name, zweckProbleme(e.zweck)]).filter(([, p]) => p.length);
  assert.deepEqual(bad, [], "Zweck in scripts/secrets/manifest.json umschreiben (Anzeigenamen aus packages/stack-core/app-names.js), dann Kopie und Tabelle nachziehen");
});

test("Zweck-Prüfung erkennt die Fehler, die die Live-Prüfung fand", () => {
  for (const z of [
    "API-Token (Blueprint settings-service-account.yaml legt ihn an)",
    "Caddy stempelt /api/console/* mit X-Console-Auth an Kunden",
    "Privater Schlüssel von doku (Header X-Service-Token)",
    "App-Sperre von convert, im Container als INTERNAL_SECRET",
    "Azure-Sprachausgabe in speak",
    "Monitoring-Mails von status",
    "Kennwort der Steuerung per meshctrl, steht in .env",
  ]) assert.ok(zweckProbleme(z).length > 0, z);
  for (const z of ["Zugang zur Azure-Sprachausgabe für die Ansagen.", "Passwort des Service-Desk-Postfachs beim Mailserver."]) assert.deepEqual(zweckProbleme(z), [], z);
});
