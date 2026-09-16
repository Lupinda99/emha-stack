const { clean, buildWifiQrContent, buildVcardQrContent, isHttpUrl } = require("./qrContent");

const MAX_ENTRIES = 200;

// Validates+normalizes raw form rows into {title, subtitle, qrContent} for the four QR-based
// label types. Invalid rows (missing required field) are silently skipped, same as a row a user
// left blank — there's nothing more specific to tell them per-row without a lot of extra API
// surface for a low-stakes internal tool.
function buildEntries(type, rawEntries) {
  const entries = Array.isArray(rawEntries) ? rawEntries.slice(0, MAX_ENTRIES) : [];
  const results = [];
  for (const e of entries) {
    let title, subtitle, qrContent;
    if (type === "wifi") {
      const ssid = clean(e.ssid);
      if (!ssid) continue;
      const encryption = clean(e.encryption) || "WPA";
      title = ssid;
      subtitle = encryption === "nopass" ? "WLAN (offen)" : "WLAN-Zugang";
      qrContent = buildWifiQrContent({ ssid, password: clean(e.password), encryption, hidden: !!e.hidden });
    } else if (type === "url") {
      const url = clean(e.url);
      if (!url || !isHttpUrl(url)) continue;
      title = clean(e.title) || url;
      subtitle = url;
      qrContent = url;
    } else if (type === "vcard") {
      const name = clean(e.name);
      if (!name) continue;
      const company = clean(e.company);
      title = name;
      subtitle = company || clean(e.phone);
      qrContent = buildVcardQrContent({ name, company, phone: clean(e.phone), email: clean(e.email) });
    } else {
      title = clean(e.title);
      if (!title) continue;
      subtitle = clean(e.subtitle);
      qrContent = subtitle ? `${title} - ${subtitle}` : title;
    }
    results.push({ title, subtitle, qrContent });
  }
  return results;
}

module.exports = { MAX_ENTRIES, buildEntries };
