// Die Modultabelle (lib/console/modules.js) ist die zweite Fassung derselben Wahrheit wie
// `authentik/blueprints/access-control.yaml`. Driftet sie, entscheidet die Console über Rechte
// nach einem Stand, den Authentik längst nicht mehr hat — deshalb dieser Abgleich.
//
// Gelesen wird per Regex, nicht mit einem YAML-Paket: die Datei hat eine feste, flache Form und
// eine Abhängigkeit für einen Test wäre der schlechtere Tausch (dieselbe Mechanik wie in
// client-copies.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { MODULES, bySlug, isAllowed, listModules, moduleUrl, allowedWithCapability, allowedSlugs, GROUPS } = require("../lib/console/modules");

const BLUEPRINT = path.join(__dirname, "..", "..", "authentik", "blueprints", "access-control.yaml");

// Liefert { slug: { policyId, expression } } aus dem Blueprint.
function parseBlueprint(text) {
  const policies = new Map(); // policyId -> expression
  const bindings = new Map(); // slug -> policyId

  // Blöcke beginnen mit "  - model: …" in der ersten Spalte der Einrückung.
  for (const block of text.split(/\n  - model: /).slice(1)) {
    const model = block.split("\n")[0].trim();
    if (model === "authentik_policies_expression.expressionpolicy") {
      const id = (block.match(/^\s*id:\s*(\S+)/m) || [])[1];
      const expr = (block.match(/expression:\s*\|\s*\n([\s\S]*?)(?:\n\s*\n|$)/) || [])[1] || "";
      if (id) policies.set(id, expr.trim());
    } else if (model === "authentik_policies.policybinding") {
      const slug = (block.match(/target:\s*!Find\s*\[authentik_core\.application,\s*\[slug,\s*([a-z0-9-]+)\]\]/) || [])[1];
      const policyId = (block.match(/policy:\s*!KeyOf\s*(\S+)/) || [])[1];
      if (slug && policyId) bindings.set(slug, policyId);
    }
  }

  const out = new Map();
  for (const [slug, policyId] of bindings) out.set(slug, { policyId, expression: policies.get(policyId) || "" });
  return out;
}

test("Jede Application aus dem Blueprint steht mit derselben Gruppe und Policy in modules.js", (t) => {
  if (!fs.existsSync(BLUEPRINT)) {
    t.skip("Repo liegt nicht daneben (Image-Kontext) — Blueprint nicht lesbar");
    return;
  }
  const parsed = parseBlueprint(fs.readFileSync(BLUEPRINT, "utf8"));
  assert.ok(parsed.size >= 15, `Blueprint-Parser hat nur ${parsed.size} Anwendungen gefunden — Regex prüfen`);

  for (const [slug, info] of parsed) {
    const mod = bySlug(slug);
    assert.ok(mod, `Application "${slug}" steht im Blueprint, aber nicht in lib/console/modules.js`);
    assert.ok(info.expression, `Application "${slug}": Policy-Ausdruck nicht gefunden`);

    const open = /^return True$/m.test(info.expression);
    const bypass = /is_superuser/.test(info.expression);
    assert.ok(open || bypass, `Application "${slug}": Policy ist weder "return True" noch Superuser-Bypass — Bauregel 2`);
    assert.equal(mod.policy, open ? "open" : "group", `Application "${slug}": Policy-Art weicht ab`);

    if (!open) {
      const group = (info.expression.match(/name="([^"]+)"/) || [])[1];
      assert.equal(mod.authGroup, group, `Application "${slug}": Gruppe weicht ab`);
    }
  }
});

test("Die Tabelle selbst ist in sich stimmig", () => {
  const slugs = MODULES.map((m) => m.slug);
  assert.equal(new Set(slugs).size, slugs.length, "doppelter Slug");
  for (const m of MODULES) {
    assert.ok(GROUPS.includes(m.group), `${m.slug}: unbekannte Gruppe ${m.group}`);
    assert.ok(m.label && m.label.length < 40, `${m.slug}: Label fehlt`);
    if (m.policy === "group") assert.ok(m.authGroup, `${m.slug}: Policy "group" ohne Gruppe`);
    for (const c of m.capabilities) assert.ok(["summary", "attention", "search"].includes(c), `${m.slug}: unbekannte Fähigkeit ${c}`);
  }
  assert.deepEqual(
    MODULES.filter((m) => m.group === "kunden").map((m) => m.slug),
    ["customers", "doku"]
  );
});

test("Adressen entstehen aus der Umgebung, nie aus einem festen Hostnamen", () => {
  const env = { DOMAIN: "beispiel.test" };
  assert.equal(moduleUrl("tickets", env), "https://tickets.beispiel.test");
  assert.equal(moduleUrl("dashboard", env), "https://beispiel.test");
  assert.equal(moduleUrl("doku", { PUBLIC_BASE_URL: "https://customers.abgeleitet.test" }), "https://doku.abgeleitet.test");
});

test("Rechte: admins sieht alles, offene Module jeder, sonst entscheidet tool-<slug>", () => {
  const admin = ["admins"];
  const azubi = ["tool-lookup"];
  assert.ok(isAllowed(bySlug("doku"), admin));
  assert.ok(!isAllowed(bySlug("doku"), azubi));
  assert.ok(isAllowed(bySlug("tickets"), azubi), "tickets hat Policy return True");
  assert.ok(isAllowed(bySlug("lookup"), azubi));
  assert.ok(isAllowed(bySlug("profile"), []));
  assert.ok(!isAllowed(bySlug("know"), []));

  const nav = listModules(azubi, { DOMAIN: "x.test" });
  assert.equal(nav.find((m) => m.slug === "doku").allowed, false);
  assert.equal(nav.find((m) => m.slug === "tickets").allowed, true);
});

test("Nicht berechtigte Module tauchen im Fan-out gar nicht erst auf", () => {
  const azubi = ["tool-lookup"];
  const slugs = allowedWithCapability("search", azubi).map((m) => m.slug);
  assert.ok(!slugs.includes("doku"), "doku ist ohne tool-doku nicht dabei");
  assert.ok(!slugs.includes("know"));
  assert.ok(slugs.includes("tickets"));
  assert.ok(!slugs.includes("customers"), "der Kundenstamm fragt sich nicht selbst über das Netz");
  assert.ok(allowedSlugs(["admins"]).length === MODULES.length);
});
