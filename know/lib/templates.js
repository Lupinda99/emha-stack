// Eintragsvorlagen: jede gibt dem KI-Strukturierer eine andere Zielbeschreibung für "context"
// (Problem/Ziel/Besonderheit je nach Vorlage) und "solution_steps" (Lösung/Anleitung/Checkliste/
// Workaround) mit, und dem Frontend passende Feldbeschriftungen. Das gespeicherte Feldschema
// bleibt für alle Vorlagen identisch (title/category/context/solution_steps/tags) -- nur Bedeutung
// und Darstellung der Felder ändern sich, keine neue Tabellenstruktur pro Vorlage.
const TEMPLATES = [
  {
    key: "stoerung_loesung",
    label: "Störung & Lösung",
    contextLabel: "Problem (wie/wann es auftritt)",
    stepsLabel: "Lösung (ein Schritt pro Zeile)",
    stepsStyle: "numbered",
    aiContext: "1-2 Sätze, die das Problem/Symptom beschreiben — WIE es sich zeigt bzw. WANN es auftritt.",
    aiSteps: "Die Lösung als nummerierte Einzelschritte.",
  },
  {
    key: "anleitung",
    label: "Anleitung (Schritte)",
    contextLabel: "Ziel dieser Anleitung",
    stepsLabel: "Schritte (ein Schritt pro Zeile)",
    stepsStyle: "numbered",
    aiContext: "1 Satz, der beschreibt, wofür diese Anleitung ist bzw. was am Ende erreicht wird.",
    aiSteps: "Die Schritte der Anleitung, der Reihe nach.",
  },
  {
    key: "checkliste",
    label: "Checkliste",
    contextLabel: "Wofür ist diese Checkliste",
    stepsLabel: "Punkte (ein Punkt pro Zeile)",
    stepsStyle: "checklist",
    aiContext: "1 Satz, der beschreibt, wofür diese Checkliste gedacht ist (z.B. vor Auslieferung eines Geräts).",
    aiSteps: "Die einzelnen zu prüfenden Punkte, je einer pro Eintrag.",
  },
  {
    key: "kunde_besonderheit",
    label: "Kundenspezifische Besonderheit",
    contextLabel: "Besonderheit",
    stepsLabel: "Was zu beachten ist (ein Punkt pro Zeile)",
    stepsStyle: "numbered",
    aiContext: "1-2 Sätze, die die kundenspezifische Besonderheit beschreiben.",
    aiSteps: "Was beim nächsten Einsatz bei diesem Kunden zu beachten ist, als Einzelpunkte.",
  },
  {
    key: "bekanntes_problem",
    label: "Bekanntes Problem / Workaround",
    contextLabel: "Bekanntes Problem",
    stepsLabel: "Workaround (ein Schritt pro Zeile)",
    stepsStyle: "numbered",
    aiContext: "1-2 Sätze, die das bekannte Problem beschreiben (z.B. ein Hersteller-Bug ohne echten Fix).",
    aiSteps: "Der Workaround als Einzelschritte -- KEINE echte Lösung, nur die Umgehung.",
  },
];

const TEMPLATE_KEYS = TEMPLATES.map((t) => t.key);

function getTemplate(key) {
  return TEMPLATES.find((t) => t.key === key) || TEMPLATES[0];
}

module.exports = { TEMPLATES, TEMPLATE_KEYS, getTemplate };
