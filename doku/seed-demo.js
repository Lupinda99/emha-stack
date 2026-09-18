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
//
// Alle Domains liegen unter `.example` (RFC 2606), alle Personen und Passwörter sind erfunden.

const { encryptField, fieldAad } = require("./crypto-fields");

const ACTOR = "seed-demo";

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
    { name: "NB-HOFFMANN", ip: "10.10.0.105", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:0A:00:69", ort: "Zentrale Ulm", hersteller: "Dell Latitude 5440", note: "Bauleitung, VPN-Zugang", user: "", pw: "" },
    { name: "NB-SCHMITT", ip: "10.10.0.106", typ: "Notebook", os: "Windows 11 Pro", mac: "F8:BC:12:0A:00:6A", ort: "Zentrale Ulm", hersteller: "Dell Latitude 5440", note: "Bauleitung Außendienst, VPN-Zugang", user: "", pw: "" },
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
  providers: [
    { anbieter: "Telekom Deutschland (Internet Zentrale)", benutzername: "mb-zentrale@t-online.example", pw: "Demo-2026!Telekom", kundennummer: "MB-100-4711", link: "https://kundencenter.telekom.example", sonstiges: "VDSL 250/40, feste IP 198.51.100.14, Vertrag bis 31.08.2027" },
    { anbieter: "sipgate team (Telefonie)", benutzername: "musterbau-sip", pw: "Demo-2026!Sipgate", kundennummer: "SG-88213", link: "https://app.sipgate.example", sonstiges: "SIP-Trunk mit 8 Kanälen, Rufnummernblock 0731/xxxx" },
    { anbieter: "united-domains (Domain und Mail)", benutzername: "hostmaster@musterbau.example", pw: "Demo-2026!Domain", kundennummer: "UD-552019", link: "https://www.united-domains.example", sonstiges: "Domain musterbau.example, MX auf Microsoft 365" },
  ],
  credentials: [
    { anwendung: "Firewall FW-01 (pfSense)", portal: "https://10.10.0.1", benutzer: "admin", pw: "Demo-2026!Firewall", bemerkung: "Nur aus VLAN 10 erreichbar, Zwei-Faktor über TOTP" },
    { anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@musterbau.example", pw: "Demo-2026!M365-Admin", bemerkung: "Globaler Administrator, MFA per App" },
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
    { anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@praxis-beispiel.example", pw: "Demo-2026!M365-Praxis", bemerkung: "Globaler Administrator, MFA per App" },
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
    { anwendung: "Microsoft 365 Admin Center", portal: "https://admin.microsoft.com", benutzer: "admin@kanzlei-muster.example", pw: "Demo-2026!M365-Kanzlei", bemerkung: "Globaler Administrator, MFA per App" },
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
};

const DEMO_CUSTOMERS = [MUSTERBAU, PRAXIS, KANZLEI];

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
    it_users: c.users.length,
    providers: c.providers.length,
    access_credentials: c.credentials.length,
    licenses: c.licenses.length,
    tags: c.tags.length,
    tag_assignments: c.tags.reduce((n, t) => n + t.general_devices.length + t.licenses.length, 0),
    notes: c.runbooks.length,
    note_steps: c.runbooks.reduce((n, t) => n + t.steps.length, 0),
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
  it_users: "Benutzer",
  providers: "Provider",
  access_credentials: "Zugangsdaten",
  licenses: "Lizenzen",
  tags: "Tags",
  tag_assignments: "Tag-Zuordnungen",
  notes: "Notizen",
  note_steps: "Notiz-Schritte",
};

function formatCounts(counts, indent) {
  const width = Math.max(...Object.values(COUNT_LABELS).map((l) => l.length));
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${indent}${(COUNT_LABELS[k] || k).padEnd(width)}  ${String(v).padStart(4)}`)
    .join("\n");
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
  lines.push("Vorhandene Kunden gleichen Namens werden übersprungen; fremde Daten werden nie verändert.");
  return lines.join("\n");
}

const HELP = `doku Demo-Seed

Legt drei frei erfundene Demo-Kunden mit Standorten, Netzwerk-Übersicht, WLANs, Geräten,
Benutzern, Providern, Zugangsdaten, Lizenzen, Tags, Notizen und (bei zwei Kunden) einem
Serverschrank samt Ports und Verbindungen an.

Aufruf:
  node seed-demo.js              Demo-Kunden anlegen (idempotent)
  node seed-demo.js --dry-run    nur anzeigen, was angelegt würde — ohne Datenbank
  node seed-demo.js --help       diese Hilfe

Verhalten:
  * Ein Kunde, den es unter demselben Namen schon gibt, wird vollständig übersprungen.
  * Es wird ausschließlich eingefügt — kein UPDATE, kein DELETE an bestehenden Daten.
  * Passwortfelder werden wie in der App über crypto-fields.js verschlüsselt (AES-256-GCM
    mit AAD-Bindung an Tabelle, Spalte und Kunde). Dafür muss DOKU_ENCRYPTION_KEY gesetzt sein.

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
          bemerkungen, location_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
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

  for (const p of c.providers) {
    await client.query(
      `INSERT INTO providers (customer_id, anbieter, benutzername, passwort, kundennummer, link,
                              sonstiges, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [customerId, p.anbieter, p.benutzername, enc("providers", "passwort", customerId, p.pw), p.kundennummer, p.link || "", p.sonstiges || "", ACTOR]
    );
  }

  for (const a of c.credentials) {
    await client.query(
      `INSERT INTO access_credentials (customer_id, anwendung, portal, benutzer, passwort, bemerkung, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [customerId, a.anwendung, a.portal, a.benutzer, enc("access_credentials", "passwort", customerId, a.pw), a.bemerkung || "", ACTOR]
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

  for (const n of c.runbooks) {
    const res = await client.query(
      `INSERT INTO notes (customer_id, titel, inhalt, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [customerId, n.titel, n.inhalt, ACTOR]
    );
    const noteId = res.rows[0].id;
    for (let i = 0; i < n.steps.length; i++) {
      await client.query(
        `INSERT INTO note_steps (note_id, position, text, done, done_by) VALUES ($1, $2, $3, false, '')`,
        [noteId, i, n.steps[i]]
      );
    }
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
                              poe, know_url, power_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '', $9) RETURNING id`,
        [rackId, d.name, d.type, d.position_u, d.height_u || 1, portCount, sfpCount, !!d.poe, d.power_source || ""]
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
  } finally {
    await pool.end();
  }

  console.log("");
  console.log(`Fertig: ${created.length} Kunde(n) angelegt, ${skipped} übersprungen.`);
  if (created.length > 0) {
    console.log("Gesamtbestand dieses Laufs:");
    console.log(formatCounts(totals(created), "  "));
  }
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (args.includes("--dry-run")) {
    console.log(dryRunReport(DEMO_CUSTOMERS));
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

module.exports = { DEMO_CUSTOMERS, countCustomer, totals, dryRunReport, HELP, main };
