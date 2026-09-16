// Mitgelieferte deutsche Standardvorlagen. builtin:true, feste ids (werden bei jedem Start per
// INSERT OR REPLACE in der DB aktualisiert, siehe db.js) — Nutzer können sie nicht überschreiben,
// nur eigene Vorlagen daneben anlegen.
const CATEGORIES = [
  "Begrüßung",
  "Außerhalb der Geschäftszeiten",
  "Feiertag",
  "Warteschleife",
  "Urlaub/Betriebsferien",
  "Störung/Notfall",
  "Mailbox",
  "Menü (IVR)",
];

const BUILTIN_TEMPLATES = [
  {
    id: "builtin-begruessung-1",
    category: "Begrüßung",
    name: "Standardbegrüßung",
    body: "Willkommen bei {Firma}. Unsere Öffnungszeiten sind {Öffnungszeiten}. Bitte bleiben Sie in der Leitung, Sie werden mit dem nächsten freien Mitarbeiter verbunden.",
  },
  {
    id: "builtin-begruessung-2",
    category: "Begrüßung",
    name: "Begrüßung mit Durchwahl-Hinweis",
    body: "Willkommen bei {Firma}. Bitte wählen Sie im Anschluss die gewünschte Durchwahl, oder bleiben Sie einfach in der Leitung.",
  },
  {
    id: "builtin-ausserhalb-1",
    category: "Außerhalb der Geschäftszeiten",
    name: "Standard außerhalb der Geschäftszeiten",
    body: "Sie erreichen {Firma} außerhalb unserer Geschäftszeiten. Unsere Öffnungszeiten sind {Öffnungszeiten}. Sie können uns gerne eine Nachricht hinterlassen, oder besuchen Sie uns unter {Webseite}.",
  },
  {
    id: "builtin-feiertag-1",
    category: "Feiertag",
    name: "Standardansage für Feiertage",
    body: "Am {Feiertag}, den {Datum}, bleibt {Firma} geschlossen. Wir sind ab dem nächsten Werktag wieder wie gewohnt für Sie da. In dringenden Fällen erreichen Sie uns unter {Notfallnummer}.",
  },
  {
    id: "builtin-warteschleife-1",
    category: "Warteschleife",
    name: "Standardwarteschleife",
    body: "Vielen Dank für Ihren Anruf bei {Firma}. Alle Mitarbeiter sind derzeit im Gespräch. Bitte bleiben Sie in der Leitung, Sie werden gleich verbunden.",
  },
  {
    id: "builtin-warteschleife-2",
    category: "Warteschleife",
    name: "Warteschleife mit Geduld-Hinweis",
    body: "Ihr Anruf ist uns wichtig. Bitte haben Sie einen Moment Geduld, der nächste freie Mitarbeiter von {Firma} ist gleich für Sie da.",
  },
  {
    id: "builtin-urlaub-1",
    category: "Urlaub/Betriebsferien",
    name: "Standardbetriebsferien",
    body: "{Firma} befindet sich vom {Von} bis einschließlich {Bis} in Betriebsferien. Ab dem {Rückkehrdatum} sind wir wieder wie gewohnt erreichbar. In dringenden Fällen wenden Sie sich bitte an {Notfallnummer}.",
  },
  {
    id: "builtin-stoerung-1",
    category: "Störung/Notfall",
    name: "Technische Störung",
    body: "Bei {Firma} liegt derzeit eine technische Störung vor. Wir arbeiten mit Hochdruck an der Behebung. Aktuelle Informationen finden Sie unter {Webseite}.",
  },
  {
    id: "builtin-mailbox-1",
    category: "Mailbox",
    name: "Standardmailbox",
    body: "Sie sind mit der Mailbox von {Ansprechpartner} bei {Firma} verbunden. Bitte hinterlassen Sie nach dem Signalton Ihren Namen, Ihre Rufnummer und Ihr Anliegen. Wir rufen Sie schnellstmöglich zurück.",
  },
  {
    id: "builtin-menue-1",
    category: "Menü (IVR)",
    name: "Standardmenü mit drei Optionen",
    body: "Willkommen bei {Firma}. Für den Vertrieb drücken Sie bitte die Eins. Für den technischen Support drücken Sie bitte die Zwei. Für die Buchhaltung drücken Sie bitte die Drei. Um direkt mit der Zentrale verbunden zu werden, bleiben Sie einfach in der Leitung.",
  },
];

function extractPlaceholders(body) {
  const found = new Set();
  const re = /\{([^{}]+)\}/g;
  let m;
  while ((m = re.exec(String(body || "")))) found.add(m[1].trim());
  return Array.from(found);
}

function fillTemplate(body, values) {
  return String(body || "").replace(/\{([^{}]+)\}/g, (match, key) => {
    const v = values ? values[key.trim()] : undefined;
    return v === undefined || v === null || v === "" ? match : String(v);
  });
}

module.exports = { CATEGORIES, BUILTIN_TEMPLATES, extractPlaceholders, fillTemplate };
