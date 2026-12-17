// head-env.js — Kopf-Bausteine für Tests, die Browser-Skripte in einem vm-Kontext laufen lassen (Design-Welle 3, DK-06).
// Die Skripte rufen pageHeadHtml/rmmAdminHead/… als Globals auf (klassische Skripte); der Kontext bringt sie hier mit.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUBLIC = path.join(__dirname, "..", "public");
const { pageHeadHtml, customerSlotHtml } = require("../public/page-head.js");

/** pageHeadHtml und customerSlotHtml als Globals in einen Kontext-Satz (vor vm.createContext). */
function withPageHead(ctx) {
  ctx.pageHeadHtml = pageHeadHtml;
  ctx.customerSlotHtml = customerSlotHtml;
  return ctx;
}

/** Zusätzlich die echten Kopf-Funktionen der RMM-Einstellungen (rmmAdminHead) bzw. des Dashboards (rmmDashHead) laden. */
function loadAdminHead(ctx, { dash = false } = {}) {
  const files = ["rmm-admin-ui.js", ...(dash ? ["rmm-fleet-ui.js"] : [])];
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(PUBLIC, f), "utf8"), ctx, { filename: f });
}

module.exports = { withPageHead, loadAdminHead, pageHeadHtml, customerSlotHtml };
