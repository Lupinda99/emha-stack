// Papierkorb: Kunden werden weich gelöscht (customers.deleted_at, siehe server.js) und nach einer
// Frist ENDGÜLTIG gelöscht — systemweit, in allen Apps. purgeExpired() ist die tägliche Aufräumung
// (server.js ruft sie beim Start und danach alle 24 h auf), purgeCustomerRow() ist der gemeinsame
// Kern, den auch die manuelle Aktion „Jetzt endgültig löschen" (POST /api/customers/:id/purge in
// server.js) verwendet.
//
// Was beim Purge passiert:
//   - Kontakte des Kunden werden HART gelöscht (keine Tombstones nötig: die Client-Bibliothek
//     erfährt vom Kunden-Tombstone selbst und räumt referenzierende Zeilen dann in den Apps ab).
//   - Notizen, custom_json, Adresse (Straße/PLZ/Ort/Land), E-Mail und Telefon werden geleert.
//   - Name und Nummer bleiben stehen — sie sind der Tombstone fürs Änderungsprotokoll und für die
//     Kundennummer, die z. B. auf alten Rechnungen steht.
//   - Zusammengeführte Kunden (merged_into) werden NIE gepurgt: ihr Tombstone ist bereits die
//     Weiche, an der die Client-Bibliothek Fremdschlüssel auf das Ziel umbiegt: ein Purge der
//     Quelle würde daran nichts ändern, aber das Ziel verlöre seine Herkunftsangabe.
"use strict";
const { nextVersion, logChange, getMeta, setMeta } = require("./db");
const { plural } = require("@emha/stack-core/plural");
const purgeQueue = require("./portal-purge-queue");
const ticketScrub = require("./ticket-scrub-queue");
const auditRedact = require("./audit-redact-queue");
const changes = require("./changes");

const TRASH_DAYS_DEFAULT = 30;
const TRASH_DAYS_MIN = 7;
const TRASH_DAYS_MAX = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

function trashDays(db) {
  const v = Number(getMeta(db, "trash_days"));
  return Number.isInteger(v) && v >= TRASH_DAYS_MIN && v <= TRASH_DAYS_MAX ? v : TRASH_DAYS_DEFAULT;
}

function validateTrashDays(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < TRASH_DAYS_MIN || n > TRASH_DAYS_MAX) {
    return { error: `Papierkorb-Frist muss zwischen ${TRASH_DAYS_MIN} und ${TRASH_DAYS_MAX} Tagen liegen` };
  }
  return { value: n };
}

function setTrashDays(db, raw) {
  const v = validateTrashDays(raw);
  if (v.error) return v;
  setMeta(db, "trash_days", v.value);
  return v;
}

// Ein Kunde, dessen Papierkorb-Frist abgelaufen ist (oder den ein Admin manuell purgt): Kontakte
// hart löschen, PII-Felder leeren, Name/Nummer als Tombstone behalten, Version erhöhen, protokollieren.
// Läuft NICHT selbst in einer Transaktion — der Aufrufer (purgeExpired oder die Route in server.js)
// entscheidet, ob mehrere Zeilen zusammen committet werden.
// Endgültig löschen heißt systemweit — dazu gehören seit der Operations Console auch die Spuren,
// die der Kunde in den Anzeige-Ebenen hinterlassen hat: Ereignisse (dort stehen Kundenname,
// Ticketnummern und Betreffe bis zu 180 Tage), Abgleich-Befunde und die „Zuletzt geöffnet"-Listen
// der Nutzer. Jede Tabelle für sich abgesichert: eine Datenbank, die einen Migrationsschritt noch
// nicht hat, darf den Purge nicht blockieren.
//
// Das Ereignis `customer.purged` schreibt der Aufrufer DANACH — es bleibt als einziges stehen und
// ist der Grabstein der Löschung, genau wie Name und Nummer in der Kundenzeile selbst.
function forgetCustomer(db, customerId) {
  const removed = { events: 0, findings: 0, prefs: 0 };
  try {
    removed.events = db.prepare("DELETE FROM events WHERE customer_id = ?").run(customerId).changes;
  } catch { /* Tabelle noch nicht migriert */ }
  try {
    removed.findings = db.prepare("DELETE FROM reconcile_findings WHERE customer_id = ?").run(customerId).changes;
  } catch { /* s. o. */ }
  // P13 on-offboarding: Einrichtungs-Zustand und Export-Pakete. Die ZIP-Dateien selbst räumt
  // cleanupExports() ab (verwaiste Dateien ohne Zeile, lib/export-package.js).
  try {
    db.prepare("DELETE FROM onboarding_steps WHERE customer_id = ?").run(customerId);
    db.prepare("DELETE FROM export_packages WHERE customer_id = ?").run(customerId);
  } catch { /* Migration 18 noch nicht gelaufen */ }
  try {
    const rows = db.prepare("SELECT username, json FROM console_prefs WHERE json LIKE ?").all(`%${customerId}%`);
    const update = db.prepare("UPDATE console_prefs SET json = ?, updated_at = ? WHERE username = ?");
    for (const r of rows) {
      let prefs;
      try {
        prefs = JSON.parse(r.json);
      } catch {
        continue;
      }
      let changed = false;
      if (Array.isArray(prefs.recentCustomers)) {
        const next = prefs.recentCustomers.filter((c) => !c || c.id !== customerId);
        if (next.length !== prefs.recentCustomers.length) {
          prefs.recentCustomers = next;
          changed = true;
        }
      }
      if (prefs.activeCustomer && prefs.activeCustomer.id === customerId) {
        prefs.activeCustomer = null;
        changed = true;
      }
      if (changed) {
        update.run(JSON.stringify(prefs), Date.now(), r.username);
        removed.prefs += 1;
      }
    }
  } catch { /* s. o. */ }
  return removed;
}

function purgeCustomerRow(db, row, { actor = null, app = null, now = Date.now() } = {}) {
  // Review 2026-09-24, Befund 9: jeder Kontakt dieses Kunden verliert beim endgültigen Löschen
  // seine Spuren im Kundenportal (Sitzungen/Token, pseudonymisiertes Prüfprotokoll) -- die Ids
  // VOR dem harten Löschen sichern und in die Warteschlange eintragen; der Versuch selbst läuft
  // asynchron außerhalb dieser (synchronen) Transaktion, siehe die Aufrufer in server.js.
  const contactRows = db.prepare("SELECT id, name, email, merged_into, purged_at FROM contacts WHERE customer_id = ?").all(row.id);
  for (const c of contactRows) {
    purgeQueue.queue(db, c.id);
    // Audit E3: auch im Service Desk (Melder, Mail-Protokoll, Tickets beim Sammelkunden) — wie beim
    // Anonymisieren eines einzelnen Kontakts. Nicht für zusammengeführte (die Person lebt im Ziel
    // weiter) und nicht für schon anonymisierte (dort ist der Auftrag bereits erteilt).
    if (!c.merged_into && !c.purged_at) ticketScrub.queue(db, c.id, c.email);
    // Tiefe-Runde 2026-09-26: Namen der Ansprechpartner auch aus den Zusammenfassungen des
    // Protokolls nehmen — die Zeilen selbst verschwinden gleich (hart gelöscht, s. o.).
    changes.scrubContact(db, { contactId: c.id, customerId: row.id, name: c.name });
  }
  changes.scrubCustomer(db, row.id);
  db.prepare("DELETE FROM contacts WHERE customer_id = ?").run(row.id);
  require("./customer-logos").remove(db, row.id);
  require("./groups").forget(db, row.id);
  forgetCustomer(db, row.id);
  clearCustomerFields(db, row.id, now);
  logChange(db, row.id, { actor, app, ts: now, summary: "Endgültig gelöscht" });
  // Paket H1: Details dieses Kunden im zentralen Protokoll (settings) in allen Apps schwärzen —
  // vorgemerkt im selben Schreibvorgang, gemeldet von auditRedact.retry (Aufrufer bzw. täglicher Lauf).
  auditRedact.queue(db, row.id);
  // Audit E4: Kunden, die (auch über mehrere Stufen) in diesen hier zusammengeführt wurden, tragen
  // ihre alten Stammdaten (Adresse, E-Mail, Notizen, Abrechnung, Logo) noch in der Tombstone-Zeile.
  // Sie werden selbst nie gepurgt (purgeExpired schließt merged_into aus) — also gehen sie mit dem
  // Ziel. Name, Nummer und merged_into bleiben als Weiche stehen.
  for (const sourceId of mergedSourcesOf(db, row.id)) {
    changes.scrubCustomer(db, sourceId);
    require("./customer-logos").remove(db, sourceId);
    require("./groups").forget(db, sourceId);
    forgetCustomer(db, sourceId);
    clearCustomerFields(db, sourceId, now);
    auditRedact.queue(db, sourceId);
  }
  return db.prepare("SELECT * FROM customers WHERE id = ?").get(row.id);
}

function clearCustomerFields(db, customerId, now) {
  db.prepare(
    `UPDATE customers SET purged_at = ?, updated_at = ?, version = ?,
       notes = NULL, custom_json = '{}', street = NULL, zip = NULL, city = NULL, country = NULL,
       email = NULL, phone = NULL, owner = NULL,
       billing_name = NULL, billing_street = NULL, billing_zip = NULL, billing_city = NULL, billing_country = NULL,
       billing_email = NULL
     WHERE id = ?`
  ).run(now, now, nextVersion(db), customerId);
}

// Alle noch nicht gepurgten Quellen, die direkt oder über Zwischenstufen in `customerId` aufgingen.
function mergedSourcesOf(db, customerId) {
  const out = [];
  const seen = new Set([customerId]);
  const stmt = db.prepare("SELECT id FROM customers WHERE merged_into = ? AND purged_at IS NULL");
  for (let i = 0, todo = [customerId]; i < todo.length; i++) {
    for (const s of stmt.all(todo[i])) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s.id);
      todo.push(s.id);
    }
  }
  return out;
}

// Täglicher Job: alle Kunden, deren Frist abgelaufen ist. `now` ist injizierbar, damit Tests ohne
// echtes Warten die Grenze prüfen können (deleted_at < now - trashDays*Tag, streng kleiner — auf
// der Grenze selbst ist die Frist noch NICHT abgelaufen).
function purgeExpired(db, now = Date.now()) {
  const cutoff = now - trashDays(db) * DAY_MS;
  const due = db
    .prepare("SELECT * FROM customers WHERE deleted_at IS NOT NULL AND deleted_at < ? AND purged_at IS NULL AND merged_into IS NULL")
    .all(cutoff);
  const purged = db.transaction(() => {
    let n = 0;
    for (const row of due) {
      purgeCustomerRow(db, row, { actor: null, app: "customers", now });
      n++;
    }
    return n;
  })();
  // Tiefe-Runde 2026-09-26 (Paket 3): einzeln entfernte Ansprechpartner nach derselben Frist
  // anonymisieren statt sie unbefristet im Papierkorb zu halten (lib/contacts.js).
  const contactsAnonymized = db.transaction(() => require("./contacts").purgeExpiredContacts(db, { now, days: trashDays(db) }))();
  return { purged, contactsAnonymized };
}

// Beim Start einmal laufen lassen und danach alle 24 h — `unref()`, damit der Timer den Prozess
// nicht am Beenden hindert (Tests rufen diese Funktion nie auf, sie nutzen purgeExpired direkt).
// `extra` hängt weitere Aufräumarbeiten an denselben Takt (Aufbewahrungsfrist der Ereignisbasis,
// lib/console/events.js). Ein Fehler dort darf die Papierkorb-Aufräumung nicht mitreißen.
// Review 2026-09-24, Befund 9: derselbe Takt versucht auch jeden noch offenen Portal-Purge erneut
// (lib/portal-purge-queue.js) -- `portalAdmin` ist injizierbar (Tests), sonst der echte Client.
function schedulePurge(db, { intervalMs = DAY_MS, log = console, extra = null, portalAdmin = require("./portal-admin-client") } = {}) {
  function run() {
    try {
      const result = purgeExpired(db);
      if (result.purged) log.log(`customers: ${plural(result.purged, "Kunde", "Kunden")} endgültig gelöscht (Papierkorb-Frist abgelaufen)`);
      if (result.contactsAnonymized) log.log(`customers: ${result.contactsAnonymized} Ansprechpartner anonymisiert (Papierkorb-Frist abgelaufen)`);
    } catch (err) {
      log.error("customers: purgeExpired fehlgeschlagen:", err);
    }
    try {
      purgeQueue.retry(db, { portalAdmin, log });
    } catch (err) {
      log.error("customers: erneuter Portal-Purge fehlgeschlagen:", err);
    }
    // Nahtstellen R3 (S2-Audit Bug 3): Debitor-Konflikte auch im täglichen Lauf, nicht nur beim
    // Start — Befund „debitor-konflikt" auf- bzw. zumachen, UNIQUE-Index nachziehen, sobald es geht.
    try {
      require("./db").ensureDebtorUniqueIndex(db);
    } catch (err) {
      log.error("customers: Debitor-Abgleich fehlgeschlagen:", err);
    }
    // Re-Audit R2, R-T3: Anonymisierungen, die der Service Desk noch nicht bestätigt hat.
    ticketScrub.retry(db, { log }).catch((err) => log.error("customers: Anonymisierung im Service Desk fehlgeschlagen:", err));
    // Paket H1: Schwärzungen im zentralen Protokoll, die settings noch nicht bestätigt hat.
    auditRedact.retry(db, { log }).catch((err) => log.error("customers: Schwärzung im zentralen Protokoll fehlgeschlagen:", err));
    if (typeof extra === "function") {
      try {
        extra(db);
      } catch (err) {
        log.error("customers: zusätzliche Aufräumung fehlgeschlagen:", err);
      }
    }
  }
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return timer;
}

module.exports = {
  TRASH_DAYS_DEFAULT, TRASH_DAYS_MIN, TRASH_DAYS_MAX,
  trashDays, validateTrashDays, setTrashDays,
  purgeCustomerRow, purgeExpired, schedulePurge, forgetCustomer,
};
