// Sucheoperatoren im Suchfeld: kategorie:/tag:/kunde: filtern strukturiert, der Rest der Eingabe
// geht unveraendert an websearch_to_tsquery weiter -- Anfuehrungszeichen fuer exakte Phrasen und
// ein fuehrendes "-" fuer Ausschluss sind DESSEN eingebaute Syntax, dafuer muss hier nichts eigenes
// gebaut werden. Ein Operatorwert kann in "..." stehen (erlaubt Leerzeichen, z.B. kategorie:"Microsoft 365 & Cloud"),
// sonst endet er am naechsten Leerzeichen.
const OPERATOR_RE = /\b(kategorie|tag|kunde):("([^"]*)"|(\S+))/gi;
const FIELD_BY_KEYWORD = { kategorie: "category", tag: "tag", kunde: "customer" };

function parseSearchQuery(raw) {
  const result = { category: null, tag: null, customer: null, text: "" };
  const text = String(raw || "").replace(OPERATOR_RE, (whole, key, _val, quoted, bare) => {
    const value = (quoted !== undefined ? quoted : bare).trim();
    if (value) result[FIELD_BY_KEYWORD[key.toLowerCase()]] = value;
    return " ";
  });
  result.text = text.replace(/\s+/g, " ").trim();
  return result;
}

module.exports = { parseSearchQuery };
