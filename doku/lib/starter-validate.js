// Prüfung eines Kunden-Starter-Entwurfs (Plan 2026-11-20-kunden-starter, Task 2).
//
// Ein eigener, ablehnender Schritt vor jedem Schreiben (Bauregel 16): `errors` blockieren
// „Alles anlegen“ (422), `warnings` stehen nur auf der Prüfseite. Pfade wie im payload
// ("geraete.2.he"), damit die Seite die Meldung an das Feld hängen kann. Wirft nie.
//
// Leere Zeilen zählen nicht und werden nicht geprüft — eine Vorschlagszeile, in der nur „Wofür“
// vorbelegt ist, ist leer. Feldformate kommen aus lib/field-validate.js, dieselben Regeln wie beim
// Speichern in den Einzelansichten.
"use strict";

const fieldValidate = require("./field-validate");
const { DEVICE_TYPE_OPTIONS } = require("../public/starter-fields");

const DEVICE_TYPES = new Set(DEVICE_TYPE_OPTIONS.map((o) => o.value));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RACK_U = 60;

// Lesehelfer für den unsicheren payload — auch von starter-commit/-run/-workbook benutzt.
const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

// „10–14“ (Gedankenstrich), „10-14“ oder „7“ → { position_u, height_u }; sonst null.
function parseHe(raw) {
  const text = str(raw);
  let m = /^(\d{1,3})$/.exec(text);
  if (m) {
    const n = Number(m[1]);
    return n >= 1 ? { position_u: n, height_u: 1 } : null;
  }
  // Bindestrich, Gedankenstriche und Minuszeichen (Excel/Word fügen gern U+2212 oder U+2012 ein).
  m = /^(\d{1,3})\s*[-‐-―−]\s*(\d{1,3})$/.exec(text);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  if (from < 1 || to < from) return null;
  return { position_u: from, height_u: to - from + 1 };
}

function hasAny(row, keys) {
  return keys.some((k) => str(obj(row)[k]) !== "");
}

// Woran eine benutzte Zeile zu erkennen ist (Geheimnisse zählen zusätzlich, siehe unten).
// lib/starter-commit.js benutzt dieselbe Liste — geprüft und geschrieben wird dieselbe Zeilenmenge.
const USED = {
  kontakt: ["name", "email", "telefon"],
  standort: ["name", "strasse", "plz", "ort", "zugang", "arbeitsplaetze"],
  internet: ["provider", "anschluss", "bandbreite", "oeffentliche_ip", "kundennummer"],
  lan: ["netz", "gateway", "dns", "dhcp", "domaene"],
  vlan: ["vlan_id", "name", "netz", "zweck"],
  wlan: ["ssid", "vlan"],
  zugang: ["adresse", "benutzer"],
  schrank: ["name", "height_u"],
  geraet: ["name", "modell", "ip", "he"],
};

// Ein Schrank-/Standort-Verweis: "" = keiner, sonst Index in die Liste.
function indexValue(raw) {
  const s = str(raw);
  if (s === "") return null;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}

// Standort eines Schranks: ohne Angabe der einzige benutzte Standort, sonst null.
function rackStandortIndex(schrank, standorte) {
  const si = indexValue(obj(schrank).standortIndex);
  if (si !== null) return si;
  const used = list(standorte).map((s) => hasAny(s, USED.standort));
  return used.filter(Boolean).length === 1 ? used.indexOf(true) : null;
}

function validateDraft(payload, secrets) {
  const p = obj(payload);
  const sec = obj(secrets);
  const errors = [];
  const warnings = [];
  const err = (path, message) => errors.push({ path, message });
  const warn = (path, message) => warnings.push({ path, message });
  const counts = { kontakte: 0, standorte: 0, vlans: 0, wlans: 0, zugaenge: 0, schraenke: 0, geraete: 0, monitore: 0 };

  // Formatprüfung über field-validate; leer ist immer erlaubt.
  const checkField = (path, kind, raw, label) => {
    if (str(raw) === "") return;
    const r = fieldValidate.validateField(kind, raw);
    if (!r.ok) err(path, `${label}: ${r.error}`);
  };
  const checkEmail = (path, raw) => {
    const email = str(raw);
    if (email && !EMAIL_RE.test(email)) err(path, `„${email}“ ist keine E-Mail-Adresse.`);
  };

  // --- Kunde
  const kunde = obj(p.kunde);
  if (!str(kunde.name)) err("kunde.name", "Der Firmenname fehlt.");
  checkEmail("kunde.email", kunde.email);

  // --- Ansprechpartner
  list(p.kontakte).forEach((raw, i) => {
    const k = obj(raw);
    if (!hasAny(k, USED.kontakt)) return;
    counts.kontakte++;
    if (!str(k.name)) err(`kontakte.${i}.name`, "Name fehlt.");
    checkEmail(`kontakte.${i}.email`, k.email);
  });

  // --- Standorte
  const standorte = list(p.standorte);
  const standortUsed = standorte.map((raw) => hasAny(raw, USED.standort));
  standorte.forEach((raw, i) => {
    if (!standortUsed[i]) return;
    const s = obj(raw);
    counts.standorte++;
    if (!str(s.name)) err(`standorte.${i}.name`, "Bezeichnung fehlt.");
    const ap = str(s.arbeitsplaetze);
    if (ap && !/^\d{1,5}$/.test(ap)) err(`standorte.${i}.arbeitsplaetze`, "Arbeitsplätze: bitte eine ganze Zahl.");
  });
  const validStandort = (idx) => Number.isInteger(idx) && idx >= 0 && idx < standorte.length && standortUsed[idx];

  // --- Netzwerk je Standort
  const vlanSeen = new Map();
  list(p.netzwerk).forEach((raw, i) => {
    const n = obj(raw);
    const internet = obj(n.internet);
    const lan = obj(n.lan);
    const vlans = list(n.vlans);
    const wlans = list(n.wlans);
    const used = hasAny(internet, USED.internet)
      || hasAny(lan, USED.lan)
      || vlans.some((v) => hasAny(v, USED.vlan))
      || wlans.some((w, j) => hasAny(w, USED.wlan) || str(sec[`netzwerk.${i}.wlans.${j}.passwort`]));
    if (!used) return;
    if (!validStandort(indexValue(n.standortIndex))) err(`netzwerk.${i}.standortIndex`, "Dieses Netzwerk gehört zu keinem Standort.");
    // Anschluss, Bandbreite und Kundennummer landen im Provider-Eintrag — ohne Provider gingen sie verloren.
    if (!str(internet.provider) && hasAny(internet, ["anschluss", "bandbreite", "kundennummer"])) {
      warn(`netzwerk.${i}.internet.provider`, "Ohne Provider werden Anschluss, Bandbreite und Kundennummer nicht gespeichert.");
    }

    // „dynamisch“ ist eine Angabe, keine Adresse — gespeichert wird dann nichts.
    if (!/^dynamisch$/i.test(str(internet.oeffentliche_ip))) {
      checkField(`netzwerk.${i}.internet.oeffentliche_ip`, "ipList", internet.oeffentliche_ip, "Öffentliche IP");
    }
    checkField(`netzwerk.${i}.lan.netz`, "cidrList", lan.netz, "Netz");
    checkField(`netzwerk.${i}.lan.gateway`, "ip", lan.gateway, "Gateway");
    checkField(`netzwerk.${i}.lan.dns`, "hostList", lan.dns, "DNS");

    vlans.forEach((rawV, j) => {
      const v = obj(rawV);
      if (!hasAny(v, USED.vlan)) return;
      counts.vlans++;
      const path = `netzwerk.${i}.vlans.${j}`;
      const r = fieldValidate.validateField("vlanId", v.vlan_id);
      if (!r.ok) return err(`${path}.vlan_id`, r.error);
      if (vlanSeen.has(r.value)) err(`${path}.vlan_id`, `VLAN ${r.value} ist schon eingetragen (VLANs gelten für den ganzen Kunden).`);
      else vlanSeen.set(r.value, path);
      if (str(v.netz) && !fieldValidate.validateField("cidrList", v.netz).ok) {
        warn(`${path}.netz`, `VLAN-Netz „${str(v.netz)}“ ist nicht im Format 192.168.20.0/24 — es wird als Text übernommen.`);
      }
    });

    wlans.forEach((rawW, j) => {
      const w = obj(rawW);
      const pw = str(sec[`netzwerk.${i}.wlans.${j}.passwort`]);
      if (!hasAny(w, USED.wlan) && !pw) return;
      counts.wlans++;
      if (!str(w.ssid)) err(`netzwerk.${i}.wlans.${j}.ssid`, "SSID fehlt.");
    });
  });

  // Das WLAN-Feld „VLAN“ hat in der Tabelle wlans keine Spalte — gespeichert wird es beim passenden
  // VLAN des Entwurfs („WLAN <SSID>“ in dessen Bemerkung). Ohne passendes VLAN ginge es verloren.
  list(p.netzwerk).forEach((raw, i) => {
    list(obj(raw).wlans).forEach((rawW, j) => {
      const w = obj(rawW);
      const vlan = str(w.vlan);
      if (!vlan || !str(w.ssid)) return;
      const r = fieldValidate.validateField("vlanId", vlan);
      if (!r.ok || !vlanSeen.has(r.value)) {
        warn(`netzwerk.${i}.wlans.${j}.vlan`, `VLAN „${vlan}“ steht nicht in der VLAN-Liste — die Zuordnung wird nicht gespeichert.`);
      }
    });
  });

  // --- Zugangsdaten (eine Zeile mit nur „Wofür“ ist eine unbenutzte Vorschlagszeile)
  list(p.zugaenge).forEach((raw, i) => {
    const z = obj(raw);
    if (!hasAny(z, USED.zugang) && !str(sec[`zugaenge.${i}.passwort`])) return;
    counts.zugaenge++;
    if (!str(z.wofuer)) err(`zugaenge.${i}.wofuer`, "Wofür fehlt.");
  });

  // --- Schränke
  const schraenke = list(p.schraenke);
  const rackHeights = schraenke.map((raw, i) => {
    const s = obj(raw);
    if (!hasAny(s, USED.schrank)) return null;
    counts.schraenke++;
    if (!str(s.name)) err(`schraenke.${i}.name`, "Name fehlt.");
    // Ohne Angabe gehört der Schrank zum einzigen Standort, sofern es genau einen gibt.
    if (!validStandort(rackStandortIndex(s, standorte))) err(`schraenke.${i}.standortIndex`, "Standort fehlt — lege zuerst einen Standort an.");
    const h = str(s.height_u);
    if (!/^\d{1,3}$/.test(h) || Number(h) < 1 || Number(h) > MAX_RACK_U) {
      err(`schraenke.${i}.height_u`, `Höheneinheiten: ganze Zahl von 1 bis ${MAX_RACK_U}.`);
      return null;
    }
    return Number(h);
  });

  // --- Geräte
  const ipSeen = new Map();
  const occupied = new Map(); // Schrankindex → [{from, to, name}]
  list(p.geraete).forEach((raw, i) => {
    const g = obj(raw);
    if (!hasAny(g, USED.geraet)) return;
    counts.geraete++;
    const path = `geraete.${i}`;
    if (!str(g.name)) err(`${path}.name`, "Name fehlt.");
    if (str(g.typ) && !DEVICE_TYPES.has(str(g.typ))) err(`${path}.typ`, `Unbekannter Gerätetyp „${str(g.typ)}“.`);
    if (str(g.ip)) {
      const r = fieldValidate.validateField("ipList", g.ip);
      if (!r.ok) err(`${path}.ip`, `IP: ${r.error}`);
      else if (r.value !== "DHCP") {
        for (const ip of r.value.split(", ")) {
          if (ipSeen.has(ip)) warn(`${path}.ip`, `IP ${ip} ist auch bei „${ipSeen.get(ip)}“ eingetragen.`);
          else ipSeen.set(ip, str(g.name) || `Gerät ${i + 1}`);
        }
      }
    }
    const ri = indexValue(g.schrankIndex);
    if (ri === null) {
      if (str(g.he)) warn(`${path}.he`, "HE ohne Schrank wird ignoriert.");
      return;
    }
    if (!Number.isInteger(ri) || ri >= schraenke.length || !hasAny(schraenke[ri], USED.schrank)) {
      return err(`${path}.schrankIndex`, "Diesen Schrank gibt es im Entwurf nicht.");
    }
    const he = parseHe(g.he);
    if (!he) return err(`${path}.he`, str(g.he) ? `„${str(g.he)}“ ist keine Höheneinheit (z. B. 10–14 oder 7).` : "HE fehlt — im Schrank braucht das Gerät eine Position.");
    const from = he.position_u;
    const to = he.position_u + he.height_u - 1;
    const rackH = rackHeights[ri];
    if (rackH && to > rackH) return err(`${path}.he`, `HE ${from}–${to} ragt aus dem Schrank (${rackH} HE).`);
    const taken = occupied.get(ri) || [];
    const hit = taken.find((t) => from <= t.to && t.from <= to);
    if (hit) return err(`${path}.he`, `HE ${from === to ? from : `${from}–${to}`} überschneidet sich mit „${hit.name}“.`);
    taken.push({ from, to, name: str(g.name) || `Gerät ${i + 1}` });
    occupied.set(ri, taken);
  });

  // --- Vertrag & Dienste: Monitore = Website + Mail-Domain, sofern angegeben
  const vertrag = obj(p.vertrag);
  if (str(vertrag.vertrag) === "stundenpaket" && !(Number(vertrag.stunden) > 0)) {
    err("vertrag.stunden", "Stundenpaket braucht die Zahl der enthaltenen Stunden.");
  }
  if (vertrag.monitore === true) {
    if (str(kunde.website)) counts.monitore++;
    if (/@[^\s@]+\.[^\s@]+$/.test(str(kunde.email))) counts.monitore++;
  }

  return { errors, warnings, counts };
}

module.exports = { validateDraft, parseHe, USED, hasAny, indexValue, rackStandortIndex, str, list, obj };
