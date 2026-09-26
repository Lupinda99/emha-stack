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
  // Identitätsfelder (2026-09-16, Migration 002). "machine", weil kein Mensch sie pflegt: ändert
  // sich einer dieser Werte, ist das eine echte technische Aussage (Neuinstallation, Mainboard-
  // tausch, Neuaufnahme ins AD) und keine Korrektur von Hand. Sie tauchen im Review nur auf, wenn
  // sie sich tatsächlich unterscheiden — im Normalfall ist ein Re-Import hier still.
  { name: "machine_guid", label: "Machine GUID", trust: "machine" },
  { name: "smbios_uuid", label: "SMBIOS UUID", trust: "machine" },
  { name: "serial", label: "Seriennummer", trust: "machine" },
  { name: "ad_object_guid", label: "AD ObjectGUID", trust: "machine" },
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

// Starke Identitätssignale (Masterplan Kap. 52). Reihenfolge = Beweiskraft:
//   machine_guid   — Windows-Installation. Überlebt Umbenennung und Hardwaretausch, aber NICHT
//                    eine Neuinstallation.
//   smbios_uuid    — Mainboard. Überlebt die Neuinstallation, nicht den Mainboardtausch.
//   serial         — Gehäuse/BIOS. Wie SMBIOS UUID, aber häufiger von Herstellern schlampig gefüllt.
//   ad_object_guid — Computerkonto im AD. Überlebt Umbenennung, nicht das Löschen+Neuaufnehmen.
// Keines davon ist für sich allein perfekt; deshalb stehen sie nebeneinander und nicht als ein
// einzelner "richtiger" Schlüssel.
const IDENTITY_FIELDS = ["machine_guid", "smbios_uuid", "serial", "ad_object_guid"];

// Automatisch — ohne dass ein Mensch hinsieht — verknüpfen darf eine Agent-Registrierung nur über
// Signale, die NICHT außen am Gerät stehen (Tiefen-Audit A8, P0-5, Szenario 6). Die Seriennummer
// steht auf dem Aufkleber: wer einen geleakten Enrollment-Token hat und ein Foto des Geräts, hätte
// sonst einen gefälschten Agenten an ein dokumentiertes Gerät gehängt (Messwerte, Feldregeln,
// Checks). Ein Serientreffer bleibt ein VORSCHLAG in der Freigabe-/Zuordnungsliste.
const AUTO_LINK_FIELDS = ["machine_guid", "smbios_uuid", "ad_object_guid"];

// Werte, die formal ausgefüllt, faktisch aber nichts wert sind. Sehr viele OEMs liefern für
// Seriennummer und SMBIOS-UUID Platzhalter aus, und zwar auf JEDEM Gerät derselben Baureihe
// identisch. Ohne diese Liste würde ein Import vierzig Rechner mit "Default string" als
// Seriennummer für ein und dasselbe Gerät halten und sie reihenweise zusammenführen — der
// Duplikatfehler, nur andersherum und deutlich schwerer zu reparieren.
const IDENTITY_JUNK = new Set([
  "",
  "0",
  "NONE",
  "NULL",
  "N/A",
  "NA",
  "DEFAULT STRING",
  "TO BE FILLED BY O.E.M.",
  "TO BE FILLED BY OEM",
  "SYSTEM SERIAL NUMBER",
  "SYSTEMSERIALNUMBER",
  "NOT SPECIFIED",
  "NOT APPLICABLE",
  "NOT AVAILABLE",
  "UNKNOWN",
  "CHASSIS SERIAL NUMBER",
  "00000000-0000-0000-0000-000000000000",
  "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
  "INVALID",
  "O.E.M.",
  "OEM",
]);

// Groß-/Kleinschreibung und geschweifte Klammern unterscheiden sich je nach Quelle: die Registry
// liefert die MachineGuid ohne Klammern und klein, WMI liefert UUIDs groß, PowerShell setzt bei
// AD-GUIDs gern Klammern. Alles drei meint denselben Wert.
function normIdentity(v) {
  const t = s(v).replace(/^\{|\}$/g, "").toUpperCase();
  return IDENTITY_JUNK.has(t) ? "" : t;
}

// Matching runs in strict order of how much a match actually proves:
//   Identität — dasselbe Gerät, unabhängig von Name, IP und Netzwerkkarte. Kap. 52 "stark".
//   mac  — the same NIC. As close to proof as this data gets.
//   name — the same normalized name ("PC-Büro 1" = "pc.buero1"). Reliable in practice.
//   ip   — only a suspicion, never acted on automatically: DHCP hands the same address to a
//          different device all the time, so an IP match may well be two unrelated machines.
function matchExisting(candidate, existingRows) {
  // Ein starkes Signal schlägt alles darunter: ein umbenanntes Gerät mit getauschter Netzwerkkarte
  // wird hier wiedererkannt, wo MAC und Name beide danebenliegen würden. Genau das war die Ursache
  // der doppelten Einträge beim Re-Import.
  for (const field of IDENTITY_FIELDS) {
    const candValue = normIdentity(candidate[field]);
    if (!candValue) continue;
    const hit = existingRows.find((r) => normIdentity(r[field]) === candValue);
    if (hit) return { row: hit, reason: field };
  }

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

// Nur die starken, nicht aufgedruckten Signale (AUTO_LINK_FIELDS), in derselben Reihenfolge wie
// matchExisting. Liefert {row, reason} oder null.
function matchForAutoLink(candidate, existingRows) {
  for (const field of AUTO_LINK_FIELDS) {
    const candValue = normIdentity(candidate[field]);
    if (!candValue) continue;
    const hit = existingRows.find((r) => normIdentity(r[field]) === candValue);
    if (hit) return { row: hit, reason: field };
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
    // Dieselbe Leiter wie matchExisting: ein starkes Identitätssignal zuerst. Damit findet die
    // Duplikatsuche auch die Altlasten, die vor dieser Änderung entstanden sind — sobald der
    // Collector beide Zeilen einmal gesehen hat, tragen sie dieselbe Identität.
    let group = null;
    for (const field of IDENTITY_FIELDS) {
      const value = normIdentity(row[field]);
      if (!value) continue;
      group = groupFor(row, (r) => normIdentity(r[field]) === value, field);
      if (group) break;
    }
    group =
      group ||
      (mac && groupFor(row, (r) => s(r.mac_adresse).toUpperCase() === mac, "mac")) ||
      (name && groupFor(row, (r) => normName(r.name) === name, "name"));
    if (!group) continue;
    for (const r of group.rows) seen.add(r.id);
    groups.push(group);
  }
  return groups;
}

// Which row survives a merge: a row with a connected RMM agent first (Tiefen-Audit A1 — the agent,
// its checks, metrics and policies live on that id; `has_agent` comes from the duplicates query),
// otherwise the oldest one. Not an aesthetic choice — tags, device relations, linked users and any
// deep link people already saved point at the oldest id. The merge itself moves whatever hangs off
// the other rows and leaves a forwarding entry for their keys (device-merge.js).
function pickKeeper(rows) {
  return [...rows].sort((a, b) => Number(!!b.has_agent) - Number(!!a.has_agent) || a.id - b.id)[0];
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
  // Beim Zusammenführen muss die Identität mitwandern — sonst verliert der Keeper genau die Werte,
  // an denen der nächste Collector-Lauf ihn wiedererkennen würde, und der Duplikatfehler kommt
  // beim übernächsten Lauf zurück.
  "machine_guid",
  "smbios_uuid",
  "serial",
  "ad_object_guid",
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
  IDENTITY_FIELDS,
  AUTO_LINK_FIELDS,
  normIdentity,
  normName,
  macsOf,
  matchExisting,
  matchForAutoLink,
  diffFields,
  findDuplicateGroups,
  pickKeeper,
  fillsFromDuplicates,
};
