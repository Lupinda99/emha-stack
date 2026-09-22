// Reine Fortschritts- und Zustandslogik eines Durchlaufs — kein I/O, damit sie direkt testbar
// ist. Die Regeln:
//   - Ein Schritt zählt als abgeschlossen, wenn er erledigt ODER übersprungen ist.
//   - Pflichtschritte lassen sich nur mit Begründung (≥ 5 Zeichen) überspringen.
//   - Sind alle Schritte abgeschlossen, ist der Durchlauf „erledigt“; wird danach ein Schritt
//     wieder geöffnet, fällt er auf „in_arbeit“ zurück. „abgebrochen“ wird nie automatisch verlassen.

const { LIMITS } = require("./validate");

const STATUSES = ["offen", "in_arbeit", "erledigt", "abgebrochen"];
const OPEN_STATUSES = ["offen", "in_arbeit"];
const MIN_SKIP_REASON = 5;

function computeProgress(steps) {
  const list = Array.isArray(steps) ? steps : [];
  const total = list.length;
  let done = 0;
  let skipped = 0;
  for (const s of list) {
    if (s.done) done++;
    else if (s.skipped) skipped++;
  }
  const finished = done + skipped;
  const percent = total === 0 ? 0 : Math.round((finished / total) * 100);
  return { total, done, skipped, finished, percent, label: `${finished} von ${total}` };
}

function deriveStatus(currentStatus, steps) {
  if (currentStatus === "abgebrochen") return "abgebrochen";
  const p = computeProgress(steps);
  if (p.total > 0 && p.finished === p.total) return "erledigt";
  if (p.finished > 0) return "in_arbeit";
  // Nichts abgeschlossen: ein vormals erledigter Durchlauf wurde wieder geöffnet, ein manuell
  // gestarteter bleibt in Arbeit, alles andere ist offen.
  if (currentStatus === "erledigt" || currentStatus === "in_arbeit") return "in_arbeit";
  return "offen";
}

function isOverdue(run, now = Date.now()) {
  return !!(run && run.due_at != null && run.due_at < now && OPEN_STATUSES.includes(run.status));
}

// Prüft eine Schritt-Änderung gegen die Regeln und liefert die zu schreibenden Spalten.
// patch: { done?, skipped?, skipReason?, note? }
function applyStepPatch(step, patch, { by, now = Date.now() } = {}) {
  if (!patch || typeof patch !== "object") return { error: "Ungültige Anfrage" };
  const out = {};
  const wantsSkip = patch.skipped === true;
  const wantsDone = patch.done === true;
  const wantsReopen = patch.done === false || patch.skipped === false;

  if (wantsSkip && wantsDone) return { error: "Ein Schritt kann nicht gleichzeitig erledigt und übersprungen sein" };

  if (wantsSkip) {
    const reason = String(patch.skipReason == null ? "" : patch.skipReason).trim();
    if (step.required && reason.length < MIN_SKIP_REASON) {
      return { error: `Pflichtschritt: Begründung mit mindestens ${MIN_SKIP_REASON} Zeichen erforderlich` };
    }
    if (reason.length > LIMITS.skipReason) return { error: `Begründung darf höchstens ${LIMITS.skipReason} Zeichen lang sein` };
    out.done = 0;
    out.skipped = 1;
    out.skip_reason = reason || null;
    out.done_by = by || null;
    out.done_at = now;
  } else if (wantsDone) {
    out.done = 1;
    out.skipped = 0;
    out.skip_reason = null;
    out.done_by = by || null;
    out.done_at = now;
  } else if (wantsReopen) {
    out.done = 0;
    out.skipped = 0;
    out.skip_reason = null;
    out.done_by = null;
    out.done_at = null;
  }

  if (patch.note !== undefined) {
    const note = String(patch.note == null ? "" : patch.note).trim();
    if (note.length > LIMITS.stepNote) return { error: `Notiz darf höchstens ${LIMITS.stepNote} Zeichen lang sein` };
    out.note = note;
  }

  // Nachweis-Link statt Datei-Upload (Anhänge fehlen im Datenmodell) — keine Formatprüfung über die
  // Länge hinaus, ein Link genügt als Verweis (Ticket, Dateiablage, Screenshot anderswo).
  if (patch.proofUrl !== undefined) {
    const proofUrl = String(patch.proofUrl == null ? "" : patch.proofUrl).trim();
    if (proofUrl.length > LIMITS.proofUrl) return { error: `Nachweis-Link darf höchstens ${LIMITS.proofUrl} Zeichen lang sein` };
    out.proof_url = proofUrl;
  }

  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern" };
  return { value: out };
}

module.exports = { STATUSES, OPEN_STATUSES, MIN_SKIP_REASON, computeProgress, deriveStatus, isOverdue, applyStepPatch };
