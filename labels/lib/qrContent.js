const MAX_FIELD_LEN = 120;

function clean(v) {
  return String(v || "").trim().slice(0, MAX_FIELD_LEN);
}

// Escaping rules per the informal but widely-supported Wi-Fi QR format (WIFI:T:<enc>;S:<ssid>;
// P:<pass>;H:<hidden>;;), used by Android's and iOS's own camera-based Wi-Fi-join scanners:
// backslash, semicolon, comma and colon inside a field must be backslash-escaped so they aren't
// mistaken for a field separator.
function escapeWifiField(v) {
  return String(v || "").replace(/([\\;,:])/g, "\\$1");
}
function buildWifiQrContent({ ssid, password, encryption, hidden }) {
  const enc = encryption === "WEP" ? "WEP" : encryption === "nopass" ? "nopass" : "WPA";
  const parts = [`T:${enc}`, `S:${escapeWifiField(ssid)}`];
  if (enc !== "nopass") parts.push(`P:${escapeWifiField(password)}`);
  if (hidden) parts.push("H:true");
  return `WIFI:${parts.join(";")};;`;
}

// vCard 3.0, minimal fields — escaping backslash/semicolon/comma per the spec is enough for the
// short single-line values this form collects (no multi-line addresses/notes here).
function escapeVcardField(v) {
  return String(v || "").replace(/([\\;,])/g, "\\$1");
}
function buildVcardQrContent({ name, company, phone, email }) {
  const lines = ["BEGIN:VCARD", "VERSION:3.0"];
  lines.push(`N:;${escapeVcardField(name)};;;`);
  lines.push(`FN:${escapeVcardField(name)}`);
  if (company) lines.push(`ORG:${escapeVcardField(company)}`);
  if (phone) lines.push(`TEL:${escapeVcardField(phone)}`);
  if (email) lines.push(`EMAIL:${escapeVcardField(email)}`);
  lines.push("END:VCARD");
  return lines.join("\n");
}

function isHttpUrl(u) {
  try {
    const parsed = new URL(u);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

module.exports = {
  MAX_FIELD_LEN,
  clean,
  escapeWifiField,
  buildWifiQrContent,
  escapeVcardField,
  buildVcardQrContent,
  isHttpUrl,
};
