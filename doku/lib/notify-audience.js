"use strict";
// Kundenkreis für Mitteilungen über settings (/api/internal/notify, Spec „Rechte je Kunde" 4.5, P7).
//
// Vertrag mit settings (kk2-rest, Paket 3): settings filtert die Mitglieder einer GRUPPE mit dem
// Kundenkreis (bei SCOPE_ENFORCE log/on von settings).
//   - customerId = ZENTRALE Kennung des Kunden → nur Konten, die diesen Kunden sehen (Superuser und
//     „alle" immer).
//   - ohne customerId → nur Unbeschränkte und Superuser,
//   - außer noCustomer: true — Zusicherung der App, dass Betreff und Text keinen Kunden nennen
//     (nie zusammen mit customerName).
// Daraus folgt für doku:
//   - Mitteilung über genau einen Kunden → dessen zentrale Kennung (forCustomer/forCustomers).
//   - Sammelmitteilung über mehrere Kunden (Fristen-Digest, Erinnerungen, Monatsbericht) → ohne
//     Kennung, also nur an Unbeschränkte. Je Kunde aufteilen hieße für Unbeschränkte eine Mail je
//     Kunde statt einer — Betreiberentscheidung (Bericht).
//   - Kunde ohne zentrale Kennung → ohne Kennung (nur Unbeschränkte; strenger, nie offener).
//   - noCustomer setzt doku nirgends: die einzige Meldung ohne Kunden (Agent-Eingang gestört) nennt
//     Zahlen über alle Kunden und bleibt deshalb bei den Unbeschränkten.
// Feste Adressen, Rufnummern und Kanäle einer Regel laufen nicht über die Gruppenauflösung und
// bleiben unverändert. Bei SCOPE_ENFORCE=off filtert settings nicht — dann ändert die Kennung nichts
// an den Empfängern.

// Kennung für eine Mitteilung über genau einen Kunden (zentrale Kennung oder leer).
function forCustomer(central) {
  return central ? String(central) : undefined;
}

// Kennung für eine Mitteilung über die lokalen Kunden `localIds`. centralOf(ids) → Map lokale
// ID → zentrale Kennung; wird nur bei genau einem Kunden gefragt.
async function forCustomers(localIds, centralOf) {
  const ids = [...new Set((localIds || []).filter((x) => x != null).map(Number))];
  if (ids.length !== 1 || !centralOf) return undefined;
  try {
    const m = await centralOf(ids);
    return forCustomer(m && m.get(ids[0]));
  } catch {
    return undefined; // unbekannt = nur Unbeschränkte
  }
}

// Map lokale Kunden-ID → zentrale Kennung.
function centralLookup(db) {
  return async (ids) => {
    const { rows } = await db.query(`SELECT id, central_id FROM customers WHERE id = ANY($1::int[])`, [ids]);
    return new Map(rows.filter((r) => r.central_id).map((r) => [Number(r.id), r.central_id]));
  };
}

module.exports = { forCustomer, forCustomers, centralLookup };
