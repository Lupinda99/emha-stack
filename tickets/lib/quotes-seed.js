"use strict";
// Demo-Angebote für die Musterbau GmbH (seed-demo.js): ein Entwurf, ein versendetes und ein
// angenommenes Angebot — damit Liste, Akte, Portal und Kundenakte-Kachel gefüllt aussehen.
// Idempotent: erkannt über demo = 1 und den Betreff der ersten Version; ein zweiter Lauf legt nichts
// doppelt an. Der Entwurf hat (wie jeder Entwurf) noch keine Nummer; die beiden anderen bekommen
// sie beim Festschreiben. Es geht nie eine Mail raus, die Zustände werden direkt gesetzt (Adressen example.invalid).
const Q = require("./quotes");

const DAY = 24 * 60 * 60 * 1000;

// state: entwurf | versendet | angenommen. daysAgo: Alter der Anlage (versendet: 3 Tage nach der
// Anlage, angenommen: 2 Tage danach). linkedTicket: Titel eines Demo-Tickets, auf das der Auftrag geht.
const DEMO_QUOTES = [
  {
    state: "entwurf", daysAgo: 1, subject: "Erweiterung des Netzwerks im Bauhof",
    items: [
      { name: "Switch 24 Port PoE", articleNo: "SW-24P", quantity: 2, unit: "Stk", unitPriceCents: 45900 },
      { name: "WLAN Access Point", articleNo: "AP-AX", description: "Wi-Fi 6, Deckenmontage", quantity: 4, unit: "Stk", unitPriceCents: 18900 },
      { name: "Installation und Konfiguration", quantity: 6, unit: "h", unitPriceCents: 9500 },
      { name: "Kabelmaterial und Kleinteile", quantity: 1, unit: "Pausch.", unitPriceCents: 12000 },
    ],
  },
  {
    state: "versendet", daysAgo: 6, subject: "Erneuerung der Datensicherung im Büro",
    items: [
      { name: "Backup-Appliance 8 TB", articleNo: "BK-8T", quantity: 1, unit: "Stk", unitPriceCents: 129000 },
      { name: "Einrichtung und Wiederherstellungstest", quantity: 4, unit: "h", unitPriceCents: 9500, discountBp: 1000 },
      { name: "Überwachung der Datensicherung im ersten Jahr", description: "Tägliche Kontrolle und Meldung bei Fehlern", quantity: 1, unit: "Pausch.", unitPriceCents: 48000, optional: true },
    ],
  },
  {
    state: "angenommen", daysAgo: 14, subject: "Austausch der Firewall im Bauhof", linkedTicket: "VPN-Zugang für neuen Polier einrichten",
    items: [
      { name: "Firewall-Appliance", articleNo: "FW-200", quantity: 1, unit: "Stk", unitPriceCents: 89000 },
      { name: "Lizenz Security-Suite, 3 Jahre", articleNo: "FW-LIC-3", quantity: 1, unit: "Stk", unitPriceCents: 54000 },
      { name: "Inbetriebnahme vor Ort", quantity: 3.5, unit: "h", unitPriceCents: 9500 },
    ],
  },
];

function seedQuotes(db, { now = Date.now(), dryRun = false, customerName = "Musterbau GmbH", contacts = null } = {}) {
  const result = { created: 0, existing: 0 };
  const customer = db.prepare("SELECT id, central_id FROM customers WHERE name = ?").get(customerName);
  if (!customer) {
    // Trockenlauf ohne den Demo-Kunden: zählt, was der echte Lauf anlegen würde.
    if (dryRun) result.created = DEMO_QUOTES.length;
    return result;
  }
  const contact = Array.isArray(contacts) && customer.central_id
    ? contacts.find((c) => c && String(c.customerId) === String(customer.central_id) && c.email)
    : null;
  const person = contact
    ? { contactCentralId: String(contact.id), contactName: contact.name || "", contactEmail: contact.email }
    : { contactCentralId: null, contactName: "Bauleitung Musterbau", contactEmail: "bauleitung@musterbau.example.invalid" };

  // Älteste zuerst: die Nummer entsteht beim Versand, so bleibt die Reihe auch zeitlich geordnet.
  for (const def of [...DEMO_QUOTES].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const exists = db.prepare(
      `SELECT q.id FROM quotes q JOIN quote_versions v ON v.quote_id = q.id AND v.version = 1 WHERE q.demo = 1 AND q.customer_ref = ? AND v.subject = ?`
    ).get(customer.id, def.subject);
    if (exists) { result.existing += 1; continue; }
    result.created += 1;
    if (dryRun) continue;
    const created = now - def.daysAgo * DAY;
    const items = Q.validateItems(def.items).value;
    const ticket = def.linkedTicket ? db.prepare("SELECT id FROM tickets /* mit Papierkorb: Demo-Seed legt gelöschte Demo-Tickets nicht neu an */ WHERE customer_id = ? AND title = ?").get(customer.id, def.linkedTicket) : null;
    const id = Q.createQuote(db, {
      customerId: customer.id, ticketId: ticket ? ticket.id : null, demo: true, actor: "a.schmidt", now: created, items,
      header: { subject: def.subject, ...person, validUntil: Q.addDays(Q.dayIso(created), Q.VALID_DAYS_DEFAULT) },
    });
    if (def.state === "entwurf") continue;
    const sentAt = created + 1 * DAY;
    Q.lockAndMarkSent(db, id, { actor: "a.schmidt", to: person.contactEmail, company: { name: "Beispiel IT GmbH" }, now: sentAt });
    if (def.state === "versendet") continue;
    const decidedAt = sentAt + 2 * DAY;
    Q.decide(db, id, { action: "annehmen", channel: "portal", name: person.contactName || "Bauleitung Musterbau", contactId: person.contactCentralId, ip: "203.0.113.20", version: 1, now: decidedAt });
    Q.createOrder(db, id, {
      now: decidedAt,
      createTicket: () => ({ error: "Demo-Auftrag ohne Ticket" }),
      insertMaterial: (t, v, { actor, now: at }) => db.prepare(
        `INSERT INTO ticket_materials (ticket_id, customer_id, name, article_no, quantity, unit, unit_price_cents, serial_no, note, used_on, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
      ).run(t.id, t.customer_id, v.name, v.articleNo, v.quantity, v.unit, v.unitPriceCents, v.note, Q.dayIso(at), actor || null, at, at).lastInsertRowid,
      addEvent: (ticketId, actor, kind, payload, at) => db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)").run(ticketId, actor || null, kind, JSON.stringify(payload || {}), at),
    });
    // Beschaffung: die Firewall ist bestellt, der Rest noch offen.
    const lines = db.prepare("SELECT item_key FROM quote_lines WHERE quote_id = ? ORDER BY position").all(id);
    if (lines.length) Q.setProcurement(db, id, { itemKey: lines[0].item_key, status: "bestellt", actor: "a.schmidt", now: decidedAt + DAY });
  }
  return result;
}

module.exports = { seedQuotes, DEMO_QUOTES };
