// Unternehmensdaten (Reiter „Unternehmen", GET /api/internal/company). Keine Geheimnisse.
// Marke und Domain kommen aus der Umgebung (Whitelabel) und werden nur angezeigt.
"use strict";
const { kvGet, kvSet } = require("./db");
const { defaultHours } = require("./validate");

function emptyCompany() {
  return {
    name: "", street: "", zip: "", city: "", country: "Deutschland", phone: "", email: "", website: "", vatId: "",
    // Datenschutzerklaerung-URL (Bugfix 2026-09-24): fuer den Fuss des Kundenportals -- ohne
    // gesetzte URL bleibt dort einfach kein Link.
    privacyUrl: "",
    // Impressum-URL (Audit TK-02): ebenfalls nur für den Fuß des Kundenportals.
    imprintUrl: "",
    timezone: "Europe/Berlin", hours: defaultHours(), holidayState: "BW", freeDays: [], senderName: "", signature: "",
  };
}

function getCompany(db) {
  const stored = kvGet(db, "company", null);
  return { ...emptyCompany(), ...(stored || {}), configured: !!(stored && stored.name) };
}

function saveCompany(db, value, actor) {
  kvSet(db, "company", value, actor);
  return getCompany(db);
}

function brandInfo() {
  return {
    domain: process.env.DOMAIN || "localhost",
    brandName: process.env.BRAND_NAME || process.env.DOMAIN || "localhost",
    brandWordmark: process.env.BRAND_WORDMARK || "",
  };
}

// Logo des IT-Betriebs für PDFs und Druckansichten aller Apps (lib/stack-branding.js). Liegt
// base64-kodiert im kv; Prüfung (PNG/JPEG, ≤ 1 MB, ≤ 4000 px) macht checkLogo() vor dem Speichern.
function getLogo(db) {
  const stored = kvGet(db, "company.logo", null);
  if (!stored || !stored.data) return null;
  return { type: stored.type, width: stored.width, height: stored.height, updatedAt: stored.updatedAt, data: Buffer.from(stored.data, "base64") };
}
function logoInfo(db) {
  const l = getLogo(db);
  return l ? { set: true, type: l.type, width: l.width, height: l.height, updatedAt: l.updatedAt } : { set: false };
}
function saveLogo(db, buf, check, actor) {
  kvSet(db, "company.logo", { type: check.type, width: check.width, height: check.height, updatedAt: Date.now(), data: buf.toString("base64") }, actor);
}
function deleteLogo(db, actor) {
  kvSet(db, "company.logo", null, actor);
}

module.exports = { getCompany, saveCompany, emptyCompany, brandInfo, getLogo, logoInfo, saveLogo, deleteLogo };
