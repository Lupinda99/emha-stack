// shared/save-bar.js — schwebende Speichern-Leiste für Formulare (2026-11-13, W1-S).
//
// Das EINE Speichermuster für Formulare: Sobald sich ein Feld ändert, erscheint unten im Formular eine
// klebende Leiste „Ungespeicherte Änderungen · Verwerfen · Speichern“. Schalter und Listen, die sofort
// wirken, speichern dagegen selbst (Autosave + Hinweis) und brauchen sie nicht. Katalog: shared/design.html.
//
//   const bar = window.stackSaveBar.attach(form, {
//     onSave: async () => { await api(…); },          // wirft bei Fehler; Leiste bleibt dann offen
//     onDiscard: () => render(),                      // Ansicht neu aufbauen (Standard: form.reset())
//   });
//   bar.markClean();  // nach externem Speichern; bar.isDirty(); bar.detach()
//
// Das Formular braucht keinen eigenen Speichern-Knopf; ein Submit (Enter) löst onSave aus.
// Zustand immer mit Wort („Ungespeicherte Änderungen“), nie nur Farbe.
(function (root) {
  "use strict";

  let current = null;

  // Stand eines Formulars als Text: Name/Id + Wert (Haken bei Ankreuzfeldern). Passwortfelder zählen mit,
  // damit ein neu getipptes Geheimnis die Leiste öffnet. data-save-ignore nimmt ein Feld aus.
  function snapshot(elements) {
    const parts = [];
    Array.prototype.forEach.call(elements || [], (el) => {
      const key = el.name || el.id;
      if (!key || el.type === "submit" || el.type === "button" || el.type === "reset") return;
      if (el.dataset && el.dataset.saveIgnore !== undefined) return;
      if (el.type === "checkbox") parts.push(key + ":" + (el.checked ? "1" : "0"));
      else if (el.type === "radio") parts.push(key + "=" + el.value + ":" + (el.checked ? "1" : "0"));
      else if (el.type === "file") parts.push(key + ":" + ((el.files && el.files.length) || 0));
      else parts.push(key + "=" + el.value);
    });
    return parts.join("\u0001");
  }

  function attach(form, opts) {
    const o = opts || {};
    let base = snapshot(form.elements);
    let busy = false;
    let dirty = false;
    const bar = document.createElement("div");
    bar.className = "save-bar";
    bar.hidden = true;
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Ungespeicherte Änderungen");
    bar.innerHTML =
      '<span class="save-bar-text" role="status"><span aria-hidden="true">●</span> Ungespeicherte Änderungen</span>' +
      '<span class="save-bar-actions">' +
      '<button type="button" class="btn btn-ghost" data-save-bar="discard">Verwerfen</button>' +
      '<button type="submit" class="btn btn-primary" data-save-bar="save">Speichern</button>' +
      "</span>";
    form.appendChild(bar);
    const saveBtn = bar.querySelector('[data-save-bar="save"]');
    const discardBtn = bar.querySelector('[data-save-bar="discard"]');

    function refresh() {
      dirty = snapshot(form.elements) !== base;
      bar.hidden = !dirty && !busy;
    }
    const onInput = () => { if (!busy) refresh(); };
    form.addEventListener("input", onInput);
    form.addEventListener("change", onInput);

    async function save(ev) {
      if (ev) ev.preventDefault();
      if (busy) return;
      busy = true;
      saveBtn.disabled = true;
      discardBtn.disabled = true;
      const label = saveBtn.textContent;
      saveBtn.textContent = "Speichert …";
      // Stand beim Klick merken: was während des Speicherns noch getippt wird, ist danach weiter „ungespeichert“
      // (sonst ginge es lautlos verloren, weil die Leiste den neuen Stand für gespeichert hielte).
      const sent = snapshot(form.elements);
      try {
        await o.onSave();
        base = sent;
      } catch (err) {
        // Den Fehler zeigt onSave selbst (Feldmeldung); die Leiste bleibt offen.
      } finally {
        busy = false;
        saveBtn.disabled = false;
        discardBtn.disabled = false;
        saveBtn.textContent = label;
        // War die Ansicht neu aufgebaut, ist das Formular nicht mehr im Dokument.
        if (form.isConnected !== false) refresh();
      }
    }
    form.addEventListener("submit", save);
    discardBtn.addEventListener("click", () => {
      if (typeof o.onDiscard === "function") { o.onDiscard(); return; }
      form.reset();
      form.dispatchEvent(new Event("change", { bubbles: true }));
      base = snapshot(form.elements);
      refresh();
    });

    const guard = (ev) => { if (dirty && form.isConnected !== false) { ev.preventDefault(); ev.returnValue = ""; } };
    window.addEventListener("beforeunload", guard);
    const handle = {
      isDirty: () => dirty && form.isConnected !== false,
      markClean() { base = snapshot(form.elements); refresh(); },
      detach() { window.removeEventListener("beforeunload", guard); bar.remove(); if (current === handle) current = null; },
    };
    current = handle;
    return handle;
  }

  // Hat die Seite ungespeicherte Änderungen? (Seitennavigation fragt vor dem Wechsel nach.)
  const isDirty = () => !!(current && current.isDirty());

  const api = { attach, snapshot, isDirty };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.stackSaveBar = api;
})(typeof window !== "undefined" ? window : globalThis);
