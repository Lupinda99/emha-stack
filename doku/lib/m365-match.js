// Abgleich Microsoft 365 ↔ Dokumentation — rein, ohne Datenbank (Muster sync-suggestions.js).
//
// Eingabe: die im Tenant gespeicherten Zeilen (m365_users/m365_subscriptions) und die
// dokumentierten it_users/licenses desselben Kunden. Ausgabe: Vorschläge, die ein Mensch übernimmt
// oder ignoriert. Hier wird NICHTS geschrieben; was „Übernehmen" schreiben darf, steht in
// `proposed` und ist auf die Felder in PROPOSABLE begrenzt (nie Passwort, nie Kunde).
//
// Arten:
//   benutzer_neu          aktives, lizenziertes Mitgliedskonto ohne dokumentierten Benutzer
//   benutzer_verknuepfen  dokumentierter Benutzer mit derselben Adresse (E-Mail = UPN oder Mail)
//   benutzer_offboarding  verknüpfter Benutzer ist im Tenant deaktiviert oder gelöscht
//   lizenz_neu            gekauftes Abonnement ohne Lizenzeintrag
//   lizenz_aenderung      Lizenzeintrag (verknüpft oder gleichnamig) mit abweichender Menge/Verlängerung
"use strict";

const PROPOSABLE = {
  it_users: ["benutzer", "email", "sonstiges"],
  licenses: ["produkt", "lizenz", "ablaufdatum", "sonstiges"],
};

function s(v) {
  return String(v ?? "").trim();
}
function low(v) {
  return s(v).toLowerCase();
}
// Kalendertag in Berlin (wie die Ablauf-Ansicht, lib/m365-sync.js expiringSubscriptions).
const BERLIN_DAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
function isoDay(v) {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? BERLIN_DAY.format(d) : "";
}

// Text für das Feld „Lizenz / Key": nur die gekaufte Menge — die zugewiesene schwankt täglich und
// ergäbe jeden Tag einen neuen Vorschlag.
function licenseText(sub) {
  return `Microsoft 365 · ${sub.enabled_units} ${sub.enabled_units === 1 ? "Lizenz" : "Lizenzen"}`;
}

function wantedLicense(sub) {
  return {
    produkt: s(sub.friendly_name) || s(sub.sku_part_number),
    lizenz: licenseText(sub),
    ablaufdatum: isoDay(sub.next_lifecycle_at),
    sonstiges: `Aus Microsoft 365 übernommen (SKU ${s(sub.sku_part_number)})`,
  };
}

// Nur die Felder, die sich wirklich unterscheiden. ablaufdatum nur, wenn Microsoft eines liefert —
// ein von Hand gepflegtes Datum wird nicht durch „leer" ersetzt.
function licenseDiff(sub, lic) {
  const want = wantedLicense(sub);
  const diff = {};
  if (s(lic.lizenz) !== want.lizenz) diff.lizenz = want.lizenz;
  if (want.ablaufdatum && s(lic.ablaufdatum) !== want.ablaufdatum) diff.ablaufdatum = want.ablaufdatum;
  return diff;
}

// Stand der Lizenz beim Vorschlag: „Übernehmen“ schreibt nur, wenn die Felder noch so aussehen —
// sonst hat jemand inzwischen von Hand gepflegt, und der Vorschlag ist überholt.
function beforeOf(lic, diff) {
  const out = {};
  for (const k of Object.keys(diff)) out[k] = s(lic[k]);
  return out;
}

function describeDiff(lic, diff) {
  const parts = [];
  if (diff.lizenz !== undefined) parts.push(`Lizenz: „${s(lic.lizenz) || "leer"}“ → „${diff.lizenz}“`);
  if (diff.ablaufdatum !== undefined) parts.push(`Läuft ab am: ${s(lic.ablaufdatum) || "leer"} → ${diff.ablaufdatum}`);
  return parts.join(" · ");
}

// users: m365_users-Zeilen (+ sku_count), subs: m365_subscriptions-Zeilen,
// itUsers: [{id, benutzer, email}], licenses: [{id, produkt, lizenz, ablaufdatum}].
function computeSuggestions({ users = [], subs = [], itUsers = [], licenses = [] }) {
  const out = [];
  const linkedItUsers = new Set(users.filter((u) => u.it_user_id).map((u) => u.it_user_id));
  const itById = new Map(itUsers.map((u) => [u.id, u]));
  const itByAddress = new Map();
  for (const u of itUsers) {
    for (const key of [low(u.email), low(u.benutzer)]) {
      if (key && key.includes("@") && !itByAddress.has(key)) itByAddress.set(key, u);
    }
  }

  for (const u of users) {
    const name = s(u.display_name) || s(u.upn);
    const removed = !!u.removed_in_tenant_at;
    if (u.it_user_id) {
      if (removed || !u.account_enabled) {
        const why = removed ? "im Tenant gelöscht" : "im Tenant deaktiviert";
        const it = itById.get(u.it_user_id);
        out.push({
          kind: "benutzer_offboarding",
          m365UserId: u.id,
          itUserId: u.it_user_id,
          title: `Offboarding prüfen: ${name}`,
          detail: `${s(u.upn)} ist ${why}${u.sku_count ? ` und hat noch ${u.sku_count} ${u.sku_count === 1 ? "Lizenz" : "Lizenzen"}` : ""}. Dokumentierter Benutzer: ${it ? s(it.benutzer) || s(it.email) : "?"}.`,
          proposed: {},
          fingerprint: `${u.object_id}:${removed ? "entfernt" : "deaktiviert"}`,
        });
      }
      continue;
    }
    if (removed || u.user_type === "Guest") continue;
    const match = [low(u.upn), low(u.mail)].map((k) => k && itByAddress.get(k)).find((m) => m && !linkedItUsers.has(m.id));
    if (match) {
      out.push({
        kind: "benutzer_verknuepfen",
        m365UserId: u.id,
        itUserId: match.id,
        title: `Verknüpfen: ${name}`,
        detail: `${s(u.upn)} gehört vermutlich zum dokumentierten Benutzer „${s(match.benutzer) || s(match.email)}“ (gleiche Adresse).`,
        proposed: { it_user_id: match.id },
        fingerprint: `${u.object_id}:${match.id}`,
      });
      continue;
    }
    if (u.account_enabled && Number(u.sku_count) > 0) {
      const extra = [s(u.job_title), s(u.department)].filter(Boolean).join(", ");
      out.push({
        kind: "benutzer_neu",
        m365UserId: u.id,
        title: `Neuer Benutzer: ${name}`,
        detail: `${s(u.upn)} ist aktiv und lizenziert, aber nicht dokumentiert.`,
        proposed: { benutzer: name, email: s(u.mail) || s(u.upn), sonstiges: `Microsoft 365: ${s(u.upn)}${extra ? ` · ${extra}` : ""}` },
        fingerprint: `${u.object_id}`,
      });
    }
  }

  const linkedLicenses = new Set(subs.filter((x) => x.license_id).map((x) => x.license_id));
  const licById = new Map(licenses.map((l) => [l.id, l]));
  for (const sub of subs) {
    if (sub.removed_in_tenant_at || sub.free || Number(sub.enabled_units) <= 0) continue;
    if (low(sub.capability_status) === "deleted") continue;
    const want = wantedLicense(sub);
    if (sub.license_id) {
      const lic = licById.get(sub.license_id);
      if (!lic) continue;
      const diff = licenseDiff(sub, lic);
      if (!Object.keys(diff).length) continue;
      out.push({
        kind: "lizenz_aenderung",
        m365SubscriptionId: sub.id,
        licenseId: lic.id,
        title: `Lizenz aktualisieren: ${want.produkt}`,
        detail: describeDiff(lic, diff),
        proposed: { ...diff, before: beforeOf(lic, diff) },
        fingerprint: `${sub.sku_id}:${lic.id}:${JSON.stringify(diff)}`,
      });
      continue;
    }
    const names = new Set([low(sub.friendly_name), low(sub.sku_part_number)].filter(Boolean));
    const same = licenses.find((l) => !linkedLicenses.has(l.id) && names.has(low(l.produkt)));
    if (same) {
      const diff = licenseDiff(sub, same);
      out.push({
        kind: "lizenz_aenderung",
        m365SubscriptionId: sub.id,
        licenseId: same.id,
        title: `Lizenz verknüpfen: ${want.produkt}`,
        detail: `Der Lizenzeintrag „${s(same.produkt)}“ wird mit Microsoft 365 verknüpft${Object.keys(diff).length ? `; ${describeDiff(same, diff)}` : ""}.`,
        proposed: { link: true, ...diff, before: beforeOf(same, diff) },
        fingerprint: `${sub.sku_id}:${same.id}:link:${JSON.stringify(diff)}`,
      });
      continue;
    }
    out.push({
      kind: "lizenz_neu",
      m365SubscriptionId: sub.id,
      title: `Neue Lizenz: ${want.produkt}`,
      detail: `${sub.enabled_units} gekauft, ${sub.consumed_units} zugewiesen${want.ablaufdatum ? `, Verlängerung ${want.ablaufdatum}` : ""}.`,
      proposed: want,
      fingerprint: `${sub.sku_id}`,
    });
  }
  return out;
}

// Nur erlaubte Felder aus einem gespeicherten Vorschlag (Schutz gegen alles, was nicht hierher gehört).
function pickProposed(table, proposed) {
  const allowed = PROPOSABLE[table] || [];
  const outp = {};
  for (const f of allowed) if (proposed && Object.prototype.hasOwnProperty.call(proposed, f)) outp[f] = s(proposed[f]).slice(0, 500);
  return outp;
}

module.exports = { computeSuggestions, pickProposed, wantedLicense, licenseDiff, licenseText, PROPOSABLE };
