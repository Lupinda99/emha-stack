const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Gespeicherte Vorlagen (Typ + Format + Layout + Logo + Kundenname) als eine einzige JSON-Datei
// im Volume — kein Postgres in dieser App, und die erwartete Zahl an Vorlagen (eine Handvoll pro
// Kunde) macht eine echte Datenbank unnötig. Factory statt Modul-Singleton, damit Tests einen
// eigenen, isolierten Dateipfad verwenden können statt den echten /data-Pfad zu berühren.
function createTemplateStore(filePath) {
  function readAll() {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
  }

  // Write-to-temp-then-rename so a crash mid-write can never leave templates.json truncated —
  // rename is atomic on the same filesystem, a direct writeFileSync is not.
  function writeAll(templates) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(templates, null, 2));
    fs.renameSync(tmpPath, filePath);
  }

  // Never ships logo bytes in the list view — that's a per-template detail fetch only.
  function list() {
    return readAll().map(({ logoBase64, ...rest }) => ({ ...rest, hasLogo: !!logoBase64 }));
  }

  function get(id) {
    return readAll().find((t) => t.id === id) || null;
  }

  function save(data) {
    const templates = readAll();
    const record = {
      id: crypto.randomUUID(),
      name: String(data.name || "").trim().slice(0, 120) || "Unbenannte Vorlage",
      type: data.type,
      formatId: data.formatId,
      codeType: data.codeType || "qr",
      blackWhite: !!data.blackWhite,
      logoMime: data.logoMime || null,
      logoBase64: data.logoBase64 || null,
      // Additiv (Variante B, docs/superpowers/specs/2026-09-21-kundenstamm-design.md): Kunde, dem
      // diese Vorlage zugeordnet ist. customerName bleibt Freitext (wie bisher der Vorlagenname
      // selbst oft den Kunden trug), customerCentralId ist nur gesetzt, wenn die Auswahl über die
      // Kundenstamm-Combobox (GET /api/customers) kam. Beides optional — eine Vorlage ohne
      // Kundenbezug funktioniert unverändert.
      customerName: String(data.customerName || "").trim().slice(0, 120) || "",
      customerCentralId: data.customerCentralId ? String(data.customerCentralId).trim() : null,
      createdAt: new Date().toISOString(),
    };
    templates.push(record);
    writeAll(templates);
    return record;
  }

  function remove(id) {
    const templates = readAll();
    const next = templates.filter((t) => t.id !== id);
    if (next.length === templates.length) return false;
    writeAll(next);
    return true;
  }

  function duplicate(id) {
    const original = get(id);
    if (!original) return null;
    return save({ ...original, name: `${original.name} (Kopie)` });
  }

  return { list, get, save, remove, duplicate };
}

module.exports = { createTemplateStore };
