"use strict";
// Suchtext im Änderungsverlauf → Bedingung und Parameter ($n). Gesucht wird in Name, Einzelheiten, Person und Kunde.
// Ohne Anführungszeichen gilt „enthält“, wie in jeder Liste. In Anführungszeichen genau dieser Begriff: „"Verteiler 1"“ findet nicht auch
// Verteiler 10 (Schrank › Mehr › „Änderungen in diesem Schrank“). Das schließende Zeichen darf fehlen (gerade getippt, abgeschnitten).
const COLUMNS = ["entity_name", "detail", "actor", "customer_name"];

function auditTextSearch(text, n) {
  const exact = /^"(.+?)"?$/.exec(text);
  const param = exact
    ? `(?<![[:alnum:]])${exact[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![[:alnum:]])`
    : `%${text.replace(/[\\%_]/g, "\\$&")}%`;
  return { sql: `(${COLUMNS.map((c) => `${c} ${exact ? "~*" : "ILIKE"} $${n}`).join(" OR ")})`, param };
}

module.exports = { auditTextSearch };
