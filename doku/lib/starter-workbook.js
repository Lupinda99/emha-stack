// Kunden-Starter: Excel-Mappe in den Entwurf übernehmen (Plan 2026-11-20-kunden-starter, Task 9).
//
// Reine Abbildung ohne DB und ohne ExcelJS: nimmt das Ergebnis von parseWorkbook (bulk-import.js)
// und ergänzt den payload des Entwurfs. Es wird nie überschrieben, nur ergänzt:
//   - Geräte (Blatt „Geräte“)         → payload.geraete, angehängt; gleicher Name + IP wird übersprungen
//   - Zugänge (Blatt „Zugangsdaten“)  → payload.zugaenge; eine vorgeschlagene, noch leere Zeile
//                                        (gleiches „Wofür“) wird gefüllt, sonst angehängt
//   - Netzkopf des Geräteblatts       → payload.netzwerk[<Standort 0>].lan / .internet, nur leere Felder;
//                                        Domänen-Admin (+ Passwort) → Zugangszeile „Domänen-Admin“
// Passwörter stehen in den neuen Zeilen unter `passwort`; routes/starter-drafts.js (normalize) verlegt sie
// in den verschlüsselten Teil und entfernt sie aus dem payload. Blätter, die der Starter nicht abfragt
// (Benutzer, Provider, Lizenzen), kommen mit Grund in `skippedSheets`.
"use strict";

const { DEVICE_TYPE_OPTIONS } = require("../public/starter-fields");

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const same = (a, b) => str(a).toLowerCase() === str(b).toLowerCase();

// Felder der vier Datentypen, wie bulk-import.js sie kennt: nur zum richtigen Zuordnen der Blätter
// (ein Benutzerblatt hat Benutzer + Passwort und würde sonst als Zugänge gelesen).
const TARGET_FIELDS = {
  "general-devices": ["name", "ip_adresse", "geraetetyp", "standort", "mac_adresse", "username", "passwort", "os", "bemerkungen"],
  users: ["benutzer", "passwort", "email", "geraet", "sonstiges"],
  providers: ["anwendung", "portal", "benutzer", "passwort", "bemerkung", "kundennummer"],
  "access-credentials": ["anwendung", "portal", "benutzer", "passwort", "bemerkung", "kundennummer"],
  licenses: ["produkt", "lizenz", "ablaufdatum", "sonstiges", "installiert_auf", "bemerkung_user_passwort"],
};
const USED = new Set(["general-devices", "access-credentials"]);
const IGNORED_REASON = "wird im Kunden-Starter nicht abgefragt";

// Gerätetyp aus der Mappe → Typ der Feldliste. Unbekanntes wird „Sonstiges“, nichts geht verloren.
const TYPE_HINTS = [
  [/firewall/, "firewall"],
  [/router/, "router"],
  [/switch/, "switch"],
  [/patch/, "patchpanel"],
  [/\b(usv|ups)\b/, "ups"],
  [/\bnas\b/, "nas"],
  [/drucker|printer|plotter/, "drucker"],
  [/server|hyper-?v|vmware|host/, "server"],
];
function starterType(raw) {
  const t = str(raw).toLowerCase();
  if (!t) return "sonstiges";
  const exact = DEVICE_TYPE_OPTIONS.find((o) => o.value === t || o.label.toLowerCase() === t);
  if (exact) return exact.value;
  const hit = TYPE_HINTS.find(([re]) => re.test(t));
  return hit ? hit[1] : "sonstiges";
}

function ensureNetwork(payload) {
  if (!Array.isArray(payload.netzwerk)) payload.netzwerk = [];
  let net = payload.netzwerk.find((n) => n && Number(n.standortIndex) === 0) || payload.netzwerk[0];
  if (!net) {
    net = { standortIndex: 0 };
    payload.netzwerk.push(net);
  }
  net.internet = obj(net.internet);
  net.lan = obj(net.lan);
  return net;
}

function fillEmpty(target, key, value) {
  if (!str(value) || str(target[key])) return false;
  target[key] = str(value);
  return true;
}

// Ergänzt `payload` (wird verändert). `stored` = bereits gespeicherte Geheimnisse (Pfad → Wert),
// damit eine vorgeschlagene Zeile mit Passwort nicht überschrieben wird. `allowSecrets` = Nutzer darf
// Passwörter ablegen (doku.secrets-edit); sonst werden sie nicht übernommen und gezählt.
function applyWorkbook(parsed, payload, stored, { allowSecrets = true } = {}) {
  const added = { geraete: 0, zugaenge: 0, netzwerk: 0, passwoerterOhneRecht: 0 };
  const sections = list(parsed && parsed.sections);
  const skippedSheets = list(parsed && parsed.skippedSheets).map((s) => ({ sheet: s.sheet, reason: s.reason }));
  for (const s of sections) if (!USED.has(s.key)) skippedSheets.push({ sheet: s.sheet, reason: IGNORED_REASON });

  const devices = sections.find((s) => s.key === "general-devices");
  if (devices) {
    if (!Array.isArray(payload.geraete)) payload.geraete = [];
    for (const r of devices.rows) {
      const name = str(r.name);
      const ip = str(r.ip_adresse);
      if (!name && !ip) continue;
      if (payload.geraete.some((g) => same(obj(g).name, name) && same(obj(g).ip, ip))) continue;
      payload.geraete.push({ name: name || ip, typ: starterType(r.geraetetyp), modell: "", ip, schrankIndex: "", he: "" });
      added.geraete += 1;
    }
  }

  if (!Array.isArray(payload.zugaenge)) payload.zugaenge = [];
  const secretOf = (index) => str(stored[`zugaenge.${index}.passwort`]);
  // Eine Zugangszeile ergänzen: vorgeschlagene Zeile mit gleichem „Wofür“ füllen, sonst anhängen.
  function addCredential({ wofuer, adresse, benutzer, passwort }) {
    // Dieselbe Zeile (Wofür + Adresse + Benutzer) schon im Entwurf: nicht doppelt anhängen.
    if ((str(adresse) || str(benutzer)) && payload.zugaenge.some((z) => same(obj(z).wofuer, wofuer) && same(obj(z).adresse, adresse) && same(obj(z).benutzer, benutzer))) return;
    const pw = allowSecrets ? str(passwort) : "";
    if (str(passwort) && !allowSecrets) added.passwoerterOhneRecht += 1;
    // Nur eine noch leere Zeile wird gefüllt — eine schon ausgefüllte bleibt, die Mappenzeile wird angehängt.
    const index = payload.zugaenge.findIndex((z, i) => same(obj(z).wofuer, wofuer) && !str(obj(z).adresse) && !str(obj(z).benutzer) && !str(obj(z).passwort) && !secretOf(i));
    if (index >= 0) {
      const row = payload.zugaenge[index];
      const changed = [fillEmpty(row, "adresse", adresse), fillEmpty(row, "benutzer", benutzer)];
      if (pw && !str(row.passwort) && !secretOf(index)) {
        row.passwort = pw;
        changed.push(true);
      }
      if (changed.some(Boolean)) added.zugaenge += 1;
      return;
    }
    const row = { wofuer: str(wofuer), adresse: str(adresse), benutzer: str(benutzer) };
    if (pw) row.passwort = pw;
    payload.zugaenge.push(row);
    added.zugaenge += 1;
  }

  const overview = obj(parsed && parsed.overview);
  if (str(overview.domaenen_admin) || str(overview.domaenen_admin_passwort)) {
    addCredential({ wofuer: "Domänen-Admin", benutzer: overview.domaenen_admin, passwort: overview.domaenen_admin_passwort });
  }

  const access = sections.find((s) => s.key === "access-credentials");
  if (access) {
    for (const r of access.rows) {
      if (!str(r.anwendung) && !str(r.portal) && !str(r.benutzer)) continue;
      const wofuer = str(r.anwendung) || str(r.portal);
      addCredential({ wofuer, adresse: r.portal, benutzer: r.benutzer, passwort: r.passwort });
    }
  }

  const lanMap = { ip_adressbereich: "netz", gateway: "gateway", dns: "dns", dhcp_bereich: "dhcp", domaene: "domaene" };
  const wantsNetwork = Object.keys(lanMap).some((k) => str(overview[k])) || str(overview.oeffentliche_ip);
  if (wantsNetwork) {
    const net = ensureNetwork(payload);
    for (const [from, to] of Object.entries(lanMap)) if (fillEmpty(net.lan, to, overview[from])) added.netzwerk += 1;
    if (fillEmpty(net.internet, "oeffentliche_ip", overview.oeffentliche_ip)) added.netzwerk += 1;
  }

  return { added, skippedSheets };
}

module.exports = { applyWorkbook, starterType, TARGET_FIELDS };
