// Routentabelle der Navigation (Runde 2026-09-28): Kundenreiter + Umleitung alter Adressen.
// Rein, ohne DOM — getestet in doku/nav-map.test.js.
(function (root) {
  const CUSTOMER_TABS = [
    { key: "ueberblick", label: "Überblick" },
    { key: "geraete", label: "Geräte" },
    { key: "it-doku", label: "IT-Doku" },
    { key: "tickets", label: "Tickets" },
    { key: "alarme", label: "Alarme" },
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
    [/^kunden\/(\d+)\/agenten$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q, { filter: "agent" })],
    [/^kunden\/(\d+)\/geraete-alle$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q)],
    [/^kunden\/(\d+)\/alerts$/, (m, q) => withQuery(`/kunden/${m[1]}/alarme`, q)],
    [/^kunden\/(\d+)\/(vlans|verbindungen|netzwerkplan)$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, null, { tab: "netzwerk", ...Object.fromEntries(new URLSearchParams(q || "")) })],
    [/^kunden\/(\d+)\/(assets|dokumente)$/, (m) => `/kunden/${m[1]}/it-doku?tab=${m[2]}`],
    [/^kunden\/(\d+)\/geraet\/g(\d+)$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete/${m[2]}`, q)],
    [/^rmm\/verwaltung\/kunde\/(\d+)\/agenten$/, (m) => `/kunden/${m[1]}/geraete?filter=agent`],
    [/^rmm\/verwaltung\/kunde\/(\d+)$/, (m) => `/kunden/${m[1]}/rmm`],
    [/^rmm\/verwaltung$/, () => "/rmm/konfiguration"],
    [/^rmm\/geraete$/, (m, q) => {
      const kunde = new URLSearchParams(q || "").get("kunde");
      return kunde ? `/kunden/${kunde}/geraete` : "/rmm?ansicht=geraete";
    }],
    [/^geraete-alle$/, () => "/rmm?ansicht=geraete"],
    [/^rmm\/vorfaelle$/, (m, q) => withQuery("/rmm/alarme", q, { ansicht: "vorfaelle" })],
    [/^verwaltung$/, () => "/datenpflege"],
    [/^verwaltung\/(papierkorb|abgleich|asset-typen|ausscheiden)$/, (m, q) => withQuery(`/datenpflege/${m[1]}`, q)],
    [/^verwaltung\/fristen-erinnerungen$/, () => "/datenpflege/fristen?einstellungen=1"],
    [/^ablauf$/, (m, q) => withQuery("/datenpflege/fristen", q)],
    [/^vorlagen$/, () => "/datenpflege/vorlagen"],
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
  const api = { CUSTOMER_TABS, IT_DOKU_SECTIONS, customerTabHref, legacyRedirect };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuNav = api;
})(typeof window !== "undefined" ? window : globalThis);
