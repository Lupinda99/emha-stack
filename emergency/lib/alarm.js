// Alarmierungsstufen nach BSI-Standard 200-4 (Störung → Notfall → Krise), vereinfacht für kleine
// und mittlere Kunden (Tiefe-Runde emergency, Audit S3 E4). Reine Daten und Logik, kein I/O.
//
// Je Kunde und Stufe: woran man die Stufe erkennt (Kriterien), wer sie ausruft (Entscheidung), was
// dann passiert (Maßnahmen) und die Alarmierungskette — vorhandene Kontakte in Reihenfolge, mit
// „erreichbar innerhalb von … Minuten“. Die Erreichbarkeit selbst steht am Kontakt.
"use strict";

const ALARM_LEVELS = ["stoerung", "notfall", "krise"];
const ALARM_LEVEL_LABELS = { stoerung: "Störung", notfall: "Notfall", krise: "Krise" };

const DEFAULT_ALARM_LEVELS = {
  stoerung: {
    criteria: [
      "Einzelne Arbeitsplätze, Geräte oder Dienste sind gestört.",
      "Die Geschäftsprozesse laufen weiter, notfalls mit Umgehung.",
      "Die Behebung im normalen Betrieb ist absehbar.",
    ].join("\n"),
    decided_by: "Systemhaus oder IT-Verantwortliche(r) des Kunden",
    actions: [
      "Störung beim Systemhaus melden (Ticket oder Hotline).",
      "Beheben im normalen Betrieb.",
      "Verschlechtert sich die Lage, neu einstufen.",
    ].join("\n"),
  },
  notfall: {
    criteria: [
      "Ein zeitkritischer Geschäftsprozess fällt aus oder droht länger auszufallen als seine maximal tolerierbare Ausfallzeit (MTPD).",
      "Verdacht auf einen Angriff (z. B. Ransomware, übernommenes Konto, Datenabfluss).",
      "Die normale Störungsbehebung reicht nicht mehr aus.",
    ].join("\n"),
    decided_by: "Geschäftsführung, auf Empfehlung des Systemhauses",
    actions: [
      "Notfallkarte abarbeiten, Alarmierungskette unten anrufen.",
      "Kenntnisnahme festhalten: ab jetzt laufen die Meldefristen (siehe Meldepflichten).",
      "Notbetrieb der betroffenen Geschäftsprozesse starten.",
      "Cyberversicherung vor eigenen Wiederherstellungsschritten informieren.",
    ].join("\n"),
  },
  krise: {
    criteria: [
      "Existenz, Ruf oder Menschen des Unternehmens sind bedroht.",
      "Mehrere zeitkritische Geschäftsprozesse sind länger ausgefallen.",
      "Presse, Kunden oder Behörden fragen nach; die Notfallorganisation allein reicht nicht.",
    ].join("\n"),
    decided_by: "Geschäftsführung",
    actions: [
      "Krisenstab einberufen (Alarmierungskette unten).",
      "Kommunikation nach außen nur über eine benannte Person.",
      "Rechtsberatung, Versicherung und ggf. Behörden einbinden.",
    ].join("\n"),
  },
};

// Stufen eines Kunden für die Anzeige: gespeicherte Zeilen, Kette je Stufe mit den Kontaktdaten.
//   levels: Zeilen aus alarm_levels; chain: Zeilen aus alarm_chain; contacts: Kontakte des Kunden
function alarmView({ levels = [], chain = [], contacts = [] } = {}) {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return ALARM_LEVELS.map((key) => {
    const row = levels.find((l) => l.level === key) || null;
    const links = chain
      .filter((c) => c.level === key)
      .sort((a, b) => a.order_index - b.order_index || a.id - b.id)
      .map((c) => {
        const k = byId.get(c.contact_id);
        return k
          ? { contactId: k.id, name: k.name, role: k.role, phone: k.phone, phoneAlt: k.phone_alt || "", availability: k.availability || "", reachMinutes: c.reach_minutes ?? null, note: c.note || "" }
          : null;
      })
      .filter(Boolean);
    return {
      level: key,
      label: ALARM_LEVEL_LABELS[key],
      defined: !!row,
      criteria: row ? row.criteria : "",
      decidedBy: row ? row.decided_by : "",
      actions: row ? row.actions : "",
      chain: links,
    };
  });
}

// Inhalt für Prüfsumme/Snapshot: nur, was auf Papier steht, in fester Reihenfolge.
function alarmContent(view) {
  return view
    .filter((l) => l.defined || l.chain.length > 0)
    .map((l) => ({
      level: l.level,
      criteria: l.criteria || null,
      decidedBy: l.decidedBy || null,
      actions: l.actions || null,
      chain: l.chain.map((c) => ({ contactId: c.contactId, reachMinutes: c.reachMinutes, note: c.note || null })),
    }));
}

module.exports = { ALARM_LEVELS, ALARM_LEVEL_LABELS, DEFAULT_ALARM_LEVELS, alarmView, alarmContent };
