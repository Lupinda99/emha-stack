// Local IEEE OUI vendor lookup (Wireshark's public "manuf" database, converted at build time —
// see data/mac-vendors.tsv and its own header comment for the exact source/format). Replaced the
// old api.macvendors.com HTTP call (2026-09-14): every MAC address that goes through this never
// leaves the network, and the lookup is instant. Shared by the scan import (server.js) and the
// agent network scan (network-routes.js).
const fs = require("fs");
const path = require("path");

const MAC_VENDOR_MAP = new Map();
for (const line of fs.readFileSync(path.join(__dirname, "..", "data", "mac-vendors.tsv"), "utf8").split("\n")) {
  const tab = line.indexOf("\t");
  if (tab === -1) continue;
  MAC_VENDOR_MAP.set(line.slice(0, tab), line.slice(tab + 1).trim());
}

// IEEE allocates MAC prefixes at three sizes (24/28/36-bit) — try the most specific match first
// (36-bit, i.e. the first 9 hex digits), then 28-bit (7 digits), then the standard 24-bit OUI
// (6 digits), same precedence the manuf file itself encodes via its "/28"/"/36" suffixes.
function lookupMacVendor(mac) {
  const hex = String(mac || "")
    .replace(/[^0-9A-Fa-f]/g, "")
    .toUpperCase();
  for (const len of [9, 7, 6]) {
    if (hex.length < len) continue;
    const hit = MAC_VENDOR_MAP.get(hex.slice(0, len));
    if (hit) return hit;
  }
  return "";
}

module.exports = { lookupMacVendor };
