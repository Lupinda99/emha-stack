const { clean, buildWifiQrContent, buildVcardQrContent, isHttpUrl } = require("./qrContent");

const MAX_ENTRIES = 200;

// A7-Audit ("ehrliche Mengenmeldung"): der Cap bei MAX_ENTRIES und das Überspringen ungültiger
// Zeilen liefen bisher beide lautlos — bei 250 gesendeten Zeilen fehlten 50 unbemerkt. Die
// zurückgegebenen Arrays bleiben normale Arrays (jeder bestehende Aufrufer, der nur .length/[i]
// anschaut, funktioniert unverändert), bekommen aber zusätzlich totalRows/truncated/skipped als
// Eigenschaften angehängt — server.js liest die für die Antwort-Header X-Labels-Count/
// X-Labels-Skipped, die Oberfläche warnt damit vor bzw. nach dem Erzeugen.
function withMeta(results, totalRows, skipped) {
  results.totalRows = totalRows;
  results.truncated = totalRows > MAX_ENTRIES;
  results.skipped = skipped;
  return results;
}

// Validates+normalizes raw form rows into {title, subtitle, qrContent} for the four QR-based
// label types. Invalid rows (missing required field) are counted in .skipped, same as a row a
// user left blank — there's nothing more specific to tell them per-row without a lot of extra API
// surface for a low-stakes internal tool, but the COUNT is no longer silent.
function buildEntries(type, rawEntries) {
  const source = Array.isArray(rawEntries) ? rawEntries : [];
  const entries = source.slice(0, MAX_ENTRIES);
  const results = [];
  let skipped = 0;
  for (const e of entries) {
    let title, subtitle, qrContent;
    if (type === "wifi") {
      const ssid = clean(e.ssid);
      if (!ssid) { skipped++; continue; }
      const encryption = clean(e.encryption) || "WPA";
      title = ssid;
      subtitle = encryption === "nopass" ? "WLAN (offen)" : "WLAN-Zugang";
      qrContent = buildWifiQrContent({ ssid, password: clean(e.password), encryption, hidden: !!e.hidden });
    } else if (type === "url") {
      const url = clean(e.url);
      if (!url || !isHttpUrl(url)) { skipped++; continue; }
      title = clean(e.title) || url;
      subtitle = url;
      qrContent = url;
    } else if (type === "vcard") {
      const name = clean(e.name);
      if (!name) { skipped++; continue; }
      const company = clean(e.company);
      title = name;
      subtitle = company || clean(e.phone);
      qrContent = buildVcardQrContent({ name, company, phone: clean(e.phone), email: clean(e.email) });
    } else if (type === "asset") {
      const inventarnummer = clean(e.inventarnummer);
      if (!inventarnummer) { skipped++; continue; }
      const bezeichnung = clean(e.bezeichnung);
      const eigentuemer = clean(e.eigentuemer);
      title = bezeichnung || inventarnummer;
      subtitle = bezeichnung ? `Inv.-Nr. ${inventarnummer}` : "";
      if (eigentuemer) subtitle = subtitle ? `${subtitle} · Eigentum: ${eigentuemer}` : `Eigentum: ${eigentuemer}`;
      // Optionale Überschreibung des QR-Inhalts (z. B. ein Deep-Link auf das Gerät in doku, siehe
      // "Aus doku übernehmen" in public/app.js) — kein Formularfeld, nur beim programmatischen
      // Befüllen einer Zeile gesetzt. Ohne sie bleibt es beim bisherigen Verhalten: die
      // Inventarnummer selbst im Code.
      qrContent = clean(e.qrContent) || inventarnummer;
    } else if (type === "serial") {
      const seriennummer = clean(e.seriennummer);
      if (!seriennummer) { skipped++; continue; }
      const geraet = clean(e.geraet);
      title = geraet || "Seriennummer";
      subtitle = `S/N: ${seriennummer}`;
      qrContent = clean(e.qrContent) || seriennummer; // siehe Kommentar bei "asset" oben
    } else {
      title = clean(e.title);
      if (!title) { skipped++; continue; }
      subtitle = clean(e.subtitle);
      qrContent = subtitle ? `${title} - ${subtitle}` : title;
    }
    results.push({ title, subtitle, qrContent });
  }
  return withMeta(results, source.length, skipped);
}

// Types that are read directly (Gerätename, Netzwerkdose, Regal-/Lagerplatz) — no QR/Barcode,
// just 1-3 lines of text sized to fill the label. Kept separate from buildEntries() above since
// there's no qrContent to produce and the "line count" shape differs per type.
function buildTextEntries(type, rawEntries) {
  const source = Array.isArray(rawEntries) ? rawEntries : [];
  const entries = source.slice(0, MAX_ENTRIES);
  const results = [];
  let skipped = 0;
  for (const e of entries) {
    let lines;
    if (type === "socket") {
      const doseNr = clean(e.doseNr);
      if (!doseNr) { skipped++; continue; }
      lines = [doseNr];
      const patchport = clean(e.patchport);
      if (patchport) lines.push(`Patchfeld: ${patchport}`);
      const raum = clean(e.raum);
      if (raum) lines.push(`Raum: ${raum}`);
    } else if (type === "shelf") {
      const code = clean(e.code);
      if (!code) { skipped++; continue; }
      lines = [code];
      const beschreibung = clean(e.beschreibung);
      if (beschreibung) lines.push(beschreibung);
    } else {
      const hostname = clean(e.hostname);
      if (!hostname) { skipped++; continue; }
      lines = [hostname];
      const ip = clean(e.ip);
      if (ip) lines.push(ip);
    }
    results.push({ lines });
  }
  return withMeta(results, source.length, skipped);
}

// Kabel-Etikett: "Von" and/or "Nach" (at least one required), plus which physical layout to print
// it as (renderer decides the geometry — see renderCableWrap/renderCableFlag in pdfRender.js).
function buildCableEntries(rawEntries) {
  const source = Array.isArray(rawEntries) ? rawEntries : [];
  const entries = source.slice(0, MAX_ENTRIES);
  const results = [];
  let skipped = 0;
  for (const e of entries) {
    const von = clean(e.von);
    const nach = clean(e.nach);
    if (!von && !nach) { skipped++; continue; }
    const layout = e.layout === "flag" ? "flag" : "wrap";
    // "->" not "→": this text is drawn directly with PDFKit's standard Helvetica (WinAnsi
    // encoding), which has no glyph for U+2192 and renders it as garbage — found live on a
    // generated cable label, not just in theory.
    const label = von && nach ? `${von} -> ${nach}` : von || nach;
    results.push({ label, layout });
  }
  return withMeta(results, source.length, skipped);
}

// Druckprotokoll (lib/printLog.js): ein kurzer Beispielwert für einen aufgelösten Eintrag, egal
// welcher der drei Formen oben er entstammt — anhand der FORM entschieden (lines/label/title),
// nicht anhand des Typnamens, damit diese Funktion nicht zusätzlich TEXT_TYPES/"cable" aus
// server.js kennen muss.
function displayValue(entry) {
  if (!entry) return "";
  if (Array.isArray(entry.lines)) return entry.lines[0] || "";
  if (entry.label) return entry.label;
  return entry.title || "";
}

module.exports = { MAX_ENTRIES, buildEntries, buildTextEntries, buildCableEntries, displayValue };
