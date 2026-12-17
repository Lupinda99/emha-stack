// Automatisch speichern im Service Desk (Nutzerwunsch 2026-09-29): jede Änderung an Bestehendem
// wird entprellt gespeichert, der Stand steht als Text daneben („Speichert …" → „Gespeichert ✓"),
// ein Fehler kommt zusätzlich als stackDialog.error. Neue Einträge, die etwas auslösen (Tätigkeit
// → Abrechnung, Kommentar → Mail an den Melder), legt weiterhin erst der Knopf an — ihr Text wird
// aber als Entwurf in diesem Browser gesichert und beim Zurückkommen wiederhergestellt.
//
// Kein Datenverlust beim Seitenwechsel: render() (app.js) wartet vor jedem Ansichtswechsel auf
// flushAllAutosaves(); Neuladen/Tab schließen mit ausstehender Änderung löst den Browser-Hinweis
// „Seite verlassen?" aus und schickt die Änderung sofort los.
//
// Wird VOR app.js geladen und definiert nur Funktionen (klassisches Skript, kein Modul).

/* eslint-disable no-unused-vars */

const autosaveRegistry = new Set();
// Solange ein Sammel-Speichern läuft (Ansichtswechsel), meldet ein Fehler sich nicht selbst per
// Dialog: der Aufrufer fragt danach EINMAL und nennt den Grund (flushAllAutosaves, lastError).
let autosaveQuiet = false;

function autosaveTime() {
  return new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

function setAutosaveStatus(el, state, text) {
  if (!el) return;
  el.className = `autosave-status${state ? ` is-${state}` : ""}`;
  el.textContent = text || "";
}

// save: async () => void — liest die Felder selbst und speichert. Darf nie render() aufrufen:
// render() wartet auf flushAllAutosaves() und damit auf genau diesen Speichervorgang. ready: () => true, wenn der
// aktuelle Stand gespeichert werden darf (z. B. Pflichtfeld gefüllt, E-Mail gültig) — sonst wird
// still gewartet, bis er es ist. statusEl: Element mit .autosave-status (role="status").
// delay: Millisekunden oder eine Funktion (Regeln: länger, solange die Regel aktiv ist).
// onError(err): ersetzt den Standard-Fehlerdialog (der Dialog-Wrapper fasst den Fehler beim
// Schließen in seine Rückfrage). entry.lastError hält den Grund des letzten Fehlschlags.
function createAutosave({ save, ready = () => true, statusEl = null, delay = 800, onError = null }) {
  let timer = null;
  let dirty = false;
  let running = null;
  let disposed = false;
  const entry = {
    get pending() { return dirty || !!running; },
    lastError: "",
    schedule() {
      if (disposed) return;
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => entry.flush(), typeof delay === "function" ? delay() : delay);
    },
    // running umfasst den ganzen Speichervorgang samt Statusanzeige: ein zweiter flush() während
    // eines laufenden wartet ihn vollständig ab und liefert dessen Ergebnis bzw. speichert danach,
    // was inzwischen dazukam. Ein Fehlschlag lässt die Änderung ausstehend (pending, beforeunload).
    flush() {
      clearTimeout(timer);
      timer = null;
      // Nach dispose() (Dialog geschlossen/ersetzt) wirkt nichts mehr — auch kein nachlaufendes change-Ereignis.
      if (disposed) return Promise.resolve(true);
      if (running) return running.then((ok) => (ok ? entry.flush() : false));
      if (!dirty) return Promise.resolve(true);
      if (!ready()) return Promise.resolve(false);
      dirty = false;
      setAutosaveStatus(statusEl, "", "Speichert …");
      running = (async () => {
        try {
          await save();
          entry.lastError = "";
          setAutosaveStatus(statusEl, "saved", `Gespeichert ✓ ${autosaveTime()}`);
          return true;
        } catch (err) {
          dirty = true;
          entry.lastError = err.message;
          setAutosaveStatus(statusEl, "error", "Speichern fehlgeschlagen ✕");
          if (onError) onError(err);
          else if (!autosaveQuiet) window.stackDialog.error(`Nicht gespeichert: ${err.message}`);
          return false;
        } finally {
          running = null;
        }
      })();
      return running;
    },
    // Ausstehendes verwerfen (Escape im Feld, Entwurf gelöscht). Bleibt im Register: eine spätere
    // Eingabe wird wieder gespeichert.
    cancel() {
      clearTimeout(timer);
      dirty = false;
    },
    // Als ausstehend vormerken, ohne Timer: gespeichert wird erst beim nächsten flush() (Fertig).
    markDirty() { if (!disposed) dirty = true; },
    dispose() {
      disposed = true;
      dirty = false;
      clearTimeout(timer);
      autosaveRegistry.delete(entry);
    },
  };
  autosaveRegistry.add(entry);
  return entry;
}

// Vor jedem Ansichtswechsel: alles Ausstehende sofort speichern. Erledigte Einträge fliegen aus dem
// Register. Geliefert wird die Liste der Einträge, die sich NICHT speichern ließen (ungültiger Stand,
// Serverfehler); sie bleiben im Register, bis der Aufrufer entscheidet (discardAutosaves).
async function flushAllAutosaves() {
  const all = [...autosaveRegistry];
  autosaveQuiet = true;
  try {
    await Promise.all(all.map((e) => e.flush().catch(() => false)));
  } finally {
    autosaveQuiet = false;
  }
  const failed = all.filter((e) => e.pending);
  for (const e of all) if (!failed.includes(e)) autosaveRegistry.delete(e);
  return failed;
}
// Grund des ersten Fehlschlags, als Satz mit Punkt („Titel erforderlich."), oder "".
function autosaveFailureReason(entries) {
  const msg = (entries.map((e) => e.lastError).find(Boolean) || "").trim();
  return msg && !/[.!?]$/.test(msg) ? `${msg}.` : msg;
}
function discardAutosaves(entries) {
  for (const e of entries) { e.cancel(); autosaveRegistry.delete(e); }
}

function hasPendingAutosave() {
  return [...autosaveRegistry].some((e) => e.pending);
}

window.addEventListener("beforeunload", (ev) => {
  if (!hasPendingAutosave()) return;
  // Sofort losschicken; der Browser fragt zusätzlich, ob die Seite wirklich verlassen werden soll.
  for (const e of autosaveRegistry) e.flush();
  ev.preventDefault();
  ev.returnValue = "";
});

// --- Entwürfe neuer Einträge (lokal in diesem Browser) --------------------------------------------
// key: z. B. "tickets.actdraft.<ticketId>". Werte sind kleine Objekte/Strings; ein gesperrter
// Speicher (privates Fenster) heißt nur: kein Entwurf.
function readDraftValue(key, store = localStorage) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeDraftValue(key, value, store = localStorage) {
  try {
    if (value == null || value === "") store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
  } catch { /* nur diese Sitzung */ }
}

// Entwurf-Sicherung für ein Formular: sammelt bei jeder Eingabe (entprellt) die Werte über
// collect(), schreibt sie weg und meldet „Entwurf gesichert ✓". Wird mit dem Register gespült,
// damit auch ein schneller Seitenwechsel den letzten Tastendruck mitnimmt.
// store: standardmäßig localStorage; für Entwürfe mit Kundendaten sessionStorage (endet mit dem Tab).
function wireDraft(form, key, { collect, isEmpty, statusEl = null, delay = 600, store = undefined }) {
  const saver = createAutosave({
    delay,
    statusEl: null,
    save: async () => {
      const value = collect();
      writeDraftValue(key, isEmpty(value) ? null : value, store);
      setAutosaveStatus(statusEl, isEmpty(value) ? "" : "saved", isEmpty(value) ? "" : `Entwurf gesichert ✓ ${autosaveTime()}`);
    },
  });
  form.addEventListener("input", () => saver.schedule());
  form.addEventListener("change", () => saver.schedule());
  return {
    saver,
    read: () => readDraftValue(key, store),
    clear: () => { saver.cancel(); writeDraftValue(key, null, store); setAutosaveStatus(statusEl, "", ""); },
  };
}

// Felder mit sofortiger Außenwirkung (Aktiv-Schalter, Kunden-Mail, Preise …) speichern sich nicht
// von selbst: bis „Fertig" schickt jeder Zwischenstand für sie den zuletzt GESPEICHERTEN Wert mit.
// read(): liest den vollständigen Stand aus den Feldern (Body); keys: die zurückgehaltenen Felder.
// apply(body, final): der zu sendende Body; commit(body): nach erfolgreichem Speichern merken.
// initial (optional): der gespeicherte Stand aus dem geladenen Datensatz — hat Vorrang vor dem Formular
// (das schon getippt sein kann, oder dessen Lesen scheitert). apply(body, final, only): only = Liste der
// Felder, die JETZT zurückgehalten werden (Standard: alle keys).
function deferredValues(read, keys, initial = null) {
  const pick = (b) => Object.fromEntries(keys.filter((k) => k in b).map((k) => [k, b[k]]));
  let saved = {};
  if (initial) saved = pick(initial);
  else { try { saved = pick(read()); } catch { saved = {}; } }
  return {
    apply: (body, final, only = null) => {
      if (final) return body;
      const keep = only ? Object.fromEntries(only.filter((k) => k in saved).map((k) => [k, saved[k]])) : saved;
      return { ...body, ...keep };
    },
    commit: (body) => { saved = pick(body); },
  };
}

// --- Bestehenden Datensatz im Dialog bearbeiten: jede Änderung speichert sich selbst -----------------
// Für Dialoge, die einen vorhandenen Datensatz ändern (Material-Zeile, Termin, Gruppe, Kategorie …).
// Statt „Speichern/Abbrechen" gibt es „Fertig" und die Statuszeile (.autosave-status im Dialog).
// validate(): Fehlertext oder "" — ein ungültiger Zwischenstand wird NICHT gespeichert, der Fehler
// steht im Dialog, die Änderung bleibt ausstehend. save(): schickt den aktuellen Stand (Fehler
// werfen). afterClose(changed): nach dem Schließen, nur wenn etwas gespeichert wurde, aufgerufen.
// „Fertig", Escape und Klick daneben speichern Ausstehendes und schließen; geht das nicht
// (ungültig/Fehler), bleibt der Dialog offen.
// deferred (optional): Selektor (oder Funktion, die ihn liefert) von Feldern, die NICHT von selbst gespeichert werden, sondern erst
// bei „Fertig" (z. B. ein Status mit Benachrichtigung); save({ final }) bekommt final = true, wenn
// sie mitgeschickt werden sollen (deferredValues() hält die alten Werte bereit). validate({ final })
// prüft Zwischenstände ohne diese Felder.
// Scheitert das Speichern beim Schließen, kommt EIN Dialog: die Rückfrage nennt den Grund.
// delay: Zahl oder Funktion (Regeln: 2 s, solange sie aktiv sind).
function wireAutosaveDialog(overlay, formSelector, { validate = () => "", save, afterClose = null, delay = 1000, deferred = "" }) {
  const form = overlay.querySelector(formSelector);
  const closeOverlay = () => overlay.close("done", { force: true });
  let changed = false;
  let closing = false;
  let deferredDirty = false;
  let shownMsg = ""; // zuletzt am Dialog gemeldeter Prüffehler
  const saver = createAutosave({
    statusEl: overlay.querySelector(".autosave-status"),
    delay,
    // Beim Schließen sagt die Rückfrage selbst, was schiefging — kein zweiter Dialog davor.
    onError: (err) => { if (!closing) window.stackDialog.error(`Nicht gespeichert: ${err.message}`); },
    ready: () => {
      const msg = validate({ final: closing });
      if (msg) showInvalid(msg);
      else { saver.lastError = ""; clearInvalid(); }
      return !msg;
    },
    save: async () => {
      try {
        await save({ final: closing });
        if (closing) deferredDirty = false;
        changed = true;
      } catch (err) {
        shownMsg = "";
        window.stackDialog.fieldError(overlay, err.message);
        throw err;
      }
    },
  });
  // Ungültiger Wert: sofort am Dialog sichtbar (Feldfehler + Statuszeile mit Zeichen und Wort), nicht erst
  // wenn der Entprellzeitgeber abläuft oder der Dialog geschlossen wird.
  const statusEl = overlay.querySelector(".autosave-status");
  // Dieselbe Meldung wird beim Weitertippen nicht erneut gesetzt: fieldError leert die Zeile und füllt sie
  // neu (role="alert"), der Screenreader läse sie sonst nach jedem Zeichen vor.
  function showInvalid(msg) {
    saver.lastError = msg;
    if (msg === shownMsg) return;
    shownMsg = msg;
    window.stackDialog.fieldError(overlay, msg);
    setAutosaveStatus(statusEl, "error", `! Nicht gespeichert: ${msg}`);
  }
  function clearInvalid() {
    shownMsg = "";
    window.stackDialog.clearFieldError(overlay);
  }
  const onEdit = (ev) => {
    const hold = typeof deferred === "function" ? deferred() : deferred;
    if (hold && ev.target.closest && ev.target.closest(hold)) { deferredDirty = true; return; }
    saver.schedule();
    const msg = validate({ final: closing });
    if (msg) showInvalid(msg);
    else clearInvalid();
  };
  form.addEventListener("input", onEdit);
  form.addEventListener("change", onEdit);
  const finish = async () => {
    if (closing) return;
    closing = true;
    if (deferredDirty) saver.markDirty();
    const ok = await saver.flush();
    if (!ok) {
      // Ungültiger Stand oder Serverfehler (gesperrt, keine Berechtigung, Netz): nicht einsperren,
      // sondern fragen, ob verworfen werden soll.
      const why = autosaveFailureReason([saver]);
      const discard = await window.stackDialog.confirm(`${why ? `Nicht gespeichert: ${why} ` : "Die letzte Änderung konnte nicht gespeichert werden. "}Änderungen verwerfen und schließen?`, { title: "Nicht gespeichert", confirmLabel: "Verwerfen" });
      if (!discard) { closing = false; return; }
      saver.cancel();
    }
    saver.dispose();
    closeOverlay();
    if (changed && afterClose) afterClose();
  };
  // „Fertig“, Escape, Klick daneben und remove() speichern erst (guard); ein erzwungenes Schließen
  // (Ansichtswechsel) lässt Ausstehendes fallen — in beiden Fällen endet der Zeitgeber mit dem Dialog.
  overlay.guard = () => { finish(); return false; };
  overlay.onClosed(() => saver.dispose());
  form.addEventListener("submit", (ev) => { ev.preventDefault(); finish(); });
  form.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); finish(); }
  });
  return saver;
}

// Seitenformular (Einstellungen): dieselbe Mechanik ohne Dialog. Der Speichern-Knopf bleibt als
// ausdrücklicher Weg (flush), die Statuszeile steht daneben.
function wireAutosaveForm(form, { validate = () => "", save, statusEl = null, delay = 1200 }) {
  const showError = (msg) => window.stackDialog.fieldError(form, msg || "");
  const saver = createAutosave({
    statusEl,
    delay,
    ready: () => { const msg = validate(); showError(msg || ""); if (msg) setAutosaveStatus(statusEl, "error", `! Nicht gespeichert: ${msg}`); return !msg; },
    save: async () => {
      try { await save(); } catch (err) { showError(err.message); throw err; }
    },
  });
  const onEdit = () => {
    saver.schedule();
    const msg = validate();
    showError(msg || "");
    if (msg) setAutosaveStatus(statusEl, "error", `! Nicht gespeichert: ${msg}`);
  };
  form.addEventListener("input", onEdit);
  form.addEventListener("change", onEdit);
  form.addEventListener("submit", (ev) => { ev.preventDefault(); saver.schedule(); saver.flush(); });
  return saver;
}

// Statuszeile unter einem Einstellungsformular mit Autosave (ohne Speichern-Knopf): ein Speichermodell für alle
// Einstellungsseiten des Service Desk (Audit B, 2026-11-13). Das Skript setzt Text und Zustand nach jedem Speichern.
function autosaveNoteHtml(id) {
  return `<div class="actions"><span class="autosave-status" id="${id}" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span></div>`;
}

// Fußzeile eines Bearbeiten-Dialogs mit Autosave: Statuszeile + „Fertig" (statt Speichern/Abbrechen).
function autosaveActionsHtml(id) {
  return `<div class="actions"><span class="autosave-status" id="${id}-status" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>`;
}
