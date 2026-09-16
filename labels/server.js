// labels.emha.app — printable QR/barcode asset-label generator. Stateless per request, like
// convert: nothing uploaded or generated here is kept beyond the response.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const QRCode = require("qrcode");
const { parse } = require("csv-parse/sync");

const app = express();

app.get("/healthz", (req, res) => res.status(200).send("ok"));

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.set("trust proxy", true);
app.use(express.json());
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
});

const MAX_ENTRIES = 200;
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

app.post("/api/labels/generate", async (req, res) => {
  const type = ["text", "wifi", "url", "vcard"].includes(req.body.type) ? req.body.type : "text";
  const entries = Array.isArray(req.body.entries) ? req.body.entries : [];
  if (entries.length === 0) return res.status(400).json({ error: "Keine Einträge angegeben" });
  if (entries.length > MAX_ENTRIES) return res.status(400).json({ error: `Maximal ${MAX_ENTRIES} Labels auf einmal` });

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
      if (!url || !isHttpUrl(url)) continue; // silently skip invalid rows, same as a missing title in text mode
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
    const qr = await QRCode.toDataURL(qrContent, { margin: 1, width: 160 });
    results.push({ title, subtitle, qr });
  }
  if (results.length === 0) return res.status(400).json({ error: "Keine gültigen Einträge" });
  res.json({ entries: results });
});

// CSV upload only ever produces the {title, subtitle} rows the form itself accepts — this is a
// parse step, not a write anywhere, so the multer memory limit and 5MB cap are the only guards
// this needs (same "internal, trusted staff, small files" posture as the rest of this app).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.post("/api/labels/parse-csv", upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
  let text;
  try {
    text = req.file.buffer.toString("utf8");
  } catch {
    return res.status(400).json({ error: "Datei konnte nicht gelesen werden" });
  }
  let rows;
  try {
    rows = parse(text, { skip_empty_lines: true, trim: true, relax_column_count: true });
  } catch (err) {
    return res.status(400).json({ error: "CSV konnte nicht gelesen werden: " + err.message });
  }
  // Tolerate an optional header row (first cell not looking like it's meant as a real label title
  // is impossible to detect reliably, so just check for common header words instead).
  if (rows.length > 0 && /^(titel|title|name|bezeichnung)$/i.test((rows[0][0] || "").trim())) {
    rows = rows.slice(1);
  }
  const entries = rows
    .filter((r) => r[0] && String(r[0]).trim())
    .slice(0, MAX_ENTRIES)
    .map((r) => ({ title: String(r[0]).trim().slice(0, MAX_FIELD_LEN), subtitle: String(r[1] || "").trim().slice(0, MAX_FIELD_LEN) }));
  res.json({ entries });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = 3000;
app.listen(PORT, () => console.log(`labels listening on ${PORT}`));
