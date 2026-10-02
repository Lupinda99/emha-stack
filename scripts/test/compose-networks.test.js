// Netz-Segmentierung (Paket netz, Stufe 1 — docs/betrieb/netze.md): docker-compose.yml gegen den
// Netzplan scripts/netze/netzplan.json. Grün gegen den heutigen Stand, rot gegen den Stand vor der
// Segmentierung (Fixture) und gegen typische Fehler (Mutationen). Ist Docker da, zusätzlich gegen das
// Modell von `docker compose config`; in der CI macht das scripts/ci.sh (die modulübergreifenden Tests
// laufen dort in node:24-alpine ohne Docker).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..", "..");
const yaml = require(path.join(root, "scripts", "netze", "yaml.js"));
const netz = require(path.join(root, "scripts", "netze", "pruefen.js"));

const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const plan = netz.ladePlan();
const prod = netz.composeModell(["docker-compose.yml"]);
const code = netz.codeKanten(prod, plan);
const kopie = (m) => JSON.parse(JSON.stringify(m));
const mutiert = (fn) => {
  const m = kopie(prod);
  fn(m);
  return netz.pruefe(m, plan, { codeKanten: code });
};
const enthaelt = (probleme, re) => assert.ok(probleme.some((p) => re.test(p)), `erwartet ${re}, bekommen:\n${probleme.join("\n")}`);

// --- YAML-Leser ---------------------------------------------------------------------------------

test("yaml: Anker, Alias, Merge, Flow, Anführungszeichen, Kommentare, Tags", () => {
  const doc = yaml.parse([
    "# Kopf",
    "x-env: &env",
    "  A: \"1\"   # Kommentar",
    "  B: ${B:-x}",
    "x-log: &log",
    "  driver: json-file",
    "services:",
    "  a:",
    "    <<: *log",
    "    environment:",
    "      <<: *env",
    "      B: eigen",
    "    test: [\"CMD\", \"node\", \"-e\", \"require('http').get('http://x:3000/',r=>1)\", 'it''s']",
    "    leer: []",
    "    karte: { k: v, n: 2 }",
    "    liste:",
    "    - kompakt",
    "    ports: !override []",
    "    volumes: !override",
    "      - ./a:/b:ro",
    "    mappings:",
    "      - name: eins",
    "        wert: true",
    "      - plain#kein-kommentar bleibt # aber das hier ist einer",
    "    zahl: 3",
    "    text: 384m",
    "    url: http://customers:3000",
    "    nichts:",
    "    skript: |",
    "      # Inhalt, kein Kommentar",
    "      echo eins",
    "",
    "      echo zwei",
    "    befehl: >-",
    "      sh -c 'a &&",
    "      b'",
    "  b:",
    "    environment: *env",
  ].join("\n"));
  const a = doc.services.a;
  assert.equal(a.driver, "json-file");
  assert.deepEqual(a.environment, { B: "eigen", A: "1" });
  assert.equal(doc.services.b.environment, doc["x-env"]);
  assert.deepEqual(a.test, ["CMD", "node", "-e", "require('http').get('http://x:3000/',r=>1)", "it's"]);
  assert.deepEqual(a.leer, []);
  assert.deepEqual(a.karte, { k: "v", n: 2 });
  assert.deepEqual(a.liste, ["kompakt"]);
  assert.ok(a.ports instanceof yaml.Tagged && a.ports.tag === "!override");
  assert.deepEqual(a.ports.value, []);
  assert.deepEqual(yaml.untag(a.volumes), ["./a:/b:ro"]);
  assert.deepEqual(a.mappings, [{ name: "eins", wert: true }, "plain#kein-kommentar bleibt"]);
  assert.equal(a.zahl, 3);
  assert.equal(a.text, "384m");
  assert.equal(a.url, "http://customers:3000");
  assert.equal(a.nichts, null);
  assert.equal(a.skript, "# Inhalt, kein Kommentar\necho eins\n\necho zwei\n");
  assert.equal(a.befehl, "sh -c 'a && b'");
});

test("yaml: bricht bei allem Unbekannten mit Zeilennummer ab, statt falsch zu lesen", () => {
  const faelle = [
    [["a:", "  b: 1", "  b: 2"], /Zeile 3: doppelter Schlüssel „b"/],
    [["a:", "\tb: 1"], /Zeile 2: Tabulator/],
    [["a: |2", "  text"], /Zeile 1: Blockskalar mit Einrückungsangabe/],
    [["a: |", "    text", "  weniger"], /Zeile 3: Blockskalar: Zeile weniger eingerückt/],
    [["a: \"offen"], /Zeile 1: .*ohne schließendes/],
    [["a: [1,", "  2]"], /Zeile 1: Flow-Sequenz ohne schließendes/],
    [["a: eins", "  zwei"], /Zeile 2: mehrzeilige Werte/],
    [["a: *fehlt"], /Zeile 1: unbekannter Anker/],
    [["a: b: c"], /Zeile 1: „: " in einem Wert/],
    [["a:", "  - x", "  y: 1"], /Zeile 3: /],
    [["a: 1", "---", "b: 2"], /Zeile 2: mehrere Dokumente/],
    [["a:", "  b: 1", " c: 2"], /Zeile 3: /],
    [["__proto__: 1"], /nicht erlaubt/],
  ];
  for (const [zeilen, re] of faelle) assert.throws(() => yaml.parse(zeilen.join("\n")), re, zeilen.join(" / "));
});

test("yaml: docker-compose.yml wird vollständig gelesen (Anker, Merge, Aliase)", () => {
  const doc = netz.leseCompose(path.join(root, "docker-compose.yml"));
  assert.equal(doc.name, "stack");
  assert.ok(Object.keys(doc.services).length >= 27, `Dienste: ${Object.keys(doc.services).length}`);
  assert.deepEqual(doc.services.caddy.ports, ["80:80", "443:443"]);
  assert.equal(doc.services.know.environment.DOMAIN, "${DOMAIN:?DOMAIN fehlt in .env (Basisdomain, z. B. emha.app)}");
  assert.equal(doc.services.know.environment.PGHOST, "postgresql");
  assert.equal(doc.services["authentik-worker"].environment, doc.services["authentik-server"].environment);
  assert.deepEqual(doc.services.doku.security_opt, ["no-new-privileges:true"]);
  assert.equal(doc.services.portal.mem_limit, "384m");
});

// --- Netzplan -----------------------------------------------------------------------------------

test("Netzplan: docker-compose.yml erfüllt den Plan (Netze, Mitglieder, Schutz, Kanten)", () => {
  assert.deepEqual(netz.pruefe(prod, plan, { codeKanten: code }), []);
});

test("Netzplan: kein Netz ist extern, keins hat einen festen Namen (compose legt alle an)", () => {
  for (const [key, n] of Object.entries(prod.networks)) {
    assert.equal(n.external, false, `Netz ${key} ist extern — install.sh müsste es anlegen`);
    assert.equal(n.name, null, `Netz ${key} hat einen festen Namen`);
  }
});

test("Overlay-Dateien werden wie von docker compose zusammengeführt (für --compose-json mit -f …)", () => {
  const basis = yaml.parse(read("docker-compose.yml"));
  const overlay = yaml.parse([
    "name: zweit",
    "services:",
    "  caddy:",
    "    ports: !override []",
    "    environment:",
    "      ZUSATZ: \"1\"",
    "  tickets:",
    "    networks:",
    "      - db",
  ].join("\n"));
  const m = netz.modell(netz.zusammenfuehren([basis, overlay]));
  assert.equal(m.name, "zweit");
  assert.deepEqual(m.services.caddy.ports, [], "!override ersetzt die Liste");
  assert.equal(m.services.caddy.env.ZUSATZ, "1");
  assert.equal(m.services.caddy.env.DOMAIN, prod.services.caddy.env.DOMAIN, "Umgebung wird je Schlüssel ergänzt");
  assert.deepEqual([...m.services.tickets.networks].sort(), ["db", "edge"], "Netzlisten werden vereinigt");
  enthaelt(netz.pruefe(m, plan, { codeKanten: code }), /^Netz „db": tickets gehört nicht hinein/);
});

test("Netzplan: der Stand vor der Segmentierung fällt durch (Fixture)", () => {
  const alt = netz.modell(yaml.parse(read("scripts/test/fixtures/compose-netze-vorher.yml")));
  const probleme = netz.pruefe(alt, plan, { codeKanten: netz.codeKanten(alt, plan) });
  enthaelt(probleme, /^Netz „web" steht nicht im Netzplan/);
  enthaelt(probleme, /^Netz „db" aus dem Netzplan fehlt/);
  enthaelt(probleme, /^authentik-server ist erreichbar von .*\btickets\b/);
  enthaelt(probleme, /^remote ist erreichbar von .*\bportal\b/);
  enthaelt(probleme, /^know hat Postgres-Zugangsdaten, hängt aber in keinem Postgres-Netz/);
});

test("Netzplan: typische Fehler fallen auf", () => {
  const faelle = [
    ["doku ohne remote", (m) => { m.services.doku.networks = ["edge", "db"]; }, [/^Kante doku → remote .*kein gemeinsames Netz/, /^Netz „remote": doku fehlt/]],
    ["tickets in db", (m) => { m.services.tickets.networks.push("db"); }, [/^Netz „db": tickets gehört nicht hinein/, /^tickets hängt im Postgres-Netz „db", spricht aber kein Postgres/, /^postgresql ist erreichbar von tickets/]],
    ["settings ohne auth", (m) => { m.services.settings.networks = ["edge"]; }, [/^Kante settings → authentik-server .*kein gemeinsames Netz/]],
    ["Postgres zusätzlich in edge", (m) => { m.services.postgresql.networks.push("edge"); }, [/^postgresql ist erreichbar von .*\bcaddy\b/, /^postgresql darf kein Internet haben/]],
    ["remote in edge", (m) => { m.services.remote.networks.push("edge"); }, [/^remote ist erreichbar von .*\bportal\b/, /^Netz „edge"|^remote ist erreichbar/]],
    ["authentik in db", (m) => { m.services["authentik-server"].networks.push("db"); }, [/^authentik-server ist erreichbar von .*\bknow\b/, /^Netz „db": authentik-server gehört nicht hinein/]],
    ["auth internal", (m) => { m.networks.auth.internal = true; }, [/^Netz „auth": internal ist true, laut Plan false/]],
    ["db ohne internal", (m) => { m.networks.db.internal = false; }, [/^Netz „db": internal ist false/, /^postgresql darf kein Internet haben/]],
    ["fester Netzname", (m) => { m.networks.edge.name = "edge"; }, [/^Netz „edge" hat den festen Namen „edge"/]],
    ["Dienst ohne Netz", (m) => { m.services.convert.networks = null; }, [/^Dienst convert hängt in keinem Netz/]],
    ["nur internes Netz", (m) => { m.services.speak.networks = ["db"]; }, [/^speak hätte kein Internet mehr/, /^Netz „db": speak gehört nicht hinein/]],
    ["undeklariertes Netz", (m) => { m.services.labels.networks.push("web"); }, [/^Dienst labels nutzt das nicht deklarierte Netz „web"/]],
    ["Ports außerhalb von Caddy", (m) => { m.services.status.ports = ["8080:3000"]; }, [/^status veröffentlicht Ports/]],
    ["Caddy ohne remote", (m) => { m.services.caddy.networks = ["edge", "auth"]; }, [/^Kante caddy → remote .*kein gemeinsames Netz/, /^Netz „remote": caddy fehlt/]],
    ["externes Netz", (m) => { m.networks.edge.external = true; }, [/^Netz „edge": external ist true, laut Plan false/]],
    ["neues Netz ohne Plan", (m) => { m.networks.mail = { internal: true, external: false, name: null }; }, [/^Netz „mail" steht nicht im Netzplan/]],
  ];
  for (const [name, fn, erwartet] of faelle) {
    const probleme = mutiert(fn);
    assert.ok(probleme.length > 0, `${name}: keine Befunde`);
    for (const re of erwartet) enthaelt(probleme, re);
  }
});

// --- Kanten-Tabelle -----------------------------------------------------------------------------

test("Kanten: der Code nennt die bekannten Verbindungen, jede steht in der Tabelle", () => {
  const paare = new Set(code.map((k) => `${k.von}→${k.nach}`));
  for (const k of ["doku→remote", "settings→authentik-server", "authbrand→authentik-server", "caddy→authentik-server",
    "caddy→remote", "caddy→dashboard", "caddy→sites-gateway", "know→postgresql", "authentik-worker→postgresql",
    "portal→tickets", "tickets→customers", "status→shared", "sites-gateway→settings"]) {
    assert.ok(paare.has(k), `Kante ${k} nicht im Code gefunden — Erkennung kaputt?`);
  }
  assert.ok(code.length >= 100, `nur ${code.length} Kanten erkannt`);
  // Aus den Empfänger-Allowlists der Dienst-Tokens (der Fan-out selbst ist dynamisch):
  // serviceAuth({ app: "speak", allow: ["customers"] }) und settings/lib/internal-callers.js.
  for (const k of ["customers→speak", "customers→doku", "customers→sites-gateway", "profile→settings"]) {
    assert.ok(paare.has(k), `Kante ${k} aus den Allowlists nicht erkannt`);
  }
  assert.throws(() => netz.codeKanten(prod, { ...plan, allowlisten: { "gibt/es/nicht.js": "settings" } }), /Allowlist gibt\/es\/nicht\.js nicht lesbar/);
  // Eine neue Verbindung im Code ohne Eintrag in der Tabelle fällt auf.
  const neu = netz.pruefe(prod, plan, { codeKanten: [...code, { von: "speak", nach: "doku", quelle: "speak/lib/neu.js:1" }] });
  enthaelt(neu, /^speak\/lib\/neu\.js:1: speak → doku steht nicht in der Kanten-Tabelle/);
});

test("Kanten: Kommentare und Tests zählen nicht, Verzeichnis sites ist der Dienst sites-gateway", () => {
  for (const k of code) {
    assert.ok(!/(?:^|\/)(?:test|tests|node_modules|public)\//.test(k.quelle), `aus Test/Frontend gezählt: ${k.quelle}`);
    assert.ok(!/\.test\.js:/.test(k.quelle), `aus Testdatei gezählt: ${k.quelle}`);
    assert.notEqual(k.nach, "sites", `Ziel „sites" gibt es nicht als Dienst (${k.quelle})`);
    assert.notEqual(k.von, k.nach);
  }
  assert.ok(code.some((k) => k.von === "sites-gateway" && k.quelle.startsWith("sites/")), "Quelle sites/ → Dienst sites-gateway");
});

test("Netzplan: jede Zeile der Tabelle ist gültig und jeder geschützte Dienst existiert", () => {
  const dienste = new Set(Object.keys(prod.services));
  const gesehen = new Set();
  for (const k of plan.kanten) {
    assert.ok(dienste.has(k.von), `unbekannte Quelle ${k.von}`);
    assert.ok(k.wozu && k.wozu.length > 5, `Kante ${k.von}: wozu fehlt`);
    for (const n of k.nach) {
      assert.ok(dienste.has(n), `unbekanntes Ziel ${n}`);
      assert.notEqual(n, k.von);
    }
    const zeile = `${k.von}:${[...k.nach].sort().join(",")}`;
    assert.ok(!gesehen.has(zeile), `doppelte Zeile ${zeile}`);
    gesehen.add(zeile);
  }
  for (const svc of Object.keys(plan.geschuetzt)) assert.ok(dienste.has(svc), `geschützter Dienst ${svc} fehlt in compose`);
  // Eine veraltete Liste im Plan (umbenannter Dienst) fällt auf, statt still nichts mehr zu prüfen.
  const alt = JSON.parse(JSON.stringify(plan));
  alt.netze.auth.nur.push("gibtsnicht");
  alt.geschuetzt.remote.erlaubt.push("auch-nicht");
  const probleme = netz.pruefe(prod, alt, { codeKanten: code });
  enthaelt(probleme, /^Netzplan \(netze\.auth\) nennt den unbekannten Dienst „gibtsnicht"/);
  enthaelt(probleme, /^Netzplan \(geschuetzt\.remote\) nennt den unbekannten Dienst „auch-nicht"/);
});

// --- Begleitdateien -----------------------------------------------------------------------------

test("Doku: die Tabellen in docs/betrieb/netze.md sind aktuell (node scripts/netze/pruefen.js --tabelle --write)", () => {
  const doku = read("docs/betrieb/netze.md");
  assert.equal(doku, netz.dokuMitTabelle(doku, netz.tabelle(prod, plan)));
});

test("authentik vertraut allen privaten Bereichen — neue Netze bekommen beliebige Subnetze", () => {
  for (const svc of ["authentik-server", "authentik-worker"]) {
    const cidrs = (prod.services[svc].env.AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS || "").split(",").map((s) => s.trim());
    for (const c of ["172.16.0.0/12", "192.168.0.0/16", "10.0.0.0/8"]) assert.ok(cidrs.includes(c), `${svc}: ${c} fehlt`);
  }
});

test("CI, Installer und Hilfsskripte kennen die neuen Netze", () => {
  const ci = read("scripts/ci.sh");
  assert.match(ci, /config --no-interpolate --format json/);
  assert.match(ci, /scripts\/netze\/pruefen\.js --compose-json - docker-compose\.yml/);
  assert.match(ci, /DB_NETZ=stack_db/, "DB-Tests nehmen stack_db (Rückfall stack_internal vor dem Umstellen)");
  assert.doesNotMatch(ci, /--network stack_internal/);
  for (const f of ["scripts/dev/doku-db-test.sh", "scripts/dev/doku-dev-up.sh"]) {
    assert.match(read(f), /DB_NETZ=stack_db/, f);
    assert.doesNotMatch(read(f), /network (?:connect )?stack_internal/, f);
  }
  assert.doesNotMatch(read("install.sh"), /netz_anlegen|network create/, "install.sh legt kein Netz an");
});

// Review Welle I: drei Stellen, an denen die Umstellung sonst still bräche — der Rückweg (ein neu angelegtes web kann in
// 192.168.x liegen; mit der alten Liste sperrte Authentik dann alle Logins), die öffentliche Adresse aus den neuen Netzen
// (certUrl von MeshCentral, Monitore; scheitert ohne userland-proxy) und Upstreams in caddy/extra auf fremde Container in web.
test("Runbook: Rückweg behält die vertrauten Proxys, prüft die öffentliche Adresse aus remote und edge und caddy/extra", () => {
  const doc = read("docs/betrieb/netze.md");
  const cidrs = /AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: (\S+)/.exec(read("docker-compose.yml"))[1];
  assert.notEqual(cidrs, "172.16.0.0/12");
  assert.ok(
    doc.includes(`s|AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: 172.16.0.0/12$|AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: ${cidrs}|`),
    "Rückweg: dieselbe Liste wie docker-compose.yml"
  );
  const rueckweg = doc.slice(doc.indexOf("### Rückweg"));
  const checkout = rueckweg.indexOf("git checkout <commit-vor-der-Segmentierung> -- docker-compose.yml");
  const sed = rueckweg.indexOf("sed -i 's|AUTHENTIK_LISTEN");
  const up = rueckweg.indexOf("docker compose up -d --remove-orphans", checkout);
  assert.ok(checkout >= 0 && checkout < sed && sed < up, "erst das alte Compose, dann die Liste, dann up");
  assert.match(doc, /exec -T remote sh -c 'wget [^']*"https:\/\/\$REMOTE_HOST\/"/);
  assert.match(doc, /exec -T status sh -c 'wget [^']*"https:\/\/status\.\$DOMAIN\/public\.css"/);
  assert.match(doc, /grep -hoE 'reverse_proxy\[\^\{\]\*' caddy\/extra\/\*\.Caddyfile/);
});

test("docker compose config (falls Docker da ist): dasselbe Modell, derselbe Befund", (t) => {
  const version = spawnSync("docker", ["compose", "version", "--short"], { cwd: root, encoding: "utf8" });
  if (version.error || version.status !== 0) {
    t.skip("kein docker compose — in der CI prüft scripts/ci.sh mit docker compose config");
    return;
  }
  const args = ["compose", "-f", "docker-compose.yml", "config", "--no-interpolate", "--format", "json"];
  const r = spawnSync("docker", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `docker ${args.join(" ")}: ${r.stderr}`);
  const docker = netz.modell(JSON.parse(r.stdout));
  assert.deepEqual(netz.pruefe(docker, plan, { codeKanten: netz.codeKanten(docker, plan) }), []);
  assert.deepEqual(netz.topologieAbweichungen(prod, docker, "eigener Leser", "docker compose"), []);
});
