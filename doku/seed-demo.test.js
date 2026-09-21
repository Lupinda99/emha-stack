"use strict";

// Prüft den Demo-Seed ohne Datenbank: die CI startet `node --test` im doku-Verzeichnis gegen ein
// nacktes node:20-alpine (kein node_modules, kein Postgres). Getestet wird deshalb genau das, was
// ohne beides funktionieren muss — `--help`, `--dry-run` und die Datenstruktur dahinter.

const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const SEED = path.join(__dirname, "seed-demo.js");
const seed = require("./seed-demo");

function runSeed(args) {
  return execFileSync(process.execPath, [SEED, ...args], { encoding: "utf8" });
}

test("--dry-run nennt alle drei Demo-Kunden und schreibt nichts", () => {
  const out = runSeed(["--dry-run"]);
  assert.match(out, /--dry-run/);
  assert.match(out, /Es wird nichts geschrieben/);
  assert.match(out, /3 Kunden würden angelegt/);
  for (const c of seed.DEMO_CUSTOMERS) {
    assert.ok(out.includes(c.name), `Kunde fehlt in der Vorschau: ${c.name}`);
  }
});

test("--dry-run zeigt die Gesamtzahlen der Datenstruktur", () => {
  const out = runSeed(["--dry-run"]);
  const sum = seed.totals(seed.DEMO_CUSTOMERS);
  assert.match(out, new RegExp(`Standorte\\s+${sum.locations}`));
  assert.match(out, new RegExp(`Benutzer\\s+${sum.it_users}`));
  assert.match(out, new RegExp(`Lizenzen\\s+${sum.licenses}`));
});

test("--help erklärt den Aufruf, ohne etwas anzulegen", () => {
  const out = runSeed(["--help"]);
  assert.match(out, /node seed-demo\.js\s+--dry-run/);
  assert.match(out, /idempotent/i);
  assert.match(out, /übersprungen/);
});

test("eine unbekannte Option führt nicht zu einem stillen Schreiblauf", () => {
  let status = 0;
  try {
    execFileSync(process.execPath, [SEED, "--was-auch-immer"], { encoding: "utf8", stdio: "pipe" });
  } catch (err) {
    status = err.status;
  }
  assert.strictEqual(status, 2);
});

test("die Demo-Kunden sind vollständig und eindeutig benannt", () => {
  assert.strictEqual(seed.DEMO_CUSTOMERS.length, 3);
  const names = seed.DEMO_CUSTOMERS.map((c) => c.name.toLowerCase());
  assert.strictEqual(new Set(names).size, 3);
  for (const c of seed.DEMO_CUSTOMERS) {
    const n = seed.countCustomer(c);
    assert.ok(n.locations >= 1, `${c.name}: kein Standort`);
    assert.strictEqual(n.network_overview, n.locations);
    assert.ok(n.general_devices >= 10, `${c.name}: zu wenige Geräte`);
    assert.ok(n.it_users >= 6, `${c.name}: zu wenige Benutzer`);
    assert.ok(n.licenses >= 4, `${c.name}: zu wenige Lizenzen`);
    assert.ok(n.notes >= 2, `${c.name}: zu wenige Notizen`);
    assert.ok(n.note_steps > n.notes, `${c.name}: Notizen ohne Schritte`);
  }
});

test("Demo-Daten bleiben erkennbar fiktiv: .example-Domains, Demo-Passwörter", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    assert.match(c.domain, /\.example$/);
    for (const u of c.users) {
      assert.match(u.email, /@[\w.-]+\.example$/, `${c.name}: E-Mail außerhalb von .example: ${u.email}`);
      assert.match(u.pw, /^Demo-2026!/, `${c.name}: Passwort ohne Demo-Kennzeichnung: ${u.benutzer}`);
    }
    for (const a of c.credentials) {
      assert.match(a.pw, /^Demo-2026!/, `${c.name}: Zugangsdaten ohne Demo-Kennzeichnung: ${a.anwendung}`);
    }
  }
});

test("jede Rack-Verbindung zeigt auf einen Port, den es im Schrank wirklich gibt", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const rack of c.racks) {
      const ports = new Map(
        rack.devices.map((d) => [d.name, (d.port_count || 0) + (d.sfp_port_count || 0)])
      );
      for (const conn of rack.connections) {
        for (const [name, port] of [conn.a, conn.b]) {
          assert.ok(ports.has(name), `${c.name}: Verbindung zu unbekanntem Gerät ${name}`);
          assert.ok(port >= 1 && port <= ports.get(name), `${c.name}: ${name} hat keinen Port ${port}`);
        }
      }
    }
  }
});

test("kein Gerät ragt aus seinem Schrank heraus und keine zwei überlappen", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const rack of c.racks) {
      const belegt = new Set();
      for (const d of rack.devices) {
        const hoehe = d.height_u || 1;
        assert.ok(d.position_u >= 1, `${c.name}/${rack.name}: ${d.name} unterhalb von HE 1`);
        assert.ok(
          d.position_u + hoehe - 1 <= rack.height_u,
          `${c.name}/${rack.name}: ${d.name} ragt über ${rack.height_u} HE hinaus`
        );
        for (let u = d.position_u; u < d.position_u + hoehe; u++) {
          assert.ok(!belegt.has(u), `${c.name}/${rack.name}: HE ${u} doppelt belegt (${d.name})`);
          belegt.add(u);
        }
      }
    }
  }
});

test("mindestens eine Lizenz läuft demnächst ab, damit die Ablaufwarnung sichtbar ist", () => {
  const alle = seed.DEMO_CUSTOMERS.flatMap((c) => c.licenses).filter((l) => l.ablaufdatum);
  assert.ok(alle.length > 0);
  for (const l of alle) {
    assert.match(l.ablaufdatum, /^\d{4}-\d{2}-\d{2}$/, `Ablaufdatum nicht im Format JJJJ-MM-TT: ${l.produkt}`);
  }
  const in90Tagen = new Date("2026-09-18T00:00:00Z").getTime() + 90 * 24 * 3600 * 1000;
  const bald = alle.filter((l) => new Date(`${l.ablaufdatum}T00:00:00Z`).getTime() <= in90Tagen);
  assert.ok(bald.length >= 1, "keine Lizenz läuft innerhalb von 90 Tagen ab");
});

test("jeder Demo-Kunde bringt Kundendokumente mit, die auf eigene Geräte und Standorte zeigen", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    const docs = c.documents || [];
    assert.ok(docs.length >= 2, `${c.name}: zu wenige Dokumente`);
    const geraete = new Set(c.devices.map((d) => d.name));
    const orte = new Set(c.locations.map((l) => l.name));
    for (const d of docs) {
      assert.ok(d.titel && d.titel.length > 3, `${c.name}: Dokument ohne Titel`);
      assert.ok(d.text.length > 300, `${c.name}/${d.titel}: Text zu dünn für eine Vorführung`);
      assert.match(d.text, /^# /, `${c.name}/${d.titel}: kein H1 am Anfang`);
      assert.ok(d.ordner, `${c.name}/${d.titel}: kein Ordner`);
      for (const link of d.links || []) {
        const bekannt = link.art === "general_device" ? geraete.has(link.name) : orte.has(link.name);
        assert.ok(bekannt, `${c.name}/${d.titel}: Verknüpfung auf unbekanntes Ziel ${link.art} ${link.name}`);
      }
    }
    assert.ok(docs.some((d) => d.pinned), `${c.name}: kein angepinntes Dokument`);
  }
});

test("in keinem Demo-Dokument steht ein Passwort — dafür gibt es die Zugangsdaten", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const d of c.documents || []) {
      assert.ok(!/Demo-2026!/.test(d.text), `${c.name}/${d.titel}: Demo-Passwort im Dokumenttext`);
    }
  }
});
