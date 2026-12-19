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

test("--dry-run nennt den Demo-Schrank vorn/hinten mit Geräten und Kabeln, direkt unter der Summe", () => {
  const out = runSeed(["--dry-run"]);
  const sc = seed.DEMO_SCHRANK;
  assert.ok(out.includes(`Schrank "${sc.name}" mit ${sc.devices.length} Geräten`), "Name und Gerätezahl des Demo-Schranks");
  assert.ok(out.includes(`${sc.connections.length} Kabeln`));
  assert.ok(out.indexOf("Gesamt:") < out.indexOf(sc.name), "steht nach der Summe der Kunden");
  assert.equal(out.split(sc.name).length - 1, 1, "genau einmal genannt");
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

test("Musterbau: zwei Notebooks mit Garantieende (in 15 und in 60 Tagen), beide im Standardzeitraum von 90 Tagen, sonst keine Garantie im Seed", () => {
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const mitGarantie = musterbau.devices.filter((d) => d.garantie);
  assert.deepEqual(mitGarantie.map((d) => d.name).sort(), ["NB-HOFFMANN", "NB-SCHMITT"]);
  for (const d of mitGarantie) {
    assert.equal(d.typ, "Notebook");
    assert.match(d.garantie, /^\d{4}-\d{2}-\d{2}$/);
  }
  const tage = Object.fromEntries(mitGarantie.map((d) => [d.name, tageBis(d.garantie)]));
  assert.ok(tage["NB-HOFFMANN"] >= 14 && tage["NB-HOFFMANN"] <= 16, `Garantie in etwa 15 Tagen, ist ${tage["NB-HOFFMANN"]}`);
  assert.ok(tage["NB-SCHMITT"] >= 59 && tage["NB-SCHMITT"] <= 61, `Garantie in etwa 60 Tagen, ist ${tage["NB-SCHMITT"]}`);
  for (const [name, t] of Object.entries(tage)) assert.ok(t > 0 && t <= 90, `${name}: im Standardzeitraum der Fristen-Zentrale (90 Tage), ist ${t}`);
});

// Nachziehen bei Demo-Kunden, die es schon vor der Fristart Garantie gab (der Erst-Seed setzt die
// Garantie nur bei neu angelegten Kunden). Attrappe statt Datenbank: die CI läuft ohne Postgres.
// `warranty`: Name → aktuelles warranty_until der Geräte des Kunden (leer = nichts gesetzt).
function fakePool({ own = [{ id: 7 }], warranty = {} } = {}) {
  const calls = [];
  const ids = Object.fromEntries(Object.keys(warranty).map((n, i) => [n, 100 + i]));
  return {
    calls,
    warranty,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM customers c/.test(sql)) return { rows: own };
      if (/^\s*SELECT id, warranty_until FROM general_devices/.test(sql)) {
        const name = params[1];
        return { rows: name in warranty ? [{ id: ids[name], warranty_until: warranty[name] }] : [] };
      }
      if (/^\s*UPDATE general_devices/.test(sql)) {
        const [id, date, expected] = params;
        const name = Object.keys(ids).find((n) => ids[n] === id);
        if (!name || String(warranty[name] || "") !== expected) return { rowCount: 0 };
        warranty[name] = date;
        return { rowCount: 1 };
      }
      throw new Error(`unerwartete Abfrage: ${sql}`);
    },
  };
}
const isoIn = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
async function runQuiet(pool) {
  const logged = [];
  const orig = console.log;
  console.log = (m) => logged.push(m);
  try {
    await seed.runWarranty(pool);
  } finally {
    console.log = orig;
  }
  return logged;
}

test("Garantie nachziehen: Ziele tragen das Fenster des alten Seed-Werts nur dort, wo sich der Sollwert geändert hat", () => {
  const targets = seed.warrantyTargets(seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH"));
  assert.deepEqual(targets.map((t) => t.name).sort(), ["NB-HOFFMANN", "NB-SCHMITT"]);
  const schmitt = targets.find((t) => t.name === "NB-SCHMITT");
  const hoffmann = targets.find((t) => t.name === "NB-HOFFMANN");
  assert.equal(hoffmann.staleUntil, null, "NB-HOFFMANN war nie anders: nur leere Werte füllen");
  assert.ok(Math.abs(tageBis(schmitt.staleAfter) - 90) <= 1, "alt = hinter dem Standardzeitraum");
  assert.ok(Math.abs(tageBis(schmitt.staleUntil) - 201) <= 1, "alt = höchstens der frühere Sollwert von 200 Tagen");
});

test("Garantie nachziehen: füllt leere Werte, zieht den alten Wert von NB-SCHMITT (200 Tage) auf 60 Tage, nie ein anderes Datum", async () => {
  const pool = fakePool({ warranty: { "NB-HOFFMANN": "2027-01-01", "NB-SCHMITT": isoIn(193) } });
  const logged = await runQuiet(pool);
  assert.equal(pool.warranty["NB-HOFFMANN"], "2027-01-01", "ein von Hand gepflegtes Datum bleibt");
  assert.equal(pool.warranty["NB-SCHMITT"], isoIn(60), "der alte Seed-Wert wird auf den neuen gezogen");
  assert.ok(logged.some((m) => /1 Gerät/.test(m)), logged.join(" | "));
  assert.equal(pool.calls[0].params[1], seed.ACTOR);
  for (const u of pool.calls.filter((c) => /^\s*UPDATE general_devices/.test(c.sql))) {
    assert.match(u.sql, /WHERE id = \$1 AND COALESCE\(warranty_until, ''\) = \$3/, "schreibt nur, wenn der gelesene Wert noch steht");
  }
  // Leere Werte werden gefüllt.
  const empty = fakePool({ warranty: { "NB-HOFFMANN": "", "NB-SCHMITT": null } });
  await runQuiet(empty);
  assert.equal(empty.warranty["NB-HOFFMANN"], isoIn(15));
  assert.equal(empty.warranty["NB-SCHMITT"], isoIn(60));
});

test("Garantie nachziehen: zweiter Lauf ändert nichts, Handwerte außerhalb des alten Fensters und Freitext bleiben", async () => {
  const pool = fakePool({ warranty: { "NB-HOFFMANN": isoIn(15), "NB-SCHMITT": isoIn(60) } });
  await runQuiet(pool);
  assert.deepEqual(pool.warranty, { "NB-HOFFMANN": isoIn(15), "NB-SCHMITT": isoIn(60) });
  assert.equal(pool.calls.filter((c) => /^\s*UPDATE/.test(c.sql)).length, 0, "nichts zu schreiben");
  for (const manual of [isoIn(30), isoIn(89), isoIn(260), "2031-05-01", "bis Ende 2027", "unbekannt"]) {
    const keep = fakePool({ warranty: { "NB-HOFFMANN": isoIn(15), "NB-SCHMITT": manual } });
    await runQuiet(keep);
    assert.equal(keep.warranty["NB-SCHMITT"], manual, `${manual} bleibt`);
  }
  // Die Grenzen des alten Fensters: knapp hinter 90 Tagen wird gezogen, auch der volle frühere Wert (200 Tage).
  for (const old of [isoIn(91), isoIn(150), isoIn(200)]) {
    const move = fakePool({ warranty: { "NB-HOFFMANN": isoIn(15), "NB-SCHMITT": old } });
    await runQuiet(move);
    assert.equal(move.warranty["NB-SCHMITT"], isoIn(60), `${old} wird gezogen`);
  }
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

test("Demo-Schrank vorn/hinten: Plätze, Ports und Kabelzwecke halten die Regeln der Route ein", () => {
  const M = require("./public/racks-model.js");
  const r = seed.DEMO_SCHRANK;
  const devices = r.devices.map((d, i) => ({ ...d, id: i + 1 }));
  for (const d of devices) {
    assert.equal(M.slotConflict(d, devices, r.depth_mm), null, `${d.name} kollidiert`);
    assert.ok(d.position_u >= 1 && d.position_u + d.height_u - 1 <= r.height_u, `${d.name} ragt hinaus`);
    assert.ok(!M.deviceExtrasFrom(d).error, `${d.name}: ${M.deviceExtrasFrom(d).error}`);
  }
  assert.ok(devices.some((d) => d.mount_side === "rear") && devices.some((d) => d.mount_side === "front"));
  // Bibliotheksmodelle (Stufe 2): jedes Gerät hat ein bekanntes Modell, und seine Ports passen hinein.
  const LIB = require("./public/racks-library.js");
  for (const d of r.devices) {
    assert.ok(LIB.findModel(d.library_model), `${d.name}: Modell ${d.library_model}`);
    const ports = seed.demoSchrankPorts(d).map((p, i) => ({ id: i + 1, ...p }));
    const layout = LIB.portPositions({ ...d, id: 1, ports });
    assert.equal(layout.source, "library", `${d.name}: Ports passen nicht ins Modell`);
  }
  const kinds = new Map();
  for (const d of r.devices) for (const p of seed.demoSchrankPorts(d)) kinds.set(`${d.name}#${p.port_number}`, p.kind);
  const used = new Set();
  for (const c of r.connections) {
    const ka = kinds.get(c.a.join("#"));
    const kb = kinds.get(c.b.join("#"));
    assert.ok(ka && kb, `Port fehlt: ${c.a.join(" ")} / ${c.b.join(" ")}`);
    for (const k of [c.a.join("#"), c.b.join("#")]) {
      assert.ok(!used.has(k), `Port doppelt belegt: ${k}`);
      used.add(k);
    }
    const ex = M.connectionExtrasFrom(c, {}, [ka, kb]);
    assert.ok(!ex.error, `${c.a.join(" ")}: ${ex.error}`);
  }
  const purposes = new Set(r.connections.map((c) => M.effectivePurpose(c)));
  for (const p of ["daten", "uplink", "management", "storage", "strom_a", "strom_b"]) assert.ok(purposes.has(p), `Zweck ${p} fehlt`);
  const s = M.powerSummary(devices.map((d) => ({ ...d, ports: [] })), []);
  assert.equal(s.withoutPower, 1, "NAS-02 bewusst ohne Leistung (zeigt „ohne Angabe“)");
});
