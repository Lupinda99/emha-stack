// „Verknüpft" (Paket objektref, 2026-10-01): Notfallkarte eines Kunden — vorhanden und Stand der
// letzten Freigabe — für GET /api/internal/related (Fan-out des Kundenstamms). Reine Funktion über
// das, was server.js ohnehin lädt (loadAll + computeCompleteness); ein Kunde ohne jeden Inhalt und
// ohne Freigabe liefert nichts (kein Chip-Teil „Notfallkarte" für ein leeres Handbuch).
"use strict";

function day(ms) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
}

function relatedGroups({ customer, release, percent, baseUrl }) {
  if (!customer || !customer.central_id) return [];
  const released = !!(release && release.released && release.latest);
  if (!released && !(percent > 0)) return [];
  const url = `${baseUrl}/#/kunden?customer=${encodeURIComponent(customer.central_id)}`;
  let state;
  let tone;
  if (!released) {
    state = "nicht freigegeben";
    tone = "warn";
  } else {
    const stand = day(release.latest.releasedAt);
    state = release.current ? `Stand ${stand}` : `Stand ${stand}, seitdem geändert`;
    tone = release.current ? "ok" : "warn";
  }
  return [{
    key: "emergency",
    title: "Notfallkarte",
    count: 1,
    summary: released ? "Notfallkarte vorhanden" : `Notfallhandbuch ${percent} %, nicht freigegeben`,
    items: [{
      title: `Notfallkarte ${customer.name}`,
      url,
      state,
      tone,
      when: released && Number.isFinite(release.latest.releasedAt) ? new Date(release.latest.releasedAt).toISOString() : null,
    }],
    moreUrl: url,
  }];
}

module.exports = { relatedGroups };
