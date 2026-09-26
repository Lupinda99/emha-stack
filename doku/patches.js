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
// Jetzt zwei Tore:
//
// 1. Beobachtungszeit (soakAllows): ein Gerät in Ring n > 0 installiert ein Update erst, wenn der
//    nächstniedrigere Ring, in dem es Geräte mit diesem Update gibt, es seit patchGateHours
//    Stunden installiert hat (Richtlinie, Vorgabe 24; 0 = aus). Gibt es darunter keinen Ring mit
//    diesem Update (kleiner Kunde ohne Testring), gilt wie bisher nur die Zeit. Geräte, die sich
//    seit STALE_DAYS nicht gemeldet haben, zählen nicht als Ring-Mitglied — ein verstaubtes
//    Testgerät soll nicht jede Ausrollung blockieren.
// 2. Gesundheit (gateStats/gateTripped): je Update zählen, wie viele Geräte nach der Installation
//    binnen WINDOW_HOURS gescheitert sind (failed), offline gingen (> OFFLINE_MINUTES ohne
//    Lebenszeichen, letztes Lebenszeichen NACH der Installation) oder einen neuen Alarm der Schwere
//    Fehler/kritisch bekamen (Bluescreen per Ereignis-Check, Dienst-Check, …). Ab MIN_DEVICES
//    solchen Geräten UND MAX_PERCENT der beobachteten hält patch-engine.js das Update überall an
//    (rmm_patch_holds, source 'gate') und öffnet einen internen kritischen Alarm.
const GATE = { windowHours: 48, offlineMinutes: 30, maxPercent: 10, minDevices: 3, staleDays: 7 };

// rows: je Gerät, auf dem das Update zuletzt installiert wurde oder scheiterte:
//   { agent_id, status, at (Installations- bzw. Meldezeit), last_contact, alert_times: [Date] }
// since: nur Installationen danach zählen (nach dem Aufheben eines Tor-Halts).
function gateStats(rows, now = new Date(), { opts = GATE, since = null } = {}) {
  const from = now.getTime() - opts.windowHours * 3600000;
  const lift = since ? new Date(since).getTime() : -Infinity;
  const out = { considered: 0, bad: 0, failed: 0, offline: 0, alerts: 0, devices: [] };
  for (const r of rows || []) {
    const at = r.at ? new Date(r.at).getTime() : null;
    if (at === null || at < from || at <= lift) continue;
    out.considered++;
    const reasons = [];
    if (r.status === "failed") reasons.push("failed");
    const contact = r.last_contact ? new Date(r.last_contact).getTime() : null;
    // Offline NACH der Installation: das letzte Lebenszeichen liegt nach (bzw. kurz vor) dem
    // Installationsende, und seitdem ist das Gerät still. Ein Gerät, das schon vorher weg war,
    // hat mit dem Update nichts zu tun.
    if (contact !== null && contact >= at - 10 * 60000 && now.getTime() - contact > opts.offlineMinutes * 60000) reasons.push("offline");
    if ((r.alert_times || []).some((t) => { const x = new Date(t).getTime(); return x > at && x <= at + opts.windowHours * 3600000; })) reasons.push("alerts");
    if (!reasons.length) continue;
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
  return `${stats.bad} von ${stats.considered} Geräten auffällig nach der Installation: ${parts.join(", ")}`;
}

// ringInfo: Map ring → { devices, firstInstalledAt } für EIN Update (nur aktive, nicht
// verstaubte Geräte). gateHours aus der Richtlinie des installierenden Geräts.
function soakAllows(ring, ringInfo, gateHours, now = new Date()) {
  const r = Math.max(0, Math.min(3, Number(ring) || 0));
  const hours = Number(gateHours) || 0;
  if (r === 0 || hours <= 0) return { ok: true };
  for (let lower = r - 1; lower >= 0; lower--) {
    const info = ringInfo && ringInfo.get(lower);
    if (!info || !info.devices) continue;
    if (!info.firstInstalledAt) return { ok: false, reason: `Ring ${lower} hat es noch nicht installiert` };
    const since = now.getTime() - new Date(info.firstInstalledAt).getTime();
    if (since < hours * 3600000) return { ok: false, reason: `Ring ${lower} beobachtet noch (${Math.ceil((hours * 3600000 - since) / 3600000)} h)` };
    return { ok: true };
  }
  return { ok: true };
}

// Ring-Übersicht je Update aus rmm_device_patches-Zeilen ({agent_id, update_id, status, installed_at})
// und den Ringen der Geräte (Map agentId → ring; wer fehlt, zählt nicht).
function ringInfoByUpdate(rows, ringOf) {
  const out = new Map();
  for (const r of rows || []) {
    if (!ringOf.has(r.agent_id)) continue;
    const ring = ringOf.get(r.agent_id);
    if (!out.has(r.update_id)) out.set(r.update_id, new Map());
    const m = out.get(r.update_id);
    const info = m.get(ring) || { devices: 0, firstInstalledAt: null };
    info.devices++;
    if ((r.status === "installed" || r.status === "reboot_required") && r.installed_at) {
      const t = new Date(r.installed_at);
      if (!info.firstInstalledAt || t < info.firstInstalledAt) info.firstInstalledAt = t;
    }
    m.set(ring, info);
  }
  return out;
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
  gateStats, gateTripped, gateText, soakAllows, ringInfoByUpdate, heldFor,
};
