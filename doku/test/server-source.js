// Quelltext des Servers für Quelltext-Tests (Vereinfachung Welle 3, M7): server.js ist nur noch der
// Einstieg, die Routen stehen in routes/ und rmm/ und werden von server.js der Reihe nach mit
// `require("./routes/<name>")(app, deps)` eingehängt. Tests, die früher „irgendwo in server.js"
// suchten (Inventare, Verbote wie „decryptIfAllowed nur im Export"), lesen hier den gesamten
// Server-Quelltext — in Registrierreihenfolge, damit Reihenfolge-Prüfungen (indexOf a < indexOf b)
// ihre Bedeutung behalten. Tests für eine bestimmte Route lesen besser gleich deren Datei (read()).
//
// Kein Test (node --test führt die Datei als leere Testdatei aus, wie test-db.js); liegt unter test/
// und damit nicht im Image (.dockerignore).
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

// server.js plus die eingehängten Module, in der Reihenfolge ihrer require-Aufrufe in server.js.
function serverFiles() {
  const main = read("server.js");
  const mods = [...main.matchAll(/require\("\.\/((?:routes|rmm)\/[a-z0-9-]+)"\)\(app, deps\)/g)].map((m) => `${m[1]}.js`);
  return ["server.js", ...mods];
}

// Gesamter Server-Quelltext: jedes Modul steht direkt hinter seinem require-Aufruf in server.js.
function serverSource() {
  return read("server.js").replace(/^.*require\("\.\/((?:routes|rmm)\/[a-z0-9-]+)"\)\(app, deps\);$/gm,
    (line, mod) => `${line}\n${read(`${mod}.js`)}`);
}

module.exports = { read, serverFiles, serverSource };
