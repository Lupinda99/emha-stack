// Reine Bausteine für POST /api/internal/entries/from-ticket (lib/ticketEntry.js): Validierung,
// Rohtext-Bau mit Maskierung, Entwurf ohne KI. Der Route selbst (Auth über createInternalAuthMiddleware
// bzw. bei fehlendem CUSTOMERS_INTERNAL_SECRET 404, sonst 403 ohne/mit falschem Secret) fehlt hier
// bewusst ein eigener HTTP-Test: kein know-Test in diesem Verzeichnis spannt Postgres/Anthropic auf
// (siehe test/customersInternal.test.js), die Middleware selbst ist dort schon voll getestet und
// wird für diese Route unverändert wiederverwendet (server.js: app.use("/api/internal", ...) VOR
// jeder Route in diesem Präfix, siehe auch test/rateLimit.test.js für die geteilte Ratenbegrenzung).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateTicketPayload, buildRawInput, fallbackStructured, ticketEntryPlacement, TITLE_MAX } = require("../lib/ticketEntry");

test("Validierung: title fehlt lehnt ab", () => {
  assert.equal(validateTicketPayload({}).error, "title fehlt");
  assert.equal(validateTicketPayload({ title: "   " }).error, "title fehlt");
  assert.equal(validateTicketPayload({ title: 42 }).error, "title fehlt");
});

test("Validierung: zu wenig Text (Beschreibung + Kommentare zusammen) lehnt ab", () => {
  const r = validateTicketPayload({ title: "Drucker", description: "kurz" });
  assert.match(r.error, /Zu wenig Text/);
  const ok = validateTicketPayload({ title: "Drucker", description: "kurz", comments: [{ body: "ausreichend lang genug" }] });
  assert.ok(ok.value);
});

test("Validierung: Titel wird gekappt, Kommentare ohne body fallen raus, interne Zeitbuchungen/Anhänge gibt es hier ohnehin nicht (kein Feld dafür)", () => {
  const r = validateTicketPayload({
    title: "x".repeat(TITLE_MAX + 50),
    description: "Problem tritt beim Start auf und lässt sich reproduzieren.",
    comments: [
      { author: "Anna", body: "Neustart hat geholfen und das Problem war danach weg." },
      { body: "" },
      { body: 123 },
      null,
    ],
  });
  assert.equal(r.value.title.length, TITLE_MAX);
  assert.equal(r.value.comments.length, 1);
  assert.equal(r.value.comments[0].author, "Anna");
});

test("Validierung: Kunde nur übernommen, wenn zentrale ID UND Name beide da sind", () => {
  const base = { title: "Drucker", description: "Papierstau im Fach 2, wiederkehrend seit Update." };
  assert.equal(validateTicketPayload({ ...base, customer: { centralId: "c-1" } }).value.customer, null);
  assert.equal(validateTicketPayload({ ...base, customer: { name: "Musterbau" } }).value.customer, null);
  assert.deepEqual(
    validateTicketPayload({ ...base, customer: { centralId: "c-1", name: "Musterbau GmbH" } }).value.customer,
    { centralId: "c-1", name: "Musterbau GmbH" }
  );
});

test("Rohtext: Beschreibung vor Kommentaren, Passwort/Token/IP maskiert", () => {
  const raw = buildRawInput({
    title: "3CX – Trunk down",
    description: "Trunk registriert sich nicht mehr, IP 10.0.0.5 antwortet nicht.",
    comments: [{ author: "Ben", body: "Login: admin, Passwort: geheim123 gesetzt, danach ging es wieder.", internal: false }],
  });
  assert.match(raw, /^Ticket: 3CX – Trunk down/);
  assert.ok(raw.includes("Problembeschreibung"));
  assert.ok(!raw.includes("10.0.0.5"), "IP darf nicht im Rohtext landen");
  assert.ok(!raw.includes("geheim123"), "Passwort darf nicht im Rohtext landen");
  assert.ok(raw.includes("[MASKIERT]"));
  assert.ok(raw.includes("Kommentar von Ben"));
});

test("Rohtext: interne Notiz wird als solche beschriftet", () => {
  const raw = buildRawInput({ title: "T", description: "", comments: [{ author: "", body: "Interner Hinweis fürs Team.", internal: true }] });
  assert.ok(raw.includes("Interne Notiz:"));
});

test("Entwurf ohne KI: Beschreibung + jeder Kommentar wird ein Lösungsschritt, Kategorie Sonstiges", () => {
  const parsed = validateTicketPayload({
    title: "Snom – Telefon bootet nicht",
    description: "Telefon zeigt nach Neustart nur ein rotes Kreuz an.",
    comments: [{ author: "Ben", body: "Firmware neu aufgespielt, danach normal gestartet." }],
  }).value;
  const raw = buildRawInput(parsed);
  const s = fallbackStructured(parsed, raw);
  assert.equal(s.category, "Sonstiges");
  assert.equal(s.title, "Snom – Telefon bootet nicht");
  assert.equal(s.solution_steps.length, 2);
  assert.ok(s.solution_steps[0].includes("rotes Kreuz"));
  assert.ok(s.solution_steps[1].includes("Firmware"));
  assert.deepEqual(s.tags, []);
  assert.equal(s.possible_duplicate_of, null);
});

test("Entwurf ohne KI: ganz ohne Beschreibung/Kommentare-Text bleibt trotzdem mindestens EIN Schritt (der Rohtext selbst)", () => {
  // Praktisch kommt das nicht vor (validateTicketPayload lehnt zu wenig Text vorher ab), aber
  // fallbackStructured() darf für sich genommen nie mit leeren solution_steps zurückkommen --
  // ein leeres Array würde validateEntryInput() in server.js mit 502 scheitern lassen.
  const raw = buildRawInput({ title: "T", description: "", comments: [] });
  const s = fallbackStructured({ title: "T", description: "", comments: [] }, raw);
  assert.equal(s.solution_steps.length, 1);
  assert.ok(s.solution_steps[0].length > 0);
});

// --- Platzierung (P8 "wissen-aus-ticket") ----------------------------------------------------------
test("Platzierung: Einträge aus Tickets sind intern, mit Vorlage Störung/Lösung und noch nie geprüft", () => {
  const p = ticketEntryPlacement({ centralId: "c-1", name: "Musterbau GmbH" });
  assert.equal(p.visibility, "intern");
  assert.equal(p.template, "stoerung_loesung");
  assert.equal(p.lastVerifiedAt, null);
});

test("Platzierung: auch mit Kunde im Ticket bleibt der Eintrag intern, ohne Kundenbezug", () => {
  // „kunde“ würde den Entwurf ungeprüft in die gefilterte Kundenliste stellen; der Kundenbezug
  // gehört zur Prüfung (Sichtbarkeit und Kunde setzt, wer ihn freigibt). Die Ticketnummer bleibt
  // als Rückverweis am Eintrag.
  const p = ticketEntryPlacement({ centralId: "c-1", name: "Musterbau GmbH" });
  assert.equal(p.customer, "");
  assert.equal(p.centralId, null);
  assert.deepEqual(ticketEntryPlacement(null), p);
  assert.deepEqual(ticketEntryPlacement(undefined), p);
});

test("Platzierung stimmt mit den Regeln von lib/visibility.js überein", () => {
  const { normalizeVisibility, normalizeCustomerCentralId } = require("../lib/visibility");
  const p = ticketEntryPlacement({ centralId: "c-1", name: "X" });
  assert.deepEqual(normalizeVisibility(p.visibility, p.customer), { visibility: "intern", customer: "" });
  assert.equal(normalizeCustomerCentralId(p.visibility, "c-1"), p.centralId);
});
