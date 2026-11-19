// Quelltext der Oberfläche für Quelltext-Tests (Vereinfachung Welle 3, M7): die frühere
// public/app.js ist in zehn klassische Skripte zerlegt (app.js, app-*.js, rmm.js), die index.html
// direkt hintereinander lädt und die sich den globalen Gültigkeitsbereich teilen. appSource() setzt
// sie in Ladereihenfolge wieder zusammen — Tests, die früher app.js als Ganzes lasen (auch
// Verbote wie „nirgends confirm()"), prüfen damit genau denselben Code. Tests für eine bestimmte
// Ansicht lesen besser gleich deren Datei (read("public/app-records.js")).
//
// Kein Test (node --test führt die Datei als leere Testdatei aus); liegt unter test/ und damit nicht
// im Image (.dockerignore).
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

// Der zusammenhängende Block von /app.js bis /rmm.js in index.html, in Ladereihenfolge.
function appFiles() {
  const html = read("public/index.html");
  const srcs = [...html.matchAll(/<script src="\/([a-z0-9-]+\.js)\?v=__BUILD__"><\/script>/g)].map((m) => m[1]);
  const from = srcs.indexOf("app.js");
  const to = srcs.indexOf("rmm.js");
  if (from < 0 || to < from) throw new Error("index.html: Block app.js … rmm.js nicht gefunden");
  return srcs.slice(from, to + 1).map((f) => `public/${f}`);
}

function appSource() {
  return appFiles().map(read).join("\n");
}

module.exports = { read, appFiles, appSource };
