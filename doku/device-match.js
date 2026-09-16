// Abgleich importierter Geräte gegen den vorhandenen Bestand — und des Bestands gegen sich selbst.
//
// Two problems this exists for, both named by the user: documentation that was never quite right
// ("Sachen die vielleicht in der Vergangenheit auch nicht richtig dokumentiert wurden") and the same
// physical device sitting in the list twice. Before this, an import could only ever *create* rows:
// a device that already existed was skipped wholesale, so a wrong IP stayed wrong forever and a
// second source's serial number never arrived.
//
// Deliberately a pure module with no database access: it takes plain rows and candidates and
// returns plain descriptions of what would change. That keeps it testable in isolation and means
// the same rules drive both the import review screen and the standalone duplicate finder.

// Fields an import may touch at all. Everything not listed here is never written by an import —
// most importantly passwort/username (credentials are typed by a human, never by a scan) and
// location_id/tags/linked_device_id (organizational decisions, not facts a machine can read).
//
// trust:
//   "machine" — the source knows this better than the old documentation does. On a conflict the
//               imported value is preselected (the user's explicit choice: "Maschinenfelder: neuer
//               Wert vorausgewählt").
//   "hand"    — plausibly maintained by a person on purpose. The existing value is preselected; a
//               deliberately renamed device must not silently revert to its DNS name.
//   "append"  — free text that accumulates instead of being replaced.
const IMPORT_FIELDS = [
  { name: "name", label: "Name", trust: "hand" },
  { name: "ip_adresse", label: "IP-Adresse", trust: "machine" },
  { name: "mac_adresse", label: "MAC-Adresse", trust: "machine" },
  { name: "os", label: "Betriebssystem", trust: "machine" },
  { name: "geraetetyp", label: "Gerätetyp", trust: "hand" },
  { name: "standort", label: "Standort (Freitext)", trust: "hand" },
  { name: "bemerkungen", label: "Bemerkungen", trust: "append" },
];
const IMPORT_FIELD_NAMES = IMPORT_FIELDS.map((f) => f.name);

function s(v) {
  return String(v ?? "").trim();
}

function normName(v) {
  return s(v)
    .toLowerCase()
    // Umlaute transliterieren, bevor alles Nicht-Alphanumerische wegfällt: ohne das wird aus "Büro"
    // ein "bro" und aus "Buero" ein "buero" — zwei Schreibweisen desselben Geräts, die dann NICHT
    // als dasselbe erkannt werden. In deutschen Netzen ist genau das der Normalfall (der Printserver
    // schreibt "Kyocera Büro", die DHCP-Reservierung "Kyocera-Buero").
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]/g, "");
}

function macsOf(item) {
  const list = Array.isArray(item.macList) ? item.macList : item.mac_adresse ? [item.mac_adresse] : [];
  return list.map((m) => s(m).toUpperCase()).filter(Boolean);
}

// Matching runs in strict order of how much a match actually proves:
//   mac  — the same NIC. As close to proof as this data gets.
//   name — the same normalized name ("PC-Büro 1" = "pc.buero1"). Reliable in practice.
//   ip   — only a suspicion, never acted on automatically: DHCP hands the same address to a
//          different device all the time, so an IP match may well be two unrelated machines.
function matchExisting(candidate, existingRows) {
  const candMacs = macsOf(candidate);
  if (candMacs.length > 0) {
    const hit = existingRows.find((r) => {
      const rowMac = s(r.mac_adresse).toUpperCase();
      return rowMac && candMacs.includes(rowMac);
    });
    if (hit) return { row: hit, reason: "mac" };
  }
  const candName = normName(candidate.name);
  if (candName) {
    const hit = existingRows.find((r) => normName(r.name) === candName);
    if (hit) return { row: hit, reason: "name" };
  }
  const candIp = s(candidate.ip_adresse);
  if (candIp && candIp !== "DHCP") {
    const hit = existingRows.find((r) => s(r.ip_adresse) === candIp);
    if (hit) return { row: hit, reason: "ip" };
  }
  return null;
}

// What would change if this candidate were applied to that row.
//   fills     — the row's field is empty, the import has something: pure gain, applied without asking.
//   appends   — Bemerkungen text the row doesn't contain yet, added to what's there.
//   conflicts — both sides have a value and they differ: shown as "alt → neu" with the source, and
//               a preselection that depends on the field's trust class (see IMPORT_FIELDS).
function diffFields(candidate, row) {
  const fills = [];
  const appends = [];
  const conflicts = [];
  for (const f of IMPORT_FIELDS) {
    const next = s(candidate[f.name]);
    const current = s(row[f.name]);
    if (!next) continue;
    // "DHCP" is the import's placeholder for a device whose address is a dynamic lease. It is
    // strictly less informative than any real address already documented, so it never overwrites one.
    if (f.name === "ip_adresse" && next === "DHCP" && current) continue;
    if (!current) {
      fills.push({ field: f.name, label: f.label, value: next });
      continue;
    }
    if (current === next) continue;
    if (f.trust === "append") {
      // Substring check rather than equality: remarks accumulate ("Dell OptiPlex · SN: X · Garantie
      // bis: Y"), and re-importing the same source must not append the same text a second time.
      if (!current.includes(next)) appends.push({ field: f.name, label: f.label, value: next, result: `${current} · ${next}` });
      continue;
    }
    conflicts.push({
      field: f.name,
      label: f.label,
      oldValue: current,
      newValue: next,
      defaultNew: f.trust === "machine",
      sources: Array.isArray(candidate.sources) ? candidate.sources : [],
    });
  }
  return { fills, appends, conflicts };
}

// Duplicates *within* the existing stock: rows that describe the same device. Same ladder as
// matchExisting, minus the IP rung — grouping two rows by IP alone would merrily propose merging a
// printer with the laptop that later got its lease. Returns groups of 2+ rows, each with the reason.
function findDuplicateGroups(rows) {
  const groups = [];
  const seen = new Set();
  function groupFor(row, predicate, reason) {
    const members = rows.filter((r) => r.id !== row.id && predicate(r));
    if (members.length === 0) return null;
    return { reason, rows: [row, ...members] };
  }
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    const mac = s(row.mac_adresse).toUpperCase();
    const name = normName(row.name);
    const group =
      (mac && groupFor(row, (r) => s(r.mac_adresse).toUpperCase() === mac, "mac")) ||
      (name && groupFor(row, (r) => normName(r.name) === name, "name"));
    if (!group) continue;
    for (const r of group.rows) seen.add(r.id);
    groups.push(group);
  }
  return groups;
}

// Which row survives a merge: the oldest one. Not an aesthetic choice — tags, device relations,
// linked users and any deep link people already saved all point at that id, and keeping it means
// none of those have to be repointed to stay correct (the merge still moves whatever hangs off the
// other row; see mergeDeviceRows in server.js).
function pickKeeper(rows) {
  return [...rows].sort((a, b) => a.id - b.id)[0];
}

// Merging two rows is not an import: here the loser's row is about to be deleted, so EVERY column
// worth keeping has to be able to move across — including the ones an import must never touch.
// A documented password or a hand-picked Standort would otherwise be destroyed by a cleanup action.
// `passwort` moves as the stored ciphertext, which stays decryptable because its AAD is bound to
// the table/field/customer and both rows belong to the same customer (see crypto-fields.js).
const MERGE_FIELDS = [
  "ip_adresse",
  "name",
  "geraetetyp",
  "standort",
  "username",
  "passwort",
  "os",
  "mac_adresse",
  "bemerkungen",
  "linked_device_id",
  "location_id",
];

// The fields the keeper is missing and one of the other rows can supply. First non-empty value in
// id order wins, so the oldest row's data is preferred — the same "earlier source wins" rule the
// multi-source device merge uses.
function fillsFromDuplicates(keeper, others, fieldNames) {
  const fills = {};
  for (const name of fieldNames || IMPORT_FIELD_NAMES) {
    if (keeper[name] !== null && keeper[name] !== undefined && s(keeper[name])) continue;
    const donor = [...others].sort((a, b) => a.id - b.id).find((r) => r[name] !== null && r[name] !== undefined && s(r[name]));
    if (donor) fills[name] = donor[name];
  }
  return fills;
}

module.exports = {
  IMPORT_FIELDS,
  IMPORT_FIELD_NAMES,
  MERGE_FIELDS,
  normName,
  macsOf,
  matchExisting,
  diffFields,
  findDuplicateGroups,
  pickKeeper,
  fillsFromDuplicates,
};
