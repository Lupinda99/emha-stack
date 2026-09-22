// Unternehmensdaten (Reiter „Unternehmen", GET /api/internal/company). Keine Geheimnisse.
// Marke und Domain kommen aus der Umgebung (Whitelabel) und werden nur angezeigt.
"use strict";
const { kvGet, kvSet } = require("./db");
const { defaultHours } = require("./validate");

function emptyCompany() {
  return {
    name: "", street: "", zip: "", city: "", country: "Deutschland", phone: "", email: "", website: "", vatId: "",
    timezone: "Europe/Berlin", hours: defaultHours(), senderName: "", signature: "",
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

module.exports = { getCompany, saveCompany, emptyCompany, brandInfo };
