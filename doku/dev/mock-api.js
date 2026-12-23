#!/usr/bin/env node
// Lokale Attrappe von doku für die Oberflächenprüfung OHNE Datenbank (Übersicht-Runde 2026-09-22).
// doku braucht Postgres, lokal gibt es keins — die echte Entwicklungsinstanz läuft auf dem VPS
// (scripts/dev/doku-dev-up.sh). Für reine Layout-/Theme-Prüfungen reicht diese Attrappe: sie
// liefert public/ genau so aus wie server.js (index.html mit ?v=, no-cache) und beantwortet die
// /api-Aufrufe der Oberfläche mit festen, erfundenen Demo-Daten. Keine echten Kundendaten.
//
//   node doku/dev/mock-api.js --port 3421
//   node scripts/dev/dev-proxy.js --app doku --upstream 3421 --port 8421
//   → http://localhost:8421
//
// Schreibende Aufrufe antworten mit 200 und ändern nichts. Unbekannte GET-Pfade bekommen eine
// „leere Obermenge" ({items:[], results:[], …}), damit Nebenbereiche nicht mit einem Fehler
// abbrechen. Läuft nie im Stack und landet in keinem Image (Dockerfile kopiert dev/ nicht).
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { computeAssetVersion, versionAssetUrls } = require("../lib/asset-version");

const args = process.argv.slice(2);
const PORT = Number(args[args.indexOf("--port") + 1] || 3421);
const PUBLIC = path.join(__dirname, "..", "public");
const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".ps1": "text/plain" };

const customers = [
  { id: 1, name: "Musterbau GmbH", number: "K-10021", notes: "Bauunternehmen, 3 Standorte, Serverraum im EG, Wartungsvertrag seit 2021 — Ansprechpartner Herr Beispiel, Durchwahl 12", central_id: "c-musterbau", active: true, rack_count: 2 },
  { id: 2, name: "Zahnarztpraxis Dr. Beispiel", number: "K-10034", notes: "Praxis mit 8 Arbeitsplätzen", central_id: "c-zahnarzt", active: true, rack_count: 1 },
  { id: 3, name: "Steuerkanzlei Demo & Partner", number: "K-10040", notes: "", central_id: "c-stb", active: true, rack_count: 0 },
  { id: 4, name: "Autohaus Fiktiv KG", number: "K-10052", notes: "Werkstatt und Verkauf", central_id: "c-autohaus", active: true, rack_count: 3 },
];
const risks = [
  { id: 1, devicesTotal: 40, agentsTotal: 12, agentsOffline: 1, openAlerts: 2, expiring: 1, pendingSuggestions: 0, lastActivityAt: new Date(Date.now() - 3 * 3600e3).toISOString() },
  { id: 2, devicesTotal: 9, agentsTotal: 8, agentsOffline: 0, openAlerts: 0, expiring: 0, pendingSuggestions: 0, lastActivityAt: new Date(Date.now() - 2 * 86400e3).toISOString() },
  { id: 3, devicesTotal: 14, agentsTotal: 0, agentsOffline: 0, openAlerts: 0, expiring: 2, pendingSuggestions: 3, lastActivityAt: null },
  { id: 4, devicesTotal: 0, agentsTotal: 0, agentsOffline: 0, openAlerts: 1, expiring: 0, pendingSuggestions: 0, lastActivityAt: new Date(Date.now() - 20 * 86400e3).toISOString() },
];
const locations = [
  { id: 11, name: "Hauptsitz Ulm", notes: "", rack_count: 1 },
  { id: 12, name: "Lager Neu-Ulm", notes: "", rack_count: 1 },
];
const racks = [
  { id: 21, name: "Serverschrank EG", height_u: 42, device_count: 7, used_u: 18, location_id: 11 },
  { id: 22, name: "Verteiler Lager", height_u: 12, device_count: 3, used_u: 5, location_id: 12 },
];
const generalDevices = [
  { id: 31, name: "DC01", ip_adresse: "10.30.0.10", geraetetyp: "Server", location_id: 11, os: "Windows Server 2022", tags: ["kritisch"], passwort: "" },
  { id: 32, name: "FW-UTM", ip_adresse: "10.30.0.1", geraetetyp: "Firewall", location_id: 11, tags: [] },
  { id: 33, name: "SW-CORE", ip_adresse: "10.30.0.2", geraetetyp: "Switch", location_id: 11, tags: [] },
  { id: 34, name: "PC-Buero-01", ip_adresse: "10.30.0.51", geraetetyp: "Client", location_id: 11, tags: ["buero"] },
  { id: 35, name: "PC-Lager-01", ip_adresse: "10.31.0.51", geraetetyp: "Client", location_id: 12, tags: [] },
  { id: 36, name: "NAS-Backup", ip_adresse: "10.30.0.20", geraetetyp: "NAS", location_id: 11, tags: ["backup"] },
];
const itUsers = [
  { id: 41, benutzer: "mmustermann", email: "m.mustermann@musterbau.example", sonstiges: "", linked_general_device_id: "34", tags: [] },
  { id: 42, benutzer: "Erika Beispiel", email: "e.beispiel@musterbau.example", sonstiges: "", linked_general_device_id: "", tags: [] },
];
const overview = {
  oeffentliche_ip: "203.0.113.24", ip_adressbereich: "10.30.0.0/24", dhcp_bereich: "10.30.0.100–200", dns: "10.30.0.10", gateway: "10.30.0.1",
  domaene: "musterbau.local", domaenen_admin: "administrator", domaenen_admin_passwort: "", telefonanlage: "3CX (Cloud)", mailsystem: "Microsoft 365",
  azure_connect: "ja", backup: "Veeam auf NAS-Backup", managed_service: "Wartungsvertrag Gold", cloud_bundle: "",
};

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function customerById(id) {
  return customers.find((c) => String(c.id) === String(id));
}

function apiGet(p, q) {
  let m;
  if (p === "/api/me") return { isAdmin: true, canWrite: true, canViewSecrets: true, permissions: ["doku.secrets", "doku.write", "doku.admin", "rmm.view", "rmm.notifications.edit"], user: { name: "Max Mustermann" } };
  if (p === "/api/customers") return { customers };
  if (p === "/api/customer-risks") return { risks };
  if (p === "/api/customer-completeness") return { items: [{ customer_id: 1, score: 72 }, { customer_id: 2, score: 45 }, { customer_id: 3, score: 18 }, { customer_id: 4, score: 90 }] };
  if ((m = /^\/api\/customers\/by-central\/(.+)$/.exec(p))) {
    const c = customers.find((x) => x.central_id === decodeURIComponent(m[1]));
    return c ? { customer: c } : [404, { error: "nicht gefunden" }];
  }
  if ((m = /^\/api\/customers\/(\d+)$/.exec(p))) {
    const c = customerById(m[1]);
    if (!c) return [404, { error: "Kunde nicht gefunden" }];
    return { customer: c, racks: c.id === 1 ? racks : [], locations: c.id === 1 ? locations : [{ id: 90 + c.id, name: "Hauptstandort", rack_count: 0 }] };
  }
  if ((m = /^\/api\/customers\/(\d+)\/dashboard$/.exec(p))) {
    const c = customerById(m[1]);
    return {
      customer: c,
      locations: locations.map((l) => ({ ...l, device_count: 3, rack_device_count: 2, wlan_count: 1, overview_filled: true })),
      counts: { devices: 6, locations: 2, racks: 2, assets: 4, documents: 5, users: 2, linked_users: 1, licenses: 3, rack_devices: 10, devices_without_location: 0, pending_suggestions: 0, open_alerts: 2, worst_alert: "warning" },
      deviceTypes: [{ typ: "Client", n: 2 }, { typ: "Server", n: 1 }, { typ: "Firewall", n: 1 }, { typ: "Switch", n: 1 }, { typ: "NAS", n: 1 }],
      expiring: {
        days: 90, total: 2, overdue: 0, licensesSoon: 1,
        items: [
          { kind: "asset", id: 21, typeName: "Domain", title: "musterbau.example", field: "Läuft ab am", daysLeft: 12, url: `/kunden/${c.id}/assets/21` },
          { kind: "license", id: 61, typeName: "Lizenz", title: "Microsoft 365 Business", field: "Ablaufdatum", daysLeft: 21, url: `/kunden/${c.id}/it-doku?tab=licenses` },
        ],
      },
      recent: [{ entity_type: "general_device", entity_name: "DC01", action: "update", created_at: new Date().toISOString(), actor: "Max Mustermann" }],
      topTags: [{ name: "kritisch", n: 1 }],
    };
  }
  if ((m = /^\/api\/customers\/(\d+)\/general-devices$/.exec(p))) return { items: generalDevices };
  if ((m = /^\/api\/customers\/(\d+)\/general-devices-list$/.exec(p))) return { items: generalDevices.map(({ id, name }) => ({ id, name })) };
  if ((m = /^\/api\/customers\/(\d+)\/users$/.exec(p))) return { items: itUsers };
  if ((m = /^\/api\/customers\/(\d+)\/access-credentials$/.exec(p)))
    return { items: [{ id: 51, name: "Telekom Kundencenter", kategorie: "portal", benutzername: "musterbau", url: "https://example.test", passwort: "" }] };
  if ((m = /^\/api\/customers\/(\d+)\/licenses$/.exec(p))) return { items: [{ id: 61, produkt: "Microsoft 365 Business", anzahl: "12", ablaufdatum: "2026-10-13" }] };
  if ((m = /^\/api\/customers\/(\d+)\/vlans$/.exec(p)))
    return { items: [{ id: 71, vlan_id: 10, name: "Server" }, { id: 72, vlan_id: 20, name: "Clients" }, { id: 73, vlan_id: 99, name: "Gäste", bemerkung: "nur Internet" }] };
  if ((m = /^\/api\/customers\/(\d+)\/rack-devices$/.exec(p))) return { items: [] };
  if ((m = /^\/api\/customers\/(\d+)\/locations$/.exec(p))) return { locations };
  if ((m = /^\/api\/customers\/(\d+)\/tags$/.exec(p))) return { tags: ["kritisch", "buero", "backup"] };
  if ((m = /^\/api\/customers\/(\d+)\/domains$/.exec(p))) return { domains: ["musterbau.local"] };
  if ((m = /^\/api\/customers\/(\d+)\/trash$/.exec(p))) return [];
  if ((m = /^\/api\/customers\/(\d+)\/completeness$/.exec(p)))
    return { score: 72, checks: [{ key: "net", label: "Netzwerk-Übersicht", ok: true }, { key: "wlan", label: "WLAN", ok: false, hint: "WLAN fehlt am Lager" }] };
  if ((m = /^\/api\/customers\/(\d+)\/documents$/.exec(p)))
    return {
      items: [
        { id: 81, title: "Backup-Konzept", folder: "Konzepte", tags: [], version: 3, updated_at: new Date().toISOString(), updated_by: "Max Mustermann", pinned: false },
        { id: 82, title: "Offboarding Erika Beispiel", folder: "Onboarding und Offboarding", tags: ["offboarding"], version: 1, updated_at: new Date().toISOString(), pinned: false },
      ],
      folders: [
        { path: "Konzepte", name: "Konzepte", depth: 0, total: 1 },
        { path: "Onboarding und Offboarding", name: "Onboarding und Offboarding", depth: 0, total: 1 },
      ],
      tags: [],
      deletedCount: 0,
      total: 2,
    };
  if ((m = /^\/api\/customers\/(\d+)\/assets$/.exec(p))) return { items: [], types: [], tags: [], deletedCount: 0 };
  if ((m = /^\/api\/locations\/(\d+)\/network-overview$/.exec(p))) return { overview };
  if ((m = /^\/api\/locations\/(\d+)\/wlans$/.exec(p))) return { items: [{ id: 91, ssid: "Musterbau-Intern", verschluesselung: "WPA3", passwort: "", has_secret: true }] };
  if ((m = /^\/api\/locations\/(\d+)\/ip-plan$/.exec(p)))
    return { plan: { ok: true, network: "10.30.0.0/24", total: 254, used: 6, free: 248, ranges: [], rows: [] } };
  if (p === "/api/ablauf") {
    // Kunde 1 hat etwas in 30 Tagen, die anderen nur Späteres. Gefiltert wie der Server: bis ?days.
    const days = Number(q.get("days") || 90);
    const all = q.get("customerId") === "1" ? [{ daysLeft: 12, title: "Zertifikat" }, { daysLeft: 70, title: "Domain" }] : [{ daysLeft: 70, title: "Domain" }];
    return { items: all.filter((i) => i.daysLeft <= days) };
  }
  if (p === "/api/rmm/overview")
    return { agents: { total: 5, online: 4, offline: 1, service_mode: 3, pending_reboot: 0, unlinked: 1 }, alerts: { warning: 2 }, checks: 4, groups: [] };
  if (p === "/api/rmm/alerts") return { items: [] };
  if (p === "/api/rmm/notification-rules") {
    // Alarmregeln (Welle 3b): ein zentraler Kanal, eine noch nicht übernommene Teams-Regel, E-Mail mit Gruppe, SMS.
    const base = { enabled: true, customer_id: null, customer_name: null, quiet_start: null, quiet_end: null, quiet_except_critical: true, repeat_minutes: 0, notify_resolved: true, target_host: "", has_token: false, settings_channel_id: null, settings_channel_name: null };
    return {
      items: [
        { ...base, id: 1, name: "Bereitschaft kritisch", min_severity: "critical", channel: "settings", recipients: "", settings_channel_id: "ch-teams", settings_channel_name: "Teams IT-Bereitschaft", repeat_minutes: 60 },
        { ...base, id: 2, name: "Alle Fehler per Mail", min_severity: "error", channel: "email", recipients: "bereitschaft@example.test, rmm-admin", quiet_start: 22, quiet_end: 7 },
        { ...base, id: 3, name: "Altregel Teams", min_severity: "error", channel: "teams", recipients: "", target_host: "flow.example.test" },
        { ...base, id: 4, name: "Notfall-SMS", min_severity: "critical", channel: "sms", recipients: "+491701234567", sms_today: 0, sms_cap_reached: false },
      ],
      channels: [
        { id: "ch-teams", name: "Teams IT-Bereitschaft", kind: "teams", kindLabel: "Microsoft Teams", hint: "flow.example.test", active: true },
        { id: "ch-ntfy", name: "Push Handy", kind: "ntfy", kindLabel: "ntfy (Push aufs Handy)", hint: "ntfy.example.test", active: true },
        { id: "ch-old", name: "Discord alt", kind: "discord", kindLabel: "Discord", hint: "discord.example.test", active: false },
      ],
      channelsError: "", mailConfigured: true, smsConfigured: false, smsDailyCap: 20,
    };
  }
  if (p === "/api/rmm/notification-log")
    return { items: [{ id: 1, kind: "opened", ok: true, skipped: false, detail: "Einstellungen › Kanäle", created_at: new Date().toISOString(), rule_name: "Bereitschaft kritisch", channel: "webhook", alert_title: "Festplatte voll", device_name: "DC01" }] };
  if (p === "/api/rmm/flags") return { flags: [] };
  if (p === "/api/search") return { results: [] };
  return { items: [], results: [], tags: [], locations: [], domains: [], risks: [], customers: [], folders: [], types: [] };
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    if (p.startsWith("/api/")) {
      // Passwort-Einzelabruf (secret-routes.js): erfundener Demo-Wert, nie echte Daten.
      if (req.method === "POST" && p.endsWith("/reveal")) return json(res, 200, { value: "demo-passwort" });
      if (req.method !== "GET") return json(res, 200, { ok: true });
      const out = apiGet(p, url.searchParams);
      return Array.isArray(out) && typeof out[0] === "number" ? json(res, out[0], out[1]) : json(res, 200, out);
    }
    const file = path.join(PUBLIC, path.normalize(p).replace(/^([.][.][\\/])+/, ""));
    if (p !== "/" && p !== "/index.html" && file.startsWith(PUBLIC) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      return res.end(fs.readFileSync(file));
    }
    // index.html wird bei jedem Aufruf neu gelesen, damit Änderungen ohne Neustart sichtbar sind.
    const html = versionAssetUrls(fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8"), computeAssetVersion(PUBLIC));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    res.end(html);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`doku-Attrappe auf http://127.0.0.1:${PORT}`));
