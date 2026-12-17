// Schutz vor stillem Verwerfen: Ist das Bearbeiten-Formular eines Eintrags geändert, darf weder die
// Zurück-Taste noch Esc oder ein Klick daneben den Eintrag schließen, ohne dass nachgefragt wird.
// Als eigenes Modul, damit die Entscheidungen ohne DOM mit node --test geprüft werden können
// (test/editGuard.test.js); der Browser lädt es per <script src="/editGuard.js">.

// Stand der Felder als Zeichenkette: id und Wert jedes Feldes mit id, Knöpfe ausgenommen.
// `form.elements` genügt (echtes Formular oder Attrappe im Test).
function formSnapshot(form) {
  if (!form || !form.elements) return "";
  const rows = [];
  for (const el of Array.from(form.elements)) {
    const type = String(el.type || "").toLowerCase();
    if (!el.id || type === "button" || type === "submit" || type === "reset") continue;
    const value = type === "checkbox" || type === "radio" ? (el.checked ? "1" : "0") : String(el.value == null ? "" : el.value);
    rows.push(`${el.id}=${value}`);
  }
  return JSON.stringify(rows);
}

// true, wenn das Formular seit `initial` (formSnapshot beim Öffnen) geändert wurde.
function isFormDirty(initial, form) {
  return initial != null && formSnapshot(form) !== initial;
}

// Darf der Eintrag geschlossen werden? Ungeändert: ja, ohne Rückfrage. Geändert: genau eine Rückfrage,
// ihre Antwort entscheidet. `confirm` liefert ein Promise<boolean> (stackDialog.confirm).
async function mayDiscard({ dirty, confirm }) {
  if (!dirty) return true;
  return Boolean(await confirm());
}

const DISCARD_PROMPT = {
  text: "Dieser Eintrag hat ungespeicherte Änderungen. Schließen verwirft sie.",
  title: "Änderungen verwerfen?",
  confirmLabel: "Verwerfen",
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { formSnapshot, isFormDirty, mayDiscard, DISCARD_PROMPT };
}
