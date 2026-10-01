"use strict";
// Textbausteine mit Variablen (D3, 2026-10-01): löst {{kunde}}, {{ticket.nummer}} … serverseitig auf.
//
//  - Ergebnis ist reiner Text, nie HTML: Werte verlieren Steuerzeichen und Zeilenumbrüche, werden auf
//    200 Zeichen gekürzt und nie ein zweites Mal ausgewertet (ein Betreff mit „{{kunde}}" bleibt Text).
//    Wohin der Text geht (Kommentarfeld, Mail), maskiert die jeweilige Stelle wie jeden anderen Text.
//  - Unbekannte Variablen (nicht im Katalog) und bekannte ohne Wert (kein Ansprechpartner, keine
//    Frist) bleiben als [?name] sichtbar — die Vorschau in der Oberfläche macht sie kenntlich. Die
//    Automatik (kein Mensch sieht vorher drauf) setzt stattdessen nichts ein: markMissing: false.
//  - Keine Zugangsdaten: der Katalog (public/reply-template-core.js) kennt keine Variable dafür.
//  - Die frühere Schreibweise {kunde} {ticket} {melder} {ich} gilt weiter (Vorlagen von vor D3).
//
// Rein und ohne Datenbank; server.js baut den Kontext (contextFrom) aus den Zeilen.
const CORE = require("../public/reply-template-core");

const VALUE_MAX = 200;
const TZ = "Europe/Berlin";
const KNOWN = new Set(CORE.VARIABLES.map((v) => v.key));

// Eine Variable: {{name}} mit Leerraum erlaubt; Name aus Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich.
const TOKEN = /\{\{\s*([A-Za-z0-9äöüÄÖÜß_.-]{1,60})\s*\}\}|\{(kunde|ticket|melder|ich)\}/g;

function clean(value) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, VALUE_MAX);
}

const DATE_FMT = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const TIME_FMT = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function formatDate(ms) {
  return DATE_FMT.format(new Date(ms));
}
function formatDateTime(ms) {
  return `${formatDate(ms)}, ${TIME_FMT.format(new Date(ms))} Uhr`;
}

// Werte je Variable aus den Zeilen des Tickets. Alles optional; was fehlt, bleibt "".
//   ticket: Zeile aus `tickets` (number, title, sla_resolve_due_at, due_at)
//   contactName: Name des Ansprechpartners (Kontakt des Kunden), reporterName: Melder des Tickets
//   actorName: wer den Baustein einfügt; companyName/brandName: eigene Firma
//   ticketLabel: Nummer ohne Ticket (z. B. die Angebotsnummer, wenn der Baustein in einem Angebot eingefügt wird)
function contextFrom({ ticket = null, customerName = "", contactName = "", reporterName = "", actorName = "", companyName = "", brandName = "", ticketLabel = "", now = Date.now() } = {}) {
  const person = clean(contactName) || clean(reporterName);
  const contact = CORE.splitName(person);
  const me = CORE.splitName(actorName);
  const due = ticket && (ticket.sla_resolve_due_at || ticket.due_at);
  return {
    kunde: clean(customerName),
    "ansprechpartner.vorname": clean(contact.first),
    "ansprechpartner.name": person,
    // Der Kundenstamm kennt keine Anrede (Herr/Frau): neutral „Guten Tag" + Name, nie geraten.
    "ansprechpartner.anrede": person ? clean(`Guten Tag ${person}`) : "Guten Tag",
    "ticket.nummer": ticket && ticket.number != null ? `T-${ticket.number}` : clean(ticketLabel),
    "ticket.betreff": clean(ticket && ticket.title),
    "techniker.name": clean(actorName),
    "techniker.vorname": clean(me.first),
    firma: clean(companyName) || clean(brandName),
    heute: formatDate(now),
    frist: due ? formatDateTime(due) : "",
  };
}

// → { text, used, unknown, missing }: used = ersetzte Variablen, unknown = nicht im Katalog,
// missing = im Katalog, aber ohne Wert.
function resolve(body, context, { markMissing = true } = {}) {
  const used = new Set();
  const unknown = new Set();
  const missing = new Set();
  const ctx = context || {};
  const text = String(body == null ? "" : body).replace(TOKEN, (whole, name, legacy) => {
    const typed = legacy || name;
    const key = legacy ? CORE.LEGACY[legacy] : String(name).toLowerCase();
    if (!KNOWN.has(key)) {
      unknown.add(typed);
      return markMissing ? `[?${typed}]` : "";
    }
    const value = Object.prototype.hasOwnProperty.call(ctx, key) ? ctx[key] : "";
    if (!value) {
      missing.add(key);
      return markMissing ? `[?${key}]` : "";
    }
    used.add(key);
    return value;
  });
  return { text, used: [...used], unknown: [...unknown], missing: [...missing] };
}

module.exports = { resolve, contextFrom, formatDate, formatDateTime, VALUE_MAX, ...CORE };
