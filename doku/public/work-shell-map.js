// work-shell-map.js — reine Logik der Arbeitsfläche (Ninja-Rahmen Welle 1, 2026-09-30): welche Adresse
// volle Breite bekommt, welcher Eintrag der Seitenleiste aktiv ist, was in „Zuletzt besucht"
// geschrieben wird, wie ein Stern (data-fav) gelesen wird und welche Einträge die Leiste zeigt.
// Ohne DOM, geprüft in work-shell-map.test.js (window.dokuWorkShell im Browser, module.exports in Node).
(function (root) {
  "use strict";

  const ID = "[1-9]\\d{0,8}";
  const FAV_CUSTOMER = new RegExp(`^customer:(${ID})$`);
  const FAV_DEVICE = new RegExp(`^device:(${ID}):(${ID}|a${ID}|agent-${ID}|r${ID})$`);
  const FAV_PLACE = new RegExp(`^(rack|room):(${ID})$`);
  const DEVICE_KEY = new RegExp(`^(?:${ID}|a${ID}|agent-${ID}|r${ID})$`);

  // Hash → { parts, query }. Alles vor „?" ist der Pfad; ein leerer Hash ist die Startansicht.
  function parseHash(hash) {
    const raw = String(hash || "").replace(/^#/, "");
    const qi = raw.indexOf("?");
    const path = qi < 0 ? raw : raw.slice(0, qi);
    const query = new URLSearchParams(qi < 0 ? "" : raw.slice(qi + 1));
    return { parts: path.split("/").filter(Boolean), query };
  }

  // Volle Breite (main.page-work): der RMM-Bereich, alles unter einem Kunden und die Schrank- und Raumansichten (die
  // Zeichnung und die Kabelübersicht am rechten Rand brauchen den Platz). Kundenliste, Datenpflege und Start bleiben schmal.
  function isWorkRoute(hash) {
    const { parts } = parseHash(hash);
    if (parts[0] === "rmm") return true;
    if (parts[0] === "raum" || parts[0] === "schrank") return true;
    return parts[0] === "kunden" && parts.length >= 2 && /^\d+$/.test(parts[1]);
  }

  // Die Adressen der RMM-Konfiguration: jede Seite mit der Seitenleiste „RMM-Einstellungen".
  // Alles andere unter #/rmm, das nicht Dashboard, Geräte oder Alarme ist, gehört dorthin. Die Reiter des
  // Dashboards heißen kunden, patching, programme (Software) und aktivitaeten; #/rmm/software bleibt der
  // Softwarekatalog der Konfiguration und gehört zu „Konfiguration".
  const RMM_DASHBOARD_PAGES = new Set(["kunden", "patching", "programme", "aktivitaeten", "monatsberichte"]);

  // Aktiver Eintrag der Seitenleiste zu einer Adresse: { key, exact }. exact = die Seite ist genau
  // die des Eintrags (aria-current="page"), sonst liegt sie darunter (aria-current="true").
  function activeNav(hash) {
    const { parts, query } = parseHash(hash);
    const [a, b] = parts;
    if (!a) return { key: "kunden", exact: true };
    if (a === "kunden") return { key: "kunden", exact: parts.length === 1 };
    // Kunden-Starter gehört zu „Kunden“ (Einstieg „Neuen Kunden einrichten“), nie exakt.
    if (a === "kunde-einrichten") return { key: "kunden", exact: false };
    // Schrank und Raum gehören zu einem Kunden.
    if (a === "schrank" || a === "raum") return { key: "kunden", exact: false };
    if (a === "fristen") return { key: "fristen", exact: parts.length === 1 };
    if (a === "verlauf") return { key: "verlauf", exact: parts.length === 1 };
    if (a === "einstellungen") return { key: "einstellungen", exact: parts.length === 1 };
    if (a === "rmm") {
      if (!b) {
        if (query.get("ansicht") === "geraete") return { key: "geraete", exact: true };
        return { key: "dashboard", exact: true };
      }
      if (b === "geraete") return { key: "geraete", exact: parts.length === 2 };
      if (b === "alarme") return { key: "alarme", exact: parts.length === 2 };
      if (b === "vorfaelle") return { key: "alarme", exact: false };
      if (b === "abgleich") return { key: "abgleich", exact: parts.length === 2 };
      if (RMM_DASHBOARD_PAGES.has(b)) return { key: "dashboard", exact: false };
      return { key: "konfiguration", exact: b === "konfiguration" && parts.length === 2 };
    }
    return { key: null, exact: false };
  }

  // Was beim Öffnen einer Adresse in „Zuletzt besucht" gehört: ein Gerät (Schlüssel wie in der Adresse: Zahl,
  // agent-<id> für einen Agenten ohne Gerät, r<id>; die Kurzform a<id> wird agent-<id>) oder sonst der Kunde.
  // Sonst null (Liste, RMM, Datenpflege).
  const deviceKeyOf = (key) => (/^a[1-9]/.test(key) ? `agent-${key.slice(1)}` : key);
  function historyTarget(hash) {
    const { parts } = parseHash(hash);
    // Schrank und Raum (seit 2026-12-23): wer täglich denselben Schrank patcht, findet ihn hier wieder.
    if ((parts[0] === "schrank" || parts[0] === "raum") && /^[1-9]\d{0,8}$/.test(parts[1] || "")) return { kind: parts[0] === "schrank" ? "rack" : "room", ref: parts[1] };
    if (parts[0] !== "kunden" || parts.length < 2 || !/^[1-9]\d{0,8}$/.test(parts[1])) return null;
    if (parts[2] === "geraete" && parts[3] && DEVICE_KEY.test(parts[3])) {
      return { kind: "device", ref: `${parts[1]}:${deviceKeyOf(parts[3])}` };
    }
    if (parts[2] === "abbau") return null;
    return { kind: "customer", ref: parts[1] };
  }

  // data-fav="customer:33" | "device:33:513" | "device:33:agent-12" (auch a12) → { kind, ref, key } oder null.
  function parseFav(attr) {
    const s = String(attr || "").trim();
    let m = FAV_CUSTOMER.exec(s);
    if (m) return { kind: "customer", ref: m[1], key: `customer:${m[1]}` };
    m = FAV_DEVICE.exec(s);
    if (m) {
      const key = deviceKeyOf(m[2]);
      return { kind: "device", ref: `${m[1]}:${key}`, key: `device:${m[1]}:${key}` };
    }
    m = FAV_PLACE.exec(s);   // rack:32, room:3
    if (m) return { kind: m[1], ref: m[2], key: `${m[1]}:${m[2]}` };
    return null;
  }
  const favKey = (item) => `${item.kind}:${item.ref}`;

  // Die Einträge der Seitenleiste. can: Rechtsprüfung der App (can("rmm.view")). Ohne RMM-Recht nur
  // Kunden und Datenpflege; Favoriten/Verlauf kommen vom Server (der lässt Agenten ohne Recht weg).
  const NAV_ITEMS = [
    { key: "dashboard", label: "RMM-Lagebild", href: "#/rmm", icon: "dash", rmm: true },
    { key: "geraete", label: "Geräte", href: "#/rmm/geraete", icon: "devices", rmm: true },
    { key: "alarme", label: "Alarme", href: "#/rmm/alarme", icon: "alert", rmm: true, count: true },
    // Inventar-Abgleich (Paket P6): Agenten ohne Gerät, Geräte ohne Agent, Konflikte. Symbol aus work-shell-ui.js.
    { key: "abgleich", label: "Agent-Zuordnung", href: "#/rmm/abgleich", icon: "match", rmm: true },
    { key: "kunden", label: "Kunden", href: "#/kunden", icon: "building" },
    // Arbeitsliste: was bei allen Kunden demnächst abläuft (vorher Datenpflege › Fristen und Abläufe).
    { key: "fristen", label: "Fristen", href: "#/fristen", icon: "clock" },
    { key: "konfiguration", label: "RMM-Einstellungen (alle Kunden)", href: "#/rmm/konfiguration", icon: "gear", rmm: true },
  ];
  const NAV_BOTTOM = [
    { key: "verlauf", label: "Änderungsverlauf", href: "#/verlauf", icon: "log" },
    // Kurz, damit die Seitenleiste nicht kürzt (H1 und Krümel heißen weiter „Dokumentations-Einstellungen“).
    { key: "einstellungen", label: "Doku-Einstellungen", href: "#/einstellungen", icon: "tool" },
  ];

  function navModel({ can, hash, alerts }) {
    const cur = activeNav(hash);
    const allowed = (it) => !it.rmm || (typeof can === "function" && can("rmm.view"));
    const build = (it) => ({
      key: it.key, label: it.label, href: it.href, icon: it.icon,
      current: cur.key === it.key ? (cur.exact ? "page" : "true") : null,
      count: it.count && Number.isFinite(alerts) && alerts > 0 ? alerts : 0,
    });
    return { main: NAV_ITEMS.filter(allowed).map(build), bottom: NAV_BOTTOM.filter(allowed).map(build) };
  }

  // Zahl für die Anzeige: 1–99 wörtlich, darüber „99+".
  function countLabel(n) {
    return n > 99 ? "99+" : String(n);
  }

  const api = { parseHash, isWorkRoute, activeNav, historyTarget, parseFav, favKey, navModel, countLabel, NAV_ITEMS, NAV_BOTTOM };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuWorkShell = api;
})(typeof window !== "undefined" ? window : globalThis);
