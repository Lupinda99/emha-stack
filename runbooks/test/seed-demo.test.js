const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-seed-"));

const { getDb } = require("../lib/db");
const { run, DEMO_CUSTOMERS, DEMO_USERS, demoTemplates, demoRuns } = require("../seed-demo");
const { isOverdue } = require("../lib/progress");

const TEMPLATE_COUNT = demoTemplates().length;
const RUN_COUNT = demoRuns(Date.now()).length;

test("Vorlagen haben die geforderte Schrittzahl und gültige Schritte", () => {
  const byName = Object.fromEntries(demoTemplates().map((t) => [t.name, t.steps.length]));
  assert.deepEqual(byName, {
    "Mitarbeiter-Onboarding": 12,
    "Mitarbeiter-Offboarding": 10,
    "Neukunden-Aufnahme": 9,
    "Monatliche Serverwartung": 8,
    "Notfallübung Ransomware": 7,
  });
  for (const t of demoTemplates()) for (const s of t.steps) assert.ok(s.title.length > 0 && s.title.length <= 200);
});

test("--dry-run zählt, schreibt aber nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.equal(summary.templatesCreated, TEMPLATE_COUNT);
  assert.equal(summary.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(summary.usersCreated, DEMO_USERS.length);
  assert.equal(summary.runsCreated, RUN_COUNT);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM templates").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs").get().n, 0);
});

test("erster Lauf legt alles an, zweiter Lauf ist ein No-op", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.templatesCreated, TEMPLATE_COUNT);
  assert.equal(first.customersCreated, DEMO_CUSTOMERS.length);
  assert.equal(first.runsCreated, RUN_COUNT);

  const runs = db.prepare("SELECT * FROM runs").all();
  assert.equal(runs.length, RUN_COUNT);
  const statuses = runs.map((r) => r.status).sort();
  assert.deepEqual(statuses, ["abgebrochen", "erledigt", "in_arbeit", "in_arbeit", "offen", "offen"]);
  assert.equal(runs.filter((r) => isOverdue(r)).length, 1, "genau ein überfälliger Durchlauf");

  const done = runs.find((r) => r.status === "erledigt");
  assert.ok(done.completed_at > 0);
  const doneSteps = db.prepare("SELECT * FROM run_steps WHERE run_id = ?").all(done.id);
  assert.ok(doneSteps.every((s) => s.done || s.skipped), "erledigter Durchlauf hat vollständigen Nachweis");
  assert.ok(doneSteps.every((s) => s.done_by && s.done_at), "jeder Schritt hat Wer und Wann");
  const skipped = doneSteps.find((s) => s.skipped);
  assert.ok(skipped.skip_reason.length >= 5);

  // Jeder Durchlauf hat so viele Schritte wie seine Vorlage.
  for (const r of runs) {
    const t = db.prepare("SELECT steps_json FROM templates WHERE id = ?").get(r.template_id);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM run_steps WHERE run_id = ?").get(r.id).n, JSON.parse(t.steps_json).length);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM template_versions").get().n, TEMPLATE_COUNT);

  const before = {
    t: db.prepare("SELECT COUNT(*) AS n FROM templates").get().n,
    c: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    r: db.prepare("SELECT COUNT(*) AS n FROM runs").get().n,
    s: db.prepare("SELECT COUNT(*) AS n FROM run_steps").get().n,
  };
  const second = run();
  assert.equal(second.templatesCreated, 0);
  assert.equal(second.templatesExisting, TEMPLATE_COUNT);
  assert.equal(second.customersCreated, 0);
  assert.equal(second.runsCreated, 0);
  assert.equal(second.runsExisting, RUN_COUNT);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM templates").get().n, before.t);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers").get().n, before.c);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs").get().n, before.r);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM run_steps").get().n, before.s);
});

test("Teilzustand: fehlender Kunde und fehlender Durchlauf werden nachgelegt, der Rest bleibt", () => {
  const db = getDb();
  const gone = demoRuns(Date.now())[3]; // Serverwartung bei Musterbau — hängt am gelöschten Kunden
  db.prepare("DELETE FROM runs WHERE title = ?").run(gone.title);
  db.prepare("DELETE FROM customers WHERE name = ?").run(DEMO_CUSTOMERS[0]);
  const before = db.prepare("SELECT COUNT(*) AS n FROM templates").get().n;

  const third = run();
  assert.equal(third.templatesCreated, 0);
  assert.equal(third.customersCreated, 1);
  assert.equal(third.customersExisting, DEMO_CUSTOMERS.length - 1);
  assert.equal(third.runsCreated, 1);
  assert.equal(third.runsExisting, RUN_COUNT - 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM templates").get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM runs").get().n, RUN_COUNT);
  const recreated = db.prepare("SELECT r.*, c.name AS customer_name FROM runs r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.title = ?").get(gone.title);
  assert.equal(recreated.customer_name, gone.customer, "neuer Durchlauf hängt am neu angelegten Kunden");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM run_steps WHERE run_id = ?").get(recreated.id).n, demoTemplates().find((t) => t.name === gone.template).steps.length);
});
