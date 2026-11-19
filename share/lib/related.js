// „Verknüpft" (Paket objektref, 2026-10-01): aktive Freigaben eines Kunden (Zahl + Titel) für
// GET /api/internal/related (Fan-out des Kundenstamms). Reine Funktionen über den Index wie
// lib/console.js; die Sichtbarkeit (share.alle-sehen, sonst nur eigene) reicht server.js als
// `visible(entry)` herein. Kein Token, kein Passwort, keine Dateinamen — nur Titel und Art.
"use strict";

const { plural } = require("@emha/stack-core/object-ref");

const MAX_ITEMS = 5;

function isLive(entry, now) {
  return !entry.deletedAt && !entry.disabled && entry.expiresAt > now;
}

// Zweiter Rechtefilter neben dem des Kundenstamms: ohne Aufrufer oder ohne App-Recht fragt hier
// niemand berechtigt an — die Route antwortet dann leer.
function mayAsk(actor, groups) {
  return !!actor && (groups.includes("admins") || groups.includes("tool-share"));
}

function relatedGroups(index, query, { baseUrl, now = Date.now(), visible = () => true } = {}) {
  const ref = query.ref;
  if (ref.app !== "customers" || ref.type !== "customer") return [];
  const live = index
    .filter((e) => e.customerCentralId === ref.id && isLive(e, now) && visible(e))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (!live.length) return [];
  return [{
    key: "shares",
    title: "Freigaben",
    count: live.length,
    summary: plural(live.length, "aktive Freigabe", "aktive Freigaben"),
    items: live.slice(0, MAX_ITEMS).map((e) => ({
      ref: `emha:share:share:${e.id}`,
      title: e.title || "Freigabe",
      url: `${baseUrl}/?share=${encodeURIComponent(e.id)}`,
      state: e.kind === "request" ? "Datei-Anfrage aktiv" : "aktiv",
      tone: "ok",
      when: Number.isFinite(e.createdAt) ? new Date(e.createdAt).toISOString() : null,
    })),
    moreUrl: `${baseUrl}/?customer=${encodeURIComponent(ref.id)}`,
  }];
}

module.exports = { relatedGroups, mayAsk };
