// Kunden-Export für das Export-Paket der Kundenakte (Paket P13 on-offboarding): alle Durchläufe
// EINES Kunden mit ihren Schritten als JSON + CSV. Route GET /api/internal/export in server.js,
// Vertrag in lib/customer-export-kit.js. Freitexte und Feldwerte laufen durch scrubDeep().
"use strict";
const KIT = require("@emha/stack-core/customer-export-kit");
const { appName } = require("@emha/stack-core/app-names");

const iso = (ts) => (ts ? new Date(Number(ts)).toISOString() : null);
function parseJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

// Formularwerte eines Schritts: der Schlüssel ist der Slug der Feldbeschriftung (lib/step-fields.js).
// Ein Feld „WLAN-Passwort" (wlan_passwort) trägt den Wert ohne Stichwort davor — scrubText sähe ihn
// nicht. Solche Werte fallen ganz weg (Review Welle C).
const SECRET_KEY_RE = /pass|kennwort|secret|geheim|token|pin|schluessel|schlussel|api_?key|zugang/i;
function stepValues(values, counter) {
  const out = {};
  for (const [k, v] of Object.entries(values && typeof values === "object" && !Array.isArray(values) ? values : {})) {
    if (SECRET_KEY_RE.test(k) && v !== null && v !== "" && typeof v !== "boolean") {
      out[k] = KIT.REDACTED;
      counter.count += 1;
    } else out[k] = v;
  }
  return out;
}

function buildRunbooksExport(db, centralId, envelope) {
  const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId);
  if (!customer) {
    envelope.notFound();
    return;
  }
  const counter = { count: 0 };
  const steps = db.prepare(
    `SELECT position, title, description, role, required, done, done_by, done_at, skipped, skip_reason, note, proof_url, values_json
       FROM run_steps WHERE run_id = ? ORDER BY position, id`
  );
  const files = db.prepare("SELECT step_id, filename, size, uploaded_by, uploaded_at FROM run_files WHERE run_id = ? ORDER BY id");
  const runs = db.prepare(
    `SELECT r.*, t.name AS template_name FROM runs r LEFT JOIN templates t ON t.id = r.template_id
      WHERE r.customer_id = ? ORDER BY r.created_at, r.id`
  ).all(customer.id).map((r) => KIT.scrubDeep({
    nummer: r.id,
    titel: r.title,
    vorlage: r.template_name || null,
    betreff: r.subject || null,
    status: r.status,
    zustaendig: r.assignee || r.assignee_group || null,
    faellig: iso(r.due_at),
    angelegt: iso(r.created_at),
    begonnen: iso(r.started_at),
    abgeschlossen: iso(r.completed_at),
    geraet: r.device_name || null,
    ticket: r.ticket_ref || null,
    notizen: r.notes || "",
    schritte: steps.all(r.id).map((s) => ({
      position: s.position, titel: s.title, beschreibung: s.description || "", rolle: s.role || null, pflicht: !!s.required,
      erledigt: !!s.done, erledigtVon: s.done_by || null, erledigtAm: iso(s.done_at), uebersprungen: !!s.skipped,
      grund: s.skip_reason || null, notiz: s.note || "", nachweis: s.proof_url || null, werte: stepValues(parseJson(s.values_json, {}), counter),
    })),
    dateien: files.all(r.id).map((f) => ({ name: f.filename, bytes: f.size, von: f.uploaded_by || null, am: iso(f.uploaded_at) })),
  }, counter));
  envelope.addJson("laeufe.json", runs);
  envelope.addCsv("laeufe.csv", runs, [
    ["nummer", "Nr."], ["titel", "Titel"], ["vorlage", "Vorlage"], ["status", "Status"], ["zustaendig", "Zuständig"],
    ["faellig", "Fällig"], ["angelegt", "Angelegt"], ["abgeschlossen", "Abgeschlossen"],
    [(r) => `${r.schritte.filter((s) => s.erledigt).length}/${r.schritte.length}`, "Schritte erledigt"],
  ]);
  if (runs.some((r) => r.dateien.length)) envelope.note(`Nachweis-Dateien der Schritte sind nur aufgelistet; die Dateien selbst liegen in ${appName("runbooks")}.`);
  if (counter.count) envelope.note(`${counter.count} Stelle(n) mit Zugangsdaten durch „[entfernt]“ ersetzt.`);
}

module.exports = { buildRunbooksExport };
