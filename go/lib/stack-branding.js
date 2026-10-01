// Logos für PDFs und Druckansichten (Ausbau-Playbook 2026-09-24, Paket A).
//
// Zwei Logos: das des IT-Betriebs (Einstellungen → Unternehmen, liegt in settings) und das des
// Kunden (Kundenakte, liegt im Kundenstamm customers). Jede App mit PDF-Export holt beide über die
// internen Pfade, merkt sie sich 5 Minuten und setzt sie in die Kopfzeile ihrer PDFs:
//   GET http://settings:3000/api/internal/company/logo        Dienst-Token (Übergang: SETTINGS_INTERNAL_SECRET)
//   GET http://customers:3000/api/internal/customers/:id/logo Dienst-Token (Übergang: CUSTOMERS_INTERNAL_SECRET)
// Header setzt service-auth.js (Kopie liegt daneben, Paket service-auth 2026-10-01).
// Fehlt ein Geheimnis, ein Logo oder ein Dienst, gibt es eben kein Logo — ein PDF scheitert nie
// an seinem Schmuck.
//
// KANONISCHE DATEI: settings/client/stack-branding.js. Byteidentische Kopien liegen in den Apps
// unter lib/stack-branding.js (Drift-Test settings/test/client-copies.test.js). Änderungen nur
// hier und dann überall gleich ziehen.
"use strict";
const { serviceHeaders } = require("./service-auth");

const MAX_LOGO_BYTES = 1024 * 1024;
const MAX_LOGO_DIM = 4000;
const TYPES = { png: "image/png", jpeg: "image/jpeg" };

// Prüft Bilddaten eines hochgeladenen Logos: nur PNG oder JPEG (das kann pdfkit einbetten),
// höchstens 1 MB und 4000 px je Seite. Liefert { type, width, height } oder { error }.
function checkLogo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { error: "Keine Bilddatei erhalten." };
  if (buf.length > MAX_LOGO_BYTES) return { error: "Das Logo ist größer als 1 MB." };
  let type = null;
  let width = 0;
  let height = 0;
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString("ascii", 12, 16) === "IHDR") {
    type = TYPES.png;
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  } else if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    type = TYPES.jpeg;
    // SOF-Marker suchen (C0–CF außer C4/C8/CC): dort stehen Höhe und Breite.
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        height = buf.readUInt16BE(i + 5);
        width = buf.readUInt16BE(i + 7);
        break;
      }
      if (len < 2) break;
      i += 2 + len;
    }
  }
  if (!type) return { error: "Bitte ein PNG- oder JPEG-Bild hochladen (SVG kann nicht in PDFs eingebettet werden)." };
  if (!width || !height) return { error: "Die Bildgröße ließ sich nicht lesen — Datei beschädigt?" };
  if (width > MAX_LOGO_DIM || height > MAX_LOGO_DIM) return { error: `Das Logo ist größer als ${MAX_LOGO_DIM} × ${MAX_LOGO_DIM} Pixel.` };
  return { type, width, height };
}

function createBranding({
  settingsUrl = process.env.SETTINGS_URL || "http://settings:3000",
  settingsSecret = process.env.SETTINGS_INTERNAL_SECRET || "",
  customersUrl = process.env.CUSTOMERS_URL || "http://customers:3000",
  customersSecret = process.env.CUSTOMERS_INTERNAL_SECRET || "",
  app = "",
  fetchImpl,
  cacheMs = 5 * 60 * 1000,
  timeoutMs = 4000,
  now = () => Date.now(),
} = {}) {
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  const cache = new Map(); // key → { at, value }

  async function fetchLogo(url, secret, target) {
    if (!secret) return null;
    try {
      const res = await doFetch(url, {
        headers: serviceHeaders(target, { legacySecret: secret, iss: app }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return null;
      const data = Buffer.from(await res.arrayBuffer());
      const check = checkLogo(data);
      return check.error ? null : { type: check.type, width: check.width, height: check.height, data };
    } catch {
      return null;
    }
  }

  async function cached(key, loader) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < cacheMs) return hit.value;
    const value = await loader();
    cache.set(key, { at: now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }

  const root = (u) => String(u).replace(/\/+$/, "");
  // settings nimmt für genau diesen Lesepfad auch das Kundenstamm-Geheimnis an — Apps ohne
  // SETTINGS_INTERNAL_SECRET (know, lookup …) kommen so ans Firmenlogo, nicht aber an den Mailversand.
  const companyLogo = () => cached("company", () => fetchLogo(`${root(settingsUrl)}/api/internal/company/logo`, settingsSecret || customersSecret, "settings"));
  const customerLogo = (centralId) => {
    const id = String(centralId || "").trim();
    if (!id || !/^[\w-]{1,100}$/.test(id)) return Promise.resolve(null);
    return cached(`customer:${id}`, () => fetchLogo(`${root(customersUrl)}/api/internal/customers/${encodeURIComponent(id)}/logo`, customersSecret, "customers"));
  };

  // Beide Logos für ein PDF; customerCentralId darf fehlen.
  async function load(customerCentralId) {
    const [company, customer] = await Promise.all([companyLogo(), customerLogo(customerCentralId)]);
    return { company, customer };
  }

  // Druckansichten im Browser: die App liefert die Logos selbst aus (dieselbe Origin, CSP img-src
  // 'self'). Nur für angemeldete Nutzer — die Routen hängen hinter der Anmeldung der App.
  //
  // Fehlt das Logo, gibt es 204 statt 404 (UX-Tiefe-Runde 2026-09-26): ein fehlendes Firmen- oder
  // Kundenlogo ist der Normalfall (nicht jeder Kunde hat eins), kein Fehler — 404 erzeugte bei
  // jedem Laden unnötiges Konsolen-/Netzwerk-Rauschen. Das <img> bleibt so oder so `hidden`, bis
  // `load` feuert (siehe shared/print-brand.js) — daran ändert der Statuscode nichts.
  function mountRoutes(expressApp) {
    const send = (res, logo) => {
      if (!logo) return res.status(204).end();
      res.set("Content-Type", logo.type);
      res.set("Cache-Control", "private, max-age=300");
      res.set("X-Content-Type-Options", "nosniff");
      res.send(logo.data);
    };
    expressApp.get("/api/branding/company-logo", async (req, res) => send(res, await companyLogo()));
    expressApp.get("/api/branding/customer-logo/:centralId", async (req, res) => send(res, await customerLogo(req.params.centralId)));
  }

  return { companyLogo, customerLogo, load, mountRoutes, clear: () => cache.clear() };
}

// Setzt die Logos in eine PDF-Kopfzeile (pdfkit). Jedes Logo sitzt auf einer weißen, abgerundeten
// Fläche — so bleibt ein transparentes oder dunkles Logo auch auf einem farbigen Kopfband lesbar.
//   box: { x, y, width, height } — der verfügbare Streifen (z. B. das Kopfband ohne Rand)
// Liefert { leftWidth, rightWidth }: so viel Platz belegen die Logos links/rechts (inkl. Abstand),
// damit der Aufrufer seinen Text daneben setzen kann. Ein kaputtes Bild wird übersprungen.
function drawLogos(doc, branding, box, { gap = 12, maxWidth = 150, padding = 6, background = "#ffffff" } = {}) {
  const out = { leftWidth: 0, rightWidth: 0 };
  if (!branding) return out;
  const place = (logo, align) => {
    if (!logo || !logo.data) return 0;
    const innerH = box.height - padding * 2;
    const scale = Math.min(innerH / logo.height, (maxWidth - padding * 2) / logo.width);
    const w = Math.max(1, logo.width * scale);
    const h = Math.max(1, logo.height * scale);
    const boxW = w + padding * 2;
    const x = align === "left" ? box.x : box.x + box.width - boxW;
    try {
      doc.save();
      doc.roundedRect(x, box.y, boxW, box.height, 4).fill(background);
      doc.image(logo.data, x + padding, box.y + (box.height - h) / 2, { width: w, height: h });
      doc.restore();
    } catch {
      try { doc.restore(); } catch { /* nichts offen */ }
      return 0;
    }
    return boxW + gap;
  };
  out.leftWidth = place(branding.company, "left");
  out.rightWidth = place(branding.customer, "right");
  return out;
}

module.exports = { createBranding, drawLogos, checkLogo, MAX_LOGO_BYTES };
