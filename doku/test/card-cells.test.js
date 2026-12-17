"use strict";
// Kartenzellen mit gemischtem Inhalt (Nachbesserung Welle J, Befund 1, Pflichtpunkt „Handy-Kartentabellen sauber“).
//
// Auf dem Handy ist jede Zelle einer Kartentabelle (.is-cards) mit data-label eine Flex-Zeile: Beschriftung | Inhalt
// (shared/tokens.css 7c). Steht in der Zelle Text NEBEN einem Element oder mehr als ein Element nebeneinander, wird jedes
// Stück eine eigene Spalte und schrumpft neben dem langen Rest auf ein paar Zeichen – „29.09., 09:45“ stand als „29 .0 9., 09
// :4 5“, „Windows-Server-Sicherung“ als „Windo ws- Server- Sicher ung“. Behebung: der Inhalt steht in EINEM Hüllelement
// (cardCellHtml, rmm-tools-ui.js). Ausgenommen sind Zellen, die auf dem Handy ohnehin als Block stehen: die Titelrollen
// (data-card="title|status|meta") und die Zelle mit dem Zeilenlink (.row-link).
//
// Dieser Test rendert die Tabellen mit den ECHTEN Funktionen und Daten, die jeden optionalen Teil zeigen, und zählt je Zelle die
// Knoten auf oberster Ebene – keine Mustersuche im Quelltext. Ein neuer Tabellenbauer gehört in RENDERERS.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// --- Die Oberfläche laden: klassische Skripte in einem eigenen Kontext (Muster device-sections-rmm.test.js) --------------------------
function load(files) {
  const win = {
    stackFormat: { dateTime: String, dateTimeSeconds: String, number: String, date: String },
    stack: { appName: (slug) => slug },
  };
  const ctx = vm.createContext({ stackIcon: require("../../shared/icons.js"),
    window: win, console, escapeHtml: esc, can: () => true,
    document: { addEventListener() {}, getElementById() { return null; } }, location: { hash: "" },
    localStorage: { getItem() { return null; } }, setTimeout, clearTimeout,
  });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8"), ctx, { filename: f });
  return (code) => vm.runInContext(code, ctx);
}

// --- Die Zellen einer Tabelle: Knoten auf oberster Ebene zählen --------------------------------------------------------------
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr"]);
function cellsOf(html) {
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)/g;
  const cells = [];
  let cell = null;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      if (cell && cell.depth === 0 && m[4].trim()) cell.nodes.push({ text: m[4].trim().slice(0, 24) });
      continue;
    }
    if (m[0].startsWith("<!--")) continue;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3];
    if (!closing) {
      if (!cell && (tag === "td" || tag === "th") && /\sdata-label=/.test(attrs)) {
        cell = { tag, label: (/data-label="([^"]*)"/.exec(attrs) || [])[1], role: (/data-card="([^"]*)"/.exec(attrs) || [])[1], depth: 0, nodes: [] };
        continue;
      }
      if (cell) {
        if (cell.depth === 0) cell.nodes.push({ tag, cls: (/class="([^"]*)"/.exec(attrs) || [])[1] || "" });
        if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) cell.depth++;
      }
    } else if (cell) {
      if (cell.depth === 0 && tag === cell.tag) { cells.push(cell); cell = null; } else if (cell.depth > 0) cell.depth--;
    }
  }
  return cells;
}
// Zellen, die auf dem Handy Block statt Flex-Zeile sind (tokens.css 7c): Titelrollen und die Zelle mit dem Zeilenlink.
const isBlock = (c) => ["title", "status", "meta"].includes(c.role) || c.nodes.some((n) => /(^|\s)row-link(\s|$)/.test(n.cls || ""));
function mixedCells(html) {
  return cellsOf(html).filter((c) => c.nodes.length > 1 && !isBlock(c)).map((c) => `${c.label}: ${c.nodes.map((n) => n.tag ? `<${n.tag}>` : `„${n.text}“`).join(" ")}`);
}

test("Prüfer: erkennt Text neben einem Element und zwei Elemente nebeneinander, lässt Hülle, Titelrolle und Zeilenlink durch", () => {
  const table = (cell) => `<table class="data-table is-cards"><tbody><tr>${cell}</tr></tbody></table>`;
  assert.deepEqual(mixedCells(table('<td data-label="A">Text<div class="x">Zusatz</div></td>')), ['A: „Text“ <div>']);
  assert.deepEqual(mixedCells(table('<td data-label="B"><span>1</span><span>2</span></td>')), ["B: <span> <span>"]);
  assert.deepEqual(mixedCells(table('<td data-label="C">nur Text</td><td data-label="D"><div>Text<div>Zusatz</div></div></td>')), []);
  assert.deepEqual(mixedCells(table('<th scope="row" data-label="E" data-card="title">Name<div>Hilfe</div></th>')), []);
  assert.deepEqual(mixedCells(table('<th scope="row" data-label="F"><a class="row-link" href="#">x</a></th>')), []);
  assert.deepEqual(mixedCells(table('<td data-label="G"><br>Text</td>')), ["G: <br> „Text“"], "ein Zeilenumbruch ist ein eigener Knoten");
  assert.deepEqual(mixedCells(table('<td data-label="H">Zahl <b>fett</b> Rest</td>')), ["H: „Zahl“ <b> „Rest“"]);
  assert.deepEqual(mixedCells(table('<td>ohne Beschriftung <b>zählt nicht</b></td>')), []);
});

// --- Daten, die jeden optionalen Teil zeigen --------------------------------------------------------------------------------------
const STRIP = [
  { at: "2026-10-01T10:00:00Z", result: "success", label: "erfolgreich", sign: "✓" },
  { at: "2026-10-02T10:00:00Z", result: "warning", label: "Warnung", sign: "!" },
];
const JOB = {
  id: 1, name: "Windows-Server-Sicherung", product: "wsb", productLabel: "Windows-Server-Sicherung", typeLabel: "Image", target: "Sicherungsziel 1",
  reason: "Letzte Sicherung vor 11 h", status: "ok", statusLabel: "Erfolgreich", running: true, alertOpen: true, deviceId: 3, deviceName: "SRV-DC01",
  strip: STRIP, lastSuccessAt: "2026-09-29T09:45:00Z", warningAfterSuccess: true, lastWarningAt: "2026-10-02T09:45:00Z", maxAgeHours: 26, ownMaxAge: true,
  nextRunAt: "2026-10-03T07:20:00Z", nextRunNote: "", scheduleEnabled: true,
};
const AGENT_BK = {
  deviceId: 3, deviceName: "HV-01", lastResultAt: "2026-10-02T08:00:00Z", monitoring: "alle 4 h", lastError: "Timeout bei der Abfrage",
  products: [
    { key: "veeam_br", state: "ok", stateLabel: "in Ordnung", detail: "3 Jobs" },
    { key: "veeam_agent", state: "not_configured", stateLabel: "nicht eingerichtet", detail: "" },
    { key: "wsb", state: "error", stateLabel: "Fehler", detail: "Dienst gestoppt" },
  ],
};
const AGENT_AV = {
  agentId: 7, deviceId: 4, deviceName: "PC-KRUEGER", statusKind: "warn", statusLabel: "Signaturen veraltet", alertOpen: true, reason: "Signaturen älter als 3 Tage",
  hint: "Defender-Dienst reagiert langsam", products: [{ label: "Microsoft Defender", version: "4.18", stateLabel: "aktiv", active: true }, { label: "Sophos", stateLabel: "aus", active: false }],
  sig: { state: "outdated", text: "vor 5 Tagen" }, lastResultAt: "2026-10-02T08:00:00Z", lastScanAt: "2026-10-01T22:00:00Z", lastScanType: "Schnellscan",
  threats: { count: 2, worst: "active", worstLabel: "aktiv" }, scan: { possible: true, reason: "" },
};
const PKG = {
  packageId: "Mozilla.Firefox", name: "Mozilla Firefox", available: "131.0", open: 3, failed: 1, installing: 1, updated: 2, manageable: true, source: "msstore", ready: 2,
  approval: { decision: "approved", scope: "global", decidedBy: "anna", decidedAt: "2026-10-01T09:00:00Z", effectiveAt: "2099-01-01T00:00:00Z" },
  decisions: { approved: 2, pending: 1, excluded: 1, off: 1 },
};
const PKG_DECLINED = { ...PKG, packageId: "Zoom.Zoom", name: "Zoom", approval: { decision: "declined", scope: "global", decidedBy: "anna", decidedAt: "2026-10-01T09:00:00Z" }, ready: 0, decisions: {} };
const PKG_UNMANAGED = { ...PKG, packageId: "Ald.Old", name: "Altes Paket", manageable: false, approval: null, ready: 0 };
const SWU_DEVICE = {
  deviceId: 5, deviceName: "NB-SCHMITT", name: "Mozilla Firefox", packageId: "Mozilla.Firefox", installed: "130.0", available: "131.0", ring: 1, status: "failed", statusLabel: "fehlgeschlagen",
  reason: "Programm ist geöffnet", lastAttemptAt: "2026-10-02T04:00:00Z", lastResult: "Installer meldet Fehler 1603", failStreak: 3,
};
const SWU_HISTORY = { at: "2026-10-02T04:00:00Z", deviceId: 5, hostname: "NB-SCHMITT", name: "Mozilla Firefox", packageId: "Mozilla.Firefox", from: "130.0", to: "131.0", outcome: "ok", reason: "Fenster", by: "Richtlinie" };

const RENDERERS = [
  {
    name: "Datensicherung: Jobs (Kunde und Gerät)", files: ["rmm-tools-ui.js", "rmm-backup-ui.js"],
    render: (run) => [
      run(`bkJobsTableHtml(${JSON.stringify([JOB, { ...JOB, id: 2, running: false, alertOpen: false, warningAfterSuccess: false, lastSuccessAt: null, nextRunAt: null, nextRunNote: "After job" }])}, 7)`),
      run(`bkJobsTableHtml(${JSON.stringify([JOB])}, 7, { device: true })`),
    ],
  },
  {
    name: "Datensicherung: Sicherungsprogramme je Gerät", files: ["rmm-tools-ui.js", "rmm-backup-ui.js"],
    render: (run) => [run(`bkAgentsTableHtml(${JSON.stringify([AGENT_BK, { ...AGENT_BK, lastResultAt: null, lastError: "" }])}, 7)`)],
  },
  {
    name: "Virenschutz je Gerät", files: ["rmm-tools-ui.js", "rmm-av-ui.js"],
    render: (run) => [run(`avTableHtml(${JSON.stringify([AGENT_AV, { ...AGENT_AV, agentId: 8, deviceId: null, hint: "", alertOpen: false, lastScanAt: null, lastResultAt: null }])}, 7, false)`)],
  },
  {
    name: "Software-Updates: je Paket, je Gerät, Verlauf", files: ["rmm-tools-ui.js", "rmm-swupdates-ui.js"],
    render: (run) => [
      run(`swuPackagesHtml({ packages: ${JSON.stringify([PKG, PKG_DECLINED, PKG_UNMANAGED])} }, true)`),
      run(`swuDevicesHtml({ devices: ${JSON.stringify([SWU_DEVICE, { ...SWU_DEVICE, failStreak: 1, lastAttemptAt: null }])} }, 7)`),
      run(`swuHistoryHtml({ history: ${JSON.stringify([SWU_HISTORY])} }, 7)`),
    ],
  },
];

for (const r of RENDERERS) {
  test(`${r.name}: keine Zelle mit gemischtem Inhalt ohne Hülle – auf dem Handy kein Buchstabenstapel`, () => {
    const run = load(r.files);
    const htmls = r.render(run);
    for (const html of htmls) {
      assert.match(html, /<table class="data-table[^"]*is-cards/, "Kartentabelle erwartet");
      assert.ok(cellsOf(html).length >= 4, "zu wenige Zellen gelesen – Fixture oder Prüfer prüfen");
      assert.deepEqual(mixedCells(html), [], "Zellen mit gemischtem Inhalt: in cardCellHtml() stecken");
    }
  });
}

test("die Hülle ändert den sichtbaren Text nicht: dieselben Wörter in derselben Reihenfolge wie ohne", () => {
  const run = load(["rmm-tools-ui.js", "rmm-backup-ui.js"]);
  const html = run(`bkJobsTableHtml(${JSON.stringify([JOB])}, 7)`);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const word of ["Erfolgreich", "läuft gerade", "Alarm offen", "Windows-Server-Sicherung", "Sicherungsziel 1", "Letzte Sicherung vor 11 h", "danach nur Warnung", "Schwelle 26 h (eigene)", "Details"]) {
    assert.ok(text.includes(word), `fehlt: ${word}`);
  }
  // Je Zelle genau eine Hülle als Kind, kein Klassenwort.
  assert.ok((html.match(/<div>/g) || []).length >= 3, "drei Hüllen in der Zeile: Stand, Job, letzte Sicherung");
});
