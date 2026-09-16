const bwipjs = require("bwip-js");

const BCID = {
  code128: "code128",
  code39: "code39",
  ean13: "ean13",
  datamatrix: "datamatrix",
};

// Standard GS1 EAN-13 checksum: odd positions (1-indexed, i.e. even array indices) weight 1,
// even positions weight 3; check digit is whatever brings the total to the next multiple of 10.
// Verified against a real, widely-published GTIN example in the tests, not just self-consistency.
function ean13CheckDigit(digits12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

// Whether `content` can actually be encoded as `symbology` — checked up front so a bad row is
// silently skipped (same pattern as the other label types) instead of surfacing a raw bwip-js
// exception to the user, or worse, an EAN-13 that LOOKS right but carries a wrong check digit.
function isValidForSymbology(symbology, content) {
  if (!content) return false;
  if (symbology === "ean13") {
    if (/^\d{12}$/.test(content)) return true;
    if (/^\d{13}$/.test(content)) return Number(content[12]) === ean13CheckDigit(content);
    return false;
  }
  if (symbology === "code39") {
    // bwip-js's Code 39 encoder only accepts the symbology's native character set.
    return /^[A-Z0-9 \-.$/+%]+$/.test(content);
  }
  // Code128 and DataMatrix both handle arbitrary printable text.
  return BCID[symbology] != null;
}

async function generateBarcodeBuffer(symbology, content) {
  const bcid = BCID[symbology];
  if (!bcid) throw new Error("Unbekannter Strichcode-Typ");
  return bwipjs.toBuffer({
    bcid,
    text: content,
    scale: 3,
    height: symbology === "datamatrix" ? 12 : 10,
    includetext: false,
    backgroundcolor: "FFFFFF",
  });
}

module.exports = { BCID, ean13CheckDigit, isValidForSymbology, generateBarcodeBuffer };
