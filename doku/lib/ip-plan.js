// ip-plan.js — reine Funktion für den IP-Plan-Abschnitt im Reiter Netzwerk (Spec §6.1,
// docs/superpowers/specs/2026-09-22-doku-runde3-design.md). Absichtlich OHNE Import von
// server.js (das würde beim Laden die App/den HTTP-Server starten) — die IPv4-Hilfsfunktionen
// unten sind eigenständige Kopien mit demselben lenienten Verhalten wie ipv4ToNum/parseDhcpRange
// in server.js (dort um Zeile 2157), damit dieses Modul ohne DB/Server per `node --test` läuft.
"use strict";

// Wandelt eine IPv4-Adresse in eine 32-Bit-Zahl. Verlangt (anders als parseCidrLenient unten),
// dass die GESAMTE getrimmte Eingabe ein Dotted-Quad ist — Geräte-/Gateway-/DNS-Felder sollen
// nach dem Trennen (splitAddresses) nur noch die Adresse selbst enthalten, kein Beitext.
function ipv4ToNum(text) {
  const m = String(text || "")
    .trim()
    .match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
}

function numToIpv4(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

// Das CIDR-Feld ist Freitext ("Netz: 10.30.0.0/24 (Hauptstandort)") — sucht das erste
// Dotted-Quad/Prefix-Paar irgendwo im Text (im Gegensatz zu ipv4ToNum oben, das die ganze
// Eingabe als Adresse verlangt). Prefix auf 8–30 begrenzt (Spec §6.1: „IPv4 only", sinnvolle
// Kunden-Netzgrößen — /31 und /32 hätten keine Host-Adressen bzw. keinen Broadcast und würden
// die Host-Bereichs-Arithmetik unten unnötig verkomplizieren).
function parseCidrLenient(text) {
  const m = String(text || "").match(/(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*(\d{1,2})/);
  if (!m) return null;
  const ip = ipv4ToNum(m[1]);
  const prefix = Number(m[2]);
  if (ip === null) return null;
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) return null;
  return { ip, prefix };
}

// Dieselbe leniente "ip - ip"-Erkennung wie parseDhcpRange in server.js: kein Treffer (leeres
// Feld, CIDR, Freitext) bedeutet schlicht "kein DHCP-Bereich konfiguriert", kein Fehler.
function parseDhcpRangeLenient(text) {
  const m = String(text || "").match(/(\d{1,3}(?:\.\d{1,3}){3})\s*-\s*(\d{1,3}(?:\.\d{1,3}){3})/);
  if (!m) return null;
  const start = ipv4ToNum(m[1]);
  const end = ipv4ToNum(m[2]);
  if (start === null || end === null) return null;
  return start <= end ? [start, end] : [end, start];
}

// Geräte-IP-Feld (und DNS-Feld) dürfen laut Spec mehrere Adressen enthalten, getrennt durch
// Komma, Semikolon oder Leerzeichen.
function splitAddresses(text) {
  return String(text || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// buildIpPlan({cidr, dhcpRange, gateway, dns, devices}) → siehe Task-7-Brief / Spec §6.1 für die
// vollständige Rückgabeform. Reine Funktion, keine DB, kein I/O.
function buildIpPlan({ cidr, dhcpRange, gateway, dns, devices } = {}) {
  const net = parseCidrLenient(cidr);
  if (!net) {
    // Kein CIDR erkennbar → Plan „nicht berechenbar" (Spec §6.1), UI zeigt nur den Hinweis.
    return { ok: false, reason: "Kein gültiges Netz (CIDR, z. B. 10.30.0.0/24) hinterlegt." };
  }

  const mask = (0xffffffff << (32 - net.prefix)) >>> 0;
  const hostmask = ~mask >>> 0;
  const networkNum = (net.ip & mask) >>> 0;
  const broadcastNum = (networkNum | hostmask) >>> 0;
  const hostsTotal = Math.pow(2, 32 - net.prefix) - 2;
  const firstHost = networkNum + 1;
  const lastHost = broadcastNum - 1;

  const dhcp = parseDhcpRangeLenient(dhcpRange);
  const gatewayNum = ipv4ToNum(gateway);
  const dnsNums = splitAddresses(dns)
    .map(ipv4ToNum)
    .filter((n) => n !== null);

  // Erster Durchlauf: alle Geräte-Adressen einzeln auflösen, ungültige separat sammeln (Spec:
  // "ungültige IP → invalid"). deviceInfo trägt nur die für die UI relevanten Felder, nie das
  // ganze Geräte-Objekt (das könnte beliebige weitere Spalten enthalten).
  const invalid = [];
  const rawEntries = []; // {ip, device}
  for (const raw of devices || []) {
    const device = raw || {};
    const deviceInfo = { id: device.id, name: device.name, geraetetyp: device.geraetetyp };
    for (const piece of splitAddresses(device.ip_adresse)) {
      const n = ipv4ToNum(piece);
      if (n === null) {
        invalid.push({ device: deviceInfo, ip_adresse: piece });
      } else {
        rawEntries.push({ ip: n, device: deviceInfo });
      }
    }
  }

  // Duplikat-Erkennung: jede Adresse, die mehr als einmal vorkommt (zwei Geräte oder dieselbe
  // Adresse zweimal am selben Gerät), bekommt bei JEDEM Vorkommen das Flag 'doppelt'.
  const countByIp = new Map();
  for (const e of rawEntries) countByIp.set(e.ip, (countByIp.get(e.ip) || 0) + 1);

  function flagsForIp(ip) {
    const flags = [];
    if (countByIp.get(ip) > 1) flags.push("doppelt");
    if (ip < networkNum || ip > broadcastNum) flags.push("ausserhalb");
    if (gatewayNum !== null && ip === gatewayNum) flags.push("gateway");
    if (dnsNums.includes(ip)) flags.push("dns");
    if (dhcp && ip >= dhcp[0] && ip <= dhcp[1]) flags.push("dhcp");
    return flags;
  }

  // ipNum bleibt bis zum Sortieren am Objekt, damit der Sort die bereits berechnete Zahl
  // wiederverwendet statt jede Adresse ein zweites Mal aus ihrem String zu parsen.
  const entries = rawEntries.map((e) => ({
    ipNum: e.ip,
    ip: numToIpv4(e.ip),
    device: e.device,
    flags: flagsForIp(e.ip),
  }));

  // Gateway/DNS ohne dokumentiertes Gerät bekommen trotzdem eine Zeile (device: null) — sonst
  // verschwindet z. B. die Gateway-Adresse einfach aus der Tabelle, nur weil kein Gerät dafür
  // angelegt wurde. Fällt Gateway/DNS auf eine bereits vorhandene Geräte-Adresse, wird dort nur
  // das Flag ergänzt statt einer zweiten Zeile für dieselbe Adresse; fallen Gateway und DNS auf
  // dieselbe unbelegte Adresse, entsteht ebenfalls nur EINE synthetische Zeile mit beiden Flags
  // (addSynthetic prüft syntheticIps, bevor es eine neue Zeile anlegt).
  const deviceIps = new Set(rawEntries.map((e) => e.ip));
  const syntheticIps = new Set();
  function addSynthetic(ip) {
    if (ip === null || deviceIps.has(ip) || syntheticIps.has(ip)) return;
    syntheticIps.add(ip);
    entries.push({ ipNum: ip, ip: numToIpv4(ip), device: null, flags: flagsForIp(ip) });
  }
  addSynthetic(gatewayNum);
  for (const n of dnsNums) addSynthetic(n);

  entries.sort((a, b) => a.ipNum - b.ipNum);

  // "used" = eindeutige belegte Host-Adressen im Netz (Geräte + Gateway/DNS ohne eigenes Gerät).
  // Netz-/Broadcast-Adresse und Adressen außerhalb des Netzes zählen nicht mit.
  const usedSet = new Set();
  for (const ip of deviceIps) if (ip >= firstHost && ip <= lastHost) usedSet.add(ip);
  for (const ip of syntheticIps) if (ip >= firstHost && ip <= lastHost) usedSet.add(ip);

  // Bereiche: NICHT mehr Host-Adresse für Host-Adresse durchgehen (bei /8 wären das ~16,7 Mio.
  // synchrone Schleifendurchläufe pro Request) — stattdessen über die belegten Adressen als
  // Intervallgrenzen springen. Zwischen zwei benachbarten belegten Adressen (und vor der ersten/
  // nach der letzten) liegt eine "Lücke"; jede Lücke wird mit dem DHCP-Bereich verschnitten
  // (höchstens drei Teilstücke, da der DHCP-Bereich selbst ein einziges zusammenhängendes
  // Intervall ist: frei davor, dhcp, frei danach). Die Zahl der Schritte hängt so nur von der
  // Anzahl belegter Adressen ab, nicht von der Netzgröße.
  const dhcpClipped = (() => {
    if (!dhcp) return null;
    const from = Math.max(dhcp[0], firstHost);
    const to = Math.min(dhcp[1], lastHost);
    return from <= to ? [from, to] : null; // DHCP-Bereich liegt ganz außerhalb des Host-Bereichs.
  })();

  function splitGap(from, to) {
    // from..to ist eine unbelegte, zusammenhängende Adressspanne (keine belegte Adresse darin).
    if (!dhcpClipped || dhcpClipped[1] < from || dhcpClipped[0] > to) {
      return [{ kind: "frei", fromNum: from, toNum: to }];
    }
    const pieces = [];
    if (from < dhcpClipped[0]) pieces.push({ kind: "frei", fromNum: from, toNum: dhcpClipped[0] - 1 });
    pieces.push({
      kind: "dhcp",
      fromNum: Math.max(from, dhcpClipped[0]),
      toNum: Math.min(to, dhcpClipped[1]),
    });
    if (dhcpClipped[1] < to) pieces.push({ kind: "frei", fromNum: dhcpClipped[1] + 1, toNum: to });
    return pieces;
  }

  const usedSorted = Array.from(usedSet).sort((a, b) => a - b);
  const ranges = [];
  let freeCount = 0;
  let cursor = firstHost;
  for (const usedIp of usedSorted) {
    if (usedIp > cursor) {
      for (const piece of splitGap(cursor, usedIp - 1)) {
        ranges.push(piece);
        if (piece.kind === "frei") freeCount += piece.toNum - piece.fromNum + 1;
      }
    }
    cursor = usedIp + 1;
  }
  if (cursor <= lastHost) {
    for (const piece of splitGap(cursor, lastHost)) {
      ranges.push(piece);
      if (piece.kind === "frei") freeCount += piece.toNum - piece.fromNum + 1;
    }
  }

  return {
    ok: true,
    network: numToIpv4(networkNum),
    prefix: net.prefix,
    hosts_total: hostsTotal,
    used: usedSet.size,
    free: freeCount,
    ranges: ranges.map((r) => ({ from: numToIpv4(r.fromNum), to: numToIpv4(r.toNum), kind: r.kind })),
    entries: entries.map(({ ipNum, ...rest }) => rest),
    invalid,
  };
}

module.exports = { buildIpPlan };
