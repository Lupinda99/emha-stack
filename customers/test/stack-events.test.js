// Ereignis-Bibliothek: Validierung (Allowlist, Katalog, Geheimnis-Schlüssel, Größe/Tiefe),
// Outbox-Adapter gegen eine In-Memory-SQLite und der Versandlauf mit gefälschtem fetch.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
require("@emha/stack-core/service-auth-testkit").keys("tickets", "doku", "pass", "portal", "share", "status"); // Bibliotheken sprechen hier als andere Apps
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const {
  createEventEmitter, sqliteOutbox, validateEvent, EVENT_TYPES, EVENT_CATALOG, MAX_ATTEMPTS, SCHEMA,
} = require("@emha/stack-core/stack-events");

const QUIET = { log() {}, warn() {}, error() {} };

function baseEvent(extra = {}) {
  return {
    type: "ticket.created",
    customer_id: "11111111-2222-3333-4444-555555555555",
    actor: { kind: "user", name: "a.schmidt" },
    subject: { type: "ticket", id: "412", label: "T-2026-0412", url: "https://tickets.example/#/tickets/412" },
    data: { priority: "hoch" },
    ...extra,
  };
}

// --- Validierung ------------------------------------------------------------------------------------
test("Ein vollständiges Ereignis wird normalisiert und bekommt Schema, event_id und ts", () => {
  const v = validateEvent(baseEvent());
  assert.equal(v.error, undefined);
  assert.equal(v.value.schema, SCHEMA);
  assert.match(v.value.event_id, /^[0-9a-f-]{36}$/);
  assert.match(v.value.ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(v.value.subject.url, "https://tickets.example/#/tickets/412");
});

test("Unbekannte Felder werden abgewiesen, nicht ignoriert (Allowlist)", () => {
  assert.match(validateEvent(baseEvent({ extra: 1 })).error, /Unbekanntes Feld: extra/);
  assert.match(validateEvent(baseEvent({ actor: { kind: "user", name: "x", role: "admin" } })).error, /actor: role/);
  assert.match(validateEvent(baseEvent({ subject: { type: "t", href: "x" } })).error, /subject: href/);
});

test("type wird gegen den festen Katalog geprüft", () => {
  assert.match(validateEvent(baseEvent({ type: "ticket.deleted" })).error, /Unbekannter Ereignistyp/);
  assert.match(validateEvent(baseEvent({ type: "" })).error, /Unbekannter Ereignistyp/);
  // Jeder Katalogtyp geht durch, sobald seine Pflichtfelder da sind (stack-events-catalog.test.js).
  const sample = { string: "x", number: 1, boolean: true, array: ["a"] };
  for (const e of EVENT_CATALOG) {
    const data = Object.fromEntries(Object.entries(e.fields).map(([k, kind]) => [k, sample[kind]]));
    assert.equal(validateEvent(baseEvent({ type: e.type, data })).error, undefined, e.type);
  }
  assert.equal(EVENT_TYPES.length, EVENT_CATALOG.length);
});

test("data darf keine Geheimnisse, keine Tiefe > 3 und keine 4 KB überschreiten", () => {
  assert.match(validateEvent(baseEvent({ data: { password: "x" } })).error, /password/);
  assert.match(validateEvent(baseEvent({ data: { a: { apiToken: "x" } } })).error, /apiToken/);
  assert.match(validateEvent(baseEvent({ data: { a: { b: { credentialId: 1 } } } })).error, /credentialId/);
  assert.match(validateEvent(baseEvent({ data: { a: { b: { c: { d: 1 } } } } })).error, /tiefer/);
  assert.equal(validateEvent(baseEvent({ data: { a: { b: { c: 1 } } } })).error, undefined);
  assert.match(validateEvent(baseEvent({ data: { text: "x".repeat(5000) } })).error, /größer als 4096/);
});

test("Ein javascript:-Link im subject wird verworfen, der Rest bleibt stehen", () => {
  const v = validateEvent(baseEvent({ subject: { type: "ticket", id: "1", label: "T", url: "javascript:alert(1)" } }));
  assert.equal(v.error, undefined);
  assert.equal(v.value.subject.url, null);
  assert.equal(v.value.subject.label, "T");
});

test("Ein fremdes Schema und ein kaputter Zeitstempel werden abgewiesen", () => {
  assert.match(validateEvent(baseEvent({ schema: "stack.event/2" })).error, /Unbekanntes Schema/);
  assert.match(validateEvent(baseEvent({ ts: "gestern" })).error, /Zeitstempel/);
  assert.match(validateEvent(baseEvent({ event_id: "a b" })).error, /Kennung/);
});

// --- Outbox und Versand -----------------------------------------------------------------------------
function makeEmitter(fetchImpl, options = {}) {
  const db = new Database(":memory:");
  const adapter = sqliteOutbox(db);
  adapter.init();
  const emitter = createEventEmitter({
    app: "tickets", baseUrl: "http://customers:3000", secret: "s",
    adapter, fetchImpl, log: QUIET, ...options,
  });
  return { db, adapter, emitter };
}

test("emit() schreibt synchron in die Outbox und flush() stellt im Batch zu", async () => {
  const seen = [];
  const { emitter, adapter } = makeEmitter(async (url, opts) => {
    seen.push({ url, auth: opts.headers["X-Service-Token"], origin: opts.headers["X-Origin-App"], body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ accepted: 2, ignored: 0 }), { headers: { "content-type": "application/json" } });
  });
  const id = emitter.emit(baseEvent());
  emitter.emit(baseEvent({ type: "ticket.closed" }));
  assert.ok(id);
  assert.equal(adapter.counts().pending, 2);

  const r = await emitter.flush();
  assert.equal(r.sent, 2);
  assert.equal(adapter.counts().pending, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "http://customers:3000/api/internal/events");
  assert.match(String(seen[0].auth), /^v1\./);
  assert.equal(seen[0].origin, undefined);
  assert.equal(seen[0].body.events.length, 2);
  assert.equal(seen[0].body.events[0].schema, SCHEMA);
});

test("Ein ungültiges Ereignis lässt die Fachänderung nie scheitern — es wird verworfen", async () => {
  const { emitter, adapter } = makeEmitter(async () => new Response("{}", { status: 200 }));
  assert.equal(emitter.emit({ type: "quatsch.passiert" }), null);
  assert.equal(emitter.emit(baseEvent({ data: { secret: "hunter2" } })), null);
  assert.equal(adapter.counts().pending, 0);
  const s = await emitter.status();
  assert.equal(s.dropped, 2);
});

test("Dasselbe Ereignis zweimal emittiert liegt nur einmal in der Outbox", () => {
  const { emitter, adapter } = makeEmitter(async () => new Response("{}"));
  const ev = baseEvent({ event_id: "11111111-1111-1111-1111-111111111111" });
  emitter.emit(ev);
  emitter.emit(ev);
  assert.equal(adapter.counts().pending, 1);
});

test("Ein nicht erreichbarer Kundenstamm führt zu Backoff, nach 8 Versuchen zu dead_at", async () => {
  let clock = 1000;
  const { emitter, adapter } = makeEmitter(async () => { throw new Error("connect ECONNREFUSED"); }, { now: () => clock });
  emitter.emit(baseEvent());

  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    const r = await emitter.flush();
    assert.equal(r.failed, 1, `Versuch ${i}`);
    clock += 24 * 60 * 60 * 1000; // weit über jeden Backoff hinaus
  }
  assert.equal(adapter.counts().pending, 0);
  assert.equal(adapter.counts().dead, 1);
  const dead = adapter.deadLetters();
  assert.equal(dead.length, 1);
  assert.equal(dead[0].attempts, MAX_ATTEMPTS);
  assert.match(dead[0].last_error, /ECONNREFUSED/);
});

test("Vor Ablauf des Backoffs wird nicht erneut gesendet", async () => {
  let clock = 1000;
  let calls = 0;
  const { emitter } = makeEmitter(async () => { calls++; throw new Error("weg"); }, { now: () => clock });
  emitter.emit(baseEvent());
  await emitter.flush();
  assert.equal(calls, 1);
  clock += 5000; // weniger als die ersten 15 s
  await emitter.flush();
  assert.equal(calls, 1);
  clock += 20000;
  await emitter.flush();
  assert.equal(calls, 2);
});

test("Vom Kundenstamm abgewiesene Ereignisse bleiben als Dead-Letter liegen", async () => {
  // Sonst verschwände der Versionsversatz, für den die Einzelprüfung gebaut wurde, spurlos:
  // der Batch ist erfolgreich, das abgewiesene Ereignis wäre mitgelöscht.
  let gesehen = null;
  const { emitter, adapter } = makeEmitter(async (url, opts) => {
    gesehen = JSON.parse(opts.body).events;
    return new Response(JSON.stringify({
      accepted: 1, ignored: 0, rejected: 1,
      errors: ["Ereignis 2: Unbekannter Ereignistyp: ticket.neu"],
      rejectedIds: [gesehen[1].event_id],
    }), { headers: { "content-type": "application/json" } });
  });
  emitter.emit(baseEvent());
  emitter.emit(baseEvent({ type: "ticket.closed" }));
  const r = await emitter.flush();
  assert.equal(r.sent, 1);
  assert.equal(adapter.counts().pending, 0, "das angenommene Ereignis ist weg");
  assert.equal(adapter.counts().dead, 1, "das abgewiesene liegt als Dead-Letter");
  const dead = adapter.deadLetters();
  assert.equal(dead[0].event_id, gesehen[1].event_id);
  assert.match(dead[0].last_error, /Unbekannter Ereignistyp/);

  // Und es wird nicht erneut gesendet.
  const zweiter = await emitter.flush();
  assert.equal(zweiter.sent, 0);
});

test("Eine fachliche Absage (400) wandert sofort ins Dead-Letter statt endlos zu kreisen", async () => {
  const { emitter, adapter } = makeEmitter(async () => new Response(JSON.stringify({ error: "nein" }), { status: 400 }));
  emitter.emit(baseEvent());
  await emitter.flush();
  assert.equal(adapter.counts().pending, 0);
  assert.equal(adapter.counts().dead, 1);
});

test("Ein Timeout bricht den Versand ab und zählt als Fehlversuch", async () => {
  const { emitter, adapter } = makeEmitter(
    (url, opts) => new Promise((resolve, reject) => { opts.signal.addEventListener("abort", () => reject(new Error("aborted"))); }),
    { timeoutMs: 20 }
  );
  emitter.emit(baseEvent());
  const r = await emitter.flush();
  assert.equal(r.failed, 1);
  assert.equal(adapter.counts().pending, 1);
});

test("status() nennt Warteschlange, Tote und den letzten Fehler", async () => {
  const { emitter } = makeEmitter(async () => new Response("{}", { status: 500 }));
  emitter.emit(baseEvent());
  await emitter.flush();
  const s = await emitter.status();
  assert.equal(s.app, "tickets");
  assert.equal(s.pending, 1);
  assert.equal(s.dead, 0);
  assert.match(s.lastError, /HTTP 500/);
});
