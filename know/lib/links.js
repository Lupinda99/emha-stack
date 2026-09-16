// Ein Eintrag darf sich nicht selbst verknüpfen -- sonst keine Einschränkung (jeder darf
// verknüpfen/entfernen, dieselbe "gemeinsames Pflegen erwünscht"-Regel wie Tags/Pin/Verify).
function validateLinkTarget(entryId, linkedEntryId) {
  const a = Number(entryId);
  const b = Number(linkedEntryId);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return { error: "Ungültige Eintrags-ID." };
  if (a === b) return { error: "Ein Eintrag kann nicht mit sich selbst verknüpft werden." };
  return { ok: true };
}

// Hängt bis zu `limit` Zeilen aus extraRows an baseRows an, die dort nicht schon per id vorkommen
// -- geteilt vom Assistenten, der verlinkte Einträge als Zusatzkontext braucht, ohne bereits
// gefundene Kandidaten zu duplizieren oder den Kontext unbegrenzt wachsen zu lassen.
function dedupeAppend(baseRows, extraRows, limit) {
  const seen = new Set(baseRows.map((r) => r.id));
  const appended = [];
  for (const row of extraRows) {
    if (appended.length >= limit) break;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    appended.push(row);
  }
  return baseRows.concat(appended);
}

module.exports = { validateLinkTarget, dedupeAppend };
