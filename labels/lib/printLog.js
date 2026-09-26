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
// Review-Nachbesserung: customerCentralId kommt normalerweise aus der Kundenstamm-Liste (kurze,
// URL-taugliche ID) -- das Muster spiegelt das, statt irgendeinen Text zuzulassen.
const CUSTOMER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
// customerName und firstValue/lastValue: Anzeige-/Beispieltext, keine ID -- großzügiger, aber
// trotzdem eine feste Obergrenze weit unter dem, was in einer einzigen Anfrage (express.json,
// 1 MB Limit in server.js) überhaupt ankommen könnte.
const MAX_TEXT_LEN = 200;

function createPrintLog(filePath) {
  function readAll() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("kein Array");
      return parsed;
    } catch (err) {
      // Review-Nachbesserung: eine kaputte Datei (abgebrochener Prozess trotz write-temp-then-
      // rename, von Hand editiert, ein anderer Fehlerfall) darf das Druckprotokoll nicht auf
      // Dauer lahmlegen -- ohne das hier würfe JEDER weitere Aufruf für immer dieselbe Ausnahme.
      // Die kaputte Datei wird beiseitegelegt (Zeitstempel im Namen, nichts wird überschrieben,
      // fürs Nachschauen im Ernstfall) und das Protokoll beginnt neu, leer.
      try {
        fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
      } catch {
        // Umbenennen fehlgeschlagen (z. B. Datei inzwischen weg) -- nicht weiter schlimm.
      }
      return [];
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
  //
  // Review-Nachbesserung (Bauregel 16, ablehnender Validierungsschritt statt stillem Kürzen):
  // ungeprüft könnte hier über viele Aufrufe hinweg beliebig viel Text landen -- bei 1000
  // Einträgen (Ringpuffer) wären das im schlimmsten Fall bis zu ~1 GB (eine Anfrage darf laut
  // express.json-Limit in server.js bis zu 1 MB groß sein). Ein ungültiger Wert wird abgelehnt
  // (die ganze Zeile fällt weg -- logPrint() in server.js fängt das als Best-Effort-Aufruf ab,
  // der eigentliche Druckauftrag ist davon nie betroffen), statt lautlos etwas Überlanges oder
  // Falschgeformtes zu speichern.
  function record({ user, type, count, customerName, customerCentralId, firstValue, lastValue }) {
    if (!user || !type || !Number.isInteger(count) || count < 1) {
      throw new Error("printLog.record: user/type/count erforderlich");
    }
    if (customerCentralId != null && customerCentralId !== "" && !CUSTOMER_ID_RE.test(String(customerCentralId).trim())) {
      throw new Error("printLog.record: customerCentralId hat ein ungültiges Format (nur Buchstaben/Ziffern/._-, max. 64 Zeichen)");
    }
    for (const [key, value] of [["customerName", customerName], ["firstValue", firstValue], ["lastValue", lastValue]]) {
      if (value != null && String(value).length > MAX_TEXT_LEN) {
        throw new Error(`printLog.record: ${key} darf höchstens ${MAX_TEXT_LEN} Zeichen haben`);
      }
    }
    const entries = readAll();
    entries.push({
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      user: String(user).slice(0, 150),
      type: String(type).slice(0, 40),
      count,
      customerName: customerName ? String(customerName).trim() : "",
      customerCentralId: customerCentralId ? String(customerCentralId).trim() : null,
      firstValue: firstValue ? String(firstValue).trim() : "",
      lastValue: lastValue ? String(lastValue).trim() : "",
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
