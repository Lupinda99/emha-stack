#!/usr/bin/env node
"use strict";

// Demo-Daten für doku — drei frei erfundene Kunden, damit eine frische Installation etwas zum
// Anschauen hat (Vorführung für Kaufinteressenten) statt einer leeren Kundenliste.
//
// Aufruf im Container: `docker compose exec doku node seed-demo.js`
//
// Drei Eigenschaften, auf die es hier ankommt:
//
//  1. IDEMPOTENT und fremdschonend. doku enthält in Produktion echte Kundendaten. Der Seed legt
//     ausschließlich Kunden an, die es unter diesem Namen noch nicht gibt, und rührt keinen
//     anderen Datensatz an — kein UPDATE, kein DELETE, nie. Zweiter Lauf: "bereits vorhanden".
//  2. Dieselben Schreibwege wie die App. Passwortspalten laufen durch encryptField() aus
//     crypto-fields.js, inklusive der AAD-Bindung an (Tabelle, Spalte, Kunde) — ein Seed-Wert
//     ist damit von einem über die Oberfläche eingetragenen nicht zu unterscheiden.
//  3. Keine neue Abhängigkeit und keine neue Migration: nur `pg` (steckt schon im Image) und
//     das bestehende Schema.
//  4. Zweite Stufe (seed-demo-rmm.js): RMM- und Betriebsdaten für genau die Kunden, die dieser Seed
//     selbst angelegt hat, je Kunde einmal (Marke im Prüfprotokoll). Einzelheiten und die Liste der
//     bewusst leer gelassenen Tabellen stehen dort.
//
// Alle Domains liegen unter `.example` (RFC 2606), alle Personen und Passwörter sind erfunden.

const { encryptField, fieldAad } = require("./crypto-fields");
// Nur für slugify() der Kundendokumente. documents.js hängt an keinem npm-Paket (nur an
// public/markdown.js), --dry-run und --help bleiben damit ohne node_modules lauffähig.
const documents = require("./documents");
// Prüfung der Asset-Werte und Normalisierung der Verknüpfungspaare — dieselben Funktionen, die
// auch die Routen benutzen. Damit fällt ein Tippfehler in den Demo-Daten beim Seed auf und nicht
// erst in der Oberfläche. assets.js hängt ebenfalls an keinem npm-Paket.
const assetsLib = require("./assets");
// RMM- und Betriebsdaten der Demo-Kunden (Agenten, Alarme, Jobs, Patches, M365 …). Lädt npm-Pakete
// erst im Schreiblauf, --dry-run und --help bleiben ohne node_modules lauffähig.
const rmmSeed = require("./seed-demo-rmm");

const nodeCrypto = require("crypto");

const ACTOR = "seed-demo";

// Scan-Token (Migration 062, Etikett → #/scan/<token>) je Demo-Gerät aus Kunde und Gerätename abgeleitet
// statt zufällig: nach einem Werks-Reset der Demo-Daten tragen dieselben Geräte wieder dieselben Tokens,
// ein gedrucktes Demo-Etikett bleibt also gültig. 16 Byte base64url = 22 Zeichen, das Muster der Spalte.
// Nur für Demo-Geräte; echte Geräte bekommen ihren Token zufällig von der Datenbank.
function demoScanToken(customerName, deviceName, kind) {
  return nodeCrypto.createHash("sha256").update(`demo-scan:${kind}:${customerName}:${deviceName}`).digest().subarray(0, 16).toString("base64url");
}

// Ablaufdaten der Demo-Assets liegen RELATIV zum Lauf, nicht als feste Zeichenkette wie die
// Lizenz-Ablaufdaten weiter unten. Grund: die Ablauf-Ansicht ist das, was ein Demo-Bestand
// vorführen soll — mit fest eingetragenen Daten wäre sie ein halbes Jahr nach dem Schreiben
// dieser Datei leer bzw. komplett rot. Ein Lauf ist damit nicht bitgleich zum nächsten; das ist
// hier gewollt und betrifft nur Demo-Kunden.
function datumInTagen(n) {
  return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
}

// Hardwarealter der Demo-Geräte (Paket rl-suche-bericht, Migration 073): je Gerätename ein fester Wert
// zwischen 0,5 und 7 Jahren zurück — gleicher Name, gleiche Streuung, damit ein zweiter Lauf nichts
// verschiebt und der Monatsbericht alle drei Gruppen (unter 3 / 3 bis 5 / über 5 Jahre) zeigt.
function demoAnschaffung(name, now = Date.now()) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tage = 183 + (h % (7 * 365 - 183));
  return new Date(now - tage * 86400000).toISOString().slice(0, 10);
}

// --- Die drei Demo-Kunden ---------------------------------------------------------------------
//
// Bewusst als reine Daten, nicht als Folge von Funktionsaufrufen: so kann `--dry-run` dieselbe
// Struktur auszählen, die der Schreiblauf später einfügt, ohne eine Datenbank zu brauchen (und
// genau das prüft auch der Unit-Test — die CI startet `node --test` ohne Postgres).

const MUSTERBAU = {
  name: "Musterbau GmbH",
  branche: "Bauunternehmen, Ulm",
  domain: "musterbau.example",
  notes:
    "Bauunternehmen mit Zentrale in Ulm und Bauhof in Neu-Ulm. Wartungsvertrag Basis (8x5). " +
    "Ansprechpartnerin IT: Anna Weber (Geschäftsführung).",
  locations: [
    {
      name: "Zentrale Ulm",
      notes: "Verwaltung, Kalkulation, Bauleitung. Technikraum im Untergeschoss.",
      overview: {
        ip_adressbereich: "10.10.0.0/24",
        gateway: "10.10.0.1",
        dhcp_bereich: "10.10.0.100 - 10.10.0.200",
        dns: "10.10.0.10, 10.10.0.11",
        oeffentliche_ip: "198.51.100.14",
        domaene: "musterbau.local",
        domaenen_admin: "MUSTERBAU\\admin.it",
        domaenen_admin_passwort: "Demo-2026!Musterbau",
        telefonanlage: "3CX v20 (VM auf HV-01)",
        telefonanlage_link: "https://tel.musterbau.example",
        mailsystem: "Microsoft 365 Exchange Online",
        azure_connect: "Entra Connect Sync auf SRV-DC01, alle 30 Minuten",
        backup: "Veeam B&R auf NAS-01, täglich 22:00, wöchentlich auf Wechselplatte",
        managed_service: "Wartungsvertrag Basis (8x5), Reaktion 4 h",
        cloud_bundle: "Microsoft 365 Business Premium",
      },
      wlans: [
        { ssid: "Musterbau-Intern", passwort: "Demo-2026!WLAN-Intern", verschluesselung: "WPA2" },
        { ssid: "Musterbau-Gast", passwort: "Demo-2026!WLAN-Gast", verschluesselung: "WPA2" },
      ],
    },
    {
      name: "Bauhof Neu-Ulm",
      notes: "Lager, Werkstatt, Polierbüro. Anbindung per VDSL, Replikation in die Zentrale.",
      overview: {
        ip_adressbereich: "10.11.0.0/24",
        gateway: "10.11.0.1",
        dhcp_bereich: "10.11.0.100 - 10.11.0.190",
        dns: "10.10.0.10",
        oeffentliche_ip: "198.51.100.37",
        domaene: "musterbau.local",
        domaenen_admin: "MUSTERBAU\\admin.it",
        domaenen_admin_passwort: "Demo-2026!Musterbau",
        telefonanlage: "Nebenstellen der 3CX in der Zentrale",
        mailsystem: "Microsoft 365 Exchange Online",
        backup: "Nächtliche Replikation in die Zentrale",
        managed_service: "Wartungsvertrag Basis (8x5)",
        cloud_bundle: "Microsoft 365 Business Premium",
      },
      wlans: [{ ssid: "Musterbau-Bauhof", passwort: "Demo-2026!WLAN-Bauhof", verschluesselung: "WPA2" }],
    },
  ],
  vlans: [
    { vlan_id: "10", name: "Büro", bemerkung: "Arbeitsplätze und Server, 10.10.0.0/24" },
    { vlan_id: "20", name: "VoIP", bemerkung: "Telefone und 3CX, eigenes DHCP auf der Firewall" },
    { vlan_id: "30", name: "Gast", bemerkung: "Gast-WLAN, nur Internet, kein Zugriff auf VLAN 10" },
  ],
  racks: [
    {
      name: "Serverschrank Technikraum",
      height_u: 24,
      location: "Zentrale Ulm",
      devices: [
        { name: "Patchpanel 24 Port", type: "patchpanel", position_u: 24, height_u: 1, port_count: 24 },
        {
          name: "Switch Core (48 Port PoE)",
          type: "switch",
          position_u: 22,
          height_u: 1,
          port_count: 48,
          sfp_port_count: 4,
          poe: true,
          power_source: "USV 3000VA, Ausgang 1",
        },
        { name: "Firewall FW-01", type: "firewall", position_u: 20, height_u: 1, port_count: 8, power_source: "USV 3000VA, Ausgang 1" },
        { name: "Server HV-01 (Hyper-V)", type: "server", position_u: 16, height_u: 2, port_count: 4, power_source: "USV 3000VA, Ausgang 2" },
        { name: "NAS-01 (Backup)", type: "server", position_u: 13, height_u: 2, port_count: 2, power_source: "USV 3000VA, Ausgang 2" },
        { name: "USV 3000VA", type: "ups", position_u: 1, height_u: 2, port_count: 1 },
      ],
      connections: [
        { a: ["Patchpanel 24 Port", 1], b: ["Switch Core (48 Port PoE)", 1], vlan: 10, cable_type: "Cat6a", speed: "1 Gbit/s", note: "Büro EG, Dose 1" },
        { a: ["Patchpanel 24 Port", 2], b: ["Switch Core (48 Port PoE)", 2], vlan: 20, cable_type: "Cat6a", speed: "1 Gbit/s", note: "Telefon Empfang" },
        { a: ["Patchpanel 24 Port", 3], b: ["Switch Core (48 Port PoE)", 3], vlan: 30, cable_type: "Cat6a", speed: "1 Gbit/s", note: "Access Point EG (Gast-SSID)" },
        { a: ["Switch Core (48 Port PoE)", 45], b: ["Server HV-01 (Hyper-V)", 1], vlan: 10, cable_type: "Cat6a", speed: "1 Gbit/s", note: "Management-NIC" },
        { a: ["Switch Core (48 Port PoE)", 46], b: ["NAS-01 (Backup)", 1], vlan: 10, cable_type: "Cat6a", speed: "1 Gbit/s", note: "Backup-Ziel" },
        {
          a: ["Switch Core (48 Port PoE)", 47],
          b: ["Firewall FW-01", 1],
          cable_type: "Cat6a",
          speed: "1 Gbit/s",
          trunk: true,
          tagged_vlans: "10,20,30",
          note: "Uplink zur Firewall, alle VLANs getaggt",
        },
      ],
    },
  ],
  devices: [
    { name: "SRV-DC01", ip: "10.10.0.10", typ: "Server", os: "Windows Server 2022", mac: "00:15:5D:0A:01:01", ort: "Zentrale Ulm", hersteller: "Microsoft (Hyper-V VM)", note: "Domänencontroller, DNS, DHCP, Entra Connect", user: "Administrator", pw: "Demo-2026!SrvDC01" },
    { name: "SRV-FILE01", ip: "10.10.0.11", typ: "Server", os: "Windows Server 2022", mac: "00:15:5D:0A:01:02", ort: "Zentrale Ulm", hersteller: "Microsoft (Hyper-V VM)", note: "Dateiserver, Freigaben Bau und Kalkulation", user: "Administrator", pw: "Demo-2026!SrvFile01" },
    { name: "HV-01", ip: "10.10.0.5", typ: "Server", os: "Windows Server 2022 (Hyper-V)", mac: "8C:16:45:0A:00:05", ort: "Zentrale Ulm", hersteller: "Lenovo ThinkSystem SR250", note: "Virtualisierungshost, 2 VMs (SRV-DC01, SRV-FILE01)", user: "Administrator", pw: "Demo-2026!HV01" },
    { name: "NAS-01", ip: "10.10.0.20", typ: "NAS", os: "Synology DSM 7.2", mac: "00:11:32:0A:00:14", ort: "Zentrale Ulm", hersteller: "Synology RS422+", note: "Backup-Ziel Veeam, 4x8 TB RAID 5", user: "dokuadmin", pw: "Demo-2026!Nas01" },
    { name: "FW-01", ip: "10.10.0.1", typ: "Firewall", os: "pfSense 2.7", mac: "F8:BC:12:0A:00:01", ort: "Zentrale Ulm", hersteller: "Dell OptiPlex (Appliance)", note: "Gateway, VPN-Einwahl Bauleitung, IPsec zum Bauhof", user: "admin", pw: "Demo-2026!Firewall" },
    { name: "SW-CORE-01", ip: "10.10.0.2", typ: "Switch", os: "IOS-XE 17.9", mac: "00:1A:A1:0A:00:02", ort: "Zentrale Ulm", hersteller: "Cisco Catalyst 1000-48P", note: "48 Port PoE, Uplink SFP zur Firewall", user: "admin", pw: "Demo-2026!SwCore" },
    { name: "SW-ACC-01", ip: "10.10.0.3", typ: "Switch", os: "IOS-XE 17.9", mac: "00:1A:A1:0A:00:03", ort: "Zentrale Ulm", hersteller: "Cisco Catalyst 1000-24P", note: "Etagenverteiler 1. OG", user: "admin", pw: "Demo-2026!SwAcc" },
    { name: "AP-EG-01", ip: "10.10.0.30", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:0A:00:1E", ort: "Zentrale Ulm", hersteller: "Ubiquiti U6 Pro", note: "Empfang und Besprechungsraum", user: "", pw: "" },
    { name: "AP-OG-01", ip: "10.10.0.31", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:0A:00:1F", ort: "Zentrale Ulm", hersteller: "Ubiquiti U6 Pro", note: "Bauleitung 1. OG", user: "", pw: "" },
    { name: "DRU-BUERO-01", ip: "10.10.0.40", typ: "Drucker", os: "", mac: "00:17:C8:0A:00:28", ort: "Zentrale Ulm", hersteller: "Kyocera TASKalfa 3554ci", note: "Multifunktion, Scan-to-Mail über Dienstkonto", user: "scanadmin", pw: "Demo-2026!Drucker" },
    { name: "DRU-PLAN-01", ip: "10.10.0.41", typ: "Drucker", os: "", mac: "3C:D9:2B:0A:00:29", ort: "Zentrale Ulm", hersteller: "HP DesignJet T650 (A0-Plotter)", note: "Planausgabe Bauleitung", user: "", pw: "" },
    { name: "TEL-ANLAGE", ip: "10.10.0.50", typ: "Telefonanlage", os: "3CX v20", mac: "00:15:5D:0A:00:32", ort: "Zentrale Ulm", hersteller: "Microsoft (Hyper-V VM)", note: "VM auf HV-01, SIP-Trunk sipgate", user: "admin", pw: "Demo-2026!Telefon" },
    { name: "PC-WEBER", ip: "10.10.0.101", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:0A:00:65", ort: "Zentrale Ulm", hersteller: "Lenovo ThinkCentre M70q", note: "Geschäftsführung", user: "", pw: "" },
    { name: "PC-VOGEL", ip: "10.10.0.102", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:0A:00:66", ort: "Zentrale Ulm", hersteller: "Lenovo ThinkCentre M70q", note: "Kalkulation, zwei Bildschirme", user: "", pw: "" },
    { name: "PC-KRUEGER", ip: "10.10.0.103", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:0A:00:67", ort: "Zentrale Ulm", hersteller: "Lenovo ThinkCentre M70q", note: "Buchhaltung, DATEV-Arbeitsplatz", user: "", pw: "" },
    { name: "PC-BAUER", ip: "10.10.0.104", typ: "PC", os: "Windows 11 Pro", mac: "F8:BC:12:0A:00:68", ort: "Zentrale Ulm", hersteller: "Dell OptiPlex 7010", note: "Bauleitung", user: "", pw: "" },
    { name: "NB-HOFFMANN", ip: "10.10.0.105", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:0A:00:69", ort: "Zentrale Ulm", hersteller: "Dell Latitude 5440", note: "Bauleitung, VPN-Zugang", user: "", pw: "", garantie: datumInTagen(15) },
    { name: "NB-SCHMITT", ip: "10.10.0.106", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:0A:00:6A", ort: "Zentrale Ulm", hersteller: "Dell Latitude 5440", note: "Bauleitung Außendienst, VPN-Zugang", user: "", pw: "", garantie: datumInTagen(60), garantieAlt: 200 },
    { name: "PC-EMPFANG", ip: "10.10.0.107", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:0A:00:6B", ort: "Zentrale Ulm", hersteller: "Lenovo ThinkCentre M70q", note: "Empfang, Telefonzentrale", user: "", pw: "" },
    { name: "ROUTER-BAUHOF", ip: "10.11.0.1", typ: "Router", os: "FRITZ!OS 7.57", mac: "34:31:C4:0B:00:01", ort: "Bauhof Neu-Ulm", hersteller: "AVM FRITZ!Box 7590", note: "VDSL 100/40, IPsec-Tunnel zur Zentrale", user: "fritzadmin", pw: "Demo-2026!Bauhof-Router" },
    { name: "SW-BAUHOF-01", ip: "10.11.0.2", typ: "Switch", os: "UniFi 8.0", mac: "78:8A:20:0B:00:02", ort: "Bauhof Neu-Ulm", hersteller: "Ubiquiti USW-24-PoE", note: "Werkstatt und Polierbüro", user: "admin", pw: "Demo-2026!SwBauhof" },
    { name: "AP-BAUHOF-01", ip: "10.11.0.30", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:0B:00:1E", ort: "Bauhof Neu-Ulm", hersteller: "Ubiquiti U6 Lite", note: "Halle, Außenantenne", user: "", pw: "" },
    { name: "DRU-BAUHOF-01", ip: "10.11.0.40", typ: "Drucker", os: "", mac: "00:17:C8:0B:00:28", ort: "Bauhof Neu-Ulm", hersteller: "Kyocera ECOSYS M2640", note: "Lieferscheine", user: "", pw: "" },
    { name: "PC-BAUHOF-01", ip: "10.11.0.101", typ: "PC", os: "Windows 11 Pro", mac: "F8:BC:12:0B:00:65", ort: "Bauhof Neu-Ulm", hersteller: "Dell OptiPlex 7010", note: "Bauhofleitung", user: "", pw: "" },
    { name: "NB-POLIER", ip: "10.11.0.102", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:0B:00:66", ort: "Bauhof Neu-Ulm", hersteller: "Dell Latitude 5440", note: "Polier, mobil auf Baustellen", user: "", pw: "" },
  ],
  users: [
    { benutzer: "Anna Weber", email: "a.weber@musterbau.example", geraet: "PC-WEBER", pw: "Demo-2026!Weber", sonstiges: "Geschäftsführung, Zugriff auf alle Freigaben" },
    { benutzer: "Jonas Vogel", email: "j.vogel@musterbau.example", geraet: "PC-VOGEL", pw: "Demo-2026!Vogel", sonstiges: "Kalkulation" },
    { benutzer: "Sabine Krüger", email: "s.krueger@musterbau.example", geraet: "PC-KRUEGER", pw: "Demo-2026!Krueger", sonstiges: "Buchhaltung, DATEV" },
    { benutzer: "Thomas Bauer", email: "t.bauer@musterbau.example", geraet: "PC-BAUER", pw: "Demo-2026!Bauer", sonstiges: "Bauleitung" },
    { benutzer: "Katrin Hoffmann", email: "k.hoffmann@musterbau.example", geraet: "NB-HOFFMANN", pw: "Demo-2026!Hoffmann", sonstiges: "Bauleitung, VPN-Zugang" },
    { benutzer: "Michael Schmitt", email: "m.schmitt@musterbau.example", geraet: "NB-SCHMITT", pw: "Demo-2026!Schmitt", sonstiges: "Bauleitung Außendienst, VPN-Zugang" },
    { benutzer: "Laura Fischer", email: "l.fischer@musterbau.example", geraet: "PC-EMPFANG", pw: "Demo-2026!Fischer", sonstiges: "Empfang, Telefonzentrale" },
    { benutzer: "Peter Neumann", email: "p.neumann@musterbau.example", geraet: "PC-BAUHOF-01", pw: "Demo-2026!Neumann", sonstiges: "Bauhofleitung" },
    { benutzer: "Stefan Lang", email: "s.lang@musterbau.example", geraet: "NB-POLIER", pw: "Demo-2026!Lang", sonstiges: "Polier" },
    { benutzer: "Nadine Brandt", email: "n.brandt@musterbau.example", geraet: "", pw: "Demo-2026!Brandt", sonstiges: "Personal, Gerät noch offen (Neueinstellung)" },
    { benutzer: "admin.it", email: "admin.it@musterbau.example", geraet: "", pw: "Demo-2026!Musterbau", sonstiges: "Dienstkonto Domänen-Administrator, nur für Wartung" },
    { benutzer: "scan.dienst", email: "scan@musterbau.example", geraet: "DRU-BUERO-01", pw: "Demo-2026!Scan", sonstiges: "Dienstkonto Scan-to-Mail am Multifunktionsgerät" },
  ],
  // Provider und Zugangsdaten landen beide in `access_credentials` (Migration 021), unterschieden
  // durch `kategorie`. Die Provider-Liste bleibt als eigene Liste stehen, weil sie in der Quelle
  // anders aussieht (Anbieter, Kundennummer) — die Abbildung auf die Zugangsfelder macht
  // seedCustomer() an genau einer Stelle. `kategorie` an einem Zugang ist optional, Vorgabe
  // "anwendung".
  providers: [
    { anbieter: "Telekom Deutschland (Internet Zentrale)", benutzername: "mb-zentrale@t-online.example", pw: "Demo-2026!Telekom", kundennummer: "MB-100-4711", link: "https://kundencenter.telekom.example", sonstiges: "VDSL 250/40, feste IP 198.51.100.14, Vertrag bis 31.08.2027" },
    { anbieter: "sipgate team (Telefonie)", benutzername: "musterbau-sip", pw: "Demo-2026!Sipgate", kundennummer: "SG-88213", link: "https://app.sipgate.example", sonstiges: "SIP-Trunk mit 8 Kanälen, Rufnummernblock 0731/xxxx" },
    { anbieter: "united-domains (Domain und Mail)", benutzername: "hostmaster@musterbau.example", pw: "Demo-2026!Domain", kundennummer: "UD-552019", link: "https://www.united-domains.example", sonstiges: "Domain musterbau.example, MX auf Microsoft 365" },
  ],
  credentials: [
    { anwendung: "Firewall FW-01 (pfSense)", portal: "https://10.10.0.1", benutzer: "admin", pw: "Demo-2026!Firewall", bemerkung: "Nur aus VLAN 10 erreichbar, Zwei-Faktor über TOTP" },
    { kategorie: "portal", anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@musterbau.example", pw: "Demo-2026!M365-Admin", bemerkung: "Globaler Administrator, MFA per App" },
    { anwendung: "FRITZ!Box Bauhof", portal: "http://10.11.0.1", benutzer: "fritzadmin", pw: "Demo-2026!Bauhof-Router", bemerkung: "Nur vor Ort oder über den IPsec-Tunnel erreichbar" },
    { anwendung: "Synology DSM (NAS-01)", portal: "https://10.10.0.20:5001", benutzer: "dokuadmin", pw: "Demo-2026!Nas01", bemerkung: "Backup-Ziel, kein Zugriff aus dem Internet" },
  ],
  licenses: [
    { produkt: "Microsoft 365 Business Premium", lizenz: "12 Plätze", ablaufdatum: "2027-03-31", installiert_auf: "alle Arbeitsplätze", sonstiges: "Jahresabo über Partner", bemerkung: "Verwaltung über das M365 Admin Center" },
    { produkt: "Windows Server 2022 Standard", lizenz: "2 Lizenzen (16 Kerne)", ablaufdatum: "", installiert_auf: "HV-01 (Host + 2 VMs)", sonstiges: "Dauerlizenz, OEM", bemerkung: "Schlüssel liegt im Lizenzordner der Kanzleiablage" },
    { produkt: "Veeam Backup Essentials", lizenz: "2 Sockets", ablaufdatum: "2026-11-30", installiert_auf: "SRV-FILE01", sonstiges: "Verlängerung rechtzeitig anbieten", bemerkung: "Lizenzdatei im Veeam-Portal" },
    { produkt: "ESET PROTECT Entry (Virenschutz)", lizenz: "30 Geräte", ablaufdatum: "2026-11-15", installiert_auf: "alle Server und Arbeitsplätze", sonstiges: "Läuft bald ab — Verlängerung ansprechen", bemerkung: "Konsole: https://protect.eset.example" },
    { produkt: "TeamViewer Tensor (Fernwartung)", lizenz: "3 gleichzeitige Sitzungen", ablaufdatum: "2027-01-31", installiert_auf: "alle Server und Arbeitsplätze", sonstiges: "Unbeaufsichtigter Zugriff eingerichtet", bemerkung: "Firmenprofil, Anmeldung über M365" },
    { produkt: "Nevaris Build (Bau-Kalkulation)", lizenz: "4 Arbeitsplätze", ablaufdatum: "2026-12-31", installiert_auf: "PC-VOGEL, PC-BAUER, NB-HOFFMANN, NB-SCHMITT", sonstiges: "Netzwerklizenz auf SRV-FILE01", bemerkung: "Lizenzserver-Dienst startet automatisch" },
  ],
  tags: [
    { name: "Kritisch", general_devices: ["SRV-DC01", "HV-01", "FW-01", "NAS-01"], licenses: [] },
    { name: "Backup", general_devices: ["NAS-01", "SRV-FILE01"], licenses: ["Veeam Backup Essentials"] },
    { name: "Ablauf prüfen", general_devices: [], licenses: ["ESET PROTECT Entry (Virenschutz)", "Veeam Backup Essentials"] },
    { name: "Bauhof", general_devices: ["ROUTER-BAUHOF", "SW-BAUHOF-01", "AP-BAUHOF-01", "DRU-BAUHOF-01", "PC-BAUHOF-01", "NB-POLIER"], licenses: [] },
  ],
  // Kundendokumente (Fließtext mit Historie, siehe Migration 014). Inhaltlich an den
  // mitgelieferten Vorlagen entlang, aber ausgefüllt — eine leere Vorlage zeigt einem
  // Kaufinteressenten nichts. Verknüpfungen zeigen auf Geräte dieses Kunden (über den Namen).
  documents: [
    {
      titel: "Netzwerkübersicht Zentrale Ulm",
      ordner: "Netzwerk",
      tags: ["Netzwerk", "Ulm"],
      pinned: true,
      links: [{ art: "general_device", name: "SW-CORE-01" }, { art: "general_device", name: "FW-01" }],
      text: [
        "# Netzwerkübersicht Zentrale Ulm",
        "",
        "> Die Adressbereiche stehen in der Netzwerk-Übersicht des Standorts. Hier steht, **warum**",
        "> das Netz so aufgebaut ist.",
        "",
        "## Aufbau",
        "",
        "Der Anschluss kommt als Glasfaser in den Technikraum im Untergeschoss und endet auf der",
        "Firewall `FW-01`. Dahinter hängt der Core-Switch `SW-CORE-01`, von dem aus jede Etage über",
        "eine eigene Steigleitung versorgt wird. Die Bauleitung arbeitet mit großen Plandateien —",
        "deshalb sind Etage 1 und 2 mit 10 Gbit/s angebunden, die Verwaltung mit 1 Gbit/s.",
        "",
        "## Segmente",
        "",
        "| VLAN | Zweck | Bereich | Bemerkung |",
        "|---|---|---|---|",
        "| 1 | Verwaltung | 10.10.0.0/24 | nur Technik und Server |",
        "| 10 | Clients | 10.10.10.0/24 | Büro, Kalkulation, Bauleitung |",
        "| 20 | Drucker | 10.10.20.0/24 | feste Adressen, keine DHCP-Reservierung |",
        "| 30 | Gäste-WLAN | 10.10.30.0/24 | nur Internet, kein Zugriff nach innen |",
        "",
        "## Anbindung Bauhof",
        "",
        "Der Bauhof in Neu-Ulm hängt über eine VPN-Verbindung der FRITZ!Box am Standort Ulm. Nach",
        "einem Stromausfall braucht der Tunnel bis zu fünf Minuten, bis er von selbst wieder steht —",
        "das ist normal und kein Störungsfall.",
        "",
        "## Offene Punkte",
        "",
        "- Ersatzleitung für die Zentrale ist angefragt, noch kein Termin.",
        "- Die Steigleitung in Etage 3 ist noch Cat5e und begrenzt dort auf 1 Gbit/s.",
      ].join("\n"),
    },
    {
      titel: "Backup-Konzept",
      ordner: "Betrieb",
      tags: ["Backup", "SLA"],
      links: [{ art: "general_device", name: "NAS-01" }, { art: "general_device", name: "SRV-FILE01" }],
      text: [
        "# Backup-Konzept",
        "",
        "## Was wird gesichert",
        "",
        "| System | Inhalt | Verfahren | Zeitplan |",
        "|---|---|---|---|",
        "| SRV-DC01 | Systemstatus, AD | Veeam Agent | täglich 21:30 |",
        "| SRV-FILE01 | Dateiserver K:, B: | Veeam B&R | täglich 22:00 |",
        "| HV-01 | virtuelle Maschinen | Veeam B&R | täglich 23:00 |",
        "| Microsoft 365 | Postfächer, SharePoint | Veeam für M365 | alle 4 Stunden |",
        "",
        "## Wohin",
        "",
        "1. Erste Stufe: `NAS-01` im Technikraum, getrennter Benutzer, kein Domänenkonto.",
        "2. Zweite Stufe: Wechselplatte, wöchentlich getauscht, Aufbewahrung im Tresor der Verwaltung.",
        "3. Die Wechselplatte hängt **nie** dauerhaft am Server — sie ist die Kopie, die ein",
        "   Verschlüsselungstrojaner nicht erreicht.",
        "",
        "## Aufbewahrung",
        "",
        "- Täglich: 14 Stände",
        "- Wöchentlich: 8 Stände",
        "- Monatlich: 12 Stände",
        "",
        "## Rückspieltest",
        "",
        "| Datum | Getestet von | Ergebnis |",
        "|---|---|---|",
        "| 04.08.2026 | Technik | Datei aus K: in 6 Minuten zurückgespielt, in Ordnung |",
        "| 01.09.2026 | Technik | VM-Wiederherstellung auf HV-01, 38 Minuten, in Ordnung |",
        "",
        "**Ein Backup, das nie zurückgespielt wurde, ist kein Backup.**",
      ].join("\n"),
    },
    {
      titel: "Notfall-Kontakte",
      ordner: "Notfall",
      tags: ["Notfall"],
      links: [{ art: "location", name: "Zentrale Ulm" }],
      text: [
        "# Notfall-Kontakte",
        "",
        "> Der geführte Ablauf für den Ernstfall steht im Modul **emergency** — dort gehört er hin,",
        "> weil er auch dann erreichbar sein muss, wenn diese Dokumentation es nicht ist. Diese Seite",
        "> ist die Kontaktliste dazu.",
        "",
        "## Beim Kunden",
        "",
        "| Rolle | Name | Telefon |",
        "|---|---|---|",
        "| Geschäftsführung | Anna Weber | 0731 555-0100 |",
        "| Bauleitung | Jonas Krieger | 0731 555-0140 |",
        "| Vertretung Bauhof | Petra Lindner | 0731 555-0180 |",
        "",
        "## Dienstleister",
        "",
        "| Gewerk | Firma | Telefon |",
        "|---|---|---|",
        "| Internet | Demo Telekom Süd | 0800 555-0199 |",
        "| Telefonanlage | Demo Voice GmbH | 0821 555-0123 |",
        "| Elektro | Elektro Beispiel e.K. | 0731 555-0155 |",
        "",
        "## Zugang außerhalb der Bürozeiten",
        "",
        "Der Technikraum ist über den Seiteneingang erreichbar. Wer einen Schlüssel hat, steht in",
        "den Zugangsdaten — *nicht* in diesem Dokument.",
      ].join("\n"),
    },
  ],
  runbooks: [
    {
      titel: "Runbook: Neuer Mitarbeiter einrichten",
      inhalt:
        "Gilt für Verwaltung und Bauleitung. Dauer etwa 45 Minuten. Die Bestellung des Geräts " +
        "läuft vorher über die Geschäftsführung.",
      steps: [
        "Benutzer in Active Directory anlegen (Vorlage \"Vorlage-Buero\" kopieren)",
        "Microsoft-365-Lizenz zuweisen (Business Premium)",
        "Gruppenmitgliedschaften nach Abteilung setzen",
        "Laufwerke verbinden: K: (Kalkulation), B: (Bauleitung)",
        "Gerät in doku unter Geräte eintragen und dem Benutzer zuordnen",
        "Telefon-Nebenstelle in der 3CX anlegen",
        "Erstanmeldung gemeinsam mit dem Mitarbeiter durchführen",
      ],
    },
    {
      titel: "Runbook: Monatliche Backup-Prüfung",
      inhalt: "Jeden ersten Werktag im Monat. Ergebnis in der Wartungsakte vermerken.",
      steps: [
        "Veeam-Konsole auf SRV-FILE01 öffnen, Aufträge der letzten 30 Tage prüfen",
        "Eine Testwiederherstellung einer Datei aus dem Dateiserver-Backup durchführen",
        "Freien Platz auf NAS-01 prüfen (Warnung unter 20 Prozent)",
        "Wechselplatte tauschen und Auslagerung dokumentieren",
      ],
    },
    {
      titel: "Störung: VPN-Zugang Bauhof funktioniert nicht",
      inhalt:
        "Häufigste Ursache ist ein Neustart der FRITZ!Box nach Stromausfall im Bauhof — der " +
        "IPsec-Tunnel baut sich dann erst beim ersten Datenverkehr wieder auf.",
      steps: [
        "Von der Zentrale aus 10.11.0.1 anpingen",
        "Auf FW-01 unter Status > IPsec den Tunnel-Zustand prüfen",
        "Tunnel manuell neu aushandeln lassen",
        "Wenn das nicht hilft: öffentliche IP des Bauhofs prüfen (dynamisch, DynDNS-Eintrag)",
      ],
    },
  ],
  // Flexible Assets (Migration 015). `werte` sind die Feldwerte des Typs, `refs` die Felder, die
  // auf ein anderes Ding dieses Kunden zeigen — aufgelöst über den Namen, damit die Demo-Daten
  // ohne IDs auskommen.
  assets: [
    {
      typ: "SSL-Zertifikat",
      name: "SSL — vpn.musterbau.example",
      tags: ["Kritisch", "Ulm"],
      werte: {
        common_name: "vpn.musterbau.example",
        san: "vpn.musterbau.example\nfw-01.musterbau.example",
        aussteller: "Let's Encrypt R11",
        erneuerung: "Automatisch (ACME)",
        eingesetzt_auf: "Firewall FW-01 (SSL-VPN-Portal der Bauleitung)",
        gueltig_bis: datumInTagen(55),
      },
      bemerkung: "Nach einem Stromausfall braucht der Tunnel zum Bauhof bis zu fünf Minuten.",
    },
    {
      typ: "Microsoft-365-Tenant",
      name: "Microsoft 365 — musterbau.example",
      tags: ["Cloud"],
      werte: {
        tenant_domain: "musterbau.example", lizenzmodell: "Business Premium", plaetze: 32,
        mfa_pflicht: true, admin_portal: "https://admin.microsoft.com",
        ansprechpartner: "it@musterbau.example",
        abrechnung_bis: datumInTagen(120),
      },
    },
    {
      typ: "Domain",
      name: "musterbau.example",
      tags: ["Ablauf prüfen"],
      werte: {
        domain: "musterbau.example", registrar: "Beispiel-Registrar GmbH",
        inhaber: "Musterbau GmbH, Ulm",
        nameserver: "ns1.beispiel-registrar.example\nns2.beispiel-registrar.example",
        auto_verlaengerung: true,
        ablauf: datumInTagen(40),
      },
      bemerkung: "Automatische Verlängerung ist aktiv — der Termin steht hier nur zur Kontrolle.",
    },
    {
      typ: "Backup-Job",
      name: "Tägliche Sicherung Zentrale",
      tags: ["Backup", "Kritisch"],
      werte: {
        quelle: "SRV-FILE01, HV-01 (alle VMs)", ziel: "NAS-01",
        verfahren: "Inkrementell", zeitplan: "täglich 22:00",
        aufbewahrung: "14 täglich, 8 wöchentlich, 12 monatlich",
        verschluesselt: true,
        letzter_rueckspieltest: datumInTagen(-70),
        naechster_rueckspieltest: datumInTagen(25),
      },
      refs: {
        geraet: { art: "general_device", name: "NAS-01" },
        konzept: { art: "document", name: "Backup-Konzept" },
      },
    },
  ],
  // Beidseitige Verknüpfungen. Zwei genügen, um das Prinzip zu zeigen: eine zwischen Asset und
  // Lizenz, eine zwischen Asset und Gerät.
  relations: [
    { a: { art: "asset", name: "Tägliche Sicherung Zentrale" }, b: { art: "license", name: "Veeam Backup Essentials" }, label: "gesichert mit" },
    { a: { art: "asset", name: "SSL — vpn.musterbau.example" }, b: { art: "general_device", name: "FW-01" }, label: "liegt auf" },
  ],
};

const PRAXIS = {
  name: "Zahnarztpraxis Dr. Beispiel",
  branche: "Zahnarztpraxis, Augsburg",
  domain: "praxis-beispiel.example",
  notes:
    "Einzelpraxis mit drei Behandlungszimmern. Keine Serverschrank-Dokumentation — die Technik " +
    "sitzt in einem Wandschrank im Personalraum. Ansprechpartner: Dr. Martin Beispiel.",
  locations: [
    {
      name: "Praxis Augsburg",
      notes: "Empfang, drei Behandlungszimmer, Röntgen, Personalraum mit Wandschrank.",
      overview: {
        ip_adressbereich: "10.20.0.0/24",
        gateway: "10.20.0.1",
        dhcp_bereich: "10.20.0.100 - 10.20.0.180",
        dns: "10.20.0.5",
        oeffentliche_ip: "203.0.113.22",
        domaene: "praxis-beispiel.local",
        domaenen_admin: "PRAXIS\\admin.praxis",
        domaenen_admin_passwort: "Demo-2026!Praxis",
        telefonanlage: "FRITZ!Box Telefonie mit DECT-Mobilteilen",
        mailsystem: "Microsoft 365 Exchange Online",
        azure_connect: "nicht eingerichtet",
        backup: "NAS-PRAXIS täglich, externe Platte wöchentlich (Tresor)",
        managed_service: "Wartungsvertrag Praxis (8x5), Reaktion 4 h",
        cloud_bundle: "Microsoft 365 Business Standard",
      },
      wlans: [
        { ssid: "Praxis-Intern", passwort: "Demo-2026!WLAN-Praxis", verschluesselung: "WPA2" },
        { ssid: "Praxis-Gast", passwort: "Demo-2026!WLAN-Wartezimmer", verschluesselung: "WPA2" },
      ],
    },
  ],
  vlans: [],
  racks: [],
  devices: [
    { name: "SRV-PRAXIS01", ip: "10.20.0.5", typ: "Server", os: "Windows Server 2022", mac: "8C:16:45:14:00:05", ort: "Praxis Augsburg", hersteller: "Lenovo ThinkSystem ST50", note: "Praxisverwaltung und Röntgen-Datenbank, DNS und DHCP", user: "Administrator", pw: "Demo-2026!SrvPraxis" },
    { name: "NAS-PRAXIS", ip: "10.20.0.6", typ: "NAS", os: "Synology DSM 7.2", mac: "00:11:32:14:00:06", ort: "Praxis Augsburg", hersteller: "Synology DS923+", note: "Backup-Ziel, 2x8 TB RAID 1", user: "dokuadmin", pw: "Demo-2026!NasPraxis" },
    { name: "FW-PRAXIS", ip: "10.20.0.1", typ: "Firewall", os: "Securepoint UTM 12", mac: "F8:BC:12:14:00:01", ort: "Praxis Augsburg", hersteller: "Securepoint RC100", note: "Gateway, VPN für Fernwartung", user: "admin", pw: "Demo-2026!FwPraxis" },
    { name: "SW-PRAXIS-01", ip: "10.20.0.2", typ: "Switch", os: "UniFi 8.0", mac: "78:8A:20:14:00:02", ort: "Praxis Augsburg", hersteller: "Ubiquiti USW-24-PoE", note: "Wandschrank Personalraum", user: "admin", pw: "Demo-2026!SwPraxis" },
    { name: "AP-PRAXIS-01", ip: "10.20.0.30", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:14:00:1E", ort: "Praxis Augsburg", hersteller: "Ubiquiti U6 Lite", note: "Flur, deckt Behandlung und Wartezimmer ab", user: "", pw: "" },
    { name: "DRU-EMPFANG", ip: "10.20.0.40", typ: "Drucker", os: "", mac: "00:17:C8:14:00:28", ort: "Praxis Augsburg", hersteller: "Kyocera ECOSYS M5526", note: "Empfang, Rezepte und Heil- und Kostenpläne", user: "", pw: "" },
    { name: "TEL-DECT-BASIS", ip: "10.20.0.50", typ: "Telefonanlage", os: "FRITZ!OS 7.57", mac: "34:31:C4:14:00:32", ort: "Praxis Augsburg", hersteller: "AVM FRITZ!Box 7590", note: "Vier DECT-Mobilteile, Anrufbeantworter außerhalb der Sprechzeiten", user: "fritzadmin", pw: "Demo-2026!TelPraxis" },
    { name: "PC-EMPFANG-01", ip: "10.20.0.101", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:14:00:65", ort: "Praxis Augsburg", hersteller: "Lenovo ThinkCentre M70q", note: "Empfang, Terminplanung", user: "", pw: "" },
    { name: "PC-BEHANDLUNG-1", ip: "10.20.0.102", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:14:00:66", ort: "Praxis Augsburg", hersteller: "Lenovo ThinkCentre M70q", note: "Behandlungszimmer 1", user: "", pw: "" },
    { name: "PC-BEHANDLUNG-2", ip: "10.20.0.103", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:14:00:67", ort: "Praxis Augsburg", hersteller: "Lenovo ThinkCentre M70q", note: "Behandlungszimmer 2", user: "", pw: "" },
    { name: "PC-ROENTGEN", ip: "10.20.0.104", typ: "PC", os: "Windows 11 Pro", mac: "F8:BC:12:14:00:68", ort: "Praxis Augsburg", hersteller: "Dell OptiPlex 7010", note: "Röntgen-Arbeitsplatz, angeschlossen an das Panoramagerät", user: "", pw: "" },
    { name: "NB-CHEF", ip: "10.20.0.105", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:14:00:69", ort: "Praxis Augsburg", hersteller: "Dell Latitude 5440", note: "Praxisinhaber, auch im Homeoffice", user: "", pw: "" },
  ],
  users: [
    { benutzer: "Dr. Martin Beispiel", email: "m.beispiel@praxis-beispiel.example", geraet: "NB-CHEF", pw: "Demo-2026!Beispiel", sonstiges: "Praxisinhaber, Vollzugriff" },
    { benutzer: "Claudia Sommer", email: "c.sommer@praxis-beispiel.example", geraet: "PC-EMPFANG-01", pw: "Demo-2026!Sommer", sonstiges: "Empfang und Terminplanung" },
    { benutzer: "Nina Wolf", email: "n.wolf@praxis-beispiel.example", geraet: "PC-BEHANDLUNG-1", pw: "Demo-2026!Wolf", sonstiges: "Zahnmedizinische Fachangestellte" },
    { benutzer: "Tobias Engel", email: "t.engel@praxis-beispiel.example", geraet: "PC-BEHANDLUNG-2", pw: "Demo-2026!Engel", sonstiges: "Zahnmedizinischer Fachangestellter" },
    { benutzer: "Sandra Keller", email: "s.keller@praxis-beispiel.example", geraet: "PC-EMPFANG-01", pw: "Demo-2026!Keller", sonstiges: "Abrechnung, halbtags" },
    { benutzer: "admin.praxis", email: "admin@praxis-beispiel.example", geraet: "", pw: "Demo-2026!Praxis", sonstiges: "Dienstkonto Administrator, nur für Wartung" },
  ],
  providers: [
    { anbieter: "Vodafone Kabel (Internet)", benutzername: "praxis-beispiel", pw: "Demo-2026!Kabel", kundennummer: "VF-3310022", link: "https://kabel.vodafone.example", sonstiges: "1000/50, feste IP 203.0.113.22" },
    { anbieter: "Microsoft 365 über Partner", benutzername: "admin@praxis-beispiel.example", pw: "Demo-2026!M365-Praxis", kundennummer: "MS-PB-7781", link: "https://admin.microsoft.com", sonstiges: "6 Plätze Business Standard" },
    { anbieter: "united-domains (Domain)", benutzername: "hostmaster@praxis-beispiel.example", pw: "Demo-2026!Domain-Praxis", kundennummer: "UD-889231", link: "https://www.united-domains.example", sonstiges: "Domain praxis-beispiel.example inklusive Website" },
  ],
  credentials: [
    { anwendung: "Securepoint UTM", portal: "https://10.20.0.1:11115", benutzer: "admin", pw: "Demo-2026!FwPraxis", bemerkung: "Fernwartungszugang nur über VPN" },
    { kategorie: "portal", anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@praxis-beispiel.example", pw: "Demo-2026!M365-Praxis", bemerkung: "Globaler Administrator, MFA per App" },
    { anwendung: "Praxissoftware (Verwaltung)", portal: "auf SRV-PRAXIS01", benutzer: "praxisadmin", pw: "Demo-2026!Praxissoftware", bemerkung: "Wartungszugang des Herstellers separat, Ticket anfordern" },
  ],
  licenses: [
    { produkt: "Microsoft 365 Business Standard", lizenz: "6 Plätze", ablaufdatum: "2027-02-28", installiert_auf: "alle Arbeitsplätze", sonstiges: "Jahresabo über Partner", bemerkung: "Verwaltung über das M365 Admin Center" },
    { produkt: "Praxisverwaltung (Jahreslizenz)", lizenz: "5 Arbeitsplätze", ablaufdatum: "2026-12-31", installiert_auf: "SRV-PRAXIS01", sonstiges: "Wartungsvertrag des Herstellers inklusive", bemerkung: "Lizenzschlüssel im Praxistresor" },
    { produkt: "G DATA Antivirus Business", lizenz: "10 Geräte", ablaufdatum: "2026-10-31", installiert_auf: "alle Server und Arbeitsplätze", sonstiges: "Läuft bald ab — Verlängerung ansprechen", bemerkung: "Konsole auf SRV-PRAXIS01" },
    { produkt: "AnyDesk Performance (Fernwartung)", lizenz: "1 gleichzeitige Sitzung", ablaufdatum: "2027-05-31", installiert_auf: "alle Arbeitsplätze", sonstiges: "Unbeaufsichtigter Zugriff eingerichtet", bemerkung: "Kundenprofil der Betreuung" },
  ],
  tags: [
    { name: "Kritisch", general_devices: ["SRV-PRAXIS01", "FW-PRAXIS", "NAS-PRAXIS"], licenses: [] },
    { name: "Ablauf prüfen", general_devices: [], licenses: ["G DATA Antivirus Business"] },
    { name: "Behandlung", general_devices: ["PC-BEHANDLUNG-1", "PC-BEHANDLUNG-2", "PC-ROENTGEN"], licenses: [] },
  ],
  documents: [
    {
      titel: "Backup-Konzept Praxis",
      ordner: "Betrieb",
      tags: ["Backup", "Datenschutz"],
      pinned: true,
      links: [{ art: "general_device", name: "NAS-PRAXIS" }, { art: "general_device", name: "SRV-PRAXIS01" }],
      text: [
        "# Backup-Konzept Praxis",
        "",
        "> Patientendaten. Jede Wiederherstellung wird dokumentiert, jede Auslagerung ist",
        "> verschlüsselt. Wer hier abkürzt, hat ein Datenschutzproblem, kein IT-Problem.",
        "",
        "## Was wird gesichert",
        "",
        "| System | Inhalt | Verfahren | Zeitplan |",
        "|---|---|---|---|",
        "| SRV-PRAXIS01 | Praxissoftware, Datenbank | Anwendungssicherung + Veeam Agent | täglich 20:00 |",
        "| PC-ROENTGEN | Bilddaten | Freigabe auf SRV-PRAXIS01, mitgesichert | laufend |",
        "| NAS-PRAXIS | Ziel der Sicherung | — | — |",
        "",
        "## Ablauf am Abend",
        "",
        "1. Die Praxissoftware beendet ihre Datenbank um 19:50 selbst.",
        "2. Um 20:00 läuft die Sicherung auf `NAS-PRAXIS`.",
        "3. Freitags wird zusätzlich auf die verschlüsselte Wechselplatte ausgelagert.",
        "",
        "## Grenzen",
        "",
        "- Die Wechselplatte nimmt eine Mitarbeiterin mit nach Hause. Verliert sie sie, ist die",
        "  Verschlüsselung die einzige Absicherung — das Kennwort steht in den Zugangsdaten.",
        "- Eine vollständige Wiederherstellung der Praxissoftware dauert erfahrungsgemäß 3 Stunden.",
      ].join("\n"),
    },
    {
      titel: "Standort-Beschreibung Praxis Augsburg",
      ordner: "Standorte",
      tags: ["Augsburg"],
      links: [{ art: "location", name: "Praxis Augsburg" }],
      text: [
        "# Standort-Beschreibung Praxis Augsburg",
        "",
        "## Anfahrt und Zutritt",
        "",
        "- Die Praxis liegt im ersten Obergeschoss, Aufzug vorhanden.",
        "- Anmeldung immer am Empfang. **Nicht** während der Sprechzeiten in die Behandlungsräume.",
        "- Ruhige Zeitfenster für Arbeiten: Mittwochnachmittag und Freitag ab 14 Uhr.",
        "",
        "## Technik",
        "",
        "Der Server steht im abschließbaren Archivraum hinter dem Empfang. Kein eigener Schrank,",
        "kein Klimagerät — im Hochsommer wird es dort deutlich über 30 Grad. Ein Umbau ist",
        "besprochen, aber nicht beauftragt.",
        "",
        "| Gerät | Ort |",
        "|---|---|",
        "| SRV-PRAXIS01 | Archivraum |",
        "| NAS-PRAXIS | Archivraum, oberes Regalfach |",
        "| FW-PRAXIS | Archivraum, an der Wand |",
        "| TEL-DECT-BASIS | Flur, über der Tür zu Behandlung 2 |",
        "",
        "## Besonderheiten",
        "",
        "- Das Röntgengerät hängt an einer eigenen Sicherung. Bei Arbeiten an der Elektrik vorher",
        "  Bescheid geben, sonst ist die Kalibrierung hin.",
      ].join("\n"),
    },
  ],
  runbooks: [
    {
      titel: "Runbook: Praxis-Backup prüfen",
      inhalt: "Wöchentlich am Freitagnachmittag, vor dem Plattentausch.",
      steps: [
        "Auf NAS-PRAXIS die Sicherungsaufträge der Woche prüfen",
        "Eine Datei probeweise aus der Sicherung zurückholen",
        "Externe Platte tauschen und die alte in den Tresor legen",
        "Tausch im Wartungsbuch eintragen",
      ],
    },
    {
      titel: "Störung: Röntgen-Arbeitsplatz findet die Datenbank nicht",
      inhalt:
        "Tritt fast immer nach einem Windows-Update auf PC-ROENTGEN auf: der Dienst der " +
        "Praxisverwaltung startet vor dem Netzwerk.",
      steps: [
        "Auf PC-ROENTGEN prüfen, ob SRV-PRAXIS01 erreichbar ist",
        "Dienst der Praxisverwaltung auf dem Arbeitsplatz neu starten",
        "Hilft das dauerhaft nicht: Dienst auf \"Automatisch (verzögerter Start)\" umstellen",
      ],
    },
  ],
  assets: [
    {
      typ: "SSL-Zertifikat",
      name: "SSL — praxis-beispiel.example",
      tags: ["Kritisch"],
      werte: {
        common_name: "praxis-beispiel.example",
        san: "praxis-beispiel.example\nwww.praxis-beispiel.example",
        aussteller: "Sectigo RSA DV",
        erneuerung: "Manuell",
        eingesetzt_auf: "Website und Terminbuchung beim Hoster",
        gueltig_bis: datumInTagen(140),
      },
    },
    {
      typ: "Microsoft-365-Tenant",
      name: "Microsoft 365 — praxis-beispiel.example",
      tags: ["Cloud"],
      werte: {
        tenant_domain: "praxis-beispiel.example", lizenzmodell: "Business Standard", plaetze: 9,
        mfa_pflicht: true, admin_portal: "https://admin.microsoft.com",
        abrechnung_bis: datumInTagen(150),
      },
    },
    {
      typ: "Domain",
      name: "praxis-beispiel.example",
      tags: ["Ablauf prüfen"],
      werte: {
        domain: "praxis-beispiel.example", registrar: "Beispiel-Registrar GmbH",
        inhaber: "Zahnarztpraxis Dr. Beispiel, Augsburg",
        nameserver: "ns1.beispiel-registrar.example\nns2.beispiel-registrar.example",
        auto_verlaengerung: false,
        ablauf: datumInTagen(40),
      },
      bemerkung: "Ohne automatische Verlängerung — der Termin muss wirklich beachtet werden.",
    },
    {
      typ: "Backup-Job",
      name: "Praxisdaten täglich",
      tags: ["Backup", "Kritisch"],
      werte: {
        quelle: "SRV-PRAXIS01 (Praxisverwaltung, Röntgenbilder)", ziel: "NAS-PRAXIS und Wechselplatte",
        verfahren: "Vollsicherung", zeitplan: "täglich 20:30, Wechselplatte freitags",
        aufbewahrung: "30 Tage auf dem NAS, Wechselplatte rollierend über vier Wochen",
        verschluesselt: true,
        letzter_rueckspieltest: datumInTagen(-40),
        naechster_rueckspieltest: datumInTagen(35),
      },
      refs: {
        geraet: { art: "general_device", name: "NAS-PRAXIS" },
        konzept: { art: "document", name: "Backup-Konzept Praxis" },
      },
    },
  ],
  relations: [
    { a: { art: "asset", name: "Praxisdaten täglich" }, b: { art: "general_device", name: "SRV-PRAXIS01" }, label: "sichert" },
    { a: { art: "asset", name: "Microsoft 365 — praxis-beispiel.example" }, b: { art: "license", name: "Microsoft 365 Business Standard" }, label: "abgerechnet über" },
  ],
};

const KANZLEI = {
  name: "Kanzlei Muster & Partner",
  branche: "Steuerberatung, Stuttgart",
  domain: "kanzlei-muster.example",
  notes:
    "Steuerberatung mit neun Arbeitsplätzen. DATEV-Umgebung, Serverschrank im Archivraum. " +
    "Ansprechpartner: Herr Muster (Partner) und Frau Sommerfeld (Büroleitung).",
  locations: [
    {
      name: "Kanzlei Stuttgart",
      notes: "Zwei Etagen, Archivraum mit Serverschrank im Erdgeschoss.",
      overview: {
        ip_adressbereich: "10.30.0.0/24",
        gateway: "10.30.0.1",
        dhcp_bereich: "10.30.0.100 - 10.30.0.190",
        dns: "10.30.0.10",
        oeffentliche_ip: "203.0.113.58",
        domaene: "kanzlei-muster.local",
        domaenen_admin: "KANZLEI\\admin.kanzlei",
        domaenen_admin_passwort: "Demo-2026!Kanzlei",
        telefonanlage: "Starface Cloud, Tischtelefone im VLAN 20",
        telefonanlage_link: "https://kanzlei-muster.starface.example",
        mailsystem: "Microsoft 365 Exchange Online",
        azure_connect: "Entra Connect Sync auf SRV-KANZLEI01",
        backup: "Veeam auf NAS-KANZLEI, wöchentliche Auslagerung in die Cloud",
        managed_service: "Wartungsvertrag Komfort (8x5), Reaktion 2 h",
        cloud_bundle: "Microsoft 365 Business Premium",
      },
      wlans: [
        { ssid: "Kanzlei-Intern", passwort: "Demo-2026!WLAN-Kanzlei", verschluesselung: "WPA2" },
        { ssid: "Kanzlei-Gast", passwort: "Demo-2026!WLAN-Mandanten", verschluesselung: "WPA2" },
      ],
    },
  ],
  vlans: [
    { vlan_id: "10", name: "Kanzlei", bemerkung: "Arbeitsplätze und Server, 10.30.0.0/24" },
    { vlan_id: "20", name: "VoIP", bemerkung: "Tischtelefone, Priorisierung auf dem Switch aktiv" },
    { vlan_id: "30", name: "Mandanten-WLAN", bemerkung: "Gastzugang im Besprechungsraum, nur Internet" },
  ],
  racks: [
    {
      name: "Serverschrank Archivraum",
      height_u: 12,
      location: "Kanzlei Stuttgart",
      devices: [
        { name: "Patchpanel 24 Port", type: "patchpanel", position_u: 12, height_u: 1, port_count: 24 },
        {
          name: "Switch 48 Port PoE",
          type: "switch",
          position_u: 10,
          height_u: 1,
          port_count: 48,
          sfp_port_count: 2,
          poe: true,
          power_source: "USV 1500VA, Ausgang 1",
        },
        { name: "Firewall FW-KANZLEI", type: "firewall", position_u: 8, height_u: 1, port_count: 6, power_source: "USV 1500VA, Ausgang 1" },
        { name: "Server SRV-KANZLEI01", type: "server", position_u: 5, height_u: 2, port_count: 4, power_source: "USV 1500VA, Ausgang 2" },
        { name: "NAS-KANZLEI", type: "server", position_u: 3, height_u: 2, port_count: 2, power_source: "USV 1500VA, Ausgang 2" },
        { name: "USV 1500VA", type: "ups", position_u: 1, height_u: 2, port_count: 1 },
      ],
      connections: [
        { a: ["Patchpanel 24 Port", 1], b: ["Switch 48 Port PoE", 1], vlan: 10, cable_type: "Cat6", speed: "1 Gbit/s", note: "Büro 1, Dose A" },
        { a: ["Patchpanel 24 Port", 2], b: ["Switch 48 Port PoE", 2], vlan: 20, cable_type: "Cat6", speed: "1 Gbit/s", note: "Tischtelefon Empfang" },
        { a: ["Patchpanel 24 Port", 3], b: ["Switch 48 Port PoE", 3], vlan: 30, cable_type: "Cat6", speed: "1 Gbit/s", note: "Access Point Besprechungsraum" },
        { a: ["Switch 48 Port PoE", 45], b: ["Server SRV-KANZLEI01", 1], vlan: 10, cable_type: "Cat6", speed: "1 Gbit/s", note: "Server-NIC 1" },
        { a: ["Switch 48 Port PoE", 46], b: ["NAS-KANZLEI", 1], vlan: 10, cable_type: "Cat6", speed: "1 Gbit/s", note: "Backup-Ziel" },
        {
          a: ["Switch 48 Port PoE", 47],
          b: ["Firewall FW-KANZLEI", 1],
          cable_type: "Cat6",
          speed: "1 Gbit/s",
          trunk: true,
          tagged_vlans: "10,20,30",
          note: "Uplink zur Firewall, alle VLANs getaggt",
        },
      ],
    },
  ],
  devices: [
    { name: "SRV-KANZLEI01", ip: "10.30.0.10", typ: "Server", os: "Windows Server 2022", mac: "8C:16:45:1E:00:0A", ort: "Kanzlei Stuttgart", hersteller: "Lenovo ThinkSystem SR250", note: "Domänencontroller, DATEV-Serverdienste, Entra Connect", user: "Administrator", pw: "Demo-2026!SrvKanzlei" },
    { name: "SRV-TS01", ip: "10.30.0.11", typ: "Server", os: "Windows Server 2022", mac: "00:15:5D:1E:00:0B", ort: "Kanzlei Stuttgart", hersteller: "Microsoft (Hyper-V VM)", note: "Terminalserver für Homeoffice, 9 Sitzungen", user: "Administrator", pw: "Demo-2026!SrvTs01" },
    { name: "NAS-KANZLEI", ip: "10.30.0.20", typ: "NAS", os: "Synology DSM 7.2", mac: "00:11:32:1E:00:14", ort: "Kanzlei Stuttgart", hersteller: "Synology DS1522+", note: "Backup-Ziel Veeam, Auslagerung in die Cloud", user: "dokuadmin", pw: "Demo-2026!NasKanzlei" },
    { name: "FW-KANZLEI", ip: "10.30.0.1", typ: "Firewall", os: "Sophos XGS 17.5", mac: "F8:BC:12:1E:00:01", ort: "Kanzlei Stuttgart", hersteller: "Sophos XGS 2100", note: "Gateway, SSL-VPN für Homeoffice", user: "admin", pw: "Demo-2026!FwKanzlei" },
    { name: "SW-KANZLEI-01", ip: "10.30.0.2", typ: "Switch", os: "UniFi 8.0", mac: "78:8A:20:1E:00:02", ort: "Kanzlei Stuttgart", hersteller: "Ubiquiti USW-48-PoE", note: "Serverschrank Archivraum, VLAN 10/20/30", user: "admin", pw: "Demo-2026!SwKanzlei" },
    { name: "AP-EG-KANZLEI", ip: "10.30.0.30", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:1E:00:1E", ort: "Kanzlei Stuttgart", hersteller: "Ubiquiti U6 Pro", note: "Erdgeschoss, Empfang und Besprechung", user: "", pw: "" },
    { name: "AP-OG-KANZLEI", ip: "10.30.0.31", typ: "Access Point", os: "UniFi 8.0", mac: "78:8A:20:1E:00:1F", ort: "Kanzlei Stuttgart", hersteller: "Ubiquiti U6 Pro", note: "Obergeschoss, Büros 4 bis 7", user: "", pw: "" },
    { name: "DRU-KANZLEI-01", ip: "10.30.0.40", typ: "Drucker", os: "", mac: "00:17:C8:1E:00:28", ort: "Kanzlei Stuttgart", hersteller: "Kyocera TASKalfa 4054ci", note: "Multifunktion Erdgeschoss, Scan-to-Mail", user: "scanadmin", pw: "Demo-2026!DruKanzlei" },
    { name: "DRU-KANZLEI-02", ip: "10.30.0.41", typ: "Drucker", os: "", mac: "00:17:C8:1E:00:29", ort: "Kanzlei Stuttgart", hersteller: "Kyocera ECOSYS P3155", note: "Obergeschoss, nur Druck", user: "", pw: "" },
    { name: "PC-MUSTER", ip: "10.30.0.101", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:1E:00:65", ort: "Kanzlei Stuttgart", hersteller: "Lenovo ThinkCentre M70q", note: "Partner, zwei Bildschirme", user: "", pw: "" },
    { name: "PC-PARTNER", ip: "10.30.0.102", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:1E:00:66", ort: "Kanzlei Stuttgart", hersteller: "Lenovo ThinkCentre M70q", note: "Partner, zwei Bildschirme", user: "", pw: "" },
    { name: "PC-BUERO-01", ip: "10.30.0.103", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:1E:00:67", ort: "Kanzlei Stuttgart", hersteller: "Lenovo ThinkCentre M70q", note: "Steuerfachangestellte, Erdgeschoss", user: "", pw: "" },
    { name: "PC-BUERO-02", ip: "10.30.0.104", typ: "PC", os: "Windows 11 Pro", mac: "8C:16:45:1E:00:68", ort: "Kanzlei Stuttgart", hersteller: "Lenovo ThinkCentre M70q", note: "Steuerfachangestellte, Erdgeschoss", user: "", pw: "" },
    { name: "PC-BUERO-03", ip: "10.30.0.105", typ: "PC", os: "Windows 11 Pro", mac: "F8:BC:12:1E:00:69", ort: "Kanzlei Stuttgart", hersteller: "Dell OptiPlex 7010", note: "Lohnbuchhaltung, Obergeschoss", user: "", pw: "" },
    { name: "PC-BUERO-04", ip: "10.30.0.106", typ: "PC", os: "Windows 11 Pro", mac: "F8:BC:12:1E:00:6A", ort: "Kanzlei Stuttgart", hersteller: "Dell OptiPlex 7010", note: "Jahresabschluss, Obergeschoss", user: "", pw: "" },
    { name: "NB-MUSTER", ip: "10.30.0.107", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:1E:00:6B", ort: "Kanzlei Stuttgart", hersteller: "Dell Latitude 7440", note: "Partner, Mandantentermine und Homeoffice", user: "", pw: "" },
    { name: "NB-EMPFANG", ip: "10.30.0.108", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:1E:00:6C", ort: "Kanzlei Stuttgart", hersteller: "Dell Latitude 5440", note: "Büroleitung, auch im Besprechungsraum", user: "", pw: "" },
    { name: "TEL-GATEWAY", ip: "10.30.0.50", typ: "Telefonanlage", os: "Starface Connect", mac: "34:31:C4:1E:00:32", ort: "Kanzlei Stuttgart", hersteller: "Beronet Gateway", note: "Anbindung der Starface Cloud, Tischtelefone im VLAN 20", user: "admin", pw: "Demo-2026!TelKanzlei" },
  ],
  users: [
    { benutzer: "Herbert Muster", email: "h.muster@kanzlei-muster.example", geraet: "PC-MUSTER", pw: "Demo-2026!Muster", sonstiges: "Partner, Steuerberater" },
    { benutzer: "Regina Partner", email: "r.partner@kanzlei-muster.example", geraet: "PC-PARTNER", pw: "Demo-2026!Partner", sonstiges: "Partnerin, Wirtschaftsprüferin" },
    { benutzer: "Ines Sommerfeld", email: "i.sommerfeld@kanzlei-muster.example", geraet: "NB-EMPFANG", pw: "Demo-2026!Sommerfeld", sonstiges: "Büroleitung, Ansprechpartnerin für die IT" },
    { benutzer: "Marco Reuter", email: "m.reuter@kanzlei-muster.example", geraet: "PC-BUERO-01", pw: "Demo-2026!Reuter", sonstiges: "Steuerfachangestellter" },
    { benutzer: "Petra Lindner", email: "p.lindner@kanzlei-muster.example", geraet: "PC-BUERO-02", pw: "Demo-2026!Lindner", sonstiges: "Steuerfachangestellte" },
    { benutzer: "Kerstin Hartmann", email: "k.hartmann@kanzlei-muster.example", geraet: "PC-BUERO-03", pw: "Demo-2026!Hartmann", sonstiges: "Lohnbuchhaltung" },
    { benutzer: "Daniel Roth", email: "d.roth@kanzlei-muster.example", geraet: "PC-BUERO-04", pw: "Demo-2026!Roth", sonstiges: "Jahresabschluss" },
    { benutzer: "Jasmin Pohl", email: "j.pohl@kanzlei-muster.example", geraet: "NB-MUSTER", pw: "Demo-2026!Pohl", sonstiges: "Auszubildende, zweites Lehrjahr" },
    { benutzer: "admin.kanzlei", email: "admin@kanzlei-muster.example", geraet: "", pw: "Demo-2026!Kanzlei", sonstiges: "Dienstkonto Domänen-Administrator, nur für Wartung" },
  ],
  providers: [
    { anbieter: "Deutsche Glasfaser (Internet)", benutzername: "kanzlei-muster", pw: "Demo-2026!Glasfaser", kundennummer: "DG-4420881", link: "https://kundenportal.glasfaser.example", sonstiges: "600/300, feste IP 203.0.113.58" },
    { anbieter: "Starface Cloud (Telefonie)", benutzername: "kanzlei-muster-admin", pw: "Demo-2026!Starface", kundennummer: "SF-22194", link: "https://kanzlei-muster.starface.example", sonstiges: "12 Nebenstellen, Rufnummernblock 0711/xxxx" },
    { anbieter: "IONOS (Domain und Website)", benutzername: "hostmaster@kanzlei-muster.example", pw: "Demo-2026!Domain-Kanzlei", kundennummer: "IO-771203", link: "https://login.ionos.example", sonstiges: "Domain kanzlei-muster.example, MX auf Microsoft 365" },
  ],
  credentials: [
    { anwendung: "Sophos XGS (Firewall)", portal: "https://10.30.0.1:4444", benutzer: "admin", pw: "Demo-2026!FwKanzlei", bemerkung: "Zugriff nur aus VLAN 10 oder über SSL-VPN" },
    { kategorie: "portal", anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@kanzlei-muster.example", pw: "Demo-2026!M365-Kanzlei", bemerkung: "Globaler Administrator, MFA per App" },
    { anwendung: "Synology DSM (NAS-KANZLEI)", portal: "https://10.30.0.20:5001", benutzer: "dokuadmin", pw: "Demo-2026!NasKanzlei", bemerkung: "Backup-Ziel, kein Zugriff aus dem Internet" },
  ],
  licenses: [
    { produkt: "Microsoft 365 Business Premium", lizenz: "9 Plätze", ablaufdatum: "2027-04-30", installiert_auf: "alle Arbeitsplätze", sonstiges: "Jahresabo über Partner", bemerkung: "Verwaltung über das M365 Admin Center" },
    { produkt: "Windows Server 2022 Standard", lizenz: "1 Lizenz (16 Kerne)", ablaufdatum: "", installiert_auf: "SRV-KANZLEI01", sonstiges: "Dauerlizenz", bemerkung: "Schlüssel im Lizenzordner" },
    { produkt: "RDS-Zugriffslizenzen (Terminalserver)", lizenz: "9 Benutzer-CALs", ablaufdatum: "", installiert_auf: "SRV-TS01", sonstiges: "Dauerlizenz", bemerkung: "Lizenzserver auf SRV-KANZLEI01" },
    { produkt: "Kanzleisoftware SmartCard-Verlängerung", lizenz: "9 Karten", ablaufdatum: "2026-11-05", installiert_auf: "alle Arbeitsplätze", sonstiges: "Läuft bald ab — Verlängerung ansprechen", bemerkung: "Kartenleser an jedem Arbeitsplatz" },
    { produkt: "Veeam Backup Essentials", lizenz: "2 Sockets", ablaufdatum: "2027-06-30", installiert_auf: "SRV-KANZLEI01", sonstiges: "Cloud-Auslagerung inklusive", bemerkung: "Lizenzdatei im Veeam-Portal" },
  ],
  tags: [
    { name: "Kritisch", general_devices: ["SRV-KANZLEI01", "SRV-TS01", "FW-KANZLEI", "NAS-KANZLEI"], licenses: [] },
    { name: "Homeoffice", general_devices: ["SRV-TS01", "NB-MUSTER", "NB-EMPFANG"], licenses: ["RDS-Zugriffslizenzen (Terminalserver)"] },
    { name: "Ablauf prüfen", general_devices: [], licenses: ["Kanzleisoftware SmartCard-Verlängerung"] },
  ],
  documents: [
    {
      titel: "Wartungsvertrag & SLA",
      ordner: "Vertrag",
      tags: ["SLA", "Vertrag"],
      pinned: true,
      text: [
        "# Wartungsvertrag & SLA",
        "",
        "## Vertragsdaten",
        "",
        "- Vertragsnummer: WV-2026-0042",
        "- Laufzeit: 01.01.2026 bis 31.12.2026, Verlängerung um je ein Jahr",
        "- Kündigungsfrist: drei Monate zum Laufzeitende",
        "- Ansprechpartner Kanzlei: Frau Muster (Partnerin)",
        "",
        "## Servicezeiten",
        "",
        "| Priorität | Reaktionszeit | Servicezeit |",
        "|---|---|---|",
        "| Kritisch (Kanzlei steht) | 2 Stunden | Mo–Fr 8–18 Uhr |",
        "| Hoch | 4 Stunden | Mo–Fr 8–18 Uhr |",
        "| Normal | nächster Werktag | Mo–Fr 8–18 Uhr |",
        "",
        "In der Abgabephase (Februar bis Mai) gilt zusätzlich eine Rufbereitschaft samstags 9–13 Uhr.",
        "",
        "## Enthalten",
        "",
        "- Überwachung von Servern, Firewall und Backup",
        "- Wartung, Updates und Störungsbeseitigung im genannten Zeitfenster",
        "- Zwei Vor-Ort-Termine je Quartal",
        "",
        "## Nicht enthalten",
        "",
        "- Betreuung der Kanzleisoftware selbst (Hersteller-Hotline)",
        "- Neue Arbeitsplätze und Umzüge — nach Aufwand",
        "- Schulungen",
      ].join("\n"),
    },
    {
      titel: "Homeoffice über den Terminalserver",
      ordner: "Abläufe",
      tags: ["Homeoffice", "Onboarding"],
      links: [{ art: "general_device", name: "SRV-TS01" }],
      text: [
        "# Homeoffice über den Terminalserver",
        "",
        "> Zum Abhaken je Person gibt es im selben Ordner das Dokument",
        "> **Runbook: Homeoffice-Zugang einrichten**. Hier steht, was bei dieser Kanzlei daran",
        "> besonders ist.",
        "",
        "## Grundsatz",
        "",
        "Es werden **keine** Mandantendaten auf private Geräte kopiert. Gearbeitet wird",
        "ausschließlich in der Sitzung auf `SRV-TS01`; Zwischenablage und Laufwerksumleitung sind",
        "in der Richtlinie abgeschaltet.",
        "",
        "## Einrichtung",
        "",
        "1. Benutzer in die Gruppe `RDS-Benutzer` aufnehmen.",
        "2. Zugriffslizenz prüfen — es sind 12 vorhanden, mehr gehen nicht gleichzeitig.",
        "3. Zwei-Faktor-Anmeldung über die App einrichten, gemeinsam mit der Person.",
        "4. Kanzleisoftware-Profil auf dem Terminalserver anlegen.",
        "",
        "## Häufige Rückfragen",
        "",
        "| Frage | Antwort |",
        "|---|---|",
        "| Drucken zu Hause? | Ja, über die Umleitung des Standarddruckers. |",
        "| Scannen? | Nein — Belege kommen über das Mandantenportal. |",
        "| Zweiter Bildschirm? | Ja, in den Sitzungseinstellungen aktivieren. |",
      ].join("\n"),
    },
  ],
  runbooks: [
    {
      titel: "Runbook: Homeoffice-Zugang einrichten",
      inhalt: "SSL-VPN auf der Sophos plus Terminalserver-Sitzung. Dauer etwa 20 Minuten.",
      steps: [
        "Benutzer in der VPN-Gruppe auf FW-KANZLEI freischalten",
        "VPN-Profil erzeugen und dem Mitarbeiter sicher übergeben",
        "Remotedesktop-Verknüpfung zu SRV-TS01 einrichten",
        "Kartenleser am privaten Gerät testen",
        "Zugang gemeinsam mit dem Mitarbeiter einmal durchspielen",
      ],
    },
    {
      titel: "Runbook: Jahreswechsel Kanzleisoftware",
      inhalt: "Jeweils im Januar, nach Freigabe durch die Partner. Vorher vollständiges Backup.",
      steps: [
        "Vollbackup von SRV-KANZLEI01 prüfen und zusätzlich manuell anstoßen",
        "Alle Arbeitsplätze abmelden lassen, Dienste anhalten",
        "Programmaktualisierung auf dem Server einspielen",
        "Aktualisierung an einem Arbeitsplatz testen, dann verteilen",
        "SmartCards und Zertifikate auf Gültigkeit prüfen",
      ],
    },
  ],
  assets: [
    {
      typ: "SSL-Zertifikat",
      name: "SSL — vpn.kanzlei-muster.example",
      tags: ["Kritisch"],
      werte: {
        common_name: "vpn.kanzlei-muster.example",
        aussteller: "Let's Encrypt R11",
        erneuerung: "Automatisch (ACME)",
        eingesetzt_auf: "Sophos XGS, SSL-VPN-Portal für das Homeoffice",
        gueltig_bis: datumInTagen(25),
      },
    },
    {
      typ: "Microsoft-365-Tenant",
      name: "Microsoft 365 — kanzlei-muster.example",
      tags: ["Cloud"],
      werte: {
        tenant_domain: "kanzlei-muster.example", lizenzmodell: "Business Premium", plaetze: 14,
        mfa_pflicht: true, admin_portal: "https://admin.microsoft.com",
        ansprechpartner: "it@kanzlei-muster.example",
        abrechnung_bis: datumInTagen(200),
      },
    },
    {
      typ: "Domain",
      name: "kanzlei-muster.example",
      tags: ["Ablauf prüfen"],
      werte: {
        domain: "kanzlei-muster.example", registrar: "Beispiel-Registrar GmbH",
        inhaber: "Kanzlei Muster & Partner, Stuttgart",
        nameserver: "ns1.beispiel-registrar.example\nns2.beispiel-registrar.example",
        auto_verlaengerung: true,
        ablauf: datumInTagen(40),
      },
    },
    {
      typ: "Backup-Job",
      name: "Kanzleidaten täglich",
      tags: ["Backup", "Kritisch"],
      werte: {
        quelle: "SRV-KANZLEI01 (Kanzleisoftware, Dokumente), SRV-TS01 (Profile)",
        ziel: "NAS-KANZLEI, wöchentlich zusätzlich außer Haus",
        verfahren: "Inkrementell", zeitplan: "täglich 21:00",
        aufbewahrung: "gesetzliche Aufbewahrungsfrist: zehn Jahre für die Jahresarchive",
        verschluesselt: true,
        letzter_rueckspieltest: datumInTagen(-25),
        naechster_rueckspieltest: datumInTagen(65),
      },
      refs: { geraet: { art: "general_device", name: "NAS-KANZLEI" } },
    },
    {
      typ: "Wartungsvertrag",
      name: "Wartungsvertrag Kanzlei Muster & Partner",
      tags: ["Vertrag"],
      werte: {
        anbieter: "Beispiel IT-Service GmbH", vertragsnummer: "WV-2024-0318",
        leistung: "Fernwartung, Vor-Ort-Einsätze nach Vereinbarung, Überwachung der Server und Sicherungen",
        reaktionszeit: "4 Stunden (kritisch), nächster Werktag (normal)",
        kuendigungsfrist: "drei Monate zum Laufzeitende",
        ansprechpartner: "service@it-beispiel.example",
        laufzeit_bis: datumInTagen(60),
      },
      refs: { vertragsdokument: { art: "document", name: "Wartungsvertrag & SLA" } },
    },
  ],
  relations: [
    { a: { art: "asset", name: "Kanzleidaten täglich" }, b: { art: "general_device", name: "NAS-KANZLEI" }, label: "sichert auf" },
    { a: { art: "asset", name: "Wartungsvertrag Kanzlei Muster & Partner" }, b: { art: "asset", name: "Kanzleidaten täglich" }, label: "deckt ab" },
  ],
};

// Runbooks sind seit Migration 021 keine eigene Gattung mehr: die Notizen mit Schritten sind
// Kundendokumente mit Markdown-Aufgabenzeilen geworden (`- [ ]`, abhakbar über
// POST /api/documents/:id/task). Die Demo-Daten behalten oben die lesbare Runbook-Form (Titel,
// Einleitung, Schritte) und werden genau hier, an einer Stelle, in Dokumente übersetzt — sonst
// stünde in der Quelldatei eine handgeschriebene Markdown-Wand statt eines Ablaufs.
const RUNBOOK_ORDNER = "Abläufe";

function runbookAlsDokument(r) {
  return {
    titel: r.titel,
    ordner: RUNBOOK_ORDNER,
    tags: ["Ablauf"],
    text: [
      `# ${r.titel}`,
      "",
      r.inhalt,
      "",
      "## Schritte",
      "",
      ...r.steps.map((s) => `- [ ] ${s}`),
      "",
      "Die Häkchen gelten für alle: wer eine Aufgabe abhakt, hakt sie für das ganze Team ab.",
    ].join("\n"),
  };
}

function mitAblaufDokumenten(c) {
  const { runbooks = [], documents = [], ...rest } = c;
  return { ...rest, documents: [...documents, ...runbooks.map(runbookAlsDokument)] };
}

// Zwei Tags für die Suche (Paket rl-suche-bericht): „Treffer: Tag“ in Kunde › Geräte, Alle Geräte und Strg+K.
// Auch bei schon angelegten Demo-Kunden nachgezogen (runHardwareAge).
const SEARCH_TAGS = [
  { customer: "Musterbau GmbH", name: "Mobil", general_devices: ["NB-HOFFMANN", "NB-SCHMITT", "NB-POLIER"] },
  { customer: "Zahnarztpraxis Dr. Beispiel", name: "Empfang", general_devices: ["PC-EMPFANG-01", "DRU-EMPFANG"] },
];

function mitHardwarealter(c) {
  const tags = [...(c.tags || [])];
  for (const t of SEARCH_TAGS) {
    if (t.customer === c.name && !tags.some((x) => x.name === t.name)) tags.push({ name: t.name, general_devices: t.general_devices, licenses: [] });
  }
  return { ...c, tags, devices: c.devices.map((d) => ({ ...d, anschaffung: demoAnschaffung(d.name) })) };
}

const DEMO_CUSTOMERS = [MUSTERBAU, PRAXIS, KANZLEI].map(mitAblaufDokumenten).map(mitHardwarealter);

// --- Zählwerk für Zusammenfassung und --dry-run -------------------------------------------------

function countCustomer(c) {
  const rackDevices = c.racks.reduce((n, r) => n + r.devices.length, 0);
  const connections = c.racks.reduce((n, r) => n + r.connections.length, 0);
  const ports = c.racks.reduce(
    (n, r) => n + r.devices.reduce((m, d) => m + (d.port_count || 0) + (d.sfp_port_count || 0), 0),
    0
  );
  return {
    locations: c.locations.length,
    network_overview: c.locations.length,
    wlans: c.locations.reduce((n, l) => n + l.wlans.length, 0),
    vlans: c.vlans.length,
    racks: c.racks.length,
    rack_devices: rackDevices,
    ports,
    connections,
    general_devices: c.devices.length,
    // Je Gerät (Doku-Gerät und Schrankgerät) ein Scan-Token für das Etikett (Migration 062).
    scan_tokens: c.devices.length + rackDevices,
    it_users: c.users.length,
    // Ein Datensatztyp seit Migration 021: die Provider-Liste sind Zugänge der Kategorie
    // "provider", die Zugangsdaten-Liste die übrigen Kategorien.
    access_credentials: c.credentials.length + c.providers.length,
    licenses: c.licenses.length,
    tags: c.tags.length,
    tag_assignments: c.tags.reduce((n, t) => n + t.general_devices.length + t.licenses.length, 0),
    documents: (c.documents || []).length,
    // Die abhakbaren Zeilen in den Dokumenten (früher: Notiz-Schritte). Gezählt wie der Renderer
    // sie erkennt — Zeilenanfang, Strich, Klammerpaar.
    document_tasks: (c.documents || []).reduce((n, d) => n + (d.text.match(/^- \[[ x]\] /gm) || []).length, 0),
    // Jedes Dokument bekommt beim Anlegen seine Fassung 1 in der Historie — genau wie über die
    // Oberfläche angelegt, damit ein Demo-Dokument von einem echten nicht zu unterscheiden ist.
    document_versions: (c.documents || []).length,
    document_links: (c.documents || []).reduce((n, d) => n + (d.links || []).length, 0),
    assets: (c.assets || []).length,
    relations: (c.relations || []).length,
  };
}

function totals(customers) {
  const sum = {};
  for (const c of customers) {
    for (const [k, v] of Object.entries(countCustomer(c))) sum[k] = (sum[k] || 0) + v;
  }
  return sum;
}

const COUNT_LABELS = {
  locations: "Standorte",
  network_overview: "Netzwerk-Übersichten",
  wlans: "WLANs",
  vlans: "VLANs",
  racks: "Schränke",
  rack_devices: "Geräte im Schrank",
  ports: "Ports",
  connections: "Verbindungen",
  general_devices: "Geräte (IT-Dokumentation)",
  scan_tokens: "Scan-Tokens (Geräte-Etiketten)",
  it_users: "Benutzer",
  access_credentials: "Zugänge",
  licenses: "Lizenzen",
  tags: "Tags",
  tag_assignments: "Tag-Zuordnungen",
  documents: "Dokumente",
  document_tasks: "Aufgaben in Dokumenten",
  document_versions: "Dokument-Fassungen",
  document_links: "Dokument-Verknüpfungen",
  assets: "Assets",
  relations: "Verknüpfungen",
};

function formatCounts(counts, indent) {
  const width = Math.max(...Object.values(COUNT_LABELS).map((l) => l.length));
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${indent}${(COUNT_LABELS[k] || k).padEnd(width)}  ${String(v).padStart(4)}`)
    .join("\n");
}

// Fachboden im Demo-Schrank (runBodenDemo), ebenfalls einmalig und außerhalb der Zählwerke.
function bodenDemoLine() {
  const names = DEMO_BODEN.desks.map((d) => `${d.name} (${d.library_model})`).join(", ");
  return `Zusätzlich im Demo-Schrank vorn/hinten: Fachboden "${DEMO_BODEN.shelf.name}" (${DEMO_BODEN.shelf.height_u} HE ab HE ${DEMO_BODEN.shelf.position_u}, hinten) mit ${names} und ${DEMO_BODEN.connections.length} Kabeln.`;
}

// Der Demo-Schrank vorn/hinten kommt einmalig bei Musterbau dazu (runSchrankDemo) und steht nicht in den Zählwerken je Kunde.
function schrankDemoLine() {
  const rear = DEMO_SCHRANK.devices.filter((d) => d.mount_side === "rear").length;
  const purposes = [...new Set(DEMO_SCHRANK.connections.map((c) => c.purpose || "daten"))].join(", ");
  return `Zusätzlich, einmalig und nicht in der Summe oben (bei "${MUSTERBAU.name}"): Schrank "${DEMO_SCHRANK.name}" mit ${DEMO_SCHRANK.devices.length} Geräten, davon ${rear} hinten, und ${DEMO_SCHRANK.connections.length} Kabeln (${purposes}).`;
}

function dryRunReport(customers) {
  const lines = [
    "doku Demo-Seed — Vorschau (--dry-run). Es wird nichts geschrieben.",
    "",
    `${customers.length} Kunden würden angelegt (sofern es sie noch nicht gibt):`,
    "",
  ];
  for (const c of customers) {
    lines.push(`Kunde: ${c.name} — ${c.branche} (${c.domain})`);
    lines.push(formatCounts(countCustomer(c), "  "));
    lines.push("");
  }
  lines.push("Gesamt:");
  lines.push(formatCounts(totals(customers), "  "));
  lines.push("");
  lines.push(schrankDemoLine());
  lines.push(bodenDemoLine());
  lines.push(raumDemoLine());
  lines.push(patchDemoLine());
  lines.push(schrankZustandDemoLine());
  lines.push(schrankPruefAbstandDemoLine());
  lines.push(planungDemoLine());
  lines.push("");
  lines.push(`Hardwarealter: ${customers.reduce((n, c) => n + c.devices.length, 0)} Geräte bekommen ein Anschaffungsdatum (0,5 bis 7 Jahre zurück, je Gerätename fest), `
    + `dazu die Tags ${SEARCH_TAGS.map((t) => `"${t.name}" (${t.customer})`).join(" und ")} für die Suche.`);
  lines.push("");
  lines.push("Vorhandene Kunden gleichen Namens werden übersprungen; fremde Daten werden nie verändert.");
  return lines.join("\n");
}

const HELP = `doku Demo-Seed

Legt drei frei erfundene Demo-Kunden mit Standorten, Netzwerk-Übersicht, WLANs, Geräten,
Benutzern, Zugängen (Kategorien Provider/Anwendung/Portal), Lizenzen, Tags, Kundendokumenten
(mit Fassung 1 in der Historie, Verknüpfungen auf Geräte und Standorte sowie Abläufen mit
abhakbaren Aufgaben), flexiblen Assets (SSL-Zertifikat, Microsoft-365-Tenant, Domain,
Backup-Job, Wartungsvertrag) samt beidseitigen Verknüpfungen und (bei zwei Kunden)
einem Serverschrank samt Ports und Verbindungen an.

Danach hängt es an diese drei Kunden die RMM- und Betriebsdaten (seed-demo-rmm.js): Agenten
mit gestaffelten Lebenszeichen, Messwerte, Alarme (offen/bestätigt/unterdrückt/behoben),
Checks, Vorfälle (einer offen, einer abgeschlossen), Skripte und Jobs mit Läufen, Befehle,
Patches samt Freigaben und Sperre, Wartungsfenster, Richtlinien, Gerätegruppen, Alarmregeln
(ausgeschaltet) mit Benachrichtigungsprotokoll, Neustart-Rückfragen, Fern-/Terminal-Sitzungen,
Dateiübertragungen, BitLocker/LAPS, Software, SNMP, Netzwerk-Scan, Abgleich-Vorschläge,
einen Microsoft-365-Tenant samt Vorschlägen, Fristen-Erinnerungen (eine Frist abgelaufen),
einen Papierkorb-Eintrag, ein laufendes Kunden-Offboarding und Passwort-Historie.
Zum Schluss schaltet es bei Musterbau die Bedenkzeit für riskante RMM-Aktionen ein und ergänzt
bei Bedarf einen Berichtsverlauf für den Vormonat (Datensicherungsläufe, eine beseitigte Bedrohung,
installierte Updates, zwei Alarme), damit der Monatsbericht im Service Desk alle Abschnitte füllt (idempotent),
und legt einen Bereitschaftsplan samt Alarmregel mit zwei Eskalationsstufen an (einmal, Marke am Kunden).
Bei Musterbau kommt ein zweiter Schrank mit Geräten vorn und hinten, zwei Steckdosenleisten
(Kreis A und B) und Kabeln verschiedener Zwecke dazu (einmal, am Schranknamen erkannt), darin Dosen,
reservierte und defekte Anschlüsse und eine abgeschlossene Prüfung vor Ort. Die Kabel sind nummeriert, und
ein Switch mit zwei Kabeln ist geplant.
Die Geräte tragen ein Anschaffungsdatum (0,5 bis 7 Jahre zurück, für Hardwarealter in Tabelle und Monatsbericht)
und zwei Tags für die Suche; bei schon angelegten Demo-Kunden werden beide nachgezogen (nur leere Felder).

Aufruf:
  node seed-demo.js              Demo-Kunden anlegen (idempotent)
  node seed-demo.js --dry-run    nur anzeigen, was angelegt würde — ohne Datenbank; ist PGPASSWORD
                                 gesetzt, liest es zusätzlich (nur lesend), was die Bereinigung ändern würde
  node seed-demo.js --help       diese Hilfe

Verhalten:
  * Ein Kunde, den es unter demselben Namen schon gibt, wird vollständig übersprungen.
  * Die RMM-Daten bekommt ein Demo-Kunde genau einmal, und nur, wenn seed-demo.js ihn selbst
    angelegt hat (Marke im Prüfprotokoll). Zweiter Lauf: „RMM-Daten bereits vorhanden“.
  * Erfundene RMM-Daten bekommen nur Agenten, die der Seed selbst angelegt hat — ein echter Rechner,
    der in einen Demo-Kunden eingeschrieben ist, bleibt unberührt.
  * Es wird ausschließlich eingefügt — kein UPDATE, kein DELETE an bestehenden Daten. Ausnahmen:
    der Papierkorb-Eintrag entsteht über trash.moveToTrash() an einem eigens dafür angelegten
    Datensatz, genau wie beim Löschen in der Oberfläche; die Bereinigung löscht Demo-Hardware an
    echten Agenten in Demo-Kunden und benennt die frühere Demo-Regel „Gesundheit unter 40“ um.
  * Nichts Kundenübergreifendes (keine globalen Checks, Richtlinien, Patch-Freigaben, Skripte,
    Agent-Releases); Alarmregeln der Demo-Kunden sind ausgeschaltet.
  * Passwortfelder werden wie in der App über crypto-fields.js verschlüsselt (AES-256-GCM
    mit AAD-Bindung an Tabelle, Spalte und Kunde). Dafür muss DOKU_ENCRYPTION_KEY gesetzt sein.
  * Die Ablaufdaten der Assets liegen relativ zum Lauf (z. B. Domain in 40 Tagen), damit die
    Ablauf-Ansicht in einer Vorführung immer etwas zu zeigen hat. Dasselbe gilt für die Garantie
    zweier Musterbau-Notebooks (in 15 und in 60 Tagen — beide im Standardzeitraum von 90 Tagen —,
    Fristart „Garantie“, Paket P17 fristen); bei Demo-Kunden, die es schon gab, füllt der Lauf ein leeres
    Garantiedatum nach und zieht den früheren Seed-Wert von NB-SCHMITT (200 Tage) auf 60 Tage (ein
    anderes gesetztes Datum bleibt).

Umgebung (wie bei server.js): PGHOST, PGUSER, PGPASSWORD, PGDATABASE, DOKU_ENCRYPTION_KEY.
`;

// --- Schreiblauf --------------------------------------------------------------------------------

function enc(table, field, customerId, value) {
  return encryptField(value || "", fieldAad(table, field, customerId));
}

async function insertCustomer(client, c) {
  const { rows } = await client.query(
    `INSERT INTO customers (name, notes) VALUES ($1, $2) RETURNING id`,
    [c.name, c.notes]
  );
  const customerId = rows[0].id;

  const locationIds = new Map();
  for (const loc of c.locations) {
    const res = await client.query(
      `INSERT INTO locations (customer_id, name, notes) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, loc.name, loc.notes]
    );
    const locationId = res.rows[0].id;
    locationIds.set(loc.name, locationId);

    const o = loc.overview;
    await client.query(
      `INSERT INTO network_overview
         (location_id, customer_id, telefonanlage, telefonanlage_link, mailsystem, azure_connect,
          oeffentliche_ip, ip_adressbereich, dhcp_bereich, dns, gateway, domaene, domaenen_admin,
          backup, managed_service, cloud_bundle, domaenen_admin_passwort, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, now())`,
      [
        locationId,
        customerId,
        o.telefonanlage || "",
        o.telefonanlage_link || "",
        o.mailsystem || "",
        o.azure_connect || "",
        o.oeffentliche_ip || "",
        o.ip_adressbereich || "",
        o.dhcp_bereich || "",
        o.dns || "",
        o.gateway || "",
        o.domaene || "",
        o.domaenen_admin || "",
        o.backup || "",
        o.managed_service || "",
        o.cloud_bundle || "",
        enc("network_overview", "domaenen_admin_passwort", customerId, o.domaenen_admin_passwort),
      ]
    );

    for (const w of loc.wlans) {
      await client.query(
        `INSERT INTO wlans (location_id, ssid, passwort, verschluesselung, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [locationId, w.ssid, enc("wlans", "passwort", customerId, w.passwort), w.verschluesselung, ACTOR]
      );
    }
  }

  for (const v of c.vlans) {
    await client.query(
      `INSERT INTO vlans (customer_id, vlan_id, name, bemerkung, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [customerId, v.vlan_id, v.name, enc("vlans", "bemerkung", customerId, v.bemerkung), ACTOR]
    );
  }

  // Geräte der IT-Dokumentation. Der Hersteller hat keine eigene Spalte (die App leitet ihn sonst
  // aus der MAC-Adresse ab) — er steht deshalb, wie von Hand gepflegt, vorn in den Bemerkungen.
  const generalDeviceIds = new Map();
  for (const d of c.devices) {
    const res = await client.query(
      `INSERT INTO general_devices
         (customer_id, ip_adresse, name, geraetetyp, standort, username, passwort, os, mac_adresse,
          bemerkungen, location_id, created_by, scan_token, warranty_until, anschaffungsdatum)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [
        customerId,
        d.ip,
        d.name,
        d.typ,
        d.ort,
        d.user || "",
        enc("general_devices", "passwort", customerId, d.pw),
        d.os || "",
        d.mac || "",
        d.hersteller ? `Hersteller: ${d.hersteller}. ${d.note || ""}`.trim() : d.note || "",
        locationIds.get(d.ort) || null,
        ACTOR,
        demoScanToken(c.name, d.name, "general"),
        // Garantieende (P17 fristen): relativ zum Lauf, damit die Fristen-Zentrale etwas zeigt.
        d.garantie || "",
        // Hardwarealter (Migration 073).
        d.anschaffung || "",
      ]
    );
    generalDeviceIds.set(d.name, res.rows[0].id);
  }

  for (const u of c.users) {
    await client.query(
      `INSERT INTO it_users (customer_id, benutzer, passwort, email, geraet, sonstiges,
                             linked_general_device_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        customerId,
        u.benutzer,
        enc("it_users", "passwort", customerId, u.pw),
        u.email,
        u.geraet || "",
        u.sonstiges || "",
        // Dieselbe Verknüpfung, die autoLinkGeneralDevice() in server.js beim Anlegen über die
        // Oberfläche zieht — hier direkt gesetzt, weil der Gerätename im Seed ohnehin exakt passt.
        generalDeviceIds.has(u.geraet) ? String(generalDeviceIds.get(u.geraet)) : "",
        ACTOR,
      ]
    );
  }

  // Zugänge (Migration 021): Provider und Zugangsdaten sind eine Tabelle, unterschieden nur durch
  // `kategorie`. Die Feldabbildung ist dieselbe, die der Datenschritt für die echten Bestände
  // benutzt (data-migrations.js): anbieter→anwendung, benutzername→benutzer, link→portal,
  // sonstiges→bemerkung.
  const zugaenge = [
    ...c.providers.map((p) => ({
      kategorie: "provider",
      anwendung: p.anbieter,
      portal: p.link || "",
      benutzer: p.benutzername,
      pw: p.pw,
      bemerkung: p.sonstiges || "",
      kundennummer: p.kundennummer || "",
    })),
    ...c.credentials.map((a) => ({
      kategorie: a.kategorie || "anwendung",
      anwendung: a.anwendung,
      portal: a.portal,
      benutzer: a.benutzer,
      pw: a.pw,
      bemerkung: a.bemerkung || "",
      kundennummer: a.kundennummer || "",
    })),
  ];
  for (const z of zugaenge) {
    await client.query(
      `INSERT INTO access_credentials (customer_id, kategorie, anwendung, portal, benutzer, passwort,
                                       bemerkung, kundennummer, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        customerId,
        z.kategorie,
        z.anwendung,
        z.portal,
        z.benutzer,
        enc("access_credentials", "passwort", customerId, z.pw),
        z.bemerkung,
        z.kundennummer,
        ACTOR,
      ]
    );
  }

  const licenseIds = new Map();
  for (const l of c.licenses) {
    const res = await client.query(
      `INSERT INTO licenses (customer_id, produkt, lizenz, ablaufdatum, sonstiges, installiert_auf,
                             bemerkung_user_passwort, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        customerId,
        l.produkt,
        l.lizenz,
        l.ablaufdatum || "",
        l.sonstiges || "",
        l.installiert_auf || "",
        enc("licenses", "bemerkung_user_passwort", customerId, l.bemerkung),
        ACTOR,
      ]
    );
    licenseIds.set(l.produkt, res.rows[0].id);
  }

  for (const t of c.tags) {
    const res = await client.query(
      `INSERT INTO tags (customer_id, name, created_by) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, t.name, ACTOR]
    );
    const tagId = res.rows[0].id;
    const assignments = [
      ...t.general_devices.map((n) => ["general_device", generalDeviceIds.get(n)]),
      ...t.licenses.map((n) => ["license", licenseIds.get(n)]),
    ];
    for (const [entityType, entityId] of assignments) {
      if (!entityId) continue;
      await client.query(
        `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by) VALUES ($1, $2, $3, $4)`,
        [tagId, entityType, entityId, ACTOR]
      );
    }
  }

  // Kundendokumente (2026-09-21; seit Migration 021 sind auch die Abläufe/Runbooks welche). Derselbe Schreibweg wie die App: Slug aus dem Titel, Fassung 1
  // in document_versions, Verknüpfungen über die oben gemerkten Ids. Ein Ziel, das es nicht gibt,
  // ist ein Tippfehler in den Demo-Daten und soll auffallen — deshalb ein Fehler, kein stilles
  // Überspringen (dasselbe Vorgehen wie bei den Verbindungen weiter unten).
  const documentIds = new Map(); // Titel -> documents.id, für die Verweisfelder der Assets
  for (const d of c.documents || []) {
    const res = await client.query(
      `INSERT INTO documents (customer_id, title, slug, body_md, folder, tags_json, pinned, version, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 1, $8, $8) RETURNING id`,
      [customerId, d.titel, documents.slugify(d.titel), d.text, d.ordner || "", JSON.stringify(d.tags || []), !!d.pinned, ACTOR]
    );
    const documentId = res.rows[0].id;
    documentIds.set(d.titel, documentId);
    await client.query(
      `INSERT INTO document_versions (document_id, version, title, body_md, saved_by, summary)
       VALUES ($1, 1, $2, $3, $4, 'Angelegt')`,
      [documentId, d.titel, d.text, ACTOR]
    );
    for (const link of d.links || []) {
      const entityId =
        link.art === "general_device" ? generalDeviceIds.get(link.name) : link.art === "location" ? locationIds.get(link.name) : null;
      if (!entityId) throw new Error(`Demo-Dokument „${d.titel}“ verweist auf ein unbekanntes Ziel: ${link.art} ${link.name}`);
      await client.query(
        `INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, $2, $3)`,
        [documentId, link.art, entityId]
      );
    }
  }

  // Flexible Assets (2026-09-21). Die Typen kommen aus Migration 015 und existieren global; fehlt
  // einer, ist die Migration nicht gelaufen — dann soll der Seed abbrechen und nicht drei Kunden
  // ohne Assets hinterlassen. Die Werte laufen durch dieselbe Prüfung wie die Route, damit ein
  // Tippfehler in den Demo-Daten hier auffällt und nicht erst in der Oberfläche.
  const assetIds = new Map(); // Name -> assets.id
  if ((c.assets || []).length > 0) {
    const typeRows = await client.query(`SELECT id, name, fields_json FROM asset_types`);
    const typesByName = new Map(typeRows.rows.map((t) => [t.name, t]));

    for (const a of c.assets) {
      const type = typesByName.get(a.typ);
      if (!type) throw new Error(`Demo-Asset „${a.name}“ verlangt den Asset-Typ „${a.typ}“, den es nicht gibt.`);

      // Verweisfelder erst jetzt auflösen: vorher gibt es die Ziel-IDs noch nicht.
      const werte = { ...a.werte };
      for (const [feld, ziel] of Object.entries(a.refs || {})) {
        if (ziel.art === "general_device") {
          const id = generalDeviceIds.get(ziel.name);
          if (!id) throw new Error(`Demo-Asset „${a.name}“ verweist auf ein unbekanntes Gerät: ${ziel.name}`);
          werte[feld] = `general_device:${id}`;
        } else if (ziel.art === "document") {
          const id = documentIds.get(ziel.name);
          if (!id) throw new Error(`Demo-Asset „${a.name}“ verweist auf ein unbekanntes Dokument: ${ziel.name}`);
          werte[feld] = id;
        } else {
          throw new Error(`Demo-Asset „${a.name}“: unbekannte Verweisart ${ziel.art}`);
        }
      }

      const checked = assetsLib.validateValues(type.fields_json, werte);
      if (!checked.ok) throw new Error(`Demo-Asset „${a.name}“ ist ungültig: ${checked.error}`);

      const res = await client.query(
        `INSERT INTO assets (customer_id, type_id, name, values_json, tags_json, notes, created_by, updated_by)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $7) RETURNING id`,
        [customerId, type.id, a.name, JSON.stringify(checked.values), JSON.stringify(a.tags || []), a.bemerkung || "", ACTOR]
      );
      assetIds.set(a.name, res.rows[0].id);
    }
  }

  // Beidseitige Verknüpfungen. Normalisiert über dieselbe Funktion wie die Route — sonst könnte der
  // Seed ein Paar in der „falschen" Reihenfolge anlegen und ein späteres Hinzufügen über die
  // Oberfläche liefe in den Unique-Index statt in die vorhandene Kante.
  for (const r of c.relations || []) {
    const resolve = (end) => {
      if (end.art === "asset") return assetIds.get(end.name);
      if (end.art === "general_device") return generalDeviceIds.get(end.name);
      if (end.art === "license") return licenseIds.get(end.name);
      if (end.art === "location") return locationIds.get(end.name);
      if (end.art === "document") return documentIds.get(end.name);
      return null;
    };
    const aId = resolve(r.a);
    const bId = resolve(r.b);
    if (!aId || !bId) throw new Error(`Demo-Verknüpfung zeigt auf ein unbekanntes Ziel: ${r.a.name} ↔ ${r.b.name}`);
    const pair = assetsLib.normalizePair(r.a.art, aId, r.b.art, bId);
    await client.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [customerId, pair.a_type, pair.a_id, pair.b_type, pair.b_id, r.label || "", ACTOR]
    );
  }

  for (const rack of c.racks) {
    const res = await client.query(
      `INSERT INTO racks (customer_id, name, height_u, location_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [customerId, rack.name, rack.height_u, locationIds.get(rack.location) || null]
    );
    const rackId = res.rows[0].id;
    const portIds = new Map(); // "<Gerätename>#<Portnummer>" -> ports.id

    for (const d of rack.devices) {
      const portCount = d.port_count || 0;
      const sfpCount = d.sfp_port_count || 0;
      const devRes = await client.query(
        `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count,
                              poe, know_url, power_source, scan_token)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '', $9, $10) RETURNING id`,
        [rackId, d.name, d.type, d.position_u, d.height_u || 1, portCount, sfpCount, !!d.poe, d.power_source || "", demoScanToken(c.name, d.name, "rack")]
      );
      const deviceId = devRes.rows[0].id;
      // Dieselben zwei Sammel-INSERTs wie die Geräte-Route in server.js (nicht eine Abfrage je Port).
      if (portCount > 0) {
        await client.query(
          `INSERT INTO ports (device_id, port_number, kind) SELECT $1, n, 'rj45' FROM generate_series(1, $2) AS n`,
          [deviceId, portCount]
        );
      }
      if (sfpCount > 0) {
        await client.query(
          `INSERT INTO ports (device_id, port_number, kind) SELECT $1, $2 + n, 'sfp' FROM generate_series(1, $3) AS n`,
          [deviceId, portCount, sfpCount]
        );
      }
      const ports = await client.query(`SELECT id, port_number FROM ports WHERE device_id = $1`, [deviceId]);
      for (const p of ports.rows) portIds.set(`${d.name}#${p.port_number}`, p.id);
    }

    for (const conn of rack.connections) {
      const portA = portIds.get(`${conn.a[0]}#${conn.a[1]}`);
      const portB = portIds.get(`${conn.b[0]}#${conn.b[1]}`);
      if (!portA || !portB) throw new Error(`Demo-Verbindung zeigt auf einen Port, den es nicht gibt: ${conn.a.join(" Port ")} / ${conn.b.join(" Port ")}`);
      await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, vlan, cable_type, speed, note, created_by, trunk, tagged_vlans)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [portA, portB, conn.vlan == null ? null : conn.vlan, conn.cable_type || "", conn.speed || "", conn.note || "", ACTOR, !!conn.trunk, conn.tagged_vlans || ""]
      );
    }
  }

  // Ein Eintrag im Prüfprotokoll, damit im Verlauf sichtbar ist, woher dieser Kunde stammt —
  // dieselbe Tabelle, die jede App-Route beim Anlegen eines Kunden auch beschreibt.
  await client.query(
    `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
     VALUES ($1, $2, 'customer', $2, 'created', $3, $4)`,
    [customerId, c.name, "Demo-Datensatz aus seed-demo.js (frei erfunden, keine echten Kundendaten)", ACTOR]
  );

  return customerId;
}

async function run() {
  // Erst hier geladen: `--dry-run` und `--help` sollen ohne node_modules und ohne Datenbank
  // funktionieren (der Unit-Test in der CI läuft genau so).
  const { Pool } = require("pg");
  const pool = new Pool({
    host: process.env.PGHOST || "postgresql",
    user: process.env.PGUSER || "doku",
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE || "doku",
  });

  const created = [];
  let skipped = 0;
  let rmmResult = { seeded: 0, skipped: 0, total: {} };
  try {
    for (const c of DEMO_CUSTOMERS) {
      // Ein Kunde gleichen Namens — auch ein bereits gelöschter — bedeutet: Finger weg.
      const existing = await pool.query(`SELECT id FROM customers WHERE lower(name) = lower($1) LIMIT 1`, [c.name]);
      if (existing.rows.length > 0) {
        console.log(`übersprungen: "${c.name}" ist bereits vorhanden (Kunde #${existing.rows[0].id}).`);
        skipped++;
        continue;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const id = await insertCustomer(client, c);
        await client.query("COMMIT");
        console.log(`angelegt: "${c.name}" (Kunde #${id})`);
        console.log(formatCounts(countCustomer(c), "    "));
        created.push(c);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    rmmResult = await runRmm(pool);
    await runSwUpdates(pool);
    await runBackups(pool);
    await runAv(pool);
    await runReconcile(pool);
    await runHealth(pool);
    await runGrundschutz(pool);
    await runMaintenance(pool);
    await runTimeline(pool);
    await runAutomation(pool);
    await runSignatur(pool);
    await runHardware(pool);
    await runNachzugBereinigung(pool);
    await runBedenkzeit(pool);
    await runReportHistory(pool);
    await runTicketLabelFix(pool);
    await runWarranty(pool);
    await runHardwareAge(pool);
    await runBereitschaft(pool);
    await runSchrankDemo(pool);
    await runBodenDemo(pool);
    await runRaumDemo(pool);
    await runPatchDemo(pool);
    await runSchrankZustandDemo(pool);
    await runSchrankPruefAbstandDemo(pool);
    await runPlanungDemo(pool);
  } finally {
    await pool.end();
  }

  console.log("");
  console.log(`Fertig: ${created.length} Kunde(n) angelegt, ${skipped} übersprungen.`);
  if (created.length > 0) {
    console.log("Gesamtbestand dieses Laufs:");
    console.log(formatCounts(totals(created), "  "));
  }
  console.log(`RMM-Daten: ${rmmResult.seeded} Kunde(n) befüllt, ${rmmResult.skipped} übersprungen.`);
  if (rmmResult.seeded > 0) console.log(formatRmmCounts(rmmResult.total, "  "));
}

// Dritte Stufe (Härtung Welle 3): Bedenkzeit für riskante RMM-Aktionen bei Musterbau einschalten,
// damit „Sperren" oder PowerShell auf einem Demo-Server den Antrag mit Restzeit und „Abbrechen"
// zeigt. Eigene Stufe statt in seed-demo-rmm.js: die dortige Marke gibt es bei den schon befüllten
// Demo-Kunden längst — so kommt der Schalter auch dort an. Idempotent (ON CONFLICT DO NOTHING:
// wer die Bedenkzeit am Demo-Kunden von Hand ausgeschaltet hat, behält das). Nur ein Kunde aus
// diesem Seed, nie ein echter gleichen Namens.
async function runBedenkzeit(pool) {
  const own = await pool.query(
    `SELECT c.id FROM customers c
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2
                     AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR]);
  if (!own.rows.length) return;
  const r = await pool.query(
    `INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, $2) ON CONFLICT (customer_id) DO NOTHING`,
    [own.rows[0].id, ACTOR]);
  console.log(r.rowCount ? `Bedenkzeit eingeschaltet: "${MUSTERBAU.name}"` : `Bedenkzeit: "${MUSTERBAU.name}" hat den Schalter schon (unverändert).`);
}

// Schrank mit Vorder- und Rückseite (Schrank Stufe 1, 2026-12-19): ein zweiter Schrank bei
// Musterbau mit Geräten vorn und hinten, Einbautiefen, Leistung, zwei Steckdosenleisten (Kreis A
// und B, hinten) und Kabeln verschiedener Zwecke, auch Strom. Eigene Stufe statt in
// MUSTERBAU.racks: die Demo-Kunden gibt es auf den Servern längst, insertCustomer läuft dort nicht
// mehr. Idempotent über den Schranknamen beim eigenen Musterbau (nie ein echter gleichen Namens).
// Portnummern wie die Route: erst RJ45, dann SFP, dann Strom (port_count + sfp + 1 …).
const DEMO_SCHRANK = {
  name: "Netzwerkschrank Bürotrakt (vorn/hinten)",
  height_u: 12,
  depth_mm: 800,
  location: "Zentrale Ulm",
  devices: [
    // library_model (Stufe 2): Modell der Bibliothek, bestimmt die Lage der Ports in der Ansicht.
    { name: "Patchfeld Büro 1. OG", type: "patchpanel", position_u: 1, height_u: 1, mount_side: "front", depth_mm: 120, port_count: 24, library_model: "generic-patch-24" },
    { name: "Switch Büro 1. OG", type: "switch", position_u: 2, height_u: 1, mount_side: "front", depth_mm: 250, power_w: 45, port_count: 24, sfp_port_count: 2, poe: true, power_port_count: 1, library_model: "generic-switch-24-poe" },
    { name: "Switch Management", type: "switch", position_u: 3, height_u: 1, mount_side: "front", depth_mm: 200, power_w: 15, port_count: 8, power_port_count: 1, library_model: "generic-switch-8" },
    { name: "Server HV-02 (Hyper-V)", type: "server", position_u: 5, height_u: 2, mount_side: "front", depth_mm: 650, power_w: 320, port_count: 5, sfp_port_count: 2, power_port_count: 2, library_model: "generic-server-2u" },
    { name: "NAS-02 (Replikat)", type: "server", position_u: 8, height_u: 2, mount_side: "front", depth_mm: 500, port_count: 2, power_port_count: 1, library_model: "generic-nas-2u-12bay" },
    { name: "Steckdosenleiste A", type: "other", position_u: 11, height_u: 1, mount_side: "rear", depth_mm: 60, power_port_count: 8, library_model: "generic-pdu-8-c13" },
    { name: "Steckdosenleiste B", type: "other", position_u: 12, height_u: 1, mount_side: "rear", depth_mm: 60, power_port_count: 8, library_model: "generic-pdu-8-c13" },
    { name: "Patchfeld Glasfaser", type: "patchpanel", position_u: 1, height_u: 1, mount_side: "rear", depth_mm: 100, port_count: 12, library_model: "generic-patch-12" },
  ],
  connections: [
    { a: ["Patchfeld Büro 1. OG", 1], b: ["Switch Büro 1. OG", 1], purpose: "", vlan: 10, cable_type: "Cat6a", length_cm: 30, note: "Büro 1.01" },
    { a: ["Patchfeld Büro 1. OG", 2], b: ["Switch Büro 1. OG", 2], purpose: "", vlan: 20, cable_type: "Cat6a", length_cm: 30, note: "Telefon 1.01" },
    { a: ["Switch Büro 1. OG", 25], b: ["Server HV-02 (Hyper-V)", 6], purpose: "uplink", cable_type: "DAC", speed: "10 Gbit/s", length_cm: 100, trunk: true, tagged_vlans: "10,20" },
    { a: ["Switch Büro 1. OG", 26], b: ["Patchfeld Glasfaser", 1], purpose: "uplink", cable_type: "LWL", speed: "10 Gbit/s", length_cm: 150, note: "Uplink Serverschrank Technikraum" },
    { a: ["Switch Management", 1], b: ["Server HV-02 (Hyper-V)", 5], purpose: "management", vlan: 99, cable_type: "Cat6a", length_cm: 100, note: "iDRAC" },
    { a: ["Server HV-02 (Hyper-V)", 7], b: ["NAS-02 (Replikat)", 1], purpose: "storage", cable_type: "Cat6a", speed: "1 Gbit/s", length_cm: 100, note: "iSCSI" },
    { a: ["Server HV-02 (Hyper-V)", 8], b: ["Steckdosenleiste A", 1], purpose: "strom_a", cable_type: "Kaltgeräte C13/C14", length_cm: 150 },
    { a: ["Server HV-02 (Hyper-V)", 9], b: ["Steckdosenleiste B", 1], purpose: "strom_b", cable_type: "Kaltgeräte C13/C14", length_cm: 150 },
    { a: ["Switch Büro 1. OG", 27], b: ["Steckdosenleiste A", 2], purpose: "strom_a", cable_type: "Kaltgeräte C13/C14", length_cm: 100 },
    { a: ["Switch Management", 9], b: ["Steckdosenleiste B", 2], purpose: "strom_b", cable_type: "Kaltgeräte C13/C14", length_cm: 100 },
    { a: ["NAS-02 (Replikat)", 3], b: ["Steckdosenleiste A", 3], purpose: "strom_a", cable_type: "Kaltgeräte C13/C14", length_cm: 100 },
  ],
};

// Fachboden mit Tischgeräten (Herstellervorlagen + Böden, 2026-12-20): hinten in HE 7–10, 300 mm tief — vorn
// stecken dort nur das NAS (500 mm) und freie HE, zusammen passen sie in die 800 mm des Schranks. Darauf eine
// FRITZ!Box 7690 und eine Synology DS224+ (Herstellermodelle, Ports mit Namen und Sonderanschlüssen wie die Route).
const DEMO_BODEN = {
  shelf: { name: "Fachboden Router/NAS", type: "other", position_u: 7, height_u: 4, mount_side: "rear", depth_mm: 300, library_model: "generic-fachboden-1u-400" },
  desks: [
    { name: "FRITZ!Box 7690 (Internet)", type: "router", shelf_x_mm: 0, library_model: "fritzbox-7690" },
    { name: "NAS-03 Büro (DS224+)", type: "server", shelf_x_mm: 270, library_model: "synology-ds224p" },
  ],
  connections: [
    { a: ["FRITZ!Box 7690 (Internet)", 2], b: ["Switch Büro 1. OG", 24], purpose: "uplink", cable_type: "Cat6a", length_cm: 150, note: "Internet" },
    { a: ["NAS-03 Büro (DS224+)", 1], b: ["Switch Büro 1. OG", 23], purpose: "storage", cable_type: "Cat6a", length_cm: 150 },
    { a: ["FRITZ!Box 7690 (Internet)", 5], b: ["Steckdosenleiste A", 4], purpose: "strom_a", cable_type: "Netzteil", length_cm: 100 },
    { a: ["NAS-03 Büro (DS224+)", 3], b: ["Steckdosenleiste B", 3], purpose: "strom_b", cable_type: "Netzteil", length_cm: 100 },
  ],
};

// Ports eines Tischgeräts nach seinem Herstellermodell: zählende Ports mit Namen, dann Sonderanschlüsse ab EXTRA_BASE.
function demoBodenPorts(modelId) {
  const LIB = require("./public/racks-library");
  const m = LIB.findModel(modelId);
  const c = LIB.modelCounts(m);
  const names = LIB.coreNames(m);
  const out = [];
  const label = (v) => (v && !/^\d+$/.test(v) ? v : null);
  for (let n = 1; n <= c.port_count; n++) out.push({ port_number: n, kind: "rj45", label: label(names.rj45[n - 1]) });
  for (let n = 1; n <= c.sfp_port_count; n++) out.push({ port_number: c.port_count + n, kind: "sfp", label: label(names.sfp[n - 1]) });
  for (let n = 1; n <= c.power_port_count; n++) out.push({ port_number: c.port_count + c.sfp_port_count + n, kind: "power", label: label(names.power[n - 1]) });
  LIB.extraPorts(m).forEach((e, i) => out.push({ port_number: LIB.EXTRA_BASE + i, kind: e.kind, label: e.label }));
  return { model: m, counts: c, ports: out };
}

async function runBodenDemo(pool) {
  const rack = await pool.query(
    `SELECT r.id FROM racks r JOIN customers c ON c.id = r.customer_id
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL AND r.name = $2
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $3 AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY r.id LIMIT 1`, [MUSTERBAU.name, DEMO_SCHRANK.name, ACTOR]);
  if (!rack.rows.length) return;
  const rackId = rack.rows[0].id;
  const have = await pool.query(`SELECT 1 FROM devices WHERE rack_id = $1 AND name = $2`, [rackId, DEMO_BODEN.shelf.name]);
  if (have.rows.length) {
    console.log(`Fachboden: "${DEMO_BODEN.shelf.name}" gibt es schon (unverändert).`);
    return;
  }
  const sh = DEMO_BODEN.shelf;
  const busy = await pool.query(
    `SELECT name FROM devices WHERE rack_id = $1 AND shelf_id IS NULL AND mount_side = $2
        AND position_u < $3::int + $4::int AND $3::int < position_u + height_u`, [rackId, sh.mount_side, sh.position_u, sh.height_u]);
  if (busy.rows.length) {
    console.log(`Fachboden: HE ${sh.position_u}–${sh.position_u + sh.height_u - 1} hinten ist belegt (${busy.rows.map((r) => r.name).join(", ")}) – übersprungen.`);
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shelfRes = await client.query(
      `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source, scan_token, mount_side, depth_mm, library_model)
       VALUES ($1, $2, $3, $4, $5, 0, 0, false, '', '', $6, $7, $8, $9) RETURNING id`,
      [rackId, sh.name, sh.type, sh.position_u, sh.height_u, demoScanToken(MUSTERBAU.name, sh.name, "rack"), sh.mount_side, sh.depth_mm, sh.library_model]);
    const shelfId = shelfRes.rows[0].id;
    const portIds = new Map();
    const existing = await client.query(
      `SELECT d.name, p.port_number, p.id FROM ports p JOIN devices d ON d.id = p.device_id WHERE d.rack_id = $1`, [rackId]);
    for (const r of existing.rows) portIds.set(`${r.name}#${r.port_number}`, r.id);
    for (const d of DEMO_BODEN.desks) {
      const { model, counts, ports } = demoBodenPorts(d.library_model);
      const devRes = await client.query(
        `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source, scan_token,
                              mount_side, depth_mm, power_w, power_port_count, library_model, shelf_id, shelf_x_mm)
         VALUES ($1, $2, $3, $4, 1, $5, $6, $7, '', '', $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [rackId, d.name, d.type, sh.position_u, counts.port_count, counts.sfp_port_count, !!model.poe, demoScanToken(MUSTERBAU.name, d.name, "rack"),
         sh.mount_side, model.depth_mm ?? null, model.power_w ?? null, counts.power_port_count, d.library_model, shelfId, d.shelf_x_mm]);
      const deviceId = devRes.rows[0].id;
      for (const p of ports) {
        const pr = await client.query(`INSERT INTO ports (device_id, port_number, kind, label) VALUES ($1, $2, $3, $4) RETURNING id`, [deviceId, p.port_number, p.kind, p.label]);
        portIds.set(`${d.name}#${p.port_number}`, pr.rows[0].id);
      }
    }
    let cables = 0;
    for (const conn of DEMO_BODEN.connections) {
      const a = portIds.get(`${conn.a[0]}#${conn.a[1]}`);
      const b = portIds.get(`${conn.b[0]}#${conn.b[1]}`);
      if (!a || !b) continue; // Port von Hand entfernt: Kabel auslassen statt scheitern
      const busyPort = await client.query(`SELECT 1 FROM connections WHERE port_a_id IN ($1, $2) OR port_b_id IN ($1, $2)`, [a, b]);
      if (busyPort.rows.length) continue;
      await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, cable_type, note, created_by, purpose, length_cm) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [a, b, conn.cable_type || "", conn.note || "", ACTOR, conn.purpose || "", conn.length_cm ?? null]);
      cables += 1;
    }
    await client.query("COMMIT");
    console.log(`Fachboden angelegt: "${sh.name}" mit ${DEMO_BODEN.desks.length} Tischgeräten und ${cables} Kabeln.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Raum mit mehreren Schränken (2026-12-20): der Serverschrank aus MUSTERBAU und der Demo-Schrank vorn/hinten stehen
// nebeneinander in einem Raum, zwei Kabel laufen zwischen ihnen. Nur für den Demo-Kunden (ACTOR-Probe wie oben);
// gibt es den Raum schon, bleibt alles unverändert. Ein Schrank, der schon in einem anderen Raum steht, bleibt dort.
const DEMO_RAUM = {
  name: "Serverraum Zentrale Ulm",
  notes: "Demo: zwei Schränke nebeneinander, Uplink und Management über die Kabeltrasse.",
  row_names: ["Reihe 1"],
  racks: [MUSTERBAU.racks[0].name, DEMO_SCHRANK.name],
  connections: [
    { a: [MUSTERBAU.racks[0].name, "Switch Core (48 Port PoE)", 48], b: [DEMO_SCHRANK.name, "Switch Büro 1. OG", 3], purpose: "uplink", cable_type: "Cat6a", length_cm: 500, note: "Uplink Bürotrakt" },
    { a: [MUSTERBAU.racks[0].name, "Switch Core (48 Port PoE)", 44], b: [DEMO_SCHRANK.name, "Switch Management", 2], purpose: "management", cable_type: "Cat6a", length_cm: 400, note: "Management-Netz" },
  ],
};

function raumDemoLine() {
  return `Zusätzlich bei ${MUSTERBAU.name}: Raum "${DEMO_RAUM.name}" mit ${DEMO_RAUM.racks.length} Schränken nebeneinander (Serverschrank und Demo-Schrank vorn/hinten) und ${DEMO_RAUM.connections.length} Kabeln zwischen ihnen.`;
}

async function runRaumDemo(pool) {
  const cust = await pool.query(
    `SELECT c.id FROM customers c WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR]);
  if (!cust.rows.length) return;
  const customerId = cust.rows[0].id;
  const have = await pool.query(`SELECT 1 FROM rack_rooms WHERE customer_id = $1 AND name = $2`, [customerId, DEMO_RAUM.name]);
  if (have.rows.length) {
    console.log(`Raum: "${DEMO_RAUM.name}" gibt es schon (unverändert).`);
    return;
  }
  const racks = [];
  for (const name of DEMO_RAUM.racks) {
    const r = await pool.query(`SELECT id, location_id, room_id FROM racks WHERE customer_id = $1 AND name = $2 ORDER BY id LIMIT 1`, [customerId, name]);
    if (r.rows.length && r.rows[0].room_id == null) racks.push(r.rows[0]);
  }
  if (racks.length < 2) {
    console.log(`Raum: weniger als zwei freie Demo-Schränke bei ${MUSTERBAU.name} – übersprungen.`);
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const room = await client.query(
      `INSERT INTO rack_rooms (customer_id, location_id, name, notes, row_names) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [customerId, racks[0].location_id, DEMO_RAUM.name, DEMO_RAUM.notes, DEMO_RAUM.row_names]);
    const roomId = room.rows[0].id;
    for (const [i, r] of racks.entries()) {
      await client.query(`UPDATE racks SET room_id = $1, room_row = 1, room_pos = $2, location_id = COALESCE($3, location_id) WHERE id = $4`,
        [roomId, i + 1, racks[0].location_id, r.id]);
    }
    let cables = 0;
    for (const conn of DEMO_RAUM.connections) {
      const portOf = async ([rackName, deviceName, n]) => {
        const q = await client.query(
          `SELECT p.id FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
            WHERE r.customer_id = $1 AND r.name = $2 AND d.name = $3 AND p.port_number = $4 ORDER BY p.id LIMIT 1`,
          [customerId, rackName, deviceName, n]);
        return q.rows.length ? q.rows[0].id : null;
      };
      const a = await portOf(conn.a);
      const b = await portOf(conn.b);
      if (!a || !b) continue;
      const busy = await client.query(`SELECT 1 FROM connections WHERE port_a_id IN ($1, $2) OR port_b_id IN ($1, $2)`, [a, b]);
      if (busy.rows.length) continue;
      await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, cable_type, note, created_by, purpose, length_cm) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [a, b, conn.cable_type, conn.note, ACTOR, conn.purpose, conn.length_cm]);
      cables += 1;
    }
    await client.query("COMMIT");
    console.log(`Raum angelegt: "${DEMO_RAUM.name}" mit ${racks.length} Schränken und ${cables} Kabeln zwischen ihnen.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Patchen und Gebäudeverkabelung (2026-12-21): im Demo-Schrank vorn/hinten ist das Patchfeld Büro 1. OG mit Dosen belegt
// (Ports 1–8 → Dose 1.01–1.08, Raum „Büro 1. OG“) und die Ports 4–8 sind auf den Switch gesteckt, mit Kabelfarbe. Die
// Glasfaser-Strecke führt hinten vom Patchfeld Glasfaser zum Patchpanel im Serverschrank (zweites Patchfeld im Weg).
// Nur für den Demo-Kunden (ACTOR-Probe), idempotent: gibt es schon eine Dose an diesem Patchfeld, bleibt alles, wie es ist.
const DEMO_PATCH = {
  panel: "Patchfeld Büro 1. OG",
  outlets: { from: 1, count: 8, start: "1.01", room: "Büro 1. OG", note: "Demo" },
  cables: [4, 5, 6, 7, 8].map((n, i) => ({ a: ["Patchfeld Büro 1. OG", n], b: ["Switch Büro 1. OG", n], cable_color: i % 2 ? "gelb" : "blau", cable_type: "Cat6a", length_cm: 50 })),
  trunk: { a: [DEMO_SCHRANK.name, "Patchfeld Glasfaser", 1], b: [MUSTERBAU.racks[0].name, "Patchpanel 24 Port", 24] },
};

function patchDemoLine() {
  const o = DEMO_PATCH.outlets;
  return `Zusätzlich im Demo-Schrank vorn/hinten: ${o.count} Dosen ${o.start}… am "${DEMO_PATCH.panel}" (Raum "${o.room}"), ${DEMO_PATCH.cables.length} gesteckte Patchkabel mit Farbe und eine Glasfaser-Strecke zum Serverschrank.`;
}

async function runPatchDemo(pool) {
  const P = require("./public/racks-patch");
  const cust = await pool.query(
    `SELECT c.id FROM customers c WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR]);
  if (!cust.rows.length) return;
  const customerId = cust.rows[0].id;
  const portOf = async (client, [rackName, deviceName, n]) => {
    const q = await client.query(
      `SELECT p.id FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
        WHERE r.customer_id = $1 AND r.name = $2 AND d.name = $3 AND p.port_number = $4 ORDER BY p.id LIMIT 1`,
      [customerId, rackName, deviceName, n]);
    return q.rows.length ? q.rows[0].id : null;
  };
  const panelPorts = await pool.query(
    `SELECT p.id, p.port_number FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
      WHERE r.customer_id = $1 AND r.name = $2 AND d.name = $3 ORDER BY p.port_number`, [customerId, DEMO_SCHRANK.name, DEMO_PATCH.panel]);
  if (!panelPorts.rows.length) return;
  const have = await pool.query(`SELECT 1 FROM patch_outlets WHERE port_id = ANY($1::int[]) LIMIT 1`, [panelPorts.rows.map((r) => r.id)]);
  if (have.rows.length) {
    console.log(`Patchen: Dosen am "${DEMO_PATCH.panel}" gibt es schon (unverändert).`);
    return;
  }
  const o = DEMO_PATCH.outlets;
  const labels = P.outletSeries(o.start, o.count);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let outlets = 0;
    for (const [i, label] of labels.entries()) {
      const port = panelPorts.rows.find((r) => r.port_number === o.from + i);
      if (!port) continue;
      await client.query(`INSERT INTO patch_outlets (customer_id, port_id, label, room, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
        [customerId, port.id, label, o.room, o.note, ACTOR]);
      outlets += 1;
    }
    let cables = 0;
    for (const c of DEMO_PATCH.cables) {
      const a = await portOf(client, [DEMO_SCHRANK.name, ...c.a]);
      const b = await portOf(client, [DEMO_SCHRANK.name, ...c.b]);
      if (!a || !b) continue;
      const busy = await client.query(`SELECT 1 FROM connections WHERE port_a_id IN ($1, $2) OR port_b_id IN ($1, $2)`, [a, b]);
      if (busy.rows.length) continue;
      await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, cable_type, note, created_by, purpose, length_cm, cable_color) VALUES ($1, $2, $3, '', $4, '', $5, $6)`,
        [a, b, c.cable_type, ACTOR, c.length_cm, c.cable_color]);
      cables += 1;
    }
    const ta = await portOf(client, DEMO_PATCH.trunk.a);
    const tb = await portOf(client, DEMO_PATCH.trunk.b);
    let trunk = 0;
    if (ta && tb) {
      const busy = await client.query(`SELECT 1 FROM patch_outlets WHERE port_id IN ($1, $2)`, [ta, tb]);
      if (!busy.rows.length) {
        await client.query(`INSERT INTO patch_outlets (customer_id, port_id, peer_port_id, created_by) VALUES ($1, $2, $3, $4), ($1, $3, $2, $4)`, [customerId, ta, tb, ACTOR]);
        trunk = 1;
      }
    }
    await client.query("COMMIT");
    console.log(`Patchen angelegt: ${outlets} Dosen, ${cables} Patchkabel${trunk ? ", eine Glasfaser-Strecke" : ""}.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Reservierte und defekte Anschlüsse und eine abgeschlossene Prüfung vor Ort (2026-12-24) im Demo-Schrank vorn/hinten.
const DEMO_ZUSTAND = {
  marks: [
    { at: ["Patchfeld Büro 1. OG", [10, 11, 12]], mark: "reserviert", note: "Kameras Lagerhalle" },
    { at: ["Switch Büro 1. OG", [12]], mark: "defekt", note: "Buchse wackelt" },
  ],
  issue: { at: ["Switch Management", 2], note: "Kabel hat keine Beschriftung" },
  // Inventargerät ↔ Schrankgerät: damit zeigt der Schrank den Switch-Abgleich (SNMP-Stand aus seed-demo-rmm.js).
  link: { inventory: "SW-ACC-01", device: "Switch Büro 1. OG" },
};
function schrankZustandDemoLine() {
  const n = DEMO_ZUSTAND.marks.reduce((s, m) => s + m.at[1].length, 0);
  return `Im selben Schrank: ${n} markierte Anschlüsse (reserviert, defekt) und eine abgeschlossene Prüfung vor Ort mit einer offenen Abweichung (einmal, wenn dort noch nichts markiert und nie geprüft ist); "${DEMO_ZUSTAND.link.device}" ist mit dem Inventargerät "${DEMO_ZUSTAND.link.inventory}" verknüpft.`;
}

async function runSchrankZustandDemo(pool) {
  const rack = await pool.query(
    `SELECT r.id, r.customer_id FROM racks r JOIN customers c ON c.id = r.customer_id
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL AND r.name = $2
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $3 AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY r.id LIMIT 1`, [MUSTERBAU.name, DEMO_SCHRANK.name, ACTOR]);
  if (!rack.rows.length) return;
  const { id: rackId, customer_id: customerId } = rack.rows[0];
  const ports = (await pool.query(
    `SELECT p.id, p.port_number, p.mark, d.name, EXISTS (SELECT 1 FROM connections c WHERE c.port_a_id = p.id OR c.port_b_id = p.id) AS busy
       FROM ports p JOIN devices d ON d.id = p.device_id WHERE d.rack_id = $1`, [rackId])).rows;
  const checks = await pool.query(`SELECT 1 FROM rack_checks WHERE rack_id = $1 LIMIT 1`, [rackId]);
  if (checks.rows.length || ports.some((p) => p.mark)) {
    console.log("Schrank-Zustand: Markierungen oder Prüfungen gibt es schon (unverändert).");
    return;
  }
  const portOf = (name, nr) => ports.find((p) => p.name === name && p.port_number === nr);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE general_devices SET linked_device_id = (SELECT id::text FROM devices WHERE rack_id = $1 AND name = $2 ORDER BY id LIMIT 1)
        WHERE customer_id = $3 AND name = $4 AND linked_device_id = '' AND EXISTS (SELECT 1 FROM devices WHERE rack_id = $1 AND name = $2)`,
      [rackId, DEMO_ZUSTAND.link.device, customerId, DEMO_ZUSTAND.link.inventory]);
    let marked = 0;
    for (const m of DEMO_ZUSTAND.marks) {
      const ids = m.at[1].map((nr) => portOf(m.at[0], nr)).filter((p) => p && !p.busy).map((p) => p.id);
      marked += ids.length;
      if (ids.length) await client.query(`UPDATE ports SET mark = $2, mark_note = $3 WHERE id = ANY($1::int[])`, [ids, m.mark, m.note]);
    }
    const at = new Date(Date.now() - 9 * 24 * 3600 * 1000);
    const results = Object.fromEntries(ports.map((p) => [p.id, { r: "ok", by: ACTOR, at: at.toISOString() }]));
    const issue = portOf(...DEMO_ZUSTAND.issue.at);
    if (issue) results[issue.id] = { r: "abw", note: DEMO_ZUSTAND.issue.note, by: ACTOR, at: at.toISOString() };
    await client.query(
      `INSERT INTO rack_checks (customer_id, rack_id, results, started_by, started_at, finished_by, finished_at) VALUES ($1, $2, $3, $4, $5, $4, $5)`,
      [customerId, rackId, JSON.stringify(results), ACTOR, at]);
    await client.query("COMMIT");
    console.log(`Schrank-Zustand angelegt: ${marked} markierte Anschlüsse, eine Prüfung vor Ort.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Erinnerung an die nächste Prüfung vor Ort (Migration 202612251800): derselbe Demo-Schrank bekommt einen Abstand von 12 Monaten. Die Prüfung
// aus runSchrankZustandDemo bleibt die letzte, der Termin liegt also gut ein Jahr nach ihr und taucht unter „Fristen“ erst später auf.
const DEMO_PRUEF_MONATE = 12;
function schrankPruefAbstandDemoLine() {
  return `Im selben Schrank: Prüfung vor Ort alle ${DEMO_PRUEF_MONATE} Monate (Fristart "Schrankprüfung"; setzt nur einen Schrank ohne Abstand).`;
}

async function runSchrankPruefAbstandDemo(pool) {
  const done = await pool.query(
    `UPDATE racks SET check_months = $4 WHERE check_months IS NULL AND id = (
       SELECT r.id FROM racks r JOIN customers c ON c.id = r.customer_id
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL AND r.name = $2
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $3 AND a.entity_type = 'customer' AND a.action = 'created')
        ORDER BY r.id LIMIT 1)`,
    [MUSTERBAU.name, DEMO_SCHRANK.name, ACTOR, DEMO_PRUEF_MONATE]
  );
  console.log(done.rowCount ? `Schrank-Prüfabstand: "${DEMO_SCHRANK.name}" wird alle ${DEMO_PRUEF_MONATE} Monate vor Ort geprüft.` : "Schrank-Prüfabstand: gibt es schon oder der Demo-Schrank fehlt (unverändert).");
}

// Kabelnummern und Planung (2026-12-25): alle Kabel des Demo-Kunden sind ab 101 nummeriert, und im Demo-Schrank vorn/hinten ist ein Switch
// mit zwei Kabeln für die nächste Woche vorgemerkt (Planliste, gestrichelt im Schrank). Einmal: nummeriert dort schon jemand oder ist etwas
// geplant, bleibt alles, wie es ist.
const DEMO_PLANUNG = {
  start: "101",
  device: { name: "Switch Lager", type: "switch", position_u: 4, height_u: 1, mount_side: "front", depth_mm: 250, power_w: 25, port_count: 16, power_port_count: 1, library_model: "generic-switch-16" },
  note: "Umbau Lager",
  cables: [13, 14].map((n, i) => ({ panel: ["Patchfeld Büro 1. OG", n], port: i + 1, cable_type: "Cat6a", length_cm: 100, cable_color: "gruen" })),
};
function planungDemoLine() {
  return `Bei ${MUSTERBAU.name}: Kabelnummern ab ${DEMO_PLANUNG.start} und im Demo-Schrank vorn/hinten ein geplanter "${DEMO_PLANUNG.device.name}" mit ${DEMO_PLANUNG.cables.length} geplanten Kabeln (einmal, wenn dort noch nichts nummeriert und nichts geplant ist).`;
}

async function runPlanungDemo(pool) {
  const cableNumbers = require("./lib/cable-numbers");
  const rack = (await pool.query(
    `SELECT r.id, r.customer_id, c.cable_no_next FROM racks r JOIN customers c ON c.id = r.customer_id
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL AND r.name = $2
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $3 AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY r.id LIMIT 1`, [MUSTERBAU.name, DEMO_SCHRANK.name, ACTOR])).rows[0];
  if (!rack) return;
  const CABLES = `connections c JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id`;
  const used = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM ${CABLES} WHERE r.customer_id = $1 AND (c.cable_no <> '' OR c.planned OR c.plan_done_at IS NOT NULL)) AS cables,
            EXISTS (SELECT 1 FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 AND (d.planned OR d.plan_done_at IS NOT NULL)) AS devices,
            EXISTS (SELECT 1 FROM devices d WHERE d.rack_id = $2 AND d.shelf_id IS NULL AND d.mount_side = $3 AND $4::int BETWEEN d.position_u AND d.position_u + d.height_u - 1) AS place`,
    [rack.customer_id, rack.id, DEMO_PLANUNG.device.mount_side, DEMO_PLANUNG.device.position_u]);
  if (rack.cable_no_next || used.rows[0].cables || used.rows[0].devices) {
    console.log("Kabelnummern und Planung: gibt es schon (unverändert).");
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let planned = 0;
    if (!used.rows[0].place) {
      const d = DEMO_PLANUNG.device;
      const { rows } = await client.query(
        `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url, power_source, scan_token,
                              mount_side, depth_mm, power_w, power_port_count, library_model, planned, plan_note)
         VALUES ($1, $2, $3, $4, $5, $6, 0, false, '', '', $7, $8, $9, $10, $11, $12, true, $13) RETURNING id`,
        [rack.id, d.name, d.type, d.position_u, d.height_u, d.port_count, demoScanToken(MUSTERBAU.name, d.name, "rack"), d.mount_side, d.depth_mm, d.power_w, d.power_port_count,
         d.library_model, DEMO_PLANUNG.note]);
      const portIds = new Map();
      for (const p of demoSchrankPorts(d)) {
        portIds.set(p.port_number, (await client.query(`INSERT INTO ports (device_id, port_number, kind) VALUES ($1, $2, $3) RETURNING id`, [rows[0].id, p.port_number, p.kind])).rows[0].id);
      }
      for (const c of DEMO_PLANUNG.cables) {
        const { rowCount } = await client.query(
          `INSERT INTO connections (port_a_id, port_b_id, cable_type, note, created_by, purpose, length_cm, cable_color, planned)
           SELECT p.id, $1, $2, '', $3, '', $4, $5, true FROM ports p JOIN devices d ON d.id = p.device_id
            WHERE d.rack_id = $6 AND d.name = $7 AND p.port_number = $8 AND p.mark = ''
              AND NOT EXISTS (SELECT 1 FROM connections c WHERE p.id IN (c.port_a_id, c.port_b_id)) ORDER BY p.id LIMIT 1`,
          [portIds.get(c.port), c.cable_type, ACTOR, c.length_cm, c.cable_color, rack.id, ...c.panel]);
        planned += rowCount;
      }
    }
    // Reihenfolge der Nummern: Schrank, darin von oben nach unten, je Gerät der Reihe nach.
    const order = (await client.query(`SELECT c.id FROM ${CABLES} WHERE r.customer_id = $1 ORDER BY r.name, d.position_u, p.port_number, c.id`, [rack.customer_id])).rows.map((c) => c.id);
    const { numbered } = await cableNumbers.numberAll(client, rack.customer_id, { start: DEMO_PLANUNG.start, order, auto: true });
    await client.query("COMMIT");
    console.log(`Kabelnummern angelegt: ${numbered.length} Kabel ab ${DEMO_PLANUNG.start}; geplant: ${used.rows[0].place ? "nichts (HE belegt)" : `"${DEMO_PLANUNG.device.name}" mit ${planned} Kabeln`}.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Portnummern eines Demo-Schrankgeräts mit Art (wie die Route sie anlegt).
function demoSchrankPorts(d) {
  const rj = d.port_count || 0;
  const sfp = d.sfp_port_count || 0;
  const power = d.power_port_count || 0;
  const out = [];
  for (let n = 1; n <= rj; n++) out.push({ port_number: n, kind: "rj45" });
  for (let n = 1; n <= sfp; n++) out.push({ port_number: rj + n, kind: "sfp" });
  for (let n = 1; n <= power; n++) out.push({ port_number: rj + sfp + n, kind: "power" });
  return out;
}

async function runSchrankDemo(pool) {
  const own = await pool.query(
    `SELECT c.id FROM customers c
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2
                     AND a.entity_type = 'customer' AND a.action = 'created')
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR]);
  if (!own.rows.length) return;
  const customerId = own.rows[0].id;
  const exists = await pool.query(`SELECT id FROM racks WHERE customer_id = $1 AND name = $2 LIMIT 1`, [customerId, DEMO_SCHRANK.name]);
  if (exists.rows.length) {
    // Nachzug Stufe 2: den schon vorhandenen Demo-Geräten ihr Bibliotheksmodell geben, wo noch keins
    // steht. Idempotent: ein schon gesetztes Modell (auch ein von Hand geändertes) bleibt unberührt.
    let linked = 0;
    for (const d of DEMO_SCHRANK.devices) {
      const r = await pool.query(
        `UPDATE devices SET library_model = $1 WHERE rack_id = $2 AND name = $3 AND library_model IS NULL`,
        [d.library_model, exists.rows[0].id, d.name]
      );
      linked += r.rowCount;
    }
    console.log(`Schrank vorn/hinten: "${DEMO_SCHRANK.name}" gibt es schon (${linked ? `${linked} Geräten ein Bibliotheksmodell gegeben` : "unverändert"}).`);
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const loc = await client.query(`SELECT id FROM locations WHERE customer_id = $1 AND name = $2 LIMIT 1`, [customerId, DEMO_SCHRANK.location]);
    const rackRes = await client.query(
      `INSERT INTO racks (customer_id, name, height_u, location_id, depth_mm) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [customerId, DEMO_SCHRANK.name, DEMO_SCHRANK.height_u, loc.rows[0] ? loc.rows[0].id : null, DEMO_SCHRANK.depth_mm]
    );
    const rackId = rackRes.rows[0].id;
    const portIds = new Map();
    for (const d of DEMO_SCHRANK.devices) {
      const devRes = await client.query(
        `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, know_url,
                              power_source, scan_token, mount_side, depth_mm, power_w, power_port_count, library_model)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '', '', $9, $10, $11, $12, $13, $14) RETURNING id`,
        [rackId, d.name, d.type, d.position_u, d.height_u, d.port_count || 0, d.sfp_port_count || 0, !!d.poe,
         demoScanToken(MUSTERBAU.name, d.name, "rack"), d.mount_side, d.depth_mm ?? null, d.power_w ?? null, d.power_port_count || 0,
         d.library_model || null]
      );
      const deviceId = devRes.rows[0].id;
      for (const p of demoSchrankPorts(d)) {
        const pr = await client.query(`INSERT INTO ports (device_id, port_number, kind) VALUES ($1, $2, $3) RETURNING id`, [deviceId, p.port_number, p.kind]);
        portIds.set(`${d.name}#${p.port_number}`, pr.rows[0].id);
      }
    }
    for (const conn of DEMO_SCHRANK.connections) {
      const a = portIds.get(`${conn.a[0]}#${conn.a[1]}`);
      const b = portIds.get(`${conn.b[0]}#${conn.b[1]}`);
      if (!a || !b) throw new Error(`Demo-Kabel zeigt auf einen Port, den es nicht gibt: ${conn.a.join(" Port ")} / ${conn.b.join(" Port ")}`);
      await client.query(
        `INSERT INTO connections (port_a_id, port_b_id, vlan, cable_type, speed, note, created_by, trunk, tagged_vlans, purpose, length_cm)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [a, b, conn.vlan ?? null, conn.cable_type || "", conn.speed || "", conn.note || "", ACTOR, !!conn.trunk, conn.tagged_vlans || "", conn.purpose || "", conn.length_cm ?? null]
      );
    }
    await client.query(
      `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
       VALUES ($1, $2, 'rack', $3, 'created', $4, $5)`,
      [customerId, MUSTERBAU.name, DEMO_SCHRANK.name, "Demo-Schrank vorn/hinten aus seed-demo.js", ACTOR]
    );
    await client.query("COMMIT");
    console.log(`Schrank vorn/hinten angelegt: "${DEMO_SCHRANK.name}" (${DEMO_SCHRANK.devices.length} Geräte, ${DEMO_SCHRANK.connections.length} Kabel).`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Bereitschaftsplan und Eskalationsstufen (RMM-Abgleich Nr. 24): ein erfundener Plan mit drei
// Schichten (Tag, Nacht über Mitternacht, Wochenende rund um die Uhr), einer Vertretung in der
// Folgewoche und einem Rückfall-Empfänger, dazu eine Alarmregel für Musterbau mit zwei Stufen
// (sofort an den Dienst, nach 15 min an eine feste Adresse). Alarme von Demo-Kunden gehen an
// niemanden (lib/demo-customers.js) — die Regel sendet also nichts. Gleiche Prüfung wie die
// Oberfläche (lib/oncall.js cleanPlan/cleanStages). Idempotent über die Marke 'rmm_demo_bereitschaft'
// am Kunden; einen gleichnamigen Plan (auch einen von Hand angelegten) übernimmt der Seed, statt
// einen zweiten anzulegen.
const BEREITSCHAFT_MARKER = "rmm_demo_bereitschaft";
function demoOncallPlan(now = new Date()) {
  const oncall = require("./lib/oncall");
  // Vertretung: ab dem Montag der Folgewoche 00:00 bis Freitag 24:00 (Ortszeit Berlin).
  const today = oncall.berlinParts(now);
  const monday = new Date(Date.UTC(today.y, today.mo - 1, today.d + (8 - today.weekday)));
  const day = (offset) => oncall.dateToBerlinLocal(oncall.berlinLocalToDate(`${new Date(monday.getTime() + offset * 86400000).toISOString().slice(0, 10)}T00:00`));
  return {
    name: "Bereitschaft Technik (Demo)",
    fallbackName: "Zentrale (Demo)", fallbackEmail: "zentrale@example.test",
    shifts: [
      { name: "T. Kaiser", email: "t.kaiser@example.test", weekdays: [1, 2, 3, 4, 5], start: "07:00", end: "19:00" },
      { name: "L. Brenner", email: "l.brenner@example.test", weekdays: [1, 2, 3, 4, 5], start: "19:00", end: "07:00" },
      { name: "J. Albrecht", email: "j.albrecht@example.test", weekdays: [6, 7], start: "00:00", end: "00:00" },
    ],
    overrides: [{ name: "J. Albrecht", email: "j.albrecht@example.test", replacesName: "T. Kaiser", from: day(0), to: day(5) }],
  };
}
const DEMO_ONCALL_RULE = { name: "Kritisch mit Bereitschaft (Demo)", recipients: "leitung@example.test" };
function demoOncallStages(planId) {
  return [
    { target: "oncall", channel: "email", planId },
    { target: "fixed", channel: "email", recipients: DEMO_ONCALL_RULE.recipients, delayMinutes: 15 },
  ];
}
async function runBereitschaft(pool) {
  const oncall = require("./lib/oncall");
  const own = await pool.query(
    `SELECT c.id FROM customers c
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR, RMM_MARKER]);
  if (!own.rows.length) return;
  const customerId = own.rows[0].id;
  const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, BEREITSCHAFT_MARKER]);
  if (done.rows.length) {
    console.log(`Bereitschaft übersprungen: "${MUSTERBAU.name}" hat die Demo-Daten bereits.`);
    return;
  }
  const plan = oncall.cleanPlan(demoOncallPlan());
  if (plan.error) throw new Error(`Demo-Bereitschaftsplan ungültig: ${plan.error}`);
  const p = plan.value;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let planId = (await client.query(`SELECT id FROM rmm_oncall_plans WHERE lower(name) = lower($1)`, [p.name])).rows[0]?.id;
    if (!planId) {
      planId = (await client.query(
        `INSERT INTO rmm_oncall_plans (name, fallback_name, fallback_email, fallback_phone, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [p.name, p.fallback_name, p.fallback_email, p.fallback_phone, ACTOR])).rows[0].id;
      for (const [i, sh] of p.shifts.entries()) {
        await client.query(
          `INSERT INTO rmm_oncall_shifts (plan_id, position, person_name, email, phone, weekdays, start_minute, end_minute)
           VALUES ($1, $2, $3, $4, $5, $6::smallint[], $7, $8)`,
          [planId, i, sh.person_name, sh.email, sh.phone, sh.weekdays, sh.start_minute, sh.end_minute]);
      }
      for (const o of p.overrides) {
        await client.query(
          `INSERT INTO rmm_oncall_overrides (plan_id, person_name, email, phone, replaces_name, starts_at, ends_at, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'Urlaubsvertretung (Demo)')`,
          [planId, o.person_name, o.email, o.phone, o.replaces_name, o.starts_at.toISOString(), o.ends_at.toISOString()]);
      }
    }
    const stages = oncall.cleanStages(demoOncallStages(planId), { planIds: [planId] });
    if (stages.error) throw new Error(`Demo-Eskalationsstufen ungültig: ${stages.error}`);
    const ruleId = (await client.query(
      `INSERT INTO rmm_notification_rules (name, enabled, customer_id, min_severity, channel, recipients, created_by)
       VALUES ($1, true, $2, 'critical', 'email', $3, $4) RETURNING id`,
      [DEMO_ONCALL_RULE.name, customerId, DEMO_ONCALL_RULE.recipients, ACTOR])).rows[0].id;
    for (const st of stages.value) {
      await client.query(
        `INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, recipients, plan_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [ruleId, st.stage_no, st.delay_minutes, st.channel, st.target, st.recipients, st.plan_id]);
    }
    await client.query(
      `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
       VALUES ($1, $2, $3, 'Bereitschaft-Demo', 'created', 'Bereitschaftsplan und Regel mit zwei Eskalationsstufen (frei erfunden)', $4)`,
      [customerId, MUSTERBAU.name, BEREITSCHAFT_MARKER, ACTOR]);
    await client.query("COMMIT");
    console.log(`Bereitschaft angelegt: Plan "${p.name}" und Regel "${DEMO_ONCALL_RULE.name}" (2 Stufen) bei "${MUSTERBAU.name}"`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Berichtsverlauf des Vormonats für den Kundenbericht im Service Desk (P10 monatsbericht,
// seed-demo-rmm.js seedReportHistoryForCustomer). Datengetrieben idempotent statt über eine Marke —
// der „Vormonat“ rückt jeden Monat weiter; je Bereich wird nur ergänzt, was im Vormonat fehlt.
// Nur der Demo-Kunde aus diesem Seed mit RMM-Demodaten, nie ein echter gleichen Namens.
async function runReportHistory(pool) {
  const own = await pool.query(
    `SELECT c.id FROM customers c
      WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
      ORDER BY c.id LIMIT 1`, [MUSTERBAU.name, ACTOR, RMM_MARKER]);
  if (!own.rows.length) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await rmmSeed.seedReportHistoryForCustomer(client, own.rows[0].id, { customer: MUSTERBAU });
    await client.query("COMMIT");
    const n = Object.values(out.counts).reduce((a, b) => a + b, 0);
    console.log(out.skipped ? `Berichtsverlauf: "${MUSTERBAU.name}" ${out.skipped}.` : n ? `Berichtsverlauf Vormonat ergänzt: "${MUSTERBAU.name}" (${n} Zeilen)` : `Berichtsverlauf: "${MUSTERBAU.name}" hat den Vormonat schon (unverändert).`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Fünfte Stufe (Welle 1, 2026-09-30): Software-Updates (Drittanbieter, WinGet) für Demo-Kunden,
// deren RMM-Daten schon standen, bevor es die Tabellen gab (seed-demo-rmm.js
// seedSwUpdatesForCustomer). Eigene Marke 'rmm_demo_swupdates'; beim Erst-Seed legt
// seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const SW_MARKER = "rmm_demo_swupdates";
async function runSwUpdates(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.SW_UPDATES[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, SW_MARKER]);
    if (done.rows.length) {
      console.log(`Software-Updates übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedSwUpdatesForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Software-Updates-Demo', 'created', $4, $5)`,
        [customerId, c.name, SW_MARKER, `Software-Update-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Software-Updates: "${c.name}" ${out.skipped}.` : `Software-Updates angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Sechste Stufe (Welle 2, 2026-09-30): Backup-Überwachung (Veeam-Jobs und Windows-Server-Sicherung
// an den Musterbau-Servern) für Demo-Kunden, deren RMM-Daten schon standen (seed-demo-rmm.js
// seedBackupsForCustomer). Eigene Marke 'rmm_demo_backups'; beim Erst-Seed legt seedRmmForCustomer
// die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const BACKUP_MARKER = "rmm_demo_backups";
async function runBackups(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.BACKUPS[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, BACKUP_MARKER]);
    if (done.rows.length) {
      console.log(`Datensicherung übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedBackupsForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Datensicherung-Demo', 'created', $4, $5)`,
        [customerId, c.name, BACKUP_MARKER, `Backup-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Datensicherung: "${c.name}" ${out.skipped}.` : `Datensicherung angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Siebte Stufe (Welle 4, 2026-09-30): Virenschutz-Überwachung (Defender, Sophos, veraltete
// Signaturen, ohne Virenschutz, Bedrohung in Quarantäne bei Musterbau) für Demo-Kunden, deren
// RMM-Daten schon standen (seed-demo-rmm.js seedAvForCustomer). Eigene Marke 'rmm_demo_av'; beim
// Erst-Seed legt seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const AV_MARKER = "rmm_demo_av";
async function runAv(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.AV[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, AV_MARKER]);
    if (done.rows.length) {
      console.log(`Virenschutz übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedAvForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Virenschutz-Demo', 'created', $4, $5)`,
        [customerId, c.name, AV_MARKER, `Virenschutz-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Virenschutz: "${c.name}" ${out.skipped}.` : `Virenschutz angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Achte Stufe (Inventar-Abgleich, Paket P6, 2026-10-01): ein Gerät ohne Agent und ein Agent ohne
// Gerät bei Musterbau (seed-demo-rmm.js seedReconcileForCustomer) für Demo-Kunden, deren RMM-Daten
// schon standen. Eigene Marke 'rmm_demo_reconcile'; beim Erst-Seed legt seedRmmForCustomer die
// Zeilen schon an — dann setzt diese Stufe nur die Marke.
const RECONCILE_MARKER = "rmm_demo_reconcile";
async function runReconcile(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.RECONCILE[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, RECONCILE_MARKER]);
    if (done.rows.length) {
      console.log(`Abgleich übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedReconcileForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Abgleich-Demo', 'created', $4, $5)`,
        [customerId, c.name, RECONCILE_MARKER, `Abgleich-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Abgleich: "${c.name}" ${out.skipped}.` : `Abgleich angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Neunte Stufe (Gesundheitsscore, Paket D1, 2026-10-01): bei Musterbau ein kritisches Gerät (altes
// kritisches Update, offener Fund) und ein gesundes, dazu 30 Tage Verlauf je Gerät und Kunde
// (seed-demo-rmm.js seedHealthForCustomer) für Demo-Kunden, deren RMM-Daten schon standen. Eigene
// Marke 'rmm_demo_health'; beim Erst-Seed legt seedRmmForCustomer die Zeilen schon an — dann setzt
// diese Stufe nur die Marke.
const HEALTH_MARKER = "rmm_demo_health";
async function runHealth(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.HEALTH[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, HEALTH_MARKER]);
    if (done.rows.length) {
      console.log(`Gesundheitsscore übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedHealthForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Gesundheitsscore-Demo', 'created', $4, $5)`,
        [customerId, c.name, HEALTH_MARKER, `Gesundheitsscore-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Gesundheitsscore: "${c.name}" ${out.skipped}.` : `Gesundheitsscore angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Grundschutz (Paket G2, 2026-10-02): Soll-Vorgaben (Vorlage Grundschutz) an der Richtlinie des Demo-
// Kunden, „AnyDesk“ auf einem Gerät, eines ohne BitLocker (seed-demo-rmm.js seedGrundschutzForCustomer)
// für Demo-Kunden, deren RMM-Daten schon standen. Eigene Marke 'rmm_demo_grundschutz'; beim Erst-Seed
// legt seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke. Danach rechnet
// der Abgleich (lib/compliance-store.js) den Stand des Kunden, damit Geräteseite und Kundenakte nicht bis
// 05:45 leer bleiben — ohne Ereignis (Demo-Kunden melden nie).
const GRUNDSCHUTZ_MARKER = "rmm_demo_grundschutz";
async function runGrundschutz(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.GRUNDSCHUTZ[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, GRUNDSCHUTZ_MARKER]);
    if (done.rows.length) {
      console.log(`Grundschutz übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
    } else {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await rmmSeed.seedGrundschutzForCustomer(client, c, customerId, { counts: {} });
        await client.query(
          `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
           VALUES ($1, $2, $3, 'Grundschutz-Demo', 'created', $4, $5)`,
          [customerId, c.name, GRUNDSCHUTZ_MARKER, `Grundschutz-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
        await client.query("COMMIT");
        console.log(out.skipped ? `Grundschutz: "${c.name}" ${out.skipped}.` : `Grundschutz angelegt: "${c.name}"`);
        if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    // Köderdateien (Paket H4): auch für schon befüllte Demo-Kunden nachziehen — idempotent, vorhandene Werte gewinnen.
    if (await rmmSeed.ensureCanaryDemo(pool, c, customerId)) console.log(`Köderdateien: "${c.name}" — Richtlinie an, nur melden.`);
    const r = await require("./lib/compliance-store").evaluate(pool, { customerId, emit: false, log: null });
    console.log(`Grundschutz abgeglichen: "${c.name}" — ${r.results} Prüfungen, ${r.deviations} Abweichungen.`);
  }
}

// Wartung-Delta (Paket G1, 2026-10-02): bei Musterbau eine wöchentliche Wartungsserie für den Server-Standort
// („Patches bevorzugt“, Termine mit Verlauf) und ein Gerät mit laufendem Ad-hoc-Fenster (seed-demo-rmm.js
// seedMaintenanceForCustomer) für Demo-Kunden, deren RMM-Daten schon standen. Eigene Marke
// 'rmm_demo_maintenance'; beim Erst-Seed legt seedRmmForCustomer die Zeilen schon an — dann setzt diese
// Stufe nur die Marke.
const MAINT_MARKER = "rmm_demo_maintenance";
async function runMaintenance(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.MAINTENANCE_DELTA[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query("SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1", [customerId, ACTOR, MAINT_MARKER]);
    if (done.rows.length) {
      console.log(`Wartung-Demo übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedMaintenanceForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Wartung-Demo', 'created', $4, $5)`,
        [customerId, c.name, MAINT_MARKER, `Wartung-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Wartung-Demo: "${c.name}" ${out.skipped}.` : `Wartung-Demo angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Stufe Geräte-Ereignisse (Paket P2 timeline, 2026-10-02): je Demo-Gerät 10–20 Ereignisse über 60 Tage (Neustarts,
// drei Programme, Agent-Aktualisierung, je Kunde ein RAM-Ausbau; seed-demo-rmm.js seedTimelineForCustomer) für
// Demo-Kunden, deren RMM-Daten schon standen. Eigene Marke 'rmm_demo_timeline'; beim Erst-Seed legt
// seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const TIMELINE_MARKER = "rmm_demo_timeline";
async function runTimeline(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.SCENARIOS[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    // Kein Marker-Tor: seedTimelineRows ist je Ereignisart idempotent (Nachzug hardware.changed und
    // Bündelgruppe, rl-fix2). Der Marker steht nur für den ersten Lauf im Verlauf.
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, TIMELINE_MARKER]);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedTimelineForCustomer(client, c, customerId, { counts: {} });
      if (!done.rows.length) {
        await client.query(
          `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
           VALUES ($1, $2, $3, 'Geräte-Ereignisse-Demo', 'created', $4, $5)`,
          [customerId, c.name, TIMELINE_MARKER, `Geräte-Ereignisse aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      }
      await client.query("COMMIT");
      console.log(out.skipped ? `Geräte-Ereignisse übersprungen: "${c.name}" ${out.skipped}.` : `Geräte-Ereignisse angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Automatik-Stufe (Paket P5, 2026-10-02): bei Musterbau eine eingeschaltete Regel mit Verlauf und eine
// ausgeschaltete (seed-demo-rmm.js seedAutomationForCustomer) für Demo-Kunden, deren RMM-Daten schon
// standen. Eigene Marke 'rmm_demo_automation'; beim Erst-Seed legt seedRmmForCustomer die Zeilen schon an —
// dann setzt diese Stufe nur die Marke.
const AUTOMATION_MARKER = "rmm_demo_automation";
async function runAutomation(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.AUTOMATION[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query(`SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`, [customerId, ACTOR, AUTOMATION_MARKER]);
    if (done.rows.length) {
      console.log(`Automatik übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedAutomationForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Automatik-Demo', 'created', $4, $5)`,
        [customerId, c.name, AUTOMATION_MARKER, `Automatik-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Automatik: "${c.name}" ${out.skipped}.` : `Automatik angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Signierte Befehle (Paket H2, 2026-10-02): bei Musterbau steht die Kundenrichtlinie auf „Signierte Befehle: warnen“,
// zwei frühere Ad-hoc-Befehle tragen „unsigniert“ (seed-demo-rmm.js seedSignaturForCustomer). Keine Schlüssel und
// keine Vertrauensliste — WebAuthn braucht einen echten Authenticator. Eigene Marke 'rmm_demo_signatur'; beim
// Erst-Seed legt seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const SIGNATUR_MARKER = "rmm_demo_signatur";
async function runSignatur(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.SIGNATUR[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query("SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1", [customerId, ACTOR, SIGNATUR_MARKER]);
    if (done.rows.length) {
      console.log(`Signatur-Demo übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedSignaturForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Signatur-Demo', 'created', $4, $5)`,
        [customerId, c.name, SIGNATUR_MARKER, `Signatur-Demo aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Signatur-Demo: "${c.name}" ${out.skipped}.` : `Signatur-Demo angelegt: "${c.name}" (Richtlinie „warnen“)`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Bereinigung (Nachzug rp, 2026-10-05) für Demo-Kunden dieses Seeds — beide Schritte idempotent, ohne Marke:
//  * Befund F4: der Nachzug Inventar-Tiefe gab auch einem ECHTEN Rechner, der im Demo-Kunden eingeschrieben ist
//    (Produktion: DESKTOP-4DNMTAB bei Musterbau), einen erfundenen Hardware-Block. Demo-Hardware (Platten-Seriennummer
//    „DEMO-…“) an Agenten, die der Seed nicht selbst angelegt hat (seed-demo-rmm.js isDemoAgent), wird gelöscht; danach
//    rechnet der Abgleich den Grundschutz des Kunden neu (TPM/Secure Boot dieses Geräts wieder „unbekannt“).
//  * Hinweis c: die ausgeschaltete Demo-Automatik-Regel „Gesundheit unter 40“ (Auslöser „unter 60“) heißt wie ihr
//    Auslöser — nur die unveränderte Seed-Zeile (seed-demo-rmm.js fixDemoAutomationRule).
// dryRun liest nur und liefert, was geändert würde (--dry-run mit Datenbank).
async function runNachzugBereinigung(pool, { dryRun = false } = {}) {
  const out = { hardware: [], automation: [] };
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.SCENARIOS[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const removed = await rmmSeed.cleanupDemoHardware(pool, c, customerId, { dryRun });
    for (const r of removed) out.hardware.push({ customer: c.name, ...r });
    const renamed = await rmmSeed.fixDemoAutomationRule(pool, c, customerId, { dryRun });
    if (renamed) out.automation.push({ customer: c.name, from: rmmSeed.AUTOMATION[c.name].inactive.legacy.name, to: rmmSeed.AUTOMATION[c.name].inactive.name });
    if (dryRun) continue;
    if (removed.length) {
      console.log(`Demo-Hardware an echten Agenten entfernt: "${c.name}" — ${removed.map((r) => `${r.hostname} (Agent #${r.id})`).join(", ")}`);
      const r = await require("./lib/compliance-store").evaluate(pool, { customerId, emit: false, log: null });
      console.log(`Grundschutz abgeglichen: "${c.name}" — ${r.results} Prüfungen, ${r.deviations} Abweichungen.`);
    }
    if (renamed) console.log(`Demo-Automatik-Regel umbenannt: "${c.name}" — "${rmmSeed.AUTOMATION[c.name].inactive.name}" (ohne Bedingung).`);
  }
  return out;
}

// --dry-run: was die Bereinigung ändern würde. Ohne Datenbank (kein PGPASSWORD, kein pg-Modul) nur die Regel; mit
// Datenbank liest sie (nur SELECT) die betroffenen Geräte und Regeln.
async function bereinigungDryRunReport() {
  const lines = [
    "Bereinigung (Nachzug rp): Demo-Hardware (Platten-Seriennummer „DEMO-…“) an Agenten, die dieser Seed nicht",
    "selbst angelegt hat (echte Rechner in Demo-Kunden), wird gelöscht; die Demo-Regel „Gesundheit unter 40“ heißt",
    "danach „Gesundheit unter 60“ wie ihr Auslöser (nur die unveränderte Seed-Zeile).",
  ];
  if (!process.env.PGPASSWORD) {
    lines.push("  Ohne Datenbank (PGPASSWORD nicht gesetzt): betroffene Geräte hier nicht ermittelbar.");
    return lines.join("\n");
  }
  let pool = null;
  try {
    const { Pool } = require("pg");
    pool = new Pool({
      host: process.env.PGHOST || "postgresql", user: process.env.PGUSER || "doku", password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE || "doku", connectionTimeoutMillis: 5000,
    });
    const out = await runNachzugBereinigung(pool, { dryRun: true });
    for (const h of out.hardware) lines.push(`  würde löschen: Demo-Hardware an "${h.hostname}" (Agent #${h.id}, Kunde "${h.customer}")`);
    for (const a of out.automation) lines.push(`  würde umbenennen: "${a.from}" → "${a.to}" (Kunde "${a.customer}")`);
    if (!out.hardware.length && !out.automation.length) lines.push("  Nichts zu bereinigen.");
  } catch (err) {
    lines.push(`  Datenbank nicht lesbar (${err.message}) — betroffene Geräte unbekannt.`);
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
  return lines.join("\n");
}

// Stufe Inventar-Tiefe (Agent 2.9, Migration 080): je Demo-Gerät mit aktivem Agenten der Block hardware (Prozessor,
// Speicherriegel, Platten, Adapter, BIOS, TPM, Secure Boot, Akku, Monitore, USB, Entra ID, Betriebssystem und Software;
// seed-demo-rmm.js seedHardwareForCustomer) für Demo-Kunden, deren RMM-Daten schon standen. Eigene Marke
// 'rmm_demo_hardware'; beim Erst-Seed legt seedRmmForCustomer die Zeilen schon an — dann setzt diese Stufe nur die Marke.
const HARDWARE_MARKER = "rmm_demo_hardware";
async function runHardware(pool) {
  for (const c of DEMO_CUSTOMERS) {
    if (!rmmSeed.SCENARIOS[c.name]) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2 AND a.entity_type = $3)
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR, RMM_MARKER]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    const done = await pool.query("SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1", [customerId, ACTOR, HARDWARE_MARKER]);
    if (done.rows.length) {
      console.log(`Hardware-Inventar übersprungen: "${c.name}" hat die Demo-Daten bereits.`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await rmmSeed.seedHardwareForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'Hardware-Inventar-Demo', 'created', $4, $5)`,
        [customerId, c.name, HARDWARE_MARKER, `Hardware-Inventar aus seed-demo-rmm.js (frei erfunden)${out.skipped ? ` — ${out.skipped}` : ""}`, ACTOR]);
      await client.query("COMMIT");
      console.log(out.skipped ? `Hardware-Inventar: "${c.name}" ${out.skipped}.` : `Hardware-Inventar angelegt: "${c.name}"`);
      if (!out.skipped) console.log(formatRmmCounts(out.counts, "    "));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

// Zehnte Stufe (Befund Live-Check 2026-10-01): Garantie (Fristart „Garantie“, Paket P17) bei Demo-
// Kunden nachziehen, die es schon vor der Fristart gab — der Erst-Seed setzt `garantie` nur bei neu
// angelegten Kunden, die Fristen-Zentrale blieb leer. Gefüllt wird ein LEERES warranty_until und nur bei
// einem Kunden, den dieser Seed selbst angelegt hat — nie bei einem echten Kunden gleichen Namens.
// Zweiter Befund (Live-Check 2026-10-02): NB-SCHMITT lag bei +200 Tagen und fehlte damit im Standard-
// zeitraum (90 Tage) der Fristen-Zentrale; der Sollwert ist jetzt +60. Ein Gerät mit `garantieAlt` (frühere
// Tage des Seeds) zieht einen Wert nach, der hinter dem Standardzeitraum liegt und höchstens der frühere
// Sollwert sein kann (staleAfter < Wert <= staleUntil). Ein zweiter Lauf findet den neuen Wert innerhalb
// der 90 Tage und ändert nichts; ein Handwert davor oder dahinter und Freitext bleiben.
const FRISTEN_STANDARD_TAGE = 90;
function warrantyTargets(customer) {
  return (customer.devices || []).filter((d) => d.garantie).map((d) => ({
    name: d.name,
    date: d.garantie,
    staleAfter: d.garantieAlt ? datumInTagen(FRISTEN_STANDARD_TAGE) : null,
    staleUntil: d.garantieAlt ? datumInTagen(d.garantieAlt + 1) : null,
  }));
}
// Darf das Datum `current` (aus der Datenbank) durch das Ziel ersetzt werden?
function warrantyNeedsUpdate(current, target) {
  const cur = String(current || "").trim();
  if (!cur) return true;
  if (!target.staleUntil || !/^\d{4}-\d{2}-\d{2}$/.test(cur)) return false;
  return cur !== target.date && cur > target.staleAfter && cur <= target.staleUntil;
}
async function runWarranty(pool) {
  for (const c of DEMO_CUSTOMERS) {
    const targets = warrantyTargets(c);
    if (!targets.length) continue;
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2
                       AND a.entity_type = 'customer' AND a.action = 'created')
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR]);
    if (!own.rows.length) continue;
    let filled = 0;
    for (const t of targets) {
      const found = await pool.query(`SELECT id, warranty_until FROM general_devices WHERE customer_id = $1 AND name = $2`, [own.rows[0].id, t.name]);
      for (const row of found.rows) {
        if (!warrantyNeedsUpdate(row.warranty_until, t)) continue;
        // Nur schreiben, wenn der gelesene Wert noch steht (ein paralleler Handeintrag gewinnt).
        const r = await pool.query(
          `UPDATE general_devices SET warranty_until = $2 WHERE id = $1 AND COALESCE(warranty_until, '') = $3`,
          [row.id, t.date, row.warranty_until || ""]);
        filled += r.rowCount || 0;
      }
    }
    console.log(filled ? `Garantie nachgezogen: "${c.name}" (${filled} Gerät${filled === 1 ? "" : "e"})` : `Garantie: "${c.name}" hat sie schon (unverändert).`);
  }
}

// Elfte Stufe (Paket rl-suche-bericht, Migration 073): Hardwarealter und die beiden Such-Tags bei Demo-
// Kunden nachziehen, die es schon vor dem Anschaffungsdatum gab. Gefüllt wird nur ein LEERES
// anschaffungsdatum (ein Handwert bleibt) und nur bei einem Kunden, den dieser Seed selbst angelegt hat.
// Tags: anlegen, wenn es sie nicht gibt, und zuordnen, wenn die Zuordnung fehlt (zweiter Lauf: nichts).
async function runHardwareAge(pool) {
  for (const c of DEMO_CUSTOMERS) {
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2
                       AND a.entity_type = 'customer' AND a.action = 'created')
        ORDER BY c.id LIMIT 1`, [c.name, ACTOR]);
    if (!own.rows.length) continue;
    const customerId = own.rows[0].id;
    let dated = 0;
    for (const d of c.devices) {
      const r = await pool.query(
        `UPDATE general_devices SET anschaffungsdatum = $3 WHERE customer_id = $1 AND name = $2 AND anschaffungsdatum = ''`,
        [customerId, d.name, d.anschaffung]);
      dated += r.rowCount || 0;
    }
    let assigned = 0;
    for (const t of SEARCH_TAGS.filter((x) => x.customer === c.name)) {
      const tag = await pool.query(
        `INSERT INTO tags (customer_id, name, created_by) VALUES ($1, $2, $3)
         ON CONFLICT (customer_id, lower(name)) DO UPDATE SET name = tags.name RETURNING id`, [customerId, t.name, ACTOR]);
      for (const name of t.general_devices) {
        const r = await pool.query(
          `INSERT INTO tag_assignments (tag_id, entity_type, entity_id, created_by)
           SELECT $1, 'general_device', gd.id, $3 FROM general_devices gd WHERE gd.customer_id = $2 AND gd.name = $4
           ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`, [tag.rows[0].id, customerId, ACTOR, name]);
        assigned += r.rowCount || 0;
      }
    }
    console.log(dated || assigned
      ? `Hardwarealter nachgezogen: "${c.name}" (${dated} Anschaffungsdatum/-daten, ${assigned} Tag-Zuordnung(en))`
      : `Hardwarealter: "${c.name}" hat es schon (unverändert).`);
  }
}

// Vierte Stufe: frühere Läufe haben Demo-Alarmen und dem Demo-Vorfall Ticketnummern (T-2026-0417,
// T-2026-0421) als reinen Freitext mitgegeben; im Service Desk gibt es diese Tickets nicht (dort
// zählt der Kreis T-10xx). Der Verweis wird bei Demo-Kunden dieses Seeds entfernt (idempotent:
// ein zweiter Lauf findet nichts mehr). Ein echtes Ticket am Alarm hat immer eine ticket_url und
// bleibt unberührt; der Alarm zeigt danach ganz normal „Ticket anlegen".
const FAKE_TICKET_LABELS = ["T-2026-0417", "T-2026-0421"];
async function runTicketLabelFix(pool) {
  const own = `SELECT c.id FROM customers c WHERE EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $1
                 AND a.entity_type = 'customer' AND a.action = 'created')`;
  const a = await pool.query(
    `UPDATE rmm_alerts SET ticket_label = '' WHERE ticket_label = ANY($2) AND COALESCE(ticket_url, '') = '' AND customer_id IN (${own})`, [ACTOR, FAKE_TICKET_LABELS]);
  const i = await pool.query(
    `UPDATE rmm_incidents SET ticket_label = '' WHERE ticket_label = ANY($2) AND customer_id IN (${own})`, [ACTOR, FAKE_TICKET_LABELS]);
  const e = await pool.query(
    `DELETE FROM rmm_incident_events WHERE kind = 'ticket' AND detail LIKE 'T-2026-04%'
        AND incident_id IN (SELECT id FROM rmm_incidents WHERE customer_id IN (${own}))`, [ACTOR]);
  const n = (a.rowCount || 0) + (i.rowCount || 0) + (e.rowCount || 0);
  console.log(n ? `Ticketverweis bereinigt: ${a.rowCount || 0} Alarm(e), ${i.rowCount || 0} Vorfall/Vorfälle, ${e.rowCount || 0} Ereignis(se).` : "Ticketverweise: nichts zu bereinigen.");
}

// Zweite Stufe: RMM-/Betriebsdaten an die Demo-Kunden hängen (seed-demo-rmm.js). Je Kunde eine
// Transaktion; die Marke im Prüfprotokoll gehört in dieselbe Transaktion wie die Daten.
async function runRmm(pool) {
  const total = {};
  let seeded = 0;
  let skipped = 0;
  for (const c of DEMO_CUSTOMERS) {
    // Nur ein Kunde, den dieser Seed selbst angelegt hat — ein echter Kunde gleichen Namens bekommt
    // keine erfundenen Agenten. Gelöschte (Papierkorb) ebenfalls nicht.
    const own = await pool.query(
      `SELECT c.id FROM customers c
        WHERE lower(c.name) = lower($1) AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM audit_log a WHERE a.customer_id = c.id AND a.actor = $2
                       AND a.entity_type = 'customer' AND a.action = 'created')
        ORDER BY c.id LIMIT 1`,
      [c.name, ACTOR]
    );
    if (own.rows.length === 0) {
      console.log(`RMM übersprungen: "${c.name}" stammt nicht aus diesem Seed (oder ist gelöscht).`);
      skipped++;
      continue;
    }
    const customerId = own.rows[0].id;
    const done = await pool.query(
      `SELECT 1 FROM audit_log WHERE customer_id = $1 AND actor = $2 AND entity_type = $3 LIMIT 1`,
      [customerId, ACTOR, RMM_MARKER]
    );
    if (done.rows.length > 0) {
      console.log(`RMM übersprungen: "${c.name}" hat die RMM-Demo-Daten bereits.`);
      skipped++;
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const counts = await rmmSeed.seedRmmForCustomer(client, c, customerId, { counts: {} });
      await client.query(
        `INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
         VALUES ($1, $2, $3, 'RMM-Demo', 'created', $4, $5)`,
        [customerId, c.name, RMM_MARKER, "RMM-Demo-Daten aus seed-demo-rmm.js (frei erfunden)", ACTOR]
      );
      await client.query("COMMIT");
      console.log(`RMM angelegt: "${c.name}" (Kunde #${customerId})`);
      console.log(formatRmmCounts(counts, "    "));
      for (const [k, v] of Object.entries(counts)) total[k] = (total[k] || 0) + v;
      seeded++;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  return { seeded, skipped, total };
}

// Dieselbe Marke liest lib/demo-customers.js (Check-Lauf, Benachrichtigungen, Fristen-Mails).
const RMM_MARKER = require("./lib/demo-customers").MARKER_TYPE;

function formatRmmCounts(counts, indent) {
  const labels = rmmSeed.COUNT_LABELS;
  const width = Math.max(...Object.keys(counts).map((k) => (labels[k] || k).length), 10);
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${indent}${(labels[k] || k).padEnd(width)}  ${String(v).padStart(4)}`)
    .join("\n");
}

async function rmmDryRunReport(customers) {
  const { per, total } = await rmmSeed.dryRunCounts(customers);
  const lines = ["RMM- und Betriebsdaten (seed-demo-rmm.js), je Demo-Kunde einmal:", ""];
  for (const p of per) {
    lines.push(`Kunde: ${p.name}`);
    lines.push(formatRmmCounts(p.counts, "  "));
    lines.push("");
  }
  lines.push("Gesamt RMM:");
  lines.push(formatRmmCounts(total, "  "));
  lines.push("");
  lines.push("M365-Vorschläge berechnet der Schreiblauf mit refreshSuggestions() (hier nicht gezählt).");
  return lines.join("\n");
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (args.includes("--dry-run")) {
    console.log(dryRunReport(DEMO_CUSTOMERS));
    console.log("");
    console.log(await rmmDryRunReport(DEMO_CUSTOMERS));
    console.log("");
    console.log(await bereinigungDryRunReport());
    console.log("");
    const demoPlan = demoOncallPlan();
    console.log(`Bereitschaft (einmal, bei "${MUSTERBAU.name}"): Plan "${demoPlan.name}" mit ${demoPlan.shifts.length} Schichten, ${demoPlan.overrides.length} Vertretung und Rückfall-Empfänger; Regel "${DEMO_ONCALL_RULE.name}" mit ${demoOncallStages(0).length} Eskalationsstufen (sendet nichts: Demo-Kunde).`);
    return 0;
  }
  const unknown = args.filter((a) => a.startsWith("-"));
  if (unknown.length > 0) {
    console.error(`Unbekannte Option: ${unknown.join(", ")}\n`);
    process.stdout.write(HELP);
    return 2;
  }
  await run();
  return 0;
}

if (require.main === module) {
  main(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error("Seed fehlgeschlagen:", err.message);
      process.exitCode = 1;
    });
}

module.exports = { DEMO_SCHRANK, DEMO_BODEN, DEMO_RAUM, DEMO_PLANUNG, runPlanungDemo, raumDemoLine, runRaumDemo, demoBodenPorts, demoSchrankPorts, demoOncallPlan, demoOncallStages, ACTOR, demoScanToken, demoAnschaffung, SEARCH_TAGS, runHardwareAge, runTicketLabelFix, warrantyTargets, runWarranty, FAKE_TICKET_LABELS, DEMO_CUSTOMERS, countCustomer, totals, dryRunReport, rmmDryRunReport, bereinigungDryRunReport, runNachzugBereinigung, HELP, main };
