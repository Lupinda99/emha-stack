"use strict";

// Pure parsers for `ping` text output and `mtr --json` output — kept separate from the actual
// subprocess execution in server.js so the parsing logic is unit-testable without spawning
// anything.

function parsePingOutput(stdout) {
  const text = String(stdout || "");
  const packets = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\d+ bytes from [^:]+: icmp_seq=(\d+) ttl=(\d+) time=([\d.]+) ms/);
    if (m) packets.push({ seq: Number(m[1]), ttl: Number(m[2]), timeMs: Number(m[3]) });
  }
  const summaryMatch = text.match(/(\d+) packets transmitted, (\d+) received,.*?([\d.]+)% packet loss/);
  const rttMatch = text.match(/= ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+) ms/);
  return {
    packets,
    sent: summaryMatch ? Number(summaryMatch[1]) : packets.length,
    received: summaryMatch ? Number(summaryMatch[2]) : packets.length,
    lossPercent: summaryMatch ? Number(summaryMatch[3]) : packets.length === 0 ? 100 : null,
    rtt: rttMatch ? { min: Number(rttMatch[1]), avg: Number(rttMatch[2]), max: Number(rttMatch[3]), mdev: Number(rttMatch[4]) } : null,
  };
}

// mtr -b prints "hostname (ip)" when the hop resolves, a bare IP when it doesn't, or the literal
// "???" for a hop that didn't answer at all (no address to show).
function extractHopIp(hostField) {
  if (!hostField || hostField === "???") return null;
  const parenMatch = hostField.match(/\(([0-9a-fA-F:.]+)\)\s*$/);
  if (parenMatch) return parenMatch[1];
  if (/^[0-9a-fA-F:.]+$/.test(hostField)) return hostField;
  return null;
}

function parseMtrHops(mtrJsonObj) {
  const hubs = (mtrJsonObj && mtrJsonObj.report && mtrJsonObj.report.hubs) || [];
  return hubs.map((h) => ({
    hop: h.count,
    host: h.host,
    ip: extractHopIp(h.host),
    lossPercent: h["Loss%"],
    sent: h.Snt,
    lastMs: h.Last,
    avgMs: h.Avg,
    bestMs: h.Best,
    worstMs: h.Wrst,
    stdevMs: h.StDev,
  }));
}

module.exports = { parsePingOutput, extractHopIp, parseMtrHops };
