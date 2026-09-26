"use strict";

// Kundenkontext einer Prüfung (Tiefe-Paket lookup-go-tiefe, L-3). Die Oberfläche schickt bei jeder
// Prüfung optional `customerCentralId` (und den angezeigten Namen) mit — aus dem Kundenfeld über
// dem Formular oder aus dem Shell-Kunden (?customer=). Der Verlauf merkt sich damit, für welchen
// Kunden geprüft wurde; die Kundenakte zeigt es.
//
// Ablehnend VOR der Prüfung (Bauregel 16): eine Kennung, die der Kundenstamm nicht kennt oder die
// im Papierkorb liegt, ergibt 400 — nie still „ohne Kunde“ gespeichert. Ist der Kundenstamm nicht
// erreichbar, zählt der mitgeschickte Name (wie beim Watchlist-Formular), die Kennung bleibt.

const { TRASH_MESSAGE } = require("./customer-trash");

const MAX_NAME = 100;

async function resolveCheckCustomer(body, proxy) {
  const id = String((body && body.customerCentralId) || "").trim();
  if (!id) return { ok: true, customer: null };
  if (id.length > 100) return { ok: false, status: 400, error: "Unbekannter Kunde" };
  const trashed = await proxy.trashedIds();
  if (trashed && trashed.has(id)) return { ok: false, status: 400, error: TRASH_MESSAGE };
  const known = await proxy.list();
  if (known.available) {
    const hit = known.customers.find((c) => String(c.id) === id);
    if (!hit) return { ok: false, status: 400, error: "Unbekannter Kunde" };
    return { ok: true, customer: { id, name: hit.name } };
  }
  const name = String((body && body.customerName) || "").trim().slice(0, MAX_NAME) || null;
  return { ok: true, customer: { id, name } };
}

module.exports = { resolveCheckCustomer };
