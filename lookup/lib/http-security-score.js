"use strict";

// Pure helpers for the HTTP-security-header score — cookie parsing and grading kept separate from
// the actual redirect-following/fetch logic in server.js so they're unit-testable without network.

function parseSetCookie(headerValue) {
  const parts = String(headerValue || "")
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  const nameValue = parts[0] || "";
  const name = nameValue.split("=")[0] || "";
  const flags = parts.slice(1).map((p) => p.toLowerCase());
  const secure = flags.includes("secure");
  const httpOnly = flags.includes("httponly");
  const sameSiteFlag = flags.find((f) => f.startsWith("samesite="));
  const sameSite = sameSiteFlag ? sameSiteFlag.split("=")[1] : null;
  return { name, secure, httpOnly, sameSite };
}

function analyzeCookies(setCookieHeaders) {
  return (setCookieHeaders || []).map(parseSetCookie);
}

// Matches a version number in the Server header (e.g. "Apache/2.4.41 (Ubuntu)", "nginx/1.18.0") —
// that's the actual information leak (attackers can target known CVEs for that exact version),
// not the mere presence of a Server header.
const VERSIONED_SERVER_RE = /\d+\.\d+(\.\d+)?/;
function serverLeaksVersion(serverHeader) {
  if (!serverHeader) return false;
  return VERSIONED_SERVER_RE.test(serverHeader);
}

function gradeHttpSecurity(input) {
  if (!input.reachable || !input.redirectsToHttps) return "F";
  let score = 100;
  if (!input.hsts) score -= 15;
  if (!input.csp) score -= 15;
  if (!input.xContentTypeOptions) score -= 10;
  if (!input.xFrameOptions) score -= 10;
  if (!input.referrerPolicy) score -= 10;
  if (!input.permissionsPolicy) score -= 5;
  if (input.serverLeaksVersion) score -= 10;
  if (input.insecureCookieFound) score -= 20;
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 55) return "C";
  if (score >= 35) return "D";
  return "F";
}

module.exports = { parseSetCookie, analyzeCookies, serverLeaksVersion, gradeHttpSecurity };
