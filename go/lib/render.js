// Mailing rendering: substitutes {{placeholders}} in the stored HTML template per recipient and
// appends the recipient token (?r=) to every tracked URL so hits can be attributed to a person.
// Every substituted value is HTML-escaped; unknown placeholders are left literally and reported.
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)(?::([A-Za-z0-9_.-]+))?\s*\}\}/g;

function recipientUrls({ baseUrl, recipient, pixelToken, linksByCode, imagesByToken, filesByToken }) {
  const r = `?r=${encodeURIComponent(recipient.token)}`;
  const links = {};
  for (const [code] of linksByCode || []) links[code] = `${baseUrl}/${code}${r}`;
  const images = {};
  for (const [token, img] of imagesByToken || []) images[token] = `${baseUrl}/i/${token}.${img.ext}${r}`;
  const files = {};
  for (const [token, f] of filesByToken || []) files[token] = `${baseUrl}/f/${token}/${encodeURIComponent(f.filename)}${r}`;
  return { pixel: pixelToken ? `${baseUrl}/px/${pixelToken}.png${r}` : null, links, images, files };
}

// `preview: true` (Vorschau in der Oberflaeche): kein Oeffnungs-Pixel — das Anzeigen der Vorschau
// wuerde sonst beim Empfaenger als echte Oeffnung gezaehlt.
function renderMailing({ bodyHtml, recipient, pixelToken, linksByCode, imagesByToken, filesByToken, baseUrl, preview = false }) {
  const urls = recipientUrls({ baseUrl, recipient, pixelToken, linksByCode, imagesByToken, filesByToken });
  const unknown = [];
  const fields = recipient.fields && typeof recipient.fields === "object" ? recipient.fields : {};
  const html = String(bodyHtml || "").replace(PLACEHOLDER_RE, (whole, name, arg) => {
    if (!arg) {
      if (name === "name") return escapeHtml(recipient.name || "");
      if (name === "email") return escapeHtml(recipient.email || "");
      if (name === "pixel" && preview) return "";
      if (name === "pixel") return urls.pixel ? `<img src="${urls.pixel}" width="1" height="1" alt="" style="display:none">` : whole;
      if (Object.prototype.hasOwnProperty.call(fields, name)) return escapeHtml(fields[name]);
    } else {
      if (name === "link" && urls.links[arg]) return urls.links[arg];
      if (name === "image" && urls.images[arg]) return urls.images[arg];
      if (name === "file" && urls.files[arg]) return urls.files[arg];
    }
    unknown.push(arg ? `${name}:${arg}` : name);
    return whole;
  });
  return { html, unknown };
}

const EMAIL_RE = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/;

function parseRecipientsCsv(text) {
  const recipients = [];
  const errors = [];
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  if (!lines.some((l) => l.trim())) return { recipients, errors };
  const firstNonEmpty = lines.find((l) => l.trim());
  const delim = (firstNonEmpty.match(/;/g) || []).length >= (firstNonEmpty.match(/,/g) || []).length ? ";" : ",";
  const split = (l) => l.split(delim).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
  let header = null;
  let startIdx = 0;
  const firstCells = split(firstNonEmpty).map((c) => c.toLowerCase());
  if (firstCells[0] === "email" || firstCells[0] === "e-mail") {
    header = split(firstNonEmpty).map((c, i) => (i === 0 ? "email" : i === 1 && /^name$/i.test(c) ? "name" : c.toLowerCase().replace(/[^a-z0-9_]/g, "_")));
    startIdx = lines.indexOf(firstNonEmpty) + 1;
  }
  const seen = new Set();
  for (let i = startIdx; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const cells = split(raw);
    const email = (cells[0] || "").toLowerCase();
    if (!EMAIL_RE.test(email)) {
      errors.push({ line: i + 1, message: `Ungültige E-Mail-Adresse: ${cells[0] || ""}` });
      continue;
    }
    if (seen.has(email)) {
      errors.push({ line: i + 1, message: `Doppelte E-Mail-Adresse: ${email}` });
      continue;
    }
    seen.add(email);
    const name = cells[1] || "";
    const fields = {};
    if (header) for (let c = 2; c < header.length; c++) if (header[c]) fields[header[c]] = cells[c] || "";
    recipients.push({ email, name, fields });
  }
  return { recipients, errors };
}

module.exports = { renderMailing, recipientUrls, parseRecipientsCsv, escapeHtml };
