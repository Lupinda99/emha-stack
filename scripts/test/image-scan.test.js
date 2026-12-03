// Image-Prüfung (Härtung 2026-12-03): scripts/image-scan.sh sammelt Paketstände aus den laufenden
// Containern, scripts/image-scan.js fragt OSV und meldet nur, wofür es eine Korrektur gibt; Alarm
// erst über der Frist. OSV wird durch eine Attrappe ersetzt — kein Netz in der CI.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const scan = require("../image-scan.js");
const shell = fs.readFileSync(path.join(root, "scripts", "image-scan.sh"), "utf8");

const TAG = 86400000;
const EINGABE = [
  "@@ eigen stack-go",
  "@@ osrelease stack-go",
  'ID=alpine',
  'VERSION_ID=3.24.4',
  "@@ apk stack-go",
  "P:libssl3\nV:3.5.9-r0\no:openssl\n",
  "P:libcrypto3\nV:3.5.9-r0\no:openssl\n",
  "P:musl\nV:1.2.5-r10\no:musl\n",
  "@@ dpkg stack-go",
  "",
  "@@ npm stack-go",
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { name: "go", version: "1.0.0" },
      "node_modules/express": { version: "5.1.0" },
      "node_modules/a/node_modules/@scope/b": { version: "2.0.0" },
      "node_modules/mocha": { version: "11.0.0", dev: true },
      "node_modules/@emha/stack-core": { resolved: "../packages/stack-core", link: true },
    },
  }),
  "@@ osrelease caddy:2-alpine",
  'ID="alpine"',
  'VERSION_ID="3.24.4"',
  "@@ apk caddy:2-alpine",
  "P:libssl3\nV:3.5.9-r0\no:openssl\n",
  "@@ osrelease stack-convert",
  "ID=debian",
  'VERSION_ID="12"',
  "@@ eigen stack-convert",
  "@@ dpkg stack-convert",
  "zlib\t1:1.2.13.dfsg-1",
  "pam\t1.5.2-6",
].join("\n");

// OSV-Attrappe: openssl 3.5.9-r0 hat eine Korrektur, pam nur einen Eintrag ohne Korrektur,
// express einen HIGH-Befund; die Proben (alte Versionen) haben immer Treffer.
const VULNS = {
  "ALPINE-1": { id: "ALPINE-1", aliases: ["CVE-2026-1"], affected: [{ package: { ecosystem: "Alpine:v3.24", name: "openssl" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "3.5.9-r2" }] }] }, { package: { ecosystem: "Alpine:v3.20", name: "openssl" }, ranges: [{ events: [{ fixed: "3.3.9-r9" }] }] }] },
  "DEB-1": { id: "DEB-1", affected: [{ package: { ecosystem: "Debian:12", name: "pam" }, ranges: [{ events: [{ introduced: "0" }] }] }] },
  "GHSA-1": { id: "GHSA-1", aliases: ["CVE-2026-2"], database_specific: { severity: "High" }, affected: [{ package: { ecosystem: "npm", name: "express" }, ranges: [{ events: [{ introduced: "5.0.0" }, { fixed: "5.1.1" }] }] }] },
  "GHSA-2": { id: "GHSA-2", database_specific: { severity: "MODERATE" }, affected: [{ package: { ecosystem: "npm", name: "@scope/b" }, ranges: [{ events: [{ fixed: "2.0.1" }] }] }] },
  PROBE: { id: "PROBE", affected: [] },
};
const TREFFER = { "Alpine:v3.24|openssl|3.5.9-r0": ["ALPINE-1"], "Debian:12|pam|1.5.2-6": ["DEB-1"], "npm|express|5.1.0": ["GHSA-1"], "npm|@scope/b|2.0.0": ["GHSA-2"] };
function attrappe({ blind = [] } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith("/querybatch")) {
      const { queries } = JSON.parse(init.body);
      return json({
        results: queries.map((q) => {
          const key = `${q.package.ecosystem}|${q.package.name}|${q.version}`;
          const probe = ["1.1.1-r0", "1.1.0-1", "4.17.0"].includes(q.version) && !blind.includes(q.package.ecosystem);
          const ids = TREFFER[key] || (probe ? ["PROBE"] : []);
          return ids.length ? { vulns: ids.map((id) => ({ id })) } : {};
        }),
      });
    }
    return json(VULNS[decodeURIComponent(url.split("/").pop())]);
  };
  return { impl, calls };
}

test("Eingabe: Ökosystem aus os-release, Alpine unter dem Quellpaket, Lockfile ohne dev und Verweise", () => {
  const sets = scan.parseInput(EINGABE);
  const von = (image, eco) => sets.find((s) => s.image === image && s.ecosystem === eco);
  assert.deepEqual(von("stack-go", "Alpine:v3.24").packages, [{ name: "openssl", version: "3.5.9-r0" }, { name: "musl", version: "1.2.5-r10" }]);
  assert.deepEqual(von("stack-go", "npm").packages, [{ name: "express", version: "5.1.0" }, { name: "@scope/b", version: "2.0.0" }]);
  assert.equal(von("stack-convert", "Debian:12").packages.length, 2);
  assert.equal(von("stack-go", "Alpine:v3.24").eigen, true);
  assert.equal(von("caddy:2-alpine", "Alpine:v3.24").eigen, false);
  assert.equal(scan.osEcosystem("ID=ubuntu\nVERSION_ID=24.04"), null);
  assert.deepEqual(scan.parseLock("kein json"), []);
});

test("gemeldet wird nur, wofür es eine Korrektur gibt; gleiche Befunde über Images zusammengefasst", async () => {
  const { impl } = attrappe();
  const now = Date.parse("2026-12-06T04:20:00Z");
  const out = await scan.scan(EINGABE, { fetchImpl: impl, now });
  assert.equal(out.alarm, 0);
  assert.equal(out.unfixed, 1, "pam ohne Korrektur zählt nur mit");
  const openssl = out.findings.find((f) => f.name === "openssl");
  assert.deepEqual(openssl.fixed, ["3.5.9-r2"], "die Korrektur einer anderen Alpine-Reihe zählt nicht");
  assert.equal(openssl.id, "CVE-2026-1");
  assert.deepEqual(openssl.images.sort(), ["caddy:2-alpine", "stack-go"]);
  assert.match(out.text, /offen: Alpine:v3\.24 openssl 3\.5\.9-r0 → 3\.5\.9-r2 {2}CVE-2026-1 {2}seit 0 T/);
  assert.match(out.text.split("\n").pop(), /^ERGEBNIS OK: .*3 offene Korrekturen, keine über der Frist \(14 Tage, Hersteller-Images 45\)$/);
  assert.equal(Object.keys(out.state).length, 4, "je Image und Befund ein Merkzettel-Eintrag");
});

test("Alarm erst über der Frist: eigene Images 14 Tage, Hersteller-Images 45, npm nur HIGH/CRITICAL", async () => {
  const { impl } = attrappe();
  const t0 = Date.parse("2026-12-06T04:20:00Z");
  const first = await scan.scan(EINGABE, { fetchImpl: impl, now: t0 });
  const nach = async (tage) => scan.scan(EINGABE, { fetchImpl: impl, now: t0 + tage * TAG, prevState: first.state });
  assert.equal((await nach(13)).alarm, 0);
  const d20 = await nach(20);
  assert.deepEqual(d20.findings.filter((f) => f.alarm).map((f) => f.name).sort(), ["express", "openssl"], "MODERATE löst nie aus");
  assert.match(d20.text, /ÜBER FRIST: Alpine:v3\.24 openssl/);
  assert.match(d20.text.split("\n").pop(), /^ERGEBNIS ALARM: 2 Korrekturen über der Frist/);
  // Nur im Hersteller-Image: 20 Tage reichen nicht, 45 schon.
  const nurCaddy = EINGABE.slice(EINGABE.indexOf("@@ osrelease caddy"), EINGABE.indexOf("@@ osrelease stack-convert"));
  const c0 = await scan.scan(nurCaddy, { fetchImpl: impl, now: t0 });
  assert.equal((await scan.scan(nurCaddy, { fetchImpl: impl, now: t0 + 20 * TAG, prevState: c0.state })).alarm, 0);
  assert.equal((await scan.scan(nurCaddy, { fetchImpl: impl, now: t0 + 45 * TAG, prevState: c0.state })).alarm, 1);
});

test("behobene Befunde fallen aus dem Merkzettel, ein neuer Image-Name beginnt die Frist neu", async () => {
  const { impl } = attrappe();
  const t0 = Date.parse("2026-12-06T04:20:00Z");
  const first = await scan.scan(EINGABE, { fetchImpl: impl, now: t0 });
  const behoben = EINGABE.split("3.5.9-r0").join("3.5.9-r2");
  const second = await scan.scan(behoben, { fetchImpl: impl, now: t0 + 7 * TAG, prevState: first.state });
  assert.ok(!Object.keys(second.state).some((k) => k.includes("openssl")));
  const umbenannt = EINGABE.split("caddy:2-alpine").join("caddy:3-alpine");
  const third = await scan.scan(umbenannt, { fetchImpl: impl, now: t0 + 50 * TAG, prevState: first.state });
  assert.equal(third.state["caddy:3-alpine|Alpine:v3.24|openssl|CVE-2026-1"], new Date(t0 + 50 * TAG).toISOString());
});

test("blinde Prüfung ist ein Fehler: unbekanntes Ökosystem, keine Pakete, OSV nicht erreichbar", async () => {
  await assert.rejects(scan.scan(EINGABE, { fetchImpl: attrappe({ blind: ["Alpine:v3.24"] }).impl }), /Alpine:v3\.24 keine Daten/);
  await assert.rejects(scan.scan("@@ npm stack-go\n{}", { fetchImpl: attrappe().impl }), /keine Betriebssystem-Pakete/);
  const kaputt = async () => ({ ok: false, status: 400, json: async () => ({}) });
  await assert.rejects(scan.scan(EINGABE, { fetchImpl: kaputt }), /HTTP 400/);
});

test("OSV-Seiten werden nachgeholt", async () => {
  let runde = 0;
  const impl = async (url, init) => {
    const { queries } = JSON.parse(init.body);
    runde++;
    return { ok: true, status: 200, json: async () => ({ results: queries.map((q) => (q.page_token ? { vulns: [{ id: "B" }] } : { vulns: [{ id: "A" }], next_page_token: "t" })) }) };
  };
  assert.deepEqual(await scan.queryBatch(impl, [{ ecosystem: "npm", name: "x", version: "1" }]), [["A", "B"]]);
  assert.equal(runde, 2);
});

test("image-scan.sh: Wegwerf-Container ohne Rechte, kein Geheimnis, Meldung an den eigenen Monitor", () => {
  assert.match(shell, /docker run --rm -i --cap-drop ALL --security-opt no-new-privileges --read-only/);
  assert.match(shell, /--user 1000:1000/);
  assert.match(shell, /-v "\$STACK_DIR\/scripts\/image-scan\.js:\/scan\.js:ro"/);
  assert.doesNotMatch(shell, /\.env|--env-file|compose config/, "weder .env noch aufgelöste Compose-Konfiguration verlassen den Host");
  assert.match(shell, /BACKUP_HEARTBEAT_MONITOR="\$\{IMAGE_SCAN_MONITOR:-Image-Prüfung\}"/);
  const seed = fs.readFileSync(path.join(root, "status", "lib", "seed.js"), "utf8");
  assert.ok(seed.includes("'Image-Prüfung'"), "status legt den Monitor an");
  for (const fall of ["0) status_heartbeat ok", "1) status_heartbeat fail", "*) status_heartbeat fail"]) assert.ok(shell.includes(fall), fall);
});

test("der Unterbau wird wöchentlich wirklich erneuert: Update-Schicht in jedem Laufzeit-Image, OS_REFRESH an jedem Bau", () => {
  const dienste = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "Dockerfile")));
  assert.ok(dienste.length >= 20);
  for (const d of dienste) {
    const zeilen = fs.readFileSync(path.join(root, d, "Dockerfile"), "utf8").split(/\r?\n/);
    const letzteStufe = zeilen.slice(zeilen.map((z) => /^FROM /.test(z)).lastIndexOf(true));
    const iArg = letzteStufe.indexOf("ARG OS_REFRESH=");
    assert.ok(iArg > 0, `${d}/Dockerfile: ARG OS_REFRESH= in der letzten Stufe`);
    assert.match(letzteStufe[iArg + 1], /^RUN echo "Unterbau-Stand \$\{OS_REFRESH:-ohne Angabe\}" && (apk upgrade --no-cache|apt-get update && apt-get -y upgrade && rm -rf \/var\/lib\/apt\/lists\/\*)$/, `${d}/Dockerfile`);
    const iUser = letzteStufe.findIndex((z) => /^USER /.test(z));
    assert.ok(iUser < 0 || iUser > iArg, `${d}/Dockerfile: Update läuft vor USER`);
  }
  for (const datei of ["scripts/images-auffrischen.sh", "scripts/install/lib.sh", "install.sh"]) {
    assert.match(fs.readFileSync(path.join(root, datei), "utf8"), /--build-arg "OS_REFRESH=\$\(date \+%G-%V\)"/, datei);
  }
  assert.match(fs.readFileSync(path.join(root, "install.sh"), "utf8"), /cron_eintragen "20 4 \* \* 0"\s+"\$STACK_DIR\/scripts\/image-scan\.sh >> \/var\/log\/stack-image-scan\.log 2>&1"/);
});
