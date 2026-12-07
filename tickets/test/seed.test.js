const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-seed-"));
process.env.INTERNAL_SECRET = "test";

const { run } = require("../seed-demo");
const { getDb } = require("../lib/db");
const { ticketSla } = require("../lib/sla");

function counts(db) {
  return {
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    contracts: db.prepare("SELECT COUNT(*) AS n FROM contracts").get().n,
    tickets: db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n,
    comments: db.prepare("SELECT COUNT(*) AS n FROM ticket_comments").get().n,
    time: db.prepare("SELECT COUNT(*) AS n FROM time_entries").get().n,
    events: db.prepare("SELECT COUNT(*) AS n FROM ticket_events").get().n,
  };
}

// Die Migration legt den Sammelkunden „Unzugeordnet" an (Ziel für E-Mails ohne Zuordnung). Er
// zählt in customers mit, gehört aber nicht zum Seed — deshalb die Grundzahl als Bezug.
const BASE_CUSTOMERS = counts(getDb()).customers;
// Projekte light (Welle 4): zwei zusätzliche Demo-Tickets des Projekts „Serverumzug“ (nach den zwölf Standard-Tickets).
const PROJECT_TICKETS = 2;
// Kundenbericht (P10): Verlaufs-Tickets der Musterbau GmbH im Vormonat (seed-demo.js demoHistoryTickets).
const HISTORY_TICKETS = require("../seed-demo").demoHistoryTickets().length;
// Wiederkehrende Störungen (Paket D2): drei gleichartige Outlook-Tickets und ein Demo-Alarm-Ticket.
const RECURRENCE_TICKETS = 4;

test("--dry-run schreibt nichts", () => {
  const db = getDb();
  const summary = run({ dryRun: true });
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.ticketsCreated, 12);
  assert.equal(summary.materialsCreated, 10, "Trockenlauf zählt Material der noch nicht vorhandenen Demo-Tickets");
  assert.equal(summary.appointmentsCreated, 11, "4 mit Tagesversatz + 7 Wochentermine der Disposition");
  assert.equal(counts(db).customers, BASE_CUSTOMERS);
  assert.equal(summary.templatesCreated, 3, "drei Ticket-Vorlagen mit Aufgaben (D3)");
  assert.equal(summary.textTemplatesCreated, 9, "Textbausteine: 7 Antworten (6 Team, 1 persönlich), 2 Tätigkeiten");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_templates").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM text_templates").get().n, 0);
});

test("Seed ist idempotent: zweiter Lauf legt nichts doppelt an", () => {
  const db = getDb();
  const first = run();
  assert.equal(first.customersCreated, 3);
  assert.equal(first.contractsCreated, 3);
  assert.equal(first.ticketsCreated, 12);
  const after1 = counts(db);
  assert.equal(after1.customers, BASE_CUSTOMERS + 3);
  assert.equal(after1.tickets, 12 + PROJECT_TICKETS + HISTORY_TICKETS + RECURRENCE_TICKETS);
  assert.ok(after1.comments >= 8);
  assert.ok(after1.time >= 8);
  assert.ok(after1.events >= 10);

  const second = run();
  assert.equal(second.customersCreated, 0);
  assert.equal(second.contractsCreated, 0);
  assert.equal(second.ticketsCreated, 0);
  assert.equal(second.ticketsExisting, 12);
  assert.deepEqual(counts(db), after1);
});

test("Seed legt Tags, Ticket-Tags und drei Vorlagen mit Aufgaben an — beim zweiten Lauf nichts doppelt", () => {
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tags").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_templates").get().n, 3);
  const byName = Object.fromEntries(db.prepare("SELECT * FROM ticket_templates").all().map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(byName).sort(), ["Gerät austauschen", "Neuer Mitarbeiter einrichten", "Störung Drucker"]);
  assert.equal(JSON.parse(byName["Neuer Mitarbeiter einrichten"].checklist_json).length, 8);
  assert.equal(JSON.parse(byName["Gerät austauschen"].checklist_json).length, 6);
  assert.equal(JSON.parse(byName["Störung Drucker"].checklist_json).length, 4);
  assert.equal(JSON.parse(byName["Neuer Mitarbeiter einrichten"].tags_json).length, 1);
  // Beide Fälle zeigen: Pflicht vor dem Schließen an (Onboarding, Tausch), aus (Störung).
  assert.deepEqual(Object.values(byName).map((t) => [t.name, t.require_checklist_before_close, t.active]).sort(), [["Gerät austauschen", 1, 1], ["Neuer Mitarbeiter einrichten", 1, 1], ["Störung Drucker", 0, 1]]);
  assert.ok(Object.values(byName).every((t) => t.updated_at > 0));
  const tagged = db.prepare("SELECT COUNT(*) AS n FROM ticket_tags").get().n;
  assert.ok(tagged >= 5, "mehrere Tickets tragen Tags");
  const again = run();
  assert.equal(again.tagsCreated, 0);
  assert.equal(again.templatesCreated, 0);
  assert.equal(again.textTemplatesCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM text_templates").get().n, 9);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_templates").get().n, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tags").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_tags").get().n, tagged);
});

test("Demo-Textbausteine: Team und persönlich, Kürzel eindeutig, nur bekannte Variablen, Kundentexte in Sie-Form", () => {
  const db = getDb();
  const R = require("../lib/reply-templates");
  const rows = db.prepare("SELECT * FROM text_templates").all();
  assert.equal(rows.filter((t) => t.scope === "team").length, 8);
  const personal = rows.filter((t) => t.scope === "personal");
  assert.equal(personal.length, 1);
  assert.equal(personal[0].owner, "a.schmidt");
  assert.ok(rows.every((t) => t.active === 1 && t.usage_count === 0));
  const shortcuts = rows.filter((t) => t.scope === "team" && t.shortcut).map((t) => t.shortcut);
  assert.equal(new Set(shortcuts).size, shortcuts.length, "Team-Kürzel eindeutig");
  assert.ok(shortcuts.includes("eingang") && shortcuts.includes("erledigt") && shortcuts.includes("frist"));
  for (const t of rows) {
    assert.deepEqual(R.resolve(t.body, {}).unknown, [], `${t.title}: nur Variablen aus dem Katalog`);
    if (t.kind === "reply") {
      assert.doesNotMatch(t.body, /\b(du|dir|dich|dein\w*|euch|eure?\w*)\b/i, `${t.title}: Kundentext in Sie-Form`);
      assert.match(t.body, /\b(Sie|Ihr\w*|Ihnen)\b/, `${t.title}: spricht den Kunden mit Sie an`);
    }
  }
  // Die Variablen lassen sich für ein Demo-Ticket auflösen.
  const ticket = db.prepare("SELECT t.*, c.name AS customer_name FROM tickets t JOIN customers c ON c.id = t.customer_id ORDER BY t.number LIMIT 1").get();
  const ctx = R.contextFrom({ ticket, customerName: ticket.customer_name, reporterName: ticket.reporter_name || "Petra Ostermann", actorName: "Anna Schmidt", brandName: "Beispiel IT" });
  const eingang = rows.find((t) => t.shortcut === "eingang");
  const out = R.resolve(eingang.body, ctx);
  assert.deepEqual(out.unknown, []);
  assert.match(out.text, /Anna Schmidt/);
  assert.doesNotMatch(out.text, /\{\{/);
});

test("Demo-Textbausteine: mindestens einer nutzt {{kunde}} und {{ansprechpartner.vorname}} (Sie-Form), löst sich für ein Demo-Ticket auf", () => {
  const db = getDb();
  const R = require("../lib/reply-templates");
  const rows = db.prepare("SELECT * FROM text_templates WHERE kind = 'reply' AND scope = 'team'").all();
  const hit = rows.filter((t) => t.body.includes("{{kunde}}") && t.body.includes("{{ansprechpartner.vorname}}"));
  assert.equal(hit.length, 1, "genau ein Beispiel mit Kunde und Vorname des Ansprechpartners");
  assert.match(hit[0].body, /\b(Sie|Ihr\w*|Ihnen)\b/, "Kundentext in Sie-Form");
  assert.doesNotMatch(hit[0].body, /\b(du|dir|dich|dein\w*)\b/i);
  assert.ok(hit[0].shortcut && /^[a-z0-9-]+$/.test(hit[0].shortcut), "mit Kürzel zum Schnelleinfügen");
  const ticket = db.prepare("SELECT t.*, c.name AS customer_name FROM tickets t JOIN customers c ON c.id = t.customer_id ORDER BY t.number LIMIT 1").get();
  const ctx = R.contextFrom({ ticket, customerName: ticket.customer_name, contactName: "Petra Musterfrau", actorName: "Anna Schmidt", brandName: "Beispiel IT" });
  const out = R.resolve(hit[0].body, ctx);
  assert.deepEqual(out.unknown, []);
  assert.deepEqual(out.missing, []);
  assert.ok(out.text.includes(ticket.customer_name), "der Kundenname steht im Text");
  assert.match(out.text, /Guten Tag Petra,/);
  assert.doesNotMatch(out.text, /\{\{/);
});

test("Seed zieht Bestand nach: alte Vorlage „Neuer Mitarbeiter“ wird umbenannt und erweitert, alte Textbausteine bekommen Kürzel — ohne Dubletten", () => {
  const db = getDb();
  db.prepare("DELETE FROM ticket_templates").run();
  db.prepare("DELETE FROM text_templates").run();
  const legacy = db.prepare("INSERT INTO ticket_templates (name, title, description, priority, category, tags_json, checklist_json, created_at) VALUES ('Neuer Mitarbeiter', 'Arbeitsplatz einrichten', 'alt', 'normal', 'Änderung', '[]', ?, 1)")
    .run(JSON.stringify(["Benutzerkonto anlegen", "Postfach einrichten"])).lastInsertRowid;
  db.prepare("INSERT INTO text_templates (kind, title, body, created_by, created_at, updated_at) VALUES ('reply', 'Eingangsbestätigung', 'Hallo {melder}, Ihre Meldung {ticket}.', 'x', 1, 1)").run();
  const sum = run();
  assert.equal(sum.templatesCreated, 2, "nur Gerät und Drucker sind neu — die alte Vorlage wird umgebaut");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_templates").get().n, 3);
  const upgraded = db.prepare("SELECT * FROM ticket_templates WHERE id = ?").get(legacy);
  assert.equal(upgraded.name, "Neuer Mitarbeiter einrichten");
  assert.equal(JSON.parse(upgraded.checklist_json).length, 8);
  assert.equal(upgraded.require_checklist_before_close, 1);
  const old = db.prepare("SELECT * FROM text_templates WHERE title = 'Eingangsbestätigung'").all();
  assert.equal(old.length, 1, "keine Dublette");
  assert.equal(old[0].shortcut, "eingang");
  assert.equal(old[0].category, "Eingang");
  assert.equal(old[0].body, "Hallo {melder}, Ihre Meldung {ticket}.", "Text bleibt, wie er ist");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM text_templates").get().n, 9);
  // Ein selbst vergebenes Kürzel bleibt unangetastet.
  db.prepare("UPDATE text_templates SET shortcut = 'mein-kuerzel' WHERE title = 'Eingangsbestätigung'").run();
  run();
  assert.equal(db.prepare("SELECT shortcut FROM text_templates WHERE title = 'Eingangsbestätigung'").get().shortcut, "mein-kuerzel");
  assert.equal(run().templatesCreated + run().textTemplatesCreated, 0);
});

test("Seed enthält ein SLA-verletztes Ticket, alle drei Vertragsarten und ein aktives Formular", () => {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM tickets WHERE status NOT IN ('geloest','geschlossen')").all();
  const violated = rows.filter((t) => ticketSla(t).worst === "verletzt");
  assert.ok(violated.length >= 1, "mindestens ein SLA-verletztes Ticket");
  const kinds = db.prepare("SELECT DISTINCT kind FROM contracts").all().map((r) => r.kind).sort();
  assert.deepEqual(kinds, ["einzelabrechnung", "flatrate", "stundenpaket"]);
  const withForm = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE form_enabled = 1 AND form_token IS NOT NULL").get().n;
  assert.equal(withForm, 1);
  const numbers = db.prepare("SELECT number FROM tickets ORDER BY number").all().map((r) => r.number);
  assert.equal(numbers[0], 1001);
  assert.equal(numbers[numbers.length - 1], 1012 + PROJECT_TICKETS + HISTORY_TICKETS + RECURRENCE_TICKETS);
});

test("Seed legt Wartungspläne, Regeln und je einen Statuslink an — beim zweiten Lauf nichts doppelt", () => {
  const db = getDb();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recurring_tickets").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automations").get().n, 5);
  // Zwei Workflow-Demoregeln (Version 2, Bedingungsgruppen und mehrere Aktionen): AUS, auf Musterbau beschränkt.
  const workflow = db.prepare("SELECT * FROM automations WHERE name LIKE 'Demo: %' AND \"trigger\" IN ('kunden_kommentar', 'anlage')").all();
  assert.equal(workflow.length, 2);
  for (const r of workflow) {
    assert.equal(r.active, 0, "Demo-Regeln sind aus");
    const c = JSON.parse(r.conditions_json);
    assert.equal(c.v, 2);
    assert.ok(c.groups.every((g) => g[0].type === "customer"), "jede Gruppe ist auf den Demo-Kunden beschränkt");
    assert.ok(JSON.parse(r.actions_json).steps.length >= 3);
  }
  // Die älteren Demo-Regeln stehen in der Form 2 in der Datenbank.
  assert.equal(JSON.parse(db.prepare("SELECT conditions_json FROM automations WHERE name = ?").get("Liegengebliebene Tickets melden").conditions_json).v, 2);
  // Die RMM-Regel ist nur zum Ausprobieren da: AUS, sonst legte sie in Produktion echte Tickets an.
  assert.equal(db.prepare("SELECT active FROM automations WHERE \"trigger\" = 'rmm_offline'").get().active, 0);
  const plan = db.prepare("SELECT * FROM recurring_tickets WHERE title = ?").get("Monatliche Serverprüfung");
  assert.ok(plan.next_run_at > Date.now(), "der nächste Termin liegt in der Zukunft");
  assert.equal(JSON.parse(plan.checklist_json).length, 4);
  // Jedes Ticket hat einen eigenen Statuslink, keiner doppelt.
  const tokens = db.prepare("SELECT public_token FROM tickets").all().map((r) => r.public_token);
  assert.equal(tokens.filter(Boolean).length, 12 + PROJECT_TICKETS + HISTORY_TICKETS + RECURRENCE_TICKETS);
  assert.equal(new Set(tokens).size, 12 + PROJECT_TICKETS + HISTORY_TICKETS + RECURRENCE_TICKETS);
  const again = run();
  assert.equal(again.recurringCreated, 0);
  assert.equal(again.recurringExisting, 2);
  assert.equal(again.automationsCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automations").get().n, 5, "zweiter Lauf legt keine Regel doppelt an");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM recurring_tickets").get().n, 2);
});

test("Seed-Tätigkeiten: mehrere Zeitarten, billable folgt der Zeitart, Betrifft und Ort gesetzt, Vertragsvorgabe MSP2", () => {
  const db = getDb();
  const types = db.prepare("SELECT DISTINCT activity_type AS t FROM time_entries").all().map((r) => r.t);
  for (const code of ["AZ0", "AZG", "AZN", "AZOB", "ANF", "MSP1", "MSP2"]) assert.ok(types.includes(code), `Zeitart ${code} fehlt im Seed`);
  const mismatched = db.prepare("SELECT COUNT(*) AS n FROM time_entries e JOIN activity_types a ON a.code = e.activity_type WHERE e.billable != a.billable").get().n;
  assert.equal(mismatched, 0);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE subject_kind = 'device'").get().n >= 1);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE subject_kind = 'user'").get().n >= 1);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE location = 'vor_ort'").get().n >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM time_entries WHERE description IS NULL OR description = ''").get().n, 0);
  assert.equal(db.prepare("SELECT default_activity_type AS d FROM contracts WHERE kind = 'flatrate'").get().d, "MSP2");
});

test("Seed legt genau einen festgeschriebenen Demo-Abrechnungslauf an (Tiefe-Audit A3, Paket 1)", () => {
  const db = getDb();
  const runs = db.prepare("SELECT status, run_no FROM billing_runs").all();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "festgeschrieben");
  assert.match(runs[0].run_no, /^AB-\d{4}-\d{2}-0001$/);
  assert.equal(run().billingRunsCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM billing_runs").get().n, 1);
});

// Härtung 2026-09-26: das Portal der Demo zeigte für „Musterbau GmbH“ 0 Vorgänge, weil der
// Stichtag (portal_enabled_at, gesetzt von customers/seed-demo.js) NACH den Demo-Tickets liegt.
// Der Seed gibt seine eigenen Demo-Tickets dieses Kunden einzeln frei -- ohne die Stichtag-Regel
// anzufassen und ohne fremde Tickets desselben Kunden freizugeben.
test("Seed gibt die Musterbau-Demo-Tickets im Kundenportal frei, nur die eigenen, idempotent", () => {
  const db = getDb();
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const praxis = db.prepare("SELECT id FROM customers WHERE name = 'Zahnarztpraxis Dr. Beispiel'").get().id;
  // Ein „echtes“ Ticket desselben Kunden (andere Beschreibung) und ein verborgenes Demo-Ticket.
  const now = Date.now();
  const realId = db.prepare("INSERT INTO tickets (number, customer_id, title, description, status, priority, source, created_at, updated_at) VALUES (99001, ?, 'Drucker im Bauleiterbüro druckt nicht', 'echter Fall', 'offen', 'normal', 'manuell', ?, ?)")
    .run(musterbau, now - 3600000, now - 3600000).lastInsertRowid;
  const demoRows = () => db.prepare("SELECT id, portal_visible FROM tickets WHERE customer_id = ? AND description LIKE '%Demo-Ticket:%'").all(musterbau);
  // Stand vor der Korrektur nachbilden: alles wieder unfreigegeben, eines ausdrücklich verborgen.
  db.prepare("UPDATE tickets SET portal_visible = 0").run();
  const hiddenId = demoRows()[0].id;
  db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?").run(hiddenId);
  const expected = demoRows().length - 1;
  assert.ok(expected >= 3, "Musterbau hat mehrere Demo-Tickets");

  assert.equal(run({ dryRun: true }).portalReleased, expected, "--dry-run zählt nur");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE portal_visible = 1").get().n, 0, "--dry-run schreibt nichts");
  const updatedBefore = db.prepare("SELECT id, updated_at FROM tickets WHERE customer_id = ?").all(musterbau);

  assert.equal(run().portalReleased, expected);
  for (const r of demoRows()) assert.equal(r.portal_visible, r.id === hiddenId ? 0 : 1, `Ticket ${r.id}`);
  assert.equal(db.prepare("SELECT portal_visible FROM tickets WHERE id = ?").get(realId).portal_visible, 0, "fremdes Ticket bleibt unangetastet");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ? AND portal_visible = 1").get(praxis).n, 0, "andere Demo-Kunden ohne Portal bleiben unverändert");
  assert.deepEqual(db.prepare("SELECT id, updated_at FROM tickets WHERE customer_id = ?").all(musterbau), updatedBefore, "updated_at bleibt");

  // Genau die Sichtbarkeitsregel des Portals (lib/portal-internal.js VISIBLE_SQL) mit einem
  // Stichtag NACH allen Demo-Tickets: jetzt sind die freigegebenen Vorgänge sichtbar.
  const stichtag = Date.now() + 1000;
  const visible = db.prepare("SELECT COUNT(*) AS n FROM tickets t WHERE t.customer_id = ? AND (COALESCE(t.portal_hidden, 0) = 0 AND (t.created_at >= ? OR t.portal_visible = 1))").get(musterbau, stichtag).n;
  assert.equal(visible, expected);

  assert.equal(run().portalReleased, 0, "zweiter Lauf gibt nichts mehr frei");
  db.prepare("DELETE FROM tickets WHERE id = ?").run(realId);
  db.prepare("UPDATE tickets SET portal_hidden = 0 WHERE id = ?").run(hiddenId);
});

// Autosave-Dialoge (Material, Termin) brauchen Demo-Material und -Termine an den Musterbau-Tickets.
test("Seed legt Material und Termine an den Musterbau-Demo-Tickets an, nur dort, idempotent", () => {
  const db = getDb();
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const perTicket = db.prepare(
    // Material aus angenommenen Demo-Angeboten (Notiz „Angebot AN-…“, Welle 4) gehört nicht zum Autosave-Demo-Material.
    "SELECT t.title, COUNT(m.id) AS n FROM tickets t JOIN ticket_materials m ON m.ticket_id = t.id WHERE t.customer_id = ? AND (m.note IS NULL OR m.note NOT LIKE 'Angebot AN-%') GROUP BY t.id"
  ).all(musterbau);
  assert.equal(perTicket.length, 4, "vier Tickets mit Material");
  for (const r of perTicket) assert.ok(r.n >= 2 && r.n <= 3, `${r.title}: ${r.n} Positionen`);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE customer_id != ?").get(musterbau).n, 0, "kein Material bei anderen Kunden");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE unit_price_cents IS NULL").get().n, 0);

  const appts = db.prepare("SELECT status, COUNT(*) AS n FROM ticket_appointments GROUP BY status").all();
  const byStatus = Object.fromEntries(appts.map((r) => [r.status, r.n]));
  assert.equal(byStatus.geplant, 9 + 1, "+ 1 Termin des Demo-Projekts Serverumzug");
  assert.equal(byStatus.erledigt, 2);
  // Disposition: die Wochentermine der Demo-Techniker liegen in der AKTUELLEN Woche (Mo 00:00 bis So 24:00)
  const { zonedDayStart, addDays } = require("../lib/appointments");
  const today = require("../lib/contracts").todayIso(Date.now());
  const wd = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -wd);
  const dispo = db.prepare("SELECT username, starts_at FROM ticket_appointments WHERE note LIKE 'Demo-Dispo:%'").all();
  assert.equal(dispo.length, 7);
  assert.deepEqual([...new Set(dispo.map((r) => r.username))].sort(), ["a.schmidt", "b.keller"]);
  for (const r of dispo) assert.ok(r.starts_at >= zonedDayStart(monday) && r.starts_at < zonedDayStart(addDays(monday, 7)), "in der aktuellen Woche");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ends_at <= starts_at").get().n, 0);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM ticket_events WHERE kind IN ('material_added','appointment_added')").get().n >= 14);

  const before = { m: db.prepare("SELECT COUNT(*) AS n FROM ticket_materials").get().n, a: db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments").get().n };
  const again = run();
  assert.equal(again.materialsCreated, 0);
  assert.equal(again.appointmentsCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials").get().n, before.m);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments").get().n, before.a);
});

test("Seed bestückt kein Nicht-Demo-Ticket des Demo-Kunden", () => {
  const db = getDb();
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const now = Date.now();
  // Gleicher Titel wie ein Demo-Ticket, aber andere Beschreibung: ein echtes Ticket.
  const info = db.prepare("INSERT INTO tickets (number, customer_id, title, description, status, priority, source, public_token, portal_ref, created_at, updated_at) VALUES (?, ?, ?, ?, 'offen', 'normal', 'intern', ?, ?, ?, ?)")
    .run(99001, musterbau, "Drucker im Bauleiterbüro druckt nicht", "Echte Beschreibung", "tok-real-1", "ref-real-1", now, now);
  run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?").get(info.lastInsertRowid).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments WHERE ticket_id = ?").get(info.lastInsertRowid).n, 0);
});

test("Demo-RMM-Regel gilt nur für den Demo-Kunden (auch nachgezogen), Demo-Kunden sind vom Sammel-Abrechnungslauf ausgenommen", () => {
  const db = getDb();
  const B = require("../lib/billing");
  const musterbau = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const rule = db.prepare("SELECT id, conditions_json, active FROM automations WHERE \"trigger\" = 'rmm_offline'").get();
  assert.equal(JSON.parse(rule.conditions_json).customerId, musterbau);
  assert.equal(rule.active, 0);
  // Alte Fassung ohne Kundenbedingung wird beim nächsten Lauf nachgezogen.
  db.prepare("UPDATE automations SET conditions_json = ? WHERE id = ?").run(JSON.stringify({ device: "server", minutes: 20 }), rule.id);
  run();
  assert.equal(JSON.parse(db.prepare("SELECT conditions_json FROM automations WHERE id = ?").get(rule.id).conditions_json).customerId, musterbau);

  assert.equal(B.isDemoCustomer(db, musterbau), true);
  const real = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Echte Firma GmbH', ?)").run(Date.now()).lastInsertRowid;
  assert.equal(B.isDemoCustomer(db, real), false);
  // Gleicher Name, aber ohne Demo-Ticket: kein Demo-Kunde.
  const same = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Kanzlei Muster & Partner ', ?)").run(Date.now()).lastInsertRowid;
  assert.equal(B.isDemoCustomer(db, same), false);
});

test("Demo-Postfächer und Routing-Regeln: 2 + 2, inaktiv, ohne Zugangsdaten, idempotent, Trockenlauf schreibt nichts", () => {
  const db = getDb();
  const boxes = db.prepare("SELECT * FROM mailboxes ORDER BY sort_order").all();
  assert.equal(boxes.length, 2);
  for (const b of boxes) {
    assert.equal(b.active, 0);
    assert.equal(b.demo, 1);
    assert.equal(b.imap_host, "example.invalid");
    assert.equal(b.imap_pass_enc, null);
    assert.equal(b.smtp_host, null);
  }
  assert.deepEqual(boxes.map((b) => b.address), ["support@beispiel-it.example", "rechnung@beispiel-it.example"]);
  const rules = db.prepare("SELECT * FROM mail_rules ORDER BY sort_order").all();
  assert.equal(rules.length, 2);
  assert.ok(rules.every((r) => r.active === 0 && r.demo === 1));
  assert.equal(rules[0].customer_id, db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id);
  // zweiter Lauf: nichts doppelt; Trockenlauf zählt nichts mehr
  const again = run();
  assert.equal(again.mailboxesCreated, 0);
  assert.equal(again.mailRulesCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mailboxes").get().n, 2);
  // Demo-Postfächer werden nie abgerufen
  db.prepare("UPDATE mailboxes SET active = 1").run();
  const { pollAll } = require("../lib/mailbox-poll");
  return pollAll(db, {}, { imapflow: { ImapFlow: class { constructor() { throw new Error("darf nie verbinden"); } } } }).then((r) => {
    assert.deepEqual(r, []);
    db.prepare("UPDATE mailboxes SET active = 0").run();
  });
});

test("Demo-Tickets und -Anrufe bekommen die Ansprechpartner-Verknüpfung (idempotent, nur wo leer)", () => {
  const { linkDemoContacts } = require("../seed-demo");
  const db = getDb();
  const cust = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get();
  db.prepare("UPDATE customers SET central_id = 'cc-musterbau' WHERE id = ?").run(cust.id);
  const contacts = [
    { id: "k-petra", customerId: "cc-musterbau", name: "Petra Musterfrau", email: "it@musterbau.example" },
    { id: "k-jonas", customerId: "cc-musterbau", name: "Jonas Musterbauer", email: "jonas@musterbau.example" },
    { id: "k-fremd", customerId: "cc-anderer", name: "Petra Musterfrau", email: "it@musterbau.example" },
  ];
  const dry = {};
  linkDemoContacts(db, contacts, true, dry);
  assert.ok(dry.contactLinksSet >= 3, "Trockenlauf zählt Tickets und Anrufe");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE contact_central_id IS NOT NULL").get().n, 0, "Trockenlauf schreibt nichts");
  const s1 = run({ contacts });
  assert.ok(s1.contactLinksSet >= 3);
  const t1001 = db.prepare("SELECT contact_central_id FROM tickets WHERE customer_id = ? AND reporter_email = 'it@musterbau.example' AND description LIKE '%Demo-Ticket%' ORDER BY id LIMIT 1").get(cust.id);
  assert.equal(t1001.contact_central_id, "k-petra");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE contact_central_id = 'k-fremd'").get().n, 0, "Kontakt eines anderen Kunden wird nie gesetzt");
  assert.equal(db.prepare("SELECT contact_central_id FROM phone_calls WHERE dedupe_key = 'demo-3cx-2'").get().contact_central_id, "k-jonas");
  assert.equal(run({ contacts }).contactLinksSet, 0, "zweiter Lauf ändert nichts");
  // Ohne Kontaktliste (Kundenstamm nicht erreichbar) bleibt alles, wie es ist.
  assert.equal(run({ contacts: null }).contactLinksSet, 0);
  // Ein von Hand gesetzter Kontakt bleibt.
  db.prepare("UPDATE tickets SET contact_central_id = 'k-hand' WHERE customer_id = ? AND id = (SELECT MIN(id) FROM tickets WHERE customer_id = ?)").run(cust.id, cust.id);
  run({ contacts });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE contact_central_id = 'k-hand'").get().n, 1);
});

test("Seed legt das Demo-Projekt „Serverumzug“ an: 4 Aufgaben, 2 Tickets mit Zeiten, 60 % vom Budget — idempotent", () => {
  const db = getDb();
  const PROJECTS = require("../lib/projects");
  const project = db.prepare("SELECT * FROM projects WHERE name = 'Serverumzug'").get();
  assert.ok(project, "Projekt fehlt");
  assert.equal(project.demo, 1);
  assert.equal(project.status, "aktiv");
  assert.equal(db.prepare("SELECT name FROM customers WHERE id = ?").get(project.customer_id).name, "Musterbau GmbH");
  const tasks = db.prepare("SELECT * FROM project_tasks WHERE project_id = ? ORDER BY sort_order").all(project.id);
  assert.equal(tasks.length, 4);
  assert.equal(tasks.filter((t) => t.done).length, 2);
  const tickets = db.prepare("SELECT * FROM tickets WHERE project_id = ?").all(project.id);
  assert.equal(tickets.length, 2);
  assert.ok(tickets.every((t) => t.description.includes("Demo-Ticket: Beschreibung des gemeldeten Problems")), "Demo-Marke gesetzt");
  const usage = PROJECTS.usageFor(db, [project.id]).get(project.id);
  assert.equal(usage.minutes, 1440);
  const progress = PROJECTS.progress({ budgetMinutes: project.budget_minutes, usedMinutes: usage.minutes });
  assert.equal(progress.percent, 60);
  assert.equal(progress.state, "ok");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id WHERE t.project_id = ?").get(project.id).n, 1);
  // Kein SLA-verletztes Projekt-Ticket (Demo bleibt ruhig).
  assert.ok(!tickets.some((t) => !["geloest", "geschlossen"].includes(t.status) && ticketSla(t).worst === "verletzt"));

  const again = run();
  assert.equal(again.projectsCreated, 0);
  assert.equal(again.projectTicketsCreated, 0);
  assert.equal(again.ticketsCreated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM projects").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_tasks").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id WHERE t.project_id = ?").get(project.id).n, 1);
  // Die Demo-Zeiten liegen nicht im Demo-Abrechnungslauf (angelegt nach dem Lauf, bleiben offen).
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM time_entries e JOIN tickets t ON t.id = e.ticket_id WHERE t.project_id = ? AND e.billing_run_id IS NOT NULL").get(project.id).n, 0);
});

test("Verlaufs-Tickets (Kundenbericht): fünf Tickets der Musterbau GmbH im Vormonat, im Monatsbericht mit Zeiten und gelösten Fällen sichtbar", () => {
  const db = getDb();
  const MR = require("../lib/monthly-report");
  const key = MR.previousMonthKey();
  const bounds = MR.monthBounds(key);
  const muster = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get();
  const history = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ? AND created_at >= ? AND created_at < ? AND title LIKE '%(Verlauf %'").get(muster.id, bounds.start, bounds.end).n;
  assert.equal(history, HISTORY_TICKETS, "alle Verlaufs-Tickets liegen im Vormonat");
  const report = MR.buildMonthlyReport(db, muster.id, key, { scope: SYSTEM });
  assert.ok(report.tickets.new >= HISTORY_TICKETS, "mindestens die Verlaufs-Tickets (früh im Monat kommen ältere Demo-Tickets dazu)");
  assert.ok(report.tickets.closed >= 3, "gelöste Tickets im Monat");
  assert.ok(report.activities.totals.minutes >= 200, "erfasste Zeit im Monat");
  assert.ok(report.responseTime.count >= 3 && report.resolutionTime.count >= 3);
  // andere Demo-Kunden bekommen keine Verlaufs-Tickets
  const other = db.prepare("SELECT id FROM customers WHERE name = 'Zahnarztpraxis Dr. Beispiel'").get();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE customer_id = ? AND title LIKE '%(Verlauf %'").get(other.id).n, 0);
});

// P17 fristen: der Demo-Vertrag der Musterbau GmbH läuft in 20 Tagen ab (Stufe 30 Tage); ein
// Bestandsvertrag mit weit entferntem Datum wird nachgezogen, ein naher Termin bleibt unverändert.
test("Musterbau-Vertrag läuft in 20 Tagen ab und der Seed zieht ein fernes Datum nach", () => {
  const { berlinToday, renewalInfo, daysLeft } = require("../lib/contract-reminders");
  const db = getDb();
  run();
  const today = berlinToday();
  const row = () => db.prepare("SELECT c.* FROM contracts c JOIN customers k ON k.id = c.customer_id WHERE k.name = 'Musterbau GmbH' AND c.name = 'Wartung Basis 10 h'").get();
  const first = row();
  assert.ok(first.renews_at, "Ablaufdatum gesetzt");
  const left = daysLeft(first.renews_at, today);
  assert.ok(left >= 19 && left <= 21, `in etwa 20 Tagen, ist ${left}`);
  assert.equal(renewalInfo(first, today).stage, 30);

  // naher Termin bleibt
  db.prepare("UPDATE contracts SET renews_at = ? WHERE id = ?").run(first.renews_at, first.id);
  assert.equal(run().contractRenewalsSet, 0);
  assert.equal(row().renews_at, first.renews_at);
  // fernes Datum wird nachgezogen
  db.prepare("UPDATE contracts SET renews_at = '2099-01-01' WHERE id = ?").run(first.id);
  assert.equal(run({ dryRun: true }).contractRenewalsSet, 1);
  assert.equal(row().renews_at, "2099-01-01", "Trockenlauf ändert nichts");
  assert.equal(run().contractRenewalsSet, 1);
  assert.ok(daysLeft(row().renews_at, today) <= 21);
});

// P8 "wissen-aus-ticket": die Demo zeigt die Karte „Wissen sichern?" an gelösten Tickets und den
// Geheimnis-Scrubber (ein Demo-Passwort im Kommentar, das vor der Übergabe an know entfernt wird).
test("Seed: gelöste Demo-Tickets lösen die Karte „Wissen sichern?“ aus, eines zeigt den Scrubber", () => {
  const db = getDb();
  const { shouldPromptKnow } = require("../lib/know-prompt");
  const { scrubTicketPayload } = require("../lib/secret-scrub");
  const rows = db.prepare("SELECT * FROM tickets WHERE status IN ('geloest','geschlossen')").all();
  const commentsOf = (id) => db.prepare("SELECT author, origin, body, internal FROM ticket_comments WHERE ticket_id = ? ORDER BY id").all(id);
  const prompting = rows.filter((t) => shouldPromptKnow(t, commentsOf(t.id)));
  assert.ok(prompting.length >= 2, "mindestens zwei gelöste Demo-Tickets mit ausführlicher Lösung");
  const withSecret = prompting.filter((t) => {
    const payload = { title: t.title, description: t.description || "", comments: commentsOf(t.id) };
    return scrubTicketPayload(payload).redactions.length > 0;
  });
  assert.equal(withSecret.length, 1, "genau ein Demo-Ticket mit einem Passwort im Kommentar");
  assert.match(withSecret[0].title, /Passwort/);
  // Zweiter Lauf ändert daran nichts (idempotent).
  run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE know_entry_id IS NOT NULL").get().n, 0, "kein Demo-Ticket ist schon verknüpft");
});
