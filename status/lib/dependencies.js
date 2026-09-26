// Monitor-Abhängigkeiten ("hängt ab von", Ausbau-Playbook 2026-09-24, Paket L): ein Monitor kann
// an einem anderen hängen — das klassische Beispiel ist die Firewall/Internetleitung eines
// Kunden, hinter der alle anderen Monitore dieses Kunden liegen. Ist der Eltern-Monitor gestört,
// gelten Störungen der Kind-Monitore als FOLGE davon: kein eigener Alarm über Kanäle/Mail, aber
// weiterhin ein echter Ausfall (zählt in die Verfügbarkeit, öffnet einen Vorfall) und in Listen
// als "Folge von <Eltern>" sichtbar (lib/attention.js).
//
// `depends_on_id` ist eine echte Fremdschlüsselspalte (lib/db.js, Migration 7) — bis zu dieser
// Runde stand hier nur ein freier Text in `monitors.config.dependsOn` (rein zur Anzeige, siehe
// docs/module/status.md vor dieser Runde: "leitet aber nichts daraus ab"). Damit der Scheduler
// tatsächlich etwas ableiten kann, braucht es eine echte Referenz statt eines Strings.
"use strict";

// Wie viele Stufen eine Kette "hängt ab von" haben darf, bevor Speichern abgelehnt wird bzw. der
// Scheduler aufhört, weiter nach oben zu laufen. Acht Stufen sind für "Kunde → Router → Firewall →
// Internetleitung" u. Ä. reichlich; mehr ist vermutlich ein Konfigurationsfehler.
const MAX_DEPTH = 8;

// Zustände, die einen Eltern-Monitor als "gestört" zählen — Kind-Störungen darunter sind Folgen.
const ACTIVE_STATES = new Set(["down", "flapping"]);

// Baut eine Tabelle über alle aktiven Monitore in EINER Abfrage. Für die Verwendung über viele
// Monitore hinweg (Attention Queue, Übersicht) — sonst würde jeder Zustandswechsel N Abfragen
// kosten, eine je Monitor mit Abhängigkeit.
function loadDependencyMap(db) {
  const rows = db
    .prepare(
      `SELECT m.id, m.name, m.depends_on_id AS dependsOnId, s.state
         FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
        WHERE m.active = 1`
    )
    .all();
  const map = new Map();
  for (const row of rows) map.set(row.id, row);
  return map;
}

// Läuft die Kette "hängt ab von" ab `monitorId` aufwärts ab (Tiefe durch MAX_DEPTH begrenzt,
// Ringschlüsse werden defensiv nochmal abgefangen, auch wenn validateDependsOn sie beim Speichern
// eigentlich schon verhindert) und liefert den NÄCHSTEN Vorfahren, der gerade gestört oder
// instabil ist — oder null, wenn keiner betroffen ist bzw. der Monitor gar nicht abhängt.
function consequenceOfMap(map, monitorId) {
  const start = map.get(monitorId);
  let currentId = start ? start.dependsOnId : null;
  const seen = new Set([monitorId]);
  let hops = 0;
  while (currentId != null && hops < MAX_DEPTH) {
    if (seen.has(currentId)) return null; // Ringschluss — nicht als Ursache werten
    seen.add(currentId);
    const parent = map.get(currentId);
    if (!parent) return null; // Eltern-Monitor gelöscht oder pausiert (ON DELETE SET NULL räumt das normalerweise selbst auf)
    if (ACTIVE_STATES.has(parent.state)) return { id: parent.id, name: parent.name };
    currentId = parent.dependsOnId;
    hops += 1;
  }
  return null;
}

// Einzelfall-Variante für den Scheduler (ein Zustandswechsel, keine Massenauswertung über alle
// Monitore) — läuft dieselbe Kette ab, aber mit gezielten Einzelabfragen statt der ganzen Tabelle.
function consequenceOf(db, monitor) {
  const stmt = db.prepare(
    `SELECT m.id, m.name, m.depends_on_id AS dependsOnId, s.state
       FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id = m.id
      WHERE m.id = ? AND m.active = 1`
  );
  let currentId = monitor.depends_on_id ?? monitor.dependsOnId ?? null;
  const seen = new Set([monitor.id]);
  let hops = 0;
  while (currentId != null && hops < MAX_DEPTH) {
    if (seen.has(currentId)) return null;
    seen.add(currentId);
    const parent = stmt.get(currentId);
    if (!parent) return null;
    if (ACTIVE_STATES.has(parent.state)) return { id: parent.id, name: parent.name };
    currentId = parent.dependsOnId;
    hops += 1;
  }
  return null;
}

// Re-Audit R3 S-R1: Wartung vererbt sich über dieselbe Kette. Liegt ein Vorfahre in einem
// Wartungsfenster (eigenes Fenster oder das seines Kunden), gilt der Monitor ebenfalls als in
// Wartung — sonst meldete z. B. jeder Server hinter einer Firewall am Patchday Störung, Alarm und
// Ticket, weil der Zustand des Eltern-Monitors während seines Fensters nicht fortgeschrieben wird.
// `inMaintenance(id, customerId)` entscheidet für einen Monitor (lib/maintenance.js isInMaintenance).
// Liefert den ersten Vorfahren in Wartung ({ id, name }) oder null.
function ancestorInMaintenance(db, monitor, inMaintenance) {
  const stmt = db.prepare("SELECT id, name, customer_id AS customerId, depends_on_id AS dependsOnId FROM monitors WHERE id = ?");
  let currentId = monitor.depends_on_id ?? monitor.dependsOnId ?? null;
  const seen = new Set([monitor.id]);
  let hops = 0;
  while (currentId != null && hops < MAX_DEPTH) {
    if (seen.has(currentId)) return null;
    seen.add(currentId);
    const parent = stmt.get(currentId);
    if (!parent) return null;
    if (inMaintenance(parent.id, parent.customerId)) return { id: parent.id, name: parent.name };
    currentId = parent.dependsOnId;
    hops += 1;
  }
  return null;
}

// Ablehnende Prüfung VOR dem Speichern (Bauregel 16): kein Selbstbezug, das Ziel muss ein
// bestehender, aktiver Monitor sein, kein Ringschluss (auch nicht über mehrere Stufen), Tiefe
// begrenzt. `monitorId` ist null beim Anlegen (der neue Monitor hat noch keine ID, ein Ringschluss
// ist dann unmöglich).
function validateDependsOn(db, monitorId, dependsOnId) {
  if (dependsOnId == null || dependsOnId === "") return { value: null };
  const id = Number(dependsOnId);
  if (!Number.isInteger(id) || id <= 0) return { error: "Ungültiger Eltern-Monitor." };
  if (monitorId != null && id === Number(monitorId)) return { error: "Ein Monitor kann nicht von sich selbst abhängen." };
  const parent = db.prepare("SELECT id, active FROM monitors WHERE id = ?").get(id);
  if (!parent || !parent.active) return { error: "Der gewählte Eltern-Monitor existiert nicht (mehr) oder ist pausiert." };
  // Ringschluss: von `id` aus aufwärts laufen und prüfen, ob der zu speichernde Monitor selbst in
  // der Kette auftaucht (dann würde `id` — direkt oder über mehrere Stufen — von `monitorId`
  // abhängen, und beide Ketten liefen sich im Kreis).
  const stmt = db.prepare("SELECT id, depends_on_id AS dependsOnId FROM monitors WHERE id = ?");
  let currentId = id;
  const seen = new Set(monitorId != null ? [Number(monitorId)] : []);
  let hops = 0;
  while (currentId != null) {
    if (seen.has(currentId)) return { error: "Das würde einen Ringschluss ergeben — der gewählte Eltern-Monitor hängt (direkt oder über andere) bereits von diesem Monitor ab." };
    seen.add(currentId);
    hops += 1;
    if (hops > MAX_DEPTH) return { error: `Die Abhängigkeitskette wäre länger als ${MAX_DEPTH} Stufen.` };
    const row = stmt.get(currentId);
    currentId = row ? row.dependsOnId : null;
  }
  return { value: id };
}

module.exports = { MAX_DEPTH, loadDependencyMap, consequenceOfMap, consequenceOf, ancestorInMaintenance, validateDependsOn };
