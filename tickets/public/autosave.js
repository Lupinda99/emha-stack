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
function createAutosave({ save, ready = () => true, statusEl = null, delay = 800 }) {
  let timer = null;
  let dirty = false;
  let running = null;
  const entry = {
    get pending() { return dirty || !!running; },
    schedule() {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => entry.flush(), delay);
    },
    // running umfasst den ganzen Speichervorgang samt Statusanzeige: ein zweiter flush() während
    // eines laufenden wartet ihn vollständig ab und liefert dessen Ergebnis bzw. speichert danach,
    // was inzwischen dazukam. Ein Fehlschlag lässt die Änderung ausstehend (pending, beforeunload).
    flush() {
      clearTimeout(timer);
      timer = null;
      if (running) return running.then((ok) => (ok ? entry.flush() : false));
      if (!dirty) return Promise.resolve(true);
      if (!ready()) return Promise.resolve(false);
      dirty = false;
      setAutosaveStatus(statusEl, "", "Speichert …");
      running = (async () => {
        try {
          await save();
          setAutosaveStatus(statusEl, "saved", `Gespeichert ✓ ${autosaveTime()}`);
          return true;
        } catch (err) {
          dirty = true;
          setAutosaveStatus(statusEl, "error", "Speichern fehlgeschlagen ✕");
          window.stackDialog.error(`Nicht gespeichert: ${err.message}`);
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
    dispose() {
      clearTimeout(timer);
      autosaveRegistry.delete(entry);
    },
  };
  autosaveRegistry.add(entry);
  return entry;
}

// Vor jedem Ansichtswechsel: alles Ausstehende sofort speichern. Einträge, deren Felder nicht mehr
// im Dokument stehen, fliegen danach aus dem Register.
async function flushAllAutosaves() {
  const all = [...autosaveRegistry];
  await Promise.all(all.map((e) => e.flush().catch(() => false)));
  for (const e of all) autosaveRegistry.delete(e);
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
function readDraftValue(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeDraftValue(key, value) {
  try {
    if (value == null || value === "") localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* nur diese Sitzung */ }
}

// Entwurf-Sicherung für ein Formular: sammelt bei jeder Eingabe (entprellt) die Werte über
// collect(), schreibt sie weg und meldet „Entwurf gesichert ✓". Wird mit dem Register gespült,
// damit auch ein schneller Seitenwechsel den letzten Tastendruck mitnimmt.
function wireDraft(form, key, { collect, isEmpty, statusEl = null, delay = 600 }) {
  const saver = createAutosave({
    delay,
    statusEl: null,
    save: async () => {
      const value = collect();
      writeDraftValue(key, isEmpty(value) ? null : value);
      setAutosaveStatus(statusEl, isEmpty(value) ? "" : "saved", isEmpty(value) ? "" : `Entwurf gesichert ✓ ${autosaveTime()}`);
    },
  });
  form.addEventListener("input", () => saver.schedule());
  form.addEventListener("change", () => saver.schedule());
  return {
    saver,
    read: () => readDraftValue(key),
    clear: () => { saver.cancel(); writeDraftValue(key, null); setAutosaveStatus(statusEl, "", ""); },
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
function wireAutosaveDialog(overlay, formSelector, { validate = () => "", save, afterClose = null, delay = 1000 }) {
  const form = overlay.querySelector(formSelector);
  const closeOverlay = overlay.remove.bind(overlay);
  let changed = false;
  let closing = false;
  const saver = createAutosave({
    statusEl: overlay.querySelector(".autosave-status"),
    delay,
    ready: () => {
      const msg = validate();
      showFormError(overlay, msg || "");
      return !msg;
    },
    save: async () => {
      try {
        await save();
        changed = true;
      } catch (err) {
        showFormError(overlay, err.message);
        throw err;
      }
    },
  });
  form.addEventListener("input", () => saver.schedule());
  form.addEventListener("change", () => saver.schedule());
  const finish = async () => {
    if (closing) return;
    closing = true;
    const ok = await saver.flush();
    if (!ok) { closing = false; return; }
    saver.dispose();
    closeOverlay();
    if (changed && afterClose) afterClose();
  };
  overlay.remove = () => { finish(); };
  overlay.forceRemove = () => { saver.dispose(); closeOverlay(); };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); finish(); });
  return saver;
}

// Seitenformular (Einstellungen): dieselbe Mechanik ohne Dialog. Der Speichern-Knopf bleibt als
// ausdrücklicher Weg (flush), die Statuszeile steht daneben.
function wireAutosaveForm(form, { validate = () => "", save, statusEl = null, delay = 1200 }) {
  const errorEl = () => form.querySelector(".form-error");
  const showError = (msg) => { const el = errorEl(); if (el) { el.textContent = msg || ""; el.hidden = !msg; } };
  const saver = createAutosave({
    statusEl,
    delay,
    ready: () => { const msg = validate(); showError(msg || ""); return !msg; },
    save: async () => {
      try { await save(); } catch (err) { showError(err.message); throw err; }
    },
  });
  form.addEventListener("input", () => saver.schedule());
  form.addEventListener("change", () => saver.schedule());
  form.addEventListener("submit", (ev) => { ev.preventDefault(); saver.schedule(); saver.flush(); });
  return saver;
}
