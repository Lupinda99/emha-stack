"use strict";

// Generic structural diff for the Verlauf "compare two results" feature. Result shapes vary
// wildly across check types (SPF chain vs. whois raw text vs. TLS cert chain), so rather than a
// per-type comparator this flattens any JSON-ish value into dot/bracket-path -> primitive pairs
// and diffs the two flat maps — works uniformly for every check type without special-casing.

// Keys whose value is expected to differ on every single request regardless of anything actually
// changing (connection timing) — including them would bury every real change in noise.
const NOISE_KEYS = new Set(["latencyMs"]);

function lastSegment(path) {
  const m = path.match(/([^.[\]]+)$/);
  return m ? m[1] : path;
}

function flatten(value, prefix = "", out = {}) {
  const key = prefix || "(root)";
  if (value === null || value === undefined) {
    out[key] = value === null ? "null" : "—";
    return out;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out[key] = "[]";
    } else if (value.every((v) => typeof v !== "object" || v === null)) {
      out[key] = value.slice().sort().join(", ");
    } else {
      value.forEach((v, i) => flatten(v, prefix ? `${prefix}[${i}]` : `[${i}]`, out));
    }
    return out;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      out[key] = "{}";
      return out;
    }
    for (const k of keys) {
      if (NOISE_KEYS.has(k)) continue;
      flatten(value[k], prefix ? `${prefix}.${k}` : k, out);
    }
    return out;
  }
  if (!NOISE_KEYS.has(lastSegment(key))) out[key] = value;
  return out;
}

function diffResults(a, b) {
  const flatA = flatten(a);
  const flatB = flatten(b);
  const keys = new Set([...Object.keys(flatA), ...Object.keys(flatB)]);
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of keys) {
    const inA = Object.prototype.hasOwnProperty.call(flatA, key);
    const inB = Object.prototype.hasOwnProperty.call(flatB, key);
    if (inA && !inB) removed.push({ path: key, value: flatA[key] });
    else if (!inA && inB) added.push({ path: key, value: flatB[key] });
    else if (String(flatA[key]) !== String(flatB[key])) changed.push({ path: key, from: flatA[key], to: flatB[key] });
  }
  return { added, removed, changed };
}

module.exports = { flatten, diffResults };
