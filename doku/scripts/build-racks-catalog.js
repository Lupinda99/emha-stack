#!/usr/bin/env node
// build-racks-catalog.js — erzeugt lib/racks-catalog.json (Modellkatalog für Schränke) aus der freien Gerätesammlung der
// NetBox-Gemeinschaft (https://github.com/netbox-community/devicetype-library, Lizenz CC0 1.0). Läuft nur von Hand.
//
//   NODE_PATH=<ordner>/node_modules node doku/scripts/build-racks-catalog.js <sammlung> [--check] [--bericht <datei>]
//
// <sammlung>: Klon der Sammlung, gebraucht wird nur `device-types/` (ohne Bilder: `git clone --filter=blob:none --sparse`, dann
// `git sparse-checkout set device-types`). `js-yaml` (4.x, lädt von sich aus nur Daten, keine Typen mit Code) gehört nicht ins Repo:
// in einen eigenen Ordner installieren und über NODE_PATH angeben. --check: nur vergleichen (Ausgabe 0/1).
// --bericht: Zahlen je Hersteller und Art, dazu alles Weggelassene mit Grund.
//
// Übernommen werden nur Angaben (Hersteller, Modell, Artikelnummer, Höhe, Anschlüsse mit Namen, Leistung) — keine Bilder, ihre Rechte sind
// ungeklärt. Die Sammlung kennt keine Geräteart und nennt auch Kameras, Access Points und Module: Aufgenommen wird nur, was eine
// Regel in VENDORS ausdrücklich einer Art zuordnet. Was keine Regel trifft oder sich selbst widerspricht, fehlt lieber.
//
// Kennung: nb-<slug der Sammlung>, sie steht in devices.library_model. Modelle, die in einem neuen Stand fehlen, bleiben deshalb in der
// Datei (Kennzeichen „x“, nicht mehr angeboten) — sonst verlören eingebaute Geräte ihre Zeichnung.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const OUT = path.join(__dirname, "..", "lib", "racks-catalog.json");
const SOURCE = "https://github.com/netbox-community/devicetype-library";

// --- Hersteller und Arten --------------------------------------------------------------------------------------------------
//
// Ordner der Sammlung → { name: Anzeige, rules: [[Muster auf den Modellnamen, Art, Zusatz]] }. Die erste passende Regel gilt; Art null =
// bewusst nicht übernehmen. Zusatz: vendor (anderer Anzeigename), desk (Tischgerät, auch wenn die Sammlung ihm eine Höhe gibt).
const S = "switch", F = "firewall", R = "router", V = "server", N = "nas", U = "usv", P = "pdu", T = "patchpanel", K = "telefonie";
const DESK = { desk: true };

const VENDORS = {
  // Netzwerk
  Ubiquiti: { rules: [
    [/^(UniFi Switch|Switch Enterprise|UniFi Pro Max|US-8-150W|USW-Pro|EdgeSwitch|ES-\d|EdgePoint EP-S16|UISP Switch|Enterprise Campus)/i, S],
    [/^(EdgeRouter (?!Rack)|ER-X|EdgePoint Router|UISP (Router|Console))/, R],
    [/^(UniFi Dream (Machine|Router)|UniFi Cloud Gateway|UniFi Gateway|UniFi Express|UniFi Security Gateway|USG$|Enterprise Fortress Gateway)/, F],
    [/^UNAS /, N],
    [/^((UniFi |Enterprise )(Protect )?Network Video Recorder|UniFi Application Server|(UniFi )?Cloud Key)/, V],
    [/^UPS 2U \(EU\)/, U],
  ] },
  Cisco: { rules: [
    [/^Meraki MS/, S, { vendor: "Cisco Meraki" }],
    [/^Meraki MX/, F, { vendor: "Cisco Meraki" }],
    // Regionale Funkvarianten derselben Router (für Europa gilt E).
    [/^ISR 1111-8P(LTE..)?W[ABFHNQRZ]$/, null],
    [/^(ASA55|Firepower|FPR(?!1K)|CSF)/, F],
    [/^(ASR-9|ASR-901)/, null],
    [/^(Catalyst (C?8[1-5]|88\d|C?89\d|921|7201)|C8161|C888|819G|891fw|C1121|C2621|ISR|ASR|vEdge|17\d\d|2951|RV\d)/, R],
    [/^(Catalyst (91|98|C?W9|Digital|Blade|45\d\d(-E)?$|65\d\d|C45(07|10)|6807)|CW98|IE-)/i, null],
    [/^(Catalyst|WS-|C9[235]|CBS|S[FGX]\d|Nexus|N2K|N9|ME-3|MDS 9|CMICR|UCS-FI|UCS 6536)/i, S],
    [/^(UCS-C2|UCS C[24]|UCSC-C|UCS-S3260|APIC|FMC|DN[12]-HW)/, V],
  ] },
  HPE: { rules: [
    [/^Aruba (AP|IAP|MC|MM|7\d\d\d|9\d\d\d|640)/, null],
    [/^Aruba EC-/, R, { vendor: "Aruba" }],
    [/^Aruba \d/, S, { vendor: "Aruba" }],
    [/^(FlexNetwork (HSR|MSR)|HPE MSR|MSR\d)/, R],
    [/^(1810|3100|A5\d|S[35]\d{3}|Comware|FlexFabric|FlexNetwork|HP (3100|5120)|HPE 5500|OfficeConnect|ProCurve(?! 6[03]0)|SN\d)/, S],
    [/^ProLiant[ -](?!BL|XL)|^(HPE Apollo R4200|SimpliVity)/, V],
    [/^StoreEasy/, N],
  ] },
  Juniper: { rules: [[/^(EX|QFX)\d/, S], [/^(SRX\d|NetScreen SSG)/, F], [/^(MX|ACX)\d/, R]] },
  // „FabricEngine“ ist dieselbe Hardware mit anderem Betriebssystem; die Sammlung führt sie doppelt und ohne Uplinks.
  "Extreme Networks": { rules: [[/FabricEngine|^BR-MLXE/, null], [/^(X\d|\d{4}[A-Z]?-|VSP-|BR-SLX)/, S]] },
  Arista: { rules: [[/^(CCS|DCS)-7/, S]] },
  Huawei: { rules: [[/^(S\d{3,4}|CE\d|CloudEngine|Huawei S\d)/, S], [/^AR\d/, R], [/^(Eudemon|USG)/, F], [/^\d{4}H-V/, V]] },
  "Alcatel-Lucent": { rules: [[/^OS\d/, S]] },
  Ruckus: { rules: [[/^ICX/, S]] },
  Brocade: { rules: [[/EPS/, null], [/^(ICX|FastIron|300$|G\d{3}|SAN Switch)/, S]] },
  "Allied Telesis": { rules: [[/^AR[34]050S/, F], [/^AR\d/, R], [/^(8000GS|GS9|x\d|XS9)/, S]] },
  Zyxel: { rules: [[/^(ES|GS|XGS|XMG)-?\d/, S], [/^USG/, F], [/^(VMG|P-660)/, R]] },
  Netgear: { rules: [[/^(GS|JGS|MS\d|XS\d|S3300|M4\d|ProSafe)/, S]] },
  "TP-Link": { rules: [[/^(TL-S[GEX]|SG\d|T[12]\d{3}|ES2\d)/i, S], [/^ER\d/, R], [/^OC\d/, V]] },
  "D-Link": { rules: [[/^(DES|DGS|DXS|DWS|GO-SW)/, S], [/^DFL/, F]] },
  MikroTik: { rules: [
    [/^(CRS|CSS|RB260)/, S],
    [/^(CCR|RB(750|951G|1100|1200|2011|3011|4011|5009)|hEX|L009|E50UG|E60iUGS)/, R],
  ] },
  LANCOM: { name: "LANCOM", rules: [[/^UF-/, F], [/^IGS-35/, null], [/^(GS|IGS|XS|YS|CS)-/, S], [/^(1[6789]\d\d|730|883|ISG)/, R]] },
  Draytek: { name: "DrayTek", rules: [[/^Vigor/, R]] },
  Teltonika: { rules: [[/^(RUT|TRB)/, R, DESK]] },
  AVM: { rules: [[/^FRITZ!Box/, R]] },
  Peplink: { rules: [[/^Balance/, R]] },
  FS: { rules: [[/^(S\d{4}|N\d{4})/, S], [/^C6P-/, T]] },
  Edgecore: { rules: [[/^(ECS|ES35|AS\d|\d{4}-)/, S]] },
  Mellanox: { name: "NVIDIA Mellanox", rules: [[/^(MSN|SN|SX1|SB|QM)\d/, S]] },
  Nvidia: { name: "NVIDIA Mellanox", rules: [[/^(SN|QM)\d/, S]] },
  TrendNet: { name: "TRENDnet", rules: [[/^(TE100|TEG)/, S], [/^TC-P/, T]] },
  LevelOne: { rules: [[/^GEU/, S]] },
  Linksys: { rules: [[/^LGS/, S]] },
  EnGenius: { rules: [[/^EWS(12|59)/, S]] },
  Datto: { rules: [[/^DSW/, S]] },
  Grandstream: { rules: [[/^GWN78/, S]] },
  "SMC Networks": { rules: [[/^SMCGS/, S]] },
  "3Com": { rules: [[/^\d/, S]] },
  Avaya: { rules: [[/^ERS/, S], [/^IP Office/, K]] },

  // Firewalls
  // FG-240D: die Anschlussnamen sind dort unbrauchbar.
  Fortinet: { rules: [[/Rugged|Module|^FortiGate 7\d{3}F|^FG-240D/, null], [/^(FortiGate|FG-|FortiWiFi)/, F], [/^FortiSwitch/, S]] },
  Sophos: { rules: [[/^XGS? /, F], [/^SD-RED/, R]] },
  WatchGuard: { rules: [[/^(Firebox|M\d)/, F]] },
  SonicWall: { rules: [[/^(NSa|NSsp|SOHO|TZ)/, F]] },
  "Palo Alto Networks": { rules: [[/Rack|\dR(-|$)/, null], [/^PA-\d/, F]] },
  "Check Point": { rules: [[/^SG\d/, F]] },
  Stormshield: { rules: [[/SN-?(S|M|XS|2)/, F]] },
  Barracuda: { rules: [[/^F\d/, F]] },
  Securepoint: { rules: [[/^(Black Dwarf|RC)/, F]] },
  Deciso: { rules: [[/^DEC/, F]] },
  OPNsense: { name: "Deciso", rules: [[/^DEC/, F]] },
  Netgate: { rules: [[/Security Gateway/, F]] },
  Forcepoint: { rules: [[/NGFW/, F]] },

  // Server und Speicher
  Dell: { rules: [
    [/^(PowerConnect|PowerSwitch|Connetrix)/, S],
    [/^PowerEdge (?!C6|F|M|VRTX)|^(VxRail|DR4100)/, V],
    [/^PowerVault NX/, N],
  ] },
  Lenovo: { rules: [[/^RackSwitch/, S], [/^(System x3|ThinkServer|ThinkSystem SR|ThinkAgile)/, V]] },
  Fujitsu: { rules: [[/^PRIMERGY [RT]X/i, V]] },
  Supermicro: { rules: [
    [/SSE-/, S],
    [/CHASSIS|SuperChassis|Motherboard|MBD-|SuperBlade|MicroCloud|[HT]\d?T[RN]|HC\d|-H8|MC-H/, null],
    [/^(SuperServer|A\+ Server|AS-|ASG-|SYS-|SuperStorage|Storage SuperServer|IoT SuperServer)/, V],
  ] },
  IBM: { rules: [[/^(System x|eServer)/, V], [/^SAN\d/, S]] },
  "Thomas-Krenn": { rules: [[/./, V]] },
  Intel: { rules: [[/^R\d{4}/, V]] },
  ASUS: { rules: [[/^(RS\d|ESC)/, V]] },
  Gigabyte: { rules: [[/^G\d/, V]] },
  ASRockRack: { name: "ASRock Rack", rules: [[/^\dU/, V]] },
  QNAP: { rules: [[/^(TS|TVS|ES)/, N]] },
  Synology: { rules: [[/^DS\d/, N, DESK], [/^(RS|FS)\d/, N]] },
  UGREEN: { rules: [[/^D[HX]/, N, DESK]] },
  Terramaster: { name: "TerraMaster", rules: [[/^F\d/, N]] },
  Infortrend: { rules: [[/^EonStor/, N]] },
  QSAN: { rules: [[/./, N]] },
  TrueNAS: { rules: [[/^R\d/, N]] },

  // Strom
  APC: { rules: [
    [/RMBP|LBP|BP\d?$|Battery Module/, null],
    [/^(AP[46789]\d|ATS |EPDU|APDU)/, P],
    [/^(Smart-UPS|SMT|SMC|SMX|SRT|SRV|SUA|SURT|BC\d|BX\d|BR\d|BN\d|SC\d)/, U],
  ] },
  Eaton: { rules: [
    [/EBM|BP72/, null],
    [/^(5PX|5SX|9PX|Tripp Lite S(MART|U))/, U],
    [/^(EATS|FLEXPDU|PW1|T2235|Pulsar STS|E[MS][A-Z]{2}\d|Tripp.Lite (PDU|ISOBAR|RS-))/, P],
    [/^Tripp Lite N(054|252)/, T],
  ] },
  CyberPower: { rules: [[/^(PDU|CPS)/, P], [/^(OR|PR|OLS|CP|BR)\d/, U]] },
  Vertiv: { rules: [[/^GXT/, U], [/^(VP|MG)\d/, P]] },
  Riello: { rules: [[/^(DLD|SDL|SDH|SDU)/, U]] },
  "ONLINE USV-Systeme": { name: "ONLINE USV", rules: [[/ R$/, U], [/^Xanto/, U, DESK]] },
  Socomec: { rules: [[/^Statys/, P]] },
  Bachmann: { rules: [[/./, P]] },
  Brennenstuhl: { rules: [[/./, P]] },
  Gude: { rules: [[/./, P]] },
  "Server Technology": { rules: [[/./, P]] },
  Raritan: { rules: [[/^PX/, P]] },
  Rittal: { rules: [[/^DK 72/, P]] },
  Legrand: { rules: [[/^J06/, P]] },
  Intellinet: { rules: [[/./, P]] },
  Logilink: { name: "LogiLink", rules: [[/^PDU/, P]] },
  ITK: { rules: [[/^PH/, P]] },
  "Good Connections": { rules: [[/^GC-/, P]] },
  "Penn Elcom": { rules: [[/Power Strip/, P]] },
  Avocent: { rules: [[/^PM\d/, P]] },

  // Verkabelung und Telefonie
  Panduit: { rules: [[/DIN Rail|Enclosure|Drawer/, null], [/Patch Panel/, T]] },
  Datwyler: { rules: [[/^Patch Panel/, T]] },
  CommScope: { rules: [[/^(360|CPP|FMS|MFPS)/, T]] },
  Corning: { rules: [[/^MAXCSV/, T]] },
  Leviton: { rules: [[/^69/, T]] },
  Belden: { rules: [[/^RV6/, T]] },
  Siemon: { rules: [[/patch panel/, T]] },
  Yeastar: { rules: [[/^P\d/, K]] },
  Sangoma: { rules: [[/^PBXact/, K]] },
};

// Von Hand nachgesehen: hier widersprechen die Anschlüsse der Sammlung dem Gerät (meist von einem anderen Modell übernommen).
const WRONG = new Set([
  "alcatel-lucent-os6465t-p24", "allied-telesis-gs970m-10", "arista-dcs-7050tx-48", "arista-dcs-7280cr-48-dc-f", "arista-dcs-7280cr-48-f",
  "bachmann-6x-power-socket", "cisco-asa5505", "cisco-asa5516x-k8", "cisco-c9200cx-12t-2x2g", "cisco-ws-c2960cg-8tl", "cisco-ws-c3850-12x48u-l",
  "d-link-dxs-3400-24tc", "dell-powerswitch-n1124p-on", "dell-powerswitch-s6100-on", "extreme-networks-5320-48p-8xe",
  "extreme-networks-x460-g2-24x-10ge4", "extreme-networks-x460-g2-48x-10ge4", "hpe-flexfabric-5700-32xgt-8xg-2qsfpp",
  "hpe-flexfabric-5700-40xg-2qsfpp", "lancom-xs-6128qf", "netgate-8300-security-gateway", "qnap-ts-1685-d1521-16g-550w",
]);

function classify(folder, fullName) {
  const v = VENDORS[folder];
  if (!v) return { reason: "Hersteller nicht ausgewählt" };
  const model = fullName.startsWith(`${folder} `) ? fullName.slice(folder.length + 1) : fullName;
  for (const [re, category, extra = {}] of v.rules) {
    if (re.test(model)) return category ? { category, vendor: extra.vendor || v.name || folder, desk: !!extra.desk } : { reason: "bewusst ausgelassen" };
  }
  return { reason: "keiner Art zugeordnet" };
}

const natural = (a, b) => a.localeCompare(b, "de", { numeric: true, sensitivity: "base" });

// --- Texte ----------------------------------------------------------------------------------------------------------------

// Fremde Texte: eine Zeile, nur druckbare Zeichen, begrenzt. ; | ~ = und / trennen in der Datei Listen, die ersten vier kommen in Namen nicht vor.
function clean(text, max = 60) {
  return String(text ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g, " ").replace(/[<>;|~=`\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

// --- Anschlussnamen: was am Gerät steht ---------------------------------------------------------------------------------------

// Buchsen je Schnittstellentyp. Alles, was ein Modul aufnimmt (SFP bis OSFP, auch 40G und 100G), zählt als SFP.
const RJ45 = /^(100base-tx|1000base-tx?|(2\.5|5|10)gbase-t)$/;
const CAGE = /base-x-(sfp|qsfp|osfp|dsfp|cfp|xfp|x2|gbic)|^\d+gfc-|^infiniband|^100base-(fx|x-sfp)$|^1000base-[sl]x$/;

const MGMT = /^(management|m?gmt|mgmteth|mgmnt|mgt|gigethernetmgmt|oob-?(mgmt|management)|mgmt-?(oob|port|if)|oobm?|me|meth|em|fxp|vme|re\d:mgmt|lom$|ilo|idrac|ipmi|bmc|xcc|imm|irmc|cimc|cmc|asmb\d*-ikvm)(?![a-z])/i;
const BOARD = { idrac: "iDRAC", ilo: "iLO", ipmi: "IPMI", bmc: "BMC", xcc: "XCC", imm: "IMM", irmc: "iRMC", cimc: "CIMC", lom: "LOM" };

// Wörter, die nur Tempo, Bauform oder Treiber nennen: am Gerät steht dort nur die Nummer.
const PLAIN = new RegExp("^(" + [
  "", "p", "ports?", "slot", "ethernet", "ether", "eth", "swp", "gbe", "ge", "g", "gb", "gi", "gig", "gige", "xe", "et", "mge", "fe", "fa", "te", "ce", "xge", "multige", "hu", "fo", "fou", "tw", "twe",
  "(hundred|fourhundred|forty|fifty|twentyfive|ten|five|two|x|fast|giga?|mega)?(gigabit|gig)?(ethernet|e)", "tfgigabitethernet", "gigabitethernet(sfp)?", "gigabitsfpplus", "tengigabitsfpplus",
  "gigethernet", "gigabiteth", "gport", "gbeport", "extremeethernet", "qxethernet", "sfp", "qsfp", "sfpport", "qsfpport", "fcport", "fc", "ib", "fge", "xg", "tf",
  "tengigabit", "igb", "igc", "ix", "ixl", "ax", "re", "ice", "xxv", "mvneta", "eno", "enp", "nicintegrated", "adapter", "network",
].join("|") + ")$");

const UPPER = /^(t?wan|t?lan|dmz|ha|eth|sfp|mgmt|isdn|dsl|vdsl|adsl|fon|uplink|hsci|sync|aux|usb|opt|com|xge|ge|vw|ctl|log)$/i;
const KEEP_CASE = /^(uplink|sync)$/i;
const word = (w) => (KEEP_CASE.test(w) ? w[0].toUpperCase() + w.slice(1).toLowerCase() : UPPER.test(w) ? w.toUpperCase() : w);

// „wan1“ → „WAN 1“, „LAN3“ → „LAN 3“, „internal2“ → „Internal 2“. Kurze Zeichen („X0“, „F1“, „a“) bleiben, wie sie sind.
function pretty(text) {
  const s = text.replace(/[_]+/g, " ").replace(/^port ?(?=[a-z]\d*$)/i, "").replace(/^(default|dedicated)[ -]/i, "").trim();
  if (/^[a-z]\d{0,2}$/i.test(s)) return s.toUpperCase();
  if (/^[a-z]{2,4}\d?-[ab]$/i.test(s)) return s.toUpperCase();
  return s.replace(/([A-Za-z]{2,})[-.]?(?=\d+(\/\d+)*$)/, "$1 ").replace(/\s+/g, " ")
    .split(/([ /-])/).map((w, i) => (UPPER.test(w) ? word(w) : i === 0 && /^[a-z]{3,}/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join("");
}

// Fehlt in einer sonst lückenlosen Reihe genau eine Buchse und kommt mit ihr eine übliche Größe heraus (24, 48 …), ist das ein Schreibfehler der
// Quelle: Ein Switch mit 48 Anschlüssen hat auch den 33.
const USUAL = [8, 12, 16, 24, 48];
function closeGap(list) {
  const blocks = new Map();
  for (const x of list) {
    const { word: w, path: p } = x.parsed;
    if (!p.length) continue;
    const key = `${w}|${p.slice(0, -1).join("/")}`;
    blocks.set(key, [...(blocks.get(key) || []), x]);
  }
  for (const block of blocks.values()) {
    const nrs = block.map((x) => x.parsed.path[x.parsed.path.length - 1]);
    const [lo, hi] = [Math.min(...nrs), Math.max(...nrs)];
    if (new Set(nrs).size !== nrs.length || hi - lo + 1 !== nrs.length + 1 || !USUAL.includes(hi - lo + 1)) continue;
    const gap = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k).find((n) => !nrs.includes(n));
    const before = block[nrs.indexOf(gap - 1)];
    list.splice(list.indexOf(before) + 1, 0, { ...before, parsed: { ...before.parsed, path: [...before.parsed.path.slice(0, -1), gap] } });
  }
  return list;
}

// Eine Schnittstelle zerlegen: { path: [Zahlen], word, text }. path leer = kein reiner Zahlenname. „GigabitEthernet1/0/7“ → [1, 0, 7],
// „2.5G Port 9 (PoE+)“ → [9], „wan1“ → „WAN 1“.
function parseName(raw) {
  const base = clean(raw, 80)
    .replace(/\{vc_position:(\d+)\}/g, "$1").replace(/\{[^}]*\}/g, "")
    .replace(/\((\d+)\)$/, " $1").replace(/\([^)]*\)/g, " ")
    .replace(/^(.*?\d)\s+-\s+\D.*$/, "$1")
    .replace(/\b\d+(\.\d+)?\s?(g|gb|gbe|ge|gbit|gbps|m|mbps)\b/gi, " ").replace(/ combo port$|['’]$/i, "")
    .replace(/(\/eth|_\d+g)$/i, "").replace(/^ethernet l\//i, "").replace(/-(igb|ice)(?=\d)/, "").replace(/^gigabit(?=[wl]an)/i, "")
    .replace(/^enp\d+s\d+f(\d+)$/, (_, n) => `enp${Number(n) + 1}`);
  // „RJ45“, „SFP“, „copper“ sagt schon die Buchse; übrig bleibt, was sie von den anderen unterscheidet. Ein Buchstabe hinter der Nummer
  // („25F“, „9A“) meint dieselbe Nummer als Kupfer oder Glas.
  const bare = base.replace(/q?sfp(-?dd|28|56|112|\+|plus|p)*(?![a-z])/gi, " ").replace(/\brj-?45\b|-copper$/gi, " ").replace(/(\d)[ABCFST]$/i, "$1")
    .replace(/[-_/ ]+$/, "").replace(/^[-_/ ]+/, "").replace(/\s+/g, " ").trim();
  const s = bare || base.replace(/\s+/g, " ").trim();
  const m = /^(.*?)(\d+(?:[/:.-]\d+)*)$/.exec(s);
  const w = (m ? m[1] : s).toLowerCase().replace(/[^a-z]/g, "");
  // Aufgedruckt ist „ETH 1“ nur, wo die Sammlung es groß schreibt; „eth1“ ist der Name im Betriebssystem.
  const printed = /^ETH[- ]?\d+$/.test(s);
  if (m && !printed && PLAIN.test(w)) return { path: m[2].split(/[/:.-]/).map(Number), word: w, text: pretty(s) };
  return { path: [], word: w, text: pretty(s) };
}

// Bezeichnung am Gerät (`label`), wenn sie kurz, brauchbar und nur einmal vergeben ist, sonst der Name der Schnittstelle.
function shownName(i, labels) {
  const label = clean(i.label, 40);
  return label && label.length <= 16 && /[a-z0-9]/i.test(label) && labels.get(label) === 1 ? label : clean(i.name, 80);
}

// Namen einer Art von Buchsen: reine Nummern als Ziffern, alles andere als Text; jeder Name kommt nur einmal vor.
// list: [{ i (Schnittstelle), parsed }]. form: Bauform für zweite Gruppen mit denselben Nummern („QSFP 1“ neben „SFP 1“).
function numberNames(list) {
  const plain = list.filter((x) => x.parsed.path.length);
  // Welche Stelle zählt? Die letzte, die sich innerhalb gleich gebauter Namen ändert („Ethernet49/1, 50/1“ → 49, 50).
  const shapes = new Map();
  for (const x of plain) {
    const key = `${x.parsed.word}:${x.parsed.path.length}`;
    if (!shapes.has(key)) shapes.set(key, []);
    shapes.get(key).push(x);
  }
  for (const group of shapes.values()) {
    let at = group[0].parsed.path.length - 1;
    while (at > 0 && group.length > 1 && group.every((x) => x.parsed.path[at] === group[0].parsed.path[at])) at--;
    if (at === 0 && group.length > 1 && group.every((x) => x.parsed.path[0] === group[0].parsed.path[0])) at = group[0].parsed.path.length - 1;
    for (const x of group) {
      x.nr = x.parsed.path[at];
      x.block = `${x.parsed.word}|${x.parsed.path.slice(0, at).join("/")}|${x.i.type}`;
    }
  }
  const used = new Set();
  const blocks = new Map();
  for (const x of plain) {
    if (!blocks.has(x.block)) blocks.set(x.block, []);
    blocks.get(x.block).push(x);
  }
  // Der größte Block behält die bloßen Nummern: „1–48“ und daneben „QSFP 1–6“, nicht umgekehrt. Bei gleicher Größe der ohne eigene
  // Bauform: „1, 2“ und daneben „SFP+ 1, 2“.
  for (const block of [...blocks.values()].sort((a, b) => b.length - a.length || !!cageForm(a[0].i.type) - !!cageForm(b[0].i.type))) {
    const clash = block.some((x) => used.has(String(x.nr))) || new Set(block.map((x) => x.nr)).size !== block.length;
    for (const x of block) x.name = unique(clash ? secondName(x, used) : String(x.nr), used);
  }
  for (const x of list) if (!x.name) x.name = unique(x.parsed.text || "Anschluss", used);
  return list.map((x) => x.name);
}

// „LAN 4, LAN 5, WAN 1, WAN/LAN 2 …“: über mehrere Wörter durchgezählt, also in der Reihenfolge der Nummern wie am Gerät.
function inOrder(names) {
  const nr = (n) => Number((/ (\d+)$/.exec(n) || [])[1]);
  const sorted = [...names].sort((a, b) => nr(a) - nr(b));
  return new Set(names.map((n) => n.replace(/ \d+$/, ""))).size > 1 && sorted.every((n, k) => nr(n) === nr(sorted[0]) + k) ? sorted : names;
}

// Zweite Gruppe mit denselben Nummern: bei Glas die Bauform davor („QSFP 1“), bei Kupfer das Tempo wie in der Kurzform von Cisco („Gi0/1“),
// sonst die ganze Nummer („1/3/1“). „SFP 1“ allein geht nicht: so nennt doku schon den ersten SFP-Platz.
const SPEED = { "100base-tx": "Fa", "1000base-t": "Gi", "1000base-tx": "Gi", "2.5gbase-t": "Tw", "5gbase-t": "Fi", "10gbase-t": "Te" };
const cageForm = (type) => (/dd|osfp/.test(type) ? "QSFP-DD" : /qsfp/.test(type) ? "QSFP" : /sfp28/.test(type) ? "SFP28" : /10gbase-x/.test(type) ? "SFP+" : "");
function secondName(x, used) {
  const { type } = x.i;
  const form = cageForm(type);
  return form && !used.has(`${form} ${x.nr}`) ? `${form} ${x.nr}` : `${SPEED[type] || ""}${x.parsed.path.join("/")}`;
}
function unique(name, used) {
  let out = name;
  for (let n = 2; used.has(out); n++) out = `${name} (${n})`;
  used.add(out);
  return out;
}

// --- Anschlüsse eines Geräts -------------------------------------------------------------------------------------------------

// Netzwerk, Verwaltung und Sonderbuchsen aus `interfaces`. ISDN und Telefon führt die Sammlung teils als Netzwerkbuchse.
function dataPorts(d, { perSpeed = false } = {}) {
  const rj45 = [];
  const sfp = [];
  const mgmt = [];
  const extra = [];
  const seenCage = new Map();
  const labels = new Map();
  for (const i of d.interfaces || []) labels.set(clean(i.label, 40), (labels.get(clean(i.label, 40)) || 0) + 1);
  // Tippfehler in der Quelle: Trägt fast jede Buchse „internal3“ den Aufdruck „3“, gilt auch für „internal5“ die 5 und nicht die „6“ daneben.
  const nrOf = (t) => Number((/(\d+)$/.exec(clean(t)) || [])[1]);
  const wordOf = (i) => clean(i.name).replace(/\d+$/, "");
  const agree = new Map();
  for (const i of d.interfaces || []) {
    if (!/^\d+$/.test(clean(i.label))) continue;
    const a = agree.get(wordOf(i)) || { same: 0, all: 0 };
    agree.set(wordOf(i), { same: a.same + (nrOf(i.label) === nrOf(i.name)), all: a.all + 1 });
  }
  const typo = (i) => /^\d+$/.test(clean(i.label)) && nrOf(i.label) !== nrOf(i.name) && agree.get(wordOf(i)).all >= 4 && agree.get(wordOf(i)).same === agree.get(wordOf(i)).all - 1;
  // Neben „port1“ ist „eth1“ kein Zähler, sondern der zweite Anschlussblock.
  const words = new Set((d.interfaces || []).filter((i) => RJ45.test(i.type) && !i.mgmt_only).map((i) => parseName(i.name).word));
  // Switches mit offenem Linux: „swp1“ sind die Anschlüsse, „eth0“ daneben ist die Verwaltung.
  const linux = (d.interfaces || []).some((i) => /^swp\d/.test(i.name));
  const manages = (i, text) => i.mgmt_only || MGMT.test(text) || (linux && /^eth\d$/.test(i.name));
  const parse = (i) => {
    const p = parseName(typo(i) ? String(nrOf(i.name)) : shownName(i, labels));
    return p.word === "eth" && p.path.length === 1 && words.has("eth") && words.has("port") ? { path: [], word: "eth", text: `ETH ${p.path[0]}` } : p;
  };
  for (const i of d.interfaces || []) {
    const text = `${i.name} ${i.label || ""}`;
    if (/battery|stack ?port|^stack\d|loopback|daisy|sensor|\busb\b/i.test(text) || /stack|virtual|lag|bridge|^ieee|^other-wireless|^lte$|^[345]g$/.test(i.type)) continue;
    const parsed = parse(i);
    const shown = clean(shownName(i, labels), 20);
    if (/isdn|\bs0\b|fon ?s\d/i.test(text)) extra.push({ kind: "isdn", name: parsed.text.replace("-", " ") });
    else if (/analog|fxs|\bfon ?\d?\b|phone/i.test(text)) extra.push({ kind: "tae", name: shown.replace(/^analog[\s-]*/i, "Analog ") });
    else if (i.type === "xdsl" || /dsl|g\.fast/i.test(text)) extra.push({ kind: "dsl", name: /dsl|g\.fast/i.test(shown) ? shown : "DSL" });
    else if (/expansion/i.test(text)) extra.push({ kind: "esata", name: parsed.text });
    else if (i.type === "docsis") extra.push({ kind: "coax", name: "Kabel" });
    else if (/pon$/.test(i.type)) extra.push({ kind: "fiber", name: "Glasfaser" });
    else if (/^(sfp|rj-?45) ?\/ ?(eth|rj-?45|sfp)$/i.test(clean(i.label))) (RJ45.test(i.type) ? rj45 : sfp).push({ i, parsed: { path: [], word: "combo", text: "Combo" } });
    else if (/^sfp/i.test(i.name) && RJ45.test(i.type)) sfp.push({ i: { ...i, type: "1000base-x-sfp" }, parsed });
    else if (RJ45.test(i.type)) (manages(i, parseName(i.name).text) ? mgmt : rj45).push({ i, parsed });
    else if (CAGE.test(i.type)) {
      // perSpeed (Juniper): derselbe SFP-Platz steht je Tempo einmal da („ge-0/1/0“ und „xe-0/1/0“) – eine Buchse. Andere Hersteller zählen je
      // Tempo neu, dort sind es zwei.
      const own = parseName(i.name);
      const key = perSpeed && own.path.length > 1 ? own.path.join("/") : "";
      if (key && seenCage.has(key) && seenCage.get(key) !== own.word) continue;
      if (key) seenCage.set(key, own.word);
      if (manages(i, own.text)) mgmt.push({ i, parsed, cage: true });
      else sfp.push({ i, parsed });
    }
  }
  // Telefon und ISDN stehen oft in der Reihenfolge der Platine da („Analog 2/4“ vor „Analog 1/3“).
  extra.sort((a, b) => (a.kind === b.kind ? natural(a.name, b.name) : 0));
  return { rj45: closeGap(rj45), sfp: closeGap(sfp), mgmt, extra };
}

// Fernwartung heißt wie auf der Platine (iDRAC, iLO …), sonst „MGMT“.
function mgmtNames(list) {
  const base = list.map(({ i }) => {
    const m = /^(idrac|ilo|ipmi|bmc|xcc|imm|irmc|cimc|lom)/i.exec(clean(i.name));
    return m ? BOARD[m[1].toLowerCase()] : "MGMT";
  });
  return base.map((b, k) => (base.filter((x) => x === b).length > 1 ? `${b} ${base.slice(0, k + 1).filter((x) => x === b).length}` : b));
}

const AC_INLET = { "iec-60320-c20": "c20", "iec-60320-c22": "c20" };
const DC_INLET = /^(dc-terminal|usb|molex)/;
const isDc = (p, category) => DC_INLET.test(p.type) || (p.type === "other" && /\bdc\b/i.test(p.name)) || (p.type === "hardwired" && category !== U && category !== P);
const NOT_INLET = /batter|\bebm\b|\bebc\b|xlbp|\brps\b|\bxps\b|\bext\b|usp-rps/i;
const PSU_BAY = /^(\d+\/)?(ps|psu|psm|psi|pwr|pem|power|power[ _-]?supply)([ _-]?(unit|module|slot|bay))?[ #_-]*[a-z]?\d{0,2}$/i;

function inlets(d, category) {
  let list = (d["power-ports"] || []).filter((p) => !NOT_INLET.test(`${p.name} ${p.label || ""}`) && p.type !== "ubiquiti-smartpower")
    .map((p) => ({ shape: AC_INLET[p.type] || (isDc(p, category) ? "dc" : "c14") }));
  // Netzteile zum Einschieben führt die Sammlung als Einschub, nicht als Stromanschluss.
  if (!list.length && category !== U && category !== P) list = (d["module-bays"] || []).filter((b) => PSU_BAY.test(clean(b.name))).slice(0, 8).map(() => ({ shape: "c14" }));
  const many = list.length > 1;
  return list.map((p, k) => ({
    ...p,
    name: category === U || category === P ? (many ? `Eingang ${k + 1}` : "AC-Eingang") : many ? `Netzteil ${k + 1}` : p.shape === "dc" ? "DC-Eingang" : "AC-Eingang",
  }));
}

// Dosen und Ausgänge. Nordamerikanische, britische und Schweizer Stecker gibt es hier nicht: solche Geräte fallen ganz weg.
const FOREIGN = /^(nema|cs8|nbr|ita-[gjn])/;
const SOCKET = { "iec-60320-c13": "c13", "iec-60320-c15": "c13", "eaton-c39": "c13", "hdot-cx": "c13", "iec-60320-c19": "c19", "ita-f": "schuko", "ita-e": "schuko", "iec-60309-2p-e-6h": "schuko" };
function outletName(raw) {
  const s = clean(raw, 60).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  let m;
  if ((m = /battery backup(?:\/surge)?( iec)?\D*(\d+)$/i.exec(s))) return `Batterie + Überspannung ${m[1] ? "IEC " : ""}${m[2]}`;
  if ((m = /^(?:surge only|.*surge protection) ?(\d+)$/i.exec(s))) return `nur Überspannung ${m[1]}`;
  if ((m = /^primary group ?-? ?(?:output|outlet) ?(\d+)$/i.exec(s))) return `Hauptgruppe ${m[1]}`;
  if ((m = /^(group|bank|circuit) ?(\d+) ?-? ?(?:output|outlet) ?(\d+)$/i.exec(s))) return `${{ group: "Gruppe", bank: "Bank", circuit: "Kreis" }[m[1].toLowerCase()]} ${m[2]}-${m[3]}`;
  if ((m = /^16A (?:outlet|output) ?(\d*)$/i.exec(s))) return `16 A${m[1] ? ` ${m[1]}` : ""}`;
  if ((m = /^(?:power )?(?:outlet|output|port|out|pm)[ -]*0*(\d+)$/i.exec(s) || /^0*(\d+)$/.exec(s))) return m[1];
  if ((m = /^(?:power )?outlet (c\d\d)$/i.exec(s))) return m[1].toUpperCase();
  if ((m = /^(front|rear) ?(\d+)$/i.exec(s))) return `${m[1].toLowerCase() === "front" ? "Vorn" : "Hinten"} ${m[2]}`;
  if ((m = /(non )?programmable (\d+a?)$/i.exec(s))) return `${m[1] ? "Nicht schaltbar" : "Schaltbar"} ${m[2]}`;
  if (/^power out$/i.test(s)) return "Ausgang";
  if ((m = /^primary group (.+)$/i.exec(s))) return `Hauptgruppe ${m[1]}`;
  if ((m = /^(c1[39])[- ](\d+)$/i.exec(s))) return `${m[1].toUpperCase()} ${m[2]}`;
  return s;
}
function outlets(d) {
  const used = new Set();
  return (d["power-outlets"] || []).filter((o) => SOCKET[o.type]).map((o) => ({ shape: SOCKET[o.type], name: unique(outletName(o.name), used) }));
}

// Konsole und USB. `ports` = console-ports der Sammlung; dort stehen auch gewöhnliche USB-Buchsen.
function consolePorts(d, category) {
  const out = [];
  const box = category === V || category === N || category === U;
  for (const c of d["console-ports"] || []) {
    const name = `${c.name} ${c.label || ""}`;
    if (/\bcan\b|alarm|sensor|pdu|modem|keyboard|rpc|tel\d|\bth\d|temp|battery|daisy|esata|^v\.|ble\b.*c$/i.test(name)) continue;
    const con = /con|mgm|ttys|terminal|serial|\bcom|rs-?232|setup|service/i.test(c.name);
    if (/^rj-|^mini-din/.test(c.type)) {
      // USV und Leisten: RJ-Buchse mit serieller Leitung oder (APC) mit USB darauf.
      if (/usb/i.test(c.name)) out.push({ kind: "usb", shape: "rj45", name: "USB" });
      else if ((box || category === P) && /serial|rs-?(232|485)|\bcom/i.test(c.name)) out.push({ kind: "serial", shape: "rj45", name: "Seriell" });
      else out.push({ kind: "console", name: /^aux/i.test(c.name) ? "AUX" : "Konsole" });
    }
    else if (c.type === "de-9") out.push(box || category === P ? { kind: "serial", name: "Seriell" } : { kind: "console", shape: "db9", name: "Konsole" });
    else if (c.type === "usb-a") out.push(/con(sole)?\b/i.test(c.name) && !box ? { kind: "console", shape: "usb-a", name: "Konsole (USB)" } : { kind: "usb", name: "USB" });
    else if (/^usb-(b|c|mini|micro)/.test(c.type)) {
      const shape = c.type === "usb-b" ? "usb-b" : "usb-c";
      if (box) out.push({ kind: "usb", shape, name: con && c.type !== "usb-c" && category !== U ? "USB (Konsole)" : "USB" });
      else out.push({ kind: "console", shape, name: "Konsole (USB)" });
    }
  }
  return out.slice(0, 8);
}

// Gleiche Namen durchzählen: „USB“, „USB“ → „USB 1“, „USB 2“; „Konsole“ und „Konsole (USB)“ bleiben.
function countNames(list) {
  const total = (n) => list.filter((x) => x.name === n).length;
  const at = new Map();
  return list.map((x) => {
    if (total(x.name) < 2) return x;
    at.set(x.name, (at.get(x.name) || 0) + 1);
    return { ...x, name: `${x.name} ${at.get(x.name)}` };
  });
}

// Patchfeld: Buchsen aus front-ports. Kupfer zählt als RJ45, Glasfaser (LC, SC, ST …) als SFP – so passt ein SFP-Kabel ohne Rückfrage.
const FIBER = /^(lc|sc|st|lsh|mpo|fc)\b/;
function panelPorts(d) {
  const front = d["front-ports"] || [];
  const copper = front.filter((p) => p.type === "8p8c");
  const fiber = front.filter((p) => FIBER.test(p.type));
  const nums = (list) => list.map((p, k) => String(k + 1));
  return { rj45: nums(copper), sfp: nums(fiber).map((n, k) => `${clean(fiber[k].type).split("-")[0].toUpperCase()} ${n}`), other: front.length - copper.length - fiber.length };
}

// Leistung in Watt: übliche Aufnahme (allocated_draw), sonst Höchstwert. Zwei Netzteile teilen sich dieselbe Last, sie zählt einmal.
// Bei Servern, NAS und runden Werten ab 150 W steht dort die Nennleistung des Netzteils, bei USV und Leisten die durchgeleitete Last: weg damit.
function watts(d, category, poe) {
  if (![S, F, R, K].includes(category)) return null;
  const list = d["power-ports"] || [];
  const typical = Math.max(0, ...list.map((p) => Number(p.allocated_draw) || 0));
  const max = Math.max(0, ...list.map((p) => Number(p.maximum_draw) || 0));
  const w = typical || max;
  if (!w || (!typical && !poe && max >= 150 && max % 50 === 0)) return null;
  // Kein Switch ohne PoE mit einer Höheneinheit braucht über 200 W: abgeschrieben vom PoE-Schwestermodell.
  return category === S && !poe && d.u_height <= 1 && w > 200 ? null : Math.round(w);
}

// Liefert das Gerät PoE? Die Sammlung sagt es je Buchse; bei etlichen Switches fehlt das und steht nur im Namen, je Hersteller anders.
const POE_NAME = {
  Cisco: /^(Cisco )?(CBS|S[FG]\d|Catalyst C?1[0-3]00)\S*[-\d][FMHP]?P\b/, LANCOM: /^GS-\d+P\+?$/, MikroTik: /-\d+P-/, Zyxel: /HP(v\d)?$/, Netgear: /T(P|PP|LP)(v\d)?$/,
  "TP-Link": /\d(P|MP|M?PS|PCT)\b/, Linksys: /P$/, Dell: /\dP(-ON)?$/, Brocade: /\dP$/, Huawei: /-PWR-/, "3Com": /PWR/,
};
function givesPoe(folder, d, category) {
  if ((d.interfaces || []).some((i) => i.poe_mode === "pse")) return true;
  const name = `${d.model} ${d.part_number || ""}`;
  if (category === S) return /poe/i.test(name) || (!!POE_NAME[folder] && POE_NAME[folder].test(d.model));
  return category === F && /-poe\b/i.test(name);
}

const KG = { kg: 1, g: 0.001, lb: 0.4536, oz: 0.02835 };
const kilos = (d) => (Number(d.weight) > 0 && KG[d.weight_unit] ? d.weight * KG[d.weight_unit] : null);

// --- Umwandeln -----------------------------------------------------------------------------------------------------------------

function idFor(slug) {
  const id = `nb-${String(slug).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
  if (id.length <= 64) return id;
  return `${id.slice(0, 57).replace(/-+$/, "")}-${crypto.createHash("sha256").update(id).digest("hex").slice(0, 6)}`;
}

// Modell ohne den Hersteller davor („Aruba 2530-24G“ → „2530-24G“): ihn setzt lib/rack-catalog.js bei jedem Modell davor.
function modelName(d, vendor) {
  let name = clean(d.model, 80).replace(/^CATALYST /, "Catalyst ").replace(/^Unifi /, "UniFi ");
  for (const v of [vendor, d.manufacturer, vendor.split(" ").pop(), vendor === "HPE" ? "HP" : ""]) {
    if (v && name.toLowerCase().startsWith(`${String(v).toLowerCase()} `)) name = name.slice(String(v).length + 1).trim();
  }
  return name;
}

// Bekannte Fehler der Sammlung. Aruba 2930F: die Verwaltung ist nur eine Adresse, keine eigene Buchse (die hat erst der 2930M).
// Catalyst 9200L: die vier SFP-Uplinks („…1/1/1“) stehen bei einigen Modellen als Kupfer da.
function fixSource(d) {
  if (/^Aruba 2930F-/.test(d.model)) return { ...d, interfaces: (d.interfaces || []).filter((i) => !i.mgmt_only) };
  if (!/^Catalyst 9200L-/.test(d.model)) return d;
  return { ...d, interfaces: (d.interfaces || []).map((i) => (/\/1\/\d$/.test(i.name) && RJ45.test(i.type) ? { ...i, type: "1000base-x-sfp" } : i)) };
}

// Ein Gerätetyp der Sammlung → { row } (Zeile der Datei als Objekt) oder { reason }.
function convert(folder, source) {
  if (WRONG.has(source.slug)) return { reason: "Angaben der Sammlung widersprechen dem Gerät" };
  const d = fixSource(source);
  const c = classify(folder, clean(d.model, 80));
  if (!c.category) return { reason: c.reason };
  const { category, vendor } = c;
  // „child“ ist bei Servern der Einschub eines Gehäuses, bei kleinen Firewalls nur das Gerät im 19-Zoll-Rahmen.
  if (category === V && d.subdevice_role === "child") return { reason: "Einschub in einem anderen Gerät" };
  const plugs = [...(d["power-ports"] || []), ...(d["power-outlets"] || [])];
  if ([U, P].includes(category) && plugs.some((p) => FOREIGN.test(p.type))) return { reason: "Stecker anderer Länder" };
  const height = Number(d.u_height) || 0;
  if (height > 10) return { reason: "Gehäuse mit Einschüben" };
  // Senkrechte Leisten (0 HE) haben im Schrank von doku keinen Platz, und ein Tischgerät sind sie auch nicht.
  if (category === P && height < 1) return { reason: "senkrechte Leiste (0 HE)" };

  const data = dataPorts(d, { perSpeed: folder === "Juniper" });
  const panel = category === T ? panelPorts(d) : null;
  if (panel && panel.other) return { reason: "Patchfeld mit anderen Buchsen" };
  // Verwaltung steht hinter den übrigen: so behält Anschluss 1 seine Nummer.
  const rjMgmt = data.mgmt.filter((x) => !x.cage);
  const cageMgmt = data.mgmt.filter((x) => x.cage);
  const mgmt = mgmtNames([...rjMgmt, ...cageMgmt]);
  let rj45 = panel ? panel.rj45 : inOrder(numberNames(data.rj45));
  let sfp = panel ? panel.sfp : [...numberNames(data.sfp), ...mgmt.slice(rjMgmt.length)];
  let rjM = panel ? [] : mgmt.slice(0, rjMgmt.length);
  // Ein einziger Anschluss ist bei einem kleinen Server oder NAS das Netzwerk, auch wenn die Sammlung ihn Verwaltung nennt.
  if ([V, N].includes(category) && !rj45.length && !sfp.length && rjM.length === 1 && rjM[0] === "MGMT") [rj45, rjM] = [["LAN"], []];
  // Netzwerkkarte einer USV oder Leiste: sie heißt überall anders. „Surge In/Out“ ist der Überspannungsschutz für eine Netzwerkleitung.
  if ([U, P].includes(category)) {
    const guard = rj45.filter((n) => /surge/i.test(n));
    const own = rj45.length + rjM.length - guard.length;
    rj45 = [...guard.map((_, k) => `Netzwerkschutz ${k + 1}`), ...Array.from({ length: own }, (_, k) => (own > 1 ? `LAN ${k + 1}` : "LAN"))];
    rjM = [];
  }
  // Server, NAS und Telefonanlagen: „eth0“ ist der Name im Betriebssystem, am Gerät beginnt die Zählung bei 1.
  if ([V, N, K].includes(category) && [...rj45, ...sfp].filter((n) => /^\d+$/.test(n)).some((n) => n === "0")) {
    const up = (n) => (/^\d+$/.test(n) ? String(Number(n) + 1) : n);
    [rj45, sfp] = [rj45.map(up), sfp.map(up)];
  }
  // RJ45 und SFP mit demselben Namen („WAN 1“): die Bauform dazu.
  const named = new Set([...rj45, ...rjM].filter((n) => !/^\d+$/.test(n)));
  const cages = sfp.map((n) => (named.has(n) ? `${n} (SFP)` : n));

  const extra = panel ? [] : countNames([...data.extra, ...consolePorts(d, category)]);
  const sockets = [U, P].includes(category) ? outlets(d) : [];
  const power = category === T ? [] : [...sockets, ...inlets(d, category)];

  // Ein Switch oder eine Firewall nur mit Verwaltungsanschluss ist ein leeres Gehäuse: die Karten darin nennt die Sammlung einzeln.
  const main = panel ? rj45.length + sfp.length : data.rj45.length + data.sfp.length;
  const enough = [U, P].includes(category) ? sockets.length : [S, F, R, T, K].includes(category) ? main : main + mgmt.length;
  if (!enough) return { reason: "ohne passende Anschlüsse in der Sammlung" };
  // Dieselben Grenzen wie im Gerätedialog (public/app-racks.js openEditDeviceDialog): was darüber liegt, ließe sich dort nicht mehr speichern.
  if (rj45.length + rjM.length > 96 || cages.length > 64 || power.length > 96) return { reason: "mehr Anschlüsse, als doku je Gerät führt" };

  const poe = givesPoe(folder, d, category);
  const desk = c.desk || height < 1;
  const kg = kilos(d);
  // Kleine Geräte mit einer HE stehen genauso oft auf einem Fachboden.
  const both = !desk && height === 1 && [S, F, R].includes(category) && rj45.length + rjM.length + cages.length <= 12 && (kg === null || kg <= 2.6);
  const name = modelName(d, vendor);
  const article = clean(d.part_number, 40);
  return {
    row: {
      id: idFor(d.slug), vendor, name, article: article && article.toLowerCase() !== name.toLowerCase() ? article : "", category,
      height_u: desk ? 0 : Math.ceil(height), rj45, mgmt: rjM, sfp: cages, power, extra, poe, both, watts: watts(d, category, poe),
    },
  };
}

// --- Was es schon mit echter Zeichnung gibt -----------------------------------------------------------------------------------

const plainName = (s) => String(s).toLowerCase().replace(/\([^)]*\)/g, " ").replace(/plus\b/g, "+")
  .replace(/\b(avm|aruba|hpe?|cyberpower|synology|securepoint|starface|diskstation|rackstation|instant on|officeconnect|procurve)\b/g, " ").replace(/[^a-z0-9+]+/g, "");
// HPE zählt den Hardwarestand im letzten Buchstaben hoch: JL683A und JL683B sind dasselbe Modell.
const plainArticle = (s) => String(s).toUpperCase().replace(/^([A-Z]{1,2}\d{3,4}|[A-Z]\d[A-Z]\d{2})[A-Z]$/, "$1");
function knownModels(vendorModels) {
  const articles = new Set(vendorModels.flatMap((m) => m.article || []).map(plainArticle));
  const names = new Set(vendorModels.map((m) => plainName(m.name)));
  return (row) => (row.article && articles.has(plainArticle(row.article))) || names.has(plainName(row.name));
}

// --- Datei -----------------------------------------------------------------------------------------------------------------------

// Namensliste kurz: „1~24;MGMT“. Läufe gleicher Vorsilbe werden zusammengezogen (lib/rack-catalog.js expandNames macht es rückgängig).
function packNames(names) {
  const out = [];
  for (let i = 0; i < names.length;) {
    const m = /^(.*?)(\d+)$/.exec(names[i]);
    let n = 1;
    if (m) while (i + n < names.length && names[i + n] === `${m[1]}${Number(m[2]) + n}`) n++;
    if (n > 2 && String(Number(m[2])) === m[2]) out.push(`${names[i]}~${Number(m[2]) + n - 1}`);
    else for (let k = 0; k < n; k++) out.push(names[i + k]);
    i += n;
  }
  return out.join(";");
}
// Gruppen gleicher Bauform hintereinander: „c13=1~8|c14=AC-Eingang“ bzw. „console=Konsole|usb/usb-a=USB“.
function packGroups(list, key) {
  const groups = [];
  for (const x of list) {
    const k = key(x);
    if (groups.length && groups[groups.length - 1].k === k) groups[groups.length - 1].names.push(x.name);
    else groups.push({ k, names: [x.name] });
  }
  return groups.map((g) => `${g.k}=${packNames(g.names)}`).join("|");
}

const FIELDS = ["id", "hersteller", "modell", "artikel", "art", "he", "rj45", "sfp", "strom", "sonder", "zeichen", "watt"];
function packRow(r) {
  const row = [
    r.id, r.vendor, r.name, r.article, r.category, r.height_u,
    packNames(r.rj45) + (r.mgmt.length ? `|${packNames(r.mgmt)}` : ""), packNames(r.sfp),
    packGroups(r.power, (x) => x.shape), packGroups(r.extra, (x) => (x.shape ? `${x.kind}/${x.shape}` : x.kind)),
    `${r.poe ? "p" : ""}${r.both ? "t" : ""}`,
  ];
  if (r.watts) row.push(r.watts);
  return row;
}

const sortRows = (rows) => rows.sort((a, b) => natural(a[1], b[1]) || natural(a[2], b[2]) || (a[0] < b[0] ? -1 : 1));

function render({ rows, stand }) {
  const head = {
    quelle: "NetBox-Sammlung", adresse: SOURCE, lizenz: "CC0 1.0", stand,
    hinweis: "Erzeugt von doku/scripts/build-racks-catalog.js. Nicht von Hand ändern.", felder: FIELDS,
  };
  return `${JSON.stringify(head, null, 1).replace(/\n\}$/, "")},\n "modelle": [\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n ]\n}\n`;
}

// Alle Geräte umwandeln. `previous`: Zeilen des bisherigen Katalogs, deren Kennung bestehen bleiben muss.
function buildCatalog(devices, { vendorModels = [], previous = [], fits = () => true } = {}) {
  const known = knownModels(vendorModels);
  // Steht als Artikelnummer der Name eines anderen Modells da, führte die Suche aufs falsche Gerät.
  const names = new Set(devices.map(({ folder, device }) => `${folder}|${clean(device.model).toLowerCase()}`));
  const rows = [];
  const dropped = [];
  const ids = new Set();
  for (const { folder, device } of devices) {
    const res = convert(folder, device);
    let reason = res.reason;
    if (res.row) {
      if (names.has(`${folder}|${res.row.article.toLowerCase()}`)) res.row.article = "";
      if (known(res.row)) reason = "schon mit Zeichnung vorhanden";
      else if (ids.has(res.row.id)) reason = "Kennung doppelt";
      else if (!fits(packRow(res.row))) reason = "Anschlüsse passen nicht auf die Front";
    }
    if (reason) {
      dropped.push({ folder, model: String(device.model), reason });
      continue;
    }
    ids.add(res.row.id);
    rows.push(packRow(res.row));
  }
  // Dieselbe Artikelnummer an zwei Modellen mit verschiedenen Anschlüssen: eine davon ist falsch, welche, sagt die Sammlung nicht.
  const byArticle = new Map();
  for (const r of rows) if (r[3]) byArticle.set(`${r[1]}|${r[3]}`, [...(byArticle.get(`${r[1]}|${r[3]}`) || []), r]);
  for (const same of byArticle.values()) if (new Set(same.map((r) => `${r[6]}/${r[7]}`)).size > 1) for (const r of same) r[3] = "";
  for (const old of previous) {
    if (ids.has(old[0])) continue;
    const kept = [...old];
    if (!String(kept[10]).includes("x")) kept[10] = `${kept[10] || ""}x`;
    rows.push(kept);
  }
  return { rows: sortRows(rows), dropped };
}

function readCollection(root) {
  let yaml;
  try {
    // eslint-disable-next-line n/no-missing-require -- gehört absichtlich nicht zum Repo: nur zum Erneuern von Hand
    yaml = require("js-yaml");
  } catch {
    throw new Error("js-yaml fehlt: in einen eigenen Ordner installieren (npm install --ignore-scripts js-yaml@4) und NODE_PATH darauf zeigen lassen.");
  }
  const base = path.join(root, "device-types");
  const out = [];
  for (const folder of fs.readdirSync(base).sort()) {
    if (!VENDORS[folder]) continue;
    for (const file of fs.readdirSync(path.join(base, folder)).sort()) {
      if (!/\.ya?ml$/i.test(file)) continue;
      const device = yaml.load(fs.readFileSync(path.join(base, folder, file), "utf8"), { schema: yaml.JSON_SCHEMA });
      if (device && typeof device === "object" && device.model && device.slug) out.push({ folder, device });
    }
  }
  return out;
}

// Stand der Sammlung: Kennung und Datum des ausgecheckten Commits.
function standOf(root) {
  const { execFileSync } = require("child_process");
  return execFileSync("git", ["-C", root, "log", "-1", "--format=%H %cs"], { encoding: "utf8" }).trim();
}

function reportText({ rows, dropped }) {
  const table = new Map();
  for (const r of rows) {
    if (!table.has(r[1])) table.set(r[1], {});
    table.get(r[1])[r[4]] = (table.get(r[1])[r[4]] || 0) + 1;
  }
  const lines = [`Modelle: ${rows.length}`, ""];
  for (const [vendor, cats] of [...table].sort((a, b) => natural(a[0], b[0]))) lines.push(`${vendor}: ${Object.entries(cats).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  const reasons = new Map();
  for (const x of dropped) reasons.set(x.reason, (reasons.get(x.reason) || 0) + 1);
  lines.push("", "Weggelassen:", ...[...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`), "");
  for (const x of dropped) lines.push(`${x.reason} · ${x.folder} · ${x.model}`);
  return `${lines.join("\n")}\n`;
}

function main(argv) {
  const root = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--bericht");
  if (!root || argv.includes("--help")) {
    console.log("Aufruf: NODE_PATH=<ordner>/node_modules node build-racks-catalog.js <sammlung> [--check] [--bericht <datei>]");
    return root ? 0 : 1;
  }
  const catalog = require("../lib/rack-catalog");
  const { VENDOR_MODELS } = require("../public/racks-vendors.js");
  const previous = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")).modelle : [];
  const built = buildCatalog(readCollection(root), { vendorModels: VENDOR_MODELS, previous, fits: catalog.fits });
  const text = render({ rows: built.rows, stand: standOf(root) });
  const at = argv.indexOf("--bericht");
  if (at >= 0) fs.writeFileSync(argv[at + 1], reportText(built));
  if (argv.includes("--check")) {
    const same = fs.existsSync(OUT) && fs.readFileSync(OUT, "utf8") === text;
    console.log(same ? "lib/racks-catalog.json ist aktuell." : "lib/racks-catalog.json weicht ab.");
    return same ? 0 : 1;
  }
  fs.writeFileSync(OUT, text);
  console.log(`${built.rows.length} Modelle von ${new Set(built.rows.map((r) => r[1])).size} Herstellern, ${Math.round(Buffer.byteLength(text) / 1024)} KB; ${built.dropped.length} weggelassen.`);
  return 0;
}

module.exports = { VENDORS, classify, parseName, pretty, numberNames, dataPorts, outletName, convert, idFor, knownModels, packNames, packRow, buildCatalog, render, FIELDS };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
