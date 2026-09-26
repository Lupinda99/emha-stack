const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Druckprotokoll (Tiefe-Audit A7/S4 "Nummernkreise und Druckprotokoll je Kunde" — hier nur der
// Protokoll-Teil, Nummernkreise bleiben offen, siehe Bericht): eine JSON-Datei im selben Volume
// wie templates.json (kein Postgres in dieser App), Schreibmuster wie dort (write-temp-then-
// rename, atomar). Anders als der Rest von labels ("nichts... wird ueber die Antwort hinaus
// aufbewahrt", server.js oben) merkt sich GENAU DIESES eine Protokoll bewusst WER WANN WAS
// (Typ + Anzahl + ein kurzer Beispielwert) gedruckt hat, damit sich hinterher nachvollziehen
// laesst, was an einen Kunden schon rausgegangen ist — nie den vollen Etiketteninhalt (kein
// WLAN-Passwort, kein vollstaendiger vCard-Inhalt), nur eine kurze, gekappte Kennung je Ende.
const MAX_ENTRIES = 1000;

function createPrintLog(filePath) {
  function readAll() {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
  }

  function writeAll(entries) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(entries, null, 2));
    fs.renameSync(tmpPath, filePath);
  }

  // user/type/count sind Pflicht (kein Eintrag ohne sie); alles andere optional. Ein Ringpuffer
  // (aelteste Eintraege fliegen zuerst raus) statt einer endlos wachsenden Datei — 1000 Eintraege
  // reichen fuer Monate im Technikeralltag dieser App.
  function record({ user, type, count, customerName, customerCentralId, firstValue, lastValue }) {
    if (!user || !type || !Number.isInteger(count) || count < 1) {
      throw new Error("printLog.record: user/type/count erforderlich");
    }
    const entries = readAll();
    entries.push({
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      user: String(user).slice(0, 150),
      type: String(type).slice(0, 40),
      count,
      customerName: customerName ? String(customerName).trim().slice(0, 120) : "",
      customerCentralId: customerCentralId ? String(customerCentralId).trim() : null,
      firstValue: firstValue ? String(firstValue).trim().slice(0, 80) : "",
      lastValue: lastValue ? String(lastValue).trim().slice(0, 80) : "",
    });
    writeAll(entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries);
  }

  // Neueste zuerst; optional auf einen Kunden gefiltert (Kundenakte-Kachel o. Ae.).
  function list({ limit = 200, customerCentralId } = {}) {
    let entries = readAll();
    if (customerCentralId) entries = entries.filter((e) => e.customerCentralId === String(customerCentralId));
    const capped = Math.max(1, Math.min(1000, Number(limit) || 200));
    return entries.slice(-capped).reverse();
  }

  return { record, list };
}

module.exports = { createPrintLog, MAX_ENTRIES };
