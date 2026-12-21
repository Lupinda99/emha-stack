#!/usr/bin/env node
// Abgleich: vorhandene Schrankgeräte und Gerätevorlagen an die aktuelle Modellbibliothek angleichen.
// Regeln und Planung: lib/rack-resync.js. Im Container: `node scripts/racks-resync.js` (Probelauf).
"use strict";

const path = require("path");
const fs = require("fs");

const HELP = `Abgleich Schrankgeräte ↔ Modellbibliothek

  node scripts/racks-resync.js                    Probelauf (Vorgabe): zeigt, was sich ändern würde, schreibt nichts
  node scripts/racks-resync.js --apply            Änderungen schreiben (je Gerät eine Transaktion unter Sperre)
  Optionen:
    --customer <id>                 nur die Schränke dieses Kunden (Vorlagen werden dann übersprungen)
    --assign <geräte-id>=<modell>   Gerät ohne Modell ausdrücklich zuordnen (mehrfach möglich)
    --assign-template <id>=<modell> Gerätevorlage ausdrücklich zuordnen (mehrfach möglich)
    --baseline <datei>              Grundstand (alte Modellwerte), Vorgabe scripts/racks-resync-baseline.json
    --write-baseline <datei>        Grundstand aus der Bibliothek schreiben (vor einer Bibliotheksänderung), ohne DB
    --library <ordner>              mit --write-baseline: racks-library.js aus diesem Ordner statt public/
    --dry-run                       Probelauf (Vorgabe)
    --help                          diese Hilfe

Regeln: fehlende Anschlüsse anlegen, Art berichtigen, Vorlagen-Beschriftungen ersetzen (eigene bleiben), überzählige
Anschlüsse nur ohne Kabel/Dose entfernen (sonst „Handarbeit“), Portzahlen/Tiefe/Leistung nur nachziehen, wenn sie noch
dem alten Modellwert bzw. der Tabellenvorgabe entsprechen. Höhe, Name, Position, Seite nie. Geräte ohne Modell nur bei
eindeutigem generischen Treffer, Herstellermodelle nur als Vorschlag oder per --assign.
Umgebung (wie server.js): PGHOST, PGUSER, PGPASSWORD, PGDATABASE.`;

function parseArgs(argv) {
  const o = { apply: false, customer: null, assign: new Map(), assignTemplate: new Map(), baseline: null, writeBaseline: null, library: null, help: false };
  const pair = (s, flag) => {
    const m = /^(\d+)=([a-z0-9][a-z0-9-]{0,63})$/.exec(String(s || ""));
    if (!m) throw new Error(`${flag} erwartet <id>=<modell>, nicht „${s || ""}“`);
    return [parseInt(m[1], 10), m[2]];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--apply") o.apply = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--customer") {
      const v = parseInt(argv[++i], 10);
      if (!Number.isInteger(v) || v <= 0) throw new Error("--customer erwartet eine Kunden-ID");
      o.customer = v;
    } else if (a === "--assign") { const [k, v] = pair(argv[++i], a); o.assign.set(k, v); }
    else if (a === "--assign-template") { const [k, v] = pair(argv[++i], a); o.assignTemplate.set(k, v); }
    else if (a === "--baseline") o.baseline = argv[++i];
    else if (a === "--write-baseline") o.writeBaseline = argv[++i];
    else if (a === "--library") o.library = argv[++i];
    else throw new Error(`Unbekannte Option „${a}“ (siehe --help)`);
  }
  if (o.apply && o.dryRun) throw new Error("--apply und --dry-run schließen sich aus");
  return o;
}

const R = require("../lib/rack-resync");
const LIB = require("../public/racks-library");
const DEFAULT_BASELINE = path.join(__dirname, "racks-resync-baseline.json");

function loadBaseline(file) {
  const f = file || DEFAULT_BASELINE;
  if (!fs.existsSync(f)) {
    if (file) throw new Error(`Grundstand ${file} nicht gefunden`);
    return { source: "", models: {} };
  }
  return JSON.parse(fs.readFileSync(f, "utf8"));
}

// --- Ausgabe ----------------------------------------------------------------------------------------
function pad(s, n) {
  s = String(s);
  return s.length >= n ? s.slice(0, n - 1) + "…" : s + " ".repeat(n - s.length);
}
function line(out, id, name, model, result) {
  out.push(`    ${pad(`#${id}`, 7)} ${pad(name, 32)} ${pad(model || "–", 34)} ${result}`);
}

// Ein Gerät: Ziel bestimmen (Modell, Zuordnung, Treffer), planen, ggf. schreiben. Rückgabe Ergebnis für die Summen.
function deviceTarget(device, opts, baseline, rackDevices) {
  const explicit = opts.assign.get(device.id);
  const onShelf = device.shelf_id != null;
  const shelfWithDevices = rackDevices.some((d) => d.shelf_id === device.id);
  if (explicit) {
    const m = LIB.findModel(explicit);
    if (!m) return { problem: `--assign: Modell „${explicit}“ gibt es nicht` };
    if (device.library_model && device.library_model !== explicit) {
      return { problem: `--assign: Gerät hat schon das Modell „${device.library_model}“ – Wechsel bitte in der App (Rückfragen zu Kabeln)` };
    }
    if (m.type !== device.type) return { problem: `--assign: „${m.name}“ ist ein anderer Gerätetyp (${m.type}) als das Gerät (${device.type})` };
    if (onShelf && !LIB.canStandOnShelf(m)) return { problem: `--assign: „${m.name}“ ist kein Tischgerät, das Gerät steht auf einem Fachboden` };
    if (!onShelf && !LIB.canMountInRack(m)) return { problem: `--assign: „${m.name}“ ist ein Tischgerät, das Gerät ist eingebaut` };
    if (shelfWithDevices && !LIB.isShelfModel(m)) return { problem: `--assign: auf dem Gerät stehen Geräte, „${m.name}“ ist kein Fachboden` };
    const old = device.library_model ? baseline.models[device.library_model] || null : null;
    return { model: m, old, assign: !device.library_model, how: "ausdrücklich" };
  }
  if (device.library_model) {
    const m = LIB.findModel(device.library_model);
    if (!m) return { problem: `unbekannter Modell-Schlüssel „${device.library_model}“ – nichts geändert` };
    return { model: m, old: baseline.models[device.library_model] || null, assign: false };
  }
  const hit = R.matchGeneric(device, { onShelf, isShelfWithDevices: shelfWithDevices });
  if (hit.model) return { model: hit.model, old: null, assign: true, how: "eindeutig" };
  const sugg = [...hit.candidates, ...R.suggestModels(device.name, { type: device.type })];
  return { suggest: sugg.map((m) => m.id) };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (opts.writeBaseline) {
    const lib = opts.library ? require(path.resolve(opts.library, "racks-library.js")) : LIB;
    const data = R.baselineFromLibrary(lib, `racks-library ${new Date().toISOString().slice(0, 10)}${opts.library ? ` (${path.basename(path.resolve(opts.library, ".."))})` : ""}`);
    fs.writeFileSync(opts.writeBaseline, JSON.stringify(data, null, 1) + "\n");
    console.log(`Grundstand mit ${Object.keys(data.models).length} Modellen nach ${opts.writeBaseline} geschrieben.`);
    return;
  }
  const baseline = loadBaseline(opts.baseline);
  if (!Object.keys(baseline.models).length) console.log("Hinweis: kein Grundstand geladen – Portzahlen/Tiefe/Leistung folgen nur bei leerem Wert.");

  const { Pool } = require("pg");
  const pool = new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "doku",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "doku",
    max: 2,
  });
  const { logAudit } = require("../lib/audit-log");
  try {
    const totals = await run(pool, logAudit, opts, baseline, console.log);
    process.exitCode = totals.errors ? 1 : 0;
  } finally {
    await pool.end();
  }
}

// Der eigentliche Lauf (auch von racks-resync-db.test.js aufgerufen). print = Zeilenausgabe.
async function run(db, logAudit, opts, baseline, print = () => {}) {
  opts = { apply: false, customer: null, assign: new Map(), assignTemplate: new Map(), ...opts };
  const totals = { devices: 0, changed: 0, manual: 0, suggest: 0, ports_new: 0, ports_del: 0, kind: 0, label: 0, renum: 0, fields: 0, templates: 0, tpl_changed: 0, errors: 0, changes: 0 };
  const out = [];
  out.push(opts.apply ? "Abgleich Modellbibliothek – ANWENDEN" : "Abgleich Modellbibliothek – Probelauf (nichts wird geschrieben)");
  if (baseline.source) out.push(`Grundstand: ${baseline.source}`);

  const { rows: racks } = await db.query(
    `SELECT r.id, r.name, r.customer_id, c.name AS customer_name
       FROM racks r JOIN customers c ON c.id = r.customer_id
      WHERE c.deleted_at IS NULL AND ($1::int IS NULL OR r.customer_id = $1::int)
      ORDER BY lower(c.name), c.id, lower(r.name), r.id`,
    [opts.customer]
  );
  const seenAssign = new Set();
  let lastCustomer = null;
  for (const rack of racks) {
    if (rack.customer_id !== lastCustomer) {
      out.push("", `Kunde #${rack.customer_id} ${rack.customer_name}`);
      lastCustomer = rack.customer_id;
    }
    out.push(`  Schrank #${rack.id} ${rack.name}`);
    const { rows: devs } = await db.query(`SELECT id FROM devices WHERE rack_id = $1 ORDER BY position_u, mount_side, id`, [rack.id]);
    if (!devs.length) out.push("    (keine Geräte)");
    for (const { id } of devs) {
      totals.devices++;
      if (opts.assign.has(id)) seenAssign.add(id);
      const res = await syncDevice(db, logAudit, id, opts, baseline, rack);
      const d = res.device;
      if (res.problem) {
        totals.manual++;
        line(out, id, d.name, d.library_model, `Handarbeit: ${res.problem}`);
        continue;
      }
      if (res.suggest) {
        if (res.suggest.length) totals.suggest++;
        line(out, id, d.name, "", res.suggest.length ? `kein Modell; Vorschlag: ${res.suggest.join(", ")} (--assign ${id}=<modell>)` : "kein Modell, kein eindeutiger Treffer");
        continue;
      }
      const p = res.plan;
      const modelText = res.how ? `${res.model.id} (${res.how})` : res.model.id;
      line(out, id, d.name, modelText, p.changeCount ? `${opts.apply ? "geändert" : "würde ändern"}: ${R.planText(p)}` : "aktuell");
      for (const m of p.manual) out.push(`              ! Handarbeit: ${m}`);
      for (const n of p.notes) out.push(`              · ${n}`);
      if (p.manual.length) totals.manual++;
      if (p.changeCount) {
        totals.changed++;
        totals.changes += p.changeCount;
        totals.ports_new += p.summary.created;
        totals.ports_del += p.summary.deleted;
        totals.kind += p.summary.rekinded;
        totals.label += p.summary.relabeled;
        totals.renum += p.summary.renumbered;
        totals.fields += p.summary.fields;
      }
      if (res.error) {
        totals.errors++;
        out.push(`              ! Fehler: ${res.error} – Gerät unverändert`);
      }
    }
  }
  for (const id of opts.assign.keys()) {
    if (!seenAssign.has(id)) { totals.errors++; out.push(`! --assign ${id}: Gerät nicht gefunden${opts.customer ? " (oder nicht bei diesem Kunden)" : ""}`); }
  }

  // --- Gerätevorlagen (global) ---
  if (opts.customer) {
    out.push("", "Gerätevorlagen: übersprungen (--customer)");
  } else {
    out.push("", "Gerätevorlagen");
    const { rows: tpls } = await db.query(`SELECT * FROM device_templates ORDER BY lower(name), id`);
    for (const tpl of tpls) {
      totals.templates++;
      const res = await syncTemplate(db, logAudit, tpl, opts, baseline);
      if (res.problem) { totals.manual++; line(out, tpl.id, tpl.name, tpl.library_model, `Handarbeit: ${res.problem}`); continue; }
      if (res.suggest) {
        if (res.suggest.length) totals.suggest++;
        line(out, tpl.id, tpl.name, "", res.suggest.length ? `kein Modell; Vorschlag: ${res.suggest.join(", ")} (--assign-template ${tpl.id}=<modell>)` : "kein Modell, kein eindeutiger Treffer");
        continue;
      }
      const p = res.plan;
      const txt = Object.entries(p.fields).map(([k, v]) => (k === "library_model" ? `Modell zugeordnet: ${v}` : `${R.FIELD_NAMES[k] || k} → ${v}`)).join(", ");
      line(out, tpl.id, tpl.name, res.how ? `${res.model.id} (${res.how})` : res.model.id, p.changeCount ? `${opts.apply ? "geändert" : "würde ändern"}: ${txt}` : "aktuell");
      for (const n of p.notes) out.push(`              · ${n}`);
      if (p.changeCount) { totals.tpl_changed++; totals.changes += p.changeCount; }
    }
    for (const id of opts.assignTemplate.keys()) {
      if (!tpls.some((t) => t.id === id)) { totals.errors++; out.push(`! --assign-template ${id}: Vorlage nicht gefunden`); }
    }
  }

  out.push("", "Summe",
    `  Geräte geprüft ${totals.devices} · ${opts.apply ? "geändert" : "zu ändern"} ${totals.changed} · Handarbeit ${totals.manual} · Vorschläge ${totals.suggest}`,
    `  Anschlüsse neu ${totals.ports_new} · entfernt ${totals.ports_del} · Art berichtigt ${totals.kind} · Beschriftung ${totals.label} · umnummeriert ${totals.renum} · Gerätefelder ${totals.fields}`,
    `  Vorlagen geprüft ${totals.templates} · ${opts.apply ? "geändert" : "zu ändern"} ${totals.tpl_changed}`,
    totals.changes === 0 ? "  0 Änderungen" : opts.apply ? `  ${totals.changes} Änderungen geschrieben` : `  ${totals.changes} Änderungen geplant – anwenden mit --apply`);
  if (totals.errors) out.push(`  ${totals.errors} Fehler`);
  for (const l of out) print(l);
  return totals;
}

async function syncDevice(db, logAudit, deviceId, opts, baseline, rack) {
  const state = await R.loadDeviceState(db, deviceId);
  if (!state) return { device: { name: "?" }, problem: "Gerät zwischenzeitlich gelöscht" };
  const tgt = deviceTarget(state.device, opts, baseline, state.rackDevices);
  if (tgt.problem || tgt.suggest) return { device: state.device, ...tgt };
  const planFor = (s) => R.planDevice({
    device: s.device, ports: s.ports, referenced: s.referenced, target: R.modelSpec(tgt.model), old: tgt.old,
    assign: tgt.assign, rack: s.rack, rackDevices: s.rackDevices,
  });
  let plan = planFor(state);
  if (!opts.apply || !plan.changeCount) return { device: state.device, model: tgt.model, how: tgt.how, plan };

  // Anwenden: eine Transaktion je Gerät, Schrank/Gerät/Ports gesperrt, Plan unter der Sperre neu berechnet.
  const client = db.connect ? await db.connect() : db;
  try {
    await client.query("BEGIN");
    const locked = await R.loadDeviceState(client, deviceId, { lock: true });
    if (!locked) throw new Error("Gerät zwischenzeitlich gelöscht");
    plan = planFor(locked);
    if (plan.changeCount) {
      await R.applyDevicePlan(client, deviceId, plan);
      await logAudit(client, {
        customerId: rack.customer_id, customerName: rack.customer_name, entityType: "device", entityName: locked.device.name,
        action: "updated", detail: `${R.ACTOR} (${tgt.model.id}): ${R.planText(plan)}`, actor: R.ACTOR, deviceId,
      }, { emit: false });
    }
    await client.query("COMMIT");
    return { device: locked.device, model: tgt.model, how: tgt.how, plan };
  } catch (err) {
    await client.query("ROLLBACK");
    return { device: state.device, model: tgt.model, how: tgt.how, plan: { ...plan, changeCount: 0 }, error: err.message };
  } finally {
    if (client !== db && client.release) client.release();
  }
}

async function syncTemplate(db, logAudit, tpl, opts, baseline) {
  const explicit = opts.assignTemplate.get(tpl.id);
  let model;
  let old = null;
  let assign = false;
  let how = "";
  if (explicit) {
    model = LIB.findModel(explicit);
    if (!model) return { problem: `--assign-template: Modell „${explicit}“ gibt es nicht` };
    if (tpl.library_model && tpl.library_model !== explicit) return { problem: `--assign-template: Vorlage hat schon das Modell „${tpl.library_model}“` };
    if (model.type !== tpl.type) return { problem: `--assign-template: „${model.name}“ ist ein anderer Gerätetyp (${model.type}) als die Vorlage (${tpl.type})` };
    assign = !tpl.library_model;
    how = "ausdrücklich";
  } else if (tpl.library_model) {
    model = LIB.findModel(tpl.library_model);
    if (!model) return { problem: `unbekannter Modell-Schlüssel „${tpl.library_model}“ – nichts geändert` };
    old = baseline.models[tpl.library_model] || null;
  } else {
    const hit = R.matchGeneric(tpl);
    if (!hit.model) return { suggest: [...hit.candidates, ...R.suggestModels(tpl.name, { type: tpl.type })].map((m) => m.id) };
    model = hit.model;
    assign = true;
    how = "eindeutig";
  }
  const plan = R.planTemplate({ tpl, target: R.modelSpec(model), old, assign });
  if (opts.apply && plan.changeCount) {
    const cols = Object.keys(plan.fields);
    await db.query(`UPDATE device_templates SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`, [tpl.id, ...cols.map((c) => plan.fields[c])]);
    await logAudit(db, {
      entityType: "device_template", entityName: tpl.name, action: "updated", actor: R.ACTOR,
      detail: `${R.ACTOR} (${model.id}): ${cols.map((c) => `${R.FIELD_NAMES[c] || c} → ${plan.fields[c]}`).join(", ")}`,
    }, { emit: false });
  }
  return { model, how, plan };
}

module.exports = { parseArgs, run, HELP };

if (require.main === module) {
  main().catch((err) => {
    console.error("Abgleich fehlgeschlagen:", err.message);
    process.exit(1);
  });
}
