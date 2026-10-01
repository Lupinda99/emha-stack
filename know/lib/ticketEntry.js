"use strict";
// Baut aus einem gelösten/geschlossenen Ticket (tickets, POST /api/internal/entries/from-ticket,
// Mehr-Menü "Als Wissensartikel übernehmen", Ausbau-Playbook Paket B "know-aus-ticket") den Rohtext
// für die KI-Strukturierung -- und, ohne ANTHROPIC_API_KEY, gleich einen Entwurf direkt aus Titel/
// Text statt eines Fehlers (Bauregel 17, CLAUDE.md: "Ohne ANTHROPIC_API_KEY: Eintrag ohne KI aus
// Titel/Text anlegen"). Reine, DB-/Netz-freie Bausteine, damit sie ohne Postgres/Anthropic testbar
// sind (gleiche Bauart wie lib/entryInput.js, lib/customersInternal.js) -- server.js ruft nur diese
// und die schon vorhandenen normalizeStructured()/validateEntryInput() auf.
const { maskText } = require("../public/sensitiveData");
const { getTemplate } = require("./templates");

const TITLE_MAX = 200; // wie entries.title / entryInput.LIMITS.title
const COMMENT_MAX = 4000; // je Kommentar, damit ein einzelner Wall-of-Text nicht den ganzen Rohtext frisst
const COMMENTS_MAX = 200;
const RAW_INPUT_MAX = 20000; // gleiche Grenze wie entryInput.LIMITS.rawInput/.context
const STEP_MAX = 10000; // wie entryInput.LIMITS.step
const MIN_TEXT_LEN = 10; // gleiche Grenze wie MIN_INPUT_LEN in server.js /api/structure

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim() !== "";
}

// Ablehnender Schritt VOR jeder Verarbeitung (Bauregel 16): ein Titel ist Pflicht, und es muss
// mindestens ein bisschen Text (Beschreibung oder ein Kommentar) übrig bleiben -- sonst gibt es
// nichts zu strukturieren. Der optionale Kunde ist NUR gültig, wenn zentrale ID UND Name mitkommen
// (sonst bliebe visibility="kunde" ohne brauchbaren Kundennamen hängen, siehe lib/visibility.js).
function validateTicketPayload(body) {
  const b = body || {};
  if (!isNonEmptyString(b.title)) return { error: "title fehlt" };
  const title = b.title.trim().slice(0, TITLE_MAX);
  const description = typeof b.description === "string" ? b.description.trim() : "";
  const commentsIn = Array.isArray(b.comments) ? b.comments : [];
  const comments = commentsIn
    .filter((c) => c && typeof c.body === "string" && c.body.trim())
    .slice(0, COMMENTS_MAX)
    .map((c) => ({
      author: typeof c.author === "string" ? c.author.trim().slice(0, 200) : "",
      body: c.body.trim().slice(0, COMMENT_MAX),
      internal: c.internal === true,
    }));
  const textLen = description.length + comments.reduce((n, c) => n + c.body.length, 0);
  if (textLen < MIN_TEXT_LEN) {
    return { error: "Zu wenig Text im Ticket, um einen Wissensartikel zu erzeugen." };
  }
  let customer = null;
  if (b.customer && typeof b.customer === "object") {
    const centralId = typeof b.customer.centralId === "string" ? b.customer.centralId.trim().slice(0, 100) : "";
    const name = typeof b.customer.name === "string" ? b.customer.name.trim().slice(0, 200) : "";
    if (centralId && name) customer = { centralId, name };
  }
  const ticket = {
    number: b.ticket && b.ticket.number != null ? String(b.ticket.number).slice(0, 20) : "",
    url: b.ticket && typeof b.ticket.url === "string" ? b.ticket.url.slice(0, 500) : "",
  };
  return { value: { title, description, comments, customer, ticket } };
}

// Rohtext fürs Modell bzw. für den Entwurf ohne KI: Beschreibung zuerst, dann die Kommentare in
// Reihenfolge, jeweils mit Autor -- Zeitbuchungen/Anhänge kommen von tickets erst gar nicht mit
// (siehe dort, lib/know-entry.js). Passwort-/Token-/IP-Muster werden hier maskiert (dieselbe
// Erkennung wie im Composer, public/sensitiveData.js), BEVOR der Text das Modell sieht oder als
// raw_input gespeichert wird -- weder das Modell noch ein später geöffneter Eintrag sollen ein im
// Ticket stehen gebliebenes Passwort zeigen.
function buildRawInput({ title, description, comments }) {
  const parts = [`Ticket: ${title}`];
  if (description) parts.push(`Problembeschreibung:\n${description}`);
  for (const c of comments || []) {
    parts.push(`${c.internal ? "Interne Notiz" : "Kommentar"}${c.author ? ` von ${c.author}` : ""}:\n${c.body}`);
  }
  return maskText(parts.join("\n\n")).slice(0, RAW_INPUT_MAX);
}

// Entwurf ohne KI (kein ANTHROPIC_API_KEY): kein Fehler, sondern ein einfacher Eintrag direkt aus
// Titel/Text -- Kategorie "Sonstiges" (die KI wählt sonst aus CATEGORIES, hier gibt es keine
// Einordnung ohne sie), der maskierte Rohtext als Kontext, jede Beschreibung/jeder Kommentar als
// eigener Lösungsschritt.
function fallbackStructured({ title, description, comments }, rawInput) {
  const steps = [];
  if (description) steps.push(maskText(description).slice(0, STEP_MAX));
  for (const c of comments || []) steps.push(maskText(c.body).slice(0, STEP_MAX));
  return {
    title: title.slice(0, TITLE_MAX),
    category: "Sonstiges",
    context: rawInput.slice(0, RAW_INPUT_MAX),
    solution_steps: steps.length ? steps : [rawInput.slice(0, STEP_MAX)],
    tags: [],
    possible_duplicate_of: null,
  };
}

// Wohin ein Eintrag aus einem Ticket kommt (P8 "wissen-aus-ticket"): Vorlage Störung/Lösung, noch nie
// geprüft -- er steht damit sofort in "Prüfung fällig" (lib/review-due.js) -- und NIE im Kundenportal
// (portal_visible bleibt ausdrücklich false; das Portal sieht Einträge nur mit portal_visible). Mit
// bekanntem Ticket-Kunden (zentrale Kennung UND Name, siehe validateTicketPayload) bleibt der
// Kundenbezug erhalten: Sichtbarkeit "kunde" mit customer/customer_central_id, wie vor P8 -- daran
// hängen Verknüpft-Chip, Kundenzähler und Papierkorb-Filter. Sonst "intern" ohne Kundenbezug.
// Der Rückverweis bleibt über ticket_number/ticket_url.
function ticketEntryPlacement(customer) {
  const known = !!(customer && customer.centralId && customer.name);
  return {
    visibility: known ? "kunde" : "intern",
    customer: known ? customer.name : "",
    centralId: known ? customer.centralId : null,
    template: getTemplate("stoerung_loesung").key,
    lastVerifiedAt: null,
    portalVisible: false,
  };
}

module.exports = {
  validateTicketPayload,
  buildRawInput,
  fallbackStructured,
  ticketEntryPlacement,
  TITLE_MAX,
  MIN_TEXT_LEN,
};
