// Mandantenfähigkeit light: "kunde" bindet einen Eintrag an genau den in `customer` genannten
// Kunden (nur dort gefüllt), "alle" markiert ihn als für jeden Kunden gültig, "intern" (Standard)
// ist eine generische interne Notiz ohne Kundenbezug. Kein Zugriffsschutz -- alle drei bleiben für
// jeden angemeldeten Nutzer sichtbar, es ist reine Einordnung/Filterung, keine ACL.
const VISIBILITIES = ["intern", "kunde", "alle"];

function normalizeVisibility(visibility, customer) {
  const v = VISIBILITIES.includes(visibility) ? visibility : "intern";
  const c = v === "kunde" ? String(customer || "").trim().slice(0, 200) : "";
  if (v === "kunde" && !c) return { error: "Bei Sichtbarkeit 'kunde' ist ein Kundenname erforderlich." };
  return { visibility: v, customer: c };
}

// Kundenfilter, geteilt von der Liste und vom Assistenten: ein konkreter Kunde zeigt dessen eigene
// "kunde"-Einträge PLUS die für jeden Kunden gültigen "alle"-Einträge, aber nie die "kunde"-Einträge
// eines ANDEREN Kunden -- das ist der ganze Sinn der Trennung. "intern"/"alle" als reiner
// Sichtbarkeitsfilter (ohne Kundenname) filtert stattdessen exakt auf diesen einen Wert.
function visibilityFilterClause(customer, visibility, paramOffset) {
  // Nur ein Text zählt als Kunde: `?customer=a&customer=b` (Array) oder eine Zahl im JSON-Body
  // endeten vorher mit einem TypeError als 500 (Audit 2026-09-23).
  if (typeof customer === "string" && customer.trim()) {
    return {
      sql: `(visibility = 'alle' OR (visibility = 'kunde' AND customer = $${paramOffset}))`,
      params: [customer.trim()],
    };
  }
  if (VISIBILITIES.includes(visibility)) {
    return { sql: `visibility = $${paramOffset}`, params: [visibility] };
  }
  return { sql: "TRUE", params: [] };
}

// Central-ID-Verknüpfung zum zentralen Kundenstamm (2026-09-21, Integrations-Auftrag Variante B):
// wie `customer` selbst nur bei visibility='kunde' sinnvoll -- sonst würde ein stehen gebliebener
// central_id-Wert (z.B. nach dem Umschalten von "kunde" auf "intern" im Formular) eine falsche
// Verknüpfung vortäuschen. Rein additiv: bestehende Einträge ohne central_id bleiben unverändert
// (Wert bleibt NULL), es gibt keine Pflicht, einen Kunden aus dem Kundenstamm zu wählen.
function normalizeCustomerCentralId(visibility, value) {
  if (visibility !== "kunde") return null;
  const v = String(value || "").trim();
  return v ? v.slice(0, 100) : null;
}

// Kundenkontext für die Console-Suche (2026-09-22, Sicherheitsbericht Abschnitt 3.2 + Design-Vertrag
// 1.1): die Console kennt vom aktiven Kunden nur dessen zentrale ID aus dem Kundenstamm, nie den in
// know frei eingetippten Kundennamen -- dieselbe "alle ODER genau dieser Kunde"-Regel wie
// visibilityFilterClause, aber über `customer_central_id` statt über `customer` gefiltert. Leere/
// fehlende centralId liefert TRUE (kein Filter), genau wie visibilityFilterClause ohne Kunde.
function centralIdFilterClause(centralId, paramOffset) {
  const id = String(centralId || "").trim();
  if (!id) return { sql: "TRUE", params: [] };
  return {
    sql: `(visibility = 'alle' OR (visibility = 'kunde' AND customer_central_id = $${paramOffset}))`,
    params: [id],
  };
}

module.exports = {
  VISIBILITIES,
  normalizeVisibility,
  visibilityFilterClause,
  normalizeCustomerCentralId,
  centralIdFilterClause,
};
