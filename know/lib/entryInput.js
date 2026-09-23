// Form-Prüfung für Einträge und LLM-Antworten (Audit 2026-09-23).
//
// Vorher prüften POST/PATCH /api/entries nur „title/solution_steps vorhanden": ein String als
// solution_steps landete als jsonb-String statt -Array (Detailansicht und PDF zeigten dann nichts),
// tags als String endete als 500 aus Postgres. Und die KI-Strukturierung reichte das Modell-JSON
// fast ungeprüft weiter — `tags: "Snom"` statt Array ließ die Duplikatsuche mit 500 abbrechen.
// Hier steht beides an einer Stelle, als ablehnender Schritt VOR dem Speichern (Bauregel 16) bzw.
// als Eindampfen der Modellantwort auf die erwartete Form (Bauregel 17).

const LIMITS = {
  title: 200,
  category: 100,
  context: 20000,
  step: 10000,
  steps: 1000, // das Frontend macht aus jeder Zeile einen Schritt (eingefügte Skripte/Konfigurationen)
  tag: 60,
  tags: 5,
  rawInput: 20000,
};

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim() !== "";
}

function validateEntryInput(body) {
  const b = body || {};
  if (!isNonEmptyString(b.title) || !Array.isArray(b.solution_steps) || b.solution_steps.length === 0) {
    return { error: "title/solution_steps fehlt" };
  }
  const title = b.title.trim();
  if (title.length > LIMITS.title) return { error: `Titel darf höchstens ${LIMITS.title} Zeichen lang sein.` };
  if (b.solution_steps.length > LIMITS.steps) return { error: `Höchstens ${LIMITS.steps} Lösungsschritte.` };
  if (!b.solution_steps.every((s) => typeof s === "string")) return { error: "Lösungsschritte müssen Text sein." };
  if (b.solution_steps.some((s) => s.length > LIMITS.step)) return { error: `Ein Lösungsschritt darf höchstens ${LIMITS.step} Zeichen lang sein.` };
  const steps = b.solution_steps.map((s) => s.trim()).filter(Boolean);
  if (steps.length === 0) return { error: "title/solution_steps fehlt" };
  if (b.tags != null && (!Array.isArray(b.tags) || !b.tags.every((t) => typeof t === "string"))) {
    return { error: "Tags müssen eine Liste von Texten sein." };
  }
  const tags = (b.tags || []).map((t) => t.trim()).filter(Boolean);
  if (tags.some((t) => t.length > LIMITS.tag)) return { error: `Ein Tag darf höchstens ${LIMITS.tag} Zeichen lang sein.` };
  for (const [field, max, label] of [
    ["category", LIMITS.category, "Kategorie"],
    ["context", LIMITS.context, "Kontext"],
    ["raw_input", LIMITS.rawInput, "Originaleingabe"],
  ]) {
    if (b[field] != null && typeof b[field] !== "string") return { error: `${label} muss Text sein.` };
    if (b[field] && b[field].length > max) return { error: `${label} darf höchstens ${max} Zeichen lang sein.` };
  }
  return {
    value: {
      title,
      category: b.category ? b.category.trim() : "",
      tags: tags.slice(0, LIMITS.tags),
      context: b.context || "",
      solution_steps: steps,
      raw_input: b.raw_input || "",
    },
  };
}

function asText(v, max) {
  if (v == null) return "";
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" || typeof v === "boolean") return String(v).slice(0, max);
  return "";
}

// Modellantwort für einen Eintrag auf die erwartete Form bringen. Liefert null, wenn kein Titel
// oder kein einziger Lösungsschritt übrig bleibt — dann ist die Antwort nicht verwertbar.
function normalizeStructured(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const title = asText(raw.title, LIMITS.title).trim();
  let steps = raw.solution_steps;
  if (typeof steps === "string") steps = [steps];
  steps = Array.isArray(steps) ? steps.map((s) => asText(s, LIMITS.step).trim()).filter(Boolean).slice(0, LIMITS.steps) : [];
  if (!title || steps.length === 0) return null;
  let tags = raw.tags;
  if (typeof tags === "string") tags = tags.split(/[,;]/);
  tags = Array.isArray(tags) ? tags.map((t) => asText(t, LIMITS.tag).trim()).filter(Boolean).slice(0, LIMITS.tags) : [];
  const dup = raw.possible_duplicate_of;
  return {
    title,
    category: asText(raw.category, LIMITS.category).trim(),
    context: asText(raw.context, LIMITS.context).trim(),
    solution_steps: steps,
    tags,
    possible_duplicate_of: typeof dup === "string" && dup.trim() ? dup.trim().slice(0, LIMITS.title) : null,
  };
}

// Antwort des Such-Assistenten: answer muss Text sein, source_entry_ids eine Liste von Zahlen.
function normalizeAssistantAnswer(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const answer = asText(raw.answer, 20000).trim();
  if (!answer) return null;
  const ids = Array.isArray(raw.source_entry_ids)
    ? raw.source_entry_ids.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)
    : [];
  return { answer, found: raw.found === true, source_entry_ids: ids };
}

module.exports = { LIMITS, validateEntryInput, normalizeStructured, normalizeAssistantAnswer };
