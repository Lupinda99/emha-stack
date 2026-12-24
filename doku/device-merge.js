// Gerätezusammenführung (Tiefen-Audit A1, Befund 6 / Paket „Gerätezusammenführung sicher machen").
//
// Zwei Zeilen, die dasselbe physische Gerät beschreiben, sind der Normalzustand nach Jahren der
// Dokumentation aus verschiedenen Quellen. Die Zusammenführung behält eine Zeile („Behalter") und
// hängt alles, was an den anderen hängt, auf sie um. Bis zu diesem Stand (server.js
// mergeDeviceRows) lief das ohne Transaktion und unvollständig:
//   - relations, document_links und Anhänge blieben an der alten id hängen und verwaisten;
//   - die alten Zeilen wurden hart gelöscht;
//   - rmm_agents.general_device_id wurde per SET NULL geleert (der Agent verlor sein Gerät),
//     rmm_policies und rmm_snmp_targets verschwanden per CASCADE;
//   - Rückverweise `g<id>` aus tickets, runbooks und emergency liefen ins Leere.
//
// Jetzt: EINE Transaktion (der Aufrufer öffnet sie, siehe mergeDevicesTx), alles wird umgehängt,
// die alten Zeilen gehen in den Papierkorb (trash.moveToTrash, 30 Tage wiederherstellbar) und
// device_key_aliases (Migration 034) leitet g<alt> auf g<neu> weiter. Was sich nicht sauber
// zusammenführen lässt (zwei Geräte mit je eigenem RMM-Agenten, eigener Geräte-Richtlinie,
// eigenem SNMP-Ziel oder je einem offenen Vorfall), ist ein 409 VOR dem ersten Schreibschritt —
// kein stilles Wegwerfen. Seit Re-Audit R1 (N4) wandern auch Vorfälle, Wartungsfenster,
// Check-Ausnahmen und Feature Flags je Gerät (Notaus) mit. Fernsteuerungs-Rechte
// (rmm_remote_grants) hängen am Agenten und wandern mit ihm.
"use strict";

const deviceMatch = require("./device-match");
const trash = require("./trash");
const alertTickets = require("./lib/alert-tickets");

class MergeConflictError extends Error {}

// Tabellen mit general_device_id, deren Zeilen auf den Behalter wandern. `unique` beschreibt die
// Eindeutigkeit, die ein blindes UPDATE verletzen könnte (dann bleibt die Zeile des entfernten
// Geräts zurück und verschwindet mit ihm): eine Spaltenliste, die zusammen mit general_device_id
// eindeutig ist, optional nur unter einer Bedingung (partieller Index).
const MOVABLE = [
  { table: "rmm_alerts", unique: ["check_id"], where: "status IN ('open', 'acknowledged', 'suppressed')" },
  { table: "rmm_check_state", unique: ["check_id"] },
  { table: "rmm_device_metrics", unique: null },
  { table: "rmm_device_metrics_hourly", unique: ["hour"] },
  { table: "rmm_device_metrics_daily", unique: ["day"] },
  { table: "rmm_sync_suggestions", unique: ["field_name"], where: "status = 'pending'" },
  { table: "rmm_sync_field_rules", unique: ["customer_id", "field_name"] },
  // Re-Audit R1 (N4): Wartungsfenster, Check-Ausnahmen und Vorfälle verschwanden vorher mit dem
  // entfernten Gerät (CASCADE beim Löschen aus dem Papierkorb bzw. general_device_id → NULL beim
  // Vorfall): ein offener Vorfall ließ sich danach nicht mehr aufheben, die Automatikpause fiel weg.
  // Ausnahme je Check: hat der Behalter schon eine, gewinnt seine. Vorfälle: zwei OFFENE sind ein
  // Konflikt (EXCLUSIVE), abgeschlossene wandern alle mit.
  { table: "rmm_maintenance", unique: null },
  { table: "rmm_check_overrides", unique: ["check_id"] },
  { table: "rmm_incidents", unique: null },
];

// Genau-eins-Tabellen: zwei beteiligte Geräte mit je einem Eintrag lassen sich nicht zusammenführen,
// ohne einen davon wegzuwerfen.
// Ein widerrufener Agent zählt nicht (er wandert trotzdem mit, als Verlauf).
const EXCLUSIVE = [
  { key: "agents", label: "einen verbundenen RMM-Agenten" },
  { key: "policies", label: "eine eigene Geräte-Richtlinie" },
  { key: "snmpTargets", label: "ein eigenes SNMP-Ziel" },
  { key: "openIncidents", label: "einen offenen Vorfall" },
];

// Feature Flags je Gerät (Notaus, Freischaltungen; rmm_feature_flags scope 'device', ohne
// Fremdschlüssel — sie verwaisten vorher still). Hat nur das entfernte Gerät eine Zeile, wandert
// sie; haben beide eine, gilt die strengere (AUS gewinnt): ein Notaus auf einem der beiden Geräte
// darf durch das Zusammenführen nie verschwinden.
async function moveDeviceFlags(client, keepId, loserIds) {
  for (const loserId of loserIds) {
    await client.query(
      `UPDATE rmm_feature_flags l SET scope_id = $1
        WHERE l.scope = 'device' AND l.scope_id = $2
          AND NOT EXISTS (SELECT 1 FROM rmm_feature_flags k WHERE k.scope = 'device' AND k.scope_id = $1 AND k.flag = l.flag)`,
      [keepId, loserId]);
  }
  // Was noch an den entfernten Geräten hängt, hat ein Gegenstück am Behalter: AUS gewinnt.
  await client.query(
    `UPDATE rmm_feature_flags k SET enabled = false, updated_at = now()
      WHERE k.scope = 'device' AND k.scope_id = $1 AND k.enabled
        AND EXISTS (SELECT 1 FROM rmm_feature_flags l WHERE l.scope = 'device' AND l.scope_id = ANY($2::int[]) AND l.flag = k.flag AND NOT l.enabled)`,
    [keepId, loserIds]);
  await client.query(`DELETE FROM rmm_feature_flags WHERE scope = 'device' AND scope_id = ANY($1::int[])`, [loserIds]);
}

// Je beteiligtem Gerät: was hängt daran? Für die Vorschau (Oberfläche) und für die Konfliktprüfung.
async function attachedCounts(db, ids) {
  const intIds = ids.map(Number);
  const q = async (sql) => {
    const { rows } = await db.query(sql, [intIds]);
    return new Map(rows.map((r) => [Number(r.id), Number(r.n)]));
  };
  const [relations, documentLinks, attachments, tags, deviceRelations, users, agents, policies, snmp, incidents, openIncidents, maintenance, overrides] = await Promise.all([
    q(`SELECT x.id, count(*) AS n FROM unnest($1::int[]) AS x(id) JOIN relations r
          ON (r.a_type = 'general_device' AND r.a_id = x.id) OR (r.b_type = 'general_device' AND r.b_id = x.id) GROUP BY x.id`),
    q(`SELECT entity_id AS id, count(*) AS n FROM document_links WHERE entity_type = 'general_device' AND entity_id = ANY($1::int[]) GROUP BY entity_id`),
    q(`SELECT entity_id AS id, count(*) AS n FROM attachments WHERE entity_type = 'general_device' AND entity_id = ANY($1::int[]) GROUP BY entity_id`),
    q(`SELECT entity_id AS id, count(*) AS n FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = ANY($1::int[]) GROUP BY entity_id`),
    q(`SELECT x.id, count(*) AS n FROM unnest($1::int[]) AS x(id) JOIN device_relations d
          ON d.general_device_id = x.id OR d.related_device_id = x.id GROUP BY x.id`),
    q(`SELECT x.id, count(*) AS n FROM unnest($1::int[]) AS x(id) JOIN it_users u ON u.linked_general_device_id = x.id::text GROUP BY x.id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_agents WHERE general_device_id = ANY($1::int[]) AND revoked_at IS NULL GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_policies WHERE scope = 'device' AND general_device_id = ANY($1::int[]) GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_snmp_targets WHERE general_device_id = ANY($1::int[]) GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_incidents WHERE general_device_id = ANY($1::int[]) GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_incidents WHERE general_device_id = ANY($1::int[]) AND status = 'open' GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_maintenance WHERE general_device_id = ANY($1::int[]) GROUP BY general_device_id`),
    q(`SELECT general_device_id AS id, count(*) AS n FROM rmm_check_overrides WHERE general_device_id = ANY($1::int[]) GROUP BY general_device_id`),
  ]);
  const out = new Map();
  for (const id of intIds) {
    out.set(id, {
      relations: relations.get(id) || 0,
      documentLinks: documentLinks.get(id) || 0,
      attachments: attachments.get(id) || 0,
      tags: tags.get(id) || 0,
      deviceRelations: deviceRelations.get(id) || 0,
      linkedUsers: users.get(id) || 0,
      agents: agents.get(id) || 0,
      policies: policies.get(id) || 0,
      snmpTargets: snmp.get(id) || 0,
      incidents: incidents.get(id) || 0,
      openIncidents: openIncidents.get(id) || 0,
      maintenance: maintenance.get(id) || 0,
      checkOverrides: overrides.get(id) || 0,
    });
  }
  return out;
}

// Konflikte VOR dem ersten Schreibschritt: höchstens ein beteiligtes Gerät darf einen Agenten,
// eine Geräte-Richtlinie oder ein SNMP-Ziel haben.
function conflictsOf(counts) {
  const problems = [];
  for (const ex of EXCLUSIVE) {
    const holders = [...counts.values()].filter((c) => c[ex.key] > 0).length;
    if (holders > 1) problems.push(`Mehr als ein Gerät hat ${ex.label}`);
  }
  return problems;
}

// Die eigentliche Zusammenführung, im Transaktions-Client `client`. Gibt null zurück, wenn Behalter
// oder zu entfernende Zeilen nicht (mehr) zu diesem Kunden gehören.
async function mergeDevices(client, { customerId, keepId, dropIds, actor }) {
  const ids = [keepId, ...dropIds];
  const { rows } = await client.query(
    `SELECT * FROM general_devices WHERE customer_id = $1 AND id = ANY($2::int[]) ORDER BY id FOR UPDATE`,
    [customerId, ids]
  );
  const keeper = rows.find((r) => r.id === keepId);
  const losers = rows.filter((r) => dropIds.includes(r.id));
  if (!keeper || losers.length === 0) return null;
  const loserIds = losers.map((r) => r.id);

  const counts = await attachedCounts(client, [keepId, ...loserIds]);
  const problems = conflictsOf(counts);
  if (problems.length > 0) {
    throw new MergeConflictError(`${problems.join(", ")}. Bitte zuerst trennen, dann zusammenführen.`);
  }

  // 1. Lücken am Behalter aus den entfernten Zeilen füllen — auch Passwort (Chiffrat, gleiche AAD:
  //    gleiche Tabelle, gleiches Feld, gleicher Kunde) und Standort.
  const fills = deviceMatch.fillsFromDuplicates(keeper, losers, deviceMatch.MERGE_FIELDS);
  const fillNames = Object.keys(fills);
  if (fillNames.length > 0) {
    await client.query(
      `UPDATE general_devices SET ${fillNames.map((f, i) => `${f} = $${i + 1}`).join(", ")} WHERE id = $${fillNames.length + 1}`,
      [...fillNames.map((f) => fills[f]), keepId]
    );
  }

  // 2. Verknüpfte Benutzer (it_users.linked_general_device_id ist TEXT, kein Fremdschlüssel).
  await client.query(
    `UPDATE it_users SET linked_general_device_id = $1 WHERE customer_id = $2 AND linked_general_device_id = ANY($3::text[])`,
    [String(keepId), customerId, loserIds.map(String)]
  );

  // 3. Geräte-Beziehungen: neu einfügen statt UPDATE — das Umhängen kann mit dem UNIQUE
  //    (general_device_id, related_device_id, label) kollidieren oder eine Selbstbeziehung ergeben.
  const dr = await client.query(
    `SELECT general_device_id, related_device_id, label, created_by FROM device_relations
      WHERE general_device_id = ANY($1::int[]) OR related_device_id = ANY($1::int[])`,
    [loserIds]
  );
  for (const rel of dr.rows) {
    const from = loserIds.includes(rel.general_device_id) ? keepId : rel.general_device_id;
    const to = loserIds.includes(rel.related_device_id) ? keepId : rel.related_device_id;
    if (from === to) continue;
    await client.query(
      `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING`,
      [from, to, rel.label, rel.created_by]
    );
  }
  await client.query(`DELETE FROM device_relations WHERE general_device_id = ANY($1::int[]) OR related_device_id = ANY($1::int[])`, [loserIds]);

  // 4. Tags.
  await client.query(
    `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by)
     SELECT tag_id, 'general_device', $1, created_by FROM tag_assignments
      WHERE entity_type = 'general_device' AND entity_id = ANY($2::int[])
     ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
    [keepId, loserIds]
  );
  await client.query(`DELETE FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = ANY($1::int[])`, [loserIds]);

  // 5. Verknüpfungen (relations): jede Kante auf den Behalter umbiegen; eine Selbstkante (Behalter ↔
  //    entferntes Gerät) fällt weg, eine schon vorhandene Kante bleibt einfach.
  const rel = await client.query(
    `SELECT id, a_type, a_id, b_type, b_id, label, created_by, created_at FROM relations
      WHERE (a_type = 'general_device' AND a_id = ANY($1::int[])) OR (b_type = 'general_device' AND b_id = ANY($1::int[]))`,
    [loserIds]
  );
  for (const r of rel.rows) {
    const aId = r.a_type === "general_device" && loserIds.includes(r.a_id) ? keepId : r.a_id;
    const bId = r.b_type === "general_device" && loserIds.includes(r.b_id) ? keepId : r.b_id;
    await client.query(`DELETE FROM relations WHERE id = $1`, [r.id]);
    if (r.a_type === r.b_type && aId === bId) continue;
    await client.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (a_type, a_id, b_type, b_id) DO NOTHING`,
      [customerId, r.a_type, aId, r.b_type, bId, r.label, r.created_by, r.created_at]
    );
  }

  // 6. Dokument-Links.
  await client.query(
    `INSERT INTO document_links (document_id, entity_type, entity_id, created_at)
     SELECT document_id, 'general_device', $1, created_at FROM document_links
      WHERE entity_type = 'general_device' AND entity_id = ANY($2::int[])
     ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING`,
    [keepId, loserIds]
  );
  await client.query(`DELETE FROM document_links WHERE entity_type = 'general_device' AND entity_id = ANY($1::int[])`, [loserIds]);

  // 7. Anhänge (kein UNIQUE, die Datei bleibt dieselbe).
  await client.query(
    `UPDATE attachments SET entity_id = $1 WHERE entity_type = 'general_device' AND entity_id = ANY($2::int[])`,
    [keepId, loserIds]
  );

  // 8. RMM: Agent, Geräte-Richtlinie und SNMP-Ziel (nach der Konfliktprüfung höchstens eines je
  //    Art) wandern; die übrigen RMM-Tabellen, soweit ihre Eindeutigkeit es zulässt — je entferntem
  //    Gerät einzeln, damit zwei entfernte Geräte nicht untereinander kollidieren.
  await client.query(`UPDATE rmm_agents SET general_device_id = $1 WHERE general_device_id = ANY($2::int[])`, [keepId, loserIds]);
  // Konfliktmarken (P0-4, Migration 040) zeigen künftig auf den Behalter, statt mit dem Gerät zu verschwinden.
  await client.query(`UPDATE rmm_agents SET link_conflict_device_id = $1 WHERE link_conflict_device_id = ANY($2::int[])`, [keepId, loserIds]);
  await client.query(`UPDATE rmm_policies SET general_device_id = $1 WHERE scope = 'device' AND general_device_id = ANY($2::int[])`, [keepId, loserIds]);
  await client.query(`UPDATE rmm_snmp_targets SET general_device_id = $1 WHERE general_device_id = ANY($2::int[])`, [keepId, loserIds]);
  // Kabel, die direkt zu diesem Gerät gehen (Migration 202612241500).
  await client.query(`UPDATE connections SET end_device_id = $1 WHERE end_device_id = ANY($2::int[])`, [keepId, loserIds]);
  await moveDeviceFlags(client, keepId, loserIds);
  // Alarme mit Ticket behalten die externe ID, unter der tickets sie kennt (Nahtstellen R3, B4):
  // `check:<c>:device:<alt>` hinge sonst nach dem Umhängen an keinem Alarm mehr — die nächste
  // Meldung öffnete ein zweites Ticket, und „Ticket gelöst → Alarm lösen" fände nichts.
  const ticketed = await client.query(
    `SELECT id, kind, check_id, general_device_id, customer_id, location_id, title FROM rmm_alerts
      WHERE general_device_id = ANY($1::int[]) AND ticket_url <> '' AND ticket_external_id = ''`, [loserIds]);
  for (const a of ticketed.rows) {
    await client.query(`UPDATE rmm_alerts SET ticket_external_id = $2 WHERE id = $1`, [a.id, alertTickets.derivedExternalIdOf(a)]);
  }
  for (const loserId of loserIds) {
    for (const m of MOVABLE) {
      if (!m.unique) {
        await client.query(`UPDATE ${m.table} SET general_device_id = $1 WHERE general_device_id = $2`, [keepId, loserId]);
        continue;
      }
      const same = m.unique.map((c) => `k.${c} = t.${c}`).join(" AND ");
      const scope = m.where ? `(${m.where.replace(/\bstatus\b/g, "t.status")}) AND ` : "";
      const keeperScope = m.where ? ` AND (${m.where.replace(/\bstatus\b/g, "k.status")})` : "";
      await client.query(
        `UPDATE ${m.table} t SET general_device_id = $1
          WHERE t.general_device_id = $2
            AND NOT (${scope}EXISTS (SELECT 1 FROM ${m.table} k WHERE k.general_device_id = $1 AND ${same}${keeperScope}))`,
        [keepId, loserId]
      );
    }
  }

  // 9. Weiterleitung g<alt> → g<neu>, auch für ältere Weiterleitungen auf die entfernten Zeilen.
  //    Zuerst eine Weiterleitung VOM Behalter weg (er war früher selbst zusammengeführt und ist
  //    wiederhergestellt worden) — sonst machte das UPDATE daraus behalter → behalter
  //    (CHECK old_id <> new_id, Review 2026-09-26).
  await client.query(`DELETE FROM device_key_aliases WHERE old_id = $1`, [keepId]);
  await client.query(`UPDATE device_key_aliases SET new_id = $1 WHERE new_id = ANY($2::int[])`, [keepId, loserIds]);
  for (const loserId of loserIds) {
    await client.query(
      `INSERT INTO device_key_aliases (old_id, new_id, customer_id, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (old_id) DO UPDATE SET new_id = EXCLUDED.new_id, created_at = now(), created_by = EXCLUDED.created_by`,
      [loserId, keepId, customerId, actor || ""]
    );
  }

  // 9b. Aufkleber (Scan-Token, Migration 062): der QR-Code eines entfernten Geräts führt weiter zum
  //     Behalter, auch über ältere Weiterleitungen, die schon auf die entfernten Zeilen zeigten.
  await client.query(`UPDATE device_scan_aliases SET new_id = $1 WHERE new_id = ANY($2::int[])`, [keepId, loserIds]);
  await client.query(
    `INSERT INTO device_scan_aliases (scan_token, new_id, customer_id)
     SELECT scan_token, $1, customer_id FROM general_devices WHERE id = ANY($2::int[])
     ON CONFLICT (scan_token) DO UPDATE SET new_id = EXCLUDED.new_id, created_at = now()`,
    [keepId, loserIds]
  );

  // 10. Die entfernten Zeilen in den Papierkorb (mit dem, was noch an ihnen hängt — nach den
  //     Schritten oben ist das fast immer nichts mehr).
  for (const loser of losers) {
    await trash.moveToTrash(client, {
      table: "general_devices", id: loser.id, customerId, taggable: "general_device", entityType: "general_device",
      actor, displayName: `${loser.name || "Gerät"} (zusammengeführt mit „${keeper.name || "Gerät"}“)`,
    });
  }

  const moved = { relations: 0, documentLinks: 0, attachments: 0, agents: 0, policies: 0, snmpTargets: 0, linkedUsers: 0, incidents: 0, maintenance: 0, checkOverrides: 0 };
  for (const id of loserIds) {
    const c = counts.get(id);
    for (const k of Object.keys(moved)) moved[k] += c[k];
  }
  return { keepId, keeperName: keeper.name, losers: losers.map((l) => ({ id: l.id, name: l.name })), merged: losers.length, filled: fillNames, moved };
}

async function mergeDevicesTx(pool, opts) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await mergeDevices(client, opts);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Kurztext für den Verlauf: was ist mitgewandert.
function movedSummary(moved) {
  const parts = [];
  const add = (n, one, many) => n > 0 && parts.push(`${n} ${n === 1 ? one : many}`);
  add(moved.relations, "Verknüpfung", "Verknüpfungen");
  add(moved.documentLinks, "Dokument-Link", "Dokument-Links");
  add(moved.attachments, "Anhang", "Anhänge");
  add(moved.linkedUsers, "Benutzer-Verknüpfung", "Benutzer-Verknüpfungen");
  add(moved.agents, "RMM-Agent", "RMM-Agenten");
  add(moved.policies, "Geräte-Richtlinie", "Geräte-Richtlinien");
  add(moved.snmpTargets, "SNMP-Ziel", "SNMP-Ziele");
  add(moved.incidents, "Vorfall", "Vorfälle");
  add(moved.maintenance, "Wartungsfenster", "Wartungsfenster");
  add(moved.checkOverrides, "Check-Ausnahme", "Check-Ausnahmen");
  return parts.join(", ");
}

// --- Geräteakte-Schlüssel auflösen ------------------------------------------------------------

// g<id> eines zusammengeführten Geräts → g<id> des Behalters. Existiert die Zeile selbst (auch
// wiederhergestellt), gewinnt sie. Folgt einer Kette höchstens ein paar Schritte (mergeDevices hält
// die Tabelle flach, das ist nur Vorsicht). Andere Schlüssel (r<id>) bleiben, wie sie sind.
async function resolveDeviceKey(db, customerId, key) {
  const m = /^g([1-9][0-9]*)$/i.exec(String(key || "").trim());
  if (!m) return String(key || "");
  let id = Number(m[1]);
  for (let i = 0; i < 5; i++) {
    const own = await db.query(`SELECT 1 FROM general_devices WHERE id = $1 AND customer_id = $2`, [id, customerId]);
    if (own.rows.length > 0) return `g${id}`;
    const alias = await db.query(`SELECT new_id FROM device_key_aliases WHERE old_id = $1 AND customer_id = $2`, [id, customerId]);
    if (alias.rows.length === 0) return `g${id}`;
    id = Number(alias.rows[0].new_id);
  }
  return `g${id}`;
}

// Alle alten Schlüssel, die auf g<id> weiterleiten — damit die Geräteakte Tickets, Runbook-Läufe
// und den Notfallplan-Eintrag auch unter dem alten Schlüssel findet. Gedeckelt (Schutz der
// Fan-out-Aufrufe), älteste zuerst.
async function aliasKeysFor(db, customerId, key, limit = 10) {
  const m = /^g([1-9][0-9]*)$/i.exec(String(key || "").trim());
  if (!m) return [];
  const { rows } = await db.query(
    `SELECT old_id FROM device_key_aliases WHERE new_id = $1 AND customer_id = $2 ORDER BY created_at, old_id LIMIT $3`,
    [Number(m[1]), customerId, limit]
  );
  return rows.map((r) => `g${r.old_id}`);
}

module.exports = {
  MergeConflictError,
  attachedCounts,
  conflictsOf,
  mergeDevices,
  mergeDevicesTx,
  movedSummary,
  resolveDeviceKey,
  aliasKeysFor,
};
