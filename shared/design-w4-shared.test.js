// Design-Welle 4, Paket zentral: Bausteine in shared/ (nur Node-Bordmittel, läuft in der CI ohne node_modules).
//   Titelschema öffentlicher Seiten (stack.pageTitle / stack.setPageTitle in links.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

// --- links.js im Kleinst-DOM -----------------------------------------------------------------------------------
function loadLinks({ name = "Muster IT", attrs = {}, title = "Vorher" } = {}) {
  const doc = {
    title,
    readyState: "complete",
    documentElement: { hasAttribute: (n) => n in attrs, dataset: { app: attrs["data-app"] || "" } },
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const sandbox = { document: doc, location: { hostname: "status.example.test" }, console };
  sandbox.window = sandbox;
  sandbox.stackBrand = { domain: "example.test", name, wordmark: "muster", tagline: "" };
  vm.createContext(sandbox);
  vm.runInContext(read("links.js"), sandbox, { filename: "links.js" });
  return { stack: sandbox.stack, doc };
}

test("pageTitle (Playbook 7f): „<Seitentitel> · <Marke>“, ohne Titel nur die Marke, nie doppelt", () => {
  const { stack } = loadLinks();
  assert.equal(stack.pageTitle("Freigabe Q3"), "Freigabe Q3 · Muster IT");
  assert.equal(stack.pageTitle(""), "Muster IT");
  assert.equal(stack.pageTitle(null), "Muster IT");
  assert.equal(stack.pageTitle("  Status \n Muster GmbH "), "Status Muster GmbH · Muster IT");
  assert.equal(stack.pageTitle("Muster IT"), "Muster IT");
  assert.equal(stack.pageTitle("Freigabe · Muster IT"), "Freigabe · Muster IT");
});

test("setPageTitle setzt document.title und gibt ihn zurück; ein Titel mit data-no-title bleibt von applyTitle unberührt", () => {
  const { stack, doc } = loadLinks({ attrs: { "data-formal": "", "data-no-title": "", "data-app": "status" }, title: "Status" });
  assert.equal(stack.setPageTitle("Dienste von Musterbau GmbH"), "Dienste von Musterbau GmbH · Muster IT");
  assert.equal(doc.title, "Dienste von Musterbau GmbH · Muster IT");
  stack.applyTitle();
  assert.equal(doc.title, "Dienste von Musterbau GmbH · Muster IT", "data-no-title: links.js ersetzt ihn nicht durch „App · Marke“");
});
