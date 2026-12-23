// device-page-ui.js — eigene Geräteseite (Ninja-Umbau Welle 1, Paket B, 2026-09-30).
//
// #/kunden/:id/geraete/:dev[/:reiter[/:unter]] — volle Breite statt „Liste links, Gerät rechts".
// :dev = Zahl (Doku-Gerät) oder agent-<id> (Agent ohne Doku-Gerät; die Kurzform a<id> leitet
// nav-map.js um); r<id> (Schrankgerät ohne Doku-
// Datensatz) bleibt im Kundenrahmen (renderRackDevicePage unten). Aufbau wie im abgenommenen
// Entwurf: Kopf (.view-header.page-head) mit Pfad, Name mit Zustandsstreifen, Stern, Schnell-
// symbolen, Statuszeile, „Ticket anlegen" und „Aktionen"; darunter neun Reiter, deren Inhalt die
// vorhandenen Bausteine sind (Werkzeuge aus RMM_TOOLS, Richtlinie, Agent-Block, Dokumentation,
// Leistungsverlauf …). Reiter und Unterpunkt stehen in der Adresse.
//
// Klassisches Skript nach app.js und den rmm-*-ui.js (api, escapeHtml, can, meState, RMM_TOOLS,
// alertRowHtml, mountDevice…); aufgerufen wird erst aus route(). Der reine Teil (Reiter und
// Unterpunkte je Gerät, Zustand, Symbolwahl, Verlaufslinie) ist ohne DOM getestet
// (doku/device-page.test.js).
"use strict";

(function (root) {
  // Unterpunkte. `need`: device = nur Doku-Geräte, agent = nur mit Agent, rmm = Recht rmm.view,
  // software = Recht rmm.software.read, hyperv = Gerät ist Hyper-V-Host. Messwerte und Alarme sind
  // RMM-Angaben (rmm.view): Laufwerke und Alarme fehlen ohne das Recht ganz, statt leer zu erscheinen.
  const DETAIL_SUBS = [
    { key: "leistung", label: "Prozessor und Speicher", group: "Hardware", need: ["device", "agent", "rmm"] },
    { key: "laufwerke", label: "Laufwerke", group: "Hardware", need: ["rmm"] },
    { key: "netzwerk", label: "Netzwerkadapter", group: "Hardware", need: [] },
    { key: "hardware", label: "Hardware und BIOS", group: "Hardware", need: [] },
    { key: "benutzer", label: "Benutzer und Anmeldungen", group: "System", need: ["agent", "rmm"] },
    // Agent 2.9 (Inventar-Tiefe, hardware-ui.js): Edition, Laufzeiten, Office, Browser, Store-Apps — RMM-Angaben.
    { key: "system", label: "Betriebssystem und Software", group: "System", need: ["agent", "rmm"] },
    { key: "virenschutz", label: "Virenschutz", group: "System", need: ["device", "agent", "rmm"] },
    { key: "datensicherung", label: "Datensicherung", group: "System", need: ["device", "agent", "rmm"] },
    { key: "schwachstellen", label: "Schwachstellen", group: "System", need: ["device", "agent", "software"] },
    { key: "hyper-v", label: "Hyper-V", group: "System", need: ["agent", "rmm", "hyperv"] },
  ];
  const PATCH_SUBS = [
    { key: "windows-updates", label: "Windows-Updates", need: [] },
    { key: "software-updates", label: "Software-Updates (WinGet)", need: [] },
  ];
  // Werkzeuge = die übrigen RMM_TOOLS (Schlüssel wie dort). Hardware/Benutzer/Netzwerk stehen unter
  // Details, Windows Update unter Patching, Software im eigenen Reiter.
  const TOOL_SUBS = [
    { key: "fernsteuerung", label: "Fernsteuerung", group: "Zugriff" },
    { key: "terminal", label: "Terminal", group: "Zugriff" },
    { key: "dateien", label: "Dateien", group: "Zugriff" },
    { key: "registry", label: "Registry", group: "Zugriff" },
    { key: "schluessel", label: "Schlüssel (BitLocker, LAPS)", group: "Zugriff" },
    { key: "lokale-benutzer", label: "Lokale Benutzer", group: "Zugriff" },
    { key: "prozesse", label: "Prozesse", group: "System" },
    { key: "dienste", label: "Dienste", group: "System" },
    { key: "ereignisse", label: "Ereignisse", group: "System" },
    { key: "aufgaben", label: "Geplante Aufgaben", group: "System" },
    { key: "zertifikate", label: "Zertifikate", group: "System" },
    { key: "netzdiagnose", label: "DNS & Traceroute", group: "System" },
    { key: "skripte", label: "Skripte", group: "Automatisierung" },
    { key: "befehl", label: "Befehl", group: "Automatisierung" },
  ];
  const SETTINGS_SUBS = [
    { key: "allgemein", label: "Allgemein", need: ["device"] },
    { key: "richtlinie", label: "Richtlinie", need: ["device", "rmm"] },
    { key: "agent", label: "Agent", need: ["agent", "rmm"] },
    { key: "wartung", label: "Wartung", need: ["device", "rmm"] },
  ];
  const TABS = [
    { key: "ueberblick", label: "Überblick", need: [] },
    { key: "details", label: "Details", need: [], subs: DETAIL_SUBS },
    { key: "patching", label: "Patching", need: ["agent", "rmm"], subs: PATCH_SUBS, menu: true },
    { key: "software", label: "Software", need: ["agent", "software"] },
    { key: "werkzeuge", label: "Werkzeuge", need: ["agent", "tools"], subs: "tools", menu: true },
    // any: eins davon genügt. Ohne Agent gibt es Alarme nur, wenn welche offen sind (SNMP, Datensicherung per Mail).
    { key: "alarme", label: "Alarme", need: ["device", "rmm"], any: ["agent", "alerts"], count: "alerts" },
    { key: "aktivitaeten", label: "Aktivitäten", need: ["device"] },
    // Ohne Agent steht die Dokumentation gleich im Überblick (dpRenderDocuOverview); der Reiter wäre dieselbe Seite noch einmal.
    { key: "doku", label: "Dokumentation", need: ["device", "agent"] },
    { key: "einstellungen", label: "Einstellungen", need: [], subs: SETTINGS_SUBS },
  ];
  const DEFAULT_SUB = { werkzeuge: "dienste" };

  const has = (c, need) => (need || []).every((n) => (n === "tools" ? (c.tools || []).length > 0 : Boolean(c[n])));

  // c: { device, agent, rmm, software, hyperv, tools: [Werkzeugschlüssel mit Recht], alerts }
  function subsFor(tab, c) {
    if (!tab.subs) return [];
    if (tab.subs === "tools") return TOOL_SUBS.filter((s) => (c.tools || []).includes(s.key));
    return tab.subs.filter((s) => has(c, s.need));
  }
  function tabsFor(c) {
    const shown = (t) => has(c, t.need) && (!t.any || t.any.some((k) => c[k])) && (!t.subs || subsFor(t, c).length > 0);
    return TABS.filter(shown).map((t) => ({
      key: t.key, label: t.label, menu: Boolean(t.menu),
      count: t.count === "alerts" ? Number(c.alerts) || 0 : null,
      subs: subsFor(t, c),
    }));
  }
  // Welcher Reiter/Unterpunkt gilt? Unbekanntes fällt auf den Überblick bzw. den ersten Unterpunkt
  // zurück; valid=false heißt, die Adresse sollte ersetzt werden (Lesezeichen auf einen Reiter, den
  // es für dieses Gerät oder ohne das Recht nicht gibt).
  function resolve(tabKey, subKey, c) {
    const tabs = tabsFor(c);
    const tab = tabs.find((t) => t.key === tabKey) || tabs[0];
    let sub = "";
    if (tab.subs.length) {
      const pick = tab.subs.find((s) => s.key === subKey);
      const pref = DEFAULT_SUB[tab.key];
      sub = pick ? pick.key : tab.subs.some((s) => s.key === pref) ? pref : tab.subs[0].key;
    }
    const valid = tab.key === (tabKey || "ueberblick") && (!subKey || sub === subKey);
    return { tab: tab.key, sub, tabs, valid };
  }
  function pageHref(customerId, dev, tab, sub) {
    const t = tab && tab !== "ueberblick" ? `/${tab}` : "";
    return `#/kunden/${customerId}/geraete/${dev}${t}${t && sub ? `/${sub}` : ""}`;
  }

  // Symbol nach Gerätetyp (Freitext) bzw. Betriebssystem.
  function kindOf(type, os) {
    const t = String(type || "").toLowerCase();
    const o = String(os || "").toLowerCase();
    if (/notebook|laptop|ultrabook/.test(t)) return "notebook";
    if (/server|nas|hyper-?v|host|domänencontroller|\bdc\b|san\b/.test(t)) return "server";
    if (/drucker|printer|mfp|multifunktion|scanner|plotter/.test(t)) return "printer";
    if (/switch|router|firewall|access ?point|\bap\b|wlan|gateway|modem|netzwerk/.test(t)) return "network";
    if (/usv|\bups\b/.test(t)) return "ups";
    if (/telefon|handy|smartphone|tablet|ipad|iphone|mobil/.test(t)) return "mobile";
    if (/pc|desktop|workstation|client|rechner|thin|arbeitsplatz|computer/.test(t)) return "pc";
    if (/server/.test(o)) return "server";
    if (/windows|macos|linux|ubuntu/.test(o)) return "pc";
    return "device";
  }

  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  // Zustand für Streifen und Statuszeile (Zeichen + Wort, nie nur Farbe). fleet = Zeile aus dem
  // Lagebild (lib/rmm-fleet.js), contact = online|stale|never|offline aus dem Agenten.
  // rmm === false (Aufrufer ohne rmm.view): die Liste kennt weder Agent noch Alarme – kein „ohne Agent“, das nur das fehlende
  // Recht verdeckt, sondern neutral der Grund (wie der Kopf der Geräteseite, Review Welle I).
  function healthOf({ hasAgent, pending, fleet, contact, worstAlert, rmm }) {
    if (rmm === false) return { st: "st-none", sign: "–", word: "nur mit RMM-Recht" };
    if (!hasAgent) return { st: "st-none", sign: "–", word: "ohne Agent" };
    if (pending) return { st: "st-warn", sign: "!", word: "wartet auf Freigabe" };
    if (fleet && fleet.state) {
      const issues = Array.isArray(fleet.issues) ? fleet.issues : [];
      const first = (level) => (issues.find((i) => i.level === level) || issues[0] || {}).text;
      // Offline: das Wort genügt — seit wann, steht in der Spalte/Zeile „Verbindung" daneben.
      if (fleet.state === "offline") return { st: "st-off", sign: "○", word: /noch nie/.test(first("critical") || "") ? "Noch nie gemeldet" : "Offline" };
      if (fleet.state === "critical") return { st: "st-crit", sign: "✕", word: cap(first("critical")) || "Kritisch" };
      if (fleet.state === "warning") return { st: "st-warn", sign: "!", word: cap(first("warning")) || "Warnung" };
      return { st: "st-ok", sign: "✓", word: "In Ordnung" };
    }
    if (contact === "never" || contact === "offline") return { st: "st-off", sign: "○", word: contact === "never" ? "Noch nie gemeldet" : "Offline" };
    if (worstAlert === "critical" || worstAlert === "error") return { st: "st-crit", sign: "✕", word: "Alarm offen" };
    if (worstAlert === "warning") return { st: "st-warn", sign: "!", word: "Alarm offen" };
    if (contact === "stale") return { st: "st-warn", sign: "!", word: "Kontakt unregelmäßig" };
    return { st: "st-ok", sign: "✓", word: "In Ordnung" };
  }

  // Verlaufslinie für die Leistungskarten: Werte 0–100 → Pfade in einem w×h-Feld. null ohne Werte.
  function sparkPath(values, w = 200, h = 40) {
    const vals = (values || []).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
    if (!vals.length) return null;
    const base = h - 2;
    const pts = vals.map((v, i) => [vals.length === 1 ? w : (i / (vals.length - 1)) * w, base - (Math.max(0, Math.min(100, v)) / 100) * (h - 4)]);
    if (pts.length === 1) pts.unshift([0, pts[0][1]]);
    const line = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    return { line, area: `0,${base} ${line} ${w},${base}`, base };
  }

  // „heute 14:12", „gestern 17:05", sonst „28.09.2026, 20:14" (Glossar: Datum mit Zeit).
  function feedTime(iso, now = new Date()) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return `heute ${hm}`;
    if (diff === 1) return `gestern ${hm}`;
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${hm}`;
  }

  // Scrollposition beim Öffnen (Review B, M1): ein anderer Ort unter Kunde › Geräte (anderes Gerät,
  // Tabelle → Gerät, Gerät → Tabelle) beginnt oben — außer Zurück/Vorwärts bringt eine gemerkte
  // Position mit. prev: Ort der vorigen Geräte-Route (null beim ersten Aufruf); savedY: die im
  // Verlaufseintrag gemerkte Position (history.state.stackScroll, shared/scroll-memory.js).
  function startsOnTop(prev, next, savedY) {
    if (prev == null || prev === next) return false;
    return !(typeof savedY === "number" && Number.isFinite(savedY) && savedY >= 0);
  }

  // Text der Verbindung neben dem Zustandswort, ohne es zu wiederholen (Live-Check B15): gleiches Wort
  // → weglassen; „Offline" + „Offline seit 4 Tagen" → „seit 4 Tagen".
  function contactText(word, label) {
    const w = String(word || "").trim().toLowerCase();
    const l = String(label || "").trim();
    if (!l || l.toLowerCase() === w) return "";
    if (w === "offline" && /^offline\s+/i.test(l)) return l.replace(/^offline\s+/i, "");
    return l;
  }

  // Warum Werkzeuge, Windows-Updates und Software eines Agenten nicht zur Verfügung stehen (Abnahme Welle 2, H5). Der wichtigere
  // Grund zuerst: „wartet auf Freigabe" — er lässt sich mit einem Klick beheben und gilt vor allem anderen; dahinter, dass der
  // Agent nur als geplante Aufgabe läuft (Dienst erst ab Version 2.0). null = nichts steht im Weg.
  function toolBlock(agent) {
    if (!agent) return null;
    const pending = Boolean(agent.approval_pending_at);
    const taskOnly = !agent.service_mode;
    if (!pending && !taskOnly) return null;
    return {
      pending,
      taskOnly,
      reason: pending ? "Der Agent wartet auf Freigabe." : "Der Agent läuft nur als geplante Aufgabe (Dienst ab Version 2.0).",
    };
  }

  const api = { TABS, DETAIL_SUBS, PATCH_SUBS, TOOL_SUBS, SETTINGS_SUBS, tabsFor, subsFor, resolve, pageHref, kindOf, healthOf, sparkPath, feedTime, startsOnTop, contactText, toolBlock };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuDevicePage = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Oberfläche (nur im Browser)
// ================================================================================================

// Inline-SVG im Strichstil der übrigen Symbole (keine Emojis, Hausregel 21).
const DP_ICON_PATHS = {
  server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  notebook: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>',
  printer: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="1.5"/><path d="M7 14h10v7H7z"/>',
  network: '<rect x="2" y="8" width="20" height="8" rx="1.5"/><path d="M6 12h.01M10 12h.01M14 12h.01M18 12h.01"/>',
  ups: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M12.5 7l-2.5 5h4l-2.5 5"/>',
  mobile: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  device: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 9h6v6H9z"/>',
  agent: '<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  rack: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M5 9h14M5 15h14"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"/>',
  remote: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4M10 7.5l5 2.5-2.2.8-.8 2.2z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5 3.5-5 3.5z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  power: '<path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  ticket: '<path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M13 5v12" stroke-dasharray="2 2"/>',
};
function dpIcon(name, size = 16) {
  return stackIcon.svg(DP_ICON_PATHS[name] || DP_ICON_PATHS.device, size);
}
const DP_KIND_LABEL = { server: "Server", pc: "PC", notebook: "Notebook", printer: "Drucker", network: "Netzwerkgerät", ups: "USV", mobile: "Mobilgerät", device: "Gerät" };

// Zustand der geöffneten Seite: ein Reiterwechsel (andere Adresse, dasselbe Gerät) zeichnet aus
// diesen Daten neu, statt alles erneut zu laden. Nach einer Aktion setzt dpReload() stale.
let dpCurrent = null;
const DP_FRESH_MS = 60000;

function dpReload() {
  if (dpCurrent) dpCurrent.stale = true;
  route();
}
// Nach einer Aktion, die den Stand ändert, ohne dass die Seite gleich neu zeichnet: der nächste
// Reiterwechsel lädt frisch (Review B, L2).
function dpMarkStale() {
  if (dpCurrent) dpCurrent.stale = true;
}

// Routenstand (Review B, M2): jeder Routenwechsel zählt customerTabsGeneration hoch
// (resetCustomerTabs in routeAfterCustomer, customer-tabs-ui.js). Wer lädt, merkt sich den Stand
// vorher und zeichnet danach nur, wenn keine neuere Route dazwischenkam — sonst setzt eine späte
// Antwort (Gerät B antwortet nach „Zurück“ zu A) Kopf, Aktionen und Cache von B unter die Adresse von A.
function dpRouteToken() {
  return typeof customerTabsGeneration === "number" ? customerTabsGeneration : 0;
}
function dpRouteMoved(token) {
  return dpRouteToken() !== token;
}

// Scrollposition (Review B, M1): shared/scroll-memory.js hält die Position innerhalb einer Ansicht —
// bei Kundenadressen heißt das Kunde + Reiter, also Tabelle und jede Geräteseite zusammen. Ein
// anderes Gerät und der Wechsel Tabelle ↔ Gerät sind aber neue Seiten: oben beginnen, damit Kopf und
// Reiter zu sehen sind. Reiterwechsel desselben Geräts und Zurück/Vorwärts mit gemerkter Position
// bleiben scroll-memory überlassen.
let dpPlace = null;
function dpEnterPlace(place) {
  const prev = dpPlace;
  dpPlace = place;
  const st = history.state;
  if (!window.dokuDevicePage.startsOnTop(prev, place, st && st.stackScroll)) return;
  if (window.stackScroll) window.stackScroll.settled();   // gehaltene Position freigeben …
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  window.dispatchEvent(new Event("scroll"));              // … und die neue sofort melden
}

async function renderDevicePage(customerId, dev, tabKey, subKey) {
  const key = `${customerId}:${dev}`;
  dpEnterPlace(key);
  const reuse = dpCurrent && dpCurrent.key === key && !dpCurrent.stale && Date.now() - dpCurrent.loadedAt < DP_FRESH_MS
    && document.getElementById("dp-body");
  if (!reuse) {
    const token = dpRouteToken();
    view.innerHTML = loadingHtml("Lädt Gerät …");
    const agentKey = /^agent-(\d+)$/.exec(String(dev));
    const ctx = agentKey ? await dpLoadAgent(customerId, agentKey[1], token) : await dpLoadDevice(customerId, dev, token);
    // Umgeleitet, Leerzustand gezeichnet oder inzwischen woanders: nichts zeichnen, nichts merken.
    if (!ctx || dpRouteMoved(token)) return;
    ctx.key = key;
    dpCurrent = ctx;
  }
  dpDraw(dpCurrent, tabKey || "", subKey || "");
}

// Gerät im Papierkorb, gelöscht oder unbekannt: sauberer Leerzustand mit Weg zurück.
async function dpNotFound(customerId, title, text, token) {
  const customer = await api(`/api/customers/${customerId}`).then((r) => r.customer).catch(() => null);
  if (token !== undefined && dpRouteMoved(token)) return;
  setHeaderPath(...(customer ? [[customer.name, `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete`]] : [["Kunden", "#/kunden"]]), title);
  if (customer) setShellCustomer(customer);
  view.innerHTML = `
    ${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], ...(customer ? [[customer.name, `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete`]] : []), title], title })}
    <div class="empty-state" id="route-error-state" data-status="404">
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(text)}</p>
      ${customer ? `<a class="btn btn-primary" href="#/kunden/${escapeHtml(customerId)}/geraete">Zur Geräteliste</a>` : `<a class="btn btn-primary" href="#/kunden">Zur Kundenliste</a>`}
    </div>`;
}

async function dpLoadDevice(customerId, dev, token) {
  if (!/^\d+$/.test(String(dev))) {
    await dpNotFound(customerId, "Gerät nicht gefunden", "Diese Adresse nennt kein Gerät.", token);
    return null;
  }
  let data;
  try {
    data = await api(`/api/general-devices/${dev}/detail`);
  } catch (err) {
    if (dpRouteMoved(token)) return null;
    if (err.status !== 404) throw err;
    // Alter Link auf ein zusammengeführtes Gerät (device_key_aliases, Migration 034): zum behaltenen.
    const resolved = await api(`/api/customers/${customerId}/device-file/g${encodeURIComponent(dev)}/resolve`).catch(() => null);
    if (dpRouteMoved(token)) return null;
    const m = resolved && /^g(\d+)$/.exec(String(resolved.key || ""));
    if (m && m[1] !== String(dev)) { window.location.replace(`#/kunden/${customerId}/geraete/${m[1]}`); return null; }
    await dpNotFound(customerId, "Gerät nicht gefunden", "Es wurde gelöscht, liegt im Papierkorb oder wurde mit einem anderen Gerät zusammengeführt.", token);
    return null;
  }
  if (dpRouteMoved(token)) return null;
  // Messwerte (Prozessor, Speicher, Laufwerke, Defender, Firewall, BitLocker), offene Alarme, der Agent im Kopf (Name,
  // Version, Kontakt) und sein Live-Inventar sind RMM-Angaben: der Server liefert sie ohne rmm.view nicht
  // (lib/device-detail-routes.js). Die Seite übernimmt sie dann auch nie — selbst wenn ein Server sie noch mitschickte —,
  // damit nirgends ein „Noch keine Messwerte“, „Keine offenen Alarme“ oder „ohne Agent“ steht, das nur das fehlende
  // Recht verdeckt. Die Vorschläge zur Datenpflege bleiben (Review Welle I).
  if (!can("rmm.view")) data = { ...data, metrics: null, alerts: [], agent: null, liveInventory: null };
  const device = data.device;
  // Ein Gerät eines anderen Kunden gehört in dessen Pfad (alte oder falsch gebaute Links).
  if (String(device.customer_id) !== String(customerId)) {
    window.location.replace(`#/kunden/${device.customer_id}/geraete/${device.id}`);
    return null;
  }
  const rmm = can("rmm.view");
  const agentId = data.agent ? data.agent.id : null;
  // Alle RMM-Abrufe hängen an rmm.view (die Routen verlangen es): ohne das Recht kein Aufruf, also
  // auch keine 403 in Konsole und Netzwerk. Lagebild-Zeile gezielt nach ID (Review B, L5: die Suche
  // nach dem Namen traf auch Kunde/Standort/Betriebssystem); pageSize=500 hält es mit einem Server,
  // der `device` noch nicht kennt, beim Suchen in der ganzen Liste.
  const [customer, agentsRes, fleetRes, quick, incident, maint] = await Promise.all([
    api(`/api/customers/${customerId}`).then((r) => r.customer),
    rmm ? api(`/api/customers/${customerId}/agents`).catch(() => null) : null,
    rmm && agentId ? api(`/api/rmm/fleet?customer=${customerId}&device=${device.id}&pageSize=500`).catch(() => null) : null,
    rmm && agentId ? api(`/api/agents/${agentId}/quick-actions`).catch(() => null) : null,
    rmm ? api(`/api/devices/${device.id}/incident`).catch(() => null) : null,
    rmm ? api(`/api/rmm/maintenance?device_id=${device.id}`).catch(() => null) : null,
  ]);
  const agents = ((agentsRes && agentsRes.items) || []).filter((a) => a.general_device_id === device.id && a.status !== "revoked");
  // Werkzeuge brauchen den Agenten wie die Detail-Abfrage ihn liefert; Freigabe, Features und
  // offene Befehle kommen aus der Agentenliste des Kunden dazu.
  const agent = data.agent ? { ...(agents.find((a) => a.id === data.agent.id) || {}), ...data.agent } : null;
  return {
    kind: "device", customerId: String(customerId), dev: String(device.id), customer, data, device, agent, agents,
    fleet: fleetRes && fleetRes.items ? fleetRes.items.find((i) => i.id === device.id) || null : null,
    quick: quick ? quick.items || [] : null, incident, maint: maint ? maint.items || [] : [], rmm,
    loadedAt: Date.now(), stale: false,
  };
}

async function dpLoadAgent(customerId, agentId, token) {
  // Agenten ohne Gerät kennt nur, wer RMM sehen darf (die Agentenliste verlangt rmm.view).
  if (!can("rmm.view")) {
    await dpNotFound(customerId, "Agent nicht gefunden", "Agenten ohne Doku-Gerät sieht nur, wer das RMM sehen darf.", token);
    return null;
  }
  const [customer, agentsRes, devicesRes] = await Promise.all([
    api(`/api/customers/${customerId}`).then((r) => r.customer),
    api(`/api/customers/${customerId}/agents`),
    api(`/api/customers/${customerId}/devices-overview?limit=500`).catch(() => ({ items: [] })),
  ]);
  if (dpRouteMoved(token)) return null;
  const agent = (agentsRes.items || []).find((a) => String(a.id) === String(agentId));
  if (!agent) {
    await dpNotFound(customerId, "Agent nicht gefunden", "Er wurde vielleicht inzwischen verknüpft, gesperrt oder entfernt.", token);
    return null;
  }
  // Inzwischen verknüpft: die Seite des Geräts.
  if (agent.general_device_id) { window.location.replace(`#/kunden/${customerId}/geraete/${agent.general_device_id}`); return null; }
  const quick = await api(`/api/agents/${agent.id}/quick-actions`).catch(() => null);
  return {
    kind: "agent", customerId: String(customerId), dev: `agent-${agent.id}`, customer, data: null, device: null, agent, agents: [agent],
    devices: devicesRes.items || [], fleet: null, quick: quick ? quick.items || [] : null, incident: null, maint: [], rmm: true,
    loadedAt: Date.now(), stale: false,
  };
}

// Fähigkeiten dieses Geräts und dieser Person — Grundlage für Reiter und Unterpunkte.
function dpCaps(ctx) {
  const agent = ctx.agent;
  const metrics = ctx.data && ctx.data.metrics;
  const inv = ctx.data && ctx.data.liveInventory;
  const roles = inv && inv.server && Array.isArray(inv.server.roles) ? inv.server.roles.join(" ") : "";
  return {
    device: ctx.kind === "device",
    agent: Boolean(agent),
    rmm: ctx.rmm,
    software: Boolean(agent) && can("rmm.software.read"),
    hyperv: Boolean((metrics && Array.isArray(metrics.vms)) || (inv && inv.n_vms > 0) || /hyper-?v/i.test(roles)),
    tools: agent && typeof RMM_TOOLS !== "undefined"
      ? window.dokuDevicePage.TOOL_SUBS.map((s) => s.key)
        .filter((k) => RMM_TOOLS.some((t) => t.key === k && can(t.perm)) && (k !== "fernsteuerung" || can("rmm.remote.desktop")))
      : [],
    alerts: ctx.data ? (ctx.data.alerts || []).length : 0,
  };
}

function dpName(ctx) {
  return ctx.kind === "device" ? ctx.device.name || "(ohne Namen)" : ctx.agent.hostname || `Agent #${ctx.agent.id}`;
}
function dpHref(ctx, tab, sub) {
  return window.dokuDevicePage.pageHref(ctx.customerId, ctx.dev, tab, sub);
}

function dpContact(agent) {
  if (!agent) return null;
  const c = agentContact(agent);
  return c.dot === "st-ok" ? "online" : c.dot === "is-stale" ? "stale" : /noch nie/.test(c.label) ? "never" : "offline";
}
function dpHealth(ctx) {
  // Ohne rmm.view kennt die Seite weder Agent noch Alarme: kein Zustand und kein „ohne Agent“, das nur das fehlende Recht
  // verdeckt, sondern neutral der Grund (Review Welle I; Wortlaut wie die Sperrseiten: Recht „RMM ansehen“).
  if (ctx.kind === "device" && !ctx.rmm) return { st: "st-none", sign: "–", word: "Zustand nur mit RMM-Recht" };
  const alerts = ctx.data ? ctx.data.alerts || [] : [];
  const rank = { critical: 0, error: 1, warning: 2, info: 3 };
  const worst = alerts.filter((a) => a.status !== "suppressed").map((a) => a.severity).sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9))[0] || null;
  return window.dokuDevicePage.healthOf({
    hasAgent: Boolean(ctx.agent), pending: Boolean(ctx.agent && ctx.agent.approval_pending_at),
    fleet: ctx.fleet, contact: dpContact(ctx.agent), worstAlert: worst,
  });
}

function dpDraw(ctx, tabKey, subKey) {
  const P = window.dokuDevicePage;
  const c = dpCaps(ctx);
  const r = P.resolve(tabKey, subKey, c);
  if (!r.valid && (tabKey || subKey)) history.replaceState(null, "", dpHref(ctx, r.tab, subKey && r.sub !== subKey ? "" : r.sub));
  // Fokus nach einem Reiter- oder Unterpunktwechsel wieder auf den gewählten Eintrag.
  const refocus = document.activeElement && document.activeElement.closest ? (document.activeElement.closest(".dp-tabs") ? "tab" : document.activeElement.closest(".side-nav") ? "sub" : "") : "";
  const name = dpName(ctx);
  // Assistent (shared/assistant-widget.js): das geöffnete Gerät mitgeben, damit „Lege ein Ticket zu diesem
  // Gerät an“ den Schlüssel kennt. Der Server prüft, ob das Gerät zum Kunden gehört.
  if (ctx.kind === "device") {
    window.opsAssistantContext = { ...(window.opsAssistantContext || {}), customerId: Number(ctx.customerId), device: { key: `g${ctx.device.id}`, name } };
  }
  const tab = r.tabs.find((t) => t.key === r.tab);
  const sub = tab.subs.find((s) => s.key === r.sub);
  // Kopfleiste kurz halten (der volle Pfad steht im Seitenkopf) — auf dem Handy bricht sie sonst mehrfach um.
  setHeaderPath([ctx.customer.name, `#/kunden/${ctx.customerId}/geraete`], name);
  setShellCustomer(ctx.customer);
  view.innerHTML = `
    ${dpHeadHtml(ctx, tab, sub)}
    ${dpTabsHtml(ctx, r)}
    <div class="hint-bars dp-notices" id="dp-notices">${dpNoticesHtml(ctx)}</div>
    <div id="dp-body" class="dp-body"></div>`;
  dpWireHead(ctx);
  dpWireNotices(ctx);
  dpRenderBody(ctx, r, c);
  if (refocus === "tab") view.querySelector('.dp-tabs [aria-current="page"], .dp-tabs .tab-btn.active')?.focus();
  if (refocus === "sub") view.querySelector('.side-nav [aria-current="page"]')?.focus();
}

// --- Kopf ---------------------------------------------------------------------------------------

function dpHeadHtml(ctx, tab, sub) {
  const cid = ctx.customerId;
  const name = dpName(ctx);
  const d = ctx.device;
  const a = ctx.agent;
  const loc = d ? d.location_name || "" : a.location_name || "";
  const health = dpHealth(ctx);
  const kind = d ? window.dokuDevicePage.kindOf(d.geraetetyp, d.os) : "agent";
  const kindLabel = d ? d.geraetetyp || DP_KIND_LABEL[kind] : "Agent ohne Doku-Gerät";
  const crumbs = [
    ["Kunden", "#/kunden"],
    [ctx.customer.name, `#/kunden/${cid}`],
    loc ? [loc, `#/kunden/${cid}/geraete?standort=${encodeURIComponent(loc)}`] : ["Geräte", `#/kunden/${cid}/geraete`],
    [name, dpHref(ctx)],
    `${tab.label}${sub ? ` › ${sub.label}` : ""}`,
  ];
  // Statuszeile: Zustand (Zeichen + Wort) | Verbindung | Typ · Standort · IP · Agent/Kontakt/Quarantäne.
  // Ohne rmm.view kennt die Seite weder Agent noch Kontakt: der Kopf nennt nur den Grund („Zustand nur mit RMM-Recht“, dpHealth).
  // Ein „Kein Kontakt (nur Dokumentation)“ daneben wäre falsch – das Gerät kann einen Agenten haben (Nachbesserung Welle J, Befund 3).
  const noRmm = ctx.kind === "device" && !ctx.rmm;
  const contact = noRmm ? null : a ? agentContact(a) : d ? deviceStatus(d, null) : null;
  // Verbindung ohne Wiederholung des Zustands („○ Offline | ○ Offline seit 4 Tagen" → „… | seit 4 Tagen").
  const contactText = contact
    ? window.dokuDevicePage.contactText(health.word, a ? contact.label : d.last_seen_at || d.last_source ? contact.label : "Kein Kontakt (nur Dokumentation)")
    : "";
  const facts = [
    kindLabel,
    loc,
    d ? d.ip_adresse : a.ip_address,
    a ? `Agent ${a.agent_version || "?"}${a.service_mode ? " als Dienst" : ""}` : "",
    a && a.status === "quarantined" ? "Quarantäne" : "",
  ].map((x) => String(x || "").trim()).filter(Boolean);
  const inMaint = (ctx.maint || []).some((m) => m.active);
  const status = [
    `<span class="dp-health ${health.st}${health.st === "st-ok" ? " is-quiet" : ""}"><span aria-hidden="true">${health.sign}</span> ${escapeHtml(health.word)}</span>`,
    // Der Punkt nur für online/zuletzt: bei „Offline“/„noch nie“ steht das ○ des Zustandswortes schon davor (Live-Check H7).
    contactText ? `<span class="dp-contact">${contact.dot === "is-never" || health.st === "st-off" ? "" : `<span class="dot ${contact.dot}" aria-hidden="true"></span>`}${escapeHtml(contactText)}</span>` : "",
    inMaint ? `<span class="badge badge-info">‖ Wartung</span>` : "",
    `<span class="muted">${escapeHtml(facts.join(" · "))}</span>`,
  ].filter(Boolean);
  return pageHeadHtml({
    crumbs, title: name, viewTitle: `${name} · ${sub && sub.label ? `${sub.label} · ` : ""}${tab.label} · ${ctx.customer.name}`, cls: "dp-head", attrs: `data-dp-key="${escapeHtml(ctx.key)}"`, stripe: health.st,
    icon: dpIcon(kind, 20), iconTitle: kindLabel,
    lineHtml: `<button type="button" class="fav-star" data-fav="device:${escapeHtml(cid)}:${escapeHtml(ctx.dev)}" aria-pressed="false" title="Zu Favoriten" aria-label="Zu Favoriten">${dpIcon("star", 18)}</button>
              ${dpQuickHtml(ctx)}`,
    statusHtml: status.join(""), belowHtml: dpRelatedHtml(ctx),
    actions: `
          ${ctx.kind === "device" && dpTicketHref(ctx) ? `<span id="dp-ticket-new"></span>` : ""}
          ${dpActionsMenuHtml(ctx)}`,
  });
}

// Chip „Verknüpft" (Paket objektref, shared/related-chip.js): Tickets, Durchläufe, Wissen, Agent,
// Alarme und Zugangsdaten (nur als Zahl) zu diesem Gerät aus allen Apps. Nur für dokumentierte
// Geräte (g<id>) mit übernommenem Kunden — ein reiner Agent hat noch keine Geräte-Identität.
function dpRelatedHtml(ctx) {
  if (ctx.kind !== "device" || !ctx.device || !ctx.customer || !ctx.customer.central_id) return "";
  if (!window.stackRelated || !window.stackObjectRef) return "";
  const chip = window.stackRelated.chipHtml({
    ref: window.stackObjectRef.formatRef({ app: "doku", type: "device", id: `g${ctx.device.id}` }),
    customer: ctx.customer.central_id,
    label: ctx.device.name,
  });
  return chip ? `<div class="page-related">${chip}</div>` : "";
}

function dpTicketHref(ctx) {
  const centralId = ctx.customer && ctx.customer.central_id;
  if (!centralId || ctx.kind !== "device") return null;
  return moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${ctx.device.name}`, source: "doku-geraeteakte", device: `g${ctx.device.id}` });
}

// Tickets des Geräts: EIN Abruf je geladenem Stand — „Ticket anlegen" im Kopf, die Tickets im
// Überblick und im Reiter Dokumentation teilen ihn, auch über Reiterwechsel (Review B, L7).
function dpTickets(ctx) {
  if (!ctx.ticketsPromise) {
    ctx.ticketsPromise = api(`/api/customers/${ctx.customerId}/device-file/g${ctx.device.id}/tickets`).catch(() => null);
  }
  return ctx.ticketsPromise;
}
function dpFillTickets(ctx, id) {
  dpTickets(ctx).then((data) => {
    const el = document.getElementById(id);
    if (el && ctx === dpCurrent) el.innerHTML = window.deviceTickets.ticketsHtml(data);
  });
}

// Schnellaktion aus /api/agents/:id/quick-actions (Recht, Agent, Flag, Richtlinie, Notaus).
function dpQuickItem(ctx, key) {
  return (ctx.quick || []).find((i) => i.key === key) || null;
}

// Schnellsymbole neben dem Namen: Fernsteuerung · Terminal · Skript ausführen · Dateien · Aufwecken.
// Jedes Symbol ÖFFNET nur den Ort (Werkzeug bzw. Details › Netzwerkadapter); was wirkt — eine
// protokollierte Sitzung, ein Weckruf — startet dort ein bewusster Knopf (Live-Check B5: das Symbol
// Fernsteuerung startete sofort eine Bildschirmsitzung).
// Ohne Recht kein Symbol; geht es gerade nicht (Richtlinie, Notaus, Agent aus), steht es gesperrt da —
// fokussierbar (aria-disabled statt disabled), ein Klick oder Enter nennt den Grund (Review B, L6).
function dpQuickHtml(ctx) {
  const a = ctx.agent;
  const d = ctx.device;
  const out = [];
  const off = (icon, label, why) => `<button type="button" class="btn-icon" aria-disabled="true" data-dp-why="${escapeHtml(`${label} gerade nicht verfügbar: ${why}`)}" title="${escapeHtml(`${label}: ${why}`)}" aria-label="${escapeHtml(`${label} (nicht verfügbar: ${why})`)}">${dpIcon(icon)}</button>`;
  const toolLink = (icon, label, tool) => `<a class="btn-icon" href="${dpHref(ctx, "werkzeuge", tool)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${dpIcon(icon)}</a>`;
  // Steht der Agent nur als geplante Aufgabe da, nennt das Symbol den wichtigeren Grund zuerst („wartet auf Freigabe").
  const noService = a && !a.service_mode ? window.dokuDevicePage.toolBlock(a).reason : "";
  if (a && ctx.rmm) {
    const quick = (key, icon, label, tool, perm) => {
      if (!can(perm)) return;
      const q = dpQuickItem(ctx, key);
      if (!q) { out.push(noService ? off(icon, label, noService) : toolLink(icon, label, tool)); return; }
      if (!q.ok) { out.push(off(icon, label, q.reason)); return; }
      out.push(toolLink(icon, label, tool));
    };
    quick("remote", "remote", "Fernsteuerung", "fernsteuerung", "rmm.remote.desktop");
    quick("terminal", "terminal", "Terminal", "terminal", "rmm.terminal.powershell");
    quick("script", "play", "Skript ausführen", "skripte", "rmm.script.run");
    if (can("rmm.files.read")) out.push(noService ? off("folder", "Dateien", noService) : toolLink("folder", "Dateien", "dateien"));
  }
  if (dpCanWake(ctx)) {
    out.push(`<a class="btn-icon" href="${dpHref(ctx, "details", "netzwerk")}" title="Aufwecken (Wake-on-LAN) — öffnet Details › Netzwerkadapter" aria-label="Aufwecken">${dpIcon("power")}</a>`);
  }
  return out.length ? `<span class="page-quick" role="group" aria-label="Schnellaktionen">${out.join("")}</span>` : "";
}

// Einstellungen › Wartung verweist auf „Aktionen“ nur, wenn Neustart dort auch geht; sonst steht der
// Grund da (Live-Check B10: der Text versprach den Neustart, während er gesperrt war).
function dpRebootHint(ctx) {
  const q = ctx.rmm && can("rmm.command.reboot") ? dpQuickItem(ctx, "reboot") : null;
  if (!q) return "";
  return q.ok ? "Sofort neu starten oder herunterfahren geht auch über „Aktionen“ oben." : `Sofort neu starten ist gerade gesperrt: ${escapeHtml(q.reason || "")}`;
}

// Aufwecken geht mit Recht und einer MAC (am Agenten oder dokumentiert).
function dpCanWake(ctx) {
  return can("rmm.power.wake") && Boolean((ctx.device && ctx.device.mac_adresse) || ctx.agent);
}

// „Aktionen ▾": Bearbeiten, Standort, Etikett, lookup, status, Netzwerkplan · Befehle · Wartung/Vorfall.
function dpActionsMenuHtml(ctx) {
  const d = ctx.device;
  const cid = ctx.customerId;
  const items = [];
  const btn = (action, label, extra = "") => `<button type="button" class="menu-item${extra}" role="menuitem" data-dp-action="${action}">${escapeHtml(label)}</button>`;
  const link = (href, label) => `<a class="menu-item" role="menuitem" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
  const off = (label, why) => `<button type="button" class="menu-item" role="menuitem" disabled>${escapeHtml(label)}<span class="menu-hint">${escapeHtml(why)}</span></button>`;
  const sep = () => { if (items.length && items[items.length - 1] !== "sep") items.push("sep"); };
  if (d) {
    const ip = String(d.ip_adresse || "").trim();
    if (meState.canWrite) items.push(btn("edit", "Bearbeiten"), btn("location", "Standort zuweisen …"));
    // Inventar 2 N2: ein Weg zum Etikett (openLabelsForDevices), wie Zeilenmenü und Sammelaktion.
    if (ctx.customer.central_id) items.push(`<button type="button" class="menu-item" role="menuitem" data-action="labels">Etikett drucken</button>`);
    const lookup = ip ? moduleUrlDF("lookup", "", {}) : null;
    if (lookup) items.push(link(lookup, `In ${window.stack.appName("lookup")} prüfen`));
    // Legt sofort einen Monitor an (schreibend) — nur mit Schreibrecht, sonst endete der Klick in
    // der Schreibsperre (Live-Check B11).
    if (ip && meState.canWrite) items.push(`<button type="button" class="menu-item" role="menuitem" data-action="monitor">In ${escapeHtml(window.stack.appName("status"))} überwachen</button>`);
    items.push(link(`#/kunden/${cid}/netzwerkplan?geraet=g${d.id}`, "Im Netzwerkplan zeigen"));
  }
  if (ctx.agent && ctx.rmm) {
    sep();
    const quick = (key, label, perm, render) => {
      if (!can(perm)) return;
      const q = dpQuickItem(ctx, key);
      if (q && !q.ok) items.push(off(label, q.reason));
      else if (q) items.push(render());
    };
    quick("patchScan", "Nach Updates suchen", "rmm.patch.scan", () => btn("patchScan", "Nach Updates suchen"));
    // Nachricht (und Neustart mit Rückfrage) leben im Werkzeug „Benutzer" unter Details.
    quick("message", "Nachricht an Benutzer …", "rmm.user.message", () => link(dpHref(ctx, "details", "benutzer"), "Nachricht an Benutzer …"));
    quick("reboot", "Neustart …", "rmm.command.reboot", () => btn("reboot", "Neustart …"));
    quick("shutdown", "Herunterfahren …", "rmm.command.reboot", () => btn("shutdown", "Herunterfahren …"));
  }
  if (d && ctx.rmm) {
    sep();
    if (can("rmm.alerts.ack")) {
      items.push(btn("maintNow", "Wartung jetzt (2 h) …"));
      items.push(btn("maint", "Wartungsmodus …"));
    }
    const inc = ctx.incident;
    if (inc && !inc.incident && inc.may && inc.prepare) items.push(btn("incident", "Vorfall melden …", " is-danger"));
  }
  while (items.length && items[items.length - 1] === "sep") items.pop();
  if (!items.length) return "";
  return `<div class="more-menu dp-actions">
    <button type="button" class="btn btn-secondary" id="dp-actions-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="dp-actions-list">Aktionen ${dpIcon("chevron", 14)}</button>
    <div class="menu more-menu-list" id="dp-actions-list" role="menu" hidden>
      ${items.map((i) => (i === "sep" ? '<div class="menu-sep" role="separator"></div>' : i)).join("")}
    </div>
  </div>`;
}

function dpTabsHtml(ctx, r) {
  return `<nav class="tabs dp-tabs" aria-label="Gerätebereiche">${r.tabs.map((t) => {
    const on = t.key === r.tab;
    const count = t.count ? ` <span class="tab-count">${t.count}</span>` : "";
    if (!t.menu) {
      return `<a class="tab-btn${on ? " active" : ""}" href="${dpHref(ctx, t.key)}"${on ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${count}</a>`;
    }
    // Patching ▾ und Werkzeuge ▾: der Reiter klappt seine Unterpunkte auf (wie im Entwurf); jeder
    // Unterpunkt ist eine eigene Adresse. Im Reiter selbst stehen sie zusätzlich als Seitenleiste.
    const id = `dp-tabmenu-${t.key}`;
    const groups = [];
    for (const s of t.subs) {
      const g = s.group || "";
      let grp = groups.find((x) => x.name === g);
      if (!grp) groups.push((grp = { name: g, items: [] }));
      grp.items.push(s);
    }
    return `<div class="more-menu dp-tabmenu">
      <button type="button" class="tab-btn${on ? " active" : ""}" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}"${on ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${count}${dpIcon("chevron", 12)}</button>
      <div class="menu more-menu-list is-left" id="${id}" role="menu" hidden>
        ${groups.map((g, i) => `${i ? '<div class="menu-sep" role="separator"></div>' : ""}${g.name ? `<div class="menu-label" role="presentation">${escapeHtml(g.name)}</div>` : ""}${g.items
          .map((s) => `<a class="menu-item" role="menuitem" href="${dpHref(ctx, t.key, s.key)}"${on && s.key === r.sub ? ' aria-current="page"' : ""}>${escapeHtml(s.label)}</a>`).join("")}`).join("")}
      </div>
    </div>`;
  }).join("")}</nav>`;
}

async function dpWireHead(ctx) {
  const d = ctx.device;
  const a = ctx.agent;
  const cid = ctx.customerId;
  // Ticket anlegen: Recht kommt aus tickets (canCreate), bis zur Antwort deaktiviert.
  const ticketHref = dpTicketHref(ctx);
  const ticketEl = document.getElementById("dp-ticket-new");
  if (ticketHref && ticketEl) {
    ticketEl.innerHTML = window.deviceTickets.newTicketHtml(ticketHref, null, "btn btn-secondary");
    dpTickets(ctx).then((data) => { if (ticketEl.isConnected) ticketEl.innerHTML = window.deviceTickets.newTicketHtml(ticketHref, data, "btn btn-secondary"); });
  }
  view.querySelectorAll(".page-quick [data-dp-why]").forEach((b) => b.addEventListener("click", () => stackDialog.warn(b.dataset.dpWhy)));
  if (d) wireMoreMenuActions(cid, `g${d.id}`, { host: String(d.ip_adresse || "").trim(), deviceName: d.name, centralId: ctx.customer.central_id, onMonitor: () => dpFoldEmptyDoku(ctx, view) });
  const menu = document.getElementById("dp-actions-list");
  if (!menu) return;
  const host = dpName(ctx);
  // Eingereihte Befehle stehen unter Einstellungen › Agent (Befehlsverlauf): dort frisch laden.
  const done = (out, text) => { dpMarkStale(); if (!rmmHoldNotice(out)) stackDialog.notice(text); };
  const run = async (fn) => { try { await fn(); } catch (err) { stackDialog.error(err.message); } };
  menu.querySelectorAll("[data-dp-action]").forEach((b) => b.addEventListener("click", () => run(async () => {
    const action = b.dataset.dpAction;
    if (action === "edit") return openDeviceEditDialog(cid, d.id);
    if (action === "location") return openBulkLocationDialog(cid, [d.id], dpReload);
    if (action === "patchScan") {
      const out = await api(`/api/agents/${a.id}/patches/scan`, { method: "POST" });
      return done(out, "Suche nach Updates gestartet. Das Ergebnis steht in einigen Minuten unter Patching › Windows-Updates.");
    }
    if (action === "reboot") {
      if (!await stackDialog.confirm(`„${host}“ jetzt neu starten?\n\nDer Rechner startet 30 Sekunden nach Empfang neu — ohne Rückfrage, nicht gespeicherte Arbeit geht verloren. Soll der Benutzer gefragt werden: Details › Benutzer und Anmeldungen › Neustart anfragen.`, { title: "Neu starten", confirmLabel: "Neu starten", danger: true })) return;
      const out = await api(`/api/agents/${a.id}/commands`, { method: "POST", body: JSON.stringify({ type: "REBOOT", params: {} }) });
      return done(out, "Neustart eingereiht — der Rechner startet, sobald der Agent den Befehl abholt.");
    }
    if (action === "shutdown") {
      if (!await stackDialog.confirm(`„${host}“ jetzt herunterfahren?\n\nDanach ist das Gerät aus und meldet sich nicht mehr. Wieder einschalten geht nur vor Ort oder mit „Aufwecken“ (Wake-on-LAN muss eingerichtet sein).`, { title: "Herunterfahren", confirmLabel: "Herunterfahren", danger: true })) return;
      const out = await api(`/api/agents/${a.id}/commands`, { method: "POST", body: JSON.stringify({ type: "SHUTDOWN", params: {} }) });
      return done(out, "Herunterfahren eingereiht — das Gerät schaltet ab, sobald der Agent den Befehl abholt.");
    }
    if (action === "maintNow") {
      if (await startQuickMaintenance({ scope: "device", deviceId: d.id, label: d.name })) dpReload();
      return;
    }
    if (action === "maint") {
      if (await openMaintenanceDialog({ scope: "device", deviceId: d.id, label: d.name })) dpReload();
      return;
    }
    if (action === "incident") {
      const id = await openIncidentDialog(d.id, d.name, ctx.incident.prepare);
      if (id) window.location.hash = `#/rmm/vorfaelle/${id}`;
    }
  })));
}

// --- Hinweisleisten unter den Reitern: Vorfall, Wartung, Freigabe, Quarantäne, nicht zugeordnet ---

function dpNoticesHtml(ctx) {
  const out = [];
  const a = ctx.agent;
  const inc = ctx.incident && ctx.incident.incident;
  if (inc) {
    out.push(`<div class="hint-bar st-crit" role="status">
      <span class="hint-bar-text"><strong><span aria-hidden="true">✕</span> Vorfall offen seit ${escapeHtml(wlDateTime(inc.opened_at))}</strong> — ${escapeHtml(inc.kindLabel || "")}, gemeldet von ${escapeHtml(inc.opened_by || "")}. ${incIsolationText(inc)}${inc.automation_paused ? ` ${rmmStatusBadge("warn", "Automatik angehalten")}` : ""}</span>
      ${inc.ticket_url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(inc.ticket_url)}" target="_blank" rel="noopener">Ticket ${escapeHtml(inc.ticket_label || "")}</a>` : ""}
      <a class="btn btn-secondary btn-sm" href="#/rmm/vorfaelle/${inc.id}">Vorfall öffnen</a>
    </div>`);
  }
  const active = (ctx.maint || []).filter((m) => m.active);
  if (active.length) {
    const m = active[0];
    const may = can("rmm.alerts.ack");
    out.push(`<div class="hint-bar st-warn" role="status">
      <span class="hint-bar-text"><strong><span aria-hidden="true">‖</span> In Wartung</strong> bis ${escapeHtml(wlDateTime(m.ends_at))} (${escapeHtml(maintenanceScopeText(m))}${m.reason ? ` — ${escapeHtml(m.reason)}` : ""}). Alarme und Benachrichtigungen ruhen — außer Sicherheits- und Backup-Prüfungen, Vorfällen und Hilfe-Anfragen.</span>
      ${may ? active.filter((x) => x.scope === "device").map((x) => `<button type="button" class="btn btn-secondary btn-sm" data-dp-mw-end="${x.id}">Wartung beenden</button>`).join("") : ""}
    </div>`);
  }
  if (a && a.approval_pending_at) {
    const may = can("rmm.agent.quarantine");
    out.push(`<div class="hint-bar st-warn" role="status">
      <span class="hint-bar-text"><strong><span aria-hidden="true">!</span> Agent wartet auf Freigabe:</strong> er meldet schon, bekommt aber keine Befehle, keine Onboarding-Jobs und keine geheimen Parameter. Nur freigeben, was wirklich zu diesem Kunden gehört.</span>
      ${may ? `<button type="button" class="btn btn-primary btn-sm" data-dp-approve="${a.id}">Freigeben …</button>` : `<span class="text-xs muted">Zum Freigeben fehlt das Recht.</span>`}
    </div>`);
  } else if (a && a.status === "quarantined") {
    out.push(`<div class="hint-bar st-warn" role="status">
      <span class="hint-bar-text"><strong><span aria-hidden="true">!</span> In Quarantäne:</strong> das Gerät meldet weiter Zustand und Inventar, führt aber keine Befehle aus.</span>
      ${ctx.rmm ? `<a class="btn btn-secondary btn-sm" href="${dpHref(ctx, "einstellungen", "agent")}">Einstellungen › Agent</a>` : ""}
    </div>`);
  }
  if (ctx.kind === "agent") {
    // Heutige Zuordnen/Anlegen-Funktion (unlinkedAgentRowHtml, linkAgentToDevice, create-device).
    out.push(`<div class="hint-bar dp-unlinked" role="status">
      <span class="hint-bar-text"><strong><span aria-hidden="true">i</span> Meldet sich, ist aber keinem Doku-Gerät zugeordnet.</strong> Einem vorhandenen Gerät zuordnen oder als neues Gerät anlegen — erst dann gibt es Messwerte, Alarme und Dokumentation.</span>
      <ul class="rel-list">${unlinkedAgentRowHtml(a, ctx.devices || [])}</ul>
    </div>`);
  }
  return out.join("");
}

function dpWireNotices(ctx) {
  const root = document.getElementById("dp-notices");
  if (!root) return;
  const cid = ctx.customerId;
  root.querySelectorAll("[data-dp-mw-end]").forEach((b) => b.addEventListener("click", async () => {
    if (await endMaintenance(b.dataset.dpMwEnd)) dpReload();
  }));
  root.querySelector("[data-dp-approve]")?.addEventListener("click", async (e) => {
    if (await approveAgents([Number(e.currentTarget.dataset.dpApprove)])) dpReload();
  });
  root.querySelectorAll(".agent-link-btn").forEach((btn) => btn.addEventListener("click", async () => {
    const id = btn.dataset.agentId;
    const select = root.querySelector(`.agent-link-select[data-agent-id="${id}"]`);
    const linkDeviceId = select && select.value;
    if (!linkDeviceId) { select?.focus(); return; }
    btn.disabled = true;
    try {
      if (await linkAgentToDevice(id, linkDeviceId)) window.location.hash = `/kunden/${cid}/geraete/${linkDeviceId}`;
      else btn.disabled = false;
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message || "Zuordnen fehlgeschlagen");
    }
  }));
  root.querySelectorAll(".agent-create-btn").forEach((btn) => btn.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`„${btn.dataset.name}“ als neues Gerät in der Dokumentation anlegen?`)) return;
    btn.disabled = true;
    try {
      const created = await api(`/api/agents/${btn.dataset.agentId}/create-device`, { method: "POST" });
      window.location.hash = `/kunden/${cid}/geraete/${created.id}`;
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message || "Anlegen fehlgeschlagen");
    }
  }));
}

// --- Körper je Reiter -------------------------------------------------------------------------

function dpRenderBody(ctx, r, c) {
  dpRenderBodyTab(ctx, r, c);
  // Übergabe aus der Ticketakte (Paket rmm-im-ticket): im passenden Werkzeug Hinweis oben und Fokus
  // auf das Eingabefeld — sonst „nicht verfügbar“. Nur Anzeige; ausgeführt wird erst mit dem Klick.
  if (window.dokuTicketHandoff) {
    window.dokuTicketHandoff.apply({ tab: r.tab, sub: r.sub, root: document.getElementById("dp-sub") || document.getElementById("dp-body") });
  }
}

function dpRenderBodyTab(ctx, r, c) {
  const body = document.getElementById("dp-body");
  const tab = r.tabs.find((t) => t.key === r.tab);
  switch (r.tab) {
    case "details": return dpSubLayout(ctx, body, tab, r.sub, "Details", dpRenderDetail);
    case "patching": return dpSubLayout(ctx, body, tab, r.sub, "Patching", dpRenderPatching);
    case "software": return dpRenderSoftware(ctx, body);
    case "werkzeuge": return dpSubLayout(ctx, body, tab, r.sub, "Werkzeuge", dpRenderTool);
    case "alarme": return dpRenderAlarms(ctx, body);
    case "aktivitaeten": return dpRenderActivity(ctx, body);
    case "doku": return dpRenderDoku(ctx, body);
    case "einstellungen": return dpSubLayout(ctx, body, tab, r.sub, "Einstellungen", dpRenderSettings);
    default: return dpRenderOverview(ctx, body, c);
  }
}

// Seitenleiste (.side-nav) links, Inhalt rechts; jeder Unterpunkt ist eine Adresse.
function dpSubLayout(ctx, body, tab, sub, label, render) {
  const groups = [];
  for (const s of tab.subs) {
    const g = s.group || "";
    let grp = groups.find((x) => x.name === g);
    if (!grp) groups.push((grp = { name: g, items: [] }));
    grp.items.push(s);
  }
  body.innerHTML = `<div class="work-body is-fit"><div class="side-nav-layout">
    <nav class="side-nav" aria-label="${escapeHtml(label)}">${groups.map((g) => `<div class="side-nav-group">${g.name ? `<p class="side-nav-title">${escapeHtml(g.name)}</p>` : ""}${g.items
      .map((s) => `<a class="side-nav-link" href="${dpHref(ctx, tab.key, s.key)}"${s.key === sub ? ' aria-current="page"' : ""}>${escapeHtml(s.label)}</a>`).join("")}</div>`).join("")}</nav>
    <div class="side-nav-main" id="dp-sub"></div>
  </div></div>`;
  render(ctx, sub, document.getElementById("dp-sub"));
}

// Werkzeuge, Patching und Software brauchen einen freigegebenen Agenten, der als Windows-Dienst läuft (ab 2.0). Der wichtigere
// Grund steht zuerst: ein Agent, der auf Freigabe wartet, bekommt keine Befehle — dort steht derselbe Knopf und dasselbe Recht
// wie in der Hinweisleiste oben, die geplante Aufgabe nur als zweiter Satz (Abnahme Welle 2, H5).
function dpNeedsService(ctx, el) {
  const a = ctx.agent;
  const block = window.dokuDevicePage.toolBlock(a);
  if (!block) return false;
  const task = `Die Werkzeuge brauchen den Agenten als Windows-Dienst (ab Version 2.0). Eine aktuelle Installationsdatei stellt das um.`;
  if (!block.pending) {
    el.innerHTML = `<div class="empty-state"><h2>Agent läuft nur als geplante Aufgabe</h2><p>${task}</p></div>`;
    return true;
  }
  const may = can("rmm.agent.quarantine");
  el.innerHTML = `<div class="empty-state" data-dp-pending-block>
    <h2><span aria-hidden="true">!</span> Agent wartet auf Freigabe</h2>
    <p>Er meldet sich schon, bekommt aber keine Befehle, bis er freigegeben ist — Werkzeuge, Windows-Updates und Software stehen erst danach bereit. Nur freigeben, was wirklich zu diesem Kunden gehört.${block.taskOnly ? " Dazu läuft er nur als geplante Aufgabe; die Werkzeuge brauchen ihn als Windows-Dienst (ab Version 2.0) — eine aktuelle Installationsdatei stellt das um." : ""}</p>
    ${may ? `<button type="button" class="btn btn-primary" data-dp-approve-here="${a.id}">Freigeben …</button>` : `<p class="text-xs muted m-0">Zum Freigeben fehlt das Recht.</p>`}
  </div>`;
  el.querySelector("[data-dp-approve-here]")?.addEventListener("click", async (e) => {
    if (await approveAgents([Number(e.currentTarget.dataset.dpApproveHere)])) dpReload();
  });
  return true;
}

// Werkzeuge, die beim Öffnen sofort einen Leseauftrag an den Agenten schicken. Bei einem Agenten, der
// offline ist, wartete das bis etwa 100 s mit „Warte auf den Agenten …" (rmmRun) und der Auftrag blieb
// danach eingereiht (Live-Check B12). Deshalb erst sagen, was passiert, und nur auf Knopfdruck fragen.
const DP_AUTO_RUN_TOOLS = ["dienste", "prozesse", "ereignisse", "aufgaben", "dateien", "registry", "software"];

function dpToolPanel(el, toolKey, agent) {
  const tool = typeof RMM_TOOLS !== "undefined" ? RMM_TOOLS.find((t) => t.key === toolKey && can(t.perm)) : null;
  if (!tool) {
    el.innerHTML = `<div class="empty-state"><h2>Nicht freigegeben</h2><p>Für dieses Werkzeug fehlt das Recht (Gruppe rmm-operator oder rmm-admin).</p></div>`;
    return;
  }
  const contact = dpContact(agent);
  if (DP_AUTO_RUN_TOOLS.includes(toolKey) && (contact === "offline" || contact === "never")) {
    el.innerHTML = `<div class="empty-state">
      <h2><span aria-hidden="true">○</span> Agent ist offline</h2>
      <p>${escapeHtml(agentContact(agent).label.replace(/^./, (x) => x.toUpperCase()))}. Eine Abfrage wartet, bis sich der Agent meldet: hier höchstens etwa 100 Sekunden, danach bleibt sie eingereiht und läuft, sobald das Gerät wieder online ist.</p>
      <button type="button" class="btn btn-secondary" data-dp-run-anyway>Trotzdem abfragen</button>
    </div>`;
    el.querySelector("[data-dp-run-anyway]").addEventListener("click", () => tool.render(el, agent));
    return;
  }
  tool.render(el, agent);
}

// Gesperrte Schnellaktion (Richtlinie, Notaus, Agent aus …) sichtbar mit Grund über dem Werkzeug —
// früher „Nicht verfügbar — warum?" unter der Schnellaktionszeile (Review B, L6).
const DP_QUICK_OF_SUB = { fernsteuerung: "remote", terminal: "terminal", skripte: "script", dienste: "services", benutzer: "message" };
function dpBlockedHtml(ctx, sub) {
  const q = DP_QUICK_OF_SUB[sub] ? dpQuickItem(ctx, DP_QUICK_OF_SUB[sub]) : null;
  if (!q || q.ok) return "";
  return `<div class="hint-bar st-warn" role="status"><span class="hint-bar-text"><strong><span aria-hidden="true">!</span> ${escapeHtml(q.label || "Diese Aktion")} gerade nicht verfügbar:</strong> ${escapeHtml(q.reason || "")}</span></div>`;
}

function dpRenderTool(ctx, sub, el) {
  if (dpNeedsService(ctx, el)) return;
  el.innerHTML = `${dpBlockedHtml(ctx, sub)}<section class="card"><div id="rmm-tool-panel" data-tool="${escapeHtml(sub)}"></div></section>`;
  dpToolPanel(el.querySelector("#rmm-tool-panel"), sub, ctx.agent);
}

function dpRenderSoftware(ctx, body) {
  body.innerHTML = `<div class="work-body"><section class="card"><div class="card-head"><h2>Software</h2>
    <span class="card-meta">Liste und Aktualisierungen vom Agenten, live abgefragt</span></div><div id="dp-software"></div></section></div>`;
  const el = document.getElementById("dp-software");
  if (dpNeedsService(ctx, el)) return;
  dpToolPanel(el, "software", ctx.agent);
}

function dpRenderPatching(ctx, sub, el) {
  if (sub === "software-updates") return dpRenderSwUpdates(ctx, el);
  if (dpNeedsService(ctx, el)) return;
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Windows-Updates</h2>
    <span class="card-meta"><a href="#/kunden/${ctx.customerId}/rmm?abschnitt=updates" title="Freigaberegeln, Wartungsfenster und Notbremse">Regeln des Kunden</a></span></div>
    <div id="dp-updates"></div></section>`;
  dpToolPanel(el.querySelector("#dp-updates"), "updates", ctx.agent);
}

// Software-Updates (WinGet) dieses Geräts: die Zeilen aus der Kundenübersicht (rmm-swupdates-ui.js),
// gefiltert auf den Agenten. Freigeben und Ablehnen gelten je Kunde und bleiben dort.
async function dpRenderSwUpdates(ctx, el) {
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Software-Updates (WinGet)</h2>
    <span class="card-meta"><a href="#/kunden/${ctx.customerId}/rmm?abschnitt=software-updates" title="Richtlinie und Freigaben für Software-Updates">Regeln des Kunden</a></span></div>
    <div id="dp-swu">${loadingTextHtml("Lädt Software-Updates …")}</div></section>`;
  const box = el.querySelector("#dp-swu");
  let data;
  try {
    data = await api(`/api/rmm/swupdates?customerId=${encodeURIComponent(ctx.customerId)}`);
  } catch (err) {
    box.innerHTML = rmmErrorHtml(err.message || "Konnte nicht geladen werden.", false);
    return;
  }
  const agentId = ctx.agent.id;
  const devices = (data.devices || []).filter((x) => x.agentId === agentId);
  const history = (data.history || []).filter((h) => (ctx.device ? h.deviceId === ctx.device.id : h.hostname === ctx.agent.hostname));
  const mine = { ...data, devices, history };
  box.innerHTML = `
    <p class="mt-0 text-sm muted measure">Was die Richtlinie über WinGet aktuell hält (einmal am Tag vom Gerät gemeldet). Sofort nachsehen und einzeln aktualisieren: Reiter <a href="${dpHref(ctx, "software")}">Software</a> › Aktualisierungen prüfen.</p>
    ${devices.length ? swuDevicesHtml(mine, ctx.customerId) : `<p class="text-sm"><span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> Keine ausstehenden Software-Updates.</span></p>`}
    <h3 class="kv-heading">Verlauf</h3>
    ${swuHistoryHtml(mine, ctx.customerId)}`;
}

// --- Überblick: Leistung | Informationen | Alarme und Aktivitäten --------------------------------

// Gerät ohne Agent (2026-12-23): der Überblick zeigt, was dokumentiert ist – Angaben, Zugang, Schrank, Dokumente, Wissen – statt leerer
// Karten zu Messwerten und Alarmen. Der Weg zum Agenten steht leise am Ende. Auch die Ansicht ohne RMM-Recht (der Server nennt dann keinen Agenten).
function dpRenderDocuOverview(ctx, body) {
  const hasAlerts = ctx.rmm && (ctx.data.alerts || []).length > 0;
  body.innerHTML = `<div class="work-body is-fit"><div class="work-cols cols-3 dp-overview dp-docu">
    <div class="work-col">${suggestionsPanelHtml(ctx.data.suggestions)}${dpInfoCardHtml(ctx)}</div>
    <div class="work-col is-scroll" data-docu-cards>${dpDokuCardsHtml(ctx, { tickets: false })}</div>
    <div class="work-col is-scroll">${hasAlerts ? dpAlarmsCardHtml(ctx) : ""}${dpActivityCardHtml(ctx)}${ctx.rmm ? dpPerfColHtml(ctx) : ""}</div>
  </div></div>`;
  dpWireDoku(ctx, body).then(() => dpFoldEmptyDoku(ctx, body));
  if (hasAlerts) dpWireAlerts(ctx, body);
  dpWireSuggestions(ctx, body);
  const activityCard = body.querySelector("#dp-activity-card");
  if (activityCard) renderDeviceActivityCard(activityCard, ctx.customerId, ctx.dev);
  dpFillTickets(ctx, "dp-ov-tickets");
}

// Leer ist der Zugang ohne Benutzer und Passwort, und von den nachladenden Karten jede, die nur „Keine …“ sagt. „Nicht verfügbar.“ zählt
// nicht dazu: was gerade nicht erreichbar war, ist kein „nichts hinterlegt“.
function dpDokuCardIsEmpty(card, d) {
  const key = card.dataset.fold;
  if (key === "zugaenge") return !(d.username || d.has_secret);
  if (!["verknuepfung", "runbooks", "ueberwachung", "wissen"].includes(key) || card.querySelector("a[href], li")) return false;
  const text = [...card.querySelectorAll("p.muted")].map((p) => p.textContent.trim()).join(" ");
  return /^(?:Kein|Nicht mit)/.test(text);
}
// Leere Karten verschwinden und stehen zusammen in einer Zeile. Noch einmal aufgerufen (neuer Monitor), kommt eine gefüllte Karte zurück;
// was eine andere Stelle ausgeblendet hat (SNMP), bleibt weg.
function dpFoldEmptyDoku(ctx, body) {
  const col = body.querySelector("[data-docu-cards]");
  if (!col) return;
  col.querySelector("#dp-docu-empty")?.remove();
  const names = [];
  for (const card of col.querySelectorAll(":scope > .card[data-fold]")) {
    if (!dpDokuCardIsEmpty(card, ctx.device)) {
      if (card.dataset.empty) card.hidden = false;
      delete card.dataset.empty;
      continue;
    }
    names.push(card.dataset.fold === "zugaenge" ? "Zugang" : card.querySelector("h2").firstChild.textContent.trim());
    card.hidden = true;
    card.dataset.empty = "1";
  }
  if (names.length) col.insertAdjacentHTML("beforeend", `<p class="m-0 text-sm muted" id="dp-docu-empty">Noch nichts hinterlegt: ${escapeHtml(names.join(", "))}.</p>`);
}

function dpRenderOverview(ctx, body) {
  const d = ctx.device;
  if (d && !ctx.agent) return dpRenderDocuOverview(ctx, body);
  const sugg = d && ctx.data.suggestions && ctx.data.suggestions.length ? suggestionsPanelHtml(ctx.data.suggestions) : "";
  // Gesundheitsscore (Paket D1): Karte oben in der ersten Spalte, lädt nach (health-score-ui.js).
  const health = ctx.rmm && ctx.agent && !ctx.agent.approval_pending_at && typeof hsDevicePlaceholderHtml === "function";
  // Grundschutz (Paket G2): Karte unter dem Gesundheitsscore, lädt nach (grundschutz-ui.js).
  const gs = ctx.rmm && ctx.agent && typeof gsDevicePlaceholderHtml === "function";
  // Köderdateien (Paket H4): unter dem Grundschutz, nur wenn die Richtlinie sie vorsieht oder es Treffer gibt (canary-ui.js).
  const cn = ctx.rmm && ctx.agent && typeof cnDevicePlaceholderHtml === "function";
  body.innerHTML = `<div class="work-body is-fit"><div class="work-cols cols-121 dp-overview">
    <div class="work-col is-scroll">${health ? hsDevicePlaceholderHtml() : ""}${gs ? gsDevicePlaceholderHtml() : ""}${cn ? cnDevicePlaceholderHtml() : ""}${dpRecentCardHtml(ctx)}${dpPerfColHtml(ctx)}</div>
    <div class="work-col">${sugg}${dpInfoCardHtml(ctx)}</div>
    <div class="work-col">${dpAlarmsCardHtml(ctx)}${dpActivityCardHtml(ctx)}${ctx.kind === "agent" ? dpAgentShortcutsHtml(ctx) : ""}</div>
  </div></div>`;
  dpWireAlerts(ctx, body);
  dpWireSuggestions(ctx, body);
  if (health) hsFillDeviceCard(ctx);
  if (gs) gsFillDeviceCard(ctx);
  if (cn) cnFillDeviceCard(ctx);
  const activityCard = body.querySelector("#dp-activity-card");
  if (activityCard) renderDeviceActivityCard(activityCard, ctx.customerId, ctx.dev);
  const recentCard = body.querySelector("#dp-recent-card");
  if (recentCard) renderDeviceRecentCard(recentCard, ctx.customerId, ctx.dev);
  if (d) {
    dpFillTickets(ctx, "dp-ov-tickets");
    dpLoadSparks(ctx);
    dpLoadBackupShort(ctx);
  }
}

// Agent ohne Doku-Gerät: wo seine Aktionen liegen (früher standen Block „Agent" und das Werkzeug
// „Benutzer" direkt unter dem Zuordnen-Hinweis).
function dpAgentShortcutsHtml(ctx) {
  const rows = [
    ["Einstellungen › Agent", "Inventar und Messwerte jetzt, Dienst neu starten, Quarantäne, Sperren, Deinstallieren, Befehle", dpHref(ctx, "einstellungen", "agent")],
    ["Details › Benutzer und Anmeldungen", "Nachricht an den angemeldeten Benutzer, Neustart mit Rückfrage oder sofort", dpHref(ctx, "details", "benutzer")],
  ];
  return `<section class="card"><div class="card-head"><h2>Agent</h2></div>
    <dl class="kv-list">${rows.map(([t, d, h]) => `<dt><a href="${h}">${escapeHtml(t)}</a></dt><dd class="text-sm muted">${escapeHtml(d)}</dd>`).join("")}</dl>
  </section>`;
}

const dpPct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
function dpNum(v, digits = 1) {
  return window.stackFormat && window.stackFormat.number ? window.stackFormat.number(v, { maximumFractionDigits: digits }) : String(v).replace(".", ",");
}

function dpPerfColHtml(ctx) {
  const d = ctx.device;
  const a = ctx.agent;
  const m = ctx.data ? ctx.data.metrics : null;
  const cid = ctx.customerId;
  // Prozessor, Speicher und Laufwerke sind RMM-Angaben: ohne rmm.view fehlen sie ganz (der Server liefert sie nicht). Es bleibt
  // das Netzwerk aus der Dokumentation (IP, MAC, Domäne) — und nie ein „Noch keine Messwerte“ oder „Kein Agent“, das nur das
  // fehlende Recht verdeckt: ohne das Recht liefert der Server auch den Agenten nicht (Review Welle I), deshalb VOR `!a`.
  if (!ctx.rmm) return d ? dpNetCardHtml(ctx) : "";
  if (!a) {
    // Nur dokumentiert: Weg zum Agenten statt leerer Messwerte.
    return `<section class="card dp-noagent"><div class="card-head"><h2>Überwachung</h2></div>
      <p class="mt-0 text-sm muted">Kein Agent auf diesem Gerät. Mit einem Agenten kommen Leistung, Werkzeuge, Patching und Software dazu.</p>
      ${can("rmm.view") && can("rmm.enrollment.manage") ? `<a class="btn btn-secondary btn-sm" href="#/kunden/${cid}/rmm?abschnitt=installation">Agent installieren</a>` : ""}
    </section>
    ${d ? dpDisksCardHtml(ctx) : ""}`;
  }
  if (a.approval_pending_at) {
    // Freigeben steht einmal, in der Hinweisleiste über dem Inhalt.
    return `<section class="card"><div class="card-head"><h2>Wartet auf Freigabe</h2></div>
      <p class="m-0 text-sm muted">Der Agent hat sich gemeldet und wartet auf Freigabe (Hinweis oben). Erst danach bekommt er Befehle; Messwerte zeigt die Seite, sobald sie eintreffen.</p>
    </section>${m ? dpMetricsCardsHtml(ctx) : ""}`;
  }
  if (!d) {
    return `<section class="card"><div class="card-head"><h2>Noch keine Messwerte</h2></div>
      <p class="mt-0 text-sm muted">Messwerte gehören zum Doku-Gerät. Nach dem Zuordnen oder Anlegen (Hinweis oben) stehen hier Prozessor, Arbeitsspeicher und Laufwerke.</p></section>`;
  }
  if (!m) {
    return `<section class="card"><div class="card-head"><h2>Noch keine Messwerte</h2></div>
      <p class="mt-0 text-sm muted">Der Agent ist verknüpft, hat aber noch keine laufenden Werte gemeldet.</p></section>`;
  }
  return dpMetricsCardsHtml(ctx);
}

// Messwerte älter als 15 Minuten: das Gerät meldet gerade nichts — die Zahlen sind der letzte Stand.
function dpMetricsStale(m) {
  const t = m && m.collected_at ? new Date(m.collected_at).getTime() : NaN;
  return Number.isNaN(t) || Date.now() - t > 15 * 60000;
}

function dpMetricsCardsHtml(ctx) {
  const m = ctx.data.metrics;
  const cpu = dpPct(m.cpu_percent);
  const mem = dpPct(m.mem_percent);
  const stale = dpMetricsStale(m);
  const tone = (v, warn, fail) => (v === null ? "" : v >= fail ? "st-crit" : v >= warn ? "st-warn" : "");
  const sign = (t) => (t === "st-crit" ? "✕ " : t === "st-warn" ? "! " : "");
  const memUsed = m.mem_total_gb && mem !== null ? `${dpNum(((mem || 0) / 100) * m.mem_total_gb)} von ${dpNum(m.mem_total_gb)} GB` : "ausgelastet";
  // Verlaufslinie und Verlauf nur mit rmm.view (der Messwert-Verlauf verlangt es); ohne das Recht
  // steht der letzte Wert mit seinem Stand da, ohne leere Linie und ohne Link ins Leere (Review B, L1).
  const live = ctx.rmm && !stale;
  const meta = live ? `<span class="card-meta" data-dp-range>letzte Stunde</span>` : `<span class="card-meta">Stand ${escapeHtml(window.stackFormat.dateTime(m.collected_at))}</span>`;
  const perf = (id, title, value, sub, t) => `<section class="card dp-perf">
    <div class="card-head"><h2>${title}</h2>${meta}</div>
    <p class="dp-perf-value ${t}"><b>${value === null ? "–" : `${sign(t)}${value} %`}</b> <span class="muted">${escapeHtml(sub)}</span></p>
    ${stale ? `<p class="m-0 text-xs muted">Letzter gemeldeter Wert — das Gerät meldet gerade keine Messwerte.</p>` : live ? `<div class="dp-spark" id="${id}"></div>` : ""}
  </section>`;
  return `
    ${perf("dp-spark-cpu", "Prozessor", cpu, "ausgelastet", tone(cpu, 80, 92))}
    ${perf("dp-spark-mem", "Arbeitsspeicher", mem, memUsed, tone(mem, 85, 95))}
    ${dpDisksCardHtml(ctx)}
    ${dpNetCardHtml(ctx)}
    ${ctx.rmm ? `<p class="m-0 text-sm"><a href="${dpHref(ctx, "details", "leistung")}">Verlauf mit Zeitraum (1 Stunde bis 1 Jahr)</a></p>` : ""}`;
}

// SMART-Zusammenfassung aus den letzten Messwerten (disk_health, ab Agent 2.6).
function dpSmartText(m) {
  const h = m && Array.isArray(m.disk_health) ? m.disk_health : null;
  if (!h || !h.length) return "";
  const bad = h.filter((x) => x && x.health === "Unhealthy").length;
  const warn = h.filter((x) => x && x.health === "Warning").length;
  if (bad) return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> SMART: ${bad} defekt</span>`;
  if (warn) return `<span class="st-text st-warn"><span aria-hidden="true">!</span> SMART: ${warn} Warnung</span>`;
  return `<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> SMART in Ordnung</span>`;
}

function dpDisksCardHtml(ctx) {
  const m = ctx.data ? ctx.data.metrics : null;
  const disks = m && Array.isArray(m.disks) ? m.disks : [];
  if (!disks.length) return "";
  return `<section class="card dp-perf">
    <div class="card-head"><h2>Laufwerke</h2><span class="card-meta">${dpSmartText(m)}</span></div>
    ${disks.map((dk) => {
      const total = Number(dk.totalGb) || 0;
      const free = Number(dk.freeGb) || 0;
      const used = total ? Math.round(((total - free) / total) * 100) : 0;
      const t = used >= 92 ? "st-crit" : used >= 85 ? "st-warn" : "st-ok";
      return `<div class="dp-disk ${t}">
        <div class="dp-disk-head"><span>${escapeHtml(dk.drive || "")}</span><b>${t === "st-crit" ? "✕ " : t === "st-warn" ? "! " : ""}${used} %</b><span class="muted">${dpNum(free)} von ${dpNum(total)} GB frei</span></div>
        <div class="dp-meter" role="img" aria-label="${escapeHtml(`${dk.drive || "Laufwerk"} zu ${used} % belegt`)}"><span style="--pct: ${used}%"></span></div>
      </div>`;
    }).join("")}
    <p class="m-0 text-xs"><a href="${dpHref(ctx, "details", "laufwerke")}">Laufwerke und SMART im Detail</a></p>
  </section>`;
}

function dpNetCardHtml(ctx) {
  const d = ctx.device;
  const inv = ctx.data && ctx.data.liveInventory && ctx.data.liveInventory.server;
  const ips = inv && Array.isArray(inv.ipAddresses) && inv.ipAddresses.length ? inv.ipAddresses.join(", ") : d.ip_adresse;
  const macs = inv && Array.isArray(inv.macAddresses) && inv.macAddresses.length ? inv.macAddresses.join(", ") : d.mac_adresse;
  if (!ips && !macs) return "";
  return `<section class="card dp-perf">
    <div class="card-head"><h2>Netzwerk</h2></div>
    <dl class="kv-list">${dpKv("IP-Adresse", ips, { mono: true })}${dpKv("MAC-Adresse", macs, { mono: true })}${dpKv("Domäne", inv && inv.domain)}</dl>
    <p class="mb-0 mt-2 text-xs"><a href="${dpHref(ctx, "details", "netzwerk")}">Netzwerkadapter, Netzwerksuche und Wake-on-LAN</a></p>
  </section>`;
}

// Verlaufslinien der letzten Stunde (Endpunkt …/metrics?range=1h; ein älterer Server liefert 24 h —
// die Karte sagt dann, was sie zeigt).
async function dpLoadSparks(ctx) {
  // Ziele VOR dem Abruf festhalten: eine späte Antwort gehört zu genau diesen Elementen, nie in die
  // Seite eines inzwischen geöffneten anderen Geräts (Review B, M2).
  const targets = { cpu: document.getElementById("dp-spark-cpu"), mem: document.getElementById("dp-spark-mem") };
  if (!ctx.rmm || !ctx.agent || !targets.cpu) return;
  const ranges = [...view.querySelectorAll("[data-dp-range]")];
  let data;
  try { data = await api(`/api/devices/${ctx.device.id}/metrics?range=1h`); } catch { return; }
  if (ctx !== dpCurrent || !targets.cpu.isConnected) return;
  const P = window.dokuDevicePage;
  const label = data.range === "1h" ? "letzte Stunde" : "letzte 24 Stunden";
  ranges.forEach((el) => { el.textContent = label; });
  const draw = (key) => {
    const el = targets[key];
    if (!el) return;
    const p = P.sparkPath((data.points || []).map((x) => x[key]));
    el.innerHTML = p ? `<svg class="spark" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true">
      <line class="spark-base" x1="0" y1="${p.base}" x2="200" y2="${p.base}"></line>
      <polygon class="spark-area" points="${p.area}"></polygon><polyline class="spark-line" points="${p.line}"></polyline></svg>`
      : `<p class="m-0 text-xs muted">Keine Messwerte in diesem Zeitraum.</p>`;
  };
  draw("cpu");
  draw("mem");
}

function dpKv(label, value, { html = false, mono = false } = {}) {
  const has = value !== null && value !== undefined && String(value).trim() !== "";
  if (!has) return "";
  return `<dt>${escapeHtml(label)}</dt><dd${mono ? ' class="mono"' : ""}>${html ? value : escapeHtml(String(value))}</dd>`;
}
function dpSec(ok, text) {
  const state = ok === null || ok === undefined ? "unknown" : ok ? "ok" : "bad";
  const mark = state === "ok" ? "✓" : state === "bad" ? "!" : "–";
  const cls = state === "ok" ? "st-text st-ok is-quiet" : state === "bad" ? "st-text st-warn" : "muted";
  return `<span class="${cls}"><span aria-hidden="true">${mark}</span></span> ${escapeHtml(text || (state === "ok" ? "aktiv" : state === "bad" ? "nicht aktiv" : "unbekannt"))}`;
}

function dpInfoCardHtml(ctx) {
  const d = ctx.device;
  const a = ctx.agent;
  const cid = ctx.customerId;
  const m = ctx.data ? ctx.data.metrics : null;
  const inv = ctx.data && ctx.data.liveInventory ? ctx.data.liveInventory.server || {} : {};
  const agentText = a ? `${a.agent_version || "?"}${a.service_mode ? " · als Dienst" : " · geplante Aufgabe"} · ${agentContact(a).label}` : "";
  const seen = d && ctx.rmm && d.last_seen_at ? d.last_seen_at : null;
  const general = d ? [
    dpKv("Betriebssystem", d.os || inv.os),
    dpKv("Hersteller / Modell", [inv.manufacturer, inv.model].filter(Boolean).join(" ")),
    dpKv("Seriennummer", d.serial || inv.serialNumber ? `<span class="ident">${escapeHtml(d.serial || inv.serialNumber)}</span>` : "", { html: true }),
    dpKv("Gerätetyp", d.geraetetyp),
    dpKv("Kunde", `<a href="#/kunden/${cid}">${escapeHtml(ctx.customer.name)}</a>`, { html: true }),
    dpKv("Standort", [d.location_name, d.standort && d.standort !== d.location_name ? d.standort : ""].filter(Boolean).join(" · ")),
    dpKv("IP-Adresse", d.ip_adresse, { mono: true }),
    dpKv("MAC-Adresse", d.mac_adresse, { mono: true }),
    ctx.rmm && a ? dpKv("Richtlinie", `<a href="${dpHref(ctx, "einstellungen", "richtlinie")}">Einstellungen › Richtlinie</a>`, { html: true }) : "",
    m ? dpKv("Angemeldet", m.logged_on_user || "niemand") : "",
    m ? dpKv("Laufzeit", uptimeText(m.uptime_seconds)) : "",
    dpClockSkew(m),
    // Letzter Lauf und Herkunft schreibt nur der Agent (Collector): ohne rmm.view nicht (der Server lässt sie dann schon weg,
    // Review Welle I – hier zusätzlich, falls ein älterer Server sie noch liefert).
    seen ? dpKv("Zuletzt gemeldet", window.stackFormat.dateTime(d.last_seen_at)) : "",
    ctx.rmm ? dpKv("Quelle", d.last_source) : "",
    // Ohne Agent und im Abgleich als „ohne Agent (begründet)" markiert: Zeichen, Wort und Grund (Paket P6).
    dpKv("Agent", agentText || (d.rmm_exempt ? `○ bewusst ohne Agent — ${d.rmm_exempt_reason || ""}` : "")),
  ] : [
    dpKv("Rechner", a.hostname),
    dpKv("Betriebssystem", a.os),
    dpKv("Gerätetyp (gemeldet)", a.device_type),
    dpKv("IP-Adresse", a.ip_address, { mono: true }),
    dpKv("MAC-Adresse", a.mac_address, { mono: true }),
    dpKv("Standort", a.location_name),
    dpKv("Agent", agentText),
  ];
  const fleet = ctx.fleet;
  const security = m ? `<h3 class="kv-heading">Sicherheit und Patching</h3><dl class="kv-list">
      ${dpKv("Virenschutz", dpSec(m.defender_ok, m.defender_ok ? "Defender aktiv" : m.defender_ok === false ? "Defender nicht aktiv" : ""), { html: true })}
      ${dpKv("Firewall", dpSec(m.firewall_ok), { html: true })}
      ${dpKv("BitLocker", dpSec(m.bitlocker ? /^(aktiv|on\b|an\b|ein\b)/i.test(m.bitlocker) : null, m.bitlocker), { html: true })}
      ${dpKv("Neustart erforderlich", dpSec(m.pending_reboot === true ? false : m.pending_reboot === false ? true : null, m.pending_reboot === true ? "ja" : m.pending_reboot === false ? "nein" : ""), { html: true })}
      ${fleet ? dpKv("Windows-Updates offen", ctx.rmm && a ? `<a href="${dpHref(ctx, "patching", "windows-updates")}">${fleet.patchesOpen ? `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${fleet.patchesOpen}</span>` : "keine"}</a>` : String(fleet.patchesOpen || 0), { html: true }) : ""}
    </dl>` : "";
  const net = inv.domain || (Array.isArray(inv.ipAddresses) && inv.ipAddresses.length) ? `<h3 class="kv-heading">Netzwerk</h3><dl class="kv-list">
      ${dpKv("Domäne", inv.domain)}${dpKv("IP-Adressen", (inv.ipAddresses || []).join(", "), { mono: true })}${dpKv("MAC-Adressen", (inv.macAddresses || []).join(", "), { mono: true })}
    </dl>` : "";
  const backup = d && a && ctx.rmm ? `<h3 class="kv-heading">Datensicherung</h3><div id="dp-ov-backup" class="text-sm">${loadingTextHtml()}</div>` : "";
  const rel = d ? ctx.data.relations || [] : [];
  const doc = d ? `<h3 class="kv-heading">Aus der Dokumentation</h3><dl class="kv-list">
      ${dpKv("Bemerkungen", d.bemerkungen)}
      ${a && (d.username || d.has_secret) ? dpKv("Zugang", `<a href="${dpHref(ctx, "doku")}">${d.has_secret ? "Benutzername und Passwort hinterlegt" : "Benutzername hinterlegt"}</a>`, { html: true }) : ""}
      ${(ctx.data.tags || []).length ? dpKv("Tags", `<span class="tags">${ctx.data.tags.map((t) => `<span class="tag">${escapeHtml(t.name)}</span>`).join("")}</span>`, { html: true }) : ""}
      ${rel.length ? dpKv("Abhängigkeiten", `<ul class="rel-list">${rel.map((x) => `<li class="rel-item"><span class="rel-verb">${x.direction === "in" ? "hängt ab von" : "versorgt"}</span> <a href="#/kunden/${cid}/geraete/${x.related_device_id}">${escapeHtml(x.related_name)}</a>${x.label ? ` <span class="muted">(${escapeHtml(x.label)})</span>` : ""}</li>`).join("")}</ul>`, { html: true }) : ""}
    </dl>
    <div class="dp-ov-tickets"><p class="kv-subhead text-xs muted mb-1 mt-2">Tickets</p><div id="dp-ov-tickets">${loadingTextHtml("Lädt Tickets …")}</div></div>` : "";
  return `<section class="card is-fill dp-info">
    <div class="card-head"><h2>Informationen zum Gerät</h2>${seen ? `<span class="card-meta">Stand ${escapeHtml(window.stackFormat.dateTime(seen))}</span>` : ""}</div>
    <div class="card-scroll">
      <dl class="kv-list">${general.join("")}</dl>
      ${security}${net}${backup}${doc}
    </div>
  </section>`;
}

function dpClockSkew(m) {
  const s = m ? m.clock_skew_seconds : null;
  if (s === null || s === undefined || Math.abs(s) < 120) return "";
  const abs = Math.abs(s);
  const amount = abs < 7200 ? `${Math.round(abs / 60)} min` : `ca. ${String(Math.round(abs / 360) / 10).replace(".", ",")} h`;
  return dpKv("Uhrzeit", `${abs > 300 ? "!" : "–"} geht ${amount} ${s > 0 ? "nach" : "vor"}`);
}

// Kurzstatus Datensicherung im Überblick (Details › Datensicherung zeigt alles).
async function dpLoadBackupShort(ctx) {
  const el = document.getElementById("dp-ov-backup");
  if (!el) return;
  let data;
  try { data = await api(`/api/rmm/backups?deviceId=${encodeURIComponent(ctx.device.id)}`); } catch { el.innerHTML = `<p class="m-0 muted">Nicht verfügbar.</p>`; return; }
  const found = (data.agents || []).filter((a) => a.products.some((p) => ["ok", "not_configured", "error"].includes(p.state)));
  const worst = (data.jobs || [])[0];
  const more = `<a href="${dpHref(ctx, "details", "datensicherung")}">Details</a>`;
  if (worst) el.innerHTML = `<p class="m-0">${bkStatusHtml(worst)} ${escapeHtml(worst.name || "")} · ${more}</p>`;
  else if (found.length) el.innerHTML = `<p class="m-0">${found[0].products.map((p) => `${escapeHtml(BK_PRODUCT_SHORT[p.key] || p.key)}: ${escapeHtml(p.stateLabel)}`).join(" · ")} · ${more}</p>`;
  else el.innerHTML = `<p class="m-0 muted">Kein Sicherungsprogramm gefunden.</p>`;
}

function dpAlarmsCardHtml(ctx) {
  // Alarme sind RMM-Angaben: ohne rmm.view keine Karte — auch kein grünes „Keine offenen Alarme“, das nur das Recht verdeckt.
  if (ctx.kind !== "device" || !ctx.rmm) return "";
  const alerts = ctx.data.alerts || [];
  const d = ctx.device;
  const rows = alerts.map((a) => alertRowHtml({ ...a, customer_id: d.customer_id, general_device_id: d.id, device_name: d.name }, { showCustomer: false, showDevice: false })).join("");
  // Mit Alarmen teilt sich die Karte die Spalte mit den Aktivitäten (beide .is-fill, scrollen innen);
  // ohne bleibt sie eine Zeile hoch.
  if (!alerts.length) {
    return `<section class="card dp-alarms">
      <div class="card-head"><h2>Offene Alarme</h2><span class="card-meta"><a href="${dpHref(ctx, "alarme")}">alle</a></span></div>
      <p class="m-0 text-sm"><span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> Keine offenen Alarme.</span></p>
    </section>`;
  }
  return `<section class="card is-fill dp-alarms">
    <div class="card-head"><h2>Offene Alarme</h2><span class="card-meta">${alerts.length} · <a href="${dpHref(ctx, "alarme")}">alle</a></span></div>
    <div class="card-scroll"><ul class="alert-list">${rows}</ul></div>
  </section>`;
}

// Die Überschrift je Eintrag liefert der Server als `label` (lib/rmm-overview-text.js auditActionHeading) – eine Quelle, keine Tabelle hier (TX-12).
// Befehls-Einträge tragen Befehlscode und Parameter als Rohtext („SERVICE_LIST {…} [check]“): ohne rmm.view nur der Rest.
function dpFeedDetail(x) {
  const d = String(x.detail || "");
  if (!/^command-/.test(x.action || "")) return d;
  return d.replace(/^[A-Z][A-Z0-9_]{2,}\s*/, "").replace(/^\{.*?\}\s*/, "").replace(/\s*\[\w+\]\s*$/, "").trim();
}
function dpFeedHtml(audit, limit) {
  const items = (audit || []).slice(0, limit);
  if (!items.length) return `<p class="m-0 text-sm muted">Für dieses Gerät wurde noch nichts aufgezeichnet.</p>`;
  const P = window.dokuDevicePage;
  return `<ul class="feed-list">${items.map((x) => `<li>
    <div class="feed-head"><span class="feed-glyph" aria-hidden="true">·</span><b>${escapeHtml(x.label || x.action)}</b><time datetime="${escapeHtml(String(x.created_at))}" title="${escapeHtml(window.stackFormat.dateTimeSeconds(x.created_at))}">${escapeHtml(P.feedTime(x.created_at))}</time></div>
    <p>${escapeHtml([dpFeedDetail(x), x.actor || "unbekannt"].filter(Boolean).join(" · "))}</p>
  </li>`).join("")}</ul>`;
}

// Mit rmm.view speist der Feed (rmm-overview-ui.js) die Karte: dieselben deutschen Texte wie der Reiter (Live-Check N1, vorher
// standen hier Aktionscodes wie „command-created“). Ohne das Recht bleibt der Verlauf der Geräteseite.
function dpActivityCardHtml(ctx) {
  if (ctx.kind !== "device") return "";
  const inner = ctx.rmm && typeof renderDeviceActivityCard === "function" ? `<div id="dp-activity-card"></div>` : dpFeedHtml(ctx.data.audit, 15);
  return `<section class="card is-fill dp-activity">
    <div class="card-head"><h2>Aktivitäten</h2><span class="card-meta"><a href="${dpHref(ctx, "aktivitaeten")}">alle</a></span></div>
    <div class="card-scroll">${inner}</div>
  </section>`;
}

// Karte „Zuletzt am Gerät“ (Paket P2 timeline): die letzten 5 Geräte-Ereignisse (Programme, Hardware, Neustarts, Benennung)
// aus rmm-overview-ui.js; „alle“ führt auf Aktivitäten › Gerät. Nur mit rmm.view an einem Doku-Gerät.
function dpRecentCardHtml(ctx) {
  if (ctx.kind !== "device" || !ctx.rmm || typeof renderDeviceRecentCard !== "function") return "";
  return `<section class="card dp-recent">
    <div class="card-head"><h2>Zuletzt am Gerät</h2><span class="card-meta"><a href="${dpHref(ctx, "aktivitaeten")}?kind=device">alle</a></span></div>
    <div id="dp-recent-card"></div>
  </section>`;
}

function dpWireAlerts(ctx, root) {
  if (root.querySelector(".alert-list")) wireAlertActions(root, dpReload);
}

// Doku-Vorschläge (Kap. 54/122): übernehmen, ignorieren, künftig automatisch.
function dpWireSuggestions(ctx, root) {
  root.querySelectorAll(".sugg-row [data-decide]").forEach((btn) => btn.addEventListener("click", async () => {
    const row = btn.closest(".sugg-row");
    row.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await api(`/api/suggestions/${row.dataset.id}/decide`, { method: "POST", body: JSON.stringify({ decision: btn.dataset.decide }) });
    } catch (err) {
      row.querySelectorAll("button").forEach((b) => (b.disabled = false));
      stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      return;
    }
    dpReload();
  }));
}

// --- Details ------------------------------------------------------------------------------------

function dpRenderDetail(ctx, sub, el) {
  const d = ctx.device;
  const a = ctx.agent;
  const m = ctx.data ? ctx.data.metrics : null;
  const card = (title, inner, meta = "") => `<section class="card"><div class="card-head"><h2>${escapeHtml(title)}</h2>${meta ? `<span class="card-meta">${meta}</span>` : ""}</div>${inner}</section>`;
  if (sub === "leistung") {
    const stat = (label, value) => (value === null || value === undefined || value === "" ? "" : `<div class="metric"><small>${escapeHtml(label)}</small><b>${escapeHtml(String(value))}</b></div>`);
    el.innerHTML = `
      ${m ? card("Prozessor und Speicher", `<div class="metric-grid">
        ${stat("Prozessor", dpPct(m.cpu_percent) === null ? "" : `${dpPct(m.cpu_percent)} %`)}
        ${stat("Arbeitsspeicher", dpPct(m.mem_percent) === null ? "" : `${dpPct(m.mem_percent)} %`)}
        ${stat("Arbeitsspeicher gesamt", m.mem_total_gb ? `${dpNum(m.mem_total_gb)} GB` : "")}
        ${stat("Laufzeit", uptimeText(m.uptime_seconds))}
        ${stat("Angemeldet", m.logged_on_user || "niemand")}
      </div>`, `Stand ${escapeHtml(window.stackFormat.dateTime(m.collected_at))}`) : ""}
      ${card("Verlauf", `<div id="dp-perf"></div>`)}`;
    mountDevicePerformance(el.querySelector("#dp-perf"), d.id, "1h");
    return;
  }
  if (sub === "laufwerke") {
    const disks = m && Array.isArray(m.disks) ? m.disks : [];
    el.innerHTML = `
      ${card("Belegung", disks.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards">
        <thead><tr><th scope="col">Laufwerk</th><th scope="col" class="num">Größe</th><th scope="col" class="num">Frei</th><th scope="col">Belegt</th></tr></thead>
        <tbody>${disks.map((dk) => {
          const total = Number(dk.totalGb) || 0;
          const used = total ? Math.round(((total - (Number(dk.freeGb) || 0)) / total) * 100) : 0;
          const t = used >= 92 ? "st-crit" : used >= 85 ? "st-warn" : "";
          return `<tr><th scope="row" data-label="Laufwerk">${escapeHtml(dk.drive || "")}</th><td data-label="Größe" class="num">${dpNum(total)} GB</td><td data-label="Frei" class="num">${dpNum(Number(dk.freeGb) || 0)} GB</td>
            <td data-label="Belegt"><span class="${t ? `st-text ${t}` : ""}">${t === "st-crit" ? "✕ " : t === "st-warn" ? "! " : ""}${used} %</span></td></tr>`;
        }).join("")}</tbody></table></div>` : `<p class="m-0 text-sm muted">${a ? "Noch keine Laufwerke gemeldet." : "Laufwerke meldet der Agent — dieses Gerät hat keinen."}</p>`, m ? `Stand ${escapeHtml(window.stackFormat.dateTime(m.collected_at))}` : "")}
      ${a && ctx.rmm ? card("Zustand der Festplatten (SMART)", `<div id="dp-smart"></div>`) : ""}
      ${a && ctx.rmm ? `<div id="dp-pdisks"></div>` : ""}`;
    if (a && ctx.rmm) renderHardwareTool(el.querySelector("#dp-smart"), a, { part: "disks" });
    dpMountHardware(ctx, el.querySelector("#dp-pdisks"), "disks");
    return;
  }
  if (sub === "netzwerk") {
    const inv = ctx.data && ctx.data.liveInventory ? ctx.data.liveInventory.server || {} : {};
    // Aufwecken: hierher führt das Symbol im Kopf; geweckt wird erst mit dem Knopf (B5).
    const wake = dpCanWake(ctx) ? card("Aufwecken", `<p class="mt-0 text-sm muted measure">Wake-on-LAN: ein anderer Agent am Standort, der gerade online ist, schickt das Weck-Paket an ${a ? "die MAC-Adresse des Agenten" : "die dokumentierte MAC-Adresse"}. Im BIOS und an der Netzwerkkarte muss Wake-on-LAN eingeschaltet sein.</p>
      <button type="button" class="btn btn-secondary btn-sm" id="dp-wake-btn">Jetzt aufwecken</button>`) : "";
    el.innerHTML = `
      ${wake}
      ${card("Netzwerkadapter", `<dl class="kv-list">
        ${d ? dpKv("IP-Adresse (Dokumentation)", d.ip_adresse, { mono: true }) + dpKv("MAC-Adresse (Dokumentation)", d.mac_adresse, { mono: true }) : ""}
        ${a && !d ? dpKv("IP-Adresse", a.ip_address, { mono: true }) + dpKv("MAC-Adresse", a.mac_address, { mono: true }) : ""}
        ${dpKv("IP-Adressen (Agent)", (inv.ipAddresses || []).join(", "), { mono: true })}
        ${dpKv("MAC-Adressen (Agent)", (inv.macAddresses || []).join(", "), { mono: true })}
        ${dpKv("Domäne", inv.domain)}
      </dl>`)}
      ${a && ctx.rmm ? `<div id="dp-nics"></div>` : ""}
      ${a && ctx.rmm && RMM_TOOLS.some((t) => t.key === "netzwerk" && can(t.perm)) ? `<div id="dp-nettool"></div>` : ""}`;
    dpMountHardware(ctx, el.querySelector("#dp-nics"), "nics");
    // Aufwecken (rmm-software-ui.js): mit Agent über dessen MAC, sonst über die dokumentierte.
    wireDeviceWake(el.querySelector("#dp-wake-btn"), d || { id: null }, a);
    const tool = el.querySelector("#dp-nettool");
    if (tool) dpToolPanel(tool, "netzwerk", a);
    return;
  }
  if (sub === "benutzer") {
    el.innerHTML = `
      ${dpBlockedHtml(ctx, "benutzer")}
      ${m ? card("Angemeldet", `<p class="m-0">${escapeHtml(m.logged_on_user || "Kein Benutzer angemeldet")}</p>`, `Stand ${escapeHtml(window.stackFormat.dateTime(m.collected_at))}`) : ""}
      <div id="dp-usertool"></div>`;
    const box = el.querySelector("#dp-usertool");
    if (a.status !== "active") box.innerHTML = `<p class="text-sm muted">Nachricht und Neustart gehen nur an einen aktiven Agenten.</p>`;
    else renderUserTool(box, a);
    return;
  }
  if (sub === "virenschutz" || sub === "datensicherung") {
    const av = sub === "virenschutz";
    el.innerHTML = `<section class="dash-card" id="dp-sec-card">${loadingTextHtml()}</section>
      <div class="empty-state" id="dp-sec-empty" hidden><h2>${av ? "Kein Virenschutz ausgewertet" : "Keine Datensicherung gefunden"}</h2>
        <p>${av ? "Die Überwachung fragt das Gerät ab, sobald es erreichbar ist und die Richtlinie sie einschaltet." : "Am Gerät wurde weder ein Sicherungsjob noch ein bekanntes Sicherungsprogramm gefunden."}</p></div>`;
    const box = el.querySelector("#dp-sec-card");
    (av ? mountDeviceAv(box, d) : mountDeviceBackup(box, d)).then(() => {
      if (box.hidden) el.querySelector("#dp-sec-empty").hidden = false;
    });
    return;
  }
  if (sub === "schwachstellen") return dpRenderVulns(ctx, el);
  if (sub === "system") {
    el.innerHTML = `<div id="dp-system"></div>`;
    dpMountHardware(ctx, el.querySelector("#dp-system"), "system");
    return;
  }
  if (sub === "hyper-v") {
    el.innerHTML = card("Hyper-V", `<div id="dp-vms"></div>`);
    renderHardwareTool(el.querySelector("#dp-vms"), a, { part: "vms" });
    return;
  }
  // Hardware und BIOS: Identität (Dokumentation), Live-Inventar des Agenten — das nur mit rmm.view, ohne das Recht auch kein
  // Platzhalter „dieses Gerät hat keinen“ (Review Welle I: der Server liefert Agent und Inventar dann nicht).
  const identity = d ? [["Seriennummer", d.serial], ["Machine GUID", d.machine_guid], ["SMBIOS UUID", d.smbios_uuid], ["AD ObjectGUID", d.ad_object_guid]].filter(([, v]) => v) : [];
  el.innerHTML = `
    ${d ? card("Identität", identity.length
      ? `<p class="mt-0 text-sm muted">Woran dieses Gerät wiedererkannt wird — auch nach Umbenennung oder Hardwaretausch.</p><dl class="kv-list">${identity.map(([l, v]) => dpKv(l, v, { mono: true })).join("")}</dl>`
      : `<p class="m-0 text-sm muted measure">Für dieses Gerät ist noch keine Identität hinterlegt. Sie entsteht beim ersten Lauf des Collectors — ab dann wird das Gerät auch nach Umbenennung oder Hardwaretausch wiedererkannt statt doppelt angelegt.</p>`) : ""}
    ${ctx.data && ctx.data.liveInventory ? `<section class="card">${liveInventoryHtml(ctx.data.liveInventory)}</section>` : ""}
    ${!d ? card("Vom Agenten gemeldet", `<dl class="kv-list">${dpKv("Rechner", a.hostname)}${dpKv("Betriebssystem", a.os)}${dpKv("Gerätetyp", a.device_type)}${dpKv("Version", a.agent_version)}</dl>`) : ""}
    ${d && ctx.rmm && !(ctx.data && ctx.data.liveInventory) ? card("Live-Inventar", `<p class="m-0 text-sm muted">${a ? "Der Agent hat noch kein Vollinventar geschickt." : "Kommt vom Agenten — dieses Gerät hat keinen."}</p>`) : ""}
    ${a && ctx.rmm ? `<div id="dp-hw"></div>` : ""}`;
  dpMountHardware(ctx, el.querySelector("#dp-hw"), "hardware");
}

// Inventar-Tiefe ab Agent 2.9 (hardware-ui.js): nur mit Agent und rmm.view — ohne das Recht gibt es den Platzhalter gar
// nicht (wie das übrige Live-Inventar), ein Agent vor 2.9 bekommt „nicht gemeldet (ab Agent 2.9)“.
function dpMountHardware(ctx, el, part) {
  if (!el || !ctx.agent || !ctx.rmm || !window.dokuHardware) return;
  window.dokuHardware.mount(el, { customerId: ctx.customerId, agentId: ctx.agent.id, part });
}

// Schwachstellen der Programme auf diesem Gerät (NVD/CISA-Abgleich, software-inventory.js).
async function dpRenderVulns(ctx, el) {
  el.innerHTML = `<section class="card"><div class="card-head"><h2>Schwachstellen</h2><span class="card-meta"><a href="#/rmm/software">Alle Programme und Zuordnungen</a></span></div><div id="dp-vulns">${loadingTextHtml("Lädt Schwachstellen …")}</div></section>`;
  const box = el.querySelector("#dp-vulns");
  let r;
  try { r = await api(`/api/rmm/vulnerabilities?device=${encodeURIComponent(ctx.device.id)}`); } catch (err) { box.innerHTML = rmmErrorHtml(err.message, false); return; }
  // Ein älterer Server kennt den Gerätefilter nicht und liefert alle — dann lieber nichts zeigen.
  if (String(r.device) !== String(ctx.device.id)) {
    box.innerHTML = `<p class="m-0 text-sm muted">Die Liste je Gerät kommt mit der nächsten Server-Aktualisierung. Bis dahin: <a href="#/rmm/software">RMM › Software › Schwachstellen</a>.</p>`;
    return;
  }
  const items = r.items || [];
  box.innerHTML = `
    <p class="mt-0 text-sm muted">Namens- und Versionsabgleich der installierten Programme, kein Scan — „möglich“ heißt: prüfen und aktualisieren.${r.last_check ? ` Zuletzt geprüft ${escapeHtml(window.stackFormat.dateTime(r.last_check))}.` : ""}</p>
    ${items.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards">
      <thead><tr><th scope="col">CVE</th><th scope="col">Programm</th><th scope="col" class="num">CVSS</th><th scope="col">Lage</th></tr></thead>
      <tbody>${items.map((v) => `<tr>
        <th scope="row" data-label="CVE"><span class="mono">${escapeHtml(v.cve_id)}</span><div class="text-xs fw-normal muted">${escapeHtml((v.summary || "").slice(0, 160))}</div></th>
        <td data-label="Programm">${escapeHtml(v.name)} <span class="text-xs mono muted">${escapeHtml(v.version)}</span></td>
        <td data-label="CVSS" class="num">${v.cvss ?? "–"}</td>
        <td data-label="Lage">${v.kev ? rmmStatusBadge("danger", "wird ausgenutzt") : v.cvss >= 9 ? rmmStatusBadge("danger", "kritisch") : v.cvss >= 7 ? rmmStatusBadge("warn", "hoch") : rmmStatusBadge("info", "mittel/niedrig")}</td>
      </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 text-sm"><span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> Keine bekannten Schwachstellen.</span></p>`}`;
}

// --- Alarme, Aktivitäten, Dokumentation --------------------------------------------------------

function dpRenderAlarms(ctx, body) {
  const alerts = ctx.data.alerts || [];
  const d = ctx.device;
  const resolved = typeof WL_STATUS_HASH !== "undefined" ? WL_STATUS_HASH.resolved : "";
  body.innerHTML = `<div class="work-body"><section class="card">
    <div class="card-head"><h2>Alarme dieses Geräts</h2>${ctx.rmm ? `<span class="card-meta"><a href="#/kunden/${ctx.customerId}/alarme${resolved ? `?status=${encodeURIComponent(resolved)}` : ""}">Erledigte Alarme des Kunden</a></span>` : ""}</div>
    ${alerts.length ? `<ul class="alert-list">${alerts.map((a) => alertRowHtml({ ...a, customer_id: d.customer_id, general_device_id: d.id, device_name: d.name }, { showCustomer: false, showDevice: false })).join("")}</ul>`
      : `<p class="m-0 text-sm"><span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> Keine offenen Alarme.</span> <span class="muted">Erledigte stehen unter Aktivitäten und beim Kunden.</span></p>`}
  </section></div>`;
  dpWireAlerts(ctx, body);
}

// Reiter „Aktivitäten“: der Feed aus rmm-overview-ui.js (Befehle und Skripte, Alarme, Updates, Änderungen, Fernsteuerung) ersetzt
// den früheren Verlauf. Ohne rmm.view (die API verlangt es) bleibt der bisherige Verlauf: nur die Änderungen am Gerät.
function dpRenderActivity(ctx, body) {
  if (ctx.rmm && typeof renderDeviceActivity === "function") {
    body.innerHTML = `<div class="work-body" id="dp-activity-host"></div>`;
    // Art und Zeitraum stehen in der Adresse (?kind=…&days=…): Zurück und Neuladen behalten sie (Live-Check N4).
    const query = new URLSearchParams(location.hash.split("?")[1] || "");
    renderDeviceActivity(body.querySelector("#dp-activity-host"), ctx.customerId, ctx.dev, query, dpName(ctx));
    return;
  }
  body.innerHTML = `<div class="work-body"><section class="card">
    <div class="card-head"><h2>Aktivitäten</h2><span class="card-meta">neueste zuerst · <a href="#/verlauf/${ctx.customerId}">Alle Änderungen des Kunden</a></span></div>
    ${dpFeedHtml(ctx.data.audit, 50)}
  </section></div>`;
}

// Reiter „Dokumentation": die Karten der früheren Geräteakte, dazu Dokumente, Verknüpfungen und
// die SNMP-Überwachung (vorher im Überblick).
function dpRenderDoku(ctx, body) {
  body.innerHTML = `<div class="work-body"><div class="device-file-grid">${dpDokuCardsHtml(ctx)}</div></div>`;
  dpWireDoku(ctx, body);
}

// Die Karten der Dokumentation: Reiter „Dokumentation“ (mit Agent) und Überblick (ohne Agent; Tickets stehen dort schon bei den Angaben).
function dpDokuCardsHtml(ctx, { tickets = true } = {}) {
  const d = ctx.device;
  const cid = ctx.customerId;
  return `
    <section class="card" data-fold="zugaenge"><h2>Zugänge</h2>${renderAccessCard(d)}</section>
    <section class="card" data-fold="verknuepfung"><h2>Schrank</h2><div id="device-file-link">${loadingTextHtml("Lädt Verknüpfung …")}</div></section>
    ${tickets ? `<section class="card" data-fold="tickets"><h2>Tickets</h2><div id="device-file-tickets">${loadingTextHtml("Lädt Tickets …")}</div></section>` : ""}
    <section class="card" data-fold="runbooks"><h2>Runbooks</h2><div id="device-file-runbooks">${loadingTextHtml("Lädt Durchläufe …")}</div></section>
    <section class="card" data-fold="notfallplan" id="device-file-emergency-card" hidden><h2>Notfallplan</h2><div id="device-file-emergency"></div></section>
    <section class="card" data-fold="ueberwachung"><h2>Überwachung</h2><div id="device-file-monitors">${loadingTextHtml("Lädt Überwachung …")}</div></section>
    <section class="card" data-fold="wissen"><h2>Wissen</h2><div id="device-file-knowledge">${loadingTextHtml("Sucht Wissenseinträge …")}</div></section>
    <section class="card" data-fold="verknuepfungen"><h2>Dokumente und Verknüpfungen</h2>${deviceDocumentsHtml(ctx.data.documents, cid) || ""}<div id="dp-relations"></div></section>
    ${ctx.rmm ? `<section class="card" data-fold="snmp"><div id="dp-snmp"></div></section>` : ""}`;
}
function dpWireDoku(ctx, body) {
  const d = ctx.device;
  const cid = ctx.customerId;
  const key = `g${d.id}`;
  const ip = String(d.ip_adresse || "").trim();
  wireFolds();
  wireSensitiveDisplays(body);
  if (document.getElementById("device-file-tickets")) dpFillTickets(ctx, "device-file-tickets");
  loadEmergencyCard(cid, key);
  const loaded = Promise.allSettled([
    loadRackLinkCard(cid, key, d),
    loadRunbooksCard(cid, key),
    loadMonitorsCard(cid, [ip, d.name].filter(Boolean)),
    loadKnowledgeCard(cid, key, [d.name, d.geraetetyp, d.os].filter(Boolean).join(" ")),
  ]);
  // Geänderte Verknüpfungen: Überblick › Abhängigkeiten beim nächsten Reiterwechsel frisch (L2).
  mountRelations(document.getElementById("dp-relations"), { customerId: cid, type: "general_device", id: d.id, canEdit: meState.canWrite, onChange: dpMarkStale });
  if (ctx.rmm) {
    const snmp = document.getElementById("dp-snmp");
    mountDeviceSnmp(snmp, d, { onlyExisting: !ctx.agent && /windows|mac ?os/i.test(d.os || "") }).then(() => { if (!snmp.innerHTML.trim()) snmp.closest(".card").hidden = true; });
  }
  return loaded;
}

// --- Einstellungen ------------------------------------------------------------------------------

function dpRenderSettings(ctx, sub, el) {
  const d = ctx.device;
  const cid = ctx.customerId;
  if (sub === "richtlinie") {
    // Richtlinie und Rolle bestimmen, welche Schnellaktionen gehen: nach dem Speichern alles frisch.
    el.innerHTML = `<div id="rmm-policy"></div>`;
    mountDevicePolicy(el.querySelector("#rmm-policy"), ctx.data, { onChange: dpReload });
    return;
  }
  if (sub === "agent") {
    // Block „Agent" (app.js agentPanelHtml/wireAgentsView): Inventar/Messwerte jetzt, Dienst neu
    // starten, Quarantäne, Sperren, Deinstallieren, Befehle. Befehle aus Werkzeugen und „Aktionen"
    // landen hier im Verlauf — also die Agenten bei jedem Öffnen frisch holen (L2).
    el.innerHTML = `<div id="dp-agent-block">${loadingTextHtml("Lädt Agent …")}</div>`;
    dpRenderAgentBlock(ctx, el.querySelector("#dp-agent-block"));
    return;
  }
  if (sub === "wartung") {
    el.innerHTML = `
      <section class="card"><div class="card-head"><h2>Wartungsmodus</h2></div><div class="stack" id="dp-maint"></div></section>
      <section class="card"><div class="card-head"><h2>Neustart</h2></div>
        <p class="m-0 text-sm">${ctx.agent ? `Neustart mit Rückfrage an den Benutzer oder sofort: <a href="${dpHref(ctx, "details", "benutzer")}">Details › Benutzer und Anmeldungen</a>. ${dpRebootHint(ctx)}` : "Neustart und Herunterfahren gehen über den Agenten — dieses Gerät hat keinen."}</p>
        <p class="mb-0 mt-2 text-sm muted">Wartungsfenster für Updates und Neustarts legt die Richtlinie fest (Einstellungen › Richtlinie, Kunde › RMM für diesen Kunden).</p>
      </section>`;
    // Wartung beginnen/beenden ändert Kopf-Plakette und Hinweisleiste: danach die ganze Seite neu (L2).
    mountDeviceMaintenance(el.querySelector("#dp-maint"), cid, d.id, d.name, { onChange: dpReload }).then(() => {
      const box = el.querySelector("#dp-maint");
      if (box && !box.innerHTML.trim()) box.innerHTML = `<p class="m-0 text-sm muted">Nicht in Wartung.</p>`;
    });
    return;
  }
  // Allgemein: die Daten der Dokumentation, Bearbeiten, Standort, Tags.
  const tags = ctx.data.tags || [];
  el.innerHTML = `<section class="card">
    <div class="card-head"><h2>Dokumentation</h2>${meState.canWrite ? `<div class="cluster">
      <button type="button" class="btn btn-secondary btn-sm" id="dp-edit-btn">Bearbeiten</button>
      <button type="button" class="btn btn-ghost btn-sm" id="dp-location-btn">Standort zuweisen …</button></div>` : ""}</div>
    <dl class="facts-grid">
      ${fieldHtml("Name", d.name)}
      ${fieldHtml("Gerätetyp", d.geraetetyp)}
      ${fieldHtml("IP-Adresse", d.ip_adresse)}
      ${fieldHtml("MAC-Adresse", d.mac_adresse, "mono")}
      ${fieldHtml("Betriebssystem", d.os)}
      ${fieldHtml("Standort", d.location_name || d.standort)}
      ${fieldHtml("Benutzername", ctx.data.canViewSecrets ? d.username : "—")}
      ${fieldHtml("Bemerkungen", d.bemerkungen)}
    </dl>
    <h3 class="kv-heading">Tags</h3>
    ${tags.length ? `<div class="tags">${tags.map((t) => `<span class="tag">${escapeHtml(t.name)}</span>`).join("")}</div>` : `<p class="m-0 text-sm muted">Keine Tags${meState.canWrite ? " — vergeben über „Bearbeiten“ oder die Sammelaktion der Geräteliste" : ""}.</p>`}
  </section>`;
  el.querySelector("#dp-edit-btn")?.addEventListener("click", () => openDeviceEditDialog(cid, d.id));
  el.querySelector("#dp-location-btn")?.addEventListener("click", () => openBulkLocationDialog(cid, [d.id], dpReload));
}

// Block „Agent": alle Agenten dieses Geräts bzw. der eine Agent einer „nur Agent"-Zeile. Neustart
// steht im Werkzeug „Benutzer" (Details), Freigeben in der Hinweisleiste.
async function dpRenderAgentBlock(ctx, box) {
  const cid = ctx.customerId;
  let agents = ctx.agents;
  try {
    const items = (await api(`/api/customers/${cid}/agents`)).items || [];
    agents = ctx.kind === "device"
      ? items.filter((a) => a.general_device_id === ctx.device.id && a.status !== "revoked")
      : items.filter((a) => a.id === ctx.agent.id);
  } catch { /* dann der Stand der Seite */ }
  if (!box.isConnected) return;
  box.innerHTML = deviceAgentBlockHtml(cid, agents);
  wireAgentsView(cid, dpReload, box);
}

function deviceAgentBlockHtml(customerId, agents) {
  if (!agents.length) return `<p class="text-sm muted">Kein Agent an diesem Gerät.</p>`;
  return `<section class="dash-card" data-agent-block>
    <header class="dash-card-head"><h2>${agents.length === 1 ? "Agent" : `Agenten (${agents.length})`}</h2></header>
    ${agents.map((a) => agentPanelHtml(customerId, a)).join("")}
  </section>`;
}

// --- Schrankgerät ohne Doku-Datensatz (r<id>): eigene Seite mit eigenem Kopf, wie die Agent-Geräteseite ----------

async function renderRackDevicePage(customerId, rackDeviceId) {
  dpEnterPlace(`${customerId}:r${rackDeviceId}`);
  const token = dpRouteToken();
  view.innerHTML = loadingHtml("Lädt Schrankgerät …");
  let detail;
  try {
    detail = await api(`/api/devices/${rackDeviceId}/detail`);
  } catch (err) {
    if (dpRouteMoved(token)) return;
    // Eigene Seite ohne Kundenrahmen (DK-03): Kopf mit H1 aus routeNoticeHtml, 403 getrennt von „gibt es nicht“ (Schlussreview W3).
    if (err && err.status === 403) { view.innerHTML = accessOrMissingHtml(err); return; }
    const missing = !err || err.status === 404;
    const list = `#/kunden/${escapeHtml(customerId)}/geraete`;
    view.innerHTML = `${pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], ["Geräte", list], missing ? "Nicht gefunden" : "Fehler"],
      titleHtml: missing ? "Gerät nicht gefunden" : "Gerät konnte nicht geladen werden",
      introHtml: missing ? "Dieses Schrankgerät gibt es nicht (mehr)." : escapeHtml(err.message || "Die Anfrage ist fehlgeschlagen."),
    })}
      <div class="empty-state" id="route-error-state" data-status="${missing ? 404 : escapeHtml(String(err.status || ""))}">
        <h2>Wie geht es weiter?</h2>
        <p>${missing ? "Die Adresse ist veraltet oder das Gerät wurde entfernt. In der Geräteliste des Kunden findest du weiter." : "Lade die Seite neu oder versuch es später noch einmal."}</p>
        <a class="btn btn-primary" href="${list}">Zur Geräteliste</a>
      </div>`;
    return;
  }
  if (dpRouteMoved(token)) return;
  // Verknüpft: die Seite des Doku-Geräts. Anderer Kunde: in dessen Rahmen (Review N2).
  if (detail.linkedGeneralDevice && detail.linkedGeneralDevice.id) {
    window.location.replace(`#/kunden/${customerId}/geraete/${detail.linkedGeneralDevice.id}`);
    return;
  }
  if (detail.device && detail.device.customer_id && String(detail.device.customer_id) !== String(customerId)) {
    window.location.replace(`#/kunden/${detail.device.customer_id}/geraete/r${rackDeviceId}`);
    return;
  }
  const { customer } = await api(`/api/customers/${customerId}`);
  if (dpRouteMoved(token)) return;
  setHeaderPath([customer.name, `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete`], detail.device ? detail.device.name : "Schrankgerät");
  setShellCustomer(customer);
  view.innerHTML = `<div class="dev-detail" id="dp-rack"></div>`;
  await renderRackDeviceFile(customerId, customer, `r${rackDeviceId}`, detail, { container: document.getElementById("dp-rack") });
}
