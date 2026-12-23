// Routentabelle der Navigation (Runde 2026-09-28): Kundenreiter + Umleitung alter Adressen.
// Rein, ohne DOM — getestet in doku/nav-map.test.js.
(function (root) {
  // Kundenreiter: EINE Reihe, die Dokumentation vorn (2026-12-23). Vorher standen die RMM-Reiter vorn, und Netzwerk, Schränke,
  // Benutzer … lagen in einer zweiten Reihe unter „IT-Doku“ – bei einem Kunden ohne Agent waren die vorderen Reiter leer.
  //   section  Abschnitt der Dokumentationsseite (#/kunden/:id/it-doku?tab=<section>; die Adressen sind geblieben)
  //   perm     Recht der API hinter dem Reiter (ohne das Recht kein Reiter statt einer 403)
  //   needs    nur zeigen, wenn es beim Kunden etwas zu sehen gibt: "agent" = ein Gerät mit Agent, "alarm" = Agent oder offener Alarm
  //   group    stehen mehrere Reiter einer Gruppe da, werden sie EIN Reiter mit Menü („RMM ▾“)
  //   count    Zahl am Reiter (/api/customers/:id/tab-counts)
  // RMM für diesen Kunden (`/rmm`) ist kein Reiter, sondern steht im Mehr-Menü; CUSTOMER_PAGES kennt die Seite für Pfad und Titel.
  const CUSTOMER_TABS = [
    { key: "ueberblick", label: "Überblick" },
    { key: "geraete", label: "Geräte", count: "geraete" },
    { key: "zugaenge", label: "Zugänge" },
    { key: "netzwerk", label: "Netzwerk", section: "network-overview" },
    { key: "standorte", label: "Standorte & Schränke", section: "racks" },
    { key: "benutzer", label: "Benutzer", section: "users" },
    { key: "m365", label: "Microsoft 365", section: "m365" },
    { key: "lizenzen", label: "Lizenzen", section: "licenses" },
    { key: "assets", label: "Assets", section: "assets" },
    { key: "dokumente", label: "Dokumente", section: "documents" },
    { key: "aktivitaeten", label: "Aktivitäten", perm: "rmm.view" },
    { key: "alarme", label: "Alarme", perm: "rmm.view", count: "alarme", needs: "alarm" },
    { key: "patching", label: "Patching", perm: "rmm.view", needs: "agent", group: "RMM" },
    { key: "software", label: "Software", perm: "rmm.software.read", needs: "agent", group: "RMM" },
    { key: "tickets", label: "Tickets" },
  ];
  const CUSTOMER_PAGES = [...CUSTOMER_TABS, { key: "rmm", label: "RMM für diesen Kunden", perm: "rmm.view" }];
  const IT_DOKU_SECTIONS = CUSTOMER_TABS.filter((t) => t.section).map((t) => t.key);
  // tab: Schlüssel eines Reiters. Die Abschnitte der Dokumentation tragen ihren Reiter in ?tab=.
  const customerTabHref = (id, tab, query) => {
    const page = CUSTOMER_TABS.find((t) => t.key === tab);
    if (page && page.section) return `#/kunden/${id}/it-doku?tab=${page.section}${query ? `&${query}` : ""}`;
    return `#/kunden/${id}${tab === "ueberblick" ? "" : `/${tab}`}${query ? `?${query}` : ""}`;
  };
  // ?tab= der Dokumentationsseite → Reiter. Kennt die heutigen Abschnitte, die deutschen Schlüssel aus alten Adressen
  // (netzwerk, standorte, benutzer, lizenzen, dokumente) und „notes“; ohne oder mit unbekannter Angabe: Netzwerk.
  function itDokuTab(param) {
    const key = param === "notes" ? "documents" : param;
    return CUSTOMER_TABS.find((t) => t.section && (t.section === key || t.key === key)) || CUSTOMER_TABS.find((t) => t.key === "netzwerk");
  }
  // Die Reiter, die dieser Kunde zeigt. counts = Antwort von tab-counts ({ geraete, alarme, agenten }); fehlt sie (Abruf
  // gescheitert, älterer Server), fällt nichts weg. Der offene Reiter steht immer da, auch wenn er leer ist (Lesezeichen, Link).
  function visibleCustomerTabs({ can, counts, active } = {}) {
    const known = Boolean(counts) && Number.isFinite(counts.agenten);
    const agent = !known || counts.agenten > 0;
    const has = { agent, alarm: agent || counts.alarme > 0 };
    const allowed = (t) => !t.perm || (typeof can === "function" && can(t.perm));
    const useful = (t) => !t.needs || has[t.needs] || t.key === active;
    return CUSTOMER_TABS.filter((t) => allowed(t) && useful(t));
  }
  // Benachbarte Reiter derselben Gruppe zusammenfassen: [{ tab }] oder [{ group, tabs }]. Eine Gruppe mit nur einem
  // sichtbaren Reiter bleibt ein gewöhnlicher Reiter.
  function groupCustomerTabs(tabs) {
    const out = [];
    for (const tab of tabs || []) {
      const last = out[out.length - 1];
      if (tab.group && last && last.group === tab.group) last.tabs.push(tab);
      else out.push(tab.group ? { group: tab.group, tabs: [tab] } : { tab });
    }
    return out.map((x) => (x.group && x.tabs.length === 1 ? { tab: x.tabs[0] } : x));
  }
  // Schlüssel eines Platzes in der Reihe: der Reiter selbst oder „group:<Name>“ für einen Reiter mit Menü.
  const tabUnitKey = (x) => (x.group ? `group:${x.group}` : x.tab.key);
  // Ist die Reihe breiter als die Seite, verschwinden Reiter in dieser Reihenfolge in „Weitere ▾“ – das Seltenste zuerst.
  // Überblick und Geräte stehen nicht drin und bleiben immer sichtbar, ebenso der offene Reiter (fitCustomerTabs).
  const TAB_DROP_ORDER = ["assets", "m365", "aktivitaeten", "lizenzen", "benutzer", "dokumente", "group:RMM", "patching", "software", "tickets", "standorte", "netzwerk", "zugaenge", "alarme"];
  const withQuery = (path, q, extra) => {
    const p = new URLSearchParams(q || "");
    if (extra) for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const s = p.toString();
    return s ? `${path}?${s}` : path;
  };
  // Segment der Kunden-Geräteliste aus alten Filtern (Lagebild/„Alle Geräte"): alles, was einen
  // Befund meint, → Probleme; „mit Agent" → agent; „ohne Agent" → ohne.
  // Ziel Kunde › Geräte mit Segment und Suchbegriff (Abschluss-Fixrunde 2: die Kunden-Geräteliste
  // liest ?q=, alte Links mit Suchbegriff geben ihn weiter).
  // Review N3: nur eine Zahl gilt als Kunde (sonst wie ohne Kunde).
  function kundeParam(p) {
    const k = p.get("kunde");
    return /^\d+$/.test(k || "") ? k : null;
  }
  function kundeGeraeteZiel(kunde, p) {
    const out = new URLSearchParams();
    // Ein Filter der Gerätegesundheit (?filter=av-fehlt …) gilt beim Kunden ebenso; die Tabelle prüft ihn.
    const f = /^[a-z-]{1,30}$/.test(p.get("filter") || "") ? p.get("filter") : kundeGeraeteFilter(p);
    if (f) out.set("filter", f);
    if (p.get("q")) out.set("q", p.get("q"));
    const qs = out.toString();
    return `/kunden/${kunde}/geraete${qs ? `?${qs}` : ""}`;
  }
  function kundeGeraeteFilter(p) {
    const z = p.get("zustand");
    if (["problems", "offline", "critical", "warning"].includes(z)) return "probleme";
    if (["1"].includes(p.get("probleme")) || p.get("alarme") === "1" || p.get("neustart") === "1") return "probleme";
    const agent = p.get("agent");
    if (agent === "offline") return "probleme";
    if (agent === "mit" || agent === "online" || agent === "any") return "agent";
    if (agent === "ohne" || agent === "none") return "ohne";
    return "";
  }
  // Geräteseite (Ninja-Umbau Welle 1, 2026-09-30): Reiter und Unterpunkt stehen im Pfad
  // (#/kunden/:id/geraete/:dev/:reiter/:unter). Alte Links trugen den Reiter als ?tab= (Werkzeuge,
  // Inventar, Dokumentation, Richtlinie, Verlauf) — sie landen auf dem neuen Ort. [reiter, unter].
  const LEGACY_DEVICE_TABS = {
    ueberblick: ["", ""],
    werkzeuge: ["werkzeuge", ""],
    inventar: ["details", "hardware"],
    doku: ["doku", ""],
    richtlinie: ["einstellungen", "richtlinie"],
    verlauf: ["aktivitaeten", ""],
  };
  // Geräteschlüssel wie in der Route: Zahl = Doku-Gerät, agent-<id> = Agent ohne Gerät, r<id> =
  // Schrankgerät. a<id> (Kurzform, z. B. in Favoriten/Verlauf) ist nur ein Alias für agent-<id>.
  function deviceTarget(kunde, dev, q) {
    const p = new URLSearchParams(q || "");
    const [reiter, unter] = LEGACY_DEVICE_TABS[p.get("tab")] || ["", ""];
    p.delete("tab");
    return withQuery(`/kunden/${kunde}/geraete/${dev}${reiter ? `/${reiter}` : ""}${unter ? `/${unter}` : ""}`, p.toString());
  }
  const ACCESS_TABS = new Set(["access-credentials", "zugaenge", "providers"]);
  const RULES = [
    // Alias a<id> → agent-<id>, auch mit Reiter/Unterpunkt dahinter.
    [/^kunden\/(\d+)\/geraete\/a(\d+)((?:\/[a-z-]+){0,2})$/, (m, q) => (m[3]
      ? withQuery(`/kunden/${m[1]}/geraete/agent-${m[2]}${m[3]}`, q)
      : deviceTarget(m[1], `agent-${m[2]}`, q))],
    [/^kunden\/(\d+)\/geraete\/(\d+|agent-\d+)$/, (m, q) => (new URLSearchParams(q || "").has("tab") ? deviceTarget(m[1], m[2], q) : null)],
    // Welle 2: „Agent installieren" lebt in Kunde › RMM für diesen Kunden (Karte Installation); die
    // alte Dashboard-Adresse ?agent=1 springt dorthin. Ohne agent=1 bleibt #/kunden/:id unberührt.
    [/^kunden\/(\d+)$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      if (p.get("agent") !== "1") return null;
      p.delete("agent");
      return withQuery(`/kunden/${m[1]}/rmm`, p.toString(), { abschnitt: "installation" });
    }],
    // Agentenseite (…/agenten, …/verwaltung/kunde/:id/agenten): seit der Abschluss-Fixrunde (I1/D3)
    // liegen Agent-Aktionen auf der Geräteseite, Freigabe/Neuanmeldungen/Inventar als Hinweisleiste
    // über Kunde › Geräte — Ziel ist deshalb Geräte › Mit Agent (wie in Welle 1).
    [/^kunden\/(\d+)\/agenten$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q, { filter: "agent" })],
    // Abschluss-Fixrunde 2: die Umschaltung „Pflege" (?ansicht=pflege) gibt es nicht mehr — eine Liste.
    [/^kunden\/(\d+)\/geraete$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      if (p.get("ansicht") !== "pflege") return null;
      const open = p.get("open");
      p.delete("ansicht"); p.delete("open"); p.delete("neu");
      return withQuery(/^\d+$/.test(open || "") ? `/kunden/${m[1]}/geraete/${open}` : `/kunden/${m[1]}/geraete`, p.toString());
    }],
    [/^kunden\/(\d+)\/geraete-alle$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q)],
    [/^kunden\/(\d+)\/alerts$/, (m, q) => withQuery(`/kunden/${m[1]}/alarme`, q)],
    // Compliance-Bericht: seit Fix-Runde 1 unter Geräte (Reiter bleibt aktiv) — eine Adresse.
    [/^kunden\/(\d+)\/bericht$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete/bericht`, q)],
    // I6 (Fix-Runde 1): `open` sagt renderItDoku, welcher Abschnitt im Netzwerk-Reiter aufgeht.
    // `geraet` (Hervorhebung „Im Netzwerkplan zeigen") bleibt über den Spread der Query erhalten.
    [/^kunden\/(\d+)\/(vlans|verbindungen|netzwerkplan)$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, null, {
      tab: "netzwerk",
      open: { vlans: "vlan", verbindungen: "conn", netzwerkplan: "plan" }[m[2]],
      ...Object.fromEntries(new URLSearchParams(q || "")),
    })],
    // Die frühere Schränke-Seite lebt im Reiter „Standorte & Schränke“ (Durchklick 2026-09-30, K2).
    [/^kunden\/(\d+)\/schraenke$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, q, { tab: "racks" })],
    [/^kunden\/(\d+)\/(assets|dokumente)$/, (m, q) => withQuery(`/kunden/${m[1]}/it-doku`, q, { tab: m[2] })],
    // D2: der verdeckte IT-Doku-Reiter „Geräte" ist weg — Liste und Pflege liegen unter Kunde › Geräte
    // (?open=<id> → das Gerät). Andere IT-Doku-Reiter bleiben unberührt.
    [/^kunden\/(\d+)\/it-doku$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      // Design-Welle 5 (DK-09): Zugänge sind ein eigener Kundenreiter; jede alte Form des IT-Doku-Reiters führt dorthin
      // (access-credentials, zugaenge, providers; open=<id> öffnet den Datensatz).
      if (ACCESS_TABS.has(p.get("tab"))) {
        p.delete("tab");
        return withQuery(`/kunden/${m[1]}/zugaenge`, p.toString());
      }
      if (p.get("tab") !== "general-devices") return null;
      const open = p.get("open");
      return /^\d+$/.test(open || "") ? `/kunden/${m[1]}/geraete/${open}` : `/kunden/${m[1]}/geraete`;
    }],
    [/^kunden\/(\d+)\/(?:zugangsdaten|access-credentials)$/, (m, q) => withQuery(`/kunden/${m[1]}/zugaenge`, q)],
    // Geräteakte: g<id> = Geräteseite, r<id> = Schrankgerät ohne Doku-Datensatz (F1: jetzt ebenfalls
    // eine Zeile in Kunde › Geräte).
    [/^kunden\/(\d+)\/geraet\/g(\d+)$/, (m, q) => deviceTarget(m[1], m[2], q)],
    [/^kunden\/(\d+)\/geraet\/r(\d+)$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete/r${m[2]}`, q)],
    [/^rmm\/verwaltung\/kunde\/(\d+)\/agenten$/, (m, q) => withQuery(`/kunden/${m[1]}/geraete`, q, { filter: "agent" })],
    [/^rmm\/verwaltung\/kunde\/(\d+)$/, (m, q) => withQuery(`/kunden/${m[1]}/rmm`, q)],
    [/^rmm\/verwaltung$/, (m, q) => withQuery("/rmm/konfiguration", q)],
    // D1: Lagebild mit Kunde = die Geräte dieses Kunden → Kunde › Geräte (kein zweiter
    // kundengefilterter Ort). `liste=inventar` aus Welle 2 ist gegenstandslos (eine Liste).
    // Ninja-Umbau Welle 2: die Umschalter des Lagebilds haben eigene Adressen — ?ansicht=kunden →
    // #/rmm/kunden, ?ansicht=geraete → #/rmm/geraete (übrige Filter bleiben). Der Überblick (#/rmm) und die
    // Glocken-Links (?bedenkzeit=<id>) bleiben, wo sie sind.
    [/^rmm$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = kundeParam(p);
      if (kunde) return kundeGeraeteZiel(kunde, p);
      const ansicht = p.get("ansicht");
      if (ansicht === "kunden" || ansicht === "geraete") {
        p.delete("ansicht");
        p.delete("liste");
        return withQuery(ansicht === "kunden" ? "/rmm/kunden" : "/rmm/geraete", p.toString());
      }
      if (!p.has("liste") && !p.has("ansicht")) return null;
      p.delete("liste");
      p.delete("ansicht");
      return withQuery("/rmm", p.toString());
    }],
    // Alle Geräte (#/rmm/geraete) ist seit Welle 2 eine eigene Seite. Nur mit Kunde → Kunde › Geräte; ohne
    // Kunde bleibt die Adresse (Filter zustand=, typ=, agent= … liest die Tabelle selbst).
    [/^rmm\/geraete$/, (m, q) => {
      const kunde = kundeParam(new URLSearchParams(q || ""));
      return kunde ? kundeGeraeteZiel(kunde, new URLSearchParams(q || "")) : null;
    }],
    // „Alle Geräte" (device-file-ui.js) = #/rmm/geraete; alle Filter bleiben erhalten. Mit Kunde → Kunde ›
    // Geräte (Filter so nah wie möglich; die Adress-Suche `q` kennt die Kunden-Geräteliste nicht, Review Welle 2 M5).
    [/^geraete-alle$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = kundeParam(p);
      if (kunde) return kundeGeraeteZiel(kunde, p);
      return withQuery("/rmm/geraete", q);
    }],
    // D7: RMM › Alarme hat keine Kundenauswahl mehr — Alarme/Vorfälle eines Kunden = Kunde › Alarme.
    [/^rmm\/alarme$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = kundeParam(p);
      if (!kunde) return null;
      p.delete("kunde");
      return withQuery(`/kunden/${kunde}/alarme`, p.toString());
    }],
    [/^rmm\/vorfaelle$/, (m, q) => {
      const p = new URLSearchParams(q || "");
      const kunde = kundeParam(p);
      p.delete("kunde");
      return withQuery(kunde ? `/kunden/${kunde}/alarme` : "/rmm/alarme", p.toString(), { ansicht: "vorfaelle" });
    }],
    // Datenpflege aufgelöst (Vereinfachung Welle 2, Paket P): Fristen = Arbeitsliste #/fristen, Asset-Typen · Geräte-Vorlagen ·
    // Fristen-Erinnerungen = Dokumentations-Einstellungen #/einstellungen/…, Änderungsverlauf #/verlauf, Ausscheiden #/ausscheiden.
    // Papierkorb und Kundenstamm-Abgleich gehören customers (crossAppTarget unten).
    [/^(?:verwaltung|datenpflege)$/, (m, q) => withQuery("/einstellungen", q)],
    [/^(?:verwaltung|datenpflege)\/asset-typen$/, (m, q) => withQuery("/einstellungen/asset-typen", q)],
    [/^(?:verwaltung|datenpflege)\/ausscheiden$/, (m, q) => withQuery("/ausscheiden", q)],
    [/^verwaltung\/fristen-erinnerungen$/, (m, q) => withQuery("/einstellungen/fristen", q)],
    [/^datenpflege\/fristen$/, (m, q) => (new URLSearchParams(q || "").get("einstellungen") === "1" ? "/einstellungen/fristen" : withQuery("/fristen", q))],
    [/^ablauf$/, (m, q) => withQuery("/fristen", q)],
    [/^lizenzen-ablauf$/, (m, q) => withQuery("/fristen", q, { tage: "60", art: "license" })],
    [/^(?:datenpflege\/)?vorlagen$/, (m, q) => withQuery("/einstellungen/vorlagen", q)],
    [/^datenpflege\/verlauf(?:\/(.+))?$/, (m, q) => withQuery(`/verlauf${m[1] ? `/${m[1]}` : ""}`, q)],
    // Live-Check N3: Alarme ohne Kunde = RMM › Alarme; die IT-Doku-Listen gab es nur je Kunde —
    // ohne Kunde bleibt nur die Kundenliste (statt „Seite nicht gefunden").
    [/^alerts$/, (m, q) => withQuery("/rmm/alarme", q)],
    [/^(vlans|verbindungen|netzwerkplan|assets|dokumente|schraenke)$/, () => "/kunden"],
  ];
  // Live-Check N3: die App routet über den Hash. Ein alter Link als echter Pfad
  // (https://doku…/kunden/7/vlans, /geraete-alle) bekommt vom Server index.html (SPA-Auffangpfad),
  // route() las aber nur den (leeren) Hash und zeigte die Kundenliste. pathToHash macht aus dem Pfad
  // den Hash, den legacyRedirect/route() danach wie gewohnt auflösen. null = nichts zu tun.
  function pathToHash(pathname, hash) {
    if (hash && hash !== "#") return null;
    const p = String(pathname || "").replace(/\/+$/, "");
    if (!p || p === "/index.html") return null;
    return `#${p.startsWith("/") ? p : `/${p}`}`;
  }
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
  // Seiten, die in eine andere App gezogen sind: Kunden-Papierkorb und Kundenstamm-Abgleich gehören customers
  // (Vereinfachung Welle 2, Paket P). { app, hash } oder null; die App löst den Host über stack.url(app) auf.
  function crossAppTarget(hash) {
    const raw = String(hash || "").replace(/^#?\/?/, "");
    const [path, q] = raw.split("?");
    const m = /^(?:verwaltung|datenpflege)\/(papierkorb|abgleich)$/.exec(path);
    if (!m) return null;
    return { app: "customers", hash: `/${m[1]}${q ? `?${q}` : ""}` };
  }
  // Fix-Runde 1 (C1): welcher Kunde (falls einer) zu einem Hash gehört — reine Hilfsfunktion für
  // den MutationObserver von withCustomerTabs (customer-tabs-ui.js), der seinen Kopf/seine Reiter
  // nur einsetzen darf, solange der aktuelle Hash noch zu genau diesem Kunden gehört.
  function customerIdFromHash(hash) {
    const raw = String(hash || "").replace(/^#?\/?/, "");
    const m = /^kunden\/(\d+)(?:\/|$)/.exec(raw);
    return m ? m[1] : null;
  }
  // Titel der RMM-Ansichten für die Sperrseite ohne RMM-Recht (Abnahme Welle 2, H6): die Route prüft das Recht
  // VOR dem Laden der Ansicht, damit weder Anfragen (403 in der Konsole) noch Reiter- oder Navigationsgerüst
  // entstehen. Schlüssel = zweites Adresssegment unter #/rmm.
  const RMM_LOCK_TITLES = {
    "": "RMM-Lagebild", kunden: "Kunden mit Agent", geraete: "Geräte", patching: "Patching", programme: "Software", aktivitaeten: "Aktivitäten",
    alarme: "Alarme", vorfaelle: "Vorfälle", konfiguration: "RMM-Einstellungen", richtlinien: "Richtlinien", checks: "Checks",
    benachrichtigungen: "Benachrichtigungen", wartung: "Wartungsfenster", software: "Softwarekatalog", updates: "Windows Update",
    skripte: "Skriptbibliothek", jobs: "Jobs", automatik: "Automatik", agenten: "Agent-Freigaben", "agent-versionen": "Agent-Versionen",
    gruppen: "Dynamische Gruppen", flags: "Funktionsschalter und Notaus", monatsberichte: "Monatsberichte", abgleich: "Agent-Zuordnung",
    signierschluessel: "Signierschlüssel",
  };
  // parts: die Segmente der Adresse ohne Query (["rmm", "alarme"], ["kunden", "33", "rmm"]). Liefert den Titel der Ansicht,
  // wenn sie das Recht rmm.view verlangt (jede Adresse unter #/rmm und die Kundenreiter mit perm rmm.view), sonst null.
  function rmmLockTitle(parts) {
    const p = Array.isArray(parts) ? parts : [];
    if (p[0] === "rmm") return RMM_LOCK_TITLES[p[1] || ""] || "RMM";
    if (p[0] === "kunden" && /^\d+$/.test(p[1] || "") && p.length === 3) {
      const page = CUSTOMER_PAGES.find((t) => t.key === p[2] && t.perm === "rmm.view");
      return page ? page.label : null;
    }
    return null;
  }
  // Kunden-Starter (Welle 3): EINE Adresse #/kunde-einrichten, mit Entwurf #/kunde-einrichten/<id>.
  // parts = Segmente ohne Query. Liefert { draftId } (null = neuer Einstieg) oder null, wenn die Adresse
  // keine Starter-Adresse ist (auch bei kaputter ID).
  function starterRoute(parts) {
    const p = Array.isArray(parts) ? parts : [];
    if (p[0] !== "kunde-einrichten" || p.length > 2) return null;
    if (p.length === 1) return { draftId: null };
    return /^[1-9]\d{0,9}$/.test(p[1]) ? { draftId: Number(p[1]) } : null;
  }
  const starterHref = (draftId, query) => `#/kunde-einrichten${draftId ? `/${draftId}` : ""}${query ? `?${query}` : ""}`;
  const api = { starterRoute, starterHref, CUSTOMER_TABS, CUSTOMER_PAGES, IT_DOKU_SECTIONS, LEGACY_DEVICE_TABS, customerTabHref, itDokuTab, visibleCustomerTabs, groupCustomerTabs, tabUnitKey, TAB_DROP_ORDER, legacyRedirect, crossAppTarget, customerIdFromHash, pathToHash, rmmLockTitle };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuNav = api;
})(typeof window !== "undefined" ? window : globalThis);
