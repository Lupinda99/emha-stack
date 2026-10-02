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
    assert.ok(n.access_credentials >= 6, `${c.name}: zu wenige Zugänge`);
    // Seit Migration 021 sind die Abläufe Dokumente mit Aufgabenzeilen statt Notizen mit Schritten.
    assert.ok(n.documents >= 4, `${c.name}: zu wenige Dokumente`);
    assert.ok(n.document_tasks >= 6, `${c.name}: zu wenige abhakbare Aufgaben in den Dokumenten`);
  }
});

// --- Zugänge und Abläufe nach Migration 021 -----------------------------------------------------

test("jeder Demo-Kunde bringt Provider als Zugänge der Kategorie provider mit", () => {
  const erlaubt = ["provider", "anwendung", "portal", "sonstiges"];
  for (const c of seed.DEMO_CUSTOMERS) {
    assert.ok(c.providers.length >= 2, `${c.name}: zu wenige Provider`);
    for (const p of c.providers) {
      assert.ok(p.anbieter && p.benutzername, `${c.name}: Provider ohne Anbieter oder Benutzer`);
      assert.ok(p.kundennummer, `${c.name}/${p.anbieter}: Provider ohne Kundennummer`);
    }
    for (const a of c.credentials) {
      assert.ok(
        a.kategorie === undefined || erlaubt.includes(a.kategorie),
        `${c.name}/${a.anwendung}: Kategorie außerhalb des CHECK aus Migration 021`
      );
      assert.notEqual(a.kategorie, "provider", `${c.name}/${a.anwendung}: Provider gehören in c.providers`);
    }
  }
});

test("die Abläufe sind Dokumente mit Markdown-Aufgabenzeilen, nicht mehr Notizen", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    assert.equal(c.runbooks, undefined, `${c.name}: runbooks sind nicht in Dokumente überführt`);
    // Über den Tag, nicht über den Ordner: im Ordner „Abläufe" steht auch reine Prosa.
    const ablaeufe = c.documents.filter((d) => (d.tags || []).includes("Ablauf"));
    assert.ok(ablaeufe.length >= 2, `${c.name}: zu wenige Abläufe`);
    for (const d of ablaeufe) {
      const aufgaben = d.text.match(/^- \[ \] .+$/gm) || [];
      assert.ok(aufgaben.length >= 3, `${c.name}/${d.titel}: zu wenige Aufgabenzeilen`);
      assert.deepEqual(d.tags, ["Ablauf"]);
    }
  }
});

// Migration 021 löscht die Asset-Arten Drucker/MFP, Firewall und Telefonanlage. Ein Demo-Asset
// einer dieser Arten würde den Seed auf einer frisch migrierten Datenbank abbrechen lassen.
test("die Demo-Assets benutzen nur die fünf verbliebenen Arten", () => {
  const erlaubt = new Set(["Domain", "SSL-Zertifikat", "Microsoft-365-Tenant", "Backup-Job", "Wartungsvertrag"]);
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const a of c.assets || []) {
      assert.ok(erlaubt.has(a.typ), `${c.name}/${a.name}: entfallene Asset-Art ${a.typ}`);
    }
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
    for (const p of c.providers) {
      assert.match(p.pw, /^Demo-2026!/, `${c.name}: Provider ohne Demo-Kennzeichnung: ${p.anbieter}`);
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

// Scan-Token je Demo-Gerät (Migration 062): fest abgeleitet, im Muster der Spalte, eindeutig.
test("Demo-Geräte tragen feste, eindeutige Scan-Tokens im Muster der Spalte", () => {
  const seen = new Set();
  let n = 0;
  for (const c of seed.DEMO_CUSTOMERS) {
    const names = [
      ...c.devices.map((d) => ["general", d.name]),
      ...c.racks.flatMap((r) => r.devices.map((d) => ["rack", d.name])),
    ];
    for (const [kind, name] of names) {
      const token = seed.demoScanToken(c.name, name, kind);
      assert.match(token, /^[A-Za-z0-9_-]{22}$/, `${c.name}/${name}`);
      assert.equal(token, seed.demoScanToken(c.name, name, kind), "nicht stabil");
      assert.ok(!seen.has(token), `doppelter Token: ${c.name}/${name}`);
      seen.add(token);
      n++;
    }
  }
  assert.ok(n > 10, "zu wenige Demo-Geräte geprüft");
  assert.equal(seed.totals(seed.DEMO_CUSTOMERS).scan_tokens, n);
  // Gleicher Name bei anderem Kunden oder in der anderen Tabelle gibt einen anderen Token.
  assert.notEqual(seed.demoScanToken("A", "x", "general"), seed.demoScanToken("B", "x", "general"));
  assert.notEqual(seed.demoScanToken("A", "x", "general"), seed.demoScanToken("A", "x", "rack"));
});

test("--dry-run nennt die Scan-Tokens", () => {
  assert.match(runSeed(["--dry-run"]), /Scan-Tokens \(Geräte-Etiketten\)\s+\d+/);
});

const tageBis = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z")) / 86400000);

test("Musterbau: zwei Notebooks mit Garantieende (in 15 und in 200 Tagen), sonst keine Garantie im Seed", () => {
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const mitGarantie = musterbau.devices.filter((d) => d.garantie);
  assert.deepEqual(mitGarantie.map((d) => d.name).sort(), ["NB-HOFFMANN", "NB-SCHMITT"]);
  for (const d of mitGarantie) {
    assert.equal(d.typ, "Notebook");
    assert.match(d.garantie, /^\d{4}-\d{2}-\d{2}$/);
  }
  const tage = Object.fromEntries(mitGarantie.map((d) => [d.name, tageBis(d.garantie)]));
  assert.ok(tage["NB-HOFFMANN"] >= 14 && tage["NB-HOFFMANN"] <= 16, `Garantie in etwa 15 Tagen, ist ${tage["NB-HOFFMANN"]}`);
  assert.ok(tage["NB-SCHMITT"] >= 199 && tage["NB-SCHMITT"] <= 201, `Garantie in etwa 200 Tagen, ist ${tage["NB-SCHMITT"]}`);
});

// Nachziehen bei Demo-Kunden, die es schon vor der Fristart Garantie gab (der Erst-Seed setzt die
// Garantie nur bei neu angelegten Kunden). Attrappe statt Datenbank: die CI läuft ohne Postgres.
function fakePool({ own = [{ id: 7 }], existing = {} } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM customers c/.test(sql)) return { rows: own };
      if (/^\s*UPDATE general_devices/.test(sql)) {
        const [, name] = params;
        if (existing[name]) return { rowCount: 0 };
        existing[name] = params[2];
        return { rowCount: 1 };
      }
      throw new Error(`unerwartete Abfrage: ${sql}`);
    },
  };
}

test("Garantie nachziehen: füllt nur leere Werte der Seed-Geräte, nie ein vorhandenes Datum", async () => {
  const targets = seed.warrantyTargets(seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH"));
  assert.deepEqual(targets.map((t) => t.name).sort(), ["NB-HOFFMANN", "NB-SCHMITT"]);
  const pool = fakePool({ existing: { "NB-HOFFMANN": "2027-01-01" } });
  const logged = [];
  const orig = console.log;
  console.log = (m) => logged.push(m);
  try {
    await seed.runWarranty(pool);
  } finally {
    console.log = orig;
  }
  const updates = pool.calls.filter((c) => /^\s*UPDATE general_devices/.test(c.sql));
  assert.equal(updates.length, 2);
  for (const u of updates) {
    assert.match(u.sql, /COALESCE\(warranty_until, ''\) = ''/, "überschreibt nie ein vorhandenes Datum");
    assert.match(u.sql, /customer_id = \$1 AND name = \$2/);
  }
  assert.equal(pool.calls[0].params[1], seed.ACTOR);
  assert.ok(logged.some((m) => /1 Gerät/.test(m)), logged.join(" | "));
  // Zweiter Lauf: nichts mehr zu tun, nichts geändert.
  const second = fakePool({ existing: { "NB-HOFFMANN": "x", "NB-SCHMITT": "y" } });
  console.log = () => {};
  try {
    await seed.runWarranty(second);
  } finally {
    console.log = orig;
  }
  assert.ok(second.calls.filter((c) => /^\s*UPDATE/.test(c.sql)).every((c) => c.sql.includes("COALESCE")));
});

test("Garantie nachziehen: ein Kunde, den dieser Seed nicht angelegt hat, bleibt unberührt", async () => {
  const pool = fakePool({ own: [] });
  const orig = console.log;
  console.log = () => {};
  try {
    await seed.runWarranty(pool);
  } finally {
    console.log = orig;
  }
  assert.equal(pool.calls.filter((c) => /UPDATE/.test(c.sql)).length, 0);
  const sel = pool.calls.find((c) => /FROM customers c/.test(c.sql));
  assert.match(sel.sql, /a\.actor = \$2/, "Kunde muss vom Seed selbst angelegt sein");
  assert.match(sel.sql, /deleted_at IS NULL/);
});
