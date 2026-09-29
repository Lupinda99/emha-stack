// Zusammenfassen nackter <label for>+Feld-Folgen zu .field (shared/form-layout.js).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { planFields } = require("./form-layout.js");

const L = (htmlFor, classes = []) => ({ tag: "label", id: "", htmlFor, classes, containsIds: [] });
const I = (id, tag = "input", classes = []) => ({ tag, id, htmlFor: "", classes, containsIds: [] });
const W = (ids, classes = []) => ({ tag: "div", id: "", htmlFor: "", classes, containsIds: ids });
const P = (classes) => ({ tag: "p", id: "", htmlFor: "", classes, containsIds: [] });

test("Beschriftung + Feld + Hinweis/Fehler werden eine Gruppe", () => {
  const items = [{ tag: "h2", id: "", htmlFor: "", classes: [], containsIds: [] }, L("a"), I("a"), P(["hint"]), L("b"), I("b", "select"), P(["field-error"]), L("c"), I("c", "textarea")];
  assert.deepEqual(planFields(items), [[1, 3], [4, 6], [7, 8]]);
});

test("Feld in einer Hülle (Eingabe mit Knöpfen) zählt, fremde Nachbarn nicht", () => {
  assert.deepEqual(planFields([L("pw"), W(["pw", "pw-show"], ["input-with-actions"])]), [[0, 1]]);
  assert.deepEqual(planFields([L("x"), I("y")]), [], "Beschriftung gehört zu einem anderen Feld");
  assert.deepEqual(planFields([L("x"), W(["x"], ["actions"])]), [], "Knopfleiste ist kein Feld");
});

test("Ankreuzfelder, Schalter und Beschriftungen ohne for bleiben unberührt", () => {
  assert.deepEqual(planFields([L("a", ["check"]), I("a", "input")]), []);
  assert.deepEqual(planFields([L("a", ["switch-line"]), I("a")]), []);
  assert.deepEqual(planFields([L(""), I("a")]), []);
});

test("Zusatzzeile direkt nach der Eingabe (.muted) gehört zum Feld, ein Absatz ohne Klasse nicht", () => {
  assert.deepEqual(planFields([L("a"), I("a"), P(["muted", "small"])]), [[0, 2]]);
  assert.deepEqual(planFields([L("a"), I("a"), P([])]), [[0, 1]]);
});

test("verstecktes Werteträgerfeld zwischen Beschriftung und Eingabe (Tag-Eingabe) gehört dazu", () => {
  const hidden = { tag: "input", id: "t", htmlFor: "", classes: [], containsIds: [], hiddenInput: true };
  assert.deepEqual(planFields([L("t-entry"), hidden, W(["t-entry"], ["taginput"]), { tag: "datalist", id: "o", htmlFor: "", classes: [], containsIds: [] }]), [[0, 3]]);
});

test("Beschriftung, die ihr Feld umschließt, ist selbst ein Feld; Ankreuzfelder nicht", () => {
  const WL = (classes = []) => ({ tag: "label", id: "", htmlFor: "", classes, containsIds: [], wrapsControl: true });
  assert.deepEqual(planFields([WL(), P(["hint"]), WL(), I("x")]), [[0, 1], [2, 2]]);
  assert.deepEqual(planFields([WL(["check"]), WL(["switch-line"])]), []);
});
