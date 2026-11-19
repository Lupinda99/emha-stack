"use strict";
// Software-Updates (Drittanbieter, WinGet) als Richtlinie — reiner Teil (Welle 1, 2026-09-30).
// Datenbankfrei und getestet; swupdate-engine.js wendet es an. Dieselben Mechanismen wie Windows
// Update (patches.js): Freigabe, Ringe mit Verzögerung, Beobachtungszeit des Rings darunter
// (patches.soakAllows), Wartungsfenster in Europe/Berlin, Notbremse (Feature Flag patch_rollout).
//
// Entscheidung je Gerät und Paket (decide):
//   off        Richtlinie „aus"
//   unmanaged  lässt sich nicht gezielt aktualisieren (Quelle Store, ID gekürzt, angeheftet …)
//   excluded   Ausschlussliste der Richtlinie oder „nie aktualisieren" (Entscheidung)
//   pending    wird nur gemeldet (Modus „nur melden", nicht in der Freigabeliste)
//   approved   darf installiert werden — Ring und Fenster entscheiden über das Wann
//
// „Jetzt freigeben" (Entscheidung approved) gilt für alles, was beim Freigeben schon gemeldet war
// (available_since ≤ decided_at), und überspringt die Ring-Wartezeit. Eine neuere Version danach
// läuft wieder nach der Richtlinie.
const winget = require("../lib/winget");
const patches = require("./patches");
const schedule = require("./job-schedule");

const TZ = "Europe/Berlin";
const MAX_ATTEMPTS = 3;          // je verfügbare Version; danach erst wieder mit neuer Version
const MAX_PER_WINDOW = 10;       // Pakete je Gerät und Fenster (Job-Spur arbeitet sie nacheinander ab)

const DECISION_LABELS = {
  off: "Richtlinie aus", unmanaged: "nicht verwaltbar", excluded: "ausgeschlossen",
  pending: "nur gemeldet", approved: "freigegeben",
};
const STATUS_LABELS = {
  detected: "ausstehend", installing: "wird installiert", installed: "aktualisiert",
  reboot_required: "aktualisiert, Neustart nötig", failed: "fehlgeschlagen",
};

function inList(list, id) {
  const want = String(id || "").toLowerCase();
  return Array.isArray(list) && list.some((x) => String(x).toLowerCase() === want);
}

// approvals: Zeilen aus rmm_swupdate_approvals für dieses Paket (global und/oder Kunde).
function decide(row, approvals, values, customerId, now = new Date()) {
  const v = values || {};
  if (!v.swUpdateMode || v.swUpdateMode === "off") return { decision: "off", since: null, source: "policy", reason: "Richtlinie: Software-Updates aus" };
  const why = winget.unmanagedReason(row);
  if (why) return { decision: "unmanaged", since: null, source: "none", reason: why };
  if (inList(v.swUpdateBlock, row.package_id)) return { decision: "excluded", since: null, source: "policy", reason: "Ausschlussliste der Richtlinie" };
  const own = (approvals || []).find((a) => a.customer_id === customerId);
  const global = (approvals || []).find((a) => a.customer_id === null || a.customer_id === undefined);
  const explicit = own || global;
  if (explicit && explicit.decision === "declined") {
    return { decision: "excluded", since: null, source: own ? "customer" : "global", reason: `nie aktualisieren (${explicit.decided_by || "Entscheidung"})` };
  }
  const seen = row.available_since ? new Date(row.available_since) : new Date(row.first_seen_at || now);
  if (explicit && explicit.decision === "approved" && seen <= new Date(explicit.decided_at)) {
    const effective = explicit.effective_at ? new Date(explicit.effective_at) : new Date(explicit.decided_at);
    if (effective > now) {
      return { decision: "pending", since: null, source: own ? "customer" : "global", reason: `freigegeben, wirkt nach der Bedenkzeit ab ${effective.toLocaleTimeString("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })}` };
    }
    return { decision: "approved", since: effective, source: own ? "customer" : "global", skipRings: explicit.skip_rings !== false, reason: "jetzt freigegeben" };
  }
  if (v.swUpdateMode === "report") return { decision: "pending", since: null, source: "policy", reason: "nur melden — wartet auf Freigabe" };
  const allow = Array.isArray(v.swUpdateAllow) ? v.swUpdateAllow : [];
  if (allow.length && !inList(allow, row.package_id)) return { decision: "pending", since: null, source: "policy", reason: "nicht in der Freigabeliste" };
  return { decision: "approved", since: seen, source: "rule", skipRings: false, reason: "automatisch nach Richtlinie" };
}

function ringOf(values) {
  return Math.max(0, Math.min(3, Number(values && values.swUpdateRing) || 0));
}
function delayDays(values) {
  return Math.max(0, Math.min(30, Number(values && values.swUpdateDelayDays) || 0));
}

// Ab wann ist der Ring dieses Geräts dran? Ring 0 sofort, Ring n nach n × Verzögerung.
function ringReadyAt(values, since, skipRings = false) {
  if (!since) return null;
  const t = new Date(since).getTime();
  return new Date(skipRings ? t : t + ringOf(values) * delayDays(values) * 86400000);
}
function ringAllows(values, since, now = new Date(), skipRings = false) {
  const at = ringReadyAt(values, since, skipRings);
  return Boolean(at) && now.getTime() >= at.getTime();
}

// Wartungsfenster der Software-Updates (eigene Einstellungen, gleiche Rechnung wie Windows Update:
// Europe/Berlin, ein Fenster darf über Mitternacht reichen). Liefert {start, end} oder null.
function currentWindow(values, now = new Date()) {
  const v = values || {};
  const hours = Math.max(1, Math.min(12, Number(v.swUpdateHours) || 2));
  const hour = Math.max(0, Math.min(23, Number.isInteger(v.swUpdateHour) ? v.swUpdateHour : 12));
  const day = v.swUpdateDay || "daily";
  const today = schedule.partsIn(now, TZ);
  for (let back = 0; back <= 1; back++) {
    const noon = new Date(Date.UTC(today.year, today.month - 1, today.day - back, 12));
    const start = schedule.zonedToUtc(noon.getUTCFullYear(), noon.getUTCMonth() + 1, noon.getUTCDate(), hour, 0, TZ);
    const end = new Date(start.getTime() + hours * 3600000);
    const dayOk = day === "daily" || day === schedule.partsIn(start, TZ).weekday;
    if (dayOk && now >= start && now < end) return { start, end };
  }
  return null;
}

// Nächster Fensterbeginn ab `from` (für die Anzeige „nächstes Fenster").
function nextWindowStart(values, from = new Date()) {
  const v = values || {};
  const hour = Math.max(0, Math.min(23, Number.isInteger(v.swUpdateHour) ? v.swUpdateHour : 12));
  const day = v.swUpdateDay || "daily";
  const p = schedule.partsIn(from, TZ);
  for (let add = 0; add <= 8; add++) {
    const noon = new Date(Date.UTC(p.year, p.month - 1, p.day + add, 12));
    const start = schedule.zonedToUtc(noon.getUTCFullYear(), noon.getUTCMonth() + 1, noon.getUTCDate(), hour, 0, TZ);
    if (start <= from) continue;
    if (day === "daily" || day === schedule.partsIn(start, TZ).weekday) return start;
  }
  return null;
}

// Schlüssel für die Beobachtungszeit: Paket UND Version — Chrome 141 im Testring sagt nichts über
// Chrome 142.
function soakKey(row) {
  return `${row.package_id}|${row.available}`;
}

// Die Zeilen eines Kunden in die Form, die patches.ringInfoByCustomer erwartet (update_id = soakKey).
// agents: Map agentId → { customer_id, ring, stale, canInstall(row) }.
function ringInfo(rows, agents) {
  return patches.ringInfoByCustomer((rows || []).map((r) => ({ ...r, update_id: soakKey(r) })), agents);
}

// Darf dieses Gerät die Zeile JETZT installieren (ohne Fenster)? Liefert { ok, reason }.
function readiness(row, d, values, info, now = new Date()) {
  if (d.decision !== "approved") return { ok: false, reason: d.reason };
  if (row.status === "installing") return { ok: false, reason: "wird gerade installiert" };
  if (row.status === "failed" && Number(row.attempts) >= MAX_ATTEMPTS) return { ok: false, reason: `nach ${MAX_ATTEMPTS} Fehlversuchen angehalten — neue Version oder „Jetzt freigeben“ nötig` };
  if (!ringAllows(values, d.since, now, d.skipRings)) {
    const at = ringReadyAt(values, d.since, d.skipRings);
    return { ok: false, reason: `Ring ${ringOf(values)} ist ab ${at.toLocaleDateString("de-DE", { timeZone: TZ })} dran` };
  }
  if (!d.skipRings) {
    const g = patches.soakAllows(ringOf(values), info, values.patchGateHours, now, { readySince: ringReadyAt(values, d.since) });
    if (!g.ok) return { ok: false, reason: `Gesundheits-Tor: ${g.reason}` };
    if (g.forced) return { ok: true, reason: g.reason };
  }
  return { ok: true, reason: "" };
}

// Zählung „ausstehend" — EINE Regel für das RMM-Lagebild (/api/rmm/swupdates/summary) und die
// Kundenseite (/api/rmm/swupdates, counts): Zeilen, die sich nicht gezielt aktualisieren lassen
// (Store-Pakete wie WhatsApp, gekürzte ID, angeheftet, Version unbekannt), zählen nicht als
// ausstehend, sondern getrennt als „nicht verwaltbar" (Durchklick/Test 2026-09-30, B1: 7 vs. 8).
function countOpen(rows) {
  const out = { open: 0, failed: 0, unmanaged: 0 };
  for (const r of rows) {
    if (r.status !== "detected" && r.status !== "failed") continue;
    if (winget.unmanagedReason(r)) { out.unmanaged++; continue; }
    out.open++;
    if (r.status === "failed") out.failed++;
  }
  return out;
}

module.exports = {
  countOpen, TZ, MAX_ATTEMPTS, MAX_PER_WINDOW, DECISION_LABELS, STATUS_LABELS,
  inList, decide, ringOf, delayDays, ringReadyAt, ringAllows, currentWindow, nextWindowStart, soakKey, ringInfo, readiness,
};
