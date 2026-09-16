// Local ASN lookup from an iptoasn.com snapshot (data/ip2asn-combined.tsv, refreshed by
// scripts/update-ip2asn.sh). Same "bundled offline database" approach as the MAC-vendor DB in
// doku/lookup: no IP ever leaves the server for enrichment. Ranges are kept in two sorted arrays
// (v4 and v6, both as BigInt) and searched with binary search — ~700k ranges load in ~1 s.
const fs = require("fs");
const path = require("path");

const HOSTING_RE = /hosting|cloud|server|datacent|data cent|vps|dedicated|colocation|amazon|microsoft|google|digitalocean|hetzner|ovh|linode|vultr|contabo|leaseweb|akamai|cloudflare|fastly|oracle|alibaba|ionos se|strato|netcup|scaleway|upcloud|equinix|choopa|psychz|quadranet|zenlayer/i;
const VPN_RE = /vpn|proton|mullvad|nordvpn|nord security|expressvpn|surfshark|private internet access|datacamp|m247|packethub|windscribe|cyberghost|ipvanish|tunnelbear|perfect privacy|hide ?my ?ass|zenmate|purevpn|privado|clouvider/i;
// Backup for the regex: ASNs that carry mostly VPN egress traffic (heuristic, labelled as such in UI).
const VPN_ASNS = new Set([9009, 212238, 60068, 62240, 200651, 174]);
// IONOS' own org string contains "IONOS-AS" — it is an ISP/hoster mix; hosting wins only on the
// explicit "ionos se" match above, so plain "IONOS-AS ..." stays isp (our own VPS traffic shows as isp).

let v4 = []; // [{s, e, asn, org}] sorted by s
let v6 = [];
let loadedFrom = null;

function ipToBigInt(ip) {
  if (typeof ip !== "string") return null;
  ip = ip.trim();
  const m4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m4) ip = m4[1];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const p = ip.split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    return BigInt(((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]);
  }
  if (!ip.includes(":")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  // embedded dotted v4 in last group
  const expand = (arr) =>
    arr.flatMap((g) =>
      g.includes(".")
        ? (() => {
            const q = g.split(".").map(Number);
            return [((q[0] << 8) | q[1]).toString(16), ((q[2] << 8) | q[3]).toString(16)];
          })()
        : [g]
    );
  const h = expand(head);
  const t = expand(tail);
  const missing = 8 - h.length - t.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...h, ...Array(missing).fill("0"), ...t];
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    out = (out << 16n) + BigInt(parseInt(g, 16));
  }
  return out;
}

function classifyOrg(asn, org) {
  const o = org || "";
  if (!o.trim()) return "unknown";
  if (VPN_ASNS.has(Number(asn)) || VPN_RE.test(o)) return "vpn";
  if (HOSTING_RE.test(o)) return "hosting";
  return "isp";
}

function loadAsnDb(filePath) {
  const file = filePath || path.join(__dirname, "..", "data", "ip2asn-combined.tsv");
  if (loadedFrom === file) return { v4: v4.length, v6: v6.length };
  const a4 = [];
  const a6 = [];
  const text = fs.readFileSync(file, "utf8");
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 5) continue;
    const asn = Number(parts[2]);
    if (!asn) continue; // AS0 = not routed
    const s = ipToBigInt(parts[0]);
    const e = ipToBigInt(parts[1]);
    if (s === null || e === null) continue;
    const rec = { s, e, asn, org: parts[4] };
    (parts[0].includes(":") ? a6 : a4).push(rec);
  }
  a4.sort((x, y) => (x.s < y.s ? -1 : x.s > y.s ? 1 : 0));
  a6.sort((x, y) => (x.s < y.s ? -1 : x.s > y.s ? 1 : 0));
  v4 = a4;
  v6 = a6;
  loadedFrom = file;
  return { v4: v4.length, v6: v6.length };
}

function search(arr, n) {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = arr[mid];
    if (n < r.s) hi = mid - 1;
    else if (n > r.e) lo = mid + 1;
    else return r;
  }
  return null;
}

function lookupAsn(ip) {
  const n = ipToBigInt(ip);
  if (n === null) return null;
  const isV6 =
    typeof ip === "string" && ip.includes(":") && !/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip.trim());
  const r = search(isV6 ? v6 : v4, n);
  if (!r) return null;
  return { asn: r.asn, org: r.org, type: classifyOrg(r.asn, r.org) };
}

module.exports = { loadAsnDb, lookupAsn, classifyOrg, ipToBigInt };
