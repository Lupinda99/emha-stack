// Routentabelle der Navigation (Runde 2026-09-28): Kundenreiter + Umleitung alter Adressen.
// Rein, ohne DOM — getestet in doku/nav-map.test.js.
(function (root) {
  const CUSTOMER_TABS = [
    { key: "ueberblick", label: "Überblick" },
    { key: "geraete", label: "Geräte" },
    { key: "it-doku", label: "IT-Doku" },
    { key: "tickets", label: "Tickets" },
    // Fix-Runde 1 (I2): die Alarme-API (`GET /api/customers/:id/alerts`, rmm-routes.js) verlangt
    // rmm.view — ohne das Recht gäbe es sonst 403 statt eines Reiters.
    { key: "alarme", label: "Alarme", perm: "rmm.view" },
    { key: "rmm", label: "RMM-Einstellungen", perm: "rmm.view" },
  ];
  const IT_DOKU_SECTIONS = ["netzwerk", "standorte", "benutzer", "m365", "zugaenge", "lizenzen", "assets", "dokumente"];
  const customerTabHref = (id, tab, query) =>
    `#/kunden/${id}${tab === "ueberblick" ? "" : `/${tab}`}${query ? `?${query}` : ""}`;
  const withQuery = (path, q, extra) => {
    const p = new URLSearchParams(q || "");
    if (extra) for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const s = p.toString();
    return s ? `${path}?${s}` : path;
  };
  const RULES = [
    // Welle 2: „Agent installieren" lebt in Kunde › RMM-Einstellungen (Karte Installation); die
    // alte Dashboard-Adresse ?agent=1 springt dorthin. Ohne agent=1 bleibt #/kunden/:id unberührt.
    [/^kunden\/(\d+)$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      if (p.get("agent") !== "1") return null;
      p.delete("agent");
      return withQuery(`/kunden/${m[1]}/rmm`, p.toString(), { abschnitt: "installation" });
    }],
    // Welle 2: die Agentenseite (Liste mit Aktionen, Neuanmeldungen, Inventar; Installation) ist die
    // Karte „Agenten" in Kunde › RMM-Einstellungen — dort liegen ihre Funktionen (Welle 1 hatte
    // noch auf die Geräteliste umgeleitet, die Sperren/Quarantäne/Befehle aber nicht kennt).
    [/^kunden\/(\d+)\/agenten$/, (m, q) => withQuery(`/kunden/${m[1]}/rmm`, q, { abschnitt: "agenten" })],
    [/^kunden\/(\d+)\/geraete-alle$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q)],
    [/^kunden\/(\d+)\/alerts$/, (m, q) => withQuery(`/kunden/${m[1]}/alarme`, q)],
    // Compliance-Bericht: seit Fix-Runde 1 unter Geräte (Reiter bleibt aktiv) — eine Adresse.
    [/^kunden\/(\d+)\/bericht$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete/bericht`, q)],
    // I6 (Fix-Runde 1): `open` sagt renderItDoku, welcher Abschnitt im Netzwerk-Reiter aufgeht
    // (vorher landete jede der drei alten Seiten nur auf dem Reiter, zu — Fold blieb geschlossen).
    // `geraet` (Hervorhebung aus der Geräteakte, nur bei netzwerkplan) bleibt über den Spread der
    // ursprünglichen Query erhalten wie zuvor.
    [/^kunden\/(\d+)\/(vlans|verbindungen|netzwerkplan)$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, null, {
      tab: "netzwerk",
      open: { vlans: "vlan", verbindungen: "conn", netzwerkplan: "plan" }[m[2]],
      ...Object.fromEntries(new URLSearchParams(q || "")),
    })],
    [/^kunden\/(\d+)\/(assets|dokumente)$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, q, { tab: m[2] })],
    [/^kunden\/(\d+)\/geraet\/g(\d+)$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete/${m[2]}`, q)],
    [/^rmm\/verwaltung\/kunde\/(\d+)\/agenten$/, (m, q) => withQuery(`/kunden/${m[1]}/rmm`, q, { abschnitt: "agenten" })],
    [/^rmm\/verwaltung\/kunde\/(\d+)$/, (m, q) => withQuery(`/kunden/${m[1]}/rmm`, q)],
    [/^rmm\/verwaltung$/, (m, q) => withQuery("/rmm/konfiguration", q)],
    // Geräte-Lagebild: mit Kunde → Kunde › Geräte (ein Zustand ≠ „alle"/„ok" wird zu Probleme, M3),
    // ohne → Lagebild „alle Geräte"; zustand/q/seite versteht die Flottenliste weiter.
    [/^rmm\/geraete$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = p.get("kunde");
      if (kunde) {
        const z = p.has("zustand") ? p.get("zustand") : "problems";
        return `/kunden/${kunde}/geraete${z && z !== "ok" ? "?filter=probleme" : ""}`;
      }
      return withQuery("/rmm", q, { ansicht: "geraete" });
    }],
    // „Alle Geräte" (device-file-ui.js) ist die Darstellung „Inventar" des Lagebilds „alle Geräte";
    // alle Filter (agent, neustart, alarme, typ …) bleiben erhalten. Mit Kunde → Kunde › Geräte.
    [/^geraete-alle$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = p.get("kunde");
      if (kunde) {
        const filter = { offline: "probleme", mit: "agent", online: "agent", ohne: "ohne" }[p.get("agent")];
        return `/kunden/${kunde}/geraete${filter ? `?filter=${filter}` : ""}`;
      }
      return withQuery("/rmm", null, { ansicht: "geraete", liste: "inventar", ...Object.fromEntries(p) });
    }],
    [/^rmm\/vorfaelle$/, (m, q) => withQuery("/rmm/alarme", q, { ansicht: "vorfaelle" })],
    [/^verwaltung$/, (m, q) => withQuery("/datenpflege", q)],
    [/^verwaltung\/(papierkorb|abgleich|asset-typen|ausscheiden)$/, (m, q) => withQuery(`/datenpflege/${m[1]}`, q)],
    [/^verwaltung\/fristen-erinnerungen$/, (m, q) => withQuery("/datenpflege/fristen", q, { einstellungen: "1" })],
    [/^ablauf$/, (m, q) => withQuery("/datenpflege/fristen", q)],
    [/^lizenzen-ablauf$/, (m, q) => withQuery("/datenpflege/fristen", q, { tage: "60", art: "license" })],
    [/^vorlagen$/, (m, q) => withQuery("/datenpflege/vorlagen", q)],
    [/^verlauf(?:\/(.+))?$/, (m, q) => withQuery(`/datenpflege/verlauf${m[1] ? `/${m[1]}` : ""}`, q)],
  ];
  function legacyRedirect(hash) {
    const raw = String(hash || "").replace(/^#?\/?/, "");
    if (!raw) return null;
    const [path, q] = raw.split("?");
    for (const [re, to] of RULES) {
      const m = path.match(re);
      if (m) return to(m, q);
    }
    return null;
  }
  // Fix-Runde 1 (C1): welcher Kunde (falls einer) zu einem Hash gehört — reine Hilfsfunktion für
  // den MutationObserver von withCustomerTabs (customer-tabs-ui.js), der seinen Kopf/seine Reiter
  // nur einsetzen darf, solange der aktuelle Hash noch zu genau diesem Kunden gehört.
  function customerIdFromHash(hash) {
    const raw = String(hash || "").replace(/^#?\/?/, "");
    const m = /^kunden\/(\d+)(?:\/|$)/.exec(raw);
    return m ? m[1] : null;
  }
  const api = { CUSTOMER_TABS, IT_DOKU_SECTIONS, customerTabHref, legacyRedirect, customerIdFromHash };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuNav = api;
})(typeof window !== "undefined" ? window : globalThis);
