// IPv6-Hilfen (Review 2026-09-24, Befund 4 und 10): eine IPv6-Adresse muss ERST auf alle acht
// Gruppen ausgeschrieben werden, bevor man ihre ersten N Bit als Netz-Präfix nimmt -- wer stattdessen
// naiv an ":" splittet, nimmt bei einer Adresse mit "::" (verkürzte Nullgruppen) die FALSCHEN
// Gruppen (siehe audit.js vor diesem Fix: "2001:db8::1" ergab "2001:db8:1::/48" statt
// "2001:db8:0:0::/48" -- die letzte statt einer mittleren Nullgruppe landete im Präfix).
"use strict";

// Schreibt eine IPv6-Adresse auf 8 Gruppen aus. Liefert ein Array aus 8 vierstelligen
// Kleinbuchstaben-Hex-Gruppen oder null, wenn `ip` keine gültige IPv6-Adresse ist (auch keine
// IPv4-Adresse -- dafür ist ipv4Prefix() zuständig, siehe audit.js).
function expandIPv6(ip) {
  if (typeof ip !== "string" || !ip.includes(":")) return null;
  const addr = ip.split("%")[0]; // Zone-Index (z. B. "fe80::1%eth0") interessiert das Netz-Präfix nicht.
  const parts = addr.split("::");
  if (parts.length > 2) return null; // "::" darf höchstens einmal vorkommen.
  let groups;
  if (parts.length === 1) {
    groups = addr.split(":");
    if (groups.length !== 8) return null;
  } else {
    const head = parts[0] ? parts[0].split(":").filter(Boolean) : [];
    const tail = parts[1] ? parts[1].split(":").filter(Boolean) : [];
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    groups = [...head, ...Array(missing).fill("0"), ...tail];
    if (groups.length !== 8) return null;
  }
  const out = [];
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    out.push(g.toLowerCase().padStart(4, "0"));
  }
  return out;
}

// Präfix-Zeichenkette "aaaa:bbbb:cccc:dddd::/bits" für die ersten `bits` Bit (muss durch 16 teilbar
// sein -- hier immer 48 oder 64). Liefert null, wenn `ip` keine gültige IPv6-Adresse ist.
function ipv6Prefix(ip, bits) {
  const groups = expandIPv6(ip);
  if (!groups) return null;
  const n = Math.ceil(bits / 16);
  return `${groups.slice(0, n).join(":")}::/${bits}`;
}

// Kürzt eine IP für Mengenbremsen-Schlüssel: IPv4 bleibt unverändert (ein einzelner Haushalt/eine
// einzelne Firewall hängt meist an genau einer IPv4-Adresse), IPv6 wird auf /64 zusammengefasst --
// ein Provider vergibt Endkunden typischerweise ein /64 oder größer, eine einzelne /128-Adresse zu
// sperren ließe sich sonst durch die nächste Adresse desselben Netzes beliebig oft umgehen.
function bucketIp(ip) {
  if (!ip || typeof ip !== "string") return ip;
  if (ip.includes(":")) {
    const prefix = ipv6Prefix(ip, 64);
    return prefix || ip;
  }
  return ip;
}

module.exports = { expandIPv6, ipv6Prefix, bucketIp };
