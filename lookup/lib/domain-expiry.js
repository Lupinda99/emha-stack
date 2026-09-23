"use strict";

// Parses the free-text expiry date whois registries return (extractWhoisFields() in server.js
// already pulls the raw string out of the varying label spellings — this just turns that string
// into a real date). Most registries use RFC 3339-ish timestamps Date() already handles; a few
// older-style ccTLD registries still use "DD-Mon-YYYY", which Date() does not parse reliably.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function parseWhoisExpiry(raw) {
  if (!raw) return { valid: false, date: null };
  // DD-Mon-YYYY first and always as UTC: V8's Date() does accept "15-Jan-2027", but as LOCAL
  // time — on a host outside UTC that is the previous day in toISOString().
  const m = String(raw).match(/^(\d{1,2})[-\/]([A-Za-z]{3})[-\/](\d{4})/);
  let d;
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    d = new Date(Date.UTC(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])));
  } else {
    d = new Date(raw);
  }
  if (isNaN(d.getTime())) return { valid: false, date: null };
  return { valid: true, date: d.toISOString() };
}

function daysUntil(isoDate, now = Date.now()) {
  return Math.round((new Date(isoDate).getTime() - now) / (1000 * 60 * 60 * 24));
}

module.exports = { parseWhoisExpiry, daysUntil };
