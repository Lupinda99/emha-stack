const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  loadHandbook, tableOfContents, chapterPayload, searchHandbook, slugify, foldText, appUrl, PARTS,
} = require("../lib/handbook");

const DIR = path.join(__dirname, "..", "handbuch");
const OPTS = { brandName: "Muster IT", domain: "example.org" };

function tmpHandbook(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-"));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

const HEAD = (extra = "") => `---\ntitel: T\nteil: einstieg\nreihenfolge: 1\nkurz: K\n${extra}---\n`;

test("das mitgelieferte Handbuch lädt ohne Probleme (Links, Anker, Kopfdaten)", () => {
  const hb = loadHandbook(DIR, OPTS);
  assert.deepEqual(hb.problems, []);
  assert.ok(hb.chapters.length >= 10, "zu wenige Kapitel");
  for (const p of PARTS) {
    assert.ok(hb.chapters.some((c) => c.part === p.key), `Teil ${p.key} ist leer`);
  }
});

test("kein fest eingetragener Markenname oder Hostname im Handbuch (Whitelabel)", () => {
  for (const file of fs.readdirSync(DIR)) {
    const text = fs.readFileSync(path.join(DIR, file), "utf8");
    assert.doesNotMatch(text, /emha/i, `${file} nennt die Marke — {{MARKE}} benutzen`);
    assert.doesNotMatch(text, /https?:\/\/[a-z0-9-]+\.[a-z0-9.-]+\.[a-z]{2,}/i, `${file} enthält eine feste Adresse — app:-Link benutzen`);
  }
});

test("Kapitel für Kunden siezen, interne Kapitel duzen", () => {
  const hb = loadHandbook(DIR, OPTS);
  for (const c of hb.chapters) {
    const text = c.body.replace(/`[^`]*`/g, "");
    if (c.audience === "kunde") {
      assert.doesNotMatch(text, /\b(du|dich|dir|dein|deine|deinen|deinem|deiner)\b/i, `${c.slug} duzt`);
      assert.match(text, /\b(Sie|Ihr|Ihre|Ihnen)\b/, `${c.slug} siezt nicht`);
    } else {
      assert.doesNotMatch(text, /\b(Sie können|Ihnen|Ihre)\b/, `${c.slug} siezt, obwohl intern`);
    }
  }
});

test("Suchabschnitte zeigen auf echte Überschriften-Anker", () => {
  const hb = loadHandbook(DIR, OPTS);
  for (const c of hb.chapters) {
    for (const s of c.sections) {
      if (!s.id) continue;
      assert.ok(c.headings.some((h) => h.id === s.id), `${c.slug}: Abschnitt #${s.id} ohne Anker`);
    }
  }
});

test("Kopfdaten werden geprüft", () => {
  assert.throws(() => loadHandbook(tmpHandbook({ "a.md": "ohne kopf" }), OPTS), /Kopfbereich/);
  assert.throws(() => loadHandbook(tmpHandbook({ "a.md": "---\ntitel: T\nteil: gibtsnicht\nreihenfolge: 1\nkurz: K\n---\n" }), OPTS), /teil/);
  assert.throws(() => loadHandbook(tmpHandbook({ "a.md": HEAD("zielgruppe: chef\n") }), OPTS), /zielgruppe/);
  assert.throws(() => loadHandbook(tmpHandbook({ "A b.md": HEAD() }), OPTS), /Dateiname/);
});

test("Links: app:, kapitel: mit Anker, extern; Unbekanntes landet in problems", () => {
  const dir = tmpHandbook({
    "a.md": HEAD() + "[T](app:tickets#/board) [D](app:dashboard) [K](kapitel:b#zweiter-teil) [X](https://example.com/x)\n",
    "b.md": HEAD().replace("reihenfolge: 1", "reihenfolge: 2") + "# Erster Teil\n\n# Zweiter Teil\n\n[kaputt](kapitel:c) [falsch](app:gibtsnicht) [roh](foo.html) [anker](kapitel:a#nix)\n",
  });
  const hb = loadHandbook(dir, OPTS);
  const a = hb.bySlug.get("a").html;
  assert.match(a, /href="https:\/\/tickets\.example\.org\/#\/board"/);
  assert.match(a, /href="https:\/\/example\.org\/"/);
  assert.match(a, /href="\/handbuch\/b#zweiter-teil"/);
  assert.match(a, /href="https:\/\/example\.com\/x" target="_blank" rel="noopener noreferrer"/);
  assert.equal(hb.problems.length, 4, hb.problems.join("\n"));
});

test("Überschriften bekommen Anker, Hinweiskästen und Tabellen die gemeinsamen Klassen", () => {
  const dir = tmpHandbook({
    "a.md": HEAD() + "# Größe & Übersicht\n\n## Unterpunkt\n\n> [!warnung] Achtung\n\n> Normal\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nMarke: {{MARKE}}\n",
  });
  const c = loadHandbook(dir, { brandName: "A&B", domain: "x.de" }).bySlug.get("a");
  assert.match(c.html, /<h3 id="groesse-uebersicht">/);
  assert.match(c.html, /<h4 id="unterpunkt">/);
  assert.deepEqual(c.headings, [{ id: "groesse-uebersicht", title: "Größe & Übersicht" }]);
  assert.match(c.html, /<div class="callout callout-warn"><p>Achtung<\/p>/);
  assert.match(c.html, /<div class="callout"><p>Normal<\/p>/);
  assert.match(c.html, /<table class="data-table">/);
  assert.match(c.html, /Marke: A&amp;B/);
  assert.ok(c.sections.some((x) => x.text.includes("Marke: A&B")), "Suche soll reinen Text enthalten");
});

test("Inhaltsverzeichnis, Kapitel und Blättern", () => {
  const hb = loadHandbook(DIR, OPTS);
  const toc = tableOfContents(hb);
  assert.equal(toc[0].key, "einstieg");
  assert.equal(toc[0].chapters[0].slug, "willkommen");
  const first = chapterPayload(hb.chapters[0]);
  assert.equal(first.prev, null);
  assert.equal(first.next.slug, hb.chapters[1].slug);
  assert.equal(chapterPayload(hb.chapters.at(-1)).next, null);
  assert.ok(!("body" in first) && !("sections" in first), "Rohtext gehört nicht in die Antwort");
});

test("Suche: umlautfest, alle Wörter müssen vorkommen, Treffer mit Anker", () => {
  const hb = loadHandbook(DIR, OPTS);
  const hits = searchHandbook(hb, "papierkorb frist");
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.slug && typeof h.snippet === "string"));
  assert.deepEqual(searchHandbook(hb, "x"), []);
  assert.deepEqual(searchHandbook(hb, "zzqqxx"), []);
  assert.ok(searchHandbook(hb, "prufung").length > 0, "Umlaut-Schreibweise wird nicht gefunden");
});

test("Suchanker folgen den Seitenankern, auch bei Formatierung und Dubletten", () => {
  const dir = tmpHandbook({
    "a.md": HEAD() + "# Über **fett** und [Link](app:tickets)\n\ntext eins\n\n## Dublette\n\n# Dublette\n\ntext zwei\n",
  });
  const c = loadHandbook(dir, OPTS).bySlug.get("a");
  const ids = c.headings.map((h) => h.id);
  const secIds = c.sections.filter((s) => s.id).map((s) => s.id);
  assert.deepEqual(secIds, ids);
  assert.equal(ids[1], "dublette-2");
});

test("Hilfsfunktionen", () => {
  assert.equal(slugify("Kunde wählen & Straße"), "kunde-waehlen-strasse");
  assert.equal(foldText("Prüfung ÄÖÜß"), "prufung aouss");
  assert.equal(appUrl("doku#/kunden", "x.de"), "https://doku.x.de/#/kunden");
  assert.equal(appUrl("dashboard", "x.de"), "https://x.de/");
  assert.equal(appUrl("evil.com", "x.de"), null);
  assert.equal(appUrl("tickets.evil.com", "x.de"), null);
});
