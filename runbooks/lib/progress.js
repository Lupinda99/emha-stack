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
// Zurücksetzen eines abgehakten/übersprungenen Schritts (R2, revisionssicherer Nachweis): nur mit
// Begründung, sonst ließe sich ein unterschriebener Nachweis still ändern. Dieselbe Mindestlänge
// wie beim Überspringen eines Pflichtschritts.
const MIN_REOPEN_REASON = 5;
// Nachweis-Links: kein Format-Zwang (auch UNC-Pfade/Ablageorte sind erlaubt), aber nie ein Schema,
// das im Browser Code ausführt, falls der Wert irgendwo verlinkt wird.
const UNSAFE_URL_SCHEME = /^\s*(javascript|data|vbscript|file):/i;

// Ausgeblendete Schritte (Bedingung nicht erfüllt, lib/step-fields.js annotateSteps) zählen nicht.
function computeProgress(steps) {
  const list = (Array.isArray(steps) ? steps : []).filter((s) => !s.hidden);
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
// patch: { done?, skipped?, skipReason?, note?, proofUrl?, reason? } — `reason` begründet ein
// Zurücksetzen (Pflicht, sobald ein erledigter/übersprungener Schritt wieder geöffnet wird).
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
    if (step.done || step.skipped) {
      const reason = String(patch.reason == null ? "" : patch.reason).trim();
      if (reason.length < MIN_REOPEN_REASON) {
        return { error: `Zurücksetzen nur mit Begründung (mindestens ${MIN_REOPEN_REASON} Zeichen)` };
      }
      if (reason.length > LIMITS.skipReason) return { error: `Begründung darf höchstens ${LIMITS.skipReason} Zeichen lang sein` };
    }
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

  // Nachweis-Link statt Datei-Upload (Anhänge fehlen im Datenmodell) — kein Formatzwang, ein
  // Verweis genügt (Ticket, Dateiablage, Screenshot anderswo); nur ausführbare Schemata sind gesperrt.
  if (patch.proofUrl !== undefined) {
    const proofUrl = String(patch.proofUrl == null ? "" : patch.proofUrl).trim();
    if (proofUrl.length > LIMITS.proofUrl) return { error: `Nachweis-Link darf höchstens ${LIMITS.proofUrl} Zeichen lang sein` };
    if (UNSAFE_URL_SCHEME.test(proofUrl)) return { error: "Nachweis-Link: dieses Link-Schema ist nicht erlaubt" };
    out.proof_url = proofUrl;
  }

  if (Object.keys(out).length === 0) return { error: "Nichts zu ändern" };
  return { value: out };
}

// Beschreibt eine Schrittänderung für das Ereignisprotokoll (R2): welche Aktion, und die vorher/
// nachher-Werte genau der Spalten, die sich ändern. Rein, damit testbar.
const STEP_AUDIT_FIELDS = ["done", "skipped", "skip_reason", "done_by", "done_at", "note", "proof_url", "values_json"];
function describeStepChange(step, changes) {
  const before = {};
  const after = {};
  for (const f of STEP_AUDIT_FIELDS) {
    if (!(f in changes)) continue;
    const old = step[f] == null ? null : step[f];
    const neu = changes[f] == null ? null : changes[f];
    if (old === neu) continue;
    before[f] = old;
    after[f] = neu;
  }
  let action = "step_changed";
  if ("done" in after || "skipped" in after) {
    if (changes.done === 1) action = "step_done";
    else if (changes.skipped === 1) action = "step_skipped";
    else action = "step_reopened";
  } else if ("note" in after) action = "step_note";
  else if ("proof_url" in after) action = "step_proof";
  else if ("values_json" in after) action = "step_values";
  return { action, before, after, changed: Object.keys(after).length > 0 };
}

module.exports = {
  STATUSES, OPEN_STATUSES, MIN_SKIP_REASON, MIN_REOPEN_REASON, UNSAFE_URL_SCHEME,
  computeProgress, deriveStatus, isOverdue, applyStepPatch, describeStepChange,
};
