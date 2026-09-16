"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeReportPayload } = require("../lib/report-pdf");

test("sanitizeReportPayload: passes through a well-formed payload", () => {
  const r = sanitizeReportPayload({
    title: "TLS-Tiefenprüfung",
    host: "example.com",
    generatedAt: "2026-09-16T00:00:00Z",
    summaryLine: { text: "Bewertung: A", status: "ok" },
    sections: [{ heading: "Kette", rows: [{ label: "Aussteller", value: "Let's Encrypt" }], issues: ["Kein OCSP"] }],
  });
  assert.equal(r.title, "TLS-Tiefenprüfung");
  assert.equal(r.sections[0].rows[0].label, "Aussteller");
  assert.equal(r.sections[0].issues[0], "Kein OCSP");
});

test("sanitizeReportPayload: missing/empty input never throws", () => {
  const r = sanitizeReportPayload({});
  assert.equal(r.title, "Bericht");
  assert.deepEqual(r.sections, []);
  assert.equal(sanitizeReportPayload(null).title, "Bericht");
  assert.equal(sanitizeReportPayload(undefined).title, "Bericht");
});

test("sanitizeReportPayload: caps section/row/issue counts", () => {
  const bigSections = Array.from({ length: 50 }, (_, i) => ({
    heading: `S${i}`,
    rows: Array.from({ length: 200 }, (_, j) => ({ label: `L${j}`, value: `V${j}` })),
    issues: Array.from({ length: 200 }, (_, j) => `I${j}`),
  }));
  const r = sanitizeReportPayload({ sections: bigSections });
  assert.equal(r.sections.length, 20);
  assert.equal(r.sections[0].rows.length, 100);
  assert.equal(r.sections[0].issues.length, 100);
});

test("sanitizeReportPayload: truncates very long strings instead of ballooning the PDF", () => {
  const r = sanitizeReportPayload({ title: "x".repeat(1000) });
  assert.ok(r.title.length <= 101);
  assert.ok(r.title.endsWith("…"));
});

test("sanitizeReportPayload: rejects an invalid summary status", () => {
  const r = sanitizeReportPayload({ summaryLine: { text: "x", status: "<script>" } });
  assert.equal(r.summaryLine.status, "info");
});
