// Zusammenführen zweier Kunden (Dubletten aus der Adoption verschiedener Apps).
//
// Regel: das ZIEL behält id und Kundennummer — sie stehen in den Caches der Apps, auf Rechnungen
// und in Links. Die Quelle bleibt als Tombstone mit `merged_into` stehen; genau daran erkennt die
// Client-Bibliothek beim nächsten Pull, dass sie ihre lokalen Fremdschlüssel auf die Zielzeile
// umbiegen muss. Gelöscht wird nichts.
//
// Was wandert: Ansprechpartner, Tags (vereinigt), Notizen (angehängt), leere Stammdatenfelder des
// Ziels (aus der Quelle gefüllt) und das Änderungsprotokoll. Die Vorschau (mergePreview) nennt
// genau das, bevor jemand den Knopf drückt.
"use strict";
const { nextVersion, logChange } = require("./db");
const { plural } = require("@emha/stack-core/plural");
const { LIMITS } = require("./validate");
const { replaceWord } = require("./changes");

// Stammdatenfelder, die aus der Quelle übernommen werden, WENN das Ziel dort leer ist.
const ADOPTABLE = [
  ["short_name", "Kurzname"],
  ["industry", "Branche"],
  ["website", "Website"],
  ["email", "E-Mail"],
  ["phone", "Telefon"],
  ["street", "Straße"],
  ["zip", "PLZ"],
  ["city", "Ort"],
  ["vat_id", "USt-ID"],
  ["owner", "Zuständig"],
];
// Abrechnungsstamm (Tiefe-Runde 2026-09-26): ebenfalls nur in leere Felder des Ziels. Erst NACH
// dem Umstellen der Quelle auf merged_into geschrieben — die Debitorennummer ist je lebendem
// Kunden eindeutig (lib/db.js), die Quelle muss sie vorher „loslassen".
const BILLING_ADOPTABLE = [
  ["debtor_number", "Debitorennummer"],
  ["billing_name", "Rechnungsempfänger"],
  ["billing_street", "Rechnungsanschrift Straße"],
  ["billing_zip", "Rechnungsanschrift PLZ"],
  ["billing_city", "Rechnungsanschrift Ort"],
  ["billing_country", "Rechnungsanschrift Land"],
  ["billing_email", "Rechnungs-E-Mail"],
  ["payment_terms_days", "Zahlungsziel"],
  ["ext_lexoffice_id", "lexoffice-Kontakt"],
  ["ext_sevdesk_id", "sevDesk-Kontakt"],
  ["ext_datev_account", "DATEV-Debitorenkonto"],
];

function parseTags(json) {
  try {
    const list = JSON.parse(json || "[]");
    return Array.isArray(list) ? list.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function isEmpty(v) {
  return v == null || String(v).trim() === "";
}

// custom_json ist ein flaches Objekt Schlüssel -> Wert (lib/fields.js). Kaputtes JSON (sollte nicht
// vorkommen, custom_json wird nur über validateCustomFieldValues() geschrieben) fällt auf {} zurück,
// statt den Merge scheitern zu lassen.
function parseCustomJson(json) {
  try {
    const obj = JSON.parse(json || "{}");
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}
function isEmptyCustomValue(v) {
  return v == null || v === "";
}
// Bezeichnungen der aktuellen Feld-Definitionen, für die Vorschau. Ein Schlüssel ohne (mehr
// vorhandene) Definition zeigt sich mit seinem rohen Namen — besser als ihn zu verschweigen.
function fieldLabels(db) {
  const map = new Map();
  for (const r of db.prepare("SELECT key, label FROM field_defs").all()) map.set(r.key, r.label);
  return map;
}

function loadPair(db, sourceId, targetId) {
  if (!sourceId || !targetId) return { error: "Quelle und Ziel erforderlich" };
  if (sourceId === targetId) return { error: "Quelle und Ziel sind derselbe Kunde" };
  const source = db.prepare("SELECT * FROM customers WHERE id = ?").get(sourceId);
  const target = db.prepare("SELECT * FROM customers WHERE id = ?").get(targetId);
  if (!source) return { error: "Quelle nicht gefunden" };
  if (!target) return { error: "Ziel nicht gefunden" };
  if (source.merged_into) return { error: "Die Quelle wurde bereits zusammengeführt" };
  if (target.merged_into) return { error: "Das Ziel wurde bereits zusammengeführt" };
  // Endgültig gelöscht ist endgültig: eine Quelle würde sonst nie mehr gepurgt (sie wäre ja
  // "merged_into" und davon nimmt purgeExpired die Finger), ein Ziel bekäme frisch gelöschte
  // Felder zurück, die der Purge extra geleert hat.
  if (source.purged_at) return { error: "Die Quelle wurde bereits endgültig gelöscht" };
  if (target.purged_at) return { error: "Das Ziel wurde bereits endgültig gelöscht" };
  if (target.deleted_at) return { error: "Das Ziel liegt im Papierkorb" };
  return { source, target };
}

// Was der Merge tun würde — dieselbe Berechnung wie mergeCustomers, ohne zu schreiben.
function mergePreview(db, sourceId, targetId) {
  const pair = loadPair(db, sourceId, targetId);
  if (pair.error) return { error: pair.error };
  const { source, target } = pair;

  const sourceTags = parseTags(source.tags_json);
  const targetTags = parseTags(target.tags_json);
  const tagsAdded = sourceTags.filter((t) => !targetTags.some((x) => x.toLowerCase() === t.toLowerCase()));

  const fieldsAdopted = ADOPTABLE.filter(([col]) => isEmpty(target[col]) && !isEmpty(source[col])).map(([col, label]) => ({ field: col, label, value: source[col] }));
  const billingAdopted = BILLING_ADOPTABLE.filter(([col]) => isEmpty(target[col]) && !isEmpty(source[col])).map(([col, label]) => ({ field: col, label, value: source[col] }));
  // Abweichende Nummern für die Buchhaltung sind ein Konflikt, den ein Mensch sehen muss: das Ziel
  // behält seine, Rechnungen der Quelle liefen aber auf die andere (Review 2026-09-26).
  const billingConflicts = BILLING_ADOPTABLE.filter(([col]) => ["debtor_number", "ext_datev_account", "ext_lexoffice_id", "ext_sevdesk_id"].includes(col))
    .filter(([col]) => !isEmpty(target[col]) && !isEmpty(source[col]) && String(target[col]).trim().toLowerCase() !== String(source[col]).trim().toLowerCase())
    .map(([col, label]) => ({ field: col, label, kept: target[col], dropped: source[col] }));

  const sourceCustom = parseCustomJson(source.custom_json);
  const targetCustom = parseCustomJson(target.custom_json);
  const labels = fieldLabels(db);
  const customFieldsAdopted = Object.entries(sourceCustom)
    .filter(([key, value]) => !isEmptyCustomValue(value) && isEmptyCustomValue(targetCustom[key]))
    .map(([key, value]) => ({ key, label: labels.get(key) || key, value }));

  const contacts = db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ? AND deleted_at IS NULL").get(source.id).n;
  // Tiefe-Audit A4 (customers, Befund 5): Kontakte der Quelle mit Portalzugang verlieren ihn beim
  // Zusammenführen -- sonst sähen sie nach einem Fehl-Merge alle Tickets des ZIELS. Die Vorschau
  // nennt sie, damit niemand überrascht wird; neu vergeben geht danach in der Kundenakte.
  const portalContacts = db.prepare("SELECT name FROM contacts WHERE customer_id = ? AND deleted_at IS NULL AND portal_access IN ('own','all') ORDER BY name COLLATE NOCASE").all(source.id).map((r) => r.name);
  const changes = db.prepare("SELECT COUNT(*) AS n FROM changes WHERE customer_id = ?").get(source.id).n;

  return {
    value: {
      source: { id: source.id, name: source.name, number: source.number },
      target: { id: target.id, name: target.name, number: target.number },
      contactsMoved: contacts,
      portalAccessRevoked: portalContacts,
      tagsAdded,
      fieldsAdopted,
      billingAdopted,
      billingConflicts,
      customFieldsAdopted,
      notesAppended: !isEmpty(source.notes),
      changesMoved: changes,
    },
  };
}

function mergeCustomers(db, { sourceId, targetId, actor, app } = {}) {
  const preview = mergePreview(db, sourceId, targetId);
  if (preview.error) return { error: preview.error };
  const pair = loadPair(db, sourceId, targetId);
  const { source, target } = pair;
  const now = Date.now();
  const plan = preview.value;

  const result = db.transaction(() => {
    // 1. Stammdaten: leere Felder des Ziels aus der Quelle füllen.
    for (const f of plan.fieldsAdopted) {
      db.prepare(`UPDATE customers SET ${f.field} = ? WHERE id = ?`).run(f.value, target.id);
    }
    // 2. Tags vereinigen.
    if (plan.tagsAdded.length) {
      const merged = parseTags(db.prepare("SELECT tags_json FROM customers WHERE id = ?").get(target.id).tags_json).concat(plan.tagsAdded);
      db.prepare("UPDATE customers SET tags_json = ? WHERE id = ?").run(JSON.stringify(merged), target.id);
    }
    // 2b. Zusatzfelder: nur die Schlüssel übernehmen, die beim Ziel leer waren (plan.customFieldsAdopted
    // wurde genau danach gefiltert) — ein Feld, das das Ziel selbst schon beantwortet hat, bleibt so.
    if (plan.customFieldsAdopted.length) {
      const currentCustom = parseCustomJson(db.prepare("SELECT custom_json FROM customers WHERE id = ?").get(target.id).custom_json);
      for (const f of plan.customFieldsAdopted) currentCustom[f.key] = f.value;
      db.prepare("UPDATE customers SET custom_json = ? WHERE id = ?").run(JSON.stringify(currentCustom), target.id);
    }
    // 3. Notizen anhängen, mit Herkunftszeile — sonst weiß später niemand, woher der Absatz kommt.
    if (plan.notesAppended) {
      const current = db.prepare("SELECT notes FROM customers WHERE id = ?").get(target.id).notes || "";
      const header = `Aus zusammengeführtem Kunden ${customerLabel(source)}:`;
      const combined = `${current ? current.trimEnd() + "\n\n" : ""}${header}\n${source.notes}`.slice(0, LIMITS.notes);
      db.prepare("UPDATE customers SET notes = ? WHERE id = ?").run(combined, target.id);
    }
    // 4. Ansprechpartner wandern. Einen zweiten Hauptkontakt gibt es nicht — das Ziel behält seinen.
    const targetHasPrimary = !!db.prepare("SELECT 1 FROM contacts WHERE customer_id = ? AND is_primary = 1 AND deleted_at IS NULL").get(target.id);
    const moving = db.prepare("SELECT * FROM contacts WHERE customer_id = ?").all(source.id);
    // portal_access = 'none': siehe portalAccessRevoked in der Vorschau (Befund 5).
    const moveContact = db.prepare("UPDATE contacts SET customer_id = ?, is_primary = ?, portal_access = 'none', main_roles_json = ?, updated_at = ?, version = ? WHERE id = ?");
    // Hauptkontakt je Rolle (lib/contacts.js): wie beim Hauptkontakt behält das Ziel seine.
    const heldRoles = new Set();
    const rolesOf = (json) => { try { const v = JSON.parse(json || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
    for (const r of db.prepare("SELECT main_roles_json FROM contacts WHERE customer_id = ? AND deleted_at IS NULL").all(target.id)) rolesOf(r.main_roles_json).forEach((x) => heldRoles.add(x));
    let primarySeen = targetHasPrimary;
    for (const c of moving) {
      let isPrimary = c.is_primary;
      if (isPrimary && primarySeen) isPrimary = 0;
      else if (isPrimary) primarySeen = true;
      const mainRoles = rolesOf(c.main_roles_json).filter((x) => !heldRoles.has(x));
      mainRoles.forEach((x) => heldRoles.add(x));
      moveContact.run(target.id, isPrimary, JSON.stringify(mainRoles), now, nextVersion(db), c.id);
    }
    // 5. Änderungsprotokoll der Quelle gehört jetzt zur Akte des Ziels.
    // Jeder Eintrag merkt sich, in wessen Akte er entstand (bei einer Kette die erste): daran erkennt
    // hideForeignSources() die Vorgeschichte einer Quelle außerhalb des Kundenkreises.
    db.prepare("UPDATE changes SET origin_customer_id = COALESCE(origin_customer_id, customer_id), customer_id = ? WHERE customer_id = ?").run(target.id, source.id);
    // 6. Quelle wird Tombstone: merged_into + deleted_at, damit sie aus jeder Liste verschwindet.
    db.prepare("UPDATE customers SET merged_into = ?, deleted_at = ?, status = 'inaktiv', updated_at = ?, version = ? WHERE id = ?")
      .run(target.id, now, now, nextVersion(db), source.id);
    // 6b. Abrechnungsstamm in leere Felder des Ziels (siehe BILLING_ADOPTABLE).
    for (const f of plan.billingAdopted) {
      db.prepare(`UPDATE customers SET ${f.field} = ? WHERE id = ?`).run(f.value, target.id);
    }
    // 6c. Kundengruppen: Vereinigung am Ziel (P4); die neue Version des Ziels folgt gleich.
    require("./groups").mergeInto(db, source.id, target.id);
    // 7. Ziel bekommt eine neue Version, sonst holen die Apps die übernommenen Felder nie ab.
    db.prepare("UPDATE customers SET updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), target.id);

    logChange(db, target.id, { actor, app, ts: now, summary: `Kunde ${customerLabel(source)} hierher zusammengeführt: ${plan.contactsMoved} Ansprechpartner, ${plural(plan.tagsAdded.length, "Tag", "Tags")}, ${plural(plan.customFieldsAdopted.length, "Zusatzfeld", "Zusatzfelder")}${plan.portalAccessRevoked.length ? `; Portalzugang entzogen: ${plan.portalAccessRevoked.join(", ")}` : ""}${plan.billingConflicts.length ? `; abweichend, Ziel behält: ${plan.billingConflicts.map((c) => `${c.label} ${c.kept} (Quelle ${c.dropped})`).join(", ")}` : ""}` });
    return db.prepare("SELECT * FROM customers WHERE id = ?").get(target.id);
  })();

  return { value: { target: result, plan } };
}


// „„Name“ (Nummer)“ — so steht die Quelle einer Zusammenführung im Protokoll des Ziels und im Kopf der
// angehängten Notizen. Genau diese Form sucht hideForeignSources() wieder heraus.
function customerLabel(c) {
  return `„${c.name}“${c.number ? ` (${c.number})` : ""}`;
}

// Review rest L4: Name und Nummer eines zusammengeführten Kunden außerhalb des Kreises stehen sonst im
// Protokoll („Kunde … hierher zusammengeführt“) und im Notizkopf des Ziels — auch wenn mergedFrom
// gefiltert ist. Für Konten mit Kundenkreis werden beide Stellen neutral: der Eintrag nennt „Ein anderer
// Kunde“, und die Abweichungen der Abrechnung der Quelle („Quelle …“) entfallen. Unbeschränkte und der
// Probebetrieb (scope.has = wahr) bekommen alles wie bisher. Bearbeitet nur die Antwort, nie die Daten.
//
// Durchklick 2026-12-08, F1: das Ersetzen trifft nur den LETZTEN Namen der Quelle; frühere Namen standen weiter in
// ihrer mitgewanderten Vorgeschichte. Einträge, die in der Akte einer Quelle außerhalb des Kreises entstanden sind
// (originCustomerId, Migration 202612081500_changes_origin), entfallen deshalb ganz. Quellen zählen über die ganze
// Kette (H → I → Ziel): der Eintrag „H hierher zusammengeführt“ aus der Akte von I nennt H ebenfalls.
const SOURCES_SQL = `WITH RECURSIVE src(id, name, number) AS (
    SELECT id, name, number FROM customers WHERE merged_into = ?
    UNION
    SELECT c.id, c.name, c.number FROM customers c JOIN src s ON c.merged_into = s.id)
  SELECT id, name, number FROM src`;
function hideForeignSources(db, scope, customerId, { changes: all = null, notes = null, q = null } = {}) {
  const changes = Array.isArray(all) ? all.filter((c) => !c.originCustomerId || scope.has(c.originCustomerId)) : all;
  const foreign = db.prepare(SOURCES_SQL).all(customerId).filter((c) => !scope.has(c.id));
  if (!foreign.length) return { changes, notes };
  const NEUTRAL = "ein anderer Kunde";
  // Name und Nummer der Quelle überall im Text ersetzen (ganze Wörter): im Zusammenführungs-Eintrag, aber auch
  // in der Vorgeschichte der Quelle, die bei der Zusammenführung ins Protokoll des Ziels wandert
  // („Kunde angelegt: …“, Umbenennungen).
  const scrub = (text) => {
    if (typeof text !== "string") return text;
    let out = text;
    for (const f of foreign) {
      out = out.split(customerLabel(f)).join(`„${NEUTRAL}“`);
      if (f.name) out = replaceWord(out, f.name, NEUTRAL);
      if (f.number) out = replaceWord(out, f.number, "Nr. entfernt");
    }
    return out;
  };
  const outChanges = Array.isArray(changes) ? changes.map((c) => {
    let summary = c.summary;
    for (const f of foreign) {
      const head = `Kunde ${customerLabel(f)} hierher zusammengeführt`;
      if (typeof summary !== "string" || !summary.startsWith(head)) continue;
      const rest = summary.slice(head.length);
      const cut = rest.indexOf("; abweichend, Ziel behält:");
      summary = `Ein anderer Kunde hierher zusammengeführt${cut >= 0 ? rest.slice(0, cut) : rest}`;
      break;
    }
    summary = scrub(summary);
    const diff = Array.isArray(c.diff) ? c.diff.map((d) => (d && (typeof d.from === "string" || typeof d.to === "string") ? Object.assign({}, d, { from: scrub(d.from), to: scrub(d.to) }) : d)) : c.diff;
    const same = summary === c.summary && JSON.stringify(diff) === JSON.stringify(c.diff);
    return same ? c : Object.assign({}, c, { summary, diff });
  }).filter((c, i) => {
    // Die Suche (listChanges q) lief auf dem Originaltext: ein Treffer allein im verborgenen Namen darf den
    // Eintrag nicht in die Liste holen — das wäre die Namensprobe durch die Hintertür.
    if (!q || c === changes[i]) return true;
    return `${c.summary} ${c.actor || ""} ${JSON.stringify(c.diff || [])}`.toLowerCase().includes(String(q).slice(0, 100).toLowerCase());
  }) : changes;
  let outNotes = notes;
  if (typeof notes === "string") for (const f of foreign) outNotes = outNotes.split(`Aus zusammengeführtem Kunden ${customerLabel(f)}:`).join("Aus einem zusammengeführten Kunden:");
  return { changes: outChanges, notes: outNotes };
}

module.exports = { mergeCustomers, mergePreview, hideForeignSources, ADOPTABLE, BILLING_ADOPTABLE, parseTags, parseCustomJson };
