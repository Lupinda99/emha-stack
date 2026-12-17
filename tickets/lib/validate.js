// Validierung als eigener, ablehnender Schritt vor dem Persistieren. Jede Funktion liefert
// { error } (deutscher Text für ein 400) oder { value } mit bereinigten Feldern — nie beides.
const { PRIORITIES } = require("./sla");
const { KINDS, PERIODS, isIsoDay } = require("./contracts");
const { INTERVALS } = require("./recurring");
const AUTOMATIONS = require("./automations");
const { TRIGGERS } = AUTOMATIONS;
const TRAVEL = require("./travel");
const AT = require("./activity-types");
const RMM_RULES = require("./rmm-rules");
const BC = require("@emha/stack-core/business-calendar");

const STATUSES = ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"];
const CATEGORY_SUGGESTIONS = ["Störung", "Anfrage", "Änderung", "Projekt"];

// Feste Palette für Tag-Farben: jeder Name zeigt auf ein vorhandenes Zustandstoken im
// Designsystem. Keine freien Hex-Werte — sonst entstehen Farben, die im dunklen Thema
// unlesbar sind. Die Farbe kommt zum Text dazu, sie ersetzt ihn nie.
const TAG_COLORS = ["grau", "blau", "gruen", "gelb", "rot"];

const LIMITS = {
  name: 120,
  title: 200,
  short: 200,
  email: 254,
  description: 20000,
  comment: 20000,
  notes: 5000,
  category: 60,
  username: 150,
  tag: 40,
  tagsPerTicket: 20,
  checklistItem: 200,
  checklistItems: 50,
  attachmentsPerComment: 5,
  signature: 1000,
  bulkTickets: 200,
  teamMembers: 200,
  teamMemberName: 100,
  publicReply: 5000,
  automationName: 120,
  automationComment: 2000,
  automationDays: 365,
  activityDescription: 2000,
  activityNote: 2000,
  materialName: 200,
  materialArticleNo: 100,
  materialSerial: 100,
  materialNote: 2000,
};

// Höchstpreis einer Materialposition: 1.000.000 € in Cent (netto).
const MAX_UNIT_PRICE_CENTS = 100000000;

// Verknüpfungsarten zwischen zwei Tickets. Die Richtung steckt in der Zeile (a → b): „blockiert"
// liest sich von der Gegenseite als „wird blockiert von".
const LINK_KINDS = ["bezug", "duplikat", "blockiert", "reklamation"];

// Quellen eines Tickets — Bedingung einer Automatisierungsregel.
// Sichtbarkeit eines Tickets im Kundenportal: automatisch (Stichtag), freigegeben (auch ein älteres
// Ticket), verborgen (nie, auch nicht nach dem Stichtag).
const PORTAL_MODES = ["automatisch", "freigegeben", "verborgen"];
const SOURCES = ["intern", "formular", "email", "wartungsplan", "portal", "monitoring", "telefon"];

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;

function str(v, max) {
  if (v == null) return "";
  return String(v).trim().slice(0, max);
}
function optStr(v, max) {
  const s = str(v, max);
  return s === "" ? null : s;
}
// Einzeilige Felder (Titel, Betreff, Namen, Kategorie): Zeilenumbrüche und Steuerzeichen werden zu
// einem Leerzeichen, damit weder Tabellenzelle, E-Mail-Betreff noch CSV eine zweite Zeile bekommen.
function line(v, max) {
  if (v == null) return "";
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\x00-\x1f\x7f]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max);
}
function optLine(v, max) {
  const s = line(v, max);
  return s === "" ? null : s;
}
function tooLong(v, max) {
  return v != null && String(v).trim().length > max;
}
// Eine Kennung aus dem Client ist nur als ganze positive Zahl brauchbar; alles andere ergibt
// `null`. Den deutschen Fehlertext setzt der Aufrufer — nur er weiß, um welches Feld es geht.
function posInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}
// Gruppe am Ticket: undefined = nicht angegeben, null/"" = keine Gruppe, sonst eine positive Id.
// Ob es die Gruppe gibt, prüft der Server gegen die Tabelle.
function teamIdField(v) {
  if (v === undefined) return { value: undefined };
  if (v === null || v === "") return { value: null };
  const id = posInt(v);
  return id == null ? { error: "Ungültige Gruppe" } : { value: id };
}
// „Das Feld wurde angegeben": undefined, null und der leere String heißen alle „nicht ändern".
function given(v) {
  return v !== undefined && v !== null && v !== "";
}
// Aktiv ist der Standard: nur ein ausdrückliches Nein (false, 0, "0" aus einem Formularfeld)
// schaltet ab. Ein fehlendes Feld bedeutet nie „inaktiv".
function activeFlag(v) {
  return v === false || v === 0 || v === "0" ? 0 : 1;
}

function validateCustomer(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.name);
  if (!name) return { error: "Name erforderlich" };
  if (tooLong(b.name, LIMITS.name)) return { error: `Name darf höchstens ${LIMITS.name} Zeichen haben` };
  const contactEmail = optStr(b.contactEmail, LIMITS.email);
  if (contactEmail && !EMAIL_RE.test(contactEmail)) return { error: "Kontakt-E-Mail ist keine gültige Adresse" };
  if (tooLong(b.notes, LIMITS.notes)) return { error: `Notizen dürfen höchstens ${LIMITS.notes} Zeichen haben` };
  // P16 csat: Schalter „Zufriedenheitsabfrage per Mail“; fehlt das Feld, bleibt der Wert unberührt.
  if (b.csatEnabled !== undefined && typeof b.csatEnabled !== "boolean") return { error: "csatEnabled muss true oder false sein" };
  return {
    value: {
      name,
      contactName: optLine(b.contactName, LIMITS.short),
      contactEmail,
      notes: optStr(b.notes, LIMITS.notes),
      csatEnabled: b.csatEnabled,
    },
  };
}

function parseSlaTable(input, label) {
  if (input == null || input === "") return { value: null };
  if (typeof input !== "object") return { error: `${label} muss ein Objekt mit Stunden je Priorität sein` };
  const out = {};
  for (const prio of PRIORITIES) {
    const raw = input[prio];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || n > 8760) return { error: `${label}: Stunden für "${prio}" müssen zwischen 0 und 8760 liegen` };
    out[prio] = n;
  }
  return { value: Object.keys(out).length ? out : null };
}

// Geldbetrag in ganzen Cent, leer = null. Obergrenze wie beim Material (1.000.000 €).
function centsField(v, label) {
  if (v == null || v === "") return { value: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > MAX_UNIT_PRICE_CENTS) return { error: `${label} muss ein Betrag zwischen 0 und 1.000.000 € sein` };
  return { value: n };
}

function validateContract(body) {
  const b = body || {};
  const customerId = Number(b.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) return { error: "Kunde erforderlich" };
  const name = line(b.name, LIMITS.name);
  if (!name) return { error: "Bezeichnung erforderlich" };
  if (!KINDS.includes(b.kind)) return { error: "Vertragsart muss Stundenpaket, Flatrate oder Einzelabrechnung sein" };
  if (!PERIODS.includes(b.period)) return { error: "Periode muss Monat, Quartal, Jahr oder einmalig sein" };
  if (!isIsoDay(b.periodStart)) return { error: "Periodenbeginn muss ein Datum (JJJJ-MM-TT) sein" };
  if (b.renewsAt != null && b.renewsAt !== "" && !isIsoDay(b.renewsAt)) return { error: "Ablaufdatum muss ein Datum (JJJJ-MM-TT) sein" };
  let hoursIncluded = null;
  if (b.hoursIncluded != null && b.hoursIncluded !== "") {
    hoursIncluded = Number(b.hoursIncluded);
    if (!Number.isFinite(hoursIncluded) || hoursIncluded < 0 || hoursIncluded > 100000) return { error: "Enthaltene Stunden müssen eine Zahl ab 0 sein" };
  }
  if (b.kind === "stundenpaket" && !(hoursIncluded > 0)) return { error: "Ein Stundenpaket braucht enthaltene Stunden" };
  // Geld in ganzen Cent (Paket 3). Der Stundensatz kommt als hourlyRateCents oder — ältere
  // Oberflächen, Assistent — als Euro-Zahl hourlyRate.
  let hourlyRateCents = null;
  if (b.hourlyRateCents != null && b.hourlyRateCents !== "") {
    const c = centsField(b.hourlyRateCents, "Stundensatz");
    if (c.error) return c;
    hourlyRateCents = c.value;
  } else if (b.hourlyRate != null && b.hourlyRate !== "") {
    const euro = Number(b.hourlyRate);
    if (!Number.isFinite(euro) || euro < 0 || euro > 100000) return { error: "Stundensatz muss eine Zahl ab 0 sein" };
    hourlyRateCents = Math.round(euro * 100);
  }
  const fee = centsField(b.periodFeeCents, "Pauschale");
  if (fee.error) return fee;
  const overage = centsField(b.overageRateCents, "Mehrstundensatz");
  if (overage.error) return overage;
  let taxRateBp = 1900;
  if (b.taxRateBp != null && b.taxRateBp !== "") {
    taxRateBp = Number(b.taxRateBp);
    if (!Number.isInteger(taxRateBp) || taxRateBp < 0 || taxRateBp > 10000) return { error: "Steuersatz muss zwischen 0 und 100 % liegen" };
  }
  if (tooLong(b.billingArticle, 60)) return { error: "Artikel darf höchstens 60 Zeichen haben" };
  const resp = parseSlaTable(b.slaResponseHours, "Reaktionszeit");
  if (resp.error) return { error: resp.error };
  const resolve = parseSlaTable(b.slaResolveHours, "Lösungszeit");
  if (resolve.error) return { error: resolve.error };
  // Kalender der SLA-Uhr: Geschäftszeiten oder 24/7. Die Oberfläche legt neue Verträge mit
  // „Geschäftszeiten" vor (Vorgabe im Formular). Ein Client, der das Feld nicht sendet (Assistent,
  // Schnittstelle, ältere Oberfläche), bekommt bewusst KEINE stille Verhaltensänderung: fehlt es,
  // gilt 24/7 wie bisher; bei einer Änderung füllt die Route den gespeicherten Wert ein. Je
  // Priorität lässt sich 24/7 trotz Geschäftszeiten erzwingen.
  const slaCalendar = b.slaCalendar == null || b.slaCalendar === "" ? "24x7" : b.slaCalendar;
  if (slaCalendar !== "business" && slaCalendar !== "24x7") return { error: "Kalender der SLA-Uhr muss Geschäftszeiten oder 24/7 sein" };
  let only247 = [];
  if (b.sla24x7Priorities != null && b.sla24x7Priorities !== "") {
    if (!Array.isArray(b.sla24x7Priorities) || b.sla24x7Priorities.some((p) => !PRIORITIES.includes(p))) return { error: "24/7 je Priorität: nur niedrig, normal, hoch oder kritisch erlaubt" };
    only247 = PRIORITIES.filter((p) => b.sla24x7Priorities.includes(p));
  }
  if (slaCalendar !== "business") only247 = [];
  if (tooLong(b.notes, LIMITS.notes)) return { error: `Notizen dürfen höchstens ${LIMITS.notes} Zeichen haben` };
  // Vorgabe-Zeitart für Tätigkeiten unter diesem Vertrag (z. B. MSP-Vertrag → MSP2). Ob es die
  // Zeitart gibt, prüft die Route gegen die Datenbank.
  let defaultActivityType = null;
  if (b.defaultActivityType != null && b.defaultActivityType !== "") {
    defaultActivityType = String(b.defaultActivityType).trim().toUpperCase();
    if (!/^[A-Z0-9]{2,8}$/.test(defaultActivityType)) return { error: "Unbekannte Vorgabe-Zeitart" };
  }
  return {
    value: {
      customerId,
      defaultActivityType,
      name,
      kind: b.kind,
      period: b.period,
      periodStart: b.periodStart,
      renewsAt: b.renewsAt ? b.renewsAt : null,
      hoursIncluded,
      hourlyRateCents,
      // Abbild in Euro für die alte Spalte hourly_rate (Leser von vor Paket 3, Rückschritt).
      hourlyRate: hourlyRateCents == null ? null : hourlyRateCents / 100,
      periodFeeCents: fee.value,
      overageRateCents: overage.value,
      taxRateBp,
      billingArticle: optLine(b.billingArticle, 60),
      quotaCarryover: truthy(b.quotaCarryover) ? 1 : 0,
      // SLA-Pause bei „wartet auf Kunde" (Paket 5), Vorgabe aus.
      slaPauseWaiting: truthy(b.slaPauseWaiting) ? 1 : 0,
      slaCalendar,
      sla24x7Priorities: only247.length ? only247 : null,
      slaResponseHours: resp.value,
      slaResolveHours: resolve.value,
      active: b.active === false || b.active === 0 ? 0 : 1,
      notes: optStr(b.notes, LIMITS.notes),
    },
  };
}

function validateTicket(body) {
  const b = body || {};
  const customerId = Number(b.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) return { error: "Kunde erforderlich" };
  const title = line(b.title, LIMITS.title);
  if (!title) return { error: "Titel erforderlich" };
  if (tooLong(b.title, LIMITS.title)) return { error: `Titel darf höchstens ${LIMITS.title} Zeichen haben` };
  if (tooLong(b.description, LIMITS.description)) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
  const priority = b.priority == null || b.priority === "" ? "normal" : b.priority;
  if (!PRIORITIES.includes(priority)) return { error: "Priorität muss niedrig, normal, hoch oder kritisch sein" };
  let contractId = null;
  if (b.contractId != null && b.contractId !== "") {
    contractId = Number(b.contractId);
    if (!Number.isInteger(contractId) || contractId <= 0) return { error: "Ungültiger Vertrag" };
  }
  const reporterEmail = optStr(b.reporterEmail, LIMITS.email);
  if (reporterEmail && !EMAIL_RE.test(reporterEmail)) return { error: "Melder-E-Mail ist keine gültige Adresse" };
  let dueAt = null;
  if (b.dueAt != null && b.dueAt !== "") {
    dueAt = Number(b.dueAt);
    if (!Number.isFinite(dueAt) || dueAt <= 0) return { error: "Fälligkeit muss ein Zeitstempel sein" };
  }
  const tags = idList(b.tagIds, LIMITS.tagsPerTicket);
  if (tags.error) return { error: `Tags: ${tags.error}` };
  const team = teamIdField(b.teamId);
  if (team.error) return { error: team.error };
  let templateId = null;
  if (b.templateId != null && b.templateId !== "") {
    templateId = Number(b.templateId);
    if (!Number.isInteger(templateId) || templateId <= 0) return { error: "Ungültige Vorlage" };
  }
  return {
    value: {
      customerId,
      contractId,
      title,
      description: optStr(b.description, LIMITS.description),
      priority,
      category: optLine(b.category, LIMITS.category),
      assignee: optLine(b.assignee, LIMITS.username),
      teamId: team.value === undefined ? null : team.value,
      reporterName: optLine(b.reporterName, LIMITS.short),
      reporterEmail,
      dueAt,
      tagIds: tags.value,
      templateId,
    },
  };
}

// PATCH: nur die drei Felder, die den Verlauf schreiben; jedes optional, aber wenn da, dann gültig.
function validateTicketPatch(body) {
  const b = body || {};
  const out = {};
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return { error: "Unbekannter Status" };
    out.status = b.status;
  }
  // Begleitwunsch zum Lösen/Schließen (W0-4): was mit noch anstehenden, geplanten Terminen geschieht.
  // Nur "absagen" ändert etwas; ohne den Wunsch bleiben zukünftige Termine unangetastet.
  if (b.appointmentsOnClose !== undefined) {
    if (!["absagen", "belassen"].includes(b.appointmentsOnClose)) return { error: "Termine beim Lösen oder Schließen: absagen oder belassen" };
    out.appointmentsOnClose = b.appointmentsOnClose;
  }
  // Problem-Ticket (Paket D2): offene Einzelfälle beim Lösen/Schließen mitnehmen — nur ausdrücklich.
  if (b.resolveChildren !== undefined) {
    if (typeof b.resolveChildren !== "boolean") return { error: "resolveChildren muss true oder false sein" };
    out.resolveChildren = b.resolveChildren;
  }
  // D3: „Trotzdem schließen“ trotz offener Pflicht-Aufgaben (Vorlage). Nur ausdrücklich true wirkt.
  if (b.confirmOpenTasks !== undefined) {
    if (typeof b.confirmOpenTasks !== "boolean") return { error: "confirmOpenTasks: true oder false" };
    out.confirmOpenTasks = b.confirmOpenTasks;
  }
  if (b.priority !== undefined) {
    if (!PRIORITIES.includes(b.priority)) return { error: "Priorität muss niedrig, normal, hoch oder kritisch sein" };
    out.priority = b.priority;
  }
  if (b.assignee !== undefined) {
    if (tooLong(b.assignee, LIMITS.username)) return { error: "Ungültiger Benutzername" };
    out.assignee = optLine(b.assignee, LIMITS.username);
  }
  if (b.teamId !== undefined) {
    const team = teamIdField(b.teamId);
    if (team.error) return { error: team.error };
    out.teamId = team.value;
  }
  // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): einzelne Freigabe eines Tickets im
  // Portal, unabhängig vom Stichtag des Kunden.
  if (b.portalVisible !== undefined) {
    out.portalVisible = b.portalVisible === true || b.portalVisible === 1 || b.portalVisible === "1" ? 1 : 0;
  }
  // Tiefe-Audit A4 (portal, Befund 1): drei Zustände statt eines Merkers. "verborgen" schlägt den
  // Stichtag -- ein internes oder personenbezogenes Ticket landet so nie beim Kunden.
  if (b.portalMode !== undefined) {
    if (!PORTAL_MODES.includes(b.portalMode)) return { error: `Sichtbarkeit im Kundenportal muss ${PORTAL_MODES.join(", ")} sein` };
    out.portalMode = b.portalMode;
  }
  // Kundenportal Schritt 3: „Ansprechpartner" — die zentrale Kontakt-Id (aus customers), die im
  // Portal „eigene Tickets" bestimmt. Leer/null nimmt den Ansprechpartner wieder weg. Ob die
  // Kennung wirklich zu einem Kontakt DIESES Kunden gehört, prüft der Server (hier ist nur Form).
  if (b.contactCentralId !== undefined) {
    if (b.contactCentralId === null || b.contactCentralId === "") {
      out.contactCentralId = null;
    } else if (typeof b.contactCentralId === "string" && b.contactCentralId.length <= 100) {
      out.contactCentralId = b.contactCentralId;
    } else {
      return { error: "Ungültiger Ansprechpartner" };
    }
  }
  // Projekt (Migration 43): null/"" löst die Zuordnung, sonst eine positive Id. Ob es das Projekt
  // gibt und zum selben Kunden gehört, prüft der Server (lib/projects.js checkAssignment).
  if (b.projectId !== undefined) {
    if (b.projectId === null || b.projectId === "") out.projectId = null;
    else {
      const id = posInt(b.projectId);
      if (id == null) return { error: "Ungültiges Projekt" };
      out.projectId = id;
    }
  }
  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern (status, priority, assignee, teamId, portalMode, contactCentralId oder projectId angeben)" };
  return { value: out };
}

// Neues Ticket aus dem Kundenportal (Schritt 3, Spec §8): Titel/Beschreibung wie sonst, Priorität
// NUR normal/hoch (Mapping auf die internen Werte ist die Identität — "normal"/"hoch" sind
// dieselben Zeichenketten intern wie im Portal, siehe docs/module/portal.md), Kategorie aus der
// vom Betreiber freigegebenen Liste (categories.portal_visible). `allowedCategories` kommt vom
// Aufrufer (braucht die Datenbank, die dieses Modul selbst nicht anfasst).
function validatePortalTicket(body, allowedCategories) {
  const b = body || {};
  const title = line(b.title, LIMITS.title);
  if (!title) return { error: "Titel erforderlich" };
  if (tooLong(b.title, LIMITS.title)) return { error: `Titel darf höchstens ${LIMITS.title} Zeichen haben` };
  const description = str(b.description, LIMITS.description);
  if (!description) return { error: "Beschreibung erforderlich" };
  if (tooLong(b.description, LIMITS.description)) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
  const priority = b.priority == null || b.priority === "" ? "normal" : b.priority;
  if (!["normal", "hoch"].includes(priority)) return { error: "Priorität muss normal oder hoch sein" };
  const category = line(b.category, LIMITS.category);
  if (!category || !Array.isArray(allowedCategories) || !allowedCategories.includes(category)) {
    return { error: "Bitte eine der angebotenen Kategorien wählen" };
  }
  return { value: { title, description, priority, category } };
}

// Antwort des Kontakts auf ein sichtbares Ticket im Kundenportal (Schritt 3).
function validatePortalReply(body) {
  const b = body || {};
  const text = str(b.body, LIMITS.publicReply);
  if (!text) return { error: "Bitte schreiben Sie eine Antwort." };
  if (tooLong(b.body, LIMITS.publicReply)) return { error: `Die Antwort darf höchstens ${LIMITS.publicReply} Zeichen haben.` };
  return { value: { body: text } };
}

function truthy(v) {
  return v === true || v === 1 || v === "1" || v === "true";
}

// IDs aus dem Client (Anhänge, Tags): nur ganze positive Zahlen, höchstens `max` Stück.
function idList(input, max) {
  if (input == null || input === "") return { value: [] };
  if (!Array.isArray(input)) return { error: "Liste erwartet" };
  if (input.length > max) return { error: `Höchstens ${max} Einträge` };
  const out = [];
  for (const raw of input) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { error: "Ungültige Kennung in der Liste" };
    if (!out.includes(n)) out.push(n);
  }
  return { value: out };
}

function validateComment(body) {
  const b = body || {};
  const text = str(b.body, LIMITS.comment);
  if (!text) return { error: "Kommentartext erforderlich" };
  if (tooLong(b.body, LIMITS.comment)) return { error: `Kommentar darf höchstens ${LIMITS.comment} Zeichen haben` };
  const internal = truthy(b.internal) ? 1 : 0;
  const sendMail = truthy(b.sendMail) ? 1 : 0;
  // Eine interne Notiz an den Melder zu schicken wäre genau der Fehler, den die Unterscheidung
  // verhindern soll — deshalb abgelehnt statt stillschweigend ignoriert.
  if (internal && sendMail) return { error: "Eine interne Notiz kann nicht an den Melder gesendet werden" };
  const attachments = idList(b.attachmentIds, LIMITS.attachmentsPerComment);
  if (attachments.error) return { error: `Anhänge: ${attachments.error}` };
  return { value: { body: text, internal, sendMail, attachmentIds: attachments.value } };
}

// --- Verwaltung: Tags, Kategorien, Vorlagen, Checkliste -----------------------------------------

function validateTag(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.tag);
  if (!name) return { error: "Name erforderlich" };
  if (tooLong(b.name, LIMITS.tag)) return { error: `Name darf höchstens ${LIMITS.tag} Zeichen haben` };
  const color = b.color == null || b.color === "" ? "grau" : String(b.color);
  if (!TAG_COLORS.includes(color)) return { error: `Farbe muss eine aus ${TAG_COLORS.join(", ")} sein` };
  return { value: { name, color } };
}

function validateCategory(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.category);
  if (!name) return { error: "Name erforderlich" };
  if (tooLong(b.name, LIMITS.category)) return { error: `Name darf höchstens ${LIMITS.category} Zeichen haben` };
  let sortOrder = 0;
  if (b.sortOrder != null && b.sortOrder !== "") {
    sortOrder = Number(b.sortOrder);
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) return { error: "Reihenfolge muss eine ganze Zahl ab 0 sein" };
  }
  // Kundenportal Schritt 3: ob diese Kategorie im Portal-Formular zur Wahl steht. Anders als
  // `active` gilt hier ein fehlendes Feld als „nein" (Vorgabe aus) — ein Techniker markiert bewusst,
  // welche der oft techniklastigen Kategorien ein Kunde überhaupt sehen soll.
  const portalVisible = b.portalVisible === true || b.portalVisible === 1 || b.portalVisible === "1" ? 1 : 0;
  return { value: { name, sortOrder, active: activeFlag(b.active), portalVisible } };
}

// Gruppenmitglieder (Navigation Welle 3, Voraussetzung „Meine Gruppen"): Liste von Benutzernamen,
// getrimmt, dedupliziert, jeder darf nicht leer sein — leere oder zu lange Einträge lehnen als
// Ganzes ab statt sie still auszusieben.
function validateTeamMembers(body) {
  const raw = (body || {}).members;
  // Fix-Runde 1: ein fehlendes Feld (Tippfehler im Client) ist kein „keine Mitglieder" — das lehnt
  // ab statt still die ganze Gruppe leerzuräumen. Wer wirklich alle entfernen will, schickt
  // ausdrücklich `members: []`.
  if (raw == null) return { error: "Mitglieder (members) müssen als Liste angegeben werden" };
  if (!Array.isArray(raw)) return { error: "Mitglieder müssen eine Liste sein" };
  if (raw.length > LIMITS.teamMembers) return { error: `Höchstens ${LIMITS.teamMembers} Mitglieder` };
  const out = [];
  for (const entry of raw) {
    if (typeof entry !== "string") return { error: "Ungültiger Benutzername in der Liste" };
    const name = line(entry, LIMITS.teamMemberName);
    if (!name) return { error: "Benutzername darf nicht leer sein" };
    if (tooLong(entry, LIMITS.teamMemberName)) return { error: `Ein Benutzername darf höchstens ${LIMITS.teamMemberName} Zeichen haben` };
    if (!out.includes(name)) out.push(name);
  }
  return { value: out };
}

function validateChecklistText(input) {
  const text = line(input, LIMITS.checklistItem);
  if (!text) return { error: "Text erforderlich" };
  if (tooLong(input, LIMITS.checklistItem)) return { error: `Ein Punkt darf höchstens ${LIMITS.checklistItem} Zeichen haben` };
  return { value: text };
}

// Checkliste aus dem Client: eine Liste von Texten, leere Zeilen fallen weg. Vorlage und
// Wartungsplan teilen sich dieselbe Regel.
function parseChecklist(input) {
  const raw = input == null || input === "" ? [] : input;
  if (!Array.isArray(raw)) return { error: "Checkliste muss eine Liste von Texten sein" };
  if (raw.length > LIMITS.checklistItems) return { error: `Die Checkliste darf höchstens ${LIMITS.checklistItems} Punkte haben` };
  const out = [];
  for (const entry of raw) {
    const item = line(entry, LIMITS.checklistItem);
    if (item) out.push(item);
  }
  return { value: out };
}

function validateTemplate(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.name);
  if (!name) return { error: "Name der Vorlage erforderlich" };
  const title = line(b.title, LIMITS.title);
  if (!title) return { error: "Titel erforderlich" };
  if (tooLong(b.description, LIMITS.description)) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
  const priority = b.priority == null || b.priority === "" ? "normal" : b.priority;
  if (!PRIORITIES.includes(priority)) return { error: "Priorität muss niedrig, normal, hoch oder kritisch sein" };
  const tags = idList(b.tagIds, LIMITS.tagsPerTicket);
  if (tags.error) return { error: `Tags: ${tags.error}` };
  const checklist = parseChecklist(b.checklist);
  if (checklist.error) return { error: checklist.error };
  // D3: Gruppe der Vorlage, „Aufgaben vor dem Schließen erledigen“ und aktiv. Ohne Angabe: keine Gruppe,
  // keine Pflicht, aktiv (ein PUT ersetzt die Vorlage als Ganzes).
  const team = teamIdField(b.teamId);
  if (team.error) return { error: "Gruppe der Vorlage ist ungültig" };
  if (b.requireChecklistBeforeClose !== undefined && typeof b.requireChecklistBeforeClose !== "boolean") {
    return { error: "„Aufgaben vor dem Schließen erledigen“ muss ja oder nein sein" };
  }
  if (b.active !== undefined && typeof b.active !== "boolean") return { error: "aktiv muss ja oder nein sein" };
  return {
    value: {
      name, title, description: optStr(b.description, LIMITS.description), priority,
      category: optLine(b.category, LIMITS.category), tagIds: tags.value, checklist: checklist.value,
      teamId: team.value == null ? null : team.value,
      requireChecklistBeforeClose: b.requireChecklistBeforeClose === true,
      active: b.active !== false,
    },
  };
}

// SLA-Standardwerte der Verwaltung: für JEDE Priorität eine Stundenzahl, sonst wüsste man bei
// einer Lücke nicht, ob Standard oder Versehen gemeint ist.
function validateSlaDefaults(body) {
  const b = body || {};
  const out = {};
  for (const key of ["response", "resolve"]) {
    const table = b[key];
    if (table == null || typeof table !== "object") return { error: `${key === "response" ? "Reaktionszeit" : "Lösungszeit"}: Stunden je Priorität erforderlich` };
    const parsed = {};
    for (const prio of PRIORITIES) {
      const n = Number(table[prio]);
      if (!Number.isFinite(n) || n <= 0 || n > 8760) return { error: `${key === "response" ? "Reaktionszeit" : "Lösungszeit"} für „${prio}“ muss zwischen 0 und 8760 Stunden liegen` };
      parsed[prio] = n;
    }
    out[key] = parsed;
  }
  return { value: out };
}

// Kalender der SLA-Uhr für Tickets ohne Vertrag (Geschäftszeiten oder 24/7). Zeiten, Bundesland und
// freie Tage kommen aus settings › Unternehmen — wer sie hier mitschickt, bekommt einen klaren Fehler.
function validateSlaCalendar(body) {
  const b = body || {};
  if (b.hours !== undefined || b.state !== undefined || b.days !== undefined) {
    return { error: "Geschäftszeiten, Bundesland und freie Tage pflegt Einstellungen › Unternehmen" };
  }
  const defaultMode = b.defaultMode == null || b.defaultMode === "" ? "24x7" : String(b.defaultMode);
  if (!BC.MODES.includes(defaultMode)) return { error: "Kalender für Tickets ohne Vertrag: Geschäftszeiten oder 24/7" };
  return { value: { defaultMode } };
}

// Tätigkeit (Zeiteintrag). Ohne `existing` ist es eine neue Tätigkeit; mit `existing` (die
// gespeicherte Zeile in API-Schreibweise) eine Änderung: nicht gesendete Felder bleiben, wie sie
// sind. Geprüft wird hier nur die Form — ob die Zeitart existiert und aktiv ist und ob der
// Mitarbeiter bekannt ist, prüft die Route gegen die Datenbank, ebenfalls VOR dem Schreiben.
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
// Unterkategorie einer Tätigkeit (Fernwartung, Vor-Ort-Service …), siehe lib/activity-types.js.
const LOCATIONS = AT.SUBCATEGORY_VALUES;
const SUBJECT_KINDS = ["device", "user"];

function clockMinutes(hhmm) {
  const m = TIME_RE.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function validateTimeEntry(body, { existing = null } = {}) {
  const b = body || {};
  const has = (k) => b[k] !== undefined;
  const pick = (k) => (has(k) ? b[k] : existing ? existing[k] : undefined);

  // Von–Bis: beides oder nichts. Gibt es beides, ergibt sich daraus die Dauer; eine zusätzlich
  // gesendete, abweichende Minutenzahl ist ein Eingabefehler und wird abgelehnt.
  const startedRaw = pick("startedAt");
  const endedRaw = pick("endedAt");
  const startedAt = startedRaw == null || startedRaw === "" ? null : String(startedRaw).trim();
  const endedAt = endedRaw == null || endedRaw === "" ? null : String(endedRaw).trim();
  if ((startedAt && !endedAt) || (!startedAt && endedAt)) return { error: "Von und Bis bitte zusammen angeben (oder beide leer lassen)" };
  let span = null;
  if (startedAt) {
    const from = clockMinutes(startedAt);
    const to = clockMinutes(endedAt);
    if (from == null || to == null) return { error: "Von und Bis als Uhrzeit HH:MM angeben" };
    if (to <= from) return { error: "Bis muss nach Von liegen (über Mitternacht: zwei Tätigkeiten erfassen)" };
    span = to - from;
  }
  const minutesGiven = has("minutes") && b.minutes !== null && b.minutes !== "";
  let minutes;
  if (minutesGiven) {
    minutes = Number(b.minutes);
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 24 * 60) return { error: "Minuten müssen eine ganze Zahl zwischen 1 und 1440 sein" };
    if (span != null && minutes !== span) return { error: `Dauer (${minutes} Minuten) passt nicht zu Von–Bis (${span} Minuten)` };
  } else if (span != null) {
    minutes = span;
  } else if (existing) {
    minutes = existing.minutes;
  }
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 24 * 60) return { error: "Minuten müssen eine ganze Zahl zwischen 1 und 1440 sein" };

  const workedOn = pick("workedOn");
  if (workedOn != null && workedOn !== "" && !isIsoDay(workedOn)) return { error: "Datum muss JJJJ-MM-TT sein" };

  // Beschreibung ist der Text im Leistungsnachweis und deshalb Pflicht — bei einer Änderung nur
  // dann, wenn sie angefasst wird oder schon eine da war (Altbestand ohne Text bleibt änderbar).
  const needsDescription = !existing || has("description") || (existing.description != null && existing.description !== "");
  if (tooLong(pick("description"), LIMITS.activityDescription)) return { error: `Beschreibung darf höchstens ${LIMITS.activityDescription} Zeichen haben` };
  const description = optStr(pick("description"), LIMITS.activityDescription);
  if (needsDescription && !description) return { error: "Beschreibung erforderlich — sie steht im Leistungsnachweis" };

  // Zeitart: Kürzel oder leer (dann bestimmt die Route die Vorgabe). Altaufrufer, die nur
  // `billable: false` senden (Assistent, frühere Oberfläche), landen bei „ohne Berechnung".
  let activityType = null;
  const typeRaw = pick("activityType");
  if (typeRaw != null && typeRaw !== "") {
    activityType = String(typeRaw).trim().toUpperCase();
    if (!/^[A-Z0-9]{2,8}$/.test(activityType)) return { error: "Unbekannte Zeitart" };
  } else if (b.billable === false || b.billable === 0 || b.billable === "0") {
    activityType = "AZOB";
  }

  const authorRaw = pick("author");
  if (tooLong(authorRaw, LIMITS.username)) return { error: "Ungültiger Mitarbeiter" };
  const author = optLine(authorRaw, LIMITS.username);

  const locationRaw = pick("location");
  const location = locationRaw == null || locationRaw === "" ? "remote" : String(locationRaw);
  if (!LOCATIONS.includes(location)) return { error: `Unterkategorie muss eine aus ${AT.SUBCATEGORIES.map((c) => c.label).join(", ")} sein` };

  if (tooLong(pick("internalNote"), LIMITS.activityNote)) return { error: `Interne Notiz darf höchstens ${LIMITS.activityNote} Zeichen haben` };
  const internalNote = optStr(pick("internalNote"), LIMITS.activityNote);

  // „Betrifft": Gerät oder Benutzer aus doku (mit Kennung) oder nur ein Freitext-Name. Der Name
  // wird als Schnappschuss gespeichert, damit der Nachweis lesbar bleibt, wenn doku ihn löscht.
  let subject = null;
  const subjectRaw = pick("subject");
  if (subjectRaw != null && subjectRaw !== "") {
    if (typeof subjectRaw !== "object" || Array.isArray(subjectRaw)) return { error: "Betrifft muss ein Objekt sein" };
    const kind = subjectRaw.kind == null || subjectRaw.kind === "" ? null : String(subjectRaw.kind);
    if (kind && !SUBJECT_KINDS.includes(kind)) return { error: "Betrifft: Art muss device oder user sein" };
    if (tooLong(subjectRaw.name, LIMITS.short)) return { error: `Betrifft darf höchstens ${LIMITS.short} Zeichen haben` };
    const name = line(subjectRaw.name, LIMITS.short);
    const id = subjectRaw.id == null ? "" : String(subjectRaw.id).trim().slice(0, 64);
    if (kind && !id) return { error: "Betrifft: Gerät oder Benutzer braucht eine Kennung" };
    if (kind && !name) return { error: "Betrifft: Name fehlt" };
    if (name) subject = { kind, id: kind ? id : null, name };
  }

  // Reisezeit: km und Reiseart hängen nur an der Zeitart RZ (lib/travel.js) — bei jeder anderen
  // Zeitart wäre „42 km" ohne Bezug und stünde später falsch im Leistungsnachweis. Beide Felder
  // fallen wie die übrigen Erweiterungsfelder auf den bestehenden Wert zurück, wenn sie in einer
  // Änderung nicht mitgeschickt werden.
  const kmResult = TRAVEL.validateKm(pick("km"));
  if (kmResult.error) return { error: kmResult.error };
  const km = kmResult.value;

  const travelModeRaw = pick("travelMode");
  let travelMode = null;
  if (travelModeRaw != null && travelModeRaw !== "") {
    travelMode = String(travelModeRaw).trim();
    if (!TRAVEL.TRAVEL_MODES.includes(travelMode)) return { error: `Reiseart muss eine aus ${TRAVEL.TRAVEL_MODES.map(TRAVEL.travelModeLabel).join(", ")} sein` };
  }
  const effectiveType = activityType || (existing ? existing.activityType : null);
  if ((km != null || travelMode) && effectiveType !== TRAVEL.TRAVEL_TYPE_CODE) {
    return { error: `Kilometer und Reiseart nur bei Zeitart ${TRAVEL.TRAVEL_TYPE_CODE} (Reisezeit)` };
  }

  return {
    value: { minutes, activityType, description, workedOn: workedOn || null, startedAt, endedAt, author, location, internalNote, subject, km, travelMode },
  };
}

// --- Materialien -----------------------------------------------------------------------------
// Kein Artikelstamm: Einheit ist eine feste Palette, Preis optional ("Preis offen") und immer in
// Cent (netto) — nie als Float, das rundet sich sonst beim Aufsummieren kaputt. Wie bei
// validateTimeEntry gilt bei einer Änderung (`existing` gesetzt): nicht gesendete Felder bleiben,
// wie sie sind.
const MATERIAL_UNITS = ["Stk", "m", "h", "Pausch.", "kg", "l", "Pkg."];

function validateMaterial(body, { existing = null } = {}) {
  const b = body || {};
  const has = (k) => b[k] !== undefined;
  const pick = (k) => (has(k) ? b[k] : existing ? existing[k] : undefined);

  if (tooLong(pick("name"), LIMITS.materialName)) return { error: `Bezeichnung darf höchstens ${LIMITS.materialName} Zeichen haben` };
  const name = line(pick("name"), LIMITS.materialName);
  if (!name) return { error: "Bezeichnung erforderlich" };

  if (tooLong(pick("articleNo"), LIMITS.materialArticleNo)) return { error: `Artikelnummer darf höchstens ${LIMITS.materialArticleNo} Zeichen haben` };
  const articleNo = optLine(pick("articleNo"), LIMITS.materialArticleNo);

  const quantityRaw = pick("quantity");
  if (quantityRaw == null || quantityRaw === "") return { error: "Menge erforderlich" };
  const qn = Number(quantityRaw);
  if (!Number.isFinite(qn) || qn <= 0) return { error: "Menge muss größer als 0 sein" };
  const quantity = Math.round(qn * 1000) / 1000;
  if (Math.abs(quantity - qn) > 1e-9) return { error: "Menge darf höchstens 3 Nachkommastellen haben" };
  if (quantity > 1000000) return { error: "Menge ist zu groß" };

  const unitRaw = pick("unit");
  const unit = unitRaw == null || unitRaw === "" ? "Stk" : String(unitRaw).trim();
  if (!MATERIAL_UNITS.includes(unit)) return { error: `Einheit muss eine von ${MATERIAL_UNITS.join(", ")} sein` };

  let unitPriceCents = null;
  const priceRaw = pick("unitPriceCents");
  if (priceRaw != null && priceRaw !== "") {
    const pn = Number(priceRaw);
    if (!Number.isInteger(pn) || pn < 0 || pn > MAX_UNIT_PRICE_CENTS) return { error: "Einzelpreis muss zwischen 0 und 1.000.000 € liegen" };
    unitPriceCents = pn;
  }

  if (tooLong(pick("serialNo"), LIMITS.materialSerial)) return { error: `Seriennummer darf höchstens ${LIMITS.materialSerial} Zeichen haben` };
  const serialNo = optLine(pick("serialNo"), LIMITS.materialSerial);

  if (tooLong(pick("note"), LIMITS.materialNote)) return { error: `Notiz darf höchstens ${LIMITS.materialNote} Zeichen haben` };
  const note = optStr(pick("note"), LIMITS.materialNote);

  const usedOnRaw = pick("usedOn");
  if (usedOnRaw != null && usedOnRaw !== "" && !isIsoDay(usedOnRaw)) return { error: "Datum muss JJJJ-MM-TT sein" };

  return { value: { name, articleNo, quantity, unit, unitPriceCents, serialNo, note, usedOn: usedOnRaw || null } };
}

// Öffentliches Formular: nur normal/hoch, alles Pflicht außer dem Honeypot. Der Honeypot wird
// hier NICHT geprüft, das macht die Route (200 ohne Ticket).
function validatePublicForm(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.short);
  if (!name) return { error: "Name erforderlich" };
  const email = str(b.email, LIMITS.email);
  if (!email || !EMAIL_RE.test(email)) return { error: "Gültige E-Mail-Adresse erforderlich" };
  const subject = line(b.subject, LIMITS.title);
  if (!subject) return { error: "Betreff erforderlich" };
  if (tooLong(b.subject, LIMITS.title)) return { error: `Betreff darf höchstens ${LIMITS.title} Zeichen haben` };
  const description = str(b.description, LIMITS.description);
  if (!description) return { error: "Beschreibung erforderlich" };
  if (tooLong(b.description, LIMITS.description)) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
  const priority = b.priority == null || b.priority === "" ? "normal" : b.priority;
  if (!["normal", "hoch"].includes(priority)) return { error: "Priorität muss normal oder hoch sein" };
  return { value: { name, email, subject, description, priority } };
}

// --- Ausbaustufe 2: Massenaktion, Verknüpfung, Wartungsplan, Automatisierung, Statuslink -------

// Massenaktion: eine Liste von Ticketkennungen plus mindestens eine Änderung. Die Obergrenze ist
// hart — eine Transaktion über tausende Zeilen blockiert die Datei für alle anderen Anfragen.
function validateBulk(body) {
  const b = body || {};
  const ids = idList(b.ticketIds, LIMITS.bulkTickets);
  if (ids.error) return { error: `Tickets: ${ids.error}` };
  if (ids.value.length === 0) return { error: "Mindestens ein Ticket auswählen" };
  const changes = {};
  if (given(b.status)) {
    if (!STATUSES.includes(b.status)) return { error: "Unbekannter Status" };
    changes.status = b.status;
  }
  if (given(b.priority)) {
    if (!PRIORITIES.includes(b.priority)) return { error: "Priorität muss niedrig, normal, hoch oder kritisch sein" };
    changes.priority = b.priority;
  }
  // assignee darf ausdrücklich auf null gesetzt werden ("Zuständigkeit entfernen") — deshalb wird
  // hier nur auf undefined geprüft, nicht auf den leeren String.
  if (b.assignee !== undefined) {
    if (tooLong(b.assignee, LIMITS.username)) return { error: "Ungültiger Benutzername" };
    changes.assignee = optLine(b.assignee, LIMITS.username);
  }
  // Gruppe wie assignee: null heißt ausdrücklich „keine Gruppe".
  if (b.teamId !== undefined) {
    const team = teamIdField(b.teamId);
    if (team.error) return { error: team.error };
    changes.teamId = team.value;
  }
  if (given(b.customerId)) {
    const customerId = posInt(b.customerId);
    if (customerId == null) return { error: "Ungültiger Kunde" };
    changes.customerId = customerId;
    // Bestehende, nicht abgerechnete Zeiten/Material ziehen nur mit, wenn ausdrücklich gewählt.
    if (b.moveEntries === true) changes.moveEntries = true;
  }
  for (const key of ["addTagId", "removeTagId"]) {
    if (!given(b[key])) continue;
    const tagId = posInt(b[key]);
    if (tagId == null) return { error: "Ungültiger Tag" };
    changes[key] = tagId;
  }
  if (Object.keys(changes).length === 0) return { error: "Nichts zu ändern (Status, Zuständiger, Gruppe, Priorität, Tag oder Kunde angeben)" };
  return { value: { ticketIds: ids.value, changes } };
}

function validateLink(body) {
  const b = body || {};
  const otherId = posInt(b.otherId);
  if (otherId == null) return { error: "Ziel-Ticket erforderlich" };
  const kind = b.kind == null || b.kind === "" ? "bezug" : String(b.kind);
  if (!LINK_KINDS.includes(kind)) return { error: `Art muss eine aus ${LINK_KINDS.join(", ")} sein` };
  return { value: { otherId, kind } };
}

function validateMerge(body) {
  const b = body || {};
  const targetId = posInt(b.targetId);
  if (targetId == null) return { error: "Ziel-Ticket erforderlich" };
  return { value: { targetId, comment: optStr(b.comment, LIMITS.comment) } };
}

function validateRecurring(body) {
  const b = body || {};
  const customerId = posInt(b.customerId);
  if (customerId == null) return { error: "Kunde erforderlich" };
  const title = line(b.title, LIMITS.title);
  if (!title) return { error: "Titel erforderlich" };
  if (tooLong(b.description, LIMITS.description)) return { error: `Beschreibung darf höchstens ${LIMITS.description} Zeichen haben` };
  const interval = String(b.interval || "");
  if (!INTERVALS.includes(interval)) return { error: `Takt muss einer aus ${INTERVALS.join(", ")} sein` };
  let weekday = null;
  let dayOfMonth = null;
  if (interval === "woechentlich") {
    weekday = Number(b.weekday);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: "Wochentag muss 1 (Montag) bis 7 (Sonntag) sein" };
  } else {
    dayOfMonth = Number(b.dayOfMonth);
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return { error: "Tag im Monat muss zwischen 1 und 31 liegen" };
  }
  const priority = b.priority == null || b.priority === "" ? "normal" : b.priority;
  if (!PRIORITIES.includes(priority)) return { error: "Priorität muss niedrig, normal, hoch oder kritisch sein" };
  let contractId = null;
  if (given(b.contractId)) {
    contractId = posInt(b.contractId);
    if (contractId == null) return { error: "Ungültiger Vertrag" };
  }
  const tags = idList(b.tagIds, LIMITS.tagsPerTicket);
  if (tags.error) return { error: `Tags: ${tags.error}` };
  const checklist = parseChecklist(b.checklist);
  if (checklist.error) return { error: checklist.error };
  return {
    value: {
      customerId, contractId, title, description: optStr(b.description, LIMITS.description), priority,
      category: optLine(b.category, LIMITS.category), assignee: optLine(b.assignee, LIMITS.username),
      tagIds: tags.value, checklist: checklist.value, interval, weekday, dayOfMonth,
      active: activeFlag(b.active),
    },
  };
}

function validateAutomation(body) {
  const b = body || {};
  const name = line(b.name, LIMITS.automationName);
  if (!name) return { error: "Name erforderlich" };
  const trigger = String(b.trigger || "");
  if (!TRIGGERS.includes(trigger)) return { error: "Unbekannter Auslöser" };
  const rawConditions = b.conditions == null || b.conditions === "" ? {} : b.conditions;
  if (typeof rawConditions !== "object" || Array.isArray(rawConditions)) return { error: "Bedingungen müssen ein Objekt sein" };
  const conditions = {};
  if (given(rawConditions.customerId)) {
    const customerId = posInt(rawConditions.customerId);
    if (customerId == null) return { error: "Bedingung Kunde ist ungültig" };
    conditions.customerId = customerId;
  }
  // RMM-Regeln (lib/rmm-rules.js): eigene Bedingungen (Gerätetyp, Minuten, Schwellen) und als
  // Aktion immer „Ticket anlegen".
  if (RMM_RULES.isRmmTrigger(trigger)) {
    const rc = RMM_RULES.validateConditions(trigger, rawConditions);
    if (rc.error) return { error: rc.error };
    const rawRmmActions = b.actions == null || b.actions === "" ? {} : b.actions;
    if (typeof rawRmmActions !== "object" || Array.isArray(rawRmmActions)) return { error: "Aktionen müssen ein Objekt sein" };
    const ra = RMM_RULES.validateActions(trigger, rawRmmActions, { priorities: PRIORITIES });
    if (ra.error) return { error: ra.error };
    return { value: { name, trigger, conditions: { ...conditions, ...rc.value }, actions: ra.value, active: activeFlag(b.active) } };
  }
  // Ticket-Regeln: Bedingungsgruppen (UND innerhalb, ODER zwischen den Gruppen) und eine Schrittliste
  // (lib/automations.js). Die alte flache Form (customerId, category, … / assignee, priority, …)
  // nimmt validateFlow weiter an und wandelt sie in eine Gruppe und Schritte um.
  const rawActions = b.actions == null || b.actions === "" ? {} : b.actions;
  if (typeof rawActions !== "object" || Array.isArray(rawActions)) return { error: "Aktionen müssen ein Objekt sein" };
  const flow = AUTOMATIONS.validateFlow(trigger, rawConditions, rawActions, { PRIORITIES, STATUSES, SOURCES });
  if (flow.error) return { error: flow.error };
  return { value: { name, trigger, conditions: flow.value.conditions, actions: flow.value.actions, flow: flow.value.flow, active: activeFlag(b.active) } };
}

// Antwort des Melders auf der öffentlichen Statusseite. Wie beim Meldeformular wird der Honeypot
// hier NICHT geprüft — das macht die Route (200 ohne Kommentar).
function validatePublicReply(body) {
  const b = body || {};
  const text = str(b.body, LIMITS.publicReply);
  if (!text) return { error: "Bitte schreiben Sie eine Antwort." };
  if (tooLong(b.body, LIMITS.publicReply)) return { error: `Die Antwort darf höchstens ${LIMITS.publicReply} Zeichen haben.` };
  return { value: { body: text, name: optLine(b.name, LIMITS.short) } };
}

module.exports = {
  STATUSES, PRIORITIES, CATEGORY_SUGGESTIONS, TAG_COLORS, LIMITS, LINK_KINDS, SOURCES, PORTAL_MODES,
  validateBulk, validateLink, validateMerge, validateRecurring, validateAutomation, validatePublicReply,
  validateCustomer, validateContract, validateTicket, validateTicketPatch, validateComment, validateTimeEntry, validatePublicForm,
  validateTag, validateCategory, validateTemplate, validateChecklistText, validateSlaDefaults, validateSlaCalendar, idList,
  validateTeamMembers,
  validateMaterial, MATERIAL_UNITS,
  LOCATIONS, SUBJECT_KINDS,
  validatePortalTicket, validatePortalReply,
};
