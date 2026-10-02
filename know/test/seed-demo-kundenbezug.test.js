// Kundenbezug des Druckerbeispiels im know-Demo-Seed (Live-Check 2026-10-02): der Eintrag „Drucker
// druckt nicht mehr …“ gehört zu Musterbau GmbH (Sichtbarkeit „kunde“, customer_central_id aus dem
// Kundenstamm, nicht fürs Portal freigegeben), damit die Kundenansicht in der Vorführung einen Eintrag
// zeigt. Neu angelegt und für den schon vorhandenen Demo-Eintrag nachgezogen, idempotent.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { buildDemoEntries, runSeed, linkExisting } = require("../seed-demo");

const PRINTER = "Drucker druckt nicht mehr (Druckaufträge stapeln sich)";
const DEMO_CUSTOMER = "Musterbau GmbH";
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";

// Zustandsbehafteter Fake-Pool: bildet die Bedingungen des UPDATE nach (Titel, vom Seed angelegt,
// unveränderter allgemeiner Eintrag ODER Kundeneintrag ohne Kennung, nicht fürs Portal freigegeben).
function statefulPool(rows = []) {
  const state = { rows, updates: 0 };
  return {
    state,
    async query(sql, params) {
      if (sql.includes("SELECT 1 FROM entries")) {
        return { rows: state.rows.some((r) => r.title.toLowerCase() === String(params[0]).toLowerCase()) ? [{}] : [] };
      }
      if (sql.includes("INSERT INTO entries")) {
        state.rows.push({ title: params[0], created_by: params[6], visibility: params[7], customer: params[8], customer_central_id: params[10], portal_visible: params[11] });
        return { rows: [] };
      }
      if (/^\s*UPDATE entries/.test(sql)) {
        const [title, customer, central, by] = params;
        let n = 0;
        for (const r of state.rows) {
          const open = (r.visibility === "intern" && !r.customer) || (r.visibility === "kunde" && r.customer === customer && !r.customer_central_id);
          if (r.title.toLowerCase() === title.toLowerCase() && r.created_by === by && open && !r.portal_visible) {
            Object.assign(r, { visibility: "kunde", customer, customer_central_id: central });
            n++;
          }
        }
        state.updates += n;
        return { rowCount: n, rows: [] };
      }
      throw new Error(`unerwartete Query im Fake-Pool: ${sql}`);
    },
  };
}
const found = async (name) => (name === DEMO_CUSTOMER ? CENTRAL : null);
const row = (pool, title) => pool.state.rows.find((r) => r.title === title);
const shape = (r) => ({ v: r.visibility, c: r.customer, id: r.customer_central_id, portal: r.portal_visible });
const OLD_PRINTER = { title: PRINTER, created_by: "seed-demo", visibility: "intern", customer: "", customer_central_id: null, portal_visible: false };

test("Kundenbezug: neuer Eintrag mit Kennung aus dem Kundenstamm, Sichtbarkeit kunde, nicht fürs Portal freigegeben", async () => {
  const pool = statefulPool();
  const result = await runSeed(pool, { dryRun: false, centralIdOf: found });
  assert.equal(result.created, buildDemoEntries().length);
  assert.deepEqual(shape(row(pool, PRINTER)), { v: "kunde", c: DEMO_CUSTOMER, id: CENTRAL, portal: false });
  assert.deepEqual(shape(row(pool, "Outlook startet nicht mehr")), { v: "intern", c: "", id: null, portal: false });
});

test("Kundenbezug: der bestehende Demo-Eintrag (allgemein, ohne Kunde) wird einmal verknüpft, ein zweiter Lauf ändert nichts", async () => {
  const pool = statefulPool([{ ...OLD_PRINTER }]);
  const first = await runSeed(pool, { dryRun: false, centralIdOf: found });
  assert.equal(first.linked, 1);
  assert.equal(first.created, buildDemoEntries().length - 1);
  assert.deepEqual(shape(row(pool, PRINTER)), { v: "kunde", c: DEMO_CUSTOMER, id: CENTRAL, portal: false });
  const second = await runSeed(pool, { dryRun: false, centralIdOf: found });
  assert.equal(second.created, 0);
  assert.equal(second.linked, 0);
  assert.equal(pool.state.updates, 1, "nur der erste Lauf hat geschrieben");
});

test("Kundenbezug: ohne Treffer im Kundenstamm (nicht erreichbar oder Kunde fehlt) bleibt der Eintrag allgemein und wird beim nächsten Lauf verknüpft", async () => {
  const pool = statefulPool([{ ...OLD_PRINTER }]);
  const none = await runSeed(pool, { dryRun: false, centralIdOf: async () => null });
  assert.equal(none.linked, 0);
  assert.deepEqual(shape(row(pool, PRINTER)), { v: "intern", c: "", id: null, portal: false });
  assert.deepEqual(none.unresolved, [DEMO_CUSTOMER]);
  // Ein NEUER Eintrag ohne Treffer wird allgemein angelegt statt mit einem Kunden, den es nicht gibt.
  const fresh = statefulPool();
  await runSeed(fresh, { dryRun: false, centralIdOf: async () => null });
  assert.deepEqual(shape(row(fresh, PRINTER)), { v: "intern", c: "", id: null, portal: false });
  // Ein Fehler der Suche zählt als „nicht erreichbar“, nicht als Absturz.
  const failing = statefulPool();
  const bad = await runSeed(failing, { dryRun: false, centralIdOf: async () => { throw new Error("Kundenstamm antwortet nicht"); } });
  assert.equal(bad.created, buildDemoEntries().length);
  assert.equal(row(failing, PRINTER).visibility, "intern");
  // Später erreichbar: derselbe Lauf verknüpft den vorhandenen Eintrag.
  const later = await runSeed(pool, { dryRun: false, centralIdOf: found });
  assert.equal(later.linked, 1);
  assert.equal(row(pool, PRINTER).customer_central_id, CENTRAL);
});

test("Kundenbezug: ein Kundeneintrag ohne Kennung bekommt sie nachgetragen; Handänderungen bleiben unberührt", async () => {
  const noId = statefulPool([{ ...OLD_PRINTER, visibility: "kunde", customer: DEMO_CUSTOMER }]);
  assert.equal((await runSeed(noId, { dryRun: false, centralIdOf: found })).linked, 1);
  assert.equal(row(noId, PRINTER).customer_central_id, CENTRAL);
  // Von Hand verändert, fürs Portal freigegeben oder nicht vom Seed angelegt: nichts geschieht.
  const kept = [
    { ...OLD_PRINTER, visibility: "alle" },
    { ...OLD_PRINTER, visibility: "kunde", customer: "Bäckerei Huber" },
    { ...OLD_PRINTER, portal_visible: true },
    { ...OLD_PRINTER, created_by: "m.muster" },
  ];
  for (const r of kept) {
    const pool = statefulPool([{ ...r }]);
    assert.equal((await runSeed(pool, { dryRun: false, centralIdOf: found })).linked, 0, JSON.stringify(r));
    assert.deepEqual(pool.state.rows[0], r);
  }
});

test("linkExisting: UPDATE nur für vom Seed angelegte, unveränderte oder kennungslose Einträge, nie fürs Portal freigegebene", async () => {
  let seen = null;
  const pool = { query: async (sql, params) => { seen = { sql, params }; return { rowCount: 1 }; } };
  const n = await linkExisting(pool, buildDemoEntries().find((e) => e.title === PRINTER), CENTRAL);
  assert.equal(n, 1);
  assert.match(seen.sql, /created_by = \$4/);
  assert.match(seen.sql, /visibility = 'intern'/);
  assert.match(seen.sql, /customer_central_id IS NULL/);
  assert.match(seen.sql, /NOT portal_visible/);
  assert.deepEqual(seen.params, [PRINTER, DEMO_CUSTOMER, CENTRAL, "seed-demo"]);
});

test("--dry-run bleibt ohne Datenbank und Kundenstamm und nennt den Kundenbezug in der Titelliste", async () => {
  const result = await runSeed(null, { dryRun: true });
  assert.equal(result.dryRun, true);
  assert.ok(result.titles.includes(PRINTER));
  const out = execFileSync(process.execPath, [path.join(__dirname, "..", "seed-demo.js"), "--dry-run"], { encoding: "utf8" });
  assert.ok(out.includes(`${PRINTER} (Kunde: ${DEMO_CUSTOMER})`), out);
});
