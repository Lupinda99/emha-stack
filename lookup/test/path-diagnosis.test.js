"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePingOutput, extractHopIp, parseMtrHops } = require("../lib/path-diagnosis");

const SAMPLE_PING = `PING 1.1.1.1 (1.1.1.1) 56(84) bytes of data.
64 bytes from 1.1.1.1: icmp_seq=1 ttl=54 time=0.882 ms
64 bytes from 1.1.1.1: icmp_seq=2 ttl=54 time=0.715 ms

--- 1.1.1.1 ping statistics ---
2 packets transmitted, 2 received, 0% packet loss, time 1021ms
rtt min/avg/max/mdev = 0.715/0.798/0.882/0.083 ms
`;

test("parsePingOutput: parses packets, summary and rtt", () => {
  const r = parsePingOutput(SAMPLE_PING);
  assert.equal(r.packets.length, 2);
  assert.equal(r.packets[0].timeMs, 0.882);
  assert.equal(r.sent, 2);
  assert.equal(r.received, 2);
  assert.equal(r.lossPercent, 0);
  assert.deepEqual(r.rtt, { min: 0.715, avg: 0.798, max: 0.882, mdev: 0.083 });
});

test("parsePingOutput: 100% loss has no rtt line", () => {
  const text = `PING 10.0.0.1 (10.0.0.1) 56(84) bytes of data.

--- 10.0.0.1 ping statistics ---
10 packets transmitted, 0 received, 100% packet loss, time 9184ms
`;
  const r = parsePingOutput(text);
  assert.equal(r.received, 0);
  assert.equal(r.lossPercent, 100);
  assert.equal(r.rtt, null);
});

test("parsePingOutput: empty/garbage input never throws", () => {
  const r = parsePingOutput("");
  assert.equal(r.packets.length, 0);
  assert.equal(r.lossPercent, 100);
  assert.equal(r.rtt, null);
});

test("extractHopIp: hostname-with-ip, bare ip, and unresolved hop", () => {
  assert.equal(extractHopIp("one.one.one.one (1.1.1.1)"), "1.1.1.1");
  assert.equal(extractHopIp("192.168.1.1"), "192.168.1.1");
  assert.equal(extractHopIp("???"), null);
  assert.equal(extractHopIp(null), null);
});

test("parseMtrHops: normalizes hub entries and extracts IP", () => {
  const mtrJson = {
    report: {
      hubs: [
        { count: 1, host: "172.17.0.1", "Loss%": 0, Snt: 3, Last: 0.1, Avg: 0.1, Best: 0.1, Wrst: 0.1, StDev: 0 },
        { count: 2, host: "???", "Loss%": 100, Snt: 3, Last: 0, Avg: 0, Best: 0, Wrst: 0, StDev: 0 },
        { count: 3, host: "one.one.one.one (1.1.1.1)", "Loss%": 0, Snt: 3, Last: 0.9, Avg: 0.9, Best: 0.8, Wrst: 1.0, StDev: 0.1 },
      ],
    },
  };
  const hops = parseMtrHops(mtrJson);
  assert.equal(hops.length, 3);
  assert.equal(hops[0].ip, "172.17.0.1");
  assert.equal(hops[1].ip, null);
  assert.equal(hops[2].ip, "1.1.1.1");
  assert.equal(hops[2].avgMs, 0.9);
});

test("parseMtrHops: missing/malformed input returns empty array, not a throw", () => {
  assert.deepEqual(parseMtrHops({}), []);
  assert.deepEqual(parseMtrHops(null), []);
  assert.deepEqual(parseMtrHops(undefined), []);
});
