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

module.exports = { RING_DELAY_DAYS, GUID, autoApproves, decide, isFeatureUpdate, isDriverUpdate, ringAllows, normalizeScan, normalizeInstall };
