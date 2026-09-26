// share in der Operations Console (Re-Audit R4/S4, share P1): Kunden-Uploads zu einer Datei-Anfrage
// erscheinen in „Heute"/der Queue (GET /api/internal/attention, Vertrag 2.3) und Freigaben sind in
// der Befehlspalette auffindbar (GET /api/internal/search, Vertrag 2.1). Reine Funktionen über den
// Index (store.loadIndex()), damit sie ohne laufenden Server testbar sind; die Sichtbarkeit
// (share.alle-sehen, sonst nur eigene) entscheidet der Aufrufer in server.js und reicht sie als
// Prüffunktion `visible(entry)` herein.
"use strict";

// Ein Eingang soll binnen eines halben Arbeitstags gesichtet werden — danach gilt er als fällig.
const EINGANG_DUE_MS = 4 * 3600e3;
// Anfragen, die bald ablaufen und noch GAR KEINE Datei bekommen haben: Erinnerung vor Ablauf.
const FRIST_WINDOW_MS = 24 * 3600e3;

function shareUrl(baseUrl, entry) {
  return `${baseUrl}/?share=${encodeURIComponent(entry.id)}`;
}

function customerOf(entry) {
  return entry.customerCentralId ? { id: entry.customerCentralId, name: entry.customerName || null } : null;
}

function isLive(entry, now) {
  return !entry.deletedAt && !entry.disabled && entry.expiresAt > now;
}

function buildAttention(index, { now = Date.now(), baseUrl, visible = () => true } = {}) {
  const items = [];
  for (const entry of index) {
    if (entry.kind !== "request" || entry.deletedAt || !visible(entry)) continue;
    const files = Array.isArray(entry.files) ? entry.files : [];
    const unseen = files.filter((f) => !f.seenAt && f.uploaderName);
    const url = shareUrl(baseUrl, entry);
    if (unseen.length) {
      const first = Math.min(...unseen.map((f) => f.uploadedAt));
      const senders = [...new Set(unseen.map((f) => f.uploaderName).filter(Boolean))];
      items.push({
        id: `share:eingang-${entry.id}`,
        severity: "info",
        module: "share",
        customer: customerOf(entry),
        object: { type: "freigabe", label: entry.title, url },
        problem: `${unseen.length} neue Datei${unseen.length === 1 ? "" : "en"} von ${senders.join(", ") || "Kunde"}`,
        since: new Date(first).toISOString(),
        impact: null,
        owner: entry.createdByUsername || null,
        ownerName: entry.createdByName || null,
        action: { label: "Dateien ansehen", url },
        kind: "eingang",
        dueAt: new Date(first + EINGANG_DUE_MS).toISOString(),
        actions: [],
      });
    } else if (!files.length && isLive(entry, now) && entry.expiresAt - now <= FRIST_WINDOW_MS) {
      items.push({
        id: `share:frist-${entry.id}`,
        severity: "info",
        module: "share",
        customer: customerOf(entry),
        object: { type: "freigabe", label: entry.title, url },
        problem: "Datei-Anfrage läuft ab, noch nichts hochgeladen",
        since: new Date(entry.createdAt).toISOString(),
        impact: null,
        owner: entry.createdByUsername || null,
        ownerName: entry.createdByName || null,
        action: { label: "Anfrage öffnen", url },
        kind: "frist",
        dueAt: new Date(entry.expiresAt).toISOString(),
        actions: [],
      });
    }
  }
  return { items };
}

function buildSearch(index, q, { limit = 20, baseUrl, visible = () => true, now = Date.now() } = {}) {
  const needle = String(q || "").trim().toLowerCase();
  if (needle.length < 2) return { results: [] };
  const results = [];
  for (const entry of index) {
    if (entry.deletedAt || !visible(entry)) continue;
    const files = Array.isArray(entry.files) ? entry.files : [];
    const title = String(entry.title || "");
    let score = 0;
    if (title.toLowerCase() === needle) score = 900;
    else if (title.toLowerCase().startsWith(needle)) score = 700;
    else if (title.toLowerCase().includes(needle)) score = 500;
    else if (files.some((f) => String(f.filename || "").toLowerCase().includes(needle))) score = 350;
    else if (String(entry.customerName || "").toLowerCase().includes(needle) || String(entry.ticketNumber || "") === needle) score = 250;
    if (!score) continue;
    const kindWord = entry.kind === "request" ? "Datei-Anfrage" : "Freigabe";
    const state = entry.disabled ? "deaktiviert" : entry.expiresAt <= now ? "abgelaufen" : "aktiv";
    const sub = [kindWord, state, `${files.length} Datei${files.length === 1 ? "" : "en"}`, entry.customerName || null]
      .filter(Boolean)
      .join(" · ");
    results.push({ type: "freigabe", label: title, sub, url: shareUrl(baseUrl, entry), customer: customerOf(entry), score });
  }
  results.sort((a, b) => b.score - a.score);
  return { results: results.slice(0, Math.max(1, Math.min(20, limit))) };
}

module.exports = { buildAttention, buildSearch, EINGANG_DUE_MS, FRIST_WINDOW_MS };
