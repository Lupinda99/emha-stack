// Ereignisse nach `stack.event/1` (Vertrag 2.3). Die Bibliothek dafür — `lib/stack-events.js`,
// byte-identische Kopie aus `customers/client/` — gehört dem Customers-Agenten.
//
// Diese dünne Hülle lädt die Kopie, wenn es sie gibt, und ist sonst ein vollständiger No-op. Die
// Prüfschleife ruft `emit()` bedingungslos auf; ob am Ende etwas gesendet wird, entscheidet
// allein, ob die Datei und `CUSTOMERS_INTERNAL_SECRET` da sind. So bleibt der Scheduler frei von
// Fallunterscheidungen, und eine fehlende Kopie legt den Dienst nicht lahm.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");

const crypto = require("crypto");

let emitter;
let loaded = false;

function loadEmitter(db) {
  if (loaded) return emitter;
  loaded = true;
  emitter = null;
  if (!serviceAuth.canCall("customers")) return emitter;
  let lib;
  try {
    // Absichtlich dynamisch: die Datei darf fehlen, ohne dass der Dienst kippt.
    lib = require("@emha/stack-core/stack-events");
  } catch {
    return emitter; // Bibliothek noch nicht ausgerollt — Ereignisse bleiben aus, alles andere läuft
  }
  try {
    const adapter = lib.sqliteOutbox(db);
    // Die Tabelle SELBST und SYNCHRON anlegen, bevor der erste `emit()` kommt. `start()` täte das
    // auch, aber asynchron — und seit der Zustandswechsel samt Ereignis in einer Transaktion
    // läuft, muss der Insert beim allerersten Aufruf sofort gelingen und darf nicht auf einen
    // Microtask warten.
    adapter.init();
    emitter = lib.createEventEmitter({
      app: "status",
      baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
      adapter,
    });
    // Nicht awaiten: der Aufrufer ist die Prüfschleife, die auf kein Netzwerkgespräch warten
    // darf. Der Versandtimer ist unref'd und hält den Prozess nicht am Leben.
    Promise.resolve(emitter.start()).catch((err) => console.warn("stack-events (status): Start fehlgeschlagen —", err.message));
  } catch (err) {
    console.warn("stack-events (status): Emitter konnte nicht erstellt werden —", err.message);
    emitter = null;
  }
  return emitter;
}

// Für den geordneten Abbau (Tests, Shutdown): stoppt den Versandtimer, falls einer läuft.
function stopEmitter() {
  if (emitter && typeof emitter.stop === "function") emitter.stop();
}

/**
 * Ein Ereignis in die Outbox legen. Fehler werden geschluckt und geloggt: ein Ereignis darf nie
 * einen Prüflauf abbrechen.
 */
function emitStackEvent(db, { type, customerId = null, subject, data = {}, ts = Date.now() }) {
  const target = loadEmitter(db);
  if (!target || typeof target.emit !== "function") return false;
  try {
    target.emit({
      schema: "stack.event/1",
      event_id: crypto.randomUUID(),
      type,
      ts: new Date(ts).toISOString(),
      customer_id: customerId,
      actor: { kind: "system", name: "status" },
      subject,
      data,
    });
    return true;
  } catch (err) {
    console.warn("stack-events (status): Ereignis konnte nicht abgelegt werden —", err.message);
    return false;
  }
}

// Nur für Tests: erzwingt, dass beim nächsten Aufruf erneut geladen wird.
function resetEmitterForTests() {
  loaded = false;
  emitter = null;
}

function emitterAvailable(db) {
  return !!loadEmitter(db);
}

// Für die internen Outbox-Routen (GET /api/internal/events/outbox-status, POST …/outbox-retry):
// der Emitter oder null, wenn Ereignisse aus sind. Lädt bei Bedarf wie emitStackEvent().
function currentEmitter(db) {
  return loadEmitter(db);
}

// Handler der Bibliothek (lib/stack-events.js outboxHandlers) — ohne Bibliothek null.
function outboxHandlers(db) {
  try {
    return require("@emha/stack-core/stack-events").outboxHandlers({ app: "status", getEmitter: () => loadEmitter(db) });
  } catch {
    return null;
  }
}

module.exports = { emitStackEvent, emitterAvailable, stopEmitter, resetEmitterForTests, currentEmitter, outboxHandlers };
