// Paket rmm-im-ticket (D4): Karte „Gerät“ in der rechten Spalte der Ticketakte
// (public/device-card.js). Reine Abbildung Antwort → Markup und Übergabe-Adressen, ohne DOM:
// Wörter statt nur Farbe, Knöpfe je Recht und Online-Zustand, Adressen aus der Basis-Adresse der
// App (nie ein Hostname im Code), Parameter streng geprüft, nichts aus doku wird als Markup gelesen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const C = require("../public/device-card.js");

const CENTRAL = "11111111-2222-3333-4444-555555555555";
const BASE = "https://doku.example.test";
const TICKET = { id: 17, number: 1042, deviceKey: "g12", deviceName: "FW-01", customerCentralId: CENTRAL };
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const fmt = { dateTime: (v) => `[${v}]` };

const BRIEF = {
  key: "g12", name: "FW-01", kind: "Firewall", os: "FreeBSD 14", ip: "10.10.0.77",
  customer: { centralId: CENTRAL, name: "Musterbau GmbH" }, location: "Zentrale Ulm",
  agent: { word: "online", state: "online", online: true, hostname: "FW-01", version: "2.7.3", lastContactAt: "2026-10-01T11:58:00.000Z" },
  pendingReboot: false,
  alerts: { total: 1, items: [{ id: 9, severity: "critical", severityWord: "kritisch", title: "Festplatte C: voll", since: "2026-10-01T10:30:00.000Z", state: "offen" }] },
  activity: [{ at: "2026-10-01T11:30:00.000Z", title: "Windows-Updates installiert" }],
  credentials: { count: 3 },
  can: { remote: true, reboot: true, script: true },
};
const ok = (brief = BRIEF) => ({ available: true, empty: false, brief });
const html = (result, extra = {}) => C.cardHtml({ ticket: TICKET, result, base: BASE, escape: esc, fmt, ...extra });
const hrefs = (h) => [...h.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

// --- Übergabe-Adressen ----------------------------------------------------------------------------
test("handoffUrl: Kunde, Gerät, Herkunft, Ticket und Aktion als Query vor dem Hash, Ziel #/geraet", () => {
  const u = C.handoffUrl(BASE, { customer: CENTRAL, device: "g12", ticketId: 17, ticketNumber: 1042, action: "reboot" });
  assert.equal(u, `${BASE}/?customer=${CENTRAL}&device=g12&from=tickets%3AT-1042&ticket=17&action=reboot#/geraet`);
  const url = new URL(u);
  assert.equal(url.searchParams.get("from"), "tickets:T-1042");
  assert.equal(url.hash, "#/geraet");
});

test("handoffUrl: abgelehnt (null) bei unbekannter Aktion, ungültigem Gerät/Kunde/Ticket und schlechter Basis", () => {
  const ok1 = { customer: CENTRAL, device: "g12", ticketId: 17, ticketNumber: 1042, action: "remote" };
  assert.ok(C.handoffUrl(BASE, ok1));
  for (const bad of [
    { action: "format-c" }, { action: "" }, { action: "reboot&x=1" }, { action: "__proto__" }, { action: "constructor" },
    { device: "12" }, { device: "g0" }, { device: "g1&x=2" }, { device: "" },
    { customer: "" }, { customer: "a b" }, { customer: "../x" },
    { ticketId: 0 }, { ticketId: "17a" }, { ticketId: -1 }, { ticketNumber: 0 }, { ticketNumber: "x" },
  ]) assert.equal(C.handoffUrl(BASE, { ...ok1, ...bad }), null, JSON.stringify(bad));
  for (const base of ["", null, "javascript:alert(1)", "//evil.test", "https://a.test/pfad?x=1", "ftp://x.test", "https://a b.test"]) {
    assert.equal(C.handoffUrl(base, ok1), null, String(base));
  }
  assert.equal(C.handoffUrl(`${BASE}/`, ok1), C.handoffUrl(BASE, ok1), "ein Schrägstrich am Ende der Basis stört nicht");
});

test("deviceUrl: Link zur Geräteakte ohne Übergabe (kein from, kein action)", () => {
  assert.equal(C.deviceUrl(BASE, { customer: CENTRAL, device: "g12" }), `${BASE}/?customer=${CENTRAL}&device=g12#/geraet`);
  assert.equal(C.deviceUrl(BASE, { customer: CENTRAL, device: "x" }), null);
});

test("Kein Hostname und kein Markenname im Code der Karte", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "device-card.js"), "utf8");
  assert.doesNotMatch(src, /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
  assert.doesNotMatch(src, /emha\.app/i);
});

// --- Markup -----------------------------------------------------------------------------------------
test("Karte mit allen Angaben: Felder als Wörter, Zustand mit Zeichen UND Wort, Alarm mit Schwere-Wort, Zugangsdaten nur als Zahl", () => {
  const h = html(ok());
  assert.match(h, /<section class="card[^"]*" id="ticket-device-card"/);
  assert.match(h, /<h2[^>]*>Gerät<\/h2>/);
  assert.match(h, /FW-01/);
  assert.match(h, /Firewall/);
  assert.match(h, /Musterbau GmbH/);
  assert.match(h, /Zentrale Ulm/);
  assert.match(h, /FreeBSD 14/);
  assert.match(h, /10\.10\.0\.77/);
  assert.match(h, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> online<\/span>/);
  assert.match(h, /\[2026-10-01T11:58:00\.000Z\]/, "letzter Kontakt über fmt.dateTime");
  assert.match(h, /<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> nicht nötig<\/span>/);
  assert.match(h, /<span class="st-text st-crit"><span aria-hidden="true">!<\/span> kritisch<\/span>/);
  assert.match(h, /Festplatte C: voll/);
  assert.match(h, /seit \[2026-10-01T10:30:00\.000Z\]/);
  assert.match(h, /Windows-Updates installiert/);
  assert.match(h, /3 vorhanden/);
  assert.doesNotMatch(h, /passwort|secret|token/i);
});

test("Zustandswörter: jedes mit eigenem Zeichen und Wort, offline und Quarantäne nie als „online“", () => {
  const word = (agent) => html(ok({ ...BRIEF, agent: { ...BRIEF.agent, ...agent } }));
  assert.match(word({ state: "delayed", word: "verzögert", online: false }), /<span class="st-text st-warn"><span aria-hidden="true">!<\/span> verzögert<\/span>/);
  assert.match(word({ state: "offline", word: "offline", online: false }), /<span class="st-text st-crit"><span aria-hidden="true">✕<\/span> offline<\/span>/);
  assert.match(word({ state: "never", word: "noch nie gemeldet", online: false }), /st-text st-warn[^>]*><span aria-hidden="true">!<\/span> noch nie gemeldet/);
  assert.match(word({ state: "quarantined", word: "Quarantäne", online: false }), /st-text st-warn[^>]*><span aria-hidden="true">!<\/span> Quarantäne/);
  assert.match(word({ state: "pending", word: "wartet auf Freigabe", online: false }), /wartet auf Freigabe/);
  assert.doesNotMatch(word({ state: "offline", word: "offline", online: false }), /✓<\/span> online/);
  const none = html(ok({ ...BRIEF, agent: null, pendingReboot: null, can: { remote: false, reboot: false, script: false } }));
  assert.match(none, /Kein RMM-Agent/);
});

test("Gesundheitsscore (D1): Zahl UND Stufe mit Zeichen und Wort; ohne Wert keine Zeile", () => {
  const card = (health) => html(ok({ ...BRIEF, health }));
  const crit = card({ score: 42, label: "kritisch", level: "kritisch" });
  assert.match(crit, /<dt>Gesundheit<\/dt><dd><strong>42<\/strong> <span class="muted">von 100<\/span> · <span class="st-text st-crit"><span aria-hidden="true">✕<\/span> kritisch<\/span><\/dd>/);
  assert.match(card({ score: 72, label: "beobachten", level: "beobachten" }), /<strong>72<\/strong>.*<span class="st-text st-warn"><span aria-hidden="true">!<\/span> beobachten<\/span>/);
  assert.match(card({ score: 96, label: "gut", level: "gut" }), /<strong>96<\/strong>.*<span class="st-text st-ok"><span aria-hidden="true">✓<\/span> gut<\/span>/);
  assert.match(card({ score: 50, label: "", level: null }), /<strong>50<\/strong>.*<span class="st-text st-none"><span aria-hidden="true">\?<\/span> unbekannt<\/span>/);
  assert.match(card({ score: 50, label: "<img>", level: "kritisch" }), /&lt;img&gt;/);
  assert.doesNotMatch(html(ok(BRIEF)), /Gesundheit/);
});

test("Ausstehender Neustart: ja mit Warnzeichen, unbekannt ohne Aussage", () => {
  assert.match(html(ok({ ...BRIEF, pendingReboot: true })), /<span class="st-text st-warn"><span aria-hidden="true">!<\/span> ausstehend<\/span>/);
  const unknown = html(ok({ ...BRIEF, agent: null, pendingReboot: null, can: { remote: false, reboot: false, script: false } }));
  assert.doesNotMatch(unknown, /nicht nötig|ausstehend/);
});

test("Alarme und Aktivitäten: Leerfälle als Wort; Mehr-Zahl, wenn nicht alle Alarme sichtbar sind", () => {
  const empty = html(ok({ ...BRIEF, alerts: { total: 0, items: [] }, activity: [] }));
  assert.match(empty, /Keine offenen Alarme/);
  assert.match(empty, /Keine Aktivitäten/);
  const many = html(ok({ ...BRIEF, alerts: { total: 7, items: BRIEF.alerts.items } }));
  assert.match(many, /Offene Alarme \(7\)/);
  assert.match(many, /\+ 6 weitere/);
});

test("Knöpfe: alle drei mit Übergabe-Adresse, wenn Rechte da und Gerät online; dazu „Zur Geräteakte“", () => {
  const h = html(ok());
  const links = hrefs(h);
  const want = (action) => C.handoffUrl(BASE, { customer: CENTRAL, device: "g12", ticketId: 17, ticketNumber: 1042, action });
  assert.ok(links.includes(want("remote")));
  assert.ok(links.includes(want("reboot")));
  assert.ok(links.includes(want("script")));
  assert.ok(links.includes(C.deviceUrl(BASE, { customer: CENTRAL, device: "g12" })));
  assert.match(h, />Fernzugriff<\/a>/);
  assert.match(h, />Neustart anfragen<\/a>/);
  assert.match(h, />Skript ausführen<\/a>/);
  assert.match(h, />Zur Geräteakte<\/a>/);
});

test("Knöpfe je Recht: ohne das Recht fehlt der Knopf ganz (nicht ausgegraut)", () => {
  const only = (can) => html(ok({ ...BRIEF, can: { remote: false, reboot: false, script: false, ...can } }));
  const a = only({ reboot: true });
  assert.doesNotMatch(a, /Fernzugriff/);
  assert.doesNotMatch(a, /Skript ausführen/);
  assert.match(a, /Neustart anfragen/);
  const b = only({ remote: true });
  assert.match(b, /Fernzugriff/);
  assert.doesNotMatch(b, /Neustart anfragen|Skript ausführen/);
  const c = only({});
  assert.doesNotMatch(c, /Fernzugriff|Neustart anfragen|Skript ausführen/);
  assert.match(c, /Zur Geräteakte/);
});

test("Fernzugriff nur, wenn das Gerät online ist: sonst gesperrter Knopf MIT Grund (fokussierbar, kein href)", () => {
  for (const [state, word] of [["offline", "offline"], ["delayed", "verzögert"], ["never", "noch nie gemeldet"], ["quarantined", "Quarantäne"], ["pending", "wartet auf Freigabe"]]) {
    const h = html(ok({ ...BRIEF, agent: { ...BRIEF.agent, state, word, online: false } }));
    assert.match(h, /<button type="button" class="btn btn-ghost btn-sm" aria-disabled="true"[^>]* data-device-why="Fernzugriff gerade nicht verfügbar: [^"]+"[^>]*>Fernzugriff<\/button>/, state);
    assert.ok(!hrefs(h).some((l) => /action=remote/.test(l)), state);
    // Neustart und Skript bleiben Sache von doku (Rechte + Richtlinie dort), sie werden nicht verweigert.
    assert.match(h, /Neustart anfragen<\/a>/, state);
  }
});

test("Gesperrter Fernzugriff: der Grund steht als sichtbarer Text unter den Knöpfen, nicht nur im title", () => {
  for (const [state, word] of [["offline", "Gerät ist offline"], ["delayed", "meldet sich verzögert"], ["never", "noch nie gemeldet"], ["quarantined", "Quarantäne"], ["pending", "wartet auf Freigabe"]]) {
    const h = html(ok({ ...BRIEF, agent: { ...BRIEF.agent, state, word: state, online: false } }));
    const hint = h.match(/<p class="hint device-card-why" id="device-card-remote-why">([^]*?)<\/p>/);
    assert.ok(hint, `${state}: sichtbarer Hinweis`);
    assert.match(hint[1], /Fernzugriff nicht verfügbar: /, state);
    assert.match(hint[1], new RegExp(word), state);
    assert.match(hint[1], /<span aria-hidden="true">!<\/span>/, `${state}: Zeichen vor dem Wort`);
    // Der Knopf verweist darauf (Screenreader, Tastatur); der Hinweis steht NACH den Knöpfen und nur einmal.
    assert.match(h, /<button [^>]*aria-describedby="device-card-remote-why"[^>]*>Fernzugriff<\/button>/, state);
    assert.ok(h.indexOf("device-card-why") > h.indexOf("Zur Geräteakte"), `${state}: unter der Knopfzeile`);
    assert.equal(h.match(/id="device-card-remote-why"/g).length, 1);
    // Kein Doppel aus title und Text für Screenreader.
    assert.doesNotMatch(h, /<button [^>]*\btitle=/, state);
  }
  // Online: kein Hinweis. Ohne Recht: weder Knopf noch Hinweis.
  assert.doesNotMatch(html(ok()), /device-card-why/);
  assert.doesNotMatch(html(ok({ ...BRIEF, agent: { ...BRIEF.agent, state: "offline", online: false }, can: { remote: false, reboot: true, script: true } })), /device-card-why/);
  // Unbekannter Zustand: trotzdem ein Wort.
  const unknown = html(ok({ ...BRIEF, agent: { ...BRIEF.agent, state: "komisch", online: false } }));
  assert.match(unknown, /id="device-card-remote-why">[^]*Fernzugriff nicht verfügbar: Zustand des Geräts unbekannt/);
});

test("Ohne Agent gibt es keine Knöpfe außer „Zur Geräteakte“, auch wenn die Rechte da wären", () => {
  const h = html(ok({ ...BRIEF, agent: null, pendingReboot: null, can: { remote: true, reboot: true, script: true } }));
  assert.doesNotMatch(h, /Fernzugriff|Neustart anfragen|Skript ausführen/);
  assert.match(h, /Zur Geräteakte/);
});

test("Zustände der Karte: lädt, nicht verfügbar (degraded), kein Recht, ohne Kundenstamm", () => {
  const loading = C.cardHtml({ ticket: TICKET, result: null, base: BASE, escape: esc, fmt });
  assert.match(loading, /role="status"/);
  assert.match(loading, /Lädt Gerätedaten/);
  assert.match(loading, /FW-01/);
  const degraded = html({ available: false, degraded: true, word: "Gerätedaten gerade nicht verfügbar" });
  assert.match(degraded, /Gerätedaten gerade nicht verfügbar/);
  assert.match(degraded, /FW-01/, "der Name aus dem Ticket bleibt sichtbar");
  assert.match(degraded, /Zur Geräteakte/);
  assert.doesNotMatch(degraded, /Fernzugriff|Neustart anfragen/);
  const empty = html({ available: true, empty: true, brief: null });
  assert.match(empty, /keine Angaben freigegeben/);
  assert.doesNotMatch(empty, /Zur Geräteakte|Fernzugriff/, "ohne Recht auch kein Weg in die Geräteakte");
  const noCentral = html({ available: false, reason: "keine-central-id" });
  assert.match(noCentral, /nicht an den Kundenstamm angebunden/);
});

test("Markup aus doku wird nie als Markup gelesen: Namen, Titel, Wörter sind escaped", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const h = html(ok({
    ...BRIEF, name: evil, kind: evil, os: evil, ip: evil, location: evil, customer: { centralId: CENTRAL, name: evil },
    agent: { ...BRIEF.agent, word: evil },
    alerts: { total: 1, items: [{ ...BRIEF.alerts.items[0], title: evil, state: evil }] },
    activity: [{ at: "2026-10-01T11:30:00.000Z", title: evil }],
  }), { ticket: { ...TICKET, deviceName: evil } });
  assert.doesNotMatch(h, /<img/);
  assert.match(h, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("Ohne Basis-Adresse (window.stack fehlt) bleibt die Karte lesbar, nur ohne Knöpfe", () => {
  const h = C.cardHtml({ ticket: TICKET, result: ok(), base: null, escape: esc, fmt });
  assert.match(h, /FW-01/);
  assert.doesNotMatch(h, /<a class="btn/);
  assert.doesNotMatch(h, /Fernzugriff|Neustart anfragen|Skript ausführen|Zur Geräteakte/);
});

test("Die Aktionsnamen der Karte sind genau die, die doku kennt (remote, reboot, script)", () => {
  assert.deepEqual(Object.keys(C.ACTIONS).sort(), ["reboot", "remote", "script"]);
});
