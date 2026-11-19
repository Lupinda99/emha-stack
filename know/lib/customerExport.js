// Export-Paket der Kundenakte (Paket P13 on-offboarding): die Wissenseinträge EINES Kunden als
// Markdown (je Eintrag eine Datei) + eintraege.json, dazu ihre Anhänge. Route GET
// /api/internal/export in server.js, Vertrag in lib/customer-export-kit.js.
//
// `scopeIds` sind die central_ids des Kunden einschließlich zusammengeführter Quellkunden
// (customerScopeFor in server.js) — als Parameter, nie im SQL-Text. Freitexte (Kontext, Schritte,
// Titel) laufen durch scrubDeep(): Zugangsdaten-Klartexte werden zu „[entfernt]".
"use strict";
const fs = require("fs");
const path = require("path");
const KIT = require("@emha/stack-core/customer-export-kit");
const { getTemplate } = require("./templates");

const VISIBILITY_WORDS = { intern: "intern", kunde: "Kunde", alle: "alle" };
const iso = (v) => (v ? new Date(v).toISOString() : null);
const day = (v) => (v ? new Date(v).toISOString().slice(0, 10) : "—");

function stripHint(label) {
  return String(label || "").replace(/\s*\(.*\)\s*$/, "");
}

function entryMarkdown(e, attachmentPaths) {
  const tpl = getTemplate(e.template) || {};
  const lines = [`# ${e.title}`, ""];
  lines.push(`- Kategorie: ${e.category || "—"}`);
  if ((e.tags || []).length) lines.push(`- Tags: ${e.tags.join(", ")}`);
  lines.push(`- Vorlage: ${tpl.label || e.template || "—"}`);
  lines.push(`- Sichtbarkeit: ${VISIBILITY_WORDS[e.visibility] || e.visibility || "intern"}`);
  lines.push(`- Angelegt: ${day(e.created_at)}${e.created_by ? ` von ${e.created_by}` : ""}`);
  lines.push(`- Geändert: ${day(e.updated_at)}`);
  if (e.last_verified_at) lines.push(`- Zuletzt geprüft: ${day(e.last_verified_at)}${e.last_verified_by ? ` von ${e.last_verified_by}` : ""}`);
  if (e.ticket_number) lines.push(`- Ticket: ${e.ticket_number}`);
  lines.push("");
  if (e.context) lines.push(`## ${stripHint(tpl.contextLabel) || "Beschreibung"}`, "", e.context, "");
  const steps = Array.isArray(e.solution_steps) ? e.solution_steps : [];
  if (steps.length) {
    lines.push(`## ${stripHint(tpl.stepsLabel) || "Schritte"}`, "");
    steps.forEach((s, i) => lines.push(`${i + 1}. ${typeof s === "string" ? s : JSON.stringify(s)}`));
    lines.push("");
  }
  if (attachmentPaths.length) {
    lines.push("## Anhänge", "");
    for (const p of attachmentPaths) lines.push(`- [${path.posix.basename(p)}](${encodeURI(p)})`);
    lines.push("");
  }
  return lines.join("\n");
}

async function buildKnowExport({ pool, scopeIds, uploadDir, readFile = (p) => fs.promises.readFile(p) }, envelope) {
  const ids = [...new Set((scopeIds || []).filter(Boolean))];
  const { rows: entries } = await pool.query(
    `SELECT id, title, category, tags, context, solution_steps, template, visibility, customer_central_id, created_by,
            created_at, updated_at, last_verified_at, last_verified_by, ticket_number
       FROM entries WHERE customer_central_id = ANY($1::text[]) ORDER BY created_at, id`,
    [ids]
  );
  if (!entries.length) {
    envelope.notFound();
    return;
  }
  const { rows: attachments } = await pool.query(
    `SELECT id, entry_id, filename, original_name, mime_type, size_bytes FROM attachments WHERE entry_id = ANY($1::int[]) ORDER BY id`,
    [entries.map((e) => e.id)]
  );
  const counter = { count: 0 };
  const index = [];
  for (const raw of entries) {
    const e = { ...raw, ...KIT.scrubDeep({ title: raw.title, context: raw.context, solution_steps: raw.solution_steps }, counter) };
    const folder = `eintraege/${e.id} ${KIT.safeSegment(e.title).slice(0, 60)}`;
    const attPaths = [];
    for (const a of attachments.filter((x) => x.entry_id === e.id)) {
      const name = `${folder}/anhaenge/${a.id} ${KIT.safeSegment(a.original_name || a.filename)}`;
      // Nur der Dateiname aus der Datenbank, nie ein Pfad: basename gegen „../" in Altdaten.
      const file = path.join(uploadDir, path.basename(String(a.filename || "")));
      try {
        const buf = await readFile(file);
        if (envelope.addBinary(name, buf, a.mime_type || "application/octet-stream")) attPaths.push(name.slice(folder.length + 1));
      } catch {
        envelope.skip(name, "Datei nicht lesbar");
      }
    }
    envelope.addText(`${folder}/${KIT.safeSegment(e.title).slice(0, 60)}.md`, entryMarkdown(e, attPaths), "text/markdown; charset=utf-8");
    index.push({
      id: e.id, titel: e.title, kategorie: e.category, tags: e.tags || [], vorlage: e.template, sichtbarkeit: e.visibility,
      angelegt: iso(e.created_at), geaendert: iso(e.updated_at), zuletztGeprueft: iso(e.last_verified_at), ticket: e.ticket_number || null,
      kontext: e.context || "", schritte: e.solution_steps || [], ordner: folder, anhaenge: attPaths,
    });
  }
  envelope.addJson("eintraege.json", index);
  envelope.note("Alle dem Kunden zugeordneten Einträge, auch interne; Sichtbarkeit steht je Eintrag dabei.");
  if (counter.count) envelope.note(`${counter.count} Stelle(n) mit Zugangsdaten durch „[entfernt]“ ersetzt.`);
}

module.exports = { buildKnowExport, entryMarkdown };
