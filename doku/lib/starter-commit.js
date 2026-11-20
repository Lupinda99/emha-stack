// Kunden-Starter: der doku-Teil von „Alles anlegen“ in EINER Transaktion (Plan 2026-11-20,
// Task 4; Abbildung auf die Datenmodelle: Spec-Abschnitt „Abbildung auf vorhandene Datenmodelle“).
//
// writeDokuPart(db, deps, …) schreibt mit dem Client `db` einer vom Aufrufer geöffneten Transaktion
// und wirft bei jedem Fehler — der Aufrufer rollt zurück. commitDokuPart(pool, …) ist genau dieser
// Rahmen: BEGIN, writeDokuPart, COMMIT, danach die Ereignisse (flushAudits); bei Fehler ROLLBACK und
// keine Ereignisse. Verlaufseinträge stehen in derselben Transaktion (logAudit emit:false).
//
// Geschrieben wird nur über die vorhandenen Schreibfunktionen (deps, von server.js bzw.
// test/starter-kit.js): insertRecordRow (Zugänge, Provider, VLANs, allgemeine Geräte), insertWlan,
// upsertNetworkOverviewPartial, rackOverlaps/createRackPorts. Standorte und Schränke sind je ein
// INSERT wie in ihren Routen. Alle Geheimnisse mit der Kunden-AAD (die Helfer verschlüsseln selbst).
//
// Die Prüfung (validateDraft, 422) ist der Schritt DAVOR beim Aufrufer. Was hier zusätzlich wirft
// (HE außerhalb/Überschneidung gegen die Datenbank, VLAN doppelt beim Kunden, Feldformate),
// trägt status 422 bzw. 400 und `path`, damit die Seite den Abschnitt nennen kann.
"use strict";

const fieldValidate = require("./field-validate");
const { flushAudits } = require("./audit-log");
const { parseHe, USED, hasAny, indexValue, rackStandortIndex } = require("./starter-validate");
const { DEVICE_TYPE_OPTIONS } = require("../public/starter-fields");

const DETAIL = "Kunden-Starter";

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function fail(path, message, status = 422) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  err.path = path;
  return err;
}

// Normalisierter Wert eines geprüften Feldes; leer bleibt leer.
function normalized(kind, raw, path, label) {
  if (!str(raw)) return "";
  const r = fieldValidate.validateField(kind, raw);
  if (!r.ok) throw fail(path, `${label}: ${r.error}`);
  return r.value;
}

// Eine Schreibfunktion aus routes/ wirft 400 mit eigener Meldung — mit dem Pfad versehen.
async function at(path, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && !err.path && (err.status === 400 || err.status === 409)) err.path = path;
    throw err;
  }
}

async function writeDokuPart(db, deps, { localCustomerId, customerName, payload, secrets, actor, req }) {
  const { insertRecordRow, RECORD_TYPE_REGISTRY, insertWlan, upsertNetworkOverviewPartial, rackOverlaps, createRackPorts, logAudit } = deps;
  const rt = (table) => {
    const found = RECORD_TYPE_REGISTRY.find((r) => r.table === table);
    if (!found) throw new Error(`Kunden-Starter: Datensatztyp ${table} nicht registriert`);
    return found;
  };
  const p = obj(payload);
  const sec = obj(secrets);
  const customerId = localCustomerId;
  const audits = [];
  const opts = { db, audit: audits };
  const audit = async (entry) => {
    const full = { customerId, customerName, action: "created", detail: DETAIL, actor, ...entry };
    await logAudit(db, full, { emit: false });
    audits.push(full);
  };
  const record = (path, table, body) => at(path, () => insertRecordRow(req || {}, rt(table), customerId, customerName, body, actor, DETAIL, opts));

  const out = { locations: [], racks: [], devices: [], vlans: 0, wlans: 0, credentials: 0, audits };

  // 1. Standorte (mit Adresse)
  const standorte = list(p.standorte);
  const locationIds = new Map();
  for (const [i, raw] of standorte.entries()) {
    const s = obj(raw);
    if (!hasAny(s, USED.standort)) continue;
    const ap = str(s.arbeitsplaetze);
    const { rows } = await db.query(
      `INSERT INTO locations (customer_id, name, notes, street, zip, city, access_notes, workplaces)
       VALUES ($1, $2, '', $3, $4, $5, $6, $7) RETURNING id`,
      [customerId, str(s.name), str(s.strasse) || null, str(s.plz) || null, str(s.ort) || null, str(s.zugang) || null, ap ? Number(ap) : null]
    );
    locationIds.set(i, rows[0].id);
    out.locations.push({ index: i, id: rows[0].id });
    await audit({ entityType: "location", entityName: str(s.name), locationId: rows[0].id });
  }
  const locationFor = (idx, path) => {
    const id = locationIds.get(idx);
    if (!id) throw fail(path, "Diesen Standort gibt es im Entwurf nicht.");
    return id;
  };
  const onlyLocation = locationIds.size === 1 ? [...locationIds.values()][0] : null;

  // 2.–5. Netzwerk je Standort: Übersicht, Provider, VLANs (kundenweit), WLANs
  const networks = list(p.netzwerk).map((raw, i) => ({ i, n: obj(raw) }));
  // SSIDs je VLAN-ID — das WLAN-Feld „VLAN“ landet in der Bemerkung dieses VLANs.
  const ssidsByVlan = new Map();
  for (const { n } of networks) {
    for (const w of list(n.wlans).map(obj)) {
      const v = fieldValidate.validateField("vlanId", w.vlan);
      if (!str(w.ssid) || !v.ok) continue;
      ssidsByVlan.set(v.value, [...(ssidsByVlan.get(v.value) || []), str(w.ssid)]);
    }
  }

  for (const { i, n } of networks) {
    const internet = obj(n.internet);
    const lan = obj(n.lan);
    const vlans = list(n.vlans).map(obj).map((v, j) => ({ v, j })).filter(({ v }) => hasAny(v, USED.vlan));
    const wlans = list(n.wlans).map(obj).map((w, j) => ({ w, j, pw: str(sec[`netzwerk.${i}.wlans.${j}.passwort`]) }))
      .filter(({ w, pw }) => hasAny(w, USED.wlan) || pw);
    if (!hasAny(internet, USED.internet) && !hasAny(lan, USED.lan) && !vlans.length && !wlans.length) continue;
    const base = `netzwerk.${i}`;
    const locationId = locationFor(indexValue(n.standortIndex), `${base}.standortIndex`);

    const publicIp = /^dynamisch$/i.test(str(internet.oeffentliche_ip)) ? "" : internet.oeffentliche_ip;
    const net = {
      include: true,
      ip_adressbereich: normalized("cidrList", lan.netz, `${base}.lan.netz`, "Netz"),
      gateway: normalized("ip", lan.gateway, `${base}.lan.gateway`, "Gateway"),
      dns: normalized("hostList", lan.dns, `${base}.lan.dns`, "DNS"),
      oeffentliche_ip: normalized("ipList", publicIp, `${base}.internet.oeffentliche_ip`, "Öffentliche IP"),
      dhcp_bereich: str(lan.dhcp),
      domaene: str(lan.domaene),
    };
    if (["ip_adressbereich", "gateway", "dns", "oeffentliche_ip", "dhcp_bereich", "domaene"].some((f) => net[f])) {
      await upsertNetworkOverviewPartial(locationId, customerId, customerName, actor, net, DETAIL, opts);
    }

    if (str(internet.provider)) {
      await record(`${base}.internet.provider`, "access_credentials", {
        anwendung: str(internet.provider),
        kategorie: "provider",
        kundennummer: str(internet.kundennummer),
        bemerkung: [str(internet.anschluss), str(internet.bandbreite)].filter(Boolean).join(", "),
      });
      out.credentials++;
    }

    for (const { v, j } of vlans) {
      const id = normalized("vlanId", v.vlan_id, `${base}.vlans.${j}.vlan_id`, "VLAN-ID");
      const netzZweck = [str(v.netz), str(v.zweck)].filter(Boolean).join(" – ");
      const ssids = ssidsByVlan.get(id) || [];
      const bemerkung = [netzZweck, ...ssids.map((s) => `WLAN ${s}`)].filter(Boolean).join(" · ");
      await record(`${base}.vlans.${j}.vlan_id`, "vlans", { vlan_id: id, name: str(v.name), bemerkung });
      out.vlans++;
    }

    for (const { w, j, pw } of wlans) {
      if (!str(w.ssid)) throw fail(`${base}.wlans.${j}.ssid`, "SSID fehlt.");
      await insertWlan(db, { locationId, customerId, ssid: str(w.ssid), passwort: pw, verschluesselung: "", actor });
      const locName = str(obj(standorte[indexValue(n.standortIndex)]).name);
      await audit({ entityType: "wlan", entityName: `${str(w.ssid)} (${locName})`, locationId });
      out.wlans++;
    }
  }

  // 6. Zugangsdaten
  for (const [i, raw] of list(p.zugaenge).entries()) {
    const z = obj(raw);
    const pw = str(sec[`zugaenge.${i}.passwort`]);
    if (!hasAny(z, USED.zugang) && !pw) continue;
    if (!str(z.wofuer)) throw fail(`zugaenge.${i}.wofuer`, "Wofür fehlt.");
    await record(`zugaenge.${i}`, "access_credentials", { anwendung: str(z.wofuer), portal: str(z.adresse), benutzer: str(z.benutzer), passwort: pw });
    out.credentials++;
  }

  // 7. Schränke
  const racks = new Map(); // Index → { id, height, locationId }
  for (const [i, raw] of list(p.schraenke).entries()) {
    const s = obj(raw);
    if (!hasAny(s, USED.schrank)) continue;
    const locationId = locationFor(rackStandortIndex(s, standorte), `schraenke.${i}.standortIndex`);
    const height = Number(str(s.height_u));
    if (!str(s.name)) throw fail(`schraenke.${i}.name`, "Name fehlt.");
    if (!Number.isInteger(height) || height < 1) throw fail(`schraenke.${i}.height_u`, "Höheneinheiten fehlen.");
    const { rows } = await db.query(
      `INSERT INTO racks (customer_id, name, height_u, location_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [customerId, str(s.name), height, locationId]
    );
    racks.set(i, { id: rows[0].id, height, locationId });
    out.racks.push({ index: i, id: rows[0].id });
    await audit({ entityType: "rack", entityName: str(s.name), locationId });
  }

  // 8./9. Geräte: im Schrank (Rack-Gerät + verknüpftes allgemeines Gerät), dann ohne Schrank
  const typeOf = new Map(DEVICE_TYPE_OPTIONS.map((o) => [o.value, o]));
  const geraete = list(p.geraete).map(obj).map((g, i) => ({ g, i })).filter(({ g }) => hasAny(g, USED.geraet));
  const generalDevice = (i, g, extra) => record(`geraete.${i}`, "general_devices", {
    name: str(g.name),
    ip_adresse: str(g.ip),
    geraetetyp: (typeOf.get(str(g.typ)) || typeOf.get("sonstiges")).label,
    bemerkungen: str(g.modell),
    ...extra,
  });
  const inRack = geraete.filter(({ g }) => indexValue(g.schrankIndex) !== null);
  const loose = geraete.filter(({ g }) => indexValue(g.schrankIndex) === null);

  for (const { g, i } of inRack) {
    const rack = racks.get(indexValue(g.schrankIndex));
    if (!rack) throw fail(`geraete.${i}.schrankIndex`, "Diesen Schrank gibt es im Entwurf nicht.");
    if (!str(g.name)) throw fail(`geraete.${i}.name`, "Name fehlt.");
    const he = parseHe(g.he);
    if (!he) throw fail(`geraete.${i}.he`, "HE fehlt oder ist ungültig.");
    const last = he.position_u + he.height_u - 1;
    if (last > rack.height) throw fail(`geraete.${i}.he`, `HE ${he.position_u}–${last} ragt aus dem Schrank (${rack.height} HE).`);
    if (await rackOverlaps(rack.id, he.position_u, he.height_u, null, db)) {
      throw fail(`geraete.${i}.he`, `HE ${he.position_u}–${last} überschneidet sich mit einem anderen Gerät.`);
    }
    const rackType = (typeOf.get(str(g.typ)) || typeOf.get("sonstiges")).rackType;
    const { rows } = await db.query(
      `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source)
       VALUES ($1, $2, $3, $4, $5, 0, 0, false, '', '') RETURNING id`,
      [rack.id, str(g.name), rackType, he.position_u, he.height_u]
    );
    const deviceId = rows[0].id;
    // Ports: der Starter fragt keine Portanzahl ab — derselbe Weg wie beim Anlegen, mit 0 Ports.
    await createRackPorts(db, deviceId, { rj45From: 1, rj45To: 0, sfpFrom: 1, sfpTo: 0 });
    await audit({ entityType: "device", entityName: str(g.name), locationId: rack.locationId });
    const general = await generalDevice(i, g, { linked_device_id: String(deviceId), location_id: String(rack.locationId) });
    out.devices.push({ index: i, id: deviceId, generalId: general.id });
  }

  for (const { g, i } of loose) {
    if (!str(g.name)) throw fail(`geraete.${i}.name`, "Name fehlt.");
    const general = await generalDevice(i, g, onlyLocation ? { location_id: String(onlyLocation) } : {});
    out.devices.push({ index: i, id: null, generalId: general.id });
  }

  out.devices.sort((a, b) => a.index - b.index);
  return out;
}

// `beforeCommit(client, result)` läuft in derselben Transaktion nach dem Schreiben — der Starter
// stellt damit seinen Entwurf auf „nacharbeit“ um, sodass doku-Teil und Entwurfsstatus nur
// gemeinsam gelingen (kein zweiter doku-Teil nach einem Abbruch zwischen beiden).
async function commitDokuPart(pool, deps, args, { beforeCommit } = {}) {
  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    result = await writeDokuPart(client, deps, args);
    if (beforeCommit) await beforeCommit(client, result);
    await client.query("COMMIT");
  } catch (err) {
    // Scheitert schon das ROLLBACK, ist die Verbindung kaputt: nicht in den Pool zurückgeben.
    let broken;
    await client.query("ROLLBACK").catch((rollbackErr) => { broken = rollbackErr; });
    client.release(broken);
    throw err;
  }
  client.release();
  flushAudits(result.audits);
  return result;
}

module.exports = { writeDokuPart, commitDokuPart };
