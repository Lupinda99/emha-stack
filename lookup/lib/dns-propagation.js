"use strict";

// Pure comparison helpers for the DNS-propagation check — kept separate from the actual DNS
// queries in server.js so the "do these resolvers agree?" logic is unit-testable without network.

function normalizeRecordSet(records) {
  return records
    .slice()
    .map((r) => String(r).trim().toLowerCase())
    .sort();
}

function recordSetKey(records) {
  return normalizeRecordSet(records).join("|");
}

// Annotates each { records, error } entry with whether it matches the "consensus" (the most
// common record set among entries that didn't error). Ties are broken by first-seen order,
// matching how a human scanning the table top-to-bottom would eyeball a majority.
function annotateConsensus(entries) {
  const counts = new Map();
  const order = [];
  for (const e of entries) {
    if (e.error || !e.records || e.records.length === 0) continue;
    const key = recordSetKey(e.records);
    if (!counts.has(key)) order.push(key);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let consensusKey = null;
  let max = 0;
  for (const key of order) {
    const count = counts.get(key);
    if (count > max) {
      max = count;
      consensusKey = key;
    }
  }
  return entries.map((e) => {
    if (e.error || !e.records || e.records.length === 0) return { ...e, matchesConsensus: null };
    return { ...e, matchesConsensus: recordSetKey(e.records) === consensusKey };
  });
}

module.exports = { normalizeRecordSet, recordSetKey, annotateConsensus };
