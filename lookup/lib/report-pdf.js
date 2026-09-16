"use strict";

// Bounds and normalizes an arbitrary-ish JSON report payload before it's handed to pdfkit. The
// /api/report-pdf endpoint accepts client-supplied content (the browser already computed the
// check result — this just formats it), so sizes need capping the same way any other
// user-controlled input does: nothing here can crash the renderer or blow up the response size.
const MAX_SECTIONS = 20;
const MAX_ROWS_PER_SECTION = 100;
const MAX_ISSUES_PER_SECTION = 100;

function truncate(value, max) {
  const s = String(value ?? "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}

const VALID_STATUSES = new Set(["ok", "warn", "fail", "info"]);

function sanitizeReportPayload(body) {
  const b = body && typeof body === "object" ? body : {};
  const sections = Array.isArray(b.sections) ? b.sections.slice(0, MAX_SECTIONS) : [];
  return {
    title: truncate(b.title, 100) || "Bericht",
    host: truncate(b.host, 253) || "",
    generatedAt: b.generatedAt || new Date().toISOString(),
    summaryLine: b.summaryLine
      ? { text: truncate(b.summaryLine.text, 300), status: VALID_STATUSES.has(b.summaryLine.status) ? b.summaryLine.status : "info" }
      : null,
    sections: sections.map((s) => ({
      heading: truncate((s && s.heading) || "", 100),
      rows: Array.isArray(s && s.rows) ? s.rows.slice(0, MAX_ROWS_PER_SECTION).map((r) => ({ label: truncate(r && r.label, 100), value: truncate(r && r.value, 500) })) : [],
      issues: Array.isArray(s && s.issues) ? s.issues.slice(0, MAX_ISSUES_PER_SECTION).map((i) => truncate(i, 500)) : [],
    })),
  };
}

module.exports = { sanitizeReportPayload };
