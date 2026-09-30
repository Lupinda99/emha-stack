// Durchklick-Rest 2026-09-30 (w0d): Vorlagen-Knöpfe ohne Auswahl deaktiviert mit Grund.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const js = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

test("labels: Laden/Duplizieren/Exportieren/Löschen werden ohne Vorlage gesperrt und tragen den Grund", () => {
  assert.match(js, /function syncTemplateButtons\(\)/);
  assert.match(js, /\[templateLoadBtn, templateDuplicateBtn, templateExportBtn, templateDeleteBtn\]/);
  assert.match(js, /TEMPLATE_NEEDS_SELECTION_HINT = "Zuerst oben eine Vorlage auswählen\."/);
  assert.match(js, /templateSelect\.addEventListener\("change", syncTemplateButtons\)/);
});

test("labels: nach Laden der Liste, Speichern und Import wird der Zustand nachgezogen", () => {
  assert.ok((js.match(/syncTemplateButtons\(\);/g) || []).length >= 4);
});

test("labels: Rechte-Sperre (data-perm) wird nicht überschrieben", () => {
  assert.match(js, /getAttribute\("data-perm"\)/);
  assert.match(js, /lockedByPerm/);
});
