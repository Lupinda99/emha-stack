// Patchmanagement, reiner Teil (Masterplan Kap. 90–94): Freigaberegeln und Rollout-Ringe.
// Datenbankfrei und getestet; patch-engine.js wendet es an.

// Kap. 92: Rollout-Ringe. Ring 0 (interne Testgeräte) bekommt ein freigegebenes Update sofort, die
// weiteren Ringe mit Abstand — geht in Ring 0/1 etwas kaputt, ist Zeit, die Freigabe zurückzunehmen.
const RING_DELAY_DAYS = [0, 2, 5, 7];

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// Kategorien, wie die Windows Update API sie liefert — auf Englisch UND lokalisiert. Ein deutsches
// Windows meldet "Sicherheitsupdates", ein WSUS je nach Sprache wieder anders.
const CRITICAL_CATS = ["critical updates", "kritische updates"];
const SECURITY_CATS = ["security updates", "sicherheitsupdates", "definition updates", "definitionsupdates"];
const DRIVER_CATS = ["drivers", "treiber"];
// Funktionsupdates (neue Windows-Version): Kategorie "Upgrades" bzw. Titel "Feature update"/"Funktionsupdate".
const FEATURE_CATS = ["upgrades"];

function isFeatureUpdate(patch) {
  return hasCategory(patch, FEATURE_CATS) || /feature update|funktionsupdate/i.test(String(patch.title || ""));
}
function isDriverUpdate(patch) {
  return patch.update_type === 2 || hasCategory(patch, DRIVER_CATS);
}

function hasCategory(patch, list) {
  const cats = (patch.categories || []).map((c) => String(c).toLowerCase());
  return cats.some((c) => list.some((l) => c.includes(l)));
}

// Automatische Freigabe nach Richtlinie patchAutoApprove (none | critical | security | all).
function autoApproves(rule, patch) {
  if (!rule || rule === "none") return false;
  const isDriver = patch.update_type === 2 || hasCategory(patch, DRIVER_CATS);
  if (rule === "all") return !isDriver;
  const critical = patch.severity === "Critical" || hasCategory(patch, CRITICAL_CATS);
  if (rule === "critical") return critical;
  if (rule === "security") return critical || patch.severity === "Important" || hasCategory(patch, SECURITY_CATS);
  return false;
}

// Die Entscheidung für ein Update auf einem Gerät.
//   approvals: Zeilen aus rmm_patch_approvals für dieses Update (global und/oder Kunde)
//   policy:    effektive Richtlinie (patchMode, patchAutoApprove, patchRing)
// Rückgabe: { decision: approved|declined|deferred|pending, since: Date|null, source }
function decide(patch, approvals, policy, customerId, now = new Date()) {
  const own = (approvals || []).find((a) => a.customer_id === customerId);
  const global = (approvals || []).find((a) => a.customer_id === null || a.customer_id === undefined);
  const explicit = own || global;
  if (explicit) {
    if (explicit.decision === "deferred" && explicit.defer_until && new Date(explicit.defer_until) <= now) {
      // Zurückstellung abgelaufen → wie ohne Zeile weiter unten.
    } else {
      return { decision: explicit.decision, since: new Date(explicit.decided_at), source: own ? "customer" : "global" };
    }
  }
  // Funktionsupdates nie automatisch; Treiber automatisch nur, wenn die Richtlinie es ausdrücklich will.
  if (policy && policy.patchMode === "auto" && isFeatureUpdate(patch)) return { decision: "pending", since: null, source: "none" };
  if (policy && policy.patchMode === "auto" && policy.driverUpdates === "auto" && isDriverUpdate(patch) && policy.patchAutoApprove !== "none") {
    return { decision: "approved", since: new Date(patch.first_seen_at || now), source: "rule" };
  }
  if (policy && policy.patchMode === "auto" && autoApproves(policy.patchAutoApprove, patch)) {
    return { decision: "approved", since: new Date(patch.first_seen_at || now), source: "rule" };
  }
  return { decision: "pending", since: null, source: "none" };
}

// Darf das Update auf einem Gerät dieses Rings JETZT installiert werden?
function ringAllows(ring, approvedSince, now = new Date()) {
  const r = Math.max(0, Math.min(3, Number(ring) || 0));
  if (!approvedSince) return false;
  return now.getTime() - new Date(approvedSince).getTime() >= RING_DELAY_DAYS[r] * 86400000;
}

// --- Gesundheits-Tor (Tiefen-Audit A8, P1-3, Szenario 4) -----------------------------------------
//
// Bis P1-3 schaltete ein Ring allein nach der Zeit weiter (ringAllows). Ein Update, das die
// Testgeräte in eine Bluescreen-Schleife schickt, rollte zwei Tage später trotzdem auf Ring 1.
// Jetzt zwei Tore, beide JE KUNDE (Review 2026-09-26, H1/H2):
//
// 1. Beobachtungszeit (soakAllows): ein Gerät in Ring n > 0 installiert ein Update erst, wenn der
//    nächstniedrigere Ring DESSELBEN Kunden, in dem es Geräte gibt, die das Update installieren
//    können, es seit patchGateHours Stunden installiert hat (Richtlinie, Vorgabe 24; 0 = aus).
//    Kein solcher Ring (kleiner Kunde ohne Testring) → wie bisher nur die Zeit. Nicht als Blocker
//    zählen Geräte, die es gar nicht installieren können: abgelehnt oder ohne Freigabe,
//    Richtlinie installiert nicht, nach MAX_ATTEMPTS gescheitert, Update zurückgehalten, seit
//    STALE_DAYS still. Hat der Ring darunter das Update maxWaitHours nach dem Zeitpunkt, ab dem
//    der eigene Ring zeitlich dran wäre, immer noch nicht installiert, gibt das Tor frei (mit
//    Hinweis) — ein hängender Testring blockiert nicht ewig.
// 2. Gesundheit (gateStats/gateTripped): je Kunde und Update zählen, wie viele Geräte nach der
//    Installation binnen windowHours gescheitert sind, offline blieben oder einen neuen Alarm der
//    Schwere Fehler/kritisch bekamen. „Offline" zählt nur, wo es etwas bedeutet: Geräte, die
//    immer an sein sollten (Server-Rollen), oder Geräte, die sich seit der Installation NIE
//    wieder gemeldet haben. Ein Arbeitsplatz, der sich danach noch meldete und abends ausging,
//    ist kein Befund. Ab minDevices UND maxPercent: Halt für diesen Kunden; sind es
//    globalCustomers Kunden oder mehr, zusätzlich für alle Kunden.
const GATE = { windowHours: 48, offlineMinutes: 30, maxPercent: 10, minDevices: 2, staleDays: 7, maxWaitHours: 72, globalCustomers: 2, maxAttempts: 3 };

// Nach der Installation noch gemeldet? Die Ergebnismeldung selbst und kurz danach zählen nicht.
const REPORTED_AFTER_MS = 15 * 60000;

// rows: je Gerät, auf dem das Update zuletzt installiert wurde oder scheiterte:
//   { agent_id, status, at (Installations- bzw. Versuchszeit), last_contact, always_on, alert_times: [Date],
//     maintenance: [{from, to}] (Wartungsfenster), offline_guard (intakeGuard.guardFor: {hold} | {since} | null) }
// since: nur Installationen danach zählen (nach dem Aufheben eines Tor-Halts).
//
// Fehlalarm-Schutz (Re-Audit R1, N5/N6):
//   - Offline zählt frühestens ab offline_guard.since (ab da hören wir wieder zu).
//   - Standort still (offline_guard.hold 'site'): verstummte der Standort binnen SITE_SUSPECT_MS
//     nach der Installation, ist das ein Patch-Verdacht → auffällig („offline"). Sonst (Strom,
//     Leitung lange danach) „unbekannt": weder gesund noch auffällig, nicht im Nenner.
//   - Wartung: im Fenster öffnet sich kein gewöhnlicher Alarm. Für ein Gerät, dessen
//     Beobachtungszeit ein Wartungsfenster berührt, entfällt deshalb das Alarm-Kriterium;
//     gescheitert/offline zählen weiter. An die Stelle des Alarms tritt der Check-Zustand
//     (check_signal: { failing, lastEvaluatedAt } — Checks der Schwere Fehler/kritisch über ihrer
//     Schwelle, ohne lebenden Alarm von vorher). Ohne Messung nach der Installation: kein Urteil,
//     nicht im Nenner (Nahtstellen R3, B6 — sonst verdünnten Wartungsfenster die Schwelle).
const SITE_SUSPECT_MS = 4 * 3600000;

function gateStats(rows, now = new Date(), { opts = GATE, since = null } = {}) {
  const from = now.getTime() - opts.windowHours * 3600000;
  const lift = since ? new Date(since).getTime() : -Infinity;
  const out = { considered: 0, bad: 0, failed: 0, offline: 0, alerts: 0, unknown: 0, maintenance: 0, devices: [] };
  for (const r of rows || []) {
    const at = r.at ? new Date(r.at).getTime() : null;
    if (at === null || at < from || at <= lift) continue;
    const reasons = [];
    if (r.status === "failed") reasons.push("failed");
    const guard = r.offline_guard || null;
    const contact = r.last_contact ? new Date(r.last_contact).getTime() : null;
    const quietFrom = contact !== null && guard && guard.since ? Math.max(contact, new Date(guard.since).getTime()) : contact;
    const silent = contact !== null && !(guard && guard.hold) && now.getTime() - quietFrom > opts.offlineMinutes * 60000;
    // Offline erst NACH der Installation (war es vorher schon weg, hat es mit dem Update nichts zu tun)
    // und entweder ein Gerät, das immer an sein soll, oder eins, das sich seitdem nie gemeldet hat.
    const neverSince = contact !== null && contact < at + REPORTED_AFTER_MS;
    if (silent && contact >= at - 10 * 60000 && (r.always_on || neverSince)) reasons.push("offline");
    const siteSince = guard && guard.hold === "site" && guard.siteSince ? new Date(guard.siteSince).getTime() : null;
    if (siteSince !== null && siteSince >= at && siteSince - at <= SITE_SUSPECT_MS && !reasons.includes("offline")) reasons.push("offline");
    const inMaintenance = (r.maintenance || []).some((w) => new Date(w.from).getTime() < now.getTime() && new Date(w.to).getTime() > at);
    if (!inMaintenance && (r.alert_times || []).some((t) => { const x = new Date(t).getTime(); return x > at && x <= at + opts.windowHours * 3600000; })) reasons.push("alerts");
    // Nahtstellen R3, B6: im Wartungsfenster öffnet sich kein Alarm — statt des Alarms zählt der
    // Check-Zustand (Fehlschläge über der Schwelle, patch-engine.js checkSignal). Ohne Messung nach
    // der Installation gibt es kein Urteil: das Gerät zählt dann weder als gesund noch im Nenner.
    let noVerdict = false;
    if (inMaintenance) {
      const sig = r.check_signal || null;
      const measured = sig && sig.lastEvaluatedAt && new Date(sig.lastEvaluatedAt).getTime() > at;
      if (measured && sig.failing > 0) reasons.push("alerts");
      else if (!measured) noVerdict = true;
    }
    if (!reasons.length) {
      if (guard && guard.hold) out.unknown++;
      else if (noVerdict) { out.unknown++; out.maintenance++; }
      else out.considered++;
      continue;
    }
    out.considered++;
    out.bad++;
    for (const k of reasons) out[k]++;
    out.devices.push({ agentId: r.agent_id, reasons });
  }
  return out;
}

function gateTripped(stats, opts = GATE) {
  return stats.bad >= opts.minDevices && stats.bad * 100 >= opts.maxPercent * stats.considered;
}

function gateText(stats) {
  const parts = [];
  if (stats.failed) parts.push(`${stats.failed} Installation${stats.failed === 1 ? "" : "en"} gescheitert`);
  if (stats.offline) parts.push(`${stats.offline} Gerät${stats.offline === 1 ? "" : "e"} danach offline`);
  if (stats.alerts) parts.push(`${stats.alerts} mit neuem Fehler-Alarm`);
  const site = (stats.unknown || 0) - (stats.maintenance || 0);
  const why = stats.maintenance
    ? [site > 0 ? `${site} Standort still` : "", `${stats.maintenance} in Wartung ohne Messung`].filter(Boolean).join(", ")
    : "Standort still";
  const unknown = stats.unknown ? ` (${stats.unknown} ohne Urteil: ${why})` : "";
  return `${stats.bad} von ${stats.considered} Geräten auffällig nach der Installation: ${parts.join(", ")}${unknown}`;
}

// ringInfo: Map ring → { devices, firstInstalledAt } für EIN Update bei EINEM Kunden.
// gateHours aus der Richtlinie des installierenden Geräts; readySince: ab wann der Ring zeitlich
// dran ist (ringAllows) — für die Höchstwartezeit. Liefert { ok, reason?, forced? }.
function soakAllows(ring, ringInfo, gateHours, now = new Date(), { readySince = null, maxWaitHours = GATE.maxWaitHours } = {}) {
  const r = Math.max(0, Math.min(3, Number(ring) || 0));
  const hours = Number(gateHours) || 0;
  if (r === 0 || hours <= 0) return { ok: true };
  for (let lower = r - 1; lower >= 0; lower--) {
    const info = ringInfo && ringInfo.get(lower);
    if (!info || !info.devices) continue;
    let reason = null;
    if (!info.firstInstalledAt) reason = `Ring ${lower} hat es noch nicht installiert`;
    else {
      const since = now.getTime() - new Date(info.firstInstalledAt).getTime();
      if (since < hours * 3600000) reason = `Ring ${lower} beobachtet noch (${Math.ceil((hours * 3600000 - since) / 3600000)} h)`;
    }
    if (!reason) return { ok: true };
    // Höchstwartezeit nur für einen Ring, der gar nicht installiert (Testgerät klemmt) — hat er
    // installiert, gilt die Beobachtungszeit (höchstens patchGateHours) ganz.
    if (!info.firstInstalledAt && readySince && maxWaitHours > 0 && now.getTime() - new Date(readySince).getTime() >= maxWaitHours * 3600000) {
      return { ok: true, forced: true, reason: `${reason} — nach ${maxWaitHours} h Wartezeit trotzdem freigegeben` };
    }
    return { ok: false, reason };
  }
  return { ok: true };
}

// Zeitpunkt, ab dem ringAllows für diesen Ring true wird (für die Höchstwartezeit).
function ringReadyAt(ring, approvedSince) {
  if (!approvedSince) return null;
  const r = Math.max(0, Math.min(3, Number(ring) || 0));
  return new Date(new Date(approvedSince).getTime() + RING_DELAY_DAYS[r] * 86400000);
}

// --- Bevorzugte Wartungsfenster (Wartung-Delta, Paket G1) ------------------------------------------------
//
// Ein Wartungsfenster mit „Patches bevorzugt" (rmm_maintenance.prefer_patching, Einzelfenster oder Termin einer
// Serie) bittet die Patch-Engine, Installation und Neustart in dieses Fenster zu legen statt ins Fenster der
// Richtlinie (patchDay/patchHour). Das erweitert die vorhandene Planung (patch-engine.js tick), es gibt keine
// zweite Engine:
//   - Läuft ein bevorzugtes Fenster, gilt es als Installationsfenster (der Befehl verfällt mit seinem Ende; der
//     Neustart folgt der Richtlinie rebootPolicy und geschieht damit im Fenster).
//   - Liegt eines vor uns, wartet der Lauf darauf — aber nur innerhalb der Ring-Frist: ein Update ist ab seinem
//     Ring-Zeitpunkt (ringReadyAt, Ring 0 sofort … Ring 3 nach 7 Tagen) fällig und wartet höchstens
//     PREFER_GRACE_DAYS auf ein bevorzugtes Fenster. Beginnt das nächste später, oder ist die Frist schon
//     verstrichen, gilt wie bisher das Richtlinienfenster. Ein wöchentliches Fenster liegt immer in der Frist.
// Die Ring-Freigabe selbst (Beobachtungszeit, Halte, Gesundheits-Tor) bleibt unberührt: das bevorzugte Fenster
// bestimmt nur den Zeitpunkt, nie ob ein Update installiert werden darf.
const PREFER_GRACE_DAYS = 7;

// Frühester Ring-Zeitpunkt (Date) der übergebenen Updates; since: Map updateId → Zeitpunkt der Freigabe.
// null, wenn keines fällig werden kann.
function earliestReady(updateIds, since, ring) {
  let best = null;
  for (const id of updateIds || []) {
    const at = ringReadyAt(ring, since && since.get(id));
    if (at && (best === null || at < best)) best = at;
  }
  return best;
}

// preferred: [{ id, from, to }] aufsteigend (lib/maintenance.js preferredWindows); policyWindow: das aktuelle
// Richtlinienfenster {start, end} oder null; readySince: frühester Ring-Zeitpunkt der Kandidaten (null = nichts fällig).
// Rückgabe: { mode: "preferred", window, id } | { mode: "wait", until, id } | { mode: "policy", window }.
function chooseInstallWindow({ preferred = [], policyWindow = null, readySince = null, now = new Date() } = {}) {
  const t = now.getTime();
  const active = (preferred || []).find((w) => new Date(w.from).getTime() <= t && new Date(w.to).getTime() > t);
  if (active) return { mode: "preferred", window: { start: new Date(active.from), end: new Date(active.to) }, id: active.id };
  const next = (preferred || []).find((w) => new Date(w.from).getTime() > t);
  if (next && readySince) {
    const deadline = new Date(readySince).getTime() + PREFER_GRACE_DAYS * 86400000;
    if (t < deadline && new Date(next.from).getTime() <= deadline) return { mode: "wait", until: new Date(next.from), id: next.id };
  }
  return { mode: "policy", window: policyWindow };
}

// Ring-Übersicht je Kunde und Update. rows: rmm_device_patches-Zeilen ({agent_id, update_id,
// status, attempts, installed_at, …}). agents: Map agentId → { customer_id, ring, stale,
// canInstall(updateRow) }. Ein Gerät zählt, wenn es das Update installiert hat oder es
// installieren KANN; wer fehlt oder verstaubt ist, zählt nicht. Schlüssel `${customer}|${update}`.
function ringInfoByCustomer(rows, agents) {
  const out = new Map();
  for (const r of rows || []) {
    const a = agents.get(r.agent_id);
    if (!a || a.stale) continue;
    const installed = (r.status === "installed" || r.status === "reboot_required") && r.installed_at;
    if (!installed && !(a.canInstall && a.canInstall(r))) continue;
    const key = `${a.customer_id}|${r.update_id}`;
    if (!out.has(key)) out.set(key, new Map());
    const m = out.get(key);
    const info = m.get(a.ring) || { devices: 0, firstInstalledAt: null };
    info.devices++;
    if (installed) {
      const t = new Date(r.installed_at);
      if (!info.firstInstalledAt || t < info.firstInstalledAt) info.firstInstalledAt = t;
    }
    m.set(a.ring, info);
  }
  return out;
}

// Kann dieses Gerät das Update installieren? (Richtlinie installiert, Update freigegeben, nicht
// zurückgehalten, nicht endgültig gescheitert.) values: effektive Richtlinie.
function canInstall(row, { values, approvals, holds, customerId, now = new Date(), allowsInstall, maxAttempts = GATE.maxAttempts }) {
  if (!allowsInstall) return false;
  if (row.status === "failed" && Number(row.attempts) >= maxAttempts) return false;
  if (heldFor(holds, row.update_id, customerId)) return false;
  return decide(row, approvals, values, customerId, now).decision === "approved";
}

// Gilt ein Halt für dieses Update bei diesem Kunden? holds: lebende Zeilen aus rmm_patch_holds.
function heldFor(holds, updateId, customerId) {
  return (holds || []).find((h) => h.update_id === updateId && (h.customer_id === null || h.customer_id === undefined || h.customer_id === customerId)) || null;
}

// Scan-Ergebnis des Agenten auf eine feste Form bringen (Eingangstür, wie normalizeDisks).
function normalizeScan(data) {
  const list = Array.isArray(data && data.updates) ? data.updates : [];
  const out = [];
  for (const u of list.slice(0, 1000)) {
    if (!u || typeof u !== "object" || !GUID.test(String(u.id || ""))) continue;
    const released = Date.parse(u.released);
    out.push({
      update_id: String(u.id).toLowerCase(),
      revision: Number.isInteger(u.rev) ? u.rev : 0,
      title: String(u.title || "").slice(0, 500),
      kb: String(u.kb || "").slice(0, 100),
      severity: ["Critical", "Important", "Moderate", "Low"].includes(u.severity) ? u.severity : "",
      categories: (Array.isArray(u.categories) ? u.categories : []).map((c) => String(c).slice(0, 100)).slice(0, 10),
      update_type: u.type === 2 ? 2 : 1,
      size_mb: typeof u.sizeMb === "number" && Number.isFinite(u.sizeMb) ? u.sizeMb : null,
      reboot_behavior: [0, 1, 2].includes(u.reboot) ? u.reboot : 0,
      released_at: Number.isFinite(released) ? new Date(released).toISOString() : null,
    });
  }
  return { updates: out, pendingReboot: data && data.pendingReboot === true };
}

// Ergebnis einer Installation: je Update-ID erfolgreich oder nicht (WUA ResultCode 2 = ok,
// 3 = ok mit Fehlern, 4 = fehlgeschlagen, 5 = abgebrochen).
function normalizeInstall(data) {
  const res = data && data.result ? data.result : {};
  const items = Array.isArray(res.installed) ? res.installed : res.installed ? [res.installed] : [];
  return {
    items: items.filter((i) => i && GUID.test(String(i.id || ""))).slice(0, 500).map((i) => ({
      update_id: String(i.id).toLowerCase(),
      ok: i.resultCode === 2 || i.resultCode === 3,
      resultCode: Number.isInteger(i.resultCode) ? i.resultCode : 0,
      hresult: Number.isInteger(i.hresult) ? i.hresult : 0,
    })),
    rebootRequired: data && data.rebootRequired === true,
  };
}

module.exports = {
  RING_DELAY_DAYS, GUID, GATE, autoApproves, decide, isFeatureUpdate, isDriverUpdate, ringAllows, normalizeScan, normalizeInstall,
  gateStats, gateTripped, gateText, soakAllows, ringReadyAt, ringInfoByCustomer, canInstall, heldFor,
  PREFER_GRACE_DAYS, earliestReady, chooseInstallWindow,
};
